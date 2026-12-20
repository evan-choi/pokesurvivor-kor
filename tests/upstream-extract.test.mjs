import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { captureLocale, extractSnapshot } from '../scripts/upstream-extract.mjs';

const baseline = fileURLToPath(new URL('../upstream/current/source/', import.meta.url));

test('the locale hook collects small English patches without merging other languages or move overrides', () => {
  const source = `function R(a,b='en',c=''){}
    R({Foro:'Forum'}); R({Foro:'포럼'},'ko'); R({Foro:'other'},'en','move');`;
  const context = {};
  vm.runInNewContext(captureLocale(source, 'captured'), context);
  assert.deepEqual({ ...context.captured }, { Foro: 'Forum' });
});

test('the saved game extracts deterministically without starting a run', async () => {
  const first = await extractSnapshot(baseline);
  const second = await extractSnapshot(baseline);
  assert.deepEqual(first, second);
  for (const section of ['locale', 'news', 'catalogs', 'modules', 'strings']) {
    const saved = JSON.parse(await readFile(path.join(baseline, '../extracted', `${section}.json`), 'utf8'));
    assert.deepEqual(first[section], saved, section);
  }
});

test('an unsupported game decoder fails instead of returning an empty snapshot', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'pokesurvivor-extractor-test-'));
  try {
    await writeFile(path.join(directory, 'app.min.js'), 'console.log("changed format");');
    await assert.rejects(extractSnapshot(directory), /Game decoder structure changed/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('a string table factory call is not mistaken for the decoder alias', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'pokesurvivor-extractor-test-'));
  try {
    await cp(baseline, directory, { recursive: true });
    const source = await readFile(path.join(directory, 'app.min.js'), 'utf8');
    await writeFile(path.join(directory, 'app.min.js'),
      `function a0_0xabcdef(){return [];}const _0xabcdef=a0_0xabcdef();${source}`);
    const extracted = await extractSnapshot(directory);
    const news = JSON.parse(await readFile(path.join(baseline, '../extracted/news.json'), 'utf8'));
    assert.deepEqual(extracted.news, news);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
