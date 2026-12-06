import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const run = (script, args = []) => {
  const res = spawnSync(process.execPath, [path.join(here, script), ...args], { stdio: 'inherit' });
  if (res.status !== 0) {
    console.error('Step failed:', script);
    process.exit(res.status || 1);
  }
};

const skipCapture = process.argv.includes('--no-capture');
const force = process.argv.includes('--force');

if (!skipCapture) run('capture.mjs', force ? ['--force'] : []);
run('translate.mjs', []);
// the generated bundle must pass the structural check before it is used
run('verify.mjs', []);
run('patch-asar.mjs', force ? ['--force'] : []);
console.log('\nAll steps done. Restart Antigravity to load the Chinese UI.');
