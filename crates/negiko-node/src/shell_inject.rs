//! Default-shell integration only. Explicit programs (including ssh and ACP)
//! and cloud sandbox launchers never inherit these startup overrides.
use portable_pty::CommandBuilder;
use std::{
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

#[derive(Clone)]
pub(crate) struct Integration {
    #[cfg(unix)]
    dir: PathBuf,
    #[cfg(unix)]
    shims: Arc<std::sync::Mutex<std::collections::HashMap<String, tempfile::TempDir>>>,
    enabled: Arc<AtomicBool>,
}
impl Integration {
    pub fn new(_dir: PathBuf, enabled: bool) -> Self {
        Self {
            #[cfg(unix)]
            dir: _dir,
            #[cfg(unix)]
            shims: Default::default(),
            enabled: Arc::new(AtomicBool::new(enabled)),
        }
    }
    pub fn set_enabled(&self, value: bool) {
        self.enabled.store(value, Ordering::Relaxed);
    }
    #[cfg(not(unix))]
    pub fn inject(&self, _cmd: &mut CommandBuilder, _requested: Option<bool>) {}
    #[cfg(unix)]
    pub fn inject(&self, cmd: &mut CommandBuilder, requested: Option<bool>) {
        if !requested.unwrap_or_else(|| self.enabled.load(Ordering::Relaxed))
            || cmd
                .get_env("NEGIKO_NO_SHELL_INTEGRATION")
                .is_some_and(|v| v == "1")
        {
            return;
        }
        let shell = cmd.get_shell();
        let Some(name) = std::path::Path::new(&shell)
            .file_name()
            .and_then(|n| n.to_str())
        else {
            return;
        };
        // On read-only storage or unsupported shells keep the original login
        // shell. Do not partially configure the command before all writes succeed.
        let Ok(dir) = self.prepare(name) else {
            return;
        };
        cmd.get_argv_mut().push(shell.as_str().into());
        cmd.env("NEGIKO_SHELL_DIR", &dir);
        match name {
            "zsh" => {
                if cfg!(target_os = "macos") {
                    cmd.arg("-l");
                }
                let zdot = cmd.get_env("ZDOTDIR").unwrap_or_default().to_owned();
                cmd.env("NEGIKO_USER_ZDOTDIR", zdot);
                cmd.env("ZDOTDIR", dir);
            }
            "bash" => {
                cmd.arg("--rcfile");
                cmd.arg(dir.join("bashrc"));
                cmd.arg("-i");
            }
            "fish" => {
                cmd.args([
                    "--init-command",
                    r#"source "$NEGIKO_SHELL_DIR/congminal.fish"; set -e NEGIKO_SHELL_DIR"#,
                ]);
            }
            _ => unreachable!(),
        }
    }
    #[cfg(unix)]
    fn prepare(&self, name: &str) -> anyhow::Result<PathBuf> {
        use std::os::unix::fs::DirBuilderExt;
        let Some(script) = negiko_term::shell_integration::script(name) else {
            anyhow::bail!("unsupported shell");
        };
        // Never write .zshrc into a pre-existing directory (even if it is a
        // symlink to the user's home). Reuse this node's private wrappers.
        let mut shims = self.shims.lock().unwrap();
        if let Some(shim) = shims.get(name) {
            return Ok(shim.path().to_owned());
        }
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&self.dir)?;
        let shim = tempfile::Builder::new()
            .prefix(name)
            .tempdir_in(self.dir.canonicalize()?)?;
        let dir = shim.path().to_owned();
        let write = |file: &str, text: &str| {
            crate::settings_store::atomic_write(&dir.join(file), text.as_bytes())
        };
        write(&format!("congminal.{name}"), script)?;
        match name {
            "zsh" => {
                // A user's .zshenv may itself redirect ZDOTDIR. Restore that
                // value for each real startup file and permanently at .zshrc,
                // so .zlogin/.zlogout and nested shells use the real directory.
                for file in [".zshenv", ".zprofile", ".zshrc"] {
                    let mut text = r#"if [[ -n $NEGIKO_USER_ZDOTDIR ]]; then
    export ZDOTDIR=$NEGIKO_USER_ZDOTDIR
else
    unset ZDOTDIR
fi
[[ ! -r "${ZDOTDIR:-$HOME}/@FILE" ]] || source "${ZDOTDIR:-$HOME}/@FILE"
"#
                    .replace("@FILE", file);
                    text.push_str(if file == ".zshrc" {
                        r#"source "$NEGIKO_SHELL_DIR/congminal.zsh"
unset NEGIKO_SHELL_DIR NEGIKO_USER_ZDOTDIR
"#
                    } else {
                        r#"NEGIKO_USER_ZDOTDIR=${ZDOTDIR-}
export ZDOTDIR=$NEGIKO_SHELL_DIR
"#
                    });
                    write(file, &text)?;
                }
            }
            "bash" => write(
                "bashrc",
                r#"[[ ! -r "$HOME/.bashrc" ]] || source "$HOME/.bashrc"
source "$NEGIKO_SHELL_DIR/congminal.bash"
unset NEGIKO_SHELL_DIR
"#,
            )?,
            _ => {}
        }
        shims.insert(name.to_owned(), shim);
        Ok(dir)
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::{NodeHandle, Origin, Packet, pty_manager::PtyOpenOptions};
    use negiko_protocol::{BinaryFrame, ControlOp as Op};
    use std::{fs, time::Duration};

    #[tokio::test]
    async fn integration_setting_merges_and_environment_wins() {
        let node = NodeHandle::new(Default::default()).unwrap();
        let config = &node.0.intel.shell;
        assert!(config.enabled.load(Ordering::Relaxed));
        for patch in [
            serde_json::json!({"terminal":{"shell_integration":false}}),
            serde_json::json!({"terminal":{"other":1}}),
        ] {
            node.intelligence_request(Op::SettingsPatch { patch })
                .await
                .unwrap();
        }
        let mut cmd = CommandBuilder::new_default_prog();
        cmd.env("SHELL", "/bin/bash");
        config.inject(&mut cmd, None);
        assert!(cmd.is_default_prog());
        assert!(!config.enabled.load(Ordering::Relaxed));
        cmd.env("NEGIKO_NO_SHELL_INTEGRATION", "1");
        config.inject(&mut cmd, Some(true));
        assert!(cmd.is_default_prog());
    }

    async fn real_shell(shell: &str, rc: &str) {
        let Some(path) = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
            .map(|p| p.join(shell))
            .find(|p| p.is_file())
        else {
            eprintln!("skipping absent {shell}");
            return;
        };
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().to_string_lossy().into_owned();
        let file = dir.path().join(rc);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        let contents = b"echo USER_RC_LOADED\n";
        fs::write(&file, contents).unwrap();
        let node = NodeHandle::new(Default::default()).unwrap();
        let mut rx = node.subscribe();
        let pool = node.0.ptys.scoped(Origin::Local);
        let id = pool
            .open_with(
                Some(dir.path().into()),
                None,
                vec![],
                (24, 100),
                "shell".into(),
                PtyOpenOptions {
                    extra_env: vec![
                        ("HOME".into(), home.clone()),
                        ("ZDOTDIR".into(), home.clone()),
                        ("XDG_CONFIG_HOME".into(), home),
                        ("SHELL".into(), path.display().to_string()),
                        ("NEGIKO_NO_SHELL_INTEGRATION".into(), "0".into()),
                    ],
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        let mut output = String::new();
        let result = tokio::time::timeout(Duration::from_secs(5), async {
            let mut sent = false;
            while let Ok(packet) = rx.recv().await {
                if let Packet::Binary(data) = packet {
                    let frame = BinaryFrame::decode(&data).unwrap();
                    output.push_str(&String::from_utf8_lossy(frame.payload));
                    if !sent && output.contains("\x1b]133;B\x07") {
                        pool.write(id, b"false\r").await.unwrap();
                        sent = true;
                    }
                    if output.contains("\x1b]133;D;1\x07") {
                        break;
                    }
                }
            }
        })
        .await;
        let _ = pool.close(id);
        assert!(result.is_ok(), "{shell}: {output:?}");
        for expected in [
            "USER_RC_LOADED",
            "\x1b]7;file://",
            "\x1b]133;A\x07",
            "\x1b]133;C\x07",
            "\x1b]133;D;1\x07",
        ] {
            assert!(output.contains(expected), "{shell}: {output:?}");
        }
        assert_eq!(fs::read(&file).unwrap(), contents);
    }
    #[tokio::test]
    async fn bash_in_real_pty() {
        real_shell("bash", ".bashrc").await;
    }
    #[tokio::test]
    async fn zsh_in_real_pty() {
        real_shell("zsh", ".zshrc").await;
    }
    #[tokio::test]
    async fn fish_in_real_pty() {
        real_shell("fish", "fish/config.fish").await;
    }
}
