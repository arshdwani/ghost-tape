# How Ghost Tape was built: JetBrains tools and an AI workflow

Ghost Tape was built by one person working with a coding agent (Claude Code). The JetBrains tools did not sit
beside that agent: they were the agent's **checker**. Every change the agent made was inspected and tested by
WebStorm itself, through WebStorm's built-in MCP server, before it was committed.

## Who did what

| Tool | Job in this project |
|---|---|
| **WebStorm 2026.3** | The project's IDE: TypeScript, Vite, Vitest. The shared run configurations in `.idea/runConfigurations` hold the whole pipeline: *Ingest* (GRID feeds to local cache), *Aggregate* (cache to per-team aggregates), *Dev server*, and *Unit tests (Vitest)*. |
| **WebStorm MCP server** | Lets the agent use the IDE's own brain: `lint_files` runs WebStorm's full inspection set on the files the agent changed, and `execute_run_configuration` runs the test suite in WebStorm's test runner. `npm run ide:check` (`tools/ide-check.mjs`) does both in one command. |
| **WebStorm test runner** | Runs the 59 Vitest tests that pin down the statistics: round windows, league baselines within each circuit, held-out lift (halves split by match), live-round denominators, buy types, site hits, the game plan. |
| **JetBrains Air** | Lists every agent session working on the project (its *Agent Sessions* window, grouped by project), so the work of a coding agent sits next to the code, tests and Git in one IDE. |

## The loop

1. The agent writes or changes code (statistics in `ingest/`, sentences in `src/insights.ts`, the plan in
   `src/plan.ts`).
2. `tsc` and Vitest run locally.
3. **WebStorm checks it**: the agent calls `lint_files` through the MCP server and fixes every finding, then
   runs the *Unit tests (Vitest)* configuration in WebStorm's runner.
4. Only then is the change committed.

## What the IDE caught that the compiler did not

These are real findings from WebStorm's inspections during the build. `tsc` passed on every one of them.

- **Ignored promises.** Two async loaders called from event handlers without anyone awaiting them. They are now
  marked as deliberate fire-and-forget (`void load()`), so a reader knows it is intended.
- **Unused import** left behind by a refactor in the aggregation step.
- **Fields that should be readonly** in the GRID event tracker (`sid`, `event`), now enforced.
- **A helper named `$`** that WebStorm read as jQuery, raising 14 "duplicated selector" warnings. It was renamed
  to `byId` instead of silencing the inspection, so the code says what it is.
- **Inline styles built inside HTML template strings** (`style="height:${v}%"`) that WebStorm's CSS injection
  could not parse. They now go through a small `css()` helper.
- **Half-pixel font sizes** (`10.5px`) that render differently across browsers, and a CSS custom property
  (`--c`) with no fallback. Both fixed.

## What an agent session caught

One example shows how the loop pays off. An agent session (Claude Code, listed in Air's *Agent Sessions* window
under this project) was given one job: write edge-case tests for the game plan's "light site" rule, and fix the
code, not the test, if a test fails.

Two of its new tests failed. The rule is meant to name a site as "light early" only with 20 or more live rounds
behind it. But it compared that floor against live rounds summed over three time windows, and a round that is live
in all three counts three times. So 8 real rounds could pass as 24. The agent changed the floor to the distinct
live-round count and kept the tests.

This was not a corner case. Over the real data, **177 of 967 defense views (18%)** had been naming a light site
from fewer than 20 real rounds. That is the kind of claim a coach would act on, so it had to be right.

Result: **0 inspection problems in all 15 source files** and **54/54 tests passing in WebStorm's runner**
(`npm run ide:check`).

## Reproduce it

```bash
npm install
npm test                 # Vitest from the command line
npm run ide:check        # the same suite plus every inspection, run by WebStorm via its MCP server
```

`ide:check` needs WebStorm open on this folder with *Settings → Tools → MCP Server* enabled; set `WS_MCP_URL` if
your port differs from the default in the script.
