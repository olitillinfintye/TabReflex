/** The ten hero icons. Each icon owns its colour, so a unique icon is always a unique colour too. */
export const ICONS = [
  { id: 'bolt', label: 'Bolt', color: '#1674ff' },
  { id: 'flame', label: 'Flame', color: '#ff5723' },
  { id: 'star', label: 'Star', color: '#ffca0c' },
  { id: 'heart', label: 'Heart', color: '#ec2358' },
  { id: 'clover', label: 'Clover', color: '#0fa962' },
  { id: 'crown', label: 'Crown', color: '#9438ec' },
  { id: 'paw', label: 'Paw', color: '#049cb6' },
  { id: 'gem', label: 'Gem', color: '#ef3daa' },
  { id: 'ghost', label: 'Ghost', color: '#536686' },
  { id: 'sun', label: 'Sun', color: '#addb28' },
] as const;

export type IconId = (typeof ICONS)[number]['id'];

export const isIconId = (v: unknown): v is IconId => ICONS.some((i) => i.id === v);
export const iconInfo = (id: IconId) => ICONS.find((i) => i.id === id)!;
