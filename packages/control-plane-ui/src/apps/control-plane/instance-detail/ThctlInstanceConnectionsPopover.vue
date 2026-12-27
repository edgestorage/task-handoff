<template>
  <Popover v-if="supported && connectionCount > 0" :open="open" @update:open="setOpen">
    <PopoverTrigger as-child>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        class="thctl-connections-trigger focus-visible:ring-0"
        :aria-label="triggerLabel"
        :title="triggerLabel"
      >
        <Bot :size="16" aria-hidden="true" />
        <span v-if="connectionCount >= 2" class="thctl-connections-count" aria-hidden="true">{{ connectionCount }}</span>
      </Button>
    </PopoverTrigger>
    <PopoverContent
      class="thctl-connections-popover p-0"
      align="end"
      :collision-padding="12"
      :side-offset="8"
    >
      <div class="thctl-connections-summary">
        <header class="thctl-connections-head">
          <span class="thctl-connections-title">
            <Bot :size="15" aria-hidden="true" />
            <span class="thctl-connections-title-copy">
              <strong>{{ t("sessions.thctlConnections.title") }}</strong>
              <small>{{ instanceName }}</small>
            </span>
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            class="thctl-connections-refresh"
            :disabled="loading"
            :aria-label="t('sessions.thctlConnections.refresh')"
            :title="t('sessions.thctlConnections.refresh')"
            @click="refresh"
          >
            <RefreshCw :size="14" :class="{ spinning: loading }" />
          </Button>
        </header>
        <p class="thctl-connections-scope">{{ t("sessions.thctlConnections.scopeHint") }}</p>
        <p class="thctl-connections-scope">{{ t("sessions.thctlConnections.defaultHint") }}</p>
      </div>
      <div v-if="error" class="thctl-connections-error" role="alert">{{ error }}</div>
      <div v-else-if="loading && !snapshot" class="thctl-connections-state" role="status">
        <LoaderCircle :size="15" class="spinning" />
        <span>{{ t("sessions.thctlConnections.loading") }}</span>
      </div>
      <ScrollArea v-else :horizontal="false" class="thctl-connections-scroll">
        <div class="thctl-connections-body">
          <section v-if="snapshot?.pendingRequests.length" class="thctl-connections-section">
            <div class="thctl-connections-section-head">
              <span>{{ t("sessions.thctlConnections.pending") }}</span>
              <small>{{ snapshot.pendingRequests.length }}</small>
            </div>
            <article
              v-for="request in snapshot.pendingRequests"
              :key="request.requestRef"
              class="thctl-connection-card is-pending"
            >
              <div class="thctl-connection-heading">
                <span class="thctl-connection-identity">
                  <strong class="thctl-connection-name" :title="request.requestRef">{{ request.requestRef }}</strong>
                  <small class="thctl-connection-id" :title="request.requesterSessionId">{{ t("sessions.thctlConnections.requester") }} · {{ request.requesterSessionId }}</small>
                </span>
                <span class="thctl-connection-badges">
                  <Badge variant="outline" class="thctl-connection-state" data-state="pending">
                    <span class="thctl-connection-state-dot" aria-hidden="true" />
                    {{ t("sessions.thctlConnections.state.pending") }}
                  </Badge>
                </span>
              </div>
              <dl>
                <div><dt>{{ t("sessions.thctlConnections.expires") }}</dt><dd>{{ formatDate(request.expiresAt) }}</dd></div>
              </dl>
            </article>
          </section>
          <section v-if="snapshot?.connections.length" class="thctl-connections-section">
            <div class="thctl-connections-section-head">
              <span>{{ t("sessions.thctlConnections.authorized") }}</span>
              <small>{{ snapshot.connections.length }}</small>
            </div>
            <article
              v-for="connection in snapshot.connections"
              :key="connection.controlPlaneId"
              class="thctl-connection-card"
              :class="{ 'is-current': connection.controlPlaneId === currentControlPlaneId }"
            >
              <div class="thctl-connection-heading">
                <span class="thctl-connection-identity">
                  <strong class="thctl-connection-name" :title="connection.displayName">{{ connection.displayName }}</strong>
                  <small v-if="connection.address" class="thctl-connection-id" :title="connection.address">{{ connection.address }}</small>
                </span>
                <span class="thctl-connection-badges">
                  <Badge variant="outline" class="thctl-connection-state" :data-state="connection.connection.state">
                    <span class="thctl-connection-state-dot" aria-hidden="true" />
                    {{ t(`sessions.thctlConnections.state.${connection.connection.state}`) }}
                  </Badge>
                  <Badge v-if="connection.controlPlaneId === snapshot?.defaultControlPlaneId" variant="outline" class="thctl-connection-default">
                    {{ t("sessions.thctlConnections.default") }}
                  </Badge>
                  <Badge v-if="connection.controlPlaneId === currentControlPlaneId" variant="outline" class="thctl-connection-self">
                    {{ t("sessions.thctlConnections.thisControlPlane") }}
                  </Badge>
                </span>
              </div>
              <dl>
                <div><dt>{{ t("sessions.thctlConnections.granted") }}</dt><dd>{{ formatDate(connection.grantedAt) }}</dd></div>
                <div v-if="connection.expiresAt"><dt>{{ t("sessions.thctlConnections.expires") }}</dt><dd>{{ formatDate(connection.expiresAt) }}</dd></div>
              </dl>
              <div v-if="connection.controlPlaneId === currentControlPlaneId" class="thctl-connection-actions">
                <Button
                  v-if="defaultSelectionSupported && connection.controlPlaneId !== snapshot?.defaultControlPlaneId"
                  type="button"
                  variant="outline"
                  size="sm"
                  class="thctl-connection-action"
                  :disabled="Boolean(revokingControlPlaneId) || Boolean(settingDefaultControlPlaneId)"
                  @click="setAsDefault(connection)"
                >
                  <span>{{ settingDefaultControlPlaneId === connection.controlPlaneId ? t("sessions.thctlConnections.settingDefault") : t("sessions.thctlConnections.setDefault") }}</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  class="thctl-connection-action thctl-connection-revoke"
                  :disabled="Boolean(revokingControlPlaneId) || Boolean(settingDefaultControlPlaneId)"
                  @click="revoke(connection)"
                >
                  <span>{{ revokingControlPlaneId === connection.controlPlaneId ? t("sessions.thctlConnections.revoking") : t("sessions.thctlConnections.revoke") }}</span>
                </Button>
              </div>
              <p v-else class="thctl-connection-note">{{ t("sessions.thctlConnections.otherControlPlaneHint") }}</p>
            </article>
          </section>
          <div v-if="!snapshot?.pendingRequests.length && !snapshot?.connections.length" class="thctl-connections-state is-empty">
            <Bot :size="18" />
            <span>{{ t("sessions.thctlConnections.empty") }}</span>
            <small>{{ t("sessions.thctlConnections.emptyHint") }}</small>
          </div>
        </div>
      </ScrollArea>
      <div v-if="canConnect" class="thctl-connections-footer">
        <Button
          type="button"
          variant="outline"
          size="sm"
          class="thctl-connection-connect"
          :disabled="connecting || currentConnection?.connection.state === 'connecting'"
          @click="connect"
        >
          <LoaderCircle v-if="connecting || currentConnection?.connection.state === 'connecting'" :size="14" class="spinning" />
          <span>{{ connectLabel }}</span>
        </Button>
      </div>
    </PopoverContent>
  </Popover>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { Bot, LoaderCircle, RefreshCw } from "@lucide/vue";
import {
  supportsThctlInstanceConnections,
  supportsThctlInstanceActiveConnect,
  supportsThctlInstanceDefaultSelection,
} from "@task-handoff/protocol/control-plane";
import type { ThctlInstanceAuthorizedControlPlane } from "@task-handoff/protocol/thctl-instance-connections";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "../../../components/ui/popover";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { sharedControlPlaneClient } from "../../../api/sharedClient";
import { translateApiError } from "../../../i18n/apiError";
import { formatDateTime } from "../../../i18n/presentation";
import type { SupportedLocale } from "../../../i18n/locale";
import { useThctlInstanceConnectionsContext } from "../action-inbox/useThctlInstanceConnections";

const props = defineProps<{
  capabilities?: unknown;
  instanceId: string;
  instanceName: string;
}>();

const { locale, t } = useI18n();
const context = useThctlInstanceConnectionsContext();
const open = ref(false);
const loading = ref(false);
const error = ref("");
const currentControlPlaneId = ref("");
const revokingControlPlaneId = ref("");
const settingDefaultControlPlaneId = ref("");
const connecting = ref(false);

const supported = computed(() => Boolean(context && supportsThctlInstanceConnections(props.capabilities)));
const defaultSelectionSupported = computed(() => Boolean(context && supportsThctlInstanceDefaultSelection(props.capabilities)));
const activeConnectSupported = computed(() => Boolean(context && supportsThctlInstanceActiveConnect(props.capabilities)));
const snapshot = computed(() => context?.snapshots.value[props.instanceId]);
const connectionCount = computed(() => snapshot.value?.connections.length || 0);
const pendingCount = computed(() => snapshot.value?.pendingRequests.length || 0);
const currentConnection = computed(() => snapshot.value?.connections.find(
  (connection) => connection.controlPlaneId === currentControlPlaneId.value,
));
const canConnect = computed(() => activeConnectSupported.value
  && Boolean(currentControlPlaneId.value)
  && (!currentConnection.value || currentConnection.value.connection.state !== "connected"));
const connectLabel = computed(() => {
  if (connecting.value || currentConnection.value?.connection.state === "connecting") return t("sessions.thctlConnections.connecting");
  return currentConnection.value ? t("sessions.thctlConnections.reconnect") : t("sessions.thctlConnections.activeConnect");
});
const triggerLabel = computed(() => pendingCount.value
  ? t("sessions.thctlConnections.triggerPending", { count: connectionCount.value, pending: pendingCount.value })
  : t("sessions.thctlConnections.trigger", { count: connectionCount.value }));

const formatDate = (value: string) => formatDateTime(value, locale.value as SupportedLocale);

async function refresh() {
  if (!context || loading.value) return;
  loading.value = true;
  error.value = "";
  try {
    const [recovered, identity] = await Promise.all([
      context.refresh(props.instanceId),
      currentControlPlaneId.value
        ? Promise.resolve(undefined)
        : sharedControlPlaneClient.auth.identity(),
    ]);
    if (!recovered) throw new Error(t("sessions.thctlConnections.loadFailed"));
    if (identity) currentControlPlaneId.value = identity.data.payload.controlPlaneId;
  } catch (caught) {
    error.value = translateApiError(caught, t, t("sessions.thctlConnections.loadFailed"));
  } finally {
    loading.value = false;
  }
}

function setOpen(value: boolean) {
  open.value = value;
  if (value) void refresh();
}

async function revoke(connection: ThctlInstanceAuthorizedControlPlane) {
  if (!context || revokingControlPlaneId.value) return;
  if (!window.confirm(t("sessions.thctlConnections.revokeConfirm", { name: connection.displayName }))) return;
  revokingControlPlaneId.value = connection.controlPlaneId;
  error.value = "";
  try {
    await context.revoke(props.instanceId, connection);
  } catch (caught) {
    error.value = translateApiError(caught, t, t("sessions.thctlConnections.revokeFailed"));
    await context.refresh(props.instanceId).catch(() => undefined);
  } finally {
    revokingControlPlaneId.value = "";
  }
}

async function setAsDefault(connection: ThctlInstanceAuthorizedControlPlane) {
  if (!context || settingDefaultControlPlaneId.value || revokingControlPlaneId.value) return;
  settingDefaultControlPlaneId.value = connection.controlPlaneId;
  error.value = "";
  try {
    await context.setDefault(props.instanceId);
  } catch (caught) {
    error.value = translateApiError(caught, t, t("sessions.thctlConnections.setDefaultFailed"));
    await context.refresh(props.instanceId).catch(() => undefined);
  } finally {
    settingDefaultControlPlaneId.value = "";
  }
}

async function connect() {
  if (!context || connecting.value) return;
  connecting.value = true;
  error.value = "";
  try {
    await context.connect(props.instanceId);
  } catch (caught) {
    error.value = translateApiError(caught, t, t("sessions.thctlConnections.connectFailed"));
    await context.refresh(props.instanceId).catch(() => undefined);
  } finally {
    connecting.value = false;
  }
}
</script>

<style scoped>
.thctl-connections-trigger {
  position: relative;
}

.thctl-connections-count {
  position: absolute;
  top: -5px;
  right: -5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 14px;
  height: 14px;
  box-sizing: border-box;
  border: 1px solid var(--surface-subtle);
  border-radius: 999px;
  background: var(--brand-accent-fill);
  color: var(--white);
  font-size: 9px;
  font-weight: 500;
  line-height: 1;
  padding: 0 3px;
}

:global(.thctl-connections-popover) {
  display: flex;
  width: min(360px, var(--reka-popover-content-available-width, calc(100vw - 24px)));
  max-height: min(520px, var(--reka-popover-content-available-height, calc(100vh - 24px)));
  flex-direction: column;
  overflow: hidden;
  border-color: var(--line-strong);
  background: var(--surface-overlay);
  color: var(--text);
  padding: 0;
}

.thctl-connections-summary {
  display: grid;
  flex: 0 0 auto;
  gap: 8px;
  border-bottom: 1px solid var(--line-subtle);
  padding: 12px;
}

.thctl-connections-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.thctl-connections-title {
  display: flex;
  flex: 1 1 auto;
  align-items: flex-start;
  gap: 7px;
  min-width: 0;
}

.thctl-connections-title svg {
  flex: none;
  margin-top: 1px;
  color: var(--text-muted);
}

.thctl-connections-title-copy {
  display: grid;
  flex: 1 1 auto;
  gap: 1px;
  min-width: 0;
}

.thctl-connections-title strong {
  overflow: hidden;
  color: var(--text-strong);
  font-size: 12px;
  font-weight: 500;
  line-height: 17px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.thctl-connections-title small {
  overflow: hidden;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
  line-height: 16px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.thctl-connections-refresh:disabled {
  cursor: wait;
}

.thctl-connections-scope {
  margin: 0;
  overflow-wrap: anywhere;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 17px;
}

.thctl-connections-error,
.thctl-connections-state {
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 18px;
  padding: 16px 12px;
}

.thctl-connections-error {
  color: var(--status-danger);
}

.thctl-connections-state.is-empty {
  flex-direction: column;
  justify-content: center;
  min-height: 120px;
  padding: 24px 12px;
  text-align: center;
}

.thctl-connections-state.is-empty small {
  max-width: 260px;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 18px;
}

.thctl-connections-scroll {
  flex: 1 1 auto;
  min-height: 0;
}

.thctl-connections-footer {
  flex: 0 0 auto;
  border-top: 1px solid var(--line-subtle);
  padding: 12px;
}

.thctl-connection-connect {
  width: 100%;
}

.thctl-connections-body {
  display: grid;
}

.thctl-connections-section {
  display: grid;
}

.thctl-connections-section + .thctl-connections-section {
  border-top: 1px solid var(--line-subtle);
}

.thctl-connections-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
  line-height: 16px;
  padding: 8px 12px 4px;
}

.thctl-connections-section-head small {
  font-size: 12px;
}

.thctl-connection-card {
  display: grid;
  gap: 8px;
  min-width: 0;
  padding: 8px 12px 12px;
}

.thctl-connection-card + .thctl-connection-card {
  border-top: 1px solid var(--line-subtle);
}

.thctl-connection-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.thctl-connection-identity {
  display: grid;
  flex: 1 1 auto;
  gap: 1px;
  min-width: 0;
}

.thctl-connection-badges {
  display: flex;
  flex: 0 0 auto;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
}

.thctl-connection-state {
  gap: 4px;
  border: 1px solid var(--line);
  border-radius: 6px;
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 400;
  line-height: 16px;
  padding: 1px 6px;
  white-space: nowrap;
}

.thctl-connection-state-dot {
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: 50%;
  background: currentColor;
}

.thctl-connection-state[data-state="connected"] {
  border-color: color-mix(in srgb, var(--status-success) 36%, var(--line));
  background: var(--status-success-bg);
  color: var(--status-success);
}

.thctl-connection-state[data-state="connecting"],
.thctl-connection-state[data-state="pending"] {
  border-color: color-mix(in srgb, var(--status-warning) 36%, var(--line));
  background: color-mix(in srgb, var(--status-warning) 10%, transparent);
  color: var(--status-warning);
}

.thctl-connection-state[data-state="disconnected"] {
  border-color: color-mix(in srgb, var(--status-danger) 36%, var(--line));
  background: var(--status-danger-bg);
  color: var(--status-danger);
}

.thctl-connection-self {
  flex: 0 0 auto;
  border: 0;
  border-radius: 999px;
  background: var(--brand-accent-soft);
  color: var(--brand-accent);
  font-size: 11px;
  font-weight: 400;
  line-height: 16px;
  padding: 1px 6px;
  white-space: nowrap;
}

.thctl-connection-default {
  flex: 0 0 auto;
  border: 0;
  border-radius: 999px;
  background: var(--line-subtle);
  color: var(--text-strong);
  font-size: 11px;
  font-weight: 400;
  line-height: 16px;
  padding: 1px 6px;
  white-space: nowrap;
}

.thctl-connection-name {
  overflow: hidden;
  color: var(--text-strong);
  font-size: 12px;
  font-weight: 500;
  line-height: 17px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.thctl-connection-id {
  overflow: hidden;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
  line-height: 16px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.thctl-connection-card dl {
  display: grid;
  gap: 3px;
  margin: 0;
}

.thctl-connection-card dl > div {
  display: grid;
  grid-template-columns: 90px minmax(0, 1fr);
  gap: 8px;
  min-width: 0;
}

.thctl-connection-card dt,
.thctl-connection-card dd {
  min-width: 0;
  margin: 0;
  font-size: 12px;
  font-weight: 400;
  line-height: 17px;
}

.thctl-connection-card dt {
  color: var(--text-muted);
}

.thctl-connection-card dd {
  overflow-wrap: anywhere;
  color: var(--text);
}

.thctl-connection-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.thctl-connection-action,
.thctl-connection-revoke {
  height: auto;
  min-height: 28px;
  justify-self: start;
  padding: 4px 8px;
  font-size: 12px;
  font-weight: 400;
  line-height: 16px;
}

.thctl-connection-note {
  margin: 0;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 17px;
}

.spinning {
  animation: thctl-connections-spin 0.8s linear infinite;
}

@keyframes thctl-connections-spin {
  to { transform: rotate(360deg); }
}
</style>
