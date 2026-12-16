import Phaser from 'phaser'
import type { GameConfig, GameSpeed, GameState, RunSummary, WaveReport } from '../types'
import { SimEngine, type SimCallbacks, type SimPublic } from '../sim/SimEngine'
import { createNewState } from '../persistence/save'
import {
  applyTowerMetaUpgrade,
  applyTowerUpgrade,
  boostLabResearch,
  equipSkillCard,
  equipModule,
  finalizeLab,
  respecSkills,
  startLabResearch,
  tryBuySkill,
  tryModuleUnlock,
  tryModuleUpgrade,
  tryUnlockModuleSlot,
} from '../sim/actions'
import type { SkillId } from '../skills/skills'
import { applyUnlockRules, evaluateUnlocks, type UnlockRule } from '../sim/unlocks'
import { BootScene } from './scenes/BootScene'
import { GameScene } from './scenes/GameScene'

export type NeonGridGame = {
  getSnapshot: () => GameState
  setSnapshot: (s: GameState, mode?: 'soft' | 'hard') => void
  setPaused: (p: boolean) => void
  isPaused: () => boolean
  setTimeScale: (s: GameSpeed) => void

  continueNextWave: () => void

  newRun: () => void

  buyUpgrade: (
    key: 'damage' | 'fireRate' | 'crit' | 'multiShot' | 'armorPierce' | 'baseHP' | 'slow' | 'fortify' | 'repair' | 'range' | 'gold',
    amount: 1 | 10 | 'max',
  ) => boolean

  buyMetaUpgrade: (
    key: 'damage' | 'fireRate' | 'crit' | 'multiShot' | 'armorPierce' | 'baseHP' | 'slow' | 'fortify' | 'repair' | 'range' | 'gold',
    amount: 1 | 10 | 'max',
  ) => boolean

  unlockModule: (id: string) => boolean
  upgradeModule: (id: string, amount: 1 | 10 | 'max') => boolean
  equipModule: (slot: number, id: string | null) => boolean

  unlockModuleSlot: () => boolean

  buySkill: (id: SkillId) => { ok: boolean; reason?: string }
  respecSkills: () => { ok: boolean; cost: number }

  equipSkillCard: (slot: 1 | 2 | 3, id: string | null) => boolean

  // Lab research (persistent progression)
  finalizeLabs: () => boolean
  startLabResearch: (key: 'damage' | 'fireRate' | 'crit' | 'multiShot' | 'armorPierce' | 'baseHP' | 'slow' | 'fortify' | 'repair' | 'range' | 'gold') => {
    ok: boolean
    reason?: string
  }
  boostLabResearch: () => { ok: boolean; costPoints?: number; reason?: string }

  onSim: (cb: (pub: SimPublic) => void) => void
}

export function createGame(args: {
  parent: HTMLElement
  config: GameConfig
  initialState: GameState
  onWaveComplete: (r: WaveReport) => void
  onStateChanged: (s: GameState) => void
  onGameOver: (s: RunSummary) => void
  onBossWave?: (info: { wave: number; name: string }) => void
  // Called with the labels of unlocks granted mid-run (wave-complete rules).
  onUnlocksGranted?: (labels: string[]) => void
}): NeonGridGame {
  const cfg = args.config

  const dpr = typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number' && Number.isFinite(window.devicePixelRatio) ? window.devicePixelRatio : 1
  const resolution = Math.max(1, Math.min(2, dpr))

  let simListener: ((pub: SimPublic) => void) | null = null

  // Phaser scenes create the SimEngine asynchronously (in Scene.create()).
  // UI can call into this API immediately, so we keep a pending snapshot and settings
  // and apply them once the engine is ready.
  let pendingSnapshot: GameState = { ...args.initialState }
  let pendingPaused: boolean | null = null
  // Startup: seed the pending time scale from the saved speed setting, so it is
  // applied through the same path as explicit speed changes.
  const initialSpeed: GameSpeed = args.initialState.settings.gameSpeed
  let pendingTimeScale: GameSpeed | null = initialSpeed === 1 || initialSpeed === 2 || initialSpeed === 3 || initialSpeed === 4 ? initialSpeed : 1

  let lastPaused: boolean | null = null

  // Evaluate unlock rules against the current state and persist any new grants.
  // Returns the rules that were newly applied.
  function grantSatisfiedUnlocks(): UnlockRule[] {
    const s = currentState()
    const newly = evaluateUnlocks(s)
    if (newly.length === 0) return newly
    applyState(applyUnlockRules(s, newly), 'soft')
    return newly
  }

  // Run end: lifetime stats + unlock rules, then report to the UI.
  function handleGameOver(summary: RunSummary) {
    const s = currentState()
    const endedWave = Math.max(1, Math.floor(summary.endedAtWave))

    const next: GameState = structuredClone(s)
    next.stats.runsCompleted = Math.max(0, Math.floor(next.stats.runsCompleted ?? 0) + 1)
    next.stats.bestWave = Math.max(Math.max(1, Math.floor(next.stats.bestWave ?? 1)), endedWave)

    const newly = evaluateUnlocks(next)
    applyState(applyUnlockRules(next, newly), 'soft')

    args.onGameOver({ ...summary, newUnlocks: newly.map((r) => ({ label: r.label })) })
  }

  const callbacks = {
    onWaveComplete: (report: WaveReport) => {
      // bestWave-based unlock rules are checked after every completed wave.
      const newly = grantSatisfiedUnlocks()
      args.onWaveComplete(report)
      if (newly.length > 0) args.onUnlocksGranted?.(newly.map((r) => r.label))
    },
    onStateChanged: args.onStateChanged,
    onGameOver: handleGameOver,
    onBossWave: args.onBossWave,
  } satisfies SimCallbacks

  const phaserConfig: Phaser.Types.Core.GameConfig = {
    type: Phaser.AUTO,
    parent: args.parent,
    backgroundColor: cfg.ui.palette.bg,
    render: {
      antialias: true,
      pixelArt: false,
      roundPixels: false,
    },
    scale: {
      mode: Phaser.Scale.RESIZE,
      autoCenter: Phaser.Scale.CENTER_BOTH,
    },
    fps: {
      target: 60,
      forceSetTimeOut: true,
    },
    scene: [BootScene, GameScene],
  }

  // Phaser supports a game resolution setting, but some type defs don't expose it.
  ;(phaserConfig as any).resolution = resolution

  const game = new Phaser.Game(phaserConfig)

  // Canvas pointer-events are disabled (DOM UI overlay). Many browsers require a user gesture
  // to unlock/resume audio; use a DOM listener so music can start.
  document.addEventListener(
    'pointerdown',
    () => {
      try {
        const anySound = (game as any).sound
        const ctx: AudioContext | undefined = anySound?.context
        if (ctx && ctx.state === 'suspended') void ctx.resume()
      } catch {
        // ignore
      }
    },
    { once: true, capture: true },
  )

  // Bridge from scenes -> engine
  let engine: SimEngine | null = null

  const initBridge = {
    cfg,
    initialState: pendingSnapshot,
    callbacks,
    onEngineReady: (e: SimEngine) => {
      engine = e

      // Ensure engine starts with the latest pending snapshot.
      e.setSnapshot(pendingSnapshot)

      if (pendingPaused !== null) e.setPaused(pendingPaused)
      if (pendingTimeScale !== null) e.setTimeScale(pendingTimeScale)
    },
    onSimPublic: (pub: SimPublic) => {
      if (simListener) simListener(pub)
    },
  }

  game.registry.set('neonGrid.init', initBridge)

  function syncPendingToBridge() {
    // Keep bridge initialState in sync in case the Scene isn't created yet.
    initBridge.initialState = pendingSnapshot
  }

  function currentState(): GameState {
    return engine ? engine.getSnapshot() : pendingSnapshot
  }

  function currentPaused(): boolean {
    if (engine) return engine.isPaused()
    return pendingPaused ?? false
  }

  function applyState(next: GameState, mode: 'soft' | 'hard' = 'soft') {
    pendingSnapshot = { ...next }
    // Quality is fixed to HIGH.
    pendingSnapshot.settings = { ...pendingSnapshot.settings, quality: 'high' }

    // Paladyum / prestige are integer-only.
    pendingSnapshot.points =
      typeof pendingSnapshot.points === 'number' && Number.isFinite(pendingSnapshot.points) ? Math.max(0, Math.floor(pendingSnapshot.points)) : 0
    pendingSnapshot.prestigePoints =
      typeof pendingSnapshot.prestigePoints === 'number' && Number.isFinite(pendingSnapshot.prestigePoints)
        ? Math.max(0, Math.floor(pendingSnapshot.prestigePoints))
        : 0
    syncPendingToBridge()

    if (engine) {
      if (mode === 'hard') engine.setSnapshot(pendingSnapshot)
      else engine.applyStateSoft(pendingSnapshot)
    }

    // Sync audio master volume (UI setting).
    try {
      const anySound = (game as any).sound
      if (anySound) {
        const muted = !!(pendingSnapshot.settings as any).audioMuted
        anySound.mute = muted
        anySound.volume = Math.max(0, Math.min(1, pendingSnapshot.settings.audioMaster))
      }
    } catch {
      // ignore
    }
  }

  return {
    getSnapshot: () => currentState(),
    setSnapshot: (s, mode) => applyState(s, mode ?? 'soft'),
    setPaused: (p) => {
      const prev = currentPaused()
      pendingPaused = p
      if (engine) engine.setPaused(p)

      // UI calls setPaused(true) frequently while on menu/login.
      // Only trigger a save-worthy state notification on an actual
      // transition into paused=true.
      const nowPaused = p
      if (nowPaused !== lastPaused) {
        lastPaused = nowPaused
        if (!prev && nowPaused) callbacks.onStateChanged(currentState())
      }
    },
    isPaused: () => currentPaused(),
    setTimeScale: (s) => {
      pendingTimeScale = s
      if (engine) engine.setTimeScale(s)
    },

    continueNextWave: () => {
      if (engine) engine.startNextWave()
    },

    newRun: () => {
      const prev = currentState()
      const s = createNewState(cfg, Date.now())
      s.stats.runsCount = (prev.stats.runsCount ?? 0) + 1
      // Lifetime stats carry over (totalTimeSec intentionally does NOT: it is run time).
      s.stats.bestWave = Math.max(1, Math.floor(prev.stats?.bestWave ?? 1))
      s.stats.runsCompleted = Math.max(0, Math.floor(prev.stats?.runsCompleted ?? 0))

      // Progressive unlocks persist across runs.
      s.unlocks = {
        granted: [...(prev.unlocks?.granted ?? [])],
        seen: [...(prev.unlocks?.seen ?? [])],
      }

      // Meta / persistent fields across runs.
      s.points = prev.points
      s.settings = { ...prev.settings }
      s.modulesUnlocked = { ...prev.modulesUnlocked }
      s.moduleLevels = { ...prev.moduleLevels }
      s.modulesEquipped = { ...prev.modulesEquipped }
      s.moduleSlotsUnlocked = prev.moduleSlotsUnlocked

      // Skills persist across runs.
      s.skills = structuredClone(prev.skills)

      // Skill Cards persist across runs.
      ;(s as any).skillCardsEquipped = structuredClone((prev as any).skillCardsEquipped)

      // Lab persists across runs.
      ;(s as any).lab = structuredClone((prev as any).lab)

       // Permanent upgrades define starting tower upgrade levels.
       s.towerMetaUpgrades = { ...prev.towerMetaUpgrades }
       s.towerUpgrades = { ...prev.towerMetaUpgrades } as any

      applyState(s, 'hard')
      pendingPaused = false
      if (engine) engine.setPaused(false)
    },

    equipSkillCard: (slot, id) => {
      const s = currentState()
      const next = equipSkillCard({ state: s, slot, id })
      if (!next.ok) return false
      applyState(next.state, 'soft')
      return true
    },

    buySkill: (id) => {
      const s = currentState()
      const next = tryBuySkill({ state: s, cfg, id })
      if (!next.ok) return { ok: false, reason: next.reason }
      applyState(next.state, 'soft')
      return { ok: true }
    },

    respecSkills: () => {
      const s = currentState()
      const next = respecSkills({ state: s, cfg })
      if (!next.ok) return { ok: false, cost: next.cost }
      applyState(next.state, 'soft')
      return { ok: true, cost: next.cost }
    },

    finalizeLabs: () => {
      const s = currentState()
      const r = finalizeLab({ state: s, nowUTC: Date.now() })
      if (!r.changed) return false
      applyState(r.state, 'soft')
      return true
    },

    startLabResearch: (key) => {
      const s = currentState()
      const r = startLabResearch({ state: s, cfg, key, nowUTC: Date.now() })
      if (!r.ok) return { ok: false, reason: r.reason }
      applyState(r.state, 'soft')
      return { ok: true }
    },

    boostLabResearch: () => {
      const s = currentState()
      const r = boostLabResearch({ state: s, cfg, nowUTC: Date.now() })
      if (!r.ok) return { ok: false, reason: r.reason, costPoints: r.costPoints }
      applyState(r.state, 'soft')
      return { ok: true, costPoints: r.costPoints }
    },

    buyUpgrade: (key, amount) => {
      const s = currentState()
      const next = applyTowerUpgrade({ state: s, cfg, key, amount })
      if (!next.ok) return false
      applyState(next.state, 'soft')
      return true
    },

    buyMetaUpgrade: (key, amount) => {
      const s = currentState()
      const next = applyTowerMetaUpgrade({ state: s, cfg, key, amount })
      if (!next.ok) return false
      applyState(next.state, 'soft')
      return true
    },

    unlockModule: (id) => {
      const s = currentState()
      const next = tryModuleUnlock({ state: s, cfg, id })
      if (!next.ok) return false
      applyState(next.state, 'soft')
      return true
    },

    upgradeModule: (id, amount) => {
      const s = currentState()
      const next = tryModuleUpgrade({ state: s, cfg, id, amount })
      if (!next.ok) return false
      applyState(next.state, 'soft')
      return true
    },

    equipModule: (slot, id) => {
      const s = currentState()
      const next = equipModule({ state: s, cfg, slot, id })
      if (!next.ok) return false
      applyState(next.state, 'soft')
      return true
    },

    unlockModuleSlot: () => {
      const s = currentState()
      const next = tryUnlockModuleSlot({ state: s, cfg })
      if (!next.ok) return false
      applyState(next.state, 'soft')
      return true
    },

    onSim: (cb) => {
      simListener = cb
    },
  }
}
