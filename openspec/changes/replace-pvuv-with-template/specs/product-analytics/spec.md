## ADDED Requirements

### Requirement: pvuv 页面统计
系统 SHALL 只通过 `features/analytics` 的配置驱动实现加载 pvuv.ai：生产配置 `PVUV_SITES` 把 `arcanumber.com` 与 `ganjiday.com` 各自映射到自己的 site，`www.` 前缀归入对应站点，未登记的域名（staging、`*.workers.dev`、预览）MUST NOT 统计。任何页面在任何时刻 MUST 最多加载一份 f.js。重置密码、接受邀请、邮箱验证、分享链接、应用区、后台与接口页面 MUST NOT 输出 pvuv 配置或加载 f.js。访客发送 DNT 或 GPC、或 `features.analytics` 关闭时 MUST NOT 加载 f.js 或转发事件。上报的地址 MUST 只保留域名、折叠令牌后的路径与 `utm_*` 参数；工具页 `#r=`、结果页 `?unlock=` 与 `&checkout=` MUST 被去掉。CSP 只在配置时放行 pvuv 的脚本与上报来源。

#### Scenario: 两站各自上报
- **WHEN** 访客打开 `https://www.arcanumber.com/` 与 `https://ganjiday.com/zh-hant`
- **THEN** 页面各有一份 f.js，`data-site` 分别为 `9WXDSwET` 与 `jphDLWjj`

#### Scenario: 客户端多次导航
- **WHEN** 访客从首页依次客户端跳到工具页、结果、定价再回首页
- **THEN** 整个过程只请求一次 f.js，页面上始终只有一个 pvuv 脚本元素

#### Scenario: 敏感页
- **WHEN** 访客直接打开带令牌的重置密码页或分享页
- **THEN** head 中没有 `#xuanxue-pvuv`，页面不加载 f.js

#### Scenario: 从敏感页跳到公开页
- **WHEN** 访客在重置密码页客户端导航到首页
- **THEN** 这一次导航就插入 f.js 并上报首页浏览

#### Scenario: 请勿跟踪
- **WHEN** 浏览器发送 DNT 或 GPC 的访客打开公开页
- **THEN** 不加载 f.js，不向 pvuv 发送任何请求

#### Scenario: 出生数据不外传
- **WHEN** 访客打开带 `#r=` 的工具结果或带 `?unlock=…&checkout=…` 的结果页
- **THEN** 上报给 pvuv 的地址不含片段、`unlock` 与 `checkout` 参数

#### Scenario: staging 不统计
- **WHEN** 访客打开 staging 公开页
- **THEN** head 中没有 pvuv 配置，CSP 不放行 pvuv 域名
