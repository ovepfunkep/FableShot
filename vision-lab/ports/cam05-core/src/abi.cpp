#include "cam05_core_v1.h"
#include "cancellation.hpp"
#include "input.hpp"
#include "registration.hpp"

#include <chrono>
#include <cstdlib>
#include <cstring>
#include <iomanip>
#include <locale>
#include <mutex>
#include <new>
#include <sstream>
#include <string>

namespace {

using Clock = std::chrono::steady_clock;

struct Request {
    int64_t id;
    cam05::Cancellation cancellation;
};

double elapsed(Clock::time_point start) {
    return std::chrono::duration<double, std::milli>(Clock::now() - start).count();
}

void writeJson(std::ostream& out, const char* text) {
    if (text) {
        out << '"' << text << '"';
    } else {
        out << "null";
    }
}

void writeJson(std::ostream& out, cam05::Point point) {
    out << '[' << point.x << ',' << point.y << ']';
}

void writeJson(std::ostream& out, double number) { out << number; }
void writeJson(std::ostream& out, int number) { out << number; }

template<typename T, std::size_t N>
void writeJson(std::ostream&, const std::array<T, N>&);

template<typename Range>
void writeArray(std::ostream& out, const Range& values) {
    out << '[';
    const char* separator = "";
    for (const auto& value : values) {
        out << separator;
        writeJson(out, value);
        separator = ",";
    }
    out << ']';
}

template<typename T, std::size_t N>
void writeJson(std::ostream& out, const std::array<T, N>& values) {
    writeArray(out, values);
}

template<typename T>
void writeJson(std::ostream& out, const std::optional<T>& value) {
    if (value) {
        writeJson(out, *value);
    } else {
        out << "null";
    }
}

void writeCandidate(std::ostream& out, const cam05::Candidate& candidate, std::size_t id) {
    out << "{\"id\":" << id << ",\"axisPx\":";
    writeJson(out, candidate.axis);
    out << ",\"edgeSupportPx\":";
    writeArray(out, candidate.edges);
    out << ",\"contactState\":";
    writeJson(out, candidate.state);
    out << ",\"contactPx\":";
    writeJson(out, candidate.contact);
    out << ",\"regionPx\":";
    writeJson(out, candidate.region);
    out << ",\"pointPaper\":";
    writeJson(out, candidate.paper);
    out << ",\"uncertaintyR\":";
    writeJson(out, candidate.uncertainty);
    out << ",\"score\":";
    writeJson(out, candidate.score);
    out << ",\"scoreRange\":";
    writeJson(out, candidate.range);
    out << ",\"scoreBasis\":";
    writeJson(out, candidate.scoreBasis);
    out << '}';
}

int writeReply(cam05_reply& reply, int64_t id, uint32_t width, uint32_t height,
               const char* status, const char* reason, double total,
               const cam05::FrameAnalysis& analysis = {}) {
    try {
        const auto& target = analysis.registration.target;
        std::ostringstream json;
        json.imbue(std::locale::classic());
        json << std::setprecision(17)
             << "{\"abi\":1,\"engine\":\"cam05-reference/1.0.0\",\"requestId\":\"" << id
             << "\",\"status\":\"" << status << "\",\"mode\":";
        writeJson(json, analysis.mode);
        json << ",\"image\":{\"width\":" << width
             << ",\"height\":" << height << "},\"calibration\":{";
        if (target) {
            json << "\"quality\":\"supported_arc_geometry\",\"H\":[";
            for (std::size_t i = 0; i < target->originalToPaper.size(); ++i) {
                if (i) {
                    json << ',';
                }
                json << target->originalToPaper[i];
            }
            json << "],\"uncertaintyR\":" << target->uncertainty << ",\"scoringEligible\":true";
        } else {
            json << "\"quality\":null,\"H\":null,\"uncertaintyR\":null,\"scoringEligible\":false";
        }
        json << "},\"candidates\":[";
        for (std::size_t i = 0; i < analysis.candidates.size(); ++i) {
            if (i) {
                json << ',';
            }
            writeCandidate(json, analysis.candidates[i], i + 1);
        }
        json << "],\"timingsMs\":{\"total\":" << total << ",\"registration\":" << analysis.registrationMs
             << ",\"axes\":" << analysis.axesMs << ",\"contacts\":" << analysis.contactsMs << "},\"reason\":";
        writeJson(json, reason);
        json << '}';
        if (!json) {
            return 1;
        }
        const std::string bytes = json.str();
        auto* buffer = static_cast<uint8_t*>(std::malloc(bytes.size()));
        if (!buffer) {
            return 1;
        }
        std::memcpy(buffer, bytes.data(), bytes.size());
        reply = {buffer, bytes.size()};
        return 0;
    } catch (...) {
        return 1;
    }
}

}  // namespace

struct cam05_engine {
    std::mutex mutex;
    Request* active = nullptr;
};

extern "C" cam05_engine* cam05_create(uint32_t version) {
    if (version != 1) {
        return nullptr;
    }
    try {
        return new (std::nothrow) cam05_engine;
    } catch (...) {
        return nullptr;
    }
}

extern "C" int cam05_analyze(cam05_engine* engine, int64_t id, const cam05_bgr_frame* frame,
                             cam05_reply* reply) {
    if (!reply) {
        return 1;
    }
    *reply = {};
    const auto started = Clock::now();
    const uint32_t width = frame ? frame->width : 0;
    const uint32_t height = frame ? frame->height : 0;
    if (!engine || !id || !cam05::validFrame(frame)) {
        return writeReply(*reply, id, width, height, "invalid_input", "invalid_handle_id_or_frame",
                          elapsed(started));
    }

    Request request{id, {}};
    {
        const std::lock_guard<std::mutex> lock(engine->mutex);
        if (engine->active) {
            const bool duplicate = engine->active->id == id;
            return writeReply(*reply, id, width, height, duplicate ? "invalid_input" : "busy",
                              duplicate ? "request_id_is_active" : "another_request_is_active",
                              elapsed(started));
        }
        engine->active = &request;
    }

    const char* status = "internal_error";
    const char* reason = "checkpoint_opencv_disabled";
    cam05::FrameAnalysis analysis;
    try {
        request.cancellation.check();
#ifdef CAM05_WITH_OPENCV
        analysis = cam05::runFrameAnalysis(*frame, request.cancellation);
        if (!analysis.registration.target) {
            status = "unregistered";
            reason = analysis.registration.reason;
        } else if (analysis.mode) {
            status = "ok";
            reason = nullptr;
        } else {
            reason = "analysis_mode_missing";
        }
#endif
    } catch (const cam05::Cancelled&) {
        // Finalize below while holding the same lock as cam05_cancel.
    } catch (...) {
        reason = "analysis_stage_failed";
    }

    const std::lock_guard<std::mutex> lock(engine->mutex);
    if (request.cancellation.requested()) {
        status = "cancelled";
        reason = "request_cancelled";
        analysis = {};
    }
    const int transport = writeReply(*reply, id, width, height, status, reason, elapsed(started), analysis);
    engine->active = nullptr;
    return transport;
}

extern "C" void cam05_cancel(cam05_engine* engine, int64_t id) {
    if (engine) {
        const std::lock_guard<std::mutex> lock(engine->mutex);
        if (engine->active && engine->active->id == id) {
            engine->active->cancellation.cancel();
        }
    }
}

extern "C" void cam05_release_reply(cam05_reply* reply) {
    if (reply) {
        std::free(reply->utf8);
        *reply = {};
    }
}

extern "C" void cam05_destroy(cam05_engine* engine) {
    delete engine;
}
