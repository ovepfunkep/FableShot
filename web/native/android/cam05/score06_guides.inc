// Colour-edge pairs in the camera plane, scaled to nominal millimetres.
// A partial guide may corroborate a crossing, never create a hit on its own.
struct Guide {
    Point origin, tip, axis;
    double quality;
    bool dark = false;
};
using Guides = std::vector<Guide>;
struct EdgePair {
    Point centre, axis, normal;
    double span, halfWidth;
};

std::vector<EdgePair> edgePairs(const Image &im, const Matrix &h, double unit, Cancel cancelled) {
    auto detector = cv::createLineSegmentDetector(cv::LSD_REFINE_STD);
    struct Side {
        Point a, b, axis;
        double length;
    };
    std::vector<Side> lines;
    for (int channel = 0; channel < 3; ++channel) {
        check(cancelled);
        Mask layer;
        cv::extractChannel(im, layer, channel);
        std::vector<cv::Vec4f> segments;
        detector->detect(layer, segments);
        for (auto v : segments) {
            Point a(v[0], v[1]), b(v[2], v[3]);
            double length = distance(a, b) / unit;
            if (length <= 16) continue;
            if (length < 45) {
                double x = radialDistance(h, a), y = radialDistance(h, b);
                if (std::abs(x - y) <= 4 && std::abs(std::fmod((x + y) * .5, 20.) - 10) >= 6) continue;
            }
            lines.push_back({a / unit, b / unit, direction(b - a), length});
        }
    }
    std::stable_sort(lines.begin(), lines.end(), [](auto &a, auto &b) { return a.length > b.length; });
    if (lines.size() > 640) lines.resize(640);
    std::vector<EdgePair> pairs, taken, result;
    for (size_t i = 0; i < lines.size(); ++i) {
        const auto &s = lines[i];
        Point v = s.axis, n = across(v);
        for (size_t j = i + 1; j < lines.size(); ++j) {
            const auto &q = lines[j];
            if (std::abs(v.dot(q.axis)) <= .997) continue;
            Point a = q.a - s.a, b = q.b - s.a;
            double x = a.dot(v), y = b.dot(v), start = std::max(std::min(x, y), 0.);
            double stop = std::min(std::max(x, y), s.length);
            if (stop - start < 16) continue;
            double slope = (b - a).dot(n) / (y - x), offset = a.dot(n) - slope * x;
            double left = offset + start * slope, right = offset + stop * slope;
            if (left * right <= 0 || std::min(std::abs(left), std::abs(right)) < 3 ||
                std::max(std::abs(left), std::abs(right)) > 12)
                continue;
            double halfWidth = .25 * (left + right);
            pairs.push_back({s.a + .5 * (start + stop) * v + halfWidth * n, direction(v + .5 * slope * n), n,
                             stop - start, std::abs(halfWidth)});
        }
    }
    std::stable_sort(pairs.begin(), pairs.end(), [](auto &a, auto &b) { return a.span > b.span; });
    for (const auto &p : pairs) {
        if (std::any_of(taken.begin(), taken.end(), [&](const EdgePair &q) {
                return std::abs(p.axis.dot(q.axis)) > .9997 &&
                       std::abs((q.centre - p.centre).dot(p.normal)) < 1.6;
            }))
            continue;
        taken.push_back(p);
        if (p.halfWidth <= 4) result.push_back(p);
        if (taken.size() >= 70) break;
    }
    return result;
}

double minimumChannel(cv::Vec3b p) { return std::min({p[0], p[1], p[2]}); }
double gradient(const Image &strip, int i, int start, int count, int span) {
    double g = 0;
    for (int j = start; j < start + count; ++j) g = std::max(g, difference(strip(i, j), strip(i, j + span)));
    return g;
}

struct GuideStrip {
    const Matrix &h;
    double unit;
    EdgePair pair;
    Point axis;
    Image strip;
    Colours core;
    Values light, runs{0};
    std::vector<bool> valid;
    static constexpr int midRow = 400, rows = 801;
    Point at(double i) const { return (pair.centre + (i - midRow) * axis) * unit; }
    GuideStrip(const Image &im, const Matrix &matrix, double scaleUnit, EdgePair p, int sign)
        : h(matrix), unit(scaleUnit), pair(p), axis(sign * p.axis) {
        // Keep the cross-section orientation fixed while reversing the row order.
        strip =
            sample(im, rows, 25, [&](int i, int j) { return at(i) + (j - 12) * unit * across(pair.axis); });
        for (int i = 0; i < rows; ++i) {
            Point xy = at(i);
            valid.push_back(xy.x >= 1 && xy.y >= 1 && xy.x < im.cols - 1 && xy.y < im.rows - 1);
            core.push_back(centreColour(strip, i, 12));
            light.push_back(maxChannel(core.back()));
        }
        for (int i = 0; i < rows; ++i) {
            double strength = std::min({gradient(strip, i, 4, 6, 4), gradient(strip, i, 11, 6, 4),
                                        difference(strip(i, 4), core[i]), difference(strip(i, 20), core[i])});
            double jitter = difference(core[(i + 1) % rows], core[(i + rows - 1) % rows]);
            double weight = std::clamp((strength - 8) / 42, 0., 1.) * std::clamp((48 - jitter) / 30, 0., 1.);
            runs.push_back(runs.back() + (valid[i] ? weight : 0));
        }
    }
    double white(int a, int b) const {
        Values v;
        for (int i = a; i < b; ++i)
            for (int j = 11; j <= 13; ++j) v.push_back(minimumChannel(strip(i, j)));
        return median(v);
    }
    void whiteEnd(Guides &out) const {
        int near = midRow + cvRound(pair.span / 2);
        if (pair.span < 30 || near + 22 >= rows) return;
        auto step = [&](int i) { return light[i + 2] - light[i - 2]; };
        int k = near - 5;
        for (int i = near - 4; i <= near + 16; ++i)
            if (step(i) > step(k)) k = i;
        if (step(k) < 80 || !valid[k + 5] || white(k + 1, k + 5) < 135) return;
        Point tip = at(k - pair.halfWidth), xy = paper(h, tip);
        if (cv::norm(xy) <= 165 || std::max(std::abs(xy.x), std::abs(xy.y)) > 203) return;
        for (int j : {4, 20}) {
            Values flank, contrast;
            for (int i = k - 28; i < k - 6; ++i) {
                flank.push_back(minimumChannel(strip(i, j)));
                contrast.push_back(flank.back() - light[i]);
            }
            if (median(flank) < 125 || median(contrast) < 70) return;
        }
        int start = 0, gaps = 0, dark = 0;
        for (int i = 0; i < k - 4; ++i) {
            if (valid[i] && light[i] < 100) {
                ++dark;
                gaps = 0;
            } else if (++gaps >= 3) {
                start = i + 1;
                dark = 0;
            }
        }
        if (k - start < 55 || !valid[start] || dark < .9 * (k - 4 - start)) return;
        if (valid[std::max(0, start - 8)]) {
            int count = 0;
            for (int i = start; i < k - 6; ++i)
                count += std::min(maxChannel(strip(i, 4)), maxChannel(strip(i, 20))) - light[i] > 70;
            if (k - start < 120 || count < 60) return;
        }
        out.push_back({at(start), tip, axis, 2, true});
    }
    void clippedEnd(const Traces &traces, Guides &out) const {
        if (pair.span >= 45 || !valid[midRow] || valid[midRow - 45]) return;
        int first = midRow;
        while (valid[first - 1]) --first;
        if (std::none_of(traces.begin(), traces.end(), [&](const Trace &t) {
                double ratio = pair.halfWidth * unit / t.width, d = distance(at(midRow), t.tip) / unit;
                return t.axis.dot(axis) > .99 && ratio > .65 && ratio < 1.5 && d > 15 && d < 100;
            }))
            return;
        Values intensity, contrast;
        int end = first;
        for (; end < midRow + 55; ++end) {
            double v = std::max(
                {maxChannel(strip(end, 11)), maxChannel(strip(end, 12)), maxChannel(strip(end, 13))});
            if (end >= midRow && v > 85) break;
            intensity.push_back(v);
            contrast.push_back(std::min(maxChannel(strip(end, 5)), maxChannel(strip(end, 19))) - v);
        }
        if (end >= midRow + 55 || end - first < 30 || end - midRow < 10 || !valid[end + 10] ||
            percentile(intensity, .9) > 50 || white(end + 2, end + 10) < 130 ||
            std::count_if(contrast.begin(), contrast.end(), [](double c) { return c > 55; }) < 8 ||
            high(contrast, end - first - 5, end - first) < 90)
            return;
        Point tip = at(end - pair.halfWidth);
        double r = radialDistance(h, tip);
        if (r > 165 && r <= 203) out.push_back({at(first), tip, axis, 1});
    }
    bool whiteRim(int end, double r) const {
        Values flanks;
        for (int j : {4, 20}) {
            Values sideLight, contrast;
            for (int i = end - 24; i < end - 5; ++i) {
                sideLight.push_back(maxChannel(strip(i, j)));
                contrast.push_back(sideLight.back() - light[i]);
            }
            if (median(contrast) < 10) return false;
            flanks.push_back(median(sideLight));
        }
        // Check for a previously distinct core disappearing into broad shade.
        if (mid(light, end - 24, end - 5) > 85) {
            Values rear, nearContrast;
            for (int i = end - 40; i < end - 24; ++i)
                rear.push_back(std::min(difference(strip(i, 7), core[i]), difference(strip(i, 17), core[i])));
            for (int i = end - 12; i < end - 2; ++i)
                nearContrast.push_back(std::max(difference(strip(i, 7), core[i]),
                                                difference(strip(i, 17), core[i])));
            if (median(rear) > 30 && median(nearContrast) < 12) return false;
        }
        if (r > 165) {
            double change = 0, spread = 0;
            for (int j = 0; j < 3; ++j) {
                Values v;
                for (int i = end - 5; i < end + 5; ++i) {
                    if (i > end - 5) change = std::max(change, std::abs(core[i][j] - core[i - 1][j]));
                    v.push_back(core[i][j]);
                }
                spread = std::max(spread, high(v, 0, 10) - low(v, 0, 10));
            }
            if (change < .3 * spread) return false;
        }
        double bg = mean(light, end + 5, end + 10);
        return r <= 200 || (bg >= 130 && std::max(flanks[0], flanks[1]) >= bg - 25);
    }
    void ends(const Traces &traces, Guides &out, Guides &fragments) const {
        int begin = int(midRow - pair.span * .45), first = midRow + int(.38 * pair.span);
        if (begin < 0 || first >= rows - 15) return;
        clippedEnd(traces, out);
        whiteEnd(out);
        double best = 0, support = 0, body = 0, after = 0, jump = 0, density = 0;
        int end = 0;
        for (int j = first; j < rows - 15; ++j) {
            double b = (runs[j - 3] - runs[j - 26]) / 23, a = (runs[j + 14] - runs[j + 4]) / 10;
            double step = difference(core[j - 3], core[j + 3]), sum = runs[j] - runs[begin],
                   d = sum / (j - begin);
            if (a > .4 || d < .45 || step < 21 || !valid[j + 12] ||
                (b < .48 && (b < .30 || d < .70 || a > .15 || step < 32)))
                continue;
            double merit = b - a + .35 * std::min(step / 70, 1.) + .015 * sum - .013 * (j - begin - sum);
            if (merit > best) {
                best = merit;
                end = j;
                body = b;
                after = a;
                jump = step;
                support = sum;
                density = d;
            }
        }
        if (best < 1) return;
        auto tip = at(end - pair.halfWidth);
        double r = radialDistance(h, tip), quality = density + body - after;
        if (r < 200 && support > 28 && body > .5 && after < .12 && jump > 65)
            fragments.push_back({at(begin), tip, axis, quality});
        if (density < .70 || after > .28 || jump < 28) return;
        int prior = 0, rear = begin;
        while (prior < begin && !valid[prior]) ++prior;
        if (begin - prior >= 20 && runs[begin] - runs[prior] < .25 * (begin - prior)) return;
        if (support < 40) {
            if (prior == begin || support < 20 || body < .8 || after > .15) return;
            rear = prior;
            if (runs[end] - runs[rear] < std::max(40., .7 * (end - rear))) return;
        }
        if (r > 210 || radialDistance(h, at(rear)) <= r + 24 || (r > 160 && !whiteRim(end, r))) return;
        out.push_back({at(rear), tip, axis, quality});
    }
};

std::optional<Point> junction(Point origin, Point axis, Point end, const Trace &other, double unit) {
    Point n = across(other.axis);
    double speed = axis.dot(n);
    if (std::abs(speed) < .4) return {};
    double along = (other.tip - origin).dot(n) / speed;
    Point pt = origin + axis * along;
    double behind = (other.tip - pt).dot(other.axis);
    if (along > 40 * unit && behind > 14 * unit && behind < distance(other.origin, other.tip) - 12 * unit &&
        distance(pt, end) <= 10 * unit)
        return pt;
    return {};
}

std::optional<std::array<Point, 3>> crossedEnds(const Trace &t, const Traces &traces, const Guides &fragments,
                                                double unit) {
    if (!t.uncertain || t.support) return {};
    for (const auto &front : fragments) {
        if (front.axis.dot(t.axis) > -.98 || distance(front.tip, t.origin) > 25 * unit ||
            std::abs((front.tip - t.tip).dot(across(t.axis))) > 6 * unit)
            continue;
        for (const auto &q : traces) {
            if (&q == &t || !q.support) continue;
            auto tip = junction(t.tip, -t.axis, front.tip, q, unit);
            if (!tip) continue;
            for (const auto &rear : fragments) {
                auto contact = junction(rear.origin, rear.axis, rear.tip, t, unit);
                if (contact && distance(*contact, front.origin) < 12 * unit)
                    return std::array<Point, 3>{*tip, *contact, rear.origin};
            }
        }
    }
    return {};
}

bool unbroken(const Image &im, const Trace &t, const Guide &g, double unit) {
    int count = int(std::ceil((g.tip - t.tip).dot(g.axis) / unit)) - 3;
    if (count < 4) return false;
    bool valid = true;
    auto core = sample(im, 1, count, [&](int, int i) {
        Point p = g.tip - (i + 3) * unit * g.axis;
        valid &= inside(im, p);
        return p;
    });
    if (!valid) return false;
    for (int i = 3; i < count; ++i)
        if (difference(core(0, i), core(0, i - 3)) >= 55) return false;
    return true;
}

std::optional<Point> hiddenContinuation(const Image &im, const Trace &t, const Guides &fragments,
                                        double unit) {
    if (distance(t.origin, t.tip) < 60 * unit) return {};
    std::vector<const Guide *> candidates;
    for (auto &g : fragments) {
        Point d = g.tip - t.tip, n = across(g.axis);
        if (g.axis.dot(t.axis) < .995 || d.dot(t.axis) < 30 * unit ||
            std::abs(d.dot(across(t.axis))) > 2 * t.width)
            continue;
        if ((t.uncertain || d.dot(t.axis) < 60 * unit) &&
            (!t.support || (t.tip - g.origin).dot(g.axis) < 20 * unit || !unbroken(im, t, g, unit)))
            continue;
        if (std::max(std::abs(d.dot(n)), std::abs((g.tip - t.origin).dot(n))) <= t.width)
            candidates.push_back(&g);
    }
    if (candidates.empty()) return {};
    auto core =
        sample(im, 1, 14, [&](int, int i) { return t.tip + (i - 6) * unit * t.axis; }, cv::BORDER_CONSTANT);
    for (int i = 0; i < 14; ++i)
        for (int j = 0; j < i; ++j)
            if (difference(core(0, i), core(0, j)) > 35) return {};
    for (auto g : candidates) {
        auto confirms = [&](const Guide &q) {
            return &q != g && g->axis.dot(q.axis) > .99 && distance(q.tip, g->tip) < 6 * unit &&
                   distance(q.origin, g->origin) > 30 * unit;
        };
        if (t.uncertain || (g->tip - t.tip).dot(t.axis) < 60 * unit) {
            for (auto q : candidates)
                if (confirms(*q)) return g->tip;
        } else if (std::any_of(fragments.begin(), fragments.end(), confirms))
            return g->tip;
    }
    return {};
}
