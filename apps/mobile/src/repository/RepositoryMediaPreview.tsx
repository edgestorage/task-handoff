import { useEffect, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import { randomUUID } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import { repositoryMediaKind, type ControlPlaneClient, type RepositorySessionTarget } from '@task-handoff/control-plane-client';
import { AttachmentImage } from '../ai-sessions/AttachmentImage';
import { Icon } from '../components/Icon';
import { useMobileTheme } from '../components/theme';
import { useI18n } from '../i18n';
import { RepositoryWebView } from './RepositoryWebView';

type Document = { uri: string; directory: string; pdf: boolean };
type Page = { uri: string; count: number };

function AndroidPdf({ uri, name }: { uri: string; name: string }) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const [index, setIndex] = useState(0);
  const [page, setPage] = useState<(Page & { index: number }) | null>();
  useEffect(() => {
    const renderer = requireOptionalNativeModule<{ renderPage(uri: string, index: number): Promise<Page> }>('TaskHandoffPdf');
    let active = true;
    let image: File | undefined;
    async function render() {
      if (!renderer) throw new Error('Missing PDF renderer');
      const next = await renderer.renderPage(uri, index);
      image = new File(next.uri);
      if (active) setPage({ ...next, index });
      else if (image.exists) image.delete();
    }
    void render().catch(() => { if (active) setPage(null); });
    return () => { active = false; if (image?.exists) image.delete(); };
  }, [index, uri]);
  if (page === null) return <Text style={{ color: colors.textMuted }}>{t('fileManager.unavailable')}</Text>;
  if (page?.index !== index) return <ActivityIndicator style={styles.center} />;
  return <View style={styles.center}>
    <AttachmentImage inline uri={page.uri} name={name} />
    <View style={styles.controls}>
      <Pressable accessibilityLabel={t('fileManager.previous')} accessibilityRole="button" disabled={!index} onPress={() => setIndex(index - 1)} style={styles.button}><Icon name="chevron-back" color={index ? colors.primary : colors.textMuted} /></Pressable>
      <Text style={{ color: colors.text }}>{index + 1} / {page.count}</Text>
      <Pressable accessibilityLabel={t('fileManager.next')} accessibilityRole="button" disabled={index + 1 >= page.count} onPress={() => setIndex(index + 1)} style={styles.button}><Icon name="chevron-forward" color={index + 1 < page.count ? colors.primary : colors.textMuted} /></Pressable>
    </View>
  </View>;
}

export function RepositoryMediaPreview({ client, runtimeFiles, target, path }: {
  client: ControlPlaneClient; runtimeFiles: boolean; target: RepositorySessionTarget; path: string;
}) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const [result, setResult] = useState<Document | 'too-large' | 'failed'>();
  useEffect(() => {
    const abort = new AbortController();
    let directory: Directory | undefined;
    async function load() {
      const read = runtimeFiles ? client.repository.runtimeFileContent : client.repository.fileContent;
      const { body, contentType } = await read(target, path, { signal: abort.signal, previewBytes: 32 * 1024 * 1024 });
      if (abort.signal.aborted) return;
      const kind = repositoryMediaKind(contentType);
      if (kind !== 'video' && kind !== 'audio' && kind !== 'pdf') throw new Error('Unsupported media type');
      directory = new Directory(Paths.cache, `repository-preview-${randomUUID()}`);
      directory.create();
      const extension = kind === 'pdf' ? 'pdf' : path.split('.').at(-1)!.toLowerCase();
      if (!/^[a-z0-9]+$/.test(extension)) throw new Error('Invalid extension');
      const file = new File(directory, `document.${extension}`);
      file.create();
      file.write(body);
      if (kind === 'pdf') return setResult({ uri: file.uri, directory: directory.uri, pdf: true });
      const player = new File(directory, 'player.html');
      player.create();
      player.write(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; media-src file:; style-src 'unsafe-inline'"><style>body{display:grid;place-items:center;margin:0;height:100vh;background:#17181c}audio,video{width:100%;max-height:100vh}</style><${kind} src="document.${extension}" controls playsinline preload="metadata"></${kind}>`);
      setResult({ uri: player.uri, directory: directory.uri, pdf: false });
    }
    void load().catch((cause) => { if (!abort.signal.aborted) setResult(cause?.code === 'FILE_PREVIEW_TOO_LARGE' ? 'too-large' : 'failed'); });
    return () => { abort.abort(); if (directory?.exists) directory.delete(); };
  }, [client, path, runtimeFiles, target]);
  if (typeof result === 'string') return <View style={styles.center}><Text style={{ color: colors.textMuted }}>{t(result === 'too-large' ? 'fileManager.large' : 'fileManager.unavailable')}</Text></View>;
  if (!result) return <ActivityIndicator style={styles.center} />;
  if (result.pdf && Platform.OS === 'android') return <AndroidPdf uri={result.uri} name={path} />;
  return <RepositoryWebView uri={result.uri} directory={result.directory} />;
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 12 },
  controls: { flexDirection: 'row', gap: 12, alignItems: 'center' }, button: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
});
