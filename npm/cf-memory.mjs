#!/usr/bin/env node
import { spawn } from 'node:child_process';
import {
  cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { responseText } from '../payload/cf-memory-agent/scripts/bounded.mjs';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const { version, cfMemorySourceCommit } = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
const payload = join(packageRoot, 'payload');
const root = join(homedir(), '.cf-memory', 'npm');
const deployState = join(root, 'deployment');
const connectionFile = join(root, 'connection.json');
const marketplace = join(root, 'marketplace');
const agent = join(payload, 'cf-memory-agent/scripts/agent.mjs');
const interactive = process.stdin.isTTY && process.stderr.isTTY;
const documentation = 'https://github.com/24taro/cf-memory';

const usage = `cf-memory ${version}

  cf-memory setup [--account ID]        Guided setup: deploy or connect
  cf-memory deploy [--account ID]       Deploy or update your Worker and storage
  cf-memory connect [--url URL]         Connect this computer to an existing Worker
                    [--client claude-code|codex|both]
                    [--token-file PATH]
  cf-memory doctor [--refresh] [--no-versions]  Check server access and hook registration
  cf-memory rotate-token                Replace the token of this computer's npm deployment
  cf-memory uninstall --client claude-code|codex|both [--dry-run]   Remove local hooks
  cf-memory flush [--client claude-code|codex]           Send queued entries
  cf-memory replay-rejected [--client claude-code|codex] Requeue refused entries
  cf-memory replay-held [--client claude-code|codex] [selection] [--to-current]
    Select by --origin, --account or --unknown, --session, --since, or --until.
  cf-memory codex [args...]            Start Codex with the saved connection
  cf-memory env                        Print shell exports for a direct Codex launch
  cf-memory whoami | note | skill | mem | …   Work with your memory store (cf-memory note --help)

Requires Node.js 22.12+ on the 22.x line, or 24+.
Deploy needs a Cloudflare Workers Paid account with R2 and workers.dev enabled.
A second computer only needs your Worker URL and its API token.
${documentation}`;

function directory(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (!lstatSync(path).isDirectory()) throw Error('Expected a directory at ' + path);
}

function readLocal(path, limit = 8192) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return null;
  if (!info.isFile() || info.size > limit) throw Error('Expected a small regular file at ' + path);
  return readFileSync(path, 'utf8');
}

function atomicFile(path, value) {
  const temporary = mkdtempSync(join(dirname(path), '.write-'));
  try {
    const file = join(temporary, 'file');
    writeFileSync(file, value, { mode: 0o600 });
    renameSync(file, path);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

async function withSetupLock(action) {
  directory(root);
  const lock = join(root, 'setup.lock');
  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw Error('A setup lock exists at ' + lock + '. Finish the other setup first. If it was interrupted, move the lock directory aside and retry.');
  }
  try {
    writeFileSync(join(lock, 'pid'), String(process.pid), { mode: 0o600 });
    return await action();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

function run(command, args, { cwd, env = process.env, input, quiet = false, allowFailure = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd, env, stdio: [input === undefined ? 'inherit' : 'pipe', quiet ? 'ignore' : 'inherit', 'inherit'],
    });
    child.once('error', error => reject(Error(error.code === 'ENOENT' ? command + ' was not found' : 'could not start ' + command)));
    const interrupt = () => child.kill('SIGINT');
    process.once('SIGINT', interrupt);
    child.once('close', (code, signal) => {
      process.removeListener('SIGINT', interrupt);
      if (code === 0 || allowFailure) resolve(code ?? (signal === 'SIGINT' ? 130 : 1));
      else reject(Error(command + ' did not complete' + (signal ? ' (' + signal + ')' : ' (exit ' + code + ')')));
    });
    if (input !== undefined) {
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    }
  });
}

function readOptions(args, definitions) {
  const { values } = parseArgs({
    args,
    options: { help: { type: 'boolean', short: 'h' }, ...definitions },
  });
  return values;
}

async function ask(label, { secret = false } = {}) {
  if (!interactive) throw Error('This prompt requires a terminal. See cf-memory --help for options.');
  const output = secret ? new Writable({ write(_data, _encoding, callback) { callback(); } }) : process.stderr;
  const prompt = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  const signal = new AbortController();
  prompt.once('SIGINT', () => signal.abort());
  if (secret) process.stderr.write(label);
  try {
    return (await prompt.question(secret ? '' : label, { signal: signal.signal })).trim();
  } finally {
    prompt.close();
    if (secret) process.stderr.write('\n');
  }
}

function validOrigin(value) {
  let url;
  try { url = new URL(value); } catch { throw Error('Enter the Worker URL, for example https://cf-memory.example.workers.dev'); }
  if (url.username || url.password || url.search || url.hash ||
      !['/', '/mcp'].includes(url.pathname) ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))) {
    throw Error('Use a Worker HTTPS URL without credentials, query, or fragment. HTTP is supported for local development.');
  }
  return url.origin;
}

function parseToken(text) {
  const token = text?.trim().replace(/^API_TOKEN=/, '');
  if (!token || !/^[\x21-\x7e]{32,512}$/.test(token)) throw Error('Provide a single API token, or a file with one API_TOKEN= line.');
  return token;
}

function readConnection(required = false) {
  const content = readLocal(connectionFile);
  if (!content) {
    if (required) throw Error('Run cf-memory setup or cf-memory connect first.');
    return null;
  }
  let saved;
  try { saved = JSON.parse(content); } catch { throw Error('The saved npm connection is unreadable.'); }
  const url = validOrigin(saved.url);
  if (saved.useDeploymentToken === true) {
    const current = deployment();
    if (current?.url !== url) throw Error('The saved deployment no longer matches the connection. Reconnect with its URL and token file.');
    return current;
  }
  return { url, token: parseToken(saved.token) };
}

function deploymentRecord() {
  const content = readLocal(join(deployState, '.cf-memory.deployment.json'));
  if (!content) return null;
  try { return JSON.parse(content); } catch { throw Error('The local deployment record is unreadable.'); }
}

function deployment() {
  const record = deploymentRecord();
  return record?.phase === 'ready' ? { url: validOrigin(record.origin),
    token: parseToken(readLocal(join(deployState, '.cf-memory.secrets'))) } : null;
}

function connectionEnv({ url, token }) {
  return {
    ...process.env, CF_MEMORY_MCP_URL: url + '/mcp', CF_MEMORY_ACCESS_TOKEN: token,
    CF_MEMORY_URL: url, CF_MEMORY_KEY: token,
  };
}

async function verify({ url, token }) {
  let response;
  try {
    response = await fetch(url + '/api/v1/whoami', {
      headers: { authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(12_000),
    });
  } catch {
    throw Error('Could not reach the Worker. Check its URL and your network connection, then retry.');
  }
  if (response.ok) {
    let identity;
    try { identity = JSON.parse(await responseText(response, 16384)); } catch {
      throw Error('The Worker did not return a cf-memory identity. Check that the URL points to your cf-memory deployment.');
    }
    if (identity.token_status === 'active') return;
  } else {
    await response.body?.cancel();
    if (![401, 403].includes(response.status)) throw Error('The Worker returned HTTP ' + response.status + '. Check its URL and status, then retry.');
  }
  const error = Error('The Worker did not accept this API token. Run cf-memory connect --url URL --token-file PATH using the current Worker token.');
  error.code = 'EWORKERTOKEN';
  throw error;
}

async function availableClient(name) {
  return (await run(name, ['--version'], { quiet: true, allowFailure: true }).catch(() => 1)) === 0;
}

async function selectClients(requested) {
  if (requested) {
    if (!['claude-code', 'codex', 'both'].includes(requested)) throw Error('--client must be claude-code, codex, or both.');
    return requested === 'both' ? ['claude-code', 'codex'] : [requested];
  }
  const [claude, codex] = await Promise.all([availableClient('claude'), availableClient('codex')]);
  if (claude && codex && interactive) {
    const choice = await ask('Connect [1] both, [2] Claude Code, [3] Codex (1): ');
    if (choice === '2') return ['claude-code'];
    if (choice === '3') return ['codex'];
    if (choice && choice !== '1') throw Error('Choose 1, 2, or 3.');
  }
  const result = [...(claude ? ['claude-code'] : []), ...(codex ? ['codex'] : [])];
  if (!result.length) throw Error('Install Claude Code or Codex first, or run cf-memory deploy to set up only the Worker.');
  return result;
}

async function checkClients(clients) {
  if (clients.includes('codex') && !await availableClient('codex')) throw Error('Install Codex, then run cf-memory connect again.');
  if (clients.includes('claude-code')) {
    const { execFile } = await import('node:child_process');
    const version = await new Promise(resolve => execFile('claude', ['--version'], { timeout: 10_000 }, (error, stdout) => resolve(error ? '' : stdout)));
    const [, major, minor, patch] = version.match(/^(\d+)\.(\d+)\.(\d+)(?:\s|$)/) ?? [];
    if (!(+major > 2 || (+major === 2 && (+minor > 1 || (+minor === 1 && +patch >= 327))))) {
      throw Error('Claude Code 2.1.327 or later is required. Update Claude Code, or rerun setup and select only Codex when asked which client to connect.');
    }
  }
}

function releaseDirectory() {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('Invalid package version.');
  const parent = join(root, 'releases');
  directory(parent);
  const target = join(parent, version);
  const existing = lstatSync(target, { throwIfNoEntry: false });
  if (existing) {
    if (!existing.isDirectory() || readLocal(join(target, '.source')) !== cfMemorySourceCommit) {
      throw Error('This release workspace does not match the installed package: ' + target);
    }
    return target;
  }
  const temporary = mkdtempSync(join(parent, '.release-'));
  try {
    cpSync(payload, temporary, { recursive: true });
    renameSync(join(temporary, 'dependency-lock.json'), join(temporary, 'package-lock.json'));
    writeFileSync(join(temporary, '.source'), cfMemorySourceCommit, { mode: 0o600 });
    renameSync(temporary, target);
    return target;
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

function marketplaceAgent() {
  if (lstatSync(marketplace, { throwIfNoEntry: false }) && !lstatSync(marketplace).isDirectory()) {
    throw Error('Expected a directory at ' + marketplace);
  }
  if (readLocal(join(marketplace, '.source')) !== cfMemorySourceCommit) {
    // Claude stores the marketplace path. Keep it stable across npm upgrades
    // and after npm clears its npx cache.
    const temporary = mkdtempSync(join(root, '.marketplace-'));
    const prepared = join(temporary, 'next');
    const previous = join(temporary, 'previous');
    try {
      mkdirSync(prepared);
      for (const dir of ['.claude-plugin', 'cf-memory-agent']) {
        cpSync(join(payload, dir), join(prepared, dir), { recursive: true });
      }
      writeFileSync(join(prepared, '.source'), cfMemorySourceCommit, { mode: 0o600 });
      if (lstatSync(marketplace, { throwIfNoEntry: false })) renameSync(marketplace, previous);
      try {
        renameSync(prepared, marketplace);
      } catch (error) {
        if (lstatSync(previous, { throwIfNoEntry: false })) renameSync(previous, marketplace);
        throw error;
      }
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  }
  return join(marketplace, 'cf-memory-agent/scripts/agent.mjs');
}

async function connect(connection, clients, retrySavedToken = false) {
  try {
    await verify(connection);
  } catch (error) {
    if (!retrySavedToken || !interactive || error.code !== 'EWORKERTOKEN') throw error;
    connection.token = parseToken(await ask('The saved token was refused. Enter the current Worker API token (input hidden): ', { secret: true }));
    await verify(connection);
  }
  // Keep a verified connection so an interrupted client install can be retried
  // without entering the token again.
  atomicFile(connectionFile, JSON.stringify(connection) + '\n');
  const failures = [];
  for (const client of clients) {
    console.log('Connecting ' + (client === 'codex' ? 'Codex' : 'Claude Code') + '…');
    try {
      const hook = client === 'claude-code' ? marketplaceAgent() : agent;
      await run(process.execPath, [hook, 'install', '--client', client], { quiet: true });
      const endpoint = connection.url + '/mcp';
      if (client === 'claude-code') {
        await run(process.execPath, [join(payload, 'scripts/register-claude-mcp.mjs'), endpoint], { input: connection.token });
        console.log('Restart Claude Code in your project.');
      } else {
        await run('codex', ['mcp', 'add', 'cf-memory', '--url', endpoint, '--bearer-token-env-var', 'CF_MEMORY_ACCESS_TOKEN']);
        console.log('Start with npx cf-memory codex, then open /hooks and approve the cf-memory hooks.');
      }
    } catch (error) {
      failures.push(client);
      console.error(error.message);
    }
  }
  if (failures.length) throw Error('Retry the unfinished client with cf-memory connect --client ' +
    (failures.length > 1 ? 'both' : failures[0]) + '.');
  console.log('Run npx cf-memory doctor. Open two successive sessions in the same Git project:');
  console.log('  1. In the first session, say: Our smoke test is called Blue Lantern. Repeat its name in your reply. Then close the session.');
  console.log('  2. In a new session, ask: What did we call our smoke test? Answer without using tools.');
}

async function deploy(account, { rotate = false } = {}) {
  if (rotate && deploymentRecord()?.phase !== 'ready') throw Error('Token rotation needs the original npm deployment on this computer.');
  account ||= process.env.CLOUDFLARE_ACCOUNT_ID || process.env.CF_ACCOUNT_ID || deploymentRecord()?.account;
  if (account && !/^[0-9a-f]{32}$/i.test(account)) throw Error('--account needs a 32-character Cloudflare account ID.');
  console.log('Cloudflare setup needs Workers Paid, R2, and a workers.dev subdomain.');
  directory(deployState);
  const release = releaseDirectory();
  await run('bash', [join(release, 'install.sh'), '--no-client', ...(rotate ? ['--rotate-token'] : [])], {
    cwd: release,
    env: {
      ...process.env, CF_MEMORY_INSTALL_DIR: deployState, CF_MEMORY_BUILD_GIT_SHA: cfMemorySourceCommit,
      ...(account ? { CLOUDFLARE_ACCOUNT_ID: account } : {}),
    },
  });
  const installed = deployment();
  if (!installed) throw Error('The Worker finished without a ready deployment record.');
  return installed;
}

async function existingConnection(options) {
  if (options.url && options['token-file']) {
    return {
      connection: { url: validOrigin(options.url), token: parseToken(readLocal(options['token-file'])) },
      reuseSaved: false,
    };
  }
  const previous = readConnection() ?? deployment();
  const url = validOrigin(options.url ?? previous?.url ?? await ask('Worker URL: '));
  const envToken = process.env.CF_MEMORY_ACCESS_TOKEN && process.env.CF_MEMORY_MCP_URL && validOrigin(process.env.CF_MEMORY_MCP_URL) === url
    ? process.env.CF_MEMORY_ACCESS_TOKEN : null;
  const reuseSaved = !options['token-file'] && !envToken && previous?.url === url;
  const token = options['token-file'] ? readLocal(options['token-file']) : envToken ?? (reuseSaved ? previous.token : await ask('API token (input hidden): ', { secret: true }));
  return { connection: { url, token: parseToken(token) }, reuseSaved };
}

const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const accountOption = { account: { type: 'string' } };
const clientOptions = { client: { type: 'string' }, url: { type: 'string' }, 'token-file': { type: 'string' } };

async function main([command, ...args]) {
  if (!command || ['-h', '--help', 'help'].includes(command)) return console.log(usage);
  if (['-v', '--version'].includes(command)) return console.log(version);
  const help = args.includes('--help') || args.includes('-h');
  const agentCommands = ['doctor', 'flush', 'replay-held', 'replay-rejected'];
  if (help && [...agentCommands, 'env', 'uninstall', 'rotate-token', 'setup', 'deploy', 'connect'].includes(command)) return console.log(usage);
  if (command === 'rotate-token') {
    readOptions(args, {});
    return withSetupLock(async () => {
      const saved = readConnection();
      const previous = deployment();
      // Follow the installer's verified secrets file even if rotation is interrupted.
      // A separate saved credential at the same origin must keep its own identity.
      const followsDeployment = previous && saved?.url === previous.url && saved.token === previous.token;
      if (followsDeployment) {
        atomicFile(connectionFile, JSON.stringify({ url: previous.url, useDeploymentToken: true }) + '\n');
      }
      const updated = await deploy(undefined, { rotate: true });
      if (followsDeployment) atomicFile(connectionFile, JSON.stringify(updated) + '\n');
      console.log('Token rotated. Reconnect clients on this computer and other computers with npx cf-memory connect --url ' + updated.url + ' --token-file PATH using the new token.');
    });
  }
  if (command === 'uninstall') {
    const options = readOptions(args, { client: { type: 'string' }, 'dry-run': { type: 'boolean' } });
    if (!['codex', 'claude-code', 'both'].includes(options.client)) throw Error('Choose --client codex, claude-code, or both to remove its hooks.');
    const flags = ['--client', options.client === 'both' ? 'all' : options.client];
    if (options['dry-run']) flags.push('--dry-run');
    const removeHooks = () => run(process.execPath, [agent, 'uninstall', ...flags]);
    return options['dry-run'] ? removeHooks() : withSetupLock(removeHooks);
  }
  if (command === 'setup' || command === 'deploy' || command === 'connect') {
    const options = readOptions(args, command === 'connect' ? clientOptions : accountOption);
    const selection = command === 'setup' ? await ask(
      'Set up cf-memory\n  1. Deploy on my Cloudflare account\n  2. Connect this computer to an existing Worker\nChoose 1 or 2: ',
    ) : null;
    if (selection !== null && !['1', '2'].includes(selection)) throw Error('Choose 1 to deploy or 2 to connect.');
    if (selection === '2' && options.account) throw Error('--account applies only when deploying a Worker.');
    const deployOnly = command === 'deploy';
    const clients = deployOnly ? [] : await selectClients(options.client);
    await checkClients(clients);
    return withSetupLock(async () => {
      if (deployOnly || selection === '1') {
        if (selection === '1' && !options.account && !process.env.CLOUDFLARE_ACCOUNT_ID && !process.env.CF_ACCOUNT_ID && !deploymentRecord()?.account) {
          options.account = await ask('Cloudflare account ID (press Enter if your login has only one account): ');
        }
        const record = await deploy(options.account);
        if (deployOnly) console.log('Connect clients with cf-memory connect --url ' + record.url);
        else await connect(record, clients);
      } else {
        if (selection === '2') {
          const previous = readConnection() ?? deployment();
          options.url = await ask(previous ? 'Worker URL (' + previous.url + '): ' : 'Worker URL: ') || previous?.url;
          if (!options.url) throw Error('Enter the Worker URL shown by the original installation.');
        }
        const { connection, reuseSaved } = await existingConnection(options);
        await connect(connection, clients, reuseSaved);
      }
    });
  }
  if (command === 'env') {
    readOptions(args, {});
    const active = readConnection(true);
    const read = [
      'const fs=require("node:fs"),read=p=>fs.readFileSync(p,"utf8"),saved=JSON.parse(read(process.argv[1]))',
      'if(saved.url!==process.argv[2]) process.exit(1)',
      'let token=saved.token',
      'if(saved.useDeploymentToken){const d=JSON.parse(read(process.argv[3])); if(d.phase!=="ready"||d.origin!==saved.url) process.exit(1); token=read(process.argv[4]).trim().replace(/^API_TOKEN=/,"")}',
      'if(!token) process.exit(1)',
      'process.stdout.write(token)',
    ].join(';');
    const sources = [connectionFile, active.url, join(deployState, '.cf-memory.deployment.json'), join(deployState, '.cf-memory.secrets')].map(quote).join(' ');
    console.log('export CF_MEMORY_MCP_URL=' + quote(active.url + '/mcp'));
    console.log('export CF_MEMORY_ACCESS_TOKEN="$(' + quote(process.execPath) + ' -e ' + quote(read) + ' ' + sources + ')"');
    return;
  }
  if (command === 'codex') return run('codex', args, { env: connectionEnv(readConnection(true)) });
  if (agentCommands.includes(command)) {
    if (command === 'doctor') readOptions(args, { refresh: { type: 'boolean' }, 'no-versions': { type: 'boolean' } });
    if (command === 'flush' || command === 'replay-rejected') readOptions(args, { client: { type: 'string' } });
    const active = readConnection();
    return run(process.execPath, [agent, command, ...args], {
      env: { ...(active ? connectionEnv(active) : process.env), CF_MEMORY_NPM_CLI: '1' },
    });
  }
  if (help) return run(process.execPath, [join(payload, 'cli/cf-memory.mjs'), '--help']);
  const active = readConnection();
  if (active && command === 'login') throw Error('Use cf-memory connect to change the saved connection.');
  return run(process.execPath, [join(payload, 'cli/cf-memory.mjs'), command, ...args], {
    env: active ? { ...connectionEnv(active), CF_MEMORY_NPM_CONNECTION: '1' } : process.env,
  });
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.name === 'AbortError' ? 'Setup cancelled.' : 'cf-memory: ' + error.message);
  process.exitCode = error.name === 'AbortError' ? 130 : 1;
});
