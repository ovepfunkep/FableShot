import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { AIM_SPEED_SETTING, DEFAULT_PREFERENCES, formatAverage, loadPreferences, savePreferences } from '../src/preferences.ts';
import { statisticVisible } from '../src/statistics-visibility.ts';
import { ACCENT_PRESETS, isThemeAccent, resolveThemeAccent, resolveThemeAppearance, themeAccentProperties } from '../src/web-theme.ts';

const key = 'app.fableshot.training-preferences.v1';

test('aim speed preserves old settings and validates the supported slider range', t => {
  const entries = storage(t);
  assert.equal(loadPreferences().aimSpeedPercent ?? AIM_SPEED_SETTING.default, 40);
  for (const aimSpeedPercent of [20, 70, 100, 150]) {
    savePreferences({ ...DEFAULT_PREFERENCES, aimSpeedPercent });
    assert.equal(loadPreferences().aimSpeedPercent, aimSpeedPercent);
  }
  const saved = entries.get(key);
  for (const aimSpeedPercent of [0, 151, 70.5, NaN, '70']) {
    assert.throws(() => savePreferences({ ...DEFAULT_PREFERENCES, aimSpeedPercent } as never));
    assert.equal(entries.get(key), saved);
  }
});

test('lock-screen setting is optional for existing diaries and validates explicit overrides', t => {
  storage(t);
  for (const trainingOnLockScreen of [true, false]) {
    savePreferences({ ...DEFAULT_PREFERENCES, trainingOnLockScreen });
    assert.equal(loadPreferences().trainingOnLockScreen, trainingOnLockScreen);
  }
  assert.throws(() => savePreferences({ ...DEFAULT_PREFERENCES, trainingOnLockScreen: 'yes' } as never));
});
function storage(t: TestContext, raw: string | null = null, fail = false) {
  const entries = new Map<string, string>();
  if (raw !== null) entries.set(key, raw);
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (name: string) => entries.get(name) ?? null,
    setItem: (name: string, value: string) => { if (fail) throw new DOMException('Full', 'QuotaExceededError'); entries.set(name, value); },
  } });
  t.after(() => previous ? Object.defineProperty(globalThis, 'localStorage', previous) : Reflect.deleteProperty(globalThis, 'localStorage'));
  return entries;
}

test('uses Android defaults and persists explicit display choices separately from the diary', t => {
  const entries = storage(t);
  assert.deepEqual(loadPreferences(), { hideScores: false, averageHundredths: false, animations: true, haptics: false, keepAwake: true });
  const next = { ...DEFAULT_PREFERENCES, hideScores: true, averageHundredths: true, animations: false };
  savePreferences(next);
  assert.deepEqual(loadPreferences(), next);
  assert.equal(entries.size, 1);
});

test('corrupt preferences cannot be silently overwritten', t => {
  const entries = storage(t, '{broken');
  assert.throws(loadPreferences, /прочитать/);
  assert.throws(() => savePreferences(DEFAULT_PREFERENCES));
  assert.equal(entries.get(key), '{broken');
});

test('invalid flags and quota failure retain the previous settings', t => {
  const raw = JSON.stringify({ version: 1, preferences: DEFAULT_PREFERENCES });
  const entries = storage(t, raw, true);
  assert.throws(() => savePreferences({ ...DEFAULT_PREFERENCES, hideScores: 'yes' } as never));
  assert.throws(() => savePreferences({ ...DEFAULT_PREFERENCES, hideScores: true }), /Full/);
  assert.equal(entries.get(key), raw);
});

test('average rounding follows the one/two decimal preference, including empty results', () => {
  assert.equal(formatAverage(25 / 3, false), '8,3');
  assert.equal(formatAverage(25 / 3, true), '8,33');
  assert.equal(formatAverage(10, true), '10,00');
  assert.equal(formatAverage(0, false), '0,0');
  assert.equal(formatAverage(null, true), '—');
});

test('statistics choices persist without affecting other preferences and default to visible', t => {
  storage(t);
  assert.equal(statisticVisible(loadPreferences(), 'norms'), true);
  const next = { ...DEFAULT_PREFERENCES, disabledStatistics: ['norms', 'average', 'records'] as const };
  savePreferences({ ...next, disabledStatistics: [...next.disabledStatistics] });
  assert.equal(statisticVisible(loadPreferences(), 'norms'), false);
  assert.equal(statisticVisible(loadPreferences(), 'result'), true);
  assert.equal(loadPreferences().keepAwake, true);
});

test('unknown or duplicate statistics flags cannot overwrite saved preferences', t => {
  const raw = JSON.stringify({ version: 1, preferences: DEFAULT_PREFERENCES });
  const entries = storage(t, raw);
  for (const disabledStatistics of [['unknown'], ['norms', 'norms'], 'norms']) {
    assert.throws(() => savePreferences({ ...DEFAULT_PREFERENCES, disabledStatistics } as never));
    assert.equal(entries.get(key), raw);
  }
});

test('legacy themes resolve to accents and explicit choices survive reload', t => {
  const entries = storage(t);
  const legacy = { sport: '#c6f43d', pop: '#bc9bff', minimal: '#77baff' } as const;
  for (const themeStyle of ['sport', 'pop', 'minimal'] as const) {
    const oldPreferences = { ...DEFAULT_PREFERENCES, themeStyle, themeMode: 'system' as const, hideScores: true };
    const raw = JSON.stringify({ version: 1, preferences: oldPreferences });
    entries.set(key, raw);
    assert.equal(resolveThemeAccent(loadPreferences()), legacy[themeStyle]);
    assert.equal(entries.get(key), raw);
    for (const themeAccent of ['#BF3196', ...ACCENT_PRESETS.map(preset => preset.hex)]) {
      savePreferences({ ...loadPreferences(), themeAccent });
      assert.deepEqual(loadPreferences(), { ...oldPreferences, themeAccent });
      assert.equal(resolveThemeAccent(loadPreferences()), themeAccent.toLowerCase());
    }
    savePreferences({ ...loadPreferences(), themeAccent: '#c6f43d' });
    assert.equal(resolveThemeAccent(loadPreferences()), '#c6f43d');
  }
});

test('only full opaque HEX accents are accepted and invalid saves retain preferences', t => {
  const raw = JSON.stringify({ version: 1, preferences: { ...DEFAULT_PREFERENCES, themeAccent: '#012abc' } });
  const entries = storage(t, raw);
  for (const themeAccent of ['', '#abc', '#aabbccdd', '#123456\n', ' #123456', 'var(--ink)', '#12345z', null, 42]) {
    assert.equal(isThemeAccent(themeAccent), false);
    assert.throws(() => savePreferences({ ...DEFAULT_PREFERENCES, themeAccent } as never));
    assert.equal(entries.get(key), raw);
  }
  assert.equal(themeAccentProperties('var(--ink)')['--action'], '#c6f43d');
  assert.equal(resolveThemeAppearance('system', true), 'dark');
  assert.equal(resolveThemeAppearance('system', false), 'light');
  assert.equal(resolveThemeAppearance('dark', false), 'dark');
  assert.equal(resolveThemeAppearance('light', true), 'light');
});

test('every preset and representative custom accents meet WCAG AA in both appearances', () => {
  function luminance(hex: string) {
    const [r, g, b] = hex.slice(1).match(/../g)!.map(pair => {
      const srgb = Number.parseInt(pair, 16) / 255;
      return srgb <= .04045 ? srgb / 12.92 : ((srgb + .055) / 1.055) ** 2.4;
    });
    return r * .2126 + g * .7152 + b * .0722;
  }
  function assertContrast(foreground: string, background: string) {
    const colors = [luminance(foreground), luminance(background)];
    assert.ok((Math.max(...colors) + .05) / (Math.min(...colors) + .05) >= 4.5, `${foreground} on ${background}`);
  }
  for (const accent of [...ACCENT_PRESETS.map(preset => preset.hex), '#000000', '#ffffff', '#777777', '#112954', '#ec00fd', '#BF3196']) {
    const properties = themeAccentProperties(accent);
    assert.equal(properties['--action'], accent.toLowerCase());
    assertContrast(properties['--on-action'], properties['--action']);
    for (const surface of ['#f4f6f1', '#ffffff', '#e9eee3']) assertContrast(properties['--accent-light'], surface);
    for (const surface of ['#101610', '#1a231c', '#202c22']) assertContrast(properties['--accent-dark'], surface);
    assertContrast(properties['--on-accent-light'], properties['--accent-light']);
    assertContrast(properties['--on-accent-dark'], properties['--accent-dark']);
  }
});


test('fatigue warning setting defaults to enabled and validates optional boolean', t => {
  const entries = storage(t);
  savePreferences({ ...DEFAULT_PREFERENCES, fatigueWarnings: false });
  assert.equal(loadPreferences().fatigueWarnings, false);
  const raw = entries.get(key);
  assert.throws(() => savePreferences({ ...DEFAULT_PREFERENCES, fatigueWarnings: 'false' } as never));
  assert.equal(entries.get(key), raw);
  savePreferences({ ...DEFAULT_PREFERENCES });
  assert.equal(loadPreferences().fatigueWarnings, undefined);
});
