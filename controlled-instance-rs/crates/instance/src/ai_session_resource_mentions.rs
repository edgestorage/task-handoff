use controlled_instance_ai_session::normalize_browser_target_resource_target;
use controlled_instance_protocol::{
    create_ai_session_resource_mention_path, normalize_app_session_status,
    AiSessionBrowserTargetMentionCandidate, AiSessionBrowserTargetMentionCatalog,
    AiSessionBrowserTargetMentionStatus, AiSessionResourceMentionCandidate,
    AiSessionResourceMentionCatalog, AiSessionResourceMentionKind, AiSessionResourceMentionStatus,
    AppSession, EmbeddedBrowserPage, EmbeddedBrowserPageHost,
};

const RESOURCE_MENTION_NAME_MAX_LENGTH: usize = 240;
const RESOURCE_MENTION_QUERY_MAX_LENGTH: usize = 240;
const RESOURCE_MENTION_CWD_MAX_LENGTH: usize = 4096;
const RESOURCE_MENTION_ID_MAX_LENGTH: usize = 240;
const RESOURCE_MENTION_DESCRIPTION_MAX_LENGTH: usize = 1000;
const RESOURCE_MENTION_MAX_CANDIDATES: usize = 100;
const BROWSER_TARGET_MENTION_MAX_CANDIDATES: usize = 100;
const BROWSER_TARGET_MENTION_DESCRIPTION_MAX_LENGTH: usize = 1000;

#[derive(Debug)]
struct RankedResourceCandidate {
    candidate: AiSessionResourceMentionCandidate,
    id: String,
    updated_at: i64,
    search: Vec<String>,
}

/// Builds the session-scoped Terminal catalog from the controlled instance's
/// authoritative App Session list. AI Sessions are owned by the Control Plane
/// projection because mentions may target sessions on other instances.
pub(crate) fn build_resource_mention_catalog(
    session_id: &str,
    session_cwd: Option<&str>,
    instance_id: &str,
    query: &str,
    app_sessions: &[AppSession],
) -> Option<AiSessionResourceMentionCatalog> {
    let cwd = truncate_text(
        session_cwd.unwrap_or_default().trim(),
        RESOURCE_MENTION_CWD_MAX_LENGTH,
    );
    if cwd.is_empty() {
        return None;
    }
    // Validate the instance identity once instead of silently returning an
    // empty catalog when the canonical URI prefix cannot be built.
    create_ai_session_resource_mention_path(
        AiSessionResourceMentionKind::Terminal,
        instance_id,
        "candidate",
    )?;

    let query = truncate_text(query.trim(), RESOURCE_MENTION_QUERY_MAX_LENGTH);
    let normalized_query = query.to_lowercase();
    let mut ranked = app_sessions
        .iter()
        .filter_map(|session| terminal_candidate(session, instance_id))
        .filter(|candidate| {
            normalized_query.is_empty() || resource_candidate_matches(candidate, &normalized_query)
        })
        .collect::<Vec<_>>();
    ranked.sort_by(|left, right| {
        right
            .updated_at
            .cmp(&left.updated_at)
            .then_with(|| left.id.cmp(&right.id))
    });

    Some(AiSessionResourceMentionCatalog {
        session_id: session_id.to_string(),
        cwd,
        query,
        candidates: ranked
            .into_iter()
            .take(RESOURCE_MENTION_MAX_CANDIDATES)
            .map(|entry| entry.candidate)
            .collect(),
    })
}

pub(crate) fn build_browser_target_mention_catalog(
    session_id: &str,
    instance_id: &str,
    query: &str,
    pages: &[EmbeddedBrowserPage],
) -> Option<AiSessionBrowserTargetMentionCatalog> {
    create_ai_session_resource_mention_path(
        AiSessionResourceMentionKind::BrowserTab,
        instance_id,
        "candidate",
    )?;
    let query = truncate_text(query.trim(), RESOURCE_MENTION_QUERY_MAX_LENGTH);
    let normalized_query = query.to_lowercase();
    let mut candidates = pages
        .iter()
        .filter_map(|page| {
            normalize_browser_target_resource_target(page, instance_id)
                .map(|target| (target.id.clone(), target))
        })
        .filter(|(_, target)| {
            let search = [
                target.title.to_lowercase(),
                target.url.to_lowercase(),
                target.id.to_lowercase(),
            ];
            normalized_query.is_empty()
                || search.iter().any(|field| field.contains(&normalized_query))
        })
        .collect::<Vec<_>>();
    candidates.sort_by(|(left, _), (right, _)| left.cmp(right));
    Some(AiSessionBrowserTargetMentionCatalog {
        session_id: session_id.to_string(),
        query,
        candidates: candidates
            .into_iter()
            .take(BROWSER_TARGET_MENTION_MAX_CANDIDATES)
            .map(|(_, target)| AiSessionBrowserTargetMentionCandidate {
                kind: "browser-tab".to_string(),
                name: truncate_text(&target.title, RESOURCE_MENTION_NAME_MAX_LENGTH),
                description: Some(truncate_text(
                    &format!(
                        "{} · {}",
                        browser_page_host_text(target.page_host),
                        target.url
                    ),
                    BROWSER_TARGET_MENTION_DESCRIPTION_MAX_LENGTH,
                )),
                path: target.path,
                target_id: target.id,
                url: target.url,
                status: AiSessionBrowserTargetMentionStatus::Ready,
                page_host: target.page_host,
            })
            .collect(),
    })
}

fn browser_page_host_text(page_host: EmbeddedBrowserPageHost) -> &'static str {
    match page_host {
        EmbeddedBrowserPageHost::RendererWebview => "renderer-webview",
        EmbeddedBrowserPageHost::MainPagePool => "main-page-pool",
    }
}

fn terminal_candidate(session: &AppSession, instance_id: &str) -> Option<RankedResourceCandidate> {
    if session.kind.trim() != "tty" {
        return None;
    }
    let status = normalize_app_session_status(&session.status);
    // The TTY WebSocket only attaches running sessions, so stopped and transient
    // sessions are not valid mention targets.
    if status != "running" {
        return None;
    }

    let id = session.id.trim();
    let app_id = session.app_id.trim();
    let cwd = app_session_cwd(session);
    if id.is_empty()
        || app_id.is_empty()
        || cwd.is_empty()
        || id.chars().count() > RESOURCE_MENTION_ID_MAX_LENGTH
        || cwd.chars().count() > RESOURCE_MENTION_CWD_MAX_LENGTH
    {
        return None;
    }
    let title = if session.title.trim().is_empty() {
        app_id
    } else {
        session.title.trim()
    };
    let path = create_ai_session_resource_mention_path(
        AiSessionResourceMentionKind::Terminal,
        instance_id,
        id,
    )?;
    let status = resource_mention_status(&status);
    Some(RankedResourceCandidate {
        id: id.to_string(),
        updated_at: chrono::DateTime::parse_from_rfc3339(session.updated_at.trim())
            .map(|value| value.timestamp_millis())
            .unwrap_or(i64::MIN),
        search: vec![
            title.to_string(),
            app_id.to_string(),
            cwd.clone(),
            resource_mention_status_text(status).to_string(),
        ],
        candidate: AiSessionResourceMentionCandidate {
            kind: AiSessionResourceMentionKind::Terminal,
            name: truncate_text(title, RESOURCE_MENTION_NAME_MAX_LENGTH),
            description: Some(truncate_text(
                app_id,
                RESOURCE_MENTION_DESCRIPTION_MAX_LENGTH,
            )),
            path,
            status,
            cwd,
            summary: None,
        },
    })
}

fn resource_candidate_matches(candidate: &RankedResourceCandidate, query: &str) -> bool {
    candidate
        .search
        .iter()
        .any(|value| value.to_lowercase().contains(query))
}

fn app_session_cwd(session: &AppSession) -> String {
    let workspace = session.workspace.cwd.trim();
    if !workspace.is_empty() {
        return workspace.to_string();
    }
    let tty = session
        .tty
        .as_ref()
        .map(|tty| tty.cwd.trim())
        .filter(|cwd| !cwd.is_empty());
    if let Some(tty) = tty {
        return tty.to_string();
    }
    session
        .launch
        .as_ref()
        .and_then(|launch| launch.cwd.as_deref())
        .map(str::trim)
        .filter(|cwd| !cwd.is_empty())
        .unwrap_or_default()
        .to_string()
}

fn resource_mention_status(status: &str) -> AiSessionResourceMentionStatus {
    match status.trim().to_lowercase().as_str() {
        "created" => AiSessionResourceMentionStatus::Created,
        "starting" => AiSessionResourceMentionStatus::Starting,
        "running" => AiSessionResourceMentionStatus::Running,
        "waiting" => AiSessionResourceMentionStatus::Waiting,
        "idle" => AiSessionResourceMentionStatus::Idle,
        "stopping" => AiSessionResourceMentionStatus::Stopping,
        "stopped" => AiSessionResourceMentionStatus::Stopped,
        "exited" => AiSessionResourceMentionStatus::Exited,
        "failed" => AiSessionResourceMentionStatus::Failed,
        "closed" => AiSessionResourceMentionStatus::Closed,
        "terminated" => AiSessionResourceMentionStatus::Terminated,
        _ => AiSessionResourceMentionStatus::Unknown,
    }
}

fn resource_mention_status_text(status: AiSessionResourceMentionStatus) -> &'static str {
    match status {
        AiSessionResourceMentionStatus::Created => "created",
        AiSessionResourceMentionStatus::Starting => "starting",
        AiSessionResourceMentionStatus::Running => "running",
        AiSessionResourceMentionStatus::Waiting => "waiting",
        AiSessionResourceMentionStatus::Idle => "idle",
        AiSessionResourceMentionStatus::Stopping => "stopping",
        AiSessionResourceMentionStatus::Stopped => "stopped",
        AiSessionResourceMentionStatus::Exited => "exited",
        AiSessionResourceMentionStatus::Failed => "failed",
        AiSessionResourceMentionStatus::Closed => "closed",
        AiSessionResourceMentionStatus::Terminated => "terminated",
        AiSessionResourceMentionStatus::Unknown => "unknown",
    }
}

fn truncate_text(value: &str, max_length: usize) -> String {
    value.chars().take(max_length).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const INSTANCE_ID: &str = "inst_resource_route";

    fn terminal(id: &str, patch: serde_json::Value) -> AppSession {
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
        if let (Some(target), Some(source)) = (value.as_object_mut(), patch.as_object()) {
            for (key, value) in source {
                target.insert(key.clone(), value.clone());
            }
        }
        serde_json::from_value(value).expect("App Session")
    }

    fn catalog(query: &str, sessions: &[AppSession]) -> AiSessionResourceMentionCatalog {
        build_resource_mention_catalog(
            "ses_0000000000001",
            Some("/workspace/current"),
            INSTANCE_ID,
            query,
            sessions,
        )
        .expect("catalog")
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

    #[test]
    fn terminal_catalog_filters_eligibility_and_orders_stably() {
        let sessions = vec![
            terminal(
                "app_old",
                json!({
                    "title": "Old shell",
                    "appId": "bash",
                    "workspace": { "cwd": "/workspace/old" },
                    "updatedAt": "2026-12-03T01:00:00.000Z"
                }),
            ),
            terminal(
                "app_new",
                json!({
                    "title": "Build shell",
                    "workspace": { "cwd": "/workspace/build" },
                    "updatedAt": "2026-12-03T03:00:00.000Z"
                }),
            ),
            terminal(
                "app_tie_b",
                json!({
                    "workspace": { "cwd": "/workspace/tie-b" },
                    "updatedAt": "2026-12-03T02:00:00.000Z"
                }),
            ),
            terminal(
                "app_tie_a",
                json!({
                    "workspace": { "cwd": "/workspace/tie-a" },
                    "updatedAt": "2026-12-03T02:00:00.000Z"
                }),
            ),
            terminal("app_stopped", json!({ "status": "stopped" })),
            terminal("app_exited", json!({ "status": "exited" })),
            terminal("app_gui", json!({ "kind": "gui" })),
            terminal("app_web", json!({ "kind": "web" })),
            terminal("app_no_app", json!({ "appId": "" })),
            terminal("app_no_cwd", json!({ "workspace": { "cwd": "" } })),
            terminal("app whitespace", json!({})),
        ];

        let catalog = catalog("", &sessions);
        assert_eq!(
            catalog
                .candidates
                .iter()
                .map(|candidate| candidate.path.as_str())
                .collect::<Vec<_>>(),
            vec![
                format!("terminal://{INSTANCE_ID}/app_new"),
                format!("terminal://{INSTANCE_ID}/app_tie_a"),
                format!("terminal://{INSTANCE_ID}/app_tie_b"),
                format!("terminal://{INSTANCE_ID}/app_old"),
            ]
        );
        let first = &catalog.candidates[0];
        assert_eq!(first.kind, AiSessionResourceMentionKind::Terminal);
        assert_eq!(first.name, "Build shell");
        assert_eq!(first.description.as_deref(), Some("terminal-tty"));
        assert_eq!(first.status, AiSessionResourceMentionStatus::Running);
        assert_eq!(first.cwd, "/workspace/build");
        assert!(first.summary.is_none());
    }

    #[test]
    fn terminal_catalog_filters_title_app_id_cwd_and_normalized_status() {
        let sessions = vec![
            terminal(
                "app_build",
                json!({
                    "title": "Build shell",
                    "workspace": { "cwd": "/workspace/build" }
                }),
            ),
            terminal(
                "app_bash",
                json!({
                    "title": "Old shell",
                    "appId": "bash",
                    "status": "RUNNING",
                    "workspace": { "cwd": "/workspace/old" }
                }),
            ),
        ];

        assert_eq!(
            catalog("  BUILD  ", &sessions)
                .candidates
                .iter()
                .map(|candidate| candidate.name.as_str())
                .collect::<Vec<_>>(),
            vec!["Build shell"]
        );
        assert_eq!(catalog("BASH", &sessions).candidates[0].name, "Old shell");
        assert_eq!(
            catalog("/workspace/build", &sessions).candidates[0].name,
            "Build shell"
        );
        assert_eq!(catalog("RUNNING", &sessions).candidates.len(), 2);
        assert!(catalog("missing", &sessions).candidates.is_empty());
    }

    #[test]
    fn terminal_catalog_truncates_metadata_caps_candidates_and_ignores_oversized_cwd() {
        let mut sessions = vec![terminal(
            "app_truncate",
            json!({
                "title": "界".repeat(300),
                "appId": "a".repeat(1200),
                "updatedAt": "2026-12-03T05:00:00.000Z"
            }),
        )];
        for index in 0..105 {
            let minute = index / 60;
            let second = index % 60;
            sessions.push(terminal(
                &format!("app_{index:03}"),
                json!({
                    "updatedAt": format!("2026-12-03T00:{minute:02}:{second:02}.000Z")
                }),
            ));
        }
        sessions.push(terminal(
            "app_cwd_too_long",
            json!({
                "workspace": { "cwd": format!("/{}", "x".repeat(4096)) },
                "updatedAt": "2026-12-03T06:00:00.000Z"
            }),
        ));

        let catalog = catalog("", &sessions);
        assert_eq!(catalog.candidates.len(), RESOURCE_MENTION_MAX_CANDIDATES);
        assert_eq!(
            catalog.candidates[0].path,
            format!("terminal://{INSTANCE_ID}/app_truncate")
        );
        assert_eq!(
            catalog.candidates[0].name.chars().count(),
            RESOURCE_MENTION_NAME_MAX_LENGTH
        );
        assert_eq!(
            catalog.candidates[0]
                .description
                .as_deref()
                .expect("description")
                .chars()
                .count(),
            RESOURCE_MENTION_DESCRIPTION_MAX_LENGTH
        );
        assert_eq!(
            catalog.candidates.last().expect("last").path,
            format!("terminal://{INSTANCE_ID}/app_006")
        );
    }

    #[test]
    fn browser_catalog_filters_ready_targets_and_searches_identity_title_and_url() {
        let pages = vec![
            browser_page("browser_tab_a", json!({ "title": "API docs" })),
            browser_page(
                "browser_tab_b",
                json!({ "title": "", "url": "https://example.com/docs?target=b" }),
            ),
            browser_page("browser_tab_closed", json!({ "state": "unavailable" })),
            browser_page(
                "browser_tab_other_instance",
                json!({ "instanceId": "ins_other" }),
            ),
        ];
        let catalog =
            build_browser_target_mention_catalog("ses_0000000000001", INSTANCE_ID, "", &pages)
                .expect("catalog");

        assert_eq!(
            catalog
                .candidates
                .iter()
                .map(|candidate| candidate.target_id.as_str())
                .collect::<Vec<_>>(),
            vec!["browser_tab_a", "browser_tab_b"]
        );
        assert_eq!(catalog.candidates[1].name, "example.com");
        assert_eq!(catalog.candidates[0].kind, "browser-tab");
        assert_eq!(
            catalog.candidates[0].status,
            AiSessionBrowserTargetMentionStatus::Ready
        );
        assert_eq!(
            catalog.candidates[0].page_host,
            EmbeddedBrowserPageHost::MainPagePool
        );

        assert_eq!(
            build_browser_target_mention_catalog(
                "ses_0000000000001",
                INSTANCE_ID,
                " TAB_A ",
                &pages,
            )
            .expect("filtered catalog")
            .candidates
            .iter()
            .map(|candidate| candidate.target_id.as_str())
            .collect::<Vec<_>>(),
            vec!["browser_tab_a"]
        );
        assert_eq!(
            build_browser_target_mention_catalog(
                "ses_0000000000001",
                INSTANCE_ID,
                "EXAMPLE.COM",
                &pages,
            )
            .expect("url catalog")
            .candidates
            .len(),
            2
        );
    }
}
