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

    void filter(int radius) {
        Traces entering;
        for (auto &t : traces) {
            origins.push_back(paper(h, t.origin));
            if (cv::norm(origins.back()) > radius) entering.push_back(t);
        }
        for (int i = int(traces.size()) - 1; i >= 0; --i) {
            const auto &t = traces[i];
            if (radius == 200 && std::any_of(traces.begin(), traces.end(), [&](const Trace &q) {
                    return duplicateFit(t, q) || vane(im, unit, t, q);
                }))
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
            if (unit >= 2) {
                auto p = refinedContact(im, t, unit);
                if (p && radialDistance(h, *p) <= 200 && clearOf(*p, 2 * t.width + 1e-8, i)) {
                    t.tip = *p;
                    t.uncertain = true;
                    hits[i] = propose(*p);
                } else if (!hits[i].ringOffset && hits[i].tolerance <= 3.5) {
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
        } else {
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
