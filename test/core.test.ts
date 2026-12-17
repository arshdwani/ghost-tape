import { describe, it, expect } from 'vitest';
import { binOf, POST_PLANT, cellOf, cellCenter, roundPresence, hotspots, windowShare, windowRounds, discCells, Bits, squareBounds, NBINS, buyType, siteHits, crossFit, liveIn, currentRoster, circuitOf } from '../ingest/core.ts';
import { parseCsv } from '../ingest/csv.ts';
import { GameTracker, primaryWeapon, type EventRec, type RoundRec, type TrackRec } from '../ingest/tracker.ts';

const B = { minX: 0, minY: 0, maxX: 640, maxY: 640 };

describe('round clock bins', () => {
  it('puts times in windows and post-plant overrides', () => {
    expect(binOf(0)).toBe(0);
    expect(binOf(9.9)).toBe(0);
    expect(binOf(10)).toBe(1);
    expect(binOf(130)).toBe(7);
    expect(binOf(50, 45)).toBe(POST_PLANT);
    expect(binOf(40, 45)).toBe(4);
  });
});

describe('grid', () => {
  it('maps points to cells and back', () => {
    const c = cellOf(15, 25, B);
    expect(c).toBe(2 * 64 + 1);
    expect(cellCenter(c, B)).toEqual([15, 25]);
    expect(cellOf(-1, 5, B)).toBe(-1);
    expect(cellOf(640, 5, B)).toBe(-1);
  });
  it('makes square bounds', () => {
    const b = squareBounds([0, 100, 50], [0, 10, 5], 0);
    expect(b.maxX - b.minX).toBeCloseTo(b.maxY - b.minY);
  });
});

describe('evidence counts distinct rounds, not events', () => {
  it('roundPresence dedupes events of one round in one cell', () => {
    const m = roundPresence([{ c: 5, round: 1 }, { c: 5, round: 1 }, { c: 5, round: 2 }, { c: -1, round: 3 }]);
    expect(m.get(5)).toBe(2);
    expect(m.has(-1)).toBe(false);
  });
  it('hotspot rounds are distinct rounds across the disc', () => {
    const c = cellOf(320, 320, B);
    const pts = [
      ...Array.from({ length: 10 }, (_, r) => ({ c, round: r, bin: 0, player: 'a' })),
      ...Array.from({ length: 10 }, (_, r) => ({ c: c + 1, round: r, bin: 1, player: 'a' })), // same rounds, next cell
      { c: c + 1, round: 99, bin: 2, player: 'b' },
    ];
    const [h] = hotspots(pts, 20, B, { won: (r) => r % 2 === 0 });
    expect(h.rounds).toBe(11);
    expect(h.of).toBe(20);
    expect(h.players).toEqual({ a: 10, b: 1 });
    expect(h.byBin.slice(0, 3)).toEqual([10, 10, 1]);
    expect(h.byBin.length).toBe(NBINS);
    // Rounds 0-9 appear in BOTH bins 0 and 1: the window share counts each round once (10/11, not 20/21).
    expect(windowShare(h, [0, 1])).toBeCloseTo(10 / 11);
    expect(windowShare(h, [0])).toBeCloseTo(10 / 11);
    expect(windowRounds(h.masks, [2])).toBe(1);
    expect(h.masks).toEqual([[0b11, 10], [0b100, 1]]);
    expect(h.won).toBe(5);
  });
  it('drops spots under the minimum sample and keeps spots apart', () => {
    const a = cellOf(100, 100, B), z = cellOf(500, 500, B);
    const pts = [
      ...Array.from({ length: 6 }, (_, r) => ({ c: a, round: r, bin: 0, player: 'p' })),
      ...Array.from({ length: 2 }, (_, r) => ({ c: z, round: r, bin: 0, player: 'p' })),
    ];
    const hs = hotspots(pts, 10, B, { minRounds: 3 });
    expect(hs).toHaveLength(1);
    expect(hs[0].rounds).toBe(6);
  });
});

describe('csv', () => {
  it('handles quotes, commas and newlines', () => {
    expect(parseCsv('a,b\n"x, y","he said ""hi"""\n1,2\n')).toEqual([{ a: 'x, y', b: 'he said "hi"' }, { a: '1', b: '2' }]);
  });
});

describe('tracker', () => {
  const full = (side1: string, side2: string) => ({
    games: [{ id: 'g1', map: { name: 'ascent' }, segments: [{ id: 'round-1', sequenceNumber: 1 }], teams: [
      { id: 'A', name: 'Alpha', side: side1, players: [{ id: '1', name: 'one', character: { id: 'jett' }, inventory: { items: [{ id: 'melee' }, { id: 'classic' }, { id: 'operator' }] } }] },
      { id: 'B', name: 'Bravo', side: side2, players: [{ id: '2', name: 'two', character: { id: 'cypher' }, inventory: { items: [{ id: 'melee' }, { id: 'ghost' }] } }] },
    ] }],
  });
  it('emits timed events and a round with its winner', () => {
    const ev: EventRec[] = [], rd: RoundRec[] = [];
    const tr = new GameTracker('s1', 'E', new Map([['cast1', { x: 7, y: 8, vx: 1, vy: 0, quality: 'ok' }]]), { onEvent: (e) => ev.push(e), onRound: (r) => rd.push(r) });
    const at = (s: number) => new Date(Date.UTC(2025, 0, 1, 0, 0, s)).toISOString();
    tr.envelope({ occurredAt: at(0), events: [{ type: 'round-ended-freezetime', includesFullState: true, seriesState: full('attacker', 'defender') }] });
    tr.envelope({ occurredAt: at(5), events: [{ id: 'cast1', type: 'player-used-ability', actor: { id: '2', state: { game: { position: { x: 1, y: 1 } } } }, target: { id: 'trapwire' } }] });
    tr.envelope({ occurredAt: at(12), events: [{ type: 'player-damaged-player', actor: { id: '1', state: { game: { position: { x: 3, y: 4 } } }, stateDelta: { game: { damageDealtSources: [{ source: { name: 'operator' } }] } } } }] });
    tr.envelope({ occurredAt: at(13), events: [{ type: 'player-damaged-player', actor: { id: '1', state: { game: { position: { x: 3, y: 4 } } }, stateDelta: { game: { damageDealtSources: [{ source: { name: 'operator' } }] } } } }] });
    tr.envelope({ occurredAt: at(14), events: [{ type: 'player-damaged-player', actor: { id: '2', state: { game: { position: { x: 9, y: 9 } } }, stateDelta: { game: { damageDealtSources: [{ source: { name: 'nanoswarm' } }] } } } }] });
    tr.envelope({ occurredAt: at(15), events: [{ type: 'player-killed-player', actor: { id: '1', state: { game: { position: { x: 3, y: 4 } } }, stateDelta: { game: { weaponKills: { operator: 1 } } } }, target: { id: '2', state: { game: { position: { x: 30, y: 40 } } } } }] });
    tr.envelope({ occurredAt: at(16), events: [{ type: 'team-won-round', actor: { id: 'A' } }, { type: 'game-ended-round' }] });
    expect(ev.map((e) => e.kind)).toEqual(['cast', 'dmg', 'kill', 'death']); // 2nd dmg within 2 s and ability damage dropped
    expect(ev[0]).toMatchObject({ t: 5, x: 7, y: 8, vx: 1, w: 'trapwire', side: 'defender', agent: 'cypher' });
    expect(ev[2]).toMatchObject({ t: 15, w: 'operator', fk: 1, team: 'A' });
    expect(ev[3]).toMatchObject({ pid: '2', x: 30, y: 40, team: 'B', fk: 1 });
    expect(rd).toHaveLength(1);
    expect(rd[0].teams.find((t) => t.id === 'A')).toMatchObject({ won: true, side: 'attacker' });
    expect(rd[0].teams[0].players[0].primary).toBe('operator');
    expect(rd[0].dur).toBe(16);
  });
  it('skips rounds without a winner', () => {
    const rd: RoundRec[] = [];
    const tr = new GameTracker('s', 'E', new Map(), { onEvent: () => {}, onRound: (r) => rd.push(r) });
    tr.envelope({ occurredAt: new Date(0).toISOString(), events: [{ type: 'round-ended-freezetime', includesFullState: true, seriesState: full('attacker', 'defender') }] });
    tr.envelope({ occurredAt: new Date(1000).toISOString(), events: [{ type: 'game-ended-round' }] });
    expect(rd).toHaveLength(0);
  });
  it('picks the primary weapon', () => {
    expect(primaryWeapon([{ id: 'melee' }, { id: 'sheriff' }, { id: 'spike' }])).toBe('sheriff');
    expect(primaryWeapon([{ id: 'melee' }, { id: 'classic' }, { id: 'vandal' }])).toBe('vandal');
  });
});

describe('bounds ignore off-map parking spots', () => {
  it('keeps the playable area', () => {
    const xs = [...Array.from({ length: 1000 }, (_, i) => i), -50000, -50000, -50000];
    const ys = [...Array.from({ length: 1000 }, (_, i) => i), 0, 0, 0];
    const b = squareBounds(xs, ys);
    expect(b.minX).toBeGreaterThan(-200);
    expect(b.maxX).toBeLessThan(1200);
  });
});

describe('league baseline helpers', () => {
  it('disc cells match the hotspot radius', () => {
    const d = discCells(5 * 64 + 5, 1);
    expect(d.sort((a, z) => a - z)).toEqual([4 * 64 + 5, 5 * 64 + 4, 5 * 64 + 5, 5 * 64 + 6, 6 * 64 + 5]);
    expect(discCells(0, 3).every((c) => c >= 0)).toBe(true);
  });
  it('bitsets union and count with mask and exclusion', () => {
    const a = new Bits(100), b = new Bits(100), team = new Bits(100), agent = new Bits(100);
    [1, 2, 40, 99].forEach((i) => a.set(i)); [2, 3, 64].forEach((i) => b.set(i));
    team.set(3); [1, 2, 3, 64, 70].forEach((i) => agent.set(i));
    const u = new Bits(100).or(a).or(b);
    expect(u.count()).toBe(6);
    expect(u.count(undefined, team)).toBe(5);
    expect(u.count(agent, team)).toBe(3); // 1, 2, 64
  });
});

describe('economy and site hits', () => {
  it('classifies buys from round-start primaries', () => {
    expect(buyType(1, ['vandal', 'vandal', 'vandal', 'vandal', 'vandal'])).toBe('pistol');
    expect(buyType(13, [])).toBe('pistol');
    expect(buyType(2, ['classic', 'ghost', 'sheriff', '', 'spectre'])).toBe('eco');
    expect(buyType(5, ['vandal', 'phantom', 'operator', 'guardian', 'spectre'])).toBe('full');
    expect(buyType(5, ['vandal', 'spectre', 'bulldog', 'marshal', 'ghost'])).toBe('force');
  });
  it('summarises plants per site with median timing and wins', () => {
    const h = siteHits([
      { won: true, site: 'B', t: 40 }, { won: false, site: 'B', t: 60 }, { won: true, site: 'B', t: 50 },
      { won: true, site: 'A', t: 20 }, { won: false },
    ]);
    expect(h).toMatchObject({ rounds: 5, won: 3, planted: 4 });
    expect(h.sites.B).toEqual({ n: 3, won: 2, t: 50, t25: 40, t75: 60 });
    expect(Object.keys(h.sites)).toEqual(['A', 'B']);
  });
});

describe('position tracks', () => {
  it('samples every live player at most once per TRACK_STEP seconds, from the snapshot on each event', () => {
    const snap = (ax: number, alive2 = true) => ({ games: [{ id: 'g1', map: { name: 'ascent' }, segments: [{ id: 'round-2', sequenceNumber: 2 }], teams: [
      { id: 'A', name: 'Alpha', side: 'attacker', players: [{ id: '1', name: 'one', character: { id: 'jett' }, loadoutValue: 3900, position: { x: ax, y: 0 }, alive: true }] },
      { id: 'B', name: 'Bravo', side: 'defender', players: [{ id: '2', name: 'two', character: { id: 'cypher' }, position: { x: 500, y: 500 }, alive: alive2 }] },
    ] }] });
    const tracks: TrackRec[] = [], rd: RoundRec[] = [];
    const tr = new GameTracker('s', 'E', new Map(), { onEvent: () => {}, onRound: (r) => rd.push(r), onTrack: (t) => tracks.push(t) });
    const at = (s: number) => new Date(Date.UTC(2025, 0, 1, 0, 0, s)).toISOString();
    tr.envelope({ occurredAt: at(0), events: [{ type: 'round-ended-freezetime', includesFullState: true, seriesState: snap(0) }] });
    tr.envelope({ occurredAt: at(1), events: [{ type: 'player-used-ability', seriesState: snap(10) }] });  // within 2 s: skipped
    tr.envelope({ occurredAt: at(3), events: [{ type: 'player-used-ability', seriesState: snap(30, false) }] }); // player 2 dead
    tr.envelope({ occurredAt: at(5), events: [{ type: 'team-won-round', actor: { id: 'A' } }, { type: 'game-ended-round' }] });
    expect(tracks).toHaveLength(1);
    expect(tracks[0]).toMatchObject({ gid: 'g1', r: 2 });
    expect(tracks[0].p['1']).toEqual([0, 0, 0, 30, 30, 0]);
    expect(tracks[0].p['2']).toEqual([0, 500, 500]);
    expect(rd[0].teams[0].players[0].lv).toBe(3900);
  });
});

describe('honest denominators and held-out rates', () => {
  it('counts a round as live in a window only if it is still on and unplanted', () => {
    expect(liveIn(0, 30)).toBe(true);
    expect(liveIn(3, 30)).toBe(false);           // round over at 30s: not live in 30–40s
    expect(liveIn(2, 60, 15)).toBe(false);       // planted at 15s: 20–30s belongs to "after plant"
    expect(liveIn(POST_PLANT, 60, 15)).toBe(true);
    expect(liveIn(POST_PLANT, 60)).toBe(false);
  });
  it('measures a spot found on one half on the other half', () => {
    const c = cellOf(320, 320, B), far = cellOf(100, 100, B);
    // Real habit at c in 16 of 20 rounds (both halves). Noise at far: 4 even rounds only.
    const pts = [
      ...Array.from({ length: 16 }, (_, r) => ({ c, round: r, bin: 0, player: 'a' })),
      ...[0, 2, 4, 6].map((r) => ({ c: far, round: r, bin: 0, player: 'b' })),
    ];
    const hs = hotspots(pts, 20, B, { minRounds: 3 });
    crossFit(pts, hs, [10, 10], B, { minRounds: 3 });
    const near = (h: { c: number }, z: number) => Math.abs((h.c % 64) - (z % 64)) <= 1 && Math.abs(Math.floor(h.c / 64) - Math.floor(z / 64)) <= 1;
    const real = hs.find((h) => near(h, c))!, noise = hs.find((h) => near(h, far))!;
    expect(real.rep).toBe(true);
    expect(real.cv).toBeCloseTo(0.8);
    // Noise only exists in the even half: found there, measured on the odd half, where it never happens.
    expect(noise.cv).toBe(0);
    expect(noise.rep).toBe(false); // one half found it, the other never did
  });
  it('holds out whole matches, so a habit from one match does not replicate', () => {
    const c = cellOf(320, 320, B);
    // 20 rounds in 4 matches of 5 (rounds 0-4 = match 0, ...). The spot happens in every round of match 0 only.
    const match = (r: number) => Math.floor(r / 5);
    const pts = [0, 1, 2, 3, 4].map((r) => ({ c, round: r, bin: 0, player: 'a' }));
    const byParity = hotspots(pts, 20, B, { minRounds: 2 });
    crossFit(pts, byParity, [10, 10], B, { minRounds: 2 });
    expect(byParity[0].rep).toBe(true); // odd/even rounds split one match across both halves: looks replicated
    const byMatch = hotspots(pts, 20, B, { minRounds: 2 });
    const fold = (r: number) => match(r) % 2;
    crossFit(pts, byMatch, [10, 10], B, { minRounds: 2, fold });
    expect(byMatch[0].rep).toBe(false); // match 0 sits in one half only: not a habit
    expect(byMatch[0].cv).toBe(0);
  });
});

describe('current roster', () => {
  it('takes the latest lineup and keeps games with at least four of its players', () => {
    const r = currentRoster([
      { gid: 'old', start: '2025-01-10', pids: ['a', 'b', 'c', 'x', 'y'] },   // 3 of 5: an older lineup
      { gid: 'sub', start: '2025-03-01', pids: ['a', 'b', 'c', 'd', 'z'] },   // 4 of 5: a stand-in
      { gid: 'new', start: '2025-05-01', pids: ['a', 'b', 'c', 'd', 'e'] },
    ]);
    expect(r!.pids.sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect([...r!.games].sort()).toEqual(['new', 'sub']);
    expect(r!.since).toBe('2025-03-01');
    expect(currentRoster([])).toBeNull();
  });
});

describe('circuits and bitset masks', () => {
  it('splits Game Changers from tier-1 VCT (Americas and Masters)', () => {
    expect(circuitOf('Game Changers NA - Split 2 2025')).toBe('gc');
    expect(circuitOf('VCT Americas - Stage 1 2025')).toBe('vct');
    expect(circuitOf('VALORANT Masters - Masters Toronto')).toBe('vct');
  });
  it('intersects masks without touching the original', () => {
    const a = new Bits(70), z = new Bits(70);
    [1, 2, 65].forEach((i) => a.set(i)); [2, 65, 66].forEach((i) => z.set(i));
    const both = a.copy().and(z);
    expect(both.count()).toBe(2);
    expect(a.count()).toBe(3);
  });
});
