import fs from 'node:fs';
import path from 'node:path';
import * as acorn from 'acorn';
import { loadConfig, ensureDir, copyDir, writeMeta, readMeta, ROOT } from './lib.mjs';
import {
  parseSource, buildParents, resolveMode, collectFunctionalStrings,
  pickTranslation, loadDictionary, applyRuntimePatches
} from './core.mjs';

/*
 * Builds the bundle served through --web_bundle_path.
 *
 * Translation happens at source level: the UI bundle's string literals are
 * replaced with their Chinese counterparts while the bundle is copied. The
 * application then renders Chinese natively - nothing touches the DOM at
 * runtime, so rendering behaviour can never be disturbed.
 *
 * The pristine bundle in <state>/source is never modified.
 */
const cfg = loadConfig();
const domMode = process.argv.includes('--dom');
const TICK = String.fromCharCode(96);
const RUNTIME_START = '/*__AGY_ZH_RUNTIME_START__*/';
const RUNTIME_END = '/*__AGY_ZH_RUNTIME_END__*/';

if (!fs.existsSync(cfg.sourceDir)) {
  console.error('No pristine bundle captured yet. Run: node scripts/capture.mjs');
  process.exit(1);
}

const dict = loadDictionary();
console.log('Dictionary entries:', Object.keys(dict).length);

const hasChinese = s => /[\u2e80-\u9fff\uff00-\uffef]/.test(s);

const escapeRaw = s => s
  .split('\\').join('\\\\')
  .split(TICK).join('\\' + TICK)
  .split('${').join('\\${');

function applyEditsWithin(code, edits, start, end) {
  const inner = edits
    .filter(e => e.start >= start && e.end <= end)
    .sort((a, b) => a.start - b.start);
  if (!inner.length) return code.slice(start, end);
  let out = code.slice(start, end);
  for (let i = inner.length - 1; i >= 0; i--) {
    const e = inner[i];
    out = out.slice(0, e.start - start) + e.replacement + out.slice(e.end - start);
  }
  return out;
}

function translateBundle(code, dictionary) {
  const ast = parseSource(code);
  const parents = buildParents(ast);
  const functionalValues = collectFunctionalStrings(ast, parents);

  const edits = [];
  const seen = new Set();
  const push = (start, end, replacement) => {
    const key = start + ':' + end;
    if (seen.has(key)) return;
    seen.add(key);
    edits.push({ start, end, replacement });
  };

  const propName = node => {
    if (!node || node.computed || !node.key) return null;
    if (node.key.type === 'Identifier') return node.key.name;
    if (node.key.type === 'Literal') return String(node.key.value);
    return null;
  };

  // ---------------------------------------------------------------- literals
  (function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (node.type === 'Literal' && typeof node.value === 'string') {
      const mode = resolveMode(node, parents);
      if (mode === 'join') {
        const key = node.value.trim();
        const zh = dictionary[key];
        if (zh && hasChinese(zh)) {
          const lead = node.value.match(/^\s*/)[0];
          const trail = node.value.match(/\s*$/)[0];
          push(node.start, node.end, JSON.stringify(lead + zh + trail));
        }
      } else {
        const zh = pickTranslation(mode, node.value, dictionary, functionalValues);
        if (zh) push(node.start, node.end, JSON.stringify(zh));
      }
    }
    for (const k of Object.keys(node)) {
      if (k === 'start' || k === 'end' || k === 'loc') continue;
      visit(node[k]);
    }
  })(ast);

  // -------------------------------------------------------- template literals
  let templateEdits = 0;
  (function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (node.type === 'TemplateLiteral') {
      const pattern = node.quasis
        .map((q, i) => q.value.cooked + (i < node.expressions.length ? '${' + i + '}' : ''))
        .join('');
      let rebuilt = null;
      if (Object.prototype.hasOwnProperty.call(dictionary, pattern)) {
        const zh = dictionary[pattern];
        if (zh && hasChinese(zh) && /\$\{\d+\}/.test(zh)) {
          const exprSrc = node.expressions.map(e => applyEditsWithin(code, edits, e.start, e.end));
          let last = 0;
          const chunks = [];
          const re = /\$\{(\d+)\}/g;
          let m;
          while ((m = re.exec(zh)) !== null) {
            const idx = Number(m[1]);
            if (idx >= exprSrc.length) { chunks.length = 0; break; }
            chunks.push(escapeRaw(zh.slice(last, m.index)));
            chunks.push('${' + exprSrc[idx] + '}');
            last = m.index + m[0].length;
          }
          if (chunks.length) {
            chunks.push(escapeRaw(zh.slice(last)));
            rebuilt = TICK + chunks.join('') + TICK;
          }
        }
      }
      if (!rebuilt) {
        const raws = [];
        let changed = false;
        node.quasis.forEach(q => {
          const raw = q.value.raw;
          const cooked = q.value.cooked;
          if (raw !== cooked) { raws.push(raw); return; }
          const trimmed = cooked.trim();
          const zh = trimmed ? dictionary[trimmed] : null;
          if (!zh || !hasChinese(zh)) { raws.push(raw); return; }
          const lead = cooked.match(/^\s*/)[0];
          const trail = cooked.match(/\s*$/)[0];
          const next = lead + zh + trail;
          if (next === cooked) { raws.push(raw); return; }
          raws.push(escapeRaw(next));
          changed = true;
        });
        if (changed) {
          const exprSrc = node.expressions.map(e => applyEditsWithin(code, edits, e.start, e.end));
          rebuilt = TICK + raws.map((r, i) => r + (i < exprSrc.length ? '${' + exprSrc[i] + '}' : '')).join('') + TICK;
        }
      }
      if (rebuilt) {
        push(node.start, node.end, rebuilt);
        templateEdits++;
      }
      return;
    }
    for (const k of Object.keys(node)) {
      if (k === 'start' || k === 'end' || k === 'loc') continue;
      visit(node[k]);
    }
  })(ast);

  // ------------------------------------------------------- navigation labels
  let navLabels = 0;
  (function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (node.type === 'ArrayExpression') {
      const entries = node.elements.filter(e => e && e.type === 'ObjectExpression');
      if (entries.length >= 3) {
        for (const entry of entries) {
          const props = entry.properties.filter(p => p.type === 'Property');
          const screenProp = props.find(p => propName(p) === 'screen');
          if (!screenProp || screenProp.value.type !== 'Literal') continue;
          const screen = String(screenProp.value.value);
          if (!Object.prototype.hasOwnProperty.call(dictionary, screen)) continue;
          const zh = dictionary[screen];
          if (!zh || !hasChinese(zh) || /[\u4e00-\u9fff]/.test(screen)) continue;
          const labelProp = props.find(p => propName(p) === 'label');
          if (labelProp && labelProp.value.type === 'Literal' && labelProp.value.value === screen) {
            // the label only mirrors the screen key, it is display text
            push(labelProp.value.start, labelProp.value.end, JSON.stringify(zh));
            navLabels++;
            continue;
          }
          if (labelProp) continue;
          push(screenProp.end, screenProp.end, ',label:' + JSON.stringify(zh));
          navLabels++;
        }
      }
    }
    for (const k of Object.keys(node)) {
      if (k === 'start' || k === 'end' || k === 'loc') continue;
      visit(node[k]);
    }
  })(ast);

  const sorted = edits.slice().sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const accepted = [];
  let cursor = -1;
  for (const ed of sorted) {
    if (ed.start < cursor) continue;
    accepted.push(ed);
    cursor = ed.end;
  }

  let result = code;
  for (let i = accepted.length - 1; i >= 0; i--) {
    const ed = accepted[i];
    result = result.slice(0, ed.start) + ed.replacement + result.slice(ed.end);
  }

  return { result, count: accepted.length, navLabels, templateEdits };
}

function buildRuntimePrefix(dictionary) {
  const entries = {};
  for (const [k, v] of Object.entries(dictionary)) {
    if (typeof v === 'string' && hasChinese(v)) entries[k] = v;
  }
  return RUNTIME_START + '\n' +
    'const __AGY_ZH_MAP__ = ' + JSON.stringify(entries) + ';\n' +
    'const __AGY_ZH_T__ = s => (typeof s === "string" && __AGY_ZH_MAP__[s]) ? __AGY_ZH_MAP__[s] : s;\n' +
    RUNTIME_END + '\n';
}

ensureDir(cfg.webBundleDir);
copyDir(cfg.sourceDir, cfg.webBundleDir);

const mainPath = path.join(cfg.webBundleDir, 'main.js');
const original = fs.readFileSync(path.join(cfg.sourceDir, 'main.js'), 'utf8');

if (domMode) {
  console.log('[dom mode] bundle left untouched, runtime translator injected (experimental)');
  const runtime = fs.readFileSync(path.join(ROOT, 'assets', 'antigravity-zh-cn.js'), 'utf8');
  const injected = 'window.__AGY_ZH_DICT__ = ' + JSON.stringify(dict) + ';\n' + runtime;
  fs.writeFileSync(path.join(cfg.webBundleDir, 'antigravity-zh-cn.js'), injected, 'utf8');
  const indexPath = path.join(cfg.webBundleDir, 'index.html');
  let index = fs.readFileSync(indexPath, 'utf8');
  if (!index.includes('antigravity-zh-cn.js')) {
    index = index.replace('</body>', '    <script src="/antigravity-zh-cn.js"></script>\n</body>');
    fs.writeFileSync(indexPath, index, 'utf8');
  }
} else {
  const patched = applyRuntimePatches(original);
  const { result, count, navLabels, templateEdits } = translateBundle(patched.code, dict);
  const final = buildRuntimePrefix(dict) + result;
  try {
    acorn.parse(final, { ecmaVersion: 'latest', sourceType: 'module' });
  } catch (e) {
    try {
      acorn.parse(final, { ecmaVersion: 'latest', sourceType: 'script' });
    } catch (e2) {
      console.error('Translation produced invalid JavaScript, aborting:', e2.message);
      process.exit(1);
    }
  }
  fs.writeFileSync(mainPath, final, 'utf8');
  console.log('Translated ' + count + ' expressions (' + navLabels + ' navigation labels, ' +
    templateEdits + ' template literals)');
  console.log('Runtime patches applied: ' + (patched.applied.join(', ') || 'none'));
  if (patched.missing.length) {
    console.log('Runtime patches not applied (bundle layout changed): ' + patched.missing.join(', '));
  }
}

fs.writeFileSync(path.join(cfg.webBundleDir, 'antigravity-zh-cn.json'), JSON.stringify(dict, null, 2), 'utf8');

const meta = readMeta(cfg) || {};
writeMeta(cfg, {
  ...meta,
  translated: true,
  translatedAt: new Date().toISOString(),
  dictionaryEntries: Object.keys(dict).length,
  webBundleDir: cfg.webBundleDir
});
console.log('Bundle written to', cfg.webBundleDir);
