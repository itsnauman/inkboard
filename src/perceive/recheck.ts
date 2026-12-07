// Catching a misread diagram by what follows it.
//
// A diagram that starts a line is only checked locally for where its pieces
// are, not for which piece is which. But the book prints moves from that
// position, and they are only all legal in the right one. When too many of them
// fail to replay, the diagram is read again with those moves as evidence, and
// the new reading is kept only if it makes more of the book's moves legal.

import { assemble, type Assembly } from '../assemble/assemble.ts';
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
 * leaves moves "repairable" into something the book never said.
 */
export function replayScore(a: Assembly): number {
  return a.links.reduce((s, l) => s + (!isLine(l) ? 0 : l.status === 'placed' ? 2 : l.status === 'repaired' ? 1 : 0), 0);
}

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
  let previousFailed = false;
  for (const link of a.links) {
    if (link.kind === 'diagram' || link.kind === 'game') previousFailed = false;
    if (!isLine(link)) continue;
    // With no position to start from there is nothing a re-reading could be checked against.
    if (link.status === 'unresolved' && !previousFailed && link.reason !== 'no position to start from') {
      const item = itemOf.get(link.page)![link.index]!;
      suspects.push({ page: link.page, index: link.index, was: item.m, label: printed(item), candidates: link.candidates });
    }
    // A move shown only as an idea because it fitted nowhere (a "threat" by the side
    // that seemed to have just moved) is as likely a casualty of the move before it.
    previousFailed = link.status !== 'placed' && link.status !== 'repaired';
  }
  return suspects;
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
  limit = 12,
): Promise<MoveRecheckResult> {
  let assembly = assemble(pages);
  const result: MoveRecheckResult = { pages, assembly, reread: 0, improved: [], cost: 0 };
  /** Moves whose call failed in this run: skipped for now, but not marked as tried, so a later run retries them. */
  const failed = new Set<string>();
  while (result.reread < limit) {
    const suspect = suspectMoves(result.pages, assembly).find((s) => !tried.has(`${s.page}:${s.index}`) && !failed.has(`${s.page}:${s.index}`));
    if (!suspect) break;
    const key = `${suspect.page}:${suspect.index}`;
    let again: { m: string; cost: number } | null;
    try {
      again = await reread(suspect);
    } catch {
      failed.add(key);
      continue;
    }
    tried.add(key);
    if (!again) continue;
    result.reread++;
    result.cost += again.cost;
    if (!again.m || cleanSan(again.m) === cleanSan(suspect.was)) continue;
    const candidate = withMove(result.pages, suspect.page, suspect.index, again.m);
    const candidateAssembly = assemble(candidate);
    if (replayScore(candidateAssembly) > replayScore(assembly)) {
      result.pages = candidate;
      assembly = candidateAssembly;
      result.improved.push({ page: suspect.page, index: suspect.index, m: again.m });
    }
  }
  result.assembly = assembly;
  return result;
}
