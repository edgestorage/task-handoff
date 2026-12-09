use serde::{Deserialize, Serialize};

pub const AI_SESSION_HISTORY_SEARCH_QUERY_MAX: usize = 120;
pub const AI_SESSION_HISTORY_SEARCH_INSTANCE_LIMIT: usize = 20;

#[derive(Deserialize)]
pub struct AiSessionHistorySearchInput {
    pub query: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionHistorySearchHit {
    pub session_id: String,
    pub turn_id: String,
    pub archived: bool,
    pub updated_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub snippet: String,
}

#[derive(Default, Serialize)]
pub struct InstanceAiSessionHistorySearchResult {
    pub hits: Vec<AiSessionHistorySearchHit>,
    pub limited: bool,
}
