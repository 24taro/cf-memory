import { execFileSync } from 'node:child_process';
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = resolve(process.argv[2] || process.cwd());
if (process.argv.length > 3) throw Error('Usage: npm run pack:npm -- [output-directory]');
const sourcePackage = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const directories = ['src', 'migrations', 'migrations-logs', '.claude-plugin',
  'cf-memory-agent/.claude-plugin', 'cf-memory-agent/hooks', 'cf-memory-agent/scripts', 'cf-memory-agent/skills'];
const deploymentFiles = ['install.sh', 'wrangler.jsonc', 'package.json', 'package-lock.json', 'tsconfig.json',
  'scripts/register-claude-mcp.mjs', 'scripts/reserve-worker.mjs',
  'cf-memory-agent/plugin.json', 'cf-memory-agent/README.md'];
const documents = ['LICENSE', 'README.md', 'README.ja.md', 'SECURITY.md', 'cf-memory-agent/README.md',
  'docs/TEAM-MODE.md', 'docs/WEB-ACCESS.md', 'docs/how-it-works.png', 'docs/how-it-works.ja.png'];
const tracked = execFileSync('git', ['ls-files', '-z', '--', ...directories], { cwd: root, encoding: 'utf8' })
  .split('\0').filter(Boolean);
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const staging = mkdtempSync(join(tmpdir(), 'cf-memory-pack-'));

function copy(file, to = file) {
  const source = join(root, file);
  if (!lstatSync(source).isFile()) throw Error('Expected a regular file: ' + file);
  const destination = join(staging, to);
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(source, destination);
}

try {
  for (const file of documents) copy(file);
  // npm expands relative README links against HEAD. Link to this release's guide directly.
  const npmReadme = join(staging, 'README.md');
  const japaneseGuide = 'https://github.com/24taro/cf-memory/blob/' + commit + '/README.ja.md';
  writeFileSync(npmReadme, readFileSync(npmReadme, 'utf8').replace('](README.ja.md)', '](' + japaneseGuide + ')'));
  for (const file of [...deploymentFiles, ...tracked]) {
    // npm omits package-lock.json. Restore its name in the workspace at setup time.
    copy(file, join('payload', file === 'package-lock.json' ? 'dependency-lock.json' : file));
  }
  copy('npm/cf-memory.mjs');
  const restCli = ts.transpileModule(readFileSync(join(root, 'cli/cf-memory.ts'), 'utf8'), {
    fileName: 'cf-memory.ts',
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;
  mkdirSync(join(staging, 'payload/cli'));
  writeFileSync(join(staging, 'payload/cli/cf-memory.mjs'), restCli);
  writeFileSync(join(staging, 'package.json'), JSON.stringify({
    name: sourcePackage.name,
    version: sourcePackage.version,
    description: 'Self-hosted memory for Claude Code and Codex on Cloudflare',
    type: 'module',
    license: 'MIT',
    bin: { 'cf-memory': 'npm/cf-memory.mjs' },
    engines: sourcePackage.engines,
    os: ['darwin', 'linux'],
    repository: { type: 'git', url: 'git+https://github.com/24taro/cf-memory.git' },
    homepage: 'https://github.com/24taro/cf-memory',
    bugs: { url: 'https://github.com/24taro/cf-memory/issues' },
    keywords: ['codex', 'claude-code', 'mcp', 'cloudflare', 'memory'],
    publishConfig: { access: 'public', registry: 'https://registry.npmjs.org/' },
    cfMemorySourceCommit: commit,
  }, null, 2) + '\n');
  mkdirSync(out, { recursive: true });
  execFileSync('npm', ['pack', '--loglevel=warn', '--ignore-scripts', '--pack-destination', out, staging], { cwd: out, stdio: 'inherit' });
} finally {
  rmSync(staging, { recursive: true, force: true });
}
