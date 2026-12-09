# home-hub Specification

## Purpose
规定两站语言首页在工具区之后的枢纽区块：把访客从首页工具引导到站内其他工具、样例详批、每日运势与定价，同时保持首页的主词、预渲染与加载性能。

## Requirements

### Requirement: 工具矩阵
首页 SHALL 显示 3–4 个精选工具入口（东方站中文：八字排盤、紫微斗數、三張牌塔羅、命盤查詢或每日運勢；韩语：만세력、사주궁합、쓰리 카드 타로、오늘의 운세；西方站：Life Path、Numerology Calculator、Three-Card Tarot，Compatibility 为文字链接），每项含名称、一句说明与链接，顺序与条目以设计稿为准；条目 SHALL 只取当前站点、当前语言存在页面的工具，数据 SHALL 来自工具路由注册表，MUST NOT 列出另一站点的工具或链接到另一站点的域名。

#### Scenario: 韩语首页的工具
- **WHEN** 访客打开 `/ko`
- **THEN** 工具入口包含만세력与사주궁합，不包含只有中文页面的工具

#### Scenario: 入口数量
- **WHEN** 请求任一语言首页的预渲染 HTML
- **THEN** 工具入口为 3 或 4 个，每个链接到本站关键词工具页

#### Scenario: 西方站不出现东方工具
- **WHEN** 访客打开 arcanumber.com 首页
- **THEN** 工具入口只含数字命理与塔罗工具，没有八字、紫微或指向 ganjiday.com 的链接

### Requirement: 样例详批展示
首页 SHALL 展示一份标明「示例」的详批样例：基于虚构样例命盘的命盘图形、详批章节大纲与一段样例段落，并链接到对应工具。样例文本 SHALL 复用详批 catalog 中经使用者审定的样例段落（product-improve 3.2 / D11，截至 2026-11-13 尚待审定）；样例未审定前该区块 MUST NOT 渲染，且 MUST NOT 调用模型或引用访客数据。

#### Scenario: 样例来自 catalog
- **WHEN** 构建预渲染东方站繁中首页
- **THEN** 样例区块的大纲与段落与八字详批 catalog 的繁中样例一致，并带「示例」标记

### Requirement: 每日运势入口
每日运势公开页已在当前站点与语言上线时，首页 SHALL 显示一条今日条并链接到该页；未上线时 MUST NOT 显示该条或任何「即将开放」占位。今日条可显示当日的公共信息（东方站当日干支、西方站 Number of the Day），这些信息 MUST NOT 依赖数据库，MUST NOT 因预渲染而显示过期日期，填入时 MUST NOT 引起布局位移；首页 MUST NOT 计算或查询个人运势。

#### Scenario: 运势页未上线
- **WHEN** 当前语言没有每日运势公开页
- **THEN** 首页不渲染今日条，也不出现「即将开放」文案

#### Scenario: 运势页已上线
- **WHEN** 每日运势公开页已登记在当前站点与语言
- **THEN** 首页显示今日条，链接指向该页

#### Scenario: 隔日访问预渲染首页
- **WHEN** 首页于前一日构建，访客今日打开东方站首页
- **THEN** 今日条显示的是访客当日的干支或不显示日期相关内容，不出现前一日的干支

### Requirement: 定价与订阅入口
首页 SHALL 以一行文字显示定价入口：说明免费工具，给出每份详批所需的积分数与每日登录赠送的积分数，并链接到定价页；两个数字 SHALL 与定价页取自同一份配置。首页 MUST NOT 显示套餐对比表与金额。当前语言没有可解锁的详批时 SHALL 只显示「免费工具」说明与定价页链接，MUST NOT 显示占位数字。

#### Scenario: 价格与定价页一致
- **WHEN** 构建预渲染首页
- **THEN** 首页定价入口中的每份详批积分数与每日赠送积分数等于同一构建的定价页所显示的数字

#### Scenario: 无可售方案
- **WHEN** 当前语言没有可解锁的详批
- **THEN** 首页定价入口只显示免费说明与定价页链接，没有积分数字

### Requirement: 信任背书只用真实数据
首页信任背书 SHALL 只包含可核实的事实（如结果在浏览器内计算、公开计算步骤、详批失败自动退回积分）或带来源与统计日期的数值；没有带来源的数值时 MUST NOT 渲染数值条，MUST NOT 出现虚构的用户数、评分或评价。

#### Scenario: 无统计来源
- **WHEN** 项目未配置带来源的统计数值
- **THEN** 首页不渲染数值条，只显示事实型背书

### Requirement: 首页枢纽不依赖数据库
首页枢纽区块 SHALL 在构建期预渲染，主体内容 MUST NOT 依赖运行时数据库查询或外部请求；数据库不可达时首页 SHALL 完整显示。

#### Scenario: 数据库不可达
- **WHEN** 数据库暂时不可达，访客打开首页
- **THEN** 工具区与全部枢纽区块正常显示

### Requirement: 首页性能与包体积不退化
首页改版后，两站各语言首页的首页包检查 SHALL 通过且静态脚本 gzip 总量不超过设定预算；以同一 Lighthouse 方法测得的 LCP 与 CLS 中位数 MUST NOT 劣于改版前基线，CLS SHALL 小于 0.1。

#### Scenario: 构建时检查
- **WHEN** 运行 web 生产构建
- **THEN** 首页包检查覆盖西方站首页与东方站各语言首页，任一页面出现禁止代码或超出预算时构建失败

#### Scenario: 性能对照
- **WHEN** 改版前后各测三次首页 Lighthouse
- **THEN** 改版后 LCP、CLS 中位数不高于改版前，CLS 小于 0.1

### Requirement: 品牌落地页结构
东方站各语言首页与西方站首页 SHALL 按以下顺序组成：页头、品牌主视觉、3–4 个工具入口、样例报告、今日条（每日运势页已上线时）、三步说明、一行价格、信任说明、3–4 条品牌级 FAQ、页脚。首页 MUST NOT 含工具表单与结果区、MUST NOT 含「延伸閱讀」类重复链接块，工具专属 FAQ 与说明长文 MUST NOT 出现在首页。

#### Scenario: 区块顺序
- **WHEN** 请求 `/zh-hant` 的预渲染 HTML
- **THEN** 顶层区块按上述顺序出现，文档中没有排盘表单输入控件

#### Scenario: 西方站长文不在首页
- **WHEN** 请求西方站 `/` 的预渲染 HTML
- **THEN** 不含「What is a life path number」等说明长文章节，这些章节出现在 `/life-path-number`

### Requirement: 首页主操作指向工具页
首页品牌主视觉 SHALL 只有一个主按钮，指向本语言的主工具页（`/zh-hant/八字排盤`、`/zh-hans/八字排盘`、`/ko/만세력`、`/life-path-number`），锚文本含该工具关键词；至多再有一个次要文字链接。首屏 SHALL 满足 site-visual-system「首屏只有一个主任务」。

#### Scenario: 繁中首页主按钮
- **WHEN** 访客在 390×844 打开 `/zh-hant`
- **THEN** 首屏可见唯一主按钮，链接到 `/zh-hant/八字排盤`，文字含「八字排盤」

#### Scenario: 韩语首页主按钮
- **WHEN** 访客打开 `/ko`
- **THEN** 主按钮链接到 `/ko/만세력`，文字含「만세력」

### Requirement: 首页标题与 H1
首页 Title SHALL 为品牌名加品类主词（如「干支日｜免費八字排盤、紫微斗數與塔羅」），H1 SHALL 为品牌承诺；首页的 Title 与 H1 MUST NOT 与任何工具页相同。首页 SHALL 继续返回 200、自引用 canonical，首页 hreflang 簇（`/zh-hant`、`/zh-hans`、`/ko`、东方站 `/en`、x-default）MUST NOT 改变；robots 指令不变。

#### Scenario: 首页与工具页不重复
- **WHEN** 对比 `/zh-hant` 与 `/zh-hant/八字排盤` 的预渲染 HTML
- **THEN** 两页 Title 与 H1 都不相同，首页 Title 含「八字排盤」

#### Scenario: 首页不跳转
- **WHEN** 不带查询参数与片段请求西方站 `/`
- **THEN** 返回 200 与落地页内容，canonical 为 `https://arcanumber.com/`

### Requirement: 旧首页链接迁移
带工具状态查询参数（`unlock` 或 `checkout`）的语言首页请求 SHALL 以 301 跳转到该语言的主工具页并保留全部查询参数；只带营销参数（如 `utm_*`、`gclid`）的请求 MUST NOT 跳转。带 `#r=` 结果片段打开首页时，页面 SHALL 在客户端立即替换到主工具页并保留片段，访客看到与迁移前相同的结果。

#### Scenario: 结账回跳
- **WHEN** 访客从结账返回 `/zh-hant?unlock=<令牌>&checkout=success`
- **THEN** 返回 301，Location 为 `/zh-hant/%E5%85%AB%E5%AD%97%E6%8E%92%E7%9B%A4?unlock=<令牌>&checkout=success`，到达后自动恢复输入并继续解锁流程

#### Scenario: 旧分享链接
- **WHEN** 访客打开迁移前分享的 `https://arcanumber.com/#r=<编码>`
- **THEN** 地址被替换为 `https://arcanumber.com/life-path-number#r=<编码>`，页面显示分享的结果

#### Scenario: 广告参数不跳转
- **WHEN** 请求 `/ko?utm_source=newsletter`
- **THEN** 返回 200 与落地页内容

### Requirement: 首页年度色带
季节窗口内（上一年 12 月 1 日至该年 2 月末，按构建日期），当前语言已有年度报告页时，首页 SHALL 在首屏与精选区之间显示年度色带（设计稿 annual-2027-entry），并在手机与平板竖排首屏标题上方显示页内跳转；色带显示期间精选区季节位换回每日运势（西方站月相不变）。年份、干支与十二个月 MUST 由计算得出。窗口外或该语言没有报告页时，色带与跳转都不渲染，季节位照旧。

#### Scenario: 日语页未上线
- **WHEN** 季节窗口内打开日语首页而日语流年页尚未上线
- **THEN** 不显示色带，季节位照旧

#### Scenario: 窗口外
- **WHEN** 构建日期为 3 月 1 日
- **THEN** 色带与跳转都不渲染
