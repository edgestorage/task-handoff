use std::collections::{HashMap, HashSet};

use controlled_instance_core::text::is_js_whitespace;
use controlled_instance_protocol::{
    create_ai_session_resource_mention_path, normalize_app_session_status,
    parse_ai_session_resource_mention_path, AiSessionResourceMentionKind, AppSession,
    EmbeddedBrowserPage, EmbeddedBrowserPageHost,
};

use crate::{AiSession, AiSessionReference, ProviderError};

const RESOURCE_MENTION_NAME_MAX_LENGTH: usize = 240;
const TERMINAL_DISPATCH_CWD_MAX_LENGTH: usize = 1000;
const TERMINAL_DISPATCH_APP_ID_MAX_LENGTH: usize = 160;
const TERMINAL_DISPATCH_STATUS_MAX_LENGTH: usize = 40;
const TERMINAL_DISPATCH_UPDATED_AT_MAX_LENGTH: usize = 64;
const TERMINAL_DISPATCH_PATH_MAX_LENGTH: usize = 600;
const TERMINAL_DISPATCH_READ_TAIL_LINES: usize = 200;
const BROWSER_TARGET_DISPATCH_URL_MAX_LENGTH: usize = 1000;
const AI_SESSION_DISPATCH_AGENT_MAX_LENGTH: usize = 80;
const AI_SESSION_DISPATCH_PHASE_MAX_LENGTH: usize = 40;
const AI_SESSION_DISPATCH_CWD_MAX_LENGTH: usize = 1000;
const AI_SESSION_DISPATCH_SUMMARY_MAX_LENGTH: usize = 1000;
const AI_SESSION_DISPATCH_LATEST_TURN_MAX_LENGTH: usize = 1000;
const AI_SESSION_DISPATCH_PROMPT_MAX_LENGTH: usize = 400;
const AI_SESSION_DISPATCH_RESULT_MAX_LENGTH: usize = 600;
const AI_SESSION_DISPATCH_READ_TAIL_LINES: usize = 200;
const TERMINAL_DISPATCH_TRUNCATION_MARKER: &str = "...[truncated]";
const TERMINAL_DISPATCH_HEADER: &str = "[Referenced resources - metadata only]";
const TERMINAL_DISPATCH_FOOTER: &str = "[/Referenced resources]";
pub const AI_SESSION_RESOURCE_DISPATCH_CONTEXT_MAX_LENGTH: usize = 16 * 1024;
pub const AI_SESSION_RESOURCE_DISPATCH_ITEM_MAX_LENGTH: usize = 4 * 1024;
pub const AI_SESSION_TERMINAL_DISPATCH_CONTEXT_MAX_LENGTH: usize =
    AI_SESSION_RESOURCE_DISPATCH_CONTEXT_MAX_LENGTH;
pub const AI_SESSION_TERMINAL_DISPATCH_ITEM_MAX_LENGTH: usize =
    AI_SESSION_RESOURCE_DISPATCH_ITEM_MAX_LENGTH;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalResourceTarget {
    pub id: String,
    pub app_id: String,
    pub title: String,
    pub status: String,
    pub cwd: String,
    pub updated_at: Option<String>,
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiSessionResourceTarget {
    pub id: String,
    pub agent: String,
    pub title: String,
    pub status: String,
    pub phase: String,
    pub cwd: String,
    pub summary: Option<String>,
    pub updated_at: Option<String>,
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BrowserTargetResourceTarget {
    pub id: String,
    pub title: String,
    pub url: String,
    pub page_host: EmbeddedBrowserPageHost,
    pub path: String,
}

#[derive(Debug, Clone)]
struct AiSessionDispatchTarget {
    target: AiSessionResourceTarget,
    latest_turn: Option<String>,
}

#[derive(Debug)]
struct ResourceDispatchBlock {
    kind: &'static str,
    text: String,
}

pub fn normalize_terminal_resource_target(
    session: &AppSession,
    instance_id: &str,
) -> Option<TerminalResourceTarget> {
    if trim_text(&session.kind) != "tty" {
        return None;
    }
    if normalize_app_session_status(&session.status) != "running" {
        return None;
    }
    let id = trim_text(&session.id);
    let app_id = trim_text(&session.app_id);
    let cwd = app_session_cwd(session);
    if id.is_empty() || app_id.is_empty() || cwd.is_empty() {
        return None;
    }
    if id.chars().count() > 240 || cwd.chars().count() > 4096 {
        return None;
    }
    let path = create_ai_session_resource_mention_path(
        AiSessionResourceMentionKind::Terminal,
        instance_id,
        id,
    )?;
    Some(TerminalResourceTarget {
        id: id.to_string(),
        app_id: app_id.to_string(),
        title: if trim_text(&session.title).is_empty() {
            app_id.to_string()
        } else {
            trim_text(&session.title).to_string()
        },
        status: "running".to_string(),
        cwd,
        updated_at: non_empty(&session.updated_at).or_else(|| non_empty(&session.created_at)),
        path,
    })
}

pub fn normalize_ai_session_resource_target(
    session: &AiSession,
    instance_id: &str,
    current_session_id: &str,
) -> Option<AiSessionResourceTarget> {
    let id = trim_text(&session.id);
    if id.is_empty() || id == current_session_id || id.chars().count() > 240 {
        return None;
    }
    let cwd = session.cwd.as_deref().map(trim_text).unwrap_or_default();
    if cwd.is_empty() || cwd.chars().count() > 4096 {
        return None;
    }
    let path = create_ai_session_resource_mention_path(
        AiSessionResourceMentionKind::AiSession,
        instance_id,
        id,
    )?;
    let title = non_empty(session.title.as_deref().unwrap_or_default())
        .or_else(|| non_empty(session.user_prompt.as_deref().unwrap_or_default()))
        .or_else(|| non_empty(session.summary.as_deref().unwrap_or_default()))
        .unwrap_or_else(|| id.to_string());
    Some(AiSessionResourceTarget {
        id: id.to_string(),
        agent: truncate_dispatch_text(&session.agent, AI_SESSION_DISPATCH_AGENT_MAX_LENGTH),
        title,
        status: normalize_ai_session_status(&session.status),
        phase: if trim_text(&session.phase).is_empty() {
            "unknown".to_string()
        } else {
            truncate_dispatch_text(&session.phase, AI_SESSION_DISPATCH_PHASE_MAX_LENGTH)
        },
        cwd: cwd.to_string(),
        summary: non_empty(session.summary.as_deref().unwrap_or_default()).map(|summary| {
            truncate_dispatch_text(&summary, AI_SESSION_DISPATCH_SUMMARY_MAX_LENGTH)
        }),
        updated_at: non_empty(&session.updated_at),
        path,
    })
}

pub fn normalize_browser_target_resource_target(
    page: &EmbeddedBrowserPage,
    instance_id: &str,
) -> Option<BrowserTargetResourceTarget> {
    if page.state.trim() != "ready" {
        return None;
    }
    if page.instance_id.trim() != instance_id {
        return None;
    }
    let id = page.tab_ref.trim();
    if id.is_empty() || id.chars().count() > 240 {
        return None;
    }
    let url = if page.url.trim().is_empty() {
        "about:blank".to_string()
    } else {
        page.url.trim().to_string()
    };
    if url.chars().count() > 4096 {
        return None;
    }
    let path = create_ai_session_resource_mention_path(
        AiSessionResourceMentionKind::BrowserTab,
        instance_id,
        id,
    )?;
    let title = if page.title.trim().is_empty() {
        url_hostname(&url).unwrap_or_else(|| id.to_string())
    } else {
        page.title.trim().to_string()
    };
    Some(BrowserTargetResourceTarget {
        id: id.to_string(),
        title,
        url,
        page_host: page.page_host,
        path,
    })
}

pub fn build_resource_dispatch_context(
    instance_id: &str,
    current_session_id: &str,
    app_sessions: &[AppSession],
    ai_sessions: &[AiSession],
    references: &[AiSessionReference],
) -> Result<Option<String>, ProviderError> {
    build_resource_dispatch_context_with_browser(
        instance_id,
        current_session_id,
        app_sessions,
        ai_sessions,
        &[],
        references,
    )
}

pub(crate) fn is_resource_reference(reference: &AiSessionReference) -> bool {
    matches!(
        reference.kind.as_str(),
        "terminal" | "ai-session" | "browser-tab" | "instance"
    )
}

pub fn build_resource_dispatch_context_with_browser(
    instance_id: &str,
    current_session_id: &str,
    app_sessions: &[AppSession],
    ai_sessions: &[AiSession],
    browser_pages: &[EmbeddedBrowserPage],
    references: &[AiSessionReference],
) -> Result<Option<String>, ProviderError> {
    let resource_references = references
        .iter()
        .filter(|reference| is_resource_reference(reference))
        .collect::<Vec<_>>();
    if resource_references.is_empty() {
        return Ok(None);
    }
    if instance_id.is_empty() {
        return Err(ProviderError::new(
            "AI_SESSION_REFERENCE_UNAVAILABLE",
            "Resource references require a controlled-instance identity.",
            409,
        ));
    }

    let mut terminal_by_id = HashMap::new();
    for session in app_sessions {
        if let Some(target) = normalize_terminal_resource_target(session, instance_id) {
            terminal_by_id.entry(target.id.clone()).or_insert(target);
        }
    }
    let mut ai_session_by_id = HashMap::new();
    for session in ai_sessions {
        if let Some(target) =
            normalize_ai_session_resource_target(session, instance_id, current_session_id)
        {
            ai_session_by_id
                .entry(target.id.clone())
                .or_insert(AiSessionDispatchTarget {
                    target,
                    latest_turn: ai_session_latest_turn_context(session),
                });
        }
    }
    let mut browser_target_by_id = HashMap::new();
    for page in browser_pages {
        if let Some(target) = normalize_browser_target_resource_target(page, instance_id) {
            browser_target_by_id
                .entry(target.id.clone())
                .or_insert(target);
        }
    }

    let mut seen = HashSet::new();
    let mut blocks = Vec::new();
    for reference in resource_references {
        let key = format!("{}\0{}", reference.kind, reference.path);
        if !seen.insert(key) {
            continue;
        }
        if reference.kind == "instance" {
            let Some(target) = controlled_instance_protocol::parse_ai_session_instance_mention_path(
                &reference.path,
            ) else {
                return Err(ProviderError::new(
                    "AI_SESSION_REFERENCE_INVALID",
                    "Instance reference path is invalid.",
                    400,
                ));
            };
            blocks.push(ResourceDispatchBlock {
                kind: "instance",
                text: [
                    format!(
                        "Instance: {}",
                        truncate_dispatch_text(&reference.name, RESOURCE_MENTION_NAME_MAX_LENGTH)
                    ),
                    format!("- instanceId: {target}"),
                    format!("- reference: {}", reference.path),
                    "- inspect: thctl instance show <instanceId> --json".to_string(),
                ]
                .join("\n"),
            });
            continue;
        }
        if reference.kind == "terminal" {
            let Some((target_instance_id, resource_id)) =
                parse_ai_session_resource_mention_path("terminal", &reference.path)
            else {
                return Err(ProviderError::new(
                    "AI_SESSION_REFERENCE_INVALID",
                    "Terminal reference path is invalid.",
                    400,
                ));
            };
            if target_instance_id != instance_id {
                return Err(ProviderError::new(
                    "AI_SESSION_REFERENCE_UNAVAILABLE",
                    format!(
                        "Terminal reference belongs to another instance: {}",
                        reference.name
                    ),
                    409,
                ));
            }
            let target = terminal_by_id.get(&resource_id).ok_or_else(|| {
                ProviderError::new(
                    "AI_SESSION_REFERENCE_UNAVAILABLE",
                    format!(
                        "Terminal reference is not available in the current instance: {}",
                        reference.name
                    ),
                    409,
                )
            })?;
            blocks.push(ResourceDispatchBlock {
                kind: "terminal",
                text: terminal_dispatch_block(target, instance_id)?,
            });
            continue;
        }

        if reference.kind == "browser-tab" {
            let Some((target_instance_id, resource_id)) =
                parse_ai_session_resource_mention_path("browser-tab", &reference.path)
            else {
                return Err(ProviderError::new(
                    "AI_SESSION_REFERENCE_INVALID",
                    "Browser tab reference path is invalid.",
                    400,
                ));
            };
            if target_instance_id != instance_id {
                return Err(ProviderError::new(
                    "AI_SESSION_REFERENCE_UNAVAILABLE",
                    format!(
                        "Browser tab reference belongs to another instance: {}",
                        reference.name
                    ),
                    409,
                ));
            }
            let target = browser_target_by_id.get(&resource_id).ok_or_else(|| {
                ProviderError::new(
                    "AI_SESSION_REFERENCE_UNAVAILABLE",
                    format!(
                        "Browser tab reference is not available in the current instance: {}",
                        reference.name
                    ),
                    409,
                )
            })?;
            blocks.push(ResourceDispatchBlock {
                kind: "browser-tab",
                text: browser_target_dispatch_block(target)?,
            });
            continue;
        }

        let Some((target_instance_id, resource_id)) =
            parse_ai_session_resource_mention_path("ai-session", &reference.path)
        else {
            return Err(ProviderError::new(
                "AI_SESSION_REFERENCE_INVALID",
                "AI Session reference path is invalid.",
                400,
            ));
        };
        if target_instance_id == instance_id && resource_id == current_session_id {
            return Err(ProviderError::new(
                "AI_SESSION_REFERENCE_UNAVAILABLE",
                format!(
                    "AI Session reference cannot target the current session: {}",
                    reference.name
                ),
                409,
            ));
        }
        if target_instance_id != instance_id {
            // Cross-instance metadata belongs to the Control Plane. The
            // controlled instance only forwards the canonical target; the
            // agent decides when to read it through thctl.
            blocks.push(ResourceDispatchBlock {
                kind: "ai-session",
                text: cross_instance_ai_session_block(reference)?,
            });
            continue;
        }
        let target = ai_session_by_id.get(&resource_id).ok_or_else(|| {
            ProviderError::new(
                "AI_SESSION_REFERENCE_UNAVAILABLE",
                format!(
                    "AI Session reference is not available in the current instance: {}",
                    reference.name
                ),
                409,
            )
        })?;
        blocks.push(ResourceDispatchBlock {
            kind: "ai-session",
            text: ai_session_dispatch_block(target, instance_id)?,
        });
    }

    let mut context = TERMINAL_DISPATCH_HEADER.to_string();
    let mut included = 0;
    for block in &blocks {
        let omitted_after_inclusion = blocks.len() - included - 1;
        let omission = if omitted_after_inclusion > 0 {
            format!(
                "\n... {omitted_after_inclusion} more {} omitted by context limit ...",
                resource_reference_noun(&blocks, omitted_after_inclusion)
            )
        } else {
            String::new()
        };
        let candidate = format!(
            "{context}\n{}{omission}\n{TERMINAL_DISPATCH_FOOTER}",
            block.text
        );
        if char_count(&candidate) > AI_SESSION_RESOURCE_DISPATCH_CONTEXT_MAX_LENGTH {
            break;
        }
        context.push('\n');
        context.push_str(&block.text);
        included += 1;
    }
    let omitted = blocks.len() - included;
    if omitted > 0 {
        context.push_str(&format!(
            "\n... {omitted} more {} omitted by context limit ...",
            resource_reference_noun(&blocks, omitted)
        ));
    }
    context.push('\n');
    context.push_str(TERMINAL_DISPATCH_FOOTER);
    Ok(Some(context))
}

/// Backward-compatible Terminal-only entry point used by focused tests.
pub fn build_terminal_resource_dispatch_context(
    instance_id: &str,
    app_sessions: &[AppSession],
    references: &[AiSessionReference],
) -> Result<Option<String>, ProviderError> {
    build_resource_dispatch_context(instance_id, "", app_sessions, &[], references)
}

fn terminal_dispatch_block(
    target: &TerminalResourceTarget,
    instance_id: &str,
) -> Result<String, ProviderError> {
    let block = [
        format!(
            "Terminal: {}",
            truncate_dispatch_text(&target.title, RESOURCE_MENTION_NAME_MAX_LENGTH)
        ),
        format!(
            "- app: {}",
            truncate_dispatch_text(&target.app_id, TERMINAL_DISPATCH_APP_ID_MAX_LENGTH)
        ),
        format!(
            "- status: {}",
            truncate_dispatch_text(&target.status, TERMINAL_DISPATCH_STATUS_MAX_LENGTH)
        ),
        format!(
            "- cwd: {}",
            truncate_dispatch_text(&target.cwd, TERMINAL_DISPATCH_CWD_MAX_LENGTH)
        ),
        format!(
            "- updatedAt: {}",
            truncate_dispatch_text(
                target.updated_at.as_deref().unwrap_or("unknown"),
                TERMINAL_DISPATCH_UPDATED_AT_MAX_LENGTH,
            )
        ),
        format!(
            "- reference: {}",
            truncate_dispatch_text(&target.path, TERMINAL_DISPATCH_PATH_MAX_LENGTH)
        ),
        format!(
            "- read: thctl app-session terminal {instance_id} {} --tail {TERMINAL_DISPATCH_READ_TAIL_LINES}",
            target.id
        ),
        format!(
            "- input (only when authorized): thctl app-session terminal-input {instance_id} {} --text <text> --enter --yes",
            target.id
        ),
        format!(
            "- key (only when authorized): thctl app-session terminal-input {instance_id} {} --key <key> --yes",
            target.id
        ),
    ]
    .join("\n");
    if char_count(&block) > AI_SESSION_RESOURCE_DISPATCH_ITEM_MAX_LENGTH {
        return Err(ProviderError::new(
            "AI_SESSION_REFERENCE_INVALID",
            "Terminal reference metadata exceeds the context limit.",
            409,
        ));
    }
    Ok(block)
}

fn ai_session_dispatch_block(
    target: &AiSessionDispatchTarget,
    instance_id: &str,
) -> Result<String, ProviderError> {
    let summary = target.target.summary.as_deref().unwrap_or("none");
    let latest_turn = target.latest_turn.as_deref().unwrap_or("none");
    let block = [
        format!(
            "AI Session: {}",
            truncate_dispatch_text(&target.target.title, RESOURCE_MENTION_NAME_MAX_LENGTH)
        ),
        format!(
            "- agent: {}",
            truncate_dispatch_text(
                if target.target.agent.is_empty() {
                    "unknown"
                } else {
                    &target.target.agent
                },
                AI_SESSION_DISPATCH_AGENT_MAX_LENGTH,
            )
        ),
        format!(
            "- status: {}",
            truncate_dispatch_text(&target.target.status, TERMINAL_DISPATCH_STATUS_MAX_LENGTH)
        ),
        format!(
            "- phase: {}",
            truncate_dispatch_text(&target.target.phase, AI_SESSION_DISPATCH_PHASE_MAX_LENGTH)
        ),
        format!(
            "- cwd: {}",
            truncate_dispatch_text(&target.target.cwd, AI_SESSION_DISPATCH_CWD_MAX_LENGTH)
        ),
        format!(
            "- updatedAt: {}",
            truncate_dispatch_text(
                target.target.updated_at.as_deref().unwrap_or("unknown"),
                TERMINAL_DISPATCH_UPDATED_AT_MAX_LENGTH,
            )
        ),
        format!(
            "- reference: {}",
            truncate_dispatch_text(&target.target.path, TERMINAL_DISPATCH_PATH_MAX_LENGTH)
        ),
        format!(
            "- summary: {}",
            truncate_dispatch_text(summary, AI_SESSION_DISPATCH_SUMMARY_MAX_LENGTH)
        ),
        format!(
            "- latest turn: {}",
            truncate_dispatch_text(latest_turn, AI_SESSION_DISPATCH_LATEST_TURN_MAX_LENGTH)
        ),
        format!(
            "- read: thctl ai-session show {instance_id} {} --json",
            target.target.id
        ),
        format!(
            "- transcript: thctl ai-session transcript {instance_id} {} --tail {AI_SESSION_DISPATCH_READ_TAIL_LINES}",
            target.target.id
        ),
    ]
    .join("\n");
    if char_count(&block) > AI_SESSION_RESOURCE_DISPATCH_ITEM_MAX_LENGTH {
        return Err(ProviderError::new(
            "AI_SESSION_REFERENCE_INVALID",
            "AI Session reference metadata exceeds the context limit.",
            409,
        ));
    }
    Ok(block)
}

fn browser_target_dispatch_block(
    target: &BrowserTargetResourceTarget,
) -> Result<String, ProviderError> {
    let block = [
        format!(
            "Browser tab: {}",
            truncate_dispatch_text(&target.title, RESOURCE_MENTION_NAME_MAX_LENGTH)
        ),
        format!(
            "- targetId: {}",
            truncate_dispatch_text(&target.id, 240)
        ),
        "- status: ready".to_string(),
        format!("- page host: {}", page_host_text(target.page_host)),
        format!(
            "- url: {}",
            truncate_dispatch_text(&target.url, BROWSER_TARGET_DISPATCH_URL_MAX_LENGTH)
        ),
        format!(
            "- reference: {}",
            truncate_dispatch_text(&target.path, TERMINAL_DISPATCH_PATH_MAX_LENGTH)
        ),
        "- control: call browser_cdp_access for this targetId before using CDP; this mention does not grant browser access.".to_string(),
    ]
    .join("\n");
    if char_count(&block) > AI_SESSION_RESOURCE_DISPATCH_ITEM_MAX_LENGTH {
        return Err(ProviderError::new(
            "AI_SESSION_REFERENCE_INVALID",
            "Browser tab reference metadata exceeds the context limit.",
            409,
        ));
    }
    Ok(block)
}

fn page_host_text(page_host: EmbeddedBrowserPageHost) -> &'static str {
    match page_host {
        EmbeddedBrowserPageHost::RendererWebview => "renderer-webview",
        EmbeddedBrowserPageHost::MainPagePool => "main-page-pool",
    }
}

fn cross_instance_ai_session_block(
    reference: &AiSessionReference,
) -> Result<String, ProviderError> {
    let block = [
        format!(
            "AI Session: {}",
            truncate_dispatch_text(&reference.name, RESOURCE_MENTION_NAME_MAX_LENGTH)
        ),
        format!(
            "- reference: {}",
            truncate_dispatch_text(&reference.path, TERMINAL_DISPATCH_PATH_MAX_LENGTH)
        ),
    ]
    .join("\n");
    if char_count(&block) > AI_SESSION_RESOURCE_DISPATCH_ITEM_MAX_LENGTH {
        return Err(ProviderError::new(
            "AI_SESSION_REFERENCE_INVALID",
            "AI Session reference metadata exceeds the context limit.",
            409,
        ));
    }
    Ok(block)
}

fn ai_session_latest_turn_context(session: &AiSession) -> Option<String> {
    if let Some(turns) = session.turns.as_deref() {
        for turn in turns.iter().rev() {
            let Some(turn) = turn.as_object() else {
                continue;
            };
            let user_messages = turn
                .get("userMessages")
                .and_then(serde_json::Value::as_array)
                .and_then(|messages| {
                    messages.iter().rev().find_map(|message| {
                        message
                            .get("text")
                            .and_then(serde_json::Value::as_str)
                            .map(str::trim)
                            .filter(|text| !text.is_empty())
                    })
                });
            let prompt = truncate_dispatch_text(
                turn.get("userPrompt")
                    .and_then(serde_json::Value::as_str)
                    .filter(|value| !trim_text(value).is_empty())
                    .or(user_messages)
                    .unwrap_or_default(),
                AI_SESSION_DISPATCH_PROMPT_MAX_LENGTH,
            );
            let result = truncate_dispatch_text(
                turn.get("summary")
                    .or_else(|| turn.get("lastMessage"))
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or_default(),
                AI_SESSION_DISPATCH_RESULT_MAX_LENGTH,
            );
            if prompt.is_empty() && result.is_empty() {
                continue;
            }
            let identity = [
                turn.get("id")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or_default(),
                turn.get("status")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or_default(),
            ]
            .into_iter()
            .map(trim_text)
            .filter(|value| !value.is_empty())
            .collect::<Vec<_>>()
            .join(" ");
            let context = [
                (!identity.is_empty()).then(|| format!("{identity}:")),
                (!prompt.is_empty()).then(|| format!("prompt: {prompt}")),
                (!result.is_empty()).then(|| format!("result: {result}")),
            ]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join(" ");
            return Some(truncate_dispatch_text(
                &context,
                AI_SESSION_DISPATCH_LATEST_TURN_MAX_LENGTH,
            ));
        }
    }
    non_empty(session.last_message.as_deref().unwrap_or_default())
        .or_else(|| non_empty(session.summary.as_deref().unwrap_or_default()))
        .map(|value| truncate_dispatch_text(&value, AI_SESSION_DISPATCH_LATEST_TURN_MAX_LENGTH))
}

fn normalize_ai_session_status(status: &str) -> String {
    match status.trim().to_lowercase().as_str() {
        "created" => "created",
        "starting" => "starting",
        "running" => "running",
        "waiting" => "waiting",
        "idle" => "idle",
        "stopping" => "stopping",
        "stopped" => "stopped",
        "exited" => "exited",
        "failed" => "failed",
        "closed" => "closed",
        "terminated" => "terminated",
        _ => "unknown",
    }
    .to_string()
}

fn resource_reference_noun(blocks: &[ResourceDispatchBlock], count: usize) -> String {
    let noun = if blocks.iter().all(|block| block.kind == "terminal") {
        "Terminal reference"
    } else if blocks.iter().all(|block| block.kind == "ai-session") {
        "AI Session reference"
    } else if blocks.iter().all(|block| block.kind == "browser-tab") {
        "browser tab reference"
    } else {
        "resource reference"
    };
    format!("{noun}{}", if count == 1 { "" } else { "s" })
}

fn app_session_cwd(session: &AppSession) -> String {
    let workspace = trim_text(&session.workspace.cwd);
    if !workspace.is_empty() {
        return workspace.to_string();
    }
    if let Some(tty) = session.tty.as_ref() {
        let cwd = trim_text(&tty.cwd);
        if !cwd.is_empty() {
            return cwd.to_string();
        }
    }
    session
        .launch
        .as_ref()
        .and_then(|launch| launch.cwd.as_deref())
        .map(trim_text)
        .filter(|cwd| !cwd.is_empty())
        .unwrap_or_default()
        .to_string()
}

fn truncate_dispatch_text(value: &str, max_length: usize) -> String {
    let normalized = collapse_js_whitespace(value);
    if char_count(&normalized) <= max_length {
        return normalized;
    }
    let marker_length = char_count(TERMINAL_DISPATCH_TRUNCATION_MARKER);
    let prefix = normalized
        .chars()
        .take(max_length.saturating_sub(marker_length))
        .collect::<String>();
    format!(
        "{}{TERMINAL_DISPATCH_TRUNCATION_MARKER}",
        prefix.trim_end_matches(is_js_whitespace)
    )
}

fn url_hostname(value: &str) -> Option<String> {
    let rest = value.split_once("://")?.1;
    let host = rest.split(['/', '?', '#']).next()?.trim();
    if host.is_empty() {
        return None;
    }
    Some(host.rsplit('@').next().unwrap_or(host).to_string())
}

fn non_empty(value: &str) -> Option<String> {
    let value = trim_text(value);
    (!value.is_empty()).then(|| value.to_string())
}

fn trim_text(value: &str) -> &str {
    value.trim_matches(is_js_whitespace)
}

fn collapse_js_whitespace(value: &str) -> String {
    let mut normalized = String::new();
    let mut pending_space = false;
    for character in value.chars() {
        if is_js_whitespace(character) {
            pending_space = !normalized.is_empty();
        } else {
            if pending_space {
                normalized.push(' ');
                pending_space = false;
            }
            normalized.push(character);
        }
    }
    normalized
}

fn char_count(value: &str) -> usize {
    value.chars().count()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const INSTANCE_ID: &str = "ins_terminal_dispatch";

    fn terminal(id: &str, overrides: serde_json::Value) -> AppSession {
        let mut value = json!({
            "id": id,
            "appId": "terminal-tty",
            "title": format!("Terminal {id}"),
            "kind": "tty",
            "status": "running",
            "createdAt": "2026-12-03T00:00:00.000Z",
            "updatedAt": "2026-12-03T00:00:00.000Z",
            "workspace": { "cwd": format!("/workspace/{id}") },
            "paths": { "sessionDir": "/tmp/session", "logDir": "/tmp/log" }
        });
        if let (Some(object), Some(overrides)) = (value.as_object_mut(), overrides.as_object()) {
            for (key, value) in overrides {
                object.insert(key.clone(), value.clone());
            }
        }
        serde_json::from_value(value).expect("app session")
    }

    fn reference(id: &str, instance_id: &str) -> AiSessionReference {
        AiSessionReference {
            kind: "terminal".to_string(),
            name: "Build terminal".to_string(),
            path: format!("terminal://{instance_id}/{id}"),
        }
    }

    fn ai_session(id: &str, overrides: serde_json::Value) -> AiSession {
        let mut value = json!({
            "id": id,
            "agent": "claude",
            "cwd": format!("/workspace/{id}"),
            "status": "waiting",
            "phase": "approval",
            "title": format!("Session {id}"),
            "summary": "Waiting for review",
            "startedAt": "2026-12-03T00:00:00.000Z",
            "updatedAt": "2026-12-03T00:00:00.000Z",
            "turns": []
        });
        if let (Some(object), Some(overrides)) = (value.as_object_mut(), overrides.as_object()) {
            for (key, value) in overrides {
                object.insert(key.clone(), value.clone());
            }
        }
        serde_json::from_value(value).expect("AI session")
    }

    fn ai_session_reference(id: &str, instance_id: &str) -> AiSessionReference {
        AiSessionReference {
            kind: "ai-session".to_string(),
            name: "Target session".to_string(),
            path: format!("session://{instance_id}/{id}"),
        }
    }

    fn browser_page(tab_ref: &str, overrides: serde_json::Value) -> EmbeddedBrowserPage {
        let mut value = json!({
            "sourceRef": "source_1",
            "generation": 1,
            "tabRef": tab_ref,
            "instanceId": INSTANCE_ID,
            "pageHost": "main-page-pool",
            "title": format!("Tab {tab_ref}"),
            "url": "https://example.com/docs",
            "state": "ready",
            "revision": 1
        });
        if let (Some(object), Some(overrides)) = (value.as_object_mut(), overrides.as_object()) {
            for (key, value) in overrides {
                object.insert(key.clone(), value.clone());
            }
        }
        serde_json::from_value(value).expect("embedded browser page")
    }

    fn browser_reference(id: &str, instance_id: &str) -> AiSessionReference {
        AiSessionReference {
            kind: "browser-tab".to_string(),
            name: "API docs".to_string(),
            path: format!("browser-tab://{instance_id}/{id}"),
        }
    }

    #[test]
    fn terminal_dispatch_context_matches_node_shape_and_bounds() {
        let context = build_terminal_resource_dispatch_context(
            INSTANCE_ID,
            &[terminal(
                "app_terminal_1",
                json!({
                    "title": "x".repeat(5000),
                    "workspace": { "cwd": format!("/workspace/{}", "y".repeat(1500)) }
                }),
            )],
            &[reference("app_terminal_1", INSTANCE_ID)],
        )
        .expect("context")
        .expect("terminal context");

        assert!(context.starts_with(TERMINAL_DISPATCH_HEADER));
        assert!(context.contains("...[truncated]"));
        assert!(context.contains("- app: terminal-tty"));
        assert!(context.contains("- status: running"));
        assert!(context.contains("- cwd: /workspace/"));
        assert!(context.contains("- updatedAt: 2026-12-03T00:00:00.000Z"));
        assert!(context.contains("- reference: terminal://ins_terminal_dispatch/app_terminal_1"));
        assert!(context.contains(
            "- read: thctl app-session terminal ins_terminal_dispatch app_terminal_1 --tail 200"
        ));
        assert!(context.contains(
            "terminal-input ins_terminal_dispatch app_terminal_1 --text <text> --enter --yes"
        ));
        assert!(context
            .contains("terminal-input ins_terminal_dispatch app_terminal_1 --key <key> --yes"));
        assert!(char_count(&context) <= AI_SESSION_TERMINAL_DISPATCH_CONTEXT_MAX_LENGTH);
        assert!(char_count(&context) <= AI_SESSION_TERMINAL_DISPATCH_ITEM_MAX_LENGTH);
    }

    #[test]
    fn resource_dispatch_combines_terminal_and_ai_session_context_in_one_block() {
        let target = ai_session(
            "ses_target",
            json!({
                "title": "Planner ".repeat(80),
                "summary": "界".repeat(2000),
                "turns": [
                    {
                        "id": "turn_old",
                        "status": "completed",
                        "userPrompt": "older history must not be prefetched",
                        "summary": "older history must not be prefetched"
                    },
                    {
                        "id": "turn_latest",
                        "status": "waiting",
                        "userPrompt": "Review the release",
                        "summary": "Waiting for approval"
                    }
                ]
            }),
        );
        let context = build_resource_dispatch_context(
            INSTANCE_ID,
            "ses_current",
            &[terminal("app_terminal_1", json!({}))],
            &[target],
            &[
                ai_session_reference("ses_target", INSTANCE_ID),
                reference("app_terminal_1", INSTANCE_ID),
            ],
        )
        .expect("context")
        .expect("resource context");

        assert_eq!(context.matches(TERMINAL_DISPATCH_HEADER).count(), 1);
        assert_eq!(context.matches(TERMINAL_DISPATCH_FOOTER).count(), 1);
        assert!(context.contains("AI Session: Planner "));
        assert!(context.contains("...[truncated]"));
        assert!(context.contains("- agent: claude"));
        assert!(context.contains("- status: waiting"));
        assert!(context.contains("- phase: approval"));
        assert!(context.contains("- cwd: /workspace/ses_target"));
        assert!(context.contains("- summary: 界"));
        assert!(context.contains(
            "- latest turn: turn_latest waiting: prompt: Review the release result: Waiting for approval"
        ));
        assert!(!context.contains("older history must not be prefetched"));
        assert!(context
            .contains("- read: thctl ai-session show ins_terminal_dispatch ses_target --json"));
        assert!(context.contains(
            "- transcript: thctl ai-session transcript ins_terminal_dispatch ses_target --tail 200"
        ));
        assert!(context.contains("Terminal: Terminal app_terminal_1"));
        assert!(char_count(&context) <= AI_SESSION_RESOURCE_DISPATCH_CONTEXT_MAX_LENGTH);
    }

    #[test]
    fn browser_target_dispatch_uses_live_target_metadata_without_granting_cdp_access() {
        let context = build_resource_dispatch_context_with_browser(
            INSTANCE_ID,
            "ses_current",
            &[],
            &[],
            &[browser_page(
                "tab_1",
                json!({
                    "title": "API docs",
                    "url": "https://example.com/docs#intro"
                }),
            )],
            &[browser_reference("tab_1", INSTANCE_ID)],
        )
        .expect("context")
        .expect("browser context");

        assert!(context.contains("Browser tab: API docs"));
        assert!(context.contains("- targetId: tab_1"));
        assert!(context.contains("- page host: main-page-pool"));
        assert!(context.contains("- url: https://example.com/docs#intro"));
        assert!(context.contains("browser_cdp_access"));
        assert!(context.contains("does not grant browser access"));
    }

    #[test]
    fn browser_target_dispatch_rejects_closed_and_cross_instance_targets() {
        let closed = browser_page("tab_closed", json!({ "state": "unavailable" }));
        let error = build_resource_dispatch_context_with_browser(
            INSTANCE_ID,
            "ses_current",
            &[],
            &[],
            &[closed],
            &[browser_reference("tab_closed", INSTANCE_ID)],
        )
        .expect_err("closed target");
        assert_eq!(error.code, "AI_SESSION_REFERENCE_UNAVAILABLE");
        assert!(error.message.contains("not available"));

        let error = build_resource_dispatch_context_with_browser(
            INSTANCE_ID,
            "ses_current",
            &[],
            &[],
            &[browser_page("tab_1", json!({}))],
            &[browser_reference("tab_1", "ins_other")],
        )
        .expect_err("cross-instance target");
        assert_eq!(error.code, "AI_SESSION_REFERENCE_UNAVAILABLE");
        assert!(error.message.contains("another instance"));
    }

    #[test]
    fn resource_dispatch_rejects_missing_current_and_inaccessible_ai_sessions() {
        for (sessions, reference, message) in [
            (
                vec![ai_session("ses_target", json!({}))],
                ai_session_reference("ses_missing", INSTANCE_ID),
                "not available",
            ),
            (
                vec![ai_session("ses_current", json!({}))],
                ai_session_reference("ses_current", INSTANCE_ID),
                "current session",
            ),
            (
                vec![ai_session("ses_target", json!({ "cwd": null }))],
                ai_session_reference("ses_target", INSTANCE_ID),
                "not available",
            ),
        ] {
            let error = build_resource_dispatch_context(
                INSTANCE_ID,
                "ses_current",
                &[],
                &sessions,
                &[reference],
            )
            .expect_err("unavailable AI session");
            assert_eq!(error.code, "AI_SESSION_REFERENCE_UNAVAILABLE");
            assert!(error.message.contains(message), "{}", error.message);
        }
    }

    #[test]
    fn resource_dispatch_projects_instance_identity_once() {
        let reference = AiSessionReference {
            kind: "instance".to_string(),
            name: "Test box".to_string(),
            path: "instance://ins_other".to_string(),
        };
        let context = build_resource_dispatch_context(
            INSTANCE_ID,
            "ses_current",
            &[],
            &[],
            &[reference.clone(), reference],
        )
        .unwrap()
        .unwrap();
        assert_eq!(context.matches("Instance: Test box").count(), 1);
        assert!(context.contains("- instanceId: ins_other\n- reference: instance://ins_other\n- inspect: thctl instance show <instanceId> --json"));
    }

    #[test]
    fn resource_dispatch_forwards_cross_instance_ai_sessions_as_canonical_uris() {
        let reference = ai_session_reference("ses_target", "ins_other");
        let context =
            build_resource_dispatch_context(INSTANCE_ID, "ses_current", &[], &[], &[reference])
                .expect("context")
                .expect("resource context");

        assert!(context.contains("AI Session: Target session"));
        assert!(context.contains("- reference: session://ins_other/ses_target"));
        assert!(!context.contains("- agent:"));
        assert!(!context.contains("- summary:"));
        assert!(!context.contains("thctl ai-session show"));
        assert!(!context.contains("thctl ai-session transcript"));
    }

    #[test]
    fn terminal_dispatch_rejects_cross_instance_missing_stopped_and_non_tty_targets() {
        for target in [
            terminal("app_terminal_1", json!({ "status": "stopped" })),
            terminal("app_terminal_1", json!({ "kind": "web" })),
        ] {
            let error = build_terminal_resource_dispatch_context(
                INSTANCE_ID,
                &[target],
                &[reference("app_terminal_1", INSTANCE_ID)],
            )
            .expect_err("unavailable target");
            assert_eq!(error.code, "AI_SESSION_REFERENCE_UNAVAILABLE");
            assert!(error.message.contains("not available"));
        }
        let error = build_terminal_resource_dispatch_context(
            INSTANCE_ID,
            &[],
            &[reference("app_terminal_1", INSTANCE_ID)],
        )
        .expect_err("missing target");
        assert_eq!(error.code, "AI_SESSION_REFERENCE_UNAVAILABLE");
        let error = build_terminal_resource_dispatch_context(
            INSTANCE_ID,
            &[terminal("app_terminal_1", json!({}))],
            &[reference("app_terminal_1", "ins_other")],
        )
        .expect_err("cross-instance target");
        assert_eq!(error.code, "AI_SESSION_REFERENCE_UNAVAILABLE");
        assert!(error.message.contains("another instance"));
    }

    #[test]
    fn terminal_dispatch_marks_total_context_truncation() {
        let sessions = (0..20)
            .map(|index| {
                terminal(
                    &format!("app_terminal_{index}"),
                    json!({
                        "title": format!("Terminal {index} {}", "z".repeat(500)),
                        "workspace": { "cwd": format!("/workspace/{}/{index}", "w".repeat(1500)) }
                    }),
                )
            })
            .collect::<Vec<_>>();
        let references = sessions
            .iter()
            .map(|session| reference(&session.id, INSTANCE_ID))
            .collect::<Vec<_>>();
        let context = build_terminal_resource_dispatch_context(INSTANCE_ID, &sessions, &references)
            .expect("context")
            .expect("terminal context");

        assert!(char_count(&context) <= AI_SESSION_TERMINAL_DISPATCH_CONTEXT_MAX_LENGTH);
        assert!(context.contains("more Terminal references omitted by context limit"));
        let included = context
            .matches("- read: thctl app-session terminal")
            .count();
        assert!(included > 0 && included < sessions.len());
    }

    #[test]
    fn terminal_dispatch_normalizes_javascript_whitespace() {
        let context = build_terminal_resource_dispatch_context(
            INSTANCE_ID,
            &[terminal(
                "app_terminal_1",
                json!({
                    "title": "\u{feff}",
                    "workspace": { "cwd": "/workspace/\u{feff}build\tnow" }
                }),
            )],
            &[reference("app_terminal_1", INSTANCE_ID)],
        )
        .expect("context")
        .expect("terminal context");

        assert!(context.contains("Terminal: terminal-tty"));
        assert!(context.contains("- cwd: /workspace/ build now"));
    }
}
