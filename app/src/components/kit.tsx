import { Overlay, Scroll, Text, View, type JSX, type Signal } from 'nsh';
import { Input, Tooltip, Switch, ToggleGroup, Toggle } from 'nsh/base';
import { colors } from '../theme';
import { Icon, type Glyph } from './icons';
export const row = { flexDirection: 'row', alignItems: 'center', gap: 8 } as const;
export const wrap = { ...row, flexWrap: 'wrap' } as const;
export const card = {
  borderWidth: 1,
  get borderColor() {
    return colors().line;
  },
  borderRadius: 16,
  padding: 16,
  gap: 12,
  get backgroundColor() {
    return colors().card;
  },
} as const;
export const label = {
  fontSize: 12,
  fontWeight: 600,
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
}) {
  return (
    <View
      tooltip={
        p.compact ? (
          <Tooltip style={{ padding: 7, backgroundColor: colors().hover, borderRadius: 6 }}>
            <Text style={{ color: colors().ink, fontSize: 12 }}>{p.text}</Text>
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
        gap: 6,
        paddingHorizontal: p.compact ? 8 : 10,
        paddingVertical: 8,
        borderRadius: p.primary ? 11 : 7,
        backgroundColor: p.primary ? colors().accent : p.active ? colors().soft : 'transparent',
        opacity: p.disabled ? 0.45 : 1,
      }}
      hoverStyle={{ backgroundColor: p.primary ? colors().jade : colors().hover }}
      activeStyle={{ opacity: 0.63 }}
    >
      <If when={p.icon}>
        {(i) => (
          <Icon
            name={i()}
            color={
              p.primary
                ? '#fff'
                : p.danger
                  ? colors().danger
                  : p.active
                    ? colors().jade
                    : colors().secondary
            }
          />
        )}
      </If>
      <If when={!p.compact}>
        <Text
          style={{
            fontSize: 13,
            fontWeight: 600,
            color: p.primary
              ? '#FFFFFF'
              : p.danger
                ? colors().danger
                : p.active
                  ? colors().jade
                  : colors().ink,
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
      <Text style={label}>{p.title}</Text>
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
          fontSize: 15,
          color: colors().ink,
          padding: 11,
          borderRadius: 9,
          borderWidth: 1,
          borderColor: colors().line,
          backgroundColor: colors().canvas,
        }}
        focusStyle={{ borderColor: colors().accent }}
      />
    </View>
  );
}
export function Sheet(p: { title: string; close: () => void; children?: JSX.Element; notice?: string }) {
  return (
    <Overlay
      onCancel={p.close}
      style={{
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        backgroundColor: '#030609A0',
        padding: 20,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <View
        style={{
          width: '100%',
          maxWidth: 720,
          maxHeight: '94%',
          backgroundColor: colors().canvas,
          borderRadius: 16,
          padding: 18,
          gap: 14,
        }}
      >
        <View style={row}>
          <Text style={{ flex: 1, fontSize: 21, fontWeight: 700, color: colors().ink }}>{p.title}</Text>
          <Action icon="close" text="Close" on={p.close} />
        </View>
        <If when={p.notice}>
          <Text style={{ color: colors().danger }}>{p.notice}</Text>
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

export function Flag(p: { text: string; checked: boolean; set: (v: boolean) => void }) {
  return (
    <View style={row}>
      <Switch
        accessibilityLabel={p.text}
        checked={p.checked}
        onChange={(e) => p.set(e.checked)}
        checkedStyle={{ backgroundColor: colors().accent }}
      />
      <View testID={p.text} onPress={() => p.set(!p.checked)}>
        <Text style={{ fontSize: 13, color: colors().ink }}>{p.text}</Text>
      </View>
    </View>
  );
}
export function Segments(p: { items: string[]; value: string; set: (v: string) => void }) {
  return (
    <ToggleGroup
      style={{ ...row, gap: 2, padding: 3, backgroundColor: colors().canvas, borderRadius: 8 }}
    >
      <Each of={p.items}>
        {(item) => (
          <Toggle
            accessibilityLabel={item()}
            testID={item()}
            pressed={item() === p.value}
            onChange={() => p.set(item())}
            style={{
              padding: 7,
              borderRadius: 6,
              backgroundColor: item() === p.value ? colors().hover : 'transparent',
            }}
          >
            <Text style={{ ...label, color: item() === p.value ? colors().ink : colors().secondary }}>
              {item()}
            </Text>
          </Toggle>
        )}
      </Each>
    </ToggleGroup>
  );
}
