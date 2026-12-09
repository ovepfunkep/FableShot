export const THEME_STYLES = ['sport', 'pop', 'minimal'] as const;
export const THEME_MODES = ['system', 'light', 'dark'] as const;
export type ThemeStyle = typeof THEME_STYLES[number];
export type ThemeMode = typeof THEME_MODES[number];
export type ThemeAppearance = Exclude<ThemeMode, 'system'>;
export type ThemePreferences = { themeStyle?: ThemeStyle; themeMode?: ThemeMode; themeAccent?: string };
export const DEFAULT_THEME_STYLE: ThemeStyle = 'sport';
export const DEFAULT_THEME_MODE: ThemeMode = 'system';
export const ACCENT_PRESETS = [
  { id: 'lime', name: 'Лайм', hex: '#c6f43d' },
  { id: 'emerald', name: 'Изумруд', hex: '#43dda0' },
  { id: 'turquoise', name: 'Бирюза', hex: '#43d9db' },
  { id: 'ice', name: 'Лёд', hex: '#77baff' },
  { id: 'lavender', name: 'Лаванда', hex: '#bc9bff' },
  { id: 'rose', name: 'Роза', hex: '#ff91c4' },
  { id: 'coral', name: 'Коралл', hex: '#ff937a' },
  { id: 'amber', name: 'Янтарь', hex: '#ffca62' },
] as const;
export const DEFAULT_THEME_ACCENT = ACCENT_PRESETS[0].hex;
const legacyAccents: Record<ThemeStyle, string> = {
  sport: DEFAULT_THEME_ACCENT, pop: ACCENT_PRESETS[4].hex, minimal: ACCENT_PRESETS[3].hex,
};

type RGB = readonly [number, number, number];
const black: RGB = [0, 0, 0];
const white: RGB = [255, 255, 255];

export function isThemeAccent(value: unknown): value is string {
  return typeof value === 'string' && value.length === 7 && /^#[0-9a-f]{6}$/i.test(value);
}

export function resolveThemeAccent({ themeAccent, themeStyle }: ThemePreferences): string {
  if (isThemeAccent(themeAccent)) return themeAccent.toLowerCase();
  return isThemeStyle(themeStyle) ? legacyAccents[themeStyle] : DEFAULT_THEME_ACCENT;
}

export function resolveThemeAppearance(mode: ThemeMode, systemDark: boolean): ThemeAppearance {
  return mode === 'system' ? (systemDark ? 'dark' : 'light') : mode;
}

function rgb(hex: string): RGB {
  const channel = (index: number) => Number.parseInt(hex.slice(index, index + 2), 16);
  return [channel(1), channel(3), channel(5)];
}

function mix(from: RGB, to: RGB, amount: number): RGB {
  const channel = (index: number) => Math.round(from[index] + (to[index] - from[index]) * amount);
  return [channel(0), channel(1), channel(2)];
}

function asHex(color: RGB): string {
  return `#${color.map(channel => channel.toString(16).padStart(2, '0')).join('')}`;
}

function luminance(color: RGB): number {
  const [red, green, blue] = color.map(channel => {
    const srgb = channel / 255;
    return srgb <= .04045 ? srgb / 12.92 : ((srgb + .055) / 1.055) ** 2.4;
  });
  return .2126 * red + .7152 * green + .0722 * blue;
}

function contrast(a: RGB, b: RGB): number {
  const first = luminance(a), second = luminance(b);
  return (Math.max(first, second) + .05) / (Math.min(first, second) + .05);
}

export function accentForeground(fill: string): string {
  const color = rgb(isThemeAccent(fill) ? fill : DEFAULT_THEME_ACCENT);
  return contrast(color, black) >= contrast(color, white) ? '#000000' : '#ffffff';
}

export function themeAccentProperties(value: string): Record<`--${string}`, string> {
  const action = resolveThemeAccent({ themeAccent: value });
  const base = rgb(action);
  function palette(appearance: ThemeAppearance) {
    // Keep the hierarchy in the neutral bases; the accent only supplies a tint.
    const dark = appearance === 'dark';
    const backgrounds = dark
      ? [mix(rgb('#121212'), base, .055), mix(rgb('#1b1b1b'), base, .075), mix(rgb('#242424'), base, .10)]
      : [mix(rgb('#e9e9e9'), base, .025), white, mix(rgb('#e1e1e1'), base, .05)];
    const edge = dark ? mix(rgb('#363636'), base, .13) : mix(rgb('#cccccc'), base, .08);
    return { backgrounds, edge };
  }
  function textAccent(appearance: ThemeAppearance, backgrounds: RGB[]) {
    const endpoint = appearance === 'light' ? black : white;
    for (let step = 0; step < 100; step++) {
      const candidate = mix(base, endpoint, step / 100);
      if (backgrounds.every(surface => contrast(candidate, surface) >= 4.5 && contrast(candidate, mix(surface, candidate, .08)) >= 4.55)) {
        return asHex(candidate);
      }
    }
    return asHex(endpoint);
  }
  function tokens(appearance: ThemeAppearance): Record<`--${string}`, string> {
    const { backgrounds, edge } = palette(appearance);
    const [background, surface, raised] = backgrounds.map(asHex);
    const accent = textAccent(appearance, backgrounds);
    return {
      [`--app-bg-${appearance}`]: background,
      [`--surface-${appearance}`]: surface,
      [`--raised-${appearance}`]: raised,
      [`--edge-${appearance}`]: asHex(edge),
      [`--accent-${appearance}`]: accent,
      [`--on-accent-${appearance}`]: accentForeground(accent),
    };
  }
  // Keep the original pairs for the old Sport and Pop colors; custom accents derive their own flare.
  const legacyFlare = action === ACCENT_PRESETS[0].hex ? ['#c6f43d', '#26cb8b']
    : action === ACCENT_PRESETS[4].hex ? ['#ceb1ff', '#ff91d3'] : undefined;
  return {
    '--action': action, '--on-action': accentForeground(action),
    '--home-hero-flare': legacyFlare?.[0] ?? action,
    '--home-hero-secondary': legacyFlare?.[1] ?? 'var(--home-hero-hue-shift, var(--action))',
    ...tokens('light'), ...tokens('dark'),
  };
}

export function isThemeStyle(value: unknown): value is ThemeStyle {
  return THEME_STYLES.some(style => style === value);
}

export function isThemeMode(value: unknown): value is ThemeMode {
  return THEME_MODES.some(mode => mode === value);
}
