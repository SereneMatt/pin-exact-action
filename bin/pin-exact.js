#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { run } from '../src/update/run.js';

const exec = (cmd, args, cwd) =>
  new Promise((resolve) => {
    const onError = (e) => {
      console.error(`pin-exact: could not run ${cmd}: ${e.message}`);
      resolve(-1);
    };
    const child =
      process.platform === 'win32'
        ? spawn([cmd, ...args].join(' '), { cwd, stdio: 'inherit', shell: true })
        : spawn(cmd, args, { cwd, stdio: 'inherit' });
    child.on('error', onError);
    child.on('close', (code) => resolve(code ?? 1));
  });

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

process.exitCode = await run(process.argv.slice(2), {
  cwd: process.cwd(),
  env: process.env,
  homedir: homedir(),
  version: pkg.version,
  fetch: (url, init) => fetch(url, init),
  exec,
  out: (line) => console.log(line),
  err: (line) => console.error(line),
});
