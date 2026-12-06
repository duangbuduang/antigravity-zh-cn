import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as acorn from 'acorn';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const APP = config.ideAppPath;
const DRY_RUN = process.argv.includes('--dry-run');

const UI_PROP_KEYS = new Set([
  'label', 'description', 'title', 'subtitle', 'placeholder', 'tooltip',
  'heading', 'header', 'footer', 'text', 'message', 'children',
  'confirmLabel', 'cancelLabel', 'emptyMessage', 'helperText',
  'errorMessage', 'warningMessage', 'aria-label', 'buttonText', 'ctaText'
]);

const UI_CALL_METHODS = new Set([
  'showInformationMessage', 'showWarningMessage', 'showErrorMessage',
  'setStatusBarMessage', 'showQuickPick', 'showInputBox', 'withProgress'
]);

// Short or ambiguous English words that must ONLY be replaced in explicit UI display properties
// (never in general ReturnStatement / ArrayExpression heuristics).
const STRICT_UI_ONLY_KEYS = new Set([
  'Default', 'Auto', 'Disabled', 'Ready', 'Pending', 'Error', 'Stop', 'Open', 'Close',
  'Save', 'Edit', 'Add', 'Remove', 'Cancel', 'Confirm', 'Delete', 'Copy', 'Paste', 'Cut',
  'Back', 'Forward', 'Next', 'Previous', 'Refresh', 'Restart', 'Start', 'Pause', 'Play',
  'Search', 'Filter', 'Clear', 'Apply', 'Reset', 'Done', 'Skip', 'Retry', 'Show', 'Hide',
  'Expand', 'View', 'Review', 'Approve', 'Reject', 'Accept', 'Decline', 'Allow', 'Deny',
  'Custom', 'Other', 'Local', 'Plan', 'Model', 'Usage', 'Sound', 'Quota', 'Tab', 'App',
  'General', 'Account', 'Browser', 'Developer', 'Editor', 'Appearance', 'Notifications',
  'Models', 'Customizations', 'Execution', 'Suggestions', 'Navigation', 'Context', 'Advanced',
  'Updater', 'Terminal', 'Files', 'Commands', 'Plugins', 'Skills', 'Rules', 'Hooks', 'Apps',
  'Overview', 'Events', 'Schedule', 'Frequency', 'Source', 'Actions', 'Options', 'Version',
  'Nickname', 'Email', 'Upgrade', 'Manage', 'Create', 'Replace', 'Rename', 'Pin', 'Unpin',
  'Fork', 'Split', 'Share', 'Archive', 'Restore', 'Undo', 'Narrow', 'Wide', 'Fill', 'Fast',
  'Slow', 'Turbo', 'Loading', 'Copied', 'Saved', 'Idle', 'Running', 'Starting', 'Stopped',
  'Enable', 'Disable', 'Configure', 'Authenticate', 'Disconnect', 'Reconnect', 'Download',
  'Submit', 'Blocked', 'Excluded', 'Scheduled', 'Archived', 'Modified', 'Deleted', 'Renamed',
  'Uncommitted', 'Discard', 'Worktree', 'Environment', 'Workspace', 'Workspaces', 'Projects',
  'Project', 'Conversations', 'Conversation', 'Settings', 'Automations', 'Extensions',
  'Subagents', 'Goals', 'Documents', 'Artifacts', 'Links', 'Uploads', 'Shortcuts', 'Planning',
  'Automation', 'History', 'Labs', 'Marketplace', 'Recommended', 'Global', 'Europe',
  'United States', 'Change', 'Browse', 'Validate', 'Hourly', 'Daily', 'Weekly', 'Display'
]);

function readProductVersion() {
  const prod = JSON.parse(fs.readFileSync(path.join(APP, 'product.json'), 'utf8'));
  return prod.ideVersion || 'unknown';
}

function getBackupDir(version) {
  return path.join(ROOT, config.backupDir || 'backups', version);
}

function ensureBackup(relPath, backupRoot) {
  const src = path.join(APP, relPath);
  const dst = path.join(backupRoot, relPath);
  if (!fs.existsSync(dst)) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    console.log(`[Backup] Saved original: ${relPath}`);
  }
  return dst;
}

function findClpMessageFiles() {
  const appData = process.env.APPDATA;
  if (!appData) return [];
  const clpRoot = path.join(appData, 'Antigravity IDE', 'clp');
  if (!fs.existsSync(clpRoot)) return [];
  const results = [];
  for (const entry of fs.readdirSync(clpRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.endsWith('.zh-cn')) continue;
    const zhDir = path.join(clpRoot, entry.name);
    for (const sub of fs.readdirSync(zhDir, { withFileTypes: true })) {
      if (!sub.isDirectory()) continue;
      const candidate = path.join(zhDir, sub.name, 'nls.messages.json');
      if (fs.existsSync(candidate)) results.push(candidate);
    }
  }
  return results;
}

function patchNls(backupRoot, nlsDict) {
  const keysArr = JSON.parse(fs.readFileSync(path.join(APP, 'out', 'nls.keys.json'), 'utf8'));
  const origPath = ensureBackup(path.join('out', 'nls.messages.json'), backupRoot);
  const msgs = JSON.parse(fs.readFileSync(origPath, 'utf8'));

  const indexReplacements = new Map();
  let idx = 0;
  for (const [mod, ks] of keysArr) {
    const modDict = nlsDict[mod];
    for (const k of ks) {
      if (modDict && typeof modDict[k] === 'string') {
        indexReplacements.set(idx, { en: msgs[idx], zh: modDict[k] });
        msgs[idx] = modDict[k];
      }
      idx++;
    }
  }

  const outText = JSON.stringify(msgs);
  JSON.parse(outText);
  if (!DRY_RUN) {
    fs.writeFileSync(path.join(APP, 'out', 'nls.messages.json'), outText, 'utf8');
  }

  let clpPatched = 0;
  for (const clpFile of findClpMessageFiles()) {
    const subHash = path.basename(path.dirname(clpFile));
    const zhHashDir = path.basename(path.dirname(path.dirname(clpFile)));
    const clpBackup = path.join(backupRoot, 'clp', zhHashDir, subHash, 'nls.messages.json');
    if (!fs.existsSync(clpBackup)) {
      fs.mkdirSync(path.dirname(clpBackup), { recursive: true });
      fs.copyFileSync(clpFile, clpBackup);
    }
    const clpMsgs = JSON.parse(fs.readFileSync(clpBackup, 'utf8'));
    if (Array.isArray(clpMsgs) && clpMsgs.length === msgs.length) {
      for (const [i, rep] of indexReplacements.entries()) {
        // Only fill if clp currently holds the untranslated English string (preserve ms-ceintl entries)
        if (clpMsgs[i] === rep.en) {
          clpMsgs[i] = rep.zh;
        }
      }
      const clpOut = JSON.stringify(clpMsgs);
      JSON.parse(clpOut);
      if (!DRY_RUN) fs.writeFileSync(clpFile, clpOut, 'utf8');
      clpPatched++;
    }
  }

  console.log(`[Layer 1 - NLS] Translated ${indexReplacements.size} entries (clp caches updated: ${clpPatched})`);
}

function patchAgyPackageJson(backupRoot, pkgDict) {
  const rel = path.join('extensions', 'agy', 'package.json');
  const origPath = ensureBackup(rel, backupRoot);
  const pkg = JSON.parse(fs.readFileSync(origPath, 'utf8'));
  let hits = 0;

  const tr = val => {
    if (typeof val === 'string' && Object.prototype.hasOwnProperty.call(pkgDict, val)) {
      hits++;
      return pkgDict[val];
    }
    return val;
  };

  pkg.displayName = tr(pkg.displayName);
  pkg.description = tr(pkg.description);
  const c = pkg.contributes || {};
  for (const ed of c.customEditors || []) ed.displayName = tr(ed.displayName);
  for (const arr of Object.values(c.views || {})) {
    for (const v of arr) v.name = tr(v.name);
  }
  for (const arr of Object.values(c.viewsContainers || {})) {
    for (const v of arr) v.title = tr(v.title);
  }
  for (const cmd of c.commands || []) {
    cmd.title = tr(cmd.title);
    cmd.category = tr(cmd.category);
  }
  for (const sub of c.submenus || []) sub.label = tr(sub.label);
  if (c.configuration) {
    c.configuration.title = tr(c.configuration.title);
    for (const prop of Object.values(c.configuration.properties || {})) {
      prop.description = tr(prop.description);
      if (prop.markdownDeprecationMessage) prop.markdownDeprecationMessage = tr(prop.markdownDeprecationMessage);
      if (Array.isArray(prop.enumDescriptions)) {
        prop.enumDescriptions = prop.enumDescriptions.map(tr);
      }
    }
  }

  const outText = JSON.stringify(pkg);
  JSON.parse(outText);
  if (!DRY_RUN) {
    fs.writeFileSync(path.join(APP, rel), outText, 'utf8');
  }
  console.log(`[Layer 2a - agy/package.json] Translated ${hits} fields`);
}

function renderTemplateReplacement(code, tplNode, zhPattern) {
  // Verify placeholder indices ${0}, ${1}, ... are within bounds
  const exprCount = tplNode.expressions.length;
  const exprSources = tplNode.expressions.map(e => code.slice(e.start, e.end));
  const chunks = [];
  let last = 0;
  const re = /\$\{(\d+)\}/g;
  let m;
  while ((m = re.exec(zhPattern)) !== null) {
    const idx = Number(m[1]);
    if (idx < 0 || idx >= exprCount) return null;
    chunks.push(escapeTplRaw(zhPattern.slice(last, m.index)));
    chunks.push('${' + exprSources[idx] + '}');
    last = m.index + m[0].length;
  }
  chunks.push(escapeTplRaw(zhPattern.slice(last)));
  return '`' + chunks.join('') + '`';
}

function escapeTplRaw(s) {
  return s
    .replace(/\\/g, '\\\\')
    .replace(/`/g, '\\`')
    .replace(/\$\{/g, '\\${');
}

function applyEditsSafely(code, edits) {
  // Sort by start ascending, filter out overlapping edits (keep earlier/outer or non-overlapping)
  const sorted = [...edits].sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const accepted = [];
  let cursor = -1;
  for (const ed of sorted) {
    if (ed.start < cursor) continue;
    accepted.push(ed);
    cursor = ed.end;
  }
  // Apply from end to start
  let result = code;
  for (let i = accepted.length - 1; i >= 0; i--) {
    const ed = accepted[i];
    result = result.slice(0, ed.start) + ed.replacement + result.slice(ed.end);
  }
  return { result, count: accepted.length };
}

function patchAgyExtensionJs(backupRoot, agyDict) {
  const rel = path.join('extensions', 'agy', 'dist', 'extension.js');
  const origPath = ensureBackup(rel, backupRoot);
  const code = fs.readFileSync(origPath, 'utf8');
  const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script' });
  const edits = [];

  function checkExpr(expr) {
    if (!expr) return;
    if (expr.type === 'Literal' && typeof expr.value === 'string') {
      const zh = agyDict.extensionLiterals[expr.value];
      if (zh) edits.push({ start: expr.start, end: expr.end, replacement: JSON.stringify(zh) });
    } else if (expr.type === 'TemplateLiteral') {
      const pattern = expr.quasis.map((q, i) => q.value.cooked + (i < expr.expressions.length ? '${' + i + '}' : '')).join('');
      const zhPat = agyDict.extensionTemplates[pattern];
      if (zhPat) {
        const rep = renderTemplateReplacement(code, expr, zhPat);
        if (rep) edits.push({ start: expr.start, end: expr.end, replacement: rep });
      }
    }
  }

  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && !node.callee.computed) {
      const m = node.callee.property.name;
      if (UI_CALL_METHODS.has(m)) {
        for (const arg of node.arguments) checkExpr(arg);
      }
    }
    for (const k of Object.keys(node)) {
      if (k !== 'start' && k !== 'end' && k !== 'loc') walk(node[k]);
    }
  }
  walk(ast);

  const { result, count } = applyEditsSafely(code, edits);
  acorn.parse(result, { ecmaVersion: 'latest', sourceType: 'script' });
  if (!DRY_RUN) {
    fs.writeFileSync(path.join(APP, rel), result, 'utf8');
  }
  console.log(`[Layer 2b - agy/extension.js] Patched ${count} AST expressions (syntax verified)`);
}

function patchJetskiMainJs(backupRoot, mainDict) {
  const rel = path.join('out', 'jetskiAgent', 'main.js');
  const origPath = ensureBackup(rel, backupRoot);
  const code = fs.readFileSync(origPath, 'utf8');
  const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module' });

  const edits = [];
  const litDict = mainDict.literals || {};
  const tplDict = mainDict.templates || {};
  let hookCount = 0;

  function addLitEdit(node, allowStrict) {
    if (node.type !== 'Literal' || typeof node.value !== 'string') return;
    const val = node.value;
    if (!Object.prototype.hasOwnProperty.call(litDict, val)) return;
    if (!allowStrict && STRICT_UI_ONLY_KEYS.has(val)) return;
    edits.push({ start: node.start, end: node.end, replacement: JSON.stringify(litDict[val]) });
  }

  function addTplEdit(node) {
    if (node.type !== 'TemplateLiteral') return;
    const pattern = node.quasis.map((q, i) => q.value.cooked + (i < node.expressions.length ? '${' + i + '}' : '')).join('');
    if (!Object.prototype.hasOwnProperty.call(tplDict, pattern)) return;
    const rep = renderTemplateReplacement(code, node, tplDict[pattern]);
    if (rep) edits.push({ start: node.start, end: node.end, replacement: rep });
  }

  function patchUiExpr(expr, allowStrict) {
    if (!expr) return;
    if (expr.type === 'Literal') {
      addLitEdit(expr, allowStrict);
    } else if (expr.type === 'TemplateLiteral') {
      addTplEdit(expr);
    } else if (expr.type === 'ConditionalExpression') {
      patchUiExpr(expr.consequent, allowStrict);
      patchUiExpr(expr.alternate, allowStrict);
    } else if (expr.type === 'LogicalExpression') {
      patchUiExpr(expr.left, allowStrict);
      patchUiExpr(expr.right, allowStrict);
    } else if (expr.type === 'ArrayExpression') {
      for (const el of expr.elements) patchUiExpr(el, allowStrict);
    } else if (expr.type === 'BinaryExpression' && expr.operator === '+') {
      patchUiExpr(expr.left, allowStrict);
      patchUiExpr(expr.right, allowStrict);
    }
  }

  function walk(node, inHpa, inUiResolver) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, inHpa, inUiResolver);
      return;
    }

    // 1. Protect Hpa (Settings sections map used as lookup keys)
    if (node.type === 'VariableDeclarator' && node.id?.type === 'Identifier') {
      if (node.id.name === 'Hpa') {
        return; // Never mutate Hpa keys/titles directly; ta() translates section titles at render time
      }
      // 2. Patch ppa = new Map([...]) for Settings screen tab labels (_q)
      if (node.id.name === 'ppa' && node.init?.type === 'NewExpression' && node.init.arguments[0]?.type === 'ArrayExpression') {
        const arrNode = node.init.arguments[0];
        const extraEntries = Object.entries(mainDict.screens || {})
          .map(([k, v]) => `[${JSON.stringify(k)},${JSON.stringify(v)}]`)
          .join(',');
        if (extraEntries) {
          edits.push({ start: arrNode.end - 1, end: arrNode.end - 1, replacement: ',' + extraEntries });
          hookCount++;
        }
        return;
      }
      // 3. Patch ta = ({title:e,...}) => { ... } so section titles translate cleanly at render time
      if (node.id.name === 'ta' && node.init?.type === 'ArrowFunctionExpression' && node.init.body?.type === 'BlockStatement') {
        const params = node.init.params[0];
        if (params?.type === 'ObjectPattern') {
          const titleProp = params.properties.find(p => p.type === 'Property' && p.key?.name === 'title');
          if (titleProp && titleProp.value?.type === 'Identifier') {
            const varName = titleProp.value.name;
            const mapJson = JSON.stringify(mainDict.sections || {});
            edits.push({
              start: node.init.body.start + 1,
              end: node.init.body.start + 1,
              replacement: `${varName}=(${mapJson})[${varName}]??${varName};`
            });
            hookCount++;
          }
        }
      }
      // 4. Patch Gq / Rct / lA (Settings definitions, Review options, Permission presets)
      if (['Gq', 'Rct', 'lA'].includes(node.id.name)) {
        walk(node.init, false, true);
        return;
      }
    }

    // 5. Patch mrn() (Terminal Command Auto Execution dropdown labels)
    if (node.type === 'FunctionDeclaration' && node.id?.name === 'mrn') {
      walk(node.body, false, true);
      return;
    }

    // 6. Explicit UI properties in React / component props
    if (node.type === 'Property' && !node.computed && !inHpa) {
      const key = node.key.type === 'Identifier'
        ? node.key.name
        : (node.key.type === 'Literal' ? String(node.key.value) : null);
      if (key && UI_PROP_KEYS.has(key)) {
        patchUiExpr(node.value, true);
      } else if (key && ['resolveOptionToString', 'resolveOptionToDescription', 'getLabel'].includes(key)) {
        walk(node.value, false, true);
        return;
      }
    }

    // 7. Inside known UI option resolvers (mrn, Gq option functions) or breadcrumb returns
    if (inUiResolver) {
      if (node.type === 'ReturnStatement' && node.argument) {
        patchUiExpr(node.argument, true);
      }
    } else if (node.type === 'ReturnStatement' && node.argument) {
      // Allow non-ambiguous full phrases in JSX/render returns and breadcrumb arrays
      if (node.argument.type === 'ArrayExpression' || node.argument.type === 'ConditionalExpression') {
        patchUiExpr(node.argument, false);
      }
    }

    // Also allow non-ambiguous UI phrases in standalone template literals inside JSX/render calls
    if (node.type === 'CallExpression' && node.callee?.type === 'Identifier' && node.callee.name === 'pe') {
      // pe(key, fallback) -> patch fallback if matched
      if (node.arguments[1]) patchUiExpr(node.arguments[1], false);
    }

    for (const k of Object.keys(node)) {
      if (k === 'start' || k === 'end' || k === 'loc') continue;
      walk(node[k], inHpa, inUiResolver);
    }
  }

  walk(ast, false, false);

  const { result, count } = applyEditsSafely(code, edits);
  acorn.parse(result, { ecmaVersion: 'latest', sourceType: 'module' });
  if (!DRY_RUN) {
    fs.writeFileSync(path.join(APP, rel), result, 'utf8');
  }
  console.log(`[Layer 3 - jetskiAgent/main.js] Applied ${count} AST edits (hooks: ${hookCount}, syntax verified)`);
}

function main() {
  const version = readProductVersion();
  const backupRoot = getBackupDir(version);
  console.log(`Target: ${APP} (ideVersion: ${version})${DRY_RUN ? ' [DRY-RUN]' : ''}`);
  console.log(`Backup dir: ${backupRoot}`);

  const nlsDict = JSON.parse(fs.readFileSync(path.join(ROOT, 'dict', 'nls-zh.json'), 'utf8'));
  const agyDict = JSON.parse(fs.readFileSync(path.join(ROOT, 'dict', 'agy-zh.json'), 'utf8'));
  const mainDict = JSON.parse(fs.readFileSync(path.join(ROOT, 'dict', 'jetski-main-zh.json'), 'utf8'));

  patchNls(backupRoot, nlsDict);
  patchAgyPackageJson(backupRoot, agyDict.package);
  patchAgyExtensionJs(backupRoot, agyDict);
  patchJetskiMainJs(backupRoot, mainDict);

  if (DRY_RUN) {
    console.log('\n[DRY-RUN] All syntax & JSON validations passed. No IDE files were modified.');
  } else {
    fs.writeFileSync(path.join(ROOT, 'patch-state.json'), JSON.stringify({
      ideVersion: version,
      appliedAt: new Date().toISOString(),
      backupRoot
    }, null, 2));
    console.log('\n[DONE] 汉化补丁已应用！请重启 Antigravity IDE（或按 Ctrl+Shift+P 执行 Reload Window）查看效果。');
  }
}

main();
