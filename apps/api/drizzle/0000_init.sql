CREATE TABLE "daily_spend" (
	"requester" "bytea" NOT NULL,
	"day" date NOT NULL,
	"spent_base" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "daily_spend_requester_day_pk" PRIMARY KEY("requester","day")
);
--> statement-breakpoint
CREATE TABLE "indexer_state" (
	"name" text PRIMARY KEY NOT NULL,
	"last_block" bigint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"job_id" "bytea" NOT NULL,
	"from_state" text NOT NULL,
	"to_state" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"detail" jsonb
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"job_id" "bytea" PRIMARY KEY NOT NULL,
	"chain_id" integer NOT NULL,
	"template_id" text NOT NULL,
	"template_version" text NOT NULL,
	"model" text NOT NULL,
	"gpu_type" text NOT NULL,
	"requester" "bytea" NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"params" jsonb NOT NULL,
	"input_ref" text NOT NULL,
	"input_hash" "bytea" NOT NULL,
	"input_bytes" integer NOT NULL,
	"max_usdg_base" bigint NOT NULL,
	"price_per_sec_base" bigint NOT NULL,
	"min_job_fee_base" bigint DEFAULT 0 NOT NULL,
	"effective_timeout_sec" integer NOT NULL,
	"permit2_nonce" numeric NOT NULL,
	"permit2_deadline" bigint NOT NULL,
	"payment_payload" jsonb,
	"payment_requirements" jsonb NOT NULL,
	"access_token_hash" "bytea" NOT NULL,
	"state" text NOT NULL,
	"exit_status" text,
	"error_code" text,
	"error_message" text,
	"modal_call_id" text,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"duration_ms" integer,
	"load_ms" integer,
	"run_ms" integer,
	"metrics" jsonb,
	"cost_base" bigint,
	"output_ref" text,
	"output_hash" "bytea",
	"output_bytes" integer,
	"output_content_type" text,
	"output_filename" text,
	"payment_tx" "bytea",
	"receipt_tx" "bytea",
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "price_versions" (
	"template_id" text NOT NULL,
	"version" integer NOT NULL,
	"price_per_sec_base" bigint NOT NULL,
	"valid_from" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "price_versions_template_id_version_pk" PRIMARY KEY("template_id","version")
);
--> statement-breakpoint
CREATE TABLE "receipts_index" (
	"job_id" "bytea" PRIMARY KEY NOT NULL,
	"chain_id" integer NOT NULL,
	"block_number" bigint NOT NULL,
	"log_index" integer NOT NULL,
	"tx_hash" "bytea" NOT NULL,
	"requester" "bytea" NOT NULL,
	"template_id_hash" "bytea" NOT NULL,
	"status" integer NOT NULL,
	"input_hash" "bytea" NOT NULL,
	"output_hash" "bytea" NOT NULL,
	"payment_tx" "bytea" NOT NULL,
	"duration_ms" integer NOT NULL,
	"cost_base" bigint NOT NULL,
	"gpu_type" text NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "uploads" (
	"input_ref" text PRIMARY KEY NOT NULL,
	"template_id" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"content_type" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_by_job" "bytea",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "job_events_job" ON "job_events" USING btree ("job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "jobs_requester_idempotency" ON "jobs" USING btree ("requester","idempotency_key");--> statement-breakpoint
CREATE INDEX "jobs_state" ON "jobs" USING btree ("state");--> statement-breakpoint
CREATE INDEX "jobs_template_state" ON "jobs" USING btree ("template_id","state");--> statement-breakpoint
CREATE INDEX "jobs_requester_state" ON "jobs" USING btree ("requester","state");--> statement-breakpoint
CREATE INDEX "receipts_block" ON "receipts_index" USING btree ("block_number","log_index");--> statement-breakpoint
CREATE INDEX "receipts_requester" ON "receipts_index" USING btree ("requester");--> statement-breakpoint
CREATE INDEX "receipts_template" ON "receipts_index" USING btree ("template_id_hash");