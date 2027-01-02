import { platform, Text, View, type JSX } from 'nsh';
import { Tooltip } from 'nsh/base';
import { colors } from '../theme';
import { t } from '../i18n';
import type { Workspace } from '../workspace';
import { Icon, type Glyph } from '../components/icons';
import { useTitleBar } from '../components/Chrome';
import { StatusDot } from '../design/Primitives';
import { fontScale, radiusTokens } from '../design/tokens';
import { EASE_OUT_QUINT, MOTION_FAST, PRESS_SCALE } from '../design/motion';

function StageTooltip(label: string) {
  return (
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
      <Text
        style={{
          color: colors().ink,
          fontSize: fontScale().xs,
          fontSmoothing: 'antialiased',
        }}
      >
        {label}
      </Text>
    </Tooltip>
  );
}

function StageIconBtn(p: {
  id: string;
  label: string;
  icon: Glyph;
  active?: boolean;
  on: () => void;
}) {
  return (
    <View
      testID={p.id}
      role="button"
      accessibilityLabel={p.label}
      focusable
      tooltip={StageTooltip(p.label)}
      onPress={p.on}
      hoverStyle={{ backgroundColor: p.active ? colors().activeRow : colors().hover }}
      activeStyle={PRESS_SCALE}
      style={{
        width: 26,
        height: 26,
        borderRadius: 6,
        borderCurve: 'continuous',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: p.active ? colors().activeRow : 'transparent',
        cursor: 'pointer',
        flexShrink: 0,
        transitionProperty: 'colors, opacity, transform',
        transitionDuration: MOTION_FAST,
        transitionTimingFunction: EASE_OUT_QUINT,
      }}
    >
      <Icon
        name={p.icon}
        size={14}
        strokeWidth={p.active ? 1.75 : 1.5}
        color={p.active ? colors().ink : colors().secondary}
      />
    </View>
  );
}

/**
 * Borderless 38px main-stage header (Alma / Herdr style).
 * - Automatically takes over macOS traffic-light padding & global controls whenever
 *   the left sidebar is collapsed or in full-screen Terminal mode.
 * - Houses the right-aligned compact [AI | Terminal] 2-state capsule + monochrome 14px actions.
 */
export function StageHeaderBar(props: {
  w: Workspace;
  sidebarExpanded?: boolean;
  onToggleSidebar?: () => void;
  backgroundColor?: string;
  left?: JSX.Element;
  right?: JSX.Element;
}) {
  const { w } = props;
  const tb = useTitleBar();
  const isTerm = () => w.appMode() === 'terminal';
  const isBot = () => !isTerm() && w.view() === 'Bot';
  const isStudio = () => !isTerm() && w.view() === 'Studio';
  const needTrafficClearance = () => isTerm() || !props.sidebarExpanded;
  const needFallbackGlobal = () => !isTerm() && !props.sidebarExpanded;

  const padLeft = () =>
    needTrafficClearance()
      ? Math.max(platform.os === 'macos' ? 80 : 12, Math.ceil((tb().left || 0) + 10))
      : 16;
  const padRight = () => Math.max(12, Math.ceil((tb().right || 0) + 10));

  return (
    <View
      testID="stage-header-bar"
      desktop={{ windowDrag: true }}
      style={{
        height: 38,
        flexShrink: 0,
        borderBottomWidth: 0,
        backgroundColor: props.backgroundColor ?? colors().canvas,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingLeft: padLeft(),
        paddingRight: padRight(),
      }}
    >
      {/* Fallback sidebar toggle & [Bot | Studio] buttons ONLY when left sidebar is collapsed/unmounted */}
      <If when={needFallbackGlobal()}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <If when={props.onToggleSidebar}>
            <StageIconBtn
              id="toggle-sidebar-btn"
              label={t('palette.cmd.toggleSidebar')}
              icon="columns"
              on={() => props.onToggleSidebar?.()}
            />
          </If>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              height: 24,
              padding: 2,
              gap: 1,
              borderRadius: 6,
              borderCurve: 'continuous',
              backgroundColor: colors().subtle,
            }}
          >
            <View
              testID="Bot"
              role="button"
              accessibilityLabel={t('nav.bot')}
              onPress={() => {
                w.setAppMode('ai');
                w.setAiView('Bot');
              }}
              hoverStyle={isBot() ? undefined : { backgroundColor: colors().hover }}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                height: 20,
                paddingHorizontal: 7,
                gap: 4,
                borderRadius: 4,
                backgroundColor: isBot() ? colors().activeRow : 'transparent',
                cursor: 'pointer',
              }}
            >
              <Icon name="bot" size={12} color={isBot() ? colors().ink : colors().muted} />
              <Text
                style={{
                  fontSize: 11,
                  fontWeight: isBot() ? 600 : 500,
                  color: isBot() ? colors().ink : colors().muted,
                }}
              >
                {t('nav.bot')}
              </Text>
            </View>
            <View
              testID="Studio"
              role="button"
              accessibilityLabel={t('nav.studio')}
              onPress={() => {
                w.setAppMode('ai');
                w.setAiView('Studio');
              }}
              hoverStyle={isStudio() ? undefined : { backgroundColor: colors().hover }}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                height: 20,
                paddingHorizontal: 7,
                gap: 4,
                borderRadius: 4,
                backgroundColor: isStudio() ? colors().activeRow : 'transparent',
                cursor: 'pointer',
              }}
            >
              <Icon name="studio" size={12} color={isStudio() ? colors().ink : colors().muted} />
              <Text
                style={{
                  fontSize: 11,
                  fontWeight: isStudio() ? 600 : 500,
                  color: isStudio() ? colors().ink : colors().muted,
                }}
              >
                {t('nav.studio')}
              </Text>
            </View>
          </View>
          <If when={props.left}>
            <View style={{ width: 1, height: 14, backgroundColor: colors().line }} />
          </If>
        </View>
      </If>

      {/* Left contextual breadcrumb / tab strip */}
      <View
        desktop={{ windowDrag: true }}
        style={{
          flex: 1,
          minWidth: 0,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 6,
        }}
      >
        {props.left}
      </View>

      {/* Right [Chat | Terminal] capsule + monochrome domain tools */}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 }}>
        <View
          testID="app-mode-switcher"
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            height: 24,
            padding: 2,
            gap: 1,
            borderRadius: 6,
            borderCurve: 'continuous',
            backgroundColor: colors().subtle,
            flexShrink: 0,
          }}
        >
          <View
            testID="app-mode-ai"
            role="button"
            accessibilityLabel={t('appMode.ai')}
            onPress={() => w.setAppMode('ai')}
            hoverStyle={!isTerm() ? undefined : { backgroundColor: colors().hover }}
            activeStyle={PRESS_SCALE}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              height: 20,
              paddingHorizontal: 8,
              gap: 4,
              borderRadius: 4,
              backgroundColor: !isTerm() ? colors().activeRow : 'transparent',
              cursor: 'pointer',
              transitionProperty: 'colors, opacity, transform',
              transitionDuration: MOTION_FAST,
              transitionTimingFunction: EASE_OUT_QUINT,
            }}
          >
            <Text
              style={{
                fontSize: 11,
                fontWeight: !isTerm() ? 600 : 500,
                color: !isTerm() ? colors().ink : colors().muted,
                fontSmoothing: 'antialiased',
              }}
            >
              {t('appMode.ai')}
            </Text>
            <If when={w.runningAgentsCount() > 0}>
              <View
                testID="app-mode-ai-badge"
                style={{ flexDirection: 'row', alignItems: 'center', gap: 2.5 }}
              >
                <StatusDot tone="agent" size={4} />
                <Text
                  style={{
                    fontSize: 9.5,
                    fontWeight: 600,
                    color: colors().agentGlow,
                    fontVariant: ['tabular-nums'],
                  }}
                >
                  {String(w.runningAgentsCount())}
                </Text>
              </View>
            </If>
          </View>
          <View
            testID="app-mode-terminal"
            role="button"
            accessibilityLabel={t('appMode.terminal')}
            onPress={() => w.setAppMode('terminal')}
            hoverStyle={isTerm() ? undefined : { backgroundColor: colors().hover }}
            activeStyle={PRESS_SCALE}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              height: 20,
              paddingHorizontal: 8,
              borderRadius: 4,
              backgroundColor: isTerm() ? colors().activeRow : 'transparent',
              cursor: 'pointer',
              transitionProperty: 'colors, opacity, transform',
              transitionDuration: MOTION_FAST,
              transitionTimingFunction: EASE_OUT_QUINT,
            }}
          >
            <Text
              style={{
                fontSize: 11,
                fontWeight: isTerm() ? 600 : 500,
                color: isTerm() ? colors().ink : colors().muted,
                fontSmoothing: 'antialiased',
              }}
            >
              {t('appMode.terminal')}
            </Text>
          </View>
        </View>

        <If when={props.right}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3, flexShrink: 0 }}>
            {props.right}
          </View>
        </If>

        {/* Global fallback icons when sidebar is unmounted (collapsed AI mode or full-screen Terminal) */}
        <If when={isTerm() || needFallbackGlobal()}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2, flexShrink: 0 }}>
            <StageIconBtn
              id="command-palette-btn"
              label={t('palette.trigger')}
              icon="search"
              on={() => w.commandPalette.set(true)}
            />
            <StageIconBtn
              id={isTerm() ? 'terminal-settings-btn' : 'Settings'}
              label={t('nav.settings')}
              icon="settings"
              active={!!w.settings()}
              on={() =>
                w.openSettings(
                  isTerm() ? 'Terminal' : w.host && !w.account() ? 'Providers' : 'Account',
                )
              }
            />
          </View>
        </If>
      </View>
    </View>
  );
}
