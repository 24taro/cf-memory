# cf-memory

[![CI](https://github.com/24taro/cf-memory/actions/workflows/ci.yml/badge.svg)](https://github.com/24taro/cf-memory/actions/workflows/ci.yml) · [MIT License](LICENSE)

**Give Claude Code and Codex a memory that lives in your Cloudflare account.**
Resume a repository in a new session with yesterday's decisions, search the
conversation that justified them, and keep the useful parts as notes.

[Quick start](#quick-start) · [How it works](#how-it-works) · [Data and retention](#where-your-data-lives) · [日本語](README.ja.md)

| When you… | cf-memory… |
| --- | --- |
| Open a new session in a repository | Brings in your core memory and the previous session's last reply. |
| Ask about a past decision | Recalls related notes, and lets your agent search the stored conversation by keyword. |
| Switch between Claude Code and Codex | Gives both clients the same notes and conversation history when they connect to the same instance. |

One Worker, two D1 databases, and an R2 bucket. Search uses SQLite FTS5, works
in Japanese and English, and makes zero embedding or model calls. cf-memory
is an independent, MIT-licensed project.

The initial release supports one owner per instance using a fixed API token.
[Team mode](docs/TEAM-MODE.md) is experimental.

## Quick start

### Install from npm

On macOS or Linux (including WSL), use Node.js 22.12+ on the 22.x line, or
Node.js 24+, with npm. Install Claude Code 2.1.327+ or a Codex CLI with
`/hooks` support.

```bash
npm install -g cf-memory
cf-memory setup
```

You can also run `npx cf-memory setup` without a global install. Installing
the npm package alone leaves Cloudflare and your client settings untouched.

- **First computer.** Choose **Deploy on my Cloudflare account**. You need
  Workers Paid with R2 enabled, a `workers.dev` subdomain, Bash, OpenSSL, and
  curl. Approve the Cloudflare login to set up the Worker, two D1 databases,
  and bucket in your account. If your login has access to multiple accounts,
  enter the [Cloudflare account ID](https://developers.cloudflare.com/fundamentals/account/find-account-and-zone-ids/#copy-your-account-id) when prompted.
- **Another computer.** Choose **Connect this computer to an existing Worker**.
  Enter the Worker URL and the API token from the first setup. The token
  prompt hides your input. You can use the existing Worker without another
  deployment. For a Worker deployed through npm, the first computer's token
  is stored in `~/.cf-memory/npm/deployment/.cf-memory.secrets`.
- **After setup.** Restart Claude Code. Start Codex with `cf-memory codex`
  (or `npx cf-memory codex`) and approve the cf-memory hooks in `/hooks`.
  To start Codex directly, load the exports with `eval "$(cf-memory env)"`
  in your shell. Run `cf-memory doctor` to check the connection and hooks.

Use `cf-memory deploy` to set up a Worker without connecting a client. To
update an npm deployment, run `npm install -g cf-memory@latest`, then
`cf-memory deploy`. It checks the original deployment before updating it
and keeps the deployment state in `~/.cf-memory/npm/deployment`. Run
`cf-memory connect` again to update the clients. The same command can
connect to a Worker from the Git installer. If Claude Code already uses
a marketplace from an older checkout, review that entry in Claude Code
before switching it to the npm installation.

### Install from Git

**Requirements.** Cloudflare Workers Paid with R2 enabled, Git, Bash,
Node.js 22.12+ (22.x) or 24+ with npm, OpenSSL, and curl. Use Claude Code
2.1.327 or later, or the Codex CLI with `/hooks` support. The handoff below
has been verified on Codex CLI 0.170.0 and 0.172.0.

In the Cloudflare dashboard, open **Workers & Pages** for the account you
want to use and make sure it has a `workers.dev` subdomain.
[Configure a `workers.dev` subdomain](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/#configure-workersdev).

```bash
git clone https://github.com/24taro/cf-memory.git
cd cf-memory
```

If your Cloudflare login has access to one account, run `./install.sh`.
If it has access to multiple accounts, replace `YOUR_ACCOUNT_ID` with the ID
of the account you want to use.
[Find your Cloudflare account ID](https://developers.cloudflare.com/fundamentals/account/find-account-and-zone-ids/#copy-your-account-id).

```bash
CLOUDFLARE_ACCOUNT_ID=YOUR_ACCOUNT_ID ./install.sh
```

Approve the Cloudflare login when prompted. The installer provisions the
storage, deploys the Worker, saves the API token, and connects the clients
it finds. Use `./install.sh --no-client` for the Worker alone.

Claude Code versions older than 2.1.327 on `PATH` stop installation before
deployment, even for Codex users. Update Claude Code, or run the installer
with `codex` available on `PATH` after removing the older `claude` from
that shell's search path.

- **Claude Code.** Restart it after installation.
- **Codex.** Load the two printed `export` lines in your shell before
  launching Codex. Run `/hooks` and approve the four cf-memory hooks.

### Try a handoff

Open Claude Code or Codex in a Git repository and use these two prompts in
separate sessions.

| Session | Prompt |
| --- | --- |
| First | Our smoke test is called Blue Lantern. Repeat that name in your final reply. |
| Next | What did we call our smoke test? Answer without using tools. |

Close the first session after its reply. Open the next one in the same
repository. The SessionStart hook brings in the previous reply, so the agent
can answer **Blue Lantern** from that context. Both clients can use the same
handoff when they connect to the same instance.

If the new session misses the fact, check the hooks and connection from the
cf-memory checkout.

```bash
node cf-memory-agent/scripts/agent.mjs doctor
```

For older conversations, ask the agent to search the log by keyword, such as
`log_search` for `Blue Lantern`. Save a decision as a note when you want it to
surface in future keyword Recall.

### Update or resume setup

To update, pull the latest changes in the same checkout and run `./install.sh`
again. Keep `.cf-memory.secrets` and `.cf-memory.deployment.json`. They identify
the token, Worker, two D1 database IDs, and the R2 bucket's name, jurisdiction,
and creation time. The installer verifies storage before updating the Worker
and again before running migrations.
If you move to another checkout, copy both files and select the original
Cloudflare account. Update the registered Claude Code marketplace to the new
checkout before reconnecting Claude Code. See [Security](SECURITY.md) for token
rotation.

If the first install is interrupted, keep `.cf-memory.install-claim` and
any deployment and token files it created, then rerun from that checkout.
For an earlier setup with only `.cf-memory.secrets`, pass the original Worker
URL shown by your prior installer. The installer records the deployment
identity after it matches that URL and verifies your token.

```bash
./install.sh --existing-url https://cf-memory.your-subdomain.workers.dev
```

The installer reports MCP and hook status separately for each client.
If Codex prompts again after an update, review the hooks in `/hooks`.

## How it works

1. **Record.** Hooks keep prompt and reply text within per-entry size limits,
   plus one line per tool action and an excerpt of failed output. Text is
   scrubbed locally for common secret formats before it is sent.
2. **Recall.** On every prompt the hook searches your notes and skills by
   keyword and injects relevant matches. At session start it injects your core memory
   and the last reply of the previous session in the same repository.
3. **Search.** When the agent needs older context it searches the kept
   conversation itself (`log_search`, `log_read`) and saves what is worth
   keeping as a note (`notes_put`).

```mermaid
flowchart LR
  A[Claude Code / Codex] -- hooks: prompt, reply, actions --> P[cf-memory agent]
  P -- log_append --> W[Worker]
  W --> L[(D1: conversation log)]
  W --> N[(D1: notes, skills, core memory)]
  W --> R[(R2: skill files)]
  A -- MCP: recall, log_search, notes_put --> W
```

Search is keyword-only: SQLite FTS5 trigram indexes over notes and
conversations, with a substring fallback for one- and two-character queries.
It works for Japanese and English.

## Where your data lives

The hooks send conversation data to your Worker. Your Cloudflare account stores
it in D1, and skill attachments live in R2. Recalled text becomes part of the
coding client's context and follows that client's model and data settings.
The browser UI loads Google Fonts and may request external images embedded in
notes. The installer stores the API token in `.cf-memory.secrets` in this
checkout (mode 0600, ignored by Git). When you connect Claude Code, the
installer also saves the token as an Authorization header in Claude Code's
user MCP configuration (`~/.claude.json` by default, or `.claude.json` in
`CLAUDE_CONFIG_DIR` if set). Keep both files private.

### Delete conversation logs

Prompts and final replies have no automatic expiry. Daily maintenance removes
tool-action lines and error excerpts older than `LOG_ACTION_RETENTION_DAYS`
(90 days by default). Individual log entries are managed in D1.

The separate Capture API stores short-lived source events when a client
explicitly sends them. The default retention is seven days from receipt.
Expired events are excluded from reads immediately and removed by daily
maintenance. Saved provenance can outlive its source event.

1. Close the connected clients while you clean up. Review their local queue at
   `~/.cf-memory/v3/spool/` (or `$CF_MEMORY_AGENT_HOME/spool/`). If you want to
   discard every queued, held, and rejected entry for both clients in that
   profile, delete the `spool` directory before restarting either client.
   Entries still queued locally can be uploaded again. Set
   `CF_MEMORY_LOG_ENABLED=false` to turn off recording and sending.
2. Find the entry ID with `log_search`. In Cloudflare, open the D1 console of
   the database bound as `LOGS` (`cf-memory-logs` by default). Run the `SELECT`
   first, then replace `123` with the row ID you verified. The database trigger
   removes the deleted row from the search index.

   ```sql
   SELECT rowid, user_id, client, kind FROM log_entries WHERE id = '<entry-id>';
   DELETE FROM log_entries WHERE rowid = 123 AND id = '<entry-id>';
   ```

   This removes the entry from the active database. Copies may still exist in
   [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/),
   backups, or notes you saved separately.

## Cost

Use the Workers Paid plan. Requests, D1 rows read and written, and R2 storage
and operations depend on your usage. Cloudflare publishes the included usage
and additional charges for each service.
[Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) · [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) · [R2 pricing](https://developers.cloudflare.com/r2/pricing/)

## Uninstall

To disconnect your agent, run the commands for the client you installed:

```bash
node cf-memory-agent/scripts/agent.mjs uninstall --client claude-code
claude mcp remove cf-memory --scope user

node cf-memory-agent/scripts/agent.mjs uninstall --client codex
codex mcp remove cf-memory
```

For Codex, also remove the `CF_MEMORY_MCP_URL` and `CF_MEMORY_ACCESS_TOKEN`
export lines from your shell profile and open a new shell. The uninstaller
keeps the local spool and diagnostics in `~/.cf-memory/v3`.

To remove the hosted instance, open its original account in Cloudflare and
match the Worker name and account against `.cf-memory.deployment.json` before
deleting it. To also remove its data, match both D1 database IDs and the R2
bucket in that file. Delete the databases and empty and delete the bucket.
Remove any associated Cloudflare Access or custom-domain configuration that
you created for the instance. Delete `.cf-memory.secrets` and
`.cf-memory.deployment.json` from the checkout when you finish.

## More

- Read and edit notes in a browser. [Cloudflare Access setup](docs/WEB-ACCESS.md)
- Share an instance with invited members using an OAuth authorization server. [Experimental team mode](docs/TEAM-MODE.md)
- Configure hooks and the local queue. [Agent plugin](cf-memory-agent/README.md)
- Move notes, skills, attachments, and provenance. [Back up and restore memory](cf-memory-agent/README.md#back-up-and-restore-memory)
- Review the trust model and report a problem. [Security policy](SECURITY.md)

## Develop

The local Worker uses both D1 databases and a development-only token.

```bash
npm ci
npm run db:apply:local
npm run db:logs:apply:local
if [ ! -e .dev.vars ]; then
  (umask 077; printf 'API_TOKEN=%s\n' "$(openssl rand -hex 32)" > .dev.vars)
fi
npm run dev
```

From another terminal, check the local instance with the development token.

```bash
sed -n 's/^API_TOKEN=/Authorization: Bearer /p' .dev.vars |
  curl -fsS -H @- http://localhost:8787/api/v1/whoami
```

Run the type check and the test suite after installing dependencies.

```bash
npm run typecheck
npm test -- --maxWorkers=1
```

## License

[MIT](LICENSE)
