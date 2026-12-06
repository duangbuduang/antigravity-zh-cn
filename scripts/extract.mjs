import fs from 'node:fs';
import path from 'node:path';
import * as acorn from 'acorn';
import { loadConfig, ensureDir, ROOT } from './lib.mjs';

const cfg = loadConfig();
const OUT_DIR = path.join(ROOT, 'extracted');
ensureDir(OUT_DIR);

const srcFile = process.argv[2] || path.join(cfg.sourceDir, 'main.js');
if (!fs.existsSync(srcFile)) {
  console.error('Bundle not found:', srcFile, '- run capture first.');
  process.exit(1);
}
console.log('parsing', srcFile, fs.statSync(srcFile).size, 'bytes');

const code = fs.readFileSync(srcFile, 'utf8');
let ast;
try {
  ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
} catch (e) {
  console.log('module parse failed, retrying as script:', e.message);
  ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script' });
}

const UI_PROP_KEYS = new Set([
  'label', 'description', 'title', 'subtitle', 'placeholder', 'tooltip',
  'heading', 'header', 'footer', 'text', 'message', 'children',
  'confirmLabel', 'cancelLabel', 'emptyMessage', 'helperText',
  'errorMessage', 'warningMessage', 'aria-label', 'buttonText', 'ctaText',
  'shortcutLabel', 'actionLabel', 'badgeLabel', 'groupLabel', 'sectionTitle'
]);

const IGNORE_RE = /^(https?:\/\/|wss?:\/\/|vscode:|antigravity:|file:\/\/|data:|\/)/;
const CSS_RE = /^(text-|bg-|flex|grid|w-|h-|p-|px-|py-|m-|mx-|my-|gap-|border-|rounded-|hover:|dark:|absolute|relative|items-|justify-)/;

function isLikelyUiText(s) {
  if (typeof s !== 'string') return false;
  const t = s.trim();
  if (t.length < 2 || t.length > 400) return false;
  if (!/[A-Za-z]/.test(t)) return false;
  if (IGNORE_RE.test(t)) return false;
  if (CSS_RE.test(t)) return false;
  if (/^[a-z0-9_.\-\/]+$/.test(t) && !/[A-Z]/.test(t)) return false;
  if (!/\s/.test(t) && t.length < 12) return false;   // single words need explicit opt-in
  if (/[\u4e00-\u9fff]/.test(t)) return false;       // already translated
  return true;
}

const literals = new Map();
const templates = new Map();

function record(text, ctx) {
  if (!isLikelyUiText(text)) return;
  if (!literals.has(text)) literals.set(text, { count: 0, contexts: new Set() });
  const e = literals.get(text);
  e.count++;
  e.contexts.add(ctx);
}

function recordTpl(pattern, ctx) {
  if (!templates.has(pattern)) templates.set(pattern, { count: 0, contexts: new Set() });
  const e = templates.get(pattern);
  e.count++;
  e.contexts.add(ctx);
}

function walk(node, ctx) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) walk(item, ctx);
    return;
  }
  if (node.type === 'Property' && !node.computed) {
    const key = node.key.type === 'Identifier' ? node.key.name
      : (node.key.type === 'Literal' ? String(node.key.value) : null);
    if (key && UI_PROP_KEYS.has(key) && node.value) {
      if (node.value.type === 'Literal' && typeof node.value.value === 'string') {
        record(node.value.value, 'prop:' + key);
      } else if (node.value.type === 'TemplateLiteral') {
        const pat = node.value.quasis.map((q, i) => q.value.cooked + (i < node.value.expressions.length ? '${' + i + '}' : '')).join('');
        recordTpl(pat, 'prop:' + key);
      } else if (node.value.type === 'ConditionalExpression') {
        walk(node.value.consequent, 'prop:' + key);
        walk(node.value.alternate, 'prop:' + key);
      }
    }
  }
  if (node.type === 'Literal' && typeof node.value === 'string' && ctx === 'bare') {
    record(node.value, 'bare');
  }
  if (node.type === 'TemplateLiteral' && ctx === 'bare') {
    const pat = node.quasis.map((q, i) => q.value.cooked + (i < node.expressions.length ? '${' + i + '}' : '')).join('');
    recordTpl(pat, 'bare');
  }
  for (const k of Object.keys(node)) {
    if (k === 'start' || k === 'end' || k === 'loc') continue;
    walk(node[k], 'bare');
  }
}

walk(ast, 'bare');

const out = {
  literals: [...literals.entries()]
    .map(([text, info]) => ({ text, count: info.count, contexts: [...info.contexts] }))
    .sort((a, b) => b.count - a.count),
  templates: [...templates.entries()]
    .map(([pattern, info]) => ({ pattern, count: info.count, contexts: [...info.contexts] }))
    .sort((a, b) => b.count - a.count)
};

fs.writeFileSync(path.join(OUT_DIR, 'app-ui-strings.json'), JSON.stringify(out, null, 2), 'utf8');
console.log('literals:', out.literals.length, ' templates:', out.templates.length);

// coverage against the dictionary shipped by the previous project
const dictPath = path.join(process.cwd(), 'dict', 'jetski-main-zh.json');
if (fs.existsSync(dictPath)) {
  const dict = JSON.parse(fs.readFileSync(dictPath, 'utf8'));
  const known = new Set([
    ...Object.keys(dict.literals || {}),
    ...Object.keys(dict.sections || {}),
    ...Object.keys(dict.screens || {})
  ]);
  const hit = out.literals.filter(l => known.has(l.text)).length;
  console.log('dictionary coverage: ' + hit + '/' + out.literals.length +
    ' (' + (100 * hit / out.literals.length).toFixed(1) + '%)');
  const missing = out.literals.filter(l => !known.has(l.text));
  fs.writeFileSync(path.join(OUT_DIR, 'app-untranslated.json'), JSON.stringify(missing, null, 2), 'utf8');
  console.log('untranslated candidates written to extracted/app-untranslated.json');
}
