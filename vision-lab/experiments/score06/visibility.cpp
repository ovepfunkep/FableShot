// Longest contiguous run of zeroes on each of four cyclic binary samples.
#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <limits>

#ifdef _WIN32
#define VIS_EXPORT __declspec(dllexport)
#else
#define VIS_EXPORT
#endif

// Contiguous buffers: mask[height,width], xs[n], ys[n], offsets[4,64,2], out[4,n].
extern "C" VIS_EXPORT int visibility_arcs(
    const std::uint8_t* mask, std::size_t width, std::size_t height,
    const std::int32_t* xs, const std::int32_t* ys, std::size_t n,
    const std::int32_t* offsets, double* out) noexcept {
    constexpr auto limit = std::numeric_limits<std::size_t>::max();
    if (!mask || !xs || !ys || !offsets || !out || !width || height > limit / width ||
        n > limit / (4 * sizeof(double))) return -1;

    for (std::size_t ring = 0; ring < 4; ++ring) {
        const auto* delta = offsets + 128 * ring;
        for (std::size_t i = 0; i < n; ++i) {
            int first = -1, last = -1, longest = 0;
            for (int k = 0; k < 64; ++k) {
                const auto x = std::int64_t(xs[i]) + delta[2 * k];
                const auto y = std::int64_t(ys[i]) + delta[2 * k + 1];
                if (std::uint64_t(x) >= width || std::uint64_t(y) >= height) return -2;
                if (!mask[std::size_t(y) * width + std::size_t(x)]) continue;
                if (first < 0) first = k;
                else longest = std::max(longest, k - last - 1);
                last = k;
            }
            // With fewer than two occupied samples there is no measurable arc.
            out[ring * n + i] = first == last ? 0.0 : std::max(longest, 63 + first - last) / 64.0;
        }
    }
    return 0;
}
