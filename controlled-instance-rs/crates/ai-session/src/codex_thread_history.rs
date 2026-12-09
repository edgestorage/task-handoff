use crate::CodexThreadSnapshot;
use chrono::{DateTime, SecondsFormat, Utc};
use serde_json::{json, Map, Value};

#[derive(Default)]
pub struct CodexThreadHistory {
    pub active_turn_id: Option<String>,
    pub user_prompt: Option<String>,
    pub turns: Vec<Value>,
    pub summary: Option<String>,
    pub last_message: Option<String>,
    pub last_message_item_id: Option<String>,
    pub error: Option<String>,
    pub sub_agents: Vec<Value>,
}

impl CodexThreadHistory {
    pub fn from_snapshot(snapshot: &CodexThreadSnapshot) -> Self {
        let turns = snapshot.turns.as_array().cloned().unwrap_or_default();
        let mut summary = Self {
            sub_agents: snapshot.sub_agents.clone(),
            ..Self::default()
        };
        for (index, turn) in turns.iter().enumerate() {
            let Some(record) = turn.as_object() else {
                continue;
            };
            let provider_turn_id = record
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty());
            let turn_id = provider_turn_id
                .map(ToString::to_string)
                .unwrap_or_else(|| format!("turn_{index}"));
            let provider_status = record
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("completed");
            let started_at = iso_timestamp(record.get("startedAt"));
            let completed_at = iso_timestamp(record.get("completedAt")).or_else(|| {
                completed_at_from_duration(started_at.as_deref(), record.get("durationMs"))
            });
            let mut history = Map::new();
            history.insert("id".to_string(), json!(turn_id));
            if let Some(provider_turn_id) = provider_turn_id {
                history.insert("providerTurnId".to_string(), json!(provider_turn_id));
            }
            history.insert(
                "status".to_string(),
                json!(match provider_status {
                    "inProgress" => "running",
                    "failed" => "failed",
                    _ => "completed",
                }),
            );
            history.insert("revision".to_string(), json!(0));
            if let Some(started_at) = started_at.as_ref() {
                history.insert("startedAt".to_string(), json!(started_at));
                history.insert(
                    "updatedAt".to_string(),
                    json!(completed_at.as_deref().unwrap_or(started_at)),
                );
            }
            if let Some(completed_at) = completed_at.as_ref() {
                history.insert("completedAt".to_string(), json!(completed_at));
            }
            let turn_error = (provider_status == "failed")
                .then(|| codex_error_message(record.get("error")))
                .flatten();
            if index + 1 == turns.len() {
                summary.error = turn_error;
            }
            if provider_status == "inProgress" {
                summary.active_turn_id = Some(turn_id.clone());
            }
            let items = record
                .get("items")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let mut compactions = Vec::new();
            for item in items {
                let Some(item) = item.as_object() else {
                    continue;
                };
                match item.get("type").and_then(Value::as_str).unwrap_or_default() {
                    "userMessage" => {
                        if let Some(text) = user_message_text(item)
                            .filter(|text| !is_synthetic_user_transcript_text(text))
                        {
                            summary.user_prompt = Some(text.clone());
                            history.insert("userPrompt".to_string(), json!(text));
                        }
                    }
                    "agentMessage" => {
                        if let Some(text) = item
                            .get("text")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|text| !text.is_empty())
                        {
                            let item_id = item
                                .get("id")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|id| !id.is_empty())
                                .map(ToString::to_string);
                            summary.last_message = Some(text.to_string());
                            summary.last_message_item_id = item_id.clone();
                            history.insert("lastMessage".to_string(), json!(text));
                            if let Some(item_id) = item_id {
                                history.insert("lastMessageItemId".to_string(), json!(item_id));
                            }
                            history.insert("summary".to_string(), json!(compact(text, 1000)));
                        }
                    }
                    "contextCompaction"
                        if item
                            .get("id")
                            .and_then(Value::as_str)
                            .is_some_and(|id| !id.trim().is_empty()) =>
                    {
                        compactions.push(json!({
                            "id": format!("context_compaction:{turn_id}"),
                            "status": "completed",
                        }));
                    }
                    _ => {}
                }
            }
            if !compactions.is_empty() {
                history.insert("contextCompactions".to_string(), Value::Array(compactions));
            }
            if history.contains_key("userPrompt")
                || history.contains_key("lastMessage")
                || history.contains_key("summary")
                || history.contains_key("contextCompactions")
            {
                summary.turns.push(Value::Object(history));
            }
        }
        summary.summary = summary
            .last_message
            .as_deref()
            .map(|text| compact(text, 1000));
        summary
    }
}

fn user_message_text(item: &Map<String, Value>) -> Option<String> {
    let text = item
        .get("content")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|value| value.get("type").and_then(Value::as_str) == Some("text"))
        .filter_map(|value| value.get("text").and_then(Value::as_str))
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_string();
    (!text.is_empty()).then_some(text)
}

fn is_synthetic_user_transcript_text(value: &str) -> bool {
    matches!(
        value.trim().to_ascii_lowercase().as_str(),
        "[request interrupted by user]" | "[user interrupted request]"
    )
}

fn codex_error_message(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::String(message) => {
            Some(message.trim().to_string()).filter(|value| !value.is_empty())
        }
        Value::Object(object) => object
            .get("message")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(ToString::to_string),
        _ => None,
    }
}

fn iso_timestamp(value: Option<&Value>) -> Option<String> {
    let value = value?;
    if let Some(text) = value.as_str() {
        if let Ok(parsed) = DateTime::parse_from_rfc3339(text) {
            return Some(
                parsed
                    .with_timezone(&Utc)
                    .to_rfc3339_opts(SecondsFormat::Millis, true),
            );
        }
        return timestamp_from_seconds(text.parse::<f64>().ok()?);
    }
    timestamp_from_seconds(value.as_f64()?)
}

fn timestamp_from_seconds(seconds: f64) -> Option<String> {
    if !seconds.is_finite() || seconds < 0.0 {
        return None;
    }
    DateTime::from_timestamp_millis((seconds * 1000.0).round() as i64)
        .map(|value| value.to_rfc3339_opts(SecondsFormat::Millis, true))
}

fn completed_at_from_duration(
    started_at: Option<&str>,
    duration_ms: Option<&Value>,
) -> Option<String> {
    let started_at = DateTime::parse_from_rfc3339(started_at?).ok()?;
    let duration_ms = duration_ms?.as_f64()?;
    if !duration_ms.is_finite() || duration_ms < 0.0 {
        return None;
    }
    Some(
        (started_at + chrono::Duration::milliseconds(duration_ms.round() as i64))
            .with_timezone(&Utc)
            .to_rfc3339_opts(SecondsFormat::Millis, true),
    )
}

fn compact(value: &str, max: usize) -> String {
    let text = value.split_whitespace().collect::<Vec<_>>().join(" ");
    let length = text.encode_utf16().count();
    if length <= max {
        return text;
    }
    let keep = max.saturating_sub(3);
    let mut units = 0;
    let mut truncated = String::new();
    for character in text.chars() {
        let width = character.len_utf16();
        if units + width > keep {
            break;
        }
        units += width;
        truncated.push(character);
    }
    truncated.push_str("...");
    truncated
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn summary_compacts_by_utf16_code_units() {
        let compacted = compact(&"a".repeat(2_000), 1000);
        assert_eq!(compacted.encode_utf16().count(), 1000);
        assert!(compacted.ends_with("..."));

        let compacted = compact(&"😀".repeat(600), 1000);
        assert!(compacted.encode_utf16().count() <= 1000);
        assert!(compacted.ends_with("..."));
    }
}
