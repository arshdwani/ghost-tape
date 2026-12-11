// Ghost Tape ingest: streams every GRID VALORANT series (zstd JSONL) and writes compact, LOCAL-ONLY records.
// Output: app/data-cache/events.ndjson and app/data-cache/rounds.ndjson (git-ignored: derived from licensed data).
// Usage: STL_DATA_DIR=../../../contests-data/stl-hackathon-2026-grid-starter node ingest/ingest.ts [--limit N] [--series ID]
import { createReadStream, createWriteStream, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { createZstdDecompress } from 'node:zlib';
import { createInterface } from 'node:readline';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { parseCsv } from './csv.ts';
import { GameTracker, type EventRec, type RoundRec } from './tracker.ts';

const DATA = resolve(process.env.STL_DATA_DIR ?? join(homedir(), 'Developer/contests-data/stl-hackathon-2026-grid-starter'));
const OUT = resolve(process.env.STL_CACHE_DIR ?? join(import.meta.dirname, '../data-cache'));
mkdirSync(OUT, { recursive: true });

const args = process.argv.slice(2);
const limit = args.includes('--limit') ? Number(args[args.indexOf('--limit') + 1]) : Infinity;
const only = args.includes('--series') ? args[args.indexOf('--series') + 1] : null;

type SeriesRow = { series_id: string; event: string; stage: string; scheduled_start: string; teams: string; file: string; ability_supplement: string };
const series = parseCsv<SeriesRow>(readFileSync(join(DATA, 'val/series.csv'), 'utf8'));

// GRID's validity flag per game (meta/games.csv), so invalid sessions are skipped.
type GameRow = { title: string; series_id: string; game_id: string; patch: string; session_valid: string };
const games = parseCsv<GameRow>(readFileSync(join(DATA, 'meta/games.csv'), 'utf8')).filter((g) => g.title === 'val');
const gameValid = new Map(games.map((g) => [g.game_id, g.session_valid === 'True']));
const gamePatch = new Map(games.map((g) => [g.game_id, g.patch]));

async function* lines(path: string): AsyncGenerator<string> {
  const rl = createInterface({ input: createReadStream(path).pipe(createZstdDecompress()), crlfDelay: Infinity });
  for await (const line of rl) if (line) yield line;
}

type Cast = { x: number; y: number; vx: number; vy: number; quality: string };
async function loadSupplement(path: string): Promise<Map<string, Cast>> {
  const m = new Map<string, Cast>();
  if (!path.endsWith('.zst') || !existsSync(path)) return m; // some series have no supplement
  for await (const line of lines(path)) {
    const s = JSON.parse(line);
    const p = s.interpolated?.position, v = s.interpolated?.view;
    if (p && v) m.set(s.grid_event_id, { x: p.x, y: p.y, vx: v.x, vy: v.y, quality: s.quality });
  }
  return m;
}

const evOut = createWriteStream(join(OUT, 'events.ndjson'));
const rdOut = createWriteStream(join(OUT, 'rounds.ndjson'));
const trOut = createWriteStream(join(OUT, 'tracks.ndjson'));
let nSeries = 0, nEvents = 0, nRounds = 0;
const t0 = Date.now();

for (const row of series) {
  if (only && row.series_id !== only) continue;
  if (nSeries >= limit) break;
  const feed = join(DATA, row.file);
  if (!existsSync(feed)) continue;
  try {
  const casts = await loadSupplement(row.ability_supplement ? join(DATA, row.ability_supplement) : '');
  const tracker = new GameTracker(row.series_id, row.event, casts, {
    onEvent: (e: EventRec) => { evOut.write(JSON.stringify(e) + '\n'); nEvents++; },
    onRound: (r: RoundRec) => {
      if (gameValid.get(r.gid) === false) return;
      r.patch = gamePatch.get(r.gid) ?? '';
      rdOut.write(JSON.stringify(r) + '\n'); nRounds++;
    },
    onTrack: (t) => { if (gameValid.get(t.gid) !== false) trOut.write(JSON.stringify(t) + '\n'); },
  });
  for await (const line of lines(feed)) tracker.envelope(JSON.parse(line));
  tracker.flush();
  } catch (err) { console.warn(`skipped series ${row.series_id}: ${(err as Error).message}`); continue; }
  nSeries++;
  if (nSeries % 25 === 0) console.log(`${nSeries} series, ${nRounds} rounds, ${nEvents} events, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
evOut.end(); rdOut.end(); trOut.end();
console.log(`done: ${nSeries} series, ${nRounds} rounds, ${nEvents} events in ${((Date.now() - t0) / 1000).toFixed(0)} s -> ${OUT}`);
