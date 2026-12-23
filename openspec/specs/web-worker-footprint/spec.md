# web-worker-footprint Specification

## Purpose

约束 web Worker 上传包里装什么：构建期内容正文与分享图片渲染引擎不进包，正文改为按需读取、渲染交给独立 Worker；读取失败时公开页面的表现；上传包预算随实测只减不增。

## Requirements

### Requirement: 内容正文不打进 web Worker 包
构建期生成的内容集合 SHALL 在服务端构建中只保留索引字段（标识、语言、标题、描述、更新日期、内链等）；正文字段 MUST 作为同一版本的内部静态资源发布，服务端用到时 SHALL 按条读取并在隔离区内缓存。读取到的内容 MUST 与拆分前逐字相同，页面、预渲染输出、站点地图与 hreflang MUST NOT 因此变化。

#### Scenario: 客户端导航到塔罗牌义页
- **WHEN** 访客从塔罗工具页客户端导航到某张牌的牌义页
- **THEN** 牌义正文、FAQ 与相关链接与拆分前相同，web Worker 上传包中不含该牌的正文

#### Scenario: 预渲染输出不变
- **WHEN** 拆分前后各构建一次
- **THEN** 两次构建的全部预渲染 HTML 与站点地图逐字相同（构建日期等已知可变字段除外）

#### Scenario: 同一隔离区重复读取
- **WHEN** 同一隔离区内连续两次请求同一条内容
- **THEN** 第二次不再读取静态资源

### Requirement: 内部数据路径不对外提供
内容正文等按需读取的数据所在的内部路径 MUST NOT 被公开访问：任何站点、任何方法请求这些路径 SHALL 返回与普通不存在页面相同的 404，且 MUST NOT 被缓存为公开内容或进入站点地图。

#### Scenario: 直接请求内部正文文件
- **WHEN** 访客直接请求某条内容正文 JSON 的地址
- **THEN** 返回本站风格的 404，响应中不含正文

### Requirement: 按需数据读取失败时的表现
内容正文读取失败时，已预渲染的公开页面 MUST 照常返回；需要该数据的动态请求 SHALL 返回 5xx 且带 `no-store`，记录结构化错误日志，MUST NOT 输出部分内容或错误语言的文字。读取路径 MUST NOT 访问数据库。

#### Scenario: 静态资源读取失败
- **WHEN** 内部正文读取返回错误，访客客户端导航到一张牌的牌义页
- **THEN** 显示带站点导航的错误界面，响应带 `no-store`；直接打开该牌义页的预渲染地址仍返回完整页面

#### Scenario: 数据库不可达
- **WHEN** 数据库不可达，访客浏览内容页与客户端导航
- **THEN** 内容读取不受影响，不产生数据库连接

### Requirement: 上传包预算只减不增
每完成一步瘦身并上线后，web Worker 的上传包预算 SHALL 下调到 CI 实测值加不超过 150 KiB 的余量；预算 MUST NOT 调高。新增的 Worker SHALL 与 web、jobs 一样进入合并前的体积与启动耗时检查。web 预算 SHALL 不高于模板默认的 5400 KiB。

#### Scenario: 内容拆分上线后
- **WHEN** 内容正文拆分合并且 CI 实测 web 包为 6300 KiB
- **THEN** 同一合并请求把 web 预算改为不高于 6450 KiB，之后任何调高预算的提交被合并前检查拦下

#### Scenario: 新 Worker 超出预算
- **WHEN** 分享渲染 Worker 的包超过其预算
- **THEN** 合并前检查失败并列出最大的模块
