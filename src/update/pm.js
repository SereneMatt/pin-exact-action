import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const PACKAGE_MANAGERS = ['npm', 'pnpm', 'yarn', 'bun', 'nub'];

export function isPackageManager(s) {
  return PACKAGE_MANAGERS.includes(s);
}

/** In priority order when one directory holds several lockfiles. */
export const LOCKFILES = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
  ['yarn.lock', 'yarn'],
  ['package-lock.json', 'npm'],
  ['npm-shrinkwrap.json', 'npm'],
  ['nub.lock', 'nub'],
];

function fromPackageManagerField(field) {
  if (typeof field !== 'string') return null;
  const name = field.split('@')[0];
  return isPackageManager(name) ? name : null;
}

/**
 * Nearest lockfile wins, searching from dir up to the filesystem root.
 * nub installs into projects owned by other managers, so packageManager: "nub@..." beats their lockfile.
 * Several lockfiles in one directory: the packageManager field breaks the tie, then LOCKFILES order.
 * No lockfile at all: the packageManager field, then npm.
 */
export function detectPackageManager(dir, packageManagerField) {
  const declared = fromPackageManagerField(packageManagerField);
  if (declared === 'nub') return { pm: 'nub', source: 'packageManager field' };

  let current = resolve(dir);
  for (;;) {
    const found = LOCKFILES.filter(([file]) => existsSync(join(current, file)));
    if (found.length > 0) {
      const preferred = found.find(([, pm]) => pm === declared) ?? found[0];
      return { pm: preferred[1], source: preferred[0] };
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  if (declared) return { pm: declared, source: 'packageManager field' };
  return { pm: 'npm', source: 'default (no lockfile found)' };
}

/**
 * One "add exact versions" command for one dependency group. specs look like name@1.2.3.
 * pnpmWorkspaceRoot: pnpm refuses to add to a workspace root without --workspace-root.
 */
export function buildAddCommand(pm, group, specs, { pnpmWorkspaceRoot = false } = {}) {
  const pick = (dev, optional) => (group === 'devDependencies' ? [dev] : group === 'optionalDependencies' ? [optional] : []);
  switch (pm) {
    case 'npm':
      return { cmd: 'npm', args: ['install', '--save-exact', ...pick('--save-dev', '--save-optional'), ...specs] };
    case 'pnpm':
      return {
        cmd: 'pnpm',
        // Short flags on purpose: pnpm 10 ignores the long --save-exact when the package is already
        // in package.json with a range (it keeps the caret), but -E pins.
        args: ['add', '-E', ...pick('-D', '-O'), ...(pnpmWorkspaceRoot ? ['--workspace-root'] : []), ...specs],
      };
    case 'yarn':
      return { cmd: 'yarn', args: ['add', '--exact', ...pick('--dev', '--optional'), ...specs] };
    case 'bun':
      return { cmd: 'bun', args: ['add', '--exact', ...pick('--dev', '--optional'), ...specs] };
    case 'nub':
      return { cmd: 'nub', args: ['add', '-E', ...pick('-D', '-O'), ...specs] };
    default:
      throw new Error(`unknown package manager "${pm}"`);
  }
}

export function formatCommand(c) {
  return [c.cmd, ...c.args].join(' ');
}
