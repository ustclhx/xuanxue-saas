## ADDED Requirements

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
