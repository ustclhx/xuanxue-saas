-- rollback-safe: 只新增表 "ai_prompt_answer"，旧代码不读也不写
SET lock_timeout = '5s';--> statement-breakpoint
SET statement_timeout = '10s';--> statement-breakpoint
CREATE TABLE "ai_prompt_answer" (
	"id" uuid PRIMARY KEY NOT NULL,
	"site" text NOT NULL,
	"source" text NOT NULL,
	"prompt" text NOT NULL,
	"landing_path" text NOT NULL,
	"locale" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_prompt_answer_site_check" CHECK ("ai_prompt_answer"."site" in ('east', 'west')),
	CONSTRAINT "ai_prompt_answer_source_check" CHECK ("ai_prompt_answer"."source" in ('chatgpt', 'perplexity', 'claude')),
	CONSTRAINT "ai_prompt_answer_prompt_check" CHECK (char_length("ai_prompt_answer"."prompt") between 1 and 500),
	CONSTRAINT "ai_prompt_answer_landing_path_check" CHECK (char_length("ai_prompt_answer"."landing_path") <= 200),
	CONSTRAINT "ai_prompt_answer_locale_check" CHECK (char_length("ai_prompt_answer"."locale") <= 16)
);
--> statement-breakpoint
CREATE INDEX "ai_prompt_answer_created_at_idx" ON "ai_prompt_answer" USING btree ("created_at");