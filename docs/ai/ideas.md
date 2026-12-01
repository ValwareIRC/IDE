# Ideas to pick up

Ten ways to improve Prism, thought up on 2026-10-30 from what went wrong or felt clumsy in real use.
Four are done (in 0.24.27); the rest wait. Strike one off here when it is built, and say in which version.

## Still to do

1. **A test copy of Prism that cannot touch the everyday one.** Its own single-instance lock, profile
   and taskbar id, so a test build runs beside the installed Prism instead of replacing it. Then a change
   can be seen working (opening files from Explorer, tab placement, agents talking) before a build is
   handed over, instead of shipping with "not tried yet". *Recommended next, with 2.*

2. **Install when everyone is idle.** The upgrade waits until no conversation in any window is in the
   middle of a reply, then installs, showing what it is waiting for. Installs have cut off another
   window's agent twice. upgrade.ps1 already brings Prism back; this makes it safe to start at any time.

5. **Ollama keeps the whole conversation.** On a computer with less graphics memory Ollama picks a
   small context (4096) and silently drops the start of each request, so every message looks like the
   first. Measured: at 4096 it read 2,050 of ~18,000 tokens and forgot; at 32768 it read them all.
   Ollama's OpenAI-style address ignores `options.num_ctx`; its own `/api/chat` honours it. So: talk to
   Ollama through `/api/chat` and ask for as much context as the conversation needs (in a few steps,
   since a change reloads the model), and warn when the tokens it read are far fewer than were sent.
   Workaround meanwhile: the `OLLAMA_CONTEXT_LENGTH` environment variable, then restart Ollama.

7. **Search every conversation, across projects.** One search over all sessions in every project,
   jumping straight to the message: "where did we set up that relay", "what did the other agent decide".

8. **Thumbnails in the file tree.** Hovering a 3D model (`.vrm`, `.glb`, `.fbx`) or a picture shows a
   small rendered picture, made once and kept. Helps in folders of exported assets whose names say little.

10. **Agents learn the project's build and deploy steps.** When a build, test or deploy command
    succeeds, offer to save it to the project's runbook, which every new conversation sees. Saves each
    session rediscovering the same commands and pitfalls (the right shell, the right flags).

## Done

3. **Running programs** (0.24.27). View → Running programs: what the agents' commands are running and
   what they left running after they ended, in every window, with Stop; "N left running" in the status
   bar. main/procwatch.ts. Claude Code's commands are matched to their conversation by timing, so one
   that ends within about two seconds and leaves something behind can be missed.

4. **Claiming files** (0.24.27). A file an agent writes is its own while it works and for ten minutes
   after; another agent is stopped once and told who has it, and goes ahead if it tries again.
   main/claims.ts, AgentHost.otherEditing.

6. **What each agent is doing** (0.24.27). list_sessions shows a status line built from what Prism
   already sees: waiting on the user (and for what), the plan's current step, the command under way, the
   files being written. AgentHost.doing.

9. **Tabs follow changes on disk** (0.24.27). Open tabs reload when another program changes their
   file, files opened from outside the project included (Services.watchOutside); unsaved typing stays.

Also from the same stretch, alongside these: agents reach each other across projects (list_sessions,
message_session), only once the user approves the connection, until either side or the user hangs up
(disconnect_session, the Disconnect chip).
