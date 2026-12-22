// What server-mode sign-in keeps in memory for the life of the process: the one-time setup token (until the
// first account exists) and the failed-login counter.

/** Failed-login counter, in memory: per address+email and per address. */
export class LoginLimiter {
  private readonly hits = new Map<string, { count: number; first: number }>();
  constructor(private readonly max: number, private readonly windowMs: number) {}

  private count(key: string, now: number): number {
    const h = this.hits.get(key);
    if (!h || now - h.first > this.windowMs) return 0;
    return h.count;
  }

  /** Seconds to wait when this address (or address+email) is over the limit, else 0. */
  blockedFor(ip: string, email: string, now = Date.now()): number {
    const pairOver = this.count(`${ip}|${email}`, now) >= this.max;
    const ipOver = this.count(ip, now) >= this.max * 10;
    if (!pairOver && !ipOver) return 0;
    const first = Math.min(...[`${ip}|${email}`, ip].map((k) => this.hits.get(k)?.first ?? now));
    return Math.max(1, Math.ceil((first + this.windowMs - now) / 1000));
  }

  fail(ip: string, email: string, now = Date.now()): void {
    for (const key of [`${ip}|${email}`, ip]) {
      const h = this.hits.get(key);
      if (!h || now - h.first > this.windowMs) this.hits.set(key, { count: 1, first: now });
      else h.count++;
    }
  }

  succeed(ip: string, email: string): void {
    this.hits.delete(`${ip}|${email}`);
  }
}

/** The sign-in state of one server run. */
export class AuthState {
  readonly limiter: LoginLimiter;
  /** The one-time token "deir office --mode server" prints while no account exists; gone once used. */
  setupToken: string | undefined;

  constructor(setupToken: string | undefined, loginLimit?: { max: number; windowMs: number }) {
    this.setupToken = setupToken;
    this.limiter = new LoginLimiter(loginLimit?.max ?? 5, loginLimit?.windowMs ?? 15 * 60 * 1000);
  }
}
