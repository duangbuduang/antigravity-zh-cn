import fs from 'node:fs';
import path from 'node:path';
import * as acorn from 'acorn';
import { ROOT } from './lib.mjs';

/*
 * Shared translation core.
 *
 * Design rules
 * ------------
 * 1. Strings are classified by the POSITION they occupy in the AST, not by a
 *    global blacklist. A literal that drives routing (switch label, comparison
 *    operand, object key, Map key, functional property) is never rewritten.
 *    The same word shown to the user in a display property is rewritten.
 * 2. Only curated dictionary entries are ever replaced, and every replacement
 *    must contain Chinese characters.
 * 3. Ambiguous positions (array elements, returns, assignments) additionally
 *    require the string to look like display copy and to be absent from the
 *    set of functionally used strings in the bundle.
 */

export const COMPARISON_OPS = new Set(['===', '!==', '==', '!=']);

// Values of these properties are shown to the user.
export const DISPLAY_PROPS = new Set([
  'label', 'sidebarLabel', 'title', 'subtitle', 'description', 'placeholder',
  'tooltip', 'heading', 'header', 'footer', 'text', 'message',
  'confirmLabel', 'cancelLabel', 'emptyMessage', 'emptyMessageSingular',
  'emptyMessagePlural', 'helperText', 'errorMessage', 'warningMessage',
  'aria-label', 'buttonText', 'ctaText', 'actionLabel', 'badgeLabel',
  'groupLabel', 'sectionTitle', 'shortDescription', 'hint', 'displayName',
  'inputLabel', 'filterLabel', 'menuLabel', 'statusText', 'bodyText',
  'primaryLabel', 'secondaryLabel', 'tooltipText', 'placeholderText',
  'descriptionText', 'itemLabel', 'optionLabel', 'categoryLabel',
  'sidebarTitle', 'navLabel', 'emptyText', 'errorText', 'warningText',
  'successText', 'infoText', 'sideBarLabel', 'display_name',
  'summary', 'caption', 'sectionLabel', 'groupTitle', 'itemTitle',
  'buttonLabel', 'linkLabel', 'tooltipLabel', 'paneTitle', 'newTabLabel',
  'tagTitle', 'tagDescription', 'sectionHeader'
]);

// Values of these properties drive behaviour, routing or identifiers.
export const FUNCTIONAL_PROPS = new Set([
  'screen', 'targetScreen', 'id', 'kind', 'status', 'type', 'phase', 'code',
  'key', 'slug', 'name', 'value', 'role', 'severity', 'event', 'action',
  'command', 'variant', 'size', 'icon', 'color', 'mode', 'group', 'isActive',
  'source', 'target', 'field', 'tag', 'level', 'provider', 'model', 'repo',
  'path', 'url', 'pattern', 'test', 'expression', 'hash', 'cwd', 'dir',
  'glob', 'regex', 'mimeType', 'contentType', 'channel', 'screenId', 'parent'
]);

// Short display words that may be translated even though they contain no
// whitespace. Every entry here was reviewed by hand.
export const SHORT_DISPLAY = new Set([
  'Queue', 'Enter', 'need', 'needs'
]);

/*
 * Curated single word labels. They are translated even when the same word is
 * used as a routing key somewhere else in the bundle, because these
 * occurrences are display only: a button caption, a default argument of a
 * dialog, a section header. Key names such as Enter / Escape / Tab are
 * deliberately NOT listed, they are compared against keyboard events.
 */
export const DISPLAY_WORDS = new Set([
  'Add', 'Added', 'Applied', 'Back', 'Browse', 'Cancel', 'Close', 'Copy',
  'Create', 'Delete', 'Done', 'Edit', 'Enable', 'Export', 'Import', 'Install',
  'Installed', 'Move', 'New', 'Next', 'Open', 'Preview', 'Refresh', 'Remove',
  'Save', 'Search', 'Select', 'Send', 'Share', 'Skip', 'Start', 'Stop',
  'Submit', 'Update', 'Upload', 'Loading...', 'Working...', 'Creating...',
  'Adding...', 'Removing...', 'Enabling...', 'Disabling...', 'Installing...',
  'Saving...'
]);

export const isPhrase = s => /\s/.test(s);
export const isLong = s => s.length >= 8;
export const isCapitalisedWord = s => /^[A-Z][A-Za-z0-9'\-]{2,}$/.test(s);
export const isSentence = s => {
  if (!/\s/.test(s)) return false;
  if (/[.?!]$/.test(s)) return true;
  return s.split(/\s+/).length >= 2 && /^[A-Z]/.test(s);
};

export function propName(node) {
  if (!node || node.computed || !node.key) return null;
  if (node.key.type === 'Identifier') return node.key.name;
  if (node.key.type === 'Literal') return String(node.key.value);
  return null;
}

/*
 * Parent map. Only AST nodes are used as parents, raw arrays are flattened
 * into their owner so that every step of the chain stays an AST node.
 */
export function buildParents(ast) {
  const parents = new Map();
  (function link(node, pnode, pkey, index) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach((n, i) => link(n, pnode, pkey, i));
      return;
    }
    for (const k of Object.keys(node)) {
      if (k === 'start' || k === 'end' || k === 'loc') continue;
      const v = node[k];
      if (v && typeof v === 'object') link(v, node, k, undefined);
    }
    if (pnode) parents.set(node, { node: pnode, key: pkey, index });
  })(ast, null, null);
  return parents;
}

export function parseSource(code) {
  try {
    return acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
  } catch (e) {
    return acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script' });
  }
}

const isMapCall = node => node && node.type === 'CallExpression' && node.callee &&
  node.callee.type === 'Identifier' && node.callee.name === 'Map';

/*
 * Mode of the closest enclosing position that decides whether a literal may
 * be translated.
 */
export function resolveMode(lit, parents) {
  let node = lit;
  let entry = parents.get(node);
  while (entry) {
    const p = entry.node;
    const key = entry.key;
    if (p.type === 'Property' && key === 'value') {
      const name = propName(p);
      if (name && DISPLAY_PROPS.has(name)) return 'display';
      if (name && FUNCTIONAL_PROPS.has(name)) return 'functional';
    } else if (p.type === 'Property' && key === 'key' && !p.computed) {
      return 'functional';
    } else if (p.type === 'SwitchCase' && key === 'test') {
      return 'functional';
    } else if (p.type === 'MemberExpression' && key === 'property' && p.computed) {
      return 'functional';
    } else if (p.type === 'BinaryExpression' && COMPARISON_OPS.has(p.operator)) {
      return 'functional';
    } else if (p.type === 'ArrayExpression') {
      const up = parents.get(p);
      const owner = up && up.node;
      if (isMapCall(owner) && up.key === 'arguments') return 'ambiguous';
      if (owner && owner.type === 'ArrayExpression') {
        const up2 = parents.get(owner);
        if (isMapCall(up2 && up2.node)) {
          const idx = entry.index;
          return idx === 0 ? 'functional' : 'map-value';
        }
      }
      if (owner && owner.type === 'CallExpression' && up.key === 'arguments') {
        const callee = owner.callee;
        if (callee && callee.type === 'MemberExpression' && !callee.computed && callee.property) {
          const name = callee.property.name;
          if (name === 'createElement') return 'word';
          if (name === 'join') return 'join';
        }
      }
      return 'ambiguous';
    } else if (p.type === 'CallExpression' && key === 'arguments') {
      const callee = p.callee;
      if (callee && callee.type === 'MemberExpression' && !callee.computed && callee.property) {
        const name = callee.property.name;
        if (name === 'createElement') return 'word';
        if (name === 'join') return 'join';
      }
      return 'ambiguous';
    } else if (p.type === 'ReturnStatement') {
      return 'return';
    } else if ((p.type === 'VariableDeclarator' && key === 'init') ||
               (p.type === 'AssignmentExpression' && key === 'right')) {
      return 'sentence';
    }
    node = p;
    entry = parents.get(node);
  }
  return 'ambiguous';
}

/*
 * Functional strings of the bundle.
 *   strong - routing keys: object keys, Map keys, switch labels
 *   all    - strong plus comparison operands and functional property values
 */
export function collectFunctionalStrings(ast, parents) {
  const strong = new Set();
  const all = new Set();
  (function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (node.type === 'Literal' && typeof node.value === 'string') {
      const mode = resolveMode(node, parents);
      if (mode === 'functional') {
        all.add(node.value);
        const p = parents.get(node);
        const pnode = p && p.node;
        if (pnode && pnode.type === 'Property' && p.key === 'key') strong.add(node.value);
        if (pnode && pnode.type === 'SwitchCase') strong.add(node.value);
        if (mode === 'functional' && pnode && pnode.type === 'ArrayExpression') strong.add(node.value);
      }
    }
    for (const k of Object.keys(node)) {
      if (k === 'start' || k === 'end' || k === 'loc') continue;
      visit(node[k]);
    }
  })(ast);
  return { strong, all };
}

/* Returns the Chinese replacement for a literal, or null. */
export function pickTranslation(mode, text, dict, functional) {
  if (typeof text !== 'string') return null;
  if (!Object.prototype.hasOwnProperty.call(dict, text)) return null;
  const zh = dict[text];
  if (!zh || typeof zh !== 'string') return null;
  if (!/[\u4e00-\u9fff]/.test(zh)) return null;
  const strongClean = !functional.strong.has(text);
  const allClean = !functional.all.has(text);
  switch (mode) {
    case 'display':
      // a display property is only translated when the same word is not used
      // as a routing key anywhere in the bundle: the app compares item titles
      // (e.g. p?.title === "Code Search") to pick the component to render
      return strongClean ? zh : null;
    case 'word':
      return strongClean && (isPhrase(text) || isLong(text) || isCapitalisedWord(text)) ? zh : null;
    case 'join':
      return zh;
    case 'map-value':
      return (isPhrase(text) || isLong(text)) && allClean ? zh : null;
    case 'ambiguous':
      return (isPhrase(text) || isLong(text) || isCapitalisedWord(text)) && allClean ? zh : null;
    case 'return':
      if (SHORT_DISPLAY.has(text) || DISPLAY_WORDS.has(text)) return zh;
      return (isPhrase(text) || isLong(text) || isCapitalisedWord(text)) && allClean ? zh : null;
    case 'sentence':
      if (DISPLAY_WORDS.has(text)) return zh;
      return isSentence(text) && allClean ? zh : null;
    default:
      return null;
  }
}

/*
 * Runtime patches.
 *
 * A few strings do not live in the bundle source but are delivered at runtime
 * (server side configuration) or are rendered through a shared wrapper. They
 * are patched textually, each patch must match exactly once. A missing match
 * is reported as a warning, an ambiguous match aborts the build.
 */
export const RUNTIME_PATCHES = [
  {
    id: 'server-config-copy',
    note: 'settings screen copy coming from the server side flag',
    find: 'function wpa(a,b){return typeof a==="string"&&a.trim()?a.trim():b}',
    replace: 'function wpa(a,b){return __AGY_ZH_T__(typeof a==="string"&&a.trim()?a.trim():b)}'
  },
  {
    id: 'persona-name',
    note: 'onboarding persona name and description',
    find: 'name:w.displayName,description:w.description||void 0',
    replace: 'name:__AGY_ZH_T__(w.displayName),description:__AGY_ZH_T__(w.description||void 0)'
  },
  {
    id: 'settings-screen-title',
    note: 'title and description of a settings screen',
    find: 'rU=({title:a,description:b,children:c,scrollable:d=!0,headerRight:f,onBack:g,backLabel:h="Back"})=>{var k=F.useContext(Pec);',
    replace: 'rU=({title:a,description:b,children:c,scrollable:d=!0,headerRight:f,onBack:g,backLabel:h="Back"})=>{a=__AGY_ZH_T__(a);b=__AGY_ZH_T__(b);var k=F.useContext(Pec);'
  }
];

export function applyRuntimePatches(code) {
  let out = code;
  const applied = [];
  const missing = [];
  for (const patch of RUNTIME_PATCHES) {
    const first = out.indexOf(patch.find);
    if (first === -1) { missing.push(patch.id); continue; }
    const second = out.indexOf(patch.find, first + patch.find.length);
    if (second !== -1) {
      console.error('Runtime patch "' + patch.id + '" is ambiguous, aborting.');
      process.exit(9);
    }
    out = out.slice(0, first) + patch.replace + out.slice(first + patch.find.length);
    applied.push(patch.id);
  }
  return { code: out, applied, missing };
}

export function loadDictionary(root = ROOT) {
  const merged = {};
  const dictDir = path.join(root, 'dict');
  const legacyPath = path.join(dictDir, 'jetski-main-zh.json');
  if (fs.existsSync(legacyPath)) {
    const legacy = JSON.parse(fs.readFileSync(legacyPath, 'utf8'));
    for (const group of ['literals', 'screens', 'sections']) {
      for (const [en, zh] of Object.entries(legacy[group] || {})) {
        if (typeof zh === 'string' && zh) merged[en] = zh;
      }
    }
  }
  const mainFiles = fs.readdirSync(dictDir)
    .filter(f => /^zh-cn.*\.json$/.test(f))
    .sort((a, b) => {
      // zh-cn.json first, then zh-cn-2.json, zh-cn-3.json ... in numeric order
      const num = f => {
        const m = f.match(/^zh-cn(?:-(\d+))?\.json$/);
        return m && m[1] ? Number(m[1]) : 0;
      };
      return num(a) - num(b);
    });
  for (const file of mainFiles) {
    const main = JSON.parse(fs.readFileSync(path.join(dictDir, file), 'utf8'));
    for (const [en, zh] of Object.entries(main)) {
      if (typeof zh === 'string' && zh) merged[en] = zh;
    }
  }
  return merged;
}

export function loadConfigJson(root = ROOT) {
  return JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8'));
}
