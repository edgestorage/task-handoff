import assert from 'node:assert/strict';
import test from 'node:test';
import { hasRepositorySourceView, isRepositoryMediaPath, repositoryFormattedJson, repositoryHtmlDocument, repositoryPreviewKind, repositoryTable } from '../src/repository-preview.ts';

test('both clients distinguish text previews from raw media and ordinary source', () => {
  for (const path of ['Logo.SVG', 'report.HTML', 'data.CSV', 'data.tsv', 'map.geojson', 'app.webmanifest', 'events.jsonl', 'readme.mdx']) {
    assert.equal(hasRepositorySourceView(path), true);
    assert.equal(isRepositoryMediaPath(path), false);
  }
  for (const path of ['paper.PDF', 'clip.mp4', 'music.m4a', 'icon.heic', 'art.avif']) {
    assert.equal(hasRepositorySourceView(path), false);
    assert.equal(isRepositoryMediaPath(path), true);
  }
  assert.equal(repositoryPreviewKind('data.csv/app.ts'), 'source');
  assert.equal(repositoryPreviewKind('data.csv/file'), 'source');
});

test('delimited previews preserve quotes, BOM, empty fields and embedded line breaks, and bound the grid', () => {
  assert.deepEqual(repositoryTable('data.csv', '\uFEFFa,b,c\r\n"a,b","x""y","multi\nline"\r\n1,2,'), {
    rows: [['a', 'b', 'c'], ['a,b', 'x"y', 'multi\nline'], ['1', '2', '']], truncated: false,
  });
  assert.deepEqual(repositoryTable('data.tsv', 'a\t"b\tc"\n'), { rows: [['a', 'b\tc']], truncated: false });
  assert.equal(repositoryTable('bad.csv', '"no end'), undefined);
  const table = repositoryTable('many.csv', (','.repeat(60) + '\n').repeat(300));
  assert.equal(table?.truncated, true);
  assert.equal(table?.rows.length, 250);
  assert.equal(table?.rows[0]?.length, 40);
});

test('JSON and NDJSON previews preserve exact numbers, keys and string contents', () => {
  assert.equal(repositoryFormattedJson('events.ndjson', '{"id":9007199254740993,"id":1e-3}\n\n["{,}",{}]\n'), '{\n  "id": 9007199254740993,\n  "id": 1e-3\n}\n[\n  "{,}",\n  {}\n]');
  assert.equal(repositoryFormattedJson('bad.json', '{'), undefined);
  assert.equal(repositoryFormattedJson('bad.jsonl', '{}\nbad'), undefined);
});

test('HTML policy precedes all content and disallows remote assets and forms', () => {
  const content = '<html><head><script src="https://example.org"></script></head></html>';
  const document = repositoryHtmlDocument(content);
  assert.ok(document.indexOf('Content-Security-Policy') < document.indexOf(content));
  assert.match(document, /default-src 'none'/);
  assert.match(document, /form-action 'none'/);
});
