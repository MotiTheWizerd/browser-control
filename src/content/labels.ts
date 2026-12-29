import { computeAccessibleName } from 'dom-accessibility-api';
import { safe, visible } from './targets.js';

const control = 'button,summary,a[href],[role=button],[role=link],[role=tab],[role=menuitem]';
const region = 'aside,nav,header,footer,main,[role=navigation],[role=banner],[role=toolbar],[role=complementary]';
const ignore = 'input,textarea,select,script,style,template,svg,[hidden],[aria-hidden=true],[contenteditable],[role=textbox]';

interface Rule {
  scope: string;
  label: string;
  value: string;
  node?: HTMLElement;
}

function key(el: Element) {
  for (const attr of ['data-testid', 'data-test', 'id']) {
    const value = el.getAttribute(attr);
    if (value && !/^(?:radix-|headlessui-|_r_|react-aria)/i.test(value) && /^[a-z_][\w-]{0,79}$/i.test(value)) return '[' + attr + '="' + value + '"]';
  }
  return '';
}

// Derive a local scope from the inspected page. Never search the whole site
// for an arbitrary matching string after losing the intended landmark.
function scopeFor(el: HTMLElement, fallback: string) {
  const own = key(el);
  const role = el.getAttribute('role');
  const target = CSS.escape(el.localName) + (own || (role ? '[role="' + CSS.escape(role) + '"]' : ''));
  if (own) return target;
  const scopes = [];
  for (let parent = el.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
    const anchor = key(parent);
    if (anchor) { scopes.unshift(anchor); break; }
    if (parent.matches(region)) {
      const role = parent.getAttribute('role');
      scopes.unshift(role ? '[role="' + CSS.escape(role) + '"]' : parent.localName);
    }
  }
  return scopes.length ? scopes.join(' ') + ' ' + target : fallback;
}

function matchingText(el: HTMLElement, label: string) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const hits: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.textContent?.trim() !== label) continue;
    const parent = node.parentElement;
    if (!safe(parent) || parent.closest(ignore) || !visible(parent)) continue;
    hits.push(node as Text);
    if (hits.length > 1) break;
  }
  return hits;
}

function resolve(scope: string, label: string) {
  let match;
  for (const el of document.querySelectorAll(scope)) {
    if (!safe(el) || !visible(el) || el.closest(ignore)) continue;
    const hits = matchingText(el, label);
    if (hits.length > 1 || hits.length && match) return;
    if (hits.length) match = { el, text: hits[0] };
  }
  return match;
}

export function makeLabel(target: HTMLElement, expected: string, replacement: string,
  path: (el: HTMLElement) => string, existing: Rule[]) {
  const from = expected.trim(), value = replacement.trim();
  if (!from || !value || from === value) throw Error('Supply two different nonempty labels.');
  const hits = matchingText(target, from);
  if (hits.length !== 1) throw Error('Expected one exact visible text match. Inspect a narrower label or its control.');
  const parent = hits[0].parentElement!;
  const el = parent.closest<HTMLElement>(control) ?? parent;
  if (!safe(el) || !visible(el) || el.closest(ignore)) throw Error('Label unavailable.');
  const prior = existing.find(edit => edit.scope && edit.node === el && edit.value === from);
  const address = prior?.scope ?? scopeFor(el, path(el));
  if (resolve(address, from)?.el !== el) throw Error('Ambiguous label in this region. No changes applied.');
  return { node: el, property: 'text', tag: el.localName, path: path(el), scope: address,
    label: prior?.label ?? from, value };
}

function bind(el: HTMLElement, text: Text, rule: Rule) {
  const before = text.data;
  const after = before.replace(rule.label, () => rule.value);
  const attributes: Array<{ name: string; old: string | null; value: string | null }> = [];
  function set(name: string, next: string | null) {
    if (next === null) el.removeAttribute(name);
    else el.setAttribute(name, next);
  }
  function patch(name: string, value: string | null) {
    const old = el.getAttribute(name);
    if (value === old) return;
    attributes.push({ name, old, value });
    set(name, value);
  }
  // Preserve icons, event handlers, sibling text and React's node identities.
  text.data = after;
  const substitute = (s: string) => s.replace(rule.label, () => rule.value);
  for (const name of ['aria-label', 'title']) {
    const current = el.getAttribute(name);
    if (current?.includes(rule.label)) patch(name, substitute(current));
  }
  // A reference to a shared external label must not change other controls.
  const accessible = computeAccessibleName(el);
  if (el.hasAttribute('aria-labelledby') && accessible.includes(rule.label)) {
    patch('aria-labelledby', null);
    patch('aria-label', substitute(accessible));
  }
  const snapshot = ['aria-label','aria-labelledby','title'].map(name => [name, el.getAttribute(name)] as const);
  rule.node = el;
  return {
    read: () => text.data.trim(),
    intact: () => el.isConnected && el.contains(text) && text.data === after && el.matches(rule.scope)
      && snapshot.every(([name, value]) => el.getAttribute(name) === value),
    undo() {
      if (text.data === after) text.data = before;
      for (const { name, old, value } of attributes.reverse()) {
        if (el.getAttribute(name) === value) set(name, old);
      }
      rule.node = undefined;
    },
  };
}

// Recheck only broken bindings after a render. A transcript streaming text
// elsewhere should never trigger a rewrite of every saved site edit.
export class Labels {
  private bindings = new Map<Rule, ReturnType<typeof bind>>();
  private rules: Rule[] = [];
  private timer?: number;
  private observer = new MutationObserver(() => {
    if (this.timer === undefined) this.timer = window.setTimeout(() => this.sync(), 60);
  });

  read(rule: Rule) {
    return this.bindings.get(rule)?.read() ?? null;
  }

  reset(rules: Rule[] = []) {
    this.observer.disconnect();
    clearTimeout(this.timer);
    this.timer = undefined;
    for (const binding of this.bindings.values()) binding.undo();
    this.bindings.clear();
    this.rules = rules;
    if (rules.length) this.sync();
  }

  private sync() {
    this.timer = undefined;
    this.observer.disconnect();
    for (const rule of this.rules) {
      const current = this.bindings.get(rule);
      if (current?.intact()) continue;
      current?.undo();
      this.bindings.delete(rule);
      rule.node = undefined;
      const match = resolve(rule.scope, rule.label);
      if (match) this.bindings.set(rule, bind(match.el, match.text, rule));
    }
    this.observer.observe(document, { subtree: true, childList: true, characterData: true,
      attributeFilter: ['aria-label','aria-labelledby','title','hidden','aria-hidden','id','data-testid','data-test','role','class','style'] });
  }
}
