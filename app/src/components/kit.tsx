import { Overlay, Scroll, Text, View, type JSX, type Signal } from 'nsh';
import { Input, Tooltip, Switch, ToggleGroup, Toggle } from 'nsh/base';
import { colors } from '../theme';
import { t } from '../i18n';
import { Icon, type Glyph } from './icons';

export const row = { flexDirection: 'row', alignItems: 'center', gap: 8 } as const;
export const wrap = { ...row, flexWrap: 'wrap' } as const;

export const card = {
  borderWidth: 1,
  get borderColor() {
    return colors().line;
  },
  borderRadius: 12,
  borderCurve: 'continuous' as const,
  padding: 14,
  gap: 10,
  get backgroundColor() {
    return colors().card;
  },
} as const;

export const label = {
  fontSize: 12,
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
        ? 9
        : 6
    : sz === 'xs'
      ? 7
      : sz === 'md'
        ? 12
        : 9;
  const padY = p.compact
    ? sz === 'xs'
      ? 4
      : sz === 'md'
        ? 8
        : 6
    : sz === 'xs'
      ? 4
      : sz === 'md'
        ? 8
        : 6;
  const fontSize = sz === 'xs' ? 11.5 : sz === 'md' ? 13.5 : 12.5;
  const iconSize = sz === 'xs' ? 13 : sz === 'md' ? 16 : 15;
  const radius = p.pill ? 999 : p.primary ? 9 : sz === 'xs' ? 6 : 7;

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
    if (p.primary || variant === 'solid') return '#FFFFFF';
    if (p.danger) return colors().danger;
    if (p.active) return colors().ink;
    return colors().ink;
  };
  const iconColor = () => {
    if (p.primary || variant === 'solid') return '#FFFFFF';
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
          height: 34,
          fontSize: 13,
          color: colors().ink,
          placeholderColor: colors().muted,
          paddingHorizontal: 10,
          paddingVertical: 6,
          borderRadius: 8,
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
          borderRadius: 16,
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
              fontSize: 16,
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

export function Flag(p: { text: string; checked: boolean; set: (v: boolean) => void; id?: string }) {
  return (
    <View style={row}>
      <Switch
        accessibilityLabel={p.text}
        checked={p.checked}
        onChange={(e) => p.set(e.checked)}
        checkedStyle={{ backgroundColor: colors().accent }}
      />
      <View testID={p.id ?? p.text} onPress={() => p.set(!p.checked)} style={{ cursor: 'pointer' }}>
        <Text style={{ fontSize: 13, color: colors().ink, fontSmoothing: 'antialiased' }}>
          {p.text}
        </Text>
      </View>
    </View>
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
