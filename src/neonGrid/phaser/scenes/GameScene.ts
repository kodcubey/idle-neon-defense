import Phaser from 'phaser'
import type { GameConfig, GameState } from '../../types'
import { SimEngine, type SimCallbacks, type SimPublic } from '../../sim/SimEngine'
import { calcBaseHPMax } from '../../sim/actions'

// Away longer than this: app.ts grants offline progress, so the sim must not also
// catch up the hidden time (no double reward).
const AWAY_OFFLINE_SKIP_CATCHUP_SEC = 300

export class GameScene extends Phaser.Scene {
  private cfg!: GameConfig
  private engine!: SimEngine
  private onSimPublic!: (pub: SimPublic) => void

  private bgm?: Phaser.Sound.BaseSound

  private accumulator = 0
  private fixedDt = 1 / 60

  private gfx!: Phaser.GameObjects.Graphics
  private fx!: Phaser.GameObjects.Graphics
  private bossNameText!: Phaser.GameObjects.Text

  private vTimeSec = 0

  private hiddenAtUTC: number | null = null

  private enemySides = new Map<string, number>()
  private prevEnemyHP = new Map<number, number>()
  private prevEnemyAlive = new Map<number, boolean>()
  private enemyHitFx = new Map<number, { untilSec: number; crit: boolean }>()
  private prevEnemyPos = new Map<number, { x: number; y: number }>()

  private enemyDeathFx: Array<{ x: number; y: number; t0: number; kind: 'kill' | 'escape'; scale?: number }> = []

  private prevProjectilePos = new Map<number, { x: number; y: number }>()
  private prevProjectileAlive = new Map<number, boolean>()

  private projectileImpactFx: Array<{
    x: number
    y: number
    t0: number
    crit: boolean
    a: number
    id: number
    targetId: number
    kind?: string
  }> = []
  private muzzleFxUntilSec = 0
  private muzzleCritUntilSec = 0
  private prevBaseHP = Number.NaN

  private seenCardFxIds = new Set<number>()
  private cardFxBursts: Array<{ fx: NonNullable<SimPublic['cardFx']>[number]; t0: number }> = []

  private skillProcFx: Array<{ kind: NonNullable<SimPublic['skillsRuntime']>['lastProc']; t0: number }> = []
  private prevLastProc: NonNullable<SimPublic['skillsRuntime']>['lastProc'] | undefined = undefined

  private towerPulseUntilSec = 0
  private baseImpactUntilSec = 0
  private lastImpactShakeAtSec = -999

  constructor() {
    super('Game')
  }

  create() {
    const bridge = this.game.registry.get('neonGrid.init') as {
      cfg: GameConfig
      initialState: GameState
      callbacks: SimCallbacks
      onEngineReady: (e: SimEngine) => void
      onSimPublic: (pub: SimPublic) => void
    }

    this.cfg = bridge.cfg
    this.onSimPublic = bridge.onSimPublic
    this.enemySides = new Map(this.cfg.enemies.types.map((t) => [t.id, t.sides]))

    this.fixedDt = 1 / this.cfg.sim.tickHz

    this.gfx = this.add.graphics()
    this.fx = this.add.graphics()

    // Boss name label (small uppercase monospace). Hidden unless a boss is alive.
    this.bossNameText = this.add
      .text(0, 0, '', {
        fontFamily: '"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: '10px',
        color: this.cfg.ui.palette.text,
      })
      .setOrigin(0.5, 1)
      .setDepth(10)
      .setVisible(false)

    this.engine = new SimEngine({
      initialState: bridge.initialState,
      config: this.cfg,
      callbacks: bridge.callbacks,
      viewport: { width: this.scale.width, height: this.scale.height },
    })

    bridge.onEngineReady(this.engine)

    this.initBgm()

    // Phaser (and browsers) can throttle/pause the main loop on tab switches.
    // To avoid the game feeling "stuck", track time spent away and feed it into
    // the sim accumulator when focus returns.
    this.installFocusRecovery()

    const onResize = (gameSize: Phaser.Structs.Size) => {
      this.engine.setViewport({ width: gameSize.width, height: gameSize.height })
    }
    this.scale.on('resize', onResize)
    const removeResize = () => this.scale.off('resize', onResize)
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => removeResize())
    this.events.once(Phaser.Scenes.Events.DESTROY, () => removeResize())
  }

  private installFocusRecovery() {
    const onHidden = () => {
      this.hiddenAtUTC = Date.now()
    }

    const onVisible = () => {
      if (this.hiddenAtUTC === null) return
      const elapsedSec = Math.max(0, (Date.now() - this.hiddenAtUTC) / 1000)
      this.hiddenAtUTC = null

      // Long away time is handled as offline progress (app.ts). Skip the
      // accumulator catch-up so the player does not get both.
      if (elapsedSec > AWAY_OFFLINE_SKIP_CATCHUP_SEC) return

      // Only catch up when gameplay is actually running.
      // If the user paused (menu / wave complete), keep it paused.
      if (!this.engine?.isPaused()) {
        this.accumulator = Math.min(30, this.accumulator + elapsedSec)
      }
    }

    const onVisibility = () => {
      if (document.hidden) onHidden()
      else onVisible()
    }

    const onBlur = () => {
      // Some platforms may fire blur without a visibility change (e.g. app switch).
      if (this.hiddenAtUTC === null) onHidden()
    }

    const onFocus = () => {
      onVisible()
    }

    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('blur', onBlur)
    window.addEventListener('focus', onFocus)

    const remove = () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('focus', onFocus)
    }
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => remove())
    this.events.once(Phaser.Scenes.Events.DESTROY, () => remove())
  }

  update(_time: number, deltaMs: number) {
    // When the tab is inactive, browsers may throttle RAF/timeouts.
    // Delta can become very large; don't drop that time (feels like the game "stops").
    // Instead, keep it in an accumulator and process a bounded amount per frame,
    // letting the sim catch up over a few frames after returning.
    const rawDeltaSec = deltaMs / 1000
    const deltaSec = Number.isFinite(rawDeltaSec) ? Math.max(0, rawDeltaSec) : 0

    // Visual time is kept stable to avoid huge pulse jumps.
    this.vTimeSec += Math.min(0.25, deltaSec)
    this.accumulator += deltaSec

    // Prevent a single long-delayed frame from doing unbounded work.
    // (This also avoids locking up the UI after a long tab switch.)
    const maxSimSecPerFrame = 0.75
    const maxSteps = Math.max(1, Math.ceil(maxSimSecPerFrame / this.fixedDt))
    let steps = 0
    while (this.accumulator >= this.fixedDt && steps < maxSteps) {
      this.engine.tick(this.fixedDt)
      this.accumulator -= this.fixedDt
      steps++
    }

    // Keep the backlog bounded; if the user was away for hours, we don't want
    // to spend minutes fast-forwarding. (This is "tab switch" smoothing, not offline sim.)
    this.accumulator = Math.min(this.accumulator, 30)

    const pub = this.engine.getPublic()
    const reduceFx = !!pub.state.settings.reduceEffects

    // Skill card FX events are drained ONCE per frame: the sim buffer may hold
    // events from several ticks (FPS < 60), so nothing is lost. With reduced
    // effects on, the events are still drained and then discarded.
    const fxEvents = this.engine.drainCardFx()
    if (!reduceFx && fxEvents.length > 0) {
      for (const fx of fxEvents) {
        if (this.seenCardFxIds.has(fx.id)) continue
        this.seenCardFxIds.add(fx.id)
        this.cardFxBursts.push({ fx, t0: this.vTimeSec })
      }
      if (this.seenCardFxIds.size > 2000) {
        // Keep memory bounded.
        this.seenCardFxIds = new Set<number>(Array.from(this.seenCardFxIds).slice(-700))
      }
    }

    this.onSimPublic(pub)
    this.render(pub)

    // Keep volume in sync with state (UI slider).
    if (this.sound) {
      const muted = !!(pub.state.settings as any).audioMuted
      this.sound.mute = muted
      this.sound.volume = clamp01(pub.state.settings.audioMaster)
    }
  }

  private initBgm() {
    const key = 'neonGrid.bgm'

    const fromRegistry = this.game.registry.get(key) as Phaser.Sound.BaseSound | undefined
    if (fromRegistry) {
      this.bgm = fromRegistry
    } else {
      // Ensure audio is attempted again after a user gesture (browser autoplay policies).
      document.addEventListener(
        'pointerdown',
        () => {
          this.tryStartBgm(key)
        },
        { once: true, capture: true },
      )
      this.tryStartBgm(key)
    }

    // Apply initial volume.
    try {
      const s = this.engine?.getSnapshot()
      if (s) {
        const muted = !!(s.settings as any).audioMuted
        this.sound.mute = muted
        this.sound.volume = clamp01(s.settings.audioMaster)
      }
    } catch {
      // ignore
    }
  }

  private tryStartBgm(registryKey: string) {
    if (this.bgm) return
    if (!this.cache.audio.exists('bgm')) return

    const music = this.sound.add('bgm', { loop: true })
    const ok = music.play()
    if (!ok) return

    this.bgm = music
    this.game.registry.set(registryKey, music)
  }

  private render(pub: SimPublic) {
    const w = this.scale.width
    const h = this.scale.height

    const reduceFx = !!pub.state.settings.reduceEffects

    this.gfx.clear()
    this.fx.clear()

    // Boss name text is hidden unless an alive boss redraws it below.
    this.bossNameText.setVisible(false)

    // Maintain compact effect buffers to keep perf stable.
    if (this.enemyDeathFx.length > 64) this.enemyDeathFx = this.enemyDeathFx.slice(-64)
    if (this.projectileImpactFx.length > 96) this.projectileImpactFx = this.projectileImpactFx.slice(-96)

    // Palette: every color has one meaning.
    const pal = this.cfg.ui.palette
    const player = hexTo0x(pal.player)
    const special = hexTo0x(pal.special)
    const success = hexTo0x(pal.success)
    const reward = hexTo0x(pal.reward)
    const text = hexTo0x(pal.text)
    const danger = hexTo0x(pal.danger)
    const bg = hexTo0x(pal.bg)

    // Background grid: static 1px neutral lines.
    this.gfx.lineStyle(1, text, 0.05)
    const grid = 48
    for (let x = 0; x <= w; x += grid) this.gfx.lineBetween(x, 0, x, h)
    for (let y = 0; y <= h; y += grid) this.gfx.lineBetween(0, y, w, y)

    // Arena bounds: 1px line.
    const b = pub.arena.bounds
    this.gfx.lineStyle(1, text, 0.14)
    this.gfx.strokeRect(b.left, b.top, b.right - b.left, b.bottom - b.top)

    // Base zone (escape trigger): flat 1px ring.
    const half = pub.arena.baseHalfSize
    this.gfx.lineStyle(1, player, 0.18)
    this.gfx.strokeCircle(pub.arena.center.x, pub.arena.center.y, half)

    // Tower: flat pentagon, 1px outline, center dot.
    const towerX = pub.tower.pos.x
    const towerY = pub.tower.pos.y
    this.drawTower({ x: towerX, y: towerY, player, bg })

    // Range ring: dashed 1px at 25% alpha.
    this.drawDashedCircle(towerX, towerY, pub.tower.range, 0.25, player)

    const skillCardsEquipped = (pub.state as any).skillCardsEquipped as Record<number, string | null> | undefined
    const hasCard = (id: string) => !!skillCardsEquipped && (skillCardsEquipped[1] === id || skillCardsEquipped[2] === id || skillCardsEquipped[3] === id)

    // ---- Skill Card visuals: thin flat line work in the special color ----
    if (!reduceFx && hasCard('SC_SHIELD_DOME')) {
      this.drawDashedCircle(pub.arena.center.x, pub.arena.center.y, pub.arena.baseHalfSize + 30, 0.4, special)
      this.gfx.lineStyle(1, special, 0.2)
      this.gfx.strokeCircle(pub.arena.center.x, pub.arena.center.y, (pub.arena.baseHalfSize + 30) * 0.86)
    }

    if (!reduceFx && hasCard('SC_WALL_FIELD')) {
      const rr = Math.max(40, Math.min(pub.tower.range * 0.65, pub.tower.range))
      this.drawDashedCircle(towerX, towerY, rr, 0.3, special)
    }

    if (!reduceFx && hasCard('SC_SPIN_SWORD')) {
      const r = 72
      const phase = this.vTimeSec * 2.2
      this.gfx.lineStyle(1, special, 0.25)
      this.gfx.strokeCircle(towerX, towerY, r)
      this.gfx.lineStyle(1.5, special, 0.5)
      for (let i = 0; i < 3; i++) {
        const a0 = phase + (i * Math.PI * 2) / 3
        this.gfx.lineBetween(
          towerX + Math.cos(a0) * 12,
          towerY + Math.sin(a0) * 12,
          towerX + Math.cos(a0) * r,
          towerY + Math.sin(a0) * r,
        )
      }
    }

    if (!reduceFx && hasCard('SC_DRONE_GUNNER')) {
      const a = this.vTimeSec * 2.1
      const x = towerX + Math.cos(a) * 44
      const y = towerY + Math.sin(a) * 44
      this.gfx.lineStyle(1, success, 0.8)
      this.gfx.strokeRect(x - 4, y - 4, 8, 8)
      this.gfx.lineStyle(1, success, 0.5)
      this.gfx.lineBetween(x, y - 8, x, y - 4)
      this.gfx.lineBetween(x + 4, y, x + 8, y)
    }

    if (!reduceFx && hasCard('SC_UZI_SPRAY')) {
      this.gfx.lineStyle(1, special, 0.3)
      this.gfx.strokeCircle(towerX, towerY, 24)
      this.gfx.lineBetween(towerX - 28, towerY, towerX - 24, towerY)
      this.gfx.lineBetween(towerX + 24, towerY, towerX + 28, towerY)
    }

    if (!reduceFx && hasCard('SC_LIGHTNING_ARC')) {
      const r = 34
      const phase = this.vTimeSec * 3.1
      this.gfx.lineStyle(1, special, 0.4)
      for (let i = 0; i < 3; i++) {
        const a = phase + (i * Math.PI * 2) / 3
        const x = towerX + Math.cos(a) * r
        const y = towerY + Math.sin(a) * r
        this.gfx.lineBetween(x - 3, y, x + 3, y)
        this.gfx.lineBetween(x, y - 3, x, y + 3)
      }
    }

    if (!reduceFx && hasCard('SC_RICOCHET')) {
      const rr = 36
      const phase = this.vTimeSec * 2.0
      this.gfx.lineStyle(1, special, 0.35)
      for (let i = 0; i < 2; i++) {
        const a = phase + i * Math.PI
        this.gfx.lineBetween(
          towerX + Math.cos(a) * rr,
          towerY + Math.sin(a) * rr,
          towerX + Math.cos(a + 0.35) * (rr + 10),
          towerY + Math.sin(a + 0.35) * (rr + 10),
        )
      }
    }

    if (!reduceFx && hasCard('SC_FREEZE_PULSE')) {
      const r = pub.tower.range * 0.28 + 18
      this.drawDashedCircle(towerX, towerY, r, 0.2, special)
    }

    if (!reduceFx && hasCard('SC_MINE_GRID')) {
      this.gfx.lineStyle(1, special, 0.3)
      this.gfx.strokeRect(towerX - 22, towerY - 22, 44, 44)
    }

    // Laser Beam visual to the current lead enemy (sim handles damage ticks).
    if (!reduceFx && hasCard('SC_LASER_BEAM') && pub.enemies.length > 0) {
      let best: { e: typeof pub.enemies[number]; d: number } | null = null
      for (const e of pub.enemies) {
        if (!e.alive) continue
        const dx = e.x - pub.tower.pos.x
        const dy = e.y - pub.tower.pos.y
        const d = Math.hypot(dx, dy)
        if (d > pub.tower.range) continue
        if (!best || d < best.d || (d === best.d && e.id < best.e.id)) best = { e, d }
      }
      if (best) {
        this.gfx.lineStyle(1.5, special, 0.6)
        this.gfx.lineBetween(towerX, towerY, best.e.x, best.e.y)
        this.gfx.lineStyle(1, special, 0.5)
        this.gfx.lineBetween(best.e.x - 6, best.e.y, best.e.x + 6, best.e.y)
        this.gfx.lineBetween(best.e.x, best.e.y - 6, best.e.x, best.e.y + 6)
      }
    }

    // Skills runtime visuals (buffs + procs): static 1px line work.
    const sr = pub.skillsRuntime
    if (!reduceFx && sr) {
      if (sr.adrenalActive) {
        this.gfx.lineStyle(1, special, 0.35)
        this.gfx.strokeCircle(towerX, towerY, 30)
      }
      if (sr.tacticalActive) {
        this.drawDashedCircle(towerX, towerY, pub.tower.range + 10, 0.2, special)
      }
      if (sr.guardChargeReady) {
        this.gfx.lineStyle(1, special, 0.4)
        this.gfx.strokeRect(towerX - 16, towerY - 16, 32, 32)
      }

      // Aegis charges shown as small arcs around the base.
      const charges = Math.max(0, Math.floor(sr.aegisCharge ?? 0))
      if (charges > 0) {
        const r = pub.arena.baseHalfSize + 14
        this.gfx.lineStyle(1.5, special, 0.45)
        for (let i = 0; i < Math.min(2, charges); i++) {
          const a0 = Math.PI / 4 + i * Math.PI
          this.gfx.beginPath()
          this.gfx.arc(pub.arena.center.x, pub.arena.center.y, r, a0, a0 + 0.9)
          this.gfx.strokePath()
        }
      }

      // Proc bursts: detect changes and animate.
      const proc = sr.lastProc
      if (proc && proc !== this.prevLastProc) {
        this.skillProcFx.push({ kind: proc, t0: this.vTimeSec })
      }
      this.prevLastProc = proc
    }

    // Base HP bar (flat, 1px border).
    const maxHP = Math.max(1, calcBaseHPMax(pub.state, this.cfg))
    const hpPct = clamp01(pub.state.baseHP / maxHP)
    const barW = 58
    const barH = 6
    const x0 = pub.tower.pos.x - barW / 2
    const y0 = pub.tower.pos.y - 18
    this.gfx.fillStyle(bg, 0.85)
    this.gfx.fillRect(x0, y0, barW, barH)
    this.gfx.fillStyle(success, 0.9)
    this.gfx.fillRect(x0 + 1, y0 + 1, Math.max(0, (barW - 2) * hpPct), barH - 2)
    this.gfx.lineStyle(1, text, 0.3)
    this.gfx.strokeRect(x0, y0, barW, barH)

    // Base damage feedback (state/timers unchanged).
    if (!Number.isFinite(this.prevBaseHP)) this.prevBaseHP = pub.state.baseHP
    if (pub.state.baseHP < this.prevBaseHP - 1e-9) {
      if (!reduceFx) {
        this.enemyDeathFx.push({ x: pub.tower.pos.x, y: pub.tower.pos.y, t0: this.vTimeSec, kind: 'escape' })
        this.muzzleFxUntilSec = Math.max(this.muzzleFxUntilSec, this.vTimeSec + 0.08)
        this.baseImpactUntilSec = Math.max(this.baseImpactUntilSec, this.vTimeSec + 0.45)
        this.cameras.main.shake(90, 0.002)
      }
    }
    this.prevBaseHP = pub.state.baseHP

    // Base impact / escape shockwave: flat danger line work.
    if (!reduceFx && this.vTimeSec < this.baseImpactUntilSec) {
      const k = clamp01((this.baseImpactUntilSec - this.vTimeSec) / 0.45)
      const bSize = pub.arena.baseHalfSize
      const r1 = bSize + (1 - k) * 120
      this.gfx.lineStyle(1, danger, 0.5 * k)
      this.gfx.strokeCircle(pub.arena.center.x, pub.arena.center.y, r1)
      this.gfx.lineStyle(1, danger, 0.25 * k)
      this.gfx.strokeCircle(pub.arena.center.x, pub.arena.center.y, bSize)
    }

    // Projectiles: 1.5px line segments, no halo.
    if (pub.projectiles.length > 0) {
      let shotThisFrame = false
      let critShotThisFrame = false
      for (const p of pub.projectiles) {
        const wasAlive = this.prevProjectileAlive.get(p.id) ?? false
        this.prevProjectileAlive.set(p.id, p.alive)

        const prev = this.prevProjectilePos.get(p.id)
        this.prevProjectilePos.set(p.id, { x: p.x, y: p.y })

        // Detect impact (projectile died this frame). We treat all deaths as hits;
        // missing is rare (target gone) and still looks fine as a tiny fizz.
        if (!reduceFx && wasAlive && !p.alive) {
          const a = prev ? Math.atan2(p.y - prev.y, p.x - prev.x) : 0
          const crit = p.damageMult > 1.000001
          const kind = (p as any).kind as string | undefined
          this.projectileImpactFx.push({ x: p.x, y: p.y, t0: this.vTimeSec, crit, a, id: p.id, targetId: p.targetEnemyId, kind })

          // Also drive enemy hit flash so impacts + enemy feedback match.
          // If the enemy died this frame, the death burst will dominate anyway.
          this.setEnemyHitFx(p.targetEnemyId, 0.12, crit)

          // Small camera shake on crit impacts (throttled).
          if (crit && this.vTimeSec - this.lastImpactShakeAtSec > 0.12) {
            this.lastImpactShakeAtSec = this.vTimeSec
            this.cameras.main.shake(55, 0.0014)
          }
        }

        if (!p.alive) continue

        if (!wasAlive) {
          shotThisFrame = true
          if (p.damageMult > 1.000001) critShotThisFrame = true
        }

        const kind = (p as any).kind as string | undefined
        const isCrit = p.damageMult > 1.000001
        const base = kind === 'UZI' || kind === 'DRONE' ? special : player
        const c = isCrit ? reward : base

        const dx = prev ? p.x - prev.x : 0
        const dy = prev ? p.y - prev.y : 0
        const dist = Math.hypot(dx, dy)
        const inv = dist <= 1e-6 ? 0 : 1 / dist
        const nx = dx * inv
        const ny = dy * inv
        const len = (kind === 'UZI' ? 7 : 9) + Math.min(8, dist * 0.5)

        this.gfx.lineStyle(isCrit ? 2 : 1.5, c, 0.9)
        if (prev) {
          this.gfx.lineBetween(p.x - nx * len, p.y - ny * len, p.x + nx * 1.5, p.y + ny * 1.5)
        } else {
          // Fallback first frame.
          this.gfx.lineBetween(p.x - 2, p.y, p.x + 2, p.y)
        }
      }

      if (!reduceFx && shotThisFrame) {
        this.muzzleFxUntilSec = Math.max(this.muzzleFxUntilSec, this.vTimeSec + 0.09)
        if (critShotThisFrame) this.muzzleCritUntilSec = Math.max(this.muzzleCritUntilSec, this.vTimeSec + 0.12)
        this.towerPulseUntilSec = Math.max(this.towerPulseUntilSec, this.vTimeSec + (critShotThisFrame ? 0.18 : 0.14))
      }
    }

    // Cleanup old projectile positions.
    if (this.prevProjectilePos.size > 1600) {
      for (const [id, _] of this.prevProjectilePos) {
        const alive = this.prevProjectileAlive.get(id)
        if (!alive) {
          this.prevProjectilePos.delete(id)
          this.prevProjectileAlive.delete(id)
        }
      }
    }

    // Projectile impacts: brief hit flashes only (<= 120 ms).
    if (!reduceFx && this.projectileImpactFx.length > 0) {
      const keep: typeof this.projectileImpactFx = []
      for (const fx of this.projectileImpactFx) {
        const age = this.vTimeSec - fx.t0
        const dur = 0.12
        if (age < 0 || age > dur) continue
        keep.push(fx)

        const k = clamp01(1 - age / dur)
        const kind = fx.kind
        const baseC = kind === 'UZI' || kind === 'DRONE' ? special : player
        const c = fx.crit ? reward : baseC
        this.fx.lineStyle(1, c, 0.7 * k)
        this.fx.strokeCircle(fx.x, fx.y, 3 + age * 60)
      }
      this.projectileImpactFx = keep
    }

    // Skill Card bursts (from sim events): lightning, ricochet, pulses (flat line work).
    if (!reduceFx && this.cardFxBursts.length > 0) {
      const keep: typeof this.cardFxBursts = []
      for (const bfx of this.cardFxBursts) {
        const age = this.vTimeSec - bfx.t0
        const fx = bfx.fx
        const dur =
          fx.kind === 'MINE_BLAST' ? 0.44 : fx.kind === 'FREEZE_PULSE' ? 0.58 : fx.kind === 'WALL_PULSE' ? 0.52 : 0.22
        if (age < 0 || age > dur) continue
        keep.push(bfx)

        const k = clamp01(1 - age / dur)

        if (fx.kind === 'LIGHTNING_ARC' || fx.kind === 'RICOCHET') {
          const isRic = fx.kind === 'RICOCHET'
          const rays = 7
          const dx = fx.x1 - fx.x0
          const dy = fx.y1 - fx.y0
          const dist = Math.hypot(dx, dy)
          const inv = dist <= 1e-6 ? 0 : 1 / dist
          const nx = -dy * inv
          const ny = dx * inv
          const phase = fx.id * 0.71

          if (isRic) {
            // Segmented line to read as "bounce".
            const segs = 5
            this.gfx.lineStyle(1.5, special, 0.7 * k)
            for (let i = 0; i < segs; i++) {
              const t0 = i / segs
              const t1 = (i + 0.65) / segs
              this.gfx.lineBetween(
                fx.x0 + dx * t0,
                fx.y0 + dy * t0,
                fx.x0 + dx * Math.min(1, t1),
                fx.y0 + dy * Math.min(1, t1),
              )
            }

            // Endpoint star.
            const star = 6
            const rr0 = 8
            const rr1 = 20 + 12 * (1 - k)
            const ph = fx.id * 0.33
            this.gfx.lineStyle(1, special, 0.45 * k)
            for (let i = 0; i < star; i++) {
              const a = ph + (i * Math.PI * 2) / star
              this.gfx.lineBetween(
                fx.x1 + Math.cos(a) * rr0,
                fx.y1 + Math.sin(a) * rr0,
                fx.x1 + Math.cos(a) * rr1,
                fx.y1 + Math.sin(a) * rr1,
              )
            }
          } else {
            // Jagged filament.
            this.gfx.lineStyle(1.5, special, 0.75 * k)
            let px = fx.x0
            let py = fx.y0
            for (let i = 1; i <= rays; i++) {
              const t = i / rays
              const wob = (Math.sin(phase + i * 2.0) + 0.5 * Math.sin(phase * 0.7 + i * 3.3)) * (6 + 8 * (1 - k))
              const x = fx.x0 + dx * t + nx * wob
              const y = fx.y0 + dy * t + ny * wob
              this.gfx.lineBetween(px, py, x, y)
              px = x
              py = y
            }

            // Secondary branching filament.
            this.gfx.lineStyle(1, special, 0.35 * k)
            let bx = fx.x0
            let by = fx.y0
            for (let i = 1; i <= rays; i++) {
              const t = i / rays
              const wob = (Math.sin(phase * 1.3 + i * 2.6) - 0.6 * Math.sin(phase + i * 1.9)) * (4 + 7 * (1 - k))
              const x = fx.x0 + dx * t + nx * wob
              const y = fx.y0 + dy * t + ny * wob
              this.gfx.lineBetween(bx, by, x, y)
              bx = x
              by = y
            }

            this.gfx.lineStyle(1, special, 0.4 * k)
            this.gfx.strokeCircle(fx.x1, fx.y1, 8 + 10 * (1 - k))
          }
        } else if (fx.kind === 'MINE_BLAST') {
          const r = fx.r + (1 - k) * 140
          this.gfx.lineStyle(1.5, special, 0.55 * k)
          this.gfx.strokeCircle(fx.x, fx.y, r)
          this.gfx.lineStyle(1, special, 0.3 * k)
          this.gfx.strokeCircle(fx.x, fx.y, fx.r)

          // Debris rays.
          const rays = 10
          const phase = fx.id * 0.42
          this.gfx.lineStyle(1, special, 0.35 * k)
          for (let i = 0; i < rays; i++) {
            const a = phase + (i * Math.PI * 2) / rays
            this.gfx.lineBetween(
              fx.x + Math.cos(a) * (fx.r * 0.4),
              fx.y + Math.sin(a) * (fx.r * 0.4),
              fx.x + Math.cos(a) * (r * 0.95),
              fx.y + Math.sin(a) * (r * 0.95),
            )
          }

          if (k > 0.92) this.cameras.main.shake(60, 0.0012)
        } else if (fx.kind === 'FREEZE_PULSE') {
          const r = fx.r + (1 - k) * 120
          this.gfx.lineStyle(1.5, special, 0.5 * k)
          this.gfx.strokeCircle(fx.x, fx.y, r)
          this.gfx.lineStyle(1, special, 0.3 * k)
          this.gfx.strokeCircle(fx.x, fx.y, fx.r)

          // Snowflake spokes.
          const spokes = 8
          const phase = fx.id * 0.27
          this.gfx.lineStyle(1, special, 0.3 * k)
          for (let i = 0; i < spokes; i++) {
            const a = phase + (i * Math.PI * 2) / spokes
            this.gfx.lineBetween(
              fx.x + Math.cos(a) * (r * 0.35),
              fx.y + Math.sin(a) * (r * 0.35),
              fx.x + Math.cos(a) * (r * 0.95),
              fx.y + Math.sin(a) * (r * 0.95),
            )
          }
        } else if (fx.kind === 'WALL_PULSE') {
          const r = fx.r + (1 - k) * 80
          this.gfx.lineStyle(1.5, special, 0.55 * k)
          this.gfx.strokeCircle(fx.x, fx.y, r)

          // Hex pulse overlay.
          const sides = 6
          const a0 = fx.id * 0.2 + (1 - k) * 0.6
          let px = fx.x + Math.cos(a0) * r
          let py = fx.y + Math.sin(a0) * r
          this.gfx.lineStyle(1, special, 0.3 * k)
          for (let i = 1; i <= sides; i++) {
            const a = a0 + (i * Math.PI * 2) / sides
            const x = fx.x + Math.cos(a) * r
            const y = fx.y + Math.sin(a) * r
            this.gfx.lineBetween(px, py, x, y)
            px = x
            py = y
          }
        }
      }
      this.cardFxBursts = keep
    }

    // Skill proc bursts: thin special line work.
    if (!reduceFx && this.skillProcFx.length > 0) {
      const keep: typeof this.skillProcFx = []
      for (const fx of this.skillProcFx) {
        const age = this.vTimeSec - fx.t0
        const dur = 0.55
        if (age < 0 || age > dur) continue
        keep.push(fx)
        const k = clamp01(1 - age / dur)

        const baseX = pub.arena.center.x
        const baseY = pub.arena.center.y
        const r0 = pub.arena.baseHalfSize + 8
        const r = r0 + (1 - k) * 150

        // Core ring pulse (universal)
        this.gfx.lineStyle(1, special, 0.5 * k)
        this.gfx.strokeCircle(baseX, baseY, r)
        this.gfx.lineStyle(1, special, 0.25 * k)
        this.gfx.strokeCircle(baseX, baseY, r * 0.76)

        // Distinct accent patterns.
        if (fx.kind === 'GUARD_BLOCK') {
          // Cross-shield slashes
          const rr = r0 + (1 - k) * 70
          this.gfx.lineStyle(1.5, special, 0.6 * k)
          this.gfx.lineBetween(baseX - rr, baseY, baseX + rr, baseY)
          this.gfx.lineBetween(baseX, baseY - rr, baseX, baseY + rr)
          if (k > 0.9) this.cameras.main.shake(55, 0.0009)
        } else if (fx.kind === 'AEGIS_BLOCK') {
          // Two arc segments around base
          const rr = r0 + 18
          const a0 = this.vTimeSec * 1.1
          this.gfx.lineStyle(1.5, special, 0.6 * k)
          this.gfx.beginPath()
          this.gfx.arc(baseX, baseY, rr, a0, a0 + 1.2)
          this.gfx.strokePath()
          this.gfx.beginPath()
          this.gfx.arc(baseX, baseY, rr, a0 + Math.PI, a0 + Math.PI + 0.9)
          this.gfx.strokePath()
          if (k > 0.9) this.cameras.main.shake(55, 0.0007)
        } else if (fx.kind === 'SECOND_BREATH') {
          // Spiral spokes
          const spokes = 10
          const phase = this.vTimeSec * 4.2
          this.gfx.lineStyle(1, special, 0.45 * k)
          for (let i = 0; i < spokes; i++) {
            const a = phase + (i * Math.PI * 2) / spokes
            const rr0 = r0 + 8
            const rr1 = rr0 + (1 - k) * 80
            this.gfx.lineBetween(
              baseX + Math.cos(a) * rr0,
              baseY + Math.sin(a) * rr0,
              baseX + Math.cos(a + 0.35) * rr1,
              baseY + Math.sin(a + 0.35) * rr1,
            )
          }
        } else {
          // Healing-style burst: petals (positive -> success)
          const petals = fx.kind === 'RECOVERY_PULSE' ? 8 : 6
          const phase = this.vTimeSec * 3.1
          this.gfx.lineStyle(1, success, 0.45 * k)
          for (let i = 0; i < petals; i++) {
            const a = phase + (i * Math.PI * 2) / petals
            const rr0 = r0 + 10
            const rr1 = rr0 + (1 - k) * (fx.kind === 'RECOVERY_PULSE' ? 110 : 80)
            this.gfx.lineBetween(
              baseX + Math.cos(a) * rr0,
              baseY + Math.sin(a) * rr0,
              baseX + Math.cos(a) * rr1,
              baseY + Math.sin(a) * rr1,
            )
          }
        }
      }
      this.skillProcFx = keep
    }

    // Muzzle flash: brief tick marks (<= 120 ms) on the fx layer.
    if (!reduceFx && this.vTimeSec < this.muzzleFxUntilSec) {
      const k = clamp01((this.muzzleFxUntilSec - this.vTimeSec) / 0.09)
      const isCrit = this.vTimeSec < this.muzzleCritUntilSec
      const c = isCrit ? reward : player
      const r0 = 12
      const r1 = 12 + (1 - k) * 6
      this.fx.lineStyle(1, c, (isCrit ? 0.9 : 0.6) * k)
      this.fx.lineBetween(towerX - r1, towerY, towerX - r0, towerY)
      this.fx.lineBetween(towerX + r0, towerY, towerX + r1, towerY)
      this.fx.lineBetween(towerX, towerY - r1, towerX, towerY - r0)
      this.fx.lineBetween(towerX, towerY + r0, towerX, towerY + r1)
    }

    // Enemies: flat filled shape + 1px darker outline (no wobble/breathing).
    for (const e of pub.enemies) {
      const prevAlive = this.prevEnemyAlive.get(e.id) ?? false
      const prevHP = this.prevEnemyHP.get(e.id)

      this.prevEnemyPos.set(e.id, { x: e.x, y: e.y })

      // Detect damage and transitions.
      if (e.alive) {
        if (typeof prevHP === 'number' && e.hp < prevHP - 1e-9) {
          // Soft hit feedback (impact FX may overwrite with stronger crit-aware flash).
          this.setEnemyHitFx(e.id, 0.12, false)
        }
      } else {
        if (prevAlive) {
          const kind: 'kill' | 'escape' = e.hp <= 0 ? 'kill' : 'escape'
          // Boss death: 3x burst + (unless reduceEffects) a 6px, 200 ms shake.
          const scale = e.isBoss ? 3 : 1
          this.enemyDeathFx.push({ x: e.x, y: e.y, t0: this.vTimeSec, kind, scale })
          if (e.isBoss && kind === 'kill' && !reduceFx) {
            const shakeIntensity = 6 / Math.max(1, Math.min(w, h))
            this.cameras.main.shake(200, shakeIntensity)
          }
        }
      }

      this.prevEnemyAlive.set(e.id, e.alive)
      this.prevEnemyHP.set(e.id, e.hp)

      if (!e.alive) continue

      const baseColor = Phaser.Display.Color.HexStringToColor(e.color).color
      const outlineColor = darkenColor(baseColor, 0.55)
      let r = 7

      // Small hit pop (brief overshoot in size).
      const hit = !reduceFx ? this.enemyHitFx.get(e.id) : undefined
      let hitPulse = 0
      let hitCrit = false
      if (hit && hit.untilSec > this.vTimeSec) {
        const t = clamp01(1 - (hit.untilSec - this.vTimeSec) / 0.12) // 0..1
        const pop = Math.sin(Math.min(1, t) * Math.PI)
        hitPulse = pop * pop
        hitCrit = hit.crit
        const amp = hitCrit ? 0.28 : 0.18
        r = r * (1 + amp * hitPulse)
      }

      this.gfx.fillStyle(baseColor, 1)
      this.gfx.lineStyle(1, outlineColor, 1)

      // Boss: 8-gon, flat danger fill, 2px text-color outline (no glow),
      // always-visible 48px HP bar + name in small uppercase monospace.
      if (e.isBoss) {
        const bossCfg = this.cfg.enemies.boss
        const bossR = r * bossCfg.radiusMult
        const bossSides = Math.max(3, Math.floor(bossCfg.sides))
        const bossRot = -Math.PI / 2

        this.gfx.fillStyle(danger, 1)
        this.gfx.lineStyle(2, text, 1)
        this.drawRegularPolygon(e.x, e.y, bossR, bossSides, bossRot, true)
        this.drawRegularPolygon(e.x, e.y, bossR, bossSides, bossRot, false)

        // Hit flash ring (same feedback as normal enemies, boss sized).
        if (!reduceFx && hit && hit.untilSec > this.vTimeSec) {
          const k = clamp01((hit.untilSec - this.vTimeSec) / 0.12)
          const hc = hit.crit ? reward : text
          this.fx.lineStyle(1, hc, (hit.crit ? 0.8 : 0.5) * k)
          this.fx.strokeCircle(e.x, e.y, bossR + 4)
        }

        const bossHpPct = Math.max(0, Math.min(1, e.hp / Math.max(1, e.maxHP)))
        const bw = 48
        const bx0 = e.x - bw / 2
        const by0 = e.y - bossR - 14
        this.gfx.fillStyle(bg, 0.85)
        this.gfx.fillRect(bx0, by0, bw, 4)
        this.gfx.fillStyle(danger, 1)
        this.gfx.fillRect(bx0, by0, bw * bossHpPct, 4)
        this.gfx.lineStyle(1, text, 0.35)
        this.gfx.strokeRect(bx0, by0, bw, 4)

        this.bossNameText.setVisible(true)
        this.bossNameText.setText((e.bossName ?? 'BOSS').toUpperCase())
        this.bossNameText.setPosition(e.x, by0 - 3)
        continue
      }

      const sides = this.enemySides.get(e.typeId) ?? 0
      if (sides >= 3) {
        const rr = r * (sides === 3 ? 1.35 : 1.15)
        const rot = sides === 4 ? 0 : -Math.PI / 2
        this.drawRegularPolygon(e.x, e.y, rr, sides, rot, true)
        this.drawRegularPolygon(e.x, e.y, rr, sides, rot, false)
      } else if (!reduceFx && hitPulse > 0.0001) {
        const squash = hitCrit ? 0.22 : 0.16
        const sx = 1 + squash * hitPulse
        const sy = 1 - 0.5 * squash * hitPulse
        this.gfx.fillEllipse(e.x, e.y, r * 2 * sx, r * 2 * sy)
        this.gfx.strokeEllipse(e.x, e.y, r * 2 * sx, r * 2 * sy)
      } else {
        this.gfx.fillCircle(e.x, e.y, r)
        this.gfx.strokeCircle(e.x, e.y, r)
      }

      // Brief hit flash (<= 120 ms) on the fx layer.
      if (!reduceFx && hit && hit.untilSec > this.vTimeSec) {
        const k = clamp01((hit.untilSec - this.vTimeSec) / 0.12)
        const hc = hit.crit ? reward : text
        this.fx.lineStyle(1, hc, (hit.crit ? 0.8 : 0.5) * k)
        this.fx.strokeCircle(e.x, e.y, r + 3)
      }

      // HP bar (flat, 1px border)
      const hpPct = Math.max(0, Math.min(1, e.hp / Math.max(1, e.maxHP)))
      const ex0 = e.x - 10
      const ey0 = e.y - 14
      this.gfx.fillStyle(bg, 0.85)
      this.gfx.fillRect(ex0, ey0, 20, 3)
      this.gfx.fillStyle(text, 0.55)
      this.gfx.fillRect(ex0, ey0, 20 * hpPct, 3)
      this.gfx.lineStyle(1, text, 0.15)
      this.gfx.strokeRect(ex0, ey0, 20, 3)
    }

    // Cleanup hit markers.
    if (this.enemyHitFx.size > 2000) {
      for (const [id, hit] of this.enemyHitFx) {
        if (hit.untilSec < this.vTimeSec - 0.5) this.enemyHitFx.delete(id)
      }
    }

    // Cleanup enemy positions.
    if (this.prevEnemyPos.size > 2400) {
      for (const [id, _] of this.prevEnemyPos) {
        const alive = this.prevEnemyAlive.get(id)
        if (!alive) this.prevEnemyPos.delete(id)
      }
    }

    // Death/escape bursts: flat 1px/1.5px line work.
    if (!reduceFx && this.enemyDeathFx.length > 0) {
      const keep: typeof this.enemyDeathFx = []
      for (const fx of this.enemyDeathFx) {
        const age = this.vTimeSec - fx.t0
        if (age < 0 || age > 0.35) continue
        keep.push(fx)

        const k = clamp01(1 - age / 0.35)
        const sc = fx.scale ?? 1
        const r = (10 + age * 70) * sc
        const primary = fx.kind === 'kill' ? player : danger
        const accent = fx.kind === 'kill' ? reward : danger

        this.gfx.lineStyle(1.5, primary, 0.55 * k)
        this.gfx.strokeCircle(fx.x, fx.y, r)
        this.gfx.lineStyle(1, accent, 0.4 * k)
        this.gfx.strokeCircle(fx.x, fx.y, r * 0.7)

        // Shard rays.
        const rays = fx.kind === 'kill' ? 7 : 10
        const baseLen = (fx.kind === 'kill' ? 20 : 26) * sc
        const phase = (Math.floor(fx.x * 0.7 + fx.y * 0.9) % 29) * 0.31
        const spin = (fx.kind === 'kill' ? 1 : -1) * age * 8.0
        this.gfx.lineStyle(1, primary, 0.45 * k)
        for (let i = 0; i < rays; i++) {
          const a = phase + spin + (i / rays) * Math.PI * 2
          const len = baseLen * (0.65 + 0.35 * Math.sin(phase + i * 2.0))
          const x0 = fx.x + Math.cos(a) * (6 + (1 - k) * 3) * sc
          const y0 = fx.y + Math.sin(a) * (6 + (1 - k) * 3) * sc
          const x1 = x0 + Math.cos(a) * len * k
          const y1 = y0 + Math.sin(a) * len * k
          this.gfx.lineBetween(x0, y0, x1, y1)
        }
      }
      this.enemyDeathFx = keep
    }
  }

  private drawRegularPolygon(cx: number, cy: number, radius: number, sides: number, rotationRad = 0, fill = true) {
    const n = Math.max(3, Math.floor(sides))

    this.gfx.beginPath()
    for (let i = 0; i < n; i++) {
      const a = rotationRad + (i / n) * Math.PI * 2
      const x = cx + Math.cos(a) * radius
      const y = cy + Math.sin(a) * radius
      if (i === 0) this.gfx.moveTo(x, y)
      else this.gfx.lineTo(x, y)
    }
    this.gfx.closePath()
    if (fill) this.gfx.fillPath()
    else this.gfx.strokePath()
  }

  private drawDashedCircle(cx: number, cy: number, r: number, alpha: number, color: number) {
    if (r <= 0) return
    const n = Math.max(16, Math.min(96, Math.round((Math.PI * 2 * r) / 14)))
    const step = (Math.PI * 2) / n
    const dash = step * 0.55
    this.gfx.lineStyle(1, color, alpha)
    for (let i = 0; i < n; i++) {
      const a0 = i * step
      const a1 = a0 + dash
      this.gfx.lineBetween(
        cx + Math.cos(a0) * r,
        cy + Math.sin(a0) * r,
        cx + Math.cos(a1) * r,
        cy + Math.sin(a1) * r,
      )
    }
  }

  private drawTower(args: { x: number; y: number; player: number; bg: number }) {
    const { x, y, player, bg } = args

    // Flat pentagon body + 1px darker outline + small center dot.
    this.gfx.fillStyle(player, 1)
    this.drawRegularPolygon(x, y, 11, 5, -Math.PI / 2, true)
    this.gfx.lineStyle(1, darkenColor(player, 0.55), 1)
    this.drawRegularPolygon(x, y, 11, 5, -Math.PI / 2, false)
    this.gfx.fillStyle(bg, 1)
    this.gfx.fillCircle(x, y, 2.5)
  }


    // __APPEND__

  private setEnemyHitFx(enemyId: number, durSec: number, crit: boolean) {
    const id = Math.max(1, Math.floor(enemyId))
    const untilSec = this.vTimeSec + Math.max(0.04, durSec)
    const prev = this.enemyHitFx.get(id)
    if (!prev) {
      this.enemyHitFx.set(id, { untilSec, crit })
      return
    }

    this.enemyHitFx.set(id, {
      untilSec: Math.max(prev.untilSec, untilSec),
      crit: prev.crit || crit,
    })
  }
}

function clamp01(x: number): number {
  if (!Number.isFinite(x)) return 1
  return Math.max(0, Math.min(1, x))
}

function darkenColor(color: number, factor: number): number {
  const r = Math.round(((color >> 16) & 0xff) * factor)
  const g = Math.round(((color >> 8) & 0xff) * factor)
  const b = Math.round((color & 0xff) * factor)
  return (r << 16) | (g << 8) | b
}

function hexTo0x(hex: string): number {
  // Accepts '#RRGGBB' or 'RRGGBB'.
  return Phaser.Display.Color.HexStringToColor(hex).color
}
