import { createElement } from 'react';
import { render, waitFor } from '@testing-library/react-native';

import { StoryDocumentPreview, htmlPreviewNavigationDisposition } from '../src/stories/StoryDocumentPreview';
import { useMobileControlPlaneRuntime, type MobileControlPlaneDomain } from '../src/control-plane/use-mobile-control-plane-runtime';

jest.mock('react-native-webview', () => ({ WebView: 'WebView' }));
jest.mock('../src/control-plane/use-mobile-control-plane-runtime', () => { const useMobileControlPlaneRuntime = jest.fn(); return { useMobileControlPlaneRuntime, useOptionalMobileControlPlaneRuntime: useMobileControlPlaneRuntime }; });
jest.mock('../src/components/theme', () => ({ useMobileTheme: () => ({ colors: { background: '#fff', error: '#f00', text: '#111', textMuted: '#666' } }) }));
jest.mock('../src/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));

const mockRuntime = jest.mocked(useMobileControlPlaneRuntime);

describe('mobile Story document preview', () => {
  test.each(['report.mdx', 'report.markdown', 'report.md.txt', 'docs.md/README', 'md', 'report.html.txt'])('shows Markdown syntax literally in %s', async (storyPath) => {
    const content = '# Title';
    const preview = jest.fn().mockResolvedValue({ content, revision: 'a'.repeat(64), size: content.length, storyPath });
    mockRuntime.mockReturnValue({ api: { stories: { preview } } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
    const screen = await render(createElement(StoryDocumentPreview, { storyId: 'story-1', nodeId: 'node-1', storyPath, title: 'title.md' }));
    expect(await screen.findByText(content)).toBeTruthy();
  });

  test('renders headings in .md documents regardless of case', async () => {
    const storyPath = 'nested/REPORT.MD';
    const content = '# Title';
    const preview = jest.fn().mockResolvedValue({ content, revision: 'a'.repeat(64), size: content.length, storyPath });
    mockRuntime.mockReturnValue({ api: { stories: { preview } } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
    const screen = await render(createElement(StoryDocumentPreview, { storyId: 'story-1', nodeId: 'node-1', storyPath }));
    expect(await screen.findByText('Title')).toBeTruthy();
    expect(screen.queryByText(content)).toBeNull();
  });

  test('keeps the embedded document local and sends only safe external links outward', () => {
    expect(htmlPreviewNavigationDisposition('about:blank')).toBe('local');
    expect(htmlPreviewNavigationDisposition('about:blank#section')).toBe('local');
    expect(htmlPreviewNavigationDisposition('data:text/html;charset=utf-8,content')).toBe('local');
    expect(htmlPreviewNavigationDisposition('https://example.com')).toBe('external');
    expect(htmlPreviewNavigationDisposition('mailto:owner@example.com')).toBe('external');
    expect(htmlPreviewNavigationDisposition('javascript:alert(1)')).toBe('blocked');
    expect(htmlPreviewNavigationDisposition('file:///etc/passwd')).toBe('blocked');
  });

  test.each(['report.html', 'nested/REPORT.HTM'])('renders %s in the isolated WebView', async (storyPath) => {
    const content = '<!doctype html><html><body><h1>Report</h1></body></html>';
    mockRuntime.mockReturnValue({ api: { stories: { preview: jest.fn().mockResolvedValue({
      content,
      revision: 'a'.repeat(64),
      size: content.length,
      storyPath,
    }) } } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);

    const screen = await render(createElement(StoryDocumentPreview, { storyId: 'story-1', nodeId: 'node-1', storyPath }));
    await waitFor(() => expect(screen.getByTestId('story-html-preview')).toBeTruthy());

    expect(screen.getByTestId('story-html-preview').props.source).toEqual({ html: content, baseUrl: 'about:blank' });
    expect(screen.queryByText(content)).toBeNull();
  });

  test('refreshes an open document when its Story content changes', async () => {
    const initial = '<p>Initial</p>';
    const updated = '<p>Updated</p>';
    const preview = jest.fn()
      .mockResolvedValueOnce({ content: initial, revision: 'a'.repeat(64), size: initial.length, storyPath: 'report.html' })
      .mockResolvedValue({ content: updated, revision: 'b'.repeat(64), size: updated.length, storyPath: 'report.html' });
    let storyDomain: MobileControlPlaneDomain | undefined;
    const register = jest.fn((domain: MobileControlPlaneDomain) => {
      storyDomain = domain;
      void domain.start(new AbortController().signal);
      return jest.fn();
    });
    mockRuntime.mockReturnValue({ api: { stories: { preview } }, coordinator: { register } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);

    const screen = await render(createElement(StoryDocumentPreview, { storyId: 'story-1', nodeId: 'node-1', storyPath: 'report.html' }));
    await waitFor(() => expect(screen.getByTestId('story-html-preview').props.source.html).toBe(initial));

    storyDomain!.onEvent({
      type: 'story.changed',
      topic: 'stories',
      payload: { storyId: 'story-1', nodeId: 'node-1', change: 'content.written' },
    });

    await waitFor(() => expect(screen.getByTestId('story-html-preview').props.source.html).toBe(updated));
    expect(preview).toHaveBeenCalledTimes(2);
    await screen.unmount();
  });
});
