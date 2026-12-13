/**
 * Small in-memory failure counter for the access-code endpoint.
 *
 * It lives in the server instance's memory, so it is per-instance and resets
 * on cold start. It still stops a single client from brute-forcing the code
 * through one warm instance; add a Vercel Firewall rate-limit rule on
 * /api/access for a limit that holds across instances.
 */
export type FailureLimiterOptions = {
  /** Window length in ms. */
  windowMs: number;
  /** Failed attempts allowed per key inside the window. */
  maxPerKey: number;
  /** Failed attempts allowed across all keys inside the window. */
  maxGlobal: number;
};

type Entry = { count: number; resetAt: number };

export function createFailureLimiter(opts: FailureLimiterOptions) {
  const perKey = new Map<string, Entry>();
  let global: Entry = { count: 0, resetAt: 0 };

  function current(entry: Entry | undefined, now: number): Entry {
    if (!entry || entry.resetAt <= now) return { count: 0, resetAt: now + opts.windowMs };
    return entry;
  }

  function prune(now: number) {
    if (perKey.size < 5000) return;
    for (const [k, v] of perKey) if (v.resetAt <= now) perKey.delete(k);
  }

  return {
    /** Returns seconds to wait if the key is blocked, otherwise 0. */
    blockedFor(key: string, now = Date.now()): number {
      const k = current(perKey.get(key), now);
      const g = current(global, now);
      if (k.count >= opts.maxPerKey) return Math.ceil((k.resetAt - now) / 1000);
      if (g.count >= opts.maxGlobal) return Math.ceil((g.resetAt - now) / 1000);
      return 0;
    },
    recordFailure(key: string, now = Date.now()) {
      prune(now);
      const k = current(perKey.get(key), now);
      k.count += 1;
      perKey.set(key, k);
      global = current(global, now);
      global.count += 1;
    },
    reset(key: string) {
      perKey.delete(key);
    },
  };
}

/** Best-effort client IP from proxy headers (Vercel sets x-forwarded-for / x-real-ip). */
export function clientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim() || "unknown";
  return headers.get("x-real-ip")?.trim() || "unknown";
}
