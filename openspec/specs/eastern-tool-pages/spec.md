# eastern-tool-pages Specification

## Purpose
规定东方站排盘类页面的结构、标题与互链，让一个排盘组件覆盖首页主词、长尾概念词与独立入口词，并以行为数据（停留与浏览页数）为目标组织内容。

## Requirements

### Requirement: 大运可点进
大运十年轴的每一格 SHALL 可点击，展开该十年的干支、十神与当期流年列表，并可跳到「大運」概念页的对应说明锚点。

#### Scenario: 点击大运格
- **WHEN** 访客点击第三步大运
- **THEN** 展开该十年的详情，并提供指向大运概念页的链接

### Requirement: 同组件多入口
`/zh-hant/八字排盤`、`/zh-hant/紫微斗數排盤`、`/zh-hant/命盤查詢`（及其简体与韩语对应页）SHALL 共用同一输入表单组件，页面之间切换时 SHALL 保留访客已填写的输入。

#### Scenario: 从八字切到紫微
- **WHEN** 访客在八字页填写信息后点击「紫微斗數排盤」
- **THEN** 紫微页表单已带入相同信息

### Requirement: 长尾概念页
每个概念页 SHALL 有唯一 Title/H1、至少 600 字的本语言说明、嵌入的排盘组件（提交后滚动并高亮对应区块）、FAQ 结构化数据，以及指向八字主词工具页（以关键词为锚文本）与其他概念页的内链矩阵；MUST NOT 以语言首页作为「回到工具」的链接目标。

#### Scenario: 在空亡页排盘
- **WHEN** 访客在 `/zh-hant/八字/空亡/` 提交排盘
- **THEN** 结果滚动到神煞区块并高亮空亡项

#### Scenario: 概念页链接到工具页
- **WHEN** 请求 `/zh-hant/八字/大運` 的预渲染 HTML
- **THEN** 内链矩阵中「八字排盤」链接指向 `/zh-hant/%E5%85%AB%E5%AD%97%E6%8E%92%E7%9B%A4`，没有以 `/zh-hant` 作为排盘入口的链接

### Requirement: 付费与订阅入口位置
免费结果末尾 SHALL 依次显示邮件订阅卡片与「完整分析」付费入口（由 `add-reading-monetization` 提供）；这两者 MUST NOT 遮挡或延迟免费结果的显示。

#### Scenario: 结果先于订阅
- **WHEN** 结果显示
- **THEN** 七个结果区块全部可见，订阅卡片位于其后，无弹窗遮挡

### Requirement: 简体概念页语种一致
简体概念页的正文与内链 SHALL 使用简体中文用语并指向 `/zh-hans/` 下的页面，MUST NOT 链接到繁体页面；所有语言的概念页正文 MUST NOT 出现内部标识（如 `useful-god`、`ten-gods`、`luck`）。

#### Scenario: 喜用神简体页
- **WHEN** 访客打开 `/zh-hans/八字/喜用神`
- **THEN** 延伸阅读与正文链接均指向 `/zh-hans/`，正文中没有英文内部标识

### Requirement: 简体路径的繁体别名
在 `/zh-hans/` 下用繁体字 slug 访问概念页时，系统 SHALL 以 301 重定向到对应的简体 slug，MUST NOT 返回 404。

#### Scenario: 繁体 slug
- **WHEN** 访客请求 `/zh-hans/八字/大運`
- **THEN** 返回 301，跳转到 `/zh-hans/八字/大运`

### Requirement: 八字主词工具页
东方站 `/zh-hant/八字排盤` SHALL 为八字排盤工具页，Title 为「免費八字排盤｜線上排出四柱八字，看大運流年與喜用神｜干支日」；`/zh-hans/八字排盘` 为其简体版本；`/ko/만세력` SHALL 为만세력工具页，Title 为「만세력 - 무료 사주 만세력 조회 (사주팔자 · 대운 · 신살) | 간지데이」。Title 中站名之前的部分与迁移前语言首页的 Title 相同，站名按 seo「页面标题带站名」追加。三页 H1 与迁移前语言首页的 H1 相同。结果区块顺序 SHALL 分别遵循设计文档 §2 P1（7 区块）与 P2（6 区块，신살·귀인·공망 区块为最详细的一块）；四柱与五行区块 SHALL 以图形加文字呈现（见 chart-visuals）。三页 SHALL 互为 hreflang 语言版本。

#### Scenario: 繁中工具页结构
- **WHEN** 访客在 `/zh-hant/八字排盤` 提交排盘
- **THEN** 依次显示四柱、五行强弱条形图、身強身弱、喜用神、大運十年轴、神煞、八字重量七个区块

#### Scenario: 工具页标题
- **WHEN** 请求 `/ko/만세력` 的预渲染 HTML
- **THEN** Title 为「만세력 - 무료 사주 만세력 조회 (사주팔자 · 대운 · 신살) | 간지데이」，H1 为迁移前 `/ko` 首页的 H1

#### Scenario: 未登记语言
- **WHEN** 访客打开 `/ko/八字排盤` 或 `/zh-hant/만세력`
- **THEN** 返回 404

### Requirement: 2027 流年页
东方站流年页 SHALL 有 zh-Hant、zh-Hans、ko、en 四个已有地址，以及日语常青地址 `/ja/年間運勢`，五页互指 hreflang 并进入站点地图与 `llms.txt`。免费结果 SHALL 在八字流年之外给出紫微流年命宫与四化要点（需时辰）和一个关键月预告；解锁卡挂年度详批（不可用时回退）。标题 SHALL 以本语言核实过的主词开头。

#### Scenario: 日语页
- **WHEN** 访客打开 `/ja/年間運勢`
- **THEN** 返回 200，canonical 指向自身，hreflang 含另外四种语言的 2027 流年页

#### Scenario: 没有时辰
- **WHEN** 访客不填出生时辰
- **THEN** 免费结果不显示紫微流年块，并提示填时辰可看

### Requirement: 生肖页导流
12 个 2027 生肖运势页与繁中 2027 太岁页 SHALL 在正文末尾链接本语言的流年页，锚文本含流年页主词。

#### Scenario: 生肖页
- **WHEN** 访客读到 2027 属马运势页末尾
- **THEN** 看到一段说明「生肖只按出生年分」并链接到本语言流年页
