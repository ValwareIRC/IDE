// A2UI's basic catalog, drawn with Prism's own controls. A2UI keeps the catalog (its names, properties,
// validation, data binding and functions) and asks the app to supply how each component looks, so agents
// and the protocol are the same as with A2UI's stock components.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertTriangle, ArrowLeft, ArrowRight, Bell, BellOff, Calendar, CalendarDays, Camera, Check, CircleHelp, CircleUser, CircleX, CreditCard, Download, Ellipsis, EllipsisVertical, Eye, EyeOff, FastForward, Folder, Heart, HeartOff, House, Image as ImageIcon, Info, Lock, LockOpen, Mail, MapPin, Menu, Paperclip, Pause, Pencil, Phone, PhoneCall, Play, Plus, Printer, RefreshCw, Rewind, Search, Send, Settings, Share2, ShoppingCart, SkipBack, SkipForward, Square, Star, StarHalf, StarOff, Trash2, Upload, User, Volume, Volume1, Volume2, VolumeX, X, type LucideIcon
} from 'lucide-react'
import { createComponentImplementation, useA2uiSurface } from '@a2ui/react'
import type { MessageProcessor } from '@a2ui/web_core'
import { basicCatalog } from '@a2ui/web_core/catalogs/basic/v1'
import { sanitizeMediaUrl } from '@a2ui/web_core/universal'
import { Markdown } from '@/components/Markdown'
import { cx } from '@/lib/format'

/* eslint-disable @typescript-eslint/no-explicit-any */
type Child = string | { id: string; basePath?: string }
type View = { props: Record<string, any>; buildChild: (id: string, basePath?: string) => React.ReactNode; context: { componentModel: { id: string } } }

const child = (b: View['buildChild'], c: Child | undefined): React.ReactNode => (c === undefined ? null : typeof c === 'string' ? b(c) : b(c.id, c.basePath))
const keyOf = (c: Child): string => (typeof c === 'string' ? c : `${c.basePath ?? ''}/${c.id}`)
const children = (v: unknown): Child[] => (Array.isArray(v) ? (v as Child[]) : [])

const make = createComponentImplementation as unknown as (api: unknown, view: React.FC<View>) => unknown

/** One component: A2UI's definition of it, with Prism's drawing. A weight is a share of its Row or Column. */
function draw(name: string, View: React.FC<View>): unknown {
  const api = basicCatalog.components.get(name)
  if (!api) throw new Error(`A2UI has no ${name} component`)
  return make(api, (p) => {
    const mark = useRef<HTMLSpanElement>(null)
    const weight = p.props['weight']
    useLayoutEffect(() => {
      // A2UI's wrapper takes no space of its own, so what is drawn next to this marker is the Row or Column's child
      const drawn = mark.current?.nextElementSibling as HTMLElement | null
      if (!drawn) return
      drawn.style.flex = typeof weight === 'number' ? `${weight} 1 0` : ''
      // a button keeps its own width in a column unless the agent aligned the column itself
      if (name === 'Button') {
        const line = drawn.closest('.pa-line') as HTMLElement | null
        drawn.style.alignSelf = line?.style.flexDirection === 'column' && line.style.alignItems === 'stretch' ? 'flex-start' : ''
      }
    }, [weight])
    return (
      <>
        <span ref={mark} hidden />
        <View {...p} />
      </>
    )
  })
}

const Trouble = ({ errors }: { errors?: string[] }): React.JSX.Element | null => (errors?.length ? <div className="pa-error">{errors.join(' ')}</div> : null)

const ICONS: Record<string, LucideIcon> = {
  accountCircle: CircleUser, add: Plus, arrowBack: ArrowLeft, arrowForward: ArrowRight, attachFile: Paperclip, calendarToday: CalendarDays, call: PhoneCall, camera: Camera, check: Check, close: X, delete: Trash2, download: Download, edit: Pencil, event: Calendar, error: CircleX, fastForward: FastForward, favorite: Heart, favoriteOff: HeartOff, folder: Folder, help: CircleHelp, home: House, info: Info, locationOn: MapPin, lock: Lock, lockOpen: LockOpen, mail: Mail, menu: Menu, moreVert: EllipsisVertical, moreHoriz: Ellipsis, notificationsOff: BellOff, notifications: Bell, pause: Pause, payment: CreditCard, person: User, phone: Phone, photo: ImageIcon, play: Play, print: Printer, refresh: RefreshCw, rewind: Rewind, search: Search, send: Send, settings: Settings, share: Share2, shoppingCart: ShoppingCart, skipNext: SkipForward, skipPrevious: SkipBack, star: Star, starHalf: StarHalf, starOff: StarOff, stop: Square, upload: Upload, visibility: Eye, visibilityOff: EyeOff, volumeDown: Volume1, volumeMute: Volume, volumeOff: VolumeX, volumeUp: Volume2, warning: AlertTriangle
}

const FLEX: Record<string, string> = { start: 'flex-start', center: 'center', end: 'flex-end', stretch: 'stretch', spaceBetween: 'space-between', spaceAround: 'space-around', spaceEvenly: 'space-evenly' }

const line = (dir: 'row' | 'column'): React.FC<View> =>
  function Line({ props, buildChild }) {
    return (
      <div className="pa-line" style={{ flexDirection: dir, justifyContent: FLEX[props['justify']] ?? 'flex-start', alignItems: FLEX[props['align']] ?? (dir === 'row' ? 'center' : 'stretch') }}>
        {children(props['children']).map((c) => (
          <div className="pa-slot" key={keyOf(c)} style={{ display: 'contents' }}>
            {child(buildChild, c)}
          </div>
        ))}
      </div>
    )
  }

function Field({ label, id, errors, children: inner }: { label?: string; id: string; errors?: string[]; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="pa-field">
      {label && <label htmlFor={id}>{label}</label>}
      {inner}
      <Trouble errors={errors} />
    </div>
  )
}

function TextFieldView({ props }: View): React.JSX.Element {
  const id = useId()
  // a field nobody has touched yet is not an error
  const [touched, setTouched] = useState(false)
  const errors = touched ? (props['validationErrors'] as string[] | undefined) : undefined
  const common = {
    id,
    className: cx('input sm', errors?.length ? 'pa-bad' : false),
    value: String(props['value'] ?? ''),
    placeholder: props['placeholder'] || undefined,
    'aria-invalid': errors?.length ? true : undefined,
    onBlur: () => setTouched(true),
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      setTouched(true)
      props['setValue']?.(e.target.value)
    }
  }
  return (
    <Field label={props['label']} id={id} errors={errors}>
      {props['variant'] === 'longText' ? <textarea rows={3} {...common} /> : <input type={props['variant'] === 'number' ? 'number' : props['variant'] === 'obscured' ? 'password' : 'text'} {...common} />}
    </Field>
  )
}

function ChoiceView({ props }: View): React.JSX.Element {
  const [filter, setFilter] = useState('')
  const raw = props['value']
  const picked: string[] = Array.isArray(raw) ? raw.map(String) : raw === undefined || raw === null || raw === '' ? [] : [String(raw)]
  const multi = props['variant'] === 'multipleSelection'
  const chips = props['displayStyle'] === 'chips'
  const options = ((props['options'] ?? []) as Array<{ label: string; value: string }>).filter((o) => !filter || String(o.label).toLowerCase().includes(filter.toLowerCase()))
  const toggle = (v: string): void => props['setValue']?.(multi ? (picked.includes(v) ? picked.filter((x) => x !== v) : [...picked, v]) : [v])
  return (
    <div className="pa-field" role={multi ? 'group' : 'radiogroup'} aria-label={props['label'] || undefined}>
      {props['label'] && <span className="pa-label">{props['label']}</span>}
      {props['filterable'] && <input className="input sm" aria-label="Filter the options" placeholder="Filter…" value={filter} onChange={(e) => setFilter(e.target.value)} />}
      <div className={chips ? 'pa-chips' : 'pa-options'}>
        {options.map((o) => {
          const on = picked.includes(o.value)
          return (
            <button key={o.value} type="button" role={multi ? 'checkbox' : 'radio'} aria-checked={on} className={chips ? cx('pa-chip', on && 'on') : cx('q-option', on && 'on')} onClick={() => toggle(o.value)}>
              {!chips && (
                <span className={cx('q-mark', multi ? 'many' : 'one')} aria-hidden>
                  {multi && on && <Check size={10} />}
                </span>
              )}
              <span>{o.label}</span>
            </button>
          )
        })}
      </div>
      <Trouble errors={props['validationErrors']} />
    </div>
  )
}

function DateView({ props }: View): React.JSX.Element {
  const id = useId()
  const time = props['enableTime'] ?? false
  const date = props['enableDate'] ?? !time
  const type = date && time ? 'datetime-local' : time ? 'time' : 'date'
  const shape = (v: unknown): string => {
    const s = v ? String(v) : ''
    if (type === 'date') return s.slice(0, 10)
    if (type === 'datetime-local') return s.slice(0, 16)
    return /\d{2}:\d{2}/.exec(s)?.[0] ?? ''
  }
  return (
    <Field label={props['label']} id={id} errors={props['validationErrors']}>
      <input
        id={id}
        className="input sm"
        type={type}
        value={shape(props['value'])}
        min={shape(props['min']) || undefined}
        max={shape(props['max']) || undefined}
        onChange={(e) => props['setValue']?.(type === 'datetime-local' && e.target.value ? `${e.target.value}:00` : e.target.value)}
      />
    </Field>
  )
}

/** Which tab is open on each surface: a conversation redraws a card when its turn ends, and the tab should stay. */
const openTabs = new WeakMap<object, Map<string, number>>()

function TabsView({ props, buildChild, context }: View): React.JSX.Element {
  const surface = useA2uiSurface()
  const id = context.componentModel.id
  const [at, setTab] = useState(() => (surface ? openTabs.get(surface)?.get(id) : undefined) ?? 0)
  const setAt = (i: number): void => {
    if (surface) {
      const kept = openTabs.get(surface) ?? new Map<string, number>()
      kept.set(id, i)
      openTabs.set(surface, kept)
    }
    setTab(i)
  }
  const tabs = (props['tabs'] ?? []) as Array<{ title: string; child: Child }>
  const now = Math.min(at, Math.max(0, tabs.length - 1))
  return (
    <div className="pa-tabs">
      <div role="tablist" className="pa-tabbar">
        {tabs.map((t, i) => (
          <button key={i} type="button" role="tab" aria-selected={i === now} className={cx('pa-tab', i === now && 'on')} onClick={() => setAt(i)}>
            {t.title}
          </button>
        ))}
      </div>
      <div role="tabpanel">{child(buildChild, tabs[now]?.child)}</div>
    </div>
  )
}

function ModalView({ props, buildChild }: View): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    box.current?.focus()
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [open])
  return (
    <>
      <div className="pa-trigger" onClick={() => setOpen(true)}>
        {child(buildChild, props['trigger'])}
      </div>
      {open &&
        createPortal(
          <div className="pa-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
            <div ref={box} className="pa-modal" role="dialog" aria-modal="true" tabIndex={-1}>
              <button type="button" className="icon-btn sm pa-close" aria-label="Close" onClick={() => setOpen(false)}>
                <X size={13} />
              </button>
              {child(buildChild, props['content'])}
            </div>
          </div>,
          document.body
        )}
    </>
  )
}

const FIT: Record<string, React.CSSProperties['objectFit']> = { contain: 'contain', cover: 'cover', fill: 'fill', none: 'none', scaleDown: 'scale-down' }

/** The catalog the renderer uses: A2UI's, with the same id and functions, and Prism's drawing. */
export const prismCatalog: ConstructorParameters<typeof MessageProcessor>[0][number] = basicCatalog.withEntries(
  [
    draw('Text', ({ props }) => (
      <div className={cx('pa-text', props['variant'] === 'caption' && 'caption')}>
        <Markdown text={String(props['text'] ?? '')} />
      </div>
    )),
    draw('Image', ({ props }) => {
      const url = sanitizeMediaUrl(props['url'])
      return url ? <img className={`pa-image ${props['variant'] ?? 'mediumFeature'}`} src={url} alt={props['description'] ?? ''} style={{ objectFit: FIT[props['fit']] ?? 'cover' }} /> : null
    }),
    draw('Icon', ({ props }) => {
      const name = props['name']
      if (name && typeof name === 'object' && 'svgPath' in name)
        return (
          <svg className="pa-icon" viewBox="0 0 24 24" width={15} height={15} fill="currentColor" aria-hidden>
            <path d={String(name.svgPath)} />
          </svg>
        )
      const Glyph = ICONS[String(name)] ?? CircleHelp
      return <Glyph className="pa-icon" size={15} aria-hidden />
    }),
    draw('Video', ({ props }) => {
      const url = sanitizeMediaUrl(props['url'])
      return url ? <video className="pa-media" controls src={url} poster={sanitizeMediaUrl(props['posterUrl'])} /> : null
    }),
    draw('AudioPlayer', ({ props }) => {
      const url = sanitizeMediaUrl(props['url'])
      return url ? (
        <div className="pa-field">
          {props['description'] && <span className="pa-label">{props['description']}</span>}
          <audio className="pa-media" controls src={url} />
        </div>
      ) : null
    }),
    draw('Row', line('row')),
    draw('Column', line('column')),
    draw('List', ({ props, buildChild }) => {
      const across = props['direction'] === 'horizontal'
      return (
        <div className={cx('pa-list', across && 'across')} style={{ alignItems: FLEX[props['align']] ?? 'stretch' }}>
          {children(props['children']).map((c) => (
            <div key={keyOf(c)}>{child(buildChild, c)}</div>
          ))}
        </div>
      )
    }),
    draw('Card', ({ props, buildChild }) => <div className="pa-card">{child(buildChild, props['child'])}</div>),
    draw('Tabs', TabsView),
    draw('Modal', ModalView),
    draw('Divider', ({ props }) => <div role="separator" aria-orientation={props['axis'] === 'vertical' ? 'vertical' : 'horizontal'} className={cx('pa-divider', props['axis'] === 'vertical' && 'vertical')} />),
    draw('Button', ({ props, buildChild }) => (
      <button type="button" className={cx('btn sm pa-button', props['variant'] === 'primary' && 'primary', props['variant'] === 'borderless' && 'ghost')} disabled={props['isValid'] === false} title={props['validationErrors']?.join(' ') || undefined} onClick={() => props['action']?.()}>
        {child(buildChild, props['child'])}
      </button>
    )),
    draw('TextField', TextFieldView),
    draw('CheckBox', ({ props }) => {
      const on = !!props['value']
      return (
        <div className="pa-field">
          <button type="button" role="checkbox" aria-checked={on} className="pa-check" onClick={() => props['setValue']?.(!on)}>
            <span className={cx('q-mark many', on && 'pa-on')} aria-hidden>
              {on && <Check size={10} />}
            </span>
            <span>{props['label']}</span>
          </button>
          <Trouble errors={props['validationErrors']} />
        </div>
      )
    }),
    draw('ChoicePicker', ChoiceView),
    draw('Slider', ({ props }) => {
      const min = props['min'] ?? 0
      const max = props['max'] ?? 100
      const steps = props['steps']
      return (
        <div className="pa-field">
          <div className="pa-slider-head">
            <span className="pa-label">{props['label']}</span>
            <span className="pa-value">{props['value']}</span>
          </div>
          <input className="pa-slider" type="range" aria-label={props['label'] || 'Value'} min={min} max={max} step={steps ? (max - min) / steps : 'any'} value={Number(props['value'] ?? min)} onChange={(e) => props['setValue']?.(Number(e.target.value))} />
          <Trouble errors={props['validationErrors']} />
        </div>
      )
    }),
    draw('DateTimeInput', DateView)
  ] as never[],
  [...basicCatalog.functions.values()] as never[]
)
