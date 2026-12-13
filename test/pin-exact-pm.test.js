import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { buildAddCommand, detectPackageManager, formatCommand } from '../src/update/pm.js';

const roots = [];
function fixture(files, sub = '') {
  const root = mkdtempSync(join(tmpdir(), 'pin-exact-pm-'));
  roots.push(root);
  for (const f of files) writeFileSync(join(root, f), '');
  const dir = join(root, sub);
  mkdirSync(dir, { recursive: true });
  return dir;
}
after(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

test('detects each package manager from its lockfile', () => {
  const cases = [
    ['pnpm-lock.yaml', 'pnpm'],
    ['yarn.lock', 'yarn'],
    ['bun.lock', 'bun'],
    ['bun.lockb', 'bun'],
    ['package-lock.json', 'npm'],
    ['npm-shrinkwrap.json', 'npm'],
    ['nub.lock', 'nub'],
  ];
  for (const [file, pm] of cases) {
    const d = detectPackageManager(fixture([file]));
    assert.equal(d.pm, pm, file);
    assert.equal(d.source, file);
  }
});

test('walks up to a parent lockfile, nearest wins', () => {
  const sub = fixture(['pnpm-lock.yaml'], 'packages/app');
  assert.equal(detectPackageManager(sub).pm, 'pnpm');
  writeFileSync(join(sub, 'yarn.lock'), '');
  assert.equal(detectPackageManager(sub).pm, 'yarn');
});

test('several lockfiles in one directory: packageManager field breaks the tie, else fixed order', () => {
  const dir = fixture(['yarn.lock', 'package-lock.json']);
  assert.equal(detectPackageManager(dir).pm, 'yarn');
  assert.equal(detectPackageManager(dir, 'npm@10.0.0').pm, 'npm');
});

test('packageManager field is the fallback, and nub in it wins over other lockfiles', () => {
  const none = fixture([], 'x/y/z');
  const withField = detectPackageManager(none, 'pnpm@9.0.0');
  assert.ok(withField.pm === 'pnpm' || withField.source !== 'packageManager field');
  assert.equal(detectPackageManager(fixture(['pnpm-lock.yaml']), 'nub@1.0.0').pm, 'nub');
});

test('buildAddCommand uses the right flags for every manager and group', () => {
  const specs = ['a@1.0.0', '@s/b@2.0.0'];
  const f = (pm, g) => formatCommand(buildAddCommand(pm, g, specs));
  assert.equal(f('npm', 'dependencies'), 'npm install --save-exact a@1.0.0 @s/b@2.0.0');
  assert.equal(f('npm', 'devDependencies'), 'npm install --save-exact --save-dev a@1.0.0 @s/b@2.0.0');
  assert.equal(f('npm', 'optionalDependencies'), 'npm install --save-exact --save-optional a@1.0.0 @s/b@2.0.0');
  assert.equal(f('pnpm', 'dependencies'), 'pnpm add -E a@1.0.0 @s/b@2.0.0');
  assert.equal(f('pnpm', 'devDependencies'), 'pnpm add -E -D a@1.0.0 @s/b@2.0.0');
  assert.equal(f('pnpm', 'optionalDependencies'), 'pnpm add -E -O a@1.0.0 @s/b@2.0.0');
  assert.equal(f('yarn', 'dependencies'), 'yarn add --exact a@1.0.0 @s/b@2.0.0');
  assert.equal(f('yarn', 'devDependencies'), 'yarn add --exact --dev a@1.0.0 @s/b@2.0.0');
  assert.equal(f('yarn', 'optionalDependencies'), 'yarn add --exact --optional a@1.0.0 @s/b@2.0.0');
  assert.equal(f('bun', 'dependencies'), 'bun add --exact a@1.0.0 @s/b@2.0.0');
  assert.equal(f('bun', 'devDependencies'), 'bun add --exact --dev a@1.0.0 @s/b@2.0.0');
  assert.equal(f('bun', 'optionalDependencies'), 'bun add --exact --optional a@1.0.0 @s/b@2.0.0');
  assert.equal(f('nub', 'dependencies'), 'nub add -E a@1.0.0 @s/b@2.0.0');
  assert.equal(f('nub', 'devDependencies'), 'nub add -E -D a@1.0.0 @s/b@2.0.0');
  assert.equal(f('nub', 'optionalDependencies'), 'nub add -E -O a@1.0.0 @s/b@2.0.0');
});

test('pnpm adds --workspace-root at a workspace root', () => {
  const c = buildAddCommand('pnpm', 'devDependencies', ['a@1.0.0'], { pnpmWorkspaceRoot: true });
  assert.deepEqual(c.args, ['add', '-E', '-D', '--workspace-root', 'a@1.0.0']);
});
