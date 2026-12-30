const $ = (selector, root = document) => root.querySelector(selector);
const make = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const form = $('#form');
const fields = $('form', form).elements;
let system = '';
let shown = '';
let editing = '';
let disks = [];

async function call(path, body) {
  const reply = await fetch('/api/disks' + path, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) });
  const result = await reply.json();
  if (!reply.ok) throw Object.assign(new Error(result.error), result);
  return result;
}

const states = { off: '未挂载', busy: '正在连接…', on: '已挂载', error: '没有挂上' };

function card(disk) {
  const { id, state, place, pending, error } = disk;
  const act = (label, run, className = '') => {
    const button = make('button', { textContent: label, className });
    button.disabled = state === 'busy';
    button.onclick = async () => {
      button.disabled = true;
      try {
        await run();
      } catch (e) {
        if (e.pending) {
          if (confirm('还有文件没有传完。现在断开的话，它们会留在这台电脑上，下次挂载后继续上传。\n\n仍要断开吗？')) await call(`/${id}/unmount?force`, {}).catch((x) => alert(x.message));
        } else if (state === 'on') alert(e.message);
      }
      refresh();
    };
    return button;
  };
  const info = make('div', {},
    make('b', { textContent: disk.name }),
    make('span', { className: 'state ' + state, textContent: pending ? `正在上传 ${pending} 个文件` : states[state] + (disk.readOnly && state === 'on' ? '（只读）' : '') }),
    make('div', { className: 'sub', textContent: `${disk.user}@${disk.host}${disk.port === 22 ? '' : ':' + disk.port} · ${disk.folder || '用户主目录'}` }),
  );
  if (place) info.append(make('div', { className: 'sub', textContent: '本机位置：' + place }));
  if (error) info.append(make('p', { className: 'error', textContent: error }));
  const buttons = state === 'on'
    ? [act('打开', () => call(`/${id}/open`, {}), 'main'), act('断开', () => call(`/${id}/unmount`, {}))]
    : [
      act(state === 'error' ? '重试' : '挂载', () => call(`/${id}/mount`, {}), 'main'),
      act('编辑', async () => edit(disk), 'text'),
      act('移除', async () => { if (confirm(`从列表移除“${disk.name}”？不会删除任何文件。`)) await call(`/${id}/remove`, {}); }, 'text'),
    ];
  return make('article', { className: 'disk' }, info, ...buttons);
}

async function refresh() {
  try {
    const state = await call('');
    $('#offline').hidden = true;
    disks = state.disks;
    if (system !== state.system) {
      system = state.system;
      $('#where').textContent = {
        darwin: '挂好后点“打开”，在访达里使用。本机位置是主目录下的 RemoteApp 文件夹。',
        windows: '挂好后点“打开”，它在“此电脑”里显示为一个网络驱动器。第一次使用前要安装 WinFsp：winget install WinFsp.WinFsp',
        linux: '挂好后点“打开”，在文件管理器里使用。本机位置是主目录下的 RemoteApp 文件夹。第一次使用前要安装 FUSE：sudo apt install fuse3',
      }[system] || '';
      steps($('#guide .steps'), {});
    }
    const now = JSON.stringify(disks);
    if (now === shown) return;
    shown = now;
    $('#disks').replaceChildren(...(disks.length ? disks.map(card) : [make('div', { className: 'empty', textContent: '还没有文件夹。点“添加文件夹”，或在 RemoteApp 的电脑列表里点“挂载”。' })]));
  } catch {
    $('#offline').hidden = false;
  }
}

function command(text) {
  const copy = make('button', { type: 'button', textContent: '复制' });
  copy.onclick = async () => {
    await navigator.clipboard.writeText(text);
    copy.textContent = '已复制';
    setTimeout(() => { copy.textContent = '复制'; }, 1500);
  };
  return make('div', { className: 'command' }, make('code', { textContent: text }), copy);
}

// Kept the same as in the Develop plugin: cmd.exe reads this line, so it has no quotes, pipes or redirections.
const windowsKey = 'powershell -NoProfile -Command $k=@($input); $a=([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(544); if($a){$f=Join-Path $env:ProgramData ssh\\administrators_authorized_keys}else{$null=mkdir -Force $HOME\\.ssh; $f=Join-Path $HOME .ssh\\authorized_keys}; Add-Content $f $k; if($a){icacls $f /inheritance:r /grant *S-1-5-32-544:F /grant *S-1-5-18:F}';

function steps(box, { user, host, port = 22 }) {
  const ssh = `ssh ${Number(port) === 22 ? '' : `-p ${port} `}${user || '用户名'}@${host || '电脑地址'}`;
  const here = system === 'windows';
  const key = here ? 'Get-Content "$HOME\\.ssh\\id_ed25519.pub"' : 'cat ~/.ssh/id_ed25519.pub';
  const item = (title, ...rest) => make('li', {}, make('strong', { textContent: title + ' ' }), ...rest);
  box.replaceChildren(make('ol', {},
    item('在那台电脑上打开 SSH。', 'Mac：系统设置 → 通用 → 共享 → 打开“远程登录”。Linux：安装并启动 openssh-server。Windows：在“终端（管理员）”里运行：',
      command('Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0; Set-Service sshd -StartupType Automatic; Start-Service sshd')),
    item('在这台电脑上准备密钥。', (here ? '在 PowerShell 里运行。' : '在终端里运行。') + '已经有密钥可以跳过，一路回车即可。', command('ssh-keygen -t ed25519')),
    item('把公钥加到那台电脑。', '会让你核对指纹，并输入一次那台电脑的登录密码。那台电脑是 Mac 或 Linux：',
      command(here ? `${key} | ${ssh} "umask 077; mkdir -p .ssh; tr -d '\\r' >> .ssh/authorized_keys"` : ssh.replace('ssh ', 'ssh-copy-id ')),
      '那台电脑是 Windows（输入 Windows 密码，不是 PIN）：', command(`${key} | ${ssh} '${windowsKey}'`)),
  ));
}

const typed = () => ({ user: fields.user.value.trim(), host: fields.host.value.trim(), port: fields.port.value || 22 });
const fail = (text) => { const box = $('.error', form); box.textContent = text; box.hidden = !text; };

function edit(disk) {
  editing = disk.id || '';
  $('#formTitle').textContent = editing ? '编辑文件夹' : '添加文件夹';
  for (const key of ['name', 'user', 'host', 'folder']) fields[key].value = disk[key] || '';
  fields.port.value = disk.port || 22;
  fields.readOnly.checked = Boolean(disk.readOnly);
  $('#prepare').open = false;
  fail('');
  steps($('.steps', form), typed());
  if (!form.open) form.showModal();
  (disk.host ? fields.user : fields.name).focus();
}
for (const key of ['user', 'host', 'port']) fields[key].oninput = () => steps($('.steps', form), typed());

$('form', form).onsubmit = async (event) => {
  if (event.submitter?.value !== 'save') return;
  event.preventDefault();
  fail('');
  const buttons = form.querySelectorAll('.actions button');
  buttons.forEach((b) => { b.disabled = true; });
  event.submitter.textContent = '正在连接…';
  try {
    const { id } = await call('', { id: editing, name: fields.name.value, ...typed(), port: Number(fields.port.value), folder: fields.folder.value, readOnly: fields.readOnly.checked });
    editing = id;
    await call(`/${id}/mount`, {});
    form.close();
  } catch (e) {
    fail(e.message);
  }
  buttons.forEach((b) => { b.disabled = false; });
  event.submitter.textContent = '保存并挂载';
  refresh();
};

// RemoteApp opens #add?name=…&host=… . It fills in the form and saves nothing.
function open() {
  const [what, query] = location.hash.split('?');
  if (!what) return;
  history.replaceState(null, '', '/');
  if (what === '#help') return $('#guide').showModal();
  if (what !== '#add') return;
  const given = new URLSearchParams(query);
  const host = (given.get('host') || '').toLowerCase();
  // Computers that already have a folder show the list, where one click mounts it.
  if (host && disks.some((d) => d.host.toLowerCase() === host)) return;
  edit({ name: (given.get('name') || '').slice(0, 64), host });
}
$('#add').onclick = () => edit({});
$('#help').onclick = () => $('#guide').showModal();
await refresh();
open();
addEventListener('hashchange', open);
setInterval(refresh, 2000);
