import type { GameConfig } from '../types'

export const defaultConfig: GameConfig = {
  version: 1,
  ui: {
    palette: {
      bg: '#0F1215',
      panelRGBA: 'rgba(23,27,32,0.96)',
      player: '#BFD7EA',
      special: '#5FA8A0',
      reward: '#E8A33D',
      success: '#6FAE75',
      danger: '#E0584B',
      text: '#E4E1D8',
    },
    tips: [
      'Same inputs always give the same result.',
      'Wave length is fixed. Kill Ratio sets the reward.',
      'The penalty lowers rewards and raises escape damage. It never changes time.',
      'Lower quality settings reduce enemy count on mobile.',
    ],
  },

  sim: {
    tickHz: 60,
    waveDurationSec: 30.0,
    // Waves end when every enemy is resolved; this caps the extra time.
    waveMaxTimeMult: 2.5,
    timeScales: [1, 2, 3, 4],
    autoNextDelaysSec: { slow: 10, fast: 2, instant: 0 },
  },

  progression: {
    // Note: unused since EHP uses ehp0.
    clearFactorRho: 0.72,

    ehp0: 110,
    escapeGExp: 0.6,

    d0: 8,
    dmgGrowthD: 0.078,
    r0: 1.05,
    rMax: 7.0,
    fireRateLogK: 0.45,

    prestigeMu: 0.06,

    a: 0.09,
    b: 0.04,
    c: 0.022,
    earlyEnd: 50,
    midEnd: 200,

    // Boss waves: every 10th wave contains one boss.
    bossEvery: 10,

    nMin: 8,
    nMaxHigh: 90,
    nMaxMed: 70,
    nMaxLow: 50,
    u: 1.4,
    v: 1.7,
    spawnP: 1.25,

    enemyTypeA: 17,
    enemyTypeB: 29,
    enemyTypeC: 7,

    patternP1: 9,
    patternP2: 4,
    patternCountP: 12,
    burstPatternValues: [3, 7, 10],
    burstTightness: 0.3,

    typeVariationBeta: 0.28,
    typeVariationM: 9,
    armorMax: 0.75,
    armorAlpha: 0.12,
    speedK: 0.6,

    th0: 0.25,
    thSlope: 0.11,
    thMin: 0.25,
    thMax: 0.9,

    penK: 0.95,
    penMin: 0.5,

    g0: 0.7,
    gamma: 0.68,
    goldWaveK: 0.16,
    // Paladyum baseline per-wave reward (tiered by 10 waves).
    // Tuned up to keep early-game motivation (17 Şubat 2026).
    p0: 24,
    pointsGrowthPer10: 1.22,

    enableEscapeDamage: true,
    escapeDamage: 1.4,
    deficitBoost: 1.2,

    offlineFactor: 0.6,
    offlineKillK0: 0.22,
    offlineKillK1: 0.75,

    // Offline progress (balance-safe: fraction of active income, capped).
    offlineEfficiency: 0.1,
    offlineMaxHours: 8,
    offlineMinAwaySec: 120,
    offlineWaveLengthMult: 1.3,
    
    // Skills
    // XP per wave scales with a controlled wave multiplier:
    //   mult = 1 + (k*(w-1)) / (1 + s*(w-1))
    skills: {
      baseXP: 22,
      waveXpK: 0.165,
      waveXpS: 0.1,
    },
  },

  tower: {
    baseRange: 200,
    rangeGrowth: 4.0,
    baseHP0: 170,
    baseHPGrowth: 0.08,
    armorPierce0: 0.0,

    upgrades: {
      maxLevels: {
        damage: 250,
        fireRate: 160,
        crit: 80,
        multiShot: 4,
        armorPierce: 60,
        baseHP: 220,
        slow: 60,
        fortify: 80,
        repair: 80,
        range: 20,
        gold: 120,
      },

      costMult: {
        // Attack
        damage: 1.0,
        fireRate: 1.15,
        crit: 1.3,
        multiShot: 33,
        armorPierce: 1.35,

        // Defense
        baseHP: 1.05,
        slow: 1.25,
        fortify: 1.45,
        repair: 1.55,

        // Utility
        range: 1.1,
        gold: 1.25,
      },

      armorPiercePerLevel: 0.006,

      // Escape damage multiplier = clamp(1 - (L-1)*fortifyPerLevel, fortifyMinMult, 1)
      fortifyPerLevel: 0.007,
      fortifyMinMult: 0.55,

      // Base regen per second: missingHP * clamp((L-1)*repairPctPerSecPerLevel, 0, repairMaxPctPerSec)
      repairPctPerSecPerLevel: 0.00035,
      repairMaxPctPerSec: 0.012,

      goldMultPerLevel: 0.012,

      // Crit (deterministic): at level 1 => disabled; effects scale with (L-1).
      // everyN = clamp(base - (L-1)*reduce, min, base)
      // mult  = 1 + (L-1)*critMultPerLevel
      critEveryNBase: 12,
      critEveryNMin: 4,
      critEveryNReducePerLevel: 0.08,
      critMultPerLevel: 0.04,

      // Slow: enemy speed multiplier = clamp(1 - (L-1)*slowPerLevel, slowMinMult, 1)
      slowPerLevel: 0.006,
      slowMinMult: 0.7,
    },
  },

  economy: {
    upgradeCostBase: 12,
    upgradeCostGrowth: 1.17,

    // multiShot track grows much faster than the global growth.
    multiShotCostGrowth: 7.5,
    multiShotMetaGrowth: 3,

    // Permanent upgrades (Paladyum / points)
    metaUpgradeCostBasePoints: 30,
    metaUpgradeCostGrowth: 1.2,

    moduleUnlockPointCostBase: 22,
    moduleUnlockPointCostGrowth: 1.45,
    moduleUpgradeGoldBase: 65,
    moduleUpgradeGoldGrowth: 1.25,

    moduleSlotUnlockPointCostBase: 140,
    moduleSlotUnlockPointCostGrowth: 2.05,
  },

  enemies: {
    types: [
      { id: 'V1', nameTR: 'Vector', color: '#D9604C', sides: 0, hpMult: 1.0, armorMult: 1.0, baseSpeed: 58 },
      { id: 'PR', nameTR: 'Prism', color: '#C9707F', sides: 4, hpMult: 1.25, armorMult: 1.1, baseSpeed: 52 },
      { id: 'IO', nameTR: 'Ion', color: '#B4568C', sides: 3, hpMult: 0.85, armorMult: 0.9, baseSpeed: 68 },
      { id: 'NX', nameTR: 'Nexus', color: '#E3B7A6', sides: 6, hpMult: 1.6, armorMult: 1.25, baseSpeed: 46 },
      { id: 'CR', nameTR: 'Chrome', color: '#9AA3AE', sides: 8, hpMult: 1.05, armorMult: 1.55, baseSpeed: 50 },
      { id: 'PH', nameTR: 'Phase', color: '#C2476A', sides: 5, hpMult: 0.95, armorMult: 0.85, baseSpeed: 74 },
    ],

    // Boss (not part of enemies.types). Holds hpShare of the wave's totalEHP,
    // so the wave's total HP pool is unchanged.
    boss: {
      hpShare: 0.25,
      spawnAtFrac: 0.2,
      speedMult: 0.55,
      armorMult: 1.5,
      escapeDamageMult: 6,
      slowEffectMult: 0.5,
      bonusGoldMult: 1.0,
      bonusPointsMult: 1.0,
      bonusXpMult: 0.5,
      radiusMult: 2.4,
      sides: 8,
      names: ['Breaker', 'Warden', 'Siege Core', 'Void Eater', 'Overseer'],
    },
  },

  // Modules feature removed/disabled.
  modules: {
    slotCount: 1,
    levelExponent: 0.82,
    defs: [],
  },
}
