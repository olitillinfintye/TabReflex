import { Clover, Crown, Flame, Gem, Ghost, Heart, PawPrint, Star, Sun, Zap, type LucideIcon } from 'lucide-react';
import type { IconId } from '../shared/icons.ts';

const ART: Record<IconId, LucideIcon> = {
  bolt: Zap, flame: Flame, star: Star, heart: Heart, clover: Clover,
  crown: Crown, paw: PawPrint, gem: Gem, ghost: Ghost, sun: Sun,
};
/** Filling these would hide the inner lines that make them recognisable. */
const OUTLINED: IconId[] = ['gem', 'ghost', 'sun'];
/** Light tiles need a dark icon to stay readable. */
const DARK: IconId[] = ['star', 'sun'];

export function HeroIcon({ id, large = false, dark = DARK.includes(id) }: { id: IconId; large?: boolean; dark?: boolean }) {
  const Icon = ART[id];
  const ink = dark ? '#0c1021' : '#fff';
  return <Icon aria-hidden fill={OUTLINED.includes(id) ? 'none' : ink} color={ink} strokeWidth={large ? 1.65 : 2.25} />;
}
