use crate::NodeHandle;
use anyhow::{Context, Result, bail, ensure};
use negiko_protocol::WebSearchResult;
use reqwest::{Client, Url, redirect::Policy};
use serde_json::{Value, json};
use std::time::Duration;

fn results(rows: &Value, limit: u8) -> Result<Vec<WebSearchResult>> {
    Ok(rows
        .as_array()
        .context("missing search results")?
        .iter()
        .filter_map(|row| {
            let url = row["url"].as_str()?;
            if !matches!(Url::parse(url).ok()?.scheme(), "http" | "https") {
                return None;
            }
            Some(WebSearchResult {
                url: url.into(),
                title: row["title"].as_str().unwrap_or(url).into(),
                snippet: row["description"]
                    .as_str()
                    .or_else(|| row["content"].as_str())
                    .unwrap_or_default()
                    .into(),
            })
        })
        .take(limit.into())
        .collect())
}

impl NodeHandle {
    pub(crate) async fn web_search(
        &self,
        query: &str,
        max_results: Option<u8>,
        engine: Option<&str>,
        endpoint: Option<&str>,
        secret_name: Option<&str>,
    ) -> Result<Vec<WebSearchResult>> {
        let settings = self.0.intel.section("web_search");
        let engine = engine
            .or_else(|| settings["engine"].as_str())
            .unwrap_or("duckduckgo");
        let query = query.trim();
        ensure!(!query.is_empty(), "empty search query");
        let limit = max_results.unwrap_or(8).clamp(1, 20);
        match engine {
            "duckduckgo" => Ok(self.0.web.web_search(query, max_results).await?),
            "searxng" => {
                let endpoint = endpoint
                    .or_else(|| settings["endpoint"].as_str())
                    .context("missing SearXNG endpoint")?;
                let mut url = Url::parse(endpoint)?;
                if url.path() == "/" {
                    url.set_path("/search");
                }
                url.query_pairs_mut()
                    .append_pair("q", query)
                    .append_pair("format", "json");
                // The shared client checks every redirect and pins validated DNS answers.
                let page = self.0.web.fetch_url(url.as_str()).await?;
                ensure!(!page.truncated, "SearXNG response too large");
                let body: Value = serde_json::from_str(&page.content)?;
                results(&body["results"], limit)
            }
            "brave" | "tavily" => {
                // Credentials only go to a fixed HTTPS origin, never a probe URL or redirect.
                ensure!(
                    endpoint.is_none_or(str::is_empty),
                    "custom endpoints only supported for SearXNG"
                );
                let brave = engine == "brave";
                let name = secret_name
                    .or_else(|| settings["secret_name"].as_str())
                    .or_else(|| settings["api_key"].as_str())
                    .unwrap_or(if brave {
                        "BRAVE_API_KEY"
                    } else {
                        "TAVILY_API_KEY"
                    });
                let key = self.0.intel.vault.lookup(name)?;
                let client = Client::builder()
                    .redirect(Policy::none())
                    .timeout(Duration::from_secs(15))
                    .build()?;
                let request = if brave {
                    client
                        .get("https://api.search.brave.com/res/v1/web/search")
                        .header("X-Subscription-Token", key.as_str())
                        .query(&[("q", query), ("count", &limit.to_string())])
                } else {
                    client
                        .post("https://api.tavily.com/search")
                        .bearer_auth(key.as_str())
                        .json(&json!({"query":query,"max_results":limit}))
                };
                let mut response = request.send().await.context("web search failed")?;
                ensure!(
                    response.status().is_success(),
                    "web search HTTP {}",
                    response.status()
                );
                let mut bytes = vec![];
                while let Some(chunk) = response.chunk().await? {
                    ensure!(
                        bytes.len() + chunk.len() <= 1024 * 1024,
                        "web search response too large"
                    );
                    bytes.extend_from_slice(&chunk);
                }
                let body: Value =
                    serde_json::from_slice(&bytes).context("invalid web search response")?;
                let mut hits = results(
                    if brave {
                        &body["web"]["results"]
                    } else {
                        &body["results"]
                    },
                    limit,
                )?;
                for hit in &mut hits {
                    for text in [&mut hit.title, &mut hit.url, &mut hit.snippet] {
                        *text = text.replace(key.as_str(), "••••••••");
                    }
                }
                Ok(hits)
            }
            _ => bail!("unknown search engine"),
        }
    }
}
