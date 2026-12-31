import { Image, Overlay, Scroll, signal, Text, View } from 'nsh';
import { colors } from '../theme';
import { t } from '../i18n';
import type { ActivePortInfo, DesktopAppInfo } from '../types';
import type { Workspace } from '../workspace';
import { Action, SectionBlock, label, row, wrap } from '../components/kit';
import { Icon } from '../components/icons';
import { hapticImpact, hapticSelection } from './haptics';

type CapturedWindow = {
  pid: number;
  window_id: number;
  app_name: string;
  title: string;
  png_base64: string;
};

export function MobilePeekSheet(props: { w: Workspace; close: () => void }) {
  const { w, close } = props;
  const apps = signal<DesktopAppInfo[]>([]);
  const ports = signal<ActivePortInfo[]>(w.activePorts());
  const loading = signal(true);
  const capturing = signal(false);
  const captured = signal<CapturedWindow | null>(null);
  const error = signal('');

  // Pin both halves of a capture to the same desktop, even if presence changes.
  const selected = w.activeMobileHost();
  const desktop = selected && !selected.is_cloud_workspace && selected.node_id !== 'cloud-server'
    ? selected : w.nodes.find((n) => !n.is_cloud_workspace && n.node_id !== 'cloud-server');
  const requestDesktop = async (payload: object) => {
    if (!desktop) throw Error(t('bot.noMachineOnline'));
    return w.requestHost(desktop.node_id, payload);
  };

  const load = async () => {
    loading.set(true);
    error.set('');
    try {
      const [appsReply, portsReply] = await Promise.all([
        requestDesktop({ op: 'computer.list_apps' }).catch(() => null),
        requestDesktop({ op: 'probe.active_ports' }).catch(() => null),
      ]);
      if (appsReply && appsReply.op === 'computer.output' && appsReply.output.apps) {
        apps.set(appsReply.output.apps);
      }
      if (portsReply && portsReply.op === 'probe.ports') {
        ports.set(portsReply.ports);
        w.activePorts.set(portsReply.ports);
      }
    } catch (e) {
      error.set(String(e));
    } finally {
      loading.set(false);
    }
  };
  queueMicrotask(() => void load());

  const captureWindow = (pid: number, windowId: number, appName: string, title: string) => {
    hapticSelection();
    capturing.set(true);
    error.set('');
    // Quick capture is local-only. Use the normal FullTrust desktop session
    // and honor its application approval gate instead of bypassing it.
    void requestDesktop({ op: 'computer.snapshot', pid, window_id: windowId })
      .then(async (r) => {
        if (r.op !== 'computer.output' || !r.session_id || r.output.gate || r.output.error) {
          void w.refreshPendingApprovals();
          throw Error(t('mobile.peekCaptureFailed'));
        }
        const session_id = r.session_id;
        try {
          const shot = await requestDesktop({ op: 'computer.screenshot', session_id });
          if (shot.op !== 'computer.output' || !shot.output.png_base64) throw Error(t('mobile.peekCaptureFailed'));
          captured.set({ pid, window_id: windowId, app_name: appName, title, png_base64: shot.output.png_base64 });
        } finally {
          void requestDesktop({ op: 'computer.close', session_id }).catch(() => {});
        }
      })
      .catch((e) => error.set(String(e)))
      .finally(() => capturing.set(false));
  };

  const attachToAi = () => {
    const cap = captured();
    if (!cap) return;
    hapticImpact('medium');
    w.openMobileComposerWithAttachment(
      `🪟 ${cap.app_name}`,
      {
        type: 'image',
        mime_type: 'image/png',
        data_base64: cap.png_base64,
      },
      t('mobile.peekAiPrompt', { app: cap.app_name }),
    );
    close();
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
        testID="mobile-peek-sheet"
        style={{
          width: '100%',
          maxHeight: '88%',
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
          <Icon name="eye" size={16} color={colors().jade} />
          <Text style={{ flex: 1, fontSize: 15, fontWeight: 700, color: colors().ink }}>
            {t('mobile.peekTitle')}
          </Text>
          <Action size="xs" variant="subtle" icon="refresh" id="mobile-peek-refresh" text={t('common.refresh')} on={() => void load()} />
          <Action size="xs" icon="close" id="mobile-peek-close" text={t('common.close')} on={close} />
        </View>

        <If when={error()}>
          <Text style={{ fontSize: 12, color: colors().danger }}>{error()}</Text>
        </If>

        <Scroll style={{ flexShrink: 1 }} contentStyle={{ gap: 14, paddingBottom: 8 }}>
          <If when={captured()}>
            {(cap) => (
              <SectionBlock first title={`${cap().app_name} — ${cap().title}`} gap={8}>
                <Image
                  testID="mobile-peek-image"
                  src={'data:image/png;base64,' + cap().png_base64}
                  style={{
                    width: '100%',
                    height: 196,
                    borderRadius: 10,
                    backgroundColor: colors().subtle,
                    borderWidth: 1,
                    borderColor: colors().lineStrong,
                  }}
                />
                <View style={wrap}>
                  <Action
                    primary
                    icon="sparkles"
                    id="mobile-peek-attach-ai"
                    text={t('mobile.peekAttachAi')}
                    on={attachToAi}
                  />
                  <Action
                    size="xs"
                    variant="subtle"
                    icon="refresh"
                    text={t('mobile.peekRecapture')}
                    on={() => captureWindow(cap().pid, cap().window_id, cap().app_name, cap().title)}
                  />
                </View>
              </SectionBlock>
            )}
          </If>

          <SectionBlock first={!captured()} title={t('mobile.peekWindows')}>
            <If when={loading()}>
              <Text style={label}>{t('common.loading')}</Text>
            </If>
            <If when={!loading() && !apps().length}>
              <Text style={label}>{t('composer.captureEmpty')}</Text>
            </If>
            <View>
              <Each of={apps()} key={(a) => String(a.pid)}>
                {(app) => (
                  <Each of={app().windows} key={(win) => String(win.window_id)}>
                    {(win) => (
                      <View
                        role="button"
                        testID={'mobile-peek-win-' + String(win().window_id)}
                        onPress={() => captureWindow(app().pid, win().window_id, app().name, win().title)}
                        style={{
                          ...row,
                          paddingVertical: 10,
                          borderTopWidth: 1,
                          borderColor: colors().line,
                          cursor: 'pointer',
                        }}
                      >
                        <Icon name="camera" size={14} color={colors().jade} />
                        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                          <Text style={{ fontSize: 13, fontWeight: 600, color: colors().ink, numberOfLines: 1 }}>
                            {app().name}
                          </Text>
                          <Text style={{ ...label, numberOfLines: 1 }}>
                            {win().title || 'Window'}
                          </Text>
                        </View>
                        <Text style={{ fontSize: 11.5, color: colors().jade }}>
                          {capturing() ? t('common.loading') : t('mobile.peekCapture')}
                        </Text>
                      </View>
                    )}
                  </Each>
                )}
              </Each>
            </View>
          </SectionBlock>

          <SectionBlock title={t('ports.activeTitle')}>
            <If when={!ports().length}>
              <Text style={label}>{t('mobile.noActivePorts')}</Text>
            </If>
            <View style={wrap}>
              <Each of={ports()} key={(p) => String(p.port)}>
                {(port) => (
                  <View
                    testID={'mobile-peek-port-' + String(port().port)}
                    style={{
                      ...row,
                      paddingHorizontal: 9,
                      paddingVertical: 5,
                      borderRadius: 7,
                      backgroundColor: colors().soft,
                      gap: 5,
                    }}
                  >
                    <Text style={{ fontFamily: 'monospace', fontSize: 12, fontWeight: 700, color: colors().jade }}>
                      {':' + port().port}
                    </Text>
                    <Text style={label}>{port().process_name ?? port().process ?? 'dev'}</Text>
                  </View>
                )}
              </Each>
            </View>
          </SectionBlock>
        </Scroll>
      </View>
    </Overlay>
  );
}
