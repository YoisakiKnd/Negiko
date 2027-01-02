import { effect, Image, Picker, Scroll, signal, Text, View } from 'nsh';
import { Input } from 'nsh/base';
import { colors } from '../theme';
import { t, tDecisionLabel } from '../i18n';
import type { BotSpec, Resident } from '../resident';
import type { Workspace } from '../workspace';
import { Action, Field, label, row, wrap } from '../components/kit';
import { Icon, type Glyph } from '../components/icons';
import { StreamMessage } from '../components/StreamMessage';
import { Browser, imageBlock, source } from '../components/Composer';
import { BotEditor } from '../components/BotEditor';
import { BotSoulMemoryDrawer } from '../components/BotSoulMemoryDrawer';
import { BotRoomView, CreateRoomSheet } from '../components/BotRoomView';
import { CleanApprovalCard } from '../chat/CleanApprovalCard';
import { createChatScrollController } from '../chat/chatScroll';
import { ChatJumpToBottomPill } from '../chat/ChatJumpToBottomPill';
import { StatusDot } from '../design/Primitives';
import { EASE_OUT_QUINT, MOTION_FAST, PRESS_SCALE } from '../design/motion';
import { MobileSheetSurface } from './MobileSheetSurface';
import { MobileConnectGuideCard } from './MobileConnectGuideCard';
import { hapticImpact, hapticSelection } from './haptics';

type BotPersona = {
  avatarImage: string;
  avatarIcon: string;
  backdrop: string;
  tagline: string;
  greeting: string;
  starters: string[];
};

function readBotPersona(spec: BotSpec): BotPersona {
  const s = spec as unknown as Record<string, unknown>;
  const avatarImage =
    typeof s.avatar_image === 'string' && s.avatar_image.trim() ? s.avatar_image.trim() : '';
  const avatarIcon =
    typeof s.avatar_icon === 'string' && s.avatar_icon.trim() ? s.avatar_icon.trim() : '';
  const rawBackdrop = typeof s.backdrop === 'string' ? s.backdrop.trim() : '';
  const backdrop = /^#[0-9a-fA-F]{6}$/.test(rawBackdrop) ? rawBackdrop : '';
  const tagline = typeof s.tagline === 'string' && s.tagline.trim() ? s.tagline.trim() : '';
  const greeting = typeof s.greeting === 'string' && s.greeting.trim() ? s.greeting.trim() : '';
  const starters = Array.isArray(s.starters)
    ? s.starters
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim())
    : [];
  return { avatarImage, avatarIcon, backdrop, tagline, greeting, starters };
}

function BotAvatar(props: {
  spec: BotSpec;
  size: number;
  borderRadius: number;
  statusTone?: 'pending' | 'online' | null;
}) {
  const persona = () => readBotPersona(props.spec);
  const rawColor = () => props.spec.color?.trim() || '';
  const isHexColor = () => /^#[0-9a-fA-F]{6}$/.test(rawColor());
  const avatarBg = () => (isHexColor() ? rawColor() + '22' : colors().subtle);
  const iconColor = () => (isHexColor() ? rawColor() : colors().ink);

  return (
    <View
      style={{
        position: 'relative',
        width: props.size,
        height: props.size,
        borderRadius: props.borderRadius,
        borderCurve: 'continuous',
        backgroundColor: avatarBg(),
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      <If
        when={persona().avatarImage}
        else={
          <If
            when={persona().avatarIcon}
            else={
              <Text
                style={{
                  fontSize: Math.round(props.size * 0.36),
                  fontWeight: 600,
                  color: colors().ink,
                }}
              >
                {props.spec.badge || props.spec.name.slice(0, 1).toUpperCase()}
              </Text>
            }
          >
            {(iconName) => (
              <Icon
                name={iconName() as Glyph}
                size={Math.round(props.size * 0.48)}
                color={iconColor()}
              />
            )}
          </If>
        }
      >
        {(uri) => (
          <Image
            src={uri()}
            style={{
              width: props.size,
              height: props.size,
              borderRadius: props.borderRadius,
              borderCurve: 'continuous',
            }}
          />
        )}
      </If>

      <If when={props.statusTone}>
        {(tone) => (
          <View
            style={{
              position: 'absolute',
              right: -2,
              bottom: -2,
              padding: 2,
              borderRadius: 6,
              backgroundColor: colors().canvas,
            }}
          >
            <StatusDot tone={tone()} size={6.5} />
          </View>
        )}
      </If>
    </View>
  );
}

function computeMobileInputHeight(value: string): number {
  if (!value) return 36;
  let visualLines = 0;
  for (const line of value.split('\n')) {
    visualLines += Math.max(1, Math.ceil(line.length / 36));
  }
  return Math.min(108, Math.max(36, 16 + visualLines * 20));
}

function MobileBotChatView(props: { w: Workspace; bot: Resident; onBack: () => void }) {
  const { w, bot, onBack } = props;
  const mentionOpen = signal(false);
  const goalOpen = signal(false);
  const modelOpen = signal(false);
  const editing = signal(false);
  const soulOpen = signal(false);
  const voiceListening = signal(false);
  const goalCond = signal(bot.goalLoop().condition || '');
  const scrollCtrl = createChatScrollController();

  const persona = () => readBotPersona(bot.spec());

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

  const sendStarter = (text: string) => {
    hapticImpact('light');
    bot.prompt.set(text);
    bot.send();
    scrollCtrl.scrollToBottom(true);
  };

  const canSend = () =>
    bot.running() || bot.prompt().trim().length > 0 || bot.attachments().length > 0;

  return (
    <View testID="mobile-bot-chat" style={{ flex: 1, minHeight: 0, backgroundColor: colors().canvas }}>
      {/* Spacious 46px chat detail header */}
      <View
        style={{
          ...row,
          height: 46,
          paddingHorizontal: 14,
          borderBottomWidth: 1,
          borderColor: colors().line,
          gap: 8,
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
        <BotAvatar spec={bot.spec()} size={26} borderRadius={8} />
        <Text
          style={{
            flex: 1,
            fontSize: 15,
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
          testID="mobile-chat-soul-btn"
          accessibilityLabel={t('soul.drawerTitle')}
          onPress={() => {
            hapticSelection();
            soulOpen.set(true);
          }}
          hoverStyle={{ backgroundColor: colors().hover }}
          activeStyle={PRESS_SCALE}
          style={{
            width: 32,
            height: 32,
            borderRadius: 8,
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            flexShrink: 0,
          }}
        >
          <Icon name="database" size={15} color={colors().secondary} />
        </View>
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
            width: 32,
            height: 32,
            borderRadius: 8,
            alignItems: 'center',
            justifyContent: 'center',
            opacity: bot.running() ? 0.4 : 1,
            cursor: 'pointer',
            flexShrink: 0,
          }}
        >
          <Icon name="sliders" size={15.5} color={colors().secondary} />
        </View>
      </View>

      {/* Message stream with optional top ambient backdrop glow & smart scroll controller */}
      <View style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        <If when={persona().backdrop}>
          {(hex) => (
            <View
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                right: 0,
                height: 156,
                backgroundColor: hex() + '14',
              }}
            />
          )}
        </If>
        <Scroll
          ref={(r) => scrollCtrl.bindRef(r)}
          onScroll={(e) => scrollCtrl.onScroll(e)}
          scrollEventThrottle={32}
          fadingEdgeLength={{ start: 12, end: 6 }}
          style={{ flex: 1 }}
          contentStyle={{ paddingHorizontal: 18, paddingTop: 16, paddingBottom: 22 }}
        >
          <View
            onLayout={(e) => scrollCtrl.onContentLayout(e.bounds.size.height)}
            style={{ gap: 16 }}
          >
            <If when={!bot.thread().messages.length && !bot.draft()}>
              <View
                testID="mobile-bot-welcome"
                style={{
                  paddingVertical: 44,
                  paddingHorizontal: 10,
                  alignItems: 'center',
                  gap: 12,
                }}
              >
                <BotAvatar spec={bot.spec()} size={60} borderRadius={18} />
                <View style={{ alignItems: 'center', gap: 5 }}>
                  <Text
                    style={{
                      fontSize: 18,
                      fontWeight: 700,
                      letterSpacing: -0.25,
                      color: colors().ink,
                      textAlign: 'center',
                    }}
                  >
                    {bot.spec().name}
                  </Text>
                  <If when={persona().tagline}>
                    {(tagline) => (
                      <Text
                        style={{
                          fontSize: 13.5,
                          color: colors().secondary,
                          textAlign: 'center',
                          lineHeight: 20,
                        }}
                      >
                        {tagline()}
                      </Text>
                    )}
                  </If>
                </View>

                <If
                  when={persona().greeting}
                  else={
                    <If when={!persona().tagline}>
                      <Text style={{ ...label, textAlign: 'center' }}>{t('bot.heroTitle')}</Text>
                    </If>
                  }
                >
                  {(greeting) => (
                    <View
                      style={{
                        width: '100%',
                        maxWidth: 340,
                        paddingHorizontal: 16,
                        paddingVertical: 13,
                        borderRadius: 14,
                        borderCurve: 'continuous',
                        backgroundColor: colors().card,
                        borderWidth: 1,
                        borderColor: colors().line,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 13.5,
                          color: colors().ink,
                          lineHeight: 21,
                          textAlign: 'center',
                        }}
                      >
                        {greeting()}
                      </Text>
                    </View>
                  )}
                </If>

                <If when={persona().starters.length > 0}>
                  <View style={{ width: '100%', maxWidth: 340, gap: 9, paddingTop: 6 }}>
                    <Each of={persona().starters}>
                      {(starter, idx) => (
                        <View
                          role="button"
                          testID={'mobile-bot-starter-' + String(idx())}
                          onPress={() => sendStarter(starter())}
                          hoverStyle={{ backgroundColor: colors().hover }}
                          activeStyle={PRESS_SCALE}
                          style={{
                            ...row,
                            paddingHorizontal: 15,
                            paddingVertical: 12,
                            borderRadius: 13,
                            borderCurve: 'continuous',
                            backgroundColor: colors().card,
                            borderWidth: 1,
                            borderColor: colors().line,
                            gap: 10,
                            cursor: 'pointer',
                            transitionProperty: 'colors, opacity, transform',
                            transitionDuration: MOTION_FAST,
                            transitionTimingFunction: EASE_OUT_QUINT,
                          }}
                        >
                          <Text
                            style={{
                              flex: 1,
                              fontSize: 13.5,
                              color: colors().ink,
                              lineHeight: 19,
                            }}
                          >
                            {starter()}
                          </Text>
                          <Icon name="arrowUp" size={14} color={colors().muted} />
                        </View>
                      )}
                    </Each>
                  </View>
                </If>
              </View>
            </If>

            <Each of={bot.thread().messages} key={(m) => m.id}>
              {(m) => (
                <StreamMessage
                  w={w}
                  message={m()}
                  detail={bot.details()[m().id]}
                  onOpenSoulMemory={() => soulOpen.set(true)}
                />
              )}
            </Each>

            <If when={bot.draft()}>
              {(draft) => (
                <StreamMessage
                  w={w}
                  draft={draft()}
                  onOpenSoulMemory={() => soulOpen.set(true)}
                />
              )}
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
            maxHeight: 44,
            borderTopWidth: 1,
            borderColor: colors().line,
            backgroundColor: colors().subtle,
          }}
          contentStyle={{ ...row, paddingHorizontal: 14, paddingVertical: 6, gap: 8 }}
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
            paddingHorizontal: 16,
            paddingVertical: 12,
            gap: 10,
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

      {/* Spacious bottom composer dock */}
      <View
        style={{
          paddingHorizontal: 14,
          paddingVertical: 10,
          backgroundColor: colors().canvas,
          gap: 8,
        }}
      >
        <If when={bot.attachments().length > 0}>
          <Scroll horizontal style={{ maxHeight: 40 }} contentStyle={{ ...row, gap: 8 }}>
            <Each of={bot.attachments()}>
              {(f, i) => (
                <View
                  testID={'mobile-attachment-' + String(i())}
                  style={{
                    ...row,
                    gap: 6,
                    paddingHorizontal: 9,
                    paddingVertical: 4,
                    borderRadius: 9,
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
                  <Text style={{ fontSize: 12, color: colors().ink, fontWeight: 500 }}>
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

        {/* Quiet model / goal micro-text row */}
        <View style={{ ...row, paddingHorizontal: 6, gap: 16 }}>
          <View
            role="button"
            testID="mobile-model-pill"
            accessibilityLabel={bot.spec().model || bot.spec().agent || 'Model'}
            onPress={() => {
              hapticSelection();
              modelOpen.set(!modelOpen());
            }}
            activeStyle={PRESS_SCALE}
            style={{ ...row, gap: 4, cursor: 'pointer' }}
          >
            <Text style={{ fontSize: 11.5, color: colors().muted, numberOfLines: 1 }}>
              {bot.spec().model || bot.spec().agent || 'Model'}
            </Text>
            <Icon name="chevronDown" size={10.5} color={colors().muted} />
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
            style={{ ...row, gap: 4, cursor: 'pointer' }}
          >
            <Text
              style={{
                fontSize: 11.5,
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
              size={10.5}
              color={bot.goalLoop().active ? colors().agentGlow : colors().muted}
            />
          </View>
        </View>

        {/* Touch input dock */}
        <View
          style={{
            backgroundColor: colors().card,
            borderRadius: 20,
            borderCurve: 'continuous',
            borderWidth: 1,
            borderColor: colors().lineStrong,
            paddingLeft: 10,
            paddingRight: 7,
            paddingVertical: 6,
          }}
        >
          <View style={{ ...row, gap: 5, alignItems: 'flex-end' }}>
            <View style={{ ...row, gap: 2, paddingBottom: 2 }}>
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
                paddingHorizontal: 5,
                paddingVertical: 7,
                color: colors().ink,
                placeholderColor: colors().muted,
                fontSize: 14.5,
              }}
            />
            <View
              role="button"
              testID="mobile-chat-send"
              accessibilityLabel={bot.running() ? t('composer.stop') : t('composer.send')}
              onPress={submit}
              activeStyle={PRESS_SCALE}
              style={{
                width: 32,
                height: 32,
                borderRadius: 16,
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
                size={14}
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
      <If when={soulOpen()}>
        <MobileSheetSurface
          testID="mobile-soul-sheet"
          title={t('soul.drawerTitle')}
          icon="database"
          maxHeight="84%"
          close={() => soulOpen.set(false)}
        >
          <View style={{ height: 420 }}>
            <BotSoulMemoryDrawer w={w} bot={bot} embedded />
          </View>
        </MobileSheetSurface>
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
                {/* Clean right-aligned action row */}
                <View
                  style={{
                    ...row,
                    justifyContent: 'flex-end',
                    paddingHorizontal: 20,
                    paddingTop: 2,
                    paddingBottom: 10,
                    gap: 8,
                  }}
                >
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
                  contentStyle={{ paddingHorizontal: 20, paddingTop: 2, paddingBottom: 32 }}
                >
                  <If when={w.botRooms().length > 0}>
                    <View style={{ paddingBottom: 14 }}>
                      <Text
                        style={{
                          fontSize: 12,
                          fontWeight: 600,
                          color: colors().muted,
                          paddingBottom: 6,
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
                              paddingVertical: 15,
                              borderBottomWidth: 1,
                              borderColor: colors().line,
                              gap: 13,
                              cursor: 'pointer',
                            }}
                          >
                            <View
                              style={{
                                width: 42,
                                height: 42,
                                borderRadius: 13,
                                borderCurve: 'continuous',
                                backgroundColor: colors().subtle,
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexShrink: 0,
                              }}
                            >
                              <Icon name="users" size={18} color={colors().secondary} />
                            </View>
                            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                              <Text
                                style={{
                                  fontSize: 15,
                                  fontWeight: 600,
                                  color: colors().ink,
                                  numberOfLines: 1,
                                }}
                              >
                                {rm().title ?? rm().name ?? 'Room'}
                              </Text>
                              <Text style={{ fontSize: 12.5, color: colors().muted, numberOfLines: 1 }}>
                                {rm().goal}
                              </Text>
                            </View>
                            <Icon name="chevronRight" size={15} color={colors().muted} />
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
                          <Text style={{ ...label, paddingVertical: 36, textAlign: 'center' }}>
                            {t('bot.heroTitle')}
                          </Text>
                        }
                      >
                        <MobileConnectGuideCard w={w} />
                      </If>
                    </If>
                    <Each of={w.bots()} key={(b) => b.spec().id}>
                      {(b) => {
                        const persona = () => readBotPersona(b().spec());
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
                              paddingVertical: 15,
                              borderBottomWidth: 1,
                              borderColor: colors().line,
                              gap: 13,
                              cursor: 'pointer',
                            }}
                          >
                            <BotAvatar
                              spec={b().spec()}
                              size={42}
                              borderRadius={13}
                              statusTone={statusTone()}
                            />
                            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                              <Text
                                style={{
                                  fontSize: 15,
                                  fontWeight: 600,
                                  color: colors().ink,
                                  numberOfLines: 1,
                                }}
                              >
                                {b().spec().name}
                              </Text>
                              <Text style={{ fontSize: 12.5, color: colors().muted, numberOfLines: 1 }}>
                                {b().snippet() || persona().tagline || b().spec().model || b().spec().agent}
                              </Text>
                            </View>
                            <Icon name="chevronRight" size={15} color={colors().muted} />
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
