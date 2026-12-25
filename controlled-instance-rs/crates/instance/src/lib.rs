mod agent_run_bindings;
mod agent_subscription_service;
mod ai_session_authority;
mod ai_session_coordination;
mod ai_session_delta_coalescer;
mod ai_session_hierarchy;
mod ai_session_history_search;
mod ai_session_next_input;
mod ai_session_open_app;
mod ai_session_resource_mentions;
mod ai_session_validation;
mod app_session_authority;
mod assistant_story_policy;
pub mod auth;
mod browser_agent_tools;
mod browser_cdp_bridge;
mod browser_control;
mod browser_control_relay;
mod browser_control_routes;
mod browser_tunnel;
mod claude_discovery;
mod codex_discovery;
pub mod config;
mod diagnostics;
pub mod events;
pub mod git_credentials;
pub mod git_provisioning;
mod instance_shell;
pub mod node_agent_client;
mod private_model;
mod remote_desktop;
pub mod server;
mod session_titles;
mod session_trigger_agent_tools;
mod session_trigger_sources;
pub mod state;
mod story_agent_tool_bridge;
mod story_tools;
mod th_mini_app_bridge;
mod th_mini_app_debug_trace;
mod th_mini_app_executor;
pub mod th_mini_apps;
mod th_mini_apps_routes;
mod internal_session_triggers;
mod thctl_instance_agent_tools;
mod thctl_instance_connection_routes;
mod thctl_instance_connections;
mod thctl_instance_http_broker;

// Compatibility for v0.0.46: Node's ws transport accepts up to 100 MiB.
// Subprotocol decoders own their smaller frame limits and structured errors.
pub(crate) const WEBSOCKET_MAX_PAYLOAD_BYTES: usize = 100 * 1024 * 1024;

pub use agent_run_bindings::{
    AgentRunMemberBinding, AgentRunMemberBindingInput, AgentRunMemberBindingStore,
};
pub use browser_control::{
    BrowserControlError, BrowserControlEvent, BrowserControlService, BrowserControlSourceBinding,
    BrowserLeaseCommandTarget, BrowserSourceRegistration,
};
pub use browser_control_relay::BrowserControlRelayRegistry;
pub use config::{
    resolve_package_version, ControlMode, InstanceConfig, RuntimeKind, ServerOptions,
};
pub use git_credentials::{
    install_git_broker_environment, run_git_credential_helper, run_git_ssh, run_git_ssh_askpass,
    GitCredentialBroker, GitCredentialBrokerOptions,
};
pub use git_provisioning::{
    run_provisioning_git_credential_helper, run_provisioning_git_ssh,
    select_provisioning_credential, GitProvisioningError,
};
pub use instance_shell::InstanceShellRuntime;
pub use node_agent_client::{NodeAgentClient, NodeAgentClientConfig, NodeAgentClientError};
pub use private_model::{
    ControlledModelConfig, ManagedModelConfigApplyResult, ManagedModelEnvironmentApplyResult,
    ManagedModelError,
};
pub use server::run_web;
pub use state::AppState;
pub use th_mini_apps::{
    bind_th_mini_app_revision, canonical_th_mini_app_json, ThMiniAppAppRevision,
    ThMiniAppArtifactFile, ThMiniAppArtifactKind, ThMiniAppArtifactRef, ThMiniAppBackendConfig,
    ThMiniAppBackendPackage, ThMiniAppBackendRuntime, ThMiniAppFrontendConfig,
    ThMiniAppHostRequirements, ThMiniAppManifest, ThMiniAppNodeDependency, ThMiniAppNodeRuntime,
    ThMiniAppPackageError, ThMiniAppPackageErrorCode, ThMiniAppPackageLimits,
    ThMiniAppPreparedRevision, ThMiniAppStoredArtifact,
};
pub use thctl_instance_agent_tools::{ThctlInstanceAgentTools, ThctlInstanceConnectionToolInput};
pub use thctl_instance_connections::{
    ThctlAuthorizedConnection, ThctlChannelAttachment, ThctlConnectionError,
    ThctlInstanceConnectionService, ThctlRequestDecision, ThctlRequestOutcome,
    ThctlRequestOutcomeState, THCTL_INSTANCE_CONNECTION_REQUEST_TTL,
};
pub use thctl_instance_http_broker::ThctlInstanceHttpBroker;
