import * as Crypto from 'expo-crypto';
import { File } from 'expo-file-system';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AI_SESSION_DEFAULT_REASONING_EFFORT, type AiSessionModelSelection, type AiSessionPermissionMode, type AiSessionReasoningEffort } from '@task-handoff/protocol/ai-sessions';
import { composerMessage, type ComposerSpan } from '@task-handoff/control-plane-client';
import { mobileThMiniAppsAvailable } from '../../src/th-mini-apps/launch';
import { useInstanceThMiniApps } from '../../src/th-mini-apps/use-instance-th-mini-apps';
import { supportsAiSessionComposerMentionKind, normalizeAiSessionReasoningEffortCapabilities } from '@task-handoff/protocol/ai-session-provider-capabilities';
import { aiSessionMessageText, selectPreferredAiSessionCreationAgent, type AiSessionCatalogModelEntity, type ControlPlaneClient } from '@task-handoff/control-plane-client';
import { directoryAiSessionComposerMentionCapabilities, directoryAiSessionProviderCapability, supportsDirectoryAiSessionAttachmentOnlyMessages, supportsDirectoryAiSessionCreationMentions, supportsDirectoryAiSessionMessageMentions } from '@task-handoff/protocol/control-plane-directory';

import { NewSessionForm } from '../../src/ai-sessions/NewSessionForm';
import { NewWorktreeDialog } from '../../src/ai-sessions/NewWorktreeDialog';
import { newSessionUsesAssistantPortrait } from '../../src/ai-sessions/assistant-story-hero';
import { initialAiSessionFolderId, initialInstanceId, instanceCreateGuidance, sessionProjectChoices, storyAiSessionCreationInstances, type AiSessionFolderOption } from '../../src/ai-sessions/new-session-types';
import { createMobileAiSession, lifecycleGuidance } from '../../src/ai-sessions/session-lifecycle';
import { aiSessionCreationAgentFor, aiSessionCreationPreferencesFor, getAiSessionCreationPreferences, rememberAiSessionCreationAgent, rememberAiSessionCreationPreferences, subscribeAiSessionCreationPreferences } from '../../src/ai-sessions/creation-preferences';
import { resolveAiSessionCreationModelSelection } from '../../src/ai-sessions/model-selection';
import { useSessionModelGroups } from '../../src/ai-sessions/use-session-model-groups';
import { useActiveAiSessionsSnapshot } from '../../src/ai-sessions/use-active-sessions';
import { useStorySessionFolders } from '../../src/ai-sessions/use-story-session-folders';
import { mobilePastedImage, mobilePastedText, uploadMobileAttachment, usableUploadRefs, validateMobileLocalFile, type MobilePendingAttachment } from '../../src/ai-sessions/attachments';
import { isCameraPermissionDeniedError, pickCamera, pickDocument, pickImage, type MobileLocalFile } from '../../src/platform/file-picker';
import { createMobileControlPlaneClient } from '../../src/control-plane/client';
import { useMobileControlPlaneRuntime } from '../../src/control-plane/use-mobile-control-plane-runtime';
import { mobileCreateRequestStore, mobilePermissionStore, mobileProfileStore, mobileSecureStore } from '../../src/control-plane/runtime';
import { useActiveDirectories } from '../../src/directories/use-directories';
import { mobileDirectoryStore } from '../../src/directories/store';
import { useMobileToast } from '../../src/components/MobileToast';
import { ThAssistantPortrait, useAssistantPortraitFollow } from '../../src/components/ThAssistantPortrait';
import { useI18n } from '../../src/i18n';
import { mobileSessionCreationInstanceStore, preferredSessionCreationInstanceId } from '../../src/session-creation/instance-selection';
import { useInstanceScope } from '../../src/instance-scope/use-instance-scope';
import { isMobileFeatureEnabled } from '../../src/platform/build-variant';
import { useActiveStories } from '../../src/stories/use-active-stories';
import {
  aiSessionGitSelection,
  aiSessionWorkspaceSelection,
  aiSessionWorkspaceDialogInitialSelection,
  aiSessionWorkspaceSelectionLabel,
  aiSessionWorkspaceSelectionValue,
  applyWorktreeCreationOutcome,
  createWorkspaceWorktreeForSession,
  initialAiSessionWorkspaceState,
  selectAiSessionWorktree,
  switchAiSessionWorkspaceMode,
  type AiSessionWorkspaceSelectionState,
  type MobileNewWorktreeSelection,
} from '../../src/repository/worktree-selection';
import { invalidateWorktreeInstance, loadWorktreeScope, subscribeToWorktreeForeground } from '../../src/repository/worktree-sync';

export default function NewAiSessionRoute() {
  const insets = useSafeAreaInsets();
  const { locale, t } = useI18n();
  const toast = useMobileToast();
  const { agent: requestedAgent, cwd: requestedCwd, cwdFolderId: requestedCwdFolderId, instanceId: requestedInstanceId, storyId: requestedStoryId, message: requestedMessage, worktreeSessionId: requestedWorktreeSessionId } = useLocalSearchParams<{ agent?: string; cwd?: string; cwdFolderId?: string; instanceId?: string; storyId?: string; message?: string; worktreeSessionId?: string }>();
  const { controlPlaneId, state } = useActiveDirectories();
  const sessions = useActiveAiSessionsSnapshot();
  const runtime = useMobileControlPlaneRuntime();
  const { state: storyListState } = useActiveStories();
  const assistantPortraitFollow = useAssistantPortraitFollow();
  const { scope } = useInstanceScope();
  const [selection, setSelection] = useState<{ instanceId?: string; agent?: string; folderId?: string }>({});
  const [useRequestedDefaults, setUseRequestedDefaults] = useState(true);
  const [message, setMessage] = useState(typeof requestedMessage === 'string' ? requestedMessage : '');
  const [messageMentions, setMessageMentions] = useState<{ scope: string; mentions: ComposerSpan[] }>();
  const [mentionSettings, setMentionSettings] = useState<{ client: ControlPlaneClient; trigger: string }>();
  const [permissionSelection, setPermissionSelection] = useState<{ instanceId: string; mode: AiSessionPermissionMode }>();
  const [savingPermission, setSavingPermission] = useState(false);
  const [modelEntities, setModelEntities] = useState<AiSessionCatalogModelEntity[]>([]);
  const [modelSelectionDraft, setModelSelectionDraft] = useState<{ instanceId: string; agent: string; value: AiSessionModelSelection }>();
  const [reasoningSelection, setReasoningSelection] = useState<{ instanceId: string; agent: string; value: AiSessionReasoningEffort }>();
  const [folderState, setFolderState] = useState<{ controlPlaneId?: string; instanceId: string; folders: AiSessionFolderOption[] }>();
  const [workspaceState, setWorkspaceState] = useState<AiSessionWorkspaceSelectionState>({ mode: 'current-folder' });
  const [worktreeDialogOpen, setWorktreeDialogOpen] = useState(false);
  const [creatingWorktree, setCreatingWorktree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [attachments, setAttachments] = useState<NewSessionLocalAttachment[]>([]);
  const attachmentsRef = useRef(attachments);
  useEffect(() => { attachmentsRef.current = attachments; }, [attachments]);
  const pastedTextSequence = useRef(0);
  const creationPreferences = useSyncExternalStore(subscribeAiSessionCreationPreferences, getAiSessionCreationPreferences, getAiSessionCreationPreferences);
  const showAssistantPortrait = newSessionUsesAssistantPortrait(
    requestedStoryId,
    storyListState.localAssistant,
    isMobileFeatureEnabled('thAssistant'),
  );
  useEffect(() => () => {
    for (const attachment of attachmentsRef.current) {
      if (!attachment.local.temporary) continue;
      try { new File(attachment.local.uri).delete(); } catch { /* Temporary picker or paste cache may already be gone. */ }
    }
  }, []);

  const requestedStory = requestedStoryId
    ? storyListState.stories.find((story) => story.id === requestedStoryId)
    : undefined;
  const assistantSnapshot = requestedStoryId
    && storyListState.localAssistant?.status === 'available'
    && storyListState.localAssistant.snapshot.story.id === requestedStoryId
    ? storyListState.localAssistant.snapshot
    : undefined;
  const assistantFolderId = assistantSnapshot?.assistant.cwdFolderId;
  const creationInstances = storyAiSessionCreationInstances(state.instances, assistantSnapshot
    ? { ownerNodeId: assistantSnapshot.story.ownerNodeId, assistantTargetInstanceId: assistantSnapshot.assistant.targetInstanceId }
    : requestedStory ? { ownerNodeId: requestedStory.ownerNodeId } : undefined);
  const workspaceLocked = Boolean(assistantSnapshot);
  const preferredInstanceId = preferredSessionCreationInstanceId(
    creationInstances,
    requestedInstanceId,
    mobileSessionCreationInstanceStore.read(controlPlaneId, 'ai'),
  );
  const selectedInstanceId = creationInstances.some((instance) => instance.id === selection.instanceId)
    ? selection.instanceId!
    : initialInstanceId(creationInstances, preferredInstanceId);
  const selectedInstance = creationInstances.find((instance) => instance.id === selectedInstanceId);
  const availableAgentIds = selectedInstance?.availableAgents.map((candidate) => candidate.id) ?? [];
  const requestedAgentId = useRequestedDefaults && selectedInstanceId === requestedInstanceId && typeof requestedAgent === 'string'
    ? requestedAgent
    : undefined;
  const explicitAgent = selection.agent && availableAgentIds.includes(selection.agent) ? selection.agent : undefined;
  const agent = selectPreferredAiSessionCreationAgent(
    explicitAgent ?? requestedAgentId,
    aiSessionCreationAgentFor(creationPreferences, controlPlaneId),
    availableAgentIds,
  );
  const folders = folderState?.instanceId === selectedInstanceId && folderState.controlPlaneId === controlPlaneId ? folderState.folders : undefined;
  const creationStory = requestedStoryId && !assistantSnapshot
    ? storyListState.stories.find((story) => story.id === requestedStoryId && story.ownerNodeId === selectedInstance?.nodeId)
    : undefined;
  const storyFolders = useStorySessionFolders(folders ?? [], creationStory);
  const pickerFolders = assistantSnapshot
    ? storyFolders.filter((folder) => folder.cwdFolderId === assistantSnapshot.assistant.cwdFolderId)
    : storyFolders;
  const selectedFolder = workspaceLocked
    ? pickerFolders[0]
    : pickerFolders.find((folder) => selection.instanceId === selectedInstanceId && folder.id === selection.folderId);
  const folderId = selectedFolder?.id;
  const selectedCwdFolderId = selectedFolder?.cwdFolderId;
  const maxFileAttachmentBytes = selectedInstance?.config.aiSessionMaxFileAttachmentBytes;
  const providerCapability = directoryAiSessionProviderCapability(selectedInstance?.capabilities, agent);
  const permissionModes = providerCapability?.permissionModes || [];
  const requestedPermissionMode = permissionSelection?.instanceId === selectedInstanceId
    ? permissionSelection.mode
    : selectedInstance?.config.defaultCodexPermissionMode ?? 'ask';
  const permissionMode = permissionModes.includes(requestedPermissionMode) ? requestedPermissionMode : permissionModes[0] ?? requestedPermissionMode;
  const { modelGroups, builtinLoading } = useSessionModelGroups(selectedInstance, agent, modelEntities, 'create');
  const storedCreationPreferences = aiSessionCreationPreferencesFor(creationPreferences, controlPlaneId, agent);
  const preferences = modelSelectionDraft?.instanceId === selectedInstanceId && modelSelectionDraft.agent === agent
    ? { modelSelection: modelSelectionDraft.value } : storedCreationPreferences;
  const modelSelection = resolveAiSessionCreationModelSelection(modelGroups, preferences, builtinLoading);
  const reasoningCapability = normalizeAiSessionReasoningEffortCapabilities(providerCapability);
  const storedReasoningEffort = storedCreationPreferences.reasoningEffort && (agent === 'codex' || storedCreationPreferences.reasoningEffort !== 'ultra')
    ? storedCreationPreferences.reasoningEffort
    : undefined;
  const selectedReasoningEffort = reasoningSelection?.instanceId === selectedInstanceId && reasoningSelection.agent === agent
    ? reasoningSelection.value
    : undefined;
  const effectiveReasoningEffort = reasoningCapability.selectAtCreate
    ? selectedReasoningEffort ?? storedReasoningEffort ?? (agent === 'codex' ? AI_SESSION_DEFAULT_REASONING_EFFORT : undefined)
    : undefined;

  const guidance = instanceCreateGuidance(selectedInstance)
    ?? (workspaceLocked && folders && !selectedFolder ? t('sessions.noFolders') : undefined);
  useEffect(() => {
    const nodeId = selectedInstance?.nodeId;
    if (!nodeId) return;
    const abort = new AbortController();
    void mobileProfileStore.active().then(async (profile) => {
      if (!profile || profile.identity.controlPlaneId !== controlPlaneId || abort.signal.aborted) return;
      const api = createMobileControlPlaneClient(profile, mobileSecureStore).api;
      const [nextFolders, detailSource] = await Promise.all([
        api.resources.nodeLocalFolders(nodeId, abort.signal),
        api.resources.instanceWorkspaceSource(selectedInstanceId, abort.signal).catch(() => undefined),
      ]);
      if (abort.signal.aborted) return;
      const { source, options: folderOptions, defaultFolderId } = sessionProjectChoices(selectedInstance, detailSource, nextFolders, locale);
      setFolderState({ controlPlaneId, instanceId: selectedInstanceId, folders: folderOptions });
      if (assistantFolderId) return;
      const requestedFolderId = useRequestedDefaults && selectedInstanceId === requestedInstanceId
        ? initialAiSessionFolderId(folderOptions, {
          cwd: requestedCwd,
          cwdFolderId: requestedCwdFolderId,
          runtimeType: selectedInstance?.runtime.type,
          source,
          workspacePath: selectedInstance?.workspace.path,
        })
        : undefined;
      setSelection((current) => {
        const sameInstance = current.instanceId === selectedInstanceId;
        const selectedFolderId = sameInstance && folderOptions.some((folder) => folder.id === current.folderId)
          ? current.folderId
          : requestedFolderId ?? defaultFolderId;
        return {
          instanceId: selectedInstanceId,
          agent: sameInstance ? current.agent : undefined,
          folderId: selectedFolderId,
        };
      });
    }).catch(() => {
      if (!abort.signal.aborted) setFolderState(undefined);
    });
    return () => abort.abort();
  }, [assistantFolderId, controlPlaneId, locale, requestedCwd, requestedCwdFolderId, requestedInstanceId, selectedInstance?.nodeId, selectedInstance?.runtime.type, selectedInstance?.workspace.path, selectedInstanceId, useRequestedDefaults]);

  useEffect(() => {
    const abort = new AbortController();
    void mobileProfileStore.active().then(async (profile) => {
      if (!profile || abort.signal.aborted) return;
      const registry = await createMobileControlPlaneClient(profile, mobileSecureStore).api.resources.models(abort.signal);
      if (abort.signal.aborted) return;
      setModelEntities(registry.models.map((group) => ({ ...group.model, locations: group.locations })));
    }).catch(() => { if (!abort.signal.aborted) setModelEntities([]); });
    return () => abort.abort();
  }, [controlPlaneId]);

  const [workspaceRefreshToken, setWorkspaceRefreshToken] = useState(0);
  useEffect(() => subscribeToWorktreeForeground(() => setWorkspaceRefreshToken((current) => current + 1)), []);
  useEffect(() => {
    if (workspaceLocked || !selectedInstanceId || !selectedCwdFolderId) return;
    const abort = new AbortController();
    void mobileProfileStore.active().then(async (profile) => {
      if (!profile || abort.signal.aborted) return;
      const client = createMobileControlPlaneClient(profile, mobileSecureStore).api;
      const [workspace, inheritedWorktreeId] = await Promise.all([
        loadWorktreeScope(
          { kind: 'session-workspace', instanceId: selectedInstanceId, cwdFolderId: selectedCwdFolderId },
          () => client.aiSessions.workspace(selectedInstanceId, selectedCwdFolderId, abort.signal),
        ),
        useRequestedDefaults && selectedInstanceId === requestedInstanceId
          ? inheritedStoryWorktreeId(client, selectedInstanceId, requestedWorktreeSessionId, abort.signal)
          : undefined,
      ]);
      if (abort.signal.aborted) return;
      setWorkspaceState(initialAiSessionWorkspaceState(selectedInstanceId, folderId, workspace, inheritedWorktreeId));
    }).catch(() => {
      // Compatibility for v0.0.21: an older Control Plane keeps the cwd-only creation flow.
      if (!abort.signal.aborted) setWorkspaceState({ instanceId: selectedInstanceId, folderId, mode: 'current-folder' });
    });
    return () => abort.abort();
  }, [selectedInstanceId, folderId, requestedInstanceId, requestedWorktreeSessionId, selectedCwdFolderId, useRequestedDefaults, workspaceLocked, workspaceRefreshToken]);

  const workspaceMatchesSelection = !workspaceLocked && workspaceState.instanceId === selectedInstanceId && workspaceState.folderId === folderId;
  const workspaceLoading = !workspaceLocked && Boolean(selectedInstanceId && selectedCwdFolderId && !workspaceMatchesSelection);
  const workspaceMode = workspaceMatchesSelection ? workspaceState.mode : 'current-folder';

  const gitSelection = workspaceLocked ? undefined : aiSessionGitSelection(workspaceState, workspaceMatchesSelection);
  const workspaceSelection = workspaceLocked ? undefined : aiSessionWorkspaceSelection(workspaceState, workspaceMatchesSelection);
  const mentionScope = JSON.stringify([controlPlaneId, selectedInstanceId, agent, folderId, selectedFolder?.path, workspaceSelection, gitSelection]);
  const currentMentions = messageMentions?.scope === mentionScope ? messageMentions.mentions : undefined;
  if (messageMentions && !currentMentions) setMessageMentions(undefined);
  const mentionCapabilities = directoryAiSessionComposerMentionCapabilities(selectedInstance?.capabilities, agent);
  const mentionWorkspace = workspaceSelection?.type === 'existing-worktree'
    ? { type: 'worktree' as const, repositoryContextId: workspaceSelection.repositoryContextId, worktreeId: workspaceSelection.worktreeId }
    : workspaceMode === 'current-folder' ? { type: 'current' as const } : undefined;
  const workspaceFiles = Boolean(selectedFolder && mentionWorkspace && !workspaceLoading && supportsDirectoryAiSessionCreationMentions(selectedInstance?.capabilities));
  const miniApps = useInstanceThMiniApps(selectedInstanceId, 'mentions:new', mobileThMiniAppsAvailable(selectedInstance?.capabilities));
  const creationSupportsMentions = Boolean(miniApps.snapshot?.apps.length) || (workspaceFiles && (mentionCapabilities.files || mentionCapabilities.directories))
    || mentionCapabilities.aiSessions || supportsAiSessionComposerMentionKind(mentionCapabilities, 'instance');
  const mentionClient = creationSupportsMentions && runtime.controlPlaneId === controlPlaneId && runtime.phase === 'connected' ? runtime.api : undefined;
  const mentionSettingsReady = mentionSettings?.client === mentionClient ? mentionSettings : undefined;
  const mentionContext = mentionSettingsReady
    ? {
        client: mentionSettingsReady.client, instanceId: selectedInstanceId, cwd: selectedFolder?.path ?? '', directory: state, sessions, miniApps: miniApps.snapshot?.apps,
        capabilities: {
          ...mentionCapabilities, skills: false, plugins: false, apps: false, terminal: false, browserTabs: false,
          files: workspaceFiles && mentionCapabilities.files, directories: workspaceFiles && mentionCapabilities.directories,
        },
        creation: { cwdFolderId: selectedCwdFolderId, workspaceSelection: mentionWorkspace },
      }
    : undefined;
  useEffect(() => {
    if (!mentionClient) return;
    const abort = new AbortController();
    void mentionClient.admin.getSettings(abort.signal).then((settings) => {
      if (!abort.signal.aborted) setMentionSettings({ client: mentionClient, trigger: settings.mentionTrigger });
    }).catch(() => undefined);
    return () => abort.abort();
  }, [mentionClient]);

  const confirmNewWorktree = async (selection: MobileNewWorktreeSelection) => {
    const workspace = workspaceState.workspace;
    if (!workspace?.snapshotId || !selectedInstance || creatingWorktree) return;
    setCreatingWorktree(true);
    try {
      const profile = await mobileProfileStore.active();
      if (!profile) throw new Error('No active Control Plane.');
      const client = createMobileControlPlaneClient(profile, mobileSecureStore).api;
      const outcome = await createWorkspaceWorktreeForSession({
        client,
        instanceId: selectedInstance.id,
        cwdFolderId: selectedFolder?.cwdFolderId,
        workspace,
        selection,
      });
      if (outcome.type === 'created') invalidateWorktreeInstance(selectedInstance.id);
      setWorkspaceState((current) => applyWorktreeCreationOutcome(current, outcome));
      setWorktreeDialogOpen(false);
    } catch (cause) {
      toast.show({ detail: cause instanceof Error ? cause.message : t('sessions.worktreeCreateFailed'), title: t('toast.actionFailed', { action: t('sessions.newWorktree') }), tone: 'error' });
    } finally {
      setCreatingWorktree(false);
    }
  };

  const create = async () => {
    if (!selectedInstance || !controlPlaneId || guidance || !selectedFolder) return;
    setBusy(true);
    try {
      const profile = await mobileProfileStore.active();
      if (!profile || profile.identity.controlPlaneId !== controlPlaneId) throw new Error('No active Control Plane.');
      const composed = composerMessage(message, currentMentions ?? []);
      const prompt = aiSessionMessageText(composed.message, supportsDirectoryAiSessionAttachmentOnlyMessages(selectedInstance.capabilities));
      const references = composed.references.length ? { references: composed.references } : {};
      const spans = composed.mentions.length && supportsDirectoryAiSessionMessageMentions(selectedInstance.capabilities) ? { mentions: composed.mentions } : {};
      const requestInput = {
        agent,
        cwdFolderId: selectedFolder.cwdFolderId,
        gitSelection,
        workspaceSelection,
        message: prompt,
        ...references,
        ...spans,
        permissionMode: permissionModes.includes(permissionMode) ? permissionMode : undefined,
        modelSelection,
        reasoningEffort: effectiveReasoningEffort,
        attachments: attachments.map(({ local }) => ({ kind: local.kind, name: local.name, size: local.size })),
      };
      const requestId = await mobileCreateRequestStore.getOrCreate(controlPlaneId, selectedInstance.id, requestInput, Crypto.randomUUID);
      const client = createMobileControlPlaneClient(profile, mobileSecureStore).api;
      const uploadedAttachments = await Promise.all(attachments.map(async (attachment) => attachment.uploaded?.requestId === requestId && attachment.uploaded.value.phase === 'uploaded'
        ? attachment.uploaded.value
        : uploadMobileAttachment(client, { instanceId: selectedInstance.id, sessionId: requestId, scopeType: 'create-request' }, attachment.local, { maxFileAttachmentBytes, retainImagePreview: true })));
      setAttachments((current) => current.map((attachment) => {
        const index = attachments.findIndex((candidate) => candidate.id === attachment.id);
        return index >= 0 ? { ...attachment, uploaded: { requestId, value: uploadedAttachments[index]! } } : attachment;
      }));
      const result = await createMobileAiSession(client, {
        instance: selectedInstance,
        agent,
        cwdFolderId: selectedFolder.cwdFolderId,
        gitSelection,
        workspaceSelection,
        message: prompt,
        ...references,
        ...spans,
        attachments: usableUploadRefs(uploadedAttachments),
        permissionMode: permissionModes.includes(permissionMode) ? permissionMode : undefined,
        modelSelection,
        reasoningEffort: effectiveReasoningEffort,
        clientRequestId: requestId,
        storyId: typeof requestedStoryId === 'string' ? requestedStoryId : undefined,
      });
      if (permissionModes.includes(permissionMode)) await mobilePermissionStore.write(controlPlaneId, selectedInstance.id, result.aiSessionId, permissionMode).catch(() => undefined);
      await mobileCreateRequestStore.clear(controlPlaneId, selectedInstance.id, requestId);
      router.replace({ pathname: '/sessions/[instanceId]/[sessionId]', params: { instanceId: selectedInstance.id, sessionId: result.aiSessionId } });
    } catch (cause) {
      toast.show({ detail: lifecycleGuidance(cause).message, title: t('toast.actionFailed', { action: t('sessions.create') }), tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const addAttachment = async (source: 'camera' | 'image' | 'file') => {
    try {
      const selected = await (source === 'camera' ? pickCamera() : source === 'image' ? pickImage() : pickDocument());
      if (!selected) return;
      const local = validateMobileLocalFile(selected, maxFileAttachmentBytes);
      setAttachments((current) => [...current, { id: Crypto.randomUUID(), local }]);
    } catch (cause) {
      toast.show({ detail: isCameraPermissionDeniedError(cause) ? t('composer.cameraPermissionRequired') : cause instanceof Error ? cause.message : 'Could not select attachment.', title: t('composer.addAttachment'), tone: 'error' });
    }
  };

  const pasteText = (text: string) => {
    try {
      if (attachments.length >= 6) throw new Error('You can attach at most 6 files.');
      const nextSequence = pastedTextSequence.current + 1;
      const local = validateMobileLocalFile(mobilePastedText(text, nextSequence, maxFileAttachmentBytes), maxFileAttachmentBytes);
      pastedTextSequence.current = nextSequence;
      setAttachments((current) => [...current, { id: Crypto.randomUUID(), local }]);
    } catch (cause) {
      toast.show({ detail: cause instanceof Error ? cause.message : 'Could not attach pasted text.', title: t('composer.addAttachment'), tone: 'error' });
    }
  };

  const pasteImages = (uris: string[]) => {
    try {
      const available = Math.max(0, 6 - attachments.length);
      if (uris.length > available) throw new Error('You can attach at most 6 files.');
      const pasted = uris.map((uri) => ({ id: Crypto.randomUUID(), local: validateMobileLocalFile(mobilePastedImage(uri), maxFileAttachmentBytes) }));
      setAttachments((current) => [...current, ...pasted]);
    } catch (cause) {
      for (const uri of uris) {
        try { new File(uri).delete(); } catch { /* The native wrapper owns only temporary paste files. */ }
      }
      toast.show({ detail: cause instanceof Error ? cause.message : 'Could not paste image.', title: t('composer.addAttachment'), tone: 'error' });
    }
  };

  const removeAttachment = (id: string) => {
    if (busy) return;
    setAttachments((current) => {
      const attachment = current.find((candidate) => candidate.id === id);
      if (attachment?.local.temporary) {
        try { new File(attachment.local.uri).delete(); } catch { /* The picker cache may already be gone. */ }
      }
      return current.filter((candidate) => candidate.id !== id);
    });
  };

  const updatePermissionMode = async (next: AiSessionPermissionMode) => {
    if (!selectedInstance || !permissionModes.includes(next) || !controlPlaneId || savingPermission || next === permissionMode) return;
    const previous = permissionMode;
    setPermissionSelection({ instanceId: selectedInstance.id, mode: next });
    if (agent !== 'codex') return;
    setSavingPermission(true);
    try {
      const profile = await mobileProfileStore.active();
      if (!profile || profile.identity.controlPlaneId !== controlPlaneId) throw new Error('No active Control Plane.');
      const saved = await createMobileControlPlaneClient(profile, mobileSecureStore).api.resources.updateInstanceDefaultPermissionMode(selectedInstance.id, next);
      mobileDirectoryStore.setInstanceDefaultPermissionMode(controlPlaneId, selectedInstance.id, saved);
      setPermissionSelection({ instanceId: selectedInstance.id, mode: saved });
    } catch (cause) {
      setPermissionSelection({ instanceId: selectedInstance.id, mode: previous });
      toast.show({ detail: cause instanceof Error ? cause.message : 'Could not save the default permission mode.', title: t('toast.actionFailed', { action: t('sessions.permission') }), tone: 'error' });
    } finally {
      setSavingPermission(false);
    }
  };

  const form = <NewSessionForm
    key={selectedInstance?.id || 'no-instance'}
    hero={showAssistantPortrait ? <ThAssistantPortrait follow={assistantPortraitFollow.follow} /> : undefined}
    instances={creationInstances}
    nodes={state.nodes}
    selectedInstance={selectedInstance}
    folders={pickerFolders}
    selectedInstanceId={selectedInstanceId}
    selectedAgent={agent}
    selectedFolderId={folderId}
    workspace={workspaceMatchesSelection ? workspaceState.workspace : undefined}
    workspaceMode={workspaceMode}
    workspaceModeLocked={workspaceLocked}
    selectedBranch={workspaceMatchesSelection ? workspaceState.branch : undefined}
    selectedWorktree={workspaceMatchesSelection ? aiSessionWorkspaceSelectionValue(workspaceState) : undefined}
    selectedWorktreeLabel={workspaceMatchesSelection ? aiSessionWorkspaceSelectionLabel(workspaceState) : undefined}
    workspaceLoading={workspaceLoading}
    message={message}
    mentions={currentMentions}
    mentionContext={mentionContext}
    mentionTrigger={mentionSettingsReady?.trigger}
    attachments={attachments.map(({ id, local }) => ({ localId: id, kind: local.kind, name: local.name, size: local.size, textPresentation: local.textPresentation, previewUri: local.kind === 'image' ? local.uri : undefined }))}
      permissionMode={permissionMode}
      permissionModes={permissionModes}
      modelGroups={modelGroups}
      modelSelection={modelSelection}
      reasoningEffort={effectiveReasoningEffort}
      reasoningEffortEnabled={reasoningCapability.selectAtCreate}
      onModelSelectionChange={(value) => {
        setModelSelectionDraft({ instanceId: selectedInstanceId, agent, value });
        void rememberAiSessionCreationPreferences(controlPlaneId, agent, { modelSelection: value });
      }}
      onReasoningEffortChange={(value) => {
        setReasoningSelection({ instanceId: selectedInstanceId, agent, value });
        void rememberAiSessionCreationPreferences(controlPlaneId, agent, { reasoningEffort: value });
      }}
    busy={busy || savingPermission || workspaceLoading}
    disabled={busy || savingPermission || workspaceLoading || Boolean(guidance) || !agent || !selectedFolder || (!message.trim() && !attachments.length) || (workspaceMode === 'worktree' && !workspaceSelection)}
    error={guidance}
    bottomInset={insets.bottom}
    onInstanceChange={(instanceId) => {
      if (scope.kind === 'all') mobileSessionCreationInstanceStore.write(controlPlaneId, 'ai', instanceId);
      setUseRequestedDefaults(false);
      setModelSelectionDraft(undefined);
      setReasoningSelection(undefined);
      setSelection({ instanceId });
    }}
    onAgentChange={(nextAgent) => {
      setModelSelectionDraft(undefined);
      setReasoningSelection(undefined);
      setSelection({ instanceId: selectedInstanceId, agent: nextAgent, folderId });
      void rememberAiSessionCreationAgent(controlPlaneId, nextAgent);
    }}
    onFolderChange={(nextFolderId) => {
      if (!workspaceLocked) setSelection({ instanceId: selectedInstanceId, agent, folderId: nextFolderId });
    }}
    onWorkspaceModeChange={(mode) => {
      if (!workspaceLocked) setWorkspaceState((current) => switchAiSessionWorkspaceMode(current, mode));
    }}
    onBranchChange={(branch) => { if (!workspaceLocked) setWorkspaceState((current) => ({ ...current, branch })); }}
    onWorktreeChange={(value) => { if (!workspaceLocked) setWorkspaceState((current) => selectAiSessionWorktree(current, value)); }}
    onNewWorktree={() => { if (!workspaceLocked) setWorktreeDialogOpen(true); }}
    onMessageChange={(text, mentions) => {
      setMessage(text);
      setMessageMentions(mentions?.length ? { scope: mentionScope, mentions } : undefined);
    }}
    onAddCamera={() => { void addAttachment('camera'); }}
    onAddImage={() => { void addAttachment('image'); }}
    onAddFile={() => { void addAttachment('file'); }}
    onPasteImages={pasteImages}
    onPasteText={pasteText}
    onRemoveAttachment={removeAttachment}
    onPermissionModeChange={(next) => { void updatePermissionMode(next); }}
    onCreate={() => { void create(); }}
  />;

  const content = <>{form}{workspaceMatchesSelection && workspaceState.workspace?.availability === 'available' ? <NewWorktreeDialog
    branches={workspaceState.workspace.branches}
    busy={creatingWorktree}
    confirmLabel={t('sessions.useNewWorktree')}
    defaultStartRef={workspaceState.workspace.currentBranch || 'HEAD'}
    description={t('sessions.newWorktreeDescription')}
    initialSelection={aiSessionWorkspaceDialogInitialSelection(workspaceState)}
    onCancel={() => setWorktreeDialogOpen(false)}
    onConfirm={(selection) => { void confirmNewWorktree(selection); }}
    title={t('sessions.newWorktree')}
    visible={worktreeDialogOpen}
  /> : null}</>;
  return showAssistantPortrait
    ? <View style={{ flex: 1 }} {...assistantPortraitFollow.touchHandlers}>{content}</View>
    : content;
}

/**
 * The Story composer inherits the worktree of the Story session it was opened from.
 * The session's own repository context is the authority for where it runs; a failure
 * is not fatal because the folder defaults still produce a usable composer.
 */
async function inheritedStoryWorktreeId(
  client: ReturnType<typeof createMobileControlPlaneClient>['api'],
  instanceId: string,
  sessionId: string | undefined,
  signal: AbortSignal,
) {
  if (!sessionId) return undefined;
  try {
    const context = await client.repository.context({ instanceId, sessionKind: 'ai-session', sessionId }, { signal });
    return context.currentWorktree?.id;
  } catch {
    return undefined;
  }
}

type NewSessionLocalAttachment = {
  id: string;
  local: MobileLocalFile & { mime: string; size: number };
  uploaded?: { requestId: string; value: MobilePendingAttachment };
};
