// Methods of Print. Revisit a damaged sheet only if a void invalidates
// the original selection, or no proposals survived the normal pass.
Mask missingPrint() const {
    auto roi = window({half, half}, 240);
    auto shade = light(roi), edge = border(roi), r = radius(roi);
    Mask inkMask = (edge > 0) & (r <= 120) & (shade < std::pow(dark, 1.5f));
    auto depth = depthOf(inkMask);
    Mask missing(side, side, uchar(0));
    if (peak(depth) < 9) return missing;
    cv::Mat1i labels;
    int count = cv::connectedComponents(inkMask, labels);
    std::vector<bool> exclude(count), keep(count);
    for (int y = 0; y < r.rows; y++)
        for (int x = 0; x < r.cols; x++) {
            int i = labels(y, x);
            if (r(y, x) >= 119 || edge(y, x) < 2) exclude[i] = true;
            if (depth(y, x) >= 9) keep[i] = true;
        }
    for (int k = 1; k < count; k++)
        if (keep[k] && !exclude[k]) {
            Mask region = labels == k;
            auto values = sample(shade, region);
            if (percentile(values, .5) < .25f * dark && percentile(values, .9) < .5f * dark)
                missing(roi).setTo(255, region);
        }
    return missing;
}

static void includeDamage(Hits &hits, Point p) {
    if (hits.size() < 6 && clearOf(hits, mm(p), 4)) hits.push_back({mm(p), 5, true});
}

void maxima(Hits &hits, const Gray &strength, float limit) const {
    Gray maximum;
    cv::dilate(strength, maximum, Mask::ones(13, 13));
    std::vector<Pixel> candidates;
    cv::findNonZero((strength >= limit) & (strength == maximum), candidates);
    std::stable_sort(candidates.begin(), candidates.end(),
                     [&](Pixel a, Pixel b) { return strength(a) > strength(b); });
    for (auto p : candidates) {
        includeDamage(hits, p);
        if (hits.size() == 6) break;
    }
}

// Bounded batches of 48 radial samples per candidate. The two polarities
// use different radii but the same pixel grid and interpolation.
void rimSearch(Hits &hits, const Mask &missing, const Gray &gap, const Mask &valid, bool bright) const {
    Mask search;
    bool uneven = false;
    cv::Mat1i labels, stats;
    cv::Mat centroids;
    std::vector<float> radii;
    if (bright) {
        search = valid & (gap >= 3) & (gap <= 12) & (light > .45);
        radii = {1.5f, 2, 2.5f, 3, 3.5f, 4, 4.5f, 5, 5.5f};
    } else {
        search = valid & (gap <= 6) & (depthOf(missing) <= 8);
        radii = {1.75f, 2.5f, 3.5f, 4.25f};
        auto values = sample(light, missing);
        double lo = percentile(values, .25), hi = percentile(values, .75);
        uneven = hi - lo > .10f * dark;
        if (uneven)
            cv::connectedComponentsWithStats(blur(light, .65, 3) < dark * .5f, labels, stats, centroids);
    }
    std::vector<Pixel> candidates;
    cv::findNonZero(search, candidates);
    Gray strength(side, side, 0.f);
    std::array<cv::Vec2f, 48> unit;
    for (int j = 0; j < 48; j++) {
        double angle = j * (2 * CV_PI / 48);
        unit[j] = {float(std::cos(angle)), float(std::sin(angle))};
    }
    for (int start = 0; start < int(candidates.size()); start += 4096) {
        check(cancelled);
        int n = std::min(4096, int(candidates.size()) - start);
        cv::Mat_<cv::Vec2f> map(n, 48);
        std::vector<Gray> scans(radii.size());
        for (size_t k = 0; k < radii.size(); k++) {
            for (int i = 0; i < n; i++) {
                Pixel p = candidates[start + i];
                for (int j = 0; j < 48; j++)
                    map(i, j) = cv::Vec2f(float(p.x), float(p.y)) + unit[j] * (2 * radii[k]);
            }
            cv::remap(light, scans[k], map, cv::noArray(), cv::INTER_LINEAR);
        }
        for (int i = 0; i < n; i++) {
            Pixel p = candidates[start + i];
            if (uneven && labels(p) && stats(labels(p), 4) > 72 * CV_PI &&
                deviation(scans[0].row(i)) > .075 * dark)
                continue;
            float total = 0;
            for (int j = 0; j < 48; j++) {
                auto at = [&](int k) { return scans[k](i, j); };
                if (bright) {
                    float edge = std::min({at(2), at(3), at(4), at(5)});
                    float inside = (at(0) + at(1)) * .5f, outside = (at(6) + at(7) + at(8)) / 3;
                    total += std::clamp(std::min(inside, outside) - edge - .1f, 0.f, .5f);
                } else {
                    float step = at(2) - at(1), span = at(3) - at(0);
                    total += span > .18f && at(0) < dark && at(3) > dark * .9f && step > .58f * span &&
                             step > .15f;
                }
            }
            strength(p) = total / 48;
        }
    }
    if (bright)
        maxima(hits, strength, .20f);
    else
        maxima(hits, blur(strength, .45, 3), .38f);
}

void colourPatch(Hits &hits, const Gray &gap, const Mask &valid) const {
    Mask saturation;
    cv::extractChannel(hsv, saturation, 1);
    if (!cv::countNonZero(saturation)) return;
    Gray drift(side, side, 0.f);
    auto colour = [&](Pixel p) { return cv::Vec3f(raster(p)) * (1.f / std::max(40, int(hsv(p)[2]))); };
    for (int b = 0; b < 3; b++) {
        Mask zone = (band == b) & valid;
        auto values = sample(light, zone);
        if (values.empty()) continue;
        auto cut = percentile(values, .55);
        std::vector<float> channels[3];
        std::vector<Pixel> pixels;
        cv::findNonZero(zone, pixels);
        for (auto p : pixels)
            if (light(p) >= cut) {
                auto col = colour(p);
                for (int c = 0; c < 3; c++)
                    channels[c].push_back(col[c]);
            }
        cv::Vec3f typical;
        for (int c = 0; c < 3; c++)
            typical[c] = float(percentile(channels[c], .5));
        for (auto p : pixels)
            drift(p) = float(cv::norm(colour(p) - typical));
    }
    Gray disk, mean, var, strength;
    Mask(radial(10) <= 3).convertTo(disk, CV_32F);
    disk /= cv::sum(disk)[0];
    cv::filter2D(light, mean, -1, disk);
    cv::filter2D(light.mul(light), var, -1, disk);
    cv::min(drift, .6, drift);
    cv::filter2D(drift, strength, -1, -contrast(window({20, 20}, 10)));
    for (int i = 0; i < side * side; i++) {
        bool ok = valid(i) && std::abs(std::fmod(radius(i) + 20, 40.f) - 20) > 5 && mean(i) > dark &&
                  mean(i) < std::sqrt(dark) && gap(i) < 30 && gap(i) > 5 &&
                  var(i) - mean(i) * mean(i) < .0225f;
        if (!ok) strength(i) = 0;
    }
    maxima(hits, strength, .14f);
}

bool damageReview(Answer &a) const {
    auto missing = missingPrint();
    if (!cv::countNonZero(missing)) return false;
    Hits marks;
    std::vector<Pixel> surviving;
    for (auto h : a.proposals) {
        auto p = cell(h.mm);
        if (!missing(p)) {
            h.uncertain = true;
            marks.push_back(h);
            surviving.push_back(p);
        }
    }
    if (!a.proposals.empty() && marks.size() == a.proposals.size()) return false;
    Gray gap = depthOf(~missing) * .5;
    Mask valid = (radius < 120) & (border > 6);
    for (auto p : surviving)
        if (valid(p) && gap(p) <= 30) {
            using Option = std::tuple<int, double, double, double>;
            std::optional<Option> best;
            for (auto [q, s, v] : splits(p, true)) {
                Option rank{v, -s, q.x, q.y};
                if (s <= .80 && distance(q, p) >= 9 && distance(q, p) < 20 && (!best || rank > *best))
                    best = rank;
            }
            if (best) includeDamage(marks, {std::get<2>(*best), std::get<3>(*best)});
        }
    if (marks.size() < 6) rimSearch(marks, missing, gap, valid, false);
    if (marks.size() < 6) rimSearch(marks, missing, gap, valid, true);
    if (marks.size() < 6) colourPatch(marks, gap, valid);
    a.damage = !marks.empty() || !a.proposals.empty();
    a.proposals = std::move(marks);
    return true;
}
