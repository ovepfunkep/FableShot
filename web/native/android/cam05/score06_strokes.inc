// Short segments on cropped faces or small targets. Build the expected
// ink colour from visible pixels at the same radius in this photograph.
Mask residual(const Image &im, const Matrix &h, int radius, Mask &clipped) {
    int c = radius + 32, size = 2 * c + 1;
    Matrix map = Matrix(200, 0, c, 0, 200, c, 0, 0, 1) * h;
    Image frame, samples;
    Mask valid, visible;
    cv::warpPerspective(im, frame, map, {size, size});
    cv::warpPerspective(Mask(im.size(), uchar(1)), valid, map, frame.size());
    Strip polar(c + 1, 360);
    for (int j = 0; j < 360; ++j) {
        auto u = ray(j);
        for (int r = 0; r <= c; ++r) polar(r, j) = cv::Point2f(Point(c, c) + r * u);
    }
    cv::remap(frame, samples, polar, {}, cv::INTER_LINEAR);
    cv::remap(valid, visible, polar, {}, cv::INTER_NEAREST);
    Colours ink(c + 1);
    for (int r = 0; r <= c; ++r) {
        Values v[3];
        for (int j = 0; j < 360; ++j)
            if (visible(r, j))
                for (int k = 0; k < 3; ++k) v[k].push_back(samples(r, j)[k]);
        if (!v[0].empty())
            for (int k = 0; k < 3; ++k) ink[r][k] = median(v[k]);
    }
    Mask mask(size, size, uchar(0));
    clipped.create(size, size);
    for (int y = 0; y < size; ++y)
        for (int x = 0; x < size; ++x) {
            int r = cvRound(std::hypot(x - c, y - c));
            clipped(y, x) = !valid(y, x) || r >= c - 2;
            if (r >= c || !valid(y, x)) continue;
            Colour p = frame(y, x);
            if (cv::norm(p - ink[r]) > 35 && cv::norm(p - ink[std::max(0, r - 2)]) > 35 &&
                cv::norm(p - ink[std::min(c, r + 2)]) > 35)
                mask(y, x) = 255;
        }
    cv::medianBlur(mask, mask, 3);
    return mask;
}

struct Stroke {
    Point xy, axis; // contact toward nock, nominal paper coordinates
    int span, support;
};

std::optional<Stroke> stroke(const Mask &mask, const Mask &clipped, Point a, Point b, int radius) {
    int c = mask.rows / 2, m = 2 * c, rows = 2 * m + 1;
    double length = distance(a, b);
    Point axis = direction(b - a), centre = (a + b) * .5;
    Strip map(rows, 29);
    Mask strip;
    Values widths(rows);
    std::vector<int> body(rows), narrow(rows);
    for (int attempt : {0, 1}) {
        Point n = across(axis);
        for (int i = 0; i < rows; ++i)
            for (int j = 0; j < 29; ++j) map(i, j) = cv::Point2f(centre + (i - m) * axis + (j - 14) * n);
        cv::remap(mask, strip, map, {}, cv::INTER_NEAREST);
        Points core;
        for (int i = 0; i < rows; ++i) {
            int left = 0, right = 0;
            while (left < 15 && strip(i, 14 - left)) ++left;
            while (right < 15 && strip(i, 14 + right)) ++right;
            widths[i] = left + right - 1;
            body[i] = strip(i, 13) + strip(i, 14) + strip(i, 15) >= 510;
            narrow[i] = body[i] && widths[i] >= 3 && widths[i] <= 13;
            if (narrow[i] && std::abs(i - m) < length / 2 + 9) core.emplace_back(i - m, .5 * (right - left));
        }
        if (core.size() < 13) return {};
        if (!attempt) {
            auto line = fit(core);
            centre += line.intercept * n;
            axis = direction(axis + line.slope * n);
        }
    }
    std::vector<int> run;
    for (int i = 0; i < rows; ++i)
        if (body[i]) {
            if (!run.empty() && i - run.back() > 13) {
                if (run.size() >= 20 && run.front() <= m && run.back() >= m) break;
                run.clear();
            }
            run.push_back(i);
        }
    if (run.size() < 23 || run.front() > m || run.back() < m) return {};
    int span = run.back() - run.front() + 1, support = 0;
    for (int i : run) support += narrow[i];
    if (support < 23 || run.size() < .73 * span) return {};
    double best = -100, second = -100;
    std::optional<Stroke> chosen;
    for (int sign : {1, -1}) {
        if (sign < 0) std::reverse(run.begin(), run.end());
        int j = -1;
        for (size_t i = 5; i < run.size(); ++i)
            if (std::abs(run[i] - run[i - 5]) <= 7) {
                j = run[i - 5];
                break;
            }
        if (j < 19 || j + 19 >= rows) continue;
        Point q = centre + (j - m) * axis;
        if (q.x < 3 || q.y < 3 || q.x > m - 3 || q.y > m - 3 || clipped(cvRound(q.y), cvRound(q.x))) continue;
        Point tip = q - Point(c, c) + sign * 2.7 * axis;
        if (cv::norm(tip) > radius + 5) continue;
        Values width;
        double ahead = 0, flanks = 0, near = 0, rear = 0;
        for (int k = -12; k < -2; ++k)
            for (int x = 10; x < 19; ++x) ahead += strip(j + sign * k, x) > 0;
        for (int k = 2; k < 20; ++k) {
            int i = j + sign * k;
            width.push_back(widths[i]);
            near += body[i];
            for (int x : {3, 5, 23, 25}) flanks += strip(i, x) > 0;
        }
        for (auto it = run.end() - 23; it != run.end(); ++it)
            for (int x : {4, 6, 22, 24}) rear += strip(*it, x) > 0;
        ahead /= 90;
        near /= 18;
        flanks /= 72;
        rear /= 92;
        double thickness = median(width);
        if (thickness < 2 || thickness > 11 || near < .6 || ahead > .35 || flanks > .36) continue;
        double quality = rear - flanks - ahead - .04 * thickness;
        if (quality > best) {
            second = best;
            best = quality;
            chosen.reset();
            if (near >= .75 && ahead <= .28) chosen = Stroke{tip, sign * axis, span, support};
        } else
            second = std::max(second, quality);
    }
    if (!chosen || best - second <= .12) return {};
    if (radius < 200 &&
        (run.size() < .83 * span || cv::norm(chosen->xy + (span - 3) * chosen->axis) < radius + 5))
        return {};
    return chosen;
}

Colour averageColour(const Colours &v, int a, int b) {
    return std::accumulate(v.begin() + a, v.begin() + b, Colour{}) * (1. / (b - a));
}
Colour centreColour(const Image &im, int i, int j) {
    return (Colour(im(i, j - 1)) + Colour(im(i, j)) + Colour(im(i, j + 1))) * (1. / 3);
}

bool verified(const Image &im, const Matrix &inv, const Stroke &s, bool spot) {
    int rows = 12 + std::min(110, s.span - 3);
    bool valid = true;
    auto strip = sample(im, rows, 7, [&](int i, int j) {
        constexpr int offsets[] = {-10, -7, -1, 0, 1, 7, 10};
        auto p = project(inv, (s.xy + (i - 12) * s.axis + offsets[j] * across(s.axis)) / 200);
        if (i < 13 && j == 3 && !inside(im, p)) valid = false;
        return p;
    });
    if (!valid) return false;
    Colours core;
    Values contrast, darkness, jitter, radii;
    double front = 0;
    for (int i = 0; i < rows; ++i) {
        auto a = (Colour(strip(i, 0)) + Colour(strip(i, 1))) * .5;
        auto b = (Colour(strip(i, 5)) + Colour(strip(i, 6))) * .5;
        auto paperColour = (a + b) * .5, p = centreColour(strip, i, 3);
        core.push_back(p);
        if (i < 9) front += cv::norm(Colour(strip(i, 3)) - paperColour) / 9;
        if (i >= 12) {
            darkness.push_back(maxChannel(paperColour) - maxChannel(p));
            contrast.push_back(std::min(cv::norm(a - p), cv::norm(b - p)));
            if (i > 12) jitter.push_back(cv::norm(p - core[i - 1]));
        }
    }
    double jump = cv::norm(averageColour(core, 0, 10) - averageColour(core, 12, 22));
    double dark = median(darkness), near = mid(contrast, 0, 16);
    if (spot) return std::min(median(contrast), near) >= 45 && jump >= 30 && dark >= 35;
    if (s.support < 32 || (s.support < 42 && near < 90)) return false;
    for (int i = 0; i < s.span; ++i) radii.push_back(cv::norm(s.xy + i * s.axis));
    double r = median(radii);
    int circular = std::count_if(radii.begin(), radii.end(), [&](double v) { return std::abs(v - r) < 9; });
    return jump >= 42 && median(contrast) >= 45 && dark >= 25 && circular <= .55 * s.span && front <= 85 &&
           median(jitter) <= 11 && (near >= 45 || dark >= 35);
}

std::vector<Stroke> strokes(const Image &im, const Matrix &h, const Matrix &inv, Face face,
                            Cancel cancelled) {
    Mask clipped;
    auto mask = residual(im, h, face.outer, clipped);
    Gray depth, maxima;
    cv::distanceTransform(mask, depth, cv::DIST_L2, 5);
    cv::dilate(depth, maxima, {});
    Mask peaks = (depth >= 1.4) & (depth == maxima);
    std::vector<cv::Vec4i> lines;
    cv::HoughLinesP(peaks, lines, 1, CV_PI / 360, 10, 17, 14);
    auto length = [](cv::Vec4i v) { return std::hypot(v[0] - v[2], v[1] - v[3]); };
    std::stable_sort(lines.begin(), lines.end(), [&](auto a, auto b) { return length(a) > length(b); });
    if (lines.size() > 100) lines.resize(100);
    std::vector<Stroke> found;
    for (auto l : lines) {
        check(cancelled);
        auto s = stroke(mask, clipped, Point(l[0], l[1]), Point(l[2], l[3]), face.outer);
        if (s && cv::norm(s->xy) <= face.outer + face.margin && verified(im, inv, *s, face.outer < 200))
            found.push_back(*s);
    }
    std::stable_sort(found.begin(), found.end(), [](auto &a, auto &b) { return a.support > b.support; });
    return found;
}
