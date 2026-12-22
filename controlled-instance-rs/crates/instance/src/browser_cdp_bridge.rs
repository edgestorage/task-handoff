use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Path, Query, State,
    },
    http::{header, HeaderMap, StatusCode, Uri},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use controlled_instance_protocol::{
    assert_embedded_browser_cdp_method, embedded_browser_cdp_protocol_document, mint_entity_id,
    supports_embedded_browser_target_cdp_method, EmbeddedBrowserBrowserCancelDownloadParams,
    EmbeddedBrowserBrowserSetDownloadBehaviorParams, EmbeddedBrowserBrowserTargetInfo,
    EmbeddedBrowserCdpCommand, EmbeddedBrowserCdpTargetInfo, EmbeddedBrowserCreationStatus,
    EmbeddedBrowserDownloadsCancelParams, EmbeddedBrowserDownloadsConfigureParams,
    EmbeddedBrowserLease, EmbeddedBrowserSource, EmbeddedBrowserTabsCloseParams,
    EmbeddedBrowserTargetAttachParams, EmbeddedBrowserTargetAttachToTargetParams,
    EmbeddedBrowserTargetAttachToTargetResult, EmbeddedBrowserTargetCloseTargetParams,
    EmbeddedBrowserTargetCloseTargetResult, EmbeddedBrowserTargetCreateTargetParams,
    EmbeddedBrowserTargetCreateTargetResult, EmbeddedBrowserTargetDetachFromTargetParams,
    EmbeddedBrowserTargetDetachFromTargetResult, EmbeddedBrowserTargetDetachParams,
    EmbeddedBrowserTargetFilter, EmbeddedBrowserTargetGetBrowserContextsResult,
    EmbeddedBrowserTargetGetTargetInfoParams, EmbeddedBrowserTargetGetTargetInfoResult,
    EmbeddedBrowserTargetGetTargetsResult, EmbeddedBrowserTargetInfo,
    EmbeddedBrowserTargetSetAutoAttachParams, EmbeddedBrowserTargetSetAutoAttachResult,
    EmbeddedBrowserTargetSetDiscoverTargetsParams, EmbeddedBrowserTargetSetDiscoverTargetsResult,
    EMBEDDED_BROWSER_REQUEST_TIMEOUT_MS, EMBEDDED_BROWSER_TARGET_CDP_PROTOCOL_VERSION,
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;
use tokio::sync::mpsc;

use crate::{browser_control::BrowserControlError, state::AppState};

const CREATION_WAIT: Duration = Duration::from_secs(10);
const WS_OUTBOUND_QUEUE: usize = 256;
const INITIAL_CDP_EVENT_HOLD: Duration = Duration::from_millis(100);

// Electron's debugger emits the default execution context once per target
// attach, not once per CDP session. A later session on the same lease must
// receive a replay when Runtime.enable arrives or Playwright never binds the
// main world.
static DEFAULT_EXECUTION_CONTEXTS: LazyLock<Mutex<HashMap<String, BTreeMap<String, Value>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Debug, Deserialize)]
struct NewTargetQuery {
    #[serde(default)]
    url: Option<String>,
}

struct CdpRequestAuth {
    token: String,
    session_ref: String,
}

#[derive(Debug, Clone)]
struct BrowserAutoAttach {
    wait_for_debugger_on_start: bool,
    filter: Option<Vec<EmbeddedBrowserTargetFilter>>,
}

struct BrowserCdpConnection {
    session_ref: String,
    holder_ref: String,
    outbound: mpsc::Sender<Message>,
    attached: HashMap<String, EmbeddedBrowserLease>,
    browser_sessions: HashSet<String>,
    target_sessions: HashMap<String, String>,
    auto_attached_sessions: HashSet<String>,
    context_replay_sessions: HashSet<String>,
    main_frame_ids: Arc<Mutex<HashMap<String, String>>>,
    initial_event_holds: Arc<Mutex<HashMap<String, InitialEventHold>>>,
    next_hold_generation: u64,
    auto_attach: Option<BrowserAutoAttach>,
    discover: bool,
    known_targets: BTreeMap<String, EmbeddedBrowserTargetInfo>,
}

impl BrowserCdpConnection {
    fn new(session_ref: String, outbound: mpsc::Sender<Message>) -> Self {
        Self {
            session_ref,
            holder_ref: format!("cdp_{}", uuid::Uuid::new_v4()),
            outbound,
            attached: HashMap::new(),
            browser_sessions: HashSet::new(),
            target_sessions: HashMap::new(),
            auto_attached_sessions: HashSet::new(),
            context_replay_sessions: HashSet::new(),
            main_frame_ids: Arc::new(Mutex::new(HashMap::new())),
            initial_event_holds: Arc::new(Mutex::new(HashMap::new())),
            next_hold_generation: 0,
            auto_attach: None,
            discover: false,
            known_targets: BTreeMap::new(),
        }
    }
}

struct HeldInitialEvent {
    method: String,
    params: Value,
    tab_ref: String,
}

#[derive(Default)]
struct InitialEventHold {
    generation: u64,
    events: Vec<HeldInitialEvent>,
}

fn begin_initial_event_hold(connection: &mut BrowserCdpConnection, session_id: &str) -> u64 {
    connection.next_hold_generation = connection.next_hold_generation.wrapping_add(1);
    let generation = connection.next_hold_generation;
    connection
        .initial_event_holds
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .insert(
            session_id.to_string(),
            InitialEventHold {
                generation,
                events: Vec::new(),
            },
        );
    generation
}

fn initial_event_hold_generation(
    holds: &Arc<Mutex<HashMap<String, InitialEventHold>>>,
    session_id: &str,
) -> Option<u64> {
    holds
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .get(session_id)
        .map(|hold| hold.generation)
}

fn buffer_initial_event(
    holds: &Arc<Mutex<HashMap<String, InitialEventHold>>>,
    session_id: &str,
    method: &str,
    params: &Value,
    tab_ref: &str,
) -> bool {
    let mut holds = holds
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let Some(hold) = holds.get_mut(session_id) else {
        return false;
    };
    hold.events.push(HeldInitialEvent {
        method: method.to_string(),
        params: params.clone(),
        tab_ref: tab_ref.to_string(),
    });
    true
}

fn flush_initial_event_hold(
    holds: &Arc<Mutex<HashMap<String, InitialEventHold>>>,
    main_frame_ids: &Arc<Mutex<HashMap<String, String>>>,
    outbound: &mpsc::Sender<Message>,
    session_id: &str,
    generation: Option<u64>,
) {
    let events = {
        let mut holds = holds
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let matches_generation = holds
            .get(session_id)
            .is_some_and(|hold| generation.is_none_or(|generation| hold.generation == generation));
        if !matches_generation {
            return;
        }
        holds
            .remove(session_id)
            .map(|hold| hold.events)
            .unwrap_or_default()
    };
    for event in events {
        let main_frame_id = main_frame_ids
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(session_id)
            .cloned();
        let params = main_frame_id
            .as_deref()
            .map(|main_frame_id| replace_strings(&event.params, main_frame_id, &event.tab_ref))
            .unwrap_or(event.params);
        let notification = json!({
            "method": event.method,
            "params": params,
            "sessionId": session_id,
        });
        let _ = outbound.try_send(Message::Text(notification.to_string().into()));
    }
}

fn schedule_initial_event_hold_flush(
    holds: Arc<Mutex<HashMap<String, InitialEventHold>>>,
    main_frame_ids: Arc<Mutex<HashMap<String, String>>>,
    outbound: mpsc::Sender<Message>,
    session_id: String,
    generation: u64,
) {
    tokio::spawn(async move {
        tokio::time::sleep(INITIAL_CDP_EVENT_HOLD).await;
        flush_initial_event_hold(
            &holds,
            &main_frame_ids,
            &outbound,
            &session_id,
            Some(generation),
        );
    });
}

fn clear_initial_event_hold(
    holds: &Arc<Mutex<HashMap<String, InitialEventHold>>>,
    session_id: &str,
) {
    holds
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .remove(session_id);
}

fn execution_context_cache_key(value: &Value) -> Option<String> {
    match value {
        Value::String(key) => Some(key.clone()),
        Value::Number(key) => Some(key.to_string()),
        _ => None,
    }
}

fn remember_default_execution_context(lease_ref: &str, method: &str, params: &Value) {
    let mut cache = DEFAULT_EXECUTION_CONTEXTS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    match method {
        "Runtime.executionContextCreated" => {
            let context = params.get("context");
            let aux_data = context.and_then(|context| context.get("auxData"));
            let is_default = aux_data
                .and_then(|aux_data| aux_data.get("isDefault"))
                .and_then(Value::as_bool)
                == Some(true)
                || aux_data
                    .and_then(|aux_data| aux_data.get("type"))
                    .and_then(Value::as_str)
                    == Some("default");
            if !is_default {
                return;
            }
            let Some(key) = context
                .and_then(|context| context.get("id"))
                .or_else(|| context.and_then(|context| context.get("uniqueId")))
                .and_then(execution_context_cache_key)
            else {
                return;
            };
            let frame_id = aux_data
                .and_then(|aux_data| aux_data.get("frameId"))
                .and_then(Value::as_str);
            let contexts = cache.entry(lease_ref.to_string()).or_default();
            if let Some(frame_id) = frame_id {
                contexts.retain(|_, existing| {
                    existing
                        .pointer("/context/auxData/frameId")
                        .and_then(Value::as_str)
                        != Some(frame_id)
                });
            }
            contexts.insert(key, params.clone());
        }
        "Runtime.executionContextDestroyed" => {
            let Some(key) = params
                .get("executionContextId")
                .and_then(execution_context_cache_key)
            else {
                return;
            };
            let empty = {
                let Some(contexts) = cache.get_mut(lease_ref) else {
                    return;
                };
                contexts.remove(&key);
                contexts.is_empty()
            };
            if empty {
                cache.remove(lease_ref);
            }
        }
        "Runtime.executionContextsCleared" => {
            cache.remove(lease_ref);
        }
        _ => {}
    }
}

fn take_replay_contexts(
    connection: &mut BrowserCdpConnection,
    session_id: &str,
) -> Option<Vec<Value>> {
    if !connection.context_replay_sessions.remove(session_id) {
        return None;
    }
    let lease_ref = connection.attached.get(session_id)?.lease_ref.clone();
    let cache = DEFAULT_EXECUTION_CONTEXTS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let contexts = cache.get(&lease_ref)?;
    (!contexts.is_empty()).then(|| contexts.values().cloned().collect())
}

fn forget_default_execution_contexts(lease_ref: &str) {
    DEFAULT_EXECUTION_CONTEXTS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .remove(lease_ref);
}

struct ParsedBrowserCommand {
    id: Value,
    method: String,
    params: Value,
    session_id: Option<String>,
}

fn parse_browser_command(bytes: &[u8]) -> Result<ParsedBrowserCommand, Value> {
    let value: Value = serde_json::from_slice(bytes)
        .map_err(|_| cdp_error_value(Value::Null, -32700, "Parse error", None))?;
    let Some(object) = value.as_object() else {
        return Err(cdp_error_value(
            Value::Null,
            -32600,
            "Invalid request",
            None,
        ));
    };
    let id = object.get("id").cloned().unwrap_or(Value::Null);
    if id.is_null() {
        return Err(cdp_error_value(
            id,
            -32600,
            "A CDP command id is required.",
            None,
        ));
    }
    let Some(method) = object.get("method").and_then(Value::as_str) else {
        return Err(cdp_error_value(
            id,
            -32600,
            "A CDP method is required.",
            None,
        ));
    };
    let session_id = object
        .get("sessionId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    Ok(ParsedBrowserCommand {
        id,
        method: method.to_string(),
        params: object.get("params").cloned().unwrap_or_else(|| json!({})),
        session_id,
    })
}

fn send_browser_command_response(
    outbound: &mpsc::Sender<Message>,
    mut response: Value,
    session_id: Option<&str>,
) {
    if let (Some(session_id), Some(object)) = (session_id, response.as_object_mut()) {
        object
            .entry("sessionId".to_string())
            .or_insert_with(|| Value::String(session_id.to_string()));
    }
    let _ = outbound.try_send(Message::Text(response.to_string().into()));
}

fn send_browser_command_result(
    outbound: &mpsc::Sender<Message>,
    method: &str,
    response: Value,
    mut notifications: Vec<Value>,
    session_id: Option<&str>,
) {
    let notifications_precede_response = notifications_precede_response(method, &response);
    if notifications_precede_response {
        for notification in &mut notifications {
            send_browser_command_notification(outbound, notification, session_id);
        }
    }
    send_browser_command_response(outbound, response, session_id);
    if notifications_precede_response {
        return;
    }
    for mut notification in notifications {
        send_browser_command_notification(outbound, &mut notification, session_id);
    }
}

fn send_browser_command_notification(
    outbound: &mpsc::Sender<Message>,
    notification: &mut Value,
    session_id: Option<&str>,
) {
    if let (Some(session_id), Some(object)) = (session_id, notification.as_object_mut()) {
        object
            .entry("sessionId".to_string())
            .or_insert_with(|| Value::String(session_id.to_string()));
    }
    let _ = outbound.try_send(Message::Text(notification.to_string().into()));
}

fn main_frame_id_from_frame_tree(result: &Value) -> Option<String> {
    result
        .pointer("/frameTree/frame/id")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

fn replace_strings(value: &Value, from: &str, to: &str) -> Value {
    match value {
        Value::String(current) if current == from => Value::String(to.to_string()),
        Value::Array(items) => Value::Array(
            items
                .iter()
                .map(|item| replace_strings(item, from, to))
                .collect(),
        ),
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(key, item)| (key.clone(), replace_strings(item, from, to)))
                .collect(),
        ),
        other => other.clone(),
    }
}

fn replace_frame_id_fields(value: &Value, from: &str, to: &str) -> Value {
    match value {
        Value::Array(items) => Value::Array(
            items
                .iter()
                .map(|item| replace_frame_id_fields(item, from, to))
                .collect(),
        ),
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(key, item)| {
                    let next = if (key == "frameId" || key == "parentFrameId")
                        && item.as_str() == Some(from)
                    {
                        Value::String(to.to_string())
                    } else {
                        replace_frame_id_fields(item, from, to)
                    };
                    (key.clone(), next)
                })
                .collect(),
        ),
        other => other.clone(),
    }
}

fn download_sources(
    state: &AppState,
    connection: &BrowserCdpConnection,
    browser_context_id: Option<&str>,
    request_session_id: Option<&str>,
) -> Vec<(String, u64)> {
    let request_source_ref = request_session_id
        .and_then(|session_id| connection.attached.get(session_id))
        .map(|lease| lease.source_ref.as_str());
    let attached_source_ref = connection
        .attached
        .values()
        .next()
        .map(|lease| lease.source_ref.as_str());
    let default_source_ref = state.browser_control.default_browser_context_id();
    select_download_sources(
        state.browser_control.list_sources(),
        browser_context_id,
        request_source_ref,
        attached_source_ref,
        default_source_ref.as_deref(),
    )
}

fn select_download_sources(
    sources: Vec<EmbeddedBrowserSource>,
    browser_context_id: Option<&str>,
    request_source_ref: Option<&str>,
    attached_source_ref: Option<&str>,
    default_source_ref: Option<&str>,
) -> Vec<(String, u64)> {
    let source_ref = browser_context_id
        .or(request_source_ref)
        .or(attached_source_ref)
        .or(default_source_ref);
    sources
        .into_iter()
        .filter(|source| source_ref.map_or(true, |selected| source.source_ref == selected))
        .map(|source| (source.source_ref, source.generation))
        .collect()
}

pub(crate) fn is_path(path: &str) -> bool {
    path == "/json/version"
        || path == "/json/list"
        || path == "/json/protocol"
        || path == "/json/new"
        || path.starts_with("/json/close/")
        || path.starts_with("/devtools/page/")
        || path.starts_with("/devtools/browser/")
}

pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route("/json/version", get(json_version))
        .route("/json/version/", get(json_version))
        .route("/json/list", get(json_list))
        .route("/json/list/", get(json_list))
        .route("/json/protocol", get(json_protocol))
        .route("/json/protocol/", get(json_protocol))
        .route("/json/new", get(json_new).put(json_new))
        .route("/json/close/{tab_ref}", get(json_close))
        .route("/devtools/page/{tab_ref}", get(devtools_page))
        .route("/devtools/browser/{browser_ref}", get(devtools_browser))
}

async fn json_version(State(state): State<AppState>, headers: HeaderMap, uri: Uri) -> Response {
    let auth = match authenticate(&state, &headers, &uri) {
        Ok(auth) => auth,
        Err(response) => return response,
    };
    let identity = state
        .browser_control
        .browser_cdp_identity(Some(&auth.session_ref));
    Json(json!({
        "Browser": identity
            .as_ref()
            .map(|identity| format!("Chrome/{}", identity.chrome_version))
            .unwrap_or_else(|| "TaskHandoff/EmbeddedBrowser".to_string()),
        "Protocol-Version": EMBEDDED_BROWSER_TARGET_CDP_PROTOCOL_VERSION,
        "User-Agent": identity
            .as_ref()
            .map(|identity| identity.user_agent.clone())
            .unwrap_or_else(|| "TaskHandoff embedded Chromium".to_string()),
        "V8-Version": identity
            .as_ref()
            .map(|identity| identity.v8_version.clone())
            .unwrap_or_else(|| "electron".to_string()),
        "WebKit-Version": identity
            .as_ref()
            .map(|identity| identity.webkit_version.clone())
            .unwrap_or_else(|| "electron".to_string()),
        "webSocketDebuggerUrl": format!(
            "{}/devtools/browser/{}?token={}",
            websocket_origin(&state),
            percent_encoding::utf8_percent_encode(
                &state.browser_control.registry_epoch(),
                percent_encoding::NON_ALPHANUMERIC,
            ),
            percent_encoding::utf8_percent_encode(&auth.token, percent_encoding::NON_ALPHANUMERIC),
        ),
    }))
    .into_response()
}

async fn json_protocol() -> Json<Value> {
    Json(embedded_browser_cdp_protocol_document())
}

async fn json_list(State(state): State<AppState>, headers: HeaderMap, uri: Uri) -> Response {
    let auth = match authenticate(&state, &headers, &uri) {
        Ok(auth) => auth,
        Err(response) => return response,
    };
    let pages = state.browser_control.all_pages();
    Json(Value::Array(
        pages
            .into_iter()
            .map(|page| target_object(&state, &page, &auth.token))
            .collect(),
    ))
    .into_response()
}

async fn json_new(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
    Query(query): Query<NewTargetQuery>,
) -> Response {
    let auth = match authenticate(&state, &headers, &uri) {
        Ok(auth) => auth,
        Err(response) => return response,
    };
    let url = query.url.unwrap_or_else(|| "about:blank".to_string());
    if !browser_url_allowed(&url) {
        return cdp_error(
            StatusCode::BAD_REQUEST,
            "BROWSER_OPERATION_UNSUPPORTED",
            "Only http, https, and about:blank browser URLs are supported.",
        );
    }
    let requester_control_plane_id = state
        .ai_sessions
        .get(&auth.session_ref)
        .and_then(|session| session.last_message_control_plane_id);
    let creation = match state.browser_control.request_creation_with_context(
        &auth.session_ref,
        &url,
        None,
        None,
        requester_control_plane_id.as_deref(),
    ) {
        Ok(creation) => creation,
        Err(error) => return browser_error(error),
    };
    crate::browser_control_routes::publish_browser_events(&state);
    if let Err(error) =
        crate::browser_control_routes::dispatch_claimed_creations(&state, &creation.creation_ref)
            .await
    {
        return browser_error(error);
    }
    let creation = match state
        .browser_control
        .wait_for_creation(&auth.session_ref, &creation.creation_ref, CREATION_WAIT)
        .await
    {
        Ok(creation) => creation,
        Err(error) => return browser_error(error),
    };
    match creation.state {
        EmbeddedBrowserCreationStatus::Ready => {
            let page = creation
                .tab_ref
                .as_deref()
                .and_then(|tab_ref| state.browser_control.page(tab_ref).ok());
            let Some(page) = page else {
                return cdp_error(
                    StatusCode::CONFLICT,
                    "BROWSER_TAB_NOT_FOUND",
                    "The created browser tab is no longer available.",
                );
            };
            Json(target_object(&state, &page, &auth.token)).into_response()
        }
        EmbeddedBrowserCreationStatus::Pending
        | EmbeddedBrowserCreationStatus::Claimed
        | EmbeddedBrowserCreationStatus::Creating => (
            StatusCode::ACCEPTED,
            Json(json!({
                "creationRef": creation.creation_ref,
                "state": creation.state,
                "requestedUrl": creation.requested_url,
                "expiresAt": creation.expires_at,
            })),
        )
            .into_response(),
        EmbeddedBrowserCreationStatus::Declined => cdp_error(
            StatusCode::CONFLICT,
            "BROWSER_CREATION_DECLINED",
            "The browser page creation request was declined.",
        ),
        EmbeddedBrowserCreationStatus::Expired => cdp_error(
            StatusCode::REQUEST_TIMEOUT,
            "BROWSER_CREATION_EXPIRED",
            "The browser page creation request expired.",
        ),
        EmbeddedBrowserCreationStatus::Failed => cdp_error(
            StatusCode::CONFLICT,
            "BROWSER_CREATION_FAILED",
            "The browser page creation request failed on the desktop.",
        ),
    }
}

async fn json_close(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
    Path(tab_ref): Path<String>,
) -> Response {
    if let Err(response) = authenticate(&state, &headers, &uri) {
        return response;
    }
    let page = match state.browser_control.page(&tab_ref) {
        Ok(page) => page,
        Err(error) => return browser_error(error),
    };
    let result = state
        .browser_control_relay
        .tabs_close(EmbeddedBrowserTabsCloseParams {
            source_ref: page.source_ref.clone(),
            generation: page.generation,
            tab_ref: page.tab_ref.clone(),
        })
        .await;
    if let Err(error) = result {
        return browser_error(error);
    }
    state
        .browser_control
        .invalidate_leases_for_tab(&page.tab_ref);
    crate::browser_control_routes::publish_browser_events(&state);
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
        "Target is closing",
    )
        .into_response()
}

async fn devtools_page(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
    Path(tab_ref): Path<String>,
    websocket: WebSocketUpgrade,
) -> Response {
    let auth = match authenticate(&state, &headers, &uri) {
        Ok(auth) => auth,
        Err(response) => return response,
    };
    let page = match state.browser_control.page(&tab_ref) {
        Ok(page) => page,
        Err(error) => return browser_error(error),
    };
    let holder_ref = format!("cdp_page_{}", uuid::Uuid::new_v4());
    let lease =
        match state
            .browser_control
            .attach_tab_for_holder(&auth.session_ref, &tab_ref, &holder_ref)
        {
            Ok(lease) => lease,
            Err(error) => return browser_error(error),
        };
    let target = match state
        .browser_control
        .lease_command_target(&auth.session_ref, &lease.lease_ref)
    {
        Ok(target) => target,
        Err(error) => {
            release_lease_holder(
                &state,
                &auth.session_ref,
                &holder_ref,
                &lease,
                "page.attach.failed",
            )
            .await;
            return browser_error(error);
        }
    };
    let attach = EmbeddedBrowserTargetAttachParams {
        lease_ref: lease.lease_ref.clone(),
        tab_ref: lease.tab_ref.clone(),
        source_ref: lease.source_ref.clone(),
        generation: lease.generation,
        page_host: target.page.page_host,
        profile: state.browser_control.page_profile().to_string(),
    };
    if let Err(error) = state.browser_control_relay.target_attach(attach).await {
        if release_lease_holder(
            &state,
            &auth.session_ref,
            &holder_ref,
            &lease,
            "page.attach.failed",
        )
        .await
        {
            crate::browser_control_routes::publish_browser_events(&state);
        }
        return browser_error(error);
    }
    let main_frame_id = prefetch_main_frame_id(&state, &lease).await;
    crate::browser_control_routes::publish_browser_events(&state);
    websocket
        .on_upgrade(move |socket| async move {
            handle_page_socket(
                state,
                socket,
                auth,
                holder_ref,
                lease,
                page.tab_ref,
                main_frame_id,
            )
            .await;
        })
        .into_response()
}

async fn devtools_browser(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
    Path(browser_ref): Path<String>,
    websocket: WebSocketUpgrade,
) -> Response {
    let auth = match authenticate(&state, &headers, &uri) {
        Ok(auth) => auth,
        Err(response) => return response,
    };
    if browser_ref != state.browser_control.registry_epoch() {
        return cdp_error(
            StatusCode::CONFLICT,
            "BROWSER_SNAPSHOT_REQUIRED",
            "The browser target view changed. Reload /json/version.",
        );
    }
    websocket
        .on_upgrade(move |socket| async move {
            handle_browser_socket(state, socket, auth).await;
        })
        .into_response()
}

async fn handle_browser_socket(state: AppState, socket: WebSocket, auth: CdpRequestAuth) {
    let mut access = state.browser_control.access_changes();
    if state
        .browser_control
        .validate_cdp_token(&auth.token)
        .is_none()
    {
        return;
    }
    let session_ref = auth.session_ref;
    let (mut sink, mut stream) = socket.split();
    let (outbound, mut outbound_rx) = mpsc::channel::<Message>(WS_OUTBOUND_QUEUE);
    let writer = tokio::spawn(async move {
        while let Some(message) = outbound_rx.recv().await {
            if sink.send(message).await.is_err() {
                break;
            }
        }
    });
    let mut events = state.events.subscribe();
    let mut connection = BrowserCdpConnection::new(session_ref.clone(), outbound.clone());

    loop {
        tokio::select! {
            biased;
            _ = access.changed() => break,
            incoming = stream.next() => {
                let Some(Ok(message)) = incoming else { break; };
                match message {
                    Message::Text(text) => {
                        handle_browser_socket_message(&state, &mut connection, &outbound, text.as_bytes()).await;
                    }
                    Message::Binary(bytes) => {
                        handle_browser_socket_message(&state, &mut connection, &outbound, &bytes).await;
                    }
                    Message::Close(_) => break,
                    Message::Ping(_) | Message::Pong(_) => {}
                }
            }
            event = events.recv() => {
                let event = match event {
                    Ok(event) => event,
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                };
                if event.r#type == "browser.control.cdp-event" {
                    let Some(payload) = event.payload.as_object() else { continue; };
                    if payload.get("frameSessionRef").and_then(Value::as_str).is_some() {
                        continue;
                    }
                    let Some(lease_ref) = payload.get("leaseRef").and_then(Value::as_str) else { continue; };
                    let Some(method) = payload.get("method").and_then(Value::as_str) else { continue; };
                    let params = payload.get("params").cloned().unwrap_or_else(|| json!({}));
                    remember_default_execution_context(lease_ref, method, &params);
                    let sessions = connection
                        .attached
                        .iter()
                        .filter_map(|(session_id, lease)| {
                            (lease.lease_ref == lease_ref)
                                .then(|| (session_id.clone(), lease.tab_ref.clone()))
                        })
                        .collect::<Vec<_>>();
                    if sessions.is_empty() {
                        continue;
                    }
                    let mut send_failed = false;
                    for (session_id, tab_ref) in sessions {
                        if method == "Page.frameNavigated" {
                            let main_frame_id = params
                                .get("frame")
                                .and_then(Value::as_object)
                                .filter(|frame| frame.get("parentId").is_none())
                                .and_then(|frame| frame.get("id"))
                                .and_then(Value::as_str)
                                .map(str::to_string);
                            if let Some(main_frame_id) = main_frame_id {
                                connection
                                    .main_frame_ids
                                    .lock()
                                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                                    .insert(session_id.clone(), main_frame_id);
                            }
                        }
                        if buffer_initial_event(
                            &connection.initial_event_holds,
                            &session_id,
                            method,
                            &params,
                            &tab_ref,
                        ) {
                            continue;
                        }
                        let main_frame_id = connection
                            .main_frame_ids
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner())
                            .get(&session_id)
                            .cloned();
                        let params = main_frame_id
                            .as_deref()
                            .map(|main_frame_id| replace_strings(&params, main_frame_id, &tab_ref))
                            .unwrap_or_else(|| params.clone());
                        let notification = json!({
                            "method": method,
                            "params": params,
                            "sessionId": session_id,
                        });
                        if outbound.try_send(Message::Text(notification.to_string().into())).is_err() {
                            send_failed = true;
                            break;
                        }
                    }
                    if send_failed {
                        break;
                    }
                    continue;
                }
                if event.r#type == "browser.control.download-event" {
                    let Some(payload) = event.payload.as_object() else { continue; };
                    let Some(source_ref) = payload.get("sourceRef").and_then(Value::as_str) else { continue; };
                    let Some(generation) = payload.get("generation").and_then(Value::as_u64) else { continue; };
                    let Some(tab_ref) = payload.get("tabRef").and_then(Value::as_str) else { continue; };
                    if !connection.attached.values().any(|lease| {
                        lease.source_ref == source_ref
                            && lease.generation == generation
                            && lease.tab_ref == tab_ref
                    }) {
                        continue;
                    }
                    let Some(method) = payload.get("method").and_then(Value::as_str) else { continue; };
                    let mut params = payload.get("params").cloned().unwrap_or_else(|| json!({}));
                    if method == "Browser.downloadWillBegin" {
                        if let Some(object) = params.as_object_mut() {
                            object.insert("frameId".to_string(), json!(tab_ref));
                        }
                    }
                    let notification = json!({ "method": method, "params": params });
                    if outbound.try_send(Message::Text(notification.to_string().into())).is_err() {
                        break;
                    }
                    continue;
                }
                prune_stale_browser_attachments(&state, &mut connection, &outbound);
                let wait_for_debugger = connection
                    .auto_attach
                    .as_ref()
                    .is_some_and(|auto_attach| auto_attach.wait_for_debugger_on_start);
                match auto_attach_new_targets(&state, &mut connection, wait_for_debugger).await {
                    Ok(notifications) => {
                        for notification in notifications {
                            if outbound
                                .try_send(Message::Text(notification.to_string().into()))
                                .is_err()
                            {
                                break;
                            }
                        }
                    }
                    Err(error) => {
                        tracing::warn!(?error, "failed to auto-attach a browser target");
                    }
                }
                if connection.discover {
                    emit_discovery_changes(&state, &mut connection, &outbound);
                }
            }
        }
    }

    drop(outbound);
    let _ = tokio::time::timeout(Duration::from_secs(1), writer).await;
    cleanup_browser_attachments(&state, &mut connection).await;
    tracing::debug!("CDP browser websocket closed");
}

async fn handle_browser_socket_message(
    state: &AppState,
    connection: &mut BrowserCdpConnection,
    outbound: &mpsc::Sender<Message>,
    bytes: &[u8],
) {
    let command = match parse_browser_command(bytes) {
        Ok(command) => command,
        Err(error) => {
            let _ = outbound.try_send(Message::Text(error.to_string().into()));
            return;
        }
    };
    if let Some(session_id) = command.session_id.clone() {
        let page_session = connection.attached.contains_key(&session_id);
        let browser_session = connection.browser_sessions.contains(&session_id);
        if !page_session && !browser_session {
            let response = cdp_error_value(
                command.id,
                -32001,
                "The browser target session is unknown or stale.",
                Some("BROWSER_LEASE_STALE"),
            );
            send_browser_command_response(outbound, response, Some(&session_id));
            return;
        }
        if command.method != "Target.setAutoAttach"
            && supports_embedded_browser_target_cdp_method(&command.method)
        {
            let ParsedBrowserCommand {
                id, method, params, ..
            } = command;
            let (response, notifications) = dispatch_browser_target_command(
                state,
                connection,
                &id,
                &method,
                params,
                Some(&session_id),
            )
            .await;
            send_browser_command_result(
                outbound,
                &method,
                response,
                notifications,
                Some(&session_id),
            );
            prune_stale_browser_attachments(state, connection, outbound);
            if connection.discover {
                emit_discovery_changes(state, connection, outbound);
            }
            return;
        }
        start_browser_session_command(state, connection, outbound, command, session_id);
        prune_stale_browser_attachments(state, connection, outbound);
        if connection.discover {
            emit_discovery_changes(state, connection, outbound);
        }
        return;
    }
    let id = command.id;
    let method = command.method;
    let params = command.params;
    let (response, notifications) =
        dispatch_browser_target_command(state, connection, &id, &method, params, None).await;
    send_browser_command_result(outbound, &method, response, notifications, None);
    prune_stale_browser_attachments(state, connection, outbound);
    if connection.discover {
        emit_discovery_changes(state, connection, outbound);
    }
}

fn notifications_precede_response(method: &str, response: &Value) -> bool {
    matches!(
        method,
        "Target.createTarget" | "Target.setAutoAttach" | "Target.setDiscoverTargets"
    ) && response.get("result").is_some()
}

fn start_browser_session_command(
    state: &AppState,
    connection: &mut BrowserCdpConnection,
    outbound: &mpsc::Sender<Message>,
    command: ParsedBrowserCommand,
    session_id: String,
) {
    let ParsedBrowserCommand {
        id, method, params, ..
    } = command;
    if method == "Target.setAutoAttach" {
        let params: EmbeddedBrowserTargetSetAutoAttachParams = match serde_json::from_value(params)
        {
            Ok(params) => params,
            Err(_) => {
                send_browser_command_response(
                    outbound,
                    invalid_browser_params(&id),
                    Some(&session_id),
                );
                return;
            }
        };
        if params.validate().is_err() {
            send_browser_command_response(outbound, invalid_browser_params(&id), Some(&session_id));
            return;
        }
        // The renderer-webview host has no descendant targets, but Chrome
        // clients configure page-session auto-attach during initialization.
        send_browser_command_response(
            outbound,
            json!({ "id": id, "result": {} }),
            Some(&session_id),
        );
        return;
    }
    if method.starts_with("Target.") {
        send_browser_command_response(
            outbound,
            unsupported_browser_method(
                &id,
                "Target methods cannot be nested inside a target session.",
            ),
            Some(&session_id),
        );
        return;
    }
    if assert_embedded_browser_cdp_method(&method).is_err() {
        send_browser_command_response(
            outbound,
            unsupported_browser_method(&id, "The CDP method is outside the embedded page profile."),
            Some(&session_id),
        );
        return;
    }
    if method == "Runtime.runIfWaitingForDebugger" {
        send_browser_command_response(
            outbound,
            json!({ "id": id, "result": {} }),
            Some(&session_id),
        );
        return;
    }
    let Some(lease) = connection.attached.get(&session_id).cloned() else {
        send_browser_command_response(
            outbound,
            cdp_error_value(
                id,
                -32001,
                "The browser target session is stale.",
                Some("BROWSER_LEASE_STALE"),
            ),
            Some(&session_id),
        );
        return;
    };
    if state
        .browser_control
        .lease_command_target(&connection.session_ref, &lease.lease_ref)
        .is_err()
    {
        connection.attached.remove(&session_id);
        connection.context_replay_sessions.remove(&session_id);
        clear_initial_event_hold(&connection.initial_event_holds, &session_id);
        connection
            .main_frame_ids
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(&session_id);
        send_browser_command_response(
            outbound,
            cdp_error_value(
                id,
                -32001,
                "The browser target session is stale.",
                Some("BROWSER_LEASE_STALE"),
            ),
            Some(&session_id),
        );
        let _ = outbound.try_send(Message::Text(
            detached_notification(&session_id, &lease.tab_ref)
                .to_string()
                .into(),
        ));
        return;
    }
    let replay_contexts = if method == "Runtime.enable" {
        take_replay_contexts(connection, &session_id)
    } else {
        None
    };
    let main_frame_id = connection
        .main_frame_ids
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .get(&session_id)
        .cloned();
    let params = main_frame_id
        .as_deref()
        .map(|main_frame_id| replace_frame_id_fields(&params, &lease.tab_ref, main_frame_id))
        .unwrap_or(params);
    let state = state.clone();
    let outbound = outbound.clone();
    let main_frame_ids = Arc::clone(&connection.main_frame_ids);
    let initial_event_holds = Arc::clone(&connection.initial_event_holds);
    let hold_generation = if method == "Page.getFrameTree" {
        initial_event_hold_generation(&initial_event_holds, &session_id)
    } else {
        None
    };
    tokio::spawn(async move {
        let command = EmbeddedBrowserCdpCommand {
            lease_ref: lease.lease_ref.clone(),
            method: method.clone(),
            params: Some(params),
            frame_session_ref: None,
            request_id: format!("cdpws_{}_{}", lease.lease_ref, uuid::Uuid::new_v4()),
            timeout_ms: EMBEDDED_BROWSER_REQUEST_TIMEOUT_MS,
        };
        let response = match state
            .browser_control_relay
            .cdp_send(
                &lease.source_ref,
                lease.generation,
                command,
                Duration::from_millis(EMBEDDED_BROWSER_REQUEST_TIMEOUT_MS),
            )
            .await
        {
            Ok(result) => {
                if method == "Page.getFrameTree" {
                    if let Some(main_frame_id) = main_frame_id_from_frame_tree(&result) {
                        main_frame_ids
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner())
                            .insert(session_id.clone(), main_frame_id);
                    }
                }
                let main_frame_id = main_frame_ids
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .get(&session_id)
                    .cloned();
                let result = main_frame_id
                    .as_deref()
                    .map(|main_frame_id| replace_strings(&result, main_frame_id, &lease.tab_ref))
                    .unwrap_or(result);
                json!({ "id": id, "result": result })
            }
            Err(error) => browser_error_value(id.clone(), &error),
        };
        send_browser_command_response(&outbound, response, Some(&session_id));
        if method == "Page.getFrameTree" {
            flush_initial_event_hold(
                &initial_event_holds,
                &main_frame_ids,
                &outbound,
                &session_id,
                hold_generation,
            );
        }
        if method == "Runtime.enable" {
            if let Some(contexts) = replay_contexts {
                for params in contexts {
                    if buffer_initial_event(
                        &initial_event_holds,
                        &session_id,
                        "Runtime.executionContextCreated",
                        &params,
                        &lease.tab_ref,
                    ) {
                        continue;
                    }
                    let main_frame_id = main_frame_ids
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner())
                        .get(&session_id)
                        .cloned();
                    let params = main_frame_id
                        .as_deref()
                        .map(|main_frame_id| {
                            replace_strings(&params, main_frame_id, &lease.tab_ref)
                        })
                        .unwrap_or(params);
                    let notification = json!({
                        "method": "Runtime.executionContextCreated",
                        "params": params,
                        "sessionId": session_id,
                    });
                    let _ = outbound.try_send(Message::Text(notification.to_string().into()));
                }
            }
        }
    });
}

async fn dispatch_browser_target_command(
    state: &AppState,
    connection: &mut BrowserCdpConnection,
    id: &Value,
    method: &str,
    params: Value,
    request_session_id: Option<&str>,
) -> (Value, Vec<Value>) {
    match method {
        "Browser.getVersion" => {
            let result = state
                .browser_control
                .browser_cdp_identity(Some(&connection.session_ref))
                .map(|identity| {
                    json!({
                        "protocolVersion": EMBEDDED_BROWSER_TARGET_CDP_PROTOCOL_VERSION,
                        "product": format!("Chrome/{}", identity.chrome_version),
                        "revision": format!("@{}", identity.chrome_version),
                        "userAgent": identity.user_agent,
                        "jsVersion": identity.v8_version,
                    })
                })
                .unwrap_or_else(|| {
                    json!({
                        "protocolVersion": EMBEDDED_BROWSER_TARGET_CDP_PROTOCOL_VERSION,
                        "product": "TaskHandoff/EmbeddedBrowser",
                        "revision": "@embedded",
                        "userAgent": "TaskHandoff embedded Chromium",
                        "jsVersion": "electron",
                    })
                });
            (json!({ "id": id, "result": result }), Vec::new())
        }
        "Browser.setDownloadBehavior" => {
            let params = match serde_json::from_value::<
                EmbeddedBrowserBrowserSetDownloadBehaviorParams,
            >(params)
            {
                Ok(params) => params,
                Err(_) => return (invalid_browser_params(id), Vec::new()),
            };
            let sources = download_sources(
                state,
                connection,
                params.browser_context_id.as_deref(),
                request_session_id,
            );
            if sources.is_empty() {
                return (
                    cdp_error_value(
                        id.clone(),
                        -32000,
                        "The browser context for downloads is unavailable.",
                        Some("BROWSER_SOURCE_NOT_FOUND"),
                    ),
                    Vec::new(),
                );
            }
            for (source_ref, generation) in sources {
                let configure = EmbeddedBrowserDownloadsConfigureParams {
                    source_ref,
                    generation,
                    behavior: params.behavior.clone(),
                    download_path: params.download_path.clone(),
                    events_enabled: params.events_enabled,
                    browser_context_id: params.browser_context_id.clone(),
                };
                if let Err(error) = state
                    .browser_control_relay
                    .downloads_configure(configure)
                    .await
                {
                    return (browser_error_value(id.clone(), &error), Vec::new());
                }
            }
            (json!({ "id": id, "result": {} }), Vec::new())
        }
        "Browser.cancelDownload" => {
            let params = match serde_json::from_value::<EmbeddedBrowserBrowserCancelDownloadParams>(
                params,
            ) {
                Ok(params) => params,
                Err(_) => return (invalid_browser_params(id), Vec::new()),
            };
            let sources = download_sources(
                state,
                connection,
                params.browser_context_id.as_deref(),
                request_session_id,
            );
            if sources.is_empty() {
                return (
                    cdp_error_value(
                        id.clone(),
                        -32000,
                        "The browser context for downloads is unavailable.",
                        Some("BROWSER_SOURCE_NOT_FOUND"),
                    ),
                    Vec::new(),
                );
            }
            let mut last_error = None;
            let mut cancelled = false;
            for (source_ref, generation) in sources {
                match state
                    .browser_control_relay
                    .downloads_cancel(EmbeddedBrowserDownloadsCancelParams {
                        source_ref,
                        generation,
                        guid: params.guid.clone(),
                        browser_context_id: params.browser_context_id.clone(),
                    })
                    .await
                {
                    Ok(_) => cancelled = true,
                    Err(error) => last_error = Some(error),
                }
            }
            if !cancelled {
                if let Some(error) = last_error {
                    return (browser_error_value(id.clone(), &error), Vec::new());
                }
            }
            (json!({ "id": id, "result": {} }), Vec::new())
        }
        "Storage.getCookies" | "Storage.setCookies" | "Storage.clearCookies" => {
            let browser_context_id = params
                .get("browserContextId")
                .and_then(Value::as_str)
                .map(str::to_string);
            let preferred = request_session_id
                .and_then(|session_id| connection.attached.get(session_id).cloned());
            let lease =
                storage_lease(state, connection, browser_context_id.as_deref(), preferred).await;
            let Some(lease) = lease else {
                let result = if method == "Storage.getCookies" {
                    json!({ "cookies": [] })
                } else {
                    json!({})
                };
                return (json!({ "id": id, "result": result }), Vec::new());
            };
            if method == "Storage.getCookies" {
                return match relay_storage_command(state, &lease, "Network.getCookies", json!({}))
                    .await
                {
                    Ok(result) => {
                        let cookies = result.get("cookies").cloned().unwrap_or_else(|| json!([]));
                        (
                            json!({ "id": id, "result": { "cookies": cookies } }),
                            Vec::new(),
                        )
                    }
                    Err(error) => (browser_error_value(id.clone(), &error), Vec::new()),
                };
            }
            if method == "Storage.clearCookies" {
                return match relay_storage_command(
                    state,
                    &lease,
                    "Network.clearBrowserCookies",
                    json!({}),
                )
                .await
                {
                    Ok(_) => (json!({ "id": id, "result": {} }), Vec::new()),
                    Err(error) => (browser_error_value(id.clone(), &error), Vec::new()),
                };
            }
            let cookies = params
                .get("cookies")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            for cookie in cookies {
                match relay_storage_command(state, &lease, "Network.setCookie", cookie).await {
                    Ok(result) if result.get("success").and_then(Value::as_bool) == Some(false) => {
                        return (
                            cdp_error_value(
                                id.clone(),
                                -32000,
                                "The browser rejected a cookie.",
                                Some("BROWSER_CDP_ERROR"),
                            ),
                            Vec::new(),
                        );
                    }
                    Ok(_) => {}
                    Err(error) => return (browser_error_value(id.clone(), &error), Vec::new()),
                }
            }
            (json!({ "id": id, "result": {} }), Vec::new())
        }
        "Target.attachToBrowserTarget" => {
            let session_id = mint_entity_id("bws");
            connection.browser_sessions.insert(session_id.clone());
            (
                json!({ "id": id, "result": { "sessionId": session_id } }),
                Vec::new(),
            )
        }
        "Schema.getDomains" => {
            let document = embedded_browser_cdp_protocol_document();
            let domains = document
                .get("domains")
                .cloned()
                .unwrap_or_else(|| Value::Array(Vec::new()));
            (
                json!({ "id": id, "result": { "domains": domains } }),
                Vec::new(),
            )
        }
        "Target.getTargets" => {
            let attached: HashSet<String> = connection
                .attached
                .values()
                .map(|lease| lease.tab_ref.clone())
                .collect();
            let result = EmbeddedBrowserTargetGetTargetsResult {
                target_infos: state.browser_control.target_infos_with_attached(&attached),
            };
            (json!({ "id": id, "result": result }), Vec::new())
        }
        "Target.getTargetInfo" => {
            let params: EmbeddedBrowserTargetGetTargetInfoParams =
                match serde_json::from_value(params) {
                    Ok(params) => params,
                    Err(_) => return (invalid_browser_params(id), Vec::new()),
                };
            let Some(target_id) = params.target_id else {
                if let Some(lease) =
                    request_session_id.and_then(|session_id| connection.attached.get(session_id))
                {
                    return match state
                        .browser_control
                        .target_info_with_attached(&lease.tab_ref, true)
                    {
                        Ok(target_info) => (
                            json!({
                                "id": id,
                                "result": EmbeddedBrowserTargetGetTargetInfoResult {
                                    target_info: EmbeddedBrowserCdpTargetInfo::Page(target_info),
                                },
                            }),
                            Vec::new(),
                        ),
                        Err(error) => (browser_error_value(id.clone(), &error), Vec::new()),
                    };
                }
                let target_info = EmbeddedBrowserCdpTargetInfo::Browser(
                    EmbeddedBrowserBrowserTargetInfo::from_browser_ref(
                        &state.browser_control.registry_epoch(),
                    ),
                );
                return (
                    json!({
                        "id": id,
                        "result": EmbeddedBrowserTargetGetTargetInfoResult { target_info },
                    }),
                    Vec::new(),
                );
            };
            let attached = connection
                .attached
                .values()
                .any(|lease| lease.tab_ref == target_id);
            match state
                .browser_control
                .target_info_with_attached(&target_id, attached)
            {
                Ok(target_info) => (
                    json!({
                        "id": id,
                        "result": EmbeddedBrowserTargetGetTargetInfoResult {
                            target_info: EmbeddedBrowserCdpTargetInfo::Page(target_info),
                        },
                    }),
                    Vec::new(),
                ),
                Err(error) => (browser_error_value(id.clone(), &error), Vec::new()),
            }
        }
        "Target.getBrowserContexts" => {
            let result = EmbeddedBrowserTargetGetBrowserContextsResult {
                browser_context_ids: state.browser_control.browser_context_ids(),
                default_browser_context_id: state.browser_control.default_browser_context_id(),
            };
            (json!({ "id": id, "result": result }), Vec::new())
        }
        "Target.setAutoAttach" => {
            let params: EmbeddedBrowserTargetSetAutoAttachParams =
                match serde_json::from_value(params) {
                    Ok(params) => params,
                    Err(_) => return (invalid_browser_params(id), Vec::new()),
                };
            if params.validate().is_err() {
                return (invalid_browser_params(id), Vec::new());
            }
            connection.auto_attach = params.auto_attach.then(|| BrowserAutoAttach {
                wait_for_debugger_on_start: params.wait_for_debugger_on_start,
                filter: params.filter,
            });
            if connection.auto_attach.is_none() {
                let notifications = detach_auto_attached_targets(state, connection).await;
                return (
                    json!({
                        "id": id,
                        "result": EmbeddedBrowserTargetSetAutoAttachResult {},
                    }),
                    notifications,
                );
            }
            let notifications = match auto_attach_new_targets(state, connection, false).await {
                Ok(notifications) => notifications,
                Err(error) => return (browser_error_value(id.clone(), &error), Vec::new()),
            };
            (
                json!({
                    "id": id,
                    "result": EmbeddedBrowserTargetSetAutoAttachResult {},
                }),
                notifications,
            )
        }
        "Target.attachToTarget" => {
            let params: EmbeddedBrowserTargetAttachToTargetParams =
                match serde_json::from_value(params) {
                    Ok(params) => params,
                    Err(_) => return (invalid_browser_params(id), Vec::new()),
                };
            if !params.flatten {
                return (
                    unsupported_browser_method(
                        id,
                        "Target.attachToTarget only supports flatten=true.",
                    ),
                    Vec::new(),
                );
            }
            let session_id =
                match attach_explicit_target_session(state, connection, &params.target_id).await {
                    Ok(session_id) => session_id,
                    Err(error) => return (browser_error_value(id.clone(), &error), Vec::new()),
                };
            (
                json!({
                    "id": id,
                    "result": EmbeddedBrowserTargetAttachToTargetResult {
                        session_id,
                    },
                }),
                Vec::new(),
            )
        }
        "Target.detachFromTarget" => {
            let params: EmbeddedBrowserTargetDetachFromTargetParams =
                match serde_json::from_value(params) {
                    Ok(params) => params,
                    Err(_) => return (invalid_browser_params(id), Vec::new()),
                };
            if params.validate().is_err() {
                return (invalid_browser_params(id), Vec::new());
            }
            if params
                .session_id
                .as_deref()
                .is_some_and(|session_id| connection.browser_sessions.remove(session_id))
            {
                return (
                    json!({
                        "id": id,
                        "result": EmbeddedBrowserTargetDetachFromTargetResult {},
                    }),
                    Vec::new(),
                );
            }
            let selected_session = if let Some(session_id) = params.session_id.as_deref() {
                connection
                    .attached
                    .remove(session_id)
                    .map(|lease| (session_id.to_string(), lease))
            } else {
                let target_id = params.target_id.as_deref().unwrap_or_default();
                let session_id = connection.attached.iter().find_map(|(session_id, lease)| {
                    (lease.tab_ref == target_id).then(|| session_id.clone())
                });
                session_id.and_then(|session_id| {
                    connection
                        .attached
                        .remove(&session_id)
                        .map(|lease| (session_id, lease))
                })
            };
            let Some((session_id, lease)) = selected_session else {
                return (
                    json!({
                        "id": id,
                        "result": EmbeddedBrowserTargetDetachFromTargetResult {},
                    }),
                    Vec::new(),
                );
            };
            if params
                .target_id
                .as_deref()
                .is_some_and(|target_id| target_id != lease.tab_ref)
            {
                connection.attached.insert(session_id, lease);
                return (
                    json!({
                        "id": id,
                        "result": EmbeddedBrowserTargetDetachFromTargetResult {},
                    }),
                    Vec::new(),
                );
            }
            connection.auto_attached_sessions.remove(&session_id);
            let mut release_lease =
                connection.target_sessions.get(&lease.tab_ref) == Some(&session_id);
            if release_lease {
                let replacement =
                    connection
                        .attached
                        .iter()
                        .find_map(|(candidate_id, candidate)| {
                            (candidate_id != &session_id && candidate.lease_ref == lease.lease_ref)
                                .then(|| candidate_id.clone())
                        });
                if let Some(replacement) = replacement {
                    connection
                        .target_sessions
                        .insert(lease.tab_ref.clone(), replacement);
                    release_lease = false;
                } else {
                    connection.target_sessions.remove(&lease.tab_ref);
                }
            }
            if release_lease {
                if release_lease_holder(
                    state,
                    &connection.session_ref,
                    &connection.holder_ref,
                    &lease,
                    "target-detached",
                )
                .await
                {
                    crate::browser_control_routes::publish_browser_events(state);
                }
            }
            let notification = Some(detached_notification(&session_id, &lease.tab_ref));
            (
                json!({
                    "id": id,
                    "result": EmbeddedBrowserTargetDetachFromTargetResult {},
                }),
                notification.into_iter().collect(),
            )
        }
        "Target.closeTarget" => {
            let params: EmbeddedBrowserTargetCloseTargetParams =
                match serde_json::from_value(params) {
                    Ok(params) => params,
                    Err(_) => return (invalid_browser_params(id), Vec::new()),
                };
            let page = match state.browser_control.page(&params.target_id) {
                Ok(page) => page,
                Err(error) => return (browser_error_value(id.clone(), &error), Vec::new()),
            };
            if let Err(error) = state
                .browser_control_relay
                .tabs_close(EmbeddedBrowserTabsCloseParams {
                    source_ref: page.source_ref.clone(),
                    generation: page.generation,
                    tab_ref: page.tab_ref.clone(),
                })
                .await
            {
                return (browser_error_value(id.clone(), &error), Vec::new());
            }
            state
                .browser_control
                .invalidate_leases_for_tab(&page.tab_ref);
            let mut notifications = Vec::new();
            let detached = connection
                .attached
                .iter()
                .filter(|(_, lease)| lease.tab_ref == page.tab_ref)
                .map(|(session_id, lease)| (session_id.clone(), lease.clone()))
                .collect::<Vec<_>>();
            for (session_id, lease) in detached {
                connection.attached.remove(&session_id);
                connection.context_replay_sessions.remove(&session_id);
                clear_initial_event_hold(&connection.initial_event_holds, &session_id);
                connection.auto_attached_sessions.remove(&session_id);
                connection
                    .main_frame_ids
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .remove(&session_id);
                if connection.target_sessions.get(&lease.tab_ref) == Some(&session_id) {
                    connection.target_sessions.remove(&lease.tab_ref);
                }
                state
                    .browser_control
                    .detach_lease(&connection.session_ref, &lease.lease_ref);
                if connection.discover {
                    notifications.push(detached_notification(&session_id, &lease.tab_ref));
                }
            }
            crate::browser_control_routes::publish_browser_events(state);
            (
                json!({
                    "id": id,
                    "result": EmbeddedBrowserTargetCloseTargetResult { success: true },
                }),
                notifications,
            )
        }
        "Target.createTarget" => {
            let params: EmbeddedBrowserTargetCreateTargetParams =
                match serde_json::from_value(params) {
                    Ok(params) => params,
                    Err(_) => return (invalid_browser_params(id), Vec::new()),
                };
            if !browser_url_allowed(&params.url) {
                return (
                    unsupported_browser_method(
                        id,
                        "Only http, https, and about:blank browser URLs are supported.",
                    ),
                    Vec::new(),
                );
            }
            let requester_control_plane_id = state
                .ai_sessions
                .get(&connection.session_ref)
                .and_then(|session| session.last_message_control_plane_id);
            let creation = match state.browser_control.request_creation_with_context(
                &connection.session_ref,
                &params.url,
                None,
                params.browser_context_id.as_deref(),
                requester_control_plane_id.as_deref(),
            ) {
                Ok(creation) => creation,
                Err(error) => return (browser_error_value(id.clone(), &error), Vec::new()),
            };
            crate::browser_control_routes::publish_browser_events(state);
            if let Err(error) = crate::browser_control_routes::dispatch_claimed_creations(
                state,
                &creation.creation_ref,
            )
            .await
            {
                return (browser_error_value(id.clone(), &error), Vec::new());
            }
            let creation = match state
                .browser_control
                .wait_for_creation(
                    &connection.session_ref,
                    &creation.creation_ref,
                    CREATION_WAIT,
                )
                .await
            {
                Ok(creation) => creation,
                Err(error) => return (browser_error_value(id.clone(), &error), Vec::new()),
            };
            match creation.state {
                EmbeddedBrowserCreationStatus::Ready => {
                    let Some(target_id) = creation.tab_ref.clone() else {
                        return (
                            cdp_error_value(
                                id.clone(),
                                -32000,
                                "The created browser target is no longer available.",
                                Some("BROWSER_TAB_NOT_FOUND"),
                            ),
                            Vec::new(),
                        );
                    };
                    let mut notifications = Vec::new();
                    if let Some(auto_attach) = connection.auto_attach.clone() {
                        let target_info = match state
                            .browser_control
                            .target_info_with_attached(&target_id, false)
                        {
                            Ok(target_info) => target_info,
                            Err(error) => {
                                return (browser_error_value(id.clone(), &error), Vec::new());
                            }
                        };
                        if target_matches_auto_attach_filter(
                            &target_info,
                            auto_attach.filter.as_deref(),
                        ) {
                            let session_id =
                                match ensure_target_session(state, connection, &target_id).await {
                                    Ok(session_id) => session_id,
                                    Err(error) => {
                                        return (
                                            browser_error_value(id.clone(), &error),
                                            Vec::new(),
                                        );
                                    }
                                };
                            let attached_info = match state
                                .browser_control
                                .target_info_with_attached(&target_id, true)
                            {
                                Ok(target_info) => target_info,
                                Err(error) => {
                                    return (browser_error_value(id.clone(), &error), Vec::new());
                                }
                            };
                            notifications.push(attached_notification(
                                &session_id,
                                &attached_info,
                                auto_attach.wait_for_debugger_on_start,
                            ));
                        }
                    }
                    (
                        json!({
                            "id": id,
                            "result": EmbeddedBrowserTargetCreateTargetResult { target_id },
                        }),
                        notifications,
                    )
                }
                EmbeddedBrowserCreationStatus::Pending => {
                    let data = json!({
                        "code": "BROWSER_CREATION_CONTEXT_REQUIRED",
                        "execution": "not-started",
                        "creationRef": creation.creation_ref,
                        "expiresAt": creation.expires_at,
                    });
                    (
                        cdp_error_value_with_data(
                            id.clone(),
                            -32000,
                            "No default browser creation context has been selected.",
                            Some("BROWSER_CREATION_CONTEXT_REQUIRED"),
                            Some(data),
                        ),
                        Vec::new(),
                    )
                }
                EmbeddedBrowserCreationStatus::Claimed
                | EmbeddedBrowserCreationStatus::Creating => {
                    let data = json!({
                        "code": "BROWSER_TIMEOUT",
                        "execution": "not-started",
                        "creationRef": creation.creation_ref,
                        "expiresAt": creation.expires_at,
                    });
                    (
                        cdp_error_value_with_data(
                            id.clone(),
                            -32000,
                            "The browser page is still being created.",
                            Some("BROWSER_TIMEOUT"),
                            Some(data),
                        ),
                        Vec::new(),
                    )
                }
                EmbeddedBrowserCreationStatus::Expired => (
                    cdp_error_value_with_data(
                        id.clone(),
                        -32000,
                        "The browser creation request expired.",
                        Some("BROWSER_CREATION_EXPIRED"),
                        Some(json!({
                            "code": "BROWSER_CREATION_EXPIRED",
                            "execution": "not-started",
                            "creationRef": creation.creation_ref,
                            "expiresAt": creation.expires_at,
                        })),
                    ),
                    Vec::new(),
                ),
                EmbeddedBrowserCreationStatus::Declined => (
                    cdp_error_value_with_data(
                        id.clone(),
                        -32000,
                        "The browser creation request was declined.",
                        Some("BROWSER_CREATION_DECLINED"),
                        Some(json!({
                            "code": "BROWSER_CREATION_DECLINED",
                            "execution": "not-started",
                            "creationRef": creation.creation_ref,
                            "expiresAt": creation.expires_at,
                        })),
                    ),
                    Vec::new(),
                ),
                EmbeddedBrowserCreationStatus::Failed => (
                    cdp_error_value_with_data(
                        id.clone(),
                        -32000,
                        "The browser page creation request failed.",
                        Some("BROWSER_CDP_ERROR"),
                        Some(json!({
                            "code": "BROWSER_CDP_ERROR",
                            "execution": "not-started",
                            "creationRef": creation.creation_ref,
                            "expiresAt": creation.expires_at,
                        })),
                    ),
                    Vec::new(),
                ),
            }
        }
        "Target.setDiscoverTargets" => {
            let params: EmbeddedBrowserTargetSetDiscoverTargetsParams =
                match serde_json::from_value(params) {
                    Ok(params) => params,
                    Err(_) => return (invalid_browser_params(id), Vec::new()),
                };
            connection.discover = params.discover;
            connection.known_targets.clear();
            let notifications = if params.discover {
                discovery_notifications(state, connection)
            } else {
                Vec::new()
            };
            (
                json!({
                    "id": id,
                    "result": EmbeddedBrowserTargetSetDiscoverTargetsResult {},
                }),
                notifications,
            )
        }
        _ => (
            unsupported_browser_method(id, "The Target method is not supported."),
            Vec::new(),
        ),
    }
}

async fn ensure_target_session(
    state: &AppState,
    connection: &mut BrowserCdpConnection,
    target_id: &str,
) -> Result<String, BrowserControlError> {
    if let Some(existing_session_id) = connection.target_sessions.get(target_id).cloned() {
        if let Some(existing_lease) = connection.attached.get(&existing_session_id) {
            if state
                .browser_control
                .lease_command_target(&connection.session_ref, &existing_lease.lease_ref)
                .is_ok()
            {
                return Ok(existing_session_id);
            }
        }
        connection.attached.remove(&existing_session_id);
        connection
            .context_replay_sessions
            .remove(&existing_session_id);
        clear_initial_event_hold(&connection.initial_event_holds, &existing_session_id);
        connection
            .main_frame_ids
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(&existing_session_id);
        connection.target_sessions.remove(target_id);
    }

    let page = state.browser_control.page(target_id)?;
    let existing_lease = state
        .browser_control
        .lease_for_session_tab(&connection.session_ref, &page.tab_ref);
    let lease = state.browser_control.attach_tab_for_holder(
        &connection.session_ref,
        &page.tab_ref,
        &connection.holder_ref,
    )?;
    let target = match state
        .browser_control
        .lease_command_target(&connection.session_ref, &lease.lease_ref)
    {
        Ok(target) => target,
        Err(error) => {
            release_lease_holder(
                state,
                &connection.session_ref,
                &connection.holder_ref,
                &lease,
                "target.attach.failed",
            )
            .await;
            return Err(error);
        }
    };
    if existing_lease.is_none() {
        let attach = EmbeddedBrowserTargetAttachParams {
            lease_ref: lease.lease_ref.clone(),
            tab_ref: lease.tab_ref.clone(),
            source_ref: lease.source_ref.clone(),
            generation: lease.generation,
            page_host: target.page.page_host,
            profile: state.browser_control.page_profile().to_string(),
        };
        if let Err(error) = state.browser_control_relay.target_attach(attach).await {
            if release_lease_holder(
                state,
                &connection.session_ref,
                &connection.holder_ref,
                &lease,
                "target.attach.failed",
            )
            .await
            {
                crate::browser_control_routes::publish_browser_events(state);
            }
            return Err(error);
        }
    }
    let session_id = mint_entity_id("tbs");
    connection
        .attached
        .insert(session_id.clone(), lease.clone());
    if existing_lease.is_some() {
        connection
            .context_replay_sessions
            .insert(session_id.clone());
    }
    connection
        .target_sessions
        .insert(lease.tab_ref.clone(), session_id.clone());
    connection
        .context_replay_sessions
        .insert(session_id.clone());
    let hold_generation = begin_initial_event_hold(connection, &session_id);
    // Register the session before prefetching the frame id. Chrome can emit the
    // default Runtime execution context as soon as the target attaches, so a
    // second CDP connection that attaches while another is prefetching would
    // otherwise lose that event and Playwright could never resolve the page.
    let main_frame_id = prefetch_main_frame_id(state, &lease).await;
    if let Some(main_frame_id) = main_frame_id {
        connection
            .main_frame_ids
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(session_id.clone(), main_frame_id);
    }
    schedule_initial_event_hold_flush(
        Arc::clone(&connection.initial_event_holds),
        Arc::clone(&connection.main_frame_ids),
        connection.outbound.clone(),
        session_id.clone(),
        hold_generation,
    );
    crate::browser_control_routes::publish_browser_events(state);
    Ok(session_id)
}

async fn attach_explicit_target_session(
    state: &AppState,
    connection: &mut BrowserCdpConnection,
    target_id: &str,
) -> Result<String, BrowserControlError> {
    if let Some(primary_id) = connection.target_sessions.get(target_id).cloned() {
        if let Some(primary) = connection.attached.get(&primary_id).cloned() {
            if state
                .browser_control
                .lease_command_target(&connection.session_ref, &primary.lease_ref)
                .is_ok()
            {
                let primary_main_frame_id = connection
                    .main_frame_ids
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .get(&primary_id)
                    .cloned();
                let session_id = mint_entity_id("tbs");
                connection.attached.insert(session_id.clone(), primary);
                if let Some(main_frame_id) = primary_main_frame_id {
                    connection
                        .main_frame_ids
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner())
                        .insert(session_id.clone(), main_frame_id);
                }
                let hold_generation = begin_initial_event_hold(connection, &session_id);
                schedule_initial_event_hold_flush(
                    Arc::clone(&connection.initial_event_holds),
                    Arc::clone(&connection.main_frame_ids),
                    connection.outbound.clone(),
                    session_id.clone(),
                    hold_generation,
                );
                return Ok(session_id);
            }
        }
        connection.attached.remove(&primary_id);
        connection.context_replay_sessions.remove(&primary_id);
        clear_initial_event_hold(&connection.initial_event_holds, &primary_id);
        connection
            .main_frame_ids
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(&primary_id);
        connection.target_sessions.remove(target_id);
    }
    ensure_target_session(state, connection, target_id).await
}

async fn storage_lease(
    state: &AppState,
    connection: &mut BrowserCdpConnection,
    browser_context_id: Option<&str>,
    preferred: Option<EmbeddedBrowserLease>,
) -> Option<EmbeddedBrowserLease> {
    let matches = |lease: &EmbeddedBrowserLease| {
        browser_context_id.is_none_or(|context_id| lease.source_ref == context_id)
    };
    if let Some(lease) = preferred.filter(matches) {
        return Some(lease);
    }
    if let Some(lease) = connection.attached.values().find(|lease| matches(lease)) {
        return Some(lease.clone());
    }
    let page =
        state.browser_control.all_pages().into_iter().find(|page| {
            browser_context_id.is_none_or(|context_id| page.source_ref == context_id)
        })?;
    let session_id = ensure_target_session(state, connection, &page.tab_ref)
        .await
        .ok()?;
    connection.attached.get(&session_id).cloned()
}

async fn relay_storage_command(
    state: &AppState,
    lease: &EmbeddedBrowserLease,
    method: &str,
    params: Value,
) -> Result<Value, BrowserControlError> {
    let command = EmbeddedBrowserCdpCommand {
        lease_ref: lease.lease_ref.clone(),
        method: method.to_string(),
        params: Some(params),
        frame_session_ref: None,
        request_id: format!("browserws_{}_{}", lease.lease_ref, uuid::Uuid::new_v4()),
        timeout_ms: EMBEDDED_BROWSER_REQUEST_TIMEOUT_MS,
    };
    state
        .browser_control_relay
        .cdp_send(
            &lease.source_ref,
            lease.generation,
            command,
            Duration::from_millis(EMBEDDED_BROWSER_REQUEST_TIMEOUT_MS),
        )
        .await
}

// Playwright enables Runtime immediately after Target.attachedToTarget. Chrome can
// emit Runtime.executionContextCreated before the client's Page.getFrameTree response
// arrives, so learn the real main-frame id before exposing the session. Otherwise the
// event escapes with Chrome's internal frame id and Playwright never resolves the
// page's main execution context.
async fn prefetch_main_frame_id(state: &AppState, lease: &EmbeddedBrowserLease) -> Option<String> {
    let command = EmbeddedBrowserCdpCommand {
        lease_ref: lease.lease_ref.clone(),
        method: "Page.getFrameTree".to_string(),
        params: Some(json!({})),
        frame_session_ref: None,
        request_id: format!("browserws_{}_{}", lease.lease_ref, uuid::Uuid::new_v4()),
        timeout_ms: EMBEDDED_BROWSER_REQUEST_TIMEOUT_MS,
    };
    state
        .browser_control_relay
        .cdp_send(
            &lease.source_ref,
            lease.generation,
            command,
            Duration::from_millis(EMBEDDED_BROWSER_REQUEST_TIMEOUT_MS),
        )
        .await
        .ok()
        .and_then(|result| main_frame_id_from_frame_tree(&result))
}

async fn auto_attach_new_targets(
    state: &AppState,
    connection: &mut BrowserCdpConnection,
    waiting_for_debugger: bool,
) -> Result<Vec<Value>, BrowserControlError> {
    let Some(auto_attach) = connection.auto_attach.clone() else {
        return Ok(Vec::new());
    };
    let mut notifications = Vec::new();
    for page in state.browser_control.all_pages() {
        if connection.target_sessions.contains_key(&page.tab_ref) {
            continue;
        }
        let target_info = EmbeddedBrowserTargetInfo::from_page(&page, false);
        if !target_matches_auto_attach_filter(&target_info, auto_attach.filter.as_deref()) {
            continue;
        }
        let session_id = ensure_target_session(state, connection, &page.tab_ref).await?;
        connection.auto_attached_sessions.insert(session_id.clone());
        notifications.push(attached_notification(
            &session_id,
            &EmbeddedBrowserTargetInfo::from_page(&page, true),
            waiting_for_debugger,
        ));
    }
    Ok(notifications)
}

async fn detach_auto_attached_targets(
    state: &AppState,
    connection: &mut BrowserCdpConnection,
) -> Vec<Value> {
    let session_ids = connection
        .auto_attached_sessions
        .drain()
        .collect::<Vec<_>>();
    let mut notifications = Vec::new();
    for session_id in session_ids {
        let Some(lease) = connection.attached.remove(&session_id) else {
            continue;
        };
        connection.context_replay_sessions.remove(&session_id);
        clear_initial_event_hold(&connection.initial_event_holds, &session_id);
        connection
            .main_frame_ids
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(&session_id);
        if connection.target_sessions.get(&lease.tab_ref) == Some(&session_id) {
            let replacement = connection
                .attached
                .iter()
                .find_map(|(candidate_id, candidate)| {
                    (candidate_id != &session_id && candidate.lease_ref == lease.lease_ref)
                        .then(|| candidate_id.clone())
                });
            if let Some(replacement) = replacement {
                connection
                    .target_sessions
                    .insert(lease.tab_ref.clone(), replacement);
            } else {
                connection.target_sessions.remove(&lease.tab_ref);
            }
        }
        notifications.push(detached_notification(&session_id, &lease.tab_ref));
        if !connection
            .attached
            .values()
            .any(|candidate| candidate.lease_ref == lease.lease_ref)
        {
            release_lease_holder(
                state,
                &connection.session_ref,
                &connection.holder_ref,
                &lease,
                "target-auto-detached",
            )
            .await;
        }
    }
    notifications
}

fn target_matches_auto_attach_filter(
    target: &EmbeddedBrowserTargetInfo,
    filter: Option<&[EmbeddedBrowserTargetFilter]>,
) -> bool {
    let Some(filter) = filter else {
        return true;
    };
    if filter.is_empty() {
        return true;
    }
    for entry in filter {
        if entry
            .target_type
            .as_deref()
            .is_some_and(|target_type| target_type != target.target_type)
        {
            continue;
        }
        return entry.exclude != Some(true);
    }
    false
}

fn attached_notification(
    session_id: &str,
    target_info: &EmbeddedBrowserTargetInfo,
    waiting_for_debugger: bool,
) -> Value {
    json!({
        "method": "Target.attachedToTarget",
        "params": {
            "sessionId": session_id,
            "targetInfo": target_info,
            "waitingForDebugger": waiting_for_debugger,
        },
    })
}

fn emit_discovery_changes(
    state: &AppState,
    connection: &mut BrowserCdpConnection,
    outbound: &mpsc::Sender<Message>,
) {
    for notification in discovery_notifications(state, connection) {
        let _ = outbound.try_send(Message::Text(notification.to_string().into()));
    }
}

fn discovery_notifications(state: &AppState, connection: &mut BrowserCdpConnection) -> Vec<Value> {
    if !connection.discover {
        return Vec::new();
    }
    let attached: HashSet<String> = connection
        .attached
        .values()
        .map(|lease| lease.tab_ref.clone())
        .collect();
    let current = state
        .browser_control
        .target_infos_with_attached(&attached)
        .into_iter()
        .map(|target| (target.target_id.clone(), target))
        .collect::<BTreeMap<_, _>>();
    let mut notifications = Vec::new();
    for (target_id, target_info) in &current {
        match connection.known_targets.get(target_id) {
            None => notifications.push(json!({
                "method": "Target.targetCreated",
                "params": { "targetInfo": target_info },
            })),
            Some(previous) if previous != target_info => notifications.push(json!({
                "method": "Target.targetInfoChanged",
                "params": { "targetInfo": target_info },
            })),
            Some(_) => {}
        }
    }
    for target_id in connection.known_targets.keys() {
        if !current.contains_key(target_id) {
            notifications.push(json!({
                "method": "Target.targetDestroyed",
                "params": { "targetId": target_id },
            }));
        }
    }
    connection.known_targets = current;
    notifications
}

async fn handle_page_socket(
    state: AppState,
    socket: WebSocket,
    auth: CdpRequestAuth,
    holder_ref: String,
    lease: controlled_instance_protocol::EmbeddedBrowserLease,
    tab_ref: String,
    main_frame_id: Option<String>,
) {
    let mut access = state.browser_control.access_changes();
    if state
        .browser_control
        .validate_cdp_token(&auth.token)
        .is_none()
    {
        return;
    }
    let session_ref = auth.session_ref;
    let (mut sink, mut stream) = socket.split();
    let (outbound, mut outbound_rx) = mpsc::channel::<Message>(WS_OUTBOUND_QUEUE);
    let writer = tokio::spawn(async move {
        while let Some(message) = outbound_rx.recv().await {
            if sink.send(message).await.is_err() {
                break;
            }
        }
    });
    let mut events = state.events.subscribe();
    let main_frame_id: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(main_frame_id));

    loop {
        tokio::select! {
            biased;
            _ = access.changed() => break,
            incoming = stream.next() => {
                let Some(Ok(message)) = incoming else { break; };
                match message {
                    Message::Text(text) => handle_page_socket_message(&state, &session_ref, &lease, &main_frame_id, &outbound, text.as_bytes()),
                    Message::Binary(bytes) => handle_page_socket_message(&state, &session_ref, &lease, &main_frame_id, &outbound, &bytes),
                    Message::Close(_) => break,
                    Message::Ping(_) | Message::Pong(_) => {}
                }
            }
            event = events.recv() => {
                let Ok(event) = event else { break; };
                if event.r#type != "browser.control.cdp-event" { continue; }
                let Some(payload) = event.payload.as_object() else { continue; };
                if payload.get("leaseRef").and_then(Value::as_str) != Some(lease.lease_ref.as_str()) {
                    continue;
                }
                let Some(method) = payload.get("method").and_then(Value::as_str) else { continue; };
                let params = payload.get("params").cloned().unwrap_or_else(|| json!({}));
                if method == "Page.frameNavigated" {
                    let new_main_frame_id = params
                        .get("frame")
                        .and_then(Value::as_object)
                        .filter(|frame| frame.get("parentId").is_none())
                        .and_then(|frame| frame.get("id"))
                        .and_then(Value::as_str)
                        .map(str::to_string);
                    if let Some(new_main_frame_id) = new_main_frame_id {
                        *main_frame_id
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(new_main_frame_id);
                    }
                }
                let current_main_frame_id = main_frame_id
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .clone();
                let params = current_main_frame_id
                    .as_deref()
                    .map(|main| replace_strings(&params, main, &tab_ref))
                    .unwrap_or(params);
                let mut notification = json!({
                    "method": method,
                    "params": params,
                });
                if let Some(frame_session_ref) = payload.get("frameSessionRef").and_then(Value::as_str) {
                    notification["sessionId"] = Value::String(frame_session_ref.to_string());
                }
                if outbound.try_send(Message::Text(notification.to_string().into())).is_err() {
                    break;
                }
            }
        }
    }

    drop(outbound);
    let _ = tokio::time::timeout(Duration::from_secs(1), writer).await;
    if release_lease_holder(
        &state,
        &session_ref,
        &holder_ref,
        &lease,
        "cdp-websocket-closed",
    )
    .await
    {
        crate::browser_control_routes::publish_browser_events(&state);
    }
    tracing::debug!(tab_ref, "CDP page websocket closed");
}

fn handle_page_socket_message(
    state: &AppState,
    session_ref: &str,
    lease: &controlled_instance_protocol::EmbeddedBrowserLease,
    main_frame_id: &Arc<Mutex<Option<String>>>,
    outbound: &mpsc::Sender<Message>,
    bytes: &[u8],
) {
    let command = match parse_browser_command(bytes) {
        Ok(command) => command,
        Err(error) => {
            let _ = outbound.try_send(Message::Text(error.to_string().into()));
            return;
        }
    };
    let ParsedBrowserCommand {
        id,
        method,
        params,
        session_id,
    } = command;
    if session_id.is_some() {
        let _ = outbound.try_send(Message::Text(
            cdp_error_value(
                id,
                -32000,
                "Descendant CDP sessions are not supported yet.",
                Some("BROWSER_OPERATION_UNSUPPORTED"),
            )
            .to_string()
            .into(),
        ));
        return;
    }
    if assert_embedded_browser_cdp_method(&method).is_err() {
        let _ = outbound.try_send(Message::Text(
            cdp_error_value(
                id,
                -32601,
                "The CDP method is outside the embedded page profile.",
                Some("BROWSER_OPERATION_UNSUPPORTED"),
            )
            .to_string()
            .into(),
        ));
        return;
    }
    let main_frame = main_frame_id
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    let params = main_frame
        .as_deref()
        .map(|main| replace_frame_id_fields(&params, &lease.tab_ref, main))
        .unwrap_or(params);
    let state = state.clone();
    let session_ref = session_ref.to_string();
    let lease = lease.clone();
    let main_frame_id = Arc::clone(main_frame_id);
    let outbound = outbound.clone();
    tokio::spawn(async move {
        let command = EmbeddedBrowserCdpCommand {
            lease_ref: lease.lease_ref.clone(),
            method: method.clone(),
            params: Some(params),
            frame_session_ref: None,
            request_id: format!("cdpws_{}_{}", lease.lease_ref, uuid::Uuid::new_v4()),
            timeout_ms: EMBEDDED_BROWSER_REQUEST_TIMEOUT_MS,
        };
        let result = state
            .browser_control
            .lease_command_target(&session_ref, &lease.lease_ref);
        let response = match result {
            Ok(target) => state
                .browser_control_relay
                .cdp_send(
                    &target.lease.source_ref,
                    target.lease.generation,
                    command,
                    Duration::from_millis(EMBEDDED_BROWSER_REQUEST_TIMEOUT_MS),
                )
                .await
                .map(|result| {
                    if method == "Page.getFrameTree" {
                        if let Some(main) = main_frame_id_from_frame_tree(&result) {
                            *main_frame_id
                                .lock()
                                .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(main);
                        }
                    }
                    let main_frame_id = main_frame_id
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner())
                        .clone();
                    let result = main_frame_id
                        .as_deref()
                        .map(|main| replace_strings(&result, main, &lease.tab_ref))
                        .unwrap_or(result);
                    json!({ "id": id, "result": result })
                })
                .unwrap_or_else(|error| {
                    cdp_error_value(id, -32000, &error.message, Some(error.code))
                }),
            Err(error) => cdp_error_value(id, -32000, &error.message, Some(error.code)),
        };
        let _ = outbound.try_send(Message::Text(response.to_string().into()));
    });
}

fn prune_stale_browser_attachments(
    state: &AppState,
    connection: &mut BrowserCdpConnection,
    outbound: &mpsc::Sender<Message>,
) {
    let stale = connection
        .attached
        .iter()
        .filter(|(_, lease)| {
            state
                .browser_control
                .lease_command_target(&connection.session_ref, &lease.lease_ref)
                .is_err()
        })
        .map(|(session_id, lease)| (session_id.clone(), lease.clone()))
        .collect::<Vec<_>>();
    for (session_id, lease) in stale {
        connection.attached.remove(&session_id);
        connection.context_replay_sessions.remove(&session_id);
        clear_initial_event_hold(&connection.initial_event_holds, &session_id);
        connection.auto_attached_sessions.remove(&session_id);
        connection
            .main_frame_ids
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(&session_id);
        if connection.target_sessions.get(&lease.tab_ref) == Some(&session_id) {
            connection.target_sessions.remove(&lease.tab_ref);
        }
        if connection.discover || connection.auto_attach.is_some() {
            let _ = outbound.try_send(Message::Text(
                detached_notification(&session_id, &lease.tab_ref)
                    .to_string()
                    .into(),
            ));
        }
    }
}

async fn cleanup_browser_attachments(state: &AppState, connection: &mut BrowserCdpConnection) {
    let mut seen_leases = HashSet::new();
    let leases = connection
        .attached
        .drain()
        .map(|(_, lease)| lease)
        .filter(|lease| seen_leases.insert(lease.lease_ref.clone()))
        .collect::<Vec<_>>();
    connection.target_sessions.clear();
    connection.auto_attached_sessions.clear();
    connection
        .main_frame_ids
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clear();
    let mut changed = false;
    for lease in leases {
        changed |= release_lease_holder(
            state,
            &connection.session_ref,
            &connection.holder_ref,
            &lease,
            "cdp-browser-websocket-closed",
        )
        .await;
    }
    if changed {
        crate::browser_control_routes::publish_browser_events(state);
    }
}

async fn release_lease_holder(
    state: &AppState,
    session_ref: &str,
    holder_ref: &str,
    lease: &EmbeddedBrowserLease,
    reason: &str,
) -> bool {
    let target = state
        .browser_control
        .lease_command_target(session_ref, &lease.lease_ref)
        .ok();
    let released =
        state
            .browser_control
            .release_lease_holder(session_ref, &lease.lease_ref, holder_ref);
    if released {
        forget_default_execution_contexts(&lease.lease_ref);
        if let Some(target) = target {
            let _ = tokio::time::timeout(
                Duration::from_secs(3),
                state
                    .browser_control_relay
                    .target_detach(EmbeddedBrowserTargetDetachParams {
                        lease_ref: target.lease.lease_ref,
                        tab_ref: target.lease.tab_ref,
                        source_ref: target.lease.source_ref,
                        generation: target.lease.generation,
                        reason: reason.to_string(),
                    }),
            )
            .await;
        }
    }
    released
}

fn detached_notification(session_id: &str, target_id: &str) -> Value {
    json!({
        "method": "Target.detachedFromTarget",
        "params": { "sessionId": session_id, "targetId": target_id },
    })
}

fn unsupported_browser_method(id: &Value, message: &str) -> Value {
    cdp_error_value(
        id.clone(),
        -32601,
        message,
        Some("BROWSER_OPERATION_UNSUPPORTED"),
    )
}

fn invalid_browser_params(id: &Value) -> Value {
    cdp_error_value(id.clone(), -32602, "Invalid CDP params.", None)
}

fn browser_error_value(id: Value, error: &BrowserControlError) -> Value {
    let mut data = json!({
        "code": error.code,
        "execution": "not-started",
    });
    if let Some(creation_ref) = &error.creation_ref {
        data["creationRef"] = Value::String(creation_ref.clone());
    }
    if let Some(expires_at) = &error.expires_at {
        data["expiresAt"] = Value::String(expires_at.clone());
    }
    if let Some(revision) = error.revision {
        data["revision"] = Value::from(revision);
    }
    if let Some(default_browser_context_id) = &error.default_browser_context_id {
        data["defaultBrowserContextId"] = Value::String(default_browser_context_id.clone());
    }
    let code = if error.code == "BROWSER_LEASE_STALE" {
        -32001
    } else {
        -32000
    };
    cdp_error_value_with_data(id, code, &error.message, Some(error.code), Some(data))
}

fn authenticate(
    state: &AppState,
    headers: &HeaderMap,
    uri: &Uri,
) -> Result<CdpRequestAuth, Response> {
    let token = crate::server::bearer_token(headers).or_else(|| {
        url::form_urlencoded::parse(uri.query().unwrap_or_default().as_bytes())
            .find(|(key, _)| key == "token")
            .map(|(_, value)| value.into_owned())
            .filter(|value| !value.is_empty())
    });
    let token = token.ok_or_else(|| {
        cdp_error(
            StatusCode::UNAUTHORIZED,
            "BROWSER_AUTHORIZATION_REQUIRED",
            "A browser CDP access token is required.",
        )
    })?;
    let session_ref = state
        .browser_control
        .validate_cdp_token(&token)
        .ok_or_else(|| {
            cdp_error(
                StatusCode::UNAUTHORIZED,
                "BROWSER_AUTHORIZATION_REVOKED",
                "The browser CDP access token is invalid, expired, or revoked.",
            )
        })?;
    if state.ai_sessions.get(&session_ref).is_none() {
        return Err(cdp_error(
            StatusCode::UNAUTHORIZED,
            "BROWSER_AUTHORIZATION_REVOKED",
            "The AI Session bound to this browser CDP token is closed.",
        ));
    }
    Ok(CdpRequestAuth { token, session_ref })
}

fn target_object(
    state: &AppState,
    page: &controlled_instance_protocol::EmbeddedBrowserPage,
    token: &str,
) -> Value {
    json!({
        "id": page.tab_ref,
        "type": "page",
        "title": page.title,
        "url": page.url,
        "browserContextId": page.source_ref,
        "description": "",
        "webSocketDebuggerUrl": format!(
            "{}/devtools/page/{}?token={}",
            websocket_origin(state),
            percent_encoding::utf8_percent_encode(&page.tab_ref, percent_encoding::NON_ALPHANUMERIC),
            percent_encoding::utf8_percent_encode(token, percent_encoding::NON_ALPHANUMERIC),
        ),
    })
}

fn websocket_origin(state: &AppState) -> String {
    state
        .browser_cdp_http_endpoint()
        .replacen("http://", "ws://", 1)
}

fn browser_url_allowed(value: &str) -> bool {
    let value = value.trim().to_ascii_lowercase();
    value == "about:blank" || value.starts_with("http://") || value.starts_with("https://")
}

fn cdp_error_value(id: Value, code: i64, message: &str, browser_code: Option<&str>) -> Value {
    cdp_error_value_with_data(
        id,
        code,
        message,
        browser_code,
        browser_code.map(|code| json!({ "code": code, "execution": "not-started" })),
    )
}

fn cdp_error_value_with_data(
    id: Value,
    code: i64,
    message: &str,
    browser_code: Option<&str>,
    data: Option<Value>,
) -> Value {
    json!({
        "id": id,
        "error": {
            "code": code,
            "message": message,
            "data": data.or_else(|| browser_code.map(|code| json!({ "code": code, "execution": "not-started" }))),
        },
    })
}

fn browser_error(error: BrowserControlError) -> Response {
    cdp_error(
        StatusCode::from_u16(error.status_code).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
        error.code,
        &error.message,
    )
}

fn cdp_error(status: StatusCode, code: &str, message: &str) -> Response {
    (
        status,
        Json(json!({ "error": { "code": code, "message": message } })),
    )
        .into_response()
}

#[cfg(test)]
mod frame_id_translation_tests {
    use super::*;

    #[test]
    fn frame_tree_discovers_the_real_main_frame_id() {
        let result = json!({ "frameTree": { "frame": { "id": "REAL_ELECTRON_FRAME" } } });
        assert_eq!(
            main_frame_id_from_frame_tree(&result).as_deref(),
            Some("REAL_ELECTRON_FRAME")
        );
        assert!(main_frame_id_from_frame_tree(&json!({})).is_none());
    }

    #[test]
    fn client_payloads_replace_the_main_frame_id_with_the_target_id() {
        let payload = json!({
            "frameTree": { "frame": { "id": "REAL", "parentFrameId": "REAL" } },
            "context": { "auxData": { "frameId": "REAL" } },
        });
        assert_eq!(
            replace_strings(&payload, "REAL", "tab_frame"),
            json!({
                "frameTree": { "frame": { "id": "tab_frame", "parentFrameId": "tab_frame" } },
                "context": { "auxData": { "frameId": "tab_frame" } },
            })
        );
    }

    #[test]
    fn host_params_only_replace_frame_id_fields() {
        let params = json!({
            "frameId": "tab_frame",
            "nested": { "parentFrameId": "tab_frame", "url": "https://example.com/tab_frame" },
        });
        assert_eq!(
            replace_frame_id_fields(&params, "tab_frame", "REAL"),
            json!({
                "frameId": "REAL",
                "nested": { "parentFrameId": "REAL", "url": "https://example.com/tab_frame" },
            })
        );
    }

    #[tokio::test]
    async fn initial_page_events_stay_buffered_until_the_frame_tree_flushes_them() {
        let (outbound, mut outbound_rx) = mpsc::channel(8);
        let mut connection = BrowserCdpConnection::new("ses_test".to_string(), outbound.clone());
        let holds = Arc::clone(&connection.initial_event_holds);
        let main_frame_ids = Arc::clone(&connection.main_frame_ids);
        let generation = begin_initial_event_hold(&mut connection, "session_a");

        let params = json!({ "name": "load" });
        assert!(buffer_initial_event(
            &holds,
            "session_a",
            "Page.lifecycleEvent",
            &params,
            "tab_a"
        ));
        assert!(outbound_rx.try_recv().is_err());

        flush_initial_event_hold(
            &holds,
            &main_frame_ids,
            &outbound,
            "session_a",
            Some(generation),
        );
        let Message::Text(text) = outbound_rx.try_recv().expect("flushed event") else {
            panic!("expected text event");
        };
        assert_eq!(
            serde_json::from_str::<Value>(&text).expect("event json"),
            json!({ "method": "Page.lifecycleEvent", "params": params, "sessionId": "session_a" })
        );
        assert!(!buffer_initial_event(
            &holds,
            "session_a",
            "Page.lifecycleEvent",
            &params,
            "tab_a"
        ));

        let newer_generation = begin_initial_event_hold(&mut connection, "session_a");
        assert!(buffer_initial_event(
            &holds,
            "session_a",
            "Runtime.executionContextCreated",
            &json!({}),
            "tab_a",
        ));
        flush_initial_event_hold(
            &holds,
            &main_frame_ids,
            &outbound,
            "session_a",
            Some(generation),
        );
        assert!(outbound_rx.try_recv().is_err());
        flush_initial_event_hold(
            &holds,
            &main_frame_ids,
            &outbound,
            "session_a",
            Some(newer_generation),
        );
        assert!(outbound_rx.try_recv().is_ok());
    }

    #[tokio::test]
    async fn held_events_translate_frame_ids_discovered_after_buffering() {
        let (outbound, mut outbound_rx) = mpsc::channel(8);
        let mut connection = BrowserCdpConnection::new("ses_test".to_string(), outbound.clone());
        let holds = Arc::clone(&connection.initial_event_holds);
        let main_frame_ids = Arc::clone(&connection.main_frame_ids);
        let generation = begin_initial_event_hold(&mut connection, "session_a");
        let params =
            json!({ "context": { "auxData": { "frameId": "REAL_FRAME", "isDefault": true } } });

        assert!(buffer_initial_event(
            &holds,
            "session_a",
            "Runtime.executionContextCreated",
            &params,
            "tab_a",
        ));
        main_frame_ids
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert("session_a".to_string(), "REAL_FRAME".to_string());
        flush_initial_event_hold(
            &holds,
            &main_frame_ids,
            &outbound,
            "session_a",
            Some(generation),
        );

        let Message::Text(text) = outbound_rx.try_recv().expect("flushed event") else {
            panic!("expected text event");
        };
        let event = serde_json::from_str::<Value>(&text).expect("event json");
        assert_eq!(event["params"]["context"]["auxData"]["frameId"], "tab_a");
        assert_eq!(event["params"]["context"]["auxData"]["isDefault"], true);
    }

    #[tokio::test]
    async fn session_creation_hold_flushes_without_a_frame_tree_request() {
        let (outbound, mut outbound_rx) = mpsc::channel(8);
        let mut connection = BrowserCdpConnection::new("ses_test".to_string(), outbound.clone());
        let holds = Arc::clone(&connection.initial_event_holds);
        let main_frame_ids = Arc::clone(&connection.main_frame_ids);
        let generation = begin_initial_event_hold(&mut connection, "session_early");
        schedule_initial_event_hold_flush(
            Arc::clone(&holds),
            Arc::clone(&main_frame_ids),
            outbound,
            "session_early".to_string(),
            generation,
        );

        assert!(buffer_initial_event(
            &holds,
            "session_early",
            "Runtime.executionContextCreated",
            &json!({}),
            "tab_early",
        ));
        assert!(outbound_rx.try_recv().is_err());
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert!(outbound_rx.try_recv().is_ok());
    }

    #[test]
    fn default_execution_context_cache_replaces_navigations_and_honors_destruction() {
        let lease_ref = format!("blr_test_{}", uuid::Uuid::new_v4());
        let created = |id: u64, frame: &str| {
            json!({
                "context": {
                    "id": id,
                    "name": "",
                    "auxData": { "frameId": frame, "isDefault": true, "type": "default" },
                },
            })
        };

        remember_default_execution_context(
            &lease_ref,
            "Runtime.executionContextCreated",
            &created(1, "REAL_FRAME"),
        );
        remember_default_execution_context(
            &lease_ref,
            "Runtime.executionContextCreated",
            &json!({
                "context": {
                    "id": 9,
                    "name": "__playwright",
                    "auxData": { "frameId": "REAL_FRAME", "isDefault": false, "type": "isolated" },
                },
            }),
        );
        {
            let cache = DEFAULT_EXECUTION_CONTEXTS
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let contexts = cache.get(&lease_ref).expect("cached default context");
            assert_eq!(contexts.len(), 1);
            assert_eq!(contexts["1"]["context"]["auxData"]["frameId"], "REAL_FRAME");
        }

        remember_default_execution_context(
            &lease_ref,
            "Runtime.executionContextCreated",
            &created(2, "REAL_FRAME"),
        );
        {
            let cache = DEFAULT_EXECUTION_CONTEXTS
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let contexts = cache.get(&lease_ref).expect("cached default context");
            assert_eq!(contexts.len(), 1);
            assert!(contexts.contains_key("2"));
        }

        remember_default_execution_context(
            &lease_ref,
            "Runtime.executionContextDestroyed",
            &json!({ "executionContextId": 2 }),
        );
        {
            let cache = DEFAULT_EXECUTION_CONTEXTS
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            assert!(!cache.contains_key(&lease_ref));
        }

        remember_default_execution_context(
            &lease_ref,
            "Runtime.executionContextCreated",
            &created(3, "REAL_FRAME"),
        );
        remember_default_execution_context(
            &lease_ref,
            "Runtime.executionContextsCleared",
            &json!({}),
        );
        forget_default_execution_contexts(&lease_ref);
        let cache = DEFAULT_EXECUTION_CONTEXTS
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        assert!(!cache.contains_key(&lease_ref));
    }
}

#[cfg(test)]
mod download_selection_tests {
    use super::*;

    fn source(source_ref: &str, generation: u64) -> EmbeddedBrowserSource {
        EmbeddedBrowserSource {
            source_ref: source_ref.to_string(),
            generation,
            panel_id: "control_plane_1".to_string(),
            display_name: source_ref.to_string(),
            page_host: controlled_instance_protocol::EmbeddedBrowserPageHost::MainPagePool,
            page_host_capabilities: Default::default(),
            revision: 1,
        }
    }

    #[test]
    fn download_selection_configures_every_ready_source_without_a_default() {
        assert_eq!(
            select_download_sources(
                vec![source("bsr_first", 1), source("bsr_second", 2)],
                None,
                None,
                None,
                None,
            ),
            vec![("bsr_first".to_string(), 1), ("bsr_second".to_string(), 2),]
        );
    }

    #[test]
    fn download_selection_prefers_explicit_request_and_default_contexts() {
        let sources = || vec![source("bsr_first", 1), source("bsr_second", 2)];
        assert_eq!(
            select_download_sources(
                sources(),
                Some("bsr_second"),
                Some("bsr_first"),
                Some("bsr_first"),
                Some("bsr_first"),
            ),
            vec![("bsr_second".to_string(), 2)]
        );
        assert_eq!(
            select_download_sources(sources(), None, None, None, Some("bsr_second")),
            vec![("bsr_second".to_string(), 2)]
        );
    }
}

#[cfg(test)]
mod command_ordering_tests {
    use super::*;

    fn next_message(receiver: &mut mpsc::Receiver<Message>) -> Value {
        let Message::Text(text) = receiver.try_recv().expect("browser CDP message") else {
            panic!("expected a text browser CDP message");
        };
        serde_json::from_str(&text).expect("browser CDP json")
    }

    #[test]
    fn create_target_notifications_precede_the_response() {
        let (outbound, mut receiver) = mpsc::channel(4);
        send_browser_command_result(
            &outbound,
            "Target.createTarget",
            json!({ "id": 7, "result": { "targetId": "browser_tab_new" } }),
            vec![attached_notification(
                "tbs_new",
                &EmbeddedBrowserTargetInfo::from_page(
                    &controlled_instance_protocol::EmbeddedBrowserPage {
                        source_ref: "bsr_source".to_string(),
                        generation: 1,
                        tab_ref: "browser_tab_new".to_string(),
                        instance_id: "inst_test".to_string(),
                        page_host:
                            controlled_instance_protocol::EmbeddedBrowserPageHost::MainPagePool,
                        page_host_capabilities: Default::default(),
                        title: "New tab".to_string(),
                        url: "about:blank".to_string(),
                        state: "ready".to_string(),
                        revision: 1,
                    },
                    true,
                ),
                false,
            )],
            Some("tbs_command"),
        );

        let attached = next_message(&mut receiver);
        assert_eq!(attached["method"], "Target.attachedToTarget");
        assert_eq!(attached["sessionId"], "tbs_command");
        let response = next_message(&mut receiver);
        assert_eq!(response["id"], 7);
        assert_eq!(response["result"]["targetId"], "browser_tab_new");
    }

    #[test]
    fn auto_attach_notifications_precede_the_response() {
        let (outbound, mut receiver) = mpsc::channel(4);
        send_browser_command_result(
            &outbound,
            "Target.setAutoAttach",
            json!({ "id": 8, "result": {} }),
            vec![json!({ "method": "Target.attachedToTarget" })],
            None,
        );

        assert_eq!(
            next_message(&mut receiver)["method"],
            "Target.attachedToTarget"
        );
        assert_eq!(next_message(&mut receiver)["id"], 8);
    }

    #[test]
    fn other_commands_keep_the_response_before_notifications() {
        let (outbound, mut receiver) = mpsc::channel(4);
        send_browser_command_result(
            &outbound,
            "Target.attachToTarget",
            json!({ "id": 9, "result": {} }),
            vec![json!({ "method": "Target.attachedToTarget" })],
            None,
        );

        assert_eq!(next_message(&mut receiver)["id"], 9);
        assert_eq!(
            next_message(&mut receiver)["method"],
            "Target.attachedToTarget"
        );
    }
}
