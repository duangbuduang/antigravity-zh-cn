/*
 * antigravity-zh-cn - runtime UI localiser for the Antigravity desktop app.
 *
 * Injected into the hub page by the patched app bundle. It walks the rendered
 * DOM and swaps English UI text for Simplified Chinese using the dictionary
 * shipped with this project (dict/zh-cn.json).
 *
 * Read-only with respect to the application: only text nodes and a few
 * presentational attributes are touched, so a missing or partial dictionary
 * can never break the app.
 */
(function () {
  'use strict';
  if (window.__ANTIGRAVITY_ZH_CN__) return;
  window.__ANTIGRAVITY_ZH_CN__ = true;

  var DICT = window.__AGY_ZH_DICT__ || {};
  var exact = Object.create(null);
  var lowerSingle = Object.create(null);
  var phrases = [];

  Object.keys(DICT).forEach(function (en) {
    var zh = DICT[en];
    if (typeof zh !== 'string' || !zh) return;
    exact[en] = zh;
    if (!/\s/.test(en) && en.length >= 2) lowerSingle[en.toLowerCase()] = zh;
    if (en.length >= 8 && /\s/.test(en)) phrases.push([en, zh]);
  });
  phrases.sort(function (a, b) { return b[0].length - a[0].length; });

  var SKIP_TAGS = { SCRIPT: 1, STYLE: 1, CODE: 1, PRE: 1, TEXTAREA: 1, NOSCRIPT: 1 };
  var ATTRS = ['placeholder', 'title', 'aria-label', 'alt', 'label'];

  function translateText(text) {
    if (!text) return null;
    var trimmed = text.trim();
    if (!trimmed) return null;
    if (Object.prototype.hasOwnProperty.call(exact, trimmed)) {
      return text.replace(trimmed, exact[trimmed]);
    }
    if (!/\s/.test(trimmed)) {
      var low = trimmed.toLowerCase();
      if (Object.prototype.hasOwnProperty.call(lowerSingle, low)) {
        return text.replace(trimmed, lowerSingle[low]);
      }
    }
    var out = text;
    var changed = false;
    for (var i = 0; i < phrases.length; i++) {
      var en = phrases[i][0];
      if (out.indexOf(en) !== -1) {
        out = out.split(en).join(phrases[i][1]);
        changed = true;
      }
    }
    return changed ? out : null;
  }

  function translateElement(el) {
    var tag = el.tagName;
    if (!tag || SKIP_TAGS[tag]) return;
    for (var i = 0; i < ATTRS.length; i++) {
      var name = ATTRS[i];
      if (!el.hasAttribute(name)) continue;
      var value = el.getAttribute(name);
      if (!value) continue;
      var next = translateText(value);
      if (next && next !== value) el.setAttribute(name, next);
    }
  }

  function translateTree(root) {
    if (!root || !root.querySelectorAll) return;
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    var nodes = [];
    var node;
    while ((node = walker.nextNode())) nodes.push(node);
    for (var i = 0; i < nodes.length; i++) {
      var textNode = nodes[i];
      var parent = textNode.parentElement;
      if (!parent) continue;
      if (SKIP_TAGS[parent.tagName]) continue;
      var next = translateText(textNode.nodeValue);
      if (next && next !== textNode.nodeValue) textNode.nodeValue = next;
    }
    var elements = root.querySelectorAll('*');
    for (var j = 0; j < elements.length; j++) translateElement(elements[j]);
  }

  function translateDocument() {
    try {
      document.documentElement.setAttribute('lang', 'zh-CN');
    } catch (e) {}
    if (document.title) {
      var nextTitle = translateText(document.title);
      if (nextTitle) document.title = nextTitle;
    }
    translateTree(document.body || document.documentElement);
  }

  var scheduled = false;
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(function () {
      scheduled = false;
      translateDocument();
    });
  }

  function start() {
    translateDocument();
    try {
      var observer = new MutationObserver(function () { schedule(); });
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        characterData: true
      });
      window.__ANTIGRAVITY_ZH_CN_OBSERVER__ = observer;
    } catch (e) {
      console.warn('[antigravity-zh-cn] observer unavailable:', e);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
