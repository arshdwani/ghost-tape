// GameTracker: a state machine over one GRID VALORANT series feed.
// Emits one EventRec per action-phase event (damage dealt, kill, death, ability cast, plant) and one RoundRec per round.

export type Kind = 'dmg' | 'kill' | 'death' | 'cast' | 'plant';
export interface EventRec {
  sid: string; gid: string; map: string; r: number;
  t: number;            // seconds since the end of freeze time (the action phase starts at 0)
  team: string; side: 'attacker' | 'defender'; pid: string; agent: string;
  kind: Kind; w: string; // weapon for dmg/kill/death (the killer's weapon for death), ability id for cast
  x: number; y: number;
  vx?: number; vy?: number; // aim direction (casts, from the ability supplement)
  fk?: 1;                // first kill / first death of the round
}
export interface RoundPlayer { pid: string; name: string; agent: string; primary: string; lv?: number /* loadout value at buy end */ }
export interface RoundTeam { id: string; name: string; side: 'attacker' | 'defender'; won: boolean; players: RoundPlayer[] }
export interface RoundRec {
  sid: string; event: string; gid: string; map: string; patch?: string; r: number;
  start: string; dur: number;
  teams: RoundTeam[];
  plant?: { t: number; x: number; y: number; team: string };
}

type Cast = { x: number; y: number; vx: number; vy: number; quality: string };
/** Position samples of every live player in one round: pid -> flat [t*10, x, y, t*10, x, y, ...] (integers). */
export interface TrackRec { gid: string; r: number; p: Record<string, number[]> }
type Sink = { onEvent: (e: EventRec) => void; onRound: (r: RoundRec) => void; onTrack?: (t: TrackRec) => void };
/** Minimum seconds between two position samples of one player. */
export const TRACK_STEP = 2;

const SIDEARMS = new Set(['classic', 'shorty', 'frenzy', 'ghost', 'sheriff', 'bandit']);
export const GUNS = new Set([...SIDEARMS, 'stinger', 'spectre', 'bucky', 'judge', 'bulldog', 'guardian', 'phantom', 'vandal', 'marshal', 'outlaw', 'operator', 'ares', 'odin']);
export function primaryWeapon(items: { id: string }[] | undefined): string {
  for (const it of items ?? []) if (GUNS.has(it.id) && !SIDEARMS.has(it.id)) return it.id;
  return (items ?? []).find((it) => SIDEARMS.has(it.id))?.id ?? '';
}

interface Live {
  gid: string; map: string; r: number; startMs: number;
  teams: RoundTeam[];
  player: Map<string, { team: string; side: 'attacker' | 'defender'; agent: string }>;
  plant?: RoundRec['plant'];
  winner?: string;
  firstKillSeen: boolean;
  lastDmg: Map<string, number>;
  track: Map<string, number[]>;   // pid -> flat samples
  lastSample: Map<string, number>;
}

export class GameTracker {
  private live: Live | null = null;
  private gid = ''; private map = '';
  private readonly sid: string; private readonly event: string;
  private casts: Map<string, Cast>; private sink: Sink;
  constructor(sid: string, event: string, casts: Map<string, Cast>, sink: Sink) {
    this.sid = sid; this.event = event; this.casts = casts; this.sink = sink;
  }

  envelope(env: { occurredAt: string; events: any[] }) {
    const ms = Date.parse(env.occurredAt);
    for (const ev of env.events) this.event1(ev, ms);
  }

  private event1(ev: any, ms: number) {
    if (ev.includesFullState && ev.seriesState?.games?.length) {
      const g = ev.seriesState.games[ev.seriesState.games.length - 1];
      this.gid = g.id; this.map = g.map?.name ?? this.map;
    }
    switch (ev.type) {
      case 'grid-started-feed': this.live = null; return;
      case 'round-ended-freezetime': return this.startRound(ev, ms);
      case 'team-won-round': if (this.live) this.live.winner = String(ev.actor?.id ?? ''); return;
      case 'game-ended-round': return this.endRound(ms);
      case 'series-ended-game': this.live = null; return;
    }
    const L = this.live;
    if (!L) return;
    const t = (ms - L.startMs) / 1000;
    if (t < 0) return;
    this.sample(L, ev, t);
    const actorId = String(ev.actor?.id ?? '');
    const pos = ev.actor?.state?.game?.position;
    const who = L.player.get(actorId);
    switch (ev.type) {
      case 'player-damaged-player': {
        if (!who || !pos) return;
        const src = ev.actor?.stateDelta?.game?.damageDealtSources?.[0]?.source?.name ?? '';
        if (!GUNS.has(src)) return; // ability damage ticks (mollies etc.) are not gun contacts
        const last = L.lastDmg.get(actorId);
        if (last !== undefined && t - last < 2) return; // one contact per player per 2 s
        L.lastDmg.set(actorId, t);
        this.emit(L, { t, pid: actorId, ...who, kind: 'dmg', w: src, x: pos.x, y: pos.y });
        return;
      }
      case 'player-killed-player': {
        const wk = ev.actor?.stateDelta?.game?.weaponKills ?? {};
        const weapon = Object.keys(wk)[0] ?? '';
        const fk = !L.firstKillSeen; L.firstKillSeen = true;
        if (who && pos) this.emit(L, { t, pid: actorId, ...who, kind: 'kill', w: weapon, x: pos.x, y: pos.y, ...(fk ? { fk: 1 as const } : {}) });
        const vid = String(ev.target?.id ?? ''), vpos = ev.target?.state?.game?.position, victim = L.player.get(vid);
        if (victim && vpos) this.emit(L, { t, pid: vid, ...victim, kind: 'death', w: weapon, x: vpos.x, y: vpos.y, ...(fk ? { fk: 1 as const } : {}) });
        return;
      }
      case 'player-used-ability': {
        if (!who) return;
        const c = this.casts.get(ev.id);
        const p = c ?? pos;
        if (!p) return;
        this.emit(L, { t, pid: actorId, ...who, kind: 'cast', w: String(ev.target?.id ?? ''), x: p.x, y: p.y, ...(c ? { vx: c.vx, vy: c.vy } : {}) });
        return;
      }
      case 'player-completed-plantBomb': {
        if (!who || !pos) return;
        L.plant = { t, x: pos.x, y: pos.y, team: who.team };
        this.emit(L, { t, pid: actorId, ...who, kind: 'plant', w: 'spike', x: pos.x, y: pos.y });
        return;
      }
    }
  }

  /** Every event carries a fresh snapshot of all players; keep one sample per live player every TRACK_STEP s. */
  private sample(L: Live, ev: any, t: number) {
    const g = ev.seriesState?.games?.[ev.seriesState.games.length - 1];
    if (!g) return;
    for (const tm of g.teams ?? []) for (const p of tm.players ?? []) {
      const pos = p.position, id = String(p.id);
      if (!pos || p.alive === false || !L.player.has(id)) continue;
      const last = L.lastSample.get(id);
      if (last !== undefined && t - last < TRACK_STEP) continue;
      L.lastSample.set(id, t);
      let a = L.track.get(id); if (!a) L.track.set(id, (a = []));
      a.push(Math.round(t * 10), Math.round(pos.x), Math.round(pos.y));
    }
  }

  private emit(L: Live, e: Omit<EventRec, 'sid' | 'gid' | 'map' | 'r'>) {
    this.sink.onEvent({ sid: this.sid, gid: L.gid, map: L.map, r: L.r, ...e, t: Math.round(e.t * 10) / 10 });
  }

  private startRound(ev: any, ms: number) {
    if (this.live) this.endRound(ms); // a round without an explicit end: close it
    const g = ev.seriesState?.games?.[ev.seriesState.games.length - 1];
    if (!g) return;
    const seg = g.segments?.[g.segments.length - 1];
    const r = seg?.sequenceNumber ?? Number(String(seg?.id ?? '').replace('round-', '')) ?? 0;
    const teams: RoundTeam[] = (g.teams ?? []).map((t: any) => ({
      id: String(t.id), name: t.name, side: t.side, won: false,
      players: (t.players ?? []).map((p: any) => ({ pid: String(p.id), name: p.name, agent: p.character?.id ?? '', primary: primaryWeapon(p.inventory?.items), ...(typeof p.loadoutValue === 'number' ? { lv: p.loadoutValue } : {}) })),
    }));
    const player = new Map<string, { team: string; side: 'attacker' | 'defender'; agent: string }>();
    for (const t of teams) for (const p of t.players) player.set(p.pid, { team: t.id, side: t.side, agent: p.agent });
    this.live = { gid: g.id, map: g.map?.name ?? this.map, r, startMs: ms, teams, player, firstKillSeen: false, lastDmg: new Map(), track: new Map(), lastSample: new Map() };
    this.sample(this.live, ev, 0); // spawn positions
  }

  private endRound(ms: number) {
    const L = this.live;
    if (!L) return;
    this.live = null;
    for (const t of L.teams) t.won = t.id === L.winner;
    if (!L.winner) return; // incomplete round: skip
    this.sink.onTrack?.({ gid: L.gid, r: L.r, p: Object.fromEntries(L.track) });
    this.sink.onRound({ sid: this.sid, event: this.event, gid: L.gid, map: L.map, r: L.r, start: new Date(L.startMs).toISOString(), dur: Math.round((ms - L.startMs) / 100) / 10, teams: L.teams, ...(L.plant ? { plant: L.plant } : {}) });
  }

  flush() { this.live = null; }
}
