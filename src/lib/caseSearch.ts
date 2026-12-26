/**
 * Truck pack's web search: turns what someone types ("case doble de mac viper xip") into web searches, and reads
 * sizes and weights out of the results. Nothing is guessed: a result without three measurements is left out.
 */

export interface WebResult {
  title: string;
  link: string;
  snippet: string;
}

export interface FoundCase {
  name: string;
  /** inches, as the planner keeps them: length and width on the floor, then height */
  l: number;
  w: number;
  h: number;
  /** pounds, when the page gives it */
  wt?: number;
  /** the size of a road case, not of the bare gear */
  isCase: boolean;
  /** the page gave numbers without a unit; the unit was worked out */
  unitGuessed: boolean;
  /** pages that give this same size, the first one being where the name comes from */
  sources: { site: string; url: string }[];
}

type Unit = "mm" | "cm" | "m" | "in" | "ft";
type Side = "l" | "w" | "h" | "d";

const PER_INCH: Record<Unit, number> = { mm: 1 / 25.4, cm: 1 / 2.54, m: 39.3701, in: 1, ft: 12 };

/** Spanish words crews type, in the English most spec sheets use. */
const WORDS: [RegExp, string][] = [
  [/\b(caja|estuche)\b/gi, "case"],
  [/\bba[uú]l(es)?\b/gi, "trunk"],
  [/\bdobles?\b/gi, "dual"],
  [/\b(sencill[oa]|simple|individual)\b/gi, "single"],
  [/\bcabezas? m[oó]vil(es)?\b/gi, "moving head"],
  [/\b(parlante|altavoz|bocina)(e?s)?\b/gi, "speaker"],
  [/\bconsola\b/gi, "console"],
  [/\b(estructura|cercha)s?\b/gi, "truss"],
  [/\bpies?\b/gi, "ft"],
  [/\b(de|del|para|con|la|el|los|las|un|una|y|for|the|of|with)\b/gi, " "],
];

const clean = (s: string) =>
  s
    .replace(/[″“”]|''|’’/g, '"')
    .replace(/[′’‘]/g, "'")
    .replace(/[×✕╳]/g, "x")
    .replace(/[\u00a0\u2009\u202f]/g, " ")
    // 18 1/2 → 18.5
    .replace(/(\d+)[ -](\d)\/(\d{1,2})(?!\d)/g, (m, a, b, c) => (Number(c) ? String(Number(a) + Number(b) / Number(c)) : m));

export const toEnglish = (q: string) => WORDS.reduce((s, [re, en]) => s.replace(re, en), clean(q)).replace(/\s+/g, " ").trim();

const CASE = /flight\s?-?case|road\s?-?case|\bcases?\b|\btrunk\b/i;
const DUAL = /\b(dual|double|twin|two|pair)\b|\b2[ -]?(x|way|unit|pack)\b|\b(for|holds|x) ?2\b/i;
const SINGLE = /\b(single|one)\b|\b1[ -]?(x|way|unit)\b|\b(for|holds) ?1\b/i;

/** The searches to run for what was typed. */
export function caseQueries(typed: string): string[] {
  const q = toEnglish(typed);
  return CASE.test(q) ? [`${q} dimensions weight`, `${q.replace(/\b(flight|road)?\s?-?cases?\b/gi, " ").replace(/\s+/g, " ").trim()} flight case external dimensions L x W x H`] : [`${q} dimensions weight`, `${q} specifications length width height lb`];
}

// ---------- reading measurements ----------

const NUM = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d \d{3}(?= ?(?:x|mm))|\d+(?:[.,]\d+)?`;
const UNIT = String.raw`mm|cm|m(?![a-z])|inch(?:es)?|in(?![a-z])\.?|"|ft\.?|feet|foot|'`;
const SIDE = String.raw`length|width|height|depth|long|wide|high|tall|deep|[lwhd](?![a-z])`;
const ITEM = String.raw`(?:(${SIDE})[ :]*)?(?<![\d.,])(${NUM})\s*(${UNIT})?(?:\s*\(?(${SIDE})\)?)?(?:\s*\([^)]{0,24}\))?`;
const SEP = String.raw`\s*(x|\*|/|by)\s*`;
const TRIPLE = new RegExp(ITEM + SEP + ITEM + SEP + ITEM, "gi");

const num = (t: string, s = t.replace(" ", "")) => Number(/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s) ? s.replace(/,/g, "") : s.replace(",", "."));

const unitOf = (s: string | undefined): Unit | null => {
  if (!s) return null;
  const u = s.toLowerCase();
  if (u === "mm" || u === "cm" || u === "m") return u;
  return u === "'" || u.startsWith("f") ? "ft" : "in";
};

const sideOf = (s: string | undefined): Side | null => {
  if (!s) return null;
  const c = s.toLowerCase();
  if (c === "tall" || c[0] === "h") return "h";
  return c[0] as Side;
};

interface Size {
  l: number;
  w: number;
  h: number;
  unitGuessed: boolean;
  /** the page says which number is the height */
  sided: boolean;
}

/** Three measurements as a case on the floor: the height as given, the longer of the other two as the length. */
function lay(v: [number, number, number], sides: (Side | null)[], long: boolean, unitGuessed: boolean): Size | null {
  if (v.some((n) => !(n >= 1.5 && n <= 700)) || Math.max(...v) < 8) return null;
  const at = sides.indexOf("h");
  let h = v[at >= 0 ? at : 2];
  let [w, l] = v.filter((_, i) => i !== (at >= 0 ? at : 2)).sort((a, b) => a - b);
  // truss travels lying down, whatever order the page lists it in
  if (long && h > l) [h, w, l] = [...v].sort((a, b) => a - b);
  const r = (n: number) => Math.round(n * 10) / 10;
  return { l: r(l), w: r(w), h: r(h), unitGuessed, sided: at >= 0 };
}

// the space inside a case, or the carton it ships in, isn't what takes room in the truck
const NOT_OUTSIDE = /\b(internal|inside|interior|inner|package|packaging|shipping|carton)\b[^.;|]{0,30}$/i;

export function readSize(raw: string, long = false): Size | null {
  const text = clean(raw);
  const before45 = (m: RegExpExecArray) => text.slice(Math.max(0, m.index - 45), m.index);
  const triples = [...text.matchAll(TRIPLE)];
  // when a page gives both the inside and the outside, the outside is what counts
  const outer = triples.filter((m) => /\b(external|exterior|outside|outer|overall|OD)\b[^;|]*$/i.test(before45(m)));
  for (const m of [...outer, ...triples]) {
    const before = before45(m);
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 16);
    if (NOT_OUTSIDE.test(before)) continue;
    const items = [m.slice(1, 5), m.slice(6, 10), m.slice(11, 15)];
    const own = items.map((i) => unitOf(i[2]));
    // 10/12/2024 is a date, not a size
    if ((m[5] === "/" || m[10] === "/") && own.some((u) => !u)) continue;
    const near = /\b(mm|cm|inches|in)\b/i.exec(before.slice(-25)) ?? /^\s*\(?(mm|cm|inches|in)\b/i.exec(after);
    const values = items.map((i) => num(i[1])) as [number, number, number];
    const shared = own[2] ?? own[1] ?? own[0] ?? unitOf(near?.[1]);
    // no unit anywhere: decimal commas are European (cm), and nothing here is 250 inches long
    const guess: Unit = items.some((i) => /,\d{1,2}$/.test(i[1])) ? "cm" : Math.max(...values) >= 250 ? "mm" : "in";
    let sides = items.map((i) => sideOf(i[0]) ?? sideOf(i[3]));
    if (sides.some((s) => !s)) {
      // "Dimensions (W x H x D)" before the numbers, or "(LxWxH)" after them
      const order = /\b([lwhd])\s*[x/]\s*([lwhd])\s*[x/]\s*([lwhd])\b(?!.*\b[lwhd]\s*[x/]\s*[lwhd]\b)/i.exec(before) ?? /^[^a-z\d]*([lwhd])\s*[x/]\s*([lwhd])\s*[x/]\s*([lwhd])\b/i.exec(after);
      sides = order ? order.slice(1, 4).map(sideOf) : [null, null, null];
    }
    const size = lay(values.map((v, i) => v * PER_INCH[own[i] ?? shared ?? guess]) as [number, number, number], sides, long, !shared);
    if (size) return size;
  }

  // "Length: 18.9 in · Width: 11.2 in · Height: 30.6 in"
  const get = (words: string) => {
    let best = 0;
    for (const m of text.matchAll(new RegExp(String.raw`(?<!cable )\b(?:${words})\b(?:\s*\([^)]{0,30}\))?[\s:=.]{0,6}(${NUM})\s*(${UNIT})`, "gi"))) best = Math.max(best, num(m[1]) * PER_INCH[unitOf(m[2])!]);
    return best;
  };
  const h = get("height|alto|altura");
  const w = get("width|ancho");
  const l = get("length|largo") || get("depth|profundidad");
  return h && w && l ? lay([l, w, h], [null, null, "h"], long, false) : null;
}

/** Pounds: the number next to "weight", else the first weight that isn't a load rating. */
export function readWeight(raw: string): number | undefined {
  const text = clean(raw);
  let first: number | undefined;
  for (const m of text.matchAll(new RegExp(String.raw`(?<![\d.,])(${NUM})\s*(lbs?|pounds|kgs?|kilos?)\b`, "gi"))) {
    // only what follows the previous number: "Capacity 2000 lbs Weight 141 lbs"
    const before = text.slice(Math.max(0, m.index - 28), m.index).split(/\d/).pop()!;
    if (/^\s*(\/|per\b)/i.test(text.slice(m.index + m[0].length))) continue;
    if (/capacity|\bload|max|udl|span|supports?|leg weight|m[aá]x/i.test(before)) continue;
    const lb = num(m[1]) * (/^k/i.test(m[2]) ? 2.20462 : 1);
    if (!(lb >= 1 && lb <= 20000)) continue;
    if (/weigh|peso|gewicht|poids/i.test(before)) return Math.round(lb);
    first ??= Math.round(lb);
  }
  return first;
}

// ---------- picking results ----------

// posts and videos: sizes there are often wrong or about something else
const SKIP = /(^|\.)(facebook|instagram|youtube|tiktok|pinterest|reddit|x|twitter|quora)\.com$/i;

const flat = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

/** Whether a word of the search is in the text; numbers and short model names must match whole. */
const has = (text: string, word: string) =>
  word.length > 3 && !/\d/.test(word) ? text.includes(word) : new RegExp(`(?<![a-z0-9])${word}(?![a-z0-9])`).test(text) || (/^\d+$/.test(word) && new RegExp(`(?<!\\d)${word}(?=ft|')`).test(text));

export function readResults(typed: string, results: WebResult[]): FoundCase[] {
  const q = toEnglish(typed);
  const wantsCase = CASE.test(q);
  const long = /\btruss\b/i.test(q);
  const wantsDual = DUAL.test(q);
  const wantsSingle = SINGLE.test(q);
  const feet = /(\d+(?:\.\d+)?)\s*('|ft\b|feet\b|foot\b)/i.exec(q);
  const metres = /(\d+(?:[.,]\d+)?)\s*m\b/i.exec(q);
  const wantLen = long ? (feet ? Number(feet[1]) * 12 : metres ? num(metres[1]) * PER_INCH.m : 0) : 0;
  const words = flat(q)
    .split(/[^a-z0-9]+/)
    .map((w) => (/^[a-z]{4,}[^s]s$/.test(w) ? w.slice(0, -1) : w))
    .filter((w) => w && !/^(flight|road|cases?|dual|single|ft|feet|foot|x|way|l|m)$/.test(w));
  // a model like "k2" has to be what the page is about
  const model = words.filter((w) => /[a-z]/.test(w) && /\d/.test(w));

  const found: (FoundCase & { score: number; sided: boolean })[] = [];
  const seen = new Set<string>();
  for (const r of results) {
    let url: URL;
    try {
      url = new URL(r.link);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(url.protocol) || SKIP.test(url.hostname)) continue;
    url.searchParams.delete("srsltid");
    let path = url.pathname;
    try {
      path = decodeURIComponent(path);
    } catch {}
    const about = flat(`${clean(r.title)} ${path.replace(/[-_/+.]/g, " ")}`);
    // both searches often bring the same page, each with another piece of it
    if (seen.has(url.href)) {
      const f = found.find((x) => x.sources[0].url === url.href);
      if (f) f.wt ??= readWeight(r.snippet);
      continue;
    }
    const all = `${about} ${flat(clean(r.snippet))}`;
    if (model.some((w) => !has(about, w))) continue;
    const share = (text: string) => (words.length ? words.filter((w) => has(text, w)).length / words.length : 0);
    if (share(all) < 0.6) continue;
    const size = readSize(r.snippet, long) ?? readSize(r.title, long);
    if (!size || (wantLen && Math.abs(size.l - wantLen) > 8)) continue;
    seen.add(url.href);

    const isCase = CASE.test(about.replace(/case insert/g, "")) || /truck pack size|\bOD:/i.test(r.snippet);
    // no road case is longer than a truss: a page with its millimetres written as inches
    if (isCase && !long && size.l > 124) continue;
    const many = /\b([3-9]|1\d)[ -]?(x|way|unit)\b|\b(x|holds|for) ?[3-9]\b/i.test(about);
    const count = (wantsDual ? (DUAL.test(about) ? 2 : SINGLE.test(about) || many ? -2 : 0) : 0) + (wantsSingle ? (SINGLE.test(about) ? 2 : DUAL.test(about) || many ? -2 : 0) : 0);
    const score = share(about) * 3 + (wantsCase === isCase ? 3 : 0) + count - (size.unitGuessed ? 2 : 0);
    const wt = readWeight(r.snippet);
    const source = { site: url.hostname.replace(/^www\./, ""), url: url.href };

    // the same size, even when one page lists its sides in another order
    const sorted = (s: { l: number; w: number; h: number }) => [s.l, s.w, s.h].sort((a, b) => a - b);
    const same = found.find((f) => f.isCase === isCase && sorted(f).every((v, i) => Math.abs(v - sorted(size)[i]) <= Math.max(0.6, v * 0.02)));
    if (same) {
      if (!same.sided && size.sided) Object.assign(same, { l: size.l, w: size.w, h: size.h, sided: true });
      if (!same.sources.some((s) => s.site === source.site)) {
        same.sources.push(source);
        same.score += 1;
      }
      same.wt ??= wt;
      // another page gives the same numbers with their unit
      if (same.unitGuessed && !size.unitGuessed) {
        same.unitGuessed = false;
        same.score += 2;
      }
      continue;
    }
    const name = clean(r.title).split(/ [|–—] /)[0].replace(/\s*(\.\.\.|…)\s*$/, "").replace(/\.pdf$/i, "").trim().slice(0, 60);
    found.push({ name: name || typed.slice(0, 60), ...size, wt, isCase, sources: [source], score });
  }
  return found
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
    .map(({ name, l, w, h, wt, isCase, unitGuessed, sources }) => ({ name, l, w, h, wt, isCase, unitGuessed, sources: sources.slice(0, 4) }));
}
