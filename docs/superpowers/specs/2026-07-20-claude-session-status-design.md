# Claude session status and terminal titles

**Date:** 2026-07-20
**Status:** Approved, ready for planning

## Problem

Two gaps, both in `src/renderer/stores/terminal-monitor.ts`:

1. **Busy/waiting detection is a throughput heuristic.** A terminal is marked busy when it
   emits 200 bytes within 500 ms, idle after 800 ms of quiet, and waiting 2 s after that
   (`terminal-monitor.ts:156-179`). It knows nothing about Claude. `npm run build` looks
   identical to Claude working, and Claude thinking quietly looks idle.

2. **Terminal tabs carry no meaning.** Tabs are named `PS 1`, `WSL 2` (`terminals.ts:88`).
   A terminal running a Claude session cannot show what that session is about.

A third, incidental: `CTX_RE` (`terminal-monitor.ts:13`) matches `% ctx`, a string that
exists nowhere in Claude Code or in the user's statusline. `setClaudeContext` never fires.

## Findings that constrain the design

Established by reading the Claude Code 2.1.216 bundle
(`~/.local/share/claude/versions/2.1.216`) and the on-disk session files.

### Terminal title (OSC 0) — usable

Claude Code emits `ESC ] 0 ; <glyph> <title> BEL`, where:

- `<glyph>` is `✳` (U+2733) when idle, alternating `⠂` (U+2802) / `⠐` (U+2810) at 960 ms
  when busy.
- `<title>` is model-generated from the first user message, 3-7 words, sentence case, with
  the explicit goal of making the session recognizable in a list. Persisted in the
  transcript as `{type:"ai-title"}`. Overridden by `/rename`.
- Suppressed entirely by `CLAUDE_CODE_DISABLE_TERMINAL_TITLE`.
- Generic values exist and carry no information: `Claude Code`, `claude · resume`,
  `<n> awaiting input · claude agents`.

The busy glyph animation runs **only while Claude believes the terminal is focused**. In a
multi-pane app, background panes always show `✳`. The glyph is therefore usable as a
*Claude-vs-shell discriminator* but **not** as a busy signal.

### Tab status (OSC 21337) — dead code, do not attempt

The emitter is gated on a helper compiled to a constant:

```js
function Yqr(){return!1}   // byte offset 245232142 in 2.1.216
```

Present identically in 2.1.211, 2.1.212, 2.1.215. Additionally `tengu_terminal_sidebar` is
a server-controlled GrowthBook flag with both env-var override channels dead-stripped
(`LGr()` returns early; `sXt()` is `function sXt(){return}`). **No setting, env var, or
config file makes stock Claude Code emit these bytes.** Recorded here so this path is not
re-investigated.

### Session files — the authoritative source

`~/.claude/sessions/<pid>.json`, rewritten on every state change:

```json
{"pid":34295,"sessionId":"25771aeb-…","cwd":"/mnt/c/Projetos/mekan-terminal",
 "startedAt":1784595555614,"procStart":"400115","version":"2.1.216",
 "kind":"interactive","entrypoint":"cli","name":"mekan-terminal-0e",
 "nameSource":"derived","status":"idle","updatedAt":…,"statusUpdatedAt":…}
```

`status` is four-valued: `idle`, `busy`, `waiting`, `shell`. All of `busy`, `idle`, and
`waiting` were observed in live files. This is the same state that would have fed OSC
21337 — it is the only working three-state feed.

Two roots exist and use different path formats:

| root | example `cwd` |
|---|---|
| `C:\Users\<user>\.claude\sessions\` | `C:\\Projetos\\Mekan Foto\\mf-tree\\WT-05` |
| `\\wsl.localhost\<distro>\home\<user>\.claude\sessions\` | `/mnt/c/Projetos/mekan-terminal` |

PID matching is impossible across the boundary: WSL files record Linux-namespace PIDs,
invisible to the Electron process on Windows.

## Design

### Components

```
src/main/claude-sessions.ts        scanner + correlation (new)
src/main/claude-sessions.test.ts   (new)
src/shared/path-normalize.ts       pure winToWsl / wslToWin (extracted)
```

`src/main/ipc/clipboard-path.ts` currently couples path conversion with shell quoting
(`clipboard-path.ts:3-22`). The conversion is extracted into `path-normalize.ts` and
`toShellPath` consumes it. Existing `clipboard-path.test.ts` must keep passing unchanged.

### Data flow

```
both sessions/ roots
   │  scan every 1 s (fs.watch as a trigger, poll as the safety net)
   ▼
ClaudeSession[] { sessionId, cwd, status, kind, startedAt, name, pid }
   │  normalize cwd to canonical Windows form
   ▼
correlate against TerminalInstance[]
   │  IPC push on the `claude:sessions` channel
   ▼
renderer → terminals store → busy / waiting / displayed name
```

`fs.watch` over `\\wsl.localhost` is 9P-over-network and unreliable; it is a latency
optimization only. The 1 s poll guarantees correctness.

Root discovery runs once at boot and is cached: Windows from `os.homedir()`, WSL from
`wsl.exe -l -q` plus `wsl.exe -e sh -c 'echo $HOME'`. No hardcoded distro or home path.

### Correlation

Ordered, and it never guesses:

1. Keep sessions where `kind === 'interactive'` and `startedAt >= terminal.createdAt` and
   the normalized `cwd` equals the terminal's.
2. Exactly one match → correlated.
3. More than one → break the tie with the title. Note the session file's `name` is
   **not** usable for this: it is `nameSource:"derived"`, generated from the directory
   (`mekan-terminal-0e`), and is identical for every session sharing a `cwd` — exactly the
   ambiguous case. The ai-title lives only in the transcript, so the tiebreak reads
   `~/.claude/projects/<slug>/<sessionId>.jsonl` for the last `{type:"ai-title"}` record
   and compares it to the terminal's parsed OSC 0 title. This read happens only when step 2
   is ambiguous, never on the common path, and scans from the end of the file.
4. Still ambiguous, or the transcript is unreadable → correlate nothing; that terminal uses
   the byte heuristic.

The `kind` filter is mandatory: `claude-manager.ts` spawns `claude -p …` for the
ClaudePane, and those headless sessions write session files too. Without the filter a
project's ClaudePane would contaminate that project's terminal.

The `startedAt >= createdAt` rule is how orphans are rejected. Discarding by age is wrong —
a session legitimately idle for hours also has an old `statusUpdatedAt`. Liveness cannot be
checked by PID, because WSL PIDs are opaque to the host.

### Title parsing

`onTitleChange` receives titles from any source, including the user's oh-my-posh prompt.
The glyph is the discriminator:

- Starts with `✳`, `⠂`, or `⠐` → Claude. Strip glyph and the single following space; the
  remainder is the title.
- Anything else → ignore.
- Reject the generic values `Claude Code`, `claude · resume`, and any
  `… awaiting input · claude agents`.

### Store changes

`TerminalInstance` (`src/shared/types.ts:32`) gains:

```ts
createdAt: number;                                 // persists
nameSource: 'auto' | 'user';                       // persists
claudeTitle?: string;                              // ephemeral
claudeStatus?: 'idle' | 'busy' | 'waiting' | 'shell';  // ephemeral
claudeSessionId?: string;                          // ephemeral
```

Displayed name is `nameSource === 'user' ? name : (claudeTitle ?? name)`. The original
`name` is never overwritten, so a tab reverts to `WSL 2` when Claude exits.

Migration for already-persisted terminals, which have no `nameSource`: a name matching
`^(PS|WSL|CMD|Claude|Server) \d+$` becomes `'auto'`, anything else becomes `'user'`.
Conservative in the safe direction — when in doubt, the user's name is preserved. Persisted
terminals with no `createdAt` are backfilled with `0`, which lets any live session
correlate rather than none.

### Status derivation

| `claudeStatus` | `busy` | `waiting` |
|---|---|---|
| `busy`, `shell` | true | false |
| `waiting` | false | true |
| `idle` | false | false |
| absent | byte heuristic | byte heuristic |

The heuristic is **not removed** — it becomes the fallback for terminals with no
correlated session (a dev server, a plain shell). The invented 2 s `waiting` timer
(`terminal-monitor.ts:175`) only runs in that fallback path.

### Context percentage

`CTX_RE` is repointed from the non-existent `% ctx` to the format the user's
`statusline.sh:100` actually emits — `<used>/<total>` as `18k/200k` or `1.2m/200k` — and
the percentage is computed from the pair. It feeds the existing `claudeContext` field.
No new UI.

### Failure behavior

WSL discovery and each scan run under a short timeout; a scan that overruns does not block
the next. If WSL is absent, the distro is stopped, or `\\wsl.localhost` hangs, that root is
skipped and the Windows root is still used.

**A failed scan must never force status to `idle`.** It returns affected terminals to the
heuristic fallback. Treating a scan failure as "everything idle" would blank the indicator
on every tab during an I/O hiccup.

## Testing

Vitest, following `clipboard-path.test.ts`. I/O stays in a thin shell; logic is pure and
tested directly.

- `path-normalize` — `C:\X` ↔ `/mnt/c/X`, drive-letter case, spaces, round trip. Existing
  `clipboard-path.test.ts` continues to pass after extraction.
- `correlateSessions(sessions, terminals, resolveAiTitle)` — pure, no `fs`. The transcript
  read is injected as `resolveAiTitle(sessionId): string | null` so tests pass a stub and
  the function stays testable. Cases: happy path; two terminals sharing a `cwd`
  disambiguated by ai-title; two with no tiebreak → neither correlates; `resolveAiTitle`
  returning `null` (unreadable transcript) → neither correlates; non-interactive `kind`
  ignored; orphan with earlier `startedAt` rejected. Also assert `resolveAiTitle` is not
  called at all when step 2 already resolved — the transcript read must stay off the
  common path.
- `parseClaudeTitle` — accepts all three glyphs; rejects a shell-set title such as
  `~/projetos/foo`; rejects `Claude Code` and `claude · resume`.
- `parseContextUsage` — `18k/200k` → 9; `1.2m/200k`; no match on arbitrary text.

The disk scanner itself gets no unit test; it is the I/O shell.

## Out of scope

- Any new UI. No toolbar, no context bar.
- Any write to `settings.json` or `~/.claude.json`; no hooks, no statusline changes.
- OSC 21337 / `showStatusInTerminalTab`, for the reason recorded above.
- Changes to `claude-manager.ts`, whose stream-json status is already authoritative.
