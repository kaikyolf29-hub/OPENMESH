import type { QuotaSnapshot } from "../contracts/index.js";
import { type Clock, systemClock } from "./clock.js";

/**
 * Remembers the last quota each credential reported (RPM/TPM/daily, from rate-limit headers via
 * `ProviderAdapter.readQuota`) and says when a credential is out of quota until its reset.
 */
export class QuotaTracker {
  private readonly snapshots = new Map<string, QuotaSnapshot>();
  private readonly blockedUntil = new Map<string, number>();
  private readonly clock: Clock;

  constructor(options: { clock?: Clock } = {}) {
    this.clock = options.clock ?? systemClock;
  }

  update(key: string, snapshot: QuotaSnapshot | undefined): void {
    if (!snapshot) return;
    this.snapshots.set(key, { ...this.snapshots.get(key), ...snapshot });
  }

  /** Marks a credential as out of quota until `untilMs` (epoch ms), e.g. after a 429. */
  markExhausted(key: string, untilMs: number): void {
    const current = this.blockedUntil.get(key) ?? 0;
    this.blockedUntil.set(key, Math.max(current, untilMs));
  }

  get(key: string): QuotaSnapshot | undefined {
    return this.snapshots.get(key);
  }

  /** True while the credential is known to have no requests or tokens left in its window. */
  isExhausted(key: string): boolean {
    const now = this.clock.now();
    const blocked = this.blockedUntil.get(key);
    if (blocked !== undefined) {
      if (now < blocked) return true;
      this.blockedUntil.delete(key);
    }
    const snap = this.snapshots.get(key);
    if (!snap) return false;
    const empty = snap.requestsRemaining === 0 || snap.tokensRemaining === 0;
    if (!empty) return false;
    if (snap.resetAt !== undefined && now >= snap.resetAt) {
      // Window is over: forget the stale counters.
      this.snapshots.delete(key);
      return false;
    }
    // Without a reset time we cannot know when it refills; trust the next response instead.
    return snap.resetAt !== undefined;
  }

  /** When an exhausted credential becomes usable again (epoch ms), if known. */
  availableAt(key: string): number | undefined {
    if (!this.isExhausted(key)) return undefined;
    return Math.max(this.blockedUntil.get(key) ?? 0, this.snapshots.get(key)?.resetAt ?? 0) || undefined;
  }
}
