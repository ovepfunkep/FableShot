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
  techniqueChanged, TECHNIQUE_IMPORT_PROMPT,
} from './technique.ts';
import type { TechniqueDocument, TechniqueLibrary, TechniqueSelection, TechniqueText, TechniqueVersion, TechniqueFocusItem, TechniqueNode, TechniqueTreeRow, TechniqueDrop } from './technique.ts';
import { exportDocument } from './document-export.ts';
import { TechniqueDisplayControls } from './TechniqueSettings.tsx';
import './technique.css';

type Reading = { documentId: string | null; version: TechniqueVersion; revisionId?: string };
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
  { kind: 'focus' } | { kind: 'save' } | { kind: 'archive'; documentId: string } |
  { kind: 'versions'; documentId: string } | { kind: 'reload' };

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
function defaultReading(library: TechniqueLibrary | null): Reading | null {
  const active = library?.documents.filter(item => !item.archived && item.versions.length);
  const memo = active?.find(item => item.isPrimary) ?? active?.[0];
  const version = memo ? latestTechnique(memo) : null;
  return memo && version ? { documentId: memo.id, version, revisionId: version.revisions?.at(-1)?.id } : null;
}

function sameEdition(selection: TechniqueSelection | null, version: TechniqueVersion) {
  return selection?.versionId === version.id && selection.versionNumber === version.number &&
    selection.revisionId === version.revisions?.at(-1)?.id &&
    JSON.stringify(selection.payload) === JSON.stringify(version.payload);
}

function initialReading(library: TechniqueLibrary | null, initial: TechniqueSelection | null): Reading | null {
  if (!initial) return defaultReading(library);
  if (!initial.versionId || !initial.payload || !initial.versionNumber) return null;
  const memo = library?.documents.find(item => item.versions.some(version => sameEdition(initial, version)));
  // A training use owns its payload even when the library has since changed or disappeared.
  return { documentId: memo?.id ?? null, revisionId: initial.revisionId,
    version: { id: initial.versionId, number: initial.versionNumber, createdAtMs: 0, payload: initial.payload } };
}

function Changes({ before, after }: { before: TechniqueText; after: TechniqueText }) {
  function lines(text: TechniqueText) {
    const values = new Map<string, string>([
      ['title', text.title], ['context', text.context], ['description', text.description],
      ['discussed', text.discussed ?? ''], ['change', text.change],
    ]);
    for (const { number, node } of flattenTechniqueTree(techniqueTree(text))) {
      values.set('node:' + node.id, number + ' ' + node.text + (node.visible ? '' : ' · скрыто в кратком режиме') +
        (node.question ? '\nОбсудить: ' + node.question : ''));
    }
    return values;
  }
  const old = lines(before), current = lines(after);
  const labels = new Map([['title', 'Название'], ['context', 'Контекст'], ['description', 'Описание'],
    ['discussed', 'Обсуждение'], ['change', 'Изменения версии']]);
  return <section className="technique-diff"><h3>Изменения</h3>
    {Array.from(new Set([...old.keys(), ...current.keys()])).map(key => old.get(key) !== current.get(key) &&
      <div key={key}>{labels.has(key) && <small>{labels.get(key)}</small>}
        {old.get(key) && <del>− {old.get(key)}</del>}
        {current.get(key) && <ins>+ {current.get(key)}</ins>}
      </div>)}
  </section>;
}

function History({ memo, onOpen }: { memo: TechniqueDocument; onOpen: (version: TechniqueVersion, before?: TechniqueText) => void }) {
  const versions = memo.versions.slice().sort((a, b) => b.number - a.number);
  const date = (ms: number) => new Date(ms).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
  return <><h2>История версий</h2>{versions.map((version, index) => {
    const entries = version.revisions ?? [];
    const previous = versions[index + 1]?.payload;
    return <article className="technique-history" key={version.id}>
      <button type="button" className="technique-selector" onClick={() => onOpen(version, entries.at(-2)?.payload ?? previous)}>
        Версия {version.number}<small>{date(entries.at(-1)?.createdAtMs ?? version.createdAtMs)}</small>
      </button>
      {entries.length > 1 && <details><summary>Предыдущие редакции · {entries.length - 1}</summary>
        {entries.slice(0, -1).map((entry, i) => <button key={entry.id} type="button" className="technique-selector"
          onClick={() => onOpen({ ...version, payload: entry.payload, revisions: entries.slice(0, i + 1) }, entries[i - 1]?.payload ?? previous)}>
          Редакция {i + 1}<small>{date(entry.createdAtMs)}</small>
        </button>).reverse()}
      </details>}
    </article>;
  })}</>;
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
  const [state, setState] = useState<ReturnType<typeof readLibrary>>(() => readOnly ? { library: null, error: '' } : readLibrary());
  const [collection, setCollection] = useState(false);
  const [snapshot, setSnapshot] = useState<{ origin: Reading; before?: TechniqueText } | null>(null);
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const pendingDraft = useRef(Promise.resolve(true));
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
  const memo = library?.documents.find(item => item.id === (editorId ?? reading?.documentId));
  const latest = memo ? latestTechnique(memo) : null;
  const editable = memo && !memo.archived && !snapshot && latest?.id === reading?.version.id;
  const changed = draft && (!latest || techniqueChanged(draft, latest.payload));
  const resume = memo && latest && techniqueChanged(memo.draft, latest.payload);
  const hasArchive = library?.documents.some(item => item.archived);
  const inArchive = archives && hasArchive;
  const showList = collection || (!reading && !ownFocus);
  const historyMemo = overlay?.kind === 'versions' ? library?.documents.find(item => item.id === overlay.documentId) : null;

  function lock() {
    if (saving.current) return false;
    saving.current = true;
    setBusy(true);
    return true;
  }
  function unlock() {
    saving.current = false;
    setBusy(false);
  }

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
  function queueDraft() {
    if (saving.current || !draft || !editorId) return pendingDraft.current;
    return pendingDraft.current = pendingDraft.current.then(() => saveDraft(draft));
  }
  async function saveDraft(value = draft): Promise<boolean> {
    if (!value || !editorId || !libraryRef.current) return false;
    const previous = libraryRef.current.documents.find(item => item.id === editorId)?.draft;
    if (JSON.stringify(previous) === JSON.stringify(value)) {
      return true;
    }
    try {
      checkDraftConflict(editorId);
      if (await commit(updateTechniqueDraft(libraryRef.current, editorId, value))) {
        expectedDraft.current = { documentId: editorId, raw: JSON.stringify(libraryRef.current.documents.find(item => item.id === editorId)) };
        setStatus('Черновик сохранён'); return true;
      }
    } catch (error) { setState(previous => ({ ...previous, error: error instanceof Error ? error.message : 'Не удалось сохранить черновик.' })); }
    setStatus('Черновик не сохранён. Текст остаётся в редакторе.');
    return false;
  }
  function checkDraftConflict(documentId: string) {
    const previous = libraryRef.current?.documents.find(item => item.id === documentId);
    if (expectedDraft.current?.documentId !== documentId || JSON.stringify(previous) !== expectedDraft.current.raw) {
      throw new Error('Черновик изменён в другом окне. Экспортируй свой текст и переоткрой памятку.');
    }
  }
  async function back() {
    if (exportBusy || saving.current) return;
    if (overlay) { setOverlay(null); return; }
    if (editorId && draft && lock()) {
      try {
        await pendingDraft.current;
        if (await saveDraft(draft)) {
          if (editorId !== reading?.documentId) setCollection(!!reading || ownFocus);
          setEditorId(null); setDraft(null);
        }
      } finally { unlock(); }
      return;
    }
    if (snapshot) {
      read(snapshot.origin.documentId, snapshot.origin.version);
      setOverlay({ kind: 'versions', documentId: snapshot.origin.documentId! });
      return;
    }
    if (collection && (reading || ownFocus)) { setCollection(false); return; }
    onClose();
  }
  // A pending write can still replace the stored draft after the user edits back
  // to the original text. Always compare at the front of the queue.
  useLayoutEffect(() => {
    if (!editorId || !draft) return;
    const previous = libraryRef.current?.documents.find(item => item.id === editorId)?.draft;
    if (JSON.stringify(previous) !== JSON.stringify(draft)) setStatus('Сохраняем черновик…');
    const timeout = setTimeout(queueDraft, 500);
    return () => clearTimeout(timeout);
  }, [draft, editorId]);
  useLayoutEffect(() => {
    if (!editorId || !draft) return;
    const save = () => { if (document.visibilityState === 'hidden') queueDraft(); };
    const pageHide = () => queueDraft();
    document.addEventListener('visibilitychange', save); window.addEventListener('pagehide', pageHide);
    return () => { document.removeEventListener('visibilitychange', save); window.removeEventListener('pagehide', pageHide); };
  }, [draft, editorId]);

  function retry() {
    if (saving.current) return;
    const next = readLibrary();
    libraryRef.current = next.library; setState(next);
    if (!editorId && !initial && !snapshot) setReading(defaultReading(next.library));
    if (next.library && editorId) setStatus('Библиотека прочитана. Повтори сохранение черновика.');
  }
  function openEditor(document: TechniqueDocument) {
    expectedDraft.current = { documentId: document.id, raw: JSON.stringify(document) };
    setCollection(false); setArchives(false);
    setEditorId(document.id); setDraft(upgradeTechniqueTree(document.draft)); setMetadata(false); setStatus('Черновик сохраняется автоматически');
  }
  async function create(text?: TechniqueText): Promise<boolean> {
    if (!libraryRef.current || !lock()) return false;
    try {
      const result = createTechnique(libraryRef.current, text);
      if (await commit(result.library)) { openEditor(result.library.documents.find(item => item.id === result.documentId)!); return true; }
    } catch (error) { setState(previous => ({ ...previous, error: error instanceof Error ? error.message : 'Не удалось создать памятку.' })); }
    finally { unlock(); }
    return false;
  }
  async function mutate(action: (value: TechniqueLibrary) => TechniqueLibrary) {
    if (!libraryRef.current || !lock()) return;
    try {
      const next = action(libraryRef.current);
      if (await commit(next)) {
        const current = defaultReading(next);
        if (current) read(current.documentId, current.version);
        else { setReading(null); setOwnFocus(false); setArchives(false); }
        setCollection(true);
      }
    } catch (error) { setState(previous => ({ ...previous, error: error instanceof Error ? error.message : 'Не удалось сохранить памятку.' })); }
    finally { unlock(); }
  }
  function read(documentId: string | null, version: TechniqueVersion) {
    setReading({ documentId, version, revisionId: version.revisions?.at(-1)?.id });
    setOwnFocus(false); setCompact(false); setPhaseIndex(0); setApplyingError('');
    setCollection(false); setSnapshot(null); setArchives(false);
    setFocusItems(sameEdition(initial, version) ? initialTechniqueFocus(initial) : []); setOwnText(''); setOverlay(null);
  }
  async function publish(mode: 'new' | 'update') {
    if (!draft || !changed || !editorId || !libraryRef.current || !lock()) return;
    setOverlay(null);
    try {
      await pendingDraft.current;
      checkDraftConflict(editorId);
      const document = libraryRef.current.documents.find(document => document.id === editorId);
      const previous = document ? latestTechnique(document) : null;
      const result = publishTechnique(libraryRef.current, editorId, draft, mode);
      if (result.library === libraryRef.current) return;
      if (!await commit(result.library)) {
        // A failed publish may have interrupted the debounce. Preserve the editor and try the smaller draft.
        if (await saveDraft(draft)) setState(current => ({ ...current, error: 'Версия не сохранена. Черновик сохранён.' }));
        return;
      }
      setEditorId(null); setDraft(null); read(editorId, result.version);
      const content = publicationContent(result.version.payload);
      // MIND04 requires two distinct versions. An empty scaffold can acquire its first meaningful content later.
      const alreadyPublished = previous?.revisions?.some(entry => publicationContent(entry.payload)) ?? (previous && publicationContent(previous.payload));
      if (content && (mode === 'new' || !alreadyPublished) && (!previous || content !== publicationContent(previous.payload))) {
        try { onPublication?.({ documentId: editorId, content }); }
        catch (cause) { setState(current => ({ ...current, error: `Версия опубликована. ${cause instanceof Error ? cause.message : 'Не удалось сохранить достижение.'}` })); }
      }
    } catch (error) { setState(previous => ({ ...previous, error: error instanceof Error ? error.message : 'Не удалось сохранить версию.' })); }
    finally { unlock(); }
  }

  async function restore() {
    if (!reading?.documentId || !libraryRef.current || !text || !lock()) return;
    try {
      const result = publishTechnique(libraryRef.current, reading.documentId,
        { ...text, discussed: null, change: `Возврат к версии ${reading.version.number}` }, 'restore');
      if (result.library !== libraryRef.current && await commit(result.library)) read(reading.documentId, result.version);
    } catch (error) { setState(previous => ({ ...previous, error: error instanceof Error ? error.message : 'Не удалось восстановить версию.' })); }
    finally { unlock(); }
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
    const revisionId = reading?.revisionId;
    const selection: TechniqueSelection = { versionId: reading?.version.id ?? null, title: text?.title ?? 'Мой фокус',
      versionNumber: reading?.version.number ?? null, focus1: '', focus2: '', payload: text ? structuredClone(text) : null,
      ...(revisionId ? { revisionId } : {}),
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


  return <>
    <dialog ref={modal} className="technique-window" aria-labelledby={headingId} data-testid="technique-window"
      onCancel={event => { event.preventDefault(); back(); }} onClick={event => { if (event.target === event.currentTarget) back(); }}>
      <div className="technique-screen">
        <header className="technique-header">
          <button type="button" className="icon-button" aria-label={editorId ? 'Сохранить черновик и выйти' : collection || snapshot ? 'Назад' : 'Закрыть памятки'}
            data-testid="technique-back" disabled={busy} onClick={back}><BackIcon /></button>
          <h2 id={headingId}>{editorId ? 'Моя памятка' : collection ? 'Все техники' : 'Моя техника'}</h2>
          {!editorId && !readOnly && !showList && !snapshot && <button type="button" className="icon-button" aria-label="Все техники"
            onClick={() => { setCollection(true); setArchives(false); }}><NotesIcon /></button>}
          {draft && <button type="button" className="icon-button" disabled={busy} aria-label="Импорт алгоритма" data-testid="technique-paste" onClick={() => openPaste(true)}><TransferIcon direction="in" /></button>}
          {(draft || (!showList && text)) && <button type="button" className="icon-button" disabled={busy} onClick={() => setOverlay({ kind: 'export', text: draft ?? text! })} aria-label="Экспорт памятки"><TransferIcon direction="out" /></button>}
          {!editorId && showList && !readOnly && <button type="button" className="icon-button" aria-label="О памятках" onClick={() => setOverlay({ kind: 'help' })}>ⓘ</button>}
        </header>
        {state.error && <div className="technique-error" role="alert">{state.error}<div className="technique-row"><button type="button" onClick={retry}>Повторить чтение</button>
          {editorId && <button type="button" onClick={() => setOverlay({ kind: 'reload' })}>Переоткрыть памятку</button>}</div></div>}

        {exportNotice && <p className="technique-muted technique-export-notice" role="status">{exportNotice}</p>}
        {editorId && draft ? <>
          <div className="technique-scroll technique-editor" data-testid="technique-editor" inert={busy}>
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
            <button type="button" className="primary" disabled={busy || !library || !draft.title.trim() || !changed} data-testid="technique-publish"
              onClick={() => latest ? setOverlay({ kind: 'save' }) : void publish('new')}>Сохранить</button></footer>
        </> : !showList ? <div className="technique-scroll technique-reader" data-testid="technique-reader" key={snapshot ? 'snapshot' : 'active'}>
          <div className="technique-reader-heading"><h1>{text?.title ?? 'Мой фокус'}</h1>
            {reading && (reading.documentId && !snapshot && !readOnly ?
              <button type="button" className="technique-version-chip" aria-label="История версий"
                onClick={() => setOverlay({ kind: 'versions', documentId: reading.documentId! })}>v{reading.version.number} ▾</button>
              : <small>v{reading.version.number}{snapshot && reading.version.revisions && ' · ред. ' + reading.version.revisions.length}</small>)}
          </div>
          {snapshot?.before && text && <Changes before={snapshot.before} after={text} />}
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
          {!readOnly && snapshot && memo && !memo.archived && latest && text && techniqueChanged(text, latest.payload) &&
            <button type="button" className="technique-text-button" disabled={busy} onClick={restore}>Создать новую версию из этой</button>}
        </div> : <div className="technique-scroll technique-library" data-testid="technique-library" inert={busy}>
          {!readOnly && <><div className="technique-library-actions"><button type="button" className="primary" disabled={!library || busy} data-testid="technique-create" onClick={() => create()}>＋ Создать</button>
            <details className="technique-import"><summary>Импорт</summary><div className="technique-menu"><button type="button" disabled={!library} onClick={() => importInput.current?.click()}>Из JSON / TXT</button><button type="button" disabled={!library} onClick={() => openPaste(false)}>Вставить текст</button></div></details></div>
          {onSelect && <button type="button" className="technique-text-button" onClick={() => { setCollection(false); setReading(null); setOwnFocus(true); setOwnText(initial?.versionId === null ? initialTechniqueFocus(initial).map(item => item.text).join('\n').slice(0, 4000) : ''); setFocusItems([]); }}>Свой фокус без памятки</button>}
          {hasArchive && <button type="button" className="technique-chip" aria-pressed={archives} onClick={() => setArchives(!archives)}>Архив памяток</button>}
          {library && !inArchive && !library.documents.some(item => !item.archived) && <p className="technique-empty">Создай памятку или импортируй свой алгоритм</p>}
          {library?.documents.filter(document => document.archived === !!inArchive).sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || b.updatedAtMs - a.updatedAtMs).map(document => {
            const version = latestTechnique(document), payload = version?.payload ?? document.draft;
            return <article className="technique-card technique-library-card" key={document.id}>
              <button type="button" className="technique-open-document" data-testid={version ? `technique-read-${document.id}` : `technique-draft-${document.id}`} onClick={() => {
                if (version) read(document.id, version); else if (!document.archived) openEditor(document);
              }} disabled={document.archived && !version}>
                <NotesIcon /><span><strong>{payload.title || 'Без названия'}</strong><small>{document.isPrimary ? 'Основная · ' : ''}{version ? `v${version.number}` : 'Черновик'} · {payload.phases.length} фаз · {payload.phases.reduce((count, phase) => count + phase.steps.length, 0)} пунктов</small>{payload.context.trim() && <small>{payload.context}</small>}</span>
              </button>
              <details className="technique-document-menu"><summary aria-label={`Действия памятки ${payload.title}`}>⋮</summary><div className="technique-menu">
                {!inArchive && <>
                  <button type="button" onClick={() => create({ ...payload, title: `${payload.title} — копия`.slice(0, 100) })}>Дублировать</button>
                  {version && !document.isPrimary && <button type="button" onClick={() => mutate(value => primaryTechnique(value, document.id))}>Сделать основной</button>}</>}
                {inArchive ? <button type="button" onClick={() => mutate(value => archiveTechnique(value, document.id, false))}>Восстановить</button>
                  : <button type="button" onClick={() => setOverlay({ kind: 'archive', documentId: document.id })}>Архивировать</button>}
                {inArchive && !version && <button type="button" onClick={() => setOverlay({ kind: 'export', text: payload })}>Экспорт</button>}
              </div></details>
            </article>;
          })}</>}
        </div>}
        {!editorId && !showList && editable && memo && latest && <footer className="technique-footer">
          {resume && <small className="technique-muted">Есть изменения в черновике</small>}
          <button type="button" className="primary" data-testid={`technique-edit-${memo.id}`} onClick={() => openEditor(memo)}>
            {resume ? 'Продолжить редактирование' : 'Редактировать'}
          </button>
        </footer>}
        {!editorId && (showList || readOnly) && <TechniqueDisplayControls />}
        <input ref={importInput} type="file" accept=".json,.txt,application/json,text/plain" hidden onChange={event => { const file = event.target.files?.[0]; if (file) void importFile(file); event.target.value = ''; }} />
      </div>
    </dialog>

    {overlay && <Sheet label={overlay.kind === 'focus' ? 'Фокус тренировки' : overlay.kind === 'save' ? 'Как сохранить?' : 'Памятка'} onBack={() => { if (!exportBusy && !saving.current) setOverlay(null); }}>
      {overlay.kind === 'save' && latest && <><h2>Как сохранить?</h2>
        <button type="button" className="technique-selector" onClick={() => publish('update')}>Обновить версию {latest.number}<small>Уточнение текущей техники</small></button>
        <button type="button" className="technique-selector" onClick={() => publish('new')}>Создать версию {latest.number + 1}<small>Новый этап развития техники</small></button>
      </>}
      {overlay.kind === 'archive' && <><h2>Архивировать технику?</h2><p>Версии и черновик останутся в архиве.</p>
        <button type="button" className="technique-danger" onClick={() => {
          setOverlay(null); void mutate(value => archiveTechnique(value, overlay.documentId, true));
        }}>Архивировать</button></>}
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
      {historyMemo && reading && <History memo={historyMemo} onOpen={(version, before) => {
        read(historyMemo.id, version); setSnapshot({ origin: reading, before });
      }} />}
      {overlay.kind === 'paste' && <><h2>{overlay.append ? 'Вставить алгоритм' : 'Импорт памятки'}</h2><p className="technique-muted">{overlay.append ? 'Пункты разделяй пустой строкой или нумерацией. Для фаз напиши ## Название. Добавим к памятке, сохранив прежние пункты.' : 'Вставь JSON памятки или текст алгоритма. Для фаз напиши ## Название.'}</p>
        <button type="button" className="technique-outline-button" onClick={copyImportPrompt}>Скопировать промпт для GPT</button>
        {promptNotice && <p role="status" className="technique-muted">{promptNotice}</p>}
        {promptNotice.startsWith('Не удалось') && <textarea readOnly value={TECHNIQUE_IMPORT_PROMPT} rows={5} aria-label="Промпт для GPT" />}
        <Field label="Текст алгоритма" value={paste} onChange={setPaste} maxLength={MAX_TECHNIQUE_TEXT} multiline testId="technique-paste-text" />
        {pasteError && <p className="technique-error" role="alert">{pasteError}</p>}<button type="button" className="primary" disabled={!paste.trim()} data-testid="technique-paste-apply" onClick={() => importPaste(overlay.append)}>{overlay.append ? 'Добавить пункты' : 'Импортировать'}</button></>}

    </Sheet>}
  </>;
}
