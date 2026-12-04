import type { FailureKind, ProviderFailure } from "../contracts/index.js";
import { type Clock, systemClock } from "./clock.js";

export type CircuitState = "closed" | "open" | "half_open";

export interface CircuitBreakerOptions {
  /** Consecutive transient failures (timeout/server) that open the circuit. */
  failureThreshold?: number;
  /** How long a circuit stays open after transient failures or `unavailable`. */
  openMs?: number;
  /** Open time after a 429 without Retry-After. */
  rateLimitOpenMs?: number;
  /** Open time for failures that rarely fix themselves soon: no credit, bad key. */
  longOpenMs?: number;
  /** Each failed half-open probe multiplies the open time, up to this cap. */
  maxOpenMs?: number;
  clock?: Clock;
}

export interface CircuitSnapshot {
  state: CircuitState;
  consecutiveFailures: number;
  /** Epoch ms when an open circuit allows a probe again. */
  openUntil?: number;
  lastFailure?: FailureKind;
}

interface Entry {
  state: CircuitState;
  failures: number;
  openUntil: number;
  /** Consecutive times the circuit opened without a success in between. */
  trips: number;
  probeInFlight: boolean;
  lastFailure?: FailureKind;
}

/** Failures that say nothing about the health of the credential. */
const NEUTRAL: ReadonlySet<FailureKind> = new Set(["busy", "bad_request", "cancelled"]);

/**
 * Circuit breaker per credential (closed -> open -> half-open), docs/SPEC.md section 6.
 * - closed: calls go through; transient failures are counted.
 * - open: calls are skipped until `openUntil`.
 * - half-open: one probe call is allowed; success closes, failure opens again (longer).
 */
export class CircuitBreaker {
  private readonly entries = new Map<string, Entry>();
  private readonly failureThreshold: number;
  private readonly openMs: number;
  private readonly rateLimitOpenMs: number;
  private readonly longOpenMs: number;
  private readonly maxOpenMs: number;
  private readonly clock: Clock;

  constructor(options: CircuitBreakerOptions = {}) {
    this.failureThreshold = options.failureThreshold ?? 3;
    this.openMs = options.openMs ?? 30_000;
    this.rateLimitOpenMs = options.rateLimitOpenMs ?? 15_000;
    this.longOpenMs = options.longOpenMs ?? 3_600_000;
    this.maxOpenMs = options.maxOpenMs ?? 600_000;
    this.clock = options.clock ?? systemClock;
  }

  private entry(key: string): Entry {
    let e = this.entries.get(key);
    if (!e) {
      e = { state: "closed", failures: 0, openUntil: 0, trips: 0, probeInFlight: false };
      this.entries.set(key, e);
    }
    return e;
  }

  /** Current state, moving open -> half-open when the open time is over. */
  state(key: string): CircuitState {
    const e = this.entries.get(key);
    if (!e) return "closed";
    if (e.state === "open" && this.clock.now() >= e.openUntil) {
      e.state = "half_open";
      e.probeInFlight = false;
    }
    return e.state;
  }

  /** Whether a call may be made now, without reserving anything. */
  isAvailable(key: string): boolean {
    const state = this.state(key);
    if (state === "closed") return true;
    if (state === "half_open") return !this.entry(key).probeInFlight;
    return false;
  }

  /**
   * Reserves the right to call. In half-open state only one caller gets `true` (the probe)
   * until it reports success or failure.
   */
  tryAcquire(key: string): boolean {
    if (!this.isAvailable(key)) return false;
    const e = this.entry(key);
    if (e.state === "half_open") e.probeInFlight = true;
    return true;
  }

  /** Gives back a half-open probe that ended without a verdict (e.g. cancelled). */
  release(key: string): void {
    const e = this.entries.get(key);
    if (e?.state === "half_open") e.probeInFlight = false;
  }

  recordSuccess(key: string): void {
    const e = this.entry(key);
    e.state = "closed";
    e.failures = 0;
    e.trips = 0;
    e.openUntil = 0;
    e.probeInFlight = false;
  }

  recordFailure(key: string, failure: ProviderFailure): void {
    const e = this.entry(key);
    if (NEUTRAL.has(failure.kind)) {
      if (e.state === "half_open") e.probeInFlight = false;
      return;
    }
    e.lastFailure = failure.kind;
    e.failures += 1;

    switch (failure.kind) {
      case "rate_limit":
        this.open(e, failure.retryAfterMs ?? this.rateLimitOpenMs, false);
        return;
      case "no_credit":
      case "auth":
        this.open(e, this.longOpenMs, false);
        return;
      case "unavailable":
        this.open(e, this.openMs, true);
        return;
      default:
        // timeout / server: transient, open only after a streak (or at once when probing).
        if (e.state === "half_open" || e.failures >= this.failureThreshold) this.open(e, this.openMs, true);
    }
  }

  snapshot(key: string): CircuitSnapshot {
    const state = this.state(key);
    const e = this.entries.get(key);
    if (!e) return { state, consecutiveFailures: 0 };
    const snap: CircuitSnapshot = { state, consecutiveFailures: e.failures };
    if (state === "open") snap.openUntil = e.openUntil;
    if (e.lastFailure) snap.lastFailure = e.lastFailure;
    return snap;
  }

  /** Epoch ms when an open circuit will allow a probe, or undefined when not open. */
  openUntil(key: string): number | undefined {
    return this.state(key) === "open" ? this.entry(key).openUntil : undefined;
  }

  private open(e: Entry, baseMs: number, escalate: boolean): void {
    const ms = escalate ? Math.min(this.maxOpenMs, baseMs * 2 ** e.trips) : baseMs;
    e.trips += 1;
    e.state = "open";
    e.openUntil = this.clock.now() + ms;
    e.probeInFlight = false;
  }
}
