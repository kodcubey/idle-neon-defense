// ---------------------------------------------------------------------------
// Notification center: ONE stack (top-right, just below the HUD top bar).
// - max 3 visible, extra messages queue and appear when a slot frees up
// - a message with the same `key` replaces the visible entry in place ("xN")
// - unlock messages from the same moment are merged into one line
// - the boss banner can hold info toasts; warn toasts still show
// ---------------------------------------------------------------------------

export type NotifyKind = 'info' | 'good' | 'warn'

export type NotifyOptions = {
  kind?: NotifyKind
  key?: string
  ttlMs?: number
}

type Entry = {
  id: number
  msg: string
  kind: NotifyKind
  key?: string
  ttlMs: number
  count: number
  el: HTMLElement | null
  timer: number | null
  fadeTimer: number | null
}

const MAX_VISIBLE = 3
const DEFAULT_TTL_MS = 2500
const WARN_TTL_MS = 4000
const FADE_MS = 150

let stackEl: HTMLElement | null = null
let infoHold = false
let idSeq = 1
const visible: Entry[] = []
const pending: Entry[] = []

// Mounts the single notification stack inside `parent` (the UI layer).
export function mountNotifications(parent: HTMLElement): HTMLElement {
  if (stackEl && stackEl.parentElement) stackEl.remove()
  const el = document.createElement('div')
  el.className = 'ng-notify-stack'
  parent.appendChild(el)
  stackEl = el
  return el
}

// Boss banner: while it is visible, info toasts wait in the queue.
// Warn toasts bypass the hold.
export function setInfoHold(hold: boolean): void {
  infoHold = hold
  if (!hold) pump()
}

export function notify(msg: string, opts: NotifyOptions = {}): void {
  const kind: NotifyKind = opts.kind ?? 'info'
  const ttlMs = opts.ttlMs ?? (kind === 'warn' ? WARN_TTL_MS : DEFAULT_TTL_MS)
  const key = opts.key

  if (key) {
    // Coalesce: replace the visible entry in place and count repeats.
    const shown = visible.find((e) => e.key === key)
    if (shown) {
      shown.msg = msg
      shown.kind = kind
      shown.ttlMs = ttlMs
      shown.count += 1
      paint(shown)
      restartTimer(shown)
      return
    }
    const queued = pending.find((e) => e.key === key)
    if (queued) {
      queued.msg = msg
      queued.kind = kind
      queued.ttlMs = ttlMs
      queued.count += 1
      return
    }
  }

  pending.push({ id: idSeq++, msg, kind, key, ttlMs, count: 1, el: null, timer: null, fadeTimer: null })
  pump()
}

// Several unlocks in the same moment are merged into one line.
export function notifyUnlocked(labels: string[]): void {
  if (labels.length === 0) return
  notify(`Unlocked: ${labels.join(', ')}`, { kind: 'good' })
}

function pump(): void {
  if (!stackEl) return
  while (visible.length < MAX_VISIBLE && pending.length > 0) {
    let idx = 0
    // Boss banner visible: info waits in the queue, but a queued warn may pass it.
    if (infoHold && pending[0].kind !== 'warn') {
      idx = pending.findIndex((e) => e.kind === 'warn')
      if (idx < 0) return
    }
    const next = pending.splice(idx, 1)[0]
    show(next)
  }
}

function show(e: Entry): void {
  if (!stackEl) return
  const node = document.createElement('div')
  e.el = node
  paint(e)
  stackEl.appendChild(node)
  visible.push(e)
  restartTimer(e)
}

function paint(e: Entry): void {
  if (!e.el) return
  e.el.className = `ng-notify ng-notify-${e.kind}`
  e.el.textContent = e.count > 1 ? `${e.msg}  x${e.count}` : e.msg
}

function restartTimer(e: Entry): void {
  if (e.timer !== null) window.clearTimeout(e.timer)
  if (e.fadeTimer !== null) window.clearTimeout(e.fadeTimer)
  e.el?.classList.remove('is-fading')
  e.timer = window.setTimeout(() => {
    e.timer = null
    e.el?.classList.add('is-fading')
    e.fadeTimer = window.setTimeout(() => {
      e.fadeTimer = null
      remove(e)
    }, FADE_MS)
  }, e.ttlMs)
}

function remove(e: Entry): void {
  if (e.timer !== null) window.clearTimeout(e.timer)
  if (e.fadeTimer !== null) window.clearTimeout(e.fadeTimer)
  e.timer = null
  e.fadeTimer = null
  e.el?.remove()
  e.el = null
  const i = visible.indexOf(e)
  if (i >= 0) visible.splice(i, 1)
  pump()
}
