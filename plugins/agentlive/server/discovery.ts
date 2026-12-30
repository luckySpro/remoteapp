import { z } from 'zod'
import type { ClaudeProject, ClaudeSession, HostSession, Scan } from '../shared.js'
import { PublicError } from './provider.js'
import { remoteSchema } from './remote.js'

// SDK listSessions reads the machine running the SDK and can use a first prompt as a title.
// Instead, project only metadata on the SSH host. No package install or transcript download.
export const scanCommand = `
cd -P "$HOME" || exit 47
command -v python3 >/dev/null 2>&1 || exit 46
exec python3 -I -S -B - "$@"
`

export const scanScript = String.raw`
import json, os, re, signal, stat, sys

if sys.version_info < (3, 7):
    sys.exit(46)
signal.alarm(18)
kind, project, selected = sys.argv[1:]
home = os.path.realpath(os.environ["HOME"])
config = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(home, ".claude")
root = os.path.join(config, "projects")
uuid = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.jsonl")
partial = False
items = {}

def matches(group, path):
    # The directory slug is lossy (and may be shortened); it cannot prove identity by itself.
    slug = re.sub(r"[^a-zA-Z0-9]", "-", re.sub(r"[\U00010000-\U0010ffff]", "--", path))
    return group == slug or (len(slug) > 200 and group.startswith(slug[:200] + "-"))

def records(block):
    for line in block.splitlines():
        if not line.startswith(b"{"):
            continue
        try:
            row = json.loads(line)
        except (ValueError, RecursionError):
            continue
        if isinstance(row, dict):
            yield row

def metadata(folder, group, name):
    global partial
    sid = name[:-6]
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
    with os.fdopen(fd, "rb") as f:
        info = os.fstat(fd)
        if info.st_nlink != 1 or not stat.S_ISREG(info.st_mode):
            return
        head = f.read(65536)
        first = next((r for r in records(head) if r.get("type") in ("user", "assistant")
                      and r.get("sessionId") == sid and r.get("cwd")), None)
        if not first:
            partial |= info.st_size > len(head)
            return
        if first.get("isSidechain"):
            return
        cwd = first["cwd"]
        if not isinstance(cwd, str) or not cwd.startswith("/") or cwd == home or len(cwd) > 1024:
            return
        if not matches(group, cwd) or any(not part or part.startswith(".") for part in cwd[1:].split("/")):
            return
        updated = info.st_mtime_ns // 1000000
        if kind == "projects":
            if cwd not in items or updated > items[cwd]["updated"]:
                items[cwd] = {"path": cwd, "updated": updated}
            return
        if project and cwd != project:
            return
        # Explicit title records only. Never use message, firstPrompt, lastPrompt or tool output.
        if info.st_size > len(head):
            f.seek(max(0, info.st_size - 65536))
            tail = f.read(65536)
        else:
            tail = b""
        titles = {}
        for row in records(head + b"\n" + tail):
            if row.get("sessionId", sid) != sid:
                continue
            key = {"custom-title": "customTitle", "ai-title": "aiTitle"}.get(str(row.get("type")))
            if key and isinstance(row.get(key), str):
                titles[key] = " ".join(row[key].split())[:120]
        title = titles.get("customTitle") or titles.get("aiTitle") or ""
        title = re.sub(r"[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]", "", title)
        item = {"id": sid, "title": title, "updated": updated}
        if not project:
            item["path"] = cwd
        items[(cwd, sid)] = item

def collect():
    global partial
    if not os.path.isabs(root) or os.path.realpath(root) != os.path.normpath(root):
        sys.exit(47)
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    try:
        base = os.open(root, flags)
    except FileNotFoundError:
        return
    inspected = 0
    try:
        with os.scandir(base) as groups:
            for group in groups:
                if not group.name.startswith("-") or not group.is_dir(follow_symlinks=False):
                    continue
                if project and not matches(group.name, project):
                    continue
                folder = os.open(group.name, flags, dir_fd=base)
                try:
                    with os.scandir(folder) as files:
                        for entry in files:
                            if selected and entry.name != selected + ".jsonl":
                                continue
                            if not uuid.fullmatch(entry.name) or not entry.is_file(follow_symlinks=False):
                                continue
                            inspected += 1
                            if inspected > 4096:
                                partial = True
                                return
                            try:
                                metadata(folder, group.name, entry.name)
                            except OSError:
                                partial = True
                finally:
                    os.close(folder)
    finally:
        os.close(base)

try:
    collect()
except OSError:
    sys.exit(47)
ordered = sorted(items.values(), key=lambda item: item["updated"], reverse=True)
output = {"items": ordered[:500], "partial": partial or len(ordered) > 500}
sys.stdout.buffer.write(json.dumps(output, ensure_ascii=False).encode("utf-8"))
`

// The same metadata on Windows, read with the PowerShell every Windows has. Python is rarely installed there.
export const windowsScanCommand = `
export AL_KIND="$1" AL_PROJECT="$2" AL_SELECTED="$3"
cd "$HOME" || exit 47
exec powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand "$(cat)"
`

export const windowsScanScript = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$project = $env:AL_PROJECT
$selected = $env:AL_SELECTED
$config = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $env:USERPROFILE '.claude' }
$root = Join-Path $config 'projects'
$partial = $false
$items = @{}
$link = [IO.FileAttributes]::ReparsePoint
function Slug($path) { $path -replace '[^a-zA-Z0-9]', '-' }
function Matches($group, $path) {
  $slug = Slug $path
  $group -eq $slug -or ($slug.Length -gt 200 -and $group.StartsWith($slug.Substring(0, 200) + '-', 'OrdinalIgnoreCase'))
}
function Records($text, $pattern) {
  foreach ($line in $text.Split([char]10)) {
    if ($line.StartsWith('{') -and $line -match $pattern) { try { $line | ConvertFrom-Json } catch {} }
  }
}
function Part($stream, $from) {
  $null = $stream.Seek($from, 'Begin')
  $bytes = New-Object byte[] 65536
  $size = 0
  while ($size -lt 65536 -and ($n = $stream.Read($bytes, $size, 65536 - $size)) -gt 0) { $size += $n }
  [Text.Encoding]::UTF8.GetString($bytes, 0, $size)
}
try {
  if (Test-Path -LiteralPath $root) {
    $files = @(Get-ChildItem -LiteralPath $root -Directory | Where-Object {
      -not ($_.Attributes -band $link) -and (-not $project -or (Matches $_.Name $project))
    } | ForEach-Object { Get-ChildItem -LiteralPath $_.FullName -File -Filter '*.jsonl' } | Where-Object {
      -not ($_.Attributes -band $link) -and $_.BaseName -cmatch '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' -and
      (-not $selected -or $_.BaseName -eq $selected)
    } | Sort-Object LastWriteTimeUtc -Descending)
    if ($files.Count -gt 500) { $partial = $true; $files = $files[0..499] }
    foreach ($file in $files) {
      try {
        $id = $file.BaseName
        $stream = New-Object IO.FileStream($file.FullName, 'Open', 'Read', 'ReadWrite, Delete')
        try {
          $head = Part $stream 0
          $tail = if ($stream.Length -gt 65536) { Part $stream ($stream.Length - 65536) } else { '' }
        } finally { $stream.Dispose() }
        $first = Records $head '"cwd"' | Where-Object { $_.type -in 'user', 'assistant' -and $_.sessionId -eq $id -and $_.cwd } | Select-Object -First 1
        if (-not $first) { if ($tail) { $partial = $true }; continue }
        $cwd = [string]$first.cwd
        if ($first.isSidechain -or $cwd -notmatch '^[a-zA-Z]:\\[^\\]' -or $cwd -eq $env:USERPROFILE -or $cwd.Length -gt 1024) { continue }
        if (-not (Matches $file.Directory.Name $cwd) -or $cwd -match '\\(\.|\\)') { continue }
        if ($project -and $cwd -ne $project) { continue }
        $cwd = $cwd.Substring(0, 1).ToUpperInvariant() + $cwd.Substring(1)
        $updated = [DateTimeOffset]::new($file.LastWriteTimeUtc).ToUnixTimeMilliseconds()
        if ($env:AL_KIND -eq 'projects') {
          if (-not $items.ContainsKey($cwd)) { $items[$cwd] = [ordered]@{ path = $cwd; updated = $updated } }
          continue
        }
        # Explicit title records only. Never use a message, prompt or tool output.
        $custom = ''; $auto = ''
        foreach ($row in (Records ($head + [char]10 + $tail) '"(custom|ai)-title"')) {
          if ($row.sessionId -and $row.sessionId -ne $id) { continue }
          if ($row.type -eq 'custom-title' -and $row.customTitle -is [string]) { $custom = $row.customTitle }
          if ($row.type -eq 'ai-title' -and $row.aiTitle -is [string]) { $auto = $row.aiTitle }
        }
        $title = if ($custom) { $custom } else { $auto }
        $title = ($title -replace '\s+', ' ').Trim() -replace '[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]', ''
        if ($title.Length -gt 120) { $title = $title.Substring(0, 120) }
        $item = [ordered]@{ id = $id; title = $title; updated = $updated }
        if (-not $project) { $item.path = $cwd }
        $items[$cwd + '|' + $id] = $item
      } catch { $partial = $true }
    }
  }
} catch { exit 47 }
$list = @($items.Values | Sort-Object { $_.updated } -Descending)
$json = ConvertTo-Json -InputObject ([ordered]@{ items = $list; partial = $partial }) -Depth 4 -Compress
$bytes = [Text.Encoding]::UTF8.GetBytes($json)
$out = [Console]::OpenStandardOutput()
$out.Write($bytes, 0, $bytes.Length)
$out.Flush()
`

const updated = z.number().int().min(0).max(8.64e15)
const project = z.strictObject({ path: z.string().max(1024), updated })
const session = z.strictObject({
  id: z.uuid(),
  title: z.string().max(240).regex(/^[^\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]*$/),
  updated,
})

function parse<T>(bytes: Buffer, item: z.ZodType<T>): Scan<T> {
  const schema = z.strictObject({ items: z.array(item).max(500), partial: z.boolean() })
  try {
    return schema.parse(JSON.parse(bytes.toString()))
  } catch {
    throw new PublicError('无法解析远端 Claude 清单，请检查 SSH 启动输出和会话格式。')
  }
}

function allowedPaths<T extends { path: string }>(result: Scan<T>): Scan<T> {
  return {
    ...result,
    items: result.items.filter(({ path }) => remoteSchema.shape.project.safeParse(path).data === path),
  }
}

export function parseProjects(bytes: Buffer): Scan<ClaudeProject> {
  return allowedPaths(parse(bytes, project))
}

export function parseHostSessions(bytes: Buffer): Scan<HostSession> {
  return allowedPaths(parse(bytes, session.extend({ path: project.shape.path })))
}

export function parseSessions(bytes: Buffer): Scan<ClaudeSession> {
  return parse(bytes, session)
}
