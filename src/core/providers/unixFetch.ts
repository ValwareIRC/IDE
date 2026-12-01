// Requests to a server reached through a socket file rather than an address on the network: the AI
// and everything else the OS's companion offers apps (docs/ai/os-companion.md). Such a server is
// written http+unix://<socket path, percent-encoded>/<path>, the form other tools use too.
// Node's own fetch cannot reach a socket file, so these go through node:http and come back as an
// ordinary Response, streams included.
import { request } from 'node:http'
import { Readable } from 'node:stream'

export const UNIX_SCHEME = 'http+unix:'

export function unixUrl(socketPath: string, path = ''): string {
  return `http+unix://${encodeURIComponent(socketPath)}${path}`
}

/** fetch, for both kinds of address. */
export function netFetch(url: string, init: RequestInit = {}): Promise<Response> {
  return url.startsWith(UNIX_SCHEME) ? unixFetch(url, init) : fetch(url, init)
}

function unixFetch(url: string, init: RequestInit): Promise<Response> {
  const rest = url.slice(`${UNIX_SCHEME}//`.length)
  const cut = rest.indexOf('/')
  const socketPath = decodeURIComponent(cut < 0 ? rest : rest.slice(0, cut))
  const path = cut < 0 ? '/' : rest.slice(cut)
  const headers = Object.fromEntries(new Headers(init.headers).entries())
  const body = typeof init.body === 'string' ? Buffer.from(init.body) : init.body instanceof Uint8Array ? Buffer.from(init.body) : null
  if (body) headers['content-length'] = String(body.length)
  return new Promise((resolve, reject) => {
    const signal = init.signal
    if (signal?.aborted) return reject(abortError())
    // stopping covers the whole reply, which for a stream lasts long after the request was sent
    const onAbort = (): void => {
      req.destroy(abortError())
    }
    const req = request({ socketPath, path, method: init.method ?? 'GET', headers: { host: 'localhost', ...headers } }, (res) => {
      signal?.removeEventListener('abort', onAbort)
      signal?.addEventListener('abort', () => res.destroy(abortError()), { once: true })
      const out = new Headers()
      for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) out.set(k, Array.isArray(v) ? v.join(', ') : v)
      const status = res.statusCode ?? 500
      const empty = status === 204 || status === 304 || init.method === 'HEAD'
      resolve(new Response(empty ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>), { status, headers: out }))
    })
    signal?.addEventListener('abort', onAbort, { once: true })
    req.on('error', reject)
    req.end(body ?? undefined)
  })
}

function abortError(): Error {
  const e = new Error('aborted')
  e.name = 'AbortError'
  return e
}
