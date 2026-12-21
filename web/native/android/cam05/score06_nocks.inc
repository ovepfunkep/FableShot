// Bright nocks are starting points only. Require a measured termination
// whose direction agrees with another highlight or a perspective fan.
bool onTrace(Point p, Point a, Point b, double margin) {
    Point v = b - a;
    return distance(p, a + std::clamp((p - a).dot(v) / std::max(v.dot(v), 1e-8), 0., 1.) * v) < margin;
}

Points seeds(const Image &im, const Matrix &h, double unit, bool paired) {
    Mask light(im.size()), inner, surround, weight, peaks;
    for (int i = 0; i < im.rows; ++i)
        for (int j = 0; j < im.cols; ++j) light(i, j) = uchar(minimumChannel(im(i, j)));
    cv::GaussianBlur(light, inner, {}, std::max(1., 2 * unit));
    cv::GaussianBlur(light, surround, {}, std::max(2., 9 * unit));
    cv::subtract(inner, surround, weight);
    cv::dilate(weight, peaks, Mask::ones(9, 9));
    std::vector<cv::Point> candidates;
    cv::findNonZero((weight == peaks) & (weight > 38) & (inner > 67), candidates);
    std::stable_sort(candidates.begin(), candidates.end(),
                     [&](auto a, auto b) { return weight(a) > weight(b); });
    if (candidates.size() > 128) candidates.resize(128);
    Points result;
    int strong = 0;
    for (auto p : candidates) {
        double r = radialDistance(h, p);
        if (r > 155 || (std::abs(r - 80) < 4 && weight(p) < 55)) continue;
        if (paired && (inner(p) < 140 || weight(p) < 70)) continue;
        if (std::any_of(result.begin(), result.end(),
                        [&](Point q) { return distance(p, q) < (paired ? 6 : 26) * unit; }))
            continue;
        result.push_back(p);
        strong += weight(p) >= 55;
        if (result.size() == 16) break;
    }
    if (!paired && (result.size() < 4 || strong < 2)) return {};
    return result;
}

struct NockRay {
    Point origin, tip;
    double score;
};
using Rays = std::vector<NockRay>;

Rays nockRays(const Image &im, const Matrix &h, double unit, Point start, const Colours &ink,
              Cancel cancelled) {
    cv::Mat1d scores(180, 77, 0.), peaks;
    for (int angle = 0; angle < 180; ++angle) {
        if (angle % 16 == 0) check(cancelled);
        Point axis = ray(2 * angle);
        auto at = [&](int i) { return start + i * 1.5 * unit * axis; };
        auto strip =
            sample(im, 110, 13, [&](int i, int j) { return at(i) + (j - 6) * 1.5 * unit * across(axis); });
        Colours core;
        Values quality, edges, contrast, foreground, dark;
        for (int i = 0; i < 110; ++i) core.push_back(centreColour(strip, i, 6));
        for (int i = 0; i < 110; ++i) {
            int r = cvRound(radialDistance(h, at(i)));
            double residual = 255;
            for (int k : {-3, 0, 3})
                residual = std::min(residual, difference(core[i], ink[std::clamp(r + k, 0, 200)]));
            foreground.push_back(std::clamp((residual - 12) / 33, 0., 1.));
            auto left = (Colour(strip(i, 0)) + Colour(strip(i, 1))) * .5;
            auto right = (Colour(strip(i, 11)) + Colour(strip(i, 12))) * .5;
            contrast.push_back(std::min(difference(left, core[i]), difference(right, core[i])));
            double strength =
                std::min({gradient(strip, i, 1, 4, 2), gradient(strip, i, 6, 4, 2), contrast.back()});
            double jitter = difference(core[(i + 1) % 110], core[(i + 109) % 110]);
            dark.push_back(.5 * (maxChannel(left) + maxChannel(right)) - maxChannel(core[i]));
            edges.push_back(std::clamp((strength - 10) / 40, 0., 1.) *
                            std::clamp((38 - jitter) / 26, 0., 1.));
            quality.push_back(.6 * (edges.back() + foreground.back()) +
                              .15 * std::clamp(dark.back() / 55, -1., 1.));
        }
        double support = std::accumulate(quality.begin() + 12, quality.begin() + 21, 0.);
        for (int j = 23; j < 100; ++j) {
            support += quality[j - 2];
            if (!inside(im, at(j + 9)) || mean(dark, j - 12, j - 2) < 5) continue;
            double before = support / (j - 13), near = mean(quality, j - 13, j - 1),
                   beyond = mean(edges, j + 2, j + 10);
            auto end = averageColour(core, j - 4, j - 1);
            double jump = difference(end, averageColour(core, j + 2, j + 5));
            if (before < .28 || near < .34 || jump < 22 || beyond > .48) continue;
            double drift = difference(end, averageColour(core, j - 10, j - 6));
            scores(angle, j - 23) = .7 * before + .4 * near - .42 * beyond + .28 * std::min(jump / 65, 1.) -
                                    .18 * std::min(drift / 75, 1.) -
                                    .12 * std::min(mean(contrast, j + 2, j + 10) / 65, 1.) +
                                    .5 * (mean(foreground, j - 12, j - 1) - mean(foreground, j + 3, j + 9)) +
                                    .025 * (support - .4 * (j - 13));
        }
    }
    cv::dilate(scores, peaks, Mask::ones(9, 9));
    Rays result;
    for (int i = 0; i < scores.rows; ++i)
        for (int j = 0; j < scores.cols; ++j)
            if (scores(i, j) > .9 && scores(i, j) == peaks(i, j))
                result.push_back({start, start + ray(2 * i) * ((j + 23) * 1.5 - 2.7) * unit, scores(i, j)});
    std::stable_sort(result.begin(), result.end(), [](auto &a, auto &b) { return a.score > b.score; });
    if (result.size() > 50) result.resize(50);
    return result;
}

Points bundle(std::vector<Rays> &groups, double unit, Cancel cancelled) {
    if (groups.size() < 4) return {};
    for (size_t i = 0; i < groups.size(); ++i) {
        double gap = 32 * unit;
        for (size_t j = 0; j < i; ++j)
            gap = std::min(gap, distance(groups[i][0].origin, groups[j][0].origin));
        for (auto &q : groups[i])
            q.score = std::pow((q.score - .65) * .75, 1.5) *
                      std::clamp((distance(q.tip, q.origin) / unit - 23) / 36, .2, 1.) *
                      std::pow(gap / (32 * unit), 2);
    }
    // Vote once per nock for a shared offset in tip = ratio*nock + offset.
    double best = -1;
    Rays matches;
    for (int k = 3; k <= 16; ++k) {
        check(cancelled);
        double ratio = k * .05;
        for (auto &group : groups)
            for (auto &p : group) {
                Point offset = p.tip - ratio * p.origin;
                Rays selected;
                double sum = 0;
                for (auto &options : groups) {
                    NockRay pick{{}, {}, -1};
                    for (auto &q : options) {
                        Point d = (q.tip - ratio * q.origin - offset) / (unit * 18);
                        double vote = q.score * std::exp(-.5 * d.dot(d));
                        if (vote > pick.score) pick = {q.origin, q.tip, vote};
                    }
                    selected.push_back(pick);
                    sum += pick.score;
                }
                if (sum > best) {
                    best = sum;
                    matches = std::move(selected);
                }
            }
    }
    Points strong;
    bool fan = false;
    for (auto &p : matches)
        if (p.score > .24) {
            Point axis = direction(p.tip - p.origin);
            for (auto q : strong)
                if (q.dot(axis) <= -.35) fan = true;
            strong.push_back(axis);
        }
    if (strong.size() < 3 || !fan) return {};
    std::stable_sort(matches.begin(), matches.end(),
                     [](auto &a, auto &b) { return distance(a.tip, a.origin) > distance(b.tip, b.origin); });
    Rays accepted;
    Points tips;
    for (auto &p : matches) {
        if (p.score < .065 || std::any_of(
                                  accepted.begin(), accepted.end(),
                                  [&](auto &q) {
                                      return onTrace(p.origin, q.origin, q.tip, 16 * unit) ||
                                             distance(p.tip, q.tip) < 12 * unit;
                                  }))
            continue;
        accepted.push_back(p);
        tips.push_back(p.tip);
    }
    return tips.size() >= 3 ? tips : Points{};
}

Points nockContacts(const Image &im, const Matrix &h, const Matrix &inv, double unit, const Traces &traces,
                    bool paired, Cancel cancelled) {
    Image smooth;
    cv::medianBlur(im, smooth, 3);
    auto starts = seeds(smooth, h, unit, paired);
    auto known = [&](Point p, double margin) {
        return std::any_of(traces.begin(), traces.end(),
                           [&](auto &t) { return onTrace(p, t.origin, t.tip, margin * unit); });
    };
    Segments pairs;
    if (paired) {
        starts.erase(std::remove_if(starts.begin(), starts.end(), [&](Point p) { return known(p, 12); }),
                     starts.end());
        for (size_t i = 0; i < starts.size(); ++i)
            for (size_t j = 0; j < i; ++j) {
                double d = distance(starts[i], starts[j]) / unit;
                if (d >= 9 && d <= 23) pairs.push_back({starts[i], starts[j]});
            }
        if (pairs.empty()) return {};
    }
    if (starts.empty()) return {};
    auto rings = sample(smooth, 201, 360, [&](int i, int j) { return project(inv, ray(j) * (i / 200.)); });
    Colours ink;
    for (int i = 0; i <= 200; ++i) ink.push_back(middleColour(rings, i, 0, 360));
    if (!paired) {
        std::vector<Rays> groups;
        for (auto p : starts) {
            auto rays = nockRays(smooth, h, unit, p, ink, cancelled);
            if (!rays.empty()) groups.push_back(std::move(rays));
        }
        return bundle(groups, unit, cancelled);
    }
    Rays tips;
    for (auto p : starts) {
        if (std::none_of(pairs.begin(), pairs.end(), [&](auto &q) { return q[0] == p || q[1] == p; }))
            continue;
        auto rays = nockRays(smooth, h, unit, p, ink, cancelled);
        if (!rays.empty() && rays[0].score > 2 && (rays.size() == 1 || rays[0].score > 1.15 * rays[1].score))
            tips.push_back(rays[0]);
    }
    Points result;
    for (auto [p, q] : pairs) {
        auto find = [&](Point x) {
            return std::find_if(tips.begin(), tips.end(), [&](auto &t) { return t.origin == x; });
        };
        auto a = find(p), b = find(q);
        if (a == tips.end() || b == tips.end() || distance(a->tip, b->tip) > 5 * unit) continue;
        Point tip = .5 * (a->tip + b->tip), axis = tip - .5 * (p + q);
        double span = cv::norm(axis);
        if (span >= 60 * unit && std::abs((p - q).dot(axis)) >= .94 * span * distance(p, q) &&
            radialDistance(h, tip) <= 200 && !known(tip, 10))
            result.push_back(tip);
    }
    return result;
}
