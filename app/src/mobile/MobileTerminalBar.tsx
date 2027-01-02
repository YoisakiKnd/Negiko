import { platform, Scroll, signal, Text, View } from 'nsh';
import { InputAccessoryView } from 'nsh/mobile';
import { colors, isLightMode, uiPrefs } from '../theme';
import { t } from '../i18n';
import type { Pane, Studio } from '../studio';
import { row } from '../components/kit';
import { EASE_OUT_QUINT, MOTION_FAST, PRESS_SCALE } from '../design/motion';
import { monoFont } from '../design/tokens';
import { hapticImpact, hapticSelection } from './haptics';

function ctrlCode(ch: string): string {
  const code = ch.toUpperCase().charCodeAt(0);
  if (code >= 64 && code <= 95) return String.fromCharCode(code - 64);
  return ch;
}

export function MobileTerminalBar(props: { studio: Studio; pane: Pane }) {
  const { studio: s, pane: p } = props;
  const ctrlArmed = signal(false);
  const altArmed = signal(false);

  const useLightBar = () => isLightMode() && uiPrefs().syncTerminalTheme;
  const barBg = () => (useLightBar() ? colors().sidebar : colors().terminalBg);
  const keyBg = () => (useLightBar() ? colors().card : '#1C1E24');
  const keyActiveBg = () => (useLightBar() ? colors().activeRow : '#2A2D36');
  const keyBorder = () => (useLightBar() ? colors().lineStrong : '#FFFFFF18');
  const keyInk = () => (useLightBar() ? colors().ink : '#E8ECF4');
  const keySecondary = () => (useLightBar() ? colors().secondary : '#A6AEBC');

  const sendRaw = (seq: string) => {
    hapticImpact('light');
    let out = seq;
    if (ctrlArmed() && seq.length === 1) {
      out = ctrlCode(seq);
      ctrlArmed.set(false);
    } else if (altArmed() && seq.length === 1) {
      out = '\x1b' + seq;
      altArmed.set(false);
    }
    s.type(p, out);
  };

  const adjustZoom = (delta: number) => {
    const grid = p.grid;
    if (!grid) return;
    hapticSelection();
    const next = Math.min(3.0, Math.max(0.55, Math.round((p.meta().zoom + delta) * 10) / 10));
    grid.setZoom(next);
    p.selection.set(null);
    p.paint();
  };

  const sendToAi = () => {
    hapticImpact('medium');
    const raw = p.grid?.contents() ?? '';
    const last50 = raw.split('\n').slice(-50).join('\n').trim() || '(empty terminal buffer)';
    const chipName = '@terminal';
    s.w.openMobileComposerWithAttachment(
      chipName,
      { type: 'text', text: `@terminal:${p.title()}\n${last50}` },
      t('mobile.termAiPrompt'),
    );
  };

  const KeyCap = (k: {
    id?: string;
    label: string;
    active?: boolean;
    accent?: boolean;
    danger?: boolean;
    on: () => void;
  }) => (
    <View
      role="button"
      testID={k.id}
      accessibilityLabel={k.label}
      onPress={k.on}
      activeStyle={PRESS_SCALE}
      style={{
        position: 'relative',
        height: 31,
        minWidth: 35,
        paddingHorizontal: 9,
        borderRadius: 7,
        borderCurve: 'continuous',
        borderWidth: 1,
        borderColor: k.danger
          ? colors().dangerSoft
          : k.accent
            ? useLightBar()
              ? colors().lineStrong
              : '#5EEAD430'
            : keyBorder(),
        backgroundColor: k.active
          ? keyActiveBg()
          : k.danger
            ? colors().dangerSoft
            : k.accent
              ? useLightBar()
                ? colors().activeRow
                : '#5EEAD41A'
              : keyBg(),
        alignItems: 'center',
        justifyContent: 'center',
        cursor: 'pointer',
        transitionProperty: 'colors, opacity, transform',
        transitionDuration: MOTION_FAST,
        transitionTimingFunction: EASE_OUT_QUINT,
      }}
    >
      <If when={k.active}>
        <View
          style={{
            position: 'absolute',
            top: 4,
            right: 4,
            width: 4,
            height: 4,
            borderRadius: 2,
            backgroundColor: colors().amber,
          }}
        />
      </If>
      <Text
        style={{
          fontFamily: monoFont(),
          fontSize: 11.5,
          fontWeight: k.active || k.accent || k.danger ? 600 : 500,
          color: k.danger
            ? colors().danger
            : k.active || k.accent
              ? keyInk()
              : keySecondary(),
        }}
      >
        {k.label}
      </Text>
    </View>
  );

  const renderKeys = (withIds: boolean) => (
    <Scroll
      horizontal
      style={{
        height: 44,
        backgroundColor: barBg(),
        borderTopWidth: 1,
        borderColor: colors().line,
      }}
      contentStyle={{
        ...row,
        paddingHorizontal: 8,
        paddingVertical: 6,
        gap: 6,
      }}
    >
      <KeyCap id={withIds ? 'mobile-key-esc' : undefined} label="ESC" on={() => sendRaw('\x1b')} />
      <KeyCap id={withIds ? 'mobile-key-tab' : undefined} label="TAB" on={() => sendRaw('\t')} />
      <KeyCap
        id={withIds ? 'mobile-key-ctrl' : undefined}
        label="CTRL"
        active={ctrlArmed()}
        on={() => {
          hapticSelection();
          ctrlArmed.set(!ctrlArmed());
          if (ctrlArmed()) altArmed.set(false);
        }}
      />
      <KeyCap
        id={withIds ? 'mobile-key-alt' : undefined}
        label="ALT"
        active={altArmed()}
        on={() => {
          hapticSelection();
          altArmed.set(!altArmed());
          if (altArmed()) ctrlArmed.set(false);
        }}
      />
      <KeyCap
        id={withIds ? 'mobile-key-ctrl-c' : undefined}
        label="Ctrl+C"
        danger
        on={() => {
          ctrlArmed.set(false);
          altArmed.set(false);
          hapticImpact('medium');
          s.type(p, '\x03');
        }}
      />
      <KeyCap id={withIds ? 'mobile-key-c' : undefined} label="C" on={() => sendRaw('c')} />
      <KeyCap id={withIds ? 'mobile-key-d' : undefined} label="D" on={() => sendRaw('d')} />
      <KeyCap id={withIds ? 'mobile-key-up' : undefined} label="↑" on={() => sendRaw('\x1b[A')} />
      <KeyCap id={withIds ? 'mobile-key-down' : undefined} label="↓" on={() => sendRaw('\x1b[B')} />
      <KeyCap id={withIds ? 'mobile-key-left' : undefined} label="←" on={() => sendRaw('\x1b[D')} />
      <KeyCap id={withIds ? 'mobile-key-right' : undefined} label="→" on={() => sendRaw('\x1b[C')} />
      <KeyCap id={withIds ? 'mobile-key-pipe' : undefined} label="|" on={() => sendRaw('|')} />
      <KeyCap id={withIds ? 'mobile-key-slash' : undefined} label="/" on={() => sendRaw('/')} />
      <KeyCap id={withIds ? 'mobile-key-dash' : undefined} label="-" on={() => sendRaw('-')} />
      <KeyCap id={withIds ? 'mobile-key-tilde' : undefined} label="~" on={() => sendRaw('~')} />
      <KeyCap id={withIds ? 'mobile-term-zoom-out' : undefined} label="A-" on={() => adjustZoom(-0.1)} />
      <KeyCap id={withIds ? 'mobile-term-zoom-in' : undefined} label="A+" on={() => adjustZoom(0.1)} />
      <KeyCap
        id={withIds ? 'mobile-term-send-ai' : undefined}
        label={t('mobile.termSendAi')}
        accent
        on={sendToAi}
      />
    </Scroll>
  );

  return (
    <View testID="mobile-terminal-keybar" style={{ flexShrink: 0 }}>
      {renderKeys(true)}
      <If when={platform.os === 'ios'}>
        <InputAccessoryView nativeID="negiko-term-accessory">
          {renderKeys(false)}
        </InputAccessoryView>
      </If>
    </View>
  );
}
