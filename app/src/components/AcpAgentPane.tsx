import { leaf } from '../sessions';
import { colors } from '../theme';
import { appLocale, t, tDecision } from '../i18n';
import { effect, Picker, signal, Image, Scroll, Text, View } from 'nsh';
import { Popover, Progress } from 'nsh/base';
import type { Pane, Studio } from '../studio';
import { Action, card, label, wrap, row } from './kit';
import { imageBlock, source, Browser } from './Composer';
import { Icon } from './icons';
import type { Block, CliConfigOption, PromptDelivery, SubagentReport } from '../types';
import { StreamMessage, Patch } from './StreamMessage';
import { TerminalDrawer } from './TerminalDrawer';
import { CleanApprovalCard, summarizeApprovalOneLine } from '../chat/CleanApprovalCard';
import { createChatScrollController } from '../chat/chatScroll';
import { ChatJumpToBottomPill } from '../chat/ChatJumpToBottomPill';
import { ChatTurnRail, extractAcpTurnNavItems } from '../chat/ChatTurnRail';
import { UnifiedComposer } from '../chat/UnifiedComposer';
import { ContextMenuPopover } from '../chat/ContextMenuPopover';
import { StatusDot } from '../design/Primitives';

function isModeConfig(opt: CliConfigOption): boolean {
  const key = (opt.category || opt.id || '').toLowerCase();
  if (key === 'mode' || key === 'session_mode') return true;
  return opt.name.trim().toLowerCase() === 'mode';
}

function localizeThinkingValue(raw: string): string {
  if (appLocale() !== 'zh-CN') return raw;
  const map: Record<string, string> = {
    minimal: '极简',
    low: '低',
    medium: '中',
    med: '中',
    high: '高',
    xhigh: '极高',
    default: '默认',
    auto: '自动',
    off: '关闭',
    none: '无',
  };
  return map[raw.trim().toLowerCase()] ?? raw;
}

function localizeModeValue(raw: string): string {
  if (appLocale() !== 'zh-CN') return raw;
  const map: Record<string, string> = {
    default: '默认',
    auto: '自动',
    plan: '规划',
    code: '代码',
    act: '执行',
    architect: '架构',
    ask: '问答',
  };
  return map[raw.trim().toLowerCase()] ?? raw;
}

function ChoiceMenu(p: {
  id: string;
  title: string;
  showTitle?: boolean;
  current: string;
  items: { id: string; label: string; detail?: string | null; extra?: string | null }[];
  onPick: (id: string, extra?: string | null) => void;
}) {
  const open = signal(false);
  const displayLabel = () => p.items.find((item) => item.id === p.current)?.label || p.current;
  const triggerText = () => {
    if (!p.showTitle) return displayLabel();
    return appLocale() === 'zh-CN'
      ? `${p.title} · ${displayLabel()}`
      : `${p.title}: ${displayLabel()}`;
  };
  return (
    <Popover
      open={open()}
      onOpenChange={(e) => open.set(e.open)}
      placement="top"
      popupStyle={{
        ...card,
        width: 264,
        maxHeight: 320,
        padding: 6,
        gap: 2,
        borderColor: colors().lineStrong,
        boxShadow: colors().shadowMd,
      }}
      trigger={
        <View
          role="button"
          testID={p.id}
          accessibilityLabel={p.title + ': ' + p.current}
          hoverStyle={{ backgroundColor: colors().hover }}
          style={{
            ...row,
            height: 26,
            gap: 3,
            paddingHorizontal: 7,
            borderRadius: 6,
            borderCurve: 'continuous',
            backgroundColor: 'transparent',
            borderWidth: 0,
            cursor: 'pointer',
            transitionProperty: 'colors',
            transitionDuration: 120,
          }}
        >
          <Text
            style={{
              fontSize: 11.5,
              fontWeight: 500,
              color: colors().secondary,
              numberOfLines: 1,
              fontSmoothing: 'antialiased',
            }}
          >
            {triggerText()}
          </Text>
          <Icon name="chevronDown" size={11} color={colors().muted} />
        </View>
      }
    >
      <Scroll style={{ maxHeight: 280 }} contentStyle={{ gap: 2 }}>
        <Each of={p.items} key={(item) => item.id}>
          {(item) => (
            <Action
              size="xs"
              active={item().id === p.current}
              text={item().label + (item().detail ? ' · ' + item().detail : '')}
              on={() => {
                open.set(false);
                p.onPick(item().id, item().extra);
              }}
            />
          )}
        </Each>
      </Scroll>
    </Popover>
  );
}

export function AcpAgentPane(props: { studio: Studio; pane: Pane }) {
  const { studio: s, pane: p } = props;
  const scrollCtrl = createChatScrollController();
  const slashOpen = signal(false),
    planOpen = signal(true),
    merging = signal(''),
    acpVoiceRecording = signal(false);

  effect(() => {
    scrollCtrl.markSession(p.id + ':' + p.sessionId);
  });

  effect(() => {
    const streaming = p.running();
    const list = p.turns();
    const last = list.at(-1);
    const d = last?.data();
    const progress = `${list.length}:${d?.text.length ?? 0}:${d?.reason.length ?? 0}:${Object.keys(d?.tools ?? {}).length}:${last?.diffs().length ?? 0}`;
    scrollCtrl.onStreamProgress(streaming, progress);
  });
  const triggerAcpVoice = () => {
    if (acpVoiceRecording()) return;
    acpVoiceRecording.set(true);
    void s.w
      .requestLocal({ op: 'voice.record_clip', duration_secs: 5 })
      .then((r) => {
        if (r.op === 'voice.transcribed' && r.text.trim()) {
          const prev = p.input();
          p.input.set(prev ? `${prev} ${r.text.trim()}` : r.text.trim());
        }
      })
      .catch((e) => s.w.fail(e))
      .finally(() => acpVoiceRecording.set(false));
  };

  const state = () => p.sessionState();
  const driver = () => state()?.driver ?? p.driver() ?? 'acp';
  const isPi = () => driver() === 'pi_rpc';
  const canCompact = () =>
    isPi() ||
    (state()?.slash_commands ?? []).some((c) => c.name.replace(/^\//, '') === 'compact');
  const canResume = () => !!p.closed() && !!p.externalSessionId();
  const hasNativeModes = () => (state()?.available_modes.length ?? 0) > 0;
  const fallbackModeConfig = () =>
    hasNativeModes() ? null : ((state()?.config_options ?? []).find(isModeConfig) ?? null);
  const extraConfigs = () =>
    (state()?.config_options ?? []).filter((opt) => {
      const key = (opt.category || opt.id || '').toLowerCase();
      if (
        [
          'model',
          'thought_level',
          'thinking',
          'thinking_level',
          'reasoning',
          'reasoning_effort',
          'effort',
        ].includes(key)
      )
        return false;
      if (isModeConfig(opt)) return false;
      return true;
    });
  const slashQuery = () =>
    p.input().startsWith('/') ? p.input().slice(1).split(/\s/)[0].toLowerCase() : '';
  const matchingCommands = () => {
    const cmds = state()?.slash_commands ?? [];
    if (!cmds.length) return [];
    const q = slashQuery();
    return cmds.filter(
      (c) => !q || c.name.toLowerCase().includes(q) || c.description.toLowerCase().includes(q),
    );
  };
  const showSlash = () =>
    !p.closed() &&
    (state()?.slash_commands.length ?? 0) > 0 &&
    (slashOpen() || (p.input().startsWith('/') && !p.input().includes(' ')));

  const submit = (delivery: PromptDelivery = 'immediate') => {
    const blocks: Block[] = p.input().trim() ? [{ type: 'text', text: p.input() }] : [];
    slashOpen.set(false);
    scrollCtrl.scrollToBottom(true);
    void s.prompt(p, [...blocks, ...p.attachments().map((f) => f.block)], delivery).catch(s.fail);
  };
  const attach = (image: boolean) =>
    s.w.run(async () => {
      const add = (name: string, block: Block) =>
        p.attachments.update((list) => [...list, { name, block }]);
      if (image) {
        for (const f of await Picker.pickImages({ multiple: true, limit: 4, maxDimension: 1800 }))
          add(f.file.name, await imageBlock(f.file));
      } else
        for (const f of await Picker.pickFiles({ multiple: true, maxSize: 131072 })) {
          if (!f.file) throw Error(f.name + ' exceeds 128 KiB');
          const text = await f.file.text();
          if (text.includes('\0')) throw Error('Choose a text file');
          add(f.name, { type: 'text', text: '@file:' + f.name + '\n' + text });
        }
    });
  const forwardReport = (report: SubagentReport) => {
    const lines = [
      `Sub-agent report (${report.agent}, status: ${report.status}):`,
      report.branch ? `Branch: ${report.branch}` : '',
      report.changed_files.length ? `Changed files: ${report.changed_files.join(', ')}` : '',
      report.summary_text ? `\n${report.summary_text}` : '',
    ].filter(Boolean);
    void s.prompt(p, lines.join('\n')).catch(s.fail);
  };
  const mergeReportWorktree = (report: SubagentReport) => {
    if (!report.worktree_path) return;
    merging.set(report.child_session_id);
    void s
      .request(p.node, {
        op: 'local.worktree_merge',
        cwd: p.cwd,
        worktree_path: report.worktree_path,
        remove_after: true,
      })
      .then((r) => {
        if (r.op === 'local.worktree_merged') {
          s.w.pushToast({
            title: t('acp.worktreeMerged'),
            detail: `${report.branch ?? leaf(report.worktree_path!)} → ${r.commit_hash}`,
            tone: 'success',
          });
          s.refreshGit(p);
        }
      })
      .catch(s.fail)
      .finally(() => merging.set(''));
  };

  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: colors().canvas }}>
      <If when={p.plan().length > 0}>
        <View
          testID="cli-plan-drawer"
          style={{
            maxWidth: 840,
            width: '100%',
            alignSelf: 'center',
            marginTop: 10,
            paddingHorizontal: 16,
          }}
        >
          <View
            style={{
              padding: 8,
              gap: 5,
              borderRadius: 10,
              borderCurve: 'continuous',
              backgroundColor: colors().subtle,
              borderWidth: 1,
              borderColor: colors().line,
            }}
          >
            <View style={row}>
              <Action
                size="xs"
                icon={planOpen() ? 'chevronDown' : 'chevronRight'}
                text={t('acp.plan', {
                  done: p.plan().filter((e) => e.status === 'completed').length,
                  total: p.plan().length,
                })}
                on={() => planOpen.set(!planOpen())}
              />
            </View>
            <If when={planOpen()}>
              <View style={{ gap: 3, paddingLeft: 10, paddingBottom: 2 }}>
                <Each of={p.plan()} key="index">
                  {(item) => (
                    <View style={{ ...row, gap: 7, alignItems: 'center' }}>
                      <If
                        when={item().status === 'completed'}
                        else={
                          <View
                            style={{
                              width: 7,
                              height: 7,
                              marginHorizontal: 2.5,
                              borderRadius: 4,
                              borderWidth: item().status === 'in_progress' ? 0 : 1,
                              borderColor: colors().muted,
                              backgroundColor:
                                item().status === 'in_progress' ? colors().amber : 'transparent',
                            }}
                          />
                        }
                      >
                        <Icon name="check" size={12} color={colors().jade} />
                      </If>
                      <Text
                        style={{
                          flex: 1,
                          fontSize: 12,
                          color: item().status === 'completed' ? colors().muted : colors().ink,
                        }}
                      >
                        {item().content}
                      </Text>
                    </View>
                  )}
                </Each>
              </View>
            </If>
          </View>
        </View>
      </If>

      <View style={{ flex: 1, minWidth: 0, minHeight: 0, position: 'relative' }}>
      <Scroll
        ref={scrollCtrl.bindRef}
        onScroll={scrollCtrl.onScroll}
        onLayout={(e) => scrollCtrl.onViewportLayout(e.bounds.size.height)}
        scrollEventThrottle={32}
        scrollbar={extractAcpTurnNavItems(p.turns()).length < 2}
        fadingEdgeLength={{ start: 16, end: 8 }}
        style={{ flex: 1, minWidth: 0 }}
        contentStyle={{ width: '100%', minWidth: 0, paddingHorizontal: 24, paddingVertical: 18 }}
      >
        <View
          style={{
            width: '100%',
            maxWidth: 780,
            minWidth: 0,
            alignSelf: 'center',
            gap: 16,
          }}
          onLayout={(e) => scrollCtrl.onContentLayout(e.bounds.size.height)}
        >
          <If when={p.loadingTranscript()}>
            <Text style={label}>{t('acp.loadingTranscript')}</Text>
          </If>
          <Each of={p.turns()}>
            {(turn, turnIdx) => {
              const hasUserPrompt = () =>
                turn().prompt.trim().length > 0 || turn().attachments.length > 0;
              const hasStreamBody = () => {
                const d = turn().data();
                return !turn().done() || !!d.text || !!d.reason || Object.keys(d.tools).length > 0;
              };
              const hasAnyContent = () =>
                hasUserPrompt() ||
                hasStreamBody() ||
                turn().diffs().length > 0 ||
                turn().savedPermissions().length > 0 ||
                !!turn().errorText() ||
                turn().stopState() === 'cancelled';
              const showTurnDivider = () =>
                turn().done() &&
                (turn().stopState() === 'cancelled' || (turn().data().duration ?? 0) >= 1200);
              const dividerLabel = () => {
                const dur = turn().data().duration ?? 0;
                const sec = (dur / 1000).toFixed(1) + 's';
                if (turn().stopState() === 'cancelled') {
                  if (dur >= 1000) return t('chat.interruptedDur', { sec });
                  return t('chat.interrupted');
                }
                return t('chat.elapsed', { sec });
              };
              return (
                <If when={hasAnyContent()}>
                  <View
                    onLayout={(e) =>
                      scrollCtrl.registerTurnOffset('acp-turn-' + turnIdx(), e.bounds.origin.y)
                    }
                    style={{ gap: 12, minWidth: 0 }}
                  >
                    <If when={hasUserPrompt()}>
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
                          borderWidth: 0,
                          gap: 6,
                        }}
                      >
                        <Each of={turn().attachments}>
                          {(f) => (
                            <If when={source(f().block)} else={<Text style={label}>{f().name}</Text>}>
                              {(src) => (
                                <Image src={src()} style={{ width: 110, height: 72, borderRadius: 7 }} />
                              )}
                            </If>
                          )}
                        </Each>
                        <If when={turn().prompt.trim().length > 0}>
                          <Text
                            style={{
                              color: colors().ink,
                              fontSize: 13.5,
                              lineHeight: 20.5,
                              fontSmoothing: 'antialiased',
                            }}
                          >
                            {turn().prompt}
                          </Text>
                        </If>
                      </View>
                    </If>
                    <If when={hasStreamBody()}>
                      <StreamMessage
                        w={s.w}
                        workspaceCtx={{ nodeId: p.node, cwd: p.cwd, sshHostId: p.sshHostId }}
                        draft={turn().data()}
                        completed={turn().done()}
                      />
                    </If>
                    <If when={turn().errorText()}>
                      {(err) => (
                        <View
                          selectable
                          style={{
                            ...row,
                            gap: 7,
                            paddingHorizontal: 10,
                            paddingVertical: 7,
                            borderRadius: 8,
                            borderCurve: 'continuous',
                            backgroundColor: colors().dangerSoft,
                            borderWidth: 1,
                            borderColor: colors().line,
                          }}
                        >
                          <StatusDot tone="error" size={6} />
                          <Text
                            style={{
                              flex: 1,
                              fontSize: 12.5,
                              lineHeight: 18,
                              color: colors().danger,
                              fontSmoothing: 'antialiased',
                            }}
                          >
                            {err()}
                          </Text>
                        </View>
                      )}
                    </If>
                    <Each of={turn().diffs()}>
                      {(diff) => (
                        <View
                          style={{
                            borderWidth: 1,
                            borderColor: colors().line,
                            borderRadius: 10,
                            borderCurve: 'continuous',
                            overflow: 'hidden',
                            backgroundColor: colors().subtle,
                          }}
                        >
                          <Text
                            style={{
                              ...label,
                              paddingHorizontal: 10,
                              paddingVertical: 7,
                              borderBottomWidth: 1,
                              borderColor: colors().line,
                            }}
                          >
                            {diff().path}
                          </Text>
                          <Patch patch={diff().unified_diff} path={diff().path} />
                        </View>
                      )}
                    </Each>
                    <Each of={turn().savedPermissions()}>
                      {(perm) => (
                        <View style={{ ...row, gap: 5, paddingVertical: 1 }}>
                          <Icon name="check" size={11} color={colors().muted} />
                          <Text
                            style={{
                              flex: 1,
                              fontSize: 11.5,
                              color: colors().muted,
                              numberOfLines: 1,
                              fontSmoothing: 'antialiased',
                            }}
                          >
                            {summarizeApprovalOneLine(perm().title, perm().detail) +
                              ' · ' +
                              perm().chosen_option_id +
                              ' · ' +
                              perm().decided_by}
                          </Text>
                        </View>
                      )}
                    </Each>
                    <If when={showTurnDivider()}>
                      <View
                        style={{
                          ...row,
                          gap: 10,
                          paddingTop: 2,
                          paddingBottom: 2,
                        }}
                      >
                        <View
                          style={{
                            flex: 1,
                            height: 1,
                            backgroundColor: colors().line,
                            opacity: 0.65,
                          }}
                        />
                        <Text
                          style={{
                            fontSize: 11,
                            color: colors().muted,
                            fontVariant: ['tabular-nums'],
                            fontSmoothing: 'antialiased',
                          }}
                        >
                          {dividerLabel()}
                        </Text>
                        <View
                          style={{
                            flex: 1,
                            height: 1,
                            backgroundColor: colors().line,
                            opacity: 0.65,
                          }}
                        />
                      </View>
                    </If>
                  </View>
                </If>
              );
            }}
          </Each>
          <Each of={p.subagentReports()} key={(r) => r.child_session_id}>
            {(report) => (
              <View
                testID={'subagent-report-' + report().child_session_id}
                style={{
                  padding: 12,
                  gap: 7,
                  borderRadius: 11,
                  borderCurve: 'continuous',
                  borderWidth: 1,
                  borderColor: colors().focusRing,
                  backgroundColor: colors().card,
                }}
              >
                <View style={row}>
                  <Text style={{ fontWeight: 600, color: colors().jade, fontSize: 13, flex: 1 }}>
                    {t('acp.subagentReport', { agent: report().agent, status: report().status })}
                  </Text>
                  <Text style={{ ...label, fontVariant: ['tabular-nums'] }}>
                    {(report().duration_ms / 1000).toFixed(1) + 's'}
                  </Text>
                </View>
                <If when={report().branch}>
                  <Text style={label}>{t('acp.branch', { branch: report().branch! })}</Text>
                </If>
                <If when={report().changed_files.length > 0}>
                  <Text style={label}>
                    {t('acp.changed', { files: report().changed_files.join(', ') })}
                  </Text>
                </If>
                <If when={report().summary_text}>
                  <View selectable>
                    <Text style={{ color: colors().ink, fontSize: 13, lineHeight: 20 }}>
                      {report().summary_text}
                    </Text>
                  </View>
                </If>
                <View style={wrap}>
                  <If when={!p.closed() && report().child_session_id !== p.sessionId}>
                    <Action
                      size="xs"
                      id="Send report to parent agent"
                      text={t('acp.forwardReport')}
                      active
                      on={() => forwardReport(report())}
                    />
                  </If>
                  <If when={report().worktree_path}>
                    <Action
                      size="xs"
                      variant="subtle"
                      id="Merge worktree"
                      text={
                        merging() === report().child_session_id
                          ? t('acp.merging')
                          : t('acp.mergeWorktree')
                      }
                      disabled={merging() === report().child_session_id}
                      on={() => mergeReportWorktree(report())}
                    />
                  </If>
                </View>
              </View>
            )}
          </Each>
          <Each
            of={p.permissions().filter((q) => {
              if (!q.resolved) return false;
              return !p
                .turns()
                .some((turn) => turn.savedPermissions().some((sp) => sp.request_id === q.request_id));
            })}
          >
            {(q) => (
              <View style={{ ...row, gap: 5, paddingVertical: 1 }}>
                <Icon name="check" size={11} color={colors().muted} />
                <Text
                  style={{
                    flex: 1,
                    fontSize: 11.5,
                    color: colors().muted,
                    numberOfLines: 1,
                    fontSmoothing: 'antialiased',
                  }}
                >
                  {summarizeApprovalOneLine(q().title, q().detail) + ' · ' + q().resolved}
                </Text>
              </View>
            )}
          </Each>
        </View>
      </Scroll>
      <ChatJumpToBottomPill
        visible={scrollCtrl.showJumpPill()}
        streaming={p.running()}
        onPress={() => scrollCtrl.scrollToBottom(true)}
      />
      <ChatTurnRail
        items={() => extractAcpTurnNavItems(p.turns())}
        activeId={() =>
          scrollCtrl.activeTurnId(extractAcpTurnNavItems(p.turns()).map((item) => item.id))
        }
        onSelect={(id) => scrollCtrl.scrollToTurn(id)}
      />
      </View>

      <If when={p.pending.length > 0}>
        <Scroll
          style={{ maxHeight: '42%' }}
          contentStyle={{ maxWidth: 840, width: '100%', alignSelf: 'center', paddingHorizontal: 16, paddingBottom: 8, gap: 8 }}
        >
          <Each of={p.pending} key={(q) => q.request_id}>
            {(q) => (
              <CleanApprovalCard
                title={q().title}
                detail={q().detail}
                options={q().options.map((opt) => ({
                  id: opt.id,
                  testID: {
                    allow_once: 'Allow once',
                    allow_session: 'Allow for session',
                    deny: 'Deny',
                  }[opt.kind],
                  label: tDecision(opt.kind),
                  primary: opt.kind === 'allow_once',
                  danger: opt.kind === 'deny',
                  subtle: opt.kind === 'allow_session',
                  disabled: q().sending,
                  onSelect: () => s.decide(p, q(), opt.id),
                }))}
              />
            )}
          </Each>
        </Scroll>
      </If>

      <If when={showSlash() && matchingCommands().length > 0}>
        <View
          style={{
            maxWidth: 840,
            width: '100%',
            alignSelf: 'center',
            paddingHorizontal: 16,
            paddingBottom: 6,
          }}
        >
          <Scroll
            style={{
              maxHeight: 140,
              borderWidth: 1,
              borderColor: colors().lineStrong,
              borderRadius: 10,
              borderCurve: 'continuous',
              backgroundColor: colors().card,
              boxShadow: colors().shadowMd,
              padding: 4,
            }}
          >
            <Each of={matchingCommands()} key={(c) => c.name}>
              {(cmd) => (
                <Action
                  size="xs"
                  text={'/' + cmd().name + (cmd().description ? ' · ' + cmd().description : '')}
                  on={() => {
                    p.input.set('/' + cmd().name.replace(/^\//, '') + ' ');
                    slashOpen.set(false);
                  }}
                />
              )}
            </Each>
          </Scroll>
        </View>
      </If>

      <If when={!p.closed() || canResume()}>
        <View
          style={{
            width: '100%',
            paddingHorizontal: 20,
            paddingBottom: 14,
            paddingTop: 4,
          }}
        >
          <UnifiedComposer
            inputId="acp-input"
            controlBarId="cli-control-bar"
            value={p.input()}
            placeholder={
              canResume()
                ? t('acp.placeholderResume')
                : p.running() && isPi()
                  ? t('acp.placeholderSteer')
                  : t('acp.placeholderDefault')
            }
            onChange={(v) => p.input.set(v)}
            onSubmit={() => submit(p.running() && isPi() ? 'steer' : 'immediate')}
            attachments={p.attachments()}
            onRemoveAttachment={(idx) =>
              p.attachments.update((list) => list.filter((_, k) => k !== idx))
            }
            running={p.running()}
            canSend={!!p.input().trim() || p.attachments().length > 0}
            sendId="Prompt"
            sendLabel={t('acp.prompt')}
            stopId="Cancel"
            stopLabel={t('acp.cancel')}
            onSend={() => submit('immediate')}
            onStop={() => s.cancel(p)}
            leftControls={
              <If when={!p.closed()}>
                <View style={{ ...row, gap: 2 }}>
                  <ContextMenuPopover
                    w={s.w}
                    onAttachFile={() => void attach(false)}
                    onAttachImage={() => void attach(true)}
                    onAttachBlock={(name, block) =>
                      p.attachments.update((list) => [...list, { name, block }])
                    }
                    renderMention={(close) => <Browser studio={s} pane={p} mention close={close} />}
                  />
                  <View
                    role="button"
                    testID="acp-voice-btn"
                    accessibilityLabel={t('voice.dictateBtn')}
                    onPress={triggerAcpVoice}
                    hoverStyle={{ backgroundColor: colors().hover }}
                    style={{
                      width: 28,
                      height: 28,
                      borderRadius: 7,
                      backgroundColor: acpVoiceRecording() ? colors().activeRow : 'transparent',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    <Icon
                      name="mic"
                      size={14}
                      color={acpVoiceRecording() ? colors().jade : colors().secondary}
                    />
                  </View>
                  <View
                    role="button"
                    testID="toggle-terminal-drawer"
                    accessibilityLabel={t('drawer.toggle')}
                    onPress={() => s.w.toggleTerminalDrawer(p.node, p.cwd, p.sshHostId)}
                    hoverStyle={{ backgroundColor: colors().hover }}
                    style={{
                      width: 28,
                      height: 28,
                      borderRadius: 7,
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: s.w.terminalDrawerOpen() ? colors().activeRow : 'transparent',
                      cursor: 'pointer',
                    }}
                  >
                    <Icon
                      name="drawerBottom"
                      size={14}
                      color={s.w.terminalDrawerOpen() ? colors().jade : colors().secondary}
                    />
                  </View>
                  <If when={(state()?.slash_commands.length ?? 0) > 0}>
                    <View
                      role="button"
                      testID="slash-commands-btn"
                      accessibilityLabel="/"
                      onPress={() => slashOpen.set(!slashOpen())}
                      hoverStyle={{ backgroundColor: colors().hover }}
                      style={{
                        width: 26,
                        height: 26,
                        borderRadius: 7,
                        alignItems: 'center',
                        justifyContent: 'center',
                        backgroundColor: slashOpen() ? colors().activeRow : 'transparent',
                        cursor: 'pointer',
                      }}
                    >
                      <Text
                        style={{
                          fontFamily: 'monospace',
                          fontSize: 13,
                          fontWeight: 600,
                          color: slashOpen() ? colors().ink : colors().secondary,
                        }}
                      >
                        /
                      </Text>
                    </View>
                  </If>
                </View>
              </If>
            }
            metaControls={
              <If when={!p.closed() && (state() || p.driver())}>
                <View style={{ ...row, gap: 3 }}>
                  <View
                    style={{
                      width: 1,
                      height: 14,
                      backgroundColor: colors().line,
                      marginHorizontal: 3,
                    }}
                  />
                  <If when={isPi()}>
                    <Text
                      style={{
                        fontSize: 10.5,
                        fontWeight: 600,
                        color: colors().muted,
                        paddingHorizontal: 4,
                      }}
                    >
                      Pi
                    </Text>
                  </If>
                  <If when={(state()?.available_models.length ?? 0) > 0}>
                    <ChoiceMenu
                      id="cli-model-picker"
                      title={t('acp.model')}
                      current={
                        state()?.current_model || state()?.available_models[0]?.id || t('common.auto')
                      }
                      items={(state()?.available_models ?? []).map((m) => ({
                        id: m.id,
                        label: m.name || m.id,
                        detail: m.provider,
                        extra: m.provider,
                      }))}
                      onPick={(id, provider) => s.setModel(p, id, provider)}
                    />
                  </If>
                  <If when={(state()?.available_thinking_levels.length ?? 0) > 0}>
                    <ChoiceMenu
                      id="cli-thinking-picker"
                      title={t('acp.thinking')}
                      showTitle
                      current={state()?.thinking_level || 'default'}
                      items={(state()?.available_thinking_levels ?? []).map((lvl) => ({
                        id: lvl,
                        label: localizeThinkingValue(lvl),
                      }))}
                      onPick={(level) => s.setThinking(p, level)}
                    />
                  </If>
                  <If
                    when={hasNativeModes()}
                    else={
                      <If when={fallbackModeConfig()}>
                        {(cfg) => (
                          <ChoiceMenu
                            id="cli-mode-picker"
                            title={t('acp.mode')}
                            showTitle
                            current={cfg().current_value}
                            items={cfg().options.map((o) => ({
                              id: o.id,
                              label: localizeModeValue(o.name || o.id),
                              detail: o.description,
                            }))}
                            onPick={(val) => s.setConfig(p, cfg().id, val)}
                          />
                        )}
                      </If>
                    }
                  >
                    <ChoiceMenu
                      id="cli-mode-picker"
                      title={t('acp.mode')}
                      showTitle
                      current={state()?.current_mode || state()?.available_modes[0]?.id || 'default'}
                      items={(state()?.available_modes ?? []).map((m) => ({
                        id: m.id,
                        label: localizeModeValue(m.name || m.id),
                        detail: m.description,
                      }))}
                      onPick={(modeId) => s.setMode(p, modeId)}
                    />
                  </If>
                  <Each of={extraConfigs()} key={(opt) => opt.id}>
                    {(opt) => (
                      <ChoiceMenu
                        id={'cli-config-' + opt().id}
                        title={opt().name}
                        showTitle
                        current={opt().current_value}
                        items={opt().options.map((o) => ({
                          id: o.id,
                          label: o.name || o.id,
                          detail: o.description,
                        }))}
                        onPick={(val) => s.setConfig(p, opt().id, val)}
                      />
                    )}
                  </Each>
                  <If when={canCompact()}>
                    <View
                      role="button"
                      testID="Compact"
                      accessibilityLabel={t('acp.compact')}
                      onPress={() => {
                        if (!p.running()) s.compact(p);
                      }}
                      hoverStyle={p.running() ? undefined : { backgroundColor: colors().hover }}
                      style={{
                        width: 26,
                        height: 26,
                        borderRadius: 7,
                        alignItems: 'center',
                        justifyContent: 'center',
                        opacity: p.running() ? 0.4 : 1,
                        cursor: p.running() ? 'not-allowed' : 'pointer',
                      }}
                    >
                      <Icon name="minimize" size={13.5} color={colors().secondary} />
                    </View>
                  </If>
                </View>
              </If>
            }
            rightControls={
              <View style={{ ...row, gap: 6 }}>
                <If
                  when={!p.closed() && (state()?.context_percent != null || state()?.cost_usd != null)}
                >
                  <View style={{ ...row, gap: 6, marginRight: 2 }}>
                    <If when={state()?.context_percent != null}>
                      <View
                        role="button"
                        testID="context-gauge-pill"
                        onPress={() => {
                          if (canCompact() && !p.running()) s.compact(p);
                        }}
                        style={{ ...row, gap: 5, cursor: canCompact() ? 'pointer' : 'default' }}
                      >
                        <Progress
                          value={Math.round(state()?.context_percent ?? 0)}
                          accessibilityLabel={t('acp.ctxAria')}
                          style={{ width: 34, height: 4 }}
                          trackStyle={{
                            height: 4,
                            borderRadius: 2,
                            backgroundColor: colors().hover,
                            overflow: 'hidden',
                          }}
                          indicatorStyle={{
                            height: 4,
                            borderRadius: 2,
                            backgroundColor:
                              (state()?.context_percent ?? 0) > 80 ? colors().amber : colors().jade,
                          }}
                        />
                        <Text
                          style={{
                            fontSize: 11,
                            fontWeight: 500,
                            fontVariant: ['tabular-nums'],
                            color: colors().muted,
                          }}
                        >
                          {t('acp.ctxUsage', { n: Math.round(state()?.context_percent ?? 0) })}
                        </Text>
                      </View>
                    </If>
                    <If when={state()?.cost_usd != null}>
                      <Text
                        style={{
                          fontSize: 11,
                          fontWeight: 500,
                          fontVariant: ['tabular-nums'],
                          color: colors().secondary,
                        }}
                      >
                        {'$' + (state()?.cost_usd ?? 0).toFixed(2)}
                      </Text>
                    </If>
                  </View>
                </If>
                <If when={!canResume() && p.running() && isPi()}>
                  <Action
                    size="xs"
                    id="Steer"
                    text={t('acp.steer')}
                    active
                    on={() => submit('steer')}
                  />
                  <Action
                    size="xs"
                    variant="subtle"
                    id="Queue"
                    text={t('acp.queue')}
                    on={() => submit('follow_up')}
                  />
                </If>
              </View>
            }
            customActionSlot={
              canResume() ? (
                <View
                  role="button"
                  testID="acp-resume-submit"
                  accessibilityLabel={s.launching() ? t('acp.resuming') : t('studio.resume')}
                  onPress={() => {
                    if (s.launching()) return;
                    if (p.input().trim()) submit('immediate');
                    else void s.resume(p).catch(s.fail);
                  }}
                  hoverStyle={{ backgroundColor: colors().accentHover }}
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 14,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: colors().accent,
                    opacity: s.launching() ? 0.5 : 1,
                    cursor: s.launching() ? 'not-allowed' : 'pointer',
                  }}
                >
                  <Icon name="arrowUp" size={14} strokeWidth={1.8} color={colors().onAccent} />
                </View>
              ) : undefined
            }
          />
        </View>
      </If>

      <If when={s.w.terminalDrawerOpen()}>
        <TerminalDrawer
          w={s.w}
          nodeId={p.node}
          cwd={p.cwd}
          sshHostId={p.sshHostId}
          onClose={() => s.w.terminalDrawerOpen.set(false)}
        />
      </If>
    </View>
  );
}
