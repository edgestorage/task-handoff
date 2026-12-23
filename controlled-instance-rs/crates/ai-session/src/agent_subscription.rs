use crate::provider::ProviderError;
use async_trait::async_trait;
use controlled_instance_protocol::AiSessionSubscriptionLoginInteraction;
use tokio::sync::broadcast;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum AgentSubscriptionState {
    NotAuthenticated,
    Authenticated,
    Unverified,
    #[default]
    Unavailable,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AgentSubscriptionAccountDetails {
    pub email: Option<String>,
    pub plan_type: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AgentSubscriptionStatus {
    pub state: AgentSubscriptionState,
    pub account: Option<AgentSubscriptionAccountDetails>,
    pub login_pending: Option<bool>,
    pub reload_required: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AgentSubscriptionLoginInteraction {
    DeviceCode {
        verification_url: String,
        user_code: String,
        expires_at: Option<String>,
    },
    Browser {
        authorization_url: String,
        expires_at: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentSubscriptionModel {
    pub model_name: String,
    pub model_upstream_name: String,
    pub is_default: Option<bool>,
    pub visible: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentSubscriptionModelPage {
    pub models: Vec<AgentSubscriptionModel>,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AgentSubscriptionUsageWindow {
    pub id: Option<String>,
    pub used_percent: Option<f64>,
    pub window_duration_minutes: Option<u32>,
    pub resets_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AgentSubscriptionUsage {
    pub windows: Vec<AgentSubscriptionUsageWindow>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum AgentSubscriptionNotification {
    Status(AgentSubscriptionStatus),
    ModelsInvalidated,
    Usage(AgentSubscriptionUsage),
}

fn unsupported_subscription_operation(operation: &str) -> ProviderError {
    ProviderError::new(
        "AGENT_SUBSCRIPTION_UNSUPPORTED",
        format!("Native subscription {operation} is not supported."),
        400,
    )
}

#[async_trait]
pub trait AgentSubscriptionAdapter: Send + Sync {
    async fn read_status(&self) -> Result<AgentSubscriptionStatus, ProviderError>;

    fn subscribe(
        &self,
    ) -> Result<broadcast::Receiver<AgentSubscriptionNotification>, ProviderError>;

    async fn dispose(&self) {}

    async fn start_login(&self) -> Result<AgentSubscriptionLoginInteraction, ProviderError> {
        Err(unsupported_subscription_operation("login"))
    }

    async fn start_login_with_interaction(
        &self,
        _interaction: Option<AiSessionSubscriptionLoginInteraction>,
    ) -> Result<AgentSubscriptionLoginInteraction, ProviderError> {
        self.start_login().await
    }

    async fn cancel_login(&self) -> Result<(), ProviderError> {
        Err(unsupported_subscription_operation("login cancellation"))
    }

    async fn logout(&self) -> Result<(), ProviderError> {
        Err(unsupported_subscription_operation("logout"))
    }

    async fn list_models(
        &self,
        _cursor: Option<&str>,
    ) -> Result<AgentSubscriptionModelPage, ProviderError> {
        Err(unsupported_subscription_operation("model listing"))
    }

    async fn read_usage(&self) -> Result<AgentSubscriptionUsage, ProviderError> {
        Err(unsupported_subscription_operation("usage"))
    }

    async fn reload(&self) -> Result<AgentSubscriptionStatus, ProviderError> {
        Err(unsupported_subscription_operation("reload"))
    }

    fn identity_continuity_confirmation_required(&self) -> bool {
        false
    }

    fn confirm_identity_continuity(&self) {}
}
