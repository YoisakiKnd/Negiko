import { signal, Text, View } from 'nsh';
import { Input } from 'nsh/base';
import { colors, updateUiPrefs } from '../theme';
import { t } from '../i18n';
import type {
  TerminalCursorStyle,
  TerminalStartupMode,
  Workspace,
} from '../workspace';
import {
  Action,
  Flag,
  SectionBlock,
  Segments,
  StyledSlider,
  label,
  radii,
  row,
  typeScale,
  wrap,
} from '../components/kit';

const FONT_PRESETS = ['Maple Mono NF CN', 'JetBrains Mono', 'SF Mono', 'Menlo'];
const SCROLLBACK_OPTIONS = ['2000', '10000', '50000', '100000'];

export function TerminalSettingsTab(props: { w: Workspace }) {
  const { w } = props;
  const prefs = () => w.terminalPrefs();
  const shellIntegration = () => w.v7Settings().terminal.shell_integration;
  const customFont = signal(prefs().fontFamily);

  const saveFont = (family: string) => {
    const clean = family.trim();
    if (!clean) return;
    customFont.set(clean);
    w.updateTerminalPrefs({ fontFamily: clean });
    updateUiPrefs({ codeFont: clean });
  };

  return (
    <View testID="settings-page-terminal" style={{ gap: 14 }}>
      {/* Startup Mode & Switcher Shortcut */}
      <SectionBlock first title={t('termSettings.startupSection')}>
        <Text style={{ fontSize: 12, color: colors().secondary }}>
          {t('termSettings.startupMode')}
        </Text>
        <Segments
          items={['ai', 'terminal', 'last']}
          labels={{
            ai: t('termSettings.startupAi'),
            terminal: t('termSettings.startupTerminal'),
            last: t('termSettings.startupLast'),
          }}
          testIDs={{
            ai: 'terminal-startup-ai',
            terminal: 'terminal-startup-terminal',
            last: 'terminal-startup-last',
          }}
          value={prefs().startupMode}
          set={(v) => w.updateTerminalPrefs({ startupMode: v as TerminalStartupMode })}
        />
        <Text style={{ fontSize: 11.5, color: colors().muted }}>
          {t('termSettings.startupHint')}
        </Text>

        {/* Read-only switcher shortcut row */}
        <View
          testID="terminal-switcher-shortcut-row"
          style={{
            ...row,
            width: '100%',
            minHeight: 38,
            paddingHorizontal: 2,
            paddingVertical: 8,
            borderTopWidth: 1,
            borderColor: colors().line,
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text style={{ fontSize: 13, fontWeight: 500, color: colors().ink }}>
              {t('termSettings.switcherShortcut')}
            </Text>
            <Text style={{ fontSize: 11.5, color: colors().muted }}>
              {t('termSettings.switcherShortcutDesc')}
            </Text>
          </View>
          <View
            testID="terminal-switcher-shortcut-keycap"
            style={{
              paddingHorizontal: 8,
              paddingVertical: 3,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: colors().lineStrong,
              backgroundColor: colors().subtle,
            }}
          >
            <Text
              style={{
                fontFamily: 'monospace',
                fontSize: 11.5,
                fontWeight: 600,
                color: colors().ink,
              }}
            >
              ⌘⇧E
            </Text>
          </View>
        </View>
      </SectionBlock>

      {/* Shell Integration */}
      <SectionBlock title={t('termSettings.shellSection')}>
        <Flag
          id="terminal-shell-integration"
          text={t('termSettings.shellIntegration')}
          desc={t('termSettings.shellIntegrationDesc')}
          checked={shellIntegration()}
          set={(next) => void w.patchV7Settings({ terminal: { shell_integration: next } })}
        />
      </SectionBlock>

      {/* Font, Cursor & Scrollback */}
      <SectionBlock title={t('termSettings.renderSection')}>
        <Text style={{ ...label }}>{t('termSettings.fontFamily')}</Text>
        <View style={{ ...wrap, gap: 6 }}>
          <Each of={FONT_PRESETS} key={(f) => f}>
            {(font) => (
              <Action
                size="xs"
                variant="subtle"
                id={'terminal-font-preset-' + font().toLowerCase().replace(/[^a-z0-9]+/g, '-')}
                active={prefs().fontFamily === font()}
                text={font()}
                on={() => saveFont(font())}
              />
            )}
          </Each>
        </View>
        <View style={{ ...row, gap: 8 }}>
          <Input
            testID="terminal-font-family-input"
            accessibilityLabel={t('termSettings.fontFamily')}
            value={customFont()}
            placeholder="Maple Mono NF CN"
            autoCorrect={false}
            autoCapitalize="none"
            onChange={(e) => customFont.set(e.value)}
            onSubmit={() => saveFont(customFont())}
            style={{
              flex: 1,
              height: 32,
              fontSize: typeScale.sm,
              color: colors().ink,
              placeholderColor: colors().muted,
              paddingHorizontal: 10,
              borderRadius: radii.control,
              borderCurve: 'continuous',
              borderWidth: 1,
              borderColor: colors().lineStrong,
              backgroundColor: colors().subtle,
            }}
            focusStyle={{ borderColor: colors().accent, backgroundColor: colors().canvas }}
          />
          <Action
            size="sm"
            primary
            id="terminal-font-family-save"
            text={t('common.save')}
            on={() => saveFont(customFont())}
          />
        </View>

        {/* Font Size */}
        <View style={{ gap: 4, paddingTop: 4 }}>
          <View style={{ ...row, justifyContent: 'space-between' }}>
            <Text style={{ fontSize: 12, color: colors().secondary }}>
              {t('termSettings.fontSize')}
            </Text>
            <Text
              testID="terminal-font-size-value"
              style={{
                fontFamily: 'monospace',
                fontSize: 12,
                fontWeight: 600,
                color: colors().ink,
                fontVariant: ['tabular-nums'],
              }}
            >
              {prefs().fontSize + 'px'}
            </Text>
          </View>
          <StyledSlider
            testID="terminal-font-size-slider"
            accessibilityLabel={t('termSettings.fontSize')}
            min={10}
            max={24}
            step={1}
            value={prefs().fontSize}
            onChange={(e) => {
              const raw = Array.isArray(e.value) ? e.value[0] : e.value;
              const size = Math.round(raw);
              w.updateTerminalPrefs({ fontSize: size });
              updateUiPrefs({ terminalFontSize: size });
            }}
          />
        </View>

        <Flag
          divider
          id="terminal-ligatures"
          text={t('termSettings.ligatures')}
          desc={t('termSettings.ligaturesDesc')}
          checked={prefs().ligatures}
          set={(ligatures) => w.updateTerminalPrefs({ ligatures })}
        />

        {/* Cursor Style & Blink */}
        <View
          style={{
            gap: 8,
            paddingTop: 8,
            borderTopWidth: 1,
            borderColor: colors().line,
          }}
        >
          <Text style={{ fontSize: 12, color: colors().secondary }}>
            {t('termSettings.cursorStyle')}
          </Text>
          <Segments
            items={['block', 'bar', 'underline']}
            labels={{
              block: t('termSettings.cursorBlock'),
              bar: t('termSettings.cursorBar'),
              underline: t('termSettings.cursorUnderline'),
            }}
            testIDs={{
              block: 'terminal-cursor-block',
              bar: 'terminal-cursor-bar',
              underline: 'terminal-cursor-underline',
            }}
            value={prefs().cursorStyle}
            set={(v) => w.updateTerminalPrefs({ cursorStyle: v as TerminalCursorStyle })}
          />
          <Flag
            id="terminal-cursor-blink"
            text={t('termSettings.cursorBlink')}
            checked={prefs().cursorBlink}
            set={(cursorBlink) => {
              w.updateTerminalPrefs({ cursorBlink });
              void w.patchV7Settings({ chat: { cursor_blink: cursorBlink } });
            }}
          />
        </View>

        {/* Scrollback */}
        <View
          style={{
            gap: 8,
            paddingTop: 8,
            borderTopWidth: 1,
            borderColor: colors().line,
          }}
        >
          <Text style={{ fontSize: 12, color: colors().secondary }}>
            {t('termSettings.scrollback')}
          </Text>
          <Segments
            items={SCROLLBACK_OPTIONS}
            labels={{
              '2000': '2,000',
              '10000': '10,000',
              '50000': '50,000',
              '100000': '100,000',
            }}
            testIDs={{
              '2000': 'terminal-scrollback-2000',
              '10000': 'terminal-scrollback-10000',
              '50000': 'terminal-scrollback-50000',
              '100000': 'terminal-scrollback-100000',
            }}
            value={String(prefs().scrollbackLines)}
            set={(v) => w.updateTerminalPrefs({ scrollbackLines: Number(v) })}
          />
        </View>

        <Text style={{ fontSize: 11, color: colors().muted, lineHeight: 16, paddingTop: 4 }}>
          {t('termSettings.storedNote')}
        </Text>
      </SectionBlock>
    </View>
  );
}
