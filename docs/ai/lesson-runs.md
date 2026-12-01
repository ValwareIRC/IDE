# Lessons played by themselves

`main/lessonRun.ts` plays a lesson start to end with nobody at the controls, for checking it or (later)
recording it.

- It runs in a second Prism started with `PRISM_USER_DATA` set to a throwaway profile (a fresh settings.json
  that opens a scratch project) and `PRISM_LESSON_RUN` naming a request file. Electron's single-instance lock
  is per profile, so the second Prism does not take over the one the user is in.
- The second Prism's renderer asks for the lesson (`prism.lessonRun.request`), plays it with
  `playUnattended` (renderer/src/demo/player.ts), and hands back the timing log (`prism.lessonRun.done`), then
  closes.
- A lesson with `sandbox` gets a fresh Docker container (debian etc.), set up as root off camera, with the
  scratch project mounted. The terminal is `docker exec -it -u <user> … bash -l` (PRISM_LESSON_SHELL). Its
  .bashrc prints `ESC ] 633 ; D ; <exit> BEL` after each command, which the player reads: a terminal step
  lasts until its command ends and fails on a non-zero exit. Limits: not privileged, only the project mounted,
  4 CPUs, 6 GB, 1024 processes, network none unless the lesson asks for internet.
- Agents: `lesson_play`, `lesson_write` (core/agent/tools/lessons.ts). Programs on this computer:
  `%APPDATA%\Prism\lessons-control.json` gives a 127.0.0.1 port and a token; POST /lessons/play, POST
  /lessons/runs then GET /lessons/runs/<run>. Rewritten on every start.
- Docker Desktop is started through explorer.exe: spawned directly it inherits Prism's listening sockets and
  holds them after Prism closes (it held the test window's debug port).
- Recording (record: true) is not built yet and answers 501.

# Claude Agent's shell

Claude Code's own Bash tool loses one of every two backslashes on Windows before bash sees them (measured:
`\\` arrives as `\`, `\\"` survives). Claude Agent sessions therefore get Prism's `shell` tool with
`bashByFile` (core/agent/tools/shell.ts): the command is written to a file and run by Git Bash, the folder it
ends in carries over, and `timeout` / `run_in_background` are accepted as Claude Code names them. Claude
Code's Bash, BashOutput and KillShell are removed with the SDK's `disallowedTools`, and `toolAliases` sends a
stray Bash call to `mcp__prism__shell`.

Prism's tools reach `beforeTool` as `mcp__prism__<tool>`; the name is shortened there so the user's rules
apply to them as to Claude Code's tools. Rule patterns written with a leading `(?i)` (not valid in
JavaScript) used to fail silently and block nothing; the flag is now dropped (core/learning/rules.ts).
