import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fetchLatest, loadRegistryConfig, mapLimit, parseNpmrc, registryFor } from '../src/update/registry.js';

const config = {
  defaultRegistry: 'https://registry.npmjs.org/',
  scopes: { '@corp': 'https://npm.corp.example/repo/' },
  tokens: { '//npm.corp.example/repo/': 'sekret' },
};

const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

test('parseNpmrc reads keys, skips comments, expands env vars', () => {
  const rc = parseNpmrc(
    '# c\n; c\nregistry=https://r.example/\n@corp:registry = "https://c.example/"\n//c.example/:_authToken=$' + '{TOK}\n',
    { TOK: 'abc' },
  );
  assert.equal(rc.registry, 'https://r.example/');
  assert.equal(rc['@corp:registry'], 'https://c.example/');
  assert.equal(rc['//c.example/:_authToken'], 'abc');
});

test('loadRegistryConfig layers user rc, project rc, then env', () => {
  const files = {
    '/home/u/.npmrc': 'registry=https://user.example/\n',
    '/proj/.npmrc': 'registry=https://proj.example/\n@corp:registry=https://corp.example/\n',
  };
  const fs = { exists: (f) => f in files, read: (f) => files[f] };
  const proj = loadRegistryConfig('/proj/app', {}, '/home/u', fs);
  assert.equal(proj.defaultRegistry, 'https://proj.example/');
  assert.equal(proj.scopes['@corp'], 'https://corp.example/');
  const envd = loadRegistryConfig('/proj/app', { npm_config_registry: 'https://env.example/' }, '/home/u', fs);
  assert.equal(envd.defaultRegistry, 'https://env.example/');
  assert.equal(loadRegistryConfig('/elsewhere', {}, '/home/u', fs).defaultRegistry, 'https://user.example/');
  assert.equal(loadRegistryConfig('/elsewhere', {}, '/nohome', fs).defaultRegistry, 'https://registry.npmjs.org/');
});

test('registryFor picks scoped registries', () => {
  assert.equal(registryFor('left-pad', config), 'https://registry.npmjs.org');
  assert.equal(registryFor('@corp/ui', config), 'https://npm.corp.example/repo');
  assert.equal(registryFor('@other/ui', config), 'https://registry.npmjs.org');
});

test('fetchLatest requests /latest, encodes scoped names, sends the token', async () => {
  const seen = [];
  const fetchFn = async (url, init) => {
    seen.push({ url, auth: init?.headers?.authorization });
    return json({ version: '2.3.4' });
  };
  assert.equal(await fetchLatest('left-pad', config, fetchFn), '2.3.4');
  assert.equal(await fetchLatest('@corp/ui', config, fetchFn), '2.3.4');
  assert.deepEqual(seen, [
    { url: 'https://registry.npmjs.org/left-pad/latest', auth: undefined },
    { url: 'https://npm.corp.example/repo/@corp%2Fui/latest', auth: 'Bearer sekret' },
  ]);
});

test('fetchLatest falls back to dist-tags when /latest is 404', async () => {
  const urls = [];
  const fetchFn = async (url) => {
    urls.push(url);
    return url.endsWith('/latest') ? json({}, 404) : json({ 'dist-tags': { latest: '9.9.9' } });
  };
  assert.equal(await fetchLatest('pkg', config, fetchFn), '9.9.9');
  assert.equal(urls.length, 2);
});

test('fetchLatest reports missing packages and HTTP errors', async () => {
  await assert.rejects(fetchLatest('nope', config, async () => json({}, 404)), /not found/);
  await assert.rejects(fetchLatest('boom', config, async () => json({}, 503)), /HTTP 503/);
  await assert.rejects(fetchLatest('odd', config, async () => json({ nope: 1 })), /no latest version/);
});

test('mapLimit never exceeds the limit and keeps order', async () => {
  let active = 0;
  let peak = 0;
  const out = await mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    return n * 2;
  });
  assert.deepEqual(out, [2, 4, 6, 8, 10, 12, 14]);
  assert.ok(peak <= 3 && peak > 1, 'peak ' + peak);
});
