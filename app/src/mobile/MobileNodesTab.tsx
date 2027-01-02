import { Clipboard, effect, linkedSignal, Scroll, signal, Text, View, type JSX } from 'nsh';
import { THEMES, applyThemePreset, colors, themePresetId } from '../theme';
import { appLocale, setAppLocale, t } from '../i18n';
import type { ActivePortInfo, MonitorData, NodeInfo } from '../types';
import type { Workspace } from '../workspace';
import { Action, Field, Flag, label, row, wrap } from '../components/kit';
import { Icon } from '../components/icons';
import { FluidReveal, StatusDot } from '../design/Primitives';
import { PRESS_SCALE } from '../design/motion';
import { monoFont } from '../design/tokens';
import { MobileSheetSurface } from './MobileSheetSurface';
import { MobilePairingSheet } from './MobilePairingSheet';
import { hapticImpact, hapticNotify, hapticSelection } from './haptics';

function gb(bytes: number): string {
  return (bytes / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
}

function isCloudHost(node: NodeInfo): boolean {
  return Boolean(node.is_cloud_workspace || node.node_id === 'cloud-server');
}

function GroupedSection(props: { id?: string; title: string; subtitle?: string; children?: JSX.Element }) {
  return (
    <View testID={props.id} style={{ gap: 6 }}>
      <View style={{ paddingHorizontal: 4, gap: 2 }}>
        <Text style={{ fontSize: 11.5, fontWeight: 600, color: colors().muted }}>
          {props.title}
        </Text>
        <If when={props.subtitle}>
          <Text style={{ fontSize: 11.5, color: colors().muted, lineHeight: 16 }}>
            {props.subtitle}
          </Text>
        </If>
      </View>
      <View
        style={{
          borderRadius: 16,
          borderCurve: 'continuous',
          backgroundColor: colors().card,
          borderWidth: 1,
          borderColor: colors().line,
          paddingHorizontal: 14,
          paddingVertical: 12,
          gap: 10,
        }}
      >
        {props.children}
      </View>
    </View>
  );
}

function MeterBar(p: { labelText: string; valueText: string; percent: number }) {
  const pct = () => Math.min(100, Math.max(0, Math.round(p.percent)));
  const fill = () =>
    pct() >= 95 ? colors().danger : pct() >= 85 ? colors().amber : colors().accent;
  return (
    <View style={{ gap: 5 }}>
      <View style={{ ...row, justifyContent: 'space-between' }}>
        <Text style={{ fontSize: 12, fontWeight: 500, color: colors().secondary }}>
          {p.labelText}
        </Text>
        <Text
          style={{
            fontFamily: monoFont(),
            fontSize: 11.5,
            color: colors().ink,
            fontVariant: ['tabular-nums'],
          }}
        >
          {p.valueText}
        </Text>
      </View>
      <View style={{ height: 4, borderRadius: 2, backgroundColor: colors().subtle, overflow: 'hidden' }}>
        <View
          style={{
            height: 4,
            borderRadius: 2,
            width: `${pct()}%`,
            backgroundColor: fill(),
          }}
        />
      </View>
    </View>
  );
}

function CloudCloneSheet(props: {
  w: Workspace;
  cloudNode: NodeInfo;
  close: () => void;
  onCloned: (path: string) => void;
}) {
  const { w, cloudNode, close, onCloned } = props;
  const repoUrl = signal('');
  const dirName = signal('');
  const cloning = signal(false);
  const error = signal('');

  const submit = () => {
    const url = repoUrl().trim();
    if (!url) {
      error.set(t('mobile.cloudCloneNeedUrl'));
      return;
    }
    error.set('');
    cloning.set(true);
    hapticImpact('medium');
    void w
      .requestHost(cloudNode.node_id, {
        op: 'local.git_clone',
        url,
        directory_name: dirName().trim() || undefined,
      })
      .then((r) => {
        if (r.op !== 'local.git_cloned') throw Error('Unexpected git clone reply');
        w.studio.pin({ node: cloudNode.node_id, path: r.path });
        hapticNotify('success');
        w.pushToast({
          title: t('mobile.cloudClonedTitle'),
          detail: r.path,
          tone: 'success',
        });
        onCloned(r.path);
        close();
      })
      .catch((e) => {
        hapticNotify('error');
        error.set(e instanceof Error ? e.message : String(e));
      })
      .finally(() => cloning.set(false));
  };

  return (
    <MobileSheetSurface
      testID="mobile-cloud-clone-sheet"
      title={t('mobile.cloudCloneTitle')}
      icon="gitBranch"
      closeId="mobile-cloud-clone-close"
      maxHeight="82%"
      close={close}
    >
      <Text style={label}>{cloudNode.display_name}</Text>
      <If when={error()}>
        <Text style={{ fontSize: 12, color: colors().danger }}>{error()}</Text>
      </If>
      <Field
        id="mobile-cloud-clone-url"
        title={t('mobile.cloudCloneUrlField')}
        value={repoUrl}
        placeholder="https://github.com/org/repo.git"
        submit={submit}
      />
      <Field
        id="mobile-cloud-clone-dir"
        title={t('mobile.cloudCloneDirField')}
        value={dirName}
        placeholder="my-project"
        submit={submit}
      />
      <Action
        primary
        id="mobile-cloud-clone-confirm"
        disabled={cloning()}
        text={cloning() ? t('common.loading') : t('mobile.cloudCloneConfirm')}
        on={submit}
      />
    </MobileSheetSurface>
  );
}

export function MobileNodesTab(props: { w: Workspace }) {
  const { w } = props;
  const pairOpen = signal(false);
  const accountSheetOpen = signal(false);
  const loginExpanded = signal(false);
  const loginHubUrl = linkedSignal(() => w.origin());
  const loginUser = signal('');
  const loginPass = signal('');
  const cloneTarget = signal<NodeInfo | null>(null);
  const mkdirTarget = signal<NodeInfo | null>(null);
  const mkdirName = signal('');
  const clonedPaths = signal<string[]>([]);
  const monitor = signal<MonitorData | null>(null);
  const ports = signal<ActivePortInfo[]>(w.activePorts());
  const loading = signal(false);

  const mobileAuth = (action: 'login' | 'register') =>
    void w.run(async () => {
      hapticImpact('medium');
      await w.authenticate(action, loginHubUrl(), loginUser().trim(), loginPass());
      loginPass.set('');
      const onlineDesktop = w.nodes.find((n) => !isCloudHost(n));
      const firstTarget = onlineDesktop ?? w.nodes[0] ?? null;
      if (firstTarget) {
        w.mobileTargetNodeId.set(firstTarget.node_id);
        w.studio.selectedNode.set(firstTarget.node_id);
      }
      void w.ensureHubMobileEnrolled(onlineDesktop?.node_id).catch(() => {});
      hapticNotify('success');
    });

  const quota = () => w.usage()?.daily_token_quota ?? w.account()?.daily_token_quota;
  const quotaPct = () => {
    const limit = quota();
    if (!limit || !w.usage()) return 0;
    return Math.min(100, Math.max(0, (w.usage()!.daily_used_tokens / limit) * 100));
  };

  const cloudNodes = () => w.nodes.filter(isCloudHost);
  const desktopNodes = () => w.nodes.filter((n) => !isCloudHost(n));
  const activeHost = () => w.activeMobileHost();
  const sshEntries = () => {
    const active = activeHost();
    const forActive = active ? w.studio.allSshHosts(active.node_id) : [];
    return forActive.length ? forActive : w.studio.allSshHosts();
  };

  const loadTelemetry = () => {
    loading.set(true);
    const active = activeHost();
    const targetNodeId = active?.node_id;
    const sshRefresh = w.nodes.map((n) => w.studio.refreshSshHosts(n.node_id).catch(() => {}));
    void Promise.all([
      (targetNodeId
        ? w.requestHost(targetNodeId, { op: 'monitor.query' })
        : w.requestMobileNode({ op: 'monitor.query' })
      )
        .then((r) => {
          if (r.op === 'monitor.snapshot') monitor.set(r);
        })
        .catch(() => {}),
      w
        .requestMobileNode({ op: 'probe.active_ports' })
        .then((r) => {
          if (r.op === 'probe.ports') {
            ports.set(r.ports);
            w.activePorts.set(r.ports);
          }
        })
        .catch(() => {}),
      ...sshRefresh,
    ]).finally(() => loading.set(false));
  };
  effect(() => {
    if (!w.uiActive() || !w.nodes.length || monitor()) return;
    let stale = false;
    queueMicrotask(() => {
      if (!stale && !loading()) loadTelemetry();
    });
    return () => {
      stale = true;
    };
  });

  const selectHost = (node: NodeInfo) => {
    hapticSelection();
    w.mobileTargetNodeId.set(node.node_id);
    w.studio.selectedNode.set(node.node_id);
    if (!isCloudHost(node) && w.account()) {
      void w.ensureHubMobileEnrolled(node.node_id).catch(() => {});
    }
    loadTelemetry();
  };

  const createCloudDir = () => {
    const target = mkdirTarget();
    const folder = mkdirName().trim().replace(/^\/+|\/+$/g, '');
    if (!target || !folder) return;
    const root = target.allowed_roots[0] || '/work';
    const fullPath = root.replace(/\/+$/, '') + '/' + folder;
    void w.run(async () => {
      await w.requestHost(target.node_id, { op: 'local.mkdir', path: fullPath });
      w.studio.pin({ node: target.node_id, path: fullPath });
      clonedPaths.update((list) => [fullPath, ...list.filter((p) => p !== fullPath)]);
      mkdirName.set('');
      mkdirTarget.set(null);
      hapticNotify('success');
      w.pushToast({ title: t('mobile.cloudDirCreated'), detail: fullPath, tone: 'success' });
    });
  };

  const openSshTerminal = (nodeId: string, sshHostId: string, defaultDir?: string | null) => {
    hapticImpact('medium');
    w.mobileTargetNodeId.set(nodeId);
    void w.studio
      .launch('pty', nodeId, defaultDir || '~', '', undefined, undefined, undefined, sshHostId)
      .then(() => {
        const latest = w.studio.focused() ?? w.studio.panes()[0];
        if (latest) w.mobileStudioPaneId.set(latest.id);
        w.mobileTab.set('studio');
      })
      .catch((e) => w.fail(e));
  };

  const paired = () => w.pairedMobileCred();

  return (
    <View testID="mobile-page-nodes" style={{ flex: 1, minHeight: 0, backgroundColor: colors().canvas }}>
      {/* Borderless compact action strip */}
      <View
        style={{
          ...row,
          paddingHorizontal: 18,
          paddingTop: 2,
          paddingBottom: 6,
          gap: 6,
        }}
      >
        <Text style={{ flex: 1, fontSize: 12, color: colors().muted, numberOfLines: 1 }}>
          {w.account() ? `${w.account()!.username} · ${w.origin()}` : t('mobile.hostsCount', { count: w.nodes.length })}
        </Text>
        <Action
          size="xs"
          variant="subtle"
          id="mobile-hub-account"
          text={w.account() ? t('settings.tab.account') : t('account.signIn')}
          on={() => {
            hapticSelection();
            if (w.account()) accountSheetOpen.set(true);
            else loginExpanded.update((v) => !v);
          }}
        />
        <View
          role="button"
          testID="mobile-nodes-refresh"
          accessibilityLabel={loading() ? t('common.loading') : t('common.refresh')}
          onPress={loadTelemetry}
          activeStyle={PRESS_SCALE}
          style={{
            width: 28,
            height: 28,
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
          }}
        >
          <Icon name="refresh" size={14} color={loading() ? colors().ink : colors().secondary} />
        </View>
      </View>

      <Scroll
        style={{ flex: 1 }}
        contentStyle={{ paddingHorizontal: 16, paddingTop: 4, paddingBottom: 22, gap: 16 }}
      >
        {/* 0. Native iOS Grouped Inset Inline Cloud Login Card (auto-open when no hosts connected yet, or toggled via Sign in) */}
        <If when={!w.account() && (w.nodes.length === 0 || loginExpanded())}>
          <FluidReveal offsetY={4}>
            <GroupedSection
              id="mobile-inline-login-card"
              title={t('mobile.inlineLoginTitle')}
              subtitle={t('mobile.inlineLoginDesc')}
            >
              <Field id="hub-url" title={t('account.hubUrl')} value={loginHubUrl} />
              <Field id="username" title={t('account.username')} value={loginUser} />
              <Field
                id="password"
                title={t('account.password')}
                value={loginPass}
                secret
                submit={() => mobileAuth('login')}
              />
              <If when={w.notice()}>
                <View
                  style={{
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    borderRadius: 8,
                    backgroundColor: colors().dangerSoft,
                    borderWidth: 1,
                    borderColor: colors().danger,
                  }}
                >
                  <Text style={{ fontSize: 12, color: colors().danger }}>{w.notice()}</Text>
                </View>
              </If>
              <View style={wrap}>
                <Action
                  primary
                  size="sm"
                  id="Sign in"
                  disabled={w.busy()}
                  text={t('account.signIn')}
                  on={() => mobileAuth('login')}
                />
                <Action
                  size="sm"
                  variant="subtle"
                  id="Register"
                  disabled={w.busy()}
                  text={t('account.register')}
                  on={() => mobileAuth('register')}
                />
              </View>
            </GroupedSection>
          </FluidReveal>
        </If>

        {/* 1. Self-Hosted Headless Cloud Server */}
        <GroupedSection
          id="mobile-cloud-hosts-section"
          title={t('mobile.cloudHostsSection')}
          subtitle={t('mobile.cloudHostsDesc')}
        >
          <If when={!cloudNodes().length}>
            <Text style={label}>{t('mobile.cloudHostsEmpty')}</Text>
          </If>
          <Each of={cloudNodes()} key={(n) => n.node_id}>
            {(node, idx) => {
              const safeId = () => node().node_id.replace(/:/g, '-');
              const isSelected = () => activeHost()?.node_id === node().node_id;
              return (
                <View
                  testID={'mobile-host-' + safeId()}
                  style={{
                    paddingTop: idx() > 0 ? 10 : 0,
                    borderTopWidth: idx() > 0 ? 1 : 0,
                    borderColor: colors().line,
                    gap: 9,
                  }}
                >
                  <View
                    role="button"
                    testID={'mobile-select-host-' + safeId()}
                    onPress={() => selectHost(node())}
                    activeStyle={{ opacity: 0.72 }}
                    style={{ ...row, gap: 9, cursor: 'pointer' }}
                  >
                    <StatusDot tone="online" size={5.5} />
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text style={{ fontSize: 14, fontWeight: 600, color: colors().ink }}>
                        {node().display_name}
                      </Text>
                      <Text style={{ fontSize: 11.5, color: colors().muted, numberOfLines: 1 }}>
                        {node().allowed_roots.join(', ') || '/work'}
                      </Text>
                    </View>
                    <If when={isSelected()}>
                      <Text
                        style={{
                          fontSize: 10.5,
                          fontWeight: 600,
                          color: colors().ink,
                          backgroundColor: colors().activeRow,
                          paddingHorizontal: 7,
                          paddingVertical: 2,
                          borderRadius: 6,
                        }}
                      >
                        {t('mobile.activeTarget')}
                      </Text>
                    </If>
                  </View>
                  <View style={wrap}>
                    <Action
                      size="xs"
                      primary
                      icon="gitBranch"
                      id="mobile-cloud-clone-btn"
                      text={t('mobile.cloudCloneBtn')}
                      on={() => {
                        selectHost(node());
                        cloneTarget.set(node());
                      }}
                    />
                    <Action
                      size="xs"
                      variant="subtle"
                      icon="folderPlus"
                      id="mobile-cloud-mkdir-btn"
                      text={t('mobile.cloudMkdirBtn')}
                      on={() => {
                        selectHost(node());
                        mkdirTarget.set(mkdirTarget()?.node_id === node().node_id ? null : node());
                      }}
                    />
                    <Action
                      size="xs"
                      variant="subtle"
                      icon="terminal"
                      id="mobile-cloud-open-studio-btn"
                      text={t('mobile.cloudOpenStudio')}
                      on={() => {
                        selectHost(node());
                        w.mobileTab.set('studio');
                      }}
                    />
                  </View>
                </View>
              );
            }}
          </Each>
          <If when={mkdirTarget()}>
            <View style={{ ...row, gap: 6, alignItems: 'flex-end', paddingTop: 4 }}>
              <View style={{ flex: 1 }}>
                <Field
                  id="mobile-cloud-mkdir-input"
                  title={t('mobile.cloudMkdirField')}
                  value={mkdirName}
                  placeholder="new-app"
                  submit={createCloudDir}
                />
              </View>
              <Action
                size="xs"
                primary
                id="mobile-cloud-mkdir-confirm"
                text={t('common.save')}
                on={createCloudDir}
              />
            </View>
          </If>
          <If when={clonedPaths().length > 0}>
            <View testID="mobile-cloud-cloned-list" style={{ gap: 4, paddingTop: 2 }}>
              <Each of={clonedPaths()}>
                {(p) => (
                  <Text
                    style={{
                      fontFamily: monoFont(),
                      fontSize: 11.5,
                      color: colors().secondary,
                    }}
                  >
                    {p()}
                  </Text>
                )}
              </Each>
            </View>
          </If>
        </GroupedSection>

        {/* 2. Personal Desktop / Computer Daemon Hosts */}
        <GroupedSection
          id="mobile-desktop-hosts-section"
          title={t('mobile.desktopHostsSection')}
          subtitle={t('mobile.desktopHostsDesc')}
        >
          <Each of={desktopNodes()} key={(n) => n.node_id}>
            {(node, idx) => {
              const safeId = () => node().node_id.replace(/:/g, '-');
              const isSelected = () => activeHost()?.node_id === node().node_id;
              return (
                <View
                  role="button"
                  testID={'mobile-host-' + safeId()}
                  onPress={() => selectHost(node())}
                  activeStyle={{ opacity: 0.72 }}
                  style={{
                    ...row,
                    paddingTop: idx() > 0 ? 10 : 0,
                    borderTopWidth: idx() > 0 ? 1 : 0,
                    borderColor: colors().line,
                    gap: 9,
                    cursor: 'pointer',
                  }}
                >
                  <StatusDot tone="online" size={5.5} />
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text style={{ fontSize: 14, fontWeight: 600, color: colors().ink }}>
                      {node().display_name}
                    </Text>
                    <Text style={{ fontSize: 11.5, color: colors().muted, numberOfLines: 1 }}>
                      {t('mobile.desktopCaps')}
                    </Text>
                  </View>
                  <If when={isSelected()}>
                    <Text
                      style={{
                        fontSize: 10.5,
                        fontWeight: 600,
                        color: colors().ink,
                        backgroundColor: colors().activeRow,
                        paddingHorizontal: 7,
                        paddingVertical: 2,
                        borderRadius: 6,
                      }}
                    >
                      {t('mobile.activeTarget')}
                    </Text>
                  </If>
                </View>
              );
            }}
          </Each>

          <If when={paired()}>
            {(cred) => (
              <View
                testID="mobile-paired-mac-info"
                style={{
                  gap: 3,
                  paddingTop: desktopNodes().length > 0 ? 10 : 0,
                  borderTopWidth: desktopNodes().length > 0 ? 1 : 0,
                  borderColor: colors().line,
                }}
              >
                <View style={{ ...row, gap: 7 }}>
                  <StatusDot tone="online" size={5.5} />
                  <Text style={{ fontSize: 13.5, fontWeight: 600, color: colors().ink }}>
                    {cred().node_display_name}
                  </Text>
                </View>
                <Text style={{ fontFamily: monoFont(), fontSize: 11.5, color: colors().muted }}>
                  {`Device: ${cred().device_id}`}
                </Text>
                <If when={cred().lan_url}>
                  <Text
                    style={{
                      fontFamily: monoFont(),
                      fontSize: 11.5,
                      color: colors().secondary,
                    }}
                  >
                    {cred().lan_url}
                  </Text>
                </If>
              </View>
            )}
          </If>

          <View style={wrap}>
            <Action
              variant="subtle"
              size="xs"
              icon="qrCode"
              id="mobile-open-pair-btn"
              text={t('mobile.moreConnectOptions')}
              on={() => {
                hapticSelection();
                pairOpen.set(true);
              }}
            />
            <If when={w.mobilePreview()}>
              <Action
                size="xs"
                variant="subtle"
                id="mobile-exit-preview-btn"
                text={t('mobile.exitPreview')}
                on={() => w.mobilePreview.set(false)}
              />
            </If>
          </View>
        </GroupedSection>

        {/* 3. Agentless SSH Bare-Metal Hosts */}
        <GroupedSection
          id="mobile-ssh-hosts-section"
          title={t('mobile.sshHostsSection')}
          subtitle={t('mobile.sshHostsDesc')}
        >
          <If when={!sshEntries().length}>
            <Text style={label}>{t('mobile.sshHostsEmpty')}</Text>
          </If>
          <Each of={sshEntries()} key={(item) => item.node + '-' + item.host.id}>
            {(entry, idx) => {
              const safeId = () => entry().host.id.replace(/:/g, '-');
              const viaNode = () => w.nodes.find((n) => n.node_id === entry().node);
              return (
                <View
                  testID={'mobile-ssh-host-' + safeId()}
                  style={{
                    ...row,
                    paddingTop: idx() > 0 ? 10 : 0,
                    borderTopWidth: idx() > 0 ? 1 : 0,
                    borderColor: colors().line,
                    gap: 8,
                  }}
                >
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text
                      style={{
                        fontSize: 13.5,
                        fontWeight: 600,
                        color: colors().ink,
                        numberOfLines: 1,
                      }}
                    >
                      {entry().host.label || entry().host.host}
                    </Text>
                    <Text style={{ fontSize: 11.5, color: colors().muted, numberOfLines: 1 }}>
                      {`${entry().host.user ? entry().host.user + '@' : ''}${entry().host.host} · via ${viaNode()?.display_name ?? entry().node}`}
                    </Text>
                  </View>
                  <Action
                    size="xs"
                    variant="subtle"
                    icon="terminal"
                    id={'mobile-ssh-launch-' + safeId()}
                    text={t('mobile.sshOpenBtn')}
                    on={() =>
                      openSshTerminal(entry().node, entry().host.id, entry().host.default_dir)
                    }
                  />
                </View>
              );
            }}
          </Each>
        </GroupedSection>

        {/* 4. Live Telemetry */}
        <GroupedSection title={t('mobile.telemetrySection')}>
          <If
            when={monitor()}
            else={
              <Text style={label}>
                {loading() ? t('common.loading') : t('mobile.telemetryUnavailable')}
              </Text>
            }
          >
            {(m) => (
              <View testID="mobile-mac-telemetry" style={{ gap: 11 }}>
                <MeterBar
                  labelText="CPU"
                  valueText={`${m().cpu_percent.toFixed(1)}% (${m().cores}c)`}
                  percent={m().cpu_percent}
                />
                <MeterBar
                  labelText="RAM"
                  valueText={`${gb(m().mem_used_bytes)} / ${gb(m().mem_total_bytes)}`}
                  percent={
                    m().mem_total_bytes ? (m().mem_used_bytes / m().mem_total_bytes) * 100 : 0
                  }
                />
                <MeterBar
                  labelText="Disk"
                  valueText={`${gb(m().disk_used_bytes)} / ${gb(m().disk_total_bytes)}`}
                  percent={
                    m().disk_total_bytes ? (m().disk_used_bytes / m().disk_total_bytes) * 100 : 0
                  }
                />
              </View>
            )}
          </If>
        </GroupedSection>

        {/* 5. Active Ports */}
        <GroupedSection title={t('ports.activeTitle')}>
          <If when={!ports().length}>
            <Text style={label}>{t('mobile.noActivePorts')}</Text>
          </If>
          <View style={wrap}>
            <Each of={ports()} key={(p) => String(p.port)}>
              {(port) => (
                <Action
                  size="xs"
                  variant="subtle"
                  icon="copy"
                  id={'mobile-port-' + String(port().port)}
                  text={`:${port().port} · ${port().process_name ?? port().process ?? 'dev'}`}
                  on={() => {
                    hapticSelection();
                    void Clipboard.writeText(port().url);
                    w.pushToast({ title: t('common.copied'), detail: port().url, tone: 'success' });
                  }}
                />
              )}
            </Each>
          </View>
        </GroupedSection>

        {/* 6. Power */}
        <GroupedSection title={t('mobile.powerSection')}>
          <Flag
            id="mobile-keep-awake"
            text={t('general.keepAwake')}
            desc={t('general.keepAwakeHint')}
            checked={w.v7Settings().general.keep_awake}
            set={(keep_awake) => {
              hapticSelection();
              void w.patchV7Settings({ general: { keep_awake } });
            }}
          />
        </GroupedSection>

        {/* 7. Appearance */}
        <GroupedSection title={t('settings.appearance')}>
          <View style={wrap}>
            <Each of={THEMES} key={(th) => th.id}>
              {(theme) => (
                <Action
                  size="xs"
                  variant="subtle"
                  active={themePresetId() === theme().id}
                  id={'mobile-theme-' + theme().id}
                  text={theme().name}
                  on={() => {
                    hapticSelection();
                    applyThemePreset(theme().id);
                  }}
                />
              )}
            </Each>
          </View>
        </GroupedSection>

        {/* 8. Language */}
        <GroupedSection title={t('settings.language')}>
          <View style={wrap}>
            <Action
              size="xs"
              variant="subtle"
              active={appLocale() === 'zh-CN'}
              id="mobile-lang-zh"
              text="中文"
              on={() => {
                hapticSelection();
                setAppLocale('zh-CN');
              }}
            />
            <Action
              size="xs"
              variant="subtle"
              active={appLocale() === 'en'}
              id="mobile-lang-en"
              text="English"
              on={() => {
                hapticSelection();
                setAppLocale('en');
              }}
            />
          </View>
        </GroupedSection>
      </Scroll>

      <If when={accountSheetOpen() && w.account()}>
        <MobileSheetSurface
          testID="mobile-account-sheet"
          title={t('mobile.accountSheetTitle')}
          icon="users"
          closeId="mobile-account-sheet-close"
          maxHeight="62%"
          close={() => accountSheetOpen.set(false)}
        >
          <View style={{ gap: 12 }}>
            <View style={{ gap: 3 }}>
              <Text style={{ fontSize: 15, fontWeight: 700, color: colors().ink }}>
                {w.account()!.username +
                  ' · ' +
                  t(w.account()!.role === 'admin' ? 'account.admin' : 'account.member')}
              </Text>
              <Text style={{ fontFamily: monoFont(), fontSize: 12, color: colors().muted }}>
                {w.origin()}
              </Text>
            </View>
            <View style={{ gap: 6 }}>
              <View style={{ ...row, justifyContent: 'space-between' }}>
                <Text style={label}>{t('account.usage')}</Text>
                <Text style={{ ...label, color: colors().ink, fontVariant: ['tabular-nums'] }}>
                  {(w.usage()?.daily_used_tokens ?? '—') + ' / ' + (quota() ?? t('common.unlimited'))}
                </Text>
              </View>
              <View style={{ height: 5, borderRadius: 3, backgroundColor: colors().subtle, overflow: 'hidden' }}>
                <View
                  style={{
                    height: 5,
                    borderRadius: 3,
                    width: `${quotaPct()}%`,
                    backgroundColor: quotaPct() >= 85 ? colors().amber : colors().agentGlow,
                  }}
                />
              </View>
            </View>
            <View style={wrap}>
              <Action
                size="xs"
                variant="subtle"
                icon="refresh"
                id="mobile-account-refresh-btn"
                text={t('account.refreshHub')}
                on={() => void w.run(() => w.refreshAccount())}
              />
              <Action
                size="xs"
                danger
                id="Sign out"
                text={t('account.signOut')}
                on={() => {
                  accountSheetOpen.set(false);
                  void w.run(() => w.logout());
                }}
              />
            </View>
          </View>
        </MobileSheetSurface>
      </If>
      <If when={pairOpen()}>
        <MobilePairingSheet w={w} close={() => pairOpen.set(false)} />
      </If>
      <If when={cloneTarget()}>
        {(target) => (
          <CloudCloneSheet
            w={w}
            cloudNode={target()}
            close={() => cloneTarget.set(null)}
            onCloned={(path) =>
              clonedPaths.update((list) => [path, ...list.filter((p) => p !== path)])
            }
          />
        )}
      </If>
    </View>
  );
}
