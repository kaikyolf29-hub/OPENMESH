/**
 * Small LRU map used by adapters that must hand provider-only state back on the next turn while
 * clients speak plain OpenAI format (which has no place for it): Anthropic thinking blocks before
 * a tool call, Gemini `thoughtSignature`s. Keyed by tool call id. In memory only: after a restart
 * adapters fall back to what the provider accepts without it.
 */
export class LruCache<V> {
  private readonly map = new Map<string, V>();

  constructor(private readonly maxEntries = 2000) {}

  get(key: string): V | undefined {
    const value = this.map.get(key);
    if (value !== undefined) {
      this.map.delete(key);
      this.map.set(key, value);
    }
    return value;
  }

  set(key: string, value: V): void {
    this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  get size(): number {
    return this.map.size;
  }
}
