// Turns aggregates into coach sentences with their evidence. Pure functions (unit-tested).
import type { BuyFilter, Hotspot, LayerId, MapInfo, MapMeta, Side, SiteHits } from './types.ts';

export const BIN_EDGES = [0, 10, 20, 30, 40, 50, 60, 75];
export const POST_PLANT = BIN_EDGES.length;
export const NBINS = BIN_EDGES.length + 1;
const LAST = BIN_EDGES.length - 1;
export function binLabel(b: number): string {
  if (b === POST_PLANT) return 'after plant';
  return b === LAST ? `${BIN_EDGES[b]}s+` : `${BIN_EDGES[b]}–${BIN_EDGES[b + 1]}s`;
}
export function windowLabel(from: number, to: number): string {
  if (from === POST_PLANT) return 'after the plant';
  return to === LAST ? `after ${BIN_EDGES[from]}s` : `between ${BIN_EDGES[from]}–${BIN_EDGES[to + 1]}s`;
}

/** Distinct rounds with an event in any of the given bins (from the hotspot's per-round bin masks). */
export function windowRounds(masks: [number, number][], bins: number[]): number {
  const want = bins.reduce((m, b) => m | (1 << b), 0);
  return masks.reduce((a, [m, k]) => a + (m & want ? k : 0), 0);
}

/**
 * The time window (1–3 adjacent clock bins, or post-plant) holding the largest share of a hotspot's rounds.
 * Share = distinct rounds with an event in the window / the hotspot's rounds, so it never exceeds 100%.
 */
export function peakWindow(h: Pick<Hotspot, 'masks' | 'rounds'>): { from: number; to: number; share: number } {
  if (!h.rounds) return { from: 0, to: 0, share: 0 };
  let best = { from: 0, to: 0, share: 0, score: -1 };
  for (let w = 1; w <= 3; w++) for (let i = 0; i + w <= POST_PLANT; i++) {
    const s = windowRounds(h.masks, Array.from({ length: w }, (_, k) => i + k)) / h.rounds;
    const score = s - 0.08 * (w - 1); // prefer tight windows unless a wider one says much more
    if (score > best.score) best = { from: i, to: i + w - 1, share: s, score };
  }
  const pp = windowRounds(h.masks, [POST_PLANT]) / h.rounds;
  if (pp > best.score) return { from: POST_PLANT, to: POST_PLANT, share: pp };
  return { from: best.from, to: best.to, share: best.share };
}

/**
 * A readable place name. With callouts (valorant-api metadata): the nearest named callout ("A Main"),
 * or "A Main/Link" when two are about equally close. Without: from the plant-site centres.
 */
export function placeName(x: number, y: number, map: MapInfo, meta?: MapMeta): string {
  if (meta?.callouts.length) {
    const d = meta.callouts.filter((c) => !/Spawn/.test(c.name)).map((c) => ({ c, d: Math.hypot(c.x - x, c.y - y) })).sort((a, z) => a.d - z.d);
    if (d.length && d[0].d < 2200) {
      if (d.length > 1 && d[1].d - d[0].d < 250 && d[1].c.superRegion === d[0].c.superRegion) return `${d[0].c.name}/${d[1].c.region}`;
      return d[0].c.name;
    }
    const spawn = meta.callouts.filter((c) => /Spawn/.test(c.name)).map((c) => ({ c, d: Math.hypot(c.x - x, c.y - y) })).sort((a, z) => a.d - z.d)[0];
    if (spawn) return `near ${spawn.c.name.replace(' Side', '')}`;
  }
  const { bounds: b, sites } = map;
  const size = b.maxX - b.minX;
  if (!sites.length) return 'here';
  const d = sites.map((s) => ({ s, d: Math.hypot(s.x - x, s.y - y) / size })).sort((a, z) => a.d - z.d);
  const lab = (s: { label: string }, i: number) => s.label || `Site ${'ABC'[i] ?? i + 1}`;
  const name = lab(d[0].s, sites.indexOf(d[0].s));
  if (d[0].d < 0.07) return `${name} site`;
  if (d[0].d < 0.16) return `near ${name}`;
  if (d.length > 1 && Math.abs(d[0].d - d[1].d) < 0.06) return 'mid';
  return `${name} approach`;
}

export const LAYER_NOUN: Record<LayerId, string> = {
  ghost: 'has a player', contact: 'takes fights', death: 'loses players', opening: 'plays the opening duel', utility: 'places sentinel utility', op: 'fights with the Operator',
};
const pct = (v: number) => `${Math.round(v * 100)}%`;
export const sideWord = (s: Side) => (s === 'attacker' ? 'attack' : 'defense');

export type Grade = 'strong' | 'medium' | 'weak' | 'typical';
export interface Insight {
  headline: string; evidence: string; counter: string; strength: Grade; hotspot: Hotspot; n: number; of: number;
  /** How many times more often than the rest of the league (same map and side); undefined without a baseline. */
  lift?: number;
  /** Ranking score: lift above the league, weighted by evidence. */
  score: number;
}

/**
 * Evidence grade. A habit the rest of the league shares at a similar rate (lift under 1.3) is "typical":
 * true about the map, not about this team. Otherwise the grade needs rounds, share and (when known) lift.
 */
export function strength(n: number, of: number, liftRaw?: number): Grade {
  // Grade on the lift as shown (one decimal), so two cards both reading "1.8×" never get different grades.
  const lift = liftRaw === undefined ? undefined : Math.round(liftRaw * 10) / 10;
  if (n < 6) return 'weak'; // too few rounds to call it a habit or a norm
  if (lift !== undefined && lift < 1.3) return 'typical';
  if (n >= 10 && n / of >= 0.2 && (lift ?? 2) >= 1.8) return 'strong';
  if (n >= 6 && n / of >= 0.1) return 'medium';
  return 'weak';
}
export const liftLabel = (l: number) => (l >= 10 ? '10×+' : `${l.toFixed(1)}×`);
const liftOf = (share: number, league?: number) => (league === undefined ? undefined : league > 0 ? share / league : share > 0 ? 10 : 1);

export const possessive = (name: string) => (/s$/i.test(name) ? `${name}'` : `${name}'s`);
const nice = (id: string) => id.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const atPlace = (place: string) => (place.startsWith('near') || place === 'mid' ? place : `at ${place}`);

export interface InsightCtx {
  sideWin?: number;              // the team's win rate on this side
  current?: string[];            // the current lineup's names, to flag players who have left
  live?: [number, number][];     // ghost: per window, [rounds still live at its start, won]
  circuit?: 'vct' | 'gc';        // the league the team is compared with: its own circuit
}

export function insightFor(layer: LayerId, h: Hotspot, team: string, side: Side, map: MapInfo, meta?: MapMeta, ctx: InsightCtx = {}): Insight {
  const place = placeName(h.x, h.y, map, meta);
  const at = atPlace(place);
  const w = peakWindow(h);
  const top = Object.entries(h.players).sort((a, z) => z[1] - a[1])[0];
  const gone = (p: string) => (ctx.current && !ctx.current.includes(p) ? `${p}, no longer in the lineup` : p);
  const lead = top && top[1] / h.rounds >= 0.5 ? top[0] : undefined; // the player behind the habit, when one dominates
  const ability = Object.entries(h.tags ?? {}).sort((a, z) => z[1] - a[1])[0]?.[0];
  const when = `${pct(w.share)} of them ${windowLabel(w.from, w.to)}`;
  // Win rate when the habit shows up, against a fair baseline. Being alive late predicts winning by itself, so late
  // windows compare with rounds still live at that time (ghost) or are left out (other layers).
  const liveW = layer === 'ghost' ? ctx.live?.[w.from] : undefined;
  const early = w.from !== POST_PLANT && w.to <= 2;
  const won = h.rounds < 6 ? ''
    : liveW && liveW[0] ? ` They won ${pct(h.won / h.rounds)} of those rounds (${pct(liveW[1] / liveW[0])} of all their rounds still going then).`
    : layer !== 'ghost' && early && ctx.sideWin !== undefined ? ` They won ${pct(h.won / h.rounds)} of those rounds (${pct(ctx.sideWin)} on ${sideWord(side)} overall).` : '';
  // Lift from the held-out rate when there is one: the spot was found in half of their matches and measured on the others.
  const heldOut = h.cv !== undefined ? h.cv / (h.rounds / h.of || 1) : 1;
  const unconfirmed = h.rep === false;
  const ho = h.cv !== undefined ? ', measured on other matches' : '';
  const others = ctx.circuit === 'vct' ? 'Other VCT teams' : ctx.circuit === 'gc' ? 'Other Game Changers teams' : 'Other teams';
  const note = unconfirmed ? ' Shows up in only one half of their matches: may be noise.' : '';
  const score = (n: number, lift?: number) => (Math.min(lift ?? 1.5, 4) - 1) * Math.sqrt(n);
  // Agent-specific habits use the fair denominator: rounds the team actually played that agent.
  if (layer === 'utility' && ability && h.agent && h.agentRounds) {
    const n = h.tags![ability];
    const lift = liftOf((n / h.agentRounds) * heldOut, h.leagueAgent);
    const who = lead ? ` (${gone(lead)})` : '';
    const vs = lift !== undefined ? ` ${others}' ${nice(h.agent)}s: ${pct(h.leagueAgent!)} of rounds (${liftLabel(lift)}${ho}).` : '';
    return {
      headline: `${possessive(team)} ${nice(h.agent)}${who} puts ${nice(ability)} ${at} in ${n}/${h.agentRounds} ${nice(h.agent)} rounds on ${sideWord(side)} (${pct(n / h.agentRounds)})`,
      evidence: `${when}.${vs}${note} Any sentinel utility here: ${h.rounds}/${h.of} ${sideWord(side)} rounds.${won}`,
      counter: counterFor(layer, place, w, side, { ability, who: lead }),
      strength: unconfirmed ? 'weak' : strength(n, h.agentRounds, lift), hotspot: h, n, of: h.agentRounds, lift, score: score(n, lift),
    };
  }
  const lift = liftOf(h.cv ?? h.rounds / h.of, h.league);
  const who = lead ? `${gone(lead)} (${top![1]}/${h.rounds})` : 'spread across players';
  const share = `${h.rounds}/${h.of} ${sideWord(side)} rounds (${pct(h.rounds / h.of)})`;
  const vs = lift !== undefined ? ` ${others}: ${pct(h.league!)} (${liftLabel(lift)} the league${ho}).` : '';
  if (layer === 'ghost') {
    // Presence hotspots are found per time window, so the window belongs in the headline.
    const t = windowLabel(w.from, w.to);
    return {
      headline: `${team} has a player ${at} ${t} in ${h.rounds}/${h.of} ${sideWord(side)} rounds still going then (${pct(h.rounds / h.of)})`,
      evidence: `${vs.trim()}${note} Most often: ${who}.${won}`.trim(),
      counter: counterFor(layer, place, w, side, { who: lead }),
      strength: unconfirmed ? 'weak' : strength(h.rounds, h.of, lift), hotspot: h, n: h.rounds, of: h.of, lift, score: score(h.rounds, lift),
    };
  }
  let duel = '', duelWin: number | undefined;
  if (layer === 'opening') {
    const dw = h.tags?.won ?? 0, dl = h.tags?.lost ?? 0;
    if (dw + dl) { duelWin = dw / (dw + dl); duel = ` Won ${dw} of ${dw + dl} opening duels here (${pct(duelWin)}).`; }
  }
  return {
    headline: `${team} ${LAYER_NOUN[layer]} ${at} in ${share}`,
    evidence: `${when}.${vs}${note}${duel} Main player: ${who}.${layer === 'opening' ? '' : won}`,
    counter: counterFor(layer, place, w, side, { duelWin, who: lead }),
    strength: unconfirmed ? 'weak' : strength(h.rounds, h.of, lift), hotspot: h, n: h.rounds, of: h.of, lift, score: score(h.rounds, lift),
  };
}

/** Rank insights: habits that set the team apart first, then evidence; league-typical ones only as a fallback. */
export function rankInsights(ins: Insight[], max = 4): Insight[] {
  const distinct = ins.filter((i) => i.strength === 'strong' || i.strength === 'medium').sort((a, z) => z.score - a.score || z.n - a.n);
  if (distinct.length >= 2) return distinct.slice(0, max);
  const rest = ins.filter((i) => !distinct.includes(i)).sort((a, z) => z.n - a.n);
  return [...distinct, ...rest].slice(0, max);
}

/**
 * How to beat a habit. Specific to the layer, the side, the timing (early, mid-round, after the plant) and, when one
 * player is behind it, that player.
 */
export function counterFor(layer: LayerId, place: string, w: { from: number; to: number }, side: Side, x: { ability?: string; duelWin?: number; who?: string } = {}): string {
  const t = windowLabel(w.from, w.to);
  const at = atPlace(place);
  const util = x.ability ? nice(x.ability) : 'sentinel utility';
  const pp = w.from === POST_PLANT, early = !pp && w.to <= 1, mid = !pp && !early && w.to <= 4;
  const end = pp ? 0 : BIN_EDGES[w.to + 1] ?? BIN_EDGES[LAST];
  const someone = x.who ?? 'someone';
  switch (layer) {
    case 'utility':
      if (side === 'defender') return `Expect ${x.who ? `${x.who}'s ` : ''}${util} ${at}. Clear it with recon or a drone before you commit ${t}.`;
      if (pp) return `Post-plant ${util} ${at}: clear it before you retake, or retake from another angle.`;
      if (early) return `Early ${util} ${at} (${t}) watches their flank. Expect a lurk check here before you rotate through.`;
      return `Mid-round ${util} ${at} ${t} sets up their late push. Hold utility to clear it; don't dry-peek into it.`;
    case 'ghost':
      if (side === 'defender') {
        if (pp) return `After the plant, expect ${someone} ${at}. Clear it before you settle in to hold the spike.`;
        if (early) return `${x.who ?? 'Someone'} is ${at} by ${end}s. Don't walk into it at the start: clear it with utility, or default away from it until it's checked.`;
        if (mid) return `Expect ${someone} ${at} ${t}. Time the hit around it: clear it with utility, or hit the other site while it's held.`;
        return `Late in the round ${someone} is still ${at}. Save utility for it if you go late, or hit before ${BIN_EDGES[w.from]}s.`;
      }
      if (early) return `Their attackers take ${place} ${t}. Contest it early with your own utility, or give it up and punish the push.`;
      if (pp) return `After planting, ${someone} plays ${at}. Retake through it with utility, or come from the other side.`;
      return `Their attackers set up ${at} ${t} before the hit. Have utility ready for that push, or rotate early.`;
    case 'op': return `${x.who ? `${x.who}'s Operator` : 'Their Operator'} holds ${place} ${t}. Don't dry-peek it: flash or smoke the angle, or trade with two.`;
    case 'opening': {
      const strong = x.duelWin !== undefined && x.duelWin >= 0.55, weakDuel = x.duelWin !== undefined && x.duelWin < 0.45;
      const by = x.who ? ` (usually ${x.who})` : '';
      if (strong) return `They usually win this duel${by} ${t}. Don't take it straight: flash or smoke it first, or avoid ${place} early.`;
      if (weakDuel) return `They lose this duel more than they win it${by}. Contest ${place} ${t} with a trade partner ready.`;
      return side === 'defender' ? `They take the first duel ${at}${by} ${t}. Bait it with utility, then trade.` : `Their first attacker contact comes ${at}${by} ${t}. Set a crossfire there.`;
    }
    case 'contact': {
      const by = x.who ? ` (usually ${x.who})` : '';
      return side === 'defender'
        ? `Their defenders take fights ${at}${by} ${t}. Pre-aim it, or clear it with utility before you swing.`
        : `Their attackers take fights ${at}${by} ${t}. Hold a crossfire there with a trade ready.`;
    }
    case 'death': return side === 'defender'
      ? `Their defenders fall ${at} ${t} more than anywhere else. That's the hold to hit: send your entry there and trade.`
      : `Their attackers die ${at} ${t}. Hold it: stack your crossfire and utility there.`;
    default: return `Their fights cluster ${at} ${t}. Plan utility for that timing.`;
  }
}

export const BUY_LABEL: Record<BuyFilter, string> = { all: 'all buys', pistol: 'pistol rounds', eco: 'ecos', force: 'force buys', full: 'full buys' };

/**
 * The site-hit sentence. Attack: their favourite site for this buy, against the league's split, with plant timing and
 * the win rate after planting there. Defense: the site where they hold up worst once the spike is down.
 */
/** With `onlyWeak`, a defense line is returned only when that site really is below the league (else ''). */
export function siteHeadline(team: string, side: Side, buy: BuyFilter, h: SiteHits, league?: SiteHits, onlyWeak = false): string {
  const on = buy === 'all' ? '' : `On ${BUY_LABEL[buy]}, `;
  if (h.rounds < 5) return `Only ${h.rounds} ${side === 'attacker' ? 'attack' : 'defense'} rounds on ${BUY_LABEL[buy]}: too few to read.`;
  const rows = Object.entries(h.sites).sort((a, z) => z[1].n - a[1].n);
  if (!rows.length) return `${on}${team} ${side === 'attacker' ? 'never planted' : 'never faced a plant'} in ${h.rounds} rounds.`;
  const lg = (k: string) => (league && league.planted ? league.sites[k]?.n ?? 0 : undefined);
  if (side === 'attacker') {
    const [k, v] = rows[0];
    const l = lg(k);
    const vs = l !== undefined ? `, league ${pct(l / league!.planted)}` : '';
    const small = h.planted < 8 ? ' Small sample.' : '';
    const wins = v.n >= 6 ? `wins ${pct(v.won / v.n)} of those` : `won ${v.won} of ${v.n} (too few to call)`;
    return `${on}${team} plants ${k} in ${v.n} of ${h.planted} planted rounds (${pct(v.n / h.planted)}${vs}), usually around ${v.t}s (${v.t25}–${v.t75}s), and ${wins}.${small}`;
  }
  const ok = rows.filter(([, v]) => v.n >= 5);
  if (!ok.length) return `${on}attackers planted against ${team} ${h.planted} times: too few per site to read.`;
  const [k, v] = ok.sort((a, z) => a[1].won / a[1].n - z[1].won / z[1].n)[0];
  const l = league?.sites[k];
  // Below the league as printed: a site shown as "30%; league 30%" is not a weakness.
  const below = !l || !l.n || Math.round((v.won / v.n) * 100) < Math.round((l.won / l.n) * 100);
  if (onlyWeak && !below) return '';
  const vs = l && l.n ? `; league ${pct(l.won / l.n)}` : '';
  const tail = below ? 'Their weakest site to hold or retake.' : 'Their lowest post-plant site, though still at or above the league.';
  return `${on}once the spike is down on ${k}, ${team} wins ${below ? 'only ' : ''}${v.won} of ${v.n} rounds (${pct(v.won / v.n)}${vs}). ${tail}`.replace(/^o/, 'O');
}
