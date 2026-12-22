// A small QR code encoder (ISO/IEC 18004): byte mode, error correction level M, versions 1 to 10 (up to
// 213 bytes, plenty for a link), the mask with the lowest penalty. No dependencies; the terminal and the
// dashboard draw the same matrix.

/** A QR code: `size` x `size` modules, true is dark. Row by row, top to bottom. */
export interface QrCode {
  version: number;
  size: number;
  mask: number;
  modules: boolean[][];
}

export class QrTooLongError extends Error {
  constructor(bytes: number) {
    super(`text too long for a QR code here (${bytes} bytes; at most 213)`);
    this.name = 'QrTooLongError';
  }
}

// Level M, versions 1..10: error correction codewords per block, and the number of blocks.
const ECC_PER_BLOCK = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
const BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
const MAX_VERSION = 10;
/** The format bits of level M (00). */
const ECL_M_BITS = 0;

/** Data modules of a version (everything but the function patterns), in bits. */
function rawModules(ver: number): number {
  let r = (16 * ver + 128) * ver + 64;
  if (ver >= 2) {
    const n = Math.floor(ver / 7) + 2;
    r -= (25 * n - 10) * n - 55;
    if (ver >= 7) r -= 36;
  }
  return r;
}

const dataCodewords = (ver: number) => Math.floor(rawModules(ver) / 8) - (ECC_PER_BLOCK[ver] ?? 0) * (BLOCKS[ver] ?? 0);

function alignmentPositions(ver: number): number[] {
  if (ver === 1) return [];
  const n = Math.floor(ver / 7) + 2;
  const size = ver * 4 + 17;
  const step = Math.ceil((ver * 4 + 4) / (n * 2 - 2)) * 2;
  const out = [6];
  for (let pos = size - 7; out.length < n; pos -= step) out.splice(1, 0, pos);
  return out;
}

// ---- Reed-Solomon over GF(256), polynomial 0x11D ----
function gfMul(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z & 0xff;
}

function rsDivisor(degree: number): number[] {
  const r = new Array<number>(degree).fill(0);
  r[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < r.length; j++) {
      r[j] = gfMul(r[j]!, root);
      if (j + 1 < r.length) r[j]! ^= r[j + 1]!;
    }
    root = gfMul(root, 0x02);
  }
  return r;
}

/** The error correction codewords of `data` for a divisor. */
export function rsRemainder(data: readonly number[], divisor: readonly number[]): number[] {
  const r = new Array<number>(divisor.length).fill(0);
  for (const b of data) {
    const factor = b ^ r.shift()!;
    r.push(0);
    divisor.forEach((c, i) => {
      r[i]! ^= gfMul(c, factor);
    });
  }
  return r;
}

/** The 15 format bits (level M) for a mask, with their BCH code and the spec's XOR mask. */
export function formatBits(mask: number): number {
  const data = (ECL_M_BITS << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | (rem & 0x3ff)) ^ 0x5412;
}

/** The 18 version bits (versions 7 and up). */
export function versionBits(ver: number): number {
  let rem = ver;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  return (ver << 12) | (rem & 0xfff);
}

const bit = (x: number, i: number) => ((x >>> i) & 1) !== 0;

function maskAt(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0: return (x + y) % 2 === 0;
    case 1: return y % 2 === 0;
    case 2: return x % 3 === 0;
    case 3: return (x + y) % 3 === 0;
    case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    default: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
  }
}

class Grid {
  readonly modules: boolean[][];
  readonly isFunction: boolean[][];
  constructor(readonly size: number) {
    this.modules = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
    this.isFunction = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  }

  fn(x: number, y: number, dark: boolean): void {
    this.modules[y]![x] = dark;
    this.isFunction[y]![x] = true;
  }
}

function drawFormat(g: Grid, mask: number): void {
  const bits = formatBits(mask);
  for (let i = 0; i <= 5; i++) g.fn(8, i, bit(bits, i));
  g.fn(8, 7, bit(bits, 6));
  g.fn(8, 8, bit(bits, 7));
  g.fn(7, 8, bit(bits, 8));
  for (let i = 9; i < 15; i++) g.fn(14 - i, 8, bit(bits, i));
  for (let i = 0; i < 8; i++) g.fn(g.size - 1 - i, 8, bit(bits, i));
  for (let i = 8; i < 15; i++) g.fn(8, g.size - 15 + i, bit(bits, i));
  g.fn(8, g.size - 8, true);
}

function drawFunctionPatterns(g: Grid, ver: number): void {
  for (let i = 0; i < g.size; i++) {
    g.fn(6, i, i % 2 === 0);
    g.fn(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [[3, 3], [g.size - 4, 3], [3, g.size - 4]] as const) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= g.size || y >= g.size) continue;
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        g.fn(x, y, d !== 2 && d !== 4);
      }
    }
  }
  const pos = alignmentPositions(ver);
  const last = pos.length - 1;
  pos.forEach((px, i) => {
    pos.forEach((py, j) => {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) g.fn(px + dx, py + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    });
  });
  drawFormat(g, 0);
  if (ver >= 7) {
    const bits = versionBits(ver);
    for (let i = 0; i < 18; i++) {
      const a = g.size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      g.fn(a, b, bit(bits, i));
      g.fn(b, a, bit(bits, i));
    }
  }
}

/** The codewords of a version: data blocks, then error correction, interleaved. */
function interleave(data: number[], ver: number): number[] {
  const blocks = BLOCKS[ver]!;
  const eccLen = ECC_PER_BLOCK[ver]!;
  const raw = Math.floor(rawModules(ver) / 8);
  const shortBlocks = blocks - (raw % blocks);
  const shortLen = Math.floor(raw / blocks);
  const div = rsDivisor(eccLen);
  const all: number[][] = [];
  for (let i = 0, k = 0; i < blocks; i++) {
    const dat = data.slice(k, k + shortLen - eccLen + (i < shortBlocks ? 0 : 1));
    k += dat.length;
    const ecc = rsRemainder(dat, div);
    if (i < shortBlocks) dat.push(0);
    all.push([...dat, ...ecc]);
  }
  const out: number[] = [];
  for (let i = 0; i < all[0]!.length; i++) {
    all.forEach((b, j) => {
      if (i !== shortLen - eccLen || j >= shortBlocks) out.push(b[i]!);
    });
  }
  return out;
}

/** The module positions data goes in, in order (the zigzag from the bottom right). */
function dataPath(g: Grid): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let right = g.size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < g.size; v++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const up = ((right + 1) & 2) === 0;
        const y = up ? g.size - 1 - v : v;
        if (!g.isFunction[y]![x]) out.push([x, y]);
      }
    }
  }
  return out;
}

function penalty(m: boolean[][]): number {
  const n = m.length;
  let score = 0;
  const runs = (line: boolean[]) => {
    let s = 0;
    let run = 1;
    for (let i = 1; i <= line.length; i++) {
      if (i < line.length && line[i] === line[i - 1]) run++;
      else {
        if (run >= 5) s += run - 2;
        run = 1;
      }
    }
    // Finder-like 1:1:3:1:1 with four light modules on one side.
    const str = line.map((d) => (d ? '1' : '0')).join('');
    for (const p of ['10111010000', '00001011101']) for (let i = str.indexOf(p); i >= 0; i = str.indexOf(p, i + 1)) s += 40;
    return s;
  };
  for (let y = 0; y < n; y++) score += runs(m[y]!);
  for (let x = 0; x < n; x++) score += runs(m.map((row) => row[x]!));
  for (let y = 0; y + 1 < n; y++) {
    for (let x = 0; x + 1 < n; x++) {
      const c = m[y]![x];
      if (c === m[y]![x + 1] && c === m[y + 1]![x] && c === m[y + 1]![x + 1]) score += 3;
    }
  }
  const dark = m.reduce((a, row) => a + row.filter(Boolean).length, 0);
  score += Math.floor(Math.abs(dark * 20 - n * n * 10) / (n * n)) * 10;
  return score;
}

/** Encode text (UTF-8, byte mode, level M). `mask` forces one mask (tests); otherwise the best one. */
export function encodeQr(text: string, opts: { mask?: number } = {}): QrCode {
  const bytes = [...Buffer.from(text, 'utf8')];
  let ver = 1;
  for (; ver <= MAX_VERSION; ver++) {
    const ccBits = ver <= 9 ? 8 : 16;
    if (4 + ccBits + bytes.length * 8 <= dataCodewords(ver) * 8) break;
  }
  if (ver > MAX_VERSION) throw new QrTooLongError(bytes.length);
  const ccBits = ver <= 9 ? 8 : 16;
  const capacity = dataCodewords(ver) * 8;
  const bits: number[] = [];
  const put = (v: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((v >>> i) & 1);
  };
  put(0b0100, 4);
  put(bytes.length, ccBits);
  for (const b of bytes) put(b, 8);
  put(0, Math.min(4, capacity - bits.length));
  put(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) put(pad, 8);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));

  const size = ver * 4 + 17;
  const base = new Grid(size);
  drawFunctionPatterns(base, ver);
  const codewords = interleave(data, ver);
  const path = dataPath(base);
  path.forEach(([x, y], i) => {
    base.modules[y]![x] = i < codewords.length * 8 && bit(codewords[i >>> 3]!, 7 - (i & 7));
  });

  const withMask = (mask: number): boolean[][] => {
    const g = new Grid(size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        g.modules[y]![x] = base.modules[y]![x]!;
        g.isFunction[y]![x] = base.isFunction[y]![x]!;
        if (!base.isFunction[y]![x] && maskAt(mask, x, y)) g.modules[y]![x] = !g.modules[y]![x];
      }
    }
    drawFormat(g, mask);
    return g.modules;
  };
  let best = opts.mask ?? 0;
  let modules = withMask(best);
  if (opts.mask === undefined) {
    let bestScore = penalty(modules);
    for (let mask = 1; mask < 8; mask++) {
      const m = withMask(mask);
      const s = penalty(m);
      if (s < bestScore) {
        best = mask;
        bestScore = s;
        modules = m;
      }
    }
  }
  return { version: ver, size, mask: best, modules };
}

/** Reads the data codewords back out of a code (tests): unmask, follow the zigzag, undo the interleave. */
export function readQrCodewords(qr: QrCode): { blocks: number[][]; eccLen: number } {
  const g = new Grid(qr.size);
  drawFunctionPatterns(g, qr.version);
  const path = dataPath(g);
  const raw = Math.floor(rawModules(qr.version) / 8);
  const stream: number[] = new Array<number>(raw).fill(0);
  path.forEach(([x, y], i) => {
    if (i >= raw * 8) return;
    const v = qr.modules[y]![x]! !== maskAt(qr.mask, x, y);
    if (v) stream[i >>> 3]! |= 1 << (7 - (i & 7));
  });
  const blocks = BLOCKS[qr.version]!;
  const eccLen = ECC_PER_BLOCK[qr.version]!;
  const shortBlocks = blocks - (raw % blocks);
  const shortLen = Math.floor(raw / blocks);
  // The same order as interleave(): short blocks have no byte at index shortLen - eccLen.
  const out: number[][] = Array.from({ length: blocks }, () => []);
  let k = 0;
  for (let i = 0; i <= shortLen; i++) {
    for (let j = 0; j < blocks; j++) {
      if (i === shortLen - eccLen && j < shortBlocks) continue;
      out[j]!.push(stream[k++]!);
    }
  }
  return { blocks: out, eccLen };
}

/** The code as rows of "1" (dark) and "0" (light), for the dashboard to draw. */
export function qrRows(qr: QrCode): string[] {
  return qr.modules.map((row) => row.map((d) => (d ? '1' : '0')).join(''));
}

/**
 * The code for a terminal: two module rows per line (half blocks), with a quiet zone of `quiet` modules.
 * `color` paints it black on white. Without color, the light modules are the drawn ones, so it reads
 * right on a dark terminal (light text on a dark background), the usual kind.
 */
export function qrTerminal(qr: QrCode, opts: { quiet?: number; color?: boolean } = {}): string {
  const q = opts.quiet ?? 2;
  const n = qr.size + q * 2;
  const isDark = (x: number, y: number) => {
    const xx = x - q;
    const yy = y - q;
    return xx >= 0 && yy >= 0 && xx < qr.size && yy < qr.size && qr.modules[yy]![xx]!;
  };
  const dark = (x: number, y: number) => (opts.color ? isDark(x, y) : !isDark(x, y));
  const lines: string[] = [];
  for (let y = 0; y < n; y += 2) {
    let line = '';
    for (let x = 0; x < n; x++) {
      const top = dark(x, y);
      const bottom = y + 1 < n ? dark(x, y + 1) : !opts.color;
      line += top && bottom ? '\u2588' : top ? '\u2580' : bottom ? '\u2584' : ' ';
    }
    lines.push(opts.color ? `\x1b[30;47m${line}\x1b[0m` : line);
  }
  return lines.join('\n');
}
