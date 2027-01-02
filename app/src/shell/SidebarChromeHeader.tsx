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

function HeaderTooltip(label: string) {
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

export function SidebarIconBtn(p: {
  id: string;
  label: string;
  icon: Glyph;
  size?: number;
  active?: boolean;
  on: () => void;
}) {
  return (
    <View
      testID={p.id}
      role="button"
      accessibilityLabel={p.label}
      focusable
      tooltip={HeaderTooltip(p.label)}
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
        size={p.size ?? 14}
        strokeWidth={p.active ? 1.75 : 1.5}
        color={p.active ? colors().ink : colors().secondary}
      />
    </View>
  );
}

/**
 * Shared 2-row full-height left sidebar header (244px column) for Bot & Studio:
 * - Row 1 (38px): macOS traffic lights safe area + sidebar toggle + drag spacer + search + domain create actions
 * - Row 2 (34px): recessed 2-state [Bot | Studio] segmented pill + right filter icon
 */
export function SidebarChromeHeader(props: {
  w: Workspace;
  onToggleSidebar: () => void;
  row1Right?: JSX.Element;
  row2Right?: JSX.Element;
}) {
  const { w } = props;
  const tb = useTitleBar();
  const isBot = () => w.appMode() !== 'terminal' && w.view() === 'Bot';
  const isStudio = () => w.appMode() !== 'terminal' && w.view() === 'Studio';
  const padLeft = () =>
    Math.max(platform.os === 'macos' ? 80 : 10, Math.ceil((tb().left || 0) + 8));

  return (
    <View style={{ flexShrink: 0 }}>
      {/* Row 1: 38px native traffic-light strip + sidebar toggle + search + create */}
      <View
        desktop={{ windowDrag: true }}
        style={{
          height: 38,
          paddingLeft: padLeft(),
          paddingRight: 8,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 2,
        }}
      >
        <SidebarIconBtn
          id="toggle-sidebar-btn"
          label={t('palette.cmd.toggleSidebar')}
          icon="columns"
          on={props.onToggleSidebar}
        />
        <View desktop={{ windowDrag: true }} style={{ flex: 1, height: '100%' }} />
        <SidebarIconBtn
          id="command-palette-btn"
          label={t('palette.trigger')}
          icon="search"
          on={() => w.commandPalette.set(true)}
        />
        {props.row1Right}
      </View>

      {/* Row 2: 34px recessed [Bot | Studio] mode pill + right filter control */}
      <View
        style={{
          height: 34,
          paddingHorizontal: 10,
          gap: 6,
          flexDirection: 'row',
          alignItems: 'center',
        }}
      >
        <View
          testID="app-mode-switcher"
          style={{
            flex: 1,
            height: 27,
            padding: 2,
            borderRadius: 7,
            borderCurve: 'continuous',
            backgroundColor: colors().subtle,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 2,
          }}
        >
          <View
            testID="Bot"
            role="button"
            accessibilityLabel={t('nav.bot')}
            focusable
            onPress={() => {
              w.setAppMode('ai');
              w.setAiView('Bot');
            }}
            hoverStyle={isBot() ? undefined : { backgroundColor: colors().hover }}
            activeStyle={PRESS_SCALE}
            style={{
              flex: 1,
              height: 23,
              borderRadius: 5,
              borderCurve: 'continuous',
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 5,
              backgroundColor: isBot() ? colors().activeRow : 'transparent',
              cursor: 'pointer',
              transitionProperty: 'colors, opacity, transform',
              transitionDuration: MOTION_FAST,
              transitionTimingFunction: EASE_OUT_QUINT,
            }}
          >
            <Icon
              name="bot"
              size={12.5}
              strokeWidth={isBot() ? 1.75 : 1.5}
              color={isBot() ? colors().ink : colors().muted}
            />
            <Text
              style={{
                fontSize: 12,
                fontWeight: isBot() ? 600 : 500,
                color: isBot() ? colors().ink : colors().muted,
                fontSmoothing: 'antialiased',
                numberOfLines: 1,
              }}
            >
              {t('nav.bot')}
            </Text>
          </View>

          <View
            testID="Studio"
            role="button"
            accessibilityLabel={t('nav.studio')}
            focusable
            onPress={() => {
              w.setAppMode('ai');
              w.setAiView('Studio');
            }}
            hoverStyle={isStudio() ? undefined : { backgroundColor: colors().hover }}
            activeStyle={PRESS_SCALE}
            style={{
              flex: 1,
              height: 23,
              borderRadius: 5,
              borderCurve: 'continuous',
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 5,
              backgroundColor: isStudio() ? colors().activeRow : 'transparent',
              cursor: 'pointer',
              transitionProperty: 'colors, opacity, transform',
              transitionDuration: MOTION_FAST,
              transitionTimingFunction: EASE_OUT_QUINT,
            }}
          >
            <Icon
              name="studio"
              size={12.5}
              strokeWidth={isStudio() ? 1.75 : 1.5}
              color={isStudio() ? colors().ink : colors().muted}
            />
            <Text
              style={{
                fontSize: 12,
                fontWeight: isStudio() ? 600 : 500,
                color: isStudio() ? colors().ink : colors().muted,
                fontSmoothing: 'antialiased',
                numberOfLines: 1,
              }}
            >
              {t('nav.studio')}
            </Text>
            <If when={w.runningAgentsCount() > 0}>
              <View
                testID="app-mode-ai-badge"
                style={{ flexDirection: 'row', alignItems: 'center', gap: 2.5 }}
              >
                <StatusDot tone="agent" size={4} />
                <Text
                  style={{
                    fontSize: 10,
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
        </View>

        {props.row2Right}
      </View>
    </View>
  );
}
