import { Image, Overlay, Picker, Scroll, signal, Text, View } from 'nsh';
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
import { hapticImpact, hapticSelection } from './haptics';

function MobileBotChatView(props: { w: Workspace; bot: Resident; onBack: () => void }) {
  const { w, bot, onBack } = props;
  const mentionOpen = signal(false);
  const goalOpen = signal(false);
  const modelOpen = signal(false);
  const voiceListening = signal(false);
  const goalCond = signal(bot.goalLoop().condition || '');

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
  };

  return (
    <View testID="mobile-bot-chat" style={{ flex: 1, minHeight: 0, backgroundColor: colors().canvas }}>
      <View
        style={{
          ...row,
          height: 48,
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
            fontSize: 14.5,
            fontWeight: 700,
            color: colors().ink,
            numberOfLines: 1,
          }}
        >
          {bot.spec().name}
        </Text>
        <Action
          size="xs"
          variant="subtle"
          pill
          id="mobile-model-pill"
          text={bot.spec().model || bot.spec().agent || 'Model'}
          on={() => modelOpen.set(!modelOpen())}
        />
        <Action
          size="xs"
          variant="subtle"
          pill
          active={bot.goalLoop().active}
          id="mobile-goal-pill"
          text={bot.goalLoop().active ? t('goalLoop.badge', { cur: bot.goalLoop().currentRound + 1, max: bot.goalLoop().maxRounds }) : t('goalLoop.trigger')}
          on={() => goalOpen.set(!goalOpen())}
        />
      </View>

      <If when={modelOpen() && w.choices.length > 0}>
        <Scroll
          horizontal
          style={{ maxHeight: 42, borderBottomWidth: 1, borderColor: colors().line, backgroundColor: colors().subtle }}
          contentStyle={{ ...row, paddingHorizontal: 12, paddingVertical: 6, gap: 6 }}
        >
          <Each of={w.choices} key={(c) => c.provider.provider_id + '-' + c.model}>
            {(c) => (
              <Action
                size="xs"
                pill
                active={c().model === bot.spec().model && c().provider.provider_id === bot.spec().provider_id}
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
            padding: 12,
            gap: 8,
            borderBottomWidth: 1,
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

      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 14, gap: 12, paddingBottom: 16 }}>
        <If when={!bot.thread().messages.length && !bot.draft()}>
          <View style={{ paddingVertical: 40, alignItems: 'center', gap: 6 }}>
            <Icon name="bot" size={26} color={colors().jade} />
            <Text style={{ fontSize: 15, fontWeight: 700, color: colors().ink }}>
              {bot.spec().name}
            </Text>
            <Text style={label}>{t('bot.heroTitle')}</Text>
          </View>
        </If>

        <Each of={bot.thread().messages} key={(m) => m.id}>
          {(m) => <StreamMessage message={m()} detail={bot.details()[m().id]} />}
        </Each>

        <If when={bot.draft()}>
          {(draft) => (
            <View style={{ gap: 6, paddingTop: 6 }}>
              <Text style={{ fontSize: 13.5, color: colors().ink, lineHeight: 20 }}>
                {draft().text || t('common.loading')}
              </Text>
            </View>
          )}
        </If>

        <If when={bot.approval()}>
          {(app) => (
            <View
              style={{
                paddingTop: 10,
                borderTopWidth: 1,
                borderColor: colors().amber,
                gap: 6,
              }}
            >
              <Text style={{ fontSize: 13, fontWeight: 700, color: colors().amber }}>{app().title}</Text>
              <Text style={label}>{app().detail}</Text>
              <View style={wrap}>
                <Each of={app().options} key={(o) => o.id}>
                  {(opt) => (
                    <Action
                      size="xs"
                      primary={opt().id === 'allow_once' || opt().id === 'once'}
                      danger={opt().id === 'deny'}
                      text={tDecisionLabel(opt().label)}
                      on={() => app().answer(opt().id)}
                    />
                  )}
                </Each>
              </View>
            </View>
          )}
        </If>
      </Scroll>

      {/* Mobile Touch Composer */}
      <View
        style={{
          paddingHorizontal: 12,
          paddingTop: 8,
          paddingBottom: 10,
          borderTopWidth: 1,
          borderColor: colors().line,
          backgroundColor: colors().sidebar,
          gap: 8,
        }}
      >
        <If when={bot.attachments().length > 0}>
          <Scroll horizontal style={{ maxHeight: 42 }} contentStyle={{ ...row, gap: 6 }}>
            <Each of={bot.attachments()}>
              {(f, i) => (
                <View
                  testID={'mobile-attachment-' + String(i())}
                  style={{
                    ...row,
                    gap: 5,
                    paddingHorizontal: 7,
                    paddingVertical: 3,
                    borderRadius: 7,
                    backgroundColor: colors().soft,
                  }}
                >
                  <If when={f().block.type === 'image'}>
                    <Image src={source(f().block)} style={{ width: 22, height: 22, borderRadius: 4 }} />
                  </If>
                  <Text style={{ fontSize: 11.5, color: colors().jade, fontWeight: 600 }}>
                    {f().name}
                  </Text>
                  <Action
                    size="xs"
                    compact
                    icon="close"
                    text={t('common.remove')}
                    on={() => bot.attachments.update((list) => list.filter((_, k) => k !== i()))}
                  />
                </View>
              )}
            </Each>
          </Scroll>
        </If>

        <View style={{ ...row, gap: 6 }}>
          <Action
            size="xs"
            variant="subtle"
            pill
            icon="camera"
            id="mobile-chat-photo-btn"
            text={t('mobile.photoBtn')}
            on={pickPhoto}
          />
          <Action
            size="xs"
            variant="subtle"
            pill
            active={voiceListening()}
            icon="mic"
            id="mobile-chat-voice-btn"
            text={voiceListening() ? t('mobile.voiceRecording') : t('mobile.voiceBtn')}
            on={toggleVoice}
          />
          <Action
            size="xs"
            variant="subtle"
            pill
            icon="atSign"
            id="mobile-chat-mention-btn"
            text="@"
            on={() => mentionOpen.set(true)}
          />
        </View>

        <View style={{ ...row, gap: 8, alignItems: 'flex-end' }}>
          <Input
            testID="mobile-chat-input"
            multiline
            placeholder={t('composer.placeholder', { name: bot.spec().name })}
            value={bot.prompt()}
            onChange={(e) => bot.prompt.set(e.value)}
            onSubmit={submit}
            style={{
              flex: 1,
              minHeight: 38,
              maxHeight: 96,
              paddingHorizontal: 11,
              paddingVertical: 8,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: colors().lineStrong,
              backgroundColor: colors().canvas,
              color: colors().ink,
              placeholderColor: colors().muted,
              fontSize: 14,
            }}
          />
          <Action
            primary
            danger={bot.running()}
            icon={bot.running() ? 'stop' : 'send'}
            id="mobile-chat-send"
            text={bot.running() ? t('composer.stop') : t('composer.send')}
            on={submit}
          />
        </View>
      </View>

      <If when={mentionOpen()}>
        <Overlay
          onCancel={() => mentionOpen.set(false)}
          style={{
            top: 0,
            bottom: 0,
            left: 0,
            right: 0,
            backgroundColor: '#00000099',
            justifyContent: 'flex-end',
          }}
        >
          <View
            style={{
              width: '100%',
              maxHeight: '75%',
              backgroundColor: colors().canvas,
              borderTopLeftRadius: 16,
              borderTopRightRadius: 16,
              borderTopWidth: 1,
              borderColor: colors().lineStrong,
              padding: 16,
              gap: 10,
            }}
          >
            <View style={row}>
              <Text style={{ flex: 1, fontSize: 14, fontWeight: 700, color: colors().ink }}>
                {t('composer.mentionFile')}
              </Text>
              <Action size="xs" icon="close" text={t('common.close')} on={() => mentionOpen.set(false)} />
            </View>
            <Scroll style={{ maxHeight: 340 }}>
              <Browser bot={bot} mention close={() => mentionOpen.set(false)} />
            </Scroll>
          </View>
        </Overlay>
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
                <View
                  style={{
                    ...row,
                    height: 48,
                    paddingHorizontal: 16,
                    borderBottomWidth: 1,
                    borderColor: colors().line,
                    gap: 6,
                  }}
                >
                  <Icon name="bot" size={16} color={colors().jade} />
                  <Text style={{ flex: 1, fontSize: 16, fontWeight: 700, color: colors().ink }}>
                    {t('mobile.tabBots')}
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

                <Scroll style={{ flex: 1 }} contentStyle={{ paddingHorizontal: 16, paddingBottom: 20 }}>
                  <If when={w.botRooms().length > 0}>
                    <View style={{ paddingTop: 12, paddingBottom: 6 }}>
                      <Text style={{ ...label, fontWeight: 600 }}>{t('bot.roomsSection')}</Text>
                      <Each of={w.botRooms()} key={(r) => r.id}>
                        {(rm) => (
                          <View
                            role="button"
                            testID={'mobile-room-row-' + rm().id.replace(/:/g, '-')}
                            onPress={() => {
                              hapticSelection();
                              w.activeRoom.set(rm());
                            }}
                            style={{
                              ...row,
                              paddingVertical: 12,
                              borderBottomWidth: 1,
                              borderColor: colors().line,
                              gap: 10,
                              cursor: 'pointer',
                            }}
                          >
                            <Icon name="users" size={18} color={colors().jade} />
                            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                              <Text style={{ fontSize: 14, fontWeight: 600, color: colors().ink, numberOfLines: 1 }}>
                                {rm().title ?? rm().name ?? 'Room'}
                              </Text>
                              <Text style={{ ...label, numberOfLines: 1 }}>{rm().goal}</Text>
                            </View>
                            <Icon name="chevronRight" size={14} color={colors().muted} />
                          </View>
                        )}
                      </Each>
                    </View>
                  </If>

                  <View style={{ paddingTop: 10 }}>
                    <Text style={{ ...label, fontWeight: 600, paddingBottom: 4 }}>
                      {t('bot.rosterTitle')}
                    </Text>
                    <If when={!w.bots().length}>
                      <Text style={{ ...label, paddingVertical: 20, textAlign: 'center' }}>
                        {t('bot.heroTitle')}
                      </Text>
                    </If>
                    <Each of={w.bots()} key={(b) => b.spec().id}>
                      {(b) => (
                        <View
                          role="button"
                          testID={'mobile-bot-row-' + b().spec().id.replace(/:/g, '-')}
                          onPress={() => openBot(b())}
                          style={{
                            ...row,
                            paddingVertical: 12,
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
                              backgroundColor: b().spec().color,
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            <Text style={{ fontSize: 15, fontWeight: 700, color: '#FFFFFF' }}>
                              {b().spec().badge || b().spec().name.slice(0, 1).toUpperCase()}
                            </Text>
                          </View>
                          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                            <View style={{ ...row, gap: 6 }}>
                              <Text style={{ fontSize: 14, fontWeight: 600, color: colors().ink, numberOfLines: 1 }}>
                                {b().spec().name}
                              </Text>
                              <If when={b().approval()}>
                                <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: colors().amber }} />
                              </If>
                              <If when={b().running() && !b().approval()}>
                                <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: colors().jade }} />
                              </If>
                            </View>
                            <Text style={{ ...label, numberOfLines: 1 }}>
                              {b().snippet() || b().spec().model || b().spec().agent}
                            </Text>
                          </View>
                          <Icon name="chevronRight" size={14} color={colors().muted} />
                        </View>
                      )}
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
