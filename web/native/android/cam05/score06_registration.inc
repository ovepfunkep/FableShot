// Pixel-to-paper calibration for a 400 mm five-colour face. Included by score06.cpp.
cv::Mat balancePaper(const cv::Mat3b &src) {
    std::vector<int> minima;
    for (int y = 0; y < src.rows; y += 4)
        for (int x = 0; x < src.cols; x += 4) {
            auto p = src(y, x);
            minima.push_back(std::min({p[0], p[1], p[2]}));
        }
    const double limit = percentile(minima, .9);
    std::vector<int> white[3];
    for (int y = 0; y < src.rows; y += 4)
        for (int x = 0; x < src.cols; x += 4) {
            auto p = src(y, x);
            int m = std::min({p[0], p[1], p[2]});
            if (m >= limit && m > 100)
                for (int c = 0; c < 3; c++)
                    white[c].push_back(p[c]);
        }
    if (white[0].size() < 100) return src;
    std::vector<double> levels;
    for (auto &channel : white)
        levels.push_back(percentile(channel, .5));
    auto sorted = levels;
    std::sort(sorted.begin(), sorted.end());
    if (sorted.back() / sorted.front() < 1.12) return src;
    cv::Mat3b lut(256, 1), dst;
    for (int i = 0; i < 256; i++)
        for (int c = 0; c < 3; c++)
            lut(i, 0)[c] = cv::saturate_cast<uchar>(i * std::clamp(sorted[1] / levels[c], .8, 1.25));
    cv::LUT(src, lut, dst);
    return dst;
}

bool ink(cv::Vec3b hsv, int band, bool scanning = false) {
    int h = hsv[0], s = hsv[1], v = hsv[2];
    bool vivid = v >= 40 && s >= 45;
    switch (band) {
    case 0:
        return vivid && h >= 14 && h <= 48;
    case 1:
        return vivid && (h <= 13 || h >= 164);
    case 2:
        return vivid && h >= 74 && h <= 138;
    case 3:
        return v < 155 && (!scanning || v > 15) && (s <= 125 || v < 70);
    default:
        return v >= 115 && s <= 95;
    }
}

Point ray(int degrees) {
    double angle = degrees * (CV_PI / 180.);
    return {std::cos(angle), std::sin(angle)};
}

// Audit independent half-degree-offset profiles, rejecting clipped rays.
struct RingSamples {
    std::vector<Point> points;
    std::vector<double> targets;
    int bands = 0;
    double medianMM = 0, p95MM = 0;
};
bool matchesRings(const cv::Mat &src, const Matrix &h, int rim = 200, RingSamples *observed = nullptr) {
    const bool reduced = rim < 200;
    const int countRays = reduced ? 540 : 720;
    const auto inv = h.inv();
    cv::Mat_<cv::Vec2f> map(countRays, 65);
    bool visible[720]{};
    for (int i = 0; i < countRays; ++i) {
        auto dir = ray(2 * (i % 180) + 1);
        visible[i] = true;
        for (int j = 0; j < 65; ++j) {
            auto p = dir * (((reduced && i >= 360 ? rim : 40 * (i / 180 + 1)) - 16 + .5 * j) / 200.);
            auto v = inv * cv::Vec3d(p.x, p.y, 1);
            double x = v[0] / v[2], y = v[1] / v[2];
            if (!(x >= 0 && y >= 0 && x <= src.cols - 1 && y <= src.rows - 1)) visible[i] = false;
            map(i, j) = visible[i] ? cv::Vec2f(float(x), float(y)) : cv::Vec2f();
        }
    }
    cv::Mat3b scans, ends(countRays, 2), hsv;
    cv::remap(src, scans, map, cv::noArray(), cv::INTER_LINEAR);
    for (int i = 0; i < countRays; i++)
        for (int k = 0; k < 2; k++)
            for (int c = 0; c < 3; c++) {
                uchar values[11];
                for (int j = 0; j < 11; j++)
                    values[j] = scans(i, k * 54 + j)[c];
                std::nth_element(values, values + 5, values + 11);
                ends(i, k)[c] = values[5];
            }
    cv::cvtColor(ends, hsv, cv::COLOR_BGR2HSV);
    std::vector<double> errors;
    std::array<int, 4> count{};
    for (int i = 0; i < countRays; i++) {
        int band = i / 180;
        if (!visible[i] || !ink(hsv(i, 0), band) || !ink(hsv(i, 1), reduced && band == 2 ? 4 : band + 1)) continue;
        cv::Vec3d left = ends(i, 0), right = ends(i, 1);
        double contrast = cv::norm(left - right);
        if (contrast < 50) continue;
        double loss[65], sum = 0, delta = 0;
        for (int j = 0; j < 65; j++) {
            cv::Vec3d p = scans(i, j);
            double r = std::min(cv::norm(p - right) / contrast, .65);
            sum += r;
            delta += std::min(cv::norm(p - left) / contrast, .65) - r;
            loss[j] = delta;
        }
        double best = *std::min_element(loss, loss + 64);
        if ((best + sum) / 65 >= .2) continue;
        double offset = 0;
        int n = 0;
        for (int j = 0; j < 64; j++)
            if (loss[j] <= best + 1e-4) {
                offset += j * .5 - 15.75;
                n++;
            }
        if (std::abs(offset / n) > 10) continue;
        if (observed) {
            double nominal = (reduced && band==2 ? rim : 40*(band+1))/200.;
            observed->points.push_back(ray(2*(i%180)+1)*(nominal+offset/n/200));
            observed->targets.push_back(nominal);
            observed->bands += count[band]==0;
        }
        ++count[band];
        errors.push_back(std::abs(offset / n));
    }
    if (observed && !errors.empty()) {
        observed->medianMM = percentile(errors, .5);
        observed->p95MM = percentile(errors, .95);
    }
    return errors.size() >= (reduced ? 270u : 216u) &&
           std::count_if(count.begin(), count.end(), [](int n) { return n >= 36; }) >= 3 &&
           percentile(errors, .5) <= 2 && percentile(errors, .95) <= (reduced ? 5 : 7);
}

std::optional<Matrix> ringAdjustment(const std::vector<Point> &samples, const std::vector<double> &targets) {
    const int n = int(samples.size());
    // Symmetric linear block fixes the otherwise undetermined rotation.
    Matrix h = Matrix::eye();
    cv::Mat1d J(n, 7), residual(n, 1), step;
    for (double sigma : {.06, .04, .025, .015, .008, .005, .005, .005}) {
        for (int i = 0; i < n; i++) {
            auto [x, y] = std::pair<double, double>(samples[i].x, samples[i].y);
            double divisor = h(2, 0) * x + h(2, 1) * y + 1;
            if (divisor <= 0) return {};
            auto p = project(h, samples[i]);
            double r = cv::norm(p);
            if (r < 1e-8) return {};
            double nx = p.x / r, ny = p.y / r, e = r - targets[i], z = e / sigma, w = 1 / (1 + z * z);
            double row[] = {x * nx, y * nx + x * ny, nx, y * ny, ny, -x * r, -y * r};
            for (int j = 0; j < 7; j++)
                J(i, j) = row[j] * (w / divisor);
            residual(i) = -e * w;
        }
        cv::SVD svd(J);
        if (svd.w.at<double>(6) <= svd.w.at<double>(0) * n * std::numeric_limits<double>::epsilon())
            return {};
        svd.backSubst(residual, step);
        if (!cv::checkRange(step)) return {};
        h += Matrix(step(0), step(1), step(2), step(1), step(3), step(4), step(5), step(6), 0);
    }
    cv::Mat1d sv;
    cv::SVD::compute(h, sv);
    if (cv::determinant(h) <= 0 || sv(0) > 10 * sv(2)) return {};
    return h;
}

Matrix refineProjection(const cv::Mat &src, const Matrix &h, Cancel cancelled) {
    RingSamples initial, candidate;
    matchesRings(src, h, 200, &initial);
    if (initial.points.size() < 216 || initial.medianMM < 1) return h;
    check(cancelled);
    auto adjustment = ringAdjustment(initial.points, initial.targets);
    if (!adjustment) return h;
    Matrix refined = *adjustment * h;
    // Require more supported arcs as well as a lower registration error.
    if (matchesRings(src, refined, 200, &candidate) &&
        candidate.points.size() >= 1.1 * initial.points.size() &&
        candidate.medianMM <= .5 * initial.medianMM && candidate.p95MM <= initial.p95MM + 1e-8)
        return refined;
    return h;
}

std::optional<Matrix> validatedFit(const cv::Mat &src, const Matrix &initial, Cancel cancelled, int rim = 200,
                                   const cv::Mat *original = nullptr, Matrix resize = Matrix::eye()) {
    const bool reduced = rim < 200;
    cv::Mat_<Point> xy(180, 520);
    for (int i = 0; i < 180; i++)
        for (int j = 0; j < 520; j++)
            xy(i, j) = ray(i * 2) * (j * .0025);
    cv::perspectiveTransform(xy, xy, initial.inv());
    cv::Mat map;
    xy.convertTo(map, CV_32F);
    cv::Mat3b hsv;
    cv::remap(src, hsv, map, cv::noArray(), cv::INTER_LINEAR);
    cv::cvtColor(hsv, hsv, cv::COLOR_BGR2HSV);
    std::vector<Point> samples;
    std::vector<double> targets;
    int bands = 0;
    for (int band = 0; band < (reduced ? 3 : 4); band++) {
        check(cancelled);
        const double radius = reduced && band == 2 ? rim / 200. : std::array<double, 4>{.2, .4, .6, .8}[band];
        auto start = samples.size();
        for (int i = 0; i < 180; i++) {
            int inner[521]{}, outer[521]{};
            for (int j = 0; j < 520; j++) {
                inner[j + 1] = inner[j] + ink(hsv(i, j), band, true);
                outer[j + 1] = outer[j] + ink(hsv(i, j), reduced && band == 2 ? 4 : band + 1, true);
            }
            double best = 0;
            int index = 0;
            for (int j = 20; j < 500; j++) {
                int a = inner[j + 1] - inner[j - 19], b = outer[j + 21] - outer[j + 1];
                double d = std::abs(.0025 * j - radius);
                if (a < 12 || b < 12 || d > .35 * radius) continue;
                double support = (a + b) * (1 - .05 * d);
                if (support > best) {
                    best = support;
                    index = j;
                }
            }
            if (index) {
                samples.push_back(ray(i * 2) * (.0025 * index));
                targets.push_back(radius);
            }
        }
        bands += samples.size() != start;
    }
    if (samples.size() < (original ? 155u : 180u) || bands < 3) return {};
    auto adjustment = ringAdjustment(samples,targets);
    if (!adjustment) return {};
    auto h = *adjustment * initial;
    if (!original) return matchesRings(src,h,rim) ? std::optional<Matrix>(h) : std::nullopt;

    // Locate the actual colour plateaus on the source pixels. The initial
    // transform may be a few mm off on a small, tilted or clipped face.
    h = h * resize;
    for (int attempt = 0; attempt <= 3; ++attempt) {
        check(cancelled);
        RingSamples observed;
        if (matchesRings(*original,h,rim,&observed)) return h;
        if (attempt==3 || observed.points.size()<150 || observed.bands<3) break;
        adjustment = ringAdjustment(observed.points,observed.targets);
        if (!adjustment) break;
        h = *adjustment * h;
    }
    return {};
}

std::optional<Matrix> registerRings(const cv::Mat &original, bool outer, Cancel cancelled, bool nearest = false,
                                    int rim = 200, std::vector<Matrix>* strip = nullptr, bool retry = false,
                                    const Matrix *primary = nullptr) {
    const bool reduced = rim < 200, rescue = reduced || retry;
    const double ratio = rescue ? std::min(1.,900./std::max(original.rows,original.cols)) : 1.;
    const double shift = (ratio-1)*.5;
    const Matrix resize(ratio,0,shift,0,ratio,shift,0,0,1);
    cv::Mat src = original;
    if (ratio<1) cv::resize(original,src,{},ratio,ratio,cv::INTER_AREA);
    cv::Mat3b hsv;
    cv::cvtColor(src, hsv, cv::COLOR_BGR2HSV);
    int size = std::max(3, cvRound(std::min(src.rows, src.cols) / (rescue ? 100. : outer ? 35. : 45.)) | 1);
    auto kernel = cv::getStructuringElement(cv::MORPH_ELLIPSE, {size, size});
    std::vector<Matrix> fits;
    if (primary) fits.push_back(*primary);
    for (int band = outer ? 1 : 0; band <= (outer ? 2 : 0); band++) {
        cv::Mat1b mask(src.size());
        if (!outer)
            cv::inRange(hsv, cv::Scalar(14, 65, 125), cv::Scalar(46, 255, 255), mask);
        else
            for (int y = 0; y < src.rows; y++)
                for (int x = 0; x < src.cols; x++)
                    mask(y, x) = ink(hsv(y, x), band);
        cv::morphologyEx(mask, mask, cv::MORPH_CLOSE, kernel);
        if (!outer) cv::morphologyEx(mask, mask, cv::MORPH_OPEN, kernel);
        std::vector<std::vector<cv::Point>> contours;
        cv::findContours(mask, contours, cv::RETR_EXTERNAL,
                         outer ? cv::CHAIN_APPROX_SIMPLE : cv::CHAIN_APPROX_NONE);
        std::stable_sort(contours.begin(), contours.end(),
                         [](auto &a, auto &b) { return cv::contourArea(a) > cv::contourArea(b); });
        for (int i = 0; i < std::min(int(contours.size()), rescue ? 12 : outer ? 8 : 1); i++) {
            check(cancelled);
            std::vector<cv::Point> hull;
            cv::convexHull(contours[i], hull);
            if (hull.size() < 5 || cv::contourArea(hull) < src.total() * (rescue ? .002 : outer ? .01 : .0025)) continue;
            auto e = cv::fitEllipse(hull);
            double x = e.center.x, y = e.center.y, a = e.size.width, b = e.size.height;
            if (!outer) {
                double r = (a + b) / .8;
                if (r > 0 && std::isfinite(r))
                    return validatedFit(src, Matrix(1 / r, 0, -x / r, 0, 1 / r, -y / r, 0, 0, 1), cancelled);
                return {};
            }
            if (!(x >= 0 && x < src.cols && y >= 0 && y < src.rows && std::min(a, b) >= 1 &&
                  std::min(a, b) >= (rescue ? .25 : .5) * std::max(a, b) && std::isfinite(e.angle)))
                continue;
            double theta = e.angle * (CV_PI / 180.), c = std::cos(theta), s = std::sin(theta);
            double k = band == 1 ? .8 : 1.2;
            double u = c * c * k / a + s * s * k / b, v = c * s * (k / a - k / b),
                   w = s * s * k / a + c * c * k / b;
            auto found =
                validatedFit(src, Matrix(u, v, -u * x - v * y, v, w, -v * x - w * y, 0, 0, 1), cancelled, rim,
                             rescue ? &original : nullptr, resize);
            if (found) fits.push_back(*found);
        }
    }
    auto center = [](const Matrix &h) { return project(h.inv(), {0, 0}); };
    auto separation = [&](const Matrix &a, const Matrix &b) { return cv::norm(project(a, center(b))); };
    std::vector<Matrix> unique;
    for (const auto &h : fits)
        if (std::none_of(unique.begin(), unique.end(), [&](const auto &u) { return separation(u,h) <= .05; }))
            unique.push_back(h);
    if (unique.empty() || (!nearest && unique.size() > 1)) return {};

    // Compare printed centres in source pixels before considering contacts.
    Point middle(original.cols * .5, original.rows * .5);
    double best = 1e30, second = 1e30;
    std::optional<Matrix> chosen;
    auto consider = [&](const Matrix &h) {
        double d = cv::norm(center(h) - middle);
        if (d >= best) {
            second = std::min(second, d);
            return false;
        }
        second = best;
        best = d;
        chosen = h;
        return true;
    };
    if (rim == 100) {
        // A complete vertical strip is one target. Cropped pairs cannot
        // establish spot numbers. A single-spot profile cannot use a strip.
        auto ordered = unique;
        std::stable_sort(ordered.begin(), ordered.end(), [&](const auto &a, const auto &b) {
            return center(a).y < center(b).y;
        });
        auto spaced = [&](const Matrix &u, const Matrix &v) {
            for (double d : {separation(u,v), separation(v,u)})
                if (!(d >= .85 && d <= 1.65)) return false;
            return true;
        };
        for (size_t j = 1; j + 1 < ordered.size(); ++j) {
            check(cancelled);
            const auto &mid = ordered[j];
            bool found = false;
            for (size_t i = 0; i < j && !found; ++i) {
                if (!spaced(ordered[i], mid)) continue;
                for (size_t k = j + 1; k < ordered.size(); ++k) {
                    Point a = center(mid) - center(ordered[i]), b = center(ordered[k]) - center(mid);
                    if (std::min(a.y,b.y) <= std::max(std::abs(a.x),std::abs(b.x)) ||
                        a.dot(b) < .97 * cv::norm(a) * cv::norm(b) || !spaced(mid, ordered[k])) continue;
                    if (!strip) return {};
                    if (consider(mid)) *strip = {ordered[i], mid, ordered[k]};
                    found = true;
                    break;
                }
            }
        }
    }
    if (!strip)
        for (const auto &h : unique) consider(h);
    if (second - best <= .5) {
        if (strip) strip->clear();
        return {};
    }
    return chosen;
}
