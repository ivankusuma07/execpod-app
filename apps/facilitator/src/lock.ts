import postgres from "postgres";

/** Serializes settlements: only one settle tx is in flight per facilitator key (Section 17). */
export interface SettleLock {
  run<T>(fn: () => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** In-process mutex. Enough for a single instance; use the Postgres lock across processes. */
export function memoryLock(): SettleLock {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    run<T>(fn: () => Promise<T>): Promise<T> {
      const next = tail.then(fn, fn);
      tail = next.catch(() => undefined);
      return next;
    },
    async close() {},
  };
}

/** Postgres session advisory lock; key derived from the facilitator address. */
export function postgresLock(databaseUrl: string, address: string): SettleLock {
  const sql = postgres(databaseUrl, { max: 1, idle_timeout: 30 });
  const key = BigInt.asIntN(64, BigInt(address.slice(0, 18)));
  const local = memoryLock();
  return {
    run<T>(fn: () => Promise<T>): Promise<T> {
      return local.run(
        () =>
          sql.begin(async (tx) => {
            await tx`select pg_advisory_xact_lock(${key.toString()}::bigint)`;
            return fn();
          }) as Promise<T>,
      );
    },
    async close() {
      await sql.end({ timeout: 5 });
    },
  };
}
