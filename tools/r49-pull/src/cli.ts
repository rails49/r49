#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { run } from './run.ts';

/** The GitHub user `gh` is signed in as. */
async function handle(): Promise<string> {
  return execFileSync('gh', ['api', 'user', '--jq', '.login'], { encoding: 'utf8' }).trim();
}

run(process.argv.slice(2), {
  cwd: process.cwd(),
  handle,
  out: text => process.stdout.write(text),
  err: text => process.stderr.write(text),
}).then(
  code => {
    process.exitCode = code;
  },
  err => {
    // Exit 2, never 1: this is the tool failing, not the merge refusing an image.
    process.stderr.write(`r49-pull failed: ${err?.stack ?? err}\n`);
    process.exitCode = 2;
  },
);
