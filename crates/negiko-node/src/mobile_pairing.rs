//! Private identities never enter ControlOp. Pending grants stay owned by the
//! original engine; a verified decision can redeem only that exact prompt.
use crate::{
    NodeHandle, Origin,
    config::NodeConfig,
    engine_load, engine_save,
    mobile_lan::{Server, Stream},
};
use anyhow::{Context, Result, bail, ensure};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use chacha20poly1305::{ChaCha20Poly1305, KeyInit, aead::Aead};
use ed25519_dalek::{Signature, SigningKey, VerifyingKey};
use negiko_protocol::{
    ControlOp as Op, MobileGatewayConfig, PairedMobileDevice, PendingApprovalSummary as Summary,
    PermissionOption, UnifiedEvent as Event,
};
use qrcode::{QrCode, render::svg};
use rand::{Rng, rngs::OsRng};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, Weak},
};
use uuid::Uuid;
use x25519_dalek::{PublicKey, StaticSecret};
use zeroize::Zeroize;

fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}
fn decode<const N: usize>(s: &str) -> Result<[u8; N]> {
    STANDARD
        .decode(s)?
        .try_into()
        .ok()
        .context("incorrect key or nonce length")
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct MobileEnvelope {
    pub e2ee: bool,
    pub device_id: String,
    pub nonce_b64: String,
    pub ciphertext_b64: String,
}

pub fn mobile_shared_key(secret: &StaticSecret, peer_b64: &str) -> Result<[u8; 32]> {
    let shared = secret.diffie_hellman(&PublicKey::from(decode::<32>(peer_b64)?));
    ensure!(shared.was_contributory(), "invalid X25519 peer");
    Ok(Sha256::new()
        .chain_update(b"negiko-mobile-e2ee-v1")
        .chain_update(shared.as_bytes())
        .finalize()
        .into())
}

pub fn encrypt_mobile_frame(
    key: &[u8; 32],
    device_id: &str,
    plaintext: &[u8],
) -> Result<MobileEnvelope> {
    let nonce: [u8; 12] = OsRng.r#gen();
    let ciphertext = ChaCha20Poly1305::new(key.into())
        .encrypt(&nonce.into(), plaintext)
        .map_err(|_| anyhow::anyhow!("encryption failed"))?;
    Ok(MobileEnvelope {
        e2ee: true,
        device_id: device_id.into(),
        nonce_b64: STANDARD.encode(nonce),
        ciphertext_b64: STANDARD.encode(ciphertext),
    })
}

pub fn decrypt_mobile_frame(
    key: &[u8; 32],
    device_id: &str,
    envelope: &MobileEnvelope,
) -> Result<Vec<u8>> {
    ensure!(
        envelope.e2ee && envelope.device_id == device_id,
        "wrong device"
    );
    let nonce = decode::<12>(&envelope.nonce_b64)?;
    ChaCha20Poly1305::new(key.into())
        .decrypt(
            &nonce.into(),
            STANDARD.decode(&envelope.ciphertext_b64)?.as_slice(),
        )
        .map_err(|_| anyhow::anyhow!("invalid encrypted frame"))
}

#[derive(Serialize, Deserialize)]
struct Identity {
    ed25519: [u8; 32],
    x25519: [u8; 32],
}
impl Drop for Identity {
    fn drop(&mut self) {
        self.ed25519.zeroize();
        self.x25519.zeroize();
    }
}
impl Identity {
    fn load(dir: Option<&Path>) -> Result<Self> {
        let generate = || Self {
            ed25519: OsRng.r#gen(),
            x25519: OsRng.r#gen(),
        };
        let Some(dir) = dir else {
            return Ok(generate());
        };
        std::fs::create_dir_all(dir)?;
        let path = dir.join("device_identity.json");
        if !path.try_exists()? {
            // Never replace another node instance's freshly created identity.
            let mut file = tempfile::NamedTempFile::new_in(dir)?;
            serde_json::to_writer(&mut file, &generate())?;
            if let Err(e) = file.persist_noclobber(&path)
                && e.error.kind() != std::io::ErrorKind::AlreadyExists
            {
                return Err(e.into());
            }
        }
        Ok(serde_json::from_reader(std::fs::File::open(path)?)?)
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct Device {
    #[serde(flatten)]
    public: PairedMobileDevice,
    token_hash: String,
}
struct Ticket {
    pin: String,
    expires: i64,
    attempts: u8,
}

pub(super) struct Mobile {
    directory: Option<PathBuf>,
    pub(super) config: MobileGatewayConfig,
    pub(super) server: Option<Server>,
    identity: Identity,
    pub(super) ed: String,
    pub(super) x: String,
    devices: Vec<Device>,
    tickets: HashMap<String, Ticket>,
    redeemed: HashMap<(String, String), i64>,
}

fn hash(token: &str) -> String {
    STANDARD.encode(Sha256::digest(token))
}
fn dedup_web_devices(devices: &mut Vec<Device>) {
    let best_web_idx = devices
        .iter()
        .enumerate()
        .filter(|(_, d)| d.public.platform == "web")
        .max_by_key(|(_, d)| (d.public.last_seen_ms, d.public.paired_at_ms))
        .map(|(idx, _)| idx);
    if let Some(keep) = best_web_idx {
        let mut idx = 0usize;
        devices.retain(|d| {
            let keep_row = d.public.platform != "web" || idx == keep;
            idx += 1;
            keep_row
        });
    }
}
impl Mobile {
    pub(super) fn load(config: &NodeConfig) -> Result<Self> {
        let directory = config.paths.as_ref().map(|p| p.directory.clone());
        let identity = Identity::load(directory.as_deref())?;
        let path = |name: &str| directory.as_ref().map(|d| d.join(name));
        let mut devices: Vec<Device> = engine_load(path("paired_mobiles.json").as_deref())?;
        let before = devices.len();
        dedup_web_devices(&mut devices);
        if devices.len() < before {
            let _ = engine_save(path("paired_mobiles.json").as_deref(), &devices);
        }
        Ok(Self {
            config: engine_load(path("mobile_gateway.json").as_deref())?,
            devices,
            ed: STANDARD.encode(
                SigningKey::from_bytes(&identity.ed25519)
                    .verifying_key()
                    .to_bytes(),
            ),
            x: STANDARD.encode(PublicKey::from(&StaticSecret::from(identity.x25519)).as_bytes()),
            identity,
            directory,
            server: None,
            tickets: HashMap::new(),
            redeemed: HashMap::new(),
        })
    }
    fn save_devices(&mut self, mut devices: Vec<Device>) -> Result<()> {
        dedup_web_devices(&mut devices);
        engine_save(
            self.directory
                .as_ref()
                .map(|d| d.join("paired_mobiles.json"))
                .as_deref(),
            &devices,
        )?;
        self.devices = devices;
        Ok(())
    }
    fn urls(&self) -> Vec<String> {
        self.server.as_ref().map(|s| s.urls()).unwrap_or_default()
    }
    fn state(&self) -> Op {
        Op::MobileState {
            config: self.config.clone(),
            listening_addr: self.server.as_ref().map(|s| s.addr.to_string()),
            lan_urls: self.urls(),
            node_ed25519_pubkey_b64: self.ed.clone(),
            node_x25519_pubkey_b64: self.x.clone(),
            devices: self.devices.iter().map(|d| d.public.clone()).collect(),
        }
    }
    fn ticket(&mut self) -> Result<Op> {
        let ticket_id = Uuid::new_v4().to_string();
        let pin = format!("{:06}", OsRng.gen_range(0..1_000_000));
        let expires_at_ms = now() + 300_000;
        self.tickets.retain(|_, t| t.expires > now());
        ensure!(self.tickets.len() < 64, "too many outstanding tickets");
        let lan_urls = self.urls();
        let mut url = reqwest::Url::parse("negiko://pair")?;
        url.query_pairs_mut()
            .append_pair("ticket", &ticket_id)
            .append_pair("pin", &pin)
            .append_pair("lan", lan_urls.first().map_or("", String::as_str))
            .append_pair("pub", &self.ed)
            .append_pair("xpub", &self.x);
        let pairing_uri = url.to_string();
        let qr_svg = QrCode::new(pairing_uri.as_bytes())?
            .render::<svg::Color>()
            .build();
        self.tickets.insert(
            ticket_id.clone(),
            Ticket {
                pin: pin.clone(),
                expires: expires_at_ms,
                attempts: 0,
            },
        );
        Ok(Op::MobilePairTicket {
            ticket_id,
            pin,
            pairing_uri,
            qr_svg,
            lan_urls,
            node_ed25519_pubkey_b64: self.ed.clone(),
            node_x25519_pubkey_b64: self.x.clone(),
            expires_at_ms,
        })
    }
    pub(super) fn claim(&mut self, op: Op, name: &str) -> Result<Op> {
        let Op::MobilePairClaim {
            ticket_id,
            pin,
            device_name,
            platform,
            ed25519_pubkey_b64,
            x25519_pubkey_b64,
        } = op
        else {
            bail!("expected claim")
        };
        let t = self.tickets.get_mut(&ticket_id).context("invalid ticket")?;
        let time = now();
        if t.expires <= time || t.pin != pin {
            t.attempts += 1;
            if t.expires <= time || t.attempts >= 5 {
                self.tickets.remove(&ticket_id);
            }
            bail!("invalid ticket");
        }
        ensure!(
            matches!(platform.as_str(), "ios" | "android" | "web")
                && !device_name.trim().is_empty()
                && device_name.len() <= 256,
            "invalid device"
        );
        ensure!(
            !VerifyingKey::from_bytes(&decode(&ed25519_pubkey_b64)?)?.is_weak(),
            "invalid Ed25519 peer"
        );
        mobile_shared_key(
            &StaticSecret::from(self.identity.x25519),
            &x25519_pubkey_b64,
        )?;
        let device_id = Uuid::new_v4().to_string();
        let session_token = URL_SAFE_NO_PAD.encode(OsRng.r#gen::<[u8; 32]>());
        let mut devices = self.devices.clone();
        devices.push(Device {
            token_hash: hash(&session_token),
            public: PairedMobileDevice {
                device_id: device_id.clone(),
                device_name,
                platform,
                ed25519_pubkey_b64,
                x25519_pubkey_b64,
                can_approve_high_risk: false,
                paired_at_ms: time,
                last_seen_ms: time,
            },
        });
        self.save_devices(devices)?;
        self.tickets.remove(&ticket_id);
        Ok(Op::MobilePairClaimed {
            device_id,
            session_token,
            node_display_name: name.into(),
            node_ed25519_pubkey_b64: self.ed.clone(),
            node_x25519_pubkey_b64: self.x.clone(),
        })
    }
    pub(super) fn hub_enroll(&mut self, op: Op, name: &str) -> Result<Op> {
        let Op::MobileHubEnroll {
            device_name,
            platform,
            ed25519_pubkey_b64,
            x25519_pubkey_b64,
        } = op
        else {
            bail!("expected hub enroll")
        };
        let trimmed_name = device_name.trim();
        ensure!(
            matches!(platform.as_str(), "ios" | "android" | "web")
                && !trimmed_name.is_empty()
                && trimmed_name.len() <= 256,
            "invalid device"
        );
        ensure!(
            !VerifyingKey::from_bytes(&decode(&ed25519_pubkey_b64)?)?.is_weak(),
            "invalid Ed25519 peer"
        );
        mobile_shared_key(
            &StaticSecret::from(self.identity.x25519),
            &x25519_pubkey_b64,
        )?;
        let time = now();
        let session_token = URL_SAFE_NO_PAD.encode(OsRng.r#gen::<[u8; 32]>());
        let token_hash = hash(&session_token);
        let mut devices = self.devices.clone();
        let device_id = if let Some(existing) = devices.iter_mut().find(|d| {
            d.public.ed25519_pubkey_b64 == ed25519_pubkey_b64
                || (d.public.platform == platform && d.public.device_name == trimmed_name)
        }) {
            existing.token_hash = token_hash;
            existing.public.device_name = trimmed_name.to_owned();
            existing.public.platform = platform;
            existing.public.ed25519_pubkey_b64 = ed25519_pubkey_b64;
            existing.public.x25519_pubkey_b64 = x25519_pubkey_b64;
            existing.public.last_seen_ms = time;
            existing.public.device_id.clone()
        } else {
            let id = Uuid::new_v4().to_string();
            devices.push(Device {
                token_hash,
                public: PairedMobileDevice {
                    device_id: id.clone(),
                    device_name: trimmed_name.to_owned(),
                    platform,
                    ed25519_pubkey_b64,
                    x25519_pubkey_b64,
                    can_approve_high_risk: true,
                    paired_at_ms: time,
                    last_seen_ms: time,
                },
            });
            id
        };
        self.save_devices(devices)?;
        Ok(Op::MobilePairClaimed {
            device_id,
            session_token,
            node_display_name: name.into(),
            node_ed25519_pubkey_b64: self.ed.clone(),
            node_x25519_pubkey_b64: self.x.clone(),
        })
    }
    pub(super) fn authenticate(
        &mut self,
        token: &str,
        streams: &crate::mobile_lan::Streams,
    ) -> Result<Arc<Stream>> {
        let digest = hash(token);
        let mut devices = self.devices.clone();
        let d = &mut devices
            .iter_mut()
            .find(|d| d.token_hash == digest)
            .context("invalid token")?
            .public;
        let key = mobile_shared_key(
            &StaticSecret::from(self.identity.x25519),
            &d.x25519_pubkey_b64,
        )?;
        let id = d.device_id.clone();
        d.last_seen_ms = now();
        self.save_devices(devices)?;
        Ok(streams.get_or_create(id, key))
    }
    fn verify(&mut self, op: &Op) -> Result<()> {
        let Op::MobileDecide {
            device_id,
            kind,
            session_id,
            request_id,
            choice,
            timestamp_ms,
            signature_b64,
        } = op
        else {
            bail!("expected decision")
        };
        let device = &self
            .devices
            .iter()
            .find(|d| d.public.device_id == *device_id && d.public.can_approve_high_risk)
            .context("unauthorized device")?
            .public;
        let time = now();
        ensure!(time.abs_diff(*timestamp_ms) <= 120_000, "expired decision");
        let payload = format!(
            "negiko-mobile-approve-v1:{device_id}:{kind}:{session_id}:{request_id}:{choice}:{timestamp_ms}"
        );
        let key = VerifyingKey::from_bytes(&decode(&device.ed25519_pubkey_b64)?)?;
        let signature = Signature::from_bytes(&decode(signature_b64)?);
        key.verify_strict(payload.as_bytes(), &signature)
            .context("invalid signature")?;
        // Reserve atomically before dispatch. The underlying single-use prompt
        // cannot survive a restart; retain through the entire clock skew window.
        self.redeemed.retain(|_, until| *until >= time);
        // Native TUIs reuse the session UUID across distinct dialogs. Keep
        // replay protection for each signed timestamp, not a two-minute ban
        // on answering the next prompt. The runtime also checks its revision.
        let replay_id = if kind == "native_agent" {
            format!("native:{request_id}:{timestamp_ms}")
        } else {
            request_id.clone()
        };
        let pair = (device_id.clone(), replay_id);
        ensure!(
            !self.redeemed.contains_key(&pair),
            "decision already redeemed"
        );
        self.redeemed
            .insert(pair, timestamp_ms.saturating_add(120_000));
        Ok(())
    }
}

fn summary(kind: &str, event: &Event, created_at_ms: i64) -> Summary {
    let Event::PermissionRequired {
        request_id,
        session_id,
        title,
        detail,
        options,
    } = event
    else {
        unreachable!()
    };
    Summary {
        kind: kind.into(),
        session_id: session_id.to_string(),
        request_id: request_id.clone(),
        title: title.clone(),
        detail: detail.clone(),
        options: options.clone(),
        created_at_ms,
    }
}

// Kept inside the live browser/computer slot. Closing, replacing or expiring
// a gate invalidates the mobile view without relying on broadcast delivery.
pub(super) struct Gate {
    pub id: Uuid,
    pub event: Event,
    created: i64,
}
impl Gate {
    pub fn new(
        session_id: Uuid,
        title: String,
        detail: String,
        options: Vec<PermissionOption>,
    ) -> Self {
        let id = Uuid::new_v4();
        Self {
            id,
            created: now(),
            event: Event::PermissionRequired {
                session_id,
                request_id: id.to_string(),
                title,
                detail,
                options,
            },
        }
    }
    pub fn summary(&self, kind: &str) -> Summary {
        summary(kind, &self.event, self.created)
    }
}

struct Pending {
    item: Summary,
    owner: Origin,
    lifetime: Weak<()>,
}
#[derive(Default)]
pub(super) struct Approvals {
    entries: Arc<Mutex<HashMap<String, Pending>>>,
    // Each askpass task owns a separate Bus clone, dropped on timeout,
    // cancellation or child exit. Never keep the task alive from this index.
    lifetime: Arc<()>,
}
impl Clone for Approvals {
    fn clone(&self) -> Self {
        Self {
            entries: self.entries.clone(),
            lifetime: Arc::default(),
        }
    }
}
impl Approvals {
    pub fn observe(&self, op: &Op, shared: bool) {
        let item = match op {
            Op::AgentStateEvent { info } => {
                if info.state != negiko_protocol::AgentRunState::WaitingApproval {
                    return self.clear_session(info.agent_session_id);
                }
                Summary {
                    kind: "native_agent".into(),
                    session_id: info.agent_session_id.to_string(),
                    request_id: info.agent_session_id.to_string(),
                    title: format!("{} requests permission", info.agent),
                    detail: info.prompt_excerpt.clone().unwrap_or_default(),
                    options: vec![
                        PermissionOption {
                            id: "allow_once".into(),
                            label: "Allow once".into(),
                            kind: negiko_protocol::PermissionKind::AllowOnce,
                        },
                        PermissionOption {
                            id: "deny".into(),
                            label: "Deny".into(),
                            kind: negiko_protocol::PermissionKind::Deny,
                        },
                    ],
                    created_at_ms: info.updated_at_ms as i64,
                }
            }
            Op::AcpEvent {
                event: e @ Event::PermissionRequired { .. },
                ..
            } => summary("acp", e, now()),
            Op::AcpEvent {
                event: Event::PermissionResolved { request_id, .. },
                ..
            } => return self.remove(request_id),
            Op::AcpEvent {
                session_id,
                event: Event::TurnCompleted { .. } | Event::Error { .. },
            }
            | Op::AcpClosed { session_id, .. } => return self.clear_session(*session_id),
            Op::SshAuthPrompt {
                prompt_id,
                host_id,
                prompt,
                ..
            } => Summary {
                kind: "ssh_auth".into(),
                session_id: prompt_id.to_string(),
                request_id: prompt_id.to_string(),
                title: format!("SSH {host_id}"),
                detail: prompt.clone(),
                options: vec![],
                created_at_ms: now(),
            },
            _ => return,
        };
        let owner = if shared { Origin::Hub } else { Origin::Local };
        let mut pending = self.entries.lock().unwrap();
        pending.retain(|_, p| p.lifetime.strong_count() > 0);
        pending.insert(
            item.request_id.clone(),
            Pending {
                item,
                owner,
                lifetime: Arc::downgrade(&self.lifetime),
            },
        );
    }
    pub fn clear_session(&self, sid: Uuid) {
        let sid = sid.to_string();
        self.entries
            .lock()
            .unwrap()
            .retain(|_, p| p.item.session_id != sid);
    }
    pub fn remove(&self, id: &str) {
        self.entries.lock().unwrap().remove(id);
    }
    pub fn owner(&self, id: &str) -> Option<Origin> {
        self.entries
            .lock()
            .unwrap()
            .get(id)
            .filter(|p| p.lifetime.strong_count() > 0)
            .map(|p| p.owner)
    }
    fn items(&self) -> Vec<Summary> {
        let mut entries = self.entries.lock().unwrap();
        entries.retain(|_, p| p.lifetime.strong_count() > 0);
        entries.values().map(|p| p.item.clone()).collect()
    }
}

impl NodeHandle {
    pub(super) fn start_mobile(&self) -> Result<()> {
        let mut mobile = self.0.mobile.lock().unwrap();
        if mobile.config.lan_enabled
            && mobile.server.is_none()
            && tokio::runtime::Handle::try_current().is_ok()
        {
            mobile.server = Some(Server::start(self, mobile.config.bind_port)?);
        }
        Ok(())
    }
    async fn pending(&self) -> Result<Vec<Summary>> {
        let epoch = self.0.policy.borrow().computer_epoch;
        let mut items = self.0.computers.approvals(epoch).await?;
        items.extend(self.0.browsers.approvals());
        items.extend(self.0.bus.approvals.items());
        items.sort_by_key(|p| p.created_at_ms);
        Ok(items)
    }
    async fn decide(&self, id: &str, op: Op) -> Result<Op> {
        // Validate before elevating only the narrowly typed engine decision.
        self.0.mobile.lock().unwrap().verify(&op)?;
        let Op::MobileDecide {
            kind,
            session_id,
            request_id,
            choice,
            timestamp_ms,
            ..
        } = op
        else {
            unreachable!()
        };
        let session_id = Uuid::parse_str(&session_id)?;
        let request = Uuid::parse_str(&request_id)?;
        let allow = matches!(choice.as_str(), "once" | "allow");
        let approvals = &self.0.bus.approvals;
        match kind.as_str() {
            "native_agent" => {
                ensure!(
                    request == session_id && approvals.owner(&request_id).is_some(),
                    "expired or mismatched agent prompt"
                );
                let allow = allow || choice == "allow_once";
                ensure!(allow || choice == "deny", "invalid native decision");
                self.native_decide(session_id, allow, Some(timestamp_ms))
                    .await?;
            }
            "acp" => {
                self.0
                    .acp
                    .decide(session_id, &request_id, &choice, Origin::Hub)?;
                approvals.remove(&request_id);
            }
            "browser" | "computer" => {
                ensure!(allow || choice == "deny", "invalid decision");
                if kind == "browser" {
                    self.browser_request(
                        Origin::Local,
                        id,
                        Op::BrowserDecide {
                            session_id,
                            request_id: request,
                            allow,
                        },
                    )
                    .await?;
                } else {
                    self.computer_request(
                        Origin::Local,
                        id,
                        Op::ComputerDecide {
                            session_id,
                            request_id: request,
                            allow,
                        },
                    )
                    .await?;
                }
            }
            "ssh_auth" => {
                ensure!(session_id == request, "wrong SSH session");
                let owner = approvals.owner(&request_id).context("expired prompt")?;
                let secret = (choice != "__cancel__").then_some(choice);
                self.0.auth.reply(owner, request, secret)?;
                approvals.remove(&request_id);
            }
            _ => bail!("unknown approval kind"),
        }
        Ok(Op::Ack)
    }
    pub(super) async fn mobile_request(&self, origin: Origin, id: &str, op: Op) -> Result<Op> {
        match op {
            Op::MobileDecide { .. } => return self.decide(id, op).await,
            Op::MobilePendingApprovals => {
                return Ok(Op::MobileApprovalsState {
                    items: self.pending().await?,
                });
            }
            Op::MobileStatus => self.start_mobile()?,
            Op::MobilePairClaim { .. } => {
                return self
                    .0
                    .mobile
                    .lock()
                    .unwrap()
                    .claim(op, &self.0.config.node_name);
            }
            Op::MobileHubEnroll { .. } => {
                ensure!(origin == Origin::Hub, "hub tunnel required");
                return self
                    .0
                    .mobile
                    .lock()
                    .unwrap()
                    .hub_enroll(op, &self.0.config.node_name);
            }
            _ => ensure!(origin == Origin::Local, "local operator required"),
        }
        let mut mobile = self.0.mobile.lock().unwrap();
        match op {
            Op::MobileStatus => (),
            Op::MobileConfigSet {
                lan_enabled,
                bind_port,
                static_web_dir,
            } => {
                let config = MobileGatewayConfig {
                    lan_enabled,
                    bind_port: bind_port.unwrap_or(mobile.config.bind_port),
                    static_web_dir,
                };
                let replace = lan_enabled
                    && (mobile.server.is_none() || config.bind_port != mobile.config.bind_port);
                let next = if replace {
                    Some(Server::start(self, config.bind_port)?)
                } else {
                    None
                };
                engine_save(
                    mobile
                        .directory
                        .as_ref()
                        .map(|d| d.join("mobile_gateway.json"))
                        .as_deref(),
                    &config,
                )?;
                if replace || !lan_enabled {
                    mobile.server = next;
                    self.0.bus.mobile_streams.clear();
                }
                mobile.config = config;
            }
            Op::MobilePairCreate => return mobile.ticket(),
            Op::MobileDeviceUpdate {
                device_id,
                can_approve_high_risk,
            } => {
                let mut devices = mobile.devices.clone();
                let d = devices
                    .iter_mut()
                    .find(|d| d.public.device_id == device_id)
                    .context("unknown mobile")?;
                d.public.can_approve_high_risk = can_approve_high_risk;
                mobile.save_devices(devices)?;
            }
            Op::MobileDeviceRevoke { device_id } => {
                let mut devices = mobile.devices.clone();
                devices.retain(|d| d.public.device_id != device_id);
                ensure!(devices.len() < mobile.devices.len(), "unknown mobile");
                mobile.save_devices(devices)?;
                self.0.bus.mobile_streams.revoke(&device_id);
            }
            _ => bail!("unknown mobile request"),
        }
        Ok(mobile.state())
    }
}
