# Stripe 上线 runbook（两站共用一个 live 账户）

Stripe 接入复用模板实现（模板已在 Stripe 沙盒验收，见 [p2-acceptance-stripe](p2-acceptance-stripe.md)），本文只写本站两站差异与生产步骤。
PayPal 保留，步骤见 [paypal-launch](paypal-launch.md)。

## 0. 边界

- 一次性积分包（金额 2026-11-17「版本 A」，积分数 2026-11-18「版本 B」）：`reading_single` 入门包 50 积分 $2.99 / NT$97 / ₩4,200、`reading_five` 超值包 150 积分 $7.99 / NT$260 / ₩11,200，积分 365 天到期；每份详批 10 积分。
- 赠送（2026-11-18「版本 B」）：新用户首次登录共 20 积分（注册赠送 15，邮箱验证后、每个邮箱一次 + 当天每日 5），此后每日登录 5 积分、每月最多 10 天。
- 月付订阅（change `enable-subscriptions-daily-credits`）：`plus` $4.99 / NT$162 / ₩7,000 每月 100 积分，`premium` $9.99 / NT$325 / ₩14,000 每月 250 积分（2026-11-18「版本 B」）；
  积分当期有效（周期末加 24 小时宽限）、不结转；只经 Stripe，PayPal 不卖订阅。模板示例 `pro` / `team` 仍停售、无价格。
  - 创建：`billing:seed` 为每档建 Stripe USD / TWD / KRW 月付占位行（停用）；第 3 节第 4 步的同一条命令负责创建，演练中订阅行显示为
    `+ plus USD 499 /month on canonical product`、`+ plus TWD 16200 /month on zh-Hant localized product` 等，并输出
    `Model grants: <档位> OK / MISSING …`。出现 MISSING 时先在 `/admin/billing/plans` 给该档授予不少于免费档的模型，否则写入会在调用 Stripe 前失败。
  - 客户门户（Stripe 后台 Settings → Billing → Customer portal，沙盒与 live 各配一次）：允许修改付款方式、查看发票、取消订阅（设为周期末生效）；
    关闭「切换方案」与「暂停」，换档只走账单页以保持续费币种。
  - 停用：经使用者批准后把 `plan.key in ('plus','premium')` 的 Stripe `plan_price` 行设为 `active=false`，并在 Stripe 后台把对应 Price 设为 inactive；
    定价页回到「即将开放」，已存在的订阅照常续费，用户可在账单页或门户取消。
  - live 激活前须完成第 4 节业务描述更新（原描述写有「No subscriptions」）。
- （历史）Stripe 上线时配置为 `billing.providers: ['stripe', 'paypal']`：生产未写入 Stripe 密钥时 Stripe 显示为不可用，PayPal 照常；写入密钥并完成映射后 Stripe 才可选。当前启用哪些付款方式以 `template.config.ts` 的 `billing.providers` 为准（2026-12-07 起 PayPal 已在代码中关闭，部署后待核对）。
- 仓库公开：密钥、webhook signing secret、数据库 URL、账户邮箱不写入本文、证据、PR 或日志。secret 只经 stdin 写入。
- **账户可收款不等于业务已获批**：Stripe 可能在收款后按业务描述复审、要求补材料或限制账户。开放生产付款前需运营确认第 4 节。

## 1. 两站差异（代码已处理）

| 项 | ganjiday.com（east） | arcanumber.com（west） |
| --- | --- | --- |
| Checkout 页头名称（`branding_settings.display_name`） | 干支日 / 간지데이（按语言） | Arcanumber |
| Checkout 语言 | zh-TW / zh / ko | en |
| Checkout 商品行（Product 名称） | 入門包 / 入门包 / 스타터 팩 等（按语言的本地化商品） | Starter Pack / Value Pack |
| 付款说明（PaymentIntent description） | `50 積分 · 干支日` 等 | `50 credits · Arcanumber` |
| 卡账单后缀（`statement_descriptor_suffix`） | `GANJIDAY` | `ARCANUMBER` |
| 元数据 `site` | `east` | `west` |
| 成功 / 取消回跳 | ganjiday.com | arcanumber.com |

- 订单与积分归属只认 Checkout 元数据中的 `workspaceId` / `userId` / `planPriceId`（UUID，服务端生成）；`site` 只用于 Stripe 后台对账，不参与归属。回调列表的站点列由空间推出（`webhook-attribution.ts`）。
- 本地化商品：`plan_price.providerPriceId` 只记录规范（英文）价格，西方站与订阅照旧使用。积分包另为 zh-Hant / zh-Hans / ko 各建一个 Product（ID `xuanxue_plan_<planId 去横线>_<zh_hant|zh_hans|ko>`，名称与说明如 `入門包`、`50 積分`）和同金额 Price（`lookup_key` 为 `xuanxue_<planPriceId>_<语言>`，元数据含 `planPriceId`、`canonicalPriceId`、`locale`）。译名表在 `packages/billing/src/stripe/localized.ts`，对应 `apps/web/messages/*/marketing.json` 的积分包文案，改文案需两处同步。
- 东方站 Checkout 按语言用 `lookup_key` 查本地化价格，核对 `planPriceId`、`canonicalPriceId`、金额与币种后作为商品行；查不到或不一致时回退到规范价格（英文商品名），不阻断付款，因此先部署代码、后跑映射也安全。订单快照把本地化价格还原为规范价格 ID，入账与对账只看到规范价格。
- 页头名称之外，Stripe 收据、条款与卡账单前缀仍显示账户的公开商家名（第 4 节）。

## 2. 回调

一个 web Worker 服务两站，生产只登记一个 endpoint：`https://arcanumber.com/api/billing/webhooks/stripe`，API version `2026-09-30.endive`（代码严格校验）。事件取自 `stripe/adapter.ts`：

```text
checkout.session.completed
checkout.session.async_payment_succeeded
checkout.session.async_payment_failed
customer.subscription.created
customer.subscription.updated
customer.subscription.deleted
invoice.paid
invoice.payment_failed
charge.refunded
charge.dispute.created
```

- 验签：`STRIPE_WEBHOOK_SECRET`；事件 `livemode` 必须与 `PAYMENT_MODE=live` 一致，否则拒收。
- 幂等：回调按事件 ID 去重；付款按 `(provider, providerPaymentId)` 唯一，积分按付款发放，重复投递不重复发积分。
- 延迟付款失败（`async_payment_failed`）：只把仍待付款的订单标为 failed，不发积分；之后若平台又报告付款成功，以平台为准改为 paid。
- staging endpoint 需补订阅 `checkout.session.async_payment_failed`。

## 3. 生产配置差异与步骤（由用户执行）

| 名称 | staging | 生产 | 写入位置 |
| --- | --- | --- | --- |
| `STRIPE_SECRET_KEY` | `sk_test_…`（沙盒） | `sk_live_…` 或受限 `rk_live_…` | web 与 jobs `--env production` |
| `STRIPE_WEBHOOK_SECRET` | 沙盒 endpoint 的 `whsec_…` | live endpoint 的 `whsec_…` | web 与 jobs `--env production` |
| `PAYMENT_MODE` | `test` | `live`（已在 wrangler.jsonc） | — |

生产收款用的受限密钥至少需要（2026-12-07 按代码核对，权限名以 Stripe 受限密钥页面为准）：
- Checkout Sessions：Write。
- Customers：Write（模板 0.16 起结账前先为空间建并记下 Stripe 客户，并会更新客户邮箱）。
- Subscriptions：Write：回调入账时读取订阅（缺读权限会出现扣款成功但订阅记不上）、取消（含删号时取消）/ 恢复 / 立即换套餐改订阅、每日对账读取订阅。
- Subscription schedules：Write：周期末降级、月付↔年付切换时建、改、读订阅计划；取消和立即换套餐时释放已有计划。缺这项时这几种操作失败。后台受限密钥编辑页若没有单列这一项，以实际降级 / 切换周期是否成功为准核对（2026-12-07 生产密钥编辑页未见单列）。
- Customer portal：Write：账单页「管理订阅」打开 Stripe 客户门户。
- Charges and Refunds：Write：读取扣款并创建退款。
- Payment Intents：Read。
- Invoices：Read：订阅首付、续费与换档时核对发票，积分包入账也会读取发票付款（`/v1/invoice_payments`）；若页面单列 Invoice payments，给 Read。
- Prices：Read：东方站查本地化价格（缺少时回退英文商品名），以及换档入账时校验目标价格（缺少会中断入账）。
Products / Prices 的 Write 只给价格映射用的单独密钥，不放进生产收款密钥；本站正式映射写入已停用（#375）。设了 `billing.statementSuffix` 且可能新建订阅商品时，映射写入前还要读一次账户的卡账单前缀，需 Account 读（同样给映射用的密钥）；本站 `statementSuffix` 为 null。
出处：`packages/billing/src/stripe/operations.ts`、`snapshots.ts`、`adapter.ts`、`packages/billing/src/events.ts`；模板 #677 权限表；Stripe [受限密钥](https://docs.stripe.com/keys/restricted-api-keys)、[权限表](https://docs.stripe.com/stripe-apps/reference/permissions#object)（核对日期 2026-12-07）。

1. Stripe 后台确认账户公开信息（第 4 节）与卡账单前缀，前缀加 `* ` 与后缀不超过 22 个字符（如 `LUCINUM* ARCANUMBER` 共 19）。
2. 建 live endpoint（第 2 节事件），取 signing secret。
3. 写 secret（不回显）：`wrangler secret put STRIPE_SECRET_KEY --env production` 等，web 与 jobs 各一次。
4. 积分包映射，先演练后写入：

   > **2026-12-06 起写入已停用**：带 `BILLING_SYNC_CONFIRM` 运行会在连库和调用 Stripe 之前直接退出（xuanxue #373 关闭，正式价格同步改为评估后使用模板版 `billing:sync-stripe-live`，模板 #635）；演练照常可用。

   ```sh
   # 演练：只读库连接，只列出现状，不调用 Stripe、不需要 Stripe 密钥
   CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE=<只读库 URL> \
   BILLING_SYNC_DATABASE_CONFIRM=<库名> pnpm billing:sync-stripe-live
   # 写入：应用库连接 + live 密钥，创建规范与本地化 Product/Price，并把规范价格写回 plan_price
   STRIPE_SECRET_KEY=… CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE=<应用库 URL> \
   BILLING_SYNC_DATABASE_CONFIRM=<库名> BILLING_SYNC_CONFIRM=stripe-live pnpm billing:sync-stripe-live
   ```

   生产库需已跑过 `billing:seed`（Stripe 占位行）。只有写入时才要求 `sk_live_` / `rk_live_` 密钥。重跑幂等：已映射的规范价格与已存在的本地化价格只核对金额、币种与元数据，不一致即报错、不改指向；在已映射的库上重跑会补建缺少的本地化商品与价格（不写库）。
   **多币种价格（change `localize-checkout-currency`）**：价目表 `packages/billing/src/price-table.ts` 为每个积分包另有
   TWD / KRW 金额。`billing:seed` 为它们各建一行 Stripe 占位价格（`unsynced:stripe:…`、停用），PayPal 只有 USD 行。
   上述同一条命令负责创建：TWD Price 挂在 `zh-Hant` 本地化商品上、KRW Price 挂在 `ko` 本地化商品上，元数据含
   `planPriceId` 与 `currency`，Price ID 直接写回对应的 `plan_price` 行并启用（不使用 `lookup_key`）。

   - 部署顺序：先部署币种感知的 web 与 jobs，再 `billing:seed`（新行停用，页面与结账仍为 USD），最后演练并写入。
   - 演练输出先列出现状，再列出将创建的价格，例如：

     ```text
     reading_single KRW 2800 unsynced
     reading_single TWD 6500 unsynced
     reading_single USD 199 price_…
     Would create 2 live Stripe prices:
       + reading_single KRW 2800 on ko localized product
       + reading_single TWD 6500 on zh-Hant localized product
     Dry run: set BILLING_SYNC_CONFIRM=stripe-live to create live mappings.
     ```

     清单经使用者确认后才执行写入命令。TWD 金额不是 100 的倍数（整元）时，种子与同步在写库或调用 Stripe 之前失败。
   - 调价：改价目表 → 评审合并 → `billing:seed` 新增新金额的占位行 → 演练与写入创建新 Price；写入成功后同一套餐、
     同一平台下不在目录中的旧金额 `plan_price` 行由同步自动设为 `active=false`（保留映射，历史付款、退款与在途结账回调照常对账）。
     Stripe 上的旧 Price 可在后台设为 inactive（Price 不可改价；本地已停售，不设也不会被结账使用）。
     调价只改金额；要改积分包或套餐送的积分数，新建套餐，不要改原套餐。
     **同步不会修改已存在的 Product 名称与说明**：只改展示名时，在 Stripe 后台手工改对应 Product 的名称或说明（只改展示信息）。
     积分数不在原套餐上改：新积分数用新套餐，由种子新增套餐与价格行，再建对应的 Product / Price（本仓库同步脚本已停用写入，先评估改用模板版，见上方写入停用说明）。原地改积分会让在途购买和现有订阅续费按改后的积分数入账（单次购买与续费发放都读取套餐当前的 `plan.credits`）。
   - 停用本地币种（回滚）：把对应 `plan_price` 行设为 `active=false`（例如
     `update plan_price set active = false where provider = 'stripe' and currency in ('TWD', 'KRW')`，需经使用者批准后在生产库执行）。
     定价页与结账自动回退 USD；已入账的 TWD/KRW 付款仍可正常退款。恢复时把这些行重新设为 `active=true`。
   - 沙盒（staging）用 `BILLING_SYNC_MODE=test pnpm billing:sync`，同样只创建缺少的价格，执行前列出对象清单并获批准。

   - **历史记录，不再照做：「版本 A + B」调价（2026-11-17 金额、2026-11-18 积分数与赠送）当时的上线清单**。
     其中「版本 B」在原套餐上改了积分数，不符合现行规则（调价只改金额；改积分数新建套餐，见上）；以后改积分数按新建套餐处理，不要照下面第 3、6 步原地改。
     （当时由使用者执行，生产库写入与 Stripe 写入均需使用者本人操作；
     「版本 B」只改积分数与赠送、不改金额，若「版本 A」的第 3–5 步已在生产完成，只需做第 1、2、3（仅更新积分数）、6、7、8 步）：
     1. 合并并发布 web / jobs（含价目表、积分数、展示名、注册赠送 15 与每日默认 5）。
     2. 后台 `/admin/settings`：
        - 「Paid readings」六种详批的积分为 10（「版本 A」；已是 10 则跳过）：`readings.bazi-full.credits`、`readings.saju-full.credits`、
          `readings.ziwei-full.credits`、`readings.saju-compat.credits`、`readings.numerology-full.credits`、`readings.tarot-spread.credits`；
        - 「Daily credits」的每日数量 `credits.dailyAmount` 10 → **5**（「版本 B」）；每月天数 `credits.dailyMaxDaysPerMonth` 保持 10、有效期 7 天、要求邮箱验证保持开启。
        已保存过的值不会跟随代码默认值变化；最多 60 秒生效。注册赠送 15 在代码（`template.config.ts`）中，无需后台设置。
     3. 生产库 `pnpm billing:seed`（`CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE=<生产应用库 URL>` 经进程环境注入）：更新套餐积分
        （reading_single 50、reading_five 150、plus 100、premium 250）与展示名；「版本 A」未上线时同时为积分包新增
        USD 299 / TWD 9700 / KRW 4200、USD 799 / TWD 26000 / KRW 11200 的 Stripe 占位行和 PayPal USD 行（停用）。
        套餐积分只存在本地 `plan` 行，购买与续费按 `plan.credits` 入账，Stripe / PayPal 上没有积分数，种子写入后即生效。
     4. 演练 `pnpm billing:sync-stripe-live`（只读）。「版本 A」未上线时应只新增 6 个积分包 Price、订阅无新增，经使用者确认后写入，
        写入后旧金额（199/6500/2800、699/22700/9800）的 Stripe 行自动停售；「版本 A」已上线时「版本 B」不会产生新 Price（演练应为无新增），无需写入。
     5. PayPal（仅「版本 A」未上线时）：`BILLING_ACTIVATE_CONFIRM=xuanxue_production pnpm billing:activate-packs`（生产库 URL 经进程环境注入，见 paypal-launch §4 第 4 步），启用新 USD 行并停用旧行。
        PayPal 订单说明在结账时按当前 `plan.credits` 生成，PayPal 上没有存积分数，「版本 B」本身无需 PayPal 操作。
     6. Stripe 后台手工改已存在的 Product（同步不改名称与说明）：规范商品 `xuanxue_plan_<reading_single 的 planId 去横线>` 名称 → `Starter Pack`，
        `reading_five` 的 → `Value Pack`（规范商品没有说明）；本地化商品 `_zh_hant` / `_zh_hans` / `_ko` 名称 → 入門包 / 入门包 / 스타터 팩、超值包 / 超值包 / 실속 팩；
        本地化商品说明改为「版本 B」积分数（原值可能是 `100`、`400` 或 `500`）：`reading_single` → `50 積分` / `50 积分` / `50 크레딧`，
        `reading_five` → `150 積分` / `150 积分` / `150 크레딧`；订阅本地化商品（`_zh_hant` / `_ko`）说明（原值 `每月 300`/`400` 或 `每月 800`/`1000`）
        `plus` → `每月 100 積分` / `매월 100 크레딧`，`premium` → `每月 250 積分` / `매월 250 크레딧`。
     7. 按第 4 节更新 Stripe 业务描述中的价格与积分数。定价页价格缓存最长 1 小时后刷新。
     8. 验证：定价页（四种语言）显示入门包 50 / 超值包 150 积分、Plus 每月 100 / Premium 每月 250 积分、「新用户首次登录共送 20 积分」与「每天登录领 5 积分」；
        用新邮箱注册并验证后，`credit_grant` 立即有 `signup` 15 与 `daily` 5 两行（验证时一并领取，不必进入 App 区）；同一邮箱在另一站注册不再发放。

5. 两站各做一笔真实小额购买并退款：核对页头名称、语言、商品行名称（东方站为本地化商品名）、账单描述、到账积分、退款后积分回收、回调列表站点列。

## 4. 需运营确认的商家资料（不由代码修改）

Stripe 后台现有业务描述与实际服务不符时，按下列事实改写后由运营提交；改动可能触发复审。

- 运营主体：Lucinum LLC（美国怀俄明州有限责任公司）。
- 网站：arcanumber.com（主网址）与 ganjiday.com（同一主体的第二个品牌站，在业务描述中说明，或按 Stripe 要求登记为附加网站）。
- 建议描述（英文）：

  > Lucinum LLC operates two websites offering free online calculators for Chinese metaphysics (BaZi / Four Pillars, Zi Wei Dou Shu; ganjiday.com, in Chinese and Korean) and numerology and tarot (arcanumber.com, in English). Users can buy one-time digital credit packs (US$2.99 for 50 credits, US$7.99 for 150 credits) to unlock AI-generated written reports delivered instantly online, for entertainment and self-reflection. No subscriptions, physical goods, live or phone readings, or guaranteed outcomes. Credits expire 365 days after purchase; unused credits are refundable within 30 days.

  启用订阅（change `enable-subscriptions-daily-credits` 任务 1.3）后，把上段第二、第三句改为：

  > Users can buy one-time digital credit packs (US$2.99 for 50 credits, US$7.99 for 150 credits) or subscribe monthly (US$4.99 for 100 credits per month, US$9.99 for 250 credits per month; auto-renews until canceled, cancel anytime, effective at the end of the paid period) to unlock AI-generated written reports delivered instantly online, for entertainment and self-reflection. No physical goods, live or phone readings, or guaranteed outcomes. Credit pack credits expire 365 days after purchase and subscription credits at the end of each billing period; refund requests are reviewed manually within 30 days.

- 行业类别：选与「数字内容 / 娱乐类在线服务」最接近的类别，并如实写明命理与塔罗内容。占卜、命理类业务在 Stripe 可能属于需审查的类别，以 Stripe 的回复为准，不以账户已启用为准。
- 公开商家名与卡账单前缀：建议 `LUCINUM` / `LUCINUM LLC`，与条款中的运营主体一致。
- 客服信息：两站分别为 support@ganjiday.com、support@arcanumber.com；Stripe 后台只能填一个，建议填西方站邮箱并在描述中注明两站。
- 业务限制：按界面语言以固定价目表收取美元、新台币或韩元（繁体中文界面 TWD、韩语界面 KRW，其余 USD；PayPal 一律 USD），
  价格不随汇率浮动，已关闭 Adaptive Pricing；未启用 Stripe Tax，税务处理需运营另行确认；退款人工审核（30 天内未使用积分），按原付款币种退回。
  原描述中的「只收美元」须在 live 激活 TWD/KRW 价格之前由运营改写（localize-checkout-currency 任务 1.2）。
  建议在英文描述中把价格改为 `US$2.99 / NT$97 / ₩4,200 for 50 credits, US$7.99 / NT$260 / ₩11,200 for 150 credits`。
