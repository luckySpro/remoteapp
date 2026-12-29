const root=document.documentElement,$=(s)=>document.querySelector(s);
const i=(n)=>`<i aria-hidden="true"><svg viewBox="0 -960 960 960"><path d="${ICON[n]}"/></svg></i>`;
const s={view:'ready',net:'ts',granted:0,pct:-1,copied:false,sw:{login:true,unlock:false,auto:true},lang:'跟随系统',theme:'浅色'};
let timer;
const qr=()=>`<div class="qr"><svg viewBox="0 0 ${QR.n} ${QR.n}" role="img" aria-label="连接二维码"><path d="${QR.d}"/></svg></div>`;
const lights='<span class="lights"><b style="background:#ff5f57"></b><b style="background:#febc2e"></b><b style="background:#28c840"></b></span>';
const sw=(k,t,d)=>`<div class="item"><div><b>${t}</b><small>${d}</small></div><button class="sw" role="switch" aria-label="${t}" aria-checked="${s.sw[k]}" data-sw="${k}"></button></div>`;
const seg=(k,opts)=>`<span class="seg">${opts.map(o=>`<button aria-pressed="${s[k]===o}" data-seg="${k}" data-v="${o}">${o}</button>`).join('')}</span>`;

function share(){
  const ts=s.net==='ts';
  return `<section class="share"><div class="nets"><button data-net="ts" aria-pressed="${ts}">${ts?i('check'):''}Tailscale</button><button data-net="lan" aria-pressed="${!ts}">${ts?'':i('check')}局域网</button></div>
  <div class="row"><div><h1>书房的 Mac</h1><p>${ts?'用手机扫码，或在另一台电脑的浏览器里打开链接':'同一网络里的设备，第一次要输入安全码'}</p>
  <button class="btn main" id="copy">${i(s.copied?'check':'link')}${s.copied?'已复制':'复制链接'}</button></div>${qr()}</div>
  ${ts?'':`<div class="codehead"><span>安全码</span><button>换一个</button></div><div class="code">${[...'7K3M9X'].map(c=>`<b>${c}</b>`).join('')}</div>`}</section>`;
}
const dev=(ic,n,d,c,o,btn)=>`<div class="item ${btn?'':'off'}"><span class="sq" style="--c:${c};--o:${o}">${i(ic)}</span><div><b>${n}</b><small>${d}</small></div>${btn?`<button class="btn">打开</button>`:''}</div>`;
const devices=()=>`<h2>我的电脑</h2><div class="list">${dev('desktop_windows','办公室电脑','在线','#aef2c5','#095131',1)}${dev('desktop_windows','机房服务器','离线，2 小时前在线','','',0)}</div>`;
function update(){
  if(s.pct<0)return `<section class="upd">${i('system_update_alt')}<div><b>RemoteApp 0.3.0 可以安装</b><small>安装时会断开约 10 秒，之后自动重新连接</small></div><button class="btn ter" id="upd">更新</button></section>`;
  if(s.pct<100)return `<section class="upd">${i('system_update_alt')}<div><b>正在下载 0.3.0</b><div class="bar"><span style="width:${s.pct}%"></span></div></div></section>`;
  return `<section class="upd">${i('restart_alt')}<div><b>正在安装，马上重新打开</b><small>安装包已通过签名校验</small></div></section>`;
}
const perm=(n,ic,t,d)=>`<div class="item"><span class="sq" style="--c:var(--secondary-container);--o:var(--on-secondary-container)">${i(ic)}</span><div><b>${t}</b><small>${d}</small></div>${s.granted>n?`<span class="state">${i('check')}已允许</span>`:`<button class="btn main" data-perm="${n}">去允许</button>`}</div>`;
const setup=()=>`<section class="share"><h1>还差两项系统权限</h1><p style="margin-bottom:0">在系统设置里打开 RemoteApp 的开关，这里会自动更新。</p></section><div class="list">${perm(0,'screen_record','录屏','让另一台设备看到窗口画面')}${perm(1,'accessibility_new','辅助功能','让另一台设备操作鼠标和键盘')}</div>`;
const settings=()=>`<div class="list">${sw('auto','自动更新','没有人连接时，下载并安装新版本')}${sw('login','开机时启动','登录这台电脑后，自动在后台运行')}${sw('unlock','锁屏时也能连接','在远程画面里输入密码解锁')}</div>
  <div class="list"><div class="item"><div><b>语言</b></div>${seg('lang',['跟随系统','中文','English'])}</div><div class="item"><div><b>外观</b></div>${seg('theme',['跟随系统','浅色','深色'])}</div></div>
  <div class="list"><div class="item"><div><b>RemoteApp 0.2.0</b><small>已是最新版本</small></div><button class="btn">检查更新</button></div></div>
  <small class="about">M&J Group。基于开源项目 TailRemote 改造，AGPL-3.0 许可证。</small>`;

function render(){
  const set=s.view==='settings';
  $('#demo').innerHTML=[['ready','正常'],['setup','等待授权'],['update','有新版本'],['settings','设置']].map(([k,t])=>`<button data-view="${k}" aria-pressed="${s.view===k}">${t}</button>`).join('');
  const wait=s.view==='setup'&&s.granted<2;
  $('#window').innerHTML=`<div class="top">${lights}${set?'':`<span class="state ${wait?'wait':''}">${wait?'等待授权':i('check')+'可以连接'}</span>`}<button class="ib" id="gear" aria-label="${set?'返回':'设置'}" title="${set?'返回':'设置'}">${i(set?'arrow_back':'settings')}</button></div>
  <div class="body">${set?`<h2 style="font-size:24px;padding-top:0">设置</h2>`+settings():wait?setup():(s.view==='update'?update():'')+share()+devices()}</div>`;
}
document.addEventListener('click',(e)=>{
  const b=e.target.closest('button');if(!b)return;const d=b.dataset;
  if(d.view){clearInterval(timer);s.view=d.view;s.pct=-1;s.granted=0}
  else if(d.net)s.net=d.net;
  else if(d.sw)s.sw[d.sw]=!s.sw[d.sw];
  else if(d.seg){s[d.seg]=d.v;if(d.seg==='theme')root.dataset.theme=d.v==='深色'||(d.v==='跟随系统'&&matchMedia('(prefers-color-scheme:dark)').matches)?'dark':'light'}
  else if(d.perm)s.granted=+d.perm+1;
  else if(b.id==='gear')s.view=s.view==='settings'?'ready':'settings';
  else if(b.id==='copy'){s.copied=true;setTimeout(()=>{s.copied=false;render()},1600)}
  else if(b.id==='upd'){s.pct=0;timer=setInterval(()=>{s.pct+=4;if(s.pct>=100)clearInterval(timer);render()},90)}
  else return;
  render();
});
render();
// 对比图含有真实电脑名，只放在私人样稿里，不进仓库
const old=$('#old'),img=old.querySelector('img');
if(img.complete&&img.naturalWidth)old.hidden=false;else img.onload=()=>{old.hidden=false};
