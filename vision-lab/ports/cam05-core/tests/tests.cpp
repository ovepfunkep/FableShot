#include "cam05_core_v1.h"
#include "input.hpp"
#include "kernels.hpp"
#include "numeric.hpp"

#include <cfenv>
#include <cmath>
#include <iostream>
#include <limits>
#include <stdexcept>
#include <string>
#include <thread>

namespace {

void require(bool condition, const char* field) {
    if (!condition) {
        throw std::runtime_error(field);
    }
}

template<typename Callable>
void requireInvalid(Callable&& operation, const char* field) {
    try {
        operation();
    } catch (const std::invalid_argument&) {
        return;
    }
    throw std::runtime_error(field);
}

void numeric() {
    require(cam05::roundEven(.5) == 0 && cam05::roundEven(1.5) == 2 &&
            cam05::roundEven(2.5) == 2 && cam05::roundEven(-1.5) == -2 &&
            cam05::roundEven(-2.5) == -2 && std::signbit(cam05::roundEven(-.5)),
            "np.rint ties and signed zero");
    require(cam05::quantile({20, 2, 8}, .25) == 5 && cam05::quantile({20, 2, 8}, .75) == 14 &&
            cam05::quantile({2}, .94) == 2 &&
            std::isnan(cam05::quantile({1, std::numeric_limits<double>::quiet_NaN(), 2}, 0)),
            "np.quantile linear and NaN");
    requireInvalid([] { (void)cam05::quantile({}, .5); }, "quantile empty input");

    const cam05::Size original{2048, 100};
    const auto work = cam05::workSize(original);
    require(work.width == 1280 && work.height == 62, "work: Python round tie");
    const auto point = cam05::originalToWork({0, 0}, original, work);
    const auto roundTrip = cam05::workToOriginal(point, original, work);
    const auto projected = cam05::project(cam05::originalToWorkMatrix(original, work), {0, 0});
    require(point.x == -.1875 && std::abs(roundTrip.x) < 1e-14 && std::abs(roundTrip.y) < 1e-14 &&
            projected && projected->x == point.x && projected->y == point.y, "half-pixel projection");
    require(!cam05::project({1, 0, 0, 0, 1, 0, 1, 0, 0}, {0, 0}), "projection horizon");

    const auto line = cam05::score({.115, 0}, 0);
    require(line.points == 10 && line.lineCut && line.boundaryReview, "score: line cut");
    require(cam05::score({.1150000005, 0}).points == 10 &&
            cam05::score({.1150000015, 0}).points == 9, "score: epsilon");
    require(cam05::score({1.016, 0}, 0).points == 0 &&
            !cam05::score({1.016, 0}, 0).boundaryReview, "score: miss");
    const auto corridor = cam05::scoreRange({{-.2, -.2}, {.2, -.2}, {.2, .2}, {-.2, .2}}, 0);
    require(corridor && *corridor == std::array<int, 2>{8, 10}, "score range: enclosing corridor");
    const auto segment = cam05::scoreRange({{.3, -.2}, {.3, .2}}, 0);
    require(segment && *segment == std::array<int, 2>{7, 8}, "score range: nearest segment interior");
    require(!cam05::scoreRange({{0, 0}}, std::nullopt), "score range: unknown uncertainty");
    require(cam05::ridgeScoreRange({0.08114641628717893, 0.02072008183497026}, .03125) ==
            std::array<int, 2>{9, 10}, "reconcile: score padded paper points at the epsilon boundary");
    require(cam05::ridgeScoreRange({0.08623686445712452, 0.0015052700683050077}, 0.028750000250000005) ==
            std::array<int, 2>{10, 10}, "reconcile: distance rounding must preserve the Reference line cut");
    require(cam05::ridgeScoreRange({0, 0}, .12) == std::array<int, 2>{9, 10},
            "reconcile: finite radial range at the exact center");
    const cam05::Matrix skew{0, .125, 0, .03125, 0, 0, 0, 0, 1};
    const auto ridgeDelta = cam05::ridgeContactUncertainty(skew, {2, 0}, {0, .0625}, 2, .03125);
    require(ridgeDelta == .0625 &&
            cam05::ridgeScoreRange({0, .0625}, *ridgeDelta) == std::array<int, 2>{9, 10},
            "reconcile: calibration uncertainty plus paper displacement along image X");
    require(!cam05::ridgeContactUncertainty({1, 0, 0, 0, 1, 0, 1, 0, -3}, {2, 0}, {-2, 0}, 2, .03125),
            "reconcile: half-width that projects to the horizon has unknown uncertainty");

    const cam05::Segment blocker{{{3, -5}, {3, 5}}};
    require(cam05::stripInterval({0, 0}, {1, 0}, blocker, 2) == cam05::Interval{1, 5} &&
            !cam05::stripInterval({0, 6}, {1, 0}, blocker, 2) &&
            !cam05::stripInterval({0, 0}, {1, 0}, {blocker[0], blocker[0]}, 2),
            "overlap: finite observed strip");
    require(cam05::overlapAtDisappearance({{9, 12}, {2, 4}, {5, 7}, {-8, -4}}, 2.5) ==
            cam05::Interval{2, 7} && !cam05::overlapAtDisappearance({{5, 8}}, 2.5),
            "overlap: connect only observed intervals at disappearance");
    const cam05::Corridor corners{{{-.2, -.2}, {.2, -.2}, {.2, .2}, {-.2, .2}}};
    const auto plane = cam05::planeCorridor({1, 0, 0, 0, 1, 0, 0, 0, -1}, corners);
    require(plane && (*plane)[0].x == .2 && cam05::scoreRange(*plane, 0) == std::array<int, 2>{8, 10} &&
            !cam05::planeCorridor({1, 0, 0, 0, 1, 0, 1, 0, 0}, corners),
            "score range: finite projected corridor must stay on one side of horizon");
    const std::array<float, 9> cancellation{1e8f, 1, -1e8f, 1, 2, 0, 0, 0, 3};
    require(cam05::numpyFloatSum(cancellation.data(), cancellation.size()) == 5,
            "strip rating: pairwise float32 sum");
    const float gap = std::sqrt(1025.f);  // norm of Lab delta (32, 1, 0)
    require(cam05::medianLabGap({gap, 32.f, 31.f, 45.f}) == 32.0078125 &&
            cam05::medianLabGap({gap, 32.f, 45.f}) == gap,
            "native contacts: round the median in float32 before ranking");

    const cam05::Cancellation active;
    const auto flank = cam05::pairedEdgeFlank(1.f, 0.f, std::nextafter(5.f, 6.f));
    require(flank.y == 4.5 && cam05::roundEven(52 + flank.y) == 56,
            "paired_axes: form float32 flank before nearest-pixel sampling");
    require(cam05::pairedEdgeTipPad(6.92307710647583f) == 4,
            "paired_axes: round the float32 tip padding at a half pixel");
    std::vector<cam05::RidgeEnding> crossing{
        {{0, 0}, {20, 0}, 1, {0, 0}, "uncertain"},
        {{2, -10}, {2, 10}, 1, {2, -10}, "visible"}
    };
    cam05::resolveRidgeOverlaps(crossing, active);
    require(crossing[0].state == "visible" && crossing[1].state == "crossing" &&
            crossing[1].point.x == 2 && crossing[1].point.y == 0,
            "ridge: isolated crossing moves the disappearing end, preserves the other and orders by frame position");
    std::vector<cam05::RidgeEnding> shared{
        {{0, 0}, {20, 0}, 2, {0, 0}, "visible"},
        {{10, 0}, {30, 0}, 2, {1, 0}, "visible"}
    };
    cam05::resolveRidgeOverlaps(shared, active);
    require(shared[0].state == "visible_unassigned" && shared[1].state == "visible_unassigned" &&
            shared[0].point.x == 0 && shared[1].point.x == 10, "ridge: preserve measured caps with ambiguous association");
    shared[1].point.x = 1;
    cam05::resolveRidgeOverlaps(shared, active);
    require(shared[0].state == "bundle" && shared[1].state == "bundle", "ridge: coincident caps are a bundle");
}

void strips() {
    const cam05::Cancellation cancellation;
    constexpr int rows = 1070;
    constexpr int width = 7;
    std::vector<float> lab(rows * width * 3);
    for (int row = 0; row < rows; ++row) {
        const auto middle = (row * width + 3) * 3;
        lab[middle - 3] = lab[middle + 3] = -1.027f;
        lab[middle - 6] = lab[middle + 6] = -1.054f;
    }
    const auto result = cam05::stripResponse(lab, rows, width, 3, 1, {2, 1}, cancellation);
    for (int row = 0; row < rows; ++row) {
        require(result.chosenRadius[row] == 2.f, "strip: first radius wins tie");
        require(result.strength[row] == 1.f, "strip: float32 strength");
    }
    const auto flat = cam05::stripResponse(std::vector<float>(width * 3), 1, width, 3, 1, {1}, cancellation);
    require(flat.strength == std::vector<float>{0} && flat.chosenRadius == std::vector<float>{0},
            "strip: zero strength and radius for flat input");
    requireInvalid([&] { (void)cam05::stripResponse(lab, rows, width, 0, 1, {1}, cancellation); },
                   "strip: left radius bound");
    requireInvalid([&] { (void)cam05::stripResponse(lab, rows, width, 3, 3, {2}, cancellation); },
                   "strip: right radius bound");
    requireInvalid([&] { (void)cam05::stripResponse(lab, rows - 1, width, 3, 1, {1}, cancellation); },
                   "strip: input size");
    const auto indexed = cam05::stripResponse(lab, rows, width, {3 - width, 3, 3 - width},
                                             {2, 1}, cancellation);
    for (int row = 0; row < rows; ++row) {
        for (int col = 0; col < 3; ++col) {
            require(indexed.chosenRadius[row * 3 + col] == 2.f &&
                    indexed.strength[row * 3 + col] == 1.f,
                    "indexed strip: negative index, repeated offsets and equal radii");
        }
    }
    requireInvalid([&] { (void)cam05::stripResponse(lab, rows, width, {width - 1}, {1}, cancellation); },
                   "indexed strip: right radius bound");
}

void trackAndCaps() {
    const cam05::Cancellation cancellation;
    constexpr cam05::Size size{100, 40};
    constexpr int count = size.width * size.height;
    std::vector<float> gray(count, 240);
    std::vector<float> dark(count, 0);
    std::vector<double> rings(count, .5);
    std::vector<double> evidence(count, 0);
    for (int x = 22; x < size.width; ++x) {
        const auto i = 15 * size.width + x;
        gray[i] = 60;
        dark[i] = 180;
        evidence[i] = 180;
    }

    require(std::fesetround(FE_DOWNWARD) == 0, "test rounding setup");
    const auto caps = cam05::capResponse(gray, dark, {22, 15, 32, 15, 0, 0}, size, {1, 0}, .5, cancellation);
    const bool restored = std::fegetround() == FE_DOWNWARD;
    std::fesetround(FE_TONEAREST);
    require(restored, "caps: restore caller rounding");
    require(caps == std::vector<float>{170.25f, -1, -1}, "caps: clipped nearest-even sampling and score");

    std::vector<double> xy;
    for (int x = 2; x < 98; ++x) {
        xy.push_back(x);
        xy.push_back(15);
    }
    const auto runTrack = [&](const std::vector<double>& positions) {
        return cam05::trackResponse(gray, rings, evidence, positions, size, {22, 15},
                                    {1, 0}, 3, 100, {0, 15}, cancellation);
    };
    const auto found = runTrack(xy);
    require(found.indices == std::vector<int>{20}, "track: hit index");
    require(found.merits == std::vector<double>{45.36}, "track: merit");
    for (int x = 22; x < size.width; ++x) {
        evidence[15 * size.width + x] = 23;
    }
    require(runTrack(xy).indices.empty(), "track: reject at strict evidence threshold");
    requireInvalid([&] { (void)runTrack({2, 15, 3, 15, 4, 15}); }, "track: reflect halo");
    xy[1] = -1;
    requireInvalid([&] { (void)runTrack(xy); }, "track: lattice geometry");
    requireInvalid([&] { (void)cam05::capResponse(gray, dark, {100, 15}, size, {1, 0}, .5, cancellation); },
                   "caps: point bounds");
    requireInvalid([&] {
        (void)cam05::capResponse(gray, dark, {22, 15}, size, {1, 0}, 1e30, cancellation);
    }, "caps: sampling must fit C offset conversion");

    cam05::Cancellation cancelled;
    std::thread cancel([&] { cancelled.cancel(); });
    cancel.join();
    try {
        (void)cam05::capResponse(gray, dark, {22, 15}, size, {1, 0}, 2, cancelled);
    } catch (const cam05::Cancelled&) {
        return;
    }
    throw std::runtime_error("caps: cancelled batch");
}

std::string analyze(cam05_engine* engine, int64_t id, const cam05_bgr_frame* frame) {
    cam05_reply reply{};
    require(cam05_analyze(engine, id, frame, &reply) == 0 && reply.utf8 && reply.byte_count,
            "ABI: owned UTF-8 reply");
    const std::string json(reinterpret_cast<char*>(reply.utf8), reply.byte_count);
    cam05_release_reply(&reply);
    cam05_release_reply(&reply);
    require(!reply.utf8 && !reply.byte_count, "ABI: reply release");
    return json;
}

void capOrder() {
    const cam05::Cancellation active;
    const auto top = [&](const std::vector<float>& scores) { return cam05::topCapIndices(scores, active); };
    require(top({}).empty() && top({-1, std::numeric_limits<float>::quiet_NaN()}).empty(),
            "caps: no eligible samples");
    require(top({-1, 0, -0.f, -1, 1, std::nextafter(1.f, 0.f)}) == std::vector<int>{1, 2, 5, 4},
            "caps: filter before sorting, keep zero and distinguish adjacent floats");
    for (int n : {1, 15, 16, 17, 255, 256, 257}) {
        std::vector<int> expected;
        for (int i = n > 16 ? n - 16 : 0; i < n; ++i) {
            expected.push_back(i);
        }
        require(top(std::vector<float>(n, 170.25f)) == expected, "caps: flat plateau and suffix bounds");
    }
    // Regression vectors from the x64 AVX2 float32 argsort probe.
    std::vector<float> alternating, cutoff;
    for (int i = 0; i < 10; ++i) {
        alternating.insert(alternating.end(), {80.f, 120.f});
    }
    for (int i = 0; i < 17; ++i) {
        cutoff.insert(cutoff.end(), {-1.f, 120.f, 80.f, 120.f});
    }
    require(top(alternating) == std::vector<int>{12, 14, 10, 8, 18, 16, 7, 5, 11, 9, 1, 3, 15, 13, 17, 19},
            "caps: equal ranks retain network order before stable descending suppression");
    require(top(cutoff) == std::vector<int>{37, 33, 27, 45, 47, 53, 51, 49, 55, 57, 59, 61, 43, 63, 65, 67},
            "caps: ties straddling cutoff change membership");
}

void abi() {
    require(!cam05_create(0) && !cam05_create(2), "ABI: version");
    auto* engine = cam05_create(1);
    require(engine, "ABI: create");
    std::vector<uint8_t> pixels(31 * 101 + 96, 42);
    cam05_bgr_frame padded{pixels.data(), pixels.size(), 32, 32, 101};
    cam05_bgr_frame packed{pixels.data(), 32 * 96, 32, 32, 96};
    cam05_cancel(engine, INT64_MAX);
    const auto good = analyze(engine, INT64_MAX, &padded);
#ifdef CAM05_WITH_OPENCV
    const char* status = "\"status\":\"unregistered\"";
    const char* reason = "\"reason\":\"no_supported_arc_model\"";
#else
    const char* status = "\"status\":\"internal_error\"";
    const char* reason = "\"reason\":\"checkpoint_opencv_disabled\"";
#endif
    require(good.find("\"requestId\":\"9223372036854775807\"") != std::string::npos &&
            good.find(status) != std::string::npos && good.find(reason) != std::string::npos &&
            good.find("\"H\":null") != std::string::npos &&
            good.find("\"candidates\":[]") != std::string::npos, "ABI: padded frame reaches checkpoint");
    require(analyze(engine, -9, &packed).find("\"requestId\":\"-9\"") != std::string::npos &&
            analyze(engine, -9, &packed).find(status) != std::string::npos,
            "ABI: packed frame and sequential reuse");
    require(analyze(engine, 0, &padded).find("\"status\":\"invalid_input\"") != std::string::npos &&
            analyze(nullptr, 1, &padded).find("\"status\":\"invalid_input\"") != std::string::npos &&
            analyze(engine, 1, nullptr).find("\"status\":\"invalid_input\"") != std::string::npos &&
            cam05_analyze(engine, 1, &padded, nullptr) != 0, "ABI: invalid arguments");
    --padded.capacity_bytes;
    require(analyze(engine, 1, &padded).find("\"status\":\"invalid_input\"") != std::string::npos,
            "ABI: missing last byte");
    padded.capacity_bytes = pixels.size();
    padded.row_stride_bytes = 95;
    require(!cam05::validFrame(&padded), "ABI: short stride");
    padded.row_stride_bytes = UINT32_MAX;
    require(!cam05::validFrame(&padded) && cam05::requiredBytes(32, 32, UINT32_MAX) == 31ULL * UINT32_MAX + 96,
            "ABI: wide stride arithmetic");
    require(!cam05::requiredBytes(8192, 8192, 8192 * 3) &&
            !cam05::requiredBytes(8193, 32, 8193 * 3) && !cam05::requiredBytes(31, 32, 96) &&
            cam05::requiredBytes(4000, 4000, 12000) == 48'000'000,
            "ABI: max dimensions and raster area");
    cam05_destroy(engine);
}

}  // namespace

int main() {
    try {
        numeric();
        std::cout << "numeric and scoring: passed\n";
        strips();
        std::cout << "strip: passed\n";
        trackAndCaps();
        capOrder();
        std::cout << "track, caps and cancellation: passed\n";
        abi();
        std::cout << "ABI: passed\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "first difference: " << error.what() << '\n';
        return 1;
    }
}
