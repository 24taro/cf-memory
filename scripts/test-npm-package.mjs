import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { marked } from 'marked';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const tarball = resolve(process.argv[2] ?? 'cf-memory-' + version + '.tgz');
const contained = execFileSync('tar', ['-tzf', tarball], { encoding: 'utf8' }).trim().split('\n');
for (const file of [
  'docs/how-it-works.png', 'docs/how-it-works.ja.png', 'cf-memory-agent/README.md',
  'npm/cf-memory.mjs', 'payload/install.sh', 'payload/dependency-lock.json', 'payload/wrangler.jsonc',
  'payload/src/index.tsx', 'payload/cli/cf-memory.mjs', 'payload/.claude-plugin/marketplace.json',
  'payload/cf-memory-agent/hooks/codex-hooks.json', 'payload/cf-memory-agent/skills/cf-memory/SKILL.md',
  'payload/migrations/0001_init.sql', 'payload/migrations-logs/0001_logs.sql',
]) assert(contained.includes('package/' + file), 'missing from npm tarball: ' + file);
assert(!contained.some(path => /(?:^|\/)(?:\.env(?:\.|$)|\.dev\.vars|\.npmrc|\.cf-memory\.|node_modules\/|test\/)/.test(path)));
for (const doc of contained.filter(path => path.endsWith('.md'))) {
  const markdown = execFileSync('tar', ['-xOzf', tarball, doc], { encoding: 'utf8' });
  marked.walkTokens(marked.lexer(markdown), token => {
    if (token.type !== 'image' && token.type !== 'link') return;
    const target = token.href.split('#')[0];
    if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target)) return;
    assert(contained.includes(join(dirname(doc), decodeURIComponent(target))),
      doc + ' references a missing package file: ' + target);
  });
}
const manifest = JSON.parse(execFileSync('tar', ['-xOzf', tarball, 'package/package.json'], { encoding: 'utf8' }));
const npmReadme = execFileSync('tar', ['-xOzf', tarball, 'package/README.md'], { encoding: 'utf8' });
const japaneseLinks = [];
marked.walkTokens(marked.lexer(npmReadme), token => {
  if (token.type === 'link' && token.text === '日本語') japaneseLinks.push(token.href);
});
assert.deepEqual(japaneseLinks, ['https://github.com/24taro/cf-memory/blob/' + manifest.cfMemorySourceCommit + '/README.ja.md']);
assert(contained.includes('package/README.ja.md'));
assert.equal(manifest.version, version);
assert.equal(manifest.private, undefined);
assert.equal(manifest.scripts, undefined); // npm install never launches the setup wizard.

const fixture = mkdtempSync(join(tmpdir(), "cf-memory-npm's smoke-"));
const prefix = join(fixture, 'prefix');
const config = join(fixture, 'codex config');
const bin = join(fixture, 'fakes');
const trace = join(fixture, 'calls');
const token = 'fixture-' + 'a'.repeat(48);
const server = createServer((request, response) => {
  if (request.url !== '/api/v1/whoami' || request.headers.authorization !== 'Bearer ' + token) {
    response.writeHead(401).end();
    return;
  }
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
    handle: 'owner', actor: 'owner', token_status: 'active', scopes: ['admin'],
  }));
});

try {
  mkdirSync(bin);
  mkdirSync(config);
  const env = { ...process.env, HOME: fixture, CODEX_HOME: config, PATH: bin + ':' + process.env.PATH,
    CF_MEMORY_AGENT_HOME: join(fixture, '.cf-memory/v3'), TRACE: trace };
  delete env.CF_MEMORY_ACCESS_TOKEN;
  delete env.CF_MEMORY_MCP_URL;
  delete env.CF_MEMORY_CLAUDE_CONFIG;
  delete env.CF_MEMORY_CODEX_CONFIG_DIR;
  delete env.CF_MEMORY_CODEX_HOOKS_FILE;
  writeFileSync(join(bin, 'codex'), `#!${process.execPath}
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(process.env.TRACE, JSON.stringify({
  args, haveToken: process.env.CF_MEMORY_ACCESS_TOKEN === ${JSON.stringify(token)},
}) + '\\n');
if (args[0] === '--version') console.log('codex-cli 0.172.0');
`, { mode: 0o700 });
  const originalHooks = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'another-hook' }] }] } };
  writeFileSync(join(config, 'hooks.json'), JSON.stringify(originalHooks));
  writeFileSync(join(config, 'config.toml'), '# existing unrelated configuration\n');
  const credential = join(fixture, 'original installer token');
  writeFileSync(credential, 'API_TOKEN=' + token + '\n', { mode: 0o600 });

  await execute('npm', ['install', '--global', '--prefix', prefix, '--offline', '--no-audit', '--no-fund', tarball], { env });
  const tool = join(prefix, 'bin', 'cf-memory');
  const invoke = (args) => execute(tool, args, { env, cwd: fixture, timeout: 30_000 });
  assert.equal((await invoke(['--version'])).stdout.trim(), version);
  assert.match((await invoke(['--help'])).stdout, /Guided setup/);
  assert.throws(() => statSync(join(fixture, '.cf-memory')));
  assert.deepEqual(JSON.parse(readFileSync(join(config, 'hooks.json'))), originalHooks);
  await assert.rejects(invoke(['deploy', '--account', 'not-an-id']), /32-character/);

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port;
  const options = ['--client', 'codex', '--url', url, '--token-file', credential];
  await assert.rejects(invoke(['connect', ...options, '--url', 'http://example.com']), /Worker HTTPS URL/);
  writeFileSync(credential, 'API_TOKEN=' + 'b'.repeat(48));
  await assert.rejects(invoke(['connect', ...options]), /did not accept/);
  assert.deepEqual(JSON.parse(readFileSync(join(config, 'hooks.json'))), originalHooks);
  writeFileSync(credential, 'API_TOKEN=' + token + '\n');

  const connected = await invoke(['connect', ...options]);
  assert.match(connected.stdout, /approve the cf-memory hooks/);
  assert(!connected.stdout.includes(token));
  assert(!connected.stderr.includes(token));
  const active = join(fixture, '.cf-memory/npm/connection.json');
  assert.equal(statSync(active).mode & 0o777, 0o600);
  const hooks = JSON.parse(readFileSync(join(config, 'hooks.json')));
  assert.equal(hooks.hooks.Stop[0].hooks[0].command, 'another-hook');
  assert.match(JSON.stringify(hooks), /codex-hook\.mjs/);
  assert.equal(readFileSync(join(config, 'config.toml'), 'utf8'), '# existing unrelated configuration\n');
  assert.match((await invoke(['whoami'])).stdout, /token=active/);
  const exports = (await invoke(['env'])).stdout;
  assert(!exports.includes(token));
  assert.match(exports, /CF_MEMORY_ACCESS_TOKEN/);
  const verifyExports = 'eval "$1"; [ "$CF_MEMORY_MCP_URL" = "$2" ] && [ -n "$CF_MEMORY_ACCESS_TOKEN" ]';
  await execute('bash', ['-c', verifyExports, 'bash', exports, url + '/mcp'], { env });
  writeFileSync(active, JSON.stringify({ url: url + '1', token }));
  await assert.rejects(execute('bash', ['-c', verifyExports, 'bash', exports, url + '/mcp'], { env }));
  writeFileSync(active, JSON.stringify({ url, token }));
  await invoke(['codex', '--version']);
  const calls = readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert(calls.some(call => call.args.join(' ') === 'mcp add cf-memory --url ' + url + '/mcp --bearer-token-env-var CF_MEMORY_ACCESS_TOKEN'));
  assert.deepEqual(calls.at(-1), { args: ['--version'], haveToken: true });
  assert.match((await invoke(['push', '--help'])).stdout, /cf-memory push/);
  assert.match((await invoke(['note', 'rm', 'fixture', '--help'])).stdout, /cf-memory note rm/);
  assert.match((await invoke(['uninstall', '-h'])).stdout, /Remove local hooks/);
  await assert.rejects(invoke(['unknown-command']), /Unknown memory command/);
  await assert.rejects(invoke(['rotate-token']), /original npm deployment/);
  await assert.rejects(invoke(['uninstall']), /Choose --client/);
  await invoke(['uninstall', '--client', 'codex', '--dry-run']);
  assert.deepEqual(JSON.parse(readFileSync(join(config, 'hooks.json'))), hooks);
  await invoke(['uninstall', '--client', 'codex']);
  assert.deepEqual(JSON.parse(readFileSync(join(config, 'hooks.json'))), originalHooks);
  await invoke(['connect', '--client', 'codex']); // retry without re-entering a token
  // Model an interrupted installer after the new token is verified and committed.
  // The wrapper must follow the authoritative local token and preserve other connections.
  const state = join(fixture, '.cf-memory/npm/deployment');
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, '.cf-memory.deployment.json'), JSON.stringify({ phase: 'ready', account: 'a'.repeat(32), origin: url }));
  writeFileSync(join(state, '.cf-memory.secrets'), 'API_TOKEN=' + token);
  const rotated = 'new-' + 'z'.repeat(48);
  writeFileSync(join(bin, 'bash'), `#!${process.execPath}
import {writeFileSync} from 'node:fs';
if (!process.argv.includes('--rotate-token') || !process.argv.includes('--no-client')) process.exit(2);
writeFileSync(process.env.CF_MEMORY_INSTALL_DIR + '/.cf-memory.secrets', 'API_TOKEN=' + ${JSON.stringify(rotated)});
process.exit(process.env.FAIL_ROTATION === '1' ? 1 : 0);
`, { mode: 0o700 });
  await assert.rejects(execute(tool, ['rotate-token'], { env: { ...env, FAIL_ROTATION: '1' }, cwd: fixture }));
  assert.equal(JSON.parse(readFileSync(active)).useDeploymentToken, true);
  const afterInterruption = (await invoke(['env'])).stdout;
  await execute('/bin/bash', ['-c', 'eval "$1"; test "$CF_MEMORY_ACCESS_TOKEN" = "$2"', 'bash', afterInterruption, rotated], { env });
  await invoke(['rotate-token']);
  assert.equal(JSON.parse(readFileSync(active)).token, rotated);
  const independent = { url, token: 'other-' + 'y'.repeat(48) };
  writeFileSync(active, JSON.stringify(independent));
  await invoke(['rotate-token']);
  assert.deepEqual(JSON.parse(readFileSync(active)), independent);
  console.log('npm package installation, help, client setup and removal, launcher, retry and rotation recovery passed');
} finally {
  await new Promise(resolve => server.close(resolve));
  rmSync(fixture, { recursive: true, force: true });
}
