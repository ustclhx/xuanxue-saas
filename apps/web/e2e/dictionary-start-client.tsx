import { useEffect, useState } from 'react'
import { tarotIndexSeo } from '../src/features/tools/tarot/meaning-routes.ts'

/**
 * dictionary-recovery.spec.ts 用它代替 @tanstack/react-start/client：真实入口 client.tsx 水合的是这一页，
 * 标题取自被拆进西语字典的真实文案表，点按钮后才由客户端写出：放在服务端 HTML 里的话，字典缺失时页面仍显示服务端那份，看不出问题。
 */
export function StartClient() {
  const [clicks, setClicks] = useState(0)
  useEffect(() => {
    document.documentElement.dataset.hydrated = ''
  }, [])
  return (
    <html lang="es" suppressHydrationWarning>
      <body suppressHydrationWarning>
        <button type="button" onClick={() => setClicks(clicks + 1)}>
          {clicks}
        </button>
        {clicks > 0 && <h1>{tarotIndexSeo('es').title ?? 'missing'}</h1>}
      </body>
    </html>
  )
}
