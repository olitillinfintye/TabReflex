/** Sliding-window rate limiter. */
export class Limiter {
  private hits = new Map<string, number[]>();
  constructor(private max: number, private windowMs: number) {}

  allow(key: string): boolean {
    const now = Date.now();
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    const ok = recent.length < this.max;
    if (ok) recent.push(now);
    this.hits.set(key, recent);
    return ok;
  }

  forget(key: string) { this.hits.delete(key); }

  sweep() {
    const now = Date.now();
    for (const [key, times] of this.hits) if (now - times.at(-1)! >= this.windowMs) this.hits.delete(key);
  }
}
