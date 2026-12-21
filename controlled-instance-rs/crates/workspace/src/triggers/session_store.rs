use super::store::{canonicalize, TriggerStoreError};
use controlled_instance_core::atomic::write_json_atomic;
use controlled_instance_protocol::{
    mint_entity_id, SessionTrigger, SessionTriggerApplyTemplateInput, SessionTriggerCandidate,
    SessionTriggerCandidateList, SessionTriggerChange, SessionTriggerChangeKind,
    SessionTriggerCreateInput, SessionTriggerDelta, SessionTriggerEventType,
    SessionTriggerLifecycle, SessionTriggerMutationResult, SessionTriggerPending,
    SessionTriggerPropagationInput, SessionTriggerPropagationItemResult,
    SessionTriggerPropagationResult, SessionTriggerRequestReceipt, SessionTriggerRun,
    SessionTriggerRunStatus, SessionTriggerSnapshot, SessionTriggerSourceReceipt,
    SessionTriggerState, SessionTriggerUpdateInput, SessionTriggerView, TriggerAction,
    TriggerDelivery, TriggerDeliveryState, TriggerDeployment, TriggerDeploymentOrigin,
    TriggerEventType, TriggerIndex, TriggerPolicy, TriggerPolicyInput, TriggerRun,
    TriggerRunStatus, TriggerRuntimeState, TriggerRuntimeStatus, TriggerScheduleKind,
    TriggerSource, TriggerSourceRef, TriggerSourceV2, TriggerTemplate, TriggerTemplateInput,
    TriggerTemplateMutationResult, TriggerTemplateRef, TriggerTemplateSnapshot, TriggerV2Index,
    TriggerWhenBusy, MAX_TRIGGER_RECENT_RUNS,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::SystemTime,
};
use thiserror::Error;

const MAX_SESSION_RUNS: usize = 500;
const MAX_REQUEST_RECEIPTS: usize = 5_000;
const MAX_SOURCE_RECEIPTS: usize = 5_000;
const MAX_SESSION_TRIGGER_CHANGES: usize = 2_000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTriggerPendingEvent {
    pub pending_id: String,
    pub since: String,
    pub updated_at: String,
    pub definition_hash: String,
    pub target_session_id: String,
    #[serde(default)]
    pub automatic: bool,
    pub event_type: SessionTriggerEventType,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub event_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_event_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_cursor: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub event_summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_override: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub script_failure: Option<String>,
    #[serde(default)]
    pub dedupe_keys: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct SessionTriggerScheduling {
    #[serde(default)]
    pending: BTreeMap<String, SessionTriggerPendingEvent>,
    #[serde(default)]
    cooldown_anchors: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredTriggerV2Index {
    #[serde(flatten)]
    index: TriggerV2Index,
    #[serde(default)]
    scheduling: SessionTriggerScheduling,
}

#[derive(Debug, Clone)]
pub struct SchedulePendingInput {
    pub session_trigger_id: String,
    pub event_type: SessionTriggerEventType,
    pub event_key: Option<String>,
    pub source_event_id: Option<String>,
    pub source_cursor: Option<String>,
    pub event_summary: Option<String>,
    pub prompt_override: Option<String>,
    pub script_failure: Option<String>,
    pub automatic: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingScheduleResult {
    pub trigger: SessionTrigger,
    pub pending: SessionTriggerPendingEvent,
    pub merged: bool,
    pub duplicate: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DispatchPendingRunResult {
    pub trigger: SessionTrigger,
    pub run: SessionTriggerRun,
    pub pending: SessionTriggerPendingEvent,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionTriggerUpdateOutcome {
    pub trigger: SessionTrigger,
    pub updated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SessionTriggerSourceRefUpdate<'a> {
    Preserve,
    Replace {
        expected: &'a SessionTrigger,
        source_ref: Option<TriggerSourceRef>,
    },
}

#[derive(Debug, Error)]
pub enum SessionTriggerStoreError {
    #[error("{0}")]
    Invalid(String),
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    RunNotFound(String),
    #[error("{0}")]
    Conflict(String),
    #[error("Session trigger source changed during authorization. Retry the patch.")]
    SourceChanged,
    #[error("{0}")]
    DuplicateSourceEvent(String),
    #[error("{0}")]
    Settled(String),
    #[error("Trigger persistence failed: {0}")]
    Io(#[from] std::io::Error),
    #[error("Trigger persistence failed: {0}")]
    Json(#[from] serde_json::Error),
    #[error("Trigger runtime projection failed: {0}")]
    Runtime(#[from] TriggerStoreError),
}

impl SessionTriggerStoreError {
    pub fn code(&self) -> &str {
        match self {
            Self::Invalid(message) if message.contains("template") => "TRIGGER_TEMPLATE_INVALID",
            Self::Invalid(_) => "TRIGGER_INVALID",
            Self::NotFound(message) if message.contains("template") => "TRIGGER_TEMPLATE_NOT_FOUND",
            Self::NotFound(_) => "TRIGGER_SESSION_TRIGGER_NOT_FOUND",
            Self::RunNotFound(_) => "TRIGGER_RUN_NOT_FOUND",
            Self::Conflict(message) if message.contains("forked") => {
                "TRIGGER_SESSION_TRIGGER_FORKED"
            }
            Self::Conflict(message) if message.contains("expired") => {
                "TRIGGER_SESSION_TRIGGER_EXPIRED"
            }
            Self::Conflict(message) if message.contains("exhausted") => {
                "TRIGGER_SESSION_TRIGGER_EXHAUSTED"
            }
            Self::Conflict(message) if message.contains("inactive") => {
                "TRIGGER_SESSION_TRIGGER_INACTIVE"
            }
            Self::Settled(_) => "TRIGGER_REQUEST_ALREADY_SETTLED",
            Self::DuplicateSourceEvent(_) => "TRIGGER_SOURCE_EVENT_DUPLICATE",
            Self::Conflict(_) | Self::SourceChanged => "TRIGGER_CONFLICT",
            Self::Io(_) | Self::Json(_) | Self::Runtime(_) => "TRIGGER_PERSISTENCE_FAILED",
        }
    }

    pub fn status_code(&self) -> u16 {
        match self {
            Self::Invalid(_) => 400,
            Self::NotFound(_) | Self::RunNotFound(_) => 404,
            Self::Conflict(_)
            | Self::SourceChanged
            | Self::Settled(_)
            | Self::DuplicateSourceEvent(_) => 409,
            Self::Io(_) | Self::Json(_) | Self::Runtime(_) => 500,
        }
    }
}

#[derive(Clone)]
pub struct SessionTriggerStoreOptions {
    pub runtime_store: Arc<super::store::TriggerStore>,
    pub workspace_root: Option<PathBuf>,
}

type RestartHook = Arc<dyn Fn() + Send + Sync>;

#[derive(Clone)]
struct CachedTriggerIndex {
    modified: Option<SystemTime>,
    len: u64,
    index: StoredTriggerV2Index,
}

fn session_trigger_view(
    trigger: SessionTrigger,
    pending: Option<SessionTriggerPendingEvent>,
) -> SessionTriggerView {
    SessionTriggerView {
        trigger,
        script_runtime: None,
        pending: pending.map(|pending| SessionTriggerPending {
            since: pending.since,
            updated_at: pending.updated_at,
        }),
    }
}

#[derive(Clone)]
pub struct SessionTriggerStore {
    path: Arc<PathBuf>,
    instance_id: Arc<String>,
    runtime_store: Arc<super::store::TriggerStore>,
    workspace_root: Arc<PathBuf>,
    mutation: Arc<Mutex<()>>,
    cache: Arc<Mutex<Option<CachedTriggerIndex>>>,
    restart: Arc<Mutex<Option<RestartHook>>>,
}

impl SessionTriggerStore {
    pub fn new(
        triggers_dir: impl AsRef<Path>,
        instance_id: impl Into<String>,
        options: SessionTriggerStoreOptions,
    ) -> Self {
        Self {
            path: Arc::new(triggers_dir.as_ref().join("session-triggers.json")),
            instance_id: Arc::new(instance_id.into()),
            runtime_store: options.runtime_store,
            workspace_root: Arc::new(
                options
                    .workspace_root
                    .unwrap_or_else(super::script_source::workspace_root_from_env),
            ),
            mutation: Arc::new(Mutex::new(())),
            cache: Arc::new(Mutex::new(None)),
            restart: Arc::new(Mutex::new(None)),
        }
    }

    pub fn path(&self) -> &Path {
        self.path.as_path()
    }

    pub fn instance_id(&self) -> &str {
        self.instance_id.as_str()
    }

    pub fn revision(&self) -> Result<u64, SessionTriggerStoreError> {
        Ok(self.load()?.revision)
    }

    pub fn set_restart_hook(&self, restart: RestartHook) {
        *self
            .restart
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(restart);
    }

    pub fn ensure_initialized(&self) -> Result<(), SessionTriggerStoreError> {
        let _guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if self.path.exists() {
            let stored = self.load_stored()?;
            self.project_runtime(&stored.index)?;
            return Ok(());
        }
        let legacy = self.runtime_store.load()?;
        let backup = self
            .path
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .join("index.v1-migrated.json");
        if self.runtime_store.path().exists() {
            std::fs::copy(self.runtime_store.path(), &backup)?;
        }
        let migrated = migrate_legacy_trigger_index(&legacy, self.instance_id.as_str());
        let stored = StoredTriggerV2Index {
            index: migrated,
            scheduling: SessionTriggerScheduling::default(),
        };
        write_json_atomic(self.path.as_path(), &stored, Some(0o600))?;
        self.cache_index(&stored);
        self.project_runtime(&stored.index)?;
        Ok(())
    }

    pub fn load(&self) -> Result<TriggerV2Index, SessionTriggerStoreError> {
        Ok(self.load_stored()?.index)
    }

    fn load_stored(&self) -> Result<StoredTriggerV2Index, SessionTriggerStoreError> {
        if self.path.exists() {
            return self.load_stored_locked();
        }
        let _guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        self.load_stored_locked()
    }

    fn load_locked(&self) -> Result<TriggerV2Index, SessionTriggerStoreError> {
        Ok(self.load_stored_locked()?.index)
    }

    fn load_stored_locked(&self) -> Result<StoredTriggerV2Index, SessionTriggerStoreError> {
        if !self.path.exists() {
            let legacy = self.runtime_store.load()?;
            let migrated = migrate_legacy_trigger_index(&legacy, self.instance_id.as_str());
            let mut stored = StoredTriggerV2Index {
                index: migrated,
                scheduling: SessionTriggerScheduling::default(),
            };
            write_json_atomic(self.path.as_path(), &stored, Some(0o600))?;
            self.normalize_script_sources(&mut stored.index);
            self.cache_index(&stored);
            self.project_runtime(&stored.index)?;
            return Ok(stored);
        }
        let metadata = std::fs::metadata(self.path.as_path())?;
        let modified = metadata.modified().ok();
        let len = metadata.len();
        if let Some(cached) = self
            .cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .as_ref()
            .filter(|cached| cached.modified == modified && cached.len == len)
            .cloned()
        {
            return Ok(cached.index);
        }
        let mut stored =
            serde_json::from_slice::<StoredTriggerV2Index>(&std::fs::read(self.path.as_path())?)?;
        self.normalize_script_sources(&mut stored.index);
        self.cache_index(&stored);
        Ok(stored)
    }

    fn normalize_script_sources(&self, index: &mut TriggerV2Index) {
        for template in &mut index.templates {
            template.source = super::script_source::normalize_stored_source(
                &template.source,
                self.workspace_root.as_path(),
            );
        }
        for trigger in &mut index.session_triggers {
            trigger.source = super::script_source::normalize_stored_source(
                &trigger.source,
                self.workspace_root.as_path(),
            );
        }
    }

    pub fn template_snapshot(&self) -> Result<TriggerTemplateSnapshot, SessionTriggerStoreError> {
        let index = self.load()?;
        Ok(TriggerTemplateSnapshot {
            revision: index.revision,
            templates: index.templates,
        })
    }

    pub fn session_snapshot(
        &self,
        session_id: &str,
    ) -> Result<SessionTriggerSnapshot, SessionTriggerStoreError> {
        let stored = self.load_stored()?;
        let pending = stored.scheduling.pending;
        let index = stored.index;
        Ok(SessionTriggerSnapshot {
            revision: index.revision,
            session_id: session_id.to_string(),
            triggers: index
                .session_triggers
                .into_iter()
                .filter(|trigger| trigger.target.ai_session_id == session_id)
                .map(|trigger| {
                    let pending = pending.get(&trigger.session_trigger_id).cloned();
                    session_trigger_view(trigger, pending)
                })
                .collect(),
        })
    }

    pub fn session_delta(
        &self,
        session_id: &str,
        since_revision: u64,
    ) -> Result<SessionTriggerDelta, SessionTriggerStoreError> {
        let stored = self.load_stored()?;
        let pending = stored.scheduling.pending;
        let index = stored.index;
        let revision = index.revision;
        let snapshot = || SessionTriggerDelta {
            revision,
            session_id: session_id.to_string(),
            since_revision,
            sync_required: true,
            upserts: index
                .session_triggers
                .iter()
                .filter(|trigger| trigger.target.ai_session_id == session_id)
                .cloned()
                .map(|trigger| {
                    let pending = pending.get(&trigger.session_trigger_id).cloned();
                    session_trigger_view(trigger, pending)
                })
                .collect(),
            removed_session_trigger_ids: Vec::new(),
        };
        if since_revision > revision {
            return Ok(snapshot());
        }
        if since_revision == revision {
            return Ok(SessionTriggerDelta {
                revision,
                session_id: session_id.to_string(),
                since_revision,
                sync_required: false,
                upserts: Vec::new(),
                removed_session_trigger_ids: Vec::new(),
            });
        }
        let Some(oldest_revision) = index
            .session_trigger_changes
            .first()
            .map(|change| change.revision)
        else {
            return Ok(snapshot());
        };
        if since_revision + 1 < oldest_revision {
            return Ok(snapshot());
        }
        let mut latest = BTreeMap::<String, SessionTriggerChangeKind>::new();
        for change in &index.session_trigger_changes {
            if change.session_id != session_id
                || change.revision <= since_revision
                || change.revision > revision
            {
                continue;
            }
            latest.insert(change.session_trigger_id.clone(), change.change);
        }
        let mut upserts = Vec::new();
        let mut removed_session_trigger_ids = Vec::new();
        for (session_trigger_id, change) in latest {
            if change == SessionTriggerChangeKind::Remove {
                removed_session_trigger_ids.push(session_trigger_id);
                continue;
            }
            if let Some(trigger) = index
                .session_triggers
                .iter()
                .find(|trigger| trigger.session_trigger_id == session_trigger_id)
            {
                if trigger.target.ai_session_id == session_id {
                    let pending = pending.get(&trigger.session_trigger_id).cloned();
                    upserts.push(session_trigger_view(trigger.clone(), pending));
                }
            }
        }
        Ok(SessionTriggerDelta {
            revision,
            session_id: session_id.to_string(),
            since_revision,
            sync_required: false,
            upserts,
            removed_session_trigger_ids,
        })
    }

    pub fn get_template(
        &self,
        template_id: &str,
    ) -> Result<Option<TriggerTemplate>, SessionTriggerStoreError> {
        Ok(self
            .load()?
            .templates
            .into_iter()
            .find(|template| template.template_id == template_id))
    }

    pub fn find_templates_by_hash(
        &self,
        definition_hash: &str,
    ) -> Result<Vec<TriggerTemplate>, SessionTriggerStoreError> {
        Ok(self
            .load()?
            .templates
            .into_iter()
            .filter(|template| template.definition_hash == definition_hash)
            .collect())
    }

    pub fn get_session_trigger(
        &self,
        session_trigger_id: &str,
    ) -> Result<Option<SessionTrigger>, SessionTriggerStoreError> {
        Ok(self
            .load()?
            .session_triggers
            .into_iter()
            .find(|trigger| trigger.session_trigger_id == session_trigger_id))
    }

    pub fn list_session_triggers(
        &self,
        session_id: &str,
    ) -> Result<Vec<SessionTrigger>, SessionTriggerStoreError> {
        Ok(self
            .load()?
            .session_triggers
            .into_iter()
            .filter(|trigger| trigger.target.ai_session_id == session_id)
            .collect())
    }

    pub fn has_active_session_triggers(
        &self,
        session_id: &str,
    ) -> Result<bool, SessionTriggerStoreError> {
        Ok(self
            .list_session_triggers(session_id)?
            .iter()
            .any(|trigger| trigger.state == SessionTriggerState::Active))
    }

    pub fn template_candidates(
        &self,
        template_id: &str,
    ) -> Result<SessionTriggerCandidateList, SessionTriggerStoreError> {
        let index = self.load()?;
        Ok(SessionTriggerCandidateList {
            revision: index.revision,
            template_id: template_id.to_string(),
            candidates: index
                .session_triggers
                .iter()
                .filter(|trigger| {
                    trigger
                        .template_ref
                        .as_ref()
                        .is_some_and(|template_ref| template_ref.template_id == template_id)
                })
                .filter_map(candidate_summary)
                .collect(),
        })
    }

    pub fn save_template(
        &self,
        template_id: Option<&str>,
        input: TriggerTemplateInput,
    ) -> Result<TriggerTemplateMutationResult, SessionTriggerStoreError> {
        let _guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut index = self.load_locked()?;
        let timestamp = now_iso();
        let existing = template_id.and_then(|template_id| {
            index
                .templates
                .iter()
                .find(|template| template.template_id == template_id)
                .cloned()
        });
        if template_id.is_some() && existing.is_none() {
            return Err(SessionTriggerStoreError::NotFound(
                "Trigger template not found.".to_string(),
            ));
        }
        let mut source = input.source.ok_or_else(|| {
            SessionTriggerStoreError::Invalid("A trigger source is required.".to_string())
        })?;
        preserve_script_lifetime(&mut source, existing.as_ref().map(|entry| &entry.source));
        let source =
            super::script_source::normalize_stored_source(&source, self.workspace_root.as_path());
        let policy = normalize_policy(input.policy, existing.as_ref().map(|entry| &entry.policy));
        let definition_hash = trigger_config_hash_v2(&source, &input.action, &policy);
        let template = TriggerTemplate {
            template_id: existing
                .as_ref()
                .map(|entry| entry.template_id.clone())
                .or_else(|| template_id.map(str::to_string))
                .unwrap_or_else(|| mint_entity_id("tpl")),
            definition_hash,
            name: input.name,
            description: input.description,
            source,
            action: input.action,
            policy,
            created_at: existing
                .as_ref()
                .map(|entry| entry.created_at.clone())
                .unwrap_or_else(|| timestamp.clone()),
            updated_at: timestamp,
        };
        let created = existing.is_none();
        index
            .templates
            .retain(|entry| entry.template_id != template.template_id);
        index.templates.push(template.clone());
        self.commit(index)?;
        Ok(TriggerTemplateMutationResult { template, created })
    }

    pub fn delete_template(
        &self,
        template_id: &str,
    ) -> Result<Option<TriggerTemplate>, SessionTriggerStoreError> {
        let _guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut index = self.load_locked()?;
        let Some(template) = index
            .templates
            .iter()
            .find(|template| template.template_id == template_id)
            .cloned()
        else {
            return Ok(None);
        };
        index
            .templates
            .retain(|template| template.template_id != template_id);
        self.commit(index)?;
        Ok(Some(template))
    }

    pub fn apply_template(
        &self,
        template_id: &str,
        input: SessionTriggerApplyTemplateInput,
    ) -> Result<SessionTriggerMutationResult, SessionTriggerStoreError> {
        let template = self.get_template(template_id)?.ok_or_else(|| {
            SessionTriggerStoreError::NotFound("Trigger template not found.".to_string())
        })?;
        self.create_session_trigger(
            SessionTriggerCreateInput {
                name: template.name.clone(),
                description: template.description.clone(),
                source: template.source.clone(),
                action: template.action.clone(),
                policy: Some(policy_to_input(&template.policy)),
                target: input.target,
                source_ref: input.source_ref,
                max_runs: input.max_runs,
                expires_at: input.expires_at,
                client_request_id: input.client_request_id,
            },
            Some(TriggerTemplateRef {
                template_id: template.template_id.clone(),
                applied_hash: template.definition_hash.clone(),
                template_name: Some(template.name.clone()),
            }),
            Some(SessionTriggerLifecycle::Template),
            false,
        )
    }

    pub fn create_session_trigger(
        &self,
        mut input: SessionTriggerCreateInput,
        template_ref: Option<TriggerTemplateRef>,
        lifecycle: Option<SessionTriggerLifecycle>,
        _dedupe: bool,
    ) -> Result<SessionTriggerMutationResult, SessionTriggerStoreError> {
        let guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut index = self.load_locked()?;
        if let Some(client_request_id) = input.client_request_id.as_deref() {
            if let Some(existing) = index
                .session_triggers
                .iter()
                .find(|trigger| {
                    trigger.target.ai_session_id == input.target.ai_session_id
                        && trigger.client_request_id.as_deref() == Some(client_request_id)
                })
                .cloned()
            {
                if request_receipt(&index, &input.target.ai_session_id, client_request_id).is_none()
                {
                    index.request_receipts.push(SessionTriggerRequestReceipt {
                        session_id: input.target.ai_session_id.clone(),
                        client_request_id: client_request_id.to_string(),
                        session_trigger_id: existing.session_trigger_id.clone(),
                        created_at: existing.created_at.clone(),
                    });
                    self.commit(index)?;
                }
                return Ok(SessionTriggerMutationResult {
                    trigger: existing,
                    created: false,
                });
            }
            if request_receipt(&index, &input.target.ai_session_id, client_request_id).is_some() {
                return Err(SessionTriggerStoreError::Settled(
                    "This tool request already created a SessionTrigger that has since been cleaned up."
                        .to_string(),
                ));
            }
        }
        input.source = super::script_source::normalize_stored_source(
            &input.source,
            self.workspace_root.as_path(),
        );
        let timestamp = now_iso();
        let policy = normalize_policy(input.policy, None);
        let definition_hash = trigger_config_hash_v2(&input.source, &input.action, &policy);
        let lifecycle = lifecycle.unwrap_or(if template_ref.is_some() {
            SessionTriggerLifecycle::Template
        } else {
            SessionTriggerLifecycle::Temporary
        });
        let (schedule_anchor_at, next_run_at) = initial_schedule_times(&input.source, &timestamp);
        let trigger = SessionTrigger {
            session_trigger_id: mint_entity_id("stg"),
            client_request_id: input.client_request_id,
            template_ref,
            definition_hash,
            name: input.name,
            description: input.description,
            source: input.source.clone(),
            action: input.action,
            policy,
            target: input.target,
            source_ref: input.source_ref,
            lifecycle,
            state: SessionTriggerState::Active,
            max_runs: input.max_runs,
            runs_accepted: 0,
            runs_skipped: 0,
            active_run_ids: Vec::new(),
            expires_at: input.expires_at,
            schedule_anchor_at,
            next_run_at,
            created_at: timestamp.clone(),
            updated_at: timestamp,
        };
        index.session_triggers.push(trigger.clone());
        self.commit(index)?;
        drop(guard);
        self.notify_restart();
        Ok(SessionTriggerMutationResult {
            trigger,
            created: true,
        })
    }

    pub fn update_session_trigger(
        &self,
        session_trigger_id: &str,
        patch: SessionTriggerUpdateInput,
    ) -> Result<Option<SessionTrigger>, SessionTriggerStoreError> {
        Ok(self
            .update_session_trigger_internal(
                session_trigger_id,
                patch,
                SessionTriggerSourceRefUpdate::Preserve,
                true,
            )?
            .map(|outcome| outcome.trigger))
    }

    pub fn update_session_trigger_with_source_ref(
        &self,
        expected: &SessionTrigger,
        patch: SessionTriggerUpdateInput,
        source_ref: Option<TriggerSourceRef>,
    ) -> Result<Option<SessionTriggerUpdateOutcome>, SessionTriggerStoreError> {
        self.update_session_trigger_internal(
            &expected.session_trigger_id,
            patch,
            SessionTriggerSourceRefUpdate::Replace {
                expected,
                source_ref,
            },
            false,
        )
    }

    fn update_session_trigger_internal(
        &self,
        session_trigger_id: &str,
        patch: SessionTriggerUpdateInput,
        source_ref_update: SessionTriggerSourceRefUpdate<'_>,
        commit_unchanged: bool,
    ) -> Result<Option<SessionTriggerUpdateOutcome>, SessionTriggerStoreError> {
        let guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut index = self.load_locked()?;
        let Some(existing) = index
            .session_triggers
            .iter()
            .find(|trigger| trigger.session_trigger_id == session_trigger_id)
            .cloned()
        else {
            return Ok(None);
        };
        let timestamp = now_iso();
        let mut source = patch.source.unwrap_or_else(|| existing.source.clone());
        preserve_script_lifetime(&mut source, Some(&existing.source));
        let source =
            super::script_source::normalize_stored_source(&source, self.workspace_root.as_path());
        let action = patch.action.unwrap_or_else(|| existing.action.clone());
        let policy = normalize_policy(patch.policy, Some(&existing.policy));
        let source_changed = source != existing.source;
        let source_ref = match source_ref_update {
            SessionTriggerSourceRefUpdate::Preserve => {
                if matches!(
                    &source,
                    TriggerSourceV2::Trigger(TriggerSource::AiSession { .. })
                ) {
                    existing.source_ref.clone().or_else(|| {
                        Some(TriggerSourceRef {
                            instance_id: self.instance_id.to_string(),
                            session_id: existing.target.ai_session_id.clone(),
                        })
                    })
                } else {
                    None
                }
            }
            SessionTriggerSourceRefUpdate::Replace {
                expected,
                source_ref,
            } => {
                if existing.target != expected.target {
                    return Ok(None);
                }
                if existing.source != expected.source || existing.source_ref != expected.source_ref
                {
                    return Err(SessionTriggerStoreError::SourceChanged);
                }
                if matches!(
                    &source,
                    TriggerSourceV2::Trigger(TriggerSource::AiSession { .. })
                ) {
                    source_ref
                } else {
                    None
                }
            }
        };
        let (schedule_anchor_at, next_run_at) = if source_changed {
            initial_schedule_times(&source, &timestamp)
        } else {
            (
                patch
                    .schedule_anchor_at
                    .or_else(|| existing.schedule_anchor_at.clone()),
                patch.next_run_at.or_else(|| existing.next_run_at.clone()),
            )
        };
        let description = match patch.description {
            Some(None) => None,
            Some(Some(description)) => Some(description),
            None => existing.description.clone(),
        };
        let updated = SessionTrigger {
            name: patch.name.unwrap_or_else(|| existing.name.clone()),
            description,
            source: source.clone(),
            source_ref,
            action: action.clone(),
            policy: policy.clone(),
            definition_hash: trigger_config_hash_v2(&source, &action, &policy),
            state: patch.state.unwrap_or(existing.state),
            max_runs: patch.max_runs.or(existing.max_runs),
            expires_at: patch.expires_at.or_else(|| existing.expires_at.clone()),
            schedule_anchor_at,
            next_run_at,
            updated_at: timestamp,
            ..existing.clone()
        };
        let mut comparable = updated.clone();
        comparable.updated_at = existing.updated_at.clone();
        let changed = comparable != existing;
        if !changed && !commit_unchanged {
            return Ok(Some(SessionTriggerUpdateOutcome {
                trigger: existing,
                updated: false,
            }));
        }
        index.session_triggers = index
            .session_triggers
            .into_iter()
            .map(|trigger| {
                if trigger.session_trigger_id == session_trigger_id {
                    updated.clone()
                } else {
                    trigger
                }
            })
            .collect();
        self.commit(index)?;
        drop(guard);
        self.notify_restart();
        Ok(Some(SessionTriggerUpdateOutcome {
            trigger: updated,
            updated: changed,
        }))
    }

    pub fn set_next_run_at(
        &self,
        session_trigger_id: &str,
        next_run_at: Option<String>,
    ) -> Result<Option<SessionTrigger>, SessionTriggerStoreError> {
        let _guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut index = self.load_locked()?;
        let Some(existing) = index
            .session_triggers
            .iter()
            .find(|trigger| trigger.session_trigger_id == session_trigger_id)
            .cloned()
        else {
            return Ok(None);
        };
        if existing.next_run_at == next_run_at {
            return Ok(Some(existing));
        }
        let updated = SessionTrigger {
            next_run_at,
            updated_at: now_iso(),
            ..existing
        };
        index.session_triggers = index
            .session_triggers
            .into_iter()
            .map(|trigger| {
                if trigger.session_trigger_id == session_trigger_id {
                    updated.clone()
                } else {
                    trigger
                }
            })
            .collect();
        self.commit(index)?;
        Ok(Some(updated))
    }

    pub fn remove_session_trigger(
        &self,
        session_trigger_id: &str,
    ) -> Result<Option<SessionTrigger>, SessionTriggerStoreError> {
        let guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut index = self.load_locked()?;
        let Some(trigger) = index
            .session_triggers
            .iter()
            .find(|trigger| trigger.session_trigger_id == session_trigger_id)
            .cloned()
        else {
            return Ok(None);
        };
        index
            .session_triggers
            .retain(|trigger| trigger.session_trigger_id != session_trigger_id);
        index
            .runs
            .retain(|run| run.session_trigger_id != session_trigger_id);
        self.commit(index)?;
        drop(guard);
        self.notify_restart();
        Ok(Some(trigger))
    }

    pub fn session_removed(
        &self,
        session_id: &str,
    ) -> Result<Vec<SessionTrigger>, SessionTriggerStoreError> {
        let guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut index = self.load_locked()?;
        let removed = index
            .session_triggers
            .iter()
            .filter(|trigger| trigger.target.ai_session_id == session_id)
            .cloned()
            .collect::<Vec<_>>();
        if removed.is_empty() {
            return Ok(removed);
        }
        let removed_ids = removed
            .iter()
            .map(|trigger| trigger.session_trigger_id.as_str())
            .collect::<HashSet<_>>();
        index
            .session_triggers
            .retain(|trigger| !removed_ids.contains(trigger.session_trigger_id.as_str()));
        index
            .runs
            .retain(|run| !removed_ids.contains(run.session_trigger_id.as_str()));
        self.commit(index)?;
        drop(guard);
        self.notify_restart();
        Ok(removed)
    }

    pub fn interrupt_session_runs(
        &self,
        session_id: &str,
    ) -> Result<Vec<(SessionTrigger, SessionTriggerRun)>, SessionTriggerStoreError> {
        let guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut index = self.load_locked()?;
        let trigger_ids = index
            .session_triggers
            .iter()
            .filter(|trigger| trigger.target.ai_session_id == session_id)
            .map(|trigger| trigger.session_trigger_id.clone())
            .collect::<HashSet<_>>();
        if trigger_ids.is_empty() {
            return Ok(Vec::new());
        }
        let active_run_ids = index
            .session_triggers
            .iter()
            .filter(|trigger| trigger_ids.contains(&trigger.session_trigger_id))
            .flat_map(|trigger| trigger.active_run_ids.iter().cloned())
            .collect::<HashSet<_>>();
        if active_run_ids.is_empty() {
            return Ok(Vec::new());
        }
        let timestamp = now_iso();
        let mut interrupted = Vec::new();
        index.runs = index
            .runs
            .into_iter()
            .map(|run| {
                if active_run_ids.contains(&run.run_id)
                    && matches!(
                        run.status,
                        SessionTriggerRunStatus::Reserved | SessionTriggerRunStatus::Running
                    )
                {
                    let run = SessionTriggerRun {
                        status: SessionTriggerRunStatus::Unknown,
                        error: Some(
                            "Receiving AI session was deleted before the run settled.".to_string(),
                        ),
                        delivery: run.delivery.map(|delivery| TriggerDelivery {
                            state: TriggerDeliveryState::Unknown,
                            ..delivery
                        }),
                        quota_consumed: true,
                        completed_at: Some(timestamp.clone()),
                        ..run
                    };
                    interrupted.push(run.clone());
                    run
                } else {
                    run
                }
            })
            .collect();
        index.session_triggers = index
            .session_triggers
            .into_iter()
            .map(|trigger| {
                if trigger_ids.contains(&trigger.session_trigger_id) {
                    SessionTrigger {
                        active_run_ids: trigger
                            .active_run_ids
                            .into_iter()
                            .filter(|run_id| !active_run_ids.contains(run_id))
                            .collect(),
                        updated_at: timestamp.clone(),
                        ..trigger
                    }
                } else {
                    trigger
                }
            })
            .collect();
        self.commit(index)?;
        drop(guard);
        self.notify_restart();
        let triggers = self
            .load()?
            .session_triggers
            .into_iter()
            .filter(|trigger| trigger_ids.contains(&trigger.session_trigger_id))
            .map(|trigger| (trigger.session_trigger_id.clone(), trigger))
            .collect::<HashMap<_, _>>();
        Ok(interrupted
            .into_iter()
            .filter_map(|run| {
                triggers
                    .get(&run.session_trigger_id)
                    .cloned()
                    .map(|trigger| (trigger, run))
            })
            .collect())
    }

    pub fn reconcile(&self) -> Result<Vec<String>, SessionTriggerStoreError> {
        let guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut index = self.load_locked()?;
        let timestamp = now_iso();
        let now = chrono::DateTime::parse_from_rfc3339(&timestamp)
            .map(|value| value.timestamp_millis())
            .unwrap_or_default();
        let mut changed = Vec::new();
        for trigger in &mut index.session_triggers {
            if trigger
                .expires_at
                .as_deref()
                .and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
                .is_some_and(|value| value.timestamp_millis() <= now)
                && !matches!(
                    trigger.state,
                    SessionTriggerState::Expired | SessionTriggerState::Cancelled
                )
            {
                trigger.state = SessionTriggerState::Expired;
                trigger.updated_at = timestamp.clone();
                changed.push(trigger.session_trigger_id.clone());
            }
            if trigger.state == SessionTriggerState::Active
                && (trigger
                    .max_runs
                    .is_some_and(|max_runs| trigger.runs_accepted >= max_runs)
                    || (is_one_shot_schedule(&trigger.source) && trigger.runs_accepted > 0))
                && trigger.active_run_ids.is_empty()
            {
                trigger.state = SessionTriggerState::Exhausted;
                trigger.updated_at = timestamp.clone();
                changed.push(trigger.session_trigger_id.clone());
            }
        }
        if changed.is_empty() {
            return Ok(changed);
        }
        self.commit(index)?;
        drop(guard);
        self.notify_restart();
        Ok(changed)
    }

    pub fn cleanup_temporary(
        &self,
        session_id: Option<&str>,
    ) -> Result<Vec<SessionTrigger>, SessionTriggerStoreError> {
        let guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut index = self.load_locked()?;
        let removed = index
            .session_triggers
            .iter()
            .filter(|trigger| {
                trigger.lifecycle == SessionTriggerLifecycle::Temporary
                    && session_id
                        .is_none_or(|session_id| trigger.target.ai_session_id == session_id)
                    && is_terminal(trigger.state)
                    && trigger.active_run_ids.is_empty()
            })
            .cloned()
            .collect::<Vec<_>>();
        if removed.is_empty() {
            return Ok(removed);
        }
        let removed_ids = removed
            .iter()
            .map(|trigger| trigger.session_trigger_id.as_str())
            .collect::<HashSet<_>>();
        index
            .session_triggers
            .retain(|trigger| !removed_ids.contains(trigger.session_trigger_id.as_str()));
        index
            .runs
            .retain(|run| !removed_ids.contains(run.session_trigger_id.as_str()));
        self.commit(index)?;
        drop(guard);
        self.notify_restart();
        Ok(removed)
    }

    pub fn recover_interrupted_runs(&self) -> Result<Vec<String>, SessionTriggerStoreError> {
        let interrupted = self
            .load()?
            .runs
            .into_iter()
            .filter(|run| {
                matches!(
                    run.status,
                    SessionTriggerRunStatus::Reserved | SessionTriggerRunStatus::Running
                )
            })
            .map(|run| run.run_id)
            .collect::<Vec<_>>();
        for run_id in &interrupted {
            let delivery = self
                .load()?
                .runs
                .into_iter()
                .find(|run| &run.run_id == run_id)
                .and_then(|run| run.delivery)
                .map(|delivery| TriggerDelivery {
                    state: TriggerDeliveryState::Unknown,
                    ..delivery
                });
            let _ = self.settle_run(
                run_id,
                SessionTriggerRunStatus::Unknown,
                Some("Controlled instance restarted before the run was settled."),
                delivery,
            );
        }
        Ok(interrupted)
    }

    pub fn uncertain_deliveries(&self) -> Result<Vec<SessionTriggerRun>, SessionTriggerStoreError> {
        Ok(self
            .load()?
            .runs
            .into_iter()
            .filter(|run| {
                run.status == SessionTriggerRunStatus::Unknown
                    && run.delivery.as_ref().is_some_and(|delivery| {
                        delivery.message_id.is_some()
                            && delivery.state != TriggerDeliveryState::Written
                    })
            })
            .collect())
    }

    pub fn reconcile_delivery(
        &self,
        run_id: &str,
        state: TriggerDeliveryState,
    ) -> Result<Option<(Option<SessionTrigger>, SessionTriggerRun)>, SessionTriggerStoreError> {
        let _guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut index = self.load_locked()?;
        let Some(run) = index.runs.iter().find(|run| run.run_id == run_id).cloned() else {
            return Ok(None);
        };
        let Some(delivery) = run.delivery.as_ref() else {
            return Ok(None);
        };
        if run.status != SessionTriggerRunStatus::Unknown || delivery.message_id.is_none() {
            return Ok(None);
        }
        let trigger = index
            .session_triggers
            .iter()
            .find(|trigger| trigger.session_trigger_id == run.session_trigger_id)
            .cloned();
        if delivery.state == state {
            return Ok(Some((trigger, run)));
        }
        let updated = SessionTriggerRun {
            delivery: Some(TriggerDelivery {
                state,
                ..delivery.clone()
            }),
            ..run
        };
        index.runs = index
            .runs
            .into_iter()
            .map(|entry| {
                if entry.run_id == run_id {
                    updated.clone()
                } else {
                    entry
                }
            })
            .collect();
        self.commit(index)?;
        Ok(Some((trigger, updated)))
    }

    pub fn get_pending(
        &self,
        session_trigger_id: &str,
    ) -> Result<Option<SessionTriggerPendingEvent>, SessionTriggerStoreError> {
        Ok(self
            .load_stored()?
            .scheduling
            .pending
            .get(session_trigger_id)
            .cloned())
    }

    pub fn has_pending(&self, session_trigger_id: &str) -> Result<bool, SessionTriggerStoreError> {
        Ok(self
            .load_stored()?
            .scheduling
            .pending
            .contains_key(session_trigger_id))
    }

    pub fn pending_session_trigger_ids(&self) -> Result<Vec<String>, SessionTriggerStoreError> {
        Ok(self
            .load_stored()?
            .scheduling
            .pending
            .keys()
            .cloned()
            .collect())
    }

    pub fn cooldown_anchor(
        &self,
        session_trigger_id: &str,
    ) -> Result<Option<String>, SessionTriggerStoreError> {
        Ok(self
            .load_stored()?
            .scheduling
            .cooldown_anchors
            .get(session_trigger_id)
            .cloned())
    }

    pub fn require_admissible_trigger(
        &self,
        session_trigger_id: &str,
    ) -> Result<SessionTrigger, SessionTriggerStoreError> {
        let _guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut stored = self.load_stored_locked()?;
        let Some(trigger) = stored
            .index
            .session_triggers
            .iter()
            .find(|trigger| trigger.session_trigger_id == session_trigger_id)
            .cloned()
        else {
            return Err(SessionTriggerStoreError::NotFound(
                "Session trigger not found.".to_string(),
            ));
        };
        let timestamp = now_iso();
        let now_ms = chrono::Utc::now().timestamp_millis();
        if trigger
            .expires_at
            .as_deref()
            .and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
            .is_some_and(|value| value.timestamp_millis() <= now_ms)
        {
            if !matches!(
                trigger.state,
                SessionTriggerState::Expired | SessionTriggerState::Cancelled
            ) {
                if let Some(entry) = stored
                    .index
                    .session_triggers
                    .iter_mut()
                    .find(|entry| entry.session_trigger_id == session_trigger_id)
                {
                    entry.state = SessionTriggerState::Expired;
                    entry.updated_at = timestamp;
                }
                self.commit_stored(stored)?;
            }
            return Err(SessionTriggerStoreError::Conflict(
                "Session trigger expired.".to_string(),
            ));
        }
        if !trigger.is_runnable() {
            return Err(SessionTriggerStoreError::Conflict(format!(
                "Session trigger is inactive: {:?}.",
                trigger.state
            )));
        }
        if trigger
            .max_runs
            .is_some_and(|max_runs| trigger.runs_accepted >= max_runs)
        {
            if trigger.active_run_ids.is_empty() {
                if let Some(entry) = stored
                    .index
                    .session_triggers
                    .iter_mut()
                    .find(|entry| entry.session_trigger_id == session_trigger_id)
                {
                    entry.state = SessionTriggerState::Exhausted;
                    entry.updated_at = timestamp;
                }
                self.commit_stored(stored)?;
            }
            return Err(SessionTriggerStoreError::Conflict(
                "Session trigger exhausted.".to_string(),
            ));
        }
        Ok(trigger)
    }

    pub fn schedule_pending(
        &self,
        input: SchedulePendingInput,
    ) -> Result<PendingScheduleResult, SessionTriggerStoreError> {
        let _guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut stored = self.load_stored_locked()?;
        let Some(trigger) = stored
            .index
            .session_triggers
            .iter()
            .find(|trigger| trigger.session_trigger_id == input.session_trigger_id)
            .cloned()
        else {
            return Err(SessionTriggerStoreError::NotFound(
                "Session trigger not found.".to_string(),
            ));
        };
        let existing_pending = stored
            .scheduling
            .pending
            .get(&trigger.session_trigger_id)
            .cloned();
        let dedupe_key =
            source_dedupe_key(input.event_key.as_deref(), input.source_event_id.as_deref());
        if dedupe_key.as_deref().is_some_and(|dedupe_key| {
            existing_pending
                .as_ref()
                .is_some_and(|pending| pending.dedupe_keys.iter().any(|key| key == dedupe_key))
                || stored.index.source_receipts.iter().any(|receipt| {
                    receipt.session_trigger_id == trigger.session_trigger_id
                        && receipt.dedupe_key == dedupe_key
                })
        }) {
            if let Some(pending) = existing_pending {
                return Ok(PendingScheduleResult {
                    trigger,
                    pending,
                    merged: false,
                    duplicate: true,
                });
            }
            return Err(SessionTriggerStoreError::DuplicateSourceEvent(
                "This source event already produced a run for the SessionTrigger.".to_string(),
            ));
        }
        let timestamp = now_iso();
        let now_ms = chrono::Utc::now().timestamp_millis();
        if trigger
            .expires_at
            .as_deref()
            .and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
            .is_some_and(|value| value.timestamp_millis() <= now_ms)
        {
            stored
                .scheduling
                .pending
                .remove(&trigger.session_trigger_id);
            if !matches!(
                trigger.state,
                SessionTriggerState::Expired | SessionTriggerState::Cancelled
            ) {
                if let Some(entry) = stored
                    .index
                    .session_triggers
                    .iter_mut()
                    .find(|entry| entry.session_trigger_id == trigger.session_trigger_id)
                {
                    entry.state = SessionTriggerState::Expired;
                    entry.updated_at = timestamp;
                }
            }
            self.commit_stored(stored)?;
            return Err(SessionTriggerStoreError::Conflict(
                "Session trigger expired.".to_string(),
            ));
        }
        if !trigger.is_runnable() {
            return Err(SessionTriggerStoreError::Conflict(format!(
                "Session trigger is inactive: {:?}.",
                trigger.state
            )));
        }
        if trigger
            .max_runs
            .is_some_and(|max_runs| trigger.runs_accepted >= max_runs)
        {
            let removed = stored
                .scheduling
                .pending
                .remove(&trigger.session_trigger_id)
                .is_some();
            let mut changed = removed;
            if trigger.active_run_ids.is_empty() {
                if let Some(entry) = stored
                    .index
                    .session_triggers
                    .iter_mut()
                    .find(|entry| entry.session_trigger_id == trigger.session_trigger_id)
                {
                    entry.state = SessionTriggerState::Exhausted;
                    entry.updated_at = timestamp;
                }
                changed = true;
            }
            if changed {
                self.commit_stored(stored)?;
            }
            return Err(SessionTriggerStoreError::Conflict(
                "Session trigger exhausted.".to_string(),
            ));
        }
        let compatible = existing_pending.as_ref().is_some_and(|pending| {
            pending.definition_hash == trigger.definition_hash
                && pending.target_session_id == trigger.target.ai_session_id
        });
        let pending = if compatible {
            let existing = existing_pending.expect("compatible pending");
            let mut dedupe_keys = existing.dedupe_keys;
            if let Some(dedupe_key) = dedupe_key.as_ref() {
                if !dedupe_keys.contains(dedupe_key) {
                    dedupe_keys.push(dedupe_key.clone());
                }
            }
            SessionTriggerPendingEvent {
                updated_at: timestamp.clone(),
                automatic: existing.automatic || input.automatic,
                event_type: input.event_type,
                event_key: input.event_key,
                source_event_id: input.source_event_id,
                source_cursor: input.source_cursor,
                event_summary: input.event_summary,
                prompt_override: input.prompt_override,
                script_failure: input.script_failure,
                dedupe_keys,
                ..existing
            }
        } else {
            SessionTriggerPendingEvent {
                pending_id: mint_entity_id("pend"),
                since: timestamp.clone(),
                updated_at: timestamp.clone(),
                definition_hash: trigger.definition_hash.clone(),
                target_session_id: trigger.target.ai_session_id.clone(),
                automatic: input.automatic,
                event_type: input.event_type,
                event_key: input.event_key,
                source_event_id: input.source_event_id,
                source_cursor: input.source_cursor,
                event_summary: input.event_summary,
                prompt_override: input.prompt_override,
                script_failure: input.script_failure,
                dedupe_keys: dedupe_key.clone().into_iter().collect(),
            }
        };
        stored
            .scheduling
            .pending
            .insert(trigger.session_trigger_id.clone(), pending.clone());
        if let Some(dedupe_key) = dedupe_key {
            if !stored.index.source_receipts.iter().any(|receipt| {
                receipt.session_trigger_id == trigger.session_trigger_id
                    && receipt.dedupe_key == dedupe_key
            }) {
                stored
                    .index
                    .source_receipts
                    .push(SessionTriggerSourceReceipt {
                        session_trigger_id: trigger.session_trigger_id.clone(),
                        dedupe_key,
                        created_at: timestamp,
                    });
            }
        }
        self.commit_stored(stored)?;
        Ok(PendingScheduleResult {
            trigger,
            pending,
            merged: compatible,
            duplicate: false,
        })
    }

    pub fn dispatch_pending_to_run(
        &self,
        session_trigger_id: &str,
    ) -> Result<Option<DispatchPendingRunResult>, SessionTriggerStoreError> {
        let _guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut stored = self.load_stored_locked()?;
        let Some(pending) = stored.scheduling.pending.get(session_trigger_id).cloned() else {
            return Ok(None);
        };
        let trigger = stored
            .index
            .session_triggers
            .iter()
            .find(|entry| entry.session_trigger_id == session_trigger_id)
            .cloned();
        let timestamp = now_iso();
        let now_ms = chrono::Utc::now().timestamp_millis();
        let expired = trigger.as_ref().is_some_and(|trigger| {
            trigger
                .expires_at
                .as_deref()
                .and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
                .is_some_and(|value| value.timestamp_millis() <= now_ms)
        });
        let exhausted = trigger.as_ref().is_some_and(|trigger| {
            trigger
                .max_runs
                .is_some_and(|max_runs| trigger.runs_accepted >= max_runs)
        });
        let valid = trigger.as_ref().is_some_and(|trigger| {
            trigger.is_runnable()
                && !expired
                && !exhausted
                && trigger.definition_hash == pending.definition_hash
                && trigger.target.ai_session_id == pending.target_session_id
        });
        if !valid {
            stored.scheduling.pending.remove(session_trigger_id);
            if let Some(trigger) = trigger.as_ref() {
                if expired || exhausted {
                    if let Some(entry) = stored
                        .index
                        .session_triggers
                        .iter_mut()
                        .find(|entry| entry.session_trigger_id == session_trigger_id)
                    {
                        entry.state = if expired {
                            SessionTriggerState::Expired
                        } else {
                            SessionTriggerState::Exhausted
                        };
                        entry.updated_at = timestamp;
                    }
                }
                let _ = trigger;
            }
            self.commit_stored(stored)?;
            return Ok(None);
        }
        let trigger = trigger.expect("valid trigger");
        let run = SessionTriggerRun {
            run_id: mint_entity_id("run"),
            session_trigger_id: trigger.session_trigger_id.clone(),
            instance_id: self.instance_id.as_ref().clone(),
            event_type: pending.event_type,
            status: SessionTriggerRunStatus::Reserved,
            event_key: pending.event_key.clone(),
            source_event_id: pending.source_event_id.clone(),
            source_cursor: pending.source_cursor.clone(),
            target: trigger.target.clone(),
            prompt_preview: prompt_preview(&trigger.action.prompt_template),
            event_summary: pending.event_summary.clone(),
            error: None,
            delivery: Some(TriggerDelivery {
                request_id: mint_entity_id("trq"),
                message_id: Some(mint_entity_id("msg")),
                state: TriggerDeliveryState::None,
            }),
            quota_consumed: false,
            started_at: timestamp.clone(),
            completed_at: None,
        };
        let updated = SessionTrigger {
            runs_accepted: trigger.runs_accepted + 1,
            active_run_ids: trigger
                .active_run_ids
                .iter()
                .cloned()
                .chain(std::iter::once(run.run_id.clone()))
                .collect(),
            updated_at: timestamp.clone(),
            ..trigger.clone()
        };
        stored.index.session_triggers = stored
            .index
            .session_triggers
            .into_iter()
            .map(|entry| {
                if entry.session_trigger_id == updated.session_trigger_id {
                    updated.clone()
                } else {
                    entry
                }
            })
            .collect();
        stored.index.runs.insert(0, run.clone());
        stored.index.runs.truncate(MAX_SESSION_RUNS);
        stored.scheduling.pending.remove(session_trigger_id);
        if pending.automatic {
            stored
                .scheduling
                .cooldown_anchors
                .insert(session_trigger_id.to_string(), timestamp);
        }
        self.commit_stored(stored)?;
        Ok(Some(DispatchPendingRunResult {
            trigger: updated,
            run,
            pending,
        }))
    }

    pub fn reserve_run(
        &self,
        session_trigger_id: &str,
        event_type: SessionTriggerEventType,
        event_summary: Option<String>,
        source_event_id: Option<String>,
        source_cursor: Option<String>,
    ) -> Result<(SessionTrigger, SessionTriggerRun), SessionTriggerStoreError> {
        self.reserve_run_with(
            session_trigger_id,
            event_type,
            event_summary,
            source_event_id,
            source_cursor,
            None,
            false,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn reserve_run_with(
        &self,
        session_trigger_id: &str,
        event_type: SessionTriggerEventType,
        event_summary: Option<String>,
        source_event_id: Option<String>,
        source_cursor: Option<String>,
        event_key: Option<String>,
        automatic: bool,
    ) -> Result<(SessionTrigger, SessionTriggerRun), SessionTriggerStoreError> {
        let _guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut stored = self.load_stored_locked()?;
        let Some(trigger) = stored
            .index
            .session_triggers
            .iter()
            .find(|trigger| trigger.session_trigger_id == session_trigger_id)
            .cloned()
        else {
            return Err(SessionTriggerStoreError::NotFound(
                "Session trigger not found.".to_string(),
            ));
        };
        let source_dedupe_key = source_dedupe_key(event_key.as_deref(), source_event_id.as_deref());
        if source_dedupe_key.as_deref().is_some_and(|dedupe_key| {
            stored.index.source_receipts.iter().any(|receipt| {
                receipt.session_trigger_id == session_trigger_id && receipt.dedupe_key == dedupe_key
            })
        }) {
            return Err(SessionTriggerStoreError::DuplicateSourceEvent(
                "This source event already produced a run for the SessionTrigger.".to_string(),
            ));
        }
        let timestamp = now_iso();
        if trigger
            .expires_at
            .as_deref()
            .and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
            .is_some_and(|value| value.timestamp_millis() <= chrono::Utc::now().timestamp_millis())
        {
            if let Some(entry) = stored
                .index
                .session_triggers
                .iter_mut()
                .find(|entry| entry.session_trigger_id == session_trigger_id)
            {
                entry.state = SessionTriggerState::Expired;
                entry.updated_at = timestamp;
            }
            self.commit_stored(stored)?;
            return Err(SessionTriggerStoreError::Conflict(
                "Session trigger expired.".to_string(),
            ));
        }
        if trigger.state != SessionTriggerState::Active {
            return Err(SessionTriggerStoreError::Conflict(format!(
                "Session trigger is inactive: {:?}.",
                trigger.state
            )));
        }
        if trigger
            .max_runs
            .is_some_and(|max_runs| trigger.runs_accepted >= max_runs)
        {
            if trigger.active_run_ids.is_empty() {
                if let Some(entry) = stored
                    .index
                    .session_triggers
                    .iter_mut()
                    .find(|entry| entry.session_trigger_id == session_trigger_id)
                {
                    entry.state = SessionTriggerState::Exhausted;
                    entry.updated_at = timestamp;
                }
                self.commit_stored(stored)?;
            }
            return Err(SessionTriggerStoreError::Conflict(
                "Session trigger exhausted.".to_string(),
            ));
        }
        let run = SessionTriggerRun {
            run_id: mint_entity_id("run"),
            session_trigger_id: trigger.session_trigger_id.clone(),
            instance_id: self.instance_id.as_ref().clone(),
            event_type,
            status: SessionTriggerRunStatus::Reserved,
            event_key,
            source_event_id,
            source_cursor,
            target: trigger.target.clone(),
            prompt_preview: prompt_preview(&trigger.action.prompt_template),
            event_summary,
            error: None,
            delivery: Some(TriggerDelivery {
                request_id: mint_entity_id("trq"),
                message_id: Some(mint_entity_id("msg")),
                state: TriggerDeliveryState::None,
            }),
            quota_consumed: false,
            started_at: timestamp.clone(),
            completed_at: None,
        };
        let updated = SessionTrigger {
            runs_accepted: trigger.runs_accepted + 1,
            active_run_ids: trigger
                .active_run_ids
                .iter()
                .cloned()
                .chain(std::iter::once(run.run_id.clone()))
                .collect(),
            updated_at: timestamp,
            ..trigger
        };
        stored.index.session_triggers = stored
            .index
            .session_triggers
            .into_iter()
            .map(|entry| {
                if entry.session_trigger_id == updated.session_trigger_id {
                    updated.clone()
                } else {
                    entry
                }
            })
            .collect();
        stored.index.runs.insert(0, run.clone());
        stored.index.runs.truncate(MAX_SESSION_RUNS);
        if let Some(dedupe_key) = source_dedupe_key {
            if !stored.index.source_receipts.iter().any(|receipt| {
                receipt.session_trigger_id == session_trigger_id && receipt.dedupe_key == dedupe_key
            }) {
                stored
                    .index
                    .source_receipts
                    .push(SessionTriggerSourceReceipt {
                        session_trigger_id: session_trigger_id.to_string(),
                        dedupe_key,
                        created_at: run.started_at.clone(),
                    });
            }
        }
        if automatic {
            stored
                .scheduling
                .cooldown_anchors
                .insert(session_trigger_id.to_string(), run.started_at.clone());
        }
        self.commit_stored(stored)?;
        Ok((updated, run))
    }

    pub fn start_run(&self, run_id: &str) -> Result<SessionTriggerRun, SessionTriggerStoreError> {
        let _guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut index = self.load_locked()?;
        let Some(run) = index.runs.iter().find(|run| run.run_id == run_id).cloned() else {
            return Err(SessionTriggerStoreError::RunNotFound(
                "Trigger run not found.".to_string(),
            ));
        };
        if run.status != SessionTriggerRunStatus::Reserved {
            return Ok(run);
        }
        let started = SessionTriggerRun {
            status: SessionTriggerRunStatus::Running,
            delivery: Some(match run.delivery {
                Some(delivery) => TriggerDelivery {
                    state: TriggerDeliveryState::None,
                    ..delivery
                },
                None => TriggerDelivery {
                    request_id: mint_entity_id("trq"),
                    message_id: Some(mint_entity_id("msg")),
                    state: TriggerDeliveryState::None,
                },
            }),
            ..run
        };
        index.runs = index
            .runs
            .into_iter()
            .map(|entry| {
                if entry.run_id == run_id {
                    started.clone()
                } else {
                    entry
                }
            })
            .collect();
        self.commit(index)?;
        Ok(started)
    }

    pub fn settle_run(
        &self,
        run_id: &str,
        status: SessionTriggerRunStatus,
        error: Option<&str>,
        delivery: Option<TriggerDelivery>,
    ) -> Result<(Option<SessionTrigger>, SessionTriggerRun), SessionTriggerStoreError> {
        let _guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut index = self.load_locked()?;
        let Some(run) = index.runs.iter().find(|run| run.run_id == run_id).cloned() else {
            return Err(SessionTriggerStoreError::RunNotFound(
                "Trigger run not found.".to_string(),
            ));
        };
        let timestamp = now_iso();
        let settled = SessionTriggerRun {
            status,
            error: error.map(str::to_string),
            delivery: delivery.or(run.delivery.clone()),
            quota_consumed: true,
            completed_at: Some(timestamp.clone()),
            ..run.clone()
        };
        let Some(trigger) = index
            .session_triggers
            .iter()
            .find(|trigger| trigger.session_trigger_id == run.session_trigger_id)
            .cloned()
        else {
            index.runs = index
                .runs
                .into_iter()
                .map(|entry| {
                    if entry.run_id == run_id {
                        settled.clone()
                    } else {
                        entry
                    }
                })
                .collect();
            self.commit(index)?;
            return Ok((None, settled));
        };
        let active_run_ids = trigger
            .active_run_ids
            .iter()
            .filter(|entry| entry.as_str() != run_id)
            .cloned()
            .collect::<Vec<_>>();
        let one_shot_complete = is_one_shot_schedule(&trigger.source)
            && trigger.runs_accepted > 0
            && active_run_ids.is_empty();
        let updated = SessionTrigger {
            active_run_ids,
            state: if trigger
                .max_runs
                .is_some_and(|max_runs| trigger.runs_accepted >= max_runs)
                && trigger
                    .active_run_ids
                    .iter()
                    .filter(|entry| entry.as_str() != run_id)
                    .count()
                    == 0
                || one_shot_complete
            {
                SessionTriggerState::Exhausted
            } else {
                trigger.state
            },
            updated_at: timestamp,
            ..trigger
        };
        index.session_triggers = index
            .session_triggers
            .into_iter()
            .map(|entry| {
                if entry.session_trigger_id == updated.session_trigger_id {
                    updated.clone()
                } else {
                    entry
                }
            })
            .collect();
        index.runs = index
            .runs
            .into_iter()
            .map(|entry| {
                if entry.run_id == run_id {
                    settled.clone()
                } else {
                    entry
                }
            })
            .collect();
        self.commit(index)?;
        Ok((Some(updated), settled))
    }

    pub fn skip_run(
        &self,
        session_trigger_id: &str,
        event_type: SessionTriggerEventType,
        event_summary: Option<String>,
        source_event_id: Option<String>,
        source_cursor: Option<String>,
        reason: &str,
    ) -> Result<(SessionTrigger, SessionTriggerRun), SessionTriggerStoreError> {
        self.skip_run_with_key(
            session_trigger_id,
            event_type,
            event_summary,
            source_event_id,
            source_cursor,
            None,
            reason,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn skip_run_with_key(
        &self,
        session_trigger_id: &str,
        event_type: SessionTriggerEventType,
        event_summary: Option<String>,
        source_event_id: Option<String>,
        source_cursor: Option<String>,
        event_key: Option<String>,
        reason: &str,
    ) -> Result<(SessionTrigger, SessionTriggerRun), SessionTriggerStoreError> {
        let _guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut index = self.load_locked()?;
        let Some(trigger) = index
            .session_triggers
            .iter()
            .find(|trigger| trigger.session_trigger_id == session_trigger_id)
            .cloned()
        else {
            return Err(SessionTriggerStoreError::NotFound(
                "Session trigger not found.".to_string(),
            ));
        };
        let source_dedupe_key = source_dedupe_key(event_key.as_deref(), source_event_id.as_deref());
        if source_dedupe_key.as_deref().is_some_and(|dedupe_key| {
            index.source_receipts.iter().any(|receipt| {
                receipt.session_trigger_id == session_trigger_id && receipt.dedupe_key == dedupe_key
            })
        }) {
            return Err(SessionTriggerStoreError::DuplicateSourceEvent(
                "This source event already produced a run for the SessionTrigger.".to_string(),
            ));
        }
        let timestamp = now_iso();
        let run = SessionTriggerRun {
            run_id: mint_entity_id("run"),
            session_trigger_id: trigger.session_trigger_id.clone(),
            instance_id: self.instance_id.as_ref().clone(),
            event_type,
            status: SessionTriggerRunStatus::Skipped,
            event_key,
            source_event_id,
            source_cursor,
            target: trigger.target.clone(),
            prompt_preview: prompt_preview(&trigger.action.prompt_template),
            event_summary,
            error: Some(reason.to_string()),
            delivery: None,
            quota_consumed: false,
            started_at: timestamp.clone(),
            completed_at: Some(timestamp.clone()),
        };
        let updated = SessionTrigger {
            runs_skipped: trigger.runs_skipped + 1,
            updated_at: timestamp,
            ..trigger
        };
        index.session_triggers = index
            .session_triggers
            .into_iter()
            .map(|entry| {
                if entry.session_trigger_id == updated.session_trigger_id {
                    updated.clone()
                } else {
                    entry
                }
            })
            .collect();
        index.runs.insert(0, run.clone());
        index.runs.truncate(MAX_SESSION_RUNS);
        if let Some(dedupe_key) = source_dedupe_key {
            index.source_receipts.push(SessionTriggerSourceReceipt {
                session_trigger_id: session_trigger_id.to_string(),
                dedupe_key,
                created_at: run.started_at.clone(),
            });
        }
        self.commit(index)?;
        Ok((updated, run))
    }

    pub fn propagate(
        &self,
        template_id: &str,
        input: SessionTriggerPropagationInput,
    ) -> Result<SessionTriggerPropagationResult, SessionTriggerStoreError> {
        let guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut index = self.load_locked()?;
        let input_source = super::script_source::normalize_stored_source(
            &input.source,
            self.workspace_root.as_path(),
        );
        let timestamp = now_iso();
        let mut results = Vec::new();
        let mut updates = HashMap::new();
        for item in input.items {
            let Some(trigger) = index
                .session_triggers
                .iter()
                .find(|trigger| trigger.session_trigger_id == item.session_trigger_id)
                .cloned()
            else {
                results.push(propagation_error(
                    &item,
                    "TRIGGER_SESSION_TRIGGER_NOT_FOUND",
                    "The session trigger was not found.",
                    false,
                ));
                continue;
            };
            if trigger.target.ai_session_id != item.session_id
                || trigger
                    .template_ref
                    .as_ref()
                    .is_none_or(|template_ref| template_ref.template_id != template_id)
            {
                results.push(propagation_error(
                    &item,
                    "TRIGGER_SESSION_TRIGGER_NOT_FOUND",
                    "The session trigger is not associated with this template.",
                    false,
                ));
                continue;
            }
            if trigger.is_forked() && !input.include_forked {
                results.push(propagation_error(
                    &item,
                    "TRIGGER_SESSION_TRIGGER_FORKED",
                    "The session trigger was edited after it was applied.",
                    true,
                ));
                continue;
            }
            let policy = normalize_policy(input.policy.clone(), Some(&trigger.policy));
            let source_changed = input_source != trigger.source;
            let (schedule_anchor_at, next_run_at) = if source_changed {
                initial_schedule_times(&input_source, &timestamp)
            } else {
                (
                    trigger.schedule_anchor_at.clone(),
                    trigger.next_run_at.clone(),
                )
            };
            let forked = trigger.is_forked();
            let updated = SessionTrigger {
                source: input_source.clone(),
                source_ref: if matches!(
                    &input_source,
                    TriggerSourceV2::Trigger(TriggerSource::AiSession { .. })
                ) {
                    trigger.source_ref.clone()
                } else {
                    None
                },
                action: input.action.clone(),
                policy: policy.clone(),
                definition_hash: trigger_config_hash_v2(&input_source, &input.action, &policy),
                template_ref: Some(TriggerTemplateRef {
                    template_id: template_id.to_string(),
                    applied_hash: input.definition_hash.clone(),
                    template_name: input.template_name.clone().or_else(|| {
                        trigger
                            .template_ref
                            .as_ref()
                            .and_then(|entry| entry.template_name.clone())
                    }),
                }),
                schedule_anchor_at,
                next_run_at,
                updated_at: timestamp.clone(),
                ..trigger
            };
            results.push(SessionTriggerPropagationItemResult {
                session_id: item.session_id,
                session_trigger_id: item.session_trigger_id,
                updated: true,
                forked,
                error: None,
            });
            updates.insert(updated.session_trigger_id.clone(), updated);
        }
        let changed = !updates.is_empty();
        if changed {
            index.session_triggers = index
                .session_triggers
                .into_iter()
                .map(|trigger| {
                    updates
                        .get(&trigger.session_trigger_id)
                        .cloned()
                        .unwrap_or(trigger)
                })
                .collect();
            self.commit(index)?;
        }
        let revision = self.load_locked()?.revision;
        drop(guard);
        if changed {
            self.notify_restart();
        }
        Ok(SessionTriggerPropagationResult {
            template_id: template_id.to_string(),
            definition_hash: input.definition_hash,
            revision,
            results,
        })
    }

    fn commit(&self, index: TriggerV2Index) -> Result<(), SessionTriggerStoreError> {
        let previous = std::fs::read(self.path.as_path())
            .ok()
            .and_then(|bytes| serde_json::from_slice::<StoredTriggerV2Index>(&bytes).ok())
            .unwrap_or_default();
        self.commit_stored(StoredTriggerV2Index {
            index,
            scheduling: previous.scheduling,
        })
    }

    fn commit_stored(&self, stored: StoredTriggerV2Index) -> Result<(), SessionTriggerStoreError> {
        let mut index = stored.index;
        index.schema_version = 2;
        let previous = std::fs::read(self.path.as_path())
            .ok()
            .and_then(|bytes| serde_json::from_slice::<StoredTriggerV2Index>(&bytes).ok())
            .unwrap_or_default();
        let previous_scheduling = previous.scheduling.clone();
        let revision = index.revision.saturating_add(1);
        index.revision = revision;
        let previous_by_id = previous
            .index
            .session_triggers
            .into_iter()
            .map(|trigger| (trigger.session_trigger_id.clone(), trigger))
            .collect::<HashMap<_, _>>();
        let next_by_id = index
            .session_triggers
            .iter()
            .map(|trigger| (trigger.session_trigger_id.clone(), trigger.clone()))
            .collect::<HashMap<_, _>>();
        let mut changes = Vec::new();
        for (session_trigger_id, trigger) in &next_by_id {
            if previous_by_id.get(session_trigger_id) != Some(trigger) {
                changes.push(SessionTriggerChange {
                    revision,
                    session_id: trigger.target.ai_session_id.clone(),
                    session_trigger_id: session_trigger_id.clone(),
                    change: SessionTriggerChangeKind::Upsert,
                });
            }
        }
        for (session_trigger_id, trigger) in &previous_by_id {
            if next_by_id.contains_key(session_trigger_id) {
                continue;
            }
            changes.push(SessionTriggerChange {
                revision,
                session_id: trigger.target.ai_session_id.clone(),
                session_trigger_id: session_trigger_id.clone(),
                change: SessionTriggerChangeKind::Remove,
            });
        }
        let mut receipt_keys = index
            .request_receipts
            .iter()
            .map(|receipt| request_receipt_key(&receipt.session_id, &receipt.client_request_id))
            .collect::<HashSet<_>>();
        let mut request_receipts = Vec::new();
        let mut remember_request = |trigger: &SessionTrigger| {
            let Some(client_request_id) = trigger.client_request_id.as_deref() else {
                return;
            };
            let key = request_receipt_key(&trigger.target.ai_session_id, client_request_id);
            if !receipt_keys.insert(key) {
                return;
            }
            request_receipts.push(SessionTriggerRequestReceipt {
                session_id: trigger.target.ai_session_id.clone(),
                client_request_id: client_request_id.to_string(),
                session_trigger_id: trigger.session_trigger_id.clone(),
                created_at: trigger.created_at.clone(),
            });
        };
        for trigger in next_by_id.values() {
            remember_request(trigger);
        }
        for (session_trigger_id, trigger) in &previous_by_id {
            if !next_by_id.contains_key(session_trigger_id) {
                remember_request(trigger);
            }
        }
        index.request_receipts.extend(request_receipts);
        let request_receipt_excess = index
            .request_receipts
            .len()
            .saturating_sub(MAX_REQUEST_RECEIPTS);
        if request_receipt_excess > 0 {
            index.request_receipts.drain(0..request_receipt_excess);
        }
        let scheduling = reconcile_scheduling(stored.scheduling, &next_by_id);
        let mut changed_ids = changes
            .iter()
            .map(|change| change.session_trigger_id.clone())
            .collect::<HashSet<_>>();
        let pending_ids = previous_scheduling
            .pending
            .keys()
            .chain(scheduling.pending.keys())
            .cloned()
            .collect::<HashSet<_>>();
        for session_trigger_id in pending_ids {
            if changed_ids.contains(&session_trigger_id)
                || previous_scheduling.pending.get(&session_trigger_id)
                    == scheduling.pending.get(&session_trigger_id)
            {
                continue;
            }
            let Some(trigger) = next_by_id.get(&session_trigger_id) else {
                continue;
            };
            changes.push(SessionTriggerChange {
                revision,
                session_id: trigger.target.ai_session_id.clone(),
                session_trigger_id: session_trigger_id.clone(),
                change: SessionTriggerChangeKind::Upsert,
            });
            changed_ids.insert(session_trigger_id);
        }
        let protected_dedupe_keys = scheduling
            .pending
            .values()
            .flat_map(|pending| pending.dedupe_keys.iter().cloned())
            .collect::<HashSet<_>>();
        index.source_receipts = trim_source_receipts(index.source_receipts, &protected_dedupe_keys);
        index.session_trigger_changes.extend(changes);
        if index.session_trigger_changes.len() > MAX_SESSION_TRIGGER_CHANGES {
            let excess = index.session_trigger_changes.len() - MAX_SESSION_TRIGGER_CHANGES;
            index.session_trigger_changes.drain(0..excess);
        }
        index.runs.truncate(MAX_SESSION_RUNS);
        let stored = StoredTriggerV2Index { index, scheduling };
        write_json_atomic(self.path.as_path(), &stored, Some(0o600))?;
        self.cache_index(&stored);
        self.project_runtime(&stored.index)?;
        Ok(())
    }

    fn cache_index(&self, index: &StoredTriggerV2Index) {
        let Ok(metadata) = std::fs::metadata(self.path.as_path()) else {
            return;
        };
        *self
            .cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(CachedTriggerIndex {
            modified: metadata.modified().ok(),
            len: metadata.len(),
            index: index.clone(),
        });
    }

    pub fn notify_restart(&self) {
        let restart = self
            .restart
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        if let Some(restart) = restart {
            restart();
        }
    }

    fn project_runtime(&self, index: &TriggerV2Index) -> Result<(), SessionTriggerStoreError> {
        let runtime = project_runtime_index(index, self.instance_id.as_str());
        self.runtime_store.replace(runtime)?;
        Ok(())
    }
}

pub fn migrate_legacy_trigger_index(index: &TriggerIndex, instance_id: &str) -> TriggerV2Index {
    let templates = index
        .configs
        .iter()
        .map(|config| TriggerTemplate {
            template_id: mint_entity_id("tpl"),
            definition_hash: config.config_hash.clone(),
            name: config.name.clone(),
            description: config.description.clone(),
            source: TriggerSourceV2::Trigger(config.source.clone()),
            action: config.action.clone(),
            policy: config.policy.clone(),
            created_at: config.created_at.clone(),
            updated_at: config.updated_at.clone(),
        })
        .collect::<Vec<_>>();
    let templates_by_hash = templates
        .iter()
        .map(|template| (template.definition_hash.as_str(), template))
        .collect::<HashMap<_, _>>();
    let mut session_triggers = Vec::new();
    let mut runs = Vec::new();
    for deployment in &index.deployments {
        let Some(template) = templates_by_hash.get(deployment.config_hash.as_str()) else {
            continue;
        };
        let runtime = index
            .runtime
            .iter()
            .find(|entry| entry.key() == deployment.key());
        let trigger = SessionTrigger {
            session_trigger_id: deployment
                .deployment_id
                .clone()
                .unwrap_or_else(|| mint_entity_id("stg")),
            client_request_id: None,
            template_ref: Some(TriggerTemplateRef {
                template_id: template.template_id.clone(),
                applied_hash: template.definition_hash.clone(),
                template_name: Some(template.name.clone()),
            }),
            definition_hash: template.definition_hash.clone(),
            name: template.name.clone(),
            description: template.description.clone(),
            source: template.source.clone(),
            action: template.action.clone(),
            policy: template.policy.clone(),
            target: deployment.target.clone(),
            source_ref: None,
            lifecycle: SessionTriggerLifecycle::Template,
            state: if deployment.enabled {
                SessionTriggerState::Active
            } else {
                SessionTriggerState::Paused
            },
            max_runs: None,
            runs_accepted: runtime
                .map(|entry| entry.run_count as u32)
                .unwrap_or_default(),
            runs_skipped: runtime
                .map(|entry| entry.skipped_count as u32)
                .unwrap_or_default(),
            active_run_ids: Vec::new(),
            expires_at: None,
            schedule_anchor_at: matches!(
                template.source,
                TriggerSourceV2::Trigger(TriggerSource::Schedule { .. })
            )
            .then(|| deployment.created_at.clone()),
            next_run_at: None,
            created_at: deployment.created_at.clone(),
            updated_at: deployment.updated_at.clone(),
        };
        session_triggers.push(trigger);
    }
    for run in &index.recent_runs {
        let Some(trigger) = session_triggers.iter().find(|trigger| {
            trigger.session_trigger_id
                == run
                    .deployment_id
                    .as_deref()
                    .unwrap_or(run.config_hash.as_str())
                || (trigger.definition_hash == run.config_hash
                    && trigger.target.ai_session_id == run.target.ai_session_id)
        }) else {
            continue;
        };
        runs.push(SessionTriggerRun {
            run_id: mint_entity_id("run"),
            session_trigger_id: trigger.session_trigger_id.clone(),
            instance_id: instance_id.to_string(),
            event_type: match run.event_type {
                TriggerEventType::Manual => SessionTriggerEventType::Manual,
                TriggerEventType::Schedule => SessionTriggerEventType::Schedule,
                TriggerEventType::FileChange => SessionTriggerEventType::FileChange,
                TriggerEventType::AiSession => SessionTriggerEventType::AiSession,
            },
            status: match run.status {
                TriggerRunStatus::Started => SessionTriggerRunStatus::Running,
                TriggerRunStatus::Completed => SessionTriggerRunStatus::Completed,
                TriggerRunStatus::Failed => SessionTriggerRunStatus::Failed,
                TriggerRunStatus::Skipped => SessionTriggerRunStatus::Skipped,
            },
            event_key: None,
            source_event_id: None,
            source_cursor: None,
            target: run.target.clone(),
            prompt_preview: run.prompt_preview.clone(),
            event_summary: run.event_summary.clone(),
            error: run.error.clone(),
            delivery: None,
            quota_consumed: matches!(
                run.status,
                TriggerRunStatus::Completed | TriggerRunStatus::Failed
            ),
            started_at: run.started_at.clone(),
            completed_at: run.completed_at.clone(),
        });
    }
    TriggerV2Index {
        schema_version: 2,
        revision: 1,
        templates,
        session_triggers,
        runs: runs.into_iter().take(MAX_SESSION_RUNS).collect(),
        session_trigger_changes: Vec::new(),
        request_receipts: Vec::new(),
        source_receipts: Vec::new(),
    }
}

pub fn project_trigger_v1_index(index: &TriggerV2Index, instance_id: &str) -> TriggerIndex {
    let templates_by_id = index
        .templates
        .iter()
        .map(|template| (template.template_id.as_str(), template))
        .collect::<HashMap<_, _>>();
    let mut configs = BTreeMap::new();
    for template in &index.templates {
        if let Some(config) = template.runtime_config() {
            match configs.entry(config.config_hash.clone()) {
                std::collections::btree_map::Entry::Vacant(entry) => {
                    entry.insert(config);
                }
                std::collections::btree_map::Entry::Occupied(mut entry) => {
                    if config.updated_at >= entry.get().updated_at {
                        entry.insert(config);
                    }
                }
            }
        }
    }
    let mut projected = Vec::new();
    for trigger in &index.session_triggers {
        if trigger.lifecycle != SessionTriggerLifecycle::Template {
            continue;
        }
        let Some(template_ref) = trigger.template_ref.as_ref() else {
            continue;
        };
        let (config_hash, config) =
            if let Some(template) = templates_by_id.get(template_ref.template_id.as_str()) {
                let Some(config) = template.runtime_config() else {
                    continue;
                };
                (config.config_hash.clone(), config)
            } else {
                let Some(config) = trigger.runtime_config() else {
                    continue;
                };
                (template_ref.applied_hash.clone(), config)
            };
        configs.entry(config_hash.clone()).or_insert(config);
        projected.push((trigger, config_hash));
    }
    let runs_by_trigger = index.runs.iter().fold(HashMap::new(), |mut acc, run| {
        acc.entry(run.session_trigger_id.as_str())
            .or_insert_with(Vec::new)
            .push(run);
        acc
    });
    TriggerIndex {
        schema_version: 1,
        revision: index.revision,
        configs: configs.into_values().collect(),
        deployments: projected
            .iter()
            .map(|(trigger, config_hash)| TriggerDeployment {
                config_hash: config_hash.clone(),
                deployment_id: Some(trigger.session_trigger_id.clone()),
                instance_id: instance_id.to_string(),
                origin: TriggerDeploymentOrigin::ControlledInstance,
                enabled: trigger.state == SessionTriggerState::Active,
                target: trigger.target.clone(),
                local_name: Some(trigger.name.clone()),
                created_at: trigger.created_at.clone(),
                updated_at: trigger.updated_at.clone(),
            })
            .collect(),
        runtime: projected
            .iter()
            .map(|(trigger, config_hash)| TriggerRuntimeState {
                config_hash: config_hash.clone(),
                deployment_id: Some(trigger.session_trigger_id.clone()),
                instance_id: instance_id.to_string(),
                status: runtime_status(trigger),
                last_triggered_at: runs_by_trigger
                    .get(trigger.session_trigger_id.as_str())
                    .and_then(|runs| runs.first())
                    .map(|run| run.started_at.clone()),
                last_completed_at: runs_by_trigger
                    .get(trigger.session_trigger_id.as_str())
                    .and_then(|runs| runs.iter().find_map(|run| run.completed_at.clone())),
                last_skipped_at: runs_by_trigger
                    .get(trigger.session_trigger_id.as_str())
                    .and_then(|runs| {
                        runs.iter()
                            .find(|run| run.status == SessionTriggerRunStatus::Skipped)
                            .and_then(|run| run.completed_at.clone())
                    }),
                last_error: runs_by_trigger
                    .get(trigger.session_trigger_id.as_str())
                    .and_then(|runs| {
                        runs.iter()
                            .find(|run| {
                                matches!(
                                    run.status,
                                    SessionTriggerRunStatus::Failed
                                        | SessionTriggerRunStatus::Unknown
                                )
                            })
                            .and_then(|run| run.error.clone())
                    }),
                run_count: trigger.runs_accepted as u64,
                skipped_count: trigger.runs_skipped as u64,
            })
            .collect(),
        recent_runs: projected
            .iter()
            .flat_map(|(trigger, config_hash)| {
                runs_by_trigger
                    .get(trigger.session_trigger_id.as_str())
                    .into_iter()
                    .flatten()
                    .map(move |run| v1_run(trigger, run, config_hash, instance_id))
            })
            .take(MAX_TRIGGER_RECENT_RUNS)
            .collect(),
        active_session_trigger_session_ids: active_session_trigger_session_ids(index),
    }
}

fn project_runtime_index(index: &TriggerV2Index, instance_id: &str) -> TriggerIndex {
    let mut configs = BTreeMap::new();
    let mut deployments = Vec::new();
    let mut runtime = Vec::new();
    for trigger in &index.session_triggers {
        let Some(config) = trigger.runtime_config() else {
            continue;
        };
        configs.entry(config.config_hash.clone()).or_insert(config);
        deployments.push(TriggerDeployment {
            config_hash: trigger.definition_hash.clone(),
            deployment_id: Some(trigger.session_trigger_id.clone()),
            instance_id: instance_id.to_string(),
            origin: TriggerDeploymentOrigin::ControlledInstance,
            enabled: trigger.state == SessionTriggerState::Active,
            target: trigger.target.clone(),
            local_name: Some(trigger.name.clone()),
            created_at: trigger.created_at.clone(),
            updated_at: trigger.updated_at.clone(),
        });
        runtime.push(TriggerRuntimeState {
            config_hash: trigger.definition_hash.clone(),
            deployment_id: Some(trigger.session_trigger_id.clone()),
            instance_id: instance_id.to_string(),
            status: runtime_status(trigger),
            last_triggered_at: None,
            last_completed_at: None,
            last_skipped_at: None,
            last_error: None,
            run_count: trigger.runs_accepted as u64,
            skipped_count: trigger.runs_skipped as u64,
        });
    }
    let config_hash_by_trigger = index
        .session_triggers
        .iter()
        .map(|trigger| {
            (
                trigger.session_trigger_id.as_str(),
                trigger.definition_hash.as_str(),
            )
        })
        .collect::<HashMap<_, _>>();
    TriggerIndex {
        schema_version: 1,
        revision: index.revision,
        configs: configs.into_values().collect(),
        deployments,
        runtime,
        recent_runs: index
            .runs
            .iter()
            .filter_map(|run| {
                let trigger = index
                    .session_triggers
                    .iter()
                    .find(|trigger| trigger.session_trigger_id == run.session_trigger_id)?;
                let config_hash =
                    config_hash_by_trigger.get(trigger.session_trigger_id.as_str())?;
                Some(v1_run(trigger, run, config_hash, instance_id))
            })
            .take(MAX_TRIGGER_RECENT_RUNS)
            .collect(),
        active_session_trigger_session_ids: active_session_trigger_session_ids(index),
    }
}

fn active_session_trigger_session_ids(index: &TriggerV2Index) -> Vec<String> {
    let mut session_ids = index
        .session_triggers
        .iter()
        .filter(|trigger| trigger.state == SessionTriggerState::Active)
        .map(|trigger| trigger.target.ai_session_id.clone())
        .collect::<Vec<_>>();
    session_ids.sort();
    session_ids.dedup();
    session_ids
}

fn v1_run(
    trigger: &SessionTrigger,
    run: &SessionTriggerRun,
    config_hash: &str,
    instance_id: &str,
) -> TriggerRun {
    TriggerRun {
        id: run.run_id.clone(),
        config_hash: config_hash.to_string(),
        deployment_id: Some(trigger.session_trigger_id.clone()),
        instance_id: instance_id.to_string(),
        event_type: match run.event_type {
            SessionTriggerEventType::Manual | SessionTriggerEventType::Script => {
                TriggerEventType::Manual
            }
            SessionTriggerEventType::Schedule => TriggerEventType::Schedule,
            SessionTriggerEventType::FileChange => TriggerEventType::FileChange,
            SessionTriggerEventType::AiSession => TriggerEventType::AiSession,
        },
        status: match run.status {
            SessionTriggerRunStatus::Reserved | SessionTriggerRunStatus::Running => {
                TriggerRunStatus::Started
            }
            SessionTriggerRunStatus::Completed => TriggerRunStatus::Completed,
            SessionTriggerRunStatus::Failed | SessionTriggerRunStatus::Unknown => {
                TriggerRunStatus::Failed
            }
            SessionTriggerRunStatus::Skipped => TriggerRunStatus::Skipped,
        },
        target: run.target.clone(),
        prompt_preview: run.prompt_preview.clone(),
        event_summary: run.event_summary.clone(),
        error: run.error.clone(),
        started_at: run.started_at.clone(),
        completed_at: run.completed_at.clone(),
    }
}

fn runtime_status(trigger: &SessionTrigger) -> TriggerRuntimeStatus {
    if !trigger.active_run_ids.is_empty() {
        return TriggerRuntimeStatus::Running;
    }
    if trigger.state == SessionTriggerState::Error {
        return TriggerRuntimeStatus::Error;
    }
    if trigger.state == SessionTriggerState::Active {
        TriggerRuntimeStatus::Idle
    } else {
        TriggerRuntimeStatus::Disabled
    }
}

fn candidate_summary(trigger: &SessionTrigger) -> Option<SessionTriggerCandidate> {
    let template_ref = trigger.template_ref.as_ref()?;
    Some(SessionTriggerCandidate {
        session_id: trigger.target.ai_session_id.clone(),
        session_trigger_id: trigger.session_trigger_id.clone(),
        template_id: template_ref.template_id.clone(),
        template_name: template_ref.template_name.clone(),
        applied_hash: template_ref.applied_hash.clone(),
        definition_hash: trigger.definition_hash.clone(),
        forked: trigger.is_forked(),
        lifecycle: trigger.lifecycle,
        state: trigger.state,
        max_runs: trigger.max_runs,
        runs_accepted: trigger.runs_accepted,
        expires_at: trigger.expires_at.clone(),
    })
}

fn propagation_error(
    item: &controlled_instance_protocol::SessionTriggerPropagationItem,
    code: &str,
    message: &str,
    forked: bool,
) -> SessionTriggerPropagationItemResult {
    SessionTriggerPropagationItemResult {
        session_id: item.session_id.clone(),
        session_trigger_id: item.session_trigger_id.clone(),
        updated: false,
        forked,
        error: Some(
            controlled_instance_protocol::SessionTriggerPropagationItemError {
                code: code.to_string(),
                message: message.to_string(),
            },
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::triggers::TriggerStore;
    use controlled_instance_protocol::{
        ScriptTriggerSource, ScriptTriggerSourceType, SessionTriggerPropagationItem, TriggerAction,
        TriggerAiSessionStatus, TriggerCreateInput, TriggerDeploymentCreateInput,
        TriggerScheduleKind, TriggerSourceRef, TriggerTarget, TriggerWhenBusy,
    };

    fn schedule_source(interval_ms: u64) -> TriggerSourceV2 {
        TriggerSourceV2::Trigger(TriggerSource::Schedule {
            schedule_kind: TriggerScheduleKind::Interval,
            interval_ms: Some(interval_ms),
            time_of_day: None,
            timezone: None,
            weekdays: None,
            at: None,
        })
    }

    fn script_source(args: Vec<&str>) -> TriggerSourceV2 {
        TriggerSourceV2::Script(ScriptTriggerSource {
            run_with_instance: None,
            source_type: ScriptTriggerSourceType::Script,
            path: "./run.sh".to_string(),
            args: args.into_iter().map(str::to_string).collect(),
            timeout_ms: None,
            max_output_bytes: None,
        })
    }

    fn action(prompt: &str) -> TriggerAction {
        TriggerAction {
            prompt_template: prompt.to_string(),
        }
    }

    fn template_input(name: &str, interval_ms: u64, prompt: &str) -> TriggerTemplateInput {
        TriggerTemplateInput {
            name: name.to_string(),
            description: None,
            source: Some(schedule_source(interval_ms)),
            action: action(prompt),
            policy: None,
        }
    }

    fn session_input(
        name: &str,
        session_id: &str,
        interval_ms: u64,
        prompt: &str,
        max_runs: Option<u32>,
    ) -> SessionTriggerCreateInput {
        SessionTriggerCreateInput {
            name: name.to_string(),
            description: None,
            source: schedule_source(interval_ms),
            action: action(prompt),
            policy: None,
            target: TriggerTarget::ai_session(session_id),
            source_ref: None,
            max_runs,
            expires_at: None,
            client_request_id: None,
        }
    }

    fn fixture() -> (tempfile::TempDir, SessionTriggerStore) {
        let directory = tempfile::tempdir().expect("tempdir");
        let runtime_store = Arc::new(TriggerStore::new(directory.path(), "instance"));
        let store = SessionTriggerStore::new(
            directory.path(),
            "instance",
            SessionTriggerStoreOptions {
                runtime_store,
                workspace_root: Some(directory.path().to_path_buf()),
            },
        );
        store
            .ensure_initialized()
            .expect("initialize session trigger store");
        (directory, store)
    }

    #[test]
    fn trigger_v1_v2_fixtures_ignore_additive_fields_and_match_node_summary() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../../test/fixtures/trigger-protocol-compatibility.json"
        ))
        .expect("trigger protocol fixture");

        let legacy = crate::triggers::sanitize_stored_trigger_index(fixture["legacyV1"].clone());
        assert_eq!(legacy.revision, 3);
        assert_eq!(legacy.configs.len(), 1);
        assert_eq!(legacy.deployments.len(), 1);
        assert_eq!(legacy.runtime.len(), 1);
        assert_eq!(legacy.recent_runs.len(), 1);

        let migrated = migrate_legacy_trigger_index(&legacy, "inst_compat");
        assert_eq!(migrated.templates.len(), 1);
        assert_eq!(migrated.session_triggers.len(), 1);
        assert_eq!(migrated.runs.len(), 1);
        assert_eq!(migrated.session_triggers[0].runs_accepted, 2);

        let current: TriggerV2Index = serde_json::from_value(fixture["currentV2"].clone())
            .expect("current v2 index with additive fields");
        assert_eq!(current.revision, 12);
        assert_eq!(current.templates.len(), 1);
        assert_eq!(current.session_triggers.len(), 1);
        assert_eq!(current.runs.len(), 2);
        assert_eq!(
            current.runs[0]
                .delivery
                .as_ref()
                .map(|delivery| delivery.state),
            Some(TriggerDeliveryState::Written)
        );
        assert_eq!(
            current.runs[1]
                .delivery
                .as_ref()
                .map(|delivery| delivery.state),
            Some(TriggerDeliveryState::Queued)
        );
        assert_eq!(current.session_triggers[0].policy.max_concurrent_runs, 1);
        let reserialized = serde_json::to_value(&current).expect("reserialize current v2 index");
        assert!(reserialized.get("scheduling").is_none());
    }

    #[test]
    fn session_delta_returns_bounded_changes_and_requires_snapshot_after_journal_gap() {
        let (_directory, store) = fixture();
        let template = store
            .save_template(None, template_input("Delta template", 60_000, "Original"))
            .expect("save template")
            .template;
        let after_template_revision = store.revision().expect("revision");
        let applied = store
            .apply_template(
                &template.template_id,
                SessionTriggerApplyTemplateInput {
                    target: TriggerTarget::ai_session("session-a"),
                    source_ref: None,
                    max_runs: None,
                    expires_at: None,
                    client_request_id: None,
                },
            )
            .expect("apply template")
            .trigger;
        let temporary = store
            .create_session_trigger(
                session_input("Delta temporary", "session-a", 60_000, "Temporary", None),
                None,
                Some(SessionTriggerLifecycle::Temporary),
                false,
            )
            .expect("temporary trigger")
            .trigger;
        store
            .remove_session_trigger(&temporary.session_trigger_id)
            .expect("remove temporary")
            .expect("removed trigger");
        let current = store.revision().expect("current revision");

        let delta = store
            .session_delta("session-a", after_template_revision)
            .expect("session delta");
        assert!(!delta.sync_required);
        assert_eq!(delta.revision, current);
        assert_eq!(
            delta
                .upserts
                .iter()
                .map(|trigger| trigger.trigger.session_trigger_id.as_str())
                .collect::<Vec<_>>(),
            vec![applied.session_trigger_id.as_str()]
        );
        assert_eq!(
            delta.removed_session_trigger_ids,
            vec![temporary.session_trigger_id]
        );
        let empty = store
            .session_delta("session-a", current)
            .expect("empty delta");
        assert!(!empty.sync_required);
        assert!(empty.upserts.is_empty());
        assert!(empty.removed_session_trigger_ids.is_empty());

        let mut index = store.load().expect("index");
        index.session_trigger_changes.clear();
        std::fs::write(
            store.path(),
            serde_json::to_vec(&index).expect("index json"),
        )
        .expect("write index");
        let recovery = store
            .session_delta("session-a", after_template_revision)
            .expect("snapshot recovery");
        assert!(recovery.sync_required);
        assert_eq!(
            recovery
                .upserts
                .iter()
                .map(|trigger| trigger.trigger.session_trigger_id.as_str())
                .collect::<Vec<_>>(),
            vec![applied.session_trigger_id.as_str()]
        );
    }

    #[test]
    fn session_views_expose_pending_until_the_event_is_dispatched() {
        let (_directory, store) = fixture();
        let created = store
            .create_session_trigger(
                session_input("Waiting", "session-a", 60_000, "Continue", None),
                None,
                Some(SessionTriggerLifecycle::Temporary),
                false,
            )
            .expect("create trigger")
            .trigger;
        let before = store.revision().expect("revision before pending");
        let scheduled = store
            .schedule_pending(SchedulePendingInput {
                session_trigger_id: created.session_trigger_id.clone(),
                event_type: SessionTriggerEventType::Schedule,
                event_key: None,
                source_event_id: None,
                source_cursor: None,
                event_summary: Some("wait for idle".to_string()),
                prompt_override: None,
                script_failure: None,
                automatic: true,
            })
            .expect("schedule pending");

        let snapshot = store
            .session_snapshot("session-a")
            .expect("session snapshot");
        let pending_view = &snapshot.triggers[0];
        assert_eq!(pending_view.trigger.state, SessionTriggerState::Active);
        assert_eq!(pending_view.trigger.runs_accepted, 0);
        assert_eq!(pending_view.trigger.runs_skipped, 0);
        assert!(pending_view.trigger.active_run_ids.is_empty());
        assert_eq!(
            pending_view
                .pending
                .as_ref()
                .map(|pending| pending.since.as_str()),
            Some(scheduled.pending.since.as_str())
        );

        let delta = store
            .session_delta("session-a", before)
            .expect("pending session delta");
        let delta_view = delta
            .upserts
            .iter()
            .find(|trigger| trigger.trigger.session_trigger_id == created.session_trigger_id)
            .expect("pending delta view");
        assert_eq!(delta_view.pending, pending_view.pending);

        let dispatched = store
            .dispatch_pending_to_run(&created.session_trigger_id)
            .expect("dispatch pending")
            .expect("dispatched run");
        let settled = store
            .session_snapshot("session-a")
            .expect("settled snapshot");
        let settled_view = &settled.triggers[0];
        assert!(settled_view.pending.is_none());
        assert_eq!(settled_view.trigger.runs_accepted, 1);
        assert_eq!(
            settled_view.trigger.active_run_ids,
            vec![dispatched.run.run_id]
        );
    }

    #[test]
    fn changed_source_with_unchanged_ref_rejects_a_stale_patch_without_a_commit() {
        let (_directory, store) = fixture();
        let original = store
            .create_session_trigger(
                session_input("Original", "ses_target", 60_000, "Continue", None),
                None,
                None,
                false,
            )
            .expect("create trigger")
            .trigger;
        store
            .update_session_trigger(
                &original.session_trigger_id,
                SessionTriggerUpdateInput {
                    source: Some(schedule_source(120_000)),
                    ..Default::default()
                },
            )
            .expect("change source");
        let revision = store.revision().expect("revision");
        let error = store
            .update_session_trigger_with_source_ref(
                &original,
                SessionTriggerUpdateInput {
                    name: Some("Renamed".to_string()),
                    ..Default::default()
                },
                None,
            )
            .expect_err("stale source");
        assert!(matches!(error, SessionTriggerStoreError::SourceChanged));
        assert_eq!(error.code(), "TRIGGER_CONFLICT");
        assert_eq!(error.status_code(), 409);
        assert_eq!(store.revision().expect("revision"), revision);
    }

    #[test]
    fn template_edits_and_deletion_do_not_change_applied_session_triggers() {
        let (_directory, store) = fixture();
        let template = store
            .save_template(None, template_input("Template", 30_000, "Original"))
            .expect("save template")
            .template;
        let applied = store
            .apply_template(
                &template.template_id,
                SessionTriggerApplyTemplateInput {
                    target: TriggerTarget::ai_session("ses_0000000000001"),
                    source_ref: None,
                    max_runs: Some(4),
                    expires_at: None,
                    client_request_id: None,
                },
            )
            .expect("apply template")
            .trigger;
        let edited = store
            .save_template(
                Some(&template.template_id),
                template_input("Template v2", 60_000, "Edited"),
            )
            .expect("edit template")
            .template;
        assert_eq!(edited.template_id, template.template_id);
        assert_ne!(edited.definition_hash, template.definition_hash);
        let unchanged = store
            .get_session_trigger(&applied.session_trigger_id)
            .expect("read applied trigger")
            .expect("applied trigger");
        assert_eq!(unchanged.definition_hash, applied.definition_hash);
        assert_eq!(unchanged.action.prompt_template, "Original");
        assert_eq!(unchanged.max_runs, Some(4));

        store
            .delete_template(&template.template_id)
            .expect("delete template")
            .expect("deleted template");
        let retained = store
            .get_session_trigger(&applied.session_trigger_id)
            .expect("read retained trigger")
            .expect("retained trigger");
        assert_eq!(retained.definition_hash, applied.definition_hash);
        let projection =
            project_trigger_v1_index(&store.load().expect("load index"), store.instance_id());
        assert_eq!(projection.deployments.len(), 1);
        assert_eq!(
            projection.deployments[0].deployment_id.as_deref(),
            Some(applied.session_trigger_id.as_str())
        );
    }

    #[test]
    fn the_same_template_produces_independent_session_trigger_ids() {
        let (_directory, store) = fixture();
        let template = store
            .save_template(None, template_input("Template", 30_000, "Original"))
            .expect("save template")
            .template;
        let first = store
            .apply_template(
                &template.template_id,
                SessionTriggerApplyTemplateInput {
                    target: TriggerTarget::ai_session("ses_0000000000001"),
                    source_ref: None,
                    max_runs: None,
                    expires_at: None,
                    client_request_id: None,
                },
            )
            .expect("first apply")
            .trigger;
        let second = store
            .apply_template(
                &template.template_id,
                SessionTriggerApplyTemplateInput {
                    target: TriggerTarget::ai_session("ses_0000000000002"),
                    source_ref: None,
                    max_runs: None,
                    expires_at: None,
                    client_request_id: None,
                },
            )
            .expect("second apply")
            .trigger;
        assert_ne!(first.session_trigger_id, second.session_trigger_id);
        assert_eq!(
            store
                .template_candidates(&template.template_id)
                .expect("candidates")
                .candidates
                .len(),
            2
        );
    }

    #[test]
    fn temporary_triggers_with_identical_content_stay_independent() {
        let (_directory, store) = fixture();
        let first = store
            .create_session_trigger(
                session_input(
                    "Temporary",
                    "ses_0000000000001",
                    30_000,
                    "Reminder",
                    Some(1),
                ),
                None,
                Some(SessionTriggerLifecycle::Temporary),
                true,
            )
            .expect("create temporary trigger");
        assert!(first.created);
        let retry = store
            .create_session_trigger(
                session_input(
                    "Temporary retry",
                    "ses_0000000000001",
                    30_000,
                    "Reminder",
                    Some(1),
                ),
                None,
                Some(SessionTriggerLifecycle::Temporary),
                true,
            )
            .expect("create identical temporary trigger");
        assert!(retry.created);
        assert_ne!(
            retry.trigger.session_trigger_id,
            first.trigger.session_trigger_id
        );
        assert_eq!(retry.trigger.definition_hash, first.trigger.definition_hash);

        let different_time = store
            .create_session_trigger(
                SessionTriggerCreateInput {
                    expires_at: Some("2027-01-01T00:00:00.000Z".to_string()),
                    ..session_input(
                        "Temporary",
                        "ses_0000000000001",
                        30_000,
                        "Reminder",
                        Some(1),
                    )
                },
                None,
                Some(SessionTriggerLifecycle::Temporary),
                true,
            )
            .expect("create separately scheduled temporary trigger");
        assert!(different_time.created);

        let template = store
            .save_template(None, template_input("Template", 30_000, "Reminder"))
            .expect("save template")
            .template;
        for _ in 0..2 {
            assert!(
                store
                    .apply_template(
                        &template.template_id,
                        SessionTriggerApplyTemplateInput {
                            target: TriggerTarget::ai_session("ses_0000000000002"),
                            source_ref: None,
                            max_runs: None,
                            expires_at: None,
                            client_request_id: None,
                        },
                    )
                    .expect("apply template")
                    .created
            );
        }
    }

    #[test]
    fn cleaned_temporary_requests_retain_an_idempotency_receipt() {
        let (_directory, store) = fixture();
        let input = SessionTriggerCreateInput {
            client_request_id: Some("tool-call-1".to_string()),
            ..session_input("Delivered once", "ses_0000000000001", 30_000, "Run", None)
        };
        let created = store
            .create_session_trigger(
                input.clone(),
                None,
                Some(SessionTriggerLifecycle::Temporary),
                true,
            )
            .expect("create trigger")
            .trigger;
        store
            .update_session_trigger(
                &created.session_trigger_id,
                SessionTriggerUpdateInput {
                    state: Some(SessionTriggerState::Cancelled),
                    ..SessionTriggerUpdateInput::default()
                },
            )
            .expect("cancel trigger")
            .expect("cancelled trigger");
        assert_eq!(
            store
                .cleanup_temporary(Some("ses_0000000000001"))
                .expect("cleanup temporary")
                .len(),
            1
        );
        assert!(store
            .get_session_trigger(&created.session_trigger_id)
            .expect("read trigger")
            .is_none());
        assert_eq!(store.load().expect("load index").request_receipts.len(), 1);
        assert_eq!(
            store
                .create_session_trigger(
                    input,
                    None,
                    Some(SessionTriggerLifecycle::Temporary),
                    true,
                )
                .expect_err("settled request must not recreate")
                .code(),
            "TRIGGER_REQUEST_ALREADY_SETTLED"
        );
        assert!(store
            .list_session_triggers("ses_0000000000001")
            .expect("list triggers")
            .is_empty());
    }

    #[test]
    fn missing_runs_use_the_run_not_found_error_code() {
        let (_directory, store) = fixture();
        let start_error = store.start_run("run_missing").expect_err("missing run");
        assert_eq!(start_error.code(), "TRIGGER_RUN_NOT_FOUND");
        let settle_error = store
            .settle_run(
                "run_missing",
                SessionTriggerRunStatus::Completed,
                None,
                None,
            )
            .expect_err("missing run");
        assert_eq!(settle_error.code(), "TRIGGER_RUN_NOT_FOUND");
    }

    #[test]
    fn the_last_run_slot_is_reserved_atomically_and_exhausts_after_settlement() {
        let (_directory, store) = fixture();
        let trigger = store
            .create_session_trigger(
                session_input("Once", "ses_0000000000001", 30_000, "Run", Some(1)),
                None,
                None,
                false,
            )
            .expect("create trigger")
            .trigger;
        let (_reserved, run) = store
            .reserve_run(
                &trigger.session_trigger_id,
                SessionTriggerEventType::Manual,
                None,
                None,
                None,
            )
            .expect("reserve only slot");
        let second = store.reserve_run(
            &trigger.session_trigger_id,
            SessionTriggerEventType::Manual,
            None,
            None,
            None,
        );
        assert!(second.is_err());
        let in_flight = store
            .get_session_trigger(&trigger.session_trigger_id)
            .expect("read trigger")
            .expect("trigger");
        assert_eq!(in_flight.state, SessionTriggerState::Active);
        assert_eq!(in_flight.runs_accepted, 1);
        store
            .settle_run(&run.run_id, SessionTriggerRunStatus::Completed, None, None)
            .expect("settle run");
        let exhausted = store
            .get_session_trigger(&trigger.session_trigger_id)
            .expect("read exhausted trigger")
            .expect("exhausted trigger");
        assert_eq!(exhausted.state, SessionTriggerState::Exhausted);
        assert!(store
            .reserve_run(
                &trigger.session_trigger_id,
                SessionTriggerEventType::Manual,
                None,
                None,
                None,
            )
            .is_err());
    }

    #[test]
    fn skipped_source_events_are_recorded_and_deduplicated_independently_of_run_history() {
        let (_directory, store) = fixture();
        let trigger = store
            .create_session_trigger(
                session_input("Skip", "ses_0000000000001", 30_000, "Run", None),
                None,
                None,
                false,
            )
            .expect("create trigger")
            .trigger;
        let skipped = store
            .skip_run(
                &trigger.session_trigger_id,
                SessionTriggerEventType::AiSession,
                None,
                Some("source-event-1".to_string()),
                Some("cursor-1".to_string()),
                "busy",
            )
            .expect("skip source event");
        assert_eq!(skipped.1.source_event_id.as_deref(), Some("source-event-1"));
        assert_eq!(skipped.1.source_cursor.as_deref(), Some("cursor-1"));
        let index = store.load().expect("load index");
        assert_eq!(index.source_receipts.len(), 1);
        assert_eq!(
            store
                .skip_run(
                    &trigger.session_trigger_id,
                    SessionTriggerEventType::AiSession,
                    None,
                    Some("source-event-1".to_string()),
                    Some("cursor-1".to_string()),
                    "busy",
                )
                .expect_err("duplicate source event")
                .code(),
            "TRIGGER_SOURCE_EVENT_DUPLICATE"
        );
    }

    #[test]
    fn temporary_triggers_do_not_leak_into_the_v1_projection() {
        let (_directory, store) = fixture();
        let template = store
            .save_template(None, template_input("Template", 30_000, "Template"))
            .expect("save template")
            .template;
        let applied = store
            .apply_template(
                &template.template_id,
                SessionTriggerApplyTemplateInput {
                    target: TriggerTarget::ai_session("ses_0000000000001"),
                    source_ref: None,
                    max_runs: None,
                    expires_at: None,
                    client_request_id: None,
                },
            )
            .expect("apply template")
            .trigger;
        let temporary = store
            .create_session_trigger(
                session_input(
                    "Temporary",
                    "ses_0000000000001",
                    15_000,
                    "Temporary prompt",
                    None,
                ),
                None,
                Some(SessionTriggerLifecycle::Temporary),
                false,
            )
            .expect("create temporary")
            .trigger;
        let index = store.load().expect("load index");
        let projection = project_trigger_v1_index(&index, store.instance_id());
        assert_eq!(projection.deployments.len(), 1);
        assert_eq!(
            projection.deployments[0].deployment_id.as_deref(),
            Some(applied.session_trigger_id.as_str())
        );
        assert!(projection
            .deployments
            .iter()
            .all(|deployment| deployment.deployment_id.as_deref()
                != Some(temporary.session_trigger_id.as_str())));
        assert!(!serde_json::to_string(&projection)
            .expect("projection json")
            .contains("Temporary prompt"));
        assert_eq!(
            projection.active_session_trigger_session_ids,
            vec!["ses_0000000000001".to_string()]
        );
    }

    #[test]
    fn v1_presence_projection_only_includes_active_session_triggers() {
        let (_directory, store) = fixture();
        let active = store
            .create_session_trigger(
                session_input("Active", "ses_active", 15_000, "Active", None),
                None,
                Some(SessionTriggerLifecycle::Temporary),
                false,
            )
            .expect("create active");
        let paused = store
            .create_session_trigger(
                session_input("Paused", "ses_paused", 15_000, "Paused", None),
                None,
                Some(SessionTriggerLifecycle::Temporary),
                false,
            )
            .expect("create paused");
        store
            .update_session_trigger(
                &paused.trigger.session_trigger_id,
                SessionTriggerUpdateInput {
                    state: Some(SessionTriggerState::Paused),
                    ..SessionTriggerUpdateInput::default()
                },
            )
            .expect("pause trigger");
        let exhausted = store
            .create_session_trigger(
                session_input("Exhausted", "ses_exhausted", 15_000, "Exhausted", Some(1)),
                None,
                Some(SessionTriggerLifecycle::Temporary),
                false,
            )
            .expect("create exhausted");
        store
            .update_session_trigger(
                &exhausted.trigger.session_trigger_id,
                SessionTriggerUpdateInput {
                    state: Some(SessionTriggerState::Exhausted),
                    ..SessionTriggerUpdateInput::default()
                },
            )
            .expect("exhaust trigger");

        let projection =
            project_trigger_v1_index(&store.load().expect("load index"), store.instance_id());
        assert_eq!(
            projection.active_session_trigger_session_ids,
            vec![active.trigger.target.ai_session_id.clone()]
        );
    }

    #[test]
    fn propagation_preserves_identity_and_excludes_forked_triggers_by_default() {
        let (_directory, store) = fixture();
        let template = store
            .save_template(None, template_input("Template", 30_000, "Original"))
            .expect("save template")
            .template;
        let applied = store
            .apply_template(
                &template.template_id,
                SessionTriggerApplyTemplateInput {
                    target: TriggerTarget::ai_session("ses_0000000000001"),
                    source_ref: None,
                    max_runs: Some(3),
                    expires_at: Some("2027-01-01T00:00:00.000Z".to_string()),
                    client_request_id: None,
                },
            )
            .expect("apply template")
            .trigger;
        let (_reserved, run) = store
            .reserve_run(
                &applied.session_trigger_id,
                SessionTriggerEventType::Manual,
                None,
                None,
                None,
            )
            .expect("reserve run");
        store
            .settle_run(&run.run_id, SessionTriggerRunStatus::Completed, None, None)
            .expect("settle run");
        store
            .update_session_trigger(
                &applied.session_trigger_id,
                SessionTriggerUpdateInput {
                    action: Some(action("Forked")),
                    ..SessionTriggerUpdateInput::default()
                },
            )
            .expect("fork trigger")
            .expect("forked trigger");
        let edited = store
            .save_template(
                Some(&template.template_id),
                template_input("Template v2", 60_000, "Edited"),
            )
            .expect("edit template")
            .template;
        let input = SessionTriggerPropagationInput {
            source: edited.source.clone(),
            action: edited.action.clone(),
            policy: Some(policy_to_input(&edited.policy)),
            definition_hash: edited.definition_hash.clone(),
            template_name: Some(edited.name.clone()),
            items: vec![SessionTriggerPropagationItem {
                session_id: applied.target.ai_session_id.clone(),
                session_trigger_id: applied.session_trigger_id.clone(),
            }],
            include_forked: false,
        };
        let skipped = store
            .propagate(&template.template_id, input.clone())
            .expect("propagate forked");
        assert!(!skipped.results[0].updated);
        assert!(skipped.results[0].forked);
        assert_eq!(
            skipped.results[0]
                .error
                .as_ref()
                .map(|error| error.code.as_str()),
            Some("TRIGGER_SESSION_TRIGGER_FORKED")
        );
        let propagated = store
            .propagate(
                &template.template_id,
                SessionTriggerPropagationInput {
                    include_forked: true,
                    ..input
                },
            )
            .expect("propagate explicitly");
        assert!(propagated.results[0].updated);
        let updated = store
            .get_session_trigger(&applied.session_trigger_id)
            .expect("read propagated trigger")
            .expect("propagated trigger");
        assert_eq!(updated.session_trigger_id, applied.session_trigger_id);
        assert_eq!(updated.target, applied.target);
        assert_eq!(updated.source_ref, applied.source_ref);
        assert_eq!(updated.max_runs, Some(3));
        assert_eq!(updated.runs_accepted, 1);
        assert_eq!(updated.expires_at, applied.expires_at);
        assert_eq!(
            updated
                .template_ref
                .as_ref()
                .map(|template_ref| template_ref.applied_hash.as_str()),
            Some(edited.definition_hash.as_str())
        );
        assert_eq!(updated.action.prompt_template, "Edited");
    }

    #[test]
    fn propagation_keeps_source_ref_only_while_the_source_stays_an_ai_session() {
        let (_directory, store) = fixture();
        let ai_source = TriggerSourceV2::Trigger(TriggerSource::AiSession {
            agent: Some("codex".to_string()),
            statuses: None,
            phases: None,
            events: None,
        });
        let template = store
            .save_template(
                None,
                TriggerTemplateInput {
                    name: "Source".to_string(),
                    description: None,
                    source: Some(ai_source.clone()),
                    action: action("Original"),
                    policy: None,
                },
            )
            .expect("save template")
            .template;
        let applied = store
            .apply_template(
                &template.template_id,
                SessionTriggerApplyTemplateInput {
                    target: TriggerTarget::ai_session("ses_0000000000001"),
                    source_ref: Some(TriggerSourceRef {
                        instance_id: "instance".to_string(),
                        session_id: "ses_0000000000002".to_string(),
                    }),
                    max_runs: None,
                    expires_at: None,
                    client_request_id: None,
                },
            )
            .expect("apply template")
            .trigger;
        let item = SessionTriggerPropagationItem {
            session_id: applied.target.ai_session_id.clone(),
            session_trigger_id: applied.session_trigger_id.clone(),
        };
        let narrowed = store
            .save_template(
                Some(&template.template_id),
                TriggerTemplateInput {
                    name: "Source".to_string(),
                    description: None,
                    source: Some(TriggerSourceV2::Trigger(TriggerSource::AiSession {
                        agent: Some("codex".to_string()),
                        statuses: Some(vec![TriggerAiSessionStatus::Running]),
                        phases: None,
                        events: None,
                    })),
                    action: action("Original"),
                    policy: None,
                },
            )
            .expect("narrow template")
            .template;
        store
            .propagate(
                &template.template_id,
                SessionTriggerPropagationInput {
                    source: narrowed.source.clone(),
                    action: narrowed.action.clone(),
                    policy: None,
                    definition_hash: narrowed.definition_hash.clone(),
                    template_name: None,
                    items: vec![item.clone()],
                    include_forked: false,
                },
            )
            .expect("propagate ai session source");
        assert_eq!(
            store
                .get_session_trigger(&applied.session_trigger_id)
                .expect("read trigger")
                .expect("trigger")
                .source_ref,
            applied.source_ref
        );

        store
            .propagate(
                &template.template_id,
                SessionTriggerPropagationInput {
                    source: schedule_source(60_000),
                    action: action("Original"),
                    policy: None,
                    definition_hash: "trg_replaced_source".to_string(),
                    template_name: None,
                    items: vec![item],
                    include_forked: false,
                },
            )
            .expect("propagate schedule source");
        assert_eq!(
            store
                .get_session_trigger(&applied.session_trigger_id)
                .expect("read trigger")
                .expect("trigger")
                .source_ref,
            None
        );
    }

    #[test]
    fn temporary_script_definitions_preserve_ordered_arguments_without_aggregating() {
        let (directory, store) = fixture();
        let create = |args: Vec<&str>| {
            store.create_session_trigger(
                SessionTriggerCreateInput {
                    name: "Args".to_string(),
                    description: None,
                    source: script_source(args),
                    action: action("Args"),
                    policy: None,
                    target: TriggerTarget::ai_session("ses_0000000000001"),
                    source_ref: None,
                    max_runs: None,
                    expires_at: None,
                    client_request_id: None,
                },
                None,
                Some(SessionTriggerLifecycle::Temporary),
                true,
            )
        };
        let first = create(vec!["alpha", "", "a b", "a b"]).expect("first");
        let same = create(vec!["alpha", "", "a b", "a b"]).expect("same");
        let reordered = create(vec!["", "alpha", "a b", "a b"]).expect("reordered");
        assert!(first.created);
        assert!(same.created);
        assert_ne!(
            same.trigger.session_trigger_id,
            first.trigger.session_trigger_id
        );
        assert!(reordered.created);
        let stored = store
            .get_session_trigger(&first.trigger.session_trigger_id)
            .expect("read trigger")
            .expect("trigger")
            .source;
        let TriggerSourceV2::Script(stored) = stored else {
            panic!("expected a script source");
        };
        assert_eq!(stored.path, "run.sh");
        assert_eq!(stored.args, vec!["alpha", "", "a b", "a b"]);
        assert_eq!(store.load().expect("store").session_triggers.len(), 3);
        drop(directory);
    }

    #[test]
    fn authoritative_session_removal_preserves_other_sessions() {
        let (_directory, store) = fixture();
        let template = store
            .save_template(None, template_input("Template", 30_000, "Original"))
            .expect("save template")
            .template;
        for session_id in ["ses_0000000000001", "ses_0000000000002"] {
            store
                .apply_template(
                    &template.template_id,
                    SessionTriggerApplyTemplateInput {
                        target: TriggerTarget::ai_session(session_id),
                        source_ref: None,
                        max_runs: None,
                        expires_at: None,
                        client_request_id: None,
                    },
                )
                .expect("apply template");
        }
        let removed = store
            .session_removed("ses_0000000000001")
            .expect("remove session triggers");
        assert_eq!(removed.len(), 1);
        assert!(store
            .list_session_triggers("ses_0000000000001")
            .expect("first session")
            .is_empty());
        assert_eq!(
            store
                .list_session_triggers("ses_0000000000002")
                .expect("second session")
                .len(),
            1
        );
    }

    #[test]
    fn authoritative_session_removal_interrupts_in_flight_runs_before_cleanup() {
        let (_directory, store) = fixture();
        let trigger = store
            .create_session_trigger(
                session_input("In flight", "ses_0000000000001", 30_000, "Run", Some(2)),
                None,
                None,
                false,
            )
            .expect("create trigger")
            .trigger;
        let (_reserved, run) = store
            .reserve_run(
                &trigger.session_trigger_id,
                SessionTriggerEventType::Schedule,
                None,
                None,
                None,
            )
            .expect("reserve run");
        store.start_run(&run.run_id).expect("start run");

        let interrupted = store
            .interrupt_session_runs("ses_0000000000001")
            .expect("interrupt runs");
        assert_eq!(interrupted.len(), 1);
        assert_eq!(interrupted[0].1.run_id, run.run_id);
        assert_eq!(interrupted[0].1.status, SessionTriggerRunStatus::Unknown);
        assert!(interrupted[0].1.quota_consumed);
        assert!(interrupted[0].0.active_run_ids.is_empty());
        assert_eq!(
            store
                .load()
                .expect("load")
                .runs
                .iter()
                .find(|entry| entry.run_id == run.run_id)
                .expect("run")
                .status,
            SessionTriggerRunStatus::Unknown
        );

        store
            .session_removed("ses_0000000000001")
            .expect("remove session triggers");
        assert!(store
            .get_session_trigger(&trigger.session_trigger_id)
            .expect("get trigger")
            .is_none());
        assert_eq!(
            store
                .settle_run(&run.run_id, SessionTriggerRunStatus::Completed, None, None)
                .expect_err("settling a deleted run")
                .code(),
            "TRIGGER_RUN_NOT_FOUND"
        );
    }

    #[test]
    fn initialization_migrates_a_legacy_index_and_projects_it_for_runtime() {
        let directory = tempfile::tempdir().expect("tempdir");
        let runtime_store = Arc::new(TriggerStore::new(directory.path(), "instance"));
        runtime_store
            .create(TriggerCreateInput {
                name: "Legacy".to_string(),
                description: None,
                source: TriggerSource::Schedule {
                    schedule_kind: TriggerScheduleKind::Interval,
                    interval_ms: Some(30_000),
                    time_of_day: None,
                    timezone: None,
                    weekdays: None,
                    at: None,
                },
                action: action("Legacy prompt"),
                policy: Some(TriggerPolicyInput {
                    cooldown_ms: None,
                    max_concurrent_runs: Some(1),
                    when_busy: Some(TriggerWhenBusy::Skip),
                }),
                deployment: Some(TriggerDeploymentCreateInput {
                    deployment_id: Some("legacy-deployment".to_string()),
                    origin: None,
                    enabled: None,
                    target: TriggerTarget::ai_session("ses_0000000000001"),
                    local_name: None,
                }),
            })
            .expect("create legacy trigger");
        let store = SessionTriggerStore::new(
            directory.path(),
            "instance",
            SessionTriggerStoreOptions {
                runtime_store: runtime_store.clone(),
                workspace_root: Some(directory.path().to_path_buf()),
            },
        );
        store.ensure_initialized().expect("migrate legacy index");
        let index = store.load().expect("load migrated index");
        assert_eq!(index.schema_version, 2);
        assert_eq!(index.templates.len(), 1);
        assert_eq!(index.session_triggers.len(), 1);
        assert_eq!(
            index.session_triggers[0].session_trigger_id,
            "legacy-deployment"
        );
        assert!(directory.path().join("index.v1-migrated.json").exists());
        assert!(runtime_store.path().exists());
        assert_eq!(
            runtime_store
                .load()
                .expect("legacy index stays readable")
                .configs
                .len(),
            1
        );
        let runtime = runtime_store.load().expect("load runtime projection");
        assert_eq!(runtime.deployments.len(), 1);
        assert_eq!(
            runtime.deployments[0].deployment_id.as_deref(),
            Some("legacy-deployment")
        );
    }
}

fn reconcile_scheduling(
    mut scheduling: SessionTriggerScheduling,
    triggers: &HashMap<String, SessionTrigger>,
) -> SessionTriggerScheduling {
    let now_ms = chrono::Utc::now().timestamp_millis();
    scheduling.pending.retain(|session_trigger_id, event| {
        let Some(trigger) = triggers.get(session_trigger_id) else {
            return false;
        };
        if !trigger.is_runnable() {
            return false;
        }
        if event.definition_hash != trigger.definition_hash {
            return false;
        }
        if event.target_session_id != trigger.target.ai_session_id {
            return false;
        }
        if trigger
            .expires_at
            .as_deref()
            .and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
            .is_some_and(|value| value.timestamp_millis() <= now_ms)
        {
            return false;
        }
        if trigger
            .max_runs
            .is_some_and(|max_runs| trigger.runs_accepted >= max_runs)
        {
            return false;
        }
        true
    });
    scheduling
        .cooldown_anchors
        .retain(|session_trigger_id, _| triggers.contains_key(session_trigger_id));
    scheduling
}

fn trim_source_receipts(
    receipts: Vec<SessionTriggerSourceReceipt>,
    protected_dedupe_keys: &HashSet<String>,
) -> Vec<SessionTriggerSourceReceipt> {
    let mut remaining = MAX_SOURCE_RECEIPTS;
    let mut kept = Vec::new();
    for receipt in receipts.into_iter().rev() {
        if protected_dedupe_keys.contains(&receipt.dedupe_key) {
            kept.push(receipt);
            continue;
        }
        if remaining == 0 {
            continue;
        }
        remaining -= 1;
        kept.push(receipt);
    }
    kept.reverse();
    kept
}

fn source_dedupe_key(event_key: Option<&str>, source_event_id: Option<&str>) -> Option<String> {
    if let Some(source_event_id) = source_event_id {
        return Some(format!("source:{source_event_id}"));
    }
    event_key.map(|event_key| format!("event:{event_key}"))
}

fn preserve_script_lifetime(source: &mut TriggerSourceV2, previous: Option<&TriggerSourceV2>) {
    if let (TriggerSourceV2::Script(script), Some(TriggerSourceV2::Script(previous))) =
        (source, previous)
    {
        script.run_with_instance = script.run_with_instance.or(previous.run_with_instance);
    }
}

fn normalize_policy(
    policy: Option<TriggerPolicyInput>,
    existing: Option<&TriggerPolicy>,
) -> TriggerPolicy {
    TriggerPolicy {
        cooldown_ms: policy
            .as_ref()
            .and_then(|policy| policy.cooldown_ms)
            .or_else(|| existing.and_then(|policy| policy.cooldown_ms)),
        max_concurrent_runs: policy
            .as_ref()
            .and_then(|policy| policy.max_concurrent_runs)
            .or_else(|| existing.map(|policy| policy.max_concurrent_runs))
            .unwrap_or(1),
        when_busy: policy
            .as_ref()
            .and_then(|policy| policy.when_busy)
            .or_else(|| existing.map(|policy| policy.when_busy))
            .unwrap_or(TriggerWhenBusy::Skip),
    }
}

fn policy_to_input(policy: &TriggerPolicy) -> TriggerPolicyInput {
    TriggerPolicyInput {
        cooldown_ms: policy.cooldown_ms,
        max_concurrent_runs: Some(policy.max_concurrent_runs),
        when_busy: Some(policy.when_busy),
    }
}

fn trigger_config_hash_v2(
    source: &TriggerSourceV2,
    action: &TriggerAction,
    policy: &TriggerPolicy,
) -> String {
    let value = serde_json::json!({
        "source": source,
        "action": action,
        "policy": policy,
    });
    let canonical = canonicalize(value);
    let encoded = serde_json::to_vec(&canonical).expect("canonical trigger hash input serializes");
    let hash = Sha256::digest(encoded);
    format!("trg_{}", &hex::encode(hash)[..24])
}

fn is_one_shot_schedule(source: &TriggerSourceV2) -> bool {
    matches!(
        source,
        TriggerSourceV2::Trigger(TriggerSource::Schedule {
            schedule_kind: TriggerScheduleKind::Once,
            ..
        })
    )
}

fn initial_schedule_times(
    source: &TriggerSourceV2,
    timestamp: &str,
) -> (Option<String>, Option<String>) {
    match source {
        TriggerSourceV2::Trigger(TriggerSource::Schedule {
            schedule_kind: TriggerScheduleKind::Once,
            at: Some(at),
            ..
        }) => (Some(at.clone()), Some(at.clone())),
        TriggerSourceV2::Trigger(TriggerSource::Schedule { .. }) => {
            (Some(timestamp.to_string()), None)
        }
        _ => (None, None),
    }
}

fn is_terminal(state: SessionTriggerState) -> bool {
    matches!(
        state,
        SessionTriggerState::Exhausted
            | SessionTriggerState::Expired
            | SessionTriggerState::Cancelled
            | SessionTriggerState::Error
    )
}

fn request_receipt_key(session_id: &str, client_request_id: &str) -> String {
    format!("{session_id}\0{client_request_id}")
}

fn request_receipt<'a>(
    index: &'a TriggerV2Index,
    session_id: &str,
    client_request_id: &str,
) -> Option<&'a SessionTriggerRequestReceipt> {
    index.request_receipts.iter().find(|receipt| {
        receipt.session_id == session_id && receipt.client_request_id == client_request_id
    })
}

fn prompt_preview(value: &str) -> String {
    value.trim().chars().take(500).collect()
}

fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}
