import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from './lib.mjs';
import {
  parseSource, buildParents, resolveMode, loadDictionary, propName, applyRuntimePatches,
  collectRuntimeComparedStrings, collectComparedLiterals, collectDisplayTranslatedStrings,
  collectFunctionalStrings, REVIEWED_COMPARISONS
} from './core.mjs';

/*
 * Safety net for the translation.
 *
 * The generated bundle must be structurally identical to the pristine bundle:
 *   - the same nodes in the same order,
 *   - every string literal that drives behaviour (switch label, comparison
 *     operand, object key, Map key, functional property) untouched,
 *   - every changed literal a dictionary hit in a display position,
 *   - every changed template text a dictionary hit as well.
 *
 * Any deviation aborts with a non zero exit code.
 */
const cfg = loadConfig();
const dict = loadDictionary();

const RUNTIME_START = '/*__AGY_ZH_RUNTIME_START__*/';
const RUNTIME_END = '/*__AGY_ZH_RUNTIME_END__*/';

const srcPath = path.join(cfg.sourceDir, 'main.js');
const outPath = path.join(cfg.webBundleDir, 'main.js');
if (!fs.existsSync(srcPath)) { console.error('Missing pristine bundle:', srcPath); process.exit(2); }
if (!fs.existsSync(outPath)) { console.error('Missing translated bundle:', outPath); process.exit(2); }

const srcCode = fs.readFileSync(srcPath, 'utf8');
let outCode = fs.readFileSync(outPath, 'utf8');

const start = outCode.indexOf(RUNTIME_START);
const end = outCode.indexOf(RUNTIME_END);
if (start !== -1 && end !== -1) {
  outCode = outCode.slice(0, start) + outCode.slice(end + RUNTIME_END.length);
} else {
  console.error('Runtime marker missing in the generated bundle.');
  process.exit(3);
}

const srcAst = parseSource(applyRuntimePatches(srcCode).code);
const outAst = parseSource(outCode);
const srcParents = buildParents(srcAst);
const guarded = collectRuntimeComparedStrings(srcAst, srcParents);
const srcFunctional = collectFunctionalStrings(srcAst, srcParents);
const compared = collectComparedLiterals(srcAst, srcParents);
const displayTranslated = collectDisplayTranslatedStrings(srcAst, srcParents, dict, srcFunctional);

const HAS_CJK = /[\u2e80-\u9fff\uff00-\uffef]/;

function children(node) {
  const out = [];
  for (const k of Object.keys(node)) {
    if (k === 'start' || k === 'end' || k === 'loc') continue;
    const v = node[k];
    if (Array.isArray(v)) {
      for (const item of v) if (item && typeof item === 'object' && item.type) out.push(item);
    } else if (v && typeof v === 'object' && v.type) {
      out.push(v);
    }
  }
  out.sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
  return out;
}

const templatePattern = node => node.quasis
  .map((q, i) => q.value.cooked + (i < node.expressions.length ? '${' + i + '}' : ''))
  .join('');

const stats = { compared: 0, translated: 0, unchanged: 0, functionalKept: 0, navLabels: 0, templates: 0 };
const problems = [];

function compareValue(s, o, where) {
  const src = s;
  const out = o;
  stats.compared++;

  if (!src || !out || src.type !== out.type) {
    problems.push('node type changed at ' + where + ': ' + (src && src.type) + ' -> ' + (out && out.type));
    return;
  }

  if (src.type === 'Literal' && typeof src.value === 'string') {
    if (src.value === out.value) {
      stats.unchanged++;
      const mode = resolveMode(src, srcParents);
      if (mode === 'functional') stats.functionalKept++;
      return;
    }
    const mode = resolveMode(src, srcParents);
    let zh = dict[src.value];
    if (mode === 'join' && !zh) zh = dict[src.value.trim()];
    if (mode === 'functional') {
      problems.push('functional string translated at ' + where + ': ' + JSON.stringify(src.value) +
        ' -> ' + JSON.stringify(out.value));
      return;
    }
    if (guarded.has(src)) {
      problems.push('runtime compared string translated at ' + where + ' (' + guarded.get(src) + '): ' +
        JSON.stringify(src.value) + ' -> ' + JSON.stringify(out.value));
      return;
    }
    if (compared.has(src) && displayTranslated.has(src.value) && !REVIEWED_COMPARISONS.has(src.value)) {
      problems.push('comparison operand translated at ' + where + ': ' + JSON.stringify(src.value) +
        ' -> ' + JSON.stringify(out.value) + ' (add it to REVIEWED_COMPARISONS after reviewing it)');
      return;
    }
    if (!zh || out.value.trim() !== zh.trim()) {
      problems.push('literal changed without dictionary match at ' + where + ': ' +
        JSON.stringify(src.value) + ' -> ' + JSON.stringify(out.value));
      return;
    }
    stats.translated++;
    return;
  }

  if (src.type === 'TemplateLiteral') {
    const se = src.expressions;
    const oe = out.expressions;
    if (se.length !== oe.length) {
      problems.push('template expression count changed at ' + where);
      return;
    }
    for (let i = 0; i < se.length; i++) compareValue(se[i], oe[i], where + '/expr' + i);
    const sp = templatePattern(src);
    const op = templatePattern(out);
    if (sp === op) return;
    const zh = dict[sp];
    if (zh && op === zh) { stats.templates++; return; }
    let ok = true;
    for (let i = 0; i < src.quasis.length && ok; i++) {
      const a = src.quasis[i].value.cooked;
      const b = out.quasis[i].value.cooked;
      if (a === b) continue;
      const key = a.trim();
      const hit = dict[key];
      if (!hit || b.trim() !== hit.trim()) {
        problems.push('template text changed without dictionary match at ' + where + ': ' +
          JSON.stringify(a) + ' -> ' + JSON.stringify(b));
        ok = false;
      }
    }
    if (ok) stats.templates++;
    return;
  }

  if (src.type === 'ObjectExpression') {
    const srcProps = src.properties.filter(p => p.type === 'Property');
    const outProps = out.properties.filter(p => p.type === 'Property');
    if (srcProps.some(p => p.computed)) {
      const sc = children(src);
      const oc = children(out);
      if (sc.length !== oc.length) {
        problems.push('child count changed at ' + where + ' (' + src.type + '): ' + sc.length + ' -> ' + oc.length);
        return;
      }
      for (let i = 0; i < sc.length; i++) compareValue(sc[i], oc[i], where + '/' + sc[i].type);
      return;
    }
    const outByKey = new Map();
    for (const p of outProps) outByKey.set((p.kind || 'init') + ':' + propName(p), p);
    for (const p of srcProps) {
      const key = propName(p);
      const mapKey = (p.kind || 'init') + ':' + key;
      const q = outByKey.get(mapKey);
      if (!q) {
        problems.push('property removed at ' + where + ': ' + mapKey);
        continue;
      }
      outByKey.delete(mapKey);
      if (p.key.type === 'Literal' && q.key.type === 'Literal' && p.key.value !== q.key.value) {
        problems.push('property key changed at ' + where + ': ' + p.key.value + ' -> ' + q.key.value);
        continue;
      }
      compareValue(p.value, q.value, where + '/(' + key + ')');
    }
    for (const [mapKey, p] of outByKey) {
      const key = mapKey.split(':').slice(1).join(':');
      const zh = p.value && p.value.type === 'Literal' ? p.value.value : '';
      if (key === 'label' && typeof zh === 'string' && HAS_CJK.test(zh)) {
        stats.navLabels++;
        continue;
      }
      problems.push('unexpected property added at ' + where + ': ' + mapKey);
    }
    return;
  }

  const sc = children(src);
  const oc = children(out);
  if (sc.length !== oc.length) {
    problems.push('child count changed at ' + where + ' (' + src.type + '): ' + sc.length + ' -> ' + oc.length);
    return;
  }
  for (let i = 0; i < sc.length; i++) compareValue(sc[i], oc[i], where + '/' + sc[i].type);
}

compareValue(srcAst, outAst, 'Program');

console.log('Verify: ' + cfg.webBundleDir);
console.log('  nodes compared     : ' + stats.compared);
console.log('  literals unchanged : ' + stats.unchanged + ' (functional: ' + stats.functionalKept + ')');
console.log('  literals translated: ' + stats.translated);
console.log('  navigation labels  : ' + stats.navLabels);
console.log('  template texts     : ' + stats.templates);
console.log('  runtime compares   : ' + guarded.size + ' guarded literals');
console.log('  compared operands  : ' + compared.size + ' (' + displayTranslated.size + ' strings are shown to the user)');
if (problems.length) {
  console.error('  PROBLEMS: ' + problems.length);
  for (const p of problems.slice(0, 40)) console.error('   - ' + p);
  process.exit(1);
}
console.log('  result: OK - no functional string was modified');
