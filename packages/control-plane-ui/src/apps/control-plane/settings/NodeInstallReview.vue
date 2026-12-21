<template>
  <section class="install-review" :aria-label="t('settings.installClaim.review')">
    <p role="status">{{ t(connected ? `settings.installClaim.${snapshot.status}` : 'settings.installClaim.reconnecting', { time: formatDateTime(new Date(snapshot.expiresAt), locale) }) }}</p>
    <template v-if="snapshot.candidates.length && connected">
      <p>{{ t('settings.installClaim.verify') }}</p>
      <code>{{ logs }}</code>
      <ToggleGroup type="single" orientation="vertical" :aria-label="t('settings.installClaim.review')" class="candidates"
        :model-value="selection" :disabled="busy" @update:model-value="choose">
        <ToggleGroupItem v-for="candidate in snapshot.candidates" :key="key(candidate)" :value="key(candidate)" class="candidate">
          <span>{{ candidate.nodeId }}</span>
          <span>{{ t(candidate.online ? 'settings.installClaim.present' : 'settings.installClaim.offline') }}</span>
          <code>{{ candidate.fingerprint }}</code>
        </ToggleGroupItem>
      </ToggleGroup>
      <label v-if="selected?.online" :for="inputId">
        {{ t('settings.installClaim.fingerprint') }}
        <ControlPlaneInput :id="inputId" v-model="fingerprint" autocomplete="off" :spellcheck="false" :disabled="busy"
          :aria-invalid="mismatch" :aria-describedby="mismatch ? `${inputId}-error` : undefined" />
        <span v-if="mismatch" :id="`${inputId}-error`" role="alert">{{ t('settings.installClaim.mismatch') }}</span>
      </label>
    </template>
    <div class="actions">
      <Button type="button" size="sm" variant="outline" :disabled="busy" @click="emit('decide', { action: 'cancel', expectedRevision: snapshot.revision })">
        <X aria-hidden="true" />{{ t('settings.installClaim.cancel') }}
      </Button>
      <template v-if="selected && connected">
        <Button type="button" size="sm" variant="outline" :disabled="busy" @click="submit('reject')">
          <Ban aria-hidden="true" />{{ t('settings.installClaim.reject') }}
        </Button>
        <Button type="button" size="sm" :disabled="busy || !verified" @click="submit('approve')">
          <Check aria-hidden="true" />{{ t('settings.installClaim.approve') }}
        </Button>
      </template>
    </div>
  </section>
</template>
<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Ban, Check, X } from '@lucide/vue';
import type { NodeInstallDecision, NodeInstallSnapshot } from '@task-handoff/protocol/control-plane';
import { Button } from '../../../components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '../../../components/ui/toggle-group';
import { useControlPlaneLocale } from '../../../i18n/index';
import { formatDateTime } from '../../../i18n/presentation';
import ControlPlaneInput from '../shared/ControlPlaneInput.vue';

const props = defineProps<{ snapshot: NodeInstallSnapshot; connected: boolean; busy: boolean; logs: string }>();
const emit = defineEmits<{ decide: [decision: NodeInstallDecision] }>();
const { t } = useI18n();
const { locale } = useControlPlaneLocale();
const inputId = useId();
const key = (candidate: NodeInstallSnapshot['candidates'][number]) => JSON.stringify([candidate.nodeId, candidate.fingerprint]);
const selection = ref('');
const fingerprint = ref('');
const selected = computed(() => props.snapshot.candidates.find(candidate => key(candidate) === selection.value));
const verified = computed(() => selected.value?.online === true && fingerprint.value.trim() === selected.value.fingerprint);
const mismatch = computed(() => Boolean(fingerprint.value.trim()) && !verified.value);
function choose(value: unknown) {
  selection.value = typeof value === 'string' ? value : '';
  fingerprint.value = '';
}
watch([() => props.snapshot, () => props.connected], () => choose(''), { flush: 'sync' });
function submit(action: 'approve' | 'reject') {
  if (!selected.value || props.busy || !props.connected || (action === 'approve' && !verified.value)) return;
  const { nodeId, fingerprint } = selected.value;
  emit('decide', { action, nodeId, fingerprint, expectedRevision: props.snapshot.revision });
}
</script>
<style scoped>
.install-review, .install-review label, .candidates { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; min-width: 0; }
.install-review { font-size: 12px; line-height: 1.5; }
.install-review p { margin: 0; color: var(--text-muted); }
.install-review code, .candidate span { white-space: normal; overflow-wrap: anywhere; text-align: left; }
.candidates .candidate { display: grid; grid-template-columns: minmax(0, 1fr) auto; height: auto; padding: 8px 10px; gap: 4px 8px; border: 1px solid var(--line); }
.candidate code { grid-column: 1 / -1; font-size: 12px; font-weight: 400; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; }
.install-review [role="alert"] { color: var(--status-danger); }
</style>
