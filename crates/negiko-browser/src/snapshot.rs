use crate::{
    cdp::Cdp,
    gate::{self, Page},
};
use anyhow::{Context, Result, ensure};
use negiko_toksave::estimate_json_tokens;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

#[derive(Default, Clone)]
pub(crate) struct Refs {
    ids: HashMap<u64, String>,
    next: u64,
    doc: String,
}
#[derive(Clone)]
pub(crate) struct Node {
    pub backend: u64,
    pub id: String,
    pub line: String,
    pub label: String,
    pub focused: bool,
    pub unsafe_link: bool,
}
pub(crate) struct Snapshot {
    pub page: Page,
    pub nodes: Vec<Node>,
    pub raw: u64,
    pub summary: String,
}
fn compact(s: &str, max: usize) -> String {
    let mut chars = s.chars().filter(|c| !c.is_control() || c.is_whitespace());
    let text = chars.by_ref().take(max).collect::<String>();
    let mut out = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if chars.next().is_some() {
        out.push('…')
    }
    out
}
fn kind(role: &str) -> Option<&'static str> {
    Some(match role {
        "textbox" | "searchbox" | "spinbutton" => "input",
        "button" | "togglebutton" => "btn",
        "link" => "link",
        "combobox" | "ComboBox" | "Select" => "select",
        "checkbox" => "checkbox",
        "radio" => "radio",
        "switch" => "switch",
        "tab" => "tab",
        "menuitem" | "menuitemcheckbox" | "menuitemradio" => "menuitem",
        "slider" => "slider",
        "option" => "option",
        "listbox" => "listbox",
        "heading" => "heading",
        "dialog" | "alertdialog" => "dialog",
        "navigation" => "nav",
        "main" => "main",
        "banner" => "banner",
        "region" => "region",
        "form" => "form",
        "alert" => "alert",
        "status" => "status",
        "Canvas" | "canvas" => "canvas",
        _ => return None,
    })
}
fn string<'a>(strings: &'a Value, index: &Value) -> &'a str {
    index
        .as_u64()
        .and_then(|i| strings.get(i as usize))
        .and_then(Value::as_str)
        .unwrap_or_default()
}
#[derive(Default)]
struct Geometry {
    canvas: bool,
    password: bool,
    alt: String,
    unsafe_link: bool,
}
fn layout(dom: &Value) -> Result<HashMap<u64, Geometry>> {
    let doc = &dom["documents"][0];
    let nodes = &doc["nodes"];
    let layout = &doc["layout"];
    let strings = &dom["strings"];
    let ids = nodes["backendNodeId"]
        .as_array()
        .context("missing DOM nodes")?;
    let mut hidden = Vec::with_capacity(ids.len());
    let mut attributes = Vec::with_capacity(ids.len());
    for (i, _) in ids.iter().enumerate() {
        let mut hide = nodes["parentIndex"][i]
            .as_u64()
            .and_then(|p| hidden.get(p as usize))
            .copied()
            .unwrap_or(false);
        let mut a = Geometry {
            canvas: string(strings, &nodes["nodeName"][i]) == "CANVAS",
            password: false,
            alt: String::new(),
            unsafe_link: false,
        };
        if let Some(attrs) = nodes["attributes"][i].as_array() {
            for pair in attrs.as_chunks::<2>().0 {
                let val = string(strings, &pair[1]);
                match string(strings, &pair[0]) {
                    "aria-hidden" if val.eq_ignore_ascii_case("true") => hide = true,
                    "type" if val.eq_ignore_ascii_case("password") => a.password = true,
                    "aria-label" | "alt" | "placeholder" | "title" if a.alt.is_empty() => {
                        a.alt = compact(val, 96)
                    }
                    "href" | "formaction" | "action" => {
                        if let Ok(url) = reqwest::Url::parse(val) {
                            a.unsafe_link = !matches!(url.scheme(), "http" | "https");
                        }
                    }
                    _ => (),
                }
            }
        }
        hidden.push(hide);
        attributes.push(a);
    }
    let mut result = HashMap::new();
    for (row, index) in layout["nodeIndex"]
        .as_array()
        .context("missing layout")?
        .iter()
        .enumerate()
    {
        let i = index.as_u64().context("invalid layout index")? as usize;
        let b = &layout["bounds"][row];
        let style = &layout["styles"][row];
        if hidden.get(i) != Some(&false)
            || b[2].as_f64().unwrap_or_default() <= 0.
            || b[3].as_f64().unwrap_or_default() <= 0.
            || matches!(string(strings, &style[0]), "hidden" | "collapse")
            || string(strings, &style[1]) == "none"
        {
            continue;
        }
        if let Some(id) = ids[i].as_u64() {
            result.insert(id, std::mem::take(&mut attributes[i]));
        }
    }
    Ok(result)
}
impl Refs {
    pub async fn read(&mut self, cdp: &Cdp) -> Result<Snapshot> {
        let page = cdp.inspect().await?;
        let (ax, dom) = tokio::try_join!(
            cdp.call("Accessibility.getFullAXTree", json!({})),
            cdp.call(
                "DOMSnapshot.captureSnapshot",
                json!({"computedStyles":["visibility","display"]})
            )
        )?;
        if cdp.challenge().is_some() {
            return Err(gate::blocked(&page.url).into());
        }
        self.fuse(page, &ax, &dom)
    }
    pub fn fuse(&mut self, page: Page, ax: &Value, dom: &Value) -> Result<Snapshot> {
        if self.doc != page.document {
            self.ids.clear();
            self.doc.clone_from(&page.document)
        }
        let visible = layout(dom)?;
        let mut nodes = Vec::new();
        let mut prose = Vec::new();
        let mut seen = HashSet::new();
        for n in ax["nodes"].as_array().context("missing AX tree")? {
            let Some(backend) = n["backendDOMNodeId"].as_u64() else {
                continue;
            };
            let Some(geom) = visible.get(&backend) else {
                continue;
            };
            if n["ignored"] == true && !geom.canvas {
                continue;
            }
            let role = n["role"]["value"].as_str().unwrap_or_default();
            let name = n["name"]["value"].as_str().unwrap_or_default();
            if gate::challenge(name) {
                return Err(gate::blocked(&page.url).into());
            }
            if role == "StaticText" && prose.len() < 128 && !name.trim().is_empty() {
                prose.push(name);
            }
            let Some(k) = kind(if geom.canvas { "canvas" } else { role }) else {
                continue;
            };
            if !seen.insert(backend) {
                continue;
            }
            ensure!(
                nodes.len() < 1024 && self.ids.len() < 32768,
                "browser ref budget exceeded"
            );
            let id = self
                .ids
                .entry(backend)
                .or_insert_with(|| {
                    self.next += 1;
                    format!("@b{}", self.next)
                })
                .clone();
            let label = if name.is_empty() {
                geom.alt.clone()
            } else {
                name.to_string()
            };
            let mut line = format!("{id} [{k} {:?}", compact(&label, 96));
            if !geom.password
                && let Some(val) = n["value"]["value"].as_str()
            {
                line.push_str(&format!(" val={:?}", compact(val, 96)));
            }
            let mut focused = false;
            if let Some(props) = n["properties"].as_array() {
                for p in props {
                    let key = p["name"].as_str().unwrap_or_default();
                    let v = &p["value"]["value"];
                    if matches!(
                        key,
                        "focused"
                            | "disabled"
                            | "checked"
                            | "expanded"
                            | "selected"
                            | "pressed"
                            | "required"
                    ) && (v == true || v == "true" || v == "mixed")
                    {
                        line.push(' ');
                        line.push_str(key);
                        focused |= key == "focused";
                    }
                }
            }
            line.push(']');
            nodes.push(Node {
                backend,
                id,
                line,
                label,
                focused,
                unsafe_link: geom.unsafe_link,
            });
        }
        let labels: HashSet<_> = nodes.iter().map(|n| n.label.as_str()).collect();
        let summary = prose
            .into_iter()
            .filter(|name| !labels.contains(name))
            .map(|s| compact(s, 120))
            .collect::<Vec<_>>()
            .join(" ");
        Ok(Snapshot {
            page,
            nodes,
            summary: compact(&summary, 220),
            raw: estimate_json_tokens(ax),
        })
    }
}
impl Snapshot {
    pub fn target(&self, id: &str) -> Result<&Node> {
        self.nodes
            .iter()
            .find(|n| n.id == id)
            .context("stale or invisible browser ref")
    }
    pub fn header(&self) -> String {
        format!(
            "[Page] {} ({}) [scroll: {}/{}]",
            compact(&self.page.title, 96),
            compact(&self.page.url, 300),
            self.page.y,
            self.page.max_y
        )
    }
}
