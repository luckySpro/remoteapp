#!/usr/bin/env node
// Checks a plugin against docs/PLUGINS.md. Needs Node 20 and nothing else.
// usage: check-plugin.mjs running [http://127.0.0.1:4179] [--stop]   a plugin that is running on this computer
//        check-plugin.mjs entry <plugins/community/<id>.json> [--download <folder>]
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import { connect } from 'node:net';
import { networkInterfaces } from 'node:os';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PLUGIN_ACCESS, readPlugin } from '../web/plugins.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const COMMUNITY = join(ROOT, 'plugins/community');
const PLATFORMS = { 'macos-arm64': '.zip', 'windows-x64': '.zip', 'linux-x64': '.tar.gz', 'linux-arm64': '.tar.gz' };
const MAX_SIZE = 300 * 1024 * 1024;
export const FIRST_PORT = 4180;
export const LAST_PORT = 4299;

export const packageName = (url) => decodeURIComponent(basename(new URL(url).pathname));
export const officialIds = () => JSON.parse(readFileSync(join(ROOT, 'plugins/catalog.json'), 'utf8')).map((item) => item.id);

/** Every plugin by others, as submitted. */
export function communityEntries(folder = COMMUNITY) {
  return readdirSync(folder).filter((name) => name.endsWith('.json')).sort()
    .map((name) => ({ file: name, entry: JSON.parse(readFileSync(join(folder, name), 'utf8')) }));
}

const relative = (path) => !/^[/\\]|^[A-Za-z]:|\\/.test(path) && !path.split('/').includes('..');

/** What is wrong with one entry, as a list of sentences. `others` are the entries next to it. */
export function checkEntry(file, entry, others = [], official = officialIds()) {
  const wrong = [];
  const need = (ok, text) => { if (!ok) wrong.push(text); };
  const text = (value, max) => typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= max && !/[\p{Cc}\p{Cf}]/u.test(value);
  const https = (value) => { try { return text(value, 500) && new URL(value).protocol === 'https:' && !new URL(value).username; } catch { return false; } };
  const keys = (value, allowed, where) => { for (const key of Object.keys(value)) need(allowed.includes(key), `${where}: unknown field "${key}"`); };
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return ['The file has to hold one JSON object'];
  const { id, version, port, name, about, help, author, source, license, access, platforms } = entry;
  keys(entry, ['id', 'version', 'port', 'name', 'about', 'help', 'author', 'source', 'license', 'access', 'platforms'], 'entry');
  need(/^[a-z0-9][a-z0-9-]{0,31}$/.test(id), 'id: 1 to 32 of a-z, 0-9 and -, not starting with -');
  need(file === `${id}.json`, `file name: has to be ${id}.json`);
  // Release tags are <id>-v<version>, so no id may look like the start of another one's tag.
  need(!official.some((own) => id === own || String(id).startsWith(own + '-')) && !/^(remoteapp|v\d|plugins$)|-v\d/.test(id), 'id: reserved, choose another one');
  need(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version), 'version: has to look like 1.2.3');
  need(Number.isInteger(port) && port >= FIRST_PORT && port <= LAST_PORT, `port: ${FIRST_PORT} to ${LAST_PORT}`);
  const same = others.find((other) => other.id !== id && other.port === port);
  need(!same, `port: ${port} belongs to ${same?.id}`);
  for (const [field, value, max] of [['name', name, 24], ['about', about, 200]]) {
    need(text(value?.zh, max) && text(value?.en, max), `${field}: zh and en, up to ${max} characters each`);
  }
  need(!/remoteapp/i.test(`${name?.zh} ${name?.en} ${author}`), 'name, author: must not contain "RemoteApp", which reads as if it were official');
  need(https(help), 'help: https address of the instructions');
  need(https(source), 'source: https address of the source code');
  need(text(author, 40), 'author: up to 40 characters');
  need(text(license, 60), 'license: SPDX name such as MIT');
  need(Array.isArray(access) && new Set(access).size === access.length && access.every((key) => Object.hasOwn(PLUGIN_ACCESS, key)), `access: a list of ${Object.keys(PLUGIN_ACCESS).join(', ')}, empty when it uses none`);
  need(platforms && Object.keys(platforms).length, 'platforms: at least one');
  const names = new Set();
  for (const [platform, build] of Object.entries(platforms || {})) {
    if (!Object.hasOwn(PLATFORMS, platform) || !build) { wrong.push(`platforms: unknown "${platform}", use ${Object.keys(PLATFORMS).join(', ')}`); continue; }
    keys(build, ['url', 'sha256', 'size', 'run'], platform);
    if (https(build.url)) {
      const pack = packageName(build.url);
      need(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(pack) && pack.endsWith(PLATFORMS[platform]), `${platform}: the package has to be a ${PLATFORMS[platform]} with a plain name`);
      need(!names.has(pack), `${platform}: every package needs a name of its own`);
      names.add(pack);
    } else wrong.push(`${platform}: url has to be an https address`);
    need(/^[0-9a-f]{64}$/.test(build.sha256), `${platform}: sha256 in lower case`);
    need(Number.isInteger(build.size) && build.size > 0 && build.size <= MAX_SIZE, `${platform}: size in bytes, up to 300 MB`);
    const { run } = build;
    need(Array.isArray(run) && run.length >= 1 && run.length <= 8 && run.every((part) => text(part, 200)) && relative(run[0]) && /^[^/]+\/./.test(run[0]), `${platform}: run is a list of 1 to 8 texts, the first one the program in the folder of the package, such as example/example`);
  }
  return wrong;
}

/** The package has to be exactly what the entry says, hold the program, and stay inside its folder. */
export function checkPackage(file, platform, { sha256, size, run }) {
  const data = readFileSync(file);
  if (data.length !== size) return [`${platform}: size is ${data.length}, not ${size}`];
  const hash = createHash('sha256').update(data).digest('hex');
  if (hash !== sha256) return [`${platform}: sha256 is ${hash}`];
  const [tool, args] = file.endsWith('.zip') ? ['unzip', ['-Z1', file]] : ['tar', ['-tzf', file]];
  const names = execFileSync(tool, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n').filter(Boolean).map((name) => name.replace(/^\.\//, ''));
  const wrong = names.filter((name) => name && !relative(name)).map((name) => `${platform}: unsafe path ${JSON.stringify(name)}`);
  if (names.includes('plugin.json')) wrong.push(`${platform}: plugin.json at the top is written by RemoteApp`);
  if (!names.some((name) => name === run[0] || name.startsWith(run[0] + '/'))) wrong.push(`${platform}: ${run[0]} is not in the package`);
  return wrong;
}

export async function download({ url, size }, target) {
  const reply = await fetch(url, { signal: AbortSignal.timeout(600000) });
  if (!reply.ok || !reply.url.startsWith('https:')) throw new Error(`${url}: HTTP ${reply.status}`);
  let seen = 0;
  await pipeline(Readable.fromWeb(reply.body), async function* (parts) {
    for await (const part of parts) {
      if ((seen += part.length) > size) throw new Error(`${url}: larger than ${size} bytes`);
      yield part;
    }
  }, createWriteStream(target));
}

/** Asks like a browser would, with any Host and Origin. */
function ask(origin, path, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const { hostname, port } = new URL(origin);
    const req = request({ hostname, port, path, method, headers, agent: false, timeout: 20000 }, (reply) => {
      let body = '';
      reply.setEncoding('utf8').on('data', (part) => { body += part; }).on('end', () => resolve({ status: reply.statusCode, headers: reply.headers, body })).on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('No answer'))).on('error', reject).end();
  });
}
const answers = (host, port) => new Promise((resolve) => {
  const socket = connect({ host, port, timeout: 2000 }, () => { socket.destroy(); resolve(true); });
  socket.on('error', () => resolve(false)).on('timeout', () => { socket.destroy(); resolve(false); });
});
const json = (body) => { try { return JSON.parse(body); } catch { return null; } };

/** Plays the RemoteApp window, another website and another computer against a running plugin. */
export async function checkRunning(origin, stop = false) {
  const results = [];
  const note = (ok, text) => results.push({ ok: Boolean(ok), text });
  const window = 'http://127.0.0.1:17591';
  const card = '/remoteapp-plugin.json';
  const reply = await ask(origin, card, { headers: { Origin: window } });
  const data = json(reply.body);
  const plugin = readPlugin(data, origin);
  note(reply.status === 200 && plugin, 'the card is complete');
  if (!plugin) return results;
  note(/^[a-z0-9][a-z0-9-]{0,31}$/.test(plugin.id), 'the id has the right form');
  note(['zh', 'en'].every((key) => data.name[key].length <= 12), 'the button names are at most 12 characters');
  note(!data.open.includes('?'), '`open` has no ? of its own');
  note(plugin.os.length && plugin.os.every((os) => ['macos', 'windows', 'linux'].includes(os)), '`os` lists macos, windows or linux');
  note(reply.headers['access-control-allow-origin'] === window, 'the RemoteApp window may read the card');
  const site = { Origin: 'https://example.com', 'Sec-Fetch-Site': 'cross-site' };
  const foreign = await ask(origin, card, { headers: site });
  note(!['*', site.Origin].includes(foreign.headers['access-control-allow-origin']), 'other websites may not read the card');
  note((await ask(origin, card, { headers: { Host: 'example.com' } })).status >= 400, 'a wrong Host is refused');
  const refused = await ask(origin, '/remoteapp-plugin/stop?force', { method: 'POST', headers: site });
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const { port } = new URL(origin);
  const alive = await answers('127.0.0.1', port);
  note(refused.status >= 400 && alive, 'other websites cannot stop it');
  if (!alive) return results;
  for (const [field, path] of [['open', data.open], ['help', data.help]]) {
    const page = await ask(origin, path.split('#')[0]);
    note(page.status === 200 && /html/.test(page.headers['content-type']), `\`${field}\` shows a page`);
    if (field === 'open') note(/frame-ancestors 'none'/.test(page.headers['content-security-policy']) || /deny/i.test(page.headers['x-frame-options']), 'other websites cannot show it in a frame');
  }
  const outside = Object.values(networkInterfaces()).flat().filter((item) => !item.internal && item.family === 'IPv4');
  const open = await Promise.all(outside.map((item) => answers(item.address, port)));
  note(!open.includes(true), 'other computers cannot reach it');
  if (stop) {
    const ended = await ask(origin, '/remoteapp-plugin/stop', { method: 'POST', headers: { Origin: window } });
    const answer = json(ended.body);
    note(ended.headers['access-control-allow-origin'] === window && (answer?.stopping === true || answer?.busy === true), 'the RemoteApp window may ask it to stop');
    if (answer?.stopping) {
      let gone = false;
      for (let i = 0; i < 40 && !gone; i++) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        gone = !(await answers('127.0.0.1', port));
      }
      note(gone, 'it has ended within 10 seconds');
    }
  }
  return results;
}

async function main([what, target, ...rest]) {
  if (what === 'running') {
    const flags = [target, ...rest];
    const origin = flags.find((item) => item?.startsWith('http://')) || 'http://127.0.0.1:4179';
    const results = await checkRunning(new URL(origin).origin, flags.includes('--stop'));
    for (const { ok, text } of results) console.log(`${ok ? 'ok  ' : 'FAIL'}  ${text}`);
    return results.every((item) => item.ok);
  }
  if (what === 'entry' && target) {
    const entry = JSON.parse(readFileSync(target, 'utf8'));
    const wrong = checkEntry(basename(target), entry, communityEntries().map((item) => item.entry));
    const at = rest.indexOf('--download');
    if (at >= 0 && !wrong.length) {
      const folder = rest[at + 1];
      mkdirSync(folder, { recursive: true });
      for (const [platform, build] of Object.entries(entry.platforms)) {
        const file = join(folder, packageName(build.url));
        await download(build, file);
        wrong.push(...checkPackage(file, platform, build));
      }
    }
    console.log(wrong.length ? wrong.map((text) => `FAIL  ${text}`).join('\n') : `ok    ${entry.id} ${entry.version}`);
    return !wrong.length;
  }
  console.error('usage: check-plugin.mjs running [http://127.0.0.1:<port>] [--stop]\n       check-plugin.mjs entry <plugins/community/<id>.json> [--download <folder>]');
  return false;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then((ok) => { process.exitCode = ok ? 0 : 1; }, (error) => { console.error(`FAIL  ${error.cause?.message || error.message}`); process.exitCode = 1; });
}
