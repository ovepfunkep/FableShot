import type { DraftMark } from './review.ts';

type ReviewContext = {
  paper: boolean;
  numberedCount: number;
  split: boolean;
  splitReady: boolean;
  countAgreed: boolean;
  unidentified: ReadonlySet<string>;
  current: ReadonlySet<string>;
};

// Resolve one question at a time. Ordering affects presentation only.
export function reviewFlow(marks: readonly DraftMark[], context: ReviewContext) {
  if (!context.paper || !marks.length) return { step: 'manual' } as const;
  const unresolved = marks.find(mark => mark.state !== 'confirmed');
  if (unresolved) return { step: 'review', mark: unresolved } as const;
  if (context.split ? !context.splitReady : !context.countAgreed)
    return { step: context.split ? 'round' : 'count' } as const;
  const used = [new Set<number>(), new Set<number>()];
  if (context.numberedCount > 0) {
    for (const mark of marks) {
      const group = used[context.split && !context.current.has(mark.id) ? 1 : 0];
      if (mark.number !== undefined) {
        if (group.has(mark.number) || mark.number < 1 || mark.number > context.numberedCount)
          return { step: 'number', mark } as const;
        group.add(mark.number);
      } else if (!mark.miss && !context.unidentified.has(mark.id)) {
        return { step: 'number', mark } as const;
      }
    }
  }
  return { step: 'ready' } as const;
}
