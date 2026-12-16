import type {
  AutoNextWaveMode,
  GameConfig,
  GameSpeed,
  GameState,
  OfflineProgressResult,
  RunSummary,
  Settings,
  SkillCardId,
  TowerUpgradeKey,
  WaveReport,
} from '../types'
import type { NeonGridGame } from '../phaser/createGame'
import type { SimPublic } from '../sim/SimEngine'
import { createNewState } from '../persistence/save'
import { btn, clear, el, hr, kv } from './dom'
import { icon, type IconName } from './icons'
import { formatNumber, formatPaladyumInt, formatPct, formatTimeHhMm, formatTimeHhMmSs, formatTimeMMSS } from './format'
import {
  baseDmg,
  calcPenaltyFactor,
  calcWaveSnapshot,
  clamp,
  critAverageDamageMult,
  effectiveCritParams,
  fireRate,
  isBossWave,
  towerArmorPierceBonus,
  towerEscapeDamageMult,
  towerGoldMult,
  towerMultiShotCount,
  towerRange,
  towerRepairPctPerSec,
  towerEnemySpeedMult,
} from '../sim/deterministic'
import {
  finalizeResearchIfComplete,
  labEffectMult,
  labEffectMultForKey,
  labLevel,
  researchCostPointsForNext,
  researchDurationSecForNext,
  sanitizeLabState,
} from '../labs/labs'
import { calcBaseHPMax } from '../sim/actions'
import { metaUpgradeCostPoints, skillsRespecCostPoints, upgradeCost, upgradeMaxLevel } from '../sim/costs'
import {
  SKILLS,
  TIER1_MAX_UNLOCKS_PER_BRANCH,
  aggregateSkillPassives,
  branchSpentCount,
  branchTier1UnlockedCount,
  tierRequirementCount,
  xpToNext,
  type SkillBranch,
  type SkillId,
} from '../skills/skills'
import { SKILL_CARDS, isSkillCardId } from '../skills/skillCards.ts'
import {
  describeLock,
  describeRule,
  isNewUnlock,
  isRuleUnlocked,
  isUnlocked,
  markUnlocksSeen,
  ruleProgress,
  serializeUnlock,
  unlockProgress,
  UNLOCK_RULES,
  type UnlockId,
} from '../sim/unlocks'
import { mountNotifications, notify, notifyUnlocked, setInfoHold } from './notifications'

export type UIScreen = 'boot' | 'menu' | 'hud' | 'settings' | 'stats' | 'offline'

// Wave-complete countdown bar is class-stepped (no inline styles): 20 steps of 5%.
const AUTO_BAR_STEPS = 20

type UIArgs = {
  root: HTMLElement
  config: GameConfig
  initialState: UIScreen
  offlineResult: OfflineProgressResult
}

export function createUIStateMachine(args: UIArgs) {
  const { root, config } = args
  let resetRequested = false

  let upgradesTab: 'attack' | 'defense' | 'utility' = 'attack'
  let skillsTab: SkillBranch = 'attack'
  let skillsSelectedId: SkillId | null = null

  // (Notification center: see ./notifications.ts — mounted on the UI layer below.)

  // In dev/HMR or accidental re-init, multiple UI layers can stack and swallow clicks.
  // Reset the UI root so only one active layer exists.
  clear(root)

  // Some runtimes end up not dispatching native 'click' for pointer interactions.
  // Bridge pointer interactions -> onclick for our UI buttons, and suppress the follow-up
  // native click to avoid double-firing when native click *does* occur.
  // IMPORTANT: Do not fire on pointerdown; it breaks scrolling on touch devices.
  if (!(root as any).__ngBtnBridgeInstalled) {
    ;(root as any).__ngBtnBridgeInstalled = true
    const lastSyntheticAt = new WeakMap<HTMLButtonElement, number>()
    const activePointer = new Map<number, { button: HTMLButtonElement; x: number; y: number; moved: boolean }>()
    const MOVE_PX = 8

    root.addEventListener(
      'pointerdown',
      (e) => {
        const pe = e as PointerEvent
        if (!pe.isPrimary) return
        if (typeof pe.button === 'number' && pe.button !== 0) return

        const target = pe.target as Element | null
        const button = target?.closest?.('button[data-ng-btn="1"]') as HTMLButtonElement | null
        if (!button || button.disabled) return

        // Track pointer so we can synthesize a click on pointerup
        // only if the gesture didn't turn into a scroll.
        activePointer.set(pe.pointerId, { button, x: pe.clientX, y: pe.clientY, moved: false })
      },
      true,
    )

    root.addEventListener(
      'pointermove',
      (e) => {
        const pe = e as PointerEvent
        const rec = activePointer.get(pe.pointerId)
        if (!rec) return
        const dx = pe.clientX - rec.x
        const dy = pe.clientY - rec.y
        if (Math.hypot(dx, dy) >= MOVE_PX) rec.moved = true
      },
      true,
    )

    const endPointer = (pe: PointerEvent, cancelled: boolean) => {
      const rec = activePointer.get(pe.pointerId)
      if (!rec) return
      activePointer.delete(pe.pointerId)
      if (cancelled) return
      if (rec.moved) return

      // Prevent focus/selection quirks and help avoid an additional native click.
      pe.preventDefault()

      lastSyntheticAt.set(rec.button, performance.now())
      const handler = rec.button.onclick
      if (handler) {
        handler.call(rec.button, new MouseEvent('click', { bubbles: true, cancelable: true, view: window }) as any)
      }
    }

    root.addEventListener(
      'pointerup',
      (e) => endPointer(e as PointerEvent, false),
      true,
    )

    root.addEventListener(
      'pointercancel',
      (e) => endPointer(e as PointerEvent, true),
      true,
    )

    root.addEventListener(
      'click',
      (e) => {
        const target = e.target as Element | null
        const button = target?.closest?.('button[data-ng-btn="1"]') as HTMLButtonElement | null
        if (!button) return

        const t = lastSyntheticAt.get(button)
        if (!t) return
        if (performance.now() - t > 800) return

        // Swallow the native click; we've already invoked onclick on pointerdown.
        e.preventDefault()
        e.stopImmediatePropagation()
        lastSyntheticAt.delete(button)
      },
      true,
    )
  }

  // (Intentionally no debug/test logging in production UI.)

  const layer = el('div', 'ui-layer')
  root.appendChild(layer)

  let game: NeonGridGame | null = null
  let lastState: GameState | null = null
  let lastSim: SimPublic | null = null

  let screen: UIScreen = args.initialState

  // Boot auto-advance timer (must be cancellable: the offline modal opens right
  // after startup and the boot timer must not flip the screen to 'menu').
  let bootTimerId: number | null = null

  // True while the offline progress modal is open. app.ts skips persistence while
  // this is true so the pending offline reward cannot be overwritten.
  let offlineModalOpen = false

  function isOfflinePending(): boolean {
    return offlineModalOpen
  }

  // Every tower upgrade track (used for NEW badges + marking tracks as seen).
  const ALL_TRACK_KEYS: TowerUpgradeKey[] = [
    'damage',
    'fireRate',
    'crit',
    'multiShot',
    'armorPierce',
    'baseHP',
    'slow',
    'fortify',
    'repair',
    'range',
    'gold',
  ]

  // Unseen track unlocks captured when the HUD is entered (NEW badge for this run).
  let newTrackBadgeKeys = new Set<TowerUpgradeKey>()

  // Persist "seen" flags for NEW badges (same path as other state changes).
  function markSeen(ids: UnlockId[]) {
    if (!game) return
    const s = game.getSnapshot()
    if (!s.unlocks) return
    const granted = s.unlocks.granted ?? []
    const seen = s.unlocks.seen ?? []
    const additions = ids.map(serializeUnlock).filter((k) => granted.includes(k) && !seen.includes(k))
    if (additions.length === 0) return
    game.setSnapshot(markUnlocksSeen(s, ids))
    lastState = game.getSnapshot()
  }

  function newTag(): HTMLElement {
    const tag = el('span', 'ng-new-tag')
    tag.textContent = 'NEW'
    return tag
  }

  // Reusable locked-state badge: 16px lock + LOCKED + requirement + mini 4px bar.
  // Interactive badges (default) open the "Locked" modal on click.
  function lockBadge(id: UnlockId, st: GameState, interactive = true): HTMLElement {
    const box: HTMLElement = interactive ? btn('', 'ng-lock-badge ng-lock-badge-btn') : el('div', 'ng-lock-badge')

    const ic = el('span', 'ng-lock-badge-icon')
    ic.innerHTML = icon('lock', 16)
    const title = el('span', 'ng-lock-badge-title')
    title.textContent = 'Locked'
    const req = el('span', 'ng-lock-badge-req')
    req.textContent = describeLock(id)
    box.append(ic, title, req)

    const prog = unlockProgress(st, id)
    if (prog) {
      const wrap = el('span', 'ng-lock-badge-progress')
      const bar = document.createElement('progress')
      bar.className = 'ng-lock-badge-bar'
      bar.max = Math.max(1, prog.target)
      bar.value = Math.max(0, Math.min(prog.current, prog.target))
      const num = el('span', 'mono ng-lock-badge-num')
      num.textContent = `${Math.min(prog.current, prog.target)}/${prog.target}`
      wrap.append(bar, num)
      box.appendChild(wrap)
    }

    if (interactive) {
      ;(box as HTMLButtonElement).onclick = (ev) => {
        ev.stopPropagation()
        showLockedModal(id)
      }
    }
    return box
  }

  // Small "Locked" modal: requirement, current progress, Close.
  function showLockedModal(id: UnlockId) {
    const st = game?.getSnapshot() ?? lastState

    const modal = el('div', 'panel ng-screen-modal ng-lock-modal')
    const h = el('div', 'panel-header')
    h.textContent = 'Locked'

    const b = el('div', 'panel-body ng-screen-body')

    if (st) b.appendChild(lockBadge(id, st, false))

    const prog = st ? unlockProgress(st, id) : null
    if (prog) {
      const line = el('div', 'mono ng-lock-modal-progress')
      line.textContent = `Progress: ${Math.min(prog.current, prog.target)} / ${prog.target} ${prog.unit}`
      b.appendChild(line)
    }

    const row = el('div', 'ng-screen-actions')
    const close = btn('Close', 'btn btn-primary')
    row.appendChild(close)
    b.appendChild(row)

    const overlay = mountModal(modal)
    close.onclick = () => overlay.remove()
    overlay.addEventListener('pointerdown', (e) => {
      if (e.target === overlay) overlay.remove()
    })

    modal.append(h, b)
  }

  // PROGRESSION modal: every unlock rule in order, with status + next progress.
  function showProgressionModal() {
    const st = game?.getSnapshot() ?? lastState
    if (!st) return

    const modal = el('div', 'panel ng-screen-modal ng-lock-prog-modal')
    const h = el('div', 'panel-header')
    h.textContent = 'Progression'

    const b = el('div', 'panel-body ng-screen-body')

    const nextRule = UNLOCK_RULES.find((r) => !isRuleUnlocked(st, r))

    const list = el('div', 'ng-lock-prog-list')
    for (const rule of UNLOCK_RULES) {
      const unlocked = isRuleUnlocked(st, rule)
      const isNext = rule === nextRule
      const row = el('div', 'ng-lock-prog-row' + (unlocked ? ' is-unlocked' : '') + (isNext ? ' is-next' : ''))

      const ic = el('span', 'ng-lock-prog-icon')
      ic.innerHTML = unlocked ? icon('check') : icon('lock', 16)

      const main = el('div', 'ng-lock-prog-main')
      const label = el('div', 'ng-lock-prog-label')
      label.textContent = rule.label
      const req = el('div', 'mono ng-lock-prog-req')
      req.textContent = unlocked ? 'Unlocked' : describeRule(rule)
      main.append(label, req)

      if (isNext) {
        const prog = ruleProgress(st, rule)
        if (prog) {
          const wrap = el('div', 'ng-lock-prog-progress')
          const bar = document.createElement('progress')
          bar.className = 'ng-lock-prog-bar'
          bar.max = Math.max(1, prog.target)
          bar.value = Math.max(0, Math.min(prog.current, prog.target))
          const num = el('span', 'mono ng-lock-prog-num')
          num.textContent = `${Math.min(prog.current, prog.target)}/${prog.target} ${prog.unit}`
          wrap.append(bar, num)
          main.appendChild(wrap)
        }
      }

      row.append(ic, main)
      list.appendChild(row)
    }
    b.appendChild(list)

    const row = el('div', 'ng-screen-actions')
    const close = btn('Close', 'btn btn-primary')
    row.appendChild(close)
    b.appendChild(row)

    const overlay = mountModal(modal)
    close.onclick = () => overlay.remove()
    overlay.addEventListener('pointerdown', (e) => {
      if (e.target === overlay) overlay.remove()
    })

    modal.append(h, b)
  }

  const top = el('div', 'hud-top')
  const center = el('div', 'ui-center')
  const bottom = el('div')

  layer.append(top, center, bottom)

  // Notification center: ONE stack (top-right, below the HUD top bar).
  mountNotifications(layer)

  // Single place for persisting UI settings: same mechanism the other settings
  // use (snapshot -> game.setSnapshot; saving happens on state change).
  function patchSettings(patch: Partial<Settings>) {
    if (!game) return
    const s = game.getSnapshot()
    const next = { ...s, settings: { ...s.settings, ...patch } }
    game.setSnapshot(next)
    lastState = game.getSnapshot()
  }

  function setFreshLocalSnapshot(forceMenuPause: boolean) {
    if (!game) return
    const fresh = createNewState(config, Date.now())
    game.setSnapshot(fresh, 'hard')
    lastState = game.getSnapshot()
    if (forceMenuPause) {
      game.setPaused(true)
      screen = 'menu'
    }
  }

  function mountModal(panel: HTMLElement): HTMLDivElement {
    // Create a per-modal full-screen overlay so it can't get "stuck" globally.
    const overlay = el('div')
    overlay.className = 'ng-modal-overlay'
    overlay.style.position = 'absolute'
    overlay.style.inset = '0'
    overlay.style.pointerEvents = 'auto'
    overlay.style.zIndex = '10000'
    root.appendChild(overlay)
    overlay.appendChild(panel)
    return overlay
  }

  async function withLoading<T>(task: () => Promise<T>): Promise<T> {
    const modal = el('div', 'panel')
    modal.style.width = 'min(420px, calc(100vw - 24px))'
    modal.style.pointerEvents = 'auto'

    const h = el('div', 'panel-header')
    h.textContent = 'Loading'
    const b = el('div', 'panel-body')

    const row = el('div')
    row.style.display = 'flex'
    row.style.gap = '10px'
    row.style.alignItems = 'center'

    const spin = el('div')
    spin.className = 'ng-spinner'

    const txt = el('div', 'muted')
    txt.textContent = 'Please wait.'

    row.append(spin, txt)
    b.appendChild(row)
    modal.append(h, b)

    const overlay = mountModal(modal)
    try {
      return await task()
    } finally {
      overlay.remove()
    }
  }

  function cleanupStaleModalOverlays() {
    const overlays = root.querySelectorAll<HTMLDivElement>('.ng-modal-overlay')
    overlays.forEach((o) => {
      // If an overlay ends up empty (e.g., an exception during modal construction),
      // it will swallow all clicks. Remove it defensively.
      if (!o.firstElementChild) o.remove()
    })
  }

  function flashFail(button: HTMLButtonElement) {
    button.classList.add('btn-danger')
    window.setTimeout(() => button.classList.remove('btn-danger'), 260)
  }

  function getSimOrFallback(state: GameState): SimPublic {
    if (lastSim) return lastSim

    const snap = calcWaveSnapshot(state, config)
    return {
      state,
      wave: snap,
      waveTimeSec: 0,
      killed: 0,
      escaped: 0,
      spawnedSoFar: 0,
      enemiesRemaining: snap.spawnCount,
      timeScale: 1,
      paused: true,
      enemies: [],
      projectiles: [],
      bossActive: false,
      bossHpFrac: 0,
      cardCooldowns: [],
      arena: {
        center: { x: 0, y: 0 },
        bounds: { left: 0, top: 0, right: 0, bottom: 0 },
        maxSpawnDist: 1,
        baseHalfSize: 1,
      },
      tower: {
        pos: { x: 0, y: 0 },
        range: 0,
        armorPierce: 0,
        damagePerShot: 0,
        fireRate: 0,
      },
    }
  }

  function computeTowerUIStats(state: GameState) {
    const skills = aggregateSkillPassives(state)

    const lab = sanitizeLabState((state as any).lab)
    const dmgLabMult = labEffectMultForKey(lab, 'damage')
    const frLabMult = labEffectMultForKey(lab, 'fireRate')
    const rangeLabMult = labEffectMultForKey(lab, 'range')

    // Modules feature removed/disabled: keep formulas deterministic without module modifiers.
    const noMods = { critEveryN: Number.POSITIVE_INFINITY, critMult: 1 } as any

    const baseDamage = baseDmg(state.towerUpgrades.damageLevel, config, dmgLabMult)
    const damagePerShot = Math.max(0, baseDamage * skills.dmgMult)
    const crit = effectiveCritParams(state, config, noMods)
    const critAvg = critAverageDamageMult(state, config, noMods)

    const fireRateBase = fireRate(state.towerUpgrades.fireRateLevel, config, frLabMult)
    const fireRateFinal = Math.max(0.1, fireRateBase * (1 + skills.fireRateBonus))

    const rangeBase = towerRange(state.towerUpgrades.rangeLevel, config, rangeLabMult)
    const rangeFinal = Math.max(0, rangeBase)

    const armorPierceBonus = towerArmorPierceBonus(state, config)
    const armorPierceFinal = clamp(config.tower.armorPierce0 + armorPierceBonus + skills.armorPierceBonus, 0, 0.9)

    const baseTargets = towerMultiShotCount(state, config)
    const targetsFinal = Math.max(1, Math.floor(baseTargets))

    const maxHP = Math.max(1, calcBaseHPMax(state, config))
    const repairPct = towerRepairPctPerSec(state, config)

    const slowBaseMult = towerEnemySpeedMult(state, config)
    const slowFinalMult = slowBaseMult

    const escapeDamageMult = towerEscapeDamageMult(state, config)

    const goldMultFinal = Math.max(0, towerGoldMult(state, config))

    const dps = Math.max(0, damagePerShot * fireRateFinal * critAvg)

    return {
      skills,
      dps,

      baseDamage,
      damagePerShot,
      crit,
      critAvg,

      fireRateBase,
      fireRateFinal,

      rangeBase,
      rangeFinal,

      armorPierceBonus,
      armorPierceFinal,

      baseTargets,
      targetsFinal,

      maxHP,
      repairPct,

      slowBaseMult,
      slowFinalMult,

      escapeDamageMult,
      goldMultFinal,
    }
  }

  function setScreen(next: UIScreen) {
    // Cancel a pending boot transition so it cannot override the new screen.
    if (bootTimerId !== null) {
      window.clearInterval(bootTimerId)
      bootTimerId = null
    }
    screen = next
    if (game && (next === 'menu' || next === 'boot' || next === 'offline')) {
      game.setPaused(true)
    }
    if (game && next === 'hud') {
      // Ensure HUD reflects the latest snapshot immediately.
      lastState = game.getSnapshot()

      // Capture unseen track unlocks for the NEW badge, then mark them seen.
      const st = lastState
      newTrackBadgeKeys = new Set<TowerUpgradeKey>(
        st && st.unlocks ? ALL_TRACK_KEYS.filter((key) => isNewUnlock(st, { kind: 'track', key })) : [],
      )
      markSeen(ALL_TRACK_KEYS.map((key) => ({ kind: 'track', key }) as UnlockId))
    }
    render()
  }

  function render() {
    cleanupStaleModalOverlays()

    // Hard guarantee: home-related screens never run gameplay.
    if (game && (screen === 'menu' || screen === 'boot' || screen === 'offline')) {
      game.setPaused(true)
    }

    clear(top)
    clear(center)
    clear(bottom)

    if (screen === 'boot') {
      renderBoot()
      return
    }

    if (screen === 'offline') {
      renderMenu()
      renderHUD(true)
      return
    }

    if (screen === 'menu') {
      renderMenu()
      return
    }

    // In-game / overlays
    renderHUD(screen !== 'hud')

    if (screen === 'settings') renderSettings()
    if (screen === 'stats') renderStats()
  }

  function renderBoot() {
    // A previous boot interval must not survive a re-render.
    if (bootTimerId !== null) {
      window.clearInterval(bootTimerId)
      bootTimerId = null
    }

    const wrap = el('div', 'ng-menu-layout ng-screen ng-screen-boot')

    const title = el('div', 'ng-menu-title ng-screen-title')
    title.textContent = 'NEON GRID'

    const bar = el('div', 'bar ng-screen-boot-bar')
    const fill = el('div', 'fill')
    fill.style.width = '0%'
    bar.appendChild(fill)

    const tip = el('div', 'muted ng-screen-boot-tip')

    const tips = config.ui.tips
    const dayIndex = Math.floor(Date.now() / 86400_000)
    tip.textContent = `Tip: ${tips[dayIndex % tips.length]}`

    wrap.append(title, bar, tip)
    center.appendChild(wrap)

    // Deterministic-ish animation not used for gameplay; purely visual.
    let t = 0
    bootTimerId = window.setInterval(() => {
      t += 0.08
      fill.style.width = `${Math.min(100, t * 100)}%`
      if (t >= 1) {
        if (bootTimerId !== null) window.clearInterval(bootTimerId)
        bootTimerId = null
        setScreen('menu')
      }
    }, 60)
  }

  function renderResourcesBar(stateLike: any) {
    const bar = el('div', 'ng-resources-bar')
    const lvl = Math.max(0, Math.floor(stateLike?.skills?.level ?? 0))
    const xp = Math.max(0, Math.floor(stateLike?.skills?.xp ?? 0))
    const sp = Math.max(0, Math.floor(stateLike?.skills?.skillPoints ?? 0))
    const nextXP = xpToNext(lvl)
    const pal = formatPaladyumInt(Math.max(0, Math.floor(Number(stateLike?.points ?? 0))))
    bar.append(
      kv('Level', String(lvl), true, 'kv-player'),
      kv('XP', `${xp}/${nextXP}`, true, 'kv-player'),
      kv('Skill points', String(sp), true, sp > 0 ? 'kv-special' : undefined),
      kv('Palladium', pal, true, 'kv-special'),
    )
    return bar
  }

  function renderMenu() {
    const layout = el('div', 'ng-menu-layout ng-screen ng-screen-menu')

    const title = el('div', 'ng-menu-title ng-screen-title')
    title.textContent = 'NEON GRID'

    const subtitle = el('div', 'muted ng-screen-subtitle')
    subtitle.textContent = 'Deterministic. No randomness.'

    const resources = el('div', 'ng-screen-resources')
    resources.appendChild(renderResourcesBar(lastState as any))

    const list = el('div', 'ng-menu-actions ng-screen-menu-list')

    const menuBtn = (label: string, iconName: IconName, extraClass?: string) => {
      const b = btn('', 'btn ng-screen-menu-btn' + (extraClass ? ` ${extraClass}` : ''))
      b.textContent = ''

      const ic = el('span', 'ng-btn-icon')
      ic.innerHTML = icon(iconName)

      const tx = el('span', 'ng-btn-label')
      tx.textContent = label

      b.append(ic, tx)
      return b
    }

    // Progressive unlocks: locked state (lock badge on the right) and NEW badge.
    const addLockBadge = (b: HTMLButtonElement, id: UnlockId) => {
      const st = lastState
      if (!st || isUnlocked(st, id)) return
      b.classList.add('is-locked')
      // Non-interactive here: the button itself opens the feature screen, which
      // shows the same badge (clickable) at the top.
      b.appendChild(lockBadge(id, st, false))
    }

    const addNewBadge = (b: HTMLButtonElement, ids: UnlockId[]) => {
      const st = lastState
      if (!st) return
      if (!ids.some((id) => isNewUnlock(st, id))) return
      b.appendChild(newTag())
    }

    const newRun = menuBtn('New Run', 'play')
    newRun.onclick = () => {
      if (!game) return
      game.newRun()
      setScreen('hud')
    }

    const skills = menuBtn('Skills', 'skills')
    {
      const sp = Math.max(0, Math.floor((lastState as any)?.skills?.skillPoints ?? 0))
      if (sp > 0) {
        const badge = el('span', 'ng-menu-badge')
        badge.textContent = sp >= 100 ? '99+' : String(sp)
        skills.appendChild(badge)
      }
    }
    skills.onclick = () => {
      void (async () => {
        if (game) game.setPaused(true)
        await showSkillsModal()
      })()
    }
    addLockBadge(skills, { kind: 'feature', id: 'skillTree' })
    addNewBadge(skills, [{ kind: 'feature', id: 'skillTree' }])

    const skillCardsBtn = menuBtn('Skill Cards', 'cards')
    skillCardsBtn.onclick = () => {
      void (async () => {
        if (game) game.setPaused(true)
        await showSkillCardsModal()
      })()
    }
    // NEW when any card or card slot is unlocked but not looked at yet.
    addNewBadge(skillCardsBtn, [
      ...([1, 2, 3] as const).map((slot) => ({ kind: 'cardSlot', slot }) as UnlockId),
      ...SKILL_CARDS.map((c) => ({ kind: 'card', id: c.id }) as UnlockId),
    ])

    const labBtn = menuBtn('Lab', 'labs')
    labBtn.onclick = () => {
      void (async () => {
        if (game) game.setPaused(true)
        await showLabsModal()
      })()
    }
    addLockBadge(labBtn, { kind: 'feature', id: 'labs' })
    addNewBadge(labBtn, [{ kind: 'feature', id: 'labs' }])

    const stats = menuBtn('Stats', 'stats')
    stats.onclick = () => {
      if (game) game.setPaused(true)
      showStatsModal()
    }

    const settings = menuBtn('Settings', 'settings')
    settings.onclick = () => {
      if (game) game.setPaused(true)
      showSettingsModal()
    }

    const how = menuBtn('How to Play', 'help')
    how.onclick = () => {
      if (game) game.setPaused(true)
      showHowToPlayModal()
    }

    const tower = menuBtn('Tower', 'dps')
    tower.onclick = () => {
      if (game) game.setPaused(true)
      showTowerModal()
    }

    const metaUpg = menuBtn('Meta Upgrades', 'upgrades')
    metaUpg.onclick = () => {
      if (!lastState) return
      void showMetaUpgradesModal()
    }

    const progression = menuBtn('Progression', 'level')
    progression.onclick = () => {
      if (game) game.setPaused(true)
      showProgressionModal()
    }

    list.append(newRun, metaUpg, progression, skills, skillCardsBtn, labBtn, tower, stats, settings, how)

    const ver = el('div', 'muted mono ng-screen-version')
    ver.textContent = `v${config.version}`

    layout.append(title, subtitle, resources, list, ver)
    center.appendChild(layout)
  }

  async function showMetaUpgradesModal() {
    if (!lastState || !game) return

    const modal = el('div', 'panel ng-meta-modal')

    const h = el('div', 'panel-header')
    const title = el('div', 'ng-meta-title')
    title.textContent = 'Meta Upgrades'
    const close = btn('Close', 'btn')
    const overlay = mountModal(modal)
    close.onclick = () => {
      overlay.remove()
      render()
    }
    h.append(title, close)

    const b = el('div', 'panel-body ng-meta-body')

    const bal = renderResourcesBar(lastState as any)
    bal.classList.add('ng-meta-balance')

    const top = el('div', 'ng-meta-top')
    const tabs = renderUpgradesTabs(() => {
      overlay.remove()
      void showMetaUpgradesModal()
    })
    tabs.classList.add('ng-meta-tabs')
    top.append(bal, tabs)
    b.append(top)

    const levelOf = (key: TowerUpgradeKey) => {
      const m = (lastState as any).towerMetaUpgrades
      if (!m) return 1
      switch (key) {
        case 'damage':
          return m.damageLevel
        case 'fireRate':
          return m.fireRateLevel
        case 'crit':
          return m.critLevel
        case 'multiShot':
          return m.multiShotLevel
        case 'armorPierce':
          return m.armorPierceLevel
        case 'range':
          return m.rangeLevel
        case 'baseHP':
          return m.baseHPLevel
        case 'slow':
          return m.slowLevel
        case 'fortify':
          return m.fortifyLevel
        case 'repair':
          return m.repairLevel
        case 'gold':
          return m.goldLevel
      }
    }

    const renderMetaRow = (label: string, key: TowerUpgradeKey) => {
      const level = Math.max(1, Math.floor(levelOf(key)))
      const maxL = upgradeMaxLevel(key, config)
      const atMax = level >= maxL
      const nextCost = atMax ? 'MAX' : formatNumber(metaUpgradeCostPoints(key, level, config), lastState?.settings.numberFormat ?? 'suffix')

      const row = el('div', 'ng-meta-row')

      const head = el('div', 'ng-meta-row-head')
      const name = el('div', 'ng-meta-row-title')
      name.textContent = label
      const lvl = el('div', 'muted mono ng-meta-row-level')
      lvl.textContent = `Lv ${level}${Number.isFinite(maxL) ? ` / ${maxL}` : ''}`
      head.append(name, lvl)

      const body = el('div', 'ng-meta-row-body')

      const controls = el('div', 'ng-meta-controls')
      const b1 = btn('+1', 'btn')
      const b10 = btn('+10', 'btn')
      const bM = btn('+Max', 'btn')

      const points = Math.max(0, Number((lastState as any)?.points ?? 0))
      const canAffordMetaN = (n: number) => {
        if (atMax) return false
        let total = 0
        for (let i = 0; i < n; i++) {
          const L = level + i
          if (L >= maxL) return false
          total += metaUpgradeCostPoints(key, L, config)
          if (!Number.isFinite(total) || points < total) return false
        }
        return true
      }

      if (atMax) {
        b1.disabled = true
        b10.disabled = true
        bM.disabled = true
      } else {
        b1.disabled = !canAffordMetaN(1)
        b10.disabled = !canAffordMetaN(10)
        bM.disabled = !canAffordMetaN(1)
      }

      const affordable = !atMax && canAffordMetaN(1)
      const info = el('div', 'ng-meta-row-info')
      const costLabel = el('div', 'muted ng-meta-row-label')
      costLabel.textContent = 'Next cost'
      const costVal = el('div', 'mono ng-meta-row-cost' + (affordable ? ' is-affordable' : ''))
      costVal.textContent = String(nextCost)
      info.append(costLabel, costVal)

      const doBuy = async (amt: 1 | 10 | 'max', elBtn: HTMLButtonElement) => {
        if (!game) {
          flashFail(elBtn)
          return
        }
        const g = game

        let buyOk = false
        await withLoading(async () => {
          buyOk = Boolean((g as any).buyMetaUpgrade?.(key, amt))
          if (!buyOk) return

          // No persistence by design.
          lastState = g.getSnapshot()
        })

        if (!buyOk) {
          flashFail(elBtn)
          return
        }

        overlay.remove()
        void showMetaUpgradesModal()
      }

      b1.onclick = () => void doBuy(1, b1)
      b10.onclick = () => void doBuy(10, b10)
      bM.onclick = () => void doBuy('max', bM)

      controls.append(b1, b10, bM)
      body.append(info, controls)
      row.append(head, body)
      return row
    }

    if (upgradesTab === 'attack') {
      b.append(renderMetaRow('Damage', 'damage'))
      b.append(renderMetaRow('Attack speed', 'fireRate'))
      b.append(renderMetaRow('Crit', 'crit'))
      b.append(renderMetaRow('Multi-shot', 'multiShot'))
      b.append(renderMetaRow('Armor piercing', 'armorPierce'))
    } else if (upgradesTab === 'defense') {
      b.append(renderMetaRow('Base HP', 'baseHP'))
      b.append(renderMetaRow('Slow field', 'slow'))
      b.append(renderMetaRow('Fortify (escape reduction)', 'fortify'))
      b.append(renderMetaRow('Repair (regen)', 'repair'))
    } else {
      b.append(renderMetaRow('Range', 'range'))
      b.append(renderMetaRow('Gold finder', 'gold'))
    }

    modal.append(h, b)

    overlay.addEventListener('pointerdown', (e) => {
      if (e.target === overlay) overlay.remove()
    })
  }

  function renderSkillsTabs(onChange: (b: SkillBranch) => void) {
    const row = el('div', 'stack')
    const mk = (label: string, key: SkillBranch) => {
      const b = btn(label, 'btn')
      b.classList.toggle('is-selected', skillsTab === key)
      b.onclick = () => {
        skillsTab = key
        onChange(key)
      }
      return b
    }
    row.append(mk('Attack', 'attack'), mk('Defense', 'defense'), mk('Utility', 'utility'))
    return row
  }

  async function showLabsModal() {
    if (!lastState || !game) return
    const g = game

    // Finalize completed research on open.
    g.finalizeLabs()
    const state = g.getSnapshot()
    lastState = state

    const modal = el('div', 'panel ng-lab-modal')

    const overlay = mountModal(modal)
    let closed = false
    let tickId: number | null = null
    const cleanup = () => {
      if (closed) return
      closed = true
      if (tickId !== null) {
        window.clearInterval(tickId)
        tickId = null
      }
    }

    const h = el('div', 'panel-header')
    const title = el('div', 'ng-lab-title')
    title.textContent = 'Lab'
    const close = btn('Close', 'btn')
    close.onclick = () => {
      cleanup()
      overlay.remove()
      render()
    }
    h.append(title, close)

    const b = el('div', 'panel-body ng-lab-body')

    // Progressive unlocks: labs open after 4 completed runs.
    if (!isUnlocked(state, { kind: 'feature', id: 'labs' })) {
      b.appendChild(lockBadge({ kind: 'feature', id: 'labs' }, state))
    }
    markSeen([{ kind: 'feature', id: 'labs' }])

    const nowUTC = Date.now()
    const lab = finalizeResearchIfComplete(sanitizeLabState((state as any).lab), nowUTC)
    const active = lab?.research ?? null

    const bal = renderResourcesBar(state as any)
    bal.classList.add('ng-lab-balance')

    const sepEl = () => el('span', 'ng-lab-sep')
    const monoSpan = (text: string) => {
      const s = el('span', 'mono')
      s.textContent = text
      return s
    }

    const labPanel = el('div', 'ng-lab-panel')
    const labHead = el('div', 'ng-lab-head')
    const labHeadTitle = el('div', 'ng-lab-head-title')
    labHeadTitle.textContent = 'Research'
    const labHeadNote = el('div', 'muted ng-lab-head-note')
    labHeadNote.append(
      document.createTextNode('Research runs in real time'),
      sepEl(),
      document.createTextNode('Costs Palladium'),
    )
    labHead.append(labHeadTitle, labHeadNote)
    labPanel.append(labHead)

    b.append(bal, labPanel)

    const labelForKey: Record<TowerUpgradeKey, string> = {
      damage: 'Damage',
      fireRate: 'Fire rate',
      crit: 'Crit',
      multiShot: 'Multi-shot',
      armorPierce: 'Armor piercing',
      baseHP: 'Base HP',
      slow: 'Slow',
      fortify: 'Fortify',
      repair: 'Repair',
      range: 'Range',
      gold: 'Gold',
    }

    const fmtCoef = (v: number): string => {
      const a = Math.abs(v)
      if (!Number.isFinite(v)) return '0'
      if (a === 0) return '0'
      if (a < 0.001) return v.toExponential(2)
      if (a < 0.1) return v.toFixed(4)
      return v.toFixed(3)
    }

    const arrowHtml = `<span class="ng-lab-arrow">${icon('arrow-right')}</span>`
    const sepHtml = '<span class="ng-lab-sep"></span>'

    const coefHtml = (key: TowerUpgradeKey, multNow: number, multNext: number): string => {
      const m0 = Math.max(0, multNow)
      const m1 = Math.max(0, multNext)
      const pair = (v0: number, v1: number) =>
        `<span class="mono">${fmtCoef(v0)}</span>${arrowHtml}<span class="mono">${fmtCoef(v1)}</span>`
      switch (key) {
        case 'damage': {
          const base = config.progression.dmgGrowthD
          return `Growth: ${pair(base * m0, base * m1)}`
        }
        case 'fireRate': {
          const base = config.progression.fireRateLogK
          return `Rate: ${pair(base * m0, base * m1)}`
        }
        case 'range': {
          const base = config.tower.rangeGrowth
          return `Per level: ${pair(base * m0, base * m1)}`
        }
        case 'baseHP': {
          const base = config.tower.baseHPGrowth
          return `Growth: ${pair(base * m0, base * m1)}`
        }
        case 'armorPierce': {
          const base = config.tower.upgrades.armorPiercePerLevel
          return `Per level: ${pair(base * m0, base * m1)}`
        }
        case 'slow': {
          const base = config.tower.upgrades.slowPerLevel
          return `Per level: ${pair(base * m0, base * m1)}`
        }
        case 'fortify': {
          const base = config.tower.upgrades.fortifyPerLevel
          return `Per level: ${pair(base * m0, base * m1)}`
        }
        case 'repair': {
          const base = config.tower.upgrades.repairPctPerSecPerLevel
          return `Per level: ${pair(base * m0, base * m1)}`
        }
        case 'gold': {
          const base = config.tower.upgrades.goldMultPerLevel
          return `Per level: ${pair(base * m0, base * m1)}`
        }
        case 'crit': {
          const baseReduce = config.tower.upgrades.critEveryNReducePerLevel
          const baseMult = config.tower.upgrades.critMultPerLevel
          return `Every: ${pair(baseReduce * m0, baseReduce * m1)}${sepHtml}Multiplier: ${pair(baseMult * m0, baseMult * m1)}`
        }
        case 'multiShot': {
          return `Level multiplier: <span class="mono">x${m0.toFixed(2)}</span>${arrowHtml}<span class="mono">x${m1.toFixed(2)}</span>`
        }
      }
    }

    const groups: Array<{ title: string; keys: TowerUpgradeKey[] }> = [
      { title: 'Attack', keys: ['damage', 'fireRate', 'crit', 'multiShot', 'armorPierce'] },
      { title: 'Defense', keys: ['baseHP', 'slow', 'fortify', 'repair'] },
      { title: 'Utility', keys: ['range', 'gold'] },
    ]

    const makeRow = (key: TowerUpgradeKey) => {
      const row = el('div', 'ng-lab-row')

      const level = labLevel(lab, key)
      const multNow = labEffectMultForKey(lab, key)
      const multNext = labEffectMult(level + 1)

      const head = el('div', 'ng-lab-row-head')
      const name = el('div', 'ng-lab-row-name')
      name.textContent = labelForKey[key]
      const lvl = el('div', 'muted mono ng-lab-row-level')
      lvl.textContent = `Lv ${level}`
      head.append(name, lvl)

      const coef = el('div', 'muted ng-lab-row-coef')
      coef.innerHTML = coefHtml(key, multNow, multNext)

      const actions = el('div', 'ng-lab-row-actions')

      const isActive = active && active.key === key
      const busyOther = !!active && active.key !== key

      if (isActive) {
        const line = el('div', 'muted ng-lab-row-meta')
        const remainingSpan = el('span', 'mono')
        const renderRemaining = () => {
          const rSec = Math.max(0, Math.floor(((active?.endsAtUTC ?? 0) - Date.now()) / 1000))
          remainingSpan.textContent = formatTimeHhMmSs(rSec)
        }
        line.append(
          document.createTextNode('Research in progress'),
          sepEl(),
          document.createTextNode('Remaining:'),
          remainingSpan,
        )

        // Live countdown while modal is open.
        renderRemaining()
        if (tickId === null) {
          tickId = window.setInterval(() => {
            if (closed) return
            if (!active) return
            if (Date.now() >= active.endsAtUTC) {
              // Finalize + refresh modal so levels update instantly.
              g.finalizeLabs()
              cleanup()
              overlay.remove()
              void showLabsModal()
              return
            }
            renderRemaining()
          }, 1000)
        }

        actions.append(line)
      } else {
        const costPoints = researchCostPointsForNext(lab, key)
        const durSec = researchDurationSecForNext(lab, key)

        const line = el('div', 'muted ng-lab-row-meta')
        line.append(
          document.createTextNode('Next:'),
          monoSpan(formatTimeHhMmSs(durSec)),
          sepEl(),
          document.createTextNode('Cost:'),
          monoSpan(formatPaladyumInt(costPoints)),
          document.createTextNode('Palladium'),
        )

        const startBtn = btn('Start Research', 'btn btn-primary')
        startBtn.disabled = busyOther
        startBtn.onclick = () => {
          const r = g.startLabResearch(key)
          if (!r.ok) {
            notify(r.reason ?? 'Cannot start research.', { kind: 'warn' })
            return
          }
          notify(`${labelForKey[key]} research started.`, { kind: 'good' })
          overlay.remove()
          void showLabsModal()
        }

        actions.append(line, startBtn)

        if (busyOther) {
          const busy = el('div', 'muted ng-lab-row-note')
          busy.textContent = `Busy: ${labelForKey[active.key]} research in progress.`
          actions.appendChild(busy)
        }
      }

      row.append(head, coef, actions)
      return row
    }

    for (const gDef of groups) {
      const section = el('div', 'ng-lab-section')
      const head = el('div', 'ng-lab-section-title')
      head.textContent = gDef.title
      section.appendChild(head)

      for (const key of gDef.keys) section.appendChild(makeRow(key))
      b.appendChild(section)
    }

    modal.append(h, b)
    overlay.addEventListener('pointerdown', (e) => {
      if (e.target === overlay) {
        cleanup()
        overlay.remove()
      }
    })
  }

  async function showSkillsModal() {
    if (!lastState || !game) return
    const g = game
    // Finalize completed Lab research (uses absolute UTC timestamps).
    g.finalizeLabs()
    const state = g.getSnapshot()
    lastState = state

    const modal = el('div', 'panel ng-skills-modal')
    modal.style.width = 'min(920px, calc(100vw - 20px))'
    modal.style.pointerEvents = 'auto'

    const overlay = mountModal(modal)

    const h = el('div', 'panel-header')
    const title = el('div')
    title.textContent = 'Skills'
    const close = btn('Close', 'btn')
    close.onclick = () => {
      overlay.remove()
      render()
    }
    h.append(title, close)

    const b = el('div', 'panel-body')
    // Progressive unlocks: the skill tree opens after the first completed run.
    if (!isUnlocked(state, { kind: 'feature', id: 'skillTree' })) {
      b.appendChild(lockBadge({ kind: 'feature', id: 'skillTree' }, state))
    }
    markSeen([{ kind: 'feature', id: 'skillTree' }])
    const topRow = el('div', 'ng-skills-top')

    const sp = Math.max(0, Math.floor(state.skills?.skillPoints ?? 0))

    const bal = renderResourcesBar(state as any)

    const tabs = renderSkillsTabs(() => {
      skillsSelectedId = null
      overlay.remove()
      void showSkillsModal()
    })
    tabs.classList.add('ng-skills-tabs')

    const respecCostNow = skillsRespecCostPoints(Math.max(0, Math.floor(state.skills?.respecCount ?? 0)))
    const respecBtn = btn(`Respec (${formatPaladyumInt(respecCostNow)})`, 'btn')
    respecBtn.onclick = () => {
      const nextCost = skillsRespecCostPoints(Math.max(0, Math.floor(state.skills?.respecCount ?? 0)))
      const ok = window.confirm(`Reset all skills?\nCost: ${formatPaladyumInt(nextCost)} Palladium. The cost rises each use.`)
      if (!ok) return
      const r = g.respecSkills()
      if (!r.ok) {
        notify(`Not enough Palladium. Respec cost: ${formatPaladyumInt(r.cost)}`, { kind: 'warn' })
        return
      }
      notify(`Skills reset. Cost: ${formatPaladyumInt(r.cost)}.`, { kind: 'good' })
      skillsSelectedId = null
      overlay.remove()
      void showSkillsModal()
    }

    topRow.append(bal, tabs, respecBtn)
    b.appendChild(topRow)

    const branch = skillsTab
    const spentInBranch = branchSpentCount(state, branch)
    const tier1Unlocked = branchTier1UnlockedCount(state, branch)
    const skillsById = new Map<string, (typeof SKILLS)[number]>()
    for (const s of SKILLS) skillsById.set(s.id, s)
    const info = el('div', 'muted')
    info.style.marginTop = '8px'
    info.textContent = `Branch skills: ${spentInBranch}. Tier 2, 3, 4 need 2, 4, 6 branch skills. Tier 1 cap: ${tier1Unlocked}/${TIER1_MAX_UNLOCKS_PER_BRANCH}.`
    b.appendChild(info)

    // ---------------------------------------------------------------------
    // Skill tree (Diablo-style): one row per tier, SVG edges from `requires`.
    // All coordinates below are computed from the data (nothing hardcoded).
    // ---------------------------------------------------------------------
    const tiers: Array<1 | 2 | 3 | 4> = [1, 2, 3, 4]

    type SkillNodeState = 'locked' | 'ready' | 'available' | 'owned' | 'maxed'
    type SkillReqInfo = { id: string; need: number; met: boolean; name: string }
    type SkillNode = {
      def: (typeof SKILLS)[number]
      id: SkillId
      rank: number
      isMax: boolean
      tierOk: boolean
      tierNeed: number
      t1CapOk: boolean
      reqs: SkillReqInfo[]
      prereqOk: boolean
      canSpend: boolean
      locked: boolean
      buyable: boolean
      state: SkillNodeState
      lockReason: string
      x: number
      y: number
    }

    const rankOf = (id: string): number => {
      const raw = state.skills?.nodes?.[id as SkillId]
      return typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : 0
    }

    const branchSkills = SKILLS.filter((s) => s.branch === branch)

    // Same rules as the previous list / canBuySkill(): tier gate, prerequisites, Tier 1 cap, SP.
    const nodes: SkillNode[] = branchSkills.map((def) => {
      const rank = rankOf(def.id)
      const isMax = rank >= def.maxRank

      const tierNeed = tierRequirementCount(def.tier)
      const tierOk = spentInBranch >= tierNeed

      const canSpend = sp > 0

      const rawReqs = (def as any).requires as undefined | Array<{ id: string; rank?: number }>
      const reqs: SkillReqInfo[] = (rawReqs ?? []).map((r) => {
        const need = Math.max(1, Math.floor(r.rank ?? 1))
        const have = rankOf(r.id)
        return { id: r.id, need, met: have >= need, name: skillsById.get(r.id)?.name ?? r.id }
      })
      const prereqOk = reqs.every((r) => r.met)
      const t1CapOk = def.tier !== 1 || rank > 0 || tier1Unlocked < TIER1_MAX_UNLOCKS_PER_BRANCH
      const locked = !tierOk || !prereqOk || !t1CapOk

      const buyable = !locked && !isMax && canSpend

      const nodeState: SkillNodeState = isMax
        ? 'maxed'
        : locked
          ? 'locked'
          : rank > 0
            ? 'owned'
            : buyable
              ? 'available'
              : 'ready'

      let lockReason = ''
      if (isMax) {
        lockReason = 'Max rank reached.'
      } else if (!tierOk) {
        lockReason = `Requires ${tierNeed} skills in ${branch} to unlock Tier ${def.tier}.`
      } else if (!t1CapOk) {
        lockReason = `Tier 1 cap reached (${TIER1_MAX_UNLOCKS_PER_BRANCH}/${TIER1_MAX_UNLOCKS_PER_BRANCH}) in ${branch}.`
      } else if (!prereqOk) {
        const parts = reqs.filter((r) => !r.met).map((r) => `${r.name}${r.need > 1 ? ` (Rank ${r.need})` : ''}`)
        lockReason = `Requires ${parts.join(', ')}.`
      } else if (!canSpend) {
        lockReason = 'Not enough skill points.'
      }

      return {
        def,
        id: def.id as SkillId,
        rank,
        isMax,
        tierOk,
        tierNeed,
        t1CapOk,
        reqs,
        prereqOk,
        canSpend,
        locked,
        buyable,
        state: nodeState,
        lockReason,
        x: 0,
        y: 0,
      }
    })
    // ---- Layout (computed from the data) ----------------------------------
    const NODE_SIZE = 44 // flat square node
    const NODE_HALF = NODE_SIZE / 2
    const PIP_SIZE = 6
    const PIP_GAP = 2
    const ROW_H = 98
    const LABEL_W = 104
    const PAD_X = 20
    const PAD_TOP = 16
    const PAD_BOTTOM = 16
    const X_STEP = 72
    const MIN_W = 520

    const byTier: Record<1 | 2 | 3 | 4, SkillNode[]> = { 1: [], 2: [], 3: [], 4: [] }
    for (const n of nodes) byTier[n.def.tier].push(n)

    const maxPerRow = Math.max(1, ...tiers.map((t) => byTier[t].length))
    const svgW = Math.max(MIN_W, LABEL_W + PAD_X * 2 + maxPerRow * X_STEP)
    const svgH = PAD_TOP + PAD_BOTTOM + tiers.length * ROW_H

    const areaLeft = LABEL_W + PAD_X
    const areaRight = svgW - PAD_X
    const usable = Math.max(1, areaRight - areaLeft)

    const placed: SkillNode[] = []
    for (const tier of tiers) {
      const row = byTier[tier]
      if (row.length === 0) continue

      if (tier > 1) {
        // Order by parent x so children stay near their parents (fewer crossing edges).
        const xById = new Map<string, number>()
        for (const p of placed) xById.set(p.id, p.x)

        const orderIndex = new Map<SkillNode, number>()
        row.forEach((n, i) => orderIndex.set(n, i))

        const fallbackX = (n: SkillNode) => areaLeft + (usable * ((orderIndex.get(n) ?? 0) + 0.5)) / row.length
        const sortKey = (n: SkillNode) => {
          const xs = n.reqs.map((r) => xById.get(r.id)).filter((v): v is number => typeof v === 'number')
          return xs.length > 0 ? Math.min(...xs) : fallbackX(n)
        }

        row.sort((n1, n2) => {
          const k1 = sortKey(n1)
          const k2 = sortKey(n2)
          if (k1 !== k2) return k1 - k2
          return (orderIndex.get(n1) ?? 0) - (orderIndex.get(n2) ?? 0)
        })
        // Tier 1 nodes keep their array order (roots).
      }

      const count = row.length
      const cy = PAD_TOP + (tier - 1) * ROW_H + NODE_HALF + 14
      for (let i = 0; i < count; i++) {
        const x =
          count === 1 ? areaLeft + usable / 2 : areaLeft + NODE_HALF + ((usable - 2 * NODE_HALF) * i) / (count - 1)
        row[i].x = Math.round(x)
        row[i].y = Math.round(cy)
      }
      placed.push(...row)
    }

    const nodeById = new Map<string, SkillNode>()
    for (const n of nodes) nodeById.set(n.id, n)

    // ---- SVG (edges first, labels, then nodes on top) ----------------------
    const esc = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

    // Orthogonal elbows: vertical out of the parent, horizontal run, vertical into the child.
    const edgeParts: string[] = []
    for (const n of nodes) {
      for (const req of n.reqs) {
        const parent = nodeById.get(req.id)
        if (!parent) continue

        const cls = `ng-tree-edge ${req.met ? 'ng-tree-edge-met' : 'ng-tree-edge-unmet'}`

        let d: string
        if (Math.abs(n.y - parent.y) < 1) {
          // Same-row parent: plain horizontal segment between the two boxes.
          const dir = n.x >= parent.x ? 1 : -1
          const x1 = parent.x + dir * NODE_HALF
          const x2 = n.x - dir * NODE_HALF
          d = `M${x1.toFixed(1)} ${parent.y.toFixed(1)}H${x2.toFixed(1)}`
        } else {
          const y1 = parent.y + NODE_HALF
          const y2 = n.y - NODE_HALF
          const midY = (y1 + y2) / 2
          d =
            `M${parent.x.toFixed(1)} ${y1.toFixed(1)}` +
            `V${midY.toFixed(1)}` +
            `H${n.x.toFixed(1)}` +
            `V${y2.toFixed(1)}`
        }

        edgeParts.push(`<path class="${cls}" d="${d}" />`)
      }
    }

    const labelParts: string[] = []
    for (const tier of tiers) {
      const need = tierRequirementCount(tier)
      const unlocked = tier === 1 || spentInBranch >= need
      const cy = PAD_TOP + (tier - 1) * ROW_H + ROW_H / 2
      labelParts.push(`<text class="ng-tree-tier-label" x="12" y="${(cy - 1).toFixed(1)}">TIER ${tier}</text>`)
      if (!unlocked) {
        labelParts.push(`<text class="ng-tree-tier-hint" x="12" y="${(cy + 13).toFixed(1)}">(needs ${need} skills)</text>`)
      }
    }

    const nodeParts: string[] = []
    for (const n of nodes) {
      const pipsW = n.def.maxRank * PIP_SIZE + (n.def.maxRank - 1) * PIP_GAP
      const pipX0 = -pipsW / 2
      let pips = ''
      for (let i = 0; i < n.def.maxRank; i++) {
        const px = pipX0 + i * (PIP_SIZE + PIP_GAP)
        pips +=
          `<rect class="ng-tree-pip${i < n.rank ? ' is-on' : ''}" ` +
          `x="${px.toFixed(1)}" y="${NODE_HALF + 8}" width="${PIP_SIZE}" height="${PIP_SIZE}" />`
      }

      nodeParts.push(
        `<g class="ng-tree-node ng-tree-state-${n.state}" data-skill-id="${esc(n.id)}" transform="translate(${n.x}, ${n.y})">` +
          `<rect class="ng-tree-hit" x="${-(NODE_HALF + 8)}" y="${-(NODE_HALF + 8)}" width="${NODE_SIZE + 16}" height="${NODE_SIZE + 16}" />` +
          `<rect class="ng-tree-select" x="${-(NODE_HALF + 3)}" y="${-(NODE_HALF + 3)}" width="${NODE_SIZE + 6}" height="${NODE_SIZE + 6}" />` +
          `<rect class="ng-tree-box" x="${-NODE_HALF}" y="${-NODE_HALF}" width="${NODE_SIZE}" height="${NODE_SIZE}" />` +
          `<g class="ng-tree-icon" transform="translate(-9, -9)">${n.def.icon}</g>` +
          `<g class="ng-tree-pips">${pips}</g>` +
          `</g>`,
      )
    }

    const svgNS = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(svgNS, 'svg')
    svg.setAttribute('class', 'ng-tree-svg')
    svg.setAttribute('width', String(svgW))
    svg.setAttribute('height', String(svgH))
    svg.setAttribute('viewBox', `0 0 ${svgW} ${svgH}`)
    svg.setAttribute('role', 'group')
    svg.setAttribute('aria-label', `Skill tree (${branch})`)
    svg.style.width = `${svgW}px`
    svg.style.height = `${svgH}px`
    svg.style.minWidth = `${svgW}px`
    svg.innerHTML =
      `<g class="ng-tree-edges">${edgeParts.join('')}</g>` +
      `<g class="ng-tree-labels">${labelParts.join('')}</g>` +
      `<g class="ng-tree-nodes">${nodeParts.join('')}</g>`

    const scroll = el('div', 'ng-tree-scroll')
    scroll.appendChild(svg)
    b.appendChild(scroll)

    // ---- Buy (same call as the old list button) ---------------------------
    const buyNode = (n: SkillNode) => {
      if (!n.buyable) {
        notify(n.lockReason || 'Cannot buy skill.', { kind: 'warn' })
        return
      }
      const r = g.buySkill(n.id)
      if (!r.ok) {
        notify(r.reason ?? 'Cannot buy skill.', { kind: 'warn' })
        return
      }
      notify(`Skill unlocked: ${n.def.name}`, { kind: 'good' })
      overlay.remove()
      void showSkillsModal()
    }

    // ---- Info panel below the tree (touch / selected node) ----------------
    const panelWrap = el('div', 'ng-tree-panel')
    panelWrap.style.display = 'none'

    const renderPanel = () => {
      clear(panelWrap)
      const n = skillsSelectedId ? nodeById.get(skillsSelectedId) : undefined
      if (!n) {
        panelWrap.style.display = 'none'
        return
      }
      panelWrap.style.display = 'block'

      const head = el('div', 'ng-tree-panel-head')
      const nm = el('div', 'ng-tree-panel-name')
      nm.textContent = n.def.name
      const rk = el('div', 'ng-tree-panel-rank mono')
      rk.textContent = `${n.rank}/${n.def.maxRank}`
      head.append(nm, rk)

      const desc = el('div', 'muted ng-tree-panel-desc')
      desc.textContent = n.def.description

      panelWrap.append(head, desc)

      if (n.reqs.length > 0) {
        const reqHead = el('div', 'ng-tree-panel-sub')
        reqHead.textContent = 'Requires'
        panelWrap.appendChild(reqHead)

        const reqBox = el('div', 'ng-tree-panel-reqs')
        for (const r of n.reqs) {
          const line = el('div', `ng-tree-panel-req ${r.met ? 'is-met' : 'is-unmet'}`)
          const mark = el('span', 'ng-tree-panel-mark')
          mark.innerHTML = icon(r.met ? 'check' : 'cross')
          line.append(mark, document.createTextNode(`${r.name}${r.need > 1 ? ` (Rank ${r.need})` : ''}`))
          reqBox.appendChild(line)
        }
        panelWrap.appendChild(reqBox)
      }

      if (n.lockReason) {
        const reason = el('div', 'ng-tree-panel-lock')
        reason.textContent = n.lockReason
        panelWrap.appendChild(reason)
      }

      const action = btn(n.isMax ? 'Max' : n.rank > 0 ? 'Rank Up (1 SP)' : 'Unlock (1 SP)', 'btn btn-primary')
      action.disabled = !n.buyable
      action.onclick = () => buyNode(n)
      panelWrap.appendChild(action)
    }

    const setSelected = (id: SkillId | null) => {
      skillsSelectedId = id
      const groups = svg.querySelectorAll<SVGGElement>('.ng-tree-node')
      groups.forEach((gEl) => {
        gEl.classList.toggle('is-selected', gEl.getAttribute('data-skill-id') === id)
      })
      renderPanel()
    }

    // ---- Tooltip (desktop hover) ------------------------------------------
    const tip = el('div', 'ng-tree-tip')
    tip.style.display = 'none'
    overlay.appendChild(tip)

    const reqsHtml = (n: SkillNode) => {
      if (n.reqs.length === 0) return ''
      const lines = n.reqs
        .map(
          (r) =>
            `<div class="ng-tree-tip-req ${r.met ? 'is-met' : 'is-unmet'}">` +
            `<span class="ng-tree-tip-mark">${icon(r.met ? 'check' : 'cross')}</span> ` +
            `Requires: ${esc(r.name)}${r.need > 1 ? ` (Rank ${r.need})` : ''}</div>`,
        )
        .join('')
      return `<div class="ng-tree-tip-reqs">${lines}</div>`
    }

    const tipHtml = (n: SkillNode) =>
      `<div class="ng-tree-tip-name">${esc(n.def.name)}</div>` +
      `<div class="ng-tree-tip-desc">${esc(n.def.description)}</div>` +
      `<div class="ng-tree-tip-rank">Rank <span class="mono">${n.rank}/${n.def.maxRank}</span></div>` +
      reqsHtml(n) +
      (n.lockReason ? `<div class="ng-tree-tip-lock">${esc(n.lockReason)}</div>` : '')

    const moveTip = (ev: PointerEvent) => {
      const rect = tip.getBoundingClientRect()
      let x = ev.clientX + 16
      let y = ev.clientY + 16
      if (x + rect.width > window.innerWidth - 8) x = ev.clientX - rect.width - 16
      if (y + rect.height > window.innerHeight - 8) y = ev.clientY - rect.height - 16
      tip.style.left = `${Math.max(8, x)}px`
      tip.style.top = `${Math.max(8, y)}px`
    }

    const showTip = (n: SkillNode, ev: PointerEvent) => {
      tip.innerHTML = tipHtml(n)
      tip.style.display = 'block'
      moveTip(ev)
    }

    const hideTip = () => {
      tip.style.display = 'none'
    }

    // ---- Node interaction --------------------------------------------------
    let lastPointerType = 'mouse'
    scroll.addEventListener(
      'pointerdown',
      (e) => {
        lastPointerType = (e as PointerEvent).pointerType || 'mouse'
      },
      true,
    )

    const nodeEls = svg.querySelectorAll<SVGGElement>('.ng-tree-node')
    nodeEls.forEach((gEl) => {
      const id = gEl.getAttribute('data-skill-id') as SkillId | null
      const n = id ? nodeById.get(id) : undefined
      if (!n) return

      gEl.addEventListener('pointerenter', (e) => {
        const pe = e as PointerEvent
        if (pe.pointerType && pe.pointerType !== 'mouse') return
        showTip(n, pe)
      })
      gEl.addEventListener('pointermove', (e) => {
        const pe = e as PointerEvent
        if (tip.style.display === 'none') return
        if (pe.pointerType && pe.pointerType !== 'mouse') return
        moveTip(pe)
      })
      gEl.addEventListener('pointerleave', () => hideTip())

      gEl.addEventListener('click', (e) => {
        e.preventDefault()
        const pe = e as PointerEvent
        const pType = pe.pointerType || lastPointerType
        const touchLike = pType === 'touch' || pType === 'pen'

        if (touchLike) {
          // Touch: first tap selects the node; the panel button buys.
          hideTip()
          setSelected(n.id)
          return
        }

        // Mouse: clicking an available node buys 1 rank; otherwise select it (panel).
        if (n.buyable) {
          hideTip()
          buyNode(n)
        } else {
          setSelected(n.id)
        }
      })
    })

    // Keep the panel visible across modal re-opens (e.g. after buying / switching back).
    if (skillsSelectedId && nodeById.has(skillsSelectedId)) {
      setSelected(skillsSelectedId)
    } else {
      skillsSelectedId = null
      renderPanel()
    }

    b.appendChild(panelWrap)
    modal.append(h, b)

    overlay.addEventListener('pointerdown', (e) => {
      if (e.target === overlay) overlay.remove()
    })
  }

  async function showSkillCardsModal() {
    if (!lastState || !game) return
    const g = game
    // Finalize completed Lab research (uses absolute UTC timestamps).
    g.finalizeLabs()
    const state = g.getSnapshot()
    lastState = state

    // Progressive unlocks: NEW badges for this session, then mark cards + slots seen.
    const cardSlotIds: UnlockId[] = ([1, 2, 3] as const).map((s) => ({ kind: 'cardSlot', slot: s }) as UnlockId)
    const allCardIds: UnlockId[] = SKILL_CARDS.map((c) => ({ kind: 'card', id: c.id }) as UnlockId)
    const newCards = new Set(SKILL_CARDS.filter((c) => isNewUnlock(state, { kind: 'card', id: c.id })).map((c) => c.id))
    const newSlots = new Set(([1, 2, 3] as const).filter((s) => isNewUnlock(state, { kind: 'cardSlot', slot: s })))
    markSeen([...cardSlotIds, ...allCardIds])

    const modal = el('div', 'panel ng-cards-modal')

    const overlay = mountModal(modal)

    const h = el('div', 'panel-header')
    const title = el('div', 'ng-cards-title')
    title.textContent = 'Skill Cards'
    const close = btn('Close', 'btn')
    close.onclick = () => {
      overlay.remove()
      render()
    }
    h.append(title, close)

    const b = el('div', 'panel-body ng-cards-body')

    const topRow = el('div', 'ng-skills-top ng-cards-top')
    const bal = renderResourcesBar(state as any)
    const hint = el('div', 'muted ng-cards-hint')
    hint.textContent = 'Equip up to 3 cards. No cost to equip/unequip.'
    topRow.append(bal, hint)
    b.appendChild(topRow)

    const eq = (state as any).skillCardsEquipped as Record<number, string | null> | undefined
    const equipped: Record<1 | 2 | 3, string | null> = {
      1: (eq && typeof eq === 'object' ? eq[1] : null) ?? null,
      2: (eq && typeof eq === 'object' ? eq[2] : null) ?? null,
      3: (eq && typeof eq === 'object' ? eq[3] : null) ?? null,
    }

    const equippedSlotOf = (id: string): number | null => {
      for (const s of [1, 2, 3] as const) if (equipped[s] === id) return s
      return null
    }

    const firstEmptySlot = (): 1 | 2 | 3 | null => {
      for (const s of [1, 2, 3] as const) if (!equipped[s] && isUnlocked(state, { kind: 'cardSlot', slot: s })) return s
      return null
    }

    const slotsRow = el('div', 'ng-cards-slots')

    for (const s of [1, 2, 3] as const) {
      const box = el('div', 'ng-cards-slot')
      const hh = el('div', 'ng-cards-slot-head')
      hh.textContent = `Slot ${s}`
      const bb = el('div', 'ng-cards-slot-body')

      // Progressive unlocks: a locked slot gets a dashed border and the lock badge.
      if (!isUnlocked(state, { kind: 'cardSlot', slot: s })) {
        box.classList.add('is-locked')
        bb.appendChild(lockBadge({ kind: 'cardSlot', slot: s }, state))
        box.append(hh, bb)
        slotsRow.appendChild(box)
        continue
      }

      if (newSlots.has(s)) hh.appendChild(newTag())

      const id = equipped[s]
      if (!id) {
        const t = el('div', 'muted mono ng-cards-slot-empty')
        t.textContent = 'Empty'
        bb.appendChild(t)
      } else {
        const def = SKILL_CARDS.find((c) => c.id === id)
        const title = el('div', 'ng-card-title')
        if (def) {
          const ic = el('span', 'ng-card-icon')
          ic.innerHTML = def.icon
          const nm = el('span', 'ng-card-name')
          nm.textContent = def.name
          title.append(ic, nm)
        } else {
          title.textContent = id
        }
        const desc = el('div', 'muted ng-cards-slot-desc')
        desc.textContent = def?.description ?? ''
        const rm = btn('Remove', 'btn btn-danger ng-cards-remove')
        rm.onclick = () => {
          const ok = g.equipSkillCard(s, null)
          if (!ok) return
          overlay.remove()
          void showSkillCardsModal()
        }
        bb.append(title, desc, rm)
      }

      box.append(hh, bb)
      slotsRow.appendChild(box)
    }

    const listTitle = el('div', 'ng-cards-section-title')
    listTitle.textContent = 'Cards'

    const list = el('div', 'ng-cards-list')

    for (const c of SKILL_CARDS) {
      const cardUnlocked = isUnlocked(state, { kind: 'card', id: c.id })
      const card = el('div', 'ng-cards-row' + (cardUnlocked ? '' : ' is-locked'))

      const info = el('div', 'ng-cards-row-info')
      const head = el('div', 'ng-card-title')
      const ic = el('span', 'ng-card-icon')
      ic.innerHTML = c.icon
      const nm = el('span', 'ng-card-name')
      nm.textContent = c.name
      head.append(ic, nm)
      if (cardUnlocked && newCards.has(c.id)) head.appendChild(newTag())
      const desc = el('div', 'muted ng-cards-row-desc')
      desc.textContent = c.description
      info.append(head, desc)

      const action = el('div', 'ng-cards-row-action')

      // Progressive unlocks: locked cards get a dashed border and the lock badge
      // instead of the Equip button (badge opens the "Locked" modal).
      if (!cardUnlocked) {
        card.classList.add('is-locked')
        action.appendChild(lockBadge({ kind: 'card', id: c.id }, state))
        card.append(info, action)
        list.appendChild(card)
        continue
      }

      const slot = equippedSlotOf(c.id)
      if (slot) {
        const eqBtn = btn('Equipped', 'btn')
        eqBtn.disabled = true
        action.appendChild(eqBtn)
      } else {
        const eqBtn = btn('Equip', 'btn btn-primary')
        eqBtn.onclick = () => {
          const s = firstEmptySlot()
          if (!s) {
            flashFail(eqBtn)
            return
          }
          const ok = g.equipSkillCard(s, c.id)
          if (!ok) {
            flashFail(eqBtn)
            return
          }
          overlay.remove()
          void showSkillCardsModal()
        }
        action.appendChild(eqBtn)
      }

      card.append(info, action)
      list.appendChild(card)
    }

    b.append(slotsRow, listTitle, list)
    modal.append(h, b)

    overlay.addEventListener('pointerdown', (e) => {
      if (e.target === overlay) overlay.remove()
    })
  }

  function renderHUD(overlayActive: boolean) {
    const state = lastState
    if (!state) return
    const sim = getSimOrFallback(state)

    const topPanel = el('div')
    const bar = el('div', 'hud-topbar')

    const lvl = Math.max(0, Math.floor(state.skills?.level ?? 0))
    const xp = Math.max(0, Math.floor(state.skills?.xp ?? 0))
    const sp = Math.max(0, Math.floor(state.skills?.skillPoints ?? 0))
    const nextXP = xpToNext(lvl)

    const waveKv = kv('Wave', String(state.wave), true, undefined, 'wave')
    {
      const bossOnWave = isBossWave(state.wave, config)
      const bossEvery = Math.max(1, Math.floor(config.progression.bossEvery))
      const nextBossWave = (Math.floor(state.wave / bossEvery) + 1) * bossEvery
      const bossInfo = el('div', 'mono ng-hud-boss-next' + (bossOnWave ? ' is-boss' : ''))
      bossInfo.textContent = bossOnWave ? 'BOSS' : `Next boss: wave ${nextBossWave}`
      waveKv.appendChild(bossInfo)
    }

    bar.append(
      waveKv,
      kv('Enemies', String(Math.max(0, Math.floor(sim.enemiesRemaining))), true, undefined, 'hp'),
      kv('Gold', formatNumber(state.gold, state.settings.numberFormat), true, undefined, 'gold'),
      kv('Palladium', formatPaladyumInt(state.stats.paladyumDroppedThisRun ?? 0), true, undefined, 'palladium'),
      kv('Level', String(lvl), true, undefined, 'level'),
      kv('XP', `${xp}/${nextXP}`, true, undefined, 'xp'),
      kv('SP', String(sp), true, undefined, 'skillpoint'),
      kv('DPS', formatNumber(sim.wave.dpsSnap, state.settings.numberFormat), true, undefined, 'dps'),
      kv('HP', `${formatNumber(state.baseHP, 'suffix')}`, true, undefined, 'hp'),
    )

    // Active cards strip (flat, below the top bar, left side). Hidden when no
    // card is equipped.
    let cardsStrip: HTMLElement | null = null
    {
      const equippedIds: SkillCardId[] = []
      const eq = (state as any).skillCardsEquipped as Record<number, string | null> | undefined
      if (eq && typeof eq === 'object') {
        for (const slot of [1, 2, 3] as const) {
          const id = eq[slot]
          if (typeof id === 'string' && isSkillCardId(id)) equippedIds.push(id)
        }
      }

      if (equippedIds.length > 0) {
        const cdById = new Map<string, { remainingSec: number; periodSec: number }>()
        for (const cd of sim.cardCooldowns ?? []) {
          cdById.set(cd.id, { remainingSec: cd.remainingSec, periodSec: cd.periodSec })
        }

        const strip = el('div', 'ng-cards-hud-strip')
        const stripLabel = el('div', 'ng-cards-hud-label')
        stripLabel.textContent = 'Active cards'
        strip.appendChild(stripLabel)

        for (const id of equippedIds) {
          const def = SKILL_CARDS.find((c) => c.id === id)
          const item = el('div', 'ng-cards-hud-item')
          const ic = el('span', 'ng-cards-hud-icon')
          ic.innerHTML = def?.icon ?? icon('cards')
          const nm = el('span', 'ng-cards-hud-name')
          nm.textContent = def?.name ?? id

          const cd = cdById.get(id)
          if (cd) {
            // Periodic card: 2px bar that fills as the cooldown elapses.
            const track = el('div', 'ng-cards-hud-cd')
            const fill = el('div', 'ng-cards-hud-cd-fill')
            const pct = cd.periodSec > 0 ? Math.max(0, Math.min(1, 1 - cd.remainingSec / cd.periodSec)) : 1
            fill.style.width = `${(pct * 100).toFixed(1)}%`
            track.appendChild(fill)
            item.append(ic, nm, track)
          } else {
            const on = el('span', 'mono ng-cards-hud-on')
            on.textContent = 'ON'
            item.append(ic, nm, on)
          }

          strip.appendChild(item)
        }

        cardsStrip = strip
      }
    }

    const body = el('div', 'ng-hud-body')

    // Kill ratio bar
    const kr = sim.spawnedSoFar <= 0 ? 0 : clamp(sim.killed / Math.max(1, sim.spawnedSoFar), 0, 1)
    const th = sim.wave.threshold
    const { penaltyFactor } = calcPenaltyFactor(kr, th, config)

    const line = el('div', 'hud-kpi')

    const left = el('div', 'hud-kpi-block')
    const leftLabel = el('div', 'muted hud-kpi-label')
    leftLabel.textContent = 'Kill Ratio'
    const leftValue = el('div', 'mono hud-kpi-value')
    const krNow = el('span', 'ng-hud-kr-now')
    krNow.textContent = kr.toFixed(2)
    const krTh = el('span', 'muted ng-hud-kr-th')
    krTh.textContent = `/ ${th.toFixed(2)}`
    leftValue.append(krNow, krTh)
    left.append(leftLabel, leftValue)

    const right = el('div', 'hud-kpi-block hud-kpi-right')
    const rightLabel = el('div', 'muted hud-kpi-label')
    rightLabel.textContent = 'Penalty'
    const rightValue = el('div', 'mono hud-kpi-value ' + (penaltyFactor < 1 ? 'ng-hud-penalty-bad' : 'ng-hud-penalty-ok'))
    rightValue.textContent = `x${penaltyFactor.toFixed(2)}`
    right.append(rightLabel, rightValue)

    line.append(left, right)

    const barOuter = el('div', 'bar' + (penaltyFactor < 1 ? ' warn' : ''))
    const fill = el('div', 'fill')
    fill.style.width = `${Math.floor(kr * 100)}%`
    const tick = el('div', 'bar-tick')
    tick.style.left = `${(th * 100).toFixed(2)}%`
    barOuter.append(fill, tick)

    body.append(line, barOuter)

    if (cardsStrip) topPanel.append(bar, cardsStrip, body)
    else topPanel.append(bar, body)
    top.appendChild(topPanel)

    // Bottom bar
    const bottomPanel = el('div', 'ng-hud-bottom')
    const bb = el('div', 'bottom-bar')

    const leftStack = el('div', 'stack')
    const speedButtons: HTMLButtonElement[] = []

    const markSpeed = (button: HTMLButtonElement, active: boolean) => {
      button.classList.toggle('is-selected', active)
      button.setAttribute('aria-pressed', active ? 'true' : 'false')
    }

    for (const s of config.sim.timeScales) {
      const b = btn(`${s}x`, 'btn ng-hud-speed')
      markSpeed(b, sim.timeScale === s)
      b.onclick = () => {
        game?.setTimeScale(s)
        patchSettings({ gameSpeed: s })
      }
      speedButtons.push(b)
    }

    const pause = btn(sim.paused ? 'Resume' : 'Pause', 'btn')
    pause.onclick = () => {
      game?.setPaused(!sim.paused)
      render()
    }

    leftStack.append(...speedButtons, pause)

    const rightStack = el('div', 'stack')
    const menu = btn('Menu', 'btn')
    menu.onclick = () => {
      void (async () => {
        if (!game) return

        // Freeze gameplay and capture the latest snapshot before leaving HUD.
        game.setPaused(true)
        const snapshot = game.getSnapshot()
        lastState = snapshot

        setScreen('menu')
      })()
    }

    rightStack.append(menu)

    bb.append(leftStack, rightStack)
    bottomPanel.appendChild(bb)
    bottom.appendChild(bottomPanel)

    // Inline Upgrades + Live Report (compact row)
    if (!overlayActive) {
      const panels = el('div', 'hud-inline-row')

      // --- Upgrades + Live mini-panel ---
      const upg = el('div', 'panel hud-inline-panel')
      const uh = el('div', 'panel-header')
      uh.textContent = 'Upgrades'
      const ub = el('div', 'panel-body')
      ub.appendChild(
        renderUpgradesTabs(() => {
          render()
        }),
      )

      if (upgradesTab === 'attack') {
        ub.appendChild(renderUpgradeRow('Damage', 'damage', state.towerUpgrades.damageLevel))
        ub.appendChild(renderUpgradeRow('Attack speed', 'fireRate', state.towerUpgrades.fireRateLevel))
        ub.appendChild(renderUpgradeRow('Crit', 'crit', state.towerUpgrades.critLevel))
        ub.appendChild(renderUpgradeRow('Multi-shot', 'multiShot', state.towerUpgrades.multiShotLevel))
        ub.appendChild(renderUpgradeRow('Armor piercing', 'armorPierce', state.towerUpgrades.armorPierceLevel))
      } else if (upgradesTab === 'defense') {
        ub.appendChild(renderUpgradeRow('Base HP', 'baseHP', state.towerUpgrades.baseHPLevel))
        ub.appendChild(renderUpgradeRow('Slow field', 'slow', state.towerUpgrades.slowLevel))
        ub.appendChild(renderUpgradeRow('Fortify (escape reduction)', 'fortify', state.towerUpgrades.fortifyLevel))
        ub.appendChild(renderUpgradeRow('Repair (regen)', 'repair', state.towerUpgrades.repairLevel))
      } else {
        ub.appendChild(renderUpgradeRow('Range', 'range', state.towerUpgrades.rangeLevel))
        ub.appendChild(renderUpgradeRow('Gold finder', 'gold', state.towerUpgrades.goldLevel))
      }

      const liveTitle = el('div', 'muted ng-hud-live-title')
      liveTitle.textContent = 'Live'

      const live = el('div', 'muted ng-hud-live')
      live.innerHTML = `
        <div>Spawn: <span class="mono">${sim.spawnedSoFar}/${sim.wave.spawnCount}</span></div>
        <div>Killed: <span class="mono">${sim.killed}</span>, Escaped: <span class="mono">${sim.escaped}</span></div>
      `

      const t = computeTowerUIStats(state)
      const statsBox = el('div', 'muted ng-hud-stats')

      const critText =
        !Number.isFinite(t.crit.everyN) || t.crit.everyN === Number.POSITIVE_INFINITY
          ? 'None'
          : `1/${Math.floor(t.crit.everyN)} ×${t.crit.mult.toFixed(2)}`
      statsBox.innerHTML = `
        <div>DPS: <span class="mono">${formatNumber(t.dps, state.settings.numberFormat)}</span></div>
        <div>Damage/shot: <span class="mono">${formatNumber(t.damagePerShot, state.settings.numberFormat)}</span></div>
        <div>Fire rate: <span class="mono">${t.fireRateFinal.toFixed(2)}/s</span></div>
        <div>Range: <span class="mono">${Math.floor(t.rangeFinal)}</span></div>
        <div>Targets: <span class="mono">${t.targetsFinal}</span></div>
        <div>Crit: <span class="mono">${critText}</span></div>
        <div>Armor Pierce: <span class="mono">${formatPct(t.armorPierceFinal)}</span></div>
        <div>Max HP: <span class="mono">${formatNumber(t.maxHP, state.settings.numberFormat)}</span></div>
        <div>Regen: <span class="mono">${formatPct(t.repairPct)}/s</span></div>
        <div>Gold Mult: <span class="mono">x${t.goldMultFinal.toFixed(2)}</span></div>
      `

      ub.append(hr(), liveTitle, live, statsBox)
      upg.append(uh, ub)

      panels.append(upg)
      center.appendChild(panels)
    }
  }

  function buildTowerPanel(args: { backLabel: string; onBack: () => void }) {
    const panel = el('div', 'panel')

    const header = el('div', 'panel-header')
    header.appendChild(el('div')).textContent = 'Tower stats'

    const back = btn(args.backLabel, 'btn')
    back.onclick = args.onBack
    header.appendChild(back)

    const body = el('div', 'panel-body')

    if (!lastState) {
      body.appendChild(el('div', 'muted')).textContent = 'No tower stats available.'
      panel.append(header, body)
      return panel
    }

    const t = computeTowerUIStats(lastState)

    const critText =
      !Number.isFinite(t.crit.everyN) || t.crit.everyN === Number.POSITIVE_INFINITY
        ? 'None'
        : `1/${Math.floor(t.crit.everyN)} ×${t.crit.mult.toFixed(2)}`
    const critAvgText = `x${t.critAvg.toFixed(3)}`
    body.append(
      kv('DPS', formatNumber(t.dps, lastState.settings.numberFormat), true),
      kv('Damage/shot', formatNumber(t.damagePerShot, lastState.settings.numberFormat), true),
      kv('Fire rate', `${t.fireRateFinal.toFixed(3)}/s`, true),
      kv('Range', String(Math.floor(t.rangeFinal)), true),
      kv('Targets', String(t.targetsFinal), true),
      kv('Crit', `${critText} (avg ${critAvgText})`, true),
      kv('Armor piercing', formatPct(t.armorPierceFinal), true),
      kv('Max HP', formatNumber(t.maxHP, lastState.settings.numberFormat), true),
      kv('Regen', `${formatPct(t.repairPct)}/s`, true),
      kv('Slow multiplier', t.slowFinalMult.toFixed(3), true),
      kv('Escape damage multiplier', t.escapeDamageMult.toFixed(3), true),
      kv('Gold multiplier', `x${t.goldMultFinal.toFixed(3)}`, true),
    )

    body.appendChild(hr())

    const breakdown = el('div', 'muted ng-hud-breakdown')
    const breakdownTitle = el('div', 'ng-hud-breakdown-title')
    breakdownTitle.textContent = 'Breakdown'
    breakdown.appendChild(breakdownTitle)

    const row = (label: string, text: string) => {
      const d = el('div', 'muted ng-hud-breakdown-row')
      d.innerHTML = `• <span class="ng-hud-breakdown-label">${label}:</span> ${text}`
      return d
    }

    breakdown.append(
      row(
        'Damage/shot',
        `base ${formatNumber(t.baseDamage, lastState!.settings.numberFormat)} × skills ${t.skills.dmgMult.toFixed(3)} = <span class="mono">${formatNumber(t.damagePerShot, lastState!.settings.numberFormat)}</span>`,
      ),
      row(
        'Fire rate',
        `base ${t.fireRateBase.toFixed(3)}/s × (1 ${t.skills.fireRateBonus >= 0 ? '+' : ''}${(t.skills.fireRateBonus * 100).toFixed(1)}%) = <span class="mono">${t.fireRateFinal.toFixed(3)}/s</span>`,
      ),
      row(
        'Range',
        `base <span class="mono">${Math.floor(t.rangeBase)}</span>`,
      ),
      row(
        'Armor Pierce',
        `base ${formatPct(config.tower.armorPierce0)} + ${formatPct(t.armorPierceBonus)} (upgrade) + ${formatPct(t.skills.armorPierceBonus)} (skills) = <span class="mono">${formatPct(t.armorPierceFinal)}</span>`,
      ),
      row(
        'Targets',
        `upgrade <span class="mono">${t.baseTargets}</span>`,
      ),
      row(
        'Max HP',
        `<span class="mono">${formatNumber(t.maxHP, lastState!.settings.numberFormat)}</span>`,
      ),
      row(
        'Slow',
        `<span class="mono">${t.slowFinalMult.toFixed(3)}</span>`,
      ),
      row(
        'Gold Mult',
        `<span class="mono">x${t.goldMultFinal.toFixed(3)}</span>`,
      ),
    )

    body.appendChild(breakdown)

    panel.append(header, body)
    return panel
  }

  function showTowerModal() {
    const panel = buildTowerPanel({
      backLabel: 'Close',
      onBack: () => overlay.remove(),
    })
    panel.style.width = 'min(920px, calc(100vw - 20px))'

    const overlay = mountModal(panel)
    overlay.addEventListener('pointerdown', (e) => {
      if (e.target === overlay) overlay.remove()
    })
  }

  function renderUpgradesTabs(onChanged: () => void): HTMLElement {
    const row = el('div', 'stack ng-hud-tabs')

    const mk = (label: string, value: typeof upgradesTab) => {
      const b = btn(label, 'btn')
      const active = upgradesTab === value
      b.classList.toggle('is-selected', active)
      b.setAttribute('aria-pressed', active ? 'true' : 'false')
      b.onclick = () => {
        upgradesTab = value
        onChanged()
      }
      return b
    }

    row.append(mk('Attack', 'attack'), mk('Defense', 'defense'), mk('Utility', 'utility'))
    return row
  }

  function renderUpgradeRow(
    label: string,
    key: TowerUpgradeKey,
    level: number,
  ): HTMLElement {
    // Progressive unlocks: a locked track renders as a dashed row; the buy
    // buttons are replaced by the lock badge (clickable -> "Locked" modal).
    const unlockState = lastState
    if (unlockState && !isUnlocked(unlockState, { kind: 'track', key })) {
      const lockedBox = el('div', 'ng-hud-upg-row is-locked')
      const info = el('div', 'ng-lock-cell')
      const name = el('div', 'ng-hud-upg-name')
      name.textContent = label
      info.append(name)

      lockedBox.append(info, lockBadge({ kind: 'track', key }, unlockState))
      return lockedBox
    }

    const box = el('div', 'ng-hud-upg-row')

    const maxL = upgradeMaxLevel(key, config)
    const atMax = level >= maxL
    const nextCost = atMax ? 'MAX' : formatNumber(upgradeCost(key, level, config), lastState?.settings.numberFormat ?? 'suffix')

    const gold = Math.max(0, Number(lastState?.gold ?? 0))
    const canAffordN = (n: number) => {
      if (atMax) return false
      let total = 0
      for (let i = 0; i < n; i++) {
        const L = level + i
        if (L >= maxL) return false
        total += upgradeCost(key, L, config)
        if (!Number.isFinite(total) || gold < total) return false
      }
      return true
    }

    const name = el('div', 'ng-hud-upg-name')
    name.textContent = label
    if (newTrackBadgeKeys.has(key)) name.appendChild(newTag())

    const lvl = el('div', 'mono ng-hud-upg-level')
    lvl.textContent = `Lv ${level}${Number.isFinite(maxL) ? ` / ${maxL}` : ''}`

    const controls = el('div', 'stack ng-hud-upg-controls')
    const b1 = btn('+1', 'btn')
    const b10 = btn('+10', 'btn')
    const bM = btn('+Max', 'btn')

    if (atMax) {
      b1.disabled = true
      b10.disabled = true
      bM.disabled = true
    } else {
      b1.disabled = !canAffordN(1)
      b10.disabled = !canAffordN(10)
      // "Max" buys as many as possible, so enable if at least one is affordable.
      bM.disabled = !canAffordN(1)
    }

    b1.onclick = () => {
      if (!game) {
        flashFail(b1)
        return
      }
      const ok = game.buyUpgrade(key, 1)
      if (!ok) {
        flashFail(b1)
        return
      }
      lastState = game.getSnapshot()
      render()
    }
    b10.onclick = () => {
      if (!game) {
        flashFail(b10)
        return
      }
      const ok = game.buyUpgrade(key, 10)
      if (!ok) {
        flashFail(b10)
        return
      }
      lastState = game.getSnapshot()
      render()
    }
    bM.onclick = () => {
      if (!game) {
        flashFail(bM)
        return
      }
      const ok = game.buyUpgrade(key, 'max')
      if (!ok) {
        flashFail(bM)
        return
      }
      lastState = game.getSnapshot()
      render()
    }

    const affordable = !atMax && canAffordN(1)
    const cost = el('div', 'mono ng-hud-upg-cost' + (affordable ? ' is-affordable' : ''))
    cost.textContent = nextCost

    controls.append(b1, b10, bM)
    box.append(name, lvl, controls, cost)
    return box
  }

  function renderSettings() {
    if (!game || !lastState) return

    const panel = buildSettingsPanel({
      backLabel: 'Back',
      onBack: () => setScreen('menu'),
      rerender: () => render(),
    })
    panel.classList.add('ng-screen-standalone', 'ng-screen-settings')
    center.appendChild(panel)
  }

  function buildSettingsPanel(args: { backLabel: string; onBack: () => void; rerender: () => void }) {
    const panel = el('div', 'panel ng-screen-panel')

    // Settings must reflect the latest snapshot (not a potentially stale lastState).
    const getSnap = () => (game ? game.getSnapshot() : lastState)

    const header = el('div', 'panel-header')
    const title = el('div', 'ng-screen-modal-title')
    title.textContent = 'Settings'
    const back = btn(args.backLabel, 'btn')
    back.onclick = args.onBack
    header.append(title, back)

    const body = el('div', 'panel-body ng-screen-body')

    const group = el('div', 'ng-screen-group')

    const audioRow = el('div', 'ng-screen-row')
    const audioLabel = el('div', 'ng-screen-row-label')
    audioLabel.textContent = 'Audio'

    const audioControl = el('div', 'ng-screen-row-control')
    const slider = document.createElement('input')
    slider.type = 'range'
    slider.min = '0'
    slider.max = '1'
    slider.step = '0.01'
    slider.value = String(getSnap()?.settings.audioMaster ?? 1)
    slider.oninput = () => {
      if (!game) return
      const s = game.getSnapshot()
      const next = {
        ...s,
        settings: { ...s.settings, audioMaster: Number(slider.value) },
      }
      game.setSnapshot(next)
      lastState = game.getSnapshot()
    }

    slider.onchange = () => {
      if (!game || !lastState) return
    }

    audioControl.appendChild(slider)
    audioRow.append(audioLabel, audioControl)

    const nfRow = el('div', 'ng-screen-row')
    const nfLabel = el('div', 'ng-screen-row-label')
    nfLabel.textContent = 'Number format'

    const nfControl = el('div', 'ng-screen-row-control')
    const nfRowBtns = el('div', 'stack')
    const suf = btn('Suffix', 'btn')
    const sci = btn('Scientific', 'btn')

    const markNF = () => {
      const active = lastState?.settings.numberFormat ?? 'suffix'
      suf.classList.toggle('is-selected', active === 'suffix')
      sci.classList.toggle('is-selected', active === 'scientific')
      suf.setAttribute('aria-pressed', active === 'suffix' ? 'true' : 'false')
      sci.setAttribute('aria-pressed', active === 'scientific' ? 'true' : 'false')
    }
    markNF()

    suf.onclick = () => {
      if (!game) return
      const s = game.getSnapshot()
      const next = {
        ...s,
        settings: { ...s.settings, numberFormat: 'suffix' as const },
      }
      game.setSnapshot(next)
      lastState = game.getSnapshot()
      markNF()
      args.rerender()
    }
    sci.onclick = () => {
      if (!game) return
      const s = game.getSnapshot()
      const next = {
        ...s,
        settings: { ...s.settings, numberFormat: 'scientific' as const },
      }
      game.setSnapshot(next)
      lastState = game.getSnapshot()
      markNF()
      args.rerender()
    }
    nfRowBtns.append(suf, sci)
    nfControl.appendChild(nfRowBtns)
    nfRow.append(nfLabel, nfControl)

    const autoRow = el('div', 'ng-screen-row')
    const autoRowLabel = el('div', 'ng-screen-row-label')
    autoRowLabel.textContent = 'Auto next wave'

    const autoControl = el('div', 'ng-screen-row-control')
    const autoRowBtns = el('div', 'stack')
    const autoButtons = new Map<AutoNextWaveMode, HTMLButtonElement>()
    const autoOptions: Array<{ mode: AutoNextWaveMode; label: string }> = [
      { mode: 'off', label: 'Off' },
      { mode: 'slow', label: `Slow ${config.sim.autoNextDelaysSec.slow}s` },
      { mode: 'fast', label: `Fast ${config.sim.autoNextDelaysSec.fast}s` },
      { mode: 'instant', label: 'Instant' },
    ]

    const markAuto = () => {
      const active = getSnap()?.settings.autoNextWave ?? 'fast'
      for (const [m, b] of autoButtons) {
        b.classList.toggle('is-selected', m === active)
        b.setAttribute('aria-pressed', m === active ? 'true' : 'false')
      }
    }

    for (const opt of autoOptions) {
      const b = btn(opt.label, 'btn')
      b.onclick = () => {
        patchSettings({ autoNextWave: opt.mode })
        markAuto()
        args.rerender()
      }
      autoButtons.set(opt.mode, b)
      autoRowBtns.appendChild(b)
    }
    markAuto()
    autoControl.appendChild(autoRowBtns)
    autoRow.append(autoRowLabel, autoControl)

    const speedRow = el('div', 'ng-screen-row')
    const speedRowLabel = el('div', 'ng-screen-row-label')
    speedRowLabel.textContent = 'Default speed'

    const speedControl = el('div', 'ng-screen-row-control')
    const speedRowBtns = el('div', 'stack')
    const speedButtons = new Map<GameSpeed, HTMLButtonElement>()

    const markDefaultSpeed = () => {
      const active: GameSpeed = getSnap()?.settings.gameSpeed ?? 1
      for (const [s, b] of speedButtons) {
        b.classList.toggle('is-selected', s === active)
        b.setAttribute('aria-pressed', s === active ? 'true' : 'false')
      }
    }

    for (const s of config.sim.timeScales) {
      const b = btn(`${s}x`, 'btn')
      b.onclick = () => {
        game?.setTimeScale(s)
        patchSettings({ gameSpeed: s })
        markDefaultSpeed()
        args.rerender()
      }
      speedButtons.set(s, b)
      speedRowBtns.appendChild(b)
    }
    markDefaultSpeed()
    speedControl.appendChild(speedRowBtns)
    speedRow.append(speedRowLabel, speedControl)

    group.append(audioRow, nfRow, autoRow, speedRow)
    body.appendChild(group)
    panel.append(header, body)
    return panel
  }

  function showSettingsModal() {
    const panel = buildSettingsPanel({
      backLabel: 'Close',
      onBack: () => overlay.remove(),
      rerender: () => {
        overlay.remove()
        showSettingsModal()
      },
    })
    panel.classList.add('ng-screen-modal-panel', 'ng-screen-settings-modal')

    const overlay = mountModal(panel)
    overlay.addEventListener('pointerdown', (e) => {
      if (e.target === overlay) overlay.remove()
    })
  }

  function renderStats() {
    if (!lastState) return

    const panel = buildStatsPanel({
      backLabel: 'Back',
      onBack: () => setScreen('menu'),
    })
    panel.classList.add('ng-screen-standalone', 'ng-screen-stats')
    center.appendChild(panel)
  }

  function buildStatsPanel(args: { backLabel: string; onBack: () => void }) {
    const panel = el('div', 'panel ng-screen-panel')

    const header = el('div', 'panel-header')
    const title = el('div', 'ng-screen-modal-title')
    title.textContent = 'Stats'
    const back = btn(args.backLabel, 'btn')
    back.onclick = args.onBack
    header.append(title, back)

    const body = el('div', 'panel-body ng-screen-body')

    if (!lastState) {
      const empty = el('div', 'muted')
      empty.textContent = 'No stats available.'
      body.appendChild(empty)
      panel.append(header, body)
      return panel
    }

    const table = el('div', 'ng-screen-table')
    const tableRow = (k: string, v: string) => {
      const r = el('div', 'ng-screen-tr')
      const kk = el('div', 'ng-screen-th')
      kk.textContent = k
      const vv = el('div', 'mono ng-screen-td')
      vv.textContent = v
      r.append(kk, vv)
      return r
    }

    table.append(
      tableRow('Total kills', String(lastState.stats.totalKills)),
      tableRow('Total escapes', String(lastState.stats.totalEscapes)),
      tableRow('Best wave', String(lastState.stats.bestWave)),
      tableRow('Runs', String(lastState.stats.runsCount)),
    )
    body.appendChild(table)

    const enemy = el('div', 'ng-screen-block')
    const enemyTitle = el('div', 'ng-screen-section-title')
    enemyTitle.textContent = 'Enemy types'
    enemy.appendChild(enemyTitle)
    for (const t of config.enemies.types) {
      const row = el('div', 'muted ng-screen-line')
      row.innerHTML = `<span class="mono">${t.id}</span> ${t.nameTR} (hp×${t.hpMult}, armor×${t.armorMult})`
      enemy.appendChild(row)
    }

    const formula = el('div', 'ng-screen-block')
    const formulaTitle = el('div', 'ng-screen-section-title')
    formulaTitle.textContent = 'Formulas'
    formula.appendChild(formulaTitle)
    const formulas = [
      'enemy_type(w,i) = (A·w + B·i + C) mod K',
      't_i = T · (i/N)^p',
      'TotalEHP(w) = ehp0 · G(w)',
      'Enemy HP follows a fixed difficulty curve per wave.',
    ]
    for (const f of formulas) {
      const line = el('div', 'mono ng-screen-line')
      line.textContent = f
      formula.appendChild(line)
    }

    body.append(enemy, formula)
    panel.append(header, body)
    return panel
  }

  function showStatsModal() {
    const panel = buildStatsPanel({
      backLabel: 'Close',
      onBack: () => overlay.remove(),
    })
    panel.classList.add('ng-screen-modal-panel', 'ng-screen-stats-modal')

    const overlay = mountModal(panel)
    overlay.addEventListener('pointerdown', (e) => {
      if (e.target === overlay) overlay.remove()
    })
  }
  // __APPEND__

  function buildHowToPlayPanel(args: { backLabel: string; onBack: () => void }) {
    const panel = el('div', 'panel ng-screen-panel')

    const header = el('div', 'panel-header')
    const title = el('div', 'ng-screen-modal-title')
    title.textContent = 'How to Play'
    const back = btn(args.backLabel, 'btn')
    back.onclick = args.onBack
    header.append(title, back)

    const body = el('div', 'panel-body ng-screen-body ng-screen-h-body')

    body.innerHTML = `
      <div class="ng-screen-h-section">
        <div class="ng-screen-h-title">Summary</div>
        <div class="ng-screen-h-line">NEON GRID is a wave-based idle tower defense game.</div>
        <div class="ng-screen-h-line">The game uses no RNG. Same inputs give same results.</div>
        <div class="ng-screen-h-line">Enemies, damage, rewards and penalties use fixed formulas.</div>
      </div>

      <div class="ng-screen-h-section">
        <div class="ng-screen-h-title">Goal</div>
        <div class="ng-screen-h-line">Kill enemies each wave. Keep your base alive.</div>
        <div class="ng-screen-h-line">Escapes lower base HP. Zero base HP ends the run.</div>
      </div>

      <div class="ng-screen-h-section">
        <div class="ng-screen-h-title">Wave rules</div>
        <div class="ng-screen-h-line">Each wave lasts <span class="mono">${config.sim.waveDurationSec.toFixed(1)}s</span>.</div>
        <div class="ng-screen-h-line">The tower fires on its own.</div>
        <div class="ng-screen-h-line">The game pauses at wave end. Press <b>Continue</b> for the next wave.</div>
      </div>

      <div class="ng-screen-h-section">
        <div class="ng-screen-h-title">Kill ratio and penalty</div>
        <div class="ng-screen-h-line">Kill ratio is kills divided by spawned enemies.</div>
        <div class="ng-screen-h-line">Below the target, rewards go down.</div>
        <div class="ng-screen-h-line">Escapes can add extra damage to your base.</div>
        <div class="ng-screen-h-line mono ng-screen-h-note">The penalty never changes wave time. It changes rewards and damage.</div>
      </div>

      <div class="ng-screen-h-section">
        <div class="ng-screen-h-title">Gold and Palladium</div>
        <div class="ng-screen-h-line">Gold buys in-run upgrades.</div>
        <div class="ng-screen-h-line">Palladium is permanent currency. It pays for meta upgrades, skills and lab research.</div>
        <div class="ng-screen-h-line">Palladium is paid at wave end. Performance sets the amount.</div>
      </div>

      <div class="ng-screen-h-section">
        <div class="ng-screen-h-title">Upgrades</div>
        <div class="ng-screen-h-line">Buy upgrades in the Tower screen.</div>
        <div class="ng-screen-h-line">Damage and fire rate raise DPS.</div>
        <div class="ng-screen-h-line">Range lets you hit enemies earlier.</div>
        <div class="ng-screen-h-line">Base HP, repair and fortify improve survival.</div>
        <div class="ng-screen-h-line">Crit and multi-shot add more hits. Crit timing is fixed.</div>
      </div>

      <div class="ng-screen-h-section">
        <div class="ng-screen-h-title">Skills</div>
        <div class="ng-screen-h-line">Skills are permanent bonuses.</div>
        <div class="ng-screen-h-line">You gain XP at wave end. Higher waves give more XP.</div>
        <div class="ng-screen-h-line">Each level grants 1 skill point.</div>
        <div class="ng-screen-h-line">Spend points in the Skills menu. Branches are Attack, Defense and Utility.</div>
        <div class="ng-screen-h-line">Tier 2, 3, 4 need 2, 4, 6 branch skills.</div>
        <div class="ng-screen-h-line">Respec resets all skills for Palladium. The cost rises each time.</div>
      </div>

      <div class="ng-screen-h-section">
        <div class="ng-screen-h-title">Skill cards (3 slots)</div>
        <div class="ng-screen-h-line">Skill cards are a loadout. Equip up to 3.</div>
        <div class="ng-screen-h-line">Open Skill Cards and press <b>Equip</b>. It fills the first empty slot.</div>
        <div class="ng-screen-h-line">Equip and unequip are free. You only need a free slot.</div>
        <div class="ng-screen-h-line">Each card can be equipped once at a time.</div>
        <div class="ng-screen-h-line mono ng-screen-h-note">Tip: pair a damage card with a control card.</div>
      </div>

      <div class="ng-screen-h-section">
        <div class="ng-screen-h-title">Deterministic (no RNG)</div>
        <div class="ng-screen-h-line">Same wave, upgrades and settings give the same outcome.</div>
        <div class="ng-screen-h-line">Decisions matter more than luck.</div>
      </div>

      <div class="ng-screen-h-section">
        <div class="ng-screen-h-title">Tips</div>
        <div class="ng-screen-h-line">Miss the kill ratio target? Fix DPS first, then survival.</div>
        <div class="ng-screen-h-line">Too many escapes? Try range, slow, base HP and repair.</div>
        <div class="ng-screen-h-line">Just leveled up? Spend skill points in Skills.</div>
        <div class="ng-screen-h-line">If frame rate drops, close other browser tabs.</div>
      </div>
    `

    panel.append(header, body)
    return panel
  }

  function showHowToPlayModal() {
    const panel = buildHowToPlayPanel({
      backLabel: 'Close',
      onBack: () => overlay.remove(),
    })
    panel.classList.add('ng-screen-modal-panel', 'ng-screen-help-modal')

    const overlay = mountModal(panel)
    overlay.addEventListener('pointerdown', (e) => {
      if (e.target === overlay) overlay.remove()
    })
  }

  // ---- Boss wave banner ------------------------------------------------------
  let bossBannerFadeTimer: number | null = null
  let bossBannerRemoveTimer: number | null = null

  // Flat strip at the top center. Lives on the UI layer (not inside top/center/
  // bottom), so HUD re-renders and auto-next-wave modals never clear it.
  function showBossBanner(info: { wave: number; name: string }) {
    if (bossBannerFadeTimer !== null) {
      window.clearTimeout(bossBannerFadeTimer)
      bossBannerFadeTimer = null
    }
    if (bossBannerRemoveTimer !== null) {
      window.clearTimeout(bossBannerRemoveTimer)
      bossBannerRemoveTimer = null
    }
    const existing = layer.querySelector('.ng-boss-banner')
    if (existing) existing.remove()

    const strip = el('div', 'ng-boss-banner')
    const ic = el('span', 'ng-boss-banner-icon')
    ic.innerHTML = icon('hp', 14)
    const tx = el('span', 'ng-boss-banner-text')
    tx.textContent = `BOSS WAVE ${info.wave} - ${info.name.toUpperCase()}`
    strip.append(ic, tx)
    layer.appendChild(strip)

    // While the banner is visible, info toasts wait in the queue (warn still shows).
    setInfoHold(true)

    // Visible 3 s, then fade 150 ms (CSS transition), then remove.
    bossBannerFadeTimer = window.setTimeout(() => {
      bossBannerFadeTimer = null
      strip.classList.add('is-fading')
    }, 3000)
    bossBannerRemoveTimer = window.setTimeout(() => {
      bossBannerRemoveTimer = null
      strip.remove()
      setInfoHold(false)
    }, 3150)
  }

  function showWaveComplete(report: WaveReport) {
    const delays = config.sim.autoNextDelaysSec
    const stateNow = game?.getSnapshot() ?? lastState
    const mode: AutoNextWaveMode = stateNow?.settings.autoNextWave ?? 'fast'
    const numberFormat = stateNow?.settings.numberFormat ?? 'suffix'

    // 'instant': skip the modal and advance right away with a one-line toast.
    if (mode === 'instant') {
      const maxHP = stateNow ? calcBaseHPMax(stateNow, config) : 0
      const lowHP = !!stateNow && maxHP > 0 && stateNow.baseHP < 0.3 * maxHP
      const leveledUp =
        typeof report.levelBefore === 'number' && typeof report.levelAfter === 'number' && report.levelAfter > report.levelBefore
      const milestone = report.wave % 10 === 0

      // Exceptions keep the modal (fast delay, at least 3s).
      if (!milestone && !leveledUp && !lowHP) {
        // Wave messages coalesce in the notification stack (key 'wave', "xN").
        notify(
          `Wave ${report.wave} cleared | KR ${report.killRatio.toFixed(2)} | +${formatNumber(report.rewardGold, numberFormat)} gold`,
          { kind: 'info', key: 'wave' },
        )
        game?.continueNextWave()
        return
      }
    }

    // 'off' => no countdown; 'slow'/'fast' => configured delay;
    // 'instant' with an exception => fast delay, at least 3s.
    const delaySec =
      mode === 'off' ? 0 : mode === 'slow' ? delays.slow : mode === 'fast' ? delays.fast : Math.max(delays.fast, 3)

    const modal = el('div', 'panel ng-screen-modal ng-screen-wave-modal')

    const h = el('div', 'panel-header')
    h.textContent = 'Wave complete'

    const b = el('div', 'panel-body ng-screen-body')
    const warn = report.penaltyFactor < 1

    const table = el('div', 'ng-screen-table')
    const tableRow = (k: string, v: string, valueClass?: string) => {
      const r = el('div', 'ng-screen-tr')
      const kk = el('div', 'ng-screen-th')
      kk.textContent = k
      const vv = el('div', 'mono ng-screen-td' + (valueClass ? ` ${valueClass}` : ''))
      vv.textContent = v
      r.append(kk, vv)
      return r
    }

    table.append(
      tableRow('Killed', String(report.killed)),
      tableRow('Escaped', String(report.escaped)),
      tableRow('Kill ratio', report.killRatio.toFixed(2)),
      tableRow('Threshold', report.threshold.toFixed(2)),
      tableRow('Gold', formatNumber(report.rewardGold, numberFormat)),
      tableRow('Palladium', formatPaladyumInt(report.rewardPoints)),
    )

    if (typeof report.xpGain === 'number' && Number.isFinite(report.xpGain)) {
      table.append(
        tableRow('XP', `+${Math.max(0, Math.floor(report.xpGain))}`),
        tableRow('Wave XP mult', `x${(report.xpMultiplier ?? 1).toFixed(2)}`),
        tableRow('Level', `${report.levelBefore ?? 0} → ${report.levelAfter ?? report.levelBefore ?? 0}`),
      )
    }

    table.append(
      tableRow('Penalty', `x${report.penaltyFactor.toFixed(2)}`, warn ? 'ng-screen-val-danger' : 'ng-screen-val-ok'),
    )

    // Boss wave rows.
    if (report.bossWave) {
      const bossLabel = report.bossName ? ` (${report.bossName.toUpperCase()})` : ''
      if (report.bossKilled) {
        table.append(
          tableRow(
            `BOSS: DEFEATED${bossLabel}`,
            `+${formatNumber(report.bossBonusGold ?? 0, numberFormat)} gold  +${formatPaladyumInt(report.bossBonusPoints ?? 0)} Paladyum`,
            'ng-screen-val-ok',
          ),
        )
      } else if (report.bossEscaped) {
        table.append(
          tableRow(
            `BOSS: ESCAPED${bossLabel}`,
            `base took ${formatNumber(report.baseDamageFromEscapes, numberFormat)} damage`,
            'ng-screen-val-danger',
          ),
        )
      }
    }

    b.appendChild(table)

    const c = btn('Continue', 'btn btn-primary')
    const overlay = mountModal(modal)
    const startedAt = performance.now()
    let done = false
    let timerId: number | null = null
    const finish = () => {
      if (done) return
      done = true
      if (timerId !== null) window.clearInterval(timerId)
      overlay.remove()
      game?.continueNextWave()
    }

    c.onclick = () => finish()

    const autoBox = el('div', 'ng-screen-auto')

    const autoLabel = el('div', 'mono ng-screen-auto-label')

    const barOuter = el('div', 'bar ng-screen-auto-bar')

    const barInner = el('div', 'fill ng-auto-p0')
    barOuter.appendChild(barInner)

    autoBox.append(autoLabel, barOuter)

    const row = el('div', 'ng-screen-actions')
    row.appendChild(c)
    b.append(row)

    if (delaySec > 0) {
      autoLabel.textContent = `Auto-continue in ${delaySec.toFixed(1)}s`
      b.appendChild(autoBox)

      timerId = window.setInterval(() => {
        if (done) return
        const elapsed = (performance.now() - startedAt) / 1000
        const left = Math.max(0, delaySec - elapsed)
        const progress = Math.max(0, Math.min(1, elapsed / delaySec))
        const step = Math.max(0, Math.min(AUTO_BAR_STEPS, Math.round(progress * AUTO_BAR_STEPS)))
        autoLabel.textContent = `Auto-continue in ${left.toFixed(1)}s`
        // Width is class-stepped (no inline styles).
        barInner.className = `fill ng-auto-p${step}`
        if (left <= 0) finish()
      }, 100)
    }

    modal.append(h, b)
  }

  function showOffline(result: OfflineProgressResult) {
    offlineModalOpen = true
    setScreen('offline')

    const modal = el('div', 'panel ng-screen-modal ng-screen-offline-modal')

    const h = el('div', 'panel-header')
    h.textContent = 'Offline progress'

    const b = el('div', 'panel-body ng-screen-body')

    const table = el('div', 'ng-screen-table')
    const tableRow = (k: string, v: string) => {
      const r = el('div', 'ng-screen-tr')
      const kk = el('div', 'ng-screen-th')
      kk.textContent = k
      const vv = el('div', 'mono ng-screen-td')
      vv.textContent = v
      r.append(kk, vv)
      return r
    }

    const numberFormat = lastState?.settings.numberFormat ?? 'suffix'

    table.append(
      tableRow('Time away', formatTimeHhMm(result.elapsedSec)),
      tableRow('Efficiency', `${formatPct(result.factorApplied)} of active income`),
      tableRow('Farm wave', String(result.farmWave)),
      tableRow('Offline waves (equiv)', String(result.offlineWaves)),
      tableRow('Gold', `+${formatNumber(result.gainedGold, numberFormat)}`),
      tableRow('Palladium', `+${formatPaladyumInt(result.gainedPoints)}`),
      tableRow('XP', `+${Math.max(0, Math.floor(result.gainedXp))}`),
      tableRow('Levels gained', `+${Math.max(0, Math.floor(result.levelsGained))}`),
    )

    const note = el('div', 'muted ng-screen-note')
    note.textContent = result.estimatedKillRatioNoteTR

    b.append(table, note)

    if (result.capped) {
      const capped = el('div', 'mono ng-offline-capped')
      capped.textContent = `Capped at ${config.progression.offlineMaxHours} hours`
      b.appendChild(capped)
    }

    const overlay = mountModal(modal)

    const collect = btn('Collect', 'btn btn-primary')

    collect.onclick = async () => {
      const g = game
      if (!g) return
      collect.disabled = true
      try {
        await withLoading(async () => {
          // Rewards are being applied: persistence is allowed again, and
          // stateAfter already carries the new lastSaveTimestampUTC.
          offlineModalOpen = false
          g.setSnapshot(result.stateAfter)
          lastState = g.getSnapshot()

          // Offline collection should never start gameplay automatically.
          g.setPaused(true)
        })

        overlay.remove()
        setScreen('menu')
      } catch (e) {
        alert(String((e as any)?.message ?? e))
      } finally {
        collect.disabled = false
      }
    }

    const row = el('div', 'ng-screen-actions')
    row.append(collect)
    b.appendChild(row)

    modal.append(h, b)
  }

  function showGameOver(summary: RunSummary) {
    const modal = el('div', 'panel ng-screen-modal ng-screen-gameover-modal')

    const h = el('div', 'panel-header')
    h.textContent = 'Run ended'

    const b = el('div', 'panel-body ng-screen-body')

    const table = el('div', 'ng-screen-table')
    const tableRow = (k: string, v: string) => {
      const r = el('div', 'ng-screen-tr')
      const kk = el('div', 'ng-screen-th')
      kk.textContent = k
      const vv = el('div', 'mono ng-screen-td')
      vv.textContent = v
      r.append(kk, vv)
      return r
    }

    table.append(
      tableRow('Ended at wave', String(summary.endedAtWave)),
      tableRow('Total gold', formatNumber(summary.totalGoldThisRun, lastState?.settings.numberFormat ?? 'suffix')),
      tableRow('Time', formatTimeMMSS(summary.totalTimeSec)),
    )

    b.appendChild(table)

    // Progressive unlocks: what this run unlocked (hidden when empty).
    if (summary.newUnlocks && summary.newUnlocks.length > 0) {
      const sec = el('div', 'ng-unlocked-list')
      const t = el('div', 'ng-unlocked-title')
      t.textContent = 'Unlocked this run'
      sec.appendChild(t)
      for (const u of summary.newUnlocks) {
        const line = el('div', 'mono ng-unlocked-line')
        line.textContent = u.label
        sec.appendChild(line)
      }
      b.appendChild(sec)
    }

    const overlay = mountModal(modal)

    const row = el('div', 'ng-screen-actions')

    const menu = btn('Menu', 'btn btn-primary')
    menu.onclick = () => {
      void (async () => {
        if (!game) {
          overlay.remove()
          setScreen('menu')
          return
        }

        // Capture latest snapshot and persist before leaving.
        game.setPaused(true)
        const snapshot = game.getSnapshot()
        lastState = snapshot

        overlay.remove()
        setScreen('menu')
      })()
    }

    row.append(menu)
    b.appendChild(row)

    modal.append(h, b)
  }

  function bindGame(g: NeonGridGame) {
    game = g
    let scheduled = false
    game.onSim((pub) => {
      lastSim = pub
      lastState = pub.state

      if (scheduled) return
      scheduled = true
      requestAnimationFrame(() => {
        scheduled = false
        if (screen === 'hud' || screen === 'settings' || screen === 'stats') {
          render()
        }
      })
    })

    // Initial render once state is available.
    lastState = g.getSnapshot()
    lastSim = null

    if (resetRequested) {
      resetRequested = false
      setFreshLocalSnapshot(true)
    }
    render()

    // Boot into menu if needed.
    if (screen === 'boot') render()
  }

  function setHUDState(s: GameState) {
    lastState = s
  }

  // Mid-run unlock toast(s): "Unlocked: <label>".
  function showUnlockToast(labels: string[]) {
    // Unlocks granted in the same moment are merged into one line.
    notifyUnlocked(labels)
  }

  return {
    bindGame,
    setHUDState,
    setScreen,
    showWaveComplete,
    showOffline,
    showGameOver,
    showBossBanner,
    showUnlockToast,
    isOfflinePending,
  }
}
