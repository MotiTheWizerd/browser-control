export const ping = { type: 'extension.ping' } as const;
export const ready = { type: 'extension.ready' } as const;

export function hasType<T extends string>(
  message: unknown,
  type: T,
): message is { type: T } {
  return typeof message === 'object' && message !== null
    && 'type' in message && message.type === type;
}
