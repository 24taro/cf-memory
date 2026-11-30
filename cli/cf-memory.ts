#!/usr/bin/env node
// cf-memory CLI — the third door over the same store. Thin wrapper over the REST
// API. Run: `node --experimental-strip-types cli/cf-memory.ts <cmd> …`
import type { Dirent } from "node:fs";
import { closeSync, constants, fstatSync, openSync, readFileSync, readSync, writeFileSync, mkdirSync, readdirSync, existsSync, chmodSync, renameSync, rmSync, statSync, lstatSync, realpathSync, readlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { responseText } from "../cf-memory-agent/scripts/bounded.mjs";

interface Config {
  url: string;
  key: string;
  handle: string;
}

const CONFIG_DIR = join(homedir(), ".cf-memory");
const CONFIG_PATH = join(CONFIG_DIR, "config.json");
const DEFAULT_URL = "http://localhost:8787";
const MAX_REQUEST_BYTES = 8 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 64 * 1024 * 1024;
const MAX_ERROR_BYTES = 64 * 1024;

function sameOrigin(left: string, right: string): boolean {
  try {
    const origin = new URL(left).origin;
    return origin !== "null" && origin === new URL(right).origin;
  } catch { return false; }
}

function validateServer(value: string, authenticated: boolean): void {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("provide a valid server URL"); }
  if (url.username || url.password || url.search || url.hash || !["http:", "https:"].includes(url.protocol)) {
    throw new Error("provide an HTTP or HTTPS server URL without embedded credentials, a query, or a fragment");
  }
  if (authenticated && url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("a server using an API token must use HTTPS or a loopback address");
  }
}

// An older CLI wrote config.json under the umask (0644 in a 0755 directory) and
// such an install may never run `login` again, so every command that loads the
// config tightens what is already there. Best effort: errors are ignored, and
// nothing is touched while there is no config file.
function tightenConfigModes(): void {
  if (process.platform === "win32") return;
  try {
    const file = statSync(CONFIG_PATH);
    if (!file.isFile()) return;
    if (file.mode & 0o077) chmodSync(CONFIG_PATH, 0o600);
    if (statSync(CONFIG_DIR).mode & 0o077) chmodSync(CONFIG_DIR, 0o700);
  } catch {
    /* no config yet, or not ours to chmod */
  }
}

function loadConfig(): Config {
  tightenConfigModes();
  let file: Partial<Config> = {};
  try {
    file = JSON.parse(readFileSync(CONFIG_PATH, "utf8")) as Partial<Config>;
  } catch {
    file = {};
  }
  return {
    url: file.url ?? DEFAULT_URL,
    key: file.key ?? "",
    handle: file.handle ?? "owner",
  };
}

function saveConfig(cfg: Config): void {
  // The file holds the Bearer key: owner-only regardless of umask, like the
  // cf-memory-agent plugin's state under the same directory (0700 dir, 0600 file).
  mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  try {
    chmodSync(CONFIG_DIR, 0o700); // tighten a directory an older CLI created 0755
  } catch {
    /* not ours to chmod — the 0600 file below is what protects the key */
  }
  // Write a fresh 0600 file and rename it over the old one, so an existing
  // over-permissive config.json is replaced rather than rewritten in place.
  // A symlinked config.json (dotfiles manager) is written through: the fresh
  // file replaces the link's target, beside it, and the link itself stays. The
  // target's directory is not ours to chmod.
  let destination = CONFIG_PATH;
  try {
    if (lstatSync(CONFIG_PATH).isSymbolicLink()) {
      try {
        destination = realpathSync(CONFIG_PATH);
      } catch {
        destination = resolve(CONFIG_DIR, readlinkSync(CONFIG_PATH)); // dangling link: create its target
      }
    }
  } catch {
    /* no config.json yet */
  }
  const temporary = `${destination}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(cfg, null, 2), { mode: 0o600, flag: "wx" });
    chmodSync(temporary, 0o600);
    renameSync(temporary, destination);
  } catch (e) {
    rmSync(temporary, { force: true });
    // A link target in a directory where no file can be created (read-only
    // dotfiles checkout): write through the link in place, as the CLI always did.
    if (destination === CONFIG_PATH) throw e;
    writeFileSync(destination, JSON.stringify(cfg, null, 2), { mode: 0o600 });
    try {
      chmodSync(destination, 0o600);
    } catch {
      /* not ours to chmod */
    }
  }
}

function parseFlags(args: string[]): { _: string[]; flags: Record<string, string> } {
  const _: string[] = [];
  const flags: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith("--")) {
      const key = args[i].slice(2);
      const next = args[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else flags[key] = "true";
    } else _.push(args[i]);
  }
  return { _, flags };
}

// #117 project-scope derivation. The current project = the git origin URL
// (stable across clones/branches/checkouts); falls back to the working directory
// when there's no repo. Sent RAW — the server normalizes it. Never throws (git
// absent / not a repo → cwd).
function resolveScope(): string {
  try {
    const origin = execSync("git remote get-url origin", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    if (origin) return origin;
  } catch {
    /* not a git repo, or git absent — fall through to cwd */
  }
  return process.cwd();
}

// WRITE side: the project scope to STAMP on a note/skill row. `--global` omits it
// (a new row then defaults to 'global' server-side; an edit keeps its scope);
// `--scope <v>` overrides the git-derived default.
function writeScope(flags: Record<string, string>): string | undefined {
  if (flags.global) return undefined;
  if (flags.scope) return flags.scope;
  return resolveScope();
}

// READ side: the current-project CONTEXT that filters results to scope ∈
// {context,'global'}. `--global` omits it (cross-scope query); `--context <v>`
// overrides the git-derived default. (Note: on `search`, `--scope` stays the
// CORPUS notes|skills|all — a distinct axis — so reads use `--context` here.)
function readContext(flags: Record<string, string>): string | undefined {
  if (flags.global) return undefined;
  if (flags.context) return flags.context;
  return resolveScope();
}

async function api(cfg: Config, method: string, path: string, body?: unknown): Promise<any> {
  validateServer(cfg.url, Boolean(cfg.key));
  const requestBody = body === undefined ? undefined : JSON.stringify(body);
  if (requestBody !== undefined && Buffer.byteLength(requestBody) > MAX_REQUEST_BYTES) {
    throw new Error("request exceeds the 8 MiB body limit");
  }
  let res: Response;
  try {
    res = await fetch(cfg.url.replace(/\/+$/, "") + path, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
      headers: { "content-type": "application/json", ...(cfg.key ? { authorization: `Bearer ${cfg.key}` } : {}) },
      body: requestBody,
    });
  } catch (e) {
    const next = process.env.CF_MEMORY_NPM_CONNECTION ? "run cf-memory connect --url URL to change the saved Worker" : "set CF_MEMORY_URL=<url> or run cf-memory login --url <url> to change the target";
    throw new Error(`could not reach ${cfg.url} (${path}): ${e instanceof Error ? e.message : e} — ${next}.`);
  }
  let text: string;
  try {
    text = await responseText(res, res.ok ? MAX_RESPONSE_BYTES : MAX_ERROR_BYTES);
  } catch (e) {
    throw new Error(`could not read the response for ${path}: ${e instanceof Error ? e.message : "response unavailable"}`);
  }
  let json: any;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    const hint =
      res.status === 401
        ? process.env.CF_MEMORY_NPM_CONNECTION
          ? " — reconnect with cf-memory connect --url URL --token-file PATH using the current Worker token."
          : " — no valid API token. Pass your instance's token on standard input to `login --key-stdin`."
        : res.status === 403
          ? " — your key lacks a scope this command needs (the error above names it: notes:write to write; commands that look a note up first, such as `note rm`, also need notes:read); use a key with that scope or self-host."
          : "";
    throw new Error(`${res.status} ${path}: ${JSON.stringify(json)}${hint}`);
  }
  return json;
}

// The frontmatter `pull` writes, in one of two forms:
//   - every value bare (`title: Design: API v2`) — the form the old `pull` wrote
//     and the server's `.md` twin uses for plain values;
//   - marked with FM_JSON_MARKER as its first line, when at least one value had
//     to be written as a JSON string to stay on its line and survive the read.
// Only a marked block has its double-quoted values JSON-decoded on `push`. The
// old `pull` wrote titles raw and never wrote the marker, so an unmarked
// `title: "C:\new\temp"` (old pull, or hand-written) keeps its backslashes.
const FM_JSON_KEY = "cf-memory-frontmatter";
const FM_JSON_MARKER = `${FM_JSON_KEY}: json`;

// One frontmatter value on ONE line. Titles and stages come from the server (a
// shared note's title is another member's text), so a value that could add or
// close frontmatter lines — line breaks, control characters — or that the
// lenient read below would alter (edge whitespace, an edge quote, empty) is
// written as a JSON string; everything else stays bare.
function frontmatterValue(value: unknown): { text: string; json: boolean } {
  const v = typeof value === "string" ? value : String(value);
  const bare = v !== "" && v === v.trim() && !/^["']|["']$/.test(v) && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(v);
  if (bare) return { text: v, json: false };
  // JSON.stringify leaves C1 controls and U+2028/U+2029 raw; escape them too so the value stays on its line.
  return { text: JSON.stringify(v).replace(/[\u007f-\u009f\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`), json: true };
}

function frontmatterBlock(fields: Record<string, unknown>): string {
  const values = Object.entries(fields).map(([k, v]) => [k, frontmatterValue(v)] as const);
  const lines = values.map(([k, v]) => `${k}: ${v.text}`);
  if (values.some(([, v]) => v.json)) lines.unshift(FM_JSON_MARKER);
  return `---\n${lines.join("\n")}\n---\n\n`;
}

// The lenient read (hand-written files, the old `pull`, the server's twin):
// surrounding quotes are dropped only when both ends carry the same quote
// character, as the server's own reader does; nothing is unescaped.
function lenientFrontmatterValue(raw: string): string {
  const quoted = raw.length >= 2 && (raw[0] === '"' || raw[0] === "'") && raw[raw.length - 1] === raw[0];
  return quoted ? raw.slice(1, -1) : raw;
}

// Inverse of frontmatterValue inside a marked block: a JSON string is decoded,
// anything else (a bare value, a quoted value that is not JSON) is read leniently.
function parseFrontmatterValue(raw: string, json: boolean): string {
  if (json && raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
    try {
      const v: unknown = JSON.parse(raw);
      if (typeof v === "string") return v;
    } catch {
      /* not a JSON string (e.g. "C:\path") — fall through to the lenient read */
    }
  }
  return lenientFrontmatterValue(raw);
}

// A server-supplied relative path (note slug, skill slug, bundle file path)
// Resolve a server-supplied name lexically. The filesystem checks below also
// verify each existing component before opening or replacing a file.
// `flat` additionally requires a direct child (a single path segment).
function confinedPath(base: string, rel: unknown, what: string, flat = false): string {
  const root = resolve(base);
  const unsafe = () => new Error(`unsafe ${what} from server: ${JSON.stringify(rel)} — refusing to write outside ${root}`);
  if (typeof rel !== "string" || !rel || /[\u0000\\]/.test(rel) || isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) throw unsafe();
  const target = resolve(root, rel);
  const within = relative(root, target);
  if (!within || within === ".." || within.startsWith(`..${sep}`) || isAbsolute(within)) throw unsafe();
  if (flat && dirname(target) !== root) throw unsafe();
  return target;
}

function checkDirectories(root: string, directory: string, create: boolean): void {
  let current = root;
  for (const component of relative(root, directory).split(sep).filter(Boolean)) {
    current = join(current, component);
    if (!lstatSync(current, { throwIfNoEntry: false })) {
      if (!create) return;
      try { mkdirSync(current, { mode: 0o700 }); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
    if (!lstatSync(current).isDirectory()) throw new Error(`expected a real directory: ${current}`);
  }
}

function transferRoot(dir: string, create: boolean): string {
  const absolute = resolve(dir);
  const cwd = realpathSync(process.cwd());
  const fromCwd = relative(cwd, absolute);
  if (!isAbsolute(fromCwd) && fromCwd !== ".." && !fromCwd.startsWith(`..${sep}`)) {
    checkDirectories(cwd, absolute, create);
    return absolute;
  }
  // The operator chose a destination outside this checkout. Resolve its
  // parent so ordinary system aliases such as macOS /tmp keep working.
  const parent = dirname(absolute);
  if (create) mkdirSync(parent, { recursive: true, mode: 0o700 });
  const anchor = realpathSync(parent);
  const target = join(anchor, relative(parent, absolute));
  checkDirectories(anchor, target, create);
  return target;
}

function checkOutputFile(root: string, target: string, createParents = false) {
  checkDirectories(root, dirname(target), createParents);
  const existing = lstatSync(target, { throwIfNoEntry: false });
  if (existing && !existing.isFile()) throw new Error(`expected a regular output file: ${target}`);
  return existing;
}

function writeTransferFile(root: string, target: string, contents: string): void {
  const existing = checkOutputFile(root, target, true);
  const temporary = join(dirname(target), `.cf-memory-${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, contents, { flag: "wx", mode: existing ? existing.mode & 0o777 : 0o600 });
    if (existing) chmodSync(temporary, existing.mode & 0o777);
    // Rename replaces the directory entry instead of writing through a link.
    renameSync(temporary, target);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function readTransferFile(root: string, target: string): string {
  if (!checkOutputFile(root, target)) throw new Error(`file disappeared: ${target}`);
  return readMarkdownFile(target, true);
}

function readMarkdownFile(target: string, noFollow = false): string {
  const file = openSync(target, constants.O_RDONLY | constants.O_NONBLOCK | (noFollow ? constants.O_NOFOLLOW : 0));
  try {
    const stat = fstatSync(file);
    if (!stat.isFile()) throw new Error(`expected a regular input file: ${target}`);
    if (stat.size > MAX_REQUEST_BYTES) throw new Error(`input exceeds the 8 MiB file limit: ${target}`);
    const contents = Buffer.alloc(stat.size + 1);
    let read = 0;
    while (read < contents.length) {
      const count = readSync(file, contents, read, contents.length - read, read);
      if (!count) break;
      read += count;
    }
    if (read !== stat.size) throw new Error(`input file size changed while reading: ${target}`);
    return contents.toString("utf8", 0, read);
  } finally {
    closeSync(file);
  }
}

// Minimal leading `---` frontmatter split, matching the `.md` twin the server
// renders (title/stage). Lets `pull` → `push` round-trip losslessly.
// The JSON marker may sit on any line of the block; it never comes from a value,
// because a value `pull` writes cannot contain a line break.
function splitFrontmatter(md: string): { data: Record<string, string>; body: string } {
  const m = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n?/.exec(md);
  if (!m) return { data: {}, body: md };
  const raw: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_.-]+):[ \t]*(.*)$/.exec(line);
    if (kv) raw[kv[1]] = kv[2].trim();
  }
  const json = raw[FM_JSON_KEY] !== undefined && lenientFrontmatterValue(raw[FM_JSON_KEY]) === "json";
  const data: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) data[k] = parseFrontmatterValue(v, json);
  return { data, body: md.slice(m[0].length).replace(/^\r?\n/, "") };
}

// A memory write answers with the block, or — for a key without notes:read —
// with its label, length and limit only (the text is withheld).
function blockLength(block: { value?: string; length?: number }): number | string {
  return block.length ?? block.value?.length ?? "?";
}

async function readStdin(maxBytes = MAX_REQUEST_BYTES): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > maxBytes) throw new Error(`standard input exceeds the ${maxBytes} byte limit`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size).toString("utf8");
}

const usage = `cf-memory memory commands\n  cf-memory login [--url <u>] [--key-stdin] [--handle <h>]  (token from stdin)
  cf-memory whoami                         show identity + scopes + token status
  cf-memory note new <slug> [--title t] [--tags a,b] [--scope s|--global]   (body from stdin)
  cf-memory note get <slug>
  cf-memory note rm <slug>
  cf-memory note ls [--tag t] [--limit n]
  cf-memory search <query> [--scope notes|skills|all] [--context c|--global]
  cf-memory recall <query> [--budget n] [--context c|--global]
  cf-memory links <slug>
  cf-memory mem ls | mem set <label> <value> | mem append <label> <value> | mem replace <label> <find> <replace>
  cf-memory skill new <slug> --desc <d> [--scope s|--global]    (instructions from stdin)
  cf-memory skill ls | skill get <slug> | skill push <SKILL.md> | skill rm <slug>
  cf-memory skill install <handle>/<slug> [--dir .claude/skills]
  cf-memory audit [--limit n]              owner-only who/when/what log (admin)
  cf-memory push [dir] [--namespaces]       upload Markdown files from dir (default: current directory)
  cf-memory pull [dir]                      copy up to 200 visible notes to dir (default: garden)`;

async function main() {
  // Two-word verbs take a sub-command; everything else is a one-word verb whose
  // first positional must NOT be swallowed into the dispatch key.
  const argv = process.argv.slice(2);
  if (!argv.length || argv[0] === "help" || argv.includes("--help") || argv.includes("-h")) {
    tightenConfigModes(); // Preserve owner-only permissions on existing legacy credentials.
    console.log(usage);
    return;
  }
  const cmd = argv[0];
  const TWO_WORD = new Set(["note", "mem", "skill", "keys"]);
  const isTwo = TWO_WORD.has(cmd);
  const key = isTwo ? `${cmd} ${argv[1] ?? ""}`.trim() : cmd;
  const { _, flags } = parseFlags(isTwo ? argv.slice(2) : argv.slice(1));
  const saved = loadConfig();
  const url = process.env.CF_MEMORY_URL ?? saved.url;
  const keySource = process.env.CF_MEMORY_KEY === undefined ? saved.url : url;
  const availableKey = process.env.CF_MEMORY_KEY ?? saved.key;
  if (cmd && cmd !== "login" && cmd !== "--help" && cmd !== "-h" && availableKey && !sameOrigin(url, keySource)) {
    throw new Error("set both CF_MEMORY_URL and CF_MEMORY_KEY to use another server");
  }
  const cfg = {
    url,
    key: sameOrigin(url, keySource) ? availableKey : "",
    handle: process.env.CF_MEMORY_HANDLE ?? saved.handle,
  };

  switch (key) {
    case "login": {
      if (Object.hasOwn(flags, "key") || argv.some(arg => arg.startsWith("--key="))) {
        throw new Error("pass the API token on standard input with `login --key-stdin`");
      }
      const keyInput = argv.indexOf("--key-stdin");
      if (argv.some(arg => arg.startsWith("--key-stdin=")) ||
          (keyInput >= 0 && argv[keyInput + 1] && !argv[keyInput + 1].startsWith("--"))) {
        throw new Error("--key-stdin takes no argument");
      }
      const target = flags.url ?? cfg.url;
      if (keyInput >= 0) {
        const key = (await readStdin(8192)).trim();
        if (!key || /[\s\x00-\x1f\x7f]/.test(key)) throw new Error("--key-stdin requires a single API token on standard input");
        cfg.key = key;
      } else if ((availableKey && !sameOrigin(target, keySource)) || (!availableKey && saved.key && !sameOrigin(target, saved.url))) {
        throw new Error("changing the server requires its API token on standard input with `login --key-stdin`");
      }
      validateServer(target, Boolean(cfg.key));
      cfg.url = target;
      cfg.handle = flags.handle ?? process.env.CF_MEMORY_HANDLE ?? (sameOrigin(target, saved.url) ? saved.handle : "owner");
      saveConfig(cfg);
      console.log(`Saved ${CONFIG_PATH} → ${cfg.url} (@${cfg.handle})`);
      if (cfg.key) {
        // Best-effort: verify the saved key against the target so a dead key at a
        // live URL surfaces now rather than at first write. Non-fatal so offline
        // login still works.
        try {
          const r = await api(cfg, "GET", "/api/v1/whoami");
          if (r.token_status !== "active") console.error(`warning: key not active against ${cfg.url} (token_status=${r.token_status}); protected operations require a valid token`);
        } catch {
          /* offline: keep login usable without network */
        }
      }
      break;
    }
    case "whoami": {
      const r = await api(cfg, "GET", "/api/v1/whoami");
      console.log(`@${r.handle} (${r.actor}) scopes=[${r.scopes.join(",")}] token=${r.token_status}`);
      if (r.token_status !== "active") console.error(`warning: token not active against ${cfg.url} (token_status=${r.token_status}); protected operations require a valid token`);
      break;
    }
    case "note new":
    case "note edit": {
      const slug = _[0];
      if (!slug) throw new Error("usage: cf-memory note new <slug> [--title t] [--tags a,b]");
      const body_md = (await readStdin()) || flags.body || "";
      const out = await api(cfg, "POST", "/api/v1/notes", {
        slug,
        title: flags.title ?? slug,
        body_md,
        tags: flags.tags ? flags.tags.split(",").map((t) => t.trim()) : undefined,
        scope: writeScope(flags),
      });
      console.log(`${out.created ? "created" : "updated"} @${cfg.handle}/n/${out.slug}`);
      break;
    }
    case "note rm": {
      const slug = _[0];
      if (!slug) throw new Error("usage: cf-memory note rm <slug>");
      // Resolve slug → id (DELETE is by id), then soft-delete.
      const note = await api(cfg, "GET", `/api/v1/@${cfg.handle}/n/${encodeURIComponent(slug)}`);
      const r = await api(cfg, "DELETE", `/api/v1/notes/${note.id}`);
      console.log(r.deleted ? `deleted ${slug}` : `no change (already deleted or not found): ${slug}`);
      break;
    }
    case "note get":
    case "note cat": {
      const slug = _[0];
      const note = await api(cfg, "GET", `/api/v1/@${cfg.handle}/n/${encodeURIComponent(slug)}`);
      console.log(note.body_md ?? JSON.stringify(note));
      break;
    }
    case "note ls": {
      const r = await api(cfg, "GET", `/api/v1/notes?limit=${flags.limit ?? "50"}${flags.tag ? `&tag=${flags.tag}` : ""}`);
      for (const n of r.notes) console.log(`${n.slug}\t${n.title}`);
      if (!r.notes.length) console.error("(no visible notes)");
      break;
    }
    case "search": {
      const q = _.join(" ");
      const mode = flags.semantic ? "semantic" : flags.keyword ? "keyword" : "hybrid";
      const scope = flags.scope ?? "all"; // corpus: notes|skills|all (distinct from project context)
      const context = readContext(flags); // #117 project scope filter (auto git origin; --global/--context override)
      const ctxParam = context ? `&context=${encodeURIComponent(context)}` : "";
      const r = await api(cfg, "GET", `/api/v1/search?q=${encodeURIComponent(q)}&mode=${mode}&scope=${scope}${ctxParam}`);
      for (const h of r.hits) console.log(`${h.score.toFixed(3)}\t[${h.type}|${h.via.join(",")}]\t${h.slug}\t${h.title}`);
      if (!r.hits.length) console.error("(no matches)");
      break;
    }
    case "recall": {
      const q = _.join(" ");
      const r = await api(cfg, "POST", "/api/v1/recall", { query: q, budget: flags.budget ? Number(flags.budget) : undefined, context: readContext(flags) });
      console.log(r.text);
      console.error(`\n[${r.used}/${r.budget} tokens, ${r.included.length} items, ${r.truncated} truncated]`);
      break;
    }
    case "links": {
      const slug = _[0];
      const note = await api(cfg, "GET", `/api/v1/@${cfg.handle}/n/${encodeURIComponent(slug)}`);
      const links = await api(cfg, "GET", `/api/v1/notes/${note.id}/links`);
      const back = await api(cfg, "GET", `/api/v1/notes/${note.id}/backlinks`);
      console.log("→ outgoing:");
      for (const l of links.links) console.log(`   ${l.resolved ? "•" : "○"} ${l.target_slug}`);
      console.log("← backlinks:");
      for (const b of back.backlinks) console.log(`   • ${b.slug}  ${b.title}`);
      break;
    }
    case "mem ls": {
      const r = await api(cfg, "GET", "/api/v1/memory/blocks");
      for (const b of r.blocks) console.log(`[${b.label}] (${b.value.length}${b.char_limit ? "/" + b.char_limit : ""})\n${b.value}\n`);
      if (!r.blocks.length) console.error("(no memory blocks — owner key required to read core memory)");
      break;
    }
    case "mem set":
    case "mem append": {
      const label = _[0];
      const value = _.slice(1).join(" ") || (await readStdin());
      const op = key === "mem append" ? "append" : "set";
      const r = await api(cfg, "PATCH", `/api/v1/memory/blocks/${encodeURIComponent(label)}`, { op, value, char_limit: flags.limit ? Number(flags.limit) : undefined });
      console.log(`block [${label}] = ${blockLength(r.block)} chars`);
      break;
    }
    case "mem replace": {
      const label = _[0];
      const find = _[1];
      const replace = _[2];
      if (!label || find === undefined || replace === undefined) throw new Error("usage: cf-memory mem replace <label> <find> <replace>");
      // memory_replace parity: value=replacement, replace=find target (no match = no-op).
      const r = await api(cfg, "PATCH", `/api/v1/memory/blocks/${encodeURIComponent(label)}`, { op: "replace", value: replace, replace: find });
      console.log(`block [${label}] = ${blockLength(r.block)} chars`);
      break;
    }
    case "skill new":
    case "skill edit": {
      const slug = _[0];
      if (!slug) throw new Error("usage: cf-memory skill new <slug> --desc <d> [--name n]  (instructions from stdin)");
      const instructions = (await readStdin()) || flags.instructions || "";
      const out = await api(cfg, "POST", "/api/v1/skills", { slug, name: flags.name ?? slug, description: flags.desc ?? "", instructions, scope: writeScope(flags) });
      console.log(`${out.created ? "created" : "updated"} skill @${cfg.handle}/skills/${out.slug} v${out.version}`);
      break;
    }
    case "skill ls": {
      const r = await api(cfg, "GET", "/api/v1/skills");
      for (const s of r.skills) console.log(`${s.slug}\tv${s.version}\t${s.name} — ${s.description}`);
      break;
    }
    case "skill rm": {
      const slug = _[0];
      if (!slug) throw new Error("usage: cf-memory skill rm <slug>");
      const r = await api(cfg, "DELETE", `/api/v1/skills/${encodeURIComponent(slug)}`);
      console.log(r.deleted ? `deleted ${slug}` : `no change (already deleted or not found): ${slug}`);
      break;
    }
    case "skill get":
    case "skill cat": {
      const s = await api(cfg, "GET", `/api/v1/@${cfg.handle}/skills/${encodeURIComponent(_[0])}`);
      console.log(s.skill_md ?? JSON.stringify(s));
      break;
    }
    case "skill install": {
      const ref = _[0] ?? "";
      let h = cfg.handle;
      let slug = ref;
      if (ref.includes("/")) {
        const i = ref.indexOf("/");
        h = ref.slice(0, i).replace(/^@/, "");
        slug = ref.slice(i + 1);
      }
      const r = await api(cfg, "GET", `/api/v1/@${h}/skills/${encodeURIComponent(slug)}/install`);
      // The bundle's slug and file paths are the server's (and the skill author's)
      // text: resolve every one inside the skills dir BEFORE writing anything.
      const root = transferRoot(flags.dir ?? join(".claude", "skills"), true);
      const dir = confinedPath(root, r.bundle.slug, "skill slug", true);
      const targets: string[] = r.bundle.files.map((f: { path: unknown }) => confinedPath(dir, f.path, "bundle file path"));
      for (const target of targets) checkOutputFile(root, target);
      checkDirectories(root, dir, true);
      let skipped = 0;
      r.bundle.files.forEach((f: { content?: unknown }, i: number) => {
        if (typeof f.content !== "string") return void skipped++; // url-only entry (large/binary bundle file): CLI fetch-materialization is a deferred follow-up
        writeTransferFile(root, targets[i], f.content);
      });
      console.log(`installed ${r.bundle.name} v${r.bundle.version} → ${dir}/${skipped ? ` (${skipped} large/binary file(s) not materialized — fetch each via its url)` : ""}`);
      break;
    }
    case "skill push": {
      const file = _[0];
      if (!file) throw new Error("usage: cf-memory skill push <path-to-SKILL.md> [--slug s]");
      const skill_md = readMarkdownFile(file);
      const out = await api(cfg, "POST", "/api/v1/skills", { slug: flags.slug, skill_md, scope: writeScope(flags) });
      console.log(`pushed skill ${out.slug} v${out.version}`);
      break;
    }
    case "audit": {
      const r = await api(cfg, "GET", `/api/v1/audit?limit=${flags.limit ?? "100"}`);
      for (const e of r.events) console.log(`${new Date(e.created_at).toISOString()}\t${e.actor}${e.actor_ref ? `:${e.actor_ref}` : ""}\t${e.verb}\t${e.target_kind}/${e.target_id}\t${e.summary ?? ""}`);
      if (!r.events.length) console.error("(no events — admin key required)");
      break;
    }
    case "push": {
      const dir = transferRoot(_[0] ?? ".", false);
      // Top-level `<dir>/<leaf>.md` only, as before. `--namespaces` also sends one
      // namespace level, `<dir>/<ns>/<leaf>.md` (what `pull` writes for an ns/leaf
      // slug): opt-in, because a directory's sub-folders are often not notes at all.
      // Dot-directories, node_modules, symlinked directories and anything deeper are
      // never descended into; a sub-folder that cannot be listed is skipped.
      const files: string[] = [];
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.isFile()) {
          if (e.name.endsWith(".md")) files.push(e.name);
        } else if (e.isDirectory() && flags.namespaces && !e.name.startsWith(".") && e.name !== "node_modules") {
          let leaves: Dirent[];
          try {
            leaves = readdirSync(join(dir, e.name), { withFileTypes: true });
          } catch {
            console.error(`skipped ${e.name}/ (cannot be listed)`);
            continue;
          }
          for (const leaf of leaves) {
            if (leaf.isFile() && leaf.name.endsWith(".md")) files.push(`${e.name}/${leaf.name}`);
          }
        }
      }
      for (const f of files) {
        const slug = f.replace(/\.md$/, "");
        const { data, body } = splitFrontmatter(readTransferFile(dir, join(dir, f)));
        // #117: `--global` omits scope; else `--scope`, then any frontmatter `scope:`, then git-derived.
        const scope = flags.global ? undefined : flags.scope ?? data.scope ?? resolveScope();
        await api(cfg, "POST", "/api/v1/notes", { slug, title: data.title ?? slug, body_md: body, scope });
        console.log(`pushed ${slug}`);
      }
      break;
    }
    case "pull": {
      const dir = transferRoot(_[0] ?? "garden", true);
      const r = await api(cfg, "GET", "/api/v1/notes?limit=200");
      // Slugs are the server's text: refuse the whole listing before writing if any would land outside `dir`.
      const targets: string[] = r.notes.map((n: { slug: unknown }) => `${confinedPath(dir, n.slug, "note slug")}.md`);
      for (const target of targets) checkOutputFile(dir, target);
      for (const [i, n] of r.notes.entries()) {
        // A namespaced slug (`ns/leaf`) is requested segment by segment, the shape of the server's /n/:ns/:slug route.
        const note = await api(cfg, "GET", `/api/v1/@${cfg.handle}/n/${String(n.slug).split("/").map(encodeURIComponent).join("/")}`);
        // Mirror the server's `.md` twin frontmatter so a later `push` round-trips
        // title instead of resetting it to slug.
        const fm = frontmatterBlock({ title: note.title ?? n.slug, stage: note.stage ?? "seedling" });
        writeTransferFile(dir, targets[i], `${fm}${note.body_md ?? ""}\n`);
      }
      console.log(`pulled ${r.notes.length} notes → ${dir}/`);
      if (r.notes.length >= 200) console.error("Reached the 200-note listing limit. Older notes may be missing. For a full backup, follow https://github.com/24taro/cf-memory/tree/main/cf-memory-agent#back-up-and-restore-memory");
      break;
    }
    default:
      throw new Error("Unknown memory command: " + key + ". Run cf-memory --help for available commands.");
  }
}

main().catch((e) => {
  console.error(String(e instanceof Error ? e.message : e));
  process.exit(1);
});
