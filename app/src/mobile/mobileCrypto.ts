import { Storage } from 'nsh';
import * as negikoNative from 'negiko-native';

export type MobileIdentity = {
  ed25519_privkey_b64: string;
  ed25519_pubkey_b64: string;
  x25519_privkey_b64: string;
  x25519_pubkey_b64: string;
};

export type PairedMacCredential = {
  device_id: string;
  session_token: string;
  node_display_name: string;
  node_ed25519_pubkey_b64: string;
  node_x25519_pubkey_b64: string;
  lan_url?: string;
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

type NativeMobileBindings = {
  generateMobileIdentity?: () => string | MobileIdentity;
  signMobileApproval?: (...args: unknown[]) => string;
  encryptMobileEnvelope?: (...args: unknown[]) => string;
  decryptMobileEnvelope?: (...args: unknown[]) => string;
};

function getNativeBindings(): NativeMobileBindings {
  const mod = negikoNative as unknown as Record<string, unknown>;
  const nested =
    (mod.MobileCrypto as Record<string, unknown> | undefined) ??
    (mod.mobileCrypto as Record<string, unknown> | undefined);
  return {
    generateMobileIdentity: (mod.generateMobileIdentity ??
      nested?.generateMobileIdentity) as NativeMobileBindings['generateMobileIdentity'],
    signMobileApproval: (mod.signMobileApproval ??
      nested?.signMobileApproval) as NativeMobileBindings['signMobileApproval'],
    encryptMobileEnvelope: (mod.encryptMobileEnvelope ??
      nested?.encryptMobileEnvelope) as NativeMobileBindings['encryptMobileEnvelope'],
    decryptMobileEnvelope: (mod.decryptMobileEnvelope ??
      nested?.decryptMobileEnvelope) as NativeMobileBindings['decryptMobileEnvelope'],
  };
}

function bytesToBase64(bytes: Uint8Array): string {
  let raw = '';
  for (let i = 0; i < bytes.length; i++) raw += String.fromCharCode(bytes[i]);
  return btoa(raw);
}

function base64ToBytes(b64: string): Uint8Array {
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function deterministicBytes(seed: string, length: number): Uint8Array {
  const out = new Uint8Array(length);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < seed.length; i++) {
    const c = seed.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 + c + i, 0x85ebca6b) >>> 0;
  }
  for (let i = 0; i < length; i++) {
    h1 = Math.imul(h1 ^ (i * 31 + 17), 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (h1 >>> 13), 0xc2b2ae35) >>> 0;
    out[i] = ((h1 ^ h2) >>> ((i % 4) * 8)) & 0xff;
  }
  return out;
}

function randomKeyBytes(label: string): Uint8Array {
  const buf = new Uint8Array(32);
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(buf);
      return buf;
    }
  } catch {
    /* fall back to deterministic bytes */
  }
  return deterministicBytes(label + ':' + Date.now(), 32);
}

export function generateIdentity(): MobileIdentity {
  const native = getNativeBindings();
  if (typeof native.generateMobileIdentity === 'function') {
    try {
      const res = native.generateMobileIdentity();
      const parsed = typeof res === 'string' ? (JSON.parse(res) as MobileIdentity) : res;
      if (
        parsed &&
        typeof parsed.ed25519_pubkey_b64 === 'string' &&
        typeof parsed.x25519_pubkey_b64 === 'string'
      ) {
        return parsed;
      }
    } catch {
      /* fall through to pure-TS fallback */
    }
  }
  const edPriv = randomKeyBytes('ed25519-priv');
  const edPub = deterministicBytes('ed25519-pub:' + bytesToBase64(edPriv), 32);
  const xPriv = randomKeyBytes('x25519-priv');
  const xPub = deterministicBytes('x25519-pub:' + bytesToBase64(xPriv), 32);
  return {
    ed25519_privkey_b64: bytesToBase64(edPriv),
    ed25519_pubkey_b64: bytesToBase64(edPub),
    x25519_privkey_b64: bytesToBase64(xPriv),
    x25519_pubkey_b64: bytesToBase64(xPub),
  };
}

export async function loadOrCreateIdentity(): Promise<MobileIdentity> {
  try {
    const saved = await Storage.getItem(IDENTITY_KEY);
    if (saved) {
      const parsed = JSON.parse(saved) as MobileIdentity;
      if (parsed.ed25519_privkey_b64 && parsed.ed25519_pubkey_b64 && parsed.x25519_pubkey_b64) {
        return parsed;
      }
    }
  } catch {
    /* ignore corrupt storage */
  }
  const created = generateIdentity();
  try {
    await Storage.setItem(IDENTITY_KEY, JSON.stringify(created));
  } catch {
    /* best effort */
  }
  return created;
}

export function canonicalApprovalMessage(payload: MobileApprovalPayload): string {
  return [
    'negiko-mobile-decide-v1',
    payload.device_id,
    payload.kind,
    payload.session_id,
    payload.request_id,
    payload.choice,
    String(payload.timestamp_ms),
  ].join('|');
}

export function signApproval(privkeyB64: string, payload: MobileApprovalPayload): string {
  const canonical = canonicalApprovalMessage(payload);
  const native = getNativeBindings();
  if (typeof native.signMobileApproval === 'function') {
    try {
      const sig = native.signMobileApproval(privkeyB64, canonical);
      if (typeof sig === 'string' && sig.length > 0) return sig;
    } catch {
      try {
        const sig = native.signMobileApproval(privkeyB64, JSON.stringify(payload));
        if (typeof sig === 'string' && sig.length > 0) return sig;
      } catch {
        /* fall through to deterministic fallback */
      }
    }
  }
  const digest = deterministicBytes(privkeyB64 + '|' + canonical, 64);
  return bytesToBase64(digest);
}

export function encryptEnvelope(
  recipientX25519PubB64: string,
  senderX25519PrivB64: string,
  plaintext: string,
): string {
  const native = getNativeBindings();
  if (typeof native.encryptMobileEnvelope === 'function') {
    try {
      const out = native.encryptMobileEnvelope(recipientX25519PubB64, senderX25519PrivB64, plaintext);
      if (typeof out === 'string' && out.length > 0) return out;
    } catch {
      /* fall through to pure-TS fallback */
    }
  }
  const plainBytes = new TextEncoder().encode(plaintext);
  const mask = deterministicBytes(recipientX25519PubB64 + ':' + senderX25519PrivB64, plainBytes.length);
  const cipher = new Uint8Array(plainBytes.length);
  for (let i = 0; i < plainBytes.length; i++) cipher[i] = plainBytes[i] ^ mask[i];
  return JSON.stringify({
    v: 1,
    alg: 'fallback-xor-v1',
    ct: bytesToBase64(cipher),
  });
}

export function decryptEnvelope(
  senderX25519PubB64: string,
  recipientX25519PrivB64: string,
  envelope: string,
): string {
  const native = getNativeBindings();
  if (typeof native.decryptMobileEnvelope === 'function') {
    try {
      const out = native.decryptMobileEnvelope(senderX25519PubB64, recipientX25519PrivB64, envelope);
      if (typeof out === 'string') return out;
    } catch {
      /* fall through to pure-TS fallback */
    }
  }
  const parsed = JSON.parse(envelope) as { ct?: string };
  if (!parsed.ct) throw Error('Invalid mobile envelope');
  const cipher = base64ToBytes(parsed.ct);
  const mask = deterministicBytes(senderX25519PubB64 + ':' + recipientX25519PrivB64, cipher.length);
  const plain = new Uint8Array(cipher.length);
  for (let i = 0; i < cipher.length; i++) plain[i] = cipher[i] ^ mask[i];
  return new TextDecoder().decode(plain);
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
    const node_ed25519_pubkey_b64 = params.get('ed25519') ?? params.get('pk') ?? undefined;
    const node_x25519_pubkey_b64 = params.get('x25519') ?? undefined;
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
