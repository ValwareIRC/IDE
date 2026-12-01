# The big build (asked for 2026-10-08)

Valerie asked for thirteen features, each "implemented", not sketched. Built one at a time, each
committed and the desktop installed as it lands (phone apps only when she says - see the
prism-hold-apks memory). Order is Claude's choice (she said so).

Her decisions:
- **Testing on her phone**: only when she asks, each time. Never install or screenshot on her
  phone on Claude's own initiative. This also keeps her hold on new phone apps.
- **Sharing a conversation**: as a standalone file she sends. Nothing goes online.
- **Servers** (glowsite is shared): every deploy asks first; never deploy as a default.

Most features are **built-in gadgets**: shipped with Prism in `build/gadgets` (packed to
resources/gadgets), found by the gadget manager as a third scope beside project and global, so
every project has them. Each has a screen, a backend that can run processes, and tools for the
agent. Core features (not gadgets) where they need Prism's insides: accessibility (the preview
browser), sharing (the transcript), skills (the agent's turn).

| # | Feature | Shape | Status |
|---|---|---|---|
| 5 | Release desk: bump, changelog, build, hand over, install, roll back | gadget | done |
| 4 | Testing on the phone: adb wireless pair, install, screenshot, logs (ask each time) | gadget | done |
| 6 | Deploy to servers with health check and rollback (always asks) | gadget | done |
| 11 | Dependencies and safety: updates, known holes, licences, secrets before commit | gadget | done |
| 12 | Reproducible setups: record what a project needs, check a machine against it | gadget | done |
| 3 | Accessibility checks of what she builds (contrast, labels, sizes, no-sound) | core + tool | done |
| 1 | Design board: references beside the agent's renders | gadget | done |
| 13 | Databases and APIs: browse a database, try requests, see queries before they run | gadget | done |
| 10 | Profiling: measure why something is slow, picture it, keep the history | gadget | done |
| 9 | Graphics card traffic controller: what holds VRAM, unload idle, queue jobs | gadget | done |
| 14 | Keeping skills sharp: Pre-mortem, Workshop, her courses as lessons | core | done |
| 16 | Launch kit: listing, screenshots, release video, a web page | gadget | done |
| 15 | Working with others: a conversation as a file to send | core | done |

## What was built (2026-10-08)

Gadget ids in build/gadgets: release, phone, deploy, safety, setup, design-board, data,
profiler, gpu, practice, launch-kit. Accessibility is core (main/a11y.ts, axe-core, the
Browser panel's button, check_accessibility). Sharing is core (core/history/page.ts).
scripts/gadget-test runs a gadget's backend, or shows its page against the real backend,
without launching a second Prism.

Fixed on the way: page scripts could wait for ever (browser_eval + location.reload held a
turn 54 minutes); the agent now browses in a hidden page when the user is not following it.
