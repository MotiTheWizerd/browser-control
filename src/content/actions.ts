import type { Condition, Operation, Point, TargetRef } from '../shared/controls.js';
import { enabled, safe, state, Targets, visible, type State } from './targets.js';

type XY = { x: number; y: number };
type Action = { action: Operation; target: TargetRef; value: string };
type Expectation = { target: TargetRef; condition: Condition; expected: string; timeout_ms?: number };
type Run = { url: string; signal: AbortSignal };

function guard(run: Run) {
  run.signal.throwIfAborted();
  if (location.href !== run.url || document.visibilityState !== 'visible') throw Error('The active document changed.');
}

function tick(run: Run, ms = 50) {
  guard(run);
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { run.signal.removeEventListener('abort', stop); resolve(); }, ms);
    function stop() { clearTimeout(timer); reject(run.signal.reason); }
    run.signal.addEventListener('abort', stop, { once: true });
  });
}

function center(el: HTMLElement) {
  const r = el.getBoundingClientRect();
  return { x: (Math.max(r.left, 0) + Math.min(innerWidth, r.right)) / 2,
    y: (Math.max(r.top, 0) + Math.min(innerHeight, r.bottom)) / 2 };
}

function receives(el: HTMLElement, point: XY) {
  const hit = document.elementFromPoint(point.x, point.y);
  return hit && (hit === el || el.contains(hit));
}

const isPoint = (target: TargetRef): target is Point =>
  typeof target === 'object' && 'capture' in target;

async function ready(targets: Targets, target: TargetRef, run: Run, action: Operation) {
  const deadline = performance.now() + 4000;
  let previous: HTMLElement | undefined, rect = '', problem = 'not visible';
  do {
    guard(run);
    const el = targets.resolve(target, true);
    if (!el) problem = 'not visible';
    else if (action !== 'scroll_to' && !enabled(el)) problem = 'disabled';
    else {
      const bounds = el.getBoundingClientRect();
      if (!isPoint(target) && (bounds.bottom <= 0 || bounds.top >= innerHeight || bounds.right <= 0 || bounds.left >= innerWidth)) {
        el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        problem = 'outside the viewport';
      } else {
        const point = isPoint(target) ? { x: target.x, y: target.y } : center(el);
        const box = [bounds.x, bounds.y, bounds.width, bounds.height].join(',');
        if (previous !== el || box !== rect) problem = 'moving or being replaced';
        else if (action !== 'scroll_to' && !receives(el, point)) {
          // A nested scrolling container can clip a control inside the window.
          if (!isPoint(target) && problem !== 'covered by another element') {
            el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
          }
          problem = 'covered by another element';
        } else return { el, point };
        rect = box;
        previous = el;
        await tick(run, problem === 'moving or being replaced' ? 34 : 80);
        continue;
      }
    }
    previous = undefined;
    await tick(run, 90);
  } while (performance.now() < deadline);
  throw Error('Target ' + problem + '. No action taken. Inspect again.');
}

function compare(before: State, now: State) {
  return (['name','text','enabled','checked','expanded','selected','pressed','value','background','color'] as const)
    .filter(key => before[key] !== now[key]);
}

function meets(condition: Condition, expected: string, state?: State, original?: State) {
  if (condition === 'hidden') return !state;
  if (!state) return false;
  switch (condition) {
    case 'visible': case 'state': return true;
    case 'disabled': return !state.enabled;
    case 'unchecked': return state.checked === false;
    case 'collapsed': return state.expanded === false;
    case 'checked': case 'expanded': case 'enabled': case 'focused': case 'selected': case 'pressed':
      return state[condition] === true;
    case 'text': return !!expected && [state.name, state.text].some(value => value.toLowerCase().includes(expected.toLowerCase()));
    case 'value': return !state.valueTruncated && state.value === expected;
    case 'changed': return !!original && compare(original, state).length > 0;
    default: return false;
  }
}

function setText(el: HTMLElement, value: string, append: boolean) {
  if (el.matches('[readonly],[aria-readonly=true]')) throw Error('Field is read only.');
  if (el.isContentEditable) {
    if (el.querySelector('input,textarea,button,iframe,select,img,[contenteditable=false]')) throw Error('Editor contains other controls.');
    const range = document.createRange();
    range.selectNodeContents(el);
    if (append) range.collapse(false);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    // Let rich text editors and the browser undo stack observe the input.
    if (document.execCommand(value ? 'insertText' : 'delete', false, value)) return;
    throw Error('Editor rejected text input.');
  }
  if (!(el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement &&
    ['text','search','url','email','tel','number'].includes(el.type))) throw Error('Choose an ordinary text field.');
  const text = (append ? el.value : '') + value;
  const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  if (!el.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: value, bubbles: true, cancelable: true }))) {
    throw Error('Input cancelled by the page.');
  }
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, text);
  el.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: value, bubbles: true, composed: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function keypress(el: HTMLElement, key: string) {
  const allowed = ['Enter','Escape','Tab','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End','PageUp','PageDown','Space','Backspace','Delete'];
  if (!allowed.includes(key)) throw Error('Use a single named navigation or editing key.');
  const init = { key: key === 'Space' ? ' ' : key, code: key, bubbles: true, cancelable: true };
  const proceed = el.dispatchEvent(new KeyboardEvent('keydown', init));
  if (proceed && key === 'Enter' && el instanceof HTMLInputElement && el.form) el.form.requestSubmit();
  else if (proceed && ['Space','Enter'].includes(key) && el.matches('button,summary,input[type=checkbox],a[href]')) el.click();
  el.dispatchEvent(new KeyboardEvent('keyup', init));
}

function mouse(el: Element, type: string, p: XY, buttons = 0, button = 0, detail = 0) {
  const init = { clientX: p.x, clientY: p.y, bubbles: true, composed: true, cancelable: true, view: window, button, buttons, detail };
  if (type.startsWith('mouse')) {
    el.dispatchEvent(new PointerEvent(type.replace('mouse','pointer'), { ...init, pointerType: 'mouse', pointerId: 1, isPrimary: true }));
  }
  el.dispatchEvent(new MouseEvent(type, init));
}

async function drag(el: HTMLElement, start: XY, end: XY, run: Run, nativeDrag: boolean) {
  if (end.x < 0 || end.x >= innerWidth || end.y < 0 || end.y >= innerHeight) throw Error('Drag end outside viewport.');
  const dataTransfer = new DataTransfer();
  const dragEvent = (target: Element, type: string, p: XY) => target.dispatchEvent(new DragEvent(type, {
    clientX: p.x, clientY: p.y, dataTransfer, bubbles: true, cancelable: true,
  }));
  mouse(el, 'mousedown', start, 1);
  let at = start;
  try {
    if (nativeDrag && !dragEvent(el, 'dragstart', start)) throw Error('Drag cancelled by the page.');
    for (let step = 1; step <= 10; step++) {
      await tick(run, 16);
      guard(run);
      at = { x: start.x + (end.x - start.x) * step / 10, y: start.y + (end.y - start.y) * step / 10 };
      const over = document.elementFromPoint(at.x, at.y) ?? el;
      mouse(over, 'mousemove', at, 1);
      if (nativeDrag) { dragEvent(over, 'dragenter', at); dragEvent(over, 'dragover', at); }
    }
    const drop = document.elementFromPoint(end.x, end.y);
    if (nativeDrag && drop) dragEvent(drop, 'drop', end);
  } finally {
    mouse(document.elementFromPoint(at.x, at.y) ?? el, 'mouseup', at);
    if (nativeDrag) dragEvent(el, 'dragend', at);
  }
}

function pair(text: string) {
  const parts = text.split(',').map(part => part.trim());
  if (parts.length !== 2 || parts.some(part => !/^-?\d{1,5}$/.test(part))) throw Error('Supply x,y as two integers.');
  return { x: Number(parts[0]), y: Number(parts[1]) };
}

async function perform(targets: Targets, el: HTMLElement, point: XY, args: Action, run: Run, before: State) {
  const { action, value } = args;
  if (action === 'scroll_to') return el.scrollIntoView({ block: 'center', behavior: 'instant' });
  if (action === 'hover') {
    for (const type of ['mouseover','mouseenter','mousemove']) mouse(el, type, point);
    return;
  }
  if (action === 'drag' || action === 'resize') {
    const box = el.getBoundingClientRect();
    const start = action === 'resize' && !isPoint(args.target) ? { x: box.right - 3, y: box.bottom - 3 } : point;
    if (!receives(el, start)) throw Error('Drag handle covered or outside viewport.');
    let end;
    if (action === 'resize') {
      const delta = pair(value);
      end = { x: start.x + delta.x, y: start.y + delta.y };
      const resize = getComputedStyle(el).resize;
      if (resize !== 'none') {
        if (resize !== 'vertical') el.style.width = Math.max(1, parseFloat(getComputedStyle(el).width) + delta.x) + 'px';
        if (resize !== 'horizontal') el.style.height = Math.max(1, parseFloat(getComputedStyle(el).height) + delta.y) + 'px';
        return;
      }
    } else if (value.includes(',')) end = pair(value);
    else {
      const drop = targets.resolve(value, true);
      if (!drop || !receives(drop, center(drop))) throw Error('Destination unavailable. Bring it into view first.');
      end = center(drop);
    }
    return drag(el, start, end, run, el.draggable);
  }
  if (action === 'set_slider') {
    const number = Number(value);
    if (!value.trim() || !Number.isFinite(number)) throw Error('Specify a numeric slider value.');
    if (el instanceof HTMLInputElement && el.type === 'range') {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    if (before.role !== 'slider') throw Error('Choose a slider.');
    const min = Number(before.min ?? 0), max = Number(before.max ?? 100);
    const fraction = (number - min) / (max - min);
    if (!(fraction >= 0 && fraction <= 1)) throw Error('Value outside slider range.');
    const r = el.getBoundingClientRect();
    return drag(el, point, el.getAttribute('aria-orientation') === 'vertical'
      ? { x: point.x, y: r.bottom - (r.height - 2) * fraction - 1 }
      : { x: r.left + 1 + (r.width - 2) * fraction, y: point.y }, run, false);
  }
  if (action === 'right_click') {
    mouse(el, 'mousedown', point, 2, 2);
    mouse(el, 'mouseup', point, 0, 2);
    mouse(el, 'contextmenu', point, 0, 2);
    return;
  }
  if (action === 'click' || action === 'double_click' || ['toggle','check','uncheck'].includes(action)) {
    const count = action === 'double_click' ? 2 : 1;
    for (let i = 1; i <= count; i++) {
      mouse(el, 'mousedown', point, 1, 0, i);
      if (!safe(el) || !receives(el, point)) throw Error('Target changed during interaction. Verify before retrying.');
      mouse(el, 'mouseup', point, 0, 0, i);
      mouse(el, 'click', point, 0, 0, i);
    }
    if (count === 2) mouse(el, 'dblclick', point, 0, 0, 2);
    return;
  }
  el.focus({ preventScroll: true });
  if (!safe(el) || !enabled(el)) throw Error('Control changed on focus.');
  if (action === 'focus') return;
  if (action === 'press_key') return keypress(el, value);
  if (action === 'fill' || action === 'type') return setText(el, value, action === 'type');
  if (action === 'select' && el instanceof HTMLSelectElement) {
    const matching = Array.from(el.options).filter(option => !option.matches(':disabled') && option.label === value);
    if (matching.length !== 1) throw Error('Choose one enabled option by its exact label.');
    el.selectedIndex = matching[0].index;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return;
  }
  throw Error('Unsupported action for this control.');
}

export class Controller {
  readonly targets = new Targets();
  private approval?: { el: HTMLElement; signature: string };

  async check(args: Expectation, run: Run) {
    const { target, condition, expected } = args;
    const deadline = performance.now() + (args.timeout_ms ?? 0);
    const initial = typeof target === 'string' ? this.targets.original(target) : undefined;
    if (condition === 'changed' && !initial) throw Error('Use a handle inspected before the change.');
    do {
      guard(run);
      const el = this.targets.resolve(target);
      const observed = el && state(el);
      const verified = meets(condition, expected, observed, initial);
      if (verified || performance.now() >= deadline) {
        return { verified, condition, observed: observed && el ? { id: this.targets.remember(el, observed), ...observed } : null, timedOut: !!args.timeout_ms && !verified,
          needsVision: observed?.tag === 'canvas' && !['state','visible','hidden','enabled','disabled','focused'].includes(condition) };
      }
      await tick(run, 100);
    } while (true);
  }

  async act(args: Action, approved: boolean, run: Run) {
    const { action, value, target } = args;
    const { el, point } = await ready(this.targets, target, run, action);
    guard(run);
    const before = state(el);
    if (action === 'check' || action === 'uncheck') {
      if (before.checked === undefined) throw Error('Expected a checkbox, switch or radio button.');
      if (before.checked === (action === 'check')) return { output: { dispatched: false, verified: true, observed: before } };
      if (before.role === 'radio' && action === 'uncheck') throw Error('Choose a different radio button.');
    }
    const link = el.closest<HTMLAnchorElement>('a[href]');
    if (link) {
      const url = new URL(link.href);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Error('Unsupported link.');
      if (action === 'click' && !isPoint(target) && !link.hasAttribute('download')
        && !/delete|unsubscribe|logout|signout|confirm|purchase|checkout|submit|publish/i.test(before.name)) {
        return { destination: url.href };
      }
    }
    const needsApproval = isPoint(target) || ['drag','resize','right_click','double_click'].includes(action)
      || ['check','uncheck','toggle','click'].includes(action) && el.localName !== 'summary'
      || action === 'press_key' && ['Enter','Space','Delete'].includes(value);
    if (needsApproval) {
      const signature = JSON.stringify([action, target, value, before.role, before.name, before.context, link?.href, isPoint(target) ? before.rect : null]);
      if (!approved) {
        this.approval = { el, signature };
        const verb = action === 'press_key' ? 'Press ' + value + ' on' : action.replaceAll('_', ' ');
        const where = isPoint(target) ? ' at (' + point.x + ', ' + point.y + ')' : '';
        return { approval: verb + ' “' + (before.name || before.role) + '”' + where + '? This can trigger a site action.' };
      }
      const prior = this.approval;
      this.approval = undefined;
      if (prior?.el !== el || prior.signature !== signature) throw Error('Control changed after approval. Inspect again.');
    }
    await perform(this.targets, el, point, args, run, before);
    // A dispatched event is not evidence that a site's application accepted it.
    await new Promise(resolve => setTimeout(resolve, 50));
    let current: HTMLElement | undefined = safe(el) && visible(el) ? el : undefined;
    if (!current && location.href === run.url && !isPoint(target)) {
      try { current = this.targets.resolve(target); }
      catch { /* The site redrew ambiguously. Never repeat an action to verify it. */ }
    }
    const observed = current ? this.targets.describe(current) : undefined;
    const changed = observed && compare(before, observed);
    let verified: boolean | null = null;
    if (observed) {
      if (action === 'focus') verified = observed.focused;
      if (action === 'fill' || action === 'type') {
        const actual = current!.isContentEditable ? current!.innerText : (current as HTMLInputElement).value;
        verified = action === 'fill' ? actual === value : actual.endsWith(value);
      }
      if (action === 'select') verified = observed.value === value;
      if (action === 'set_slider') verified = observed.value !== undefined && Number(observed.value) === Number(value);
      if (action === 'check' || action === 'uncheck') verified = observed.checked === (action === 'check');
      if (action === 'toggle') verified = !!changed?.some(field => ['checked','expanded','pressed','selected'].includes(field));
      if (action === 'resize') verified = observed.rect[2] !== before.rect[2] || observed.rect[3] !== before.rect[3];
      if (action === 'scroll_to') verified = receives(current!, center(current!));
    }
    return { output: { dispatched: action, verified, observed: observed ?? null, changed,
      updated: ['fill','type','select'].includes(action) ? verified : undefined } };
  }
}
