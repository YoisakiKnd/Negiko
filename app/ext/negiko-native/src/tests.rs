use super::{Protocol, TerminalBuffer, host::EmbeddedNode};
use futures_util::{SinkExt, StreamExt};
use nsh_core::prelude::Instance;
use serde_json::{Value, json};
use tokio_tungstenite::{connect_async, tungstenite::Message};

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
