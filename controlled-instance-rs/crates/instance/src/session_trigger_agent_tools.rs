use crate::node_agent_client::NodeAgentClientError;
use crate::session_trigger_sources::resolve_session_trigger_source_ref;
use crate::{
    server::trigger_routes::{publish_session_change, with_script_runtime},
    state::AppState,
    story_tools::StoryToolError,
};
use controlled_instance_ai_session::AiSession;
use controlled_instance_protocol::{
    SessionTriggerApplyTemplateInput, SessionTriggerCreateInput, SessionTriggerLifecycle,
    SessionTriggerSnapshot, SessionTriggerState, SessionTriggerUpdateInput, TriggerAction,
    TriggerPolicyInput, TriggerSessionChange, TriggerSource, TriggerSourceRef, TriggerSourceV2,
    TriggerTarget,
};
use controlled_instance_workspace::triggers::{normalize_script_source, SessionTriggerStoreError};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetSessionTriggerToolInput {
    #[serde(default)]
    session_trigger_id: Option<String>,
    #[serde(default)]
    template_id: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    source: Option<TriggerSourceV2>,
    #[serde(default)]
    action: Option<TriggerAction>,
    #[serde(default)]
    policy: Option<TriggerPolicyInput>,
    #[serde(default)]
    source_ref: Option<TriggerSourceRef>,
    #[serde(default)]
    max_runs: Option<u32>,
    #[serde(default)]
    expires_at: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoveSessionTriggerToolInput {
    session_trigger_id: String,
}

const PATCHABLE_FIELDS: [&str; 8] = [
    "name",
    "description",
    "source",
    "action",
    "policy",
    "sourceRef",
    "maxRuns",
    "expiresAt",
];

pub(crate) fn list_session_triggers(
    state: &AppState,
    session: &AiSession,
) -> Result<Value, StoryToolError> {
    let snapshot = listable_snapshot(state, &session.id)?;
    Ok(serde_json::to_value(snapshot).expect("SessionTrigger snapshot serializes"))
}

pub(crate) async fn set_session_trigger(
    state: &AppState,
    session: &AiSession,
    arguments: Value,
    client_request_id: &str,
) -> Result<Value, StoryToolError> {
    reject_model_owned_input_fields(&arguments, "set_session_trigger")?;
    let patchable_field_present = contains_patchable_field(&arguments);
    let input: SetSessionTriggerToolInput = serde_json::from_value(arguments).map_err(|error| {
        StoryToolError::new(
            "TRIGGER_TOOL_ARGUMENTS_INVALID",
            format!("The set_session_trigger arguments are invalid: {error}"),
            400,
        )
    })?;
    validate_set_input(&input)?;
    let session_trigger_id = input
        .session_trigger_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToString::to_string);
    let template_id = input
        .template_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToString::to_string);
    if session_trigger_id.is_some() && template_id.is_some() {
        return Err(StoryToolError::new(
            "TRIGGER_TOOL_INPUT_CONFLICT",
            "set_session_trigger accepts either templateId or sessionTriggerId, not both.",
            400,
        ));
    }
    if let Some(session_trigger_id) = session_trigger_id {
        if !patchable_field_present {
            return Err(StoryToolError::new(
                "TRIGGER_TOOL_PATCH_REQUIRED",
                "set_session_trigger requires at least one editable field when sessionTriggerId is provided.",
                400,
            ));
        }
        return patch_session_trigger(state, session, &session_trigger_id, input).await;
    }
    let inline_definition_present = input.name.is_some()
        || input.description.is_some()
        || input.source.is_some()
        || input.action.is_some()
        || input.policy.is_some();
    if template_id.is_some() && inline_definition_present {
        return Err(StoryToolError::new(
            "TRIGGER_TOOL_INPUT_CONFLICT",
            "set_session_trigger accepts either templateId or an inline trigger definition, not both.",
            400,
        ));
    }
    if template_id.is_none()
        && (input.name.is_none() || input.source.is_none() || input.action.is_none())
    {
        return Err(StoryToolError::new(
            "TRIGGER_TOOL_DEFINITION_REQUIRED",
            "set_session_trigger requires templateId or name, source, and action.",
            400,
        ));
    }

    let template = match template_id.as_deref() {
        Some(template_id) => Some(
            state
                .session_trigger_store
                .get_template(template_id)
                .map_err(store_error)?
                .ok_or_else(|| {
                    StoryToolError::new(
                        "TRIGGER_TEMPLATE_NOT_FOUND",
                        format!("Trigger template {template_id} was not found."),
                        404,
                    )
                })?,
        ),
        None => None,
    };
    let mut source = template
        .as_ref()
        .map(|template| template.source.clone())
        .or(input.source.clone())
        .expect("inline source was validated");
    if template.is_none() {
        if let TriggerSourceV2::Script(script) = &mut source {
            script.run_with_instance.get_or_insert(true);
        }
    }
    let source = normalize_script_source(&source, &state.config.workspace_path)
        .map_err(|error| StoryToolError::new(error.code, error.message, error.status_code))?;
    let source_ref = resolve_source_ref(state, session, &source, input.source_ref.clone()).await?;

    let result = match template_id.as_deref() {
        Some(template_id) => state.session_trigger_store.apply_template(
            template_id,
            SessionTriggerApplyTemplateInput {
                target: target(session),
                source_ref,
                max_runs: input.max_runs,
                expires_at: input.expires_at,
                client_request_id: Some(client_request_id.to_string()),
            },
        ),
        None => state.session_trigger_store.create_session_trigger(
            SessionTriggerCreateInput {
                name: input.name.expect("inline name was validated"),
                description: input.description,
                source,
                action: input.action.expect("inline action was validated"),
                policy: input.policy,
                target: target(session),
                source_ref,
                max_runs: input.max_runs,
                expires_at: input.expires_at,
                client_request_id: Some(client_request_id.to_string()),
            },
            None,
            Some(SessionTriggerLifecycle::Temporary),
            true,
        ),
    };

    match result {
        Ok(result) => {
            if result.created {
                publish_session_change(state, &result.trigger, TriggerSessionChange::Created);
            }
            Ok(json!({
                "created": result.created,
                "updated": false,
                "settled": false,
                "sessionTriggerId": result.trigger.session_trigger_id,
                "revision": state.session_trigger_store.revision().map_err(store_error)?,
            }))
        }
        Err(SessionTriggerStoreError::Settled(_)) => Ok(json!({
            "created": false,
            "updated": false,
            "settled": true,
            "revision": state.session_trigger_store.revision().map_err(store_error)?,
        })),
        Err(error) => Err(store_error(error)),
    }
}

async fn patch_session_trigger(
    state: &AppState,
    session: &AiSession,
    session_trigger_id: &str,
    input: SetSessionTriggerToolInput,
) -> Result<Value, StoryToolError> {
    let patch = SessionTriggerUpdateInput {
        name: input.name,
        description: input.description.map(Some),
        source: input.source,
        action: input.action,
        policy: input.policy,
        max_runs: input.max_runs,
        expires_at: input.expires_at,
        ..SessionTriggerUpdateInput::default()
    };
    let mut retries = 2;
    let outcome = loop {
        let current = state
            .session_trigger_store
            .get_session_trigger(session_trigger_id)
            .map_err(store_error)?
            .filter(|trigger| trigger.target.ai_session_id == session.id)
            .ok_or_else(session_trigger_not_found)?;
        let source = patch.source.as_ref().unwrap_or(&current.source);
        let requested = input.source_ref.clone().or_else(|| match source {
            TriggerSourceV2::Trigger(TriggerSource::AiSession { .. }) => current.source_ref.clone(),
            _ => None,
        });
        let source_ref = resolve_source_ref(state, session, source, requested).await?;
        match state
            .session_trigger_store
            .update_session_trigger_with_source_ref(&current, patch.clone(), source_ref)
        {
            Err(SessionTriggerStoreError::SourceChanged) if retries > 0 => retries -= 1,
            result => {
                break result
                    .map_err(store_error)?
                    .ok_or_else(session_trigger_not_found)?
            }
        }
    };
    if outcome.updated {
        publish_session_change(state, &outcome.trigger, TriggerSessionChange::Updated);
    }
    Ok(json!({
        "created": false,
        "updated": outcome.updated,
        "settled": false,
        "sessionTriggerId": outcome.trigger.session_trigger_id,
        "revision": state.session_trigger_store.revision().map_err(store_error)?,
    }))
}

pub(crate) fn remove_session_trigger(
    state: &AppState,
    session: &AiSession,
    arguments: Value,
) -> Result<Value, StoryToolError> {
    reject_model_owned_input_fields(&arguments, "remove_session_trigger")?;
    let input: RemoveSessionTriggerToolInput =
        serde_json::from_value(arguments).map_err(|error| {
            StoryToolError::new(
                "TRIGGER_TOOL_ARGUMENTS_INVALID",
                format!("The remove_session_trigger arguments are invalid: {error}"),
                400,
            )
        })?;
    let session_trigger_id = input.session_trigger_id.trim();
    if session_trigger_id.is_empty() || session_trigger_id.chars().count() > 160 {
        return Err(StoryToolError::new(
            "TRIGGER_TOOL_ARGUMENTS_INVALID",
            "sessionTriggerId must contain between 1 and 160 characters.",
            400,
        ));
    }
    let current = state
        .session_trigger_store
        .get_session_trigger(session_trigger_id)
        .map_err(store_error)?
        .filter(|trigger| trigger.target.ai_session_id == session.id);
    let removed = match current {
        Some(current) => {
            let removed = state
                .session_trigger_store
                .remove_session_trigger(session_trigger_id)
                .map_err(store_error)?
                .is_some();
            if removed {
                publish_session_change(state, &current, TriggerSessionChange::Removed);
            }
            removed
        }
        None => false,
    };
    Ok(json!({
        "removed": removed,
        "absent": !removed,
        "sessionTriggerId": session_trigger_id,
        "revision": state.session_trigger_store.revision().map_err(store_error)?,
    }))
}

fn validate_set_input(input: &SetSessionTriggerToolInput) -> Result<(), StoryToolError> {
    if input
        .session_trigger_id
        .as_deref()
        .is_some_and(|value| value.trim().is_empty() || value.chars().count() > 160)
        || input
            .template_id
            .as_deref()
            .is_some_and(|value| value.trim().is_empty() || value.chars().count() > 160)
        || input
            .name
            .as_deref()
            .is_some_and(|value| value.trim().is_empty() || value.chars().count() > 160)
        || input
            .description
            .as_deref()
            .is_some_and(|value| value.chars().count() > 1000)
        || input
            .action
            .as_ref()
            .is_some_and(|action| action.prompt_template.trim().is_empty())
        || input.max_runs == Some(0)
    {
        return Err(StoryToolError::new(
            "TRIGGER_TOOL_ARGUMENTS_INVALID",
            "The set_session_trigger arguments are invalid.",
            400,
        ));
    }
    Ok(())
}

fn contains_patchable_field(arguments: &Value) -> bool {
    arguments.as_object().is_some_and(|object| {
        PATCHABLE_FIELDS
            .into_iter()
            .any(|field| object.contains_key(field))
    })
}

async fn resolve_source_ref(
    state: &AppState,
    session: &AiSession,
    source: &TriggerSourceV2,
    requested: Option<TriggerSourceRef>,
) -> Result<Option<TriggerSourceRef>, StoryToolError> {
    let instance_id = state.session_trigger_store.instance_id().to_string();
    let cross_instance = matches!(
        (source, requested.as_ref()),
        (
            TriggerSourceV2::Trigger(TriggerSource::AiSession { .. }),
            Some(source_ref)
        ) if source_ref.instance_id != instance_id
    );
    if cross_instance {
        let source_ref = requested
            .as_ref()
            .expect("cross-instance source authorization requires a sourceRef");
        state
            .node_agent_client
            .authorize_session_trigger_source(&session.id, source, source_ref)
            .await
            .map_err(cross_instance_authorization_error)?;
    }
    resolve_session_trigger_source_ref(
        &instance_id,
        &session.id,
        session.story_id.as_deref(),
        source,
        requested,
        cross_instance,
        |session_id| {
            state
                .ai_sessions
                .get(session_id)
                .map(|session| (Some(session.id.clone()), session.story_id.clone()))
        },
        |session_id| {
            state.ai_sessions.get(session_id).is_some_and(|session| {
                state
                    .ai_session_controller
                    .timeline_capabilities()
                    .live_item_agents
                    .iter()
                    .any(|agent| agent == &session.agent)
            })
        },
    )
    .map_err(|error| StoryToolError::new(error.code, error.message, error.status_code))
}

fn cross_instance_authorization_error(error: NodeAgentClientError) -> StoryToolError {
    match error {
        NodeAgentClientError::Disabled => StoryToolError::new(
            "TRIGGER_SOURCE_SCOPE_UNSUPPORTED",
            "Cross-instance source sessions require an authorized Node Agent request.",
            409,
        ),
        NodeAgentClientError::Response {
            status,
            code,
            message,
        } => StoryToolError::new(
            code.unwrap_or_else(|| "TRIGGER_SOURCE_AUTHORIZATION_FAILED".to_string()),
            message,
            status.as_u16(),
        ),
        error => StoryToolError::new(
            "TRIGGER_SOURCE_AUTHORIZATION_FAILED",
            format!("Cross-instance source authorization failed: {error}"),
            502,
        ),
    }
}

fn reject_model_owned_input_fields(
    arguments: &Value,
    tool_name: &str,
) -> Result<(), StoryToolError> {
    const MODEL_OWNED_INPUT_FIELDS: [&str; 5] = [
        "target",
        "providerSessionId",
        "sessionId",
        "instanceId",
        "clientRequestId",
    ];
    let Some(object) = arguments.as_object() else {
        return Ok(());
    };
    if let Some(field) = MODEL_OWNED_INPUT_FIELDS
        .into_iter()
        .find(|field| object.contains_key(*field))
    {
        return Err(StoryToolError::new(
            "TRIGGER_TOOL_IDENTITY_FORBIDDEN",
            format!(
                "{field} is resolved from trusted runtime context and cannot be provided to {tool_name}."
            ),
            400,
        ));
    }
    Ok(())
}

fn listable_snapshot(
    state: &AppState,
    session_id: &str,
) -> Result<SessionTriggerSnapshot, StoryToolError> {
    let mut snapshot = state
        .session_trigger_store
        .session_snapshot(session_id)
        .map_err(store_error)?;
    snapshot.triggers.retain(|trigger| {
        !matches!(
            trigger.trigger.state,
            SessionTriggerState::Exhausted
                | SessionTriggerState::Expired
                | SessionTriggerState::Cancelled
                | SessionTriggerState::Error
        )
    });
    snapshot.triggers = snapshot
        .triggers
        .into_iter()
        .map(|trigger| with_script_runtime(state, trigger))
        .collect();
    Ok(snapshot)
}

fn target(session: &AiSession) -> TriggerTarget {
    TriggerTarget {
        target_type: "ai-session".to_string(),
        ai_session_id: session.id.clone(),
    }
}

fn store_error(error: SessionTriggerStoreError) -> StoryToolError {
    StoryToolError::new(error.code(), error.to_string(), error.status_code())
}

fn session_trigger_not_found() -> StoryToolError {
    StoryToolError::new(
        "TRIGGER_SESSION_TRIGGER_NOT_FOUND",
        "Session trigger not found.",
        404,
    )
}
