import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  customType,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/** bytea columns hold hashes/addresses as raw bytes; the app reads and writes 0x-hex strings. */
const bytea = customType<{ data: `0x${string}`; driverData: Buffer }>({
  dataType: () => "bytea",
  toDriver: (v) => Buffer.from(v.slice(2), "hex"),
  fromDriver: (v) => `0x${Buffer.from(v).toString("hex")}`,
});

const tsz = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const jobs = pgTable(
  "jobs",
  {
    jobId: bytea("job_id").primaryKey(),
    chainId: integer("chain_id").notNull(),
    templateId: text("template_id").notNull(),
    templateVersion: text("template_version").notNull(),
    model: text("model").notNull(),
    gpuType: text("gpu_type").notNull(),
    requester: bytea("requester").notNull(),
    idempotencyKey: uuid("idempotency_key").notNull(),
    params: jsonb("params").$type<Record<string, unknown>>().notNull(),
    inputRef: text("input_ref").notNull(),
    inputHash: bytea("input_hash").notNull(),
    inputBytes: integer("input_bytes").notNull(),
    maxUsdgBase: bigint("max_usdg_base", { mode: "bigint" }).notNull(),
    pricePerSecBase: bigint("price_per_sec_base", { mode: "bigint" }).notNull(),
    minJobFeeBase: bigint("min_job_fee_base", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    effectiveTimeoutSec: integer("effective_timeout_sec").notNull(),
    permit2Nonce: numeric("permit2_nonce").notNull(),
    permit2Deadline: bigint("permit2_deadline", { mode: "bigint" }).notNull(),
    /** Full x402 PaymentPayload + requirements; kept only until settlement is final. */
    paymentPayload: jsonb("payment_payload").$type<Record<string, unknown> | null>(),
    paymentRequirements: jsonb("payment_requirements").$type<Record<string, unknown>>().notNull(),
    accessTokenHash: bytea("access_token_hash").notNull(),
    state: text("state").notNull(),
    exitStatus: text("exit_status"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    /** Runpod job handle, "<endpoint_id>:<job_id>". */
    workerCallId: text("worker_call_id"),
    startedAt: tsz("started_at"),
    finishedAt: tsz("finished_at"),
    durationMs: integer("duration_ms"),
    loadMs: integer("load_ms"),
    runMs: integer("run_ms"),
    metrics: jsonb("metrics").$type<Record<string, unknown>>(),
    costBase: bigint("cost_base", { mode: "bigint" }),
    outputRef: text("output_ref"),
    outputHash: bytea("output_hash"),
    outputBytes: integer("output_bytes"),
    outputContentType: text("output_content_type"),
    outputFilename: text("output_filename"),
    paymentTx: bytea("payment_tx"),
    receiptTx: bytea("receipt_tx"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: tsz("next_attempt_at"),
    createdAt: tsz("created_at").notNull().defaultNow(),
    updatedAt: tsz("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("jobs_requester_idempotency").on(t.requester, t.idempotencyKey),
    index("jobs_state").on(t.state),
    index("jobs_template_state").on(t.templateId, t.state),
    index("jobs_requester_state").on(t.requester, t.state),
  ],
);

export const jobEvents = pgTable(
  "job_events",
  {
    id: bigserial("id", { mode: "bigint" }).primaryKey(),
    jobId: bytea("job_id").notNull(),
    fromState: text("from_state").notNull(),
    toState: text("to_state").notNull(),
    at: tsz("at").notNull().defaultNow(),
    detail: jsonb("detail").$type<Record<string, unknown>>(),
  },
  (t) => [index("job_events_job").on(t.jobId)],
);

export const uploads = pgTable("uploads", {
  inputRef: text("input_ref").primaryKey(),
  templateId: text("template_id").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  contentType: text("content_type").notNull(),
  expiresAt: tsz("expires_at").notNull(),
  usedByJob: bytea("used_by_job"),
  createdAt: tsz("created_at").notNull().defaultNow(),
});

export const receiptsIndex = pgTable(
  "receipts_index",
  {
    jobId: bytea("job_id").primaryKey(),
    chainId: integer("chain_id").notNull(),
    blockNumber: bigint("block_number", { mode: "bigint" }).notNull(),
    logIndex: integer("log_index").notNull(),
    txHash: bytea("tx_hash").notNull(),
    requester: bytea("requester").notNull(),
    templateIdHash: bytea("template_id_hash").notNull(),
    status: integer("status").notNull(),
    inputHash: bytea("input_hash").notNull(),
    outputHash: bytea("output_hash").notNull(),
    paymentTx: bytea("payment_tx").notNull(),
    durationMs: integer("duration_ms").notNull(),
    costBase: bigint("cost_base", { mode: "bigint" }).notNull(),
    gpuType: text("gpu_type").notNull(),
    recordedAt: tsz("recorded_at").notNull(),
  },
  (t) => [
    index("receipts_block").on(t.blockNumber, t.logIndex),
    index("receipts_requester").on(t.requester),
    index("receipts_template").on(t.templateIdHash),
  ],
);

export const indexerState = pgTable("indexer_state", {
  name: text("name").primaryKey(),
  lastBlock: bigint("last_block", { mode: "bigint" }).notNull(),
  updatedAt: tsz("updated_at").notNull().defaultNow(),
});

export const priceVersions = pgTable(
  "price_versions",
  {
    templateId: text("template_id").notNull(),
    version: integer("version").notNull(),
    pricePerSecBase: bigint("price_per_sec_base", { mode: "bigint" }).notNull(),
    validFrom: tsz("valid_from").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.templateId, t.version] })],
);

/** Server-side mirror of agent spend caps (Section 9). */
export const dailySpend = pgTable(
  "daily_spend",
  {
    requester: bytea("requester").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    spentBase: bigint("spent_base", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
  },
  (t) => [primaryKey({ columns: [t.requester, t.day] })],
);

export type JobRow = typeof jobs.$inferSelect;
export type NewJobRow = typeof jobs.$inferInsert;
