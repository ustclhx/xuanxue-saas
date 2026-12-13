// 模拟「数据库挂起」：接受 TCP 连接但从不回应 Postgres 握手，连上的查询会一直等下去。
// 由 playwright.db-hang.config.ts 作为第一个 webServer 启动，开发服务器的两个 Hyperdrive 本地连接都指向这里。
import { createServer } from 'node:net'

const port = Number(process.env.DB_HANG_PORT)
if (!port) throw new Error('DB_HANG_PORT is required')
const sockets = new Set()
createServer((socket) => {
  sockets.add(socket)
  socket.on('error', () => {})
  socket.on('close', () => sockets.delete(socket))
}).listen(port, '127.0.0.1', () => console.log(`db-hang listening on ${port}`))
