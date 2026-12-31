import { Clipboard, effect, Overlay, Scroll, signal, Text, View } from 'nsh';
import {
  THEMES,
  applyThemePreset,
  colors,
  themePresetId,
} from '../theme';
import { appLocale, setAppLocale, t } from '../i18n';
import type { ActivePortInfo, MonitorData, NodeInfo } from '../types';
import type { Workspace } from '../workspace';
import { Action, Field, Flag, SectionBlock, label, row, wrap } from '../components/kit';
import { Icon } from '../components/icons';
import { MobilePairingSheet } from './MobilePairingSheet';
import { hapticImpact, hapticNotify, hapticSelection } from './haptics';

function gb(bytes: number): string {
  return (bytes / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
}

function isCloudHost(node: NodeInfo): boolean {
  return Boolean(node.is_cloud_workspace || node.node_id === 'cloud-server');
}

function MeterBar(p: { labelText: string; valueText: string; percent: number }) {
  const pct = () => Math.min(100, Math.max(0, Math.round(p.percent)));
  return (
    <View style={{ gap: 4 }}>
      <View style={{ ...row, justifyContent: 'space-between' }}>
        <Text style={label}>{p.labelText}</Text>
        <Text style={{ fontFamily: 'monospace', fontSize: 12, color: colors().ink }}>{p.valueText}</Text>
      </View>
      <View style={{ height: 6, borderRadius: 3, backgroundColor: colors().line, overflow: 'hidden' }}>
        <View
          style={{
            height: 6,
            width: `${pct()}%`,
            backgroundColor: pct() >= 85 ? colors().amber : colors().jade,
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
        testID="mobile-cloud-clone-sheet"
        style={{
          width: '100%',
          maxHeight: '82%',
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
          <Icon name="gitBranch" size={16} color={colors().jade} />
          <Text style={{ flex: 1, fontSize: 15, fontWeight: 700, color: colors().ink }}>
            {t('mobile.cloudCloneTitle')}
          </Text>
          <Action size="xs" icon="close" id="mobile-cloud-clone-close" text={t('common.close')} on={close} />
        </View>
        <Text style={label}>{`☁️ ${cloudNode.display_name}`}</Text>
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
      </View>
    </Overlay>
  );
}

export function MobileNodesTab(props: { w: Workspace }) {
  const { w } = props;
  const pairOpen = signal(false);
  const cloneTarget = signal<NodeInfo | null>(null);
  const mkdirTarget = signal<NodeInfo | null>(null);
  const mkdirName = signal('');
  const clonedPaths = signal<string[]>([]);
  const monitor = signal<MonitorData | null>(null);
  const ports = signal<ActivePortInfo[]>(w.activePorts());
  const loading = signal(false);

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
  queueMicrotask(() => loadTelemetry());
  effect(() => {
    if (w.nodes.length > 0 && !monitor()) {
      loadTelemetry();
    }
  });

  const selectHost = (node: NodeInfo) => {
    hapticSelection();
    w.mobileTargetNodeId.set(node.node_id);
    w.studio.selectedNode.set(node.node_id);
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
      <View
        style={{
          ...row,
          height: 48,
          paddingHorizontal: 16,
          borderBottomWidth: 1,
          borderColor: colors().line,
          gap: 6,
        }}
      >
        <Icon name="server" size={16} color={colors().jade} />
        <Text style={{ flex: 1, fontSize: 16, fontWeight: 700, color: colors().ink }}>
          {t('mobile.hostsTitle')}
        </Text>
        <Action
          size="xs"
          variant="subtle"
          id="mobile-hub-account"
          text={w.account() ? t('settings.tab.account') : t('account.signIn')}
          on={() => w.openSettings('Account')}
        />
        <Action
          size="xs"
          variant="subtle"
          icon="refresh"
          id="mobile-nodes-refresh"
          text={loading() ? t('common.loading') : t('common.refresh')}
          on={loadTelemetry}
        />
      </View>

      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 16, gap: 16, paddingBottom: 24 }}>
        {/* 1. Self-Hosted Headless Cloud Server */}
        <SectionBlock first id="mobile-cloud-hosts-section" title={t('mobile.cloudHostsSection')} gap={8}>
          <Text style={label}>{t('mobile.cloudHostsDesc')}</Text>
          <If when={!cloudNodes().length}>
            <Text style={{ ...label, paddingVertical: 4 }}>{t('mobile.cloudHostsEmpty')}</Text>
          </If>
          <Each of={cloudNodes()} key={(n) => n.node_id}>
            {(node) => {
              const safeId = () => node().node_id.replace(/:/g, '-');
              const isSelected = () => activeHost()?.node_id === node().node_id;
              return (
                <View
                  testID={'mobile-host-' + safeId()}
                  style={{
                    paddingTop: 10,
                    borderTopWidth: 1,
                    borderColor: colors().line,
                    gap: 8,
                  }}
                >
                  <View
                    role="button"
                    testID={'mobile-select-host-' + safeId()}
                    onPress={() => selectHost(node())}
                    style={{ ...row, gap: 8, cursor: 'pointer' }}
                  >
                    <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors().jade }} />
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text style={{ fontSize: 14, fontWeight: 700, color: colors().ink }}>
                        {`☁️ ${node().display_name}`}
                      </Text>
                      <Text style={{ ...label, numberOfLines: 1 }}>
                        {node().allowed_roots.join(', ') || '/work'}
                      </Text>
                    </View>
                    <If when={isSelected()}>
                      <Text
                        style={{
                          fontSize: 10.5,
                          fontWeight: 700,
                          color: colors().jade,
                          backgroundColor: colors().soft,
                          paddingHorizontal: 7,
                          paddingVertical: 2,
                          borderRadius: 5,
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
            <View testID="mobile-cloud-cloned-list" style={{ gap: 4, paddingTop: 4 }}>
              <Each of={clonedPaths()}>
                {(p) => (
                  <Text style={{ fontFamily: 'monospace', fontSize: 11.5, color: colors().jade }}>
                    {`✓ ${p()}`}
                  </Text>
                )}
              </Each>
            </View>
          </If>
        </SectionBlock>

        {/* 2. Personal Desktop / Computer Daemon Hosts */}
        <SectionBlock id="mobile-desktop-hosts-section" title={t('mobile.desktopHostsSection')} gap={8}>
          <Text style={label}>{t('mobile.desktopHostsDesc')}</Text>
          <Each of={desktopNodes()} key={(n) => n.node_id}>
            {(node) => {
              const safeId = () => node().node_id.replace(/:/g, '-');
              const isSelected = () => activeHost()?.node_id === node().node_id;
              return (
                <View
                  role="button"
                  testID={'mobile-host-' + safeId()}
                  onPress={() => selectHost(node())}
                  style={{
                    ...row,
                    paddingVertical: 10,
                    borderTopWidth: 1,
                    borderColor: colors().line,
                    gap: 8,
                    cursor: 'pointer',
                  }}
                >
                  <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors().jade }} />
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text style={{ fontSize: 14, fontWeight: 600, color: colors().ink }}>
                      {`💻 ${node().display_name}`}
                    </Text>
                    <Text style={{ ...label, numberOfLines: 1 }}>
                      {t('mobile.desktopCaps')}
                    </Text>
                  </View>
                  <If when={isSelected()}>
                    <Text
                      style={{
                        fontSize: 10.5,
                        fontWeight: 700,
                        color: colors().jade,
                        backgroundColor: colors().soft,
                        paddingHorizontal: 7,
                        paddingVertical: 2,
                        borderRadius: 5,
                      }}
                    >
                      {t('mobile.activeTarget')}
                    </Text>
                  </If>
                </View>
              );
            }}
          </Each>
          <If
            when={paired()}
            else={<Text style={label}>{t('mobile.notPairedYet')}</Text>}
          >
            {(cred) => (
              <View
                testID="mobile-paired-mac-info"
                style={{
                  gap: 4,
                  paddingTop: 8,
                  borderTopWidth: 1,
                  borderColor: colors().line,
                }}
              >
                <View style={{ ...row, gap: 6 }}>
                  <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors().jade }} />
                  <Text style={{ fontSize: 13.5, fontWeight: 700, color: colors().ink }}>
                    {cred().node_display_name}
                  </Text>
                </View>
                <Text style={{ fontFamily: 'monospace', fontSize: 11.5, color: colors().secondary }}>
                  {`Device: ${cred().device_id}`}
                </Text>
                <If when={cred().lan_url}>
                  <Text style={{ fontFamily: 'monospace', fontSize: 11.5, color: colors().jade }}>
                    {cred().lan_url}
                  </Text>
                </If>
              </View>
            )}
          </If>
          <View style={wrap}>
            <Action
              primary
              icon="qrCode"
              id="mobile-open-pair-btn"
              text={t('mobile.openPairBtn')}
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
        </SectionBlock>

        {/* 3. Agentless SSH Bare-Metal Hosts (Proxied via Cloud Server or Desktop Node — zero SSH keys on phone) */}
        <SectionBlock id="mobile-ssh-hosts-section" title={t('mobile.sshHostsSection')} gap={8}>
          <Text style={label}>{t('mobile.sshHostsDesc')}</Text>
          <If when={!sshEntries().length}>
            <Text style={label}>{t('mobile.sshHostsEmpty')}</Text>
          </If>
          <Each of={sshEntries()} key={(item) => item.node + '-' + item.host.id}>
            {(entry) => {
              const safeId = () => entry().host.id.replace(/:/g, '-');
              const viaNode = () => w.nodes.find((n) => n.node_id === entry().node);
              const viaIcon = () => (viaNode() && isCloudHost(viaNode()!) ? '☁️' : '💻');
              return (
                <View
                  testID={'mobile-ssh-host-' + safeId()}
                  style={{
                    ...row,
                    paddingVertical: 10,
                    borderTopWidth: 1,
                    borderColor: colors().line,
                    gap: 8,
                  }}
                >
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text style={{ fontSize: 13.5, fontWeight: 600, color: colors().ink, numberOfLines: 1 }}>
                      {`🔑 ${entry().host.label || entry().host.host}`}
                    </Text>
                    <Text style={{ ...label, numberOfLines: 1 }}>
                      {`${entry().host.user ? entry().host.user + '@' : ''}${entry().host.host} · via ${viaIcon()} ${viaNode()?.display_name ?? entry().node}`}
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
        </SectionBlock>

        {/* Live Telemetry */}
        <SectionBlock title={t('mobile.telemetrySection')} gap={10}>
          <If
            when={monitor()}
            else={<Text style={label}>{loading() ? t('common.loading') : t('mobile.telemetryUnavailable')}</Text>}
          >
            {(m) => (
              <View testID="mobile-mac-telemetry" style={{ gap: 10 }}>
                <MeterBar
                  labelText="CPU"
                  valueText={`${m().cpu_percent.toFixed(1)}% (${m().cores}c)`}
                  percent={m().cpu_percent}
                />
                <MeterBar
                  labelText="RAM"
                  valueText={`${gb(m().mem_used_bytes)} / ${gb(m().mem_total_bytes)}`}
                  percent={m().mem_total_bytes ? (m().mem_used_bytes / m().mem_total_bytes) * 100 : 0}
                />
                <MeterBar
                  labelText="Disk"
                  valueText={`${gb(m().disk_used_bytes)} / ${gb(m().disk_total_bytes)}`}
                  percent={m().disk_total_bytes ? (m().disk_used_bytes / m().disk_total_bytes) * 100 : 0}
                />
              </View>
            )}
          </If>
        </SectionBlock>

        <SectionBlock title={t('ports.activeTitle')}>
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
        </SectionBlock>

        <SectionBlock title={t('mobile.powerSection')} gap={0}>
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
        </SectionBlock>

        <SectionBlock title={t('settings.appearance')}>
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
        </SectionBlock>

        <SectionBlock title={t('settings.language')}>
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
        </SectionBlock>
      </Scroll>

      <If when={pairOpen()}>
        <MobilePairingSheet w={w} close={() => pairOpen.set(false)} />
      </If>
      <If when={cloneTarget()}>
        {(target) => (
          <CloudCloneSheet
            w={w}
            cloudNode={target()}
            close={() => cloneTarget.set(null)}
            onCloned={(path) => clonedPaths.update((list) => [path, ...list.filter((p) => p !== path)])}
          />
        )}
      </If>
    </View>
  );
}
