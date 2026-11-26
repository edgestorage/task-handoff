<template>
  <Popover v-if="supported" :open="open" @update:open="setOpen">
    <PopoverTrigger as-child>
      <button
        type="button"
        class="thctl-connections-trigger"
        :class="{ 'has-pending': pendingCount > 0 }"
        :aria-label="triggerLabel"
        :title="triggerLabel"
      >
        <Bot :size="16" />
        <span v-if="connectionCount" class="thctl-connections-count" aria-hidden="true">{{ connectionCount }}</span>
        <span v-else-if="pendingCount" class="thctl-connections-pending-dot" aria-hidden="true" />
      </button>
    </PopoverTrigger>
    <PopoverContent
      class="thctl-connections-popover"
      align="end"
      :collision-padding="12"
      :side-offset="8"
    >
      <header class="thctl-connections-head">
        <span class="thctl-connections-title">
          <Bot :size="15" aria-hidden="true" />
          <strong>{{ t("sessions.thctlConnections.title") }}</strong>
          <small>{{ instanceName }}</small>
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
              <span class="thctl-connection-state">
                <LoaderCircle :size="14" />
                <span>{{ t("sessions.thctlConnections.state.pending") }}</span>
              </span>
              <dl>
                <div><dt>{{ t("sessions.thctlConnections.request") }}</dt><dd>{{ request.requestRef }}</dd></div>
                <div><dt>{{ t("sessions.thctlConnections.requester") }}</dt><dd>{{ request.requesterSessionId }}</dd></div>
                <div><dt>{{ t("sessions.thctlConnections.requestRevision") }}</dt><dd>{{ request.revision }}</dd></div>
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
                <span class="thctl-connection-state" :data-state="connection.connection.state">
                  <ShieldCheck v-if="connection.connection.state === 'connected'" :size="14" />
                  <LoaderCircle v-else-if="connection.connection.state === 'connecting'" :size="14" />
                  <CircleAlert v-else :size="14" />
                  <span>{{ t(`sessions.thctlConnections.state.${connection.connection.state}`) }}</span>
                </span>
                <span v-if="connection.controlPlaneId === currentControlPlaneId" class="thctl-connection-self">
                  {{ t("sessions.thctlConnections.thisControlPlane") }}
                </span>
              </div>
              <strong class="thctl-connection-name" :title="connection.displayName">{{ connection.displayName }}</strong>
              <dl>
                <div><dt>{{ t("sessions.thctlConnections.controlPlane") }}</dt><dd>{{ connection.controlPlaneId }}</dd></div>
                <div><dt>{{ t("sessions.thctlConnections.scope") }}</dt><dd>{{ t("sessions.thctlConnections.instanceScope") }}</dd></div>
                <div><dt>{{ t("sessions.thctlConnections.authorizationRevision") }}</dt><dd>{{ connection.authorizationRevision }}</dd></div>
                <div><dt>{{ t("sessions.thctlConnections.granted") }}</dt><dd>{{ formatDate(connection.grantedAt) }}</dd></div>
                <div v-if="connection.expiresAt"><dt>{{ t("sessions.thctlConnections.expires") }}</dt><dd>{{ formatDate(connection.expiresAt) }}</dd></div>
              </dl>
              <Button
                v-if="connection.controlPlaneId === currentControlPlaneId"
                type="button"
                variant="outline"
                size="sm"
                class="thctl-connection-revoke"
                :disabled="Boolean(revokingControlPlaneId)"
                @click="revoke(connection)"
              >
                <Ban :size="13" />
                <span>{{ revokingControlPlaneId === connection.controlPlaneId ? t("sessions.thctlConnections.revoking") : t("sessions.thctlConnections.revoke") }}</span>
              </Button>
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
    </PopoverContent>
  </Popover>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { Bot, Ban, CircleAlert, LoaderCircle, RefreshCw, ShieldCheck } from "@lucide/vue";
import { supportsThctlInstanceConnections } from "@task-handoff/protocol/control-plane";
import type { ThctlInstanceAuthorizedControlPlane } from "@task-handoff/protocol/thctl-instance-connections";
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

const supported = computed(() => Boolean(context && supportsThctlInstanceConnections(props.capabilities)));
const snapshot = computed(() => context?.snapshots.value[props.instanceId]);
const connectionCount = computed(() => snapshot.value?.connections.length || 0);
const pendingCount = computed(() => snapshot.value?.pendingRequests.length || 0);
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
  background: var(--brand-accent);
  color: var(--white);
  font-size: 9px;
  font-weight: 500;
  line-height: 1;
  padding: 0 3px;
}

.thctl-connections-pending-dot {
  position: absolute;
  top: 1px;
  right: 1px;
  width: 6px;
  height: 6px;
  border: 1px solid var(--surface-subtle);
  border-radius: 50%;
  background: var(--status-warning);
}

:global(.thctl-connections-popover) {
  display: grid;
  width: min(390px, var(--reka-popover-content-available-width, calc(100vw - 24px)));
  max-height: min(520px, var(--reka-popover-content-available-height, calc(100vh - 24px)));
  grid-template-rows: auto auto minmax(0, 1fr);
  gap: 0;
  overflow: hidden;
  border-color: var(--line-strong);
  background: var(--surface-overlay);
  color: var(--text);
  padding: 0;
}

.thctl-connections-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
  border-bottom: 1px solid var(--line-subtle);
  padding: 10px 12px;
}

.thctl-connections-title {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  gap: 2px 7px;
  min-width: 0;
}

.thctl-connections-title svg {
  grid-row: 1 / 3;
  color: var(--brand-accent);
}

.thctl-connections-title strong {
  overflow: hidden;
  color: var(--text-strong);
  font-size: 13px;
  font-weight: 500;
  line-height: 18px;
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
  border-bottom: 1px solid var(--line-subtle);
  color: var(--text-muted);
  font-size: 12px;
  line-height: 18px;
  padding: 8px 12px;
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
  text-align: center;
}

.thctl-connections-state.is-empty small {
  max-width: 260px;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 18px;
}

.thctl-connections-scroll {
  min-height: 0;
}

.thctl-connections-body {
  display: grid;
  gap: 10px;
  padding: 10px;
}

.thctl-connections-section {
  display: grid;
  gap: 6px;
}

.thctl-connections-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
  line-height: 18px;
  padding: 0 2px;
}

.thctl-connections-section-head small {
  font-size: 11px;
}

.thctl-connection-card {
  display: grid;
  gap: 7px;
  min-width: 0;
  border: 1px solid var(--line-subtle);
  border-radius: 7px;
  background: var(--surface-subtle);
  padding: 9px 10px;
}

.thctl-connection-card.is-current {
  border-color: color-mix(in srgb, var(--brand-accent) 48%, var(--line));
}

.thctl-connection-card.is-pending {
  background: color-mix(in srgb, var(--status-warning) 6%, var(--surface-subtle));
}

.thctl-connection-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.thctl-connection-state {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
  line-height: 18px;
}

.thctl-connection-state[data-state="connected"] {
  color: var(--status-success);
}

.thctl-connection-state[data-state="connecting"] {
  color: var(--status-warning);
}

.thctl-connection-state[data-state="disconnected"] {
  color: var(--status-danger);
}

.thctl-connection-card.is-pending .thctl-connection-state {
  color: var(--status-warning);
}

.thctl-connection-self {
  flex: 0 0 auto;
  border: 1px solid color-mix(in srgb, var(--brand-accent) 40%, var(--line));
  border-radius: 999px;
  color: var(--brand-accent);
  font-size: 11px;
  line-height: 16px;
  padding: 0 6px;
}

.thctl-connection-name {
  overflow: hidden;
  color: var(--text-strong);
  font-size: 13px;
  font-weight: 500;
  line-height: 18px;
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
  grid-template-columns: 88px minmax(0, 1fr);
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
  overflow: hidden;
  color: var(--text);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.thctl-connection-revoke {
  justify-self: start;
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
