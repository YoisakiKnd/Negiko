import { leaf } from '../sessions';
import { colors } from '../theme';
import { Picker, signal, Image, Scroll, Text, View, type ScrollRef } from 'nsh';
import { Input, Popover, Progress } from 'nsh/base';
import type { Pane, Studio } from '../studio';
import { Action, card, label, wrap, row } from './kit';
import { imageBlock, source, Browser } from './Composer';
import { Icon } from './icons';
import type { Block, CliConfigOption, PromptDelivery, SubagentReport } from '../types';
import { StreamMessage, Patch } from './StreamMessage';

function isModeConfig(opt: CliConfigOption): boolean {
  const key = (opt.category || opt.id || '').toLowerCase();
  if (key === 'mode' || key === 'session_mode') return true;
  return opt.name.trim().toLowerCase() === 'mode';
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
  const triggerText = () => (p.showTitle ? p.title + ': ' + displayLabel() : displayLabel());
  return (
    <Popover
      open={open()}
      onOpenChange={(e) => open.set(e.open)}
      placement="top"
      popupStyle={{ ...card, width: 260, maxHeight: 320, padding: 8, gap: 4 }}
      trigger={
        <View
          role="button"
          testID={p.id}
          accessibilityLabel={p.title + ': ' + p.current}
          style={{
            ...row,
            gap: 4,
            paddingHorizontal: 8,
            paddingVertical: 4,
            borderRadius: 7,
            backgroundColor: colors().hover,
          }}
        >
          <Text style={{ fontSize: 11, fontWeight: 600, color: colors().ink, numberOfLines: 1 }}>
            {triggerText()}
          </Text>
          <Icon name="chevronDown" size={12} />
        </View>
      }
    >
      <Scroll style={{ maxHeight: 280 }} contentStyle={{ gap: 2 }}>
        <Each of={p.items} key={(item) => item.id}>
          {(item) => (
            <Action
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
  let scroller: ScrollRef | undefined;
  const mention = signal(false),
    slashOpen = signal(false),
    planOpen = signal(true),
    editor = signal('VS Code'),
    merging = signal('');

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
            title: 'Worktree merged',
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
    <View style={{ flex: 1, minHeight: 0, gap: 7 }}>
      <If when={p.plan().length > 0}>
        <View
          testID="cli-plan-drawer"
          style={{
            padding: 8,
            gap: 5,
            borderRadius: 9,
            backgroundColor: colors().canvas,
            borderWidth: 1,
            borderColor: colors().line,
          }}
        >
          <View style={row}>
            <Action
              icon={planOpen() ? 'chevronDown' : 'chevronRight'}
              text={
                'Plan · ' +
                p.plan().filter((e) => e.status === 'completed').length +
                '/' +
                p.plan().length
              }
              on={() => planOpen.set(!planOpen())}
            />
          </View>
          <If when={planOpen()}>
            <View style={{ gap: 3, paddingLeft: 10 }}>
              <Each of={p.plan()} key="index">
                {(item) => (
                  <Text
                    style={{
                      fontSize: 12,
                      color:
                        item().status === 'completed'
                          ? colors().jade
                          : item().status === 'in_progress'
                            ? colors().amber
                            : colors().secondary,
                    }}
                  >
                    {(item().status === 'completed'
                      ? '✓ '
                      : item().status === 'in_progress'
                        ? '● '
                        : '○ ') + item().content}
                  </Text>
                )}
              </Each>
            </View>
          </If>
        </View>
      </If>

      <Scroll
        ref={(r) => {
          scroller = r;
        }}
        style={{ flex: 1 }}
      >
        <View
          style={{ gap: 14, padding: 6 }}
          onLayout={() => scroller?.scrollToEnd({ animated: false })}
        >
          <If when={p.loadingTranscript()}>
            <Text style={label}>Loading saved transcript…</Text>
          </If>
          <Each of={p.turns()}>
            {(turn) => (
              <View style={{ gap: 9 }}>
                <View
                  selectable
                  style={{ backgroundColor: colors().soft, borderRadius: 12, padding: 12 }}
                >
                  <Each of={turn().attachments}>
                    {(f) => (
                      <If when={source(f().block)} else={<Text style={label}>{f().name}</Text>}>
                        {(src) => (
                          <Image src={src()} style={{ width: 110, height: 72, borderRadius: 6 }} />
                        )}
                      </If>
                    )}
                  </Each>
                  <Text style={{ color: colors().ink }}>{turn().prompt}</Text>
                </View>
                <StreamMessage draft={turn().data()} completed={turn().done()} />
                <View style={wrap}>
                  <If when={Object.keys(turn().locations()).length}>
                    <Action
                      text={'IDE: ' + editor()}
                      on={() =>
                        editor.set(
                          editor() === 'VS Code' ? 'Cursor' : editor() === 'Cursor' ? 'Zed' : 'VS Code',
                        )
                      }
                    />
                  </If>
                  <Each of={Object.values(turn().locations()).flat()}>
                    {(location) => (
                      <Action
                        text={
                          location().line
                            ? leaf(location().path) + ':' + location().line
                            : 'Open ' + leaf(location().path)
                        }
                        on={() => s.openApp(p, editor().toLowerCase().replace(' ', ''), location())}
                      />
                    )}
                  </Each>
                </View>
                <Each of={turn().diffs()}>
                  {(diff) => (
                    <View
                      style={{
                        borderWidth: 1,
                        borderColor: colors().line,
                        borderRadius: 10,
                        overflow: 'hidden',
                      }}
                    >
                      <Text style={{ ...label, padding: 10 }}>{diff().path}</Text>
                      <Patch patch={diff().unified_diff} path={diff().path} />
                    </View>
                  )}
                </Each>
                <Each of={turn().savedPermissions()}>
                  {(perm) => (
                    <Text style={{ ...label, color: colors().jade }}>
                      {perm().title + ' · ' + perm().chosen_option_id + ' · ' + perm().decided_by}
                    </Text>
                  )}
                </Each>
              </View>
            )}
          </Each>
          <Each of={p.subagentReports()} key={(r) => r.child_session_id}>
            {(report) => (
              <View
                testID={'subagent-report-' + report().child_session_id}
                style={{
                  padding: 12,
                  gap: 6,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: colors().jade,
                  backgroundColor: colors().canvas,
                }}
              >
                <View style={row}>
                  <Text style={{ fontWeight: 700, color: colors().jade, fontSize: 13, flex: 1 }}>
                    {'Sub-agent Report · ' + report().agent + ' (' + report().status + ')'}
                  </Text>
                  <Text style={label}>{(report().duration_ms / 1000).toFixed(1) + 's'}</Text>
                </View>
                <If when={report().branch}>
                  <Text style={label}>{'Branch: ' + report().branch}</Text>
                </If>
                <If when={report().changed_files.length > 0}>
                  <Text style={label}>{'Changed: ' + report().changed_files.join(', ')}</Text>
                </If>
                <If when={report().summary_text}>
                  <View selectable>
                    <Text style={{ color: colors().ink, fontSize: 13 }}>{report().summary_text}</Text>
                  </View>
                </If>
                <View style={wrap}>
                  <If when={!p.closed() && report().child_session_id !== p.sessionId}>
                    <Action
                      text="Send report to parent agent"
                      active
                      on={() => forwardReport(report())}
                    />
                  </If>
                  <If when={report().worktree_path}>
                    <Action
                      text={
                        merging() === report().child_session_id ? 'Merging…' : 'Merge worktree'
                      }
                      disabled={merging() === report().child_session_id}
                      on={() => mergeReportWorktree(report())}
                    />
                  </If>
                </View>
              </View>
            )}
          </Each>
          <Each of={p.permissions().filter((q) => q.resolved)}>
            {(q) => (
              <Text style={{ ...label, color: colors().jade }}>{q().title + ' · ' + q().resolved}</Text>
            )}
          </Each>
        </View>
      </Scroll>

      <If when={p.pending.length > 0}>
        <Scroll style={{ maxHeight: '45%' }}>
          <Each of={p.pending} key={(q) => q.request_id}>
            {(q) => (
              <View
                style={{
                  padding: 12,
                  gap: 8,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: colors().amber,
                  backgroundColor: colors().card,
                }}
              >
                <Text style={{ fontWeight: 700, color: colors().amber }}>{q().title}</Text>
                <View selectable>
                  <Text style={{ color: colors().ink, fontSize: 13 }}>{q().detail}</Text>
                </View>
                <View style={wrap}>
                  <Each of={q().options}>
                    {(opt) => (
                      <Action
                        primary={opt().kind === 'allow_once'}
                        danger={opt().kind === 'deny'}
                        disabled={q().sending}
                        text={
                          { allow_once: 'Allow once', allow_session: 'Allow for session', deny: 'Deny' }[
                            opt().kind
                          ]
                        }
                        on={() => s.decide(p, q(), opt().id)}
                      />
                    )}
                  </Each>
                </View>
              </View>
            )}
          </Each>
        </Scroll>
      </If>

      <If when={showSlash() && matchingCommands().length > 0}>
        <Scroll
          style={{
            maxHeight: 140,
            borderWidth: 1,
            borderColor: colors().line,
            borderRadius: 10,
            backgroundColor: colors().canvas,
            padding: 4,
          }}
        >
          <Each of={matchingCommands()} key={(c) => c.name}>
            {(cmd) => (
              <Action
                text={'/' + cmd().name + (cmd().description ? ' · ' + cmd().description : '')}
                on={() => {
                  p.input.set('/' + cmd().name.replace(/^\//, '') + ' ');
                  slashOpen.set(false);
                }}
              />
            )}
          </Each>
        </Scroll>
      </If>

      <If when={!p.closed() || canResume()}>
        <View
          style={{
            ...card,
            padding: 10,
            gap: 6,
            borderRadius: 12,
            backgroundColor: colors().canvas,
          }}
        >
          <If when={p.attachments().length}>
            <View style={wrap}>
              <Each of={p.attachments()}>
                {(f, i) => (
                  <View style={row}>
                    <If when={f().block.type === 'image'}>
                      <Image
                        src={source(f().block)}
                        style={{ width: 34, height: 34, borderRadius: 6 }}
                      />
                    </If>
                    <Action
                      text={f().name}
                      icon="close"
                      on={() => p.attachments.update((list) => list.filter((_, k) => k !== i()))}
                    />
                  </View>
                )}
              </Each>
            </View>
          </If>

          <Input
            testID="acp-input"
            multiline
            submitBehavior="submit"
            value={p.input()}
            placeholder={
              canResume()
                ? 'Message to resume session…'
                : p.running() && isPi()
                  ? 'Steer or queue follow-up…'
                  : 'Message agent…'
            }
            onChange={(e) => p.input.set(e.value)}
            onSubmit={() => submit(p.running() && isPi() ? 'steer' : 'immediate')}
            style={{
              height: 48,
              paddingHorizontal: 6,
              paddingVertical: 4,
              fontSize: 14,
              color: colors().ink,
              placeholderColor: colors().secondary,
            }}
          />

          <View
            testID="cli-control-bar"
            style={{
              ...wrap,
              gap: 4,
              alignItems: 'center',
            }}
          >
            <If when={!p.closed()}>
              <Action compact icon="image" text="Attach Image" on={() => void attach(true)} />
              <Action compact icon="paperclip" text="Attach File" on={() => void attach(false)} />
              <If when={(state()?.slash_commands.length ?? 0) > 0}>
                <Action
                  text="/"
                  id="slash-commands-btn"
                  active={slashOpen()}
                  on={() => slashOpen.set(!slashOpen())}
                />
              </If>
              <Popover
                open={mention()}
                onOpenChange={(e) => mention.set(e.open)}
                placement="top"
                popupStyle={{ ...card, width: 310, maxHeight: 420 }}
                trigger={
                  <View
                    role="button"
                    testID="Mention file"
                    accessibilityLabel="Mention file"
                    style={{ padding: 6 }}
                  >
                    <Icon name="atSign" size={15} />
                  </View>
                }
              >
                <If when={mention()}>
                  <Browser studio={s} pane={p} mention close={() => mention.set(false)} />
                </If>
              </Popover>

              <If when={state() || p.driver()}>
                <Text
                  style={{
                    fontSize: 10,
                    fontWeight: 700,
                    color: isPi() ? '#E5A8FF' : colors().jade,
                    backgroundColor: colors().soft,
                    paddingHorizontal: 6,
                    paddingVertical: 3,
                    borderRadius: 5,
                  }}
                >
                  {isPi() ? 'Pi' : 'ACP'}
                </Text>
                <If when={(state()?.available_models.length ?? 0) > 0}>
                  <ChoiceMenu
                    id="cli-model-picker"
                    title="Model"
                    current={state()?.current_model || state()?.available_models[0]?.id || 'Auto'}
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
                    title="Thinking"
                    showTitle
                    current={state()?.thinking_level || 'default'}
                    items={(state()?.available_thinking_levels ?? []).map((lvl) => ({
                      id: lvl,
                      label: lvl,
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
                          title="Mode"
                          showTitle
                          current={cfg().current_value}
                          items={cfg().options.map((o) => ({
                            id: o.id,
                            label: o.name || o.id,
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
                    title="Mode"
                    showTitle
                    current={state()?.current_mode || state()?.available_modes[0]?.id || 'default'}
                    items={(state()?.available_modes ?? []).map((m) => ({
                      id: m.id,
                      label: m.name || m.id,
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
                  <Action text="Compact" disabled={p.running()} on={() => s.compact(p)} />
                </If>
              </If>
            </If>

            <View style={{ flex: 1 }} />

            <If when={!p.closed() && (state()?.context_percent != null || state()?.cost_usd != null)}>
              <View style={{ ...row, gap: 6, marginRight: 4 }}>
                <If when={state()?.context_percent != null}>
                  <View style={{ ...row, gap: 5 }}>
                    <Progress
                      value={Math.round(state()?.context_percent ?? 0)}
                      accessibilityLabel="Context window usage"
                      style={{ width: 42, height: 6 }}
                      trackStyle={{
                        height: 6,
                        borderRadius: 3,
                        backgroundColor: colors().hover,
                        overflow: 'hidden',
                      }}
                      indicatorStyle={{
                        height: 6,
                        borderRadius: 3,
                        backgroundColor:
                          (state()?.context_percent ?? 0) > 80 ? colors().amber : colors().jade,
                      }}
                    />
                    <Text style={{ fontSize: 11, fontWeight: 600, color: colors().secondary }}>
                      {'Ctx ' + Math.round(state()?.context_percent ?? 0) + '%'}
                    </Text>
                  </View>
                </If>
                <If when={state()?.cost_usd != null}>
                  <Text style={{ fontSize: 11, fontWeight: 600, color: colors().jade }}>
                    {'$' + (state()?.cost_usd ?? 0).toFixed(2)}
                  </Text>
                </If>
              </View>
            </If>

            <If
              when={canResume()}
              else={
                <If
                  when={p.running()}
                  else={<Action icon="send" text="Prompt" primary on={() => submit('immediate')} />}
                >
                  <If when={isPi()}>
                    <Action text="Steer" active on={() => submit('steer')} />
                    <Action text="Queue" on={() => submit('follow_up')} />
                  </If>
                  <Action text="Cancel" danger on={() => s.cancel(p)} />
                </If>
              }
            >
              <Action
                id="acp-resume-submit"
                icon="send"
                text={s.launching() ? 'Resuming…' : 'Resume'}
                primary
                disabled={s.launching()}
                on={() => {
                  if (p.input().trim()) submit('immediate');
                  else void s.resume(p).catch(s.fail);
                }}
              />
            </If>
          </View>
        </View>
      </If>
    </View>
  );
}
