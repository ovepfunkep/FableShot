import { achievementRarityFor, achievementScopesFor, achievementTierOrder, ACHIEVEMENT_RARITY_ORDER, getAchievementDefinition } from './achievement-catalog.ts';
import type { AchievementDefinition } from './achievement-catalog.ts';
import type { RankCategory } from './sport-ranks.ts';
import type { StageRankBasis } from './stage-rank-achievements.ts';
import { EXERCISE_RANK_VERSION } from './exercise-rank.ts';

export type AchievementEnrollment = { epoch: string; rankCategory: RankCategory | null; stageRankVersion?: 1; roomAwards?: true; seriesStories?: true;
  stageRankCategories?: Record<string, RankCategory | null>; exerciseRankVersion?: typeof EXERCISE_RANK_VERSION };
export type SeriesSwing = { seriesIds: number[]; points: number[]; arrows: number };
export type CupEvidence={event:string;start:string;stage?:string;date:string;result:string;revision:number};
export type CupChange={evidence:CupEvidence;source:string;valid:boolean;at:string};
export type AchievementGrant = { competitionChanges?:CupChange[]; competitionEvidence?:CupEvidence; competitionSource?:string; id: string; scope: string; earnedAt: string; sessionId?: string; notifiedAt?: string; noticeMoment?: string; valid?: boolean; nativeSnapshot?: true; stageRank?: StageRankBasis; seriesSwing?: SeriesSwing };
export type AchievementLedger = { excludedCompetitions?:string[]; epoch: string; grants: AchievementGrant[]; publications?: { documentId: string; fingerprint: string }[] };
export type AchievementObservation = { id: string; scope: string; progress: number; stageRank?: StageRankBasis; seriesSwing?: SeriesSwing };

const identity = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 256;

export function isAchievementEnrollment(value: unknown): value is AchievementEnrollment {
  if (!value || typeof value !== 'object') return false;
  const enrollment = value as Partial<AchievementEnrollment>;
  const categories = enrollment.stageRankCategories;
  return identity(enrollment.epoch) && (enrollment.roomAwards === undefined || enrollment.roomAwards === true) &&
    (enrollment.seriesStories === undefined || enrollment.seriesStories === true) &&
    (enrollment.rankCategory === null || enrollment.rankCategory === 'male' || enrollment.rankCategory === 'female') &&
    (enrollment.exerciseRankVersion === undefined || enrollment.exerciseRankVersion === EXERCISE_RANK_VERSION) &&
    (enrollment.stageRankVersion === undefined || enrollment.stageRankVersion === 1) &&
    (categories === undefined || (enrollment.stageRankVersion === 1 && !!categories && typeof categories === 'object' &&
      !Array.isArray(categories) && Object.entries(categories).every(([id, category]) =>
        /^[1-9]\d*$/.test(id) && (category === null || category === 'male' || category === 'female'))));
}

function validStageRank(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const basis = value as StageRankBasis;
  const positive = (item: unknown) => Number.isSafeInteger(item) && Number(item) > 0;
  return [basis.roundId, basis.arrows, basis.exerciseArrows, basis.threshold, basis.distance, basis.diameter].every(positive) &&
    Array.isArray(basis.seriesIds) && basis.seriesIds.length > 0 && basis.seriesIds.every(positive) &&
    new Set(basis.seriesIds).size === basis.seriesIds.length && Number.isSafeInteger(basis.points) && basis.points >= 0 &&
    basis.points <= basis.arrows * 10 && basis.threshold <= basis.exerciseArrows * 10 &&
    [basis.revision, basis.target, basis.bow].every(identity);
}

function validSeriesSwing(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const basis = value as SeriesSwing;
  return Number.isSafeInteger(basis.arrows) && basis.arrows >= 3 &&
    Array.isArray(basis.seriesIds) && (basis.seriesIds.length === 2 || basis.seriesIds.length === 3) &&
    basis.seriesIds.every(id => Number.isSafeInteger(id) && id > 0) && new Set(basis.seriesIds).size === basis.seriesIds.length &&
    Array.isArray(basis.points) && basis.points.length === basis.seriesIds.length &&
    basis.points.every(value => Number.isSafeInteger(value) && value >= 0 && value <= 10 * basis.arrows);
}

function validEvidence(e:CupEvidence) {
  return !!e && [e.event,e.start,e.stage??'-'].every(x=>typeof x==='string' && x.length>0 && x.length<=512) &&
    typeof e.result==='string' && e.result.length<=1024 &&
    typeof e.date==='string' && /^\d{4}-\d{2}-\d{2}$/.test(e.date) &&
    Number.isSafeInteger(e.revision) && e.revision>=1;
}

export function isAchievementLedger(value: unknown): value is AchievementLedger {
  if (!value || typeof value !== 'object') return false;
  const ledger = value as Partial<AchievementLedger>;
  if (ledger.excludedCompetitions!==undefined && (!Array.isArray(ledger.excludedCompetitions) ||
    !ledger.excludedCompetitions.every(id=>typeof id==='string' && id.length<=512))) return false;
  if (!identity(ledger.epoch) || !Array.isArray(ledger.grants) || ledger.grants.length > 10_000) return false;
  if (ledger.publications !== undefined) {
    if (!Array.isArray(ledger.publications) || ledger.publications.length > 10_000) return false;
    const publications = new Set<string>();
    for (const item of ledger.publications) {
      if (!item || !identity(item.documentId) || typeof item.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(item.fingerprint)) return false;
      const key = `${item.documentId}:${item.fingerprint}`;
      if (publications.has(key)) return false;
      publications.add(key);
    }
  }
  const keys = new Set<string>();
  for (const grant of ledger.grants) {
    if (!grant || typeof grant.id !== 'string' || !/^[A-Z]+\d{2}$/.test(grant.id) || !identity(grant.scope) ||
      typeof grant.earnedAt !== 'string' || !Number.isFinite(Date.parse(grant.earnedAt)) ||
      (grant.competitionEvidence!==undefined && (!grant.id.startsWith('CUP') || !validEvidence(grant.competitionEvidence))) ||
      (grant.competitionChanges!==undefined && (!grant.id.startsWith('CUP') || !Array.isArray(grant.competitionChanges) ||
        !grant.competitionChanges.every(c=>c && validEvidence(c.evidence) && typeof c.source==='string' && c.source.length<=200 &&
          typeof c.valid==='boolean' && typeof c.at==='string' && Number.isFinite(Date.parse(c.at))))) ||
      (grant.competitionSource!==undefined && (!grant.id.startsWith('CUP') || typeof grant.competitionSource!=='string' || grant.competitionSource.length>200)) ||
      (grant.valid !== undefined && typeof grant.valid !== 'boolean') ||
      (grant.nativeSnapshot !== undefined && grant.nativeSnapshot !== true) ||
      (grant.notifiedAt !== undefined && (typeof grant.notifiedAt !== 'string' || !Number.isFinite(Date.parse(grant.notifiedAt)))) ||
      (grant.noticeMoment !== undefined && !identity(grant.noticeMoment)) ||
      (grant.sessionId !== undefined && !identity(grant.sessionId)) ||
      (grant.seriesSwing !== undefined && (!identity(grant.sessionId) || !validSeriesSwing(grant.seriesSwing))) ||
      (grant.stageRank !== undefined && (!identity(grant.sessionId) || !validStageRank(grant.stageRank)))) return false;
    const key = `${grant.id}:${grant.scope}`;
    if (keys.has(key)) return false;
    keys.add(key);
  }
  return true;
}

export function earnAchievements(ledger: AchievementLedger, observations: readonly AchievementObservation[], earnedAt: string, sessionId?: string) {
  const keys = new Set(ledger.grants.map(grant => `${grant.id}:${grant.scope}`));
  const added: AchievementGrant[] = [];
  for (const observation of observations) {
    const rule = getAchievementDefinition(observation.id);
    const key = `${observation.id}:${observation.scope}`;
    if (!rule || keys.has(key) || !Number.isFinite(observation.progress) || observation.progress < rule.target ||
      !achievementScopesFor(rule).some(scope => scope === observation.scope)) continue;
    added.push({ id: observation.id, scope: observation.scope, earnedAt, ...(sessionId ? { sessionId } : {}),
      ...(observation.stageRank ? { stageRank: observation.stageRank } : {}),
      ...(observation.seriesSwing ? { seriesSwing: observation.seriesSwing } : {}) });
    keys.add(key);
  }
  return { ledger: added.length ? { ...ledger, grants: [...ledger.grants, ...added] } : ledger, added };
}

export type AchievementGroup = { key: string; leading: AchievementGrant; additional: AchievementGrant[] };
export type AchievementMoment = { id: string; grants: AchievementGrant[] };
export const achievementReceiptKey = (grant: AchievementGrant) => JSON.stringify([grant.id, grant.scope, grant.noticeMoment, grant.earnedAt]);
export const achievementGroupKey = (rule: { family: string }, scope: string) => `${rule.family}:${scope}`;

function compareAchievementLevels(left: { rule: AchievementDefinition; scope: string }, right: typeof left) {
  return ACHIEVEMENT_RARITY_ORDER.indexOf(achievementRarityFor(right.rule, right.scope)) -
    ACHIEVEMENT_RARITY_ORDER.indexOf(achievementRarityFor(left.rule, left.scope)) ||
    achievementTierOrder(right.rule) - achievementTierOrder(left.rule);
}

export function compareAchievementTiers(left: Parameters<typeof compareAchievementLevels>[0], right: typeof left) {
  return compareAchievementLevels(left, right) || left.rule.id.localeCompare(right.rule.id);
}

export function recentAchievementNotices(ledger: AchievementLedger | undefined, nowMs = Date.now()): AchievementMoment[] {
  const moments = new Map<string, AchievementMoment>();
  for (const grant of ledger?.grants ?? []) {
    const age = nowMs - Date.parse(grant.earnedAt);
    if (grant.nativeSnapshot || age < 0 || age > 10_000) continue;
    const id = grant.noticeMoment ?? JSON.stringify([grant.earnedAt, grant.sessionId]);
    const moment = moments.get(id) ?? { id, grants: [] };
    moment.grants.push(grant);
    moments.set(id, moment);
  }
  return [...moments.values()].filter(moment => moment.grants.some(grant => !grant.notifiedAt));
}

export function groupAchievementGrants(grants: readonly AchievementGrant[]): AchievementGroup[] {
  const groups = new Map<string, AchievementGrant[]>();
  for (const grant of grants) {
    const rule = getAchievementDefinition(grant.id);
    if (!rule) continue;
    const key = achievementGroupKey(rule, grant.scope);
    const items = groups.get(key) ?? [];
    items.push(grant);
    groups.set(key, items);
  }
  const tier = (grant: AchievementGrant) => ({ rule: getAchievementDefinition(grant.id)!, scope: grant.scope });
  return [...groups].map(([key, items]) => {
    items.sort((left, right) => compareAchievementTiers(tier(left), tier(right)));
    return { key, leading: items[0], additional: items.slice(1) };
  }).sort((left, right) => compareAchievementLevels(tier(left.leading), tier(right.leading)));
}
