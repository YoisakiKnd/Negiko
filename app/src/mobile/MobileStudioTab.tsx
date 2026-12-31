import { Overlay, Scroll, signal, Text, View } from 'nsh';
import { colors } from '../theme';
import { t, tPaneStatus } from '../i18n';
import type { Pane } from '../studio';
import type { Workspace } from '../workspace';
import { Action, Field, Segments, label, row, wrap } from '../components/kit';
import { Icon, SessionIcon } from '../components/icons';
import { TerminalPane } from '../components/TerminalPane';
import { AcpAgentPane } from '../components/AcpAgentPane';
import { MobileTerminalBar } from './MobileTerminalBar';
import { MobilePeekSheet } from './MobilePeekSheet';
import { hapticImpact, hapticSelection } from './haptics';

function MobileNewSessionSheet(props: {
  w: Workspace;
  close: () => void;
  onLaunched: (pane: Pane) => void;
}) {
  const { w, close, onLaunched } = props;
  const kind = signal<'acp' | 'pty'>('pty');
  const nodeId = signal(w.activeMobileHost()?.node_id ?? w.activeNodeId() ?? w.nodes[0]?.node_id ?? '');
  const node = () => w.nodes.find((n) => n.node_id === nodeId()) ?? w.nodes[0];
  const agent = signal(node()?.agents[0] ?? 'codex');
  const cwd = signal(node()?.allowed_roots[0] ?? '/work');
  const shell = signal('');
  const error = signal('');

  const launch = () => {
    error.set('');
    const targetNode = nodeId() || node()?.node_id;
    if (!targetNode) {
      error.set(t('bot.noMachineOnline'));
      return;
    }
    hapticImpact('medium');
    void w.studio
      .launch(
        kind(),
        targetNode,
        cwd().trim() || node()?.allowed_roots[0] || '/work',
        kind() === 'acp' ? agent() : shell(),
      )
      .then(() => {
        const latest = w.studio.focused() ?? w.studio.panes()[0];
        if (latest) onLaunched(latest);
        close();
      })
      .catch((e) => error.set(e instanceof Error ? e.message : String(e)));
  };

  return (
    <Overlay
      onCancel={close}
      style={{
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        backgroundColor: '#00000099',
        backdropFilter: 'blur(6px)',
        justifyContent: 'flex-end',
      }}
    >
      <View
        testID="mobile-new-session-sheet"
        style={{
          width: '100%',
          maxHeight: '85%',
          backgroundColor: colors().canvas,
          borderTopLeftRadius: 16,
          borderTopRightRadius: 16,
          borderTopWidth: 1,
          borderColor: colors().lineStrong,
          paddingHorizontal: 16,
          paddingTop: 14,
          paddingBottom: 20,
          gap: 12,
        }}
      >
        <View style={{ ...row, paddingBottom: 8, borderBottomWidth: 1, borderColor: colors().line }}>
          <Icon name="terminal" size={16} color={colors().jade} />
          <Text style={{ flex: 1, fontSize: 15, fontWeight: 700, color: colors().ink }}>
            {t('mobile.newSessionTitle')}
          </Text>
          <Action size="xs" icon="close" id="mobile-new-session-close" text={t('common.close')} on={close} />
        </View>

        <If when={error()}>
          <Text style={{ fontSize: 12, color: colors().danger }}>{error()}</Text>
        </If>

        <If when={node()?.agents.length}>
          <Segments
            items={['pty', 'acp']}
            labels={{ pty: t('mobile.sessionPty'), acp: t('mobile.sessionAcp') }}
            testIDs={{ pty: 'mobile-launch-kind-pty', acp: 'mobile-launch-kind-acp' }}
            value={kind()}
            set={(v) => kind.set(v as 'acp' | 'pty')}
          />
        </If>

        <If when={w.nodes.length > 0}>
          <View style={{ gap: 6 }}>
            <Text style={label}>{t('bot.onlineMachines')}</Text>
            <View style={wrap}>
              <Each of={w.nodes} key={(n) => n.node_id}>
                {(n) => {
                  const icon = () =>
                    n().is_cloud_workspace || n().node_id === 'cloud-server' ? '☁️ ' : '💻 ';
                  return (
                    <Action
                      size="xs"
                      variant="subtle"
                      id={'mobile-node-chip-' + n().node_id.replace(/:/g, '-')}
                      active={nodeId() === n().node_id}
                      text={icon() + n().display_name}
                      on={() => {
                        nodeId.set(n().node_id);
                        w.mobileTargetNodeId.set(n().node_id);
                        if (n().agents[0]) agent.set(n().agents[0]);
                        else kind.set('pty');
                        if (n().allowed_roots[0]) cwd.set(n().allowed_roots[0]);
                      }}
                    />
                  );
                }}
              </Each>
            </View>
          </View>
        </If>

        <If when={kind() === 'acp'}>
          <View style={{ gap: 6 }}>
            <Text style={label}>{t('bot.cliAgent')}</Text>
            <View style={wrap}>
              <Each of={node()?.agents ?? ['codex']}>
                {(a) => (
                  <Action
                    size="xs"
                    variant="subtle"
                    id={'mobile-agent-' + a().replace(/:/g, '-')}
                    active={agent() === a()}
                    text={a()}
                    on={() => agent.set(a())}
                  />
                )}
              </Each>
            </View>
          </View>
        </If>

        <Field
          id="mobile-session-cwd"
          title={t('mobile.sessionCwd')}
          value={cwd}
          placeholder="/work"
        />

        <If when={kind() === 'pty'}>
          <Field
            id="mobile-session-shell"
            title={t('mobile.sessionShell')}
            value={shell}
            placeholder="/bin/zsh"
          />
        </If>

        <Action
          primary
          id="mobile-launch-session-confirm"
          disabled={w.studio.launching()}
          text={w.studio.launching() ? t('common.loading') : t('mobile.launchSession')}
          on={launch}
        />
      </View>
    </Overlay>
  );
}

export function MobileStudioTab(props: { w: Workspace }) {
  const { w } = props;
  const newOpen = signal(false);
  const peekOpen = signal(false);

  const activePane = (): Pane | null => {
    const targetId = w.mobileStudioPaneId();
    if (!targetId) return null;
    return w.studio.panes().find((p) => p.id === targetId) ?? null;
  };

  const openPane = (pane: Pane) => {
    hapticSelection();
    w.studio.focus(pane);
    w.mobileStudioPaneId.set(pane.id);
  };

  return (
    <View testID="mobile-page-studio" style={{ flex: 1, minHeight: 0, backgroundColor: colors().canvas }}>
      <If
        when={activePane()}
        else={
          <View style={{ flex: 1, minHeight: 0 }}>
            <View
              style={{
                ...row,
                height: 48,
                paddingHorizontal: 14,
                borderBottomWidth: 1,
                borderColor: colors().line,
                gap: 6,
              }}
            >
              <Icon name="studio" size={16} color={colors().jade} />
              <Text style={{ flex: 1, fontSize: 16, fontWeight: 700, color: colors().ink }}>
                {t('mobile.tabStudio')}
              </Text>
              <Action
                size="xs"
                variant="subtle"
                icon="eye"
                id="mobile-remote-peek-btn"
                text={t('mobile.remotePeek')}
                on={() => {
                  hapticSelection();
                  peekOpen.set(true);
                }}
              />
              <Action
                size="xs"
                primary
                icon="plus"
                id="mobile-new-session-btn"
                text={t('mobile.newSessionShort')}
                on={() => newOpen.set(true)}
              />
            </View>

            <Scroll style={{ flex: 1 }} contentStyle={{ paddingHorizontal: 16, paddingBottom: 20 }}>
              <If when={!w.studio.panes().length}>
                <View style={{ paddingVertical: 40, alignItems: 'center', gap: 10 }}>
                  <Icon name="terminal" size={26} color={colors().jade} />
                  <Text style={{ fontSize: 14.5, fontWeight: 600, color: colors().ink }}>
                    {t('mobile.noStudioSessions')}
                  </Text>
                  <Action
                    primary
                    icon="plus"
                    id="mobile-empty-new-session-btn"
                    text={t('mobile.newSessionTitle')}
                    on={() => newOpen.set(true)}
                  />
                </View>
              </If>

              <Each of={w.studio.panes()} key={(p) => p.id}>
                {(p) => (
                  <View
                    role="button"
                    testID={'mobile-studio-pane-' + p().id.replace(/:/g, '-')}
                    onPress={() => openPane(p())}
                    style={{
                      ...row,
                      paddingVertical: 12,
                      borderBottomWidth: 1,
                      borderColor: colors().line,
                      gap: 10,
                      cursor: 'pointer',
                    }}
                  >
                    <SessionIcon kind={p().kind} name={p().name} size={18} />
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <View style={{ ...row, gap: 6 }}>
                        <Text style={{ fontSize: 14, fontWeight: 600, color: colors().ink, numberOfLines: 1 }}>
                          {p().title()}
                        </Text>
                        <Text
                          style={{
                            fontSize: 10.5,
                            fontWeight: 600,
                            color:
                              p().status === 'Needs Input'
                                ? colors().amber
                                : p().status === 'Running'
                                  ? colors().jade
                                  : colors().muted,
                          }}
                        >
                          {tPaneStatus(p().closed() || p().status)}
                        </Text>
                      </View>
                      <Text style={{ ...label, numberOfLines: 1 }}>
                        {`${p().name} · ${p().cwd}`}
                      </Text>
                    </View>
                    <Icon name="chevronRight" size={14} color={colors().muted} />
                  </View>
                )}
              </Each>
            </Scroll>
          </View>
        }
      >
        {(pane) => (
          <View testID="mobile-studio-active" style={{ flex: 1, minHeight: 0 }}>
            <View
              style={{
                ...row,
                height: 46,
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
                id="mobile-studio-back"
                text={t('mobile.back')}
                on={() => {
                  hapticSelection();
                  w.mobileStudioPaneId.set(null);
                }}
              />
              <SessionIcon kind={pane().kind} name={pane().name} size={15} />
              <Text
                style={{
                  flex: 1,
                  fontSize: 13.5,
                  fontWeight: 700,
                  color: colors().ink,
                  numberOfLines: 1,
                }}
              >
                {pane().title()}
              </Text>
              <Action
                size="xs"
                variant="subtle"
                icon="eye"
                id="mobile-remote-peek-btn"
                text={t('mobile.remotePeek')}
                on={() => {
                  hapticSelection();
                  peekOpen.set(true);
                }}
              />
            </View>

            <If
              when={pane().kind === 'pty'}
              else={
                <View style={{ flex: 1, minHeight: 0 }}>
                  <AcpAgentPane studio={w.studio} pane={pane()} />
                </View>
              }
            >
              <View style={{ flex: 1, minHeight: 0 }}>
                <View style={{ flex: 1, minHeight: 0 }}>
                  <TerminalPane studio={w.studio} pane={pane()} />
                </View>
                <MobileTerminalBar studio={w.studio} pane={pane()} />
              </View>
            </If>
          </View>
        )}
      </If>

      <If when={newOpen()}>
        <MobileNewSessionSheet
          w={w}
          close={() => newOpen.set(false)}
          onLaunched={(pane) => {
            w.studio.focus(pane);
            w.mobileStudioPaneId.set(pane.id);
          }}
        />
      </If>

      <If when={peekOpen()}>
        <MobilePeekSheet w={w} close={() => peekOpen.set(false)} />
      </If>
    </View>
  );
}
