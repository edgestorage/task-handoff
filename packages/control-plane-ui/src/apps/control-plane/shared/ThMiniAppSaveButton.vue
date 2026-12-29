<template>
  <TooltipProvider v-if="app?.hasProject" :delay-duration="120">
    <Tooltip>
      <TooltipTrigger as-child>
        <Button type="button" variant="ghost" size="icon-sm" :aria-label="label" class="disabled:pointer-events-auto disabled:hover:bg-transparent"
          :disabled="pending || app.retention === 'saved'" @click.stop="saveMiniApp(app)">
          <LoaderCircle v-if="pending" :size="15" class="animate-spin motion-reduce:animate-none" />
          <Check v-else-if="app.retention === 'saved'" :size="15" />
          <Save v-else :size="15" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top">{{ label }}</TooltipContent>
    </Tooltip>
  </TooltipProvider>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { Check, LoaderCircle, Save } from "@lucide/vue";
import type { ThMiniAppRecord } from "@task-handoff/protocol/th-mini-apps";
import { Button } from "../../../components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../../components/ui/tooltip";
import { useSaveMiniApp } from "./useSaveMiniApp";

const props = defineProps<{ app?: ThMiniAppRecord }>();
const { t } = useI18n();
const { pending, saveMiniApp } = useSaveMiniApp();
const label = computed(() => props.app?.retention === "saved" ? t("instances.settings.miniSaved") : t("instances.settings.miniSave"));

</script>
