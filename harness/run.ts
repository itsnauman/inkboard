// M0 bake-off: run the perceive and assemble stages on sample pages with one or
// more vision models and report how much of each page could be placed legally.
//
//   node --env-file=.env harness/run.ts --models a/b,c/d --pages "capablanca:29-34;digital:1"
//
// Page renders, tokens and model readings are cached under harness/out, so
// re-running after a change to the assembler costs nothing.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { assemble, summarize, type Assembly, type AssemblyStats } from '../src/assemble/assemble.ts';
import { cleanSan } from '../src/assemble/board.ts';
import { DEFAULT_EFFORT, DEFAULT_MODEL, type ReasoningEffort } from '../src/perceive/openrouter.ts';
import {
  PIPELINE_VERSION,
  PREPARE_VERSION,
  preparePage,
  readPreparedPage,
  rereadDiagram,
  rereadMove,
  type PageResult,
  type PreparedPage,
} from '../src/perceive/pipeline.ts';
import { MOVE_PROMPT_VERSION } from '../src/perceive/prompt.ts';
import { MOVE_REREADS_PER_PASS, placedMoves, recheckDiagrams, recheckMoves, repairLocally, type MoveRecheckResult } from '../src/perceive/recheck.ts';
import type { PagePerception, Token } from '../src/perceive/types.ts';
import { BOOKS, popplerSource, stopOcr } from './pdf.ts';
import { reportHtml, type ReportPage } from './report.ts';

const OUT = 'harness/out';

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

const MODELS = arg('models', DEFAULT_MODEL).split(',');
const PAGES = arg('pages', 'capablanca:29-34,175-179;digital:1-2');
const CONCURRENCY = Number(arg('concurrency', '4'));
const REASONING = arg('reasoning', DEFAULT_EFFORT) as ReasoningEffort;
/** Model and effort for the per-diagram call; default: same model as the page call. */
const DIAGRAM_MODEL = arg('diagram-model', '');
const DIAGRAM_REASONING = arg('diagram-reasoning', DEFAULT_EFFORT) as ReasoningEffort;

const slug = (model: string, effort: string) => `${model.replace(/[^\w.-]+/g, '_')}@${effort}`;

interface PageJob {
  book: string;
  page: number;
}

function parsePages(spec: string): PageJob[] {
  const jobs: PageJob[] = [];
  for (const part of spec.split(';')) {
    const [book, ranges] = part.split(':') as [string, string];
    if (!BOOKS[book]) throw new Error(`unknown book "${book}"; known: ${Object.keys(BOOKS).join(', ')}`);
    for (const range of ranges.split(',')) {
      const [a, b] = range.split('-').map(Number) as [number, number | undefined];
      for (let p = a; p <= (b ?? a); p++) jobs.push({ book, page: p });
    }
  }
  return jobs;
}

/** The model-free stage, cached on disk. */
async function prepare(job: PageJob): Promise<PreparedPage & { aspect: number }> {
  const file = `${OUT}/pages/${job.book}-${job.page}.${PREPARE_VERSION}.json`;
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  const src = popplerSource(job.book, job.page, OUT);
  const prepared = { ...(await preparePage(src)), aspect: await src.aspect() };
  writeFileSync(file, JSON.stringify(prepared));
  return prepared;
}

type Outcome = PageResult | { error: string };

/** The model stage, cached on disk per run configuration. */
async function perceive(runName: string, model: string, job: PageJob, prepared: PreparedPage): Promise<Outcome> {
  const dir = `${OUT}/readings/${runName}`;
  mkdirSync(dir, { recursive: true });
  const file = `${dir}/${job.book}-${job.page}.${PIPELINE_VERSION}.json`;
  if (existsSync(file)) {
    const cached: PageResult = JSON.parse(readFileSync(file, 'utf8'));
    // Readings saved before diagrams carried their doubt: derive it from the saved checks.
    for (const d of cached.perception.diagrams) {
      const check = cached.checks.find((c) => c.id === d.id);
      if (check && (check.mismatches || check.problems.length)) d.doubtful = true;
    }
    return cached;
  }
  try {
    const result = await readPreparedPage(popplerSource(job.book, job.page, OUT), prepared, job.page, {
      apiKey: process.env.OPEN_ROUTER_KEY!,
      model,
      reasoningEffort: REASONING,
      diagramModel: DIAGRAM_MODEL || model,
      diagramReasoningEffort: DIAGRAM_REASONING,
    });
    writeFileSync(file, JSON.stringify(result));
    const retried = result.checks.filter((c) => c.attempts > 1).length;
    console.log(
      `  ${job.book} p.${job.page}: page ${(result.pageMs / 1000).toFixed(0)}s, ${result.perception.items.length} items, ` +
        `${result.checks.length} diagrams${retried ? ` (${retried} retried)` : ''}, $${result.usage.cost.toFixed(4)}`,
    );
    return result;
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.log(`  ${job.book} p.${job.page}: FAILED ${error}`);
    return { error };
  }
}

async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!);
      }
    }),
  );
  return out;
}

/**
 * Share of moves whose tokens plausibly print that move: the token text must
 * contain the destination square. Catches the model pointing at the wrong words.
 */
function pointingScore(pages: { perception: PagePerception; tokens: Token[] }[]): { ok: number; total: number } {
  let ok = 0;
  let total = 0;
  for (const { perception, tokens } of pages) {
    const byId = new Map(tokens.map((t) => [t.id, t.text]));
    for (const item of perception.items) {
      if (item.k === 'diagram' || item.k === 'game') continue;
      const squares = cleanSan(item.m).match(/[a-h][1-8]/g);
      if (!squares) continue;
      total++;
      const printed = item.t.map((id) => byId.get(id) ?? '').join('').replace(/l/g, '1').replace(/\s/g, '');
      if (item.t.length && printed.includes(squares[squares.length - 1]!)) ok++;
    }
  }
  return { ok, total };
}

/**
 * Share of tokens that look like they contain a move (a square name) and that
 * some item points at. Low coverage means the model skipped moves. Bare square
 * mentions in prose ("the pawn on e6") are legitimately uncovered, so 100% is not expected.
 */
function coverageScore(pages: { perception: PagePerception; tokens: Token[] }[]): { ok: number; total: number } {
  let ok = 0;
  let total = 0;
  for (const { perception, tokens } of pages) {
    const pointed = new Set(perception.items.flatMap((i) => i.t));
    for (const t of tokens) {
      if (!/[a-h][1-8]/.test(t.text.replace(/l/g, '1')) || t.text.length > 12) continue;
      total++;
      if (pointed.has(t.id)) ok++;
    }
  }
  return { ok, total };
}

const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(0)}%` : '-');

async function main(): Promise<void> {
  if (!process.env.OPEN_ROUTER_KEY) throw new Error('OPEN_ROUTER_KEY is not set (expected in .env)');
  mkdirSync(`${OUT}/pages`, { recursive: true });
  mkdirSync(`${OUT}/crops`, { recursive: true });
  const jobs = parsePages(PAGES);

  console.log(`Preparing ${jobs.length} pages...`);
  const prepared: Awaited<ReturnType<typeof prepare>>[] = [];
  for (const job of jobs) prepared.push(await prepare(job));
  await stopOcr();
  const ocr = prepared.filter((p) => p.ocrMs);
  if (ocr.length) console.log(`OCR: ${ocr.length} pages, mean ${(ocr.reduce((s, p) => s + p.ocrMs, 0) / ocr.length / 1000).toFixed(1)}s per page`);
  console.log(`Diagrams found locally: ${prepared.reduce((s, p) => s + p.diagrams.length, 0)}`);

  const table: string[] = [];
  for (const model of MODELS) {
    const runName = `${slug(model, REASONING)}+diagrams-${slug(DIAGRAM_MODEL || model, DIAGRAM_REASONING)}`;
    console.log(`\n=== ${runName}`);
    const outcomes = await pool(jobs, CONCURRENCY, (job) => perceive(runName, model, job, prepared[jobs.indexOf(job)]!));
    const results = outcomes.filter((o): o is PageResult => !('error' in o));

    const reportPages: ReportPage[] = [];
    const assemblies = new Map<string, Assembly>();
    const scored: { perception: PagePerception; tokens: Token[] }[] = [];
    const perceptionDir = `${OUT}/perceptions/${runName}`;
    mkdirSync(perceptionDir, { recursive: true });
    const recheck = { reread: 0, improved: 0, cost: 0, movesGained: 0 };
    const moveCheck = { reread: 0, improved: 0, cost: 0, movesGained: 0 };
    const localCheck = { repairs: 0, movesGained: 0 };

    for (const book of [...new Set(jobs.map((j) => j.book))]) {
      const firstReading: PagePerception[] = [];
      const jobIndex = new Map<number, number>();
      let previous = -10;
      jobs.forEach((job, i) => {
        const outcome = outcomes[i]!;
        if (job.book !== book || 'error' in outcome) return;
        firstReading.push({ ...outcome.perception, gapBefore: job.page !== previous + 1 });
        jobIndex.set(job.page, i);
        previous = job.page;
      });

      // Second look at diagrams whose following moves did not replay.
      const before = placedMoves(assemble(firstReading));
      const checked = await recheckDiagrams(firstReading, new Set(), async (suspect) => {
        const file = `${OUT}/readings/${runName}/${book}-${suspect.page}.${suspect.diagramId}.recheck.${PIPELINE_VERSION}.json`;
        if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
        const page = firstReading.find((p) => p.page === suspect.page)!;
        const again = await rereadDiagram(
          popplerSource(book, suspect.page, OUT),
          prepared[jobIndex.get(suspect.page)!]!.diagrams.find((d) => d.id === suspect.diagramId)!,
          page.diagrams.find((d) => d.id === suspect.diagramId)!,
          suspect.continuation,
          { apiKey: process.env.OPEN_ROUTER_KEY!, model, diagramModel: DIAGRAM_MODEL || model },
        );
        const result = { diagram: again.diagram, cost: again.usage.cost };
        writeFileSync(file, JSON.stringify(result));
        return result;
      });
      recheck.reread += checked.reread;
      recheck.improved += checked.improved.length;
      recheck.cost += checked.cost;
      recheck.movesGained += placedMoves(checked.assembly) - before;

      // Misreadings that show only a move or two later, corrected without the model before any
      // closer look, so that the closer looks are not spent on moves that fail only because of them.
      const localTried = new Set<string>();
      const early = await repairLocally(checked.pages, new Set(), undefined, false);
      for (const r of early.repairs) console.log(`  ${book} p.${r.page}: item ${r.index} repaired locally: ${r.was} -> ${r.now}`);
      localCheck.repairs += early.repairs.length;
      localCheck.movesGained += placedMoves(early.assembly) - placedMoves(checked.assembly);

      // Closer look at single moves that still could not be replayed, in passes as the extension makes them.
      const rereadTried = new Set<string>();
      let moved: MoveRecheckResult = { pages: early.pages, assembly: early.assembly, reread: 0, improved: [], cost: 0 };
      for (let pass = 0; pass === 0 || moved.reread >= MOVE_REREADS_PER_PASS; pass++) {
        const before = moved;
        moved = await recheckMoves(before.pages, rereadTried, async (suspect) => {
          const file = `${OUT}/readings/${runName}/${book}-${suspect.page}.move${suspect.index}.${PIPELINE_VERSION}.${MOVE_PROMPT_VERSION}.json`;
          if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
          const item = before.pages.find((p) => p.page === suspect.page)!.items[suspect.index]!;
          const again = await rereadMove(popplerSource(book, suspect.page, OUT), prepared[jobIndex.get(suspect.page)!]!, item, suspect, {
            apiKey: process.env.OPEN_ROUTER_KEY!,
            model,
          });
          const result = again ? { m: again.m, cost: again.usage.cost } : null;
          writeFileSync(file, JSON.stringify(result));
          if (again) {
            const choices = suspect.candidates ? ` (choices: ${suspect.candidates.join(', ')})` : '';
            console.log(`  ${book} p.${suspect.page}: ${suspect.label} re-read as "${again.m}"${choices}`);
          }
          return result;
        });
        moveCheck.reread += moved.reread;
        moveCheck.improved += moved.improved.length;
        moveCheck.cost += moved.cost;
      }
      moveCheck.movesGained += placedMoves(moved.assembly) - placedMoves(early.assembly);

      // Misreadings that only show a move or two later, corrected without the model.
      const local = await repairLocally(moved.pages, localTried);
      for (const r of local.repairs) console.log(`  ${book} p.${r.page}: item ${r.index} repaired locally: ${r.was} -> ${r.now}`);
      localCheck.repairs += local.repairs.length;
      localCheck.movesGained += placedMoves(local.assembly) - placedMoves(moved.assembly);


      for (const perception of local.pages) {
        const i = jobIndex.get(perception.page)!;
        writeFileSync(`${perceptionDir}/${book}-${perception.page}.json`, JSON.stringify(perception));
        scored.push({ perception, tokens: prepared[i]!.tokens });
        reportPages.push({
          book,
          page: perception.page,
          image: `../pages/${book}-${perception.page}-${prepared[i]!.imageSize}.jpg`,
          aspect: prepared[i]!.aspect,
          tokens: prepared[i]!.tokens,
          perception,
        });
      }
      assemblies.set(book, local.assembly);
    }

    const read = results.length || 1;
    const sum = (f: (r: PageResult) => number) => results.reduce((s, r) => s + f(r), 0);
    const lines: string[] = [];
    for (const [book, a] of assemblies) {
      const s: AssemblyStats = summarize(a.links);
      lines.push(
        `${book.padEnd(7)} moves ${String(s.placed + s.repaired).padStart(4)}/${String(s.lineMoves).padEnd(4)} placed (${pct(s.placed + s.repaired, s.lineMoves)}), ${s.repaired} repaired, ${s.unresolved} unresolved | ` +
          `plans ${s.plansWithArrows}/${s.plans} with arrows | ` +
          `diagrams ${s.diagrams}: ${s.diagramRoots} root, ${s.diagramCheckpoints} checkpoint, ${s.diagramMisread} misread, ${s.diagramUnused} unused, ${s.diagramInvalid} invalid`,
      );
    }
    const point = pointingScore(scored);
    const cover = coverageScore(scored);
    lines.push(
      `tokens whose text contains the move as read: ${point.ok}/${point.total} (${pct(point.ok, point.total)}; the rest are mostly text-layer or OCR errors the model read past) | ` +
        `square-bearing tokens covered: ${cover.ok}/${cover.total} (${pct(cover.ok, cover.total)})`,
    );
    lines.push(
      `${results.length}/${jobs.length} pages read | cost $${sum((r) => r.usage.cost).toFixed(4)} ($${(sum((r) => r.usage.cost) / read).toFixed(4)}/page) | ` +
        `mean page call ${(sum((r) => r.pageMs) / read / 1000).toFixed(1)}s, slowest diagram call per page ${(sum((r) => r.diagramMs) / read / 1000).toFixed(1)}s | ` +
        `mean ${(sum((r) => r.usage.completionTokens) / read).toFixed(0)} output tokens/page`,
    );
    const checks = results.flatMap((r) => r.checks);
    lines.push(
      `diagram reads retried after a failed local check: ${checks.filter((c) => c.attempts > 1).length} of ${checks.length} | ` +
        `still failing a local check: ${checks.filter((c) => c.problems.length || c.mismatches).length}`,
    );
    lines.push(
      `diagrams re-read against the moves that follow them: ${recheck.reread}, of which ${recheck.improved} improved ` +
        `(${recheck.movesGained} more moves placed, $${recheck.cost.toFixed(4)} extra)`,
    );
    lines.push(`moves corrected locally (a misread a little earlier, or a bracket a move early): ${localCheck.repairs} (${localCheck.movesGained} more moves placed)`);
    lines.push(
      `single moves re-read from a magnified crop: ${moveCheck.reread}, of which ${moveCheck.improved} improved ` +
        `(${moveCheck.movesGained} more moves placed, $${moveCheck.cost.toFixed(4)} extra)`,
    );
    outcomes.forEach((o, i) => {
      if ('error' in o) lines.push(`ERROR ${jobs[i]!.book} p.${jobs[i]!.page}: ${o.error}`);
    });
    const summary = lines.join('\n');
    console.log(summary);
    table.push(`## ${runName}\n${summary}`);

    mkdirSync(`${OUT}/reports`, { recursive: true });
    const file = `${OUT}/reports/${runName}.html`;
    writeFileSync(file, reportHtml(`Inkboard bake-off: ${runName}`, summary, reportPages, assemblies));
    console.log(`report: ${file}`);
  }
  writeFileSync(`${OUT}/summary.md`, table.join('\n\n') + '\n');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
