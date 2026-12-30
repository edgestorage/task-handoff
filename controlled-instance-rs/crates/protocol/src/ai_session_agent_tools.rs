use serde::{Deserialize, Serialize};
use std::str::FromStr;

/// Tool names granted to managed Story agents. The list is part of the
/// provider-facing permission contract and must match the Control Plane's
/// `AI_SESSION_AGENT_TOOL_NAMES` wire model.
pub const AI_SESSION_AGENT_TOOL_NAMES: &[&str] = &[
    "story_list_content",
    "story_get_content",
    "story_set_content",
    "story_delete_content",
    "story_list_actions",
    "story_run_action",
    "story_list_automations",
    "story_set_automation",
    "story_delete_automation",
    "story_run_automation",
    "story_list_automation_runs",
    "story_list_ai_sessions",
    "story_get_ai_session",
    "story_get_ai_session_turn",
    "story_request_decision",
    "th_mini_app_list",
    "th_mini_app_describe",
    "th_mini_app_present",
    "th_mini_app_call",
    "th_mini_app_close",
    "th_mini_app_create",
    "th_mini_app_update",
    "th_mini_app_save",
    "th_mini_app_checkout",
    "th_mini_app_fork",
    "th_mini_app_debug_access",
    "agent_run",
    "browser_cdp_access",
    "list_session_triggers",
    "set_session_trigger",
    "remove_session_trigger",
    "thctl_instance_connection",
    "send_notification",
];

pub const BROWSER_AGENT_TOOL_NAMES: &[&str] = &["browser_cdp_access"];
pub const TH_MINI_APP_AGENT_TOOL_NAMES: &[&str] = &[
    "th_mini_app_list",
    "th_mini_app_describe",
    "th_mini_app_present",
    "th_mini_app_call",
    "th_mini_app_close",
    "th_mini_app_create",
    "th_mini_app_update",
    "th_mini_app_save",
    "th_mini_app_checkout",
    "th_mini_app_fork",
    "th_mini_app_debug_access",
];
pub const THCTL_INSTANCE_AGENT_TOOL_NAMES: &[&str] = &["thctl_instance_connection"];
pub const SESSION_TRIGGER_AGENT_TOOL_NAMES: &[&str] = &[
    "list_session_triggers",
    "set_session_trigger",
    "remove_session_trigger",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AiSessionAgentToolName {
    StoryListContent,
    StoryGetContent,
    StorySetContent,
    StoryDeleteContent,
    StoryListActions,
    StoryRunAction,
    StoryListAutomations,
    StorySetAutomation,
    StoryDeleteAutomation,
    StoryRunAutomation,
    StoryListAutomationRuns,
    StoryListAiSessions,
    StoryGetAiSession,
    StoryGetAiSessionTurn,
    StoryRequestDecision,
    ThMiniAppList,
    ThMiniAppDescribe,
    ThMiniAppPresent,
    ThMiniAppCall,
    ThMiniAppClose,
    ThMiniAppCreate,
    ThMiniAppUpdate,
    ThMiniAppSave,
    ThMiniAppCheckout,
    ThMiniAppFork,
    ThMiniAppDebugAccess,
    AgentRun,
    BrowserCdpAccess,
    ListSessionTriggers,
    SetSessionTrigger,
    RemoveSessionTrigger,
    ThctlInstanceConnection,
    SendNotification,
}

impl AiSessionAgentToolName {
    pub const ALL: &'static [Self] = &[
        Self::StoryListContent,
        Self::StoryGetContent,
        Self::StorySetContent,
        Self::StoryDeleteContent,
        Self::StoryListActions,
        Self::StoryRunAction,
        Self::StoryListAutomations,
        Self::StorySetAutomation,
        Self::StoryDeleteAutomation,
        Self::StoryRunAutomation,
        Self::StoryListAutomationRuns,
        Self::StoryListAiSessions,
        Self::StoryGetAiSession,
        Self::StoryGetAiSessionTurn,
        Self::StoryRequestDecision,
        Self::ThMiniAppList,
        Self::ThMiniAppDescribe,
        Self::ThMiniAppPresent,
        Self::ThMiniAppCall,
        Self::ThMiniAppClose,
        Self::ThMiniAppCreate,
        Self::ThMiniAppUpdate,
        Self::ThMiniAppSave,
        Self::ThMiniAppCheckout,
        Self::ThMiniAppFork,
        Self::ThMiniAppDebugAccess,
        Self::AgentRun,
        Self::BrowserCdpAccess,
        Self::ListSessionTriggers,
        Self::SetSessionTrigger,
        Self::RemoveSessionTrigger,
        Self::ThctlInstanceConnection,
        Self::SendNotification,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::StoryListContent => "story_list_content",
            Self::StoryGetContent => "story_get_content",
            Self::StorySetContent => "story_set_content",
            Self::StoryDeleteContent => "story_delete_content",
            Self::StoryListActions => "story_list_actions",
            Self::StoryRunAction => "story_run_action",
            Self::StoryListAutomations => "story_list_automations",
            Self::StorySetAutomation => "story_set_automation",
            Self::StoryDeleteAutomation => "story_delete_automation",
            Self::StoryRunAutomation => "story_run_automation",
            Self::StoryListAutomationRuns => "story_list_automation_runs",
            Self::StoryListAiSessions => "story_list_ai_sessions",
            Self::StoryGetAiSession => "story_get_ai_session",
            Self::StoryGetAiSessionTurn => "story_get_ai_session_turn",
            Self::StoryRequestDecision => "story_request_decision",
            Self::ThMiniAppList => "th_mini_app_list",
            Self::ThMiniAppDescribe => "th_mini_app_describe",
            Self::ThMiniAppPresent => "th_mini_app_present",
            Self::ThMiniAppCall => "th_mini_app_call",
            Self::ThMiniAppClose => "th_mini_app_close",
            Self::ThMiniAppCreate => "th_mini_app_create",
            Self::ThMiniAppUpdate => "th_mini_app_update",
            Self::ThMiniAppSave => "th_mini_app_save",
            Self::ThMiniAppCheckout => "th_mini_app_checkout",
            Self::ThMiniAppFork => "th_mini_app_fork",
            Self::ThMiniAppDebugAccess => "th_mini_app_debug_access",
            Self::AgentRun => "agent_run",
            Self::BrowserCdpAccess => "browser_cdp_access",
            Self::ListSessionTriggers => "list_session_triggers",
            Self::SetSessionTrigger => "set_session_trigger",
            Self::RemoveSessionTrigger => "remove_session_trigger",
            Self::ThctlInstanceConnection => "thctl_instance_connection",
            Self::SendNotification => "send_notification",
        }
    }

    pub fn is_browser(self) -> bool {
        BROWSER_AGENT_TOOL_NAMES.contains(&self.as_str())
    }

    pub fn is_thctl_instance(self) -> bool {
        matches!(self, Self::ThctlInstanceConnection)
    }

    pub fn is_th_mini_app(self) -> bool {
        matches!(
            self,
            Self::ThMiniAppList
                | Self::ThMiniAppDescribe
                | Self::ThMiniAppPresent
                | Self::ThMiniAppCall
                | Self::ThMiniAppClose
                | Self::ThMiniAppCreate
                | Self::ThMiniAppUpdate
                | Self::ThMiniAppSave
                | Self::ThMiniAppCheckout
                | Self::ThMiniAppFork
                | Self::ThMiniAppDebugAccess
        )
    }

    pub fn th_app_mcp_name(self) -> Option<&'static str> {
        self.as_str().strip_prefix("th_mini_app_")
    }

    pub fn is_session_trigger(self) -> bool {
        SESSION_TRIGGER_AGENT_TOOL_NAMES.contains(&self.as_str())
    }
}

impl std::fmt::Display for AiSessionAgentToolName {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.as_str())
    }
}

impl FromStr for AiSessionAgentToolName {
    type Err = String;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        Self::ALL
            .iter()
            .copied()
            .find(|tool| tool.as_str() == value)
            .ok_or_else(|| format!("Unknown AI Session agent tool name: {value}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn agent_tool_names_are_unique_and_stable() {
        let names = AI_SESSION_AGENT_TOOL_NAMES
            .iter()
            .copied()
            .collect::<HashSet<_>>();
        assert_eq!(names.len(), AI_SESSION_AGENT_TOOL_NAMES.len());
        assert!(names.contains("story_request_decision"));
        assert!(names.contains("th_mini_app_create"));
        assert!(names.contains("th_mini_app_debug_access"));
        assert!(names.contains("agent_run"));
        assert!(names.contains("list_session_triggers"));
        assert!(names.contains("set_session_trigger"));
        assert!(names.contains("remove_session_trigger"));
        assert!(names.contains("thctl_instance_connection"));
        assert!(names.contains("send_notification"));
    }

    #[test]
    fn typed_agent_tool_names_round_trip_the_wire_contract() {
        let names = AiSessionAgentToolName::ALL
            .iter()
            .map(|tool| tool.as_str())
            .collect::<Vec<_>>();
        assert_eq!(names, AI_SESSION_AGENT_TOOL_NAMES);
        for tool in AiSessionAgentToolName::ALL {
            assert_eq!(tool.as_str().parse::<AiSessionAgentToolName>(), Ok(*tool));
        }
    }
}
