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

// Interpolate both lights independently. The unwrapped angles keep the transitions
// through yellow/green and violet/red continuous for custom picker colors.
const orbitHues = [
  [0, 21, 335], [22, 52, 370], [45, 79, 392], [52, 96, 405], [70, 139, 568],
  [105, 153, 573], [145, 162, 579], [177, 185, 595], [211, 256, 648], [242, 275, 669],
  [268, 298, 612], [300, 321, 637], [330, 351, 666], [360, 381, 695],
];

function orbitPalette(base: RGB) {
  const [r, g, b] = base;
  const max = Math.max(...base);
  const range = max - Math.min(...base);
  const sector = !range ? 0 : max === r ? (g - b) / range : max === g ? 2 + (b - r) / range : 4 + (r - g) / range;
  const hue = (sector * 60 + 360) % 360;
  const index = orbitHues.findIndex(stop => stop[0] > hue);
  const left = orbitHues[index - 1], right = orbitHues[index];
  const weight = (hue - left[0]) / (right[0] - left[0]);
  const strength = Math.min(1, range * 3.1 / 255);
  const tone = (lightness: number, chroma: number, channel: 1 | 2 = 1) => {
    const angle = left[channel] + (right[channel] - left[channel]) * weight;
    return `oklch(${lightness}% ${(chroma * strength).toFixed(4)} ${angle.toFixed(2)})`;
  };
  const ice = asHex(base) === ACCENT_PRESETS[3].hex;
  return {
    '--orbit-daySky': ice ? '#8dc7ff' : tone(80, .115),
    '--orbit-dayHaze': ice ? '#aba0ff' : tone(76, .126, 2),
    '--orbit-dayBase': ice ? '#eff4ff' : tone(96.8, .019),
    '--orbit-dayInk': ice ? '#101b43' : tone(22, .056, 2),
    '--orbit-daySub': ice ? '#3e4c71' : tone(39, .05, 2),
    '--orbit-dayAction': ice ? '#215ae4' : tone(48, .183),
    '--orbit-dayGlow': ice ? '#5c39d7' : tone(46, .172, 2),
    '--orbit-sky': ice ? '#637fb5' : tone(57, .126),
    '--orbit-haze': ice ? '#5749bf' : tone(49, .159, 2),
    '--orbit-deep': ice ? '#0c1026' : tone(17, .035, 2),
    '--orbit-gleam': ice ? '#b4d7ff' : tone(86, .092),
    '--orbit-frost': ice ? '#d9ebff' : tone(93, .046),
    '--orbit-lineLight': tone(92, .05, 2),
  };
}

export function themeAccentProperties(value: string): Record<`--${string}`, string> {
  const action = resolveThemeAccent({ themeAccent: value });
  const base = rgb(action);
  function palette(appearance: ThemeAppearance) {
    // Keep the hierarchy in the neutral bases; the accent only supplies a tint.
    const dark = appearance === 'dark';
    const backgrounds = dark
      ? [mix(rgb('#050217'), base, .055), mix(rgb('#100d25'), base, .075), mix(rgb('#1c182f'), base, .10)]
      : [mix(rgb('#e9e9e9'), base, .025), white, mix(rgb('#e1e1e1'), base, .05)];
    const edge = dark ? mix(rgb('#332f48'), base, .13) : mix(rgb('#cccccc'), base, .08);
    return { backgrounds, edge };
  }
  function textAccent(appearance: ThemeAppearance, backgrounds: RGB[]) {
    const endpoint = appearance === 'light' ? black : white;
    for (let step = appearance === 'dark' ? 65 : 0; step < 100; step++) {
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
  return {
    '--action': action, '--on-action': accentForeground(action),
    ...orbitPalette(base), ...tokens('light'), ...tokens('dark'),
  };
}

export function isThemeStyle(value: unknown): value is ThemeStyle {
  return THEME_STYLES.some(style => style === value);
}

export function isThemeMode(value: unknown): value is ThemeMode {
  return THEME_MODES.some(mode => mode === value);
}
