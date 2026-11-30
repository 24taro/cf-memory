# Security

## Reporting a problem

Please report vulnerabilities through GitHub's private vulnerability reporting
on this repository (Security → Report a vulnerability), not in a public issue.

## Trust model

**Single-owner mode (the default).** One fixed token, set as the `API_TOKEN`
secret, is the owner with every scope. Anyone who has the token can read and
write everything in the instance. It is compared in constant time, and a token
shorter than 32 characters is refused.

### Rotate the owner token

On the computer that manages the Worker, use the command for the original
deployment. Both installers check the saved account, Worker identity and URL
before replacing the secret. The npm rotation command requires cf-memory 0.2.1
or later. If the Worker was deployed with 0.2.0, update the CLI on the same
computer and keep its deployment directory.

| Worker deployed from | Command | Directory holding the deployment record and token |
| --- | --- | --- |
| npm | `cf-memory rotate-token` (or `npx cf-memory rotate-token`) | `~/.cf-memory/npm/deployment/` |
| Git | `./install.sh --rotate-token` from the original checkout | The checkout directory |

If rotation stops midway, keep `.cf-memory.secrets.next` in that directory
and repeat the same command. Once the Worker accepts the new token, the
installer saves it in `.cf-memory.secrets`.

Refresh each connected computer, including the deployment computer if it also
runs a client. For npm clients, transfer the new token file privately. Use the
original Worker's known URL and the local path to that file. For example, on
the npm deployment computer:

```bash
cf-memory connect --url https://cf-memory.YOUR-SUBDOMAIN.workers.dev \
  --token-file "$HOME/.cf-memory/npm/deployment/.cf-memory.secrets"
```

Replace the example hostname before running the command. On another computer,
replace the file path as well, then remove any temporary transfer copy.
Restart Claude Code. For Codex, start a fresh shell and run `cf-memory codex`
or reload `cf-memory env` before launching Codex directly. Check the connection
with `cf-memory doctor`. For an npx installation, prefix these commands with
`npx`.

The Git installer reconnects the clients it finds in the deployment checkout
unless you pass `--no-client`. Restart them and reload the Codex environment.
If you use the standalone REST CLI from Git, pass the new token on standard
input to `login --key-stdin`.

### Data and access

**What leaves your machine.** The hook plugin sends prompts, final replies, one
line per tool action and the head of failed output to your Worker, and nowhere
else. Text is scrubbed for common secret formats before it is written to the
local spool. Scrubbing is pattern matching: it reduces what is stored, it does
not guarantee that no secret is stored.

**Recalled text is data.** Notes and past conversations are put back into the
agent's context. An agent can be misled by what it reads, including text it
saved itself from a web page or a file.

**Experimental team mode.** An instance is one group of invited members who trust each
other; it is not a boundary between mutually distrusting tenants.

- Shared notes can be edited by any member. Recall labels and fences text from
  another member and text whose current revision lacks a verifiable editor.
- The authorization server must return only verified email addresses: the first
  token whose address equals an invited, not yet linked row is linked to it.
- A `machine:` token acts as the instance owner.
- A Bearer token reads only with `notes:read`.
- The hooks bind new queued entries to their credential when recording them,
  including macOS Keychain OAuth. If the credential is unavailable or
  ambiguous, the entries stay local for explicit review and recovery.
  [Agent queue and recovery](cf-memory-agent/README.md).

**Remote images.** A note may embed an `https:` image from any host. Opening the
page in a browser requests it, so that host sees the reader's IP address.
