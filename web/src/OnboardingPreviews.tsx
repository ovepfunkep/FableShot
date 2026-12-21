import { useState, useSyncExternalStore } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { hitCentroid, hitGeometry, maximumSpread } from './hit-map.ts';
import { performTrainingHaptic } from './native-training-window.ts';
import { formatAverage } from './preferences.ts';
import type { AchievementNoticeMode } from './preferences.ts';
import { scoreOutline } from './score-appearance.ts';
import { DEFAULT_TARGET, scorePoint, summarize } from './target.ts';
import type { Point } from './target.ts';

const group = [{ x: -.6, y: 0 }, { x: .6, y: 0 }, { x: 0, y: -.3 }];
const shots = group.map(point => ({ point, ...scorePoint(point, DEFAULT_TARGET) }));
const result = summarize(shots);
const targetRadiusMm = DEFAULT_TARGET.diameterMm / 2;
const center = hitCentroid(group)!;
const rms = hitGeometry(shots, DEFAULT_TARGET.diameterMm)!.rmsMm!;
const max = maximumSpread(shots, DEFAULT_TARGET.diameterMm)!;

/** Real ring order and normalized sample points; decorative, never writes diary data. */
export function OnboardingFace({ points }: { points: readonly Point[] }) {
  const ringColors = ['#f6f5e9', '#f6f5e9', '#242a2c', '#242a2c', '#3295c7', '#3295c7', '#e44c43', '#e44c43', '#f4ce44', '#f4ce44'];
  return <svg className="onboard-face-illustration" viewBox="0 0 124 124" aria-hidden="true" focusable="false">
    <circle cx="62" cy="62" r="60" fill="none" stroke="var(--accent)" strokeOpacity=".22" />
    {ringColors.map((fill, index) => <circle key={index} cx="62" cy="62" r={54 - index * 5.4} fill={fill} stroke={index === 0 ? '#6d7268' : '#202522'} strokeWidth=".42" />)}
    {points.map((point, index) => <circle key={index} cx={62 + 54 * point.x} cy={62 + 54 * point.y} r="2.65" fill="#171c1a" stroke="#fff" strokeWidth="1.1" />)}
  </svg>;
}

export function AppearancePreview({ borders }: { borders: boolean }) {
  const outline = scoreOutline(shots, borders);
  return <section className="onboard-preview onboard-training-card" aria-label="Пример карточки тренировки"
    data-score-outline={outline ? true : undefined} style={outline ? { '--score-outline': outline } as CSSProperties : undefined}>
    <div className="onboard-appearance-copy"><small>Пример тренировки</small>
      <span className="onboard-training-score">{result.points}<small> / {result.maximum}</small></span>
      <strong>18 м · мишень 40 см</strong>
    </div>
    <OnboardingFace points={group} />
  </section>;
}

const reducedMotion = '(prefers-reduced-motion: reduce)';
function subscribeToMotion(change: () => void) {
  const media = window.matchMedia(reducedMotion);
  media.addEventListener('change', change);
  return () => media.removeEventListener('change', change);
}
const prefersReducedMotion = () => window.matchMedia(reducedMotion).matches;

export function MotionPreview({ flight, celebration, haptics, canVibrate }: {
  flight: boolean; celebration: boolean; haptics: boolean; canVibrate: boolean;
}) {
  const [replay, setReplay] = useState(0);
  const reduce = useSyncExternalStore(subscribeToMotion, prefersReducedMotion);
  const playsFlight = flight && !reduce && replay > 0;
  const playsCelebration = celebration && !reduce && replay > 0;
  return <section className="onboard-preview" aria-label="Пример чистой серии">
    <div className="onboard-preview-heading"><strong>Попробуй эффекты</strong><small>Пробная серия · 10, 10, 10</small></div>
    <div key={replay} className="onboard-motion-demo" data-testid="onboard-motion-demo"
      data-flight={playsFlight} data-celebration={playsCelebration} role="img" aria-label="Чистая серия, 10, 10, 10">
      <div className="onboard-motion-target" aria-hidden="true">{playsFlight && <span className="onboard-motion-ring" />}</div>
      <div className="onboard-motion-cells" aria-hidden="true"><span>10</span><span>10</span><span>10</span></div>
    </div>
    {reduce && <small>Уменьшение движения включено в системе.</small>}
    <button type="button" className="web-onboard-outline" onClick={() => setReplay(replay + 1)}>Повторить серию</button>
    {canVibrate && <button type="button" className="web-onboard-outline" disabled={!haptics}
      onClick={performTrainingHaptic}>Проверить вибрацию</button>}
  </section>;
}

const fatigueGroup = [{ x: -.58, y: -.1 }, { x: -.31, y: .5 }, { x: .39, y: .35 },
  { x: .55, y: -.24 }, { x: -.09, y: -.51 }, { x: .03, y: .05 }];
const x = (point: Point) => 50 + 42 * point.x;
const y = (point: Point) => 50 + 42 * point.y;

function GroupPlot({ points, children }: { points: readonly Point[]; children?: ReactNode }) {
  return <svg className="onboard-group-plot" viewBox="0 0 100 100" aria-hidden="true">
    {[42, 28, 14].map(r => <circle key={r} className="onboard-group-ring" cx="50" cy="50" r={r} />)}
    {children}
    {points.map(point => <circle key={point.x} className="onboard-group-hit" cx={x(point)} cy={y(point)} r="2.4" />)}
  </svg>;
}

export function NoticesPreview({ mode, fatigue }: { mode: AchievementNoticeMode; fatigue: boolean }) {
  return <section className="onboard-preview" aria-label="Примеры подсказок">
    <div key={mode} className="onboard-banner-example" data-testid="onboard-achievement-example" data-mode={mode}>
      <strong>{mode === 'off' ? 'Баннеры скрыты' : 'Новое достижение'}</strong>
      {mode !== 'off' && <><span className="onboard-notice-example-name">Начало пути</span><small>{mode === 'deferred' ? 'Появится после выхода из ввода' : 'Во время ввода попаданий'}</small></>}
    </div>
    <div key={String(fatigue)} className="onboard-fatigue-groups" role="img" aria-label="Ранние попадания ближе друг к другу, чем недавние">
      <div><GroupPlot points={fatigueGroup.map(({ x, y }) => ({ x: x * .45, y: y * .45 }))} /><span>Первые серии</span></div>
      <div><GroupPlot points={fatigueGroup} /><span>Недавние серии</span></div>
    </div>
    {fatigue && <p className="onboard-banner-example" data-testid="onboard-fatigue-warning">Разброс вырос. Возможно, пора отдохнуть.</p>}
  </section>;
}

export function StatisticsPreview({ hundredths, maximum }: { hundredths: boolean; maximum: boolean }) {
  const spread = maximum ? max : rms;
  return <section className="onboard-preview" aria-label="Пример статистики">
    <div className="preference-row">
      <span className="preference-title">Средний балл · 192 за 23 стрелы</span>
      <strong data-testid="onboard-average-example">{formatAverage(192 / 23, hundredths)}</strong>
    </div>
    <div className="onboard-spread" data-testid="onboard-spread-demo" data-metric={maximum ? 'max' : 'rms'}>
      <GroupPlot points={group}>
        {maximum ? <line className="onboard-group-measure" x1={x(group[0])} y1={y(group[0])} x2={x(group[1])} y2={y(group[1])} /> :
          <>
            <circle className="onboard-group-measure" cx={x(center)} cy={y(center)} r={rms / targetRadiusMm * 42} />
            <circle className="onboard-group-hit" cx={x(center)} cy={y(center)} r="1.25" />
          </>}
      </GroupPlot>
      <div>
        <strong>{maximum ? 'Макс. разброс' : 'Разброс RMS'} · <span className="spread-value">{formatAverage(spread, false)} мм</span></strong>
        <small>{maximum ? 'Между двумя самыми дальними попаданиями' : 'Среднеквадратичное расстояние до центра группы'}</small>
      </div>
    </div>
  </section>;
}
