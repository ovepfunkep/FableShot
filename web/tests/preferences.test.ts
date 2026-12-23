import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { AIM_SPEED_SETTING, DEFAULT_PREFERENCES, DEFAULT_LENS_SHAFT_GUIDE, lensShaftGuideScale, validLensShaftGuide, formatAverage, loadPreferences, savePreferences } from '../src/preferences.ts';
import { achievementNoticeMode, achievementNoticePatch, achievementNoticesVisible } from '../src/preferences.ts';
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
    for (const mode of ['light', 'dark']) {
      const foreground = properties[`--accent-${mode}`];
      const [bg, surface, raised, edge] = ['app-bg', 'surface', 'raised', 'edge'].map(key => properties[`--${key}-${mode}`]);
      for (const background of [bg, surface, raised]) {
        assertContrast(foreground, background);
        const channels = (color: string) => color.slice(1).match(/../g)!.map(pair => Number.parseInt(pair, 16));
        const wash = '#' + channels(background).map((channel, index) =>
          Math.round(channel + (channels(foreground)[index] - channel) * .08).toString(16).padStart(2, '0')).join('');
        assertContrast(foreground, wash);
      }
      if (mode === 'light') {
        assert.equal(surface, '#ffffff');
        assert.ok(luminance(surface) > luminance(bg) && luminance(bg) > luminance(raised) && luminance(raised) > luminance(edge));
      } else {
        assert.ok(luminance(bg) < luminance(surface) && luminance(surface) < luminance(raised) && luminance(raised) < luminance(edge));
      }
    }
    assertContrast(properties['--on-accent-light'], properties['--accent-light']);
    assertContrast(properties['--on-accent-dark'], properties['--accent-dark']);
  }
});


test('lavender backgrounds and borders replace the lime undertone in both appearances', () => {
  const lime = themeAccentProperties(ACCENT_PRESETS[0].hex);
  const lavender = themeAccentProperties(ACCENT_PRESETS[4].hex);
  for (const mode of ['light', 'dark']) {
    for (const role of ['app-bg', 'raised', 'edge']) {
      assert.notEqual(lavender[`--${role}-${mode}`], lime[`--${role}-${mode}`]);
      const [, red, green, blue] = lavender[`--${role}-${mode}`].match(/^#(..)(..)(..)$/)!;
      assert.ok(blue > red && red > green, `${role} ${mode}: ${red}, ${green}, ${blue}`);
    }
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

test('visual shaft guide is optional and computes exact scale independently of scoring', () => {
  assert.equal(lensShaftGuideScale(), 1);
  const distance = { ...DEFAULT_LENS_SHAFT_GUIDE, enabled: true };
  assert.equal(lensShaftGuideScale(distance), 1.8);
  const manual = { ...distance, mode: 'manual' as const, manualPercent: 325 };
  assert.equal(lensShaftGuideScale(manual), 3.25);
  assert.equal(lensShaftGuideScale({ ...manual, enabled: false }), 1);
  assert.equal(lensShaftGuideScale({ ...distance, actualDistanceMeters: 7.5, simulatedDistanceMeters: 18 }), 2.4);
  for (const invalid of [null, {}, { ...distance, actualDistanceMeters: 0 },
    { ...distance, simulatedDistanceMeters: Infinity }, { ...distance, simulatedDistanceMeters: 9 },
    { ...distance, simulatedDistanceMeters: 51 }, { ...manual, manualPercent: 501 },
    { ...manual, manualPercent: 99 }, { ...manual, manualPercent: 180.5 }]) {
    assert.equal(validLensShaftGuide(invalid), false);
    assert.equal(lensShaftGuideScale(invalid as never), 1);
  }
});

test('achievement notice modes round-trip legacy storage and defer throughout training input', t => {
  storage(t);
  const old = { ...DEFAULT_PREFERENCES, showAchievementsDuringInput: false };
  savePreferences(old);
  assert.equal(achievementNoticeMode(loadPreferences()), 'deferred');
  assert.equal(achievementNoticeMode(DEFAULT_PREFERENCES), 'immediate');
  assert.equal(achievementNoticesVisible('deferred', 'training'), false);
  assert.equal(achievementNoticesVisible('immediate', 'training'), true);
  assert.equal(achievementNoticesVisible('immediate', 'editor'), false);
  assert.equal(achievementNoticesVisible('deferred', 'report'), true);
  assert.equal(achievementNoticesVisible('off', 'report'), false);

  savePreferences({ ...loadPreferences(), ...achievementNoticePatch('off') });
  assert.equal(achievementNoticeMode(loadPreferences()), 'off');
  assert.equal(loadPreferences().showAchievementsDuringInput, false);
  for (const mode of ['immediate', 'deferred'] as const) {
    savePreferences({ ...loadPreferences(), ...achievementNoticePatch(mode) });
    assert.equal(achievementNoticeMode(loadPreferences()), mode);
  }
});

test('Orbit lights follow the accent, including grayscale and the hue wrap', () => {
  const tones = (color: string) => {
    const palette = themeAccentProperties(color);
    return ['sky', 'haze', 'daySky', 'dayHaze', 'dayAction', 'dayGlow'].map(key => palette['--orbit-' + key]);
  };
  assert.deepEqual(tones('#77baff'), ['#637fb5', '#5749bf', '#8dc7ff', '#aba0ff', '#215ae4', '#5c39d7']);
  for (const gray of ['#000000', '#808080', '#ffffff']) {
    for (const tone of tones(gray)) assert.match(tone, /^oklch\([\d.]+% 0\.0000 [\d.]+\)$/);
  }
  for (const color of ['#ff0000', '#ff0001', '#026853', '#43dda0', '#3344ff']) {
    const colors = tones(color);
    assert.equal(new Set(colors).size, colors.length);
    for (const tone of colors) assert.match(tone, /^oklch\([\d.]+% 0\.\d+ [\d.]+\)$/);
  }
});

test('training zoom controls and focus default are optional for old settings and preserve explicit choices', t => {
  storage(t);
  assert.equal(loadPreferences().showTargetZoom ?? true, true);
  assert.equal(loadPreferences().showPracticeFocus ?? true, true);
  savePreferences({ ...DEFAULT_PREFERENCES, showTargetZoom: false, showPracticeFocus: false });
  assert.equal(loadPreferences().showTargetZoom, false);
  assert.equal(loadPreferences().showPracticeFocus, false);
  savePreferences({ ...loadPreferences(), showTargetZoom: true, showPracticeFocus: true });
  assert.equal(loadPreferences().showTargetZoom, true);
  assert.equal(loadPreferences().showPracticeFocus, true);
  for (const key of ['showTargetZoom', 'showPracticeFocus']) {
    assert.throws(() => savePreferences({ ...DEFAULT_PREFERENCES, [key]: 'no' } as never));
  }
});
