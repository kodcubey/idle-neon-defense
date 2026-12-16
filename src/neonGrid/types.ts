export type NumberFormat = 'suffix' | 'scientific'
export type QualityMode = 'low' | 'med' | 'high'

// Simulation speed. Speed only changes how many fixed steps run per frame.
export type GameSpeed = 1 | 2 | 3 | 4

// Wave-complete overlay behavior.
export type AutoNextWaveMode = 'off' | 'slow' | 'fast' | 'instant'

export type Settings = {
  audioMaster: number // 0..1 (UI only; deterministic)
  audioMuted: boolean
  quality: QualityMode
  numberFormat: NumberFormat
  reduceEffects: boolean
  language: 'tr' | 'en'
  // Remembered last chosen speed (default 1).
  gameSpeed: GameSpeed
  // Auto next wave behavior (default 'fast').
  autoNextWave: AutoNextWaveMode
}

export type ModuleCategory = 'OFFENSE' | 'DEFENSE' | 'UTILITY'

export type TowerUpgradeKey =
  | 'damage'
  | 'fireRate'
  | 'crit'
  | 'multiShot'
  | 'armorPierce'
  | 'baseHP'
  | 'slow'
  | 'fortify'
  | 'repair'
  | 'range'
  | 'gold'

export type ModuleDef = {
  id: string
  nameTR: string
  category: ModuleCategory
  iconConcept: string

  // Level cap for balance (effects clamp to this level).
  maxEffectiveLevel?: number

  dmgMultPerLevel?: number
  dmgFlatPerLevel?: number
  fireRateBonusPerLevel?: number
  rangeBonusPerLevel?: number
  armorPiercePerLevel?: number
  baseHPBonusPerLevel?: number

  // Multiplicative max HP change (e.g. -0.02 => -2% max HP per effective level).
  baseHPMultPerLevel?: number

  goldMultPerLevel?: number

  // Meta currency (Paladyum / points) gain multiplier.
  // Example: 0.02 => +2% points per effective level.
  pointsMultPerLevel?: number

  // Kill-ratio system modifiers.
  // thresholdFinal = clamp(thresholdBase + thresholdAdd, 0, 1)
  thresholdAddPerLevel?: number
  // penKFinal = penK * penKMult, penMinFinal = clamp(penMin + penMinAdd, 0, 1)
  penKMultPerLevel?: number
  penMinAddPerLevel?: number

  // Difficulty shaping.
  // spawnCountFinal = clamp(round(spawnCountBase * spawnCountMult), nMin, nMax)
  spawnCountMultPerLevel?: number
  // enemy hp/armor shaping multipliers.
  enemyHpMultPerLevel?: number
  enemyArmorMultPerLevel?: number

  // Utility abilities (deterministic; no manual activation).
  // Shot count is computed as 1 + floor(shotCountPerLevel * effectiveLevel), then capped.
  shotCountPerLevel?: number
  shotCountCap?: number

  // Deterministic crit: every Nth shot deals extra damage.
  // If both are present, crit is enabled.
  critEveryN?: number
  critMultPerLevel?: number

  // Enemy speed multiplier per effective level. Negative values slow enemies.
  // Example: -0.01 => enemies move 1% slower per level.
  enemySpeedMultPerLevel?: number

  // Periodic invulnerability to escape damage.
  invulnDurationSecPerLevel?: number
  invulnCooldownSec?: number
}

export type EnemyTypeDef = {
  id: string
  nameTR: string
  color: string
  // Polygon sides used for rendering (0 = circle).
  sides: number
  hpMult: number
  armorMult: number
  baseSpeed: number
}

// Boss wave definition (one boss every progression.bossEvery waves).
// The boss is NOT part of enemies.types.
export type EnemyBossDef = {
  // Fraction of the wave's totalEHP that the boss holds.
  hpShare: number
  // Spawn time as a fraction of waveDurationSec.
  spawnAtFrac: number
  speedMult: number
  armorMult: number
  // Escape damage multiplier when the boss reaches the base.
  escapeDamageMult: number
  // Slow skills work at this fraction of their strength on bosses.
  slowEffectMult: number
  // Extra reward as a fraction of the wave's reward when the boss is killed.
  bonusGoldMult: number
  bonusPointsMult: number
  bonusXpMult: number
  radiusMult: number
  sides: number
  names: string[]
}

export type GameConfig = {
  version: number
  ui: {
    palette: {
      // Page background color.
      bg: string
      // Translucent panel surface used by HUD panels/cards.
      panelRGBA: string
      // Player side: base tower, bullets, grid, range ring, base zone, primary buttons, focus.
      player: string
      // Special/meta: skill cards, special effects, meta progression (Skill Pts, Palladium).
      special: string
      // Rewards: gold, crits, kill-reward effects, muzzle pulse.
      reward: string
      // Positive/affordable states: shields, drone, "no penalty".
      success: string
      // Damage taken, escapes, warnings.
      danger: string
      // Primary text color.
      text: string
    }
    tips: string[]
  }

  sim: {
    tickHz: number
    waveDurationSec: number
    // Hard cap for waves that outlive waveDurationSec: T * waveMaxTimeMult.
    waveMaxTimeMult: number
    timeScales: ReadonlyArray<GameSpeed>
    // Wave-complete countdown delays (seconds) per auto-next mode.
    autoNextDelaysSec: { slow: number; fast: number; instant: number }
  }

  progression: {
    clearFactorRho: number

    // Reference enemy HP pool at wave 1, independent of player DPS.
    ehp0: number
    // Exponent: escape damage grows with G(wave)^escapeGExp.
    escapeGExp: number

    // DPS model
    d0: number
    dmgGrowthD: number
    r0: number
    rMax: number
    fireRateLogK: number

    prestigeMu: number

    // Difficulty G(w)
    a: number
    b: number
    c: number
    earlyEnd: number
    midEnd: number

    // Boss waves: every Nth wave contains one boss.
    bossEvery: number

    // Spawn
    nMin: number
    nMaxHigh: number
    nMaxMed: number
    nMaxLow: number
    u: number
    v: number
    spawnP: number

    // Patterning
    enemyTypeA: number
    enemyTypeB: number
    enemyTypeC: number

    patternP1: number
    patternP2: number
    patternCountP: number
    burstPatternValues: number[]
    burstTightness: number // 0..1

    // Enemy stat shaping
    typeVariationBeta: number
    typeVariationM: number
    armorMax: number
    armorAlpha: number
    speedK: number

    // Kill ratio threshold + penalty
    th0: number
    thSlope: number
    thMin: number
    thMax: number

    penK: number
    penMin: number

    // Rewards
    g0: number
    gamma: number
    goldWaveK: number
    p0: number
    pointsGrowthPer10: number

    // Escapes
    enableEscapeDamage: boolean
    escapeDamage: number
    deficitBoost: number

    // Offline
    offlineFactor: number
    offlineKillK0: number
    offlineKillK1: number
    // Fraction of active income earned while away (0..1).
    offlineEfficiency: number
    // Hard cap on counted away time, in hours.
    offlineMaxHours: number
    // Minimum away time (seconds) before any offline reward is granted.
    offlineMinAwaySec: number
    // Real waves last about this multiple of waveDurationSec (enemies must be
    // resolved), so offline income converts time into waves with the same factor.
    offlineWaveLengthMult: number

    // Skills (XP progression)
    skills?: {
      baseXP: number
      waveXpK: number
      waveXpS: number
    }
  }

  tower: {
    baseRange: number
    rangeGrowth: number
    baseHP0: number
    baseHPGrowth: number
    armorPierce0: number

    upgrades: {
      // Hard caps for tower upgrades. Level is integer and starts at 1.
      // When current level reaches max, further upgrades are disabled.
      maxLevels: Record<TowerUpgradeKey, number>

      // Cost multiplier per upgrade track; applied on top of economy.upgradeCostBase.
      costMult: Record<TowerUpgradeKey, number>

      // Upgrade effects (all deterministic; tuned via config)
      armorPiercePerLevel: number
      fortifyPerLevel: number
      fortifyMinMult: number

      repairPctPerSecPerLevel: number
      repairMaxPctPerSec: number

      goldMultPerLevel: number

      // Crit upgrade (deterministic): every Nth shot is critical.
      critEveryNBase: number
      critEveryNMin: number
      critEveryNReducePerLevel: number
      critMultPerLevel: number

      // Slow upgrade: reduces enemy movement speed.
      slowPerLevel: number
      slowMinMult: number
    }
  }

  economy: {
    upgradeCostBase: number
    upgradeCostGrowth: number

    // Per-track growth overrides (multiShot only; falls back to the global growth).
    multiShotCostGrowth?: number
    multiShotMetaGrowth?: number

    // Permanent (meta) upgrade costs paid with Paladyum.
    metaUpgradeCostBasePoints: number
    metaUpgradeCostGrowth: number
    moduleUnlockPointCostBase: number
    moduleUnlockPointCostGrowth: number
    moduleUpgradeGoldBase: number
    moduleUpgradeGoldGrowth: number

    moduleSlotUnlockPointCostBase: number
    moduleSlotUnlockPointCostGrowth: number
  }

  enemies: {
    types: EnemyTypeDef[]
    boss: EnemyBossDef
  }

  modules: {
    slotCount: number
    // Diminishing returns curve for module levels.
    // effectiveLevel = level ^ levelExponent
    // 1.0 => linear; < 1.0 => diminishing returns.
    levelExponent: number
    defs: ModuleDef[]
  }
}

export type Stats = {
  totalKills: number
  totalEscapes: number
  bestWave: number
  runsCount: number
  // Completed runs (incremented when a run ends). Drives progressive unlocks.
  runsCompleted: number
  totalTimeSec: number
  paladyumDroppedThisRun: number
}

// Progressive unlocks: serialized UnlockIds.
export type GameUnlocks = {
  // Every unlock id the player currently owns.
  granted: string[]
  // Ids the player has already looked at (hides the NEW badge).
  seen: string[]
}

export type SkillsState = {
  level: number
  xp: number
  skillPoints: number
  nodes: Partial<Record<string, number>>
  respecCount: number
  cooldowns: {
    secondBreathWaves: number
    emergencyKitWaves: number
  }
}

export type SkillCardSlot = 1 | 2 | 3

export type SkillCardId =
  | 'SC_LIGHTNING_ARC'
  | 'SC_UZI_SPRAY'
  | 'SC_SPIN_SWORD'
  | 'SC_WALL_FIELD'
  | 'SC_LASER_BEAM'
  | 'SC_MINE_GRID'
  | 'SC_FREEZE_PULSE'
  | 'SC_DRONE_GUNNER'
  | 'SC_RICOCHET'
  | 'SC_SHIELD_DOME'

export type LabResearch = {
  key: TowerUpgradeKey
  startedAtUTC: number
  endsAtUTC: number
  boostsUsed: number
}

export type LabState = {
  levels: Record<TowerUpgradeKey, number>
  research: LabResearch | null
}

export type GameState = {
  version: number
  lastSaveTimestampUTC: number

  wave: number
  gold: number
  points: number
  // Deterministic carry for fractional Paladyum rewards (0..1).
  paladyumCarry: number

  baseHP: number

  // Permanent upgrades that define the *starting* level of each tower upgrade track.
  // These are purchased with Paladyum and persist across runs.
  towerMetaUpgrades: {
    damageLevel: number
    fireRateLevel: number
    critLevel: number
    multiShotLevel: number
    rangeLevel: number
    baseHPLevel: number

    armorPierceLevel: number
    slowLevel: number
    fortifyLevel: number
    repairLevel: number
    goldLevel: number
  }

  towerUpgrades: {
    damageLevel: number
    fireRateLevel: number
    critLevel: number
    multiShotLevel: number
    rangeLevel: number
    baseHPLevel: number

    armorPierceLevel: number
    slowLevel: number
    fortifyLevel: number
    repairLevel: number
    goldLevel: number
  }

  modulesUnlocked: Record<string, boolean>
  modulesEquipped: Record<number, string | null> // slot -> moduleId
  moduleLevels: Record<string, number>

  // Starts at 1; can be increased up to config.modules.slotCount.
  moduleSlotsUnlocked: number

  prestigePoints: number
  settings: Settings
  stats: Stats

  // Progressive unlocks (persistent across runs).
  unlocks: GameUnlocks

  // Skills progression (persistent).
  skills: SkillsState

  // Skill Cards (equippable visuals / combat modifiers). Max 3 slots.
  skillCardsEquipped: Record<SkillCardSlot, SkillCardId | null>

  // Lab progression (persistent): increases per-level effects for tower upgrades.
  lab: LabState
}

export type WaveSnapshot = {
  wave: number
  dpsSnap: number
  totalEHP: number
  spawnCount: number
  threshold: number
}

export type WaveRuntime = {
  waveTimeSec: number
  spawnedSoFar: number
  killed: number
  escaped: number
}

export type WaveReport = {
  wave: number
  killed: number
  escaped: number
  killRatio: number
  threshold: number
  penaltyFactor: number
  rewardGold: number
  rewardPoints: number
  baseDamageFromEscapes: number
  dpsSnap: number
  totalEHP: number

  // Skills XP (optional; computed at runtime at wave end).
  xpGain?: number
  xpMultiplier?: number
  levelBefore?: number
  levelAfter?: number

  // Boss wave info (optional; only set on boss waves).
  bossWave?: boolean
  bossKilled?: boolean
  bossEscaped?: boolean
  bossBonusGold?: number
  bossBonusPoints?: number
  bossBonusXp?: number
  bossName?: string
}

export type OfflineProgressResult = {
  hasOffline: boolean
  elapsedSec: number
  offlineWaves: number
  estimatedKillRatioNoteTR: string
  gainedGold: number
  gainedPoints: number
  gainedXp: number
  levelsGained: number
  capped: boolean
  farmWave: number
  factorApplied: number
  stateBefore?: GameState
  stateAfter: GameState
}

export type RunSummary = {
  endedAtWave: number
  totalGoldThisRun: number
  totalTimeSec: number
  // Unlocks granted when the run ended (labels only; shown on the run-end modal).
  newUnlocks?: { label: string }[]
}
