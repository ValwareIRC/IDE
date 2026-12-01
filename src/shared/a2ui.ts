// How A2UI's renderer-to-agent messages travel in a conversation. A2UI leaves the transport to the host,
// and requires it to carry each message whole with its metadata: here that is one message to the agent,
// the plain words the person sees and the exact protocol message in a block after them.
const OPEN = '<a2ui_event>'
const CLOSE = '</a2ui_event>'

/** What the agent receives: the plain words, then the A2UI message and its metadata. */
export function a2uiEventText(words: string, message: unknown, metadata?: Record<string, unknown>): string {
  return `${words}\n\n${OPEN}\n${JSON.stringify({ message, ...(metadata ? { metadata } : {}) })}\n${CLOSE}`
}

/** Whether this message is someone using an interface, rather than something they typed. */
export function isA2uiEvent(text: string): boolean {
  return text.includes(OPEN) && text.trimEnd().endsWith(CLOSE)
}

/** A message as the person should read it: without the block that is for the agent. */
export function a2uiShownText(text: string): string {
  const at = text.indexOf(OPEN)
  return at < 0 || !text.trimEnd().endsWith(CLOSE) ? text : text.slice(0, at).trimEnd()
}
