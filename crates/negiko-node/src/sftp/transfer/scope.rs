use super::*;
const MAX_BYTES: u64 = 8 << 30;
const MAX_PLAN: usize = 512 * 1024;

fn check_ancestors(s: &mut SftpSession, path: &str) -> Result<()> {
    for (at, _) in path.match_indices('/').filter(|(i, _)| *i > 0) {
        let a = s
            .stat_no_follow(&path[..at])?
            .context("directory disappeared")?;
        ensure!(is_dir_attrs(a), "non-directory or symbolic link in scope");
    }
    Ok(())
}
/// A bounded breadth-first plan. Nothing is deleted until the complete plan
/// has passed admission, and each path is rechecked before the mutation.
pub(super) fn scan(s: &mut SftpSession, path: &str, remove: bool) -> Result<Op> {
    ensure!(
        !path.trim().is_empty() && path == path.trim() && !path.contains(char::is_control),
        "invalid scope"
    );
    if remove {
        ensure!(
            path.starts_with('/') && !path.trim_matches('/').is_empty(),
            "delete requires absolute non-root directory"
        );
    }
    let root = normalize_remote_path(s, path)?
        .trim_end_matches('/')
        .to_owned();
    ensure!(
        !root.split('/').any(|part| matches!(part, "." | "..")),
        "invalid scope component"
    );
    let root = if root.is_empty() { "/".into() } else { root };
    check_ancestors(s, &root)?;
    let a = s.stat_no_follow(&root)?.context("scope missing")?;
    ensure!(is_dir_attrs(a), "scope is not a directory");
    let _plan = s
        .pool
        .lease(Kind::Sftp, MAX_PLAN + 256 * 1024)
        .map_err(|_| anyhow!("SFTP plan memory limit"))?;
    let mut used = root.len();
    let mut plan = vec![(root, true, 0)];
    let (mut files, mut dirs, mut total_bytes, mut skipped_symlinks, mut truncated) =
        (0, 1, 0u64, 0, false);
    let mut cursor = 0;
    while cursor < plan.len() && !truncated {
        let (parent, is_dir, depth) = plan[cursor].clone();
        cursor += 1;
        if !is_dir {
            continue;
        }
        ensure!(
            s.stat_no_follow(&parent)?.is_some_and(is_dir_attrs),
            "directory changed"
        );
        let id = s.alloc_id();
        let p = s.call(
            id,
            &Request::Path {
                id,
                op: PathOp::OpenDir,
                path: parent.as_bytes(),
            },
        )?;
        let Response::Handle { handle, .. } = parse(p.payload())? else {
            bail!("opendir failed")
        };
        'pages: loop {
            let id = s.alloc_id();
            let page = s.call(
                id,
                &Request::Handle {
                    id,
                    op: HandleOp::ReadDir,
                    handle,
                },
            )?;
            match parse(page.payload())? {
                Response::Status {
                    code: SSH_FX_EOF, ..
                } => break,
                Response::Names { names, .. } if !names.is_empty() => {
                    for item in names.iter() {
                        let entry = item?;
                        let name = std::str::from_utf8(entry.filename)?;
                        if matches!(name, "." | "..") {
                            continue;
                        }
                        ensure!(
                            !name.is_empty() && !name.contains(['/', '\0']),
                            "invalid remote name"
                        );
                        let child = format!("{}/{name}", parent.trim_end_matches('/'));
                        used += child.len() + 96;
                        if used > MAX_PLAN || child.len() > PATH_LIMIT || depth >= 16 {
                            truncated = true;
                            break 'pages;
                        }
                        let attrs = entry.attrs;
                        if is_symlink_attrs(attrs) {
                            skipped_symlinks += 1;
                            continue;
                        }
                        let directory = is_dir_attrs(attrs);
                        if directory {
                            if dirs >= 512 {
                                truncated = true;
                                break 'pages;
                            }
                            dirs += 1;
                        } else if attrs.permissions.is_some_and(|m| m & 0o170000 == 0o100000) {
                            let size = attrs.size.context("missing file size")?;
                            if files >= 2000 || size > MAX_BYTES - total_bytes {
                                truncated = true;
                                break 'pages;
                            }
                            files += 1;
                            total_bytes += size;
                        } else {
                            truncated = true;
                            break 'pages;
                        }
                        plan.push((child, directory, depth + 1));
                    }
                }
                _ => bail!("invalid readdir response"),
            }
        }
        s.close_handle(handle);
    }
    if !remove {
        return Ok(Op::SftpScopePreview {
            files,
            dirs,
            total_bytes,
            skipped_symlinks,
            truncated,
        });
    }
    ensure!(
        !truncated && skipped_symlinks == 0,
        "refusing incomplete or symlink-containing delete scope"
    );
    for (p, directory, _) in plan.into_iter().rev() {
        check_ancestors(s, &p)?;
        let a = s.stat_no_follow(&p)?.context("entry disappeared")?;
        ensure!(
            if directory {
                is_dir_attrs(a)
            } else {
                a.permissions.is_some_and(|m| m & 0o170000 == 0o100000)
            },
            "scope changed"
        );
        s.status(|id| Request::Path {
            id,
            op: if directory {
                PathOp::Rmdir
            } else {
                PathOp::Remove
            },
            path: p.as_bytes(),
        })?;
    }
    Ok(Op::Ack)
}
