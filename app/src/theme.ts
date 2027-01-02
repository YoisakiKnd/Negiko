import { colorScheme, setColorScheme, signal, Storage } from 'nsh';

export type Palette = {
  rail: string;
  sidebar: string;
  canvas: string;
  windowBg: string;
  card: string;
  subtle: string;
  hover: string;
  activeRow: string;
  line: string;
  lineStrong: string;
  canvasTopHighlight: string;
  focusRing: string;
  ink: string;
  secondary: string;
  muted: string;
  accent: string;
  accentHover: string;
  onAccent: string;
  jade: string;
  soft: string;
  userBubble: string;
  amber: string;
  amberSoft: string;
  danger: string;
  dangerSoft: string;
  agentGlow: string;
  codeBg: string;
  codeHeaderBg: string;
  terminalBg: string;
  shadowSm: string;
  shadowMd: string;
  shadowLg: string;
};

export type ThemePresetId =
  | 'negiko-titanium'
  | 'titanium-light'
  | 'negiko-obsidian'
  | 'negiko-slate'
  | 'catppuccin-mocha'
  | 'catppuccin-latte'
  | 'tokyo-night'
  | 'rose-pine'
  | 'nord'
  | 'gruvbox-dark'
  | 'github-dark'
  | 'solarized-light';

export type ThemePreset = {
  id: ThemePresetId;
  name: string;
  kind: 'dark' | 'light';
  swatches: [string, string, string, string];
  palette: Palette;
};

const darkShadows = {
  shadowSm: '0 1px 3px rgba(0, 0, 0, 0.34)',
  shadowMd: '0 10px 28px rgba(0, 0, 0, 0.46)',
  shadowLg: '0 24px 60px rgba(0, 0, 0, 0.64)',
};

const lightShadows = {
  shadowSm: '0 1px 2px rgba(15, 23, 42, 0.06)',
  shadowMd: '0 8px 24px rgba(15, 23, 42, 0.09)',
  shadowLg: '0 20px 48px rgba(15, 23, 42, 0.15)',
};

export function contrastInkForHex(hex: string): string {
  const m = hex.trim().match(/^#([0-9a-fA-F]{6})/);
  if (!m) return '#FFFFFF';
  const r = parseInt(m[1].slice(0, 2), 16) / 255;
  const g = parseInt(m[1].slice(2, 4), 16) / 255;
  const b = parseInt(m[1].slice(4, 6), 16) / 255;
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.46 ? '#0D0F12' : '#FFFFFF';
}

export const titaniumDark: Palette = {
  rail: '#111216',
  sidebar: '#111216',
  canvas: '#17181D',
  windowBg: '#0D0F12',
  card: '#1C1E24',
  subtle: '#15161B',
  hover: '#FFFFFF0A',
  activeRow: '#FFFFFF12',
  line: '#FFFFFF0E',
  lineStrong: '#FFFFFF18',
  canvasTopHighlight: '#FFFFFF12',
  focusRing: '#E2E8F044',
  ink: '#F1F5F9',
  secondary: '#9AA3B2',
  muted: '#64748B',
  accent: '#E2E8F0',
  accentHover: '#F8FAFC',
  onAccent: '#0D0F12',
  jade: '#5EEAD4',
  soft: '#FFFFFF12',
  userBubble: '#22242C',
  amber: '#FBBF24',
  amberSoft: '#FBBF2418',
  danger: '#F87171',
  dangerSoft: '#F871711A',
  agentGlow: '#93C5FD',
  codeBg: '#131419',
  codeHeaderBg: '#181A20',
  terminalBg: '#141519',
  ...darkShadows,
};

export const titaniumLight: Palette = {
  rail: '#F3F4F7',
  sidebar: '#F3F4F7',
  canvas: '#FFFFFF',
  windowBg: '#FFFFFF',
  card: '#FFFFFF',
  subtle: '#EAECEF',
  hover: '#0F172A0B',
  activeRow: '#0F172A12',
  line: '#0F172A0E',
  lineStrong: '#0F172A1A',
  canvasTopHighlight: '#0F172A14',
  focusRing: '#18181B38',
  ink: '#111318',
  secondary: '#4B5563',
  muted: '#8B95A5',
  accent: '#18181B',
  accentHover: '#27272A',
  onAccent: '#FFFFFF',
  jade: '#0D9488',
  soft: '#0F172A0D',
  userBubble: '#F1F2F6',
  amber: '#D97706',
  amberSoft: '#D9770616',
  danger: '#DC2626',
  dangerSoft: '#DC262614',
  agentGlow: '#3B82F6',
  codeBg: '#F3F5F8',
  codeHeaderBg: '#EAECEF',
  terminalBg: '#141519',
  ...lightShadows,
};

/** Legacy default export preserved for compatibility; defaults to Frosted Titanium dark. */
export const dark: Palette = titaniumDark;

const obsidianLegacy: Palette = {
  rail: '#090A0D',
  sidebar: '#0D0F13',
  canvas: '#101217',
  windowBg: '#101217',
  card: '#15181F',
  subtle: '#181C24',
  hover: '#1E232D',
  activeRow: '#222834',
  line: '#FFFFFF14',
  lineStrong: '#FFFFFF24',
  canvasTopHighlight: '#FFFFFF16',
  focusRing: '#34D39955',
  ink: '#ECEFF4',
  secondary: '#9AA2B1',
  muted: '#636B7A',
  accent: '#10B981',
  accentHover: '#34D399',
  onAccent: '#04140E',
  jade: '#34D399',
  soft: '#10B9811A',
  userBubble: '#1A202B',
  amber: '#F59E0B',
  amberSoft: '#F59E0B1A',
  danger: '#F87171',
  dangerSoft: '#EF44441A',
  agentGlow: '#93C5FD',
  codeBg: '#111418',
  codeHeaderBg: '#161A20',
  terminalBg: '#111418',
  ...darkShadows,
};

const light: Palette = titaniumLight;

export const THEMES: ThemePreset[] = [
  {
    id: 'negiko-titanium',
    name: 'Negiko Titanium',
    kind: 'dark',
    swatches: ['#111216', '#17181D', '#E2E8F0', '#5EEAD4'],
    palette: titaniumDark,
  },
  {
    id: 'titanium-light',
    name: 'Titanium Light',
    kind: 'light',
    swatches: ['#EEF0F4', '#FFFFFF', '#18181B', '#0D9488'],
    palette: titaniumLight,
  },
  {
    id: 'negiko-obsidian',
    name: 'Negiko Obsidian',
    kind: 'dark',
    swatches: ['#101217', '#15181F', '#10B981', '#ECEFF4'],
    palette: obsidianLegacy,
  },
  {
    id: 'negiko-slate',
    name: 'Negiko Slate',
    kind: 'dark',
    swatches: ['#11151C', '#18202C', '#38BDF8', '#E2E8F0'],
    palette: {
      ...obsidianLegacy,
      rail: '#0C1016',
      sidebar: '#10151E',
      canvas: '#131923',
      windowBg: '#131923',
      card: '#1A2230',
      subtle: '#161D29',
      hover: '#212B3B',
      activeRow: '#263246',
      focusRing: '#38BDF855',
      accent: '#0EA5E9',
      accentHover: '#38BDF8',
      onAccent: '#FFFFFF',
      jade: '#38BDF8',
      soft: '#38BDF81A',
      userBubble: '#1F2A3A',
      agentGlow: '#93C5FD',
    },
  },
  {
    id: 'catppuccin-mocha',
    name: 'Catppuccin Mocha',
    kind: 'dark',
    swatches: ['#1E1E2E', '#313244', '#CBA6F7', '#CDD6F4'],
    palette: {
      ...obsidianLegacy,
      rail: '#11111B',
      sidebar: '#181825',
      canvas: '#1E1E2E',
      windowBg: '#1E1E2E',
      card: '#242537',
      subtle: '#28293D',
      hover: '#313244',
      activeRow: '#393B50',
      ink: '#CDD6F4',
      secondary: '#A6ADC8',
      muted: '#6C7086',
      focusRing: '#CBA6F755',
      accent: '#CBA6F7',
      accentHover: '#DEC3FA',
      onAccent: '#11111B',
      jade: '#94E2D5',
      soft: '#CBA6F71C',
      userBubble: '#2B2C40',
      amber: '#F9E2AF',
      danger: '#F38BA8',
      agentGlow: '#89B4FA',
      codeBg: '#181825',
      codeHeaderBg: '#202030',
      terminalBg: '#181825',
    },
  },
  {
    id: 'catppuccin-latte',
    name: 'Catppuccin Latte',
    kind: 'light',
    swatches: ['#EFF1F5', '#E6E9EF', '#8839EF', '#4C4F69'],
    palette: {
      ...light,
      rail: '#DCE0E8',
      sidebar: '#E6E9EF',
      canvas: '#EFF1F5',
      windowBg: '#EFF1F5',
      card: '#FFFFFF',
      subtle: '#E8EBF2',
      hover: '#DDE1EA',
      activeRow: '#D4D9E6',
      ink: '#4C4F69',
      secondary: '#6C6F85',
      muted: '#8C8FA1',
      focusRing: '#8839EF44',
      accent: '#8839EF',
      accentHover: '#722ED1',
      onAccent: '#FFFFFF',
      jade: '#179299',
      soft: '#8839EF16',
      userBubble: '#E4E7F0',
      agentGlow: '#1E66F5',
      codeBg: '#E6E9EF',
      codeHeaderBg: '#DCE0E8',
    },
  },
  {
    id: 'tokyo-night',
    name: 'Tokyo Night',
    kind: 'dark',
    swatches: ['#1A1B26', '#24283B', '#7AA2F7', '#C0CAF5'],
    palette: {
      ...obsidianLegacy,
      rail: '#13141C',
      sidebar: '#16161E',
      canvas: '#1A1B26',
      windowBg: '#1A1B26',
      card: '#212436',
      subtle: '#1F2335',
      hover: '#292E42',
      activeRow: '#2F354D',
      ink: '#C0CAF5',
      secondary: '#9AA5CE',
      muted: '#565F89',
      focusRing: '#7AA2F755',
      accent: '#7AA2F7',
      accentHover: '#96B5FA',
      onAccent: '#13141C',
      jade: '#7DCFFF',
      soft: '#7AA2F71C',
      userBubble: '#262B41',
      amber: '#E0AF68',
      danger: '#F7768E',
      agentGlow: '#7DCFFF',
      codeBg: '#16161E',
      codeHeaderBg: '#1E202E',
      terminalBg: '#16161E',
    },
  },
  {
    id: 'rose-pine',
    name: 'Rosé Pine',
    kind: 'dark',
    swatches: ['#191724', '#1F1D2E', '#EBBCBA', '#E0DEF4'],
    palette: {
      ...obsidianLegacy,
      rail: '#14121E',
      sidebar: '#171522',
      canvas: '#191724',
      windowBg: '#191724',
      card: '#1F1D2E',
      subtle: '#232136',
      hover: '#2A273F',
      activeRow: '#312E4A',
      ink: '#E0DEF4',
      secondary: '#908CAA',
      muted: '#6E6A86',
      focusRing: '#EBBCBA55',
      accent: '#EA9A97',
      accentHover: '#F0B2B0',
      onAccent: '#191724',
      jade: '#9CCFD8',
      soft: '#EBBCBA1C',
      userBubble: '#26233A',
      amber: '#F6C177',
      danger: '#EB6F92',
      agentGlow: '#9CCFD8',
      codeBg: '#151320',
      codeHeaderBg: '#1C1A2A',
      terminalBg: '#151320',
    },
  },
  {
    id: 'nord',
    name: 'Nord',
    kind: 'dark',
    swatches: ['#2E3440', '#3B4252', '#88C0D0', '#ECEFF4'],
    palette: {
      ...obsidianLegacy,
      rail: '#242933',
      sidebar: '#292E39',
      canvas: '#2E3440',
      windowBg: '#2E3440',
      card: '#353C4A',
      subtle: '#3B4252',
      hover: '#434C5E',
      activeRow: '#4C566A',
      ink: '#ECEFF4',
      secondary: '#D8DEE9',
      muted: '#8F9BB3',
      focusRing: '#88C0D055',
      accent: '#88C0D0',
      accentHover: '#9FD0DF',
      onAccent: '#242933',
      jade: '#8FBCBB',
      soft: '#88C0D01C',
      userBubble: '#3B4252',
      amber: '#EBCB8B',
      danger: '#BF616A',
      agentGlow: '#81A1C1',
      codeBg: '#272C36',
      codeHeaderBg: '#303643',
      terminalBg: '#272C36',
    },
  },
  {
    id: 'gruvbox-dark',
    name: 'Gruvbox Dark',
    kind: 'dark',
    swatches: ['#282828', '#3C3836', '#FE8019', '#EBDBB2'],
    palette: {
      ...obsidianLegacy,
      rail: '#1D2021',
      sidebar: '#222222',
      canvas: '#282828',
      windowBg: '#282828',
      card: '#32302F',
      subtle: '#3C3836',
      hover: '#46413E',
      activeRow: '#504945',
      ink: '#EBDBB2',
      secondary: '#BDAE93',
      muted: '#928374',
      focusRing: '#FE801955',
      accent: '#FE8019',
      accentHover: '#FF9844',
      onAccent: '#1D2021',
      jade: '#8EC07C',
      soft: '#FE80191C',
      userBubble: '#3C3836',
      amber: '#FABD2F',
      danger: '#FB4934',
      agentGlow: '#83A598',
      codeBg: '#1D2021',
      codeHeaderBg: '#282828',
      terminalBg: '#1D2021',
    },
  },
  {
    id: 'github-dark',
    name: 'GitHub Dark',
    kind: 'dark',
    swatches: ['#0D1117', '#161B22', '#2F81F7', '#E6EDF3'],
    palette: {
      ...obsidianLegacy,
      rail: '#090C10',
      sidebar: '#0D1117',
      canvas: '#0D1117',
      windowBg: '#0D1117',
      card: '#161B22',
      subtle: '#161B22',
      hover: '#21262D',
      activeRow: '#292F38',
      ink: '#E6EDF3',
      secondary: '#8D96A0',
      muted: '#6E7681',
      focusRing: '#2F81F755',
      accent: '#2F81F7',
      accentHover: '#58A6FF',
      onAccent: '#FFFFFF',
      jade: '#3FB950',
      soft: '#2F81F71C',
      userBubble: '#1C222B',
      amber: '#D29922',
      danger: '#F85149',
      agentGlow: '#58A6FF',
      codeBg: '#0B0F14',
      codeHeaderBg: '#131820',
      terminalBg: '#0B0F14',
    },
  },
  {
    id: 'solarized-light',
    name: 'Solarized Light',
    kind: 'light',
    swatches: ['#FDF6E3', '#EEE8D5', '#2AA198', '#586E75'],
    palette: {
      ...light,
      rail: '#E5DFCC',
      sidebar: '#EEE8D5',
      canvas: '#FDF6E3',
      windowBg: '#FDF6E3',
      card: '#FAF3DF',
      subtle: '#F3ECD8',
      hover: '#E8E1CC',
      activeRow: '#DFD8C2',
      ink: '#073642',
      secondary: '#586E75',
      muted: '#93A1A1',
      focusRing: '#2AA19844',
      accent: '#2AA198',
      accentHover: '#238B83',
      onAccent: '#FFFFFF',
      jade: '#268BD2',
      soft: '#2AA19818',
      userBubble: '#EEE8D5',
      amber: '#B58900',
      danger: '#DC322F',
      agentGlow: '#268BD2',
      codeBg: '#EEE8D5',
      codeHeaderBg: '#E5DFCC',
    },
  },
];

export type Scheme = 'dark' | 'soft-dark' | 'light' | 'system';

export type CustomThemeOverrides = {
  accent?: string;
  canvas?: string;
  card?: string;
  borderContrast?: 'subtle' | 'standard' | 'high';
};

export type UiDensity = 'compact' | 'comfortable' | 'spacious';
export type ChatWidth = '680' | '820' | '1040' | 'full';
export type CornerStyle = 'sharp' | 'standard' | 'rounded';

export type UiAppearancePrefs = {
  uiFontSize: number;
  codeFont: string;
  terminalFontSize: number;
  density: UiDensity;
  chatWidth: ChatWidth;
  cornerRadius: CornerStyle;
  syncTerminalTheme: boolean;
};

export const DEFAULT_UI_PREFS: UiAppearancePrefs = {
  uiFontSize: 13,
  codeFont: 'Maple Mono NF CN',
  terminalFontSize: 13,
  density: 'comfortable',
  chatWidth: '820',
  cornerRadius: 'standard',
  syncTerminalTheme: false,
};

export const scheme = signal<Scheme>('dark');
export const themePresetId = signal<ThemePresetId>('negiko-titanium');
export const customTheme = signal<CustomThemeOverrides>({});
export const uiPrefs = signal<UiAppearancePrefs>({ ...DEFAULT_UI_PREFS });

function isValidHex(v?: string): v is string {
  return !!v && /^#[0-9a-fA-F]{6}$/.test(v.trim());
}

export function chatMaxWidth(): number | undefined {
  const w = uiPrefs().chatWidth;
  if (w === 'full') return undefined;
  return Number(w) || 820;
}

export function cornerRadiusPx(base = 10): number {
  const style = uiPrefs().cornerRadius;
  if (style === 'sharp') return Math.max(4, Math.round(base * 0.6));
  if (style === 'rounded') return Math.round(base * 1.35);
  return base;
}

/** Default background painted by the native Negiko terminal renderer (Titanium dark). */
export const TERMINAL_BG = '#111418';

const TERMINAL_ANSI_DARK: readonly string[] = [
  '#1A1D24',
  '#F87171',
  '#6EE7B7',
  '#FBBF24',
  '#93C5FD',
  '#C4B5FD',
  '#5EEAD4',
  '#CBD5E1',
  '#64748B',
  '#FCA5A5',
  '#A7F3D0',
  '#FDE68A',
  '#BFDBFE',
  '#DDD6FE',
  '#99F6E4',
  '#F8FAFC',
];

const TERMINAL_ANSI_LIGHT: readonly string[] = [
  '#1E293B',
  '#DC2626',
  '#15803D',
  '#B45309',
  '#1D4ED8',
  '#7E22CE',
  '#0E7490',
  '#475569',
  '#64748B',
  '#EF4444',
  '#16A34A',
  '#D97706',
  '#2563EB',
  '#9333EA',
  '#0891B2',
  '#0F172A',
];

let terminalPaletteCache: {
  palette: Palette;
  light: boolean;
  sync: boolean;
  json: string;
} | null = null;

/**
 * Serialized runtime GPU terminal palette synchronized with the active theme,
 * light/dark mode, and `uiPrefs().syncTerminalTheme`.
 */
export function terminalPaletteJson(): string {
  const pal = colors();
  const light = isLightMode();
  const sync = uiPrefs().syncTerminalTheme;
  const cached = terminalPaletteCache;
  if (cached && cached.palette === pal && cached.light === light && cached.sync === sync) {
    return cached.json;
  }
  const useLightTerminal = light && sync;
  const bg = pal.terminalBg;
  const fg = useLightTerminal ? pal.ink : light ? '#E4E8F0' : pal.ink;
  const cursor = useLightTerminal ? pal.accent : light ? '#E2E8F0' : pal.accent;
  const selection = useLightTerminal ? '#CBD5E1' : '#2E3B4E';
  const ansi = useLightTerminal ? TERMINAL_ANSI_LIGHT : TERMINAL_ANSI_DARK;
  const json = JSON.stringify({ bg, fg, cursor, selection, ansi });
  terminalPaletteCache = { palette: pal, light, sync, json };
  return json;
}

/** Older builds stored the terminal theme under its pre-rename id. */
function migratePresetId(id: string | null | undefined): string | null | undefined {
  return id === 'congminal-slate' ? 'negiko-slate' : id;
}

let paletteCache: {
  preset: ThemePresetId;
  mode: Scheme;
  system: string;
  custom: CustomThemeOverrides;
  syncTerminal: boolean;
  value: Palette;
} | null = null;

/**
 * `colors()` is read by almost every style getter, so it must not allocate a
 * new palette per call. Signals are still read on every call (so callers stay
 * reactive), but the palette object is rebuilt only when an input changes.
 */
export const colors = (): Palette => {
  const presetId = themePresetId();
  const mode = scheme();
  const system = mode === 'system' ? colorScheme() : '';
  const custom = customTheme();
  const syncTerminal = uiPrefs().syncTerminalTheme;
  const c = paletteCache;
  if (
    c &&
    c.preset === presetId &&
    c.mode === mode &&
    c.system === system &&
    c.custom === custom &&
    c.syncTerminal === syncTerminal
  ) {
    return c.value;
  }
  const value = buildPalette(presetId, mode, custom, syncTerminal);
  paletteCache = { preset: presetId, mode, system, custom, syncTerminal, value };
  return value;
};

export function isLightMode(): boolean {
  const mode = scheme();
  if (mode === 'light') return true;
  if (mode === 'system') return colorScheme() === 'light';
  return false;
}

function buildPalette(
  presetId: ThemePresetId,
  mode: Scheme,
  ov: CustomThemeOverrides,
  syncTerminal: boolean,
): Palette {
  const preset = THEMES.find((t) => t.id === presetId) ?? THEMES[0];
  let base: Palette;
  let effectiveLight = false;

  if (mode === 'light') {
    base = preset.kind === 'light' ? preset.palette : titaniumLight;
    effectiveLight = true;
  } else if (mode === 'system') {
    const sysLight = colorScheme() === 'light';
    effectiveLight = sysLight;
    base = sysLight
      ? preset.kind === 'light'
        ? preset.palette
        : titaniumLight
      : preset.kind === 'dark'
        ? preset.palette
        : titaniumDark;
  } else if (mode === 'soft-dark') {
    const src = preset.kind === 'dark' ? preset.palette : titaniumDark;
    base = {
      ...src,
      rail: '#14171D',
      sidebar: '#171B22',
      canvas: '#1B1F27',
      windowBg: preset.id === 'negiko-titanium' ? '#14171D' : '#1B1F27',
      card: '#222731',
      subtle: '#1F242D',
      hover: '#FFFFFF0F',
      activeRow: '#FFFFFF18',
      codeBg: '#161A21',
      codeHeaderBg: '#1C2029',
    };
  } else {
    base = preset.kind === 'dark' ? preset.palette : titaniumDark;
  }

  const customAccent = isValidHex(ov.accent) ? ov.accent.trim() : null;
  const accent = customAccent ?? base.accent;
  const accentHover = customAccent ?? base.accentHover;
  const onAccent = customAccent ? contrastInkForHex(customAccent) : base.onAccent;
  const canvas = isValidHex(ov.canvas) ? ov.canvas.trim() : base.canvas;
  const card = isValidHex(ov.card) ? ov.card.trim() : base.card;
  const windowBg = isValidHex(ov.canvas) ? ov.canvas.trim() : base.windowBg;
  const line =
    ov.borderContrast === 'high'
      ? effectiveLight
        ? '#00000028'
        : '#FFFFFF28'
      : ov.borderContrast === 'subtle'
        ? effectiveLight
          ? '#0000000A'
          : '#FFFFFF0A'
        : base.line;

  const terminalBg = effectiveLight && syncTerminal ? base.codeBg : base.terminalBg;

  return {
    ...base,
    accent,
    accentHover,
    onAccent,
    jade: customAccent ?? base.jade,
    focusRing: customAccent ? `${customAccent}55` : base.focusRing,
    soft: customAccent ? `${customAccent}1A` : base.soft,
    canvas,
    windowBg,
    card,
    line,
    terminalBg,
  };
}

export function appearance(value: Scheme) {
  setColorScheme(value === 'soft-dark' ? 'dark' : value);
  scheme.set(value);
  void Storage.setItem('negiko.theme', value);
}

export function applyThemePreset(id: ThemePresetId) {
  const preset = THEMES.find((t) => t.id === id);
  if (!preset) return;
  themePresetId.set(id);
  const nextScheme: Scheme =
    preset.kind === 'light' ? 'light' : scheme() === 'soft-dark' ? 'soft-dark' : 'dark';
  scheme.set(nextScheme);
  setColorScheme(preset.kind);
  void Storage.setItem('negiko.theme.preset', id);
  void Storage.setItem('negiko.theme', nextScheme);
}

export function updateCustomTheme(patch: Partial<CustomThemeOverrides>) {
  const next = { ...customTheme(), ...patch };
  customTheme.set(next);
  void Storage.setItem('negiko.theme.custom', JSON.stringify(next));
}

export function resetCustomTheme() {
  customTheme.set({});
  void Storage.removeItem('negiko.theme.custom');
}

export function exportThemeJson(): string {
  return JSON.stringify(
    {
      scheme: scheme(),
      preset: themePresetId(),
      custom: customTheme(),
      prefs: uiPrefs(),
    },
    null,
    2,
  );
}

export function importThemeJson(raw: string) {
  const parsed = JSON.parse(raw) as {
    scheme?: Scheme;
    preset?: ThemePresetId;
    custom?: CustomThemeOverrides;
    prefs?: Partial<UiAppearancePrefs>;
  };
  const preset = migratePresetId(parsed.preset) as ThemePresetId | undefined;
  if (preset && THEMES.some((t) => t.id === preset)) {
    themePresetId.set(preset);
    void Storage.setItem('negiko.theme.preset', preset);
  }
  if (
    parsed.scheme &&
    ['dark', 'soft-dark', 'light', 'system'].includes(parsed.scheme)
  ) {
    appearance(parsed.scheme);
  }
  if (parsed.custom && typeof parsed.custom === 'object') {
    customTheme.set(parsed.custom);
    void Storage.setItem('negiko.theme.custom', JSON.stringify(parsed.custom));
  }
  if (parsed.prefs && typeof parsed.prefs === 'object') {
    updateUiPrefs(parsed.prefs);
  }
}

export function updateUiPrefs(patch: Partial<UiAppearancePrefs>) {
  const next = { ...uiPrefs(), ...patch };
  uiPrefs.set(next);
  void Storage.setItem('negiko.ui.prefs', JSON.stringify(next));
}

export async function initTheme() {
  setColorScheme('dark');
  const [value, savedPreset, savedCustom, savedPrefs] = await Promise.all([
    Storage.getItem('negiko.theme'),
    Storage.getItem('negiko.theme.preset'),
    Storage.getItem('negiko.theme.custom'),
    Storage.getItem('negiko.ui.prefs'),
  ]);
  const preset = migratePresetId(savedPreset);
  if (preset && THEMES.some((t) => t.id === preset)) {
    themePresetId.set(preset as ThemePresetId);
    if (preset !== savedPreset) void Storage.setItem('negiko.theme.preset', preset);
  }
  if (value === 'light' || value === 'system' || value === 'dark' || value === 'soft-dark') {
    scheme.set(value);
    setColorScheme(value === 'soft-dark' ? 'dark' : value);
  }
  if (savedCustom) {
    try {
      customTheme.set(JSON.parse(savedCustom));
    } catch {
      /* ignore invalid saved custom theme */
    }
  }
  if (savedPrefs) {
    try {
      uiPrefs.set({ ...DEFAULT_UI_PREFS, ...JSON.parse(savedPrefs) });
    } catch {
      /* ignore invalid saved prefs */
    }
  }
}
