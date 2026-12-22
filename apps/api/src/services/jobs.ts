import { and, eq, inArray, sql } from "drizzle-orm";
import { canTransition, type JobState } from "@execpod/shared";
import type { Db } from "../db/client.js";
import { jobEvents, jobs, type JobRow, type NewJobRow } from "../db/schema.js";

export class TransitionError extends Error {
  constructor(
    readonly jobId: string,
    readonly from: JobState[],
    readonly to: JobState,
  ) {
    super(`job ${jobId}: cannot transition ${from.join("|")} -> ${to}`);
  }
}

/** States that still hold a worker slot (capacity / per-wallet concurrency). */
export const ACTIVE_STATES: JobState[] = ["payment_verified", "queued", "running"];

export class JobRepo {
  constructor(private readonly db: Db) {}

  async insert(row: NewJobRow): Promise<JobRow> {
    return this.db.transaction(async (tx) => {
      const [created] = await tx.insert(jobs).values(row).returning();
      await tx.insert(jobEvents).values({
        jobId: row.jobId,
        fromState: "awaiting_payment",
        toState: row.state,
        detail: null,
      });
      return created!;
    });
  }

  async get(jobId: `0x${string}`): Promise<JobRow | null> {
    const [r] = await this.db.select().from(jobs).where(eq(jobs.jobId, jobId)).limit(1);
    return r ?? null;
  }

  async byIdempotency(requester: `0x${string}`, key: string): Promise<JobRow | null> {
    const [r] = await this.db
      .select()
      .from(jobs)
      .where(
        and(
          eq(jobs.requester, requester),
          eq(jobs.idempotencyKey, key),
          sql`${jobs.createdAt} > now() - interval '24 hours'`,
        ),
      )
      .limit(1);
    return r ?? null;
  }

  async countActive(filter: { templateId?: string; requester?: `0x${string}` }): Promise<number> {
    const conds = [inArray(jobs.state, ACTIVE_STATES)];
    if (filter.templateId) conds.push(eq(jobs.templateId, filter.templateId));
    if (filter.requester) conds.push(eq(jobs.requester, filter.requester));
    const [r] = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(jobs)
      .where(and(...conds));
    return r?.n ?? 0;
  }

  /** Jobs the orchestrator must drive forward (non-terminal, retry time reached). */
  async pending(limit = 50): Promise<JobRow[]> {
    return this.db
      .select()
      .from(jobs)
      .where(
        and(
          inArray(jobs.state, [
            "payment_verified",
            "queued",
            "running",
            "completed",
            "timeout",
            "failed_infra",
            "failed_user",
            "settling",
            "settle_failed",
            "settled",
            "receipt_failed",
          ]),
          sql`(${jobs.nextAttemptAt} is null or ${jobs.nextAttemptAt} <= now())`,
        ),
      )
      .orderBy(jobs.createdAt)
      .limit(limit);
  }

  /**
   * The only way to change a job's state: checks the state machine, uses the current state as an
   * optimistic lock, and logs the transition to job_events in the same transaction.
   */
  async transition(
    jobId: `0x${string}`,
    from: JobState | JobState[],
    to: JobState,
    patch: Partial<NewJobRow> = {},
    detail: Record<string, unknown> | null = null,
  ): Promise<JobRow> {
    const froms = Array.isArray(from) ? from : [from];
    if (!froms.every((f) => canTransition(f, to))) throw new TransitionError(jobId, froms, to);
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(jobs)
        .set({ ...patch, state: to, updatedAt: new Date() })
        .where(and(eq(jobs.jobId, jobId), inArray(jobs.state, froms)))
        .returning();
      if (!row) throw new TransitionError(jobId, froms, to);
      const prev = froms.length === 1 ? froms[0]! : "?";
      await tx.insert(jobEvents).values({ jobId, fromState: prev, toState: to, detail });
      return row;
    });
  }

  /** Update non-state fields (retry bookkeeping) while the job stays in `state`. */
  async patch(jobId: `0x${string}`, state: JobState, patch: Partial<NewJobRow>): Promise<JobRow | null> {
    const [row] = await this.db
      .update(jobs)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(jobs.jobId, jobId), eq(jobs.state, state)))
      .returning();
    return row ?? null;
  }

  async events(jobId: `0x${string}`) {
    return this.db.select().from(jobEvents).where(eq(jobEvents.jobId, jobId)).orderBy(jobEvents.id);
  }
}
