import { cleanup, Clipboard, effect, keymap, signal, Scroll, Text, View, type ScrollRef } from 'nsh';
import { Input, Command, Popover, ResizablePanel, ResizablePanelGroup } from 'nsh/base';
import type { Workspace } from '../workspace';
import { chatMaxWidth, colors } from '../theme';
import { t, tDecisionLabel } from '../i18n';
import { textOf, type Resident } from '../resident';
import { Action, Field, Sheet, card, label, row, wrap } from '../components/kit';
import { Icon } from '../components/icons';
import { AppModeSwitch, CompactNavPrefix, SidebarFooter, SidebarHeader, useTitleBar } from '../components/Chrome';
import { StreamMessage } from '../components/StreamMessage';
import { WorkspacePicker } from '../components/WorkspacePicker';
import { leaf } from '../sessions';
import { BotEditor } from '../components/BotEditor';
import { Composer, Browser } from '../components/Composer';
import { ArtifactsPane, extractArtifactsFromText } from '../components/ArtifactsPane';
import { BotRoomView, CreateRoomSheet } from '../components/BotRoomView';
import { TerminalDrawer } from '../components/TerminalDrawer';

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
      <If
        when={!sshHostId()}
        else={
          <View style={{ gap: 6 }}>
            <Text style={{ fontSize: 12, fontWeight: 600, color: colors().jade }}>
              {'SSH · ' + w.studio.sshHostLabel(id(), sshHostId())}
            </Text>
            <Field id="dispatch-remote-cwd" title={t('ssh.remotePath')} value={cwd} />
          </View>
        }
      >
        <WorkspacePicker s={w.studio} node={id} cwd={cwd} />
      </If>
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

function Avatar(p: { bot: Resident; size?: number }) {
  const sz = p.size ?? 34;
  const dot = sz <= 28 ? 9 : 11;
  const pulse = signal(false);
  effect(() => {
    if (!p.bot.running()) return;
    const timer = setInterval(() => pulse.set(!pulse()), 600);
    return () => clearInterval(timer);
  });
  return (
    <View
      style={{
        width: sz,
        height: sz,
        borderRadius: Math.round(sz * 0.32),
        borderCurve: 'continuous',
        backgroundColor: p.bot.spec().color,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Text style={{ fontSize: Math.round(sz * 0.42), fontWeight: 700, color: '#fff' }}>
        {p.bot.spec().badge || p.bot.spec().name.slice(0, 1).toUpperCase()}
      </Text>
      <View
        style={{
          position: 'absolute',
          bottom: -1,
          right: -1,
          width: dot,
          height: dot,
          borderRadius: dot / 2,
          borderWidth: 2,
          borderColor: colors().sidebar,
          backgroundColor: p.bot.approval()
            ? colors().amber
            : p.bot.running()
              ? colors().jade
              : colors().muted,
          opacity: p.bot.running() && !p.bot.approval() && pulse() ? 0.45 : 1,
        }}
      />
    </View>
  );
}

function Roster(props: {
  w: Workspace;
  create: () => void;
  createRoom: () => void;
  hide: () => void;
}) {
  const { w, create, createRoom, hide } = props;
  const query = signal('');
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
    <View style={{ flex: 1, backgroundColor: colors().sidebar }}>
      <SidebarHeader w={w} />
      <View style={{ flex: 1, minHeight: 0, paddingHorizontal: 10, paddingTop: 10, gap: 8 }}>
        <View style={{ ...row, paddingHorizontal: 2, gap: 4 }}>
          <Text
            style={{
              color: colors().muted,
              fontSize: 11,
              fontWeight: 600,
              letterSpacing: 0.4,
              flex: 1,
            }}
          >
            {t('bot.rosterTitle')}
          </Text>
          <Action
            size="xs"
            variant="ghost"
            icon="users"
            id="new-bot-room-btn"
            text={t('bot.newRoom')}
            on={createRoom}
          />
          <Action size="xs" variant="subtle" icon="plus" id="+ New Bot" text={t('bot.newBot')} on={create} />
        </View>
        <View
          focusWithinStyle={{ borderColor: colors().focusRing }}
          style={{
            ...row,
            height: 32,
            backgroundColor: colors().subtle,
            borderWidth: 1,
            borderColor: colors().line,
            paddingHorizontal: 9,
            borderRadius: 8,
            borderCurve: 'continuous',
            gap: 6,
          }}
        >
          <Icon name="search" size={14} color={colors().muted} />
          <Input
            testID="search-bots"
            placeholder={t('bot.searchPlaceholder')}
            value={query()}
            onChange={(e) => query.set(e.value)}
            style={{
              flex: 1,
              height: 30,
              fontSize: 12.5,
              color: colors().ink,
              placeholderColor: colors().muted,
            }}
          />
        </View>
        <Scroll style={{ flex: 1 }} contentStyle={{ gap: 3, paddingBottom: 10 }}>
          <If when={w.botRooms().length > 0}>
            <View style={{ gap: 2, paddingBottom: 6 }}>
              <Text
                style={{
                  fontSize: 10.5,
                  fontWeight: 700,
                  color: colors().muted,
                  paddingHorizontal: 6,
                  paddingVertical: 2,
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
                        paddingHorizontal: 9,
                        paddingVertical: 7,
                        borderRadius: 9,
                        gap: 8,
                        backgroundColor: active() ? colors().activeRow : 'transparent',
                        cursor: 'pointer',
                      }}
                    >
                      <Icon name="users" size={14} color={colors().jade} />
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={{ fontSize: 12.5, fontWeight: 600, color: colors().ink, numberOfLines: 1 }}>
                          {rm().title ?? rm().name ?? 'Room'}
                        </Text>
                        <Text style={{ fontSize: 10.5, color: colors().muted, numberOfLines: 1 }}>
                          {`${rm().bot_ids.length} Bots · ${rm().goal}`}
                        </Text>
                      </View>
                    </View>
                  );
                }}
              </Each>
            </View>
          </If>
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
                    padding: 9,
                    borderRadius: 10,
                    borderCurve: 'continuous',
                    flexDirection: 'row',
                    gap: 9,
                    backgroundColor: selected() ? colors().activeRow : 'transparent',
                    borderWidth: b().approval() ? 1 : 0,
                    borderColor: b().approval() ? colors().amber : 'transparent',
                    cursor: 'pointer',
                    transitionProperty: 'colors',
                    transitionDuration: 120,
                  }}
                >
                  <Avatar bot={b()} size={34} />
                  <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                    <View style={{ ...row, gap: 6 }}>
                      <Text
                        style={{
                          flex: 1,
                          fontWeight: 600,
                          color: colors().ink,
                          fontSize: 13.5,
                          numberOfLines: 1,
                          fontSmoothing: 'antialiased',
                        }}
                      >
                        {b().spec().name}
                      </Text>
                      <If when={pinned()}>
                        <Icon name="star" size={11} color={colors().amber} />
                      </If>
                      <Text
                        style={{
                          fontSize: 10.5,
                          fontVariant: ['tabular-nums'],
                          color: colors().muted,
                        }}
                      >
                        {b().updated() ? clock(b().updated()) : ''}
                      </Text>
                    </View>
                    <View style={{ ...row, gap: 5 }}>
                      <Text
                        style={{
                          color: colors().secondary,
                          backgroundColor: colors().subtle,
                          borderWidth: 1,
                          borderColor: colors().line,
                          fontSize: 10.5,
                          fontWeight: 500,
                          paddingHorizontal: 5,
                          paddingVertical: 1,
                          borderRadius: 5,
                          numberOfLines: 1,
                          maxWidth: 135,
                        }}
                      >
                        {b().spec().backend === 'api'
                          ? b().spec().model
                            ? 'API · ' + b().spec().model
                            : t('bot.apiChooseModel')
                          : 'CLI · ' + b().spec().agent}
                      </Text>
                      <If
                        when={b().spec().ssh_host_id}
                        else={
                          <View style={{ ...row, gap: 3, flexShrink: 1 }}>
                            <Icon name="folder" size={11} color={colors().muted} />
                            <Text style={{ fontSize: 11, color: colors().muted, numberOfLines: 1 }}>
                              {leaf(b().spec().workspace_dir)}
                            </Text>
                          </View>
                        }
                      >
                        {(sshId) => (
                          <View
                            testID={'bot-roster-ssh-' + sshId()}
                            style={{
                              ...row,
                              gap: 3,
                              paddingHorizontal: 5,
                              paddingVertical: 1,
                              borderRadius: 5,
                              backgroundColor: colors().soft,
                              borderWidth: 1,
                              borderColor: colors().focusRing,
                              flexShrink: 1,
                            }}
                          >
                            <Icon name="server" size={10} color={colors().jade} />
                            <Text
                              style={{
                                fontSize: 10.5,
                                fontWeight: 600,
                                color: colors().jade,
                                numberOfLines: 1,
                              }}
                            >
                              {'ssh:' + w.studio.sshHostLabel(b().spec().node_id, sshId())}
                            </Text>
                          </View>
                        )}
                      </If>
                    </View>
                    <Text
                      style={{
                        color: b().approval()
                          ? colors().amber
                          : b().running()
                            ? colors().jade
                            : colors().muted,
                        fontSize: 11.5,
                        numberOfLines: 1,
                      }}
                    >
                      {b().approval()
                        ? t('bot.needsApproval')
                        : b().running()
                          ? t('bot.working')
                          : b().snippet().replace(/\s+/g, ' ').slice(0, 40) || t('bot.ready')}
                    </Text>
                  </View>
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

function Stage(props: { w: Workspace; bot: Resident; models: () => void; edit: () => void }) {
  const { w, bot, models, edit } = props;
  const tb = useTitleBar();
  const browse = signal(false),
    topicsOpen = signal(false),
    dispatch = signal(-1);
  let scroller: ScrollRef | undefined;
  const normalizeTopicTitle = (raw?: string) =>
    !raw || raw === 'New thread' || raw === 'Default topic' || raw === 'New topic'
      ? t('bot.newThread')
      : raw;
  const activeTopicTitle = () =>
    normalizeTopicTitle(
      bot.topics().find((item) => item.id === bot.activeTopicId())?.title || bot.thread().title,
    );
  const botArtifacts = () =>
    bot
      .thread()
      .messages.filter((m) => m.role === 'assistant')
      .flatMap((m) => extractArtifactsFromText(textOf(m), m.id));
  const isPinned = () => w.pinnedBotIds().includes(bot.spec().id);

  return (
    <View style={{ flex: 1, minWidth: 0, backgroundColor: colors().canvas }}>
      <View
        desktop={{ windowDrag: true }}
        style={{
          ...row,
          height: 42,
          paddingLeft: 16,
          paddingRight: Math.max(14, (tb().right ?? 0) + 10),
          borderBottomWidth: 1,
          borderColor: colors().line,
          gap: 8,
        }}
      >
        <Avatar bot={bot} size={26} />
        <View style={{ ...row, gap: 6, flexShrink: 1 }}>
          <Text
            style={{
              color: colors().ink,
              fontSize: 13.5,
              fontWeight: 600,
              numberOfLines: 1,
              fontSmoothing: 'antialiased',
            }}
          >
            {bot.spec().name}
          </Text>
          <Text style={{ fontSize: 11.5, color: colors().muted, numberOfLines: 1 }}>
            {bot.node()?.display_name ?? t('common.offline')}
          </Text>
        </View>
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
                height: 26,
                gap: 5,
                paddingHorizontal: 8,
                borderRadius: 7,
                borderCurve: 'continuous',
                backgroundColor: colors().subtle,
                borderWidth: 1,
                borderColor: colors().line,
                cursor: 'pointer',
              }}
            >
              <Text
                style={{
                  fontSize: 11.5,
                  fontWeight: 500,
                  color: colors().ink,
                  maxWidth: 130,
                  numberOfLines: 1,
                }}
              >
                {activeTopicTitle()}
              </Text>
              <Icon name="chevronDown" size={12} color={colors().muted} />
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
                        text={t('bot.deleteTopic', { title: normalizeTopicTitle(topic().title) })}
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
        <Action
          size="xs"
          variant="subtle"
          id="models"
          icon="chevronDown"
          text={bot.spec().backend === 'api' ? bot.spec().model || t('bot.chooseModel') : bot.spec().agent}
          on={models}
        />
        <Action
          size="xs"
          variant="subtle"
          icon={bot.spec().ssh_host_id ? 'server' : 'folderOpen'}
          text={
            bot.spec().ssh_host_id
              ? t('ssh.borrowedBanner', {
                  label: w.studio.sshHostLabel(bot.spec().node_id, bot.spec().ssh_host_id),
                  dir: leaf(bot.spec().workspace_dir),
                })
              : leaf(bot.spec().workspace_dir)
          }
          id={bot.spec().ssh_host_id ? 'bot-ssh-channel-badge' : 'workspace-browser'}
          on={() => browse.set(true)}
        />
        <View style={{ flex: 1 }} />
        <View
          role="button"
          testID="command-palette-btn"
          accessibilityLabel={t('palette.trigger')}
          onPress={() => w.commandPalette.set(true)}
          hoverStyle={{ backgroundColor: colors().hover, borderColor: colors().lineStrong }}
          style={{
            ...row,
            height: 26,
            paddingHorizontal: 8,
            gap: 5,
            borderRadius: 7,
            borderCurve: 'continuous',
            backgroundColor: colors().subtle,
            borderWidth: 1,
            borderColor: colors().line,
            cursor: 'pointer',
          }}
        >
          <Icon name="search" size={12} color={colors().muted} />
          <Text style={{ fontFamily: 'monospace', fontSize: 11, color: colors().secondary }}>⌘P</Text>
        </View>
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
          icon="star"
          id="pin-bot-btn"
          active={isPinned()}
          text={isPinned() ? t('bot.unpinBot') : t('bot.pinBot')}
          on={() => w.togglePinBot(bot.spec().id)}
        />
        <Action
          size="xs"
          compact
          icon="download"
          id="export-markdown-btn"
          text={t('bot.exportMd')}
          on={() => {
            void Clipboard.writeText(bot.exportMarkdown());
            w.pushToast({ title: t('bot.exportedMd'), tone: 'success' });
          }}
        />
        <If when={botArtifacts().length > 0}>
          <Action
            size="xs"
            variant="subtle"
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
          icon="edit"
          id="Edit Bot"
          text={t('bot.editBot')}
          disabled={bot.running()}
          on={edit}
        />
      </View>

      <View style={{ flex: 1, minHeight: 0, flexDirection: 'row' }}>
      <Scroll
        ref={(r) => {
          scroller = r;
        }}
        style={{ flex: 1, minWidth: 0 }}
        contentStyle={{ width: '100%', minWidth: 0, paddingHorizontal: 24, paddingVertical: 18 }}
      >
        <View
          onLayout={() => scroller?.scrollToEnd({ animated: false })}
          style={{ gap: 16, width: '100%', maxWidth: chatMaxWidth() ?? 780, minWidth: 0, alignSelf: 'center' }}
        >
          <If when={!bot.thread().messages.length}>
            <View style={{ alignItems: 'center', gap: 12, paddingTop: 72 }}>
              <View
                style={{
                  width: 48,
                  height: 48,
                  borderRadius: 14,
                  borderCurve: 'continuous',
                  backgroundColor: colors().soft,
                  borderWidth: 1,
                  borderColor: colors().focusRing,
                  alignItems: 'center',
                  justifyContent: 'center',
                  boxShadow: colors().shadowSm,
                }}
              >
                <Icon name="sparkles" size={22} color={colors().jade} />
              </View>
              <Text
                style={{
                  fontWeight: 600,
                  color: colors().ink,
                  fontSize: 22,
                  fontSmoothing: 'antialiased',
                }}
              >
                {t('bot.heroTitle')}
              </Text>
              <Text style={{ fontSize: 12.5, color: colors().muted }}>
                {bot.loading() ? t('common.loading') : bot.spec().workspace_dir}
              </Text>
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
                  dispatch={() => dispatch.set(i())}
                />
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
              />
            )}
          </If>
        </View>
      </Scroll>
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
            <View
              style={{
                alignSelf: 'center',
                width: '100%',
                maxWidth: 820,
                borderWidth: 1,
                borderColor: colors().amber,
                backgroundColor: colors().card,
                boxShadow: colors().shadowSm,
                padding: 12,
                gap: 7,
                borderRadius: 12,
                borderCurve: 'continuous',
              }}
            >
              <Text style={{ color: colors().amber, fontWeight: 600, fontSize: 13 }}>
                {p().title}
              </Text>
              <View selectable>
                <Text style={{ color: colors().ink, fontSize: 13, lineHeight: 19 }}>
                  {p().detail}
                </Text>
              </View>
              <View style={wrap}>
                <Each of={p().options}>
                  {(opt) => (
                    <Action
                      size="xs"
                      id={opt().label}
                      primary={opt().label === 'Allow once'}
                      danger={opt().label === 'Deny'}
                      variant={opt().label !== 'Allow once' && opt().label !== 'Deny' ? 'subtle' : undefined}
                      text={tDecisionLabel(opt().label)}
                      on={() => p().answer(opt().id)}
                    />
                  )}
                </Each>
              </View>
            </View>
          )}
        </If>
        <Composer bot={bot} />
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

      <If when={browse()}>
        <Sheet title={t('bot.workspaceTitle')} close={() => browse.set(false)} notice={w.notice()}>
          <Browser bot={bot} mention={false} close={() => browse.set(false)} />
        </Sheet>
      </If>
      <If when={dispatch() >= 0}>
        <DispatchSheet w={w} through={dispatch()} close={() => dispatch.set(-1)} />
      </If>
    </View>
  );
}

export function BotView(props: { w: Workspace }) {
  const { w } = props;
  const tb = useTitleBar();
  const editing = signal<Resident | 'new' | null>(null),
    creatingRoom = signal(false),
    palette = signal(false),
    compact = signal(false),
    show = signal(false);
  const create = () => {
    if (w.mode() === 'Cloud' && !w.account()) {
      w.openSettings();
      return;
    }
    editing.set('new');
    show.set(false);
  };
  const items = () => [
    ...w.bots().map((b) => ({
      id: 'bot:' + b.spec().id,
      label: b.spec().name,
      group: t('bot.groupBots'),
    })),
    ...(w.selected()?.spec().backend === 'acp'
      ? (w.selected()?.node()?.agents ?? []).map((agent) => ({
          id: 'agent:' + agent,
          label: agent,
          group: t('bot.groupAgents'),
        }))
      : w.choices.map((c, i) => ({
          id: 'model:' + i,
          label: c.model,
          group: c.provider.display_name,
        }))),
  ];
  const choose = (id: string) => {
    palette.set(false);
    void w.run(async () => {
      const b = w.selected();
      if (id.startsWith('bot:'))
        return w.select(w.bots().find((x) => x.spec().id === id.slice(4))!);
      if (!b || b.running()) return;
      if (id.startsWith('agent:')) {
        b.resetSession();
        b.spec.set({ ...b.spec(), agent: id.slice(6) });
        await w.persist(b);
      } else await b.choose(w.choices[Number(id.slice(6))]);
    });
  };
  cleanup(
    keymap.bind('mod+k', () => {
      if (!w.settings()) palette.set(true);
    }),
  );
  let lastCmdNonce = 0;
  effect(() => {
    const cmd = w.commandAction();
    if (!cmd || cmd.nonce === lastCmdNonce || w.view() !== 'Bot') return;
    lastCmdNonce = cmd.nonce;
    if (cmd.kind === 'new-bot') create();
    else if (cmd.kind === 'switch-model') palette.set(true);
  });

  return (
    <View style={{ flex: 1 }} onLayout={(e) => compact.set(e.bounds.size.width < 680)}>
      <View
        desktop={{ windowDrag: true }}
        style={{
          ...row,
          height: 42,
          paddingLeft: Math.max(12, (tb().left ?? 0) + 8),
          paddingRight: Math.max(12, (tb().right ?? 0) + 10),
          borderBottomWidth: 1,
          borderColor: colors().line,
          backgroundColor: colors().canvas,
          gap: 8,
        }}
      >
        <AppModeSwitch w={w} />
        <If
          when={compact() && !show()}
          else={
            <Text style={{ fontSize: 12.5, fontWeight: 600, color: colors().secondary }}>
              Negiko
            </Text>
          }
        >
          <CompactNavPrefix w={w} />
        </If>
        <View style={{ flex: 1 }} />
        <If when={compact() && !show()}>
          <Action size="xs" variant="subtle" icon="bot" id="Bots" text={t('bot.bots')} on={() => show.set(true)} />
          <Action size="xs" variant="subtle" icon="plus" id="+ New Bot" text={t('bot.newBot')} on={create} />
        </If>
      </View>
      <ResizablePanelGroup
        style={{ flex: 1 }}
        handleStyle={{ width: 1, backgroundColor: colors().line }}
      >
        <ResizablePanel
          fixed
          size={276}
          minSize={220}
          maxSize={420}
          visible={(!compact() && w.sidebarVisible()) || show()}
        >
          <If when={(!compact() && w.sidebarVisible()) || show()}>
            <Roster
              w={w}
              create={create}
              createRoom={() => creatingRoom.set(true)}
              hide={() => show.set(false)}
            />
          </If>
        </ResizablePanel>
        <ResizablePanel minSize={260} visible={!compact() || !show()}>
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
              <If when={!compact()}>
                <View
                  desktop={{ windowDrag: true }}
                  style={{
                    ...row,
                    height: 42,
                    paddingLeft: 16,
                    paddingRight: Math.max(14, (tb().right ?? 0) + 10),
                    borderBottomWidth: 1,
                    borderColor: colors().line,
                  }}
                >
                  <View style={{ flex: 1 }} />
                  <View
                    role="button"
                    testID="command-palette-btn"
                    accessibilityLabel={t('palette.trigger')}
                    onPress={() => w.commandPalette.set(true)}
                    hoverStyle={{ backgroundColor: colors().hover, borderColor: colors().lineStrong }}
                    style={{
                      ...row,
                      height: 26,
                      paddingHorizontal: 8,
                      gap: 5,
                      borderRadius: 7,
                      borderCurve: 'continuous',
                      backgroundColor: colors().subtle,
                      borderWidth: 1,
                      borderColor: colors().line,
                      cursor: 'pointer',
                    }}
                  >
                    <Icon name="search" size={12} color={colors().muted} />
                    <Text style={{ fontFamily: 'monospace', fontSize: 11, color: colors().secondary }}>
                      ⌘P
                    </Text>
                  </View>
                </View>
              </If>
              <View
                style={{
                  flex: 1,
                  justifyContent: 'center',
                  alignItems: 'center',
                  gap: 14,
                  padding: 24,
                }}
              >
                <View
                  style={{
                    width: 52,
                    height: 52,
                    borderRadius: 15,
                    borderCurve: 'continuous',
                    backgroundColor: colors().soft,
                    borderWidth: 1,
                    borderColor: colors().focusRing,
                    alignItems: 'center',
                    justifyContent: 'center',
                    boxShadow: colors().shadowSm,
                  }}
                >
                  <Icon name="sparkles" size={24} color={colors().jade} />
                </View>
                <Text
                  style={{
                    fontSize: 24,
                    color: colors().ink,
                    fontWeight: 600,
                    fontSmoothing: 'antialiased',
                  }}
                >
                  {t('bot.heroTitle')}
                </Text>
                <Text style={{ fontSize: 13, color: colors().secondary }}>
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
            {(b) => (
              <Stage
                w={w}
                bot={b()}
                models={() => palette.set(true)}
                edit={() => editing.set(b())}
              />
            )}
          </Each>
          </If>
        </ResizablePanel>
      </ResizablePanelGroup>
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
        <Sheet title={t('bot.paletteTitle')} close={() => palette.set(false)}>
          <Command
            items={items()}
            accessibilityLabel={t('bot.paletteTitle')}
            placeholder={t('bot.palettePlaceholder')}
            autoFocus
            style={{ width: '100%', height: 320, gap: 8 }}
            searchBarStyle={{
              height: 36,
              flexDirection: 'row',
              alignItems: 'center',
              paddingHorizontal: 10,
              borderWidth: 1,
              borderColor: colors().lineStrong,
              borderRadius: 8,
              backgroundColor: colors().subtle,
            }}
            searchStyle={{
              flex: 1,
              height: 32,
              fontSize: 13,
              color: colors().ink,
              placeholderColor: colors().muted,
            }}
            listStyle={{ flex: 1, minHeight: 0 }}
            itemClass="focus:bg-blue-500/20 hover:bg-blue-500/10"
            itemStyle={{
              minHeight: 32,
              paddingHorizontal: 10,
              justifyContent: 'center',
              borderRadius: 7,
              color: colors().ink,
              fontSize: 13,
              cursor: 'pointer',
            }}
            groupStyle={{
              paddingHorizontal: 10,
              paddingVertical: 6,
              color: colors().muted,
              fontSize: 11.5,
              fontWeight: 600,
            }}
            separatorStyle={{ height: 1, backgroundColor: colors().line }}
            onSelect={(e) => choose(e.id)}
            onCancel={() => palette.set(false)}
          />
        </Sheet>
      </If>
    </View>
  );
}
