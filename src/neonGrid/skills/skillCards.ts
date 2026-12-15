import type { GameState, SkillCardId, SkillCardSlot } from '../types'
import { icon } from '../ui/icons'

export type SkillCardDef = {
  id: SkillCardId
  name: string
  description: string
  tone: 'cyan' | 'magenta' | 'lime'
  icon: string
}

export const SKILL_CARDS: SkillCardDef[] = [
  {
    id: 'SC_LIGHTNING_ARC',
    name: 'Lightning Arc',
    description: 'Zaps the lead target, then chains to a second enemy.',
    tone: 'cyan',
    icon: icon('SC_LIGHTNING_ARC'),
  },
  {
    id: 'SC_UZI_SPRAY',
    name: 'UZI Spray',
    description: 'Fires a fast spray of light hits with long trails.',
    tone: 'magenta',
    icon: icon('SC_UZI_SPRAY'),
  },
  {
    id: 'SC_SPIN_SWORD',
    name: 'Orbiting Sword',
    description: 'A spinning blade ring damages nearby enemies.',
    tone: 'lime',
    icon: icon('SC_SPIN_SWORD'),
  },
  {
    id: 'SC_WALL_FIELD',
    name: 'Wall Field',
    description: 'A barrier ring stops enemies that cross it.',
    tone: 'cyan',
    icon: icon('SC_WALL_FIELD'),
  },
  {
    id: 'SC_LASER_BEAM',
    name: 'Laser Beam',
    description: 'A steady beam burns the lead target while in range.',
    tone: 'magenta',
    icon: icon('SC_LASER_BEAM'),
  },
  {
    id: 'SC_MINE_GRID',
    name: 'Mine Grid',
    description: 'Drops mines that arm, then explode over an area.',
    tone: 'lime',
    icon: icon('SC_MINE_GRID'),
  },
  {
    id: 'SC_FREEZE_PULSE',
    name: 'Freeze Pulse',
    description: 'A pulse that slows enemies inside the ring.',
    tone: 'cyan',
    icon: icon('SC_FREEZE_PULSE'),
  },
  {
    id: 'SC_DRONE_GUNNER',
    name: 'Drone Gunner',
    description: 'A small drone orbits and fires extra shots.',
    tone: 'magenta',
    icon: icon('SC_DRONE_GUNNER'),
  },
  {
    id: 'SC_RICOCHET',
    name: 'Ricochet',
    description: 'Shots bounce once to a second target.',
    tone: 'lime',
    icon: icon('SC_RICOCHET'),
  },
  {
    id: 'SC_SHIELD_DOME',
    name: 'Shield Dome',
    description: 'A dome that lowers escape damage taken.',
    tone: 'cyan',
    icon: icon('SC_SHIELD_DOME'),
  },
]

const CARD_ID_SET = new Set<SkillCardId>(SKILL_CARDS.map((c) => c.id))

export function isSkillCardId(id: unknown): id is SkillCardId {
  return typeof id === 'string' && CARD_ID_SET.has(id as SkillCardId)
}

export function getEquippedSkillCards(state: GameState): SkillCardId[] {
  const eq = (state as any).skillCardsEquipped as Record<number, SkillCardId | null> | undefined
  if (!eq || typeof eq !== 'object') return []
  const out: SkillCardId[] = []
  for (const slot of [1, 2, 3] as SkillCardSlot[]) {
    const id = eq[slot]
    if (id && isSkillCardId(id)) out.push(id)
  }
  return out
}
