// Monochrome inline SVG icon set — 16px grid, 1.5px stroke, currentColor, square caps/miter joins.
// No emoji, no unicode glyphs: every icon is geometric and drawn on the same grid.

export type IconName =
  | 'wave'
  | 'time'
  | 'gold'
  | 'palladium'
  | 'level'
  | 'xp'
  | 'skillpoint'
  | 'dps'
  | 'hp'
  | 'speed'
  | 'pause'
  | 'play'
  | 'settings'
  | 'stats'
  | 'help'
  | 'close'
  | 'lock'
  | 'check'
  | 'cross'
  | 'skills'
  | 'upgrades'
  | 'labs'
  | 'modules'
  | 'cards'
  | 'arrow-up'
  | 'arrow-right'
  // Skill card icons (named after the card ids)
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

const ICONS: Record<IconName, string> = {
  // Incoming wave: square-wave trace.
  wave: '<path d="M1.5 10.5h3V5.5h3.5v5H11v-5h3.5"/>',

  // Clock face with hands.
  time: '<circle cx="8" cy="8" r="5.5"/><path d="M8 4.5V8l2.5 1.5"/>',

  // Gold: diamond coin with crosshair.
  gold: '<path d="M8 2l6 6-6 6-6-6 6-6z"/><path d="M8 5.5v5M5.5 8h5"/>',

  // Palladium: hexagon core with vertical seam.
  palladium: '<path d="M8 1.5l5.5 3.25v6.5L8 14.5l-5.5-3.25v-6.5L8 1.5z"/><path d="M8 5v6"/>',

  // Level: stacked rank chevrons.
  level: '<path d="M4 8.5l4-4 4 4M4 12.5l4-4 4 4"/>',

  // XP: framed progress arrow.
  xp: '<path d="M2.5 4.5h11v7h-11z"/><path d="M5 8h5.5M8.5 6l2 2-2 2"/>',

  // Skill point: boxed plus.
  skillpoint: '<path d="M3.5 3.5h9v9h-9z"/><path d="M8 5.5v5M5.5 8h5"/>',

  // DPS: reticle.
  dps: '<circle cx="8" cy="8" r="4.5"/><path d="M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3"/>',

  // HP: angular shield with plus.
  hp: '<path d="M8 2l5 2v4l-5 6-5-6V4l5-2z"/><path d="M8 5.5v4M6 7.5h4"/>',

  // Speed: double chevron.
  speed: '<path d="M3.5 4l4 4-4 4M8.5 4l4 4-4 4"/>',

  // Pause: twin bars.
  pause: '<path d="M5 4h2v8H5zM9 4h2v8H9z"/>',

  // Play: triangle.
  play: '<path d="M5 3.5l7 4.5-7 4.5z"/>',

  // Settings: two slider rails with knob ticks.
  settings: '<path d="M2.5 5.5h11M2.5 10.5h11"/><path d="M10 3.5v4M6 8.5v4"/>',

  // Stats: axis with bars.
  stats: '<path d="M2.5 2.5v11h11"/><path d="M5.5 11.5V8M8.5 11.5V5M11.5 11.5V9.5"/>',

  // Help: boxed info mark.
  help: '<path d="M3.5 3.5h9v9h-9z"/><path d="M7.25 5.25h1.5v1.5h-1.5zM8 8v3"/>',

  // Close: X.
  close: '<path d="M4 4l8 8M12 4l-8 8"/>',

  // Lock: rectangular shackle padlock.
  lock: '<path d="M4 7.5h8v6H4z"/><path d="M5.5 7.5V4.5h5v3"/><path d="M8 9.5v2"/>',

  // Check mark.
  check: '<path d="M3 8.5l3.5 3.5L13 4.5"/>',

  // Cross (dismiss / negative).
  cross: '<path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/>',

  // Skills: branching skill tree (root + two children).
  skills:
    '<path d="M7 2.5h2v2H7zM3 8.5h2v2H3zM11 8.5h2v2h-2z"/><path d="M8 4.5v2"/><path d="M4 6.5h8M4 6.5v2M12 6.5v2"/>',

  // Upgrades: upward arrow on a baseline.
  upgrades: '<path d="M2.5 13.5h11"/><path d="M8 11.5V3M4.5 6.5L8 3l3.5 3.5"/>',

  // Labs: flask with liquid line.
  labs: '<path d="M6 2.5h4"/><path d="M6.5 2.5v4.5L4 13.5h8L9.5 7V2.5"/><path d="M5.25 10.5h5.5"/>',

  // Modules: 2x2 slot grid.
  modules: '<path d="M3 3h4v4H3zM9 3h4v4H9zM3 9h4v4H3zM9 9h4v4H9z"/>',

  // Cards: two stacked cards.
  cards: '<path d="M3 5h8v8H3z"/><path d="M5 5V3h8v8h-2"/>',

  // Arrow up.
  'arrow-up': '<path d="M8 13V3M4 7l4-4 4 4"/>',

  // Arrow right.
  'arrow-right': '<path d="M3 8h10M9 4l4 4-4 4"/>',

  // ---- Skill cards ------------------------------------------------------
  // Lightning Arc: bolt.
  SC_LIGHTNING_ARC: '<path d="M9.5 2L4.5 8.5h3L7 14l5-6.5h-3L9.5 2z"/>',

  // UZI Spray: three parallel streaks.
  SC_UZI_SPRAY: '<path d="M2.5 11L7 6.5M5.5 13.5L11 8M9.5 13.5L13.5 9.5"/>',

  // Orbiting Sword: blade with rotating arcs.
  SC_SPIN_SWORD: '<path d="M4 12l8-8"/><path d="M2 8a6 6 0 0 1 6-6"/><path d="M14 8a6 6 0 0 1-6 6"/>',

  // Wall Field: barrier panel with hatches.
  SC_WALL_FIELD: '<path d="M2.5 4.5h11v7h-11z"/><path d="M5.5 4.5v7M8 4.5v7M10.5 4.5v7"/>',

  // Laser Beam: emitter, beam and target bar.
  SC_LASER_BEAM: '<path d="M2.5 8h11"/><path d="M2.5 5.5v5M13.5 5.5v5"/><path d="M8 6v4"/>',

  // Mine Grid: mine core with four spikes.
  SC_MINE_GRID: '<path d="M6.5 6.5h3v3h-3z"/><path d="M8 2.5v4M8 9.5v4M2.5 8h4M9.5 8h4"/>',

  // Freeze Pulse: diamond pulse with corner ticks.
  SC_FREEZE_PULSE:
    '<path d="M8 4l4 4-4 4-4-4z"/><path d="M7.25 7.25h1.5v1.5h-1.5z"/><path d="M8 1.5V3M8 13v1.5M1.5 8H3M13 8h1.5"/>',

  // Drone Gunner: orbiting drone above the core.
  SC_DRONE_GUNNER:
    '<circle cx="8" cy="9" r="4.5"/><path d="M7 1.5h2v2H7z"/><path d="M8 3.5v3"/><path d="M7.25 8.25h1.5v1.5h-1.5z"/>',

  // Ricochet: bouncing path with end arrow.
  SC_RICOCHET: '<path d="M2.5 12.5L6.5 8.5l3 3 4-6"/><path d="M10.5 5.5h3v3"/>',

  // Shield Dome: dome over the base line.
  SC_SHIELD_DOME: '<path d="M2.5 11.5a5.5 5.5 0 0 1 11 0"/><path d="M1.5 11.5h13"/><path d="M8 11.5V8"/>',
}

export function icon(name: IconName, size = 16): string {
  const body = ICONS[name] ?? ''
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 16 16" ` +
    `fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" ` +
    `aria-hidden="true" focusable="false">${body}</svg>`
  )
}
