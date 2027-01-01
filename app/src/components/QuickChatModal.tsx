import { Clipboard, Image, Overlay, Scroll, signal, Text, View } from 'nsh';
import { Input, TextView } from 'nsh/base';
import { isAvailable as desktopAvailable, Window } from 'nsh/desktop';
import { colors } from '../theme';
import { t } from '../i18n';
import { uuid, type Block, type DesktopAppInfo, type Message } from '../types';
import type { Workspace } from '../workspace';
import { Icon } from './icons';
import { Action, row, wrap } from './kit';

type CapturedWindow = {
  title: string;
  appName: string;
  block: Block;
};

export function QuickChatSurface(props: { w: Workspace }) {
  const { w } = props;
  const prompt = signal('');
  const sending = signal(false);
  const reply = signal('');
  const lastPrompt = signal('');
  const statusNote = signal('');
  const captured = signal<CapturedWindow | null>(null);

  const close = () => {
    w.quickChatOpen.set(false);
    w.quakeQuickAskOpen.set(false);
  };

  const captureFrontWindow = () => {
    statusNote.set('');
    void (async () => {
      try {
        let pid = 0;
        let windowId = 0;
        let fallbackTitle = 'Active Window';
        try {
          const appsRes = await w.requestLocal({ op: 'computer.list_apps' });
          if (appsRes.op === 'computer.output' && appsRes.output.apps?.length) {
            const apps: DesktopAppInfo[] = appsRes.output.apps;
            const targetApp = apps.find((a) => a.frontmost) ?? apps[0];
            const targetWin = targetApp?.windows.find((win) => win.onscreen) ?? targetApp?.windows[0];
            if (targetApp && targetWin) {
              pid = targetApp.pid;
              windowId = targetWin.window_id;
              fallbackTitle = `${targetApp.name} · ${targetWin.title}`;
            }
          }
        } catch {
          /* direct quick capture fallback */
        }
        const capRes = await w.requestLocal({
          op: 'computer.capture_window_quick',
          pid,
          window_id: windowId,
        });
        if (capRes.op === 'computer.window_captured' && capRes.png_base64) {
          captured.set({
            title: capRes.title || fallbackTitle,
            appName: capRes.app_name || 'Window',
            block: {
              type: 'image',
              mime_type: 'image/png',
              data_base64: capRes.png_base64,
            },
          });
        }
      } catch (e) {
        statusNote.set(e instanceof Error ? e.message : String(e));
      }
    })();
  };

  const pasteClipboard = () => {
    statusNote.set('');
    void Clipboard.readText()
      .then((clip) => {
        if (!clip.trim()) {
          statusNote.set(t('quickChat.clipboardEmpty'));
          return;
        }
        const cur = prompt();
        prompt.set(cur ? `${cur}\n${clip}` : clip);
      })
      .catch(() => {
        statusNote.set(t('quickChat.clipboardEmpty'));
      });
  };

  const submit = () => {
    const text = prompt().trim();
    if (!text || sending()) return;
    sending.set(true);
    statusNote.set('');
    lastPrompt.set(text);
    const cap = captured();
    const enriched = cap ? `[Window: ${cap.appName} - ${cap.title}]\n${text}` : text;
    void (async () => {
      try {
        const res = await w.assist('room_turn', enriched);
        if (res.op === 'ai.assist_result') {
          reply.set(res.text);
        }
      } catch (e) {
        statusNote.set(e instanceof Error ? e.message : String(e));
      } finally {
        sending.set(false);
      }
    })();
  };

  const expandToMain = () => {
    const bot = w.selected() ?? w.bots()[0] ?? null;
    if (bot) {
      w.selected.set(bot);
      const cap = captured();
      const draft = prompt().trim();
      const asked = lastPrompt().trim();
      const ans = reply().trim();
      if (asked && ans) {
        const userBlocks: Block[] = [{ type: 'text', text: asked }];
        if (cap) userBlocks.push(cap.block);
        const now = Date.now();
        const userMsg: Message = {
          id: uuid(),
          role: 'user',
          blocks: userBlocks,
          created_at_ms: now,
          model_tag: null,
        };
        const assistantMsg: Message = {
          id: uuid(),
          role: 'assistant',
          blocks: [{ type: 'text', text: ans }],
          created_at_ms: now + 1,
          model_tag: bot.spec().model || 'QuickChat',
        };
        bot.thread.update((th) => ({
          ...th,
          messages: [...th.messages, userMsg, assistantMsg],
        }));
        void w.persist(bot);
        if (draft && draft !== asked) bot.prompt.set(draft);
      } else {
        if (cap) {
          bot.attachments.update((list) => [
            ...list,
            { name: `🪟 ${cap.appName}`, block: cap.block },
          ]);
        }
        if (draft) {
          const prev = bot.prompt();
          bot.prompt.set(prev ? `${prev}\n${draft}` : draft);
        }
      }
    }
    w.activeRoom.set(null);
    w.view.set('Bot');
    w.quickChatOpen.set(false);
    w.quakeQuickAskOpen.set(false);
    w.quakeTerminalOpen.set(false);
    if (desktopAvailable) {
      try {
        const main = Window.get('main');
        main?.show();
        main?.focus();
      } catch {
        /* ignore */
      }
    }
  };

  return (
    <View
      testID="quick-chat-surface"
      style={{
        width: 580,
        maxWidth: '100%',
        backgroundColor: colors().card,
        borderWidth: 1,
        borderColor: colors().lineStrong,
        borderRadius: 14,
        borderCurve: 'continuous',
        boxShadow: colors().shadowLg,
        overflow: 'hidden',
      }}
    >
      {/* Spotlight Search / Prompt Row */}
      <View
        style={{
          ...row,
          paddingHorizontal: 14,
          paddingVertical: 11,
          gap: 10,
          borderBottomWidth: 1,
          borderColor: colors().line,
        }}
      >
        <Icon name="negiko" size={18} color={colors().jade} />
        <Input
          testID="quick-chat-input"
          autoFocus
          placeholder={t('quickChat.placeholder')}
          value={prompt()}
          onChange={(e) => prompt.set(e.value)}
          onSubmit={submit}
          style={{
            flex: 1,
            minWidth: 0,
            height: 30,
            fontSize: 14,
            color: colors().ink,
            placeholderColor: colors().muted,
            fontSmoothing: 'antialiased',
          }}
        />
        <Action
          size="xs"
          primary
          id="quick-chat-send"
          text={sending() ? t('quickChat.sending') : t('quickChat.send')}
          disabled={sending() || !prompt().trim()}
          on={submit}
        />
        <Action
          size="xs"
          compact
          icon="close"
          id="quick-chat-close"
          text={t('common.close')}
          on={close}
        />
      </View>

      {/* Quick Actions Strip */}
      <View
        style={{
          ...wrap,
          paddingHorizontal: 14,
          paddingVertical: 8,
          gap: 6,
          backgroundColor: colors().subtle,
          borderBottomWidth: 1,
          borderColor: colors().line,
        }}
      >
        <Action
          size="xs"
          variant="outline"
          id="quick-chat-capture-win"
          text={t('quickChat.captureWin')}
          on={captureFrontWindow}
        />
        <Action
          size="xs"
          variant="outline"
          id="quick-chat-paste-clipboard"
          text={t('quickChat.pasteClipboard')}
          on={pasteClipboard}
        />
        <View style={{ flex: 1 }} />
        <Action
          size="xs"
          variant="subtle"
          id="quick-chat-expand-main"
          text={t('quickChat.expandMain')}
          on={expandToMain}
        />
      </View>

      {/* Attached Window Chip */}
      <If when={captured()}>
        {(cap) => (
          <View
            testID="quick-chat-attached-win"
            style={{
              ...row,
              paddingHorizontal: 14,
              paddingVertical: 7,
              gap: 8,
              borderBottomWidth: 1,
              borderColor: colors().line,
              backgroundColor: colors().soft,
            }}
          >
            <If when={cap().block.type === 'image'}>
              <Image
                src={
                  'data:' +
                  (cap().block as { mime_type: string; data_base64: string }).mime_type +
                  ';base64,' +
                  (cap().block as { mime_type: string; data_base64: string }).data_base64
                }
                style={{ width: 28, height: 22, borderRadius: 4 }}
              />
            </If>
            <Text style={{ flex: 1, fontSize: 12, fontWeight: 500, color: colors().jade, numberOfLines: 1 }}>
              {t('quickChat.attachedWin', { title: `${cap().appName} · ${cap().title}` })}
            </Text>
            <Action
              size="xs"
              compact
              icon="close"
              id="quick-chat-clear-win"
              text={t('common.remove')}
              on={() => captured.set(null)}
            />
          </View>
        )}
      </If>

      {/* Status Notice */}
      <If when={statusNote()}>
        <View style={{ paddingHorizontal: 14, paddingVertical: 6 }}>
          <Text style={{ fontSize: 11.5, color: colors().amber }}>{statusNote()}</Text>
        </View>
      </If>

      {/* Compact Streaming Reply Preview */}
      <If when={reply() || sending()}>
        <Scroll
          style={{ maxHeight: 220 }}
          contentStyle={{ paddingHorizontal: 14, paddingVertical: 10, gap: 6 }}
        >
          <Text style={{ fontSize: 11, fontWeight: 600, color: colors().muted }}>
            {t('quickChat.replyLabel')}
          </Text>
          <View testID="quick-chat-reply">
            <If
              when={reply()}
              else={<Text style={{ fontSize: 12.5, color: colors().secondary }}>{t('quickChat.sending')}</Text>}
            >
              <TextView selectable markdown={reply()} />
            </If>
          </View>
        </Scroll>
      </If>
    </View>
  );
}

export function QuickChatOverlay(props: { w: Workspace }) {
  const close = () => props.w.quickChatOpen.set(false);
  return (
    <Overlay
      onCancel={close}
      style={{
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        backgroundColor: '#00000066',
        backdropFilter: 'blur(6px)',
        alignItems: 'center',
        justifyContent: 'flex-start',
        paddingTop: 84,
        paddingHorizontal: 16,
      }}
    >
      <View
        onPress={close}
        style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 }}
      />
      <QuickChatSurface w={props.w} />
    </Overlay>
  );
}

export function QuickChatWindow(props: { w: Workspace }) {
  const { w } = props;
  return (
    <Window
      id="quick-chat"
      kind="panel"
      level="floating"
      frame="none"
      closeOnEscape
      closeOnBlur
      defaultSize={{ width: 600, height: 400 }}
      defaultPosition="center"
      open={w.quickChatOpen()}
      onOpenChange={(e) => w.quickChatOpen.set(e.open)}
    >
      {() => (
        <View
          style={{
            flex: 1,
            padding: 10,
            backgroundColor: 'transparent',
            alignItems: 'center',
            justifyContent: 'flex-start',
          }}
        >
          <QuickChatSurface w={w} />
        </View>
      )}
    </Window>
  );
}
