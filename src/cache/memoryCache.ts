type Entry<V> = {
  value: V;
  expireAt: number; // epoch ms
};

export class MemoryCache<V> {
  private store = new Map<string, Entry<V>>();
  private defaultTtlMs: number;

  constructor(defaultTtlMs: number = 5 * 60 * 1000) {
    this.defaultTtlMs = defaultTtlMs;
  }

  get(key: string): V | undefined {
    const e = this.store.get(key);
    if (!e) return undefined;
    if (Date.now() >= e.expireAt) {
      this.store.delete(key);
      return undefined;
    }
    return e.value;
  }

  set(key: string, value: V, ttlMs?: number): void {
    const expireAt = Date.now() + (ttlMs ?? this.defaultTtlMs);
    this.store.set(key, { value, expireAt });
  }

  getOrSet(key: string, producer: () => Promise<V>, ttlMs?: number): Promise<V> {
    const existing = this.get(key);
    if (existing !== undefined) return Promise.resolve(existing);
    return producer().then((v) => {
      this.set(key, v, ttlMs);
      return v;
    });
  }

  delete(key: string): void {
    this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
  }
}

