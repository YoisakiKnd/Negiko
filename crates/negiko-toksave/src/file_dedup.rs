use sha2::{Digest, Sha256};
use std::{collections::HashMap, fmt::Write};

#[derive(Debug)]
struct Read {
    sha256_hex: String,
    turn_index: u64,
    line_count: usize,
}
#[derive(Default, Debug)]
pub struct SessionFileTracker {
    reads: HashMap<(String, String), Read>,
}
impl SessionFileTracker {
    /// The host supplies a workspace-qualified path; no ambient filesystem
    /// access (and no following symlinks) is needed in the tracker.
    pub fn read(
        &mut self,
        canonical_path: &str,
        range_key: &str,
        content: &str,
        turn_index: u64,
        force_full: bool,
    ) -> String {
        let key = (canonical_path.to_owned(), range_key.to_owned());
        let sha256_hex = format!("{:x}", Sha256::digest(content));
        if !force_full
            && let Some(old) = self.reads.get(&key)
            && old.sha256_hex == sha256_hex
        {
            return format!(
                "[toksave: {canonical_path} unchanged since turn #{} (sha256: {}, {} lines). Refer to earlier content in context or request a specific line_start..line_end range.]",
                old.turn_index,
                &sha256_hex[..10],
                old.line_count
            );
        }
        self.reads.insert(
            key,
            Read {
                sha256_hex,
                turn_index,
                line_count: content.lines().count(),
            },
        );
        content.into()
    }
}

fn declaration(ext: &str, s: &str) -> bool {
    let has = |prefixes: &[&str]| prefixes.iter().any(|p| s.starts_with(p));
    match ext {
        "rs" => has(&[
            "fn ",
            "async fn ",
            "unsafe fn ",
            "struct ",
            "enum ",
            "trait ",
            "impl ",
            "impl<",
            "mod ",
            "type ",
            "macro_rules!",
            "pub ",
            "pub(",
            "const fn ",
        ]),
        "ts" | "tsx" | "js" => {
            has(&[
                "export ",
                "class ",
                "interface ",
                "type ",
                "function ",
                "async function ",
                "declare ",
            ]) || (s.starts_with("const ") && s.contains("=>"))
        }
        "py" => has(&["def ", "async def ", "class "]),
        "go" => has(&["func ", "type "]),
        "md" => s.trim_start_matches('#').starts_with(' ') && s.starts_with('#'),
        _ => {
            has(&[
                "class ",
                "struct ",
                "enum ",
                "namespace ",
                "interface ",
                "typedef ",
                "public ",
                "protected ",
                "private ",
            ]) || (s
                .split_once('(')
                .is_some_and(|(before, _)| before.contains(' ') && !before.contains('='))
                && !has(&["if ", "while ", "switch ", "for ", "return ", "//", "*"])
                && !s.ends_with(';'))
        }
    }
}

pub fn skeletonize_code(path: &str, content: &str, max_full_lines: usize) -> String {
    let ext = path.rsplit('.').next().unwrap_or_default();
    if !matches!(
        ext,
        "rs" | "ts" | "tsx" | "js" | "py" | "go" | "c" | "cpp" | "java" | "md"
    ) {
        return content.into();
    }
    let lines: Vec<_> = content.lines().collect();
    let n = lines.len();
    if n <= max_full_lines {
        return content.into();
    }
    let mut out = lines[..n.min(60)].join("\n");
    out.push_str("\n\n[toksave: symbol map]\n");
    let mut fenced = false;
    for (i, line) in lines.iter().enumerate() {
        let s = line.trim();
        if ext == "md" && (s.starts_with("\x60\x60\x60") || s.starts_with("~~~")) {
            fenced = !fenced
        }
        if fenced || !declaration(ext, s) || s.starts_with("pub use ") {
            continue;
        }
        let start = i + 1;
        let _ = write!(out, "L{start}");
        // Only infer an end when a matching standalone terminator is clear.
        let indent = &line[..line.len() - line.trim_start().len()];
        if s.ends_with('{')
            && !matches!(ext, "md" | "py")
            && let Some((end, l)) = lines.iter().enumerate().skip(start).find(|(_, l)| {
                !l.trim().is_empty()
                    && (!l.starts_with(indent) || l.trim_start().len() + indent.len() >= l.len())
            })
            && l.strip_prefix(indent)
                .is_some_and(|rest| matches!(rest.trim_end(), "}" | "};"))
        {
            let _ = write!(out, "-L{}", end + 1);
        }
        let _ = writeln!(out, ": {}", &s[..s.floor_char_boundary(180)]);
    }
    let _ = write!(
        out,
        "[toksave: file has {n} lines; showing header + symbol map. Re-read with start_line..end_line for specific implementation.]"
    );
    out
}
