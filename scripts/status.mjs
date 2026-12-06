import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, readMeta } from './lib.mjs';
import { readArchive, listFiles, readEntry } from './asar.mjs';
import { applyRuntimePatches } from './core.mjs';

const cfg = loadConfig();
const meta = readMeta(cfg) || {};

console.log('Antigravity install :', cfg.installRoot);
console.log('app.asar             :', fs.existsSync(cfg.asarPath) ? cfg.asarPath : 'MISSING');
console.log('Pristine bundle      :', fs.existsSync(cfg.sourceDir) ? cfg.sourceDir : 'not captured');
console.log('Served bundle        :', fs.existsSync(cfg.webBundleDir) ? cfg.webBundleDir : 'not built');
console.log('Patched              :', meta.patched ? 'yes (' + meta.patchedAt + ')' : 'no');
console.log('Bundle built         :', meta.translated ? 'yes (' + meta.translatedAt + ')' : 'no');
console.log('Dictionary entries   :', meta.dictionaryEntries ?? 'unknown');
if (meta.appVersion) console.log('App version          :', meta.appVersion);

// what is actually inside the patched archive
try {
  const archive = readArchive(cfg.asarPath);
  const files = listFiles(archive.header);
  const lsEntry = files.find(f => f.path === 'dist/languageServer.js');
  const mainEntry = files.find(f => f.path === 'dist/main.js');
  const lsCode = lsEntry ? readEntry(archive.fd, archive.base, lsEntry.entry).toString('utf8') : '';
  const mainCode = mainEntry ? readEntry(archive.fd, archive.base, mainEntry.entry).toString('utf8') : '';
  fs.closeSync(archive.fd);
  console.log('web_bundle_path flag :', lsCode.includes('--web_bundle_path') ? 'injected' : 'MISSING');
  console.log('Electron locale      :', mainCode.includes("appendSwitch('lang'") ? 'zh-CN' : 'MISSING');
} catch (err) {
  console.log('app.asar inspection  : failed (' + err.message + ')');
}

// runtime patches that cannot be expressed as a literal replacement
try {
  const src = fs.readFileSync(path.join(cfg.sourceDir, 'main.js'), 'utf8');
  const result = applyRuntimePatches(src);
  console.log('Runtime patches      :', result.applied.length + '/' + result.applied.length +
    (result.missing.length ? ' (missing: ' + result.missing.join(', ') + ')' : ' all applied'));
} catch (err) {
  console.log('Runtime patches      : not checked (' + err.message + ')');
}
