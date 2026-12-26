const $ = s => document.querySelector(s)
const es = document.documentElement.lang === 'es'
const result = $('.result')
const options = key => $('#'+key)
const value = key => Number(options(key).dataset.value)
const option = (key,n) => $('#'+key+' button[data-n="'+n+'"]')
function choose(key,n) {
  const picker = options(key)
  picker.querySelector('[aria-pressed=true]')?.setAttribute('aria-pressed','false')
  option(key,n).setAttribute('aria-pressed','true')
  picker.dataset.value=n
  picker.querySelector('summary span').textContent=option(key,n).textContent
  picker.querySelector('summary').ariaLabel=picker.querySelector('summary').ariaLabel.split(' · ')[0]+' · '+option(key,n).textContent
  picker.open=false
  if(key==='year') $('#quick').textContent=n===2026?2027:2026
  if(key==='cards'){
    for(const entry of document.querySelectorAll('.entry')) entry.hidden=Number(entry.dataset.card)!==n
    $('#back').hidden=!Number(result.dataset.main)||Number(result.dataset.main)===n
  }
}
for(const picker of document.querySelectorAll('.pick')){
  picker.addEventListener('click',event=>{
    if(event.target.dataset.n){
      choose(picker.id,Number(event.target.dataset.n))
      picker.querySelector('summary').focus()
    }
  })
  picker.addEventListener('toggle',()=>{
    if(picker.open) {
      const current=picker.querySelector('[aria-pressed=true]')
      if(current) picker.querySelector('.menu').scrollTop=current.offsetTop-88
    }
  })
  picker.addEventListener('keydown',event=>{
    if(event.key==='Escape'){picker.open=false;picker.querySelector('summary').focus()}
  })
  document.addEventListener('click',e=>{if(!picker.contains(e.target)) picker.open=false})
}
$('#quick').onclick=()=>choose('year',Number($('#quick').textContent))
$('#prev').onclick=()=>choose('cards',value('cards')===1?22:value('cards')-1)
$('#next').onclick=()=>choose('cards',value('cards')%22+1)
$('#back').onclick=()=>{choose('cards',Number(result.dataset.main));$('#cards summary').focus()}
result.onclick=e=>{
  if(e.target.id==='other'){
    choose('cards',Number(e.target.dataset.n))
    $('.lookup h2').focus()
    $('.lookup').scrollIntoView()
  }
}
function digits(n){return [...String(n)].map(Number)}
function sum(n){return digits(n).reduce((a,b)=>a+b,0)}
function reduce(n){while(n>22)n=sum(n);return n}
function calculate(m,d,y){
  let n=m+d+y
  const steps=[m+' + '+d+' + '+y+' = '+n]
  while(n>22){steps.push(digits(n).join(' + ')+' = '+sum(n));n=sum(n)}
  return {n,steps,other:reduce(reduce(d)+m+reduce(sum(y)))}
}
$('form').onsubmit=event=>{
  event.preventDefault()
  const m=value('month'), d=Number($('#day').value), y=value('year')
  const lastDay=m?new Date(2000,m,0).getDate():31
  const badDay=!/^\d{1,2}$/.test($('#day').value)||d<1||d>lastDay
  const bad=!m||badDay
  const month=$('#month summary')
  month.setAttribute('aria-describedby','datehelp')
  for(const [field,invalid] of [[month,!m],[$('#day'),badDay]]){
    field.classList.toggle('invalid',invalid)
    field.setAttribute('aria-invalid',String(invalid))
  }
  $('#datehelp .hint').hidden=bad
  $('.err').hidden=!bad
  if(bad){
    result.hidden=true
    result.dataset.main=0
    $('#back').hidden=true
    $(m?'#day':'#month summary').focus()
    return
  }
  const {n,steps,other}=calculate(m,d,y)
  result.dataset.main=n
  choose('cards',n)
  const name=i=>option('cards',i).textContent.split(' · ')[1]
  const alt=other===n?'':'<button class="link" id="other" data-n="'+other+'">Destiny Matrix · '+other+' '+name(other)+' →</button>'
  const report=es?'Consulta el informe de 2027 mes a mes en <a href="/es/pronostico-anual"':'For a month-by-month view of 2027, see <a href="/yearly-forecast"'
  result.innerHTML='<div class="obj reading"><img src="assets/major-'+String(n%22).padStart(2,'0')+'-240.webp" alt="'+name(n)+'"><div class="intro"><p class="muted">'+y+(es?' · Arcano ':' · Card ')+n+'</p><h2 class="t-title">'+name(n)+'</h2></div><div class="blk"><ol class="steps-calc">'+steps.map(line=>'<li>'+line+'</li>').join('')+'</ol><p>'+$('.entry:not([hidden]) p').dataset.short+'</p>'+alt+'</div></div><p class="muted prose">'+report+' data-tool="yearly-forecast" data-annual-entry="inline_cta">'+(es?'Horóscopo 2027':'2027 Astrology Predictions')+'&nbsp;→</a></p>'
  result.hidden=false
  result.scrollIntoView({block:'nearest'})
}
document.querySelectorAll('.seg button').forEach((button,i)=>button.onclick=()=>{
  document.body.dataset.theme='west-'+(['light','dark'][i]||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'))
})
