import type { Attachment } from '../popup/images.js';

// Keep the provider schema, runtime checks and handler argument types together.
type Field<T> = { schema: object; parse: (input: unknown) => T };
type Fields = Record<string, Field<unknown>>;
type Parsed<F extends Fields> = { [K in keyof F]: ReturnType<F[K]['parse']> };

export function text(max = 500): Field<string> {
  return { schema: { type: 'string' }, parse(value) {
    if (typeof value !== 'string' || value.length > max) throw Error('Expected text up to ' + max + ' characters.');
    return value;
  } };
}
export function choice<const T extends string>(...values: T[]): Field<T> {
  return { schema: { type: 'string', enum: values }, parse(value) {
    if (typeof value !== 'string' || !values.includes(value as T)) throw Error('Choose one of ' + values.join(', '));
    return value as T;
  } };
}
export function integer(min: number, max: number): Field<number> {
  return { schema: { type: 'integer' }, parse(value) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
      throw Error('Expected an integer from ' + min + ' to ' + max);
    }
    return value;
  } };
}
export function record<F extends Fields>(fields: F): Field<Parsed<F>> {
  const entries = Object.entries(fields);
  const properties = Object.fromEntries(entries.map(([key, field]) => [key, field.schema]));
  return { schema: { type: 'object', properties, required: Object.keys(fields), additionalProperties: false },
    parse(value) {
      if (!value || typeof value !== 'object' || Array.isArray(value)
        || Object.keys(value).some(key => !Object.hasOwn(fields, key))) throw Error('Invalid tool arguments.');
      return Object.fromEntries(entries.map(([key, field]) => [key, field.parse((value as Record<string, unknown>)[key])])) as Parsed<F>;
    } };
}
export function list<T>(field: Field<T>, max: number): Field<T[]> {
  return { schema: { type: 'array', items: field.schema }, parse(value) {
    if (!Array.isArray(value) || !value.length || value.length > max) throw Error('Supply 1 to ' + max + ' entries.');
    return value.map(field.parse);
  } };
}

export class VisualResult {
  constructor(readonly data: unknown, readonly images: Attachment[]) {}
}

export class Registry {
  private readonly entries = new Map<string, { description: string; parameters: object; run: (args: unknown) => Promise<unknown> }>();

  add<F extends Fields>(name: string, description: string, fields: F, run: (args: Parsed<F>) => Promise<unknown>) {
    if (this.entries.has(name)) throw Error('Duplicate tool ' + name);
    const params = record(fields);
    this.entries.set(name, { description, parameters: params.schema, run: async args => run(params.parse(args)) });
  }

  definitions(claude: boolean) {
    return Array.from(this.entries, ([name, { description, parameters }]) => claude
      ? { name, description, input_schema: parameters }
      : { type: 'function', name, description, parameters, strict: true });
  }

  async call(name: string, args: unknown) {
    const tool = this.entries.get(name);
    if (!tool) throw Error('Unknown browser tool.');
    return tool.run(args);
  }
}

export interface BrowserAgent {
  instructions: string;
  registry: Registry;
  call(name: string, args: unknown): Promise<unknown>;
}

export function oneOf<T extends readonly Field<unknown>[]>(...variants: T): Field<ReturnType<T[number]['parse']>> {
  return {
    schema: { anyOf: variants.map(option => option.schema) },
    parse(input) {
      for (const option of variants) {
        try { return option.parse(input) as ReturnType<T[number]['parse']>; }
        catch { /* Try the next supported shape. */ }
      }
      throw Error('Expected a handle, a scoped locator or coordinates from a recent screenshot.');
    },
  };
}
