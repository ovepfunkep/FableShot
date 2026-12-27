// Same polar measurements as shaft_clearance.py. Column 32 is the proposed
// ring, each column is 0.25 nominal mm. Rows 40..44 pass through the core.
namespace clearance {
struct Scan {
    Image pixels;
    int radius;

    int light(int i, int j) const { return int(maxChannel(pixels(i, j))); }

    // Ink transition across two different bands, or a narrow minimum
    // between two bright flanks within the same band.
    int contrast(int i, int j) const {
        auto a = pixels(i, j - 5), b = pixels(i, j + 5);
        switch (radius) {
        case 40: return (a[1] - a[0]) - (b[1] - b[0]);
        case 80: return (a[2] - a[0]) - (b[2] - b[0]);
        case 120: return (a[0] - a[2]) - (b[0] - b[2]);
        case 160: return light(i, j + 5) - light(i, j - 5);
        default: return std::min(light(i, j - 5), light(i, j + 5)) - light(i, j);
        }
    }

    int peak(int i, int first, int last) const {
        // A sharp transition can give an entire plateau of equal maxima.
        // Use its middle, rejecting a valley between distinct peaks.
        int total = 0, count = 1, value = contrast(i, first);
        for (int j = first + 1; j <= last; ++j) {
            int v = contrast(i, j);
            if (v > value) {
                total = count = 0;
                value = v;
            }
            if (v == value) {
                total += j - first;
                ++count;
            }
        }
        int minimum = radius == 40 ? 65 : radius == 80 ? 140 : radius == 120 ? 80 : radius == 160 ? 90 : 12;
        int best = first + cvRound(double(total) / count);
        return value >= minimum && contrast(i, best) == value ? best : -1;
    }

    std::optional<std::pair<double, int>> line() const {
        Values sides;
        int support = 0;
        for (int start : {0, 20}) {
            Values peaks;
            for (int i = start; i < start + 20; ++i) {
                int j = peak(i, 12, 52);
                if (j >= 0 && light(i, j - 5) > (radius == 160 ? 12 : 110) &&
                    light(i, j + 5) > (radius == 120 ? 12 : 110))
                    peaks.push_back(j);
            }
            if (peaks.size() < 10) continue;
            double mid = median(peaks);
            peaks.erase(std::remove_if(peaks.begin(), peaks.end(),
                                       [mid](double j) { return std::abs(j - mid) > 3; }), peaks.end());
            if (peaks.size() < 10) continue;
            support += int(peaks.size());
            sides.push_back(median(peaks));
        }
        if (support < 14 || std::abs(sides.front() - sides.back()) > 6) return {};
        return std::make_pair(median(sides), int(sides.size()));
    }

    bool gap(double line, double edge, int centre) const {
        Values visible, core;
        for (int i = 40; i < 45; ++i) {
            int p = peak(i, std::max(12, int(std::ceil(line - 4))), std::min(52, int(std::floor(line + 4))));
            if (p >= 0) visible.push_back(p);
            for (int j = centre - 2; j <= centre + 2; ++j) core.push_back(light(i, j));
        }
        if (visible.size() < 4) return false;
        auto bounds = std::minmax_element(visible.begin(), visible.end());
        int mid = cvRound(median(visible));
        if (*bounds.second - *bounds.first > 4 || edge - (mid - 32) * .25 < .5) return false;
        // Check the colour of the entire exposed strip, not a few white fibres.
        Image strip;
        cv::cvtColor(pixels(cv::Rect(mid + 4, 40, 3, 5)), strip, cv::COLOR_BGR2HSV);
        double minimum = std::max(125., median(core) + 55);
        for (auto hsv : strip)
            if (hsv[2] < minimum || !ink(hsv, radius / 40)) return false;
        return true;
    }

    bool overlap(double line, int sides, int centre, double margin) const {
        if (centre - line > 4 * (margin - .5)) return false;
        Values levels, core, rim;
        for (int i = 0; i < 40; ++i) {
            int level = 0;
            for (int j = 12; j <= 52; ++j) level = std::max(level, light(i, j));
            levels.push_back(level);
        }
        double paper = median(levels);
        std::array<int, 5> lip;
        for (int i = 40; i < 45; ++i) {
            int end = centre + cvRound(4 * margin);
            rim.push_back(light(i, end));
            for (int j = centre - 8; j < end; ++j) {
                int v = light(i, j);
                if (v > std::min(105., paper / 2)) return false;
                core.push_back(v);
            }
            int j = centre;
            while (j >= 0 && light(i, j) <= 105) --j;
            lip[i - 40] = j;
        }
        auto [lo, hi] = std::minmax_element(lip.begin(), lip.end());
        if (3 * median(core) > paper || median(rim) > 105 ||
            *hi + .5 > std::min(line - 6, centre - 3 * margin))
            return false;
        if (*lo >= 4 && centre - *lo - .5 <= 8 * margin && *hi - *lo <= 5) {
            Values outer;
            for (int i = 40; i < 45; ++i) {
                int j = lip[i - 40];
                if (light(i, j - 3) - light(i, j + 3) < (sides == 1 ? 100 : 80)) return false;
                for (int k = 40; k < i; ++k)
                    if (difference(pixels(i, j - 4), pixels(k, lip[k - 40] - 4)) > 50) return false;
                int level = 0;
                for (int k = centre + 12; k <= std::min(pixels.cols - 1, centre + cvRound(12 * margin)); ++k)
                    level = std::max(level, light(i, k));
                outer.push_back(level);
            }
            return radius == 120 ? sides == 2 : median(outer) >= 130;
        }
        // On a thin line a shaft pointing inwards may hide the inner lip.
        // Require a compact outer cap at the expected distance on all rays.
        if (radius % 40 == 0 || *hi >= line - 16) return false;
        int first = pixels.cols, last = 0;
        for (int i = 40; i < 45; ++i) {
            int j = centre;
            while (j < pixels.cols && light(i, j) < 115) ++j;
            if (j == pixels.cols) return false;
            first = std::min(first, j - centre);
            last = std::max(last, j - centre);
        }
        return first >= 4 * margin && last <= 4 * (margin + 2) && last - first <= 3;
    }
};

void verify(const Image &im, const Matrix &inv, double unit, Face face, Hit &hit) {
    const double d = cv::norm(hit.mm), edge = d - face.margin, margin = face.margin;
    const int radius = 20 * cvRound((edge - hit.ringOffset) / 20);
    const double delta = edge - hit.ringOffset - radius;
    if (margin < 2.5 || margin > 4 || unit * margin < 3.5 || radius < 20 || radius >= face.outer ||
        radius == 140 || std::abs(delta) > hit.tolerance || std::abs(delta) >= 5 || hit.tolerance > 5)
        return;
    if (delta > 0) {
        if (radius == 120 || delta <= .25 || (hit.uncertain && unit < 3)) return;
    } else if (hit.uncertain || radius == 160 || delta > -1) return;
    int centre = cvRound(32 + 4 * (d - radius));
    if (centre < 8 || centre >= 89 - cvRound(4 * margin)) return;
    double angle = std::atan2(hit.mm.y, hit.mm.x);
    Strip grid(45, 89);
    for (int i = 0; i < grid.rows; ++i) {
        double arc = i < 40 ? (i < 20 ? -1 : 1) * (4.5 + .5 * (i % 20)) : .5 * (i - 42);
        double a = angle + arc / radius;
        Point ray(std::cos(a), std::sin(a));
        for (int j = 0; j < grid.cols; ++j) {
            Point p = project(inv, ray * ((radius + .25 * j - 8) / 200));
            if (p.x < 0 || p.y < 0 || p.x >= im.cols - 1 || p.y >= im.rows - 1) return;
            grid(i, j) = cv::Point2f(p);
        }
    }
    Scan scan{{}, radius};
    cv::remap(im, scan.pixels, grid, {}, cv::INTER_LINEAR);
    auto evidence = scan.line();
    if (!evidence) return;
    auto [line, sides] = *evidence;
    if (delta > 0) {
        if (scan.gap(line, edge - radius, centre)) hit.tolerance = .25;
    } else if (scan.overlap(line, sides, centre, margin)) hit.tolerance = 1;
}
} // namespace clearance
