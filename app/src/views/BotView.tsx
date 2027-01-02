import { cleanup, Clipboard, effect, keymap, signal, Scroll, Text, View } from 'nsh';
import { Input, Popover, ResizablePanel, ResizablePanelGroup } from 'nsh/base';
import type { Workspace } from '../workspace';
import { chatMaxWidth, colors, isLightMode } from '../theme';
import { t, tDecisionLabel } from '../i18n';
import { textOf, type Resident } from '../resident';
import { isValidHexColor } from '../botTemplates';
import { Action, Field, Sheet, card, label, row, wrap } from '../components/kit';
import { Icon } from '../components/icons';
import { BotAvatar } from '../components/BotAvatar';
import { BotSoulMemoryDrawer } from '../components/BotSoulMemoryDrawer';
import { SidebarFooter } from '../components/Chrome';
import { SidebarChromeHeader, SidebarIconBtn } from '../shell/SidebarChromeHeader';
import { StageHeaderBar } from '../shell/TopChromeBar';
import { InsetCanvas } from '../shell/SpatialShell';
import { StatusDot } from '../design/Primitives';
import { StreamMessage } from '../components/StreamMessage';
import { WorkspacePicker } from '../components/WorkspacePicker';
import { leaf } from '../sessions';
import { BotEditor } from '../components/BotEditor';
import { Composer, Browser } from '../components/Composer';
import { ArtifactsPane, extractArtifactsFromText } from '../components/ArtifactsPane';
import { BotRoomView, CreateRoomSheet } from '../components/BotRoomView';
import { TerminalDrawer } from '../components/TerminalDrawer';
import { CleanApprovalCard } from '../chat/CleanApprovalCard';
import { createChatScrollController } from '../chat/chatScroll';
import { ChatJumpToBottomPill } from '../chat/ChatJumpToBottomPill';
import { ChatTurnRail, extractBotTurnNavItems } from '../chat/ChatTurnRail';
import { CommandHud } from '../overlays/CommandHud';

function DispatchSheet(props: { w: Workspace; through: number; close: () => void }) {
  const { w, through, close } = props;
  const id = signal(w.selected()?.spec().node_id ?? w.nodes[0]?.node_id ?? ''),
    sshHostId = signal<string | null>(w.selected()?.spec().ssh_host_id ?? null),
    note = signal('');
  const node = () => w.nodes.find((n) => n.node_id === id());
  const agent = signal(node()?.agents[0] ?? ''),
    cwd = signal(w.selected()?.spec().workspace_dir ?? node()?.allowed_roots[0] ?? '');
  const error = signal('');
  return (
    <Sheet title={t('bot.dispatchTitle')} close={close} notice={error()}>
      <Text style={label}>{t('bot.onlineMachines')}</Text>
      <If when={!w.nodes.length}>
        <Text style={label}>{t('bot.noMachineOnline')}</Text>
      </If>
      <View style={wrap}>
        <Each of={w.nodes}>
          {(n) => (
            <Action
              text={n().display_name}
              active={id() === n().node_id}
              on={() => {
                id.set(n().node_id);
                sshHostId.set(null);
                agent.set(n().agents[0] ?? '');
                cwd.set(n().allowed_roots[0] ?? '');
              }}
            />
          )}
        </Each>
      </View>
      <If when={sshHostId()}>
        <Text style={{ fontSize: 12, fontWeight: 600, color: colors().secondary }}>
          {'SSH · ' + w.studio.sshHostLabel(id(), sshHostId())}
        </Text>
      </If>
      <WorkspacePicker s={w.studio} node={id} cwd={cwd} sshHostId={sshHostId} />
      <Text style={label}>{t('bot.cliAgent')}</Text>
      <View style={wrap}>
        <Each of={node()?.agents}>
          {(a) => <Action text={a()} active={a() === agent()} on={() => agent.set(a())} />}
        </Each>
      </View>
      <Field id="dispatch-note" title={t('bot.dispatchNote')} value={note} />
      <Action
        text={t('bot.sendToStudio')}
        id="dispatch-confirm"
        primary
        on={() => {
          try {
            w.handoff(id(), agent(), cwd(), note(), through, sshHostId());
            close();
          } catch (e) {
            error.set(String(e));
          }
        }}
      />
    </Sheet>
  );
}

function clock(ms: number) {
  const t = new Date(ms);
  return [t.getHours(), t.getMinutes()].map((n) => String(n).padStart(2, '0')).join(':');
}

function Roster(props: {
  w: Workspace;
  create: () => void;
  createRoom: () => void;
  hide: () => void;
  onToggleSidebar: () => void;
}) {
  const { w, create, createRoom, hide } = props;
  const query = signal('');
  const searchOpen = signal(false);
  const sortedBots = () => {
    const pinned = w.pinnedBotIds();
    const list = w
      .bots()
      .filter((b) =>
        (
          b.spec().name +
          ' ' +
          b.spec().workspace_dir +
          ' ' +
          b.spec().model +
          ' ' +
          b.spec().agent
        )
          .toLowerCase()
          .includes(query().toLowerCase()),
      );
    return [...list].sort((a, b) => {
      const aWait = a.approval() ? 1 : 0;
      const bWait = b.approval() ? 1 : 0;
      if (aWait !== bWait) return bWait - aWait;
      const aPin = pinned.includes(a.spec().id) ? 1 : 0;
      const bPin = pinned.includes(b.spec().id) ? 1 : 0;
      return bPin - aPin;
    });
  };
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: colors().sidebar,
        borderRightWidth: 1,
        borderColor: colors().line,
      }}
    >
      <SidebarChromeHeader
        w={w}
        onToggleSidebar={props.onToggleSidebar}
        row1Right={
          <SidebarIconBtn
            id="new-bot-room-btn"
            label={t('bot.newRoom')}
            icon="users"
            size={13.5}
            on={createRoom}
          />
        }
        row2Right={
          <SidebarIconBtn
            id="bot-search-toggle"
            label={t('bot.searchPlaceholder')}
            icon="sliders"
            size={13}
            active={searchOpen() || !!query()}
            on={() => searchOpen.set(!searchOpen())}
          />
        }
      />

      <View style={{ flex: 1, minHeight: 0, paddingHorizontal: 8, paddingTop: 4, gap: 4 }}>
        <If when={searchOpen() || !!query()}>
          <View
            focusWithinStyle={{ backgroundColor: colors().activeRow }}
            style={{
              ...row,
              height: 28,
              backgroundColor: colors().subtle,
              paddingHorizontal: 8,
              borderRadius: 6,
              borderCurve: 'continuous',
              gap: 6,
              marginBottom: 2,
            }}
          >
            <Icon name="search" size={12.5} color={colors().muted} />
            <Input
              testID="search-bots"
              placeholder={t('bot.searchPlaceholder')}
              value={query()}
              onChange={(e) => query.set(e.value)}
              style={{
                flex: 1,
                height: 26,
                fontSize: 12,
                color: colors().ink,
                placeholderColor: colors().muted,
              }}
            />
          </View>
        </If>

        <Scroll style={{ flex: 1 }} contentStyle={{ gap: 1, paddingBottom: 10 }}>
          <If when={w.botRooms().length > 0}>
            <View style={{ gap: 1, paddingBottom: 6 }}>
              <Text
                style={{
                  fontSize: 10.5,
                  fontWeight: 600,
                  color: colors().muted,
                  paddingHorizontal: 8,
                  paddingVertical: 3,
                }}
              >
                {t('bot.roomsSection')}
              </Text>
              <Each of={w.botRooms()} key={(r) => r.id}>
                {(rm) => {
                  const active = () => w.activeRoom()?.id === rm().id;
                  return (
                    <View
                      role="button"
                      testID={'bot-room-row-' + rm().id}
                      onPress={() => {
                        hide();
                        w.activeRoom.set(rm());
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
                      <View style={{ width: 14, alignItems: 'center', justifyContent: 'center' }}>
                        <Icon name="users" size={13} color={active() ? colors().ink : colors().muted} />
                      </View>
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

          <View
            style={{
              ...row,
              height: 24,
              paddingHorizontal: 8,
              paddingTop: 2,
              gap: 4,
            }}
          >
            <Text
              style={{
                flex: 1,
                fontSize: 10.5,
                fontWeight: 600,
                color: colors().muted,
                fontSmoothing: 'antialiased',
              }}
            >
              {t('bot.rosterTitle')}
            </Text>
            <View
              role="button"
              testID="+ New Bot"
              accessibilityLabel={t('bot.newBot')}
              onPress={create}
              hoverStyle={{ backgroundColor: colors().hover }}
              style={{
                ...row,
                height: 20,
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

          <Each of={sortedBots()} key={(b) => b.spec().id}>
            {(b) => {
              const selected = () => !w.activeRoom() && w.selected() === b();
              const pinned = () => w.pinnedBotIds().includes(b().spec().id);
              return (
                <View
                  role="button"
                  accessibilityLabel={b().spec().name}
                  onPress={() => {
                    hide();
                    w.activeRoom.set(null);
                    void w.run(() => w.select(b()));
                  }}
                  hoverStyle={{ backgroundColor: selected() ? colors().activeRow : colors().hover }}
                  style={{
                    height: 29,
                    paddingHorizontal: 8,
                    borderRadius: 7,
                    borderCurve: 'continuous',
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 7,
                    backgroundColor: selected() ? colors().activeRow : 'transparent',
                    cursor: 'pointer',
                    transitionProperty: 'colors',
                    transitionDuration: 100,
                  }}
                >
                  <View style={{ width: 14, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                    <If
                      when={b().approval()}
                      else={
                        <If
                          when={b().running()}
                          else={
                            <Icon
                              name={b().spec().backend === 'api' ? 'bot' : 'terminal'}
                              size={13.5}
                              color={selected() ? colors().ink : colors().muted}
                            />
                          }
                        >
                          <StatusDot tone="online" size={6} />
                        </If>
                      }
                    >
                      <StatusDot tone="pending" size={6} />
                    </If>
                  </View>
                  <Text
                    style={{
                      flex: 1,
                      fontWeight: selected() ? 600 : 400,
                      color: selected() ? colors().ink : colors().secondary,
                      fontSize: 12.5,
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
                          maxWidth: 56,
                          numberOfLines: 1,
                          flexShrink: 0,
                        }}
                      >
                        {w.studio.sshHostLabel(b().spec().node_id, sshId())}
                      </Text>
                    )}
                  </If>
                  <If when={pinned()}>
                    <Icon name="star" size={10} color={colors().amber} />
                  </If>
                  <If when={b().updated()}>
                    <Text
                      style={{
                        fontSize: 11,
                        fontVariant: ['tabular-nums'],
                        color: colors().muted,
                        flexShrink: 0,
                      }}
                    >
                      {clock(b().updated())}
                    </Text>
                  </If>
                </View>
              );
            }}
          </Each>
        </Scroll>
      </View>
      <SidebarFooter w={w} />
    </View>
  );
}

function Stage(props: {
  w: Workspace;
  bot: Resident;
  onOpenModels: () => void;
}) {
  const { w, bot } = props;
  const dispatch = signal(-1);
  const scrollCtrl = createChatScrollController();
  const turnNavItems = () => extractBotTurnNavItems(bot.thread().messages, bot.draft());
  const turnNavIds = () => turnNavItems().map((item) => item.id);
  const botArtifacts = () =>
    bot
      .thread()
      .messages.filter((m) => m.role === 'assistant')
      .flatMap((m) => extractArtifactsFromText(textOf(m), m.id));

  effect(() => {
    scrollCtrl.markSession(bot.spec().id + ':' + bot.activeTopicId());
  });

  effect(() => {
    const streaming = bot.running() || !!bot.draft();
    const msgs = bot.thread().messages;
    const d = bot.draft();
    const progress = `${msgs.length}:${d?.text.length ?? 0}:${d?.reason.length ?? 0}:${Object.keys(d?.tools ?? {}).length}`;
    scrollCtrl.onStreamProgress(streaming, progress);
  });

  const backdrop = () => {
    const raw = bot.spec().backdrop?.trim() || '';
    return isValidHexColor(raw) ? raw : '';
  };
  const starters = () => (bot.spec().starters ?? []).filter((s) => s.trim().length > 0).slice(0, 4);

  return (
    <View style={{ flex: 1, minHeight: 0, minWidth: 0, backgroundColor: colors().canvas, position: 'relative' }}>
      {/* Subtle atmospheric backdrop wash tailored to this Bot */}
      <If when={backdrop()}>
        {(hex) => (
          <View
            testID="bot-backdrop-glow"
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              height: 220,
              overflow: 'hidden',
              pointerEvents: 'none',
            }}
          >
            <View
              style={{
                height: 76,
                backgroundColor: hex() + (isLightMode() ? '13' : '1B'),
              }}
            />
            <View
              style={{
                height: 72,
                backgroundColor: hex() + (isLightMode() ? '0B' : '10'),
              }}
            />
            <View
              style={{
                height: 72,
                backgroundColor: hex() + (isLightMode() ? '05' : '06'),
              }}
            />
          </View>
        )}
      </If>

      <View style={{ flex: 1, minHeight: 0, flexDirection: 'row' }}>
      <View style={{ flex: 1, minWidth: 0, minHeight: 0, position: 'relative' }}>
      <Scroll
        ref={scrollCtrl.bindRef}
        onScroll={scrollCtrl.onScroll}
        onLayout={(e) => scrollCtrl.onViewportLayout(e.bounds.size.height)}
        scrollEventThrottle={32}
        scrollbar={turnNavItems().length < 2}
        fadingEdgeLength={{ start: 16, end: 8 }}
        style={{ flex: 1, minWidth: 0 }}
        contentStyle={{ width: '100%', minWidth: 0, paddingHorizontal: 24, paddingVertical: 18 }}
      >
        <View
          onLayout={(e) => scrollCtrl.onContentLayout(e.bounds.size.height)}
          style={{ gap: 16, width: '100%', maxWidth: chatMaxWidth() ?? 780, minWidth: 0, alignSelf: 'center' }}
        >
          <If when={!bot.thread().messages.length && !bot.draft()}>
            <View
              testID="bot-zero-hero"
              style={{
                alignItems: 'center',
                gap: 12,
                paddingTop: 52,
                paddingBottom: 16,
                width: '100%',
                maxWidth: 620,
                alignSelf: 'center',
              }}
            >
              {/* 64x64 Avatar with ambient backdrop halo */}
              <View
                style={{
                  padding: 6,
                  borderRadius: 22,
                  borderCurve: 'continuous',
                  backgroundColor: backdrop()
                    ? backdrop() + (isLightMode() ? '1A' : '24')
                    : colors().subtle,
                  borderWidth: 1,
                  borderColor: backdrop() ? backdrop() + '38' : colors().line,
                }}
              >
                <BotAvatar spec={bot.spec()} size={64} radius={17} />
              </View>

              <View style={{ alignItems: 'center', gap: 5, maxWidth: 500 }}>
                <Text
                  style={{
                    fontWeight: 700,
                    color: colors().ink,
                    fontSize: 20,
                    textAlign: 'center',
                    fontSmoothing: 'antialiased',
                  }}
                >
                  {bot.spec().name}
                </Text>
                <If when={bot.spec().tagline?.trim()}>
                  {(tag) => (
                    <Text
                      testID="bot-hero-tagline"
                      style={{
                        fontSize: 13,
                        color: colors().secondary,
                        textAlign: 'center',
                        lineHeight: 19,
                      }}
                    >
                      {tag()}
                    </Text>
                  )}
                </If>
              </View>

              {/* Clickable Soul & Memory status pill */}
              <View
                role="button"
                testID="bot-hero-soul-pill"
                onPress={() => w.botSoulDrawerOpen.set(true)}
                hoverStyle={{ backgroundColor: colors().activeRow }}
                style={{
                  ...row,
                  height: 26,
                  paddingHorizontal: 10,
                  gap: 6,
                  borderRadius: 13,
                  borderWidth: 1,
                  borderColor: colors().line,
                  backgroundColor: colors().card,
                  cursor: 'pointer',
                }}
              >
                <StatusDot tone={bot.spec().memory_tools ? 'online' : 'idle'} size={5} />
                <Text style={{ fontSize: 11.5, fontWeight: 500, color: colors().secondary }}>
                  {bot.spec().memory_tools ? t('soul.heroStatusOn') : t('soul.heroStatusOff')}
                </Text>
                <Icon name="chevronRight" size={11} color={colors().muted} />
              </View>

              {/* Opening greeting card or default hero prompt + workspace path */}
              <If
                when={bot.spec().greeting?.trim()}
                else={
                  <View style={{ alignItems: 'center', gap: 4 }}>
                    <Text
                      style={{
                        fontSize: 14,
                        fontWeight: 500,
                        color: colors().secondary,
                        textAlign: 'center',
                      }}
                    >
                      {t('bot.heroTitle')}
                    </Text>
                    <Text style={{ fontSize: 12, color: colors().muted, textAlign: 'center' }}>
                      {bot.loading() ? t('common.loading') : bot.spec().workspace_dir}
                    </Text>
                  </View>
                }
              >
                {(greet) => (
                  <View
                    testID="bot-hero-greeting"
                    style={{
                      width: '100%',
                      maxWidth: 540,
                      paddingHorizontal: 16,
                      paddingVertical: 12,
                      borderRadius: 12,
                      borderCurve: 'continuous',
                      backgroundColor: colors().card,
                      borderWidth: 1,
                      borderColor: colors().line,
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 13,
                        color: colors().ink,
                        lineHeight: 20,
                        textAlign: 'center',
                      }}
                    >
                      {greet()}
                    </Text>
                  </View>
                )}
              </If>

              {/* Starter Prompt Cards (2-column wrap) */}
              <If when={starters().length > 0}>
                <View
                  testID="bot-hero-starters"
                  style={{
                    flexDirection: 'row',
                    flexWrap: 'wrap',
                    gap: 8,
                    width: '100%',
                    maxWidth: 560,
                    justifyContent: 'center',
                    paddingTop: 4,
                  }}
                >
                  <Each of={starters()} key={(s) => s}>
                    {(promptText, idx) => (
                      <View
                        role="button"
                        testID={'bot-starter-' + idx()}
                        accessibilityLabel={promptText()}
                        onPress={() => {
                          if (bot.running()) return;
                          bot.prompt.set(promptText());
                          bot.send();
                          scrollCtrl.scrollToBottom(true);
                        }}
                        hoverStyle={{
                          backgroundColor: colors().activeRow,
                          borderColor: backdrop() ? backdrop() + '55' : colors().lineStrong,
                        }}
                        style={{
                          width: '48%',
                          minWidth: 210,
                          paddingHorizontal: 12,
                          paddingVertical: 10,
                          borderRadius: 10,
                          borderCurve: 'continuous',
                          backgroundColor: colors().card,
                          borderWidth: 1,
                          borderColor: colors().line,
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 8,
                          cursor: 'pointer',
                        }}
                      >
                        <Icon name="sparkles" size={13} color={backdrop() || colors().secondary} />
                        <Text
                          style={{
                            flex: 1,
                            fontSize: 12,
                            color: colors().ink,
                            lineHeight: 17,
                            numberOfLines: 2,
                          }}
                        >
                          {promptText()}
                        </Text>
                      </View>
                    )}
                  </Each>
                </View>
              </If>

              <If when={bot.spec().backend === 'api' && !bot.spec().model}>
                <Action
                  variant="subtle"
                  id="Configure Providers"
                  text={t('bot.configureProviders')}
                  icon="settings"
                  on={() => w.settings.set('Providers')}
                />
              </If>
            </View>
          </If>
          <Each of={bot.thread().messages} key={(m) => m.id}>
            {(m, i) => (
              <If when={m().role !== 'tool'}>
                <View
                  onLayout={
                    m().role === 'user'
                      ? (e) => scrollCtrl.registerTurnOffset(m().id, e.bounds.origin.y)
                      : undefined
                  }
                  style={{ minWidth: 0 }}
                >
                  <StreamMessage
                    w={w}
                    workspaceCtx={{
                      nodeId: bot.spec().node_id,
                      cwd: bot.spec().workspace_dir,
                      sshHostId: bot.spec().ssh_host_id,
                    }}
                    msgIndex={i()}
                    message={m()}
                    detail={bot.details()[m().id]}
                    branch={
                      bot.branches()[i()] && bot.branches()[i()].options.length > 1
                        ? {
                            current: bot.branches()[i()].active + 1,
                            total: bot.branches()[i()].options.length,
                            prev: () => bot.switchBranch(i(), -1),
                            next: () => bot.switchBranch(i(), 1),
                          }
                        : undefined
                    }
                    edit={!bot.running() && m().role === 'user' ? () => bot.edit(i()) : undefined}
                    regenerate={
                      !bot.running() &&
                      bot.spec().backend === 'api' &&
                      m().role === 'assistant' &&
                      !m().blocks.some((x) => x.type === 'tool_use')
                        ? () => bot.regenerate(i())
                        : undefined
                    }
                    onQuote={(quoteText) =>
                      bot.quote.set({ author: bot.spec().name, text: quoteText })
                    }
                    onPreviewArtifact={(artId) => {
                      w.activeArtifactId.set(artId);
                      w.botArtifactsOpen.set(true);
                    }}
                    onOpenSoulMemory={() => w.botSoulDrawerOpen.set(true)}
                    backdropColor={backdrop()}
                    dispatch={() => dispatch.set(i())}
                  />
                </View>
              </If>
            )}
          </Each>
          <If when={bot.draft()}>
            {(d) => (
              <StreamMessage
                w={w}
                workspaceCtx={{
                  nodeId: bot.spec().node_id,
                  cwd: bot.spec().workspace_dir,
                  sshHostId: bot.spec().ssh_host_id,
                }}
                draft={d()}
                onOpenSoulMemory={() => w.botSoulDrawerOpen.set(true)}
                backdropColor={backdrop()}
              />
            )}
          </If>
        </View>
      </Scroll>
      <ChatJumpToBottomPill
        visible={scrollCtrl.showJumpPill()}
        streaming={bot.running() || !!bot.draft()}
        onPress={() => scrollCtrl.scrollToBottom(true)}
      />
      <ChatTurnRail
        items={turnNavItems}
        activeId={() => scrollCtrl.activeTurnId(turnNavIds())}
        onSelect={(id) => scrollCtrl.scrollToTurn(id)}
      />
      </View>
      <If when={w.botSoulDrawerOpen()}>
        <View
          style={{
            width: 348,
            borderLeftWidth: 1,
            borderColor: colors().line,
            backgroundColor: colors().sidebar,
            minHeight: 0,
          }}
        >
          <BotSoulMemoryDrawer
            w={w}
            bot={bot}
            onClose={() => w.botSoulDrawerOpen.set(false)}
          />
        </View>
      </If>
      <If when={w.botArtifactsOpen() && botArtifacts().length > 0}>
        <View
          style={{
            width: 340,
            borderLeftWidth: 1,
            borderColor: colors().line,
            backgroundColor: colors().sidebar,
            padding: 10,
          }}
        >
          <ArtifactsPane
            w={w}
            artifacts={botArtifacts()}
            workspaceDir={bot.spec().workspace_dir}
            nodeId={bot.spec().node_id}
          />
        </View>
      </If>
      </View>

      <View style={{ paddingHorizontal: 16, paddingBottom: 14, paddingTop: 4, gap: 10 }}>
        <If when={bot.approval()}>
          {(p) => (
            <CleanApprovalCard
              title={p().title}
              detail={p().detail}
              options={p().options.map((opt) => ({
                id: opt.id,
                testID: opt.label,
                label: tDecisionLabel(opt.label),
                primary: opt.label === 'Allow once',
                danger: opt.label === 'Deny',
                subtle: opt.label !== 'Allow once' && opt.label !== 'Deny',
                onSelect: () => p().answer(opt.id),
              }))}
            />
          )}
        </If>
        <Composer
          bot={bot}
          onOpenModels={props.onOpenModels}
          onAfterSend={() => scrollCtrl.scrollToBottom(true)}
        />
      </View>

      <If when={w.terminalDrawerOpen()}>
        <TerminalDrawer
          w={w}
          nodeId={bot.spec().node_id}
          cwd={bot.spec().workspace_dir}
          sshHostId={bot.spec().ssh_host_id}
          onClose={() => w.terminalDrawerOpen.set(false)}
        />
      </If>

      <If when={dispatch() >= 0}>
        <DispatchSheet w={w} through={dispatch()} close={() => dispatch.set(-1)} />
      </If>
    </View>
  );
}

function BotTopCenter(props: {
  w: Workspace;
  bot: Resident;
  compact: () => boolean;
  show: () => boolean;
  onShowRoster: () => void;
  topicsOpen: ReturnType<typeof signal<boolean>>;
  onOpenBrowse: () => void;
}) {
  const { w, bot, topicsOpen } = props;
  const normalizeTopicTitle = (raw?: string) =>
    !raw || raw === 'New thread' || raw === 'Default topic' || raw === 'New topic'
      ? t('bot.newThread')
      : raw;
  const activeTopicTitle = () =>
    normalizeTopicTitle(
      bot.topics().find((item) => item.id === bot.activeTopicId())?.title || bot.thread().title,
    );

  return (
    <View style={{ ...row, gap: 6, flex: 1, minWidth: 0 }}>
      <If when={props.compact() && !props.show()}>
        <Action
          size="xs"
          variant="ghost"
          icon="bot"
          id="Bots"
          text={t('bot.bots')}
          on={props.onShowRoster}
        />
      </If>
      <View
        role="button"
        testID={bot.spec().ssh_host_id ? 'bot-ssh-channel-badge' : 'workspace-browser'}
        accessibilityLabel={
          bot.spec().ssh_host_id
            ? t('ssh.borrowedBanner', {
                label: w.studio.sshHostLabel(bot.spec().node_id, bot.spec().ssh_host_id),
                dir: leaf(bot.spec().workspace_dir),
              })
            : leaf(bot.spec().workspace_dir)
        }
        onPress={props.onOpenBrowse}
        hoverStyle={{ backgroundColor: colors().hover }}
        style={{
          ...row,
          height: 24,
          gap: 5,
          paddingHorizontal: 6,
          borderRadius: 6,
          cursor: 'pointer',
        }}
      >
        <Icon
          name={bot.spec().ssh_host_id ? 'server' : 'folder'}
          size={13}
          color={bot.spec().ssh_host_id ? colors().jade : colors().muted}
        />
        <Text
          style={{
            fontSize: 12.5,
            color: bot.spec().ssh_host_id ? colors().jade : colors().secondary,
            maxWidth: 160,
            numberOfLines: 1,
            fontSmoothing: 'antialiased',
          }}
        >
          {bot.spec().ssh_host_id
            ? t('ssh.borrowedBanner', {
                label: w.studio.sshHostLabel(bot.spec().node_id, bot.spec().ssh_host_id),
                dir: leaf(bot.spec().workspace_dir),
              })
            : leaf(bot.spec().workspace_dir)}
        </Text>
      </View>
      <Text style={{ fontSize: 12, color: colors().muted }}>/</Text>
      <BotAvatar spec={bot.spec()} size={20} radius={6} />
      <Text
        style={{
          color: colors().ink,
          fontSize: 13,
          fontWeight: 600,
          numberOfLines: 1,
          flexShrink: 1,
          fontSmoothing: 'antialiased',
        }}
      >
        {bot.spec().name}
      </Text>
      <Text style={{ fontSize: 11, color: colors().muted }}>·</Text>
      <Popover
        open={topicsOpen()}
        onOpenChange={(e) => topicsOpen.set(e.open)}
        placement="bottom"
        popupStyle={{
          ...card,
          width: 270,
          maxHeight: 340,
          padding: 8,
          gap: 6,
          borderColor: colors().lineStrong,
          boxShadow: colors().shadowMd,
        }}
        trigger={
          <View
            role="button"
            testID="topic-switcher"
            accessibilityLabel={t('bot.switchTopic')}
            hoverStyle={{ backgroundColor: colors().hover }}
            style={{
              ...row,
              height: 24,
              gap: 4,
              paddingHorizontal: 6,
              borderRadius: 6,
              borderCurve: 'continuous',
              cursor: 'pointer',
            }}
          >
            <Text
              style={{
                fontSize: 12,
                fontWeight: 500,
                color: colors().secondary,
                maxWidth: 140,
                numberOfLines: 1,
              }}
            >
              {activeTopicTitle()}
            </Text>
            <Icon name="chevronDown" size={11} color={colors().muted} />
          </View>
        }
      >
        <View style={{ gap: 6 }}>
          <Action
            size="xs"
            primary
            icon="plus"
            id="+ New Topic"
            text={t('bot.newTopicBtn')}
            disabled={bot.running()}
            on={() => {
              topicsOpen.set(false);
              void w.run(() => bot.newTopic());
            }}
          />
          <Scroll style={{ maxHeight: 240 }} contentStyle={{ gap: 2 }}>
            <Each of={bot.topics()} key={(item) => item.id}>
              {(topic) => (
                <View style={row}>
                  <View style={{ flex: 1 }}>
                    <Action
                      size="xs"
                      active={topic().id === bot.activeTopicId()}
                      text={normalizeTopicTitle(topic().title)}
                      on={() => {
                        topicsOpen.set(false);
                        void w.run(() => bot.switchTopic(topic().id));
                      }}
                    />
                  </View>
                  <If when={bot.topics().length > 1}>
                    <Action
                      size="xs"
                      compact
                      danger
                      icon="trash"
                      text={t('bot.deleteTopic', {
                        title: normalizeTopicTitle(topic().title),
                      })}
                      on={() => {
                        topicsOpen.set(false);
                        void w.run(() => bot.deleteTopic(topic().id));
                      }}
                    />
                  </If>
                </View>
              )}
            </Each>
          </Scroll>
        </View>
      </Popover>
    </View>
  );
}

function BotTopRight(props: {
  w: Workspace;
  bot: Resident;
  compact: () => boolean;
  moreOpen: ReturnType<typeof signal<boolean>>;
  onEdit: () => void;
  onCreate: () => void;
}) {
  const { w, bot, moreOpen } = props;
  const botArtifacts = () =>
    bot
      .thread()
      .messages.filter((m) => m.role === 'assistant')
      .flatMap((m) => extractArtifactsFromText(textOf(m), m.id));
  const isPinned = () => w.pinnedBotIds().includes(bot.spec().id);

  return (
    <View style={{ ...row, gap: 4 }}>
      <If when={botArtifacts().length > 0}>
        <Action
          size="xs"
          variant="ghost"
          icon="layers"
          id="bot-artifacts-toggle"
          active={w.botArtifactsOpen()}
          text={`${t('inspector.tab.artifacts')} (${botArtifacts().length})`}
          on={() => w.botArtifactsOpen.set(!w.botArtifactsOpen())}
        />
      </If>
      <Action
        size="xs"
        compact
        icon="database"
        id="toggle-bot-soul-btn"
        active={w.botSoulDrawerOpen()}
        text={t('soul.drawerTitle')}
        on={() => w.botSoulDrawerOpen.set(!w.botSoulDrawerOpen())}
      />
      <Action
        size="xs"
        compact
        icon="drawerBottom"
        id="toggle-terminal-drawer"
        active={w.terminalDrawerOpen()}
        text={t('drawer.toggle')}
        on={() =>
          w.toggleTerminalDrawer(
            bot.spec().node_id,
            bot.spec().workspace_dir,
            bot.spec().ssh_host_id,
          )
        }
      />
      <Action
        size="xs"
        compact
        icon="trash"
        id="Clear context"
        text={t('bot.clearContext')}
        disabled={bot.running()}
        on={() =>
          w.run(async () => {
            bot.reset();
            await w.persist(bot);
          })
        }
      />
      <Action
        size="xs"
        compact
        icon="sliders"
        id="Edit Bot"
        text={t('bot.editBot')}
        disabled={bot.running()}
        on={props.onEdit}
      />
      <Popover
        open={moreOpen()}
        onOpenChange={(e) => moreOpen.set(e.open)}
        placement="bottom"
        popupStyle={{
          ...card,
          width: 196,
          padding: 6,
          gap: 2,
          borderColor: colors().lineStrong,
          boxShadow: colors().shadowMd,
        }}
        trigger={
          <View
            role="button"
            testID="bot-more-menu"
            accessibilityLabel={t('bot.editBot')}
            hoverStyle={{ backgroundColor: colors().hover }}
            style={{
              width: 26,
              height: 26,
              borderRadius: 6,
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
            }}
          >
            <Icon name="moreHorizontal" size={15} color={colors().secondary} />
          </View>
        }
      >
        <View style={{ gap: 2 }}>
          <Action
            size="xs"
            icon="star"
            id="pin-bot-btn"
            active={isPinned()}
            text={isPinned() ? t('bot.unpinBot') : t('bot.pinBot')}
            on={() => {
              moreOpen.set(false);
              w.togglePinBot(bot.spec().id);
            }}
          />
          <Action
            size="xs"
            icon="download"
            id="export-markdown-btn"
            text={t('bot.exportMd')}
            on={() => {
              moreOpen.set(false);
              void Clipboard.writeText(bot.exportMarkdown());
              w.pushToast({ title: t('bot.exportedMd'), tone: 'success' });
            }}
          />
          <If when={props.compact()}>
            <Action
              size="xs"
              icon="plus"
              id="+ New Bot"
              text={t('bot.newBot')}
              on={() => {
                moreOpen.set(false);
                props.onCreate();
              }}
            />
          </If>
        </View>
      </Popover>
    </View>
  );
}

export function BotView(props: {
  w: Workspace;
  embedded?: boolean;
  compact?: boolean;
  drawerOpen?: boolean;
  sidebarExpanded?: boolean;
  onToggleSidebar?: () => void;
  onShowRoster?: () => void;
  onCreateBot?: () => void;
}) {
  const { w } = props;
  const editing = signal<Resident | 'new' | null>(null),
    creatingRoom = signal(false),
    palette = signal(false),
    browse = signal(false),
    topicsOpen = signal(false),
    moreOpen = signal(false),
    localCompact = signal(false),
    show = signal(false);
  const compact = () => (props.embedded ? !!props.compact : localCompact());
  const drawerVisible = () => (props.embedded ? !!props.drawerOpen : show());
  const create = () => {
    if (props.onCreateBot) {
      props.onCreateBot();
      return;
    }
    if (w.mode() === 'Cloud' && !w.account()) {
      w.openSettings();
      return;
    }
    editing.set('new');
    show.set(false);
  };
  cleanup(
    keymap.bind('mod+k', () => {
      if (!w.settings()) palette.set(true);
    }),
  );
  w.onCommand((command) => {
    if (w.view() !== 'Bot') return;
    if (command === 'new-bot') create();
    else if (command === 'switch-model') palette.set(true);
  });

  const sidebarOpen = () =>
    props.embedded ? !!props.sidebarExpanded : (!compact() && w.sidebarVisible()) || show();

  const toggleSidebar = () =>
    props.onToggleSidebar
      ? props.onToggleSidebar()
      : compact()
        ? show.set(!show())
        : w.sidebarVisible.set(!w.sidebarVisible());

  const openRoster = () => (props.onShowRoster ? props.onShowRoster() : show.set(true));

  const renderCanvas = () => (
    <InsetCanvas>
      <StageHeaderBar
        w={w}
        sidebarExpanded={sidebarOpen()}
        onToggleSidebar={toggleSidebar}
        left={
          w.activeRoom() ? (
            <View style={{ ...row, gap: 6, minWidth: 0 }}>
              <Icon name="users" size={13} color={colors().jade} />
              <Text
                style={{
                  color: colors().ink,
                  fontSize: 12.5,
                  fontWeight: 600,
                  numberOfLines: 1,
                  fontSmoothing: 'antialiased',
                }}
              >
                {w.activeRoom()!.title ?? w.activeRoom()!.name ?? 'Room'}
              </Text>
            </View>
          ) : w.selected() ? (
            <BotTopCenter
              w={w}
              bot={w.selected()!}
              compact={compact}
              show={drawerVisible}
              onShowRoster={openRoster}
              topicsOpen={topicsOpen}
              onOpenBrowse={() => browse.set(true)}
            />
          ) : compact() && !drawerVisible() ? (
            <View style={{ ...row, gap: 6 }}>
              <Action
                size="xs"
                variant="ghost"
                icon="bot"
                id="Bots"
                text={t('bot.bots')}
                on={openRoster}
              />
              <Action
                size="xs"
                variant="ghost"
                icon="plus"
                id="+ New Bot"
                text={t('bot.newBot')}
                on={create}
              />
            </View>
          ) : undefined
        }
        right={
          !w.activeRoom() && w.selected() ? (
            <BotTopRight
              w={w}
              bot={w.selected()!}
              compact={compact}
              moreOpen={moreOpen}
              onEdit={() => editing.set(w.selected()!)}
              onCreate={create}
            />
          ) : undefined
        }
      />
      <View style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
        <If
          when={!w.activeRoom()}
          else={
            <BotRoomView
              w={w}
              room={w.activeRoom()!}
              onLeave={() => w.activeRoom.set(null)}
            />
          }
        >
          <If when={!w.selected()}>
            <View style={{ flex: 1, minWidth: 0, backgroundColor: colors().canvas }}>
              <View
                style={{
                  flex: 1,
                  justifyContent: 'center',
                  alignItems: 'center',
                  gap: 10,
                  padding: 24,
                }}
              >
                <View
                  style={{
                    width: 36,
                    height: 36,
                    borderRadius: 10,
                    borderCurve: 'continuous',
                    backgroundColor: colors().subtle,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Icon name="sparkles" size={18} color={colors().secondary} />
                </View>
                <Text
                  style={{
                    fontSize: 18,
                    color: colors().ink,
                    fontWeight: 600,
                    fontSmoothing: 'antialiased',
                  }}
                >
                  {t('bot.heroTitle')}
                </Text>
                <Text style={{ fontSize: 12, color: colors().muted }}>
                  {t('bot.heroSubtitle')}
                </Text>
                <Action
                  primary
                  icon="plus"
                  id={w.host || w.account() ? 'Create your first Bot' : 'Connect to Hub'}
                  text={w.host || w.account() ? t('bot.createFirst') : t('bot.connectHub')}
                  on={create}
                />
              </View>
            </View>
          </If>
          <Each of={w.selected() ? [w.selected()!] : []} key={(b) => b.spec().id}>
            {(b) => <Stage w={w} bot={b()} onOpenModels={() => palette.set(true)} />}
          </Each>
        </If>
      </View>
    </InsetCanvas>
  );

  return (
    <View
      style={{ flex: 1, minHeight: 0, backgroundColor: colors().canvas }}
      onLayout={props.embedded ? undefined : (e) => localCompact.set(e.bounds.size.width < 680)}
    >
      <If
        when={props.embedded}
        else={
          <ResizablePanelGroup
            style={{ flex: 1, minHeight: 0 }}
            handleStyle={{ width: 1, backgroundColor: 'transparent' }}
          >
            <ResizablePanel
              fixed
              size={244}
              minSize={204}
              maxSize={360}
              visible={sidebarOpen()}
            >
              <If when={sidebarOpen()}>
                <Roster
                  w={w}
                  create={create}
                  createRoom={() => creatingRoom.set(true)}
                  hide={() => show.set(false)}
                  onToggleSidebar={toggleSidebar}
                />
              </If>
            </ResizablePanel>
            <ResizablePanel minSize={260} visible={!compact() || !show()}>
              <If when={!compact() || !show()}>{renderCanvas()}</If>
            </ResizablePanel>
          </ResizablePanelGroup>
        }
      >
        {renderCanvas()}
      </If>
      <If when={browse() && w.selected()}>
        <Sheet title={t('bot.workspaceTitle')} close={() => browse.set(false)} notice={w.notice()}>
          <Browser bot={w.selected()!} mention={false} close={() => browse.set(false)} />
        </Sheet>
      </If>
      <If when={creatingRoom()}>
        <CreateRoomSheet w={w} close={() => creatingRoom.set(false)} />
      </If>
      <If when={editing()}>
        {(v) => (
          <BotEditor
            w={w}
            bot={v() === 'new' ? undefined : (v() as Resident)}
            close={() => editing.set(null)}
          />
        )}
      </If>
      <If when={palette()}>
        <CommandHud w={w} mode="models" close={() => palette.set(false)} />
      </If>
    </View>
  );
}
