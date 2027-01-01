import { Scroll, signal, Text, View } from 'nsh';
import { Input } from 'nsh/base';
import { colors } from '../theme';
import { t, tDecisionLabel } from '../i18n';
import type { Decision, PendingApprovalSummary } from '../types';
import type { Workspace } from '../workspace';
import { Action, SectionBlock, label, row, wrap } from '../components/kit';
import { Icon } from '../components/icons';
import { Patch } from '../components/StreamMessage';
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
    map.set(item.request_id, item.kind === 'native_agent'
      ? { ...item, source: 'native_agent', agentSessionId: item.session_id }
      : { ...item, source: 'remote' });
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
        title: `${pane.title()}: ${perm.title}`,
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
          await w.mobileDecision('native_agent', item.session_id, item.request_id, decisionKind, agent?.nodeId);
        } else {
          const choice =
            item.kind === 'ssh_auth'
              ? decisionKind === 'deny' ? '__cancel__' : sshSecrets()[item.request_id] ?? ''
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

  return (
    <View testID="mobile-page-inbox" style={{ flex: 1, minHeight: 0, backgroundColor: colors().canvas }}>
      <View
        style={{
          ...row,
          height: 48,
          paddingHorizontal: 16,
          borderBottomWidth: 1,
          borderColor: colors().line,
        }}
      >
        <Icon name="inbox" size={16} color={colors().jade} />
        <Text style={{ flex: 1, fontSize: 16, fontWeight: 700, color: colors().ink }}>
          {t('mobile.inboxTitle')}
        </Text>
        <Action
          size="xs"
          variant="subtle"
          icon="refresh"
          id="mobile-inbox-refresh"
          text={loading() ? t('common.loading') : t('common.refresh')}
          on={refresh}
        />
      </View>

      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 16, gap: 16, paddingBottom: 24 }}>
        <SectionBlock
          first
          title={t('mobile.pendingApprovals', { count: items().length })}
          gap={10}
        >
          <If when={!items().length}>
            <View style={{ paddingVertical: 20, gap: 6, alignItems: 'center' }}>
              <Icon name="shield" size={22} color={colors().jade} />
              <Text style={{ fontSize: 13.5, fontWeight: 600, color: colors().ink }}>
                {t('mobile.inboxClear')}
              </Text>
              <Text style={label}>
                {resolvedCount() > 0
                  ? t('mobile.resolvedCount', { count: resolvedCount() })
                  : t('mobile.inboxClearHint')}
              </Text>
            </View>
          </If>

          <Each of={items()} key={(item) => item.request_id}>
            {(item) => {
              const safeId = () => item().request_id.replace(/:/g, '-');
              const isSteerOpen = () => steerTargetId() === item().request_id;
              const isBusy = () => busyId() === item().request_id;
              return (
                <View
                  testID={'mobile-approval-card-' + safeId()}
                  style={{
                    paddingTop: 12,
                    borderTopWidth: 1,
                    borderColor: colors().line,
                    gap: 8,
                  }}
                >
                  <View style={{ ...row, gap: 6 }}>
                    <Text
                      style={{
                        fontSize: 10.5,
                        fontWeight: 700,
                        color: colors().amber,
                        backgroundColor: colors().amberSoft,
                        paddingHorizontal: 6,
                        paddingVertical: 2,
                        borderRadius: 5,
                      }}
                    >
                      {item().kind.toUpperCase()}
                    </Text>
                    <Text style={{ flex: 1, fontSize: 13.5, fontWeight: 600, color: colors().ink }}>
                      {item().title}
                    </Text>
                  </View>

                  <If
                    when={looksLikeDiff(item().detail)}
                    else={
                      <Text style={{ fontSize: 12.5, color: colors().secondary, lineHeight: 18 }}>
                        {item().detail}
                      </Text>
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
                        height: 36,
                        paddingHorizontal: 10,
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: colors().lineStrong,
                        backgroundColor: colors().subtle,
                        color: colors().ink,
                        placeholderColor: colors().muted,
                        fontSize: 13,
                      }}
                    />
                  </If>

                  <View style={wrap}>
                    <Action
                      primary
                      size="sm"
                      id={
                        item().source === 'native_agent' && item().agentSessionId
                          ? 'native-agent-allow-' + item().agentSessionId!.replace(/[^a-zA-Z0-9._-]+/g, '-')
                          : 'mobile-approve-once-' + safeId()
                      }
                      disabled={isBusy()}
                      text={
                        item().source === 'native_agent'
                          ? t('nativeAgent.allow')
                          : tDecisionLabel('Allow once')
                      }
                      on={() => decide(item(), 'allow_once')}
                    />
                    <Action
                      danger
                      size="sm"
                      id={
                        item().source === 'native_agent' && item().agentSessionId
                          ? 'native-agent-deny-' + item().agentSessionId!.replace(/[^a-zA-Z0-9._-]+/g, '-')
                          : 'mobile-approve-deny-' + safeId()
                      }
                      disabled={isBusy()}
                      text={
                        item().source === 'native_agent'
                          ? t('nativeAgent.deny')
                          : tDecisionLabel('Deny')
                      }
                      on={() => decide(item(), 'deny')}
                    />
                    <Action
                      size="sm"
                      variant="subtle"
                      id={'mobile-approve-steer-' + safeId()}
                      active={isSteerOpen()}
                      text={t('mobile.steerBtn')}
                      on={() => {
                        hapticSelection();
                        steerTargetId.set(isSteerOpen() ? '' : item().request_id);
                      }}
                    />
                  </View>

                  <If when={isSteerOpen()}>
                    <View style={{ ...row, gap: 6, paddingTop: 4 }}>
                      <Input
                        testID={'mobile-steer-input-' + safeId()}
                        value={steerText()}
                        placeholder={t('mobile.steerPlaceholder')}
                        onChange={(e) => steerText.set(e.value)}
                        onSubmit={() => sendSteer(item())}
                        style={{
                          flex: 1,
                          height: 34,
                          paddingHorizontal: 10,
                          borderRadius: 8,
                          borderWidth: 1,
                          borderColor: colors().focusRing,
                          backgroundColor: colors().subtle,
                          color: colors().ink,
                          placeholderColor: colors().muted,
                          fontSize: 12.5,
                        }}
                      />
                      <Action
                        primary
                        size="xs"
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
        </SectionBlock>

        <SectionBlock title={t('mobile.recentFeed')} gap={4}>
          <If when={!digestItems().length}>
            <Text style={{ ...label, paddingVertical: 10 }}>{t('mobile.feedEmpty')}</Text>
          </If>
          <Each of={digestItems()} key={(d) => d.id}>
            {(entry) => (
              <View
                style={{
                  paddingVertical: 10,
                  borderTopWidth: 1,
                  borderColor: colors().line,
                  gap: 3,
                }}
              >
                <View style={{ ...row, gap: 6 }}>
                  <Text style={{ fontSize: 10.5, color: colors().jade, fontWeight: 600 }}>
                    {entry().kind.toUpperCase()}
                  </Text>
                  <Text style={{ flex: 1, fontSize: 13, fontWeight: 600, color: colors().ink, numberOfLines: 1 }}>
                    {entry().title}
                  </Text>
                </View>
                <Text style={{ ...label, numberOfLines: 2 }}>{entry().detail}</Text>
              </View>
            )}
          </Each>
        </SectionBlock>
      </Scroll>
    </View>
  );
}
