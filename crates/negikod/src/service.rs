use anyhow::{Context, Result, ensure};
use negiko_node::config::ConfigPaths;
#[cfg(not(windows))]
use std::process::Command;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
#[derive(Clone, Copy, clap::ValueEnum)]
pub enum Action {
    Install,
    Uninstall,
    Status,
}
fn absolute(path: &Path) -> Result<String> {
    let path = std::path::absolute(path)?;
    let text = path.to_str().context("non-UTF-8 service path")?;
    ensure!(!text.contains(char::is_control), "invalid service path");
    Ok(text.into())
}
#[cfg(target_os = "macos")]
fn manifest(bin: &str, cfg: &str) -> (&'static str, String) {
    let escape = |s: &str| {
        s.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
    };
    (
        "com.negiko.daemon.plist",
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Managed by negikod -->
<plist version="1.0"><dict>
<key>Label</key><string>com.negiko.daemon</string>
<key>ProgramArguments</key><array><string>{}</string><string>--config</string><string>{}</string><string>start</string></array>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
</dict></plist>
"#,
            escape(bin),
            escape(cfg)
        ),
    )
}
#[cfg(not(any(target_os = "macos", windows)))]
fn manifest(bin: &str, cfg: &str) -> (&'static str, String) {
    let quote = |s: &str| {
        s.replace('\\', "\\\\")
            .replace('"', "\\\"")
            .replace('%', "%%")
            .replace('$', "$$")
    };
    (
        "negikod.service",
        format!(
            "# Managed by negikod\n[Unit]\nDescription=Negiko Node\n[Service]\nExecStart=\"{}\" --config \"{}\" start\nRestart=on-failure\n[Install]\nWantedBy=default.target\n",
            quote(bin),
            quote(cfg)
        ),
    )
}
#[cfg(windows)]
fn manifest(bin: &str, cfg: &str) -> (&'static str, String) {
    use base64::Engine;
    let script = format!(
        "& '{}' --config '{}' start",
        bin.replace('\'', "''"),
        cfg.replace('\'', "''")
    );
    let bytes: Vec<_> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    (
        "negikod.cmd",
        format!(
            "@rem Managed by negikod\r\n@start \"\" powershell.exe -NoProfile -WindowStyle Hidden -EncodedCommand {encoded}\r\n"
        ),
    )
}
fn default_dir() -> Result<PathBuf> {
    #[cfg(windows)]
    let path = PathBuf::from(std::env::var_os("APPDATA").context("APPDATA missing")?)
        .join("Microsoft/Windows/Start Menu/Programs/Startup");
    #[cfg(target_os = "macos")]
    let path = PathBuf::from(std::env::var_os("HOME").context("HOME missing")?)
        .join("Library/LaunchAgents");
    #[cfg(not(any(target_os = "macos", windows)))]
    let path = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .unwrap_or(PathBuf::from(std::env::var_os("HOME").context("HOME missing")?).join(".config"))
        .join("systemd/user");
    Ok(path)
}
#[cfg(target_os = "macos")]
fn activate(path: &Path, install: bool) -> Result<()> {
    let uid = Command::new("/usr/bin/id").arg("-u").output()?;
    ensure!(uid.status.success(), "cannot determine user ID");
    let domain = format!("gui/{}", std::str::from_utf8(&uid.stdout)?.trim());
    let mut cmd = Command::new("/bin/launchctl");
    if install {
        cmd.arg("bootstrap").arg(domain).arg(path);
    } else {
        let label = format!("{domain}/com.negiko.daemon");
        if !Command::new("/bin/launchctl")
            .arg("print")
            .arg(&label)
            .output()?
            .status
            .success()
        {
            return Ok(());
        }
        cmd.arg("bootout").arg(label);
    }
    ensure!(cmd.status()?.success(), "launchctl failed");
    Ok(())
}
#[cfg(not(any(target_os = "macos", windows)))]
fn activate(_: &Path, install: bool) -> Result<()> {
    let mut cmd = Command::new("systemctl");
    cmd.arg("--user");
    ensure!(
        cmd.args([
            if install { "enable" } else { "disable" },
            "--now",
            "negikod.service"
        ])
        .status()?
        .success(),
        "systemctl failed"
    );
    Ok(())
}
#[cfg(windows)]
fn activate(_: &Path, _: bool) -> Result<()> {
    Ok(())
}

pub fn run(
    paths: &ConfigPaths,
    action: Action,
    service_dir: Option<PathBuf>,
    dry: bool,
) -> Result<()> {
    let custom = service_dir.is_some();
    let dir = match service_dir {
        Some(dir) => dir,
        None => default_dir()?,
    };
    let (name, contents) = manifest(
        &absolute(&std::env::current_exe()?)?,
        &absolute(&paths.node_file)?,
    );
    let path = dir.join(name);
    let exists = match fs::symlink_metadata(&path) {
        Ok(m) => {
            ensure!(
                m.is_file()
                    && m.len() < 65536
                    && fs::read_to_string(&path)?.contains("Managed by negikod"),
                "refusing unmanaged service file"
            );
            true
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
        Err(e) => return Err(e.into()),
    };
    if matches!(action, Action::Status) {
        println!(
            "{}: {}",
            if exists { "installed" } else { "not installed" },
            path.display()
        );
        return Ok(());
    }
    if dry {
        println!(
            "dry-run: {} {}",
            if matches!(action, Action::Install) {
                "install"
            } else {
                "uninstall"
            },
            path.display()
        );
        if matches!(action, Action::Install) {
            print!("{contents}");
        }
        return Ok(());
    }
    match action {
        Action::Install => {
            fs::create_dir_all(&dir)?;
            let mut temp = tempfile::NamedTempFile::new_in(&dir)?;
            temp.write_all(contents.as_bytes())?;
            temp.as_file().sync_all()?;
            if exists {
                if !custom {
                    activate(&path, false)?;
                }
                temp.persist(&path)?;
            } else {
                temp.persist_noclobber(&path)?;
            }
            if !custom {
                activate(&path, true)?;
            }
            println!("installed: {}", path.display());
        }
        Action::Uninstall => {
            if exists {
                if !custom {
                    activate(&path, false)?;
                }
                fs::remove_file(&path)?;
            }
            println!("uninstalled: {}", path.display());
        }
        Action::Status => unreachable!(),
    }
    Ok(())
}
