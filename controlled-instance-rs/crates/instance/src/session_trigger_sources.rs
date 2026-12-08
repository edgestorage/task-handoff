use controlled_instance_protocol::{
    TriggerAiSessionEvent, TriggerSource, TriggerSourceRef, TriggerSourceV2,
};

#[derive(Debug, Clone)]
pub(crate) struct TriggerSourceAuthorizationError {
    pub code: &'static str,
    pub message: String,
    pub status_code: u16,
}

impl TriggerSourceAuthorizationError {
    fn new(code: &'static str, message: impl Into<String>, status_code: u16) -> Self {
        Self {
            code,
            message: message.into(),
            status_code,
        }
    }
}

pub(crate) fn session_can_read_source(
    target_id: &str,
    target_story_id: Option<&str>,
    source_id: &str,
    source_story_id: Option<&str>,
) -> bool {
    target_id == source_id
        || matches!((target_story_id, source_story_id), (Some(target), Some(source)) if target == source)
}

pub(crate) fn resolve_session_trigger_source_ref(
    instance_id: &str,
    target_id: &str,
    target_story_id: Option<&str>,
    source: &TriggerSourceV2,
    requested: Option<TriggerSourceRef>,
    allow_cross_instance: bool,
    resolve_session: impl Fn(&str) -> Option<(Option<String>, Option<String>)>,
    supports_live_messages: impl Fn(&str) -> bool,
) -> Result<Option<TriggerSourceRef>, TriggerSourceAuthorizationError> {
    if !matches!(
        source,
        TriggerSourceV2::Trigger(controlled_instance_protocol::TriggerSource::AiSession { .. })
    ) {
        if requested.is_some() {
            return Err(TriggerSourceAuthorizationError::new(
                "TRIGGER_SOURCE_UNSUPPORTED",
                "sourceRef is only supported for ai-session trigger sources.",
                400,
            ));
        }
        return Ok(None);
    }
    let source_ref = requested.unwrap_or_else(|| TriggerSourceRef {
        instance_id: instance_id.to_string(),
        session_id: target_id.to_string(),
    });
    if source_ref.instance_id != instance_id {
        if !allow_cross_instance {
            return Err(TriggerSourceAuthorizationError::new(
                "TRIGGER_SOURCE_SCOPE_UNSUPPORTED",
                "Cross-instance source sessions require an authorized Control Plane request.",
                409,
            ));
        }
        if resolve_session(target_id).is_none() {
            return Err(TriggerSourceAuthorizationError::new(
                "TRIGGER_TARGET_SESSION_NOT_FOUND",
                format!("Receiving AI Session {target_id} was not found."),
                404,
            ));
        }
        return Ok(Some(source_ref));
    }
    let target = resolve_session(target_id).ok_or_else(|| {
        TriggerSourceAuthorizationError::new(
            "TRIGGER_TARGET_SESSION_NOT_FOUND",
            format!("Receiving AI Session {target_id} was not found."),
            404,
        )
    })?;
    let target_story_id = target.1.as_deref().or(target_story_id);
    if source_ref.session_id != target_id {
        let source_session = resolve_session(&source_ref.session_id).ok_or_else(|| {
            TriggerSourceAuthorizationError::new(
                "TRIGGER_SOURCE_SESSION_NOT_FOUND",
                format!("Source AI Session {} was not found.", source_ref.session_id),
                404,
            )
        })?;
        if !session_can_read_source(
            target_id,
            target_story_id,
            &source_ref.session_id,
            source_session.1.as_deref(),
        ) {
            return Err(TriggerSourceAuthorizationError::new(
                "TRIGGER_SOURCE_SESSION_FORBIDDEN",
                "The receiving AI Session is not authorized to read the selected source AI Session.",
                403,
            ));
        }
    }
    let observes_messages = matches!(
        source,
        TriggerSourceV2::Trigger(TriggerSource::AiSession {
            events: Some(events),
            ..
        }) if events.contains(&TriggerAiSessionEvent::Message)
    );
    if observes_messages && !supports_live_messages(&source_ref.session_id) {
        return Err(TriggerSourceAuthorizationError::new(
            "TRIGGER_SOURCE_MESSAGE_EVENTS_UNSUPPORTED",
            "The source AI Session agent does not provide authorized live message events.",
            409,
        ));
    }
    Ok(Some(source_ref))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message_source() -> TriggerSourceV2 {
        TriggerSourceV2::Trigger(TriggerSource::AiSession {
            agent: None,
            statuses: None,
            phases: None,
            events: Some(vec![TriggerAiSessionEvent::Message]),
        })
    }

    #[test]
    fn same_instance_message_sources_require_live_provider_support() {
        let error = resolve_session_trigger_source_ref(
            "instance-a",
            "session-a",
            Some("story-a"),
            &message_source(),
            None,
            false,
            |session_id| {
                (session_id == "session-a")
                    .then(|| (Some("session-a".to_string()), Some("story-a".to_string())))
            },
            |_| false,
        )
        .expect_err("unsupported message events must fail");
        assert_eq!(error.code, "TRIGGER_SOURCE_MESSAGE_EVENTS_UNSUPPORTED");
    }

    #[test]
    fn status_sources_do_not_require_live_message_support() {
        let source = TriggerSourceV2::Trigger(TriggerSource::AiSession {
            agent: None,
            statuses: None,
            phases: None,
            events: Some(vec![TriggerAiSessionEvent::Status]),
        });
        let source_ref = resolve_session_trigger_source_ref(
            "instance-a",
            "session-a",
            Some("story-a"),
            &source,
            None,
            false,
            |session_id| {
                (session_id == "session-a")
                    .then(|| (Some("session-a".to_string()), Some("story-a".to_string())))
            },
            |_| false,
        )
        .expect("status source");
        assert_eq!(
            source_ref,
            Some(TriggerSourceRef {
                instance_id: "instance-a".to_string(),
                session_id: "session-a".to_string(),
            })
        );
    }
}
