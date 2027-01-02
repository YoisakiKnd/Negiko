import { AudioPlayer, cleanup, computed, signal, Scroll, Text, View, effect, Clipboard, Image } from 'nsh';
import { source } from './Composer';
import { colors, isLightMode } from '../theme';
import { appLocale, t } from '../i18n';
import type { Tool, Workspace } from '../workspace';
import { DiffView, Popover, TextView } from 'nsh/base';
import type { Message } from '../types';
import type { Detail, Draft } from '../workspace';
import { Icon, type Glyph } from './icons';
import { Action, card, row, wrap, label } from './kit';
import { extractArtifactsFromText } from './ArtifactsPane';
import { FluidReveal, StatusDot } from '../design/Primitives';
import { monoFont } from '../design/tokens';
import { CARET_PULSE, EASE_FLUID, MOTION_FAST, PULSE_ANIMATION, SPRING_TACTILE } from '../design/motion';

const COMMAND_TOOL_KINDS = new Set([
  'execute',
  'bash',
  'sh',
  'zsh',
  'terminal',
  'run_command',
  'shell',
  'cmd',
  'exec',
  'local.exec',
]);

export function isTerminalCommandTool(tool: Tool): boolean {
  const kind = (tool.kind || '').trim().toLowerCase();
  if (
    kind === 'activate_tool_group' ||
    kind.startsWith('browser_') ||
    kind.startsWith('computer_')
  ) {
    return false;
  }
  if (kind && COMMAND_TOOL_KINDS.has(kind)) return true;
  const name = tool.name.trim();
  const lower = name.toLowerCase();
  if (
    lower === 'activate_tool_group' ||
    lower.startsWith('browser_') ||
    lower.startsWith('computer_')
  ) {
    return false;
  }
  if (COMMAND_TOOL_KINDS.has(lower)) return true;
  return (
    name.startsWith('`') ||
    name.startsWith('$ ') ||
    lower.startsWith('run ') ||
    lower.startsWith('execute ') ||
    lower.startsWith('command ')
  );
}

export function extractCommandText(tool: Tool): string {
  if (tool.args) {
    try {
      const parsed = JSON.parse(tool.args) as Record<string, unknown>;
      const cmd = parsed.CommandLine ?? parsed.command ?? parsed.cmd ?? parsed.script;
      if (typeof cmd === 'string' && cmd.trim()) return cmd.trim();
    } catch {
      /* Ignore partial or non-JSON args */
    }
  }
  return tool.name.replace(/^`|`$/g, '').trim();
}

function formatInlineCommand(tool: Tool): { inline: string; isMultiline: boolean } {
  const raw = extractCommandText(tool);
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length <= 1) {
    const single = lines[0] ?? raw;
    return {
      inline: single.startsWith('$') ? single : '$ ' + single,
      isMultiline: false,
    };
  }
  const head = lines.slice(0, 3).join(' ; ');
  const suffix = lines.length > 3 ? ` … (+${lines.length - 3})` : '';
  return {
    inline: (head.startsWith('$') ? head : '$ ' + head) + suffix,
    isMultiline: true,
  };
}

function tToolStatus(status: string): string {
  const s = status.trim().toLowerCase();
  if (s === 'running' || s === 'pending' || s === 'calling' || s === 'in_progress') {
    return t('msg.toolRunning');
  }
  if (s === 'failed' || s === 'error' || s === 'denied') {
    return t('msg.toolFailed');
  }
  if (s === 'completed' || s === 'done' || s === 'ok' || s === 'called') {
    return t('msg.toolDone');
  }
  return status;
}

function isStatusRunning(status: string): boolean {
  const s = status.trim().toLowerCase();
  return s === 'running' || s === 'pending' || s === 'calling' || s === 'in_progress';
}

function isStatusFailed(status: string): boolean {
  const s = status.trim().toLowerCase();
  return s === 'failed' || s === 'error' || s === 'denied';
}

function traceIconFor(tool: Tool): Glyph {
  const k = (tool.kind || tool.name).toLowerCase();
  if (k === 'activate_tool_group') return 'sparkles';
  if (k.startsWith('browser_')) return 'globe';
  if (k.startsWith('computer_')) return 'cpu';
  if (k.includes('search') || k.includes('grep') || k.includes('find')) return 'search';
  if (k.includes('fetch') || k.includes('web') || k.includes('url')) return 'globe';
  if (k.includes('write') || k.includes('edit') || k.includes('patch')) return 'edit';
  if (k.includes('list') || k.includes('dir') || k.includes('tree')) return 'folder';
  if (k.includes('read') || k.includes('file') || tool.path) return 'fileText';
  return 'sparkles';
}

function parseArgsObj(tool: Tool): Record<string, unknown> | null {
  if (!tool.args) return null;
  try {
    const parsed = JSON.parse(tool.args);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    /* Ignore partial or non-JSON args */
  }
  return null;
}

function parseArgField(tool: Tool, keys: string[]): string {
  const parsed = parseArgsObj(tool);
  if (!parsed) return '';
  for (const k of keys) {
    if (typeof parsed[k] === 'string' && parsed[k]!.toString().trim()) {
      return String(parsed[k]).trim();
    }
  }
  return '';
}

function extractStepTarget(parsed: Record<string, unknown> | null): string {
  if (!parsed) return '';
  const step = parsed.step as Record<string, unknown> | undefined;
  if (step && typeof step === 'object') {
    const target = step.target_ref ?? step.url ?? step.key_chord ?? step.key ?? step.action;
    if (typeof target === 'string' && target.trim()) return target.trim();
  }
  const direct = parsed.target_ref ?? parsed.url ?? parsed.bundle_id ?? parsed.group;
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  return '';
}

function formatTraceLabel(tool: Tool): string {
  const kind = (tool.kind || tool.name).trim().toLowerCase();
  const parsed = parseArgsObj(tool);
  if (kind === 'activate_tool_group') {
    const group = parseArgField(tool, ['group']) || 'tools';
    return t('msg.toolActivateGroup', { group });
  }
  if (kind === 'browser_open') {
    const target = parseArgField(tool, ['url']) || 'URL';
    return t('msg.toolBrowserOpen', { target });
  }
  if (kind === 'browser_snapshot') return t('msg.toolBrowserSnapshot');
  if (kind === 'browser_act') {
    const target = extractStepTarget(parsed) || 'page';
    return t('msg.toolBrowserAct', { target });
  }
  if (kind === 'browser_batch') {
    const count = Array.isArray(parsed?.steps) ? parsed.steps.length : 1;
    return t('msg.toolBrowserBatch', { count });
  }
  if (kind === 'browser_screenshot') return t('msg.toolBrowserScreenshot');
  if (kind === 'browser_close') return t('msg.toolBrowserClose');
  if (kind === 'computer_doctor') return t('msg.toolComputerDoctor');
  if (kind === 'computer_list_apps') return t('msg.toolComputerListApps');
  if (kind === 'computer_launch_app') {
    const target = parseArgField(tool, ['bundle_id']) || 'app';
    return t('msg.toolComputerLaunchApp', { target });
  }
  if (kind === 'computer_snapshot') return t('msg.toolComputerSnapshot');
  if (kind === 'computer_act') {
    const target = extractStepTarget(parsed) || 'window';
    return t('msg.toolComputerAct', { target });
  }
  if (kind === 'computer_batch') {
    const count = Array.isArray(parsed?.steps) ? parsed.steps.length : 1;
    return t('msg.toolComputerBatch', { count });
  }
  if (kind === 'computer_screenshot') return t('msg.toolComputerScreenshot');
  if (kind === 'computer_close') return t('msg.toolComputerClose');

  if (appLocale() === 'en') {
    return tool.name + ' · ' + tool.status;
  }
  const rawName = tool.name.trim();
  const argTarget =
    tool.path || parseArgField(tool, ['path', 'file_path', 'file', 'query', 'pattern', 'url']);

  if (kind === 'read' || kind === 'read_file' || /^file\s+/i.test(rawName)) {
    const target = argTarget || rawName.replace(/^(file|read)\s+/i, '').trim() || rawName;
    return t('msg.toolRead', { target });
  }
  if (kind === 'list' || kind === 'list_files' || kind === 'list_dir') {
    const target = argTarget || rawName.replace(/^list\s+/i, '').trim() || '.';
    return t('msg.toolList', { target });
  }
  if (kind.includes('search') || kind.includes('grep')) {
    const target = argTarget || rawName.replace(/^(search|grep)\s+/i, '').trim() || rawName;
    return t('msg.toolSearch', { target });
  }
  if (kind === 'edit' || kind === 'write' || kind === 'write_file') {
    const target = argTarget || rawName.replace(/^(edit|write)\s+/i, '').trim() || rawName;
    return t('msg.toolEdit', { target });
  }
  if (kind.includes('fetch') || kind.includes('web')) {
    const target = argTarget || rawName;
    return t('msg.toolFetch', { target });
  }
  return argTarget ? `${rawName} · ${argTarget}` : rawName;
}

export function Patch(p: { patch: string; path?: string }) {
  return (
    <DiffView
      testID="workspace-diff"
      patch={p.patch}
      lineNumbers
      layout="unified"
      language={p.path?.split('.').at(-1)}
      highlighting
      softWrap
      style={{ height: Math.min(320, 82 + p.patch.split('\n').length * 20), borderRadius: 8 }}
    />
  );
}

type WorkspaceCtx = { nodeId: string; cwd: string; sshHostId?: string | null };

function CommandToolCard(p: { tool: Tool; w?: Workspace; workspaceCtx?: WorkspaceCtx }) {
  const open = signal(false);
  const cmdText = () => extractCommandText(p.tool);
  const cmdInfo = () => formatInlineCommand(p.tool);
  const statusColor = () =>
    isStatusFailed(p.tool.status)
      ? colors().danger
      : isStatusRunning(p.tool.status)
        ? colors().amber
        : colors().muted;

  const resolvedCtx = (): WorkspaceCtx | null => {
    if (p.workspaceCtx) return p.workspaceCtx;
    if (!p.w) return null;
    if (p.w.view() === 'Studio' && p.w.studio.focused()) {
      const fp = p.w.studio.focused()!;
      return { nodeId: fp.node, cwd: fp.cwd, sshHostId: fp.sshHostId };
    }
    const bot = p.w.selected();
    if (bot) {
      return {
        nodeId: bot.spec().node_id,
        cwd: bot.spec().workspace_dir,
        sshHostId: bot.spec().ssh_host_id,
      };
    }
    return null;
  };

  const linkedBlock = () => {
    const ctx = resolvedCtx();
    if (!p.w || !ctx) return null;
    return p.w.terminalPool.mirrorBlockForTool(ctx.nodeId, ctx.cwd, p.tool.callId, cmdText());
  };

  return (
    <View
      testID="tool-command-card"
      style={{
        backgroundColor: 'transparent',
        borderWidth: 0,
        gap: 3,
      }}
    >
      <View
        role="button"
        testID="tool-command-header"
        accessibilityLabel={cmdText()}
        onPress={() => open.set(!open())}
        hoverStyle={{ backgroundColor: colors().hover }}
        style={{
          ...row,
          alignSelf: 'flex-start',
          maxWidth: '100%',
          minHeight: 23,
          paddingHorizontal: 4,
          paddingVertical: 2,
          borderRadius: 6,
          gap: 6,
          cursor: 'pointer',
        }}
      >
        <View style={isStatusRunning(p.tool.status) ? PULSE_ANIMATION : undefined}>
          <Icon name="terminal" size={12} color={colors().muted} />
        </View>
        <Text
          style={{
            fontFamily: 'monospace',
            fontSize: 12,
            color: colors().secondary,
            flexShrink: 1,
            numberOfLines: 1,
            fontSmoothing: 'antialiased',
          }}
        >
          {cmdInfo().inline}
        </Text>
        <Text
          style={{
            fontSize: 11,
            color: statusColor(),
            fontWeight: 400,
            flexShrink: 0,
          }}
        >
          {tToolStatus(p.tool.status)}
        </Text>
        <If when={p.w && resolvedCtx() && linkedBlock()}>
          {(blk) => (
            <View
              role="button"
              testID="chat-jump-block-btn"
              accessibilityLabel={t('blocks.jumpCitation', { seq: blk().seq + 1 })}
              onPress={() => {
                const ctx = resolvedCtx();
                if (p.w && ctx) {
                  p.w.openTerminalDrawer(ctx.nodeId, ctx.cwd, ctx.sshHostId, blk().block_id);
                }
              }}
              hoverStyle={{ backgroundColor: colors().hover }}
              style={{
                paddingHorizontal: 3,
                paddingVertical: 1,
                borderRadius: 4,
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              <Text
                style={{
                  fontFamily: 'monospace',
                  fontSize: 11,
                  color: colors().muted,
                }}
              >
                {'#' + (blk().seq + 1) + ' ↗'}
              </Text>
            </View>
          )}
        </If>
        <View
          style={{
            transform: [{ rotate: open() ? '90deg' : '0deg' }],
            transitionProperty: 'transform',
            transitionTimingFunction: SPRING_TACTILE,
          }}
        >
          <Icon name="chevronRight" size={11} color={colors().muted} />
        </View>
      </View>
      <If when={open()}>
        <FluidReveal offsetY={-4}>
          <Scroll
            style={{
              maxHeight: 220,
              backgroundColor: colors().codeBg,
              borderWidth: 1,
              borderColor: colors().line,
              borderRadius: 8,
              borderCurve: 'continuous',
              marginLeft: 18,
              marginTop: 2,
            }}
            contentStyle={{ padding: 10, gap: 8 }}
          >
          <If when={cmdInfo().isMultiline && !!p.tool.preview}>
            <View
              selectable
              style={{
                borderBottomWidth: 1,
                borderColor: colors().line,
                paddingBottom: 8,
              }}
            >
              <Text
                style={{
                  fontFamily: monoFont(),
                  fontSize: 11.5,
                  lineHeight: 17,
                  color: colors().muted,
                }}
              >
                {cmdText()}
              </Text>
            </View>
          </If>
          <View selectable>
            <Text
              testID="tool-command-output"
              style={{
                fontFamily: monoFont(),
                fontSize: 11.5,
                lineHeight: 17,
                color: colors().secondary,
              }}
            >
              {p.tool.preview || cmdText()}
            </Text>
          </View>
        </Scroll>
        </FluidReveal>
      </If>
      <If when={p.tool.diff}>{(diff) => <Patch patch={diff()} path={p.tool.path} />}</If>
    </View>
  );
}

function QuietToolTrace(p: { tool: Tool }) {
  const running = () => isStatusRunning(p.tool.status);
  const failed = () => isStatusFailed(p.tool.status);
  return (
    <View style={{ gap: 6, minWidth: 0 }}>
      <View
        testID="tool-trace-row"
        style={{
          ...row,
          minHeight: 22,
          paddingVertical: 1,
          paddingHorizontal: 2,
          gap: 6,
          minWidth: 0,
        }}
      >
        <Icon
          name={traceIconFor(p.tool)}
          size={12.5}
          color={failed() ? colors().danger : running() ? colors().amber : colors().muted}
        />
        <Text
          style={{
            fontSize: 12.5,
            color: failed() ? colors().danger : colors().secondary,
            numberOfLines: 1,
            flexShrink: 1,
            fontSmoothing: 'antialiased',
          }}
        >
          {formatTraceLabel(p.tool)}
        </Text>
        <If when={appLocale() !== 'en' && (running() || failed())}>
          <Text
            style={{
              fontSize: 11,
              color: failed() ? colors().danger : colors().amber,
            }}
          >
            {tToolStatus(p.tool.status)}
          </Text>
        </If>
      </View>
      <If when={p.tool.diff}>{(diff) => <Patch patch={diff()} path={p.tool.path} />}</If>
    </View>
  );
}

function isCollapsibleQuietTool(tool: Tool): boolean {
  if (isTerminalCommandTool(tool)) return false;
  if (isStatusFailed(tool.status) || isStatusRunning(tool.status)) return false;
  if (tool.diff) return false;
  const k = (tool.kind || tool.name).trim().toLowerCase();
  if (k === 'activate_tool_group' || k.startsWith('browser_') || k.startsWith('computer_')) {
    return false;
  }
  return (
    k === 'read' ||
    k === 'read_file' ||
    k === 'list' ||
    k === 'list_files' ||
    k === 'list_dir' ||
    k.includes('search') ||
    k.includes('grep') ||
    k.includes('find') ||
    k.includes('glob') ||
    /^file\s+/i.test(tool.name.trim())
  );
}

type ToolDisplayItem =
  | { kind: 'single'; tool: Tool }
  | { kind: 'group'; tools: Tool[] };

function groupToolTraces(list: Tool[]): ToolDisplayItem[] {
  const out: ToolDisplayItem[] = [];
  let buf: Tool[] = [];
  const flush = () => {
    if (buf.length === 1) out.push({ kind: 'single', tool: buf[0] });
    else if (buf.length >= 2) out.push({ kind: 'group', tools: buf });
    buf = [];
  };
  for (const tItem of list) {
    if (isCollapsibleQuietTool(tItem)) {
      buf.push(tItem);
    } else {
      flush();
      out.push({ kind: 'single', tool: tItem });
    }
  }
  flush();
  return out;
}

function QuietToolGroup(p: { tools: Tool[] }) {
  const open = signal(false);
  const summary = () => {
    const n = p.tools.length;
    const first = formatTraceLabel(p.tools[0]);
    return t('chat.reviewedSteps', { count: n, first });
  };
  return (
    <View style={{ gap: 3, minWidth: 0 }}>
      <View
        role="button"
        testID="tool-trace-group"
        accessibilityLabel={summary()}
        onPress={() => open.set(!open())}
        hoverStyle={{ backgroundColor: colors().hover }}
        style={{
          ...row,
          minHeight: 24,
          paddingHorizontal: 5,
          paddingVertical: 2,
          borderRadius: 6,
          gap: 6,
          cursor: 'pointer',
        }}
      >
        <View
          style={{
            transform: [{ rotate: open() ? '90deg' : '0deg' }],
            transitionProperty: 'transform',
            transitionTimingFunction: SPRING_TACTILE,
          }}
        >
          <Icon name="chevronRight" size={11} color={colors().muted} />
        </View>
        <Text
          style={{
            fontSize: 12,
            color: colors().muted,
            numberOfLines: 1,
            flexShrink: 1,
            fontSmoothing: 'antialiased',
          }}
        >
          {summary()}
        </Text>
      </View>
      <If when={open()}>
        <FluidReveal
          offsetY={-4}
          style={{
            paddingLeft: 14,
            borderLeftWidth: 1,
            borderColor: colors().line,
            gap: 2,
          }}
        >
          <Each of={p.tools} key="index">
            {(item) => <QuietToolTrace tool={item()} />}
          </Each>
        </FluidReveal>
      </If>
    </View>
  );
}

function ToolRow(p: { tool: Tool; w?: Workspace; workspaceCtx?: WorkspaceCtx }) {
  return (
    <If
      when={isTerminalCommandTool(p.tool)}
      else={<QuietToolTrace tool={p.tool} />}
    >
      <CommandToolCard tool={p.tool} w={p.w} workspaceCtx={p.workspaceCtx} />
    </If>
  );
}

// TextView maintains incremental Markdown blocks and supplies a native copy
// action for each fence. Thinking and opaque signatures never enter Markdown.
export function StreamMessage(p: {
  w?: Workspace;
  workspaceCtx?: WorkspaceCtx;
  msgIndex?: number;
  message?: Message;
  draft?: Draft;
  completed?: boolean;
  detail?: Detail;
  branch?: { current: number; total: number; prev: () => void; next: () => void };
  dispatch?: () => void;
  edit?: () => void;
  regenerate?: () => void;
  onQuote?: (text: string) => void;
  onPreviewArtifact?: (artifactId: string) => void;
  onOpenSoulMemory?: () => void;
  backdropColor?: string;
}) {
  const user = () => p.message?.role === 'user';
  const blocks = () => p.message?.blocks ?? [];
  const answer = () =>
    p.draft?.text ??
    blocks()
      .map((b) =>
        b.type === 'text'
          ? b.text.startsWith('@file:')
            ? ''
            : b.text
          : b.type === 'tool_result'
            ? b.content
            : '',
      )
      .join('');
  const reason = () =>
    p.draft?.reason ??
    blocks()
      .map((b) => (b.type === 'thinking' ? b.text : ''))
      .join('');
  const detail = () => p.draft ?? p.detail;
  const tools = () => {
    const live = Object.values(detail()?.tools ?? {});
    return live.length
      ? live
      : blocks().flatMap((b) =>
          b.type === 'tool_use'
            ? [{ callId: b.call_id, kind: b.name, name: b.name, status: 'called', args: b.input_json }]
            : [],
        );
  };
  const expanded = signal<boolean | null>(null),
    usageOpen = signal(false),
    hovered = signal(false),
    clock = signal(Date.now()),
    ttsPlaying = signal(false);
  let ttsPlayer: AudioPlayer | null = null;
  let playback = 0;
  const disposePlayer = () => {
    playback++;
    try {
      ttsPlayer?.dispose();
    } catch {
      /* ignore */
    }
    ttsPlayer = null;
  };
  cleanup(disposePlayer);
  const stopTts = () => {
    disposePlayer();
    ttsPlaying.set(false);
  };
  const toggleTts = () => {
    if (ttsPlaying()) {
      stopTts();
      return;
    }
    const text = answer().trim();
    if (!text || !p.w) return;
    const request = ++playback;
    const finish = () => {
      if (request === playback) stopTts();
    };
    ttsPlaying.set(true);
    void p.w
      .requestLocal({ op: 'voice.synthesize', text: text.slice(0, 1200) })
      .then(async (r) => {
        if (r.op !== 'voice.synthesized' || !(await AudioPlayer.available())) return finish();
        if (request !== playback) return;
        const src = r.file_url ||
          (r.audio_base64 ? `data:${r.mime_type || 'audio/wav'};base64,${r.audio_base64}` : '');
        if (!src) return finish();
        const player = new AudioPlayer(src);
        ttsPlayer = player;
        player.on('end', finish);
        player.on('error', finish);
        await player.play();
      })
      .catch(finish);
  };
  const msgArtifacts = () =>
    !user() && answer() ? extractArtifactsFromText(answer(), p.message?.id || 'draft') : [];
  const cacheHitPct = () => {
    const u = detail()?.usage;
    if (!u) return 0;
    const read = u.cache_read_input_tokens ?? 0;
    const total = read + (u.cache_creation_input_tokens ?? 0) + u.input_tokens;
    return total > 0 ? Math.round((read / total) * 100) : 0;
  };
  const thinking = computed(() => !!p.draft && !p.completed && !answer());
  const timeReasoning = computed(() =>
    thinking() && !!p.draft?.since && !!reason() && p.draft.elapsed == null && !!p.w?.uiActive(),
  );
  effect(() => {
    if (!timeReasoning()) return;
    const tick = setInterval(() => clock.set(Date.now()), 1000);
    return () => clearInterval(tick);
  });
  const elapsed = () =>
    detail()?.elapsed ?? (p.draft?.since ? Math.max(0, clock() - p.draft.since) : null);
  const open = () => expanded() ?? thinking();

  const toolDisplayItems = () => groupToolTraces(tools());
  const recalledCount = () => detail()?.recalledMemories?.length ?? 0;
  const didUpdateMemory = () =>
    Boolean(detail()?.memoryUpdated) ||
    tools().some(
      (item) =>
        item.kind === 'memory_save' ||
        item.kind === 'memory_delete' ||
        item.name === 'memory_save' ||
        item.name === 'memory_delete',
    );
  const memoryPillText = () => {
    const parts: string[] = [];
    if (recalledCount() > 0) parts.push(t('soul.recalledPill', { count: recalledCount() }));
    if (didUpdateMemory()) parts.push(t('soul.updatedPill'));
    return parts.join(' · ');
  };
  const userBubbleBorder = () =>
    user() && p.backdropColor && /^#[0-9a-fA-F]{6}$/.test(p.backdropColor)
      ? p.backdropColor + '33'
      : 'transparent';

  return (
    <View
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      style={{
        gap: 8,
        minWidth: 0,
        alignSelf: user() ? 'flex-end' : 'stretch',
        maxWidth: user() ? '78%' : '100%',
        backgroundColor: user() ? colors().userBubble : 'transparent',
        borderWidth: user() && userBubbleBorder() !== 'transparent' ? 1 : 0,
        borderColor: userBubbleBorder(),
        paddingHorizontal: user() ? 13 : 0,
        paddingVertical: user() ? 8 : 2,
        borderRadius: 12,
        borderCurve: 'continuous',
      }}
    >
      <If
        when={user()}
        else={
          <View style={{ gap: 8, minWidth: 0 }}>
            <If when={memoryPillText()}>
              <View
                role="button"
                testID="msg-memory-pill"
                onPress={() => p.onOpenSoulMemory?.()}
                hoverStyle={{ opacity: 0.9, backgroundColor: colors().hover }}
                style={{
                  ...row,
                  alignSelf: 'flex-start',
                  gap: 5,
                  paddingHorizontal: 7,
                  paddingVertical: 2.5,
                  borderRadius: 6,
                  backgroundColor: colors().subtle,
                  cursor: p.onOpenSoulMemory ? 'pointer' : 'default',
                }}
              >
                <Icon name="database" size={11} color={colors().muted} />
                <Text
                  style={{
                    fontSize: 11,
                    fontWeight: 500,
                    color: colors().muted,
                    fontSmoothing: 'antialiased',
                  }}
                >
                  {memoryPillText()}
                </Text>
              </View>
            </If>
            <If when={reason()}>
              <View style={{ gap: 5, minWidth: 0 }}>
                <View
                  role="button"
                  testID="reasoning"
                  accessibilityLabel={thinking() ? t('msg.thinking') : t('msg.reasoning')}
                  onPress={() => expanded.set(!open())}
                  hoverStyle={{ opacity: 0.85 }}
                  style={{ ...row, gap: 5, paddingVertical: 2, cursor: 'pointer' }}
                >
                  <View style={thinking() ? PULSE_ANIMATION : undefined}>
                    <Icon name="sparkles" size={11.5} color={colors().muted} />
                  </View>
                  <Text
                    style={{
                      fontSize: 12,
                      fontWeight: 500,
                      color: colors().muted,
                      fontSmoothing: 'antialiased',
                    }}
                  >
                    {(thinking() ? t('msg.thinking') : t('msg.reasoning')) +
                      (elapsed() === null
                        ? ''
                        : ' · ' + t('msg.seconds', { sec: (elapsed()! / 1000).toFixed(1) }))}
                  </Text>
                  <View
                    style={{
                      transform: [{ rotate: open() ? '90deg' : '0deg' }],
                      transitionProperty: 'transform',
                      transitionTimingFunction: SPRING_TACTILE,
                    }}
                  >
                    <Icon name="chevronRight" size={11} color={colors().muted} />
                  </View>
                </View>
                <If when={open()}>
                  <FluidReveal offsetY={-4}>
                    <View
                      selectable
                      style={{
                        borderLeftWidth: 1.5,
                        borderColor: colors().line,
                        paddingLeft: 10,
                        minWidth: 0,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 12.5,
                          color: colors().muted,
                          lineHeight: 19,
                          fontSmoothing: 'antialiased',
                        }}
                      >
                        {reason()}
                      </Text>
                    </View>
                  </FluidReveal>
                </If>
              </View>
            </If>
            <If when={toolDisplayItems().length > 0}>
              <View style={{ gap: 4, minWidth: 0 }}>
                <Each of={toolDisplayItems()} key="index">
                  {(entry) => (
                    <If
                      when={entry().kind === 'group'}
                      else={
                        <ToolRow
                          tool={(entry() as { kind: 'single'; tool: Tool }).tool}
                          w={p.w}
                          workspaceCtx={p.workspaceCtx}
                        />
                      }
                    >
                      <QuietToolGroup tools={(entry() as { kind: 'group'; tools: Tool[] }).tools} />
                    </If>
                  )}
                </Each>
              </View>
            </If>
            <If
              when={answer()}
              else={
                <If when={p.draft && !p.completed && !reason()}>
                  <Text style={{ fontSize: 13, color: colors().muted }}>{t('msg.waiting')}</Text>
                </If>
              }
            >
              <View style={{ minWidth: 0, gap: 4 }}>
                <TextView
                  selectable
                  markdown={answer()}
                  options={{ streaming: !!p.draft && !p.completed }}
                  codeBlockActions={[{ id: 'copy', label: t('msg.copyCode') }]}
                  styles={{
                    root: {
                      fontSize: 13.5,
                      lineHeight: 22,
                      color: isLightMode() ? colors().ink : '#E3E5ED',
                      fontSmoothing: 'antialiased',
                    },
                    paragraph: {
                      fontSize: 13.5,
                      lineHeight: 22,
                      color: isLightMode() ? colors().ink : '#E3E5ED',
                      fontSmoothing: 'antialiased',
                    },
                    heading1: { fontSize: 17, lineHeight: 25, fontWeight: 600, color: colors().ink },
                    heading2: { fontSize: 15.5, lineHeight: 23, fontWeight: 600, color: colors().ink },
                    heading3: { fontSize: 14, lineHeight: 21, fontWeight: 600, color: colors().ink },
                    strong: { fontWeight: 600, color: colors().ink },
                    listItem: { fontSize: 13.5, lineHeight: 22 },
                    listMarker: { color: colors().muted },
                    code: {
                      fontFamily: monoFont(),
                      fontSize: 12,
                      backgroundColor: colors().subtle,
                      color: colors().ink,
                      borderRadius: 4,
                      paddingHorizontal: 4,
                      paddingVertical: 1,
                    },
                    codeBlock: {
                      backgroundColor: colors().codeBg,
                      borderWidth: 1,
                      borderColor: colors().line,
                      borderRadius: 9,
                    },
                    codeBlockCode: {
                      fontFamily: monoFont(),
                      fontSize: 12,
                      lineHeight: 18.5,
                    },
                    blockquote: {
                      borderColor: colors().lineStrong,
                      color: colors().secondary,
                    },
                    link: { color: colors().agentGlow },
                  }}
                />
                <If when={p.draft && !p.completed && answer()}>
                  <View
                    style={{
                      width: 6,
                      height: 14,
                      borderRadius: 1.5,
                      backgroundColor: colors().secondary,
                      ...CARET_PULSE,
                    }}
                  />
                </If>
              </View>
            </If>
          </View>
        }
      >
        <Each of={blocks()}>
          {(b) => (
            <If
              when={source(b())}
              else={
                <If when={b().type === 'text' && (b() as { text: string }).text.startsWith('@file:')}>
                  <Text style={{ ...label, fontSize: 11.5, color: colors().jade }}>
                    {'@' + (b() as { text: string }).text.slice(6).split('\n')[0]}
                  </Text>
                </If>
              }
            >
              {(src) => <Image src={src()} style={{ width: 192, height: 140, borderRadius: 9 }} />}
            </If>
          )}
        </Each>
        <View selectable style={{ minWidth: 0 }}>
          <Text
            style={{
              color: colors().ink,
              fontSize: 13.5,
              lineHeight: 20.5,
              fontSmoothing: 'antialiased',
            }}
          >
            {answer()}
          </Text>
        </View>
      </If>
      <If when={p.message}>
        <View
          hoverStyle={{ opacity: 1 }}
          style={{
            ...wrap,
            gap: 3,
            alignItems: 'center',
            opacity: hovered() || usageOpen() || ttsPlaying() ? 1 : 0,
            transitionProperty: 'opacity',
            transitionDuration: MOTION_FAST,
            transitionTimingFunction: EASE_FLUID,
          }}
        >
          <If when={p.branch && p.branch.total > 1}>
            <View
              testID="branch-switcher"
              style={{
                ...row,
                gap: 2,
                paddingHorizontal: 5,
                paddingVertical: 1,
                borderRadius: 6,
                backgroundColor: colors().subtle,
                borderWidth: 1,
                borderColor: colors().line,
              }}
            >
              <Action size="xs" compact icon="chevronLeft" text={t('msg.branchPrev')} id="branch-prev" on={() => p.branch?.prev()} />
              <Text
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  fontVariant: ['tabular-nums'],
                  color: colors().ink,
                }}
              >
                {p.branch!.current + ' / ' + p.branch!.total}
              </Text>
              <Action size="xs" compact icon="chevronRight" text={t('msg.branchNext')} id="branch-next" on={() => p.branch?.next()} />
            </View>
          </If>
          <Action
            size="xs"
            id="Copy"
            text={t('common.copy')}
            icon="copy"
            compact
            on={() => void Clipboard.writeText(answer())}
          />
          <If when={p.w && !user() && answer().trim()}>
            <Action
              size="xs"
              icon={ttsPlaying() ? 'stop' : 'volume2'}
              compact
              active={ttsPlaying()}
              id={'msg-tts-' + String(p.msgIndex ?? (p.message?.id ?? '0')).replace(/:/g, '-')}
              text={ttsPlaying() ? t('voice.stopAloud') : t('voice.readAloud')}
              on={toggleTts}
            />
          </If>
          <If when={p.edit}>
            <Action
              size="xs"
              icon="edit"
              id="Edit & Resend"
              text={t('msg.editResend')}
              on={() => p.edit?.()}
            />
          </If>
          <If when={p.regenerate}>
            <Action
              size="xs"
              icon="refresh"
              id="Regenerate"
              text={t('msg.regenerate')}
              on={() => p.regenerate?.()}
            />
          </If>
          <If when={p.onQuote && !user() && answer().trim()}>
            <Action
              size="xs"
              icon="quote"
              id={'quote-' + p.message?.id}
              text={t('msg.quote')}
              on={() => p.onQuote?.(answer().slice(0, 280))}
            />
          </If>
          <If when={p.onPreviewArtifact && msgArtifacts().length > 0}>
            <Action
              size="xs"
              variant="subtle"
              icon="layers"
              id={'preview-artifact-' + msgArtifacts()[0].id}
              text={t('artifacts.previewBtn')}
              on={() => p.onPreviewArtifact?.(msgArtifacts()[0].id)}
            />
          </If>
          <If when={p.dispatch}>
            <Action
              size="xs"
              id={'dispatch-' + p.message?.id}
              text={t('msg.sendToStudio')}
              icon="studio"
              on={() => p.dispatch?.()}
            />
          </If>
          <If when={!user() && p.message?.model_tag}>
            <Text
              style={{
                fontSize: 11,
                color: colors().muted,
                marginLeft: 4,
                fontSmoothing: 'antialiased',
              }}
            >
              {p.message!.model_tag}
            </Text>
          </If>
          <If when={detail()?.duration !== undefined}>
            <Popover
              open={usageOpen()}
              onOpenChange={(e) => usageOpen.set(e.open)}
              placement="top"
              popupStyle={{
                ...card,
                width: 268,
                padding: 10,
                gap: 6,
                borderColor: colors().lineStrong,
                boxShadow: colors().shadowMd,
              }}
              trigger={
                <View
                  role="button"
                  testID={'turn-usage-trigger-' + (p.message?.id || 'draft')}
                  hoverStyle={{ opacity: 0.85 }}
                  style={{ marginLeft: 4, cursor: 'pointer' }}
                >
                  <Text
                    style={{
                      fontSize: 11,
                      color: colors().muted,
                      fontVariant: ['tabular-nums'],
                    }}
                  >
                    {detail()?.usage
                      ? t('msg.usageStats', {
                          in: detail()!.usage!.input_tokens,
                          out: detail()!.usage!.output_tokens,
                          think: detail()!.usage!.reasoning_tokens,
                          sec: ((detail()?.duration ?? 0) / 1000).toFixed(1),
                        })
                      : t('msg.durationOnly', { sec: ((detail()?.duration ?? 0) / 1000).toFixed(1) })}
                  </Text>
                </View>
              }
            >
              <View testID="turn-usage-popover" style={{ gap: 5 }}>
                <View style={row}>
                  <Text style={{ flex: 1, fontSize: 11.5, color: colors().muted }}>{t('telemetry.ttft')}</Text>
                  <Text style={{ fontFamily: 'monospace', fontSize: 11.5, fontWeight: 600, color: colors().jade }}>
                    {detail()?.ttftMs != null ? `${detail()!.ttftMs} ms` : '—'}
                  </Text>
                </View>
                <View style={row}>
                  <Text style={{ flex: 1, fontSize: 11.5, color: colors().muted }}>{t('telemetry.tps')}</Text>
                  <Text style={{ fontFamily: 'monospace', fontSize: 11.5, fontWeight: 600, color: colors().ink }}>
                    {detail()?.tokensPerSec != null ? `${detail()!.tokensPerSec} tok/s` : '—'}
                  </Text>
                </View>
                <If when={detail()?.usage}>
                  {(u) => (
                    <View style={{ gap: 4 }}>
                      <View style={row}>
                        <Text style={{ flex: 1, fontSize: 11.5, color: colors().muted }}>{t('telemetry.tokens')}</Text>
                        <Text style={{ fontFamily: 'monospace', fontSize: 11, color: colors().ink }}>
                          {`${u().input_tokens} / ${u().output_tokens} / ${u().reasoning_tokens}`}
                        </Text>
                      </View>
                      <View style={row}>
                        <Text style={{ flex: 1, fontSize: 11.5, color: colors().muted }}>{t('telemetry.cacheRate')}</Text>
                        <Text style={{ fontFamily: 'monospace', fontSize: 11.5, fontWeight: 600, color: colors().jade }}>
                          {`${cacheHitPct()}%`}
                        </Text>
                      </View>
                      <View style={row}>
                        <Text style={{ flex: 1, fontSize: 11.5, color: colors().muted }}>{t('telemetry.savedTokens')}</Text>
                        <Text style={{ fontFamily: 'monospace', fontSize: 11.5, fontWeight: 600, color: colors().jade }}>
                          {String(detail()?.savedTokens ?? u().saved_input_tokens ?? 0)}
                        </Text>
                      </View>
                    </View>
                  )}
                </If>
              </View>
            </Popover>
          </If>
        </View>
      </If>
    </View>
  );
}
