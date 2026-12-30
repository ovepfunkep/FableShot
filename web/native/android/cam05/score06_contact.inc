// Camera-space checks shared by the edge search and the final inspection.
// Cross sections run from the left to the right in the reference raster.
Point across(Point u) { return {u.y, -u.x}; }
Point direction(Point v) { return v / std::max(1e-8, cv::norm(v)); }
Point paper(const Matrix &h, Point p) { return project(h, p) * 200; }
double radialDistance(const Matrix &h, Point p) { return cv::norm(paper(h, p)); }
double deviation(const Values &v, int a, int b) {
    double m = mean(v, a, b), s = 0;
    for (int i = a; i < b; ++i) s += (v[i] - m) * (v[i] - m);
    return std::sqrt(s / (b - a));
}
template <class Position>
Mask scan(const Image &im, int rows, int cols, Position position, int require = 0, int fill = 0) {
    Strip map(rows, cols);
    for (int i = 0; i < rows; ++i)
        for (int j = 0; j < cols; ++j) {
            Point p = position(i, j);
            if (i < require && !inside(im, p)) return {};
            map(i, j) = cv::Point2f(p);
        }
    Image strip;
    cv::remap(im, strip, map, {}, cv::INTER_LINEAR, cv::BORDER_CONSTANT, cv::Scalar::all(fill));
    return brightness(strip);
}
Values column(const Mask &m, int j) {
    Values v(m.rows);
    for (int i = 0; i < m.rows; ++i) v[i] = m(i, j);
    return v;
}
Values coreLight(const Mask &m, int j) {
    Values v(m.rows);
    for (int i = 0; i < m.rows; ++i)
        v[i] = median({double(m(i, j - 1)), double(m(i, j)), double(m(i, j + 1))});
    return v;
}

// A clipped shaft may emerge from black ink with only one measured edge.
bool fromBlack(const Image &im, const Matrix &h, double unit, const Trace &t) {
    Point a = t.origin;
    if (std::min({a.x, a.y, im.cols - a.x, im.rows - a.y}) > 4 * unit) return false;
    double r = radialDistance(h, a), end = radialDistance(h, t.tip);
    if (r <= 120 || r >= 160 || end <= 80 || end >= 105) return false;
    double length = distance(a, t.tip) / unit;
    int rows = int(length) + 14;
    if (rows < 40) return false;
    auto strip = scan(
        im, rows, 5,
        [&](int i, int j) {
            constexpr double offsets[] = {-1.85, -.5, 0, .5, 1.85};
            double width = t.width + (t.base - t.width) * (i - 16) / length;
            return t.tip - (i - 16) * unit * t.axis + width * offsets[j] * across(t.axis);
        },
        40);
    if (strip.empty()) return false;
    auto core = coreLight(strip, 2);
    int left = 0, right = 0, dark = 0;
    for (int i = 20; i < 40; ++i) {
        left += strip(i, 0) - core[i] > 55;
        right += strip(i, 4) - core[i] > 55;
    }
    for (int i = 17; i < rows; ++i) dark += core[i] < 90;
    return dark > .95 * (rows - 17) && deviation(core, 17, rows) < 18 && std::min(left, right) >= 13 &&
           mid(core, 0, 10) > 155;
}

bool visibleMiss(const Image &im, const Trace &t, double unit) {
    if (t.width < 2 * unit || t.width > 5 * unit || t.base < t.width || distance(t.origin, t.tip) < 55 * unit)
        return false;
    bool valid = true;
    auto strip = sample(im, 24, 3, [&](int i, int j) {
        Point p = t.tip + unit * ((i < 9 ? i + 7 : i - 31) * t.axis + (j - 1) * 10 * across(t.axis));
        valid &= inside(im, p);
        return p;
    });
    if (!valid) return false;
    int ahead = 0, left = 0, right = 0, dark = 0;
    for (int i = 0; i < 24; ++i) {
        auto white = [&](int j) {
            auto p = strip(i, j);
            return std::min({p[0], p[1], p[2]}) > 125;
        };
        if (i < 9)
            ahead += white(0) + white(1) + white(2);
        else {
            left += white(0);
            right += white(2);
            dark += maxChannel(strip(i, 1)) < 70;
        }
    }
    return ahead >= .85 * 27 && std::min(left, right) >= .75 * 15 && dark >= .85 * 15;
}

// Check for a sustained change from a smooth cylinder to textured backing
// across three parallel samples inside the core. A crossing alone won't do.
std::optional<Point> exposedBacking(const Image &im, const Trace &t, double unit) {
    int length = std::min(90, int(distance(t.origin, t.tip) / unit));
    if (length < 44) return {};
    auto light = scan(im, length + 1, 3, [&](int i, int j) {
        return t.tip - i * unit * t.axis + (j - 1) * .27 * t.width * across(t.axis);
    }, length + 1);
    if (light.empty()) return {};
    Values peak, spread;
    for (int i = 0; i <= length; ++i) {
        auto bounds = std::minmax_element(light[i], light[i] + 3);
        peak.push_back(*bounds.second);
        spread.push_back(*bounds.second - *bounds.first);
    }
    for (int k = length - 25; k > 10; --k) {
        if ((high(peak, k - 2, k) < 80 && high(spread, k - 2, k) < 35) ||
            high(peak, k, k + 24) > 72 || cv::mean(light.rowRange(k, k + 6))[0] > 18) continue;
        int jumps = 0, uneven = 0, bright = 0;
        for (int i = k + 1; i < k + 24; ++i) jumps += std::abs(light(i, 1) - light(i - 1, 1)) > 20;
        Values variation(3);
        for (int i = k - 10; i < k; ++i) {
            uneven += spread[i] > 30;
            bright += peak[i] > 50;
            for (int j = 0; j < 3; ++j) variation[j] += std::abs(light(i, j) - light(i - 1, j));
        }
        if (jumps <= 1 && uneven >= 4 && bright >= 5 && median(variation) > 160) {
            double step = peak[k - 1] >= 80 || spread[k - 1] >= 35 ? .5 : 1.5;
            return t.tip - ((k - step) * unit + t.width) * t.axis;
        }
    }
    return {};
}

// A paper flap can hide the middle while one flank still continues.
// An axial shadow instead fades gradually past a complete dark rim.
double partialCap(const Mask &light, const double *offsets) {
    for (int j : {0, 6})
        if (low(column(light, j), 88, 113) < 125) return 0;
    if (cv::norm(light.rowRange(88, 105).colRange(1, 6), cv::NORM_INF) < 55) {
        for (int sign : {-1, 1}) {
            if (high(column(light, 3 - 2 * sign), 104, 117) >= 32 ||
                mid(column(light, 3 - sign), 108, 117) >= 40) continue;
            bool paper = true;
            for (int c = 0; c <= 2; ++c)
                paper &= low(column(light, 3 + c * sign), 108, 117) > 120;
            if (paper) return 1.5; // Allow a full radius behind the visible edge.
        }
    }
    if (mid(column(light, 3), 102, 106) > 110 ||
        std::max(mean(column(light, 1), 102, 106), mean(column(light, 5), 102, 106)) < 150)
        return 0;
    Values shifts;
    for (int j = 1; j <= 5; ++j) {
        auto v = column(light, j);
        if (mid(v, 80, 87) < 50 || low(v, 112, 121) < 130) return 0;
        auto rim = std::min_element(v.begin() + 91, v.begin() + 101);
        if (*rim > 40) return 0;
        shifts.push_back((rim - v.begin() - 96) / 8. - std::sqrt(1 - offsets[j] * offsets[j]));
    }
    double shift = median(shifts);
    return high(shifts, 0, 5) - low(shifts, 0, 5) < .6 && shift > -1.25 && shift < -.5 ? shift : 0;
}

std::optional<Point> refinedContact(const Image &im, const Trace &t, double unit) {
    if (!t.support || t.width < 2 * unit || t.width > 5 * unit ||
        distance(t.origin, t.tip) < 12 * t.width)
        return {};
    if (t.uncertain) return exposedBacking(im, t, unit);
    constexpr double offsets[] = {-1.9, -.6, -.3, 0, .3, .6, 1.9};
    auto light = scan(
        im, 121, 7,
        [&](int i, int j) {
            return t.tip + t.width * ((i - 96) / 8. * t.axis + offsets[j] * across(t.axis));
        },
        121);
    if (light.empty()) return {};
    auto core = coreLight(light, 3), left = column(light, 0), right = column(light, 6);
    // A diameter of black backing beyond a lit cylinder is a tear, not
    // the rounded end of the shaft. Stop where its core disappears.
    if (high(core, 96, 111) <= 6 && mid(core, 72, 84) > 15 && mid(core, 114, 121) > 100) {
        int k = 96;
        while (k && core[k - 1] <= 6) --k;
        if (k > 84 && k <= 94 && cv::norm(light.rowRange(k + 3, 109).colRange(2, 5), cv::NORM_INF) < 12)
            return t.tip + ((k - 96) / 8.) * t.width * t.axis;
    }
    // The core disappears into a deep tear before the far lip.
    if (high(core, 84, 101) <= 6 && mid(core, 32, 56) > 15 && mid(core, 114, 121) > 85) {
        int k = 84;
        while (k && core[k - 1] <= 6) --k;
        Values side;
        for (int j = k; j < k + 8; ++j) side.push_back(std::min(left[j], right[j]));
        if (k >= 72 && median(side) < 60) return t.tip + ((k - 96) / 8.) * t.width * t.axis;
    }
    // A tear shows irregular backing beyond the last dark rim.
    for (int k = 32; k <= 72; ++k) {
        if (core[k] >= 12 || core[k + 1] < 12 || mid(core, k - 6, k + 1) >= 12 ||
            std::min(mid(left, k - 32, k - 16), mid(right, k - 32, k - 16)) < 100)
            continue;
        int a = k + 3, b = k + 27;
        if (std::max(mid(left, a, b), mid(right, a, b)) < 70 && mid(core, a, b) > 25 &&
            high(core, a, b) - low(core, a, b) > 45 && high(core, a, b) < 140 && mid(core, k + 1, k + 5) > 18)
            return t.tip + ((k - 96) / 8. - 1) * t.width * t.axis;
    }
    // Neither partial cap pattern can have a bright, abrupt transition
    // across all five scans.
    if (double shift = partialCap(light, offsets)) return t.tip + shift * t.width * t.axis;
    // A reflection can stop early. Fit the circular cap on five parallel scans.
    Values shifts;
    int first = 25, last = 0;
    for (int j = 1; j <= 5; ++j) {
        auto v = column(light, j);
        if (j >= 2 && j <= 4 && (mid(v, 80, 97) < 10 || deviation(v, 80, 97) > 6)) return {};
        if (high(v, 96, 103) > 65 || mid(v, 114, 121) < 120 || mid(v, 102, 106) > 8) return {};
        int k = 96;
        while (k < 121 && v[k] <= 90) ++k;
        if (k < 104 || k > 113 || v[k + 1] - v[k - 2] < 75) return {};
        first = std::min(first, k - 96);
        last = std::max(last, k - 96);
        shifts.push_back((k - 96.5) / 8 - std::sqrt(1 - offsets[j] * offsets[j]));
    }
    double shift = median(shifts);
    if (last - first <= 4 && shift > .25 && shift < 1) return t.tip + shift * t.width * t.axis;
    return {};
}

using Colours = std::vector<Colour>;
Colour middleColour(const Image &strip, int i, int start, int end) {
    Colour c;
    for (int k = 0; k < 3; ++k) {
        Values v;
        for (int j = start; j < end; ++j) v.push_back(strip(i, j)[k]);
        c[k] = median(v);
    }
    return c;
}

std::optional<Point> throughBlack(const Image &im, const Matrix &h, double unit, const Trace &t) {
    double r = radialDistance(h, t.tip);
    auto path = [&](int i) { return t.tip + i * unit * t.axis; };
    if (std::abs(r - 160) > 11 || radialDistance(h, path(14)) > r - 3) return {};
    std::array<bool, 121> invalid{};
    auto strip = sample(
        im, 121, 19,
        [&](int i, int j) {
            Point p = path(i) + (j - 9) * .3 * t.width * across(t.axis);
            invalid[i] |= !inside(im, p);
            return p;
        },
        cv::BORDER_CONSTANT);
    Colours core;
    Values prefix{0};
    for (int i = 0; i <= 120; ++i) {
        auto c = middleColour(strip, i, 8, 11), a = middleColour(strip, i, 1, 5),
             b = middleColour(strip, i, 14, 18);
        core.push_back(c);
        double contrast = std::min(cv::norm(a - c), cv::norm(b - c));
        double light = std::min(maxChannel(a), maxChannel(b));
        prefix.push_back(prefix.back() + std::clamp((contrast - 6) / std::max(12., light / 3), 0., 1.));
    }
    double best = 1.35;
    int end = 0;
    for (int i = 20; i < 106; ++i) {
        double before = (prefix[i] - prefix[i - 17]) / 17, after = (prefix[i + 15] - prefix[i + 2]) / 13;
        if (invalid[i + 14] || before <= .47 || after >= .46) continue;
        double continuity = (prefix[i] - prefix[8]) / (i - 8), jump = cv::norm(core[i + 3] - core[i - 2]);
        double quality = before - after + .7 * continuity + .4 * std::min(jump / 90, 1.);
        if (quality > best) {
            best = quality;
            end = continuity > .65 && jump >= 25 ? i - cvRound(t.width / unit) : 0;
        }
    }
    // A puncture separated from the blue band by exposed black ink
    // precedes the large intensity jump at the printed boundary.
    if (end >= 14 && std::abs(radialDistance(h, path(end)) - 120) < 10) {
        Values light;
        for (auto c : core) light.push_back(maxChannel(c));
        int hole = int(std::min_element(light.begin() + end - 10, light.begin() + end) - light.begin());
        double ink = mid(light, hole + 2, hole + 6);
        if (light[hole] < 12 && mid(light, hole - 4, hole) > light[hole] + 6 &&
            ink > 22 && ink < 85 && low(light, end + 5, end + 10) > 120)
            end = hole;
    }
    if (end > 0) return path(end);
    return {};
}

std::optional<Point> holeOnBlack(const Image &im, const Matrix &h, double unit, const Trace &t) {
    double r = radialDistance(h, t.tip);
    int length = std::min(70, int(distance(t.origin, t.tip) / unit));
    auto path = [&](int i) { return t.tip - i * unit * t.axis; };
    if (r <= 120 || r >= 160 || length < 40 || radialDistance(h, path(20)) >= r - 5) return {};
    auto strip = scan(
        im, length, 5,
        [&](int i, int j) {
            constexpr double offsets[] = {-3, -.5, 0, .5, 3};
            return path(i) + offsets[j] * t.width * across(t.axis);
        },
        length);
    if (strip.empty()) return {};
    Values ink, contrast;
    auto core = coreLight(strip, 2);
    for (int i = 1; i < 11; ++i)
        for (int j = 0; j < 5; ++j) ink.push_back(strip(i, j));
    if (high(ink, 0, 50) - low(ink, 0, 50) > 15 || median(ink) > 85) return {};
    for (int i = 0; i < length; ++i) contrast.push_back(std::min(strip(i, 0), strip(i, 4)) - core[i]);
    int k = int(std::min_element(core.begin() + 12, core.end() - 20) - core.begin());
    if (radialDistance(h, path(k)) < 115 || core[k] > .45 * median(ink) ||
        mid(core, k - 6, k - 2) - core[k] < 20 || mid(core, k + 6, k + 20) - core[k] < 8 ||
        high(core, k + 6, k + 20) > 75 || mid(contrast, k + 6, k + 20) < 60)
        return {};
    return path(k);
}

bool blackArc(const Image &im, const Matrix &h, const Matrix &inv, const Trace &t) {
    if (!t.uncertain || t.base < 2 * t.width) return false;
    Points xy;
    for (int i = 0; i < 17; ++i) {
        auto p = paper(h, t.origin + (t.tip - t.origin) * (i / 16.));
        if (cv::norm(p) < 150 || cv::norm(p) > 162) return false;
        xy.push_back(p);
    }
    if (distance(xy.front(), xy.back()) < 40) return false;
    auto strip = scan(im, 17, 7, [&](int i, int j) {
        return project(inv, direction(xy[i]) * ((152 + 2 * j + 2 * (j >= 4)) / 200.));
    });
    int ink = 0, white = 0;
    for (int i = 0; i < 17; ++i) {
        auto range = std::minmax_element(strip[i], strip[i] + 4);
        ink += i >= 2 && i < 15 && *range.second < 75 && *range.second - *range.first < 25;
        white += *std::min_element(strip[i] + 4, strip[i] + 7) > 120;
    }
    return ink >= .8 * 13 && white >= .9 * 17;
}

// A small translation of the ten ring projects onto each radial sample.
// Solve for the radius error and the two components of the translation.
double innerDivider(const Image &im, const Matrix &inv, double angle) {
    auto theta = [](int i) { return (i - 120) * CV_PI / 120; };
    auto strip = sample(im, 240, 49, [&](int i, int j) {
        double a = angle + theta(i);
        return project(inv, Point(std::cos(a), std::sin(a)) * ((14 + .25 * j) / 200));
    }, cv::BORDER_CONSTANT);
    std::vector<int> valid;
    std::array<double, 240> offsets{};
    for (int i = 0; i < 240; ++i)
        if (auto offset = lineOffset(strip, i, 20)) {
            offsets[i] = *offset;
            valid.push_back(i);
        }
    auto ray = [&](int i) { return cv::Vec3d(1, std::cos(theta(i)), std::sin(theta(i))); };
    auto good = valid;
    cv::Vec3d model;
    for (double limit : {1.25, .75, .5}) {
        if (good.size() < offsets.size() / 4) return 0;
        cv::Mat1d rays(int(good.size()), 3), values(int(good.size()), 1);
        for (int j = 0; j < rays.rows; ++j) {
            auto v = ray(good[j]);
            for (int k = 0; k < 3; ++k) rays(j, k) = v[k];
            values(j, 0) = offsets[good[j]];
        }
        if (!cv::solve(rays, values, model, cv::DECOMP_SVD)) return 0;
        good.clear();
        for (int i : valid)
            if (std::abs(ray(i).dot(model) - offsets[i]) <= limit) good.push_back(i);
    }
    double shift = model[0] + model[1], error = 0;
    if (good.size() < offsets.size() / 4 || good.size() < .8 * valid.size()) return 0;
    int previous = good.back() - int(offsets.size());
    for (int i : good) {
        if (i - previous >= int(offsets.size()) / 2) return 0;
        previous = i;
        double residual = ray(i).dot(model) - offsets[i];
        error += residual * residual;
    }
    double displacement = std::hypot(model[1], model[2]);
    if (std::abs(model[0]) > 1 || displacement > 5 ||
        (std::max(displacement, std::abs(shift)) > 4 && good.size() < 2 * offsets.size() / 3) ||
        error > std::min(.09, shift * shift / 9) * good.size() ||
        std::abs(shift) < .5 || std::abs(shift) > 5) return 0;
    return std::clamp(shift, -4., 4.);
}

// A bent sheet changes the local slope of a divider in polar coordinates.
// Only move the scoring boundary, never the measured shaft centre.
double secondaryDivider(const Image &im, const Matrix &inv, Point xy, bool white) {
    double d = cv::norm(xy), angle = std::atan2(xy.y, xy.x);
    int radius = white ? 180 : 20 * cvRound(d / 20);
    if (radius == 20 && std::abs(d - 23) <= 6) return innerDivider(im, inv, angle);
    if (white ? std::abs(d - 183) > 6
              : (radius < 60 || radius > 180 || radius % 40 != 20 || std::abs(d - radius - 3) > 4))
        return 0;
    int rows = white ? 33 : 52;
    auto arc = [&](int i) { return (i < rows ? -1 : 1) * ((white ? 8 : 4.5) + .5 * (i % rows)); };
    auto strip = sample(
        im, 2 * rows, white ? 57 : 49,
        [&](int i, int j) {
            double a = angle + arc(i) / radius;
            return project(inv,
                           Point(std::cos(a), std::sin(a)) * ((radius + .25 * j - (white ? 7 : 6)) / 200));
        },
        cv::BORDER_CONSTANT);
    if (white) {
        double offsets[2];
        for (int sideIndex : {0, 1}) {
            Values profile;
            int first = sideIndex * rows;
            auto intensity = [&](int i, int j) { return cv::sum(strip(i, j))[0] / 3; };
            for (int j = 0; j < strip.cols; ++j) {
                Values v;
                for (int i = first; i < first + rows; ++i) v.push_back(intensity(i, j));
                profile.push_back(median(v));
            }
            int k = int(std::min_element(profile.begin() + 10, profile.end() - 10) - profile.begin());
            Values depth;
            int strong = 0, consistent = 0;
            for (int i = first; i < first + rows; ++i) {
                depth.push_back(std::min(intensity(i, k - 10), intensity(i, k + 10)) - intensity(i, k));
                strong += depth.back() > 9;
                int darkest = 0;
                for (int j = 1; j < strip.cols; ++j)
                    if (intensity(i, j) < intensity(i, darkest)) darkest = j;
                consistent += std::abs(darkest - k) <= 3;
            }
            if (median(depth) < 15 || std::min(strong, consistent) < .7 * rows ||
                std::max(profile[k - 10], profile[k + 10]) < 150)
                return 0;
            offsets[sideIndex] = k * .25 - 7;
        }
        double shift = (offsets[0] + offsets[1]) * .5;
        return std::abs(offsets[0] - offsets[1]) <= 1 && std::abs(shift) >= 1 && std::abs(shift) <= 4 ? shift
                                                                                                      : 0;
    }
    Points observed;
    for (int i = 0; i < strip.rows; ++i)
        if (auto offset = lineOffset(strip, i, radius)) observed.emplace_back(arc(i), *offset);
    auto both = [](const Points &v) {
        size_t left = std::count_if(v.begin(), v.end(), [](Point p) { return p.x < 0; });
        return std::min(left, v.size() - left) >= 6;
    };
    Points good = observed;
    if (good.size() < 24) return 0;
    Line line{};
    for (double tolerance : {1., .75, .5}) {
        if (!both(good)) return 0;
        line = fit(good);
        good.clear();
        for (auto p : observed)
            if (std::abs(p.y - line.at(p.x)) <= tolerance) good.push_back(p);
    }
    if (good.size() < .7 * observed.size() || good.size() < 24 || !both(good) || std::abs(line.slope) > .1 ||
        std::abs(line.intercept) < 1 || std::abs(line.intercept) > 4)
        return 0;
    Values residual;
    for (auto p : good) residual.push_back(p.y - line.at(p.x));
    return deviation(residual, 0, int(good.size())) <= .3 ? line.intercept : 0;
}
