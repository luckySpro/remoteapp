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
