// Single-photo print visibility, in a rectified raster at two pixels per mm.
using Pixel = cv::Point;
using Gray = cv::Mat1f;
using Mask = cv::Mat1b;
using Points = std::vector<Point>;
using Range = std::array<int, 2>;

int grade(double radius) {
    for (int i = 1; i <= 10; i++)
        if (radius <= 20 * i + 3 + 1e-7) return 11 - i;
    return 0;
}
struct Hit {
    Point mm;
    double tolerance = 5;
    bool uncertain = false, nearby = false;
    double ringOffset = 0;
    int spot = -1;
    int score() const { return grade(cv::norm(mm) - ringOffset); }
    Range range() const {
        double r = cv::norm(mm) - ringOffset;
        return {grade(r + tolerance), grade(std::max(0., r - tolerance))};
    }
};
using Hits = std::vector<Hit>;
struct Answer {
    Hits proposals, pending;
    bool damage = false;
};

bool clearOf(const Hits &hits, Point mm, double separation = 10, const Hit *except = nullptr) {
    for (const auto &hit : hits)
        if (&hit != except && distance(hit.mm, mm) < separation) return false;
    return true;
}
void removeOverlaps(Answer &a) {
    auto &p = a.pending;
    p.erase(std::remove_if(p.begin(), p.end(), [&](const Hit &h) { return !clearOf(a.proposals, h.mm); }),
            p.end());
}
Point medianPoint(const Points &samples) {
    std::vector<double> x, y;
    for (auto p : samples) {
        x.push_back(p.x);
        y.push_back(p.y);
    }
    return {percentile(x, .5), percentile(y, .5)};
}
cv::Rect window(Pixel p, int r = 20) {
    return {p.x - r, p.y - r, 2 * r + 1, 2 * r + 1};
}
Mask ellipse(int k) {
    return cv::getStructuringElement(cv::MORPH_ELLIPSE, {k, k});
}
Gray depthOf(const Mask &mask, int k = 5) {
    Gray d;
    cv::distanceTransform(mask, d, cv::DIST_L2, k);
    return d;
}
Gray blur(const Gray &src, double sigma, int k = 0) {
    Gray dst;
    cv::GaussianBlur(src, dst, {k, k}, sigma);
    return dst;
}
double peak(const Gray &src, Pixel *p = nullptr, const Mask &mask = {}) {
    double value;
    cv::minMaxLoc(src, nullptr, &value, nullptr, p, mask);
    return value;
}
std::vector<float> sample(const Gray &src, const Mask &mask) {
    std::vector<float> values;
    for (int y = 0; y < src.rows; y++)
        for (int x = 0; x < src.cols; x++)
            if (mask(y, x)) values.push_back(src(y, x));
    return values;
}
double middle(const Gray &src, const Mask &mask) {
    auto values = sample(src, mask);
    return percentile(values, .5);
}
double deviation(const Gray &src) {
    cv::Scalar mean, stddev;
    cv::meanStdDev(src, mean, stddev);
    return stddev[0];
}
double islandArea(const Gray &patch, double level) {
    Mask mask = patch < level;
    cv::morphologyEx(mask, mask, cv::MORPH_OPEN, ellipse(5));
    cv::Mat1i labels, stats;
    cv::Mat centroids;
    cv::connectedComponentsWithStats(mask, labels, stats, centroids);
    int k = labels(20, 20);
    if (!k || !stats(k, 0) || !stats(k, 1) || stats(k, 0) + stats(k, 2) == patch.cols ||
        stats(k, 1) + stats(k, 3) == patch.rows)
        return 0;
    return stats(k, 4) / 4.;
}
bool samePatch(const Gray &src, Point a, Point b, double level) {
    Pixel u = cell(a), v = cell(b);
    auto roi = cv::Rect(Pixel(std::min(u.x, v.x) - 12, std::min(u.y, v.y) - 12),
                        Pixel(std::max(u.x, v.x) + 13, std::max(u.y, v.y) + 13));
    cv::Mat1i labels;
    cv::connectedComponents(src(roi) < level, labels);
    int id = labels(u - roi.tl());
    return id && id == labels(v - roi.tl());
}

struct Print {
    Cancel cancelled;
    Gray radius{cv::Size(side, side)}, light, border, field, contrast;
    Mask band{cv::Size(side, side)}, core, rim, around;
    cv::Mat3b raster, hsv;
    float dark = 0;
    double black = 0;
    explicit Print(Cancel flag) : cancelled(flag) {}
    static Point mm(Point p) { return (p - Point(half, half)) * .5; }
    Gray radial(int extent) const { return radius(window({half, half}, extent)); }

    bool prepare(const cv::Mat &src, const Matrix &h) {
        auto warp = grid * h;
        cv::warpPerspective(src, raster, warp, {side, side});
        cv::cvtColor(raster, hsv, cv::COLOR_BGR2HSV);
        Mask valid;
        cv::warpPerspective(Mask(src.size(), uchar(1)), valid, warp, {side, side}, cv::INTER_NEAREST);
        Mask value = brightness(raster);
        std::vector<int> pixels[5];
        for (int y = 0; y < side; y++)
            for (int x = 0; x < side; x++) {
                float r = radius(y, x) = float(std::hypot(x - half, y - half) * .5);
                int k = band(y, x) = uchar(std::min(4, int(r / 40)));
                if (valid(y, x) && r <= 200) pixels[k].push_back(value(y, x));
            }
        std::vector<float> inks;
        for (auto &inkPixels : pixels) {
            if (inkPixels.size() < 100) return false;
            double level = percentile(inkPixels, .65);
            if (inks.size() == 3) black = level;
            inks.push_back(float(level));
        }
        float ref = float(percentile(inks, .5));
        if (ref < 30) return false;
        dark = float(black) / ref;
        light.create(side, side);
        for (int y = 0; y < side; y++)
            for (int x = 0; x < side; x++)
                light(y, x) = value(y, x) / ref;
        border = depthOf(valid, 3) * .5;
        auto r = radial(20);
        core = r < 3;
        rim = (r >= 2.5) & (r < 4);
        around = (radial(30) > 5) & (radial(30) <= 15);
        Gray disk, surround;
        Mask(r <= 3).convertTo(disk, CV_32F);
        Mask((r > 3) & (r <= 5)).convertTo(surround, CV_32F);
        contrast = surround / cv::sum(surround)[0] - disk / cv::sum(disk)[0];
        return true;
    }

    Gray layer(const Gray &tone, float threshold, bool compact) const {
        check(cancelled);
        Mask mask = (tone < threshold) & (border > 0);
        cv::morphologyEx(mask, mask, cv::MORPH_OPEN, ellipse(threshold < .32f ? 5 : 7));
        auto depth = depthOf(mask);
        cv::Mat1i labels, stats;
        cv::Mat centroids;
        cv::connectedComponentsWithStats(mask, labels, stats, centroids);
        Gray result(side, side, 0.f);
        std::array<int32_t, 2048> xs, ys;
        std::array<double, 8192> arcs;
        int n = 0;
        auto delta = offsets(compact);
        auto flush = [&] {
            check(cancelled);
            if (visibility_arcs(mask.data, side, side, xs.data(), ys.data(), n, delta.data(), arcs.data()))
                throw std::runtime_error("Invalid visibility samples");
            for (int i = 0; i < n; i++) {
                double visibility =
                    .35 * arcs[i] + .30 * arcs[n + i] + .20 * arcs[2 * n + i] + .15 * arcs[3 * n + i];
                result(ys[i], xs[i]) = float(visibility - .075f * std::abs(depth(ys[i], xs[i]) * .5f - 3.1f));
            }
            n = 0;
        };
        for (int y = 0; y < side; y++)
            for (int x = 0; x < side; x++) {
                float d = depth(y, x);
                if (d < 3.6f || d > 10 || radius(y, x) >= 203 || border(y, x) <= 15 ||
                    stats(labels(y, x), 4) <= 800)
                    continue;
                xs[n] = x;
                ys[n++] = y;
                if (n == 2048) flush();
            }
        if (n) flush();
        return result;
    }

    Gray evidence(const Gray &tone, float inkLevel, bool compact, bool onBlack = false) const {
        std::set<float> levels = {inkLevel * .4f, inkLevel * .5f, inkLevel * .6f, .32f, .45f,
                                  .58f,           .70f,           .75f,           .80f, .85f};
        if (onBlack) levels = {inkLevel * .50f, inkLevel * .60f, inkLevel * .70f, inkLevel * .80f};
        Gray local(side, side, 0.f), first = local.clone(), second = local.clone(), third = local.clone(),
                                     near, tmp;
        auto kernel = ellipse(onBlack ? 5 : 7);
        for (float level : levels) {
            Gray f = layer(tone, level, compact);
            cv::max(cv::Mat(local), f, local);
            cv::dilate(f, near, kernel);
            cv::min(cv::Mat(near), second, tmp);
            cv::max(cv::Mat(third), tmp, third);
            cv::min(cv::Mat(near), first, tmp);
            cv::max(cv::Mat(second), tmp, second);
            cv::max(cv::Mat(first), near, first);
        }
        for (int i = 0; i < side * side; i++) {
            float a = local(i);
            local(i) = onBlack ? (band(i) == 3 ? .50f * a + .25f * (first(i) + second(i)) : 0)
                               : (a > .42f ? .5f * second(i) + .25f * third(i) + .25f * a : 0);
        }
        return local;
    }

    Gray consensus() const {
        Gray a, b, c, tone;
        cv::pow(light, .75, tone);
        a = evidence(tone, std::pow(dark, .75f), true);
        b = evidence(light, dark, true);
        cv::pow(light, 1.25, tone);
        c = evidence(tone, std::pow(dark, 1.25f), true);
        for (int i = 0; i < side * side; i++)
            a(i) = std::max(std::min(a(i), b(i)), std::min(std::max(a(i), b(i)), c(i)));
        return a;
    }

    bool isolated(const Gray &patch) const {
        double a = islandArea(patch, .50);
        if (a > 0 && a < 9 * CV_PI) {
            double b = islandArea(patch, .32);
            if (b > 0 && b < 4 * CV_PI) return true;
        }
        if (middle(patch, core) >= .05) return false;
        a = islandArea(patch, .58);
        return a >= 12 && a < 90 && islandArea(patch, .32) >= .60 * a;
    }
    double context(Point centre, float strength, float support, bool compact, float fine) const {
        Pixel p = centre;
        Gray patch = light(window(p)).clone();
        double covered = cv::countNonZero(patch < .75) / double(patch.total());
        if (covered < .25 || (cv::norm(mm(centre)) > 180 && covered > .5) || isolated(patch)) return 0;
        Gray laplace;
        cv::Laplacian(blur(patch, .65, 3), laplace, CV_32F);
        double texture = deviation(laplace(window({20, 20}, 10)));
        double inside =
            cv::countNonZero(core & (patch < (compact ? .4f * dark : .15f))) / double(cv::countNonZero(core));
        if (compact) {
            if (texture < .07 || (inside < .125 && light(p) > .25f * dark)) return 0;
        } else if (texture < .035 || (covered > .50 && support < .40f && texture < .10))
            return 0;
        if (strength < (compact ? .60f : .65f)) {
            if (inside < .5 || texture < .085) return 0;
            bool narrow = compact && texture >= .12 && fine >= .30f;
            if (support < (compact ? .25f : .40f) && !narrow) return 0;
        }
        return covered >= 2. / 3 ? 5 : 3.5;
    }
    bool obscured(Pixel p, bool compact = true) const {
        Gray patch = light(window(p, 26)), centre = light(window(p));
        float floor = compact ? std::min(.03f, .1f * dark) : .03f;
        if (cv::countNonZero(centre < .06) * 3 > cv::countNonZero(centre < .75) * 2) floor = .06f;
        Gray clipped;
        cv::boxFilter(patch < floor, clipped, CV_32F, {41, 41});
        return peak(clipped(window({26, 26}, 6))) > 85;
    }

    Answer select(const Gray &f, bool compact) const {
        Gray base = blur(f, 3.5), fine = compact ? blur(f, 2) : Gray(), smooth = compact ? blur(f, 5) : base;
        struct Candidate {
            Pixel p;
            float support;
            bool weak;
        };
        std::vector<Candidate> sorted;
        for (int y = 0; y < side; y++)
            for (int x = 0; x < side; x++) {
                float s = f(y, x);
                if (s <= .5f || (!compact && s < .60f)) continue;
                float support = smooth(y, x);
                if (compact) {
                    support *= std::exp(-std::max(2 * light(y, x) / std::max(.05f, dark) - 1, 0.f));
                    support *= std::min(1.f, s / .6f);
                }
                sorted.push_back({{x, y}, support, !compact && s < .65f});
            }
        std::stable_sort(sorted.begin(), sorted.end(), [](auto &a, auto &b) {
            return a.weak == b.weak ? a.support > b.support : a.weak < b.weak;
        });
        Answer a;
        Hits hidden;
        Mask blocked(side, side, uchar(0));
        for (auto c : sorted) {
            Pixel p = c.p;
            if (blocked(p)) continue;
            check(cancelled);
            Point sum;
            double total = 0;
            for (int y = -4; y <= 4; y++)
                for (int x = -4; x <= 4; x++) {
                    Pixel q = p + Pixel(x, y);
                    if (x * x + y * y > 16 || f(q) <= .5f) continue;
                    float w = std::exp((f(q) - f(p)) / .1f);
                    sum += Point(q) * w;
                    total += w;
                }
            Point centre = sum * (1 / total);
            Pixel u = centre;
            double tol = context(centre, f(p), base(u), compact, compact ? fine(u) : 0);
            Hit hit{mm(centre), tol ? tol : 5};
            bool keep = tol && a.proposals.size() + hidden.size() < 6;
            if (keep)
                (obscured(u, compact) ? hidden : a.proposals).push_back(hit);
            else if (f(p) >= .6f && clearOf(a.proposals, hit.mm) && clearOf(hidden, hit.mm))
                a.pending.push_back(hit);
            int r = keep ? 20 : 12;
            for (int y = 1 - r; y < r; y++)
                for (int x = 1 - r; x < r; x++)
                    if (x * x + y * y < r * r) blocked(p + Pixel(x, y)) = 1;
        }
        a.pending.insert(a.pending.begin(), hidden.begin(), hidden.end());
        return a;
    }

    bool supported(Pixel p, bool coarse = false) const {
        int total = 0, n = 0, ok = 0;
        for (int y = -30; y <= 30; y++)
            for (int x = -30; x <= 30; x++) {
                if (!around(y + 30, x + 30)) continue;
                total++;
                Pixel q = p + Pixel(x, y);
                if (border(q) <= 0) continue;
                n++;
                auto bgr = raster(q);
                int high = hsv(q)[2];
                bool neutral = band(p) == 3 && band(q) == 3 &&
                               std::min({bgr[0], bgr[1], bgr[2]}) >= .55 * high && high > .5 * black &&
                               high < 1.5 * black;
                ok += ink(hsv(q), band(q)) || neutral;
            }
        return n >= .9 * total && double(ok) / n >= (coarse && band(p) >= 3 ? .85 : .8);
    }

    Gray response(Pixel p, int extent, float level) const {
        Gray patch = light(window(p, extent)) / level, out;
        cv::min(patch, 1., patch);
        cv::matchTemplate(patch, contrast, out, cv::TM_CCORR);
        return out;
    }
    Answer verified(Answer initial) const {
        Mask visible = (light >= std::sqrt(dark)) | ((band == 3) & (light >= .5f * dark)) | (border <= 0);
        cv::dilate(visible, visible, ellipse(3));
        Gray surface;
        visible.convertTo(surface, CV_32F, 1. / 255);
        Answer result;
        initial.proposals.insert(initial.proposals.end(), initial.pending.begin(), initial.pending.end());
        using Peak = std::tuple<double, int, int>;
        std::vector<Peak> candidates;
        auto consume = [&] {
            std::sort(candidates.rbegin(), candidates.rend());
            for (auto [s, x, y] : candidates) {
                Pixel p(x, y);
                Hit hit{mm(p), 3.5};
                if (!supported(p, true) || !clearOf(result.proposals, hit.mm)) continue;
                bool pending = result.proposals.size() >= 6;
                for (auto &q : result.proposals)
                    if (distance(hit.mm, q.mm) <= 60 && samePatch(surface, hit.mm, q.mm, .5)) pending = true;
                (pending ? result.pending : result.proposals).push_back(hit);
            }
            candidates.clear();
        };
        for (auto &hit : initial.proposals) {
            Pixel p = cell(hit.mm), offset;
            if (peak(field(window(p, 4)), nullptr, radial(4) <= 2) < .75) continue;
            auto out = response(p, 30, .75f);
            out.setTo(0, radial(10) > 5);
            double best = peak(out, &offset);
            Pixel q = p + offset - Pixel(10, 10);
            if (best >= .25 && field(q) >= .6f && radius(q) <= 203) candidates.emplace_back(best, q.x, q.y);
        }
        consume();
        Gray depth = depthOf((light < .25f * dark) & (border > 0)) * .5, maximum;
        cv::dilate(depth, maximum, Mask::ones(21, 21));
        for (int y = 0; y < side; y++)
            for (int x = 0; x < side; x++) {
                float d = depth(y, x);
                if (d != maximum(y, x) || d < 2.5 || d > 5 || band(y, x) != 3 || border(y, x) <= 15) continue;
                auto roi = window({x, y}, 30);
                auto values = sample(light(roi), (band(roi) == 3) & around);
                int count = int(std::count_if(values.begin(), values.end(),
                                              [&](float v) { return v > .5f * dark && v < 1.5f * dark; }));
                if (!values.empty() && count >= .7 * values.size()) candidates.emplace_back(d, x, y);
            }
        consume();
        return result;
    }

    std::optional<Point> supportedCentre(Point xy) const {
        Pixel p = cell(xy);
        if (cv::norm(xy) > 120 || light(p) > .32f) return {};
        auto roi = window(p, 72);
        Points centres;
        for (float level : {.4f, .45f, .5f, .55f}) {
            Mask mask = light(roi) < level;
            Gray depth = depthOf(mask);
            if (depth(72, 72) >= 6) return {};
            cv::Mat1i labels;
            cv::connectedComponents(mask, labels);
            Pixel best;
            int minimum = 4097;
            for (int y = -64; y <= 64; y++)
                for (int x = -64; x <= 64; x++) {
                    int d = x * x + y * y;
                    if (d < minimum && depth(y + 72, x + 72) >= 6 &&
                        labels(y + 72, x + 72) == labels(72, 72)) {
                        minimum = d;
                        best = {x, y};
                    }
                }
            if (minimum <= 4096) centres.push_back(p + best);
        }
        if (centres.size() < 3) return {};
        auto q = medianPoint(centres);
        if (distance(p, q) < 6 ||
            std::count_if(centres.begin(), centres.end(), [q](Point v) { return distance(v, q) <= 4; }) < 3)
            return {};
        return q;
    }

    std::optional<Point> islandCentre(Point xy) const {
        if (dark <= 0 || dark >= 1 || cv::norm(xy) > 120) return {};
        Pixel p = cell(xy);
        float low = std::pow(dark, .85f);
        for (float level : {dark, low})
            if (islandArea(light(window(p)), level) < 18 * CV_PI) return {};
        auto patch = light(window(p, 30));
        Points centres;
        for (float exponent : {.50f, .45f, .40f}) {
            Mask mask = patch < std::pow(dark, exponent);
            Gray depth = depthOf(mask);
            cv::Mat1i labels;
            cv::connectedComponents(mask, labels);
            if (!labels(30, 30)) return {};
            Points group;
            for (int y = -24; y <= 24; y++)
                for (int x = -24; x <= 24; x++) {
                    Pixel t(x + 30, y + 30);
                    if (labels(t) == labels(30, 30) && depth(t) >= 5 && x * x + y * y <= 24 * 24 &&
                        patch(t) >= low) {
                        if (x * x + y * y <= 36) return {};
                        group.push_back(p + Pixel(x, y));
                    }
                }
            if (group.size() < CV_PI * 16) return {};
            centres.push_back(medianPoint(group));
        }
        Point q = medianPoint(centres);
        if (distance(q, p) <= 8) return {};
        for (auto c : centres)
            if (distance(q, c) > 4) return {};
        return q;
    }

    std::optional<Point> boundaryCentre(Point xy) const {
        if (std::abs(std::fmod(cv::norm(xy) + 7, 20.) - 10) > .5) return {};
        Pixel p = cell(xy), best(-1, -1);
        for (float level : {.25f, .50f, .75f}) {
            auto out = response(p, 22, level);
            Pixel offset;
            double s = peak(out, &offset);
            if (s < .30 || s - out(2, 2) < .05 || (best.x >= 0 && best != offset)) return {};
            best = offset;
        }
        return Point(p + best - Pixel(2, 2));
    }

    std::optional<Point> shadowCentre(const Hit &hit) const {
        auto range = hit.range();
        if ((range != Range{8, 9} && range != Range{6, 7}) || dark <= 0 || dark >= 1) return {};
        Pixel p = cell(hit.mm);
        if (light(p) >= dark * .55f) return {};
        auto roi = window(p, 32);
        auto patch = light(roi);
        auto r = radial(32);
        Mask disk = r <= 10;
        int shaded = 0, boundary = 20 * (10 - range[0]);
        for (int y = -20; y <= 20; y++)
            for (int x = -20; x <= 20; x++) {
                Pixel t = p + Pixel(x, y);
                if (x * x + y * y <= 400 && ink(hsv(t), band(t)) && light(t) < std::sqrt(dark) &&
                    std::abs(radius(t) - boundary) > 1)
                    shaded++;
            }
        if (shaded < .2 * cv::countNonZero(disk) ||
            peak(depthOf(patch < std::pow(dark, 1.5f)), nullptr, disk) >= 9)
            return {};
        Points candidates;
        for (float ratio : {.15f, .25f, .35f, .45f, .55f}) {
            Mask mask = patch < dark * ratio;
            if (!mask(32, 32)) continue;
            cv::Mat1i labels;
            cv::connectedComponents(mask, labels);
            auto d = blur(depthOf(mask) * .5, 1, 5);
            d.setTo(0, labels != labels(32, 32));
            Pixel q;
            double value = peak(d, &q, disk);
            if (r(q) < 3 || r(q) > 9 || value < 2.5 || value > 4 || value - peak(d, nullptr, r <= 2) < .25)
                continue;
            candidates.push_back(q + roi.tl());
        }
        if (candidates.size() < 4) return {};
        Point centre = medianPoint(candidates);
        if (std::count_if(candidates.begin(), candidates.end(),
                          [centre](Point q) { return distance(q, centre) <= 3; }) < 4)
            return {};
        return centre;
    }

    void recoverDistinct(Hits &hits) const {
        std::vector<std::pair<Hit *, Hit *>> pairs;
        for (size_t i = 0; i < hits.size(); i++)
            for (size_t j = i + 1; j < hits.size(); j++)
                if (samePatch(light, hits[i].mm, hits[j].mm, .20)) pairs.emplace_back(&hits[i], &hits[j]);
        if (pairs.size() > 1)
            for (auto [a, b] : pairs)
                a->uncertain = b->uncertain = true;
        if (pairs.size() != 1 || hits.size() < 6) return;
        auto [weak, strong] = pairs.front();
        auto support = [&](Hit *h) { return peak(field(window(cell(h->mm), 3))); };
        if (support(weak) > support(strong)) std::swap(weak, strong);
        if (support(weak) > .85 * support(strong)) return;
        auto smooth = blur(field, 2), depth = depthOf(light < .45);
        std::vector<Pixel> candidates;
        for (int y = 0; y < side; y++)
            for (int x = 0; x < side; x++) {
                Pixel p(x, y);
                if (field(p) >= .45f && smooth(p) >= .20f && depth(p) >= 6 && radius(p) <= 120 &&
                    light(p) < dark)
                    candidates.push_back(p);
            }
        auto strength = [&](Pixel p) { return .6f * field(p) + .4f * smooth(p); };
        std::stable_sort(candidates.begin(), candidates.end(),
                         [&](Pixel a, Pixel b) { return strength(a) > strength(b); });
        for (auto p : candidates) {
            Point xy = mm(p);
            if (!clearOf(hits, xy)) continue;
            if (std::any_of(hits.begin(), hits.end(),
                            [&](auto &h) { return samePatch(light, h.mm, xy, .28); }))
                continue;
            if (obscured(p)) continue;
            *weak = Hit{xy};
            return;
        }
        weak->uncertain = true;
    }

    bool divider(const Hit &hit) const {
        int s = hit.score();
        if (hit.uncertain || !s || s % 2 || hit.range() != Range{s - 1, s}) return false;
        int r = 20 * (11 - s);
        if (r + 3 - cv::norm(hit.mm) <= 1) return false;
        double offsets[] = {0, -1, 1, -.5, .5, -1.5, 1.5};
        cv::Mat_<cv::Vec2f> map(7, 26);
        for (int j = 0; j < 26; j++) {
            double a = std::atan2(hit.mm.y, hit.mm.x) + (j < 13 ? -1 : 1) * (4 + .5 * (j % 13)) / r;
            for (int i = 0; i < 7; i++) {
                double d = 2 * (r + offsets[i]);
                map(i, j) = {float(half + d * std::cos(a)), float(half + d * std::sin(a))};
            }
        }
        Gray values;
        cv::remap(light, values, map, cv::noArray(), cv::INTER_LINEAR);
        int good[2]{};
        for (int j = 0; j < 26; j++) {
            float line = values(0, j), sides = std::min(values(1, j), values(2, j));
            bool ok = sides > .5 && line > 0 && line < .9f * sides;
            for (int i = 1; i < 7; i++)
                ok = ok && line < values(i, j);
            good[j / 13] += ok;
        }
        return std::max(good[0], good[1]) >= 12;
    }
    bool inkGap(const Hit &hit) const {
        int s = hit.score();
        if ((s != 8 && s != 6) || hit.range()[1] <= s) return false;
        int r = 20 * (10 - s);
        Point radial = hit.mm * (1 / cv::norm(hit.mm)), tangent(-radial.y, radial.x);
        cv::Mat_<cv::Vec2f> map(8, 9);
        for (int i = 0; i < 8; i++)
            for (int j = 0; j < 9; j++) {
                auto p =
                    Point(half, half) + radial * (2 * r + (i < 4 ? -1 : 1) * (i % 4 + 1)) + tangent * (j - 4);
                map(i, j) = {float(p.x), float(p.y)};
            }
        cv::Mat3b values;
        cv::remap(raster, values, map, cv::noArray(), cv::INTER_LINEAR);
        cv::cvtColor(values, values, cv::COLOR_BGR2HSV);
        int good = 0;
        for (int j = 0; j < 9; j++) {
            bool ok = true;
            for (int i = 0; i < 8; i++)
                if (!ink(values(i, j), r / 40 - (i < 4)) || values(i, j)[2] <= 90) ok = false;
            if (!ok && j >= 3 && j <= 5) return false;
            good += ok;
        }
        return good >= 7;
    }

    struct Split {
        Point centre;
        double saddle;
        int votes;
    };
    std::vector<Split> splits(Pixel p, bool damaged) const {
        auto roi = window(p, 34);
        auto patch = light(roi);
        using Valley = std::pair<Pixel, float>;
        std::array<std::vector<Valley>, 15> levels;
        for (int k = 0; k < 15; k++) {
            double ratio = damaged ? .6 + k * (.7 / 14) : .25 + k * (.35 / 14);
            auto d = blur(depthOf(patch < double(dark) * ratio) * .5, .65, 3);
            Gray maximum;
            cv::dilate(d, maximum, Mask::ones(5, 5));
            std::vector<Pixel> peaks;
            Pixel first(-1, -1);
            for (int y = 0; y < patch.rows; y++)
                for (int x = 0; x < patch.cols; x++) {
                    Pixel q(x, y);
                    if (d(q) != maximum(q) || d(q) <= 1.3f || d(q) >= 4.5f) continue;
                    peaks.push_back(q);
                    if (distance(q, {34, 34}) <= 8 && (first.x < 0 || d(q) > d(first))) first = q;
                }
            if (first.x < 0) continue;
            for (Pixel second : peaks) {
                double gap = distance(first, second);
                if (gap < 10 || gap >= 20) continue;
                cv::Mat_<cv::Vec2f> map(1, 30);
                for (int j = 0; j < 30; j++) {
                    auto t = Point(first) + Point(second - first) * (j / 29.);
                    map(0, j) = {float(t.x), float(t.y)};
                }
                Gray profile;
                cv::remap(d, profile, map, cv::noArray(), cv::INTER_LINEAR);
                double low;
                cv::minMaxLoc(profile, &low, nullptr);
                float saddle = float(low) / std::min(profile(0), profile(29));
                if (saddle >= .20f && saddle <= .95f) levels[k].emplace_back(second, saddle);
            }
        }
        std::vector<Split> result;
        for (auto &level : levels)
            for (auto &item : level) {
                Points centres;
                std::vector<float> saddles;
                for (auto &others : levels) {
                    auto gap = [&](auto &q) { return distance(q.first, item.first); };
                    auto best = std::min_element(others.begin(), others.end(),
                                                 [&](auto &a, auto &b) { return gap(a) < gap(b); });
                    if (best == others.end() || gap(*best) > (damaged ? 4 : 3)) continue;
                    centres.push_back(best->first + roi.tl());
                    saddles.push_back(best->second);
                }
                if (centres.size() >= (damaged ? 7u : 5u))
                    result.push_back({medianPoint(centres), percentile(saddles, .5), int(centres.size())});
            }
        return result;
    }

    void nearby(Answer &a, bool revised) const {
        auto &hits = a.proposals;
        if (hits.size() >= 6) return;
        std::array<bool, 6> grouped{};
        if (revised)
            for (size_t i = 0; i < hits.size(); i++)
                for (size_t j = 0; j < i; j++)
                    if (distance(hits[i].mm, hits[j].mm) < 10) grouped[i] = grouped[j] = true;
        using Rank = std::tuple<bool, bool, int, double>;
        using Hint = std::tuple<Rank, double, double>;
        std::vector<Hint> candidates;
        for (size_t i = 0; i < hits.size(); i++)
            if (!grouped[i]) {
                Pixel p = cell(hits[i].mm);
                std::optional<Hint> best;
                for (auto [q, s, v] : splits(p, false)) {
                    if (distance(q, p) < 8 || distance(q, p) >= 20) continue;
                    bool visible =
                        cv::countNonZero((light(window(q)) > .50) & rim) * 3 >= cv::countNonZero(rim);
                    bool sharp = s <= .55 || (s <= .60 && v == 15);
                    if (!sharp && (s > .90 || !visible || v < 6)) continue;
                    Rank rank{visible, sharp, v, -s};
                    if (!best || rank > std::get<0>(*best)) best = Hint{rank, q.x, q.y};
                }
                if (best) candidates.push_back(*best);
            }
        std::sort(candidates.rbegin(), candidates.rend());
        for (auto [rank, x, y] : candidates) {
            Point p(x, y);
            Hit h{mm(p), 5, false, true};
            if (cv::norm(h.mm) > 203 || obscured(p) || h.score() == 0) continue;
            bool ok = true;
            for (size_t i = 0; i < hits.size(); i++)
                if (distance(h.mm, hits[i].mm) < (grouped[i] ? 10 : 4)) ok = false;
            if (!ok) continue;
            hits.push_back(h);
            auto &pending = a.pending;
            pending.erase(std::remove_if(pending.begin(), pending.end(),
                                         [&](auto &q) { return distance(q.mm, h.mm) < 10; }),
                          pending.end());
            if (hits.size() == 6) break;
        }
    }

#include "score06_damage.inc"

    Answer evaluate(const cv::Mat &src, const Matrix &h, bool outer, bool compact, bool detail) {
        if (!prepare(src, h)) return {};
        Mask centre = (radius < 40) & (border > 0);
        bool crowded = cv::countNonZero((light < std::sqrt(dark)) & centre) > .30 * cv::countNonZero(centre);
        bool useConsensus = compact && (outer || crowded) && detail;
        field = useConsensus ? consensus() : evidence(light, dark, false);
        Answer result = select(field, useConsensus);
        if (outer && !detail) return verified(std::move(result));
        auto &hits = result.proposals;
        for (auto it = hits.begin(); it != hits.end();) {
            Pixel p = cell(it->mm);
            if (band(p) >= 3 && !supported(p)) {
                result.pending.push_back(*it);
                it = hits.erase(it);
            } else
                ++it;
        }
        if (useConsensus || outer) recoverDistinct(hits);
        if (std::none_of(hits.begin(), hits.end(), [](auto &h) { return h.uncertain; }))
            for (auto &hit : hits) {
                auto pos = supportedCentre(hit.mm);
                if (!pos) pos = islandCentre(hit.mm);
                if (!pos) pos = boundaryCentre(hit.mm);
                if (!pos || obscured(*pos)) pos = detail ? shadowCentre(hit) : std::nullopt;
                if (pos && clearOf(hits, mm(*pos), 10, &hit)) hit.mm = mm(*pos);
            }
        removeOverlaps(result);
        if (hits.size() < 6 && dark > 0) {
            auto blackMarks = select(evidence(light, dark, false, true), false);
            for (auto &hit : blackMarks.proposals) {
                Pixel p = cell(hit.mm);
                if (middle(light(window(p)), core) >= .3f * dark || !supported(p) || !clearOf(hits, hit.mm))
                    continue;
                hits.push_back(hit);
                removeOverlaps(result);
                if (hits.size() == 6) break;
            }
        }
        for (auto &hit : hits) {
            if (divider(hit))
                hit.tolerance = 1;
            else if (inkGap(hit))
                hit.tolerance = 0;
        }
        bool revised = detail && damageReview(result);
        if (result.damage) removeOverlaps(result);
        nearby(result, revised);
        return result;
    }
};

bool enoughDetail(const Matrix &h) {
    auto inv = h.inv();
    Point centre = project(inv, {0, 0});
    auto a = project(inv, {.05, 0}) - centre, b = project(inv, {0, .05}) - centre;
    cv::Mat1d values;
    cv::SVD::compute(cv::Matx22d(a.x, a.y, b.x, b.y) * .1, values);
    return values(1) >= scale;
}
