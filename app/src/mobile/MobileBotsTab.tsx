import { effect, Image, Picker, Scroll, signal, Text, View } from 'nsh';
import { Input } from 'nsh/base';
import { colors } from '../theme';
import { t, tDecisionLabel } from '../i18n';
import type { Resident } from '../resident';
import type { Workspace } from '../workspace';
import { Action, Field, label, row, wrap } from '../components/kit';
import { Icon } from '../components/icons';
import { StreamMessage } from '../components/StreamMessage';
import { Browser, imageBlock, source } from '../components/Composer';
import { BotEditor } from '../components/BotEditor';
import { BotRoomView, CreateRoomSheet } from '../components/BotRoomView';
import { CleanApprovalCard } from '../chat/CleanApprovalCard';
import { createChatScrollController } from '../chat/chatScroll';
import { ChatJumpToBottomPill } from '../chat/ChatJumpToBottomPill';
import { StatusDot } from '../design/Primitives';
import { EASE_OUT_QUINT, MOTION_FAST, PRESS_SCALE } from '../design/motion';
import { MobileSheetSurface } from './MobileSheetSurface';
import { MobileConnectGuideCard } from './MobileConnectGuideCard';
import { hapticImpact, hapticSelection } from './haptics';

function computeMobileInputHeight(value: string): number {
  if (!value) return 34;
  let visualLines = 0;
  for (const line of value.split('\n')) {
    visualLines += Math.max(1, Math.ceil(line.length / 36));
  }
  return Math.min(104, Math.max(34, 14 + visualLines * 20));
}

function MobileBotChatView(props: { w: Workspace; bot: Resident; onBack: () => void }) {
  const { w, bot, onBack } = props;
  const mentionOpen = signal(false);
  const goalOpen = signal(false);
  const modelOpen = signal(false);
  const editing = signal(false);
  const voiceListening = signal(false);
  const goalCond = signal(bot.goalLoop().condition || '');
  const scrollCtrl = createChatScrollController();

  effect(() => {
    scrollCtrl.markSession(`${bot.spec().id}:${bot.activeTopicId()}`);
    const draft = bot.draft();
    const msgs = bot.thread().messages;
    const progress = `${msgs.length}:${draft?.text.length ?? 0}:${draft?.reason.length ?? 0}:${draft?.tools.length ?? 0}`;
    scrollCtrl.onStreamProgress(Boolean(draft), progress);
  });

  const pickPhoto = () =>
    void w.run(async () => {
      hapticSelection();
      const picks = await Picker.pickImages({ multiple: true, limit: 4, maxDimension: 1800 });
      for (const f of picks) {
        const blk = await imageBlock(f.file);
        bot.attachments.update((list) => [...list, { name: f.file.name, block: blk }]);
      }
    });

  const toggleVoice = () => {
    hapticImpact('light');
    if (!voiceListening()) {
      voiceListening.set(true);
      return;
    }
    voiceListening.set(false);
    const snippet = t('mobile.voiceSample');
    bot.prompt.set(bot.prompt().trim() ? bot.prompt().trim() + ' ' + snippet : snippet);
  };

  const submit = () => {
    if (bot.running()) {
      bot.stop();
      return;
    }
    if (!bot.prompt().trim() && !bot.attachments().length) return;
    hapticImpact('light');
    bot.send();
    scrollCtrl.scrollToBottom(true);
  };

  const canSend = () =>
    bot.running() || bot.prompt().trim().length > 0 || bot.attachments().length > 0;

  return (
    <View testID="mobile-bot-chat" style={{ flex: 1, minHeight: 0, backgroundColor: colors().canvas }}>
      {/* Slim 42px chat detail header */}
      <View
        style={{
          ...row,
          height: 42,
          paddingHorizontal: 10,
          borderBottomWidth: 1,
          borderColor: colors().line,
          gap: 6,
        }}
      >
        <Action
          size="xs"
          variant="ghost"
          icon="arrowLeft"
          id="mobile-chat-back"
          text={t('mobile.back')}
          on={() => {
            hapticSelection();
            onBack();
          }}
        />
        <Text
          style={{
            flex: 1,
            fontSize: 14,
            fontWeight: 600,
            color: colors().ink,
            numberOfLines: 1,
          }}
        >
          {bot.spec().name}
        </Text>
        <If when={bot.goalLoop().active}>
          <Text
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: colors().agentGlow,
              fontVariant: ['tabular-nums'],
            }}
          >
            {t('goalLoop.badge', {
              cur: bot.goalLoop().currentRound + 1,
              max: bot.goalLoop().maxRounds,
            })}
          </Text>
        </If>
        <View
          role="button"
          testID="mobile-chat-edit-bot"
          accessibilityLabel={t('bot.editBot')}
          onPress={() => {
            if (bot.running()) return;
            hapticSelection();
            editing.set(true);
          }}
          hoverStyle={{ backgroundColor: colors().hover }}
          activeStyle={PRESS_SCALE}
          style={{
            width: 28,
            height: 28,
            borderRadius: 7,
            alignItems: 'center',
            justifyContent: 'center',
            opacity: bot.running() ? 0.4 : 1,
            cursor: 'pointer',
            flexShrink: 0,
          }}
        >
          <Icon name="sliders" size={14.5} color={colors().secondary} />
        </View>
      </View>

      {/* Message stream with smart scroll controller & jump-to-bottom pill */}
      <View style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        <Scroll
          ref={(r) => scrollCtrl.bindRef(r)}
          onScroll={(e) => scrollCtrl.onScroll(e)}
          scrollEventThrottle={32}
          fadingEdgeLength={{ start: 12, end: 6 }}
          style={{ flex: 1 }}
          contentStyle={{ paddingHorizontal: 14, paddingTop: 12, paddingBottom: 18 }}
        >
          <View
            onLayout={(e) => scrollCtrl.onContentLayout(e.bounds.size.height)}
            style={{ gap: 12 }}
          >
            <If when={!bot.thread().messages.length && !bot.draft()}>
              <View style={{ paddingVertical: 44, alignItems: 'center', gap: 6 }}>
                <Icon name="bot" size={24} color={colors().muted} />
                <Text style={{ fontSize: 15, fontWeight: 600, color: colors().ink }}>
                  {bot.spec().name}
                </Text>
                <Text style={label}>{t('bot.heroTitle')}</Text>
              </View>
            </If>

            <Each of={bot.thread().messages} key={(m) => m.id}>
              {(m) => <StreamMessage w={w} message={m()} detail={bot.details()[m().id]} />}
            </Each>

            <If when={bot.draft()}>
              {(draft) => <StreamMessage w={w} draft={draft()} />}
            </If>

            <If when={bot.approval()}>
              {(app) => (
                <CleanApprovalCard
                  title={app().title}
                  detail={app().detail}
                  options={app().options.map((opt) => ({
                    id: opt.id,
                    label: tDecisionLabel(opt.label),
                    primary: opt.id === 'allow_once' || opt.id === 'once',
                    danger: opt.id === 'deny',
                    subtle: opt.id !== 'allow_once' && opt.id !== 'once' && opt.id !== 'deny',
                    onSelect: () => app().answer(opt.id),
                  }))}
                />
              )}
            </If>
          </View>
        </Scroll>
        <ChatJumpToBottomPill
          visible={scrollCtrl.showJumpPill()}
          streaming={Boolean(bot.draft())}
          onPress={() => scrollCtrl.scrollToBottom(true)}
        />
      </View>

      {/* Expandable model picker & Goal Loop drawers above composer */}
      <If when={modelOpen() && w.choices.length > 0}>
        <Scroll
          horizontal
          style={{
            maxHeight: 40,
            borderTopWidth: 1,
            borderColor: colors().line,
            backgroundColor: colors().subtle,
          }}
          contentStyle={{ ...row, paddingHorizontal: 12, paddingVertical: 5, gap: 6 }}
        >
          <Each of={w.choices} key={(c) => c.provider.provider_id + '-' + c.model}>
            {(c) => (
              <Action
                size="xs"
                pill
                active={
                  c().model === bot.spec().model &&
                  c().provider.provider_id === bot.spec().provider_id
                }
                text={c().model}
                on={() => {
                  void bot.choose(c());
                  modelOpen.set(false);
                }}
              />
            )}
          </Each>
        </Scroll>
      </If>

      <If when={goalOpen()}>
        <View
          style={{
            paddingHorizontal: 14,
            paddingVertical: 10,
            gap: 8,
            borderTopWidth: 1,
            borderColor: colors().line,
            backgroundColor: colors().subtle,
          }}
        >
          <Field
            id="mobile-goal-condition"
            title={t('goalLoop.condition')}
            value={goalCond}
            placeholder={t('goalLoop.conditionPlaceholder')}
          />
          <View style={wrap}>
            <Action
              size="xs"
              primary
              id="mobile-goal-start"
              text={t('goalLoop.start')}
              on={() => {
                if (goalCond().trim()) {
                  bot.startGoalLoop(goalCond().trim(), 3);
                  goalOpen.set(false);
                }
              }}
            />
            <If when={bot.goalLoop().active}>
              <Action
                size="xs"
                danger
                id="mobile-goal-stop"
                text={t('goalLoop.stop')}
                on={() => {
                  bot.stopGoalLoop();
                  goalOpen.set(false);
                }}
              />
            </If>
          </View>
        </View>
      </If>

      {/* Pill-free minimal bottom composer */}
      <View
        style={{
          paddingHorizontal: 12,
          paddingTop: 6,
          paddingBottom: 6,
          backgroundColor: colors().canvas,
          gap: 5,
        }}
      >
        <If when={bot.attachments().length > 0}>
          <Scroll horizontal style={{ maxHeight: 38 }} contentStyle={{ ...row, gap: 6 }}>
            <Each of={bot.attachments()}>
              {(f, i) => (
                <View
                  testID={'mobile-attachment-' + String(i())}
                  style={{
                    ...row,
                    gap: 5,
                    paddingHorizontal: 8,
                    paddingVertical: 3,
                    borderRadius: 8,
                    backgroundColor: colors().card,
                    borderWidth: 1,
                    borderColor: colors().line,
                  }}
                >
                  <If when={f().block.type === 'image'}>
                    <Image
                      src={source(f().block)}
                      style={{ width: 20, height: 20, borderRadius: 4 }}
                    />
                  </If>
                  <Text style={{ fontSize: 11.5, color: colors().ink, fontWeight: 500 }}>
                    {f().name}
                  </Text>
                  <Action
                    size="xs"
                    compact
                    variant="ghost"
                    icon="close"
                    text={t('common.remove')}
                    on={() => bot.attachments.update((list) => list.filter((_, k) => k !== i()))}
                  />
                </View>
              )}
            </Each>
          </Scroll>
        </If>

        {/* Borderless quiet model / goal micro-text row */}
        <View style={{ ...row, paddingHorizontal: 6, gap: 14 }}>
          <View
            role="button"
            testID="mobile-model-pill"
            accessibilityLabel={bot.spec().model || bot.spec().agent || 'Model'}
            onPress={() => {
              hapticSelection();
              modelOpen.set(!modelOpen());
            }}
            activeStyle={PRESS_SCALE}
            style={{ ...row, gap: 3, cursor: 'pointer' }}
          >
            <Text style={{ fontSize: 11, color: colors().muted, numberOfLines: 1 }}>
              {bot.spec().model || bot.spec().agent || 'Model'}
            </Text>
            <Icon name="chevronDown" size={10} color={colors().muted} />
          </View>
          <View
            role="button"
            testID="mobile-goal-pill"
            accessibilityLabel={t('goalLoop.trigger')}
            onPress={() => {
              hapticSelection();
              goalOpen.set(!goalOpen());
            }}
            activeStyle={PRESS_SCALE}
            style={{ ...row, gap: 3, cursor: 'pointer' }}
          >
            <Text
              style={{
                fontSize: 11,
                color: bot.goalLoop().active ? colors().agentGlow : colors().muted,
                fontWeight: bot.goalLoop().active ? 600 : 400,
              }}
            >
              {bot.goalLoop().active
                ? t('goalLoop.badge', {
                    cur: bot.goalLoop().currentRound + 1,
                    max: bot.goalLoop().maxRounds,
                  })
                : t('goalLoop.trigger')}
            </Text>
            <Icon
              name="chevronDown"
              size={10}
              color={bot.goalLoop().active ? colors().agentGlow : colors().muted}
            />
          </View>
        </View>

        {/* Single-capsule touch input */}
        <View
          style={{
            backgroundColor: colors().card,
            borderRadius: 20,
            borderCurve: 'continuous',
            borderWidth: 1,
            borderColor: colors().lineStrong,
            paddingLeft: 8,
            paddingRight: 6,
            paddingVertical: 5,
          }}
        >
          <View style={{ ...row, gap: 4, alignItems: 'flex-end' }}>
            <View style={{ ...row, gap: 1, paddingBottom: 2 }}>
              <Action
                size="xs"
                compact
                variant="ghost"
                icon="camera"
                id="mobile-chat-photo-btn"
                text={t('mobile.photoBtn')}
                on={pickPhoto}
              />
              <Action
                size="xs"
                compact
                variant="ghost"
                active={voiceListening()}
                icon="mic"
                id="mobile-chat-voice-btn"
                text={voiceListening() ? t('mobile.voiceRecording') : t('mobile.voiceBtn')}
                on={toggleVoice}
              />
              <Action
                size="xs"
                compact
                variant="ghost"
                icon="atSign"
                id="mobile-chat-mention-btn"
                text="@"
                on={() => mentionOpen.set(true)}
              />
            </View>
            <Input
              testID="mobile-chat-input"
              multiline
              placeholder={t('composer.placeholder', { name: bot.spec().name })}
              value={bot.prompt()}
              onChange={(e) => bot.prompt.set(e.value)}
              onSubmit={submit}
              style={{
                flex: 1,
                height: computeMobileInputHeight(bot.prompt()),
                paddingHorizontal: 4,
                paddingVertical: 6,
                color: colors().ink,
                placeholderColor: colors().muted,
                fontSize: 14,
              }}
            />
            <View
              role="button"
              testID="mobile-chat-send"
              accessibilityLabel={bot.running() ? t('composer.stop') : t('composer.send')}
              onPress={submit}
              activeStyle={PRESS_SCALE}
              style={{
                width: 30,
                height: 30,
                borderRadius: 15,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: bot.running()
                  ? colors().dangerSoft
                  : canSend()
                    ? colors().accent
                    : colors().subtle,
                borderWidth: bot.running() ? 1 : 0,
                borderColor: bot.running() ? colors().danger : 'transparent',
                cursor: 'pointer',
                transform: [{ scale: canSend() ? 1 : 0.94 }],
                transitionProperty: 'colors, opacity, transform',
                transitionDuration: MOTION_FAST,
                transitionTimingFunction: EASE_OUT_QUINT,
              }}
            >
              <Icon
                name={bot.running() ? 'stop' : 'arrowUp'}
                size={13.5}
                strokeWidth={1.85}
                color={
                  bot.running()
                    ? colors().danger
                    : canSend()
                      ? colors().onAccent
                      : colors().muted
                }
              />
            </View>
          </View>
        </View>
      </View>

      <If when={editing()}>
        <BotEditor w={w} bot={bot} close={() => editing.set(false)} />
      </If>
      <If when={mentionOpen()}>
        <MobileSheetSurface
          testID="mobile-mention-sheet"
          title={t('composer.mentionFile')}
          icon="atSign"
          maxHeight="76%"
          close={() => mentionOpen.set(false)}
        >
          <Scroll style={{ maxHeight: 340 }}>
            <Browser bot={bot} mention close={() => mentionOpen.set(false)} />
          </Scroll>
        </MobileSheetSurface>
      </If>
    </View>
  );
}

export function MobileBotsTab(props: { w: Workspace }) {
  const { w } = props;
  const creatingBot = signal(false);
  const creatingRoom = signal(false);

  const openBot = (b: Resident) => {
    hapticSelection();
    w.activeRoom.set(null);
    void w.select(b);
    w.mobileBotOpen.set(true);
  };

  return (
    <View testID="mobile-page-bots" style={{ flex: 1, minHeight: 0, backgroundColor: colors().canvas }}>
      <If
        when={w.activeRoom()}
        else={
          <If
            when={w.mobileBotOpen() ? w.selected() : null}
            else={
              <View style={{ flex: 1, minHeight: 0 }}>
                {/* Borderless compact action strip */}
                <View
                  style={{
                    ...row,
                    paddingHorizontal: 18,
                    paddingTop: 2,
                    paddingBottom: 6,
                    gap: 6,
                  }}
                >
                  <Text style={{ flex: 1, fontSize: 12, fontWeight: 500, color: colors().muted }}>
                    {t('bot.rosterTitle')}
                  </Text>
                  <Action
                    size="xs"
                    variant="subtle"
                    icon="users"
                    id="mobile-new-room-btn"
                    text={t('bot.newRoom')}
                    on={() => creatingRoom.set(true)}
                  />
                  <Action
                    size="xs"
                    primary
                    icon="plus"
                    id="mobile-new-bot-btn"
                    text={t('bot.newBot')}
                    on={() => creatingBot.set(true)}
                  />
                </View>

                <Scroll
                  style={{ flex: 1 }}
                  contentStyle={{ paddingHorizontal: 18, paddingBottom: 18 }}
                >
                  <If when={w.botRooms().length > 0}>
                    <View style={{ paddingTop: 6, paddingBottom: 8 }}>
                      <Text
                        style={{
                          fontSize: 11.5,
                          fontWeight: 600,
                          color: colors().muted,
                          paddingBottom: 4,
                        }}
                      >
                        {t('bot.roomsSection')}
                      </Text>
                      <Each of={w.botRooms()} key={(r) => r.id}>
                        {(rm) => (
                          <View
                            role="button"
                            testID={'mobile-room-row-' + rm().id.replace(/:/g, '-')}
                            onPress={() => {
                              hapticSelection();
                              w.activeRoom.set(rm());
                            }}
                            activeStyle={{ opacity: 0.72 }}
                            style={{
                              ...row,
                              paddingVertical: 11,
                              borderBottomWidth: 1,
                              borderColor: colors().line,
                              gap: 11,
                              cursor: 'pointer',
                            }}
                          >
                            <View
                              style={{
                                width: 36,
                                height: 36,
                                borderRadius: 11,
                                borderCurve: 'continuous',
                                backgroundColor: colors().subtle,
                                alignItems: 'center',
                                justifyContent: 'center',
                              }}
                            >
                              <Icon name="users" size={16} color={colors().secondary} />
                            </View>
                            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                              <Text
                                style={{
                                  fontSize: 14,
                                  fontWeight: 600,
                                  color: colors().ink,
                                  numberOfLines: 1,
                                }}
                              >
                                {rm().title ?? rm().name ?? 'Room'}
                              </Text>
                              <Text style={{ fontSize: 12, color: colors().muted, numberOfLines: 1 }}>
                                {rm().goal}
                              </Text>
                            </View>
                            <Icon name="chevronRight" size={14} color={colors().muted} />
                          </View>
                        )}
                      </Each>
                    </View>
                  </If>

                  <View>
                    <If when={!w.bots().length}>
                      <If
                        when={!w.account() && !w.pairedMobileCred() && w.nodes.length === 0}
                        else={
                          <Text style={{ ...label, paddingVertical: 28, textAlign: 'center' }}>
                            {t('bot.heroTitle')}
                          </Text>
                        }
                      >
                        <MobileConnectGuideCard w={w} />
                      </If>
                    </If>
                    <Each of={w.bots()} key={(b) => b.spec().id}>
                      {(b) => {
                        const rawColor = () => b().spec().color?.trim() || '';
                        const avatarBg = () =>
                          /^#[0-9a-fA-F]{6}$/.test(rawColor())
                            ? rawColor() + '22'
                            : colors().subtle;
                        const statusTone = (): 'pending' | 'online' | null =>
                          b().approval() ? 'pending' : b().running() ? 'online' : null;
                        return (
                          <View
                            role="button"
                            testID={'mobile-bot-row-' + b().spec().id.replace(/:/g, '-')}
                            onPress={() => openBot(b())}
                            activeStyle={{ opacity: 0.72 }}
                            style={{
                              ...row,
                              paddingVertical: 11,
                              borderBottomWidth: 1,
                              borderColor: colors().line,
                              gap: 11,
                              cursor: 'pointer',
                            }}
                          >
                            <View
                              style={{
                                position: 'relative',
                                width: 36,
                                height: 36,
                                borderRadius: 11,
                                borderCurve: 'continuous',
                                backgroundColor: avatarBg(),
                                alignItems: 'center',
                                justifyContent: 'center',
                              }}
                            >
                              <Text style={{ fontSize: 13.5, fontWeight: 600, color: colors().ink }}>
                                {b().spec().badge || b().spec().name.slice(0, 1).toUpperCase()}
                              </Text>
                              <If when={statusTone()}>
                                {(tone) => (
                                  <View
                                    style={{
                                      position: 'absolute',
                                      right: -1,
                                      bottom: -1,
                                      padding: 1.5,
                                      borderRadius: 6,
                                      backgroundColor: colors().canvas,
                                    }}
                                  >
                                    <StatusDot tone={tone()} size={6} />
                                  </View>
                                )}
                              </If>
                            </View>
                            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                              <Text
                                style={{
                                  fontSize: 14,
                                  fontWeight: 600,
                                  color: colors().ink,
                                  numberOfLines: 1,
                                }}
                              >
                                {b().spec().name}
                              </Text>
                              <Text style={{ fontSize: 12, color: colors().muted, numberOfLines: 1 }}>
                                {b().snippet() || b().spec().model || b().spec().agent}
                              </Text>
                            </View>
                            <Icon name="chevronRight" size={14} color={colors().muted} />
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                </Scroll>
              </View>
            }
          >
            {(activeBot) => (
              <MobileBotChatView
                w={w}
                bot={activeBot()}
                onBack={() => w.mobileBotOpen.set(false)}
              />
            )}
          </If>
        }
      >
        {(rm) => <BotRoomView w={w} room={rm()} onLeave={() => w.activeRoom.set(null)} />}
      </If>

      <If when={creatingBot()}>
        <BotEditor w={w} close={() => creatingBot.set(false)} />
      </If>
      <If when={creatingRoom()}>
        <CreateRoomSheet w={w} close={() => creatingRoom.set(false)} />
      </If>
    </View>
  );
}
