import { Scroll, signal, Text, View } from 'nsh';
import { Input } from 'nsh/base';
import { colors } from '../theme';
import { t } from '../i18n';
import type { Pane, Studio } from '../studio';
import type { CommandBlock } from '../types';
import { Icon } from './icons';
import { Action, radii, row, typeScale, wrap } from './kit';

function extractSuggestedCommand(replyText: string, block: CommandBlock): string {
  const fenceMatch = replyText.match(/```(?:sh|bash|zsh|shell)?\s*\n([^\n`]+)/i);
  if (fenceMatch && fenceMatch[1].trim()) {
    return fenceMatch[1].trim().replace(/^\$\s*/, '');
  }
  const inlineMatch = replyText.match(/`([^`\n]{3,120})`/);
  if (inlineMatch && inlineMatch[1].trim()) {
    return inlineMatch[1].trim().replace(/^\$\s*/, '');
  }
  const cmdLine = replyText
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.startsWith('$ ') || /^(cargo|git|npm|bun|pnpm|pytest|python|rg|ls|make)\b/.test(l));
  if (cmdLine) return cmdLine.replace(/^\$\s*/, '');

  // Deterministic fallback based on the failing/selected command
  const orig = block.command.trim();
  if (orig.startsWith('cargo test')) return 'cargo test -- --nocapture';
  if (orig.startsWith('cargo ')) return 'cargo check --all-targets';
  if (orig.startsWith('git ')) return 'git status -sb';
  if (orig.startsWith('npm ') || orig.startsWith('bun ')) return `${orig} --verbose`;
  return `${orig} --help`;
}

export function InlineBlockAiPopover(props: {
  studio: Studio;
  pane: Pane;
  block: CommandBlock;
  close: () => void;
}) {
  const { studio: s, pane: p, block, close } = props;
  const w = s.w;
  const output = signal('');
  const truncated = signal(false);
  const loadingOutput = signal(true);
  const question = signal('');
  const busy = signal(false);
  const note = signal('');

  queueMicrotask(() => {
    void w.terminalPool
      .queryBlockOutput(p.sessionId, block, 16384)
      .then((res) => {
        output.set(res.output);
        truncated.set(res.truncated);
      })
      .finally(() => loadingOutput.set(false));
  });

  const compactContext = () => {
    const out = output().trim().slice(0, 2400);
    const exitStr = block.exit_code != null ? ` (exit ${block.exit_code})` : '';
    return [
      `Terminal block #${block.seq + 1}${exitStr}:`,
      `$ ${block.command}`,
      out ? '```\n' + out + '\n```' : '',
    ]
      .filter(Boolean)
      .join('\n');
  };

  const sendToActiveConversation = (promptText: string) => {
    const full = `${promptText}\n\n${compactContext()}`;
    const focused = s.focused();
    if (w.appMode() === 'ai' && w.view() === 'Studio' && focused && focused.kind === 'acp' && !focused.closed()) {
      void s.prompt(focused, full).catch(s.fail);
      close();
      return;
    }
    const bot = w.selected() ?? w.bots()[0] ?? null;
    if (bot) {
      w.selected.set(bot);
      bot.prompt.set(full);
      w.setAppMode('ai');
      w.setAiView('Bot');
      w.activeRoom.set(null);
      bot.send();
      close();
      return;
    }
    w.insertPromptSnippet(full);
    w.pushToast({ title: t('inlineAi.pinnedToast'), tone: 'success' });
    close();
  };

  const handleExplain = () => {
    sendToActiveConversation(t('inlineAi.explainPrompt'));
  };

  const handleNextCommand = () => {
    if (busy()) return;
    busy.set(true);
    note.set('');
    const promptInput = [
      question().trim() || 'Suggest the single best next shell command to fix or inspect this.',
      compactContext(),
    ].join('\n\n');
    void (async () => {
      let suggested = '';
      try {
        const res = await w.assist('room_turn', promptInput);
        if (res.op === 'ai.assist_result' && res.text.trim()) {
          suggested = extractSuggestedCommand(res.text, block);
        }
      } catch {
        /* deterministic fallback below */
      }
      if (!suggested) {
        suggested = extractSuggestedCommand('', block);
      }
      w.terminalPool.setGhostCommand(p.sessionId, suggested);
      busy.set(false);
      close();
    })();
  };

  const handlePinToChat = () => {
    const snippet = compactContext();
    w.insertPromptSnippet(snippet);
    w.pushToast({
      title: t('inlineAi.pinnedToast'),
      detail: `#${block.seq + 1} ${block.command}`,
      tone: 'success',
    });
    close();
  };

  const handleSubmitQuestion = () => {
    const q = question().trim();
    if (!q) {
      handleExplain();
      return;
    }
    sendToActiveConversation(q);
  };

  return (
    <View
      testID="terminal-inline-ai-popover"
      style={{
        position: 'absolute',
        left: 12,
        right: 12,
        bottom: 12,
        zIndex: 30,
        maxWidth: 640,
        backgroundColor: colors().card,
        borderWidth: 1,
        borderColor: colors().lineStrong,
        borderRadius: radii.panel,
        borderCurve: 'continuous',
        boxShadow: colors().shadowLg,
        padding: 12,
        gap: 8,
      }}
    >
      {/* Header */}
      <View style={{ ...row, gap: 6 }}>
        <Icon name="wand" size={14} color={colors().agentGlow} />
        <Text
          style={{
            fontFamily: 'monospace',
            fontSize: typeScale.sm,
            fontWeight: 600,
            color: colors().ink,
            flex: 1,
            numberOfLines: 1,
          }}
        >
          {`#${block.seq + 1} ${block.command}`}
        </Text>
        <If when={block.exit_code != null}>
          <View
            style={{
              paddingHorizontal: 6,
              paddingVertical: 1,
              borderRadius: 4,
              backgroundColor: block.exit_code === 0 ? colors().soft : colors().dangerSoft,
            }}
          >
            <Text
              style={{
                fontFamily: 'monospace',
                fontSize: 10.5,
                fontWeight: 600,
                color: block.exit_code === 0 ? colors().jade : colors().danger,
              }}
            >
              {`exit ${block.exit_code}`}
            </Text>
          </View>
        </If>
        <Action
          size="xs"
          compact
          icon="close"
          id="inline-ai-close"
          text={t('common.close')}
          on={close}
        />
      </View>

      {/* Output Preview */}
      <If when={loadingOutput() || output().trim()}>
        <Scroll
          style={{
            maxHeight: 84,
            borderRadius: radii.control,
            backgroundColor: colors().canvas,
            borderWidth: 1,
            borderColor: colors().line,
          }}
          contentStyle={{ padding: 8 }}
        >
          <Text
            style={{
              fontFamily: 'monospace',
              fontSize: typeScale.xs,
              color: colors().secondary,
              lineHeight: 16,
            }}
          >
            {loadingOutput()
              ? t('common.loading')
              : output().trim() + (truncated() ? '\n…' : '')}
          </Text>
        </Scroll>
      </If>

      {/* Prompt Input */}
      <View style={{ ...row, gap: 6 }}>
        <Input
          testID="inline-ai-input"
          autoFocus
          value={question()}
          placeholder={t('inlineAi.placeholder')}
          onChange={(e) => question.set(e.value)}
          onSubmit={handleSubmitQuestion}
          onKeyDown={(e) => {
            if (e.key === 'Escape') close();
          }}
          style={{
            flex: 1,
            height: 32,
            paddingHorizontal: 9,
            borderRadius: radii.control,
            borderCurve: 'continuous',
            borderWidth: 1,
            borderColor: colors().lineStrong,
            backgroundColor: colors().subtle,
            color: colors().ink,
            placeholderColor: colors().muted,
            fontSize: typeScale.sm,
          }}
        />
        <Action
          size="xs"
          primary
          id="inline-ai-send"
          disabled={busy()}
          text={t('common.send')}
          on={handleSubmitQuestion}
        />
      </View>

      {/* Quick Actions */}
      <View style={{ ...wrap, gap: 6 }}>
        <Action
          size="xs"
          variant="subtle"
          icon="sparkles"
          id="inline-ai-explain"
          disabled={busy()}
          text={t('inlineAi.explain')}
          on={handleExplain}
        />
        <Action
          size="xs"
          variant="subtle"
          icon="terminal"
          id="inline-ai-next-cmd"
          disabled={busy()}
          text={busy() ? t('common.loading') : t('inlineAi.nextCmd')}
          on={handleNextCommand}
        />
        <Action
          size="xs"
          variant="outline"
          icon="pin"
          id="inline-ai-pin"
          disabled={busy()}
          text={t('inlineAi.pinToChat')}
          on={handlePinToChat}
        />
      </View>

      <If when={note()}>
        <Text style={{ fontSize: typeScale.xs, color: colors().amber }}>{note()}</Text>
      </If>
    </View>
  );
}
