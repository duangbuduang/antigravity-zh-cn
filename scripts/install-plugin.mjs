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
  'node_modules'
];

fs.mkdirSync(target, { recursive: true });
let copied = 0;
for (const item of INCLUDE) {
  const src = path.join(root, item);
  if (!fs.existsSync(src)) continue;
  const dst = path.join(target, item);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.cpSync(src, dst, { recursive: true });
  copied++;
}
console.log('Plugin installed to', target, '(' + copied + ' entries)');
console.log('Enable it with: agy plugin enable antigravity-zh-cn');
