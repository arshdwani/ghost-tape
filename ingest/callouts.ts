// Fetch map callouts (names + world positions) and the minimap transform from the public valorant-api.com
// metadata. Only names, coordinates and numbers are stored, no Riot images.
// Usage: node ingest/callouts.ts  -> public/maps-meta.json
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const res = await fetch('https://valorant-api.com/v1/maps');
if (!res.ok) throw new Error(`valorant-api: ${res.status}`);
const { data } = (await res.json()) as { data: any[] };
const out: Record<string, any> = {};
for (const m of data) {
  if (!m.callouts?.length || m.xMultiplier == null) continue;
  const key = String(m.displayName).toLowerCase();
  out[key] = {
    name: m.displayName,
    // In-game minimap uv (0..1): u = y * xMultiplier + xScalarToAdd, v = x * yMultiplier + yScalarToAdd
    xMultiplier: m.xMultiplier, yMultiplier: m.yMultiplier, xScalarToAdd: m.xScalarToAdd, yScalarToAdd: m.yScalarToAdd,
    callouts: m.callouts.map((c: any) => ({ name: `${c.superRegionName} ${c.regionName}`.replace(/^Mid Mid\b/, 'Mid').trim(), region: c.regionName, superRegion: c.superRegionName, x: Math.round(c.location.x), y: Math.round(c.location.y) })),
  };
}
writeFileSync(resolve(import.meta.dirname, '../public/maps-meta.json'), JSON.stringify(out, null, 1));
console.log(`maps with callouts: ${Object.keys(out).join(', ')}`);
