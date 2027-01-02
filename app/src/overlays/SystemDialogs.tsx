import { signal, Text, View } from 'nsh';
import { Input } from 'nsh/base';
import { colors } from '../theme';
import { t } from '../i18n';
import type { Workspace } from '../workspace';
import { Icon } from '../components/icons';
import { Action, row } from '../components/kit';
import { ModalSurface } from '../design/ModalSurface';
import { StatusDot } from '../design/Primitives';
import { fontScale, radiusTokens } from '../design/tokens';

/** Frosted-glass SSH interactive passphrase / keyboard-interactive authentication dialog. */
export function SshAuthDialog(props: { w: Workspace }) {
  const { w } = props;
  const secret = signal('');
  const prompt = () => w.sshAuthPrompt();
  const submit = () => {
    const val = secret();
    secret.set('');
    w.replySshAuth(val);
  };
  const cancel = () => {
    secret.set('');
    w.replySshAuth(null);
  };

  return (
    <ModalSurface variant="modal" testID="ssh-auth-dialog" maxWidth={420} padding={18} gap={12} onClose={cancel}>
      <If when={prompt()}>
        {(p) => (
          <View style={{ gap: 12 }}>
            <View style={{ ...row, gap: 9 }}>
              <Icon name="shield" size={16} color={colors().jade} />
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text
                  style={{
                    fontSize: fontScale().md,
                    fontWeight: 700,
                    color: colors().ink,
                    fontSmoothing: 'antialiased',
                  }}
                >
                  {t('sshAuth.title')}
                </Text>
                <Text style={{ fontSize: fontScale().xs, color: colors().muted, numberOfLines: 1 }}>
                  {t('sshAuth.host', { host: p().host_id })}
                </Text>
              </View>
            </View>
            <Text style={{ fontSize: fontScale().sm, color: colors().secondary, lineHeight: 18 }}>
              {p().prompt}
            </Text>
            <Input
              testID="ssh-auth-input"
              autoFocus
              masked={!p().echo}
              placeholder={t('sshAuth.placeholder')}
              value={secret()}
              onChange={(e) => secret.set(e.value)}
              onSubmit={submit}
              style={{
                height: 36,
                paddingHorizontal: 10,
                borderRadius: radiusTokens().control,
                borderCurve: 'continuous',
                borderWidth: 1,
                borderColor: colors().lineStrong,
                backgroundColor: colors().subtle,
                color: colors().ink,
                placeholderColor: colors().muted,
                fontSize: fontScale().base,
              }}
            />
            <View style={{ ...row, justifyContent: 'flex-end', gap: 8 }}>
              <Action size="sm" variant="ghost" id="ssh-auth-cancel" text={t('common.cancel')} on={cancel} />
              <Action size="sm" primary id="ssh-auth-submit" text={t('sshAuth.confirm')} on={submit} />
            </View>
          </View>
        )}
      </If>
    </ModalSurface>
  );
}

/** Frosted-glass foreground process close protection dialog. */
export function CloseGuardDialog(props: { w: Workspace; program: string }) {
  const { w } = props;
  const close = () => w.studio.closeGuard.set(null);

  return (
    <ModalSurface variant="modal" testID="close-guard-dialog" maxWidth={420} padding={18} gap={12} onClose={close}>
      <View style={{ gap: 12 }}>
        <View style={{ ...row, gap: 8 }}>
          <StatusDot tone="pending" size={6} />
          <Text style={{ fontSize: fontScale().lg, fontWeight: 700, color: colors().ink }}>
            {t('closeGuard.title')}
          </Text>
        </View>
        <Text style={{ fontSize: fontScale().base, color: colors().secondary, lineHeight: 19 }}>
          {t('closeGuard.body', { program: props.program })}
        </Text>
        <View style={{ ...row, justifyContent: 'flex-end', gap: 8 }}>
          <Action size="sm" variant="ghost" id="cancel-close-pane" text={t('closeGuard.cancel')} on={close} />
          <Action size="sm" danger id="confirm-force-close" text={t('closeGuard.force')} on={() => w.studio.forceCloseGuarded()} />
        </View>
      </View>
    </ModalSurface>
  );
}
