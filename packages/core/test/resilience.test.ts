import { describe, expect, it } from "vitest";
import {
  CircuitBreaker,
  ConcurrencyLimiter,
  computeBackoff,
  FakeClock,
  parseDuration,
  parseRetryAfter,
  QuotaTracker,
} from "../src/resilience/index.js";

describe("circuit breaker (fake clock)", () => {
  it("opens after a streak of transient failures, half-opens after the cooldown, closes on success", () => {
    const clock = new FakeClock(0);
    const cb = new CircuitBreaker({ clock, failureThreshold: 3, openMs: 1000 });
    cb.recordFailure("k", { kind: "server" });
    cb.recordFailure("k", { kind: "timeout" });
    expect(cb.state("k")).toBe("closed");
    cb.recordFailure("k", { kind: "server" });
    expect(cb.state("k")).toBe("open");
    expect(cb.isAvailable("k")).toBe(false);

    clock.advance(999);
    expect(cb.state("k")).toBe("open");
    clock.advance(1);
    expect(cb.state("k")).toBe("half_open");
    // Only one probe at a time.
    expect(cb.tryAcquire("k")).toBe(true);
    expect(cb.tryAcquire("k")).toBe(false);
    cb.recordSuccess("k");
    expect(cb.state("k")).toBe("closed");
    expect(cb.snapshot("k").consecutiveFailures).toBe(0);
  });

  it("re-opens for longer when the half-open probe fails", () => {
    const clock = new FakeClock(0);
    const cb = new CircuitBreaker({ clock, failureThreshold: 1, openMs: 1000 });
    cb.recordFailure("k", { kind: "server" });
    clock.advance(1000);
    expect(cb.tryAcquire("k")).toBe(true);
    cb.recordFailure("k", { kind: "server" });
    expect(cb.state("k")).toBe("open");
    clock.advance(1000);
    expect(cb.state("k")).toBe("open");
    clock.advance(1000);
    expect(cb.state("k")).toBe("half_open");
  });

  it("respects Retry-After on rate limits and opens long on no credit / bad key", () => {
    const clock = new FakeClock(0);
    const cb = new CircuitBreaker({ clock, longOpenMs: 60_000 });
    cb.recordFailure("rl", { kind: "rate_limit", retryAfterMs: 5000 });
    expect(cb.openUntil("rl")).toBe(5000);
    cb.recordFailure("nc", { kind: "no_credit" });
    cb.recordFailure("auth", { kind: "auth" });
    clock.advance(5000);
    expect(cb.state("rl")).toBe("half_open");
    expect(cb.state("nc")).toBe("open");
    expect(cb.state("auth")).toBe("open");
    clock.advance(55_000);
    expect(cb.state("nc")).toBe("half_open");
  });

  it("ignores failures that say nothing about the credential", () => {
    const cb = new CircuitBreaker({ failureThreshold: 1 });
    cb.recordFailure("k", { kind: "busy" });
    cb.recordFailure("k", { kind: "bad_request" });
    cb.recordFailure("k", { kind: "cancelled" });
    expect(cb.state("k")).toBe("closed");
  });
});

describe("backoff and Retry-After", () => {
  it("grows exponentially with full jitter and a cap", () => {
    const max = (attempt: number) =>
      computeBackoff(attempt, { baseMs: 100, maxMs: 1000, random: () => 0.999999 });
    expect([1, 2, 3, 4, 5].map(max)).toEqual([99, 199, 399, 799, 999]);
    expect(computeBackoff(3, { baseMs: 100, random: () => 0 })).toBe(0);
  });

  it("parses seconds and HTTP dates", () => {
    expect(parseRetryAfter("3")).toBe(3000);
    expect(parseRetryAfter("1.5")).toBe(1500);
    const now = Date.parse("2026-12-04T00:00:00Z");
    expect(parseRetryAfter("Fri, 04 Dec 2026 00:00:10 GMT", now)).toBe(10_000);
    expect(parseRetryAfter("garbage")).toBeUndefined();
    expect(parseRetryAfter(null)).toBeUndefined();
  });

  it("parses rate-limit reset durations", () => {
    expect(parseDuration("1s")).toBe(1000);
    expect(parseDuration("6m0s")).toBe(360_000);
    expect(parseDuration("20ms")).toBe(20);
    expect(parseDuration("1h2m3.5s")).toBe(3_723_500);
    expect(parseDuration("2")).toBe(2000);
    expect(parseDuration("soon")).toBeUndefined();
  });
});

describe("quota tracker", () => {
  it("marks a credential exhausted until the window resets", () => {
    const clock = new FakeClock(1000);
    const q = new QuotaTracker({ clock });
    q.update("k", { requestsLimit: 30, requestsRemaining: 0, resetAt: 61_000, window: "minute" });
    expect(q.isExhausted("k")).toBe(true);
    expect(q.availableAt("k")).toBe(61_000);
    clock.advance(60_000);
    expect(q.isExhausted("k")).toBe(false);
  });

  it("supports explicit blocks after a 429", () => {
    const clock = new FakeClock(0);
    const q = new QuotaTracker({ clock });
    q.markExhausted("k", 500);
    expect(q.isExhausted("k")).toBe(true);
    clock.advance(500);
    expect(q.isExhausted("k")).toBe(false);
  });

  it("does not block on remaining > 0 or unknown reset", () => {
    const q = new QuotaTracker();
    q.update("a", { requestsRemaining: 4, tokensRemaining: 1000 });
    q.update("b", { tokensRemaining: 0 });
    expect(q.isExhausted("a")).toBe(false);
    expect(q.isExhausted("b")).toBe(false);
  });
});

describe("concurrency limiter", () => {
  it("queues beyond the limit and serves in order", async () => {
    const limiter = new ConcurrencyLimiter(() => 1);
    const order: string[] = [];
    const r1 = await limiter.acquire("ignis");
    const p2 = limiter.acquire("ignis").then((r) => {
      order.push("second");
      return r;
    });
    const p3 = limiter.acquire("ignis").then((r) => {
      order.push("third");
      return r;
    });
    expect(limiter.queued("ignis")).toBe(2);
    r1();
    const r2 = await p2;
    r2();
    (await p3)();
    expect(order).toEqual(["second", "third"]);
    expect(limiter.inFlight("ignis")).toBe(0);
  });

  it("drops a waiter when its signal aborts", async () => {
    const limiter = new ConcurrencyLimiter(() => 1);
    const release = await limiter.acquire("k");
    const controller = new AbortController();
    const waiting = limiter.acquire("k", controller.signal);
    controller.abort(new Error("stop"));
    await expect(waiting).rejects.toThrow("stop");
    expect(limiter.queued("k")).toBe(0);
    release();
    expect(limiter.inFlight("k")).toBe(0);
  });
});
