#include "preprocess.hpp"
#include "registration.hpp"
#include "input.hpp"
#include "kernels.hpp"
#include "numeric.hpp"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstring>
#include <initializer_list>
#include <limits>
#include <numeric>
#include <opencv2/imgproc.hpp>
#include <stdexcept>
#include <string_view>
#include <tuple>
#include <type_traits>
#include <utility>

namespace cam05 {
namespace {

double percentile(const std::array<std::size_t, 256>& histogram, std::size_t count,
                  double percent) {
    const double position = static_cast<double>(count - 1) * (percent / 100.);
    const auto previous = static_cast<std::size_t>(position);
    const auto next = std::min(count - 1, previous + 1);
    std::size_t cumulative = 0;
    int lower = -1;
    for (int value = 0; value < 256; ++value) {
        cumulative += histogram[value];
        if (lower == -1 && cumulative > previous) {
            lower = value;
        }
        if (cumulative > next) {
            const double fraction = position - static_cast<double>(previous);
            return fraction < .5 ? lower + (value - lower) * fraction
                                 : value - (value - lower) * (1. - fraction);
        }
    }
    throw std::logic_error("incomplete V histogram");
}

std::array<cv::Mat, 5> colorMasks(const cv::Mat& working, const Cancellation& cancellation) {
    cv::Mat blurred, hsv;
    cv::GaussianBlur(working, blurred, cv::Size(3, 3), .6);
    cancellation.check();
    cv::cvtColor(blurred, hsv, cv::COLOR_BGR2HSV);

    std::array<std::size_t, 256> histogram{};
    for (int y = 0; y < hsv.rows; ++y) {
        cancellation.check();
        const auto* row = hsv.ptr<cv::Vec3b>(y);
        for (int x = 0; x < hsv.cols; ++x) {
            ++histogram[row[x][2]];
        }
    }
    const double dark = percentile(histogram, hsv.total(), 12);
    const double light = percentile(histogram, hsv.total(), 88);
    const double black = std::clamp(dark + .32 * (light - dark), 80., 135.);
    const double white = std::clamp(dark + .68 * (light - dark), 113., 188.);
    const double colorFloor = std::max(39., .32 * dark);

    std::array<cv::Mat, 5> masks;
    for (auto& mask : masks) {
        mask.create(hsv.size(), CV_8UC1);
    }
    for (int y = 0; y < hsv.rows; ++y) {
        cancellation.check();
        const auto* row = hsv.ptr<cv::Vec3b>(y);
        std::array<uint8_t*, 5> output;
        for (std::size_t i = 0; i < masks.size(); ++i) {
            output[i] = masks[i].ptr<uint8_t>(y);
        }
        for (int x = 0; x < hsv.cols; ++x) {
            const int h = row[x][0];
            const int s = row[x][1];
            const int v = row[x][2];
            const bool colored = s >= 47 && v >= colorFloor;
            output[0][x] = colored && h >= 15 && h <= 48;
            output[1][x] = colored && (h <= 12 || h >= 165);
            output[2][x] = colored && h >= 75 && h <= 137;
            output[3][x] = v < black && (s <= 117 || v < .56 * black);
            output[4][x] = s <= 72 && v > white;
        }
    }
    const auto kernel = cv::getStructuringElement(cv::MORPH_ELLIPSE, cv::Size(5, 5));
    for (auto& mask : masks) {
        cancellation.check();
        cv::morphologyEx(mask, mask, cv::MORPH_CLOSE, kernel);
    }
    return masks;
}

}  // namespace

RegistrationInput prepareRegistration(const cam05_bgr_frame& frame, const Cancellation& cancellation) {
    if (!validFrame(&frame)) {
        throw std::invalid_argument("invalid BGR frame");
    }
    cancellation.check();
    const Size original{static_cast<int>(frame.width), static_cast<int>(frame.height)};
    const Size work = workSize(original);
    cv::Mat image;
    const auto rowBytes = static_cast<std::size_t>(original.width) * 3;
    if (frame.row_stride_bytes == rowBytes) {
        image = cv::Mat(original.height, original.width, CV_8UC3, const_cast<uint8_t*>(frame.bgr));
    } else {
        image.create(original.height, original.width, CV_8UC3);
        for (int y = 0; y < original.height; ++y) {
            cancellation.check();
            std::memcpy(image.ptr(y), frame.bgr + static_cast<std::size_t>(y) * frame.row_stride_bytes, rowBytes);
        }
    }
    RegistrationInput result;
    result.original = image;
    if (std::max(original.width, original.height) > 1280) {
        cv::resize(image, result.working, cv::Size(work.width, work.height), 0, 0, cv::INTER_AREA);
    } else {
        result.working = image;
    }
    cancellation.check();
    result.masks = colorMasks(result.working, cancellation);

    std::array<cv::Mat, 5> distances;
    for (std::size_t i = 0; i < distances.size(); ++i) {
        cancellation.check();
        cv::Mat inverted;
        cv::subtract(cv::Scalar::all(1), result.masks[i], inverted);
        cv::distanceTransform(inverted, distances[i], cv::DIST_L2, cv::DIST_MASK_3);
    }
    for (std::size_t i = 0; i < result.transitions.size(); ++i) {
        auto& transition = result.transitions[i];
        transition.create(work.height, work.width, CV_8UC1);
        for (int y = 0; y < work.height; ++y) {
            cancellation.check();
            const auto* inside = distances[i].ptr<float>(y);
            const auto* outside = distances[i + 1].ptr<float>(y);
            auto* paired = transition.ptr<uint8_t>(y);
            for (int x = 0; x < work.width; ++x) {
                paired[x] = std::max(inside[x], outside[x]) <= 6.f &&
                            std::abs(inside[x] - outside[x]) <= 1.05f &&
                            inside[x] + outside[x] > 0.f;
            }
        }
        std::vector<cv::Point> points;
        cv::findNonZero(transition, points);
        const auto stride = std::max<std::size_t>(1, (points.size() + 8499) / 8500);
        auto& sampled = result.boundarySamples[i];
        sampled.reserve((points.size() + stride - 1) / stride);
        for (std::size_t j = 0; j < points.size(); j += stride) {
            sampled.emplace_back(points[j].x, points[j].y);
        }
    }
    cancellation.check();
    return result;
}

namespace {

constexpr std::array<double, 4> radii{.2, .4, .6, .8};
constexpr int sectorCount = 24;
constexpr double pi = 3.14159265358979323846;
constexpr double minAxis = 58;
using Pixels = std::vector<cv::Point2d>;
using Boundaries = std::array<Pixels, 4>;
using Homography = cv::Matx33d;

Matrix coefficients(const Homography& matrix) {
    Matrix result;
    std::copy_n(matrix.val, result.size(), result.begin());
    return result;
}

Pixels transform(const Homography& matrix, const Pixels& points) {
    Pixels result;
    if (!points.empty()) {
        cv::perspectiveTransform(points, result, matrix);
    }
    return result;
}

double length(cv::Point2d point) {
    return std::sqrt(point.x * point.x + point.y * point.y);
}

std::vector<Homography> seedModels(const RegistrationInput& input, Size work,
                                   const Cancellation& cancellation) {
    std::vector<Homography> seeds;
    const auto kernel = cv::getStructuringElement(cv::MORPH_ELLIPSE, cv::Size(9, 9));
    for (std::size_t ring = 0; ring < radii.size(); ++ring) {
        cancellation.check();
        const auto& boundary = input.transitions[ring];
        cv::Mat bands, labels, stats, centroids;
        cv::dilate(boundary, bands, kernel);
        const int count = cv::connectedComponentsWithStats(bands, labels, stats, centroids);
        const auto area = [&](int label) { return stats.at<int>(label, cv::CC_STAT_AREA); };
        std::vector<int> order(static_cast<std::size_t>(count - 1));
        std::iota(order.begin(), order.end(), 1);
        std::stable_sort(order.begin(), order.end(), [&](int a, int b) { return area(a) > area(b); });
        std::vector<std::vector<cv::Point>> samples;
        for (std::size_t i = 0; i < std::min<std::size_t>(8, order.size()); ++i) {
            cancellation.check();
            const int label = order[i];
            if (area(label) < 90) {
                continue;
            }
            const auto* row = stats.ptr<int>(label);
            const cv::Rect tile(row[cv::CC_STAT_LEFT], row[cv::CC_STAT_TOP],
                                row[cv::CC_STAT_WIDTH], row[cv::CC_STAT_HEIGHT]);
            const cv::Mat component = labels(tile) == label;
            cv::Mat isolated;
            // Labels compare to 255. AND with the 0/1 transition preserves the Reference mask.
            cv::bitwise_and(boundary(tile), component, isolated);
            auto& points = samples.emplace_back();
            cv::findNonZero(isolated, points);
            for (auto& point : points) {
                point += tile.tl();
            }
        }

        std::vector<std::vector<cv::Point>> contours;
        std::vector<cv::Vec4i> hierarchy;
        cv::findContours(input.masks[ring], contours, hierarchy, cv::RETR_LIST, cv::CHAIN_APPROX_NONE);
        std::vector<double> areas;
        areas.reserve(contours.size());
        for (const auto& contour : contours) {
            areas.push_back(cv::contourArea(contour));
        }
        std::vector<std::size_t> contourOrder(contours.size());
        std::iota(contourOrder.begin(), contourOrder.end(), std::size_t{0});
        std::stable_sort(contourOrder.begin(), contourOrder.end(),
                         [&](std::size_t a, std::size_t b) { return areas[a] > areas[b]; });
        for (std::size_t i = 0; i < std::min<std::size_t>(6, contourOrder.size()); ++i) {
            const auto index = contourOrder[i];
            if (areas[index] < 120) {
                continue;
            }
            auto& points = samples.emplace_back();
            for (const auto point : contours[index]) {
                if (point.x > 1 && point.y > 1 && point.x < boundary.cols - 2 && point.y < boundary.rows - 2) {
                    points.push_back(point);
                }
            }
        }

        const double radius = radii[ring];
        for (const auto& points : samples) {
            cancellation.check();
            if (points.size() < 30) {
                continue;
            }
            std::vector<cv::Point2f> sampled;
            const auto stride = std::max<std::size_t>(1, points.size() / 500);
            for (std::size_t i = 0; i < points.size(); i += stride) {
                sampled.emplace_back(static_cast<float>(points[i].x), static_cast<float>(points[i].y));
            }
            cv::RotatedRect ellipse;
            try {
                ellipse = cv::fitEllipseAMS(sampled);
            } catch (const cv::Exception&) {
                continue;
            }
            const double x = ellipse.center.x, y = ellipse.center.y;
            const double a = ellipse.size.width, b = ellipse.size.height, degrees = ellipse.angle;
            const double major = std::max(a, b) / (2 * radius);
            const double minor = std::min(a, b) / (2 * radius);
            if (!std::isfinite(x) || !std::isfinite(y) || !std::isfinite(a) || !std::isfinite(b) ||
                !std::isfinite(degrees) || minor < minAxis * .72 ||
                major > std::max(work.width, work.height) * 1.65 || minor / major < .40 ||
                x < 0 || x >= work.width || y < 0 || y >= work.height) {
                continue;
            }
            const double angle = degrees * (pi / 180);
            const double c = std::cos(angle), s = std::sin(angle);
            const cv::Matx22d ellipseAxes(c / (a / 2) * radius, s / (a / 2) * radius,
                                         -s / (b / 2) * radius, c / (b / 2) * radius);
            const auto gram = ellipseAxes.t() * ellipseAxes;
            cv::Mat values, vectors;
            cv::eigen(gram, values, vectors);  // Rows are the eigenvectors in OpenCV.
            const cv::Matx22d basis(vectors.ptr<double>());
            const cv::Matx22d roots(std::sqrt(values.at<double>(0)), 0,
                                    0, std::sqrt(values.at<double>(1)));
            const auto affine = (basis.t() * roots) * basis;
            const auto shift = -(affine * cv::Vec2d(x, y));
            seeds.emplace_back(affine(0, 0), affine(0, 1), shift[0],
                               affine(1, 0), affine(1, 1), shift[1], 0, 0, 1);
        }
    }
    return seeds;
}

BoundaryGroups gather(const Homography& matrix, const Boundaries& boundaries, double tolerance,
                      const Cancellation& cancellation, RegistrationTrace* trace) {
    BoundaryGroups groups;
    for (std::size_t ring = 0; ring < radii.size(); ++ring) {
        cancellation.check();
        const auto& points = boundaries[ring];
        const auto mapped = transform(matrix, points);
        std::array<std::vector<std::size_t>, sectorCount> indices;
        for (std::size_t i = 0; i < mapped.size(); ++i) {
            const auto point = mapped[i];
            if (std::abs(length(point) - radii[ring]) <= tolerance) {
                const double theta = std::atan2(point.y, point.x);
                const auto sector = static_cast<int>(std::floor((theta + pi) * (sectorCount / (2 * pi))));
                indices[sector % sectorCount].push_back(i);
            }
        }
        for (int sector = 0; sector < sectorCount; ++sector) {
            const auto& sample = indices[sector];
            if (sample.size() < 4) {
                continue;
            }
            auto lower = mapped[sample.front()];
            auto upper = lower;
            for (const auto index : sample) {
                const auto point = mapped[index];
                lower.x = std::min(lower.x, point.x);
                lower.y = std::min(lower.y, point.y);
                upper.x = std::max(upper.x, point.x);
                upper.y = std::max(upper.y, point.y);
            }
            if (length(upper - lower) < radii[ring] * .065) {
                continue;
            }
            auto& selected = groups[ring].emplace_back(SectorSamples{sector, {}}).points;
            const auto count = std::min<std::size_t>(sample.size(), 12);
            const double step = static_cast<double>(sample.size() - 1) / static_cast<double>(count - 1);
            for (std::size_t i = 0; i < count; ++i) {
                // np.linspace computes in double, writes its endpoint explicitly and floors to int.
                const auto position = i == count - 1 ? sample.size() - 1
                    : static_cast<std::size_t>(static_cast<double>(i) * step);
                selected.push_back(points[sample[position]]);
            }
        }
    }
    if (trace) {
        trace->gathered(groups);
    }
    return groups;
}

constexpr int parameterCount = 7;
using Parameters = std::array<double, parameterCount>;

Homography parametersMatrix(const Parameters& p) {
    const auto& [a, b, d, x, y, g, h] = p;
    return {a, b, x, b, d, y, g, h, 1};
}

const char* leastSquaresStep(const cv::Mat& jacobian, const cv::Mat& rhs, Parameters& step) {
    cv::Mat singular, left, rightTranspose;
    cv::SVD::compute(jacobian, singular, left, rightTranspose);
    // NumPy lstsq uses rcond times the largest singular value. OpenCV backSubst
    // uses a different threshold, so reject rank-deficient fits before solving.
    if (!(singular.at<double>(parameterCount - 1) > 1e-5 * singular.at<double>(0))) {
        return "rank_deficient";
    }
    cv::Mat projected = left.t() * rhs;
    cv::divide(projected, singular, projected);
    const cv::Mat solved = rightTranspose.t() * projected;
    double squared = 0;
    for (int i = 0; i < parameterCount; ++i) {
        step[i] = solved.at<double>(i);
        if (!std::isfinite(step[i])) {
            return "nonfinite_step";
        }
        squared += step[i] * step[i];
    }
    return std::sqrt(squared) > .40 ? "step_too_large" : nullptr;
}

std::optional<Homography> fit(const Homography& seed, const Boundaries& boundaries,
                              const Cancellation& cancellation, RegistrationTrace* trace,
                              const char*& failure) {
    Parameters params{1, 0, 1, 0, 0, 0, 0};
    for (const double tolerance : {.074, .055, .040, .028, .023}) {
        const auto groups = gather(parametersMatrix(params) * seed, boundaries, tolerance, cancellation, trace);
        std::size_t usable = 0;
        for (const auto& ring : groups) {
            if (ring.size() >= 3) {
                usable += ring.size();
            }
        }
        if (usable < 10) {
            break;
        }
        Pixels pixels;
        std::vector<double> targets, weights;
        for (std::size_t i = 0; i < groups.size(); ++i) {
            if (groups[i].size() < 3) {
                continue;
            }
            for (const auto& sector : groups[i]) {
                const auto n = sector.points.size();
                pixels.insert(pixels.end(), sector.points.begin(), sector.points.end());
                targets.insert(targets.end(), n, radii[i]);
                weights.insert(weights.end(), n, 1 / std::sqrt(static_cast<double>(n)));
            }
        }
        const auto xy = transform(seed, pixels);
        cv::Mat jacobian(static_cast<int>(xy.size()), parameterCount, CV_64F);
        cv::Mat rhs(jacobian.rows, 1, CV_64F);
        for (int iteration = 0; iteration < 3; ++iteration) {
            cancellation.check();
            const auto mapped = transform(parametersMatrix(params), xy);
            for (std::size_t i = 0; i < xy.size(); ++i) {
                const auto [x, y] = xy[i];
                const double denominator = 1 + (x * params[5] + y * params[6]);
                if (denominator < .45) {
                    failure = "small_denominator";
                    return std::nullopt;
                }
                const double radius = std::max(1e-8, length(mapped[i]));
                const double error = radius - targets[i];
                const double u = mapped[i].x / (radius * denominator);
                const double v = mapped[i].y / (radius * denominator);
                const Parameters row{u * x, u * y + v * x, v * y, u, v,
                                     -radius * x / denominator, -radius * y / denominator};
                const double robust = weights[i] * std::sqrt(std::min(1., .011 / std::max(std::abs(error), 1e-8)));
                auto* weighted = jacobian.ptr<double>(static_cast<int>(i));
                for (int j = 0; j < parameterCount; ++j) {
                    weighted[j] = row[j] * robust;
                }
                rhs.at<double>(static_cast<int>(i)) = -error * robust;
            }
            Parameters step;
            failure = leastSquaresStep(jacobian, rhs, step);
            if (failure) {
                return std::nullopt;
            }
            for (int j = 0; j < parameterCount; ++j) {
                params[j] += step[j];
            }
        }
    }
    const auto matrix = parametersMatrix(params) * seed;
    if (!(std::abs(cv::determinant(matrix)) > 1e-12)) {
        failure = "degenerate_determinant";
        return std::nullopt;
    }
    return matrix;
}

int angularGap(const std::vector<int>& sectors) {
    if (sectors.empty()) {
        return sectorCount;
    }
    int maximum = sectors.front() + sectorCount - sectors.back();
    for (std::size_t i = 1; i < sectors.size(); ++i) {
        maximum = std::max(maximum, sectors[i] - sectors[i - 1]);
    }
    return maximum;
}

bool inMask(cv::Point2d point, const cv::Mat& mask) {
    return point.x >= 0 && point.x < mask.cols && point.y >= 0 && point.y < mask.rows;
}

double roundedColorSupport(int ordered, int valid) {
    const double ratio = static_cast<double>(ordered) / std::max(1, valid);
    const double scaled = ratio * 1000;
    const double lower = std::floor(scaled);
    if (scaled - lower == .5) {
        // Python round(ratio, 3) rounds the original binary64 value.
        const double remainder = std::fma(ratio, 1000., -scaled);
        if (remainder != 0) {
            return (lower + (remainder > 0)) / 1000;
        }
    }
    return roundEven(scaled) / 1000;
}

std::optional<ArcInspection> inspect(const Homography& matrix, const RegistrationInput& input,
                                     Size original, Size work, bool includeArcs,
                                     const Cancellation& cancellation, RegistrationTrace* trace,
                                     const char*& failure) {
    bool invertible = false;
    auto inverse = matrix.inv(cv::DECOMP_LU, &invertible);
    if (!invertible || std::abs(inverse(2, 2)) < 1e-10) {
        failure = "invalid_inverse";
        return std::nullopt;
    }
    const double scale = inverse(2, 2);
    for (auto& coefficient : inverse.val) {
        coefficient /= scale;
    }
    const cv::Point2d projective(inverse(2, 0), inverse(2, 1));
    const double tilt = length(projective);
    if (tilt >= .65) {
        failure = "inspection_tilt_limit";
        return std::nullopt;
    }
    const cv::Point2d center(inverse(0, 2), inverse(1, 2));
    const cv::Matx22d linear(inverse(0, 0) - center.x * projective.x,
                             inverse(0, 1) - center.x * projective.y,
                             inverse(1, 0) - center.y * projective.x,
                             inverse(1, 1) - center.y * projective.y);
    cv::Mat axes;
    cv::SVD::compute(linear, axes);
    const double major = axes.at<double>(0), minor = axes.at<double>(1);
    if (minor < minAxis * .85 || major > std::max(work.width, work.height) * 1.65) {
        failure = "inspection_axis_limits";
        return std::nullopt;
    }
    const auto groups = gather(matrix, input.boundarySamples, std::clamp(2.6 / minor, .016, .034),
                               cancellation, trace);
    constexpr int probesPerSector = 6;
    constexpr int probeCount = sectorCount * probesPerSector;
    Pixels unit;
    unit.reserve(probeCount);
    for (int i = 0; i < probeCount; ++i) {
        const double angle = (i + .5) * (2 * pi / probeCount) - pi;
        unit.emplace_back(std::cos(angle), std::sin(angle));
    }
    const auto probe = [&](double radius) {
        Pixels points;
        points.reserve(unit.size());
        for (const auto& direction : unit) {
            points.push_back(direction * radius);
        }
        auto mapped = transform(inverse, points);
        for (auto& point : mapped) {
            point = {roundEven(point.x), roundEven(point.y)};
        }
        return mapped;
    };

    ArcInspection details{};
    std::array<bool, sectorCount> visible{};
    std::vector<double> errors;
    for (std::size_t i = 0; i < radii.size(); ++i) {
        cancellation.check();
        const double radius = radii[i];
        const auto& inside = input.masks[i];
        const auto& outside = input.masks[i + 1];
        const auto inner = probe(radius - .047);
        const auto outer = probe(radius + .047);
        std::array<bool, sectorCount> nearby{};
        std::array<int, sectorCount> colorOrder{};
        int ordered = 0, valid = 0;
        for (int j = 0; j < probeCount; ++j) {
            if (inMask(inner[j], inside) && inMask(outer[j], outside)) {
                const int sector = j / probesPerSector;
                nearby[sector] = true;
                ++valid;
                const int order = inside.at<uint8_t>(static_cast<int>(inner[j].y), static_cast<int>(inner[j].x)) &
                                  outside.at<uint8_t>(static_cast<int>(outer[j].y), static_cast<int>(outer[j].x));
                colorOrder[sector] += order;
                ordered += order;
            }
        }
        details.colorSupport[i] = roundedColorSupport(ordered, valid);
        auto& ring = details.rings[i];
        ring.radius = radius;
        ring.sectorsVisible = static_cast<int>(std::count(nearby.begin(), nearby.end(), true));
        Pixels retained;
        for (const auto& sector : groups[i]) {
            if (colorOrder[sector.sector] < 2) {
                continue;
            }
            ring.sectors.push_back(sector.sector);
            retained.insert(retained.end(), sector.points.begin(), sector.points.end());
            if (includeArcs) {
                for (std::size_t j = 0; j < sector.points.size(); j += 2) {
                    const auto point = sector.points[j];
                    ring.originalPoints.push_back(workToOriginal({point.x, point.y}, original, work));
                }
            }
        }
        ring.supported = ring.sectors.size() >= 6 && angularGap(ring.sectors) <= 18;
        if (ring.supported) {
            ++details.supportedBoundaries;
            for (const int sector : ring.sectors) {
                visible[sector] = true;
            }
            for (const auto& point : transform(matrix, retained)) {
                errors.push_back(std::abs(length(point) - radius));
            }
        }
    }
    std::vector<int> sectors;
    for (int i = 0; i < sectorCount; ++i) {
        if (visible[i]) {
            sectors.push_back(i);
        }
    }
    details.supportedSectors = static_cast<int>(sectors.size());
    details.maxSectorGap = angularGap(sectors);
    if (!errors.empty()) {
        details.residual = quantile(std::move(errors), .9);
    }
    details.axisRatio = minor / major;
    details.tilt = tilt;
    details.originalCenter = workToOriginal({center.x, center.y}, original, work);
    if (details.supportedBoundaries < 3 || !details.rings.back().supported) {
        details.reason = "insufficient_color_boundaries";
    } else if (details.supportedSectors < 14 || details.maxSectorGap > 10) {
        details.reason = "insufficient_arc_coverage";
    } else if (tilt > .18 || details.axisRatio < .58) {
        details.reason = "severe_projective_geometry";
    } else if (details.residual && *details.residual > .028) {
        details.reason = "inconsistent_arc_fit";
    }
    return details;
}

double strength(const ArcInspection& details) {
    std::size_t sectors = 0;
    for (const auto& ring : details.rings) {
        if (ring.supported) {
            sectors += ring.sectors.size();
        }
    }
    return static_cast<double>(sectors) + details.supportedSectors * .6;
}

bool sameFace(const Homography& first, const Homography& second,
              double centerTolerance = .16, double scaleTolerance = .18) {
    Pixels probes{{0, 0}};
    for (int i = 0; i < 96; i += 24) {
        const double angle = i * (2 * pi / 96);
        probes.emplace_back(std::cos(angle), std::sin(angle));
    }
    const auto both = transform(first * second.inv(), probes);
    return length(both.front()) < centerTolerance &&
           std::all_of(both.begin() + 1, both.end(), [scaleTolerance](auto point) {
               return std::abs(length(point) - 1) < scaleTolerance;
           });
}

}  // namespace

RegistrationResult registerTarget(const RegistrationInput& input, Size original,
                                  const Cancellation& cancellation, RegistrationTrace* trace) {
    // ABI 1 sends the entire upright BGR crop without a marker or a selection.
    const Size work{input.working.cols, input.working.rows};
    const auto seeds = seedModels(input, work, cancellation);
    if (trace) {
        std::vector<Matrix> recorded;
        recorded.reserve(seeds.size());
        for (const auto& seed : seeds) {
            recorded.push_back(coefficients(seed));
        }
        trace->seeds(recorded);
    }
    struct VotedSeed {
        std::size_t votes;
        Homography matrix;
    };
    std::vector<VotedSeed> ranked;
    for (const auto& seed : seeds) {
        const auto groups = gather(seed, input.boundarySamples, .079, cancellation, trace);
        std::array<std::size_t, radii.size()> votes{};
        std::transform(groups.begin(), groups.end(), votes.begin(), [](const auto& ring) { return ring.size(); });
        std::sort(votes.rbegin(), votes.rend());
        if (votes[1] >= 5 && votes[2] >= 3) {
            ranked.push_back({std::accumulate(votes.begin(), votes.end(), std::size_t{0}), seed});
        }
    }
    std::stable_sort(ranked.begin(), ranked.end(), [](const auto& a, const auto& b) { return a.votes > b.votes; });

    struct Hypothesis {
        Homography matrix;
        ArcInspection details;
    };
    std::vector<Homography> tried;
    std::vector<Hypothesis> fitted;
    const auto checked = [&](const Homography& matrix, bool arcs) {
        const char* failure = nullptr;
        auto details = inspect(matrix, input, original, work, arcs, cancellation, trace, failure);
        if (trace) {
            trace->inspected(details, failure);
        }
        return details;
    };
    for (const auto& seed : ranked) {
        cancellation.check();
        if (std::any_of(tried.begin(), tried.end(), [&](const auto& previous) {
                return sameFace(previous, seed.matrix, .032, .05);
            })) {
            continue;
        }
        if (tried.size() >= 16) {
            break;
        }
        tried.push_back(seed.matrix);
        const char* failure = nullptr;
        const auto matrix = fit(seed.matrix, input.boundarySamples, cancellation, trace, failure);
        if (trace) {
            trace->fitted(matrix ? std::optional<Matrix>(coefficients(*matrix)) : std::nullopt, failure);
        }
        if (matrix) {
            if (auto details = checked(*matrix, false)) {
                fitted.push_back({*matrix, std::move(*details)});
            }
        }
    }
    std::stable_sort(fitted.begin(), fitted.end(), [](const auto& a, const auto& b) {
        if (bool(a.details.reason) != bool(b.details.reason)) {
            return !a.details.reason;
        }
        if (strength(a.details) != strength(b.details)) {
            return strength(a.details) > strength(b.details);
        }
        return a.details.residual.value_or(0) < b.details.residual.value_or(0);
    });
    std::vector<Hypothesis> distinct;
    for (auto& candidate : fitted) {
        cancellation.check();
        if (std::none_of(distinct.begin(), distinct.end(), [&](const auto& existing) {
                return sameFace(existing.matrix, candidate.matrix);
            })) {
            distinct.push_back(std::move(candidate));
        }
    }
    std::vector<ArcInspection> hypotheses;
    for (std::size_t i = 0; i < std::min<std::size_t>(4, distinct.size()); ++i) {
        // The same matrix passed inspection before, now include its sampled arcs.
        hypotheses.push_back(checked(distinct[i].matrix, true).value());
    }

    RegistrationResult result;
    if (distinct.empty()) {
        result.reason = "no_supported_arc_model";
    } else {
        const auto& best = distinct.front();
        if (best.details.reason) {
            result.reason = best.details.reason;
        } else if (std::any_of(distinct.begin() + 1, distinct.end(), [&](const auto& other) {
                       return !other.details.reason && strength(other.details) >= .78 * strength(best.details);
                   })) {
            result.reason = "multiple_supported_targets";
        } else {
            const auto originalToWork = originalToWorkMatrix(original, work);
            result.target = RegisteredTarget{coefficients(best.matrix), coefficients(best.matrix.inv()),
                coefficients(best.matrix * Homography(originalToWork.data())),
                std::max(.025, best.details.residual.value() * 2)};
        }
    }
    cancellation.check();
    if (trace) {
        trace->selected(result, hypotheses);
    }
    return result;
}

namespace {

cv::Point2d perpendicular(cv::Point2d axis) {
    return {-axis.y, axis.x};
}

double radians(double angle) {
    return angle * (CV_PI / 180.);
}

double arangeValue(double first, double step, int index) {
    // NumPy arange uses the difference between the first two stored values.
    return index == 0 ? first : first + index * ((first + step) - first);
}

std::vector<cv::Vec3f> sampleLab(const cv::Mat& lab, const Pixels& points, int sectionWidth = 0) {
    if (points.empty()) {
        return {};
    }
    const bool direct = sectionWidth > 0 && sectionWidth < 32767 &&
                        points.size() / sectionWidth < 32767;
    const int width = direct ? sectionWidth : 512;
    const int rows = static_cast<int>((points.size() + width - 1) / width);
    cv::Mat grid(rows, width, CV_32FC2, cv::Scalar(0, 0));
    auto* coordinates = grid.ptr<cv::Vec2f>();
    for (std::size_t i = 0; i < points.size(); ++i) {
        coordinates[i] = {static_cast<float>(points[i].x), static_cast<float>(points[i].y)};
    }
    // Remap the byte Lab image first, including its rounding, then widen to float32.
    cv::Mat sampled;
    cv::remap(lab, sampled, grid, cv::Mat(), cv::INTER_LINEAR, cv::BORDER_REFLECT_101);
    sampled.convertTo(sampled, CV_32F);
    return {sampled.ptr<cv::Vec3f>(), sampled.ptr<cv::Vec3f>() + points.size()};
}

cv::Vec3f meanLab(const cv::Vec3f* row, std::initializer_list<int> indices) {
    cv::Vec3f sum(0, 0, 0);
    for (int i : indices) {
        sum += row[i];
    }
    for (int channel = 0; channel < 3; ++channel) {
        sum[channel] /= static_cast<float>(indices.size());
    }
    return sum;
}

float chromaLength(float a, float b) {
    return std::sqrt(a * a + b * b);
}

float labLength(cv::Vec3f color) {
    return std::sqrt(color[0] * color[0] + color[1] * color[1] + color[2] * color[2]);
}

void sortSeeds(std::vector<TailSeed>& seeds) {
    std::stable_sort(seeds.begin(), seeds.end(), [](const TailSeed& a, const TailSeed& b) {
        return a.strength > b.strength;
    });
}

bool nearSeed(const TailSeed& seed, const std::vector<TailSeed>& others, double distance) {
    return std::any_of(others.begin(), others.end(), [&](const TailSeed& other) {
        return length(seed.center - other.center) < distance;
    });
}

std::vector<TailSeed> tailPeaks(const cv::Mat& lab, const Cancellation& cancellation) {
    cv::Mat image;
    lab.convertTo(image, CV_32F);
    const auto window = cv::Mat::ones(5, 5, CV_8U);
    std::vector<TailSeed> candidates;
    // fast.install_directed collects parallel scale results in this fixed order.
    for (double sigma : {2., 3.5, 6., 10.}) {
        cancellation.check();
        cv::Mat middle, surrounding, light, contours;
        cv::GaussianBlur(image, middle, {}, sigma);
        cv::GaussianBlur(middle, surrounding, {}, 1.65 * sigma);
        cv::extractChannel(middle, light, 0);
        cv::cornerEigenValsAndVecs(light, contours, 9, 3);
        cv::Mat energy(lab.rows, lab.cols, CV_32F);
        std::vector<double> levels;
        levels.reserve(lab.total());
        for (int y = 0; y < lab.rows; ++y) {
            cancellation.check();
            const auto* mid = middle.ptr<cv::Vec3f>(y);
            const auto* outer = surrounding.ptr<cv::Vec3f>(y);
            auto* values = energy.ptr<float>(y);
            for (int x = 0; x < lab.cols; ++x) {
                const cv::Vec3f delta = mid[x] - outer[x];
                const double l = delta[0], a = delta[1] * 1.3, b = delta[2] * 1.3;
                values[x] = static_cast<float>(std::sqrt(l * l + a * a + b * b));
                levels.push_back(values[x]);
            }
        }
        // The array comparison casts the Python scalar floor to float32.
        const auto floor = static_cast<float>(std::max(6., quantile(std::move(levels), .94)));
        for (int y = 0; y < lab.rows; ++y) {
            cancellation.check();
            const auto* mid = middle.ptr<cv::Vec3f>(y);
            const auto* outer = surrounding.ptr<cv::Vec3f>(y);
            const auto* eigen = contours.ptr<cv::Vec<float, 6>>(y);
            auto* values = energy.ptr<float>(y);
            for (int x = 0; x < lab.cols; ++x) {
                const float luma = std::min(1.f, eigen[x][1] / std::max(.25f, .16f * eigen[x][0]));
                const float chroma = chromaLength(mid[x][1] - outer[x][1], mid[x][2] - outer[x][2]);
                values[x] *= std::max(.3f + .7f * luma,
                    std::min(1.f, chroma / std::max(1.f, .6f * values[x])));
            }
        }
        cv::Mat dilated;
        cv::dilate(energy, dilated, window);
        std::vector<TailSeed> peaks;
        for (int y = 0; y < lab.rows; ++y) {
            cancellation.check();
            const auto* values = energy.ptr<float>(y);
            const auto* maxima = dilated.ptr<float>(y);
            for (int x = 0; x < lab.cols; ++x) {
                if (values[x] >= floor && values[x] == maxima[x]) {
                    peaks.push_back({cv::Point2d(x, y), sigma, values[x]});
                }
            }
        }
        sortSeeds(peaks);
        const auto count = std::min<std::size_t>(160, peaks.size());
        candidates.insert(candidates.end(), peaks.begin(), peaks.begin() + count);
    }
    sortSeeds(candidates);
    std::vector<TailSeed> seeds;
    cv::Mat1i cells((lab.rows + 84) / 85, (lab.cols + 84) / 85, 0);
    for (const auto& seed : candidates) {
        auto& cell = cells(static_cast<int>(seed.center.y) / 85, static_cast<int>(seed.center.x) / 85);
        if (cell >= 5 || nearSeed(seed, seeds, 9)) {
            continue;
        }
        ++cell;
        seeds.push_back(seed);
        if (seeds.size() == 115) {
            break;
        }
    }
    return seeds;
}

struct Covariance {
    double xx = 0;
    double xy = 0;
    double yy = 0;
};

Covariance covariance(const Pixels& points, cv::Point2d center, double divisor) {
    Covariance result;
    for (const auto& point : points) {
        const auto offset = point - center;
        result.xx += offset.x * offset.x;
        result.xy += offset.x * offset.y;
        result.yy += offset.y * offset.y;
    }
    result.xx /= divisor;
    result.xy /= divisor;
    result.yy /= divisor;
    return result;
}

cv::Point2d centroid(const Pixels& points) {
    cv::Point2d sum;
    for (const auto& point : points) {
        sum += point;
    }
    return sum * (1. / static_cast<double>(points.size()));
}

struct PrincipalAxis {
    double smaller;
    double larger;
    cv::Point2d axis;
};

PrincipalAxis principalAxis(const Covariance& cov) {
    const double diff = cov.xx - cov.yy;
    const double cross = 2 * cov.xy;
    if (cross == 0) {
        return {std::min(cov.xx, cov.yy), std::max(cov.xx, cov.yy),
                diff > 0 ? cv::Point2d(1, 0) : cv::Point2d(0, 1)};
    }
    const double spread = std::hypot(diff, cross);
    const double larger = .5 * (cov.xx + cov.yy + spread);
    const double smaller = std::max(cov.xx, cov.yy) / larger * std::min(cov.xx, cov.yy)
                         - cov.xy / larger * cov.xy;
    // Positive-trace 2x2 LAPACK rotation. The sign fixes the order of the two ends.
    const double cs = diff >= 0 ? diff + spread : diff - spread;
    cv::Point2d axis = std::abs(cs) > std::abs(cross)
        ? cv::Point2d(-cross / cs, 1) : cv::Point2d(1, -cs / cross);
    axis *= 1. / length(axis);
    if (diff >= 0) {
        axis = perpendicular(axis);
    }
    return {smaller, larger, axis};
}

std::optional<TailSeed> compactCollar(const cv::Mat& lab, const TailSeed& seed,
                                      const Cancellation& cancellation) {
    cancellation.check();
    const double sigma = seed.scale;
    const auto center = sampleLab(lab, {seed.center})[0];
    if (center[0] < 185 || sigma < 3) {
        return std::nullopt;
    }
    const int radius = static_cast<int>(roundEven(sigma * 4));
    const int x = static_cast<int>(seed.center.x), y = static_cast<int>(seed.center.y);
    if (x < radius || x >= lab.cols - radius || y < radius || y >= lab.rows - radius) {
        return std::nullopt;
    }
    const int size = 2 * radius + 1;
    const auto chip = lab(cv::Rect(x - radius, y - radius, size, size));
    cv::Mat1b similar(size, size);
    for (int yy = 0; yy < size; ++yy) {
        for (int xx = 0; xx < size; ++xx) {
            const auto pixel = chip.at<cv::Vec3b>(yy, xx);
            similar(yy, xx) = pixel[0] >= center[0] - 20.f &&
                chromaLength(pixel[1] - center[1], pixel[2] - center[2]) < 22.f;
        }
    }
    cv::Mat1i regions, stats;
    cv::Mat centers;
    cv::connectedComponentsWithStats(similar, regions, stats, centers);
    const int region = regions(radius, radius);
    const int left = stats(region, cv::CC_STAT_LEFT), top = stats(region, cv::CC_STAT_TOP);
    const int width = stats(region, cv::CC_STAT_WIDTH), height = stats(region, cv::CC_STAT_HEIGHT);
    const int area = stats(region, cv::CC_STAT_AREA);
    const double square = sigma * sigma;
    if (region == 0 || area < 1.8 * square || area > 14 * square ||
        std::min(left, top) < 1 || std::max(left + width, top + height) > 2 * radius ||
        std::max(width, height) > 1.6 * std::min(width, height)) {
        return std::nullopt;
    }
    Pixels points;
    std::vector<double> flank;
    const double inner = (1.7 * sigma) * (1.7 * sigma);
    const double outer = (3.4 * sigma) * (3.4 * sigma);
    for (int yy = 0; yy < size; ++yy) {
        for (int xx = 0; xx < size; ++xx) {
            if (regions(yy, xx) == region) {
                points.emplace_back(xx, yy);
            }
            const auto dx = xx - radius, dy = yy - radius;
            const int distanceSquared = dx * dx + dy * dy;
            if (inner <= distanceSquared && distanceSquared <= outer) {
                flank.push_back(chip.at<cv::Vec3b>(yy, xx)[0]);
            }
        }
    }
    const auto shape = principalAxis(covariance(points, centroid(points), static_cast<double>(area - 1)));
    if (shape.larger > 3.1 * std::max(.25, shape.smaller) ||
        center[0] - quantile(std::move(flank), .5) < 43) {
        return std::nullopt;
    }
    constexpr int angleCount = 120, positions = 14, offsets = 9;
    std::array<cv::Point2d, angleCount> axes;
    Pixels lattice;
    lattice.reserve(angleCount * positions * offsets);
    for (int angle = 0; angle < angleCount; ++angle) {
        const double theta = angle * CV_PI / 60.;
        const cv::Point2d axis(std::cos(theta), std::sin(theta));
        axes[angle] = axis;
        for (int p = 0; p < positions; ++p) {
            const auto section = seed.center + axis * (arangeValue(3.3, .67, p) * sigma);
            for (int s = -4; s <= 4; ++s) {
                lattice.push_back(section + perpendicular(axis) * (s * sigma * 1.17));
            }
        }
    }
    const auto colors = sampleLab(lab, lattice);
    std::array<float, angleCount> scores{};
    for (int angle = 0; angle < angleCount; ++angle) {
        std::array<float, 9> response{};
        for (int p = 1; p < 10; ++p) {
            const auto* row = colors.data() + (angle * positions + p) * offsets;
            const auto middle = meanLab(row, {3, 4, 5}), side = meanLab(row, {0, 1, 7, 8});
            const auto darkness = std::clamp(center[0] - 55.f - middle[0], 0.f, 130.f);
            const auto saturation = chromaLength(middle[1] - 128.f, middle[2] - 128.f);
            const auto chroma = chromaLength(middle[1] - side[1], middle[2] - side[2]);
            const auto separation = std::min((row[0][0] + row[1][0]) * .5f,
                                             (row[7][0] + row[8][0]) * .5f) - middle[0];
            response[p - 1] = std::sqrt(darkness * saturation) + .4f * chroma +
                              .3f * std::clamp(separation, -30.f, 70.f);
        }
        // NumPy pairwise sum for nine contiguous float32 values.
        scores[angle] = (((response[0] + response[1]) + (response[2] + response[3])) +
                         ((response[4] + response[5]) + (response[6] + response[7])) +
                         response[8]) / 9.f;
    }
    const auto best = static_cast<int>(std::max_element(scores.begin(), scores.end()) - scores.begin());
    if (scores[best] < 63.f || scores[best] - scores[(best + angleCount / 2) % angleCount] < 14.f) {
        return std::nullopt;
    }
    return TailSeed{seed.center, sigma, scores[best], -axes[best], "collar"};
}

TailSeed tailSpine(const cv::Mat& lab, TailSeed seed, const Cancellation& cancellation) {
    cancellation.check();
    constexpr int angleCount = 57, positionCount = 51;
    constexpr std::array<double, 11> offsets{-4.4, -3, -2, -1, -.34, 0, .34, 1, 2, 3, 4.4};
    std::array<double, positionCount> distances, weights;
    std::array<cv::Point2d, angleCount> axes;
    for (int p = 0; p < positionCount; ++p) {
        distances[p] = arangeValue(3.4, .84, p) * seed.scale;
        weights[p] = 1 + .005 * distances[p];
    }
    Pixels lattice;
    lattice.reserve(angleCount * positionCount * offsets.size());
    for (int a = 0; a < angleCount; ++a) {
        const double angle = radians(a - 28);
        const auto axis = *seed.axis * std::cos(angle) + perpendicular(*seed.axis) * std::sin(angle);
        axes[a] = axis;
        for (double distance : distances) {
            const auto center = seed.center + axis * distance;
            for (double offset : offsets) {
                lattice.push_back(center + perpendicular(axis) * (offset * seed.scale));
            }
        }
    }
    const auto colors = sampleLab(lab, lattice);
    const auto tone = sampleLab(lab, {seed.center})[0];
    double best = -1;
    int bestAngle = 0, bestCount = 0, bestEnd = 0;
    const auto totalWeight = std::accumulate(weights.begin(), weights.end(), 0.);
    for (int a = 0; a < angleCount; ++a) {
        double weighted = 0;
        int count = 0, end = 0;
        for (int p = 0; p < positionCount; ++p) {
            const auto* row = colors.data() + (a * positionCount + p) * offsets.size();
            const auto core = meanLab(row, {4, 5, 6}), flank = meanLab(row, {1, 2, 8, 9});
            const bool sameTone = chromaLength(core[1] - tone[1], core[2] - tone[2]) < 32.f;
            const float light = std::clamp((core[0] - tone[0] + 95.f) / 50.f, 0.f, 1.f);
            const float contrast = std::clamp(core[0] - flank[0] - 8.f, 0.f, 45.f);
            const bool stable = std::min(row[2][0], row[8][0]) < core[0] - 8.f;
            const float response = sameTone && stable ? contrast * light : 0.f;
            weighted += response * weights[p];
            if (response > 9.f) {
                ++count;
                end = p;
            }
        }
        const double strength = weighted / totalWeight;
        if (strength > best) {
            best = strength;
            bestAngle = a;
            bestCount = count;
            bestEnd = end;
        }
    }
    if (best >= 6 && bestCount >= 8) {
        seed.axis = axes[bestAngle];
        seed.directionSupport = best;
        seed.spineExtent = distances[bestEnd];
    }
    return seed;
}

std::vector<TailSeed> collarSeeds(const cv::Mat& working, const cv::Mat& lab,
                                  const Cancellation& cancellation) {
    cv::Mat hsv;
    cv::cvtColor(working, hsv, cv::COLOR_BGR2HSV);
    std::array<cv::Mat, 3> channels;
    cv::split(hsv, channels.data());
    std::array<std::size_t, 256> histogram{};
    for (int y = 0; y < hsv.rows; ++y) {
        const auto* row = channels[1].ptr<uint8_t>(y);
        for (int x = 0; x < hsv.cols; ++x) {
            ++histogram[row[x]];
        }
    }
    const double satFloor = std::max(60., percentile(histogram, hsv.total(), 50.));
    cv::Mat1b foreground(hsv.rows, hsv.cols);
    for (int y = 0; y < hsv.rows; ++y) {
        const auto* sat = channels[1].ptr<uint8_t>(y);
        const auto* light = channels[2].ptr<uint8_t>(y);
        for (int x = 0; x < hsv.cols; ++x) {
            foreground(y, x) = sat[x] > satFloor && light[x] > 45;
        }
    }
    const auto kernel = cv::getStructuringElement(cv::MORPH_ELLIPSE, {5, 5});
    std::vector<TailSeed> seeds;
    for (int angle = 0; angle < 180; angle += 9) {
        cancellation.check();
        cv::Mat1b lut(1, 256);
        for (int hue = 0; hue < 256; ++hue) {
            lut(0, hue) = std::abs((hue - angle + 270) % 180 - 90) <= 9;
        }
        cv::Mat mask;
        cv::LUT(channels[0], lut, mask);
        cv::bitwise_and(mask, foreground, mask);
        cv::morphologyEx(mask, mask, cv::MORPH_OPEN, kernel);
        cv::Mat1i components, stats;
        cv::Mat centers;
        cv::connectedComponentsWithStats(mask, components, stats, centers);
        for (int i = 1; i < stats.rows; ++i) {
            const int x = stats(i, cv::CC_STAT_LEFT), y = stats(i, cv::CC_STAT_TOP);
            const int width = stats(i, cv::CC_STAT_WIDTH), height = stats(i, cv::CC_STAT_HEIGHT);
            const int area = stats(i, cv::CC_STAT_AREA);
            if (area < 95 || area > 3900 || std::min(width, height) < 8 || std::max(width, height) > 93) {
                continue;
            }
            cancellation.check();
            Pixels points;
            std::array<std::vector<double>, 3> tones;
            for (int yy = y; yy < y + height; ++yy) {
                for (int xx = x; xx < x + width; ++xx) {
                    if (components(yy, xx) == i) {
                        points.emplace_back(xx, yy);
                        const auto pixel = lab.at<cv::Vec3b>(yy, xx);
                        for (int channel = 0; channel < 3; ++channel) {
                            tones[channel].push_back(pixel[channel]);
                        }
                    }
                }
            }
            const auto center = centroid(points);
            const auto shape = principalAxis(covariance(points, center, static_cast<double>(area)));
            const double shortSide = std::sqrt(shape.smaller), longSide = std::sqrt(shape.larger);
            const double aspect = longSide / shortSide;
            if (aspect < 1.16 || aspect > 4) {
                continue;
            }
            const cv::Vec3d tone(quantile(std::move(tones[0]), .5), quantile(std::move(tones[1]), .5),
                                 quantile(std::move(tones[2]), .5));
            constexpr int steps = 12, offsets = 9;
            std::array<cv::Point2d, 2 * steps> ends;
            Pixels lattice;
            lattice.reserve(ends.size() * offsets);
            for (int side : {-1, 1}) {
                for (int p = 0; p < steps; ++p) {
                    const double along = p == steps - 1 ? 4.1 : 1.7 + p * ((4.1 - 1.7) / (steps - 1));
                    const auto end = center + (shape.axis * side) * (along * longSide);
                    ends[(side == 1 ? steps : 0) + p] = end;
                    for (int s = 0; s < offsets; ++s) {
                        lattice.push_back(end + perpendicular(shape.axis) * ((-1. + s * .25) * shortSide));
                    }
                }
            }
            const auto colors = sampleLab(lab, lattice);
            double best = -1;
            float bestCompact = 0;
            double bestBrightness = 0;
            int bestIndex = 0;
            for (int p = 0; p < static_cast<int>(ends.size()); ++p) {
                const auto* row = colors.data() + p * offsets;
                const auto inner = meanLab(row, {3, 4, 5}), outer = meanLab(row, {0, 8});
                const cv::Vec3d delta(inner[0] - tone[0], inner[1] - tone[1], inner[2] - tone[2]);
                const double brightness = delta[0];
                const float compact = labLength(inner - outer);
                const double quality = std::max(0., brightness) * .48 + .42f * compact +
                                       .13 * std::sqrt(delta.dot(delta));
                if (quality > best) {
                    best = quality;
                    bestIndex = p;
                    bestCompact = compact;
                    bestBrightness = brightness;
                }
            }
            if (best >= 34 && bestCompact >= 17.f && bestBrightness >= 16) {
                seeds.push_back({ends[bestIndex], shortSide, best,
                                 shape.axis * (bestIndex < steps ? -1 : 1), "component"});
            }
        }
    }
    sortSeeds(seeds);
    std::vector<TailSeed> kept;
    for (const auto& seed : seeds) {
        if (!nearSeed(seed, kept, 26)) {
            kept.push_back(seed);
            if (kept.size() == 32) {
                break;
            }
        }
    }
    return kept;
}

bool onFace(const Matrix& matrix, cv::Point2d point) {
    const double x = point.x * matrix[0] + point.y * matrix[1] + matrix[2];
    const double y = point.x * matrix[3] + point.y * matrix[4] + matrix[5];
    const double w = point.x * matrix[6] + point.y * matrix[7] + matrix[8];
    return std::sqrt(x * x + y * y) <= 1.045 * std::abs(w);
}

bool inside(cv::Point2d point, const cv::Mat& lab, int margin) {
    return point.x >= margin && point.y >= margin &&
           point.x <= lab.cols - margin - 1 && point.y <= lab.rows - margin - 1;
}

StripResponse sectionResponse(const std::vector<cv::Vec3f>& colors, int width, int first,
                              int count, const std::vector<int>& radii, const Cancellation& cancellation) {
    std::vector<float> packed;
    packed.reserve(colors.size() * 3);
    for (const auto& color : colors) {
        packed.insert(packed.end(), color.val, color.val + 3);
    }
    return stripResponse(packed, static_cast<int>(colors.size()) / width, width,
                         first, count, radii, cancellation);
}

std::vector<SeedDirection> directionsFromSeed(const cv::Mat& lab, const Matrix& matrix,
                                            const TailSeed& seed, const Cancellation& cancellation) {
    if (seed.directionSupport <= 0) {
        return {};
    }
    constexpr int angleCount = 9, positions = 50, offsets = 21;
    std::array<SeedDirection, angleCount> directions{};
    std::array<std::array<double, positions>, angleCount> best{};
    std::vector<std::pair<int, int>> usable;
    Pixels lattice;
    const double diagonal = std::hypot(lab.cols, lab.rows);
    for (int a = 0; a < angleCount; ++a) {
        cancellation.check();
        const double theta = radians(-6 + a * 1.5);
        const auto axis = *seed.axis * std::cos(theta) + perpendicular(*seed.axis) * std::sin(theta);
        directions[a].axis = axis;
        bool towardsPaper = false;
        for (int p = 0; p < 32; ++p) {
            const double distance = p == 31 ? diagonal : 27. + p * ((diagonal - 27.) / 31.);
            if (onFace(matrix, seed.center + axis * distance)) {
                towardsPaper = true;
                break;
            }
        }
        if (!towardsPaper) {
            continue;
        }
        for (int p = 0; p < positions; ++p) {
            const auto center = seed.center + axis * (28. + p * 12.);
            if (!inside(center, lab, 3)) {
                continue;
            }
            usable.emplace_back(a, p);
            for (int s = 0; s < offsets; ++s) {
                lattice.push_back(center + perpendicular(axis) * (-30. + s * 3.));
            }
        }
    }
    if (usable.empty()) {
        return {};
    }
    const auto colors = sampleLab(lab, lattice, offsets);
    const auto response = sectionResponse(colors, offsets, 7, 7, {1, 2, 3, 4, 5, 6, 7}, cancellation);
    for (std::size_t row = 0; row < usable.size(); ++row) {
        const auto [a, p] = usable[row];
        for (int s = 0; s < 7; ++s) {
            best[a][p] = std::max(best[a][p], (response.strength[row * 7 + s] - 8.f) - .9 * std::abs(s - 3));
        }
    }
    constexpr std::array<std::pair<int, int>, 7> windows{
        {{0, 8}, {6, 15}, {12, 21}, {18, 30}, {26, 39}, {35, 49}, {5, 48}}};
    for (int a = 0; a < angleCount; ++a) {
        double quality = 0;
        for (const auto& [first, last] : windows) {
            double total = 0;
            int covered = 0;
            for (int p = first; p < last; ++p) {
                total += std::min(best[a][p], 42.);
                covered += best[a][p] >= 7;
            }
            quality = std::max(quality, (total / (last - first)) * (static_cast<double>(covered) / (last - first)));
        }
        directions[a].quality = quality * std::clamp((directions[a].axis.dot(*seed.axis) - .82) / .14, 0., 1.);
    }
    std::array<int, angleCount> order{};
    std::iota(order.begin(), order.end(), 0);
    std::stable_sort(order.begin(), order.end(), [&](int a, int b) {
        return directions[a].quality > directions[b].quality;
    });
    const bool collar = std::strcmp(seed.source, "collar") == 0;
    std::vector<int> picked;
    std::vector<SeedDirection> result;
    for (int a : order) {
        if (directions[a].quality < (collar ? 3 : 6)) {
            break;
        }
        if (!collar && std::any_of(picked.begin(), picked.end(), [a](int old) { return std::abs(a - old) <= 1; })) {
            continue;
        }
        picked.push_back(a);
        result.push_back(directions[a]);
    }
    return result;
}

constexpr int traceCenter = 32;
constexpr int traceWidth = 2 * traceCenter + 1;

struct ShaftSection {
    double position;
    cv::Point2d center;
    int shift = 0;
    float strength = 0;
    double width = 0;
    cv::Vec3f ink{};
};

struct ShaftProfile {
    std::vector<ShaftSection> sections;
    std::vector<cv::Vec3f> colors;
};

float channelDot(cv::Vec3f first, cv::Vec3f second) {
    return first[0] * second[0] + first[1] * second[1] + first[2] * second[2];
}

void sampleSections(const cv::Mat& lab, cv::Point2d axis, int search,
                    ShaftProfile& profile, const Cancellation& cancellation) {
    Pixels lattice;
    const auto normal = perpendicular(axis);
    if (profile.sections.empty()) {
        return;
    }
    lattice.reserve(profile.sections.size() * traceWidth);
    for (const auto& section : profile.sections) {
        for (int s = -traceCenter; s <= traceCenter; ++s) {
            lattice.push_back(section.center + normal * s);
        }
    }
    profile.colors = sampleLab(lab, lattice, traceWidth);
    const int count = 2 * search + 1;
    const auto response = sectionResponse(profile.colors, traceWidth, traceCenter - search,
        count, {2, 3, 4, 5, 6, 8, 10, 13, 16, 20, 23}, cancellation);
    for (std::size_t row = 0; row < profile.sections.size(); ++row) {
        const auto* strength = response.strength.data() + row * count;
        const double penalty = search > 3 ? .8 : 1.5;
        int best = 0;
        for (int s = 1; s < count; ++s) {
            if (strength[s] - std::abs(s - search) * penalty >
                strength[best] - std::abs(best - search) * penalty) {
                best = s;
            }
        }
        auto& section = profile.sections[row];
        section.shift = best - search;
        const int radius = static_cast<int>(response.chosenRadius[row * count + best]);
        const auto* colors = profile.colors.data() + row * traceWidth + traceCenter + section.shift;
        section.ink = colors[0];
        const auto delta = section.ink - (colors[-radius] + colors[radius]) * .5f;
        const float power = channelDot(delta, delta);
        std::array<double, 2> edges{};
        for (int side : {-1, 1}) {
            int sample = 1;
            while (sample <= radius && channelDot(section.ink - colors[side * sample], delta) < .56f * power) {
                ++sample;
            }
            edges[(side + 1) / 2] = sample - .5;
        }
        section.width = edges[0] + edges[1];
        const double balance = std::min(edges[0], edges[1]) / std::max(edges[0], edges[1]);
        if (balance >= .30 && section.width < 2 * radius && section.width >= 2) {
            section.strength = strength[best];
        }
    }
}

ShaftProfile objectProfile(const cv::Mat& lab, cv::Point2d origin, cv::Point2d axis,
                           double distance, int search, const Cancellation& cancellation) {
    ShaftProfile profile;
    for (double position = -60; position < distance; position += 2) {
        const auto center = origin + axis * position;
        if (inside(center, lab, 1)) {
            profile.sections.push_back({position, center});
        }
    }
    sampleSections(lab, axis, search, profile, cancellation);
    return profile;
}

std::vector<std::pair<int, int>> supportRuns(const cv::Mat1b& supports, int gap) {
    if (supports.empty()) {
        return {};
    }
    cv::Mat1b linked;
    cv::morphologyEx(supports, linked, cv::MORPH_CLOSE, cv::Mat::ones(1, gap + 1, CV_8U));
    std::vector<std::pair<int, int>> runs;
    int first = 0;
    for (int i = 0; i <= linked.cols; ++i) {
        const bool current = i < linked.cols && linked(0, i);
        const bool previous = i > 0 && linked(0, i - 1);
        if (current && !previous) {
            first = i;
        } else if (previous && !current) {
            runs.emplace_back(first, i);
        }
    }
    return runs;
}

cv::Vec3f medianLab(std::array<std::vector<double>, 3>& tones) {
    return {static_cast<float>(quantile(std::move(tones[0]), .5)),
            static_cast<float>(quantile(std::move(tones[1]), .5)),
            static_cast<float>(quantile(std::move(tones[2]), .5))};
}

std::vector<ShaftFragment> traceParts(const ShaftProfile& profile, cv::Point2d axis, bool loose) {
    if (profile.sections.empty()) {
        return {};
    }
    const auto normal = perpendicular(axis);
    cv::Mat1b supported(1, static_cast<int>(profile.sections.size()));
    for (int i = 0; i < supported.cols; ++i) {
        const auto& section = profile.sections[i];
        supported(0, i) = section.position > 11 && section.strength >= (loose ? 14.f : 10.f);
    }
    std::vector<ShaftFragment> parts;
    for (const auto& [first, last] : supportRuns(supported, 5)) {
        Pixels points;
        std::vector<double> widths, strengths;
        std::array<std::vector<double>, 3> inks;
        for (int i = first; i < last; ++i) {
            if (!supported(0, i)) {
                continue;
            }
            const auto& section = profile.sections[i];
            points.push_back(section.center + normal * section.shift);
            widths.push_back(section.width);
            strengths.push_back(section.strength);
            for (int c = 0; c < 3; ++c) {
                inks[c].push_back(section.ink[c]);
            }
        }
        const double count = static_cast<double>(points.size());
        if (count < (loose ? 12 : 8) || count < .55 * (last - first)) {
            continue;
        }
        parts.push_back({std::move(points), quantile(std::move(widths), .5),
                         quantile(std::move(strengths), .5), medianLab(inks), count / (last - first)});
    }
    return parts;
}

Pixels fragmentPoints(const std::vector<ShaftFragment>& parts) {
    Pixels points;
    for (const auto& part : parts) {
        points.insert(points.end(), part.points.begin(), part.points.end());
    }
    return points;
}

ShaftTrack fitShaft(std::vector<ShaftFragment> parts) {
    const auto points = fragmentPoints(parts);
    std::vector<cv::Point2f> fitPoints;
    fitPoints.reserve(points.size());
    for (auto point : points) {
        fitPoints.emplace_back(static_cast<float>(point.x), static_cast<float>(point.y));
    }
    cv::Vec4f line;
    cv::fitLine(fitPoints, line, cv::DIST_HUBER, 0, .01, .01);
    const cv::Point2d origin(line[2], line[3]);
    cv::Point2d axis(line[0], line[1]);
    axis *= 1. / length(axis);
    if ((std::abs(axis.x) >= std::abs(axis.y) ? axis.x : axis.y) < 0) {
        axis = -axis;
    }
    double lo = std::numeric_limits<double>::infinity(), hi = -lo;
    std::vector<double> residuals;
    for (const auto& point : points) {
        const auto offset = point - origin;
        const double along = offset.dot(axis);
        lo = std::min(lo, along);
        hi = std::max(hi, along);
        residuals.push_back(std::abs(offset.dot(perpendicular(axis))));
    }
    double width = 0, contrast = 0, support = 0;
    cv::Vec3d color(0, 0, 0);
    for (const auto& part : parts) {
        const double weight = static_cast<double>(part.points.size());
        width += weight * part.width;
        contrast += weight * part.contrast;
        for (int c = 0; c < 3; ++c) {
            color[c] += part.color[c] * weight;
        }
        support += weight * part.support;
    }
    const double count = static_cast<double>(points.size());
    return {std::move(parts), origin, axis, {origin + axis * lo, origin + axis * hi},
            quantile(std::move(residuals), .9), width / count, contrast / count,
            color * (1. / count), support / count, hi - lo};
}

Pixels alignedInliers(const Pixels& points, const TailSeed& seed, cv::Point2d direction,
                      const Cancellation& cancellation) {
    const double limit = std::max(4.5, seed.scale * .90);
    double best = -std::numeric_limits<double>::infinity();
    Pixels inliers;
    for (std::size_t i = 0; i < points.size(); i += 12) {
        cancellation.check();
        const auto first = points[i];
        for (std::size_t j = 0; j < points.size(); j += 9) {
            const auto delta = points[j] - first;
            if (delta.dot(direction) <= 38) {
                continue;
            }
            const auto axis = delta * (1. / length(delta));
            const auto normal = perpendicular(axis);
            const double miss = std::abs((seed.center - first).dot(normal));
            if (miss >= limit || axis.dot(direction) <= .999) {
                continue;
            }
            Pixels members;
            for (const auto& point : points) {
                if (std::abs((point - first).dot(normal)) < 1.65) {
                    members.push_back(point);
                }
            }
            const double rank = static_cast<double>(members.size()) - 1.5 * miss;
            if (rank > best) {
                best = rank;
                inliers = std::move(members);
            }
        }
    }
    return inliers;
}

std::optional<SeedRay> fitSeedRay(const cv::Mat& lab, const Matrix& matrix, const TailSeed& seed,
                                 cv::Point2d direction, const Cancellation& cancellation) {
    const double diagonal = std::hypot(lab.rows, lab.cols);
    const auto parts = traceParts(objectProfile(lab, seed.center, direction, std::min(diagonal, 680.),
                                                8, cancellation), direction, true);
    if (parts.empty()) {
        return std::nullopt;
    }
    auto inliers = alignedInliers(fragmentPoints(parts), seed, direction, cancellation);
    if (inliers.size() < 23) {
        return std::nullopt;
    }
    const auto& first = parts.front();
    std::vector<ShaftFragment> initialParts;
    initialParts.push_back({std::move(inliers), first.width, first.contrast, first.color, 1.});
    const auto initial = fitShaft(std::move(initialParts));
    const auto normal = perpendicular(initial.axis);
    const double miss = (seed.center - initial.origin).dot(normal);
    const double alignment = initial.axis.dot(direction);
    if (std::abs(miss) > std::max(10., seed.scale * 1.7) || std::abs(alignment) < .994) {
        return std::nullopt;
    }
    direction = initial.axis * (alignment < 0 ? -1 : 1);
    const auto origin = seed.center - normal * miss;
    auto continuation = traceParts(objectProfile(lab, origin, direction, diagonal, 2, cancellation),
                                    direction, false);
    std::vector<ShaftFragment> connected;
    double end = 0, evidence = 0;
    std::size_t count = 0;
    const bool collar = std::strcmp(seed.source, "collar") == 0;
    for (auto& part : continuation) {
        const double lo = (part.points.front() - origin).dot(direction);
        const double hi = (part.points.back() - origin).dot(direction);
        const bool fromTail = end <= seed.spineExtent + 32 && part.points.size() >= 26;
        const double gap = lo - end;
        double gapLimit = connected.empty() ? (collar ? 410 : 110) : 54;
        if (fromTail) {
            gapLimit = std::max(gapLimit, std::min(164., seed.spineExtent * .72));
        }
        if (gap > gapLimit || (!connected.empty() && !fromTail && gap > 16 &&
            (labLength(part.color - connected.back().color) > 55.f || part.points.size() < 14))) {
            break;
        }
        if (part.width > 31 || (!collar && part.width > 16)) {
            continue;
        }
        count += part.points.size();
        evidence += static_cast<double>(part.points.size()) * std::min(1., part.contrast / 30.);
        connected.push_back(std::move(part));
        end = hi;
    }
    if (count < 24) {
        return std::nullopt;
    }
    auto track = fitShaft(std::move(connected));
    if (track.length < 48 || track.residual > 2.5) {
        return std::nullopt;
    }
    const auto points = fragmentPoints(track.parts);
    if (std::none_of(points.begin(), points.end(), [&](const auto& point) { return onFace(matrix, point); })) {
        return std::nullopt;
    }
    const double angle = std::acos(std::clamp(direction.dot(*seed.axis), -1., 1.));
    const double rank = std::min(220., 2.6 * evidence) + .10 * std::min(end, 550.) - 950 * (angle * angle) +
                        std::min(seed.strength, 100.) - 22 * track.residual - 9 * std::abs(miss);
    const auto directed = track.axis * (track.axis.dot(direction) < 0 ? -1 : 1);
    if ((track.ends[1] - track.ends[0]).dot(directed) < 0) {
        std::swap(track.ends[0], track.ends[1]);
    }
    return SeedRay{rank, std::move(track), directed};
}

bool followsPrintedRing(const Matrix& matrix, const ShaftTrack& track) {
    Pixels points, paper;
    for (int i = 0; i <= 12; ++i) {
        points.push_back(track.ends[0] + (track.ends[1] - track.ends[0]) * (i * (1. / 12)));
    }
    cv::perspectiveTransform(points, paper, Homography(matrix.data()));
    std::vector<double> radii, distances;
    for (auto point : paper) {
        const double radius = std::sqrt(point.x * point.x + point.y * point.y);
        radii.push_back(radius);
        distances.push_back(std::abs(radius - roundEven(radius * 10) / 10));
    }
    const auto [low, high] = std::minmax_element(radii.begin(), radii.end());
    const double span = *high - *low;
    return (span < .065 && quantile(std::move(distances), .5) < .018) ||
           (span < .085 && quantile(std::move(radii), .5) > .86 && track.width <= 8);
}

struct TipProposal {
    double quality;
    cv::Point2d point;
};

std::optional<TipProposal> visibleObjectTip(const cv::Mat& lab, const Matrix& matrix,
                                            const SeedRay& ray, const Cancellation& cancellation) {
    const auto& track = ray.track;
    const auto direction = ray.direction;
    const auto origin = track.ends[0];
    const auto profile = objectProfile(lab, origin, direction, std::hypot(lab.rows, lab.cols), 1, cancellation);
    const auto& sections = profile.sections;
    const int size = static_cast<int>(sections.size());
    const double observed = (track.ends[1] - origin).dot(direction);
    const double widthLimit = std::min(25., std::max(9., track.width * 1.15));
    std::vector<double> measured;
    for (const auto& point : fragmentPoints(track.parts)) {
        measured.push_back((point - origin).dot(direction));
    }
    std::vector<uint8_t> narrow;
    for (const auto& section : sections) {
        narrow.push_back(section.strength >= 12.f && section.width >= 3 && section.width <= widthLimit);
    }
    const auto color = [&](int row, int offset) {
        return profile.colors[row * traceWidth + traceCenter + offset];
    };
    std::vector<TipProposal> endings;
    for (int stop = 11; stop + 16 < size; ++stop) {
        cancellation.check();
        const auto& section = sections[stop];
        if (!narrow[stop] || !onFace(matrix, section.center) ||
            section.position <= std::max(30., observed - 100) || section.position >= observed + 19 ||
            std::accumulate(narrow.begin() + stop + 1, narrow.begin() + stop + 5, 0) > 2 ||
            std::none_of(measured.begin(), measured.end(), [&](double position) {
                return std::abs(position - section.position) <= 9;
            })) {
            continue;
        }
        std::vector<double> widths;
        for (int i = stop - 10; i <= stop; ++i) {
            if (narrow[i]) {
                widths.push_back(sections[i].width);
            }
        }
        if (widths.size() < 5) {
            continue;
        }
        const auto [lo, hi] = std::minmax_element(widths.begin(), widths.end());
        const double width = quantile(widths, .5);
        if (*hi - *lo > std::max(8., width * .85)) {
            continue;
        }
        const int flank = std::clamp(static_cast<int>(roundEven(width / 2)) + 5, 8, 18);
        std::array<std::vector<double>, 3> patch;
        for (int i = stop + 2; i < stop + 15; ++i) {
            const auto background = (color(i, -flank) + color(i, flank)) * .5f;
            for (int c = 0; c < 3; ++c) {
                patch[c].push_back(background[c]);
            }
        }
        const auto bg = medianLab(patch);
        int clear = 0, nearClear = 0;
        for (int i = stop + 2; i < stop + 15; ++i) {
            const auto left = color(i, -flank), right = color(i, flank);
            const auto background = (left + right) * .5f;
            if (labLength(color(i, 0) - background) <= 15.f && labLength(background - bg) < 26.f &&
                labLength(left - right) < 33.f && onFace(matrix, sections[i].center)) {
                ++clear;
                nearClear += i < stop + 7;
            }
        }
        if (clear < 7 || nearClear < 2) {
            continue;
        }
        std::vector<double> contrast;
        std::array<std::vector<double>, 3> inks;
        int contrasting = 0;
        for (int i = stop - 10; i <= stop; ++i) {
            contrasting += labLength(color(i, 0) - bg) > 23.f;
            if (narrow[i]) {
                contrast.push_back(labLength(sections[i].ink - bg));
                for (int c = 0; c < 3; ++c) {
                    inks[c].push_back(sections[i].ink[c]);
                }
            }
        }
        const double strength = quantile(std::move(contrast), .5);
        if (strength < 21 || contrasting < 8) {
            continue;
        }
        const auto typical = medianLab(inks);
        cv::Mat1b continuation(1, size);
        for (int i = 0; i < size; ++i) {
            continuation(0, i) = narrow[i] && labLength(sections[i].ink - typical) < 30.f;
        }
        bool continues = false;
        for (const auto& [first, last] : supportRuns(continuation, 3)) {
            const auto* flags = continuation.ptr<uint8_t>();
            if (first > stop + 5 && std::accumulate(flags + first, flags + last, 0) >= 9) {
                continues = true;
                break;
            }
        }
        if (continues) {
            continue;
        }
        std::array<float, 2> jump;
        for (int side : {-1, 1}) {
            std::array<std::vector<double>, 3> tones;
            for (int i = stop - 5; i <= stop; ++i) {
                const auto pixel = color(i, side * flank);
                for (int c = 0; c < 3; ++c) {
                    tones[c].push_back(pixel[c]);
                }
            }
            jump[(side + 1) / 2] = labLength(medianLab(tones) - bg);
        }
        if (std::min(jump[0], jump[1]) > std::max(30., .23 * strength) ||
            std::max(jump[0], jump[1]) > std::max(65., .42 * strength)) {
            continue;
        }
        const double quality = clear + strength / 8 + static_cast<double>(widths.size()) -
                               .22 * ((jump[0] + jump[1]) * .5f);
        endings.push_back({quality, section.center + perpendicular(direction) * section.shift + direction});
    }
    if (endings.empty()) {
        return std::nullopt;
    }
    const auto best = std::max_element(endings.begin(), endings.end(), [](const auto& a, const auto& b) {
        return a.quality < b.quality;
    });
    if (std::any_of(endings.begin(), endings.end(), [&](const auto& other) {
            return length(best->point - other.point) >= 13 && other.quality > best->quality - 3;
        })) {
        return std::nullopt;
    }
    return *best;
}

bool sameDirectedObject(const ShaftTrack& a, const ShaftTrack& b) {
    if (std::abs(a.axis.dot(b.axis)) < .995) {
        return false;
    }
    const double a0 = (a.ends[0] - a.origin).dot(a.axis), a1 = (a.ends[1] - a.origin).dot(a.axis);
    const double b0 = (b.ends[0] - a.origin).dot(a.axis), b1 = (b.ends[1] - a.origin).dot(a.axis);
    const double lo = std::max(std::min(a0, a1), std::min(b0, b1));
    const double hi = std::min(std::max(a0, a1), std::max(b0, b1));
    if (hi - lo < 18) {
        return false;
    }
    const auto normal = perpendicular(b.axis);
    const double first = std::abs((a.origin + a.axis * lo - b.origin).dot(normal));
    const double last = std::abs((a.origin + a.axis * hi - b.origin).dot(normal));
    return std::max(first, last) < std::max(3.2, .54 * std::max(a.width, b.width));
}

void assignFragments(std::vector<DirectedAxis>& axes, const Cancellation& cancellation) {
    for (std::size_t a = 0; a < axes.size(); ++a) {
        auto& object = axes[a];
        const auto& parts = object.ray.track.parts;
        for (std::size_t f = 0; f < parts.size(); ++f) {
            cancellation.check();
            const auto& points = parts[f].points;
            const std::array<cv::Point2d, 3> samples{points.front(), points[points.size() / 2], points.back()};
            std::vector<std::pair<double, std::size_t>> claims;
            for (std::size_t b = 0; b < axes.size(); ++b) {
                const auto& rival = axes[b].ray.track;
                const auto normal = perpendicular(rival.axis);
                const double span = (rival.ends[1] - rival.ends[0]).dot(rival.axis);
                const double lo = std::min(0., span), hi = std::max(0., span);
                double loss = 0;
                bool inside = true;
                for (auto point : samples) {
                    const double along = (point - rival.ends[0]).dot(rival.axis);
                    inside &= along >= lo - 9 && along <= hi + 9;
                    loss += std::abs((point - rival.origin).dot(normal));
                }
                if (inside) {
                    claims.emplace_back(loss / 3, b);
                }
            }
            std::sort(claims.begin(), claims.end());
            if (claims.size() > 1 && claims[1].first <= claims[0].first + 1.1 && claims[1].first <= 3.2) {
                object.ambiguousParts.push_back(f);
            } else if (!claims.empty() && claims[0].second == a) {
                object.exclusiveParts.push_back(f);
            }
        }
    }
}

Point pixel(cv::Point2d p) {
    return {p.x, p.y};
}

Corridor contactCorridor(cv::Point2d first, cv::Point2d last, cv::Point2d halfWidth) {
    return {pixel(first - halfWidth), pixel(last - halfWidth),
            pixel(last + halfWidth), pixel(first + halfWidth)};
}

cv::Vec3f profileColor(const ShaftProfile& profile, int row, int offset) {
    return profile.colors[row * traceWidth + traceCenter + offset];
}

template<class Sampler>
cv::Vec3f medianColor(const std::vector<int>& rows, Sampler sample) {
    std::array<std::vector<double>, 3> tones;
    for (int row : rows) {
        const auto color = sample(row);
        for (int c = 0; c < 3; ++c) {
            tones[c].push_back(color[c]);
        }
    }
    return medianLab(tones);
}

bool coversPoint(const DirectedAxis& blocker, cv::Point2d point) {
    const auto& track = blocker.ray.track;
    const auto side = perpendicular(track.axis);
    for (auto index : blocker.exclusiveParts) {
        const auto& part = track.parts[index];
        double lo = std::numeric_limits<double>::infinity(), hi = -lo, miss = lo;
        int nearby = 0;
        for (const auto sample : part.points) {
            const auto delta = sample - point;
            const double along = delta.dot(track.axis);
            lo = std::min(lo, along);
            hi = std::max(hi, along);
            if (std::abs(along) <= 5) {
                ++nearby;
                miss = std::min(miss, std::abs(delta.dot(side)));
            }
        }
        if (lo <= -7 && hi >= 7 && nearby >= 3 && miss <= .5 * part.width) {
            return true;
        }
    }
    return false;
}

void reviewOverlap(WorkingContact& result, const cv::Mat& lab, const SeedRay& ray,
                   const ShaftProfile& profile, int last, const cv::Mat1b& narrow,
                   const std::vector<const DirectedAxis*>& blockers) {
    constexpr double step = 2;
    const auto side = perpendicular(ray.direction);
    const auto& section = profile.sections[last];
    const auto origin = section.center + side * section.shift;
    const double margin = std::max(2.5, ray.track.residual + step);
    std::vector<Interval> intervals;
    for (const auto* blocker : blockers) {
        const auto& track = blocker->ray.track;
        for (auto index : blocker->exclusiveParts) {
            const auto& part = track.parts[index];
            const Segment ends{pixel(part.points.front()), pixel(part.points.back())};
            const double half = part.width / 2 + std::max(.75, track.residual);
            const auto observed = stripInterval(pixel(origin), pixel(ray.direction), ends, half);
            if (!observed || observed->second < 0) {
                continue;
            }
            const auto mid = origin + ray.direction * std::max(0., (std::max(observed->first, 0.) + observed->second) / 2);
            if (std::any_of(part.points.begin(), part.points.end(), [&](const auto& p) {
                    return std::abs((p - mid).dot(track.axis)) <= 2 * step;
                })) {
                const auto expanded = stripInterval(pixel(origin), pixel(ray.direction), ends, half + margin);
                if (expanded) {
                    intervals.push_back(*expanded);
                }
            }
        }
    }
    const auto overlap = overlapAtDisappearance(std::move(intervals), margin);
    if (!overlap) {
        return;
    }
    result.reason = "no_clear_exit_from_overlap";
    const auto [lo, hi] = *overlap;
    std::vector<int> approachInk, exit;
    int approach = 0, narrowExit = 0;
    for (int i = 0; i < narrow.cols; ++i) {
        const double progress = profile.sections[i].position - section.position;
        if (progress <= 0 && progress >= -10 * step) {
            ++approach;
            if (narrow(0, i)) {
                approachInk.push_back(i);
            }
        }
        if (progress >= hi + margin && progress < hi + margin + 9 * step) {
            exit.push_back(i);
            narrowExit += narrow(0, i);
        }
    }
    if (approach < 8 || approachInk.size() < 7 || exit.size() < 8 || narrowExit > 1) {
        return;
    }
    const auto ink = medianColor(approachInk, [&](int i) { return profileColor(profile, i, 0); });
    const int flank = std::clamp(static_cast<int>(roundEven(ray.track.width / 2)) + 3, 5, 16);
    int observable = 0;
    for (int i : exit) {
        const auto left = profileColor(profile, i, -flank), right = profileColor(profile, i, flank);
        const auto bg = (left + right) * .5f;
        const double expected = labLength(bg - ink);
        const auto center = profile.sections[i].center;
        const bool clear = expected >= std::max(18., ray.track.contrast * .35) &&
            labLength(left - right) < std::max(12., expected * .42) &&
            labLength(profileColor(profile, i, 0) - bg) < std::max(7., expected * .23) &&
            inside(center - side * flank, lab, 0) && inside(center, lab, 0) &&
            inside(center + side * flank, lab, 0);
        if (!clear && i <= exit[1]) {
            return;
        }
        observable += clear;
    }
    if (observable >= 7) {
        const double start = std::min(0., std::max(lo, -margin)) - margin, stop = hi + margin;
        const double lateral = margin + std::max(std::abs(start), stop) * ray.track.residual /
                                         std::max(30., ray.track.length);
        result.overlap = contactCorridor(origin + ray.direction * start, origin + ray.direction * stop,
                                         side * lateral);
        result.reason = "bounded_shaft_overlap";
    }
}

WorkingContact objectContact(const cv::Mat& lab, const Matrix& matrix, const SeedRay& ray,
                             const std::vector<const DirectedAxis*>& blockers, const Cancellation& cancellation) {
    WorkingContact result{ray.track.ends, {}, {}, "weak_termination"};
    const auto side = perpendicular(ray.direction);
    const auto profile = objectProfile(lab, ray.track.ends[0], ray.direction,
                                       std::hypot(lab.rows, lab.cols), 2, cancellation);
    const auto& sections = profile.sections;
    const int count = static_cast<int>(sections.size());
    const double end = (ray.track.ends[1] - ray.track.ends[0]).dot(ray.direction);
    cv::Mat1b narrow(1, count), continues(1, count);
    int last = -1;
    for (int i = 0; i < count; ++i) {
        const auto& row = sections[i];
        narrow(0, i) = row.strength >= 10 && row.width <= std::min(22., std::max(7., ray.track.width * 1.65));
        if (narrow(0, i) && row.position >= std::max(0., end - 17) && row.position <= end + 14) {
            last = i;
        }
    }
    if (last < 0) {
        return result;
    }
    if (last < 8 || last + 12 >= count) {
        result.reason = "frame_clipped";
        return result;
    }
    std::vector<int> supported;
    std::vector<double> widths;
    for (int i = last - 8; i <= last; ++i) {
        if (narrow(0, i)) {
            supported.push_back(i);
            widths.push_back(sections[i].width);
        }
    }
    if (supported.size() < 5) {
        return result;
    }
    const auto ink = medianColor(supported, [&](int i) { return sections[i].ink; });
    for (int i = 0; i < count; ++i) {
        continues(0, i) = narrow(0, i) && labLength(sections[i].ink - ink) < std::max(28., .5 * ray.track.contrast);
    }
    for (const auto& [a, b] : supportRuns(continues, 4)) {
        const auto* flags = continues.ptr<uint8_t>();
        if (a > last + 3 && std::accumulate(flags + a, flags + b, 0) >= 8) {
            result.reason = "shaft_continues";
            return result;
        }
    }
    const int flank = std::clamp(static_cast<int>(roundEven(quantile(std::move(widths), .5) / 2)) + 4, 6, 15);
    for (int i = last + 1; i <= last + 12; ++i) {
        if (!inside(sections[i].center - side * flank, lab, 0) ||
            !inside(sections[i].center + side * flank, lab, 0)) {
            result.reason = "frame_clipped";
            return result;
        }
    }
    if (!blockers.empty()) {
        reviewOverlap(result, lab, ray, profile, last, narrow, blockers);
        if (result.reason != std::string_view("weak_termination")) {
            return result;
        }
    }
    const auto point = sections[last].center + side * sections[last].shift + ray.direction;
    if (!onFace(matrix, point)) {
        result.reason = "outside_target";
        return result;
    }
    const auto background = [&](int i) {
        return (profileColor(profile, i, -flank) + profileColor(profile, i, flank)) * .5f;
    };
    std::vector<int> clear, before(9);
    std::iota(before.begin(), before.end(), last - 8);
    int nearClear = 0;
    for (int i = last + 1; i <= last + 12; ++i) {
        const auto bg = background(i);
        const double expected = labLength(bg - ink);
        if (expected > 12 && labLength(profileColor(profile, i, -flank) - profileColor(profile, i, flank)) <
                std::max(19., .8 * expected) &&
            labLength(profileColor(profile, i, 0) - bg) < std::max(9., .34 * expected) && !narrow(0, i)) {
            clear.push_back(i);
            nearClear += i <= last + 4;
        }
    }
    if (clear.size() < 7 || nearClear < 2 ||
        labLength(medianColor(clear, background) - medianColor(before, background)) > 31) {
        result.reason = "background_boundary_or_occlusion";
        return result;
    }
    result.point = point;
    result.reason = "directed_visible_cutoff";
    return result;
}

struct MeasuredStrip {
    Segment ends;
    double halfWidth;
};

bool coversNativeJunction(cv::Point2d point, cv::Point2d direction, const MeasuredStrip& rival, double width) {
    const auto overlap = stripInterval(pixel(point), pixel(direction), rival.ends, rival.halfWidth);
    if (!overlap) {
        return false;
    }
    const cv::Point2d delta{rival.ends[1].x - rival.ends[0].x, rival.ends[1].y - rival.ends[0].y};
    return std::abs((delta * (1 / length(delta))).dot(perpendicular(direction))) > .17 &&
           overlap->first <= std::max(2., width / 2) && overlap->second >= -2;
}

int countFlags(const cv::Mat1b& flags, int from, int to) {
    const auto* row = flags.ptr<uint8_t>();
    return std::accumulate(row + from, row + to, 0);
}

std::vector<int> rowIndices(int from, int to) {
    std::vector<int> rows(static_cast<std::size_t>(to - from));
    std::iota(rows.begin(), rows.end(), from);
    return rows;
}

std::vector<int> matchingRows(const cv::Mat1b& mask, int from, int to) {
    std::vector<int> rows;
    for (int i = from; i < to; ++i) {
        if (mask(0, i)) {
            rows.push_back(i);
        }
    }
    return rows;
}

template<class Sample>
double rowQuantile(const std::vector<int>& rows, Sample sample, double fraction = .5) {
    std::vector<double> values;
    values.reserve(rows.size());
    for (int i : rows) {
        values.push_back(sample(i));
    }
    return quantile(std::move(values), fraction);
}

double roundTenth(double value) {
    const double scaled = value * 10;
    const double lower = std::floor(scaled);
    double rounded = roundEven(scaled);
    if (scaled - lower == .5) {
        // Distinguish an exact tie from a product rounded onto the tie.
        const double residual = std::fma(value, 10., -scaled);
        if (residual != 0) {
            rounded = residual < 0 ? lower : lower + 1;
        }
    }
    return rounded / 10;
}

std::vector<NativeContactOption> nativeContactOptions(const cv::Mat& lab, const Matrix& matrix,
        cv::Point2d origin, double observed, cv::Point2d direction, double width, double residual,
        const std::vector<MeasuredStrip>& rivals, const Cancellation& cancellation) {
    const double extent = std::hypot(lab.rows, lab.cols);
    const auto side = perpendicular(direction);
    ShaftProfile profile;
    const cv::Point2d margin{1 + std::abs(side.x) * traceCenter, 1 + std::abs(side.y) * traceCenter};
    const double startDistance = std::max(12., observed - std::max(94., 5 * width));
    const double stopDistance = std::min(extent, observed + 280.);
    const int steps = static_cast<int>(std::ceil(stopDistance - startDistance));
    for (int i = 0; i < steps; ++i) {
        const double position = startDistance + i * ((startDistance + 1) - startDistance);
        const auto p = origin + direction * position;
        if (p.x >= margin.x && p.y >= margin.y && p.x <= lab.cols - 1 - margin.x &&
            p.y <= lab.rows - 1 - margin.y) {
            profile.sections.push_back({position, p});
        }
    }
    const int size = static_cast<int>(profile.sections.size());
    if (size < 30) {
        return {};
    }
    const int search = std::clamp(static_cast<int>(std::ceil(residual + 1)), 2, 6);
    sampleSections(lab, direction, search, profile, cancellation);
    const auto& sections = profile.sections;
    cv::Mat1b paired(1, size), projected(1, size);
    for (int i = 0; i < size; ++i) {
        const auto& row = sections[i];
        paired(0, i) = row.strength >= 12 && row.width >= 2 && row.width <= std::min(38., std::max(10., width * 1.65));
        projected(0, i) = onFace(matrix, row.center);
    }
    std::vector<NativeContactOption> options;
    for (int stop = 14; stop + 24 < size && sections[stop].position <= observed + 32; ++stop) {
        cancellation.check();
        if (!paired(0, stop) || !projected(0, stop) || countFlags(paired, stop + 1, stop + 5) > 2) {
            continue;
        }
        const auto approach = matchingRows(paired, stop - 14, stop + 1);
        if (approach.size() < 9 || countFlags(paired, stop - 5, stop + 1) < 4) {
            continue;
        }
        const auto rowWidth = [&](int i) { return sections[i].width; };
        const double typical = rowQuantile(approach, rowWidth);
        const auto shift = [&](int i) { return sections[i].shift; };
        const double lateral = rowQuantile(matchingRows(paired, stop - 4, stop + 1), shift);
        const int middle = static_cast<int>(roundEven(lateral));
        const int flank = std::clamp(static_cast<int>(std::ceil(typical / 2 + 3)), 5, 23);
        const auto central = [&](int i) { return profileColor(profile, i, middle); };
        auto flankColor = [&](int i, int offset) {
            const auto a = profileColor(profile, i, offset - 1);
            const auto b = profileColor(profile, i, offset), c = profileColor(profile, i, offset + 1);
            cv::Vec3f color;
            for (int k = 0; k < 3; ++k) {
                color[k] = std::max(std::min(a[k], b[k]), std::min(std::max(a[k], b[k]), c[k]));
            }
            return color;
        };
        const auto left = [&](int i) { return flankColor(i, middle - flank - 1); };
        const auto right = [&](int i) { return flankColor(i, middle + flank + 1); };
        const auto centerGap = [&](int i) { return labLength(central(i) - (left(i) + right(i)) * .5f); };
        const auto before = matchingRows(paired, stop - 8, stop + 1);
        const auto after = rowIndices(stop + 2, stop + 24);
        std::vector<float> gaps;
        gaps.reserve(before.size());
        for (int i : before) {
            gaps.push_back(centerGap(i));
        }
        const double contrast = medianLabGap(std::move(gaps));
        if (contrast < 11) {
            continue;
        }
        const auto ribbon = sections[stop].center + side * lateral;
        const auto lastInk = medianColor(before, [&](int i) { return sections[i].ink; });
        cv::Mat1b clear(1, size), follows(1, size);
        for (int i = 0; i < size; ++i) {
            clear(0, i) = projected(0, i) && centerGap(i) < std::min(26., std::max(10., .33 * contrast)) &&
                labLength(left(i) - right(i)) < std::min(46., std::max(23., .63 * contrast));
            follows(0, i) = paired(0, i) && std::abs(shift(i) - lateral) <= std::max(2.5, residual + 1) &&
                labLength(sections[i].ink - lastInk) < std::max(19., .27 * contrast);
        }
        std::optional<int> gap;
        for (int i = stop + 2; i < stop + 12; ++i) {
            if (countFlags(clear, i, i + 6) >= 4) {
                gap = i - stop;
                break;
            }
        }
        const auto aft = matchingRows(clear, stop + 2, stop + 24);
        const double inkChange = aft.empty() ? 0. : labLength(lastInk - medianColor(aft, central));
        const auto preBreak = rowIndices(stop - 3, stop), postBreak = rowIndices(stop + 2, stop + 5);
        const double flankAtBreak = std::min(labLength(medianColor(preBreak, left) - medianColor(postBreak, left)),
                                             labLength(medianColor(preBreak, right) - medianColor(postBreak, right)));
        const double paperStep = std::min(labLength(medianColor(after, left) - medianColor(before, left)),
                                          labLength(medianColor(after, right) - medianColor(before, right)));
        const auto runs = supportRuns(follows, 3);
        const bool continuation = std::any_of(runs.begin(), runs.end(), [&](const auto& run) {
            return run.first > stop + 5 && run.second - run.first >= 12 && countFlags(follows, run.first, run.second) >= 10;
        });
        const bool crossing = std::any_of(rivals.begin(), rivals.end(), [&](const auto& rival) {
            return coversNativeJunction(ribbon, direction, rival, typical);
        });
        const auto shiftError = [&](int i) { return std::abs(shift(i) - lateral); };
        const double widthChange = rowQuantile(before, rowWidth) - typical;
        const auto aligned = std::count_if(before.begin(), before.end(), [&](int i) { return shiftError(i) <= 2; });
        const char* verdict = "native_visible_end";
        if (crossing) {
            verdict = "native_junction";
        } else if (continuation) {
            verdict = "shaft_continues";
        } else if (!gap || aft.size() < 11) {
            verdict = "native_paper_not_visible";
        } else if (flankAtBreak > std::max(27., .42 * contrast)) {
            verdict = "native_surface_transition";
        } else if (inkChange < std::max(11., .27 * contrast)) {
            verdict = "native_surface_texture";
        } else if (static_cast<double>(aligned) < .75 * static_cast<double>(before.size()) ||
                   widthChange > std::max(4., .55 * typical)) {
            verdict = "native_profile_unstable";
        }
        const double forward = gap ? .5 * *gap : 1.;
        const auto point = ribbon + direction * forward;
        const double along = std::max({2., forward + .8, std::min(5., typical * .45)});
        const double across = std::max({1.5, residual, rowQuantile(before, shiftError, .9) + .75});
        const double rank = static_cast<double>(approach.size() + aft.size()) + std::min(12., contrast / 9) -
                            .12 * paperStep - .10 * std::abs(sections[stop].position - observed) - gap.value_or(9);
        NativeContactOption option{};
        option.point = point;
        option.corners = contactCorridor(point - direction * along, point + direction * along, side * across);
        option.rank = rank;
        option.verdict = verdict;
        option.pairedSections = static_cast<int>(approach.size());
        option.paperSections = static_cast<int>(aft.size());
        option.width = roundTenth(typical);
        option.widthChange = roundTenth(widthChange);
        option.flankStep = roundTenth(paperStep);
        option.inkChange = roundTenth(inkChange);
        option.transition = gap;
        options.push_back(std::move(option));
    }
    std::stable_sort(options.begin(), options.end(), [](const auto& a, const auto& b) { return a.rank > b.rank; });
    std::vector<NativeContactOption> unique;
    for (auto& option : options) {
        if (std::none_of(unique.begin(), unique.end(), [&](const auto& other) {
                return other.verdict == std::string_view(option.verdict) && length(other.point - option.point) < 7;
            })) {
            unique.push_back(std::move(option));
        }
    }
    return unique;
}

struct AlignedStrip {
    cv::Point2d axis;
    double step;
    int radius;
    std::vector<cv::Vec3f> pixels;
    cv::Mat1b inside;
    std::vector<double> quality;
    std::vector<int> halfWidth;

    int size() const { return inside.cols; }
    double distance(int i) const { return i * step; }
    cv::Vec3f color(int row, int col) const { return pixels[row * (2 * radius + 1) + col]; }
};

template<typename T>
std::optional<AlignedStrip> alignedStrip(const cv::Mat& lab, cv::Point2d anchor, cv::Point2d direction,
                                        double extent, double width, const Cancellation& cancellation) {
    const double step = std::max(1., width / 9);
    const double limit = std::min(extent * 1.65, std::hypot(lab.rows, lab.cols)) + step;
    const int size = static_cast<int>(std::ceil(limit / step));
    const int half = std::max(2, static_cast<int>(roundEven(width * .09)));
    std::vector<int> radii;
    for (double fraction : {.17, .23, .30, .39, .50, .65, .82}) {
        const int radius = std::max(2, static_cast<int>(roundEven(width * fraction)));
        if (radii.empty() || radii.back() != radius) {
            radii.push_back(radius);
        }
    }
    const int radius = radii.back() + 2 * half + 1, columns = 2 * radius + 1;
    const int gradientWidth = columns - 2 * half;
    const int window = std::max(5, static_cast<int>(roundEven(2.4 * width / step)) | 1);
    const int longWindow = std::max(window, static_cast<int>(roundEven(5 * width / step)) | 1);
    const double angleStep = std::max(.25, .25 * width / extent / radians(1));
    std::vector<double> angles{0};
    for (int i = 0; -12 + i * angleStep < 12.01; ++i) {
        // np.arange uses the representable difference between the first two angles.
        angles.push_back(-12 + i * ((-12 + angleStep) - -12));
    }
    std::sort(angles.begin(), angles.end());
    angles.erase(std::unique(angles.begin(), angles.end()), angles.end());
    double best = 0;
    std::optional<AlignedStrip> selected;
    for (double angle : angles) {
        cancellation.check();
        const auto axis = direction * std::cos(radians(angle)) + perpendicular(direction) * std::sin(radians(angle));
        AlignedStrip strip{axis, step, radius, {}, cv::Mat1b(1, size), {}, {}};
        const auto side = perpendicular(axis);
        Pixels lattice;
        lattice.reserve(static_cast<std::size_t>(size) * columns);
        for (int i = 0; i < size; ++i) {
            const auto center = anchor + axis * strip.distance(i);
            for (int j = -radius; j <= radius; ++j) {
                lattice.push_back(center + side * j);
            }
            const auto a = lattice[lattice.size() - columns], b = lattice.back();
            const auto inImage = [&](cv::Point2d p) {
                return p.x >= 1 && p.y >= 1 && p.x < lab.cols - 1 && p.y < lab.rows - 1;
            };
            strip.inside(0, i) = inImage(a) && inImage(b);
        }
        strip.pixels = sampleLab(lab, lattice, columns);
        cv::Mat_<T> signal(size, static_cast<int>(radii.size()), T{0});
        std::vector<cv::Vec3f> across(gradientWidth);
        std::vector<float> magnitude(gradientWidth);
        std::vector<T> gradient(gradientWidth);
        for (int i = 0; i < size; ++i) {
            if (!strip.inside(0, i)) {
                continue;
            }
            const int a = std::max(0, i - 1), b = std::min(size - 1, i + 1);
            for (int j = 0; j < gradientWidth; ++j) {
                const auto axial = (strip.color(b, j + half) - strip.color(a, j + half)) * (i == a || i == b ? 1.f : .5f);
                across[j] = strip.color(i, j + 2 * half) - strip.color(i, j);
                magnitude[j] = labLength(across[j]);
                const T along = (labLength(axial) * static_cast<float>(half)) / static_cast<T>(step);
                gradient[j] = std::clamp(magnitude[j] - T{.75} * along, T{0}, T{70});
            }
            const auto peak = [&](int j) { return std::max({gradient[j - 1], gradient[j], gradient[j + 1]}); };
            for (int j = 0; j < signal.cols; ++j) {
                const int left = radius - half - radii[j], right = radius - half + radii[j];
                const int shoulder = radii[j] + 2 * half;
                const T first = peak(left), second = peak(right);
                const auto center = strip.color(i, radius);
                const float contrast = std::sqrt(std::max(0.f, channelDot(center - strip.color(i, radius - shoulder),
                                                                         center - strip.color(i, radius + shoulder))));
                const float reversal = -channelDot(across[left], across[right]) /
                    std::max(1.f, magnitude[left] * magnitude[right]);
                const T balance = std::min(first, second) / std::max(T{1}, std::max(first, second));
                signal(i, j) = std::sqrt(first * second) * std::min(1.f, contrast / 38.f) *
                    (T{.5} + T{.5} * balance) * std::clamp(.6f + .4f * reversal, .2f, 1.f);
            }
        }
        cv::Mat_<T> smooth;
        cv::blur(signal, smooth, {1, longWindow}, {-1, -1}, cv::BORDER_CONSTANT);
        std::vector<int> chosen(size);
        std::vector<T> ratings;
        for (int i = 0; i < size; ++i) {
            const auto* row = smooth.template ptr<T>(i);
            const auto peak = std::max_element(row, row + smooth.cols);
            chosen[i] = static_cast<int>(peak - row);
            if (strip.distance(i) >= std::max(2 * width, .32 * extent) && strip.distance(i) < 1.23 * extent) {
                ratings.push_back(std::max(*peak - T{9}, T{0}));
            }
        }
        const auto sum = [](const auto& values) {
            if constexpr (std::is_same_v<T, float>) {
                return numpyFloatSum(values.data(), values.size());
            } else {
                return numpyDoubleSum(values.data(), values.size());
            }
        };
        const double rating = sum(ratings) * step;
        if (rating > best) {
            best = rating;
            cv::Mat_<T> local;
            cv::blur(signal, local, {1, window}, {-1, -1}, cv::BORDER_CONSTANT);
            for (int i = 0; i < size; ++i) {
                strip.quality.push_back(local(i, chosen[i]));
                strip.halfWidth.push_back(radii[chosen[i]]);
            }
            selected = std::move(strip);
        }
    }
    return selected;
}

std::optional<double> shaftRunEnd(const AlignedStrip& strip, double extent, double width) {
    const auto quality = [&](int i) { return strip.quality[i]; };
    const auto half = [&](int i) { return strip.halfWidth[i]; };
    const int size = strip.size();
    const double step = strip.step;
    cv::Mat1b search(1, size), strong(1, size);
    for (int i = 0; i < size; ++i) {
        search(0, i) = strip.inside(0, i) && strip.distance(i) > std::max(2 * width, .27 * extent);
    }
    const auto evidence = matchingRows(search, 0, size);
    if (evidence.empty()) {
        return std::nullopt;
    }
    const double peak = rowQuantile(evidence, quality, .92);
    if (peak < 10) {
        return std::nullopt;
    }
    for (int i = 0; i < size; ++i) {
        strong(0, i) = search(0, i) && quality(i) >= std::max(9., .41 * peak);
    }
    auto spans = supportRuns(strong, std::max(1, static_cast<int>(.9 * width / step)));
    spans.erase(std::remove_if(spans.begin(), spans.end(), [&](const auto& span) {
        return (span.second - span.first) * step <= std::max(22., 2.4 * width);
    }), spans.end());
    int end = -1;
    double best = -1;
    for (const auto& [a, b] : spans) {
        if (strip.distance(a) + 1.5 * width <= extent) {
            double rank = 0;
            if (step > 1) {
                std::vector<double> ratings;
                for (int i = a; i < b; ++i) {
                    ratings.push_back(std::max(quality(i) - 5., 0.));
                }
                rank = numpyDoubleSum(ratings.data(), ratings.size());
            } else {
                std::vector<float> ratings;
                for (int i = a; i < b; ++i) {
                    ratings.push_back(std::max(static_cast<float>(quality(i)) - 5.f, 0.f));
                }
                rank = numpyFloatSum(ratings.data(), ratings.size());
            }
            if (rank > best) {
                best = rank;
                end = b;
            }
        }
    }
    if (end < 0) {
        return std::nullopt;
    }
    for (const auto& [a, b] : spans) {
        if (a < end || (a - end) * step > 3 * width) {
            continue;
        }
        const int near = std::max(2, static_cast<int>(roundEven(width / step)));
        const auto before = rowIndices(std::max(0, end - near), end);
        const auto after = rowIndices(a, std::min(size, a + near));
        const double prior = rowQuantile(before, half);
        const double ratio = rowQuantile(after, half) / prior;
        const int mid = strip.radius, flank = std::min(mid, static_cast<int>(roundEven(prior)) + 3);
        cv::Mat1b paper(1, a - end);
        for (int i = end; i < a; ++i) {
            paper(0, i - end) = labLength(strip.color(i, mid) - strip.color(i, mid - flank)) < 14 &&
                                labLength(strip.color(i, mid) - strip.color(i, mid + flank)) < 14;
        }
        const auto gaps = supportRuns(paper, 1);
        if (std::any_of(gaps.begin(), gaps.end(), [&](const auto& run) { return (run.second - run.first) * step >= 1.5 * width; })) {
            break;
        }
        const auto central = [&](int i) { return strip.color(i, mid); };
        if (ratio >= .6 && ratio <= 1.55 && labLength(medianColor(after, central) - medianColor(before, central)) < 28) {
            end = b;
        }
    }
    return strip.distance(end - 1);
}

using StripEdge = std::array<double, 4>;

double lateralAt(const StripEdge& edge, double distance) {
    const auto [start, end, offset, slope] = edge;
    return offset + slope * (distance - .5 * (start + end));
}

std::vector<StripEdge> stripeEdges(const AlignedStrip& strip, double end, double width) {
    cv::Mat raster(2 * strip.radius + 1, strip.size(), CV_8UC3);
    for (int row = 0; row < raster.rows; ++row) {
        for (int col = 0; col < raster.cols; ++col) {
            const auto color = strip.color(col, row);
            raster.at<cv::Vec3b>(row, col) = {static_cast<uint8_t>(color[0]), static_cast<uint8_t>(color[1]),
                                             static_cast<uint8_t>(color[2])};
        }
    }
    cv::resize(raster, raster, {static_cast<int>(roundEven(strip.distance(strip.size() - 1))) + 1, raster.rows});
    const auto detector = cv::createLineSegmentDetector(cv::LSD_REFINE_STD);
    std::vector<cv::Mat> channels;
    cv::split(raster, channels);
    std::vector<StripEdge> edges;
    for (const auto& channel : channels) {
        std::vector<cv::Vec4f> segments;
        detector->detect(channel, segments);
        for (const auto& segment : segments) {
            cv::Point2f first{segment[0], segment[1]}, last{segment[2], segment[3]};
            if (first.x > last.x) {
                std::swap(first, last);
            }
            const auto axial = [&](float p) {
                return ((p + .5f) * static_cast<float>(strip.size()) / static_cast<float>(raster.cols) - .5f) *
                    strip.step;
            };
            const double lo = axial(first.x), hi = axial(last.x);
            if (hi < end - 2 * width || lo > end + 4 * width || hi - lo < std::max(10., .75 * width)) {
                continue;
            }
            const double slope = (last.y - first.y) / (hi - lo);
            const auto index = [&](double x) {
                return std::clamp(static_cast<int>(roundEven(x / strip.step)),
                                  0, strip.size() - 1);
            };
            const int i = index(lo), j = index(hi);
            if (std::abs(slope) <= .15 && countFlags(strip.inside, i, j + 1) == j - i + 1) {
                edges.push_back({lo, hi, .5f * (first.y + last.y) - static_cast<float>(strip.radius), slope});
            }
        }
    }
    std::sort(edges.begin(), edges.end());
    return edges;
}

using TerminalPair = std::tuple<double, double, StripEdge, StripEdge, double>;

std::optional<TerminalPair> terminalPair(const std::vector<StripEdge>& edges, double end, double width) {
    std::vector<TerminalPair> pairs;
    for (std::size_t i = 0; i < edges.size(); ++i) {
        for (std::size_t j = i + 1; j < edges.size(); ++j) {
            const auto& first = edges[i];
            const auto& second = edges[j];
            const double lo = std::max(first[0], second[0]), hi = std::min(first[1], second[1]);
            if (hi - lo < std::max(7., .6 * width)) {
                continue;
            }
            const double mid = .5 * (lo + hi);
            const auto leftFirst = lateralAt(first, mid) <= lateralAt(second, mid);
            const auto& left = leftFirst ? first : second;
            const auto& right = leftFirst ? second : first;
            const double diameter = lateralAt(right, mid) - lateralAt(left, mid);
            const double offset = .5 * (lateralAt(right, mid) + lateralAt(left, mid));
            if (diameter > std::max(4., .35 * width) && diameter < 1.6 * width && std::abs(offset) <= .65 * width &&
                std::min(lateralAt(right, lo) - lateralAt(left, lo), lateralAt(right, hi) - lateralAt(left, hi)) >= .5 * diameter) {
                pairs.emplace_back(lo, hi, left, right, diameter);
            }
        }
    }
    std::sort(pairs.begin(), pairs.end());
    double cursor = end, merit = -std::numeric_limits<double>::infinity();
    std::optional<TerminalPair> best;
    for (const auto& pair : pairs) {
        const auto& [lo, hi, left, right, diameter] = pair;
        if (lo > cursor + .65 * width) {
            break;
        }
        if (hi >= end - 2 * width) {
            cursor = std::max(cursor, hi);
            const double rank = hi + .12 * std::min(hi - lo, 3 * width) -
                                .125 * std::abs(lateralAt(left, hi) + lateralAt(right, hi));
            if (rank > merit) {
                merit = rank;
                best = pair;
            }
        }
    }
    return best;
}

std::optional<NativeContactOption> lastStripBreak(const cv::Mat& lab, cv::Point2d anchor, cv::Point2d direction,
                                                 double extent, double width, const Cancellation& cancellation) {
    if (extent < 45 || width < 3 || width > 50) {
        return std::nullopt;
    }
    width = std::clamp(width, 4., 36.);
    // NumPy keeps a Python 1.0 at the lower step bound and promotes with a float64 width-derived step.
    const auto strip = width > 9 ? alignedStrip<double>(lab, anchor, direction, extent, width, cancellation) :
                                  alignedStrip<float>(lab, anchor, direction, extent, width, cancellation);
    if (!strip) {
        return std::nullopt;
    }
    const auto end = shaftRunEnd(*strip, extent, width);
    if (!end) {
        return std::nullopt;
    }
    cancellation.check();
    const auto edges = stripeEdges(*strip, *end, width);
    const auto pair = terminalPair(edges, *end, width);
    if (!pair) {
        return std::nullopt;
    }
    const auto& [lo, hi, left, right, diameter] = *pair;
    double far = std::max(left[1], right[1]);
    for (const auto& segment : edges) {
        const auto joins = [&](const StripEdge& edge) {
            return std::abs(lateralAt(segment, segment[0]) - lateralAt(edge, segment[0])) <= .22 * diameter &&
                   std::abs(segment[3] - edge[3]) < .09;
        };
        if (segment[0] <= far + .45 * diameter && (joins(left) || joins(right))) {
            far = std::max(far, segment[1]);
        }
    }
    const int size = strip->size(), radius = strip->radius;
    const double step = strip->step;
    std::vector<int> following, previous;
    bool visibleBeyond = false;
    int paired = 0;
    for (int i = 0; i < size; ++i) {
        const double x = strip->distance(i);
        visibleBeyond |= strip->inside(0, i) && x >= far + 1.5 * diameter;
        if (strip->inside(0, i) && x >= far + diameter && x <= far + 3 * diameter) {
            following.push_back(i);
        }
        if (x >= lo && x <= hi) {
            previous.push_back(i);
            paired += strip->inside(0, i);
        }
    }
    if (!visibleBeyond) {
        return std::nullopt;
    }
    const int window = std::max(1, static_cast<int>(roundEven(.22 * diameter / step)));
    double last = far, strength = 0;
    for (int k = window; k + window < size; ++k) {
        const double x = strip->distance(k), a = lateralAt(left, x), b = lateralAt(right, x);
        if (x < far - .25 * diameter || x > far + std::max(5., diameter) ||
            countFlags(strip->inside, k - window, k + window + 1) != 2 * window + 1 ||
            b <= a || std::max(std::abs(a), std::abs(b)) >= radius) {
            continue;
        }
        const auto before = rowIndices(k - window, k), after = rowIndices(k + 1, k + window + 1);
        std::vector<double> differences;
        for (int j = 1; j < 6; ++j) {
            const int col = static_cast<int>(roundEven(radius + (a + j * ((b - a) / 6))));
            const auto sample = [&](int i) { return strip->color(i, col); };
            differences.push_back(labLength(medianColor(before, sample) - medianColor(after, sample)));
        }
        const double rating = quantile(std::move(differences), .5) / (1 + std::abs(x - far) / std::max(5., diameter));
        if (rating > strength) {
            last = x;
            strength = rating;
        }
    }
    const bool colorBreak = strength >= 12;
    if (!colorBreak) {
        const auto quality = [&](int i) { return strip->quality[i]; };
        if (std::abs(left[1] - right[1]) > 2 * diameter || following.empty() || previous.empty() ||
            rowQuantile(following, quality) >= .75 * rowQuantile(previous, quality)) {
            return std::nullopt;
        }
        last = far;
    }
    const auto axis = strip->axis, side = perpendicular(axis);
    const auto middleAt = [&](double x) { return .5 * (lateralAt(left, x) + lateralAt(right, x)); };
    const auto center = [&](double x) { return anchor + axis * x + side * middleAt(x); };
    const auto point = center(last);
    const double along = std::max({step, last - hi, std::abs(last - far), .5 * diameter});
    const double across = std::max(2., .5 * diameter);
    const int mid = std::clamp(static_cast<int>(roundEven(radius + middleAt(last))), 0, 2 * radius);
    const int flank = static_cast<int>(roundEven(.5 * diameter + 2));
    int clear = 0;
    if (mid >= flank && mid + flank <= 2 * radius) {
        for (int i = 0; i < size; ++i) {
            const double x = strip->distance(i);
            if (strip->inside(0, i) && x > last && x <= last + diameter) {
                const auto color = strip->color(i, mid);
                clear += labLength(color - strip->color(i, mid - flank)) < 18 &&
                         labLength(color - strip->color(i, mid + flank)) < 18;
            }
        }
    }
    NativeContactOption option{};
    option.point = point;
    option.corners = contactCorridor(point - axis * along, point + axis * along, side * across);
    option.rank = strength;
    option.verdict = "last_strip_break";
    option.pairedSections = paired;
    option.paperSections = clear;
    option.width = roundTenth(diameter);
    option.terminationEvidence = colorBreak ? "transverse_color_change" : "both_edges_end";
    option.transitionStrength = roundTenth(strength);
    for (const auto& edge : {left, right}) {
        const auto endpoint = [&](double x) { return pixel(anchor + axis * x + side * lateralAt(edge, x)); };
        option.edges.push_back({endpoint(lo), endpoint(hi)});
    }
    option.centerline = Segment{pixel(center(lo)), pixel(center(hi))};
    return option;
}

std::optional<std::array<double, 12>> tailAppearance(const cv::Mat& lab, cv::Point2d center, double radius) {
    const int x = static_cast<int>(roundEven(center.x)), y = static_cast<int>(roundEven(center.y));
    const int extent = static_cast<int>(roundEven(radius * 1.65));
    std::vector<cv::Vec3d> core;
    std::array<std::vector<double>, 2> surround;
    for (int j = std::max(0, y - extent); j <= std::min(lab.rows - 1, y + extent); ++j) {
        const auto* row = lab.ptr<cv::Vec3b>(j);
        for (int i = std::max(0, x - extent); i <= std::min(lab.cols - 1, x + extent); ++i) {
            const double distance = std::hypot(i - x, j - y);
            if (distance > radius * 1.18) {
                surround[0].push_back(row[i][1]);
                surround[1].push_back(row[i][2]);
            }
            if (distance <= radius) {
                core.emplace_back(row[i][0], row[i][1], row[i][2]);
            }
        }
    }
    if (surround[0].size() < 12 || core.size() < 16) {
        return std::nullopt;
    }
    const double bgA = quantile(std::move(surround[0]), .5), bgB = quantile(std::move(surround[1]), .5);
    std::array<double, 12> tones{};
    int colorful = 0;
    for (const auto& color : core) {
        const double a = color[1] - 128, b = color[2] - 128;
        const double weight = std::hypot(a, b);
        if (weight > 19 && std::hypot(color[1] - bgA, color[2] - bgB) > 18) {
            ++colorful;
            const int bin = std::min(11, static_cast<int>((std::atan2(b, a) + pi) * (12 / (2 * pi))));
            tones[bin] += weight;
        }
    }
    if (colorful < .08 * static_cast<double>(core.size())) {
        return std::nullopt;
    }
    std::array<double, 12> smoothed{};
    for (std::size_t i = 0; i < smoothed.size(); ++i) {
        smoothed[i] = .70 * tones[i] + .15 * (tones[(i + 11) % 12] + tones[(i + 1) % 12]);
    }
    const double sum = std::accumulate(smoothed.begin(), smoothed.end(), 0.);
    for (auto& value : smoothed) {
        value = roundEven(value / sum * 100000) / 100000;
    }
    return smoothed;
}

}  // namespace

std::vector<DirectedAxis> detectDirectedAxes(const cv::Mat& working, const Matrix& workToPaper,
                                            const Cancellation& cancellation, DirectedTrace* trace) {
    cv::Mat lab, soft;
    cv::cvtColor(working, lab, cv::COLOR_BGR2Lab);
    cv::GaussianBlur(lab, soft, {}, 1.2);
    const auto peaks = tailPeaks(lab, cancellation);
    if (trace) {
        trace->seeds("tail_seeds", peaks);
    }
    std::vector<TailSeed> compact;
    for (const auto& peak : peaks) {
        const auto collar = compactCollar(lab, peak, cancellation);
        if (trace) {
            trace->collar(collar);
        }
        if (collar) {
            compact.push_back(tailSpine(lab, *collar, cancellation));
            if (trace) {
                trace->spine(compact.back());
            }
        }
    }
    const auto components = collarSeeds(working, lab, cancellation);
    if (trace) {
        trace->seeds("collar_seeds", components);
    }
    auto collars = compact;
    for (const auto& seed : components) {
        if (!nearSeed(seed, compact, 25)) {
            collars.push_back(seed);
        }
    }
    auto anchors = collars;
    for (std::size_t i = 0; i < std::min<std::size_t>(24, peaks.size()); ++i) {
        if (!nearSeed(peaks[i], collars, 18)) {
            anchors.push_back(peaks[i]);
        }
    }
    std::vector<DirectedAxis> proposals;
    for (const auto& seed : anchors) {
        cancellation.check();
        const auto directions = directionsFromSeed(soft, workToPaper, seed, cancellation);
        // Reference drains the generator before logging and making the fit calls.
        if (trace) {
            trace->directions(directions);
        }
        for (const auto& direction : directions) {
            auto ray = fitSeedRay(lab, workToPaper, seed, direction.axis, cancellation);
            if (trace) {
                trace->ray(ray);
            }
            if (!ray || followsPrintedRing(workToPaper, ray->track)) {
                continue;
            }
            const auto tip = visibleObjectTip(lab, workToPaper, *ray, cancellation);
            const double bonus = tip ? std::min(134., 4.1 * tip->quality) : 0.;
            ray->rank += direction.quality * .65 + std::min(100., 8 * seed.directionSupport) + bonus;
            proposals.push_back({seed, std::move(*ray), tip ? std::optional(tip->point) : std::nullopt, {}, {}});
        }
    }
    std::stable_sort(proposals.begin(), proposals.end(), [](const auto& a, const auto& b) {
        return a.ray.rank > b.ray.rank;
    });
    std::vector<DirectedAxis> objects;
    for (auto& proposal : proposals) {
        if (std::any_of(objects.begin(), objects.end(), [&](const auto& other) {
                return length(proposal.seed.center - other.seed.center) < 15 ||
                       sameDirectedObject(proposal.ray.track, other.ray.track);
            })) {
            continue;
        }
        objects.push_back(std::move(proposal));
        if (objects.size() == 24) {
            break;
        }
    }
    assignFragments(objects, cancellation);
    cancellation.check();
    if (trace) {
        trace->axes(objects);
    }
    return objects;
}

std::vector<WorkingContact> detectWorkingContacts(const cv::Mat& working, const Matrix& workToPaper,
                                                  const std::vector<DirectedAxis>& axes,
                                                  const Cancellation& cancellation, ContactTrace* trace) {
    if (axes.empty()) {
        if (trace) {
            trace->working({});
        }
        return {};
    }
    cv::Mat lab;
    cv::cvtColor(working, lab, cv::COLOR_BGR2Lab);
    std::vector<WorkingContact> results;
    for (const auto& axis : axes) {
        cancellation.check();
        std::vector<const DirectedAxis*> blockers;
        for (const auto& other : axes) {
            if (&other != &axis && !other.exclusiveParts.empty()) {
                blockers.push_back(&other);
            }
        }
        auto result = objectContact(lab, workToPaper, axis.ray, blockers, cancellation);
        if (trace) {
            trace->object(result);
        }
        if (axis.visibleTip && result.reason != std::string_view("no_clear_exit_from_overlap") && !result.overlap) {
            const bool blocked = std::any_of(blockers.begin(), blockers.end(), [&](const auto* other) {
                return coversPoint(*other, *axis.visibleTip);
            });
            result.point = blocked ? std::nullopt : axis.visibleTip;
            result.reason = blocked ? "background_boundary_or_occlusion" : "directed_visible_cutoff";
        }
        if (!axis.ambiguousParts.empty() && axis.exclusiveParts.empty()) {
            result.point.reset();
            result.overlap.reset();
            result.reason = "competing_continuations";
        }
        const auto& track = axis.ray.track;
        result.ends[0] = track.origin + track.axis * (axis.seed.center - track.origin).dot(track.axis);
        if (result.point) {
            result.ends[1] = *result.point;
        }
        results.push_back(result);
    }
    if (trace) {
        trace->working(results);
    }
    return results;
}

std::vector<NativeContact> localizeNativeContacts(const cv::Mat& original, const RegisteredTarget& target,
        Size work, const std::vector<DirectedAxis>& axes, const std::vector<WorkingContact>& contacts,
        const Cancellation& cancellation, ContactTrace* trace) {
    if (axes.empty()) {
        if (trace) {
            trace->native({});
        }
        return {};
    }
    cv::Mat lab;
    cv::cvtColor(original, lab, cv::COLOR_BGR2Lab);
    const cv::Point2d scale{static_cast<double>(original.cols) / work.width,
                            static_cast<double>(original.rows) / work.height};
    const double meanScale = (scale.x + scale.y) / 2;
    const auto native = [&](cv::Point2d p) {
        return cv::Point2d{(p.x + .5) * scale.x - .5, (p.y + .5) * scale.y - .5};
    };
    const auto inImage = [&](Point p) { return inside({p.x, p.y}, lab, 0); };
    const Matrix toWork{1 / scale.x, 0, (1 / scale.x - 1) / 2,
                        0, 1 / scale.y, (1 / scale.y - 1) / 2, 0, 0, 1};
    const auto matrix = coefficients(Homography(target.workToPaper.data()) * Homography(toWork.data()));
    std::vector<NativeContact> reviews(axes.size());
    for (std::size_t i = 0; i < axes.size(); ++i) {
        cancellation.check();
        const auto& axis = axes[i];
        const auto& track = axis.ray.track;
        const auto& contact = contacts[i];
        auto& review = reviews[i];
        if (contact.point) {
            review.oldPoint = native(*contact.point);
        }
        const auto anchor = native(axis.seed.center);
        review.appearance = tailAppearance(lab, anchor, std::clamp(1.3 * axis.seed.scale * meanScale, 7., 42.));
        const auto origin = native(contact.ends[0]), limit = native(contact.ends[1]);
        const auto delta = limit - origin;
        const double extent = length(delta);
        if (extent <= 30) {
            continue;
        }
        const auto direction = delta * (1 / extent);
        std::vector<MeasuredStrip> rivals;
        for (std::size_t j = 0; j < axes.size(); ++j) {
            if (i == j) {
                continue;
            }
            for (const auto& part : axes[j].ray.track.parts) {
                if (part.points.size() >= 8 && length(part.points.back() - part.points.front()) >= 12) {
                    rivals.push_back({{pixel(native(part.points.front())), pixel(native(part.points.back()))},
                                      std::max(1., part.width * meanScale * .43)});
                }
            }
        }
        review.options = nativeContactOptions(lab, matrix, origin, extent, direction, track.width * meanScale,
                                              track.residual * meanScale, rivals, cancellation);
        auto lastBreak = lastStripBreak(lab, anchor, direction, extent, track.width * meanScale, cancellation);
        if (trace) {
            trace->lastBreak(lastBreak);
        }
        review.reason = "native_no_supported_end";
        for (std::size_t j = 0; j < review.options.size(); ++j) {
            const auto& option = review.options[j];
            if (option.verdict != std::string_view("native_visible_end") ||
                !std::all_of(option.corners.begin(), option.corners.end(), inImage)) {
                continue;
            }
            if (!review.best) {
                review.best = j;
            } else {
                const auto& best = review.options[*review.best];
                if (length(option.point - best.point) > 9 && option.rank >= best.rank - 6) {
                    review.best.reset();
                    review.reason = "native_competing_ends";
                    break;
                }
            }
        }
        if (!review.best && !review.options.empty() && review.reason != std::string_view("native_competing_ends")) {
            review.reason = review.options.front().verdict;
        }
        if (lastBreak && std::all_of(lastBreak->corners.begin(), lastBreak->corners.end(), [&](Point p) {
                return inImage(p) && onFace(matrix, {p.x, p.y});
            })) {
            review.options.insert(review.options.begin(), std::move(*lastBreak));
            review.best = 0;
            review.reason = "last_strip_break";
        }
    }
    std::vector<bool> conflicts(reviews.size());
    for (std::size_t i = 0; i < reviews.size(); ++i) {
        if (!reviews[i].best) {
            continue;
        }
        const auto& a = reviews[i].options[*reviews[i].best];
        for (std::size_t j = i + 1; j < reviews.size(); ++j) {
            if (!reviews[j].best) {
                continue;
            }
            const auto& b = reviews[j].options[*reviews[j].best];
            if (length(a.point - b.point) <= std::max(5., .45 * (a.width + b.width))) {
                if (std::abs(a.rank - b.rank) < 9) {
                    conflicts[i] = conflicts[j] = true;
                } else {
                    conflicts[a.rank < b.rank ? i : j] = true;
                }
            }
        }
    }
    std::vector<MeasuredStrip> finalAxes;
    for (std::size_t i = 0; i < reviews.size(); ++i) {
        auto& review = reviews[i];
        if (conflicts[i]) {
            review.best.reset();
            review.reason = "native_shared_ending";
        }
        const auto* best = review.best ? &review.options[*review.best] : nullptr;
        if (best && best->centerline) {
            finalAxes.push_back({{pixel(native(axes[i].seed.center)), pixel(best->point)}, best->width / 2});
        } else {
            finalAxes.push_back({{pixel(native(contacts[i].ends[0])), pixel(native(contacts[i].ends[1]))},
                                 axes[i].ray.track.width * meanScale / 2});
        }
    }
    for (std::size_t i = 0; i < reviews.size(); ++i) {
        auto& review = reviews[i];
        auto* best = review.best ? &review.options[*review.best] : nullptr;
        if (!best || !best->centerline) {
            continue;
        }
        const auto ray = best->point - native(axes[i].seed.center);
        const double extent = length(ray);
        for (std::size_t j = 0; j < finalAxes.size(); ++j) {
            const auto& rival = finalAxes[j];
            const auto [a, b] = rival.ends;
            if (i != j && extent > 0 && std::hypot(b.x - a.x, b.y - a.y) > 1 &&
                coversNativeJunction(best->point, ray * (1 / extent), rival, best->width)) {
                best->atCrossing = true;
                break;
            }
        }
    }
    if (trace) {
        trace->native(reviews);
    }
    return reviews;
}

std::vector<Candidate> originalCandidates(const RegisteredTarget& target, Size original, Size work,
        const std::vector<DirectedAxis>& axes, const std::vector<WorkingContact>& contacts,
        const std::vector<NativeContact>& reviews) {
    const auto originalPoint = [&](cv::Point2d p) {
        return workToOriginal({std::clamp(p.x, 0., work.width - 1.), std::clamp(p.y, 0., work.height - 1.)},
                              original, work);
    };
    std::vector<Candidate> candidates;
    candidates.reserve(axes.size());
    for (std::size_t i = 0; i < axes.size(); ++i) {
        const auto& track = axes[i].ray.track;
        const auto& review = reviews[i];
        Candidate candidate{};
        candidate.axis = {originalPoint(contacts[i].ends[0]), originalPoint(contacts[i].ends[1])};
        candidate.state = "unresolved";
        for (std::size_t j = 0; j < std::min<std::size_t>(16, track.parts.size()); ++j) {
            const auto& part = track.parts[j];
            candidate.edges.push_back({originalPoint(part.points.front()), originalPoint(part.points.back())});
        }
        if (review.best) {
            const auto& best = review.options[*review.best];
            Corridor workCorners;
            std::transform(best.corners.begin(), best.corners.end(), workCorners.begin(),
                           [&](Point p) { return originalToWork(p, original, work); });
            const auto plane = planeCorridor(target.workToPaper, workCorners);
            const auto entry = originalToWork(pixel(best.point), original, work);
            const auto paper = project(target.workToPaper, entry);
            if (plane && paper && std::all_of(plane->begin(), plane->end(), [](Point p) {
                    return std::hypot(p.x, p.y) <= 1.10;
                })) {
                candidate.contact = originalPoint({entry.x, entry.y});
                candidate.paper = paper;
                candidate.region = best.corners;
                candidate.state = "hypothesis";
                candidate.uncertainty = target.uncertainty;
                candidate.range = scoreRange(*plane, candidate.uncertainty);
                candidate.scoreBasis = best.verdict;
                if (candidate.range && (*candidate.range)[0] == (*candidate.range)[1]) {
                    candidate.score = score(*paper, candidate.uncertainty).points;
                }
                if (best.centerline) {
                    candidate.axis = {originalPoint(axes[i].seed.center), *candidate.contact};
                    candidate.edges = best.edges;
                }
            }
        }
        candidates.push_back(std::move(candidate));
    }
    return candidates;
}

namespace {

struct RidgeGeometry {
    cv::Point2d center;
    double radius;
};

RidgeGeometry ridgeGeometry(const RegisteredTarget& target, Size original, Size work) {
    const auto toPixel = [&](Point paper) {
        const auto p = project(target.paperToWork, paper);
        if (!p) {
            throw std::runtime_error("invalid target outline");
        }
        const auto px = workToOriginal(*p, original, work);
        return cv::Point2d{px.x, px.y};
    };
    const auto center = toPixel({0, 0});
    std::vector<double> radius;
    for (int i = 0; i < 96; ++i) {
        const double angle = (2 * pi / 96) * i;
        radius.push_back(length(toPixel({std::cos(angle), std::sin(angle)}) - center));
    }
    return {center, quantile(std::move(radius), .5)};
}

double graySample(const cv::Mat& gray, cv::Point2d point) {
    return gray.at<uint8_t>(std::clamp(static_cast<int>(roundEven(point.y)), 0, gray.rows - 1),
                            std::clamp(static_cast<int>(roundEven(point.x)), 0, gray.cols - 1));
}

}  // namespace

std::vector<RidgeSeed> pairedAxes(const cv::Mat& gray, const RegisteredTarget& target, Size work,
                                  const Cancellation& cancellation) {
    const auto [center, radius] = ridgeGeometry(target, {gray.cols, gray.rows}, work);
    std::vector<cv::Vec4f> lines;
    cv::createLineSegmentDetector()->detect(gray, lines);
    struct Edge {
        cv::Point2f a, b, axis;
        float length;
    };
    std::vector<Edge> segments;
    for (const auto& line : lines) {
        cv::Point2f a{line[0], line[1]}, b{line[2], line[3]};
        double near = length(cv::Point2d(a) - center), far = length(cv::Point2d(b) - center);
        if (near > far) {
            std::swap(a, b);
            std::swap(near, far);
        }
        const auto delta = b - a;
        const float span = std::sqrt(delta.dot(delta));
        if (span >= std::max(12., .13 * radius) && near < 1.15 * radius) {
            segments.push_back({a, b, {delta.x / span, delta.y / span}, span});
        }
    }
    const int diagonal = static_cast<int>(std::hypot(gray.cols, gray.rows));
    std::vector<std::pair<double, RidgeSeed>> proposals;
    for (std::size_t i = 0; i < segments.size(); ++i) {
        const auto& first = segments[i];
        const auto a = first.a, axis = first.axis;
        const cv::Point2f normal{-axis.y, axis.x};
        for (std::size_t j = i + 1; j < segments.size(); ++j) {
            cancellation.check();
            const auto& second = segments[j];
            const auto c = second.a, d = second.b, axis2 = second.axis;
            const float dot = axis.dot(axis2);
            if (dot < std::cos(radians(7))) {
                continue;
            }
            const float start = std::max(0.f, (c - a).dot(axis)), end = std::min(first.length, (d - a).dot(axis));
            if (end - start < std::max(12., .11 * radius)) {
                continue;
            }
            const auto midpoint = a + axis * ((start + end) / 2);
            const float offset = (c - midpoint).dot(normal) + ((midpoint - c).dot(axis) / dot) * axis2.dot(normal);
            const float width = std::abs(offset);
            if (width < std::max(2., .015 * radius) || width > .12 * radius) {
                continue;
            }
            const cv::Point2d origin(a + axis * ((start + end) / 2) + normal * (.5f * offset));
            const auto sum = axis + axis2;
            const float norm = std::sqrt(sum.dot(sum));
            const cv::Point2f lsdDirection{sum.x / norm, sum.y / norm};
            const cv::Point2d direction(lsdDirection);
            const auto offsetPx = pairedEdgeFlank(lsdDirection.x, lsdDirection.y, width);
            const cv::Point2d flank{offsetPx.x, offsetPx.y};
            Pixels xy;
            for (int t = -diagonal; t <= diagonal; ++t) {
                const auto p = origin + direction * t;
                if (p.x >= 0 && p.x < gray.cols - 1 && p.y >= 0 && p.y < gray.rows - 1) {
                    xy.push_back(p);
                }
            }
            const int size = static_cast<int>(xy.size());
            if (size < 3) {
                continue;
            }
            cv::Mat1b strong(1, size), weak(1, size), uniform(1, size);
            int pivot = 0;
            double miss = std::numeric_limits<double>::infinity();
            for (int k = 0; k < size; ++k) {
                const double middle = graySample(gray, xy[k]);
                const double left = graySample(gray, xy[k] + flank) - middle;
                const double right = graySample(gray, xy[k] - flank) - middle;
                strong(0, k) = std::min(left, right) > 13;
                weak(0, k) = std::max(left, right) > 17 && middle < 126;
                uniform(0, k) = std::max(std::abs(left), std::abs(right)) < 22;
                const double distance = length(xy[k] - origin);
                if (distance < miss) {
                    miss = distance;
                    pivot = k;
                }
            }
            const int before = std::max(0, pivot - 5), after = std::min(size, pivot + 6);
            if (countFlags(strong, before, after) < .55 * (after - before)) {
                continue;
            }
            const auto walk = [&](int step) {
                int last = pivot;
                for (int k = pivot + step; k >= 0 && k < size; k += step) {
                    if (weak(0, k)) {
                        last = k;
                    }
                    if (std::abs(k - last) > std::max(4., static_cast<double>(width))) {
                        break;
                    }
                }
                return last;
            };
            const int first = walk(-1), last = walk(1);
            const auto near = xy[first], far = xy[last];
            const double border = std::min({far.x, far.y, gray.cols - 1 - far.x, gray.rows - 1 - far.y});
            if (border > std::max(12., .18 * radius) || last - first < .58 * radius ||
                length(near - center) > .98 * radius) {
                continue;
            }
            const double fraction = static_cast<double>(countFlags(strong, first, last + 1)) / (last - first + 1);
            if (fraction < .32) {
                continue;
            }
            const int pad = pairedEdgeTipPad(width);
            const int ahead = std::max(0, first - pad - 2), aheadEnd = std::max(0, first - 2);
            const int approachEnd = std::min(size, first + pad + 4);
            const bool tip = aheadEnd - ahead >= 3 && countFlags(uniform, ahead, aheadEnd) >= .6 * (aheadEnd - ahead) &&
                             countFlags(strong, first, approachEnd) >= .45 * (approachEnd - first);
            proposals.push_back({fraction * (last - first), {far, near, width, tip}});
        }
    }
    std::stable_sort(proposals.begin(), proposals.end(), [](const auto& a, const auto& b) { return a.first > b.first; });
    std::vector<RidgeSeed> kept;
    for (const auto& proposal : proposals) {
        const auto& seed = proposal.second;
        const auto delta = seed.outer - seed.inner;
        const auto side = perpendicular(delta * (1 / length(delta)));
        if (std::none_of(kept.begin(), kept.end(), [&](const auto& other) {
                const double tolerance = std::max(seed.width, other.width);
                return std::abs((other.inner - seed.inner).dot(side)) < tolerance &&
                       std::abs((other.outer - seed.outer).dot(side)) < tolerance;
            })) {
            kept.push_back(seed);
        }
    }
    return kept;
}

namespace {

struct PaperMaps {
    std::vector<double> rings;
    std::vector<double> evidence;
    std::vector<float> dark;
};

PaperMaps paperMaps(const cv::Mat& original, const Matrix& matrix, const Cancellation& cancellation) {
    cv::Mat lab;
    cv::cvtColor(original, lab, cv::COLOR_BGR2Lab);
    const auto size = original.total();
    PaperMaps maps{std::vector<double>(size), std::vector<double>(size), std::vector<float>(size)};
    using Histogram = std::array<std::size_t, 256>;
    std::array<std::array<Histogram, 3>, 5> histograms{};
    std::array<std::size_t, 5> counts{};
    for (int y = 0; y < lab.rows; ++y) {
        cancellation.check();
        const auto* row = lab.ptr<cv::Vec3b>(y);
        for (int x = 0; x < lab.cols; ++x) {
            const std::size_t index = static_cast<std::size_t>(y) * lab.cols + x;
            const double w = matrix[6] * x + matrix[7] * y + matrix[8];
            const double r = std::hypot((matrix[0] * x + matrix[1] * y + matrix[2]) / w,
                                        (matrix[3] * x + matrix[4] * y + matrix[5]) / w);
            maps.rings[index] = r;
            for (int band = 0; band < 5; ++band) {
                if (r > .2 * band + .024 && r < .2 * (band + 1) - .024) {
                    ++counts[band];
                    for (int c = 0; c < 3; ++c) {
                        ++histograms[band][c][row[x][c]];
                    }
                }
            }
        }
    }
    std::array<cv::Vec3f, 5> typical{};
    for (int band = 0; band < 5; ++band) {
        if (counts[band]) {
            for (int c = 0; c < 3; ++c) {
                typical[band][c] = static_cast<float>(percentile(histograms[band][c], counts[band], 50.));
            }
        }
    }
    for (int y = 0; y < lab.rows; ++y) {
        cancellation.check();
        const auto* row = lab.ptr<cv::Vec3b>(y);
        for (int x = 0; x < lab.cols; ++x) {
            const std::size_t index = static_cast<std::size_t>(y) * lab.cols + x;
            const double r = maps.rings[index];
            for (int band = 0; band < 5; ++band) {
                if (counts[band] && r >= .2 * band && r < .2 * (band + 1)) {
                    const auto labColor = row[x];
                    const cv::Vec3f delta{labColor[0] - typical[band][0], labColor[1] - typical[band][1],
                                          labColor[2] - typical[band][2]};
                    const float chroma = std::sqrt(delta[1] * delta[1] + delta[2] * delta[2]);
                    const float foreign = std::min(120.f, .8f * chroma + .35f * std::abs(delta[0]));
                    const double evidence = std::max(static_cast<double>(std::max(0.f, -delta[0])), .8 * foreign);
                    maps.evidence[index] = evidence;
                    maps.dark[index] = static_cast<float>(evidence);
                    break;
                }
            }
        }
    }
    return maps;
}

cv::Point2d rotatedAxis(cv::Point2d axis, int degrees) {
    const double angle = radians(degrees);
    return axis * std::cos(angle) + perpendicular(axis) * std::sin(angle);
}

std::vector<RidgeTrack> ridgeTracks(const std::vector<float>& gray, const PaperMaps& maps, Size image,
        const RidgeGeometry& geometry, const std::vector<RidgeSeed>& seeds, const Cancellation& cancellation) {
    const auto [center, radius] = geometry;
    const int diagonal = static_cast<int>(std::hypot(image.width, image.height));
    std::vector<RidgeTrack> proposals;
    for (const auto& seed : seeds) {
        const auto delta = seed.outer - seed.inner;
        const auto axis = delta * (1 / length(delta));
        for (int angle = -12; angle <= 12; ++angle) {
            const auto direction = rotatedAxis(axis, angle);
            const auto normal = perpendicular(direction);
            for (double shift = -.16 * radius; shift < .16 * radius; shift += 1.5) {
                cancellation.check();
                const auto origin = seed.inner + normal * shift;
                std::vector<double> xy;
                for (int t = -static_cast<int>(2 * radius); t < diagonal; ++t) {
                    const auto p = origin + direction * t;
                    if (p.x >= 1 && p.x < image.width - 1 && p.y >= 1 && p.y < image.height - 1) {
                        xy.push_back(p.x);
                        xy.push_back(p.y);
                    }
                }
                if (xy.size() < 8 || static_cast<double>(xy.size() / 2) < radius * .7) {
                    continue;
                }
                const cv::Point2d border{xy[xy.size() - 2], xy.back()};
                if (length(border - seed.outer) > .24 * radius) {
                    continue;
                }
                for (double width : {std::max(2.5, seed.width * .55), seed.width * .90}) {
                    const auto response = trackResponse(gray, maps.rings, maps.evidence, xy, image, pixel(origin),
                                                        pixel(direction), width, radius, pixel(center), cancellation);
                    for (std::size_t i = 0; i < response.indices.size(); ++i) {
                        const int j = 2 * response.indices[i];
                        proposals.push_back({response.merits[i], {xy[j], xy[j + 1]}, border, width, direction});
                    }
                }
            }
        }
    }
    std::stable_sort(proposals.begin(), proposals.end(), [](const auto& a, const auto& b) { return a.merit > b.merit; });
    std::vector<RidgeTrack> keep;
    for (const auto& row : proposals) {
        cancellation.check();
        if (std::none_of(keep.begin(), keep.end(), [&](const auto& other) {
                const auto normal = perpendicular(other.axis);
                double offsets = 0;
                for (double f : {.15, .45, .75, .95}) {
                    offsets += std::abs((row.end + (row.border - row.end) * f - other.end).dot(normal));
                }
                return offsets / 4 < .7 * (row.width + other.width) + 1 ||
                    (length(row.end - other.end) < std::max(row.width, other.width) * 1.5 &&
                     length(row.border - other.border) < .12 * radius);
            })) {
            keep.push_back(row);
        }
    }
    return keep;
}

std::vector<RidgeCap> ridgeCaps(const std::vector<float>& gray, const PaperMaps& maps, Size image,
        double radius, const std::vector<RidgeSeed>& seeds, const Cancellation& cancellation, RidgeTrace* trace) {
    std::vector<RidgeCap> proposals;
    for (const auto& seed : seeds) {
        const auto delta = seed.outer - seed.inner;
        const auto axis = delta * (1 / length(delta)), normal = perpendicular(axis);
        std::vector<int32_t> points;
        for (int y = 0; y < image.height; ++y) {
            cancellation.check();
            for (int x = 0; x < image.width; ++x) {
                const cv::Point2d offset{x - seed.inner.x, y - seed.inner.y};
                if (maps.rings[static_cast<std::size_t>(y) * image.width + x] < .96 &&
                    std::abs(offset.dot(normal)) < std::max(3 * seed.width, .12 * radius) &&
                    offset.dot(axis) < .5 * radius) {
                    points.push_back(x);
                    points.push_back(y);
                }
            }
        }
        if (points.empty()) {
            continue;
        }
        for (int angle = -12; angle <= 12; angle += 3) {
            const auto direction = rotatedAxis(axis, angle);
            for (double d : {std::max(2.5, seed.width * .58), seed.width * .9}) {
                const double flank = d * .5 + 1.6;
                const auto values = capResponse(gray, maps.dark, points, image, pixel(direction), flank, cancellation);
                const auto selected = topCapIndices(values, cancellation);
                if (trace) {
                    trace->capPacket(gray, points, direction, flank, values, selected);
                }
                for (const int j : selected) {
                    proposals.push_back({values[j], {static_cast<double>(points[2 * j]), static_cast<double>(points[2 * j + 1])},
                                         direction, d, seed.outer});
                }
            }
        }
    }
    std::stable_sort(proposals.begin(), proposals.end(), [](const auto& a, const auto& b) { return a.rank > b.rank; });
    std::vector<RidgeCap> accepted;
    for (const auto& proposal : proposals) {
        if (std::abs((proposal.outer - proposal.point).dot(perpendicular(proposal.direction))) <=
                std::max(3 * proposal.diameter, .12 * radius) &&
            std::none_of(accepted.begin(), accepted.end(), [&](const auto& other) {
                return length(proposal.point - other.point) < 2 * std::max(proposal.diameter, other.diameter);
            })) {
            accepted.push_back(proposal);
        }
    }
    return accepted;
}

std::vector<Candidate> reconcileRidge(const cv::Mat& gray, const RegisteredTarget& target,
        const std::vector<RidgeTrack>& rows, const std::vector<RidgeCap>& caps, const Cancellation& cancellation) {
    std::vector<RidgeEnding> fitted;
    for (const auto& row : rows) {
        cancellation.check();
        double best = -std::numeric_limits<double>::infinity();
        RidgeEnding fit{pixel(row.end), pixel(row.border), row.width, pixel(row.end), "uncertain"};
        for (const auto& cap : caps) {
            const auto vector = row.border - cap.point;
            const double span = length(vector);
            if (span <= 0) {
                continue;
            }
            const auto unit = vector * (1 / span);
            if (row.axis.dot(unit) < .989 || cap.direction.dot(unit) < .975 ||
                length(cap.point - row.end) > .55 * length(row.border - row.end)) {
                continue;
            }
            const auto side = perpendicular(unit);
            double weight = 0;
            for (int t = 1; t < span; ++t) {
                const auto xy = cap.point + unit * t;
                const auto flank = side * (cap.diameter * .5 * (1 + .7 * t / span) + 1.2);
                const double contrast = std::min(graySample(gray, xy + flank), graySample(gray, xy - flank)) -
                                        graySample(gray, xy);
                weight += std::clamp(contrast, 0., 45.);
            }
            weight += 8 * cap.rank;
            if (weight > best) {
                best = weight;
                fit.point = pixel(cap.point);
                fit.state = "visible";
            }
        }
        fitted.push_back(fit);
    }
    resolveRidgeOverlaps(fitted, cancellation);
    std::vector<Candidate> results;
    for (const auto& row : fitted) {
        Candidate candidate{};
        candidate.axis = {row.border, row.point};
        candidate.state = row.state.data();
        if (row.state != "bundle" && row.state != "uncertain") {
            candidate.contact = row.point;
            candidate.paper = project(target.originalToPaper, *candidate.contact);
            if (candidate.paper) {
                candidate.uncertainty = ridgeContactUncertainty(
                    target.originalToPaper, row.point, *candidate.paper, row.width, target.uncertainty);
                if (candidate.uncertainty) {
                    candidate.score = score(*candidate.paper).points;
                    candidate.range = ridgeScoreRange(*candidate.paper, *candidate.uncertainty);
                    candidate.scoreBasis = row.state == "crossing" ? "occlusion_location" : "visible_contact";
                }
            }
        }
        results.push_back(std::move(candidate));
    }
    return results;
}

}  // namespace

std::vector<Candidate> reviewRidge(const cv::Mat& original, const cv::Mat& gray, const RegisteredTarget& target,
        Size work, const std::vector<RidgeSeed>& seeds, const Cancellation& cancellation, RidgeTrace* trace) {
    if (trace) {
        trace->paired(seeds);
    }
    std::vector<RidgeTrack> rows;
    std::vector<RidgeCap> caps;
    if (!seeds.empty() || trace) {
        const Size image{original.cols, original.rows};
        const auto geometry = ridgeGeometry(target, image, work);
        const auto maps = paperMaps(original, target.originalToPaper, cancellation);
        if (trace) {
            trace->maps(maps.rings, maps.evidence, maps.dark);
        }
        std::vector<float> light;
        light.reserve(original.total());
        for (int y = 0; y < gray.rows; ++y) {
            const auto* row = gray.ptr<uint8_t>(y);
            light.insert(light.end(), row, row + gray.cols);
        }
        rows = ridgeTracks(light, maps, image, geometry, seeds, cancellation);
        caps = ridgeCaps(light, maps, image, geometry.radius, seeds, cancellation, trace);
    }
    if (trace) {
        trace->tracks(rows);
        trace->caps(caps);
    }
    auto reconciled = reconcileRidge(gray, target, rows, caps, cancellation);
    if (trace) {
        trace->reconciled(reconciled);
    }
    return reconciled;
}

FrameAnalysis runFrameAnalysis(const cam05_bgr_frame& frame, const Cancellation& cancellation) {
    using Clock = std::chrono::steady_clock;
    const auto elapsed = [](Clock::time_point start) {
        return std::chrono::duration<double, std::milli>(Clock::now() - start).count();
    };
    FrameAnalysis result;
    auto started = Clock::now();
    const auto input = prepareRegistration(frame, cancellation);
    const Size original{static_cast<int>(frame.width), static_cast<int>(frame.height)};
    const Size work{input.working.cols, input.working.rows};
    result.registration = registerTarget(input, original, cancellation);
    result.registrationMs = elapsed(started);
    if (!result.registration.target) {
        return result;
    }
    started = Clock::now();
    const auto& target = *result.registration.target;
    const auto axes = detectDirectedAxes(input.working, target.workToPaper, cancellation);
    if (axes.empty()) {
        cv::Mat gray;
        cv::cvtColor(input.original, gray, cv::COLOR_BGR2GRAY);
        const auto seeds = pairedAxes(gray, target, work, cancellation);
        result.axesMs = elapsed(started);
        started = Clock::now();
        result.candidates = reviewRidge(input.original, gray, target, work, seeds, cancellation);
        result.contactsMs = elapsed(started);
        result.mode = "ridge";
        return result;
    }
    result.axesMs = elapsed(started);
    started = Clock::now();
    const auto contacts = detectWorkingContacts(input.working, target.workToPaper, axes, cancellation);
    const auto reviews = localizeNativeContacts(input.original, target, work, axes, contacts, cancellation);
    result.candidates = originalCandidates(target, original, work, axes, contacts, reviews);
    result.contactsMs = elapsed(started);
    result.mode = "original";
    return result;
}

}  // namespace cam05
