// Turning a place in the tree back into the notation a reader expects.

import type { Assembly, Fragment, TreeNode } from './assemble.ts';

/** The nodes from the fragment root (exclusive) down to `nodeId` (inclusive). */
export function pathTo(a: Assembly, nodeId: number): TreeNode[] {
  const path: TreeNode[] = [];
  for (let n = a.nodes[nodeId]; n && n.parent !== null; n = a.nodes[n.parent]) path.unshift(n);
  return path;
}

/** "13...Qf7 14.Bxe4 fxe4": a run of moves with numbers where a reader would print them. */
export function formatLine(fragment: Fragment, path: TreeNode[]): string {
  // Before any numbered move has fixed the count, number the line from 1.
  const rootPly = fragment.rootPly ?? (path[0]?.fen.split(' ')[1] === 'w' ? 1 : 0);
  return path
    .map((node, i) => {
      const ply = rootPly + node.depth - 1; // ply of the move that led to this node
      const number = Math.floor(ply / 2) + 1;
      if (ply % 2 === 0) return `${number}.${node.san}`;
      return i === 0 ? `${number}...${node.san}` : node.san;
    })
    .join(' ');
}

export function lineTo(a: Assembly, nodeId: number): string {
  const node = a.nodes[nodeId];
  return node ? formatLine(a.fragments[node.fragment]!, pathTo(a, nodeId)) : '';
}
