#include "kernels.hpp"
#include "input.hpp"

#include <algorithm>
#include <cfenv>
#include <cmath>
#include <limits>
#include <stdexcept>

extern "C" {

void strip(const float*, int, int, int, int, const int*, int, float*, float*);
int track(const float*, const double*, const double*, const double*, int, int, int, double,
          double, double, double, double, double, double, double, double*, int*, double*);
void caps(const float*, const float*, int, int, const int32_t*, int, double, double, double, float*);

}

namespace cam05 {
namespace {

class NearestRounding {
public:
    NearestRounding() : previous(std::fegetround()) {
        if (previous == -1 || (previous != FE_TONEAREST && std::fesetround(FE_TONEAREST) != 0)) {
            throw std::runtime_error("cannot set nearest rounding for CAM-05");
        }
    }
    ~NearestRounding() {
        if (previous != FE_TONEAREST) {
            std::fesetround(previous);
        }
    }
    NearestRounding(const NearestRounding&) = delete;
    NearestRounding& operator=(const NearestRounding&) = delete;

private:
    int previous;
};

constexpr int batchSize = 1024;
constexpr int intLimit = std::numeric_limits<int>::max();
static_assert(sizeof(int) == sizeof(int32_t));

uint64_t imageElements(Size size) {
    if (size.width <= 0 || size.height <= 0 || size.width > static_cast<int>(maxSide) ||
        size.height > static_cast<int>(maxSide)) {
        throw std::invalid_argument("invalid kernel raster size");
    }
    const auto elements = static_cast<uint64_t>(size.width) * size.height;
    if (elements > maxPixels) {
        throw std::invalid_argument("kernel raster exceeds pixel limit");
    }
    return elements;
}

bool finite(Point point) {
    return std::isfinite(point.x) && std::isfinite(point.y);
}

// Keep nearbyint and the following C cast to int within range, including the flanks.
bool sampleExtent(Size image, Point direction, double offset) {
    return finite(direction) && std::isfinite(offset) && offset >= 0 &&
           std::max(image.width, image.height) + (36 + offset) * (std::abs(direction.x) + std::abs(direction.y)) < intLimit - 1;
}

}  // namespace

StripResponse stripResponse(const std::vector<float>& lab, int rows, int width, int first,
                            int count, const std::vector<int>& radii, const Cancellation& cancellation) {
    if (rows < 0 || width <= 0 || first < 0 || count < 0 || first > width || count > width - first ||
        radii.size() > intLimit ||
        (rows != 0 && width > intLimit / 3 / rows) ||
        static_cast<uint64_t>(rows) * width * 3 != lab.size()) {
        throw std::invalid_argument("invalid strip shape");
    }
    for (int radius : radii) {
        if (radius < 0 || radius > first || radius > width - first - count) {
            throw std::invalid_argument("strip flank outside sampled width");
        }
    }
    const auto outputSize = static_cast<std::size_t>(rows) * count;
    StripResponse response{std::vector<float>(outputSize), std::vector<float>(outputSize)};
    cancellation.check();
    if (outputSize == 0) {
        return response;
    }

    const NearestRounding rounding;
    const int rowBatch = std::max(1, batchSize / count);
    for (int row = 0; row < rows;) {
        cancellation.check();
        const int length = std::min(rowBatch, rows - row);
        strip(lab.data() + static_cast<std::size_t>(row) * width * 3, length, width, first,
              count, radii.data(), static_cast<int>(radii.size()),
              response.strength.data() + static_cast<std::size_t>(row) * count,
              response.chosenRadius.data() + static_cast<std::size_t>(row) * count);
        row += length;
    }
    cancellation.check();
    return response;
}

StripResponse stripResponse(const std::vector<float>& lab, int rows, int width,
                            const std::vector<int>& offsets, const std::vector<int>& radii,
                            const Cancellation& cancellation) {
    if (rows < 0 || width <= 0 ||
        (rows != 0 && width > intLimit / 3 / rows) ||
        static_cast<uint64_t>(rows) * width * 3 != lab.size() ||
        offsets.size() > static_cast<std::size_t>(intLimit / std::max(rows, 1))) {
        throw std::invalid_argument("invalid indexed strip shape");
    }
    const auto index = [width](int64_t column) {
        if (column < -static_cast<int64_t>(width) || column >= width) {
            throw std::invalid_argument("indexed strip flank outside sampled width");
        }
        return static_cast<int>(column < 0 ? column + width : column);
    };
    for (int offset : offsets) {
        (void)index(offset);
        for (int radius : radii) {
            if (radius < 0) {
                throw std::invalid_argument("negative strip radius");
            }
            (void)index(static_cast<int64_t>(offset) - radius);
            (void)index(static_cast<int64_t>(offset) + radius);
        }
    }
    const auto size = static_cast<std::size_t>(rows) * offsets.size();
    StripResponse response{std::vector<float>(size), std::vector<float>(size)};
    cancellation.check();
    if (size == 0) {
        return response;
    }
    const NearestRounding rounding;
    for (int row = 0; row < rows; ++row) {
        cancellation.check();
        const auto* base = lab.data() + static_cast<std::size_t>(row) * width * 3;
        for (std::size_t j = 0; j < offsets.size(); ++j) {
            const auto cell = static_cast<std::size_t>(row) * offsets.size() + j;
            const int64_t offset = offsets[j];
            const auto* middle = base + 3 * index(offset);
            for (int radius : radii) {
                const auto* left = base + 3 * index(offset - radius);
                const auto* right = base + 3 * index(offset + radius);
                float dot = 0, gap = 0;
                for (int channel = 0; channel < 3; ++channel) {
                    dot += (middle[channel] - left[channel]) * (middle[channel] - right[channel]);
                    const float difference = left[channel] - right[channel];
                    gap += difference * difference;
                }
                const float strength = (std::sqrt(std::max(0.f, dot)) - .42f * std::sqrt(gap)) /
                                       static_cast<float>(1 + .027 * radius);
                if (strength > response.strength[cell]) {
                    response.strength[cell] = strength;
                    response.chosenRadius[cell] = static_cast<float>(radius);
                }
            }
        }
    }
    cancellation.check();
    return response;
}

TrackResponse trackResponse(const std::vector<float>& gray, const std::vector<double>& rings,
                            const std::vector<double>& evidence, const std::vector<double>& xy,
                            Size image, Point origin, Point direction, double diameter,
                            double radius, Point center, const Cancellation& cancellation) {
    const auto pixels = imageElements(image);
    const auto length = xy.size() / 2;
    const auto workspace = static_cast<std::size_t>(std::hypot(image.width, image.height)) + 2;
    if (gray.size() != pixels || rings.size() != pixels || evidence.size() != pixels ||
        xy.size() % 2 != 0 || length < 4 || length > workspace ||
        !std::isfinite(radius) || radius <= 0 || !finite(origin) || !finite(center) ||
        !(diameter >= 0) || !sampleExtent(image, direction, 1.1 * diameter + 1.4) ||
        1.1 * diameter + 1.4 >= intLimit - maxSide - 1) {
        throw std::invalid_argument("invalid track shape or geometry");
    }
    for (std::size_t i = 0; i < length; ++i) {
        const double x = xy[2 * i];
        const double y = xy[2 * i + 1];
        if (!(x >= 1 && x < image.width - 1 && y >= 1 && y < image.height - 1)) {
            throw std::invalid_argument("track lattice point outside interior");
        }
    }

    cancellation.check();
    const NearestRounding rounding;
    std::vector<double> scratch(4 * length);
    TrackResponse response{std::vector<int>(length), std::vector<double>(length)};
    const int count = track(gray.data(), rings.data(), evidence.data(), xy.data(),
                            static_cast<int>(length), image.width, image.height, origin.x, origin.y,
                            direction.x, direction.y, diameter, radius, center.x, center.y,
                            scratch.data(), response.indices.data(), response.merits.data());
    response.indices.resize(count);
    response.merits.resize(count);
    cancellation.check();
    return response;
}

std::vector<float> capResponse(const std::vector<float>& gray, const std::vector<float>& dark,
                               const std::vector<int32_t>& xy, Size image, Point direction,
                               double flank, const Cancellation& cancellation) {
    const auto pixels = imageElements(image);
    if (gray.size() != pixels || dark.size() != pixels || xy.size() % 2 != 0 ||
        xy.size() / 2 > pixels || !sampleExtent(image, direction, flank)) {
        throw std::invalid_argument("invalid cap shape or geometry");
    }
    const auto length = xy.size() / 2;
    std::vector<float> scores(length);
    const NearestRounding rounding;
    for (std::size_t i = 0; i < length; i += batchSize) {
        cancellation.check();
        const auto count = std::min<std::size_t>(batchSize, length - i);
        for (std::size_t j = i; j < i + count; ++j) {
            if (xy[2 * j] < 0 || xy[2 * j] >= image.width ||
                xy[2 * j + 1] < 0 || xy[2 * j + 1] >= image.height) {
                throw std::invalid_argument("cap point outside raster");
            }
        }
        caps(gray.data(), dark.data(), image.width, image.height, xy.data() + 2 * i,
             static_cast<int>(count), direction.x, direction.y, flank, scores.data() + i);
    }
    cancellation.check();
    return scores;
}

}  // namespace cam05
