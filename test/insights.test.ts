import { describe, it, expect } from 'vitest';
import { BIN_EDGES, NBINS, POST_PLANT, peakWindow, placeName, insightFor, strength, windowLabel, rankInsights, counterFor, siteHeadline, type Insight } from '../src/insights.ts';
import { BINS, NBINS as CORE_NBINS } from '../ingest/core.ts';
import type { MapInfo, Hotspot } from '../src/types.ts';

const map: MapInfo = { bounds: { minX: 0, minY: 0, maxX: 1000, maxY: 1000 }, outlineN: 10, outline: [], rounds: 0,
  sites: [{ x: 200, y: 500, plants: 10, label: 'A' }, { x: 800, y: 500, plants: 10, label: 'B' }] };

describe('clock bins stay in sync between ingest and app', () => {
  it('same edges', () => { expect(BIN_EDGES).toEqual([...BINS]); expect(NBINS).toBe(CORE_NBINS); });
});

const bit = (b: number) => 2 ** b;

describe('peakWindow', () => {
  it('finds a tight early window, counting each round once', () => {
    // 16 rounds in bin 0 or 1 (6 of them in both), 2 in bin 4, 2 post-plant: 20 rounds.
    const h = { rounds: 20, masks: [[0b1, 5], [0b10, 5], [0b11, 6], [bit(4), 2], [bit(POST_PLANT), 2]] as [number, number][] };
    expect(peakWindow(h)).toMatchObject({ from: 0, to: 1 });
    expect(peakWindow(h).share).toBeCloseTo(16 / 20);
  });
  it('never reports more than 100% (the old per-bin sum could)', () => {
    const h = { rounds: 10, masks: [[0b111, 10]] as [number, number][] };
    expect(peakWindow(h).share).toBe(1);
  });
  it('prefers post-plant when that dominates', () => {
    expect(peakWindow({ rounds: 10, masks: [[1, 1], [bit(POST_PLANT), 9]] }).from).toBe(POST_PLANT);
  });
  it('handles empty', () => { expect(peakWindow({ rounds: 0, masks: [] }).share).toBe(0); });
  it('labels windows', () => {
    expect(windowLabel(0, 1)).toBe('between 0–20s');
    expect(windowLabel(POST_PLANT, POST_PLANT)).toBe('after the plant');
    expect(windowLabel(7, 7)).toBe('after 75s');
    expect(windowLabel(6, 7)).toBe('after 60s');
  });
});

describe('placeName', () => {
  it('names sites, nearby, mid and approaches', () => {
    expect(placeName(210, 500, map)).toBe('A site');
    expect(placeName(320, 500, map)).toBe('near A');
    expect(placeName(500, 500, map)).toBe('mid');
    expect(placeName(200, 950, map)).toBe('A approach');
  });
});

const base = { c: 0, x: 210, y: 500, r: 3, byBin: new Array(NBINS).fill(0) };

describe('insightFor', () => {
  it('writes the sentence with evidence, league lift and round wins', () => {
    const h = { ...base, rounds: 41, of: 58, masks: [[0b1, 20], [0b10, 13], [bit(5), 8]] as [number, number][], won: 30, league: 0.2, players: { TenZ: 30, other: 11 } };
    const i = insightFor('op', h, 'Team C', 'defender', map, undefined, { sideWin: 0.5 });
    expect(i.headline).toBe('Team C fights with the Operator at A site in 41/58 defense rounds (71%)');
    expect(i.evidence).toBe('80% of them between 0–20s. Other teams: 20% (3.5× the league). Main player: TenZ (30/41). They won 73% of those rounds (50% on defense overall).');
    expect(i.counter).toBe("TenZ's Operator holds A site between 0–20s. Don't dry-peek it: flash or smoke the angle, or trade with two.");
    expect(i.lift).toBeCloseTo(3.54, 1);
    expect(i.strength).toBe('strong');
  });
  it('calls a habit the whole league shares "typical"', () => {
    const h = { ...base, rounds: 40, of: 60, masks: [[1, 40]] as [number, number][], won: 20, league: 0.6, players: { a: 40 } };
    expect(insightFor('contact', h, 'X', 'attacker', map).strength).toBe('typical');
  });
  it('grades samples', () => {
    expect(strength(5, 60)).toBe('weak');
    expect(strength(9, 60)).toBe('medium');
    expect(strength(30, 60, 1.1)).toBe('typical');
    expect(strength(30, 60, 1.5)).toBe('medium');
  });
  it('reports the opening-duel win rate and adapts the counter', () => {
    const h = { ...base, rounds: 14, of: 60, masks: [[1, 14]] as [number, number][], won: 8, league: 0.1, players: { a: 9, b: 5 }, tags: { won: 10, lost: 4 } };
    const i = insightFor('opening', h, 'X', 'defender', map);
    expect(i.evidence).toContain('Won 10 of 14 opening duels here (71%)');
    expect(i.counter).toContain('They usually win this duel');
  });
});

describe('agent-specific utility habits', () => {
  it('uses rounds on that agent as the denominator and compares with other teams on that agent', () => {
    const h = { ...base, rounds: 25, of: 157, masks: [[0b1, 24], [0b10, 1]] as [number, number][], won: 13, players: { Zellsis: 22, x: 3 }, tags: { 'arc-rose': 22, trapwire: 3 }, agent: 'vyse', agentRounds: 30, league: 0.1, leagueAgent: 0.25 };
    const i = insightFor('utility', h, 'Sentinels', 'defender', map);
    expect(i.headline).toBe("Sentinels' Vyse (Zellsis) puts Arc Rose at A site in 22/30 Vyse rounds on defense (73%)");
    expect(i.evidence).toContain("Other teams' Vyses: 25% of rounds (2.9×)");
    expect(i.evidence).toContain('25/157');
    expect(i.counter).toMatch(/^Expect (\w+'s )?Arc Rose/);
    expect(i.strength).toBe('strong');
  });
  it('reads attack utility by its timing', () => {
    expect(counterFor('utility', 'C Lobby', { from: 0, to: 0 }, 'attacker', { ability: 'arc-rose' })).toContain('watches their flank');
    expect(counterFor('utility', 'B Site', { from: POST_PLANT, to: POST_PLANT }, 'attacker', { ability: 'arc-rose' })).toContain('Post-plant Arc Rose');
  });
});

describe('ranking', () => {
  const mk = (strength: Insight['strength'], score: number, n: number) => ({ strength, score, n }) as Insight;
  it('puts distinctive habits first and drops league-typical ones when there are enough', () => {
    const r = rankInsights([mk('typical', -1, 50), mk('medium', 1, 10), mk('strong', 3, 20), mk('weak', 0.5, 4)]);
    expect(r.map((i) => i.strength)).toEqual(['strong', 'medium']);
  });
  it('falls back to the best-evidenced cards when nothing stands out', () => {
    const r = rankInsights([mk('typical', -1, 50), mk('weak', 0.5, 4)]);
    expect(r.map((i) => i.n)).toEqual([50, 4]);
  });
});

describe('site hits headline', () => {
  const h = { rounds: 84, won: 46, planted: 66, sites: { A: { n: 18, won: 11, t: 53, t25: 38, t75: 76 }, B: { n: 19, won: 11, t: 73, t25: 29, t75: 84 }, C: { n: 29, won: 23, t: 49, t25: 38, t75: 64 } } };
  const league = { rounds: 4512, won: 2524, planted: 3371, sites: { A: { n: 1381, won: 1037, t: 55, t25: 37, t75: 74 }, B: { n: 664, won: 436, t: 64, t25: 44, t75: 79 }, C: { n: 1326, won: 931, t: 51, t25: 36, t75: 71 } } };
  it('names the favourite site on attack with timing and the league split', () => {
    expect(siteHeadline('NRG', 'attacker', 'full', h, league)).toBe('On full buys, NRG plants C in 29 of 66 planted rounds (44%, league 39%), usually around 49s (38–64s), and wins 79% of those.');
  });
  it('names the weakest post-plant site on defense', () => {
    expect(siteHeadline('NRG', 'defender', 'all', h, league)).toBe('Once the spike is down on B, NRG wins only 11 of 19 rounds (58%; league 66%). Their weakest site to hold or retake.');
  });
  it('refuses tiny samples', () => {
    expect(siteHeadline('NRG', 'attacker', 'eco', { rounds: 3, won: 0, planted: 1, sites: {} })).toContain('too few to read');
  });
});

describe('ghost presence', () => {
  it('puts the time window in the headline and compares with the league', () => {
    const h = { ...base, rounds: 64, of: 117, masks: [[bit(1), 64]] as [number, number][], won: 40, league: 0.3, players: { s0m: 50, x: 14 } };
    h.byBin[1] = 64;
    const i = insightFor('ghost', h, 'NRG', 'defender', map, undefined, { sideWin: 0.56, live: Array.from({ length: NBINS }, () => [117, 60] as [number, number]) });
    expect(i.headline).toBe('NRG has a player at A site between 10–20s in 64/117 defense rounds still going then (55%)');
    expect(i.evidence).toContain('Other teams: 30% (1.8× the league)');
    expect(i.evidence).toContain('Most often: s0m (50/64)');
    expect(i.evidence).toContain('They won 63% of those rounds (51% of all their rounds still going then)');
    expect(i.counter).toBe("s0m is at A site by 20s. Don't walk into it at the start: clear it with utility, or default away from it until it's checked.");
    expect(i.strength).toBe('strong');
  });
});

describe('winner\'s curse and survivorship', () => {
  const h = { ...base, rounds: 40, of: 100, masks: [[bit(5), 40]] as [number, number][], won: 30, league: 0.2, players: { a: 40 } };
  it('uses the held-out rate for lift', () => {
    const i = insightFor('contact', { ...h, cv: 0.3, rep: true }, 'X', 'attacker', map);
    expect(i.lift).toBeCloseTo(1.5);
    expect(i.evidence).toContain('(1.5× the league, measured on other matches)');
  });
  it('marks spots that never replicate as unconfirmed, never strong', () => {
    const i = insightFor('contact', { ...h, rep: false }, 'X', 'attacker', map);
    expect(i.strength).toBe('weak');
    expect(i.evidence).toContain('Shows up in only one half of their matches');
  });
  it('drops the win-rate claim for late habits outside the ghost layer', () => {
    expect(insightFor('contact', h, 'X', 'attacker', map, undefined, { sideWin: 0.5 }).evidence).not.toContain('They won');
  });
});

describe('site hits headline on a strong post-plant team', () => {
  it('does not call a site weak when the team beats the league there', () => {
    const h = { rounds: 80, won: 50, planted: 40, sites: { A: { n: 20, won: 9, t: 50, t25: 40, t75: 60 }, B: { n: 20, won: 12, t: 50, t25: 40, t75: 60 } } };
    const lg = { rounds: 4000, won: 2000, planted: 2000, sites: { A: { n: 1000, won: 400, t: 50, t25: 40, t75: 60 }, B: { n: 1000, won: 500, t: 50, t25: 40, t75: 60 } } };
    const s = siteHeadline('X', 'defender', 'all', h, lg);
    expect(s).toContain('wins 9 of 20 rounds (45%; league 40%)');
    expect(s).toContain('still at or above the league');
  });
});

describe('fixes from the judge review', () => {
  it('grades on the lift as shown, so two "1.8×" cards get the same grade', () => {
    expect(strength(48, 117, 1.75)).toBe(strength(44, 116, 1.84));
    expect(strength(48, 117, 1.75)).toBe('strong');
  });
  it('names the player in the counter when one player is behind the habit', () => {
    expect(counterFor('ghost', 'A Tree', { from: 3, to: 4 }, 'defender', { who: 's0m' })).toBe("Expect s0m at A Tree between 30–50s. Time the hit around it: clear it with utility, or hit the other site while it's held.");
    expect(counterFor('ghost', 'A Tree', { from: POST_PLANT, to: POST_PLANT }, 'defender')).toContain('After the plant, expect someone at A Tree');
    expect(counterFor('op', 'Mid', { from: 1, to: 2 }, 'defender', { who: 'brawk' })).toContain("brawk's Operator holds Mid");
    expect(counterFor('contact', 'A Tree', { from: 0, to: 0 }, 'defender', { who: 's0m' })).toBe('Their defenders take fights at A Tree (usually s0m) between 0–10s. Pre-aim it, or clear it with utility before you swing.');
  });
  it('flags a habit whose player has left the lineup', () => {
    const h = { c: 0, x: 0, y: 0, r: 2, rounds: 20, of: 50, byBin: Array(NBINS).fill(0), players: { FNS: 18, s0m: 2 }, masks: [[1, 20]] as [number, number][], won: 10 };
    const i = insightFor('contact', h, 'NRG', 'defender', map, undefined, { current: ['s0m', 'brawk'] });
    expect(i.evidence).toContain('FNS, no longer in the lineup (18/20)');
  });
  it('does not quote a win rate from fewer than 6 plants', () => {
    const h = { rounds: 20, won: 10, planted: 9, sites: { A: { n: 5, won: 4, t: 40, t25: 35, t75: 45 }, B: { n: 4, won: 1, t: 50, t25: 45, t75: 55 } } };
    expect(siteHeadline('NRG', 'attacker', 'all', h)).toContain('won 4 of 5 (too few to call)');
  });
});

describe('league wording names the circuit', () => {
  it('says which teams the habit is compared with', () => {
    const h: Hotspot = { c: 0, x: 1000, y: 1000, r: 3, rounds: 30, of: 100, byBin: new Array(NBINS).fill(0), masks: [[1, 30]], won: 15, players: { p: 30 }, league: 0.1 };
    const m: MapInfo = { bounds: { minX: 0, minY: 0, maxX: 6400, maxY: 6400 }, outlineN: 10, outline: [], rounds: 0, sites: [] };
    expect(insightFor('contact', h, 'X', 'attacker', m, undefined, { circuit: 'vct' }).evidence).toContain('Other VCT teams: 10%');
    expect(insightFor('contact', h, 'X', 'attacker', m, undefined, { circuit: 'gc' }).evidence).toContain('Other Game Changers teams: 10%');
    expect(insightFor('contact', h, 'X', 'attacker', m).evidence).toContain('Other teams: 10%');
  });
});
