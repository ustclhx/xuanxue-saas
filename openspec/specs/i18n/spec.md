# i18n Specification

## Purpose

让站点以模板配置的多种语言提供页面、邮件与错误提示，并定义语言的选择、记忆与回退规则。
通过公开页面的语言路由与跨设备保存的用户偏好保持语言体验一致，并在翻译缺失时使用默认语言保障可读性。

## Requirements

### Requirement: 语言路由
每种已配置语言 SHALL 归属于一个站点；站点的默认语言使用无前缀地址，其他语言使用小写语言前缀地址（如 `/zh-hant/`、`/zh-hans/`、`/ko/`）；东方站没有无前缀的默认语言。未配置的语言前缀 MUST 返回 404；属于其他站点的语言前缀 SHALL 301 到所属站点。`/zh/` 不是有效前缀，MUST 返回 404。

#### Scenario: 访问中文定价页
- **WHEN** 访客在东方站打开 `/zh-hant/pricing`
- **THEN** 页面以繁体中文显示

#### Scenario: 访问繁中排盘页
- **WHEN** 访客在东方站打开 `/zh-hant/八字排盤/`
- **THEN** 页面以繁体中文显示

#### Scenario: 访问简体排盘页
- **WHEN** 访客在东方站打开 `/zh-hans/八字排盘/`
- **THEN** 页面以简体中文显示

#### Scenario: 未配置的语言
- **WHEN** 访客打开 `/fr/`，而 `fr` 未配置
- **THEN** 返回 404

#### Scenario: 已移除的简体前缀
- **WHEN** 访客打开 `/zh/pricing`
- **THEN** 返回 404

#### Scenario: 默认语言没有第二套地址
- **WHEN** 默认语言为 `en`，访客打开 `/en/pricing`
- **THEN** 返回 301，`Location` 为 `/pricing`

#### Scenario: 大小写前缀
- **WHEN** 配置了 `zh-Hant`，访客打开 `/zh-Hant/pricing`
- **THEN** 返回 301，`Location` 为 `/zh-hant/pricing`

#### Scenario: 浏览器语言不影响响应
- **WHEN** 分别以 `Accept-Language: zh-CN` 与 `Accept-Language: en-US` 请求 `/`
- **THEN** 两次响应状态均为 200、都没有 `Location`，正文语言相同

### Requirement: 语言选择与记忆
首次访问无前缀地址时，系统 SHALL 根据浏览器语言偏好建议对应语言（不自动跳转搜索引擎爬虫）；用户手动切换后 SHALL 记住选择，已登录用户的选择 SHALL 保存到账号设置并在其他设备生效。认证页（登录、注册、找回密码、重置密码、邮箱验证与接受邀请）首次访问时 MUST NOT 展示语言选择或建议，SHALL 直接按浏览器语言偏好进入对应语言的同一页面（以带语言前缀的地址返回）；该进入动作 MUST NOT 记录为用户选择。语言切换控件 SHALL 位于站点页头右上角。

#### Scenario: 登录用户换设备
- **WHEN** 用户在一台设备上把语言改为中文，然后在另一台设备登录
- **THEN** 应用区以中文显示

#### Scenario: 注册后第一次进入应用区
- **WHEN** 访客在某语言的注册页注册，或在该语言的登录页用邮箱验证码、Google 首次登录而新建账号（如东方站 `/ja/register`、西方站 `/es/login`）
- **THEN** 账号语言记为该页语言，第一次进入应用区即以该语言显示；之后用户在账户设置中改的语言照常生效，不被改回

#### Scenario: 认证页首次访问
- **WHEN** 浏览器语言为 `ko-KR` 的访客第一次打开东方站的 `/login`，且没有语言偏好记录
- **THEN** 浏览器被带到 `/ko/login`（保留查询参数），页面直接以韩语显示，不出现语言选择或建议，且不写入语言偏好

#### Scenario: 浏览器语言不属于本站
- **WHEN** 浏览器语言为本站未配置的语言
- **THEN** 认证页保持原地址与默认语言，不跨站跳转

#### Scenario: 用户手动切换后记住
- **WHEN** 访客通过页头语言控件切换为繁体中文
- **THEN** 之后访问认证页与其他页面都以繁体中文显示，直到用户再次切换

### Requirement: 文案回退
某条文案在当前语言中缺失时，系统 SHALL 回退到默认语言显示，MUST NOT 显示文案键名；构建时 SHALL 报告各语言缺失的文案。

#### Scenario: 缺少一条翻译
- **WHEN** 中文文案文件缺少某个按钮的翻译
- **THEN** 页面上该按钮显示默认语言文本，构建日志列出缺失项

### Requirement: 邮件与错误提示多语言
系统发送的邮件 SHALL 使用收件用户设置的语言（未设置时用默认语言）；接口返回的业务错误 SHALL 以错误码表示，由前端按当前语言显示提示。

#### Scenario: 中文用户的验证邮件
- **WHEN** 语言设置为中文的用户请求重置密码
- **THEN** 收到中文的重置密码邮件

### Requirement: v1 语言集合
v1 SHALL 提供 `en`（西方站默认）、`zh-Hant`、`zh-Hans`、`ko` 四种语言的全部用户可见文案（营销、工具、认证、账户、计费、邮件、错误提示）；后台文案缺失时允许回退到英语。`zh-Hans` 的文案 SHALL 由繁体文案转换并经运营方抽检后上线。

#### Scenario: 韩语用户收到验证邮件
- **WHEN** 语言设置为 `ko` 的用户请求邮箱验证码
- **THEN** 收到韩语邮件

#### Scenario: 简体用户收到重置密码邮件
- **WHEN** 语言设置为 `zh-Hans` 的用户请求重置密码
- **THEN** 收到简体中文的重置密码邮件

### Requirement: 简体与繁体的偏好归属
浏览器语言偏好匹配时，简体中文标签（如 `zh-CN`、`zh-SG`）SHALL 匹配到 `zh-Hans`；繁体中文标签（如 `zh-TW`、`zh-HK`、`zh-MO`）SHALL 匹配到 `zh-Hant`；只有主语言 `zh` 而没有地区标签时 SHALL 匹配到 `zh-Hant`，与变更前的行为保持一致。

#### Scenario: 简体浏览器首次访问东方站
- **WHEN** 浏览器的 Accept-Language 为 `zh-CN,zh;q=0.9` 的访客首次访问东方站无前缀入口
- **THEN** 系统建议切换到 `zh-Hans`，不自动跳转

#### Scenario: 繁体浏览器首次访问东方站
- **WHEN** 浏览器的 Accept-Language 为 `zh-TW` 的访客首次访问东方站无前缀入口
- **THEN** 系统建议切换到 `zh-Hant`
