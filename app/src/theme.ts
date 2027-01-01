import { colorScheme, setColorScheme, signal, Storage } from 'nsh';

export type Palette = {
  rail: string;
  sidebar: string;
  canvas: string;
  card: string;
  subtle: string;
  hover: string;
  activeRow: string;
  line: string;
  lineStrong: string;
  focusRing: string;
  ink: string;
  secondary: string;
  muted: string;
  accent: string;
  jade: string;
  soft: string;
  userBubble: string;
  amber: string;
  amberSoft: string;
  danger: string;
  dangerSoft: string;
  shadowSm: string;
  shadowMd: string;
  shadowLg: string;
};

export type ThemePresetId =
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
  shadowSm: '0 1px 3px rgba(0, 0, 0, 0.32)',
  shadowMd: '0 8px 26px rgba(0, 0, 0, 0.42)',
  shadowLg: '0 22px 56px rgba(0, 0, 0, 0.60)',
};

const lightShadows = {
  shadowSm: '0 1px 2px rgba(15, 23, 42, 0.06)',
  shadowMd: '0 8px 24px rgba(15, 23, 42, 0.10)',
  shadowLg: '0 20px 48px rgba(15, 23, 42, 0.16)',
};

export const dark: Palette = {
  rail: '#090A0D',
  sidebar: '#0D0F13',
  canvas: '#101217',
  card: '#15181F',
  subtle: '#181C24',
  hover: '#1E232D',
  activeRow: '#222834',
  line: '#FFFFFF14',
  lineStrong: '#FFFFFF24',
  focusRing: '#34D39955',
  ink: '#ECEFF4',
  secondary: '#9AA2B1',
  muted: '#636B7A',
  accent: '#10B981',
  jade: '#34D399',
  soft: '#10B9811A',
  userBubble: '#1A202B',
  amber: '#F59E0B',
  amberSoft: '#F59E0B1A',
  danger: '#F87171',
  dangerSoft: '#EF44441A',
  ...darkShadows,
};

const light: Palette = {
  rail: '#EBEEF3',
  sidebar: '#F4F6F9',
  canvas: '#FFFFFF',
  card: '#FFFFFF',
  subtle: '#F1F4F8',
  hover: '#E8ECF2',
  activeRow: '#DFE5EE',
  line: '#0F172A14',
  lineStrong: '#0F172A24',
  focusRing: '#0D948844',
  ink: '#0F172A',
  secondary: '#475569',
  muted: '#94A3B8',
  accent: '#059669',
  jade: '#0D9488',
  soft: '#05966916',
  userBubble: '#EEF2F7',
  amber: '#D97706',
  amberSoft: '#D9770616',
  danger: '#DC2626',
  dangerSoft: '#DC262614',
  ...lightShadows,
};

export const THEMES: ThemePreset[] = [
  {
    id: 'negiko-obsidian',
    name: 'Negiko Obsidian',
    kind: 'dark',
    swatches: ['#101217', '#15181F', '#10B981', '#ECEFF4'],
    palette: dark,
  },
  {
    id: 'negiko-slate',
    name: 'Negiko Slate',
    kind: 'dark',
    swatches: ['#11151C', '#18202C', '#38BDF8', '#E2E8F0'],
    palette: {
      ...dark,
      rail: '#0C1016',
      sidebar: '#10151E',
      canvas: '#131923',
      card: '#1A2230',
      subtle: '#161D29',
      hover: '#212B3B',
      activeRow: '#263246',
      focusRing: '#38BDF855',
      accent: '#0EA5E9',
      jade: '#38BDF8',
      soft: '#38BDF81A',
      userBubble: '#1F2A3A',
    },
  },
  {
    id: 'catppuccin-mocha',
    name: 'Catppuccin Mocha',
    kind: 'dark',
    swatches: ['#1E1E2E', '#313244', '#CBA6F7', '#CDD6F4'],
    palette: {
      ...dark,
      rail: '#11111B',
      sidebar: '#181825',
      canvas: '#1E1E2E',
      card: '#242537',
      subtle: '#28293D',
      hover: '#313244',
      activeRow: '#393B50',
      ink: '#CDD6F4',
      secondary: '#A6ADC8',
      muted: '#6C7086',
      focusRing: '#CBA6F755',
      accent: '#CBA6F7',
      jade: '#94E2D5',
      soft: '#CBA6F71C',
      userBubble: '#2B2C40',
      amber: '#F9E2AF',
      danger: '#F38BA8',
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
      card: '#FFFFFF',
      subtle: '#E8EBF2',
      hover: '#DDE1EA',
      activeRow: '#D4D9E6',
      ink: '#4C4F69',
      secondary: '#6C6F85',
      muted: '#8C8FA1',
      focusRing: '#8839EF44',
      accent: '#8839EF',
      jade: '#179299',
      soft: '#8839EF16',
      userBubble: '#E4E7F0',
    },
  },
  {
    id: 'tokyo-night',
    name: 'Tokyo Night',
    kind: 'dark',
    swatches: ['#1A1B26', '#24283B', '#7AA2F7', '#C0CAF5'],
    palette: {
      ...dark,
      rail: '#13141C',
      sidebar: '#16161E',
      canvas: '#1A1B26',
      card: '#212436',
      subtle: '#1F2335',
      hover: '#292E42',
      activeRow: '#2F354D',
      ink: '#C0CAF5',
      secondary: '#9AA5CE',
      muted: '#565F89',
      focusRing: '#7AA2F755',
      accent: '#7AA2F7',
      jade: '#7DCFFF',
      soft: '#7AA2F71C',
      userBubble: '#262B41',
      amber: '#E0AF68',
      danger: '#F7768E',
    },
  },
  {
    id: 'rose-pine',
    name: 'Rosé Pine',
    kind: 'dark',
    swatches: ['#191724', '#1F1D2E', '#EBBCBA', '#E0DEF4'],
    palette: {
      ...dark,
      rail: '#14121E',
      sidebar: '#171522',
      canvas: '#191724',
      card: '#1F1D2E',
      subtle: '#232136',
      hover: '#2A273F',
      activeRow: '#312E4A',
      ink: '#E0DEF4',
      secondary: '#908CAA',
      muted: '#6E6A86',
      focusRing: '#EBBCBA55',
      accent: '#EA9A97',
      jade: '#9CCFD8',
      soft: '#EBBCBA1C',
      userBubble: '#26233A',
      amber: '#F6C177',
      danger: '#EB6F92',
    },
  },
  {
    id: 'nord',
    name: 'Nord',
    kind: 'dark',
    swatches: ['#2E3440', '#3B4252', '#88C0D0', '#ECEFF4'],
    palette: {
      ...dark,
      rail: '#242933',
      sidebar: '#292E39',
      canvas: '#2E3440',
      card: '#353C4A',
      subtle: '#3B4252',
      hover: '#434C5E',
      activeRow: '#4C566A',
      ink: '#ECEFF4',
      secondary: '#D8DEE9',
      muted: '#8F9BB3',
      focusRing: '#88C0D055',
      accent: '#88C0D0',
      jade: '#8FBCBB',
      soft: '#88C0D01C',
      userBubble: '#3B4252',
      amber: '#EBCB8B',
      danger: '#BF616A',
    },
  },
  {
    id: 'gruvbox-dark',
    name: 'Gruvbox Dark',
    kind: 'dark',
    swatches: ['#282828', '#3C3836', '#FE8019', '#EBDBB2'],
    palette: {
      ...dark,
      rail: '#1D2021',
      sidebar: '#222222',
      canvas: '#282828',
      card: '#32302F',
      subtle: '#3C3836',
      hover: '#46413E',
      activeRow: '#504945',
      ink: '#EBDBB2',
      secondary: '#BDAE93',
      muted: '#928374',
      focusRing: '#FE801955',
      accent: '#FE8019',
      jade: '#8EC07C',
      soft: '#FE80191C',
      userBubble: '#3C3836',
      amber: '#FABD2F',
      danger: '#FB4934',
    },
  },
  {
    id: 'github-dark',
    name: 'GitHub Dark',
    kind: 'dark',
    swatches: ['#0D1117', '#161B22', '#2F81F7', '#E6EDF3'],
    palette: {
      ...dark,
      rail: '#090C10',
      sidebar: '#0D1117',
      canvas: '#0D1117',
      card: '#161B22',
      subtle: '#161B22',
      hover: '#21262D',
      activeRow: '#292F38',
      ink: '#E6EDF3',
      secondary: '#8D96A0',
      muted: '#6E7681',
      focusRing: '#2F81F755',
      accent: '#2F81F7',
      jade: '#3FB950',
      soft: '#2F81F71C',
      userBubble: '#1C222B',
      amber: '#D29922',
      danger: '#F85149',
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
      card: '#FAF3DF',
      subtle: '#F3ECD8',
      hover: '#E8E1CC',
      activeRow: '#DFD8C2',
      ink: '#073642',
      secondary: '#586E75',
      muted: '#93A1A1',
      focusRing: '#2AA19844',
      accent: '#2AA198',
      jade: '#268BD2',
      soft: '#2AA19818',
      userBubble: '#EEE8D5',
      amber: '#B58900',
      danger: '#DC322F',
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
export const themePresetId = signal<ThemePresetId>('negiko-obsidian');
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
  if (style === 'rounded') return Math.round(base * 1.4);
  return base;
}

/** Background painted by the native Negiko terminal renderer (negiko-term palette BG). */
export const TERMINAL_BG = '#171B22';

/** Older builds stored the terminal theme under its pre-rename id. */
function migratePresetId(id: string | null | undefined): string | null | undefined {
  return id === 'congminal-slate' ? 'negiko-slate' : id;
}

let paletteCache: {
  preset: ThemePresetId;
  mode: Scheme;
  system: string;
  custom: CustomThemeOverrides;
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
  const c = paletteCache;
  if (c && c.preset === presetId && c.mode === mode && c.system === system && c.custom === custom) {
    return c.value;
  }
  const value = buildPalette(presetId, mode, custom);
  paletteCache = { preset: presetId, mode, system, custom, value };
  return value;
};

function buildPalette(presetId: ThemePresetId, mode: Scheme, ov: CustomThemeOverrides): Palette {
  const preset = THEMES.find((t) => t.id === presetId) ?? THEMES[0];
  let base: Palette;
  if (mode === 'light') {
    base = preset.kind === 'light' ? preset.palette : light;
  } else if (mode === 'system') {
    const sysLight = colorScheme() === 'light';
    base = sysLight
      ? preset.kind === 'light'
        ? preset.palette
        : light
      : preset.kind === 'dark'
        ? preset.palette
        : dark;
  } else if (mode === 'soft-dark') {
    const src = preset.kind === 'dark' ? preset.palette : dark;
    base = {
      ...src,
      rail: '#171920',
      sidebar: '#1B1D26',
      canvas: '#1F222C',
      card: '#262A36',
      subtle: '#232631',
      hover: '#2D3140',
      activeRow: '#333849',
    };
  } else {
    base = preset.kind === 'dark' ? preset.palette : preset.palette;
  }

  const accent = isValidHex(ov.accent) ? ov.accent.trim() : base.accent;
  const canvas = isValidHex(ov.canvas) ? ov.canvas.trim() : base.canvas;
  const card = isValidHex(ov.card) ? ov.card.trim() : base.card;
  const line =
    ov.borderContrast === 'high'
      ? base.ink === dark.ink || preset.kind === 'dark'
        ? '#FFFFFF28'
        : '#00000028'
      : ov.borderContrast === 'subtle'
        ? base.ink === dark.ink || preset.kind === 'dark'
          ? '#FFFFFF0B'
          : '#0000000B'
        : base.line;

  return {
    ...base,
    accent,
    jade: isValidHex(ov.accent) ? ov.accent.trim() : base.jade,
    focusRing: isValidHex(ov.accent) ? `${ov.accent.trim()}55` : base.focusRing,
    soft: isValidHex(ov.accent) ? `${ov.accent.trim()}1A` : base.soft,
    canvas,
    card,
    line,
  };
};

export function appearance(value: Scheme) {
  setColorScheme(value === 'soft-dark' ? 'dark' : value);
  scheme.set(value);
  void Storage.setItem('negiko.theme', value);
}

export function applyThemePreset(id: ThemePresetId) {
  const preset = THEMES.find((t) => t.id === id);
  if (!preset) return;
  themePresetId.set(id);
  const nextScheme: Scheme = preset.kind === 'light' ? 'light' : scheme() === 'soft-dark' ? 'soft-dark' : 'dark';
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
