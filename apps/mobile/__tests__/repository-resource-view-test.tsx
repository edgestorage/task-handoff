import 'react-native-gesture-handler/jestSetup';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import type { ControlPlaneClient } from '@task-handoff/control-plane-client';
import type { RepositoryChanges, RepositoryContext, RepositoryDiff } from '@task-handoff/protocol/repository';
import { RepositoryResourceView } from '../src/repository/RepositoryResourceView';
import { RepositoryChangeDiffBody } from '../src/repository/RepositoryChangeDiffCard';
import { ReviewCell, ReviewViewport } from '../src/repository/ReviewViewport';

const mockWriteImage = jest.fn();
const mockDeleteImage = jest.fn();
jest.mock('../src/components/MenuView', () => ({ MenuView: 'MockMenu' }));
jest.mock('expo-file-system', () => ({
  File: jest.fn().mockImplementation((_: unknown, name: string) => ({ uri: `file:///cache/${name.startsWith('session-image-') ? 'logo.png' : name}`, create: jest.fn(), write: mockWriteImage, delete: mockDeleteImage })),
  Directory: jest.fn().mockImplementation(() => ({ uri: 'file:///cache/', exists: true, create: jest.fn(), delete: mockDeleteImage })),
  Paths: { cache: 'file:///cache/' },
}));

const target = { instanceId: 'instance_1', sessionKind: 'ai-session' as const, sessionId: 'session_1' };
const listing = { path: '', snapshotId: 'snapshot_1', entries: [{ name: 'file.ts', path: 'file.ts', kind: 'file', traversable: false, editable: true }] };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

test.each([['sample.pdf', 'application/pdf', 'document.pdf'], ['sample.mp4', 'video/mp4', 'player.html'], ['sample.wav', 'audio/wav', 'player.html']])('opens %s using authenticated bytes and a private local viewer', async (name, contentType, local) => {
  const runtimeFileContent = jest.fn().mockResolvedValue({ body: new Uint8Array([1, 2]), contentType });
  const client = { repository: { runtimeFileContent } } as unknown as ControlPlaneClient;
  const screen = await render(<RepositoryResourceView active client={client} fileRequest={{ href: `/tmp/${name}`, id: 1 }} page="files" ready runtimeFiles target={target} workspaceIdentity={name} />);
  const preview = await screen.findByTestId('repository-media-preview');
  expect(preview.props.source.uri).toBe(`file:///cache/${local}`);
  expect(preview.props.onShouldStartLoadWithRequest({ url: 'file:///another/path' })).toBe(false);
  expect(runtimeFileContent).toHaveBeenCalledWith(target, `/tmp/${name}`, { signal: expect.any(AbortSignal), previewBytes: 32 * 1024 * 1024 });
  await screen.unmount();
  expect(runtimeFileContent.mock.calls[0][2].signal.aborted).toBe(true);
});

test('directory search uses the active directory, shows truncated results and opens the authoritative path', async () => {
  const runtimeDirectory = jest.fn().mockResolvedValue({ ...listing, path: '/root' });
  const runtimeFile = jest.fn().mockResolvedValue({ path: '/root/docs/a.txt', content: 'inside' });
  const searchRuntimeFiles = jest.fn().mockResolvedValue({ entries: [{ name: 'a.txt', path: '/root/docs/a.txt', kind: 'file' }], truncated: true });
  const client = { repository: { runtimeDirectory, runtimeFile, searchRuntimeFiles } } as unknown as ControlPlaneClient;
  const screen = await render(<RepositoryResourceView active client={client} page="files" ready runtimeFiles repositoryPathSearch runtimeRoot="/root" target={target} workspaceIdentity="search-root" />);
  await fireEvent.changeText(await screen.findByLabelText('Search files and folders'), 'a.txt');
  await fireEvent.press(await screen.findByText('a.txt'));
  expect(searchRuntimeFiles).toHaveBeenCalledWith(target, '/root', 'a.txt', 100, { signal: expect.any(AbortSignal) });
  expect(runtimeFile).toHaveBeenCalledWith(target, '/root/docs/a.txt', { signal: expect.any(AbortSignal) });
  await fireEvent.press(screen.getByLabelText('Back to list'));
  expect(runtimeDirectory).toHaveBeenLastCalledWith(target, '/root/docs', { signal: expect.any(AbortSignal) });
});

test('creating and renaming a file uses snapshots, deletion waits for confirmation and stale versions are not retried', async () => {
  const runtimeDirectory = jest.fn().mockResolvedValue({ path: '/root', snapshotId: 'snapshot_a', entries: ['a.txt', 'b.txt'].map((name) => ({ name, path: `/root/${name}`, kind: 'file', editable: true, traversable: false })) });
  const runtimeFile = jest.fn(async (_target, path) => ({ path, version: `v:${path}`, content: 'test' }));
  const createRuntimeFile = jest.fn().mockResolvedValue({ file: { path: '/root/a.txt' } });
  const renameRuntimeFile = jest.fn().mockResolvedValue({ file: { path: '/root/b.txt' } });
  const deleteRuntimeFile = jest.fn().mockRejectedValue({ code: 'RUNTIME_FILES_FILE_STALE' });
  const client = { repository: { runtimeDirectory, runtimeFile, createRuntimeFile, renameRuntimeFile, deleteRuntimeFile } } as unknown as ControlPlaneClient;
  const screen = await render(<RepositoryResourceView active client={client} page="files" ready runtimeFiles runtimeRoot="/root" target={target} workspaceIdentity="menu-mutation" />);
  const choose = async (event: string) => {
    const menu = screen.getByTestId('repository-action-menu');
    expect(menu.props.actions).toContainEqual(expect.objectContaining({ id: event }));
    await fireEvent(menu, 'pressAction', { nativeEvent: { event } });
  };
  await screen.findByText('a.txt');
  await choose('create');
  await fireEvent.changeText(screen.getByLabelText('File name'), '../escape');
  expect(screen.getByTestId('repository-confirm')).toBeDisabled();
  await fireEvent.changeText(screen.getByLabelText('File name'), 'a.txt');
  await fireEvent.press(screen.getByTestId('repository-confirm'));
  expect(createRuntimeFile).toHaveBeenCalledWith(target, { path: '/root/a.txt', content: '', expectedSnapshotId: 'snapshot_a' }, expect.anything());
  await screen.findByTestId('repository-source-preview');
  await choose('rename');
  await fireEvent.changeText(screen.getByLabelText('File name'), 'b.txt');
  await fireEvent.press(screen.getByTestId('repository-confirm'));
  expect(renameRuntimeFile).toHaveBeenCalledWith(target, { path: '/root/a.txt', destination: '/root/b.txt', expectedVersion: 'v:/root/a.txt', expectedSnapshotId: 'snapshot_a' }, expect.anything());
  await screen.findByText('/root/b.txt');
  await choose('delete');
  expect(deleteRuntimeFile).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId('repository-confirm'));
  expect(await screen.findByText(/file or folder has changed/)).toBeTruthy();
  expect(deleteRuntimeFile).toHaveBeenCalledTimes(1);
  expect(deleteRuntimeFile).toHaveBeenCalledWith(target, { path: '/root/b.txt', expectedVersion: 'v:/root/b.txt', expectedSnapshotId: 'snapshot_a', confirm: true }, expect.anything());
});

test('a late response from an old session cannot overwrite the current repository', async () => {
  const old = deferred<typeof listing>();
  const directory = jest.fn().mockImplementationOnce(() => old.promise).mockResolvedValue({ ...listing, entries: [{ ...listing.entries[0], name: 'current.ts', path: 'current.ts' }] });
  const client = { repository: { directory } } as unknown as ControlPlaneClient;
  const props = { active: true, client, page: 'files' as const, ready: true };
  const screen = await render(<RepositoryResourceView {...props} target={target} workspaceIdentity="old" />);
  const oldSignal = directory.mock.calls[0][2].signal as AbortSignal;
  await screen.rerender(<RepositoryResourceView {...props} target={{ ...target, sessionId: 'session_2' }} workspaceIdentity="current" />);
  await waitFor(() => expect(screen.getByText('current.ts')).toBeTruthy());
  expect(oldSignal.aborted).toBe(true);
  await act(async () => old.resolve(listing));
  expect(screen.queryByText('file.ts')).toBeNull();
  expect(screen.getByText('current.ts')).toBeTruthy();
});

test('file navigation stays within the resource and uses explicit reads without a timer', async () => {
  const directory = jest.fn().mockResolvedValue(listing);
  const file = jest.fn().mockResolvedValue({ path: 'file.ts', content: 'hello resource', byteLength: 14, version: 'version_000000001', mode: { executable: false } });
  const client = { repository: { directory, file } } as unknown as ControlPlaneClient;
  const screen = await render(<RepositoryResourceView active client={client} page="files" ready target={target} workspaceIdentity="navigation-test" />);
  await waitFor(() => expect(screen.getByText('file.ts')).toBeTruthy());
  await fireEvent.press(screen.getByText('file.ts'));
  await waitFor(() => expect(screen.getByText('hello resource')).toBeTruthy());
  expect(file).toHaveBeenCalledWith(target, 'file.ts', expect.objectContaining({ signal: expect.anything() }));
  await fireEvent.press(screen.getByLabelText(/Back to list|返回列表/));
  await waitFor(() => expect(screen.getByText('file.ts')).toBeTruthy());
  expect(directory).toHaveBeenCalledTimes(2);
});

test.each([true, false])('clicking a raster image skips the text reader and releases the preview on back (runtime: %s)', async (runtimeFiles) => {
  const path = runtimeFiles ? '/project/build/logo #1.PNG' : 'build/logo #1.PNG';
  const directory = jest.fn().mockResolvedValue({ ...listing, entries: [{ ...listing.entries[0], name: 'logo #1.PNG', path }] });
  const text = jest.fn().mockRejectedValue({ code: 'RUNTIME_FILES_FILE_BINARY' });
  const bytes = new Uint8Array([137, 80, 78, 71]);
  const binary = jest.fn().mockResolvedValue({ body: bytes, contentType: 'image/png' });
  const client = { repository: { directory, runtimeDirectory: directory, runtimeFile: text, file: text, ...(runtimeFiles ? { runtimeFileContent: binary } : { fileContent: binary }) } } as unknown as ControlPlaneClient;
  const screen = await render(<SafeAreaInsetsContext.Provider value={{ top: 0, bottom: 0, left: 0, right: 0 }}>
    <RepositoryResourceView active client={client} page="files" ready runtimeFiles={runtimeFiles} repositoryFileContent={!runtimeFiles} runtimeRoot="/project" target={target} workspaceIdentity={`raster-${runtimeFiles}`} />
  </SafeAreaInsetsContext.Provider>);
  await fireEvent.press(await screen.findByText('logo #1.PNG'));
  expect(await screen.findByTestId('repository-image-preview')).toBeTruthy();
  expect(screen.getByTestId('attachment-image-thumbnail').props.source.uri).toBe('file:///cache/logo.png');
  await fireEvent.press(screen.getByTestId('attachment-image-thumbnail'));
  expect(screen.getByTestId('attachment-image-preview').props.source.uri).toBe('file:///cache/logo.png');
  await fireEvent(screen.getByTestId('attachment-image-preview'), 'accessibilityEscape');
  expect(screen.queryByTestId('attachment-image-preview')).toBeNull();
  expect(binary).toHaveBeenCalledTimes(1);
  expect(binary).toHaveBeenCalledWith(target, path, { signal: expect.any(AbortSignal) });
  expect(mockWriteImage).toHaveBeenCalledWith(bytes);
  expect(text).not.toHaveBeenCalled();
  const signal = binary.mock.calls[0][2].signal as AbortSignal;
  await fireEvent.press(screen.getByLabelText(/Back to list|返回列表/));
  expect(signal.aborted).toBe(true);
  expect(mockDeleteImage).toHaveBeenCalled();
  expect(await screen.findByText('logo #1.PNG')).toBeTruthy();
});

test('a session image link retries an invalid binary response without invoking the text editor', async () => {
  const runtimeFileContent = jest.fn().mockResolvedValueOnce({ body: new Uint8Array(), contentType: 'text/html' })
    .mockResolvedValueOnce({ body: new Uint8Array([137]), contentType: 'image/png' });
  const client = { repository: { runtimeFileContent } } as unknown as ControlPlaneClient;
  const screen = await render(<RepositoryResourceView active client={client} page="files" ready runtimeFiles fileRequest={{ href: '/tmp/a%20b.png', id: 1 }} target={target} workspaceIdentity="image-link-retry" />);
  await fireEvent.press(await screen.findByText('Retry'));
  expect(await screen.findByTestId('repository-image-preview')).toBeTruthy();
  expect(runtimeFileContent).toHaveBeenCalledTimes(2);
  expect(runtimeFileContent).toHaveBeenLastCalledWith(target, '/tmp/a b.png', { signal: expect.any(AbortSignal) });
});

test('v0.0.81 directories without either raw file capability do not send image requests', async () => {
  const directory = jest.fn().mockResolvedValue({ ...listing, entries: [{ ...listing.entries[0], name: 'icon.png', path: 'icon.png' }] });
  const read = jest.fn();
  const client = { repository: { directory, file: read, fileContent: read, runtimeFileContent: read } } as unknown as ControlPlaneClient;
  const screen = await render(<RepositoryResourceView active client={client} page="files" ready target={target} workspaceIdentity="old-image-link" />);
  await fireEvent.press(await screen.findByText('icon.png'));
  expect(screen.getByText('Image preview is unavailable on this connection.')).toBeTruthy();
  expect(read).not.toHaveBeenCalled();
});

test.each([['table.csv', 'Name,City\r\nSara,"Paris, FR"', 'Paris, FR'], ['data.tsv', 'Name\tCity\nSam\tTokyo', 'Tokyo']])('renders cells and switches to the original %s', async (name, content, cell) => {
  const runtimeFile = jest.fn().mockResolvedValue({ path: `/tmp/${name}`, content });
  const client = { repository: { runtimeFile } } as unknown as ControlPlaneClient;
  const screen = await render(<RepositoryResourceView active client={client} fileRequest={{ href: `/tmp/${name}`, id: 1 }} page="files" ready runtimeFiles target={target} workspaceIdentity={name} />);
  expect(await screen.findByText(cell)).toBeTruthy();
  await fireEvent.press(screen.getByText('Source'));
  expect(screen.getByTestId('repository-source-preview')).toBeTruthy();
  expect(runtimeFile).toHaveBeenCalledTimes(1);
});

test('HTML previews have no script or local file access and cannot navigate out', async () => {
  const runtimeFile = jest.fn().mockResolvedValue({ path: '/tmp/a.html', content: '<script>alert(1)</script><h1>Report</h1>' });
  const client = { repository: { runtimeFile } } as unknown as ControlPlaneClient;
  const screen = await render(<RepositoryResourceView active client={client} fileRequest={{ href: '/tmp/a.html', id: 1 }} page="files" ready runtimeFiles target={target} workspaceIdentity="html" />);
  const preview = await screen.findByTestId('repository-html-preview');
  expect(preview.props.javaScriptEnabled).toBe(false);
  expect(preview.props.allowFileAccess).toBe(false);
  expect(preview.props.source.html).toContain("default-src 'none'");
  expect(preview.props.onShouldStartLoadWithRequest({ url: 'https://example.com' })).toBe(false);
});

test('Markdown images resolve against the file directory without escaping a repository', async () => {
  const file = jest.fn().mockResolvedValue({ path: 'docs/index.md', content: '![Logo](../art/logo.png)\n\n![Secret](../../secret.png)' });
  const fileContent = jest.fn().mockResolvedValue({ body: new Uint8Array([1]), contentType: 'image/png' });
  const client = { repository: { file, fileContent, context: jest.fn().mockResolvedValue({ cwdRelativePath: '' }) } } as unknown as ControlPlaneClient;
  const screen = await render(<RepositoryResourceView active client={client} page="files" ready repositoryFileContent fileRequest={{ href: 'docs/index.md', id: 1 }} target={target} workspaceIdentity="document-images" />);
  await screen.findByTestId('attachment-image-thumbnail');
  expect(fileContent).toHaveBeenCalledTimes(1);
  expect(fileContent).toHaveBeenCalledWith(target, 'art/logo.png', { signal: expect.any(AbortSignal) });
});

test('SVG links open a native preview and switch to source without refetching', async () => {
  const content = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><linearGradient id="silver"><stop offset="0" stop-color="#ddd" /></linearGradient></defs><path testID="logo-path" fill="url(#silver)" d="M0 0H100V100Z"/></svg>';
  const runtimeFile = jest.fn().mockResolvedValue({ path: '/project/icon.svg', content });
  const client = { repository: { runtimeFile } } as unknown as ControlPlaneClient;
  const screen = await render(<RepositoryResourceView active client={client} fileRequest={{ href: '/project/icon.svg', id: 1 }} page="files" ready runtimeFiles target={target} workspaceIdentity="svg-view" />);
  expect(await screen.findByTestId('repository-svg-preview')).toBeTruthy();
  expect(screen.getByTestId('logo-path').props.d).toBe('M0 0H100V100Z');
  await fireEvent.press(screen.getByText('Source'));
  expect(screen.getByTestId('repository-source-preview')).toBeTruthy();
  await fireEvent.press(screen.getByText('Preview'));
  expect(screen.getByTestId('repository-svg-preview')).toBeTruthy();
  expect(runtimeFile).toHaveBeenCalledTimes(1);
});

test('SVG files cannot fetch external resources and the source remains readable', async () => {
  const runtimeFile = jest.fn().mockResolvedValue({ path: '/tmp/external.svg', content: '<svg><image href="https://example.com/tracker.png"/></svg>' });
  const client = { repository: { runtimeFile } } as unknown as ControlPlaneClient;
  const screen = await render(<RepositoryResourceView active client={client} fileRequest={{ href: '/tmp/external.svg', id: 1 }} page="files" ready runtimeFiles target={target} workspaceIdentity="external-svg" />);
  expect(await screen.findByText('Could not load the image.')).toBeTruthy();
  await fireEvent.press(screen.getByText('Source'));
  expect(screen.getByTestId('repository-source-preview')).toBeTruthy();
});

test('runtime-capable file browsing starts at the session cwd and keeps absolute paths', async () => {
  const runtimeDirectory = jest.fn().mockResolvedValue({
    path: '/tmp/runtime', snapshotId: 'snapshot_000000001',
    entries: [{ name: 'run.sh', path: '/tmp/runtime/run.sh', kind: 'file', traversable: false, editable: true }],
  });
  const runtimeFile = jest.fn().mockResolvedValue({ path: '/tmp/runtime/run.sh', content: 'outside workspace', byteLength: 17, version: 'version_000000001', mode: { executable: true } });
  const repositoryDirectory = jest.fn();
  const client = { repository: { directory: repositoryDirectory, runtimeDirectory, runtimeFile } } as unknown as ControlPlaneClient;
  const screen = await render(<RepositoryResourceView active client={client} page="files" ready runtimeFiles runtimeRoot="/tmp/runtime" target={target} workspaceIdentity="runtime-files" />);

  await waitFor(() => expect(screen.getByText('run.sh')).toBeTruthy());
  expect(runtimeDirectory).toHaveBeenCalledWith(target, '/tmp/runtime', expect.objectContaining({ signal: expect.anything() }));
  expect(repositoryDirectory).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('run.sh'));
  await waitFor(() => expect(screen.getByText('outside workspace')).toBeTruthy());
  expect(runtimeFile).toHaveBeenCalledWith(target, '/tmp/runtime/run.sh', expect.objectContaining({ signal: expect.anything() }));
});

test('runtime file browsing can navigate above the session cwd to the filesystem root', async () => {
  const runtimeDirectory = jest.fn().mockImplementation((_target, path: string) => Promise.resolve({
    path,
    snapshotId: 'snapshot_000000001',
    entries: [],
  }));
  const client = { repository: { runtimeDirectory } } as unknown as ControlPlaneClient;
  const screen = await render(<RepositoryResourceView active client={client} page="files" ready runtimeFiles runtimeRoot="/tmp/runtime" target={target} workspaceIdentity="runtime-parent-navigation" />);

  await waitFor(() => expect(runtimeDirectory).toHaveBeenCalledWith(target, '/tmp/runtime', expect.objectContaining({ signal: expect.anything() })));
  await fireEvent.press(screen.getByLabelText(/Back to list|返回列表/));
  await waitFor(() => expect(runtimeDirectory).toHaveBeenCalledWith(target, '/tmp', expect.objectContaining({ signal: expect.anything() })));
  await fireEvent.press(screen.getByLabelText(/Back to list|返回列表/));
  await waitFor(() => expect(runtimeDirectory).toHaveBeenCalledWith(target, '/', expect.objectContaining({ signal: expect.anything() })));
});

test('runtime file requests resolve markdown-relative links from an absolute current directory', async () => {
  const runtimeFile = jest.fn().mockResolvedValue({ path: '/tmp/docs/spec.md', content: 'runtime linked file', byteLength: 19, version: 'version_000000001', mode: { executable: false } });
  const runtimeDirectory = jest.fn().mockResolvedValue({ path: '/tmp/docs', snapshotId: 'snapshot_000000001', entries: [] });
  const client = { repository: { runtimeDirectory, runtimeFile } } as unknown as ControlPlaneClient;
  const screen = await render(<RepositoryResourceView active client={client} fileRequest={{ href: 'spec.md:24', basePath: '/tmp/docs', id: 1 }} page="files" ready runtimeFiles runtimeRoot="/tmp" target={target} workspaceIdentity="runtime-file-request" />);

  await waitFor(() => expect(screen.getByText('runtime linked file')).toBeTruthy());
  expect(runtimeFile).toHaveBeenCalledWith(target, '/tmp/docs/spec.md', expect.objectContaining({ signal: expect.anything() }));
  expect(runtimeDirectory).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByLabelText(/Back to list|返回列表/));
  await waitFor(() => expect(runtimeDirectory).toHaveBeenCalledWith(target, '/tmp/docs', expect.objectContaining({ signal: expect.anything() })));
});

test('runtime file requests normalize Windows POSIX-style drive aliases', async () => {
  const runtimeFile = jest.fn().mockResolvedValue({ path: 'C:/Users/me/backup/note.md', content: 'drive linked file', byteLength: 18, version: 'version_000000001', mode: { executable: false } });
  const runtimeDirectory = jest.fn().mockResolvedValue({ path: 'C:/Users/me/backup', snapshotId: 'snapshot_000000001', entries: [] });
  const client = { repository: { runtimeDirectory, runtimeFile } } as unknown as ControlPlaneClient;
  const screen = await render(<RepositoryResourceView active client={client} fileRequest={{ href: '/C:/Users/me/backup/note.md', id: 1 }} page="files" ready runtimeFiles runtimeRoot="C:/Users/me/project" target={target} workspaceIdentity="runtime-drive-alias" />);

  await waitFor(() => expect(screen.getByText('drive linked file')).toBeTruthy());
  expect(runtimeFile).toHaveBeenCalledWith(target, 'C:/Users/me/backup/note.md', expect.objectContaining({ signal: expect.anything() }));
  await fireEvent.press(screen.getByLabelText(/Back to list|返回列表/));
  await waitFor(() => expect(runtimeDirectory).toHaveBeenCalledWith(target, 'C:/Users/me/backup', expect.objectContaining({ signal: expect.anything() })));
});

test('runtime directory requests open the directory instead of failing as files', async () => {
  const directory = 'C:/Users/CDS-DN-943/AppData/Local/OEM-Cleanup-Backup/20261216-141559';
  const file = `${directory}/restored.txt`;
  const unsupported = Object.assign(new Error('Only regular files can be opened.'), { code: 'RUNTIME_FILES_UNSUPPORTED' });
  const runtimeFile = jest.fn().mockRejectedValue(unsupported);
  const runtimeDirectory = jest.fn().mockImplementation((_target, path: string) => Promise.resolve({
    path,
    snapshotId: 'snapshot_000000001',
    entries: path === directory ? [{ name: 'restored.txt', path: file, kind: 'file', traversable: false, editable: true }] : [],
  }));
  const client = { repository: { runtimeDirectory, runtimeFile } } as unknown as ControlPlaneClient;
  const screen = await render(<RepositoryResourceView active client={client} fileRequest={{ href: `/${directory}`, id: 1 }} page="files" ready runtimeFiles runtimeRoot="C:/Users/CDS-DN-943/th-workspace/chancode-desktop" target={target} workspaceIdentity="runtime-directory-request" />);

  await waitFor(() => expect(screen.getByText('restored.txt')).toBeTruthy());
  expect(runtimeFile).toHaveBeenCalledWith(target, directory, expect.objectContaining({ signal: expect.anything() }));
  expect(runtimeDirectory).toHaveBeenCalledWith(target, directory, expect.objectContaining({ signal: expect.anything() }));
  expect(screen.getByText(directory)).toBeTruthy();
  expect(screen.queryByTestId('repository-error')).toBeNull();
});

test('markdown file requests resolve against the authoritative repository context before reading', async () => {
  const context: RepositoryContext = {
    availability: 'available',
    sessionKind: 'ai-session',
    sessionId: 'session_1',
    observedAt: '2026-11-07T10:00:00.000Z',
    repositoryRoot: '/workspace/project',
    cwdRelativePath: 'packages/ui',
  };
  const repositoryContext = jest.fn().mockResolvedValue(context);
  const directory = jest.fn().mockResolvedValue(listing);
  const file = jest.fn().mockResolvedValue({ path: 'packages/spec.md', content: 'resolved file', byteLength: 13, version: 'version_000000001', mode: { executable: false } });
  const client = { repository: { context: repositoryContext, directory, file } } as unknown as ControlPlaneClient;
  const screen = await render(<RepositoryResourceView active client={client} fileRequest={{ href: '../spec.md:24', id: 1 }} page="files" ready target={target} workspaceIdentity="file-request-test" />);

  await waitFor(() => expect(screen.getByText('resolved file')).toBeTruthy());
  expect(repositoryContext).toHaveBeenCalledWith(target, expect.objectContaining({ signal: expect.anything() }));
  expect(file).toHaveBeenCalledWith(target, 'packages/spec.md', expect.objectContaining({ signal: expect.anything() }));
  expect(directory).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByLabelText(/Back to list|返回列表/));
  await waitFor(() => expect(directory).toHaveBeenCalledWith(target, 'packages', expect.objectContaining({ signal: expect.anything() })));
});


test('file selection survives a resource host remount without caching authoritative content', async () => {
  const directory = jest.fn().mockResolvedValue(listing);
  const file = jest.fn().mockResolvedValue({ path: 'file.ts', content: 'before remount', byteLength: 14, version: 'version_000000001', mode: { executable: false } });
  const client = { repository: { directory, file } } as unknown as ControlPlaneClient;
  const props = { active: true, client, page: 'files' as const, ready: true, target, workspaceIdentity: 'remount-test' };
  const first = await render(<RepositoryResourceView {...props} />);
  await waitFor(() => expect(first.getByText('file.ts')).toBeTruthy());
  await fireEvent.press(first.getByText('file.ts'));
  await waitFor(() => expect(first.getByText('before remount')).toBeTruthy());
  await first.unmount();
  file.mockResolvedValue({ path: 'file.ts', content: 'fresh after remount', byteLength: 19, version: 'version_000000002', mode: { executable: false } });
  const second = await render(<RepositoryResourceView {...props} />);
  await waitFor(() => expect(second.getByText('fresh after remount')).toBeTruthy());
  expect(directory).toHaveBeenCalledTimes(1);
  expect(file).toHaveBeenCalledTimes(2);
});

test('repository failures use localized copy instead of raw server messages and retry in place', async () => {
  const denied = Object.assign(new Error('Cloud access route is not available.'), { code: 'CLOUD_ROUTE_FORBIDDEN', status: 403 });
  const directory = jest.fn().mockRejectedValueOnce(denied).mockResolvedValueOnce(listing);
  const client = { repository: { directory } } as unknown as ControlPlaneClient;
  const screen = await render(<RepositoryResourceView active client={client} page="files" ready target={target} workspaceIdentity="error-test" />);

  await waitFor(() => expect(screen.getByTestId('repository-error')).toBeTruthy());
  expect(screen.getByText('Read-only')).toBeTruthy();
  expect(screen.queryByText(/Cloud access route is not available/)).toBeNull();
  expect(screen.getByText(/doesn’t have access|无权查看/)).toBeTruthy();
  await fireEvent.press(screen.getByText(/Retry|重试/));
  await waitFor(() => expect(screen.getByText('file.ts')).toBeTruthy());
  expect(directory).toHaveBeenCalledTimes(2);
});

test('diff reads prioritize visible files, bound concurrency and discard work after fast scrolling', async () => {
  const viewport = new ReviewViewport();
  viewport.update(320, 480);
  const entries = Array.from({ length: 12 }, (_, index) => ({ path: `${index}.txt`, scope: 'unstaged', status: 'modified', binary: false, version: 'version_000000001' } as const));
  const pending: { path: string; signal: AbortSignal; response: ReturnType<typeof deferred<RepositoryDiff>> }[] = [];
  const client = { repository: { diff: (_target: unknown, { path }: { path: string }, { signal }: { signal: AbortSignal }) => {
    const response = deferred<RepositoryDiff>();
    pending.push({ path, signal, response });
    return response.promise;
  } } } as unknown as ControlPlaneClient;
  const content = (active: boolean) => <>{entries.map((entry, index) => <ReviewCell key={entry.path} cellKey={entry.path} index={index * 3 + 1} item={entry} style={undefined}>
    <RepositoryChangeDiffBody active={active} client={client} entry={entry} expandedGaps={new Map()} onExpandContext={jest.fn()} target={target} viewport={viewport} viewMode="unified" />
  </ReviewCell>)}</>;
  const screen = await render(content(true));
  const cells = entries.map((entry) => screen.getByTestId(`repository-change-cell-unstaged:${entry.path}`));
  await act(async () => {
    cells.forEach((cell, index) => cell.props.onLayout({ nativeEvent: { layout: { y: index * 160, height: 120 } } }));
  });
  expect(pending.map((item) => item.path)).toEqual(['2.txt', '3.txt', '4.txt']);
  await act(async () => { viewport.update(1600, 320); });
  expect(pending.every((item) => item.signal.aborted)).toBe(true);
  const stale: RepositoryDiff = { ...entries[2], complete: true, truncated: false, byteLimit: 131072, content: '', snapshotId: 'snapshot_1', contextGaps: [], lines: [{ kind: 'addition', content: 'old data', newLine: 1 }] };
  await act(async () => { pending.slice(0, 3).forEach((item) => item.response.resolve(stale)); });
  expect(pending.slice(3).map((item) => item.path)).toEqual(['10.txt', '11.txt', '9.txt']);
  expect(screen.queryByText('old data')).toBeNull();
  await screen.rerender(content(false));
  expect(pending.every((item) => item.signal.aborted)).toBe(true);
  await act(async () => { pending.slice(3).forEach((item) => item.response.resolve(stale)); });
  expect(pending).toHaveLength(6);
  await screen.unmount();
});

test('a long file only mounts the visible diff lines and moves the window on scroll', async () => {
  const entry = { path: 'large.txt', scope: 'unstaged', status: 'modified', version: 'version_000000001', binary: false } as const;
  const changes: RepositoryChanges = { entries: [entry], snapshotId: 'snapshot_1', summary: { unstaged: 1, staged: 0, untracked: 0, conflicts: 0 } };
  const diff: RepositoryDiff = {
    ...entry, complete: true, truncated: false, byteLimit: 131072, content: '', snapshotId: changes.snapshotId, contextGaps: [],
    lines: Array.from({ length: 600 }, (_, index) => ({ kind: 'addition', content: `line-${index}`, newLine: index + 1 })),
  };
  const read = jest.fn().mockResolvedValue(diff);
  const client = { repository: { changes: async () => changes, diff: read } } as unknown as ControlPlaneClient;
  const screen = await render(<RepositoryResourceView active client={client} page="changes" ready target={target} workspaceIdentity="large-review" />);
  const cell = await screen.findByTestId('repository-change-cell-unstaged:large.txt');
  expect(read).not.toHaveBeenCalled();
  const list = screen.getByTestId('repository-changes-list');
  const headerHeight = 44;
  await fireEvent(list, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 640 } } });
  await fireEvent(cell, 'layout', { nativeEvent: { layout: { x: 0, y: headerHeight, width: 390, height: 96 } } });
  await screen.findByText('line-0');
  expect(screen.getAllByTestId('repository-diff-addition')).toHaveLength(46);
  expect(screen.queryByText('line-580')).toBeNull();
  await fireEvent(cell, 'layout', { nativeEvent: { layout: { x: 0, y: headerHeight, width: 390, height: 12006 } } });
  await fireEvent.scroll(list, { nativeEvent: { contentOffset: { x: 0, y: 11450 }, layoutMeasurement: { width: 390, height: 600 }, contentSize: { width: 390, height: 12050 } } });
  expect(screen.getByText('line-580')).toBeTruthy();
  expect(screen.queryByText('line-0')).toBeNull();
  expect(read).toHaveBeenCalledTimes(1);
  await fireEvent(screen.getByTestId('repository-changes-review'), 'layout', { nativeEvent: { layout: { height: 600, width: 1100, x: 0, y: 0 } } });
  await fireEvent.press(screen.getByLabelText('Show split diff'));
  expect(screen.getByText('line-580')).toBeTruthy();
  expect(screen.getAllByTestId('repository-diff-new-addition').length).toBeLessThan(100);
  expect(screen.queryByText('line-0')).toBeNull();
  expect(read).toHaveBeenCalledTimes(1);
  await screen.unmount();
});

test('changes review renders web-style summary, scope filters, file cards and unified diff metadata', async () => {
  const context: RepositoryContext = {
    availability: 'available', sessionKind: 'ai-session', sessionId: 'session_1', observedAt: '2026-11-07T10:00:00.000Z',
    repositoryRoot: '/workspace/project', cwdRelativePath: '', displayName: 'project', head: { state: 'branch', branch: 'main' },
  };
  const changes: RepositoryChanges = {
    snapshotId: 'snapshot_1',
    summary: { conflicts: 0, staged: 1, unstaged: 1, untracked: 0 },
    entries: [
      { path: 'src/live.ts', scope: 'unstaged', status: 'modified', version: 'version_000000001', binary: false },
      { path: 'src/staged.ts', scope: 'staged', status: 'added', version: 'version_000000002', binary: false },
    ],
  };
  const diff: RepositoryDiff = {
    path: 'src/live.ts', scope: 'unstaged', binary: false, complete: true, truncated: false, byteLimit: 16_384, content: '', version: 'version_000000001', snapshotId: 'snapshot_1',
    lines: [
      { kind: 'hunk', content: '@@ -1,2 +1,2 @@', oldStart: 1, oldCount: 2, newStart: 1, newCount: 2, hunkId: 'hunk:1' },
      { kind: 'context', content: 'const same = true', oldLine: 1, newLine: 1 },
      { kind: 'deletion', content: 'const value = 1', oldLine: 2 },
      { kind: 'addition', content: 'const value = 2', newLine: 2 },
    ],
    contextGaps: [],
  };
  const repositoryContext = jest.fn().mockResolvedValue(context);
  const repositoryChanges = jest.fn().mockResolvedValue(changes);
  const repositoryDiff = jest.fn().mockResolvedValue(diff);
  const client = { repository: { changes: repositoryChanges, context: repositoryContext, diff: repositoryDiff } } as unknown as ControlPlaneClient;
  const onOpenFile = jest.fn();
  const screen = await render(<RepositoryResourceView active client={client} onOpenFile={onOpenFile} onOpenFiles={jest.fn()} page="changes" ready target={target} workspaceIdentity="changes-review" />);

  await waitFor(() => expect(screen.getByText('src/live.ts')).toBeTruthy());
  expect(screen.getByText('2 changed files')).toBeTruthy();
  expect(screen.getByText('0 conflicts · 1 staged · 1 working')).toBeTruthy();
  expect(screen.getByText('project · main')).toBeTruthy();
  expect(screen.getByText(/Working tree · Modified/)).toBeTruthy();
  await fireEvent(screen.getByTestId('repository-change-cell-unstaged:src/live.ts'), 'layout', { nativeEvent: { layout: { x: 0, y: 44, width: 390, height: 96 } } });
  await waitFor(() => expect(repositoryDiff).toHaveBeenCalledWith(target, expect.objectContaining({ includeContext: true, path: 'src/live.ts', scope: 'unstaged' }), expect.objectContaining({ signal: expect.anything() })));
  expect(screen.getByTestId('repository-change-unstaged:src/live.ts')).toBeTruthy();
  const liveBody = screen.getByTestId('repository-change-body-unstaged:src/live.ts');
  await waitFor(() => expect(within(liveBody).getByTestId('repository-diff-addition')).toBeTruthy());
  expect(within(liveBody).getByText(/const value = 2/)).toBeTruthy();
  expect(screen.queryByTestId('repository-view-layout')).toBeNull();

  await fireEvent(screen.getByTestId('repository-changes-review'), 'layout', { nativeEvent: { layout: { height: 800, width: 1200, x: 0, y: 0 } } });
  expect(screen.getByTestId('repository-view-layout')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Show split diff'));
  await waitFor(() => expect(screen.getByTestId('repository-diff-new-addition')).toBeTruthy());
  expect(screen.queryByTestId('repository-diff-addition')).toBeNull();
  await fireEvent(screen.getByTestId('repository-changes-review'), 'layout', { nativeEvent: { layout: { height: 800, width: 430, x: 0, y: 0 } } });
  expect(screen.queryByTestId('repository-view-layout')).toBeNull();
  await waitFor(() => expect(screen.getByTestId('repository-diff-addition')).toBeTruthy());

  await fireEvent.press(screen.getByTestId('repository-scope-staged'));
  await waitFor(() => expect(screen.queryByText('src/live.ts')).toBeNull());
  expect(screen.getByText('src/staged.ts')).toBeTruthy();

  await fireEvent.press(within(screen.getByTestId('repository-change-staged:src/staged.ts')).getByLabelText('Open files'));
  expect(onOpenFile).toHaveBeenCalledWith('src/staged.ts', '');
});

test('markdown files switch between rendered preview and source and route relative links through the file manager', async () => {
  const context: RepositoryContext = {
    availability: 'available', sessionKind: 'ai-session', sessionId: 'session_1', observedAt: '2026-11-07T10:00:00.000Z',
    repositoryRoot: '/workspace/project', cwdRelativePath: '',
  };
  const repositoryContext = jest.fn().mockResolvedValue(context);
  const file = jest.fn().mockResolvedValue({
    path: 'docs/README.md', content: '# Guide\n\n[Spec](../spec.md)\n', byteLength: 27, version: 'version_000000001', mode: { executable: false },
  });
  const client = { repository: { context: repositoryContext, file } } as unknown as ControlPlaneClient;
  const onOpenFile = jest.fn();
  const screen = await render(<RepositoryResourceView active client={client} fileRequest={{ href: 'docs/README.md', id: 1 }} onOpenFile={onOpenFile} page="files" ready target={target} workspaceIdentity="markdown-preview" />);

  await waitFor(() => expect(screen.getByTestId('repository-markdown-preview')).toBeTruthy());
  expect(screen.getByText('Guide')).toBeTruthy();
  await fireEvent.press(screen.getByText('Spec'));
  expect(onOpenFile).toHaveBeenCalledWith('../spec.md', 'docs');

  await fireEvent.press(screen.getByText('Source'));
  await waitFor(() => expect(screen.getByTestId('repository-source-preview')).toBeTruthy());
  await fireEvent.press(screen.getByText('Preview'));
  await waitFor(() => expect(screen.getByTestId('repository-markdown-preview')).toBeTruthy());
});

test('changed file picker follows scope and exposes the web directory tree interactions', async () => {
  const context: RepositoryContext = {
    availability: 'available', sessionKind: 'ai-session', sessionId: 'session_1', observedAt: '2026-11-07T10:00:00.000Z',
    repositoryRoot: '/workspace/project', cwdRelativePath: '', displayName: 'project', head: { state: 'branch', branch: 'main' },
  };
  const changes: RepositoryChanges = {
    snapshotId: 'snapshot_1',
    summary: { conflicts: 0, staged: 1, unstaged: 2, untracked: 0 },
    entries: [
      { path: 'docs/README.md', scope: 'unstaged', status: 'modified', version: 'version_000000001', binary: false },
      { path: 'src/live.ts', scope: 'unstaged', status: 'modified', version: 'version_000000002', binary: false },
      { path: 'src/nested/staged.ts', scope: 'staged', status: 'added', version: 'version_000000003', binary: false },
    ],
  };
  const diff: RepositoryDiff = {
    path: 'docs/README.md', scope: 'unstaged', binary: false, complete: true, truncated: false, byteLimit: 16_384, content: '', version: 'version_000000001', snapshotId: 'snapshot_1',
    lines: [], contextGaps: [],
  };
  const client = {
    repository: {
      changes: jest.fn().mockResolvedValue(changes),
      context: jest.fn().mockResolvedValue(context),
      diff: jest.fn().mockResolvedValue(diff),
    },
  } as unknown as ControlPlaneClient;
  const screen = await render(<RepositoryResourceView active client={client} page="changes" ready target={target} workspaceIdentity="changes-tree" />);

  await waitFor(() => expect(screen.getByText('docs/README.md')).toBeTruthy());
  await fireEvent.press(screen.getByLabelText('Changed files'));
  expect(screen.getByTestId('repository-change-tree-directory:docs')).toBeTruthy();
  expect(screen.getByTestId('repository-change-tree-directory:src')).toBeTruthy();
  expect(screen.getByTestId('repository-change-tree-file:docs/README.md')).toBeTruthy();
  expect(screen.getByTestId('repository-change-tree-file:src/nested/staged.ts')).toBeTruthy();

  await fireEvent.press(screen.getByTestId('repository-change-tree-directory:src'));
  expect(screen.queryByTestId('repository-change-tree-file:src/live.ts')).toBeNull();
  await fireEvent.press(screen.getByTestId('repository-change-tree-directory:src'));
  expect(screen.getByTestId('repository-change-tree-file:src/live.ts')).toBeTruthy();

  await fireEvent.changeText(screen.getByLabelText('Filter changed files…'), 'live');
  expect(screen.queryByTestId('repository-change-tree-directory:docs')).toBeNull();
  expect(screen.getByTestId('repository-change-tree-file:src/live.ts')).toBeTruthy();

  await fireEvent.changeText(screen.getByLabelText('Filter changed files…'), '');
  await fireEvent.press(screen.getAllByLabelText('Cancel')[0]);
  await fireEvent.press(screen.getByTestId('repository-scope-staged'));
  await fireEvent.press(screen.getByLabelText('Changed files'));
  expect(screen.getByTestId('repository-change-tree-file:src/nested/staged.ts')).toBeTruthy();
  expect(screen.queryByTestId('repository-change-tree-file:src/live.ts')).toBeNull();
});
