import { appStorage } from './app-storage.ts';
export type TechniqueStep = { id: string; short: string; detail: string; children: string; visible: boolean; question: string; substeps?: TechniqueStep[] };
export type TechniquePhase = { id: string; title: string; steps: TechniqueStep[]; visible?: boolean; question?: string };
/** Schema 1 is the historical Android format. Schema 2 adds recursive nodes with stable IDs. */
export type TechniqueText = {
  schema: 1 | 2; title: string; context: string; description: string; phases: TechniquePhase[];
  discussed: string | null; change: string;
};
export type TechniqueRevision = { id: string; createdAtMs: number; payload: TechniqueText };
export type TechniqueVersion = {
  id: string; number: number; createdAtMs: number; payload: TechniqueText;
  // Old libraries have a single implicit edition. Materialize it only on an explicit update.
  revisions?: TechniqueRevision[];
};
export type TechniqueDocument = {
  id: string; draft: TechniqueText; updatedAtMs: number; archived: boolean; isPrimary: boolean; versions: TechniqueVersion[];
};
export type TechniqueLibrary = { version: 1; documents: TechniqueDocument[] };
export type TechniqueSelection = {
  versionId: string | null; title: string; versionNumber: number | null; focus1: string; focus2: string; payload: TechniqueText | null;
  revisionId?: string;
  focusItems?: TechniqueFocusItem[];
};

export const TECHNIQUE_STORAGE_KEY = 'app.fableshot.techniques.v1';
export const MAX_TECHNIQUE_TEXT = 262_144;
export const MAX_TECHNIQUE_BYTES = 1_048_576;
export const MAX_TECHNIQUE_NODES = 2000;
// A defensive input bound, not a three-level UI restriction.
export const MAX_TECHNIQUE_DEPTH = 128;
const id = () => crypto.randomUUID();
const copy = <T>(value: T): T => structuredClone(value);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const str = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max;
const validId = (value: unknown): value is string => str(value, 128) && value.trim().length > 0;
const timestamp = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const positive = (value: unknown): value is number => timestamp(value) && value > 0;
const unique = (values: string[]) => new Set(values).size === values.length;

function validDate(value: unknown): boolean {
  if (value === null) return true;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function isTechniqueText(value: unknown, allowDraft = false): value is TechniqueText {
  if (!record(value) || (value.schema !== 1 && value.schema !== 2) || !str(value.title, 100) || (!allowDraft && !value.title.trim()) ||
    !str(value.context, 200) || !str(value.description, 4000) || !str(value.change, 1000) || !validDate(value.discussed) ||
    !Array.isArray(value.phases) || value.phases.length > (value.schema === 1 ? 30 : MAX_TECHNIQUE_NODES)) return false;
  const phaseIds: string[] = [];
  if (value.schema === 2) {
    const ids = new Set<string>();
    let count = 0;
    const takeId = (value: unknown) => {
      if (!validId(value) || ids.has(value) || ++count > MAX_TECHNIQUE_NODES) return false;
      ids.add(value);
      return true;
    };
    function validSteps(steps: unknown, depth: number): boolean {
      if (!Array.isArray(steps) || steps.length > MAX_TECHNIQUE_NODES || depth > MAX_TECHNIQUE_DEPTH) return false;
      return steps.every(step => record(step) && takeId(step.id) && str(step.short, 4000) &&
        step.detail === '' && step.children === '' && typeof step.visible === 'boolean' &&
        str(step.question, 1000) && validSteps(step.substeps, depth + 1));
    }
    for (const phase of value.phases) {
      if (!record(phase) || !takeId(phase.id) || !str(phase.title, 4000) ||
        typeof phase.visible !== 'boolean' || !str(phase.question, 1000) || !validSteps(phase.steps, 1)) return false;
    }
  } else {
    for (const phase of value.phases) {
      if (!record(phase) || !validId(phase.id) || !str(phase.title, 100) || !Array.isArray(phase.steps) || phase.steps.length > 50) return false;
      phaseIds.push(phase.id);
      const stepIds: string[] = [];
      for (const step of phase.steps) {
        if (!record(step) || !validId(step.id) || !str(step.short, 200) || !str(step.detail, 4000) ||
          !str(step.children, 4000) || typeof step.visible !== 'boolean' || !str(step.question, 1000)) return false;
        stepIds.push(step.id);
      }
      if (!unique(stepIds)) return false;
    }
    if (!unique(phaseIds)) return false;
  }
  try { return JSON.stringify(value).length <= MAX_TECHNIQUE_TEXT; }
  catch { return false; }
}

export function parseTechniqueText(raw: string, allowDraft = false): TechniqueText {
  if (raw.length > MAX_TECHNIQUE_TEXT) throw new Error('Памятка слишком большая.');
  let value: unknown;
  try { value = JSON.parse(raw); }
  catch (cause) { throw new Error('Не удалось прочитать JSON памятки.', { cause }); }
  if (!isTechniqueText(value, allowDraft)) throw new Error('Проверь формат памятки, длину полей и название.');
  return value;
}

export function newTechniqueStep(): TechniqueStep {
  return { id: id(), short: '', detail: '', children: '', visible: true, question: '' };
}

export function newTechniqueText(): TechniqueText {
  return { schema: 1, title: 'Новая памятка', context: '', description: '', discussed: null, change: '',
    phases: ['Подготовка', 'Выполнение', 'Завершение', 'Наблюдения'].map(title => ({ id: id(), title, steps: [] })) };
}

export type TechniqueFocusItem = { key: string; text: string };
export type TechniqueFocusChoice = TechniqueFocusItem & { number: string; parentKey?: string };
/** Focus keys are scoped to an immutable version snapshot. Legacy focus strings remain readable. */
export function techniqueFocusItems(selection: TechniqueSelection | null | undefined): TechniqueFocusItem[] {
  return selection?.focusItems ?? [selection?.focus1, selection?.focus2].flatMap((text, index) =>
    text?.trim() ? [{ key: 'legacy-' + index, text }] : []);
}
export function techniqueFocusChoices(text: TechniqueText): TechniqueFocusChoice[] {
  if (text.schema === 2) return flattenTechniqueTree(techniqueTree(text)).filter(row => row.depth > 0 && row.node.text.trim()).map(row => {
    const key = 'n/' + row.number.replaceAll('.', '/');
    return { key, number: row.number, text: row.node.text, parentKey: row.depth > 1 ? key.slice(0, key.lastIndexOf('/')) : undefined };
  });
  return text.phases.flatMap((phase, i) => phase.steps.flatMap((step, j) => {
    const key = 'p' + i + '/s' + j;
    const number = (i + 1) + '.' + (j + 1);
    return [
      ...(step.short.trim() ? [{ key, number, text: step.short }] : []),
      ...techniqueStepLines(step).map((text, k) => ({ key: key + '/c' + k, parentKey: key, number: number + '.' + (k + 1), text })),
    ];
  }));
}
export function toggleTechniqueFocus(items: TechniqueFocusItem[], choice: TechniqueFocusItem): TechniqueFocusItem[] {
  if (items.some(item => item.key === choice.key)) return items.filter(item => item.key !== choice.key);
  return [...items.filter(item => !item.key.startsWith(choice.key + '/') && !choice.key.startsWith(item.key + '/')), { key: choice.key, text: choice.text }];
}
export function initialTechniqueFocus(selection: TechniqueSelection | null): TechniqueFocusItem[] {
  const choices = selection?.payload ? techniqueFocusChoices(selection.payload) : [];
  return techniqueFocusItems(selection).map(item => {
    if (!item.key.startsWith('legacy-')) return item;
    const matches = choices.filter(choice => choice.text === item.text);
    return matches.length === 1 ? { key: matches[0].key, text: item.text } : item;
  }).filter((item, index, all) => all.findIndex(other => other.key === item.key) === index);
}

export function isTechniqueSelection(value: unknown): value is TechniqueSelection {
  if (!record(value) || !str(value.title, 100) || !value.title.trim() || !str(value.focus1, 200) || !str(value.focus2, 200)) return false;
  if (value.focusItems !== undefined && (!Array.isArray(value.focusItems) || value.focusItems.length > 1000 ||
    !value.focusItems.every(item => record(item) && str(item.key, 1024) && !!item.key && str(item.text, 4000) && !!item.text.trim()) ||
    !unique(value.focusItems.map(item => item.key)))) return false;
  if (value.versionId === null) return value.revisionId === undefined && value.versionNumber === null && value.payload === null;
  if (value.revisionId !== undefined && !validId(value.revisionId)) return false;
  return validId(value.versionId) && positive(value.versionNumber) && isTechniqueText(value.payload) && value.title === value.payload.title;
}

export function isTechniqueLibrary(value: unknown): value is TechniqueLibrary {
  if (!record(value) || value.version !== 1 || !Array.isArray(value.documents) || value.documents.length > 1000) return false;
  const ids: string[] = [];
  let primary = 0;
  for (const document of value.documents) {
    if (!record(document) || !validId(document.id) || !isTechniqueText(document.draft, true) || !timestamp(document.updatedAtMs) ||
      typeof document.archived !== 'boolean' || typeof document.isPrimary !== 'boolean' || !Array.isArray(document.versions)) return false;
    ids.push(document.id);
    const numbers: number[] = [];
    for (const version of document.versions) {
      if (!record(version) || !validId(version.id) || !positive(version.number) || !timestamp(version.createdAtMs) || !isTechniqueText(version.payload)) return false;
      ids.push(version.id);
      if (version.revisions !== undefined) {
        const entries = version.revisions;
        if (!Array.isArray(entries) || !entries.length) return false;
        for (const entry of entries) {
          if (!record(entry) || !validId(entry.id) || !timestamp(entry.createdAtMs) || !isTechniqueText(entry.payload)) return false;
          ids.push(entry.id);
        }
        if (entries[0].createdAtMs !== version.createdAtMs ||
          JSON.stringify(entries.at(-1).payload) !== JSON.stringify(version.payload)) return false;
      }
      numbers.push(version.number);
    }
    if (new Set(numbers).size !== numbers.length) return false;
    if (document.isPrimary && (document.archived || !document.versions.length || ++primary > 1)) return false;
  }
  return unique(ids);
}

export function loadTechniques(): TechniqueLibrary {
  let raw: string | null;
  try { raw = appStorage.getItem(TECHNIQUE_STORAGE_KEY); }
  catch (cause) { throw new Error('Не удалось открыть хранилище памяток. Повтори чтение.', { cause }); }
  if (raw === null) return { version: 1, documents: [] };
  let value: unknown;
  try { value = JSON.parse(raw); }
  catch (cause) { throw new Error('Не удалось прочитать памятки. Исходная запись сохранена.', { cause }); }
  if (!isTechniqueLibrary(value)) throw new Error('Неверный формат библиотеки памяток. Исходная запись сохранена.');
  return value;
}

/** A changed or unreadable stored library is never silently overwritten. */
export function saveTechniques(value: TechniqueLibrary, expected: TechniqueLibrary): void | Promise<void> {
  if (!isTechniqueLibrary(value)) throw new Error('Проверь данные памятки.');
  const current = loadTechniques();
  if (JSON.stringify(current) !== JSON.stringify(expected)) throw new Error('Памятки изменены в другом окне. Повтори чтение перед сохранением.');
  try { return appStorage.setItem(TECHNIQUE_STORAGE_KEY, JSON.stringify(value)); }
  catch (cause) { throw new Error('Не удалось сохранить памятку. Возможно, хранилище заполнено. Текст остаётся в редакторе.', { cause }); }
}

export function createTechnique(library: TechniqueLibrary, text = newTechniqueText()): { library: TechniqueLibrary; documentId: string } {
  if (!isTechniqueText(text, true)) throw new Error('Неверный формат памятки.');
  const documentId = id();
  const next = copy(library);
  next.documents.push({ id: documentId, draft: { ...copy(text), discussed: null }, updatedAtMs: Date.now(), archived: false, isPrimary: false, versions: [] });
  return { library: next, documentId };
}

function writableDocument(library: TechniqueLibrary, documentId: string): TechniqueDocument {
  const document = library.documents.find(item => item.id === documentId);
  if (!document || document.archived) throw new Error('Памятка недоступна для редактирования.');
  return document;
}

export function updateTechniqueDraft(library: TechniqueLibrary, documentId: string, text: TechniqueText): TechniqueLibrary {
  if (!isTechniqueText(text, true)) throw new Error('Проверь длину полей памятки.');
  const next = copy(library);
  const document = writableDocument(next, documentId);
  document.draft = copy(text);
  document.updatedAtMs = Date.now();
  return next;
}

export function techniqueChanged(text: TechniqueText, previous: TechniqueText): boolean {
  // Publication clears these two annotations in the working draft.
  return text.title !== previous.title || text.context !== previous.context || text.description !== previous.description ||
    (!!text.change && text.change !== previous.change) || (text.discussed !== null && text.discussed !== previous.discussed) ||
    JSON.stringify(techniqueTree(text)) !== JSON.stringify(techniqueTree(previous));
}

export function publishTechnique(library: TechniqueLibrary, documentId: string, text: TechniqueText,
  mode: 'new' | 'update' | 'restore' = 'new'): { library: TechniqueLibrary; version: TechniqueVersion } {
  if (!isTechniqueText(text)) throw new Error('Укажи название памятки и проверь длину полей.');
  const next = copy(library);
  const document = writableDocument(next, documentId);
  const latest = latestTechnique(document);
  if (latest && !techniqueChanged(text, latest.payload)) return { library, version: copy(latest) };
  const revision = { id: id(), createdAtMs: Date.now(), payload: copy(text) };
  let version: TechniqueVersion;
  if (latest && mode === 'update') {
    latest.revisions ??= [{ id: id(), createdAtMs: latest.createdAtMs, payload: latest.payload }];
    latest.revisions.push(revision);
    latest.payload = revision.payload;
    version = latest;
  } else {
    version = { id: id(), number: (latest?.number ?? 0) + 1, createdAtMs: revision.createdAtMs,
      payload: revision.payload, revisions: [revision] };
    document.versions.push(version);
  }
  if (mode !== 'restore' || !latest || !techniqueChanged(document.draft, latest.payload)) {
    document.draft = { ...copy(text), discussed: null, change: '' };
  }
  document.updatedAtMs = revision.createdAtMs;
  return { library: next, version: copy(version) };
}

export function archiveTechnique(library: TechniqueLibrary, documentId: string, archived: boolean): TechniqueLibrary {
  const next = copy(library);
  const document = next.documents.find(item => item.id === documentId);
  if (!document) throw new Error('Памятка не найдена.');
  document.archived = archived;
  if (archived) document.isPrimary = false;
  return next;
}

export function primaryTechnique(library: TechniqueLibrary, documentId: string): TechniqueLibrary {
  const next = copy(library);
  const document = writableDocument(next, documentId);
  if (!document.versions.length) throw new Error('Сначала сохрани версию памятки.');
  next.documents.forEach(item => { item.isPrimary = item.id === documentId; });
  return next;
}

export function latestTechnique(document: TechniqueDocument): TechniqueVersion | null {
  return document.versions.reduce<TechniqueVersion | null>((latest, version) => !latest || version.number > latest.number ? version : latest, null);
}

export type TechniqueNode = { id: string; text: string; visible: boolean; question: string; children: TechniqueNode[] };
export type TechniqueTreeRow = { node: TechniqueNode; parentId: string | null; ancestors: string[]; number: string; depth: number };
export type TechniqueDrop = { targetId: string; placement: 'before' | 'after' | 'inside' };

export function newTechniqueNode(text = ''): TechniqueNode {
  return { id: id(), text, visible: true, question: '', children: [] };
}
function legacyNodeId(key: string) {
  // A deterministic compact ID allows comparison with an unmodified v1 version.
  let a = 2166136261, b = 2246822519;
  for (let i = 0; i < key.length; i++) {
    a = Math.imul(a ^ key.charCodeAt(i), 16777619);
    b = Math.imul(b ^ key.charCodeAt(i), 3266489917);
  }
  return 'legacy-' + (a >>> 0).toString(16) + '-' + (b >>> 0).toString(16);
}
export function techniqueTree(text: TechniqueText): TechniqueNode[] {
  const used = new Set<string>();
  const reserved = new Set(text.phases.flatMap(phase => [phase.id, ...phase.steps.map(step => step.id)]));
  function uniqueId(preferred: string, key: string, generated = false) {
    if (!used.has(preferred) && (!generated || !reserved.has(preferred))) { used.add(preferred); return preferred; }
    let next = legacyNodeId(key), index = 0;
    while (used.has(next) || reserved.has(next)) next = legacyNodeId(key) + '-' + (++index);
    used.add(next); return next;
  }
  const stepNode = (step: TechniqueStep): TechniqueNode => ({
    id: step.id, text: step.short, visible: step.visible, question: step.question,
    children: (step.substeps ?? []).map(stepNode),
  });
  return text.phases.map((phase, i) => text.schema === 2 ? {
    id: phase.id, text: phase.title, visible: phase.visible ?? true, question: phase.question ?? '',
    children: phase.steps.map(stepNode),
  } : {
    id: uniqueId(phase.id, 'phase:' + i), text: phase.title, visible: true, question: '',
    children: phase.steps.map((step, j) => {
      const key = 'phase:' + phase.id + ':step:' + step.id;
      const nodeId = uniqueId(step.id, key + ':' + i + ':' + j);
      return { id: nodeId, text: step.short, visible: step.visible, question: step.question,
        children: techniqueStepLines(step).map((line, k) => ({
          id: uniqueId(legacyNodeId(nodeId + ':line:' + k), nodeId + ':line:' + k, true),
          text: line, visible: true, question: '', children: [],
        })) };
    }),
  });
}
export function withTechniqueTree(text: TechniqueText, tree: TechniqueNode[]): TechniqueText {
  const step = (node: TechniqueNode): TechniqueStep => ({
    id: node.id, short: node.text, detail: '', children: '', visible: node.visible,
    question: node.question, substeps: node.children.map(step),
  });
  return { ...text, schema: 2, phases: tree.map(node => ({
    id: node.id, title: node.text, visible: node.visible, question: node.question, steps: node.children.map(step),
  })) };
}
export function upgradeTechniqueTree(text: TechniqueText): TechniqueText {
  return text.schema === 2 ? copy(text) : withTechniqueTree(text, techniqueTree(text));
}
export function flattenTechniqueTree(tree: TechniqueNode[]): TechniqueTreeRow[] {
  const rows: TechniqueTreeRow[] = [];
  function visit(nodes: TechniqueNode[], ancestors: string[], prefix: string) {
    nodes.forEach((node, index) => {
      const number = prefix + (index + 1);
      rows.push({ node, parentId: ancestors.at(-1) ?? null, ancestors, number, depth: ancestors.length });
      visit(node.children, [...ancestors, node.id], number + '.');
    });
  }
  visit(tree, [], '');
  return rows;
}
function locateTechniqueNode(tree: TechniqueNode[], id: string): { siblings: TechniqueNode[]; index: number } | null {
  for (let i = 0; i < tree.length; i++) {
    if (tree[i].id === id) return { siblings: tree, index: i };
    const nested = locateTechniqueNode(tree[i].children, id);
    if (nested) return nested;
  }
  return null;
}
export function moveTechniqueNode(tree: TechniqueNode[], sourceId: string, drop: TechniqueDrop): TechniqueNode[] {
  if (sourceId === drop.targetId) return tree;
  const rows = flattenTechniqueTree(tree);
  const target = rows.find(row => row.node.id === drop.targetId);
  if (!target || target.ancestors.includes(sourceId) || !rows.some(row => row.node.id === sourceId)) return tree;
  const next = copy(tree);
  const from = locateTechniqueNode(next, sourceId)!;
  const [node] = from.siblings.splice(from.index, 1);
  const to = locateTechniqueNode(next, drop.targetId);
  if (!to) return tree;
  if (drop.placement === 'inside') to.siblings[to.index].children.push(node);
  else to.siblings.splice(to.index + (drop.placement === 'after' ? 1 : 0), 0, node);
  if (flattenTechniqueTree(next).some(row => row.depth >= MAX_TECHNIQUE_DEPTH)) return tree;
  return next;
}
export function editTechniqueNode(tree: TechniqueNode[], id: string, fields: Partial<Pick<TechniqueNode, 'text' | 'question' | 'visible'>>): TechniqueNode[] {
  const next = copy(tree);
  const found = locateTechniqueNode(next, id);
  if (!found) return tree;
  Object.assign(found.siblings[found.index], fields);
  return next;
}
export function addTechniqueNode(tree: TechniqueNode[], parentId: string | null, node = newTechniqueNode()): TechniqueNode[] {
  const next = copy(tree);
  if (parentId === null) next.push(node);
  else {
    const found = locateTechniqueNode(next, parentId);
    if (!found) return tree;
    found.siblings[found.index].children.push(node);
  }
  return next;
}
export function removeTechniqueNode(tree: TechniqueNode[], id: string): TechniqueNode[] {
  const next = copy(tree);
  const found = locateTechniqueNode(next, id);
  if (!found) return tree;
  found.siblings.splice(found.index, 1);
  return next;
}
export function insertTechniqueSiblings(tree: TechniqueNode[], id: string, nodes: TechniqueNode[]): TechniqueNode[] {
  const next = copy(tree);
  const found = locateTechniqueNode(next, id);
  if (!found) return tree;
  found.siblings.splice(found.index + 1, 0, ...nodes);
  return next;
}
export function addedTechniqueNodes(current: TechniqueText, previous: TechniqueText | null): TechniqueTreeRow[] {
  const rows = flattenTechniqueTree(techniqueTree(current)).filter(row => row.node.text.trim());
  if (!previous) return rows;
  const older = flattenTechniqueTree(techniqueTree(previous));
  const ids = new Set(older.map(row => row.node.id));
  const retained = new Set(rows.filter(row => ids.has(row.node.id)).map(row => row.node.id));
  const remaining = new Map<string, number>();
  for (const row of older) if (!retained.has(row.node.id)) {
    const key = row.node.text.trim();
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  return rows.filter(row => {
    if (ids.has(row.node.id)) return false;
    const key = row.node.text.trim(), count = remaining.get(key) ?? 0;
    if (count > 0) { remaining.set(key, count - 1); return false; }
    return true;
  });
}
export function appendTechniqueTree(base: TechniqueText, imported: TechniqueText): TechniqueText {
  const original = techniqueTree(base);
  const used = new Set(flattenTechniqueTree(original).map(row => row.node.id));
  function rekey(node: TechniqueNode): TechniqueNode {
    let nextId = node.id;
    while (used.has(nextId)) nextId = id();
    used.add(nextId);
    return { ...node, id: nextId, children: node.children.map(rekey) };
  }
  const next = withTechniqueTree(base, [...original, ...techniqueTree(imported).map(rekey)]);
  if (!isTechniqueText(next, true)) throw new Error('Вставка превышает допустимый размер памятки.');
  return next;
}

export function techniqueStepLines(step: TechniqueStep): string[] {
  return `${step.detail}\n${step.children}`.split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean);
}

export function encodeTechniqueStepLines(lines: string[]): Pick<TechniqueStep, 'detail' | 'children'> | null {
  const content = lines.map(line => line.trim()).filter(Boolean).join('\n');
  if (content.length <= 4000) return { detail: content, children: '' };
  // Keep whole lines when splitting the two fields in the v1 archive format.
  const split = content.lastIndexOf('\n', 4000);
  if (split < 0 || content.length - split - 1 > 4000) return null;
  return { detail: content.slice(0, split), children: content.slice(split + 1) };
}

export function techniqueSubpoints(step: TechniqueStep, phase: number, number: number): string[] {
  if (step.substeps) {
    const lines: string[] = [];
    function visit(nodes: TechniqueStep[], prefix: string) {
      nodes.forEach((node, i) => {
        const label = prefix + '.' + (i + 1);
        lines.push(label + ' ' + node.short + (node.question.trim() ? '\nОбсудить: ' + node.question : ''));
        visit(node.substeps ?? [], label);
      });
    }
    visit(step.substeps, phase + '.' + number);
    return lines;
  }
  return techniqueStepLines(step)
    .map((line, index) => `${phase}.${number}.${index + 1} ${line}`);
}

export const TECHNIQUE_IMPORT_PROMPT = 'Переделай мою технику под формат FableShot. Не придумывай новые технические указания, сохраняй смысл. Верни только текст: # Название, затем <!-- FableShot:2 -->, затем ## 1. Название фазы, 1.1. Пункт, 1.1.1. Подпункт, 1.1.1.1. Следующий уровень и так далее. Каждая строка — отдельный элемент, нумерация отражает вложенность. Следующая фаза начинается с ## 2. Название.';

function techniqueTreePlainText(text: TechniqueText): string {
  const lines = ['# ' + text.title, '<!-- FableShot:2 -->'];
  if (text.context.trim()) lines.push('Контекст: ' + text.context);
  if (text.description.trim()) lines.push(text.description);
  for (const row of flattenTechniqueTree(techniqueTree(text))) {
    lines.push((row.depth === 0 ? '## ' : '') + row.number + '. ' + row.node.text);
    if (row.node.question.trim()) lines.push('Уточнить с тренером: ' + row.node.question);
    if (!row.node.visible) lines.push('Не показывать в кратком режиме');
  }
  if (text.discussed) lines.push('Обсуждал с тренером: ' + text.discussed);
  if (text.change.trim()) lines.push('Изменения версии: ' + text.change);
  return lines.join('\n') + '\n';
}

function techniqueTreeFromText(raw: string, fallbackTitle: string): TechniqueText {
  const text = { ...newTechniqueText(), title: fallbackTitle };
  const roots: TechniqueNode[] = [];
  const nodes = new Map<string, TechniqueNode>();
  const description: string[] = [];
  let current: TechniqueNode | null = null;
  let field: 'text' | 'question' | 'change' = 'text';
  for (const rawLine of raw.replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.trim();
    if (!line || line === '<!-- FableShot:2 -->') continue;
    if (line.startsWith('# ') && !nodes.size) { text.title = line.slice(2).trim(); continue; }
    if (line.startsWith('Контекст: ') && !nodes.size) { text.context = line.slice(10).trim(); continue; }
    if (line.startsWith('Обсуждал с тренером: ')) { text.discussed = line.slice('Обсуждал с тренером: '.length); current = null; continue; }
    if (line.startsWith('Изменения версии: ')) { text.change = line.slice('Изменения версии: '.length); field = 'change'; current = null; continue; }
    if (field === 'change') { text.change += '\n' + line; continue; }
    const phase = /^##\s+(\d+)\.\s*(.*)$/.exec(line);
    const step = /^(\d+(?:\.\d+)+)\.\s*(.*)$/.exec(line);
    if (phase || step) {
      const match = (phase ?? step)!;
      const number = match[1];
      if (nodes.has(number)) throw new Error('В алгоритме повторяется номер ' + number + '.');
      const parentNumber = number.split('.').slice(0, -1).join('.');
      const parent = nodes.get(parentNumber);
      if (step && !parent) throw new Error('Не найден родитель пункта ' + number + '.');
      if (number.split('.').length >= MAX_TECHNIQUE_DEPTH || nodes.size >= MAX_TECHNIQUE_NODES) throw new Error('Алгоритм слишком большой.');
      current = newTechniqueNode(match[2]);
      nodes.set(number, current);
      (parent ? parent.children : roots).push(current);
      field = 'text';
    } else if (line.startsWith('Уточнить с тренером: ') && current) {
      current.question = line.slice('Уточнить с тренером: '.length); field = 'question';
    } else if (line === 'Не показывать в кратком режиме' && current) { current.visible = false; field = 'text'; }
    else if (current) { current[field === 'question' ? 'question' : 'text'] += '\n' + line; }
    else description.push(line);
  }
  text.description = description.join('\n').trim();
  const result = withTechniqueTree(text, roots);
  if (!roots.length || !isTechniqueText(result, true)) throw new Error('Проверь нумерацию и длину полей алгоритма.');
  return result;
}

export function techniquePlainText(text: TechniqueText): string {
  if (text.schema === 2) return techniqueTreePlainText(text);
  const lines = [`# ${text.title}`];
  if (text.context.trim()) lines.push(`Контекст: ${text.context}`);
  if (text.description.trim()) lines.push(text.description);
  text.phases.forEach((phase, i) => {
    lines.push('', `## ${i + 1}. ${phase.title.trim()}`);
    phase.steps.forEach((step, j) => {
      lines.push(`${i + 1}.${j + 1}. ${step.short.trim() || `Пункт ${j + 1}`}`);
      lines.push(...techniqueSubpoints(step, i + 1, j + 1).map(line => line.replace(' ', '. ')));
      if (step.question.trim()) lines.push(`Уточнить с тренером: ${step.question}`);
      if (!step.visible) lines.push('Не показывать в кратком режиме');
      lines.push('');
    });
  });
  if (text.discussed) lines.push(`Обсуждал с тренером: ${text.discussed}`);
  if (text.change.trim()) lines.push(`Изменения версии: ${text.change}`);
  return `${lines.join('\n')}\n`;
}

export function techniqueFromText(raw: string, fallbackTitle = 'Импортированная памятка'): TechniqueText {
  if (!raw.trim() || raw.length > MAX_TECHNIQUE_TEXT) throw new Error('Введи текст памятки допустимого размера.');
  if (raw.includes('<!-- FableShot:2 -->') || /^\s*\d+(?:\.\d+){3,}\.\s+/m.test(raw)) return techniqueTreeFromText(raw, fallbackTitle);
  const text = { ...newTechniqueText(), title: fallbackTitle, phases: [] as TechniquePhase[] };
  const source = raw.replace(/\r\n?/g, '\n').split('\n');
  const hasPhases = source.some(line => line.startsWith('## '));
  let phaseTitle = 'Алгоритм', explicitPhase = false, steps: TechniqueStep[] = [], lines: string[] = [], questions: string[] = [];
  let readingQuestion = false, readingChange = false, visible = true;
  const description: string[] = [], change: string[] = [];
  function flushStep() {
    const body = lines.join('\n').trim();
    lines = [];
    if (!body) return;
    const first = body.split('\n')[0];
    const short = first.length <= 200 ? first : '';
    const explanation = short ? body.slice(first.length).trim() : body;
    const split = explanation.length > 4000 ? explanation.lastIndexOf('\n', 4000) : -1;
    const detail = split >= 0 ? explanation.slice(0, split) : explanation;
    const children = split >= 0 ? explanation.slice(split + 1) : '';
    if (detail.length > 4000 || children.length > 4000) throw new Error('Пояснение и подпункты превышают допустимый объём.');
    steps.push({ ...newTechniqueStep(), short, detail, children, question: questions.join('\n').trim(), visible });
    questions = []; readingQuestion = false; visible = true;
    if (steps.length > 50) throw new Error('В фазе может быть не больше 50 пунктов.');
  }
  function flushPhase() {
    flushStep();
    if (phaseTitle.length > 100) throw new Error('Название фазы длиннее 100 знаков.');
    if (steps.length || explicitPhase) text.phases.push({ id: id(), title: phaseTitle, steps });
    if (text.phases.length > 30) throw new Error('В памятке может быть не больше 30 фаз.');
    steps = []; explicitPhase = false;
  }
  for (const line of source) {
    if (line.startsWith('## ')) {
      flushPhase(); phaseTitle = line.slice(3).trim().replace(/^\d+[.)]\s+/, ''); explicitPhase = true; readingChange = false;
    } else if (line.startsWith('# ') && !text.phases.length && !steps.length && !lines.length) text.title = line.slice(2).trim();
    else if (line.startsWith('Контекст: ') && !text.phases.length && !explicitPhase && !steps.length && !lines.length) text.context = line.slice(10).trim();
    else if (line.startsWith('Обсуждал с тренером: ')) { flushPhase(); text.discussed = line.slice('Обсуждал с тренером: '.length).trim(); }
    else if (line.startsWith('Изменения версии: ')) { flushPhase(); change.push(line.slice('Изменения версии: '.length)); readingChange = true; }
    else if (readingChange) change.push(line);
    else if (hasPhases && !text.phases.length && !explicitPhase && !steps.length && !lines.length) description.push(line);
    else if (/^\s*\d+\.\d+\.\d+\.\s+(.+)$/.test(line) && lines.length) { lines.push(line.replace(/^\s*\d+\.\d+\.\d+\.\s+/, '')); readingQuestion = false; }
    else if (/^\s*(?:\d+\.\d+\.|\d+[.)]|[-•])\s+/.test(line)) { flushStep(); lines.push(line.replace(/^\s*(?:\d+\.\d+\.|\d+[.)]|[-•])\s+/, '')); }
    else if (line.startsWith('Уточнить с тренером: ') && lines.length) { questions.push(line.slice('Уточнить с тренером: '.length)); readingQuestion = true; }
    else if (line === 'Не показывать в кратком режиме' && lines.length) { visible = false; readingQuestion = false; }
    else if (readingQuestion) questions.push(line.trim());
    else if (!line.trim()) flushStep();
    else lines.push(line.trim());
  }
  flushPhase();
  text.description = description.join('\n').trim(); text.change = change.join('\n').trim();
  if (!text.phases.length) throw new Error('В памятке нет пунктов.');
  if (!isTechniqueText(text, true)) throw new Error('Проверь длину полей и дату обсуждения памятки.');
  return text;
}

export function decodeTechnique(raw: string): TechniqueText {
  const text = raw.replace(/^\uFEFF/, '');
  if (!text.trim() || text.length > MAX_TECHNIQUE_TEXT) throw new Error('Памятка пуста или слишком большая.');
  return text.trimStart().startsWith('{') ? parseTechniqueText(text.trim(), true) : techniqueFromText(text);
}
