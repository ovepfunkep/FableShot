// Remove duplicate fits without merging independently entering shafts.
bool duplicateFit(const Trace &a, const Trace &b) {
    double length = distance(b.tip, b.origin);
    if (a.support <= 0 || 2 * a.support >= b.support || a.axis.dot(b.axis) < .995 ||
        a.base < 3 * a.width || !length ||
        (b.tip - a.origin).dot(b.axis) > length + b.base)
        return false;
    // The weaker fit may stop one diameter early, inside the same shaft.
    double shortfall = (b.tip - a.tip).dot(b.axis);
    if (distance(a.tip, b.tip) >= b.width &&
        !(shortfall > 0 && shortfall < 2 * b.width && (a.tip - a.origin).dot(b.axis) > .8 * length))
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

// A crossing exposes one edge near the paper and the opposite one near
// the camera. Fit the two independently, then check the whole dark path.
std::optional<Segment> crossedNeighbour(const Image &im, double unit, const Trace &t) {
    double length = distance(t.origin, t.tip), radius = t.width / unit;
    if (length < 70 * unit || radius < 2.5 || radius > 5) return {};
    int rows = std::min(180, int(length / unit));
    Point normal = across(t.axis);
    auto axis = [&](int i) { return t.tip - i * unit * t.axis; };
    auto band = scan(im, rows, 113, [&](int i, int j) {
        return axis(i) + (j - 56) * .5 * unit * normal;
    }); // Padding cannot supply the bright side of an edge.
    Points runs[2];
    Line sides[2];
    for (int j : {0, 1}) {
        int sign = 2 * j - 1;
        auto &best = runs[j];
        Points run;
        for (int i = 0; i < rows; ++i) {
            auto value = [&](int k) { return band(i, 56 + k * sign); };
            int k = 0;
            while (k < 54 && value(k) <= 125) ++k;
            double edge = .5 * k - .25, width = radius + i * (t.base - t.width) / length;
            if (k == 54 || edge <= width + 1 || edge >= width + 2.5 * radius ||
                value(k + 2) <= 155 || value(k - 3) >= 105) continue;
            if (!run.empty() && i - run.back().x > 2) {
                if (run.size() > best.size()) best = run;
                run.clear();
            }
            run.emplace_back(i, sign * edge);
        }
        if (run.size() > best.size()) best = run;
        if (best.size() < 10) return {};
        sides[j] = fit(best);
        double residual = 0;
        for (auto p : best) {
            double error = p.y - sides[j].at(p.x);
            residual += error * error;
        }
        if (residual > .25 * best.size()) return {};
    }
    const auto &left = runs[0], &right = runs[1];
    auto a = sides[0], b = sides[1];
    double slope = std::abs((a.slope + b.slope) / 2);
    if (left.size() + right.size() < 36 || slope <= .1 || slope >= .5 ||
        b.slope < a.slope || b.slope - a.slope > .25 ||
        !((left.back().x < right.front().x && a.slope > 0) ||
          (right.back().x < left.front().x && b.slope < 0))) return {};
    int start = int(std::min(left.front().x, right.front().x));
    int stop = int(std::max(left.back().x, right.back().x)) + 1;
    auto centre = [&](int i) { return (a.at(i) + b.at(i)) / 2; };
    auto width = [&](int i) { return (b.at(i) - a.at(i)) / 2; };
    auto path = [&](int i) { return axis(i) + centre(i) * unit * normal; };
    if (centre(0) * centre(stop - 1) >= 0) return {};
    auto light = scan(im, stop, 3, [&](int i, int j) {
        return path(i) + width(i) * (j - 1) * .25 * unit * normal;
    }, 0, 255);
    auto core = coreLight(light, 1);
    int bright = 0, k = 0;
    for (int i = 0; i < start; ++i)
        if (core[i] > 140) {
            ++bright;
            k = i + 1;
        }
    if (bright < 3 || stop - k < 50 || low(core, k, k + 4) > 50 || low(core, k - 3, k) < 135 ||
        width(k) <= .7 * radius || width(k) >= 1.4 * radius ||
        cv::countNonZero(light.rowRange(k, stop) < 110) < .95 * (stop - k) * 3 ||
        high(core, k, stop) > 145) return {};
    return Segment{path(k + cvRound(width(k))), path(stop - 1)};
}

// A shared tear may extend beyond one shaft. Only move to the half-height
// transition when backing beside the core gives way to well-lit paper.
Point exposedCore(const Image &im, Point tip, Point body, double radius, Point side) {
    Point axis = direction(body - tip), n = across(axis);
    if (n.dot(side) < 0) n = -n;
    auto path = [&](int i) { return tip + radius * ((i - 2) / 4.) * axis; };
    auto strip = scan(im, 35, 4, [&](int i, int j) {
        constexpr double offsets[] = {-.3, 0, .3, 1.5};
        return path(i) + radius * offsets[j] * n;
    }, 35);
    if (strip.empty()) return tip;
    auto core = coreLight(strip, 1), flank = column(strip, 3);
    double dark = mid(core, 0, 5), lit = mid(core, 18, 35);
    if (dark > 12 || lit - dark < 15 || deviation(core, 18, 35) > 8 ||
        mid(flank, 3, 11) > 12 || mid(flank, 18, 35) < 110) return tip;
    int k = 0;
    while (k <= 10 && core[k] < (dark + lit) / 2) ++k;
    return k >= 4 && k <= 10 && low(core, k, 18) >= (dark + lit) / 2 ? path(k) : tip;
}

// A broad strip can be two touching shafts. The outer edges constrain
// their centres. Require both dark cores and a visible seam farther back.
Segments touchingPair(const Image &im, double unit, const Trace &t, Point normal) {
    double radius = t.width / unit, length = distance(t.origin, t.tip) / unit;
    if (radius < 2.5 || radius > 5 || length < 150) return {};
    auto band = scan(im, 75, 80, [&](int i, int j) {
        return t.tip - (i + 6) * unit * t.axis + j * .5 * unit * normal;
    });
    Points nearSide, farSide;
    for (int i = 0; i < 75; ++i) {
        const auto row = band[i];
        int a = 10;
        while (a < 30 && !(row[a] < 90 && row[a - 1] >= 90 && row[a - 3] > 125)) ++a;
        if (a == 30) continue;
        int b = a + 1;
        while (b < 80 && row[b] <= 105) ++b;
        if (b == 80 || b - a < 6 * radius || b - a > 12 * radius) continue;
        nearSide.emplace_back(i + 6, .5 * a - .25);
        farSide.emplace_back(i + 6, .5 * b - .25);
    }
    if (nearSide.size() < 40) return {};
    auto a = fit(nearSide), b = fit(farSide);
    Points left, right;
    for (size_t i = 0; i < nearSide.size(); ++i) {
        double y = nearSide[i].x;
        if (std::abs(nearSide[i].y - a.at(y)) < 1.5 && std::abs(farSide[i].y - b.at(y)) < 1.5) {
            left.push_back(nearSide[i]);
            right.push_back(farSide[i]);
        }
    }
    if (left.size() < 36 || left.back().x - left.front().x < 45) return {};
    a = fit(left);
    b = fit(right);
    if (std::max(std::abs(a.slope), std::abs(b.slope)) > .2 ||
        b.slope < a.slope || b.slope - a.slope > .15) return {};
    int rows = 80 + std::min(210, int(length));
    auto point = [&](int i, int j) {
        double y = i - 80, offset = a.at(y) + .25 * (j + 1) * (b.at(y) - a.at(y));
        return t.tip - y * unit * t.axis + offset * unit * normal;
    };
    auto light = scan(im, rows, 3, point, 0, 255);
    int seam = 0;
    for (int i = 80; i < rows; ++i)
        seam += light(i, 1) - std::max(light(i, 0), light(i, 2)) > 60;
    if (seam < 24) return {};
    Segments pair;
    for (int j : {0, 2}) {
        int gaps = 0;
        for (int i = 80; i < rows; ++i) gaps += light(i, j) > 75;
        if (gaps > .05 * (rows - 80)) return {};
        int k = 80;
        while (k && light(k - 1, j) <= 115) --k;
        if (k < 12 || mid(column(light, j), k - 10, k) < 155 ||
            b.at(k - 80) - a.at(k - 80) < 3 * radius) return {};
        int dark = 0;
        for (int i = k; i < k + 55; ++i) dark += light(i, j) < 75;
        if (dark < .95 * 55) return {};
        Point tip = point(k + cvRound(radius), j), body = point(120, j);
        pair.push_back({exposedCore(im, tip, body, radius * unit, (j - 1) * normal), body});
    }
    return pair;
}

// Overlapping arrows can narrow towards the camera. Require a second
// direction cue and a core continuing 20 mm beyond the alleged tip.
Points reversedGroup(const Image &im, double unit, const Trace &t, const Traces &traces) {
    int length = int(distance(t.origin, t.tip) / unit);
    if (!t.uncertain || !t.support || length < 65 || t.width < 2.5 * unit) return {};
    Point n = across(t.axis);
    bool wide = t.base >= 6 * unit;
    if (std::none_of(traces.begin(), traces.end(), [&](const Trace &q) {
            double gap = std::abs((q.tip - t.origin).dot(n));
            return t.axis.dot(q.axis) < -.97 && gap > 5 * unit && gap < (wide ? 18 : 12) * unit &&
                   std::abs((q.tip - t.origin).dot(t.axis)) < 50 * unit;
        })) return {};
    auto at = [&](int i, int j) { return t.origin + unit * ((i - 8) * t.axis + (j - 5) * n); };
    int rows = length + 29;
    auto light = scan(im, rows, 11, at, rows, 255);
    if (light.empty()) return {};
    auto end = [&](int j) {
        auto core = column(light, j);
        if (high(core, rows - 31, rows) > 70) return 0;
        int k = rows;
        while (k && core[k - 1] <= 80) --k;
        if (k < 8 || k > 56 || deviation(core, k + 2, rows) > 16 || low(core, k, k + 3) > 22)
            return 0;
        Values before;
        for (int c = j - 1; c <= j + 1; ++c) {
            for (int i = k - 8; i < k; ++i) before.push_back(light(i, c));
            for (int i = k + 2; i < k + 32; ++i)
                if (light(i, c) > 70) return 0;
        }
        return median(before) < 145 ? 0 : k;
    };
    if (!wide) {
        int k = end(5);
        return k ? Points{at(k + 3, 5)} : Points{};
    }
    int left = end(1), right = end(9);
    if (!left || !right || std::abs(left - right) > 12) return {};
    int k = std::max(left, right), seam = 0;
    for (int i = k; i < k + 16; ++i)
        seam += light(i, 5) - std::max(light(i, 1), light(i, 9)) > 20;
    if (seam < 4) return {};
    return {at(left + 3, 1), at(right + 3, 9)};
}

// A shorter parallel impact needs its own rim, a seam separating
// two stable cores, and an exposed outer flank before the shafts merge.
std::optional<Segment> shortNeighbour(const Image &im, double unit, const Trace &t, Point n) {
    if (t.width < 2.5 * unit || t.width > 4.5 * unit || distance(t.tip, t.origin) < 45 * unit) return {};
    auto at = [&](int i, int j) { return t.tip - i * unit * t.axis + j * (t.width / 8) * n; };
    auto light = scan(im, 76, 31, at, 0, 255);
    auto centre = column(light, 0);
    if (mid(centre, 0, 10) > 70) return {};
    std::optional<Segment> best;
    int quality = 0;
    for (int j = 13; j <= 20; ++j) {
        for (int k = 9; k <= 47; ++k) {
            if (*std::min_element(light[k - 2] + j - 1, light[k - 2] + j + 2) <= 100 ||
                *std::max_element(light[k + 1] + j - 1, light[k + 1] + j + 2) >= 65) continue;
            if (!inside(im, at(k - 8, 0)) || !inside(im, at(k - 8, j + 10)) ||
                !inside(im, at(k + 27, 0)) || !inside(im, at(k + 27, j + 10))) continue;
            Values before, rim, core;
            for (int i = k - 8; i < k - 1; ++i)
                for (int c = j - 1; c <= j + 1; ++c) before.push_back(light(i, c));
            for (int i = k; i < k + 5; ++i)
                for (int c = j - 1; c <= j + 1; ++c) rim.push_back(light(i, c));
            if (median(rim) > 40 || median(before) < 140 || high(centre, k + 3, k + 28) > 85) continue;
            int bright = 0, ridge = 0, exposed = 0;
            for (int i = k + 3; i < k + 28; ++i) {
                for (int c = j - 1; c <= j + 1; ++c) bright += light(i, c) > 70;
                core.push_back(light(i, j));
                int peak = *std::max_element(light[i] + 5, light[i] + j - 2);
                ridge += peak - std::max(light(i, 0), light(i, j)) >= 12;
                exposed += light(i, j + 10) > 115;
            }
            if (bright > 3 || deviation(core, 0, 25) > 14 || std::min(ridge, exposed) < 16 ||
                ridge + exposed <= quality) continue;
            quality = ridge + exposed;
            best = Segment{at(k + cvRound(t.width / unit), j), at(k + 24, j)};
        }
    }
    return best;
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
    if (shafts.empty()) return {};
    double radius = std::clamp(median(widths) / unit, 2.7, 4.2), slope = median(slopes);
    Points result;
    auto measured = [&](std::optional<Segment> pair) {
        if (!pair) return;
        auto [tip, body] = *pair;
        if (!inside(im, tip + direction(tip - body) * (10 + radius) * unit) || !inside(im, body)) return;
        if (samePath(tip, body, traces, radius * unit)) return;
        result.push_back(tip);
    };
    for (size_t i = 0; i < shafts.size(); ++i) {
        check(cancelled);
        const auto &t = shafts[i];
        measured(crossedNeighbour(im, unit, t));
        for (size_t j = 0; j < i; ++j) measured(betweenShafts(im, unit, t, shafts[j], radius));
        for (int sign : {-1, 1}) {
            Point n = sign * across(t.axis);
            for (auto pair : touchingPair(im, unit, t, n)) measured(pair);
            if (shafts.size() < 2) continue;
            measured(overlaidNeighbour(im, unit, t, n, radius));
            measured(clippedNeighbour(im, unit, t, n, radius));
            measured(alongside(im, h, unit, t, n, radius, slope));
        }
    }
    if (shafts.size() >= 2)
        for (const auto &t : traces) {
            check(cancelled);
            for (int sign : {-1, 1}) measured(shortNeighbour(im, unit, t, sign * across(t.axis)));
        }
    return result;
}
