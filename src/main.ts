import './style.css';
import { gamePlan } from './plan.ts';
import type { BuyFilter, LayerId, MapInfo, MapMeta, Side, SideAgg, TeamIndex, TeamMapFile, Hotspot, TeamMapIndex, MapSpan, Scope } from './types.ts';
import { NBINS, POST_PLANT, binLabel, insightFor, peakWindow, windowLabel, placeName, sideWord, rankInsights, liftLabel, siteHeadline, BUY_LABEL, type Insight } from './insights.ts';

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const LAYERS: { id: LayerId; label: string; hint: string; color: [number, number, number] }[] = [
  { id: 'ghost', label: 'Positions', hint: 'where their players stand, window by window', color: [120, 255, 200] },
  { id: 'contact', label: 'Contacts', hint: 'where they deal gun damage', color: [255, 196, 64] },
  { id: 'opening', label: 'Opening duels', hint: 'first kill or first death of the round', color: [255, 92, 92] },
  { id: 'utility', label: 'Sentinel utility', hint: 'trapwires, cages, alarm bots, Vyse and Deadlock tools', color: [120, 220, 255] },
  { id: 'op', label: 'Operator', hint: 'where their Op deals damage', color: [190, 140, 255] },
  { id: 'death', label: 'Deaths', hint: 'where they lose players', color: [160, 160, 170] },
];

const state = {
  maps: {} as Record<string, MapInfo>,
  meta: {} as Record<string, MapMeta>,
  teams: [] as TeamIndex[],
  team: null as TeamIndex | null,
  map: '',
  side: 'defender' as Side,
  layer: 'ghost' as LayerId,
  buy: 'all' as BuyFilter,
  scope: 'all' as Scope, // 'roster' = only the maps the current lineup played
  bin: -1 as number, // -1 = whole round
  file: null as TeamMapFile | null,
  playing: 0 as number,
  focus: null as Hotspot | null,
  c9: {} as Record<string, { id: string; name: string; rounds: number }[]>,
};

const cache = new Map<string, TeamMapFile>();
async function getJSON<T>(url: string): Promise<T> { const r = await fetch(url); if (!r.ok) throw new Error(`${url}: ${r.status}`); return r.json(); }

async function boot() {
  [state.maps, state.teams, state.meta] = await Promise.all([getJSON<Record<string, MapInfo>>('/agg/maps.json'), getJSON<TeamIndex[]>('/agg/teams.json'), getJSON<Record<string, MapMeta>>('/maps-meta.json').catch(() => ({}))]);
  state.c9 = await getJSON<typeof state.c9>('/agg/c9.json').catch(() => ({}));
  renderChips();
  if (!localStorage.getItem('gt-guide')) { (byId('guide') as HTMLDialogElement).showModal(); localStorage.setItem('gt-guide', '1'); }
  byId('teams').innerHTML = state.teams.map((t) => `<option value="${esc(t.name)}">`).join('');
  await applyHash(true);
  wire();
}

/** The opponent to return to from self-scouting (null until Self-scout is pressed). */
let back: TeamIndex | null = null;

async function selectTeam(t: TeamIndex | undefined, map?: string) {
  if (!t) return;
  state.team = t; (byId('team') as HTMLInputElement).value = t.name;
  const onC9 = /^cloud9/i.test(t.name);
  byId('self').textContent = onC9 && back ? `← Back to ${back.name}` : 'Self-scout C9';
  document.querySelectorAll<HTMLButtonElement>('#chips .chip').forEach((b) => b.classList.toggle('on', b.dataset.id === t.id));
  const maps = Object.entries(t.maps).sort((a, z) => z[1].games - a[1].games);
  byId('map').innerHTML = maps.map(([m, i]) => `<option value="${m}">${cap(m)} · ${i.games} ${i.games === 1 ? 'map' : 'maps'}</option>`).join('');
  state.map = map && t.maps[map] ? map : maps[0][0];
  (byId('map') as HTMLSelectElement).value = state.map;
  await load();
}

/** The rounds in view: the current lineup's maps when that view is on and exists for this map, else all of them. */
const rosterOn = () => state.scope === 'roster' && !!state.team?.maps[state.map]?.roster;
const span = (): MapSpan => { const m = state.team!.maps[state.map]; return rosterOn() ? m.roster! : m; };

/** The current lineup's names, to flag habits that rest on players who have left. */
const current = () => state.team?.roster?.names;

/** The view a link names (team, map, side, layer, buy, scope), applied on load and when the hash is edited. */
async function applyHash(first: boolean) {
  const params = new URLSearchParams(location.hash.slice(1));
  // Default: Cloud9's most-faced opponent (the "scout the next opponent" case), unless the link names a team.
  const c9First = Object.values(state.c9)[0]?.[0]?.id;
  const named = state.teams.find((t) => t.name === params.get('team'));
  const start = named ?? (first ? state.teams.find((t) => t.id === c9First) ?? state.teams[0] : state.team ?? undefined);
  const side = params.get('side'), layer = params.get('layer');
  state.side = side === 'attacker' || side === 'defender' ? side : 'defender';
  state.layer = LAYERS.some((l) => l.id === layer) ? (layer as LayerId) : 'ghost';
  const buy = params.get('buy');
  state.buy = buy && buy in BUY_LABEL ? (buy as BuyFilter) : 'all';
  state.scope = params.get('scope') === 'roster' ? 'roster' : 'all';
  await selectTeam(start, params.get('map') ?? undefined);
}
let written = ''; // the hash this page last wrote, to tell our own updates from an edited link

async function load() {
  const key = `${state.team!.id}/${state.map}${rosterOn() ? '.roster' : ''}`;
  let f = cache.get(key);
  if (!f) { f = await getJSON<TeamMapFile>(`/agg/${key}.json`); cache.set(key, f); }
  state.file = f;
  if (!f.sides[state.side]) state.side = (Object.keys(f.sides)[0] as Side);
  state.focus = null;
  render();
}

function wire() {
  byId('evidence').addEventListener('click', (e) => { const sc = (e.target as HTMLElement).dataset.scope as Scope | undefined; if (sc && sc !== state.scope) { state.scope = sc; void load(); } });
  (byId('team') as HTMLInputElement).addEventListener('change', (e) => selectTeam(state.teams.find((t) => t.name === (e.target as HTMLInputElement).value)));
  byId('map').addEventListener('change', (e) => { state.map = (e.target as HTMLSelectElement).value; void load(); });
  byId('side').addEventListener('click', (e) => { const s = (e.target as HTMLElement).dataset.side as Side; if (s && state.file?.sides[s]) { state.side = s; state.focus = null; render(); } });
  // Self-scout: run the same lens on Cloud9; pressed again, go back to the opponent you were scouting.
  byId('self').addEventListener('click', () => {
    const onC9 = !!state.team && /^cloud9/i.test(state.team.name);
    const next = onC9 ? back : state.teams.find((t) => t.name === 'Cloud9') ?? state.teams.find((t) => /^cloud9/i.test(t.name));
    if (!onC9) back = state.team;
    if (next) void selectTeam(next, next.maps[state.map] ? state.map : undefined);
  });
  byId('help').addEventListener('click', () => (byId('guide') as HTMLDialogElement).showModal());
  byId('plan-btn').addEventListener('click', () => void openPlan());
  byId('plan-print').addEventListener('click', () => print());
  byId('all').addEventListener('click', () => { stop(); state.bin = -1; render(); });
  byId('play').addEventListener('click', () => (state.playing ? stop() : play()));
  addEventListener('resize', () => draw());
  // An edited or pasted link: follow it (and close a game plan opened for the old view).
  addEventListener('hashchange', () => { if (location.hash.slice(1) === written) return; (byId('plan') as HTMLDialogElement).close(); void applyHash(false); });
  addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    if (e.key === 'ArrowRight') { stop(); state.bin = Math.min(NBINS - 1, state.bin + 1); render(); }
    if (e.key === 'ArrowLeft') { stop(); state.bin = Math.max(-1, state.bin - 1); render(); }
    if (e.key === ' ') { e.preventDefault(); state.playing ? stop() : play(); }
  });
}

function renderChips() {
  byId('chips').innerHTML = Object.entries(state.c9).map(([c9, opps]) => `<span class="chip-label">${esc(c9)} opponents</span>` +
    opps.map((o) => `<button class="chip" data-id="${o.id}" title="${o.rounds} rounds vs ${esc(c9)} in the data">${esc(o.name)}</button>`).join('')).join('<span class="sep"></span>');
  byId('chips').querySelectorAll<HTMLButtonElement>('.chip').forEach((b) => b.addEventListener('click', () => selectTeam(state.teams.find((t) => t.id === b.dataset.id), state.map)));
}

function play() {
  if (state.bin < 0 || state.bin >= NBINS - 1) state.bin = -1;
  byId('play').textContent = '❚❚';
  const step = () => { state.bin = state.bin + 1; if (state.bin >= NBINS) { stop(); state.bin = -1; } render(); };
  step();
  state.playing = window.setInterval(step, 1100);
}
function stop() { clearInterval(state.playing); state.playing = 0; byId('play').textContent = '▶'; }

const sideAgg = (): SideAgg | undefined => state.file?.sides[state.side];

function render() {
  written = new URLSearchParams({ team: state.team!.name, map: state.map, side: state.side, layer: state.layer, ...(state.buy !== 'all' ? { buy: state.buy } : {}), ...(state.scope === 'roster' ? { scope: 'roster' } : {}) }).toString();
  if (location.hash.slice(1) !== written) location.hash = written;
  const S = sideAgg();
  document.querySelectorAll<HTMLButtonElement>('#side button').forEach((b) => {
    b.classList.toggle('on', b.dataset.side === state.side);
    b.disabled = !state.file?.sides[b.dataset.side as Side];
  });
  renderLayers(S); renderBins(S); renderEvidence(S); renderSites(S); renderInsights(S); renderOp(S); draw();
}

/** Insight cards for a layer, ranked: habits that set this team apart from the league come first. */
function insightsFor(S: SideAgg | undefined, layer: LayerId, max = 4): Insight[] {
  const L = S?.layers[layer];
  if (!S || !L) return [];
  // Ghost spots belong to one time window: with a window selected, show that window's setup.
  const hs = layer === 'ghost' && state.bin >= 0 ? L.hotspots.filter((h) => h.byBin[state.bin] === h.rounds) : L.hotspots;
  const all = hs.map((h) => insightFor(layer, h, state.team!.name, state.side, state.maps[state.map], state.meta[state.map], { sideWin: S.won / S.rounds, live: L.live, circuit: S.circuit, current: current() }));
  const ranked = rankInsights(all, 99);
  // One card per spot: the same place in adjacent windows is one habit, keep its best-evidenced window.
  const cell = (state.maps[state.map].bounds.maxX - state.maps[state.map].bounds.minX) / 64;
  const out: Insight[] = [];
  for (const i of ranked) if (!out.some((o) => Math.hypot(o.hotspot.x - i.hotspot.x, o.hotspot.y - i.hotspot.y) < i.hotspot.r * cell)) out.push(i);
  return out.slice(0, max);
}

function renderLayers(S?: SideAgg) {
  byId('layers').innerHTML = LAYERS.map((l) => {
    const n = insightsFor(S, l.id, 8).filter((i) => i.strength === 'strong' || i.strength === 'medium').length;
    return `<button class="layer ${l.id === state.layer ? 'on' : ''}" data-layer="${l.id}" title="${l.label}: ${l.hint}" style="--c: rgb(${l.color})"><i></i><span>${l.label}<small>${l.hint}</small></span><em>${n}</em></button>`;
  }).join('');
  byId('layers').querySelectorAll<HTMLButtonElement>('button').forEach((b) => b.addEventListener('click', () => { state.layer = b.dataset.layer as LayerId; state.focus = null; render(); }));
}

function renderBins(S?: SideAgg) {
  const L = S?.layers[state.layer];
  // Positions: the rounds still going at the start of each window, the same denominator as the cards ("37/99").
  // Other layers: the rounds with at least one such event in the window.
  const live = state.layer === 'ghost' && L?.live;
  const vals = Array.from({ length: NBINS }, (_, i) => (live ? live[i]?.[0] : L?.binRounds[i]) ?? 0);
  const max = Math.max(1, ...vals);
  const what = live ? 'rounds still going at the start of' : `rounds with ${LAYERS.find((l) => l.id === state.layer)!.label.toLowerCase()}`;
  byId('bins-what').textContent = live ? 'rounds still going' : 'rounds with events';
  byId('bins').innerHTML = Array.from({ length: NBINS }, (_, i) => {
    const v = vals[i];
    return `<button class="bin ${i === state.bin ? 'on' : ''} ${i === POST_PLANT ? 'pp' : ''}" data-bin="${i}" title="${v} ${what} ${binLabel(i)}">
      <span class="bar" style="${css("height", (v / max) * 100)}"></span><b>${binLabel(i)}</b><small>${v}</small></button>`;
  }).join('');
  byId('bins').querySelectorAll<HTMLButtonElement>('button').forEach((b) => b.addEventListener('click', () => { stop(); state.bin = Number(b.dataset.bin); render(); }));
  byId('all').classList.toggle('on', state.bin === -1);
}

function renderEvidence(S?: SideAgg) {
  const T = state.team!, m = T.maps[state.map], sp = span();
  if (!S) { byId('evidence').innerHTML = ''; return; }
  const low = S.rounds < 40;
  byId('evidence').innerHTML = `
    <h3>${esc(T.name)} · ${cap(state.map)} · ${sideWord(state.side)}</h3>
    <div class="nums"><div><b>${S.rounds}</b><small>rounds</small></div><div><b>${sp.games}</b><small>maps played</small></div><div><b>${Math.round((S.won / S.rounds) * 100)}%</b><small>round win</small></div></div>
    <p class="muted">${sp.first} → ${sp.last}${rosterOn() ? '' : ` · ${m.events.map(esc).join(' · ')}`}</p>
    ${lineupHtml(T, m)}
    ${S.comps[0] ? `<p class="muted">Most-played comp: ${S.comps[0][0].split(',').map(cap).join(', ')} (${S.comps[0][1]} rounds)</p>` : ''}
    ${low ? `<p class="warn">Small sample: treat patterns under ~10 rounds as hints, not habits.</p>` : ''}`;
}

/** Who these rounds are: the current lineup, and whether the view is limited to the maps it played. */
function lineupHtml(T: TeamIndex, m: TeamMapIndex): string {
  if (!T.roster) return '';
  const who = `<p class="lineup"><small>Current lineup</small> ${T.roster.names.map(esc).join(' · ')} <span class="muted">(latest map; together since ${T.roster.since})</span></p>`;
  if (m.roster) return `${who}<div class="seg scope"><button data-scope="all" class="${rosterOn() ? '' : 'on'}">All ${m.games} maps</button><button data-scope="roster" class="${rosterOn() ? 'on' : ''}">This lineup · ${m.roster.games} maps</button></div>`;
  if (m.sameRoster) return `${who}<p class="muted">Same lineup (4+ of these players) in all ${m.games} maps.</p>`;
  return `${who}<p class="muted">${m.rosterGames ? `This lineup played only ${m.rosterGames} of these maps: too few rounds for its own view.` : 'This lineup has not played this map in the data: these rounds are an older lineup.'}</p>`;
}

const BUY_TABS: BuyFilter[] = ['all', 'pistol', 'eco', 'force', 'full'];
const pctS = (v: number) => `${Math.round(v * 100)}%`;
/** Site hits by buy type: plants by them on attack, plants against them on defense, against the league split. */
function renderSites(S?: SideAgg) {
  const H = S?.siteHits;
  if (!S || !H) { byId('sites').innerHTML = ''; return; }
  const h = H[state.buy], lg = (S.circuit && state.maps[state.map].siteHitsByCircuit?.[S.circuit] || state.maps[state.map].siteHits)?.[state.side]?.[state.buy];
  const keys = [...new Set([...Object.keys(lg?.sites ?? {}), ...Object.keys(h.sites)])].filter((k) => k !== '?').sort();
  const rows = keys.map((k) => {
    const v = h.sites[k], share = v && h.planted ? v.n / h.planted : 0;
    const ls = lg?.planted ? (lg.sites[k]?.n ?? 0) / lg.planted : undefined;
    return `<div class="srow"><b>${k}</b><span class="sbar"><i style="${css("width", share * 100)}"></i>${ls !== undefined ? `<u style="${css("left", ls * 100)}" title="League: ${pctS(ls)} of plants"></u>` : ''}</span>
      <span>${v ? `${v.n} · ${pctS(share)}` : '0'}</span><span>${v ? `~${v.t}s` : ''}</span><span>${v ? `won ${pctS(v.won / v.n)}` : ''}</span></div>`;
  }).join('');
  const noPlant = h.rounds - h.planted, npWon = h.won - Object.values(h.sites).reduce((a, v) => a + v.won, 0);
  byId('sites').innerHTML = `<h3>Site hits <small>${state.side === 'attacker' ? 'where they plant' : 'plants against them'}</small></h3>
    <div class="buys">${BUY_TABS.map((b) => `<button data-buy="${b}" class="${b === state.buy ? 'on' : ''}" ${H[b].rounds ? '' : 'disabled'}>${b === 'all' ? 'All' : cap(b)}<small>${H[b].rounds}</small></button>`).join('')}</div>
    <p class="lead">${esc(siteHeadline(state.team!.name, state.side, state.buy, h, lg))}</p>
    ${h.planted ? rows : ''}
    <p class="muted">No plant: ${noPlant}/${h.rounds} rounds (${pctS(h.rounds ? noPlant / h.rounds : 0)}), won ${npWon}. Bars: share of planted rounds · white tick: league · ~median plant time · win rate after the plant.</p>`;
  byId('sites').querySelectorAll<HTMLButtonElement>('.buys button').forEach((b) => b.addEventListener('click', () => { state.buy = b.dataset.buy as BuyFilter; render(); }));
}

function renderInsights(S?: SideAgg) {
  const L = S?.layers[state.layer];
  if (!S || !L) { byId('insights').innerHTML = ''; return; }
  const ins = insightsFor(S, state.layer);
  byId('insights').innerHTML = ins.length ? ins.map((i, k) => `
    <article class="card insight ${i.strength} ${state.focus === i.hotspot ? 'focus' : ''}" data-k="${k}">
      <header><span class="tag" title="${i.strength === 'typical' ? 'Other teams do this about as often: true of the map, not of this team' : 'Evidence grade: rounds, share and how far above the league'}">${i.strength === 'typical' ? 'everyone does it' : i.strength}</span>${i.lift !== undefined ? `<span class="lift" title="How many times more often than the other teams in its circuit (VCT or Game Changers) on this map and side, measured on matches the spot was not found in">${liftLabel(i.lift)} league</span>` : ''}<span class="n">${i.n}/${i.of}</span></header>
      <h4>${esc(i.headline)}</h4>
      <p>${esc(i.evidence)}</p>
      <div class="spark">${i.hotspot.byBin.map((v, b) => `<i title="${binLabel(b)}: ${v}" style="${css("height", Math.max(4, (v / Math.max(...i.hotspot.byBin)) * 100))}" class="${b === POST_PLANT ? 'pp' : ''}"></i>`).join('')}</div>
      <p class="counter"><b>How to beat it:</b> ${esc(i.counter)}</p>
    </article>`).join('') : `<div class="card muted">No repeated spot in this layer yet (a card needs 5 or more rounds). Try another layer, side or time window.</div>`;
  byId('insights').querySelectorAll<HTMLElement>('.insight').forEach((el) => el.addEventListener('click', () => {
    const h = ins[Number(el.dataset.k)].hotspot;
    state.focus = state.focus === h ? null : h;
    if (state.focus) { const w = peakWindow(h); state.bin = w.from === w.to ? w.from : -1; }
    render();
  }));
}

function renderOp(S?: SideAgg) {
  if (!S || !S.op.holders.length) { byId('op').innerHTML = `<h3>Operator profile</h3><p class="muted">No Operator buys on this side.</p>`; return; }
  const map = state.maps[state.map];
  const rows = S.op.holders.slice(0, 4).map((h) => {
    const spots = S.op.byPlayer[h.name] ?? [];
    const top = spots[0];
    const where = top ? `${placeName(top.x, top.y, map, state.meta[state.map])} · ${top.rounds}/${h.rounds} Op rounds, ${Math.round(peakWindow(top).share * 100)}% ${windowLabel(peakWindow(top).from, peakWindow(top).to)}` : 'no repeated spot yet';
    return `<tr><td><b>${esc(h.name)}</b><small>${Object.keys(h.agent).map(cap).join(', ')}</small></td><td>${h.rounds}/${h.played}</td><td>${esc(where)}</td></tr>`;
  }).join('');
  byId('op').innerHTML = `<h3>Operator profile <small>${S.op.rounds}/${S.rounds} rounds with an Op</small></h3>
    <table><thead><tr><th>Player</th><th>Op buys</th><th>Favourite spot</th></tr></thead><tbody>${rows}</tbody></table>`;
}

/** The one-page game plan for the current team and map. */
async function openPlan() {
  if (!state.file || !state.team) return;
  const T = state.team, mi = T.maps[state.map];
  // The plan is for the next match, so it uses the current lineup's maps whenever that view exists.
  const lineup = !!mi.roster;
  let file = state.file;
  if (lineup && !rosterOn()) {
    const key = `${T.id}/${state.map}.roster`;
    file = cache.get(key) ?? (await getJSON<TeamMapFile>(`/agg/${key}.json`)); cache.set(key, file);
  }
  const m = lineup ? mi.roster! : mi;
  const vsWho = file.sides.defender?.circuit ?? file.sides.attacker?.circuit;
  const others = vsWho === 'vct' ? 'the other VCT teams' : vsWho === 'gc' ? 'the other Game Changers teams' : 'the other teams';
  const p = gamePlan(file, state.maps[state.map], state.meta[state.map], current());
  byId('plan-body').innerHTML = `<header><span class="reel"></span><div><h2>Game plan: ${esc(T.name)} on ${cap(state.map)}</h2>
      <p class="muted">${p.rounds} rounds · ${m.games} maps · ${m.first} → ${m.last}${lineup ? ' · current lineup only' : ''} · every habit compared with ${others} and checked on separate matches</p></div></header>
    <div class="plan-cols">${p.sections.map((s) => `<section><h3>${esc(s.title)}</h3><ol>${s.lines.map((l) => `<li><span class="ptag">${esc(l.tag ?? '')}</span><div><b>${esc(l.text)}</b>${l.sub ? `<small>${esc(l.sub)}</small>` : ''}</div></li>`).join('')}</ol></section>`).join('')}</div>
    <p class="muted foot-note">Ghost Tape · GRID esports data, aggregates only · "×" = how many times more often than ${others} on this map and side.</p>`;
  (byId('plan') as HTMLDialogElement).showModal();
}

// ---------- canvas ----------
function draw() {
  const cv = byId('map-canvas') as HTMLCanvasElement;
  const wrap = cv.parentElement!;
  // On phones the wrapper grows with the canvas, so size by width alone.
  const size = matchMedia('(max-width: 640px)').matches ? wrap.clientWidth : Math.min(wrap.clientWidth, wrap.clientHeight);
  const dpr = devicePixelRatio || 1;
  cv.width = cv.height = Math.round(size * dpr); cv.style.width = cv.style.height = `${size}px`;
  const g = cv.getContext('2d')!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, size, size);
  const map = state.maps[state.map]; if (!map) return;
  const meta = state.meta[state.map];
  const P = fitted(projector(map, meta, 1), map, size);
  // Map from the data itself: every cell where players have stood, fought or cast.
  const oN = map.outlineN, ow = (map.bounds.maxX - map.bounds.minX) / oN;
  const oPx = P.scale * ow + 0.6;
  for (const [c, v] of map.outline) {
    const [wx, wy] = cellWorld(c, map, oN);
    const [px, py] = P.to(wx, wy);
    g.fillStyle = `rgba(150,170,200,${0.10 + (v / 255) * 0.24})`;
    g.fillRect(px - oPx / 2, py - oPx / 2, oPx, oPx);
  }
  const S = sideAgg(); const L = S?.layers[state.layer];
  const col = LAYERS.find((l) => l.id === state.layer)!.color;
  if (S && L) {
    const n = 64, gs = P.scale * ((map.bounds.maxX - map.bounds.minX) / n);
    const cells = new Map<number, number>();
    const bins = state.bin < 0 ? [...Array(NBINS).keys()] : [state.bin];
    // Ghost presence is everywhere over a whole round, so its whole-round view shows each cell's busiest window.
    const ghost = state.layer === 'ghost';
    for (const b of bins) for (const [c, v] of L.grids[b]) cells.set(c, (cells.get(c) ?? 0) + (ghost && bins.length > 1 ? v / bins.length : v));
    // Brightness is absolute (share of the side's rounds), not relative to the view's maximum, so a cell seen in one
    // round stays faint even in a sparse time window.
    // Ghost whole round: the average window, with a floor so places they merely pass through stay dark.
    const ref = S.rounds * (ghost ? (state.bin < 0 ? 0.25 : 0.5) : state.bin < 0 ? 0.3 : 0.12);
    const floor = ghost && state.bin < 0 ? S.rounds * 0.04 : 0;
    for (const [c, v] of cells) {
      if (v < floor) continue;
      const [wx, wy] = cellWorld(c, map, n);
      const [cx, cy] = P.to(wx, wy);
      const a = v < 2 ? 0.1 : Math.min(1, 0.12 + (v / ref) * 0.88);
      const grad = g.createRadialGradient(cx, cy, 0, cx, cy, gs * 1.6);
      grad.addColorStop(0, `rgba(${col},${a})`); grad.addColorStop(1, `rgba(${col},0)`);
      g.fillStyle = grad; g.fillRect(cx - gs * 1.6, cy - gs * 1.6, gs * 3.2, gs * 3.2);
    }
    // hotspots with evidence
    // Rings are exactly the insight cards, with the same numbers.
    const drawn: [number, number][] = [];
    const boxes: [number, number, number, number][] = []; // label rectangles already placed
    for (const ins of insightsFor(S, state.layer)) {
      const h = ins.hotspot;
      const [px, py] = P.to(h.x, h.y);
      if (drawn.some(([x, y]) => Math.hypot(x - px, y - py) < h.r * gs)) continue; // same spot, another window: one ring
      drawn.push([px, py]);
      const inBin = state.bin < 0 ? ins.n : h.byBin[state.bin];
      const r = h.r * gs;
      g.lineWidth = state.focus === h ? 3 : 1.5;
      g.strokeStyle = state.focus === h ? '#fff' : `rgba(${col},0.9)`;
      g.setLineDash(inBin ? [] : [4, 4]);
      g.beginPath(); g.arc(px, py, r, 0, Math.PI * 2); g.stroke(); g.setLineDash([]);
      const label = state.bin < 0 ? `${ins.n}/${ins.of}${ins.lift !== undefined ? ' · ' + liftLabel(ins.lift) : ''}` : `${inBin}/${h.of} · ${binLabel(state.bin)}`;
      g.font = '600 12px "JetBrains Mono", monospace';
      const tw = g.measureText(label).width;
      // Keep the label on the canvas: flip it to the left of the ring near the right edge, below it near the top.
      const lx = px + r * 0.7 + tw + 10 > size ? px - r * 0.7 - tw - 10 : px + r * 0.7;
      let ly = Math.max(0, py - r * 0.7 - 16);
      const hit = (y: number) => boxes.some(([x0, y0, w0, h0]) => lx < x0 + w0 && lx + tw + 10 > x0 && y < y0 + h0 && y + 18 > y0);
      for (let k = 0; k < 6 && hit(ly); k++) ly += 20; // nudge down until it no longer overlaps another label
      boxes.push([lx, ly, tw + 10, 18]);
      g.fillStyle = 'rgba(8,10,16,0.85)'; g.fillRect(lx, ly, tw + 10, 18);
      g.fillStyle = inBin ? '#fff' : '#889'; g.fillText(label, lx + 5, ly + 13);
    }
  }
  // site letters (callouts when available, else plant clusters)
  const sites = meta ? meta.callouts.filter((c) => c.region === 'Site').map((c) => ({ x: c.x, y: c.y, label: c.superRegion })) : map.sites.map((s, i) => ({ x: s.x, y: s.y, label: s.label || 'ABC'[i] }));
  g.textAlign = 'center';
  for (const s of sites) {
    const [px, py] = P.to(s.x, s.y);
    g.font = '700 26px "Space Grotesk", sans-serif'; g.fillStyle = 'rgba(255,255,255,0.8)';
    g.fillText(s.label, px, py + 9);
  }
  g.textAlign = 'left';
  byId('empty').textContent = S ? '' : 'No data for this side.';
  byId('legend').innerHTML = `<span style="--c: rgb(${col})"></span>${state.bin < 0 ? 'whole round' : binLabel(state.bin)} · brighter = more of their rounds · rings = the cards (rounds / of, × league rate)`;
}
/** World -> canvas. Uses the in-game minimap transform when known, so maps face the way coaches know them. */
function projector(map: MapInfo, meta: MapMeta | undefined, size: number) {
  if (meta) {
    const { xMultiplier: xm, yMultiplier: ym, xScalarToAdd: xa, yScalarToAdd: ya } = meta;
    return { scale: Math.abs(xm) * size, to: (x: number, y: number): [number, number] => [(y * xm + xa) * size, (x * ym + ya) * size] };
  }
  const b = map.bounds, k = size / (b.maxX - b.minX);
  return { scale: k, to: (x: number, y: number): [number, number] => [(x - b.minX) * k, size - (y - b.minY) * k] };
}
/** Fit the map's real extent (its outline cells) to the canvas with a small margin. */
const fitCache = new Map<string, { minU: number; minV: number; span: number }>();
function fitted(unit: ReturnType<typeof projector>, map: MapInfo, size: number) {
  const key = state.map;
  let f = fitCache.get(key);
  if (!f) {
    let minU = Infinity, minV = Infinity, maxU = -Infinity, maxV = -Infinity;
    for (const [c] of map.outline) {
      const [u, v] = unit.to(...cellWorld(c, map, map.outlineN));
      minU = Math.min(minU, u); maxU = Math.max(maxU, u); minV = Math.min(minV, v); maxV = Math.max(maxV, v);
    }
    const span = Math.max(maxU - minU, maxV - minV) * 1.08;
    f = { minU: (minU + maxU) / 2 - span / 2, minV: (minV + maxV) / 2 - span / 2, span };
    fitCache.set(key, f);
  }
  const k = size / f.span;
  return { scale: unit.scale * k, to: (x: number, y: number): [number, number] => { const [u, v] = unit.to(x, y); return [(u - f!.minU) * k, (v - f!.minV) * k]; } };
}
function cellWorld(c: number, map: MapInfo, n: number): [number, number] {
  const b = map.bounds, i = c % n, j = Math.floor(c / n);
  return [b.minX + ((i + 0.5) / n) * (b.maxX - b.minX), b.minY + ((j + 0.5) / n) * (b.maxY - b.minY)];
}

/** An inline percentage style, e.g. css('width', 42) -> "width:42%". */
const css = (prop: string, pctValue: number) => `${prop}:${Math.round(pctValue * 10) / 10}%`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

boot().catch((e) => { byId('empty').textContent = `Could not load data: ${e.message}`; });
