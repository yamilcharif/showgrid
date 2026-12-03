/**
 * Reads a list from a picture: a photo, a screenshot, a scan, or a PDF whose words were turned into an image or lines.
 * The words are read on this device (tesseract.js), then laid back out as a table: lines become rows, and the gaps
 * line up into columns, anchored on the header row (Fixture ID, Unit Number, Instrument Type, Position…) when there is one.
 */
import { detectFixture } from "./labels";

/** A word read from a picture, in pixels from the top-left of its page. */
export interface OcrWord {
  s: string;
  x: number;
  y: number;
  w: number;
  h: number;
  page: number;
}

/** iPhone and iPad refuse canvases bigger than this, so pages are drawn within it. */
const MAX_AREA = 16_000_000;
const MAX_PAGES = 10;

export const isImage = (f: File) => f.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name);

/** Each PDF page drawn to a canvas, big enough for small type (about 3× its printed size). */
export async function pdfPageImages(file: File): Promise<HTMLCanvasElement[]> {
  const { getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(await file.arrayBuffer()));
  const out: HTMLCanvasElement[] = [];
  for (let p = 1; p <= Math.min(pdf.numPages, MAX_PAGES); p++) {
    const page = await pdf.getPage(p);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(3, Math.sqrt(MAX_AREA / (base.width * base.height)));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport, canvas } as never).promise;
    out.push(canvas);
  }
  return out;
}

/** The words of each picture, with where they sit. English and Spanish headers are both read. */
export async function ocrWords(images: (Blob | HTMLCanvasElement)[], onPage?: (n: number, of: number) => void): Promise<OcrWord[]> {
  const { createWorker } = await import("tesseract.js");
  const worker = await createWorker("eng+spa");
  const words: OcrWord[] = [];
  try {
    for (let i = 0; i < images.length; i++) {
      onPage?.(i + 1, images.length);
      const { data } = await worker.recognize(images[i] as never, {}, { blocks: true });
      for (const b of data.blocks ?? [])
        for (const p of b.paragraphs)
          for (const l of p.lines)
            for (const w of l.words) {
              const s = w.text.trim();
              // a stray mark read as a letter (a table rule, a dot) has low confidence; keep real words
              if (!s || w.confidence < 35 || /^[|_\-—=~.,:;'"`]+$/.test(s)) continue;
              words.push({ s, x: w.bbox.x0, y: w.bbox.y0, w: w.bbox.x1 - w.bbox.x0, h: w.bbox.y1 - w.bbox.y0, page: i + 1 });
            }
    }
  } finally {
    await worker.terminate();
  }
  return words;
}

interface Cell {
  s: string;
  x0: number;
  x1: number;
}

const median = (xs: number[]) => {
  const v = [...xs].sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length / 2)] : 0;
};

interface Line {
  cells: Cell[];
  mid: number;
  h: number;
  page: number;
}

/** Words on the same line, left to right, joined into cells: a gap wider than a space starts a new cell. */
function lines(words: OcrWord[]): Line[] {
  const out: Line[] = [];
  const pages = [...new Set(words.map((w) => w.page))].sort((a, b) => a - b);
  for (const pg of pages) {
    const ws = words.filter((w) => w.page === pg).sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2));
    const rows: { mid: number; h: number; ws: OcrWord[] }[] = [];
    for (const w of ws) {
      const mid = w.y + w.h / 2;
      const row = rows.find((r) => Math.abs(r.mid - mid) < Math.min(r.h, w.h) * 0.6);
      if (row) {
        row.ws.push(w);
        row.mid = (row.mid * (row.ws.length - 1) + mid) / row.ws.length;
      } else rows.push({ mid, h: w.h, ws: [w] });
    }
    rows.sort((a, b) => a.mid - b.mid);
    for (const r of rows) {
      const sorted = r.ws.sort((a, b) => a.x - b.x);
      // the space between words of one phrase is about a third of their height; table columns can sit just a letter apart
      const gap = median(sorted.map((w) => w.h)) * 0.75;
      const cells: Cell[] = [];
      for (const w of sorted) {
        const last = cells[cells.length - 1];
        if (last && w.x - last.x1 < gap) {
          last.s += " " + w.s;
          last.x1 = Math.max(last.x1, w.x + w.w);
        } else cells.push({ s: w.s, x0: w.x, x1: w.x + w.w });
      }
      out.push({ cells, mid: r.mid, h: r.h, page: pg });
    }
  }
  return out;
}

const fixtureHits = (cells: string[]) => Object.values(detectFixture(cells)).filter((i) => i >= 0).length;

/**
 * The words as a table. The header is the first line that names fixture columns (or, failing that, the line with the
 * most cells near the top); every other line's cells go under the header cell they sit under, and lines above it
 * (the sheet's title) are left out.
 */
export function wordsToRows(words: OcrWord[]): string[][] {
  const ls = lines(words);
  if (!ls.length) return [];
  let head = ls.findIndex((l) => l.cells.length >= 2 && fixtureHits(l.cells.map((c) => c.s)) >= 2);
  if (head < 0) {
    const top = ls.slice(0, 8);
    const most = Math.max(...top.map((l) => l.cells.length));
    head = most >= 2 ? top.findIndex((l) => l.cells.length === most) : 0;
  }
  const cols = ls[head].cells;
  if (cols.length < 2) return ls.slice(head).map((l) => [l.cells.map((c) => c.s).join(" ")]);
  // a column reaches halfway to its neighbours, so a value wider or narrower than its header still lands under it
  const mids = cols.map((c) => (c.x0 + c.x1) / 2);
  const columnOf = (c: Cell) => {
    let best = 0;
    let bd = Infinity;
    cols.forEach((h, i) => {
      const overlap = Math.min(h.x1, c.x1) - Math.max(h.x0, c.x0);
      const d = overlap > 0 ? -overlap : Math.abs((c.x0 + c.x1) / 2 - mids[i]);
      if (d < bd) [best, bd] = [i, d];
    });
    return best;
  };
  const rows: string[][] = [cols.map((c) => c.s)];
  const same = (r: string[]) => r.join("|").toLowerCase() === rows[0].join("|").toLowerCase();
  // the list ends at a wide blank (the page's footer comes after it) and picks up again on the next page
  let prev = ls[head];
  let open = true;
  for (const l of ls.slice(head + 1)) {
    const row = Array<string>(cols.length).fill("");
    for (const c of l.cells) {
      const i = columnOf(c);
      row[i] = row[i] ? `${row[i]} ${c.s}` : c.s;
    }
    if (l.page !== prev.page) open = true;
    if (same(row)) {
      open = true;
      prev = l;
      continue;
    }
    if (l.page === prev.page && l.mid - prev.mid > Math.max(l.h, prev.h) * 6) open = false;
    if (!open) continue;
    prev = l;
    // a lone word in a table of several columns is a section title or a note, not a row
    if (cols.length >= 3 && row.filter(Boolean).length < 2) continue;
    rows.push(row);
  }
  // a drawing or a blurry page reads as scattered bits, not as rows: without fixture column names, most rows must be
  // filled across at least half the columns, or it isn't a list we can trust
  const named = fixtureHits(rows[0]) >= 2;
  const full = rows.slice(1).filter((r) => r.filter(Boolean).length * 2 >= cols.length).length;
  if (!named && full < (rows.length - 1) * 0.6) return [];
  return rows;
}

/** A table whose header names a fixture ID and its patch or position: a patch list, not a drawing. */
export const isFixtureTable = (rows: string[][]) => {
  if (rows.length < 2) return false;
  const fx = detectFixture(rows[0]);
  return fx.id >= 0 && (fx.addr >= 0 || fx.uni >= 0 || fx.pos >= 0);
};

/** A PDF's own words (page points, y going up) in picture terms, to lay them out as a table the same way. */
export const fromPdfWords = (words: { s: string; x: number; y: number; size: number; w: number; page: number }[]): OcrWord[] =>
  words.map((w) => ({ s: w.s, x: w.x, y: -(w.y + w.size), w: w.w, h: w.size, page: w.page }));

/** The OCR words in the plot reader's terms: page points with y going up, and the type size. */
export function asPlotWords(words: OcrWord[]) {
  return words.map((w) => ({ s: w.s, x: w.x, y: -(w.y + w.h), size: w.h, w: w.w, page: w.page }));
}
