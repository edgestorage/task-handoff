<template>
  <section class="subscription" :aria-label="t('settings.codexSubscription.title')">
    <header class="subscription-head">
      <div class="identity">
        <AiAgentIcon agent="codex" :size="20" />
        <h3>{{ t("settings.codexSubscription.title") }}</h3>
        <Badge v-if="snapshot" variant="secondary" class="font-normal" role="status">
          <Check v-if="ready" :size="13" />{{ statusLabel }}
        </Badge>
      </div>
      <div v-if="instance" class="instance-controls">
        <ControlPlaneSelect v-if="instances.length > 1" v-model="selectedId" :aria-label="t('settings.codexSubscription.instance')" :disabled="busy">
          <ControlPlaneSelectItem v-for="item in instances" :key="item.id" :value="item.id">{{ item.name }}</ControlPlaneSelectItem>
        </ControlPlaneSelect>
        <span v-else class="instance-name">{{ instance.name }}</span>
        <Button v-if="capabilities.status" variant="ghost" size="icon-sm" :title="t('common.actions.refresh')" :aria-label="t('common.actions.refresh')" :disabled="busy || loading" @click="run()">
          <RefreshCw :size="14" :class="{ 'animate-spin': loading }" />
        </Button>
      </div>
    </header>

    <div class="account-row">
      <div class="account-copy">
        <p v-if="!instance">{{ t("settings.codexSubscription.noInstances") }}</p>
        <p v-else-if="!capabilities.status">{{ t("settings.codexSubscription.unsupported") }}</p>
        <p v-else-if="!snapshot && loading" role="status">{{ t("settings.codexSubscription.loading") }}</p>
        <template v-else-if="snapshot">
          <p v-if="confirmingLogin" class="flex items-center gap-2" role="status">
            <LoaderCircle class="animate-spin motion-reduce:animate-none" :size="14" aria-hidden="true" />{{ t("settings.codexSubscription.confirmingLogin") }}
          </p>
          <p v-else-if="snapshot.reloadRequired" role="status">{{ t("settings.codexSubscription.reloadRequired") }}</p>
          <p v-else-if="snapshot.loginPending" role="status">{{ t("settings.codexSubscription.loginPending") }}</p>
          <div v-else-if="ready" class="identity">
            <span>{{ snapshot.account?.email || t("settings.codexSubscription.account") }}</span>
            <Badge v-if="snapshot.account?.planType" variant="outline" class="font-normal">{{ snapshot.account.planType }}</Badge>
          </div>
          <p v-else>{{ t("settings.codexSubscription.description") }}</p>
        </template>
        <p v-if="message && !dialogOpen" class="error" role="alert">{{ message }}</p>
      </div>
      <div v-if="snapshot" class="actions">
        <Button v-if="snapshot.reloadRequired && !snapshot.loginPending" size="sm" :disabled="busy" @click="run(reload)">
          <RefreshCw />{{ t("settings.codexSubscription.reload") }}
        </Button>
        <template v-else-if="snapshot.loginPending">
          <Button v-if="!confirmingLogin && exchange && (exchange.kind === 'device-code' || browserLogin)" size="sm" :disabled="busy" @click="showLogin">{{ t("settings.codexSubscription.continueLogin") }}</Button>
          <Button v-if="capabilities.cancelLogin" size="sm" variant="outline" :disabled="busy" @click="run(cancelLogin)">{{ t("settings.codexSubscription.cancelLogin") }}</Button>
        </template>
        <template v-else>
          <Button v-if="browserLogin" size="sm" :variant="ready ? 'outline' : 'default'" :disabled="busy" @click="run(() => login('browser'))">
            <Globe />{{ ready ? t("settings.codexSubscription.reauthorizeBrowser") : t("settings.codexSubscription.loginBrowser") }}
          </Button>
          <Button v-if="capabilities.loginInteractions.includes('device-code')" size="sm" :variant="browserLogin || ready ? 'outline' : 'default'" :disabled="busy" @click="run(() => login('device-code'))">
            <KeyRound />{{ ready ? t("settings.codexSubscription.reauthorize") : t("settings.codexSubscription.login") }}
          </Button>
          <Button v-if="ready && capabilities.logout" size="sm" variant="ghost" :disabled="busy" @click="run(logout)"><LogOut />{{ t("settings.codexSubscription.logout") }}</Button>
        </template>
      </div>
    </div>

    <div v-if="usage?.windows.length" class="usage">
      <div v-for="(entry, index) in usage.windows" :key="entry.id || index" class="usage-window">
        <div class="usage-label">
          <span>{{ windowLabel(entry.windowDurationMinutes) }}</span>
          <span v-if="entry.usedPercent != null">{{ t("settings.codexSubscription.used", { percent: Math.round(entry.usedPercent) }) }}</span>
        </div>
        <Progress v-if="entry.usedPercent != null" class="h-1.5" :model-value="Math.min(100, Math.max(0, entry.usedPercent))" :aria-label="windowLabel(entry.windowDurationMinutes)" />
        <p v-if="entry.resetsAt">{{ t("settings.codexSubscription.resetsAt", { time: formatDateTime(entry.resetsAt, locale) }) }}</p>
      </div>
    </div>
  </section>

  <Dialog v-if="exchange?.kind === 'device-code'" v-model:open="dialogOpen">
    <DialogContent class="w-[min(440px,calc(100vw-32px))]">
      <div class="flex items-start justify-between gap-3">
        <DialogHeader>
          <DialogTitle>{{ t("settings.codexSubscription.loginTitle") }}</DialogTitle>
          <DialogDescription v-if="confirmingLogin" class="flex items-center gap-2" role="status">
            <LoaderCircle class="shrink-0 animate-spin motion-reduce:animate-none" :size="16" aria-hidden="true" />
            {{ t("settings.codexSubscription.confirmingLogin") }}
          </DialogDescription>
          <DialogDescription v-else>{{ t("settings.codexSubscription.loginDescription", { instance: instance?.name }) }}</DialogDescription>
        </DialogHeader>
        <DialogClose as-child>
          <Button type="button" variant="ghost" size="icon-sm" :aria-label="t('common.actions.close')"><X :size="16" /></Button>
        </DialogClose>
      </div>
      <div v-if="!confirmingLogin" class="code-field">
        <code ref="codeElement">{{ exchange.userCode }}</code>
        <Button variant="outline" size="sm" @click="copyCode"><Check v-if="copied" /><Copy v-else />{{ copied ? t("settings.nodeDialogs.copied") : t("common.actions.copy") }}</Button>
      </div>
      <p v-if="!confirmingLogin && copyFailed" class="error" role="alert">{{ t("settings.codexSubscription.copyFailed") }}</p>
      <p v-if="message" class="error" role="alert">{{ message }}</p>
      <p v-else-if="!confirmingLogin && checkedPending" class="text-xs text-muted-foreground" role="status">{{ t("settings.codexSubscription.loginPending") }}</p>
      <DialogFooter class="gap-2">
        <Button size="sm" variant="outline" :disabled="busy || loading" @click="checkAuthorization">
          <RefreshCw :class="{ 'animate-spin': loading }" />{{ t("settings.codexSubscription.checkAuthorization") }}
        </Button>
        <Button v-if="!confirmingLogin" size="sm" as-child><a :href="exchange.verificationUrl" target="_blank" rel="noreferrer noopener">{{ t("settings.codexSubscription.openAuthorization") }}<ExternalLink /></a></Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Check, Copy, ExternalLink, Globe, KeyRound, LoaderCircle, LogOut, RefreshCw, X } from "@lucide/vue";
import type { AgentSubscriptionLoginExchange } from "@task-handoff/protocol/agent-subscription";
import { supportsBrowserTunnel } from "@task-handoff/protocol/control-plane";
import { supportsDirectoryBrowserTunnel } from "@task-handoff/protocol/control-plane-directory";
import type { InstanceBoardItem } from "../../../api/types";
import { sharedControlPlaneClient } from "../../../api/sharedClient";
import AiAgentIcon from "../../../components/AiAgentIcon.vue";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../../components/ui/dialog";
import { Progress } from "../../../components/ui/progress";
import { useControlPlaneLocale } from "../../../i18n/index";
import { translateApiError } from "../../../i18n/apiError";
import { formatDateTime } from "../../../i18n/presentation";
import { canUseDesktopBrowserContext } from "../../../lib/desktopBridge";
import ControlPlaneSelect from "../shared/ControlPlaneSelect.vue";
import ControlPlaneSelectItem from "../shared/ControlPlaneSelectItem.vue";
import { useCodexSubscription } from "../useCodexSubscription";

const props = defineProps<{ instances: InstanceBoardItem[] }>();
const { t } = useI18n();
const { locale } = useControlPlaneLocale();
const api = sharedControlPlaneClient.agentSubscriptions;
const selectedId = ref("");
watch(() => props.instances.map((item) => item.id), (ids) => {
  if (!ids.includes(selectedId.value)) selectedId.value = ids[0] ?? "";
}, { immediate: true });
const instance = computed(() => props.instances.find((item) => item.id === selectedId.value));
const { capabilities, snapshot, usage, ready, loading, error, refresh } = useCodexSubscription(() => instance.value, "usage");
const browserLogin = computed(() => {
  const features = instance.value?.capabilities;
  return canUseDesktopBrowserContext() && capabilities.value.loginInteractions.includes("browser")
    && (supportsBrowserTunnel(features) || supportsDirectoryBrowserTunnel(features));
});
const busy = ref(false);
const actionError = ref<unknown>();
const exchange = ref<AgentSubscriptionLoginExchange>();
const copied = ref(false);
const codeElement = ref<HTMLElement>();
const copyFailed = ref(false);
const checkedPending = ref(false);
const confirmingLogin = ref(false);
const dialogOpen = ref(false);
let operation = new AbortController();
const message = computed(() => {
  const cause = actionError.value ?? error.value;
  return cause ? translateApiError(cause, t, cause instanceof Error ? cause.message : String(cause)) : "";
});
const statusLabel = computed(() => {
  const account = snapshot.value;
  if (confirmingLogin.value) return t("settings.codexSubscription.stateConfirming");
  if (account?.reloadRequired) return t("settings.codexSubscription.stateReload");
  if (account?.loginPending) return t("settings.codexSubscription.statePending");
  if (ready.value) return t("settings.codexSubscription.stateAuthenticated");
  if (account?.state === "not-authenticated") return t("settings.codexSubscription.stateSignedOut");
  return t("settings.codexSubscription.stateUnavailable");
});

function windowLabel(minutes?: number) {
  if (!minutes) return t("settings.codexSubscription.window");
  if (minutes % 1440 === 0) return t("settings.codexSubscription.windowDays", { days: minutes / 1440 });
  if (minutes % 60 === 0) return t("settings.codexSubscription.windowHours", { hours: minutes / 60 });
  return t("settings.codexSubscription.windowMinutes", { minutes });
}

function clearExchange() {
  exchange.value = undefined;
  dialogOpen.value = copied.value = copyFailed.value = checkedPending.value = false;
}
watch(selectedId, () => {
  operation.abort();
  operation = new AbortController();
  busy.value = false;
  actionError.value = undefined;
  clearExchange();
}, { flush: "sync" });
watch(snapshot, (next, previous) => {
  if (!next?.loginPending) {
    confirmingLogin.value = false;
    clearExchange();
    return;
  }
  const sameLogin = previous?.loginPending && previous.streamId === next.streamId;
  confirmingLogin.value = next.reloadRequired || Boolean(sameLogin && next.state === "authenticated"
    && (previous.state !== "authenticated" || confirmingLogin.value));
}, { immediate: true, flush: "sync" });
onBeforeUnmount(() => operation.abort());

async function run(action?: () => Promise<unknown>) {
  if (busy.value) return;
  const { signal } = operation;
  busy.value = true;
  actionError.value = undefined;
  try {
    if (action) await action();
    if (!signal.aborted) await refresh();
  } catch (cause) {
    if (!signal.aborted) actionError.value = cause;
  } finally {
    if (!signal.aborted) busy.value = false;
  }
}

async function checkAuthorization() {
  const current = exchange.value;
  checkedPending.value = false;
  await run();
  checkedPending.value = current === exchange.value && snapshot.value?.loginPending === true;
}

function showLogin() {
  if (exchange.value?.kind === "device-code") dialogOpen.value = true;
  if (exchange.value?.kind === "browser" && browserLogin.value) {
    window.dispatchEvent(new CustomEvent("task-handoff:open-instance-browser", {
      detail: { instanceId: selectedId.value, url: exchange.value.authorizationUrl },
    }));
  }
}
async function login(interaction: AgentSubscriptionLoginExchange["kind"]) {
  if (interaction === "browser" && !browserLogin.value) return;
  const { signal } = operation;
  const result = await api.login(selectedId.value, "codex", { confirmReauthorize: ready.value, interaction }, signal);
  if (signal.aborted) return;
  exchange.value = result.interaction;
  showLogin();
}
const cancelLogin = () => api.cancelLogin(selectedId.value, "codex", operation.signal);
const logout = () => api.logout(selectedId.value, "codex", operation.signal);
const reload = () => api.reload(selectedId.value, "codex", { confirmReload: true }, operation.signal);

async function copyCode() {
  const current = exchange.value;
  if (current?.kind !== "device-code") return;
  copied.value = copyFailed.value = false;
  try {
    await navigator.clipboard.writeText(current.userCode);
    if (current === exchange.value) copied.value = true;
  } catch {
    if (current !== exchange.value || !codeElement.value) return;
    window.getSelection()?.selectAllChildren(codeElement.value);
    copyFailed.value = true;
  }
}
</script>

<style scoped>
.subscription { display: grid; min-width: 0; color: var(--text-strong); font-size: 13px; }
.subscription-head, .account-row, .usage-label, .code-field { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px; }
.subscription-head { padding-bottom: 12px; border-bottom: 1px solid var(--line); }
.identity, .actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-width: 0; overflow-wrap: anywhere; }
.identity h3 { margin: 0; font-size: 14px; font-weight: 500; }
.instance-controls { display: flex; align-items: center; gap: 6px; min-width: 0; max-width: 100%; }
.instance-controls :deep(.control-plane-select) { width: 220px; min-width: 0; }
.instance-controls :deep(.control-plane-select > span), .instance-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.instance-name, .subscription p { margin: 0; color: var(--text-muted); font-size: 12px; line-height: 1.5; }
.account-row { padding: 16px 0; }
.account-copy { display: grid; flex: 1 1 220px; min-width: 0; gap: 6px; overflow-wrap: anywhere; }
.subscription .error, .error { margin: 0; font-size: 12px; color: var(--destructive); overflow-wrap: anywhere; }
.usage { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(210px, 100%), 1fr)); gap: 18px; padding-top: 16px; border-top: 1px solid var(--line); }
.usage-window { display: grid; gap: 7px; align-content: start; font-size: 12px; font-variant-numeric: tabular-nums; }
.code-field { padding: 10px 12px; border-radius: 6px; background: var(--surface-inset); border: 1px solid var(--line); }
.code-field code { font: 500 18px var(--font-mono); user-select: all; overflow-wrap: anywhere; }
</style>
