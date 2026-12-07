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

// marker written by translate.mjs into every generated bundle
const ZH_MARKER = '__AGY_ZH_RUNTIME_START__';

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
  // The server injects its runtime config into the served index.html. The
  // pristine source must not contain it, the server adds it again when it
  // serves the bundle.
  const indexText = index.toString('utf8')
    .replace(/<script>window\.__APP_CONFIG__[\s\S]*?<\/script>\s*/g, '');
  fs.writeFileSync(path.join(cfg.sourceDir, 'index.html'), indexText, 'utf8');

  const refs = [];
  const refRe = /(?:src|href)="([^"]+)"/g;
  let m;
  while ((m = refRe.exec(index.toString('utf8'))) !== null) {
    const v = m[1];
    if (!v.startsWith('data:') && !v.startsWith('http')) refs.push('/' + v.replace(/^\//, ''));
  }

  // fetch everything first, validate, and only then write to disk
  const fetched = [];
  for (const p of refs) {
    const r = await get(port, p);
    if (r.body.equals(index)) {
      console.log('  skipped (server fallback):', p);
      continue;
    }
    // The language server serves whatever bundle the app was started with.
    // When the app already runs the translated bundle, capturing it would
    // overwrite the pristine source with an already translated one.
    if (r.body.includes(Buffer.from(ZH_MARKER, 'utf8'))) {
      throw new Error(
        'The running Antigravity already serves the translated bundle (' + p +
        ' contains ' + ZH_MARKER + '). Capturing now would replace the pristine ' +
        'source with a translated one. Restore the original first ' +
        '(node scripts/restore.mjs), then start Antigravity again and capture.'
      );
    }
    fetched.push({ path: p, body: r.body });
  }

  const saved = [];
  for (const f of fetched) {
    const name = f.path.replace(/^\//, '').replace(/[\\/]/g, '__');
    fs.writeFileSync(path.join(cfg.sourceDir, name), f.body);
    saved.push({ path: f.path, file: name, bytes: f.body.length });
    console.log('  captured', f.path, f.body.length, 'bytes');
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
