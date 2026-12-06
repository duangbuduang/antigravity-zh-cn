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
  'Queue', 'need', 'needs'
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
export const isCapitalisedWord = s => /^[A-Z][A-Za-z0-9'\-]{2,}(?:\u2026|\.\.\.)?$/.test(s);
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
  if (!/[\u2e80-\u9fff\uff00-\uffef]/.test(zh)) return null;
  const strongClean = !functional.strong.has(text);
  const allClean = !functional.all.has(text);
  switch (mode) {
    case 'display':
      // a display property is only translated when the same word is not used
      // as a routing key anywhere in the bundle: the app compares item titles
      // (e.g. p?.title === "Code Search") to pick the component to render
      return strongClean ? zh : null;
    case 'word':
      if (!strongClean) return null;
      if (isPhrase(text) || isLong(text) || isCapitalisedWord(text)) return zh;
      // punctuation only fragments (closing quotes, full stops) that are part
      // of a sentence assembled from several literals
      if (/^[\s\u201c\u201d\u3002\uff0c\uff01\uff1f\u2014\u2013.,;:!?'"]+$/.test(text)) return zh;
      return null;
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
  },
  {
    id: 'type-error-detection',
    note: 'error type detection compares a runtime type name',
    find: 'I.includes("Array")?[1,I]:I.includes("Error")',
    replace: 'I.includes("Array")?[1,I]:I.includes("Err"+"or")'
  },
  {
    id: 'type-error-detection-2',
    note: 'error type detection compares a runtime type name',
    find: 'f.includes("Array")?[1,f]:f.includes("Error")',
    replace: 'f.includes("Array")?[1,f]:f.includes("Err"+"or")'
  },
  {
    id: 'type-error-detection-3',
    note: 'error type detection compares a runtime type name',
    find: 'Pb.includes("Array")?[1,Pb]:Pb.includes("Error")',
    replace: 'Pb.includes("Array")?[1,Pb]:Pb.includes("Err"+"or")'
  },
  {
    id: 'keybinding-direction',
    note: 'keybinding action names are compared at runtime',
    find: 'b.endsWith("Forward")',
    replace: 'b.endsWith("For"+"ward")'
  },
  {
    id: 'command-reason-prefix',
    note: 'the reason text produced by the agent starts with this prefix',
    find: 'oa?.startsWith("Command: ")',
    replace: 'oa?.startsWith("Command"+": ")'
  },
  {
    id: 'tos-violation-detection',
    note: 'a server side message is matched against this text',
    find: 'p.message.includes("Terms of Service")',
    replace: 'p.message.includes("Terms of "+"Service")'
  },
  {
    id: 'gh-auth-error-prefix',
    note: 'a server side message is matched against this text',
    find: 'a.message.startsWith("Connect GitHub")',
    replace: 'a.message.startsWith("Connect "+"GitHub")'
  },
  {
    id: 'skipped-flag-lookup',
    note: 'feature flag lookup by key',
    find: 'a("Skipped")==="true"',
    replace: 'a("Skip"+"ped")==="true"'
  },
  {
    id: 'skipped-flag-lookup-2',
    note: 'feature flag lookup by key',
    find: 'Xf(b,"Skipped")==="true"',
    replace: 'Xf(b,"Skip"+"ped")==="true"'
  },
  {
    id: 'monaco-token-modifier-id',
    note: 'Monaco token modifier ids must stay ASCII identifiers',
    find: 'p1(c,"documentation",jE("documentation",',
    replace: 'p1(c,"docu"+"mentation",jE("docu"+"mentation",'
  },
  {
    id: 'aria-label-cancel',
    note: 'the cancel button is located by its aria-label attribute',
    find: '"aria-label":"Cancel"',
    replace: '"aria-label":"Cancel"+""'
  },
  {
    id: 'section-registry-conversations',
    note: 'the command palette compares a section title, compare the section key instead',
    find: 'ha.title!=="Conversations"',
    replace: 'ha!==UY.Conversations'
  },
  {
    id: 'section-registry-projects',
    note: 'the command palette compares a section title, compare the section key instead',
    find: 'l.title!=="Projects"',
    replace: 'l!==UY.Projects'
  },
  {
    id: 'section-registry-code-search',
    note: 'the command palette compares a section title, compare the section key instead',
    find: 'v.title!=="Code Search"',
    replace: 'v!==UY["Code Search"]'
  },
  {
    id: 'busy-label-state',
    note: 'the busy state is compared, keep the English marker and translate at display time',
    find: 'Fd.current=ab?"Removing...":hb?"Enabling...":"Adding..."',
    replace: 'Fd.current=ab?"Remov"+"ing...":hb?"Enabl"+"ing...":"Add"+"ing..."'
  },
  {
    id: 'busy-label-state-enable',
    note: 'the busy state is compared, keep the English marker',
    find: 'Cc=Pc&&Fd.current==="Enabling..."',
    replace: 'Cc=Pc&&Fd.current==="Enabl"+"ing..."'
  },
  {
    id: 'busy-label-state-add',
    note: 'the busy state is compared, translate the caption at display time',
    find: 'gi=Pc&&Fd.current==="Adding..."?"Adding...":Cc?"Enabling...":void 0',
    replace: 'gi=Pc&&Fd.current===("Add"+"ing...")?__AGY_ZH_T__("Add"+"ing..."):Cc?__AGY_ZH_T__("Enabl"+"ing..."):void 0'
  },
  {
    id: 'busy-label-state-remove',
    note: 'the busy state is compared, translate the caption at display time',
    find: 'busyLabel:Pc&&Fd.current==="Removing..."?Fd.current:void 0',
    replace: 'busyLabel:Pc&&Fd.current===("Remov"+"ing...")?__AGY_ZH_T__("Remov"+"ing..."):void 0'
  },
  {
    id: 'settings-section-heading',
    note: 'the heading of a settings section is display only, translate it while rendering',
    find: 'F.createElement("h3",{className:"m-0 font-medium"},a)',
    replace: 'F.createElement("h3",{className:"m-0 font-medium"},__AGY_ZH_T__(a))'
  },
  {
    id: 'settings-toggle-option-label',
    note: 'the caption of a toggle group item is display only, the option value stays untouched',
    find: 'var A=f?f(w):z?void 0:String(w);',
    replace: 'var A=f?__AGY_ZH_T__(f(w)):z?void 0:String(w);'
  },
  {
    id: 'select-trigger-label',
    note: 'the text of a closed dropdown, the value itself stays untouched',
    find: 'F.createElement("span",{className:"truncate",id:v},a)',
    replace: 'F.createElement("span",{className:"truncate",id:v},__AGY_ZH_T__(a))'
  },
  {
    id: 'select-option-text',
    note: 'the caption of a dropdown entry, the option value stays untouched',
    find: 'E=A&&B?`${z} (disabled by admin)`:z',
    replace: 'E=A&&B?`${z} (disabled by admin)`:__AGY_ZH_T__(z)'
  },
  {
    id: 'select-option-subtitle',
    note: 'the description of a dropdown entry is display only',
    find: 'C=h?.(y),D=`tooltip-option-',
    replace: 'C=h?__AGY_ZH_T__(h(y)):void 0,D=`tooltip-option-'
  },
  {
    id: 'plan-name-display',
    note: 'the plan name comes from the server, translate it while rendering',
    find: 'F.createElement("div",{className:"font-medium"},"Your plan: ",r)',
    replace: 'F.createElement("div",{className:"font-medium"},"Your plan: ",__AGY_ZH_T__(r))'
  },
  {
    id: 'plan-description-display',
    note: 'the plan description comes from the server, translate it while rendering',
    find: 'description:t,rightElement:c?.userTier?.upgradeSubscriptionUri',
    replace: 'description:__AGY_ZH_T__(t),rightElement:c?.userTier?.upgradeSubscriptionUri'
  },
  {
    id: 'quota-group-title',
    note: 'the quota title comes from the server, translate it while rendering',
    find: 'title:m.displayName||Fwa(p),detail:m.displayName?Fwa(p):void 0',
    replace: 'title:__AGY_ZH_T__(m.displayName||Fwa(p)),detail:m.displayName?__AGY_ZH_T__(Fwa(p)):void 0'
  },
  {
    id: 'quota-group-heading',
    note: 'the quota group heading comes from the server, translate it while rendering',
    find: 'm.displayName&&F.createElement(EO,{className:"!pt-1 !pb-0 !text-foreground"},m.displayName)',
    replace: 'm.displayName&&F.createElement(EO,{className:"!pt-1 !pb-0 !text-foreground"},__AGY_ZH_T__(m.displayName))'
  },
  {
    id: 'quota-bucket-title',
    note: 'the quota bucket caption comes from the server, translate it while rendering',
    find: 'title:Fwa(q),nested:!!m.displayName',
    replace: 'title:__AGY_ZH_T__(Fwa(q)),nested:!!m.displayName'
  },
  {
    id: 'quota-group-name',
    note: 'the quota group heading comes from the server, translate it while rendering',
    find: 'F.createElement("span",null,a.displayName)',
    replace: 'F.createElement("span",null,__AGY_ZH_T__(a.displayName))'
  },
  {
    id: 'quota-bucket-label',
    note: 'the quota bucket caption comes from the server, translate it while rendering',
    find: 'label:f.displayName,remainingFraction:h.remainingFraction',
    replace: 'label:__AGY_ZH_T__(f.displayName),remainingFraction:h.remainingFraction'
  },
  {
    id: 'quota-group-description-tooltip',
    note: 'the quota group description comes from the server, translate it while rendering',
    find: 'F.createElement(TI,{id:c},a.description)',
    replace: 'F.createElement(TI,{id:c},__AGY_ZH_T__(a.description))'
  },
  {
    id: 'quota-group-description-label',
    note: 'the quota group description comes from the server, translate it while rendering',
    find: 'F.createElement("span",{className:"text-secondary-foreground"},a.description)',
    replace: 'F.createElement("span",{className:"text-secondary-foreground"},__AGY_ZH_T__(a.description))'
  },
  {
    id: 'plugin-nav-text',
    note: 'the label of the customizations entry in the plugin sidebar is display only',
    find: 'text:"Customizations",href:C(B)',
    replace: 'text:__AGY_ZH_T__("Customizations"),href:C(B)'
  },
  {
    id: 'plugin-nav-tooltip',
    note: 'the tooltip of the customizations entry in the plugin sidebar is display only',
    find: 'tooltipText:"Customizations"',
    replace: 'tooltipText:__AGY_ZH_T__("Customizations")'
  },
  {
    id: 'plugin-nav-heading',
    note: 'the heading of the customizations panel is display only',
    find: 'a.length>0?"Other Customizations":"Customizations"',
    replace: 'a.length>0?__AGY_ZH_T__("Other Customizations"):__AGY_ZH_T__("Customizations")'
  },
  {
    id: 'customizations-page-title',
    note: 'the page title of the customizations market is display only',
    find: 'F.createElement("h1",{className:"text-xl font-medium text-foreground select-none sm:px-3 m-0"},"Customizations")',
    replace: 'F.createElement("h1",{className:"text-xl font-medium text-foreground select-none sm:px-3 m-0"},__AGY_ZH_T__("Customizations"))'
  },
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


/*
 * Strings that are compared against values produced at runtime (server
 * messages, feature flags, keybinding names, error type names). Translating
 * them silently breaks the comparison, so the bundle keeps them in English.
 *
 * The runtime patches above already split most of those literals, this list
 * is the safety net that verify.mjs uses to catch a new one.
 */
const STRING_METHODS = new Set([
  'startsWith', 'endsWith', 'includes', 'indexOf', 'split', 'match', 'replace',
  'localeCompare', 'padStart', 'padEnd', 'at', 'trim', 'trimStart', 'trimEnd'
]);

/*
 * Exceptions: these are compared against another literal of the same bundle
 * that is translated as well, so both sides of the comparison stay equal.
 */
export const RUNTIME_COMPARED_ALLOWED = new Set([
  'Ask anything'
]);

export function collectRuntimeComparedStrings(ast, parents) {
  const guarded = new Map();
  const mark = (node, reason) => {
    if (node && node.type === 'Literal' && typeof node.value === 'string') guarded.set(node, reason);
  };
  const countIn = (root, value, limit) => {
    let n = 0, visited = 0;
    (function scan(node) {
      if (!node || typeof node !== 'object' || visited > limit) return;
      visited++;
      if (Array.isArray(node)) { node.forEach(scan); return; }
      if (node.type === 'Literal' && node.value === value) n++;
      for (const k of Object.keys(node)) {
        if (k === 'start' || k === 'end' || k === 'loc') continue;
        scan(node[k]);
      }
    })(root);
    return n;
  };
  (function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (node.type === 'CallExpression' && node.arguments.length) {
      const callee = node.callee;
      const name = callee && (callee.property ? callee.property.name : callee.name);
      const a0 = node.arguments[0];
      if (a0 && a0.type === 'Literal' && typeof a0.value === 'string' && name !== 'createElement') {
        const allowed = RUNTIME_COMPARED_ALLOWED.has(a0.value);
        if (!allowed && STRING_METHODS.has(name)) mark(a0, 'argument of ' + name + '()');
        const up = parents.get(node);
        if (!allowed && up && up.node && up.node.type === 'BinaryExpression' &&
            COMPARISON_OPS.has(up.node.operator)) {
          mark(a0, 'result of the call is compared');
        }
        if (!allowed && countIn(node, a0.value, 80) > 1) {
          mark(a0, 'used as an identifier and as a label in one call');
        }
      }
    }
    for (const k of Object.keys(node)) {
      if (k === 'start' || k === 'end' || k === 'loc') continue;
      visit(node[k]);
    }
  })(ast);
  return guarded;
}


/*
 * Comparison operands whose English string is also shown to the user.
 *
 * A comparison is harmless as long as the compared value comes from the
 * runtime (server data, DOM events, protobuf values, feature flags). It
 * breaks as soon as the compared value is a display literal that this build
 * translates - the title of a section for instance.
 *
 * Every entry below was reviewed by hand. verify.mjs fails the build when a
 * new comparison operand appears that is not listed here.
 */
export const REVIEWED_COMPARISONS = new Map([
  ['Default', 'theme preset id, compared against runtime configuration'],
  ['Delete', 'keyboard key name, compared against DOM event.key'],
  ['Type', 'credential kind caption, compared against the runtime kind'],
  ['Status', 'status caption, compared against the runtime status'],
  ['Quote', 'protobuf label name, compared against the runtime value'],
  ['workflow', 'runtime step kind'],
  ['path', 'runtime path kind'],
  ['Space', 'keyboard code and runtime chat space name'],
  ['Site', 'runtime milestone kind'],
  ['site', 'runtime milestone kind'],
  ['sites', 'runtime view kind'],
  ['Remote', 'surface name, the compared value stays English'],
  ['Install', 'compared against a runtime action state'],
  ['Enable', 'compared against a runtime action state'],
  ['Enabling...', 'busy state marker, patched to stay English'],
  ['Adding...', 'busy state marker, patched to stay English'],
  ['Removing...', 'busy state marker, patched to stay English'],
  ['Custom', 'compared against a runtime preset id'],
  ['Workspace', 'compared against a runtime scope name'],
  ['Plugins', 'only matches identifier names such as hasLocalPlugins'],
  ['Allow', 'compared against a runtime policy enum'],
  ['Deny', 'compared against a runtime policy enum'],
  ['Always Ask', 'compared against a runtime policy enum'],
  ['Disabled', 'only matches identifier names such as pluginsDisabled'],
  ['This computer', 'no comparison, label only'],
  ['Reconnect', 'no comparison, label only'],
  ['You', 'compared against the runtime author name'],
  ['Commands', 'section title, the section key is compared instead'],
  ['Files', 'section title, not compared'],
  ['automations', 'compared against a runtime sidecar id'],
  ['Artifact', 'compared against a runtime flag name'],
  ['Artifacts', 'no comparison, label only'],
  ['Background Tasks', 'no comparison, label only'],
  ['Documents', 'only matches identifier names such as virtualizeLongDocuments'],
  ['Subagents', 'no comparison, label only'],
  ['Pause', 'no comparison, label only'],
  ['Accept', 'no comparison, label only'],
  ['Links', 'only matches identifier names such as omitSidecarLinks'],
  ['Actions', 'compared against a runtime header action id'],
  ['Side Questions', 'no comparison, label only'],
  ['Bundles', 'no comparison, label only'],
  ['All', 'only matches identifier names'],
  ['Header', 'only matches identifier names such as oldHeader'],
  ['Subagent', 'compared against a runtime trajectory header'],
  ['Certificate details', 'compared against the runtime certificate label'],
  ['Run', 'no comparison, label only'],
  ['Turbo', 'no comparison, label only'],
  ['Continue', 'no comparison, label only'],
  ['Cancel', 'the cancel button is located by its aria-label, patched'],
  ['Conversations', 'section title, the section key is compared instead'],
  ['Projects', 'section title, the section key is compared instead'],
  ['Code Search', 'section title, the section key is compared instead']
]);

/*
 * Every comparison operand in the bundle, mapped to the literal node.
 */
export function collectComparedLiterals(ast, parents) {
  const out = new Map();
  (function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (node.type === 'BinaryExpression' && COMPARISON_OPS.has(node.operator)) {
      for (const side of [node.left, node.right]) {
        if (side && side.type === 'Literal' && typeof side.value === 'string') out.set(side, side.value);
      }
    }
    for (const k of Object.keys(node)) {
      if (k === 'start' || k === 'end' || k === 'loc') continue;
      visit(node[k]);
    }
  })(ast);
  return out;
}

/*
 * Strings that the bundle shows to the user, i.e. that are translated in at
 * least one display position.
 */
export function collectDisplayTranslatedStrings(ast, parents, dict, functional) {
  const out = new Set();
  (function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (node.type === 'Literal' && typeof node.value === 'string') {
      const mode = resolveMode(node, parents);
      if (mode !== 'functional' && pickTranslation(mode, node.value, dict, functional)) {
        out.add(node.value);
      }
    }
    for (const k of Object.keys(node)) {
      if (k === 'start' || k === 'end' || k === 'loc') continue;
      visit(node[k]);
    }
  })(ast);
  return out;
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
