# pin-exact-action

Catches drift and enforces Node-version conventions in CI.

Keep a lockfile and use your package manager's frozen or immutable install mode to enforce the resolved dependency tree.

It is for apps, not libraries.

It complements `save-exact=true` in `.npmrc`, Renovate's `rangeStrategy: "pin"` and syncpack. This checks them in CI, together with the Node versions. The same package ships `pin-exact`, a command that updates dependencies to their latest versions and pins them exactly.

## What it checks

Each invocation checks one `package.json` in the target directory. In a monorepo, run it separately for each package you want checked; especially useful if you are rewriting large workspaces with agents.

1. **Node version sync.** If a Node version source is found:

2. **Exact pins.** Every entry in `dependencies`, `devDependencies` and `optionalDependencies` is an exact version.

What counts as exact:

- A full semver version, using the [semver.org regex](https://semver.org/#is-there-a-suggested-regular-expression-regex-to-check-a-semver-string): `1.2.3`, `1.2.3-beta.1`, `1.0.0+b1`. Leading zeros like `01.2.3` fail.
- An alias to an exact version: `npm:other@1.2.3`.
- Local and monorepo protocols, which are not registry ranges: `workspace:`, `file:`, `link:`, `catalog:`. These are accepted as references; their targets are not resolved or checked for exact pins.
- In `overrides`, a `$name` reference to a direct dependency (that dependency is checked itself).

Everything else fails: `^`, `~`, ranges, `*`, tags like `latest`, git and http URLs.

All problems are printed, then it exits 1 once.

## Output

Locally, each problem is an `error: <file>: <message>` line. In GitHub Actions (`GITHUB_ACTIONS=true`), each one is an `::error file=<path>::<message>` annotation, with the path relative to the repository root.

## GitHub Action

```yaml
- uses: actions/checkout@v6
- uses: SereneMatt/pin-exact-action@v0
  with:
    working-directory: my-working-directory
```

## Check from the command line

```sh
npx @serenematt/pin-exact-action --cwd my-working-directory
```

`npx @serenematt/pin-exact-action` runs the checker (`pin-exact-action`), because that bin name matches the package. The updater is the separate `pin-exact` command below.

## Update dependencies with pin-exact

`pin-exact` rewrites dependencies to the latest version on the registry and pins each one exactly. It has no runtime dependencies and runs on Node 20 or newer.

Run it anywhere inside a project. It walks up to the nearest `package.json`, or starts at `--cwd`.

```sh
npx --package @serenematt/pin-exact-action pin-exact --dry-run
npx --package @serenematt/pin-exact-action pin-exact
```

Once the package is installed, `npx pin-exact --dry-run` does the same thing.

A dry run is printed like this. Major bumps are marked `MAJOR`. The versions below are only an example of the layout.

```
pin-exact 0.1.2
Project:  /home/me/app/package.json
Manager:  pnpm (pnpm-lock.yaml)
Registry: https://registry.npmjs.org
Groups:   dependencies, devDependencies

Updates (3):
Package      Group  Current  Latest   Change
is-number    dep    ^6.0.0   7.0.0    MAJOR
@types/node  dev    ^20.0.0  26.6.12  MAJOR
is-odd       dev    1.0.0    3.0.1    MAJOR

Skipped (1):
Package  Group  Spec              Reason
linked   dep    link:./local-pkg  link: protocol

Dry run, would run:
  pnpm add -E is-number@7.0.0
  pnpm add -E -D @types/node@26.6.12 is-odd@3.0.1
```

### Options

| Option | Meaning |
| --- | --- |
| `--prod` | only `dependencies` |
| `--dev` | only `devDependencies` |
| `--optional` | only `optionalDependencies` |
| `--peer` | only `peerDependencies`. Edits `package.json` and installs nothing |
| *(none of the above)* | `dependencies` and `devDependencies` |
| `-n`, `--dry-run` | print the plan and the commands, then exit 0 |
| `--include <glob>` | only these packages. Repeatable or comma-separated. `*` and `?` work, for example `@types/*` |
| `--exclude <glob>` | skip these packages. Wins over `--include` |
| `--skip-major` | leave packages with a new major version alone |
| `--tags` | also replace dist-tag specs such as `"latest"` or `"next"` (skipped by default) |
| `--pm <name>` | `npm`, `pnpm`, `yarn`, `bun` or `nub`. Overrides detection |
| `--cwd <dir>` | start the `package.json` search here |
| `-v`, `--version` | print the package version |
| `-h`, `--help` | print usage |

Group flags combine: `--dev --optional` selects both groups.

Exit codes: `0` when the update succeeds or this is a dry run, `1` when a registry lookup or an install fails, `2` when the arguments are wrong or no `package.json` is found. A dry run still prints lookup failures, then exits 0.

### What it updates

Plain versions and ranges (`1.2.3`, `^1`, `~1.2`, `>=1 <3`, `1.x`, `*`) are looked up. These are skipped and listed with a reason: `workspace:`, `link:`, `file:`, `portal:`, `catalog:`, `npm:` aliases, `jsr:`, git and URL specs, GitHub shorthand, and local paths. Dist-tag specs such as `latest` are skipped unless you pass `--tags`.

The package manager comes from the nearest lockfile, searching upwards: `pnpm-lock.yaml`, `bun.lock` / `bun.lockb`, `yarn.lock`, `package-lock.json` / `npm-shrinkwrap.json`, `nub.lock`. With several lockfiles in one directory, the `packageManager` field breaks the tie; otherwise that order wins. `"packageManager": "nub@…"` always selects nub, because nub also works in projects that keep another tool's lockfile. With no lockfile, the `packageManager` field is used, then npm.

Latest versions come from `GET <registry>/<name>/latest`, eight at a time, falling back to the packument's `dist-tags.latest`. The registry is `npm_config_registry`, then `.npmrc` (the user file, then each directory from the filesystem root down to the project), including `@scope:registry` and `//host/:_authToken` (`${ENV}` is expanded).

Packages already pinned to the latest version are left alone. A spec newer than the registry's `latest` tag (for example a pinned prerelease) is left alone. The Change column is `major`, `minor`, `patch`, `pin` (only the range prefix changes) or `tag`.

One install command runs per dependency group. If a batch fails, that group is retried one package at a time. Afterwards `package.json` is read again, and any package that is not pinned to the exact version is reported.

| Manager | prod | dev | optional |
| --- | --- | --- | --- |
| npm | `npm install --save-exact` | `… --save-dev` | `… --save-optional` |
| pnpm | `pnpm add -E` | `… -D` | `… -O` |
| yarn | `yarn add --exact` | `… --dev` | `… --optional` |
| bun | `bun add --exact` | `… --dev` | `… --optional` |
| nub | `nub add -E` | `… -D` | `… -O` |

`--peer` writes `^<latest>` into `peerDependencies` and does not install. An exact peer range is rarely what a library wants. Complex peer ranges (`||`, `>=`, `*`, `1.x`) are skipped. This narrows the range you support, so review the diff.

### Limitations

- pnpm 10 keeps the caret on a dependency that is already in `package.json`, even with `-E`. `pin-exact` writes the exact version into `package.json` before `pnpm add` and restores the old spec if that add fails.
- Yarn and nub commands are covered by tests of the command strings, not by running Yarn or nub. The check after install reports a package that did not end up exact.
- In a pnpm workspace root, `--workspace-root` is added to the pnpm command automatically. Only the nearest `package.json` is updated, not every workspace package.
- `catalog:` specs are skipped. Update those in the catalog instead.
- Jumping to the latest major can break the build. Use `--dry-run` first, `--skip-major` for a safer pass, and run the tests afterwards.
- Dist-tag specs, `*`, and ranges are resolved against the registry's `latest` tag, not the highest version number.
- A registry lookup is not retried. A failed lookup is reported and makes the exit code 1, and the other packages are still updated.
