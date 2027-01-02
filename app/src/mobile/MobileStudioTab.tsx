import { Scroll, signal, Text, View } from 'nsh';
import { colors } from '../theme';
import { t, tPaneStatus } from '../i18n';
import type { Pane } from '../studio';
import type { Workspace } from '../workspace';
import { Action, Field, Segments, label, row, wrap } from '../components/kit';
import { Icon, SessionIcon } from '../components/icons';
import { TerminalPane } from '../components/TerminalPane';
import { AcpAgentPane } from '../components/AcpAgentPane';
import { StatusDot } from '../design/Primitives';
import { EASE_OUT_QUINT, MOTION_FAST, PRESS_SCALE } from '../design/motion';
import { MobileSheetSurface } from './MobileSheetSurface';
import { MobileTerminalBar } from './MobileTerminalBar';
import { MobilePeekSheet } from './MobilePeekSheet';
import { MobileConnectGuideCard } from './MobileConnectGuideCard';
import { hapticImpact, hapticSelection } from './haptics';

function MobileNewSessionSheet(props: {
  w: Workspace;
  close: () => void;
  onLaunched: (pane: Pane) => void;
}) {
  const { w, close, onLaunched } = props;
  const kind = signal<'acp' | 'pty'>('pty');
  const nodeId = signal(
    w.activeMobileHost()?.node_id ?? w.activeNodeId() ?? w.nodes[0]?.node_id ?? '',
  );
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
    <MobileSheetSurface
      testID="mobile-new-session-sheet"
      title={t('mobile.newSessionTitle')}
      icon="terminal"
      closeId="mobile-new-session-close"
      maxHeight="85%"
      close={close}
    >
      <If when={error()}>
        <Text style={{ fontSize: 12.5, color: colors().danger }}>{error()}</Text>
      </If>

      <Scroll
        style={{ flexShrink: 1 }}
        keyboardShouldPersistTaps="handled"
        contentStyle={{ gap: 16, paddingBottom: 10 }}
      >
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
          <View style={{ gap: 8 }}>
            <Text style={label}>{t('bot.onlineMachines')}</Text>
            <View style={{ ...wrap, gap: 8 }}>
              <Each of={w.nodes} key={(n) => n.node_id}>
                {(n) => (
                  <Action
                    size="xs"
                    variant="subtle"
                    id={'mobile-node-chip-' + n().node_id.replace(/:/g, '-')}
                    active={nodeId() === n().node_id}
                    text={n().display_name}
                    on={() => {
                      nodeId.set(n().node_id);
                      w.mobileTargetNodeId.set(n().node_id);
                      if (n().agents[0]) agent.set(n().agents[0]);
                      else kind.set('pty');
                      if (n().allowed_roots[0]) cwd.set(n().allowed_roots[0]);
                    }}
                  />
                )}
              </Each>
            </View>
          </View>
        </If>

        <If when={kind() === 'acp'}>
          <View style={{ gap: 8 }}>
            <Text style={label}>{t('bot.cliAgent')}</Text>
            <View style={{ ...wrap, gap: 8 }}>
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
      </Scroll>
    </MobileSheetSurface>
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
    <View
      testID="mobile-page-studio"
      style={{
        flex: 1,
        minHeight: 0,
        backgroundColor: activePane()?.kind === 'pty' ? colors().terminalBg : colors().canvas,
      }}
    >
      <If
        when={activePane()}
        else={
          <View style={{ flex: 1, minHeight: 0 }}>
            {/* Clean spacious action row */}
            <View
              style={{
                ...row,
                paddingHorizontal: 20,
                paddingTop: 2,
                paddingBottom: 10,
                gap: 8,
              }}
            >
              <Text
                style={{
                  flex: 1,
                  fontSize: 12.5,
                  fontWeight: 500,
                  color: colors().muted,
                  fontVariant: ['tabular-nums'],
                }}
              >
                {`${w.studio.panes().length} ${t('mobile.tabStudio')}`}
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

            <Scroll
              style={{ flex: 1 }}
              contentStyle={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 32, gap: 12 }}
            >
              <If when={!w.studio.panes().length}>
                <If
                  when={!w.account() && !w.pairedMobileCred() && w.nodes.length === 0}
                  else={
                    <View
                      style={{
                        paddingVertical: 40,
                        paddingHorizontal: 24,
                        borderRadius: 16,
                        borderCurve: 'continuous',
                        backgroundColor: colors().card,
                        borderWidth: 1,
                        borderColor: colors().line,
                        alignItems: 'center',
                        gap: 12,
                      }}
                    >
                      <Icon name="terminal" size={24} color={colors().muted} />
                      <Text style={{ fontSize: 15, fontWeight: 600, color: colors().ink }}>
                        {t('mobile.noStudioSessions')}
                      </Text>
                      <Action
                        primary
                        size="sm"
                        icon="plus"
                        id="mobile-empty-new-session-btn"
                        text={t('mobile.newSessionTitle')}
                        on={() => newOpen.set(true)}
                      />
                    </View>
                  }
                >
                  <MobileConnectGuideCard w={w} />
                </If>
              </If>

              <Each of={w.studio.panes()} key={(p) => p.id}>
                {(p) => {
                  const statusTone = () =>
                    p().status === 'Needs Input'
                      ? 'pending'
                      : p().status === 'Running'
                        ? 'online'
                        : 'idle';
                  return (
                    <View
                      role="button"
                      testID={'mobile-studio-pane-' + p().id.replace(/:/g, '-')}
                      onPress={() => openPane(p())}
                      activeStyle={{ opacity: 0.72 }}
                      style={{
                        ...row,
                        paddingHorizontal: 16,
                        paddingVertical: 14,
                        borderRadius: 14,
                        borderCurve: 'continuous',
                        backgroundColor: colors().card,
                        borderWidth: 1,
                        borderColor: colors().line,
                        gap: 12,
                        cursor: 'pointer',
                      }}
                    >
                      <View
                        style={{
                          width: 36,
                          height: 36,
                          borderRadius: 10,
                          borderCurve: 'continuous',
                          backgroundColor: colors().subtle,
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexShrink: 0,
                        }}
                      >
                        <SessionIcon kind={p().kind} name={p().name} size={17} />
                      </View>
                      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                        <View style={{ ...row, gap: 7 }}>
                          <Text
                            style={{
                              fontSize: 14.5,
                              fontWeight: 600,
                              color: colors().ink,
                              numberOfLines: 1,
                            }}
                          >
                            {p().title()}
                          </Text>
                          <StatusDot tone={statusTone()} size={5.5} />
                          <Text
                            style={{
                              fontSize: 11.5,
                              color:
                                p().status === 'Needs Input' ? colors().amber : colors().muted,
                            }}
                          >
                            {tPaneStatus(p().closed() || p().status)}
                          </Text>
                        </View>
                        <Text style={{ fontSize: 12.5, color: colors().muted, numberOfLines: 1 }}>
                          {`${p().name} · ${p().cwd}`}
                        </Text>
                      </View>
                      <Icon name="chevronRight" size={15} color={colors().muted} />
                    </View>
                  );
                }}
              </Each>
            </Scroll>
          </View>
        }
      >
        {(pane) => {
          const isPty = () => pane().kind === 'pty';
          return (
            <View testID="mobile-studio-active" style={{ flex: 1, minHeight: 0 }}>
              {/* Slim 44px immersive active session bar */}
              <View
                style={{
                  ...row,
                  height: 44,
                  paddingHorizontal: 10,
                  backgroundColor: isPty() ? colors().terminalBg : colors().canvas,
                  borderBottomWidth: 1,
                  borderColor: colors().line,
                  gap: 8,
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
                <If
                  when={w.studio.panes().length > 1}
                  else={
                    <View style={{ ...row, flex: 1, minWidth: 0, gap: 7 }}>
                      <SessionIcon kind={pane().kind} name={pane().name} size={15} />
                      <Text
                        style={{
                          flex: 1,
                          fontSize: 13.5,
                          fontWeight: 600,
                          color: colors().ink,
                          numberOfLines: 1,
                        }}
                      >
                        {pane().title()}
                      </Text>
                    </View>
                  }
                >
                  <Scroll
                    horizontal
                    style={{ flex: 1, minWidth: 0 }}
                    contentStyle={{ ...row, gap: 5, paddingVertical: 4 }}
                  >
                    <Each of={w.studio.panes()} key={(item) => item.id}>
                      {(item) => {
                        const selected = () => item().id === pane().id;
                        return (
                          <View
                            role="button"
                            onPress={() => openPane(item())}
                            activeStyle={PRESS_SCALE}
                            style={{
                              ...row,
                              height: 28,
                              paddingHorizontal: 9,
                              borderRadius: 8,
                              borderCurve: 'continuous',
                              gap: 5,
                              backgroundColor: selected() ? colors().activeRow : 'transparent',
                              cursor: 'pointer',
                              transitionProperty: 'colors, opacity, transform',
                              transitionDuration: MOTION_FAST,
                              transitionTimingFunction: EASE_OUT_QUINT,
                            }}
                          >
                            <SessionIcon kind={item().kind} name={item().name} size={13} />
                            <Text
                              style={{
                                fontSize: 12.5,
                                fontWeight: selected() ? 600 : 400,
                                color: selected() ? colors().ink : colors().muted,
                                numberOfLines: 1,
                              }}
                            >
                              {item().title()}
                            </Text>
                          </View>
                        );
                      }}
                    </Each>
                  </Scroll>
                </If>
                <Action
                  size="xs"
                  variant="ghost"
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
                when={isPty()}
                else={
                  <View style={{ flex: 1, minHeight: 0 }}>
                    <AcpAgentPane studio={w.studio} pane={pane()} />
                  </View>
                }
              >
                <View style={{ flex: 1, minHeight: 0, backgroundColor: colors().terminalBg }}>
                  <View style={{ flex: 1, minHeight: 0 }}>
                    <TerminalPane studio={w.studio} pane={pane()} />
                  </View>
                  <MobileTerminalBar studio={w.studio} pane={pane()} />
                </View>
              </If>
            </View>
          );
        }}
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
