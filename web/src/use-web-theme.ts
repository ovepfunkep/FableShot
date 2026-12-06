import { useLayoutEffect, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { DEFAULT_THEME_MODE, resolveThemeAccent, resolveThemeAppearance, themeAccentProperties } from './web-theme.ts';
import type { ThemeAppearance, ThemeMode, ThemePreferences } from './web-theme.ts';

const systemScheme = '(prefers-color-scheme: dark)';

/** Apply the active palette before painting and follow OS changes in System mode. */
export function useWebTheme(preferences: ThemePreferences) {
  const { themeMode = DEFAULT_THEME_MODE } = preferences;
  const accent = resolveThemeAccent(preferences);
  useLayoutEffect(() => {
    const root = document.documentElement;
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    const previousColor = meta?.content;
    const system = themeMode === 'system' ? window.matchMedia?.(systemScheme) : undefined;

    const properties = Object.entries(themeAccentProperties(accent));
    for (const [name, value] of properties) root.style.setProperty(name, value);

    function apply() {
      root.dataset.themeMode = themeMode;
      root.dataset.themeAppearance = resolveThemeAppearance(themeMode, system?.matches ?? false);
      const background = getComputedStyle(root).getPropertyValue('--app-bg').trim();
      if (meta && background) meta.content = background;
    }

    apply();
    system?.addEventListener('change', apply);
    return () => {
      system?.removeEventListener('change', apply);
      for (const [name] of properties) root.style.removeProperty(name);
      delete root.dataset.themeMode;
      delete root.dataset.themeAppearance;
      if (meta && previousColor !== undefined) meta.content = previousColor;
    };
  }, [accent, themeMode]);
}

function subscribeToSystemTheme(notify: () => void) {
  const scheme = window.matchMedia?.(systemScheme);
  scheme?.addEventListener('change', notify);
  return () => scheme?.removeEventListener('change', notify);
}

function systemThemeIsDark() {
  return window.matchMedia?.(systemScheme).matches ?? false;
}

export function useResolvedTheme(mode: ThemeMode): ThemeAppearance {
  const dark = useSyncExternalStore(subscribeToSystemTheme, systemThemeIsDark, () => false);
  return resolveThemeAppearance(mode, dark);
}

let themeTransition: ViewTransition | undefined;

function clearThemeReveal(root: HTMLElement) {
  delete root.dataset.themeReveal;
  for (const name of ['x', 'y', 'radius']) root.style.removeProperty('--theme-reveal-' + name);
}

/** The snapshots bracket the React commit, while the preference write runs independently of the animation. */
export function revealTheme(apply: () => void, origin?: HTMLElement) {
  const root = document.documentElement;
  themeTransition?.skipTransition();
  themeTransition = undefined;
  clearThemeReveal(root);
  if (!origin || !document.startViewTransition || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    apply();
    return;
  }

  const bounds = origin.getBoundingClientRect();
  const x = bounds.left + bounds.width / 2;
  const y = bounds.top + bounds.height / 2;
  const radius = Math.hypot(Math.max(x, root.clientWidth - x), Math.max(y, root.clientHeight - y));
  root.style.setProperty('--theme-reveal-x', x + 'px');
  root.style.setProperty('--theme-reveal-y', y + 'px');
  root.style.setProperty('--theme-reveal-radius', Math.ceil(radius) + 'px');
  root.dataset.themeReveal = '';
  let applied = false;
  function commit() {
    if (applied) return;
    applied = true;
    flushSync(apply);
  }
  try {
    const transition = document.startViewTransition(commit);
    themeTransition = transition;
    void transition.ready.catch(() => {}); // The document may skip snapshots, e.g. when hidden.
    void transition.updateCallbackDone.catch(commit);
    const finish = () => {
      if (themeTransition !== transition) return;
      themeTransition = undefined;
      clearThemeReveal(root);
    };
    void transition.finished.then(finish, finish);
  } catch {
    clearThemeReveal(root);
    commit();
  }
}
