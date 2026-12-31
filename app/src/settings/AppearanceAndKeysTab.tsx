import { Clipboard, signal, Text, View } from 'nsh';
import { Input } from 'nsh/base';
import {
  THEMES,
  appearance,
  applyThemePreset,
  colors,
  customTheme,
  exportThemeJson,
  importThemeJson,
  resetCustomTheme,
  scheme,
  themePresetId,
  uiPrefs,
  updateCustomTheme,
  updateUiPrefs,
  type ChatWidth,
  type CornerStyle,
  type Scheme,
  type UiDensity,
} from '../theme';
import { t } from '../i18n';
import { DEFAULT_KEYBINDINGS, type Workspace } from '../workspace';
import { Action, Field, Flag, Segments, card, label, row, wrap } from '../components/kit';
import { Icon } from '../components/icons';

const ACCENT_PRESETS = [
  '#14B8A6',
  '#38BDF8',
  '#8B5CF6',
  '#EC4899',
  '#F59E0B',
  '#22C55E',
  '#EF4444',
  '#2F81F7',
];

const CODE_FONTS = ['Maple Mono NF CN', 'JetBrains Mono', 'SF Mono', 'Menlo'];

export function AppearanceTab(props: { w: Workspace }) {
  const { w } = props;
  const accentHex = signal(customTheme().accent ?? '');
  const canvasHex = signal(customTheme().canvas ?? '');
  const cardHex = signal(customTheme().card ?? '');
  const jsonText = signal('');
  const importOpen = signal(false);
  const status = signal('');

  return (
    <View testID="settings-page-appearance" style={{ gap: 14 }}>
      {/* Color Mode */}
      <View style={card}>
        <Text style={label}>{t('appearance.modeSection')}</Text>
        <Segments
          items={['dark', 'soft-dark', 'light', 'system']}
          labels={{
            dark: t('theme.dark'),
            'soft-dark': t('theme.softDark'),
            light: t('theme.light'),
            system: t('theme.system'),
          }}
          value={scheme()}
          set={(v) => appearance(v as Scheme)}
        />
      </View>

      {/* 10 Built-in Theme Swatch Cards */}
      <View style={card}>
        <View style={{ ...row, gap: 6 }}>
          <Icon name="palette" size={14} color={colors().jade} />
          <Text style={label}>{t('appearance.gallerySection')}</Text>
        </View>
        <View style={{ ...wrap, gap: 8 }}>
          <Each of={THEMES} key={(item) => item.id}>
            {(item) => {
              const active = () => themePresetId() === item().id;
              return (
                <View
                  role="button"
                  testID={'theme-card-' + item().id}
                  accessibilityLabel={item().name}
                  onPress={() => applyThemePreset(item().id)}
                  hoverStyle={{ opacity: 0.92 }}
                  style={{
                    width: 146,
                    padding: 10,
                    borderRadius: 11,
                    borderCurve: 'continuous',
                    backgroundColor: item().palette.canvas,
                    borderWidth: active() ? 2 : 1,
                    borderColor: active() ? item().palette.accent : colors().lineStrong,
                    gap: 8,
                    cursor: 'pointer',
                  }}
                >
                  <View style={{ ...row, gap: 4 }}>
                    <Each of={item().swatches} key="index">
                      {(sw) => (
                        <View
                          style={{
                            width: 14,
                            height: 14,
                            borderRadius: 7,
                            backgroundColor: sw(),
                            borderWidth: 1,
                            borderColor: '#FFFFFF24',
                          }}
                        />
                      )}
                    </Each>
                    <View style={{ flex: 1 }} />
                    <If when={active()}>
                      <Icon name="check" size={13} color={item().palette.accent} />
                    </If>
                  </View>
                  <Text
                    style={{
                      fontSize: 12,
                      fontWeight: 600,
                      color: item().palette.ink,
                      numberOfLines: 1,
                    }}
                  >
                    {item().name}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>
      </View>

      {/* Custom Theme Editor */}
      <View style={card}>
        <Text style={label}>{t('appearance.customSection')}</Text>
        <Text style={{ fontSize: 12, color: colors().secondary }}>
          {t('appearance.accentColor')}
        </Text>
        <View style={{ ...wrap, gap: 8 }}>
          <Each of={ACCENT_PRESETS} key={(hex) => hex}>
            {(hex) => (
              <View
                role="button"
                testID={'accent-swatch-' + hex()}
                accessibilityLabel={hex()}
                onPress={() => {
                  accentHex.set(hex());
                  updateCustomTheme({ accent: hex() });
                }}
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: 12,
                  backgroundColor: hex(),
                  borderWidth: customTheme().accent === hex() ? 2 : 0,
                  borderColor: colors().ink,
                  cursor: 'pointer',
                }}
              />
            )}
          </Each>
        </View>
        <View style={{ ...row, gap: 8 }}>
          <View style={{ flex: 1 }}>
            <Field
              id="custom-accent-hex"
              title="Accent #RRGGBB"
              value={accentHex}
              placeholder="#14B8A6"
              submit={() => updateCustomTheme({ accent: accentHex().trim() || undefined })}
            />
          </View>
          <View style={{ flex: 1 }}>
            <Field
              id="custom-canvas-hex"
              title={t('appearance.canvasTint')}
              value={canvasHex}
              placeholder="#16161B"
              submit={() => updateCustomTheme({ canvas: canvasHex().trim() || undefined })}
            />
          </View>
          <View style={{ flex: 1 }}>
            <Field
              id="custom-card-hex"
              title={t('appearance.cardTint')}
              value={cardHex}
              placeholder="#1C1D24"
              submit={() => updateCustomTheme({ card: cardHex().trim() || undefined })}
            />
          </View>
        </View>
        <View style={{ ...wrap, gap: 6 }}>
          <Action
            size="xs"
            primary
            id="apply-custom-theme"
            text={t('common.save')}
            on={() =>
              updateCustomTheme({
                accent: accentHex().trim() || undefined,
                canvas: canvasHex().trim() || undefined,
                card: cardHex().trim() || undefined,
              })
            }
          />
          <Action
            size="xs"
            variant="subtle"
            id="reset-custom-theme"
            text={t('appearance.resetCustom')}
            on={() => {
              accentHex.set('');
              canvasHex.set('');
              cardHex.set('');
              resetCustomTheme();
            }}
          />
          <Action
            size="xs"
            variant="subtle"
            icon="copy"
            id="export-theme-json"
            text={t('appearance.exportJson')}
            on={() => {
              void Clipboard.writeText(exportThemeJson());
              status.set('✓ JSON');
            }}
          />
          <Action
            size="xs"
            variant="subtle"
            id="toggle-import-theme-json"
            text={t('appearance.importJson')}
            on={() => importOpen.set(!importOpen())}
          />
          <If when={status()}>
            <Text style={{ fontSize: 11.5, color: colors().jade }}>{status()}</Text>
          </If>
        </View>
        <If when={importOpen()}>
          <View style={{ gap: 6 }}>
            <Input
              testID="import-theme-json-input"
              multiline
              placeholder='{"preset":"tokyo-night","custom":{"accent":"#7AA2F7"}}'
              value={jsonText()}
              onChange={(e) => jsonText.set(e.value)}
              style={{
                height: 68,
                padding: 8,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: colors().lineStrong,
                backgroundColor: colors().subtle,
                color: colors().ink,
                fontFamily: 'monospace',
                fontSize: 11.5,
              }}
            />
            <Action
              size="xs"
              primary
              id="confirm-import-theme-json"
              text={t('appearance.importJson')}
              on={() => {
                try {
                  importThemeJson(jsonText());
                  importOpen.set(false);
                  status.set(t('appearance.imported'));
                } catch (e) {
                  w.fail(e);
                }
              }}
            />
          </View>
        </If>
      </View>

      {/* Typography & Layout */}
      <View style={card}>
        <Text style={label}>{t('appearance.typographySection')}</Text>
        <View style={{ ...row, gap: 8 }}>
          <Text style={{ fontSize: 12, color: colors().secondary, width: 110 }}>
            {t('appearance.uiFontSize')}
          </Text>
          <Segments
            size="xs"
            items={['12', '13', '14', '15', '16']}
            labels={{ '12': '12px', '13': '13px', '14': '14px', '15': '15px', '16': '16px' }}
            value={String(uiPrefs().uiFontSize)}
            set={(v) => updateUiPrefs({ uiFontSize: Number(v) })}
          />
        </View>
        <View style={{ ...row, gap: 8 }}>
          <Text style={{ fontSize: 12, color: colors().secondary, width: 110 }}>
            {t('appearance.codeFont')}
          </Text>
          <View style={{ ...wrap, gap: 5, flex: 1 }}>
            <Each of={CODE_FONTS} key={(f) => f}>
              {(f) => (
                <Action
                  size="xs"
                  variant="subtle"
                  active={uiPrefs().codeFont === f()}
                  text={f()}
                  on={() => updateUiPrefs({ codeFont: f() })}
                />
              )}
            </Each>
          </View>
        </View>
        <View style={{ ...row, gap: 8 }}>
          <Text style={{ fontSize: 12, color: colors().secondary, width: 110 }}>
            {t('appearance.density')}
          </Text>
          <Segments
            size="xs"
            items={['compact', 'comfortable', 'spacious']}
            labels={{
              compact: t('appearance.density.compact'),
              comfortable: t('appearance.density.comfortable'),
              spacious: t('appearance.density.spacious'),
            }}
            value={uiPrefs().density}
            set={(v) => updateUiPrefs({ density: v as UiDensity })}
          />
        </View>
        <View style={{ ...row, gap: 8 }}>
          <Text style={{ fontSize: 12, color: colors().secondary, width: 110 }}>
            {t('appearance.chatWidth')}
          </Text>
          <Segments
            size="xs"
            items={['680', '820', '1040', 'full']}
            labels={{
              '680': t('appearance.chatWidth.680'),
              '820': t('appearance.chatWidth.820'),
              '1040': t('appearance.chatWidth.1040'),
              full: t('appearance.chatWidth.full'),
            }}
            value={uiPrefs().chatWidth}
            set={(v) => updateUiPrefs({ chatWidth: v as ChatWidth })}
          />
        </View>
        <View style={{ ...row, gap: 8 }}>
          <Text style={{ fontSize: 12, color: colors().secondary, width: 110 }}>
            {t('appearance.cornerRadius')}
          </Text>
          <Segments
            size="xs"
            items={['sharp', 'standard', 'rounded']}
            labels={{
              sharp: t('appearance.corner.sharp'),
              standard: t('appearance.corner.standard'),
              rounded: t('appearance.corner.rounded'),
            }}
            value={uiPrefs().cornerRadius}
            set={(v) => updateUiPrefs({ cornerRadius: v as CornerStyle })}
          />
        </View>
        <Flag
          id="sync-terminal-theme"
          text={t('appearance.syncTerminal')}
          checked={uiPrefs().syncTerminalTheme}
          set={(syncTerminalTheme) => updateUiPrefs({ syncTerminalTheme })}
        />
      </View>
    </View>
  );
}

export function KeybindingsTab(props: { w: Workspace }) {
  const { w } = props;
  const query = signal('');
  const recordingId = signal<string | null>(null);
  const recordDraft = signal('');

  const filtered = () => {
    const q = query().trim().toLowerCase();
    return DEFAULT_KEYBINDINGS.filter(
      (k) =>
        !q ||
        t(k.labelKey).toLowerCase().includes(q) ||
        w.comboFor(k.id).toLowerCase().includes(q) ||
        k.id.includes(q),
    );
  };

  return (
    <View testID="settings-page-keybindings" style={{ gap: 12 }}>
      <View style={{ ...row, gap: 8 }}>
        <View style={{ flex: 1 }}>
          <Input
            testID="keybindings-search"
            placeholder={t('keys.searchPlaceholder')}
            value={query()}
            onChange={(e) => query.set(e.value)}
            style={{
              height: 34,
              paddingHorizontal: 10,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: colors().lineStrong,
              backgroundColor: colors().subtle,
              color: colors().ink,
              placeholderColor: colors().muted,
              fontSize: 12.5,
            }}
          />
        </View>
        <Action
          size="xs"
          variant="subtle"
          id="reset-all-keybindings"
          text={t('keys.resetAll')}
          on={() => w.resetKeybinding()}
        />
      </View>

      <View style={card}>
        <Each of={filtered()} key={(item) => item.id}>
          {(item) => {
            const isRec = () => recordingId() === item().id;
            const currentCombo = () => w.comboFor(item().id);
            const isCustom = () => !!w.keybindings()[item().id];
            return (
              <View
                style={{
                  ...row,
                  paddingVertical: 7,
                  borderBottomWidth: 1,
                  borderColor: colors().line,
                  gap: 8,
                }}
              >
                <Icon name="keyboard" size={13.5} color={colors().muted} />
                <Text style={{ flex: 1, fontSize: 13, color: colors().ink }}>
                  {t(item().labelKey)}
                </Text>
                <If
                  when={isRec()}
                  else={
                    <View
                      role="button"
                      testID={'keybind-' + item().id}
                      onPress={() => {
                        recordingId.set(item().id);
                        recordDraft.set(currentCombo());
                      }}
                      hoverStyle={{ backgroundColor: colors().hover }}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 4,
                        borderRadius: 7,
                        backgroundColor: colors().subtle,
                        borderWidth: 1,
                        borderColor: isCustom() ? colors().focusRing : colors().lineStrong,
                        cursor: 'pointer',
                      }}
                    >
                      <Text
                        style={{
                          fontFamily: 'monospace',
                          fontSize: 11.5,
                          fontWeight: 600,
                          color: isCustom() ? colors().jade : colors().ink,
                        }}
                      >
                        {currentCombo()}
                      </Text>
                    </View>
                  }
                >
                  <View style={{ ...row, gap: 4 }}>
                    <Input
                      testID={'keybind-record-' + item().id}
                      autoFocus
                      placeholder={t('keys.recording')}
                      value={recordDraft()}
                      onChange={(e) => recordDraft.set(e.value)}
                      onSubmit={() => {
                        if (recordDraft().trim()) w.setKeybinding(item().id, recordDraft().trim());
                        recordingId.set(null);
                      }}
                      style={{
                        width: 110,
                        height: 26,
                        paddingHorizontal: 8,
                        borderRadius: 6,
                        borderWidth: 1,
                        borderColor: colors().accent,
                        backgroundColor: colors().canvas,
                        color: colors().ink,
                        fontFamily: 'monospace',
                        fontSize: 11.5,
                      }}
                    />
                    <Action
                      size="xs"
                      primary
                      text={t('common.save')}
                      on={() => {
                        if (recordDraft().trim()) w.setKeybinding(item().id, recordDraft().trim());
                        recordingId.set(null);
                      }}
                    />
                  </View>
                </If>
                <If when={isCustom()}>
                  <Action
                    size="xs"
                    variant="ghost"
                    text={t('keys.resetOne')}
                    on={() => w.resetKeybinding(item().id)}
                  />
                </If>
              </View>
            );
          }}
        </Each>
      </View>
    </View>
  );
}
