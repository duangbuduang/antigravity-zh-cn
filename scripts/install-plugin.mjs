import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/*
 * Installs this project as a native Antigravity plugin.
 *
 * Native plugins are any directory that contains plugin.json; the global
 * customization root is ~/.gemini/config, so the plugin is copied to
 * ~/.gemini/config/plugins/antigravity-zh-cn.
 *
 * The copy overwrites in place instead of deleting the target first: the
 * Antigravity app may hold a handle on files of the installed plugin, and a
 * delete would then fail with EPERM. Files that disappeared from the source
 * tree are pruned afterwards on a best effort basis.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const target = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'antigravity-zh-cn');

const INCLUDE = [
  'plugin.json',
  'hooks.json',
  'config.json',
  'package.json',
  'README.md',
  'LICENSE',
  'assets',
  'dict',
  'scripts',
  'skills',
  // the self heal hook runs translate.mjs / verify.mjs inside the plugin
  // directory, and those need the acorn parser - ship it along
  'node_modules'
];

const listFiles = (dir, base = '') => {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? base + '/' + entry.name : entry.name;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(abs, rel));
    else out.push(rel);
  }
  return out;
};

fs.mkdirSync(target, { recursive: true });
let copied = 0;
for (const item of INCLUDE) {
  const src = path.join(root, item);
  if (!fs.existsSync(src)) continue;
  const dst = path.join(target, item);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.cpSync(src, dst, { recursive: true, force: true, errorOnExist: false });
  copied++;
}

// prune files that no longer exist in the source tree (best effort)
let pruned = 0;
for (const item of INCLUDE) {
  const src = path.join(root, item);
  const dst = path.join(target, item);
  if (!fs.existsSync(src) || !fs.existsSync(dst)) continue;
  const stat = fs.statSync(dst);
  if (!stat.isDirectory()) continue;
  const wanted = new Set(listFiles(src));
  for (const rel of listFiles(dst)) {
    if (wanted.has(rel)) continue;
    try {
      fs.unlinkSync(path.join(dst, rel));
      pruned++;
    } catch {
      // file is held by the running app, keep the stale copy
    }
  }
}

console.log('Plugin installed to', target, '(' + copied + ' entries, ' + pruned + ' stale files pruned)');
console.log('Enable it with: agy plugin enable antigravity-zh-cn');
