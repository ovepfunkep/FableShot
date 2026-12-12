#include "registration.hpp"

#include <array>
#include <chrono>
#include <condition_variable>
#include <exception>
#include <iostream>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>

namespace {

class Gate {
public:
    bool waitForEntry() {
        std::unique_lock<std::mutex> lock(mutex);
        return stateChanged.wait_for(lock, std::chrono::seconds(5), [&] { return entered; });
    }

    void arrive() {
        std::unique_lock<std::mutex> lock(mutex);
        entered = true;
        stateChanged.notify_all();
        stateChanged.wait(lock, [&] { return open; });
    }

    void release() {
        const std::lock_guard<std::mutex> lock(mutex);
        open = true;
        stateChanged.notify_all();
    }

private:
    std::mutex mutex;
    std::condition_variable stateChanged;
    bool entered = false;
    bool open = false;
};

Gate gates[2];

void require(bool condition, const char* field) {
    if (!condition) {
        throw std::runtime_error(field);
    }
}

using Engine = std::unique_ptr<cam05_engine, decltype(&cam05_destroy)>;

std::string analyze(cam05_engine* engine, int64_t id, const cam05_bgr_frame& frame) {
    cam05_reply reply{};
    require(cam05_analyze(engine, id, &frame, &reply) == 0, "transport");
    const std::unique_ptr<cam05_reply, decltype(&cam05_release_reply)> owned(&reply, cam05_release_reply);
    require(reply.utf8 && reply.byte_count, "owned reply");
    return {reinterpret_cast<const char*>(reply.utf8), reply.byte_count};
}

void requestLifetime(bool cancelActive, unsigned gateIndex) {
    Engine engine(cam05_create(1), cam05_destroy);
    Engine independent(cam05_create(1), cam05_destroy);
    require(engine && independent, "handles");
    std::array<uint8_t, 32 * 32 * 3> held{};
    held.front() = static_cast<uint8_t>(gateIndex + 1);
    const cam05_bgr_frame gatedFrame{held.data(), held.size(), 32, 32, 96};
    const std::array<uint8_t, 32 * 32 * 3> immediate{};
    const cam05_bgr_frame fastFrame{immediate.data(), immediate.size(), 32, 32, 96};

    Gate& gate = gates[gateIndex];
    std::string activeReply;
    std::exception_ptr workerError;
    std::thread worker([&] {
        try {
            activeReply = analyze(engine.get(), 41, gatedFrame);
        } catch (...) {
            workerError = std::current_exception();
        }
    });
    try {
        require(gate.waitForEntry(), "worker entered borrowed-frame stage");
        require(analyze(engine.get(), 42, fastFrame).find("\"status\":\"busy\"") != std::string::npos,
                "busy on a different request");
        require(analyze(engine.get(), 41, fastFrame).find("\"status\":\"invalid_input\"") != std::string::npos,
                "duplicate active request");
        cam05_cancel(engine.get(), 42);
        cam05_cancel(independent.get(), 41);
        require(analyze(independent.get(), 41, fastFrame).find("\"status\":\"ok\"") != std::string::npos,
                "second handle or inactive cancel");
        if (cancelActive) {
            cam05_cancel(engine.get(), 41);
            cam05_cancel(engine.get(), 41);
        }
    } catch (...) {
        gate.release();
        worker.join();
        throw;
    }
    gate.release();
    worker.join();
    if (workerError) {
        std::rethrow_exception(workerError);
    }
    const char* expected = cancelActive ? "\"status\":\"cancelled\"" : "\"status\":\"ok\"";
    require(activeReply.find(expected) != std::string::npos &&
            activeReply.find(cancelActive ? "\"candidates\":[]" : "\"mode\":\"original\"") != std::string::npos &&
            activeReply.find(cancelActive ? "\"H\":null" : "\"H\":[1,0,0,0,1,0,0,0,1]") != std::string::npos,
            cancelActive ? "cancelled without partial output" : "unrelated cancel left request active");
    const auto reused = analyze(engine.get(), 41, fastFrame);
    require(reused.find("\"status\":\"ok\"") != std::string::npos &&
            reused.find("\"axisPx\":[[1,2],[3,4]]") != std::string::npos &&
            reused.find("\"edgeSupportPx\":[[[1,2],[3,4]]]") != std::string::npos &&
            reused.find("\"contactPx\":null") != std::string::npos &&
            reused.find("\"scoreRange\":null") != std::string::npos,
            "handle may retry after cancel returns and preserve an unresolved measured axis");
    held.front() = 3;
    const auto rejected = analyze(engine.get(), 42, gatedFrame);
    require(rejected.find("\"status\":\"unregistered\"") != std::string::npos &&
            rejected.find("\"reason\":\"no_supported_arc_model\"") != std::string::npos &&
            rejected.find("\"H\":null") != std::string::npos,
            "registration rejection has its reason and no geometry");
    held.front() = 4;
    const auto ridge = analyze(engine.get(), 43, gatedFrame);
    require(ridge.find("\"mode\":\"ridge\"") != std::string::npos &&
            ridge.find("\"contactState\":\"crossing\"") != std::string::npos &&
            ridge.find("\"contactPx\":[3,4]") != std::string::npos &&
            ridge.find("\"uncertaintyR\":0.125") != std::string::npos &&
            ridge.find("\"scoreRange\":[7,9]") != std::string::npos &&
            ridge.find("\"scoreBasis\":\"occlusion_location\"") != std::string::npos,
            "ridge ABI: measured disappearance, uncertainty and conditional range");
}

}  // namespace

namespace cam05 {

// The stage is controlled by the test. The ABI and lifetime are the production implementation.
FrameAnalysis runFrameAnalysis(const cam05_bgr_frame& frame, const Cancellation& cancellation) {
    FrameAnalysis result;
    if (frame.bgr[0] == 3) {
        result.registration.reason = "no_supported_arc_model";
        return result;
    }
    if (frame.bgr[0] == 1 || frame.bgr[0] == 2) {
        gates[frame.bgr[0] - 1].arrive();
    }
    cancellation.check();
    const Matrix identity{1, 0, 0, 0, 1, 0, 0, 0, 1};
    result.registration.target = RegisteredTarget{identity, identity, identity, .025};
    result.mode = "original";
    Candidate candidate{};
    candidate.axis = {{{1, 2}, {3, 4}}};
    candidate.edges = {candidate.axis};
    candidate.state = "unresolved";
    if (frame.bgr[0] == 4) {
        result.mode = "ridge";
        candidate.state = "crossing";
        candidate.contact = candidate.axis[1];
        candidate.uncertainty = .125;
        candidate.score = 8;
        candidate.range = std::array<int, 2>{7, 9};
        candidate.scoreBasis = "occlusion_location";
    }
    result.candidates.push_back(candidate);
    return result;
}

}  // namespace cam05

int main() {
    try {
        requestLifetime(false, 0);
        requestLifetime(true, 1);
        std::cout << "ABI request lifetime: passed\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "first difference: " << error.what() << '\n';
        return 1;
    }
}
