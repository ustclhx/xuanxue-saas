# Proposal

## Why

发版后约一分钟内新旧两版同时在线，每版只带自己的脚本。新页面的脚本请求落到旧版本（或旧页面的请求落到新版本）时得到 404，页面按钮点了没反应，要刷新才好。#477 已保证这个 404 不会被浏览器记住，但这一分钟内仍会缺脚本。主人 2026-12-24 批准新建一个私有 R2 桶，把发版脚本另存一份。

## What Changes

- 发布流程在构建之后、部署任何 Worker 之前，把 `/assets/` 下带指纹的文件（不含 source map）存进本环境的私有桶；已有的不重复传，同名但内容不同时停止、不覆盖，上传失败就停止发布。存储故障时可在手动发布里选择跳过这一步。
- web Worker 在本版没有某个带指纹的 `/assets/` 文件时去桶里取；取不到、桶报错或超时仍是不缓存的 404。
- 桶用自带的生命周期规则清理：每版文件从最近一次发布起至少保留 90 天。
- 预发的桶由发布流程创建，生产的桶由维护者创建、发布流程只核对。

浏览器端代码不变，首页不变重。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `public-site-availability`：新增「发版期间本版缺少的构建文件从私有桶取」。
- `production-deployment`、`staging-deployment`：新增「部署前另存构建文件」。

## Impact

- 代码：`scripts/deploy/release-assets.mjs`（新）、`scripts/deploy/cloudflare-api.mjs`、两个部署工作流、`apps/web/src/server/cloudflare/release-assets.ts`（新）、`assets.ts`、`server.ts`、`apps/web/wrangler.jsonc`、`check-wrangler-envs.mjs`、`check-headers-output.mjs`。
- 新资源：私有桶 `xuanxue-release-assets-staging`、`xuanxue-release-assets-production`。无迁移、无新密钥。
- 令牌：预发、生产的部署令牌都要有 Workers R2 Storage Write；生产已有，预发 2026-12-24 已补上写权限。
- 费用：见 design「费用」。
