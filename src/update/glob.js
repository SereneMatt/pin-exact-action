function globToRegExp(pattern) {
  let src = '';
  for (const ch of pattern) {
    if (ch === '*') src += '.*';
    else if (ch === '?') src += '.';
    else src += ch.replace(/[.+^$(){}|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + src + '$');
}

export function matchesAny(name, patterns) {
  return patterns.some((p) => globToRegExp(p).test(name));
}

/** include empty = everything; exclude always wins. */
export function passesFilters(name, include, exclude) {
  if (include.length > 0 && !matchesAny(name, include)) return false;
  return !matchesAny(name, exclude);
}
