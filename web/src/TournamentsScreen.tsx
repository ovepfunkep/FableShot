import { ChoicePicker } from './ChoicePicker.tsx';
import { prepareTournament } from './tournament-import.ts';
import { grantHost } from './competition-history.ts';
import { ArenaLauncher } from './ArenaScreen.tsx';
import { useMemo, useRef, useState } from 'react';
import { BottomSheet, useConfirmation } from './BottomSheet.tsx';
import { Icon } from './TrainingChrome.tsx';
import { BOW_CATEGORIES, bowCategoryName } from './equipment.ts';
import type { DiaryEntry } from './persistence.ts';
import { compareDiaryDate } from './diary-history.ts';
import { roundShots } from './practice.ts';
import { summarize } from './target.ts';
import { emptyTournamentStart, isTournament, MAX_PROTOCOL_FILE, readTournamentAttachment, tournamentLinks, tournamentStatuses, tournamentTitle } from './tournaments.ts';
import type { Tournament, TournamentAttachment, TournamentStart } from './tournaments.ts';
import { useTrainingPreferences } from './TrainingPreferences.tsx';
import { exportDocument } from './document-export.ts';
import './tournaments.css';
import { StageEditor, StageReports } from './TournamentStages.tsx';
import { stageParts, tournamentPortion, withSessions } from './tournament-stages.ts';

const localDate = new Intl.DateTimeFormat('sv-SE');
const date = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium' });
const sessionLabel = (entry: DiaryEntry) => `${entry.startedAt ? date.format(new Date(entry.startedAt)) : 'Без даты'} · ${entry.title || 'Тренировка'}`;

import {CompetitionDocument} from './CompetitionDocument.tsx';
import { ProtocolImport } from './ProtocolImport.tsx';
function blankResult(start:TournamentStart) {
  return !start.sessionIds.length && !start.stages?.length && !start.result.trim() &&
    !start.place && !start.medal && !start.imported;
}
function StartEditor({ start, index, entries, occupied, onChange, onRemove, shownStatus, onStatus }: {
  shownStatus:TournamentStart['status']; onStatus:(start:TournamentStart)=>void;
  start: TournamentStart; index: number; entries: readonly DiaryEntry[]; occupied: ReadonlySet<string>;
  onChange: (value: TournamentStart) => void; onRemove?: () => void;
}) {
  const {ask,confirmation}=useConfirmation();
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(20);
  const search = query.trim().toLocaleLowerCase('ru-RU');
  const linked = new Set(start.sessionIds);
  const candidates = entries.filter(entry => linked.has(entry.id) ||
    (!entry.deletedAt && !occupied.has(entry.id) && sessionLabel(entry).toLocaleLowerCase('ru-RU').includes(search)));
  return <fieldset className="tournament-start">
    <legend>Старт {index + 1}</legend>
    {confirmation}
    <div className="tournament-fields">
      <label>Категория<input value={start.category} maxLength={120} placeholder="Например, мужчины 18 м"
        onChange={e => onChange({ ...start, category: e.target.value })} /></label>
      <ChoicePicker label="Тип лука" value={start.bow ?? ''}
        options={[{ value: '', label: 'Не указан' }, ...BOW_CATEGORIES]}
        onChange={value => onChange({ ...start, bow: BOW_CATEGORIES.find(category => category.value === value)?.value ?? null })} />
      <ChoicePicker label="Статус" value={shownStatus}
        options={Object.entries(tournamentStatuses).map(([value, label]) => ({ value, label }))}
        onChange={value => {
        const status = value as TournamentStart['status'];
        const change=()=>onStatus(status === 'participated' ? { ...start, status } :
          { ...start, status, result: '', place: null, imported: undefined, medal: undefined });
        if (status!=='participated' && (start.result || start.place!=null || start.imported || start.medal))
          ask({title:'Сменить статус и убрать результат?',detail:'Итог по протоколу, место и медаль будут очищены. Тренировки сохранятся.',action:'Сменить статус',accept:change});
        else change();
      }} />
      {start.status==='participated' && <>
        <label className="tournament-wide">Итог по протоколу<input value={start.result} maxLength={240} placeholder="Очки, счёт матча, DNF или DSQ"
          onChange={e => onChange({ ...start, result: e.target.value })} /></label>
        <label>Место<input type="number" inputMode="numeric" min={1} step={1} value={start.place ?? ''}
          onChange={e => onChange({ ...start, place: e.target.value ? e.target.valueAsNumber : null })} /></label>
        <label>Участников в категории<input type="number" inputMode="numeric" min={1} step={1} value={start.participants ?? ''}
          onChange={e => onChange({ ...start, participants: e.target.value ? e.target.valueAsNumber : null })} /></label>
      </>}
    </div>
    {start.status!=='absent' && <CompetitionDocument start={start} onChange={onChange}/>}
    {start.status==='participated' && <>
      <label>Медаль по протоколу<select value={start.medal ?? ''} onChange={e=>onChange({...start,medal:e.target.value as TournamentStart['medal'] || undefined})}>
        <option value="">Не указана</option><option value="gold">Золото</option><option value="silver">Серебро</option><option value="bronze">Бронза</option>
      </select></label>
      <ProtocolImport start={start} onChange={onChange}/>
    </>}
    <details className="tournament-link-picker">
      <summary>Связанные тренировки{linked.size ? ` · ${linked.size}` : ''}</summary>
      <label>Поиск тренировки<input type="search" value={query} onChange={e => { setQuery(e.target.value); setLimit(20); }} /></label>
      {!candidates.length && <p>Подходящих тренировок пока нет.</p>}
      <div className="tournament-link-list">
        {candidates.filter((entry, index) => index < limit || linked.has(entry.id)).map(entry => <label key={entry.id}>
          <input type="checkbox" checked={linked.has(entry.id)} onChange={e => {
            const ids=e.target.checked?[...start.sessionIds,entry.id]:start.sessionIds.filter(id=>id!==entry.id);
            const affected=start.stages?.filter(s=>stageParts(s).some(p=>p.entryId===entry.id))??[];
            const apply=()=>onChange(withSessions(start,ids));
            if(!e.target.checked && affected.length) ask({title:'Отвязать тренировку?',
              detail:'Будут сняты все привязки серий этих этапов, включая другие тренировки. '+affected.map(s=>s.title||s.opponent||'Этап '+(start.stages!.indexOf(s)+1)).join(', '),
              action:'Отвязать',accept:apply});
            else apply();
          }} />
          <span>{sessionLabel(entry)}{entry.deletedAt ? ' · в корзине' : ''}</span>
        </label>)}
      </div>
      {candidates.length > limit && <button type="button" className="text-action" onClick={() => setLimit(limit + 20)}>Показать ещё</button>}
    </details>
    {start.status !== 'absent' && <details className="tournament-link-picker">
      <summary>Этапы и дуэли{start.stages?.length ? ' · ' + start.stages.length : ''}</summary>
      <StageEditor stages={start.stages ?? []} sessions={entries.filter(e => linked.has(e.id) && !e.deletedAt)
        .map(entry => ({ entry, label: sessionLabel(entry) }))} onChange={stages => onChange({ ...start, stages })} />
    </details>}
    {onRemove && <button type="button" className="text-action tournament-danger" onClick={()=>ask({
      title:'Убрать старт '+(index+1)+'?',detail:'Этапы и результаты старта будут убраны из турнира. Тренировки сохранятся.',action:'Убрать',accept:onRemove
    })}>Убрать старт {index + 1}</button>}
  </fieldset>;
}

import { CompetitionHistory } from './CompetitionHistory.tsx';
export function TournamentsScreen({ onStart,onTarget,cupGrants,write,excluded, tournaments, entries, onBack, onSave, onRemove, onFinish, onOpenSession, passportId }: {
  onStart:(choice:import('./tournaments.ts').TournamentChoice)=>void;
  onTarget?:(event:string)=>void;
  cupGrants:import('./achievement-ledger.ts').AchievementGrant[];
  write:import('./CompetitionHistory.tsx').WriteHistory;
  excluded:string[]; tournaments: readonly Tournament[]; entries: readonly DiaryEntry[]; onBack: () => void;
  onSave: (value: Tournament) => Promise<boolean>; onRemove: (id: string) => Promise<boolean>; onOpenSession: (id: string, pauseId?: string) => void;
  onFinish: (id: string) => Promise<boolean>;
  passportId?: string | null;
}) {
  const { preferences } = useTrainingPreferences();
  const [draft, setDraft] = useState<Tournament | null>(null);
  const [incoming,setIncoming]=useState<ReturnType<typeof prepareTournament>>();
  const [importProblem,setImportProblem]=useState('');
  const [removing, setRemoving] = useState<Tournament | null>(null);
  const [finishing, setFinishing] = useState<Tournament | null>(null);
  const [celebration, setCelebration] = useState<{ id: string; prize: boolean } | null>(null);
  const [readingFile, setReadingFile] = useState(false);
  const [attachmentError, setAttachmentError] = useState<{ id: string; message: string } | null>(null);
  const [exportingFile, setExportingFile] = useState(false);
  const editGeneration = useRef(0);
  const original=useRef<Tournament|null>(null);
  const {ask,confirmation}=useConfirmation();
  const [saving,setSaving]=useState(false);
  const [error, setError] = useState('');
  const ordered = useMemo(() => [...entries].sort(compareDiaryDate), [entries]);
  const links = useMemo(() => tournamentLinks(tournaments), [tournaments]);
  const byId = useMemo(() => new Map(entries.map(entry => [entry.id, entry])), [entries]);
  const ongoing=entries.find(e=>!e.deletedAt && !e.practice.savedAt && !e.paused);
  function continueSession(entry:DiaryEntry) {
    if(entry.paused && ongoing) ask({title:'Приостановить текущую тренировку?',
      detail:'Стрелы сохранятся в дневнике.',action:'Продолжить турнир',accept:()=>onOpenSession(entry.id,ongoing.id)});
    else onOpenSession(entry.id);
  }
  const visibleTournaments = passportId
    ? tournaments.filter(item => item.id === passportId)
    : [...tournaments].sort((a, b) => b.from.localeCompare(a.from));
  // Only new starts follow the date and recorded results. An explicit choice always wins.
  const [automatic,setAutomatic]=useState<string[]>([]);
  function statusFor(item:Tournament,start:TournamentStart) {
    if(!automatic.includes(start.id)) return start.status;
    return (item.to||item.from)>=localDate.format(new Date()) && blankResult(start)?'planned':'participated';
  }
  const edit = (value: Tournament, fresh=false) => { setAutomatic(fresh?value.starts.map(s=>s.id):[]); original.current=value; editGeneration.current++; setReadingFile(false); setError(''); setDraft(value); };
  const closeEditor = () => { editGeneration.current++; setReadingFile(false); setDraft(null); };

  async function addAttachment(file: File) {
    if (!draft || readingFile || (draft.attachments?.length ?? 0) >= 3) return;
    const generation = editGeneration.current;
    setReadingFile(true); setError('');
    try {
      const value = await readTournamentAttachment(file);
      if (generation === editGeneration.current) {
        setDraft(current => current ? { ...current, attachments: [...(current.attachments ?? []), value] } : null);
      }
    } catch (cause) {
      if (generation === editGeneration.current) setError(cause instanceof Error ? cause.message : 'Не удалось прочитать файл.');
    } finally {
      if (generation === editGeneration.current) setReadingFile(false);
    }
  }

  async function openPdf(id: string, file: TournamentAttachment) {
    if (exportingFile) return;
    setExportingFile(true); setAttachmentError(null);
    try {
      await exportDocument({ name: `FableShot-протокол-${file.id.slice(0, 8)}.pdf`, mimeType: 'application/pdf',
        bytes: Uint8Array.from(atob(file.data), char => char.charCodeAt(0)) });
    } catch (cause) {
      setAttachmentError({ id, message: cause instanceof Error ? cause.message : 'Не удалось открыть протокол.' });
    } finally { setExportingFile(false); }
  }
  return <main className="conditions-page" data-testid="tournaments-screen">
    <header className="topbar">
      <button type="button" className="icon-button" aria-label="Назад" onClick={onBack}><Icon name="back" /></button>
      <h1>{passportId ? 'Паспорт турнира' : 'Турниры'}</h1>
    </header>
    <div className="conditions-content tournament-list">
      {!passportId && <button type="button" className="primary" onClick={() => edit({ id: crypto.randomUUID(), title: '', from: localDate.format(new Date()),
        to: null, venue: '', protocol: '', note: '', starts: [emptyTournamentStart()] },true)}>Добавить турнир</button>}
      {!passportId && <details className="tournament-link-picker">
        <summary>Импорт паспорта</summary>
        <input aria-label="Файл паспорта" type="file" accept=".json" onChange={async event=>{
          const file=event.target.files?.[0];event.target.value='';
          if(!file) return;
          setIncoming(undefined);setImportProblem('');
          try {
            if(file.size>512000) throw Error('Файл паспорта больше 500 КБ.');
            setIncoming(prepareTournament(await file.text(),tournaments,entries));
          } catch(error) {setImportProblem(error instanceof SyntaxError?'Проверь JSON.':error instanceof Error?error.message:'Не удалось прочитать файл.');}
        }}/>
        {importProblem && <p role="alert">{importProblem}</p>}
        {incoming && <section>
          <strong>{tournamentTitle(incoming.value)} · {incoming.value.from}</strong>
          {incoming.stages.map(s=><p key={s.id}>{s.title} {s.opponent} · {s.result} · серий {stageParts(s).reduce((n,p)=>n+p.seriesIds.length,0)}</p>)}
          {incoming.warnings.map((w,i)=><p key={i}>{w}</p>)}
          <button type="button" className="primary" onClick={()=>{edit(incoming.value);setIncoming(undefined);}}>Проверить перед сохранением</button>
        </section>}
      </details>}
      {!passportId && <ArenaLauncher onTarget={onTarget} onHosted={host=>write(d=>grantHost(d,new Date().toISOString(),host))} entries={entries} />}
      {!passportId && <CompetitionHistory cupGrants={cupGrants} write={write} tournaments={tournaments} entries={entries} excluded={excluded} category={preferences.rankCategory??null}/>}
      {!visibleTournaments.length && <p className="tournament-empty">{passportId
        ? 'Турнир больше недоступен.' : 'Здесь появятся твои турниры, категории и места.'}</p>}
      {visibleTournaments.map(item => <article key={item.id} className="tournament-card" data-testid="tournament-card"
        data-finish-effect={preferences.animations && celebration?.id === item.id ? celebration.prize ? 'prize' : 'normal' : undefined}
        onAnimationEnd={event => { if (event.target === event.currentTarget && celebration?.id === item.id) setCelebration(null); }}>
        <header><Icon name="trophy" /><h2>{tournamentTitle(item)}</h2>
          <button type="button" className="icon-button" aria-label={`Редактировать ${tournamentTitle(item)}`} onClick={() => edit(structuredClone(item))}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m4 16 12-12 4 4L8 20H4zm9-9 4 4" /></svg>
          </button>
        </header>
        <p>{date.format(new Date(`${item.from}T12:00:00`))}{item.to ? ` — ${date.format(new Date(`${item.to}T12:00:00`))}` : ''}{item.venue ? ` · ${item.venue}` : ''}{item.completed ? ' · Завершён' : ''}</p>
        {item.starts.map((start, index) => {
          const sessions = start.sessionIds.flatMap(id => { const entry = byId.get(id); return entry && !entry.deletedAt ? [entry] : []; });
          const saved=sessions.filter(e=>!!e.practice.savedAt);
          const live=sessions.filter(e=>!e.practice.savedAt);
          const canStart=start.status==='planned' || start.status==='participated' &&
            (item.to??item.from)>=localDate.format(new Date()) && blankResult(start);
          const shots = sessions.flatMap(entry => tournamentPortion(entry, start, 'scored')?.practice.rounds.flatMap(roundShots) ?? []);
          const score = summarize(shots);
          return <section className="tournament-result" key={start.id}>
            <div className="tournament-result-header"><h3>{start.category || `Старт ${index + 1}`}</h3><span>{tournamentStatuses[start.status]}</span></div>
            {start.bow && <p>{bowCategoryName(start.bow)}</p>}
            {canStart && !item.completed && !live.length &&
              <button type="button" className="text-action" onClick={()=>onStart({tournamentId:item.id,startId:start.id})}>Начать тренировку</button>}
            {live.map(entry=><button type="button" className="text-action" key={entry.id} onClick={()=>continueSession(entry)}>
              Продолжить тренировку{live.length>1?' · '+sessionLabel(entry):''}
            </button>)}
            <div className="tournament-score-row">
              {start.result && <div><span>По протоколу</span><strong>{start.result}</strong></div>}
              {start.place !== null && <div><span>Место</span><strong>{start.place}{start.participants ? ` из ${start.participants}` : ''}</strong></div>}
              {!!shots.length && <div><span>По стрелам</span><strong>{score.points}/{score.maximum}</strong></div>}
            </div>
            {!!start.stages?.length && <StageReports stages={start.stages} sessions={sessions} />}
            {!!saved.length && <details><summary>Тренировки · {saved.length}</summary>
              {saved.map(entry => <button type="button" key={entry.id} className="text-action" onClick={() => onOpenSession(entry.id)}>{sessionLabel(entry)}</button>)}
            </details>}
          </section>;
        })}
        {item.note && <p className="tournament-note">{item.note}</p>}
        {!!item.attachments?.length && <details className="tournament-attachments"><summary>Вложения · {item.attachments.length}</summary>
          {item.attachments.map(file => file.type === 'application/pdf'
            ? <button type="button" key={file.id} className="text-action" disabled={exportingFile} onClick={() => void openPdf(item.id, file)}>{file.name}</button>
            : <figure key={file.id}><img loading="lazy" src={`data:${file.type};base64,${file.data}`} alt={file.name} /><figcaption>{file.name}</figcaption></figure>)}
          {attachmentError?.id === item.id && <p role="alert">{attachmentError.message}</p>}
        </details>}
        <footer>
          {item.protocol && <a href={item.protocol} target="_blank" rel="noreferrer">Протокол</a>}
          {!item.completed && item.starts.some(start => start.status === 'participated') && <button type="button" className="text-action"
            onClick={() => { setError(''); setFinishing(item); }}>Завершить турнир</button>}
        </footer>
      </article>)}
    </div>
    {!draft && confirmation}
    {draft && <BottomSheet title={tournaments.some(item => item.id === draft.id) ? 'Редактировать турнир' : 'Участие в турнире'} tag="tournament-editor" onClose={closeEditor} startAtTop
      onDismissRequest={()=>{
        if(saving) return false;
        if(!readingFile && (original.current===draft || JSON.stringify(original.current)===JSON.stringify(draft))) return true;
        ask({title:'Закрыть турнир без сохранения?',action:'Не сохранять',accept:closeEditor});
        return false;
      }}>
      {confirmation}
      <form className="tournament-form" onSubmit={async event => {
        event.preventDefault();
        if (readingFile || saving) return;
        const value = { ...draft, title: draft.title.trim(), venue: draft.venue.trim(), note: draft.note.trim(), protocol: draft.protocol.trim(),
          starts: draft.starts.map(start => ({ ...start, status:statusFor(draft,start), category: start.category.trim(), result: start.result.trim() })) };
        if (!isTournament(value)) { setError('Проверь даты, ссылку и место. Место не может превышать число участников.'); return; }
        setSaving(true);
        try {
          if (await onSave(value)) closeEditor();
          else setError('Не удалось сохранить турнир. Проверь связанные тренировки и общий размер вложений.');
        } finally {setSaving(false);}
      }}>
        <div className="tournament-fields">
          <label className="tournament-wide">Название<input value={draft.title} maxLength={160} onChange={e => setDraft({ ...draft, title: e.target.value })} /></label>
          <label>Начало<input type="date" required value={draft.from} onChange={e => setDraft({ ...draft, from: e.target.value })} /></label>
          <label>Конец<input type="date" min={draft.from} value={draft.to ?? ''} onChange={e => setDraft({ ...draft, to: e.target.value || null })} /></label>
          <label className="tournament-wide">Место проведения<input value={draft.venue} maxLength={160} onChange={e => setDraft({ ...draft, venue: e.target.value })} /></label>
        </div>
        {draft.starts.map((start, index) => {
          const occupied = new Set([...links].filter(([, link]) => link.tournament.id !== draft.id).map(([id]) => id));
          draft.starts.forEach(other => { if (other.id !== start.id) other.sessionIds.forEach(id => occupied.add(id)); });
          const change=(value:TournamentStart)=>setDraft({ ...draft, starts: draft.starts.map(item => item.id === value.id ? value : item) });
          return <StartEditor key={start.id} start={start} index={index} entries={ordered} occupied={occupied}
            shownStatus={statusFor(draft,start)} onStatus={value=>{setAutomatic(ids=>ids.filter(id=>id!==start.id));change(value);}}
            onChange={change}
            onRemove={draft.starts.length > 1 ? () => setDraft({ ...draft, starts: draft.starts.filter(item => item.id !== start.id) }) : undefined} />;
        })}
        <button type="button" className="text-action" disabled={draft.starts.length >= 40}
          onClick={() => {
            const start=emptyTournamentStart();
            setAutomatic(ids=>[...ids,start.id]);
            setDraft({ ...draft, starts: [...draft.starts, start] });
          }}>Добавить старт</button>
        <details className="tournament-extras"><summary>Протокол и заметка</summary>
          <label>Ссылка на протокол<input type="url" value={draft.protocol} maxLength={2000} onChange={e => setDraft({ ...draft, protocol: e.target.value })} /></label>
          <label>Заметка<textarea value={draft.note} maxLength={4000} onChange={e => setDraft({ ...draft, note: e.target.value })} /></label>
          {(draft.attachments ?? []).map(file => <div className="tournament-file" key={file.id}>
            <span>{file.name}</span>
            <button type="button" className="icon-button" aria-label={`Убрать ${file.name}`} onClick={() =>
              setDraft({ ...draft, attachments: draft.attachments?.filter(item => item.id !== file.id) })}><Icon name="delete" /></button>
          </div>)}
          <label>Прикрепить протокол<input type="file" accept="application/pdf,image/jpeg,image/png" disabled={readingFile || (draft.attachments?.length ?? 0) >= 3}
            onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void addAttachment(file); }} /></label>
          <small>PDF до {MAX_PROTOCOL_FILE / 1024} КБ. Большие фото уменьшаются при добавлении.</small>
        </details>
        <div className="tournament-submit">
          {error && <p role="alert">{error}</p>}
          <button type="submit" className="primary" disabled={readingFile || saving}>Сохранить турнир</button>
        </div>
        {tournaments.some(item => item.id === draft.id) && <button type="button" className="text-action tournament-danger"
          disabled={readingFile || saving} onClick={() => { setError(''); setRemoving(draft); }}>Удалить турнир</button>}
      </form>
    </BottomSheet>}
    {finishing && <BottomSheet title="Завершить турнир?" onClose={() => setFinishing(null)}>
      <p>Завершённый турнир можно редактировать из паспорта.</p>
      {error && <p role="alert">{error}</p>}
      <button type="button" className="primary" onClick={async () => {
        if (!await onFinish(finishing.id)) { setError('Не удалось завершить турнир.'); return; }
        if (preferences.animations && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
          setCelebration({ id: finishing.id, prize: finishing.starts.some(start => start.status === 'participated' && start.place !== null && start.place <= 3) });
        }
        setFinishing(null);
      }}>Завершить</button>
    </BottomSheet>}
    {removing && <BottomSheet title="Удалить турнир?" onClose={() => setRemoving(null)}>
      <p>Паспорт и отметки турнира будут удалены. Связанные тренировки останутся в дневнике.</p>
      {error && <p role="alert">{error}</p>}
      <button type="button" className="primary" onClick={async () => {
        if (await onRemove(removing.id)) {
          setRemoving(null);
          closeEditor();
          if (passportId) onBack();
        } else setError('Не удалось удалить турнир.');
      }}>Удалить турнир</button>
    </BottomSheet>}
  </main>;
}
