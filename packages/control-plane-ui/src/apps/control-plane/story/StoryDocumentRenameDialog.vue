<template>
  <Dialog :open="Boolean(target)" @update:open="(open) => !open && close()">
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{{ t("stories.renameDocument.title") }}</DialogTitle>
        <DialogDescription class="sr-only">{{ target?.document.storyPath }}</DialogDescription>
      </DialogHeader>
      <form class="grid gap-3" @submit.prevent="submit">
        <label for="story-document-title" class="text-sm">{{ t("stories.renameDocument.label") }}</label>
        <Input
          id="story-document-title"
          v-model="draft"
          :maxlength="titleSchema.maxLength ?? undefined"
          :disabled="saving"
          autocomplete="off"
          autofocus
        />
        <p v-if="error" class="story-document-rename-error" role="alert">{{ error }}</p>
        <DialogFooter>
          <Button type="button" variant="outline" :disabled="saving" @click="close">{{ t("common.actions.cancel") }}</Button>
          <Button type="submit" :disabled="!canSubmit">{{ saving ? t("stories.editor.saving") : t("common.actions.save") }}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { StoryDocumentSchema, type StoryDocument } from "@task-handoff/protocol/stories";
import { sharedControlPlaneClient } from "../../../api/sharedClient";
import { translateApiError } from "../../../i18n/apiError";
import { Button } from "../../../components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../../components/ui/dialog";
import { Input } from "../../../components/ui/input";

const props = defineProps<{ target?: { storyId: string; nodeId: string; document: StoryDocument } }>();
const emit = defineEmits<{ close: []; renamed: [nodeId: string] }>();
const { t } = useI18n();
const titleSchema = StoryDocumentSchema.shape.title;
const draft = ref("");
const saving = ref(false);
const error = ref("");
const title = computed(() => draft.value.trim());
const canSubmit = computed(() => !saving.value && title.value !== props.target?.document.title && titleSchema.safeParse(title.value).success);

watch(() => props.target, (target) => {
  draft.value = target?.document.title ?? "";
  error.value = "";
}, { immediate: true });

function close() {
  if (!saving.value) emit("close");
}

async function submit() {
  const target = props.target;
  if (!target || !canSubmit.value) return;
  saving.value = true;
  error.value = "";
  try {
    await sharedControlPlaneClient.stories.updateDocument(target.storyId, target.nodeId, target.document.storyPath, { title: title.value });
    emit("renamed", target.nodeId);
    emit("close");
  } catch (cause) {
    error.value = translateApiError(cause, t, t("stories.errors.renameDocumentFailed"));
  } finally {
    saving.value = false;
  }
}
</script>

<style scoped>
.story-document-rename-error {
  color: var(--status-danger);
  font-size: 13px;
}
</style>
