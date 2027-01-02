import { Scroll, Text, View, type JSX, type Signal } from 'nsh';
import {
  Checkbox, Input, Slider, Switch, Tooltip,
  type CheckboxProps, type SliderProps,
} from 'nsh/base';
import { colors } from '../theme';
import { t } from '../i18n';
import { Icon, type Glyph } from './icons';
import { densityMetrics, fontScale, radiusTokens } from '../design/tokens';
import { EASE_FLUID, MOTION_FAST, PRESS_SCALE, SPRING_TACTILE } from '../design/motion';
import { ModalSurface } from '../design/ModalSurface';
import { QuietSegments } from '../design/Primitives';

export const typeScale = {
  get xs() {
    return fontScale().xs;
  },
  get sm() {
    return fontScale().sm;
  },
  get base() {
    return fontScale().base;
  },
  get lg() {
    return fontScale().lg;
  },
  get xl() {
    return fontScale().xl;
  },
};

export const radii = {
  get control() {
    return radiusTokens().control;
  },
  get panel() {
    return radiusTokens().panel;
  },
  get modal() {
    return radiusTokens().modal;
  },
};

export const row = { flexDirection: 'row', alignItems: 'center', gap: 8 } as const;
export const wrap = { ...row, flexWrap: 'wrap' } as const;

export const card = {
  borderWidth: 1,
  get borderColor() {
    return colors().line;
  },
  get borderRadius() {
    return radiusTokens().panel;
  },
  borderCurve: 'continuous' as const,
  get padding() {
    return densityMetrics().cardPad;
  },
  gap: 10,
  get backgroundColor() {
    return colors().card;
  },
} as const;

export const label = {
  get fontSize() {
    return fontScale().sm;
  },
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
  const dm = () => densityMetrics();
  const fs = () => fontScale();
  const padX = () =>
    p.compact
      ? sz === 'xs'
        ? 5
        : sz === 'md'
          ? 8
          : 6
      : sz === 'xs'
        ? Math.max(7, dm().padX - 2)
        : sz === 'md'
          ? dm().padX + 2
          : dm().padX;
  const padY = () =>
    p.compact
      ? sz === 'xs'
        ? 4
        : sz === 'md'
          ? 6
          : 5
      : sz === 'xs'
        ? Math.max(3, dm().padY - 1)
        : sz === 'md'
          ? dm().padY + 1
          : dm().padY;
  const minHeight = () =>
    sz === 'xs' ? dm().controlXs : sz === 'md' ? dm().controlMd : dm().controlSm;
  const fontSize = () => (sz === 'xs' ? fs().xs : sz === 'md' ? fs().base : fs().sm);
  const iconSize = sz === 'xs' ? 13 : sz === 'md' ? 15 : 14;
  const radius = () => radiusTokens().control;

  const isSolid = () => p.primary || variant === 'solid';
  const bg = () => {
    if (isSolid()) return p.danger ? colors().danger : colors().accent;
    if (p.active) return p.danger ? colors().dangerSoft : colors().activeRow;
    if (variant === 'subtle') return colors().subtle;
    return 'transparent';
  };
  const borderWidth = variant === 'outline' ? 1 : 0;
  const borderColor = () => (variant === 'outline' ? colors().lineStrong : 'transparent');
  const hoverBg = () => {
    if (isSolid()) return p.danger ? colors().danger : colors().accentHover;
    if (p.danger) return colors().dangerSoft;
    return colors().hover;
  };
  const fg = () => {
    if (isSolid()) return p.danger ? '#FFFFFF' : colors().onAccent;
    if (p.danger) return colors().danger;
    return colors().ink;
  };
  const iconColor = () => {
    if (isSolid()) return p.danger ? '#FFFFFF' : colors().onAccent;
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
              borderRadius: radius(),
              boxShadow: colors().shadowSm,
            }}
          >
            <Text style={{ color: colors().ink, fontSize: fs().xs, fontSmoothing: 'antialiased' }}>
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
        minHeight: minHeight(),
        gap: sz === 'xs' ? 4 : 6,
        paddingHorizontal: padX(),
        paddingVertical: padY(),
        borderRadius: radius(),
        borderCurve: 'continuous',
        borderWidth,
        borderColor: borderColor(),
        backgroundColor: bg(),
        opacity: p.disabled ? 0.4 : 1,
        cursor: p.disabled ? 'not-allowed' : 'pointer',
        transitionProperty: 'colors, opacity, transform',
        transitionDuration: MOTION_FAST,
        transitionTimingFunction: SPRING_TACTILE,
      }}
      hoverStyle={p.disabled ? undefined : { backgroundColor: hoverBg() }}
      activeStyle={p.disabled ? undefined : PRESS_SCALE}
    >
      <If when={p.icon}>{(i) => <Icon name={i()} size={iconSize} color={iconColor()} />}</If>
      <If when={!p.compact}>
        <Text
          style={{
            fontSize: fontSize(),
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
  const fs = () => fontScale();
  const dm = () => densityMetrics();
  return (
    <View style={{ gap: 5 }}>
      <Text style={{ ...label, fontSize: fs().sm, color: colors().secondary }}>{p.title}</Text>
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
    <ModalSurface variant="sheet" maxWidth={720} padding={18} gap={14} onClose={p.close}>
      <View style={{ ...row, paddingBottom: 6, borderBottomWidth: 1, borderColor: colors().line }}>
        <Text
          style={{
            flex: 1,
            fontSize: fontScale().lg,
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
            borderRadius: radiusTokens().control,
            backgroundColor: colors().dangerSoft,
            borderWidth: 1,
            borderColor: colors().danger,
          }}
        >
          <Text style={{ fontSize: fontScale().sm, color: colors().danger }}>{p.notice}</Text>
        </View>
      </If>
      <Scroll
        style={{ flexShrink: 1 }}
        keyboardShouldPersistTaps="handled"
        contentStyle={{ gap: 14, paddingBottom: 8 }}
      >
        {p.children}
      </Scroll>
    </ModalSurface>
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
  const thumbActive = () => (p.color ? '#FFFFFF' : colors().onAccent);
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
        transitionDuration: MOTION_FAST,
        transitionTimingFunction: EASE_FLUID,
      }}
      thumbStyle={{
        width: 15,
        height: 15,
        borderRadius: 8,
        backgroundColor: p.checked ? thumbActive() : colors().secondary,
        boxShadow: colors().shadowSm,
        transform: [{ translateX: p.checked ? 16 : 0 }],
        transitionProperty: 'transform, colors',
        transitionTimingFunction: SPRING_TACTILE,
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
    <View
      testID={p.id}
      style={{
        gap: p.gap ?? 8,
        paddingTop: p.first ? 0 : 14,
        borderTopWidth: p.first ? 0 : 1,
        borderColor: colors().line,
      }}
    >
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
  const fs = () => fontScale();
  const dm = () => densityMetrics();
  return (
    <View
      style={{
        ...row,
        flex: 1,
        minWidth: 140,
        height: dm().controlMd,
        paddingHorizontal: 9,
        borderRadius: radiusTokens().control,
        borderCurve: 'continuous',
        borderWidth: 1,
        borderColor: colors().lineStrong,
        backgroundColor: colors().subtle,
      }}
      focusWithinStyle={{ borderColor: colors().focusRing }}
    >
      <Icon name="search" size={13} color={colors().muted} />
      <Input
        testID={p.id}
        placeholder={p.placeholder}
        value={p.value()}
        onChange={(e) => {
          p.value.set(e.value);
          p.onChange?.(e.value);
        }}
        style={{
          flex: 1,
          minWidth: 0,
          height: dm().controlMd - 4,
          color: colors().ink,
          placeholderColor: colors().muted,
          fontSize: fs().sm,
        }}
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
  const fs = () => fontScale();
  return (
    <View
      style={{
        ...row,
        width: '100%',
        minHeight: densityMetrics().rowHeight + 2,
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
        <Text
          style={{
            fontSize: fs().base,
            fontWeight: 500,
            color: colors().ink,
            fontSmoothing: 'antialiased',
          }}
        >
          {p.text}
        </Text>
        <If when={p.desc}>
          <Text style={{ fontSize: fs().xs, color: colors().muted }}>{p.desc}</Text>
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

export function BoxCheck(
  p: Pick<CheckboxProps, 'testID' | 'accessibilityLabel' | 'checked' | 'onChange'>,
) {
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
      indicator={p.checked ? <Icon name="check" size={11} color={colors().onAccent} /> : undefined}
    />
  );
}

export function StyledSlider(
  p: Pick<
    SliderProps,
    'testID' | 'accessibilityLabel' | 'min' | 'max' | 'step' | 'value' | 'onChange'
  >,
) {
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
        height: 5,
        borderRadius: 999,
        backgroundColor: colors().subtle,
        borderWidth: 1,
        borderColor: colors().lineStrong,
      }}
      rangeStyle={{ height: 5, borderRadius: 999, backgroundColor: colors().accent }}
      thumbStyle={{
        width: 15,
        height: 15,
        borderRadius: 8,
        backgroundColor: colors().ink,
        borderWidth: 2,
        borderColor: colors().canvas,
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
  return <QuietSegments {...p} />;
}
