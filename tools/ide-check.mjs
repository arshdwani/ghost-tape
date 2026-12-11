// ide-check: run WebStorm's own inspections and its Vitest runner on this project, through WebStorm's MCP server.
// This is how the coding agent (Claude Code) checks every change with the IDE rather than with its own guesses.
//
// Usage: open the project in WebStorm 2026.3+, enable Settings > Tools > MCP Server, then
//   WS_MCP_URL=http://127.0.0.1:<port>/stream npm run ide:check
// The port is shown in the MCP Server settings page.
import { readdirSync, statSync, readFileSync, existsSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const URL_ = process.env.WS_MCP_URL ?? 'http://127.0.0.1:64542/stream';
const ROOT = resolve(import.meta.dirname, '..');
let sid = null, id = 0;

async function rpc(method, params, notify = false) {
  const body = notify ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', id: ++id, method, params };
  const r = await fetch(URL_, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(sid ? { 'mcp-session-id': sid } : {}) },
    body: JSON.stringify(body),
  });
  sid = r.headers.get('mcp-session-id') ?? sid;
  if (notify) return null;
  const t = await r.text();
  const m = t.match(/^data: (.*)$/m);
  return JSON.parse(m ? m[1] : t);
}
const call = async (name, args) => {
  const r = await rpc('tools/call', { name, arguments: { projectPath: ROOT, ...args } });
  if (r.error || r.result?.isError) throw new Error(`${name}: ${JSON.stringify(r.error ?? r.result.content)}`);
  return r.result;
};

function files(dir, ext) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p, ext) : ext.some((e) => p.endsWith(e)) ? [relative(ROOT, p)] : [];
  });
}

await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'ghost-tape-ide-check', version: '1' } });
await rpc('notifications/initialized', {}, true);

// 1. Inspections: every source file, with the IDE's full inspection set.
const targets = [...files(join(ROOT, 'src'), ['.ts', '.css']), ...files(join(ROOT, 'ingest'), ['.ts']), ...files(join(ROOT, 'test'), ['.ts']), 'index.html'];
const lint = JSON.parse((await call('lint_files', { files: targets })).content[0].text);
let problems = 0;
for (const f of lint.items) for (const p of f.problems) { problems++; console.log(`${f.filePath}:${p.line} ${p.severity} ${p.inspectionId}: ${p.description}`); }
console.log(`inspections: ${problems} problem(s) in ${targets.length} files`);

// 2. Tests: the shared "Unit tests (Vitest)" run configuration, in WebStorm's test runner.
const run = JSON.parse((await call('execute_run_configuration', { configurationName: 'Unit tests (Vitest)', timeout: 90000 })).content[0].text);
// The tool result is truncated for long runs; WebStorm also writes the full log to disk.
const out = run.fullOutputPath && existsSync(run.fullOutputPath) ? readFileSync(run.fullOutputPath, 'utf8') : run.output ?? '';
const started = (out.match(/##teamcity\[testStarted/g) ?? []).length, failed = (out.match(/##teamcity\[testFailed/g) ?? []).length;
console.log(`WebStorm test runner: exit ${run.exitCode}, ${failed ? `${failed} failed` : 'no failures'}${started ? ` (${started} tests)` : ''}`);
process.exit(problems || failed || run.exitCode ? 1 : 0);
