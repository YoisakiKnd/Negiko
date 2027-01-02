import { Storage } from 'nsh';
import * as negikoNative from 'negiko-native';

export type MobileIdentity = {
  ed25519_secret_b64: string;
  ed25519_pubkey_b64: string;
  x25519_secret_b64: string;
  x25519_pubkey_b64: string;
};

export type PairedMacCredential = {
  device_id: string;
  session_token: string;
  node_display_name: string;
  node_ed25519_pubkey_b64: string;
  node_x25519_pubkey_b64: string;
  lan_url?: string;
  node_id?: string;
  paired_at_ms: number;
};

export type MobileApprovalPayload = {
  device_id: string;
  kind: string;
  session_id: string;
  request_id: string;
  choice: string;
  timestamp_ms: number;
};

export type ParsedPairingUri = {
  ticket_id: string;
  pin: string;
  lan_url: string;
  node_ed25519_pubkey_b64?: string;
  node_x25519_pubkey_b64?: string;
};

const IDENTITY_KEY = 'negiko.mobile.identity';
const PAIRED_KEY = 'negiko.mobile.paired';
const HUB_CREDS_KEY = 'negiko.mobile.hub.creds';

// Use only the audited native implementation. Never silently invent key
// material, signatures or unauthenticated ciphertext in a JS fallback.
export function generateIdentity(): MobileIdentity {
  return JSON.parse(negikoNative.generateMobileIdentity()) as MobileIdentity;
}

export async function loadOrCreateIdentity(): Promise<MobileIdentity> {
  const saved = await Storage.getItem(IDENTITY_KEY);
  if (saved) {
    const parsed = JSON.parse(saved) as MobileIdentity;
    if (parsed.ed25519_secret_b64 && parsed.ed25519_pubkey_b64 &&
        parsed.x25519_secret_b64 && parsed.x25519_pubkey_b64) return parsed;
  }
  const created = generateIdentity();
  await Storage.setItem(IDENTITY_KEY, JSON.stringify(created));
  return created;
}

export function signApproval(secret: string, p: MobileApprovalPayload): string {
  return negikoNative.signMobileApproval(
    secret, p.device_id, p.kind, p.session_id, p.request_id, p.choice, p.timestamp_ms,
  );
}

export function verifyApproval(publicKey: string, p: MobileApprovalPayload, signature: string): boolean {
  return negikoNative.verifyMobileApproval(
    publicKey, p.device_id, p.kind, p.session_id, p.request_id, p.choice, p.timestamp_ms, signature,
  );
}

type Envelope = { e2ee: boolean; device_id: string; nonce_b64: string; ciphertext_b64: string };
export function encryptEnvelope(peer: string, secret: string, plaintext: string, deviceId: string): string {
  const sealed = JSON.parse(negikoNative.encryptMobileEnvelope(secret, peer, plaintext)) as Envelope;
  return JSON.stringify({ ...sealed, e2ee: true, device_id: deviceId });
}

export function decryptEnvelope(peer: string, secret: string, envelope: string, deviceId: string): string {
  const sealed = JSON.parse(envelope) as Envelope;
  if (sealed.e2ee !== true || sealed.device_id !== deviceId) throw Error('Unexpected mobile envelope');
  return negikoNative.decryptMobileEnvelope(secret, peer, sealed.nonce_b64, sealed.ciphertext_b64);
}

export function parsePairingUri(raw: string): ParsedPairingUri | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const normalized = trimmed.startsWith('negiko://')
      ? trimmed.replace(/^negiko:\/\//, 'https://negiko.local/')
      : trimmed;
    const u = new URL(normalized);
    const params = u.searchParams;
    const ticket_id = params.get('ticket_id') ?? params.get('ticket') ?? '';
    const pin = params.get('pin') ?? '';
    const lan_url = params.get('lan') ?? params.get('url') ?? params.get('host') ?? '';
    const node_ed25519_pubkey_b64 = params.get('pub') ?? params.get('ed25519') ?? params.get('pk') ?? undefined;
    const node_x25519_pubkey_b64 = params.get('xpub') ?? params.get('x25519') ?? undefined;
    if (!ticket_id && !pin) return null;
    return { ticket_id, pin, lan_url, node_ed25519_pubkey_b64, node_x25519_pubkey_b64 };
  } catch {
    return null;
  }
}

export async function loadPairedCredential(): Promise<PairedMacCredential | null> {
  try {
    const raw = await Storage.getItem(PAIRED_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PairedMacCredential;
    if (parsed && parsed.device_id && parsed.session_token) return parsed;
  } catch {
    /* ignore */
  }
  return null;
}

export async function savePairedCredential(cred: PairedMacCredential | null): Promise<void> {
  if (!cred) {
    await Storage.removeItem(PAIRED_KEY);
    return;
  }
  await Storage.setItem(PAIRED_KEY, JSON.stringify(cred));
}

export async function loadHubMobileCreds(): Promise<Record<string, PairedMacCredential>> {
  try {
    const raw = await Storage.getItem(HUB_CREDS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, PairedMacCredential>;
    if (parsed && typeof parsed === 'object') return parsed;
  } catch {
    /* ignore */
  }
  return {};
}

export async function saveHubMobileCreds(creds: Record<string, PairedMacCredential>): Promise<void> {
  await Storage.setItem(HUB_CREDS_KEY, JSON.stringify(creds));
}
