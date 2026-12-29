import type { Provider } from './models.js';

// Chrome storage is JSON-only. Store only encrypted values there, and keep
// the non-exportable CryptoKey in this extension origin's IndexedDB.
type Credential = { iv: number[]; ciphertext: number[] };
const slot = (provider: Provider) => provider + 'Credential';
const encoder = new TextEncoder();
let keyPromise: Promise<CryptoKey> | undefined;

async function loadKey() {
  // Generate before opening the DB so creation and insertion are one atomic
  // upgrade, even if two chat windows save their first key at the same time.
  const candidate = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
  return new Promise<CryptoKey>((resolve, reject) => {
    const db = indexedDB.open('writing-assistant-credentials', 1);
    db.onupgradeneeded = () => db.result.createObjectStore('keys').add(candidate, 'device');
    db.onerror = () => reject(db.error);
    db.onsuccess = () => {
      const request = db.result.transaction('keys').objectStore('keys').get('device');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      db.result.close();
    };
  });
}

function deviceKey() {
  return keyPromise ??= loadKey().catch(error => {
    keyPromise = undefined;
    throw error;
  });
}

export function hasCredential(prefs: Record<string, unknown>, provider: Provider) {
  return !!prefs[slot(provider)];
}

export async function readCredential(provider: Provider) {
  const name = slot(provider);
  const stored = (await chrome.storage.local.get(name))[name] as Credential | undefined;
  if (!stored) return;
  const data = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: new Uint8Array(stored.iv), additionalData: encoder.encode(provider) },
    await deviceKey(), new Uint8Array(stored.ciphertext),
  );
  return new TextDecoder().decode(data);
}

export async function savePreferences(prefs: Record<string, string>, keys: Partial<Record<Provider, string>>) {
  await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  const changes: Record<string, Credential> = {};
  for (const provider of Object.keys(keys) as Provider[]) {
    const secret = keys[provider]?.trim();
    if (!secret) continue;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: encoder.encode(provider) },
      await deviceKey(), encoder.encode(secret),
    );
    changes[slot(provider)] = { iv: [...iv], ciphertext: [...new Uint8Array(encrypted)] };
  }
  await chrome.storage.local.set({ ...prefs, ...changes });
}

export async function forgetCredential(provider: Provider) {
  await chrome.storage.local.remove(slot(provider));
  await chrome.storage.session.remove([provider, provider + 'Models']);
}
