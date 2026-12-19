export type Rng = () => number;

export function weightedPick<T>(items: T[], weight: (item: T) => number, rng: Rng): T {
  const weights = items.map(weight);
  let roll = rng() * weights.reduce((a, b) => a + b, 0);
  for (let i = 0; i < items.length; i++) {
    roll -= weights[i];
    if (roll < 0) return items[i];
  }
  return items[items.length - 1];
}

/** Where the icon appears. `recent` lists device ids of past spawns, newest last. */
export function deviceWeight(id: string, recent: string[], deviceCount: number): number {
  if (deviceCount >= 3 && recent.at(-1) === id) return 0.15;
  if (deviceCount >= 3 && recent.at(-2) === id) return 0.6;
  return recent.length >= 4 && !recent.slice(-4).includes(id) ? 1.25 : 1;
}

/** Whose icon appears. Players who have waited longer become more likely. */
export function playerWeight(spawnsSinceSeen: number, wasLast: boolean): number {
  return (1 + 0.25 * spawnsSinceSeen) * (wasLast ? 0.35 : 1);
}
