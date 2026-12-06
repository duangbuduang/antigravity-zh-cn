import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, ensureDir } from './lib.mjs';

const cfg = loadConfig();
const backupDir = path.join(ROOT, cfg.backupDir || 'backups');
let restored = 0;

if (fs.existsSync(cfg.asarPath)) {
  const candidates = fs.readdirSync(backupDir)
    .filter(f => f.startsWith('app.asar.') && f.endsWith('.orig'))
    .map(f => path.join(backupDir, f))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  if (candidates.length) {
    fs.copyFileSync(candidates[0], cfg.asarPath);
    console.log('Restored app.asar from', candidates[0]);
    restored++;
  } else {
    console.log('No app.asar backup found in', backupDir);
  }
} else {
  console.log('app.asar not present (Antigravity not installed at', cfg.installRoot + ')');
}

console.log('\n[DONE] ' + (restored ? 'Original app.asar restored. Restart Antigravity.' : 'Nothing to restore.'));
