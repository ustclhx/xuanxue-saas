## ADDED Requirements

### Requirement: 西方站年度报告页
西方站 SHALL 提供常青地址 `/yearly-forecast`（en）与 `/es/pronostico-anual`（es），标题与正文聚焦报告年份；免费结果给出该年个人年数、全年主题与 12 个个人月数，提供出生时间与地点时给出该年慢行星行运落宫与水逆窗口；解锁卡挂 `annual-west`。

#### Scenario: 只有生日
- **WHEN** 访客只填生日
- **THEN** 显示个人年与 12 个个人月，不显示行运块
