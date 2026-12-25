## ADDED Requirements

### Requirement: 登录 Worker 随 web 发布
预发与生产发布 SHALL 用 web 的同一份构建产物，在 web 之前部署登录 Worker，并核对它的当前部署只有本次版本且占 100%。它的配置 SHALL 由 web 的部署配置生成。web 的任何环境 MUST NOT 带有标记登录 Worker 身份的变量。目标版本没有登录 Worker 绑定时 SHALL 跳过它的部署与核对。常规回滚 SHALL 只回滚 web。

#### Scenario: 重发还没有登录 Worker 的旧 tag
- **WHEN** 发布目标的 web 配置没有登录 Worker 绑定
- **THEN** 流水线跳过登录 Worker，web 就地处理登录
