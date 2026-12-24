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
首次访问无前缀地址时，系统 SHALL 根据浏览器语言偏好建议对应语言（不自动跳转搜索引擎爬虫）；用户手动切换后 SHALL 记住选择，已登录用户的选择 SHALL 保存到登录账号并在其他设备生效。认证页（登录、注册、找回密码、重置密码、邮箱验证与接受邀请）MUST NOT 展示语言建议，语言 SHALL 只由地址决定（不按浏览器语言或 Cookie 跳转）：两站无前缀认证页都是英文页面，按 Host 显示本站品牌；带语言前缀的认证页为该语言。语言切换控件 SHALL 位于站点页头右上角。

#### Scenario: 登录用户换设备
- **WHEN** 用户在一台设备上把语言改为中文，然后在另一台设备登录
- **THEN** 应用区以中文显示

#### Scenario: 认证页首次访问
- **WHEN** 浏览器语言为 `ko-KR` 的访客第一次打开东方站的 `/login?redirect=/bazi-calculator`
- **THEN** 直接返回英文登录页（不跳转、保留查询参数），品牌为东方站的 Ganjiday，不出现 Arcanumber，打开页面不写入语言记录

#### Scenario: 带语言前缀的认证页
- **WHEN** 访客打开东方站的 `/ko/login`
- **THEN** 页面以韩语显示，语言菜单可切到同一认证页的英文版本 `/login` 并保留回跳地址

#### Scenario: 用户手动切换后记住
- **WHEN** 访客通过页头语言控件切换为繁体中文
- **THEN** 之后的应用区与错误页以繁体中文显示，直到用户再次切换；公开页与认证页的语言只由地址决定，从繁体中文页面进入的认证页带 `/zh-hant` 前缀

### Requirement: 应用区与登录跳转沿用访客的语言
应用区地址不带语言。访客在认证页提交登录、注册或发起第三方登录时，系统 SHALL 把该页语言写进语言 Cookie（`PARAGLIDE_LOCALE`，不新增 Cookie）。账号没有保存语言时，应用区 SHALL 依次按链接带的 `lang` 参数（邮件，以及公开页面上进入应用区的链接）、站内跳转时访客所在公开页的语言、语言 Cookie 取语言，最后按本站规则回退（东方站繁体中文）；账号保存了本站语言时以账号为准。未登录转到登录页、第三方登录授权状态丢失、后台退出时，登录页语言 SHALL 用同样的线索。以上各项只认本站已开放的语言；后台界面语言 MUST NOT 当成前台语言；公开页与认证页的语言 MUST NOT 读取该 Cookie。

#### Scenario: 第三方登录后直接进应用区
- **WHEN** 没有保存语言的账号在东方站 `/login?redirect=/app?buy=…` 用 Google 登录，回到 `/app?buy=…`
- **THEN** 应用区以英文显示；从 `/ko/login` 发起的以韩语显示

#### Scenario: 会话过期后打开应用区
- **WHEN** 在东方站英文登录页登录过的访客会话过期，直接打开 `/app`
- **THEN** 转到英文登录页 `/login`；没有任何语言线索时转到 `/zh-hant/login`

#### Scenario: 授权状态丢失
- **WHEN** 第三方登录回调找不到授权状态（过期或重复打开回调地址）
- **THEN** 回到本站登录页并提示失败，语言取语言 Cookie，没有则按本站规则回退

#### Scenario: 在另一个浏览器打开报告邮件
- **WHEN** 没有保存语言的账号在没有语言 Cookie 的浏览器打开报告完成邮件里的 `/app/…?lang=en`
- **THEN** 登录页与应用区都是英文，语言写进语言 Cookie，账号保存的语言不变

#### Scenario: 从公开页面整页进入应用区
- **WHEN** 访客在公开页面用新标签打开、禁用脚本时点击或在页面水合前点击进入账户页或个人空间的链接，浏览器里留着另一种语言的 Cookie
- **THEN** 登录页（未登录时）与应用区（账号没有保存语言时）都用那个公开页面的语言

#### Scenario: 后台退出
- **WHEN** 管理员在东方站中文或英文后台退出，且没有前台语言记录
- **THEN** 进入 `/zh-hant/login`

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
