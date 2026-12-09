import { defineSuite, z } from '@xuanxue/evals'
import { createPrepareOutput } from '../readings/prepare.ts'
import readings from '../readings/suite.ts'
import { annualWestChecks } from './checks.ts'
import { evaluateAnnualWest } from './gates.ts'
import {
  ANNUAL_WEST_COMBOS,
  CANDIDATE_VERSION,
  readingsAnnualWestV1,
  readingsAnnualWestV2,
  resolveReading,
} from './prompts.ts'
import { annualWestRubric } from './rubric.ts'

/**
 * 西方站年度详批 `annual-west` 评测（annual-report-2027 决策 7，`pnpm eval:prompts --suite readings-annual-west`）。
 * 4 个虚构样本：西方站样例生日 1990-05-15 10:30 里斯本的 en、es 各一份（标签 `sample-report`，示例报告用），
 * 同一生日只给日期的 en、es 各一份（`birthday-only`，验证没有宫位时的写法）。被评正文与线上相同（readings 的
 * `guard.v5` 转换，个人年数按数据兜底）；逐月结构检查与线上验收共用 annual-months.ts；生成模型与单价同 `readings`。
 */
export default defineSuite({
  name: 'readings-annual-west',
  prompts: [readingsAnnualWestV1, readingsAnnualWestV2],
  defaultPrompt: CANDIDATE_VERSION,
  inputSchema: z
    .strictObject({
      kind: z.literal('annual-west'),
      locale: z.enum(['en', 'es']),
      requestDate: z.iso.datetime(),
      request: z.record(z.string(), z.unknown()),
      data: z.record(z.string(), z.unknown()),
    })
    .refine(
      (input) =>
        (ANNUAL_WEST_COMBOS as readonly string[]).includes(`${input.kind}.${input.locale}`),
      { message: 'kind and locale must be one of the evaluated combos' },
    ),
  models: readings.models,
  generator: readings.generator,
  judge: {
    model: 'deepseek-v4-pro',
    rubric: annualWestRubric,
    maxOutputTokens: 16000,
    thinking: true,
  },
  checks: annualWestChecks,
  prepareOutput: createPrepareOutput(resolveReading),
  evaluateRun: evaluateAnnualWest,
})
