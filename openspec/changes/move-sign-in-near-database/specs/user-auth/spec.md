## ADDED Requirements

### Requirement: 登录与注册在数据库旁边执行
登录、注册、第三方登录回调与全部扣防刷额度的认证接口 SHALL 由放置在数据库附近的登录 Worker 执行，web 只转发。访客 IP、国家、Host、Cookie、限流、人机验证、请求 ID、日志、归因与报错 MUST 与就地执行一致。登录 Worker MUST NOT 能从外部访问，MUST NOT 接受 web 约定格式以外的请求，MUST NOT 保存密钥。web 没有绑定登录 Worker 时 SHALL 就地执行；调用失败时 MUST 返回错误且不重做。公开页面 MUST NOT 依赖登录 Worker。扣同一组 IP 与邮箱额度的认证接口 MUST 在同一处计数。会话的 KV 副本与数据库不一致时 MUST 以数据库为准。

#### Scenario: 东方站访客用 Google 首次注册
- **WHEN** 日本访客在东方站完成 Google 授权并回到回调地址
- **THEN** 账号属于东方站，会话记录的 IP 是访客 IP，Cookie 写在访客访问的域名上，浏览器跳回原页面

#### Scenario: 切换认证接口不会多得额度
- **WHEN** 同一 IP 或同一邮箱在登录、发验证码、验证邮箱、找回密码、重置密码、两步验证之间切换
- **THEN** 次数合计到限额就返回 429

#### Scenario: 访客附近还是旧的会话副本
- **WHEN** 用户刚验证邮箱、开启两步验证或重置密码，访客附近的 KV 副本还没更新
- **THEN** 会话立即显示已验证、已开启；重置密码前的会话立即失效

#### Scenario: 伪造内部请求
- **WHEN** 有人向公开站点发送内部格式的请求，或在请求头里伪造访客 IP
- **THEN** web 按普通请求处理，IP 仍取自边缘

#### Scenario: 登录 Worker 不可用
- **WHEN** web 调用登录 Worker 失败
- **THEN** 登录返回 500，公开页面照常打开

### Requirement: 访客断开后登录处理仍会做完
访客在登录、注册或回调途中断开时，系统 SHALL 把已开始的处理做完（平台上限为断开后 30 秒），包括建账号、建会话与登记的积分发放。

#### Scenario: Google 回调途中关掉页面
- **WHEN** 首次注册的访客在回调返回前断开
- **THEN** 账号、个人空间、会话与积分都齐全，下次打开网站可以正常登录
