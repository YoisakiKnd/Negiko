//! SSH bootstrap uses the daemon's actual start/service CLI and credentials.toml.
use crate::{NodeHandle, Op, askpass, config::Credentials, ssh};
use anyhow::{Context, Result, bail, ensure};
use negiko_protocol::{SshDaemonStatus, SshHostProfile};
use std::{process::Stdio, time::Duration};
use tokio::{io::AsyncWriteExt, process::Command, time::timeout};
use zeroize::{Zeroize, Zeroizing};

const FIND: &str = r#"
PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"; export PATH
find_bin() {
  if [ -x "$HOME/.local/bin/negikod" ]; then printf '%s' "$HOME/.local/bin/negikod"; else command -v negikod; fi
}
running() {
  if command -v pgrep >/dev/null; then pgrep -u "$(id -u)" -x negikod >/dev/null 2>&1
  else ps -u "$(id -u)" -o comm= | grep -Eq '(^|/)negikod$'; fi
}
"#;
const PROBE: &str = r#"
printf 'platform=%s\n' "$(uname -s -m)"
bin=$(find_bin)
printf 'path=%s\n' "$bin"
if [ -n "$bin" ]; then
  version=$("$bin" --version 2>/dev/null) && printf 'version=%s\n' "$version"
fi
if running; then echo running=yes; else echo running=no; fi
"#;
const START: &str = r#"
umask 077
mkdir -p "$HOME/.negiko" || exit 1
bin=$(find_bin) || exit 1
if running; then exit 0; fi
if command -v systemctl >/dev/null && systemctl --user show-environment >/dev/null 2>&1; then
  "$bin" service install >/dev/null 2>&1 && exit 0
fi
nohup "$bin" start >>"$HOME/.negiko/negikod.log" 2>&1 </dev/null &
sleep 1
running
"#;

async fn remote(host: &SshHostProfile, command: &str, ms: u64) -> Result<String> {
    let Op::LocalExecOutput {
        exit_code,
        stdout,
        timed_out,
        ..
    } = ssh::ssh_exec(host, ".", command, Some(ms)).await?
    else {
        bail!("unexpected SSH response")
    };
    ensure!(!timed_out, "remote command timed out");
    // Never include arbitrary remote diagnostics (including shell tracing) in errors.
    ensure!(
        exit_code == Some(0),
        "SSH command failed; check login and remote prerequisites"
    );
    Ok(stdout)
}

// A vault entry may hold a full pairing JSON response. In that case masking
// the entire vault string would NOT redact an echoed device_token on its own.
struct Deployment(Option<Credentials>);

impl Deployment {
    fn clean(&self, text: &mut String) {
        if let Some(creds) = &self.0 {
            *text = text.replace(&creds.device_token, "••••••••");
        }
    }
}
impl Drop for Deployment {
    fn drop(&mut self) {
        if let Some(creds) = &mut self.0 {
            creds.device_token.zeroize();
        }
    }
}

async fn probe(host: &SshHostProfile, vault: &Deployment) -> Result<SshDaemonStatus> {
    let mut output = remote(host, &format!("{FIND}{PROBE}"), 30_000).await?;
    vault.clean(&mut output);
    let field = |key: &str| {
        output
            .lines()
            .rev()
            .find_map(|s| s.strip_prefix(key))
            .map(str::trim)
            .filter(|s| !s.is_empty())
    };
    let mut platform = field("platform=")
        .context("SSH probe did not return uname")?
        .split_whitespace();
    let path = field("path=");
    let running = field("running=") == Some("yes");
    let mut detail = if path.is_none() {
        "negikod missing: select cargo_install, stage ~/.negiko/install-negikod.sh for release_script, or install ~/.local/bin/negikod."
    } else if running {
        "negikod is running."
    } else {
        "negikod installed; select start_existing to start it."
    }.to_owned();
    vault.clean(&mut detail);
    Ok(SshDaemonStatus {
        ssh_host_id: host.id.clone(),
        os: platform.next().unwrap_or_default().into(),
        arch: platform.next().unwrap_or_default().into(),
        negikod_installed: path.is_some(),
        negikod_path: path.map(str::to_owned),
        negikod_version: field("version=").map(str::to_owned),
        daemon_running: running,
        hub_connected: false,
        detail,
    })
}

// ssh_exec deliberately closes stdin. For this write ONLY, use the same argument
// builder and askpass channel with piped stdin. Neither process argv, remote
// shell interpolation, nor captured output ever contains the credential bytes.
async fn upload(host: &SshHostProfile, data: &[u8]) -> Result<()> {
    let script = r#"
set -eu
umask 077
dir="$HOME/.config/negiko"
mkdir -p "$dir"
tmp=$(mktemp "$dir/credentials.XXXXXXXX")
trap 'rm -f "$tmp"' EXIT
cat >"$tmp"
test -s "$tmp"
mv -f "$tmp" "$dir/credentials.toml"
"#;
    let (program, mut args) = ssh::exec_command_args(host, ".", script)?;
    let mut cmd = Command::new(program);
    let _auth = askpass::install(cmd.as_std_mut(), &mut args, &host.id, askpass::current())?;
    let mut child = cmd
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()?;
    timeout(Duration::from_secs(30), async {
        let mut stdin = child.stdin.take().context("SSH stdin unavailable")?;
        stdin.write_all(data).await?;
        drop(stdin);
        ensure!(child.wait().await?.success(), "SSH credential write failed");
        Ok(())
    })
    .await
    .context("SSH credential write timed out")?
}

fn credentials(id: &str, token: &str, hub: Option<&str>) -> Result<Credentials> {
    // A pairing response carries the Hub-assigned node ID. For a bare token,
    // the operator must use that node ID as the SSH profile ID.
    let mut creds = if token.trim_start().starts_with('{') {
        serde_json::from_str::<Credentials>(token)
            .map_err(|_| anyhow::anyhow!("invalid pairing credentials"))?
    } else {
        Credentials {
            node_id: id.into(),
            device_token: token.into(),
            bridge_ws_url: String::new(),
        }
    };
    let mut url = reqwest::Url::parse(hub.unwrap_or(&creds.bridge_ws_url))
        .context("supply a valid Hub URL or paired credentials")?;
    let scheme = match url.scheme() {
        "https" | "wss" => "wss",
        "http" | "ws" => "ws",
        _ => bail!("invalid Hub URL scheme"),
    };
    ensure!(
        url.has_host()
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none(),
        "invalid Hub URL"
    );
    url.set_scheme(scheme)
        .map_err(|_| anyhow::anyhow!("invalid Hub URL"))?;
    if url.path() == "/" {
        url.set_path("/api/v1/bridge");
    }
    creds.bridge_ws_url = url.to_string();
    ensure!(
        !creds.node_id.is_empty() && !creds.device_token.is_empty(),
        "incomplete pairing credentials"
    );
    Ok(creds)
}

impl NodeHandle {
    pub(super) async fn ssh_upgrade(&self, op: Op) -> Result<Op> {
        let (id, hub, secret, method) = match op {
            Op::SshDaemonProbe { ssh_host_id } => (ssh_host_id, None, None, None),
            Op::SshDaemonDeploy {
                ssh_host_id,
                hub_url,
                node_token_secret,
                install_method,
            } => (
                ssh_host_id,
                hub_url,
                node_token_secret,
                Some(install_method.unwrap_or_else(|| "start_existing".into())),
            ),
            _ => bail!("invalid SSH bootstrap request"),
        };
        let host = self.resolve_ssh_host(&id)?;
        let vault = Deployment(if let Some(name) = secret {
            let token = self.0.intel.vault.lookup(&name)?;
            let url = hub.as_deref().or_else(|| {
                if token.trim_start().starts_with('{') {
                    None
                } else {
                    self.0.config.hub.url.as_deref()
                }
            });
            Some(credentials(&id, &token, url)?)
        } else {
            None
        });
        let mut status = probe(&host, &vault).await?;
        if let Some(method) = method {
            let install = match method.as_str() {
                "start_existing" => None,
                "cargo_install" => Some(
                    "cargo install --locked --root \"$HOME/.local\" --git https://github.com/YoisakiKnd/Negiko.git negikod",
                ),
                // No unauthenticated curl | sh. Run only an operator-staged release installer.
                "release_script" => Some("sh \"$HOME/.negiko/install-negikod.sh\""),
                _ => bail!("unknown install_method"),
            };
            if status.daemon_running {
                if vault.0.is_some() {
                    status.detail =
                        "Already running; stop negikod before replacing credentials.".into();
                }
            } else {
                if !status.negikod_installed {
                    let Some(install) = install else {
                        return Ok(Op::SshDaemonStatusReply { status });
                    };
                    remote(&host, &format!("{FIND}\n{install}"), 120_000)
                        .await
                        .context(
                            "installation failed: check cargo/git or ~/.negiko/install-negikod.sh",
                        )?;
                    status = probe(&host, &vault).await?;
                    ensure!(
                        status.negikod_installed,
                        "installer did not provide negikod on PATH"
                    );
                }
                if let Some(creds) = &vault.0 {
                    let data = Zeroizing::new(
                        toml::to_string(creds)
                            .map_err(|_| anyhow::anyhow!("invalid pairing credentials"))?,
                    );
                    upload(&host, data.as_bytes()).await?;
                }
                remote(&host, &format!("{FIND}{START}"), 30_000).await.context("could not start negikod; check ~/.negiko/negikod.log or systemctl --user status negikod")?;
                status = probe(&host, &vault).await?;
                if !status.daemon_running {
                    status.detail =
                        "Start requested; check ~/.negiko/negikod.log or the user service.".into();
                }
            }
        }
        vault.clean(&mut status.detail);
        Ok(Op::SshDaemonStatusReply { status })
    }
}
