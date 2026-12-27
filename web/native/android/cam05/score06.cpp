// Vision Lab single.py --shafts. Keep --rings available for reference replay.
#include "score06.hpp"
#include "input.hpp"
#include "preprocess.hpp"
#include <opencv2/core/ocl.hpp>
#include <opencv2/imgproc.hpp>

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <iomanip>
#include <locale>
#include <optional>
#include <numeric>
#include <sstream>
#include <stdexcept>
#include <vector>
#include <limits>
#include <set>
#include <tuple>

extern "C" int visibility_arcs(const std::uint8_t*, std::size_t, std::size_t,
    const std::int32_t*, const std::int32_t*, std::size_t, const std::int32_t*, double*) noexcept;

namespace score06 {
namespace {
using Matrix = cv::Matx33d;
using Point = cv::Point2d;
using Cancel = const std::atomic_bool&;
constexpr int scale = 2, half = 225 * scale, side = 2 * half + 1;
const Matrix grid(400, 0, half, 0, 400, half, 0, 0, 1);

void check(Cancel cancelled) {
    if (cancelled.load()) throw std::runtime_error("Cancelled");
}

Point project(const Matrix& h, Point p) {
    const auto v = h * cv::Vec3d(p.x, p.y, 1);
    if (!std::isfinite(v[0]) || !std::isfinite(v[1]) || !std::isfinite(v[2]) || std::abs(v[2]) < 1e-10)
        throw std::runtime_error("Invalid projection");
    return {v[0] / v[2], v[1] / v[2]};
}

double distance(Point a, Point b) {
    return std::hypot(a.x - b.x, a.y - b.y);
}

cv::Point cell(Point mm) {
    return {cvRound(mm.x * scale + half), cvRound(mm.y * scale + half)};
}

template<class T>
double percentile(std::vector<T>& samples, double fraction) {
    if (samples.empty()) throw std::runtime_error("Empty sample");
    const double position = fraction * (samples.size() - 1);
    const auto lo = static_cast<std::size_t>(position);
    auto at = samples.begin() + lo;
    std::nth_element(samples.begin(), at, samples.end());
    if (position == lo) return *at;
    const double upper = *std::min_element(at + 1, samples.end());
    return *at + (upper - *at) * (position - lo);
}

cv::Mat power(const cv::Mat& src, double exponent) {
    cv::Mat1b lut(1, 256);
    for (int i = 0; i < 256; ++i)
        lut(0, i) = static_cast<uchar>(std::nearbyint(255 * std::pow(i / 255., exponent)));
    cv::Mat out;
    cv::LUT(src, lut, out);
    return out;
}

cv::Mat1b brightness(const cv::Mat3b& image) {
    cv::Mat1b out(image.size());
    for (int y = 0; y < image.rows; ++y) {
        for (int x = 0; x < image.cols; ++x) {
            const auto v = image(y, x);
            out(y, x) = std::max({v[0], v[1], v[2]});
        }
    }
    return out;
}

struct Sheet {
    cv::Mat1f radius = cv::Mat1f(side, side), light, border, gradient;
    cv::Mat1b valid, value;
    cv::Mat3b image;
    Matrix h, inverse;

    // profile_tone.normalize, paper.surface and stable.sharpness_map share a warp.
    bool prepare(const cv::Mat& src, const Matrix& matrix, Cancel cancelled) {
        h = matrix;
        // Match BLAS accumulation of GRID @ H even with implicit contraction disabled.
        Matrix warp = h;
        for (int i = 0; i < 2; ++i) for (int j = 0; j < 3; ++j)
            warp(i,j) = std::fma(double(half), h(2,j), grid(i,i) * h(i,j));
        // Like numpy.linalg.inv, solve the three identity columns with LU.
        // Cofactor inversion changes strict 10 mm ties in classic suppression.
        cv::Mat output(inverse, false);
        if (!cv::solve(cv::Mat(warp), cv::Mat::eye(3, 3, CV_64F), output, cv::DECOMP_LU)) return false;
        cv::warpPerspective(src, image, warp, {side, side});
        value = brightness(image);
        std::vector<uchar> dark, white;
        for (int y = 0; y < side; ++y) for (int x = 0; x < side; ++x) {
            const float r = radius(y, x) = float(std::hypot(x - half, y - half) / scale);
            if (!value(y, x)) continue;
            if (r > 124 && r < 156) dark.push_back(value(y, x));
            if (r > 164 && r < 196) white.push_back(value(y, x));
        }
        check(cancelled);
        if (std::min(dark.size(), white.size()) >= 100) {
            const double a = percentile(dark, .65), b = percentile(white, .65);
            if (0 < a && a < b) {
                const double gamma = std::clamp(std::log(.5) / std::log(a / b), .75, 4./3);
                // The LUT precedes interpolation in the frozen experiment.
                cv::warpPerspective(power(src, gamma), image, warp, {side, side});
                value = brightness(image);
            }
        }
        cv::warpPerspective(cv::Mat1b(src.size(), uchar(1)), valid, warp, {side, side}, cv::INTER_NEAREST);
        cv::Mat1b band(side, side);
        std::array<std::vector<uchar>, 5> zones;
        for (int y = 0; y < side; ++y) for (int x = 0; x < side; ++x) {
            const int i = band(y, x) = std::min(int(radius(y, x) / 40), 4);
            if (valid(y, x) && radius(y, x) <= 200) zones[i].push_back(value(y, x));
        }
        std::array<float, 5> levels{};
        for (int i = 0; i < 5; ++i) {
            if (zones[i].size() < 100) return false;
            levels[i] = float(percentile(zones[i], .65));
            if (levels[i] < 30) return false;
        }
        cv::Mat1f ref(side, side);
        for (int y = 0; y < side; ++y) for (int x = 0; x < side; ++x)
            ref(y, x) = levels[band(y, x)];
        cv::erode(ref, ref, cv::getStructuringElement(cv::MORPH_ELLIPSE, {13, 13}));
        cv::divide(value, ref, light, 1, CV_32F);
        cv::distanceTransform(valid, border, cv::DIST_L2, 3);
        border /= scale;
        check(cancelled);
        cv::Mat1f v, dx, dy;
        value.convertTo(v, CV_32F);
        v /= 255;
        cv::GaussianBlur(v, v, {5, 5}, .8);
        cv::Sobel(v, dx, CV_32F, 1, 0);
        cv::Sobel(v, dy, CV_32F, 0, 1);
        cv::magnitude(dx, dy, gradient);
        gradient /= 8;
        return true;
    }
};

struct Mark {
    Point pt, mm;
    double quality;
    int areaPixels, clear;
};

std::array<std::int32_t, 4 * 64 * 2> offsets(bool compact = false) {
    std::array<std::int32_t, 4 * 64 * 2> result{};
    int i = 0;
    for (int r : compact ? std::array<int,4>{5,7,10,14} : std::array<int,4>{7,10,14,19}) for (int k = 0; k < 64; ++k) {
        const double angle = k * (2 * CV_PI / 64);
        result[i++] = cvRound(scale * r * std::cos(angle));
        result[i++] = cvRound(scale * r * std::sin(angle));
    }
    return result;
}

// paper.measure. Batch the original visibility.cpp call to bound temporary
// storage. Row-major order and stable ties affect subsequent suppression.
std::vector<Mark> measure(const Sheet& s, float threshold, Cancel cancelled) {
    cv::Mat1b mask;
    cv::compare(s.light, threshold, mask, cv::CMP_LT);
    cv::bitwise_and(mask, s.valid, mask);
    cv::morphologyEx(mask, mask, cv::MORPH_OPEN, cv::getStructuringElement(cv::MORPH_ELLIPSE, {5, 5}));
    cv::Mat1f depth;
    cv::distanceTransform(mask, depth, cv::DIST_L2, 5);
    depth /= scale;
    cv::Mat labels, stats, centroids;
    cv::connectedComponentsWithStats(mask, labels, stats, centroids, 8);
    const auto delta = offsets();
    constexpr int batch = 2048;
    std::vector<std::int32_t> xs(batch), ys(batch);
    std::vector<double> arcs(4 * batch);
    int n = 0;
    struct Sample { double quality; int x, y, clear; };
    std::vector<Sample> samples;
    auto flush = [&] {
        check(cancelled);
        if (visibility_arcs(mask.data, side, side, xs.data(), ys.data(), n, delta.data(), arcs.data()))
            throw std::runtime_error("Invalid visibility samples");
        for (int i = 0; i < n; ++i) {
            double sum = 0;
            int clear = 0;
            for (int j = 0; j < 4; ++j) {
                const double arc = arcs[j * n + i];
                sum += arc;
                clear += arc > .5;
            }
            const double quality = sum / 4 - .045f * std::abs(depth(ys[i], xs[i]) - 3.25f);
            if (quality >= .45) samples.push_back({quality, xs[i], ys[i], clear});
        }
        n = 0;
    };
    for (int y = 0; y < side; ++y) for (int x = 0; x < side; ++x) {
        if (depth(y, x) < 1.75 || depth(y, x) > 7 || s.radius(y, x) >= 203 || s.border(y, x) <= 20) continue;
        xs[n] = x;
        ys[n] = y;
        if (++n == batch) flush();
    }
    if (n) flush();
    std::stable_sort(samples.begin(), samples.end(), [](const Sample& a, const Sample& b) {
        return a.quality > b.quality;
    });
    std::vector<Mark> marks;
    for (const auto& a : samples) {
        check(cancelled);
        const Point mm((a.x - half) / double(scale), (a.y - half) / double(scale));
        if (std::any_of(marks.begin(), marks.end(), [&](const Mark& m) { return distance(m.mm, mm) < 10; })) continue;
        const Point pt = project(s.inverse, {double(a.x), double(a.y)});
        const int area = stats.at<int>(labels.at<int>(a.y, a.x), cv::CC_STAT_AREA);
        marks.push_back({pt, project(s.h, pt) * 200., a.quality, area, a.clear});
    }
    return marks;
}

template<class T>
double patchPercentile(const cv::Mat_<T>& map, cv::Point center, int r, double fraction) {
    const auto roi = map(cv::Rect(center.x - r, center.y - r, 2 * r + 1, 2 * r + 1));
    std::vector<T> samples(roi.begin(), roi.end());
    return percentile(samples, fraction);
}

cv::Vec3d localColour(const cv::Mat3b& image, cv::Point center) {
    cv::Vec3d result;
    for (int c = 0; c < 3; ++c) {
        std::vector<uchar> samples;
        for (int y = -3; y <= 3; ++y) for (int x = -3; x <= 3; ++x)
            samples.push_back(image(center.y + y, center.x + x)[c]);
        result[c] = percentile(samples, .5);
    }
    return result;
}

double focus(const cv::Mat1b& value, cv::Point center) {
    cv::Mat1f patch, edge;
    value(cv::Rect(center.x - 10, center.y - 10, 21, 21)).convertTo(patch, CV_32F);
    cv::GaussianBlur(patch, patch, {3, 3}, .65);
    cv::Laplacian(patch, edge, CV_32F);
    cv::Scalar mean, sigma;
    cv::meanStdDev(edge(cv::Rect(2, 2, 17, 17)), mean, sigma);
    return sigma[0];
}

struct Result {
    std::vector<Point> proposals, pending;
};

// stable.assess followed by profile_tone.verify_centres. Keep the ordered
// stable list distinct from the subset passing focus and centre verification.
Result assess(const Sheet& s, Cancel cancelled) {
    std::array<std::vector<Mark>, 3> layers;
    int index = 0;
    for (float level : {.60f, .50f, .70f}) {
        check(cancelled);
        layers[index++] = measure(s, level, cancelled);
    }
    std::vector<Point> stable, review, acceptedPixels;
    Result result;
    for (const Mark& mark : layers[0]) {
        check(cancelled);
        if (mark.areaPixels < 120 * scale * scale || mark.quality < .55) continue;
        const auto center = cell(mark.mm);
        const bool sharp = patchPercentile(s.gradient, center, 10, .95) >= .125;
        std::vector<double> xs, ys;
        for (const auto& layer : layers) for (const Mark& m : layer) {
            if (m.areaPixels >= 120 * scale * scale && m.quality >= .60 && distance(mark.mm, m.mm) < 5) {
                xs.push_back(m.pt.x);
                ys.push_back(m.pt.y);
            }
        }
        const bool repeats = xs.size() >= 2;
        const bool ok = mark.clear >= 3 && mark.quality >= .60;
        const Point pt = repeats ? Point(percentile(xs, .5), percentile(ys, .5)) : mark.pt;
        const Point mm = project(s.h, pt) * 200.;
        if (repeats && sharp && ok) stable.push_back(mm);
        if (repeats || (sharp && ok)) review.push_back(pt);
        if (!sharp || !repeats || mark.quality < .60) continue;
        bool separated = false;
        if (mark.clear == 2 && xs.size() == layers.size()) {
            const auto local = localColour(s.image, center);
            for (Point other : stable) {
                const double d = distance(mm, other);
                if (d <= 0 || d > 14) continue;
                const auto diff = local - localColour(s.image, cell(other));
                separated = std::sqrt(diff.dot(diff) / 3) >= 32;
                if (!separated) break;
            }
        }
        if ((ok || separated) && focus(s.value, center) >= 10 &&
                patchPercentile(s.light, cell(mm), 3, .5) < .50) {
            acceptedPixels.push_back(pt);
            result.proposals.push_back(mm);
        }
    }
    for (Point p : review)
        if (std::find(acceptedPixels.begin(), acceptedPixels.end(), p) == acceptedPixels.end())
            result.pending.push_back(project(s.h, p) * 200.);
    return result;
}

std::optional<Matrix> registration(const cv::Mat& src, Cancel cancelled) {
    const auto w = static_cast<uint32_t>(src.cols), h = static_cast<uint32_t>(src.rows);
    const auto stride = static_cast<uint32_t>(src.step[0]);
    const auto bytes = cam05::requiredBytes(w, h, stride);
    if (!bytes) throw std::runtime_error("Invalid BGR frame");
    const cam05_bgr_frame frame{src.data, static_cast<size_t>(bytes), w, h, stride};
    const cam05::Size size{src.cols, src.rows};
    const cam05::Cancellation cancel;
    const auto input = cam05::prepareRegistration(frame, cancel);
    check(cancelled);
    const auto result = cam05::registerTarget(input, size, cancel);
    if (!result.target) return std::nullopt;
    const auto& h0 = result.target->originalToPaper;
    if (h0.size() != 9 || !std::isfinite(result.target->uncertainty) ||
        !std::all_of(h0.begin(), h0.end(), [](double v) { return std::isfinite(v); }))
        throw std::runtime_error("Invalid registration");
    Matrix matrix;
    std::copy(h0.begin(), h0.end(), matrix.val);
    return matrix;
}
#include "score06_registration.inc"
#include "score06_print.inc"
#include "score06_shafts.inc"
} // namespace

std::string analyze(const std::uint8_t* bgr, int width, int height, int stride,
                    std::int64_t request, Cancel cancelled, Mode mode, Face face) {
    const bool standalone = mode == Mode::Shafts;
    using Clock = std::chrono::steady_clock;
    const auto start = Clock::now();
    cv::ocl::setUseOpenCL(false);
    cv::setNumThreads(1);
    const cv::Mat original(height, width, CV_8UC3, const_cast<std::uint8_t*>(bgr), stride);
    check(cancelled);
    auto balanced = balancePaper(original);
    const bool reduced = standalone && face.outer < 200;
    std::vector<Matrix> strip;
    auto h = reduced ? registerRings(balanced, true, cancelled, true, face.outer, face.vertical ? &strip : nullptr)
                     : registerRings(balanced, false, cancelled);
    Answer result;
    int attempts = 0;
    bool compact = true;
    std::string path = !reduced ? "rings" : face.vertical ? "triple" : face.outer == 120 ? "six" : "spot";
    if (!reduced && !h) {
        path = "outer_rings";
        h = registerRings(balanced, true, cancelled, standalone);
    }
    // A brighter retry is only evidence for shaft detection. Never replace
    // the normal print calibration unless we also found a usable contact.
    auto shaftFrame = h;
    if (!reduced && !shaftFrame) {
        auto retry = registerRings(power(balanced, .75), true, cancelled, standalone);
        if (retry && matchesRings(balanced, *retry)) shaftFrame = retry;
    }
    if (standalone) {
        h = shaftFrame;
        // Retry only the selected layout. A different sheet needs confirmation
        // in training settings, even when its rings can be fitted visually.
        if (!h && !reduced) h = registerRings(balanced,true,cancelled,false,200,nullptr,true);
        if (h && !reduced) h = refineProjection(balanced, *h, cancelled);
        if (!strip.empty()) {
            for (int i = 0; i < 3; ++i) {
                for (auto hit : shafts::detect(balanced, strip[i], cancelled, true, face)) {
                    hit.spot = i;
                    result.proposals.push_back(hit);
                }
            }
        } else if (h) {
            result.proposals = shafts::detect(balanced, *h, cancelled, true, face);
            // A clipped, empty neighbour can have more intact yellow than
            // the sheet under the reticle. Never replace measured contacts.
            if (!reduced && result.proposals.empty() && !ringVisible(balanced, *h, .2) &&
                cv::norm(project(*h, {width * .5, height * .5})) > 1) {
                auto candidate = registerRings(balanced, true, cancelled, false, 200, nullptr, false, true);
                if (candidate) {
                    candidate = refineProjection(balanced, *candidate, cancelled);
                    auto hits = shafts::detect(balanced, *candidate, cancelled, true, face);
                    if (!hits.empty()) {
                        h = candidate;
                        path = "outer_rings";
                        result.proposals = std::move(hits);
                    }
                }
            }
        } else path = "classic"; // existing bridge value for no registration
    } else if (shaftFrame) {
        result.proposals = shafts::detect(balanced, *shaftFrame, cancelled, false);
        if (!result.proposals.empty()) {
            h = shaftFrame;
            result.damage = true;
        }
    }
    if (!standalone && !result.damage && path == "outer_rings") {
        const auto outer = h;
        h.reset();
        cv::Mat adjusted;
        for (double gamma : {1., 4./3, .75}) {
            check(cancelled);
            ++attempts;
            adjusted = gamma == 1 ? original : power(original, gamma);
            h = registration(adjusted, cancelled);
            if (h) break;
        }
        if (!h || (outer && enoughDetail(*outer))) {
            compact = h.has_value();
            h = outer;
            path = h ? "outer_rings" : "classic";
        } else {
            path = "classic";
            Sheet sheet;
            Result classic;
            if (sheet.prepare(adjusted, *h, cancelled)) classic = assess(sheet, cancelled);
            const bool overflow = classic.proposals.size() > 6;
            if (overflow && outer) {
                h = outer;
                path = "outer_rings";
            } else if (overflow && matchesRings(balanced, *h)) {
                path = "verified_rings";
            } else {
                for (Point p : classic.proposals)
                    (overflow ? result.pending : result.proposals).push_back({p});
                for (Point p : classic.pending) result.pending.push_back({p});
            }
        }
    }
    if (!standalone && h && path != "classic" && !result.damage)
        result = Print(cancelled).evaluate(balanced, *h, path != "rings", compact, enoughDetail(*h));
    check(cancelled);
    const double ms = std::chrono::duration<double, std::milli>(Clock::now() - start).count();
    // Only paper geometry crosses the bridge. The app grades with the user's diameter.
    std::ostringstream out;
    out.imbue(std::locale::classic());
    out << std::setprecision(17) << R"({"engine":"score06-paper/1","manualReview":true,"requestId":")"
        << request << R"(","width":)" << width << R"(,"height":)" << height
        << R"(,"attempts":)" << attempts << R"(,"ms":)" << ms << R"(,"status":")"
        << (!h ? "registration_failed" : result.proposals.empty() ? "check_manually" : "ok")
        << R"(","H":)";
    if (!h) out << "null";
    else {
        out << '[';
        for (int i = 0; i < 9; ++i) out << (i ? "," : "") << h->val[i];
        out << ']';
    }
    if (!strip.empty()) {
        out << R"(,"spotMatrices":[)";
        for (size_t i = 0; i < strip.size(); ++i) {
            out << (i ? ",[" : "[");
            for (int j = 0; j < 9; ++j) out << (j ? "," : "") << strip[i].val[j];
            out << ']';
        }
        out << ']';
    }
    out << R"(,"registration":")" << path << R"(","balanced":)"
        << (path != "classic" && balanced.data != original.data ? "true" : "false")
        << R"(,"damageAdjusted":)" << (result.damage ? "true" : "false");
    auto points = [&](const char* name, const char* details, const Hits& hits) {
        out << ",\"" << name << "\":[";
        for (size_t i = 0; i < hits.size(); ++i)
            out << (i ? "," : "") << '[' << hits[i].mm.x << ',' << hits[i].mm.y << ']';
        out << "],\"" << details << "\":[";
        for (size_t i = 0; i < hits.size(); ++i) {
            const auto& hit = hits[i];
            // Keep the native diagnostics in the same profile as the draft.
            auto pointsAt = [&](double offset) {
                const double edge = cv::norm(hit.mm) - hit.ringOffset + offset - face.margin;
                if (face.inner && edge <= 10 + 2e-7) return 10;
                for (int r = face.inner ? 40 : 20; r <= face.outer; r += 20)
                    if (edge <= r + 2e-7) return 11 - r / 20;
                return 0;
            };
            Range range{pointsAt(hit.tolerance), pointsAt(-hit.tolerance)};
            out << (i ? "," : "") << R"({"uncertaintyMm":)" << hit.tolerance
                << R"(,"ringOffsetMm":)" << hit.ringOffset
                << R"(,"positionUncertain":)" << (hit.uncertain ? "true" : "false")
                << R"(,"nearby":)" << (hit.nearby ? "true" : "false");
            if (hit.spot >= 0) out << R"(,"spot":)" << hit.spot;
            out << R"(,"score":)" << pointsAt(0) << R"(,"range":[)" << range[0] << ',' << range[1] << "]}";
        }
        out << ']';
    };
    points("proposals", "details", result.proposals);
    points("pending", "pendingDetails", result.pending);
    out << '}';
    return out.str();
}
} // namespace score06
