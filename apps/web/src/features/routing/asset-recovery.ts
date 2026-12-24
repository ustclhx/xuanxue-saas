/** 会话存储里上次自动刷新的时间；全站（入口、路由分块）共用一份额度 */
export const RELOAD_KEY = 'chunk-reload:at'
/** 会话存储里刷新前没取到的分块地址：刷新后的页面绕过缓存重取 */
export const MISSING_KEY = 'chunk-reload:missing'
export const RELOAD_WINDOW_MS = 5 * 60_000
/** 页面还没水合时，第几次重取之前等几秒：发版后新旧版本混用约 1 分钟（2026-12-24 v0.1.109 实测 40–70 秒） */
export const RETRY_DELAYS_S = [0, 2, 4, 8, 15, 20, 20]

export interface AssetRecovery {
  /**
   * 分块取不到时调用；返回 true 表示已经在刷新，返回 false 时调用方照常处理原错误。
   * wait：启动分块，页面不能点，按 RETRY_DELAYS_S 重取、取齐再刷新；不传则能刷新就当场刷新
   */
  (urls: string[], wait?: boolean): boolean
  /** 刚因缺分块刷新过的页面才有：坏缓存换好（最多 2 秒）后完成，client.tsx 等它再加载分块 */
  ready?: Promise<unknown>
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
 * 2026-12-24 之前线上的 404 也带一年 immutable，浏览器记住后刷新也不再请求，所以要用 `cache: 'reload'` 换掉坏结果：
 * 从失败的地址、本页已请求过的和 HTML 里写着的文件出发，沿静态 import 逐个查，取到的读缓存、取不到的绕过缓存重取；
 * 入口脚本另查它动态加载的启动分块：刷新只有一次，刷新后才发现启动分块也是坏的就救不回来了。
 * - 入口、启动分块失败，页面没开始水合（不能点）：按 RETRY_DELAYS_S 重取，取齐就刷新，等满仍取不齐也刷新一次（可能是旧页面）；等待期间水合好了就不刷新；
 * - 语言字典，以及开始水合之后的分块（页面分块、点链接时缺分块）：当场刷新，不先等重取——等待期间访客可能点了按钮、发出写请求，之后再刷新就会打断它。
 *   缺的地址记进会话存储，由刷新后的页面先重取（最多等 2 秒）再启动；
 * - 样式表取不到：同样按 RETRY_DELAYS_S 绕过缓存重取，取到后在原处再插一条同样的 <link>，不刷新；取不到就保持现状。
 *   React 可能还拿着原来那条，所以不移除它。
 * 不刷新的情形：离线、本页表单填过、有写请求（held）、五分钟内刷过、会话存储不可用；这时仍重取，之后手动打开就好。
 * 样式表排在本脚本之前，它的 error 事件可能早于监听，load 时再按 `sheet` 补查。按字节手写压缩。
 */
export function assetRecoveryScript(): string {
  return `(function(w,d,K,M){if(w.__assetRecovery)return;var L=location,E,P,X,U=[],Y={},D=${JSON.stringify(RETRY_DELAYS_S)};function m(e){var t=e.target;if(t&&t.closest&&t.closest('form'))E=L.pathname}function go(u){if(navigator.onLine===false||E===L.pathname||R.held&&R.held())return false;try{var t=+sessionStorage.getItem(K),n=Date.now();if(t&&n-t<${RELOAD_WINDOW_MS})return false;sessionStorage.setItem(K,''+n);u&&sessionStorage.setItem(M,JSON.stringify(u))}catch(x){return false}L.reload();return true}function heal(u,o){var S={},ok=true;function all(l,b){return Promise.all(l.map(function(h){return get(h,b)}))}function get(h,b,c){var x=new URL(h,b);h=x.href;if(x.origin!==L.origin||x.pathname.indexOf('/assets/')||S[h]&&!c)return;S[h]=1;return fetch(h,{cache:c||'default'}).then(function(r){if(!r.ok){if(!c)return get(h,b,'reload');ok=false}else if(/\\.js$/.test(x.pathname))return r.text().then(function(t){var l=[];t.replace(h===X?/(?:from|import)\\s*\\(?\\s*["'\`](\\.\\/[^"'\`]+)/g:/(?:from|import)\\s*["'\`](\\.\\/[^"'\`]+)/g,function(_,i){l.push(i)});return all(l,h)})}).catch(function(){ok=false})}return all(o?u:u.concat(names(),d.documentElement.innerHTML.match(/\\/assets\\/[\\w.-]+/g)||[]),L.href).then(function(){return ok})}function names(){return performance.getEntriesByType('resource').map(function(e){return e.name})}function H(){return 'hydrated' in d.documentElement.dataset}function W(u){U=U.concat(u);if(P)return;var n=0;P=true;(function next(){setTimeout(function(){Promise.race([heal(U),new Promise(function(r){setTimeout(r,8000)})]).then(function(ok){if(H())return P=false;if(!ok&&++n<D.length)return next();P=false;go()})},D[n]*1000)})()}function R(u,a){if(a)return W(u),false;if(go(H()&&u.length?u:u.concat(names())))return true;heal(u);return false}function C(l){var h=l.href,n=0;if(Y[h])return;Y[h]=1;(function next(){setTimeout(function(){fetch(h,{cache:'reload'}).then(function(r){if(!r.ok)throw 0;l.after(l.cloneNode())}).catch(function(){++n<D.length&&next()})},D[n]*1000)})()}function f(t){if(!t||(t.href||t.src||'').indexOf(L.origin+'/assets/'))return;if(t.tagName==='LINK'&&t.rel==='stylesheet')C(t);else if(t.tagName==='SCRIPT'&&t.type==='module')W([X=t.src])}w.__assetRecovery=R;try{var v=sessionStorage.getItem(M);if(v){sessionStorage.removeItem(M);R.ready=Promise.race([heal(JSON.parse(v),1),new Promise(function(r){setTimeout(r,2000)})])}}catch(x){}w.addEventListener('input',m,true);w.addEventListener('change',m,true);w.addEventListener('error',function(e){f(e.target)},true);w.addEventListener('load',function(){d.querySelectorAll('link[rel=stylesheet]').forEach(function(l){l.sheet||f(l)})})})(window,document,'${RELOAD_KEY}','${MISSING_KEY}')`
}
