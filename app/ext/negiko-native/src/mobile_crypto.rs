#![forbid(unsafe_code)]

use base64::{Engine, engine::general_purpose::STANDARD};
use chacha20poly1305::{ChaCha20Poly1305, KeyInit, aead::Aead};
use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use nsh_core::prelude::*;
use sha2::{Digest, Sha256};
use x25519_dalek::{PublicKey, StaticSecret};

use super::{error, json};

fn random<const N: usize>() -> Result<[u8; N], String> {
    let mut bytes = [0; N];
    getrandom::getrandom(&mut bytes).map_err(error)?;
    Ok(bytes)
}

fn decode<const N: usize>(value: &str) -> Result<[u8; N], String> {
    let mut bytes = [0; N];
    if STANDARD.decode_slice(value, &mut bytes).ok() != Some(N) {
        return Err(format!("expected {N} base64-encoded bytes"));
    }
    Ok(bytes)
}

fn approval(
    device_id: &str,
    kind: &str,
    session_id: &str,
    request_id: &str,
    choice: &str,
    timestamp_ms: f64,
) -> Result<String, String> {
    if !timestamp_ms.is_finite() {
        return Err("invalid approval timestamp".into());
    }
    Ok(format!(
        "negiko-mobile-approve-v1:{device_id}:{kind}:{session_id}:{request_id}:{choice}:{}",
        timestamp_ms as i64
    ))
}

fn cipher(secret: &str, peer: &str) -> Result<ChaCha20Poly1305, String> {
    let secret = StaticSecret::from(decode::<32>(secret)?);
    let peer = PublicKey::from(decode::<32>(peer)?);
    let shared = secret.diffie_hellman(&peer);
    if !shared.was_contributory() {
        return Err("invalid X25519 peer key".into());
    }
    let key = Sha256::new()
        .chain_update(b"negiko-mobile-e2ee-v1")
        .chain_update(shared.as_bytes())
        .finalize();
    ChaCha20Poly1305::new_from_slice(&key).map_err(error)
}

#[module]
/// Mobile identity, approval and envelope helpers for all clients.
pub struct MobileCrypto;

#[module(flat)]
impl MobileCrypto {
    /// Generate independent signing and encryption keypairs. Keep the secret fields private.
    pub fn generate_mobile_identity() -> Result<String, String> {
        let signing = SigningKey::from_bytes(&random()?);
        let secret = StaticSecret::from(random::<32>()?);
        json(&serde_json::json!({
            "ed25519_secret_b64": STANDARD.encode(signing.as_bytes()),
            "ed25519_pubkey_b64": STANDARD.encode(signing.verifying_key().as_bytes()),
            "x25519_secret_b64": STANDARD.encode(secret.as_bytes()),
            "x25519_pubkey_b64": STANDARD.encode(PublicKey::from(&secret).as_bytes()),
        }))
    }

    /// Sign a v1 approval and return its standard base64 signature.
    pub fn sign_mobile_approval(
        ed25519_secret_b64: String,
        device_id: String,
        kind: String,
        session_id: String,
        request_id: String,
        choice: String,
        timestamp_ms: f64,
    ) -> Result<String, String> {
        let key = SigningKey::from_bytes(&decode(&ed25519_secret_b64)?);
        let message = approval(
            &device_id,
            &kind,
            &session_id,
            &request_id,
            &choice,
            timestamp_ms,
        )?;
        Ok(STANDARD.encode(key.sign(message.as_bytes()).to_bytes()))
    }

    /// Return false for malformed input or a signature that does not match this approval.
    #[allow(clippy::too_many_arguments)]
    pub fn verify_mobile_approval(
        ed25519_pubkey_b64: String,
        device_id: String,
        kind: String,
        session_id: String,
        request_id: String,
        choice: String,
        timestamp_ms: f64,
        signature_b64: String,
    ) -> bool {
        let Ok(public) = decode(&ed25519_pubkey_b64) else {
            return false;
        };
        let Ok(key) = VerifyingKey::from_bytes(&public) else {
            return false;
        };
        let Ok(signature) = decode(&signature_b64) else {
            return false;
        };
        let Ok(message) = approval(
            &device_id,
            &kind,
            &session_id,
            &request_id,
            &choice,
            timestamp_ms,
        ) else {
            return false;
        };
        key.verify_strict(message.as_bytes(), &Signature::from_bytes(&signature))
            .is_ok()
    }

    /// Return a JSON envelope containing a fresh nonce and authenticated ciphertext.
    pub fn encrypt_mobile_envelope(
        my_x25519_secret_b64: String,
        peer_x25519_pubkey_b64: String,
        plaintext: String,
    ) -> Result<String, String> {
        let cipher = cipher(&my_x25519_secret_b64, &peer_x25519_pubkey_b64)?;
        let nonce = random::<12>()?;
        let ciphertext = cipher
            .encrypt((&nonce).into(), plaintext.as_bytes())
            .map_err(error)?;
        json(&serde_json::json!({
            "nonce_b64": STANDARD.encode(nonce),
            "ciphertext_b64": STANDARD.encode(ciphertext),
        }))
    }

    /// Authenticate the envelope before returning UTF-8 plaintext.
    pub fn decrypt_mobile_envelope(
        my_x25519_secret_b64: String,
        peer_x25519_pubkey_b64: String,
        nonce_b64: String,
        ciphertext_b64: String,
    ) -> Result<String, String> {
        let cipher = cipher(&my_x25519_secret_b64, &peer_x25519_pubkey_b64)?;
        let nonce = decode::<12>(&nonce_b64)?;
        let ciphertext = STANDARD.decode(ciphertext_b64).map_err(error)?;
        let plaintext = cipher
            .decrypt((&nonce).into(), ciphertext.as_slice())
            .map_err(|_| "mobile envelope authentication failed")?;
        String::from_utf8(plaintext).map_err(error)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn identity() -> HashMap<String, String> {
        serde_json::from_str(&MobileCrypto::generate_mobile_identity().unwrap()).unwrap()
    }

    #[test]
    fn identities_have_independent_keypairs() {
        let first = identity();
        let second = identity();
        for field in [
            "ed25519_secret_b64",
            "ed25519_pubkey_b64",
            "x25519_secret_b64",
            "x25519_pubkey_b64",
        ] {
            decode::<32>(&first[field]).unwrap();
            assert_ne!(first[field], second[field]);
        }
        assert_ne!(first["ed25519_secret_b64"], first["x25519_secret_b64"]);
    }

    #[test]
    fn approval_signs_exact_v1_bytes_and_rejects_tampering() {
        let id = identity();
        let timestamp = 1_777_888_999_000.5;
        let signature = MobileCrypto::sign_mobile_approval(
            id["ed25519_secret_b64"].clone(),
            "手机".into(),
            "tool".into(),
            "s".into(),
            "r".into(),
            "allow".into(),
            timestamp,
        )
        .unwrap();
        let key = VerifyingKey::from_bytes(&decode(&id["ed25519_pubkey_b64"]).unwrap()).unwrap();
        key.verify_strict(
            "negiko-mobile-approve-v1:手机:tool:s:r:allow:1777888999000".as_bytes(),
            &Signature::from_bytes(&decode(&signature).unwrap()),
        )
        .unwrap();
        let verify = |choice: &str, sig: &str| {
            MobileCrypto::verify_mobile_approval(
                id["ed25519_pubkey_b64"].clone(),
                "手机".into(),
                "tool".into(),
                "s".into(),
                "r".into(),
                choice.into(),
                timestamp,
                sig.into(),
            )
        };
        assert!(verify("allow", &signature));
        assert!(!verify("deny", &signature));
        assert!(!verify("allow", "not base64"));
    }

    #[test]
    fn envelope_round_trips_between_peers_and_authenticates_ciphertext() {
        let alice = identity();
        let bob = identity();
        let message = "Hello, 世界!";
        let encrypt = || -> HashMap<String, String> {
            let envelope = MobileCrypto::encrypt_mobile_envelope(
                alice["x25519_secret_b64"].clone(),
                bob["x25519_pubkey_b64"].clone(),
                message.into(),
            )
            .unwrap();
            serde_json::from_str(&envelope).unwrap()
        };
        let envelope = encrypt();
        let nonce = &envelope["nonce_b64"];
        decode::<12>(nonce).unwrap();
        assert_ne!(nonce, &encrypt()["nonce_b64"]);
        let decrypt = |ciphertext| {
            MobileCrypto::decrypt_mobile_envelope(
                bob["x25519_secret_b64"].clone(),
                alice["x25519_pubkey_b64"].clone(),
                nonce.clone(),
                ciphertext,
            )
        };
        assert_eq!(
            decrypt(envelope["ciphertext_b64"].clone()).unwrap(),
            message
        );
        let mut tampered = STANDARD.decode(&envelope["ciphertext_b64"]).unwrap();
        tampered[0] ^= 1;
        assert!(decrypt(STANDARD.encode(tampered)).is_err());
        assert!(
            MobileCrypto::encrypt_mobile_envelope(
                alice["x25519_secret_b64"].clone(),
                STANDARD.encode([0; 32]),
                message.into(),
            )
            .is_err()
        );
    }
}
