use chrono::DateTime;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use url::Url;

use crate::AiSessionSubscriptionLoginInteraction;

pub const AGENT_SUBSCRIPTION_EVENT_TOPIC: &str = "agent.subscriptions";
pub const AGENT_SUBSCRIPTION_EVENT_UPDATED: &str = "agent-subscription.updated";

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum AgentSubscriptionSnapshotState {
    NotAuthenticated,
    Authenticated,
    Unverified,
    Unavailable,
}

impl AgentSubscriptionSnapshotState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NotAuthenticated => "not-authenticated",
            Self::Authenticated => "authenticated",
            Self::Unverified => "unverified",
            Self::Unavailable => "unavailable",
        }
    }
}

impl<'de> Deserialize<'de> for AgentSubscriptionSnapshotState {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        let value = Option::<Value>::deserialize(deserializer)?;
        Ok(match value.as_ref().and_then(Value::as_str) {
            Some("not-authenticated") => Self::NotAuthenticated,
            Some("authenticated") => Self::Authenticated,
            Some("unverified") => Self::Unverified,
            Some("unavailable") => Self::Unavailable,
            _ => Self::Unavailable,
        })
    }
}

fn default_unavailable_state() -> AgentSubscriptionSnapshotState {
    AgentSubscriptionSnapshotState::Unavailable
}

fn default_true() -> bool {
    true
}

fn normalized_text(value: Option<&Value>, max: usize) -> Option<String> {
    let value = value?.as_str()?.trim();
    if value.is_empty() || value.chars().count() > max {
        return None;
    }
    Some(value.to_string())
}

fn normalized_u64(value: Option<&Value>) -> Option<u64> {
    let value = value?;
    if let Some(value) = value.as_u64() {
        return Some(value);
    }
    let value = value.as_f64()?;
    if value.is_finite() && value >= 0.0 && value.fract() == 0.0 && value <= u64::MAX as f64 {
        Some(value as u64)
    } else {
        None
    }
}

fn normalized_datetime(value: &str) -> Option<String> {
    let value = value.trim();
    if !value.ends_with('Z') {
        return None;
    }
    DateTime::parse_from_rfc3339(value).ok()?;
    Some(value.to_string())
}

fn deserialize_optional_text_320<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Option::<Value>::deserialize(deserializer)?;
    Ok(normalized_text(value.as_ref(), 320))
}

fn deserialize_optional_text_80<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Option::<Value>::deserialize(deserializer)?;
    Ok(normalized_text(value.as_ref(), 80))
}

fn deserialize_optional_text_120<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Option::<Value>::deserialize(deserializer)?;
    Ok(normalized_text(value.as_ref(), 120))
}

fn deserialize_optional_text_4096<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Option::<Value>::deserialize(deserializer)?;
    Ok(normalized_text(value.as_ref(), 4096))
}

fn deserialize_optional_bool<'de, D>(deserializer: D) -> Result<Option<bool>, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Option::<Value>::deserialize(deserializer)?;
    Ok(value.and_then(|value| value.as_bool()))
}

fn deserialize_visible<'de, D>(deserializer: D) -> Result<bool, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Option::<Value>::deserialize(deserializer)?;
    Ok(match value {
        None => true,
        Some(Value::Bool(value)) => value,
        Some(_) => false,
    })
}

fn deserialize_tolerant_bool<'de, D>(deserializer: D) -> Result<bool, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Option::<Value>::deserialize(deserializer)?;
    Ok(matches!(value, Some(Value::Bool(true))))
}

fn deserialize_optional_revision<'de, D>(deserializer: D) -> Result<Option<u64>, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Option::<Value>::deserialize(deserializer)?;
    Ok(normalized_u64(value.as_ref()))
}

fn deserialize_optional_finite_number<'de, D>(deserializer: D) -> Result<Option<f64>, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Option::<Value>::deserialize(deserializer)?;
    Ok(value
        .and_then(|value| value.as_f64())
        .filter(|value| value.is_finite()))
}

fn deserialize_optional_duration_minutes<'de, D>(deserializer: D) -> Result<Option<u32>, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Option::<Value>::deserialize(deserializer)?;
    Ok(normalized_u64(value.as_ref()).and_then(|value| u32::try_from(value).ok()))
}

fn deserialize_optional_datetime<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Option::<Value>::deserialize(deserializer)?;
    Ok(value
        .as_ref()
        .and_then(Value::as_str)
        .and_then(normalized_datetime))
}

fn deserialize_agent_subscription_state<'de, D>(
    deserializer: D,
) -> Result<AgentSubscriptionSnapshotState, D::Error>
where
    D: Deserializer<'de>,
{
    AgentSubscriptionSnapshotState::deserialize(deserializer)
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentSubscriptionAccountDetails {
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_optional_text_320"
    )]
    pub email: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_optional_text_80"
    )]
    pub plan_type: Option<String>,
}

fn deserialize_optional_account_details<'de, D>(
    deserializer: D,
) -> Result<Option<AgentSubscriptionAccountDetails>, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Option::<Value>::deserialize(deserializer)?;
    let Some(value @ Value::Object(_)) = value else {
        return Ok(None);
    };
    Ok(Some(serde_json::from_value(value).unwrap_or_default()))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentSubscriptionSnapshot {
    pub stream_id: String,
    pub revision: u64,
    #[serde(
        default = "default_unavailable_state",
        deserialize_with = "deserialize_agent_subscription_state"
    )]
    pub state: AgentSubscriptionSnapshotState,
    #[serde(default, deserialize_with = "deserialize_tolerant_bool")]
    pub login_pending: bool,
    #[serde(default, deserialize_with = "deserialize_tolerant_bool")]
    pub reload_required: bool,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_optional_account_details"
    )]
    pub account: Option<AgentSubscriptionAccountDetails>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_optional_revision"
    )]
    pub models_revision: Option<u64>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_optional_revision"
    )]
    pub usage_revision: Option<u64>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "kind")]
pub enum AgentSubscriptionLoginExchange {
    #[serde(rename = "device-code")]
    DeviceCode {
        #[serde(rename = "verificationUrl")]
        verification_url: String,
        #[serde(rename = "userCode")]
        user_code: String,
        #[serde(rename = "expiresAt", skip_serializing_if = "Option::is_none")]
        expires_at: Option<String>,
    },
    #[serde(rename = "browser")]
    Browser {
        #[serde(rename = "authorizationUrl")]
        authorization_url: String,
        #[serde(rename = "expiresAt", skip_serializing_if = "Option::is_none")]
        expires_at: Option<String>,
    },
}

fn validated_https_url(value: Option<&Value>) -> Result<String, String> {
    let value =
        normalized_text(value, 4096).ok_or_else(|| "invalid subscription login URL".to_string())?;
    let parsed = Url::parse(&value).map_err(|error| error.to_string())?;
    if parsed.scheme() != "https" {
        return Err("subscription login URL must use HTTPS".to_string());
    }
    Ok(value)
}

fn validated_user_code(value: Option<&Value>) -> Result<String, String> {
    normalized_text(value, 240).ok_or_else(|| "invalid subscription user code".to_string())
}

fn validated_optional_expiry(value: Option<&Value>) -> Result<Option<String>, String> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => normalized_datetime(value)
            .map(Some)
            .ok_or_else(|| "invalid subscription expiry".to_string()),
        Some(_) => Err("invalid subscription expiry".to_string()),
    }
}

impl<'de> Deserialize<'de> for AgentSubscriptionLoginExchange {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        let value = Value::deserialize(deserializer)?;
        let object = value.as_object().ok_or_else(|| {
            serde::de::Error::custom("subscription login exchange must be an object")
        })?;
        let kind = object
            .get("kind")
            .and_then(Value::as_str)
            .unwrap_or_default();
        match kind {
            "device-code" => Ok(Self::DeviceCode {
                verification_url: validated_https_url(object.get("verificationUrl"))
                    .map_err(serde::de::Error::custom)?,
                user_code: validated_user_code(object.get("userCode"))
                    .map_err(serde::de::Error::custom)?,
                expires_at: validated_optional_expiry(object.get("expiresAt"))
                    .map_err(serde::de::Error::custom)?,
            }),
            "browser" => Ok(Self::Browser {
                authorization_url: validated_https_url(object.get("authorizationUrl"))
                    .map_err(serde::de::Error::custom)?,
                expires_at: validated_optional_expiry(object.get("expiresAt"))
                    .map_err(serde::de::Error::custom)?,
            }),
            _ => Err(serde::de::Error::custom(
                "unknown subscription login interaction",
            )),
        }
    }
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentSubscriptionLoginStartInput {
    #[serde(default)]
    pub interaction: Option<AiSessionSubscriptionLoginInteraction>,
    #[serde(default, deserialize_with = "deserialize_tolerant_bool")]
    pub confirm_reauthorize: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentSubscriptionLoginStartResult {
    pub interaction: AgentSubscriptionLoginExchange,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentSubscriptionLoginCancelResult {
    pub canceled: bool,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentSubscriptionReloadInput {
    #[serde(default, deserialize_with = "deserialize_tolerant_bool")]
    pub confirm_reload: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentSubscriptionReloadResult {
    pub snapshot: AgentSubscriptionSnapshot,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentSubscriptionCatalogModel {
    pub model_name: String,
    pub model_upstream_name: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_optional_bool"
    )]
    pub is_default: Option<bool>,
    #[serde(default = "default_true", deserialize_with = "deserialize_visible")]
    pub visible: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentSubscriptionCatalogQuery {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stream_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub models_revision: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentSubscriptionCatalogDiffQuery {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stream_id: Option<String>,
    pub from_revision: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentSubscriptionCatalogDiff {
    pub stream_id: String,
    pub from_revision: u64,
    pub models_revision: u64,
    pub upserted: Vec<AgentSubscriptionCatalogModel>,
    pub removed: Vec<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentSubscriptionCatalogPage {
    pub stream_id: String,
    pub models_revision: u64,
    pub models: Vec<AgentSubscriptionCatalogModel>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_optional_text_4096"
    )]
    pub next_cursor: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentSubscriptionUsageWindow {
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_optional_text_120"
    )]
    pub id: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_optional_finite_number"
    )]
    pub used_percent: Option<f64>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_optional_duration_minutes"
    )]
    pub window_duration_minutes: Option<u32>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_optional_datetime"
    )]
    pub resets_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentSubscriptionUsageSnapshot {
    pub stream_id: String,
    pub usage_revision: u64,
    pub windows: Vec<AgentSubscriptionUsageWindow>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentSubscriptionLogoutResult {
    pub snapshot: AgentSubscriptionSnapshot,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentSubscriptionEventPayload {
    pub stream_id: String,
    pub revision: u64,
    #[serde(
        default = "default_unavailable_state",
        deserialize_with = "deserialize_agent_subscription_state"
    )]
    pub state: AgentSubscriptionSnapshotState,
    #[serde(default, deserialize_with = "deserialize_tolerant_bool")]
    pub login_pending: bool,
    #[serde(default, deserialize_with = "deserialize_tolerant_bool")]
    pub reload_required: bool,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_optional_revision"
    )]
    pub models_revision: Option<u64>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_optional_revision"
    )]
    pub usage_revision: Option<u64>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentSubscriptionRevisionDisposition {
    Apply,
    Stale,
    Gap,
}

pub fn agent_subscription_event_revision_disposition(
    current_stream_id: Option<&str>,
    current_revision: Option<u64>,
    event_stream_id: &str,
    event_revision: u64,
) -> AgentSubscriptionRevisionDisposition {
    let (Some(current_stream_id), Some(current_revision)) = (current_stream_id, current_revision)
    else {
        return AgentSubscriptionRevisionDisposition::Gap;
    };
    if current_stream_id != event_stream_id {
        return AgentSubscriptionRevisionDisposition::Gap;
    }
    if event_revision <= current_revision {
        return AgentSubscriptionRevisionDisposition::Stale;
    }
    if current_revision.checked_add(1) == Some(event_revision) {
        AgentSubscriptionRevisionDisposition::Apply
    } else {
        AgentSubscriptionRevisionDisposition::Gap
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const NOW: &str = "2026-12-22T00:00:00.000Z";

    #[test]
    fn snapshot_keeps_short_lived_login_data_out_and_normalizes_malformed_fields() {
        let snapshot: AgentSubscriptionSnapshot = serde_json::from_value(json!({
            "streamId": "sub_stream",
            "revision": 2,
            "state": "future-state",
            "loginPending": "yes",
            "reloadRequired": true,
            "account": {
                "email": "  user@example.com  ",
                "planType": 42,
                "future": true
            },
            "modelsRevision": "bad",
            "usageRevision": 4,
            "updatedAt": NOW,
            "loginId": "native-login-id",
            "verificationUrl": "https://must-not-cross.example",
            "userCode": "must-not-cross",
            "future": true
        }))
        .expect("snapshot is field tolerant");
        assert_eq!(snapshot.state, AgentSubscriptionSnapshotState::Unavailable);
        assert!(!snapshot.login_pending);
        assert!(snapshot.reload_required);
        assert_eq!(
            snapshot.account,
            Some(AgentSubscriptionAccountDetails {
                email: Some("user@example.com".to_string()),
                plan_type: None,
            })
        );
        assert_eq!(snapshot.models_revision, None);
        assert_eq!(snapshot.usage_revision, Some(4));
        let encoded = serde_json::to_value(&snapshot).expect("serializes");
        assert!(encoded.get("loginId").is_none());
        assert!(encoded.get("verificationUrl").is_none());
        assert!(encoded.get("userCode").is_none());
        assert!(encoded.get("future").is_none());

        let missing_state: AgentSubscriptionSnapshot = serde_json::from_value(json!({
            "streamId": "sub_stream",
            "revision": 0,
            "updatedAt": NOW
        }))
        .expect("missing state fails closed");
        assert_eq!(
            missing_state.state,
            AgentSubscriptionSnapshotState::Unavailable
        );
    }

    #[test]
    fn login_exchange_requires_https_and_never_exposes_native_login_ids() {
        let exchange: AgentSubscriptionLoginExchange = serde_json::from_value(json!({
            "kind": "device-code",
            "verificationUrl": "https://auth.openai.com/device",
            "userCode": "ABCD-EFGH",
            "expiresAt": NOW,
            "loginId": "native-login-id"
        }))
        .expect("valid device-code exchange");
        assert_eq!(
            exchange,
            AgentSubscriptionLoginExchange::DeviceCode {
                verification_url: "https://auth.openai.com/device".to_string(),
                user_code: "ABCD-EFGH".to_string(),
                expires_at: Some(NOW.to_string()),
            }
        );
        let encoded = serde_json::to_value(&exchange).expect("serializes");
        assert!(encoded.get("loginId").is_none());

        let insecure = serde_json::from_value::<AgentSubscriptionLoginExchange>(json!({
            "kind": "device-code",
            "verificationUrl": "http://auth.openai.com/device",
            "userCode": "ABCD-EFGH"
        }));
        assert!(insecure.is_err());

        let unknown = serde_json::from_value::<AgentSubscriptionLoginExchange>(json!({
            "kind": "future-login",
            "verificationUrl": "https://auth.openai.com/device"
        }));
        assert!(unknown.is_err());
    }

    #[test]
    fn catalog_models_preserve_stable_execution_names_and_visibility() {
        let page: AgentSubscriptionCatalogPage = serde_json::from_value(json!({
            "streamId": "sub_stream",
            "modelsRevision": 3,
            "models": [
                {
                    "modelName": "GPT-5 Display",
                    "modelUpstreamName": "gpt-5",
                    "visible": true,
                    "future": true
                },
                {
                    "modelName": "Hidden",
                    "modelUpstreamName": "gpt-hidden",
                    "isDefault": "bad",
                    "visible": "bad"
                }
            ],
            "nextCursor": "cursor-2",
            "updatedAt": NOW
        }))
        .expect("catalog page");
        assert_eq!(page.models[0].model_name, "GPT-5 Display");
        assert_eq!(page.models[0].model_upstream_name, "gpt-5");
        assert!(page.models[0].visible);
        assert_eq!(page.models[1].is_default, None);
        assert!(!page.models[1].visible);
        assert_eq!(page.next_cursor.as_deref(), Some("cursor-2"));
    }

    #[test]
    fn usage_and_event_revision_dispositions_are_forward_compatible() {
        let usage: AgentSubscriptionUsageSnapshot = serde_json::from_value(json!({
            "streamId": "sub_stream",
            "usageRevision": 5,
            "windows": [{
                "id": "primary",
                "usedPercent": 12.5,
                "windowDurationMinutes": 300,
                "resetsAt": NOW,
                "future": true
            }],
            "updatedAt": NOW
        }))
        .expect("usage");
        assert_eq!(usage.windows[0].used_percent, Some(12.5));
        assert_eq!(usage.windows[0].window_duration_minutes, Some(300));

        assert_eq!(
            agent_subscription_event_revision_disposition(None, None, "sub_stream", 1),
            AgentSubscriptionRevisionDisposition::Gap
        );
        assert_eq!(
            agent_subscription_event_revision_disposition(Some("sub_stream"), Some(1), "other", 2),
            AgentSubscriptionRevisionDisposition::Gap
        );
        assert_eq!(
            agent_subscription_event_revision_disposition(
                Some("sub_stream"),
                Some(2),
                "sub_stream",
                2
            ),
            AgentSubscriptionRevisionDisposition::Stale
        );
        assert_eq!(
            agent_subscription_event_revision_disposition(
                Some("sub_stream"),
                Some(2),
                "sub_stream",
                3
            ),
            AgentSubscriptionRevisionDisposition::Apply
        );
        assert_eq!(
            agent_subscription_event_revision_disposition(
                Some("sub_stream"),
                Some(2),
                "sub_stream",
                4
            ),
            AgentSubscriptionRevisionDisposition::Gap
        );
    }
}
