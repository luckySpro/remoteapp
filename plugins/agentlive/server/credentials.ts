import { execFile } from 'node:child_process'
import { win32 } from 'node:path'
import { z } from 'zod'
import { PublicError } from './provider.js'
import type { CredentialStore } from './translator.js'

const service = 'AgentLive.Translation'
type Operation = 'read' | 'write' | 'remove'

// Never pass credential data in argv, environment variables, files or errors.
// Base64 only frames one opaque UTF-8 record on the pipe; the OS protects it at rest.
function execute(file: string, args: string[], input: string, missingOK = false) {
  return new Promise<string>((resolve, reject) => {
    let broken = false
    const child = execFile(
      file,
      args,
      { windowsHide: true, timeout: 20000, killSignal: 'SIGKILL', maxBuffer: 32768, encoding: 'utf8' },
      (error, stdout) => {
        if (broken || (error && !(missingOK && error.code === 44))) reject(new Error('Credential store failed'))
        else resolve(stdout.trim())
      },
    )
    child.stdin!.on('error', () => {
      broken = true
    })
    child.stdin!.end(input)
  })
}

// Windows' cmdkey cannot read back a generic credential. Bind just the three
// WinCred operations for this app's slot, with local-machine (not roaming) persistence.
const winCred = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AgentLive {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  struct Credential {
    public uint Flags, Type;
    public string TargetName, Comment;
    public uint TimeLow, TimeHigh;
    public int Size;
    public IntPtr Blob;
    public uint Persist, AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias, UserName;
  }
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool CredWrite(ref Credential data, uint flags);
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool CredRead(string name, uint type, uint flags, out IntPtr result);
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool CredDelete(string name, uint type, uint flags);
  [DllImport("advapi32.dll")] static extern void CredFree(IntPtr buffer);
  public static void Run(string op, string name) {
    if (op == "write") {
      byte[] bytes = Convert.FromBase64String(Console.In.ReadToEnd());
      GCHandle handle = GCHandle.Alloc(bytes, GCHandleType.Pinned);
      try {
        Credential data = new Credential { Type=1, TargetName=name, UserName="AgentLive",
          Persist=2, Size=bytes.Length, Blob=handle.AddrOfPinnedObject() };
        if (!CredWrite(ref data, 0)) throw new Exception();
      } finally { Array.Clear(bytes, 0, bytes.Length); handle.Free(); }
    } else if (op == "remove") {
      if (!CredDelete(name, 1, 0) && Marshal.GetLastWin32Error() != 1168) throw new Exception();
    } else {
      IntPtr ptr;
      if (!CredRead(name, 1, 0, out ptr)) throw new Exception();
      try {
        Credential data = (Credential)Marshal.PtrToStructure(ptr, typeof(Credential));
        byte[] bytes = new byte[data.Size];
        Marshal.Copy(data.Blob, bytes, 0, data.Size);
        Console.Out.Write(Convert.ToBase64String(bytes));
        Array.Clear(bytes, 0, bytes.Length);
      } finally { CredFree(ptr); }
    }
  }
}
'@
`

export function systemCredentials(platform = process.platform, run = execute): CredentialStore {
  async function call(op: Operation, slot: string, value = '') {
    z.uuid().parse(slot)
    const data = Buffer.from(value, 'utf8').toString('base64')
    if (platform === 'darwin') {
      const item = ['-s', service, '-a', slot]
      if (op === 'write') {
        // security -i reads one command per line from stdin (4096-byte buffer).
        const line = 'add-generic-password -U ' + item.join(' ') + ' -w ' + data + '\n'
        if (line.length >= 4096) throw new PublicError('翻译配置过长，无法完整存入 macOS 钥匙串。')
        return run('/usr/bin/security', ['-q', '-i'], line)
      }
      if (op === 'read') return run('/usr/bin/security', ['find-generic-password', ...item, '-w'], '')
      // errSecItemNotFound exits with 44. Already absent is a successful removal.
      return run('/usr/bin/security', ['delete-generic-password', ...item], '', true)
    }
    if (platform === 'win32') {
      if (Buffer.byteLength(value) > 2560)
        throw new PublicError('翻译配置过长，超过 Windows 凭据管理器的 2560 字节限制。')
      const ps = win32.join(
        process.env.SystemRoot ?? 'C:\\Windows',
        'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe',
      )
      const command = winCred + `[AgentLive]::Run('${op}', '${service}/${slot}')`
      return run(ps, ['-NoProfile', '-NonInteractive', '-Command', command], data)
    }
    if (platform === 'linux') {
      const args =
        op === 'write' ? ['store', '--label=AgentLive Translation'] : [op === 'read' ? 'lookup' : 'clear']
      return run('/usr/bin/secret-tool', [...args, 'service', service, 'account', slot], data)
    }
    throw new PublicError('当前系统不支持保存翻译凭据。')
  }
  return {
    async read(slot) {
      const result = await call('read', slot)
      return Buffer.from(z.base64().parse(result), 'base64').toString('utf8')
    },
    async write(slot, value) {
      await call('write', slot, value)
    },
    async remove(slot) {
      await call('remove', slot)
    },
  }
}
