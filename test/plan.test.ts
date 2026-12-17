import { describe, it, expect } from 'vitest';
import { lightSite, confirmedHabits, gamePlan } from '../src/plan.ts';
import { NBINS } from '../src/insights.ts';
import type { MapInfo, SideAgg, Hotspot, TeamMapFile, SiteHits } from '../src/types.ts';

const map: MapInfo = { bounds: { minX: 0, minY: 0, maxX: 6400, maxY: 6400 }, outlineN: 10, outline: [], rounds: 0,
  sites: [{ x: 1000, y: 3200, plants: 10, label: 'A' }, { x: 5400, y: 3200, plants: 10, label: 'B' }] };
const hot = (o: Partial<Hotspot>): Hotspot => ({ c: 0, x: 1000, y: 3200, r: 3, rounds: 30, of: 100, byBin: new Array(NBINS).fill(0), masks: [[1, 30]], won: 15, players: { p: 30 }, league: 0.1, cv: 0.28, rep: true, ...o });
const side = (hs: Hotspot[], extra: Partial<SideAgg> = {}): SideAgg => ({
  rounds: 100, won: 50, comps: [], op: { rounds: 0, holders: [], byPlayer: {} },
  layers: { contact: { grids: [], binRounds: [], hotspots: hs } }, ...extra,
});

describe('light site', () => {
  it('names a site held well below the league early, and only then', () => {
    const hold = [{}, { A: [10, 100, 0.3], B: [30, 100, 0.3] }, { A: [12, 100, 0.3], B: [28, 100, 0.3] }] as Record<string, [number, number, number]>[];
    expect(lightSite(hold, [1, 2])).toMatchObject({ site: 'A' });
    expect(lightSite(hold, [1, 2])!.team).toBeCloseTo(0.11);
    const even = [{}, { A: [28, 100, 0.3], B: [30, 100, 0.3] }] as Record<string, [number, number, number]>[];
    expect(lightSite(even, [1])).toBeNull();
    expect(lightSite(undefined, [1])).toBeNull();
  });

  it('skips a site with a league share of 0 instead of dividing by it', () => {
    const hold = [{}, { A: [0, 100, 0], B: [10, 100, 0.3] }] as Record<string, [number, number, number]>[];
    expect(lightSite(hold, [1])).toMatchObject({ site: 'B' });
    const none = [{}, { A: [0, 100, 0] }] as Record<string, [number, number, number]>[];
    expect(lightSite(none, [1])).toBeNull();
  });

  it('names nothing with fewer than 20 live rounds, even summed over windows', () => {
    const few = [{}, { A: [0, 19, 0.3] }] as Record<string, [number, number, number]>[];
    expect(lightSite(few, [1])).toBeNull();
    expect(lightSite([{}, { A: [0, 20, 0.3] }], [1])).toMatchObject({ site: 'A' });
    // The same 8 live rounds seen in three windows are still 8 rounds, not 24.
    const repeated = [{}, { A: [0, 8, 0.3] }, { A: [0, 8, 0.3] }, { A: [0, 8, 0.3] }] as Record<string, [number, number, number]>[];
    expect(lightSite(repeated, [1, 2, 3])).toBeNull();
  });
});

describe('confirmed habits', () => {
  it('keeps replicated medium or strong habits, one per spot, best first', () => {
    const S = side([
      hot({ c: 1, cv: 0.2 }),                                  // 2.0x
      hot({ c: 2, x: 1100, cv: 0.35 }),                        // 3.5x but same spot as the first: one card
      hot({ c: 3, x: 5400, cv: 0.25 }),                        // 2.5x elsewhere
      hot({ c: 4, x: 3200, y: 6000, rep: false, cv: undefined }), // never replicated: dropped
    ]);
    const hs = confirmedHabits(S, 'X', 'attacker', map, undefined, ['contact']);
    expect(hs.map((i) => i.hotspot.c)).toEqual([2, 3]);
  });
});

describe('game plan', () => {
  it('builds both sides with site hits and skips tiny eco samples', () => {
    const hits = (planted: number): SiteHits => ({ rounds: 20, won: 10, planted, sites: planted ? { A: { n: planted, won: 1, t: 40, t25: 30, t75: 50 } } : ({} as SiteHits['sites']) });
    const A = side([hot({})], { siteHits: { all: hits(10), pistol: hits(6), eco: hits(2), force: hits(0), full: hits(10) } });
    const file: TeamMapFile = { team: 'X', map: 'ascent', sides: { attacker: A, defender: side([hot({})]) } };
    const p = gamePlan(file, map);
    expect(p.sections.map((s) => s.title)).toEqual(['When you attack (X defends)', 'When you defend (X attacks)']);
    const tags = p.sections[1].lines.map((l) => l.tag);
    expect(tags).toContain('Full buy');
    expect(tags).toContain('Pistol');
    expect(tags).not.toContain('Eco');
    expect(p.sections[0].lines[0].tag).toBe('Hit');
  });

  it('builds only the attacker section from an attacker-only file', () => {
    const file: TeamMapFile = { team: 'X', map: 'ascent', sides: { attacker: side([hot({})]) } };
    const p = gamePlan(file, map);
    expect(p.sections.map((s) => s.side)).toEqual(['attacker']);
    expect(p.sections[0].title).toBe('When you defend (X attacks)');
    expect(p.rounds).toBe(100);
  });

  it('builds only the defender section from a defender-only file, with or without a light site', () => {
    const ghost = (siteHold: Record<string, [number, number, number]>[]) => side([], { layers: { ghost: { grids: [], binRounds: [], hotspots: [], siteHold } } });
    const light = gamePlan({ team: 'X', map: 'ascent', sides: { defender: ghost([{}, { A: [5, 40, 0.5], B: [20, 40, 0.5] }]) } }, map);
    expect(light.sections.map((s) => s.side)).toEqual(['defender']);
    expect(light.sections[0].title).toBe('When you attack (X defends)');
    expect(light.sections[0].lines[0]).toMatchObject({ tag: 'Hit', sub: 'Hit A before their rotation arrives.' });
    expect(light.rounds).toBe(100);
    // Too few live rounds: the plan says no site is clearly light rather than naming one.
    const thin = gamePlan({ team: 'X', map: 'ascent', sides: { defender: ghost([{}, { A: [0, 7, 0.5] }, { A: [0, 7, 0.5] }, { A: [0, 7, 0.5] }]) } }, map);
    expect(thin.sections[0].lines[0].text).toMatch(/^No site is clearly light/);
  });
});

describe('game plan for the next match', () => {
  it('drops habits carried by a player who left the lineup', () => {
    const S = side([hot({ c: 1, players: { gone: 25, p: 5 } }), hot({ c: 2, x: 5400, players: { stays: 30 } })]);
    const hs = confirmedHabits(S, 'X', 'attacker', map, undefined, ['contact'], 3, ['stays', 'p']);
    expect(hs.map((i) => i.hotspot.c)).toEqual([2]);
    // Without a known lineup, nothing is dropped.
    expect(confirmedHabits(S, 'X', 'attacker', map, undefined, ['contact']).length).toBe(2);
  });

  it('names a post-plant weakness only when that site is below the league, against the same circuit', () => {
    const hits = (won: number): SiteHits => ({ rounds: 40, won: 20, planted: 20, sites: { A: { n: 10, won, t: 40, t25: 30, t75: 50 }, B: { n: 10, won: 9, t: 40, t25: 30, t75: 50 } } });
    const lg = (won: number) => ({ attacker: { all: hits(5) } as any, defender: { all: { rounds: 400, won: 200, planted: 200, sites: { A: { n: 100, won, t: 40, t25: 30, t75: 50 }, B: { n: 100, won: 50, t: 40, t25: 30, t75: 50 } } } } as any });
    const D = side([], { circuit: 'vct', siteHits: { all: hits(6) } as any });
    const file: TeamMapFile = { team: 'X', map: 'ascent', sides: { defender: D } };
    const post = (m: MapInfo) => gamePlan(file, m).sections[0].lines.filter((l) => l.tag === 'Post-plant');
    // All teams: A holds 50% → 60% is above it: no line. VCT only: 70% → 60% is below it: named.
    const m = { ...map, siteHits: lg(50), siteHitsByCircuit: { vct: lg(70), gc: lg(50) } };
    expect(post(m)).toHaveLength(1);
    expect(post(m)[0].text).toContain('weakest site');
    expect(post({ ...map, siteHits: lg(50) })).toHaveLength(0);
  });
});
