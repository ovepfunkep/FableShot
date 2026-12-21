#pragma once

#include <atomic>
#include <cstdint>
#include <string>

namespace score06 {
enum class Mode { Shafts, Rings };
// Geometry is expressed in the common projection (full radius = 200).
struct Face {
    int outer = 200;
    bool vertical = false;
    double margin = 3;
    bool inner = false;
};
// One job owns a frozen, upright BGR crop. No filesystem or JNI dependencies.
std::string analyze(const std::uint8_t* bgr, int width, int height, int stride,
                    std::int64_t request, const std::atomic_bool& cancelled, Mode mode = Mode::Shafts, Face face = {});
}
