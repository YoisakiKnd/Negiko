import { Overlay, Scroll, Text, View, type JSX, type Signal } from 'nsh';
import {
  Checkbox, Input, Slider, Switch, Toggle, ToggleGroup, Tooltip,
  type CheckboxProps, type SliderProps,
} from 'nsh/base';
import { colors } from '../theme';
import { t } from '../i18n';
import { Icon, type Glyph } from './icons';

export const typeScale = {
  xs: 11,
  sm: 12,
  base: 13,
  lg: 15,
  xl: 20,
} as const;

export const radii = {
  control: 6,
  panel: 10,
  modal: 14,
} as const;

function contrastInkFor(hex: string): string {
  const m = hex.trim().match(/^#([0-9a-fA-F]{6})/);
  if (!m) return '#FFFFFF';
  const r = parseInt(m[1].slice(0, 2), 16) / 255;
  const g = parseInt(m[1].slice(2, 4), 16) / 255;
  const b = parseInt(m[1].slice(4, 6), 16) / 255;
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.44 ? '#04140E' : '#FFFFFF';
}

export const row = { flexDirection: 'row', alignItems: 'center', gap: 8 } as const;
export const wrap = { ...row, flexWrap: 'wrap' } as const;

export const card = {
  borderWidth: 1,
  get borderColor() {
    return colors().line;
  },
  borderRadius: radii.panel,
  borderCurve: 'continuous' as const,
  padding: 14,
  gap: 10,
  get backgroundColor() {
    return colors().card;
  },
} as const;

export const label = {
  fontSize: typeScale.sm,
  fontWeight: 500,
  fontSmoothing: 'antialiased' as const,
  get color() {
    return colors().secondary;
  },
} as const;

export function Action(p: {
  text: string;
  on: () => void;
  id?: string;
  icon?: Glyph;
  compact?: boolean;
  active?: boolean;
  primary?: boolean;
  danger?: boolean;
  disabled?: boolean;
  size?: 'xs' | 'sm' | 'md';
  variant?: 'ghost' | 'subtle' | 'outline' | 'solid';
  pill?: boolean;
}) {
  const sz = p.size ?? 'sm';
  const variant = p.variant ?? (p.primary ? 'solid' : 'ghost');
  const padX = p.compact
    ? sz === 'xs'
      ? 5
      : sz === 'md'
        ? 8
        : 6
    : sz === 'xs'
      ? 8
      : sz === 'md'
        ? 12
        : 10;
  const padY = p.compact
    ? sz === 'xs'
      ? 4
      : sz === 'md'
        ? 6
        : 5
    : sz === 'xs'
      ? 4
      : sz === 'md'
        ? 6
        : 5;
  const minHeight = sz === 'xs' ? 26 : sz === 'md' ? 32 : 30;
  const fontSize = sz === 'xs' ? typeScale.xs : sz === 'md' ? typeScale.base : typeScale.sm;
  const iconSize = sz === 'xs' ? 13 : sz === 'md' ? 15 : 14;
  // `pill` is kept for API compatibility but renders as a regular control: full
  // capsules everywhere made the UI read as a wall of chips.
  const radius = radii.control;

  const bg = () => {
    if (p.primary || variant === 'solid') return p.danger ? colors().danger : colors().accent;
    if (p.active) return p.danger ? colors().dangerSoft : colors().activeRow;
    if (variant === 'subtle') return colors().subtle;
    return 'transparent';
  };
  const borderWidth = variant === 'outline' ? 1 : 0;
  const borderColor = variant === 'outline' ? colors().lineStrong : 'transparent';
  const hoverBg = () => {
    if (p.primary || variant === 'solid') return p.danger ? colors().danger : colors().jade;
    if (p.danger) return colors().dangerSoft;
    return colors().hover;
  };
  const fg = () => {
    if (p.primary || variant === 'solid') return contrastInkFor(bg());
    if (p.danger) return colors().danger;
    if (p.active) return colors().ink;
    return colors().ink;
  };
  const iconColor = () => {
    if (p.primary || variant === 'solid') return contrastInkFor(bg());
    if (p.danger) return colors().danger;
    if (p.active) return colors().ink;
    return colors().secondary;
  };

  return (
    <View
      tooltip={
        p.compact ? (
          <Tooltip
            style={{
              paddingHorizontal: 8,
              paddingVertical: 5,
              backgroundColor: colors().card,
              borderWidth: 1,
              borderColor: colors().lineStrong,
              borderRadius: 7,
              boxShadow: colors().shadowSm,
            }}
          >
            <Text style={{ color: colors().ink, fontSize: 11.5, fontSmoothing: 'antialiased' }}>
              {p.text}
            </Text>
          </Tooltip>
        ) : undefined
      }
      testID={p.id ?? (p.compact ? p.text : undefined)}
      role="button"
      accessibilityLabel={p.text}
      focusable
      onPress={() => {
        if (!p.disabled) p.on();
      }}
      style={{
        ...row,
        minHeight,
        gap: sz === 'xs' ? 4 : 6,
        paddingHorizontal: padX,
        paddingVertical: padY,
        borderRadius: radius,
        borderCurve: 'continuous',
        borderWidth,
        borderColor,
        backgroundColor: bg(),
        opacity: p.disabled ? 0.42 : 1,
        cursor: p.disabled ? 'not-allowed' : 'pointer',
        transitionProperty: 'colors, opacity',
        transitionDuration: 120,
      }}
      hoverStyle={p.disabled ? undefined : { backgroundColor: hoverBg() }}
      activeStyle={p.disabled ? undefined : { opacity: 0.72 }}
    >
      <If when={p.icon}>{(i) => <Icon name={i()} size={iconSize} color={iconColor()} />}</If>
      <If when={!p.compact}>
        <Text
          style={{
            fontSize,
            fontWeight: p.primary || p.active ? 600 : 500,
            color: fg(),
            fontSmoothing: 'antialiased',
          }}
        >
          {p.text}
        </Text>
      </If>
    </View>
  );
}

export function Field(p: {
  id: string;
  title: string;
  value: Signal<string>;
  secret?: boolean;
  placeholder?: string;
  submit?: () => void;
}) {
  return (
    <View style={{ gap: 5 }}>
      <Text style={{ ...label, fontSize: 12, color: colors().secondary }}>{p.title}</Text>
      <Input
        testID={p.id}
        value={p.value()}
        placeholder={p.placeholder}
        masked={p.secret}
        autoCorrect={false}
        autoCapitalize="none"
        onChange={(e) => p.value.set(e.value)}
        onSubmit={() => p.submit?.()}
        style={{
          height: 36,
          fontSize: typeScale.base,
          color: colors().ink,
          placeholderColor: colors().muted,
          paddingHorizontal: 10,
          paddingVertical: 6,
          borderRadius: radii.control,
          borderCurve: 'continuous',
          borderWidth: 1,
          borderColor: colors().lineStrong,
          backgroundColor: colors().subtle,
          fontSmoothing: 'antialiased',
        }}
        focusStyle={{ borderColor: colors().accent, backgroundColor: colors().canvas }}
      />
    </View>
  );
}

export function Sheet(p: {
  title: string;
  close: () => void;
  children?: JSX.Element;
  notice?: string;
}) {
  return (
    <Overlay
      onCancel={p.close}
      style={{
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        backgroundColor: '#00000099',
        backdropFilter: 'blur(8px)',
        padding: 20,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <View
        style={{
          width: '100%',
          maxWidth: 720,
          maxHeight: '92%',
          backgroundColor: colors().card,
          borderWidth: 1,
          borderColor: colors().lineStrong,
          borderRadius: radii.modal,
          borderCurve: 'continuous',
          boxShadow: colors().shadowLg,
          padding: 18,
          gap: 14,
        }}
      >
        <View style={{ ...row, paddingBottom: 4, borderBottomWidth: 1, borderColor: colors().line }}>
          <Text
            style={{
              flex: 1,
              fontSize: typeScale.lg,
              fontWeight: 700,
              color: colors().ink,
              fontSmoothing: 'antialiased',
            }}
          >
            {p.title}
          </Text>
          <Action size="xs" icon="close" id="Close" text={t('common.close')} on={p.close} />
        </View>
        <If when={p.notice}>
          <View
            style={{
              paddingHorizontal: 10,
              paddingVertical: 8,
              borderRadius: 8,
              backgroundColor: colors().dangerSoft,
              borderWidth: 1,
              borderColor: colors().danger,
            }}
          >
            <Text style={{ fontSize: 12.5, color: colors().danger }}>{p.notice}</Text>
          </View>
        </If>
        <Scroll
          style={{ flexShrink: 1 }}
          keyboardShouldPersistTaps="handled"
          contentStyle={{ gap: 14, paddingBottom: 8 }}
        >
          {p.children}
        </Scroll>
      </View>
    </Overlay>
  );
}

export function PillSwitch(p: {
  id?: string;
  label: string;
  checked: boolean;
  set: (v: boolean) => void;
  color?: string;
  disabled?: boolean;
}) {
  const activeColor = () => p.color ?? colors().accent;
  return (
    <Switch
      testID={p.id}
      accessibilityLabel={p.label}
      checked={p.checked}
      disabled={p.disabled}
      onChange={(e) => p.set(e.checked)}
      style={{
        cursor: p.disabled ? 'not-allowed' : 'pointer',
        opacity: p.disabled ? 0.45 : 1,
        flexShrink: 0,
      }}
      trackStyle={{
        width: 38,
        height: 22,
        borderRadius: 11,
        padding: 2,
        borderWidth: 1.5,
        borderColor: p.checked ? activeColor() : colors().lineStrong,
        backgroundColor: p.checked ? activeColor() : colors().canvas,
        flexDirection: 'row',
        alignItems: 'center',
        transitionProperty: 'colors',
        transitionDuration: 140,
      }}
      thumbStyle={{
        width: 15,
        height: 15,
        borderRadius: 8,
        backgroundColor: p.checked ? '#FFFFFF' : colors().secondary,
        boxShadow: colors().shadowSm,
        transform: [{ translateX: p.checked ? 16 : 0 }],
        transitionProperty: 'transform, colors',
        transitionDuration: 140,
      }}
    />
  );
}

export function SectionBlock(p: {
  title?: string;
  id?: string;
  first?: boolean;
  gap?: number;
  children?: JSX.Element;
}) {
  return (
    <View testID={p.id} style={{
      gap: p.gap ?? 8,
      paddingTop: p.first ? 0 : 14,
      borderTopWidth: p.first ? 0 : 1,
      borderColor: colors().line,
    }}>
      <If when={p.title}>
        <Text style={{ ...label, fontWeight: 600 }}>{p.title}</Text>
      </If>
      {p.children}
    </View>
  );
}

export function SearchField(p: {
  id: string;
  placeholder: string;
  value: Signal<string>;
  onChange?: (query: string) => void;
}) {
  return (
    <View style={{ ...row, flex: 1, minWidth: 140, height: 32, paddingHorizontal: 9,
      borderRadius: 7, borderWidth: 1, borderColor: colors().lineStrong }}
      focusWithinStyle={{ borderColor: colors().focusRing }}>
      <Icon name="search" size={13} color={colors().muted} />
      <Input testID={p.id} placeholder={p.placeholder} value={p.value()}
        onChange={(e) => {
          p.value.set(e.value);
          p.onChange?.(e.value);
        }}
        style={{ flex: 1, minWidth: 0, height: 28, color: colors().ink, placeholderColor: colors().muted, fontSize: 12.5 }}
      />
    </View>
  );
}

export function Flag(p: {
  divider?: boolean;
  text: string;
  desc?: string;
  checked: boolean;
  set: (v: boolean) => void;
  id?: string;
}) {
  return (
    <View
      style={{
        ...row,
        width: '100%',
        minHeight: 36,
        paddingHorizontal: 2,
        paddingVertical: 8,
        borderTopWidth: p.divider ? 1 : 0,
        borderColor: colors().line,
        justifyContent: 'space-between',
        gap: 12,
      }}
    >
      <View
        testID={p.id ?? p.text}
        onPress={() => p.set(!p.checked)}
        style={{ flex: 1, minWidth: 0, gap: 2, cursor: 'pointer' }}
      >
        <Text style={{ fontSize: 13, fontWeight: 500, color: colors().ink, fontSmoothing: 'antialiased' }}>
          {p.text}
        </Text>
        <If when={p.desc}>
          <Text style={{ fontSize: 11.5, color: colors().muted }}>{p.desc}</Text>
        </If>
      </View>
      <PillSwitch
        id={p.id ? p.id + '-switch' : undefined}
        label={p.text}
        checked={p.checked}
        set={p.set}
      />
    </View>
  );
}

export function BoxCheck(p: Pick<CheckboxProps, 'testID' | 'accessibilityLabel' | 'checked' | 'onChange'>) {
  return (
    <Checkbox
      testID={p.testID}
      accessibilityLabel={p.accessibilityLabel}
      checked={p.checked}
      onChange={p.onChange}
      style={{ cursor: 'pointer', flexShrink: 0 }}
      indicatorStyle={{
        width: 17,
        height: 17,
        borderRadius: 5,
        borderWidth: 1.5,
        borderColor: p.checked ? colors().accent : colors().lineStrong,
        backgroundColor: p.checked ? colors().accent : colors().canvas,
        alignItems: 'center',
        justifyContent: 'center',
      }}
      indicator={p.checked ? <Icon name="check" size={11} color="#FFFFFF" /> : undefined}
    />
  );
}

export function StyledSlider(p: Pick<
  SliderProps, 'testID' | 'accessibilityLabel' | 'min' | 'max' | 'step' | 'value' | 'onChange'
>) {
  return (
    <Slider
      testID={p.testID}
      accessibilityLabel={p.accessibilityLabel}
      min={p.min}
      max={p.max}
      step={p.step}
      value={p.value}
      onChange={p.onChange}
      style={{ width: '100%', height: 24, justifyContent: 'center' }}
      trackStyle={{ width: '100%', height: 24, justifyContent: 'center', cursor: 'pointer' }}
      indicatorStyle={{
        width: '100%',
        height: 6,
        borderRadius: 999,
        backgroundColor: colors().subtle,
        borderWidth: 1,
        borderColor: colors().lineStrong,
      }}
      rangeStyle={{ height: 6, borderRadius: 999, backgroundColor: colors().accent }}
      thumbStyle={{
        width: 16,
        height: 16,
        borderRadius: 8,
        backgroundColor: '#FFFFFF',
        borderWidth: 2,
        borderColor: colors().accent,
        boxShadow: colors().shadowSm,
      }}
    />
  );
}

export function Segments(p: {
  items: string[];
  labels?: Record<string, string>;
  testIDs?: Record<string, string>;
  value: string;
  set: (v: string) => void;
  size?: 'xs' | 'sm';
}) {
  const xs = p.size === 'xs';
  return (
    <ToggleGroup
      style={{
        ...row,
        alignSelf: 'flex-start',
        gap: 2,
        padding: 2,
        backgroundColor: colors().subtle,
        borderWidth: 1,
        borderColor: colors().line,
        borderRadius: 8,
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
                paddingHorizontal: xs ? 7 : 9,
                paddingVertical: xs ? 4 : 5,
                borderRadius: 6,
                borderCurve: 'continuous',
                backgroundColor: active() ? colors().activeRow : 'transparent',
                boxShadow: active() ? colors().shadowSm : undefined,
                cursor: 'pointer',
              }}
            >
              <Text
                style={{
                  fontSize: xs ? 11.5 : 12,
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
