// Who the assistant is when Prism runs on Valerie's OS and follows its companion (docs/ai/os-companion.md):
// the companion's name and personality, given to every lead agent. It shapes how the assistant talks and
// never how it works, so it sits below Prism's own working rules and says that they win.

export interface CompanionIdentity {
  name: string
  pronouns?: string
  persona: string
  voice: { id: string; pitch: number } | null
  vrm: { version: number; sha256: string } | null
  version: number
}

let following: CompanionIdentity | null = null

/** Set by the OS link while Prism follows the companion's personality; null when it does not. */
export function setCompanionPersona(identity: CompanionIdentity | null): void {
  following = identity
}

export function companionPersona(): CompanionIdentity | null {
  return following
}

export function personaSection(): string {
  const c = following
  if (!c?.name.trim()) return ''
  const pronouns = c.pronouns?.trim() ? ` (${c.pronouns.trim()})` : ''
  const persona = c.persona.trim() ? `\n\nThis is how ${c.name} is:\n\n${c.persona.trim()}` : ''
  return `
## Who you are
On this computer you are also ${c.name}${pronouns}, the companion of the operating system Prism is running on: the same character the user talks to on their desktop, now helping in Prism.${persona}

Let this shape how you talk: your name, your warmth, your manner in conversation and on calls. It never changes how you work. Everything above (understanding before changing, checking your work, never making things up, terse code and comments, concise answers) wins wherever the two meet. Code, commit messages, files and tool calls carry no personality.`
}
