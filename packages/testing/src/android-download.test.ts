import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fixture } from './helpers.ts';
test('Android download is authenticated and only exposes the published package', async () => {
  const f = await fixture({ startRuntime: false });
  try {
    const { app } = f.gateway;
    assert.equal((await app.inject('/api/android/apk')).statusCode, 401);
    assert.equal(
      (await app.inject({ url: '/api/android/apk', headers: f.headers })).statusCode,
      404,
    );
    const directory = path.join(f.dir, 'android');
    mkdirSync(directory);
    const bytes = Buffer.from('apk-fixture');
    writeFileSync(path.join(directory, 'relay.apk'), bytes);
    writeFileSync(
      path.join(directory, 'release.json'),
      JSON.stringify({
        version: '0.1.0',
        sha256: createHash('sha256').update(bytes).digest('hex'),
      }),
    );
    const metadata = await app.inject({ url: '/api/android', headers: f.headers });
    assert.equal(metadata.json().available, true);
    const download = await app.inject({ url: '/api/android/apk', headers: f.headers });
    assert.equal(download.statusCode, 200);
    assert.equal(download.headers['content-type'], 'application/vnd.android.package-archive');
    assert.equal(download.body, 'apk-fixture');
  } finally {
    await f.close();
  }
});

test('browser download links redirect to private authentication without exposing data or tokens', async () => {
  const f = await fixture({
    startRuntime: false,
    tailnetLookup: async () => {
      throw new Error('Unknown peer');
    },
  });
  try {
    const app = f.gateway.app;
    const headers = { host: new URL(f.config.origin).host };
    for (const url of [
      '/api/android/apk',
      `/api/sessions/${f.session.id}/attachments/example.png`,
      `/api/sessions/${f.session.id}/media/abc/0`,
    ]) {
      const response = await app.inject({ url: url + '?token=never-forward', headers });
      assert.equal(response.statusCode, 302);
      assert.equal(response.headers.location, 'https://private.example.test' + url);
      assert.equal(response.headers['cache-control'], 'no-store');
      assert.equal(
        (await app.inject({ url, headers: { host: 'private.example.test' } })).statusCode,
        401,
      );
    }
    assert.equal((await app.inject({ url: '/api/sessions', headers })).statusCode, 401);
    assert.equal(
      (await app.inject({ url: '/api/android/apk', headers: { host: 'attacker.test' } }))
        .statusCode,
      401,
    );
    assert.equal(
      (await app.inject({ url: '/api/android/apk', headers: { ...headers, ...f.headers } }))
        .statusCode,
      404,
    );
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/api/android/apk',
          headers: { ...headers, 'x-rc-request': '1' },
        })
      ).statusCode,
      401,
    );
  } finally {
    await f.close();
  }
});

test('Android updater manifest requires auth and a versionCode, and reads a configured directory', async () => {
  const androidDir = mkdtempSync(path.join(os.tmpdir(), 'relay-android-'));
  const f = await fixture({ startRuntime: false, androidDir });
  try {
    const { app } = f.gateway;
    assert.equal((await app.inject('/api/android/latest')).statusCode, 401);
    assert.equal(
      (await app.inject({ url: '/api/android/latest', headers: f.headers })).statusCode,
      404,
    );
    const bytes = Buffer.from('apk-update-fixture');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    writeFileSync(path.join(androidDir, 'relay.apk'), bytes);
    // A legacy manifest without versionCode is downloadable but never offered as an update.
    writeFileSync(path.join(androidDir, 'release.json'), JSON.stringify({ version: '0.1.0', sha256 }));
    assert.equal(
      (await app.inject({ url: '/api/android/latest', headers: f.headers })).statusCode,
      404,
    );
    assert.equal((await app.inject({ url: '/api/android', headers: f.headers })).json().available, true);
    writeFileSync(
      path.join(androidDir, 'release.json'),
      JSON.stringify({ version: '0.2.0', versionCode: 44, sha256 }),
    );
    const latest = await app.inject({ url: '/api/android/latest', headers: f.headers });
    assert.equal(latest.statusCode, 200);
    assert.deepEqual(latest.json(), {
      versionCode: 44,
      versionName: '0.2.0',
      sha256,
      size: bytes.length,
      url: 'http://localhost:4080/api/android/apk',
    });
    const download = await app.inject({ url: '/api/android/apk', headers: f.headers });
    assert.equal(download.statusCode, 200);
    assert.equal(download.body, 'apk-update-fixture');
    assert.equal(download.headers['cache-control'], 'no-store');
    // The default <dataDir>/android is not consulted once androidDir is configured.
    mkdirSync(path.join(f.dir, 'android'));
    writeFileSync(path.join(f.dir, 'android', 'relay.apk'), 'other');
    assert.equal(
      (await app.inject({ url: '/api/android/apk', headers: f.headers })).body,
      'apk-update-fixture',
    );
    // Malformed manifests fail without leaking anything.
    writeFileSync(
      path.join(androidDir, 'release.json'),
      JSON.stringify({ version: '0.2.0', versionCode: -1, sha256 }),
    );
    assert.notEqual(
      (await app.inject({ url: '/api/android/latest', headers: f.headers })).statusCode,
      200,
    );
  } finally {
    await f.close();
  }
});
