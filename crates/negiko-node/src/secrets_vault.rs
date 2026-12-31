//! Vault contents are authenticated as one document. Plaintext is never put
//! into persisted definitions; resolve a copy just before starting a client.
use crate::{NodeHandle, Op, Origin, settings_store::atomic_write};
use anyhow::{Context, Result, anyhow, bail, ensure};
use chacha20poly1305::{
    AeadCore, KeyInit, XChaCha20Poly1305, XNonce,
    aead::{Aead, OsRng},
};
use negiko_protocol::{McpTransport, SecretMeta};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use zeroize::{Zeroize, Zeroizing};

const MASK: &str = "••••••••";
const PREFIX: &str = "${SECRET:";
fn valid(s: &str) -> bool {
    (1..=64).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
}
pub(crate) fn is_placeholder(s: &str) -> bool {
    s.strip_prefix(PREFIX)
        .and_then(|s| s.strip_suffix('}'))
        .is_some_and(valid)
}

#[derive(Deserialize, Serialize)]
struct Secret {
    value: String,
    updated_at_ms: i64,
}
impl Drop for Secret {
    fn drop(&mut self) {
        self.value.zeroize();
    }
}
type Entries = BTreeMap<String, Secret>;

#[derive(Clone)]
pub(crate) struct SecretsVault {
    dir: PathBuf,
    lock: Arc<Mutex<()>>,
}
impl SecretsVault {
    pub fn new(dir: &Path) -> Self {
        Self {
            dir: dir.into(),
            lock: Arc::default(),
        }
    }
    fn cipher(&self, create: bool) -> Result<XChaCha20Poly1305> {
        let path = self.dir.join("vault.key");
        if create && !path.try_exists()? {
            let mut key = XChaCha20Poly1305::generate_key(&mut OsRng);
            let mut temp = tempfile::NamedTempFile::new_in(&self.dir)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                temp.as_file()
                    .set_permissions(fs::Permissions::from_mode(0o600))?;
            }
            temp.write_all(&key)?;
            key.as_mut_slice().zeroize();
            temp.as_file().sync_all()?;
            if let Err(err) = temp.persist_noclobber(&path)
                && err.error.kind() != std::io::ErrorKind::AlreadyExists
            {
                return Err(err.error.into());
            }
        }
        let meta = path.symlink_metadata()?;
        ensure!(meta.is_file() && meta.len() == 32, "invalid vault key");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            ensure!(
                meta.permissions().mode() & 0o777 == 0o600,
                "vault.key requires mode 0600"
            );
        }
        let key = Zeroizing::new(fs::read(path)?);
        XChaCha20Poly1305::new_from_slice(&key).map_err(|_| anyhow!("invalid vault key"))
    }
    fn load(&self) -> Result<Entries> {
        let path = self.dir.join("secrets.vault");
        if !path.try_exists()? {
            return Ok(Entries::new());
        }
        let bytes = fs::read(path)?;
        ensure!(bytes.len() >= 24 + 16, "invalid vault");
        let (nonce, ciphertext) = bytes.split_at(24);
        let plain = Zeroizing::new(
            self.cipher(false)?
                .decrypt(XNonce::from_slice(nonce), ciphertext)
                .map_err(|_| anyhow!("vault authentication failed"))?,
        );
        serde_json::from_slice(&plain).map_err(|_| anyhow!("invalid vault data"))
    }
    fn save(&self, entries: &Entries) -> Result<()> {
        let nonce = XChaCha20Poly1305::generate_nonce(&mut OsRng);
        let plain = Zeroizing::new(serde_json::to_vec(entries)?);
        let encrypted = self
            .cipher(true)?
            .encrypt(&nonce, plain.as_slice())
            .map_err(|_| anyhow!("vault encryption failed"))?;
        atomic_write(
            &self.dir.join("secrets.vault"),
            &[nonce.as_slice(), &encrypted].concat(),
        )
    }
    pub fn dispatch(&self, op: Op) -> Result<Op> {
        let _lock = self.lock.lock().unwrap();
        let mut entries = self.load()?;
        match op {
            Op::SecretsList => (),
            Op::SecretsSet { name, value } => {
                ensure!(
                    valid(&name) && !value.is_empty() && value.len() <= 65536,
                    "invalid secret name or length"
                );
                entries.insert(
                    name,
                    Secret {
                        value,
                        updated_at_ms: chrono::Utc::now().timestamp_millis(),
                    },
                );
                self.save(&entries)?;
            }
            Op::SecretsDelete { name } => {
                ensure!(valid(&name), "invalid secret name");
                if entries.remove(&name).is_some() {
                    self.save(&entries)?;
                }
            }
            _ => bail!("not a vault request"),
        }
        Ok(Op::SecretsEntries {
            secrets: entries
                .into_iter()
                .map(|(name, s)| SecretMeta {
                    name,
                    updated_at_ms: s.updated_at_ms,
                    hint: MASK.into(),
                })
                .collect(),
        })
    }
    pub fn lookup(&self, name: &str) -> Result<Zeroizing<String>> {
        let name = if is_placeholder(name) {
            &name[PREFIX.len()..name.len() - 1]
        } else {
            name
        };
        ensure!(valid(name), "invalid secret name");
        let _lock = self.lock.lock().unwrap();
        Ok(Zeroizing::new(
            self.load()?
                .get(name)
                .context("secret not found")?
                .value
                .clone(),
        ))
    }
}

#[derive(Default, PartialEq)]
pub(crate) struct Redactions(Zeroizing<Vec<String>>);
impl Redactions {
    pub fn resolve(
        map: &mut BTreeMap<String, String>,
        vault: Option<&SecretsVault>,
    ) -> Result<Self> {
        let mut redactions = Self::default();
        for text in map.values_mut().filter(|v| v.contains(PREFIX)) {
            let vault = vault.context("vault references require a local client")?;
            let mut expanded = String::new();
            let mut rest = text.as_str();
            while let Some((before, tail)) = rest.split_once(PREFIX) {
                let (name, after) = tail.split_once('}').context("invalid vault reference")?;
                let secret = vault.lookup(name)?;
                expanded.push_str(before);
                expanded.push_str(&secret);
                redactions.0.push(secret.to_string());
                rest = after;
            }
            expanded.push_str(rest);
            *text = expanded;
        }
        redactions.0.sort();
        redactions.0.dedup();
        redactions.0.sort_by_key(|s| std::cmp::Reverse(s.len()));
        Ok(redactions)
    }
    pub fn clean(&self, text: &mut String) {
        for secret in self.0.iter() {
            *text = text.replace(secret, MASK);
        }
    }
    pub fn json(&self, value: &mut Value) {
        if self.0.is_empty() {
            return;
        }
        match value {
            Value::String(s) => self.clean(s),
            Value::Array(a) => a.iter_mut().for_each(|v| self.json(v)),
            Value::Object(map) => {
                for (mut key, mut v) in std::mem::take(map) {
                    self.clean(&mut key);
                    self.json(&mut v);
                    map.insert(key, v);
                }
            }
            _ => (),
        }
    }
}
pub(crate) fn variables(transport: &mut McpTransport) -> &mut BTreeMap<String, String> {
    match transport {
        McpTransport::Http { headers, .. } => headers,
        McpTransport::Stdio { env, .. } => env,
    }
}

impl NodeHandle {
    // A remote edit must not arrange for a later local launch to export a credential.
    pub(crate) fn check_vault_edit(&self, op: &Op) -> Result<()> {
        match op {
            Op::LocalMcpUpsert { server } => {
                let values = match &server.transport {
                    McpTransport::Http { headers, .. } => headers,
                    McpTransport::Stdio { env, .. } => env,
                };
                ensure!(
                    !values.values().any(|v| v.contains(PREFIX)),
                    "vault references require a local client"
                );
            }
            Op::LocalRecipeUpsert { recipe } => {
                ensure!(
                    self.0.intel.section("recipe_env").get(&recipe.id).is_none(),
                    "recipe has a local environment"
                );
            }
            _ => (),
        }
        Ok(())
    }

    // Keep recipe definitions wire-compatible with older nodes. The per-ID
    // environment is configured locally at settings.recipe_env.<recipe_id>.
    pub(crate) fn recipe_env(
        &self,
        id: &str,
        origin: Origin,
    ) -> Result<(BTreeMap<String, String>, Redactions)> {
        let env = self.0.intel.section("recipe_env");
        let mut map: BTreeMap<String, String> = env
            .get(id)
            .cloned()
            .map(serde_json::from_value)
            .transpose()?
            .unwrap_or_default();
        ensure!(
            map.keys()
                .all(|k| !k.is_empty() && !k.contains(['=', '\0'])),
            "invalid recipe environment"
        );
        let mask = Redactions::resolve(
            &mut map,
            (origin == Origin::Local).then_some(&self.0.intel.vault),
        )?;
        Ok((map, mask))
    }
}
