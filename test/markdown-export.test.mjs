import test from 'node:test';
import assert from 'node:assert/strict';
import {
  escapeCsvCell,
  formatTableCsv,
  formatTableTsv,
  inferSnippetExtension,
} from '../src/state/markdown-export.js';

test('inferSnippetExtension maps common languages and sanitizes unknown tags', () => {
  assert.equal(inferSnippetExtension('typescript'), 'ts');
  assert.equal(inferSnippetExtension('Python'), 'py');
  assert.equal(inferSnippetExtension('powershell'), 'ps1');
  assert.equal(inferSnippetExtension('yaml'), 'yml');
  assert.equal(inferSnippetExtension('Dockerfile'), 'Dockerfile');
  assert.equal(inferSnippetExtension(''), 'txt');
  assert.equal(inferSnippetExtension('foo/bar!'), 'foobar');
});

test('formatTableTsv and formatTableCsv handle quotes, newlines, BOM, and formula injection', () => {
  const rows = [
    ['名称', '值', '备注'],
    ['=SUM(A1)', 'a, "b"\nc', '-100'],
  ];
  assert.equal(
    formatTableTsv(rows),
    '名称\t值\t备注\n=SUM(A1)\ta, "b" c\t-100',
  );
  assert.equal(escapeCsvCell('=1+1'), "'=1+1");
  assert.equal(escapeCsvCell('hello, "world"'), '"hello, ""world"""');
  assert.equal(
    formatTableCsv(rows),
    '\uFEFF名称,值,备注\r\n\'=SUM(A1),"a, ""b"" c",\'-100',
  );
  assert.equal(formatTableCsv([]), '');
  assert.equal(formatTableTsv([]), '');
});
