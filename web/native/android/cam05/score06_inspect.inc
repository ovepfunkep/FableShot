// Final single-frame pass, corresponding to shaft_print.inspect_contacts.
// Keep photo coordinates for occlusions and paper coordinates for scoring.
// After merging guides, traces remain the original independent measurements.
struct Inspection {
    const Image &im;
    const Matrix &h;
    Matrix inv;
    double unit;
    Hits &hits;
    Traces &traces;
    Points origins;
    Cancel cancelled;

    Point sensor(Point xy) const { return project(inv, xy / 200); }
    Point tip(size_t i) const { return sensor(hits[i].mm); }
    Hit propose(Point p) const {
        Hit result{paper(h, p), 5, true};
        divider(im, inv, result);
        return result;
    }
    bool clearOf(Point p, double gap, int skip = -1) const {
        for (int j = 0; j < int(hits.size()); ++j)
            if (j != skip && distance(tip(j), p) < gap) return false;
        return true;
    }
    bool separate(Point xy, double gap, int skip = -1) const {
        for (int j = 0; j < int(hits.size()); ++j)
            if (j != skip && distance(hits[j].mm, xy) < gap) return false;
        return true;
    }
    void erase(int i) {
        hits.erase(hits.begin() + i);
        origins.erase(origins.begin() + i);
    }
    void drop(int i) {
        erase(i);
        traces.erase(traces.begin() + i);
    }
    void put(int index, Point pt, Point origin) {
        if (index < 0) {
            hits.push_back(propose(pt));
            origins.push_back(origin);
        } else {
            hits[index] = propose(pt);
            origins[index] = origin;
        }
    }

    // A strip of paper bounded by two independent, longer shafts can
    // look like a taper. Require a bright flat centre and two dark cores.
    bool paperStrip(Point p, Point axis) const {
        Point n = across(axis);
        double left = 0, right = 0;
        for (const auto &t : traces) {
            if (t.axis.dot(axis) < .99) continue;
            double length = distance(t.origin, t.tip), along = (p - t.origin).dot(t.axis);
            if (along < 36 * unit || along + 12 * unit > length) continue;
            double offset = (t.origin + along * t.axis - p).dot(n);
            double gap = std::abs(offset) - (t.base + (t.width - t.base) * along / length);
            if (gap <= 0 || gap >= 10 * unit) continue;
            auto &side = offset > 0 ? right : left;
            if (!side || std::abs(offset) < std::abs(side)) side = offset;
        }
        if (!left || !right) return false;
        double offsets[] = {left, -1.5 * unit, 0, 1.5 * unit, right};
        auto strip = sample(im, 32, 5, [&](int i, int j) {
            return p - (i + 5) * unit * axis + offsets[j] * n;
        });
        int paperRows = 0;
        for (int i = 0; i < 32; ++i) {
            auto a = strip(i, 1), b = strip(i, 2), c = strip(i, 3);
            paperRows += maxChannel(b) > 140 && difference(a, b) < 30 && difference(a, c) < 30 &&
                         difference(b, c) < 30 && maxChannel(strip(i, 0)) < 90 && maxChannel(strip(i, 4)) < 90;
        }
        return paperRows >= 24;
    }

    template <class Candidate>
    bool paperGap(const Candidate &t) const {
        return paperStrip(t.tip, t.axis) ||
               (distance(t.tip, t.origin) > 76 * unit &&
                paperStrip(t.origin + 40 * unit * t.axis, t.axis));
    }

    // A tangent to the printed black band lacks an independent dark core.
    bool inkChord(const Trace &t) const {
        if (margin(t.origin) > t.base) return false;
        Point a = paper(h, t.origin), b = paper(h, t.tip);
        double start = cv::norm(a), end = cv::norm(b), length = distance(a, b);
        if (std::min(start, end) < 110 || std::max(start, end) > 170 ||
            length < 40 || std::abs(start - end) > .5 * length) return false;
        auto strip = brightness(sample(im, 21, 3, [&](int i, int j) {
            double f = .1 + .04 * i, width = t.base + f * (t.width - t.base);
            return t.origin + f * (t.tip - t.origin) + (j - 1) * 1.5 * width * across(t.axis);
        }));
        if (median(column(strip, 1)) >= 90) return false;
        for (int j : {0, 2}) {
            int ink = 0, paperRows = 0;
            for (int i = 0; i < 21; ++i) {
                ink += std::abs(strip(i, j) - strip(i, 1)) < 20;
                paperRows += strip(i, 2 - j) > 140;
            }
            if (ink >= 16 && paperRows >= 10) return true;
        }
        return false;
    }

    double margin(Point p) const { return std::min({p.x, p.y, im.cols - p.x, im.rows - p.y}); }

    // Look for visible print along a stripe pointing at a darker shaft.
    // Only extrapolate beyond a false stop near the black band.
    bool printedShadow(const Trace &t) const {
        double length = distance(t.origin, t.tip) / unit;
        if (length < 40) return false;
        double r = radialDistance(h, t.tip);
        Point normal = across(t.axis);
        std::vector<std::pair<const Trace *, bool>> anchors;
        for (const auto &q : traces) {
            if (&t == &q || !q.support || distance(q.origin, q.tip) < 40 * unit) continue;
            Point delta = (q.tip - t.tip) / unit;
            double ahead = delta.dot(t.axis);
            bool shared = cv::norm(delta) <= 8 && t.axis.dot(q.axis) < .8;
            if (unit < 2 && q.support > t.support && std::abs(t.axis.dot(q.axis)) < .8 &&
                distance(t.origin, q.tip) <= 6 * unit) shared = true;
            if (shared || (r >= 112 && r <= 168 && ahead >= -6 &&
                           std::abs(delta.dot(normal)) <= 6 + .02 * std::max(0., ahead)))
                anchors.emplace_back(&q, shared);
        }
        if (anchors.empty()) return false;

        int start = 3 - std::min(400, int(length));
        double offsets[] = {-9, -6, 0, 6, 9};
        auto strip = sample(im, (18 - start) / 2 + 1, 5, [&](int i, int j) {
            return t.tip + (start + 2 * i) * unit * t.axis + offsets[j] * unit * normal;
        }, cv::BORDER_CONSTANT);
        int blue = 0, red = 0, white = 0, black = 0, lastWhite = start;
        Values body;
        auto spread = [](Colour c) { return maxChannel(c) + maxChannel(-c); };
        for (int i = 0; i < strip.rows; ++i) {
            int d = start + 2 * i;
            Colour core = strip(i, 2), left = strip(i, 1), right = strip(i, 3);
            double light = maxChannel(core), lo = std::min(maxChannel(left), maxChannel(right));
            double hi = std::max(maxChannel(left), maxChannel(right));
            if (d <= -4) {
                body.push_back(light);
                auto ink = [&](int sign) {
                    if (sign * (core[0] - core[2]) <= 15) return false;
                    for (int j : {0, 4}) {
                        Colour flank = strip(i, j);
                        if (sign * (flank[0] - flank[2]) > 65 && maxChannel(flank) - light >= 25)
                            return true;
                    }
                    return false;
                };
                blue += ink(1);
                red += ink(-1);
                if (lo > 165 && std::max(spread(left), spread(right)) < 40 && light > 85 &&
                    spread(core) < 40 && lo - light > 25) {
                    ++white;
                    lastWhite = d;
                    black = 0;
                }
            }
            if (d > lastWhite && d <= lastWhite + 24 && hi < 125 && lo - light >= 18 && light < 65)
                ++black;
        }
        // Silver shafts can be brighter than their shadow. Look for long
        // stretches of both inks and a stronger contact at one end.
        if (unit < 2 && std::min(red, blue) >= 12)
            for (auto [q, shared] : anchors)
                if (shared && q->support > t.support) return true;
        bool crossing = white >= 10 && black >= 4;
        if (!crossing && (blue < 8 || red < 8)) return false;
        double limit = std::min(90., median(body) - 12);
        for (auto [q, shared] : anchors) {
            if (!crossing && !shared) continue;
            auto shaft = sample(im, 17, 1, [&](int i, int) {
                return q->origin + (.1 + .05 * i) * (q->tip - q->origin);
            });
            if (median(column(brightness(shaft), 0)) < limit) return true;
        }
        return false;
    }

    // The paper colour persists under a shadow converging on a real shaft.
    bool castShadow(const Trace &t, const Trace &q) const {
        if (t.support >= q.support || t.axis.dot(q.axis) > .8 ||
            distance(t.tip, q.tip) > t.width + q.width || margin(t.origin) < t.base ||
            std::min(distance(t.origin, t.tip), distance(q.origin, q.tip)) < 18 * unit) return false;
        bool valid = true;
        auto pixels = sample(im, 7, 4, [&](int i, int j) {
            double along = (i + 10) * unit;
            Point p = j == 3 ? q.tip - along * q.axis :
                      t.tip - along * t.axis + (j - 1) * 1.7 * t.width * across(t.axis);
            valid &= inside(im, p);
            return p;
        }, cv::BORDER_CONSTANT);
        if (!valid) return false;
        auto light = brightness(pixels);
        if (median(column(light, 3)) >= 90 || median(column(light, 1)) <= 110) return false;
        auto spread = [](Colour c) { return maxChannel(c) + maxChannel(-c); };
        int saturated = 0, similar[2]{};
        for (int i = 0; i < 7; ++i) {
            Colour shade = pixels(i, 1);
            saturated += spread(shade) > 60;
            for (int j : {0, 2})
                similar[j / 2] += light(i, j) - light(i, 1) > 25 &&
                                  spread(Colour(pixels(i, j)) - shade) < 45;
        }
        return saturated >= 4 && std::max(similar[0], similar[1]) >= 5;
    }

    std::optional<Point> reverseContact(const Trace &t) const {
        double length = distance(t.origin, t.tip) / unit;
        if (t.uncertain && margin(t.tip) < unit && length > 60) {
            // A clipped tip can be the camera end of a reversed fit.
            int n = int(length);
            auto path = [&](int i) { return t.tip - i * unit * t.axis; };
            auto strip = brightness(sample(im, n, 3, [&](int i, int j) {
                return path(i) + (j - 1) * .4 * t.width * across(t.axis);
            }));
            auto core = coreLight(strip, 1);
            int k = 0;
            while (k < n && core[k] <= 125) ++k;
            if (k >= 36 && k <= n - 10) {
                Values body;
                int dark = 0, bright = 0;
                for (int i = 5; i < k - 2; ++i)
                    for (int j = 0; j < 3; ++j) {
                        body.push_back(strip(i, j));
                        dark += strip(i, j) < 95;
                    }
                for (int i = k + 1; i < k + 9; ++i)
                    for (int j = 0; j < 3; ++j) bright += strip(i, j) > 140;
                if (median(body) < 65 && dark > .9 * body.size() && bright == 24)
                    return path(k) + t.width * t.axis;
            }
        }
        if (t.width >= 2.5 * unit || t.support < 40 || t.base < 3 * unit) return {};
        auto strip = scan(im, 76, 5, [&](int i, int j) {
            constexpr int offsets[] = {-6, -1, 0, 1, 6};
            Point p = i < 33 ? t.origin + (i - 12) * unit * t.axis : t.tip + (i - 39) * unit * t.axis;
            return p + offsets[j] * unit * across(t.axis);
        }, 76);
        if (strip.empty()) return {};
        auto core = coreLight(strip, 2);
        Values contrast;
        for (int i = 18; i < 33; ++i)
            contrast.push_back(std::min(strip(i, 0), strip(i, 4)) - core[i]);
        // The narrow end is a reflection on continuous material. Require
        // a puncture and two exposed flanks at the opposite end.
        if (low(core, 0, 8) < 150 || low(core, 10, 15) > 45 || median(contrast) < 60 ||
            high(core, 33, 76) > 115 || high(core, 33, 76) - low(core, 33, 76) > 50) return {};
        return t.origin + .5 * t.base * t.axis;
    }

    void filter(int radius) {
        Traces entering;
        for (auto &t : traces) {
            origins.push_back(paper(h, t.origin));
            if (cv::norm(origins.back()) > radius) entering.push_back(t);
        }
        for (int i = int(traces.size()) - 1; i >= 0; --i) {
            const auto &t = traces[i];
            if (radius == 200 &&
                (paperGap(t) || inkChord(t) || printedShadow(t) ||
                 std::any_of(traces.begin(), traces.end(), [&](const Trace &q) {
                     return duplicateFit(t, q) || vane(im, unit, t, q) || castShadow(t, q);
                 })))
                drop(i);
            else if (cv::norm(origins[i]) < radius &&
                     std::any_of(entering.begin(), entering.end(),
                                 [&](const Trace &q) { return falseBranch(im, t, q); }))
                drop(i);
        }
    }

    void refineContacts() {
        for (int i = int(traces.size()) - 1; i >= 0; --i) {
            check(cancelled);
            auto &t = traces[i];
            auto reverse = reverseContact(t);
            if (reverse && radialDistance(h, *reverse) <= 200 && clearOf(*reverse, 10 * unit + 1e-8, i)) {
                origins[i] = hits[i].mm;
                hits[i] = propose(*reverse);
                continue;
            }
            if (unit >= 2) {
                auto tips = reversedGroup(im, unit, t, traces);
                if (!tips.empty() && std::all_of(tips.begin(), tips.end(), [&](Point p) {
                        return radialDistance(h, p) <= 200 && clearOf(p, 6 * unit + 1e-8, i);
                    })) {
                    Point origin = hits[i].mm;
                    put(i, tips.front(), origin);
                    if (tips.size() == 2) put(-1, tips.back(), origin);
                    continue;
                }
                auto p = refinedContact(im, t, unit);
                if (p && radialDistance(h, *p) <= 200 && clearOf(*p, 2 * t.width + 1e-8, i)) {
                    // Keep the entire weak trace occupied during the neighbour search.
                    if (!t.uncertain) t.tip = *p;
                    t.uncertain = true;
                    hits[i] = propose(*p);
                } else if (!hits[i].ringOffset && hits[i].tolerance == 3.5) {
                    hits[i].ringOffset = secondaryDivider(im, inv, hits[i].mm, false);
                }
            } else if (blackArc(im, h, inv, t)) {
                drop(i);
                continue;
            }
            auto p = throughBlack(im, h, unit, t);
            if (!p) {
                auto hole = holeOnBlack(im, h, unit, t);
                if (hole && clearOf(*hole, 10 * unit + 1e-8, i)) hits[i] = propose(*hole);
                continue;
            }
            if (std::any_of(traces.begin(), traces.end(), [&](const Trace &q) {
                    return &q != &t && q.uncertain && t.axis.dot(q.axis) >= .99 &&
                           distance(*p, q.origin) < t.width + q.base &&
                           std::abs((q.tip - t.tip).dot(across(t.axis))) < t.width + q.width;
                }))
                drop(i);
            else if (separate(paper(h, *p), 10 + 1e-8, i))
                hits[i] = propose(*p);
        }
        // Keep measured positions and dividers when two tips merge into
        // one dark patch, but use the uncertainty of an obscured contact.
        for (size_t i = 0; i < traces.size(); ++i) {
            if (hits[i].tolerance < 5 && std::any_of(traces.begin(), traces.end(), [&](const Trace &q) {
                    return &q != &traces[i] && joinedTips(im, unit, traces[i], q);
                })) {
                hits[i].tolerance = 5;
                hits[i].uncertain = true;
            }
        }
    }

    void mergeStroke(const Stroke &s) {
        if (!separate(s.xy, 20)) return;
        int replace = -1;
        for (int i = 0; i < int(hits.size()); ++i) {
            Point d = hits[i].mm - s.xy;
            double along = d.dot(s.axis), width = std::abs(d.dot(across(s.axis)));
            double cosine = direction(origins[i] - hits[i].mm).dot(s.axis);
            if (width < 8 && std::abs(cosine) > .95 && along > -100 && along < s.span + 36) {
                if (cosine < -.97 && distance(origins[i], s.xy) < 14 && along > 25 && along < s.span - 20 &&
                    replace < 0)
                    replace = i;
                else
                    return;
            } else if (along > 20 && along < s.span + 10 && width < 5)
                return;
        }
        put(replace, sensor(s.xy), s.xy + s.span * s.axis);
    }

    // Two fragments split by vanes can yield two apparent tips. Both fits
    // must lie on the same pair of edges before we collapse them.
    bool fragmentPair(const Guide &g, const Points &starts) {
        Point axis = g.axis, n = across(axis);
        double span = distance(g.origin, g.tip) / unit;
        std::vector<std::tuple<double, int, double>> pieces;
        for (int i = 0; i < int(hits.size()); ++i) {
            Point d = (g.tip - tip(i)) / unit;
            double x = d.dot(axis);
            if (std::abs(d.dot(n)) > 3 || x <= -3 || x >= span - 12) continue;
            double cosine = direction(tip(i) - starts[i]).dot(axis);
            if (std::abs(cosine) > .98) pieces.emplace_back(x, i, cosine);
        }
        if (pieces.size() != 2) return false;
        std::sort(pieces.begin(), pieces.end());
        auto [front, i, face] = pieces[0];
        auto [back, j, rear] = pieces[1];
        auto between = [&, lo = front, hi = back](Point p) {
            Point d = (g.tip - p) / unit;
            return std::abs(d.dot(n)) < 6 && lo < d.dot(axis) && d.dot(axis) < hi;
        };
        bool reverse = g.dark && face > 0 && rear < 0 && front > 20 &&
                       distance(starts[i], starts[j]) < 10 * unit && between(starts[i]) && between(starts[j]);
        if (!reverse) {
            if (rear < 0 || back - front < 20 || !hits[j].uncertain) return false;
            if (face < 0) {
                if (distance(starts[i], g.tip) >= 6 * unit) return false;
                reverse = true;
            } else if (front > 20 || !hits[i].uncertain || std::abs((g.tip - starts[i]).dot(n)) >= 4 * unit ||
                       (g.tip - starts[i]).dot(axis) <= (back + 12) * unit)
                return false;
        }
        if (reverse) hits[i] = propose(g.tip);
        origins[i] = paper(h, g.origin);
        erase(j);
        return true;
    }

    bool rearPiece(const Trace &t, const Guides &guides) const {
        if (t.base < 2 * t.width) return false;
        for (const auto &other : traces) {
            Point delta = (other.tip - t.tip) / unit;
            if (t.axis.dot(other.axis) < .995 || delta.dot(t.axis) < 45 ||
                std::abs(delta.dot(across(t.axis))) > 10) continue;
            for (const auto &g : guides) {
                if (distance(g.tip, other.tip) > 6 * unit || g.axis.dot(t.axis) < .99 ||
                    (g.origin - t.tip).dot(t.axis) > 18 * unit) continue;
                if (std::min(std::abs((t.tip - g.tip).dot(across(g.axis))),
                             std::abs((t.tip - other.tip).dot(across(other.axis)))) < 4 * unit)
                    return true;
            }
        }
        return false;
    }

    void mergeGuide(const Guide &g) {
        Points starts;
        for (auto p : origins) starts.push_back(sensor(p));
        if (fragmentPair(g, starts)) return;
        int replace = -1;
        for (int i = 0; i < int(hits.size()); ++i) {
            Point d = (g.tip - tip(i)) / unit;
            if (cv::norm(d) < 16) return;
            Point previous = tip(i) - starts[i], u = direction(previous);
            double cosine = u.dot(g.axis);
            if (std::abs(cosine) < .97) continue;
            double along = d.dot(g.axis), rear = along + previous.dot(g.axis) / unit;
            if (std::max(along, rear) < -8 || std::min(along, rear) > distance(g.origin, g.tip) / unit + 8)
                continue;
            if (std::abs(d.dot(across(g.axis))) > 8 &&
                std::max(std::abs(d.dot(across(u))), std::abs((g.origin - tip(i)).dot(across(u))) / unit) > 8)
                continue;
            if (cosine < 0 || along < 16 || replace >= 0 || (cv::norm(hits[i].mm) < 145 && along < 45))
                return;
            if (along >= 45) {
                auto extension = sample(im, int(std::ceil(along)) - 11, 1, [&](int k, int) {
                    return g.tip - (6 + k) * unit * g.axis;
                }, cv::BORDER_CONSTANT);
                int clear = 0;
                for (int k = 0; k < extension.rows; ++k) {
                    Colour c = extension(k, 0);
                    double peak = maxChannel(c);
                    clear = peak > 180 && peak + maxChannel(-c) > 80 ? clear + 1 : 0;
                    if (clear >= 12) return;
                }
            }
            replace = i;
        }
        put(replace, g.tip, paper(h, g.origin));
    }

    void occluded(const Guides &fragments) {
        for (int i = 0; i < int(traces.size()); ++i) {
            auto &t = traces[i];
            if (distance(tip(i), t.tip) > unit) continue;
            if (cv::norm(origins[i]) < 200) {
                auto ends = crossedEnds(t, traces, fragments, unit);
                if (!ends) continue;
                auto [p, contact, start] = *ends;
                if (radialDistance(h, start) <= radialDistance(h, contact) + 40 ||
                    radialDistance(h, p) >= cv::norm(hits[i].mm) || !clearOf(contact, 14 * unit) ||
                    !clearOf(p, 14 * unit, i))
                    continue;
                origins[i] = hits[i].mm;
                put(-1, contact, paper(h, start));
                hits[i] = propose(p);
            } else {
                auto p = hiddenContinuation(im, t, fragments, unit);
                if (p && clearOf(*p, 14 * unit, i)) hits[i] = propose(*p);
            }
        }
    }

    void run(Face face) {
        bool full = face.outer == 200;
        filter(face.outer);
        if (full) refineContacts();
        if (!full || unit < 2) {
            Guides guides, fragments;
            if (full) {
                for (auto pair : edgePairs(im, h, unit, cancelled)) {
                    check(cancelled);
                    for (int sign : {-1, 1})
                        GuideStrip(im, h, unit, pair, sign).ends(traces, guides, fragments);
                }
                auto rank = [](auto &a, auto &b) { return a.quality > b.quality; };
                std::stable_sort(guides.begin(), guides.end(), rank);
                std::stable_sort(fragments.begin(), fragments.end(), rank);
                guides.erase(std::remove_if(guides.begin(), guides.end(),
                                            [&](const Guide &g) { return paperGap(g); }), guides.end());
                for (int i = int(traces.size()) - 1; i >= 0; --i)
                    if (cv::norm(hits[i].mm) > 160 && rearPiece(traces[i], guides)) drop(i);
                occluded(fragments);
                for (auto &g : guides)
                    if (g.dark) mergeGuide(g);
            }
            for (auto &s : strokes(im, h, inv, face, cancelled)) mergeStroke(s);
            if (full) {
                for (auto &g : guides)
                    if (!g.dark) mergeGuide(g);
                bool paired = !hits.empty();
                for (Point p : nockContacts(im, h, inv, unit, traces, paired, cancelled))
                    if (paired ? clearOf(p, 12 * unit + 1e-8) : radialDistance(h, p) <= 203)
                        hits.push_back(propose(p));
                for (auto &hit : hits)
                    if (!hit.ringOffset) hit.ringOffset = secondaryDivider(im, inv, hit.mm, true);
            }
        }
        if (full) {
            for (auto p : neighbours(im, h, unit, traces, cancelled)) {
                auto xy = paper(h, p);
                if (cv::norm(xy) <= 200 + face.margin && separate(xy, 4.5)) hits.push_back(propose(p));
            }
        }
        for (size_t i = 0; i < hits.size(); ++i) {
            check(cancelled);
            clearance::verify(im, inv, h, unit, face, hits[i],
                              full && i < traces.size() ? &traces[i] : nullptr);
        }
        if (!full) {
            hits.erase(std::remove_if(hits.begin(), hits.end(),
                                      [&](Hit &hit) {
                                          double d = cv::norm(hit.mm) - hit.ringOffset;
                                          if (d + hit.tolerance > face.outer + face.margin)
                                              hit.uncertain = true;
                                          return d > face.outer + face.margin;
                                      }),
                       hits.end());
        }
    }
};
