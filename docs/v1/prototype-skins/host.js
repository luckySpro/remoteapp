// 电脑端窗口：首次使用、主界面、等待授权、有新版本、设置
const H={st:'first',net:'ts',os:'mac',pick:null,pw:false,free:false,found:true,login:true,unlock:false,auto:true,lang:'sys',night:'none',copied:false,upd:0,screen:false,ctrl:false};
const HOST_STATES=[['first','首次使用'],['main','主界面'],['empty','搜索设备'],['perm','等待授权'],['update','有新版本'],['settings','设置']];
const SKINS=[['glass','液态玻璃'],['obsidian','暗夜微光'],['swiss','瑞士极简'],['bento','柔和便当盒'],['terminal','极客面板']];
const sw=(k,on,l)=>`<button class="sw" role="switch" aria-checked="${!!on}" data-act="${k}" aria-label="${l}"><span></span></button>`;
const seg=(act,o,now,l)=>`<div class="seg" role="group" aria-label="${l}">${o.map(([v,n])=>`<button data-act="${act}" data-v="${v}" aria-pressed="${v===now}">${n}</button>`).join('')}</div>`;
const skinPick=()=>`<div class="skinpick" role="group" aria-label="皮肤">${SKINS.map(([k,n])=>`<button data-act="skin" data-v="${k}" aria-pressed="${k===document.documentElement.dataset.skin}"><span class="mini" data-skin="${k}"><i></i><b></b><em></em></span>${n}</button>`).join('')}</div>`;
const nightPick=(now)=>seg('night',[['none','不变'],['obsidian','暗夜微光'],['terminal','极客面板']],now,'系统变深色时使用的皮肤');
const row=(t,s,c)=>`<div class="row"><div><b>${t}</b>${s?`<small>${s}</small>`:''}</div>${c}</div>`;
const qr=()=>`<div class="qr"><svg viewBox="0 0 ${QR.n} ${QR.n}" role="img" aria-label="连接二维码"><path d="${QR.d}"/></svg></div>`;
const me=()=>H.os==='mac'?'这台 Mac':'这台电脑';
function hostHTML(){
 const mac=H.os==='mac',st=H.st,name=mac?'书房的 Mac':'书房的电脑',warn=st==='perm'&&!(H.screen&&H.ctrl);
 const lights='<span class="lights" aria-hidden="true"><i></i><i></i><i></i></span>',wins=`<span class="winbtns" aria-hidden="true">${ic('min',14)}${ic('max',12)}${ic('close',14)}</span>`;
 const first=st==='first',set=st==='settings';
 const mid=first?'<b class="wt">RemoteApp</b>':set?`<b class="wt">设置</b>`:seg('net',[['ts','Tailscale'],['lan','局域网 / VPN']],H.net,'连接方式').replace('class="seg"','class="seg dots"');
 const pill=first?'':set?'':warn?'<span class="pill warn"><i></i>需要授权</span>':'<span class="pill"><i></i>就绪</span>';
 const left=set?`<button class="ghost" data-act="back">${ic('back',16)}返回</button>`:mac?lights:'<span class="appname">RemoteApp</span>';
 const bar=`<div class="tbar"><div class="tl">${set&&mac?lights:''}${left}</div>${mid}<div class="tr">${pill}${mac?'':wins}</div></div>`;
 return `<section class="win host${mac?'':' ms'}">${bar}<div class="wbody">${first?firstRun():set?hostSettings():hostMain(name,warn)}</div>${first||set?'':foot()}</section>`;
}
function firstRun(){
 const p=H.pick;
 return `<div class="welcome"><img src="icon.svg" alt="" width="56" height="56"><h1>怎样连接${me()}？</h1><p>选一种方式。以后可以在设置里更改。</p></div>
 <div class="choices" role="group" aria-label="连接方式">
  <button data-act="pick" data-v="pw" aria-pressed="${p==='pw'}"><span class="hi">${ic('lock',20)}</span><b>设置密码</b><small>Tailscale、局域网和 VPN 都能连接。每台设备输入一次密码，之后自动连接。</small></button>
  <button data-act="pick" data-v="free" aria-pressed="${p==='free'}"><span class="hi">${ic('shield',20)}</span><b>无密码直连</b><small>只有你自己 Tailscale 里的设备能连接，打开即用。局域网设备不能连接。</small></button>
 </div>
 ${p==='pw'?pwField():''}
 <button class="btn big" data-act="start" ${p?'':'disabled'}>${p==='free'?'允许无密码直连':p==='pw'?'保存密码并开始':'请选择一种方式'}</button>`;
}
const pwField=()=>`<div class="pw"><label for="pw1">连接密码</label><div class="inp"><input id="pw1" type="password" autocomplete="new-password" placeholder="至少 8 个字符"><button data-act="eye" aria-label="显示或隐藏密码">${ic('eye',18)}</button></div><small id="pwMsg">在其他设备上连接时使用。</small></div>`;
function hostMain(name,warn){
 const lan=H.net==='lan',locked=lan&&!H.pw;let o='';
 if(H.st==='update')o+=`<div class="notice">${H.upd>=100?`<span class="hi">${ic('check')}</span><div><b>已更新到 0.3.1</b><small>设置和授权都已保留。</small></div>`:H.upd?`<span class="hi">${ic('down')}</span><div><b>正在下载 ${H.upd}%</b><div class="prog"><i style="width:${H.upd}%"></i></div></div>`:`<span class="hi">${ic('down')}</span><div><b>可以更新到 0.3.1</b><small>大小 0.8 MB。更新后自动重新打开，正在进行的远程会断开几秒。</small></div><button class="btn" data-act="update">更新</button>`}</div>`;
 if(H.st==='perm')o+=`<div class="sec"><h2>${H.screen&&H.ctrl?'授权已完成':`还差 ${2-H.screen-H.ctrl} 项授权`}</h2></div><div class="list">${[['screen','screen','屏幕录制','让其他设备看到窗口画面'],['ctrl','cursor','辅助功能','让其他设备操作鼠标和键盘']].map(([k,i,t,s])=>`<div class="dev"><span class="hi">${ic(i)}</span><div><b>${t}</b><small>${s}</small></div>${H[k]?`<span class="done">${ic('check',16)}已允许</span>`:`<button class="act" data-act="grant" data-v="${k}">打开系统设置</button>`}</div>`).join('')}</div>`;
 o+=`<div class="sec"><h2>共享${me()}</h2><span>${lan?'局域网 / VPN':'Tailscale'}</span></div>`;
 if(locked)o+=`<div class="card lockd"><span class="hi">${ic('lock',22)}</span><div><b>局域网连接需要密码</b><small>你选择了无密码直连，目前只有 Tailscale 里的设备能连接。</small></div><button class="btn" data-act="topw">设置密码</button></div>`;
 else o+=`<div class="card hero"><div class="hl"><div class="who"><span class="hi">${ic(H.os==='mac'?'laptop':'pc',22)}</span><div><b>${name}</b><small>用手机扫码，或复制链接</small></div></div>
  <button class="btn${H.copied?' ok':''}" data-act="copy">${H.copied?ic('check',15)+'已复制':ic('link',15)+'复制链接'}</button></div>${qr()}</div>
  <button class="access" data-act="settings">${ic(!lan&&H.free?'shield':'lock',16)}<span>${!lan&&H.free?'你的 Tailscale 设备无需密码':'新设备需要输入密码'}</span><em>更改</em></button>`;
 const empty=H.st==='empty';
 o+=`<div class="sec"><h2>我的设备${empty?'<i class="spin"></i>':''}</h2>${empty?'<span>正在搜索</span>':''}</div>`;
 if(empty)o+=`<div class="card empty"><span class="hi radar">${ic('devices',20)}</span><div><b>正在寻找你的其他设备</b><small>在另一台电脑上打开 RemoteApp，就会出现在这里。</small></div></div>`;
 else o+=`<div class="list">${[['laptop','办公室 Mac',lan?'192.168.1.24':'macOS，312 毫秒',1],['server','部署机',lan?'192.168.1.60':'Ubuntu，288 毫秒',1],['pc','家里旧笔记本','3 天前在线',0]].map(([i,n,s,on])=>`<div class="dev"><span class="hi">${ic(i)}</span><div><b>${n}</b><small>${s}</small></div><button class="act${on?'':' sub'}" data-act="${on?'goweb':'wake'}">${on?'连接':'唤醒'}</button></div>`).join('')}</div>`;
 return o;
}
const foot=()=>`<div class="foot"><span class="ver">v0.3.0</span><div><label>${sw('unlock',H.unlock,'远程解锁')}远程解锁</label><label>${sw('login',H.login,'登录时启动')}登录时启动</label><button class="ib" data-act="settings" aria-label="设置">${ic('gear',18)}</button></div></div>`;
function hostSettings(){
 return `<div class="sec"><h2>连接</h2></div><div class="list rows">${row('Tailscale 设备无密码直连','只对你自己 Tailscale 里的设备有效',sw('free',H.free,'Tailscale 设备无密码直连'))}${row('连接密码',H.pw?'已设置，局域网和 VPN 设备用它连接':'未设置，局域网和 VPN 设备不能连接',`<button class="act" data-act="topw">${H.pw?'更改密码':'设置密码'}</button>`)}${H.edit?`<div class="row full">${pwField()}<div class="acts"><button class="btn sec2" data-act="cancelpw">取消</button><button class="btn" data-act="savepw">保存密码</button></div></div>`:''}${row('远程解锁','锁屏后也能从其他设备解锁',sw('unlock',H.unlock,'远程解锁'))}</div>
 <div class="sec"><h2>皮肤</h2></div><div class="list rows"><div class="row full">${skinPick()}</div>${row('系统变深色时','',nightPick(H.night))}</div>
 <div class="sec"><h2>通用</h2></div><div class="list rows">${row('登录时启动','',sw('login',H.login,'登录时启动'))}${row('自动更新','没有人连接时安装',sw('auto',H.auto,'自动更新'))}${row('语言','',seg('lang',[['sys','跟随系统'],['zh','中文'],['en','English']],H.lang,'语言'))}</div>
 <div class="sec"><h2>关于</h2></div><div class="list rows">${row('RemoteApp 0.3.0','开源软件，AGPL-3.0 许可，基于 TailRemote 修改','<button class="act" data-act="check">检查更新</button>')}</div>`;
}
