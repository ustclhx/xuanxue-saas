# 任务清单

## 1. 上传
- [x] 1.1 `scripts/deploy/release-assets.mjs`：读构建产物的绑定、核对桶与清理规则、上传缺失与该续期的文件，失败非零退出；没有绑定时跳过
- [x] 1.2 两个部署工作流在部署前运行，顺序与命令由 `scripts/ci/workflows.test.mjs` 守住
- [x] 1.3 构建检查报出类型未登记的文件，不等到发版才停

## 2. 取文件
- [x] 2.1 `releaseAsset` 接入 `staticDirectoryResponse`，桶没有、报错、超时都回 `no-store` 的 404
- [x] 2.2 本机 workerd 用例：旧版本缺文件、桶里没有、桶报错、路径穿越与非指纹文件名

## 3. 配置与文档
- [x] 3.1 绑定、环境类型、预检、第三方登记表、基础设施文档、发布手册、部署技能

## 4. 上线（合并后）
- [ ] 4.1 确认预发部署令牌有 Workers R2 Storage Write
- [ ] 4.2 预发部署自动建桶并上传，再发一次确认没有重复上传
- [ ] 4.3 创建生产桶与清理规则（命令见 `docs/runbooks/production-xuanxue.md`）
- [ ] 4.4 生产发布后，第二次发版期间抽查旧、新两版的脚本都能取到
