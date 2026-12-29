import { useEffect, useMemo, useRef, useState } from 'react';
import { BottomSheet } from './ConditionsScreen.tsx';
import { exportDocument } from './document-export.ts';
import type { DiaryEntry } from './persistence.ts';
import { reportCsv, reportSnapshot } from './report-export.ts';
import { useTrainingPreferences } from './TrainingPreferences.tsx';
import { createReportShareSession } from './report-share-session.ts';
import type { PreparedReport, ReportFormat } from './report-share-session.ts';
import { PdfReportPreview } from './PdfReportPreview.tsx';
import { shareReport } from './share-report.ts';
import type { AchievementGrant } from './achievement-ledger.ts';
import { defaultComposition, exportSectionOptions, readReportComposition } from './report-composition.ts';
import type { ReportComposition } from './report-composition.ts';
import { galleryEnabled } from './gallery.ts';
import { reportBlockOrder } from './statistics-visibility.ts';
import './report-export.css';

export function ReportExport({ entry, entries, open, onClose, onAchievement, grants }: {
  entry: DiaryEntry; entries?: readonly DiaryEntry[]; open: boolean; onClose: () => void; onAchievement?: (id: 'APP04') => void;
  grants: readonly AchievementGrant[];
}) {
  const { preferences, update } = useTrainingPreferences();
  // Achievement notifications or opening another sheet must not invalidate files.
  const source = JSON.stringify([entry.id, entry.title, entry.startedAt, entry.localDate, entry.source?.kind, entry.practice, entry.trainingTime, entry.personalRecords, galleryEnabled(preferences),
    preferences.rankCategory, preferences.averageHundredths, preferences.disabledStatistics, preferences.maximumSpread,
    preferences.statisticsView?.distributionView]);
  const snapshot = useMemo(() => reportSnapshot(entry, preferences.rankCategory ?? null, preferences.averageHundredths,
    { grants, entries, includeBestPhoto: galleryEnabled(preferences), disabledStatistics: preferences.disabledStatistics,
      maximumSpread: preferences.maximumSpread, distributionView: preferences.statisticsView?.distributionView }), [source, entries, entry.galleryPhotos]);
  const order = useMemo(() => reportBlockOrder(preferences), [preferences.reportOrder]);
  const [format, setFormat] = useState<ReportFormat | 'csv'>('png');
  const [draftChoices, setDraftChoices] = useState<typeof preferences.reportComposition>();
  const choiceWrite = useRef(0);
  const [choiceError, setChoiceError] = useState('');
  const choices = draftChoices ?? preferences.reportComposition;
  const compositions = useMemo(() => {
    const build = (kind: ReportFormat) => {
      const choice = readReportComposition(choices?.[kind], kind);
      if (!choice) return defaultComposition(snapshot, kind, order);
      return { ...choice, sections: exportSectionOptions(snapshot, kind, order)
        .filter(option => option.available && choice.sections.includes(option.id)).map(option => option.id) };
    };
    return { png: build('png'), pdf: build('pdf') };
  }, [snapshot, choices, order]);
  const session = useMemo(() => createReportShareSession(snapshot, compositions), [snapshot, compositions]);
  const composition = format === 'csv' ? null : compositions[format];
  const sectionOptions = format === 'csv' ? [] : exportSectionOptions(snapshot, format, order);
  function setComposition(next: ReportComposition) {
    if (format === 'csv') return;
    const saved = readReportComposition(choices?.[format], format);
    const unavailable = new Set(sectionOptions.filter(option => !option.available).map(option => option.id));
    const preserved = saved?.sections.filter(id => unavailable.has(id)) ?? [];
    const reportComposition = { ...choices, [format]: { ...next, sections: [...next.sections, ...preserved] } };
    const revision = ++choiceWrite.current;
    setDraftChoices(reportComposition);
    setChoiceError('');
    void update({ ...preferences, reportComposition }).then(saved => {
      if (revision !== choiceWrite.current) return;
      if (!saved) setChoiceError('Не удалось сохранить состав отчёта.');
    });
  }
  const [prepared, setPrepared] = useState<{ session: typeof session; format: ReportFormat; value: PreparedReport } | null>(null);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [pdfPage, setPdfPage] = useState(1);
  const [pngPage, setPngPage] = useState(1);
  const award = useRef(onAchievement); award.current = onAchievement;
  const mounted = useRef(true);
  const currentSession = useRef(session); currentSession.current = session;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => () => { queueMicrotask(() => {
    if (!mounted.current || currentSession.current !== session) session.dispose();
  }); }, [session]);
  useEffect(() => { setPdfPage(1); setPngPage(1); setStatus(''); }, [session]);
  useEffect(() => {
    if (!open) return;
    setError(''); setStatus('');
    if (format === 'csv') { setBusy(false); return; }
    let active = true;
    setBusy(true);
    void session.get(format).then(value => {
      if (!active) return;
      setPrepared({ session, format, value });
      if (format === 'png') award.current?.('APP04');
    }).catch(cause => {
      if (active) setError(cause instanceof Error ? cause.message : 'Не удалось подготовить отчёт.');
    }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [open, format, session]);
  const ready = prepared?.session === session && prepared.format === format ? prepared.value : null;
  async function share() {
    if (!ready || sending) return;
    setSending(true); setError(''); setStatus('');
    try {
      const result = await shareReport(ready.files);
      if (mounted.current) setStatus(result === 'downloaded' ? 'Файл передан на скачивание.' : '');
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : 'Не удалось отправить отчёт.');
    } finally { if (mounted.current) setSending(false); }
  }
  async function csv() {
    if (sending) return;
    setSending(true); setError(''); setStatus('');
    try {
      const result = await exportDocument({ name: `${session.name}.csv`, mimeType: 'text/csv', bytes: reportCsv(entry) });
      if (mounted.current) setStatus(result.saved ? 'CSV передан на сохранение.' : '');
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : 'Не удалось сохранить CSV.');
    } finally { if (mounted.current) setSending(false); }
  }
  if (!open) return null;
  const available = sectionOptions.filter(option => option.available);
  const unavailable = sectionOptions.filter(option => !option.available);
  return <BottomSheet startAtTop className="export-sheet" title="Поделиться" onClose={onClose} tag="report-export">
    <div className="report-export-actions design-segments design-segments-three" role="group" aria-label="Вид отчёта">
      <button type="button" aria-pressed={format === 'png'} disabled={sending} data-testid="report-export-png" onClick={() => setFormat('png')}>Картинка (PNG)</button>
      <button type="button" aria-pressed={format === 'pdf'} disabled={sending} data-testid="report-export-pdf" onClick={() => setFormat('pdf')}>Документ (PDF)</button>
      <button type="button" aria-pressed={format === 'csv'} disabled={sending} data-testid="report-export-csv-tab" onClick={() => setFormat('csv')}>Таблица (CSV)</button>
    </div>
    {composition && <>
    <details className="report-export-composition" open>
      <summary>Состав отчёта <span>{composition.sections.length} из {available.length}</span></summary>
      {choiceError && <p role="alert">{choiceError}</p>}
      <div className="report-export-actions">
        <button type="button" onClick={() => setComposition({ ...composition, sections: available.map(option => option.id) })}>Выбрать всё</button>
        <button type="button" onClick={() => setComposition({ ...composition, sections: [] })}>Снять всё</button>
      </div>
      <div className="report-export-sections">
        {available.map(option => <label key={option.id}>
          <input type="checkbox" checked={composition.sections.includes(option.id)}
            onChange={event => setComposition({ ...composition, sections: event.currentTarget.checked
              ? [...composition.sections, option.id] : composition.sections.filter(id => id !== option.id) })} />
          <span>{option.label}</span>
        </label>)}
      </div>
      {unavailable.length > 0 && <details className="report-unavailable">
        <summary>Нет данных · {unavailable.length}</summary>
        <p>{unavailable.map(option => option.label).join(' · ')}</p>
      </details>}
      {composition.sections.includes('series') && <label className="report-export-show-shots">
        <input type="checkbox" aria-label="Все выстрелы" checked={composition.showShots}
          onChange={event => setComposition({ ...composition, showShots: event.currentTarget.checked })} />
        <span>Все выстрелы<small>Показывать каждую стрелу в сериях</small></span>
      </label>}
    </details>
    <div className="report-export-previews" aria-busy={busy}>
      {!ready && <div className={`report-export-example ${format}`} data-testid="report-export-example" aria-label="Пример оформления отчёта">
        <span>Пример оформления</span><strong>FABLESHOT</strong><small>18 м · 40 см</small>
        <b>540 / 600</b><small>Средний 9,0 · 60 стрел</small>
        <div className="report-example-hits">{[10, 9, 8, 10, 9, 10].map((score, i) => <i key={i}>{score}</i>)}</div>
        {format === 'pdf' && <div className="report-example-chart" aria-hidden="true" />}
      </div>}
      {ready && format === 'png' && <figure>
        <img src={ready.previews[pngPage - 1]} alt={`Тренировка, страница ${pngPage} из ${ready.previews.length}`} />
        {ready.previews.length > 1 && <figcaption className="report-png-pagination">
          <button type="button" aria-label="Предыдущая страница PNG" disabled={pngPage <= 1} onClick={() => setPngPage(pngPage - 1)}>‹</button>
          <span aria-live="polite">Страница {pngPage} из {ready.previews.length}</span>
          <button type="button" aria-label="Следующая страница PNG" disabled={pngPage >= ready.previews.length} onClick={() => setPngPage(pngPage + 1)}>›</button>
        </figcaption>}
      </figure>}
      {ready && format === 'pdf' && <PdfReportPreview file={ready.files[0]} page={pdfPage} onPage={setPdfPage} />}
    </div>
    {busy && <p role="status" className="motion-status" data-busy="true">Готовлю отчёт…</p>}
    </>}
    {format === 'csv' && <div className="report-export-data" data-testid="report-export-csv-panel">
      <p>Все попадания тренировки в таблице для Excel и импорта в другие программы.</p>
    </div>}
    {error && <p role="alert">{error}</p>}
    {status && <p role="status" className="motion-status" data-busy="false" key={status}>{status}</p>}
    <footer className="export-footer">
      {format === 'csv' ? <button type="button" className="report-export-share" data-testid="report-export-csv" disabled={sending} onClick={() => void csv()}>
        {sending ? 'Открываю…' : 'Сохранить CSV'}
      </button> : <button type="button" className="report-export-share" data-testid="report-export-share" disabled={!ready || busy || sending} onClick={() => void share()}>
        {sending ? 'Открываю…' : 'Поделиться'}
      </button>}
    </footer>
  </BottomSheet>;
}
