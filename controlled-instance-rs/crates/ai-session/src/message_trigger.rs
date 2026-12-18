use controlled_instance_core::text::{is_js_whitespace, truncate_utf16, utf16_len};
use controlled_instance_protocol::{
    AiSessionMessageTrigger, AiSessionMessageTriggerSourceType,
    AI_SESSION_MESSAGE_TRIGGER_EVENT_SUMMARY_MAX_LENGTH,
    AI_SESSION_MESSAGE_TRIGGER_NAME_MAX_LENGTH,
};
use serde_json::Value;

pub fn normalize_ai_session_message_trigger(
    name: &str,
    source_type: AiSessionMessageTriggerSourceType,
    trigger_id: Option<&str>,
    event_summary: Option<&str>,
) -> Option<AiSessionMessageTrigger> {
    let name = name.trim_matches(is_js_whitespace);
    if name.is_empty() || utf16_len(name) > AI_SESSION_MESSAGE_TRIGGER_NAME_MAX_LENGTH {
        return None;
    }
    let trigger_id = trigger_id
        .map(|value| value.trim_matches(is_js_whitespace))
        .filter(|value| !value.is_empty())
        .map(ToString::to_string);
    let event_summary = event_summary
        .map(|value| value.trim_matches(is_js_whitespace))
        .filter(|value| !value.is_empty())
        .map(|value| truncate_utf16(value, AI_SESSION_MESSAGE_TRIGGER_EVENT_SUMMARY_MAX_LENGTH));
    Some(AiSessionMessageTrigger {
        name: name.to_string(),
        trigger_id,
        source_type,
        event_summary,
    })
}

pub fn read_ai_session_message_trigger(value: Option<&Value>) -> Option<AiSessionMessageTrigger> {
    let record = value?.as_object()?;
    let name = record.get("name")?.as_str()?;
    let source_type = serde_json::from_value(record.get("sourceType")?.clone()).ok()?;
    let trigger_id = match record.get("triggerId") {
        None => None,
        Some(Value::String(value)) => Some(value.as_str()),
        Some(_) => return None,
    };
    let event_summary = match record.get("eventSummary") {
        None => None,
        Some(Value::String(value)) => Some(value.as_str()),
        Some(_) => return None,
    };
    normalize_ai_session_message_trigger(name, source_type, trigger_id, event_summary)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_and_normalizes_trigger_snapshots() {
        let trigger = read_ai_session_message_trigger(Some(&json!({
            "name": "  Nightly review  ",
            "triggerId": "  stg_0000000000001  ",
            "sourceType": "file-change",
            "eventSummary": "  changed docs/readme.md  ",
            "ignored": true,
        })))
        .expect("trigger");
        assert_eq!(trigger.name, "Nightly review");
        assert_eq!(trigger.trigger_id.as_deref(), Some("stg_0000000000001"));
        assert_eq!(
            trigger.source_type,
            AiSessionMessageTriggerSourceType::FileChange
        );
        assert_eq!(
            trigger.event_summary.as_deref(),
            Some("changed docs/readme.md")
        );
    }

    #[test]
    fn drops_invalid_triggers_and_empty_summaries() {
        assert!(read_ai_session_message_trigger(Some(&json!({
            "name": " ",
            "sourceType": "manual",
        })))
        .is_none());
        assert!(read_ai_session_message_trigger(Some(&json!({
            "name": "Review",
            "sourceType": "unknown",
        })))
        .is_none());
        assert!(read_ai_session_message_trigger(Some(&json!({
            "name": "Review",
            "sourceType": "manual",
            "eventSummary": null,
        })))
        .is_none());
        let trigger = read_ai_session_message_trigger(Some(&json!({
            "name": "Review",
            "sourceType": "manual",
            "eventSummary": "   ",
        })))
        .expect("trigger");
        assert!(trigger.event_summary.is_none());
    }

    #[test]
    fn preserves_opaque_trigger_ids() {
        let opaque_id = format!("custom:{}", "x".repeat(300));
        let trigger = normalize_ai_session_message_trigger(
            "Review",
            AiSessionMessageTriggerSourceType::Manual,
            Some(&opaque_id),
            None,
        )
        .expect("trigger");
        assert_eq!(trigger.trigger_id.as_deref(), Some(opaque_id.as_str()));

        let blank = normalize_ai_session_message_trigger(
            "Review",
            AiSessionMessageTriggerSourceType::Manual,
            Some("   "),
            None,
        )
        .expect("trigger");
        assert!(blank.trigger_id.is_none());
    }

    #[test]
    fn truncates_summaries_without_splitting_surrogate_pairs() {
        let summary = format!("a{}", "😀".repeat(600));
        let trigger = normalize_ai_session_message_trigger(
            "Review",
            AiSessionMessageTriggerSourceType::Schedule,
            Some("stg_0000000000001"),
            Some(&summary),
        )
        .expect("trigger");
        assert_eq!(trigger.trigger_id.as_deref(), Some("stg_0000000000001"));
        let value = trigger.event_summary.expect("summary");
        assert_eq!(
            utf16_len(&value),
            AI_SESSION_MESSAGE_TRIGGER_EVENT_SUMMARY_MAX_LENGTH - 1
        );
        assert!(value.chars().all(|character| character != '\u{fffd}'));
    }
}
