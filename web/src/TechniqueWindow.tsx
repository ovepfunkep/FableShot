import { useSheetDismiss, useSheetTouchDismiss } from './BottomSheet.tsx';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode, PointerEvent as ReactPointerEvent } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  archiveTechnique, createTechnique, decodeTechnique, latestTechnique, loadTechniques, MAX_TECHNIQUE_BYTES, MAX_TECHNIQUE_DEPTH,
  MAX_TECHNIQUE_TEXT, primaryTechnique, publishTechnique, saveTechniques,
  techniquePlainText, techniqueSubpoints, updateTechniqueDraft, initialTechniqueFocus, techniqueFocusChoices, toggleTechniqueFocus,
  isTechniqueText, techniqueTree, withTechniqueTree, upgradeTechniqueTree, flattenTechniqueTree, newTechniqueNode,
  addTechniqueNode, editTechniqueNode, insertTechniqueSiblings, removeTechniqueNode, moveTechniqueNode, appendTechniqueTree,
  addedTechniqueNodes, TECHNIQUE_IMPORT_PROMPT,
} from './technique.ts';
import type { TechniqueDocument, TechniqueLibrary, TechniqueSelection, TechniqueText, TechniqueVersion, TechniqueFocusItem, TechniqueNode, TechniqueTreeRow, TechniqueDrop } from './technique.ts';
import { exportDocument } from './document-export.ts';
import { TechniqueDisplayControls } from './TechniqueSettings.tsx';
import './technique.css';

type Reading = { documentId: string | null; version: TechniqueVersion };
export type TechniquePublication = { documentId: string; content: string };

function publicationContent(text: TechniqueText): string | null {
  const normalized = (value: string) => value.trim().replace(/\s+/g, ' ');
  type SemanticNode = { text: string; question: string; children: SemanticNode[] };
  const clean = (node: TechniqueNode): SemanticNode => ({ text: normalized(node.text), question: normalized(node.question),
    children: node.children.map(clean).filter(node => node.text || node.question || node.children.length) });
  const phases = techniqueTree(text).map(clean).filter(phase => phase.children.length || phase.question);
  const description = normalized(text.description);
  if (!description && !phases.length) return null;
  return JSON.stringify({ title: normalized(text.title), context: normalized(text.context), description, phases });
}
type Overlay = { kind: 'paste'; append: boolean } | { kind: 'export'; text: TechniqueText } | { kind: 'help' } |
  { kind: 'focus' } | { kind: 'changes' } | { kind: 'versions'; documentId: string } | { kind: 'reload' };

function BackIcon() {
  return <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m14 5-7 7 7 7M7 12h14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}
function TransferIcon({ direction }: { direction: 'in' | 'out' }) {
  return <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d={direction === 'in' ? 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5' : 'M12 15V3m-5 5 5-5 5 5M4 15v5h16v-5'} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}
function NotesIcon() {
  return <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6 3h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm2 5h8M8 12h8M8 16h5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>;
}
function Field({ label, value, onChange, maxLength, multiline = false, testId, readOnly = false }: {
  label: string; value: string; onChange: (value: string) => void; maxLength: number; multiline?: boolean; testId?: string; readOnly?: boolean;
}) {
  return <label className="technique-field"><span>{label}</span>{multiline
    ? <textarea value={value} onChange={event => onChange(event.target.value)} readOnly={readOnly} maxLength={maxLength} rows={3} data-testid={testId} />
    : <input value={value} onChange={event => onChange(event.target.value)} readOnly={readOnly} maxLength={maxLength} data-testid={testId} />}</label>;
}
type TreeDestination = { drop: TechniqueDrop; anchor: string; edge: 'before' | 'after'; depth: number; label: string };
type TreeDrag = {
  source: TechniqueTreeRow; sourceIndex: number; sourceEnd: number; branchHeight: number;
  rows: TechniqueTreeRow[]; elements: HTMLElement[]; scroll: HTMLElement;
  handle: HTMLButtonElement; pointer: number; startX: number; startY: number; x: number; y: number;
  moved: boolean; destination: TreeDestination | null;
};

const treeIndent = (depth: number) => Math.min(4, depth) * 11;

function treeBranchEnd(rows: TechniqueTreeRow[], start: number) {
  let end = start;
  while (rows[end + 1]?.depth > rows[start].depth) end++;
  return end;
}

function treeRowAt(elements: HTMLElement[], y: number) {
  if (y < elements[0].getBoundingClientRect().top - 8 || y > elements.at(-1)!.getBoundingClientRect().bottom + 8) return -1;
  let first = 0, last = elements.length - 1;
  while (first < last) {
    const middle = Math.floor((first + last) / 2);
    const gapMiddle = (elements[middle].getBoundingClientRect().bottom + elements[middle + 1].getBoundingClientRect().top) / 2;
    if (y <= gapMiddle) last = middle;
    else first = middle + 1;
  }
  return first;
}

function treeDestination(gesture: TreeDrag): TreeDestination | null {
  const { rows, source, sourceIndex, sourceEnd } = gesture;
  const targetIndex = treeRowAt(gesture.elements, gesture.y);
  if (targetIndex < 0 || (targetIndex >= sourceIndex && targetIndex <= sourceEnd)) return null;
  const target = rows[targetIndex];
  const box = gesture.elements[targetIndex].getBoundingClientRect();
  const position = (gesture.y - box.top) / box.height;
  const inside = position >= .28 && position <= .72;
  const targetEnd = treeBranchEnd(rows, targetIndex);
  const edge = inside || position >= .5 ? 'after' : 'before';
  const destinationDepth = target.depth + Number(inside);
  if (destinationDepth + gesture.branchHeight >= MAX_TECHNIQUE_DEPTH) return null;
  if (inside && source.parentId === target.node.id && sourceEnd === targetEnd) return null;
  if (!inside && source.parentId === target.parentId &&
    (edge === 'before' ? sourceEnd + 1 === targetIndex : targetEnd + 1 === sourceIndex)) return null;
  return {
    drop: { targetId: target.node.id, placement: inside ? 'inside' : edge },
    anchor: rows[edge === 'before' ? targetIndex : targetEnd].node.id, edge, depth: destinationDepth,
    label: `${inside ? 'Вложить в' : edge === 'before' ? 'Перед' : 'После'} ${target.number}`,
  };
}

function TechniqueTreeEditor({ text, onChange }: { text: TechniqueText; onChange: (text: TechniqueText) => void }) {
  const { tree, rows } = useMemo(() => {
    const tree = techniqueTree(text);
    return { tree, rows: flattenTechniqueTree(tree) };
  }, [text]);
  const latest = useRef({ tree, rows, text });
  latest.current = { tree, rows, text };
  const list = useRef<HTMLDivElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const drag = useRef<TreeDrag | null>(null);
  const frame = useRef<number | null>(null);
  const suppressClick = useRef(false);
  const [destination, setDestination] = useState<TreeDestination | null>(null);
  const [dragging, setDragging] = useState<{ row: TechniqueTreeRow; descendants: number } | null>(null);
  const [settled, setSettled] = useState<string | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [undo, setUndo] = useState<{ before: TechniqueNode[]; after: string } | null>(null);

  function save(next: TechniqueNode[], remember = false) {
    const current = latest.current;
    const value = withTechniqueTree(current.text, next);
    if (!isTechniqueText(value, true)) { setError('Памятка превышает допустимый объём. Сократи текст или количество пунктов.'); return false; }
    setError('');
    setUndo(remember ? { before: current.tree, after: JSON.stringify(next) } : null);
    onChange(value);
    return true;
  }
  useLayoutEffect(() => {
    if (!focusId) return;
    const row = Array.from(list.current?.querySelectorAll<HTMLElement>('[data-tree-node]') ?? []).find(el => el.dataset.treeNode === focusId);
    row?.querySelector<HTMLTextAreaElement>('textarea')?.focus();
    row?.scrollIntoView({ block: 'nearest' });
    setFocusId(null);
  }, [focusId]);
  useLayoutEffect(() => {
    if (!settled) return;
    const row = Array.from(list.current?.querySelectorAll<HTMLElement>('[data-tree-node]') ?? []).find(el => el.dataset.treeNode === settled);
    row?.scrollIntoView({ block: 'nearest' });
  }, [settled]);
  useEffect(() => () => { if (frame.current !== null) cancelAnimationFrame(frame.current); }, []);

  function add(parentId: string | null) {
    const node = newTechniqueNode(parentId === null ? 'Новая фаза' : '');
    if (save(addTechniqueNode(latest.current.tree, parentId, node), true)) setFocusId(node.id);
  }
  function updateDestination(gesture: TreeDrag, bounds: DOMRect) {
    const within = gesture.x >= bounds.left && gesture.x <= bounds.right && gesture.y >= bounds.top && gesture.y <= bounds.bottom;
    const next = within ? treeDestination(gesture) : null;
    const previous = gesture.destination;
    if (previous?.drop.targetId !== next?.drop.targetId || previous?.drop.placement !== next?.drop.placement) {
      gesture.destination = next;
      setDestination(next);
    }
    const width = Math.min(234, bounds.width - 24);
    const left = Math.max(bounds.left + 12, Math.min(gesture.x - width * .7, bounds.right - width - 12));
    const above = gesture.y >= bounds.top + 84;
    const top = above ? Math.min(gesture.y - 18, bounds.bottom - 8) : Math.max(gesture.y + 24, bounds.top + 8);
    const style = preview.current?.style;
    style?.setProperty('--preview-width', `${width}px`);
    style?.setProperty('--preview-left', `${left}px`);
    style?.setProperty('--preview-top', `${top}px`);
    style?.setProperty('--preview-rise', above ? '-100%' : '0%');
  }
  function autoScroll() {
    frame.current = null;
    const gesture = drag.current;
    if (!gesture?.moved) return;
    const { scroll, x, y } = gesture;
    const box = scroll.getBoundingClientRect();
    const previousTop = scroll.scrollTop;
    if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) {
      const edge = Math.min(64, box.height / 4);
      const strength = y < box.top + edge ? (y - box.top - edge) / edge : Math.max(0, (y - box.bottom + edge) / edge);
      const delta = Math.sign(strength) * Math.round(strength ** 2 * 18);
      if (delta) scroll.scrollTop += delta;
    }
    updateDestination(gesture, box);
    if (scroll.scrollTop !== previousTop) frame.current = requestAnimationFrame(autoScroll);
  }
  function start(event: ReactPointerEvent<HTMLButtonElement>, row: TechniqueTreeRow) {
    if (event.button !== 0 || drag.current) return;
    const scroll = list.current?.closest<HTMLElement>('.technique-scroll');
    if (!scroll || !list.current) return;
    const elements = Array.from(list.current.querySelectorAll<HTMLElement>('[data-tree-node]'));
    const sourceIndex = rows.indexOf(row), sourceEnd = treeBranchEnd(rows, sourceIndex);
    suppressClick.current = false;
    drag.current = { source: row, sourceIndex, sourceEnd, branchHeight: rows.slice(sourceIndex, sourceEnd + 1).reduce(
      (height, item) => Math.max(height, item.depth - row.depth), 0), rows, elements, scroll, handle: event.currentTarget,
      pointer: event.pointerId, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY,
      moved: false, destination: null };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function moveDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    const gesture = drag.current;
    if (!gesture || gesture.pointer !== event.pointerId) return;
    gesture.x = event.clientX; gesture.y = event.clientY;
    if (!gesture.moved && Math.hypot(gesture.x - gesture.startX, gesture.y - gesture.startY) < 7) return;
    if (!gesture.moved) {
      gesture.moved = true;
      suppressClick.current = true;
      setDragging({ row: gesture.source, descendants: gesture.sourceEnd - gesture.sourceIndex });
      setSettled(null);
      setMenu(null);
    }
    if (frame.current === null) frame.current = requestAnimationFrame(autoScroll);
  }
  function clearDrag(gesture: TreeDrag) {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    drag.current = null;
    setDestination(null);
    setDragging(null);
    if (gesture.handle.hasPointerCapture(gesture.pointer)) gesture.handle.releasePointerCapture(gesture.pointer);
  }
  function finish(event: ReactPointerEvent<HTMLButtonElement>, cancel = false) {
    const gesture = drag.current;
    if (!gesture || gesture.pointer !== event.pointerId) return;
    if (!cancel && gesture.moved) {
      gesture.x = event.clientX; gesture.y = event.clientY;
      updateDestination(gesture, gesture.scroll.getBoundingClientRect());
      const before = latest.current.tree;
      const next = gesture.destination ? moveTechniqueNode(before, gesture.source.node.id, gesture.destination.drop) : before;
      if (next !== before && save(next, true)) setSettled(gesture.source.node.id);
    }
    clearDrag(gesture);
  }
  useEffect(() => {
    if (!dragging) return;
    function cancelOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || !drag.current) return;
      event.preventDefault();
      event.stopPropagation();
      clearDrag(drag.current);
    }
    window.addEventListener('keydown', cancelOnEscape, true);
    return () => window.removeEventListener('keydown', cancelOnEscape, true);
  }, [dragging]);
  function moveBy(row: TechniqueTreeRow, direction: 'up' | 'down' | 'indent' | 'outdent') {
    const siblings = latest.current.rows.filter(item => item.parentId === row.parentId);
    const index = siblings.findIndex(item => item.node.id === row.node.id);
    const previous = siblings[index - 1], next = siblings[index + 1];
    const destination: TechniqueDrop | null = direction === 'up' && previous ? { targetId: previous.node.id, placement: 'before' }
      : direction === 'down' && next ? { targetId: next.node.id, placement: 'after' }
      : direction === 'indent' && previous ? { targetId: previous.node.id, placement: 'inside' }
      : direction === 'outdent' && row.parentId ? { targetId: row.parentId, placement: 'after' } : null;
    if (destination) {
      const before = latest.current.tree, after = moveTechniqueNode(before, row.node.id, destination);
      if (after !== before) save(after, true);
    }
  }

  return <div ref={list} className="technique-tree" data-testid="technique-tree" data-reordering={!!dragging || undefined}>
    <p className="technique-muted">Потяни за ручку к краю строки, чтобы поставить пункт рядом. Наведи на середину, чтобы вложить его внутрь.</p>
    <div ref={preview} className="technique-drag-preview" data-testid="technique-drag-preview" hidden={!dragging} aria-hidden="true">
      {dragging && <div className="technique-drag-card">
        <div className="technique-drag-name">
          <span>{dragging.row.number}</span>
          <strong>{dragging.row.node.text.trim() || 'Пустой пункт'}</strong>
          {dragging.descendants > 0 && <small title={`Подпунктов ${dragging.descendants}`}>+{dragging.descendants}</small>}
        </div>
        <div className="technique-drag-destination" data-valid={!!destination}>
          {destination && <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
            <path d={destination.drop.placement === 'inside' ? 'M3 3v7h9m-3-3 3 3-3 3' : 'M3 8h10M8 3v10'} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>}
          <span>{destination?.label ?? 'Выбери место в дереве'}</span>
        </div>
      </div>}
    </div>
    {rows.map(row => {
      const node = row.node;
      const label = (row.depth === 0 ? 'Фаза ' : row.depth === 1 ? 'Пункт ' : 'Подпункт ') + row.number;
      const siblings = menu === node.id ? rows.filter(item => item.parentId === row.parentId) : [];
      const index = siblings.findIndex(item => item.node.id === node.id);
      const insertion = destination?.anchor === node.id ? destination : null;
      const source = dragging?.row.node.id;
      return <div key={node.id} className="technique-tree-row" data-tree-node={node.id} data-depth={row.depth}
        data-dragging={source === node.id ? 'root' : source && row.ancestors.includes(source) ? 'child' : undefined}
        data-drop-edge={insertion?.edge} data-nest-target={destination?.drop.placement === 'inside' && destination.drop.targetId === node.id || undefined}
        data-settled={settled === node.id || undefined}
        style={{ marginInlineStart: treeIndent(row.depth), ...(insertion && {
          '--technique-drop-offset': `${treeIndent(insertion.depth) - treeIndent(row.depth)}px`,
        }) } as CSSProperties}>
        <div className="technique-tree-main">
          <span className="technique-tree-number" title={row.number}>{row.number}</span>
          <textarea aria-label={label} rows={1} maxLength={4000} value={node.text} placeholder={row.depth === 0 ? 'Название фазы' : 'Текст пункта'}
            data-testid={'technique-node-' + row.number.replaceAll('.', '-')} onChange={event => {
              const lines = event.target.value.split(/\r\n?|\n/);
              let next = editTechniqueNode(latest.current.tree, node.id, { text: lines[0] });
              if (lines.length > 1) {
                const inserted = lines.slice(1).map(newTechniqueNode);
                next = insertTechniqueSiblings(next, node.id, inserted);
                if (save(next)) setFocusId(inserted.at(-1)!.id);
              } else save(next);
            }} />
          <button type="button" className="icon-button technique-grip" aria-label={'Порядок ' + label.toLowerCase()}
            aria-expanded={menu === node.id} onPointerDown={event => start(event, row)} onPointerMove={moveDrag}
            onPointerUp={event => finish(event)} onPointerCancel={event => finish(event, true)} onLostPointerCapture={event => finish(event, true)}
            onClick={event => { if (!suppressClick.current || event.detail === 0) setMenu(current => current === node.id ? null : node.id); suppressClick.current = false; }}>
            <svg width="18" height="20" viewBox="0 0 18 20" fill="currentColor" aria-hidden="true">
              <circle cx="6" cy="5" r="1.4" /><circle cx="12" cy="5" r="1.4" />
              <circle cx="6" cy="10" r="1.4" /><circle cx="12" cy="10" r="1.4" />
              <circle cx="6" cy="15" r="1.4" /><circle cx="12" cy="15" r="1.4" />
            </svg>
          </button>
          <button type="button" className="icon-button technique-add-child" aria-label={'Добавить подпункт в ' + row.number} onClick={() => add(node.id)}>+</button>
        </div>
        {menu === node.id && <div className="technique-tree-menu">
          <div className="technique-row technique-tree-move-actions">
            <button type="button" disabled={index === 0} onClick={() => moveBy(row, 'up')}>↑ Выше</button>
            <button type="button" disabled={index === siblings.length - 1} onClick={() => moveBy(row, 'down')}>↓ Ниже</button>
            <button type="button" disabled={index === 0} onClick={() => moveBy(row, 'indent')}>→ Вложить</button>
            <button type="button" disabled={!row.parentId} onClick={() => moveBy(row, 'outdent')}>← Поднять</button>
          </div>
          <label className="technique-check"><input type="checkbox" checked={node.visible} onChange={event => save(editTechniqueNode(latest.current.tree, node.id, { visible: event.target.checked }))} />Показывать в кратком режиме</label>
          <Field label="Уточнить с тренером" value={node.question} maxLength={1000} multiline onChange={question => save(editTechniqueNode(latest.current.tree, node.id, { question }))} />
          <button type="button" className="technique-danger" onClick={() => setPendingDelete(node.id)}>Удалить {row.depth === 0 ? 'фазу' : 'пункт'}</button>
          {pendingDelete === node.id && <div className="technique-confirm-actions"><span>Удалить вместе с подпунктами?</span><button type="button" onClick={() => setPendingDelete(null)}>Отмена</button>
            <button type="button" className="technique-danger" onClick={() => { if (save(removeTechniqueNode(latest.current.tree, node.id), true)) { setPendingDelete(null); setMenu(null); } }}>Удалить</button></div>}
        </div>}
      </div>;
    })}
    <div className="technique-row"><button type="button" className="technique-outline-button" onClick={() => add(null)}>＋ Добавить фазу</button>
      {undo && <button type="button" className="technique-text-button" onClick={() => { if (JSON.stringify(latest.current.tree) === undo.after) save(undo.before); }}>Отменить действие</button>}</div>
    {error && <p className="technique-error" role="alert">{error}</p>}
  </div>;
}

function Sheet({ children, onBack, label }: { children: ReactNode; onBack: () => void; label: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const dismiss = useSheetDismiss(ref, onBack);
  useSheetTouchDismiss(ref, dismiss);
  useLayoutEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} className="technique-sheet" aria-label={label} data-gesture-sheet
    onCancel={event => { event.preventDefault(); event.stopPropagation(); dismiss(); }} onClick={event => { if (event.target === event.currentTarget) dismiss(); }}>
    <div className="technique-sheet-content"><span className="technique-handle" />{children}</div>
  </dialog>;
}
function readLibrary(): { library: TechniqueLibrary | null; error: string } {
  try { return { library: loadTechniques(), error: '' }; }
  catch (error) { return { library: null, error: error instanceof Error ? error.message : 'Не удалось открыть памятки.' }; }
}
function initialReading(library: TechniqueLibrary | null, initial: TechniqueSelection | null): Reading | null {
  if (!initial?.versionId) return null;
  for (const document of library?.documents ?? []) {
    const version = document.versions.find(item => item.id === initial.versionId);
    if (version) return { documentId: document.id, version };
  }
  return initial.payload && initial.versionNumber ? { documentId: null,
    version: { id: initial.versionId, number: initial.versionNumber, createdAtMs: 0, payload: initial.payload } } : null;
}
async function download(text: TechniqueText, format: 'pdf' | 'json' | 'txt', versionLabel?: string) {
  let bytes: Uint8Array;
  if (format === 'pdf') {
    async function readFont(weight: 'regular' | 'bold') {
      const response = await fetch(new URL(`fonts/manrope-pdf-${weight}.ttf`, document.baseURI));
      if (!response.ok) throw new Error('Не удалось открыть шрифт PDF. Повтори экспорт.');
      return new Uint8Array(await response.arrayBuffer());
    }
    const [{ createTechniquePdf }, regular, bold] = await Promise.all([
      import('./technique-pdf.ts'), readFont('regular'), readFont('bold'),
    ]);
    bytes = await createTechniquePdf(text, { regular, bold }, versionLabel);
  } else bytes = new TextEncoder().encode(format === 'json' ? JSON.stringify(text, null, 2) : techniquePlainText(text));
  return exportDocument({ bytes, mimeType: format === 'pdf' ? 'application/pdf' : format === 'json' ? 'application/json' : 'text/plain',
    name: `${text.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'Памятка'}.${format}` });
}

export function TechniqueWindow({ onClose, onSelect, initial, readOnly = false, onPublication, openFocus = false }: {
  onClose: () => void; onSelect?: (selection: TechniqueSelection) => Promise<boolean>; initial: TechniqueSelection | null; readOnly?: boolean;
  onPublication?: (publication: TechniquePublication) => void;
  openFocus?: boolean;
}) {
  const [state, setState] = useState(readLibrary);
  const libraryRef = useRef(state.library);
  const expectedDraft = useRef<{ documentId: string; raw: string } | null>(null);
  const [editorId, setEditorId] = useState<string | null>(null);
  const [draft, setDraft] = useState<TechniqueText | null>(null);
  const [reading, setReading] = useState<Reading | null>(() => initialReading(state.library, initial));
  const [ownFocus, setOwnFocus] = useState(() => !!initial && !initial.versionId);
  const [focusItems, setFocusItems] = useState<TechniqueFocusItem[]>(() => initialTechniqueFocus(initial));
  const [ownText, setOwnText] = useState(() => initial?.versionId === null ? initialTechniqueFocus(initial).map(item => item.text).join('\n').slice(0, 4000) : '');
  const [archives, setArchives] = useState(false);
  const [metadata, setMetadata] = useState(false);
  const [compact, setCompact] = useState(false);
  const [phaseIndex, setPhaseIndex] = useState(0);
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const [paste, setPaste] = useState('');
  const [pasteError, setPasteError] = useState('');
  const [promptNotice, setPromptNotice] = useState('');
  const [status, setStatus] = useState('Черновик сохраняется автоматически');
  const [applyingError, setApplyingError] = useState('');
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState('');
  const [exportNotice, setExportNotice] = useState('');
  const modal = useRef<HTMLDialogElement>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const headingId = useId();
  const library = state.library;
  const text = reading?.version.payload ?? null;

  useLayoutEffect(() => {
    modal.current?.showModal();
    // Mount the focus sheet after the reader enters the browser's modal top layer.
    if (openFocus && initial?.versionId && !readOnly) setOverlay({ kind: 'focus' });
  }, [openFocus, initial?.versionId, readOnly]);

  async function commit(next: TechniqueLibrary): Promise<boolean> {
    const expected = libraryRef.current;
    if (!expected) return false;
    try {
      await saveTechniques(next, expected);
      libraryRef.current = next;
      setState({ library: next, error: '' });
      return true;
    } catch (error) {
      setState(previous => ({ ...previous, error: error instanceof Error ? error.message : 'Не удалось сохранить памятки.' }));
      return false;
    }
  }
  async function saveDraft(value = draft): Promise<boolean> {
    if (!value || !editorId || !libraryRef.current) return true;
    const previous = libraryRef.current.documents.find(item => item.id === editorId)?.draft;
    if (JSON.stringify(previous) === JSON.stringify(value)) {
      expectedDraft.current = { documentId: editorId, raw: JSON.stringify(value) };
      return true;
    }
    try {
      checkDraftConflict(editorId);
      if (await commit(updateTechniqueDraft(libraryRef.current, editorId, value))) {
        expectedDraft.current = { documentId: editorId, raw: JSON.stringify(value) };
        setStatus('Черновик сохранён'); return true;
      }
    } catch (error) { setState(previous => ({ ...previous, error: error instanceof Error ? error.message : 'Не удалось сохранить черновик.' })); }
    setStatus('Черновик не сохранён. Текст остаётся в редакторе.');
    return false;
  }
  function checkDraftConflict(documentId: string) {
    const previous = libraryRef.current?.documents.find(item => item.id === documentId)?.draft;
    if (expectedDraft.current?.documentId !== documentId || JSON.stringify(previous) !== expectedDraft.current.raw) {
      throw new Error('Черновик изменён в другом окне. Экспортируй свой текст и переоткрой памятку.');
    }
  }
  async function back() {
    if (exportBusy) return;
    if (overlay) { setOverlay(null); return; }
    if (editorId) { if (await saveDraft()) { setEditorId(null); setDraft(null); } return; }
    if (reading || ownFocus) { setReading(null); setOwnFocus(false); setApplyingError(''); return; }
    onClose();
  }
  useEffect(() => {
    if (!editorId || !draft) return;
    const previous = libraryRef.current?.documents.find(item => item.id === editorId)?.draft;
    if (JSON.stringify(previous) === JSON.stringify(draft)) return;
    setStatus('Сохраняем черновик…');
    const timeout = setTimeout(() => saveDraft(draft), 500);
    return () => clearTimeout(timeout);
  }, [draft, editorId]);
  useEffect(() => {
    if (!editorId || !draft) return;
    const save = () => { if (document.visibilityState === 'hidden') saveDraft(draft); };
    const pageHide = () => saveDraft(draft);
    document.addEventListener('visibilitychange', save); window.addEventListener('pagehide', pageHide);
    return () => { document.removeEventListener('visibilitychange', save); window.removeEventListener('pagehide', pageHide); };
  }, [draft, editorId]);

  function retry() {
    const next = readLibrary(); libraryRef.current = next.library; setState(next);
    if (next.library && editorId) setStatus('Библиотека прочитана. Повтори сохранение черновика.');
  }
  function openEditor(document: TechniqueDocument) {
    expectedDraft.current = { documentId: document.id, raw: JSON.stringify(document.draft) };
    setEditorId(document.id); setDraft(upgradeTechniqueTree(document.draft)); setMetadata(false); setStatus('Черновик сохраняется автоматически');
  }
  async function create(text?: TechniqueText): Promise<boolean> {
    if (!libraryRef.current) return false;
    try {
      const result = createTechnique(libraryRef.current, text);
      if (await commit(result.library)) { openEditor(result.library.documents.find(item => item.id === result.documentId)!); return true; }
    } catch (error) { setState(previous => ({ ...previous, error: error instanceof Error ? error.message : 'Не удалось создать памятку.' })); }
    return false;
  }
  function mutate(action: (value: TechniqueLibrary) => TechniqueLibrary) {
    if (!libraryRef.current) return;
    try { commit(action(libraryRef.current)); }
    catch (error) { setState(previous => ({ ...previous, error: error instanceof Error ? error.message : 'Не удалось сохранить памятку.' })); }
  }
  function read(documentId: string | null, version: TechniqueVersion) {
    setReading({ documentId, version }); setOwnFocus(false); setCompact(false); setPhaseIndex(0); setApplyingError('');
    setFocusItems(initial?.versionId === version.id ? initialTechniqueFocus(initial) : []); setOwnText(''); setOverlay(null);
  }
  async function publish() {
    if (!draft || !editorId || !libraryRef.current) return;
    try {
      checkDraftConflict(editorId);
      const document = libraryRef.current.documents.find(document => document.id === editorId);
      const previous = document ? latestTechnique(document) : null;
      const result = publishTechnique(libraryRef.current, editorId, draft);
      if (await commit(result.library)) {
        setEditorId(null); setDraft(null);
        const content = publicationContent(result.version.payload);
        if (content && (!previous || content !== publicationContent(previous.payload))) {
          try { onPublication?.({ documentId: editorId, content }); }
          catch (cause) { setState(current => ({ ...current, error: `Версия опубликована. ${cause instanceof Error ? cause.message : 'Не удалось сохранить достижение.'}` })); }
        }
      }
    } catch (error) { setState(previous => ({ ...previous, error: error instanceof Error ? error.message : 'Не удалось сохранить версию.' })); }
  }
  async function exportMemo(format: 'pdf' | 'json' | 'txt') {
    if (overlay?.kind !== 'export' || exportBusy) return;
    setExportBusy(true); setExportError(''); setExportNotice('');
    try {
      const result = await download(overlay.text, format, draft ? 'Черновик' : reading ? `Версия ${reading.version.number}` : undefined);
      if (result.saved) {
        setExportNotice(Capacitor.isNativePlatform() ? result.opened ? 'Файл сохранён и открыт.' : 'Файл сохранён.' : 'Скачивание начато.');
        setOverlay(null);
      }
    } catch (cause) { setExportError(cause instanceof Error ? cause.message : 'Не удалось сохранить файл. Повтори экспорт.'); }
    finally { setExportBusy(false); }
  }
  async function apply() {
    if (readOnly || !onSelect) return;
    const selection: TechniqueSelection = { versionId: reading?.version.id ?? null, title: text?.title ?? 'Мой фокус',
      versionNumber: reading?.version.number ?? null, focus1: '', focus2: '', payload: text ? structuredClone(text) : null,
      focusItems: ownFocus ? (ownText.trim() ? [{ key: 'own', text: ownText.trim() }] : []) : focusItems };
    if (!await onSelect(selection)) setApplyingError('Не удалось сохранить фокус тренировки. Повтори действие.');
  }

  function openPaste(append: boolean) { setPaste(''); setPasteError(''); setPromptNotice(''); setOverlay({ kind: 'paste', append }); }
  async function copyImportPrompt() {
    try {
      await navigator.clipboard.writeText(TECHNIQUE_IMPORT_PROMPT);
      setPromptNotice('Промпт скопирован');
    } catch { setPromptNotice('Не удалось скопировать. Выдели текст промпта ниже.'); }
  }
  async function importPaste(append: boolean) {
    try {
      const imported = decodeTechnique(paste);
      if (append && draft) {
        setDraft(appendTechniqueTree(draft, imported));
      } else if (!await create(imported)) { setPasteError('Не удалось сохранить импорт. Текст остаётся здесь; проверь хранилище и повтори.'); return; }
      setOverlay(null);
    } catch (error) { setPasteError(error instanceof Error ? error.message : 'Не удалось добавить текст.'); }
  }
  async function importFile(file: File) {
    try {
      if (file.size > MAX_TECHNIQUE_BYTES) throw new Error('Файл памятки слишком большой.');
      const raw = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      create(decodeTechnique(raw));
    } catch (error) { setState(previous => ({ ...previous, error: error instanceof Error ? error.message : 'Не удалось прочитать файл UTF-8.' })); }
  }
  const previousVersion = reading?.documentId ? library?.documents.find(item => item.id === reading.documentId)?.versions
    .filter(version => version.number < reading.version.number).sort((a, b) => b.number - a.number)[0] : undefined;

  return <>
    <dialog ref={modal} className="technique-window" aria-labelledby={headingId} data-testid="technique-window"
      onCancel={event => { event.preventDefault(); back(); }} onClick={event => { if (event.target === event.currentTarget) back(); }}>
      <div className="technique-screen">
        <header className="technique-header">
          <button type="button" className="icon-button" aria-label={editorId ? 'Сохранить черновик и выйти' : reading || ownFocus ? 'Назад к памяткам' : 'Закрыть памятки'}
            data-testid="technique-back" onClick={back}><BackIcon /></button>
          <h2 id={headingId}>{editorId ? 'Моя памятка' : 'Моя техника'}</h2>
          {draft && <button type="button" className="icon-button" aria-label="Импорт алгоритма" data-testid="technique-paste" onClick={() => openPaste(true)}><TransferIcon direction="in" /></button>}
          {(draft || text) && <button type="button" className="icon-button" onClick={() => setOverlay({ kind: 'export', text: draft ?? text! })} aria-label="Экспорт памятки"><TransferIcon direction="out" /></button>}
          {!editorId && !reading && !ownFocus && <button type="button" className="icon-button" aria-label="О памятках" onClick={() => setOverlay({ kind: 'help' })}>ⓘ</button>}
        </header>
        {state.error && <div className="technique-error" role="alert">{state.error}<div className="technique-row"><button type="button" onClick={retry}>Повторить чтение</button>
          {editorId && <button type="button" onClick={() => setOverlay({ kind: 'reload' })}>Переоткрыть памятку</button>}</div></div>}

        {exportNotice && <p className="technique-muted technique-export-notice" role="status">{exportNotice}</p>}
        {editorId && draft ? <>
          <div className="technique-scroll technique-editor" data-testid="technique-editor">
            <Field label="Название" value={draft.title} onChange={title => setDraft({ ...draft, title })} maxLength={100} testId="technique-title" />
            <div className="technique-row"><button type="button" className="technique-text-button" onClick={() => setMetadata(!metadata)}>{metadata ? 'Скрыть описание' : 'Добавить описание'}</button></div>
            {metadata && <div className="technique-fields">
              <Field label="Лук или контекст" value={draft.context} onChange={context => setDraft({ ...draft, context })} maxLength={200} />
              <Field label="Описание памятки" value={draft.description} onChange={description => setDraft({ ...draft, description })} maxLength={4000} multiline />
              <label className="technique-check"><input type="checkbox" checked={draft.discussed !== null} onChange={event => {
                const now = new Date(); const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
                setDraft({ ...draft, discussed: event.target.checked ? date : null });
              }} />Обсуждал с тренером сегодня</label>
              <Field label="Изменения версии" value={draft.change} onChange={change => setDraft({ ...draft, change })} maxLength={1000} multiline />
            </div>}
            <TechniqueTreeEditor text={draft} onChange={setDraft} />
          </div>
          <footer className="technique-footer"><span className="technique-muted" role="status" data-testid="technique-save-status">{status}</span>
            <button type="button" className="primary" disabled={!draft.title.trim()} data-testid="technique-publish" onClick={publish}>Сохранить версию</button></footer>
        </> : reading || ownFocus ? <div className="technique-scroll technique-reader" data-testid="technique-reader">
          <div className="technique-reader-heading"><h1>{text?.title ?? 'Мой фокус'}</h1>{reading && <button type="button" className="technique-version-chip" disabled={!reading.documentId}
            onClick={() => reading.documentId && setOverlay({ kind: 'versions', documentId: reading.documentId })}>Версия {reading.version.number}{reading.documentId ? ' ▾' : ''}</button>}</div>
          {previousVersion && <button type="button" className="technique-outline-button" onClick={() => setOverlay({ kind: 'changes' })}>Что добавилось в версии</button>}
          {text?.context.trim() && <p className="technique-muted">{text.context}</p>}
          {text?.discussed && <p className="technique-muted">Обсуждал с тренером: {text.discussed} · личная отметка</p>}
          {text?.change.trim() && <p>{text.change}</p>}
          {text?.description.trim() && <p className="technique-preserve">{text.description}</p>}
          {text && <>
            <button type="button" className="technique-chip" aria-pressed={compact} onClick={() => setCompact(!compact)}>На тренировке · кратко</button>
            {text.phases.map((phase, i) => (!compact || i === phaseIndex) && <section key={phase.id} className="technique-reading-phase">
              <h3>{i + 1}. {phase.title.trim()}</h3>
              {!compact && phase.question?.trim() && <p className="technique-muted">Обсудить: {phase.question}</p>}
              {phase.steps.map((step, j) => (!compact || step.visible) && <div className={`technique-reading-step${compact ? ' is-compact' : ''}`} key={step.id}>
                {(step.short.trim() || !compact) && <h4>{i + 1}.{j + 1} {step.short.trim() || `Пункт ${j + 1}`}</h4>}
                {!compact && <>{techniqueSubpoints(step, i + 1, j + 1).map((line, index) => <p key={index}>{line}</p>)}{step.question.trim() && <p className="technique-muted">Обсудить: {step.question}</p>}</>}
              </div>)}
            </section>)}
            {compact && <div className="technique-row"><button type="button" className="technique-text-button" disabled={phaseIndex <= 0} onClick={() => setPhaseIndex(phaseIndex - 1)}>Назад по фазам</button>
              <button type="button" className="technique-text-button" disabled={phaseIndex >= text.phases.length - 1} onClick={() => setPhaseIndex(phaseIndex + 1)}>Следующая фаза</button></div>}
          </>}
          {ownFocus && !readOnly && <Field label="Фокус занятия" value={ownText} onChange={setOwnText} maxLength={4000} multiline testId="technique-focus-1" />}
          {(!ownFocus || readOnly) && focusItems.length > 0 && <section className="technique-selected-focus"><strong>Фокус занятия</strong>{focusItems.map(item => <p key={item.key}>{item.text}</p>)}</section>}
          {!readOnly && onSelect && text && <button type="button" className="technique-outline-button" data-testid="technique-select-focus" onClick={() => setOverlay({ kind: 'focus' })}>Выбрать фокус тренировки{focusItems.length ? ` · ${focusItems.length}` : ''}</button>}
          {applyingError && <p className="technique-error" role="alert">{applyingError}</p>}
          {!readOnly && onSelect && <button type="button" className="primary" data-testid="technique-apply" onClick={apply}>Использовать на тренировке</button>}
          {reading?.documentId && !library?.documents.find(item => item.id === reading.documentId)?.archived && <button type="button" className="technique-text-button" onClick={async () => {
            if (!libraryRef.current || !text) return;
            try {
              const result = publishTechnique(libraryRef.current, reading.documentId!, { ...text, discussed: null, change: `Возврат к версии ${reading.version.number}` });
              if (await commit(result.library)) setReading(null);
            } catch (error) { setState(previous => ({ ...previous, error: error instanceof Error ? error.message : 'Не удалось восстановить версию.' })); }
          }}>Создать новую версию из этой</button>}
        </div> : <div className="technique-scroll technique-library" data-testid="technique-library">
          <div className="technique-library-actions"><button type="button" className="primary" disabled={!library} data-testid="technique-create" onClick={() => create()}>＋ Создать</button>
            <details className="technique-import"><summary>Импорт</summary><div className="technique-menu"><button type="button" disabled={!library} onClick={() => importInput.current?.click()}>Из JSON / TXT</button><button type="button" disabled={!library} onClick={() => openPaste(false)}>Вставить текст</button></div></details></div>
          {!readOnly && onSelect && <button type="button" className="technique-text-button" onClick={() => { setOwnFocus(true); setOwnText(initial?.versionId === null ? initialTechniqueFocus(initial).map(item => item.text).join('\n').slice(0, 4000) : ''); setFocusItems([]); }}>Свой фокус без памятки</button>}
          <button type="button" className="technique-chip" aria-pressed={archives} onClick={() => setArchives(!archives)}>Архив памяток</button>
          {library && library.documents.filter(document => document.archived === archives).length === 0 && <p className="technique-empty">{archives ? 'В архиве пока нет памяток' : 'Создай памятку или импортируй свой алгоритм'}</p>}
          {library?.documents.filter(document => document.archived === archives).sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || b.updatedAtMs - a.updatedAtMs).map(document => {
            const version = latestTechnique(document), payload = version?.payload ?? document.draft;
            return <article className="technique-card technique-library-card" key={document.id}>
              <button type="button" className="technique-open-document" data-testid={version ? `technique-read-${document.id}` : `technique-draft-${document.id}`} onClick={() => {
                if (version) read(document.id, version); else if (!document.archived) openEditor(document);
              }} disabled={document.archived && !version}>
                <NotesIcon /><span><strong>{payload.title || 'Без названия'}</strong><small>{document.isPrimary ? 'Основная · ' : ''}{version ? `v${version.number}` : 'Черновик'} · {payload.phases.length} фаз · {payload.phases.reduce((count, phase) => count + phase.steps.length, 0)} пунктов</small>{payload.context.trim() && <small>{payload.context}</small>}</span>
              </button>
              <details className="technique-document-menu"><summary aria-label={`Действия памятки ${payload.title}`}>⋮</summary><div className="technique-menu">
                {!archives && <><button type="button" data-testid={`technique-edit-${document.id}`} onClick={() => openEditor(document)}>Редактировать</button>
                  <button type="button" onClick={() => create({ ...payload, title: `${payload.title} — копия`.slice(0, 100) })}>Дублировать</button>
                  {version && <button type="button" onClick={() => mutate(value => primaryTechnique(value, document.id))}>Сделать основной</button>}</>}
                <button type="button" onClick={() => mutate(value => archiveTechnique(value, document.id, !archives))}>{archives ? 'Восстановить' : 'Архивировать'}</button>
                {document.versions.length > 0 && <button type="button" onClick={() => setOverlay({ kind: 'versions', documentId: document.id })}>История версий</button>}
                <button type="button" onClick={() => setOverlay({ kind: 'export', text: payload })}>Экспорт</button>
              </div></details>
            </article>;
          })}
        </div>}
        {!editorId && !reading && !ownFocus && <TechniqueDisplayControls />}
        <input ref={importInput} type="file" accept=".json,.txt,application/json,text/plain" hidden onChange={event => { const file = event.target.files?.[0]; if (file) void importFile(file); event.target.value = ''; }} />
      </div>
    </dialog>

    {overlay && <Sheet label={overlay.kind === 'focus' ? 'Фокус тренировки' : 'Памятка'} onBack={() => { if (!exportBusy) setOverlay(null); }}>
      {overlay.kind === 'help' && <><h2>Моя техника</h2><p>Личные памятки для работы с тренером. Черновик сохраняется автоматически, а сохранённые версии остаются в истории тренировок.</p></>}
      {overlay.kind === 'reload' && <><h2>Переоткрыть памятку?</h2><p>Несохранённые изменения в редакторе будут заменены последним черновиком из библиотеки. При необходимости сначала экспортируй свой текст.</p>
        <div className="technique-confirm-actions"><button type="button" className="technique-text-button" onClick={() => setOverlay(null)}>Отмена</button>
          <button type="button" className="technique-text-button" onClick={() => {
            const next = readLibrary(); libraryRef.current = next.library; setState(next);
            const document = next.library?.documents.find(item => item.id === editorId);
            if (document && !document.archived) { openEditor(document); setOverlay(null); }
            else if (next.library) { setEditorId(null); setDraft(null); setOverlay(null); }
          }}>Переоткрыть</button></div></>}
      {overlay.kind === 'export' && <><h2>Экспорт памятки</h2>
        <button type="button" className="technique-selector" data-testid="technique-export-pdf" disabled={exportBusy} onClick={() => exportMemo('pdf')}>PDF · полная расшифровка</button>
        <button type="button" className="technique-selector" data-testid="technique-export-json" disabled={exportBusy} onClick={() => exportMemo('json')}>JSON · все поля</button>
        <button type="button" className="technique-selector" data-testid="technique-export-txt" disabled={exportBusy} onClick={() => exportMemo('txt')}>TXT · нумерованный алгоритм</button>
        {exportBusy && <p role="status" className="technique-muted">Готовим файл…</p>}
        {exportError && <p role="alert" className="technique-error">{exportError}</p>}
      </>}
      {overlay.kind === 'focus' && text && <><h2>Фокус тренировки</h2><p className="technique-muted">Выбери пункты или подпункты. На мишени будет только выбранный текст, без дочерних пунктов.</p>
        <div className="technique-focus-options">{techniqueFocusChoices(text).map(choice => <label key={choice.key} className="technique-focus-option" style={{ marginInlineStart: Math.min(4, choice.number.split('.').length - 2) * 11 }}>
          <input type="checkbox" checked={focusItems.some(item => item.key === choice.key)} onChange={() => setFocusItems(items => toggleTechniqueFocus(items, choice))} />
          <span><small>{choice.number}</small> {choice.text}</span></label>)}
          {focusItems.filter(item => item.key.startsWith('legacy-')).map(item => <label key={item.key} className="technique-focus-option"><input type="checkbox" checked onChange={() => setFocusItems(items => items.filter(other => other.key !== item.key))}/><span>{item.text}</span></label>)}
        </div><button type="button" className="technique-text-button" onClick={() => setFocusItems([])}>Снять всё</button>
        {applyingError && <p className="technique-error" role="alert">{applyingError}</p>}
        <button type="button" className="primary" data-testid="technique-focus-confirm" onClick={apply}>Применить фокус{focusItems.length ? ` · ${focusItems.length}` : ''}</button></>}
      {overlay.kind === 'changes' && text && previousVersion && <><h2>Что добавилось</h2><p className="technique-muted">По сравнению с версией {previousVersion.number}. Перестановка существующих пунктов не считается добавлением.</p>
        {addedTechniqueNodes(text, previousVersion.payload).length ? addedTechniqueNodes(text, previousVersion.payload).map(row => <p className="technique-change-row" key={row.node.id}>{row.number} · {row.node.text}</p>) : <p>Новых пунктов нет.</p>}</>}
      {overlay.kind === 'versions' && <><h2>История версий</h2>{library?.documents.find(document => document.id === overlay.documentId)?.versions.slice().sort((a, b) => b.number - a.number).map(version =>
        <button type="button" className="technique-selector" key={version.id} onClick={() => read(overlay.documentId, version)}>Версия {version.number}<small>{new Date(version.createdAtMs).toLocaleDateString('ru-RU')}</small></button>)}</>}
      {overlay.kind === 'paste' && <><h2>{overlay.append ? 'Вставить алгоритм' : 'Импорт памятки'}</h2><p className="technique-muted">{overlay.append ? 'Пункты разделяй пустой строкой или нумерацией. Для фаз напиши ## Название. Добавим к памятке, сохранив прежние пункты.' : 'Вставь JSON памятки или текст алгоритма. Для фаз напиши ## Название.'}</p>
        <button type="button" className="technique-outline-button" onClick={copyImportPrompt}>Скопировать промпт для GPT</button>
        {promptNotice && <p role="status" className="technique-muted">{promptNotice}</p>}
        {promptNotice.startsWith('Не удалось') && <textarea readOnly value={TECHNIQUE_IMPORT_PROMPT} rows={5} aria-label="Промпт для GPT" />}
        <Field label="Текст алгоритма" value={paste} onChange={setPaste} maxLength={MAX_TECHNIQUE_TEXT} multiline testId="technique-paste-text" />
        {pasteError && <p className="technique-error" role="alert">{pasteError}</p>}<button type="button" className="primary" disabled={!paste.trim()} data-testid="technique-paste-apply" onClick={() => importPaste(overlay.append)}>{overlay.append ? 'Добавить пункты' : 'Импортировать'}</button></>}

    </Sheet>}
  </>;
}
