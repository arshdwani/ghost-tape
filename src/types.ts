export type Circuit = 'vct' | 'gc';
export type Side = 'attacker' | 'defender';
export type LayerId = 'ghost' | 'contact' | 'death' | 'opening' | 'utility' | 'op';
export interface Bounds { minX: number; minY: number; maxX: number; maxY: number }
export interface Site { x: number; y: number; plants: number; label: string }
export type BuyFilter = 'all' | 'pistol' | 'eco' | 'force' | 'full';
export interface SiteHits { rounds: number; won: number; planted: number; sites: Record<string, { n: number; won: number; t: number; t25: number; t75: number }> }
export interface MapInfo { bounds: Bounds; outlineN: number; outline: [number, number][]; rounds: number; sites: Site[]; siteHits?: Record<Side, Record<BuyFilter, SiteHits>>; siteHitsByCircuit?: Partial<Record<Circuit, Record<Side, Record<BuyFilter, SiteHits>>>> }
export interface MapSpan { attacker: number; defender: number; games: number; first: string; last: string }
/** Per map: all rounds, plus the current lineup's subset when it differs (sameRoster: one lineup throughout). */
export interface TeamMapIndex extends MapSpan { events: string[]; roster?: MapSpan; sameRoster?: true; rosterGames?: number }
export interface TeamIndex { id: string; name: string; maps: Record<string, TeamMapIndex>; roster?: { names: string[]; since: string } }
export type Scope = 'all' | 'roster';
export interface Hotspot {
  c: number; x: number; y: number; r: number; rounds: number; of: number; byBin: number[]; players: Record<string, number>;
  masks: [number, number][]; won: number; tags?: Record<string, number>; agent?: string; agentRounds?: number; league?: number; leagueAgent?: number;
  cv?: number; rep?: boolean; // held-out rate (found in one half of the team's matches, measured on the other) and whether both halves found it
}
export interface Layer { grids: [number, number][][]; binRounds: number[]; hotspots: Hotspot[]; abilities?: Record<string, number>; live?: [number, number][] /* ghost: [rounds live at window start, won] */; siteHold?: Record<string, [number, number, number]>[] /* ghost: per window, site -> [rounds with a player near it, live rounds, league share] */ }
export interface SideAgg {
  circuit?: Circuit; // the league this team is compared with
  rounds: number; won: number;
  layers: Partial<Record<LayerId, Layer>>;
  op: { rounds: number; holders: { name: string; rounds: number; played: number; agent: Record<string, number> }[]; byPlayer: Record<string, Hotspot[]> };
  comps: [string, number][];
  siteHits?: Record<BuyFilter, SiteHits>;
}
export interface TeamMapFile { team: string; map: string; sides: Partial<Record<Side, SideAgg>> }
export interface Callout { name: string; region: string; superRegion: string; x: number; y: number }
export interface MapMeta { name: string; xMultiplier: number; yMultiplier: number; xScalarToAdd: number; yScalarToAdd: number; callouts: Callout[] }
