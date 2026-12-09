'use strict';

// A small in-process limiter keeps registration and login brute-force attempts
// bounded on a single-instance deployment. Production multi-instance hosting
// should move this counter to the shared database or hosting provider's edge.
class RateLimiter {
  constructor(options = {}) {
    this.windowMs = Number(options.windowMs) || 60_000;
    this.max = Number(options.max) || 8;
    this.maxKeys = Number(options.maxKeys) || 20_000;
    this.entries = new Map();
  }

  consume(key, now = Date.now()) {
    const normalized = String(key || 'unknown').slice(0, 240);
    let entry = this.entries.get(normalized);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + this.windowMs };
      this.entries.set(normalized, entry);
    }
    entry.count++;
    if (this.entries.size > this.maxKeys) this.prune(now);
    return {
      allowed: entry.count <= this.max,
      remaining: Math.max(0, this.max - entry.count),
      retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }

  prune(now = Date.now()) {
    for (const [key, entry] of this.entries) {
      if (entry.resetAt <= now) this.entries.delete(key);
    }
    while (this.entries.size > this.maxKeys) this.entries.delete(this.entries.keys().next().value);
  }
}

module.exports = { RateLimiter };
