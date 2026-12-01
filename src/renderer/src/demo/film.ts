// Filming a lesson that plays by itself: this window, captured as it is drawn (main/lessonRun.ts hands over
// the window's own picture, nothing else on the screen), 30 frames a second, written out as it goes.

export interface Filming {
  /** When the first frame was taken (Date.now()), so step times line up with the video. */
  t0: number
  stop(): Promise<{ width: number; height: number }>
}

export async function startFilming(): Promise<Filming> {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { width: { max: 1920 }, height: { max: 1080 }, frameRate: { ideal: 30, max: 30 } },
    audio: false
  })
  const track = stream.getVideoTracks()[0]
  if (!track) throw new Error('the window could not be filmed')
  const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m)) ?? 'video/webm'
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 12_000_000 })
  // each second's worth goes to disk as it comes, so a long lesson is never all held here
  let writing = Promise.resolve()
  rec.ondataavailable = (e) => {
    if (!e.data.size) return
    writing = writing.then(async () => window.prism.lessonRun.film(new Uint8Array(await e.data.arrayBuffer())))
  }
  const started = new Promise<number>((resolve) => {
    rec.onstart = () => resolve(Date.now())
  })
  rec.start(1000)
  const t0 = await started
  return {
    t0,
    async stop() {
      const s = track.getSettings()
      const ended = new Promise<void>((resolve) => {
        rec.onstop = () => resolve()
      })
      rec.stop()
      await ended
      await writing
      for (const t of stream.getTracks()) t.stop()
      return { width: s.width ?? 0, height: s.height ?? 0 }
    }
  }
}
