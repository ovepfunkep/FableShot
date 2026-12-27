import { reviewFlow } from './review-flow.ts';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PhotoHeart } from '../Gallery.tsx';
import { captureSeriesPhoto, galleryEnabled } from '../gallery.ts';
import type { SeriesPhoto } from '../gallery.ts';
import { PhysicalArrowPicker } from '../PhysicalArrowPicker.tsx';
import { scoreColor } from '../score-appearance.ts';
import { TargetBoard } from '../TargetBoard.tsx';
import { Icon, TrainingShotStrip } from '../TrainingChrome.tsx';
import { useTrainingPreferences } from '../TrainingPreferences.tsx';
import { getTargetProfile, isOnFace, isOnTargetInput, spotPoint, summarize } from '../target.ts';
import type { Point } from '../target.ts';
import type { VisionCommit, VisionSnapshot } from './commit.ts';
import type { Cam05ScoreRange, VisionResult } from './contracts.ts';
import { CalibratedFrame } from './ReviewFrame.tsx';
import { createDraft, draftMarks, editDraft, localPoint, mergeScan, needsReview, paperScoreRange, rejectedPredictions, reviewShot, sameFrame } from './review.ts';
import type { DraftMark, FrameReference, RejectedPrediction, ReviewAction, ReviewDraft } from './review.ts';
import type { VisionAccess } from './useVisionAccess.ts';
import { NATIVE_REVIEW_SESSIONS, useVisionScan } from './useVisionScan.ts';
import './vision.css';

export type VisionDeferredPayload = { result: VisionResult; marks: DraftMark[]; rejected: RejectedPrediction[]; roundMarkIds?: string[]; skippedNumberIds?: string[] };

type Props = {
  access: VisionAccess;
  snapshot: VisionSnapshot;
  onClose: () => void;
  onSave: (marks: readonly DraftMark[], active: () => boolean, rejected: readonly RejectedPrediction[], photo?: SeriesPhoto, photoFailed?: boolean, currentRoundIds?: ReadonlySet<string>) => Promise<VisionCommit>;
  initialDraft?: VisionDeferredPayload;
  onDefer?: (payload: VisionDeferredPayload) => Promise<boolean>;
  onDiscard?: (marks: readonly DraftMark[], rejected: readonly RejectedPrediction[]) => void;
};

const commitError: Record<Exclude<VisionCommit, 'saved'>, string> = {
  conflict: 'Серия изменилась. Вернись к тренировке и проверь дневник.',
  invalid: 'Проверь количество попаданий и номера стрел.',
  failed: 'Дневник не подтвердил запись. Черновик открыт.',
};

function reviewQuestion(mark: DraftMark) {
  if (mark.state === 'confirmed' || !mark.scoreRange) return undefined;
  if (mark.checkX) return '10/X';
  return mark.additional || mark.scoreRange[0] === mark.scoreRange[1] ? '?' : mark.scoreRange.join('–');
}

function scoreSorted(marks: readonly DraftMark[], spec: VisionSnapshot['spec']) {
  const score = (mark: DraftMark) => reviewShot({ ...mark, state: 'confirmed' }, spec)?.points ?? mark.scoreRange?.[1] ?? -1;
  return marks.map(mark => ({ mark, score: score(mark) })).sort((a, b) => b.score - a.score).map(row => row.mark);
}

function arrowCount(count: number) {
  return `${count} ${count === 1 ? 'стрелу' : count >= 2 && count <= 4 ? 'стрелы' : 'стрел'}`;
}

function scoreRangeLabel([min, max]: Cam05ScoreRange) {
  return min === max ? String(min) : `${min}–${max}`;
}

const CAPTURE_GUIDE_KEY = 'app.fableshot.vision-guide.v1';
let captureGuideSeen = false;

function hasSeenCaptureGuide() {
  if (captureGuideSeen) return true;
  try { return localStorage.getItem(CAPTURE_GUIDE_KEY) === '1'; }
  catch { return false; }
}

function rememberCaptureGuide() {
  captureGuideSeen = true;
  try { localStorage.setItem(CAPTURE_GUIDE_KEY, '1'); }
  catch { /* Still continue to camera when storage is unavailable. */ }
}

function CaptureExample({ variant = 0 }: { variant?: number }) {
  const tips = [
    [[145,170],[180,224],[209,193],[237,227],[167,244],[255,182]],
    [[169,174],[179,181],[188,189],[204,208],[154,211],[220,173]],
    [[155,166],[179,211],[206,190],[210,240]],
    [[67,79],[173,171],[185,179],[124,221],[226,309]],
  ][variant];
  const ends = [
    [[95,0],[0,203],[360,95],[360,306],[0,275],[315,0]],
    [[40,0],[0,52],[360,55],[360,310],[0,300],[310,0]],
    [[0,135],[0,226],[360,35],[0,345]],
    [[360,0],[360,140],[360,210],[360,345],[290,372]],
  ][variant];
  const id = 'vg' + variant;
  const transform = ['','translate(5 8) rotate(-13 180 186) scale(.93 1)','rotate(17 180 186) translate(12 -3) scale(.92 1)','translate(32 40) scale(.82)'][variant];
  return <svg className="vision-guide-example" viewBox="0 0 360 372" role="img"
    aria-label={['Чёткие места входа стрел','Плотная группа','Боковой ракурс','Мишень целиком'][variant]}>
    <defs>
      <linearGradient id={id+'-board'} x2="1" y2="1"><stop stopColor="#41453e"/><stop offset="1" stopColor="#292d29"/></linearGradient>
      <linearGradient id={id+'-paper'} x2=".8" y2="1"><stop stopColor="#fffdf3"/><stop offset="1" stopColor="#d7d4c8"/></linearGradient>
      <linearGradient id={id+'-shaft'}><stop stopColor="#373b38"/><stop offset=".48" stopColor="#6d756e"/><stop offset="1" stopColor="#202421"/></linearGradient>
      <clipPath id={id+'-clip'}><rect width="360" height="372" rx="14"/></clipPath>
    </defs>
    <g clipPath={`url(#${id}-clip)`}>
      <rect width="360" height="372" fill={`url(#${id}-board)`}/>
      {Array.from({ length: 10 }, (_, i) => <path key={i} d={'M0 '+i*43+'l360 12'} stroke="#585b54" opacity=".3" strokeWidth="2"/>)}
      <g transform={transform}>
      <rect x="17" y="13" width="326" height="346" rx="3" fill={`url(#${id}-paper)`} stroke="#b5b5aa"/>
      <g transform="translate(180 186) scale(1 .975)">
        {Array.from({length:10},(_,i)=><circle key={i} r={151-i*15.1}
          fill={['#f5f2e7','#f5f2e7','#222625','#222625','#53a5cf','#53a5cf','#da5251','#da5251','#edd251','#edd251'][i]}
          stroke={i===2||i===3?'#777a74':'#333831'} strokeWidth=".65"/>)}
        <circle r="7.55" fill="none" stroke="#675f2f" strokeWidth=".6"/>
        {Array.from({length:10},(_,i)=><text key={i} x={143-i*15.1} y="3" textAnchor="middle"
          fill={i===2||i===3?'#e7e8e0':'#30332e'} fontSize="7.2" fontWeight="650">{i===9?'10':i+1}</text>)}
      </g>
      {[[117,107],[233,129],[147,140],[109,247],[204,255],[275,212],[220,282],[95,193],[161,115]].map(([x,y],i)=>
        <ellipse key={i} cx={x} cy={y} rx="2.7" ry="3.3" fill="#34332e" stroke="#d7d3bd" strokeWidth=".9"/>)}
      {tips.map(([x,y],i)=><g key={i}>
        <path d={'M'+ends[i][0]+' '+ends[i][1]+'L'+(x+2)+' '+(y+3)} stroke="#181c17" strokeWidth="8" opacity=".22" strokeLinecap="round"/>
        <ellipse cx={x} cy={y} rx="4.3" ry="3.2" fill="#292b22" stroke="#e0dac5" strokeWidth=".7"/>
        <path d={'M'+ends[i][0]+' '+ends[i][1]+'L'+x+' '+y} stroke={`url(#${id}-shaft)`} strokeWidth="5.8" strokeLinecap="round"/>
      </g>)}
      </g>
      <g fill="none" stroke="#ffffff" strokeWidth="2.4" strokeLinecap="round" opacity=".9">
        <path d="M11 45V11H45 M315 11H349V45 M349 327V361H315 M45 361H11V327"/>
      </g>
    </g>
  </svg>;
}

function CaptureGuide({ onClose, onContinue }: { onClose: () => void; onContinue: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const panel = dialog.current!;
    panel.showModal();
    return () => panel.close();
  }, []);
  return <dialog ref={dialog} className="vision-dialog vision-guide" data-testid="vision-capture-guide"
    aria-labelledby="vision-guide-title" onCancel={event => { event.preventDefault(); onClose(); }}>
    <header className="topbar vision-header">
      <button type="button" className="icon-button" aria-label="Вернуться к тренировке" onClick={onClose}><Icon name="back"/></button>
      <div className="vision-heading"><h1 id="vision-guide-title">Как снять мишень</h1></div>
    </header>
    <div className="vision-guide-body">
      <p>Ракурс не так важен. Главное — чтобы было чётко видно каждое попадание.</p>
      <div className="vision-guide-grid">{[0,1,2,3].map(variant => <CaptureExample key={variant} variant={variant}/>)}</div>
    </div>
    <footer className="vision-guide-footer"><button type="button" className="primary" data-testid="vision-guide-continue" onClick={onContinue}>Открыть камеру</button></footer>
  </dialog>;
}

export function HitReview(props: Props) {
  const [guide, setGuide] = useState(() => !props.initialDraft && props.access.capabilities.source === 'camera' && !hasSeenCaptureGuide());
  return guide ? <CaptureGuide onClose={props.onClose} onContinue={() => { rememberCaptureGuide(); setGuide(false); }}/>
    : <HitReviewContent {...props}/>;
}

function HitReviewContent({ access, snapshot, onClose, onSave, onDiscard, initialDraft, onDefer }: Props) {
  const { preferences } = useTrainingPreferences();
  const [draft, setDraft] = useState<ReviewDraft | null>(() => {
    if (!initialDraft) return null;
    const base = createDraft(initialDraft.result, snapshot.spec);
    return { ...base, proposals: new Map(initialDraft.marks.map(mark => [mark.id, mark])),
      order: initialDraft.marks.map(mark => mark.id), nextId: 1 + Math.max(0, ...initialDraft.marks.map(mark => Number(mark.id.split(':').at(-1)) || 0)) };
  });
  const [view, setView] = useState<'target' | 'photo'>(() => initialDraft?.result.frames.length ? 'photo' : 'target');
  const [mode, setMode] = useState<'overview' | 'single' | 'add'>('overview');
  const [correcting, setCorrecting] = useState(false);
  const [alternate, setAlternate] = useState<FrameReference | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const [menu, setMenu] = useState(false);
  const [numberOpen, setNumberOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [liked, setLiked] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const mounted = useRef(false);
  const locked = useRef(false);
  const pendingResult = useRef<VisionResult | undefined>(initialDraft?.result);
  const [roundSelection, setRoundSelection] = useState<ReadonlySet<string>>(() => new Set(initialDraft?.roundMarkIds));
  const autoAttempt = useRef<string | null>(null);
  const [acceptedCount, setAcceptedCount] = useState<string>();
  const olderRejections = useRef(initialDraft?.rejected ?? []);
  const [unidentified, setUnidentified] = useState<ReadonlySet<string>>(() => new Set(initialDraft?.skippedNumberIds));
  const { spec, numberedCount, capacity } = snapshot;
  const replay = access.capabilities.source === 'replay';
  const scan = useVisionScan(access, snapshot, (result, id) => {
    // Keep the reviewed photo intact if a retake is cancelled. Only a completed
    // Score06 capture replaces it, with no marks or evidence from the old frame.
    pendingResult.current = result;
    setRoundSelection(new Set());
    const newPaper = !!result.observations[0]?.score06;
    const next = draft && !newPaper ? mergeScan(draft, result, id, spec, replay ? Infinity : NATIVE_REVIEW_SESSIONS - 1) : createDraft(result, spec);
    if (newPaper) { setLiked(false); setUnidentified(new Set()); setAcceptedCount(undefined); olderRejections.current = []; }
    const first = (newPaper ? scoreSorted(draftMarks(next), spec) : draftMarks(next)).find(mark => mark.state !== 'confirmed');
    const frame = first?.frame && next.frames.find(item => sameFrame(item, first.frame!));
    setDraft(first ? editDraft(next, { type: 'select', id: first.id }, spec) : next);
    setMode(first ? 'single' : 'overview');
    setCorrecting(false);
    setView(frame || (!first && !replay && result.frames.length) ? 'photo' : 'target');
    setAlternate(null);
    setZoomed(!!frame && !!first?.point);
    setMenu(false);
    setError('');
  }, !!initialDraft);
  useEffect(() => { if (scan.closed && !draft) onClose(); }, [scan.closed, draft, onClose]);
  const preview = useMemo(() => access.preview?.({
    schemaVersion: 1, sessionId: 'replay-preview', spec, expectedCount: scan.expected, capacity, numberedCount,
  }), [access, spec, scan.expected, capacity, numberedCount]);
  useLayoutEffect(() => {
    mounted.current = true;
    const panel = dialog.current!;
    panel.showModal();
    return () => { mounted.current = false; panel.close(); };
  }, []);

  const marks = draft ? draft.frames.some(frame => frame.observation.score06) ? scoreSorted(draftMarks(draft), spec) : draftMarks(draft) : [];
  const index = marks.findIndex(mark => mark.id === draft?.selected);
  const selected = marks[index];
  // Display the proposal, without confirming it in the draft.
  const shots = marks.map(mark => reviewShot({ ...mark, state: 'confirmed' }, spec));
  const requiresReview = marks.map(mark => needsReview(mark, spec));
  const checked = marks.filter(mark => mark.state === 'confirmed').length;
  const conflicts = requiresReview.filter(Boolean).length;
  const currentFrames = draft?.frames.filter(frame => frame.sessionId === draft.sessionId) ?? [];
  const findFrame = (reference: FrameReference | null | undefined) =>
    reference && draft?.frames.find(frame => sameFrame(frame, reference));
  const best = findFrame(selected?.frame);
  const photo = findFrame(alternate) || (mode === 'single' && best) || currentFrames.find(frame => frame.observation.calibration.quality === 'usable') || currentFrames[0];
  const calibrated = !!photo && photo.observation.calibration.quality === 'usable';
  const observation = currentFrames[0]?.observation;
  const cam05 = observation?.cam05;
  const paper = observation?.score06;
  const counted = shots.flatMap((shot, i) => shot && (!paper || marks[i].state === 'confirmed') ? [shot] : []);
  const total = summarize(counted);
  const engineLabel = paper ? 'Score06 · бета' : cam05 ? 'CAM-05' : 'Vision · прежний алгоритм';
  const failureReason = cam05?.reason;
  const choices = selected?.scoreRange && (selected.checkX || selected.scoreRange[0] !== selected.scoreRange[1])
    ? [...new Set(selected.scoreRange.map(value => value === 0 ? 'Мимо' : String(value))), ...(selected.checkX ? ['X'] : [])] : [];
  const registrationHint = !observation || observation.calibration.quality === 'usable' ? null :
    paper && getTargetProfile(spec.profileId)?.vertical ? 'Умести в кадре все три круга светофора по вертикали или отметь вручную.' :
    failureReason === 'multiple_supported_targets' ? 'В кадре несколько подходящих мишеней. Наведи камеру на одну.' :
    failureReason === 'severe_projective_geometry' ? 'Слишком сильный наклон. Сними мишень прямо.' :
    failureReason === 'insufficient_color_boundaries' || failureReason === 'insufficient_arc_coverage' || failureReason === 'inconsistent_arc_fit'
      ? 'Не удалось уверенно определить кольца. Умести мишень целиком и пересними.' :
      'Не удалось определить геометрию мишени. Пересними кадр или отметь вручную.';
  const candidateRef = selected?.prediction?.track.observations.find(ref => ref.frameId === best?.frameId);
  const evidence = best?.observation.candidates.find(candidate => candidate.id === candidateRef?.candidateId)?.cam05;
  const bounds = selected?.scoreRange ?? (best?.observation.score06 && selected?.point ? paperScoreRange(selected.point, spec) : evidence?.scoreRange);
  const range = bounds && !preferences.hideScores && selected.state !== 'confirmed' ? scoreRangeLabel(bounds) : null;
  const evidenceLabel = selected?.state === 'confirmed' ? null : paper && bounds && bounds[0] !== bounds[1]
    ? range ? `Проверь габарит · ${range} очков` : 'Проверь габарит'
    : evidence?.state === 'crossing'
    ? range ? `Место перекрытия · возможные очки ${range}` : 'Контакт скрыт перекрытием'
    : evidence?.state === 'bundle' ? 'Перекрывающиеся древки'
    : evidence?.state === 'uncertain' ? 'Место входа неясно'
    : range ? `Возможные очки · ${range}` : null;
  const short = marks.length < scan.expected;
  const extra = marks.length > scan.expected;
  const verifyExtra = !paper && extra && checked < marks.length;
  const splitCount = snapshot.roundSplitSlotCount;
  const split = !!splitCount && marks.length > splitCount && marks.length - splitCount <= (snapshot.nextRoundCapacity ?? 0);
  const selectedRoundIds = new Set(marks.filter(mark => roundSelection.has(mark.id)).map(mark => mark.id));
  const splitReady = split && selectedRoundIds.size === splitCount;
  function toggleRound(id: string) {
    if (locked.current || !splitCount || !marks.some(mark => mark.id === id)) return;
    setRoundSelection(previous => {
      const next = new Set([...previous].filter(key => marks.some(mark => mark.id === key)));
      if (next.has(id)) next.delete(id);
      else if (next.size < splitCount) next.add(id);
      return next;
    });
  }
  const canAdd = marks.length < capacity;
  const rejected = () => [...olderRejections.current, ...(draft ? rejectedPredictions(draft) : [])];
  const countKey = JSON.stringify([draft?.sessionId, [...marks].map(mark => mark.id).sort()]);
  const countAgreed = !short && !extra || countKey === acceptedCount;
  const flow = reviewFlow(marks, {
    paper: !!paper, numberedCount, split, splitReady, countAgreed, unidentified, current: selectedRoundIds,
  });
  const numberTarget = flow.step === 'number' ? flow.mark : undefined;
  const canSave = (!split || splitReady) && !numberTarget && !cam05?.test && !saving && marks.length > 0 && (marks.length <= capacity || splitReady) && checked === marks.length && !conflicts;
  const group = selected && splitReady ? new Set(marks.filter(mark => roundSelection.has(mark.id) === roundSelection.has(selected.id)).map(mark => mark.id)) : undefined;
  const usedNumbers = new Set(marks.flatMap(mark => mark !== selected && (!group || group.has(mark.id)) && mark.number !== undefined ? [mark.number] : []));
  const single = mode === 'single' && !!selected;
  const editing = saving ? 'view' : mode === 'add' ? 'add' : single && correcting ? 'move' : 'view';

  function overview() {
    setMode('overview'); setCorrecting(false); setView(paper && currentFrames.length ? 'photo' : 'target'); setZoomed(false); setAlternate(null); setMenu(false);
  }
  function change(action: ReviewAction) {
    if (locked.current) return;
    setDraft(current => current && editDraft(current, action, spec));
    setError('');
    setMenu(false);
  }
  function select(index: number) {
    const mark = marks[index];
    if (!mark || locked.current) return;
    change({ type: 'select', id: mark.id });
    setMode('single'); setCorrecting(false);
    const frame = findFrame(mark.frame);
    setView(frame ? 'photo' : 'target');
    setZoomed(!!frame && !!mark.point);
    setAlternate(null);
  }
  function advance(action: ReviewAction) {
    if (!draft || locked.current) return;
    const next = editDraft(draft, action, spec);
    if (next === draft) return;
    setDraft(next); setCorrecting(false); setError(''); setMenu(false); setAlternate(null);
    const remaining = (paper ? scoreSorted(draftMarks(next), spec) : draftMarks(next)).filter(mark => mark.state !== 'confirmed');
    if (!remaining.length) { overview(); return; }
    const nextMark = remaining.find(mark => mark.id === next.selected) ?? remaining[0];
    setDraft(editDraft(next, { type: 'select', id: nextMark.id }, spec));
    const frame = findFrame(nextMark.frame);
    setView(frame ? 'photo' : 'target'); setZoomed(!!frame && !!nextMark.point);
    setMode('single');
  }
  function pointAt(point: Point, fromPhoto: boolean) {
    if (!isOnTargetInput(localPoint(point, spec), spec)) { setError('Выбери точку на мишени или отметь промах.'); return; }
    const frame = photo && calibrated ? { sessionId: photo.sessionId, frameId: photo.frameId } : undefined;
    if (mode === 'add' && canAdd) { change({ type: 'add', point, frame: fromPhoto ? frame ?? null : null }); overview(); return; }
    if (single) {
      if (!correcting || fromPhoto) return;
      if (paper) advance({ type: 'move', id: selected.id, point, origin: 'target' });
      else change({ type: 'move', id: selected.id, point, origin: 'target' });
      setCorrecting(false);
      return;
    }
    const nearest = marks.map((mark, i) => ({ i, distance: mark.point ? Math.hypot(mark.point.x-point.x,mark.point.y-point.y) : Infinity }))
      .sort((a,b) => a.distance-b.distance)[0];
    if (nearest && nearest.distance < .11) select(nearest.i);
  }
  function addMode() {
    const source = [photo, ...currentFrames].find(frame => frame?.observation.calibration.quality === 'usable');
    setView(source ? 'photo' : 'target');
    setAlternate(source ? { sessionId: source.sessionId, frameId: source.frameId } : null);
    setZoomed(false); setMode('add'); setMenu(false); setError('');
  }
  function close() {
    if (locked.current) return;
    if (draft && !cam05?.test) onDiscard?.(marks.filter(mark => mark.state === 'confirmed'), rejected());
    onClose();
  }
  async function save(allowShort = false) {
    if (locked.current || !canSave || verifyExtra || (short && !allowShort && !paper)) return;
    locked.current = true; setSaving(true); setMenu(false); setError('');
    try {
      let savedPhoto: SeriesPhoto | undefined, photoFailed = false;
      const frame = currentFrames.find(item => item.observation.calibration.quality === 'usable') ?? currentFrames[0];
      if (!replay && access.capabilities.source === 'camera' && !cam05?.test && galleryEnabled(preferences) && frame) {
        try { savedPhoto = await captureSeriesPhoto(frame.url, snapshot.seriesId, liked, frame.observation.image); }
        catch { photoFailed = true; }
      }
      if (!mounted.current) return;
      const result = await onSave(draft ? draftMarks(draft) : marks, () => mounted.current && locked.current, rejected(), savedPhoto, photoFailed, splitReady ? selectedRoundIds : undefined);
      if (!mounted.current) return;
      if (result === 'saved') onClose(); else setError(commitError[result]);
    } catch { if (mounted.current) setError(commitError.failed); }
    finally { locked.current = false; if (mounted.current) setSaving(false); }
  }
  async function defer() {
    if (!onDefer || !pendingResult.current || locked.current) return;
    locked.current = true; setSaving(true); setError('');
    try {
      if (await onDefer({ result: pendingResult.current, marks: draft ? draftMarks(draft) : marks, rejected: rejected(), roundMarkIds: [...selectedRoundIds], skippedNumberIds: [...unidentified] })) onClose();
      else if (mounted.current) setError('Не удалось отложить проверку. Результат остался открыт.');
    } catch { if (mounted.current) setError('Не удалось отложить проверку. Результат остался открыт.'); }
    finally { locked.current = false; if (mounted.current) setSaving(false); }
  }
  function rescan() {
    if (!paper) setLiked(false);
    overview();
    scan.begin(scan.expected, draft?.sessionId);
  }
  const showReview = draft && (scan.phase === 'review' || scan.phase === 'failed');
  useEffect(() => {
    if (!showReview || saving || correcting || menu || numberOpen || mode === 'add') return;
    if (numberTarget) {
      if (mode !== 'single' || selected?.id !== numberTarget.id) select(marks.indexOf(numberTarget));
      return;
    }
    if (flow.step !== 'ready') return;
    if (!draft || scan.phase !== 'review' || replay || access.capabilities.source !== 'camera' ||
        !canSave ||
        paper?.status !== 'ok' || paper.pending.length > 0 || observation?.calibration.quality !== 'usable' || autoAttempt.current === draft.sessionId) return;
    autoAttempt.current = draft.sessionId;
    void save();
  });
  const focused = !!paper && single && selected.state !== 'confirmed';
  const numbering = single && selected.id === numberTarget?.id;
  const visibleMarks = focused || numbering ? [selected] : marks;
  const progress = scan.progress.progress;
  const stable = progress?.stable ?? 0;
  const previewObservation = preview?.observations[(progress?.sequence ?? 0) >= 3 ? 1 : 0];
  const previewUrl = preview?.frames.find(frame => frame.frameId === previewObservation?.frameId)?.url;
  const previewFrame = previewObservation && previewUrl ? { sessionId: previewObservation.sessionId, frameId: previewObservation.frameId, observation: previewObservation, url: previewUrl } : null;
  const previewMarks: DraftMark[] = preview && previewFrame ? preview.tracks.slice(0, stable).filter(track => track.observations.some(ref => ref.frameId === previewFrame.frameId)).map(track => ({
    ...track, frame: { sessionId: previewFrame.sessionId, frameId: previewFrame.frameId }, miss: false,
  })) : [];
  return <dialog ref={dialog} className="vision-dialog" data-testid="vision-dialog" data-phase={showReview ? 'review' : 'scan'}
    aria-labelledby="vision-title" onCancel={event => {
      if (event.currentTarget !== event.target) return;
      event.preventDefault();
      if (menu) setMenu(false); else if (numberTarget) close(); else if (showReview && mode !== 'overview') overview(); else close();
    }}>
    <header className="topbar vision-header">
      <button type="button" className="icon-button" disabled={saving} onClick={showReview && !numberTarget && mode !== 'overview' ? overview : close}
        aria-label={showReview && !numberTarget && mode !== 'overview' ? 'К обзору серии' : 'Вернуться к тренировке'}><Icon name={showReview ? 'back' : 'close'} /></button>
      <div className="vision-heading">
        <h1 id="vision-title">{showReview ? single ? `Стрела ${index+1} из ${marks.length}` : mode === 'add' ? 'Добавить попадание' : 'Проверка попаданий' : 'Сканирование'}</h1>
        {showReview && marks.length > 0 && <small>{checked} из {marks.length} проверено</small>}
        {(showReview ? cam05?.test : scan.frozen?.test) && <small>Тест CAM-05 · синтетический результат</small>}
        {!showReview && replay && <small>Синтетический пример</small>}
        {showReview && mode === 'overview' && !replay && observation && <small>{engineLabel} · {Math.round(observation.timingsMs.total ?? Object.values(observation.timingsMs).reduce((a,b) => a+b, 0))} мс</small>}
      </div>
      {showReview && !preferences.hideScores && counted.length > 0 && <output className="vision-score" data-testid="vision-score" aria-label="Очки черновика">{total.points}/{total.maximum}</output>}
      {showReview && mode === 'overview' && !replay && !cam05?.test && currentFrames.length > 0 && galleryEnabled(preferences) &&
        <PhotoHeart liked={liked} disabled={saving} onClick={() => setLiked(value => !value)} />}
      {showReview && !paper && <button type="button" className="icon-button" aria-label="Действия серии" aria-expanded={menu} disabled={saving} onClick={() => setMenu(!menu)}><Icon name="more" /></button>}
    </header>
    {!showReview ? !replay ? <div className="vision-scan vision-native-wait">
      <p role={scan.error ? 'alert' : 'status'}>{scan.error || (scan.phase === 'finishing'
        ? scan.frozen?.score06 ? 'Проверяем мишень…' : scan.frozen ? 'Распознаём стрелы…' : 'Готовим кадр…' : 'Открываем камеру…')}</p>
      {scan.phase === 'finishing' && scan.frozen && <button type="button" className="vision-quiet" onClick={close}>Отмена</button>}
      {scan.phase === 'failed' && <>
        {scan.frozen && <button type="button" className="primary" onClick={rescan}>Переснять</button>}
        <button type="button" className={scan.frozen ? 'vision-quiet' : 'primary'} onClick={close}>Вернуться к тренировке</button>
      </>}
    </div> : <div className="vision-scan">
      <div className="vision-camera-stage" data-testid="vision-camera-preview">
        {previewFrame ? <CalibratedFrame frame={previewFrame} marks={previewMarks} selected={undefined} editing="view" zoomed={false} onPoint={() => {}} />
          : <div className="vision-camera-placeholder"><Icon name="camera" /><span>Камера мишени</span></div>}
        <div className="vision-camera-corners" data-registered={progress?.registrationFresh || undefined}><i/><i/><i/><i/></div>
        <label className="vision-count-pill">{spec.diameterMm / 10} см · <select aria-label="Ожидается стрел" value={scan.expected} disabled={scan.phase === 'finishing'}
          onChange={event => scan.begin(Number(event.currentTarget.value), draft?.sessionId)}>
          {Array.from({ length: capacity }, (_, i) => <option key={i+1} value={i+1}>{i+1} стрел</option>)}
        </select></label>
      </div>
      <div className="vision-scan-bottom">
        <strong className="vision-found" role="status">{stable} <span>из {scan.expected}</span></strong>
        <p>{scan.error || (scan.progress.ready ? 'Все попадания найдены' : scan.phase === 'finishing' ? 'Готовим кадры…'
          : !progress?.registrationFresh ? 'Умести мишень в рамку' : progress.conflicts ? 'Смести телефон в сторону'
          : stable >= scan.expected ? 'Проверь найденные попадания' : 'Немного измени ракурс')}</p>
        <div className="vision-progress-steps" aria-hidden="true">{Array.from({length:scan.expected},(_,i)=><span key={i} data-found={i<stable || undefined}/>)}</div>
        <button type="button" className="primary" disabled={scan.phase === 'finishing'} onClick={() => scan.phase === 'failed' ? scan.begin(scan.expected, draft?.sessionId) : void scan.finish()}>
          {scan.phase === 'failed' ? 'Повторить' : 'Проверить найденные'}
        </button>
      </div>
    </div> : <>
      <TrainingShotStrip shots={shots} previousVolume={marks.length <= 3 ? 3 : 6} selected={single ? index : null} entering={null}
        onPick={i => {
          select(i);
          if (numberTarget && marks[i] && marks[i] !== numberTarget && !marks[i].miss) setNumberOpen(true);
        }} review={marks.map((mark, position) => ({
          id: mark.id, question: reviewQuestion(mark), status: mark.state === 'confirmed' ? 'проверена' : requiresReview[position] ? 'спорная' : 'предложена',
          symbol: mark.state === 'confirmed' ? paper ? '' : '✓' : requiresReview[position] ? '!' : '○', number: mark.number,
        }))} />
      <div className="vision-views">
        <div className="vision-segment" role="group" aria-label="Вид попаданий">
          <button type="button" aria-pressed={view === 'target'} disabled={saving} onClick={() => setView('target')}>Мишень</button>
          <button type="button" aria-pressed={view === 'photo'} disabled={!photo || saving || correcting} onClick={() => setView('photo')}>Кадр</button>
        </div>
        {!paper && view === 'photo' && photo && <button type="button" className="vision-zoom" aria-pressed={zoomed} disabled={saving} onClick={() => setZoomed(!zoomed)}>{zoomed ? 'Весь кадр' : 'Крупнее'}</button>}
        {view === 'photo' && currentFrames.length > 1 && <select className="vision-frame-select" aria-label="Ракурс" disabled={saving} value={photo?.frameId ?? ''} onChange={event => {
          const frame = currentFrames.find(f => f.frameId === event.currentTarget.value); if (frame) setAlternate(frame);
        }}>{currentFrames.map((frame,i)=><option key={frame.frameId} value={frame.frameId}>Кадр {i+1}</option>)}
          {best && best.sessionId !== draft.sessionId && !currentFrames.some(f=>f.frameId===best.frameId) && <option value={best.frameId}>Исходный кадр</option>}
        </select>}
      </div>
      <div className="vision-workspace">
        {view === 'photo' && photo ? <CalibratedFrame key={JSON.stringify([photo.sessionId, photo.frameId, selected?.id, zoomed])}
          frame={photo} currentRound={split && !single ? selectedRoundIds : undefined} marks={visibleMarks} hideScores={preferences.hideScores} onlySelected={focused || numbering}
          scoreFor={mark => reviewQuestion(mark) ?? reviewShot({ ...mark, state: 'confirmed' }, spec)?.code ?? null} selected={single ? selected : undefined} editing={editing} zoomed={zoomed} onPoint={point => pointAt(point, true)}
          onSelect={correcting ? undefined : split && !single ? toggleRound : id => select(marks.findIndex(mark=>mark.id===id))} />
          : <TargetBoard shots={focused || numbering ? shots.map((shot, i) => i === index ? shot : null) : shots} spec={spec} realArrowDiameter={preferences.realArrowDiameter ? spec.shaftDiameterMm : 0}
            selectedIndex={single ? index : null} inputEnabled={!saving && (!single || correcting)} showZoom={false}
            onShot={shot => { const point = shot.point ?? shot.missPoint; if (point) pointAt(spotPoint(point, shot.spot), false); }} />}
      </div>
      <footer className="vision-actions" data-boundary={focused && !correcting && choices.length > 1 && !preferences.hideScores && !selected.additional || undefined}>
        {paper && split && mode === 'overview' && <fieldset className="vision-round-assignment">
          <legend>Распредели попадания по раундам</legend>
          <p>Текущий раунд · {selectedRoundIds.size} из {splitCount}. В следующий · {marks.length - selectedRoundIds.size}.</p>
          {marks.map((mark, i) => <label key={mark.id}>
            <input type="checkbox" checked={roundSelection.has(mark.id)} disabled={saving || (!roundSelection.has(mark.id) && selectedRoundIds.size === splitCount)}
              onChange={() => toggleRound(mark.id)}/>{preferences.hideScores ? `Стрела ${i + 1}` : `${i + 1} · ${shots[i]?.code ?? 'Уточнить'}`}
          </label>)}
        </fieldset>}
        {numbering ? <>
          <div className="vision-single-label"><strong>Какой номер у этой стрелы?</strong>
            {splitReady && <small>{selectedRoundIds.has(selected.id) ? 'Текущий раунд' : 'Следующий раунд'}</small>}</div>
          <div className="physical-arrow-grid" aria-label="Доступные номера стрел">
            {Array.from({ length: numberedCount }, (_, i) => i + 1).map(value =>
              <button type="button" className="physical-arrow-option" key={value} disabled={usedNumbers.has(value) || saving}
                onClick={() => advance({ type: 'number', id: selected.id, value, uniqueWithin: group })}>{value}</button>)}
          </div>
          <button type="button" className="vision-quiet" disabled={saving} onClick={() => {
            if (selected.number !== undefined) change({ type: 'number', id: selected.id, value: undefined });
            setUnidentified(previous => new Set([...previous, selected.id])); overview();
          }}>Не знаю номер</button>
        </> : paper && single && !correcting ? <>
          {selected.state !== 'confirmed' && selected.additional ? <>
            <div className="vision-single-label"><strong>Это ещё одно попадание?</strong>
              {!preferences.hideScores && <span className="vision-extra-score">{selected.scoreRange?.[0]}</span>}</div>
            <div className="vision-decision">
              <button type="button" className="vision-secondary" disabled={saving} onClick={() => advance({ type: 'delete', id: selected.id })}>Удалить</button>
              <button type="button" className="primary" disabled={saving || !selected.point} onClick={() => advance({ type: 'confirm', id: selected.id })}>Подтвердить</button>
            </div>
          </> : selected.state !== 'confirmed' && choices.length > 1 && !preferences.hideScores && selected.point ? <>
            <div className="vision-single-label"><strong>Уточни габарит</strong>
              {selected.positionUncertain && <small>Проверь место входа</small>}</div>
            <div className="vision-decision">
              {choices.map(code => {
                const score = code === 'X' ? 10 : code === 'Мимо' ? 0 : Number(code);
                return <button key={code} type="button" className="vision-secondary vision-score-choice"
                  data-testid={`vision-choose-${code === 'X' ? code : score}`} disabled={saving}
                  style={{ backgroundColor: scoreColor(score), color: [0, 3, 4].includes(score) ? '#fff' : '#111811' }}
                  onClick={() => {
                    // Diary coordinates for a scored hit must lie on its face.
                    // Ask for the corrected contact instead of moving it silently.
                    if (score && selected.point && !isOnFace(localPoint(selected.point, spec), spec)) {
                      setCorrecting(true); setView('target');
                    } else advance({ type: 'score', id: selected.id, score, x: code === 'X' });
                  }}>{code}</button>;
              })}
            </div>
            <button type="button" className="vision-quiet" onClick={() => { setCorrecting(true); setView('target'); }}>Исправить точку</button>
          </> : selected.positionUncertain && selected.state !== 'confirmed' && selected.point &&
              selected.scoreRange?.[0] === selected.scoreRange?.[1] ? <>
            <div className="vision-single-label"><strong>{selected.miss ? 'Проверь промах' : 'Проверь место входа'}</strong></div>
            <div className="vision-decision">
              <button type="button" className="vision-secondary" disabled={saving} onClick={() => { setCorrecting(true); setView('target'); }}>Исправить точку</button>
              <button type="button" className="primary" disabled={saving} onClick={() => advance({ type: 'confirm', id: selected.id })}>Подтвердить</button>
            </div>
          </> : <>
            <div className="vision-single-label"><strong>{preferences.hideScores ? `Стрела ${index+1}` : shots[index] ? `${shots[index]!.code} очков` : 'Проверь место входа'}</strong></div>
            <div className="vision-decision">
              <button type="button" className="vision-secondary" disabled={saving} onClick={() => advance({ type: 'delete', id: selected.id })}>Удалить</button>
              <button type="button" className="primary" disabled={saving} onClick={() => { setCorrecting(true); setView('target'); }}>Исправить точку</button>
            </div>
          </>}
        </> : single ? <>
          <div className="vision-single-info">
            <button type="button" className="icon-button" aria-label="Предыдущая стрела" disabled={index===0 || saving} onClick={()=>select(index-1)}><Icon name="left"/></button>
            <div className="vision-single-label">
              <strong>{preferences.hideScores ? `Стрела ${index+1}` : shots[index] ? `${shots[index]!.code} очков` : selected.point ? 'Проверь место входа' : 'Укажи попадание'}</strong>
              <small>{evidenceLabel || (view === 'photo' && !calibrated ? 'Правка доступна на мишени' : !selected.point && !selected.miss ? 'Укажи место входа или удали предложение' : requiresReview[index] ? 'Проверь точку и габарит' : selected.state==='confirmed' ? 'Проверено · можно исправить' : 'Подтверди оценку или исправь точку')}</small>
            </div>
            <button type="button" className="icon-button" aria-label="Следующая стрела" disabled={index===marks.length-1 || saving} onClick={()=>select(index+1)}><Icon name="right"/></button>
          </div>
          {correcting ? <>
            <p className="vision-message">Укажи точку попадания на мишени.</p>
            <div className="vision-decision"><button type="button" className="vision-secondary" onClick={() => advance({ type: 'delete', id: selected.id })} disabled={saving}>Лишнее попадание</button>
              <button type="button" className="vision-secondary" onClick={() => advance({ type: 'miss', id: selected.id })} disabled={saving}>Мимо</button></div>
            <button type="button" className="vision-quiet" onClick={() => setCorrecting(false)} disabled={saving}>Отмена исправления</button>
          </> : <div className="vision-decision">
            <button type="button" className="vision-secondary" onClick={() => { setCorrecting(true); setError(''); setView('target'); }} disabled={saving}>Исправить</button>
            <button type="button" className="primary" disabled={(!selected.point && !selected.miss) || saving} onClick={()=>advance({type:'confirm',id:selected.id})}><Icon name="check"/> {selected.state==='confirmed'?'Далее':'Подтвердить'}</button>
          </div>}
          {!paper && <button type="button" className="vision-quiet" onClick={overview} disabled={saving}>К обзору серии</button>}
        </> : mode==='add' ? <>
          <p className="vision-message">{view === 'photo' && !calibrated ? 'Добавить точку можно на мишени.' : 'Коснись места входа новой стрелы.'}</p>
          <button type="button" className="primary" disabled={saving || !canAdd} onClick={()=>{change({type:'add',point:null,frame:null});overview();}}>Мимо</button>
          <button type="button" className="vision-quiet" onClick={overview}>Отмена</button>
        </> : paper ? <>
          <div className="vision-summary"><strong>{marks.length} из {scan.expected} стрел</strong></div>
          {registrationHint && <p className="vision-message" role="status">{registrationHint}</p>}
          {!registrationHint && !marks.length && <p className="vision-message">Попадания не распознаны. Пересними кадр или вернись к тренировке.</p>}
          {extra && !split && <p className="vision-message">Найдено больше стрел, чем ожидалось. Выбери лишние попадания или запиши все.</p>}
          {short && marks.length > 0 && <p className="vision-message">Оставшиеся стрелы можно отметить на тренировке.</p>}
          {checked < marks.length && <button type="button" className="primary" onClick={() => select(marks.findIndex(mark => mark.state !== 'confirmed'))}>Уточнить попадания</button>}
          {checked === marks.length && marks.length > 0 && <button type="button" className="primary" data-testid="vision-save" disabled={!canSave} onClick={() => {
            if (numberedCount > 0 && !countAgreed && !splitReady && marks.some(mark => !mark.miss && !mark.number && !unidentified.has(mark.id))) setAcceptedCount(countKey);
            else void save();
          }}>{saving ? 'Записываем…' : 'Записать серию'}</button>}
          <button type="button" className={marks.length ? 'vision-quiet' : 'primary'} disabled={saving} onClick={rescan}>Переснять</button>
          {!marks.length && <button type="button" className="vision-quiet" onClick={close}>Вернуться к тренировке</button>}
        </> : <>
          <div className="vision-summary"><span>{cam05 || paper
            ? <><strong>{marks.filter(mark => mark.point || mark.miss).length} из {scan.expected}</strong> отмечено</>
            : <><strong>{marks.length} из {scan.expected}</strong> попаданий</>}</span>
            {marks.length > 0 && <button type="button" className="vision-quiet" onClick={()=>select(Math.max(0,requiresReview.findIndex(Boolean)>=0?requiresReview.findIndex(Boolean):marks.findIndex(m=>m.state!=='confirmed')))}>{conflicts ? `Проверить · ${conflicts}` : 'Проверить'}</button>}
          </div>
          {registrationHint && <p className="vision-message" role="status">{registrationHint}{failureReason && ` (${failureReason})`}</p>}
          {!registrationHint && observation && !observation.candidates.length && !cam05?.unassigned.length && !marks.length &&
            <p className="vision-message">Геометрия найдена, но попадания не распознаны. Пересними или отметь вручную.</p>}
          {!!cam05?.unassigned.length && <p className="vision-message">
            ◇ {cam05.unassigned.length === 1 ? 'Видимый контакт без привязки' : `Контакты без привязки · ${cam05.unassigned.length}`}
            {!preferences.hideScores && cam05.unassigned.some(item => item.scoreRange) &&
              ` · возможные очки ${cam05.unassigned.flatMap(item => item.scoreRange ? [scoreRangeLabel(item.scoreRange)] : []).join(', ')}`}
          </p>}
          {short && <button type="button" className="primary" disabled={!canAdd || saving} onClick={addMode}>+ Добавить попадание</button>}
          {verifyExtra && <button type="button" className="primary" disabled={saving} onClick={()=>select(marks.findIndex(mark=>mark.state!=='confirmed'))}>Проверить лишние попадания</button>}
          {!short && !verifyExtra && <button type="button" className="primary" data-testid="vision-save" disabled={!canSave} onClick={()=>void save()}>{saving ? 'Записываем…' : checked===marks.length?'Записать серию':'Сначала проверь попадания'}</button>}
          {short && marks.length>0 && <button type="button" className="vision-quiet" data-testid="vision-save" disabled={!canSave} onClick={()=>setMenu(true)}>Короткая серия…</button>}
          {!replay && <button type="button" className="vision-quiet vision-rescan" disabled={saving} onClick={rescan}>Переснять</button>}
        </>}
        {paper && single && !correcting && numberedCount > 0 && !numbering && selected.state === 'confirmed' &&
          <button type="button" className="vision-quiet" disabled={saving} onClick={() => setNumberOpen(true)}>Номер стрелы · {selected.number ?? '—'}</button>}
        {paper && onDefer && !saving && (marks.length > 0) && <button type="button" className="vision-quiet vision-defer" onClick={() => void defer()}>Уточнить позже</button>}
        {(error || scan.error || (marks.length>capacity && !split) || verifyExtra) && <p className="vision-message" role="alert">{error || scan.error || (marks.length>capacity ? `В раунде можно записать ${arrowCount(capacity)}.` : 'Найдено больше стрел, чем ожидалось. Проверь лишние.')}</p>}
      </footer>
      {menu && <div className="vision-menu-backdrop" onClick={()=>setMenu(false)}>
        <section className="vision-menu" role="dialog" aria-label="Действия серии" onClick={event=>event.stopPropagation()}>
          <div className="vision-menu-title"><strong>Действия</strong><button type="button" className="icon-button" aria-label="Закрыть действия" onClick={()=>setMenu(false)}><Icon name="close"/></button></div>
          {single && <button type="button" onClick={()=>advance({type:'delete',id:selected.id})}><Icon name="delete"/> Удалить попадание</button>}
          {single && numberedCount>0 && <button type="button" onClick={()=>{setMenu(false);setNumberOpen(true);}}>Номер стрелы · {selected.number??'—'}</button>}
          {single && marks.length>1 && <div className="vision-order"><button type="button" disabled={index===0} onClick={()=>change({type:'reorder',id:selected.id,direction:-1})}>Раньше в списке</button><button type="button" disabled={index===marks.length-1} onClick={()=>change({type:'reorder',id:selected.id,direction:1})}>Позже в списке</button></div>}
          {canAdd && <button type="button" onClick={addMode}>+ Добавить попадание</button>}
          {canAdd && <button type="button" onClick={()=>{change({type:'add',point:null,frame:null});overview();}}>Мимо</button>}
          <button type="button" disabled={!draft.history.length} onClick={()=>{change({type:'undo'});overview();}}><Icon name="undo"/> Отменить правку</button>
          <button type="button" onClick={rescan}><Icon name="camera"/> Повторить сканирование</button>
          {short && <button type="button" disabled={!canSave} onClick={()=>void save(true)}>Записать короткую серию · {arrowCount(marks.length)}</button>}
        </section>
      </div>}
      {numberOpen && selected && <PhysicalArrowPicker count={numberedCount} selected={selected.number} error={false} used={usedNumbers}
        onChoose={value=>{change({type:'number',id:selected.id,value,uniqueWithin:group});setNumberOpen(false);}} onClose={()=>setNumberOpen(false)}/>}
    </>}
  </dialog>;
}
