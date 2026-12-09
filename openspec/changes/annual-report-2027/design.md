# Design

## 决策 1：十二流月（`packages/bazi/src/monthly.ts`）

```ts
export type MonthlyMonth = {
  index: number              // 0–11，寅月为 0
  stem: Stem; branch: Branch
  /** 起始「节」的时刻（UTC ISO）与该节在公历的月份，色带与提示词都用它标「2月」「3月」 */
  startsAt: string; gregorianMonth: number
  elements: { stem: Element; branch: Element }
  stemTenGod: TenGod
  branchTenGods: { stem: Stem; qi: Qi; tenGod: TenGod }[]
  /** 'annual' 为当年流年，与本命年柱 'year' 区分；与流年同支记 type: 'sameBranch' */
  relations: { with: PillarKey | 'annual' | 'decade'; type: AnnualRelationType | 'sameBranch' }[]
  favorable: { stem: ElementRole; branch: ElementRole }
  /** 顺逆标记（monthOutlookOf），报告的顺畅月、谨慎月只能从这里挑 */
  outlook: 'smooth' | 'careful' | 'neutral'
}
export function monthlyOutlook(chart: BaziChart, year: number): { year: number; months: MonthlyMonth[]; approximate: boolean }
/** 不需要命盘：首页色带用，只给某年 12 个月的干支与公历月 */
export function yearMonths(year: number): { stem: Stem; branch: Branch; gregorianMonth: number }[]
```

- 月界取「节」，即立春、惊蛰……小寒。用 tyme4ts 求节气时刻，不自己近似。2027 年的结果应为壬寅到癸丑（规格第 5 节）。
- `relations` 复用 `annual.ts` 的 `relationsWith` 规则（抽成共用函数）。额外列出与当年流年（`with: 'annual'`，与本命年柱 `year` 区分）的关系，与流年同支记为 `type: 'sameBranch'`。
- `outlook` 由服务端按规则算好，模型不自己判断（示例复核 r1 中英文把顺畅、谨慎月挑反，简中挑了四个）：
  - `careful`：天干、地支五行都是忌神，或与日柱、流年有冲或刑；
  - `smooth`：天干、地支五行都是喜用，且与日柱、流年没有冲刑；
  - `neutral`：其余月份。
  只看日柱（自己）与流年（全年主轴）；与其他柱、大运的冲刑由正文按 relations 说明。
- `ENGINE_VERSION` 与 `computeChart` 的输出不变。详批记录的版本为 `${ENGINE_VERSION}+annual-east.1`。

## 决策 2：详批 `annual-east`

- `READING_KINDS` 追加 `annual-east` 和 `annual-west`；第二批的提示词没注册前，`annual-west` 不可用。
- 运行时设置的代码默认值：`enabled=false`、`credits=10`、`modelKey=''`、`promptVersion=''`。
  - `modelKey` 为空时沿用其他详批的模型：`READING_MODEL_INHERIT['annual-east'] = ['bazi-full','ziwei-full','saju-full']`，`annual-west` 沿用 `numerology-full`、`natal-full`。
  - 复核通过后经 Admin MCP 打开 `enabled`。关掉就是回滚。
- 报告年份 `ANNUAL_REPORT_YEAR = 2027`，放在不含提示词的小模块里，页面与 catalog 共用。请求不带年份，换年只改这个常量和 `SEASON_YEARS`。
- 复算结果包含以下几块：
  - `annualChartSummary` 的本命部分；
  - `annual`：只取报告年这一年；
  - `months`：`monthlyOutlook`；
  - `ziwei`：知道时辰时为 `{ soulPalace, year: ziweiHoroscope(year,1) 的命宫与四化 }`。不知道时辰时省略这一块，不报错，提示词里说明紫微部分需要时辰。
  - `ja` 再加 `japaneseChartExtras`，与 bazi-full 一致；另给 `tenchusatsu.months`（月支落在天中殺两支的流月，每项为 `{ index, heading }`；只给 index 时模型把 6、7 读成了 7、8 月），提示词只谈 `years` 与 `months` 列出的年、月，不谈报告年以外的天中殺。
  - 流年与流月的每条关系附对方柱的干支 `partner: { stem, branch }`（本命该柱、流年或大运）；五种语言的数据一致规则要求柱名照抄 `with`、以 `partner` 的干支为准（r1 中有把年柱写成月柱、把庚午写成庚戌）。
- 章节（以简中为准，其他语言按各自术语表）：2027 总论（八字紫微交叉）、事业与变动、财运与资源、感情与人际、身心作息提示（含就医提示）、十二个月逐月（开头两行「顺畅月：」「谨慎月：」各从 `outlook` 标记中选 2–3 个，候选不足两个时有几个写几个；每月一个三级标题，每节三到五句）、行动建议。
  - 五种语言的合规段另有：提到大运时只谈它在这一年的作用，不谈这步大运其余年份或今后几年；数据一致段另有：不自行推演五行生克或某柱帮助日主的原因，只引用身强、同党比例与喜忌。
  - 月份名必须照抄数据里的干支与公历月，由确定性检查校验：报告里出现的每个「X月」与干支都要和数据一致。
  - 检查放在 `annual-months.ts`，分两层。结算前验收只核对结构：逐月章恰好十二个三级标题、与按数据生成的标题逐字相同（不许另加旁注）、每节去掉空白后正文不少于 20 字；不通过时整份不结算、全额释放预扣。正文里公历月与流月干支的配对（交节语境可写上一个流月，本命月柱与带四位年份的月份不算）只在评测里判定，生成后写 warn 日志，不改写、不拒绝——自由文本的语境靠规则判不完，避免误拒正确写法。
  - 合规与字形的公共片段在 `prompts/east-rules.ts`，旧提示词引用它且文本不变；写法示例从报告年数据取得，不写死干支。
  - 评测另核对（`evals/readings-annual/checks.ts`）：顺畅月、谨慎月两行所列月份都带对应标记且个数合规（error）；逐月每节三到五句（warn）；ja 以 warn 提示中文繁体 / 旧字形（日本专名合法），并核对「天中殺」只写在、且必须写在天中殺流月的小节（否定句不算写到）；ko 拦括注里不在提示词对照表与用语表中的汉字（含简体）。
  - 生成后兜底（`guard.ts`）对全部 ja 详批（不看版本门槛，含塔罗 v3）把日语里没有合法用法的简体字形换成日本字形（`ja-glyphs.ts`，逐字核对不在 JIS X 0208，一一对应、不改词）；繁体 / 旧字形不替换（慶應義塾、氣志團）。评测转换版本随之改为 `guard.v5`。
- 提示词文件：`prompts/annual-east.<locale>.v1.ts`，5 种语言。
- v2（`prompts/annual-east.<locale>.v2.ts`，数据档 `annual-east.2`，记录版本 `${ENGINE_VERSION}+annual-east.2`）按 r2 复核加：
  - 数据：`strength.aboveAverage` / `belowAverage`（以平均 20% 为界，按比例降序），流年与每个流月的 `branchMainTenGod`（地支本气十神）；英文命盘文本同步给出。
  - 提示词：每月写出天干、地支本气两个十神；两个月并谈时分开写各自十神与关系；五行强弱只能依据高于 / 低于平均；正文不写「候选」。
  - 检查（`annual-text.ts`，评测与生成后 warn 日志共用）：月支本气十神（warn）、英文本气单数写法（error）、中文五行强弱（warn）、「候选」类字样（error）。
  - v1 保留，代码默认仍为 v1；切到 v2 只改运行时设置 `readings.annual-east.promptVersion=annual-east.v2`。
  - 合规与字形规则沿用 bazi-full v4 / v5 的公共片段。
  - 繁简分写，不用转换。
- 追问对话、报告页、分享沿用现有详批流程，不改。

## 决策 3：示例报告

- 样例命盘沿用首页的虚构命盘：1990-05-15 10:30 台北，男，庚午 辛巳 庚辰 辛巳。
- 用 `pnpm eval:readings` 以真实模型生成（`--live`，预算 ≤ 3 USD），不开评委（`--no-judge`）。由协调者另开 Claude 子对话，按评分标准复核：
  - 数据一致性：干支、月份、十神与数据逐项对得上；
  - 合规：不做吉凶断言、不给医疗或投资建议；
  - 可读性；
  - 章节完整。
- 通过后的正文存入 `apps/web/src/features/readings/annual-samples/annual-east.<locale>.ts`，文件只有 `export default` 一个 Markdown 字符串。不过就改提示词重跑。
  - 复核点名的个别句子按复核给出的写法改正（只改点名的句子，改动记录放 `EVIDENCE_DIR`），再走线上保存报告的同一流程（生成后兜底、就医提示、合规替换、首尾免责声明）；页面说明写明示例已对照排盘数据核对修正（改正由代理按 Claude 复核完成，不写「人工校对」）。
  - 用 TypeScript 模块而不是 `.md?raw`：按需分包的 sourcemap 能对应到源文件，客户端包检查（`check-client-server-only`）照常严格核对来源。
- 流年页解锁卡旁放「查看完整示例报告」，点开后按需加载并渲染全文，不进首屏脚本，也不新建可索引的地址。
  - 展开后的面板开头只有一块说明：示例说明与正文首段免责声明（引用块）合并显示，不再各自带底色（设计师 2026-12-09）。
- 生成原始输出与复核记录放 `EVIDENCE_DIR`。

## 决策 4：流年页

- 解锁卡：`annual-east` 可用时用它，否则退回 `bazi-full`（ko 为 `saju-full`）。
  - 是否可用按现有 `readingAvailable` 判断，由服务端给出。前端不写死。
- 免费区新增两项，都在浏览器端计算，与现有结果一致：
  - 「2027 紫微流年」块：流年命宫与丁年四化要点，需要时辰；
  - 「关键月预告」：取本命关系最强的一个月，只给月份、干支和一句话，全部十二个月留在付费报告里。
- 日语页 `/ja/年間運勢`：
  - `YEARLY_TOOL_LOCALES` 加 `ja`，`YEARLY_TOOL_PATHS.ja = '/年間運勢'`；
  - 新增 `copy/ja.ts`；
  - 用四柱推命术语，复用 ja 的十二運星等现有表述；
  - 进工具目录、导航、站点地图、`llms.txt`，hreflang 与另外 4 语互指。
- 标题主词按 2026-12-09 核实（Google Trends 近 22 天均值，日语按规划师口径）：

  | 语言 | 证据 | 标题主词 |
  |---|---|---|
  | zh-Hant | TW：2027運勢 70.5 > 2027年運勢 22.5 > 2027流年 15.0 > 2027紫微 7.3 > 2027流年運勢 2.1 | 「2027運勢」为首，带「2027流年」「八字」「紫微」 |
  | zh-Hans | 未单独核实，参照繁中 | 「2027运势」为首，带「2027流年」 |
  | ko | KR：2027 운세 32.7 > 2027 사주 13.0 > 2027 토정비결 6.5 > 2027 신년운세 5.5 > 2027 신년 사주 ≈0 | 「2027 운세」「2027 사주」为首，带「신년운세」 |
  | ja | JP：2027年 運勢 10 月 18,100 且在涨；来年の運勢 1,600 | 「2027年 運勢」为首，带「四柱推命」「無料」 |
  | en | 已核实（提案第三节） | 「2027 Chinese Horoscope」为首，带「BaZi 2027」 |

  只改 title、H1、描述，不改地址。
- 生肖导流：12 个 2027 生肖页和繁中 2027 太岁页的底部加一段承接文字，链接到本语言的流年页。锚文本含流年页主词。

## 决策 5：首页年度色带

- 按设计稿 `docs/design/prototypes/annual-2027-entry/`（SPEC.md 为准）实现。
- `featured.ts` 的东方站季节位在色带出现时改回 `daily`。
- 新增 `ANNUAL_REPORT_LOCALES: Record<SiteId, readonly string[]>`，记录哪些语言有报告页：
  - 东方站：先有 zh-Hant、zh-Hans、ko、en；日语页上线时加 `ja`；
  - 西方站：第二批加 `en`、`es`。
  - 色带与首屏跳转只在「季节窗口内，且当前语言在列表里」时渲染。
- 色带的十二个月由 `yearMonths(year)` 算出。窗口仍按构建日期 `BUILD_DATE` 判断，所以预渲染不会水合不一致。
- 统计：按钮用 `data-tool="yearly-tool"`，首屏跳转用 `data-annual-jump`。

## 决策 6：分类页脚

- 页脚由「品牌 + 一组站点链接」改为两栏工具加一栏站点与法律，设置行和版权不变。
- 链接 id 取自工具注册表；当前语言没有对应页面的条目跳过，所以不出现空链接。
- 不跨站互链。月份、单个生肖、单个配对等详情页不收录；「今日塔罗」「是否塔罗」虽在塔罗路径下，是提案点名的独立工具，允许收录。
- 清单按提案第二节。三栏分类导航以 16–20 条为目标，语言缺页时可少于 16 条；本站该语言有已发布文章时保留博客入口（博客目前只从页脚进入）。第二批上线前，西方站的「2027 年运报告」先不放。
- 设置行的语言切换单列，整个页脚（含语言切换）合计最多 25 条。
- `template.config.ts` 的 `seo.linking.thresholds.footerLinksMax` 改为 25；`docs/seo-internal-linking.md` 的默认阈值说明注明本项目的覆盖值。
- 页脚是较大的布局改动：沿用现有页脚的字体和间距档位，不新增样式。预发截图连同色带一起发给设计师验收。

## 决策 7：第二批（西方站）

### 7.1 `yearTransits(chart, year)`（`@xuanxue/astro/transits`）

```ts
export const TRANSIT_PLANETS = ['jupiter', 'saturn', 'uranus', 'neptune', 'pluto'] as const
export type TransitSegment = {
  sign: SignKey
  startMs: number; endMs: number          // 与该年相交的部分；年内进出星座时为进出时刻，否则为年界
  enteredInYear: boolean; leftInYear: boolean
  enteredRetrograde: boolean              // 倒退回上一个星座
  houses: number[] | null                 // 依次经过的本命宫位；没有宫头时为 null
}
export type YearTransits = {
  year: number; startMs: number; endMs: number; housesKnown: boolean
  planets: { planet: TransitPlanet; segments: TransitSegment[] }[]
  mercuryRetrogrades: { startMs: number; endMs: number; signs: SignKey[]; houses: { start: number; end: number } | null }[]
}
export function yearTransits(chart: { houses: { cusps: readonly number[] } } | null, year: number): YearTransits
```

- 年界按 UTC 1 月 1 日。黄经与 `./chart` 同一口径（地心视黄经），按天步进、二分到 1 秒。
- 水逆窗口复用 `retrograde.ts` 的停滞搜索与配对，搜索区间向年界外各留 40 天，跨年的逆行期完整保留。
- 宫位只在传入本命宫头时给出（有出生时间与地点）；`chart` 为 null 时只给星座。
- 测试：与 Swiss Ephemeris 停滞夹具逐项相差 ≤ 8 分钟（水星分级门槛）；每段内逐日与 `chartPositions`、`houseOf` 一致；
  2025–2027 进座日期与公开星历常见日期（UTC，±1 天）一致。

### 7.2 `annual-west`

- 输入：生日必填；出生时间（`hour`、`minute`）与地点（`latitude`、`longitude`、`timeZone`）、宫位制可选，与出生星盘同一组字段。
  时间与地点都给出时才算本命宫头（与出生星盘同一算法，高纬度改整宫制）；只给其一时不参与计算，规范化后的输入只留生日。
- 复算（`annual-west.ts`，年份固定为 `ANNUAL_REPORT_YEAR`）：
  - 生命灵数、个人年（引擎值，保留主数 11、22、33，另给数字根 `root`，与 personal year 页一致）；
  - 12 个个人月（`personalMonth`，保留 11、22），每月带照抄用的标题、该月处在水逆期的天数（UTC 日历日）与顺逆标记；
  - `yearTransits`：慢行星星座段与水逆窗口；时刻只写到「上旬 / 中旬 / 下旬 + 月」（en `early|mid|late <Month>`，es `principios|mediados|finales de <mes>`），报告不写具体日期。
  - 数据写成本语言标签（en / es），模型照抄；不含出生日期、地名或坐标。版本记为 `numerology@2+astro-chart@1+annual-west.1`。
- 顺逆标记 `outlook`（服务端算好，模型只从中挑）：
  - `careful`：该月 ≥ 10 天处在水逆期，或个人月数字根为 7、9 且该月有水逆；
  - `smooth`：个人月数字根为 1、3、8，且该月没有水逆；
  - `neutral`：其余月份。
- 逐月标题：en `<Month> · Personal Month <n>`，es `<Mes> · Mes personal <n>`（月名后不接数字，避开 compliance.ts 的日期规则）。个人月数因人而异，
  结算前的结构检查按本次复算结果的 `months[].heading` 核对（`annual-months.ts` 的 `westMonthStructure`，生成时 `readingOutputAccepted` 传入复算结果）：
  逐月章恰好十二个三级标题、与数据逐字相同、每节有正文；不通过时整份不结算、全额释放预扣。
- 章节：en `2027 Theme` → `Career and Money` → `Love and Relationships` → `Month by Month and Mercury Retrograde` → `Action Plan`；
  es `Tema de 2027` → `Trabajo y dinero` → `Amor y relaciones` → `Mes a mes y Mercurio retrógrado` → `Plan de acción`。
  逐月章开头列出全部水逆窗口，再写「Smooth months: / Careful months:」（es「Meses más fluidos: / Meses que piden más atención:」）两行，各从对应标记中选 2–3 个。没有健康章节。
- 提示词 `prompts/annual-west.<locale>.v1.ts`：合规与语言规则来自 `prompts/west-rules.ts`（逐字取自 numerology-full v4 / v6 与 natal-full v2，旧提示词改为引用它且文本不变，评测锁核对）；
  只用西方数字命理与占星，不提八字、紫微等东方体系。
- 个人数核对：紧跟四位年份的「2027 … Personal Year N / año personal N」指向明确，生成后兜底按报告年与生日改正（`guard.ts`）；
  独立写法（「Personal Year 4」「año personal 4」）可能是在讲九年周期的一般含义，按数据改写会把正确讲解改错，因此只报不改：
  与「<月> (Personal Month N)」的个人月配对一起由 `annual-months.ts` 的 `westMonthPairs` 判定，评测 `personalNumbers` 判失败，
  线上生成后写 `readings.annual_month_pairs` warn 日志（同 annual-east）。三级标题按 Markdown 规则要求「### 」后有空格（东西两版结构检查相同）。
- 解锁卡示例段落按报告年复算生成（`annualWestSample`，首次读取时计算并缓存），换报告年不用改文案。
- 免费区的主数写成「主数/约简数」（22/4、11/2），主题、关键词与链接按约简数，与付费报告里的主数一致（设计师 2026-12-09 验收后协调者定）；读屏名称写成「22, read as 4」，不念斜杠。
- 免费区（另一任务的页面）直接调用 `annualWestYear(birth, yearTransits(chart | null, ANNUAL_REPORT_YEAR))`（`annual-west-data.ts`，不含提示词），
  与服务端复算同一函数；只有生日时不显示行运块。
### 7.4 色带、页脚与导流

- `ANNUAL_REPORT_LOCALES.west = ['en', 'es']`，`FEATURED.west.annual` 登记 2027 的报告页 `yearly-forecast`，没有文字链接，`seasonYields: false`（季节位仍是月相）。
- 西方站季节位不让位，页头下拉也照旧（NavWestB 的五项）：`featuredNavTools` 只在季节位让位时把年度报告页补进下拉，西方站的年度报告页从色带、页脚与「全部工具」进入。
- 色带说明句不写逐月（与东方站 4.3 相同），按钮含报告页主词；单测对两站各语言的说明句做机械检查。
- 页脚第一栏在 personal year 之后加 `yearly-forecast`（en 22 条、es 以实际页面为准，均不超过 25）。
- 导流：`west-content/yearly-forecast/lead.tsx` 的 `YearlyForecastLead`，放在 personal year 计算器与 1–9 年份数页（en、es）、出生星盘、逆行日历、12 个星座档案页（en）的正文末尾，
  一段承接加一个正文链接，锚文本为报告页主词（与页脚同一写法，全站同一目标不超过两种表述）；不改这些页的标题、地址与正文结构。

- 评测套件 `evals/readings-annual-west`（另逐项核对逐月章开头的每个水逆窗口：起止、星座与宫位）：样本为 1990-05-15 10:30 里斯本的 en、es，及同一生日只给日期的 en、es。示例报告流程同决策 3。
- 页面 `/yearly-forecast`、`/es/pronostico-anual` 进西方站工具注册表（任务 7.3）。

## 并行与共享文件

- `catalog.ts`、`packages/db/src/schema/readings.ts`、`settings.project.ts` 只由任务 2 修改。
- `featured.ts` 只由任务 4 修改。
- `yearly-tool/*` 由任务 3 修改。
- `site-footer.tsx` 与 `template.config.ts` 由任务 5 修改。
- 文案 `apps/web/messages/*.json` 各任务只追加自己前缀的键（`annual_*`、`footer_*`、`yearly_*`），后合并的一方 rebase。
- 界面文字合并前按项目规则交 Gemini 4 Neon 复审。
