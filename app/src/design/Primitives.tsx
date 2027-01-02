import { Text, View, type JSX, type Signal, type ViewStyle } from 'nsh';
import { Input, Toggle, ToggleGroup, Tooltip } from 'nsh/base';
import { colors } from '../theme';
import { Icon, type Glyph } from '../components/icons';
import { densityMetrics, fontScale, monoFont, radiusTokens } from './tokens';
import { EASE_OUT_QUINT, MOTION_FAST, PRESS_SCALE, SPRING_SILKY, useEntered } from './motion';

const hRow = { flexDirection: 'row', alignItems: 'center' } as const;

export function FluidReveal(p: {
  testID?: string;
  offsetY?: number;
  scale?: number;
  style?: ViewStyle;
  children?: JSX.Element;
}) {
  const entered = useEntered();
  const dy = p.offsetY ?? -4;
  const sc = p.scale ?? 1;
  return (
    <View
      testID={p.testID}
      style={{
        ...p.style,
        opacity: entered() ? 1 : 0.01,
        transform:
          sc !== 1
            ? [{ translateY: entered() ? 0 : dy }, { scale: entered() ? 1 : sc }]
            : [{ translateY: entered() ? 0 : dy }],
        transitionProperty: 'opacity, transform',
        transitionTimingFunction: SPRING_SILKY,
      }}
    >
      {p.children}
    </View>
  );
}

export type StatusTone = 'online' | 'pending' | 'error' | 'agent' | 'idle';

/** 5px low-noise status indicator dot (replaces loud colored badge pills). */
export function StatusDot(p: { tone?: StatusTone; size?: number; testID?: string }) {
  const sz = p.size ?? 5;
  const color = () => {
    const c = colors();
    if (p.tone === 'online') return c.jade;
    if (p.tone === 'pending') return c.amber;
    if (p.tone === 'error') return c.danger;
    if (p.tone === 'agent') return c.agentGlow;
    return c.muted;
  };
  return (
    <View
      testID={p.testID}
      style={{
        width: sz,
        height: sz,
        borderRadius: sz / 2,
        backgroundColor: color(),
        flexShrink: 0,
      }}
    />
  );
}

/** Quiet monospace shortcut keycap hint. */
export function Kbd(p: { text: string }) {
  return (
    <View
      style={{
        paddingHorizontal: 5,
        paddingVertical: 1.5,
        borderRadius: 5,
        borderCurve: 'continuous',
        backgroundColor: colors().hover,
        borderWidth: 1,
        borderColor: colors().line,
      }}
    >
      <Text
        style={{
          fontFamily: monoFont(),
          fontSize: 10.5,
          color: colors().muted,
          fontSmoothing: 'antialiased',
        }}
      >
        {p.text}
      </Text>
    </View>
  );
}

/** Frameless hover-reveal button used across rails, headers, and quiet toolbars. */
export function GhostButton(p: {
  id?: string;
  label: string;
  icon?: Glyph;
  on: () => void;
  active?: boolean;
  danger?: boolean;
  disabled?: boolean;
  compact?: boolean;
  size?: 'xs' | 'sm' | 'md';
  dotTone?: StatusTone;
}) {
  const sz = p.size ?? 'sm';
  const dm = () => densityMetrics();
  const fs = () => fontScale();
  const minHeight = () =>
    sz === 'xs' ? dm().controlXs : sz === 'md' ? dm().controlMd : dm().controlSm;
  const iconSize = sz === 'xs' ? 13 : sz === 'md' ? 15 : 14;
  const fg = () => {
    if (p.danger) return colors().danger;
    if (p.active) return colors().ink;
    return colors().secondary;
  };

  return (
    <View
      testID={p.id ?? (p.compact ? p.label : undefined)}
      role="button"
      accessibilityLabel={p.label}
      focusable
      tooltip={
        p.compact ? (
          <Tooltip
            style={{
              paddingHorizontal: 8,
              paddingVertical: 5,
              backgroundColor: colors().card,
              borderWidth: 1,
              borderColor: colors().lineStrong,
              borderRadius: radiusTokens().control,
              boxShadow: colors().shadowSm,
            }}
          >
            <Text style={{ color: colors().ink, fontSize: fs().xs, fontSmoothing: 'antialiased' }}>
              {p.label}
            </Text>
          </Tooltip>
        ) : undefined
      }
      onPress={() => {
        if (!p.disabled) p.on();
      }}
      style={{
        ...hRow,
        minHeight: minHeight(),
        gap: sz === 'xs' ? 4 : 6,
        paddingHorizontal: p.compact ? (sz === 'xs' ? 5 : 7) : dm().padX,
        paddingVertical: sz === 'xs' ? 3 : 4,
        borderRadius: radiusTokens().control,
        borderCurve: 'continuous',
        backgroundColor: p.active ? colors().activeRow : 'transparent',
        opacity: p.disabled ? 0.4 : 1,
        cursor: p.disabled ? 'not-allowed' : 'pointer',
        transitionProperty: 'colors, opacity, transform',
        transitionDuration: MOTION_FAST,
        transitionTimingFunction: EASE_OUT_QUINT,
      }}
      hoverStyle={
        p.disabled
          ? undefined
          : { backgroundColor: p.danger ? colors().dangerSoft : colors().hover }
      }
      activeStyle={p.disabled ? undefined : PRESS_SCALE}
    >
      <If when={p.icon}>{(name) => <Icon name={name()} size={iconSize} color={fg()} />}</If>
      <If when={!p.compact}>
        <Text
          style={{
            fontSize: sz === 'xs' ? fs().xs : sz === 'md' ? fs().base : fs().sm,
            fontWeight: p.active ? 600 : 500,
            color: p.danger ? colors().danger : colors().ink,
            fontSmoothing: 'antialiased',
          }}
        >
          {p.label}
        </Text>
      </If>
      <If when={p.dotTone}>{(tone) => <StatusDot tone={tone()} size={5} />}</If>
    </View>
  );
}

/** High-contrast monochrome primary CTA (cool silver-white on dark, deep charcoal on light). */
export function PrimaryPill(p: {
  id?: string;
  label: string;
  icon?: Glyph;
  on: () => void;
  disabled?: boolean;
  danger?: boolean;
  circular?: boolean;
  size?: 'xs' | 'sm' | 'md';
}) {
  const sz = p.size ?? 'sm';
  const dm = () => densityMetrics();
  const fs = () => fontScale();
  const dim = () => (sz === 'xs' ? dm().controlXs : sz === 'md' ? dm().controlMd : dm().controlSm);
  const bg = () => (p.danger ? colors().danger : colors().accent);
  const fg = () => (p.danger ? '#FFFFFF' : colors().onAccent);
  const hoverBg = () => (p.danger ? colors().danger : colors().accentHover);

  return (
    <View
      testID={p.id ?? p.label}
      role="button"
      accessibilityLabel={p.label}
      focusable
      onPress={() => {
        if (!p.disabled) p.on();
      }}
      style={{
        ...hRow,
        justifyContent: 'center',
        width: p.circular ? dim() : undefined,
        height: dim(),
        paddingHorizontal: p.circular ? 0 : sz === 'xs' ? 10 : 14,
        gap: 6,
        borderRadius: p.circular ? 999 : radiusTokens().control,
        borderCurve: 'continuous',
        backgroundColor: bg(),
        opacity: p.disabled ? 0.36 : 1,
        cursor: p.disabled ? 'not-allowed' : 'pointer',
        transitionProperty: 'colors, opacity, transform',
        transitionDuration: MOTION_FAST,
        transitionTimingFunction: EASE_OUT_QUINT,
      }}
      hoverStyle={p.disabled ? undefined : { backgroundColor: hoverBg() }}
      activeStyle={p.disabled ? undefined : PRESS_SCALE}
    >
      <If when={p.icon}>
        {(name) => <Icon name={name()} size={sz === 'xs' ? 13 : 14} color={fg()} strokeWidth={1.8} />}
      </If>
      <If when={!p.circular}>
        <Text
          style={{
            fontSize: sz === 'xs' ? fs().xs : sz === 'md' ? fs().base : fs().sm,
            fontWeight: 600,
            color: fg(),
            fontSmoothing: 'antialiased',
          }}
        >
          {p.label}
        </Text>
      </If>
    </View>
  );
}

/** Minimal inset text field with hairline specular focus ring. */
export function TextField(p: {
  id: string;
  value: Signal<string>;
  placeholder?: string;
  secret?: boolean;
  autoFocus?: boolean;
  onSubmit?: () => void;
}) {
  const fs = () => fontScale();
  const dm = () => densityMetrics();
  return (
    <Input
      testID={p.id}
      value={p.value()}
      placeholder={p.placeholder}
      masked={p.secret}
      autoFocus={p.autoFocus}
      autoCorrect={false}
      autoCapitalize="none"
      onChange={(e) => p.value.set(e.value)}
      onSubmit={() => p.onSubmit?.()}
      style={{
        height: dm().controlMd + 3,
        fontSize: fs().base,
        color: colors().ink,
        placeholderColor: colors().muted,
        paddingHorizontal: dm().padX,
        paddingVertical: dm().padY,
        borderRadius: radiusTokens().control,
        borderCurve: 'continuous',
        borderWidth: 1,
        borderColor: colors().lineStrong,
        backgroundColor: colors().subtle,
        fontSmoothing: 'antialiased',
      }}
      focusStyle={{ borderColor: colors().focusRing, backgroundColor: colors().canvas }}
    />
  );
}

/** Borderless segmented selector with translucent Titanium active pill. */
export function QuietSegments(p: {
  items: string[];
  labels?: Record<string, string>;
  testIDs?: Record<string, string>;
  value: string;
  set: (v: string) => void;
  size?: 'xs' | 'sm';
}) {
  const xs = p.size === 'xs';
  const fs = () => fontScale();
  return (
    <ToggleGroup
      style={{
        ...hRow,
        alignSelf: 'flex-start',
        gap: 2,
        padding: 2,
        backgroundColor: colors().subtle,
        borderWidth: 1,
        borderColor: colors().line,
        borderRadius: radiusTokens().control + 1,
        borderCurve: 'continuous',
      }}
    >
      <Each of={p.items}>
        {(item) => {
          const active = () => item() === p.value;
          const display = () => p.labels?.[item()] ?? item();
          return (
            <Toggle
              accessibilityLabel={display()}
              testID={p.testIDs?.[item()] ?? item()}
              pressed={active()}
              onChange={() => p.set(item())}
              style={{
                paddingHorizontal: xs ? 8 : 10,
                paddingVertical: xs ? 4 : 5,
                borderRadius: Math.max(4, radiusTokens().control - 1),
                borderCurve: 'continuous',
                backgroundColor: active() ? colors().activeRow : 'transparent',
                cursor: 'pointer',
              }}
            >
              <Text
                style={{
                  fontSize: xs ? fs().xs : fs().sm,
                  fontWeight: active() ? 600 : 500,
                  color: active() ? colors().ink : colors().secondary,
                  fontSmoothing: 'antialiased',
                }}
              >
                {display()}
              </Text>
            </Toggle>
          );
        }}
      </Each>
    </ToggleGroup>
  );
}
