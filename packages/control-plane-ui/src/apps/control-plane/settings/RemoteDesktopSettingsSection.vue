<template>
  <ScrollArea class="basic-settings-scroll settings-page-scroll" :horizontal="false">
    <div class="basic-settings-page settings-content-page">
      <section class="settings-group" aria-labelledby="desktop-turn-heading">
        <header class="group-heading">
          <h3 id="desktop-turn-heading">{{ t("settings.desktopTurn.title") }}</h3>
          <p>{{ t("settings.desktopTurn.description") }}</p>
        </header>
        <p v-if="query.isPending.value" class="group-surface setting-message" role="status">{{ t("common.states.loading") }}</p>
        <div v-else-if="query.error.value" class="group-surface setting-row compact-row">
          <p class="settings-error" role="alert">{{ t("settings.desktopTurn.loadFailed") }}</p>
          <div class="row-actions"><Button variant="outline" size="sm" @click="query.refetch()">{{ t("common.actions.retry") }}</Button></div>
        </div>
        <form v-else class="group-surface" @submit.prevent="save">
          <fieldset :disabled="saving" class="turn-fields">
            <label class="setting-row toggle-row">
              <span class="setting-copy"><strong>{{ t("settings.desktopTurn.enabled") }}</strong></span>
              <Checkbox v-model="enabled" />
            </label>
            <div class="setting-row">
              <div class="setting-copy">
                <label for="desktop-turn-urls"><strong>{{ t("settings.desktopTurn.urls") }}</strong></label>
                <p id="desktop-turn-urls-hint">{{ t("settings.desktopTurn.urlsHint") }}</p>
              </div>
              <!-- i18n-audit-allow-next-line code-token: example TURN URLs -->
              <Textarea id="desktop-turn-urls" v-model="urls" class="turn-urls" rows="3" aria-describedby="desktop-turn-urls-hint" placeholder="turn:turn.example.com:3478?transport=udp" spellcheck="false" />
            </div>
            <div class="setting-row compact-row">
              <div class="setting-copy"><strong>{{ t("settings.desktopTurn.authentication") }}</strong></div>
              <div class="setting-form">
                <ControlPlaneSelect v-model="authentication" :aria-label="t('settings.desktopTurn.authentication')" :disabled="saving">
                  <ControlPlaneSelectItem value="password">{{ t("settings.desktopTurn.passwordAuth") }}</ControlPlaneSelectItem>
                  <ControlPlaneSelectItem value="shared-secret">{{ t("settings.desktopTurn.sharedSecretAuth") }}</ControlPlaneSelectItem>
                </ControlPlaneSelect>
              </div>
            </div>
            <label v-if="authentication === 'password'" class="setting-row compact-row">
              <span class="setting-copy"><strong>{{ t("settings.desktopTurn.username") }}</strong></span>
              <ControlPlaneInput v-model="username" autocomplete="off" />
            </label>
            <div class="setting-row">
              <div class="setting-copy">
                <label for="desktop-turn-secret"><strong>{{ authentication === 'password' ? t("settings.desktopTurn.password") : t("settings.desktopTurn.sharedSecret") }}</strong></label>
                <p id="desktop-turn-secret-hint">{{ authentication === 'shared-secret' ? t("settings.desktopTurn.sharedSecretHint") : t("settings.desktopTurn.secretHint") }}</p>
              </div>
              <ControlPlaneInput id="desktop-turn-secret" v-model="secret" type="password" autocomplete="new-password" aria-describedby="desktop-turn-secret-hint" :placeholder="canKeepSecret ? t('settings.desktopTurn.keepSecret') : ''" />
            </div>
            <div class="setting-row compact-row">
              <div class="setting-copy">
                <p v-if="message" :class="failed ? 'settings-error' : 'settings-success'" :role="failed ? 'alert' : 'status'">{{ message }}</p>
              </div>
              <div class="row-actions">
                <Button type="button" variant="outline" size="sm" :disabled="!dirty" @click="reset">{{ t("common.actions.cancel") }}</Button>
                <Button type="submit" size="sm" :disabled="!dirty">{{ t("common.actions.save") }}</Button>
              </div>
            </div>
          </fieldset>
        </form>
      </section>
    </div>
  </ScrollArea>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { CustomTurnUpdateSchema } from "@task-handoff/protocol/control-plane-desktop";
import { getCustomTurnSettings, updateCustomTurnSettings } from "../../../api/remoteDesktop";
import { ApiError } from "../../../api/client";
import { controlPlaneQueryKeys } from "../../../api/queryKeys";
import { Button } from "../../../components/ui/button";
import { Checkbox } from "../../../components/ui/checkbox";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { Textarea } from "../../../components/ui/textarea";
import ControlPlaneInput from "../shared/ControlPlaneInput.vue";
import ControlPlaneSelect from "../shared/ControlPlaneSelect.vue";
import ControlPlaneSelectItem from "../shared/ControlPlaneSelectItem.vue";

const { t } = useI18n();
const client = useQueryClient();
const query = useQuery({ queryKey: controlPlaneQueryKeys.desktopTurn, queryFn: getCustomTurnSettings });
const enabled = ref(false), urls = ref(""), username = ref(""), secret = ref("");
const authentication = ref<"password" | "shared-secret">("password");
const revision = ref(0), original = ref(""), originalAuth = ref("password"), secretConfigured = ref(false);
const saving = ref(false), message = ref(""), failed = ref(false);
const fields = () => ({ enabled: enabled.value, urls: urls.value.split(/\r?\n/).map(v => v.trim()).filter(Boolean), authentication: authentication.value, username: authentication.value === "password" ? username.value.trim() : "" });
const dirty = computed(() => !!secret.value || JSON.stringify(fields()) !== original.value);
const canKeepSecret = computed(() => secretConfigured.value && authentication.value === originalAuth.value);
function reset() {
  const data = query.data.value;
  if (!data) return;
  enabled.value = data.enabled; urls.value = data.urls.join("\n"); username.value = data.username;
  authentication.value = data.authentication; originalAuth.value = data.authentication; secretConfigured.value = data.secretConfigured;
  revision.value = data.revision; secret.value = ""; message.value = "";
  original.value = JSON.stringify(fields());
}
watch(query.data, () => { if (!original.value || !dirty.value) reset(); }, { immediate: true });
async function save() {
  const parsed = CustomTurnUpdateSchema.safeParse({ ...fields(), expectedRevision: revision.value, ...(secret.value ? { secret: secret.value } : {}) });
  if (!parsed.success || (enabled.value && !secret.value && !canKeepSecret.value)) {
    failed.value = true; message.value = t("settings.desktopTurn.invalid"); return;
  }
  saving.value = true; message.value = "";
  try {
    const saved = await updateCustomTurnSettings(parsed.data);
    client.setQueryData(controlPlaneQueryKeys.desktopTurn, saved);
    reset(); failed.value = false; message.value = t("settings.desktopTurn.saved");
    await client.invalidateQueries({ queryKey: controlPlaneQueryKeys.desktopConnectionOptions() });
  } catch (error) {
    failed.value = true;
    message.value = t(error instanceof ApiError && error.code === "REMOTE_DESKTOP_TURN_REVISION_CONFLICT" ? "settings.desktopTurn.conflict" : "settings.desktopTurn.saveFailed");
  } finally { saving.value = false; }
}
</script>

<style scoped src="./SettingsFormLayout.css"></style>
<style scoped>
.turn-fields { border: 0; margin: 0; padding: 0; min-width: 0; }
.turn-urls { resize: vertical; border-color: var(--line); background: var(--surface-inset); color: var(--text); font-size: 13px; padding: 8px 9px; }
.turn-fields .settings-success { color: var(--status-success); }
.settings-group .settings-error { color: var(--status-danger); }
</style>
