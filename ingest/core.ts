// Pure aggregation core for Ghost Tape (unit-tested in test/core.test.ts).
// Everything here turns per-event records into counts; the output never holds a raw event.

export const GRID = 64;                       // density grid cells per axis
export const OUTLINE = 160;                   // outline grid cells per axis
export const BINS = [0, 10, 20, 30, 40, 50, 60, 75] as const; // round-clock windows (seconds); last is "75+"
export const POST_PLANT = BINS.length;        // extra bin index for "after the plant"
export const NBINS = BINS.length + 1;

export function binOf(t: number, plantT?: number): number {
  if (plantT !== undefined && t >= plantT) return POST_PLANT;
  for (let i = BINS.length - 1; i >= 0; i--) if (t >= BINS[i]) return i;
  return 0;
}
export function binLabel(b: number): string {
  if (b === POST_PLANT) return 'after plant';
  return b === BINS.length - 1 ? `${BINS[b]}s+` : `${BINS[b]}–${BINS[b + 1]}s`;
}

export interface Bounds { minX: number; minY: number; maxX: number; maxY: number }
export function squareBounds(xs: number[], ys: number[], pad = 0.08): Bounds {
  // Robust extent (1%–99% quantiles, padded) made square, so cells are square and maps are not stretched.
  // GRID parks some dead or spectating players far off the map (x ≈ -50,000); quantiles ignore them.
  const q = (a: number[], p: number) => { const s = [...a].sort((u, v) => u - v); return s[Math.min(s.length - 1, Math.max(0, Math.floor(p * (s.length - 1))))]; };
  const x0 = q(xs, 0.01), x1 = q(xs, 0.99), y0 = q(ys, 0.01), y1 = q(ys, 0.99);
  const size = Math.max(x1 - x0, y1 - y0) * (1 + 2 * pad);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  return { minX: cx - size / 2, maxX: cx + size / 2, minY: cy - size / 2, maxY: cy + size / 2 };
}
export function cellOf(x: number, y: number, b: Bounds, n = GRID): number {
  const i = Math.floor(((x - b.minX) / (b.maxX - b.minX)) * n);
  const j = Math.floor(((y - b.minY) / (b.maxY - b.minY)) * n);
  if (i < 0 || j < 0 || i >= n || j >= n) return -1;
  return j * n + i;
}
export function cellCenter(c: number, b: Bounds, n = GRID): [number, number] {
  const i = c % n, j = Math.floor(c / n);
  return [b.minX + ((i + 0.5) / n) * (b.maxX - b.minX), b.minY + ((j + 0.5) / n) * (b.maxY - b.minY)];
}

/** Distinct-round presence: for each cell, the number of distinct rounds with at least one event there. */
export function roundPresence(points: { c: number; round: number }[]): Map<number, number> {
  const seen = new Map<number, Set<number>>();
  for (const p of points) {
    if (p.c < 0) continue;
    let s = seen.get(p.c); if (!s) seen.set(p.c, (s = new Set()));
    s.add(p.round);
  }
  return new Map([...seen].map(([c, s]) => [c, s.size]));
}

export interface Hotspot {
  c: number; x: number; y: number; r: number; rounds: number; of: number; byBin: number[]; players: Record<string, number>;
  tags?: Record<string, number>;   // distinct rounds per tag inside the disc (ability id for utility)
  agent?: string; agentRounds?: number; // filled by the aggregator: the top agent here, and side rounds with that agent
  /** Histogram of per-round bin masks: [mask, rounds]. Bit b is set when the round has an event here in bin b.
   *  Lets the app count DISTINCT rounds in any time window exactly (a round can appear in several bins). */
  masks: [number, number][];
  won: number;                     // distinct rounds here that the team went on to win
  league?: number;                 // filled by the aggregator: share of other teams' rounds (same map and side) with this here
  leagueAgent?: number;            // utility: share of other teams' rounds on that agent with that ability here
  /** Held-out rate: the spot is found on one half of the rounds and measured on the other half (both ways, averaged).
   *  Undefined when the spot does not show up as a peak in either half (rep = false): it may be noise. */
  cv?: number; rep?: boolean;
}

/** Cells within `radius` cells of cell `c` (the hotspot disc). */
export function discCells(c: number, radius: number, n = GRID): number[] {
  const i0 = c % n, j0 = Math.floor(c / n), out: number[] = [];
  for (let dj = -radius; dj <= radius; dj++) for (let di = -radius; di <= radius; di++) {
    const i = i0 + di, j = j0 + dj;
    if (i >= 0 && j >= 0 && i < n && j < n && di * di + dj * dj <= radius * radius) out.push(j * n + i);
  }
  return out;
}

/** Distinct rounds with an event in any of the given bins. */
export function windowRounds(masks: [number, number][], bins: number[]): number {
  const want = bins.reduce((m, b) => m | (1 << b), 0);
  return masks.reduce((a, [m, k]) => a + (m & want ? k : 0), 0);
}

/**
 * Hotspots: greedy peak picking on a 3×3-smoothed round-presence grid. A hotspot is the disc of `radius` cells
 * around a peak; its evidence is the number of DISTINCT rounds with an event inside the disc (not the sum over cells).
 */
export function hotspots(
  pts: { c: number; round: number; bin: number; player: string; tag?: string }[],
  totalRounds: number, b: Bounds, opts: { radius?: number; max?: number; minRounds?: number; n?: number; won?: (round: number) => boolean } = {},
): Hotspot[] {
  const n = opts.n ?? GRID, radius = opts.radius ?? 3, max = opts.max ?? 6, minRounds = opts.minRounds ?? 3;
  const pres = roundPresence(pts);
  const smooth = new Map<number, number>();
  for (const [c, v] of pres) {
    const i = c % n, j = Math.floor(c / n);
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
      const ii = i + di, jj = j + dj; if (ii < 0 || jj < 0 || ii >= n || jj >= n) continue;
      const k = jj * n + ii; smooth.set(k, (smooth.get(k) ?? 0) + v);
    }
  }
  const order = [...smooth].sort((a, z) => z[1] - a[1] || a[0] - z[0]);
  const taken: number[] = [];
  const out: Hotspot[] = [];
  const near = (a: number, z: number, r: number) => { const dx = (a % n) - (z % n), dy = Math.floor(a / n) - Math.floor(z / n); return dx * dx + dy * dy <= r * r; };
  for (const [c] of order) {
    if (out.length >= max) break;
    if (taken.some((t) => near(t, c, radius * 2))) continue;
    const inside = pts.filter((p) => p.c >= 0 && near(p.c, c, radius));
    const rounds = new Set(inside.map((p) => p.round));
    if (rounds.size < minRounds) continue;
    const byBin = new Array(NBINS).fill(0);
    const binRounds = Array.from({ length: NBINS }, () => new Set<number>());
    for (const p of inside) binRounds[p.bin].add(p.round);
    binRounds.forEach((s, i) => (byBin[i] = s.size));
    const players: Record<string, number> = {};
    const pr = new Map<string, Set<number>>();
    for (const p of inside) { let s = pr.get(p.player); if (!s) pr.set(p.player, (s = new Set())); s.add(p.round); }
    for (const [k, s] of pr) players[k] = s.size;
    const rmask = new Map<number, number>();
    for (const p of inside) rmask.set(p.round, (rmask.get(p.round) ?? 0) | (1 << p.bin));
    const mh = new Map<number, number>();
    for (const m of rmask.values()) mh.set(m, (mh.get(m) ?? 0) + 1);
    const masks = [...mh].sort((a, z) => a[0] - z[0]);
    const won = opts.won ? [...rounds].filter(opts.won).length : 0;
    const tr = new Map<string, Set<number>>();
    for (const p of inside) if (p.tag) { let s = tr.get(p.tag); if (!s) tr.set(p.tag, (s = new Set())); s.add(p.round); }
    const [x, y] = cellCenter(c, b, n);
    out.push({ c, x, y, r: radius, rounds: rounds.size, of: totalRounds, byBin, players, masks, won, ...(tr.size ? { tags: Object.fromEntries([...tr].map(([k, s]) => [k, s.size])) } : {}) });
    taken.push(c);
  }
  return out;
}

/** Share of a hotspot's rounds with an event in the given bins, as a 0–1 fraction of its distinct rounds. */
export function windowShare(h: Pick<Hotspot, 'masks' | 'rounds'>, bins: number[]): number {
  return h.rounds ? windowRounds(h.masks, bins) / h.rounds : 0;
}

/** Fixed-size bitset over a map's rounds: the league baseline unions cells and counts rounds fast. */
export class Bits {
  readonly w: Uint32Array;
  constructor(n: number) { this.w = new Uint32Array((n + 31) >>> 5); }
  set(i: number) { this.w[i >>> 5] |= 1 << (i & 31); }
  or(o: Bits) { for (let k = 0; k < this.w.length; k++) this.w[k] |= o.w[k]; return this; }
  and(o: Bits) { for (let k = 0; k < this.w.length; k++) this.w[k] &= o.w[k]; return this; }
  copy() { const b = new Bits(this.w.length * 32); b.w.set(this.w); return b; }
  /** popcount(this & mask & ~not) */
  count(mask?: Bits, not?: Bits): number {
    let c = 0;
    for (let k = 0; k < this.w.length; k++) {
      let v = this.w[k]; if (mask) v &= mask.w[k]; if (not) v &= ~not.w[k];
      v -= (v >>> 1) & 0x55555555; v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
      c += Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
    }
    return c;
  }
}

/** Competition circuit of an event: Game Changers, or tier-1 VCT (VCT Americas and Masters). */
export type Circuit = 'vct' | 'gc';
export const circuitOf = (event: string): Circuit => (/game changers/i.test(event) ? 'gc' : 'vct');

// ---- economy and site hits ----
export type Buy = 'pistol' | 'eco' | 'force' | 'full';
export const BUYS: Buy[] = ['pistol', 'eco', 'force', 'full'];
const LIGHT = new Set(['', 'classic', 'shorty', 'frenzy', 'ghost', 'sheriff', 'bandit']);
const RIFLES = new Set(['vandal', 'phantom', 'guardian', 'operator', 'odin', 'ares', 'outlaw']);
/**
 * Buy type of one team in one round, from the primary weapons held when the buy phase ends.
 * Pistol: rounds 1 and 13 (the first round of each half). Eco: 4+ players on sidearms. Full: 4+ on rifles
 * (Vandal, Phantom, Guardian, Operator, Odin, Ares, Outlaw). Anything in between is a force or half buy.
 */
export function buyType(round: number, primaries: string[]): Buy {
  if (round === 1 || round === 13) return 'pistol';
  if (primaries.filter((p) => LIGHT.has(p)).length >= 4) return 'eco';
  if (primaries.filter((p) => RIFLES.has(p)).length >= 4) return 'full';
  return 'force';
}

/** Site hit summary over rounds: plants per site with median plant time and the team's win rate. */
export interface SiteHits { rounds: number; won: number; planted: number; sites: Record<string, { n: number; won: number; t: number; t25: number; t75: number }> }
export function siteHits(rs: { won: boolean; site?: string; t?: number }[]): SiteHits {
  const q = (a: number[], p: number) => a[Math.min(a.length - 1, Math.floor(p * a.length))];
  const by = new Map<string, { won: number; ts: number[] }>();
  for (const r of rs) if (r.site && r.t !== undefined) {
    let s = by.get(r.site); if (!s) by.set(r.site, (s = { won: 0, ts: [] }));
    s.ts.push(r.t); if (r.won) s.won++;
  }
  const sites: SiteHits['sites'] = {};
  for (const [k, s] of [...by].sort((a, z) => a[0].localeCompare(z[0]))) {
    const ts = s.ts.sort((a, z) => a - z);
    sites[k] = { n: ts.length, won: s.won, t: Math.round(q(ts, 0.5)), t25: Math.round(q(ts, 0.25)), t75: Math.round(q(ts, 0.75)) };
  }
  return { rounds: rs.length, won: rs.filter((r) => r.won).length, planted: rs.filter((r) => r.site).length, sites };
}

/**
 * Cross-fitting against the winner's curse. A hotspot picked as a peak of the team's own data overstates how often
 * the team really goes there. Split the rounds into two halves by match (`fold`: whole games alternate between the
 * halves, so no match sits in both); find peaks in each half; for each full-data hotspot, take the matching peak of a
 * half (within the hotspot radius) and measure THAT disc on the OTHER half. The mean of those held-out rates is `cv`;
 * `rep` says whether BOTH halves found the spot on their own.
 */
export function crossFit(
  pts: { c: number; round: number; bin: number; player: string; tag?: string }[], hs: Hotspot[], foldTotals: [number, number],
  b: Bounds, opts: { radius?: number; max?: number; minRounds?: number; n?: number; fold?: (round: number) => number } = {},
): void {
  const n = opts.n ?? GRID;
  const fold = opts.fold ?? ((r: number) => r % 2);
  const parts = [pts.filter((p) => fold(p.round) === 0), pts.filter((p) => fold(p.round) === 1)];
  const fo = { ...opts, max: (opts.max ?? 6) * 2, minRounds: Math.max(2, Math.ceil((opts.minRounds ?? 3) / 2)) };
  const peaks = parts.map((pp, i) => hotspots(pp, foldTotals[i], b, fo));
  const dist2 = (a: number, z: number) => ((a % n) - (z % n)) ** 2 + (Math.floor(a / n) - Math.floor(z / n)) ** 2;
  for (const h of hs) {
    const est: number[] = [];
    for (const i of [0, 1]) {
      const other = 1 - i;
      const pk = peaks[i].filter((q) => dist2(q.c, h.c) <= h.r * h.r).sort((a, z) => dist2(a.c, h.c) - dist2(z.c, h.c))[0];
      if (!pk || !foldTotals[other]) continue;
      const disc = new Set(discCells(pk.c, pk.r, n));
      est.push(new Set(parts[other].filter((p) => disc.has(p.c)).map((p) => p.round)).size / foldTotals[other]);
    }
    h.rep = est.length === 2;
    if (est.length) h.cv = Math.round((est.reduce((a, v) => a + v, 0) / est.length) * 1000) / 1000;
  }
}

/** Is a round still being played at the start of a window? Clock windows need the round alive and the spike not yet
 *  planted; the after-plant window needs a plant with time left after it. */
export function liveIn(bin: number, dur: number, plantT?: number): boolean {
  if (bin === POST_PLANT) return plantT !== undefined && dur > plantT;
  const start = BINS[bin];
  return dur > start && !(plantT !== undefined && plantT <= start);
}

/**
 * The current lineup: the five players of the team's latest game. A game counts as "current roster" when at least
 * `minOverlap` of its players are in that lineup (one stand-in still counts).
 */
export function currentRoster(games: { gid: string; start: string; pids: string[] }[], minOverlap = 4): { pids: string[]; games: Set<string>; since: string } | null {
  if (!games.length) return null;
  const sorted = [...games].sort((a, z) => (a.start < z.start ? -1 : a.start > z.start ? 1 : 0));
  const pids = [...new Set(sorted[sorted.length - 1].pids)];
  const set = new Set(pids), keep = new Set<string>();
  let since = sorted[sorted.length - 1].start;
  for (const g of sorted) if (g.pids.filter((p) => set.has(p)).length >= Math.min(minOverlap, pids.length)) { keep.add(g.gid); if (g.start < since) since = g.start; }
  return { pids, games: keep, since };
}
