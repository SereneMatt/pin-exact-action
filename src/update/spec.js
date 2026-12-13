const PROTOCOL_REASONS = {
  workspace: 'workspace: protocol',
  link: 'link: protocol',
  file: 'file: protocol',
  portal: 'portal: protocol',
  catalog: 'catalog: protocol',
  npm: 'npm: alias',
  jsr: 'jsr: protocol',
  patch: 'patch: protocol',
  exec: 'exec: protocol',
  git: 'git dependency',
  'git+ssh': 'git dependency',
  'git+https': 'git dependency',
  'git+http': 'git dependency',
  'git+file': 'git dependency',
  ssh: 'git dependency',
  http: 'URL dependency',
  https: 'URL dependency',
  github: 'git host shorthand',
  gitlab: 'git host shorthand',
  bitbucket: 'git host shorthand',
  gist: 'git host shorthand',
};

/** Decide whether a package.json version spec can be resolved against the registry. */
export function classifySpec(spec) {
  const s = spec.trim();
  if (s === '' || s === '*') return { kind: 'registry' };

  const proto = /^([A-Za-z][A-Za-z0-9+.-]+):/.exec(s);
  if (proto) {
    const p = proto[1].toLowerCase();
    return { kind: 'skip', reason: PROTOCOL_REASONS[p] ?? `${p}: protocol` };
  }
  if (/^[\w.-]+@[\w.-]+:/.test(s)) return { kind: 'skip', reason: 'git dependency' };
  if (/^(\.{1,2}[\\/]|\/|~[\\/]|[A-Za-z]:[\\/])/.test(s)) return { kind: 'skip', reason: 'local path' };
  if (/^[\w.-]+\/[\w.-]+(#.*)?$/.test(s)) return { kind: 'skip', reason: 'GitHub shorthand' };
  if (/^[A-Za-z][\w.-]*$/.test(s) && !/^[xX]$/.test(s) && !/^v\d/.test(s)) return { kind: 'tag', tag: s };
  if (/^[\s\w.^~<>=|*+-]+$/.test(s) && (/\d/.test(s) || /[xX*]/.test(s))) return { kind: 'registry' };
  return { kind: 'skip', reason: 'unrecognized spec' };
}

const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseVersion(s) {
  const m = VERSION_RE.exec(s.trim());
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre: m[4] ? m[4].split('.') : [],
  };
}

/** Semver precedence: negative if a < b, 0 if equal, positive if a > b. */
export function compareVersions(a, b) {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.pre.length === 0 && b.pre.length === 0) return 0;
  if (a.pre.length === 0) return 1;
  if (b.pre.length === 0) return -1;
  const n = Math.max(a.pre.length, b.pre.length);
  for (let i = 0; i < n; i++) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) {
      const d = Number(x) - Number(y);
      if (d !== 0) return d;
    } else if (xn) return -1;
    else if (yn) return 1;
    else if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function exactOf(spec) {
  return parseVersion(spec.replace(/^[=v]+/, ''));
}

/** Lowest version a range spec mentions, e.g. ^1.2.3 -> 1.2.3, 1.x -> 1.0.0. */
function baseOf(spec) {
  const m = /(\d+)(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?/.exec(spec);
  if (!m) return null;
  const num = (v) => (v !== undefined && /^\d+$/.test(v) ? Number(v) : 0);
  return { major: num(m[1]), minor: num(m[2]), patch: num(m[3]), pre: [] };
}

/** Compare a package.json spec with the registry's latest version. */
export function analyze(spec, latestStr, isTag = false) {
  const latest = parseVersion(latestStr);
  if (!latest) throw new Error(`registry returned an invalid version: ${latestStr}`);
  if (isTag) return { status: 'update', change: 'tag' };

  const exact = exactOf(spec);
  if (exact && compareVersions(exact, latest) === 0) return { status: 'current' };

  const base = exact ?? baseOf(spec);
  if (base && compareVersions(base, latest) > 0) return { status: 'ahead' };

  let change = exact ? 'patch' : 'pin';
  if (base) {
    if (latest.major > base.major) change = 'major';
    else if (latest.minor > base.minor) change = 'minor';
    else if (latest.patch > base.patch) change = 'patch';
  }
  return { status: 'update', change };
}

/** Peer ranges are usually deliberate. Only touch simple single-comparator ones. */
export function peerSkipReason(spec) {
  if (/\|\||[<>\s*]|(^|\.)[xX]($|\.)/.test(spec)) return 'complex peer range (edit by hand)';
  return null;
}
