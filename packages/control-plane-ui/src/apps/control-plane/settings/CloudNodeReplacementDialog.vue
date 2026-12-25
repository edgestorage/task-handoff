<template>
  <AlertDialog :open="true" @update:open="(open) => { if (!open) emit('cancel'); }">
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{{ t('settings.cloud.nodeForceTitle', { name: confirmation.node.name }) }}</AlertDialogTitle>
        <AlertDialogDescription>{{ t('settings.cloud.nodeForceDescription', { from: confirmation.from, to: confirmation.to }) }}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>{{ t('common.actions.cancel') }}</AlertDialogCancel>
        <Button variant="destructive" @click="emit('confirm', confirmation)">{{ t('settings.cloud.nodeForceBind') }}</Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '../../../components/ui/alert-dialog';
import { Button } from '../../../components/ui/button';
import type { BindingConfirmation } from './useCloudNodeBindings';

defineProps<{ confirmation: BindingConfirmation }>();
const emit = defineEmits<{ cancel: []; confirm: [confirmation: BindingConfirmation] }>();
const { t } = useI18n();
</script>
