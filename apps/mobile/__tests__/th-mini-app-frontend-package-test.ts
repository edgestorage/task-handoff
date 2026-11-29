import { createHash } from 'node:crypto';

import {
  assertThMiniAppDeliveryMatchesRef,
  createThMiniAppHostDocument,
  materializeThMiniAppFrontend,
  thMiniAppFileMatches,
  thMiniAppNavigationAllowed,
} from '../src/th-mini-apps/frontend-package';
import type {
  ThMiniAppArtifactFile,
  ThMiniAppFrontendArtifactRef,
  ThMiniAppFrontendDelivery,
} from '@task-handoff/protocol/th-mini-apps';

const mockFileSystemDirectories = new Map<string, Map<string, Uint8Array>>();
const mockFileSystemFiles = new Map<string, Uint8Array>();

jest.mock('expo-file-system', () => {
  class MockDirectory {
    private readonly parent: any;
    private readonly name: string;

    constructor(parent: any, name: string) {
      this.parent = parent;
      this.name = name;
    }

    get uri(): string {
      const parent: string = typeof this.parent === 'string' ? this.parent : this.parent.uri;
      return `${parent.replace(/\/$/, '')}/${this.name}`;
    }

    get exists() {
      return mockFileSystemDirectories.has(this.uri);
    }

    set exists(value: boolean) {
      if (value) mockFileSystemDirectories.set(this.uri, mockFileSystemDirectories.get(this.uri) ?? new Map());
      else mockFileSystemDirectories.delete(this.uri);
    }

    create() {
      this.exists = true;
      return this;
    }

    delete() {
      this.exists = false;
      return this;
    }

    move(target: any) {
      mockFileSystemDirectories.set(target.uri, mockFileSystemDirectories.get(this.uri) ?? new Map());
      mockFileSystemDirectories.delete(this.uri);
      for (const [uri, bytes] of [...mockFileSystemFiles]) {
        if (!uri.startsWith(`${this.uri}/`)) continue;
        mockFileSystemFiles.delete(uri);
        mockFileSystemFiles.set(`${target.uri}/${uri.slice(this.uri.length + 1)}`, bytes);
      }
    }
  }

  class MockFile {
    private readonly directory: any;
    private readonly path: string;

    constructor(directory: any, path: string) {
      this.directory = directory;
      this.path = path;
    }

    get uri() {
      return `${this.directory.uri}/${this.path}`;
    }

    get exists() {
      return mockFileSystemFiles.has(this.uri);
    }

    create() {
      if (!mockFileSystemFiles.has(this.uri)) mockFileSystemFiles.set(this.uri, new Uint8Array());
      return this;
    }

    write(value: string | Uint8Array) {
      mockFileSystemFiles.set(this.uri, typeof value === 'string' ? new TextEncoder().encode(value) : value);
    }

    textSync() {
      return new TextDecoder().decode(mockFileSystemFiles.get(this.uri) ?? new Uint8Array());
    }

    async text() {
      return this.textSync();
    }
  }

  return {
    Directory: MockDirectory,
    File: MockFile,
    Paths: { cache: 'file:///cache' },
  };
});

jest.mock('expo-crypto', () => {
  const { createHash } = require('node:crypto') as typeof import('node:crypto');
  return {
    CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
    CryptoEncoding: { HEX: 'hex' },
    randomUUID: () => 'mock-uuid',
    digestStringAsync: async (_algorithm: string, value: string) => createHash('sha256').update(value).digest('hex'),
    digest: async (_algorithm: string, value: ArrayBuffer | ArrayBufferView) => {
      const bytes = value instanceof ArrayBuffer
        ? new Uint8Array(value)
        : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      const digest = createHash('sha256').update(bytes).digest();
      return digest.buffer.slice(digest.byteOffset, digest.byteOffset + digest.byteLength);
    },
  };
});

const encoder = new TextEncoder();
const htmlBytes = encoder.encode('<!doctype html><html><body><div id="root"></div></body></html>');
const scriptBytes = encoder.encode('document.getElementById("root").textContent = "ready";');

function digest(bytes: Uint8Array) {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

function artifact(path: string, bytes: Uint8Array): ThMiniAppArtifactFile {
  return { path, sizeBytes: bytes.byteLength, digest: digest(bytes) };
}

const files = [artifact('index.html', htmlBytes), artifact('assets/app.js', scriptBytes)];
const ref: ThMiniAppFrontendArtifactRef = {
  kind: 'frontend',
  digest: `sha256:${'a'.repeat(64)}`,
  sizeBytes: files.reduce((total, file) => total + file.sizeBytes, 0),
  fileCount: files.length,
};
const delivery: ThMiniAppFrontendDelivery = { ref, entry: 'index.html', files };

beforeEach(() => {
  mockFileSystemDirectories.clear();
  mockFileSystemFiles.clear();
  jest.clearAllMocks();
});

test('validates the delivery index against the active App revision', () => {
  expect(() => assertThMiniAppDeliveryMatchesRef(delivery, ref)).not.toThrow();
  expect(() => assertThMiniAppDeliveryMatchesRef({ ...delivery, entry: 'missing.html' }, ref)).toThrow('entry file is missing');
  expect(() => assertThMiniAppDeliveryMatchesRef({
    ...delivery,
    ref: { ...delivery.ref, digest: `sha256:${'c'.repeat(64)}` },
  }, ref)).toThrow('does not match');
  const duplicateRef = { ...ref, sizeBytes: htmlBytes.byteLength * 2 };
  expect(() => assertThMiniAppDeliveryMatchesRef({
    ...delivery,
    ref: duplicateRef,
    files: [artifact('index.html', htmlBytes), artifact('index.html', htmlBytes)],
  }, duplicateRef)).toThrow('duplicate file path');
  const incompleteRef = { ...ref, fileCount: 3 };
  expect(() => assertThMiniAppDeliveryMatchesRef({ ...delivery, ref: incompleteRef }, incompleteRef)).toThrow('incomplete');
});

test('verifies every downloaded frontend file before writing it', async () => {
  await expect(thMiniAppFileMatches(files[0], htmlBytes)).resolves.toBe(true);
  await expect(thMiniAppFileMatches(files[0], scriptBytes)).resolves.toBe(false);
});

test('materializes and reuses only the verified frontend package', async () => {
  const frontend = jest.fn().mockResolvedValue(delivery);
  const frontendFile = jest.fn((_instanceId: string, _appId: string, path: string) => Promise.resolve({
    body: path === 'index.html' ? htmlBytes : scriptBytes,
  }));
  const api = { frontend, frontendFile };
  const input = {
    api,
    appId: 'th_mini_app_1',
    expectedRef: ref,
    instanceId: 'ins_1',
    revision: 1,
  };

  const first = await materializeThMiniAppFrontend(input);
  expect(first.entryPath).toBe('index.html');
  expect(first.baseUrl.startsWith('file:///cache/task-handoff-th-mini-apps/')).toBe(true);
  expect(frontendFile.mock.calls.map((call) => call[2])).toEqual(['index.html', 'assets/app.js']);
  expect(Object.keys(api)).toEqual(['frontend', 'frontendFile']);

  await materializeThMiniAppFrontend(input);
  expect(frontend).toHaveBeenCalledTimes(2);
  expect(frontendFile).toHaveBeenCalledTimes(2);
});

test('injects the host CSP and bridge while removing package-level navigation escapes', () => {
  const source = '<!doctype html><html><head><base href="https://example.com/"><meta http-equiv="refresh" content="0;url=https://example.com"><meta name="viewport" content="width=device-width"></head><body><script src="assets/app.js"></script></body></html>';
  const document = createThMiniAppHostDocument(source, 'window.bridge = "</script>";');

  expect(document).not.toContain('<base');
  expect(document).not.toContain('http-equiv="refresh"');
  expect(document.match(/name="viewport"/g)).toHaveLength(1);
  expect(document).toContain('content="width=device-width, viewport-fit=cover"');
  expect(document).toContain('Content-Security-Policy');
  expect(document).toContain('data-task-handoff-th-mini-app-bridge');
  expect(document).toContain('<\\/script>');
});

test('normalizes an existing viewport so WebView safe-area environment variables are available', () => {
  const source = '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=contain"></head><body>App</body></html>';
  const document = createThMiniAppHostDocument(source);

  expect(document).toContain('content="width=device-width, initial-scale=1, viewport-fit=cover"');
  expect(document).not.toContain('viewport-fit=contain');
  expect(document.match(/name="viewport"/g)).toHaveLength(1);
});

test('keeps navigation inside the materialized frontend directory', () => {
  const root = 'file:///cache/task-handoff-th-mini-apps/package/';
  expect(thMiniAppNavigationAllowed(`${root}index.html`, root)).toBe(true);
  expect(thMiniAppNavigationAllowed(`${root}assets/app.js?revision=1#main`, root)).toBe(true);
  expect(thMiniAppNavigationAllowed('about:blank', root)).toBe(true);
  expect(thMiniAppNavigationAllowed('data:text/html,<p>local</p>', root)).toBe(false);
  expect(thMiniAppNavigationAllowed('file:///cache/other/index.html', root)).toBe(false);
  expect(thMiniAppNavigationAllowed(`${root}../other/index.html`, root)).toBe(false);
  expect(thMiniAppNavigationAllowed(`${root}%2e%2e/other/index.html`, root)).toBe(false);
  expect(thMiniAppNavigationAllowed('file:///cache/task-handoff-th-mini-apps/package-evil/index.html', root)).toBe(false);
  expect(thMiniAppNavigationAllowed('https://example.com', root)).toBe(false);
  expect(thMiniAppNavigationAllowed('javascript:alert(1)', root)).toBe(false);
});
