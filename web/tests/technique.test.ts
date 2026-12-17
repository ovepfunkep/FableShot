import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import {
  archiveTechnique, createTechnique, decodeTechnique, isTechniqueLibrary, isTechniqueSelection, isTechniqueText, latestTechnique,
  initialTechniqueFocus, techniqueFocusChoices, techniqueFocusItems, toggleTechniqueFocus,
  upgradeTechniqueTree, techniqueTree, flattenTechniqueTree, withTechniqueTree, moveTechniqueNode, addTechniqueNode, newTechniqueNode, addedTechniqueNodes,
  loadTechniques, MAX_TECHNIQUE_TEXT, newTechniqueStep, newTechniqueText, parseTechniqueText, primaryTechnique,
  publishTechnique, saveTechniques, TECHNIQUE_STORAGE_KEY, techniqueFromText, techniquePlainText, techniqueSubpoints, updateTechniqueDraft,
} from '../src/technique.ts';
import type { TechniqueLibrary, TechniqueSelection } from '../src/technique.ts';

function storage(t: TestContext, initial: string | null = null, failWrite = false) {
  const entries = new Map<string, string>();
  if (initial !== null) entries.set(TECHNIQUE_STORAGE_KEY, initial);
  const value = {
    getItem(key: string) { return entries.get(key) ?? null; },
    setItem(key: string, raw: string) { if (failWrite) throw new DOMException('Full', 'QuotaExceededError'); entries.set(key, raw); },
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { value, configurable: true });
  t.after(() => previous ? Object.defineProperty(globalThis, 'localStorage', previous) : Reflect.deleteProperty(globalThis, 'localStorage'));
  return value;
}
function authored() {
  const text = newTechniqueText();
  text.title = 'Моя памятка'; text.context = 'Классический лук'; text.description = 'Мои пояснения';
  text.phases[0].steps = [{ ...newTechniqueStep(), short: 'Проверить положение', detail: '2.5 см от края\nБез напряжения', children: 'Спокойный вдох', question: 'Уточнить высоту\nИ угол', visible: false }];
  text.discussed = '2026-11-11'; text.change = 'Проверены пояснения';
  return text;
}

test('neutral Android scaffold has four empty phases and portable schema 1', () => {
  const text = newTechniqueText();
  assert.deepEqual(text.phases.map(phase => phase.title), ['Подготовка', 'Выполнение', 'Завершение', 'Наблюдения']);
  assert.ok(text.phases.every(phase => phase.steps.length === 0));
  assert.deepEqual(parseTechniqueText(JSON.stringify(text)), text);
  const noTitle = { ...text, title: '' };
  assert.equal(isTechniqueText(noTitle), false);
  assert.equal(isTechniqueText(noTitle, true), true);
});

test('Android payload preserves all fields; rejects bad sizes, duplicate ids and invalid dates', () => {
  const text = authored();
  assert.deepEqual(decodeTechnique(`\uFEFF${JSON.stringify(text)}`), text);
  for (const invalid of [
    { ...text, schema: 2 }, { ...text, title: 'x'.repeat(101) }, { ...text, discussed: '2026-02-30' },
    { ...text, phases: [...text.phases, text.phases[0]] },
    { ...text, phases: [{ ...text.phases[0], steps: [text.phases[0].steps[0], text.phases[0].steps[0]] }] },
    { ...text, phases: [{ ...text.phases[0], steps: [{ ...text.phases[0].steps[0], detail: 'x'.repeat(4001) }] }] },
  ]) assert.equal(isTechniqueText(invalid, true), false);
  assert.throws(() => parseTechniqueText('broken'));
  assert.throws(() => decodeTechnique('x'.repeat(MAX_TECHNIQUE_TEXT + 1)));
});

test('publication freezes the payload and clears version-only metadata in the next draft', () => {
  const original = authored();
  const created = createTechnique({ version: 1, documents: [] }, original);
  assert.equal(created.library.documents[0].draft.discussed, null);
  const published = publishTechnique(created.library, created.documentId, original);
  assert.equal(published.version.number, 1);
  assert.equal(published.library.documents[0].draft.discussed, null);
  assert.equal(published.library.documents[0].draft.change, '');
  original.phases[0].steps[0].short = 'Другой фокус';
  published.version.payload.title = 'Изменённая копия результата';
  assert.equal(published.library.documents[0].versions[0].payload.title, 'Моя памятка');
  assert.equal(published.library.documents[0].versions[0].payload.phases[0].steps[0].short, 'Проверить положение');
  const updated = updateTechniqueDraft(published.library, created.documentId, original);
  const second = publishTechnique(updated, created.documentId, original);
  assert.equal(second.version.number, 2);
  assert.equal(latestTechnique(second.library.documents[0])?.number, 2);
  assert.equal(second.library.documents[0].versions[0].payload.phases[0].steps[0].short, 'Проверить положение');
  assert.equal(created.library.documents[0].versions.length, 0);
});

test('legacy versions upgrade independently, retain every edition and reject corrupt history', t => {
  const original = authored();
  const { library, documentId } = createTechnique({ version: 1, documents: [] });
  const doc = library.documents[0];
  doc.versions = [
    { id: 'existing', number: 2, createdAtMs: 20, payload: newTechniqueText() },
    { id: 'legacy', number: 7, createdAtMs: 50, payload: original },
  ];
  doc.draft = { ...original, discussed: null, change: '' };
  storage(t, JSON.stringify(library));
  const loaded = loadTechniques();
  const clean = upgradeTechniqueTree(loaded.documents[0].draft);
  assert.equal(publishTechnique(loaded, documentId, clean, 'update').library, loaded);
  const a = publishTechnique(loaded, documentId, { ...clean, title: 'A' }, 'update');
  const b = publishTechnique(a.library, documentId, { ...clean, title: 'B', phases: [] }, 'update');
  assert.equal(b.version.id, 'legacy');
  assert.equal(b.version.number, 7);
  assert.equal(b.version.createdAtMs, 50);
  assert.deepEqual(b.version.revisions!.map(item => item.payload), [original, a.version.payload, b.version.payload]);
  assert.deepEqual(b.version.revisions!.slice(0, 2), a.version.revisions);
  assert.equal(new Set(b.version.revisions!.map(item => item.id)).size, 3);
  assert.equal(publishTechnique(b.library, documentId, b.version.payload).library, b.library);
  const next = publishTechnique(b.library, documentId, { ...clean, title: 'C' });
  assert.equal(next.version.number, 8);
  assert.notEqual(next.version.id, b.version.id);
  assert.deepEqual(next.library.documents[0].versions.slice(0, 2), [doc.versions[0], b.version]);
  saveTechniques(next.library, loaded);
  assert.deepEqual(loadTechniques(), next.library);
  assert.deepEqual(loaded, library);
  const damaged = JSON.parse(JSON.stringify(b.library));
  const entries = damaged.documents[0].versions[1].revisions;
  entries[2].payload.title = 'corrupt';
  assert.equal(isTechniqueLibrary(damaged), false);
  entries[2].payload.title = 'B';
  entries[2].id = entries[0].id;
  assert.equal(isTechniqueLibrary(damaged), false);
});

test('restore and publication leave unrelated and unfinished drafts intact', () => {
  const first = createTechnique({ version: 1, documents: [] });
  const a = publishTechnique(first.library, first.documentId, authored());
  const second = createTechnique(a.library, authored());
  const b = publishTechnique(second.library, first.documentId, { ...a.version.payload, title: 'B' }, 'update');
  const pending = { ...b.version.payload, description: 'Не закончено' };
  const draft = updateTechniqueDraft(b.library, first.documentId, pending);
  const restored = publishTechnique(draft, first.documentId, a.version.payload, 'restore');
  assert.deepEqual(restored.library.documents[0].draft, pending);
  assert.deepEqual(restored.library.documents[1], second.library.documents[1]);
  assert.equal(restored.version.number, 2);
  assert.deepEqual(restored.version.payload, a.version.payload);
});

test('primary is unique, archival removes primary and keeps every saved version', () => {
  const first = createTechnique({ version: 1, documents: [] });
  assert.throws(() => primaryTechnique(first.library, first.documentId));
  const a = publishTechnique(first.library, first.documentId, authored());
  const second = createTechnique(a.library);
  const b = publishTechnique(second.library, second.documentId, newTechniqueText());
  const primary = primaryTechnique(primaryTechnique(b.library, first.documentId), second.documentId);
  assert.equal(primary.documents.filter(document => document.isPrimary).length, 1);
  const archived = archiveTechnique(primary, second.documentId, true);
  assert.equal(archived.documents[1].isPrimary, false);
  assert.equal(archived.documents[1].versions.length, 1);
  assert.throws(() => updateTechniqueDraft(archived, second.documentId, newTechniqueText()));
  assert.throws(() => publishTechnique(archived, second.documentId, newTechniqueText()));
  const restored = archiveTechnique(archived, second.documentId, false);
  assert.equal(restored.documents[1].archived, false);
  assert.equal(restored.documents[1].isPrimary, false);
});

test('TXT hierarchical round trips never multiply numbering and preserve measurements and coach notes', () => {
  const first = authored();
  assert.deepEqual(techniqueSubpoints(first.phases[0].steps[0], 1, 1), ['1.1.1 2.5 см от края', '1.1.2 Без напряжения', '1.1.3 Спокойный вдох']);
  const raw = techniquePlainText(first);
  assert.ok(raw.includes('1.1.1. 2.5 см от края'));
  const imported = techniqueFromText(raw);
  const roundtrip = techniquePlainText(imported);
  assert.equal(roundtrip, raw);
  assert.equal(techniquePlainText(techniqueFromText(roundtrip)), raw);
  const step = imported.phases[0].steps[0];
  assert.equal(step.visible, false);
  assert.equal(step.question, first.phases[0].steps[0].question);
  assert.equal(imported.context, first.context);
  assert.equal(imported.description, first.description);
  assert.equal(imported.discussed, first.discussed);
  assert.equal(imported.change, first.change);
});

test('text authoring supports headings, simple lists, empty phases and enforces phase/step limits', () => {
  const text = techniqueFromText('# Алгоритм\n## 1. Начало\n1) Первый пункт\nПояснение\n\n2) Второй пункт\n\n## 2. Завершение\n');
  assert.equal(text.title, 'Алгоритм');
  assert.deepEqual(text.phases.map(phase => phase.title), ['Начало', 'Завершение']);
  assert.equal(text.phases[0].steps[0].detail, 'Пояснение');
  assert.equal(text.phases[0].steps[1].short, 'Второй пункт');
  assert.equal(text.phases[1].steps.length, 0);
  assert.throws(() => techniqueFromText(''));
  assert.throws(() => techniqueFromText(Array.from({ length: 31 }, (_, i) => `## Фаза ${i}`).join('\n')));
  assert.throws(() => techniqueFromText(Array.from({ length: 51 }, (_, i) => `${i + 1}) Пункт`).join('\n')));
});

test('selection validates own focuses and a self-contained immutable version snapshot', () => {
  const own: TechniqueSelection = { versionId: null, title: 'Мой фокус', versionNumber: null, focus1: 'Дыхание', focus2: '', payload: null };
  assert.equal(isTechniqueSelection(own), true);
  const full: TechniqueSelection = { ...own, versionId: 'version-id', title: 'Моя памятка', versionNumber: 1, payload: authored() };
  assert.equal(isTechniqueSelection(full), true);
  assert.equal(isTechniqueSelection({ ...full, title: 'Другое название' }), false);
  assert.equal(isTechniqueSelection({ ...full, payload: null }), false);
  assert.equal(isTechniqueSelection({ ...full, versionNumber: 0 }), false);
  assert.equal(isTechniqueSelection({ ...own, focus1: 'x'.repeat(201) }), false);
  assert.equal(isTechniqueSelection({ ...own, payload: authored() }), false);
});

test('focus selection stores only explicitly selected nodes and reads old focus strings', () => {
  const payload = authored();
  const choices = techniqueFocusChoices(payload);
  const parent = choices[0], child = choices[1], other = choices[2];
  const selection: TechniqueSelection = { versionId: 'v1', title: payload.title, versionNumber: 1, focus1: parent.text, focus2: '', payload };
  assert.deepEqual(initialTechniqueFocus(selection), [{ key: parent.key, text: parent.text }]);
  assert.deepEqual(techniqueFocusItems(selection), [{ key: 'legacy-0', text: parent.text }]);
  let items = toggleTechniqueFocus([], child);
  items = toggleTechniqueFocus(items, other);
  assert.equal(items.length, 2);
  items = toggleTechniqueFocus(items, parent);
  assert.deepEqual(items, [{ key: parent.key, text: parent.text }]);
  items = toggleTechniqueFocus(items, child);
  assert.deepEqual(items, [{ key: child.key, text: child.text }]);
  assert.equal(isTechniqueSelection({ ...selection, focus1: '', focusItems: items }), true);
  assert.equal(isTechniqueSelection({ ...selection, focusItems: [...items, ...items] }), false);
  assert.deepEqual(techniqueFocusItems({ ...selection, focusItems: [] }), []);
});

test('recursive technique preserves legacy data and supports promotion and reparenting without cycles', () => {
  const old = authored(), snapshot = JSON.stringify(old);
  const upgraded = upgradeTechniqueTree(old);
  assert.equal(upgraded.schema, 2);
  assert.equal(isTechniqueText(upgraded), true);
  assert.equal(JSON.stringify(old), snapshot);
  let tree = techniqueTree(upgraded);
  const phase = tree[0], step = phase.children[0], child = step.children[0], other = tree[1];
  assert.equal(step.question, old.phases[0].steps[0].question);
  assert.equal(step.children.length, 3);
  assert.equal(moveTechniqueNode(tree, phase.id, { targetId: child.id, placement: 'inside' }), tree);
  tree = moveTechniqueNode(tree, child.id, { targetId: step.id, placement: 'after' });
  assert.equal(tree[0].children[1].id, child.id);
  tree = moveTechniqueNode(tree, phase.id, { targetId: other.id, placement: 'inside' });
  assert.equal(tree[0].children[0].id, phase.id);
  assert.equal(addedTechniqueNodes(withTechniqueTree(upgraded, tree), upgraded).length, 0);
  const fresh = newTechniqueNode('Новый пункт');
  tree = addTechniqueNode(tree, child.id, fresh);
  const version = withTechniqueTree(upgraded, tree);
  assert.deepEqual(addedTechniqueNodes(version, upgraded).map(row => row.node.text), ['Новый пункт']);
  assert.equal(isTechniqueText(version), true);
  assert.deepEqual(parseTechniqueText(JSON.stringify(version)), version);
});

test('nested TXT numbering and focus selection support more than three levels', () => {
  const text = techniqueFromText('# Алгоритм\n<!-- FableShot:2 -->\n## 1. Фаза\n1.1. Пункт\n1.1.1. Подпункт\n1.1.1.1. Глубже\n1.1.1.1.1. Ещё глубже\n');
  assert.equal(text.schema, 2);
  assert.equal(flattenTechniqueTree(techniqueTree(text)).at(-1)?.number, '1.1.1.1.1');
  assert.equal(techniquePlainText(techniqueFromText(techniquePlainText(text))), techniquePlainText(text));
  const choices = techniqueFocusChoices(text);
  const parent = choices[0], child = choices.at(-1)!;
  assert.deepEqual(toggleTechniqueFocus(toggleTechniqueFocus([], child), parent), [{ key: parent.key, text: parent.text }]);
});

test('separate library persists draft and published versions without touching the practice store', t => {
  const fake = storage(t);
  fake.setItem('app.fableshot.practice.v3', 'personal diary');
  const empty = loadTechniques();
  const created = createTechnique(empty, authored());
  const published = publishTechnique(created.library, created.documentId, authored());
  saveTechniques(published.library, empty);
  assert.deepEqual(loadTechniques(), published.library);
  assert.equal(fake.getItem('app.fableshot.practice.v3'), 'personal diary');
});

test('corrupt and inaccessible storage are explicit failures and never overwritten', t => {
  const fake = storage(t, '{bad json');
  assert.throws(() => loadTechniques(), /Исходная запись сохранена/);
  assert.throws(() => saveTechniques({ version: 1, documents: [] }, { version: 1, documents: [] }), /Исходная запись сохранена/);
  assert.equal(fake.getItem(TECHNIQUE_STORAGE_KEY), '{bad json');
  fake.setItem(TECHNIQUE_STORAGE_KEY, JSON.stringify({ version: 2, documents: [] }));
  assert.throws(() => loadTechniques(), /Неверный формат/);
  fake.getItem = () => { throw new DOMException('Denied', 'SecurityError'); };
  assert.throws(() => loadTechniques(), /Не удалось открыть хранилище/);
});

test('quota failures keep the old library; concurrent changes are never silently replaced', t => {
  const fake = storage(t);
  const old = loadTechniques();
  const first = createTechnique(old);
  saveTechniques(first.library, old);
  const second = createTechnique(old);
  assert.throws(() => saveTechniques(second.library, old), /другом окне/);
  assert.deepEqual(loadTechniques(), first.library);
  const raw = fake.getItem(TECHNIQUE_STORAGE_KEY);
  fake.setItem = () => { throw new DOMException('Full', 'QuotaExceededError'); };
  const draft = updateTechniqueDraft(first.library, first.documentId, authored());
  assert.throws(() => saveTechniques(draft, first.library), /Текст остаётся в редакторе/);
  assert.equal(fake.getItem(TECHNIQUE_STORAGE_KEY), raw);
});

test('library rejects orphan metadata and duplicate immutable version ids on read', t => {
  const fake = storage(t);
  const created = createTechnique({ version: 1, documents: [] });
  const next = publishTechnique(created.library, created.documentId, authored()).library;
  const invalid: TechniqueLibrary = structuredClone(next);
  invalid.documents[0].versions.push(structuredClone(invalid.documents[0].versions[0]));
  fake.setItem(TECHNIQUE_STORAGE_KEY, JSON.stringify(invalid));
  assert.throws(() => loadTechniques(), /Неверный формат/);
  invalid.documents[0].versions = [];
  invalid.documents[0].isPrimary = true;
  fake.setItem(TECHNIQUE_STORAGE_KEY, JSON.stringify(invalid));
  assert.throws(() => loadTechniques(), /Неверный формат/);
});
