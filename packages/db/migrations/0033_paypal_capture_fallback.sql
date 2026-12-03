-- rollback-safe: 只新增可空列 purchase.capture_closed_at 与两张新表，旧版本忽略它们仍可读写原有表
SET lock_timeout = '5s';--> statement-breakpoint
SET statement_timeout = '30s';--> statement-breakpoint
CREATE TABLE "operations_delivery" (
	"key" text PRIMARY KEY NOT NULL,
	"status" text NOT NULL,
	"claimed_until" timestamp with time zone NOT NULL,
	-- squawk-ignore prefer-bigint-over-int -- reason: 单个告警在单个渠道的投递次数，远低于 integer 上限
	"attempts" integer DEFAULT 1 NOT NULL,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "operations_outbox" (
	"id" uuid PRIMARY KEY NOT NULL,
	"dedupe_key" text NOT NULL,
	"event" text NOT NULL,
	"source_id" text NOT NULL,
	"workspace_id" uuid,
	-- squawk-ignore prefer-bigint-over-int -- reason: 与 purchase.amount / payment.amount 一致，以最小货币单位存单笔金额
	"amount" integer,
	"currency" text,
	"status" text DEFAULT 'pending' NOT NULL,
	-- squawk-ignore prefer-bigint-over-int -- reason: 告警入队尝试次数，20 次后转为终态
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"claimed_until" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "operations_outbox_dedupe_key_unique" UNIQUE("dedupe_key")
);
--> statement-breakpoint
ALTER TABLE "purchase" ADD COLUMN "capture_closed_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "operations_outbox_status_next_attempt_idx" ON "operations_outbox" USING btree ("status","next_attempt_at");