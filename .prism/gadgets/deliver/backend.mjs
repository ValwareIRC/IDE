// Work happens in the worktree and is delivered to the real Prism folder with a
// fast-forward merge. It is one command, which is exactly why it gets forgotten: there
// is nothing on screen to say that thirty commits are built, tested and still sitting
// here. This is that something.
const WORK = 'C:\\Users\\Valerie\\prism-work'
const HOME = 'C:\\Users\\Valerie\\prism'

async function git(api, where, args) {
  const r = await api.shell(`git -C "${where}" ${args}`, { timeoutMs: 30000 })
  return { ok: r.code === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() }
}

async function state(_args, api) {
  const branch = (await git(api, WORK, 'rev-parse --abbrev-ref HEAD')).out
  const dirty = (await git(api, WORK, 'status --porcelain')).out
  const there = (await git(api, HOME, 'rev-parse HEAD')).out
  const waiting = await git(api, WORK, `log --oneline ${there}..HEAD`)
  const commits = waiting.out ? waiting.out.split('\n') : []
  const theirBranch = (await git(api, HOME, 'rev-parse --abbrev-ref HEAD')).out
  return {
    branch,
    theirBranch,
    changed: dirty ? dirty.split('\n').map((l) => l.slice(3)) : [],
    commits,
    canDeliver: commits.length > 0 && !dirty
  }
}

/** Fast-forward only: it moves what is finished, and refuses anything needing a decision. */
async function deliver(api) {
  const s = await state({}, api)
  if (s.changed.length) return { ok: false, why: 'There are changes here that are not committed yet.' }
  if (!s.commits.length) return { ok: false, why: 'There is nothing waiting.' }
  const r = await git(api, HOME, `merge --ff-only ${s.branch}`)
  if (!r.ok) return { ok: false, why: r.err || 'The merge was refused.' }
  return { ok: true, moved: s.commits.length }
}

export default {
  async start(api) {
    api.log('ready')
  },
  handlers: {
    state,
    async push(_args, api) {
      const r = await deliver(api)
      if (r.ok) {
        api.ui.toast('Delivered', `${r.moved} commit${r.moved === 1 ? '' : 's'} moved into the Prism folder.`)
        api.emit('state', await state({}, api))
      }
      return r
    }
  },
  tools: [
    {
      name: 'waiting',
      description: 'What is committed in the worktree but not yet delivered to the real Prism folder, and anything uncommitted.',
      parameters: { type: 'object', properties: {} },
      async execute(_args, api) {
        const s = await state({}, api)
        return [
          `branch: ${s.branch} (the Prism folder is on ${s.theirBranch})`,
          s.changed.length ? `uncommitted: ${s.changed.length} file(s)\n  ${s.changed.slice(0, 20).join('\n  ')}` : 'uncommitted: none',
          s.commits.length ? `waiting to deliver: ${s.commits.length}\n  ${s.commits.slice(0, 20).join('\n  ')}` : 'waiting to deliver: nothing'
        ].join('\n')
      }
    },
    {
      name: 'deliver',
      description: 'Move what is finished into the real Prism folder with a fast-forward merge. Refuses if anything here is uncommitted.',
      parameters: { type: 'object', properties: {} },
      async execute(_args, api) {
        const r = await deliver(api)
        if (!r.ok) return { content: r.why, isError: true }
        api.emit('state', await state({}, api))
        return `Delivered ${r.moved} commit(s) into the Prism folder.`
      }
    }
  ]
}
