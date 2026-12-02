import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkPvuvScript } from './check-pvuv-fjs.mjs'

// 与线上 f.js 相同的传输写法（压缩代码的片段），填充到足够长度
const padding = `/*${'x'.repeat(1200)}*/`
const current = `${padding}function P(e){let t=JSON.stringify(S);if(e&&d.sendBeacon){d.sendBeacon(ge+"/in",t);return}fetch(ge+"/in",{method:"POST",body:t});}function V(){fetch(ge+"/v",{})}`

test('当前写法：只用 fetch / sendBeacon 发往 /in', () => {
  assert.deepEqual(checkPvuvScript(current), [])
})

test('改用 XHR、图片信标或新路径时报告', () => {
  assert.match(
    checkPvuvScript(`${current};var x=new XMLHttpRequest();x.open("POST",ge+"/in")`).join(),
    /XMLHttpRequest/,
  )
  assert.match(checkPvuvScript(`${current};new Image().src=ge+"/p"`).join(), /图片信标/)
  assert.match(checkPvuvScript(`${current};fetch(ge+"/collect")`).join(), /\/collect/)
  assert.match(
    checkPvuvScript(current.replaceAll('sendBeacon', 'beacon')).join(),
    /不再使用 sendBeacon/,
  )
  assert.deepEqual(checkPvuvScript(''), ['f.js 内容为空或过短'])
})
