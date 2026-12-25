import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { Directory } from 'expo-file-system';
import { canAttachRuntimeFile, joinRuntimePath, parentRuntimePath, relativeExplorerPath, type ControlPlaneClient, type RepositorySessionTarget } from '@task-handoff/control-plane-client';
import type { RepositoryComposer } from '../ai-sessions/SessionWorkspace';
import type { RuntimeFileContent, RuntimeFileDirectoryListing } from '@task-handoff/protocol/runtime-files';
import { Icon } from '../components/Icon';
import { MenuView, type MenuAction } from '../components/MenuView';
import { useMobileToast } from '../components/MobileToast';
import { useMobileTheme } from '../components/theme';
import { useI18n } from '../i18n';

type Mutation = 'create' | 'rename' | 'delete';

export function RepositoryActions({ client, target, path, runtime, file, directory, download, onChanged, cwd, onCompose }: {
  cwd: string; onCompose?: RepositoryComposer;
  client: ControlPlaneClient; target: RepositorySessionTarget; path: string; runtime: boolean;
  file?: RuntimeFileContent; directory?: RuntimeFileDirectoryListing; download: boolean; onChanged(path?: string): void;
}) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const toast = useMobileToast();
  const [action, setAction] = useState<Mutation>();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => pending.current?.abort(), [client, target]);
  const filename = path.split('/').at(-1) ?? '';
  const relative = runtime && cwd ? relativeExplorerPath(cwd, path) : undefined;
  const valid = action === 'delete' || (name.trim() && !/[\\/\0]/.test(name) && !['.', '..'].includes(name.trim()) && (action !== 'rename' || name.trim() !== filename));
  const actions: MenuAction[] = [];
  if (runtime && directory) actions.push({ id: 'create', title: t('fileManager.create'), image: 'doc.badge.plus' });
  if (path) actions.push({ id: 'path', title: t('fileManager.copyPath'), image: 'doc.on.doc' });
  if (filename) actions.push({ id: 'name', title: t('fileManager.copyName'), image: 'doc.on.doc' });
  if (relative) actions.push({ id: 'relative', title: t('fileManager.copyRelative'), image: 'doc.on.doc' });
  if (runtime && path && onCompose) {
    actions.push({ id: 'insert', title: t('fileManager.insert'), image: 'text.append' });
    if (download && canAttachRuntimeFile(cwd, path)) actions.push({ id: 'attach', title: t('fileManager.attach'), image: 'paperclip' });
  }
  if (file) actions.push({ id: 'source', title: t('fileManager.copySource'), image: 'doc.plaintext' });
  if (download) actions.push({ id: 'download', title: t('fileManager.download'), image: 'square.and.arrow.down' });
  if (runtime && file?.version) actions.push({ id: 'rename', title: t('common.rename'), image: 'pencil' }, { id: 'delete', title: t('common.delete'), image: 'trash', attributes: { destructive: true } });
  if (!actions.length) return null;

  async function run(id: string) {
    if (pending.current || !actions.some((entry) => entry.id === id)) return;
    const request = new AbortController();
    const { signal } = request;
    pending.current = request;
    setBusy(true);
    setError('');
    try {
      if (id === 'source' || id === 'path' || id === 'name' || id === 'relative') {
        const text = { source: file?.content, path, name: filename, relative }[id];
        if (text === undefined) return;
        await Clipboard.setStringAsync(text);
        if (!signal.aborted) toast.show({ title: t('fileManager.copied'), tone: 'success' });
        return;
      }
      if (id === 'insert' || id === 'attach') {
        const listing = id === 'attach' ? await client.repository.runtimeDirectory(target, parentRuntimePath(path), { signal }) : undefined;
        if (signal.aborted) return;
        const entry = listing?.entries.find((item) => item.kind === 'file' && item.path === path);
        if ((id === 'attach' && !entry) || !onCompose?.({ instanceId: target.instanceId, sessionId: target.sessionId, path, file: entry })) {
          toast.show({ title: t('fileManager.composeFailed'), tone: 'error' });
        }
        return;
      }
      if (id === 'download') {
        const destination = await Directory.pickDirectoryAsync();
        if (signal.aborted) return;
        const read = runtime ? client.repository.runtimeFileContent : client.repository.fileContent;
        const response = await read(target, path, { signal });
        if (signal.aborted) return;
        if (!filename || /[\\/\0]/.test(filename) || filename === '.' || filename === '..') throw new Error('Invalid filename');
        const output = destination.createFile(filename, response.contentType?.split(';')[0] ?? null);
        output.write(response.body);
        toast.show({ title: t('fileManager.saved'), tone: 'success' });
        return;
      }
      if (!valid || !runtime || id !== action) return;
      if (action === 'create' && directory) {
        const result = await client.repository.createRuntimeFile(target, { path: joinRuntimePath(directory.path, name), content: '', expectedSnapshotId: directory.snapshotId }, { signal });
        if (!signal.aborted) onChanged(result.file?.path);
        return;
      }
      if (!file || file.path !== path) return;
      const parent = await client.repository.runtimeDirectory(target, parentRuntimePath(file.path), { signal });
      if (signal.aborted) return;
      if (!parent.entries.some((entry) => entry.path === file.path && entry.kind === 'file' && entry.editable)) throw new Error('File is no longer editable');
      const expected = { path: file.path, expectedVersion: file.version, expectedSnapshotId: parent.snapshotId };
      if (action === 'rename') {
        const result = await client.repository.renameRuntimeFile(target, { ...expected, destination: joinRuntimePath(parent.path, name) }, { signal });
        if (!signal.aborted) onChanged(result.file?.path);
      } else if (action === 'delete') {
        await client.repository.deleteRuntimeFile(target, { ...expected, confirm: true }, { signal });
        if (!signal.aborted) onChanged();
      }
    } catch (cause) {
      if (signal.aborted) return;
      const code = (cause as { code?: string })?.code;
      if (code === 'ERR_CANCELED' || code === 'ERR_CANCELLED') return;
      const message = t(code === 'RUNTIME_FILES_FILE_STALE' || code === 'RUNTIME_FILES_STATE_STALE' ? 'fileManager.stale' : 'fileManager.failed');
      if (action) setError(message);
      else toast.show({ title: message, tone: 'error' });
    } finally {
      pending.current = undefined;
      if (!signal.aborted) setBusy(false);
    }
  }

  const title = actions.find((item) => item.id === action)?.title;
  return <>
    {busy ? <ActivityIndicator style={styles.trigger} /> : <MenuView testID="repository-action-menu" actions={actions} title={t('fileManager.actions')} onPressAction={({ nativeEvent: { event } }) => {
      if (event === 'create' || event === 'rename' || event === 'delete') {
        setError(''); setName(event === 'rename' ? filename : ''); setAction(event);
      } else void run(event);
    }}>
      <View accessible accessibilityRole="button" accessibilityLabel={t('fileManager.actions')} style={styles.trigger}><Icon name="ellipsis-horizontal" color={colors.primary} /></View>
    </MenuView>}
    {action && <Modal transparent animationType="fade" onRequestClose={() => { if (!busy) setAction(undefined); }}>
      <KeyboardAvoidingView style={styles.overlay} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <View accessibilityViewIsModal style={[styles.dialog, { backgroundColor: colors.surface }]}>
          <Text style={[styles.title, { color: colors.text }]}>{title}</Text>
          <Text style={[styles.path, { color: colors.textMuted }]}>{action === 'delete' ? t('fileManager.remove', { path }) : path}</Text>
          {action !== 'delete' && <TextInput autoFocus autoCorrect={false} autoCapitalize="none" selectTextOnFocus editable={!busy} value={name} onChangeText={setName}
            accessibilityLabel={t('fileManager.nameInput')} placeholder={t('fileManager.nameInput')} placeholderTextColor={colors.textMuted} style={[styles.input, { color: colors.text, borderColor: colors.border }]} />}
          {error ? <Text accessibilityLiveRegion="polite" style={{ color: colors.error }}>{error}</Text> : null}
          <View style={styles.buttons}>
            <Pressable accessibilityRole="button" disabled={busy} onPress={() => setAction(undefined)} style={styles.button}><Text style={{ color: colors.text }}>{t('common.cancel')}</Text></Pressable>
            <Pressable testID="repository-confirm" accessibilityRole="button" disabled={busy || !valid} onPress={() => void run(action)} style={styles.button}><Text style={{ color: !valid || busy ? colors.textMuted : action === 'delete' ? colors.error : colors.primary }}>{t('common.confirm')}</Text></Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>}
  </>;
}

const styles = StyleSheet.create({
  trigger: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  overlay: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20, backgroundColor: 'rgba(0,0,0,0.4)' },
  dialog: { width: '100%', maxWidth: 420, padding: 18, gap: 12, borderRadius: 14 },
  title: { fontSize: 17, fontWeight: '500' }, path: { fontSize: 14, lineHeight: 20 },
  input: { minHeight: 44, fontSize: 16, borderRadius: 8, borderWidth: 1, paddingHorizontal: 10 },
  buttons: { flexDirection: 'row', justifyContent: 'flex-end', gap: 12 }, button: { minHeight: 44, paddingHorizontal: 12, justifyContent: 'center' },
});
