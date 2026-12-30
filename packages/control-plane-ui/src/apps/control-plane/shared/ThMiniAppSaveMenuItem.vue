<template>
  <ContextMenuItem
    v-if="app?.hasProject"
    class="instance-action-item"
    :disabled="pending || app.retention === 'saved'"
    @select="saveMiniApp(app)"
  >
    <Save :size="14" aria-hidden="true" />
    <span>{{ t(app.retention === 'saved' ? 'instances.settings.miniSaved' : 'instances.settings.miniSave') }}</span>
  </ContextMenuItem>
</template>

<script setup lang="ts">
import { Save } from "@lucide/vue";
import type { ThMiniAppRecord } from "@task-handoff/protocol/th-mini-apps";
import { useI18n } from "vue-i18n";
import { ContextMenuItem } from "../../../components/ui/context-menu";
import { useSaveMiniApp } from "./useSaveMiniApp";

defineProps<{ app?: ThMiniAppRecord }>();
const { t } = useI18n();
const { pending, saveMiniApp } = useSaveMiniApp();
</script>
