// Single frame only. Registered shafts for --rings and the standalone --shafts mode.
namespace shafts {
struct Trace {
    Point origin, axis, tip;
    double width, base; // half-width at paper and camera end, in raster pixels
    int support;
    bool uncertain = false, shadow = false, slenderCore = false, backstop = false;
};
using Traces = std::vector<Trace>;
using Strip = cv::Mat_<cv::Vec2f>;

bool tornPrint(const cv::Mat3b &src, const Matrix &h) {
    cv::Mat3b paper;
    Mask valid;
    cv::warpPerspective(src, paper, grid * h, {side, side});
    cv::warpPerspective(Mask(src.size(), uchar(1)), valid, grid * h, paper.size(), cv::INTER_NEAREST);
    auto value = brightness(paper);
    std::vector<int> bands[3];
    for (int y = 0; y < side; ++y)
        for (int x = 0; x < side; ++x) {
            double r = std::hypot(x - half, y - half) / scale;
            if (r < 120 && valid(y, x)) bands[int(r / 40)].push_back(value(y, x));
            if (r <= 43 || r >= 117) valid(y, x) = 0;
        }
    std::vector<double> levels;
    for (auto &band : bands) {
        if (band.empty()) return false;
        levels.push_back(percentile(band, .65));
    }
    const double level = percentile(levels, .5);
    Mask gaps(side, side);
    for (int i = 0; i < side * side; ++i)
        gaps(i) = valid(i) && value(i) < .20 * level;
    cv::dilate(gaps, gaps, Mask::ones(6 * scale + 1, 6 * scale + 1));
    for (int i = 0; i < side * side; ++i) {
        auto p = paper(i);
        gaps(i) = gaps(i) && valid(i) && std::min({p[0], p[1], p[2]}) > .65 * level;
    }
    cv::morphologyEx(gaps, gaps, cv::MORPH_CLOSE, Mask::ones(scale + 1, scale + 1));
    cv::Mat1i area;
    cv::boxFilter(gaps, area, CV_32S, {40 * scale, 40 * scale}, {-1,-1}, false);
    double peak;
    cv::minMaxLoc(area, nullptr, &peak);
    return peak >= 2 * CV_PI * 9 * scale * scale;
}

// Sample intact arcs either side of a mark. Only adjust the grade when both
// arcs independently show the same displacement of a printed colour boundary.
std::optional<double> colourBoundary(const cv::Mat3b &src, const Matrix &inverse, Point mm, int radius,
                                     bool wide = false) {
    const int countRays = wide ? 25 : 17;
    Strip rays(2 * countRays, 65);
    auto arc = [&](int i) {
        return (i < countRays ? -1 : 1) * (8 + (wide ? 1. : .5) * (i % countRays));
    };
    for (int i = 0; i < rays.rows; ++i) {
        double a = std::atan2(mm.y, mm.x) + arc(i) / radius;
        Point u(std::cos(a), std::sin(a));
        for (int j = 0; j < rays.cols; ++j)
            rays(i,j) = cv::Point2f(project(inverse, u * ((radius - 8 + .25 * j) / 200)));
    }
    cv::Mat3b hsv;
    cv::remap(src, hsv, rays, {}, cv::INTER_LINEAR);
    cv::cvtColor(hsv, hsv, cv::COLOR_BGR2HSV);
    double medians[2];
    std::vector<Point> samples;
    for (int s = 0; s < 2; ++s) {
        std::vector<double> offsets;
        for (int i = countRays * s; i < countRays * (s + 1); ++i) {
            int best = 0, count = 0;
            double sum = 0;
            for (int j = 12; j <= 52; ++j) {
                int votes = 0;
                for (int k = j - 11; k <= j + 12; ++k)
                    votes += hsv(i,k)[2] > (radius/40-(k<=j)==3 ? 35 : 100) && ink(hsv(i,k), radius / 40 - (k <= j));
                if (votes > best) { best = votes; count = 0; sum = 0; }
                if (votes == best) { sum += .25 * j - 7.875; ++count; }
            }
            if (best >= 21) {
                if (wide) samples.emplace_back(arc(i), sum / count);
                else offsets.push_back(sum / count);
            }
        }
        if (wide) continue;
        if (offsets.size() < 9) return {};
        cv::Scalar mean, sigma;
        cv::meanStdDev(offsets, mean, sigma);
        if (sigma[0] > .5) return {};
        medians[s] = percentile(offsets, .5);
    }
    if (wide) {
        // Interpolate across a tear using intact arcs on both sides.
        for (double limit : {1.5, 1., 0.}) {
            double x = 0, y = 0, xx = 0, xy = 0;
            int left = 0, size = int(samples.size());
            for (auto p : samples) {
                left += p.x < 0;
                x += p.x;
                y += p.y;
                xx += p.x * p.x;
                xy += p.x * p.y;
            }
            if (std::min(left, size - left) < 8) return {};
            double slope = (size * xy - x * y) / (size * xx - x * x);
            double shift = (y - slope * x) / size;
            if (!limit) {
                // A displaced circle has a first-order sinusoidal radial error.
                cv::Mat1d design(size, 3), values(size, 1), fit;
                double error = 0;
                for (int i = 0; i < size; ++i) {
                    double angle = samples[i].x / radius;
                    design(i, 0) = 1;
                    design(i, 1) = std::sin(angle);
                    design(i, 2) = std::cos(angle) - 1;
                    values(i) = samples[i].y;
                    double residual = values(i) - slope * samples[i].x - shift;
                    error += residual * residual;
                }
                if (error > .04 * size && cv::solve(design, values, fit, cv::DECOMP_SVD) &&
                    std::hypot(fit(1), fit(2)) < .15 * radius) {
                    double curved = cv::norm(values - design * fit, cv::NORM_L2SQR);
                    if (curved < .5 * error) {
                        shift = fit(0);
                        error = curved;
                    }
                }
                double floor = std::max(.25, 3 * std::sqrt(error / size));
                if (std::abs(slope) <= .1 && std::abs(shift) >= floor && std::abs(shift) <= 4) return shift;
                return {};
            }
            samples.erase(std::remove_if(samples.begin(), samples.end(), [&](Point p) {
                return std::abs(p.y - slope * p.x - shift) > limit;
            }), samples.end());
        }
        return {};
    }
    double shift = (medians[0] + medians[1]) / 2;
    if (std::abs(medians[0] - medians[1]) > .75 || std::abs(shift) > 4) return {};
    return shift;
}

double colourOffset(const cv::Mat3b &src, const Matrix &inverse, Point mm) {
    double d = cv::norm(mm);
    int radius = 40 * cvRound(d / 40);
    if ((radius != 40 && radius != 80) || std::abs(d - radius - 3) > 5) return 0;
    auto shift = colourBoundary(src, inverse, mm, radius);
    return shift && std::abs(*shift) >= 1 ? *shift : 0;
}

Point normal(Point u) { return {-u.y, u.x}; }
struct Line {
    double slope, intercept;
    double at(double t) const { return slope * t + intercept; }
};
Line fit(const Points &samples) {
    Point mean;
    for (Point p : samples) mean += p;
    mean *= 1. / samples.size();
    double xx = 0, xy = 0;
    for (Point p : samples) {
        p -= mean;
        xx += p.x * p.x;
        xy += p.x * p.y;
    }
    double slope = xx > 1e-10 ? xy / xx : 0;
    return {slope, mean.y - slope * mean.x};
}

// Reflection along a dark shaft can disappear into a tear before the
// transition to lit paper. In that case stop at the fade.
// Compare five-pixel sums directly. A difference of exactly 15 between
// two averages can round across the strict fade threshold.
double contact(const std::vector<int> &c, int k, double r, bool &uncertain) {
    if (c[k] < 5 * 4) {
        int start = k;
        while (start && c[start - 1] < 5 * 4) --start;
        if (start && k - start >= r && 2 * (k - start) <= 5 * r) {
            double sum = 0;
            for (int i = std::max(0, start - 20); i < start; ++i) sum += c[i];
            if (sum > 5 * 12 * std::min(start, 20)) { uncertain = true; return 2 * start; }
        }
    }
    for (int i = std::max(0, k - 19); i + 5 <= k; ++i)
        if (c[i + 5] - c[i] < -5 * 15 && 2 * c[i + 5] < std::min(10 * 20, c[i])) return 2 * (i + 5);
    return c[k + 3] < c[k] ? 2 * k : 2 * (k + 2) - 1.15 * r;
}

constexpr int firstEdgeRadius = 5;
std::optional<Trace> darkTrace(const Mask &light, Point origin, Point axis, int length) {
    Strip map((length + 1) / 2, 71);
    for (int i = 0; i < map.rows; ++i) {
        Point p = origin + axis * (2 * i);
        for (int j = -35; j <= 35; ++j) map(i,35 + j) = cv::Point2f(p + normal(axis) * j);
    }
    Mask strip;
    cv::remap(light, strip, map, {}, cv::INTER_LINEAR, cv::BORDER_REPLICATE);
    std::vector<int> centre(map.rows);
    for (int i = 0; i < map.rows; ++i)
        for (int j = 33; j <= 37; ++j) centre[i] += strip(i,j);
    int k = 16;
    for (; k + 3 < map.rows; ++k) {
        double change = std::abs(centre[k + 3] - centre[k]);
        if (change > 125 || (centre[k] < 25 && change > 100)) break;
    }
    int end = k + 2;
    if (k + 3 >= map.rows || end < 60) return {};
    double sum = 0;
    for (int i = 6; i < k; ++i) sum += centre[i];
    if (sum > 5 * 70 * (k - 6)) return {};
    struct Edge { int radius = 0, rise = -256; };
    std::vector<std::array<Edge,2>> edges(end + 1);
    Points good, pairs;
    for (int i = 0; i <= end; ++i) {
        auto &[a, b] = edges[i];
        for (int j = 0; j < 2; ++j) {
            int sign = j ? -1 : 1;
            Edge &e = edges[i][j];
            for (int r = firstEdgeRadius; r <= 28; ++r) {
                int rise = strip(i,35 + sign * (r + 3)) - strip(i,35 + sign * (r - 3));
                if (rise > e.rise) e = {r, rise};
            }
        }
        if (i < end && std::abs(a.radius - b.radius) <= 4 && a.rise > 15 && b.rise > 15 && centre[i] < 5 * 85)
            good.emplace_back(i, .5 * (a.radius + b.radius));
    }
    if (good.size() < 28) return {};
    auto line = fit(good);
    for (auto p : good) {
        auto [a, b] = edges[int(p.x)];
        if (std::abs(a.radius - line.at(p.x)) < 3 && std::abs(b.radius - line.at(p.x)) < 3) pairs.push_back(p);
    }
    if (pairs.size() < std::max(22., .27 * end)) return {};
    line = fit(pairs);
    double r = line.at(end);
    if (r < 4 || r > 13 || line.intercept < r) return {};
    for (int i = end; i >= end - 48; --i) {
        int votes = 0;
        for (int j = i - 3; j <= std::min(end, i + 3); ++j)
            for (auto edge : edges[j]) votes += edge.rise > 13 && std::abs(edge.radius - line.at(j)) < 3;
        if (votes < 6) continue;
        bool uncertain = false;
        double d = contact(centre, k, r, uncertain);
        return Trace{origin, axis, origin + axis * d, r, line.intercept, int(pairs.size()), uncertain};
    }
    return {};
}

// Narrow dark shafts can cross a black annulus without a visible pair of
// edges there. Require a persistent end and two flanks on most of the path.
std::optional<Trace> slender(const Mask &light, Point origin, Point dir, int length, double radius) {
    radius = std::max(1., radius);
    const double offsets[] = {-2.8,-1.8,-.4,0,.4,1.8,2.8};
    Strip map(length, 7);
    for (int i = 0; i < length; ++i)
        for (int j = 0; j < 7; ++j) {
            Point p = origin + dir * i + normal(dir) * (radius * offsets[j]);
            map(i,j) = {float(p.x), float(p.y)};
        }
    Mask strip;
    cv::remap(light, strip, map, {}, cv::INTER_LINEAR, cv::BORDER_REPLICATE);
    auto core = [&](int i) { return std::min({strip(i,2),strip(i,3),strip(i,4)}); };
    int end = 0;
    while (end + 3 < length && std::min({core(end),core(end+1),core(end+2),core(end+3)}) <= 100) ++end;
    if (end < std::max(55.,24*radius) || end + 6 >= length) return {};
    int support = 0, near = 0, jump = 0;
    for (int i = 0; i < end; ++i) {
        int sides = std::min(std::max(strip(i,0),strip(i,1)), std::max(strip(i,5),strip(i,6)));
        if (sides - core(i) > 45) {
            ++support;
            if (i >= end - 12) ++near;
        }
    }
    for (int i = end; i < end + 6; ++i) jump += core(i) - core(i-6);
    if (support < .6*end || near < 7 || jump < 55*6) return {};
    return Trace{origin, dir, origin + dir * (end-radius), radius, radius, support, true, false, true};
}

bool visibleMiss(const cv::Mat3b &im, const Trace &t, double unit);

bool usable(const cv::Mat3b &im, const Trace &t, double r, double limit, double missUnit) {
    return r <= limit || (missUnit > 0 && r <= 220 && visibleMiss(im,t,missUnit));
}

// Scan rows and columns. A vote is the midpoint of a run of dark pixels.
Traces darkTraces(const Mask &light, const Mask &sharp, const Matrix &h, Cancel cancelled, double limit, double radius,
                  const cv::Mat3b &im, double missUnit) {
    const bool narrow = !sharp.empty();
    const Mask &source = narrow ? sharp : light;
    Mask votes(light.size(), uchar(0));
    for (bool transposed : {false,true}) {
        int height = transposed ? light.cols : light.rows, width = transposed ? light.rows : light.cols;
        for (int level : {28,55,90})
            for (int y = 0; y < height; ++y) {
                int start = -1;
                for (int x = 0; x < width; ++x) {
                    if ((transposed ? source(x,y) : source(y,x)) < level) {
                        if (start < 0) start = x;
                    } else {
                        if (start > 0 && x - start >= (narrow ? 2 : 8) && x - start <= 72) {
                            int mid = (start + x - 1) / 2;
                            (transposed ? votes(mid,y) : votes(y,mid)) = 255;
                        }
                        start = -1;
                    }
                }
            }
    }
    std::vector<cv::Vec2f> lines;
    cv::HoughLines(votes, lines, 1, CV_PI / 720, 45);
    std::vector<Pixel> points;
    cv::findNonZero(votes, points);
    std::vector<std::pair<Point,Point>> seen;
    Traces raw, chosen;
    for (size_t i = 0; i < std::min<size_t>(140, lines.size()); ++i) {
        check(cancelled);
        const double theta = lines[i][1];
        Point n(std::cos(theta), std::sin(theta)), u = normal(n);
        Points close;
        double low = 1e9, high = -1e9;
        for (Point p : points) {
            double d = p.dot(n);
            if (std::abs(d - lines[i][0]) >= 2) continue;
            double t = p.dot(u);
            low = std::min(low, t);
            high = std::max(high, t);
            close.emplace_back(t, d);
        }
        if (high - low < 40) continue;
        auto line = fit(close);
        Point axis = u + n * line.slope, p = n * line.intercept;
        axis *= 1 / cv::norm(axis);
        double start = -1e9, stop = 1e9;
        auto clip = [&](double intercept, double velocity, int size) {
            if (velocity == 0) velocity = 1e-8;
            double a = -intercept / velocity, b = (size - 1 - intercept) / velocity;
            start = std::max(start, std::min(a,b));
            stop = std::min(stop, std::max(a,b));
        };
        clip(p.x, axis.x, light.cols);
        clip(p.y, axis.y, light.rows);
        if (stop - start < 130) continue;
        for (int sign : {1,-1}) {
            Point origin = p + axis * (sign > 0 ? start : stop), dir = axis * sign;
            Pixel test = origin + dir * 15;
            if (!cv::Rect({}, light.size()).contains(test) || source(test) > 100) continue;
            if (std::any_of(seen.begin(), seen.end(), [&](const auto &other) {
                return distance(origin, other.first) < 10 && distance(dir, other.second) < .035;
            })) continue;
            seen.emplace_back(origin,dir);
            std::optional<Trace> t;
            if (narrow) t = slender(sharp, origin, dir, int(stop - start), radius);
            if (!t) t = darkTrace(light, origin, dir, int(stop - start));
            if (t && usable(im,*t,cv::norm(project(h,t->tip))*200,limit,missUnit)) raw.push_back(*t);
        }
    }
    std::stable_sort(raw.begin(), raw.end(), [](const Trace &a, const Trace &b) { return a.support > b.support; });
    for (const auto &a : raw) {
        if (std::any_of(chosen.begin(), chosen.end(), [&](const Trace &b) {
            if (distance(a.origin,b.origin) >= 30 || distance(a.axis,b.axis) >= .09) return false;
            double length = std::min(distance(a.tip,a.origin), distance(b.tip,b.origin));
            double r = std::max(a.width,b.width);
            return distance(a.tip,b.tip) < r || distance(a.origin + a.axis * length, b.origin + b.axis * length) < 2 * r;
        })) continue;
        chosen.push_back(a);
    }
    return chosen;
}

bool sharedAxis(const Trace &a, const Trace &b) {
    if (std::abs(a.axis.dot(b.axis)) < .993) return false;
    Point d = a.origin - b.origin, e = a.tip - b.origin, n = normal(b.axis);
    double x = d.dot(b.axis), y = e.dot(b.axis);
    if (std::max(x,y) < 0 || std::min(x,y) > distance(b.origin,b.tip)) return false;
    return std::abs(d.dot(n)) < 1.6 * b.base && std::abs(e.dot(n)) < 1.8 * b.width;
}

bool shared(const Trace &a, const Traces &traces) {
    return std::any_of(traces.begin(), traces.end(), [&](const Trace &b) { return sharedAxis(a, b); });
}

double maxChannel(cv::Vec3d v) { return std::max({v[0],v[1],v[2]}); }

// Bright and coloured shafts may end inside the frame. Check for a stable
// body colour, a sustained transition, and contrast outside both edges.
bool edgeContact(const cv::Mat3b &src, Trace &a, double unit) {
    auto margin = [&](Point p) { return std::min({p.x,p.y,src.cols-1-p.x,src.rows-1-p.y}); };
    if (a.base - a.width < .65 * unit) {
        if (margin(a.origin) > margin(a.tip)) {
            std::swap(a.origin, a.tip);
            std::swap(a.base, a.width);
            a.axis = -a.axis;
        }
        if (margin(a.origin) > 3 * unit) return false;
    }
    if (a.width < 1.7 * unit || a.width > 6 * unit || margin(a.tip) < 2 * unit) return false;
    double length = distance(a.origin,a.tip);
    auto path = [&](int t) { return a.origin + a.axis * t; };
    Strip map(int(std::ceil(length + 30 * unit)), 3);
    for (int i = 0; i < map.rows; ++i) {
        double r = a.base + (a.width - a.base) * i / length;
        for (int j = -1; j <= 1; ++j)
            map(i,j+1) = cv::Point2f(path(i) + normal(a.axis) * ((r + 1.6 * unit) * j));
    }
    cv::Mat3b samples;
    cv::remap(src, samples, map, {}, cv::INTER_LINEAR);
    int first = int(std::ceil(4 * unit)), last = int(std::floor(length - 22 * unit));
    if (last < first) return false;
    cv::Vec3d centre;
    for (int c = 0; c < 3; ++c) {
        std::vector<int> values;
        for (int i = first; i <= last; ++i) values.push_back(samples(i,1)[c]);
        centre[c] = percentile(values, .5);
    }
    auto error = [&](int i) { return cv::norm(cv::Vec3d(samples(i,1)) - centre, cv::NORM_INF); };
    std::vector<double> errors;
    for (int i = first; i <= last; ++i) errors.push_back(error(i));
    if (percentile(errors, .9) > 26) return false;
    int j = last + 1;
    while (j < map.rows && error(j) <= 39) ++j;
    if (j + 3 >= map.rows || j < std::max(46 * unit, 6 * (a.base + a.width)) || margin(path(j)) < 2 * unit) return false;
    errors = {error(j),error(j+1),error(j+2),error(j+3)};
    if (percentile(errors, .5) < 39) return false;
    int supported = 0, count = 0;
    for (int i = int(std::ceil(2 * unit)); i < j - 3 * unit; ++i) {
        cv::Vec3d p = samples(i,1);
        supported += cv::norm(p - cv::Vec3d(samples(i,0)), cv::NORM_INF) > 32 &&
                     cv::norm(p - cv::Vec3d(samples(i,2)), cv::NORM_INF) > 32;
        ++count;
    }
    if (supported < .55 * count) return false;
    bool rim = maxChannel(samples(j+3,1)) < std::min(70., maxChannel(centre) * .5);
    a.tip = path(j) + a.axis * (a.width * (rim ? .72 : -.8));
    return margin(a.tip) >= 0;
}

struct Vote {
    Point xy;
    double gap;
};
std::optional<Trace> segment(const std::vector<Vote> &seq, Point axis, Point n, int dim, double unit) {
    if (seq.size() < 32 * unit) return {};
    double t0 = seq.front().xy.dot(axis), t1 = seq.back().xy.dot(axis);
    if (t1 < t0) { axis = -axis; t0 = -t0; t1 = -t1; }
    if (t1 - t0 < 46 * unit || seq.size() < .46 * (t1 - t0)) return {};
    Points points;
    for (auto v : seq) points.emplace_back(v.xy.dot(axis), v.xy.dot(n));
    auto line = fit(points);
    Point u = axis + n * line.slope;
    u *= 1 / cv::norm(u);
    Point start = axis * t0 + n * line.at(t0), end = axis * t1 + n * line.at(t1);
    // Convert horizontal or vertical gaps to radii normal to the shaft.
    for (size_t i = 0; i < seq.size(); ++i)
        points[i].y = .5 * seq[i].gap * std::abs(dim ? u.x : u.y);
    line = fit(points);
    Points valid;
    for (int pass = 0; pass < 2; ++pass) {
        valid.clear();
        for (auto p : points)
            if (std::abs(p.y - line.at(p.x)) < 1.25 * unit) valid.push_back(p);
        if (valid.size() < .7 * points.size()) return {};
        line = fit(valid);
    }
    double base = line.at(t0), width = line.at(t1);
    if (std::min(base,width) < 1.5 * unit || std::max(base,width) > 12 * unit || std::abs(line.slope) > .09) return {};
    if (base < width) { std::swap(start,end); std::swap(base,width); u = -u; }
    return Trace{start,u,end,width,base,int(valid.size())};
}

Point resizePoint(Point p, double ratio) {
    return (p + Point(.5,.5)) * ratio - Point(.5,.5);
}
void colourTraces(const cv::Mat3b &src, const Matrix &h, double unit, double zoom, Traces &chosen,
                  Cancel cancelled, double limit, double missUnit) {
    const double ratio = std::min({1., 1.4 / unit, 1024. / std::max(src.cols,src.rows)});
    unit *= ratio;
    if (unit < .5) return;
    cv::Mat3b small;
    cv::resize(src, small, {}, ratio, ratio, cv::INTER_AREA);
    cv::GaussianBlur(small, small, {3,3}, .8);
    Mask edges, mask(small.size(), uchar(0));
    cv::Canny(small, edges, 70, 145);
    std::vector<Vote> votes[2];
    for (int dim = 0; dim < 2; ++dim) {
        for (int y = 0; y < (dim ? edges.cols : edges.rows); ++y) {
            int previous = -1;
            for (int x = 0; x < (dim ? edges.rows : edges.cols); ++x) {
                if (!(dim ? edges(x,y) : edges(y,x))) continue;
                int gap = x - previous;
                if (previous >= 0 && gap >= 3 * unit && gap <= 28 * unit) {
                    double mid = previous + gap * .5;
                    Point p = dim ? Point(y,mid) : Point(mid,y);
                    votes[dim].push_back({p,double(gap)});
                    mask(Pixel(p)) = 255;
                }
                previous = x;
            }
        }
    }
    std::vector<cv::Vec2f> lines;
    cv::HoughLines(mask, lines, 1, CV_PI / 720, std::max(36, cvRound(46 * unit)));
    Traces seen;
    for (size_t i = 0; i < std::min<size_t>(100, lines.size()); ++i) {
        check(cancelled);
        const double theta = lines[i][1];
        Point n(std::cos(theta),std::sin(theta)), u = normal(n);
        int dim = std::abs(n.y) > std::abs(n.x);
        std::vector<Vote> seq;
        auto consume = [&] {
            auto t = segment(seq,u,n,dim,unit);
            if (!t || shared(*t,seen) || !edgeContact(small,*t,unit)) return;
            seen.push_back(*t);
            double r = cv::norm(project(h,resizePoint(t->tip,1 / ratio)))*200;
            if (r > limit) {
                auto sensor = *t;
                sensor.origin = resizePoint(t->origin,1/ratio);
                sensor.tip = resizePoint(t->tip,1/ratio);
                sensor.width /= ratio;
                sensor.base /= ratio;
                if (!usable(src,sensor,r,limit,missUnit)) return;
            }
            t->origin = resizePoint(t->origin,zoom / ratio);
            t->tip = resizePoint(t->tip,zoom / ratio);
            t->width *= zoom / ratio;
            t->base *= zoom / ratio;
            if (!shared(*t,chosen)) chosen.push_back(*t);
        };
        for (auto v : votes[dim]) {
            if (std::abs(v.xy.dot(n) - lines[i][0]) >= 1.6) continue;
            if (!seq.empty() && std::abs((v.xy - seq.back().xy).dot(u)) > 13 * unit) {
                consume();
                seq.clear();
            }
            seq.push_back(v);
        }
        consume();
    }
}

std::optional<Point> overlap(const Mask &light, const Trace &t) {
    if (t.base < 4 * t.width) return {};
    for (int sign : {-1,1}) {
        Point lateral = normal(t.axis) * sign;
        Strip map(7,41);
        for (int j = 0; j < map.cols; ++j)
            for (int i = 0; i < map.rows; ++i)
                map(i,j) = cv::Point2f(t.tip + (t.axis * (j * .2 - 5) + lateral * (1.5 + i / 6.)) * t.width);
        Mask values;
        cv::remap(light, values, map, {}, cv::INTER_LINEAR, cv::BORDER_CONSTANT, 255);
        int profile[41];
        for (int j = 0; j < map.cols; ++j) {
            std::vector<int> samples;
            for (int i = 0; i < map.rows; ++i) samples.push_back(values(i,j));
            profile[j] = int(percentile(samples,.5));
        }
        auto first = std::min_element(profile+8,profile+20), second = std::min_element(profile+23,profile+31);
        double gap = .2 * (second - first);
        int floor = std::max(*first,*second);
        if (gap < 1.5 || gap > 3.5 || floor > 35 || *std::max_element(first,second) - floor < 25 ||
            std::min(profile[0],profile[40]) < floor + 60) continue;
        return t.tip + (lateral * .75 - t.axis * gap) * t.width;
    }
    return {};
}

#include "score06_edges.inc"
#include "score06_groups.inc"
#include "score06_strokes.inc"
#include "score06_guides.inc"
#include "score06_nocks.inc"
#include "score06_clearance.inc"
#include "score06_inspect.inc"

Hits detect(const cv::Mat3b &src, const Matrix &h, Cancel cancelled, bool standalone, Face face = {}) {
    const double limit = face.outer + face.margin;
    if (!standalone && !tornPrint(src,h)) return {};
    check(cancelled);
    auto inv = h.inv();
    Point dx = project(inv,{.025,0}) - project(inv,{-.025,0});
    Point dy = project(inv,{0,.025}) - project(inv,{0,-.025});
    const double unit = std::sqrt(std::abs(dx.cross(dy)) / 100);
    if (!std::isfinite(unit) || unit < .5) return {};
    const double zoom = std::min({1280. / std::max(src.rows,src.cols), 2., std::clamp(1.,2 / unit,(10. / 3) / unit)});
    cv::Mat3b raster = src;
    if (zoom != 1) cv::resize(src,raster,{},zoom,zoom,zoom < 1 ? cv::INTER_AREA : cv::INTER_LINEAR);
    Mask light;
    cv::cvtColor(raster,light,cv::COLOR_BGR2GRAY);
    cv::addWeighted(light,.5,brightness(raster),.5,0,light);
    const double radius = face.margin * unit * zoom;
    // Eight pixels is the minimum dark run, including raster rounding.
    const bool narrow = face.margin < 2.5 && cvRound(2 * radius) <= 8;
    Mask sharp;
    if (narrow) sharp = light.clone();
    cv::GaussianBlur(light,light,{5,5},1);
    const double shift = .5 / zoom - .5;
    const auto scaled = h * Matrix(1/zoom,0,shift,0,1/zoom,shift,0,0,1);
    const double missUnit = standalone && face.outer == 200 ? unit : 0.;
    const double searchLimit = standalone ? 200+face.margin : limit;
    auto traces = darkTraces(light,sharp,scaled,cancelled,searchLimit,radius,raster,missUnit*zoom);
    // A constant width at the first scan bin is only an upper bound.
    // Prefer a separately resolved colour pair, retaining the dark trace
    // when it is the only measurement of that shaft.
    Traces unresolved;
    if (standalone) {
        auto split = std::stable_partition(traces.begin(),traces.end(),[](const Trace &t) {
            return t.slenderCore || t.width != firstEdgeRadius || t.base != firstEdgeRadius;
        });
        unresolved.assign(split,traces.end());
        traces.erase(split,traces.end());
    }
    auto darkCount = traces.size();
    colourTraces(src,h,narrow ? unit*face.margin/3 : unit,zoom,traces,cancelled,searchLimit,missUnit);
    for (auto &t : unresolved) {
        if (std::none_of(traces.begin()+darkCount,traces.end(),[&](const Trace &q){return sharedAxis(q,t);})) {
            traces.insert(traces.begin()+darkCount,t);
            ++darkCount;
        }
    }
    if (standalone) traces = refine(raster,scaled,unit*zoom,traces,darkCount,cancelled,face.outer == 200);
    Hits hits;
    Traces evidence;
    for (const auto &t : traces) {
        check(cancelled);
        auto other = overlap(light,t);
        if (other && std::any_of(traces.begin(),traces.end(),[&](const Trace &q) {
            return &t != &q && distance(*other,q.tip) < q.width;
        })) other.reset();
        auto add = [&](Point tip, bool primary) {
            Point mm = project(h,resizePoint(tip,1 / zoom)) * 200;
            bool unsure = t.uncertain || other.has_value();
            Hit hit{mm, unsure ? 5. : 3.5, unsure};
            if (standalone) divider(src,inv,hit);
            else hit.ringOffset = colourOffset(src,inv,mm);
            if (cv::norm(mm)-hit.ringOffset > (standalone ? 203. : limit)+1e-7) {
                if (!standalone || (!t.backstop && cv::norm(mm)>207 &&
                    (!primary || !usable(raster,t,cv::norm(mm),searchLimit,missUnit*zoom)))) return;
                hit.uncertain = true;
            }
            if (standalone) evidence.push_back({resizePoint(t.origin,1/zoom),t.axis,resizePoint(tip,1/zoom),
                                                 t.width/zoom,t.base/zoom,t.support,hit.uncertain});
            for (auto &previous : hits)
                if (distance(previous.mm,mm) < 6) previous.uncertain = hit.uncertain = true;
            hits.push_back(hit);
        };
        add(t.tip,true);
        if (other) add(*other,false);
    }
    if (standalone) Inspection{src,h,inv,unit,hits,evidence,{},cancelled}.run(face);
    return hits;
}
} // namespace shafts
