# 任务清单：ganjiday 的 AI 引荐问询

## 1. 数据与接口

- [x] 1.1 `packages/shared/src/ai-referrer.ts` 新增 `aiReferrer(touch)` 与单元测试
- [x] 1.2 `packages/db` 新增表 `ai_prompt_answer`、迁移 0040 与 12 个月清理函数
- [x] 1.3 `POST /api/ai-prompt`：状态码、清洗、每日上限与集成测试
- [x] 1.4 每日 03:00 组登记清理任务，更新 `docs/bulk-jobs.md`
- [x] 1.5 管理员 MCP `ai_prompts.list` 与 `docs/admin-mcp.md`

## 2. 界面与文案

- [x] 2.1 加载器与卡片，接入 `ToolPage` 与토정비결页；浏览器存储登记
- [x] 2.2 五种语言文案，Gemini 4 Neon 复审
- [x] 2.3 东方站五种语言隐私政策
- [x] 2.4 数据模型、统计等文档同步

## 3. 验收

- [x] 3.1 端到端：出卡、关闭、提交、直接来访、登录往返、西方站
- [x] 3.2 构建产物前后比对：两站页面、网站地图、首页脚本预算、Worker 体积
- [x] 3.3 截图：五种语言、280／390／1440、深浅色、四种状态
- [ ] 3.4 预发实测（部署后）
- [ ] 3.5 生产核对：迁移、两站接口、测试数据处理（发布后）
