"""One-to-one comparison against up to six required or optional score ranges."""


def compare_expectations(scores, required, optional, ranges=None, *, allow_answers=False):
    """Optionally try the offered grades without changing the number of marks."""
    if ranges is None:
        ranges = [None] * len(scores)
    if len(ranges) != len(scores):
        raise ValueError('Each score needs its own range entry')
    order_scores = sorted(range(len(scores)), key=scores.__getitem__)
    ranges = [list(ranges[i]) if ranges[i] is not None else [scores[i]] * 2 for i in order_scores]
    scores = [scores[i] for i in order_scores]
    slots = required + optional
    bounds = [[s, s] if isinstance(s, int) else s for s in slots]
    order = sorted(range(len(slots)), key=lambda i: bounds[i][1] - bounds[i][0])
    required_mask = (1 << len(required)) - 1

    questions = sum(1 << i for i, (low, high) in enumerate(bounds) if low != high)
    # Keep correct matches and missed clarifications in separate masks.
    # One score can fill just one slot, even when two scores have the same value.
    states = {(0, 0): []}
    for index, score in enumerate(scores):
        following = states.copy()
        for (ok, issue), pairs in states.items():
            for i in order:
                bit = 1 << i
                lo, hi = bounds[i]
                selectable = allow_answers and lo == hi and ranges[index][0] <= lo <= ranges[index][1]
                if (ok | issue) & bit or not (lo <= score <= hi or selectable):
                    continue
                correct = lo == hi or bounds[i] == ranges[index]
                updated = (ok | bit, issue) if correct else (ok, issue | bit)
                if updated not in following:
                    following[updated] = pairs + [(index, i)]
        states = following

    def priority(state):
        ok, issue = state
        specific = tuple(bool((ok | issue) & (1 << i)) for i in order)
        return ((ok & required_mask).bit_count(), ok.bit_count(),
                (issue & required_mask).bit_count(), issue.bit_count(),
                (ok & questions).bit_count(), specific)

    ok, issue = max(states, key=priority)
    assigned = dict(states[ok, issue])
    missing_indices = [i for i in range(len(required)) if not (ok | issue) & (1 << i)]
    extra_indices = [i for i in range(len(scores)) if i not in assigned]
    bonus_indices = [i for i, slot in assigned.items() if slot >= len(required) and ok & (1 << slot)]
    issues = [dict(index=i, slot=slot, optional=slot >= len(required),
                   score=scores[i], expected=bounds[slot], actual=ranges[i])
              for i, slot in assigned.items() if issue & (1 << slot)]
    if allow_answers:
        # Keep the answer-dependent comparison separate from the actual total.
        answers = []
        for i, slot in assigned.items():
            if not ok & (1 << slot):
                continue
            lo, hi = bounds[slot]
            if lo == hi and lo != scores[i]:
                answers.append(dict(index=i, slot=slot, score=lo))
        return dict(matches=(ok & required_mask).bit_count(), optionalMatches=len(bonus_indices),
                    exact=not missing_indices and not extra_indices and not issues,
                    rangeIssues=issues, answers=answers)
    fixed = not optional and all(isinstance(s, int) for s in required)
    return dict(scores=scores, matches=(ok & required_mask).bit_count(),
                missingIndices=missing_indices, missing=[required[i] for i in missing_indices],
                extraIndices=extra_indices, extra=[scores[i] for i in extra_indices],
                optionalIndices=bonus_indices, optionalMatches=len(bonus_indices),
                optionalScores=[scores[i] for i in bonus_indices], rangeIssues=issues,
                exact=not missing_indices and not extra_indices and not issues,
                delta=sum(scores) - sum(required) if fixed else None)


def summarize_reviews(rows, key):
    results = [r[key] for r in rows]
    matches = sum(r['matches'] for r in results)
    bonus = sum(r.get('optionalMatches', 0) for r in results)
    expected = sum(len(r['expected']) for r in rows)
    predicted = sum(len(r['scores']) for r in results)
    accepted = matches + bonus
    # Optional matches count towards precision, while recall only measures
    # required scores. Use the harmonic mean of these two different ratios.
    denominator = accepted * expected + matches * predicted
    f1 = 2 * accepted * matches / denominator if denominator else 0
    deltas = [r['delta'] for r in results]
    possible = [r.get('withQuestions', r) for r in results]
    return dict(series=len(rows), exact=sum(r['exact'] for r in results),
                withQuestions=dict(matches=sum(r['matches'] for r in possible),
                                   optionalMatches=sum(r.get('optionalMatches', 0) for r in possible),
                                   exact=sum(r['exact'] for r in possible)),
                matches=matches, expected=expected, predicted=predicted,
                optionalMatches=bonus, optionalExpected=sum(len(r.get('optional', [])) for r in rows),
                missing=sum(len(r['missing']) for r in results), extra=sum(len(r['extra']) for r in results),
                rangeIssues=sum(len(r.get('rangeIssues', [])) for r in results),
                precision=accepted / predicted if predicted else None,
                recall=matches / expected if expected else None, f1=f1 if expected else None,
                registered=sum(r['status'] != 'registration_failed' for r in results),
                meanAbsoluteTotalError=sum(map(abs, deltas)) / len(rows) if deltas and None not in deltas else None)
