use negiko_computer::{ComputerGate, ComputerSession, doctor, list_apps};
#[test]
#[cfg(target_os = "macos")]
fn macos_read_only_preflight_and_finder() -> anyhow::Result<()> {
    let report = doctor();
    let apps = list_apps()?;
    println!(
        "{report:?}; {} GUI apps, {} windows",
        apps.len(),
        apps.iter().map(|a| a.windows.len()).sum::<usize>()
    );
    assert_eq!(report.platform, "macos");
    assert!(!apps.is_empty() && apps.iter().all(|a| a.pid > 0));
    let Some(finder) = apps.iter().find(|a| a.bundle_id == "com.apple.finder") else {
        println!("No Finder in this login session");
        return Ok(());
    };
    let win = finder.windows.iter().find(|w| w.onscreen);
    if report.ax_trusted && win.is_none() {
        println!("No visible Finder window; not opening or raising one");
        return Ok(());
    }
    let mut session = ComputerSession::new(finder.pid, win.map_or(0, |w| w.window_id));
    let view = session.snapshot(true)?;
    assert!(view.png_base64.is_none());
    if report.ax_trusted {
        assert!(view.gate.is_none() && view.text.starts_with("[Window]"));
        println!(
            "Finder AX tokens {} -> {}",
            view.raw_ax_tokens, view.emitted_tokens
        );
    } else {
        assert!(
            matches!(view.gate,Some(ComputerGate::AxPermissionRequired{guidance}) if guidance.contains("Accessibility"))
        );
        println!("Finder snapshot denied: AxPermissionRequired");
    }
    Ok(())
}
#[test]
#[cfg(not(target_os = "macos"))]
fn unsupported_platform_fails_closed() {
    assert!(!doctor().ax_trusted && list_apps().is_err());
    let mut s = ComputerSession::new(std::process::id() + 1, 1);
    assert!(matches!(
        s.snapshot(true).unwrap().gate,
        Some(ComputerGate::UnsupportedPlatform { .. })
    ));
}
