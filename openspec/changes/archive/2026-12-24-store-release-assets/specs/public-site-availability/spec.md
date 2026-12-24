## ADDED Requirements

### Requirement: 发版期间本版缺少的构建文件从私有桶取
`/assets/` 下文件名带内容指纹、当前版本没有的文件，web Worker SHALL 从本环境的发版文件桶读取，取到时返回原内容、正确的 `Content-Type` 与 `Cache-Control: public, max-age=31536000, immutable`。MUST 在 2 秒内完整读入且长度与对象一致后才返回 200。没有绑定、桶里没有、桶或正文出错、超时、文件超过上限，或本实例在途读取已到上限时 MUST 返回 `Cache-Control: no-store` 的 404，MUST NOT 返回 5xx。当前版本已有的文件 MUST NOT 读桶。桶 MUST NOT 公开，读取范围 MUST 限于该前缀下带指纹的文件，source map 与其他对象 MUST NOT 可读。每个 Worker 实例 SHALL 限制同时在途的桶读取，同名并发请求 SHALL 共用一次读取，失败日志 MUST NOT 随请求数增长。

#### Scenario: 新页面的脚本请求落到旧版本
- **WHEN** 发版后新旧版本混用，新页面引用的脚本请求由旧版本处理
- **THEN** 旧版本从桶里取到该脚本并返回 200，页面正常可用

#### Scenario: 桶不可用
- **WHEN** 当前版本没有请求的脚本，且读桶报错或超时
- **THEN** 返回不缓存的 404，其他页面与静态文件不受影响

#### Scenario: 正文读到一半出错
- **WHEN** 桶已给出对象，但正文中断、卡住或长度不符
- **THEN** 返回不缓存的 404，浏览器不会缓存残缺的脚本

#### Scenario: 大量请求不同的缺失文件
- **WHEN** 同一实例在途的桶读取已到上限
- **THEN** 超出的请求不读桶，直接返回不缓存的 404

#### Scenario: 试图读取其他对象
- **WHEN** 请求地址含编码后的路径分隔符、`..`，或文件名不带指纹、以 `.map` 结尾
- **THEN** 不读桶，返回不缓存的 404
