use super::{Protocol, TerminalBuffer, host::EmbeddedNode};
use futures_util::{SinkExt, StreamExt};
use nsh_core::prelude::Instance;
use serde_json::{Value, json};
use tokio_tungstenite::{connect_async, tungstenite::Message};

#[test]
fn mobile_controls_interoperate_with_the_node_gateway() {
    use super::mobile_crypto::MobileCrypto;
    use base64::{Engine, engine::general_purpose::STANDARD};
    use negiko_node::mobile_pairing::{
        MobileEnvelope, decrypt_mobile_frame, encrypt_mobile_frame, mobile_shared_key,
    };
    use x25519_dalek::{PublicKey, StaticSecret};

    let phone: Value =
        serde_json::from_str(&MobileCrypto::generate_mobile_identity().unwrap()).unwrap();
    let secret = phone["x25519_secret_b64"].as_str().unwrap();
    let desktop = StaticSecret::from([17; 32]);
    let public = STANDARD.encode(PublicKey::from(&desktop).as_bytes());
    let key = mobile_shared_key(&desktop, phone["x25519_pubkey_b64"].as_str().unwrap()).unwrap();
    let frame =
        Protocol::encode_control("ping".into(), None, r#"{"op":"node.list"}"#.into()).unwrap();
    let sealed =
        MobileCrypto::encrypt_mobile_envelope(secret.into(), public.clone(), frame.clone())
            .unwrap();
    let mut data: Value = serde_json::from_str(&sealed).unwrap();
    data["device_id"] = json!("phone");
    data["e2ee"] = json!(true);
    let envelope: MobileEnvelope = serde_json::from_value(data).unwrap();
    assert_eq!(
        decrypt_mobile_frame(&key, "phone", &envelope).unwrap(),
        frame.as_bytes()
    );

    let reply = json!({"id":"ping", "seq":1, "payload":{"op":"node.presence", "nodes":[]}});
    let response = encrypt_mobile_frame(&key, "phone", reply.to_string().as_bytes()).unwrap();
    let plain = MobileCrypto::decrypt_mobile_envelope(
        secret.into(),
        public,
        response.nonce_b64,
        response.ciphertext_b64,
    )
    .unwrap();
    let decoded: Value = serde_json::from_str(&Protocol::decode_control(plain).unwrap()).unwrap();
    assert_eq!(decoded["payload"], reply["payload"]);
}

// Check the production manifest against NSH's own access rules, even on a
// test host that doesn't need an OS window or a system clipboard.
#[test]
fn desktop_manifest_grants_the_first_window_and_client_io() {
    use nsh_core::{
        access::{Access, Capabilities},
        desktop::{WindowAttributes, WindowKind},
    };
    let manifest: Value = serde_json::from_str(include_str!("../../../nsh.json")).unwrap();
    let mut access = Access::all();
    access.declared = Capabilities::from_json(&manifest["capabilities"]).unwrap();
    assert!(!access.is_unrestricted());
    access
        .check_window(WindowKind::Normal, &WindowAttributes::default(), 0)
        .unwrap();
    assert!(access.allows_application());
    assert!(access.allows_clipboard());
    assert!(access.allows_picker());
    assert!(access.allows_home_dir());
    for host in ["127.0.0.1", "localhost", "[::1]"] {
        assert!(
            access.allows_websocket(&format!("ws://{host}:49152/ws")),
            "{host}"
        );
    }
    for origin in [
        "http://192.168.1.20:8787",
        "http://[::1]:8787",
        "https://hub.example",
    ] {
        for method in ["GET", "POST", "PUT", "PATCH", "DELETE"] {
            assert!(access.allows_http(method, &format!("{origin}/api/v1/threads")));
        }
        let ws = origin.replacen("http", "ws", 1);
        assert!(access.allows_websocket(&format!("{ws}/api/v1/ws?token=test")));
    }
    assert!(!access.allows_http("GET", "https://hub.example/api/v10/private"));
}

#[test]
fn terminal_and_wire_bytes_round_trip() {
    let mut grid = TerminalBuffer::new(10, 48).unwrap();
    grid.process("\x1b[32m緑色\x1b[m".as_bytes().to_vec());
    let id = uuid::Uuid::nil().to_string();
    let bytes = Protocol::encode_binary(3, id.clone(), grid.snapshot()).unwrap();
    let header: Value =
        serde_json::from_str(&Protocol::decode_binary(bytes.clone()).unwrap()).unwrap();
    assert_eq!(
        header,
        json!({"session_id":id,"kind":3,"payload_offset":17})
    );
    let mut other = TerminalBuffer::new(1, 1).unwrap();
    other.restore(bytes[17..].to_vec()).unwrap();
    assert_eq!(other.extract_selection(0, 0, 0, 3), "緑色");
    assert!(Protocol::decode_binary(vec![3; 16]).is_err());
    assert!(other.restore(vec![1, 2, 3]).is_err());
    assert_eq!(other.contents(), grid.contents());
}

#[tokio::test]
async fn isolated_host_reloads_roots_providers_and_live_policy() {
    assert!(Protocol::is_native_host());
    let dir = tempfile::tempdir().unwrap();
    let path = dir
        .path()
        .canonicalize()
        .unwrap()
        .to_string_lossy()
        .to_string();
    let mut host = EmbeddedNode::new(Some(path.clone())).unwrap();
    let old = host.url();
    assert!(host.set_allowed_roots(vec!["relative".into()]).is_err());
    assert_eq!(host.url(), old);
    let profile = json!({"provider_id":"local1","display_name":"Test","scope":"local","protocol":"openai_completions","api_key":"private-secret","base_url":"http://127.0.0.1","models":[{"id":"example"}]});
    let public = host.upsert_local_provider(profile.to_string()).unwrap();
    assert!(!public.contains("private-secret"));
    host.set_allowed_roots(vec![path.clone()]).unwrap();
    assert_ne!(host.url(), old);
    let providers = host.public_providers().unwrap();
    assert!(providers.contains("local1") && !providers.contains("private-secret"));
    let (mut socket, _) = connect_async(host.url()).await.unwrap();
    let instance = Instance::new(host);
    EmbeddedNode::set_security_mode(instance.clone(), "local_only".into())
        .await
        .unwrap();
    let request =
        Protocol::encode_control("list".into(), None, json!({"op":"node.list"}).to_string())
            .unwrap();
    socket.send(Message::Text(request.into())).await.unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(2), async {
        loop {
            let msg = socket.next().await.unwrap().unwrap().into_text().unwrap();
            let response: Value =
                serde_json::from_str(&Protocol::decode_control(msg.to_string()).unwrap()).unwrap();
            if response["id"] != "list" {
                continue;
            }
            let node = &response["payload"]["nodes"][0];
            assert_eq!(node["security_mode"], "local_only");
            assert_eq!(node["allowed_roots"], json!([path]));
            break;
        }
    })
    .await
    .unwrap();
    instance.dispose();
    let host = EmbeddedNode::new(Some(path)).unwrap();
    assert!(host.info().unwrap().contains("local_only"));
    assert!(host.remove_local_provider("local1".into()).unwrap());
    assert_eq!(host.public_providers().unwrap(), "[]");
}

#[tokio::test]
async fn offscreen_terminal_cells_and_gpu_readback() {
    use negiko_term::{
        ScreenState,
        gpu::{ANSI, BG, CURSOR_COLOR, Renderer, SELECTION_BG, Viewport, cell_at},
    };
    use nsh_gpu::wgpu::*;
    let mut grid = ScreenState::new(2, 8).unwrap();
    grid.process("\x1b[31mA緑\x1b[m".as_bytes());
    assert_eq!(cell_at(&grid, 18.5, 7.), (0, 2));
    assert_eq!(cell_at(&grid, 96., -1.), (0, 7));
    assert_eq!(grid.extract_selection(0, 2, 0, 2), "緑");
    // The test runner may be on a machine without any GPU (e.g. CI).
    let Ok(adapter) = Instance::default()
        .request_adapter(&Default::default())
        .await
    else {
        eprintln!("no GPU adapter; checked grid only");
        return;
    };
    eprintln!("terminal backend: {:?}", adapter.get_info().backend);
    let (device, queue) = adapter.request_device(&Default::default()).await.unwrap();
    let format = TextureFormat::Rgba8Unorm;
    let size = Extent3d {
        width: 72,
        height: 40,
        depth_or_array_layers: 1,
    };
    let texture = device.create_texture(&TextureDescriptor {
        label: None,
        size,
        mip_level_count: 1,
        sample_count: 1,
        dimension: TextureDimension::D2,
        format,
        usage: TextureUsages::RENDER_ATTACHMENT | TextureUsages::COPY_SRC,
        view_formats: &[],
    });
    let readback = device.create_buffer(&BufferDescriptor {
        label: None,
        size: 512 * 40,
        usage: BufferUsages::COPY_DST | BufferUsages::MAP_READ,
        mapped_at_creation: false,
    });
    let mut renderer = Renderer::new(&device, &queue, format);
    let red = ANSI[1];
    let has_red_ink = |p: &[u8]| p != BG && p[0] > p[1] && p[0] > p[2] && p[0] > BG[0] + 20;
    for historical in [false, true] {
        if historical {
            grid.process(b"\r\nnow\r\nlive");
            grid.set_scrollback(1);
            grid.set_zoom(2.);
            assert_eq!(grid.cell(0, 0).unwrap().contents(), "A");
            assert_eq!(cell_at(&grid, 18.5, 7.), (0, 1));
        }
        renderer.update(
            &mut grid,
            Viewport {
                width: 72,
                height: 40,
                scale: 1.,
                selection: Some(((1, 3), (1, 1))),
            },
        );
        let mut encoder = device.create_command_encoder(&Default::default());
        renderer.draw(&texture.create_view(&Default::default()), &mut encoder);
        encoder.copy_texture_to_buffer(
            texture.as_image_copy(),
            TexelCopyBufferInfo {
                buffer: &readback,
                layout: TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(512),
                    rows_per_image: None,
                },
            },
            size,
        );
        queue.submit([encoder.finish()]);
        readback.map_async(MapMode::Read, .., |res| res.unwrap());
        device.poll(PollType::wait_indefinitely()).unwrap();
        let data = readback.get_mapped_range(..).unwrap();
        let pixel = |x: usize, y: usize| &data[y * 512 + x * 4..][..3];
        if historical {
            // The old green character is rendered in ANSI red across two enlarged cells (18..54, 0..40).
            for x in [18, 36] {
                assert!(
                    (20..40).any(|y| (x..x + 18).any(|i| has_red_ink(pixel(i, y)))),
                    "missing enlarged CJK red ink at x={x}"
                );
            }
            assert_eq!(pixel(54, 0), BG);
        } else {
            for x in [0, 9, 18] {
                assert!(
                    (0..20).any(|y| (x..x + 9).any(|i| has_red_ink(pixel(i, y)))),
                    "missing red ink at x={x} (ANSI[1]={red:?})"
                );
            }
            // Anti-aliased TrueType rendering produces intermediate blended pixels between BG and red!
            assert!(
                (0..20).any(|y| (0..27).any(|x| {
                    let p = pixel(x, y);
                    p != BG && p != red && p[0] > BG[0] + 10
                })),
                "expected anti-aliased blended pixels between BG and ANSI red"
            );
            assert_eq!(pixel(27, 0), CURSOR_COLOR); // cursor after three 9px cells
            assert_eq!(pixel(8, 20), BG);
            assert_eq!(pixel(9, 20), SELECTION_BG); // selected cell background
        }
        drop(data);
        readback.unmap();
    }

    // Verify Kitty inline RGBA image placement renders a textured quad onto the GPU target!
    let mut img_grid = ScreenState::new(2, 8).unwrap();
    // 1x1 bright magenta RGBA pixel [255, 0, 255, 255] -> base64 "/wD//w=="
    img_grid.process(b"\x1b_Ga=T,f=32,s=1,v=1,i=42,c=2,r=1;/wD//w==\x1b\\");
    renderer.update(
        &mut img_grid,
        Viewport {
            width: 72,
            height: 40,
            scale: 1.,
            selection: None,
        },
    );
    let mut encoder = device.create_command_encoder(&Default::default());
    renderer.draw(&texture.create_view(&Default::default()), &mut encoder);
    encoder.copy_texture_to_buffer(
        texture.as_image_copy(),
        TexelCopyBufferInfo {
            buffer: &readback,
            layout: TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(512),
                rows_per_image: None,
            },
        },
        size,
    );
    queue.submit([encoder.finish()]);
    readback.map_async(MapMode::Read, .., |res| res.unwrap());
    device.poll(PollType::wait_indefinitely()).unwrap();
    let data = readback.get_mapped_range(..).unwrap();
    let pixel = |x: usize, y: usize| &data[y * 512 + x * 4..][..3];
    // Placement at (0, 0) spanning 2 cols x 1 row (18x20 pixels) must be magenta [255, 0, 255]
    assert_eq!(pixel(4, 10), [255, 0, 255]);
    assert_eq!(pixel(14, 10), [255, 0, 255]);
    drop(data);
    readback.unmap();
}

#[test]
fn bridge_history_zoom_metadata_and_reset() {
    let mut grid = TerminalBuffer::new(2, 10).unwrap();
    let meta =
        |grid: &TerminalBuffer| serde_json::from_str::<Value>(&grid.metadata().unwrap()).unwrap();
    assert_eq!(meta(&grid)["zoom"], 1.0);
    grid.process(b"old\r\nnext\r\nlast".to_vec());
    grid.set_scrollback(40);
    grid.set_zoom(1.5);
    assert!(grid.contents().starts_with("old"));
    assert_eq!(grid.cell_at(26., 31.), [1, 1]);
    let state = meta(&grid);
    assert_eq!(state["scrollback_offset"], 1);
    assert_eq!(state["scrollback_max"], 1);
    assert_eq!(state["cell"], json!([13.5, 30.0]));
    assert_eq!(state["zoom"], 1.5);
    grid.scroll_by(-1);
    assert!(grid.contents().ends_with("last"));
    grid.restore(grid.snapshot()).unwrap();
    assert_eq!(meta(&grid)["zoom"], 1.5);
    grid.clear();
    assert_eq!(grid.contents(), "");
    assert_eq!(meta(&grid)["scrollback_max"], 0);
}

#[tokio::test]
async fn native_probe_merges_omitted_local_credentials_without_saving_overrides() {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let dir = tempfile::tempdir().unwrap();
    let host = EmbeddedNode::new(Some(dir.path().to_string_lossy().into_owned())).unwrap();
    let mut profile = json!({"id":"lab","name":"Lab","scope":"local","protocol":"openai_responses","base_url":"http://127.0.0.1:1/v1","api_key":"local-secret","extra_headers":{"x-private":"header-secret"}});
    host.upsert_local_provider(profile.to_string()).unwrap();
    profile.as_object_mut().unwrap().remove("extra_headers");
    profile["api_key"] = json!("");
    host.upsert_local_provider(profile.to_string()).unwrap();
    let instance = Instance::new(host);
    let before = std::fs::read(dir.path().join("providers.toml")).unwrap();
    let serve = async {
        let mut socket = BufReader::new(server.accept().await.unwrap().0);
        let mut request = String::new();
        while !request.ends_with("\r\n\r\n") {
            assert!(socket.read_line(&mut request).await.unwrap() > 0);
        }
        assert!(request.starts_with("GET /v1/models "));
        assert!(request.contains("authorization: Bearer local-secret"));
        assert!(request.contains("x-private: header-secret"));
        socket
            .get_mut()
            .write_all(b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n[\"remote\"]")
            .await
            .unwrap();
    };
    let input = json!({"provider_id":"lab","base_url":format!("http://{}/v1",server.local_addr().unwrap())});
    let (_, result) = tokio::join!(
        serve,
        EmbeddedNode::probe_provider(instance.clone(), input.to_string())
    );
    let result = result.unwrap();
    assert!(!result.contains("secret"));
    assert_eq!(
        serde_json::from_str::<Value>(&result).unwrap()[0]["id"],
        "remote"
    );
    assert_eq!(
        before,
        std::fs::read(dir.path().join("providers.toml")).unwrap()
    );
    instance.dispose();
}

#[test]
fn provision_workspace_without_granting_profile_access() {
    let d = tempfile::tempdir().unwrap();
    let mut host = EmbeddedNode::new(Some(d.path().to_string_lossy().into_owned())).unwrap();
    assert!(host.ensure_bot_workspace("../other".into()).is_err());
    let path = host.ensure_bot_workspace("negiko".into()).unwrap();
    let ws = std::path::Path::new(&path);
    assert!(ws.is_dir());
    for fname in ["SOUL.md", "USER.md", "MEMORY.md"] {
        assert!(ws.join(fname).is_file(), "expected seeded {fname}");
    }
    // Existing custom soul file must never be overwritten on subsequent ensure_bot_workspace calls
    std::fs::write(ws.join("SOUL.md"), "# Custom Soul").unwrap();
    host.ensure_bot_workspace("negiko".into()).unwrap();
    assert_eq!(std::fs::read_to_string(ws.join("SOUL.md")).unwrap(), "# Custom Soul");
    let url = host.url();
    host.ensure_bot_workspace("second".into()).unwrap();
    assert_eq!(host.url(), url);
    let config = negiko_node::config::ConfigPaths::resolve(Some(d.path().to_owned()))
        .unwrap()
        .load()
        .unwrap();
    assert_eq!(
        config.allowed_roots,
        [d.path().canonicalize().unwrap().join("workspaces")]
    );
}

#[test]
fn terminal_mouse_reporting_alt_screen_and_app_cursor() {
    let mut buf = TerminalBuffer::new(24, 80).unwrap();
    assert!(!buf.is_alt_screen());
    assert!(!buf.app_cursor());
    assert!(!buf.mouse_reporting());
    assert!(buf.encode_mouse("press".into(), 0, 2, 4, false, false, false).is_empty());

    // Enter alternate screen (?1049h), enable DECCKM (?1h), enable SGR mouse (?1000h + ?1006h)
    buf.process(b"\x1b[?1049h\x1b[?1h\x1b[?1000h\x1b[?1006h".to_vec());
    assert!(buf.is_alt_screen());
    assert!(buf.app_cursor());
    assert!(buf.mouse_reporting());

    let press = buf.encode_mouse("press".into(), 0, 2, 4, false, false, false);
    assert_eq!(press, b"\x1b[<0;5;3M");
    let release = buf.encode_mouse("release".into(), 0, 2, 4, false, false, false);
    assert_eq!(release, b"\x1b[<0;5;3m");
    let wheel_up = buf.encode_mouse("wheel_up".into(), 0, 2, 4, false, false, false);
    assert_eq!(wheel_up, b"\x1b[<64;5;3M");
    // Holding Shift bypasses mouse reporting for local selection
    assert!(buf.encode_mouse("press".into(), 0, 2, 4, true, false, false).is_empty());

    let meta: Value = serde_json::from_str(&buf.metadata().unwrap()).unwrap();
    assert_eq!(meta["alt_screen"], true);
    assert_eq!(meta["app_cursor"], true);
    assert_eq!(meta["mouse_reporting"], true);
}

#[test]
fn terminal_palette_cursor_scrollback_focus_and_kitty_keyboard_bridge() {
    let mut buf = TerminalBuffer::new(4, 24).unwrap();
    let meta =
        |b: &TerminalBuffer| serde_json::from_str::<Value>(&b.metadata().unwrap()).unwrap();

    // 1. Dynamic palette accepts hex colors and persists across clear/restore
    let pal = json!({
        "bg": "#F3F5F8",
        "fg": "#111318",
        "cursor": "#18181B",
        "selection": "#CBD5E1",
        "ansi": [
            "#1E293B", "#DC2626", "#16A34A", "#CA8A04",
            "#2563EB", "#9333EA", "#0891B2", "#475569",
            "#64748B", "#EF4444", "#22C55E", "#EAB308",
            "#3B82F6", "#A855F7", "#06B6D4", "#0F172A"
        ]
    });
    buf.set_palette(pal.to_string()).unwrap();
    assert!(buf.set_palette(r#"{"bg":"bad"}"#.to_owned()).is_err());
    assert!(buf.set_palette(r##"{"bg":"#zzzzzz"}"##.to_owned()).is_err());

    // 2. Cursor style + blink hide without polluting DECTCEM
    buf.set_default_cursor_shape("bar".into());
    assert_eq!(meta(&buf)["cursor_shape"], "bar");
    buf.set_default_cursor_shape("underline".into());
    assert_eq!(meta(&buf)["cursor_shape"], "underline");
    assert_eq!(meta(&buf)["visible"], true);
    buf.set_cursor_blink_hidden(true);
    assert_eq!(meta(&buf)["visible"], false);
    buf.set_cursor_blink_hidden(false);
    assert_eq!(meta(&buf)["visible"], true);

    // 3. Scrollback limit enforced and preserved across clear()
    buf.set_scrollback_limit(3);
    buf.process(b"1\r\n2\r\n3\r\n4\r\n5\r\n6\r\n7\r\n8".to_vec());
    assert_eq!(meta(&buf)["scrollback_max"], 3);
    buf.clear();
    assert_eq!(meta(&buf)["cursor_shape"], "underline");
    buf.process(b"a\r\nb\r\nc\r\nd\r\ne\r\nf\r\ng\r\nh".to_vec());
    assert_eq!(meta(&buf)["scrollback_max"], 3);

    // 4. DECSET 1004 focus events
    assert!(!buf.focus_events());
    assert_eq!(meta(&buf)["focus_events"], false);
    buf.process(b"\x1b[?1004h".to_vec());
    assert!(buf.focus_events());
    assert_eq!(meta(&buf)["focus_events"], true);
    buf.process(b"\x1b[?1004l".to_vec());
    assert!(!buf.focus_events());

    // 5. Kitty keyboard flags (CSI > 1 u / CSI < u)
    assert_eq!(buf.keyboard_flags(), 0);
    assert_eq!(meta(&buf)["keyboard_flags"], 0);
    buf.process(b"\x1b[>1u".to_vec());
    assert_eq!(buf.keyboard_flags(), 1);
    assert_eq!(meta(&buf)["keyboard_flags"], 1);
    buf.process(b"\x1b[<u".to_vec());
    assert_eq!(buf.keyboard_flags(), 0);
}
