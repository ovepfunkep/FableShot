// Synthetic test backend. Only linked by the explicit CAM-05 test APK.
#include "cam05_core_v1.h"
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdlib>
#include <cstring>
#include <new>
#include <string>
#include <string_view>
#include <thread>

#ifndef CAM05_TEST_FIXTURE
#error Select a synthetic fixture explicitly
#endif

struct cam05_engine {
    std::atomic<int64_t> active{0};
    std::atomic<int64_t> cancelled{0};
};

cam05_engine *cam05_create(uint32_t abi) {
    return abi == 1 ? new (std::nothrow) cam05_engine : nullptr;
}

void cam05_cancel(cam05_engine *engine, int64_t request) {
    if (engine && request > 0 && engine->active.load() == request) engine->cancelled.store(request);
}

void cam05_release_reply(cam05_reply *reply) {
    if (reply) {
        std::free(reply->utf8);
        *reply = {};
    }
}

void cam05_destroy(cam05_engine *engine) { delete engine; }

namespace {
bool valid(const cam05_bgr_frame &f) {
    return f.bgr && f.width >= 32 && f.height >= 32 && f.width <= 8192 && f.height <= 8192 &&
        uint64_t(f.width) * f.height <= 16000000 && f.row_stride_bytes >= 3 * f.width &&
        uint64_t(f.height - 1) * f.row_stride_bytes + 3 * f.width <= f.capacity_bytes;
}

std::string pair(double x, double y) {
    return "[" + std::to_string(x) + "," + std::to_string(y) + "]";
}

std::string candidate(std::string_view state, const cam05_bgr_frame &frame, double scale) {
    const bool visible = state == "visible" || state == "visible_unassigned";
    const bool crossing = state == "crossing";
    double column = .5, row = .5;
    if (state == "crossing") { column = .39; row = .66; }
    if (state == "bundle") { column = .72; row = .52; }
    if (state == "uncertain") { column = .31; row = .35; }
    if (state == "visible_unassigned") { column = .66; row = .28; }
    const double x = column * (frame.width - 1), y = row * (frame.height - 1);
    const double tailX = x - frame.width * .15, tailY = y - frame.height * .18;
    const std::string contact = pair(x, y);
    const std::string region = "[" + pair(x-2, y-2) + "," + pair(x+2, y-2) + "," +
        pair(x+2, y+2) + "," + pair(x-2, y+2) + "]";
    const std::string paper = pair(scale * (x - (frame.width-1) * .5), scale * (y - (frame.height-1) * .5));
    return "{\"id\":\"" + std::string(state) +
        "\",\"axisPx\":[" + pair(tailX, tailY) + "," + contact +
        "],\"edgeSupportPx\":[[" + pair(tailX, tailY + 1) + "," + pair(x, y + 1) + "]],\"contactState\":\"" +
        std::string(state) + "\",\"contactPx\":" + (visible || crossing ? contact : "null") +
        ",\"regionPx\":" + (crossing ? region : "null") +
        ",\"pointPaper\":" + (visible ? paper : "null") +
        ",\"uncertaintyR\":0.02,\"score\":" + (state == "visible" ? "10" : "null") +
        ",\"scoreRange\":" + (state == "visible" ? "[10,10]" : crossing || visible ? "[8,9]" : "null") +
        ",\"scoreBasis\":" + (crossing ? "\"occlusion_location\"" : "null") + "}";
}
}

int cam05_analyze(cam05_engine *engine, int64_t request, const cam05_bgr_frame *frame, cam05_reply *reply) {
    if (!engine || !frame || !reply) return 1;
    *reply = {};
    int64_t idle = 0;
    const char *status = "ok";
    const char *reason = "null";
    const std::string_view fixture = CAM05_TEST_FIXTURE;
    const bool acquired = request > 0 && engine->active.compare_exchange_strong(idle, request);
    try {
        const double scale = 1.8 / std::max(1u, std::min(frame->width, frame->height));
        std::string candidates;
        if (request <= 0 || !valid(*frame)) {
            status = "invalid_input";
            reason = "\"invalid test frame\"";
        } else if (!acquired) {
            status = "busy";
            reason = "\"test request already active\"";
        } else if (fixture == "error") {
            status = "internal_error";
            reason = "\"synthetic failure\"";
        } else if (fixture == "unregistered") {
            status = "unregistered";
        } else if (fixture == "cancelled") {
            const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
            while (engine->cancelled.load() != request && std::chrono::steady_clock::now() < deadline)
                std::this_thread::sleep_for(std::chrono::milliseconds(5));
            status = "cancelled";
        } else if (fixture == "mixed") {
            candidates = candidate("visible", *frame, scale) + "," + candidate("crossing", *frame, scale) + "," +
                candidate("bundle", *frame, scale) + "," + candidate("uncertain", *frame, scale) + "," +
                candidate("visible_unassigned", *frame, scale);
        } else if (fixture != "empty") {
            candidates = candidate(fixture, *frame, scale);
        }
        if (acquired && engine->cancelled.load() == request) {
            status = "cancelled";
            candidates.clear();
        }
        const bool ok = std::string_view(status) == "ok";
        const std::string h = "[" + std::to_string(scale) + ",0," + std::to_string((1.0 - frame->width) * scale * .5) +
            ",0," + std::to_string(scale) + "," + std::to_string((1.0 - frame->height) * scale * .5) + ",0,0,1]";
        const std::string json = "{\"abi\":1,\"engine\":\"cam05-test-only/1.0.0\",\"requestId\":\"" +
            std::to_string(request) + "\",\"status\":\"" + status + "\",\"mode\":" + (ok ? "\"ridge\"" : "null") +
            ",\"image\":{\"width\":" + std::to_string(frame->width) + ",\"height\":" + std::to_string(frame->height) +
            "},\"calibration\":{\"quality\":" + (ok ? "\"usable\"" : "\"unregistered\"") +
            ",\"H\":" + (ok ? h : "null") +
            ",\"uncertaintyR\":null,\"scoringEligible\":" + (ok ? "true" : "false") +
            "},\"candidates\":[" + candidates + "],\"timingsMs\":{\"total\":0,\"registration\":0,\"axes\":0,\"contacts\":0},\"reason\":" + reason + "}";
        reply->utf8 = static_cast<uint8_t *>(std::malloc(json.size()));
        if (reply->utf8) {
            std::memcpy(reply->utf8, json.data(), json.size());
            reply->byte_count = json.size();
        }
    } catch (...) {
        cam05_release_reply(reply);
    }
    if (acquired) engine->active.store(0);
    return reply->utf8 ? 0 : 1;
}
