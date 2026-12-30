use anyhow::{Context, Result, anyhow};
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, STANDARD_NO_PAD},
};
use chacha20poly1305::{
    ChaCha20Poly1305, KeyInit, Nonce,
    aead::{Aead, AeadCore, Payload},
};
use rand::{RngCore, rngs::OsRng};
use sha2::{Digest, Sha256};

pub fn token(prefix: &str) -> String {
    let mut bytes = [0; 32];
    OsRng.fill_bytes(&mut bytes);
    format!("{prefix}{}", hex::encode(bytes))
}

pub fn digest(token: &str) -> String {
    hex::encode(Sha256::digest(token))
}

pub fn hash_password(password: &str) -> Result<String> {
    Argon2::default()
        .hash_password(password.as_bytes(), &SaltString::generate(&mut OsRng))
        .map(|h| h.to_string())
        .map_err(|_| anyhow!("password hashing failed"))
}

pub fn verify_password(password: &str, hash: &str) -> bool {
    PasswordHash::new(hash).is_ok_and(|h| {
        Argon2::default()
            .verify_password(password.as_bytes(), &h)
            .is_ok()
    })
}

pub struct Vault(ChaCha20Poly1305);

fn parse_key(s: &str) -> Result<[u8; 32]> {
    hex::decode(s)
        .or_else(|_| STANDARD.decode(s))
        .or_else(|_| STANDARD_NO_PAD.decode(s))
        .ok()
        .and_then(|b| b.try_into().ok())
        .context("NEGIKO_MASTER_KEY must encode 32 bytes (hex or base64)")
}

impl Vault {
    pub fn new(dev_key: Option<[u8; 32]>) -> Result<Self> {
        let key = match dev_key {
            Some(key) => key,
            None => parse_key(
                &std::env::var("NEGIKO_MASTER_KEY").context("NEGIKO_MASTER_KEY is required")?,
            )?,
        };
        Ok(Self(ChaCha20Poly1305::new(&key.into())))
    }

    // Associated data binds each ciphertext to its provider and column.
    pub fn seal(&self, label: &str, bytes: &[u8]) -> Result<Vec<u8>> {
        let nonce = ChaCha20Poly1305::generate_nonce(&mut OsRng);
        let mut blob = nonce.to_vec();
        blob.extend(
            self.0
                .encrypt(
                    &nonce,
                    Payload {
                        msg: bytes,
                        aad: label.as_bytes(),
                    },
                )
                .map_err(|_| anyhow!("encryption failed"))?,
        );
        Ok(blob)
    }

    pub fn open(&self, label: &str, blob: &[u8]) -> Result<Vec<u8>> {
        let (nonce, msg) = blob.split_at_checked(12).context("invalid ciphertext")?;
        self.0
            .decrypt(
                Nonce::from_slice(nonce),
                Payload {
                    msg,
                    aad: label.as_bytes(),
                },
            )
            .map_err(|_| anyhow!("decryption failed"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn key_formats_and_authenticated_storage() {
        let key = [42; 32];
        for encoded in [
            hex::encode(key),
            STANDARD.encode(key),
            STANDARD_NO_PAD.encode(key),
        ] {
            assert_eq!(parse_key(&encoded).unwrap(), key);
        }
        assert!(parse_key("short").is_err());
        let v = Vault::new(Some(key)).unwrap();
        let mut blob = v.seal("a", b"secret").unwrap();
        assert_ne!(blob, v.seal("a", b"secret").unwrap());
        assert_eq!(v.open("a", &blob).unwrap(), b"secret");
        assert!(v.open("b", &blob).is_err());
        blob[12] ^= 1;
        assert!(v.open("a", &blob).is_err());
    }
}
