import { parseArgs } from 'node:util';
import { PACKAGE_MANAGERS, isPackageManager } from './pm.js';

export const HELP = [
  'pin-exact - update dependencies to their latest versions and pin them exactly',
  '',
  'Usage: pin-exact [options]',
  '',
  'Groups (default: dependencies and devDependencies):',
  '  --prod             only dependencies',
  '  --dev              only devDependencies',
  '  --optional         only optionalDependencies',
  '  --peer             only peerDependencies (edits package.json, installs nothing)',
  '  Flags combine: --dev --optional selects both groups.',
  '',
  'Options:',
  '  -n, --dry-run      print the plan and exit without changing anything',
  '  --include <glob>   only these packages (repeatable, comma-separated, * and ? wildcards)',
  '  --exclude <glob>   skip these packages (repeatable, comma-separated)',
  '  --skip-major       leave packages with a new major version alone',
  '  --tags             also replace dist-tag specs such as "latest" or "next"',
  '  --pm <name>        package manager: ' + PACKAGE_MANAGERS.join(', ') + ' (default: from lockfile)',
  '  --cwd <dir>        start looking for package.json here (default: current directory)',
  '  -v, --version',
  '  -h, --help',
  '',
  'Specs that do not come from the registry (workspace:, link:, file:, portal:, catalog:,',
  'git and URL specs, GitHub shorthand, npm: aliases) are skipped and reported.',
].join('\n');

const split = (values) =>
  (values ?? []).flatMap((v) => v.split(',')).map((v) => v.trim()).filter((v) => v !== '');

export function parseCli(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      allowPositionals: false,
      strict: true,
      options: {
        cwd: { type: 'string' },
        pm: { type: 'string' },
        dev: { type: 'boolean' },
        prod: { type: 'boolean' },
        optional: { type: 'boolean' },
        peer: { type: 'boolean' },
        'dry-run': { type: 'boolean', short: 'n' },
        include: { type: 'string', multiple: true },
        exclude: { type: 'string', multiple: true },
        'skip-major': { type: 'boolean' },
        tags: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    }));
  } catch (e) {
    return { kind: 'error', message: e.message };
  }
  if (values.help) return { kind: 'help' };
  if (values.version) return { kind: 'version' };
  if (values.pm !== undefined && !isPackageManager(values.pm)) {
    return { kind: 'error', message: `unknown --pm "${values.pm}" (expected ${PACKAGE_MANAGERS.join(', ')})` };
  }
  return {
    kind: 'run',
    options: {
      cwd: values.cwd,
      pm: values.pm,
      dev: values.dev ?? false,
      prod: values.prod ?? false,
      optional: values.optional ?? false,
      peer: values.peer ?? false,
      dryRun: values['dry-run'] ?? false,
      include: split(values.include),
      exclude: split(values.exclude),
      skipMajor: values['skip-major'] ?? false,
      tags: values.tags ?? false,
    },
  };
}
