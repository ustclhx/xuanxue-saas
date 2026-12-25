# production-deployment Specification

## Purpose
定义 Cloudflare 形态生产环境如何从已验证的提交受控发布、确认版本与可用性，以及生产数据库如何备份、恢复与隔离凭据，使生产上线不依赖开发者本机且可回滚、可恢复。

## Requirements

### Requirement: 生产发布由 tag 触发并只发布已验证的提交
生产发布 SHALL 只由推送到 main 历史上提交的版本 tag 触发（回滚与紧急修复可对版本 tag 手动触发），并 MUST 经 GitHub `production` environment 审批后才获得生产凭据。仓库带预发发布流水线时（模板与保留预发的项目），被发布的提交 MUST 已成功完成 staging 发布；不带预发的项目不要求 staging 发布。被发布的提交 MUST 已在 main 上通过 CI；只有以下两种情况可以不要求 CI 通过：仓库发布阶段为测试阶段，或发布阶段为上线后、手动触发并选择紧急修复且填写原因。不满足条件时流水线 MUST 在执行任何迁移前失败。每次不要求 CI 的发布 MUST 在流水线摘要中记录绕过类型、原因与触发人。

#### Scenario: 已验证提交发布
- **WHEN** 对一个已通过 CI 的 main 提交推送版本 tag（仓库带预发时该提交 staging 发布也已成功），并由审批人批准
- **THEN** 流水线开始生产迁移与部署

#### Scenario: 未在 staging 验证的提交
- **WHEN** 仓库带预发发布流水线，版本 tag 指向的提交没有成功的 staging 发布记录，或不在 main 历史上
- **THEN** 流水线失败，生产数据库与 Worker 均不变

#### Scenario: 不带预发的项目
- **WHEN** 仓库没有预发发布流水线，版本 tag 指向 main 上已通过 CI 的提交，并由审批人批准
- **THEN** 流水线不查询 staging 记录，直接开始生产迁移与部署

#### Scenario: 不带预发的项目发布不在 main 上的提交
- **WHEN** 仓库没有预发发布流水线，版本 tag 指向的提交不在 main 历史上
- **THEN** 流水线在迁移前失败

#### Scenario: 未获审批
- **WHEN** 版本 tag 已推送但 production environment 审批未通过
- **THEN** 流水线不获取生产凭据，也不执行迁移或部署

#### Scenario: 上线后 CI 失败的提交
- **WHEN** 发布阶段为上线后，版本 tag 指向的提交 CI 失败，且不是手动触发的紧急修复
- **THEN** 流水线在迁移前失败

#### Scenario: 上线后紧急修复
- **WHEN** 发布阶段为上线后，维护者对 CI 未完成的提交手动触发生产发布，选择紧急修复并填写原因
- **THEN** 流水线不要求 CI，仍要求审批（仓库带预发时仍要求 staging 发布成功），并在摘要中记录绕过原因与触发人

#### Scenario: 测试阶段发布
- **WHEN** 发布阶段为测试阶段，版本 tag 指向的提交 CI 未通过（仓库带预发时 staging 发布成功）
- **THEN** 流水线继续，并在摘要中记录本次未要求 CI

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

### Requirement: 生产冒烟只读
版本确认后，流水线 SHALL 对生产域名运行只读冒烟测试，至少覆盖首页、定价页与健康接口；冒烟 MUST NOT 注册用户、发起支付或写入生产业务数据。冒烟失败 MUST 使流水线失败并提示按 runbook 回滚。

#### Scenario: 冒烟通过
- **WHEN** 新版本健康检查通过
- **THEN** 首页与定价页返回 200 且渲染主要内容，生产数据库中没有冒烟产生的用户或订单

### Requirement: 生产与 staging 凭据和资源隔离
生产 MUST 使用独立的 Neon 项目、Hyperdrive、KV、Queues、Workflows、R2 与限流命名空间；仓库带预发时 MUST NOT 复用 staging 的数据库、资源 ID 或 secrets。生产迁移凭据 MUST 只存在于 `production` environment，PR 流水线与 staging 流水线（如有）MUST NOT 获得。

#### Scenario: PR 流水线
- **WHEN** 一个 PR 或 main → staging 发布运行
- **THEN** 其作业环境中不存在生产数据库凭据，也无法部署生产 Worker

#### Scenario: 不带预发项目的 PR 流水线
- **WHEN** 不带预发的项目运行 PR 或 main CI
- **THEN** 其作业环境中不存在生产数据库凭据，也无法部署生产 Worker

### Requirement: 生产数据库备份与恢复演练
生产数据库 SHALL 同时具备 Neon 时间点恢复与每日逻辑备份。逻辑备份 MUST 以只读角色生成、上传前加密，并存放在开启对象锁定或等效不可篡改保护的独立存储中，保留期限有文档说明。备份任务失败 MUST 产生可见告警。上线前及之后每季度 SHALL 各完成一次恢复演练：分别从时间点恢复与逻辑备份恢复到临时目标，运行校验并记录 RTO / RPO，且 MUST NOT 覆盖生产主分支。

#### Scenario: 每日逻辑备份
- **WHEN** 每日备份任务运行
- **THEN** 存储中新增一份加密备份，明文与数据库凭据不出现在日志或制品中

#### Scenario: 备份失败
- **WHEN** 备份任务无法连接数据库或上传失败
- **THEN** 任务失败并通知维护者，已有备份不被删除或覆盖

#### Scenario: 恢复演练
- **WHEN** 维护者执行恢复演练
- **THEN** 临时目标的迁移记录、关键表行数与积分对账不变式校验通过，生产主分支不受影响，结果记录 RTO / RPO

### Requirement: 迁移不长时间阻塞线上流量
生产与 staging 迁移 SHALL 设置锁等待超时与语句超时，拿不到锁时迁移失败而不是排队阻塞线上查询。CI SHALL 检查新增迁移，含有在已有表上非并发建索引、直接添加无默认值的非空列、会重写整表的类型变更等写法时 MUST 失败，除非该迁移带有说明原因的显式豁免标注。

#### Scenario: 迁移遇到长事务
- **WHEN** 生产迁移需要的表锁被一个长事务占用超过锁等待超时
- **THEN** 迁移失败，线上查询不被阻塞，后续部署步骤不执行

#### Scenario: 提交危险迁移
- **WHEN** PR 新增一条在已有表上 `CREATE INDEX`（非 `CONCURRENTLY`）的迁移且没有豁免标注
- **THEN** CI 失败并指出该语句

### Requirement: 回滚前检查 schema 兼容
对旧版本 tag 手动触发的生产回滚 SHALL 在部署前确认目标版本声明兼容当前生产数据库的 schema 版本；目标版本未声明兼容时 MUST 在部署前失败，并提示改用向前修复。

#### Scenario: 回滚到不兼容的版本
- **WHEN** 生产已应用新增非空列的迁移，维护者尝试回滚到不认识该列的旧 tag
- **THEN** 流水线在部署前失败，生产继续运行当前版本

### Requirement: 生产部署前另存构建文件
生产发布 SHALL 在构建与删除客户端 source map 之后、数据库迁移与部署任何 Worker 之前，把本版 `/assets/` 下带指纹的文件存入生产专用的私有桶，已存在且内容相同的 MUST NOT 重复上传，上次上传超过 30 天的除外。桶里有同名文件而内容不同时 MUST 停止并指明文件，MUST NOT 改动原文件，并发写入时同样如此。任一文件失败、桶不存在、桶名不是约定的专用名称或清理规则不符时 MUST 停止发布。生产流水线 MUST NOT 创建桶或修改清理规则。桶的清理规则 MUST 使每一版的文件从最近一次发布起至少保留 90 天；当前版本自带全部文件，MUST NOT 依赖桶提供服务。手动发布 SHALL 提供默认关闭的跳过选项，只跳过这一步，其他门禁与步骤 MUST 照常；tag 触发 MUST NOT 跳过。目标版本没有该绑定时 SHALL 跳过。

#### Scenario: 上传失败
- **WHEN** 生产发布中有文件重试后仍上传失败
- **THEN** 流水线失败，不执行迁移，各 Worker 继续运行上一版本

#### Scenario: 长期不变的字体
- **WHEN** 某个字体文件首次上传已超过 30 天，新版本仍在使用
- **THEN** 本次发布重新上传它，保留时间重新计算

#### Scenario: 生产桶还没有创建
- **WHEN** 发布时找不到生产的发版文件桶
- **THEN** 流水线在迁移前失败，并列出维护者要执行的命令

#### Scenario: 重发没有该绑定的旧 tag
- **WHEN** 目标 tag 的部署配置没有发版文件桶的绑定
- **THEN** 跳过上传，其余步骤照常

#### Scenario: 同名文件内容不同
- **WHEN** 本版有文件与桶里的同名文件内容不同
- **THEN** 流水线在迁移前失败并指明该文件，桶里原文件不变

#### Scenario: 存储故障时紧急发布
- **WHEN** 桶还在但写不进，维护者手动发布并选择跳过另存文件
- **THEN** 只跳过这一步，审批、预发已成功、迁移、部署与健康核对照常执行

#### Scenario: 长期没有新发布
- **WHEN** 连续 90 天以上没有发布，桶里当前版本的文件已到期删除
- **THEN** 当前版本照常提供全部文件，只有下一次发版的混用期内旧页面可能缺脚本

### Requirement: 登录 Worker 随 web 发布
预发与生产发布 SHALL 用 web 的同一份构建产物，在 web 之前部署登录 Worker，并核对它的当前部署只有本次版本且占 100%。它的配置 SHALL 由 web 的部署配置生成。web 的任何环境 MUST NOT 带有标记登录 Worker 身份的变量。目标版本没有登录 Worker 绑定时 SHALL 跳过它的部署与核对。常规回滚 SHALL 只回滚 web。

#### Scenario: 重发还没有登录 Worker 的旧 tag
- **WHEN** 发布目标的 web 配置没有登录 Worker 绑定
- **THEN** 流水线跳过登录 Worker，web 就地处理登录
