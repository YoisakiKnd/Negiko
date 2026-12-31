use std::fmt::Write;

/// Remove escape sequences before interpreting CR. A bare trailing CR does
/// not erase the line until another frame actually arrives.
pub fn terminal_text(raw: &str) -> String {
    if !raw.contains(['\x1b', '\r', '\u{9b}', '\u{9d}']) {
        return raw.into();
    }
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    let mut start = 0;
    let mut overwrite = false;
    while let Some(c) = chars.next() {
        let control = match c {
            '\x1b' => chars.next(),
            '\u{9b}' => Some('['),
            '\u{9d}' => Some(']'),
            _ => None,
        };
        if let Some(code) = control {
            match code {
                '[' => {
                    while let Some(&v) = chars.peek() {
                        if !(' '..='~').contains(&v) {
                            break;
                        }
                        chars.next();
                        if v >= '@' {
                            break;
                        }
                    }
                }
                ']' => {
                    while let Some(&v) = chars.peek() {
                        if v == '\n' {
                            break;
                        }
                        chars.next();
                        if matches!(v, '\x07' | '\u{9c}')
                            || (v == '\x1b' && chars.next_if_eq(&'\\').is_some())
                        {
                            break;
                        }
                    }
                }
                _ => {}
            }
            continue;
        }
        if c == '\r' {
            overwrite = true;
            continue;
        }
        if overwrite && c != '\n' {
            out.truncate(start)
        }
        overwrite = false;
        out.push(c);
        if c == '\n' {
            start = out.len()
        }
    }
    out
}

pub(crate) fn diagnostic(s: &str) -> bool {
    let lower = s.to_ascii_lowercase();
    [
        "error",
        "exception",
        "fatal",
        "panic",
        "fail",
        "warning",
        "assert",
        "traceback",
        "caused by",
        "diff:",
        "-->",
    ]
    .iter()
    .any(|k| lower.contains(k))
        || s.split(':')
            .skip(1)
            .any(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

pub fn scrub_payloads(line: &str) -> String {
    let mut out = String::new();
    let mut copied = 0;
    let mut start = 0;
    for (i, b) in line.bytes().chain([0]).enumerate() {
        if b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'=' | b'_' | b'-') {
            continue;
        }
        if i - start >= 512
            && line.as_bytes()[start..i]
                .iter()
                .any(u8::is_ascii_alphanumeric)
        {
            out.push_str(&line[copied..start]);
            let _ = write!(
                out,
                "[omitted base64 payload: {} KiB]",
                (i - start).div_ceil(1024)
            );
            copied = i;
        }
        start = i + 1;
    }
    out.push_str(&line[copied..]);
    out
}

// Ignore only changing counters/timestamps, not differing source spans.
fn log_body(s: &str) -> &str {
    if let Some((prefix, rest)) = s.split_once(' ')
        && (prefix.starts_with('[') || prefix.ends_with(':') || prefix.ends_with('%'))
        && prefix.contains(|c: char| c.is_ascii_digit())
        && prefix
            .bytes()
            .all(|b| b.is_ascii_digit() || b"[]:.-%TZ".contains(&b))
    {
        return rest;
    }
    s
}

pub(crate) fn collapse(text: &str) -> String {
    let mut out = String::new();
    let mut lines = text.lines().peekable();
    while let Some(line) = lines.next() {
        let mut n = 0;
        let body = log_body(line.trim_start());
        let frame = body.starts_with("at ") || body.starts_with("File \"") || body.contains("::");
        if frame || !diagnostic(body) {
            while lines
                .next_if(|l| log_body(l.trim_start()) == body)
                .is_some()
            {
                n += 1;
            }
        }
        out.push_str(&scrub_payloads(line));
        if n > 0 {
            let _ = write!(out, "\n[... repeated {n} times]");
        }
        if lines.peek().is_some() || text.ends_with('\n') {
            out.push('\n')
        }
    }
    out
}
pub fn scrub(raw: &str) -> String {
    collapse(&terminal_text(raw))
}
