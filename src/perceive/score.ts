// Scores with a reliable PDF text layer: the weight of the type separates
// game moves from commentary. Keep the original ids for the reader overlay.
import { cleanSan } from '../assemble/board.ts';
import type { PageItems } from './prompt.ts';
import type { PerceivedItem, Token } from './types.ts';

const MOVE = /^(?:(\d{1,3})(\.+)|(\.{2,}))?((?:[KQRBN][a-h1-8]?)?[a-h][1-8](?:-[a-h][1-8])+|[KQRBN](?:[a-h][1-8]?|[1-8])?x?[a-h][1-8]|(?:[a-h]x)?[a-h][1-8](?:=?[QRBN])?|[O0](?:-[O0]){1,2})[+#?!†‡=±∓.,;:\-]*$/;
const FACES = '♔♕♖♗♘♙♚♛♜♝♞♟';

function normalize(word: string): string {
  return word.replace(/[♔-♟]/g, (p) => 'KQRBN KQRBN '[FACES.indexOf(p)].trim())
    .replace(/[‒–—−‑]/g, '-').replace(/×/g, 'x').replace(/…/g, '...')
    .replace(/^[\s“‘"'([«]+|[\s”’"')\]»,.;:]+$/g, '');
}

const count = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0;

/** Return null for a scan, broken notation, or unclear distinction between
 * the score and the notes. Those pages still need the vision reader. */
export function readScore(tokens: Token[]): PageItems | null {
  if (!tokens.some((t) => t.bold)) return null;
  const items: PerceivedItem[] = [];
  let depth = 0;
  let nextPly: number | null = null;
  let numbered = 0;
  let previous = -2;
  const plainNumbers = tokens.some((t, i) => t.bold && /^\d{1,3}$/.test(t.text) && tokens[i + 1]?.bold);
  for (let i = 0; i < tokens.length; i++) {
    const start = i;
    let token = tokens[i];
    const marker = token.text.match(/^\[DIAGRAM (D\d+)\]$/);
    if (marker) {
      const caption = tokens.slice(i + 1, i + 4).map((t) => t.text).join(' ').match(/^(white|black) to move[.:]?$/i);
      items.push({ t: [token.id], n: null, s: caption ? caption[1].toLowerCase() === 'white' ? 'w' : 'b' : null,
        m: marker[1], k: 'diagram', d: 0 });
      continue;
    }
    // A separate embedded font makes PDF.js split "♘f3" into two
    // runs. Preserve both ids and use the weight of the destination.
    if (/^[♔-♟]$/.test(token.text)) {
      const tail = tokens[i + 1];
      if (!tail || !MOVE.test(normalize(token.text + tail.text))) return null;
      token = { ...tail, text: token.text + tail.text };
      i++;
    }
    const open = count(token.text, /[([]/g);
    const close = count(token.text, /[)\]]/g);
    // Italic analysis embedded in a regular-weight note is a nested
    // variation. On returning to roman type, resume the enclosing line.
    const d = depth + open + (token.italic ? 1 : 0);
    depth = Math.max(0, depth + open - close);
    let word = normalize(token.text);
    // Some notes join a number directly to the piece letter.
    word = word.replace(/^(\d{1,3})(?=[KQRBN][a-h1-8]?x?[a-h][1-8][+#!?]*$)/, '$1.');
    // A line break can split a castle or the route of a single piece.
    const tail = tokens[i + 1];
    const wrapped = word.endsWith('-') && tail && /^(?:[O0](?:-[O0])?|[a-h][1-8])$/.test(normalize(tail.text)) &&
      MOVE.test(word + normalize(tail.text));
    if (wrapped) word += normalize(tail.text);
    // Some publishers omit x in pawn captures.
    const match = word.replace(/^([\d.]*[a-h])([a-h][1-8])/, '$1x$2').replace(/^\.([KQRBN])/, '$1').match(MOVE);
    if (!match) {
      // A word containing a numbered move or an undecodable figurine is
      // evidence against trusting the text layer for the whole page.
      // Leave incomplete destination squares visible as unresolved, rather
      // than discarding an otherwise intact score or guessing the rank.
      const partial = word.match(/^(\d{1,3})(\.+)([KQRBN][a-h]x?[a-h])$/);
      if (partial && !token.bold) {
        items.push({ t: [token.id], n: +partial[1], s: partial[2] === '.' ? 'w' : 'b', m: partial[3], k: 'var', d });
        continue;
      }
      if (/\d+\.+\S*[a-h][1-8]|[�\uE000-\uF8FF].*[a-h][1-8]|^[1-9]\d*\.+[KQRBN]/.test(word)) return null;
      continue;
    }
    const t = tokens.slice(start, i + 1).map((w) => w.id);
    const before = tokens[start - 1];
    const separate = !match[1] && before?.text.match(plainNumbers ? /^[(\[]?(\d{1,3})([.…]*)$/ : /^[(\[]?(\d{1,3})([.…]+)$/);
    if (separate) t.unshift(before.id);
    if (wrapped) t.push(tokens[++i].id);
    let n = Number(match[1] || (separate && separate[1])) || null;
    const dots = match[2] || match[3] || (separate ? separate[2] || '.' : '');
    const s = dots ? (dots === '.' ? 'w' : 'b') : null;
    const m = cleanSan(match[4]);
    const route = /-[a-h][1-8]/.test(m);
    const context = tokens.slice(Math.max(start - 4, 0), start).map((t) => t.text).join(' ');
    const after = tokens[i + 1]?.text ?? '';
    const continuation = previous === start - 1 && !/[.,;:]$/.test(before.text) && !!before.bold === !!token.bold &&
      !!before.italic === !!token.italic && items.at(-1)?.d === d;
    const idea = /\b(?:threatening|threatens|preparing|intending|followed by|idea of|play|playing|push|advance|move|with|via)$/i.test(context)
      || /^(?:advance|push|break|move|threat|manoeuvre)\b/i.test(after);
    const reply = /\b(?:after|if|then|replies with|replied|answers with|instead of)$/i.test(context);
    const bare = !dots && !continuation && !token.bold && !reply;
    if (bare && /^[a-h][1-8]$/.test(m) && (!idea || /\b(?:on|at|from|to|the)$/i.test(context) && !/^(?:advance|push|break)/i.test(after))) continue;
    if (route && !/^[KQRBN]/.test(m) && /^(?:diagonal|squares?)\b/i.test(after)) continue;
    const k = route ? 'plan' : token.bold ? 'main' : bare ? 'plan' : 'var';
    if (k === 'main') {
      if (n) {
        // A typesetting slip sometimes gives a black reply the previous
        // or next number. The score still has to replay in the assembler.
        if (nextPly !== null && nextPly % 2 === 1 && s === 'b' && Math.abs(n - (nextPly + 1) / 2) <= 2) n = (nextPly + 1) / 2;
        if (nextPly !== null && s === 'w' && nextPly === n * 2 && items.filter((it) => it.k === 'main').length === 1) {
          // After a page break, Black's first move may have been
          // printed with the same number as White's reply.
          const first = items.find((it) => it.k === 'main')!;
          if (first.s === 'b' && first.n === n && n > 1) {
            first.n--;
            nextPly -= 2;
          }
        }
        const ply: number = (n - 1) * 2 + (s === 'b' ? 1 : 0);
        if (nextPly !== null && ply !== nextPly) return null;
        if (ply === 0 && !items.some((it) => it.k === 'diagram')) {
          items.push({ t: [], n: null, s: null, m: '', k: 'game', d: 0 });
        }
        nextPly = ply;
        numbered++;
      }
      if (nextPly !== null) nextPly++;
      depth = 0;
    }
    items.push({ t, n, s, m, k, d: k === 'main' ? 0 : d });
    previous = i;
  }
  // A diagram illustrating a separate example from move 1, followed
  // by a return to the score. Restore the game on leaving that example.
  for (const [i, entry] of items.entries()) {
    if (entry.k !== 'diagram' || items[i + 1]?.k !== 'var' || items[i + 1]?.n !== 1) continue;
    const resume = items.findIndex((x, j) => j > i && x.k === 'main');
    if (resume < 0 || (items[resume].n ?? 0) < 3) continue;
    for (let j = i + 1; j < resume; j++) items[j].d++;
  }
  return numbered >= 1 ? { page_kind: 'chess', items } : null;
}

/** Some text layers join a pair of moves or attach prose. Split their
 * highlights as well. Preserve routes such as "Ra1-b1-b7". */
export function splitScoreTokens(tokens: Token[]): Token[] {
  const out: Token[] = [];
  for (const token of tokens) {
    const { text, box } = token;
    // Split a capture from the next move number before processing a pair.
    const joined = text.match(/^([KQRBN]?[a-h1-8]?x?[a-h][1-8][+#?!]*)(\d{1,3}[.…]+.+)$/);
    if (joined) {
      const mid = box[0] + (box[2] - box[0]) * joined[1].length / text.length;
      out.push({ ...token, text: joined[1], box: [box[0], box[1], mid, box[3]] });
      out.push(...splitScoreTokens([{ ...token, text: joined[2], box: [mid, box[1], box[2], box[3]] }]));
      continue;
    }
    // A move number attached to the previous sentence.
    // At the start of a game "1.d4-d5" is a pair, not a pawn route.
    const prefix = text.match(/^([^\d]+?)(\d{1,3}[.…]+[KQRBNa-h0O].*)$/);
    const opening = text.match(/^(1\.[a-h][34])[-–]([a-h][56][.,;]?)$/);
    if (opening || (prefix && /[A-Za-z)]/.test(prefix[1]))) {
      const [first, second] = (opening ?? prefix)!.slice(1);
      const x = (n: number) => box[0] + (box[2] - box[0]) * n / text.length;
      out.push({ ...token, text: first, box: [box[0], box[1], x(first.length), box[3]] });
      out.push({ ...token, text: second, box: [x(text.length - second.length), box[1], box[2], box[3]] });
      continue;
    }
    const pair = text.match(/^([“(]?\d{1,3}[.…]+[KQRBN]?[a-h1-8]?x?[a-h][1-8][+#?!]*)([-–,]?)([KQRBN][a-h1-8]?x?[a-h][1-8]|[a-h]x?[a-h][1-8]|\d+[.…]+[KQRBNa-h].*|[a-z]{3,})[+#?!.,)]*$/);
    if (!pair) {
      out.push(token);
      continue;
    }
    const x = (n: number) => box[0] + (box[2] - box[0]) * n / text.length;
    const end = pair[1].length;
    const start = end + pair[2].length;
    out.push({ ...token, text: pair[1], box: [box[0], box[1], x(end), box[3]] });
    out.push({ ...token, text: text.slice(start), box: [x(start), box[1], box[2], box[3]] });
  }
  return out.map((token, id) => ({ ...token, id }));
}
