// Catching a misread diagram by what follows it.
//
// A diagram that starts a line is only checked locally for where its pieces
// are, not for which piece is which. But the book prints moves from that
// position, and they are only all legal in the right one. When too many of them
// fail to replay, the diagram is read again with those moves as evidence, and
// the new reading is kept only if it makes more of the book's moves legal.

import { assemble, otherFile, type Assembly } from '../assemble/assemble.ts';
import { cleanSan } from '../assemble/board.ts';
import type { PagePerception, PerceivedDiagram, PerceivedItem } from './types.ts';

export interface Suspect {
  page: number;
  diagramId: string;
  /** The moves printed after the diagram, as text for the model. */
  continuation: string;
}

const MAX_MOVES = 14;

const printed = (item: PerceivedItem): string => `${item.n ? `${item.n}${item.s === 'b' ? '...' : '.'}` : ''}${item.m}`;

const isLine = (l: { kind: string }) => l.kind === 'main' || l.kind === 'var';

/** How many line moves were replayed legally. */
export function placedMoves(a: Assembly): number {
  return a.links.filter((l) => isLine(l) && (l.status === 'placed' || l.status === 'repaired')).length;
}

/**
 * How well the book's moves replay. A move legal exactly as printed counts
 * double one that was only legal after correcting it: a wrong diagram often
 * leaves moves "repairable" into something the book never said. A diagram the
 * moves arrive at counts as much as two moves placed exactly: it confirms every
 * move before it, and tells apart corrections the moves after them cannot
 * ("5...Nxd5", a misprint for 5...Bxd5, before a diagram with the bishop gone from b7).
 */
export function replayScore(a: Assembly): number {
  return a.links.reduce(
    (s, l) => s + (l.kind === 'diagram' ? (l.status === 'checkpoint' ? CHECKPOINT_SCORE : 0) : !isLine(l) ? 0 : l.status === 'placed' ? 2 : l.status === 'repaired' ? 1 : 0),
    0,
  );
}

const CHECKPOINT_SCORE = 4;

/**
 * Diagrams whose following moves replay badly. `pages` must be in order, with
 * `gapBefore` set where a page does not follow on from the one before.
 */
export function suspectDiagrams(pages: PagePerception[], a: Assembly): Suspect[] {
  const itemOf = new Map(pages.map((p) => [p.page, p.items]));
  const startsAfterGap = new Set(pages.filter((p) => p.gapBefore).map((p) => p.page));
  const suspects: Suspect[] = [];

  a.links.forEach((link, at) => {
    // A diagram that matched the moves before it is already confirmed.
    if (link.kind !== 'diagram' || (link.status !== 'root' && link.status !== 'unused')) return;
    const moves: string[] = [];
    let failed = 0;
    for (let i = at + 1; i < a.links.length && moves.length < MAX_MOVES; i++) {
      const next = a.links[i]!;
      // The line ends at the next diagram or game, or where the pages stop following on.
      if (next.kind === 'diagram' || next.kind === 'game') break;
      if (next.page !== link.page && startsAfterGap.has(next.page)) break;
      if (next.kind !== 'main' && next.kind !== 'var') continue;
      moves.push(printed(itemOf.get(next.page)![next.index]!));
      if (next.status === 'unresolved') failed++;
    }
    // One move that cannot be replayed is enough to justify a second look: it costs one
    // call, happens once per diagram, and is only kept if it helps. Moves that were
    // corrected and then replayed do not count: they point at the move, not the diagram.
    if (moves.length >= 2 && failed >= 1) {
      suspects.push({ page: link.page, diagramId: itemOf.get(link.page)![link.index]!.m, continuation: moves.join(' ') });
    }
  });
  return suspects;
}

/** The same pages with one diagram's reading replaced. */
export function withDiagram(pages: PagePerception[], page: number, diagram: PerceivedDiagram): PagePerception[] {
  return pages.map((p) => (p.page === page ? { ...p, diagrams: p.diagrams.map((d) => (d.id === diagram.id ? diagram : d)) } : p));
}

export interface Reread {
  diagram: PerceivedDiagram;
  /** What the extra model call cost, in US dollars. */
  cost: number;
}

export interface RecheckResult {
  /** The pages, with any improved diagrams in place. */
  pages: PagePerception[];
  assembly: Assembly;
  /** Diagrams that were read again, and those whose new reading was kept. */
  reread: number;
  improved: { page: number; diagram: PerceivedDiagram }[];
  cost: number;
}

/**
 * Re-read every suspect diagram once and keep each new reading that makes more
 * of the book's moves legal. `tried` remembers which diagrams have had their
 * second look, so calling this again after more pages arrive costs nothing for
 * diagrams already settled. A reread that throws is not recorded, so it is
 * attempted again on the next call.
 */
export async function recheckDiagrams(
  pages: PagePerception[],
  tried: Set<string>,
  reread: (suspect: Suspect) => Promise<Reread | null>,
): Promise<RecheckResult> {
  let assembly = assemble(pages);
  const result: RecheckResult = { pages, assembly, reread: 0, improved: [], cost: 0 };
  for (const suspect of suspectDiagrams(pages, assembly)) {
    const key = `${suspect.page}:${suspect.diagramId}`;
    if (tried.has(key)) continue;
    let again: Reread | null;
    try {
      again = await reread(suspect);
    } catch {
      // The call failed (network, timeout): that was no second look, so it may be tried again later.
      continue;
    }
    tried.add(key);
    if (!again) continue;
    result.reread++;
    result.cost += again.cost;
    const candidate = withDiagram(result.pages, suspect.page, again.diagram);
    const candidateAssembly = assemble(candidate);
    if (replayScore(candidateAssembly) > replayScore(assembly)) {
      result.pages = candidate;
      assembly = candidateAssembly;
      result.improved.push({ page: suspect.page, diagram: again.diagram });
    }
  }
  result.assembly = assembly;
  return result;
}

// --- single moves --------------------------------------------------------------------
//
// A move that could not be replayed was usually misread: at the size of a whole
// page a queen symbol can pass for a bishop. Reading just that move again from
// a magnified crop settles most of them, and the rules decide whether the new
// reading is kept.

export interface SuspectMove {
  page: number;
  index: number;
  /** How the move was read. */
  was: string;
  /** The move with its printed number, to tell it from its neighbours: "8.Bc2", "13...Qf7". */
  label: string;
  /** Legal corrections the rules allow, when there are several to choose between. */
  candidates?: string[];
}

/**
 * Unplaced moves worth a closer look: the first of each run of them. Those that
 * follow it in a run usually failed only because it did, and resolve by
 * themselves once it is fixed.
 */
export function suspectMoves(pages: PagePerception[], a: Assembly): SuspectMove[] {
  const itemOf = new Map(pages.map((p) => [p.page, p.items]));
  const suspects: SuspectMove[] = [];
  const suspect = (link: Assembly['links'][number]) => {
    const item = itemOf.get(link.page)![link.index]!;
    suspects.push({ page: link.page, index: link.index, was: item.m, label: printed(item), candidates: link.candidates });
  };
  let previousFailed = false;
  /** Moves placed only after a correction, by the node they made. */
  const correctedAt = new Map(a.links.filter((l) => isLine(l) && l.status === 'repaired' && l.node !== undefined).map((l) => [l.node!, l]));
  /** The node of the last line move that was placed, which the line being read went through. */
  let lastNode: number | undefined;
  for (const link of a.links) {
    if (link.kind === 'diagram' || link.kind === 'game') previousFailed = false;
    if (!isLine(link)) continue;
    // With no position to start from there is nothing a re-reading could be checked against.
    if (link.status === 'unresolved' && !previousFailed && link.reason !== 'no position to start from') {
      // A move corrected a little earlier on the same line may be the real misreading, corrected
      // the wrong way ("24 g4" read as "24 Bg4" and corrected to "24 Ng4", with nothing failing
      // until 28 Nh5): look at it closely first.
      const corrected = correctionBefore(a, correctedAt, lastNode);
      if (corrected && !suspects.some((s) => s.page === corrected.page && s.index === corrected.index)) suspect(corrected);
      suspect(link);
    }
    if (link.node !== undefined && (link.status === 'placed' || link.status === 'repaired')) lastNode = link.node;
    // A move shown only as an idea because it fitted nowhere (a "threat" by the side
    // that seemed to have just moved) is as likely a casualty of the move before it.
    previousFailed = link.status !== 'placed' && link.status !== 'repaired';
  }
  return suspects;
}

/** Model calls one pass of `recheckMoves` makes at most. */
export const MOVE_REREADS_PER_PASS = 12;
/** How many of them are made at once. */
const MOVE_REREADS_AT_ONCE = 4;

/** The nearest move that needed a correction among the last dozen moves of the line ending at `node`. */
function correctionBefore(a: Assembly, correctedAt: Map<number, Assembly['links'][number]>, node: number | undefined) {
  for (let n = node, steps = 0; n !== undefined && steps < 12; steps++) {
    const found = correctedAt.get(n);
    if (found) return found;
    const parent = a.nodes[n]!.parent;
    n = parent === null ? undefined : parent;
  }
  return undefined;
}

/** The same pages with one move's reading replaced. */
export function withMove(pages: PagePerception[], page: number, index: number, m: string): PagePerception[] {
  return pages.map((p) => (p.page === page ? { ...p, items: p.items.map((item, i) => (i === index ? { ...item, m } : item)) } : p));
}

export interface MoveRecheckResult {
  pages: PagePerception[];
  assembly: Assembly;
  reread: number;
  improved: { page: number; index: number; m: string }[];
  cost: number;
}

/**
 * Re-read suspect moves one at a time, keeping each new reading that makes more
 * of the book's moves legal. After each fix the suspects are worked out afresh,
 * since fixing one move often clears the ones after it. `limit` bounds the
 * number of model calls made in one go.
 */
export async function recheckMoves(
  pages: PagePerception[],
  tried: Set<string>,
  reread: (suspect: SuspectMove) => Promise<{ m: string; cost: number } | null>,
  limit = MOVE_REREADS_PER_PASS,
): Promise<MoveRecheckResult> {
  let assembly = assemble(pages);
  const result: MoveRecheckResult = { pages, assembly, reread: 0, improved: [], cost: 0 };
  /** Moves whose call failed in this run: skipped for now, but not marked as tried, so a later run retries them. */
  const failed = new Set<string>();
  const key = (s: SuspectMove) => `${s.page}:${s.index}`;
  while (result.reread < limit) {
    // Suspects are mostly the first moves of separate runs that fail, so several are read at once;
    // each answer is then judged in turn against the book as the answers before it left it.
    const batch = suspectMoves(result.pages, assembly)
      .filter((s) => !tried.has(key(s)) && !failed.has(key(s)))
      .slice(0, Math.min(MOVE_REREADS_AT_ONCE, limit - result.reread));
    if (!batch.length) break;
    const statusOf = (s: SuspectMove) => assembly.links.find((l) => l.page === s.page && l.index === s.index)?.status;
    const before = batch.map(statusOf);
    const answers = await Promise.all(batch.map((s) => reread(s).then((a) => ({ ok: true as const, a }), () => ({ ok: false as const }))));
    for (const [i, suspect] of batch.entries()) {
      const answer = answers[i]!;
      if (!answer.ok) {
        failed.add(key(suspect));
        continue;
      }
      tried.add(key(suspect));
      const again = answer.a;
      if (!again) continue;
      result.reread++;
      result.cost += again.cost;
      if (!again.m || cleanSan(again.m) === cleanSan(suspect.was)) continue;
      // An answer before it in the batch may have settled it already.
      if (statusOf(suspect) !== before[i]) continue;
      const candidate = withMove(result.pages, suspect.page, suspect.index, again.m);
      const candidateAssembly = assemble(candidate);
      // The new reading comes from the print, so it is kept when it makes the move replay exactly as
      // read and the book replays no worse: a tie usually means it took away a placement that was
      // only ever a chance fit of the moves after the misreading.
      const nowExact = candidateAssembly.links.find((l) => l.page === suspect.page && l.index === suspect.index)?.status === 'placed';
      const gain = replayScore(candidateAssembly) - replayScore(assembly);
      if (gain > 0 || (gain === 0 && nowExact)) {
        result.pages = candidate;
        assembly = candidateAssembly;
        result.improved.push({ page: suspect.page, index: suspect.index, m: again.m });
        continue;
      }
      // The new reading may be right but still illegal, because a move a little before it was
      // misread too ("16 Nxd5 ... 17 Nc7+" read as "16 Bxd5 ... 17 Bc7+"): try the local
      // corrections with the new reading in place.
      const fix = bestLocalFix(candidate, suspect, result.pages);
      if (fix) {
        result.pages = fix.pages;
        assembly = assemble(fix.pages);
        result.improved.push({ page: suspect.page, index: suspect.index, m: again.m });
      }
    }
  }
  result.assembly = assembly;
  return result;
}

// --- whole pages ----------------------------------------------------------------------
//
// The same page can be read well one time and badly the next: whole runs of moves misread, or
// brackets put in the wrong places. Single-move second looks cannot mend that, since every one
// of them is checked against the rest of a reading that is itself wrong. A page left with many
// moves that do not replay is read once more whole, and the reading that replays better is kept.

/** A page is read again whole when at least this many of its line moves do not replay... */
const BAD_PAGE_MOVES = 8;
/** ...and they are at least this share of them. */
const BAD_PAGE_SHARE = 0.2;

/** Pages whose moves replay badly enough to be read again whole. */
export function suspectPages(a: Assembly): number[] {
  const count = new Map<number, { lines: number; failed: number }>();
  for (const l of a.links) {
    if (!isLine(l)) continue;
    const c = count.get(l.page) ?? { lines: 0, failed: 0 };
    c.lines++;
    // Moves with nothing to start from wait for earlier pages, not for a better reading.
    if (l.status === 'unresolved' && l.reason !== 'no position to start from') c.failed++;
    count.set(l.page, c);
  }
  return [...count].filter(([, c]) => c.failed >= BAD_PAGE_MOVES && c.failed >= c.lines * BAD_PAGE_SHARE).map(([page]) => page);
}

export interface PageRecheckResult {
  pages: PagePerception[];
  assembly: Assembly;
  reread: number;
  /** Pages whose new reading was kept. */
  improved: number[];
  cost: number;
}

/**
 * Read each badly replaying page once more whole, and keep the new reading when the book replays
 * better with it. `tried` holds the pages already read again; a call that throws is not recorded.
 */
export async function recheckPages(
  pages: PagePerception[],
  tried: Set<number>,
  reread: (page: number) => Promise<{ items: PerceivedItem[]; cost: number } | null>,
): Promise<PageRecheckResult> {
  let assembly = assemble(pages);
  const result: PageRecheckResult = { pages, assembly, reread: 0, improved: [], cost: 0 };
  for (const page of suspectPages(assembly)) {
    if (tried.has(page)) continue;
    let again: { items: PerceivedItem[]; cost: number } | null;
    try {
      again = await reread(page);
    } catch {
      continue;
    }
    tried.add(page);
    if (!again) continue;
    result.reread++;
    result.cost += again.cost;
    const candidate = result.pages.map((p) => (p.page === page ? { ...p, items: again.items, verbatim: undefined } : p));
    const candidateAssembly = assemble(candidate);
    if (replayScore(candidateAssembly) > replayScore(assembly)) {
      result.pages = candidate;
      assembly = candidateAssembly;
      result.improved.push(page);
    }
  }
  result.assembly = assembly;
  return result;
}

// --- local repair ---------------------------------------------------------------------

/** How many moves before an unplaced one are suspected of being the real misreading. */
const LOOK_BACK = 6;
/** A local repair must make at least this much more of the book replay: two more moves placed exactly. */
const MIN_GAIN = 4;
/**
 * Moving a bracket needs more: a bracket read wrongly and a move just before it misread look
 * alike ("19 Rg7 Nd7 (19...Kb6 ...)" with Nd7 read as Rad8), and only a long run of moves that
 * then replay tells the first apart.
 */
const MIN_GAIN_BRACKET = 8;

export interface LocalRepairResult {
  pages: PagePerception[];
  assembly: Assembly;
  /** Suspects looked at in this call. */
  looked: number;
  repairs: { page: number; index: number; was: string; now: string }[];
}

/**
 * Fix misreadings that only show up a move or two later, without asking the model again.
 *
 * A misread move that happens to be legal ("17 Rxa4" read as "17 Nxa4") is placed, and the
 * line only breaks at the next move that depends on it. Likewise a bracket read as opening one
 * move early sends the moves after it back to the wrong position, and nothing fails until a
 * move or two later. For each first move of a run that does not replay, this tries another piece
 * letter, or the look-alike file ("b" for "h"), for each of the few piece moves before it, and
 * each of the nearest brackets opening one move later. It keeps the change that makes the most of the
 * book's moves replay, if that includes the failed move and at least one more.
 *
 * Each try reassembles only the pages around the suspect, so it costs milliseconds. `pause` is
 * awaited between suspects, so a page can stay responsive while this runs.
 */
export async function repairLocally(
  pages: PagePerception[],
  tried: Set<string>,
  pause: () => Promise<void> = async () => {},
  /**
   * Before the closer looks, only the safest corrections are made: no bracket moves, and nothing
   * for a move that could itself be corrected several ways, since a closer look at the print may
   * well settle those. After them (`thorough`), everything is tried.
   */
  thorough = true,
): Promise<LocalRepairResult> {
  let current = pages;
  let assembly = assemble(current);
  const result: LocalRepairResult = { pages, assembly, looked: 0, repairs: [] };
  for (;;) {
    const suspect = suspectMoves(current, assembly).find((s) => !tried.has(`${s.page}:${s.index}`));
    if (!suspect) break;
    tried.add(`${suspect.page}:${suspect.index}`);
    result.looked++;
    // A move that could itself be corrected several ways is most likely the misreading: a closer
    // look at the print settles it, where changing a move before it would only be a guess.
    if (!thorough && suspect.candidates?.length) continue;

    // A move that could be corrected several ways, which a closer look did not settle: the moves
    // printed after it decide, if one correction lets clearly more of them replay than any other.
    // Either way, the misreading may instead be a move before it (whose wrong reading left this one
    // with several possible corrections), so both are tried and the one that replays more is kept.
    const chosen = thorough && (suspect.candidates?.length ?? 0) > 1 ? chooseCorrection(current, suspect) : null;
    const earlier = bestLocalFix(current, suspect, current, thorough);
    const fix = chosen && earlier ? (earlier.gain >= chosen.gain ? earlier : chosen) : (chosen ?? earlier);
    if (fix) {
      current = fix.pages;
      assembly = assemble(current);
      result.repairs.push(fix.repair);
    }
    await pause();
  }
  result.pages = current;
  result.assembly = assembly;
  return result;
}

/** Margin by which the best of several possible corrections must beat the next: one more move placed. */
const CHOICE_MARGIN = 2;

/** Pick among the legal corrections of an unplaced move by how much of the book then replays. */
function chooseCorrection(pages: PagePerception[], suspect: SuspectMove): { pages: PagePerception[]; repair: LocalRepairResult['repairs'][number]; gain: number } | null {
  const at = pages.findIndex((p) => p.page === suspect.page);
  const window = pages.slice(Math.max(0, at - 1), at + 2);
  const base = replayScore(assemble(window));
  const scored = suspect.candidates!.map((san) => {
    const tried = window.map((p) =>
      p.page === suspect.page ? { ...p, items: p.items.map((it, k) => (k === suspect.index ? { ...it, m: san, guess: true as const } : it)) } : p,
    );
    return { san, tried, gain: replayScore(assemble(tried)) - base };
  });
  scored.sort((x, y) => y.gain - x.gain);
  const [first, second] = scored as [(typeof scored)[number], (typeof scored)[number] | undefined];
  if (first.gain < MIN_GAIN || (second && first.gain - second.gain < CHOICE_MARGIN)) return null;
  const edited = new Map(first.tried.map((p) => [p.page, p]));
  return { pages: pages.map((p) => edited.get(p.page) ?? p), repair: { page: suspect.page, index: suspect.index, was: suspect.was, now: first.san }, gain: first.gain };
}

/**
 * The best local correction for one unplaced move, tried on `pages` and judged against how well
 * `before` replays (they differ when `pages` already holds a new reading of the move). Only the
 * pages around the move are reassembled.
 */
function bestLocalFix(
  pages: PagePerception[],
  suspect: { page: number; index: number },
  before: PagePerception[],
  brackets = true,
): { pages: PagePerception[]; repair: LocalRepairResult['repairs'][number]; gain: number } | null {
  const at = pages.findIndex((p) => p.page === suspect.page);
  const around = (all: PagePerception[]) => all.slice(Math.max(0, at - 1), at + 2);
  const window = around(pages);
  const baseAssembly = assemble(around(before));
  const base = replayScore(baseAssembly);
  // Only a move that replayed exactly as read is a candidate: the misreadings this is for are
  // legal ones. A move that already needed a correction is a symptom, not the cause.
  const exact = new Set(baseAssembly.links.filter((l) => l.status === 'placed').map((l) => `${l.page}:${l.index}`));
  // And only where the line around it was sound: with a move just before it, or between it and
  // the failure, already unplaced or corrected, the line is broken for some other reason, and a
  // change that happens to place more moves is chance.
  const lineMoves = baseAssembly.links.filter((l) => l.kind === 'main' || l.kind === 'var');
  const lineIndex = (page: number, index: number) => lineMoves.findIndex((l) => l.page === page && l.index === index);
  const failedAt = lineIndex(suspect.page, suspect.index);
  const soundAround = (page: number, index: number): boolean => {
    const i = lineIndex(page, index);
    if (i < 0 || failedAt < 0) return false;
    return lineMoves.slice(Math.max(0, i - LOOK_BACK), failedAt).every((l) => l.status === 'placed');
  };
  let best: (Hypothesis & { gain: number }) | null = null;
  for (const h of hypotheses(window, suspect.page, suspect.index)) {
    if (h.was.startsWith('depth') && !brackets) continue;
    if (!h.was.startsWith('depth') && (!exact.has(`${h.page}:${h.index}`) || !soundAround(h.page, h.index))) continue;
    const tried = assemble(h.window);
    // The move that failed must now replay exactly as printed. Gains elsewhere alone are more
    // likely chance, and so is the failed move becoming correctable: a change that only takes away
    // one of two possible corrections (a queen moved off a3, leaving "Ba3" to mean only "Na3")
    // proves nothing about the change.
    const fixed = tried.links.find((l) => l.page === suspect.page && l.index === suspect.index);
    if (fixed?.status !== 'placed') continue;
    // A correction of a legal misreading is itself legal: one that leaves the changed move unplaced
    // only got a later move placed by taking the changed one out of the way.
    const changed = tried.links.find((l) => l.page === h.page && l.index === h.index);
    if (!h.was.startsWith('depth') && changed?.status !== 'placed' && changed?.status !== 'repaired') continue;
    const gain = replayScore(tried) - base;
    if (gain >= (h.was.startsWith('depth') ? MIN_GAIN_BRACKET : MIN_GAIN) && (!best || gain > best.gain)) best = { ...h, gain };
  }
  if (!best) return null;
  const edited = new Map(best.window.map((p) => [p.page, p]));
  return {
    pages: pages.map((p) => edited.get(p.page) ?? p),
    repair: { page: best.page, index: best.index, was: best.was, now: best.now },
    gain: best.gain,
  };
}

interface Hypothesis {
  window: PagePerception[];
  page: number;
  index: number;
  was: string;
  now: string;
}

/** The corrections worth trying for the unplaced move at `index` on page `page`. */
function* hypotheses(window: PagePerception[], page: number, index: number): Generator<Hypothesis> {
  const replace = (onPage: number, items: (items: PerceivedItem[]) => PerceivedItem[]) =>
    window.map((p) => (p.page === onPage ? { ...p, items: items(p.items) } : p));

  // One of the moves before it was misread, but legally.
  let left = LOOK_BACK;
  for (let w = window.findIndex((p) => p.page === page); w >= 0 && left > 0; w--) {
    const p = window[w]!;
    if (p.verbatim) break;
    for (let i = (p.page === page ? index : p.items.length) - 1; i >= 0 && left > 0; i--) {
      const item = p.items[i]!;
      if (item.k !== 'main' && item.k !== 'var') continue;
      left--;
      const san = cleanSan(item.m);
      if (!/^[KQRBN]/.test(san)) continue;
      // Another piece, or the destination's file confused with its look-alike ("Qh8" for "Qb8").
      const destination = san.match(/^(.*)([a-h])([1-8][^a-h1-8]*)$/);
      const swapped = destination && otherFile[destination[2]!];
      const variants = [...[...'KQRBN'].filter((p) => p !== san[0]).map((p) => p + san.slice(1)), ...(swapped ? [`${destination![1]}${swapped}${destination![3]}`] : [])];
      for (const variant of variants) {
        yield {
          window: replace(p.page, (items) => items.map((it, k) => (k === i ? { ...it, m: variant, guess: true } : it))),
          page: p.page,
          index: i,
          was: item.m,
          now: variant,
        };
      }
    }
  }

  // A bracket read as opening one move early: "After 18...Bd6 (or 18...Qb4 ...) 19 Rfb1" read
  // with 18...Bd6 inside the bracket. The nearest few brackets are tried.
  const items = window.find((p) => p.page === page)!.items;
  let brackets = 3;
  for (let j = index; j > 0 && index - j < 30 && brackets > 0; j--) {
    const outer = items[j - 1]!.d;
    const opened = items[j]!.d;
    if (opened <= outer) continue;
    yield {
      window: replace(page, (all) =>
        all.map((it, k) => {
          if (k === j) return { ...it, d: outer };
          if (k < j || !inBracket(all, j, k, outer)) return it;
          return it.d > opened ? { ...it, d: it.d - 1 } : it;
        }),
      ),
      page,
      index: j,
      was: `depth ${opened}`,
      now: `depth ${outer}`,
    };
    brackets--;
  }
}

/** Whether item `k` is still inside the bracket that opened at item `j`, above depth `outer`. */
function inBracket(items: PerceivedItem[], j: number, k: number, outer: number): boolean {
  for (let t = j + 1; t <= k; t++) if (items[t]!.d <= outer) return false;
  return true;
}
