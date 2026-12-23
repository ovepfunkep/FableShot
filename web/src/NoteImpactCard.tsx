import { useMemo, useState } from 'react';
import { ChoicePicker } from './ChoicePicker.tsx';
import { chartScale } from './chart-metrics.ts';
import { importantNoteTitle } from './diary-notes.ts';
import type { DiaryNote } from './diary-notes.ts';
import { ImportantNoteIcon } from './ImportantNoteMarker.tsx';
import { buildNoteImpact, compareNoteImpact, noteImpactDelta, NOTE_IMPACT_METRICS } from './note-impact.ts';
import type { NoteImpactMetric, NoteImpactWindow } from './note-impact.ts';
import type { DiaryEntry } from './persistence.ts';
import { TIMELINE_METRICS } from './progress-timeline.ts';
import type { progressPeriodRange } from './progress-timeline.ts';
import { statisticVisible } from './statistics-visibility.ts';
import { useTrainingPreferences } from './TrainingPreferences.tsx';
import './note-impact.css';

const metrics = TIMELINE_METRICS.filter(metric => NOTE_IMPACT_METRICS.some(key => key === metric.key))
  .map(metric => ({ ...metric, key: metric.key as NoteImpactMetric }));
const dateLabel = (date: string | null) => date ? date.split('-').reverse().join('.') : 'Дата неизвестна';
const directions = { positive: 'Улучшение', negative: 'Ухудшение', neutral: 'Без изменений' };
const windows: readonly NoteImpactWindow[] = [3, 5, 10, 'all'];
const unavailable = {
  standalone: 'Сравнение доступно для заметок, связанных с тренировкой или серией.',
  'missing-series': 'Связанная серия удалена. Сравнение недоступно.',
  conditions: 'Для сравнения нужны известные дистанция, мишень и класс лука.',
};

type Impact = NonNullable<ReturnType<typeof compareNoteImpact>>;

function NoteImpactChart({ impact, metric, format }: {
  impact: Impact; metric: NoteImpactMetric; format: (value: number | null) => string;
}) {
  const sides = [impact.before, impact.after];
  const values = sides.flatMap(side => [side.values[metric], ...side.points.map(point => point.values[metric])])
    .filter((value): value is number => value !== null);
  if (!values.length) return <p className="report-metrics-muted" role="status">Нет измерений для графика.</p>;
  const { lower, upper, ticks } = chartScale(values, metric);
  const axisTicks = ticks.length > 5
    ? ticks.filter((_, index) => index === 0 || index === ticks.length - 1 || index % Math.ceil(ticks.length / 4) === 0) : ticks;
  const y = (value: number) => 92 - 80 * (value - lower) / (upper - lower);
  const count = impact.before.points.length + impact.after.points.length;
  const step = 304 / (count + 1);
  const split = 8 + step * (impact.before.points.length + .5);
  return <figure className="note-impact-chart">
    <div className="note-impact-plot">
    <div className="note-impact-axis" aria-hidden="true">
      {axisTicks.map(value => <span key={value} style={{ top: `${100 * y(value) / 104}%` }}>{format(value)}</span>)}
    </div>
    <svg viewBox="0 0 320 104" preserveAspectRatio="none" role="img"
      aria-label={`Результаты по порядку, граница замечания и средние до и после. Шкала от ${format(lower)} до ${format(upper)}`}>
      {axisTicks.map(value => <line key={value} className="note-impact-guide" x1="0" x2="320" y1={y(value)} y2={y(value)} />)}
      <line className="note-impact-boundary" x1={split} x2={split} y1="4" y2="100" />
      {sides.map((side, index) => {
        const average = side.values[metric];
        const offset = index ? impact.before.points.length : 0;
        return <g key={index}>
          {average !== null && <line className="note-impact-mean" x1={index ? split : 8} x2={index ? 312 : split}
            y1={y(average)} y2={y(average)} />}
          {side.points.map((point, position) => {
            const value = point.values[metric];
            return value === null ? null : <circle key={point.id} cx={8 + step * (offset + position + 1)} cy={y(value)} r="3">
              <title>{dateLabel(point.date)} · {point.label} · {format(value)}</title>
            </circle>;
          })}
        </g>;
      })}
    </svg>
    </div>
    <figcaption className="report-metrics-muted">Точки — результаты по порядку. Пунктир — средние сторон, вертикаль — замечание.</figcaption>
    <details>
      <summary>Значения на графике</summary>
      {sides.map((side, index) => <div key={index}>
        <strong>{index ? 'После' : 'До'} · {format(side.values[metric])}</strong>
        <ul>{side.points.map(point => <li key={point.id}>{dateLabel(point.date)} · {point.label} · {format(point.values[metric])}</li>)}</ul>
      </div>)}
    </details>
  </figure>;
}

export function NoteImpactCard({ entries, originals, standalone, range, today }: {
  entries: readonly DiaryEntry[]; originals: readonly DiaryEntry[]; standalone: readonly DiaryNote[];
  range: ReturnType<typeof progressPeriodRange>; today: string;
}) {
  const { preferences } = useTrainingPreferences();
  const { from, to, valid } = range;
  const model = useMemo(() => buildNoteImpact(entries, originals, standalone.filter(note => valid &&
    note.localDate <= today && (!from || note.localDate >= from) && (!to || note.localDate <= to))),
  [entries, originals, standalone, valid, from, to, today]);
  const [eventId, setEventId] = useState('');
  const [conditionChoice, setConditionChoice] = useState<{ eventId: string; key: string } | null>(null);
  const [window, setWindow] = useState<NoteImpactWindow>(5);
  const [stopAtNext, setStopAtNext] = useState(false);
  const [chartMetric, setChartMetric] = useState<NoteImpactMetric>('average');
  const event = model.events.find(item => item.id === eventId) ?? (model.events.length === 1 ? model.events[0] : undefined);
  const key = event?.conditions.length === 1 ? event.conditions[0].key
    : conditionChoice && conditionChoice.eventId === event?.id ? conditionChoice.key : '';
  const impact = useMemo(() => event ? compareNoteImpact(model, event, key, window, stopAtNext) : null,
    [model, event, key, window, stopAtNext]);
  const visible = metrics.filter(metric => statisticVisible(preferences, metric.feature) &&
    (metric.key !== 'stability' || impact?.before.values.stability != null || impact?.after.values.stability != null));
  const chart = statisticVisible(preferences, 'progress_trend') ? visible.find(item => item.key === chartMetric) ?? visible[0] : undefined;
  const volume = statisticVisible(preferences, 'volume');
  const seriesScope = event?.scope === 'series';
  const unit = seriesScope ? 'Серии' : 'Тренировки';
  const format = (metric: NoteImpactMetric, value: number | null, delta = false) => {
    if (value === null) return '—';
    const digits = metric === 'average' && preferences.averageHundredths ? 2 : 1;
    const unit = metric === 'average' ? '' : metric === 'rms' || metric === 'shift' ? ' мм' : delta ? ' п.п.' : '%';
    const resolution = 10 ** -digits;
    if (delta && value !== 0 && Math.abs(value) < resolution / 2) {
      return `${value > 0 ? '+' : '−'}<${resolution.toLocaleString('ru-RU')}${unit}`;
    }
    const text = value.toLocaleString('ru-RU', { minimumFractionDigits: digits, maximumFractionDigits: digits,
      signDisplay: delta ? 'exceptZero' : 'auto' });
    return text + unit;
  };
  const sampleSize = (side: Impact['before']) => !side.points.length ? 'Нет данных' : [
    seriesScope ? `Серии: ${side.points.length}` : null, `Тренировки: ${side.trainings}`,
    volume ? `Стрелы: ${side.arrows}` : null,
  ].filter(Boolean).join(' · ');
  const coverage = (side: Impact['before'], known: number) => {
    if (!side.arrows) return '—';
    const share = `${Math.round(100 * known / side.arrows)}%`;
    return volume ? `${share} (${known} из ${side.arrows})` : share;
  };
  return <section className="report-metrics-card progress-aggregate-card note-impact" aria-labelledby="note-impact-title" data-testid="note-impact">
    <h3 id="note-impact-title" className="important-note-label"><ImportantNoteIcon active />Изменения после замечания</h3>
    {model.events.length ? <ChoicePicker label="Важная заметка для сравнения" testId="note-impact-event" value={event?.id ?? ''}
      selectedLabel={event && `${dateLabel(event.date)} · ${event.context}`} placeholder="Выбрать заметку"
      options={model.events.map(item => ({ value: item.id, label: `${dateLabel(item.date)} · ${importantNoteTitle(item.note)} · ${item.context}` }))}
      onChange={value => { setEventId(value); setConditionChoice(null); }} />
      : <p className="report-metrics-muted" role="status">В этой выборке нет важных заметок.</p>}
    {event && <>
      <details className="note-impact-event">
        <summary><span>{importantNoteTitle(event.note)}</span></summary>
        <p>{[event.note.body, event.note.place, event.note.feeling, event.note.conditions, event.note.tags.join(', ')]
          .filter(value => value.trim()).join('\n')}</p>
      </details>
      {event.unavailable ? <p className="report-metrics-muted" role="status">{unavailable[event.unavailable]}</p> : <>
        {event.conditions.length > 1 ? <ChoicePicker label="Условия сравнения замечания" testId="note-impact-conditions"
          value={key} options={event.conditions.map(option => ({ value: option.key, label: option.label }))}
          onChange={key => setConditionChoice({ eventId: event.id, key })} />
          : <p className="report-metrics-muted">{event.conditions[0]?.label}</p>}
        {!impact ? <p className="report-metrics-muted" role="status">Выбери сопоставимые условия.</p> : <>
          <div className="note-impact-controls">
            <ChoicePicker label={seriesScope ? 'Серий с каждой стороны' : 'Тренировок с каждой стороны'}
              value={String(window)} options={windows.map(value => ({ value: String(value),
                label: value === 'all' ? `Все · ${unit.toLowerCase()}` : `${value} · ${unit.toLowerCase()}` }))}
              onChange={value => { const selected = windows.find(item => String(item) === value); if (selected) setWindow(selected); }} />
            <label><input type="checkbox" checked={stopAtNext} onChange={event => setStopAtNext(event.target.checked)} />
              До следующего важного замечания</label>
          </div>
          {impact.ambiguous ? <p className="report-metrics-muted" role="status">
            Порядок в этом окне неясен. Время тренировок может совпадать или отсутствовать, а момент заметки к тренировке внутри серий неизвестен.
          </p> : <>
            <dl className="note-impact-sizes">
              <div><dt>До</dt><dd>{sampleSize(impact.before)}</dd></div>
              <div><dt>После</dt><dd>{sampleSize(impact.after)}</dd></div>
            </dl>
            {stopAtNext && !impact.hasPossibleCutoff && <p className="report-metrics-muted">В выбранных условиях следующих важных замечаний нет.</p>}
            {(!impact.before.arrows || !impact.after.arrows) && <p className="report-metrics-muted" role="status">
              Для сравнения нужны результаты до и после связанного события.</p>}
            {visible.length > 0 && (impact.before.arrows > 0 || impact.after.arrows > 0) && <>
            <table className="note-impact-table">
              <thead><tr><th scope="col">Показатель</th><th scope="col">До</th><th scope="col">После</th><th scope="col">Изменение</th></tr></thead>
              <tbody>{visible.map(metric => {
                const before = impact.before.values[metric.key], after = impact.after.values[metric.key];
                const delta = noteImpactDelta(metric.key, before, after);
                return <tr key={metric.key} data-testid={`note-impact-${metric.key}`}>
                  <th scope="row">{metric.label}</th><td>{format(metric.key, before)}</td><td>{format(metric.key, after)}</td>
                  <td data-tone={delta?.tone}>{format(metric.key, delta?.value ?? null, true)}
                    {delta && <small className="note-impact-direction">{directions[delta.tone]}</small>}</td>
                </tr>;
              })}</tbody>
            </table>
            {visible.some(metric => metric.key === 'rms' || metric.key === 'shift') && <div className="note-impact-coverage report-metrics-muted">
              {visible.some(metric => metric.key === 'rms') && <p>Покрытие RMS · до {coverage(impact.before, impact.before.rmsKnown)}, после {coverage(impact.after, impact.after.rmsKnown)}</p>}
              {visible.some(metric => metric.key === 'shift') && <p>Координаты для смещения · до {coverage(impact.before, impact.before.known)}, после {coverage(impact.after, impact.after.known)}</p>}
            </div>}
            {chart && impact.before.arrows > 0 && impact.after.arrows > 0 && <>
              <ChoicePicker label="Метрика графика замечания" value={chart.key}
                options={visible.map(({ key, label }) => ({ value: key, label }))}
                onChange={value => { const metric = visible.find(item => item.key === value); if (metric) setChartMetric(metric.key); }} />
              <NoteImpactChart impact={impact} metric={chart.key} format={value => format(chart.key, value)} />
            </>}
            </>}
          </>}
        </>}
      </>}
    </>}
    <small className="report-metrics-muted">Изменение показателей после замечания, не доказательство причины</small>
  </section>;
}
