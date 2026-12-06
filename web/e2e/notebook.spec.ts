import { readDiary } from './stored-journal.ts';
import { expect, test } from '@playwright/test';
import type { Locator } from '@playwright/test';
import { advanceSeries, appendShot, completePractice, emptyPractice } from '../src/practice.ts';

test('tapping or sliding over chart notes shows their title below the graph', async ({ page, context, browserName }) => {
  const date = '2026-11-11', now = Date.parse(date + 'T09:00:00Z');
  const longNote = `Расслабить плечи ${'Длинноезамечание'.repeat(35)}\nТехника после последней серии`;
  const firstSeries = appendShot(emptyPractice(), { code: '9', points: 9, point: { x: .15, y: 0 } });
  const practice = completePractice(appendShot(advanceSeries(firstSeries), { code: '8', points: 8, point: { x: .25, y: 0 } }), date + 'T10:00:00Z');
  const base = { localDate: date, tags: [], place: '', feeling: '', conditions: '', createdAtMs: now, updatedAtMs: now, important: true };
  const entry = { id: 'important-source', startedAt: date + 'T09:00:00Z', title: 'Проверка техники', practice,
    notes: [
      { ...base, id: 'series', seriesId: practice.rounds[0].series[0].id, body: 'Новый лук\nПодробности изменения' },
      { ...base, id: 'training', body: 'Новая стойка', createdAtMs: now + 1 },
      { ...base, id: 'last-series', seriesId: practice.rounds[0].series[1].id, body: longNote, createdAtMs: now + 2 },
      { ...base, id: 'archived', body: 'Не показывать', deletedAtMs: now + 2 },
      { ...base, id: 'ordinary', body: 'Обычная заметка', important: false },
    ] };
  const next = { id: 'next-training', startedAt: '2026-11-12T09:00:00Z', title: 'Следующая тренировка',
    practice: completePractice(appendShot(emptyPractice(), { code: '10', points: 10, point: { x: 0, y: 0 } }), '2026-11-12T10:00:00Z'),
    notes: [{ ...base, id: 'last-training', localDate: '2026-11-12', body: 'Проверить рукоятку' }] };
  await page.addInitScript(entries => localStorage.setItem('app.fableshot.practice-diary.v1', JSON.stringify({ version: 1, entries })), [entry, next]);
  const checkMarkerPositions = async (resultDots: Locator, markers: Locator) => {
    await expect(resultDots).toHaveCount(2);
    await expect(markers).toHaveCount(2);
    const firstX = Number(await resultDots.first().getAttribute('cx'));
    const lastX = Number(await resultDots.last().getAttribute('cx'));
    const firstY = Number(await resultDots.first().getAttribute('cy'));
    const lastY = Number(await resultDots.last().getAttribute('cy'));
    const firstMarker = markers.first().locator('.important-note-dot');
    const lastMarker = markers.last().locator('.important-note-dot');
    const lastMarkerX = Number(await lastMarker.getAttribute('cx'));
    const viewWidth = await lastMarker.evaluate(el => (el as SVGCircleElement).ownerSVGElement!.viewBox.baseVal.width);
    expect(Number(await firstMarker.getAttribute('cx'))).toBeCloseTo((firstX + lastX) / 2);
    expect(lastMarkerX).toBeGreaterThan(lastX);
    expect(lastMarkerX + Number(await lastMarker.getAttribute('r'))).toBeLessThan(viewWidth);
    expect(Number(await firstMarker.getAttribute('cy'))).toBeCloseTo((firstY + lastY) / 2);
    expect(Number(await lastMarker.getAttribute('cy'))).toBeCloseTo(lastY);
  };
  const touch = browserName === 'chromium' ? await context.newCDPSession(page) : null;
  const slideAcrossNote = async (resultDots: Locator, markers: Locator, noteTitle: Locator) => {
    if (!touch) return;
    const marker = markers.first().locator('.important-note-dot');
    await marker.scrollIntoViewIfNeeded();
    const first = (await resultDots.first().boundingBox())!;
    const middle = (await marker.boundingBox())!;
    const last = (await resultDots.last().boundingBox())!;
    const y = first.y + first.height / 2;
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: first.x + first.width / 2, y }] });
    try {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: middle.x + middle.width / 2, y }] });
      await expect(markers.first()).toHaveAttribute('aria-pressed', 'true');
      const line = marker.locator('xpath=ancestor::*[local-name()="svg"][1]').locator('.chart-selection-line');
      const noteX = (await marker.getAttribute('cx'))!;
      await expect(line).toHaveAttribute('x1', noteX);
      await expect(line).toHaveAttribute('x2', noteX);
      await expect(noteTitle).toContainText('Новый лук');
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: last.x + last.width / 2, y }] });
      await expect(noteTitle).toHaveCount(0);
      await expect(line).toHaveAttribute('x1', (await resultDots.last().getAttribute('cx'))!);
    } finally {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
    await markers.first().click();
    await expect(noteTitle).toContainText('Новый лук');
    const markerY = middle.y + middle.height / 2;
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: middle.x + middle.width / 2, y: markerY }] });
    try {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: last.x + last.width / 2, y: markerY }] });
      await expect(noteTitle).toHaveCount(0);
    } finally {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
    await expect(noteTitle).toHaveCount(0);
  };
  await page.goto('./');
  await page.getByTestId('nav-progress').click();
  const progressMarkers = page.getByTestId('progress-important-point');
  const progressResults = page.getByTestId('progress-result-point');
  const progressReading = page.getByTestId('progress-trend-value');
  const progressNoteTitle = page.getByTestId('progress-important-reading');
  await checkMarkerPositions(progressResults, progressMarkers);
  await expect(progressReading).toContainText('Следующая тренировка');
  await expect(progressNoteTitle).toHaveCount(0);
  await slideAcrossNote(progressResults, progressMarkers, progressNoteTitle);
  await progressMarkers.first().click();
  await expect(progressMarkers.first()).toHaveAttribute('aria-pressed', 'true');
  await expect(progressNoteTitle).toContainText('Новый лук');
  await expect(progressNoteTitle).toContainText('+2');
  const detail = page.getByRole('dialog', { name: 'Важные заметки' });
  await expect(detail).toBeHidden();
  await progressNoteTitle.click();
  await expect(detail).toContainText('Подробности изменения');
  await expect(detail).toContainText('Новая стойка');
  await expect(detail).toContainText('Расслабить плечи');
  await expect(detail).not.toContainText('Не показывать');
  await page.keyboard.press('Escape');
  await expect(detail).toBeHidden();
  await expect(progressReading).toHaveText('Новый лук · +2');
  await expect(progressNoteTitle).toContainText('Новый лук');
  await progressMarkers.last().press('Enter');
  await expect(progressMarkers.first()).toHaveAttribute('aria-pressed', 'false');
  await expect(progressNoteTitle).toContainText('Проверить рукоятку');

  await page.getByTestId('progress-trend-chart').getByRole('button', { name: /Проверка техники.*8,5/ }).press('Enter');
  await expect(progressReading).toContainText('8,5');
  await expect(progressNoteTitle).toHaveCount(0);
  await progressMarkers.first().click();
  await page.getByTestId('progress-important-toggle').click();
  await expect(progressMarkers).toHaveCount(0);
  await expect(progressNoteTitle).toHaveCount(0);
  await expect(progressReading).toContainText('8,5');
  await progressReading.getByRole('button', { name: 'Открыть тренировку' }).click();

  const seriesMarkers = page.getByTestId('series-important-point');
  const seriesResults = page.getByTestId('training-mean-point');
  const seriesValue = page.getByTestId('training-mean-value');
  const seriesNoteTitle = page.getByTestId('series-important-reading');
  await checkMarkerPositions(seriesResults, seriesMarkers);
  await expect(seriesValue).toContainText('8,0');
  await slideAcrossNote(seriesResults, seriesMarkers, seriesNoteTitle);
  await seriesMarkers.first().press('Enter');
  await expect(seriesMarkers.first()).toHaveAttribute('aria-pressed', 'true');
  await expect(seriesNoteTitle).toHaveText('Новый лук');
  await expect(detail).toBeHidden();
  await seriesNoteTitle.click();
  await expect(detail).toContainText('Новый лук');
  await expect(detail).not.toContainText('Новая стойка');
  await page.keyboard.press('Escape');
  await expect(detail).toBeHidden();
  await expect(page.locator('.training-mean-reading')).toHaveText('Новый лук');
  await seriesResults.first().click();
  await expect(seriesValue).toContainText('9,0');
  await expect(seriesNoteTitle).toHaveCount(0);
  await expect(seriesMarkers.first()).toHaveAttribute('aria-pressed', 'false');
  await page.setViewportSize({ width: 320, height: 660 });
  await page.addStyleTag({ content: 'html { font-size: 24px !important; }' });
  await seriesMarkers.last().click();
  await expect(seriesNoteTitle).toContainText('Расслабить плечи');
  await expect(seriesNoteTitle.locator('strong')).toHaveCSS('-webkit-line-clamp', '2');
  const reading = page.locator('.training-mean-reading');
  expect(await reading.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await seriesNoteTitle.press('Enter');
  await expect(detail).toContainText('Техника после последней серии');
  await page.keyboard.press('Escape');
  await page.getByTestId('series-important-toggle').click();
  await expect(seriesMarkers).toHaveCount(0);
  await expect(seriesNoteTitle).toHaveCount(0);
  await expect(seriesValue).toContainText('9,0');
  expect((await readDiary(page)).entries.find(item => item.id === entry.id)?.notes).toEqual(entry.notes);
});

test('notebook creates and deletes standalone notes while preserving hidden data after reload', async ({ page }) => {
  const now = Date.parse('2026-11-11T09:00:00Z');
  const base = { localDate: '2026-11-11', tags: ['стойка'], place: '', feeling: '', conditions: '', createdAtMs: now, updatedAtMs: now };
  const practice = completePractice(appendShot(emptyPractice(), { code: '10', points: 10, point: { x: 0, y: 0 } }), '2026-11-11T10:00:00Z');
  const diary = { version: 1, notes: [{ ...base, id: 'archived', body: 'Старая мысль', deletedAtMs: now + 1 }],
    entries: [{ id: 'source', startedAt: '2026-11-11T09:00:00Z', title: 'Урок тренера', practice,
      notes: [{ ...base, id: 'linked', body: 'Плечи спокойно' }] }] };
  await page.addInitScript(diary => {
    const key = 'app.fableshot.practice-diary.v1';
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(diary));
  }, diary);
  async function open() {
    await page.getByTestId('open-profile').click();
    await page.getByTestId('profile-notebook').click();
  }
  await page.goto('./');
  await open();
  await page.getByTestId('notebook-search').fill('#стойка');
  await expect(page.getByTestId('notebook-item')).toHaveCount(1);
  await expect(page.getByTestId('notebook-item')).toContainText('Плечи спокойно');
  const search = page.getByTestId('notebook-search');
  const filterRow = page.getByTestId('notebook-important-filter');
  const firstItem = page.getByTestId('notebook-item').first();
  const searchBox = (await search.boundingBox())!;
  const filterBox = (await filterRow.boundingBox())!;
  const itemBox = (await firstItem.boundingBox())!;
  expect(filterBox.y - searchBox.y - searchBox.height).toBeLessThan(32);
  expect(itemBox.y - filterBox.y - filterBox.height).toBeLessThan(32);
  expect(itemBox.height).toBeLessThan(180);
  await page.getByTestId('notebook-source').click();
  await expect(page.getByTestId('journal-report')).toContainText('Урок тренера');
  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  await expect(page.getByTestId('notebook-screen')).toBeVisible();
  await page.getByTestId('notebook-add').click();
  await page.getByTestId('note-body').fill('Выдох перед выстрелом');
  await page.getByTestId('note-tags').fill('дыхание');
  const important = page.getByRole('button', { name: 'Важная заметка', exact: true });
  await expect(important).toHaveAttribute('aria-pressed', 'false');
  await expect(important.locator('.important-note-glyph [fill="currentColor"]')).toHaveCount(0);
  await important.press('Space');
  await expect(important).toHaveAttribute('aria-pressed', 'true');
  await expect(important.locator('.important-note-glyph [fill="currentColor"]')).toHaveCount(1);
  const explanation = page.getByText('Связанные результаты будут отмечены лампочкой на графиках.', { exact: true });
  const help = page.getByRole('button', { name: 'Что такое важная заметка?' });
  await expect(explanation).toBeHidden();
  await help.click();
  await expect(explanation).toBeVisible();
  await expect(important).toHaveAttribute('aria-pressed', 'true');
  await help.click();
  await expect(explanation).toBeHidden();
  await page.getByTestId('note-save').click();
  await expect(page.getByTestId('diary-notes-sheet')).toHaveCount(0);
  await expect(page.getByTestId('notebook-item')).toHaveCount(2);
  const filter = page.getByRole('button', { name: 'Только важные', exact: true });
  await expect(filter).toHaveAttribute('aria-pressed', 'false');
  await filter.press('Enter');
  await expect(filter).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('notebook-item')).toHaveCount(1);
  await expect(page.getByTestId('notebook-item')).toContainText('Выдох перед выстрелом');
  await expect(page.getByTestId('notebook-item').getByRole('button', { name: /Важная заметка.*Выдох/ })).toHaveCount(1);
  await filter.click();
  await page.getByTestId('notebook-search').fill('выдох');
  await expect(page.getByTestId('notebook-search')).toHaveValue('выдох');
  const item = page.getByTestId('notebook-item');
  await expect(item).toHaveCount(1);
  await expect(item).toContainText('Выдох перед выстрелом');
  await expect(item.getByTestId('notebook-source')).toHaveCount(0);
  await item.getByRole('button').click();
  await page.getByTestId('note-delete').click();
  await page.getByTestId('note-delete-confirm').click();
  await expect(page.getByTestId('diary-notes-sheet')).toHaveCount(0);
  await expect(page.getByTestId('notebook-item')).toHaveCount(0);
  await page.reload();
  await open();
  await page.getByTestId('notebook-search').fill('выдох');
  await expect(page.getByTestId('notebook-item')).toHaveCount(0);
  const restored = await readDiary(page);
  expect(restored.entries[0].notes).toHaveLength(1);
  expect(restored.notes).toHaveLength(2);
  expect(restored.notes.find((note: { body: string }) => note.body === 'Выдох перед выстрелом').important).toBe(true);
  expect(restored.notes.find((note: { id: string }) => note.id === 'archived').deletedAtMs).toBe(now + 1);
});
