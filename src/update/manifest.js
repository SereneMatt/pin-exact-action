import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** Nearest package.json in start or any parent directory. */
export function findPackageJson(start) {
  let current = resolve(start);
  for (;;) {
    const candidate = join(current, 'package.json');
    if (existsSync(candidate)) return candidate;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

export function readManifest(file) {
  const raw = readFileSync(file, 'utf8');
  let json;
  try {
    json = JSON.parse(raw);
  } catch (e) {
    throw new Error(`${file} is not valid JSON: ${e.message}`);
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    throw new Error(`${file} must contain a JSON object`);
  }
  const indent = /^([ \t]+)"/m.exec(raw)?.[1] ?? '  ';
  return {
    file,
    dir: dirname(file),
    json,
    indent,
    eol: raw.includes('\r\n') ? '\r\n' : '\n',
    finalNewline: raw.endsWith('\n'),
  };
}

export function writeManifest(m) {
  let text = JSON.stringify(m.json, null, m.indent);
  if (m.eol === '\r\n') text = text.replace(/\n/g, '\r\n');
  writeFileSync(m.file, text + (m.finalNewline ? m.eol : ''));
}

export function depsOf(m, group) {
  const value = m.json[group];
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const out = {};
  for (const [name, spec] of Object.entries(value)) if (typeof spec === 'string') out[name] = spec;
  return out;
}
