"""One-to-one comparison against required and optional score ranges."""

from metrics import _assignment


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
    # Each slot can take one real prediction or an unused dummy column.
    # Pack the priorities into integer digits with no carry between totals.
    # Low bits favour narrower ranges and then the original reference order.
    n = len(slots)
    base = n + 1
    specific = {i: n - rank for rank, i in enumerate(order)}
    m = len(scores)
    place = [base**(m-j-1) for j in range(m)]
    tie_scale = base**m

    def weight(i, j):
        lo, hi = bounds[i]
        selectable = allow_answers and lo == hi and ranges[j][0] <= lo <= ranges[j][1]
        if not (lo <= scores[j] <= hi or selectable):
            # A real column must stay free for a later valid match.
            return -1
        correct = lo == hi or ranges[j] == bounds[i]
        required_first = base + 1 if i < len(required) else 1
        # Required matches, all matches, required issues, all issues, questions.
        rank = required_first * (base**2 if correct else 1)
        value = ((rank * base + int(correct and lo != hi)) << n) + (1 << (specific[i]-1))
        # Preserve the old first-path rule for ties. Prefer the earliest
        # prediction subset, then the earliest slot for each prediction.
        return ((value << m) - (1 << j)) * tie_scale + specific[i] * place[j]

    cost = [[-weight(i, j) for j in range(len(scores))] + [0] * n for i in range(n)]
    assigned = {j: i for j, i in _assignment(cost) if cost[i][j] < 0} if cost else {}
    used = set(assigned.values())
    incorrect = {i for j, i in assigned.items() if bounds[i][0] != bounds[i][1] and ranges[j] != bounds[i]}
    matches = sum(i < len(required) for i in used - incorrect)
    missing_indices = [i for i in range(len(required)) if i not in used]
    extra_indices = [i for i in range(len(scores)) if i not in assigned]
    bonus_indices = [j for j, i in assigned.items() if i >= len(required) and i not in incorrect]
    issues = [dict(index=i, slot=slot, optional=slot >= len(required),
                   score=scores[i], expected=bounds[slot], actual=ranges[i])
              for i, slot in assigned.items() if slot in incorrect]
    if allow_answers:
        # Keep the answer-dependent comparison separate from the actual total.
        answers = []
        for i, slot in assigned.items():
            if slot in incorrect:
                continue
            lo, hi = bounds[slot]
            if lo == hi and lo != scores[i]:
                answers.append(dict(index=i, slot=slot, score=lo))
        return dict(matches=matches, optionalMatches=len(bonus_indices),
                    exact=not missing_indices and not extra_indices and not issues,
                    rangeIssues=issues, answers=answers)
    fixed = not optional and all(isinstance(s, int) for s in required)
    return dict(scores=scores, matches=matches,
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
