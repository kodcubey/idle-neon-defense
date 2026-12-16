import { defaultConfig } from './config/defaultConfig'
import { loadOrCreateSave, saveSnapshot } from './persistence/save'
import { createUIStateMachine } from './ui/uiStateMachine'
import { installDeterministicNoRng } from './noRng'
import { applyOfflineProgress } from './sim/offline'

// Returning after this much hidden time is treated as offline progress.
const AWAY_OFFLINE_MIN_MS = 300_000

export type NeonGridMount = {
  gameRoot: HTMLDivElement
  uiRoot: HTMLDivElement
}

export async function createNeonGridApp(mount: NeonGridMount) {
  const config = defaultConfig

  // Enforce "RNG=0" at runtime by eliminating entropy.
  // (Some libraries may call JS randomness APIs during init; this keeps it deterministic.)
  installDeterministicNoRng()

  const nowUTC = Date.now()
  const initialState = await loadOrCreateSave(config, nowUTC)

  // Offline progress is computed once, before the UI / game are wired.
  const offlineResult = applyOfflineProgress({ state: initialState, nowUTC, config })

  const ui = createUIStateMachine({
    root: mount.uiRoot,
    config,
    initialState: 'boot',
    offlineResult,
  })

  const { createGame } = await import('./phaser/createGame')

  const game = createGame({
    parent: mount.gameRoot,
    config,
    initialState,
    onWaveComplete: (report) => ui.showWaveComplete(report),
    onStateChanged: (state) => {
      ui.setHUDState(state)

      // DOUBLE-CREDIT / LOST-CREDIT GUARD
      // While the offline modal is pending (UI screen 'offline'), do not persist:
      // a save now would stamp lastSaveTimestampUTC = now WITHOUT the offline
      // rewards, so refreshing the page would erase them. Persisting resumes after
      // Collect, because offlineResult.stateAfter already carries the new timestamp.
      if (ui.isOfflinePending()) return

      saveSnapshot(config, state)
    },
    onGameOver: (runSummary) => {
      ui.showGameOver(runSummary)
    },
    onBossWave: (info) => {
      ui.showBossBanner(info)
    },
    onUnlocksGranted: (labels) => {
      ui.showUnlockToast(labels)
    },
  })

  ui.bindGame(game)

  // Show the offline modal before anything can persist. The game stays paused
  // (it starts paused and the modal screen forces pause).
  if (offlineResult.hasOffline) {
    ui.showOffline(offlineResult)
  }

  // Pause by default on first load. Gameplay starts when the user presses
  // Continue (unpause) or New Run (starts unpaused).
  game.setPaused(true)

  // Returning to a hidden tab: long away time counts as offline progress.
  let hiddenAtUTC: number | null = null
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      hiddenAtUTC = Date.now()
      return
    }

    const hiddenAt = hiddenAtUTC
    hiddenAtUTC = null
    if (hiddenAt === null) return
    if (Date.now() - hiddenAt <= AWAY_OFFLINE_MIN_MS) return
    // Never stack a second offline modal on top of a pending one.
    if (ui.isOfflinePending()) return

    // Pause first so the simulation cannot advance while the modal is open.
    game.setPaused(true)

    const snap = game.getSnapshot()
    const result = applyOfflineProgress({
      state: { ...snap, lastSaveTimestampUTC: hiddenAt },
      nowUTC: Date.now(),
      config,
    })
    if (result.hasOffline) ui.showOffline(result)
  })
}
