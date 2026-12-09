-- rollback-safe: 只按扩展后的规则重算 webhook_event 的 workspace_ids / sites（新规则是旧规则的超集，只会补上关联），不改表结构；旧代码照常读写
SET lock_timeout = '5s';--> statement-breakpoint
SET statement_timeout = '15min';--> statement-breakpoint
-- 回调归属规则加入 PayPal 退款回调 resource.links 里 rel=up 链接末段的付款编号（openspec webhook-event-site），
-- 重算已有事件。规则与 packages/billing/src/webhook-attribution.ts 一致（webhook-attribution.postgres.test.ts 对比两者）。
-- BACKFILL BEGIN
WITH linked AS (
  SELECT w."id", o."id" AS "workspace_id", o."site"
  FROM "webhook_event" w
  JOIN "organization" o ON o."id" IN (
    SELECT CASE WHEN m.v ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN m.v::uuid END FROM (
      SELECT x #>> '{}' AS v FROM jsonb_path_query(w."payload", '$.**.workspaceId') x
      UNION ALL
      SELECT (regexp_matches(c #>> '{}', '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', 'gi'))[1]
      FROM jsonb_path_query(w."payload", '$.**.custom_id') c
    ) m
    UNION ALL
    SELECT s."workspace_id" FROM "subscription" s WHERE s."provider" = w."provider" AND s."provider_subscription_id" IN (
      SELECT v #>> '{}' FROM jsonb_path_query(w."payload", '$.** ? (@.type() == "string")') v
      UNION
      SELECT regexp_replace(l #>> '{}', '^.*/', '') FROM jsonb_path_query(w."payload", 'lax $.**.links ? (@.rel == "up").href') l
      WHERE jsonb_typeof(l) = 'string')
    UNION ALL
    SELECT p."workspace_id" FROM "payment" p WHERE p."provider" = w."provider" AND p."provider_payment_id" IN (
      SELECT v #>> '{}' FROM jsonb_path_query(w."payload", '$.** ? (@.type() == "string")') v
      UNION
      SELECT regexp_replace(l #>> '{}', '^.*/', '') FROM jsonb_path_query(w."payload", 'lax $.**.links ? (@.rel == "up").href') l
      WHERE jsonb_typeof(l) = 'string')
    UNION ALL
    SELECT u."workspace_id" FROM "purchase" u WHERE u."provider" = w."provider" AND u."provider_order_id" IN (
      SELECT v #>> '{}' FROM jsonb_path_query(w."payload", '$.** ? (@.type() == "string")') v
      UNION
      SELECT regexp_replace(l #>> '{}', '^.*/', '') FROM jsonb_path_query(w."payload", 'lax $.**.links ? (@.rel == "up").href') l
      WHERE jsonb_typeof(l) = 'string')
  )
), grouped AS (
  SELECT "id",
    array_agg(DISTINCT "workspace_id" ORDER BY "workspace_id") AS "workspace_ids",
    array_agg(DISTINCT "site" ORDER BY "site") AS "sites"
  FROM linked GROUP BY "id"
)
UPDATE "webhook_event" w SET "workspace_ids" = g."workspace_ids", "sites" = g."sites"
FROM grouped g WHERE g."id" = w."id";--> statement-breakpoint
-- BACKFILL END
