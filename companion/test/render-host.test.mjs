// High-fidelity preview host (docs/ui-preview.md §6): the one response that differs between the supported tavern
// versions, and writes that must stay inside the session folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RenderHost } from '../src/render-host/host.js';

async function fakeTavern(version) {
  const root = await mkdtemp(join(tmpdir(), 'cellar-rh-'));
  const installDir = join(root, 'st'), dataRoot = join(installDir, 'data'), userDir = join(dataRoot, 'default-user');
  await mkdir(join(installDir, 'public'), { recursive: true });
  await writeFile(join(installDir, 'package.json'), JSON.stringify({ version }));
  await writeFile(join(installDir, 'public', 'index.html'), '<!doctype html>');
  await mkdir(join(dataRoot, '_webpack', 'x', 'output'), { recursive: true });
  await writeFile(join(dataRoot, '_webpack', 'x', 'output', 'lib.js'), '');
  await mkdir(join(userDir, 'backgrounds'), { recursive: true });
  const settings = JSON.stringify({ power_user: {} });
  await writeFile(join(userDir, 'settings.json'), settings);
  await writeFile(join(userDir, 'backgrounds', 'a.png'), '');
  await writeFile(join(userDir, 'backgrounds', 'b.gif'), '');
  return { root, settings, loc: { host: 'st', installDir, dataRoot, userDir } };
}

async function openSession(t) {
  const host = new RenderHost();
  const s = await host.open({ loc: t.loc, card: { name: 'C', data: { name: 'C', first_mes: 'hi' } }, avatar: null, greeting: 0, renderer: 'none', allowExternalMedia: false, disabled: [], studioOrigin: 'http://127.0.0.1:1', dir: join(t.root, 'sessions') });
  const first = await fetch(s.url, { redirect: 'manual' });
  // The frontend has to run at the bare URL (see RenderHost.handle).
  assert.equal(first.headers.get('location'), '/');
  const cookie = String(first.headers.get('set-cookie')).split(';')[0];
  const post = (path, body) => fetch(new URL(path, s.url), { method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  return { host, s, post };
}

for (const [version, expected] of [
  ['1.15.0', ['a.png', 'b.gif']],
  ['1.19.0', [{ filename: 'a.png', isAnimated: false }, { filename: 'b.gif', isAnimated: true }]],
]) {
  test(`backgrounds/all uses the ${version} shape`, async () => {
    const t = await fakeTavern(version);
    const { host, post } = await openSession(t);
    try {
      assert.deepEqual((await (await post('/api/backgrounds/all')).json()).images, expected);
    } finally {
      await host.close();
      await rm(t.root, { recursive: true, force: true });
    }
  });
}

test('saves land in the session folder, are logged, and go away with the session', async () => {
  const t = await fakeTavern('1.15.0');
  const { host, s, post } = await openSession(t);
  const dir = join(t.root, 'sessions', s.id);
  try {
    assert.equal((await post('/api/settings/save', { changed: true })).status, 200);
    assert.deepEqual(JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8')), { changed: true });
    assert.equal(await readFile(join(t.loc.userDir, 'settings.json'), 'utf8'), t.settings);
    assert.equal((await post('/api/no/such')).status, 501);
    assert.deepEqual(host.readLog(s.id).entries.map((e) => `${e.kind} ${e.path}`), ['write /api/settings/save', 'unimplemented /api/no/such']);
    await host.closeSession(s.id);
    await assert.rejects(stat(dir));
    assert.equal(host.readLog(s.id).open, false);
  } finally {
    await host.close();
    await rm(t.root, { recursive: true, force: true });
  }
});
