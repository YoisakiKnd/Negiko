use negiko_node::{NodeHandle, Origin, Packet, config::NodeConfig};
use negiko_protocol::{ControlFrame, ControlOp as Op, GitStashAction};
use std::{fs, process::Command};

async fn run(node: &NodeHandle, op: Op) -> Op {
    let Packet::Control(frame) = node
        .request(
            Origin::Local,
            ControlFrame {
                id: "git-sc".into(),
                target_node_id: None,
                payload: op,
            },
        )
        .await
    else {
        panic!("expected control response");
    };
    frame.payload
}

#[tokio::test]
async fn git_non_repo_init_discard_log_commit_diff_and_stash() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    let cwd = root.to_string_lossy().into_owned();
    let node = NodeHandle::new(NodeConfig {
        allowed_roots: vec![root.clone()],
        ..Default::default()
    })
    .unwrap();

    // 1. Non-git directory returns is_repo = false instead of erroring.
    let status = run(&node, Op::LocalGitStatus { cwd: cwd.clone() }).await;
    let Op::LocalGitState {
        is_repo,
        branch,
        changes,
        ..
    } = status
    else {
        panic!("expected LocalGitState, got {status:?}");
    };
    assert!(!is_repo);
    assert!(branch.is_none());
    assert!(changes.is_empty());

    // 2. git_init turns the directory into a live repository.
    let inited = run(&node, Op::LocalGitInit { cwd: cwd.clone() }).await;
    assert!(matches!(inited, Op::LocalGitState { is_repo: true, .. }));

    // Configure local git identity for commits & stashes inside this temp repo.
    for args in [
        ["config", "user.name", "Negiko Test"],
        ["config", "user.email", "negiko@example.com"],
    ] {
        assert!(
            Command::new("git")
                .current_dir(&root)
                .args(args)
                .status()
                .unwrap()
                .success()
        );
    }

    // Empty repo log returns empty list cleanly.
    let empty_log = run(
        &node,
        Op::LocalGitLog {
            cwd: cwd.clone(),
            limit: 10,
        },
    )
    .await;
    assert!(matches!(empty_log, Op::LocalGitCommits { commits } if commits.is_empty()));

    // 3. Stage & commit initial file, then verify log + commit diff preview.
    fs::write(root.join("app.txt"), "v1\n").unwrap();
    let staged = run(
        &node,
        Op::LocalGitStage {
            cwd: cwd.clone(),
            paths: vec!["app.txt".into()],
            stage: true,
        },
    )
    .await;
    assert!(matches!(staged, Op::LocalGitState { is_repo: true, .. }));

    let committed = run(
        &node,
        Op::LocalGitCommit {
            cwd: cwd.clone(),
            message: "feat: initial commit".into(),
        },
    )
    .await;
    assert!(matches!(committed, Op::LocalGitCommitted { .. }));

    let Op::LocalGitCommits { commits } = run(
        &node,
        Op::LocalGitLog {
            cwd: cwd.clone(),
            limit: 10,
        },
    )
    .await
    else {
        panic!("expected LocalGitCommits");
    };
    assert_eq!(commits.len(), 1);
    assert_eq!(commits[0].subject, "feat: initial commit");

    let Op::LocalGitDiffPreview { unified_diff, .. } = run(
        &node,
        Op::LocalGitDiff {
            cwd: cwd.clone(),
            path: None,
            staged: false,
            base_ref: None,
            commit: Some(commits[0].hash.clone()),
        },
    )
    .await
    else {
        panic!("expected commit diff preview");
    };
    assert!(unified_diff.contains("+v1"));

    // 4. Discard tracked modification + untracked file, and reject traversal / flag injection.
    fs::write(root.join("app.txt"), "v2 dirty\n").unwrap();
    fs::write(root.join("scratch.tmp"), "remove me\n").unwrap();

    for bad in ["../escape", "-rf", ".git/config"] {
        assert!(
            matches!(
                run(
                    &node,
                    Op::LocalGitDiscard {
                        cwd: cwd.clone(),
                        paths: vec![bad.into()],
                    }
                )
                .await,
                Op::Error { .. }
            ),
            "expected discard rejection for {bad}"
        );
    }

    let Op::LocalGitState { changes, .. } = run(
        &node,
        Op::LocalGitDiscard {
            cwd: cwd.clone(),
            paths: vec!["app.txt".into(), "scratch.tmp".into()],
        },
    )
    .await
    else {
        panic!("expected LocalGitState after discard");
    };
    assert!(changes.is_empty());
    assert_eq!(fs::read_to_string(root.join("app.txt")).unwrap(), "v1\n");
    assert!(!root.join("scratch.tmp").exists());

    // 5. Stash push, list, pop, and drop.
    fs::write(root.join("app.txt"), "wip stash\n").unwrap();
    let Op::LocalGitStashes { entries } = run(
        &node,
        Op::LocalGitStash {
            cwd: cwd.clone(),
            action: GitStashAction::Push {
                message: Some("save wip".into()),
            },
        },
    )
    .await
    else {
        panic!("expected LocalGitStashes after push");
    };
    assert_eq!(entries.len(), 1);
    assert!(entries[0].message.contains("save wip"));
    assert_eq!(fs::read_to_string(root.join("app.txt")).unwrap(), "v1\n");

    let Op::LocalGitStashes { entries } = run(
        &node,
        Op::LocalGitStash {
            cwd: cwd.clone(),
            action: GitStashAction::Pop { index: 0 },
        },
    )
    .await
    else {
        panic!("expected LocalGitStashes after pop");
    };
    assert!(entries.is_empty());
    assert_eq!(
        fs::read_to_string(root.join("app.txt")).unwrap(),
        "wip stash\n"
    );
}
