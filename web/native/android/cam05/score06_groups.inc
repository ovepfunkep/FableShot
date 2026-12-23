// Remove duplicate fits without merging independently entering shafts.
bool duplicateFit(const Trace &a, const Trace &b) {
    double length = distance(b.tip, b.origin);
    if (a.support <= 0 || 2 * a.support >= b.support || a.axis.dot(b.axis) < .995 ||
        distance(a.tip, b.tip) >= b.width || a.base < 3 * a.width || !length ||
        (b.tip - a.origin).dot(b.axis) > length + b.base)
        return false;
    for (Point d : {a.tip - b.tip, a.origin - b.tip})
        if (std::abs(d.dot(across(b.axis))) >= b.width - (b.base - b.width) * d.dot(b.axis) / length)
            return false;
    return true;
}

bool joinedTips(const Image &im, double unit, const Trace &a, const Trace &b) {
    if (a.axis.dot(b.axis) < .99 || distance(a.tip, b.tip) > 1.5 * (a.width + b.width)) return false;
    auto strip = scan(im, 16, 9, [&](int i, int j) {
        Point left = a.tip - i * unit * a.axis, right = b.tip - i * unit * b.axis;
        return left + (.25 + .0625 * j) * (right - left);
    }, 16);
    if (strip.empty()) return false;
    for (int i = 0; i < 4; ++i)
        if (*std::max_element(strip[i], strip[i] + 9) >= 55) return false;
    for (int i = 10; i < 16; ++i)
        if (*std::max_element(strip[i], strip[i] + 9) <= 100) return false;
    return true;
}

bool vane(const Image &im, double unit, const Trace &a, const Trace &b) {
    if (!a.uncertain || 2 * a.support >= b.support || a.axis.dot(b.axis) < .97 ||
        distance(b.tip, b.origin) < 110 * unit || distance(a.origin, b.origin) > 16 * unit)
        return false;
    Point n = across(b.axis), delta = (a.tip - b.origin) / unit;
    double x = delta.dot(b.axis), y = std::abs(delta.dot(n));
    if (x <= 25 || x >= 70 || y <= 4 || y >= 13) return false;
    auto strip = scan(
        im, 85, 5,
        [&](int i, int j) {
            constexpr int offsets[] = {-9, -6, 0, 6, 9};
            return b.origin + unit * (i * b.axis + offsets[j] * n);
        },
        85);
    if (strip.empty()) return false;
    int count = 0;
    for (int i = 0; i < 85; ++i)
        count += std::max({strip(i, 0), strip(i, 1), strip(i, 3), strip(i, 4)}) < 60 && strip(i, 2) > 110;
    return count >= 12 && mid(column(strip, 2), 0, 12) > 150 &&
           std::min(mid(column(strip, 0), 70, 85), mid(column(strip, 4), 70, 85)) > 130;
}

bool falseBranch(const Image &im, const Trace &a, const Trace &b) {
    if (!a.uncertain || a.support >= b.support) return false;
    double cosine = a.axis.dot(b.axis);
    if (cosine <= -.98) {
        Point d = a.tip - b.origin, midPoint = (a.origin + a.tip) * .5 - b.origin;
        double tip = d.dot(b.axis), start = (a.origin - b.origin).dot(b.axis),
               length = distance(b.origin, b.tip);
        if (tip <= b.base || tip >= start || start > length) return false;
        auto excess = [&](Point p) {
            return std::abs(p.dot(across(b.axis))) - b.base - (b.width - b.base) * p.dot(b.axis) / length;
        };
        return excess(d) < 0 && excess(midPoint) < (a.base + a.width) * .5;
    }
    if (a.base < 3 * a.width || cosine < .95 || distance(a.tip, b.tip) > 3 * b.width) return false;
    auto light = [&](const Trace &t) {
        Point step = (t.tip - t.origin) * .05;
        return axial(im, t.origin + 3 * step, step, 0, 15);
    };
    auto v = light(a);
    return median(light(b)) < 50 && mid(v, 0, 8) > 120 && mid(v, 11, 15) < 55;
}

// Estimate a third shaft only where two tapers leave a full-width channel
// and that channel has its own dark core ending on exposed paper.
std::optional<Segment> betweenShafts(const Image &im, double unit, const Trace &a, const Trace &b,
                                     double radius) {
    if (a.axis.dot(b.axis) < .975 || distance(a.tip, b.tip) > 6 * radius * unit) return {};
    Point n = across(a.axis);
    if ((b.tip - a.tip).dot(n) < 0) n = -n;
    Points path;
    Values space;
    for (int y = -25; y <= 65; ++y) {
        Point first = a.tip - y * unit * a.axis;
        double along = (b.tip - first).dot(b.axis), gap = (b.tip - first - along * b.axis).dot(n);
        if (!y && std::abs(along) > 4 * radius * unit) return {};
        double left = a.width + (a.base - a.width) * y * unit / distance(a.tip, a.origin);
        double right = b.width + (b.base - b.width) * along / distance(b.tip, b.origin);
        space.push_back((gap - left - right) / unit);
        path.push_back(first + .5 * (gap + left - right) * n);
    }
    if (space[25] <= 1.3 * radius || space[25] >= 2.7 * radius || space[75] <= space[25] ||
        space[75] - space[25] >= 1.5 * radius)
        return {};
    auto band =
        scan(im, 91, 7, [&](int i, int j) { return path[i] + (j - 3) * .2 * n * radius * unit; }, 0, 255);
    if (cv::countNonZero(band.rowRange(29, 79) < 80) < .93 * 350) return {};
    Values core;
    for (int i = 0; i < 91; ++i) core.push_back(median(Values(band[i], band[i] + 7)));
    int k = 11;
    for (int i = 12; i <= 36; ++i)
        if (core[i - 2] - core[i + 2] > core[k - 2] - core[k + 2]) k = i;
    if (mid(core, k - 10, k - 2) < 140 || mid(core, k + 2, k + 15) > 55 || core[k - 2] - core[k + 2] < 80)
        return {};
    return Segment{path[k + cvRound(radius)], path[70]};
}

// Vote in half-millimetre bins before fitting the outer edge. A crossing
// or a tear should not pull the fit away from the straight section.
std::optional<Line> neighbourEdge(const Mask &band) {
    Points points;
    for (int y = 6; y <= 94; ++y) {
        auto row = band[y + 35];
        for (int k = 13; k < band.cols - 5; ++k)
            if (row[k] < 95 && row[k + 1] >= 95 && row[k - 3] < 75 && row[k + 4] > 125)
                points.emplace_back(y, .5 * k + .25);
    }
    if (points.size() < 32) return {};
    int best = 0;
    Line line{};
    for (int i = 0; i <= 36; ++i) {
        // Match the increment of the reference arange grid at half-bin ties.
        constexpr double step = (-.23 + .01) - (-.23);
        double slope = -.23 + i * step;
        int votes[61]{};
        for (Point p : points) ++votes[std::clamp(cvRound((p.y - p.x * slope) * 2), 0, 60)];
        for (int j = 16; j <= 45; ++j) {
            int sum = std::accumulate(votes + j - 2, votes + j + 3, 0);
            if (sum > best) {
                best = sum;
                line = {slope, j * .5};
            }
        }
    }
    if (best < 30) return {};
    Points good;
    for (double tolerance : {1.5, 1.1}) {
        good.clear();
        int unique = 0;
        for (Point p : points)
            if (std::abs(p.y - line.at(p.x)) < tolerance) {
                unique += good.empty() || good.back().x != p.x;
                good.push_back(p);
            }
        if (unique < 28) return {};
        line = fit(good);
    }
    if (good.back().x - good.front().x < 38 || line.intercept <= 7 || line.intercept >= 24) return {};
    return line;
}

std::optional<Segment> alongside(const Image &im, const Matrix &h, double unit, const Trace &t, Point n,
                                 double radius, double slope) {
    auto line = [&](int i) { return t.tip - (i - 35) * unit * t.axis; };
    auto band = scan(im, 136, 60, [&](int i, int j) { return line(i) + .5 * j * unit * n; }, 0, 255);
    auto edge = neighbourEdge(band);
    if (!edge) return {};
    auto outer = [&](int i) { return line(i) + edge->at(i - 35) * unit * n; };
    int ink = 0;
    for (int i = 45; i < 125; i += 4) ink += std::abs(radialDistance(h, outer(i)) - 160) < 3;
    if (ink > 12) return {};
    auto width = [&](int i) { return (radius + slope * (i - 35)) * unit; };
    auto path = [&](int i) { return outer(i) - width(i) * n; };
    auto values = scan(
        im, 136, 4,
        [&](int i, int j) {
            constexpr double offsets[] = {-.4, 0, .4, 1.6};
            return path(i) + width(i) * offsets[j] * n;
        },
        0, 255);
    auto core = coreLight(values, 1);
    int end = -1;
    double best = -1000;
    // Keep 55 mm of measured body behind each possible contact.
    for (int i = 13; i + 55 < int(core.size()); ++i) {
        double before = mid(core, i - 10, i - 2), after = mid(core, i + 2, i + 14),
               step = core[i - 2] - core[i + 2];
        double score = before - after + .3 * step - .8 * std::abs(i - 35);
        if (score <= best) continue;
        int lip = std::min({values(i - 2, 0), values(i - 2, 1), values(i - 2, 2)});
        if (!(before > 95 && after < 65 && step > 28) &&
            !(lip > 75 && step > 60 && after < 30 && core[i - 1] > 45))
            continue;
        if (deviation(core, i + 6, i + 56) >= 26) continue;
        int flank = 0, dark = 0;
        for (int k = i + 6; k < i + 56; ++k) {
            flank += values(k, 3) - values(k, 2) > 60;
            for (int j = 0; j < 3; ++j) dark += values(k, j) < 75;
        }
        if (flank >= .65 * 50 && dark >= .85 * 150) {
            best = score;
            end = i;
        }
    }
    if (end < 0) return {};
    // The seam must be brighter than both cores.
    auto seam = scan(
        im, 50, 11,
        [&](int i, int j) {
            int k = i + end + 6;
            return line(k) + (path(k) - line(k)) * (.25 + .05 * j);
        },
        0, 255);
    int count = 0;
    for (int i = 0; i < 50; ++i) {
        int k = i + end + 6;
        count += *std::max_element(seam[i], seam[i] + 11) - std::max(core[k], double(band(k, 0))) > 10;
    }
    if (count < 10) return {};
    end += cvRound(radius);
    return Segment{path(end), path(end + 40)};
}

std::optional<Segment> overlaidNeighbour(const Image &im, double unit, const Trace &t, Point n, double radius) {
    int length = std::min(400, int(distance(t.tip, t.origin) / unit));
    if (length < 140 || t.base < 3 * t.width) return {};
    auto point = [&](int i, int j) { return t.tip - i * unit * t.axis + j * radius * unit * .25 * n; };
    auto strip = scan(im, length, 21, point, 0, 255);
    Values edge(length);
    for (int i = 0; i < length; ++i)
        for (int j = 0; j <= 20; ++j)
            if (strip(i, j) > 105) {
                edge[i] = j;
                break;
            }
    // Measure a sustained step in silhouette width in quarter radii.
    // The second core must also be separated by a visible seam.
    for (int k = 30; k + 110 <= length; ++k) {
        if (edge[k-1] < 3 || edge[k-1] > 6 || edge[k] < edge[k-1] + 4 || edge[k] > 13) continue;
        if (!inside(im, point(k - 30, 0)) || !inside(im, point(k - 30, 20)) ||
            !inside(im, point(k + 109, 0)) || !inside(im, point(k + 109, 20))) continue;
        int width = cvRound(mid(edge, k, k + 12));
        if (width < 9 || width > 13) continue;
        int before = 0, after = 0, seam = 0;
        for (int i = k - 30; i < k; ++i) before += std::abs(edge[i] - (width - 5)) <= 2;
        for (int i = k; i < k + 50; ++i) after += std::abs(edge[i] - width) <= 2;
        if (before < 24 || after < 45) continue;
        for (int i = k + 30; i < k + 110; ++i) {
            int ridge = *std::max_element(strip[i] + 2, strip[i] + 6);
            int cores = std::max(strip(i, 0), strip(i, 7));
            seam += ridge - cores > 10 && cores < 70;
        }
        if (seam >= 20) return Segment{point(k + cvRound(radius), width - 4), point(k + 60, width - 4)};
    }
    return {};
}

std::optional<Segment> clippedNeighbour(const Image &im, double unit, const Trace &t, Point n, double radius) {
    if (std::min({t.origin.x, t.origin.y, im.cols - t.origin.x, im.rows - t.origin.y}) > unit) return {};
    double gap = t.base + radius * unit;
    auto point = [&](int i, int j) {
        constexpr double offsets[] = {0, .45, .55, .65, .85, 1, 1.15, 1.65};
        return t.origin + i * unit * t.axis + offsets[j] * gap * n;
    };
    auto strip = scan(im, 78, 8, point, 0, 255);
    auto exposed = [&](int i) { return std::min({strip(i, 4), strip(i, 5), strip(i, 6)}); };
    int end = 8;
    while (end <= 65 && exposed(end) <= 135) ++end;
    if (end < 34 || end > 65 || distance(t.origin, t.tip) < (end + 15) * unit) return {};
    // Both sides of the sampled band must be on the sensor, including
    // the paper beyond the end. Padding must not simulate an impact.
    for (int i : {8, end + 10})
        for (int j : {0, 7})
            if (!inside(im, point(i, j))) return {};
    for (int i = end + 1; i <= end + 10; ++i)
        if (exposed(i) < 115) return {};
    int seam = 0, flank = 0;
    for (int i = 8; i < end - 2; ++i) {
        if (std::max({strip(i, 4), strip(i, 5), strip(i, 6)}) > 70) return {};
        int ridge = std::max({strip(i, 1), strip(i, 2), strip(i, 3)});
        seam += ridge - std::max(strip(i, 0), strip(i, 5)) > 12;
        flank += strip(i, 7) - strip(i, 5) > 15;
    }
    if (std::min(seam, flank) < .6 * (end - 10)) return {};
    return Segment{point(end - cvRound(radius), 5), point(8, 5)};
}

Points neighbours(const Image &im, const Matrix &h, double unit, const Traces &traces, Cancel cancelled) {
    if (unit < 1.5) return {};
    Traces shafts;
    Values widths, slopes;
    for (const auto &t : traces) {
        double len = distance(t.tip, t.origin);
        if (len < 65 * unit) continue;
        shafts.push_back(t);
        widths.push_back(t.width);
        slopes.push_back((t.base - t.width) / len);
    }
    if (shafts.size() < 2) return {};
    double radius = std::clamp(median(widths) / unit, 2.7, 4.2), slope = median(slopes);
    Points result;
    auto measured = [&](std::optional<Segment> pair) {
        if (!pair) return;
        auto [tip, body] = *pair;
        if (!inside(im, tip + direction(tip - body) * (10 + radius) * unit) || !inside(im, body)) return;
        for (const auto &t : traces) {
            Values gaps;
            for (int i = 0; i <= 4; ++i) {
                Point d = tip + (body - tip) * (.25 * i) - t.origin;
                gaps.push_back(
                    cv::norm(d - std::clamp(d.dot(t.axis), 0., distance(t.tip, t.origin)) * t.axis));
            }
            if (median(gaps) < radius * unit) return;
        }
        result.push_back(tip);
    };
    for (size_t i = 0; i < shafts.size(); ++i) {
        check(cancelled);
        const auto &t = shafts[i];
        for (size_t j = 0; j < i; ++j) measured(betweenShafts(im, unit, t, shafts[j], radius));
        for (int sign : {-1, 1}) {
            Point n = sign * across(t.axis);
            measured(overlaidNeighbour(im, unit, t, n, radius));
            measured(clippedNeighbour(im, unit, t, n, radius));
            measured(alongside(im, h, unit, t, n, radius, slope));
        }
    }
    return result;
}
