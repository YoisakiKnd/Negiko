//! SSRF-guarded HTTP fetch and DuckDuckGo Lite web search shared by Node and Hub.
use negiko_protocol::WebSearchResult;
use reqwest::{Client, Url, header, redirect::Policy};
use serde::{Deserialize, Serialize};
use std::{
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    time::Duration,
};
use thiserror::Error;

const MAX_DOWNLOAD_BYTES: usize = 512 * 1024;
const MAX_TEXT_BYTES: usize = 32 * 1024;
const MAX_REDIRECTS: usize = 5;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
const DEFAULT_SEARCH_ENDPOINT: &str = "https://lite.duckduckgo.com/lite/";

#[derive(Debug, Error)]
pub enum WebError {
    #[error("invalid URL: {0}")]
    InvalidUrl(String),
    #[error("blocked by SSRF policy: {0}")]
    Blocked(String),
    #[error("too many redirects")]
    TooManyRedirects,
    #[error("request failed: {0}")]
    Request(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FetchedPage {
    pub url: String,
    pub title: Option<String>,
    pub content: String,
    pub truncated: bool,
}

#[derive(Clone, Debug)]
pub struct WebClient {
    allow_private: bool,
    #[cfg(test)]
    allow_private_first_hop_only: bool,
    search_endpoint: String,
}

impl Default for WebClient {
    fn default() -> Self {
        Self::new()
    }
}

impl WebClient {
    pub fn new() -> Self {
        Self {
            allow_private: false,
            #[cfg(test)]
            allow_private_first_hop_only: false,
            search_endpoint: DEFAULT_SEARCH_ENDPOINT.to_owned(),
        }
    }

    /// Test helper enabling loopback mock HTTP servers for HTML/search parser verification.
    pub fn for_testing(search_endpoint: impl Into<String>) -> Self {
        Self {
            allow_private: true,
            #[cfg(test)]
            allow_private_first_hop_only: false,
            search_endpoint: search_endpoint.into(),
        }
    }

    pub async fn fetch_url(&self, raw_url: &str) -> Result<FetchedPage, WebError> {
        let mut current =
            Url::parse(raw_url.trim()).map_err(|e| WebError::InvalidUrl(e.to_string()))?;
        let (final_url, content_type, body_bytes, download_truncated) =
            self.get_with_redirects(&mut current).await?;
        let raw_text = String::from_utf8_lossy(&body_bytes);
        let is_html = content_type.contains("html")
            || raw_text.trim_start().starts_with("<!")
            || raw_text.contains("<html")
            || raw_text.contains("<HTML");
        let (title, extracted) = if is_html {
            extract_readable_html(&raw_text)
        } else {
            (None, raw_text.into_owned())
        };
        let (content, text_truncated) = truncate_utf8(&extracted, MAX_TEXT_BYTES);
        Ok(FetchedPage {
            url: final_url.to_string(),
            title,
            content,
            truncated: download_truncated || text_truncated,
        })
    }

    pub async fn web_search(
        &self,
        query: &str,
        max_results: Option<u8>,
    ) -> Result<Vec<WebSearchResult>, WebError> {
        let query = query.trim();
        if query.is_empty() {
            return Err(WebError::InvalidUrl("empty search query".into()));
        }
        let mut url =
            Url::parse(&self.search_endpoint).map_err(|e| WebError::InvalidUrl(e.to_string()))?;
        url.query_pairs_mut().append_pair("q", query);
        let (_, _, body_bytes, _) = self.get_with_redirects(&mut url).await?;
        let html = String::from_utf8_lossy(&body_bytes);
        let limit = usize::from(max_results.unwrap_or(8).clamp(1, 20));
        Ok(parse_ddg_lite_results(&html, limit))
    }

    async fn get_with_redirects(
        &self,
        current: &mut Url,
    ) -> Result<(Url, String, Vec<u8>, bool), WebError> {
        for hop in 0..=MAX_REDIRECTS {
            let allow_private = self.allow_private || {
                #[cfg(test)]
                {
                    self.allow_private_first_hop_only && hop == 0
                }
                #[cfg(not(test))]
                {
                    false
                }
            };
            let (host, resolved) = self.validate_and_resolve(current, allow_private).await?;
            let client = Client::builder()
                .redirect(Policy::none())
                .timeout(REQUEST_TIMEOUT)
                .user_agent("Negiko/0.1 (+https://negiko.local)")
                .resolve(&host, resolved)
                .build()
                .map_err(|e| WebError::Request(e.to_string()))?;
            let mut resp = client
                .get(current.clone())
                .header(
                    header::ACCEPT,
                    "text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5",
                )
                .send()
                .await
                .map_err(|e| WebError::Request(e.to_string()))?;

            if resp.status().is_redirection() {
                if hop == MAX_REDIRECTS {
                    return Err(WebError::TooManyRedirects);
                }
                let loc = resp
                    .headers()
                    .get(header::LOCATION)
                    .and_then(|v| v.to_str().ok())
                    .ok_or_else(|| WebError::Request("redirect without location".into()))?;
                *current = current
                    .join(loc)
                    .map_err(|e| WebError::InvalidUrl(e.to_string()))?;
                continue;
            }
            if !resp.status().is_success() {
                return Err(WebError::Request(format!(
                    "HTTP {}",
                    resp.status().as_u16()
                )));
            }
            let content_type = resp
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_ascii_lowercase();
            let mut bytes = Vec::new();
            let mut truncated = false;
            while let Some(chunk) = resp
                .chunk()
                .await
                .map_err(|e| WebError::Request(e.to_string()))?
            {
                let remaining = MAX_DOWNLOAD_BYTES.saturating_sub(bytes.len());
                if chunk.len() > remaining {
                    bytes.extend_from_slice(&chunk[..remaining]);
                    truncated = true;
                    break;
                }
                bytes.extend_from_slice(&chunk);
            }
            return Ok((current.clone(), content_type, bytes, truncated));
        }
        Err(WebError::TooManyRedirects)
    }

    async fn validate_and_resolve(
        &self,
        url: &Url,
        allow_private: bool,
    ) -> Result<(String, SocketAddr), WebError> {
        if !matches!(url.scheme(), "http" | "https") {
            return Err(WebError::Blocked(format!(
                "scheme '{}' not allowed",
                url.scheme()
            )));
        }
        if !url.username().is_empty() || url.password().is_some() {
            return Err(WebError::Blocked("URL credentials not allowed".into()));
        }
        let host = url
            .host_str()
            .filter(|h| !h.is_empty())
            .ok_or_else(|| WebError::InvalidUrl("missing host".into()))?;
        let port = url
            .port_or_known_default()
            .ok_or_else(|| WebError::InvalidUrl("missing port".into()))?;
        let host_clean = host.trim_start_matches('[').trim_end_matches(']');
        let lower = host_clean.to_ascii_lowercase();

        if !allow_private
            && (lower == "localhost"
                || lower.ends_with(".localhost")
                || lower.ends_with(".local")
                || lower.ends_with(".internal"))
        {
            return Err(WebError::Blocked(format!("host '{host}' is local")));
        }

        if let Ok(ip) = host_clean.parse::<IpAddr>() {
            if !allow_private && !is_global_ip(ip) {
                return Err(WebError::Blocked(format!(
                    "IP {ip} is not globally routable"
                )));
            }
            return Ok((host_clean.to_owned(), SocketAddr::new(ip, port)));
        }

        let addrs: Vec<SocketAddr> = tokio::time::timeout(
            Duration::from_secs(5),
            tokio::net::lookup_host((host_clean, port)),
        )
        .await
        .map_err(|_| WebError::Request("DNS resolution timed out".into()))?
        .map_err(|e| WebError::Request(format!("DNS error: {e}")))?
        .collect();

        if addrs.is_empty() {
            return Err(WebError::Request("DNS returned no addresses".into()));
        }
        if !allow_private {
            for addr in &addrs {
                if !is_global_ip(addr.ip()) {
                    return Err(WebError::Blocked(format!(
                        "host '{host}' resolved to non-public IP {}",
                        addr.ip()
                    )));
                }
            }
        }
        Ok((host_clean.to_owned(), addrs[0]))
    }
}

pub fn is_global_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_global_v4(v4),
        IpAddr::V6(v6) => is_global_v6(v6),
    }
}

fn is_global_v4(v4: Ipv4Addr) -> bool {
    let o = v4.octets();
    let is_cgnat = o[0] == 100 && (o[1] & 0xc0) == 64;
    let is_this_net = o[0] == 0;
    let is_benchmark = o[0] == 198 && (o[1] == 18 || o[1] == 19);
    let is_reserved = o[0] >= 240;
    !(v4.is_private()
        || v4.is_loopback()
        || v4.is_link_local()
        || v4.is_broadcast()
        || v4.is_documentation()
        || v4.is_unspecified()
        || v4.is_multicast()
        || is_cgnat
        || is_this_net
        || is_benchmark
        || is_reserved)
}

fn is_global_v6(v6: Ipv6Addr) -> bool {
    if let Some(v4) = v6.to_ipv4_mapped() {
        return is_global_v4(v4);
    }
    let seg = v6.segments();
    let is_ula = (seg[0] & 0xfe00) == 0xfc00;
    let is_link_local = (seg[0] & 0xffc0) == 0xfe80;
    let is_site_local = (seg[0] & 0xffc0) == 0xfec0;
    let is_doc = seg[0] == 0x2001 && seg[1] == 0x0db8;
    !(v6.is_loopback()
        || v6.is_unspecified()
        || v6.is_multicast()
        || is_ula
        || is_link_local
        || is_site_local
        || is_doc)
}

fn truncate_utf8(text: &str, max_bytes: usize) -> (String, bool) {
    if text.len() <= max_bytes {
        return (text.to_owned(), false);
    }
    let end = text.floor_char_boundary(max_bytes);
    (text[..end].to_owned(), true)
}

pub fn extract_readable_html(html: &str) -> (Option<String>, String) {
    let title = extract_tag_inner(html, "title")
        .map(|raw| collapse_inline(&decode_entities(&strip_tags(&raw))))
        .filter(|s| !s.is_empty());

    let mut cleaned = html.to_owned();
    for tag in ["script", "style", "svg", "noscript", "title"] {
        cleaned = remove_tag_blocks(&cleaned, tag);
    }
    cleaned = remove_comments(&cleaned);

    let mut out = String::with_capacity(cleaned.len() / 2);
    let mut in_tag = false;
    let mut tag_buf = String::new();
    for ch in cleaned.chars() {
        if in_tag {
            if ch == '>' {
                in_tag = false;
                let name = tag_buf
                    .trim()
                    .trim_start_matches('/')
                    .split_whitespace()
                    .next()
                    .unwrap_or("")
                    .trim_end_matches('/')
                    .to_ascii_lowercase();
                if matches!(
                    name.as_str(),
                    "p" | "div"
                        | "br"
                        | "li"
                        | "tr"
                        | "h1"
                        | "h2"
                        | "h3"
                        | "h4"
                        | "h5"
                        | "h6"
                        | "pre"
                        | "blockquote"
                        | "section"
                        | "article"
                        | "header"
                        | "footer"
                ) {
                    out.push('\n');
                }
                tag_buf.clear();
            } else {
                tag_buf.push(ch);
            }
        } else if ch == '<' {
            in_tag = true;
            tag_buf.clear();
        } else {
            out.push(ch);
        }
    }

    let decoded = decode_entities(&out);
    let mut lines = Vec::new();
    for line in decoded.lines() {
        let collapsed = collapse_inline(line);
        if !collapsed.is_empty() {
            lines.push(collapsed);
        }
    }
    (title, lines.join("\n"))
}

pub fn parse_ddg_lite_results(html: &str, limit: usize) -> Vec<WebSearchResult> {
    let mut results = Vec::new();
    let lower = html.to_ascii_lowercase();
    let mut cursor = 0;

    while results.len() < limit {
        let Some(pos) = find_anchor_with_class(&lower, cursor, "result-link") else {
            break;
        };
        let Some(tag_end) = html[pos..].find('>').map(|i| pos + i) else {
            break;
        };
        let open_tag = &html[pos..=tag_end];
        let Some(close_rel) = lower[tag_end + 1..].find("</a>") else {
            break;
        };
        let close_pos = tag_end + 1 + close_rel;
        let raw_title = &html[tag_end + 1..close_pos];
        cursor = close_pos + 4;

        let href = extract_attr(open_tag, "href").unwrap_or_default();
        let url = unwrap_ddg_redirect(&decode_entities(&href));
        let title = collapse_inline(&decode_entities(&strip_tags(raw_title)));
        if url.is_empty() || title.is_empty() {
            continue;
        }

        let next_link = find_anchor_with_class(&lower, cursor, "result-link").unwrap_or(html.len());
        let snippet = extract_snippet_between(html, &lower, cursor, next_link).unwrap_or_default();

        results.push(WebSearchResult {
            title,
            url,
            snippet,
        });
    }
    results
}

fn find_anchor_with_class(lower: &str, from: usize, class_name: &str) -> Option<usize> {
    let mut pos = from;
    while let Some(rel) = lower[pos..].find("<a") {
        let start = pos + rel;
        let after = start + 2;
        if lower
            .as_bytes()
            .get(after)
            .is_some_and(|b| b.is_ascii_whitespace() || *b == b'>')
        {
            let end = lower[start..].find('>').map(|i| start + i)?;
            if lower[start..=end].contains(class_name) {
                return Some(start);
            }
            pos = end + 1;
        } else {
            pos = after;
        }
    }
    None
}

fn extract_snippet_between(html: &str, lower: &str, from: usize, to: usize) -> Option<String> {
    let slice_lower = &lower[from..to];
    let marker = slice_lower.find("result-snippet")?;
    let tag_start = from + slice_lower[..marker].rfind('<')?;
    let tag_end = tag_start + html[tag_start..to].find('>')?;
    let close_rel = lower[tag_end + 1..to].find("</td>")?;
    let inner = &html[tag_end + 1..tag_end + 1 + close_rel];
    Some(collapse_inline(&decode_entities(&strip_tags(inner))))
}

fn extract_attr(tag: &str, name: &str) -> Option<String> {
    let lower = tag.to_ascii_lowercase();
    let needle = format!("{name}=");
    let start = lower.find(&needle)? + needle.len();
    let rest = tag[start..].trim_start();
    if let Some(rest) = rest.strip_prefix('"') {
        let end = rest.find('"')?;
        Some(rest[..end].to_owned())
    } else if let Some(rest) = rest.strip_prefix('\'') {
        let end = rest.find('\'')?;
        Some(rest[..end].to_owned())
    } else {
        let end = rest
            .find(|c: char| c.is_ascii_whitespace() || c == '>')
            .unwrap_or(rest.len());
        Some(rest[..end].to_owned())
    }
}

fn unwrap_ddg_redirect(href: &str) -> String {
    let normalized = if href.starts_with("//") {
        format!("https:{href}")
    } else if href.starts_with('/') {
        format!("https://duckduckgo.com{href}")
    } else {
        href.to_owned()
    };
    if let Ok(parsed) = Url::parse(&normalized) {
        for (k, v) in parsed.query_pairs() {
            if k == "uddg" && !v.is_empty() {
                return v.into_owned();
            }
        }
    }
    normalized
}

fn extract_tag_inner(html: &str, tag: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let open = format!("<{tag}");
    let close = format!("</{tag}>");
    let start = lower.find(&open)?;
    let content_start = start + html[start..].find('>')? + 1;
    let end = content_start + lower[content_start..].find(&close)?;
    Some(html[content_start..end].to_owned())
}

fn remove_tag_blocks(input: &str, tag: &str) -> String {
    let open = format!("<{tag}");
    let close = format!("</{tag}>");
    let mut out = String::with_capacity(input.len());
    let mut cursor = 0;
    let lower = input.to_ascii_lowercase();
    while let Some(rel) = lower[cursor..].find(&open) {
        let start = cursor + rel;
        let next_byte = lower.as_bytes().get(start + open.len());
        if !matches!(next_byte, Some(b'>' | b'/' | b' ' | b'\t' | b'\n' | b'\r')) {
            out.push_str(&input[cursor..start + open.len()]);
            cursor = start + open.len();
            continue;
        }
        out.push_str(&input[cursor..start]);
        if let Some(end_rel) = lower[start..].find(&close) {
            cursor = start + end_rel + close.len();
        } else {
            cursor = input.len();
            break;
        }
    }
    out.push_str(&input[cursor..]);
    out
}

fn remove_comments(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut cursor = 0;
    while let Some(rel) = input[cursor..].find("<!--") {
        let start = cursor + rel;
        out.push_str(&input[cursor..start]);
        if let Some(end_rel) = input[start + 4..].find("-->") {
            cursor = start + 4 + end_rel + 3;
        } else {
            cursor = input.len();
            break;
        }
    }
    out.push_str(&input[cursor..]);
    out
}

fn strip_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

fn decode_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.char_indices().peekable();
    while let Some((i, ch)) = chars.next() {
        if ch == '&'
            && let Some(semi_rel) = input[i + 1..].find(';')
            && semi_rel <= 12
        {
            let entity = &input[i + 1..i + 1 + semi_rel];
            let replacement = match entity {
                "amp" => Some("&".to_owned()),
                "lt" => Some("<".to_owned()),
                "gt" => Some(">".to_owned()),
                "quot" => Some("\"".to_owned()),
                "apos" | "#39" | "#x27" => Some("'".to_owned()),
                "nbsp" => Some(" ".to_owned()),
                _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                    u32::from_str_radix(&entity[2..], 16)
                        .ok()
                        .and_then(char::from_u32)
                        .map(|c| c.to_string())
                }
                _ if entity.starts_with('#') => entity[1..]
                    .parse::<u32>()
                    .ok()
                    .and_then(char::from_u32)
                    .map(|c| c.to_string()),
                _ => None,
            };
            if let Some(rep) = replacement {
                out.push_str(&rep);
                let end = i + 1 + semi_rel;
                while chars.peek().is_some_and(|(idx, _)| *idx <= end) {
                    chars.next();
                }
                continue;
            }
        }
        out.push(ch);
    }
    out
}

fn collapse_inline(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ip_filter_blocks_private_loopback_metadata_cgnat_and_ula() {
        for blocked in [
            "127.0.0.1",
            "10.0.0.1",
            "172.16.0.1",
            "192.168.1.5",
            "169.254.169.254",
            "100.64.0.1",
            "0.0.0.0",
            "::1",
            "fe80::1",
            "fc00::1",
            "::ffff:127.0.0.1",
            "::ffff:169.254.169.254",
        ] {
            let ip: IpAddr = blocked.parse().unwrap();
            assert!(!is_global_ip(ip), "should block {blocked}");
        }
        for allowed in [
            "93.184.216.34",
            "1.1.1.1",
            "2606:2800:220:1:248:1893:25c8:1946",
        ] {
            let ip: IpAddr = allowed.parse().unwrap();
            assert!(is_global_ip(ip), "should allow {allowed}");
        }
    }

    #[test]
    fn html_and_ddg_parsers_extract_clean_content() {
        let html = r#"<!doctype html><html><head><title>Negiko &amp; Docs</title><style>body{color:red}</style></head>
            <body><script>alert(1)</script><svg><path d="M0 0"/></svg><h1>Heading</h1><p>Hello &lt;world&gt;!</p></body></html>"#;
        let (title, body) = extract_readable_html(html);
        assert_eq!(title.as_deref(), Some("Negiko & Docs"));
        assert_eq!(body, "Heading\nHello <world>!");

        let ddg = r#"<table>
            <tr><td><a class="result-link" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fdocs">Example &amp; Guide</a></td></tr>
            <tr><td class="result-snippet">Fast <b>Rust</b> docs</td></tr>
        </table>"#;
        let results = parse_ddg_lite_results(ddg, 5);
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].title, "Example & Guide");
        assert_eq!(results[0].url, "https://example.com/docs");
        assert_eq!(results[0].snippet, "Fast Rust docs");
    }

    #[tokio::test]
    async fn open_redirect_to_loopback_or_metadata_is_blocked() {
        use tokio::{
            io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
            net::TcpListener,
        };
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            for target in [
                "http://127.0.0.1:1/secret",
                "http://169.254.169.254/latest/meta-data/",
            ] {
                let (stream, _) = listener.accept().await.unwrap();
                let mut reader = BufReader::new(stream);
                let mut line = String::new();
                while reader.read_line(&mut line).await.unwrap_or(0) > 2 {
                    line.clear();
                }
                let resp = format!(
                    "HTTP/1.1 302 Found\r\nLocation: {target}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                );
                let _ = reader.get_mut().write_all(resp.as_bytes()).await;
            }
        });
        let client = WebClient {
            allow_private: false,
            allow_private_first_hop_only: true,
            search_endpoint: DEFAULT_SEARCH_ENDPOINT.to_owned(),
        };
        for _ in 0..2 {
            let err = client.fetch_url(&format!("http://{addr}/start")).await;
            assert!(
                matches!(err, Err(WebError::Blocked(_))),
                "redirect to private IP must be blocked, got: {err:?}"
            );
        }
        server.await.unwrap();
    }
}
