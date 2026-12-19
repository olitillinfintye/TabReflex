/** The ten hero icons. Each icon owns its colour, so a unique icon is always a unique colour too. */
export const ICONS = [
  { id: 'bolt', label: 'Bolt', color: '#2563EB' },
  { id: 'flame', label: 'Fireball', color: '#EA580C' },
  { id: 'star', label: 'Starburst', color: '#EAB308' },
  { id: 'crown', label: 'Crown', color: '#9333EA' },
  { id: 'heart', label: 'Heart', color: '#E11D48' },
  { id: 'paw', label: 'Beast Paw', color: '#0891B2' },
  { id: 'diamond', label: 'Diamond', color: '#DB2777' },
  { id: 'skull', label: 'Skull', color: '#475569' },
  { id: 'clover', label: 'Clover', color: '#16A34A' },
  { id: 'sun', label: 'Sun', color: '#65A30D' },
] as const;

export type IconId = (typeof ICONS)[number]['id'];

export const isIconId = (v: unknown): v is IconId => ICONS.some((i) => i.id === v);
export const iconInfo = (id: IconId) => ICONS.find((i) => i.id === id)!;
