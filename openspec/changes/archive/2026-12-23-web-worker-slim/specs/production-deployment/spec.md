# 生产发布（增量）

## MODIFIED Requirements

### Requirement: 生产发布顺序、串行与版本确认
生产发布 MUST 串行执行，按「解析部署资源 → 核对分享渲染协议 → 构建 jobs、分享渲染 Worker 与 web → 数据库迁移 → 部署 jobs → 部署分享渲染 Worker → 部署 web」顺序进行，任一步失败 MUST 停止后续步骤；资源解析、协议核对或构建失败时 MUST NOT 执行迁移。生产资源解析 MUST 只查找、不创建，jobs、分享渲染 Worker 与 web MUST 使用解析生成的部署配置。web 部署后 SHALL 轮询 `GET /api/health`，直到返回 200、`db.status` 为 `up` 且 `version` 等于本次提交的完整 SHA；限定时间内未满足 MUST 使流水线失败。随后 SHALL 只读核对 web、jobs 与分享渲染 Worker 的当前部署都只有本次上传的一个版本且占 100%，web 健康接口回报的 Worker 版本 ID 与控制面一致，不满足 MUST 使流水线失败并给出排查提示。日志 MUST NOT 包含连接串或密钥。

#### Scenario: 正常发布
- **WHEN** 已审批的生产发布开始
- **THEN** 资源解析找到全部生产资源，分享渲染协议核对通过，jobs、分享渲染 Worker 与 web 构建成功后，生产数据库应用全部迁移，随后 jobs、分享渲染 Worker、web 依次部署，健康检查返回本次完整 SHA

#### Scenario: 生产资源缺失
- **WHEN** 已审批的生产发布中，资源解析找不到约定名称的生产队列
- **THEN** 流水线在构建前失败，不创建该队列，不执行迁移，生产继续运行上一版本

#### Scenario: 构建失败
- **WHEN** 生产发布的 web 构建失败
- **THEN** 不执行迁移，生产数据库与 Worker 均不变，流水线失败

#### Scenario: 迁移失败
- **WHEN** 生产迁移失败
- **THEN** jobs、分享渲染 Worker 与 web 均不部署，生产继续运行上一版本，流水线失败

#### Scenario: 并发发布
- **WHEN** 一次生产发布进行中又推送了新的版本 tag
- **THEN** 新发布等待前一次完整结束后才开始，进行中的发布不被取消

#### Scenario: 分享渲染 Worker 部署失败
- **WHEN** 生产发布中分享渲染 Worker 部署失败
- **THEN** web 不部署，线上 web 继续调用上一版渲染 Worker，流水线失败

#### Scenario: 版本核对时边缘尚未传播完
- **WHEN** 部署后核对版本时，边缘仍回报上一版本
- **THEN** 有限次重试且有总时限，超过后仍不一致 MUST 使流水线失败并给出排查提示

#### Scenario: 版本核对时令牌被拒
- **WHEN** 核对版本的请求返回 401 或 403
- **THEN** 直接失败，MUST NOT 重试

#### Scenario: 回滚到没有版本绑定的旧 tag
- **WHEN** 回滚的目标 tag 中 web 部署配置未声明 version_metadata 绑定
- **THEN** MUST NOT 探测健康接口的 Worker 版本字段（边缘上可能仍是上一版回报的 ID），只核对控制面；旧 tag 的完整提交仍由健康检查核对

## ADDED Requirements

### Requirement: 切换分享渲染 Worker 前核对请求协议
生产发布 SHALL 在构建、数据库迁移和任何部署之前，核对目标提交与线上分享渲染 Worker 的请求协议版本相同；线上版本取其当前部署的唯一版本所记录的提交。两者不同，或无法确认线上协议（多个版本分流、没有提交记录、读不到该提交、令牌被拒或查询出错）时 MUST 停止，生产 MUST NOT 有任何变化。协议升级 MUST 先发布同时接受新旧两版的渲染 Worker，再发布改用新版本的 web。

#### Scenario: 协议不同
- **WHEN** 目标提交的协议版本与线上分享渲染 Worker 不同
- **THEN** 流水线在构建和迁移前失败，数据库与三个 Worker 均不变

#### Scenario: 无法确认线上协议
- **WHEN** 线上分享渲染 Worker 在多个版本间分流，或当前版本是没有提交记录的手工部署
- **THEN** 流水线同样在构建和迁移前失败

#### Scenario: 分享渲染 Worker 首次上线
- **WHEN** 线上还没有分享渲染 Worker（部署列表为空，或接口以 404 和错误码 10007 明确回答不存在）
- **THEN** 核对通过，由本次发布创建它；其他 404 不算首次上线，仍然失败

#### Scenario: 目标是拆分前的旧 tag
- **WHEN** 目标 tag 中还没有分享渲染 Worker 应用
- **THEN** 跳过协议核对以及它的构建与部署，线上已有的分享渲染 Worker 保留不删

### Requirement: 常规回滚只回滚 web
线上出问题时 SHALL 先单独把 web 回滚到目标版本，jobs 与分享渲染 Worker 保持现状，MUST NOT 先删除或先回滚分享渲染 Worker。目标 web MUST 与线上分享渲染 Worker 协议相同，或是自带渲染器的拆分前版本；跨迁移时 MUST 符合回滚的 schema 兼容规则。只有确认问题出在分享渲染 Worker、且目标版本与当前 web 协议相容时，才可以单独回滚它。重发整条旧 tag 会依次重新部署 jobs、分享渲染 Worker 与 web，只适用于协议相容的 tag。

#### Scenario: 常规回滚
- **WHEN** 新版 web 上线后出问题，上一版 web 与线上分享渲染 Worker 协议相同
- **THEN** 只把 web 切回上一版本并核实它占 100%、两站健康接口回报目标提交、分享卡能返回 PNG；jobs 与分享渲染 Worker 不变

#### Scenario: 重发协议不同的旧 tag
- **WHEN** 维护者重发一个与线上分享渲染 Worker 协议不同的旧 tag
- **THEN** 流水线停在协议核对，生产没有变化；MUST NOT 绕过核对，改用只回滚 web，目标 web 协议也不相容时须先发布同时接受两版的渲染 Worker
