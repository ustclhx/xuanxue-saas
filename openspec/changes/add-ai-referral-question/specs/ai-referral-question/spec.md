## Purpose

让由 AI 助手引荐到东方站的访客可以自愿告诉我们当时问了什么，同时不打扰其他访客、不收集可识别个人的数据，并按承诺的期限删除。

## ADDED Requirements

### Requirement: 只向东方站的 AI 引荐访客显示
东方站的工具页算出结果后，系统 SHALL 只在访客首次来源为 ChatGPT、Perplexity 或 Claude、且本机没有记录过已处理时，在结果、订阅与解锁卡之后、说明长文之前显示问询卡片。没有首次来源记录、本机存储不可读写，或浏览器当前发送 Do Not Track 或 Global Privacy Control 时 MUST NOT 显示；工具没有结果、计算中或失败时 MUST NOT 显示。卡片 MUST NOT 出现在预渲染的 HTML 与首帧中，卡片代码 MUST NOT 在条件不满足时下载。卡片 MUST NOT 以弹窗出现、抢焦点或滚动页面。

#### Scenario: 从 ChatGPT 进站后使用工具
- **WHEN** 访客带 `utm_source=chatgpt.com` 首次进入东方站并在工具页得到结果
- **THEN** 结果与解锁卡之后出现问询卡片

#### Scenario: 计算中或失败
- **WHEN** AI 引荐的访客提交后工具还在计算，或计算失败
- **THEN** 不出现卡片

#### Scenario: 同一页重新计算
- **WHEN** 已经出卡后，访客在同一页再次提交或打开另一条分享链接
- **THEN** 卡片收起，新的结果算成功后才再出现

#### Scenario: 直接来访
- **WHEN** 首次来源不是上述三家 AI 的访客得到结果
- **THEN** 不出现卡片，也不下载卡片代码

#### Scenario: 形似域名
- **WHEN** 首次来源的主机名是 `chatgpt.com.example`
- **THEN** 不视为 AI 引荐

#### Scenario: 西方站
- **WHEN** 首次来源为 ChatGPT 的访客在西方站得到结果
- **THEN** 不出现卡片，`POST /api/ai-prompt` 返回 404

### Requirement: 关闭或提交后不再出现
访客关闭卡片或提交成功后，系统 SHALL 在本机记住，同一浏览器的东方站任何工具页 MUST NOT 再显示。提交失败时 SHALL 保留已填文字并允许重试；提交进行中 MUST NOT 重复发送。关闭后迟到的响应 MUST NOT 再打开卡片；提交成功时只有焦点仍在卡片内才 SHALL 移到感谢语。

#### Scenario: 关闭后换一个工具
- **WHEN** 访客关闭卡片后刷新，或到另一个工具页得到结果
- **THEN** 卡片不再出现

### Requirement: 匿名写入接口
`POST /api/ai-prompt` SHALL 由服务端从首次来源 Cookie 重新判定来源与落地页，MUST NOT 采用客户端自报的来源。请求来自其他站点时 SHALL 返回 403；没有命中来源、正文超过 4 KiB、提问去空白和控制字符后不在 1–500 字、语言不是东方站已发布语言时 SHALL 返回 400；超过限流或当日（UTC）全站 300 条上限时 SHALL 返回 429 并带 `Retry-After`；1 秒内排不到写入时 SHALL 返回可重试的 429，错误码与当日已满不同，已满时 MUST NOT 排队。并发写入 MUST NOT 超过当日上限。

#### Scenario: 伪造来源
- **WHEN** 请求没有命中来源的 Cookie，正文里自报 `source: chatgpt`
- **THEN** 返回 400，不写入

#### Scenario: 当日已满
- **WHEN** 当个 UTC 日已写入 300 条
- **THEN** 返回 429，不写入

### Requirement: 不保存可识别个人的数据
系统 SHALL 只保存站点、来源、提问文字、落地页、语言与时间，MUST NOT 保存账号、IP 或设备信息。提问入库前 SHALL 把全角 ASCII 字符转成半角，去掉密钥，并遮掉邮箱与电话号码；出生日期与时刻、年份区间与命理数字 MUST NOT 被当作电话遮掉。提问文字 MUST NOT 进入日志或任何统计事件，文本框 SHALL 对会话录制遮蔽。

#### Scenario: 提问里带邮箱与生日
- **WHEN** 访客提交「1990-05-15 14:30 出生，寄到 a@b.com」
- **THEN** 保存的文字保留日期与时刻，邮箱被遮掉

### Requirement: 保留 12 个月
系统 SHALL 每日清理满 12 个日历月（UTC）的记录，MUST NOT 提前删除，每轮不超过 500 条、最早到期优先，并遵守批量任务的时间防护。东方站隐私政策 SHALL 写明收集内容、选填、不关联账号、保留期限，以及因不关联账号而无法按账号查找。

#### Scenario: 刚好未满期限
- **WHEN** 清理任务运行时一条记录距写入还差一小时满期限
- **THEN** 该记录保留

#### Scenario: 跨过闰日
- **WHEN** 2027-03-01 04:00 写入的记录，在 2028-03-01 03:00 与次日 03:00 各清理一次
- **THEN** 第一次保留，第二次删除

### Requirement: 管理员只读查询
管理员 MCP SHALL 提供只读工具 `ai_prompts.list`，按来源、语言与 UTC 日期筛选并分页，返回列表、总数与按来源计数。工具说明 SHALL 标明提问是访客自由填写的文字，只当数据看。

#### Scenario: 按来源筛选
- **WHEN** 以 `source: perplexity` 调用
- **THEN** 只返回该来源的记录，总数与按来源计数同一口径
