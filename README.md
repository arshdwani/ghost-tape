# Ghost Tape

**VALORANT opponent tendencies on a round clock.** Pick an opponent, a map and a side, then step through the
round: Ghost Tape shows where that team usually is *at that moment of the round*, and states each habit as a
sentence with its evidence and a way to beat it.

> "NRG has a player at C Waterfall between 40–50s in 37/99 defense rounds still going then (37%).
> Other VCT teams: 18% (1.8× the league, measured on other matches)."
>
> How to beat it: "Expect someone at C Waterfall between 40–50s. Time the hit around it: clear it with utility, or
> hit the other site while it's held."

Built for the Cloud9 x JetBrains *Sky's The Limit 2026* hackathon (Category 1: VALORANT scouting).

**Live demo: https://ghost-tape-pi.vercel.app** (for the hackathon's judges and organizers: the password is in the
Devpost testing instructions) · Video: https://youtu.be/0fPzp3gTJY8

The hosted demo is password-protected because the GRID data licence allows results derived from the data to be shown
only to the hackathon's judges and organizers. Anyone else can watch the video, or run Ghost Tape locally with their
own copy of the hackathon data (see [Run it](#run-it)).

## The coach's question

A coach preparing for an opponent wants to know what that team *repeats*, and when. Scrubbing VODs answers it
slowly and anecdotally. Ghost Tape answers it from every round in the GRID data and says how sure it is.

## What it does

- **Round clock.** Nine windows (0–10s … 75s+, and after the plant). Press ▶ to play a team's typical round.
- **Layers.** Positions (where their players stand), contacts (gun damage dealt), opening duels, sentinel and
  trap utility, Operator, deaths.
- **Habit cards.** Each card is one sentence with the evidence: rounds out of rounds, the share for the rest of the
  league on the same map and side, and a counter ("Expect someone at C Window between 0–10s. Clear it with
  utility before you commit there, or hit where they are not.").
- **Site hits by buy type.** Where they plant on full buys, pistols and ecos, how early, and how often they win
  it from there; on defense, the site they hold worst after the plant.
- **Game plan.** One printable page per opponent and map: the site they leave light early, their top habits
  on each side that held up in both halves of their matches, site hits by buy, their Operator player.
- **Current lineup.** Rebuild every view from only the maps the team's latest lineup played.
- **Self-scout.** One click runs the same lens on Cloud9.

## Why the numbers can be trusted

- **Rounds, not events.** Every count is distinct rounds, so one long fight can't make a habit.
- **League baseline.** Each habit is compared with the other teams of its own circuit (VCT with VCT, Game Changers
  with Game Changers) on the same map and side. A spot everyone
  uses is shown as "everyone does it", not as a habit.
- **Checked on other matches.** A team's matches on a map alternate between two halves; a spot is found in one
  half and measured in the other, so the "×" on a card is not inflated by the search that found it. A spot only
  one half finds is marked as possible noise.
- **Fair denominators.** A habit at 60s is measured against the rounds still going at 60s, not all rounds.
- **Sample-size grades.** Fewer than 6 rounds is a hint, not a habit, and the card says so.

## How it works

```
GRID series (zstd JSONL) ──ingest──▶ data-cache/ (rounds, events, position tracks)
                         ──aggregate──▶ public/agg/ (per team, map and side; league baselines)
                                        ──▶ static web app (Vite + TypeScript + Canvas)
```

- `ingest/`: streams each series and keeps compact per-round records, including a position sample for every live
  player every 2 seconds.
- `ingest/aggregate.ts`: hotspots per layer and time window, league bitsets, cross-fitting, site hits, rosters.
- `src/`: the app. `insights.ts` turns hotspots into sentences and counters; `plan.ts` builds the game plan.
- `test/`: 59 Vitest tests for the statistics and the wording.

## Run it

The GRID data is licensed for the hackathon only, so neither it nor anything derived from it is in this repo.
With the hackathon data on disk:

```bash
npm install
STL_DATA_DIR=/path/to/stl-hackathon-2026-grid-starter npm run ingest   # ~11 min, writes data-cache/
npm run aggregate                                                       # ~1 min, writes public/agg/
npm run dev                                                             # http://localhost:5179
npm test
```

Node 24 or newer (it runs TypeScript and zstd natively).

## Built with JetBrains tools

WebStorm was the IDE and the coding agent's checker: once `npm run ide:check` existed, every change was inspected
and tested by WebStorm through its MCP server (the first engine commits predate it). JetBrains Air lists the agent sessions. See [docs/TOOLING.md](docs/TOOLING.md).

## License

MIT, see [LICENSE](LICENSE). Ghost Tape is a fan-made tool. It is not endorsed by Riot Games and uses no Riot art:
map outlines are drawn from the match data itself, and place names ("A Tree", "C Window") come from the public map
metadata at valorant-api.com (refresh with `node ingest/callouts.ts`).
