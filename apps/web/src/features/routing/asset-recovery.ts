/** 会话存储里上次自动刷新的时间；全站（入口、样式表、路由分块）共用一份额度 */
export const RELOAD_KEY = 'chunk-reload:at'
export const RELOAD_WINDOW_MS = 5 * 60_000
/** 页面还没水合时，第几次重取之前等几秒：发版后新旧版本混用约 1 分钟（2026-12-24 v0.1.109 实测 40–70 秒） */
export const RETRY_DELAYS_S = [0, 2, 4, 8, 15, 20, 20]

export interface AssetRecovery {
  /** 缺分块时调用：绕过缓存重取 urls 与本页用到的 /assets/ 文件，之后按额度刷新一次；返回是否准备刷新 */
  (urls: string[]): boolean
  /** 页面脚本登记：此刻有写请求时返回 true（chunk-reload.ts） */
  held?: () => boolean
}

declare global {
  interface Window {
    __assetRecovery?: AssetRecovery
  }
}

/**
 * `/assets/` 的脚本或样式表取不到时的恢复，<head> 内联：入口脚本及其静态依赖失败时页面自己的代码一行都没运行，只能放在这里（由 server-head-script.ts 输出）。
 *
 * 2026-12-24 之前线上的 404 也带一年 immutable，浏览器记住后刷新也不再请求，所以刷新前先用 `cache: 'reload'` 换掉坏结果：
 * 从失败的地址、本页已请求过的和 HTML 里写着的文件出发，沿静态 import 逐个查，取到的读缓存、取不到的绕过缓存重取；
 * 入口脚本另查它动态加载的启动分块：刷新只有一次，刷新后才发现启动分块也是坏的就救不回来了。
 * - 没水合的页面（不能点）：按 RETRY_DELAYS_S 重取，取齐就刷新，等满仍取不齐也刷新一次（可能是旧页面）；等待期间水合好了就不刷新；
 * - 已水合的页面（点链接时缺分块）：重取一次就刷新，旧标签页要靠刷新换到新版；
 * - 样式表取不到：同样按 RETRY_DELAYS_S 绕过缓存重取，取到后在原处再插一条同样的 <link>，不刷新；取不到就保持现状。
 *   React 可能还拿着原来那条，所以不移除它。
 * 不刷新的情形：离线、本页表单填过、有写请求（held）、五分钟内刷过、会话存储不可用；这时仍重取，之后手动打开就好。
 * 样式表排在本脚本之前，它的 error 事件可能早于监听，load 时再按 `sheet` 补查。按字节手写压缩。
 */
export function assetRecoveryScript(): string {
  return `(function(w,d,K){if(w.__assetRecovery)return;var L=location,E,P,G,N,X,Y={},D=${JSON.stringify(RETRY_DELAYS_S)};function m(e){var t=e.target;if(t&&t.closest&&t.closest('form'))E=L.pathname}function q(){if(navigator.onLine===false||E===L.pathname||R.held&&R.held())return false;try{var s=sessionStorage,t=+s.getItem(K);if(t&&Date.now()-t<${RELOAD_WINDOW_MS})return false;s.setItem(K,''+t);return true}catch(x){return false}}function heal(u){var S={},ok=true;function all(l,b){return Promise.all(l.map(function(h){return get(h,b)}))}function get(h,b,c){var x=new URL(h,b);h=x.href;if(x.origin!==L.origin||x.pathname.indexOf('/assets/')||S[h]&&!c)return;S[h]=1;return fetch(h,{cache:c||'default'}).then(function(r){if(!r.ok){if(!c)return get(h,b,'reload');ok=false}else if(/\\.js$/.test(x.pathname))return r.text().then(function(t){var l=[];t.replace(h===X?/(?:from|import)\\s*\\(?\\s*["'\`](\\.\\/[^"'\`]+)/g:/(?:from|import)\\s*["'\`](\\.\\/[^"'\`]+)/g,function(_,i){l.push(i)});return all(l,h)})}).catch(function(){ok=false})}return all(u.concat(performance.getEntriesByType('resource').map(function(e){return e.name}),d.documentElement.innerHTML.match(/\\/assets\\/[\\w.-]+/g)||[]),L.href).then(function(){return ok})}function H(){return 'hydrated' in d.documentElement.dataset}function R(u,s){if(!P)N=false;N=N||!s&&H();if(P)return G=G||q();var n=0;P=true;G=q();(function next(){setTimeout(function(){Promise.race([heal(u),new Promise(function(r){setTimeout(r,8000)})]).then(function(ok){if(!ok&&++n<D.length&&!H())return next();P=false;if(G&&(N||!H())&&q()){sessionStorage.setItem(K,''+Date.now());L.reload()}})},D[n]*1000)})();return G}function C(l){var h=l.href,n=0;if(Y[h])return;Y[h]=1;(function next(){setTimeout(function(){fetch(h,{cache:'reload'}).then(function(r){if(!r.ok)throw 0;l.after(l.cloneNode())}).catch(function(){++n<D.length&&next()})},D[n]*1000)})()}function f(t){if(!t||(t.href||t.src||'').indexOf(L.origin+'/assets/'))return;if(t.tagName==='LINK'&&t.rel==='stylesheet')C(t);else if(t.tagName==='SCRIPT'&&t.type==='module')R([X=t.src],1)}w.__assetRecovery=R;w.addEventListener('input',m,true);w.addEventListener('change',m,true);w.addEventListener('error',function(e){f(e.target)},true);w.addEventListener('load',function(){d.querySelectorAll('link[rel=stylesheet]').forEach(function(l){l.sheet||f(l)})})})(window,document,'${RELOAD_KEY}')`
}
