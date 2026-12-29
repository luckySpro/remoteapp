// 可点击样稿的控制部分，全部是演示数据。
const root=document.documentElement,$=(i)=>document.getElementById(i);
const VIEWS=[['host','电脑端'],['web','网页端'],['phone','手机']];
let view=['web','phone'].includes(location.hash.slice(1))?location.hash.slice(1):'host';const store=(k,v)=>{try{if(v===undefined)return localStorage.getItem(k);localStorage.setItem(k,v)}catch{}};
const saved=store('ra-skin');if(SKINS.some(s=>s[0]===saved))root.dataset.skin=saved;
const webState=()=>V.act?'win':V.dlg==='set'?'wset':!V.dev.on?'offline':!V.dev.trust?'pair':'list';
let toastT;function toast(s){document.querySelector('.toast')?.remove();const t=document.createElement('div');t.className='toast';t.setAttribute('role','status');t.textContent=s;$('stage').append(t);clearTimeout(toastT);toastT=setTimeout(()=>t.remove(),2200)}
function bar(){
 const mk=(o,now,k)=>o.map(([v,n])=>`<button data-${k}="${v}" aria-pressed="${v===now}">${n}</button>`).join('');
 $('views').innerHTML=mk(VIEWS,view,'view');
 $('skins').innerHTML=SKINS.map(([k,n])=>`<button data-act="skin" data-v="${k}" aria-pressed="${k===root.dataset.skin}"><span class="mini" data-skin="${k}"><i></i><b></b><em></em></span>${n}</button>`).join('');
 $('states').innerHTML=view==='host'?mk(HOST_STATES,H.st,'st')+`<span class="gap"></span>`+mk([['mac','macOS'],['win','Windows / Linux']],H.os,'os'):mk(WEB_STATES,webState(),'ws');
}
function render(){
 const sc=document.querySelector('.wbody,.main')?.scrollTop||0;bar();
 $('stage').className='v-'+view;$('stage').innerHTML=view==='host'?hostHTML():webHTML(view==='phone');
 const n=document.querySelector('.wbody,.main');if(n&&render.keep)n.scrollTop=sc;render.keep=false;
 const cur=document.querySelector('.devs [aria-current=true]'),ds=document.querySelector('.devs');if(cur&&ds.scrollWidth>ds.clientWidth)ds.scrollLeft=cur.offsetLeft-ds.offsetLeft-12;
}
const again=()=>{render.keep=true;render()};
function open(id){
 const {a,w}=findWin(id);let t=V.tabs.find(x=>x.d===V.dev&&x.w.id===id);if(!t){t={d:V.dev,a,w,fresh:true};V.tabs.push(t);setTimeout(()=>{t.fresh=false;if(V.act===t){const i=document.querySelector('.screen img');if(i){i.className='';document.querySelector('.load')?.remove();$('stat').textContent=t.d.rtt+' 毫秒，0 KB/s'}}},900)}V.act=t;V.menu=null;render();
}
function savePw(){const v=$('pw1').value;if(v.length<8){$('pwMsg').textContent='密码至少要 8 个字符。';$('pwMsg').className='err';$('pw1').focus();return false}H.pw=true;return true}
let updT;
const ACT={
 skin:(v)=>{root.dataset.skin=v;store('ra-skin',v);again()},night:(v)=>{H.night=v;again()},lang:(v)=>{H.lang=v;again()},save:(v)=>{V.save=v;again()},
 net:(v)=>{H.net=v;again()},pick:(v)=>{H.pick=v;again();$('pw1')?.focus()},
 start:()=>{if(H.pick==='pw'){if(!savePw())return;H.free=false}else H.free=true;H.st='main';render();toast(H.free?'你的 Tailscale 设备可以直接连接了':'密码已保存')},
 settings:()=>{H.prev=H.st;H.st='settings';H.edit=false;render()},back:()=>{H.st=H.prev&&H.prev!=='settings'?H.prev:'main';render()},
 topw:()=>{if(H.st!=='settings'){H.prev=H.st;H.st='settings'}H.edit=true;again();$('pw1').focus()},cancelpw:()=>{H.edit=false;again()},savepw:()=>{if(savePw()){H.edit=false;again();toast('密码已保存')}},
 free:()=>{H.free=!H.free;again()},login:()=>{H.login=!H.login;again()},unlock:()=>{H.unlock=!H.unlock;again()},auto:()=>{H.auto=!H.auto;again()},
 eye:(v,b)=>{const i=b.previousElementSibling;i.type=i.type==='password'?'text':'password'},
 copy:()=>{H.copied=true;again();setTimeout(()=>{H.copied=false;if(view==='host')again()},1600)},
 grant:(v)=>{H[v]=true;again()},check:()=>toast('已是最新版本'),
 update:()=>{H.upd=5;again();clearInterval(updT);updT=setInterval(()=>{H.upd=Math.min(100,H.upd+13);if(H.upd===100)clearInterval(updT);if(view==='host'&&H.st==='update')again()},260)},
 goweb:()=>{view='web';V.dev=devices[0];V.act=null;render()},wake:()=>toast('已发送唤醒信号'),
 dev:(v)=>{V.dev=devices.find(d=>d.id===v);V.q='';V.sel=null;render()},add:()=>{V.dlg='add';render();$('addr').focus()},wset:()=>{V.dlg='set';render()},closedlg:()=>{V.dlg=null;render()},
 addok:()=>{if(!$('addr').value.trim())return $('addr').focus();V.dlg=null;render();toast('样稿不会真的连接')},scrim:(v,b,e)=>{if(e.target===b){V.dlg=null;render()}},
 home:()=>{V.act=null;render()},kb:()=>{V.menu=V.menu==='kb'?null:'kb';render()},tools:()=>{V.menu=V.menu==='tools'?null:'tools';render()},soon:()=>toast('正式版里可用'),key:()=>{},
 full:()=>{(document.fullscreenElement?document.exitFullscreen():document.querySelector('.win').requestFullscreen?.())?.catch?.(()=>toast('这里不能全屏'))},
};
document.addEventListener('click',(e)=>{
 const b=e.target.closest('[data-close],[data-tab],[data-open],[data-launch],[data-view],[data-st],[data-os],[data-ws],[data-act]');if(!b)return;const s=b.dataset;
 if(s.close!=null){const t=V.tabs.splice(+s.close,1)[0];if(V.act===t)V.act=V.tabs.at(-1)||null;return render()}
 if(s.tab!=null){V.act=V.tabs[+s.tab];return render()}
 if(s.open){if(e.detail===0||view==='phone'||matchMedia('(pointer:coarse)').matches)return open(s.open);V.sel=s.open;document.querySelectorAll('.rw').forEach(x=>x.setAttribute('aria-selected',x===b));return}
 if(s.launch){const a=V.dev.apps.find(x=>x.id===s.launch);toast('正在打开'+a.name);const d=V.dev;return void setTimeout(()=>{const w=W(a.id,a.name,'db');a.wins.push(w);if(V.dev===d&&view!=='host')open(w.id)},700)}
 if(s.view){view=s.view;try{history.replaceState(null,'','#'+view)}catch{}return render()}
 if(s.os){H.os=s.os;return again()}
 if(s.st){if(s.st==='first'){H.pick=null;H.pw=H.free=false}else if(!H.pw&&!H.free)H.free=true;if(s.st==='perm')H.screen=H.ctrl=false;if(s.st==='update'){clearInterval(updT);H.upd=0}H.prev='main';H.edit=false;H.st=s.st;return render()}
 if(s.ws){V.q='';V.dlg=null;V.act=null;V.menu=null;const m={list:'mbp',pair:'win',offline:'old',win:'mbp',wset:'mbp'};V.dev=devices.find(d=>d.id===m[s.ws]);if(s.ws==='pair')V.dev.trust=0;if(s.ws==='win'){V.tabs=[];open('t1');V.act=null;open('s1');return}if(s.ws==='wset')V.dlg='set';return render()}
 ACT[s.act]?.(s.v,b,e);
});
document.addEventListener('dblclick',(e)=>{const b=e.target.closest('[data-open]');if(b)open(b.dataset.open)});
document.addEventListener('input',(e)=>{if(e.target.id==='q'){V.q=e.target.value;$('apps').innerHTML=appsHTML(V.dev)}});
document.addEventListener('submit',(e)=>{e.preventDefault();const i=$('pp');if(!i.value){$('ppMsg').textContent='请输入密码。';$('ppMsg').className='err';return i.focus()}V.dev.trust=1;render();toast('已连接，以后不用再输入')});
document.addEventListener('keydown',(e)=>{if(e.key==='Escape'&&V.dlg){V.dlg=null;render()}if(e.key==='Enter'&&e.target.dataset?.tab!=null)e.target.click()});
render();
