import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, ROOT } from './lib.mjs';
import { parseSource, buildParents, resolveMode, loadDictionary, collectFunctionalStrings } from './core.mjs';

/*
 * Dictionary coverage report.
 *
 * For every dictionary entry it reports how many occurrences of the English
 * string are still present in the generated bundle. Occurrences that survive
 * are usually functional keys (screen names, status ids) and must stay
 * English on purpose.
 */
const cfg = loadConfig();
const dict = loadDictionary();
const srcPath = path.join(cfg.sourceDir, 'main.js');
const outPath = path.join(cfg.webBundleDir, 'main.js');
const src = fs.readFileSync(srcPath, 'utf8');
let out = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : '';
const RUNTIME_START = '/*__AGY_ZH_RUNTIME_START__*/';
const RUNTIME_END = '/*__AGY_ZH_RUNTIME_END__*/';
const rs = out.indexOf(RUNTIME_START);
const re = out.indexOf(RUNTIME_END);
if (rs !== -1 && re !== -1) out = out.slice(0, rs) + out.slice(re + RUNTIME_END.length);

const ast = parseSource(src);
const parents = buildParents(ast);
const functional = collectFunctionalStrings(ast, parents);

const count = (hay, needle) => { let n = 0, i = 0; while ((i = hay.indexOf(needle, i)) !== -1) { n++; i += needle.length; } return n; };

const modeOf = new Map();
(function visit(node) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { node.forEach(visit); return; }
  if (node.type === 'Literal' && typeof node.value === 'string' && Object.prototype.hasOwnProperty.call(dict, node.value)) {
    const m = resolveMode(node, parents);
    modeOf.set(node.value, (modeOf.get(node.value) || new Set()).add(m));
  }
  for (const k of Object.keys(node)) {
    if (k === 'start' || k === 'end' || k === 'loc') continue;
    visit(node[k]);
  }
})(ast);

const rows = [];
for (const [en, zh] of Object.entries(dict)) {
  const lit = JSON.stringify(en);
  const cs = count(src, lit);
  if (!cs) continue;
  const co = count(out, lit);
  const modes = [...(modeOf.get(en) || new Set(['-']))].join(',');
  rows.push({ en, zh, cs, co, modes, left: cs - co });
}
const never = rows.filter(r => r.left === 0);
const partial = rows.filter(r => r.left > 0 && r.co > 0);
console.log('词典条目(出现在源码中): ' + rows.length);
console.log('完全未翻译: ' + never.length + '   部分未翻译(保留的功能性键): ' + partial.length);
console.log('');
console.log('=== 完全未翻译（按出现次数）===');
never.sort((a, b) => b.cs - a.cs).forEach(r => console.log(r.cs + '\t[' + r.modes + ']\t' + r.en + '  =>  ' + r.zh));
console.log('');
console.log('=== 部分未翻译（剩余英文出现位置，多为功能性键，保留）===');
partial.sort((a, b) => b.co - a.co).forEach(r => console.log(r.co + '/' + r.cs + '\t[' + r.modes + ']\t' + r.en));
