#ifndef CAM05_INPUT_HPP
#define CAM05_INPUT_HPP

#include "cam05_core_v1.h"

namespace cam05 {

constexpr uint32_t maxSide = 8192;
constexpr uint64_t maxPixels = 16'000'000;

// Zero denotes unsupported geometry. All operations before the cast to size_t are 64-bit.
inline uint64_t requiredBytes(uint32_t width, uint32_t height, uint32_t stride) {
    if (width < 32 || height < 32 || width > maxSide || height > maxSide ||
        uint64_t{width} * height > maxPixels || stride < 3 * width) {
        return 0;
    }
    return uint64_t{height - 1} * stride + uint64_t{width} * 3;
}

inline bool validFrame(const cam05_bgr_frame* frame) {
    if (!frame || !frame->bgr) {
        return false;
    }
    const auto required = requiredBytes(frame->width, frame->height, frame->row_stride_bytes);
    return required != 0 && required <= frame->capacity_bytes;
}

}  // namespace cam05

#endif
