import { effect, Scroll, signal, Text, View } from 'nsh';
import { Popover, Tooltip } from 'nsh/base';
import { colors } from '../theme';
import { t, tDecisionLabel } from '../i18n';
import type { Resident } from '../resident';
import type { Workspace } from '../workspace';
import { Icon } from './icons';
import { Action, card, row } from './kit';
import { BotEditor } from './BotEditor';
import { StreamMessage } from './StreamMessage';
import { Composer } from './Composer';
import { CleanApprovalCard } from '../chat/CleanApprovalCard';
import { createChatScrollController } from '../chat/chatScroll';
import { ChatJumpToBottomPill } from '../chat/ChatJumpToBottomPill';
import { ChatTurnRail, extractBotTurnNavItems } from '../chat/ChatTurnRail';
import { PRESS_SCALE, SPRING_TACTILE } from '../design/motion';

function SidebarBotChat(props: { w: Workspace; bot: Resident }) {
  const { w, bot } = props;
  const scrollCtrl = createChatScrollController();

  effect(() => {
    scrollCtrl.markSession(bot.spec().id + ':' + bot.activeTopicId());
  });

  effect(() => {
    const msgs = bot.thread().messages;
    const d = bot.draft();
    const streaming = bot.running() || !!d;
    const progress =
      msgs.length +
      ':' +
      (d ? d.text.length + ':' + d.reason.length + ':' + Object.keys(d.tools).length : '0');
    scrollCtrl.onStreamProgress(streaming, progress);
  });

  const nonToolMsgs = () => bot.thread().messages.filter((m) => m.role !== 'tool');
  const turnNavItems = () => extractBotTurnNavItems(bot.thread().messages, bot.draft());
  const turnNavIds = () => turnNavItems().map((item) => item.id);

  return (
    <View style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
      <View style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        <Scroll
          ref={scrollCtrl.bindRef}
          onScroll={scrollCtrl.onScroll}
          onLayout={(e) => scrollCtrl.onViewportLayout(e.bounds.size.height)}
          scrollEventThrottle={32}
          scrollbar={turnNavItems().length < 2}
          fadingEdgeLength={{ start: 12, end: 8 }}
          style={{ flex: 1, minHeight: 0 }}
          contentStyle={{ paddingHorizontal: 14, paddingTop: 12, paddingBottom: 14, gap: 12 }}
        >
          <View
            onLayout={(e) => scrollCtrl.onContentLayout(e.bounds.size.height)}
            style={{ gap: 12, minWidth: 0 }}
          >
            <If when={!nonToolMsgs().length && !bot.draft()}>
              <View
                style={{
                  alignItems: 'center',
                  justifyContent: 'center',
                  paddingTop: 48,
                  paddingHorizontal: 12,
                  gap: 8,
                }}
              >
                <View
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: 9,
                    borderCurve: 'continuous',
                    backgroundColor: colors().subtle,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Icon name="bot" size={16} color={colors().secondary} />
                </View>
                <Text
                  style={{
                    fontSize: 13.5,
                    fontWeight: 600,
                    color: colors().ink,
                    textAlign: 'center',
                  }}
                >
                  {bot.spec().name}
                </Text>
                <Text
                  style={{
                    fontSize: 12,
                    color: colors().muted,
                    textAlign: 'center',
                    lineHeight: 18,
                  }}
                >
                  {t('termAssistant.emptyHint')}
                </Text>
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
          compact
          items={turnNavItems}
          activeId={() => scrollCtrl.activeTurnId(turnNavIds())}
          onSelect={(id) => scrollCtrl.scrollToTurn(id)}
        />
      </View>

      <View style={{ paddingHorizontal: 10, paddingBottom: 10, paddingTop: 4, gap: 8 }}>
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
          onOpenModels={() => w.openSettings('Providers')}
          onAfterSend={() => scrollCtrl.scrollToBottom(true)}
        />
      </View>
    </View>
  );
}

/**
 * Resizable right-hand AI Assistant Sidebar docked inside Terminal Mode.
 * Reuses the active resident Bot (full history, topics, tools, model & thinking picker)
 * and provides 1-click `@terminal` context attachment from the active PTY pane.
 */
export function TerminalAssistantSidebar(props: { w: Workspace }) {
  const { w } = props;
  const pickerOpen = signal(false);
  const editingBot = signal<'new' | Resident | null>(null);

  const activeBot = (): Resident | null => w.selected() ?? w.bots()[0] ?? null;

  const attachCurrentTerminal = () => {
    const bot = activeBot();
    if (!bot) return;
    const pane =
      w.terminalPool.focusedPane() ??
      w.terminalPool.sessions().find((item) => !item.exited && !item.pane.closed())?.pane ??
      w.terminalPool.sessions()[0]?.pane ??
      null;
    if (!pane || !pane.grid) {
      w.pushToast({ title: t('termAssistant.noPtyToast'), tone: 'warning' });
      return;
    }
    const cwd = pane.meta().shell_cwd || pane.cwd || '';
    const range = pane.selection();
    let snippet = '';
    if (range) {
      try {
        snippet = pane.grid.extractSelection(...range[0], ...range[1]).trim();
      } catch {
        snippet = '';
      }
    }
    if (!snippet) {
      const raw = pane.grid.contents() || '';
      const lines = raw.split('\n');
      while (lines.length > 0 && !lines[lines.length - 1].trim()) lines.pop();
      snippet = lines.slice(-50).join('\n').trim() || '(empty terminal buffer)';
    }
    const header = cwd ? `@terminal (${cwd})` : '@terminal';
    bot.attachments.update((list) => [
      ...list.filter((item) => item.name !== '@terminal'),
      {
        name: '@terminal',
        block: { type: 'text', text: `${header}\n${snippet}` },
      },
    ]);
  };

  return (
    <View
      testID="terminal-assistant-sidebar"
      style={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        backgroundColor: colors().canvas,
      }}
    >
      {/* Compact 36px Sidebar Header */}
      <View
        style={{
          ...row,
          height: 36,
          paddingHorizontal: 10,
          gap: 6,
          borderBottomWidth: 1,
          borderColor: colors().line,
          backgroundColor: colors().sidebar,
          flexShrink: 0,
        }}
      >
        <Popover
          open={pickerOpen()}
          onOpenChange={(e) => pickerOpen.set(e.open)}
          placement="bottom"
          popupStyle={{
            ...card,
            width: 248,
            maxHeight: 360,
            padding: 6,
            gap: 4,
            borderColor: colors().lineStrong,
            boxShadow: colors().shadowMd,
          }}
          trigger={
            <View
              role="button"
              testID="terminal-assistant-bot-picker"
              accessibilityLabel={t('termAssistant.pickBot')}
              onPress={() => pickerOpen.update((v) => !v)}
              hoverStyle={{ backgroundColor: colors().hover }}
              activeStyle={PRESS_SCALE}
              style={{
                ...row,
                height: 26,
                paddingHorizontal: 7,
                gap: 5,
                borderRadius: 6,
                borderCurve: 'continuous',
                backgroundColor: pickerOpen() ? colors().activeRow : 'transparent',
                cursor: 'pointer',
                flexShrink: 1,
                minWidth: 0,
                transitionProperty: 'colors, transform',
                transitionTimingFunction: SPRING_TACTILE,
              }}
            >
              <Icon name="bot" size={13.5} color={colors().ink} />
              <Text
                style={{
                  fontSize: 12.5,
                  fontWeight: 600,
                  color: colors().ink,
                  numberOfLines: 1,
                  flexShrink: 1,
                  fontSmoothing: 'antialiased',
                }}
              >
                {activeBot()?.spec().name || t('termAssistant.title')}
              </Text>
              <Icon name="chevronDown" size={11.5} color={colors().muted} />
            </View>
          }
        >
          <View testID="terminal-assistant-bot-menu" style={{ gap: 2 }}>
            <Text
              style={{
                fontSize: 10.5,
                fontWeight: 600,
                color: colors().muted,
                paddingHorizontal: 8,
                paddingVertical: 3,
              }}
            >
              {t('bot.rosterTitle')}
            </Text>
            <Scroll style={{ maxHeight: 150 }} contentStyle={{ gap: 1 }}>
              <Each of={w.bots()} key={(b) => b.spec().id}>
                {(b) => {
                  const isSelected = () => activeBot() === b();
                  return (
                    <View
                      role="button"
                      testID={'term-assistant-pick-bot-' + b().spec().id}
                      onPress={() => {
                        pickerOpen.set(false);
                        void w.run(() => w.select(b()));
                      }}
                      hoverStyle={{ backgroundColor: colors().hover }}
                      style={{
                        ...row,
                        height: 28,
                        paddingHorizontal: 8,
                        gap: 7,
                        borderRadius: 6,
                        backgroundColor: isSelected() ? colors().activeRow : 'transparent',
                        cursor: 'pointer',
                      }}
                    >
                      <Icon
                        name="bot"
                        size={12.5}
                        color={isSelected() ? colors().ink : colors().muted}
                      />
                      <Text
                        style={{
                          flex: 1,
                          fontSize: 12.5,
                          fontWeight: isSelected() ? 600 : 400,
                          color: isSelected() ? colors().ink : colors().secondary,
                          numberOfLines: 1,
                        }}
                      >
                        {b().spec().name}
                      </Text>
                      <If when={isSelected()}>
                        <Icon name="check" size={12} color={colors().ink} />
                      </If>
                    </View>
                  );
                }}
              </Each>
            </Scroll>

            <If when={activeBot()}>
              {(bot) => (
                <View style={{ gap: 2, paddingTop: 4, borderTopWidth: 1, borderColor: colors().line }}>
                  <Text
                    style={{
                      fontSize: 10.5,
                      fontWeight: 600,
                      color: colors().muted,
                      paddingHorizontal: 8,
                      paddingVertical: 2,
                    }}
                  >
                    {t('termAssistant.topics')}
                  </Text>
                  <Scroll style={{ maxHeight: 110 }} contentStyle={{ gap: 1 }}>
                    <Each of={bot().topics()} key={(tp) => tp.id}>
                      {(tp) => {
                        const active = () => bot().activeTopicId() === tp().id;
                        return (
                          <View
                            role="button"
                            onPress={() => {
                              pickerOpen.set(false);
                              void w.run(() => bot().switchTopic(tp().id));
                            }}
                            hoverStyle={{ backgroundColor: colors().hover }}
                            style={{
                              ...row,
                              height: 25,
                              paddingHorizontal: 8,
                              gap: 6,
                              borderRadius: 6,
                              backgroundColor: active() ? colors().activeRow : 'transparent',
                              cursor: 'pointer',
                            }}
                          >
                            <Icon name="messageSquare" size={11.5} color={colors().muted} />
                            <Text
                              style={{
                                flex: 1,
                                fontSize: 12,
                                color: active() ? colors().ink : colors().secondary,
                                numberOfLines: 1,
                              }}
                            >
                              {tp().title || t('bot.newThread')}
                            </Text>
                          </View>
                        );
                      }}
                    </Each>
                  </Scroll>
                  <View style={{ ...row, gap: 4, paddingTop: 4 }}>
                    <Action
                      size="xs"
                      variant="subtle"
                      icon="plus"
                      id="term-assistant-new-topic"
                      text={t('bot.newTopicBtn')}
                      on={() => {
                        pickerOpen.set(false);
                        void w.run(() => bot().newTopic());
                      }}
                    />
                    <Action
                      size="xs"
                      variant="ghost"
                      icon="trash"
                      id="term-assistant-clear-topic"
                      text={t('bot.clearContext')}
                      on={() => {
                        pickerOpen.set(false);
                        void w.run(async () => {
                          bot().reset();
                          await w.persist(bot());
                        });
                      }}
                    />
                  </View>
                </View>
              )}
            </If>

            {/* In-place Assistant Settings & New Assistant actions */}
            <View
              style={{
                ...row,
                gap: 4,
                paddingTop: 5,
                borderTopWidth: 1,
                borderColor: colors().line,
              }}
            >
              <Action
                size="xs"
                variant="subtle"
                icon="plus"
                id="term-assistant-new-bot"
                text={t('termAssistant.createBot')}
                on={() => {
                  pickerOpen.set(false);
                  editingBot.set('new');
                }}
              />
              <If when={activeBot()}>
                {(bot) => (
                  <Action
                    size="xs"
                    variant="ghost"
                    icon="sliders"
                    id="term-assistant-edit-bot"
                    disabled={bot().running()}
                    text={t('bot.editBot')}
                    on={() => {
                      pickerOpen.set(false);
                      editingBot.set(bot());
                    }}
                  />
                )}
              </If>
            </View>
          </View>
        </Popover>

        <View style={{ flex: 1 }} />

        <If when={activeBot()}>
          {(bot) => (
            <>
              <Action
                size="xs"
                variant="subtle"
                icon="terminal"
                id="terminal-assistant-attach-pty"
                text={t('termAssistant.attachPty')}
                on={attachCurrentTerminal}
              />
              <View
                role="button"
                testID="terminal-assistant-settings-btn"
                accessibilityLabel={t('bot.editBot')}
                tooltip={
                  <Tooltip
                    style={{
                      backgroundColor: colors().card,
                      borderWidth: 1,
                      borderColor: colors().lineStrong,
                      borderRadius: 6,
                      paddingHorizontal: 8,
                      paddingVertical: 4,
                      boxShadow: colors().shadowSm,
                    }}
                  >
                    <Text style={{ fontSize: 11.5, color: colors().ink }}>
                      {t('bot.editBot')}
                    </Text>
                  </Tooltip>
                }
                onPress={() => {
                  if (bot().running()) return;
                  editingBot.set(bot());
                }}
                hoverStyle={{ backgroundColor: colors().hover }}
                activeStyle={PRESS_SCALE}
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: 6,
                  alignItems: 'center',
                  justifyContent: 'center',
                  opacity: bot().running() ? 0.4 : 1,
                  cursor: 'pointer',
                  flexShrink: 0,
                  transitionProperty: 'colors, transform',
                  transitionTimingFunction: SPRING_TACTILE,
                }}
              >
                <Icon name="sliders" size={13} color={colors().secondary} />
              </View>
            </>
          )}
        </If>

        <View
          role="button"
          testID="terminal-assistant-close"
          accessibilityLabel={t('common.close')}
          onPress={() => w.terminalAssistantOpen.set(false)}
          hoverStyle={{ backgroundColor: colors().hover }}
          activeStyle={PRESS_SCALE}
          style={{
            width: 24,
            height: 24,
            borderRadius: 6,
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            flexShrink: 0,
            transitionProperty: 'colors, transform',
            transitionTimingFunction: SPRING_TACTILE,
          }}
        >
          <Icon name="close" size={13} color={colors().muted} />
        </View>
      </View>

      {/* Active Bot Stream + Composer */}
      <If
        when={activeBot()}
        else={
          <View
            style={{
              flex: 1,
              alignItems: 'center',
              justifyContent: 'center',
              padding: 24,
              gap: 10,
            }}
          >
            <Icon name="bot" size={24} color={colors().muted} />
            <Text style={{ fontSize: 12.5, color: colors().muted, textAlign: 'center' }}>
              {t('termAssistant.emptyBots')}
            </Text>
            <Action
              size="xs"
              primary
              icon="plus"
              id="terminal-assistant-create-bot"
              text={t('termAssistant.createBot')}
              on={() => editingBot.set('new')}
            />
          </View>
        }
      >
        {(bot) => <SidebarBotChat w={w} bot={bot()} />}
      </If>

      <If when={editingBot()}>
        {(target) => {
          const t0 = target();
          return (
            <BotEditor
              w={w}
              bot={typeof t0 === 'string' ? undefined : t0}
              close={() => editingBot.set(null)}
            />
          );
        }}
      </If>
    </View>
  );
}
