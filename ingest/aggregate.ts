// Ghost Tape aggregate: local event cache -> public-safe aggregates in app/public/agg/.
// Output holds only counts (distinct-round presence per grid cell and time window, hotspots with evidence),
// never raw events. Usage: node ingest/aggregate.ts
import { createReadStream, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join, resolve } from 'node:path';
import type { EventRec, RoundRec, TrackRec } from './tracker.ts';
import { OUTLINE, NBINS, BUYS, binOf, squareBounds, cellOf, hotspots, discCells, Bits, buyType, siteHits, crossFit, liveIn, currentRoster, circuitOf, type Circuit, type Bounds, type Buy } from './core.ts';

const CACHE = resolve(import.meta.dirname, '../data-cache');
const OUT = resolve(import.meta.dirname, '../public/agg');
const MIN_TEAM_ROUNDS = 12;     // per team, map and side
const OP_WEAPONS = new Set(['operator']);
// Placeable / trap-style utility first (the brief's priority), then recon, smokes, stalls, flashes.
export const PLACEABLE = new Set(['trapwire', 'cyber-cage', 'spycam', 'alarmbot', 'nanoswarm', 'turret', 'lockdown', 'trademark', 'rendezvous', 'barrier-mesh', 'sonic-sensor', 'gravnet', 'arc-rose', 'razorvine', 'steel-garden', 'shear', 'barrier-orb']);

// What each map layer counts. A death is grouped under the victim's team.
const LAYERS: Record<string, (p: P) => boolean> = {
  contact: (p) => p.kind === 'dmg' || p.kind === 'kill',
  death: (p) => p.kind === 'death',
  opening: (p) => !!p.fk && (p.kind === 'kill' || p.kind === 'death'),
  utility: (p) => p.kind === 'cast' && PLACEABLE.has(p.w),
  op: (p) => (p.kind === 'dmg' || p.kind === 'kill') && OP_WEAPONS.has(p.w),
};

async function* ndjson<T>(file: string): AsyncGenerator<T> {
  const rl = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const l of rl) if (l) yield JSON.parse(l) as T;
}

// ---- rounds ----
const rounds: RoundRec[] = [];
const roundIdx = new Map<string, number>();
for await (const r of ndjson<RoundRec>(join(CACHE, 'rounds.ndjson'))) {
  const k = `${r.gid}|${r.r}`;
  if (roundIdx.has(k)) continue;
  roundIdx.set(k, rounds.length); rounds.push(r);
}
console.log(`rounds: ${rounds.length}`);
/** The start time of a game (its earliest round), for ordering a team's games by date. */
const gameStart = new Map<string, string>();
for (const r of rounds) { const s = gameStart.get(r.gid); if (!s || r.start < s) gameStart.set(r.gid, r.start); }
function firstStart(gid: string): string { return gameStart.get(gid) ?? ''; }

// ---- events, grouped ----
type P = { x: number; y: number; t: number; kind: EventRec['kind']; w: string; pid: string; agent: string; round: number; fk?: 1 };
const byMapXY = new Map<string, { xs: number[]; ys: number[] }>();
const groups = new Map<string, P[]>(); // team|map|side
let nEv = 0;
for await (const e of ndjson<EventRec>(join(CACHE, 'events.ndjson'))) {
  const ri = roundIdx.get(`${e.gid}|${e.r}`);
  if (ri === undefined) continue;
  let m = byMapXY.get(e.map); if (!m) byMapXY.set(e.map, (m = { xs: [], ys: [] }));
  m.xs.push(e.x); m.ys.push(e.y);
  const k = `${e.team}|${e.map}|${e.side}`;
  let g = groups.get(k); if (!g) groups.set(k, (g = []));
  g.push({ x: e.x, y: e.y, t: e.t, kind: e.kind, w: e.w, pid: e.pid, agent: e.agent, round: ri, ...(e.fk ? { fk: 1 as const } : {}) });
  nEv++;
}
console.log(`events: ${nEv}, groups: ${groups.size}`);

// Site letters: the nearest "Site" callout (valorant-api metadata), else the k-means cluster order.
const META_FILE = resolve(import.meta.dirname, '../public/maps-meta.json');
const meta: Record<string, { callouts: { region: string; superRegion: string; x: number; y: number }[] }> = existsSync(META_FILE) ? JSON.parse(readFileSync(META_FILE, 'utf8')) : {};
function siteOf(map: string, x: number, y: number): string {
  const cs = (meta[map]?.callouts ?? []).filter((c) => c.region === 'Site');
  if (!cs.length) return '?';
  return cs.map((c) => ({ c, d: Math.hypot(c.x - x, c.y - y) })).sort((a, z) => a.d - z.d)[0].c.superRegion;
}
/** One row per team-round for site hits: buy type, result, and the plant (by them on attack, against them on defense). */
const siteRow = (ri: number, teamId: string) => {
  const r = rounds[ri], t = r.teams.find((x) => x.id === teamId)!;
  return { buy: buyType(r.r, t.players.map((p) => p.primary)), won: t.won, ...(r.plant ? { site: siteOf(r.map, r.plant.x, r.plant.y), t: r.plant.t } : {}) };
};
const byBuy = (rows: ReturnType<typeof siteRow>[]) =>
  Object.fromEntries([['all', siteHits(rows)], ...BUYS.map((b: Buy) => [b, siteHits(rows.filter((r) => r.buy === b))])]);

// ---- position tracks: the ghost layer (where a team's players are, per time window) ----
// Stored flat per team|map|side: [round, t*10, x, y, playerIndex, ...] to keep millions of samples cheap.
const ghostGroups = new Map<string, number[]>();
const pidList: string[] = []; const pidIdx = new Map<string, number>();
const TRACKS = join(CACHE, 'tracks.ndjson');
let nSamples = 0;
if (existsSync(TRACKS)) for await (const tr of ndjson<TrackRec>(TRACKS)) {
  const ri = roundIdx.get(`${tr.gid}|${tr.r}`); if (ri === undefined) continue;
  const R = rounds[ri];
  for (const [pid, flat] of Object.entries(tr.p)) {
    const team = R.teams.find((t) => t.players.some((p) => p.pid === pid)); if (!team) continue;
    const k = `${team.id}|${R.map}|${team.side}`;
    let g = ghostGroups.get(k); if (!g) ghostGroups.set(k, (g = []));
    let pi = pidIdx.get(pid); if (pi === undefined) { pi = pidList.length; pidIdx.set(pid, pi); pidList.push(pid); }
    for (let i = 0; i < flat.length; i += 3) { g.push(ri, flat[i], flat[i + 1], flat[i + 2], pi); nSamples++; }
  }
}
console.log(`position samples: ${nSamples}`);
const plantOf = (ri: number) => rounds[ri].plant?.t;

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

// ---- maps: bounds, outline from the position cloud, site centres from plants ----
const mapsOut: Record<string, any> = {};
const bounds = new Map<string, Bounds>();
for (const [map, { xs, ys }] of byMapXY) {
  const b = squareBounds(xs, ys);
  bounds.set(map, b);
  const occ = new Map<number, number>();
  for (let i = 0; i < xs.length; i++) { const c = cellOf(xs[i], ys[i], b, OUTLINE); if (c >= 0) occ.set(c, (occ.get(c) ?? 0) + 1); }
  // Keep cells seen at least 3 times, so stray positions do not paint walls.
  const cells = [...occ].filter(([, v]) => v >= 3).map(([c, v]) => [c, Math.min(255, Math.round(Math.log2(1 + v) * 16))]);
  const plants = rounds.filter((r) => r.map === map && r.plant).map((r) => r.plant!);
  const sites = kmeansSites(plants.map((p) => [p.x, p.y]), map === 'haven' || map === 'lotus' ? 3 : 2);
  for (const st of sites) st.label = siteOf(map, st.x, st.y) === '?' ? '' : siteOf(map, st.x, st.y);
  // League site hits on this map (every team), by side and buy: the baseline for a team's site split.
  const mr: number[] = []; rounds.forEach((r, ri) => { if (r.map === map) mr.push(ri); });
  const leagueOf = (ris: number[]) => Object.fromEntries((['attacker', 'defender'] as const).map((side) => [side, byBuy(ris.map((ri) => siteRow(ri, rounds[ri].teams.find((t) => t.side === side)!.id)))]));
  // Per circuit too: a VCT team's split is compared with VCT teams, a Game Changers team's with Game Changers teams.
  const byCircuit = Object.fromEntries((['vct', 'gc'] as const).map((c) => [c, mr.filter((ri) => circuitOf(rounds[ri].event) === c)]).filter(([, ris]) => (ris as number[]).length).map(([c, ris]) => [c, leagueOf(ris as number[])]));
  mapsOut[map] = { bounds: b, outlineN: OUTLINE, outline: cells, rounds: mr.length, sites, siteHits: leagueOf(mr), siteHitsByCircuit: byCircuit };
}
writeFileSync(join(OUT, 'maps.json'), JSON.stringify(mapsOut));

// ---- teams ----
type TeamInfo = { id: string; name: string; maps: Record<string, { attacker: number; defender: number; games: Set<string>; first: string; last: string; events: Set<string> }>; players: Map<string, { name: string; agents: Record<string, number>; rounds: number }> };
const teams = new Map<string, TeamInfo>();
const sideRounds = new Map<string, number[]>(); // team|map|side -> round indices
rounds.forEach((r, ri) => {
  for (const t of r.teams) {
    let T = teams.get(t.id); if (!T) teams.set(t.id, (T = { id: t.id, name: t.name, maps: {}, players: new Map() }));
    T.name = t.name.replace(/\s*\(\d+\)$/, ''); // GRID disambiguates some names as "MIBR (1)"
    const m = (T.maps[r.map] ??= { attacker: 0, defender: 0, games: new Set(), first: r.start, last: r.start, events: new Set() });
    m[t.side]++; m.games.add(r.gid); m.events.add(r.event);
    if (r.start < m.first) m.first = r.start; if (r.start > m.last) m.last = r.start;
    for (const p of t.players) {
      let pl = T.players.get(p.pid); if (!pl) T.players.set(p.pid, (pl = { name: p.name, agents: {}, rounds: 0 }));
      pl.name = p.name; pl.rounds++; pl.agents[p.agent] = (pl.agents[p.agent] ?? 0) + 1;
    }
    const k = `${t.id}|${r.map}|${t.side}`;
    let a = sideRounds.get(k); if (!a) sideRounds.set(k, (a = [])); a.push(ri);
  }
});

// ---- league baseline ----
// For every map, side and layer: which rounds (as a bitset over that map's rounds) had an event in each grid cell.
// A team's hotspot is then compared with every OTHER team on the same map and side: "is this a team habit, or does
// everyone do it here?" Each round has exactly one team per side, so a round index identifies the team-side instance.
const mapRounds = new Map<string, number[]>();
const localIdx = new Int32Array(rounds.length);
rounds.forEach((r, ri) => { let a = mapRounds.get(r.map); if (!a) mapRounds.set(r.map, (a = [])); localIdx[ri] = a.length; a.push(ri); });
const cellBits = new Map<string, Map<number, Bits>>();   // map|side|layer (or map|side|ability:<id>) -> cell -> rounds
const maskBits = new Map<string, Bits>();                // map|side|team:<id> or map|side|agent:<id> -> rounds
const bitsFor = (m: Map<string, Bits>, k: string, map: string) => { let b = m.get(k); if (!b) m.set(k, (b = new Bits(mapRounds.get(map)!.length))); return b; };
rounds.forEach((r, ri) => {
  for (const t of r.teams) {
    bitsFor(maskBits, `${r.map}|${t.side}|team:${t.id}`, r.map).set(localIdx[ri]);
    for (const p of t.players) bitsFor(maskBits, `${r.map}|${t.side}|agent:${p.agent}`, r.map).set(localIdx[ri]);
  }
  bitsFor(maskBits, `${r.map}|circuit:${circuitOf(r.event)}`, r.map).set(localIdx[ri]);
});
/** Intersection of optional masks (undefined = no restriction). */
const both = (a?: Bits, z?: Bits) => (a && z ? a.copy().and(z) : a ?? z);
for (const [k, pts] of groups) {
  const [, map, side] = k.split('|'); const b = bounds.get(map); if (!b) continue;
  for (const [layer, f] of Object.entries(LAYERS)) {
    const key = `${map}|${side}|${layer}`;
    let cm = cellBits.get(key); if (!cm) cellBits.set(key, (cm = new Map()));
    for (const p of pts) {
      if (!f(p)) continue;
      const c = cellOf(p.x, p.y, b); if (c < 0) continue;
      let bs = cm.get(c); if (!bs) cm.set(c, (bs = new Bits(mapRounds.get(map)!.length))); bs.set(localIdx[p.round]);
      if (layer === 'utility') {
        const ak = `${map}|${side}|ability:${p.w}`;
        let am = cellBits.get(ak); if (!am) cellBits.set(ak, (am = new Map()));
        let ab = am.get(c); if (!ab) am.set(c, (ab = new Bits(mapRounds.get(map)!.length))); ab.set(localIdx[p.round]);
      }
    }
  }
}
/** Share of other teams' rounds (optionally only rounds where `within` holds, e.g. the same circuit) with an event inside the disc. */
function leagueRate(key: string, c: number, r: number, map: string, exclude: Bits, within?: Bits): number {
  const cm = cellBits.get(key); const N = mapRounds.get(map)!.length;
  const u = new Bits(N);
  if (cm) for (const d of discCells(c, r)) { const bs = cm.get(d); if (bs) u.or(bs); }
  const denom = within ? within.count(undefined, exclude) : N - exclude.count();
  return denom > 0 ? u.count(within, exclude) / denom : 0;
}
// Ghost league: per time bin, which rounds had a player of the team on that side in each cell.
for (const [k, g] of ghostGroups) {
  const [, map, side] = k.split('|'); const b = bounds.get(map); if (!b) continue;
  for (let i = 0; i < g.length; i += 5) {
    const ri = g[i], c = cellOf(g[i + 2], g[i + 3], b); if (c < 0) continue;
    const key = `${map}|${side}|ghost:${binOf(g[i + 1] / 10, plantOf(ri))}`;
    let cm = cellBits.get(key); if (!cm) cellBits.set(key, (cm = new Map()));
    let bs = cm.get(c); if (!bs) cm.set(c, (bs = new Bits(mapRounds.get(map)!.length))); bs.set(localIdx[ri]);
  }
}
// Rounds live at the start of each window, per map: the fair denominator for window-specific (ghost) habits.
const liveMask = new Map<string, Bits>();
rounds.forEach((r, ri) => { for (let bin = 0; bin < NBINS; bin++) if (liveIn(bin, r.dur, r.plant?.t)) bitsFor(liveMask, `${r.map}|${bin}`, r.map).set(localIdx[ri]); });
console.log('league baseline ready');

// Current lineup per team: the latest game's five players; games with 4+ of them count as "current roster".
const teamGames = new Map<string, Map<string, { gid: string; start: string; pids: string[] }>>();
for (const r of rounds) for (const t of r.teams) {
  let gm = teamGames.get(t.id); if (!gm) teamGames.set(t.id, (gm = new Map()));
  const g = gm.get(r.gid);
  if (!g) gm.set(r.gid, { gid: r.gid, start: r.start, pids: t.players.map((p) => p.pid) });
  else if (r.start < g.start) g.start = r.start;
}

const index: any[] = [];
let rosterFiles = 0;
for (const T of teams.values()) {
  const maps: Record<string, any> = {};
  const roster = currentRoster([...(teamGames.get(T.id)?.values() ?? [])]);
  for (const [map, m] of Object.entries(T.maps)) {
    if (m.attacker < MIN_TEAM_ROUNDS && m.defender < MIN_TEAM_ROUNDS) continue;
    const b = bounds.get(map); if (!b) continue;
    const file: Record<string, any> = { team: T.name, map, sides: {} };
    for (const side of ['attacker', 'defender'] as const) {
      const ris = sideRounds.get(`${T.id}|${map}|${side}`) ?? [];
      if (ris.length < MIN_TEAM_ROUNDS) continue;
      file.sides[side] = sideAggregate(groups.get(`${T.id}|${map}|${side}`) ?? [], ris, T, b, map, side);
    }
    if (!Object.keys(file.sides).length) continue;
    mkdirSync(join(OUT, T.id), { recursive: true });
    writeFileSync(join(OUT, T.id, `${map}.json`), JSON.stringify(file));
    maps[map] = { attacker: m.attacker, defender: m.defender, games: m.games.size, first: m.first.slice(0, 10), last: m.last.slice(0, 10), events: [...m.events] };
    // The same file restricted to the current lineup's games, when that is a real subset with enough rounds.
    if (roster) {
      const rf: Record<string, any> = { team: T.name, map, sides: {} }, info: Record<string, any> = { games: 0, attacker: 0, defender: 0 };
      for (const side of ['attacker', 'defender'] as const) {
        const ris = (sideRounds.get(`${T.id}|${map}|${side}`) ?? []).filter((ri) => roster.games.has(rounds[ri].gid));
        info[side] = ris.length;
        if (ris.length >= MIN_TEAM_ROUNDS) rf.sides[side] = sideAggregate(groups.get(`${T.id}|${map}|${side}`) ?? [], ris, T, b, map, side);
      }
      info.games = [...m.games].filter((g) => roster.games.has(g)).length;
      if (info.games < m.games.size && Object.keys(rf.sides).length) {
        const starts = [...m.games].filter((g) => roster.games.has(g)).map((g) => teamGames.get(T.id)!.get(g)!.start).sort();
        info.first = starts[0].slice(0, 10); info.last = starts[starts.length - 1].slice(0, 10);
        writeFileSync(join(OUT, T.id, `${map}.roster.json`), JSON.stringify(rf));
        maps[map].roster = info; rosterFiles++;
      } else if (info.games === m.games.size) maps[map].sameRoster = true;
      else maps[map].rosterGames = info.games;
    }
  }
  if (Object.keys(maps).length) index.push({ id: T.id, name: T.name, maps, ...(roster ? { roster: { names: roster.pids.map((p) => T.players.get(p)?.name ?? p), since: roster.since.slice(0, 10) } } : {}) });
}
index.sort((a, z) => a.name.localeCompare(z.name));
writeFileSync(join(OUT, 'teams.json'), JSON.stringify(index));
// Cloud9's opponents, most rounds faced first: one-click "scout the next opponent" chips in the app.
const withData = new Set(index.map((t) => t.id));
const c9: Record<string, { id: string; name: string; rounds: number }[]> = {};
for (const T of teams.values()) {
  if (!/^cloud9/i.test(T.name) || !withData.has(T.id)) continue;
  const faced = new Map<string, number>();
  for (const r of rounds) if (r.teams.some((t) => t.id === T.id)) for (const t of r.teams) if (t.id !== T.id) faced.set(t.id, (faced.get(t.id) ?? 0) + 1);
  c9[T.name] = [...faced].filter(([id]) => withData.has(id)).sort((a, z) => z[1] - a[1]).slice(0, 8).map(([id, n]) => ({ id, name: teams.get(id)!.name, rounds: n }));
}
writeFileSync(join(OUT, 'c9.json'), JSON.stringify(c9));
console.log(`roster files: ${rosterFiles}`);
console.log(`teams with data: ${index.length}; maps: ${Object.keys(mapsOut).join(', ')}`);

// ---- per team, map and side ----
function sideAggregate(pts: P[], ris: number[], T: TeamInfo, b: Bounds, map: string, side: 'attacker' | 'defender') {
  const wonRound = (ri: number) => !!rounds[ri].teams.find((t) => t.id === T.id)?.won;
  const teamMask = maskBits.get(`${map}|${side}|team:${T.id}`)!;
  const rset = new Set(ris);
  const plantT = new Map<number, number>();
  for (const ri of ris) { const p = rounds[ri].plant; if (p) plantT.set(ri, p.t); }
  const total = ris.length;
  // The league for this team: other teams in its own circuit. Game Changers is 83% of the rounds, so comparing a VCT
  // team with everyone would mostly compare it with Game Changers teams.
  const circ: Circuit = ris.filter((ri) => circuitOf(rounds[ri].event) === 'vct').length * 2 >= ris.length ? 'vct' : 'gc';
  const circMask = maskBits.get(`${map}|circuit:${circ}`);
  // Held-out halves by match: this team's games on this map alternate between the two halves in date order, so a
  // habit has to show up in matches it was not found in (rounds of one match never sit in both halves).
  const gidFold = new Map<string, number>();
  [...new Set(ris.map((ri) => rounds[ri].gid))].sort((a, z) => firstStart(a).localeCompare(firstStart(z))).forEach((g, i) => gidFold.set(g, i % 2));
  const fold = (ri: number) => gidFold.get(rounds[ri].gid) ?? 0;
  const name = (pid: string) => T.players.get(pid)?.name ?? pid;
  const asPts = (f: (p: P) => boolean, tag?: (p: P) => string) => pts.filter((p) => rset.has(p.round) && f(p)).map((p) => ({ c: cellOf(p.x, p.y, b), round: p.round, bin: binOf(p.t, plantT.get(p.round)), player: name(p.pid), w: p.w, agent: p.agent, ...(tag ? { tag: tag(p) } : {}) }));

  const out: Record<string, any> = { circuit: circ, rounds: total, won: ris.filter((ri) => rounds[ri].teams.find((t) => t.id === T.id)?.won).length, layers: {} };
  // Rounds this team played each agent on this side: the fair denominator for agent-specific habits.
  const agentRounds: Record<string, number> = {};
  for (const ri of ris) for (const p of rounds[ri].teams.find((x) => x.id === T.id)!.players) agentRounds[p.agent] = (agentRounds[p.agent] ?? 0) + 1;
  for (const [layer, f] of Object.entries(LAYERS)) {
    // Tags: the ability for utility; whether the team won or lost the duel for opening duels.
    const lp = asPts(f, layer === 'utility' ? (p) => p.w : layer === 'opening' ? (p) => (p.kind === 'kill' ? 'won' : 'lost') : undefined);
    // Sparse grid per bin: [cell, distinct rounds]
    const grids: [number, number][][] = Array.from({ length: NBINS }, () => []);
    const per = Array.from({ length: NBINS }, () => new Map<number, Set<number>>());
    for (const p of lp) { if (p.c < 0) continue; let s = per[p.bin].get(p.c); if (!s) per[p.bin].set(p.c, (s = new Set())); s.add(p.round); }
    per.forEach((m, i) => (grids[i] = [...m].map(([c, s]) => [c, s.size])));
    const binRounds = Array.from({ length: NBINS }, (_, i) => new Set(lp.filter((p) => p.bin === i).map((p) => p.round)).size);
    const abil: Record<string, number> = {};
    if (layer === 'utility') for (const p of lp) abil[p.w] = (abil[p.w] ?? 0) + 1;
    const hs = hotspots(lp, total, b, { max: 8, won: wonRound });
    crossFit(lp, hs, foldTotals(ris, fold), b, { max: 8, fold });
    for (const h of hs) h.league = round3(leagueRate(`${map}|${side}|${layer}`, h.c, h.r, map, teamMask, circMask));
    if (layer === 'utility') for (const h of hs) {
      // The agent behind the top ability here, and how many side rounds the team played that agent.
      const topTag = Object.entries(h.tags ?? {}).sort((a, z) => z[1] - a[1])[0]?.[0];
      const ag = lp.find((p) => p.tag === topTag)?.agent;
      if (ag) {
        h.agent = ag; h.agentRounds = agentRounds[ag] ?? 0;
        const agentMask = maskBits.get(`${map}|${side}|agent:${ag}`);
        if (agentMask && topTag) h.leagueAgent = round3(leagueRate(`${map}|${side}|ability:${topTag}`, h.c, h.r, map, teamMask, both(agentMask, circMask)));
      }
    }
    out.layers[layer] = { grids, binRounds, hotspots: hs, ...(layer === 'utility' ? { abilities: abil } : {}) };
  }
  // Ghost: presence of the team's players per time window. Hotspots are found per window (a spot held at 0–10s is a
  // different habit from the same spot at 60s), each compared with the league in that same window.
  {
    const g = ghostGroups.get(`${T.id}|${map}|${side}`) ?? [];
    const gp: { c: number; round: number; bin: number; player: string }[] = [];
    for (let i = 0; i < g.length; i += 5) { const ri = g[i]; if (!rset.has(ri)) continue; gp.push({ c: cellOf(g[i + 2], g[i + 3], b), round: ri, bin: binOf(g[i + 1] / 10, plantOf(ri)), player: name(pidList[g[i + 4]]) }); }
    const grids: [number, number][][] = Array.from({ length: NBINS }, () => []);
    const per = Array.from({ length: NBINS }, () => new Map<number, Set<number>>());
    for (const p of gp) { if (p.c < 0) continue; let st = per[p.bin].get(p.c); if (!st) per[p.bin].set(p.c, (st = new Set())); st.add(p.round); }
    per.forEach((m, i) => (grids[i] = [...m].map(([c, st]) => [c, st.size])));
    const binRounds = Array.from({ length: NBINS }, (_, i) => new Set(gp.filter((p) => p.bin === i).map((p) => p.round)).size);
    const hs = [];
    // Per window: denominators are the rounds still live at the window's start (team and league alike), and the
    // win-rate baseline is the team's win rate in those live rounds (being alive late predicts winning by itself).
    const live: [number, number][] = [];
    // Site hold per window: share of live rounds with a player near each site, against the league. Lets the game
    // plan name the site they leave light ("B is light early") instead of only where they are.
    const siteHold: Record<string, [number, number, number]>[] = [];
    const siteCells = (mapsOut[map]?.sites ?? []).filter((st: any) => st.label).map((st: any) => ({ label: st.label as string, c: cellOf(st.x, st.y, b) })).filter((x: any) => x.c >= 0);
    for (let bin = 0; bin < NBINS; bin++) {
      const lr = ris.filter((ri) => liveIn(bin, rounds[ri].dur, rounds[ri].plant?.t));
      const lset = new Set(lr);
      live.push([lr.length, lr.filter(wonRound).length]);
      const bp = gp.filter((p) => p.bin === bin && lset.has(p.round));
      siteHold.push({});
      if (lr.length < 5) continue;
      for (const st of siteCells) {
        const disc = new Set(discCells(st.c, 4));
        const n = new Set(bp.filter((p) => disc.has(p.c)).map((p) => p.round)).size;
        siteHold[bin][st.label] = [n, lr.length, round3(leagueRate(`${map}|${side}|ghost:${bin}`, st.c, 4, map, teamMask, both(liveMask.get(`${map}|${bin}`), circMask)))];
      }
      const found = hotspots(bp, lr.length, b, { max: 4, minRounds: 5, won: wonRound });
      crossFit(bp, found, foldTotals(lr, fold), b, { max: 4, minRounds: 5, fold });
      for (const h of found) {
        h.league = round3(leagueRate(`${map}|${side}|ghost:${bin}`, h.c, h.r, map, teamMask, both(liveMask.get(`${map}|${bin}`), circMask)));
        hs.push(h);
      }
    }
    if (gp.length) out.layers.ghost = { grids, binRounds, hotspots: hs, live, siteHold };
  }
  // Operator profiler: who holds it (from round-start loadouts) and where each holder fights from.
  const holders: Record<string, { rounds: number; played: number; agent: Record<string, number> }> = {};
  let opRounds = 0;
  for (const ri of ris) {
    const t = rounds[ri].teams.find((x) => x.id === T.id)!;
    let any = false;
    for (const p of t.players) {
      const h = (holders[p.name] ??= { rounds: 0, played: 0, agent: {} });
      h.played++;
      if (OP_WEAPONS.has(p.primary)) { h.rounds++; any = true; h.agent[p.agent] = (h.agent[p.agent] ?? 0) + 1; }
    }
    if (any) opRounds++;
  }
  const opHolders = Object.entries(holders).filter(([, h]) => h.rounds > 0).sort((a, z) => z[1].rounds - a[1].rounds).map(([n, h]) => ({ name: n, ...h }));
  const opByPlayer: Record<string, any> = {};
  for (const h of opHolders.slice(0, 3)) {
    const lp = asPts((p) => (p.kind === 'dmg' || p.kind === 'kill') && OP_WEAPONS.has(p.w) && name(p.pid) === h.name);
    opByPlayer[h.name] = hotspots(lp, h.rounds, b, { max: 5, minRounds: 2, won: wonRound });
  }
  out.op = { rounds: opRounds, holders: opHolders, byPlayer: opByPlayer };
  // Agent composition (most common five-agent comps)
  const comps: Record<string, number> = {};
  for (const ri of ris) { const t = rounds[ri].teams.find((x) => x.id === T.id)!; const k = t.players.map((p) => p.agent).sort().join(','); comps[k] = (comps[k] ?? 0) + 1; }
  out.siteHits = byBuy(ris.map((ri) => siteRow(ri, T.id)));
  out.comps = Object.entries(comps).sort((a, z) => z[1] - a[1]).slice(0, 3);
  return out;
}

function foldTotals(ris: number[], fold: (ri: number) => number): [number, number] { const one = ris.filter((r) => fold(r) === 1).length; return [ris.length - one, one]; }
function round3(v: number) { return Math.round(v * 1000) / 1000; }

// ---- k-means for site centres (deterministic init: farthest-point) ----
function kmeansSites(pts: number[][], k: number) {
  if (pts.length < k) return [];
  const cs: number[][] = [pts[0]];
  while (cs.length < k) {
    let best = pts[0], bd = -1;
    for (const p of pts) { const d = Math.min(...cs.map((c) => (c[0] - p[0]) ** 2 + (c[1] - p[1]) ** 2)); if (d > bd) { bd = d; best = p; } }
    cs.push(best);
  }
  let assign: number[] = [];
  for (let it = 0; it < 30; it++) {
    assign = pts.map((p) => { let bi = 0, bd = Infinity; cs.forEach((c, i) => { const d = (c[0] - p[0]) ** 2 + (c[1] - p[1]) ** 2; if (d < bd) { bd = d; bi = i; } }); return bi; });
    cs.forEach((c, i) => { const m = pts.filter((_, j) => assign[j] === i); if (m.length) { c[0] = m.reduce((a, p) => a + p[0], 0) / m.length; c[1] = m.reduce((a, p) => a + p[1], 0) / m.length; } });
  }
  return cs.map((c, i) => ({ x: Math.round(c[0]), y: Math.round(c[1]), plants: assign.filter((a) => a === i).length, label: '' }));
}
