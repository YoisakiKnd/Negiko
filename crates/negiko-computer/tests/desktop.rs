use negiko_computer::{
    AxNode, AxTree, ComputerGate, ComputerSession,
    ComputerStep::{self, *},
    DesktopAppInfo, MockDesktopBackend, Rect, WindowSummary, launch_background,
};
fn fixture() -> MockDesktopBackend {
    let bounds = Rect {
        x: 20,
        y: 20,
        w: 960,
        h: 640,
    };
    let win = WindowSummary {
        window_id: 55,
        title: "Studio".into(),
        bounds,
        onscreen: true,
    };
    let app = DesktopAppInfo {
        pid: std::process::id() + 1,
        bundle_id: "org.example.media".into(),
        name: "Music".into(),
        windows: vec![win.clone()],
        frontmost: false,
    };
    let mut nodes = vec![
        AxNode {
            role: "AXWindow".into(),
            bounds,
            ..Default::default()
        },
        AxNode {
            role: "AXMenuBar".into(),
            menu_count: 10,
            ..Default::default()
        },
    ];
    for m in 0..10 {
        let parent = nodes.len();
        nodes.push(AxNode {
            parent: Some(1),
            role: "AXMenuBarItem".into(),
            title: format!("Menu {m}"),
            bounds,
            ..Default::default()
        });
        for i in 0..25 {
            nodes.push(AxNode {
                role: "AXMenuItem".into(),
                parent: Some(parent),
                title: format!("Hidden command {m} {i}"),
                bounds,
                ..Default::default()
            });
        }
    }
    for group in 0..12 {
        let mut parent = 0;
        for depth in 0..8 {
            let role = ["AXGroup", "AXSplitGroup", "AXScrollArea"][depth % 3];
            nodes.push(AxNode {
                parent: Some(parent),
                role: role.into(),
                bounds,
                ..Default::default()
            });
            parent = nodes.len() - 1;
        }
        for i in (group..25).step_by(12) {
            let (role, title) = match i {
                0 => ("AXButton", "Play".into()),
                1 => ("AXStaticText", "Position".into()),
                2 => ("AXButton", "Delete Note".into()),
                3 => ("AXButton", "移到废纸篓".into()),
                4 => ("AXTextField", "Find".into()),
                5 => ("AXSlider", "Volume".into()),
                _ => ("AXButton", format!("Track control {i}")),
            };
            let identifier = if i == 1 {
                "status".into()
            } else {
                format!("control{i}")
            };
            let value = if i == 1 {
                "00:00".into()
            } else {
                String::new()
            };
            let bounds = Rect {
                x: 30 + (i % 5) * 175,
                y: 60 + (i / 5) * 80,
                w: 150,
                h: 40,
            };
            nodes.push(AxNode {
                parent: Some(parent),
                role: role.into(),
                identifier,
                title,
                value,
                bounds,
                ..Default::default()
            });
        }
    }
    while nodes.len() < 400 {
        nodes.push(AxNode {
            role: "AXButton".into(),
            title: "Spacer".into(),
            parent: Some(0),
            bounds: Rect {
                x: -400,
                y: -400,
                w: if nodes.len() % 2 == 0 { 0 } else { 20 },
                h: 20,
            },
            ..Default::default()
        })
    }
    assert_eq!(nodes.len(), 400);
    MockDesktopBackend::new(AxTree::new(app, win, nodes))
}
fn id(snapshot: &str, name: &str) -> String {
    snapshot
        .lines()
        .find(|s| s.contains(&format!("\"{name}\"")))
        .unwrap()
        .split_whitespace()
        .next()
        .unwrap()
        .to_owned()
}
fn click(snapshot: &str, name: &str) -> ComputerStep {
    Click {
        target_ref: id(snapshot, name),
        double: false,
        secondary: false,
    }
}
#[test]
fn collapse_400_and_play_delta() -> anyhow::Result<()> {
    let mock = fixture();
    let mut s = ComputerSession::with_mock(mock.clone());
    let first = s.snapshot(false)?;
    assert_eq!(first.text.matches("@c").count(), 25);
    assert!(first.text.contains("[menubar: 10 menus (collapsed)]"));
    assert!(
        !first.text.contains("AXGroup")
            && !first.text.contains("Hidden")
            && !first.text.contains("Spacer")
    );
    let after = s.act(click(&first.text, "Play"), false, None)?;
    println!(
        "400 nodes, raw={} full={} delta={}\n{}",
        first.raw_ax_tokens, first.emitted_tokens, after.emitted_tokens, after.text
    );
    assert!(first.emitted_tokens * 100 <= first.raw_ax_tokens * 15);
    assert!(
        after.delta
            && after.emitted_tokens < 60
            && after.emitted_tokens * 5 <= first.emitted_tokens
    );
    assert!(
        after.text.starts_with("[Computer Delta]")
            && after.text.contains("Pause")
            && after.text.contains("00:01")
    );
    assert_eq!(after.text.matches("~ @c").count(), 2);
    assert!(after.png_base64.is_none() && first.png_base64.is_none());
    let full = s.snapshot(true)?;
    assert!(!full.delta);
    for n in mock
        .tree()
        .nodes
        .iter()
        .filter(|n| n.identifier.starts_with("control") || n.identifier == "status")
    {
        let before = if n.title == "Pause" { "Play" } else { &n.title };
        assert_eq!(id(&first.text, before), id(&full.text, &n.title));
    }
    Ok(())
}
#[test]
fn hard_blocks_are_unconditional() -> anyhow::Result<()> {
    for target in [
        "com.apple.SecurityAgent",
        "com.apple.systempreferences",
        "com.apple.preference.security",
        "com.apple.keychainaccess",
        "com.apple.Terminal",
        "com.googlecode.iterm2",
        "CoreServicesUIAgent",
        "UserNotificationCenter",
        "Ghostty",
        "ssh-askpass",
        "Negiko",
        "nsh-app-negiko-custom",
    ] {
        let mock = fixture();
        mock.edit(|t| t.app.bundle_id = target.into());
        let mut s = ComputerSession::with_mock(mock.clone());
        assert!(
            matches!(
                s.snapshot(false)?.gate,
                Some(ComputerGate::TargetDenied { .. })
            ),
            "{target}"
        );
        assert!(s.decide(true).is_err() && mock.actions().is_empty());
    }
    let mut me = ComputerSession::new(std::process::id(), 55);
    assert!(matches!(
        me.snapshot(true)?.gate,
        Some(ComputerGate::TargetDenied { .. })
    ));
    for id in [
        "-a",
        "--args",
        ".a.b",
        "bad.id;/bin/x",
        "a..b",
        "org.x\n",
        "com.apple.Terminal",
    ] {
        assert!(launch_background(id).is_err());
    }
    Ok(())
}
#[test]
fn one_shot_decisions_and_stop_on_gate() -> anyhow::Result<()> {
    let mock = fixture();
    let mut s = ComputerSession::with_mock(mock.clone());
    let text = s.snapshot(false)?.text;
    for step in [
        click(&text, "Delete Note"),
        click(&text, "移到废纸篓"),
        PressKey {
            key_chord: "cmd+backspace".into(),
        },
        PressKey {
            key_chord: "cmd+q".into(),
        },
    ] {
        let start = mock.actions().len();
        let denied = s.batch(&[step.clone(), click(&text, "Play")], false, None)?;
        assert!(
            matches!(denied.gate, Some(ComputerGate::ApprovalRequired { .. }))
                && denied.completed_steps == 0
        );
        assert_eq!(mock.actions().len(), start);
        let grant = s.decide(true)?;
        assert!(s.decide(true).is_err());
        assert_eq!(s.act(step.clone(), false, grant)?.completed_steps, 1);
        assert!(s.act(step, false, None)?.gate.is_some());
        assert_eq!(mock.actions().len(), start + 1);
    }
    let wrong = s.decide(true)?;
    assert!(
        s.act(click(&text, "Delete Note"), false, wrong)?
            .gate
            .is_some()
    );
    Ok(())
}
#[test]
fn approval_expires_on_refresh_and_sensitive_targets_fail_closed() -> anyhow::Result<()> {
    let mock = fixture();
    mock.edit(|t| {
        let n = t.nodes.iter_mut().find(|n| n.title == "Play").unwrap();
        n.value = "Send".into();
    });
    let mut s = ComputerSession::with_mock(mock.clone());
    let step = click(&s.snapshot(false)?.text, "Play");
    assert!(matches!(
        s.act(step.clone(), false, None)?.gate,
        Some(ComputerGate::ApprovalRequired { .. })
    ));
    let grant = s.decide(true)?;
    s.snapshot(false)?;
    assert!(matches!(
        s.act(step, false, grant)?.gate,
        Some(ComputerGate::ApprovalRequired { .. })
    ));
    mock.edit(|t| {
        let n = t.nodes.iter_mut().find(|n| n.title == "Find").unwrap();
        n.secure = true;
        n.focused = true;
        n.value = "not-for-the-model".into();
    });
    assert!(!s.snapshot(true)?.text.contains("not-for-the-model"));
    assert!(s.capture_screenshot(None, None).is_err());
    assert!(matches!(
        s.act(
            PressKey {
                key_chord: "a".into()
            },
            false,
            None
        )?
        .gate,
        Some(ComputerGate::TargetDenied { .. })
    ));
    mock.edit(|t| t.nodes[0].title = "Negiko".into());
    assert!(matches!(
        s.snapshot(false)?.gate,
        Some(ComputerGate::TargetDenied { .. })
    ));
    assert!(mock.actions().is_empty());
    Ok(())
}
#[test]
fn batch_stale_roi_and_sparse() -> anyhow::Result<()> {
    let mock = fixture();
    let mut s = ComputerSession::with_mock(mock.clone());
    let text = s.snapshot(false)?.text;
    let field = id(&text, "Find");
    let out = s.batch(
        &[
            Fill {
                target_ref: field.clone(),
                value: "Noise".into(),
                append: false,
            },
            Fill {
                target_ref: field.clone(),
                value: " gate".into(),
                append: true,
            },
            SetValue {
                target_ref: id(&text, "Volume"),
                numeric_value: 0.8,
            },
            Wait { delay_ms: 5001 },
            click(&text, "Play"),
        ],
        false,
        None,
    )?;
    assert!(
        out.delta
            && out.error.is_some()
            && out.text.contains("Noise gate")
            && out.text.contains("0.8")
            && out.completed_steps == 3
    );
    assert!(
        s.batch(&vec![Wait { delay_ms: 1 }; 17], false, None)
            .is_err()
    );
    assert!(
        s.capture_screenshot(Some(&field), None)?
            .png_base64
            .unwrap()
            .starts_with("iVBOR")
    );
    assert!(
        s.capture_screenshot(
            None,
            Some(Rect {
                x: -1,
                y: 0,
                w: 20,
                h: 20
            })
        )
        .is_err()
    );
    mock.edit(|t| {
        t.nodes
            .iter_mut()
            .find(|n| n.title == "Play")
            .unwrap()
            .bounds
            .y += 100
    });
    assert!(s.act(click(&text, "Play"), false, None)?.error.is_some());
    assert_eq!(mock.actions().len(), 3);
    mock.edit(|t| t.nodes.truncate(1));
    let sparse = s.snapshot(false)?;
    assert!(sparse.text.contains("sparse AX tree") && sparse.png_base64.is_none());
    Ok(())
}

#[test]
fn quick_capture_uses_only_validated_window_without_baseline() -> anyhow::Result<()> {
    let mock = fixture();
    let mut session = ComputerSession::with_mock(mock.clone());
    let negiko_protocol::ControlOp::ComputerWindowCaptured {
        window_id,
        width,
        height,
        title,
        app_name,
        png_base64,
        ..
    } = session.capture_window_quick()?
    else {
        panic!()
    };
    assert_eq!((window_id, width, height), (55, 960, 640));
    assert_eq!((title.as_str(), app_name.as_str()), ("Studio", "Music"));
    assert!(png_base64.starts_with("iVBORw0KGgo"));
    mock.edit(|tree| tree.nodes[1].secure = true);
    assert!(session.capture_window_quick().is_err());
    mock.edit(|tree| {
        tree.nodes[1].secure = false;
        tree.app.bundle_id = "com.apple.Terminal".into()
    });
    assert!(
        ComputerSession::with_mock(mock)
            .capture_window_quick()
            .is_err()
    );
    Ok(())
}
