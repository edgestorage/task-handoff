use crate::provider::AiSessionReference;
use crate::references::is_workspace_reference_path;
use controlled_instance_core::text::utf16_len;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;

// Compatibility for v0.0.65 and mobile-v0.0.24: strict readers require the legacy message shape by default.
pub const AI_SESSION_MENTIONS_HEADER: &str = "x-task-handoff-ai-session-mentions";
pub const AI_SESSION_RESOURCE_MENTIONS_HEADER: &str = "x-task-handoff-ai-session-resource-mentions";
pub const AI_SESSION_BROWSER_TARGET_MENTIONS_HEADER: &str =
    "x-task-handoff-ai-session-browser-target-mentions";
pub const AI_SESSION_INSTANCE_MENTIONS_HEADER: &str = "x-task-handoff-ai-session-instance-mentions";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct AiSessionMentionSpan {
    pub start: usize,
    pub end: usize,
    pub reference: AiSessionReference,
}

pub fn read_ai_session_mention_spans(
    text: &str,
    value: &Value,
) -> Option<Vec<AiSessionMentionSpan>> {
    let records = value.as_array()?;
    if records.len() > 100 {
        return None;
    }
    let spans: Vec<AiSessionMentionSpan> = serde_json::from_value(value.clone()).ok()?;
    let mut boundaries = Vec::with_capacity(text.len() + 1);
    for (byte, character) in text.char_indices() {
        boundaries.push(Some(byte));
        if character.len_utf16() == 2 {
            boundaries.push(None);
        }
    }
    boundaries.push(Some(text.len()));
    let mut previous_end = 0;
    for span in &spans {
        if span.start < previous_end || span.end <= span.start {
            return None;
        }
        let start = *boundaries.get(span.start)?.as_ref()?;
        let end = *boundaries.get(span.end)?.as_ref()?;
        let label = &text[start..end];
        if label
            .trim_matches(controlled_instance_core::text::is_js_whitespace)
            .is_empty()
            || label.contains(['\r', '\n'])
            || !valid_reference(&span.reference)
        {
            return None;
        }
        previous_end = span.end;
    }
    Some(spans)
}

pub fn ai_session_mention_targets_match(
    spans: &[AiSessionMentionSpan],
    references: &[AiSessionReference],
) -> bool {
    let target = |reference: &AiSessionReference| (reference.kind.clone(), reference.path.clone());
    spans.is_empty()
        || spans
            .iter()
            .map(|span| target(&span.reference))
            .collect::<HashSet<_>>()
            == references.iter().map(target).collect::<HashSet<_>>()
}

fn valid_reference(reference: &AiSessionReference) -> bool {
    let name = &reference.name;
    let path = &reference.path;
    if name.trim().is_empty() || utf16_len(name) > 240 || utf16_len(path) > 4096 {
        return false;
    }
    match reference.kind.as_str() {
        "skill" => controlled_instance_protocol::is_absolute_skill_path(path),
        "file" | "directory" => is_workspace_reference_path(path),
        kind @ ("app" | "plugin") => path
            .strip_prefix(kind)
            .and_then(|suffix| suffix.strip_prefix("://"))
            .is_some_and(|id| {
                !id.is_empty()
                    && !id.contains('/')
                    && !id
                        .chars()
                        .any(controlled_instance_core::text::is_js_whitespace)
            }),
        "instance" => {
            controlled_instance_protocol::parse_ai_session_instance_mention_path(path).is_some()
        }
        "terminal" | "ai-session" | "browser-tab" => {
            controlled_instance_protocol::parse_ai_session_resource_mention_path(
                &reference.kind,
                path,
            )
            .is_some()
        }
        _ => false,
    }
}

pub(crate) fn retain_mention_spans(text: &str, input: Option<&Value>) -> Option<Value> {
    let value = input?;
    let spans = read_ai_session_mention_spans(text, value)?;
    (!spans.is_empty()).then(|| value.clone())
}
