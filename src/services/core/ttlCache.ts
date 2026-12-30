interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const store = new Map<string, CacheEntry<unknown>>();
const inflight = new Map<string, Promise<unknown>>();

export async function getCachedOrFetch<T>(
  key: string,
  ttlMs: number,
  fetcher: () => Promise<T>,
  forceRefresh = false
): Promise<T> {
  if (!forceRefresh) {
    const existing = store.get(key);
    if (existing && Date.now() < existing.expiresAt) {
      return existing.value as T;
    }
  }

  const running = inflight.get(key);
  if (running) {
    return running as Promise<T>;
  }

  const promise = fetcher()
    .then((val) => {
      store.set(key, { value: val, expiresAt: Date.now() + ttlMs });
      inflight.delete(key);
      return val;
    })
    .catch((err) => {
      inflight.delete(key);
      throw err;
    });

  inflight.set(key, promise);
  return promise;
}

export function invalidateCache(prefix: string): void {
  for (const key of store.keys()) {
    if (key.startsWith(prefix)) {
      store.delete(key);
    }
  }
}

export function clearAllCache(): void {
  store.clear();
}
