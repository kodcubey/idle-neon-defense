import type { GameConfig, GameState, OfflineProgressResult, SkillsState } from '../types'
import { calcWaveReport, calcWaveSnapshot } from './deterministic'
import { aggregateSkillPassives, calcWaveXpGain, xpToNext } from '../skills/skills'

// Offline progress (deterministic; no RNG, no Date.now inside).
// Design: a fraction of active income, the wave counter never advances, the base
// is never damaged, and the counted away time is capped.
export function applyOfflineProgress(args: {
  state: GameState
  nowUTC: number
  config: GameConfig
}): OfflineProgressResult {
  const { state, nowUTC, config } = args
  const prog = config.progression

  const stateBefore: GameState = { ...state }
  const stateAfterNoOffline: GameState = { ...state, lastSaveTimestampUTC: nowUTC }

  const efficiency = Math.max(0, prog.offlineEfficiency)
  const maxOfflineSec = Math.max(0, prog.offlineMaxHours * 3600)
  const minAwaySec = Math.max(0, prog.offlineMinAwaySec)

  // Clock moved backwards (or an invalid timestamp) => treat as 0 elapsed.
  const rawSec = (nowUTC - state.lastSaveTimestampUTC) / 1000
  const elapsedRaw = Number.isFinite(rawSec) && rawSec > 0 ? rawSec : 0
  const elapsedSec = Math.min(elapsedRaw, maxOfflineSec)
  const capped = elapsedRaw > maxOfflineSec

  const note = `Estimated at ${Math.round(efficiency * 100)}% of active income. Wave progress does not advance.`

  const noOffline = (): OfflineProgressResult => ({
    hasOffline: false,
    elapsedSec,
    offlineWaves: 0,
    estimatedKillRatioNoteTR: note,
    gainedGold: 0,
    gainedPoints: 0,
    gainedXp: 0,
    levelsGained: 0,
    capped,
    farmWave: 0,
    factorApplied: efficiency,
    stateBefore,
    stateAfter: stateAfterNoOffline,
  })

  const isBrandNewSave = state.wave <= 1 && (state.stats?.totalTimeSec ?? 0) === 0
  if (elapsedSec < minAwaySec || state.baseHP <= 0 || isBrandNewSave) return noOffline()

  // Farm at the last wave the player actually completed.
  const farmWave = Math.max(1, Math.floor(state.wave) - 1)

  // Real waves last about waveDurationSec * offlineWaveLengthMult (enemies must
  // all be resolved), so offline time converts to waves with the same factor.
  const waveDurationSec = Math.max(1e-9, config.sim.waveDurationSec * Math.max(1e-9, prog.offlineWaveLengthMult))
  const offlineWaves = Math.floor((elapsedSec / waveDurationSec) * efficiency)
  if (offlineWaves <= 0) return noOffline()

  // Per-wave reward: same snapshot + report path as a real wave end (no
  // duplicated formulas). Full kill ratio, zero escapes.
  const farmState: GameState = { ...state, wave: farmWave }
  const snapshot = calcWaveSnapshot(farmState, config)
  const report = calcWaveReport({
    state: farmState,
    snapshot,
    killed: snapshot.spawnCount,
    escaped: 0,
    cfg: config,
  })

  const gainedGold = offlineWaves * report.rewardGold
  const gainedPoints = offlineWaves * report.rewardPoints

  // XP: same per-wave gain + xpGainMult as SimEngine.finishWave.
  const skillsNow = aggregateSkillPassives(state)
  const xpGain = calcWaveXpGain(farmWave, config)
  const xpPerWave = Math.max(0, Math.floor(xpGain.gain * Math.max(0, skillsNow.xpGainMult)))
  const gainedXp = offlineWaves * xpPerWave

  let nextSkills: SkillsState | undefined
  let levelsGained = 0

  if (state.skills) {
    const levelBefore = Math.max(0, Math.floor(state.skills.level ?? 0))
    let level = levelBefore
    let xp = Math.max(0, Math.floor(state.skills.xp ?? 0)) + gainedXp
    let skillPoints = Math.max(0, Math.floor(state.skills.skillPoints ?? 0))

    // Same level-up loop as finishWave (one point per level).
    let safety = 0
    while (xp >= xpToNext(level) && safety++ < 100_000) {
      xp -= xpToNext(level)
      level++
      skillPoints++
    }

    levelsGained = level - levelBefore
    nextSkills = {
      ...state.skills,
      level,
      xp,
      skillPoints,
      nodes: { ...state.skills.nodes },
      cooldowns: { ...state.skills.cooldowns },
    }
  }

  // Only currency + skills + save timestamp change. Wave counter, base HP,
  // totalTimeSec and the current run's upgrade levels stay untouched.
  const stateAfter: GameState = {
    ...state,
    gold: state.gold + gainedGold,
    points: Math.max(0, Math.floor(state.points + gainedPoints)),
    skills: nextSkills ?? state.skills,
    lastSaveTimestampUTC: nowUTC,
  }

  return {
    hasOffline: true,
    elapsedSec,
    offlineWaves,
    estimatedKillRatioNoteTR: note,
    gainedGold,
    gainedPoints,
    gainedXp,
    levelsGained,
    capped,
    farmWave,
    factorApplied: efficiency,
    stateBefore,
    stateAfter,
  }
}
