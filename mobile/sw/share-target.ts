/**
 * Web Share Target: another app shares screenshots, text or a link to the
 * installed PWA. The service worker parks them in Cache Storage, the import
 * screen picks them up once. The `rd-user-` prefix makes logout wipe them too.
 */
export const SHARE_TARGET_PATH = '/share-target';
const SHARE_CACHE = 'rd-user-share';
const META_KEY = '/__share/meta';
const MAX_SHARED_FILES = 5;
const MAX_AGE_MS = 10 * 60 * 1000;

export interface SharedContent {
  files: Blob[];
  text: string;
}

export async function storeShare(storage: CacheStorage, form: FormData, now = Date.now()): Promise<void> {
  await storage.delete(SHARE_CACHE);
  const cache = await storage.open(SHARE_CACHE);
  const files = form
    .getAll('files')
    .filter((entry): entry is File => typeof entry !== 'string')
    .slice(0, MAX_SHARED_FILES);
  await Promise.all(files.map((file, i) =>
    cache.put(`/__share/file-${i}`, new Response(file, { headers: { 'Content-Type': file.type } }))));
  const text = ['text', 'url']
    .map((name) => form.get(name))
    .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
    .join('\n');
  await cache.put(META_KEY, new Response(JSON.stringify({ text, files: files.length, at: now })));
}

/** Returns what was shared and removes it. Stale shares are dropped. */
export async function takeShare(storage: CacheStorage, now = Date.now()): Promise<SharedContent | null> {
  if (!(await storage.has(SHARE_CACHE))) return null;
  const cache = await storage.open(SHARE_CACHE);
  const meta = (await (await cache.match(META_KEY))?.json()) as
    | { text: string; files: number; at: number }
    | undefined;
  const files: Blob[] = [];
  for (let i = 0; i < (meta?.files ?? 0); i += 1) {
    const response = await cache.match(`/__share/file-${i}`);
    if (response) files.push(await response.blob());
  }
  await storage.delete(SHARE_CACHE);
  if (!meta || now - meta.at > MAX_AGE_MS) return null;
  return { files, text: meta.text };
}
