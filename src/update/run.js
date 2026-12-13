import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { HELP, parseCli } from './args.js';
import { renderTable } from './format.js';
import { passesFilters } from './glob.js';
import { depsOf, findPackageJson, readManifest, writeManifest } from './manifest.js';
import { buildAddCommand, detectPackageManager, formatCommand } from './pm.js';
import { fetchLatest, loadRegistryConfig, mapLimit, registryFor } from './registry.js';
import { analyze, classifySpec, peerSkipReason } from './spec.js';

const GROUP_ORDER = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
const GROUP_LABEL = {
  dependencies: 'dep',
  devDependencies: 'dev',
  optionalDependencies: 'opt',
  peerDependencies: 'peer',
};

function selectedGroups(o) {
  if (!o.prod && !o.dev && !o.optional && !o.peer) return ['dependencies', 'devDependencies'];
  return GROUP_ORDER.filter(
    (g) =>
      (g === 'dependencies' && o.prod) ||
      (g === 'devDependencies' && o.dev) ||
      (g === 'optionalDependencies' && o.optional) ||
      (g === 'peerDependencies' && o.peer),
  );
}

const sortRows = (rows) =>
  [...rows].sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || a.name.localeCompare(b.name));

/**
 * pnpm 10 keeps the caret of a dependency that is already in package.json even with -E, so
 * "pnpm add -E name@1.2.3" writes ^1.2.3. It does pin when the existing spec is already exact.
 * Write the exact spec first, ask pnpm to add it, and put the old specs back if the add fails.
 */
function prePin(file, group, rows) {
  const manifest = readManifest(file);
  const section = manifest.json[group] ?? {};
  const previous = rows.map((r) => [r.name, section[r.name]]);
  for (const r of rows) section[r.name] = r.latest;
  manifest.json[group] = section;
  writeManifest(manifest);
  return () => {
    const back = readManifest(file);
    const s = back.json[group] ?? {};
    for (const [name, spec] of previous) if (spec !== undefined) s[name] = spec;
    back.json[group] = s;
    writeManifest(back);
  };
}

/** Returns the process exit code: 0 ok, 1 an update or lookup failed, 2 usage or project error. */
export async function run(argv, deps) {
  const parsed = parseCli(argv);
  if (parsed.kind === 'help') {
    deps.out(HELP);
    return 0;
  }
  if (parsed.kind === 'version') {
    deps.out(deps.version);
    return 0;
  }
  if (parsed.kind === 'error') {
    deps.err(`pin-exact: ${parsed.message}\nRun pin-exact --help for usage.`);
    return 2;
  }
  const o = parsed.options;

  const startDir = resolve(deps.cwd, o.cwd ?? '.');
  const manifestPath = findPackageJson(startDir);
  if (!manifestPath) {
    deps.err(`pin-exact: no package.json found in ${startDir} or any parent directory`);
    return 2;
  }
  let manifest;
  try {
    manifest = readManifest(manifestPath);
  } catch (e) {
    deps.err(`pin-exact: ${e.message}`);
    return 2;
  }

  const groups = selectedGroups(o);
  const installGroups = groups.filter((g) => g !== 'peerDependencies');

  // Collect candidates and skipped specs.
  const candidates = [];
  const skipped = [];
  for (const group of groups) {
    for (const [name, spec] of Object.entries(depsOf(manifest, group))) {
      if (!passesFilters(name, o.include, o.exclude)) continue;
      const cls = classifySpec(spec);
      if (cls.kind === 'skip') skipped.push({ name, group, spec, reason: cls.reason });
      else if (cls.kind === 'tag' && !o.tags) skipped.push({ name, group, spec, reason: 'dist-tag (use --tags to replace)' });
      else {
        const peerReason = group === 'peerDependencies' ? peerSkipReason(spec) : null;
        if (peerReason) skipped.push({ name, group, spec, reason: peerReason });
        else candidates.push({ name, group, spec, isTag: cls.kind === 'tag' });
      }
    }
  }

  const detection =
    installGroups.length > 0
      ? o.pm
        ? { pm: o.pm, source: '--pm' }
        : detectPackageManager(manifest.dir, manifest.json.packageManager)
      : null;
  const registry = loadRegistryConfig(manifest.dir, deps.env, deps.homedir);

  deps.out(`pin-exact ${deps.version}`);
  deps.out(`Project:  ${manifest.file}`);
  if (detection) deps.out(`Manager:  ${detection.pm} (${detection.source})`);
  deps.out(`Registry: ${registryFor('x', registry)}`);
  deps.out(`Groups:   ${groups.join(', ')}`);
  deps.out('');

  // Resolve latest versions.
  const names = [...new Set(candidates.map((c) => c.name))];
  const latestByName = new Map();
  const lookupErrors = new Map();
  await mapLimit(names, deps.concurrency ?? 8, async (name) => {
    try {
      latestByName.set(name, await fetchLatest(name, registry, deps.fetch));
    } catch (e) {
      lookupErrors.set(name, e.message);
    }
  });

  const rows = [];
  let upToDate = 0;
  const ahead = [];
  for (const c of candidates) {
    const latest = latestByName.get(c.name);
    if (latest === undefined) continue;
    const a = analyze(c.spec, latest, c.isTag);
    if (a.status === 'current') upToDate++;
    else if (a.status === 'ahead') ahead.push(c);
    else if (o.skipMajor && a.change === 'major') {
      skipped.push({ name: c.name, group: c.group, spec: c.spec, reason: `major bump to ${latest} (--skip-major)` });
    } else rows.push({ name: c.name, group: c.group, current: c.spec, latest, change: a.change });
  }
  const plan = sortRows(rows);

  if (plan.length > 0) {
    deps.out(`Updates (${plan.length}):`);
    deps.out(
      renderTable(
        ['Package', 'Group', 'Current', 'Latest', 'Change'],
        plan.map((r) => [r.name, GROUP_LABEL[r.group], r.current, r.latest, r.change === 'major' ? 'MAJOR' : r.change]),
      ),
    );
    deps.out('');
  } else {
    deps.out('Nothing to update.');
    deps.out('');
  }
  if (skipped.length > 0) {
    deps.out(`Skipped (${skipped.length}):`);
    deps.out(
      renderTable(
        ['Package', 'Group', 'Spec', 'Reason'],
        sortRows(skipped).map((s) => [s.name, GROUP_LABEL[s.group], s.spec, s.reason]),
      ),
    );
    deps.out('');
  }
  if (ahead.length > 0) {
    deps.out(`Newer than the registry "latest" tag, left alone: ${ahead.map((c) => c.name).join(', ')}`);
  }
  if (upToDate > 0) deps.out(`Already pinned to latest: ${upToDate}`);
  if (lookupErrors.size > 0) {
    deps.err('Registry lookup failed for:');
    for (const [name, message] of lookupErrors) deps.err(`  ${name}: ${message}`);
  }

  // Build commands: one batch per install group.
  const pnpmWorkspaceRoot = existsSync(join(manifest.dir, 'pnpm-workspace.yaml'));
  const pm = detection?.pm ?? null;
  const batches = [];
  if (pm) {
    for (const group of installGroups) {
      const groupRows = plan.filter((r) => r.group === group);
      if (groupRows.length === 0) continue;
      const specs = groupRows.map((r) => `${r.name}@${r.latest}`);
      batches.push({
        group,
        rows: groupRows,
        command: buildAddCommand(pm, group, specs, { pnpmWorkspaceRoot: pm === 'pnpm' && pnpmWorkspaceRoot }),
      });
    }
  }
  const peerRows = plan.filter((r) => r.group === 'peerDependencies');
  const lookupFailed = lookupErrors.size > 0;

  if (o.dryRun) {
    if (batches.length > 0 || peerRows.length > 0) {
      deps.out('Dry run, would run:');
      for (const b of batches) deps.out(`  ${formatCommand(b.command)}`);
      if (peerRows.length > 0) deps.out(`  (edit peerDependencies in package.json: ${peerRows.map((r) => r.name).join(', ')})`);
    }
    return 0;
  }
  if (batches.length === 0 && peerRows.length === 0) return lookupFailed ? 1 : 0;

  const failed = [];
  let aborted = false;
  for (const b of batches) {
    if (aborted) {
      failed.push(...b.rows.map((r) => r.name));
      continue;
    }
    deps.out(`$ ${formatCommand(b.command)}`);
    const restore = pm === 'pnpm' ? prePin(manifest.file, b.group, b.rows) : undefined;
    const code = await deps.exec(b.command.cmd, b.command.args, manifest.dir);
    if (code === 0) continue;
    restore?.();
    if (code === -1) {
      aborted = true;
      failed.push(...b.rows.map((r) => r.name));
      continue;
    }
    if (b.rows.length === 1) {
      failed.push(b.rows[0].name);
      continue;
    }
    deps.err(`Batch failed (exit ${code}), retrying one package at a time...`);
    for (const r of b.rows) {
      const single = buildAddCommand(pm, b.group, [`${r.name}@${r.latest}`], {
        pnpmWorkspaceRoot: pm === 'pnpm' && pnpmWorkspaceRoot,
      });
      deps.out(`$ ${formatCommand(single)}`);
      const restoreOne = pm === 'pnpm' ? prePin(manifest.file, b.group, [r]) : undefined;
      if ((await deps.exec(single.cmd, single.args, manifest.dir)) !== 0) {
        restoreOne?.();
        failed.push(r.name);
      }
    }
  }

  // Package managers differ in whether an existing caret survives a pinned add: check the result.
  const unpinned = [];
  if (batches.length > 0) {
    const after = readManifest(manifest.file);
    for (const b of batches) {
      const now = depsOf(after, b.group);
      for (const r of b.rows) {
        if (failed.includes(r.name)) continue;
        if (now[r.name] !== r.latest) unpinned.push(`${r.name} (package.json has ${now[r.name] ?? 'nothing'})`);
      }
    }
  }

  if (peerRows.length > 0) {
    // Re-read: the package manager may have rewritten package.json.
    const fresh = readManifest(manifest.file);
    const peers = fresh.json.peerDependencies ?? {};
    for (const r of peerRows) peers[r.name] = `^${r.latest}`;
    fresh.json.peerDependencies = peers;
    writeManifest(fresh);
    deps.out(`Updated peerDependencies in package.json: ${peerRows.map((r) => r.name).join(', ')}`);
  }

  const updated = plan.length - failed.length - unpinned.length;
  deps.out('');
  deps.out(`Updated ${updated} of ${plan.length} package${plan.length === 1 ? '' : 's'}.`);
  if (unpinned.length > 0) deps.err(`Installed but not pinned exactly: ${unpinned.join(', ')}`);
  if (failed.length > 0) deps.err(`Failed to update: ${failed.join(', ')}`);
  if (failed.length > 0 || unpinned.length > 0) return 1;
  return lookupFailed ? 1 : 0;
}
