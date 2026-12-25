<template>
  <ScrollArea class="basic-settings-scroll settings-page-scroll" :horizontal="false">
    <form class="basic-settings-page settings-content-page" @submit.prevent="save">
      <section v-if="stun" class="settings-group" aria-labelledby="desktop-stun-heading">
        <header class="group-heading">
          <h3 id="desktop-stun-heading">{{ t("settings.desktopStun.title") }}</h3>
          <p>{{ t("settings.desktopStun.description") }}</p>
        </header>
        <div class="group-surface">
          <fieldset :disabled="saving" class="turn-fields">
            <div class="setting-row">
              <div class="setting-copy"><strong>{{ t("settings.desktopStun.builtIns") }}</strong></div>
              <div class="setting-form">
                <label v-for="server in stun.builtIns" :key="server.url" class="stun-server">
                  <Checkbox v-model="server.enabled" :aria-label="server.url" />
                  <span>{{ server.url }}</span>
                </label>
              </div>
            </div>
            <div class="setting-row">
              <div class="setting-copy">
                <label for="desktop-stun-url"><strong>{{ t("settings.desktopStun.custom") }}</strong></label>
              </div>
              <div class="setting-form">
                <div v-for="(server, index) in stun.custom" :key="server.url" class="stun-edit">
                  <label class="stun-server">
                    <Checkbox v-model="server.enabled" :aria-label="server.url" />
                    <span>{{ server.url }}</span>
                  </label>
                  <Button type="button" variant="ghost" size="icon" :title="t('common.actions.delete')" :aria-label="t('settings.desktopStun.remove', { url: server.url })" @click="stun.custom.splice(index, 1)"><Trash2 :size="15" /></Button>
                </div>
                <div class="stun-edit">
                  <ControlPlaneInput id="desktop-stun-url" v-model="stunUrl" :placeholder="t('settings.desktopStun.example')" autocomplete="off" spellcheck="false" :aria-invalid="!!stunError" :aria-describedby="stunError ? 'desktop-stun-error' : undefined" @keydown.enter.prevent="addStun" />
                  <Button type="button" variant="outline" size="sm" :disabled="!stunUrl.trim()" @click="addStun"><Plus :size="14" />{{ t("common.actions.add") }}</Button>
                </div>
                <p v-if="stunError" id="desktop-stun-error" class="settings-error" role="alert">{{ stunError }}</p>
              </div>
            </div>
          </fieldset>
        </div>
      </section>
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
        <div v-else class="group-surface">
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
          </fieldset>
        </div>
      </section>
      <div v-if="query.data.value" class="row-actions desktop-actions">
        <p v-if="message" :class="failed ? 'settings-error' : 'settings-success'" :role="failed ? 'alert' : 'status'">{{ message }}</p>
        <Button type="button" variant="outline" size="sm" :disabled="saving || !dirty" @click="reset()">{{ t("common.actions.cancel") }}</Button>
        <Button type="submit" size="sm" :disabled="saving || !dirty">{{ t("common.actions.save") }}</Button>
      </div>
    </form>
  </ScrollArea>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { Plus, Trash2 } from "@lucide/vue";
import { CustomTurnUpdateSchema, DesktopStunUrlSchema, MAX_CUSTOM_STUN_SERVERS, type CustomTurnSettings } from "@task-handoff/protocol/control-plane-desktop";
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
const stun = ref<CustomTurnSettings["stun"]>();
const stunUrl = ref(""), stunError = ref("");
const fields = () => ({
  enabled: enabled.value, urls: urls.value.split(/\r?\n/).map(value => value.trim()).filter(Boolean),
  authentication: authentication.value, username: authentication.value === "password" ? username.value.trim() : "",
  stun: stun.value && {
    disabledBuiltIns: stun.value.builtIns.filter(server => !server.enabled).map(server => server.url),
    custom: stun.value.custom,
  },
});
const dirty = computed(() => !!secret.value || !!stunUrl.value.trim() || JSON.stringify(fields()) !== original.value);
const canKeepSecret = computed(() => secretConfigured.value && authentication.value === originalAuth.value);
watch(stunUrl, () => { stunError.value = ""; });
watch(dirty, changed => { if (changed) message.value = ""; });
function addStun() {
  const settings = stun.value;
  if (!settings || !stunUrl.value.trim()) return;
  const parsed = DesktopStunUrlSchema.safeParse(stunUrl.value);
  if (!parsed.success) stunError.value = t("settings.desktopStun.invalid");
  else if ([...settings.builtIns, ...settings.custom].some(server => server.url === parsed.data)) stunError.value = t("settings.desktopStun.duplicate");
  else if (settings.custom.length >= MAX_CUSTOM_STUN_SERVERS) stunError.value = t("settings.desktopStun.limit", { limit: MAX_CUSTOM_STUN_SERVERS });
  else {
    settings.custom.push({ url: parsed.data, enabled: true });
    stunUrl.value = "";
    stunError.value = "";
  }
}
function reset(data: CustomTurnSettings | undefined = query.data.value) {
  if (!data) return;
  stun.value = data.stun && {
    builtIns: data.stun.builtIns.map(server => ({ ...server })),
    custom: data.stun.custom.map(server => ({ ...server })),
  };
  stunUrl.value = ""; stunError.value = "";
  enabled.value = data.enabled; urls.value = data.urls.join("\n"); username.value = data.username;
  authentication.value = data.authentication; originalAuth.value = data.authentication; secretConfigured.value = data.secretConfigured;
  revision.value = data.revision; secret.value = ""; message.value = "";
  original.value = JSON.stringify(fields());
}
watch(query.data, () => { if (!original.value || !dirty.value) reset(); }, { immediate: true });
async function save() {
  if (saving.value || !dirty.value) return;
  addStun();
  if (stunError.value) return;
  const parsed = CustomTurnUpdateSchema.safeParse({ ...fields(), expectedRevision: revision.value, ...(secret.value ? { secret: secret.value } : {}) });
  if (!parsed.success || (enabled.value && !secret.value && !canKeepSecret.value)) {
    failed.value = true; message.value = t("settings.desktopTurn.invalid"); return;
  }
  saving.value = true; message.value = "";
  try {
    const saved = await updateCustomTurnSettings(parsed.data);
    client.setQueryData(controlPlaneQueryKeys.desktopTurn, saved);
    reset(saved); failed.value = false; message.value = t("settings.desktopTurn.saved");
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
.stun-server, .stun-edit { display: flex; align-items: center; gap: 8px; min-width: 0; }
.stun-server { flex: 1; min-height: 28px; font-size: 13px; overflow-wrap: anywhere; cursor: pointer; }
.stun-edit > input { min-width: 0; }
.desktop-actions { position: sticky; bottom: 0; background: var(--surface-raised); padding: 10px 14px; border-top: 1px solid var(--line); }
.desktop-actions p { margin-right: auto; }
.settings-success { color: var(--status-success); }
.settings-error { color: var(--status-danger); }
</style>
