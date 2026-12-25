import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { isAbsoluteRuntimePath, joinRuntimePath, normalizeRepositoryRelativePath, parentRuntimePath, repositoryPreviewKind, type ControlPlaneClient, type RepositorySessionTarget } from '@task-handoff/control-plane-client';
import type { MarkdownImageProps } from '../components/markdown-image';
import { repositoryMarkdownBasePath } from './repositoryChangePresentation';
import { RepositorySvgPreview } from './RepositorySvgPreview';

import { AttachmentImage } from '../ai-sessions/AttachmentImage';
import { useRemoteSessionImage } from '../ai-sessions/session-media';
import { useMobileTheme } from '../components/theme';
import { useI18n } from '../i18n';

type Scope = {
  client: ControlPlaneClient;
  path: string;
  runtimeFiles: boolean;
  target: RepositorySessionTarget;
};

export const RepositoryDocumentContext = createContext<Scope | undefined>(undefined);

export function RepositoryMarkdownImage({ path, name }: MarkdownImageProps) {
  const scope = useContext(RepositoryDocumentContext);
  if (!scope || !['image', 'svg'].includes(repositoryPreviewKind(path))) return <Text>{name}</Text>;
  const resolved = scope.runtimeFiles ? joinRuntimePath(parentRuntimePath(scope.path), path)
    : isAbsoluteRuntimePath(path) ? undefined : normalizeRepositoryRelativePath([repositoryMarkdownBasePath(scope.path), path].filter(Boolean).join('/'));
  if (!resolved) return <Text>{name}</Text>;
  if (repositoryPreviewKind(resolved) === 'svg') return <MarkdownSvg key={resolved} {...scope} path={resolved} />;
  return <RepositoryImagePreview {...scope} path={resolved} inline />;
}

function MarkdownSvg({ client, path, runtimeFiles, target }: Scope) {
  const [content, setContent] = useState<string>();
  useEffect(() => {
    const abort = new AbortController();
    const read = runtimeFiles ? client.repository.runtimeFile : client.repository.file;
    void read(target, path, { signal: abort.signal }).then((file) => {
      if (!abort.signal.aborted) setContent(file.content);
    }, () => { if (!abort.signal.aborted) setContent(''); });
    return () => abort.abort();
  }, [client, path, runtimeFiles, target]);
  return <View style={styles.svg}>{content === undefined ? <ActivityIndicator /> : <RepositorySvgPreview content={content} path={path} />}</View>;
}

export function RepositoryImagePreview({ client, path, runtimeFiles, target, inline }: Scope & { inline?: boolean }) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const load = useCallback(async (signal: AbortSignal) => {
    const read = runtimeFiles ? client.repository.runtimeFileContent : client.repository.fileContent;
    const response = await read(target, path, { signal });
    if (!response.contentType?.toLowerCase().startsWith('image/')) throw new Error('Expected image content');
    return response;
  }, [client, path, runtimeFiles, target]);
  const { uri, failed, retry } = useRemoteSessionImage(load);
  if (failed) return <View style={styles.center} testID="repository-error">
    <Text style={{ color: colors.textMuted }}>{t('attachments.loadFailed')}</Text>
    <Pressable accessibilityRole="button" onPress={retry} style={styles.retry}><Text style={{ color: colors.primary }}>{t('common.retry')}</Text></Pressable>
  </View>;
  if (!uri) return <ActivityIndicator style={styles.center} />;
  const image = <AttachmentImage inline name={path.split('/').pop() || path} onRetryLoad={retry} uri={uri} />;
  return inline ? image : <ScrollView contentContainerStyle={styles.content} testID="repository-image-preview">{image}</ScrollView>;
}

const styles = StyleSheet.create({
  svg: { width: '100%', height: 220 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  retry: { justifyContent: 'center', minHeight: 44, paddingHorizontal: 16 },
  content: { flexGrow: 1, justifyContent: 'center', padding: 12 },
});
