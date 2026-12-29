export const suggestions = {
  openai: ['gpt-5.4-mini', 'gpt-5.4', 'gpt-5.4-nano'],
  anthropic: ['claude-sonnet-4-6', 'claude-haiku-4-5', 'claude-opus-4-6'],
};
export type Provider = keyof typeof suggestions;

export function providerApi(provider: Provider, key: string) {
  const headers = new Headers();
  if (provider === 'anthropic') {
    headers.set('x-api-key', key);
    headers.set('anthropic-version', '2023-06-01');
    headers.set('anthropic-dangerous-direct-browser-access', 'true');
    return { base: 'https://api.anthropic.com/v1/', headers };
  }
  headers.set('Authorization', 'Bearer ' + key);
  return { base: 'https://api.openai.com/v1/', headers };
}

export async function listModels(provider: Provider, key: string, signal: AbortSignal) {
  const { base, headers } = providerApi(provider, key);
  const claude = provider === 'anthropic';
  const url = new URL('models', base);
  if (claude) url.searchParams.set('limit', '1000');
  const created = new Map<string, number>();
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
  while (true) {
    const response = await fetch(url, {
      headers, signal: timeout, credentials: 'omit', redirect: 'error', cache: 'no-store',
    });
    if (!response.ok) throw new Error(String(response.status));
    const page = await response.json();
    if (!Array.isArray(page?.data)) throw new Error('Invalid response');
    for (const model of page.data) {
      if (typeof model?.id !== 'string' || !model.id.trim()) continue;
      const date = claude ? Date.parse(model.created_at) : model.created * 1000;
      created.set(model.id, Number.isFinite(date) ? date : 0);
    }
    if (!claude || !page.has_more) break;
    if (!page.last_id || page.last_id === url.searchParams.get('after_id')) throw new Error('Invalid cursor');
    url.searchParams.set('after_id', page.last_id);
  }
  return [...created].sort(([a, timeA], [b, timeB]) =>
    timeB - timeA || a.localeCompare(b, 'en', { numeric: true })
  ).map(([id]) => id);
}
