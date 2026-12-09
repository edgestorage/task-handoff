use std::{
    collections::HashSet,
    time::{Duration, Instant},
};

use axum::{
    body::to_bytes,
    extract::{Request, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use controlled_instance_protocol::{
    is_ai_session_side_chat_lineage, AiSessionHistoryItem, AiSessionHistorySearchHit,
    AiSessionHistorySearchInput, ApiEnvelope, InstanceAiSessionHistorySearchResult,
    AI_SESSION_HISTORY_SEARCH_INSTANCE_LIMIT, AI_SESSION_HISTORY_SEARCH_QUERY_MAX,
};
use regex::{Regex, RegexBuilder};
use serde_json::Value;

use crate::{server::api_error, state::AppState};

const SESSION_LIMIT: usize = 80;
const FILE_LIMIT: usize = 2 * 1024 * 1024;
const MESSAGE_LIMIT: usize = 64 * 1024;

pub(crate) async fn search_route(State(state): State<AppState>, request: Request) -> Response {
    let body = match to_bytes(request.into_body(), 4096).await {
        Ok(body) => body,
        Err(_) => {
            return api_error(
                StatusCode::PAYLOAD_TOO_LARGE,
                "AI_SESSION_HISTORY_SEARCH_INVALID",
                "Invalid history search query.",
            )
        }
    };
    let input = serde_json::from_slice::<AiSessionHistorySearchInput>(&body).ok();
    let Some(query) = input
        .as_ref()
        .map(|input| input.query.trim_matches(search_whitespace))
        .filter(|query| {
            !query.is_empty() && query.encode_utf16().count() <= AI_SESSION_HISTORY_SEARCH_QUERY_MAX
        })
    else {
        return api_error(
            StatusCode::BAD_REQUEST,
            "AI_SESSION_HISTORY_SEARCH_INVALID",
            "Invalid history search query.",
        );
    };
    let Ok(literal) = RegexBuilder::new(&regex::escape(query))
        .case_insensitive(true)
        .build()
    else {
        return api_error(
            StatusCode::BAD_REQUEST,
            "AI_SESSION_HISTORY_SEARCH_INVALID",
            "Invalid history search query.",
        );
    };
    let Ok(permit) = state.ai_session_history_search.clone().try_acquire_owned() else {
        return api_error(
            StatusCode::TOO_MANY_REQUESTS,
            "AI_SESSION_HISTORY_SEARCH_BUSY",
            "History search is busy.",
        );
    };
    match tokio::task::spawn_blocking(move || {
        let _permit = permit;
        search(&state, &literal)
    })
    .await
    {
        Ok(data) => (
            [(header::CACHE_CONTROL, "private, no-store")],
            Json(ApiEnvelope { data }),
        )
            .into_response(),
        Err(_) => api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "AI_SESSION_HISTORY_SEARCH_FAILED",
            "History search failed.",
        ),
    }
}

struct Candidate<'a> {
    id: &'a str,
    title: Option<&'a str>,
    updated_at: &'a str,
    source: Source<'a>,
}

enum Source<'a> {
    Active(&'a [Value]),
    Archived(&'a AiSessionHistoryItem),
}

fn search(state: &AppState, literal: &Regex) -> InstanceAiSessionHistorySearchResult {
    let deadline = Instant::now() + Duration::from_millis(750);
    let mut result = InstanceAiSessionHistorySearchResult::default();
    let active = state.ai_sessions.list();
    let visible = state
        .ai_sessions_snapshot()
        .sessions
        .into_iter()
        .filter(|session| !is_ai_session_side_chat_lineage(session.lineage.as_ref()))
        .map(|session| session.id)
        .collect::<HashSet<_>>();
    let active_ids = active
        .iter()
        .map(|session| session.id.as_str())
        .collect::<HashSet<_>>();
    let active_identities = active
        .iter()
        .filter_map(|session| {
            session
                .provider_session_id
                .as_deref()
                .map(|provider_id| (session.agent.as_str(), provider_id))
        })
        .collect::<HashSet<_>>();
    let archive = state
        .ai_session_history
        .search_index(FILE_LIMIT)
        .unwrap_or_else(|_| {
            result.limited = true;
            Vec::new()
        });
    let mut candidates = active
        .iter()
        .filter(|session| visible.contains(&session.id))
        .map(|session| Candidate {
            id: &session.id,
            title: session.title.as_deref(),
            updated_at: &session.updated_at,
            source: Source::Active(session.turns.as_deref().unwrap_or_default()),
        })
        .chain(
            archive
                .iter()
                .filter(|item| {
                    !active_ids.contains(item.id.as_str())
                        && !active_identities
                            .contains(&(item.agent.as_str(), item.provider_session_id.as_str()))
                        && !is_ai_session_side_chat_lineage(item.lineage.as_ref())
                        && !state.is_agent_run_member_session(&item.id)
                })
                .map(|item| Candidate {
                    id: &item.id,
                    title: item.title.as_deref(),
                    updated_at: &item.last_active_at,
                    source: Source::Archived(item),
                }),
        )
        .collect::<Vec<_>>();
    candidates.sort_by(|left, right| {
        let timestamp = |value| chrono::DateTime::parse_from_rfc3339(value).ok();
        timestamp(right.updated_at)
            .cmp(&timestamp(left.updated_at))
            .then_with(|| left.id.cmp(right.id))
    });
    result.limited |= candidates.len() > SESSION_LIMIT;
    for candidate in candidates.into_iter().take(SESSION_LIMIT) {
        if Instant::now() >= deadline {
            result.limited = true;
            break;
        }
        let stored;
        let (turns, archived) = match candidate.source {
            Source::Active(turns) => (turns, false),
            Source::Archived(item) => {
                stored = match state.ai_session_history.search_turns(item, FILE_LIMIT) {
                    Ok(turns) => turns,
                    Err(_) => {
                        result.limited = true;
                        continue;
                    }
                };
                (stored.as_slice(), true)
            }
        };
        result.limited |= turns.len() > 50;
        for turn in turns.iter().rev().take(50) {
            if Instant::now() >= deadline {
                result.limited = true;
                return result;
            }
            let Some(turn_id) = turn.get("id").and_then(Value::as_str) else {
                continue;
            };
            let Some(updated_at) = turn_updated_at(turn, candidate.updated_at) else {
                continue;
            };
            let messages = turn
                .get("userMessages")
                .and_then(Value::as_array)
                .filter(|messages| !messages.is_empty());
            let texts = turn
                .get("lastMessage")
                .into_iter()
                .chain(turn.get("userPrompt").filter(|_| messages.is_none()))
                .chain(
                    messages
                        .into_iter()
                        .flatten()
                        .filter_map(|message| message.get("text")),
                );
            for text in texts.filter_map(Value::as_str) {
                if Instant::now() >= deadline {
                    result.limited = true;
                    return result;
                }
                let source = utf16_prefix(text, MESSAGE_LIMIT);
                result.limited |= source.len() != text.len();
                let Some(snippet) = matching_snippet(literal, source, source.len() != text.len())
                else {
                    continue;
                };
                if result.hits.len() == AI_SESSION_HISTORY_SEARCH_INSTANCE_LIMIT {
                    result.limited = true;
                    return result;
                }
                result.hits.push(AiSessionHistorySearchHit {
                    session_id: candidate.id.to_owned(),
                    turn_id: turn_id.to_owned(),
                    archived,
                    updated_at: updated_at.to_owned(),
                    title: candidate
                        .title
                        .filter(|title| !title.is_empty())
                        .map(|title| utf16_prefix(title, 240).to_owned()),
                    snippet,
                });
                break;
            }
        }
    }
    result
}

fn turn_updated_at<'a>(turn: &'a Value, fallback: &'a str) -> Option<&'a str> {
    turn.get("updatedAt")
        .or_else(|| turn.get("startedAt"))
        .and_then(Value::as_str)
        .or(Some(fallback))
        .filter(|value| !value.is_empty())
}

fn utf16_prefix(text: &str, limit: usize) -> &str {
    if text.len() <= limit {
        return text;
    }
    let mut length = 0;
    for (index, character) in text.char_indices() {
        length += character.len_utf16();
        if length > limit {
            return &text[..index];
        }
    }
    text
}

fn search_whitespace(character: char) -> bool {
    character.is_whitespace() || character == '\u{feff}'
}

fn matching_snippet(literal: &Regex, source: &str, limited: bool) -> Option<String> {
    let matched = literal.find(source)?;
    let start = source[..matched.start()]
        .char_indices()
        .rev()
        .nth(17)
        .map_or(0, |(index, _)| index);
    let end = source[matched.end()..]
        .char_indices()
        .nth(18)
        .map_or(source.len(), |(index, _)| matched.end() + index);
    let mut snippet = if start > 0 {
        "…".to_owned()
    } else {
        String::new()
    };
    let mut space = false;
    for character in source[start..end].chars() {
        if search_whitespace(character) {
            if !space {
                snippet.push(' ');
            }
            space = true;
        } else {
            snippet.push(character);
            space = false;
        }
    }
    if limited || end < source.len() {
        snippet.push('…');
    }
    Some(snippet)
}

#[cfg(test)]
mod tests {
    use super::{matching_snippet, turn_updated_at, utf16_prefix};
    use regex::RegexBuilder;
    use serde_json::json;

    #[test]
    fn snippets_keep_unicode_and_surrounding_context() {
        let literal = RegexBuilder::new("needle")
            .case_insensitive(true)
            .build()
            .unwrap();
        let snippet = matching_snippet(
            &literal,
            &format!("{}😀 NEEDLE tail{}", "a".repeat(30), "b".repeat(30)),
            false,
        )
        .unwrap();
        assert!(snippet.contains("😀 NEEDLE"));
        assert!(!snippet.contains('\u{fffd}'));
        assert_eq!(utf16_prefix("a😀b", 2), "a");
        assert_eq!(utf16_prefix("a😀b", 3), "a😀");
    }

    #[test]
    fn turn_timestamp_falls_back_to_started_at_then_session() {
        assert_eq!(
            turn_updated_at(
                &json!({ "updatedAt": "2026-12-09T00:00:00.000Z" }),
                "fallback"
            ),
            Some("2026-12-09T00:00:00.000Z")
        );
        assert_eq!(
            turn_updated_at(
                &json!({ "startedAt": "2026-12-08T00:00:00.000Z" }),
                "fallback"
            ),
            Some("2026-12-08T00:00:00.000Z")
        );
        assert_eq!(turn_updated_at(&json!({}), "fallback"), Some("fallback"));
        assert_eq!(turn_updated_at(&json!({}), ""), None);
    }
}
