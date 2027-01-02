import { effect, Scroll, signal, Text, View } from 'nsh';
import { Input } from 'nsh/base';
import { colors, isLightMode } from '../theme';
import { t } from '../i18n';
import { uuid, type BotRoom, type BotRoomMessage } from '../types';
import type { Workspace } from '../workspace';
import { Icon } from './icons';
import { Action, BoxCheck, Field, Sheet, label, row, wrap } from './kit';
import { createChatScrollController } from '../chat/chatScroll';
import { ChatJumpToBottomPill } from '../chat/ChatJumpToBottomPill';

export function CreateRoomSheet(props: { w: Workspace; close: () => void }) {
  const { w, close } = props;
  const name = signal('');
  const goal = signal('');
  const chosenIds = signal<string[]>(w.bots().slice(0, 2).map((b) => b.spec().id));
  const error = signal('');

  const toggleBot = (id: string) => {
    chosenIds.update((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  };

  const create = () => {
    if (!name().trim()) {
      error.set('Enter a room name');
      return;
    }
    if (chosenIds().length < 2 && w.bots().length >= 2) {
      error.set('Select at least 2 Bots');
      return;
    }
    const room: BotRoom = {
      id: uuid(),
      name: name().trim(),
      title: name().trim(),
      goal: goal().trim() || 'Collaborate and cross-review cleanly',
      workspace_dir: w.selected()?.spec().workspace_dir ?? '',
      bot_ids: chosenIds().length ? chosenIds() : w.bots().map((b) => b.spec().id),
      max_rounds: 6,
      messages: [],
      updated_at_ms: Date.now(),
    };
    void w.upsertBotRoom(room).then(() => {
      w.activeRoom.set(room);
      close();
    });
  };

  return (
    <Sheet title={t('room.createTitle')} close={close} notice={error()}>
      <Field id="room-name-input" title={t('room.name')} value={name} placeholder="Architecture Review Room" />
      <Field id="room-goal-input" title={t('room.goal')} value={goal} placeholder="Design & verify v7 architecture" />
      <Text style={label}>{t('room.members')}</Text>
      <View style={{ gap: 6 }}>
        <Each of={w.bots()} key={(b) => b.spec().id}>
          {(b) => (
            <View style={{ ...row, gap: 8 }}>
              <BoxCheck
                checked={chosenIds().includes(b().spec().id)}
                accessibilityLabel={b().spec().name}
                onChange={() => toggleBot(b().spec().id)}
              />
              <Text style={{ fontSize: 13, fontWeight: 500, color: colors().ink }}>
                {`${b().spec().name} · ${b().spec().model || b().spec().agent || 'Bot'}`}
              </Text>
            </View>
          )}
        </Each>
      </View>
      <Action primary id="confirm-create-room" text={t('room.createBtn')} on={create} />
    </Sheet>
  );
}

export function BotRoomView(props: { w: Workspace; room: BotRoom; onLeave: () => void }) {
  const { w, onLeave } = props;
  const input = signal('');
  const running = signal(false);
  const scrollCtrl = createChatScrollController();

  const liveRoom = () =>
    w.botRooms().find((r) => r.id === props.room.id) ?? props.room;

  const members = () =>
    liveRoom()
      .bot_ids.map((id) => w.bots().find((b) => b.spec().id === id))
      .filter((b): b is NonNullable<typeof b> => !!b);

  effect(() => {
    scrollCtrl.markSession(liveRoom().id);
  });

  effect(() => {
    const msgs = liveRoom().messages;
    const last = msgs.at(-1);
    scrollCtrl.onStreamProgress(running(), `${msgs.length}:${last?.text.length ?? 0}`);
  });

  const sendRoomMessage = () => {
    const text = input().trim();
    if (!text || running()) return;
    input.set('');
    running.set(true);
    scrollCtrl.scrollToBottom(true);
    const room = liveRoom();
    const userMsg: BotRoomMessage = {
      id: uuid(),
      sender_kind: 'user',
      author_kind: 'user',
      sender_id: 'user',
      author_id: 'user',
      sender_name: 'You',
      author_name: 'You',
      text,
      timestamp_ms: Date.now(),
      created_at_ms: Date.now(),
    };
    const updated: BotRoom = {
      ...room,
      messages: [...room.messages, userMsg],
      updated_at_ms: Date.now(),
    };

    void (async () => {
      await w.upsertBotRoom(updated);
      const allMembers = members();
      // Target @mentioned Bots or run all participating Bots round-robin sequentially
      const mentioned = allMembers.filter((b) =>
        text.toLowerCase().includes('@' + b.spec().name.toLowerCase()),
      );
      const targets = mentioned.length ? mentioned : allMembers;
      let acc = updated;
      for (const bot of targets) {
        if (w.activeRoom()?.id !== room.id || acc.paused || acc.max_rounds < 1) break;
        if (acc.budget_tokens != null && (acc.used_tokens ?? 0) >= acc.budget_tokens) break;
        let replyText = '';
        try {
          const spec = bot.spec();
          const payload = JSON.stringify({
            goal: acc.goal,
            bot_name: spec.name,
            prompt: text,
            history: acc.messages
              .filter((m) => m.id !== userMsg.id)
              .slice(-6)
              .map((m) => ({ author: m.author_name, text: m.text })),
          });
          const r = await w.assist('room_turn', payload, {
            provider_id: spec.provider_id,
            model: spec.model,
          });
          if (r.op !== 'ai.assist_result' || !r.text) throw Error('No room response');
          if (w.activeRoom()?.id !== room.id) break;
          replyText = r.text;
          const used = (r.usage?.input_tokens ?? 0) + (r.usage?.output_tokens ?? 0);
          acc = { ...acc, used_tokens: (acc.used_tokens ?? 0) + used };
        } catch (e) {
          w.fail(e);
          continue;
        }
        const botMsg: BotRoomMessage = {
          id: uuid(),
          sender_kind: 'bot',
          author_kind: 'bot',
          sender_id: bot.spec().id,
          author_id: bot.spec().id,
          sender_name: bot.spec().name,
          author_name: bot.spec().name,
          sender_color: bot.spec().color,
          text: replyText,
          timestamp_ms: Date.now(),
          created_at_ms: Date.now(),
        };
        acc = {
          ...acc,
          messages: [...acc.messages, botMsg],
          updated_at_ms: Date.now(),
        };
        await w.upsertBotRoom(acc);
      }
      running.set(false);
    })();
  };

  return (
    <View testID="bot-room-view" style={{ flex: 1, minWidth: 0, backgroundColor: colors().canvas }}>
      {/* Quiet minimal room context strip */}
      <View
        style={{
          paddingHorizontal: 20,
          paddingVertical: 8,
          borderBottomWidth: 1,
          borderColor: colors().line,
          gap: 6,
        }}
      >
        <View style={{ ...row, gap: 8 }}>
          <Icon name="target" size={13} color={colors().muted} />
          <Text
            style={{
              flex: 1,
              fontSize: 12,
              color: colors().secondary,
              numberOfLines: 1,
              fontSmoothing: 'antialiased',
            }}
          >
            {liveRoom().goal}
          </Text>
          <View style={{ ...wrap, gap: 4 }}>
            <Each of={members()} key={(b) => b.spec().id}>
              {(b) => (
                <Text
                  style={{
                    fontSize: 11,
                    fontWeight: 500,
                    color: colors().secondary,
                    backgroundColor: colors().subtle,
                    paddingHorizontal: 7,
                    paddingVertical: 2,
                    borderRadius: 6,
                  }}
                >
                  {'@' + b().spec().name}
                </Text>
              )}
            </Each>
          </View>
          <Action size="xs" variant="ghost" id="leave-bot-room" text={t('room.leave')} on={onLeave} />
          <Action
            size="xs"
            danger
            icon="trash"
            compact
            id="delete-bot-room"
            text={t('common.delete')}
            on={() => {
              void w.deleteBotRoom(liveRoom().id);
              onLeave();
            }}
          />
        </View>
      </View>

      {/* Shared Room Stream with smart scroll & fading edge */}
      <View style={{ flex: 1, minWidth: 0, minHeight: 0, position: 'relative' }}>
        <Scroll
          ref={scrollCtrl.bindRef}
          onScroll={scrollCtrl.onScroll}
          scrollEventThrottle={32}
          fadingEdgeLength={{ start: 16, end: 8 }}
          style={{ flex: 1, minWidth: 0 }}
          contentStyle={{ width: '100%', minWidth: 0, paddingHorizontal: 24, paddingVertical: 18 }}
        >
          <View
            onLayout={(e) => scrollCtrl.onContentLayout(e.bounds.size.height)}
            style={{ width: '100%', maxWidth: 780, minWidth: 0, alignSelf: 'center', gap: 16 }}
          >
            <Each of={liveRoom().messages} key={(m) => m.id}>
              {(msg) => {
                const isUser = () => (msg().author_kind ?? msg().sender_kind) === 'user';
                return (
                  <If
                    when={isUser()}
                    else={
                      <View selectable style={{ gap: 4, minWidth: 0 }}>
                        <View style={{ ...row, gap: 6 }}>
                          <View
                            style={{
                              width: 5,
                              height: 5,
                              borderRadius: 2.5,
                              backgroundColor: msg().sender_color || colors().muted,
                            }}
                          />
                          <Text
                            style={{
                              fontSize: 12,
                              fontWeight: 600,
                              color: colors().secondary,
                              fontSmoothing: 'antialiased',
                            }}
                          >
                            {msg().author_name ?? msg().sender_name ?? 'Bot'}
                          </Text>
                        </View>
                        <Text
                          style={{
                            fontSize: 13.5,
                            color: isLightMode() ? colors().ink : '#E3E5ED',
                            lineHeight: 21.5,
                            fontSmoothing: 'antialiased',
                          }}
                        >
                          {msg().text}
                        </Text>
                      </View>
                    }
                  >
                    <View
                      selectable
                      style={{
                        alignSelf: 'flex-end',
                        maxWidth: '78%',
                        backgroundColor: colors().userBubble,
                        borderRadius: 12,
                        borderCurve: 'continuous',
                        paddingHorizontal: 13,
                        paddingVertical: 8,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 13.5,
                          color: colors().ink,
                          lineHeight: 20.5,
                          fontSmoothing: 'antialiased',
                        }}
                      >
                        {msg().text}
                      </Text>
                    </View>
                  </If>
                );
              }}
            </Each>
          </View>
        </Scroll>
        <ChatJumpToBottomPill
          visible={scrollCtrl.showJumpPill()}
          streaming={running()}
          onPress={() => scrollCtrl.scrollToBottom(true)}
        />
      </View>

      {/* Flat compact Room Composer */}
      <View style={{ paddingHorizontal: 16, paddingBottom: 14, paddingTop: 4 }}>
        <View
          focusWithinStyle={{ borderColor: colors().focusRing }}
          style={{
            ...row,
            maxWidth: 780,
            width: '100%',
            alignSelf: 'center',
            gap: 8,
            paddingHorizontal: 12,
            paddingVertical: 6,
            borderRadius: 12,
            borderCurve: 'continuous',
            backgroundColor: colors().card,
            borderWidth: 1,
            borderColor: colors().lineStrong,
          }}
        >
          <Input
            testID="bot-room-input"
            placeholder={t('room.placeholder')}
            value={input()}
            onChange={(e) => input.set(e.value)}
            onSubmit={sendRoomMessage}
            style={{
              flex: 1,
              height: 32,
              fontSize: 13.5,
              color: colors().ink,
              placeholderColor: colors().muted,
            }}
          />
          <Action
            primary
            size="xs"
            id="bot-room-send"
            text={running() ? t('bot.working') : t('composer.send')}
            disabled={running() || !input().trim()}
            on={sendRoomMessage}
          />
        </View>
      </View>
    </View>
  );
}
