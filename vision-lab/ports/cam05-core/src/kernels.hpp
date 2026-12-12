#ifndef CAM05_KERNELS_HPP
#define CAM05_KERNELS_HPP

#include "cancellation.hpp"
#include "numeric.hpp"

#include <cstdint>
#include <vector>

namespace cam05 {

struct StripResponse {
    std::vector<float> strength;
    std::vector<float> chosenRadius;
};

struct TrackResponse {
    std::vector<int> indices;
    std::vector<double> merits;
};

// Packed row-major arrays and interleaved Lab/XY channels.
StripResponse stripResponse(const std::vector<float>& lab, int rows, int width, int first,
                            int count, const std::vector<int>& radii, const Cancellation&);
// NumPy fallback for index arrays. Leading dimensions are flattened into rows.
StripResponse stripResponse(const std::vector<float>& lab, int rows, int width,
                            const std::vector<int>& offsets, const std::vector<int>& radii,
                            const Cancellation&);
TrackResponse trackResponse(const std::vector<float>& gray, const std::vector<double>& rings,
                            const std::vector<double>& evidence, const std::vector<double>& xy,
                            Size image, Point origin, Point direction, double diameter,
                            double radius, Point center, const Cancellation&);
std::vector<float> capResponse(const std::vector<float>& gray, const std::vector<float>& dark,
                               const std::vector<int32_t>& xy, Size image, Point direction,
                               double flank, const Cancellation&);

}  // namespace cam05

#endif
