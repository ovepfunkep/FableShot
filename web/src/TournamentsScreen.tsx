import { ChoicePicker } from './ChoicePicker.tsx';
import { prepareTournament } from './tournament-import.ts';
import { grantHost } from './competition-history.ts';
import { ArenaScreen, HostedRow, EventActions, library, RestoreEvent, type OrganizerView } from './ArenaScreen.tsx';
import { athletes, attachPersonal, currentEvent, eventDate, eventFinished, eventKey, eventName, publishEnds, withHostResult, type SavedEvent } from './hosted-tournament.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { BottomSheet, useConfirmation } from './BottomSheet.tsx';
import { Icon } from './TrainingChrome.tsx';
import { BOW_CATEGORIES, bowCategoryName } from './equipment.ts';
import type { DiaryEntry } from './persistence.ts';
import { compareDiaryDate } from './diary-history.ts';
import { roundShots } from './practice.ts';
import { summarize } from './target.ts';
import { emptyTournamentStart, saveTournament, isTournament, attachmentContent, persistTournamentSources, readTournamentAttachment, tournamentLinks, tournamentStatuses, tournamentTitle } from './tournaments.ts';
import type { Tournament, TournamentAttachment, TournamentStart } from './tournaments.ts';
import { useTrainingPreferences } from './TrainingPreferences.tsx';
import { exportDocument } from './document-export.ts';
import './tournaments.css';
import './cup.css';
import { FileReview, ImportButton } from './TournamentImport.tsx';
import { TournamentBookView } from './TournamentBook.tsx';
import { TournamentAward, TournamentMedal } from './TournamentAward.tsx';
import { bookData,resolvePerson } from './tournament-book.ts';
import { qualification } from './competition-practice.ts';
import { FreeDuelSetup } from './FreeDuelSetup.tsx';
import type { FreeDuel } from './free-duel.ts';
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
function ProtocolImage({file, alt}: {file: TournamentAttachment; alt: string}) {
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true, src = '';
    setFailed(false);
    setUrl(undefined);
    void attachmentContent(file).then(bytes => {
      if (!active) return;
      src = URL.createObjectURL(new Blob([bytes], {type: file.type}));
      setUrl(src);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; if (src) URL.revokeObjectURL(src); };
  }, [file]);
  if (failed) return alt ? <span role="alert">Не удалось открыть фото</span> : null;
  return url ? <img loading="lazy" src={url} alt={alt} onError={() => setFailed(true)} /> : null;
}

function SelectAthlete({event,items,close,save}:{event:SavedEvent;items:readonly Tournament[];close:()=>void;save:(item:Tournament)=>Promise<boolean>}) {
  const key=eventKey(event);
  const own=items.find(t=>t.host?.key===key);
  const [id,setId]=useState(own?.host?.athlete??'');
  const [selected,choose]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const options=items.filter(t=>!t.host).flatMap(t=>t.starts.filter(s=>s.status!=='absent').map(s=>({t,s})));
  const existing=selected?options[Number(selected)]:undefined;
  async function apply(unlink=false) {
    setBusy(true);
    try {
      const item=unlink&&own?{...own,host:undefined}:attachPersonal(event,id,existing?.t,existing?.s.id);
      if(!await save(item))throw Error();
      close();
    } catch {setError('Не удалось сохранить связь с дневником. Проверь выбранный старт.');setBusy(false);}
  }
  return <BottomSheet title="Моё выступление" onClose={close} onDismissRequest={()=>!busy}>
    <div className="tournament-form">
      <strong>{eventName(event)}</strong>
      {own?<><p>В дневнике · {tournamentTitle(own)}</p>
        <button className="text-action" disabled={busy} onClick={()=>void apply(true)}>Отвязать личный старт</button></>:<>
        <label>Я в составе<select value={id} onChange={e=>setId(e.target.value)}>
          <option value="">Выбери себя</option>
          {athletes(event).map((p,i)=><option key={p.id} value={p.id}>{i+1}. {p.name}{'team' in p&&p.team?' · '+p.team:''}</option>)}
        </select></label>
        {!!options.length&&<label>В дневнике<select value={selected} onChange={e=>choose(e.target.value)}>
          <option value="">Создать личный старт</option>
          {options.map(({t,s},i)=><option key={i} value={i}>{t.from} · {tournamentTitle(t)} · {s.category||'Старт '+(t.starts.indexOf(s)+1)}</option>)}
        </select></label>}
        {!!existing?.s.sessionIds.length&&<p>Полные серии квалификации из выбранного старта попадут в свободные ячейки общего зачёта.</p>}
        <button type="button" className="primary" disabled={!id||busy} onClick={()=>void apply()}>Связать с дневником</button>
      </>}
      {error&&<p role="alert">{error}</p>}
    </div>
  </BottomSheet>;
}

export function TournamentsScreen({ identity,onSpar,groupSpar,room,onStart,onTarget,cupGrants,write,excluded, tournaments, entries, onBack, onSave, onRemove, onFinish, onOpenSession, passportId }: {
  identity?:import('./tournament-book.ts').Identity;
  onSpar:(request:FreeDuel)=>Promise<boolean>;
  groupSpar?:()=>void; room?:()=>void;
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
  const [pdf,setPdf]=useState<{files:File[];target?:Tournament;inForm?:boolean}>();
  const [browse,setBrowse]=useState<string>();
  const [award,setAward]=useState<{tournament:Tournament;start?:TournamentStart;premiere?:boolean}>();
  const [spar,setSpar]=useState<FreeDuel>();
  const [role,chooseRole]=useState(false);
  const [view,openView]=useState<OrganizerView>();
  const [selected,selectAthlete]=useState<SavedEvent>();
  const [managed,manage]=useState<SavedEvent>();
  const [saved,refresh]=useState(library);
  const [warning,warn]=useState('');
  const [changeError,setChangeError]=useState('');
  const hosted=useMemo(()=>new Map(saved?[...saved.events,...saved.club.clubs].map(e=>[eventKey(e),e]):[]),[saved]);
  const linked=new Map(tournaments.filter(t=>t.host).map(t=>[t.host!.key,t]));
  const total=tournaments.length+[...hosted.keys()].filter(k=>!linked.has(k)).length;
  const [revision,retry]=useState(0);
  function reload() { refresh(library()); retry(v=>v+1); }
  // Reconcile on return, including a saved practice or a restored organizer archive.
  useEffect(()=>{
    if(view)return;
    warn('');
    if(!linked.size)return;
    let active=true;
    async function reconcile() {
      const notes:string[]=[];
      let changed=false;
      for(const [key,item] of linked) {
        if(!active || !hosted.has(key))continue;
        try {
          const message=await publishEnds(currentEvent(key),item,entries);
          if(message)notes.push(tournamentTitle(item)+' · '+message);
          if(!active)return;
          changed=true;
          // Reconcile from the persisted organizer snapshot after publishing personal ends.
          const event=currentEvent(key);
          const updated=withHostResult(item,event);
          if(updated!==item && !await write(diary=>{
            const latest=diary.tournaments?.find(t=>t.id===item.id);
            if(!latest || latest.host?.key!==key || latest.host.athlete!==item.host?.athlete || latest.host.start!==item.host?.start)return diary;
            const result=withHostResult(latest,event);
            return result===latest?diary:saveTournament(diary,result);
          }))throw Error();
        } catch {notes.push(tournamentTitle(item)+' · Не удалось обновить зачёт. Обнови список.');}
      }
      if(active){if(changed)refresh(library());warn(notes.join(' '));}
    }
    void reconcile();
    return ()=>{active=false;};
  },[revision,view]);
  const [filter,setFilter]=useState(0);
  const bookEvent=tournaments.find(t=>t.id===browse&&t.book);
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
  const hasDuels=entries.some(e=>!e.deletedAt&&(e.groupSparId || e.practice.sparrings?.some(s=>!s.active)))||
    tournaments.some(t=>t.starts.some(s=>s.stages?.some(r=>r.kind==='duel')));
  const section=passportId||!hasDuels||!total?0:filter;
  function continueSession(entry:DiaryEntry) {
    if(entry.paused && ongoing) ask({title:'Приостановить текущую тренировку?',
      detail:'Стрелы сохранятся в дневнике.',action:'Продолжить турнир',accept:()=>onOpenSession(entry.id,ongoing.id)});
    else onOpenSession(entry.id);
  }
  const visibleTournaments = passportId
    ? tournaments.filter(item => item.id === passportId)
    : [...tournaments].sort((a, b) => b.from.localeCompare(a.from));
  const cards:{day:string;item?:Tournament;event?:SavedEvent}[]=visibleTournaments.map(item=>({
    day:item.from,item,event:item.host?hosted.get(item.host.key):undefined}));
  if(!passportId)for(const [key,event] of hosted)if(!linked.has(key))cards.push({event,day:eventDate(event)});
  cards.sort((a,b)=>b.day.localeCompare(a.day));
  // Only new starts follow the date and recorded results. An explicit choice always wins.
  const [automatic,setAutomatic]=useState<string[]>([]);
  function statusFor(item:Tournament,start:TournamentStart) {
    if(!automatic.includes(start.id)) return start.status;
    return (item.to||item.from)>=localDate.format(new Date()) && blankResult(start)?'planned':'participated';
  }
  const edit = (value: Tournament, fresh=false) => { setAutomatic(fresh?value.starts.map(s=>s.id):[]); original.current=value; editGeneration.current++; setReadingFile(false); setError(''); setDraft(value); };
  const closeEditor = () => { editGeneration.current++; setReadingFile(false); setDraft(null); };

  const create=(past=false)=>{
    const start=emptyTournamentStart();
    edit({id:crypto.randomUUID(),title:'',from:localDate.format(new Date()),to:null,
      venue:'',protocol:'',note:'',starts:[start]},!past);
  };
  const today=localDate.format(new Date());
  const upcoming = visibleTournaments.flatMap(item=>item.completed?[]:item.starts.flatMap(start=>{
    const active=start.sessionIds.map(id=>byId.get(id)).find(e=>e&&!e.deletedAt&&!e.practice.savedAt);
    const event=item.host?.start===start.id?hosted.get(item.host.key):undefined;
    return active || !(event&&eventFinished(event)) && start.status==='planned'&& (item.to??item.from)>=today?[{item,start,active,key:JSON.stringify([item.id,start.id])}]:[];
  })).sort((a,b)=>Number(!!b.active)-Number(!!a.active)||a.item.from.localeCompare(b.item.from));
  const [focus,setFocus]=useState<string>();
  const next=upcoming.find(u=>u.key===focus)??upcoming[0];
  const draw=useMemo(()=>{
    const book=next?.item.book;
    if(book?.start===next?.start.id && book?.identity)return resolvePerson(bookData(book.docs).people,book.identity)?.draw;
  },[next?.item.book,next?.start.id]);
  const liveQualification=next?.active&&qualification(next.active.practice,next.start.stages?.filter(s=>s.entryId===next.active?.id));
  const count=liveQualification?.n??(next?.active?tournamentPortion(next.active,next.start,'scored')?.practice.rounds.flatMap(roundShots).length??0:0);
  async function addAttachment(file: File) {
    if (!draft || readingFile) return;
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
        bytes: await attachmentContent(file) });
    } catch (cause) {
      setAttachmentError({ id, message: cause instanceof Error ? cause.message : 'Не удалось открыть протокол.' });
    } finally { setExportingFile(false); }
  }
  const featured=!passportId&&section!==2&&next?cards.find(c=>c.item===next.item):undefined;
  function renderCard({item,event}:typeof cards[number]) {
        const controls=event&&<HostedRow key={eventKey(event)} item={event} linked={!!item} open={()=>openView(event)} actions={()=>{setChangeError('');manage(event);}}/>;
        if(!item)return controls;
        return <article key={item.id} className="tournament-card" data-testid="tournament-card"
        data-finish-effect={preferences.animations && celebration?.id === item.id ? celebration.prize ? 'prize' : 'normal' : undefined}
        onAnimationEnd={event => { if (event.target === event.currentTarget && celebration?.id === item.id) setCelebration(null); }}>
        <header className="cup-cover">
          {item.attachments?.filter(a=>a.type.startsWith('image/')).slice(0,1).map(a=><ProtocolImage key={a.id} file={a} alt=""/>)}
          <div><small>{item.from===today?'Сегодня · ':''}{date.format(new Date(item.from+'T12:00:00'))}{item.to&&item.to!==item.from?' — '+date.format(new Date(item.to+'T12:00:00')):''}</small>
          <h2>{tournamentTitle(item)}</h2>
          {item.venue&&<small>{item.venue}</small>}</div>
          <button type="button" className="icon-button" aria-label={`Редактировать ${tournamentTitle(item)}`} onClick={() => edit(structuredClone(item))}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m4 16 12-12 4 4L8 20H4zm9-9 4 4" /></svg>
          </button>
        </header>
        {featured?.item?.id===item.id && next && <section className="cup-upcoming">
          {draw&&<div className="cup-kicker"><b>Смена {draw.shift} · Щит {draw.target}</b></div>}
          {next.active&&<div className="cup-live">
            <p>{next.start.category||'Квалификация'}</p>
            <div className="cup-dial">
              <svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="44"/>{liveQualification&&<circle cx="50" cy="50" r="44" pathLength={liveQualification.volume} strokeDasharray={count+' '+liveQualification.volume}/>}</svg>
              <b>{count}</b><small>{liveQualification?'из '+liveQualification.volume+' стрел':'стрел'}</small>
            </div>
          </div>}
          {upcoming.length>1&&<select aria-label="Ближайшие старты" value={next.key} onChange={e=>setFocus(e.target.value)}>
            {upcoming.map(u=><option key={u.key} value={u.key}>{tournamentTitle(u.item)} · {u.start.category||u.item.from}</option>)}
          </select>}
          <button type="button" className="primary" onClick={()=>next.active?continueSession(next.active):onStart({tournamentId:next.item.id,startId:next.start.id})}>
            {next.active?'Продолжить тренировку':'Начать тренировку'}</button>
        </section>}
        {controls}
        {item.host&&!event&&<small>Доступен только личный старт. Для управления восстанови ZIP турнира.</small>}
        {item.book&&<button type="button" className="cup-results" onClick={()=>setBrowse(item.id)}><Icon name="notes"/>Участники и сетка<Icon name="right"/></button>}
        {item.completed&&<small className="cup-complete">Завершён</small>}
        {item.starts.map((start, index) => {
          const sessions = start.sessionIds.flatMap(id => { const entry = byId.get(id); return entry && !entry.deletedAt ? [entry] : []; });
          const saved=sessions.filter(e=>!!e.practice.savedAt);
          const live=sessions.filter(e=>!e.practice.savedAt);
          const closed=event && item.host?.start===start.id && eventFinished(event);
          const canStart=start.status==='planned' || start.status==='participated' &&
            (item.to??item.from)>=localDate.format(new Date()) && blankResult(start);
          const shots = sessions.flatMap(entry => tournamentPortion(entry, start, 'scored')?.practice.rounds.flatMap(roundShots) ?? []);
          const score = summarize(shots);
          return <section className="tournament-result" key={start.id}>
            <div className="tournament-result-header"><h3>{start.category || (item.host?.start===start.id?'Моё выступление':`Старт ${index + 1}`)}</h3><span>{tournamentStatuses[start.status]}</span></div>
            {start.medal&&<button type="button" className="cup-award-link" onClick={()=>setAward({tournament:item,start})}><TournamentMedal medal={start.medal}/>Награда<Icon name="right"/></button>}
            {start.bow && !item.book && <p>{bowCategoryName(start.bow)}</p>}
            {canStart && !closed && !item.completed && !live.length && (passportId||next?.item.id!==item.id||next.start.id!==start.id) &&
              <button type="button" className="text-action" onClick={()=>onStart({tournamentId:item.id,startId:start.id})}>Начать тренировку</button>}
            {live.filter(entry=>passportId||next?.active?.id!==entry.id).map(entry=><button type="button" className="text-action" key={entry.id} onClick={()=>continueSession(entry)}>
              Продолжить тренировку{live.length>1?' · '+sessionLabel(entry):''}
            </button>)}
            <div className="tournament-score-row">
              {start.result && !(start.stages?.some(s=>s.id==='pdf:qual'&&'Квалификация '+s.result===start.result)) &&
                <div><span>По протоколу</span><strong>{start.result}</strong></div>}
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
            : <figure key={file.id}><ProtocolImage file={file} alt={file.name} /><figcaption>{file.name}</figcaption></figure>)}
          {attachmentError?.id === item.id && <p role="alert">{attachmentError.message}</p>}
        </details>}
        <footer>
          {item.protocol && <a href={item.protocol} target="_blank" rel="noreferrer">Протокол</a>}
          {!item.completed && item.starts.some(start => start.status === 'participated') && <button type="button" className="text-action"
            onClick={() => { setError(''); setFinishing(item); }}>Завершить турнир</button>}
        </footer>
      </article>;
  }
  return <main className="conditions-page cup-page"  data-testid="tournaments-screen">
    <header className="topbar">
      <button type="button" className="icon-button" aria-label="Назад" onClick={onBack}><Icon name="back" /></button>
      <h1>{passportId ? 'Паспорт турнира' : 'Турниры'}</h1>
      {!passportId && next && <button type="button" className="text-action" aria-label="Добавить турнир" onClick={()=>chooseRole(true)}>＋ Добавить</button>}
    </header>
    <div className="conditions-content tournament-list">
      {!passportId && <>
        {featured?renderCard(featured):!next&&<section className="cup-upcoming">
          <button type="button" className="primary" onClick={()=>chooseRole(true)}>Добавить турнир</button>
        </section>}
        <button className="text-action cup-connect" type="button" onClick={()=>openView('join')}><Icon name="group"/>Присоединиться</button>
        <h2 className="cup-past">Спарринг</h2>
        <div className="cup-actions">
          <button type="button" onClick={()=>setSpar({name:'',format:'sets'})}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true"><path d="M3 3l5 1 11 12-3 3L4 8Zm11 17 6-6m-2 4 4 4M14 8l5-5h2v3l-5 5M8 14l-4 4m-2 4 5-5m-4-3 7 7"/></svg>
            Один на один</button>
          {groupSpar && <button type="button" onClick={groupSpar}><Icon name="group"/>Каждый с каждым</button>}
        </div>
        {(!featured||total>1||hasDuels||warning)&&<div className="arena-section-heading"><h2 className="cup-past">{featured?'Другие турниры':'Мои турниры'}</h2>
          <button type="button" aria-label="Обновить список" className="icon-button" onClick={reload}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5M5 10a7 7 0 0 1 12-4l3 6M4 12l3 6a7 7 0 0 0 12-4"/></svg>
          </button>
        </div>}
        {hasDuels&&!!total&&<div className="cup-tabs">{['Все','Турниры','Дуэли'].map((name,i)=>
          <button type="button" key={name} onClick={()=>setFilter(i)} aria-pressed={section===i}>{name}</button>)}</div>}
        <div className="cup-tools">
          <button type="button" onClick={()=>create(true)}>Оформить прошлый старт</button>
          <ImportButton onFiles={files=>setPdf({files})} caption="Импорт PDF"/>
        </div>
      </>}
      {!passportId && <details className="tournament-link-picker cup-legacy">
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
      {!passportId && <RestoreEvent open={openView}/>}
      {!saved&&<p role="alert">Нет доступа к турнирам организатора.</p>}
      {saved&&[...saved.damaged,...saved.club.damaged].map((id,i)=><p key={i} role="alert">Турнир {id} повреждён или имеет неизвестную версию. Исходная запись сохранена.</p>)}
      {changeError&&<p role="alert">{changeError}</p>}
      {warning&&<p role="alert">{warning}</p>}
      {!total && !passportId && <p className="tournament-empty">Турниров пока нет</p>}
      {!visibleTournaments.length && passportId && <p className="tournament-empty">Турнир больше недоступен.</p>}
      {section!==2&&cards.filter(c=>c!==featured).map(renderCard)}
      {!passportId && section!==1 && <CompetitionHistory showMeetings={section===2}
        onSpar={(name,id)=>setSpar({name:name??'',id,format:'sets'})} cupGrants={cupGrants} write={write} tournaments={tournaments} entries={entries} excluded={excluded} category={preferences.rankCategory??null}/>}
    </div>
    {role&&<BottomSheet title="Новый турнир" onClose={()=>chooseRole(false)}>
      <div className="cup-roles">
        <button onClick={()=>{chooseRole(false);create();}}><Icon name="target"/>Участвую<Icon name="right"/></button>
        <button onClick={()=>{chooseRole(false);openView('host');}}><Icon name="trophy"/>Организую<Icon name="right"/></button>
        <button onClick={()=>{chooseRole(false);openView('both');}}><Icon name="group"/>Организую и участвую<Icon name="right"/></button>
      </div>
    </BottomSheet>}
    {view&&<ArenaScreen view={view} initialName={identity?.name} entries={entries} onTarget={onTarget}
      close={()=>{openView(undefined);reload();}}
      personalId={typeof view==='object'?linked.get(eventKey(view))?.host?.athlete:undefined}
      link={async(event,id)=>{
        if(id)return onSave(attachPersonal(event,id));
        selectAthlete(event);return true;
      }}
      onHosted={host=>write(d=>grantHost(d,new Date().toISOString(),host))}/>}
    {selected&&<SelectAthlete event={selected} items={tournaments} close={()=>selectAthlete(undefined)}
      save={async item=>{if(!await onSave(item))return false;openView(undefined);reload();return true;}}/>}
    {managed&&<div className="arena"><EventActions item={managed} linked={linked.has(eventKey(managed))} close={()=>manage(undefined)}
      refresh={async day=>{
        const item=linked.get(eventKey(managed));
        if(item) {
          const updated=day?{...item,from:day,to:item.to&&item.to>=day?item.to:null}:{...item,host:undefined};
          if(!await onSave(updated))setChangeError('Изменение сохранено только в управлении турниром. Проверь личный старт.');
        }
        reload();
      }}/></div>}
    {award&&<TournamentAward {...award} onClose={()=>setAward(undefined)}/>}
    {spar&&<FreeDuelSetup initial={spar} entries={ordered.filter(e=>!e.deletedAt)} active={ongoing?.practice.sparrings?.find(s=>s.active)}
      start={onSpar} room={room} onClose={()=>setSpar(undefined)}/>}
    {bookEvent&&<TournamentBookView key={JSON.stringify(bookEvent.book?.identity)} event={bookEvent} onClose={()=>setBrowse(undefined)} importFiles={files=>setPdf({files,target:bookEvent})}/>}
    {pdf&&<FileReview identity={identity} files={pdf.files} events={tournaments} draft={pdf.target} inForm={pdf.inForm} onClose={()=>setPdf(undefined)} onApply={async value=>{
      if(pdf.inForm){setDraft(value);setAutomatic([]);return true;}
      if(!await onSave(await persistTournamentSources(value)))return false;
      setBrowse(value.id);return true;
    }}/>}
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
          if (await onSave(await persistTournamentSources(value))) closeEditor();
          else setError('Не удалось сохранить турнир. Проверь связанные тренировки и свободное место.');
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : 'Не удалось сохранить оригинал.');
        } finally {setSaving(false);}
      }}>
        <ImportButton onFiles={files=>setPdf({files,target:draft,inForm:true})} caption={draft.book?'Обновить из PDF':'Заполнить из PDF'}/>
        <div className="tournament-fields">
          <label className="tournament-wide">Название<input disabled={!!draft.host&&hosted.has(draft.host.key)} value={draft.title} maxLength={160} onChange={e => setDraft({ ...draft, title: e.target.value })} /></label>
          <label>Начало<input type="date" required disabled={!!draft.host&&hosted.has(draft.host.key)} value={draft.from} onChange={e => setDraft({ ...draft, from: e.target.value })} /></label>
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
            onRemove={draft.starts.length > 1 && draft.host?.start!==start.id ? () => setDraft({ ...draft, starts: draft.starts.filter(item => item.id !== start.id) }) : undefined} />;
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
          <label>Прикрепить протокол<input type="file" accept="application/pdf,image/jpeg,image/png" disabled={readingFile}
            onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void addAttachment(file); }} /></label>
        </details>
        <div className="tournament-submit">
          {error && <p role="alert">{error}</p>}
          <button type="submit" className="primary" disabled={readingFile || saving}>Сохранить турнир</button>
        </div>
        {tournaments.some(item => item.id === draft.id) && <button type="button" className="text-action tournament-danger"
          disabled={readingFile || saving} onClick={() => { setError(''); setRemoving(draft); }}>{draft.host?'Удалить личный старт':'Удалить турнир'}</button>}
      </form>
    </BottomSheet>}
    {finishing && <BottomSheet title="Завершить турнир?" onClose={() => setFinishing(null)}>
      <p>Завершённый турнир можно редактировать из паспорта.</p>
      {error && <p role="alert">{error}</p>}
      <button type="button" className="primary" onClick={async () => {
        if (!await onFinish(finishing.id)) { setError('Не удалось завершить турнир.'); return; }
        if(finishing.starts.some(s=>s.status==='participated'&&s.medal))setAward({tournament:finishing,premiere:true});
        else if (preferences.animations && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
          setCelebration({ id: finishing.id, prize: finishing.starts.some(start => start.status === 'participated' && start.place !== null && start.place <= 3) });
        }
        setFinishing(null);
      }}>Завершить</button>
    </BottomSheet>}
    {removing && <BottomSheet title={removing.host?'Удалить личный старт?':'Удалить турнир?'} onClose={() => setRemoving(null)}>
      <p>{removing.host?'Данные организатора останутся. Личная запись турнира будет удалена.':'Паспорт и отметки турнира будут удалены.'} Связанные тренировки останутся в дневнике.</p>
      {error && <p role="alert">{error}</p>}
      <button type="button" className="primary" onClick={async () => {
        if (await onRemove(removing.id)) {
          setRemoving(null);
          closeEditor();
          if (passportId) onBack();
        } else setError('Не удалось удалить турнир.');
      }}>{removing.host?'Удалить личный старт':'Удалить турнир'}</button>
    </BottomSheet>}
  </main>;
}
