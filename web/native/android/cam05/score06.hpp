#pragma once

#include <atomic>
#include <cstdint>
#include <string>

namespace score06 {
// One job owns a frozen, upright BGR crop. No filesystem or JNI dependencies.
std::string analyze(const std::uint8_t* bgr, int width, int height, int stride,
                    std::int64_t request, const std::atomic_bool& cancelled);
}
