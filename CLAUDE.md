# Prism

Valerie's own agentic IDE. Electron + electron-vite, React 19, TypeScript, dockview,
Monaco, xterm/node-pty, zustand.

Development happens in the worktree `C:\Users\Valerie\prism-work` (branch `work`).
Delivery is `git -C C:/Users/Valerie/prism merge --ff-only work`.

## Upgrading the installed Prism

**Never run `Prism-Setup-*.exe` by hand, and never leave an upgrade half-done.**

Installing shuts the running Prism. At the desk that is a shrug; from a phone on a walk
it means the thing she is talking to has gone and cannot be brought back. So an upgrade
always has to bring Prism back by itself.

Use the script, which installs, waits for the new version to really be on disk, starts
Prism again, and only reports success once it is still running a moment later:

```powershell
.\scripts\upgrade.ps1            # the newest build in prism\dist
.\scripts\upgrade.ps1 0.21.1     # a particular one
```

It hands the work to Windows as a scheduled task and returns at once, because
**anything the agent runs is one of Prism's own shell jobs, and Prism kills every one of
them as it quits** (host.dispose -> killAllJobs). A script that installs and then
restarts is killed between the two: it says "installer finished" and stops, leaving
Prism shut. That happened, on a walk, and it is the whole reason for the task.

So the script returns before the upgrade has happened. It prints a log path: read that
afterwards to find out how it went, and say plainly if it failed and which version is
actually installed. Never report an upgrade as done without reading the log.

## Building

```powershell
corepack pnpm dist --out "C:\Users\Valerie\prism\dist"   # installer
.\scripts\apk.ps1                                        # Android APK
```

The APK is handed to her with the `attach_file` tool: a card under the answer that the
phone app downloads through the relay and opens in the installer. Nothing goes on the
internet. Only if her phone app is older than 0.21.17 (no card downloads) does it go to
`https://s.h4ks.com` with `curl -s -F "file=@<path>" https://s.h4ks.com`.

## While she is working

- She runs the **installed** copy. Do not start dev servers or test instances on her
  machine while she is using it.
- Prism holds a single-instance lock and a second launch is built to **replace** an
  older Prism still open, so launching a test build can close hers. Smoke-test by
  building and typechecking, not by launching, unless she has said she is away.
- Never kill by image name (`taskkill /IM Prism.exe`) — the name is shared with test
  builds. Kill by PID.

## Claude and Anthropic's terms

Read `docs/ai/anthropic-conformance.md` before touching how Prism talks to Claude. In short:

- Claude Agent runs each person's own unmodified Claude Code, signed in by them through
  Anthropic's own flow. Anthropic allows that in a shared product (legal and compliance
  page, "Can customers offer Claude Code in their products?"), but not a sign-in screen
  of Prism's own, routing anyone's usage through someone else's plan, or touching
  Claude credentials. Keep it that way; details in the conformance notes.
- The option is called "Claude Agent". Never label Prism's own agent "Claude Code".
- Never ask a model to write out its internal reasoning; show the thinking summary.
- `src/core/providers/anthropic.ts` follows Anthropic's current docs (what each model
  accepts, replies sent back unchanged, no edited history under thinking). Change it only
  against those docs, not from memory.

## Writing

Comments and UI copy are plain English: say what a thing is for and why it is the way
it is, never narrate what the next line does. No jargon on screen ("token",
"projection", architecture words). Commits are Valerie Liu <v.a.pond@outlook.com>.
