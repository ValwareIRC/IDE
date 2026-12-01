// What Prism takes from the companion when it runs on Valerie's OS (main/companion.ts). Everything is
// on by default so nothing needs setting up; each switch keeps Prism's own instead.
import { useEffect, useState } from 'react'
import type { CompanionStatus } from '@shared/ipc'
import type { Settings } from '@shared/types'
import { prism } from '@/lib/ipc'
import { useApp } from '@/state/app'
import { toastError } from '@/state/ui'
import { cx } from '@/lib/format'

type Follow = NonNullable<Settings['companion']>
const FOLLOW_ALL: Follow = { model: true, persona: true, voice: true, face: true, memory: true, look: true }

/** Whether Prism is on the OS, kept current. */
export function useCompanion(): CompanionStatus | null {
  const [st, setSt] = useState<CompanionStatus | null>(null)
  useEffect(() => {
    if (!prism.companion) return
    void prism.companion.state().then(setSt).catch(() => setSt(null))
    return prism.companion.onChanged(setSt)
  }, [])
  return st
}

const AI_SAYS: Record<CompanionStatus['ai'], string> = {
  ok: 'Allowed. New conversations start on it until you choose another model in Model roles.',
  denied: 'You said no on the OS, so Prism does not use it.',
  pending: 'Waiting for your answer on the OS.',
  no_mind: 'The OS has no AI set up yet. Choose one in its Settings, then ask again.',
  unknown: 'Not reached yet.'
}

const MEMORY_SAYS: Record<CompanionStatus['memory'], string> = {
  ok: 'Shared both ways: what either of you learns about you, the other knows, and forgetting it in one place forgets it in both.',
  denied: 'You said no on the OS, so memories stay apart.',
  pending: 'Waiting for your answer on the OS.',
  unknown: 'Not reached yet.'
}

export function CompanionSection(): React.JSX.Element {
  const st = useCompanion()
  const settings = useApp((s) => s.settings)
  const update = useApp((s) => s.updateSettings)
  if (!settings || !st) return <></>
  const f: Follow = { ...FOLLOW_ALL, ...settings.companion }
  const set = (k: keyof Follow, v: boolean): void => void update({ companion: { ...f, [k]: v } }).catch(toastError)
  const name = st.name ?? 'the companion'
  const askAgain = (): void => void prism.companion.askAgain().catch(toastError)

  const row = (k: keyof Follow, title: string, desc: string): React.JSX.Element => (
    <div className="setting-row">
      <div className="l">
        <div className="t">{title}</div>
        <div className="d">{desc}</div>
      </div>
      <button className={cx('switch', f[k] && 'on')} onClick={() => set(k, !f[k])} role="switch" aria-checked={f[k]} aria-label={title} />
    </div>
  )

  return (
    <>
      <h3 className="settings-sub">This computer</h3>
      <p className="faint small">
        Prism is running on your OS, so it starts out as {name}: the same AI, face, voice and memory, with nothing to set up. Each of these is only a starting point. Turn one off to use Prism&apos;s own instead.
      </p>
      <div className="settings-section">
        {row('model', "Use this computer's AI", `${st.modelLabel ? `${st.modelLabel}. ` : ''}${AI_SAYS[st.ai]} Prism's other models stay available either way.`)}
        {(st.ai === 'denied' || st.ai === 'no_mind' || st.ai === 'pending') && (
          <div className="setting-row">
            <div className="l">
              <div className="d">The OS asks once. To be asked again:</div>
            </div>
            <button className="btn sm" onClick={askAgain}>
              Ask again
            </button>
          </div>
        )}
        {row('persona', `Be ${name}`, `${name}'s name and personality shape how Prism talks to you. How it works stays the same: careful, checked, and plain in code and commits.`)}
        {row('face', `${name}'s face`, 'The face in calls is the one on your desktop, and moves with it: when one smiles or waves, so does the other.')}
        {row('voice', `${name}'s voice`, 'Calls speak and listen through the OS, so the two never talk over each other or fight over the microphone.')}
        {row('memory', 'Share memories', MEMORY_SAYS[st.memory])}
        {row('look', "Wear this computer's look", "Prism takes the desktop's colours, fonts, corners and glass, and changes when it is redesigned, and the desktop draws its window frame (for windows opened from then on). Choosing a theme of your own in Appearance turns this off.")}
      </div>
    </>
  )
}
