// A model can name the right move but highlight the next word, or include
// both replies in one box. Check its anchors against nearby printed SAN.
import { cleanSan } from '../assemble/board.ts';
import type { PerceivedItem, Token } from './types.ts';
import type { GrayImage } from './diagrams.ts';

// Mean 12x12 intensities of inline figurines, distinct from the board art.
// Each shape is cropped to the ink, so the comparison is scale independent.
const figurines = Object.entries({
  K: 'ffffe56fffffffffe45fffffffffc24effffe6542d92447f6aec2a76ce773fffc13effe35cfff59fffa6c4976247883efc199899a1dfff22655435fffd038a9612ffffa511125bff',
  Q: 'ffa5e76d5cffbb73c78a299935d4d8bf1f44e7f3a66a0e5ef4b546762b3ff7247484643ff8303121115ffb15889863affe43343342dfff83532444fffe41377631efffb652236aff',
  R: 'f444b338732be3e338943b3ae2433453330bfc32224323bfffd1cccc4bffffe3ffff6cffffd4ffff6cfffea1664527fff8045544307fd2566666652c112222232231234333333443',
  B: 'fffff44ffffffffff34ffffffffe5766efffffd4dacb4dffffa7e44d9bffffb7f8bf8bffffe378984ffffff846929ffffff511225fffdcc401006ccd11117225112153334a833336',
  N: 'ff5895ffffffff541658dffffe28eeec3cfff915ffffe4eff69efe6ff79fc8fff97ffd4e4afd618fff5a18b3b5cfff86511db5ffffa4fdcb6effffa2fff4ceffff92fff633232547',
}).map(([piece, hex]) => ({ piece, pixels: Uint8Array.from([...hex].map((c) => parseInt(c, 16) * 17)) }));

/** Compare isolated glyphs in a move token, including after a fused number
 * such as "21...♜d8". Abstain when symbols touch or the font is unfamiliar. */
export function figurine(img: GrayImage, token: Token): string | null {
  const { width, height, data } = img;
  const [x, y, right, bottom] = token.box.map((v, i) => Math.round(v * (i % 2 ? height : width)));
  const h = bottom - y;
  if (h < 14 || h > 80 || right - x < h * 0.65 || right - x > h * 8) return null;
  const top = Math.max(0, y - 1), end = Math.min(height, bottom + 1);
  const ink = (col: number) => {
    let n = 0;
    for (let row = top; row < end; row++) if (data[row * width + col] < 155) n++;
    return n;
  };
  let col = Math.max(0, x - Math.round(h * 0.25));
  while (col < right) {
    if (ink(col) <= 1) { col++; continue; }
    const left = col;
    while (col < right && ink(col) > 1) col++;
    // The crown of a queen can overlap the following file letter.
    // Split at a narrow waist only when the component is too wide.
    if (col - left > 1.3 * h) {
      let min = 0.17 * h;
      for (let c = left + Math.round(0.85 * h); c <= left + h * 1.08; c++) {
        const n = ink(c);
        if (n < min) { min = n; col = c; }
      }
    }
    const w = col - left;
    if (w < 0.52 * h || w > 1.3 * h) continue;
    const blank = (row: number) => {
      let n = 0;
      for (let i = left; i < col; i++) if (data[row * width + i] < 155 && ++n > 1) return false;
      return true;
    };
    let a = top, b = end;
    while (a < b && blank(a)) a++;
    while (b > a && blank(b - 1)) b--;
    if (b - a < h * 0.7 || w < (b - a) * 0.64 || w > (b - a) * 1.2) continue;
    const pixels: number[] = [];
    for (let j = 0; j < 12; j++) {
      for (let i = 0; i < 12; i++) {
        let sum = 0, count = 0;
        for (let r = a + Math.round(j * (b - a) / 12); r < a + Math.round((j + 1) * (b - a) / 12); r++) {
          for (let c = left + Math.round(i * w / 12); c < left + Math.round((i + 1) * w / 12); c++) {
            sum += data[r * width + c];
            count++;
          }
        }
        pixels.push(sum / count);
      }
    }
    const [best, second] = figurines.map(({ piece, pixels: template }) => ({
      piece, error: pixels.reduce((s, v, i) => s + (v - template[i]) ** 2, 0) / 144,
    })).sort((a, b) => a.error - b.error);
    if (best.error < 73 ** 2 && best.error < 0.6 * second.error) return best.piece;
  }
  return null;
}

/** Restrict changes to a small neighbourhood of the reported highlight.
 * A bare square is not sufficient evidence to move a highlight. */
export function alignMoves(tokens: Token[], items: PerceivedItem[]): PerceivedItem[] {
  const byId = new Map(tokens.map((token, index) => [token.id, index]));
  const supported = tokens.filter((t) => t.figurine).length >= 3;
  const aligned = items.map((item, i) => {
    if (!item.t.length || item.k === 'diagram' || item.k === 'game' || item.p) return item;
    let m = cleanSan(item.m);
    let t = item.t;
    const start = byId.get(t[0]);
    const end = byId.get(t[t.length - 1]);
    if (start == null || end == null || end < start) return item;
    if (supported && /^[KQRBN]/.test(m)) {
      // A reply can be included in the preceding move's span and then
      // assigned its neighbour's id. The printed destination breaks the tie.
      const symbols = tokens.slice(start, end + 1).filter((word) => word.figurine);
      const dest = m.slice(-2);
      // When OCR splits the file and rank, prefer the complete span
      // over a neighbouring recapture on the same square.
      const split = (word: Token) => {
        const suffix = tokens[byId.get(word.id)! + 1]?.text;
        return word.text.endsWith(dest[0]) && suffix?.[0] === dest[1] && /^[1-8][+#!?]*$/.test(suffix);
      };
      const inside = symbols.find((word) => word.text.includes(dest) || split(word));
      const adjacent = [tokens[start - 1], tokens[end + 1]].filter((word) =>
        word?.figurine && word.text.includes(dest) && !/^\d/.test(word.text) && word.text.includes('x') === m.includes('x'));
      const glyph = inside ?? (adjacent.length === 1 ? adjacent[0] : symbols[0]);
      if (glyph) {
        m = glyph.figurine + m.slice(1);
        const index = byId.get(glyph.id)!;
        const number = tokens[index - 1];
        if (glyph.text.includes(dest)) {
          t = [glyph.id];
          if (item.n && number?.text.replace(/^[([]|[. …]+$/g, '') === String(item.n)) t.unshift(number.id);
        } else if (symbols.length > 1) {
          t = t.slice(0, t.indexOf(glyph.id) + 1);
        } else if (split(glyph)) {
          if (!t.includes(tokens[index + 1].id)) t = [...t, tokens[index + 1].id];
        }
        if (item.n && glyph.text.replace(/^[([]/, '').startsWith(item.n + '.')) t = [glyph.id];
      }
    }
    if (/^[KQRBN]|x/.test(m) || item.n) {
      const matches: number[][] = [];
      for (let j = Math.max(0, start - 2); j <= Math.min(tokens.length - 1, end + 2); j++) {
        let printed = '';
        for (let k = j; k <= Math.min(tokens.length - 1, end + 2, j + 6); k++) {
          printed += tokens[k].text.replace(/…/g, '...').replace(/[–—]/g, '-').replace(/^[([]|[),.;!?+\]]+$/g, '');
          const numbered = printed.match(/^(\d+)\.*(?=[KQRBNa-hO])/);
          if ((Number(numbered?.[1]) || null) !== item.n) continue;
          if (cleanSan(printed) === m && /[1-8O0QRBN]/.test(tokens[k].text)) {
            matches.push(tokens.slice(j, k + 1).map((word) => word.id));
            break;
          }
        }
      }
      if (matches.length === 1) {
        const match = matches[0];
        const suffix = tokens[byId.get(match[match.length - 1])! + 1];
        if (suffix && t.includes(suffix.id) && /^[+#?!]+$/.test(suffix.text)) match.push(suffix.id);
        t = match;
      }
    }
    // The model sometimes repeats Black as the mover on both halves
    // of a variation. Rejoin digits split by OCR to check the dots.
    const print = t.map((id) => tokens[byId.get(id)!]?.text).join('').replace(/^[([]/, '').replace(/…/g, '...');
    const numbered = print.match(/^(\d+)(\.+)(.+)$/);
    const reply = items[i + 1];
    if (item.k === 'var' && item.s === 'b' && reply?.s === 'b' && reply.n === item.n && reply.d === item.d &&
      numbered && numbered[2] === '.' && Number(numbered[1]) === item.n && cleanSan(numbered[3]) === m) {
      return { ...item, m, t, s: 'w' as const };
    }
    return { ...item, m, t };
  });
  if (!supported) return aligned;

  // A numbered alternative and reply can be labelled as ideas.
  // Require the printed ellipsis and the destination. Leave unnumbered
  // plans and threats several turns in the future alone.
  for (const [index, item] of aligned.entries()) {
    if (item.k !== 'plan' || item.p || !item.t.length) continue;
    const words = item.t.map((id) => tokens[byId.get(id)!]);
    const label = words.map((w) => w?.text).join('').replace(/^[([]/, '').match(/^(\d{1,3})(?:\.{2,}|…)(.+)$/);
    if (!label || !label[2].includes(item.m.slice(-2)) || !words.some((word) => word?.figurine)) continue;
    const n = Number(label[1]);
    aligned[index] = { ...item, k: 'var', n, s: 'b' };
    const next = aligned[index + 1];
    if (next?.k === 'plan' && next.n === n + 1 && next.s === 'w' && next.d === item.d && !next.p) {
      aligned[index + 1] = { ...next, k: 'var' };
    }
  }

  // Recover omitted alternatives only when both the numbering and the
  // destination are explicit and the pixels tell us the missing piece.
  const used = new Set(aligned.flatMap((item) => item.t));
  for (const [index, token] of tokens.entries()) {
    if (used.has(token.id)) continue;
    const printed = token.text.match(/^([(\[]?)(\d{1,3})(\.{2,}|…)[^\s.](x?[a-h][1-8])[+?!#.,;)]*$/);
    let item: PerceivedItem;
    if (printed && token.figurine) {
      item = { k: 'var', n: +printed[2], s: 'b', m: token.figurine + printed[4], d: printed[1] ? 1 : 0, t: [token.id] };
    } else if (/^[a-h][1-8]$/.test(token.text) && !token.figurine && /^\d{1,3}\.?$/.test(tokens[index - 1]?.text ?? '')) {
      // The last pawn push in an analysis line is easy to omit. It has
      // to follow the preceding pair immediately, with its own number.
      const number = tokens[index - 1];
      const reply = aligned.findIndex((i) => i.t.at(-1) === tokens[index - 2]?.id);
      const black = aligned[reply], white = aligned[reply - 1];
      if (used.has(number.id) || black?.k !== 'var' || black.s !== 'b' || white?.k !== 'var' || white.s !== 'w' ||
        !white.n || white.n + 1 !== Number(number.text) || black.d !== white.d) continue;
      item = { k: 'var', n: white.n + 1, s: 'w', m: token.text, d: black.d, t: [number.id, token.id] };
    } else {
      // An explicit choice between a pawn capture and a push.
      const first = tokens[index - 1]?.text === 'either' ? index : index - 2;
      if (tokens[first - 1]?.text !== 'either' || tokens[first + 1]?.text !== 'or'
        || !/^[a-h]x[a-h][1-8]$/.test(tokens[first].text) || !/^[a-h][1-8][.,;]?$/.test(tokens[first + 2]?.text ?? '')) continue;
      item = { k: 'plan', n: null, s: null, m: cleanSan(token.text), d: 0, t: [token.id] };
    }
    const at = aligned.findIndex((i) => i.t[0] > token.id);
    aligned.splice(at < 0 ? aligned.length : at, 0, item);
  }
  return aligned;
}
