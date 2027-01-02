import { computed, effect, platform, Scroll, signal, Storage, Text, View } from 'nsh';
import { ContextMenu, Input, ResizablePanel, ResizablePanelGroup } from 'nsh/base';
import { colors } from '../theme';
import { appLocale, t, tPolicy } from '../i18n';
import type { Resident } from '../resident';
import type { Pane } from '../studio';
import type { SshHostProfile } from '../types';
import type { Workspace } from '../workspace';
import { compactAge } from '../sessions';
import { Action, card, row } from '../components/kit';
import { Icon } from '../components/icons';
import { SidebarFooter, useTitleBar } from '../components/Chrome';
import { SessionSidebar, SshHostsPanel } from '../components/SessionSidebar';
import { SidebarIconBtn } from './SidebarChromeHeader';
import { SidebarQuotaPill } from './SidebarQuotaCard';
import { FluidReveal, StatusDot } from '../design/Primitives';
import { EASE_FLUID, MOTION_FAST, PRESS_SCALE, SPRING_TACTILE } from '../design/motion';

const BOTS_ZONE_HEIGHT_KEY = 'negiko.orca.bots.height';
const SSH_ZONE_HEIGHT_KEY = 'negiko.orca.ssh.height';
const SSH_ZONE_COLLAPSED_KEY = 'negiko.orca.ssh.collapsed';

function normalizeOrcaTopicTitle(raw: string | undefined, isDefault: boolean): string {
  if (!raw || raw === 'New thread' || raw === 'Default topic' || raw === 'New topic') {
    return isDefault ? t('orca.homeChat') : t('bot.newThread');
  }
  return raw;
}

/**
 * Orca-style permanent dual-zone left sidebar:
 * - Row 1 (38px): macOS traffic-light clearance + toggle + quick chat + command palette
 * - Upper Zone: Bots (2-line Orca rows with expandable topic sub-rows & rooms)
 * - 1px hairline divider
 * - Lower Zone: Projects (embedded SessionSidebar with project trees, sessions & SSH hosts)
 * - Bottom: SidebarQuotaCard + SidebarFooter
 */
export function UnifiedOrcaSidebar(props: {
  w: Workspace;
  compact?: boolean;
  onToggleSidebar: () => void;
  onHideDrawer: () => void;
  onCreateBot: () => void;
  onEditBot: (bot: Resident) => void;
  onCreateRoom: () => void;
  onOpenStudioLauncher: (kind: 'pin' | 'acp' | 'pty') => void;
  onChildSession: (parent: Pane) => void;
  onAddSsh: () => void;
  onEditSsh: (node: string, host: SshHostProfile) => void;
  onPinSsh: (node: string, host: SshHostProfile) => void;
}) {
  const { w } = props;
  const s = w.studio;
  const tb = useTitleBar();
  const query = signal('');
  const searchOpen = signal(false);
  const expandedBots = signal<Set<string>>(new Set());
  const machinesOpen = signal(false);
  const now = signal(Date.now());
  const botsZoneHeight = signal<number>(250);
  const sshZoneHeight = signal<number>(128);
  const sshCollapsed = signal<boolean>(false);
  let botsResizeTimer: ReturnType<typeof setTimeout> | undefined;
  let sshResizeTimer: ReturnType<typeof setTimeout> | undefined;

  queueMicrotask(() => {
    void Storage.getItem(BOTS_ZONE_HEIGHT_KEY)
      .then((raw) => {
        const n = raw ? Number(raw) : NaN;
        if (Number.isFinite(n) && n >= 96 && n <= 680) botsZoneHeight.set(Math.round(n));
      })
      .catch(() => {});
    void Storage.getItem(SSH_ZONE_HEIGHT_KEY)
      .then((raw) => {
        const n = raw ? Number(raw) : NaN;
        if (Number.isFinite(n) && n >= 68 && n <= 340) sshZoneHeight.set(Math.round(n));
      })
      .catch(() => {});
    void Storage.getItem(SSH_ZONE_COLLAPSED_KEY)
      .then((raw) => {
        if (raw === '1') sshCollapsed.set(true);
      })
      .catch(() => {});
  });

  const saveBotsZoneHeight = (nextSize: number) => {
    const clamped = Math.max(96, Math.min(680, Math.round(nextSize)));
    botsZoneHeight.set(clamped);
    if (botsResizeTimer) clearTimeout(botsResizeTimer);
    botsResizeTimer = setTimeout(() => {
      void Storage.setItem(BOTS_ZONE_HEIGHT_KEY, String(clamped));
    }, 180);
  };

  const saveSshZoneHeight = (nextSize: number) => {
    const clamped = Math.max(68, Math.min(340, Math.round(nextSize)));
    sshZoneHeight.set(clamped);
    if (sshResizeTimer) clearTimeout(sshResizeTimer);
    sshResizeTimer = setTimeout(() => {
      void Storage.setItem(SSH_ZONE_HEIGHT_KEY, String(clamped));
    }, 180);
  };

  const toggleSshCollapsed = () => {
    const next = !sshCollapsed();
    sshCollapsed.set(next);
    void Storage.setItem(SSH_ZONE_COLLAPSED_KEY, next ? '1' : '0');
  };

  const tickActive = computed(() => w.uiActive() && w.bots().length > 0);
  effect(() => {
    if (!tickActive()) return;
    const timer = setInterval(() => now.set(Date.now()), 30_000);
    return () => clearInterval(timer);
  });

  const toggleBotTopics = (botId: string) => {
    expandedBots.update((prev) => {
      const next = new Set(prev);
      if (next.has(botId)) next.delete(botId);
      else next.add(botId);
      return next;
    });
  };

  const sortedBots = () => {
    const pinned = w.pinnedBotIds();
    const q = query().trim().toLowerCase();
    const list = w.bots().filter((b) => {
      if (!q) return true;
      return (
        b.spec().name +
        ' ' +
        b.spec().workspace_dir +
        ' ' +
        b.spec().model +
        ' ' +
        b.spec().agent
      )
        .toLowerCase()
        .includes(q);
    });
    return [...list].sort((a, b) => {
      const aWait = a.approval() ? 1 : 0;
      const bWait = b.approval() ? 1 : 0;
      if (aWait !== bWait) return bWait - aWait;
      const aPin = pinned.includes(a.spec().id) ? 1 : 0;
      const bPin = pinned.includes(b.spec().id) ? 1 : 0;
      return bPin - aPin;
    });
  };

  const openBot = (bot: Resident) => {
    w.setAppMode('ai');
    w.setAiView('Bot');
    w.activeRoom.set(null);
    void w.run(() => w.select(bot));
    props.onHideDrawer();
  };

  const openTopic = (bot: Resident, topicId: string) => {
    w.setAppMode('ai');
    w.setAiView('Bot');
    w.activeRoom.set(null);
    void w.run(async () => {
      await w.select(bot);
      if (bot.activeTopicId() !== topicId) {
        await bot.switchTopic(topicId);
      }
    });
    props.onHideDrawer();
  };

  const createTopic = (bot: Resident) => {
    w.setAppMode('ai');
    w.setAiView('Bot');
    w.activeRoom.set(null);
    void w.run(async () => {
      await w.select(bot);
      await bot.newTopic();
    });
    props.onHideDrawer();
  };

  const padLeft = () =>
    Math.max(platform.os === 'macos' ? 80 : 10, Math.ceil((tb().left || 0) + 8));

  const botZoneActive = () => w.appMode() !== 'terminal' && w.view() === 'Bot';
  const selectedNode = () =>
    w.nodes.find((n) => n.node_id === s.selectedNode()) ?? w.nodes[0];
  const machineSummary = () =>
    t('nav.machinesOnline', { count: w.nodes.length }) +
    (selectedNode() && s.latency()[selectedNode()!.node_id] != null
      ? ' · ' + s.latency()[selectedNode()!.node_id] + 'ms'
      : '');

  return (
    <View
      testID="unified-orca-sidebar"
      style={{
        flex: 1,
        minHeight: 0,
        backgroundColor: colors().sidebar,
        borderRightWidth: props.compact ? 0 : 1,
        borderColor: colors().line,
      }}
    >
      {/* Row 1: 38px native traffic-light strip (or compact drawer header) */}
      <If
        when={!props.compact}
        else={
          <View
            style={{
              ...row,
              height: 36,
              paddingHorizontal: 10,
              gap: 6,
              borderBottomWidth: 1,
              borderColor: colors().line,
              flexShrink: 0,
            }}
          >
            <Action
              size="xs"
              id="Back to panes"
              text={t('sidebar.backToPanes')}
              on={props.onHideDrawer}
            />
            <View style={{ flex: 1 }} />
            <SidebarIconBtn
              id="command-palette-btn"
              label={t('palette.trigger')}
              icon="search"
              on={() => w.commandPalette.set(true)}
            />
          </View>
        }
      >
        <View
          desktop={{ windowDrag: true }}
          style={{
            height: 38,
            paddingLeft: padLeft(),
            paddingRight: 8,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 2,
            flexShrink: 0,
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
        </View>
      </If>

      {/* 3-Zone Vertically Resizable Sidebar: Bots / Projects / SSH Hosts */}
      <ResizablePanelGroup
        testID="orca-zones-split"
        axis="vertical"
        style={{ flex: 1, minHeight: 0 }}
        handleAccessibilityLabel={t('quota.resizeBotsProjects')}
        handleStyle={{ height: 5, backgroundColor: 'transparent' }}
        renderHandle={(ctx) => {
          const active = ctx.state !== 'idle';
          return (
            <View
              testID={ctx.index === 0 ? 'orca-zones-resize-handle' : `orca-zones-resize-handle-${ctx.index}`}
              style={{
                width: '100%',
                height: '100%',
                alignItems: 'center',
                justifyContent: 'center',
                position: 'relative',
              }}
            >
              <View
                style={{
                  width: '100%',
                  height: active ? 2 : 1,
                  backgroundColor: active ? colors().agentGlow : colors().line,
                  transitionProperty: 'colors',
                  transitionDuration: MOTION_FAST,
                  transitionTimingFunction: EASE_FLUID,
                }}
              />
              <If when={active}>
                <View
                  style={{
                    position: 'absolute',
                    width: 28,
                    height: 3,
                    borderRadius: 2,
                    backgroundColor: colors().agentGlow,
                  }}
                />
              </If>
            </View>
          );
        }}
      >
        <ResizablePanel
          size={botsZoneHeight()}
          minSize={96}
          onResize={(e) => saveBotsZoneHeight(e.size)}
        >
          {/* Upper Zone: Bots + Expandable Sub-Topics + Rooms */}
          <View
            testID="orca-bots-zone"
            style={{
              flex: 1,
              minHeight: 0,
              paddingTop: 2,
            }}
          >
        {/* Bots Section Header (28px) */}
        <View
          style={{
            ...row,
            height: 28,
            paddingLeft: 10,
            paddingRight: 8,
            gap: 3,
            flexShrink: 0,
          }}
        >
          <View
            role="button"
            testID="Bot"
            accessibilityLabel={t('nav.bot')}
            onPress={() => {
              w.setAppMode('ai');
              w.setAiView('Bot');
            }}
            hoverStyle={{ backgroundColor: colors().hover }}
            style={{
              ...row,
              height: 22,
              paddingHorizontal: 5,
              borderRadius: 5,
              cursor: 'pointer',
            }}
          >
            <Text
              style={{
                fontSize: 11.5,
                fontWeight: 600,
                color: botZoneActive() ? colors().ink : colors().muted,
                fontSmoothing: 'antialiased',
              }}
            >
              {appLocale() === 'zh-CN' ? t('bot.rosterTitle') : 'Bots'}
            </Text>
          </View>
          <View style={{ flex: 1 }} />
          <View
            role="button"
            testID="bot-search-toggle"
            accessibilityLabel={t('bot.searchPlaceholder')}
            onPress={() => searchOpen.set(!searchOpen())}
            hoverStyle={{ backgroundColor: colors().hover }}
            style={{
              width: 22,
              height: 22,
              borderRadius: 5,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: searchOpen() || !!query() ? colors().activeRow : 'transparent',
              cursor: 'pointer',
            }}
          >
            <Icon name="search" size={12} color={colors().secondary} />
          </View>
          <View
            role="button"
            testID="new-bot-room-btn"
            accessibilityLabel={t('bot.newRoom')}
            onPress={props.onCreateRoom}
            hoverStyle={{ backgroundColor: colors().hover }}
            style={{
              width: 22,
              height: 22,
              borderRadius: 5,
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
            }}
          >
            <Icon name="users" size={12} color={colors().secondary} />
          </View>
          <View
            role="button"
            testID="+ New Bot"
            accessibilityLabel={t('bot.newBot')}
            onPress={props.onCreateBot}
            hoverStyle={{ backgroundColor: colors().hover }}
            activeStyle={PRESS_SCALE}
            style={{
              ...row,
              height: 22,
              paddingHorizontal: 5,
              gap: 3,
              borderRadius: 5,
              cursor: 'pointer',
            }}
          >
            <Icon name="plus" size={11} color={colors().secondary} />
            <Text
              style={{
                fontSize: 11,
                fontWeight: 500,
                color: colors().secondary,
                fontSmoothing: 'antialiased',
              }}
            >
              {t('bot.newBot')}
            </Text>
          </View>
        </View>

        <If when={searchOpen() || !!query()}>
          <View style={{ paddingHorizontal: 8, paddingBottom: 4 }}>
            <View
              focusWithinStyle={{ backgroundColor: colors().activeRow }}
              style={{
                ...row,
                height: 26,
                backgroundColor: colors().subtle,
                paddingHorizontal: 8,
                borderRadius: 6,
                borderCurve: 'continuous',
                gap: 6,
              }}
            >
              <Icon name="search" size={12} color={colors().muted} />
              <Input
                testID="search-bots"
                placeholder={t('bot.searchPlaceholder')}
                value={query()}
                onChange={(e) => query.set(e.value)}
                style={{
                  flex: 1,
                  height: 24,
                  fontSize: 12,
                  color: colors().ink,
                  placeholderColor: colors().muted,
                }}
              />
            </View>
          </View>
        </If>

        <Scroll
          style={{ flex: 1, minHeight: 0 }}
          contentStyle={{ paddingHorizontal: 8, paddingBottom: 8, gap: 2 }}
        >
          {/* Rooms */}
          <If when={w.botRooms().length > 0}>
            <View style={{ gap: 1, paddingBottom: 4 }}>
              <Text
                style={{
                  fontSize: 10.5,
                  fontWeight: 600,
                  color: colors().muted,
                  paddingHorizontal: 8,
                  paddingVertical: 2,
                }}
              >
                {t('bot.roomsSection')}
              </Text>
              <Each of={w.botRooms()} key={(r) => r.id}>
                {(rm) => {
                  const active = () => botZoneActive() && w.activeRoom()?.id === rm().id;
                  return (
                    <View
                      role="button"
                      testID={'bot-room-row-' + rm().id}
                      onPress={() => {
                        w.setAppMode('ai');
                        w.setAiView('Bot');
                        w.activeRoom.set(rm());
                        props.onHideDrawer();
                      }}
                      hoverStyle={{ backgroundColor: active() ? colors().activeRow : colors().hover }}
                      style={{
                        ...row,
                        height: 28,
                        paddingHorizontal: 8,
                        borderRadius: 7,
                        borderCurve: 'continuous',
                        gap: 7,
                        backgroundColor: active() ? colors().activeRow : 'transparent',
                        cursor: 'pointer',
                      }}
                    >
                      <Icon name="users" size={13} color={active() ? colors().ink : colors().muted} />
                      <Text
                        style={{
                          flex: 1,
                          fontSize: 12.5,
                          fontWeight: active() ? 600 : 400,
                          color: active() ? colors().ink : colors().secondary,
                          numberOfLines: 1,
                          fontSmoothing: 'antialiased',
                        }}
                      >
                        {rm().title ?? rm().name ?? 'Room'}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </If>

          {/* Two-line Orca Bot Rows */}
          <Each of={sortedBots()} key={(b) => b.spec().id}>
            {(b) => {
              const botId = () => b().spec().id;
              const selected = () => botZoneActive() && !w.activeRoom() && w.selected() === b();
              const pinned = () => w.pinnedBotIds().includes(botId());
              const isExpanded = () => expandedBots().has(botId());
              const rawColor = () => b().spec().color?.trim() || '';
              const avatarBg = () =>
                /^#[0-9a-fA-F]{6}$/.test(rawColor()) ? rawColor() + '24' : colors().subtle;
              const dotTone = (): 'pending' | 'online' | null =>
                b().approval() ? 'pending' : b().running() ? 'online' : null;
              const subtitle = () =>
                b().snippet()?.trim() || b().spec().model || b().spec().agent || t('bot.newThread');
              const ageText = () =>
                b().updated() ? compactAge(b().updated(), now(), b().running(), appLocale()) : '';
              const ctxOpen = signal(false);

              return (
                <View style={{ gap: 1 }}>
                  <ContextMenu
                    open={ctxOpen()}
                    onOpenChange={(e) => ctxOpen.set(e.open)}
                    popupStyle={{
                      ...card,
                      padding: 5,
                      gap: 2,
                      width: 204,
                      borderColor: colors().lineStrong,
                      boxShadow: colors().shadowMd,
                    }}
                    trigger={
                      <View
                        hoverStyle={{ backgroundColor: selected() ? colors().activeRow : colors().hover }}
                        style={{
                          paddingLeft: 7,
                          paddingRight: 4,
                          paddingVertical: 6,
                          borderRadius: 8,
                          borderCurve: 'continuous',
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 4,
                          backgroundColor: selected() ? colors().activeRow : 'transparent',
                          transitionProperty: 'colors',
                          transitionDuration: MOTION_FAST,
                          transitionTimingFunction: EASE_FLUID,
                        }}
                      >
                    <View
                      role="button"
                      testID={'orca-bot-row-' + botId()}
                      accessibilityLabel={b().spec().name}
                      onPress={() => openBot(b())}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 8,
                        cursor: 'pointer',
                      }}
                    >
                      {/* 32x32 Rounded Avatar Tile */}
                      <View
                        style={{
                          position: 'relative',
                          width: 32,
                          height: 32,
                          borderRadius: 9,
                          borderCurve: 'continuous',
                          backgroundColor: avatarBg(),
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexShrink: 0,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 12.5,
                            fontWeight: 600,
                            color: colors().ink,
                            fontSmoothing: 'antialiased',
                          }}
                        >
                          {b().spec().badge || b().spec().name.slice(0, 1).toUpperCase()}
                        </Text>
                        <If when={dotTone()}>
                          {(tone) => (
                            <View
                              style={{
                                position: 'absolute',
                                right: -1.5,
                                bottom: -1.5,
                                padding: 1.5,
                                borderRadius: 6,
                                backgroundColor: colors().sidebar,
                              }}
                            >
                              <StatusDot tone={tone()} size={5.5} />
                            </View>
                          )}
                        </If>
                      </View>

                      {/* 2-line info: Name + Age, Snippet */}
                      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                        <View style={{ ...row, gap: 4 }}>
                          <Text
                            style={{
                              flex: 1,
                              fontSize: 13,
                              fontWeight: 600,
                              color: colors().ink,
                              opacity: selected() ? 1 : 0.9,
                              numberOfLines: 1,
                              fontSmoothing: 'antialiased',
                            }}
                          >
                            {b().spec().name}
                          </Text>
                          <If when={b().spec().ssh_host_id}>
                            {(sshId) => (
                              <Text
                                testID={'bot-roster-ssh-' + sshId()}
                                style={{
                                  fontSize: 10,
                                  color: colors().muted,
                                  maxWidth: 48,
                                  numberOfLines: 1,
                                  flexShrink: 0,
                                }}
                              >
                                {w.studio.sshHostLabel(b().spec().node_id, sshId())}
                              </Text>
                            )}
                          </If>
                          <If when={pinned()}>
                            <Icon name="star" size={9.5} color={colors().amber} />
                          </If>
                          <If when={ageText()}>
                            <Text
                              style={{
                                fontSize: 11,
                                fontVariant: ['tabular-nums'],
                                color: colors().muted,
                                flexShrink: 0,
                              }}
                            >
                              {ageText()}
                            </Text>
                          </If>
                        </View>
                        <Text
                          style={{
                            fontSize: 11.5,
                            color: colors().muted,
                            numberOfLines: 1,
                            fontSmoothing: 'antialiased',
                          }}
                        >
                          {subtitle()}
                        </Text>
                      </View>
                    </View>

                    {/* Expand / Collapse topics chevron */}
                    <View
                      role="button"
                      testID={'bot-topics-toggle-' + botId()}
                      accessibilityLabel={t('orca.expandTopics')}
                      onPress={() => toggleBotTopics(botId())}
                      hoverStyle={{ backgroundColor: colors().activeRow }}
                      style={{
                        width: 20,
                        height: 20,
                        borderRadius: 5,
                        alignItems: 'center',
                        justifyContent: 'center',
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      <View
                        style={{
                          transform: [{ rotate: isExpanded() ? '90deg' : '0deg' }],
                          transitionProperty: 'transform',
                          transitionTimingFunction: SPRING_TACTILE,
                        }}
                      >
                        <Icon name="chevronRight" size={11.5} color={colors().muted} />
                      </View>
                    </View>
                      </View>
                    }
                  >
                    <View testID={'bot-ctx-menu-' + botId()} style={{ gap: 2 }}>
                      <Action
                        size="xs"
                        variant="ghost"
                        icon="sliders"
                        id={'bot-ctx-settings-' + botId()}
                        disabled={b().running()}
                        text={t('bot.ctxSettings')}
                        on={() => {
                          ctxOpen.set(false);
                          props.onEditBot(b());
                        }}
                      />
                      <Action
                        size="xs"
                        variant="ghost"
                        icon="plus"
                        id={'bot-ctx-new-topic-' + botId()}
                        text={t('bot.newTopicBtn')}
                        on={() => {
                          ctxOpen.set(false);
                          createTopic(b());
                        }}
                      />
                      <Action
                        size="xs"
                        variant="ghost"
                        icon="star"
                        id={'bot-ctx-pin-' + botId()}
                        text={pinned() ? t('bot.ctxUnpin') : t('bot.ctxPin')}
                        on={() => {
                          ctxOpen.set(false);
                          w.togglePinBot(botId());
                        }}
                      />
                      <Action
                        size="xs"
                        variant="ghost"
                        icon="trash"
                        id={'bot-ctx-clear-' + botId()}
                        disabled={b().running()}
                        text={t('bot.clearContext')}
                        on={() => {
                          ctxOpen.set(false);
                          void w.run(async () => {
                            b().reset();
                            await w.persist(b());
                          });
                        }}
                      />
                      <View
                        style={{
                          height: 1,
                          backgroundColor: colors().line,
                          marginVertical: 2,
                          marginHorizontal: 4,
                        }}
                      />
                      <Action
                        size="xs"
                        variant="ghost"
                        icon="settings"
                        id={'bot-ctx-manage-all-' + botId()}
                        text={t('bot.ctxManageAll')}
                        on={() => {
                          ctxOpen.set(false);
                          w.openSettings('Bots');
                        }}
                      />
                    </View>
                  </ContextMenu>

                  {/* Indented Orca sub-topic rows */}
                  <If when={isExpanded()}>
                    <FluidReveal
                      testID={'bot-topics-list-' + botId()}
                      offsetY={-4}
                      style={{ paddingLeft: 36, paddingRight: 4, gap: 1, paddingBottom: 3 }}
                    >
                      <Each of={b().topics()} key={(tp) => tp.id}>
                        {(topic, idx) => {
                          const topicActive = () =>
                            selected() && b().activeTopicId() === topic().id;
                          const isHome = () =>
                            idx() === b().topics().length - 1 || topic().id === 'default';
                          const tpAge = () =>
                            topic().updated
                              ? compactAge(topic().updated!, now(), false, appLocale())
                              : '';
                          return (
                            <View
                              role="button"
                              testID={'bot-topic-row-' + topic().id}
                              onPress={() => openTopic(b(), topic().id)}
                              hoverStyle={{
                                backgroundColor: topicActive()
                                  ? colors().activeRow
                                  : colors().hover,
                              }}
                              style={{
                                ...row,
                                height: 25,
                                paddingHorizontal: 7,
                                borderRadius: 6,
                                borderCurve: 'continuous',
                                gap: 6,
                                backgroundColor: topicActive()
                                  ? colors().activeRow
                                  : 'transparent',
                                cursor: 'pointer',
                              }}
                            >
                              <Icon
                                name={isHome() ? 'home' : 'messageSquare'}
                                size={11.5}
                                color={topicActive() ? colors().ink : colors().muted}
                              />
                              <Text
                                style={{
                                  flex: 1,
                                  fontSize: 12,
                                  fontWeight: topicActive() ? 500 : 400,
                                  color: topicActive() ? colors().ink : colors().secondary,
                                  numberOfLines: 1,
                                }}
                              >
                                {normalizeOrcaTopicTitle(topic().title, isHome())}
                              </Text>
                              <If when={tpAge()}>
                                <Text
                                  style={{
                                    fontSize: 10.5,
                                    fontVariant: ['tabular-nums'],
                                    color: colors().muted,
                                    flexShrink: 0,
                                  }}
                                >
                                  {tpAge()}
                                </Text>
                              </If>
                            </View>
                          );
                        }}
                      </Each>
                      <View
                        role="button"
                        testID={'bot-new-topic-' + botId()}
                        onPress={() => createTopic(b())}
                        hoverStyle={{ backgroundColor: colors().hover }}
                        style={{
                          ...row,
                          height: 24,
                          paddingHorizontal: 7,
                          borderRadius: 6,
                          gap: 6,
                          cursor: 'pointer',
                        }}
                      >
                        <Icon name="plus" size={11} color={colors().muted} />
                        <Text style={{ fontSize: 11.5, color: colors().muted }}>
                          {t('orca.newTopic')}
                        </Text>
                      </View>
                    </FluidReveal>
                  </If>
                </View>
              );
            }}
          </Each>
        </Scroll>
      </View>
        </ResizablePanel>

        <ResizablePanel minSize={108}>
          {/* Middle Zone: Projects & Sessions Tree (pure project list, SSH split out below) */}
          <View
            testID="orca-projects-zone"
            style={{
              flex: 1,
              minHeight: 0,
              paddingTop: 2,
            }}
          >
            <SessionSidebar
              s={s}
              embedded
              hideSshSection
              compact={false}
              open={props.onOpenStudioLauncher}
              child={props.onChildSession}
              hide={props.onHideDrawer}
              onAddSsh={props.onAddSsh}
              onEditSsh={props.onEditSsh}
              onPinSsh={props.onPinSsh}
            />
          </View>
        </ResizablePanel>

        <ResizablePanel
          fixed
          visible={!sshCollapsed()}
          size={sshZoneHeight()}
          minSize={68}
          maxSize={340}
          onResize={(e) => saveSshZoneHeight(e.size)}
        >
          <If when={!sshCollapsed()}>
            <View
              testID="orca-ssh-zone"
              style={{
                flex: 1,
                minHeight: 0,
                paddingTop: 2,
              }}
            >
              <SshHostsPanel
                s={s}
                hide={props.onHideDrawer}
                scrollable
                collapsible
                collapsed={false}
                onToggleCollapse={toggleSshCollapsed}
                onAddSsh={props.onAddSsh}
                onEditSsh={props.onEditSsh}
                onPinSsh={props.onPinSsh}
              />
            </View>
          </If>
        </ResizablePanel>
      </ResizablePanelGroup>

      {/* Collapsed 28px SSH strip anchored neatly above SidebarFooter */}
      <If when={sshCollapsed()}>
        <View
          testID="orca-ssh-collapsed-bar"
          style={{
            borderTopWidth: 1,
            borderColor: colors().line,
            flexShrink: 0,
          }}
        >
          <SshHostsPanel
            s={s}
            hide={props.onHideDrawer}
            collapsible
            collapsed
            onToggleCollapse={toggleSshCollapsed}
            onAddSsh={props.onAddSsh}
            onEditSsh={props.onEditSsh}
            onPinSsh={props.onPinSsh}
          />
        </View>
      </If>

      {/* Machines Quick Picker */}
      <If when={machinesOpen()}>
        <View
          style={{
            ...card,
            marginHorizontal: 8,
            marginBottom: 4,
            padding: 6,
            gap: 2,
            borderColor: colors().lineStrong,
          }}
        >
          <Scroll style={{ maxHeight: 130 }}>
            <Each of={[...w.local.nodes(), ...w.cloud.nodes()]}>
              {(n) => (
                <Action
                  size="xs"
                  text={
                    n().display_name +
                    ' · ' +
                    (n().online ? tPolicy(n().security_mode) : t('common.offline'))
                  }
                  active={selectedNode()?.node_id === n().node_id}
                  disabled={!n().online}
                  on={() => {
                    s.select(null);
                    s.selectedNode.set(n().node_id);
                    s.probe(n().node_id);
                    machinesOpen.set(false);
                  }}
                />
              )}
            </Each>
          </Scroll>
        </View>
      </If>

      {/* Compact Footer with Inline Quota Pill */}
      <If when={!props.compact}>
        <SidebarFooter
          w={w}
          quotaSlot={<SidebarQuotaPill w={w} />}
          machineSummary={machineSummary()}
          onMachines={() => machinesOpen.set(!machinesOpen())}
        />
      </If>
    </View>
  );
}
