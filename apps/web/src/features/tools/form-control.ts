/**
 * 给非受控控件写值（数字命理等表单）。派发 change：日期字段经隐藏字段提交，
 * 由该事件把新值同步到年 / 月 / 日分段（date-field.tsx）。
 */
export function setControl(form: HTMLFormElement | null | undefined, name: string, value: string) {
  const control = form?.elements.namedItem(name)
  if (!(control instanceof HTMLInputElement)) return
  control.value = value
  control.dispatchEvent(new Event('change'))
}
