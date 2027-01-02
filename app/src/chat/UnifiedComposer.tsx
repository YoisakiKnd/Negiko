import { Image, View, type JSX } from 'nsh';
import { Input, type InputProps } from 'nsh/base';
import { chatMaxWidth, colors } from '../theme';
import { Action, row, wrap } from '../components/kit';
import { Icon } from '../components/icons';
import { EASE_OUT_QUINT, MOTION_FAST, PRESS_SCALE } from '../design/motion';
import type { Block } from '../types';

export type ComposerAttachment = { name: string; block: Block };

const imageSource = (b: Block) =>
  b.type === 'image' ? 'data:' + b.mime_type + ';base64,' + b.data_base64 : '';

/**
 * Unified Frosted Titanium floating input capsule shared by Bot and Studio CLI Agent.
 * Bottom bar keeps only `[+]` + voice on left and quiet model/context + monochrome circular `[↑]` on right.
 */
export function UnifiedComposer(p: {
  inputId: string;
  controlBarId?: string;
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onPaste?: InputProps['onPaste'];
  attachments: ComposerAttachment[];
  onRemoveAttachment: (index: number) => void;
  topSlot?: JSX.Element;
  leftControls?: JSX.Element;
  metaControls?: JSX.Element;
  rightControls?: JSX.Element;
  running: boolean;
  canSend: boolean;
  disabled?: boolean;
  sendId: string;
  sendLabel: string;
  stopId: string;
  stopLabel: string;
  onSend: () => void;
  onStop: () => void;
  customActionSlot?: JSX.Element;
}) {
  const inputHeight = () => {
    const val = p.value || '';
    if (!val) return 34;
    let visualLines = 0;
    for (const line of val.split(/\r?\n/)) {
      visualLines += Math.max(1, Math.ceil(line.length / 66));
    }
    return Math.min(148, Math.max(34, 14 + visualLines * 20));
  };

  return (
    <View
      focusWithinStyle={{ borderColor: colors().focusRing }}
      style={{
        backgroundColor: colors().card,
        borderRadius: 12,
        borderCurve: 'continuous',
        borderWidth: 1,
        borderColor: colors().lineStrong,
        paddingHorizontal: 12,
        paddingTop: 8,
        paddingBottom: 6,
        gap: 4,
        width: '100%',
        maxWidth: chatMaxWidth() ?? 780,
        alignSelf: 'center',
        transitionProperty: 'colors',
        transitionDuration: MOTION_FAST,
        transitionTimingFunction: EASE_OUT_QUINT,
      }}
    >
      {p.topSlot}

      <If when={p.attachments.length > 0}>
        <View style={{ ...wrap, gap: 4 }}>
          <Each of={p.attachments}>
            {(f, i) => (
              <View style={row}>
                <If when={f().block.type === 'image'}>
                  <Image
                    src={imageSource(f().block)}
                    style={{ width: 32, height: 32, borderRadius: 6 }}
                  />
                </If>
                <Action
                  size="xs"
                  variant="subtle"
                  text={f().name}
                  icon="close"
                  on={() => p.onRemoveAttachment(i())}
                />
              </View>
            )}
          </Each>
        </View>
      </If>

      <Input
        testID={p.inputId}
        pasteMaxSize={p.onPaste ? 4 * 1024 * 1024 : undefined}
        onPaste={p.onPaste}
        multiline
        submitBehavior="submit"
        placeholder={p.placeholder}
        value={p.value}
        onSubmit={p.onSubmit}
        onChange={(e) => p.onChange(e.value)}
        style={{
          height: inputHeight(),
          paddingHorizontal: 2,
          paddingVertical: 3,
          fontSize: 13.5,
          lineHeight: 20,
          color: colors().ink,
          placeholderColor: colors().muted,
          fontSmoothing: 'antialiased',
        }}
      />

      <View
        testID={p.controlBarId}
        style={{ ...wrap, minHeight: 26, gap: 4, alignItems: 'center' }}
      >
        {p.leftControls}
        {p.metaControls}
        <View style={{ flex: 1 }} />
        {p.rightControls}

        <If
          when={p.customActionSlot}
          else={
            <If
              when={p.running}
              else={
                <View
                  role="button"
                  testID={p.sendId}
                  accessibilityLabel={p.sendLabel}
                  onPress={() => {
                    if (!p.disabled) p.onSend();
                  }}
                  hoverStyle={
                    p.disabled
                      ? undefined
                      : { backgroundColor: p.canSend ? colors().accentHover : colors().hover }
                  }
                  activeStyle={p.disabled ? undefined : PRESS_SCALE}
                  style={{
                    width: 26,
                    height: 26,
                    borderRadius: 13,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: p.canSend ? colors().accent : colors().subtle,
                    opacity: p.disabled ? 0.42 : 1,
                    transform: [{ scale: p.canSend ? 1 : 0.93 }],
                    cursor: p.disabled ? 'not-allowed' : 'pointer',
                    transitionProperty: 'colors, opacity, transform',
                    transitionDuration: MOTION_FAST,
                    transitionTimingFunction: EASE_OUT_QUINT,
                  }}
                >
                  <Icon
                    name="arrowUp"
                    size={13}
                    strokeWidth={1.8}
                    color={p.canSend ? colors().onAccent : colors().muted}
                  />
                </View>
              }
            >
              <View
                role="button"
                testID={p.stopId}
                accessibilityLabel={p.stopLabel}
                onPress={p.onStop}
                hoverStyle={{ opacity: 0.85 }}
                activeStyle={PRESS_SCALE}
                style={{
                  width: 26,
                  height: 26,
                  borderRadius: 13,
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: colors().dangerSoft,
                  borderWidth: 1,
                  borderColor: colors().danger,
                  cursor: 'pointer',
                  transitionProperty: 'opacity, transform',
                  transitionDuration: MOTION_FAST,
                  transitionTimingFunction: EASE_OUT_QUINT,
                }}
              >
                <Icon name="stop" size={11} color={colors().danger} />
              </View>
            </If>
          }
        >
          {p.customActionSlot}
        </If>
      </View>
    </View>
  );
}
