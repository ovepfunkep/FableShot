import { DEFAULT_CONDITIONS, DEFAULT_ROUND_RULE, targetSpecForConditions } from './conditions.ts';
import type { Conditions, TrainingPreset } from './conditions.ts';
import { equipmentSnapshot } from './equipment.ts';
import type { EquipmentLibrary } from './equipment.ts';
import { readRoomParticipants, readRoomSeries, roomShotPoints } from './group-leaderboard.ts';
import type { RoomHistory, RoomParticipant } from './group-leaderboard.ts';
import { trackGroupSeries } from './group-series.ts';
import { isLocalDate } from './import-source.ts';
import type { Diary, DiaryEntry } from './persistence.ts';
import { advanceSeries, appendShot, applyConditions, attachProgressBaseline, bindTechnique, completePractice, emptyPractice } from './practice.ts';
import type { Practice } from './practice.ts';
import { freezeProgressBaseline } from './progress-scoring.ts';
import { getTargetProfile, markTargetPoint, outerRadius, shaftRadius, summarize } from './target.ts';
import type { Shot, TargetSpec, TargetSpot } from './target.ts';
import { techniqueFocusChoices } from './technique.ts';
import type { TechniqueLibrary, TechniqueText, TechniqueVersion } from './technique.ts';
import { updateTechniqueReflection } from './technique-reflection.ts';
import { finishTournament, linkTournamentSession, saveTournament } from './tournaments.ts';
import type { TournamentStart } from './tournaments.ts';

const DAY = 86_400_000;
const DEFAULT_SEED = 2601;
export const DEMO_DISPLAY_NAME = 'Мира';
const hall = 'Зал «Северный круг»';
const field = 'Площадка «Лисья поляна»';
const pivot = 12;
const qualification = 18;

function randomSource(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function makeEquipment(): EquipmentLibrary {
  return {
    bows: [
      { id: 'demo-bow-barebow', name: 'Иней', category: 'barebow', drawWeightLb: 30, favorite: true },
      { id: 'demo-bow-recurve', name: 'Ветер', category: 'recurve', drawWeightLb: 34 },
      { id: 'demo-bow-compound', name: 'Орбита', category: 'compound', drawWeightLb: 48 },
    ],
    arrows: [
      { id: 'demo-arrows-hall', name: 'Графит · зал', diameterMm: 7.2, numberedCount: 9, spine: 600, lengthMm: 710 },
      { id: 'demo-arrows-field', name: 'Графит · улица', diameterMm: 5.2, numberedCount: 12, spine: 550, lengthMm: 705 },
      { id: 'demo-arrows-triple', name: 'Карбон · светофор', diameterMm: 9.2, numberedCount: 6, spine: 400 },
    ],
    kits: [
      { id: 'demo-kit-hall', name: 'Иней · зал', bowId: 'demo-bow-barebow', arrowsId: 'demo-arrows-hall', favorite: true, createdInFableShot: true },
      { id: 'demo-kit-field', name: 'Ветер · улица', bowId: 'demo-bow-recurve', arrowsId: 'demo-arrows-field', createdInFableShot: true },
      { id: 'demo-kit-triple', name: 'Орбита · светофор', bowId: 'demo-bow-compound', arrowsId: 'demo-arrows-triple', createdInFableShot: true },
      { id: 'demo-kit-light', name: 'Иней · тонкие стрелы', bowId: 'demo-bow-barebow', arrowsId: 'demo-arrows-field', createdInFableShot: true },
    ],
  };
}

function makeTechnique(date: (offset: number) => string): TechniqueLibrary {
  const versions: TechniqueVersion[] = [1, 2].map(number => {
    const updated = number === 2;
    const payload: TechniqueText = {
      schema: 2, title: 'Ритм серии', context: 'Зал · баребоу', discussed: null,
      description: 'Личная памятка для повторяемого ритма в серии.',
      change: updated ? 'Добавлен короткий фокус между стрелами.' : 'Первый вариант.',
      phases: [{ id: 'demo-phase-rhythm', title: 'Наблюдения', visible: true, question: '', steps: [
        { id: 'demo-step-rhythm', short: 'Сохранять одинаковый ритм', detail: '', children: '', visible: true,
          question: 'Ускорилась ли последняя стрела?', substeps: updated ? [
            { id: 'demo-step-pause', short: 'Короткая пауза между стрелами', detail: '', children: '', visible: true,
              question: 'Удалось ли сохранить паузу в конце серии?', substeps: [] },
          ] : [] },
      ] }],
    };
    return { id: `demo-technique-v${number}`, number, createdAtMs: Date.parse(date(updated ? -16 : -30)), payload };
  });
  return { version: 1, documents: [{ id: 'demo-technique-rhythm', versions, archived: false, isPrimary: true,
    draft: versions[1].payload, updatedAtMs: versions[1].createdAtMs }] };
}

function makeShot(spec: TargetSpec, spread: number, drift: number, random: () => number, example: 'cut' | 'miss' | 'centre' | undefined): Shot {
  const angle = random() * Math.PI * 2;
  const radius = Math.sqrt(random()) * spread;
  const point = example === 'cut' ? { x: .2 + shaftRadius(spec) / 2, y: 0 }
    : example === 'miss' ? { x: outerRadius(spec) + .065, y: 0 }
    : example === 'centre' ? { x: (random() - .5) * .04, y: (random() - .5) * .04 }
    : { x: Math.cos(angle) * radius + drift, y: Math.sin(angle) * radius - drift / 2 };
  return markTargetPoint(point, spec) ?? { point: null, code: 'M', points: 0 };
}

function archivedRoom(entry: DiaryEntry, random: () => number, room: number): RoomHistory {
  // The archival schema uses fixed-width hex identifiers. These have no corresponding room, key or invitation.
  const roomId = ('fade' + room.toString(16)).padEnd(64, '0');
  const participants: RoomParticipant[] = [DEMO_DISPLAY_NAME, 'Лада', 'Савелий'].map((name, index) => ({
    entryId: (roomId.slice(0, -1) + (index + 1)), displayName: name, bowCategory: 'barebow',
    category: index === 2 ? 'male' : 'female', finished: true,
  }));
  const series = participants.flatMap((person, index) => {
    const practice = index === 0 ? entry.practice : {
      ...entry.practice, progressBaselines: undefined,
      rounds: entry.practice.rounds.map(round => ({ ...round, series: round.series.map(end => ({
        ...end, shots: end.shots.map(() => makeShot(targetSpecForConditions(end.conditions),
          (index === room ? .23 : .62), .03 * index, random, undefined)),
      })) })),
    };
    return trackGroupSeries({ roomId, entryId: person.entryId, ends: [], tableV2: true, category: person.category }, practice).ends
      .flatMap(end => {
        if (!end.result) return [];
        const { scores, distanceMeters, targetProfileId, targetDiameterMm, spread, ...rest } = end.result;
        return [{ entryId: person.entryId, displayName: person.displayName, ordinal: end.ordinal,
          revision: end.ordinal === 2 && index === 1 ? 2 : end.revision,
          result: { ...rest, scores, arrows: scores.length, points: [...scores].reduce((sum, code) => sum + roomShotPoints(code), 0),
            conditions: { distanceMeters, targetProfileId, targetDiameterMm }, hits: [...scores].filter(code => code !== '0').length, spread },
        }];
      });
  });
  const finalizedAt = Date.parse(entry.practice.savedAt!) + 300_000;
  return { participants: readRoomParticipants({ participants }), series: readRoomSeries({ series }),
    finalizedAt, receivedAt: finalizedAt + 2_000, trainingCompletion: true };
}

/** Build a local-calendar month from an injected YYYY-MM-DD and a seeded PRNG. */
export function generateDemoFixture(today: string, seed = DEFAULT_SEED) {
  if (!isLocalDate(today)) throw new RangeError('Дата демо должна быть в формате YYYY-MM-DD.');
  const date = (offset: number) => new Date(Date.parse(today) + offset * DAY).toISOString().slice(0, 10);
  const random = randomSource(seed);
  const equipment = makeEquipment();
  const conditions: Conditions[] = [
    { ...DEFAULT_CONDITIONS, equipment: equipmentSnapshot(equipment, 'demo-kit-hall')! },
    { distanceMeters: 70, targetDiameterMm: 1220, targetProfileId: 'wa-outdoor-full-v1', equipment: equipmentSnapshot(equipment, 'demo-kit-field')! },
    { distanceMeters: 18, targetDiameterMm: 400, targetProfileId: 'wa-indoor-triple-inner-v1', equipment: equipmentSnapshot(equipment, 'demo-kit-triple')! },
    { ...DEFAULT_CONDITIONS, equipment: equipmentSnapshot(equipment, 'demo-kit-light')! },
    { distanceMeters: 30, targetDiameterMm: 800, targetProfileId: 'wa-outdoor-six-v1', equipment: equipmentSnapshot(equipment, 'demo-kit-field')! },
  ];
  const rule = DEFAULT_ROUND_RULE;
  const presets: TrainingPreset[] = ['Баребоу · 18 м', 'Классика · 70 м', 'Светофор · 18 м'].map((name, index) => ({
    id: `demo-preset-${index + 1}`, name, conditions: conditions[index], rule, numberedArrows: true,
  }));
  const techniques = makeTechnique(date);
  let diary: Diary = { version: 1, entries: [],
    lastSetup: { conditions: conditions[0], rule, numberedArrows: true } };

  const days = Array.from({ length: 29 }, (_, index) => index - 29).filter(offset => offset !== -23 && offset !== -7);
  for (const [index, offset] of days.entries()) {
    const id = `demo-training-${String(index + 1).padStart(2, '0')}`;
    const localDate = date(offset);
    const hour = String(8 + (index * 7) % 12).padStart(2, '0');
    const start = new Date(`${localDate}T${hour}:15:00`).getTime();
    const finish = start + (34 + index % 8 * 5) * 60_000;
    const startedAt = new Date(start).toISOString();
    const savedAt = new Date(finish).toISOString();
    const kitIndex = index === 4 || index === 24 ? 1 : index === 7 || index === 16 || index === 25 ? 2
      : index === 10 || index === 23 ? 4 : index === 9 || index === 19 ? 3 : 0;
    const setup = conditions[kitIndex];
    const spec = targetSpecForConditions(setup);
    const vertical = getTargetProfile(spec.profileId)!.vertical;
    const width = !vertical && (setup.distanceMeters > 18 || index % 5 === 2) ? 6 : 3;
    const count = index === qualification ? 20 : index === 17 || index === 22 ? 12 : 5 + index % 6;
    const imported = index === 10;
    const deleted = index === 3;
    const firstPractice = applyConditions(emptyPractice(), setup, rule, !imported);
    let practice: Practice = attachProgressBaseline(firstPractice, freezeProgressBaseline(diary.entries, id, startedAt, setup, startedAt));
    const version = techniques.documents[0].versions[index < pivot ? 0 : 1];
    const usedTechnique = [2, pivot, 14, 22, 26].includes(index);
    const fatigue = index === 6 || index === 15 || index === 20;
    for (let series = 0; series < count; series++) {
      if (series > 0) practice = advanceSeries(practice);
      if (usedTechnique && series === 1) {
        const { key, text } = techniqueFocusChoices(version.payload).at(-1)!;
        practice = bindTechnique(practice, { versionId: version.id, title: version.payload.title, versionNumber: version.number,
          focus1: '', focus2: '', focusItems: [{ key, text }], payload: version.payload });
      }
      const partial = index === 5 && series === count - 1;
      const spread = Math.max(.19, .56 - index * .013) + (fatigue ? .21 : 0) + (series >= 7 ? .09 : 0);
      const drift = (index < pivot ? .13 : .055) * (index % 2 ? -1 : 1);
      for (let arrow = 0; arrow < (partial ? 2 : width); arrow++) {
        const example = index === 0 && series === 0 && arrow === 0 ? 'cut'
          : fatigue && series === count - 1 && arrow === 0 && !vertical ? 'miss'
          : (index === 26 && series === 1 || imported && series === 0 && arrow === 0) ? 'centre' : undefined;
        let shot = makeShot(spec, Math.min(outerRadius(spec) + .06, spread), drift, random, example);
        if (imported) shot = { ...shot, imported: true, point: series === 0 && arrow === 0 ? null : shot.point };
        if (!imported) shot.physicalArrowNumber = (arrow + series) % setup.equipment!.arrows.numberedCount! + 1;
        if (vertical) shot.spot = (arrow % 3) as TargetSpot;
        practice = appendShot(practice, shot);
      }
    }
    practice = completePractice(practice, savedAt);
    if (usedTechnique) practice = updateTechniqueReflection(practice, 0, {
      worked: index < pivot ? 'Ритм первых серий удалось удержать.' : 'Пауза помогла сохранить ритм до конца серии.',
      question: 'Сохранится ли ощущение на следующем занятии?', rating: index < pivot ? 'unstable' : 'yes',
    });

    const title = index === qualification ? 'Кубок Сосновых залов · квалификация'
      : index === 8 || index === 21 ? 'Тренировка клуба «Северный круг»'
      : index === pivot ? 'Новый ритм серии' : fatigue ? 'Тренировка после длинного дня'
      : deleted ? 'Пробный дубль' : imported ? 'Лисья поляна · карточка MyTargets'
      : ['Утренний контроль', 'Работа над группой', 'Контрольные серии', 'Свободная тренировка'][index % 4];
    let entry: DiaryEntry = { id, title, localDate, startedAt, createdAt: startedAt, practice,
      trainingTime: { closedMs: finish - start, activeSinceMs: null, partial: false } };
    if (deleted) entry.deletedAt = savedAt;
    if (imported) entry.source = { kind: 'mytargets', fileHash: 'fade'.padEnd(64, '0'), parserVersion: 'demo',
      sessionId: 'demo-import-field', sourceRecords: [0], seriesFingerprints: [], overlapFingerprints: [] };
    if ([1, 6, pivot, 15, 22].includes(index)) entry.notes = [{
      id: `demo-note-${index}`, localDate, createdAtMs: finish - 300_000, updatedAtMs: finish,
      ...(index !== 1 ? { seriesId: practice.rounds[0].series[1].id } : {}),
      important: index === pivot, tags: [index === pivot ? 'новый ритм' : 'наблюдение', 'зал'],
      body: index === pivot ? 'Пауза между стрелами\nСо второй серии сравниваю новый ритм с последними занятиями. В следующих тренировках сохраню те же дистанцию и мишень.'
        : fatigue ? 'К концу раунда стало сложнее держать одинаковый темп. В следующий раз сокращу объём.'
        : 'Разминка заняла больше времени. Первые серии сохранила для сравнения.',
      place: hall, feeling: fatigue ? 'Усталость в конце' : 'Спокойно',
      conditions: '18 м · баребоу · мишень 40 см',
    }];
    if (index === 8 || index === 21) {
      entry.groupRoomName = index === 8 ? 'Северный круг · пятница' : 'Северный круг · контроль';
      entry.groupRoomHistory = archivedRoom(entry, random, index === 8 ? 1 : 2);
    }
    diary.entries.push(entry);
  }

  const qualifier = diary.entries[qualification];
  const score = summarize(qualifier.practice.rounds.flatMap(round => round.series.flatMap(series => series.shots)));
  const start = (id: string, status: TournamentStart['status']): TournamentStart => ({
    id, status, category: 'Открытый зачёт', bow: 'barebow', result: '', place: null, participants: null, sessionIds: [],
  });
  const venue = 'Тир «Сосновый свод»';
  const completedId = 'demo-tournament-pines';
  const completedStart = 'demo-start-pines';
  diary = saveTournament(diary, { id: completedId, title: 'Кубок Сосновых залов', from: qualifier.localDate!,
    to: null, venue, protocol: '', note: 'Клубная квалификация · 2 × 30 стрел.',
    starts: [{ ...start(completedStart, 'participated'), place: 4, participants: 13, result: `${score.points} / ${score.maximum}` }] });
  diary = finishTournament(linkTournamentSession(diary, { tournamentId: completedId, startId: completedStart }, qualifier.id), completedId);
  diary = saveTournament(diary, { id: 'demo-tournament-lantern', title: 'Стрела фонарей', from: date(8),
    to: date(9), venue, protocol: '', note: 'Зарегистрироваться до пятницы.', starts: [start('demo-start-lantern', 'planned')] });
  diary = saveTournament(diary, { id: 'demo-tournament-field', title: 'Открытие Лисьей поляны', from: date(-10),
    to: null, venue: field, protocol: '', note: 'Старт пропущен из-за дождя.', starts: [start('demo-start-field', 'absent')] });

  const noteDate = date(-4);
  const createdAtMs = Date.parse(noteDate + 'T12:00:00Z');
  diary.notes = [{
    id: 'demo-note-standalone', localDate: noteDate, createdAtMs, updatedAtMs: createdAtMs, important: false,
    tags: ['дневник', 'план', 'восстановление'], place: hall, feeling: 'Спокойно', conditions: '',
    body: 'План на следующую неделю\n\n' +
      'Два занятия в зале и одно на улице, если позволит погода. В зале оставить прежний комплект, чтобы сравнить серии с предыдущими.\n\n' +
      'В дневнике отметить самочувствие до разминки и после второго раунда. Если к концу занятия падает концентрация, завершить раунд раньше.\n\n' +
      'После занятия перечитать памятку и записать, что получилось без подсказки, а что пока требует внимания.',
  }];
  return { diary, equipment, presets, techniques };
}
