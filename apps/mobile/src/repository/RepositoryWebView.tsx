import { useState } from 'react';
import { Text } from 'react-native';
import { WebView } from 'react-native-webview';
import { useMobileTheme } from '../components/theme';
import { useI18n } from '../i18n';

export function RepositoryWebView(props: { html: string } | { uri: string; directory: string }) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const [failed, setFailed] = useState(false);
  if (failed) return <Text style={{ padding: 16, color: colors.textMuted }}>{t('sessionResources.previewFailed')}</Text>;
  const local = 'uri' in props;
  return <WebView testID={local ? 'repository-media-preview' : 'repository-html-preview'} incognito javaScriptEnabled={false}
    allowFileAccess={local} allowingReadAccessToURL={local ? props.directory : undefined} allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false}
    domStorageEnabled={false} sharedCookiesEnabled={false} thirdPartyCookiesEnabled={false} mixedContentMode="never" originWhitelist={['*']}
    allowsInlineMediaPlayback allowsFullscreenVideo mediaPlaybackRequiresUserAction setSupportMultipleWindows={false} onError={() => setFailed(true)}
    onShouldStartLoadWithRequest={({ url }) => url === (local ? props.uri : 'about:blank')}
    source={local ? { uri: props.uri } : { html: props.html, baseUrl: 'about:blank' }} />;
}
