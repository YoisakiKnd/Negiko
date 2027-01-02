import { platform, Scroll, signal, Text, View } from 'nsh';
import { colors } from '../theme';
import { hubOrigin } from '../Transport';
import { t } from '../i18n';
import type { MobilePairClaimed } from '../types';
import type { Workspace } from '../workspace';
import { Action, Field, SectionBlock, label, row, wrap } from '../components/kit';
import { FluidReveal } from '../design/Primitives';
import { MobileSheetSurface } from './MobileSheetSurface';
import { loadOrCreateIdentity, parsePairingUri } from './mobileCrypto';
import { hapticNotify } from './haptics';

function defaultDeviceName(): string {
  if (platform.os === 'ios') return 'iPhone';
  if (platform.os === 'android') return 'Android Phone';
  return 'Negiko Mobile';
}

export function MobilePairingSheet(props: { w: Workspace; close: () => void }) {
  const { w, close } = props;
  const uri = signal('');
  const lanUrl = signal('');
  const ticketId = signal('');
  const pin = signal('');
  const deviceName = signal(defaultDeviceName());
  const manualOpen = signal(false);
  const submitting = signal(false);
  const error = signal('');

  const applyUri = () => {
    const parsed = parsePairingUri(uri());
    if (!parsed) {
      error.set(t('mobile.pairInvalidUri'));
      return;
    }
    error.set('');
    if (parsed.ticket_id) ticketId.set(parsed.ticket_id);
    if (parsed.pin) pin.set(parsed.pin);
    if (parsed.lan_url) lanUrl.set(parsed.lan_url);
  };

  const claim = () => {
    if (submitting()) return;
    error.set('');
    let effectiveTicket = ticketId().trim();
    let effectivePin = pin().trim();
    let effectiveLan = lanUrl().trim();
    if (uri().trim()) {
      const parsed = parsePairingUri(uri());
      if (parsed) {
        if (!effectiveTicket) effectiveTicket = parsed.ticket_id;
        if (!effectivePin) effectivePin = parsed.pin;
        if (!effectiveLan) effectiveLan = parsed.lan_url;
      }
    }
    if (!effectiveTicket || !/^[0-9]{6}$/.test(effectivePin)) {
      error.set(t('mobile.pairNeedPin'));
      return;
    }
    submitting.set(true);
    void (async () => {
      try {
        const identity = await loadOrCreateIdentity();
        const body = {
          ticket_id: effectiveTicket,
          pin: effectivePin,
          device_name: deviceName().trim() || defaultDeviceName(),
          platform: platform.os === 'ios' || platform.os === 'android' ? platform.os : 'web',
          ed25519_pubkey_b64: identity.ed25519_pubkey_b64,
          x25519_pubkey_b64: identity.x25519_pubkey_b64,
        };
        let claimed: MobilePairClaimed | null = null;
        if (effectiveLan) {
          effectiveLan = hubOrigin(effectiveLan);
          const res = await fetch(effectiveLan + '/api/v1/mobile/claim', {
            method: 'POST',
            redirect: 'error',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          });
          if (!res.ok) throw Error('Pairing rejected: HTTP ' + res.status);
          claimed = (await res.json()) as MobilePairClaimed;
        } else {
          const reply = await w.requestMobileNode({ op: 'mobile.pair_claim', ...body });
          if (reply.op !== 'mobile.pair_claimed') {
            throw Error('Unexpected mobile pair response');
          }
          claimed = reply;
        }
        const expected = parsePairingUri(uri());
        if (
          (expected?.node_ed25519_pubkey_b64 &&
            expected.node_ed25519_pubkey_b64 !== claimed.node_ed25519_pubkey_b64) ||
          (expected?.node_x25519_pubkey_b64 &&
            expected.node_x25519_pubkey_b64 !== claimed.node_x25519_pubkey_b64)
        ) {
          throw Error('Pairing identity does not match QR code');
        }
        await w.savePairedMobileCred({
          device_id: claimed.device_id,
          session_token: claimed.session_token,
          node_display_name: claimed.node_display_name,
          node_ed25519_pubkey_b64: claimed.node_ed25519_pubkey_b64,
          node_x25519_pubkey_b64: claimed.node_x25519_pubkey_b64,
          lan_url: effectiveLan || undefined,
          paired_at_ms: Date.now(),
        });
        hapticNotify('success');
        w.pushToast({
          title: t('mobile.pairSuccess'),
          detail: claimed.node_display_name,
          tone: 'success',
        });
        void w.refreshMobileState();
        close();
      } catch (e) {
        hapticNotify('error');
        error.set(e instanceof Error ? e.message : String(e));
      } finally {
        submitting.set(false);
      }
    })();
  };

  return (
    <MobileSheetSurface
      testID="mobile-pairing-sheet"
      title={t('mobile.pairSheetTitle')}
      icon="qrCode"
      closeId="mobile-pair-close"
      maxHeight="88%"
      close={close}
    >
      <If when={error()}>
        <Text style={{ fontSize: 12, color: colors().danger }}>{error()}</Text>
      </If>

      <Scroll
        style={{ flexShrink: 1 }}
        keyboardShouldPersistTaps="handled"
        contentStyle={{ gap: 12, paddingBottom: 8 }}
      >
        <SectionBlock first title={t('mobile.pairByUri')}>
          <Field
            id="mobile-pair-uri-input"
            title={t('mobile.pairUriField')}
            value={uri}
            placeholder="negiko://pair?ticket=...&pin=123456&lan=http://192.168.1.5:18420"
            submit={applyUri}
          />
          <View style={wrap}>
            <Action
              size="xs"
              variant="subtle"
              id="mobile-pair-parse-btn"
              text={t('mobile.pairParseUri')}
              on={applyUri}
            />
          </View>
        </SectionBlock>

        <Action
          primary
          id="mobile-pair-submit-btn"
          disabled={submitting()}
          text={submitting() ? t('common.loading') : t('mobile.pairSubmit')}
          on={claim}
        />

        <View style={{ ...row, paddingTop: 2 }}>
          <Action
            size="xs"
            variant="ghost"
            icon="chevronDown"
            id="mobile-pair-manual-toggle"
            active={manualOpen()}
            text={t('mobile.pairManualToggle')}
            on={() => manualOpen.update((v) => !v)}
          />
        </View>

        <If when={manualOpen()}>
          <FluidReveal offsetY={-4}>
            <SectionBlock title={t('mobile.pairByPin')}>
              <Field
                id="mobile-pair-host-input"
                title={t('mobile.pairHostField')}
                value={lanUrl}
                placeholder="http://192.168.1.10:18420"
              />
              <Field
                id="mobile-pair-ticket-input"
                title={t('mobile.pairTicketField')}
                value={ticketId}
                placeholder="ticket-..."
              />
              <Field
                id="mobile-pair-pin-input"
                title={t('mobile.pairPinField')}
                value={pin}
                placeholder="482910"
                submit={claim}
              />
              <Field
                id="mobile-pair-device-name"
                title={t('mobile.pairDeviceName')}
                value={deviceName}
                placeholder={defaultDeviceName()}
                submit={claim}
              />
            </SectionBlock>
          </FluidReveal>
        </If>

        <Text style={label}>{t('mobile.pairCryptoHint')}</Text>
      </Scroll>
    </MobileSheetSurface>
  );
}
