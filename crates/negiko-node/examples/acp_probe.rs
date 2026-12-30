//! Minimal real ACP agent for the stdio integration test. It never writes
//! directly: all reads, approvals and edits go through the ACP client.
use agent_client_protocol::*;
use std::{cell::OnceCell, path::PathBuf, rc::Rc};
use tokio_util::compat::{TokioAsyncReadCompatExt, TokioAsyncWriteCompatExt};

#[derive(Default)]
struct Probe {
    client: OnceCell<AgentSideConnection>,
    cwd: OnceCell<PathBuf>,
}
#[async_trait::async_trait(?Send)]
impl Agent for Probe {
    async fn initialize(&self, req: InitializeRequest) -> Result<InitializeResponse> {
        if !req.client_capabilities.fs.write_text_file || !req.client_capabilities.fs.read_text_file
        {
            return Err(Error::invalid_params());
        }
        Ok(InitializeResponse::new(req.protocol_version))
    }
    async fn authenticate(&self, _: AuthenticateRequest) -> Result<AuthenticateResponse> {
        Err(Error::method_not_found())
    }
    async fn new_session(&self, req: NewSessionRequest) -> Result<NewSessionResponse> {
        self.cwd.set(req.cwd).map_err(|_| Error::invalid_params())?;
        Ok(NewSessionResponse::new(SessionId::new("probe")))
    }
    async fn cancel(&self, _: CancelNotification) -> Result<()> {
        Ok(())
    }
    async fn prompt(&self, req: PromptRequest) -> Result<PromptResponse> {
        let client = self.client.get().ok_or_else(Error::internal_error)?;
        let sid = req.session_id;
        let path = self
            .cwd
            .get()
            .ok_or_else(Error::internal_error)?
            .join("file.txt");
        let send =
            |update| client.session_notification(SessionNotification::new(sid.clone(), update));
        send(SessionUpdate::AgentThoughtChunk(ContentChunk::new(
            "planning".into(),
        )))
        .await?;
        send(SessionUpdate::AgentMessageChunk(ContentChunk::new(
            std::env::var("NEGIKO_PROBE_MESSAGE")
                .unwrap_or_else(|_| "editing".into())
                .into(),
        )))
        .await?;
        let call = ToolCall::new("edit-1", "Edit file")
            .kind(ToolKind::Edit)
            .locations(vec![ToolCallLocation::new(&path)]);
        send(SessionUpdate::ToolCall(call.clone())).await?;
        let response = client
            .request_permission(RequestPermissionRequest::new(
                sid.clone(),
                call.into(),
                vec![
                    PermissionOption::new("allow", "Allow once", PermissionOptionKind::AllowOnce),
                    PermissionOption::new(
                        "always",
                        "Allow session",
                        PermissionOptionKind::AllowAlways,
                    ),
                    PermissionOption::new("no", "Deny", PermissionOptionKind::RejectOnce),
                ],
            ))
            .await?;
        if !matches!(response.outcome,RequestPermissionOutcome::Selected(selected) if selected.option_id.to_string()!="no")
        {
            return Ok(PromptResponse::new(StopReason::Cancelled));
        }
        let update = |status| {
            SessionUpdate::ToolCallUpdate(ToolCallUpdate::new(
                "edit-1",
                ToolCallUpdateFields::new().status(status),
            ))
        };
        send(update(ToolCallStatus::InProgress)).await?;
        let old = client
            .read_text_file(ReadTextFileRequest::new(sid.clone(), &path))
            .await?
            .content;
        client
            .write_text_file(WriteTextFileRequest::new(
                sid.clone(),
                &path,
                format!("{old}edited\n"),
            ))
            .await?;
        send(update(ToolCallStatus::Completed)).await?;
        Ok(PromptResponse::new(StopReason::EndTurn))
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    tokio::task::LocalSet::new()
        .run_until(async {
            let agent = Rc::new(Probe::default());
            let (client, io) = AgentSideConnection::new(
                agent.clone(),
                tokio::io::stdout().compat_write(),
                tokio::io::stdin().compat(),
                |task| {
                    tokio::task::spawn_local(task);
                },
            );
            agent
                .client
                .set(client)
                .map_err(|_| Error::internal_error())?;
            io.await
        })
        .await
}
