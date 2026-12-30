// Additional side evidence for the shaft-only path. Raster distances are
// pixels, unit is pixels per nominal millimetre on the registered face.
using Segment = std::array<Point, 2>;
using Segments = std::vector<Segment>;
using Values = std::vector<double>;
using Colour = cv::Vec3d;
using Image = cv::Mat3b;

bool inside(const Image &im, Point p) { return p.x >= 0 && p.y >= 0 && p.x < im.cols && p.y < im.rows; }
double median(Values v) { return percentile(v, .5); }
double mid(const Values &v, int a, int b) { return median(Values(v.begin() + a, v.begin() + b)); }
double low(const Values &v, int a, int b) { return *std::min_element(v.begin() + a, v.begin() + b); }
double high(const Values &v, int a, int b) { return *std::max_element(v.begin() + a, v.begin() + b); }
double mean(const Values &v, int a, int b) {
    return std::accumulate(v.begin() + a, v.begin() + b, 0.) / (b - a);
}
double difference(Colour a, Colour b) { return cv::norm(a - b, cv::NORM_INF); }

template <class Position>
Image sample(const Image &im, int rows, int cols, Position position, int border = cv::BORDER_REPLICATE) {
    Strip map(rows, cols);
    for (int i = 0; i < rows; ++i)
        for (int j = 0; j < cols; ++j) map(i, j) = cv::Point2f(position(i, j));
    Image pixels;
    cv::remap(im, pixels, map, {}, cv::INTER_LINEAR, border);
    return pixels;
}

Values axial(const Image &im, Point tip, Point step, int first, int last, int border = cv::BORDER_REPLICATE) {
    auto p = sample(im, last - first, 1, [&](int i, int) { return tip + (i + first) * step; }, border);
    Values out;
    for (int i = 0; i < p.rows; ++i) out.push_back(maxChannel(p(i, 0)));
    return out;
}

std::optional<double> lineOffset(const Image &p, int i, int radius) {
    auto light = [&](int j) {
        double value = maxChannel(p(i, j));
        return radius == 140 ? 255 - value : value;
    };
    double best = -256, flank = 0, offset = 0;
    for (int j = 4; j <= 44; ++j) {
        double background = std::min(light(j - 4), light(j + 4));
        double contrast = background - light(j);
        if (contrast > best) {
            best = contrast;
            flank = background;
            offset = .25 * j - 6;
        }
    }
    if (best > 28 && flank > 100) return offset;
    return {};
}

#include "score06_contact.inc"

// Gradient-directed Hough transform. Each edge votes within 13 degrees of
// the normal from its strongest channel. Split disjoint collinear runs.
Segments sides(const Image &image, double unit, bool faint, Cancel cancelled) {
    Image blurred;
    cv::GaussianBlur(image, blurred, {5, 5}, 1);
    Mask edge;
    cv::Canny(blurred, edge, faint ? 15 : 40, faint ? 33 : 85);
    std::vector<Pixel> points;
    cv::findNonZero(edge, points);
    if (points.empty()) return {};
    cv::Mat3f dx, dy;
    cv::Sobel(blurred, dx, CV_32F, 1, 0);
    cv::Sobel(blurred, dy, CV_32F, 0, 1);
    Gray gx(int(points.size()), 1), gy(int(points.size()), 1), angle;
    for (int i = 0; i < gx.rows; ++i) {
        auto x = dx(points[i]), y = dy(points[i]);
        float best = -1;
        for (int j = 0; j < 3; ++j) {
            float m = x[j] * x[j] + y[j] * y[j];
            if (m > best) {
                best = m;
                gx(i) = x[j];
                gy(i) = y[j];
            }
        }
    }
    cv::phase(gx, gy, angle, true);
    constexpr int bins = 360;
    std::array<std::vector<Pixel>, bins> groups;
    for (int i = 0; i < gx.rows; ++i) groups[cvRound(angle(i) * 2) % bins].push_back(points[i]);
    int offset = int(std::hypot(image.rows, image.cols)) + 1;
    Gray votes(bins, offset * 2 + 1, 0.f), peaks;
    std::array<cv::Point2f, bins> normals;
    auto visit = [&](int i, auto fn) {
        auto n = normals[i];
        for (int a = i - 26; a <= i + 26; ++a)
            for (auto p : groups[(a + bins) % bins]) fn(p, n.x * p.x + n.y * p.y);
    };
    for (int i = 0; i < bins; ++i) {
        if (i % 32 == 0) check(cancelled);
        normals[i] = cv::Point2f(float(std::cos(i * CV_PI / bins)), float(std::sin(i * CV_PI / bins)));
        visit(i, [&](Pixel, float d) { ++votes(i, offset + cvRound(d)); });
    }
    cv::dilate(votes, peaks, Mask::ones(3, 5));
    std::vector<Pixel> maxima;
    for (int i = 0; i < bins; ++i)
        for (int j = 0; j < votes.cols; ++j)
            if (votes(i, j) > std::max(22., 16 * unit) && votes(i, j) == peaks(i, j))
                maxima.emplace_back(j, i);
    std::stable_sort(maxima.begin(), maxima.end(), [&](Pixel a, Pixel b) { return votes(a) > votes(b); });
    Segments result;
    for (int k = 0; k < std::min(int(maxima.size()), faint ? 440 : 200); ++k) {
        check(cancelled);
        auto m = maxima[k];
        Point n = normals[m.y], u = -normal(n);
        Points group;
        visit(m.y, [&](Pixel p, float d) {
            if (std::abs(d - (m.x - offset)) < 1.55f) group.emplace_back(u.dot(p), n.dot(p));
        });
        std::sort(group.begin(), group.end(), [](Point a, Point b) { return a.x < b.x; });
        for (size_t i = 0, j; i < group.size(); i = j) {
            j = i + 1;
            while (j < group.size() && group[j].x - group[j - 1].x <= (faint ? 6 : 14) * unit) ++j;
            double lo = group[i].x, hi = group[j - 1].x;
            if (j - i < std::max(25., (faint ? 14 : 20) * unit) || hi - lo < (faint ? 17 : 24) * unit ||
                j - i < .46 * (hi - lo))
                continue;
            auto f = fit(Points(group.begin() + i, group.begin() + j));
            result.push_back({lo * u + f.at(lo) * n, hi * u + f.at(hi) * n});
            if (result.size() == 640) return result;
        }
    }
    return result;
}

using Ranked = std::vector<std::pair<double, Trace>>;
void rankTraces(Ranked &a) {
    std::stable_sort(a.begin(), a.end(), [](const auto &x, const auto &y) { return x.first > y.first; });
}

Traces tapers(const Segments &lines, double unit, bool faint, Cancel cancelled) {
    Ranked sorted;
    Points axes;
    Values lengths;
    for (auto &s : lines) {
        lengths.push_back(cv::norm(s[1]-s[0]));
        axes.push_back((s[1]-s[0])/lengths.back());
    }
    for (size_t i = 0; i < lines.size(); ++i) {
        check(cancelled);
        Point p = lines[i][0], u = axes[i], v = -normal(u);
        double length = lengths[i];
        for (size_t j = i + 1; j < lines.size(); ++j) {
            if (std::abs(u.dot(axes[j])) <= (faint ? .975 : .992)) continue;
            Point a = lines[j][0] - p, b = lines[j][1] - p;
            double x = a.dot(u), y = b.dot(u), lo = std::min({0., x, y}), hi = std::max({length, x, y});
            double common = length + lengths[j] - (hi - lo);
            if (common < (faint ? 24 : 40) * unit || hi - lo <= (faint ? 28 : 42) * unit) continue;
            double slope = (b.dot(v) - a.dot(v)) / (y - x), intercept = a.dot(v) - x * slope;
            double r = (intercept + lo * slope) / 2, s = (intercept + hi * slope) / 2;
            if (r * s <= 0) continue;
            double width = std::min(std::abs(r), std::abs(s)), base = std::max(std::abs(r), std::abs(s));
            if (width < 2.1 * unit || width > (faint ? 5.2 : 4.6) * unit || base > (faint ? 14 : 12) * unit ||
                base - width <= (faint ? 0. : .45) * unit)
                continue;
            Point start = p + lo * u + r * v, end = p + hi * u + s * v;
            if (std::abs(r) < std::abs(s)) std::swap(start, end);
            sorted.push_back(
                // Identical overlaps must retain Hough order across CPUs.
                {std::nearbyint(common*1e8),
                 {start, (end - start) / distance(end, start), end, width, base, cvRound(common / unit)}});
        }
    }
    rankTraces(sorted);
    Traces out;
    for (const auto &entry : sorted) {
        out.push_back(entry.second);
        if (out.size() == (faint ? 4000 : 512)) break;
    }
    return out;
}

bool sameLine(const Trace &a, const Trace &b) {
    double dot = a.axis.dot(b.axis), cosine = std::abs(dot);
    if (cosine < .99) return false;
    double r = std::max(a.width, b.width);
    Point n = -normal(b.axis), delta = a.tip - b.tip;
    if (dot > .998 && std::abs(delta.dot(n)) < 1.6 * r && std::abs(delta.dot(normal(a.axis))) < 1.6 * r)
        return true;
    double x = (b.origin - a.origin).dot(a.axis), y = (b.tip - a.origin).dot(a.axis);
    double lo = std::max(0., std::min(x, y)), hi = std::min(std::max(x, y), distance(a.origin, a.tip));
    if (hi < lo - 5 * std::max(a.base, b.base)) return false;
    Point p = a.origin - b.origin;
    double l = (p + lo * a.axis).dot(n), h = (p + hi * a.axis).dot(n);
    if (cosine > .997 && std::abs(l + h) < 2.4 * r) return true;
    return hi >= lo && std::abs(l) + std::abs(h) < 1.6 * (a.width + b.width) &&
           std::max(std::abs(l), std::abs(h)) < 1.25 * (a.width + b.width);
}

std::optional<Trace> behind(const Image &im, double unit, const Segments &lines, const Trace &t) {
    if (t.support < 60) return {};
    Point u = t.axis, v = -normal(u);
    double r = t.width, len = distance(t.origin, t.tip), slope = (t.base - r) / len;
    for (const auto &line : lines) {
        Point a = line[0], b = line[1];
        double lo = (a - t.tip).dot(u), hi = (b - t.tip).dot(u);
        if (lo > hi) {
            std::swap(lo, hi);
            std::swap(a, b);
        }
        double x = (a - t.tip).dot(v), y = (b - t.tip).dot(v);
        double start = std::abs(x) - (r - slope * lo), stop = std::abs(y) - (r - slope * hi);
        if (hi - lo <= 55 * unit || lo <= -len - 3 * r || std::abs(hi) >= 5 * r || start <= -.5 * r ||
            start >= r || stop <= 1.4 * r || stop >= 2.6 * r || stop - start <= .5 * r || x * y <= 0)
            continue;
        Point n = y > 0 ? v : -v;
        auto strip = sample(
            im, 40, 4,
            [&](int i, int j) {
                Point edge = a + (.35 + .55 * i / 39) * (b - a);
                double z = (edge - t.tip).dot(u);
                Point seam = t.tip + z * u + (r - slope * z) * n;
                return j == 0   ? edge + .5 * r * n
                       : j == 1 ? (edge + seam) * .5
                       : j == 2 ? seam + .35 * r * n
                                : seam - .23 * r * n;
            },
            cv::BORDER_CONSTANT);
        int valid = 0;
        for (int i = 0; i < 40; ++i) {
            double mid = maxChannel(strip(i, 1));
            valid += maxChannel(strip(i, 0)) - mid > 45 && mid < 40 &&
                     maxChannel(strip(i, 3)) - maxChannel(strip(i, 2)) > 12;
        }
        if (valid < 28) continue;
        double base = r + (hi - lo) * slope;
        Point tip = b - n * r, origin = a - n * base, axis = (tip - origin) / distance(tip, origin);
        auto val = axial(im, tip, .25 * r * axis, -12, 24);
        int k = 0;
        while (k < 36 && val[k] <= 55) ++k;
        if (k < 9 || k > 24 || mid(val, k + 3, k + 10) < 120 || mid(val, k - 8, k - 2) > 30) continue;
        Point mark = tip + (.25 * k - 4) * r * axis;
        if (inside(im, mark) && (mark - t.tip).dot(n) >= 1.3 * r)
            return Trace{origin, axis, mark, r, base, cvRound((hi - lo) / unit), true};
    }
    return {};
}

// The two boundaries can stay visible even as paint, reflection or ink
// changes the colour in the middle. Score the loss of edge evidence in mm.
void contactEvidence(const Image &im, double unit, const Trace &t, Ranked &found, bool inferred = false,
                     const Segments *shadow = nullptr) {
    Point u = t.axis, v = -normal(u);
    double length = distance(t.origin, t.tip);
    int zero = cvRound(length / unit), n = zero + 121;
    auto radius = [&](int i) { return t.width + (t.width - t.base) * (i - zero) * unit / length; };
    auto centre = [&](int i) { return t.tip + (i - zero) * unit * u; };
    auto samples = sample(im, n, 13, [&](int i, int j) {
        constexpr double cross[] = {-1.6, -1.35, -1.15, -.75, -.53, -.35, 0, .35, .53, .75, 1.15, 1.35, 1.6};
        return centre(i) + radius(i) * cross[j] * v;
    });
    Values body(n), bright(n), edge(n), both(n), darker(n), shaded(n), lit(n);
    for (int i = 0; i < n; ++i) {
        auto at = [&](int j) {
            Colour p = samples(i, j);
            if (shadow)
                for (int c = 0; c < 3; ++c) p[c] = std::min(255., 3.5 * p[c]);
            return p;
        };
        auto contrast = [&](int sign) {
            double narrow = difference(at(6 + sign * 4), at(6 + sign * 3));
            double wide = difference(at(6 + sign * 5), at(6 + sign * 2));
            return std::clamp((.7 * narrow + .3 * wide - 8) / 42, 0., 1.);
        };
        double a = contrast(-1), b = contrast(1);
        both[i] = std::min(a, b);
        if (radius(i) >= 1.6 * unit) edge[i] = .75 * both[i] + .25 * std::max(a, b);
        double value = maxChannel(at(5) + at(6) + at(7)) / 3;
        body[i] = value;
        bright[i] = value > 155;
        shaded[i] = value < 135;
        double l = maxChannel(at(0)), r = maxChannel(at(12));
        darker[i] = std::min(l, r) - value > 32;
        lit[i] = std::max(l, r) - value > 45;
    }
    int start = n, last = -1;
    double sum = std::accumulate(edge.begin(), edge.begin() + 5, 0.);
    for (int i = 0; i < n; ++i) {
        if (i + 5 < n) sum += edge[i + 5];
        if (i >= 7) sum -= edge[i - 7];
        if (sum > 12 * .66) {
            start = std::min(start, i);
            last = i;
        }
    }
    if (last - start < 33) return;
    double change = -1e9;
    int end = 0;
    for (int i = std::max(start + 20, n - 195); i < n - 34; ++i) {
        double loss = .6 * mean(edge, i - 15, i - 2) + .4 * mean(edge, i - 20, i - 6) -
                      .6 * mean(edge, i + 3, i + 14) - .4 * mean(edge, i + 14, i + 32);
        double jump = std::clamp((mean(body, i + 3, i + 8) - mean(body, i - 2, i + 1)) / 90, -1., 1.);
        double shade = std::clamp((145 - mean(body, i - 12, i - 1)) / 80, -1., 1.);
        double score =
            loss + .65 * jump + .2 * shade - .005 * std::abs(i - zero) - .5 * mean(bright, i - 20, i - 2);
        if (score > change) {
            change = score;
            end = i;
        }
    }
    if (change < .5) return;
    bool broken = false;
    for (int i = std::max(start + 15, end - 30); i < end - 5; ++i)
        if (body[i] > 160 && high(body, i - 15, i) < 65 && mean(edge, i - 15, i) > .7 &&
            mean(edge, i, i + 4) < .5 && low(body, i + 1, i + 5) < 80 && high(body, i + 3, i + 12) > 160) {
            end = i - 1;
            broken = true;
            break;
        }
    for (int i = end - 6; i >= std::max(start + 20, end - 18); --i)
        if (body[i] < 6 && body[i + 4] > 22 && body[i + 4] < 75) {
            if (high(body, i + 3, end) < 80 && body[end + 5] > 115) end = i + 2;
            break;
        }
    int span = end - start;
    double r = radius(end);
    if (span < 45 || r < 1.6 * unit || r > 5 * unit) return;
    double coverage = mean(edge, start, end), dark = mean(darker, start, end),
           shade = mean(shaded, start, end);
    if (coverage < .56 || (shade < .4 && !shadow)) return;
    bool asymmetric = shadow && span >= 70 && mean(both, start, end) > .72 && mean(lit, start, end) > .6 &&
                      mid(body, start, end) < 185 && change > .9;
    if (shadow && (std::abs(end - zero) > 25 || coverage < .73 || (shade < .6 && !asymmetric) || change < .8))
        return;
    if (inferred && (std::abs(end - zero) > 16 || span < 48 || coverage < .76 ||
                     mean(both, start, end) < .68 || dark < .48 || shade < .63 || change < .93))
        return;
    Point tip = centre(end) - .75 * r * u;
    if (!inside(im, tip)) return;
    Trace result{t.origin,         u, tip, r, t.base, t.support, inferred || shadow || broken || change < 1.,
                 shadow != nullptr};
    if (dark < .21 && !asymmetric && (!shadow || !behind(im, unit, *shadow, result))) return;
    found.emplace_back(change + .8 * coverage + .4 * dark + .002 * std::min(span, 180) - (inferred ? .4 : 0.),
                       result);
}

Traces edgeTraces(const Image &im, const Matrix &h, double unit, const Segments &lines, Cancel cancelled, Traces *partial) {
    Ranked found;
    Traces seen, chosen;
    for (auto &t : tapers(lines, unit, false, cancelled)) {
        check(cancelled);
        if (cv::norm(project(h, t.tip)) * 200 > 245) continue;
        if (std::any_of(seen.begin(), seen.end(), [&](const Trace &q) {
                return sharedAxis(t, q) && (t.axis.dot(q.axis) < 0 || distance(t.tip, q.tip) < 30 * unit);
            }))
            continue;
        if (std::any_of(found.begin(), found.end(), [&](const auto &q) { return sharedAxis(t, q.second); }))
            continue;
        seen.push_back(t);
        size_t count = found.size();
        contactEvidence(im, unit, t, found);
        if (found.size() == count && t.support >= 60) contactEvidence(im, unit, t, found, false, &lines);
    }
    // With only one long straight edge, verify the inferred other side on
    // eleven cross sections before attempting the stricter contact test.
    double width = 2.8 * unit;
    for (auto &line : lines) {
        check(cancelled);
        double len = distance(line[0], line[1]);
        if (len < 55 * unit) continue;
        for (int i : {0, 1}) {
            Point a = line[i], b = line[1 - i];
            if (cv::norm(project(h, b)) * 200 > 199) continue;
            Point axis = (b - a) / len;
            for (int sign : {-1, 1})
                for (double slope : {.008, .04}) {
                    Point normalSide = -normal(axis) * sign;
                    double base = width + slope * len;
                    Point x = a + normalSide * base, y = b + normalSide * width;
                    double size = distance(x, y);
                    Point u = (y - x) / size;
                    Trace t{x, u, y, width, base, 0, true};
                    if (std::any_of(found.begin(), found.end(), [&](const auto &q) {
                            return distance(t.tip, q.second.tip) < 25 * unit && sameLine(t, q.second);
                        }))
                        continue;
                    auto p = sample(im, 11, 3, [&](int row, int col) {
                        double s = unit * (10 + 4 * row);
                        return y - s * u - (col - 1) * 1.6 * (width + (base - width) * s / size) * normal(u);
                    });
                    int valid = 0;
                    for (int j = 0; j < 11; ++j)
                        valid +=
                            std::min(maxChannel(p(j, 0)), maxChannel(p(j, 2))) - maxChannel(p(j, 1)) > 20;
                    if (valid >= 4) {
                        auto count = found.size();
                        contactEvidence(im, unit, t, found, true);
                        if (partial && count == found.size()) partial->push_back(t);
                    }
                }
        }
    }
    rankTraces(found);
    for (const auto &match : found) {
        const auto &t = match.second;
        if (cv::norm(project(h, t.tip)) * 200 > 207) continue;
        if (std::none_of(chosen.begin(), chosen.end(), [&](const Trace &q) { return sameLine(t, q); }))
            chosen.push_back(t);
    }
    return chosen;
}

bool backstopMiss(const Image &im, double unit, const Trace &t) {
    double length = distance(t.origin, t.tip);
    if (t.support < 75 || length < 85 * unit || t.support * unit < .7 * length ||
        t.width <= 2.5 * unit || t.width >= 4.7 * unit || t.base < 1.25 * t.width ||
        std::min({t.origin.x, t.origin.y, im.cols - t.origin.x, im.rows - t.origin.y}) > 6 * unit)
        return false;
    // Both textured flanks must surround a smooth core. The butt texture
    // resumes beyond the tip, followed by the white paper margin.
    Point n = across(t.axis);
    auto light = scan(im, 98, 5, [&](int i, int j) {
        constexpr double offsets[] = {-1.5, -.6, 0, .6, 1.5};
        double d = (i - 80) * unit, r = t.width + d * (t.width - t.base) / length;
        return t.tip + d * t.axis + r * offsets[j] * n;
    }, 98);
    if (light.empty()) return false;
    int stable = 0;
    Values before, after;
    for (int i = 0; i < 98; ++i)
        for (int j = 1; j <= 3; ++j) {
            if (i < 70 && light(i, j) > 90) return false;
            if (i > 0 && i < 70) stable += std::abs(light(i, j) - light(i - 1, j)) < 10;
            if (i >= 63 && i < 78) before.push_back(light(i, j));
            if (i >= 88) after.push_back(light(i, j));
        }
    if (stable < .96 * 69 * 3 || median(after) - median(before) < 15) return false;
    for (int j : {0, 4}) {
        int contrast = 0;
        for (int i = 0; i < 70; ++i) contrast += light(i, j) - light(i, 2) > 10;
        if (contrast < 35 || deviation(column(light, j), 0, 70) < 15) return false;
    }
    auto paper = sample(im, 17, 3, [&](int i, int j) {
        return t.tip + unit * ((20 + i * 4) * t.axis + (j - 1) * 6 * n);
    }, cv::BORDER_CONSTANT);
    int white = 0;
    for (int i = 0; i < 17; ++i) {
        bool clear = true;
        for (int j = 0; j < 3; ++j)
            for (int k = 0; k < 3; ++k) clear &= paper(i, j)[k] > 130;
        white += clear;
    }
    return white >= 6;
}

Traces faintContacts(const Image &im, const Matrix &h, double unit, const Segments &lines,
                     Cancel cancelled, bool full) {
    auto pairs = tapers(lines, unit, true, cancelled);
    Traces out;
    if (full) {
        int tested = 0;
        for (auto &t : pairs) {
            if (t.support < 75 || tested >= 64) break;
            double r = cv::norm(project(h, t.tip));
            if (r <= 1.1 || r > 1.3) continue;
            check(cancelled);
            ++tested;
            if (backstopMiss(im, unit, t)) {
                t.uncertain = t.backstop = true;
                out.push_back(t);
            }
        }
    }
    struct Response { double score, length; Trace trace; };
    std::vector<Response> found;
    int count = 0;
    for (auto &t : pairs) {
        check(cancelled);
        Point a = t.origin, u = t.axis, v = -normal(u);
        double length = distance(a, t.tip), margin = std::min({a.x, a.y, im.cols - a.x, im.rows - a.y});
        bool clipped = margin < 2 * unit && length < 60 * unit && t.support >= 28;
        double radial = cv::norm(project(h, t.tip));
        bool tapered = t.base > 1.25 * t.width && t.support >= 30;
        if ((!clipped && !tapered) || t.support * unit < .45 * length || radial >= 1.08)
            continue;
        if (++count > 512) break;
        auto radius = [&](int i) { return t.width + (i - 46) * unit * ((t.width - t.base) / length); };
        auto p = sample(im, 74, 9, [&](int i, int j) {
            constexpr double offsets[] = {-1.45, -1.15, -.65, -.25, 0, .25, .65, 1.15, 1.45};
            return t.tip + (i - 46) * unit * u + radius(i) * offsets[j] * v;
        });
        Values value(74), strength(74), smooth(74), exposed(74);
        bool ink = tapered && t.support >= 60 && std::abs(radial * 200 - 140) < 20;
        Values flat(ink ? 74 : 0);
        Colour previous;
        for (int i = 0; i < 74; ++i) {
            Colour core = (Colour(p(i, 3)) + Colour(p(i, 4)) + Colour(p(i, 5))) / 3.;
            value[i] = maxChannel(core);
            if (i) smooth[i - 1] = difference(core, previous) < 14;
            previous = core;
            auto edge = [&](int s) {
                double wide = difference(p(i, 4 + 4 * s), p(i, 4 + 2 * s));
                double narrow = difference(p(i, 4 + 3 * s), p(i, 4 + 2 * s));
                return std::clamp((.6 * narrow + .4 * wide - 7) / 40, 0., 1.);
            };
            strength[i] = std::min(edge(-1), edge(1));
            exposed[i] = std::max(maxChannel(p(i, 0)), maxChannel(p(i, 8))) - value[i] > 15;
            if (ink) {
                double lo = 255, hi = 0;
                for (int j = 0; j < 9; j += 2) {
                    double light = maxChannel(p(i, j));
                    lo = std::min(lo, light);
                    hi = std::max(hi, light);
                }
                flat[i] = lo > 32 && hi < 105 && hi - lo < 25;
            }
        }
        double best = 0;
        int end = 0;
        for (int i = 34; i <= 61; ++i) {
            double cover = mean(strength, i - 31, i - 5);
            double loss = mean(strength, i - 14, i - 2) - mean(strength, i + 3, i + 12);
            double bright = mean(value, i + 2, i + 7);
            double jump = std::clamp((bright - mean(value, i - 2, i)) / 100, 0., 1.);
            double dark = mean(value, i - 31, i - 4), stable = mean(smooth, i - 30, i - 4);
            double quality = cover + .6 * loss + .7 * jump + stable - .015 * std::abs(i - 46);
            bool ok = bright > 140 && jump > .45 && dark < 150 && stable > .8 && cover > .80 && loss > .45 &&
                      quality > 2.65;
            ok |= clipped && dark < 50 && jump > .75 && cover > .53 && stable > .9 && loss > .4;
            // A dark puncture followed by uniform black ink replaces the bright end.
            ok |= ink && dark < 45 && stable > .9 && cover > .2 && jump > .4 &&
                  mean(value, i - 2, i) < 18 && mean(flat, i + 3, i + 12) >= .8;
            if (ok && mean(exposed, i - 31, i - 4) >= .35 && quality > best) {
                best = quality;
                end = i;
            }
        }
        if (!best) continue;
        double r = radius(end);
        Point tip = t.tip + ((end - 46) * unit - r - .5 * unit) * u;
        found.push_back({best, length + (end - 46) * unit, {a, u, tip, r, t.base, t.support, true}});
    }
    std::stable_sort(found.begin(), found.end(), [](const auto &a, const auto &b) { return a.score > b.score; });
    // The 512-pair cap bounds work. Repeated fits must not crowd out distinct contacts.
    for (const auto &item : found) {
        const auto &q = item.trace;
        if (item.length >= 30 * unit && q.width > 2.25 * unit && q.width < 4.65 * unit &&
            inside(im, q.tip) && cv::norm(project(h, q.tip)) * 200 <= 203) out.push_back(q);
    }
    return out;
}

bool printedBand(const Matrix &h, const Trace &t) {
    Values inner, outer;
    for (int i = 2; i <= 8; ++i) {
        double f = i * .1;
        Point centre = t.origin + f * (t.tip - t.origin),
              off = normal(t.axis) * (t.base + f * (t.width - t.base));
        double a = 200 * cv::norm(project(h, centre - off)), b = 200 * cv::norm(project(h, centre + off));
        inner.push_back(std::min(a, b));
        outer.push_back(std::max(a, b));
    }
    int r = 20 * cvRound(median(inner) / 20);
    if (r < 20 || r > 180) return false;
    int count = 0;
    for (int i = 0; i < 7; ++i) count += std::abs(inner[i] - r) <= 4 && std::abs(outer[i] - r - 20) <= 4;
    return count >= 5;
}

Image tipGrid(const Image &im, const Trace &t, int rows, double start, double step, const Values &cross,
              int border = cv::BORDER_REPLICATE) {
    return sample(
        im, rows, int(cross.size()),
        [&](int i, int j) {
            return t.tip + t.width * ((start + step * i) * t.axis - cross[j] * normal(t.axis));
        },
        border);
}

bool visibleEnd(const Image &im, const Trace &t) {
    auto p = tipGrid(im, t, 11, -4, 1, {-3, -1.5, 0, 1.5, 3}, cv::BORDER_CONSTANT);
    Values outside, contrast;
    for (int i = 0; i < 11; ++i) {
        if (i >= 5 && i < 9 && cv::norm(p.row(i), cv::NORM_INF) < 45) return false;
        for (int j : {0, 4}) outside.push_back(maxChannel(p(i, j)));
        contrast.push_back(std::min(difference(p(i, 1), p(i, 2)), difference(p(i, 3), p(i, 2))));
    }
    double front = mid(contrast, 0, 4);
    return median(outside) >= 30 && front > 32 && mid(contrast, 6, 11) < .65 * front;
}

void crossingEnd(const Image &im, Trace &t, Traces &others) {
    if (!t.uncertain || !t.support) return;
    double r = t.width;
    for (auto &q : others) {
        Point d = q.tip - t.tip, u = t.axis;
        if (q.axis.dot(u) < .94 || d.dot(u) <= 2 * r || d.dot(u) >= 15 * r ||
            std::abs(d.dot(normal(u))) > 2.5 * r || std::abs(d.dot(normal(q.axis))) > 2 * q.width)
            continue;
        auto val = axial(im, t.tip, .25 * r * u, 0, 76);
        int k = 0;
        while (k < 76 && val[k] >= 24) ++k;
        if (k < 8 || k + 12 >= 76 || high(val, 0, k) > 155 || low(val, k, k + 5) >= 16 ||
            mid(val, k + 6, k + 13) < 160)
            continue;
        t.tip += k * .25 * r * u;
        q.uncertain = true;
        return;
    }
}

bool paperGap(const Image &im, const Trace &t, const Trace &q) {
    double d = (q.tip - t.tip).dot(t.axis), r = t.width;
    if (d < 3 * r || d > 8 * r) return false;
    auto val = axial(im, t.tip, .25 * r * t.axis, -12, 20);
    return high(val, 0, 12) < 30 && mid(val, 19, 26) > 60 && mid(val, 23, 28) > 45;
}

// A thin axial tear can remain dark along the centreline. Demand visible
// paper within the projected cylinder and a break in its side evidence.
void brokenCore(const Image &im, Trace &t) {
    double r = t.width;
    if (distance(t.origin, t.tip) < 10 * r) return;
    for (double a : {-10., 1.})
        for (double b : {-1.25, 1.25})
            if (!inside(im, t.tip + r * (a * t.axis + b * normal(t.axis)))) return;
    auto p = tipGrid(im, t, 89, -10, .125, {-1.25, -.75, -.5, -.25, 0, .25, .5, .75, 1.25});
    auto column = [&](int a, int b, int j) {
        Values v;
        for (int i = a; i < b; ++i) v.push_back(maxChannel(p(i, j)));
        return median(v);
    };
    if (column(78, 83, 4) > 32) return;
    Values centre, peak, bright;
    for (int i = 0; i < 89; ++i) {
        centre.push_back(median({maxChannel(p(i, 3)), maxChannel(p(i, 4)), maxChannel(p(i, 5))}));
        peak.push_back(cv::norm(p.row(i).colRange(2, 7), cv::NORM_INF));
        bright.push_back(peak.back() > 110);
    }
    for (int k = 24; k <= 72; ++k) {
        if ((!bright[k] && centre[k] <= 75) || high(centre, k - 22, k - 2) > 85) continue;
        int weak = 0, light = 0;
        for (int j = k; j < k + 12; ++j) {
            weak += std::min(difference(p(j, 0), p(j, 1)), difference(p(j, 8), p(j, 7))) < 50;
            light += centre[j] > 75;
        }
        if (weak < 3) continue;
        double rim = mid(centre, k - 8, k - 2);
        bool gap = rim < 40 && light >= 6 && mid(centre, k, k + 8) > rim + 45 &&
                   std::max(column(k, k + 8, 1), column(k, k + 8, 7)) > 120;
        Values core;
        for (int i = k - 6; i < k; ++i)
            for (int j = 2; j <= 6; ++j) core.push_back(maxChannel(p(i, j)));
        bool tear = median(core) < 10 && mean(bright, k, k + 9) >= 8. / 9 && mean(bright, k, 81) > .65 &&
                    high(peak, k - 22, k - 2) < 85;
        if (gap || tear) {
            t.tip += ((k - 80) / 8. - std::sqrt(.75)) * r * t.axis;
            t.uncertain = true;
            return;
        }
    }
}

bool refineRim(const Image &im, Trace &t) {
    auto p = tipGrid(im, t, 45, -3, .2, {-1.4, -.25, 0, .25, 1.4});
    for (int j : {0, 4}) {
        double sum = 0;
        for (int i = 7; i < 18; ++i) sum += std::clamp((maxChannel(p(i, j)) - 75) / 30, 0., 1.);
        if (sum < .75 * 11) return false;
    }
    Values c;
    for (int i = 0; i < p.rows; ++i)
        c.push_back(median({maxChannel(p(i, 1)), maxChannel(p(i, 2)), maxChannel(p(i, 3))}));
    double before = mid(c, 3, 12);
    int k = 0;
    while (k < 45 && c[k] <= 100) ++k;
    if (before < 25 || k < 28 || k > 32 || low(c, k - 6, k) > std::min(18., before * .4) ||
        mid(c, k, k + 7) < 145 || high(c, k - 6, k - 2) > 75 || c[k - 2] > std::max(75., c[k - 1]))
        return false;
    t.tip += ((k - 15) / 5. - 1) * t.width * t.axis;
    t.uncertain = true;
    return true;
}

bool fade(const Image &im, Trace &t, const Trace &q) {
    if ((q.tip - t.tip).dot(t.axis) < t.width) return false;
    auto val = axial(im, t.tip, .125 * t.width * t.axis, -16, 24);
    if (mid(val, 0, 12) < 80 || val[16] < 65) return false;
    int k = 16;
    while (k < 40 && val[k] >= 25) ++k;
    if (k == 40 || k <= 24 || high(val, 16, k) >= val[16] + 10) return false;
    t.tip += ((k - 16) / 8. - 1) * t.width * t.axis;
    t.uncertain = true;
    return true;
}

void cap(const Image &im, Trace &t) {
    Values across, offsets;
    for (int j = -6; j <= 6; ++j) across.push_back(j * .125);
    auto p = tipGrid(im, t, 65, -.5, .05, across);
    if (cv::norm(p.rowRange(0, 10), cv::NORM_INF) > 90) return;
    for (int j = 0; j < 13; ++j) {
        Values v;
        for (int i = 0; i < 65; ++i) v.push_back(maxChannel(p(i, j)));
        if (mid(v, 53, 65) < 120) return;
        int first = 0;
        while (first < 65 && v[first] <= 110) ++first;
        offsets.push_back((first - 10) / 20. - std::sqrt(1 - across[j] * across[j]));
    }
    double shift = median(offsets);
    cv::Scalar avg, sigma;
    cv::meanStdDev(offsets, avg, sigma);
    if (sigma[0] < .18 && shift > .25 && shift <= .85 + 1e-10) t.tip += .5 * shift * t.width * t.axis;
}

void foregroundEdge(const Image &im, Trace &t, const Traces &others) {
    double r = t.width;
    for (const auto &q : others) {
        Point n = -normal(q.axis);
        double speed = t.axis.dot(n);
        if (&q == &t || std::abs(speed) < .5) continue;
        double d = (q.tip - t.tip).dot(n) / speed;
        if (d <= 1.5 * r || d >= 5 * r) continue;
        double behind = (q.tip - t.tip - d * t.axis).dot(q.axis), len = distance(q.origin, q.tip);
        if (behind <= 3 * q.width || behind >= len) continue;
        double extent = (q.width + (q.base - q.width) * behind / len) / std::abs(speed), entry = d - extent;
        if (entry <= .5 * r || entry >= 3 * r) continue;
        double step = (d + extent + 2 * r) / 35;
        if (!inside(im, t.tip) || !inside(im, t.tip + 35 * step * t.axis)) continue;
        auto v = axial(im, t.tip, step * t.axis, 0, 36, cv::BORDER_CONSTANT);
        if (v[0] < 75 && high(v, 0, int(d / step) + 1) < 165 && mid(v, 31, 36) > 160) {
            t.tip += entry * t.axis;
            t.uncertain = true;
            return;
        }
    }
}

bool sharedTip(const Trace &t, const Trace &q) {
    double d = distance(t.tip, q.tip), r = std::max(t.width, q.width);
    if (d < 1.2 * r) return true;
    return d < 2 * r && t.axis.dot(q.axis) >= .975 &&
           std::abs((t.tip - q.tip).dot(normal(q.axis))) < q.width &&
           (t.base - t.width) * distance(q.origin, q.tip) >
               3 * (q.base - q.width) * distance(t.origin, t.tip);
}

bool samePath(Point tip, Point body, const Traces &traces, double radius) {
    for (const auto &t : traces) {
        Values gaps;
        for (int i = 0; i <= 4; ++i) {
            Point d = tip + (body - tip) * (.25 * i) - t.origin;
            gaps.push_back(cv::norm(d - std::clamp(d.dot(t.axis), 0., distance(t.tip, t.origin)) * t.axis));
        }
        if (median(gaps) < radius) return true;
    }
    return false;
}

// A short shaft on black can have only one continuous gradient. Confirm
// the second side and the end on the original, unboosted image.
void rimContacts(const Image &im, const Matrix &h, double unit, const Segments &lines,
                 Traces &chosen, Cancel cancelled) {
    auto radius = [&](Point p) { return 200 * cv::norm(project(h, p)); };
    for (const auto &line : lines) {
        check(cancelled);
        double length = distance(line[0], line[1]) / unit;
        if (length < 30) continue;
        for (int j : {0, 1}) {
            Point start = line[j], end = line[1 - j];
            if (std::min({start.x, start.y, im.cols - start.x, im.rows - start.y}) > 4 * unit) continue;
            double r = radius(end);
            if (r < 105 || r > 168 || radius(start) < r + 12) continue;
            Point axis = (end - start) / (length * unit);
            for (int sign : {-1, 1}) {
                Point side = -sign * normal(axis);
                auto point = [&](int i, int col) {
                    constexpr double offsets[] = {-2, 2.5, 3.5, 4.5, 10};
                    return end + unit * ((i - 32) * axis + offsets[col] * side);
                };
                auto light = brightness(sample(im, 56, 5, point));
                Values core(56);
                for (int i = 0; i < 56; ++i) {
                    double a = light(i, 1), b = light(i, 2), c = light(i, 3);
                    core[i] = a + b + c - std::min({a, b, c}) - std::max({a, b, c});
                }
                for (int k = 30; k < 45; ++k) {
                    if (core[k] - core[k - 2] < 20) continue;
                    if (!inside(im, point(k - 5, 1)) || !inside(im, point(k - 5, 3)) ||
                        !inside(im, point(k + 9, 1)) || !inside(im, point(k + 9, 3))) continue;
                    double rim = mid(core, k - 5, k - 1);
                    if (rim > 32 || low(core, k + 1, k + 7) < rim + 14 || mid(core, k + 1, k + 7) < rim + 22)
                        continue;
                    int lost = 0, left = 0, right = 0, jumps = 0;
                    for (int i = k + 1; i < k + 10; ++i)
                        lost += std::min(light(i, 0), light(i, 4)) - core[i] < 14;
                    if (lost < 6) continue;
                    bool dark = true;
                    for (int i = k - 30; i < k - 6; ++i) {
                        dark &= core[i] <= 60 && std::max({light(i, 1), light(i, 2), light(i, 3)}) <= 95;
                        left += light(i, 0) - core[i] > 14;
                        right += light(i, 4) - core[i] > 14;
                        jumps += i > k - 30 && std::abs(core[i] - core[i - 1]) > 10;
                    }
                    if (!dark || jumps > 2 || std::min(left, right) < 14) continue;
                    Point tip = end + unit * (3.5 * side + (k - 32 - 4) * axis);
                    if (radius(tip) < 110 || radius(tip) > 162 ||
                        std::any_of(chosen.begin(), chosen.end(), [&](const Trace &q) {
                            return distance(q.tip, tip) < 10 * unit;
                        })) break;
                    Trace t{start + 3.5 * unit * side, axis, tip, 3.5 * unit, 3.5 * unit, 0, true};
                    int matches = 0;
                    Trace *hit = nullptr;
                    for (auto &q : chosen)
                        if (sameLine(t, q)) {
                            ++matches;
                            hit = &q;
                        }
                    if (!matches && !samePath(tip, t.origin, chosen, 2 * t.width))
                        chosen.push_back(t);
                    else if (matches == 1 && (hit->tip - tip).dot(hit->axis) > 14 * unit &&
                             hit->axis.dot(axis) > .99 && std::abs((hit->tip - tip).dot(normal(hit->axis))) < hit->width &&
                             radius(hit->tip) >= 110 && radius(hit->tip) <= 162) {
                        // Check the original axis too: a drifting side can
                        // leave an intact shaft before its actual end.
                        Point centre = hit->tip - (hit->tip - tip).dot(hit->axis) * hit->axis;
                        auto profile = scan(im, 13, 1, [&](int i, int) {
                            return centre + i * unit * hit->axis;
                        });
                        auto value = column(profile, 0);
                        if (mid(value, 6, 13) >= mid(value, 0, 3) + 20) {
                            hit->tip = tip;
                            hit->uncertain = true;
                        }
                    }
                    break;
                }
            }
        }
    }
}

Traces refine(const Image &im, const Matrix &h, double unit, Traces &initial, size_t darkCount,
              Cancel cancelled, bool full) {
    auto lines = sides(im, unit, false, cancelled);
    Traces partial;
    auto edges = edgeTraces(im, h, unit, lines, cancelled, full ? &partial : nullptr);
    Traces chosen;
    for (size_t i = 0; i < initial.size(); ++i) {
        auto &t = initial[i];
        auto q = std::find_if(edges.begin(), edges.end(), [&](const Trace &e) { return sameLine(e, t); });
        bool dark = i < darkCount;
        if (q == edges.end()) {
            if (dark || (!printedBand(h, t) && (edges.empty() || visibleEnd(im, t)))) chosen.push_back(t);
            continue;
        }
        // A short edge pair can run backwards from the same contact to
        // a printed band. Its far end is not a second contact.
        if (t.slenderCore && t.axis.dot(q->axis) < -.99 && distance(t.tip, q->origin) <= 2*t.width &&
            (q->tip - t.origin).dot(t.axis) > 0) {
            chosen.push_back(t);
            continue;
        }
        bool agrees = distance(t.tip, q->tip) <= (dark ? 12 : 5) * unit;
        bool extends = !q->shadow && t.axis.dot(q->axis) > .99 && (t.tip - q->tip).dot(t.axis) > 0;
        if (agrees || (dark && (extends || paperGap(im, t, *q)))) {
            if (dark && agrees && q->support && !refineRim(im, t) && !fade(im, t, *q)) cap(im, t);
            chosen.push_back(t);
        }
    }
    size_t first = chosen.size();
    for (auto &t : edges) {
        if (std::any_of(chosen.begin(), chosen.end(), [&](const Trace &q) { return sameLine(t, q); }))
            continue;
        crossingEnd(im, t, chosen);
        chosen.push_back(t);
    }
    const size_t last = chosen.size();
    for (size_t i = first; i < last; ++i) {
        auto &t = chosen[i];
        foregroundEdge(im, t, chosen);
        auto rear = behind(im, unit, lines, t);
        if (!rear || cv::norm(project(h, rear->tip)) * 200 > 207) continue;
        if (std::none_of(chosen.begin(), chosen.end(), [&](const Trace &q) {
                return &q != &t && (sameLine(*rear, q) || distance(rear->tip, q.tip) < rear->width);
            })) {
            t.uncertain = true;
            chosen.push_back(*rear);
        }
    }
    Image boosted;
    cv::convertScaleAbs(im, boosted, 3);
    auto faint = sides(boosted, unit, true, cancelled);
    for (const auto &t : faintContacts(im, h, unit, faint, cancelled, full)) {
        int count = 0;
        size_t idx = 0;
        for (size_t j = 0; j < chosen.size(); ++j)
            if (sameLine(t, chosen[j]) || sharedTip(t, chosen[j])) {
                ++count;
                idx = j;
            }
        if (count == 1 && !chosen[idx].support && t.axis.dot(chosen[idx].axis) < -.99 &&
            distance(t.tip, chosen[idx].tip) > 30 * unit) {
            chosen.erase(chosen.begin() + idx);
            count = 0;
        }
        if (!count) chosen.push_back(t);
    }
    for (auto &t : chosen)
        if (!t.backstop) brokenCore(im, t);
    for (const auto &t : partial) {
        check(cancelled);
        if (fromBlack(im,h,unit,t) && std::none_of(chosen.begin(),chosen.end(),[&](const Trace &q) {
                return sameLine(t,q) || distance(t.tip,q.tip)<10*unit;
            })) chosen.push_back(t);
    }
    if (full && unit >= 1.5) rimContacts(im, h, unit, faint, chosen, cancelled);
    return chosen;
}

// Correct a divider only with two consistent arcs. A short arc may
// support a question without moving the nominal score or contact.
// A continuous blue-to-black transition can be located with the midpoint
// of the two measured colours, even on a shaded sheet.
double blueEdge(const Image &im, const Matrix &inverse, double angle) {
    auto pixels = sample(im, 40, 49, [&](int i, int j) {
        double a = angle + (i < 20 ? -1 : 1) * (4 + .5 * (i % 20)) / 120;
        return project(inverse, Point(std::cos(a), std::sin(a)) * ((114 + .25 * j) / 200));
    }, cv::BORDER_CONSTANT);
    Values shifts[2];
    for (int i = 0; i < 40; ++i) {
        auto blue = [&](int j) { return pixels(i, j)[0] - pixels(i, j)[2]; };
        Values inner, outer, light;
        for (int j = 0; j < 8; ++j) {
            inner.push_back(blue(j));
            outer.push_back(blue(j + 41));
            light.push_back(maxChannel(pixels(i, j + 41)));
        }
        double a = median(inner), b = median(outer);
        double ink = median(light); // Exclude the black padding outside the sensor.
        if (a <= 80 || std::abs(b) >= 35 || ink <= 35 || ink >= 140) continue;
        int count = 0, crossings = 0;
        bool last = false;
        for (int j = 0; j < 49; ++j) {
            bool insideBlue = blue(j) > (a + b) / 2;
            count += insideBlue;
            crossings += j && insideBlue != last;
            last = insideBlue;
        }
        if (crossings == 1) shifts[i / 20].push_back((count - .5) * .25 - 6);
    }
    for (const auto &v : shifts)
        if (v.size() < 15 || deviation(v, 0, int(v.size())) > .5) return 0;
    double left = median(shifts[0]), right = median(shifts[1]), shift = (left + right) / 2;
    return std::abs(left - right) <= 1 && std::abs(shift) >= 1 && std::abs(shift) <= 4 ? shift : 0;
}

void divider(const Image &im, const Matrix &inverse, Hit &hit) {
    double d = cv::norm(hit.mm), angle = std::atan2(hit.mm.y, hit.mm.x);
    int radius = 20 * cvRound(d / 20);
    if (radius < 20 || radius > 180 || std::abs(d - radius - 3) > 6) return;
    auto radial = [&](double arc, double offset) {
        double a = angle + arc / radius;
        return project(inverse, Point(std::cos(a), std::sin(a)) * ((radius + offset) / 200));
    };
    if (radius % 40 == 0) {
        if (std::abs(d - radius - 3) > 5) return;
        if (radius == 120 && hit.tolerance <= 3.5) {
            hit.ringOffset = blueEdge(im, inverse, angle);
            if (hit.ringOffset) return;
        }
        auto move = colourBoundary(im, inverse, hit.mm, radius);
        if (!move && radius < 120) {
            hit.ringOffset = colourBoundary(im, inverse, hit.mm, radius, true).value_or(0.);
            return;
        }
        if (!move || (radius >= 120 && std::abs(*move) >= 1)) return;
        if (std::abs(*move) >= 1) hit.ringOffset = *move;
        if (hit.tolerance > 3.5) return;
        bool near = d <= radius + *move + 1;
        auto p = sample(
            im, near ? 16 : 5, 4,
            [&](int i, int j) {
                constexpr double offsets[] = {-1.5, -1, 1, 1.5};
                double arc = near ? (i < 8 ? -1 : 1) * (4.5 + .5 * (i % 8)) : -1. + .5 * i;
                return radial(arc, *move + offsets[j]);
            },
            cv::BORDER_CONSTANT);
        cv::cvtColor(p, p, cv::COLOR_BGR2HSV);
        int valid[2] = {};
        for (int i = 0; i < p.rows; ++i)
            for (int j = 0; j < 4; ++j) {
                int band = radius / 40 - (j < 2);
                valid[near && i >= 8] += p(i, j)[2] > (band == 3 ? 35 : 100) && ink(p(i, j), band);
            }
        if (near ? std::min(valid[0], valid[1]) >= 24 : valid[0] == 20) hit.tolerance = 2;
        return;
    }
    auto p = sample(
        im, 66, 49,
        [&](int i, int j) { return radial((i < 33 ? -1 : 1) * (6 + .5 * (i % 33)), .25 * j - 6); },
        cv::BORDER_CONSTANT);
    Values sides[2];
    for (int i = 0; i < 66; ++i) {
        if (auto offset = lineOffset(p,i,radius)) sides[i/33].push_back(*offset);
    }
    const auto observed = sides[0].size() + sides[1].size();
    for (auto &side : sides) {
        if (side.size() < 3) return;
        double centre = median(side), limit = std::max(3., .6 * side.size());
        side.erase(
            std::remove_if(side.begin(), side.end(), [&](double v) { return std::abs(v - centre) > .75; }),
            side.end());
        if (side.size() < limit) return;
    }
    double l = median(sides[0]), r = median(sides[1]), shift = (l + r) / 2;
    auto count = std::minmax({sides[0].size(), sides[1].size()});
    if (std::abs(l - r) > 1.5 || std::abs(shift) > 4 ||
        (std::abs(l - r) > .75 && (count.first < 12 || l * r <= 0)))
        return;
    if (count.first >= 12) {
        bool precise = count.first >= 24 && l == r && count.first + count.second == observed;
        if (std::abs(shift) >= (precise ? .5 : 1.)) hit.ringOffset = shift;
        if (hit.tolerance <= 3.5) hit.tolerance = 2;
    } else if (count.second >= 16 && std::abs(shift) >= 1 && (radius + 3 - d) * shift < 0) {
        hit.tolerance += std::abs(shift);
    }
}
