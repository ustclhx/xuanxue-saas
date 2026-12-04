import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hops } from './check-legacy-paths.mjs'

// 逐跳检查先核对每一跳的目标站点：路径与查询串都对、但跳到别的站，也要算错
let server: http.Server
let port = 0
beforeAll(async () => {
  server = http.createServer((request, response) => {
    const host = request.headers.host ?? ''
    if (request.url === '/wrong-site')
      response
        .writeHead(301, { location: `http://wrong-site.invalid/ko/${encodeURI('만세력')}` })
        .end()
    else if (request.url === '/blob')
      response.writeHead(301, { location: `blob:http://${host}/ko/${encodeURI('만세력')}` }).end()
    else if (request.url === '/same-site')
      response.writeHead(301, { location: `http://${host}/ko/${encodeURI('만세력')}` }).end()
    else response.writeHead(200).end()
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  port = (server.address() as AddressInfo).port
})
afterAll(() => server.close())

describe('check-legacy-paths 的逐跳检查', () => {
  it('跳到本站：记下路径并继续请求', async () => {
    expect(await hops(`http://127.0.0.1:${port}`, `east.localhost:${port}`, '/same-site')).toEqual([
      '301 /ko/만세력',
      '200',
    ])
  })
  it('路径正确但站点错误：记为外站，不再按本站继续请求', async () => {
    expect(await hops(`http://127.0.0.1:${port}`, `east.localhost:${port}`, '/wrong-site')).toEqual(
      ['301 外站 http://wrong-site.invalid/ko/%EB%A7%8C%EC%84%B8%EB%A0%A5'],
    )
  })
  it('协议不同、嵌入来源相同（blob:http://本站/…）：首跳即中止，记为外站', async () => {
    const result = await hops(`http://127.0.0.1:${port}`, `east.localhost:${port}`, '/blob')
    expect(result).toHaveLength(1)
    expect(result[0]).toMatch(/^301 外站 blob:http:\/\/east\.localhost:/)
  })
})
