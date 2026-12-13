import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../bin/pin-exact.js', import.meta.url));
const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'));
const roots = [];
after(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

function run(args, cwd) {
  return spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8' });
}

test('bin --help and --version', () => {
  const help = run(['--help']);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /Usage: pin-exact/);
  assert.doesNotMatch(help.stdout, /pin-latest/);

  const version = run(['--version']);
  assert.equal(version.status, 0, version.stderr);
  assert.equal(version.stdout.trim(), pkg.version);
});

test('bin --dry-run against a fixture project', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pin-exact-bin-'));
  roots.push(dir);
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'fixture', dependencies: { local: 'workspace:*', linked: 'link:../x' } }, null, 2) + '\n',
  );
  writeFileSync(join(dir, 'package-lock.json'), '');
  const result = run(['--dry-run', '--cwd', dir]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Manager:\s+npm \(package-lock.json\)/);
  assert.match(result.stdout, /workspace: protocol/);
  assert.match(result.stdout, /link: protocol/);
  assert.match(result.stdout, /Nothing to update/);
  assert.equal(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).dependencies.local, 'workspace:*');
});

test('bin rejects an unknown package manager', () => {
  const result = run(['--pm', 'pip']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /unknown --pm "pip"/);
});
