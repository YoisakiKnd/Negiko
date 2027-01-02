import { colors, cornerRadiusPx, uiPrefs } from '../theme';

export type FontScale = {
  xs: number;
  sm: number;
  base: number;
  md: number;
  lg: number;
  xl: number;
};

export type DensityMetrics = {
  controlXs: number;
  controlSm: number;
  controlMd: number;
  rowHeight: number;
  padX: number;
  padY: number;
  gap: number;
  cardPad: number;
  listGap: number;
};

export type RadiusTokens = {
  control: number;
  panel: number;
  canvas: number;
  modal: number;
  pill: number;
};

/** Reactive typography scale driven by `uiPrefs().uiFontSize`. */
export function fontScale(): FontScale {
  const base = Math.max(11, Math.min(18, uiPrefs().uiFontSize || 13));
  const delta = base - 13;
  return {
    xs: Math.max(10, 11 + Math.round(delta * 0.5)),
    sm: Math.max(11, 12 + Math.round(delta * 0.75)),
    base,
    md: base + 1,
    lg: base + 2,
    xl: base + 7,
  };
}

/** Reactive monospace font family driven by `uiPrefs().codeFont`. */
export function monoFont(): string {
  const chosen = uiPrefs().codeFont?.trim();
  return chosen || 'monospace';
}

/** Reactive spacing & hit-target metrics driven by `uiPrefs().density`. */
export function densityMetrics(): DensityMetrics {
  const d = uiPrefs().density;
  if (d === 'compact') {
    return {
      controlXs: 24,
      controlSm: 27,
      controlMd: 30,
      rowHeight: 30,
      padX: 8,
      padY: 4,
      gap: 6,
      cardPad: 11,
      listGap: 2,
    };
  }
  if (d === 'spacious') {
    return {
      controlXs: 28,
      controlSm: 33,
      controlMd: 36,
      rowHeight: 38,
      padX: 12,
      padY: 7,
      gap: 10,
      cardPad: 16,
      listGap: 6,
    };
  }
  return {
    controlXs: 26,
    controlSm: 30,
    controlMd: 33,
    rowHeight: 34,
    padX: 10,
    padY: 5,
    gap: 8,
    cardPad: 14,
    listGap: 3,
  };
}

/** Reactive continuous corner radii driven by `uiPrefs().cornerRadius`. */
export function radiusTokens(): RadiusTokens {
  return {
    control: cornerRadiusPx(7),
    panel: cornerRadiusPx(10),
    canvas: cornerRadiusPx(14),
    modal: cornerRadiusPx(14),
    pill: 999,
  };
}

/** Elevation surface style for the floating inset spatial canvas. */
export function insetCanvasSurface() {
  const p = colors();
  return {
    backgroundColor: p.canvas,
    borderRadius: radiusTokens().canvas,
    borderCurve: 'continuous' as const,
    borderWidth: 1,
    borderColor: p.canvasTopHighlight,
    boxShadow: p.shadowMd,
  };
}

/** Elevation surface style for floating HUD / popover / card containers. */
export function floatingCardSurface() {
  const p = colors();
  return {
    backgroundColor: p.card,
    borderRadius: radiusTokens().panel,
    borderCurve: 'continuous' as const,
    borderWidth: 1,
    borderColor: p.lineStrong,
    boxShadow: p.shadowLg,
  };
}
