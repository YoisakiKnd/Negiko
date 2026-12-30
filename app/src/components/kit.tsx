import { Overlay, Scroll, Text, View, type JSX, type Signal } from 'nsh';
import { Input } from 'nsh/base';
export const ink = '#192D28',
  jade = '#126A54',
  muted = '#566A62',
  line = '#DCE5DF',
  wash = '#EDF4F0',
  paper = '#FCFDFB',
  tint = '#D4F2E5',
  danger = '#993E2D';
export const row = { flexDirection: 'row', alignItems: 'center', gap: 8 } as const;
export const wrap = { ...row, flexWrap: 'wrap' } as const;
export const card = {
  borderWidth: 1,
  borderColor: line,
  borderRadius: 16,
  padding: 16,
  gap: 12,
  backgroundColor: '#FFFFFF',
} as const;
export const label = { fontSize: 12, fontWeight: 600, color: muted } as const;
export function Action(p: {
  text: string;
  on: () => void;
  id?: string;
  active?: boolean;
  primary?: boolean;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <View
      testID={p.id}
      role="button"
      accessibilityLabel={p.text}
      focusable
      onPress={() => {
        if (!p.disabled) p.on();
      }}
      style={{
        paddingHorizontal: 13,
        paddingVertical: 9,
        borderRadius: 12,
        backgroundColor: p.primary ? jade : p.active ? tint : wash,
        opacity: p.disabled ? 0.45 : 1,
      }}
      hoverStyle={{ opacity: 0.82 }}
      activeStyle={{ opacity: 0.63 }}
    >
      <Text
        style={{
          fontSize: 13,
          fontWeight: 600,
          color: p.primary ? '#FFFFFF' : p.danger ? danger : p.active ? jade : ink,
        }}
      >
        {p.text}
      </Text>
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
          color: ink,
          padding: 11,
          borderRadius: 9,
          borderWidth: 1,
          borderColor: line,
          backgroundColor: paper,
        }}
        focusStyle={{ borderColor: jade }}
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
        backgroundColor: '#10281F66',
        padding: 20,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <View
        style={{
          width: '100%',
          maxWidth: 650,
          maxHeight: '94%',
          backgroundColor: paper,
          borderRadius: 22,
          padding: 18,
          gap: 14,
        }}
      >
        <View style={row}>
          <Text style={{ flex: 1, fontSize: 21, fontWeight: 700, color: ink }}>{p.title}</Text>
          <Action text="Close" on={p.close} />
        </View>
        <If when={p.notice}>
          <Text style={{ color: danger }}>{p.notice}</Text>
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
