## ADDED Requirements

### Requirement: 预发部署前另存构建文件
staging 发布 SHALL 在构建之后、部署任何 Worker 之前，用与生产相同的脚本把本版带指纹的构建文件存入预发专用的私有桶，桶或清理规则缺失时自动创建；失败 MUST 停止后续部署。发现会提前删除文件的清理规则时 MUST 停下，MUST NOT 自动修改。手动发布 SHALL 提供与生产相同的跳过选项，默认关闭。

#### Scenario: 首次运行
- **WHEN** 预发的发版文件桶还不存在
- **THEN** 流水线创建桶与清理规则并上传全部文件，然后继续部署

#### Scenario: 令牌没有写权限
- **WHEN** 部署令牌不能写 R2
- **THEN** 流水线在部署 Worker 之前失败，报错指出缺少的权限
