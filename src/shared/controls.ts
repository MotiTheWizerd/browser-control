// A reference belongs to a single document. A locator can be used again on a
// different document. Pixel locations are valid only for one captured view.
export interface Locator { role: string; name: string; context: string; selector: string }
export interface Point { capture: string; x: number; y: number }
export type TargetRef = string | Locator | Point;
export const operations = ['click','double_click','right_click','hover','focus','scroll_to','fill','type',
  'press_key','select','check','uncheck','toggle','drag','resize','set_slider'] as const;
export const conditions = ['state','visible','hidden','enabled','disabled','checked','unchecked','expanded',
  'collapsed','focused','selected','pressed','value','text','changed','loaded','url_contains','navigation'] as const;
export type Operation = typeof operations[number];
export type Condition = typeof conditions[number] | 'visual';

export interface Frame {
  capture: string;
  width: number;
  height: number;
  scrollX: number;
  scrollY: number;
  ratio: number;
  url: string;
  time: number;
}

declare global {
  interface Window { quillCapture?: Frame }
}
