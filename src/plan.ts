// The one-screen game plan: the few things a coach needs against this team on this map, both sides.
// Pure functions over the aggregates (unit-tested in test/plan.test.ts).
import type { LayerId, MapInfo, MapMeta, Side, SideAgg, TeamMapFile } from './types.ts';
import { insightFor, siteHeadline, placeName, peakWindow, windowLabel, liftLabel, type Insight } from './insights.ts';

export interface PlanLine { text: string; sub?: string; tag?: string }
export interface PlanSection { title: string; side: Side; lines: PlanLine[] }

const pct = (v: number) => `${Math.round(v * 100)}%`;

/** Confirmed habits across layers: graded medium or strong, found in both halves of their matches, one per spot. */
export function confirmedHabits(S: SideAgg, team: string, side: Side, map: MapInfo, meta: MapMeta | undefined, layers: LayerId[], max = 3, current?: string[]): Insight[] {
  const all: Insight[] = [];
  for (const layer of layers) {
    const L = S.layers[layer]; if (!L) continue;
    for (const h of L.hotspots) {
      if (h.rep === false) continue;
      // A habit carried by a player who has left the lineup is no use in the next match.
      const top = Object.entries(h.players).sort((a, z) => z[1] - a[1])[0];
      if (current && top && top[1] / h.rounds >= 0.5 && !current.includes(top[0])) continue;
      const i = insightFor(layer, h, team, side, map, meta, { sideWin: S.won / S.rounds, live: L.live, circuit: S.circuit, current });
      if (i.strength === 'strong' || i.strength === 'medium') all.push(i);
    }
  }
  all.sort((a, z) => z.score - a.score);
  const cell = (map.bounds.maxX - map.bounds.minX) / 64, out: Insight[] = [];
  for (const i of all) if (!out.some((o) => Math.hypot(o.hotspot.x - i.hotspot.x, o.hotspot.y - i.hotspot.y) < i.hotspot.r * cell * 1.5)) out.push(i);
  return out.slice(0, max);
}

/**
 * The site they leave light while defending: over the given windows, the site where the share of live rounds with a
 * defender near it is lowest against the league. Only named when clearly below (ratio under 0.8, 20+ live rounds).
 */
export function lightSite(hold: Record<string, [number, number, number]>[] | undefined, bins: number[]): { site: string; team: number; league: number } | null {
  if (!hold) return null;
  // `of` sums window-rounds (the same round counts once per window it is live in); `live` is the largest single
  // window, the number of distinct live rounds behind the share, which is what the 20-round floor is about.
  const by = new Map<string, { n: number; of: number; live: number; lg: number; k: number }>();
  for (const b of bins) for (const [site, [n, of, lg]] of Object.entries(hold[b] ?? {})) {
    const e = by.get(site) ?? { n: 0, of: 0, live: 0, lg: 0, k: 0 };
    e.n += n; e.of += of; e.live = Math.max(e.live, of); e.lg += lg; e.k++; by.set(site, e);
  }
  let best: { site: string; team: number; league: number } | null = null, bestRatio = 0.8;
  for (const [site, e] of by) {
    if (e.live < 20 || !e.lg) continue;
    const team = e.n / e.of, league = e.lg / e.k, ratio = team / league;
    if (ratio < bestRatio) { bestRatio = ratio; best = { site, team, league }; }
  }
  return best;
}

function opLine(S: SideAgg, map: MapInfo, meta?: MapMeta, current?: string[]): PlanLine | null {
  const h = S.op.holders[0];
  if (!h || h.rounds < 5) return null;
  // A favourite spot only when it really is one: at least 4 rounds and a fifth of their Op rounds.
  const spot = S.op.byPlayer[h.name]?.find((x) => x.rounds >= Math.max(4, 0.2 * h.rounds));
  const w = spot ? peakWindow(spot) : null;
  const where = spot && w ? `, most often from ${placeName(spot.x, spot.y, map, meta)} (${spot.rounds}/${h.rounds} Op rounds, mostly ${windowLabel(w.from, w.to)})` : '';
  const left = current && !current.includes(h.name) ? ' (no longer in the lineup)' : '';
  return { text: `${h.name}${left} buys the Operator in ${h.rounds} of ${h.played} rounds${where}.`, tag: 'Op' };
}

const tagOf = (i: Insight) => (i.lift !== undefined ? `${liftLabel(i.lift)} league` : i.strength);

export function gamePlan(file: TeamMapFile, map: MapInfo, meta?: MapMeta, current?: string[]): { sections: PlanSection[]; rounds: number } {
  const team = file.team, sections: PlanSection[] = [];
  // Site hits against the team's own circuit (VCT with VCT, Game Changers with Game Changers) when available.
  const lg = (S?: SideAgg) => (S?.circuit && map.siteHitsByCircuit?.[S.circuit]) || map.siteHits;
  const D = file.sides.defender, A = file.sides.attacker;
  if (D) {
    const lines: PlanLine[] = [];
    const ls = lightSite(D.layers.ghost?.siteHold, [1, 2, 3]);
    lines.push(ls
      ? { text: `${ls.site} is light early: they have a player near ${ls.site} in ${pct(ls.team)} of live rounds at 10–40s (league ${pct(ls.league)}).`, sub: `Hit ${ls.site} before their rotation arrives.`, tag: 'Hit' }
      : { text: 'No site is clearly light early: they hold each site at about league rates between 10–40s.', tag: 'Hit' });
    for (const i of confirmedHabits(D, team, 'defender', map, meta, ['ghost', 'utility', 'op', 'contact'], 3, current)) lines.push({ text: i.headline, sub: i.counter, tag: tagOf(i) });
    // Only a real weakness (below the league) earns a line in the plan.
    const post = D.siteHits && siteHeadline(team, 'defender', 'all', D.siteHits.all, lg(D)?.defender.all, true);
    if (post) lines.push({ text: post, tag: 'Post-plant' });
    const op = opLine(D, map, meta, current); if (op) lines.push(op);
    sections.push({ title: `When you attack (${team} defends)`, side: 'defender', lines });
  }
  if (A) {
    const lines: PlanLine[] = [];
    if (A.siteHits) for (const b of ['full', 'pistol', 'eco'] as const) {
      // Full buys always; pistol and eco only with enough plants to mean something.
      if (A.siteHits[b].rounds >= 5 && A.siteHits[b].planted >= (b === 'full' ? 1 : 5)) lines.push({ text: siteHeadline(team, 'attacker', b, A.siteHits[b], lg(A)?.attacker[b]), tag: b === 'full' ? 'Full buy' : b === 'pistol' ? 'Pistol' : 'Eco' });
    }
    for (const i of confirmedHabits(A, team, 'attacker', map, meta, ['ghost', 'opening', 'utility', 'contact'], 3, current)) lines.push({ text: i.headline, sub: i.counter, tag: tagOf(i) });
    const op = opLine(A, map, meta, current); if (op) lines.push(op);
    sections.push({ title: `When you defend (${team} attacks)`, side: 'attacker', lines });
  }
  return { sections, rounds: (D?.rounds ?? 0) + (A?.rounds ?? 0) };
}
