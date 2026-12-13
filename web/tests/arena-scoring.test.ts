import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreDuel, scoreSeries } from '../src/arena-scoring.ts';
import type { Arrow, DuelCard } from '../src/arena-scoring.ts';
import { buildBracket, seedSlots } from '../src/arena-bracket.ts';

const conditions = { distanceMeters: 18, targetProfileId: 'wa-indoor-outer-v1', targetDiameterMm: 400 };
const win = [[10, 10, 10], [10, 10, 9]] as const;
const loss = [win[1], win[0]] as const;
const tie = [[10, 9, 8], [9, 9, 9]] as const;
const ties = [win, loss, tie, loss, win];
const sets = (card: DuelCard) => scoreDuel('recurve', conditions, card);

test('missing arrows are incomplete, all M is complete, X counts as ten only on an X face', () => {
  assert.deepEqual(scoreSeries(conditions, ['M'], 3), { total: 0, count: 1, complete: false, tens: 0, nines: 0 });
  assert.equal(scoreSeries(conditions, ['M', 'M', 'M'], 3).complete, true);
  assert.deepEqual(scoreSeries({ ...conditions, targetProfileId: 'wa-indoor-full-x-v1' }, ['X', 10, 9], 3),
    { total: 29, count: 3, tens: 2, nines: 1, complete: true });
  for (const mark of [0, -1, 11, 8.5, '10', 'X', 'T', '0', '', null, undefined, NaN, Infinity, true]) {
    assert.throws(() => scoreSeries(conditions, [mark as Arrow], 1), /Invalid arrow/);
  }
  assert.throws(() => scoreSeries(conditions, Array(3), 3));
  assert.throws(() => scoreSeries({ ...conditions, targetProfileId: 'wa-indoor-triple-inner-v1' }, [5], 3));
  assert.throws(() => scoreSeries(conditions, [3, 5], 1));
  assert.throws(() => scoreSeries(conditions, [], 0));
});

test('recurve and barebow stop at six or more, independently of cumulative arrow totals', () => {
  for (const bow of ['barebow', 'recurve'] as const) {
    const score = scoreDuel(bow, conditions, { ends: [win, win, win] });
    assert.equal(score.winner, 0);
    assert.deepEqual(score.setPoints, [6, 0]);
    assert.deepEqual(score.totals, [90, 87]);
    assert.equal(score.decidedBy, 'sets');
    assert.throws(() => scoreDuel(bow, conditions, { ends: [win, win, win, loss] }));
  }
  const score = sets({ ends: [win, [[1, 1, 1], [10, 10, 10]], win, tie, win] });
  assert.deepEqual(score.setPoints, [7, 3]);
  assert.ok(score.totals[0] < score.totals[1]);
  assert.equal(score.winner, 0);
  assert.deepEqual(sets({ ends: [tie, loss, loss, tie] }).setPoints, [2, 6]);
});

test('no advancement for missing arrows, malformed pairs, premature or extra shoot-offs', () => {
  const part = [[10, 10, 10], [1, 1]] as const;
  const score = sets({ ends: [win, win, part] });
  assert.equal(score.winner, null);
  assert.equal(score.status, 'incomplete');
  assert.deepEqual(score.setPoints, [4, 0]);
  assert.throws(() => sets({ ends: [part, tie] }));
  assert.throws(() => sets({ ends: [win, win, win], shootOff: [10, 9] }));
  assert.throws(() => sets({ ends: [tie], shootOff: [9, 9] }));
  assert.throws(() => sets({ ends: [tie, ...ties] }));
  assert.throws(() => sets({ ends: [[[10, 9, 9, 9], [9, 9, 9]]] }));
  assert.throws(() => sets({ ends: [tie.slice(1)] } as unknown as DuelCard));
  assert.throws(() => sets({ ends: ties, shootOff: [11, null] } as unknown as DuelCard));
  assert.throws(() => sets({ ends: ties, shootOff: [8, 8, 7] } as unknown as DuelCard));
});

test('5:5 requires one arrow each then explicit closest decision only on equal points', () => {
  const score = sets({ ends: ties });
  assert.deepEqual(score.setPoints, [5, 5]);
  assert.equal(score.status, 'shoot-off');
  assert.equal(sets({ ends: ties, shootOff: [10, null] }).winner, null);
  const won = sets({ ends: ties, shootOff: ['M', 1] });
  assert.equal(won.winner, 1);
  assert.equal(won.decidedBy, 'shoot-off');
  assert.deepEqual(won.totals, score.totals);
  assert.deepEqual(won.setPoints, [5, 5]);
  assert.equal(sets({ ends: ties, shootOff: [9, 9] }).status, 'closest');
  const closest = { side: 0, reason: 'Judge measured both arrows' } as const;
  assert.equal(sets({ ends: ties, shootOff: [9, 9], closest }).winner, 0);
  assert.throws(() => sets({ ends: ties, closest }));
  assert.throws(() => sets({ ends: ties, shootOff: [10, 9], closest }));
  assert.throws(() => sets({ ends: ties, shootOff: [9, 9], closest: { side: 0, reason: '' } }));
});

test('compound always shoots 5 × 3, resolves ties outside regulation totals', () => {
  const compound = (card: DuelCard) => scoreDuel('compound', conditions, card);
  assert.equal(compound({ ends: [win, win, win, win] }).winner, null);
  const score = compound({ ends: [win, win, win, win, win] });
  assert.equal(score.winner, 0);
  assert.equal(score.decidedBy, 'total');
  assert.equal(score.setPoints, null);
  assert.deepEqual(score.totals, [150, 145]);
  assert.equal(compound({ ends: ties }).status, 'shoot-off');
  assert.equal(compound({ ends: ties, shootOff: [9, 10] }).winner, 1);
  assert.equal(compound({ ends: ties, shootOff: [9, 9] }).winner, null);
  assert.throws(() => compound({ ends: [win, win, win, win, win], shootOff: [9, 10] }));
});

for (const [size, field, byes] of [[0, 0, 0], [1, 1, 0], [2, 2, 0], [3, 4, 1], [6, 8, 2],
  [13, 16, 3], [16, 16, 0], [17, 32, 15]]) {
  test(size + ' entrants have only genuine first-round byes', () => {
    const seeds = Array.from({ length: size }, (_, i) => String(i + 1));
    const { slots, matches } = buildBracket(seeds);
    assert.equal(slots.length, field);
    assert.equal(matches.length, Math.max(0, field - 1));
    assert.deepEqual(matches.filter(m => m.status === 'bye').map(m => Number(m.winner)).sort((a, b) => a - b),
      seeds.slice(0, byes).map(Number));
    for (const m of matches) {
      if (m.status === 'bye') {
        assert.equal(m.sources, null);
        assert.equal(m.players.filter(Boolean).length, 1);
        assert.equal(m.loser, null);
      } else assert.equal(m.winner, null);
    }
    const opening = matches.filter(m => !m.sources && m.status === 'ready');
    assert.equal(opening.length, Math.floor((size - byes) / 2));
    if (size === 17) assert.deepEqual(opening.map(m => m.players), [['16', '17']]);
    if (size === 6) assert.deepEqual(slots, ['1', null, '4', '5', '2', null, '3', '6']);
    if (size === 3) assert.equal(matches.at(-1)?.status, 'pending');
  });
}

test('bad seed lists rejected', () => {
  assert.throws(() => seedSlots(['a', 'a']));
  assert.throws(() => seedSlots(['a', '']));
});
