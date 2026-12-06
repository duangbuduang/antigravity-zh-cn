import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readArchive, listFiles, readEntry } from './asar.mjs';

/*
 * SessionStart hook.
 *
 * Checks whether the Antigravity install still carries the Chinese UI patch
 * and re-applies it when the app was updated in the meantime. Everything is
 * reported as a JSON object on stdout, as required by the hook contract.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

function emit(payload) {
  process.stdout.write(JSON.stringify(payload));
}

function config() {
  const raw = fs.readFileSync(path.join(root, 'config.json'), 'utf8');
  const cfg = JSON.parse(raw);
  const home = os.homedir();
  const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const stateRoot = cfg.stateDir.replace(/^%LOCALAPPDATA%/i, local);
  return {
    ...cfg,
    stateRoot,
    sourceDir: path.join(stateRoot, 'source'),
    webBundleDir: path.join(stateRoot, 'webbundle'),
    metaPath: path.join(stateRoot, 'meta.json'),
    asarPath: path.join(local, 'Programs', 'antigravity', 'resources', 'app.asar')
  };
}

function run(script, args = []) {
  return spawnSync(process.execPath, [path.join(root, 'scripts', script), ...args], {
    stdio: 'ignore',
    windowsHide: true
  });
}

try {
  const cfg = config();
  if (!fs.existsSync(cfg.asarPath)) {
    emit({ continue: true, systemMessage: '[antigravity-zh-cn] 未检测到 Antigravity 安装，跳过汉化检查。' });
    process.exit(0);
  }

  // the patch lives inside the archive entries, not in the archive header
  const archive = readArchive(cfg.asarPath);
  const files = listFiles(archive.header);
  const lsEntry = files.find(f => f.path === 'dist/languageServer.js');
  const mainEntry = files.find(f => f.path === 'dist/main.js');
  const lsCode = lsEntry ? readEntry(archive.fd, archive.base, lsEntry.entry).toString('utf8') : '';
  const mainCode = mainEntry ? readEntry(archive.fd, archive.base, mainEntry.entry).toString('utf8') : '';
  fs.closeSync(archive.fd);

  const patched = lsCode.includes('--web_bundle_path');
  const locale = mainCode.includes("appendSwitch('lang'");
  const bundleReady = fs.existsSync(path.join(cfg.webBundleDir, 'main.js'));

  if (patched && locale && bundleReady) {
    emit({ continue: true, systemMessage: '[antigravity-zh-cn] 汉化补丁已是最新，无需处理。' });
    process.exit(0);
  }

  const notes = [];
  if (!patched) notes.push('app.asar 尚未注入 --web_bundle_path');
  if (!locale) notes.push('Electron 界面语言未切换为 zh-CN');
  if (!bundleReady) notes.push('缺少已汉化的 UI 包');

  if (!fs.existsSync(cfg.sourceDir)) {
    run('capture.mjs');
  }
  run('translate.mjs');
  const verified = run('verify.mjs');
  if (verified.status !== 0) {
    emit({
      continue: true,
      systemMessage: '[antigravity-zh-cn] 自检发现生成结果未通过结构校验，已保留原版界面，请检查词典后重新运行 node scripts/translate.mjs && node scripts/verify.mjs。'
    });
    process.exit(0);
  }
  run('patch-asar.mjs', ['--force']);

  emit({
    continue: true,
    systemMessage: '[antigravity-zh-cn] 检测到汉化补丁失效（' + notes.join('；') + '），已自动重新应用，重启 Antigravity 后生效。'
  });
} catch (err) {
  emit({ continue: true, systemMessage: '[antigravity-zh-cn] 自检失败：' + err.message });
}
