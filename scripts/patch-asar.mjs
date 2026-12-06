import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, ensureDir, writeMeta, readMeta, ROOT } from './lib.mjs';
import { readArchive, listFiles, readEntry, writeArchive } from './asar.mjs';

/*
 * Patches the Antigravity desktop app:
 *
 *   1. tells the language server to serve our translated web bundle
 *      (--web_bundle_path, an official command line switch)
 *   2. switches Electron/Chromium to the Simplified Chinese locale so the
 *      native menus and dialogs are Chinese too
 *   3. translates the app specific native menu entries
 */
const cfg = loadConfig();
const force = process.argv.includes('--force');
const meta = readMeta(cfg);

if (!fs.existsSync(cfg.asarPath)) {
  console.error('Antigravity app.asar not found:', cfg.asarPath);
  process.exit(1);
}

const state = meta || {};
if (state.patched && !force) {
  console.log('app.asar already patched at', state.patchedAt, '- use --force to re-apply.');
  process.exit(0);
}

const menuDict = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'dict', 'menu-zh.json'), 'utf8'));

const { header, base, fd } = readArchive(cfg.asarPath);
const files = listFiles(header);
const find = p => files.find(f => f.path === p);
if (!find('dist/languageServer.js')) {
  console.error('Unexpected app.asar layout: dist/languageServer.js missing.');
  process.exit(2);
}

const replacements = new Map();

// 1) point the language server at our translated web bundle
{
  const entry = find('dist/languageServer.js');
  let code = readEntry(fd, base, entry.entry).toString('utf8');
  const bundlePath = cfg.webBundleDir.replace(/\\/g, '\\\\');
  const flag = "'--web_bundle_path=" + bundlePath + "'";
  if (code.includes('--web_bundle_path')) {
    console.log('[1/3] --web_bundle_path already present');
  } else {
    const re = /('--enable_sidecars',)(\r?\n\s*\];)/;
    if (!re.test(code)) {
      console.error('Could not locate the language server argument list.');
      process.exit(3);
    }
    code = code.replace(re, (m, a, b) => a + '\n            ' + flag + ',' + b);
    console.log('[1/3] injected --web_bundle_path =', bundlePath);
  }
  replacements.set('dist/languageServer.js', Buffer.from(code, 'utf8'));
}

// 2) switch Electron/Chromium to the Simplified Chinese locale
{
  const entry = find('dist/main.js');
  if (!entry) {
    console.error('Unexpected app.asar layout: dist/main.js missing.');
    process.exit(4);
  }
  let code = readEntry(fd, base, entry.entry).toString('utf8');
  if (code.includes("appendSwitch('lang'")) {
    console.log('[2/3] locale switch already present');
  } else {
    const marker = 'const electron_1 = require("electron");';
    if (!code.includes(marker)) {
      console.error('Could not locate the electron import in dist/main.js');
      process.exit(5);
    }
    const injected = marker + "\ntry { electron_1.app.commandLine.appendSwitch('lang', '" + cfg.locale + "'); } catch (e) {}";
    code = code.replace(marker, injected);
    console.log('[2/3] Electron locale switch set to', cfg.locale);
  }
  replacements.set('dist/main.js', Buffer.from(code, 'utf8'));
}

// 3) translate the app specific native menu entries
{
  const entry = find('dist/menu.js');
  if (entry) {
    let code = readEntry(fd, base, entry.entry).toString('utf8');
    let hits = 0;
    for (const [en, zh] of Object.entries(menuDict)) {
      const needle = "label: '" + en.replace(/'/g, "\\'") + "'";
      if (code.includes(needle)) {
        code = code.split(needle).join("label: '" + zh + "'");
        hits++;
      }
    }
    replacements.set('dist/menu.js', Buffer.from(code, 'utf8'));
    console.log('[3/3] translated', hits, 'native menu labels');
  }
}

fs.closeSync(fd);

// keep one pristine copy of the archive per app version
const version = state.appVersion || 'unknown';
const backupDir = ensureDir(path.join(ROOT, cfg.backupDir || 'backups'));
const backupFile = path.join(backupDir, 'app.asar.' + version + '.orig');
if (!fs.existsSync(backupFile)) {
  fs.copyFileSync(cfg.asarPath, backupFile);
  console.log('Backup saved:', backupFile);
}

const tmp = cfg.asarPath + '.zh.tmp';
const res = writeArchive(cfg.asarPath, tmp, replacements);
function replaceArchive(tmpPath, target) {
  let lastError = null;
  for (let attempt = 0; attempt < 12; attempt++) {
    try {
      fs.renameSync(tmpPath, target);
      return true;
    } catch (err) {
      lastError = err;
      // Windows keeps the archive mapped for a moment; give AV and the OS a
      // short grace period before trying again.
      const wait = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
      wait(500);
    }
  }
  try {
    fs.copyFileSync(tmpPath, target);
    fs.rmSync(tmpPath, { force: true });
    return true;
  } catch (err) {
    lastError = err;
  }
  console.error('Could not replace app.asar:', lastError && lastError.message);
  console.error('Close Antigravity (all windows, including the tray icon) and run this script again.');
  return false;
}

if (!replaceArchive(tmp, cfg.asarPath)) {
  fs.rmSync(tmp, { force: true });
  process.exit(6);
}

// verify the patch really landed on disk
{
  const check = readArchive(cfg.asarPath);
  const lsEntry = listFiles(check.header).find(f => f.path === 'dist/languageServer.js');
  const lsCode = lsEntry ? readEntry(check.fd, check.base, lsEntry.entry).toString('utf8') : '';
  const mainEntry = listFiles(check.header).find(f => f.path === 'dist/main.js');
  const mainCode = mainEntry ? readEntry(check.fd, check.base, mainEntry.entry).toString('utf8') : '';
  fs.closeSync(check.fd);
  if (!lsCode.includes('--web_bundle_path')) {
    console.error('Verification failed: --web_bundle_path is not present in the patched archive.');
    process.exit(7);
  }
  if (!mainCode.includes("appendSwitch('lang'")) {
    console.error('Verification failed: the Electron locale switch is missing.');
    process.exit(8);
  }
  console.log('Verified: --web_bundle_path and the locale switch are on disk.');
}
console.log('Patched app.asar:', res.entries, 'entries,', res.bytes, 'bytes');

writeMeta(cfg, {
  ...state,
  patched: true,
  patchedAt: new Date().toISOString(),
  appVersion: version,
  webBundleDir: cfg.webBundleDir
});
console.log('\n[DONE] app.asar patched. Restart Antigravity to load the Chinese UI.');
