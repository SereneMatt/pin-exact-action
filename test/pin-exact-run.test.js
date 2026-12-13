import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { parseCli } from '../src/update/args.js';
import { run } from '../src/update/run.js';

const roots = [];
after(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

const LATEST = {
  alpha: '2.0.0',
  beta: '1.5.0',
  gamma: '3.1.4',
  delta: '1.0.0',
  '@types/node': '22.1.0',
  react: '19.0.0',
};

function setup(manifest, files = ['package-lock.json'], failing = () => false) {
  const dir = mkdtempSync(join(tmpdir(), 'pin-exact-run-'));
  roots.push(dir);
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  for (const f of files) writeFileSync(join(dir, f), '');
  const h = {
    dir,
    calls: [],
    out: [],
    err: [],
    fetched: [],
    pkg: () => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')),
  };
  h.deps = {
    cwd: dir,
    env: {},
    homedir: join(dir, 'no-home'),
    version: '0.0.0-test',
    fetch: async (url) => {
      h.fetched.push(url);
      const name = decodeURIComponent(url.replace('https://registry.npmjs.org/', '').replace(/\/latest$/, ''));
      const v = LATEST[name];
      return v ? { ok: true, status: 200, json: async () => ({ version: v }) } : { ok: false, status: 404, json: async () => ({}) };
    },
    exec: async (cmd, args) => {
      h.calls.push([cmd, ...args].join(' '));
      if (failing(args)) return 1;
      const group = args.some((a) => a === '--save-dev' || a === '-D' || a === '--dev')
        ? 'devDependencies'
        : args.some((a) => a === '--save-optional' || a === '-O' || a === '--optional')
          ? 'optionalDependencies'
          : 'dependencies';
      const pkg = h.pkg();
      for (const spec of args.filter((a) => /.@\d/.test(a))) {
        const at = spec.lastIndexOf('@');
        pkg[group] ??= {};
        pkg[group][spec.slice(0, at)] = spec.slice(at + 1);
      }
      writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
      return 0;
    },
    out: (l) => h.out.push(l),
    err: (l) => h.err.push(l),
  };
  return h;
}

const manifest = {
  name: 'fixture',
  dependencies: { alpha: '^1.0.0', gamma: '3.1.4', ws: 'workspace:*', lib: 'link:../lib', al: 'npm:alpha@^1', gh: 'user/repo' },
  devDependencies: { beta: '1.0.0', '@types/node': '^20.0.0', delta: 'latest', missing: '^1.0.0' },
  peerDependencies: { react: '^18.0.0' },
};

test('dry run prints the plan, runs nothing, exits 0', async () => {
  const h = setup(manifest, ['pnpm-lock.yaml']);
  const code = await run(['--dry-run'], h.deps);
  assert.equal(code, 0);
  assert.deepEqual(h.calls, []);
  const text = h.out.join('\n');
  assert.match(text, /Manager:\s+pnpm \(pnpm-lock.yaml\)/);
  assert.match(text, /alpha\s+dep\s+\^1\.0\.0\s+2\.0\.0\s+MAJOR/);
  assert.match(text, /beta\s+dev\s+1\.0\.0\s+1\.5\.0\s+minor/);
  assert.match(text, /workspace: protocol/);
  assert.match(text, /npm: alias/);
  assert.match(text, /dist-tag/);
  assert.match(text, /Already pinned to latest: 1/);
  assert.match(text, /pnpm add -E alpha@2\.0\.0/);
  assert.match(text, /pnpm add -E -D (@types\/node@22\.1\.0 beta@1\.5\.0|beta@1\.5\.0 @types\/node@22\.1\.0)/);
  assert.equal(h.pkg().dependencies.alpha, '^1.0.0', 'package.json untouched');
  assert.ok(!h.fetched.some((u) => u.includes('/ws/') || u.includes('gh')), 'non-registry specs are not looked up');
});

test('real run installs one batch per group with exact versions', async () => {
  const h = setup(manifest);
  const code = await run([], h.deps);
  assert.equal(code, 1, 'lookup of "missing" failed');
  assert.deepEqual(h.calls, [
    'npm install --save-exact alpha@2.0.0',
    'npm install --save-exact --save-dev @types/node@22.1.0 beta@1.5.0',
  ]);
  assert.match(h.err.join('\n'), /missing: not found in registry/);
});

test('batch failure retries one at a time, reports the failure, exits 1', async () => {
  const m = { dependencies: {}, devDependencies: { alpha: '1.0.0', beta: '1.0.0', gamma: '1.0.0' } };
  const h = setup(m, ['package-lock.json'], (args) => args.includes('beta@1.5.0'));
  const code = await run([], h.deps);
  assert.equal(code, 1);
  assert.deepEqual(h.calls, [
    'npm install --save-exact --save-dev alpha@2.0.0 beta@1.5.0 gamma@3.1.4',
    'npm install --save-exact --save-dev alpha@2.0.0',
    'npm install --save-exact --save-dev beta@1.5.0',
    'npm install --save-exact --save-dev gamma@3.1.4',
  ]);
  assert.match(h.err.join('\n'), /Failed to update: beta/);
  assert.match(h.out.join('\n'), /Updated 2 of 3 packages/);
});

test('group flags select groups; --peer edits package.json and installs nothing', async () => {
  const h = setup(manifest);
  const code = await run(['--peer'], h.deps);
  assert.equal(code, 0);
  assert.deepEqual(h.calls, []);
  assert.equal(h.pkg().peerDependencies.react, '^19.0.0');
  assert.equal(h.pkg().dependencies.alpha, '^1.0.0');
  const raw = readFileSync(join(h.dir, 'package.json'), 'utf8');
  assert.ok(raw.endsWith('}\n') && raw.includes('\n  "name"'), 'indent and trailing newline preserved');

  const h2 = setup(manifest);
  await run(['--prod', '--dry-run'], h2.deps);
  assert.ok(!h2.out.join('\n').includes('beta'));
});

test('--include, --exclude, --skip-major and --tags', async () => {
  const h = setup(manifest);
  await run(['--dry-run', '--include', 'alpha,beta', '--exclude', 'beta'], h.deps);
  assert.match(h.out.join('\n'), /alpha/);
  assert.ok(!h.out.join('\n').includes('beta'));

  const h2 = setup(manifest);
  await run(['--dry-run', '--skip-major'], h2.deps);
  assert.match(h2.out.join('\n'), /major bump to 2\.0\.0 \(--skip-major\)/);
  assert.doesNotMatch(h2.out.join('\n'), /npm install --save-exact alpha/);

  const h3 = setup(manifest);
  await run(['--dry-run', '--tags'], h3.deps);
  assert.match(h3.out.join('\n'), /delta\s+dev\s+latest\s+1\.0\.0\s+tag/);
});

test('--pm overrides detection; --cwd and walk-up find package.json', async () => {
  const h = setup(manifest, ['yarn.lock']);
  const sub = join(h.dir, 'src', 'deep');
  mkdirSync(sub, { recursive: true });
  const code = await run(['--dry-run', '--pm', 'bun', '--cwd', sub, '--prod'], h.deps);
  assert.equal(code, 0);
  assert.match(h.out.join('\n'), /Manager:\s+bun \(--pm\)/);
  assert.match(h.out.join('\n'), /bun add --exact alpha@2\.0\.0/);
});

test('an install that leaves a range in package.json is reported as a failure', async () => {
  const h = setup({ dependencies: { alpha: '^1.0.0' } });
  const realExec = h.deps.exec;
  h.deps.exec = async (cmd, args, cwd) => {
    const code = await realExec(cmd, args, cwd);
    const pkg = h.pkg();
    pkg.dependencies.alpha = '^2.0.0';
    writeFileSync(join(h.dir, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
    return code;
  };
  assert.equal(await run([], h.deps), 1);
  assert.match(h.err.join('\n'), /not pinned exactly: alpha \(package.json has \^2\.0\.0\)/);
});

test('real run leaves exact versions in package.json', async () => {
  const h = setup({ dependencies: { alpha: '^1.0.0' }, devDependencies: { beta: '~1.0.0' } });
  assert.equal(await run([], h.deps), 0);
  assert.equal(h.pkg().dependencies.alpha, '2.0.0');
  assert.equal(h.pkg().devDependencies.beta, '1.5.0');
});

test('pnpm: pins the spec before the add and restores it when the add fails', async () => {
  const h = setup({ dependencies: { alpha: '^1.0.0' }, devDependencies: { beta: '~1.0.0' } }, ['pnpm-lock.yaml']);
  const seen = [];
  h.deps.exec = async (cmd, args) => {
    h.calls.push([cmd, ...args].join(' '));
    seen.push(h.pkg().dependencies?.alpha + '|' + h.pkg().devDependencies?.beta);
    return args.includes('beta@1.5.0') ? 1 : 0;
  };
  assert.equal(await run([], h.deps), 1);
  assert.deepEqual(seen, ['2.0.0|~1.0.0', '2.0.0|1.5.0']);
  assert.equal(h.pkg().devDependencies.beta, '~1.0.0', 'failed package restored');
  assert.match(h.err.join('\n'), /Failed to update: beta/);
});

test('bad arguments exit 2', async () => {
  const h = setup({});
  assert.equal(await run(['--pm', 'pip'], h.deps), 2);
  assert.equal(await run(['--nope'], h.deps), 2);
});

test('parseCli handles help, version and defaults', () => {
  assert.deepEqual(parseCli(['-h']), { kind: 'help' });
  assert.deepEqual(parseCli(['--version']), { kind: 'version' });
  const p = parseCli(['-n', '--include', 'a,b', '--include', 'c']);
  assert.ok(p.kind === 'run' && p.options.dryRun && p.options.include.join() === 'a,b,c');
});
