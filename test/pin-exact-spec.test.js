import assert from 'node:assert/strict';
import { test } from 'node:test';
import { passesFilters } from '../src/update/glob.js';
import { analyze, classifySpec, compareVersions, parseVersion, peerSkipReason } from '../src/update/spec.js';

test('classifySpec accepts registry ranges', () => {
  for (const s of ['1.2.3', '^1.2.3', '~1.2', '>=1 <3', '1.x', '*', '', '1.0.0 - 2.0.0', '^1 || ^2', 'v1.2.3', '1.0.0-beta.1', '=1.0.0']) {
    assert.deepEqual(classifySpec(s), { kind: 'registry' }, JSON.stringify(s));
  }
});

test('classifySpec skips non-registry specs with a reason', () => {
  const cases = [
    ['workspace:*', 'workspace: protocol'],
    ['workspace:^1.0.0', 'workspace: protocol'],
    ['link:../x', 'link: protocol'],
    ['file:../x.tgz', 'file: protocol'],
    ['portal:../x', 'portal: protocol'],
    ['catalog:', 'catalog: protocol'],
    ['catalog:react19', 'catalog: protocol'],
    ['npm:other@^1.0.0', 'npm: alias'],
    ['jsr:^1.0.0', 'jsr: protocol'],
    ['git+https://github.com/a/b.git', 'git dependency'],
    ['git://github.com/a/b.git#v1', 'git dependency'],
    ['git@github.com:a/b.git', 'git dependency'],
    ['https://example.com/x.tgz', 'URL dependency'],
    ['http://example.com/x.tgz', 'URL dependency'],
    ['github:a/b', 'git host shorthand'],
    ['a/b', 'GitHub shorthand'],
    ['a/b#semver:^1.0.0', 'GitHub shorthand'],
    ['./local', 'local path'],
    ['../local', 'local path'],
    ['/abs/path', 'local path'],
    ['~/path', 'local path'],
    ['C:\\path', 'local path'],
  ];
  for (const [spec, reason] of cases) assert.deepEqual(classifySpec(spec), { kind: 'skip', reason }, spec);
});

test('classifySpec recognises dist-tags but not v-prefixed versions or x ranges', () => {
  assert.deepEqual(classifySpec('latest'), { kind: 'tag', tag: 'latest' });
  assert.deepEqual(classifySpec('next'), { kind: 'tag', tag: 'next' });
  assert.deepEqual(classifySpec('v1'), { kind: 'registry' });
  assert.deepEqual(classifySpec('x'), { kind: 'registry' });
});

test('parseVersion and compareVersions follow semver precedence', () => {
  const v = (s) => parseVersion(s);
  assert.equal(parseVersion('1.2'), null);
  assert.ok(compareVersions(v('1.10.0'), v('1.9.0')) > 0);
  assert.ok(compareVersions(v('1.0.0-rc.1'), v('1.0.0')) < 0);
  assert.ok(compareVersions(v('1.0.0-alpha.2'), v('1.0.0-alpha.10')) < 0);
  assert.ok(compareVersions(v('1.0.0-alpha'), v('1.0.0-alpha.1')) < 0);
  assert.equal(compareVersions(v('1.0.0+build'), v('1.0.0')), 0);
});

test('analyze labels the change', () => {
  assert.deepEqual(analyze('^1.0.0', '2.0.0'), { status: 'update', change: 'major' });
  assert.deepEqual(analyze('1.0.0', '1.3.0'), { status: 'update', change: 'minor' });
  assert.deepEqual(analyze('~1.2.3', '1.2.9'), { status: 'update', change: 'patch' });
  assert.deepEqual(analyze('^1.2.3', '1.2.3'), { status: 'update', change: 'pin' });
  assert.deepEqual(analyze('*', '4.5.6'), { status: 'update', change: 'pin' });
  assert.deepEqual(analyze('1.x', '1.5.0'), { status: 'update', change: 'minor' });
  assert.deepEqual(analyze('>=1.0.0 <2', '3.0.0'), { status: 'update', change: 'major' });
  assert.deepEqual(analyze('latest', '3.0.1', true), { status: 'update', change: 'tag' });
});

test('analyze skips packages already pinned to latest or ahead of it', () => {
  assert.deepEqual(analyze('3.0.1', '3.0.1'), { status: 'current' });
  assert.deepEqual(analyze('v3.0.1', '3.0.1'), { status: 'current' });
  assert.deepEqual(analyze('4.0.0-beta.1', '3.0.1'), { status: 'ahead' });
  assert.deepEqual(analyze('^4.0.0', '3.0.1'), { status: 'ahead' });
  assert.throws(() => analyze('1.0.0', 'not-a-version'));
});

test('peerSkipReason leaves complex peer ranges alone', () => {
  assert.equal(peerSkipReason('^18.0.0'), null);
  assert.equal(peerSkipReason('~1.2.3'), null);
  for (const s of ['^17 || ^18', '>=18', '*', '18.x', '>=1 <3']) assert.notEqual(peerSkipReason(s), null, s);
});

test('include/exclude filters take names and globs', () => {
  assert.equal(passesFilters('react', [], []), true);
  assert.equal(passesFilters('react', ['react'], []), true);
  assert.equal(passesFilters('react-dom', ['react'], []), false);
  assert.equal(passesFilters('@types/node', ['@types/*'], []), true);
  assert.equal(passesFilters('@types/node', ['@types/*'], ['@types/node']), false);
  assert.equal(passesFilters('eslint-plugin-x', [], ['eslint*']), false);
  assert.equal(passesFilters('a.b', ['a.b'], []), true);
  assert.equal(passesFilters('axb', ['a.b'], []), false);
});
