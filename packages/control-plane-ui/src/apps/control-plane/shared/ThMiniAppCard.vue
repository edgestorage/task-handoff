<template>
  <DefineActions v-slot="{ context }">
    <ScrollArea :horizontal="false" class="mini-card-menu-scroll">
      <component v-if="archived || canOpen" :is="context ? ContextMenuItem : DropdownMenuItem" class="mini-card-action" :disabled="busy" @select="launchOrRestore">
        <component :is="archived ? RotateCcw : ExternalLink" />{{ primaryLabel }}
      </component>
      <component v-if="temporary && app.hasProject" :is="context ? ContextMenuItem : DropdownMenuItem" class="mini-card-action" :disabled="busy" @select="saveMiniApp(app)">
        <Star />{{ t('instances.settings.miniSave') }}
      </component>
      <component v-else-if="!temporary && app.hasProject && !app.storeOrigin" :is="context ? ContextMenuItem : DropdownMenuItem" class="mini-card-action" :disabled="busy" @select="confirm('unsave')">
        <StarOff />{{ t('instances.settings.miniUnsave') }}
      </component>
      <component v-if="app.hasProject" :is="context ? ContextMenuItem : DropdownMenuItem" class="mini-card-action" :disabled="busy" @select="run('fork')">
        <Copy />{{ t('instances.settings.miniFork') }}
      </component>
      <component v-if="management && !archived" :is="context ? ContextMenuItem : DropdownMenuItem" class="mini-card-action" :disabled="busy" @select="emit('updatePackage')">
        <PackageOpen />{{ t('instances.settings.thMiniAppUpdate') }}
      </component>
      <component :is="context ? ContextMenuSeparator : DropdownMenuSeparator" />
      <component v-if="!archived" :is="context ? ContextMenuItem : DropdownMenuItem" class="mini-card-action" :disabled="busy" @select="confirm('archive')">
        <Archive />{{ t('instances.settings.thMiniAppArchive') }}
      </component>
      <component :is="context ? ContextMenuItem : DropdownMenuItem" class="mini-card-action danger" :disabled="busy" @select="confirm('remove')">
        <Trash2 />{{ removeLabel }}
      </component>
    </ScrollArea>
  </DefineActions>
  <ContextMenu>
    <ContextMenuTrigger as-child>
      <article class="catalog-item" :class="{ temporary, management }" :aria-busy="busy">
        <slot :can-open="canOpen" />
        <div class="catalog-actions">
          <Button v-if="temporary && app.hasProject" type="button" variant="ghost" size="icon-sm" :disabled="busy"
            :title="t('instances.settings.miniSave')" :aria-label="t('instances.settings.miniSave')" @click="saveMiniApp(app)">
            <Star :size="15" />
          </Button>
          <Button v-if="management && (archived || canOpen)" type="button" size="sm" variant="outline" :disabled="busy" @click="launchOrRestore">
            <component :is="archived ? RotateCcw : Play" :size="14" />{{ primaryLabel }}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger as-child>
              <Button type="button" variant="ghost" size="icon-sm" :aria-label="menuLabel" :title="menuLabel">
                <LoaderCircle v-if="busy" class="animate-spin motion-reduce:animate-none" :size="16" />
                <Ellipsis v-else :size="17" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" class="mini-card-menu" :collision-padding="8" @close-auto-focus="onMenuClose">
              <Actions :context="false" />
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </article>
    </ContextMenuTrigger>
    <ContextMenuContent class="mini-card-menu" :collision-padding="8" @close-auto-focus="onMenuClose">
      <Actions :context="true" />
    </ContextMenuContent>
  </ContextMenu>
  <AlertDialog :open="Boolean(confirmation)" @update:open="(open) => { if (!open && !busy) confirmation = undefined }">
    <AlertDialogContent v-if="confirmation">
      <AlertDialogHeader>
        <AlertDialogTitle>{{ confirmation.title }}</AlertDialogTitle>
        <AlertDialogDescription>{{ confirmation.description }}</AlertDialogDescription>
      </AlertDialogHeader>
      <p v-if="errorMessage" role="alert" class="mini-card-error">{{ errorMessage }}</p>
      <AlertDialogFooter>
        <AlertDialogCancel :disabled="busy">{{ t('instances.settings.cancel') }}</AlertDialogCancel>
        <Button :variant="confirmation.action === 'remove' ? 'destructive' : 'default'" :disabled="busy" @click="run(confirmation.action)">
          <LoaderCircle v-if="busy" class="animate-spin motion-reduce:animate-none" :size="14" />{{ confirmation.label }}
        </Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { createReusableTemplate } from "@vueuse/core";
import { useI18n } from "vue-i18n";
import { Archive, Copy, Ellipsis, ExternalLink, LoaderCircle, PackageOpen, Play, RotateCcw, Star, StarOff, Trash2 } from "@lucide/vue";
import { canOpenThMiniAppTab, type ThMiniAppRecord } from "@task-handoff/protocol/th-mini-apps";
import { sharedControlPlaneClient } from "../../../api/sharedClient";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../../components/ui/alert-dialog";
import { Button } from "../../../components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "../../../components/ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { translateApiError } from "../../../i18n/apiError";
import { showControlPlaneToast } from "../useControlPlaneToasts";
import { useSaveMiniApp } from "./useSaveMiniApp";

type ConfirmAction = "unsave" | "archive" | "remove";
const props = defineProps<{ app: ThMiniAppRecord; management?: boolean }>();
const emit = defineEmits<{ open: []; updatePackage: [] }>();
const { t } = useI18n();
const [DefineActions, Actions] = createReusableTemplate<{ context: boolean }>({ inheritAttrs: false });
const { pending, saveMiniApp } = useSaveMiniApp();
const working = ref(false);
const busy = computed(() => pending.value || working.value);
const temporary = computed(() => props.app.retention === "temporary");
const archived = computed(() => props.app.status === "archived");
const canOpen = computed(() => canOpenThMiniAppTab(props.app));
const primaryLabel = computed(() => t(archived.value ? "instances.settings.thMiniAppRestore" : "common.actions.open"));
const menuLabel = computed(() => t("instances.settings.miniActions", { name: props.app.name }));
const removeLabel = computed(() => t(props.app.storeOrigin ? "instances.settings.miniUninstall" : "instances.settings.thMiniAppDelete"));
const confirmation = ref<{ action: ConfirmAction; title: string; description: string; label: string }>();
const errorMessage = ref("");

watch([() => props.app.id, () => props.app.revision, () => props.app.retention, archived], () => {
  confirmation.value = undefined;
});

function launchOrRestore() {
  if (archived.value) return run("restore");
  if (canOpen.value) emit("open");
}

function onMenuClose(event: Event) {
  if (confirmation.value) event.preventDefault();
}

function confirm(action: ConfirmAction) {
  if (busy.value) return;
  errorMessage.value = "";
  const { name, storeOrigin } = props.app;
  if (action === "unsave") {
    const label = t("instances.settings.miniUnsave");
    confirmation.value = { action, label, title: label, description: t("instances.settings.miniUnsaveWarning", { name }) };
  } else if (action === "archive") {
    const label = t("instances.settings.thMiniAppArchive");
    confirmation.value = { action, label, title: label, description: t("instances.settings.miniArchiveWarning", { name }) };
  } else {
    confirmation.value = {
      action, label: removeLabel.value,
      title: t(storeOrigin ? "instances.settings.miniUninstallTitle" : "instances.settings.thMiniAppsDeleteTitle", { name }),
      description: t("instances.settings.miniRemoveWarning"),
    };
  }
}

async function run(action: ConfirmAction | "fork" | "restore") {
  if (busy.value) return;
  working.value = true;
  errorMessage.value = "";
  const { instanceId, id, revision, name, storeOrigin } = props.app;
  const api = sharedControlPlaneClient.thMiniApps;
  try {
    let message: string;
    if (action === "remove") {
      await api.remove(instanceId, id);
      message = t(storeOrigin ? "instances.settings.miniUninstalled" : "instances.settings.thMiniAppsDeleted", { name });
    } else if (action === "archive") {
      await api.archive(instanceId, id);
      message = t("instances.settings.thMiniAppsArchived", { name });
    } else if (action === "restore") {
      await api.restore(instanceId, id);
      message = t("instances.settings.thMiniAppsRestored", { name });
    } else {
      await api.lifecycle(instanceId, id, { action, expectedRevision: revision });
      message = t(action === "fork" ? "instances.settings.miniCopied" : "instances.settings.miniMoved");
    }
    confirmation.value = undefined;
    showControlPlaneToast(message, "success");
  } catch (error) {
    const message = translateApiError(error, t, t("instances.settings.thMiniAppsOperationFailed"));
    if (confirmation.value) errorMessage.value = message;
    else showControlPlaneToast(message, "error");
  } finally {
    working.value = false;
  }
}
</script>

<style scoped>
.catalog-item {
  --card-actions-width: 30px;
  position: relative;
  min-width: 0;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-raised);
}
.catalog-item.temporary { --card-actions-width: 60px; }
.catalog-item:hover, .catalog-item:focus-within, .catalog-item[data-state="open"] { border-color: var(--line-strong); background: var(--surface-hover); }
.catalog-actions { position: absolute; right: 7px; top: 8px; display: flex; gap: 2px; color: var(--text-muted); }
.catalog-actions button[aria-label] { width: 28px; height: 28px; }
.catalog-item.management {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  padding: 14px 8px;
  background: transparent;
  border: 0;
  border-bottom: 1px solid var(--line);
  border-radius: 0;
}
.management:is(:hover, :focus-within, [data-state="open"]) { background: var(--surface-hover); }
.management .catalog-actions { position: static; align-items: center; gap: 6px; }
@container mini-settings (max-width: 440px) {
  .catalog-item.management { grid-template-columns: minmax(0, 1fr); }
  .management .catalog-actions { justify-content: flex-end; }
}
.catalog-actions button[data-state="open"] { background: var(--surface-active); color: var(--text-strong); }
:global(.mini-card-menu) {
  --menu-width: var(--reka-context-menu-content-available-width, var(--reka-dropdown-menu-content-available-width));
  --menu-height: var(--reka-context-menu-content-available-height, var(--reka-dropdown-menu-content-available-height));
  width: min(192px, var(--menu-width));
  min-width: 0;
  max-height: var(--menu-height);
}
.mini-card-menu-scroll :deep([data-task-handoff-scroll-viewport]) { max-height: calc(var(--menu-height) - 10px); }
.mini-card-action { gap: 8px; font-size: 13px; font-weight: 500; }
.mini-card-action :deep(svg) { width: 15px; height: 15px; flex-shrink: 0; }
.mini-card-action.danger, .mini-card-error { color: var(--status-danger); }
.mini-card-error { font-size: 12px; overflow-wrap: anywhere; }
</style>
