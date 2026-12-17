// Reproduces the methodology figures quoted in the README and write-up from the published aggregates.
// Usage: node tools/stats.ts [aggDir]   (default: public/agg)
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { insightFor } from '../src/insights.ts';
import type { TeamIndex, TeamMapFile, MapInfo, Side } from '../src/types.ts';

const dir = resolve(process.argv[2] ?? join(import.meta.dirname, '../public/agg'));
const read = <T>(f: string): T => JSON.parse(readFileSync(join(dir, f), 'utf8'));
const teams = read<TeamIndex[]>('teams.json'), maps = read<Record<string, MapInfo>>('maps.json');
let spots = 0, both = 0, same = 0, held = 0, views = 0, standOut = 0;
const circuits: Record<string, number> = {};
for (const t of teams) for (const m of Object.keys(t.maps)) {
  const f = read<TeamMapFile>(`${t.id}/${m}.json`);
  for (const [side, S] of Object.entries(f.sides) as [Side, NonNullable<TeamMapFile['sides'][Side]>][]) {
    views++; circuits[S.circuit ?? 'all'] = (circuits[S.circuit ?? 'all'] ?? 0) + 1;
    const L = S.layers.ghost; if (!L) continue;
    let any = false;
    for (const h of L.hotspots) {
      if (h.league && h.cv !== undefined) { spots++; same += h.rounds / h.of / h.league; held += h.cv / h.league; if (h.rep) both++; }
      const i = insightFor('ghost', h, t.name, side, maps[m], undefined, { sideWin: S.won / S.rounds, live: L.live, circuit: S.circuit });
      if (i.strength === 'strong' || i.strength === 'medium') any = true;
    }
    if (any) standOut++;
  }
}
const f2 = (v: number) => v.toFixed(2);
console.log(`positional spots: ${spots}; mean lift same data ${f2(same / spots)} -> other matches ${f2(held / spots)}; found by both halves ${Math.round((100 * both) / spots)}%`);
console.log(`views with a stand-out positional habit: ${standOut} of ${views}; compared within circuit: ${JSON.stringify(circuits)}`);
