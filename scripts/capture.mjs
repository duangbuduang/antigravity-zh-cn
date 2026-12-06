import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, ensureDir, writeMeta, readMeta } from './lib.mjs';

// Grabs the pristine web-UI bundle that the language server serves, so that
// translation always starts from an unmodified copy.
const cfg = loadConfig();
const force = process.argv.includes('--force');
const meta = readMeta(cfg);

if (meta && !force) {
  console.log('Already captured:', meta.sourceDir, '(version ' + meta.appVersion + ')');
  console.log('Use --force to re-capture.');
  process.exit(0);
}

function get(port, urlPath) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { host: '127.0.0.1', port, path: urlPath, method: 'GET', rejectUnauthorized: false },
      res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ body: Buffer.concat(chunks), type: res.headers['content-type'] || '' }));
      }
    );
    req.on('error', reject);
    req.setTimeout(60000, () => req.destroy(new Error('timeout')));
    req.end();
  });
}

async function main() {
  const discoveryDir = path.join(process.env.USERPROFILE || os.homedir(), '.gemini', 'antigravity', 'daemon');
  const files = fs.readdirSync(discoveryDir)
    .filter(f => /^hub_\d+\.json$/.test(f))
    .map(f => ({ f, t: fs.statSync(path.join(discoveryDir, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  if (!files.length) throw new Error('No language server discovery file found. Start Antigravity first.');
  const info = JSON.parse(fs.readFileSync(path.join(discoveryDir, files[0].f), 'utf8'));
  const port = info.httpsPort;
  console.log('Language server HTTPS port:', port);

  const indexRes = await get(port, '/index.html');
  const index = indexRes.body;
  ensureDir(cfg.sourceDir);
  fs.writeFileSync(path.join(cfg.sourceDir, 'index.html'), index);

  const refs = [];
  const refRe = /(?:src|href)="([^"]+)"/g;
  let m;
  while ((m = refRe.exec(index.toString('utf8'))) !== null) {
    const v = m[1];
    if (!v.startsWith('data:') && !v.startsWith('http')) refs.push('/' + v.replace(/^\//, ''));
  }

  const saved = [];
  for (const p of refs) {
    const r = await get(port, p);
    if (r.body.equals(index)) {
      console.log('  skipped (server fallback):', p);
      continue;
    }
    const name = p.replace(/^\//, '').replace(/[\\/]/g, '__');
    fs.writeFileSync(path.join(cfg.sourceDir, name), r.body);
    saved.push({ path: p, file: name, bytes: r.body.length });
    console.log('  captured', p, r.body.length, 'bytes');
  }

  writeMeta(cfg, {
    appVersion: info.lsVersion,
    capturedAt: new Date().toISOString(),
    sourceDir: cfg.sourceDir,
    files: saved
  });
  console.log('Saved pristine bundle to', cfg.sourceDir);
}

main().catch(err => {
  console.error('Capture failed:', err.message);
  process.exit(1);
});
