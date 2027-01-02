import { Scroll, signal, Text, View } from 'nsh';
import { Input } from 'nsh/base';
import { colors } from '../theme';
import { t, tDecisionLabel } from '../i18n';
import type { Decision, PendingApprovalSummary } from '../types';
import type { Workspace } from '../workspace';
import { Action, row } from '../components/kit';
import { Icon, type Glyph } from '../components/icons';
import { Patch } from '../components/StreamMessage';
import { parseApprovalDisplay, summarizeApprovalOneLine } from '../chat/CleanApprovalCard';
import { StatusDot } from '../design/Primitives';
import { EASE_OUT_QUINT, MOTION_FAST, PRESS_SCALE } from '../design/motion';
import { monoFont } from '../design/tokens';
import { MobileConnectGuideCard } from './MobileConnectGuideCard';
import { hapticImpact, hapticNotify, hapticSelection } from './haptics';

export type UnifiedApprovalItem = PendingApprovalSummary & {
  source: 'remote' | 'bot' | 'studio' | 'ssh' | 'native_agent';
  botId?: string;
  paneId?: string;
  agentSessionId?: string;
};

export function collectPendingApprovals(w: Workspace): UnifiedApprovalItem[] {
  const map = new Map<string, UnifiedApprovalItem>();

  for (const item of w.mobileApprovals()) {
    map.set(
      item.request_id,
      item.kind === 'native_agent'
        ? { ...item, source: 'native_agent', agentSessionId: item.session_id }
        : { ...item, source: 'remote' },
    );
  }

  for (const bot of w.bots()) {
    const app = bot.approval();
    if (!app) continue;
    const reqId = 'bot-' + bot.spec().id;
    if (map.has(reqId)) continue;
    const mappedOptions: Decision[] = app.options.map((o) => ({
      id: o.id,
      label: o.label,
      kind: o.id === 'deny' ? 'deny' : o.id.includes('session') ? 'allow_session' : 'allow_once',
    }));
    map.set(reqId, {
      kind: 'acp',
      session_id: bot.spec().id,
      request_id: reqId,
      title: `${bot.spec().name}: ${app.title}`,
      detail: app.patch || app.detail,
      options: mappedOptions,
      created_at_ms: Date.now(),
      source: 'bot',
      botId: bot.spec().id,
    });
  }

  for (const pane of w.studio.panes()) {
    for (const perm of pane.pending) {
      if (map.has(perm.request_id)) continue;
      map.set(perm.request_id, {
        kind: 'acp',
        session_id: perm.session_id,
        request_id: perm.request_id,
        title: `${pane.title()}: ${summarizeApprovalOneLine(perm.title, perm.detail)}`,
        detail: perm.detail,
        options: perm.options,
        created_at_ms: Date.now(),
        source: 'studio',
        paneId: pane.id,
      });
    }
  }

  const ssh = w.sshAuthPrompt();
  if (ssh && !map.has(ssh.prompt_id)) {
    map.set(ssh.prompt_id, {
      kind: 'ssh_auth',
      session_id: ssh.prompt_id,
      request_id: ssh.prompt_id,
      title: t('sshAuth.host', { host: ssh.host_id }),
      detail: ssh.prompt,
      options: [
        { id: 'once', label: 'Allow once', kind: 'allow_once' },
        { id: 'deny', label: 'Deny', kind: 'deny' },
      ],
      created_at_ms: Date.now(),
      source: 'ssh',
    });
  }

  for (const ag of w.agentStates()) {
    if (ag.state !== 'waiting_approval') continue;
    const reqId = ag.agent_session_id;
    if (map.has(reqId)) continue;
    map.set(reqId, {
      kind: 'native_agent',
      session_id: ag.agent_session_id,
      request_id: reqId,
      title: `${ag.agent} · ${t('nativeAgent.waitingApproval')}`,
      detail: ag.prompt_excerpt || ag.cwd,
      options: [
        { id: 'allow_once', label: 'Allow once', kind: 'allow_once' },
        { id: 'deny', label: 'Deny', kind: 'deny' },
      ],
      created_at_ms: ag.updated_at_ms,
      source: 'native_agent',
      agentSessionId: ag.agent_session_id,
    });
  }

  return [...map.values()];
}

function looksLikeDiff(detail: string): boolean {
  return detail.includes('@@ ') || (detail.includes('--- ') && detail.includes('+++ '));
}

function findOptionId(options: Decision[], kind: 'allow_once' | 'deny'): string {
  const matched = options.find((o) => o.kind === kind);
  if (matched) return matched.id;
  return kind === 'allow_once' ? 'once' : 'deny';
}

function approvalGlyph(item: UnifiedApprovalItem, hasCommand: boolean): Glyph {
  if (item.kind === 'ssh_auth' || item.source === 'ssh') return 'key';
  if (looksLikeDiff(item.detail)) return 'fileText';
  if (hasCommand || item.kind === 'native_agent') return 'terminal';
  return 'shield';
}

export function MobileInboxTab(props: { w: Workspace }) {
  const { w } = props;
  const loading = signal(false);
  const busyId = signal('');
  const steerTargetId = signal('');
  const steerText = signal('');
  const sshSecrets = signal<Record<string, string>>({});
  const resolvedCount = signal(0);

  const refresh = () => {
    loading.set(true);
    void w.refreshPendingApprovals().finally(() => loading.set(false));
  };
  queueMicrotask(() => refresh());

  const items = () => collectPendingApprovals(w);

  const decide = (item: UnifiedApprovalItem, decisionKind: 'allow_once' | 'deny') => {
    if (busyId() === item.request_id) return;
    busyId.set(item.request_id);
    const choiceId = findOptionId(item.options, decisionKind);

    void (async () => {
      try {
        if (item.source === 'ssh') {
          const secret = sshSecrets()[item.request_id] ?? '';
          w.replySshAuth(decisionKind === 'deny' ? null : secret);
        } else if (item.source === 'bot' && item.botId) {
          const bot = w.bots().find((b) => b.spec().id === item.botId);
          bot?.approval()?.answer(choiceId);
        } else if (item.source === 'studio' && item.paneId) {
          const pane = w.studio.panes().find((p) => p.id === item.paneId);
          const req = pane?.pending.find((r) => r.request_id === item.request_id);
          if (pane && req) w.studio.decide(pane, req, choiceId);
        } else if (item.source === 'native_agent' && item.agentSessionId) {
          const agent = w.agentStates().find((a) => a.agent_session_id === item.agentSessionId);
          await w.mobileDecision(
            'native_agent',
            item.session_id,
            item.request_id,
            decisionKind,
            agent?.nodeId,
          );
        } else {
          const choice =
            item.kind === 'ssh_auth'
              ? decisionKind === 'deny'
                ? '__cancel__'
                : sshSecrets()[item.request_id] ?? ''
              : choiceId;
          await w.mobileDecision(item.kind, item.session_id, item.request_id, choice);
        }
        resolvedCount.update((n) => n + 1);
        hapticNotify(decisionKind === 'deny' ? 'warning' : 'success');
      } catch (e) {
        hapticNotify('error');
        w.fail(e);
      } finally {
        busyId.set('');
      }
    })();
  };

  const sendSteer = (item: UnifiedApprovalItem) => {
    const text = steerText().trim();
    if (!text) return;
    hapticImpact('medium');
    const matchingPane =
      w.studio.panes().find((p) => p.sessionId === item.session_id || p.id === item.paneId) ??
      w.studio.panes().find((p) => p.kind === 'acp' && !p.closed());
    if (matchingPane) {
      void w.studio.prompt(matchingPane, text, 'steer').catch(w.studio.fail);
    } else {
      const bot =
        (item.botId ? w.bots().find((b) => b.spec().id === item.botId) : null) ??
        w.selected() ??
        w.bots()[0];
      if (bot) {
        if (bot.running()) bot.enqueuePrompt(text, 'steer');
        else {
          bot.prompt.set(text);
          bot.send();
        }
      }
    }
    steerText.set('');
    steerTargetId.set('');
    w.pushToast({ title: t('mobile.steerSent'), detail: text, tone: 'success' });
  };

  const digestItems = () => {
    const list: { id: string; title: string; detail: string; kind: string }[] = [];
    for (const n of w.notifications().slice(0, 8)) {
      list.push({ id: n.id, title: n.title, detail: n.detail, kind: n.kind });
    }
    for (const pane of w.studio.panes().slice(0, 4)) {
      const lastTurn = pane.turns().at(-1);
      if (lastTurn && lastTurn.done()) {
        list.push({
          id: 'pane-' + pane.id,
          title: pane.title(),
          detail: lastTurn.data().text.slice(0, 120) || t('status.idle'),
          kind: pane.kind,
        });
      }
    }
    for (const bot of w.bots().slice(0, 4)) {
      if (bot.snippet()) {
        list.push({
          id: 'bot-' + bot.spec().id,
          title: bot.spec().name,
          detail: bot.snippet().slice(0, 120),
          kind: 'bot',
        });
      }
    }
    return list.slice(0, 10);
  };

  const hostName = () => w.activeMobileHost()?.display_name || w.pairedMobileCred()?.node_display_name || '';

  return (
    <View testID="mobile-page-inbox" style={{ flex: 1, minHeight: 0, backgroundColor: colors().canvas }}>
      <Scroll
        style={{ flex: 1 }}
        contentStyle={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 32, gap: 20 }}
      >
        {/* Quiet summary & refresh bar */}
        <View style={{ ...row, justifyContent: 'space-between', paddingHorizontal: 2 }}>
          <Text
            style={{
              fontSize: 12.5,
              fontWeight: 600,
              color: colors().muted,
              fontVariant: ['tabular-nums'],
            }}
          >
            {t('mobile.pendingApprovals', { count: items().length })}
          </Text>
          <View
            role="button"
            testID="mobile-inbox-refresh"
            accessibilityLabel={loading() ? t('common.loading') : t('common.refresh')}
            onPress={refresh}
            activeStyle={PRESS_SCALE}
            style={{
              width: 32,
              height: 32,
              borderRadius: 8,
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
            }}
          >
            <Icon name="refresh" size={15} color={loading() ? colors().ink : colors().secondary} />
          </View>
        </View>

        <View style={{ gap: 14 }}>
          <If when={!items().length}>
            <If
              when={!w.account() && !w.pairedMobileCred() && w.nodes.length === 0}
              else={
                <View
                  style={{
                    paddingVertical: 38,
                    paddingHorizontal: 24,
                    borderRadius: 16,
                    borderCurve: 'continuous',
                    backgroundColor: colors().card,
                    borderWidth: 1,
                    borderColor: colors().line,
                    gap: 10,
                    alignItems: 'center',
                  }}
                >
                  <Icon name="shield" size={24} color={colors().muted} />
                  <Text style={{ fontSize: 15, fontWeight: 600, color: colors().ink }}>
                    {t('mobile.inboxClear')}
                  </Text>
                  <Text
                    style={{
                      fontSize: 12.5,
                      color: colors().muted,
                      textAlign: 'center',
                      lineHeight: 19,
                    }}
                  >
                    {resolvedCount() > 0
                      ? t('mobile.resolvedCount', { count: resolvedCount() })
                      : t('mobile.inboxClearHint')}
                  </Text>
                </View>
              }
            >
              <MobileConnectGuideCard w={w} />
            </If>
          </If>

          <Each of={items()} key={(item) => item.request_id}>
            {(item) => {
              const safeId = () => item().request_id.replace(/:/g, '-');
              const isSteerOpen = () => steerTargetId() === item().request_id;
              const isBusy = () => busyId() === item().request_id;
              const parsed = () => parseApprovalDisplay(item().title, item().detail);
              const allowId = () =>
                item().source === 'native_agent' && item().agentSessionId
                  ? 'native-agent-allow-' +
                    item().agentSessionId!.replace(/[^a-zA-Z0-9._-]+/g, '-')
                  : 'mobile-approve-once-' + safeId();
              const denyId = () =>
                item().source === 'native_agent' && item().agentSessionId
                  ? 'native-agent-deny-' +
                    item().agentSessionId!.replace(/[^a-zA-Z0-9._-]+/g, '-')
                  : 'mobile-approve-deny-' + safeId();
              const allowLabel = () =>
                item().source === 'native_agent'
                  ? t('nativeAgent.allow')
                  : tDecisionLabel('Allow once');
              const denyLabel = () =>
                item().source === 'native_agent'
                  ? t('nativeAgent.deny')
                  : tDecisionLabel('Deny');
              const subtitle = () => {
                const p = parsed();
                const parts: string[] = [];
                if (hostName()) parts.push(hostName());
                if (p.targetPath) parts.push(p.targetPath);
                else if (item().source === 'ssh') parts.push('SSH');
                else if (item().source === 'native_agent') parts.push('Agent');
                else if (item().source === 'studio') parts.push('Studio');
                else if (item().source === 'bot') parts.push('Bot');
                return parts.join(' · ');
              };

              return (
                <View
                  testID={'mobile-approval-card-' + safeId()}
                  style={{
                    padding: 18,
                    borderRadius: 16,
                    borderCurve: 'continuous',
                    backgroundColor: colors().card,
                    borderWidth: 1,
                    borderColor: colors().line,
                    gap: 14,
                  }}
                >
                  <View style={{ ...row, gap: 12 }}>
                    <View
                      style={{
                        width: 34,
                        height: 34,
                        borderRadius: 10,
                        borderCurve: 'continuous',
                        backgroundColor: colors().subtle,
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <Icon
                        name={approvalGlyph(item(), Boolean(parsed().command))}
                        size={15.5}
                        color={colors().secondary}
                      />
                    </View>
                    <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                      <Text
                        style={{
                          fontSize: 14.5,
                          fontWeight: 600,
                          color: colors().ink,
                          numberOfLines: 1,
                        }}
                      >
                        {parsed().heading}
                      </Text>
                      <If when={subtitle()}>
                        <Text
                          style={{
                            fontSize: 12,
                            color: colors().muted,
                            numberOfLines: 1,
                          }}
                        >
                          {subtitle()}
                        </Text>
                      </If>
                    </View>
                    <StatusDot tone="pending" size={6} />
                  </View>

                  <If
                    when={looksLikeDiff(item().detail)}
                    else={
                      <If
                        when={parsed().command}
                        else={
                          <If when={parsed().targetPath || parsed().note}>
                            <Text style={{ fontSize: 12.5, color: colors().muted, lineHeight: 19 }}>
                              {parsed().targetPath || parsed().note}
                            </Text>
                          </If>
                        }
                      >
                        <View
                          style={{
                            backgroundColor: colors().codeBg,
                            borderRadius: 12,
                            borderCurve: 'continuous',
                            overflow: 'hidden',
                          }}
                        >
                          <Scroll
                            style={{ maxHeight: 128 }}
                            contentStyle={{
                              paddingHorizontal: 13,
                              paddingVertical: 11,
                              flexDirection: 'row',
                              alignItems: 'flex-start',
                              gap: 7,
                            }}
                          >
                            <Text
                              style={{
                                fontFamily: monoFont(),
                                fontSize: 12,
                                lineHeight: 18,
                                color: colors().muted,
                              }}
                            >
                              $
                            </Text>
                            <Text
                              style={{
                                flex: 1,
                                fontFamily: monoFont(),
                                fontSize: 12,
                                lineHeight: 18,
                                color: colors().secondary,
                              }}
                            >
                              {parsed().command}
                            </Text>
                          </Scroll>
                        </View>
                      </If>
                    }
                  >
                    <Patch patch={item().detail} />
                  </If>

                  <If when={item().kind === 'ssh_auth'}>
                    <Input
                      testID={'mobile-ssh-input-' + safeId()}
                      masked
                      placeholder={t('sshAuth.placeholder')}
                      value={sshSecrets()[item().request_id] ?? ''}
                      onChange={(e) =>
                        sshSecrets.update((cur) => ({ ...cur, [item().request_id]: e.value }))
                      }
                      style={{
                        height: 40,
                        paddingHorizontal: 12,
                        borderRadius: 11,
                        borderCurve: 'continuous',
                        borderWidth: 1,
                        borderColor: colors().lineStrong,
                        backgroundColor: colors().subtle,
                        color: colors().ink,
                        placeholderColor: colors().muted,
                        fontSize: 13.5,
                      }}
                    />
                  </If>

                  {/* Spacious balanced action row: Deny | Primary Allow (flex: 1) | Steer */}
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <View
                      role="button"
                      testID={denyId()}
                      accessibilityLabel={denyLabel()}
                      disabled={isBusy()}
                      onPress={() => {
                        if (!isBusy()) decide(item(), 'deny');
                      }}
                      hoverStyle={{ backgroundColor: colors().dangerSoft }}
                      activeStyle={PRESS_SCALE}
                      style={{
                        height: 38,
                        paddingHorizontal: 15,
                        borderRadius: 11,
                        borderCurve: 'continuous',
                        backgroundColor: colors().subtle,
                        alignItems: 'center',
                        justifyContent: 'center',
                        opacity: isBusy() ? 0.5 : 1,
                        cursor: 'pointer',
                        transitionProperty: 'colors, opacity, transform',
                        transitionDuration: MOTION_FAST,
                        transitionTimingFunction: EASE_OUT_QUINT,
                      }}
                    >
                      <Text style={{ fontSize: 13, fontWeight: 500, color: colors().secondary }}>
                        {denyLabel()}
                      </Text>
                    </View>

                    <View
                      role="button"
                      testID={allowId()}
                      accessibilityLabel={allowLabel()}
                      disabled={isBusy()}
                      onPress={() => {
                        if (!isBusy()) decide(item(), 'allow_once');
                      }}
                      hoverStyle={{ backgroundColor: colors().accentHover }}
                      activeStyle={PRESS_SCALE}
                      style={{
                        flex: 1,
                        height: 38,
                        paddingHorizontal: 16,
                        borderRadius: 11,
                        borderCurve: 'continuous',
                        backgroundColor: colors().accent,
                        alignItems: 'center',
                        justifyContent: 'center',
                        opacity: isBusy() ? 0.5 : 1,
                        cursor: 'pointer',
                        transitionProperty: 'colors, opacity, transform',
                        transitionDuration: MOTION_FAST,
                        transitionTimingFunction: EASE_OUT_QUINT,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 13,
                          fontWeight: 600,
                          color: colors().onAccent,
                          numberOfLines: 1,
                        }}
                      >
                        {allowLabel()}
                      </Text>
                    </View>

                    <View
                      role="button"
                      testID={'mobile-approve-steer-' + safeId()}
                      accessibilityLabel={t('mobile.steerBtn')}
                      onPress={() => {
                        hapticSelection();
                        steerTargetId.set(isSteerOpen() ? '' : item().request_id);
                      }}
                      activeStyle={PRESS_SCALE}
                      style={{
                        height: 38,
                        paddingHorizontal: 14,
                        borderRadius: 11,
                        borderCurve: 'continuous',
                        backgroundColor: isSteerOpen() ? colors().activeRow : colors().subtle,
                        alignItems: 'center',
                        justifyContent: 'center',
                        cursor: 'pointer',
                        transitionProperty: 'colors, opacity, transform',
                        transitionDuration: MOTION_FAST,
                        transitionTimingFunction: EASE_OUT_QUINT,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 13,
                          fontWeight: isSteerOpen() ? 600 : 500,
                          color: isSteerOpen() ? colors().ink : colors().secondary,
                        }}
                      >
                        {t('mobile.steerBtn')}
                      </Text>
                    </View>
                  </View>

                  <If when={isSteerOpen()}>
                    <View style={{ ...row, gap: 8, paddingTop: 2 }}>
                      <Input
                        testID={'mobile-steer-input-' + safeId()}
                        value={steerText()}
                        placeholder={t('mobile.steerPlaceholder')}
                        onChange={(e) => steerText.set(e.value)}
                        onSubmit={() => sendSteer(item())}
                        style={{
                          flex: 1,
                          height: 38,
                          paddingHorizontal: 12,
                          borderRadius: 10,
                          borderCurve: 'continuous',
                          borderWidth: 1,
                          borderColor: colors().lineStrong,
                          backgroundColor: colors().subtle,
                          color: colors().ink,
                          placeholderColor: colors().muted,
                          fontSize: 13,
                        }}
                      />
                      <Action
                        primary
                        size="sm"
                        id={'mobile-steer-send-' + safeId()}
                        text={t('composer.send')}
                        on={() => sendSteer(item())}
                      />
                    </View>
                  </If>
                </View>
              );
            }}
          </Each>
        </View>

        {/* Quiet recent activity feed — hidden completely when empty */}
        <If when={digestItems().length > 0}>
          <View style={{ gap: 10 }}>
            <Text
              style={{
                fontSize: 12.5,
                fontWeight: 600,
                color: colors().muted,
                paddingHorizontal: 2,
              }}
            >
              {t('mobile.recentFeed')}
            </Text>
            <View
              style={{
                borderRadius: 16,
                borderCurve: 'continuous',
                backgroundColor: colors().card,
                borderWidth: 1,
                borderColor: colors().line,
                paddingHorizontal: 16,
              }}
            >
              <Each of={digestItems()} key={(d) => d.id}>
                {(entry, idx) => (
                  <View
                    style={{
                      paddingVertical: 13,
                      borderTopWidth: idx() > 0 ? 1 : 0,
                      borderColor: colors().line,
                      gap: 4,
                    }}
                  >
                    <View style={{ ...row, gap: 8 }}>
                      <StatusDot
                        tone={entry().kind === 'pty' || entry().kind === 'acp' ? 'agent' : 'online'}
                        size={5.5}
                      />
                      <Text
                        style={{
                          flex: 1,
                          fontSize: 13.5,
                          fontWeight: 600,
                          color: colors().ink,
                          numberOfLines: 1,
                        }}
                      >
                        {entry().title}
                      </Text>
                    </View>
                    <Text
                      style={{
                        fontSize: 12.5,
                        color: colors().muted,
                        lineHeight: 18,
                        paddingLeft: 13.5,
                        numberOfLines: 2,
                      }}
                    >
                      {entry().detail}
                    </Text>
                  </View>
                )}
              </Each>
            </View>
          </View>
        </If>
      </Scroll>
    </View>
  );
}
