# web-worker-footprint Specification

## Purpose

约束 web Worker 上传包里装什么：构建期内容正文与分享图片渲染引擎不进包，正文改为按需读取、渲染交给独立 Worker；读取失败时公开页面的表现；上传包预算随实测只减不增。

## Requirements

### Requirement: 内容正文不打进 web Worker 包
构建期生成的内容集合 SHALL 在服务端构建中只保留索引字段（标识、语言、标题、描述、更新日期、内链等）；正文字段 MUST 作为同一版本的内部静态资源发布，服务端用到时 SHALL 按条读取。隔离区内 SHALL 只缓存完整读取成功的值，并有条数与字节数上限；失败结果 MUST NOT 缓存，未完成的读取 MUST NOT 跨请求共享（并发请求各读各的）。读取到的内容 MUST 与拆分前逐字相同，页面、预渲染输出、站点地图与 hreflang MUST NOT 因此变化。

#### Scenario: 客户端导航到塔罗牌义页
- **WHEN** 访客从塔罗工具页客户端导航到某张牌的牌义页
- **THEN** 牌义正文、FAQ 与相关链接与拆分前相同，web Worker 上传包中不含该牌的正文

#### Scenario: 预渲染输出不变
- **WHEN** 拆分前后各构建一次
- **THEN** 两次构建的全部预渲染 HTML 与站点地图逐字相同（构建日期等已知可变字段除外）

#### Scenario: 同一隔离区重复读取
- **WHEN** 同一隔离区内一条内容已完整读取成功且仍在缓存中，再次请求它
- **THEN** 直接使用缓存，不再读取静态资源

#### Scenario: 读取未完成或失败后再次读取
- **WHEN** 一个请求对某条内容的读取失败，或尚未完成就被放弃，另一个请求读取同一条内容
- **THEN** 后者自己重新读取，不等待前者，也不得到前者的失败结果

### Requirement: 内部数据路径不对外提供
内容正文等按需读取的数据所在的内部路径 MUST NOT 被公开访问：任何站点、任何方法请求这些路径 SHALL 在任何跳转之前返回 404，响应 MUST NOT 含正文，且 MUST NOT 被缓存为公开内容或进入站点地图。

#### Scenario: 直接请求内部正文文件
- **WHEN** 环境正常，访客以接受 HTML 的 GET 或 HEAD（含没有 Accept 或 `*/*`）直接请求某条内容正文 JSON 的地址
- **THEN** GET 返回本站风格的 404 页面，HEAD 返回同样的 404 状态、没有响应体

#### Scenario: 其他方法或不接受 HTML 的请求
- **WHEN** 请求内部数据路径时使用其他方法，或 Accept 不含 HTML（如 `application/json`）
- **THEN** 返回纯文本 404 与 `no-store`，不返回 405 或 406

#### Scenario: 环境校验失败时请求内部路径
- **WHEN** 运行时环境校验失败，有人请求内部数据路径
- **THEN** 返回纯文本 404 与 `no-store`，不返回 500

### Requirement: 按需数据读取失败时的表现
内容正文读取失败时，已预渲染的公开页面 MUST 照常返回；需要该数据的动态请求（server function 与整页渲染）SHALL 固定返回 503 且带 `no-store`，记录结构化错误日志，MUST NOT 输出部分内容或错误语言的文字。读取路径 MUST NOT 访问数据库。

#### Scenario: 静态资源读取失败
- **WHEN** 内部正文读取返回错误，访客客户端导航到一张牌的牌义页
- **THEN** 响应为 503 与 `no-store`，显示带站点导航的错误界面；直接打开该牌义页的预渲染地址仍返回完整页面

#### Scenario: 数据库不可达
- **WHEN** 数据库不可达，访客浏览内容页与客户端导航
- **THEN** 内容读取不受影响，不产生数据库连接

### Requirement: 上传包预算只减不增
每完成一步瘦身并上线后，web Worker 的上传包预算 SHALL 下调到 CI 实测值加不超过 150 KiB 的余量；预算 MUST NOT 调高。新增的 Worker SHALL 与 web、jobs 一样进入合并前的体积与启动耗时检查。web 预算 MUST NOT 高于 4900 KiB，也 MUST NOT 写成 `null` 关掉检查；合并前 SHALL 对照目标提交上的预算，任何调高都使检查失败。

#### Scenario: 继续瘦身后下调预算
- **WHEN** 当前 web 预算为 4900 KiB，又一步瘦身使 CI 实测 web 包降到 4600 KiB
- **THEN** 同一合并请求把 web 预算下调到不高于 4750 KiB

#### Scenario: 重新调高预算
- **WHEN** 目标提交上的 web 预算为 4900 KiB，合并请求把它改为 4901 KiB 或模板默认的 5400 KiB
- **THEN** 合并前检查失败，提示先瘦身而不是调高预算

#### Scenario: 新 Worker 超出预算
- **WHEN** 分享渲染 Worker 的包超过其预算
- **THEN** 合并前检查失败并列出最大的模块
