// 分享卡字体只有一份来源：apps/web/public/fonts/share-card/（web 的构建期默认分享图也读它）。
// 构建渲染 Worker 前复制到它自己的静态资源目录 dist/assets/fonts/share-card/。
import { cpSync, mkdirSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const source = fileURLToPath(new URL('../../web/public/fonts/share-card/', import.meta.url))
const target = fileURLToPath(new URL('../dist/assets/fonts/share-card/', import.meta.url))

rmSync(target, { recursive: true, force: true })
mkdirSync(target, { recursive: true })
cpSync(source, target, { recursive: true })
console.log('已复制分享卡字体到 dist/assets/fonts/share-card/')
