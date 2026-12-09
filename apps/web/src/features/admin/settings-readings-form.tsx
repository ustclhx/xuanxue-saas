import {
  Button,
  Checkbox,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from '@xuanxue/ui'
import { type FormEvent, useEffect, useState } from 'react'
import { m } from '../../paraglide-admin/messages.js'
import { getReadingSettings, saveReadingSettings } from './settings-readings.functions.ts'
import { isStepUpCancelled } from './step-up/client.ts'
import { useStepUpCall } from './step-up/step-up-provider.tsx'
import { Field, panelClass } from './ui.tsx'

// Select 选项不能用空字符串表示「未选择」，界面内用哨兵值，保存时仍写空字符串
const UNSET = '__unset__'

type Saved = Awaited<ReturnType<typeof getReadingSettings>>
type Row = Saved['readings'][number]

const KIND_LABELS: Record<Row['kind'], () => string> = {
  'bazi-full': m.admin_reading_kind_bazi_full,
  'saju-full': m.admin_reading_kind_saju_full,
  'ziwei-full': m.admin_reading_kind_ziwei_full,
  'saju-compat': m.admin_reading_kind_saju_compat,
  'numerology-full': m.admin_reading_kind_numerology_full,
  'tarot-spread': m.admin_reading_kind_tarot_spread,
  'natal-full': m.admin_reading_kind_natal_full,
  'annual-east': m.annual_admin_reading_kind_east,
  'annual-west': m.annual_admin_reading_kind_west,
}

export function ReadingSettingsForm() {
  const [models, setModels] = useState<Saved['models']>()
  const [rows, setRows] = useState<Row[]>([])
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const apply = (value: Saved) => {
    setModels(value.models)
    setRows(value.readings)
  }
  useEffect(() => {
    void getReadingSettings()
      .then((value) => {
        setModels(value.models)
        setRows(value.readings)
      })
      .catch(() => setMessage(m.admin_paid_readings_unavailable()))
  }, [])
  // 改动详批单价为敏感操作（actions.registry.ts setting.readings.update）：未重新验证时当场弹窗，
  // 通过后用同一份表单数据自动提交
  const save = useStepUpCall(saveReadingSettings, { action: m.admin_paid_readings() })
  const update = (kind: Row['kind'], patch: Partial<Row>) =>
    setRows((current) => current.map((row) => (row.kind === kind ? { ...row, ...patch } : row)))

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    try {
      const result = await save({
        data: {
          readings: rows.map(({ kind, enabled, credits, modelKey, promptVersion }) => ({
            kind,
            enabled,
            credits,
            modelKey,
            promptVersion,
          })),
        },
      })
      // 取消验证：未保存，表单保持原样
      if (isStepUpCancelled(result)) return
      apply(await getReadingSettings())
      setMessage(result.ok ? m.admin_paid_readings_saved() : m.admin_save_failed())
    } catch {
      setMessage(m.admin_paid_readings_unavailable())
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} aria-label={m.admin_paid_readings()} className={panelClass()}>
      <h3 className="font-semibold text-title">{m.admin_paid_readings()}</h3>
      <p className="text-muted-foreground text-body">{m.admin_paid_readings_description()}</p>
      <fieldset disabled={!models || busy} className="grid min-w-0 gap-4">
        {rows.map((row) => {
          // 已保存的模型被停用后仍显示，避免保存时被悄悄清空
          const options =
            row.modelKey && !models?.some((model) => model.key === row.modelKey)
              ? [{ key: row.modelKey, provider: '' }, ...(models ?? [])]
              : (models ?? [])
          return (
            <div
              key={row.kind}
              className="grid min-w-0 gap-3 border-border border-b pb-4 last:border-b-0 sm:grid-cols-2 sm:items-end lg:grid-cols-5"
            >
              <p className="font-medium text-body">{KIND_LABELS[row.kind]()}</p>
              <Label
                htmlFor={`reading-enabled-${row.kind}`}
                className="font-normal text-body leading-normal"
              >
                <Checkbox
                  id={`reading-enabled-${row.kind}`}
                  checked={row.enabled}
                  onCheckedChange={(enabled) => update(row.kind, { enabled })}
                />
                {m.admin_reading_enabled()}
              </Label>
              <Field label={m.admin_reading_credits()} htmlFor={`reading-credits-${row.kind}`}>
                <Input
                  id={`reading-credits-${row.kind}`}
                  type="number"
                  min={1}
                  max={100000}
                  step={1}
                  required
                  value={row.credits}
                  onChange={(event) => update(row.kind, { credits: Number(event.target.value) })}
                />
              </Field>
              {/* 模板推荐写法（0.5.9 docs/design-system.md）：触发器默认最小宽度 160px，宽屏下本列约 130px，
                  比最小宽度更窄的列在 SelectTrigger 上传 min-w-0，让触发器收进列宽、长模型 key 截断而不盖住相邻下拉 */}
              <Field label={m.admin_reading_model()} htmlFor={`reading-model-${row.kind}`}>
                <Select
                  value={row.modelKey || UNSET}
                  onValueChange={(value) =>
                    update(row.kind, { modelKey: value === UNSET ? '' : String(value) })
                  }
                >
                  <SelectTrigger
                    id={`reading-model-${row.kind}`}
                    className="w-full min-w-0"
                    placeholder={m.admin_reading_model_unset()}
                    valueLabel={row.modelKey || m.admin_reading_model_unset()}
                  />
                  <SelectContent>
                    <SelectItem index={0} value={UNSET}>
                      {m.admin_reading_model_unset()}
                    </SelectItem>
                    {options.map((model, index) => (
                      <SelectItem key={model.key} index={index + 1} value={model.key}>
                        {model.key}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field
                label={m.admin_reading_prompt_version()}
                htmlFor={`reading-prompt-${row.kind}`}
              >
                <Select
                  value={row.promptVersion || UNSET}
                  onValueChange={(value) =>
                    update(row.kind, { promptVersion: value === UNSET ? '' : String(value) })
                  }
                >
                  <SelectTrigger
                    id={`reading-prompt-${row.kind}`}
                    className="w-full min-w-0"
                    placeholder={m.admin_reading_prompt_version_default()}
                    valueLabel={row.promptVersion || m.admin_reading_prompt_version_default()}
                  />
                  <SelectContent>
                    <SelectItem index={0} value={UNSET}>
                      {m.admin_reading_prompt_version_default()}
                    </SelectItem>
                    {row.promptVersions.map((item, index) => (
                      <SelectItem key={item.version} index={index + 1} value={item.version}>
                        {`${item.version} · ${item.locales.join(', ')}`}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            </div>
          )
        })}
        <Button type="submit" className="w-fit">
          {m.admin_save_paid_readings()}
        </Button>
      </fieldset>
      {message && (
        <p role="status" className="text-body">
          {message}
        </p>
      )}
    </form>
  )
}
