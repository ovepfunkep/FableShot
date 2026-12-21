import { useEffect, useRef, useState } from 'react';
import './diagnostics.css';
import { exportDocument } from '../document-export.ts';
import { clearVisionDiagnostics, diagnosticConsent, diagnosticSummary, diagnosticZip,
  readDiagnosticCases, removeExportedDiagnosticCases, setDiagnosticConsent } from './diagnostics.ts';

export function VisionDiagnosticsSettings() {
  const [enabled, setEnabled] = useState(() => diagnosticConsent().enabled);
  const [summary, setSummary] = useState<Awaited<ReturnType<typeof diagnosticSummary>> | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef(true);
  const lock = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  async function refresh() {
    try {
      const result = await diagnosticSummary();
      if (active.current) setSummary(result);
    } catch { if (active.current) setMessage('Хранилище диагностики недоступно.'); }
  }
  useEffect(() => { active.current = true; void refresh(); return () => { active.current = false; }; }, []);
  function toggle() {
    if (lock.current) return;
    if (!enabled) { dialog.current?.showModal(); return; }
    try { setDiagnosticConsent(false); setEnabled(false); setMessage('Сбор остановлен. Накопленные данные сохранены.'); }
    catch { setMessage('Не удалось изменить разрешение.'); }
  }
  function allow() {
    try { setDiagnosticConsent(true); setEnabled(true); setMessage('Диагностика сохраняется только на этом устройстве.'); }
    catch { setMessage('Не удалось включить диагностику.'); }
    dialog.current?.close();
  }
  async function run(action: 'export' | 'clear') {
    if (lock.current) return;
    lock.current = true; setBusy(true); setMessage('');
    try {
      if (action === 'clear') {
        await clearVisionDiagnostics(); setMessage('Диагностика очищена. Дневник не изменён.');
      } else {
        const cases = await readDiagnosticCases();
        if (!cases.length) { setMessage('Нет диагностических данных.'); return; }
        const bytes = await diagnosticZip(cases, 1, 1);
        const result = await exportDocument({ name: 'FableShot-Vision-' + new Date().toISOString().slice(0, 10) + '.zip',
          bytes, mimeType: 'application/zip', saveOnly: true, diagnosticArchive: true });
        if (!result.saved) { setMessage('Сохранение отменено.'); return; }
        if (!result.saveConfirmed) {
          setMessage('Скачивание ZIP началось. Браузер не подтверждает сохранение, поэтому диагностика осталась на устройстве.');
          return;
        }
        try {
          await removeExportedDiagnosticCases(cases);
          setMessage('ZIP сохранён. Выгруженная диагностика очищена.');
        } catch { setMessage('ZIP сохранён, но автоматически очистить диагностику не удалось.'); }
      }
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Не удалось выполнить действие.'); }
    finally { lock.current = false; if (active.current) { setBusy(false); void refresh(); } }
  }
  const confirmClear = useRef<HTMLDialogElement>(null);
  return <section className="training-preferences vision-diagnostic-settings" aria-label="Диагностика Vision" data-testid="vision-diagnostics">
    <div className="preference-row">
      <span className="preference-title">Диагностика камеры<small className="preference-subtitle">Для улучшения распознавания</small></span>
      <button type="button" className="preference-switch" role="switch" aria-label="Диагностика камеры" aria-checked={enabled}
        data-testid="setting-vision-diagnostics" disabled={busy} onClick={toggle}><span /></button>
    </div>
    <p className="preference-subtitle">Кадры, предложения алгоритма и итоговые попадания из дневника, даже после выхода из скана. На устройстве, до 14 дней и 150 МБ. После подтверждённого сохранения ZIP выгруженные данные очищаются.</p>
    <p data-testid="vision-diagnostic-summary">{summary ? `${summary.cases} серий · ${summary.frames} кадров · ${(summary.bytes / 1048576).toFixed(1)} МБ` : 'Проверяем хранилище…'}</p>
    <div className="preference-row vision-diagnostic-actions">
      <button type="button" className="primary" data-testid="vision-diagnostic-export" disabled={busy || !summary?.cases} onClick={() => void run('export')}>Выгрузить ZIP</button>
      <button type="button" className="secondary" data-testid="vision-diagnostic-clear" disabled={busy || !summary?.cases} onClick={() => confirmClear.current?.showModal()}>Очистить</button>
    </div>
    {message && <p role="status">{message}</p>}
    {summary?.error && <p role="alert">{summary.error}</p>}
    <dialog ref={dialog} className="preferences-help-dialog" aria-label="Разрешить диагностику">
      <h2>Диагностика камеры</h2><p>Сохраняются выбранные кадры мишени, результаты проверки и попадания из соответствующей серии дневника, даже если ты вышел из скана и ввёл их вручную. В кадре могут оказаться окружающие предметы или люди — направляй камеру только на мишень. Ничего не отправляется автоматически. Перед передачей ZIP проверь содержимое. Выключение остановит сбор, очистка удалит накопленные данные.</p>
      <div className="preference-row"><button type="button" className="secondary" onClick={() => dialog.current?.close()}>Отмена</button>
        <button type="button" className="primary" onClick={allow}>Включить</button></div>
    </dialog>
    <dialog ref={confirmClear} className="preferences-help-dialog" aria-label="Очистить диагностику">
      <h2>Очистить диагностику?</h2><p>Все сохранённые диагностические кадры и результаты будут удалены. Записи дневника не изменятся.</p>
      <div className="preference-row"><button type="button" className="secondary" onClick={() => confirmClear.current?.close()}>Отмена</button>
        <button type="button" className="primary" onClick={() => { confirmClear.current?.close(); void run('clear'); }}>Очистить</button></div>
    </dialog>
  </section>;
}
