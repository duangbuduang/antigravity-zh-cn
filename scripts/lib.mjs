import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function loadConfig() {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  const home = os.homedir();
  const stateRoot = cfg.stateDir
    .replace(/^~(?=$|[\\/])/, home)
    .replace(/^%LOCALAPPDATA%/i, process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'));
  const installRoot = cfg.appInstallPath
    .replace(/^%LOCALAPPDATA%/i, process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'))
    .replace(/^%APPDATA%/i, process.env.APPDATA || path.join(home, 'AppData', 'Roaming'));
  return {
    ...cfg,
    stateRoot,
    sourceDir: path.join(stateRoot, 'source'),
    webBundleDir: path.join(stateRoot, 'webbundle'),
    metaPath: path.join(stateRoot, 'meta.json'),
    installRoot,
    asarPath: path.join(installRoot, 'resources', 'app.asar'),
  };
}

export function readMeta(cfg) {
  if (!fs.existsSync(cfg.metaPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(cfg.metaPath, 'utf8'));
  } catch {
    return null;
  }
}

export function writeMeta(cfg, meta) {
  fs.mkdirSync(cfg.stateRoot, { recursive: true });
  fs.writeFileSync(cfg.metaPath, JSON.stringify(meta, null, 2), 'utf8');
}

export function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
  return p;
}

export function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}
