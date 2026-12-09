import { defineSuite, z } from '@xuanxue/evals'
import { createPrepareOutput } from '../readings/prepare.ts'
import readings from '../readings/suite.ts'
import { annualChecks } from './checks.ts'
import { evaluateAnnual } from './gates.ts'
import {
  ANNUAL_COMBOS,
  CANDIDATE_VERSION,
  readingsAnnualV1,
  readingsAnnualV2,
  resolveReading,
} from './prompts.ts'
import { annualRubric } from './rubric.ts'

/**
 * 年度详批 `annual-east` 评测（annual-report-2027，`pnpm eval:prompts --suite readings-annual`）。
 * 6 个虚构样本：首页样例命盘（1990-05-15 10:30 台北 男）五种语言各一份（标签 `sample-report`，示例报告用），
 * 另一份同日不知道时辰（繁中，验证没有紫微块时的写法）。被评正文与线上相同（readings 的 `guard.v5` 转换，
 * 不改写月份）；逐月结构检查与线上验收共用 annual-months.ts；生成模型与单价同 `readings`。说明、命令与费用见 README.md。
 */
export default defineSuite({
  name: 'readings-annual',
  prompts: [readingsAnnualV1, readingsAnnualV2],
  defaultPrompt: CANDIDATE_VERSION,
  inputSchema: z
    .strictObject({
      kind: z.literal('annual-east'),
      locale: z.enum(['zh-Hant', 'zh-Hans', 'ko', 'ja', 'en']),
      requestDate: z.iso.datetime(),
      request: z.record(z.string(), z.unknown()),
      data: z.record(z.string(), z.unknown()),
    })
    .refine(
      (input) => (ANNUAL_COMBOS as readonly string[]).includes(`${input.kind}.${input.locale}`),
      { message: 'kind and locale must be one of the evaluated combos' },
    ),
  models: readings.models,
  generator: readings.generator,
  judge: {
    model: 'deepseek-v4-pro',
    rubric: annualRubric,
    maxOutputTokens: 16000,
    thinking: true,
  },
  checks: annualChecks,
  prepareOutput: createPrepareOutput(resolveReading),
  evaluateRun: evaluateAnnual,
})
