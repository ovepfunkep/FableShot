#include "numeric.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>
#include <utility>

namespace cam05 {
namespace {

constexpr double shaftRadius = 6.0 / 400.0;
constexpr double epsilon = 1e-9;

bool finite(Point point) {
    return std::isfinite(point.x) && std::isfinite(point.y);
}

double paperDistance(Point point) {
    if (!finite(point)) {
        return std::hypot(point.x, point.y);
    }
    const double high = std::max(std::abs(point.x), std::abs(point.y));
    const double low = std::min(std::abs(point.x), std::abs(point.y));
    if (low == 0) {
        return high;
    }
    // Scale before squaring and recover the rounding error before scoring.
    // MSVC hypot can differ from Python math.hypot at a ring's epsilon boundary.
    int exponent;
    const double x = std::frexp(high, &exponent), y = std::scalbn(low, -exponent);
    const double xx = x * x, yy = y * y, sum = xx + yy;
    const double error = ((xx - sum) + yy) + std::fma(x, x, -xx) + std::fma(y, y, -yy);
    const double root = std::sqrt(sum);
    const double correction = (std::fma(-root, root, sum) + error) / (2 * root);
    return std::scalbn(root + correction, exponent);
}

}  // namespace

double roundEven(double value) {
    // np.rint / Python round on finite coordinates, including negative ties.
    if (!std::isfinite(value) || value == 0) {
        return value;
    }
    const double lower = std::floor(value);
    const double fraction = value - lower;
    const bool increment = fraction > .5 || (fraction == .5 && std::fmod(lower, 2.) != 0);
    const double rounded = lower + increment;
    return rounded == 0 ? std::copysign(0., value) : rounded;
}

double quantile(std::vector<double> values, double fraction) {
    if (values.empty() || !(fraction >= 0 && fraction <= 1)) {
        throw std::invalid_argument("invalid quantile");
    }
    // A NaN in any position propagates from np.quantile.
    if (std::any_of(values.begin(), values.end(), [](double value) { return std::isnan(value); })) {
        return NAN;
    }
    std::sort(values.begin(), values.end());
    const double position = static_cast<double>(values.size() - 1) * fraction;
    const auto index = static_cast<std::size_t>(position);
    const double weight = position - static_cast<double>(index);
    const double a = values[index];
    const double b = values[std::min(index + 1, values.size() - 1)];
    const double difference = b - a;
    // NumPy's _lerp uses the second endpoint for weights >= .5.
    return weight < .5 ? a + difference * weight : b - difference * (1. - weight);
}

namespace {

template<typename T>
T numpySum(const T* values, std::size_t count) {
    if (count < 8) {
        T result = static_cast<T>(-0.);
        for (std::size_t i = 0; i < count; ++i) {
            result += values[i];
        }
        return result;
    }
    if (count > 128) {
        const auto half = (count / 2) & ~std::size_t{7};
        return numpySum(values, half) + numpySum(values + half, count - half);
    }
    std::array<T, 8> lanes;
    std::copy_n(values, lanes.size(), lanes.begin());
    std::size_t i = lanes.size();
    for (; i + lanes.size() <= count; i += lanes.size()) {
        for (std::size_t j = 0; j < lanes.size(); ++j) {
            lanes[j] += values[i + j];
        }
    }
    T result = ((lanes[0] + lanes[1]) + (lanes[2] + lanes[3])) +
               ((lanes[4] + lanes[5]) + (lanes[6] + lanes[7]));
    for (; i < count; ++i) {
        result += values[i];
    }
    return result;
}

}  // namespace

float numpyFloatSum(const float* values, std::size_t count) {
    return numpySum(values, count);
}

double numpyDoubleSum(const double* values, std::size_t count) {
    return numpySum(values, count);
}

Point pairedEdgeFlank(float dx, float dy, float width) {
    // experiment.paired_axes forms this offset on the float32 LSD line.
    // Adding the offset to the float64 sampling lattice happens afterwards.
    const float distance = .5f * width + 2.f;
    return {-dy * distance, dx * distance};
}

int pairedEdgeTipPad(float width) {
    // The width remains a NumPy float32 scalar through multiplication by .65.
    const float scaled = width * .65f;
    return std::max(3, static_cast<int>(roundEven(scaled)));
}

double medianLabGap(std::vector<float> gaps) {
    if (gaps.empty()) {
        throw std::invalid_argument("empty Lab gap sample");
    }
    // native_contact_options takes np.median on float32 norms. Average the
    // middle pair in that dtype before widening the contrast to Python float.
    std::sort(gaps.begin(), gaps.end());
    const auto middle = gaps.size() / 2;
    return gaps.size() % 2 ? gaps[middle] : (gaps[middle - 1] + gaps[middle]) * .5f;
}

std::vector<int> topCapIndices(const std::vector<float>& scores, const Cancellation& cancellation) {
    std::vector<int> indices;
    for (std::size_t i = 0; i < scores.size(); ++i) {
        if (i % 1024 == 0) {
            cancellation.check();
        }
        if (scores[i] >= 0) {
            indices.push_back(static_cast<int>(i));
        }
    }
    // EFFECTIVE.inspect takes the ascending suffix of argsort on compacted
    // float32 keys. Model the x64 AVX2 small-sort network in scalar C++.
    // Equal keys never swap directly, but can cross at a nonadjacent exchange.
    const auto n = indices.size();
    if (n <= 256) {
        const auto exchange = [&](std::size_t left, std::size_t right) {
            // Missing lanes behave like +infinity at the end of each run.
            if (right < n && scores[indices[left]] > scores[indices[right]]) {
                std::swap(indices[left], indices[right]);
            }
        };
        for (std::size_t half = 1; half < n; half *= 2) {
            // Merge ascending runs by reflecting the second, then split
            // each bitonic half recursively at decreasing distances.
            for (std::size_t base = 0; base + half < n; base += 2 * half) {
                for (std::size_t i = 0; i < half; ++i) {
                    exchange(base + i, base + 2 * half - 1 - i);
                }
            }
            for (std::size_t gap = half / 2; gap; gap /= 2) {
                for (std::size_t base = 0; base + gap < n; base += 2 * gap) {
                    for (std::size_t i = 0; i < gap; ++i) {
                        exchange(base + i, base + gap + i);
                    }
                }
            }
        }
    } else {
        // Larger NumPy partitions have a separate, dispatch-specific tie
        // order. Keep the port's deterministic secondary key for this case.
        std::sort(indices.begin(), indices.end(), [&](int a, int b) {
            return scores[a] != scores[b] ? scores[a] < scores[b] : a < b;
        });
    }
    if (indices.size() > 16) {
        indices.erase(indices.begin(), indices.end() - 16);
    }
    cancellation.check();
    return indices;
}

Size workSize(Size original) {
    const double scale = std::min(1.0, 1280.0 / std::max(original.width, original.height));
    return {static_cast<int>(roundEven(original.width * scale)),
            static_cast<int>(roundEven(original.height * scale))};
}

Point originalToWork(Point point, Size original, Size work) {
    return {(point.x + .5) * work.width / original.width - .5,
            (point.y + .5) * work.height / original.height - .5};
}

Point workToOriginal(Point point, Size original, Size work) {
    return originalToWork(point, work, original);
}

Matrix originalToWorkMatrix(Size original, Size work) {
    const double sx = static_cast<double>(work.width) / original.width;
    const double sy = static_cast<double>(work.height) / original.height;
    return {sx, 0, (sx - 1) / 2, 0, sy, (sy - 1) / 2, 0, 0, 1};
}

std::optional<Point> project(const Matrix& matrix, Point point) {
    const auto& [a, b, c, d, e, f, g, h, i] = matrix;
    const double denominator = g * point.x + h * point.y + i;
    if (!std::isfinite(denominator) || std::abs(denominator) < 1e-12) {
        return std::nullopt;
    }
    const Point projected{(a * point.x + b * point.y + c) / denominator,
                          (d * point.x + e * point.y + f) / denominator};
    return finite(projected) ? std::optional<Point>(projected) : std::nullopt;
}

Score score(Point point, std::optional<double> uncertainty) {
    if (!finite(point) || (uncertainty && (!std::isfinite(*uncertainty) || *uncertainty < 0))) {
        throw std::invalid_argument("invalid scoring geometry");
    }
    const double distance = paperDistance(point);
    const double edge = std::max(0., distance - shaftRadius);
    Score result{0, false, !uncertainty};
    for (int ring = 1; ring <= 10; ++ring) {
        const double radius = ring / 10.0;
        if (result.points == 0 && edge <= radius + epsilon) {
            result.points = 11 - ring;
            result.lineCut = distance > radius + epsilon;
        }
        if (uncertainty && std::abs(distance - (radius + shaftRadius)) <= *uncertainty + epsilon) {
            result.boundaryReview = true;
        }
    }
    return result;
}

std::optional<double> ridgeContactUncertainty(
        const Matrix& originalToPaper, Point contact, Point paper, double width, double calibrationUncertainty) {
    const auto offset = project(originalToPaper, {contact.x + width * .5, contact.y});
    if (!offset) {
        return std::nullopt;
    }
    const double dx = offset->x - paper.x, dy = offset->y - paper.y;
    return calibrationUncertainty + std::sqrt(dx * dx + dy * dy);
}

std::array<int, 2> ridgeScoreRange(Point paper, double delta) {
    // bundle_review.reconcile uses the Euclidean norm to form each padded
    // point before core.score measures that point again.
    const double radius = std::sqrt(paper.x * paper.x + paper.y * paper.y);
    // At the exact center any radial direction gives the same interval.
    const Point unit = radius == 0 ? Point{1, 0} : Point{paper.x / radius, paper.y / radius};
    const auto at = [&](double r) { return score({unit.x * r, unit.y * r}).points; };
    return {at(radius + delta), at(std::max(0., radius - delta))};
}

std::optional<Interval> stripInterval(Point origin, Point direction, const Segment& ends, double halfWidth) {
    const auto [a, b] = ends;
    const double length = std::hypot(b.x - a.x, b.y - a.y);
    if (length <= 0 || halfWidth <= 0) {
        return std::nullopt;
    }
    const double ux = (b.x - a.x) / length, uy = (b.y - a.y) / length;
    const double x = origin.x - a.x, y = origin.y - a.y;
    const auto [dx, dy] = direction;
    double lo = -std::numeric_limits<double>::infinity(), hi = -lo;
    const std::array<std::array<double, 4>, 2> slabs{{
        {x * ux + y * uy, dx * ux + dy * uy, 0, length},
        {-x * uy + y * ux, -dx * uy + dy * ux, -halfWidth, halfWidth},
    }};
    for (const auto& [at, delta, low, high] : slabs) {
        if (std::abs(delta) < 1e-10) {
            if (at < low || at > high) {
                return std::nullopt;
            }
        } else {
            const double first = (low - at) / delta, last = (high - at) / delta;
            lo = std::max(lo, std::min(first, last));
            hi = std::min(hi, std::max(first, last));
        }
    }
    return lo < hi && std::isfinite(lo) && std::isfinite(hi) ?
        std::optional(Interval{lo, hi}) : std::nullopt;
}

std::optional<Interval> overlapAtDisappearance(std::vector<Interval> intervals, double margin) {
    std::sort(intervals.begin(), intervals.end());
    std::optional<Interval> merged;
    for (const auto& [lo, hi] : intervals) {
        if (merged && lo <= merged->second + 1) {
            merged->second = std::max(merged->second, hi);
        } else {
            if (merged && merged->first <= margin && merged->second >= 1) {
                return merged;
            }
            merged = Interval{lo, hi};
        }
    }
    return merged && merged->first <= margin && merged->second >= 1 ? merged : std::nullopt;
}

std::optional<std::vector<Point>> planeCorridor(const Matrix& matrix, const Corridor& corners) {
    bool positive = true, negative = true;
    std::vector<Point> mapped;
    mapped.reserve(corners.size());
    for (const auto corner : corners) {
        const double w = matrix[6] * corner.x + matrix[7] * corner.y + matrix[8];
        positive &= w > 1e-9;
        negative &= w < -1e-9;
        const auto point = project(matrix, corner);
        if (!point) {
            return std::nullopt;
        }
        mapped.push_back(*point);
    }
    return positive || negative ? std::optional(std::move(mapped)) : std::nullopt;
}

void resolveRidgeOverlaps(std::vector<RidgeEnding>& fitted, const Cancellation& cancellation) {
    const auto distance = [](Point a, Point b) {
        const double x = a.x - b.x, y = a.y - b.y;
        return std::sqrt(x * x + y * y);
    };
    for (auto& a : fitted) {
        cancellation.check();
        const auto p = a.point;
        const double lengthA = distance(a.border, p);
        if (lengthA <= 0) {
            continue;
        }
        const Point v{(a.border.x - p.x) / lengthA, (a.border.y - p.y) / lengthA};
        for (const auto& b : fitted) {
            if (&a == &b) {
                continue;
            }
            const auto q = b.point;
            const double tolerance = 2 * std::max(a.width, b.width);
            if (distance(p, q) < tolerance) {
                a.state = "bundle";
                break;
            }
            if (distance(a.initial, b.initial) < tolerance) {
                if (a.state == "visible") {
                    a.state = "visible_unassigned";
                }
                continue;
            }
            const double lengthB = distance(b.border, q);
            if (lengthB <= 0) {
                continue;
            }
            const Point w{(b.border.x - q.x) / lengthB, (b.border.y - q.y) / lengthB};
            const double cross = v.x * w.y - v.y * w.x;
            if (std::abs(cross) < .25) {
                continue;
            }
            const double dx = q.x - p.x, dy = q.y - p.y;
            const double ta = (dx * w.y - dy * w.x) / cross;
            const double tb = (dx * v.y - dy * v.x) / cross;
            if (-2 * a.width < ta && ta < 3 * a.width && 2 * b.width < tb && tb < lengthB - 2 * b.width) {
                a.point = {p.x + v.x * ta, p.y + v.y * ta};
                a.state = "crossing";
                break;
            }
        }
    }
    const auto order = [](const auto& row) { return row.point.y + .09 * (row.border.y - row.point.y); };
    std::stable_sort(fitted.begin(), fitted.end(), [&](const auto& a, const auto& b) { return order(a) < order(b); });
}

std::optional<std::array<int, 2>> scoreRange(
    const std::vector<Point>& points, std::optional<double> uncertainty) {
    if (points.empty() || !uncertainty || !std::isfinite(*uncertainty) || *uncertainty < 0 ||
        !std::all_of(points.begin(), points.end(), finite)) {
        return std::nullopt;
    }
    double near = paperDistance(points.front());
    double far = near;
    bool hasEdge = false;
    bool nonnegative = true;
    bool nonpositive = true;
    for (std::size_t i = 0; i < points.size(); ++i) {
        const auto [x, y] = points[i];
        const auto [nx, ny] = points[(i + 1) % points.size()];
        const double dx = nx - x;
        const double dy = ny - y;
        const double squared = dx * dx + dy * dy;
        far = std::max(far, paperDistance({x, y}));
        if (squared == 0) {
            continue;
        }
        const double t = std::clamp(-(x * dx + y * dy) / squared, 0., 1.);
        const double distance = paperDistance({x + t * dx, y + t * dy});
        near = hasEdge ? std::min(near, distance) : distance;
        hasEdge = true;
        const double side = x * dy - y * dx;
        nonnegative = nonnegative && side >= 0;
        nonpositive = nonpositive && side <= 0;
    }
    if (hasEdge && points.size() >= 3 && (nonnegative || nonpositive)) {
        near = 0;
    }
    return std::array<int, 2>{score({far + *uncertainty, 0}).points,
                              score({std::max(0., near - *uncertainty), 0}).points};
}

}  // namespace cam05
