import { computeAccessibleName, getRole, isDisabled } from 'dom-accessibility-api';
import type { Locator, Point, TargetRef } from '../shared/controls.js';

const controls = [
  'a[href]', 'button', 'summary', 'input', 'select', 'textarea', '[contenteditable]:not([contenteditable=false])',
  '[role]', '[tabindex]', '[onclick]', '[draggable=true]', 'dialog', 'canvas', 'video', 'audio',
].join(',');
const landmarks = 'nav,header,footer,form,fieldset,article,section,dialog,main,aside,[role=toolbar],[role=dialog],[role=menu],[role=group],[role=tablist]';
const sensitive = /password|passcode|one.time|otp|cc-|credit|card.?number|cvc|cvv|secret|token|api.?key|auth.?code|payment|security.?code/i;
const blocked = 'script,style,template,noscript,iframe,object,embed,[hidden],[aria-hidden=true],[inert],input[type=hidden],input[type=file],input[type=password]';
const editors = 'input,textarea,select,[contenteditable],[role=textbox]';
const compact = (s?: string | null, size = 120) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, size);
const lower = (s: string) => compact(s, 300).toLowerCase();
const labelFor = (el: HTMLElement) => 'labels' in el
  ? compact(Array.from((el as HTMLInputElement).labels ?? [], label => plainText(label)).join(' ')) : '';

function plainText(el: Element) {
  if (el.matches(editors + ',' + blocked)) return '';
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!(node instanceof Element)) return NodeFilter.FILTER_ACCEPT;
      return node.matches(editors + ',' + blocked) || getComputedStyle(node).display === 'none'
        ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
    },
  });
  let text = '';
  for (let node = walker.nextNode(); node && text.length < 160; node = walker.nextNode()) {
    if (getComputedStyle(node.parentElement!).visibility === 'visible') text += ' ' + node.textContent?.trim();
  }
  return compact(text, 160);
}

export function safe(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement) || !el.isConnected || el.closest(blocked)) return false;
  const input = el.closest(editors);
  if (input && input !== el) return false;
  if (!input) return true;
  const meta = ['id','name','autocomplete','placeholder','aria-label','type'].map(key => el.getAttribute(key)).join(' ');
  return !sensitive.test(meta + ' ' + labelFor(el) + ' ' + computeAccessibleName(el));
}

export function visible(el: HTMLElement) {
  return !!el.getClientRects().length && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    && getComputedStyle(el).visibility === 'visible';
}

function roleOf(el: HTMLElement) {
  return el.getAttribute('role')?.split(' ')[0] || (el.isContentEditable ? 'textbox' :
    el.localName === 'summary' ? 'button' : getRole(el) || el.localName);
}

function contextFor(el: HTMLElement) {
  const parent = el.parentElement;
  // Retain the enclosing navigation region even when a header or toolbar
  // sits between a control and its sidebar.
  const groups: string[] = [];
  let scope = parent?.closest(landmarks);
  while (scope && groups.length < 3) {
    const label = computeAccessibleName(scope) || scope.querySelector(':scope > legend,:scope > h1,:scope > h2,:scope > h3')?.textContent;
    groups.push(compact([scope.getAttribute('role') || scope.localName, label].filter(Boolean).join(' '), 52));
    scope = scope.parentElement?.closest(landmarks);
  }
  const group = groups.reverse().join(' / ');
  const around = [el.previousElementSibling, el.nextElementSibling].map(sibling =>
    sibling && (sibling.getAttribute('aria-label') || plainText(sibling))).filter(Boolean);
  return compact([group, ...around, parent && parent !== document.body && plainText(parent)].filter(Boolean).join(' · '), 260);
}

function identify(el: HTMLElement) {
  const role = roleOf(el);
  const label = labelFor(el);
  const text = plainText(el);
  const name = compact(computeAccessibleName(el) || label || el.getAttribute('aria-placeholder') || el.getAttribute('placeholder') ||
    el.getAttribute('data-placeholder') || el.getAttribute('title') || text);
  return { role, name, label, text, context: contextFor(el) };
}

function truth(el: HTMLElement, state: string) {
  const value = el.getAttribute('aria-' + state);
  return value === 'mixed' ? 'mixed' : value === null ? undefined : value === 'true';
}

export function enabled(el: HTMLElement) {
  return !isDisabled(el) && !el.matches(':disabled') && !el.closest('[aria-disabled=true],[inert]');
}

export function state(el: HTMLElement) {
  const box = el.getBoundingClientRect();
  const input = el instanceof HTMLInputElement;
  const select = el instanceof HTMLSelectElement;
  const editable = el.isContentEditable || el instanceof HTMLTextAreaElement || input && !el.matches('[type=radio],[type=checkbox],[type=submit],[type=button]');
  const value = select ? el.selectedOptions[0]?.label : editable ? (el.isContentEditable ? el.innerText : (el as HTMLInputElement).value)
    : el.getAttribute('aria-valuetext') ?? el.getAttribute('aria-valuenow');
  const style = getComputedStyle(el);
  return {
    ...identify(el), tag: el.localName, visible: visible(el), enabled: enabled(el), focused: document.activeElement === el,
    checked: input && el.matches('[type=radio],[type=checkbox]') ? el.indeterminate ? 'mixed' : el.checked : truth(el, 'checked'),
    expanded: el.matches('summary') && el.parentElement instanceof HTMLDetailsElement ? el.parentElement.open : truth(el, 'expanded'),
    selected: truth(el, 'selected'), pressed: truth(el, 'pressed'), readOnly: el.matches('[readonly],[aria-readonly=true]') || undefined,
    value: value == null ? undefined : value.slice(0, 240), valueTruncated: value && value.length > 240 || undefined,
    options: select ? Array.from(el.options).slice(0, 24).map(o => compact(o.label, 70)) : undefined,
    min: el.getAttribute('min') ?? el.getAttribute('aria-valuemin') ?? undefined,
    max: el.getAttribute('max') ?? el.getAttribute('aria-valuemax') ?? undefined,
    background: style.backgroundColor, color: style.color,
    rect: [box.x, box.y, box.width, box.height].map(Math.round),
  };
}

export type State = ReturnType<typeof state>;
interface Handle { node: HTMLElement; original: State; key: string }
const keyOf = (el: HTMLElement) => el.id || el.dataset.testid || el.getAttribute('name') || '';
const matches = (v: string, query: string) => lower(v).includes(lower(query));

function elements(selector: string): HTMLElement[] {
  return Array.from(document.querySelectorAll(selector)).filter(safe).filter(visible);
}

function byLocator(locator: Locator) {
  const { role, name, context, selector } = locator;
  if (![role, name, context, selector].some(s => s.trim())) throw Error('Specify a control to target.');
  let candidates: HTMLElement[] = [];
  if (role || name || context) {
    const pool = elements(controls + ',' + landmarks);
    const scoped = pool.filter(el => (!role || lower(roleOf(el)) === lower(role)) &&
      (!context || matches(contextFor(el), context)));
    if (name) {
      candidates = scoped.filter(el => lower(identify(el).name) === lower(name));
      if (!candidates.length) candidates = scoped.filter(el => {
        const info = identify(el);
        return [info.label, info.text, info.name].some(v => matches(v, name));
      });
    } else candidates = scoped;
  }
  // A paragraph or status message can have visible text and no control role.
  if (!candidates.length && name && !role) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const textMatches = new Set<HTMLElement>();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!matches(node.textContent ?? '', name)) continue;
      const el = node.parentElement;
      if (!safe(el) || !visible(el) || (context && !matches(contextFor(el), context))) continue;
      textMatches.add(el);
    }
    candidates = [...textMatches];
  }
  if (selector && candidates.length !== 1) {
    // Fallback selectors must still meet the supplied semantic constraints.
    if (/[,:]|\bvalue\s*=/i.test(selector)) throw Error('Use a simple CSS selector without pseudo-classes or value probes.');
    const selected = elements(selector);
    if (candidates.length) return candidates.filter(el => selected.includes(el));
    return selected.filter(el => {
      const info = identify(el);
      return (!role || lower(info.role) === lower(role)) && (!context || matches(info.context, context))
        && (!name || [info.name, info.label, info.text].some(v => matches(v, name)));
    });
  }
  return candidates;
}

export function pointElement(point: Point) {
  const frame = window.quillCapture;
  if (!frame || frame.capture !== point.capture || frame.url !== location.href || performance.now() - frame.time > 90000
    || frame.width !== innerWidth || frame.height !== innerHeight || frame.ratio !== devicePixelRatio
    || frame.scrollX !== scrollX || frame.scrollY !== scrollY) throw Error('Viewport changed or screenshot expired. Capture it again.');
  const hit = document.elementFromPoint(point.x, point.y);
  if (hit && !safe(hit) && hit instanceof HTMLElement && !hit.closest('[contenteditable=true]')) throw Error('Unavailable or sensitive screenshot target.');
  const el = hit?.closest('button,a[href],input,select,textarea,[role],[contenteditable],canvas') ?? hit;
  if (!el || !safe(el) || !visible(el)) throw Error('Unavailable or sensitive screenshot target.');
  return el;
}

export class Targets {
  private next = 0;
  private prefix = crypto.getRandomValues(new Uint32Array(1))[0].toString(36) + '-';
  private handles = new Map<string, Handle>();

  remember(el: HTMLElement, data = state(el)) {
    if (this.handles.size >= 600) this.handles.delete(this.handles.keys().next().value!);
    const id = this.prefix + ++this.next;
    this.handles.set(id, { node: el, original: data, key: keyOf(el) });
    return id;
  }

  original(id: string) {
    const handle = this.handles.get(id);
    if (!handle) throw Error('Handle expired. Inspect this document again.');
    return handle.original;
  }

  resolve(target: TargetRef, forAction = false): HTMLElement | undefined {
    if (typeof target !== 'string' && 'capture' in target) return pointElement(target);
    let found: HTMLElement[];
    if (typeof target !== 'string') found = byLocator(target);
    else {
      const info = this.original(target);
      const handle = this.handles.get(target)!;
      const { node, key } = handle;
      if (safe(node) && visible(node) && roleOf(node) === info.role && keyOf(node) === key) {
        if (forAction && identify(node).name !== info.name) throw Error('Control changed its name. Inspect again before acting.');
        return node;
      }
      // A still-connected but hidden node is not a new control with the same label.
      if (node.isConnected) return;
      const peers = elements(controls + ',' + landmarks + ',' + CSS.escape(info.tag))
        .filter(el => roleOf(el) === info.role && el.localName === info.tag);
      const keyed = key ? peers.filter(el => keyOf(el) === key) : [];
      found = keyed.length ? keyed : peers.filter(el => info.name && identify(el).name === info.name);
      if (info.context && (!keyed.length || found.length > 1)) {
        const narrowed = found.filter(el => contextFor(el) === info.context);
        if (narrowed.length || forAction) found = narrowed;
      }
      if (forAction && found.length === 1 && identify(found[0]).name !== info.name) {
        throw Error('Replacement has a different name. Inspect again before acting.');
      }
      if (found.length === 1) handle.node = found[0];
    }
    if (found.length > 1) throw Error('Ambiguous target. Scope by role and nearby context: ' +
      JSON.stringify(found.slice(0, 4).map(el => ({ ...identify(el), id: this.remember(el) }))));
    return found[0];
  }

  inspect({ query, role, context, offset }: { query: string; role: string; context: string; offset: number }) {
    const hits = [];
    let skipped = 0;
    for (const el of document.querySelectorAll(controls)) {
      if (!safe(el) || (role && lower(roleOf(el)) !== lower(role)) || !visible(el)) continue;
      const info = identify(el);
      if (context && !matches(info.context, context)) continue;
      if (query && ![info.name, info.label, info.text, info.role, info.context, el.id, el.getAttribute('placeholder') ?? '']
        .some(v => matches(v, query))) continue;
      if (skipped++ < offset) continue;
      if (hits.length === 30) return { controls: hits, nextOffset: offset + 30 };
      const data = state(el);
      hits.push({ id: this.remember(el, data), ...data });
    }
    return { controls: hits, nextOffset: null };
  }

  describe(el: HTMLElement) {
    const data = state(el);
    return { id: this.remember(el, data), ...data };
  }
}
