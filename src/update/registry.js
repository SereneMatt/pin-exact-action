import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const DEFAULT_REGISTRY = 'https://registry.npmjs.org/';

export function parseNpmrc(text, env) {
  const out = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#') || line.startsWith(';')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (/^(".*"|'.*')$/.test(value)) value = value.slice(1, -1);
    value = value.replace(/\$\{([^}]+)\}/g, (_m, name) => env[name] ?? '');
    out[key] = value;
  }
  return out;
}

const realFs = {
  exists: (f) => existsSync(f),
  read: (f) => readFileSync(f, 'utf8'),
};

/** Precedence, lowest to highest: ~/.npmrc, .npmrc files from the filesystem root down to dir, npm_config_registry. */
export function loadRegistryConfig(dir, env, homedir, fs = realFs) {
  const files = [join(homedir, '.npmrc')];
  const chain = [];
  let current = resolve(dir);
  for (;;) {
    chain.unshift(join(current, '.npmrc'));
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  files.push(...chain);

  const merged = {};
  for (const file of files) {
    if (!fs.exists(file)) continue;
    try {
      Object.assign(merged, parseNpmrc(fs.read(file), env));
    } catch {
      // unreadable .npmrc: ignore
    }
  }

  const config = {
    defaultRegistry: merged.registry ?? DEFAULT_REGISTRY,
    scopes: {},
    tokens: {},
  };
  for (const [key, value] of Object.entries(merged)) {
    const scope = /^(@[^:]+):registry$/.exec(key);
    if (scope) config.scopes[scope[1]] = value;
    const token = /^(\/\/.+\/):_authToken$/.exec(key);
    if (token && value) config.tokens[token[1]] = value;
  }
  const envRegistry = env.npm_config_registry ?? env.NPM_CONFIG_REGISTRY;
  if (envRegistry) config.defaultRegistry = envRegistry;
  return config;
}

export function registryFor(name, config) {
  const scope = name.startsWith('@') ? name.slice(0, name.indexOf('/')) : '';
  const url = (scope && config.scopes[scope]) || config.defaultRegistry;
  return url.replace(/\/+$/, '');
}

function tokenFor(registryUrl, config) {
  const key = `//${registryUrl.replace(/^[a-z]+:\/\//i, '').replace(/\/+$/, '')}/`;
  let best;
  for (const prefix of Object.keys(config.tokens)) {
    if (key.startsWith(prefix) && (best === undefined || prefix.length > best.length)) best = prefix;
  }
  return best === undefined ? undefined : config.tokens[best];
}

function field(obj, key) {
  return typeof obj === 'object' && obj !== null ? obj[key] : undefined;
}

/** GET <registry>/<name>/latest, falling back to the abbreviated packument's dist-tags.latest. */
export async function fetchLatest(name, config, fetchFn) {
  const base = registryFor(name, config);
  const encoded = name.replace('/', '%2F');
  const token = tokenFor(base, config);
  const headers = { accept: 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const get = (url, accept) =>
    fetchFn(url, {
      headers: accept ? { ...headers, accept } : headers,
      signal: AbortSignal.timeout(30_000),
    });

  let res = await get(`${base}/${encoded}/latest`);
  let version;
  if (res.ok) {
    version = field(await res.json(), 'version');
  } else if (res.status === 404) {
    res = await get(`${base}/${encoded}`, 'application/vnd.npm.install-v1+json');
    if (res.status === 404) throw new Error('not found in registry');
    if (!res.ok) throw new Error(`registry returned HTTP ${res.status}`);
    version = field(field(await res.json(), 'dist-tags'), 'latest');
  } else {
    throw new Error(`registry returned HTTP ${res.status}`);
  }
  if (typeof version !== 'string') throw new Error('registry response has no latest version');
  return version;
}

/** Run fn over items with at most limit in flight; results keep input order. */
export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
