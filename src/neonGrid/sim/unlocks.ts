import type { GameState, SkillCardId, TowerUpgradeKey } from '../types'

// ---------------------------------------------------------------------------
// Progressive unlocks.
// The data table below is pure data; all logic lives in the helper functions.
// ---------------------------------------------------------------------------

export type UnlockId =
  | { kind: 'track'; key: TowerUpgradeKey }
  | { kind: 'card'; id: SkillCardId }
  | { kind: 'cardSlot'; slot: 1 | 2 | 3 }
  | { kind: 'feature'; id: 'skillTree' | 'labs' }

export type UnlockRule = {
  when: { runs?: number; bestWave?: number }
  grants: UnlockId[]
  label: string
}

// Always unlocked from the start (no rule required):
// tracks damage, fireRate, baseHP, range, gold; the meta-upgrades menu;
// skill points / XP accumulate silently.
export const ALWAYS_UNLOCKED: UnlockId[] = [
  { kind: 'track', key: 'damage' },
  { kind: 'track', key: 'fireRate' },
  { kind: 'track', key: 'baseHP' },
  { kind: 'track', key: 'range' },
  { kind: 'track', key: 'gold' },
]

// `runs` = completed runs (stats.runsCompleted), `bestWave` = lifetime best wave.
export const UNLOCK_RULES: UnlockRule[] = [
  {
    when: { runs: 1 },
    grants: [
      { kind: 'feature', id: 'skillTree' },
      { kind: 'cardSlot', slot: 1 },
      { kind: 'card', id: 'SC_LIGHTNING_ARC' },
      { kind: 'track', key: 'crit' },
    ],
    label: 'Skill tree, card slot 1, Lightning Arc, Crit upgrades',
  },
  {
    when: { runs: 2 },
    grants: [
      { kind: 'card', id: 'SC_UZI_SPRAY' },
      { kind: 'track', key: 'armorPierce' },
      { kind: 'track', key: 'slow' },
    ],
    label: 'UZI Spray card, Armor Piercing and Slow Field upgrades',
  },
  {
    when: { runs: 3 },
    grants: [
      { kind: 'cardSlot', slot: 2 },
      { kind: 'card', id: 'SC_SHIELD_DOME' },
      { kind: 'track', key: 'fortify' },
      { kind: 'track', key: 'repair' },
    ],
    label: 'Card slot 2, Shield Dome, Fortify and Repair upgrades',
  },
  {
    when: { runs: 4 },
    grants: [
      { kind: 'feature', id: 'labs' },
      { kind: 'card', id: 'SC_FREEZE_PULSE' },
      { kind: 'track', key: 'multiShot' },
    ],
    label: 'Lab research, Freeze Pulse card, Multi-shot upgrades',
  },
  {
    when: { runs: 5 },
    grants: [
      { kind: 'cardSlot', slot: 3 },
      { kind: 'card', id: 'SC_DRONE_GUNNER' },
    ],
    label: 'Card slot 3, Drone Gunner card',
  },
  {
    when: { bestWave: 30 },
    grants: [{ kind: 'card', id: 'SC_SPIN_SWORD' }],
    label: 'Orbiting Sword card',
  },
  {
    when: { bestWave: 40 },
    grants: [{ kind: 'card', id: 'SC_WALL_FIELD' }],
    label: 'Wall Field card',
  },
  {
    when: { bestWave: 50 },
    grants: [{ kind: 'card', id: 'SC_LASER_BEAM' }],
    label: 'Laser Beam card',
  },
  {
    when: { bestWave: 60 },
    grants: [{ kind: 'card', id: 'SC_MINE_GRID' }],
    label: 'Mine Grid card',
  },
  {
    when: { bestWave: 70 },
    grants: [{ kind: 'card', id: 'SC_RICOCHET' }],
    label: 'Ricochet card',
  },
]

// --- Helpers ----------------------------------------------------------------

export function serializeUnlock(id: UnlockId): string {
  switch (id.kind) {
    case 'track':
      return `track:${id.key}`
    case 'card':
      return `card:${id.id}`
    case 'cardSlot':
      return `cardSlot:${id.slot}`
    case 'feature':
      return `feature:${id.id}`
  }
}

const ALWAYS_KEYS = new Set<string>(ALWAYS_UNLOCKED.map(serializeUnlock))

export function isAlwaysUnlocked(id: UnlockId): boolean {
  return ALWAYS_KEYS.has(serializeUnlock(id))
}

export function isUnlocked(state: GameState, id: UnlockId): boolean {
  const key = serializeUnlock(id)
  if (ALWAYS_KEYS.has(key)) return true
  const granted = state.unlocks?.granted
  return Array.isArray(granted) && granted.includes(key)
}

export function isNewUnlock(state: GameState, id: UnlockId): boolean {
  if (isAlwaysUnlocked(id)) return false
  if (!isUnlocked(state, id)) return false
  const seen = state.unlocks?.seen
  return !Array.isArray(seen) || !seen.includes(serializeUnlock(id))
}

export function ruleForUnlock(id: UnlockId): UnlockRule | undefined {
  const key = serializeUnlock(id)
  return UNLOCK_RULES.find((rule) => rule.grants.some((g) => serializeUnlock(g) === key))
}

// Returns the rules that are satisfied now but not applied yet.
// The caller applies the grants (see applyUnlockRules).
export function evaluateUnlocks(state: GameState): UnlockRule[] {
  const granted = state.unlocks?.granted ?? []
  const runsCompleted = Math.max(0, Math.floor(state.stats?.runsCompleted ?? 0))
  const bestWave = Math.max(1, Math.floor(state.stats?.bestWave ?? 1))

  const out: UnlockRule[] = []
  for (const rule of UNLOCK_RULES) {
    if (typeof rule.when.runs === 'number' && runsCompleted < rule.when.runs) continue
    if (typeof rule.when.bestWave === 'number' && bestWave < rule.when.bestWave) continue
    // Already applied? Every grant is present => nothing new.
    if (rule.grants.every((g) => granted.includes(serializeUnlock(g)))) continue
    out.push(rule)
  }
  return out
}

// Returns a new state with the given rules' grants added to unlocks.granted.
export function applyUnlockRules(state: GameState, rules: UnlockRule[]): GameState {
  if (rules.length === 0) return state
  const granted = [...(state.unlocks?.granted ?? [])]
  const seen = [...(state.unlocks?.seen ?? [])]
  for (const rule of rules) {
    for (const g of rule.grants) {
      const key = serializeUnlock(g)
      if (!granted.includes(key)) granted.push(key)
    }
  }
  return { ...state, unlocks: { granted, seen } }
}

// Returns a new state with the given ids marked as seen (for NEW badges).
export function markUnlocksSeen(state: GameState, ids: UnlockId[]): GameState {
  const granted = [...(state.unlocks?.granted ?? [])]
  const seen = [...(state.unlocks?.seen ?? [])]
  for (const id of ids) {
    const key = serializeUnlock(id)
    if (granted.includes(key) && !seen.includes(key)) seen.push(key)
  }
  return { ...state, unlocks: { granted, seen } }
}

// Every id a rule can grant (plus the always-unlocked starters).
export function allUnlockIds(): UnlockId[] {
  const out: UnlockId[] = [...ALWAYS_UNLOCKED]
  for (const rule of UNLOCK_RULES) {
    for (const g of rule.grants) out.push(g)
  }
  return out
}

// Human-readable requirement, e.g. "Complete 3 runs" or "Reach wave 40".
export function describeLock(id: UnlockId): string {
  if (isAlwaysUnlocked(id)) return 'Unlocked'
  const rule = ruleForUnlock(id)
  if (!rule) return 'Locked'
  return describeRule(rule)
}

// Requirement text for a rule.
export function describeRule(rule: UnlockRule): string {
  if (typeof rule.when.bestWave === 'number') return `Reach wave ${rule.when.bestWave}`
  if (typeof rule.when.runs === 'number') {
    const n = rule.when.runs
    return `Complete ${n} ${n === 1 ? 'run' : 'runs'}`
  }
  return 'Locked'
}

// Progress towards a rule's requirement.
export function ruleProgress(
  state: GameState,
  rule: UnlockRule,
): { current: number; target: number; unit: 'runs' | 'best wave' } | null {
  if (typeof rule.when.runs === 'number') {
    return {
      current: Math.max(0, Math.floor(state.stats?.runsCompleted ?? 0)),
      target: rule.when.runs,
      unit: 'runs',
    }
  }
  if (typeof rule.when.bestWave === 'number') {
    return {
      current: Math.max(1, Math.floor(state.stats?.bestWave ?? 1)),
      target: rule.when.bestWave,
      unit: 'best wave',
    }
  }
  return null
}

// A rule counts as unlocked when every grant it lists is already granted.
export function isRuleUnlocked(state: GameState, rule: UnlockRule): boolean {
  const granted = state.unlocks?.granted ?? []
  return rule.grants.every((g) => granted.includes(serializeUnlock(g)))
}

// Progress for a specific unlock id (null when it has no rule).
export function unlockProgress(
  state: GameState,
  id: UnlockId,
): { current: number; target: number; unit: 'runs' | 'best wave' } | null {
  if (isAlwaysUnlocked(id)) return null
  const rule = ruleForUnlock(id)
  if (!rule) return null
  return ruleProgress(state, rule)
}
