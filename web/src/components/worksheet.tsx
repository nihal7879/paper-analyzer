import { Fragment, useEffect, useState } from "react";
import { MathText } from "@/components/math-text";
import { fileUrl, sourceLine, type PaperMeta } from "@/lib/api";
import { baseNumber, groupKeyOf, type BankEntry } from "@/lib/question-bank";
import { cn } from "@/lib/utils";
import { SECTION_LABEL, SECTIONS, sectionOf, type Section } from "@/lib/question-type";

/**
 * Worksheet PDF that looks like the real paper: every question part is the original crop from the paper,
 * placed at exactly its printed size and position on A4 (so fonts, diagrams, tables, answer lines and spacing
 * match the paper), with our own numbering 1, 2, 3…, "Total for Question" lines and a cover page.
 *
 * Geometry: the PDF page is A4 (210 mm wide) with a 10 mm left margin (see the API's PDF settings and @page
 * below). A crop whose box starts at x0 (fraction of the page width) is placed x0 × 210 mm from the paper's left
 * edge and drawn (x1 − x0) × 210 mm wide; its height follows from the image, so the scale is exactly 1:1.
 * Questions without a crop yet fall back to the text layout.
 *
 * typed = the "Normal" format: our own text, laid out like the paper (Times, number in the margin, (a)/(i)
 * labels, marks on the right, dotted answer lines, Total lines, border and side strip). Answers are shown as a
 * mark-scheme table (Question Number | Answer | Mark) in both formats.
 */

const PAGE_MM = 210;
const LEFT_MARGIN_MM = 10;
/** Where Edexcel prints the bold question number (fraction of the page width). */
const NUMBER_X = 0.075;
const PAGE_H_MM = 297;
/** Room for one question block on a worksheet page (page minus margins, border and the line under it), the Total + Source lines, and the most that may be taken off the last writing area. */
const FIT_MM = 252;
const TAIL_MM = 16;
/** A question up to this much too tall for one page loses whole writing lines at the end; taller ones continue on the next page. */
const TRIM_OK_MM = 45;
/** Height of one slice of a long writing area (about four ruled lines). */
const SLICE_MM = 36;
/** Digit height / font size for the serif number (Times bold), and where the digit top sits in a line-height:1 box. */
const DIGIT_H = 0.66;
const DIGIT_TOP = 0.2;

/** Our number exactly where the paper's own (whited-out) number was: same place, same size. */
function numberStyle(q: WholeQuestion, shift?: (mm: number) => number): React.CSSProperties {
  return numberStyleOf(q.parts[0]?.question.crops?.[0]?.box, shift);
}

/** The same, for any crop whose own printed number was whited out (AQA's "0 1 . 2" labels of the later parts too). */
function numberStyleOf(first: NonNullable<NonNullable<BankEntry["question"]["crops"]>[number]["box"]> | undefined, shift: (mm: number) => number = (mm) => mm): React.CSSProperties {
  const num = first?.num;
  if (!first || !num) return { left: `calc(${NUMBER_X} * ${PAGE_MM}mm - ${LEFT_MARGIN_MM}mm)` };
  const size = (num.h * PAGE_H_MM) / DIGIT_H;
  return {
    left: `calc(${num.x} * ${PAGE_MM}mm - ${LEFT_MARGIN_MM}mm)`,
    top: `${(shift((num.y - first.y0) * PAGE_H_MM) - DIGIT_TOP * size).toFixed(2)}mm`,
    fontSize: `${size.toFixed(2)}mm`,
    fontFamily: '"Times New Roman", Times, serif',
    // the paper's own number ("4:") is still in the picture: ours goes on a white patch exactly over it, so only one shows
    ...(num.cover && num.w
      ? { background: "#fff", minWidth: `${(num.w * PAGE_MM).toFixed(2)}mm`, lineHeight: 1.15, paddingBottom: `${(0.15 * size).toFixed(2)}mm` }
      : {}),
  };
}

/**
 * The question pictures carry bits of the paper's own page border (a vertical line at about 0.058 / 0.942 of the page width,
 * and corners) that would show as a second, shifted border next to ours: show only what lies between 0.062 and 0.935 of the
 * page (at least 2 mm off each side). The mark-scheme pictures are not trimmed: their table borders sit at their edges.
 */
function clipOf(box: { x0: number; x1: number; edge?: { l: number; r: number } }): React.CSSProperties["clipPath"] {
  // (only a picture that reaches the border zone is trimmed: a crop drawn tight around the text, well inside the page,
  // has no border to hide and the 2 mm would cut the first letter of every line, e.g. the older IAL M1 crops at 0.125)
  let l = box.x0 < 0.075 ? Math.max(2, (0.062 - box.x0) * PAGE_MM) : 0;
  let r = box.x1 > 0.922 ? Math.max(2, (box.x1 - 0.935) * PAGE_MM) : 0;
  // AQA / Oxford AQA pages draw their border elsewhere: where it was measured in this picture (box.edge), hide up to that line.
  // Only a plausible border position is trusted (a table or axis line further in must never cut the content or "[n marks]").
  if (box.edge) {
    if (box.edge.l > box.x0 && box.edge.l <= 0.105) l = Math.max(l, (box.edge.l - box.x0) * PAGE_MM);
    if (box.edge.r < box.x1 && box.edge.r >= 0.895) r = Math.max(r, (box.x1 - box.edge.r) * PAGE_MM);
  }
  return `inset(0 ${r.toFixed(2)}mm 0 ${l.toFixed(2)}mm)`;
}

/** AQA and Oxford AQA questions keep the paper's own numbering (see QuestionBlock). */
function isPaperNumbered(q: { meta: PaperMeta }) {
  return /aqa/i.test(`${q.meta.board} ${q.meta.curriculum}`);
}

/** inline = each question's answer right after the question */
type Mode = "none" | "end" | "only" | "inline";

interface WholeQuestion {
  key: string;
  meta: PaperMeta;
  base: string;
  parts: BankEntry[];
  marks: number;
  /** printed number: 1, 2, 3 … (or 1.1, 1.2 … for a similar question added after question 1) */
  label: string;
  /** a similar question: the printed number of the question it was added for */
  similarTo?: string;
}

/** Selected parts -> whole questions (Q17 with all its parts), in the order the teacher picked them. */
export function toWholeQuestions(items: BankEntry[]): WholeQuestion[] {
  const map = new Map<string, WholeQuestion>();
  for (const e of items) {
    const k = groupKeyOf(e);
    let q = map.get(k);
    if (!q) map.set(k, (q = { key: k, meta: e.meta, base: baseNumber(e.question.number), parts: [], marks: 0, label: "" }));
    q.parts.push(e);
  }
  const out = [...map.values()];
  out.forEach((q, i) => {
    q.parts.sort((a, b) => a.order - b.order);
    q.marks = q.parts.reduce((s, p) => s + (p.question.marks ?? 0), 0);
    q.label = String(i + 1);
  });
  return out;
}

/**
 * Picked parts in section order (1 Written, 2 Practical, 3 MCQ), whole questions kept together and in the teacher's
 * order inside each section.
 */
export function bySection(items: BankEntry[]): BankEntry[] {
  const groups = new Map<string, BankEntry[]>();
  for (const e of items) {
    const k = groupKeyOf(e);
    const g = groups.get(k);
    if (g) g.push(e);
    else groups.set(k, [e]);
  }
  const rank = (g: BankEntry[]) => SECTIONS.indexOf(sectionOf(g[0].meta, g.map((e) => e.question)));
  return [...groups.values()]
    .map((g, i) => ({ g, i, r: rank(g) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .flatMap((x) => x.g);
}

/** The number a question shows: always our 1, 2, 3 … (1.1 … for similar), AQA too (its boxes are redrawn with our number). */
function shownNumber(q: WholeQuestion): string {
  return q.label;
}

/** An AQA label as printed ("07.1", "7", "12") with our number instead of the paper's: "01.1" (two digits stay two). */
function aqaRelabel(t: string, n: string): string {
  const s = t.trim();
  const pad = /^\*?0/.test(s) || /^\*?\d{1,2}\./.test(s);
  return s.replace(/^\*?(\d{1,2})/, () => (pad && /^\d$/.test(n) ? n.padStart(2, "0") : n));
}

// ---------------------------------------------------------------- AQA number boxes

/**
 * AQA / Oxford AQA print each number in little square boxes ("0 3", "0 3 . 1") in a column left of the text; AQA Maths a
 * plain bold "3". Not every picture has these positions saved, so the print page finds them itself: in the column
 * between 0.072 and 0.165 of the page width (only the number boxes are printed there) every block of dark rows is one
 * label. kind: "stem" = the question's own number (two boxes), "part" = a part ("0 3 . 1", three boxes), "plain" = a
 * plain number. All values are fractions of the page.
 */
interface NumMark {
  top: number;
  h: number;
  left: number;
  right: number;
  kind: "stem" | "part" | "plain";
}
const COL_A = 0.072;
const COL_B = 0.165;
/** a little to the right of the column, so the last box's right edge is found too */
const COL_C = 0.19;
const scans = new Map<string, Promise<NumMark[] | null>>();
const pendingScans = new Set<Promise<unknown>>();

/** Resolves when every number-box scan started so far is finished (the PDF waits for it). */
export async function worksheetScansDone(): Promise<void> {
  while (pendingScans.size) await Promise.all([...pendingScans]);
}

type Crop = NonNullable<BankEntry["question"]["crops"]>[number];

function scanNumbers(c: Crop): Promise<NumMark[] | null> {
  const key = c.path!;
  let job = scans.get(key);
  if (job) return job;
  job = new Promise<NumMark[] | null>((resolve) => {
    const img = new Image();
    // a separate copy of the picture, read with permission (CORS); if that is refused, the paper's numbers just stay
    img.crossOrigin = "anonymous";
    img.onerror = () => resolve(null);
    img.onload = () => {
      try {
        const b = c.box;
        const pw = img.naturalWidth / (b.x1 - b.x0);
        const ph = img.naturalHeight / (b.y1 - b.y0);
        const xa = Math.max(0, Math.round((COL_A - b.x0) * pw));
        const xb = Math.min(img.naturalWidth, Math.round((COL_B - b.x0) * pw));
        const xc = Math.min(img.naturalWidth, Math.round((COL_C - b.x0) * pw));
        const H = img.naturalHeight;
        if (xb - xa < 10) return resolve([]);
        const W = xc - xa;
        const cv = document.createElement("canvas");
        cv.width = W;
        cv.height = H;
        const ctx = cv.getContext("2d", { willReadFrequently: true })!;
        ctx.drawImage(img, xa, 0, W, H, 0, 0, W, H);
        const data = ctx.getImageData(0, 0, W, H).data;
        const dark = (x: number, y: number) => {
          const o = (y * W + x) * 4;
          return data[o] * 0.3 + data[o + 1] * 0.59 + data[o + 2] * 0.11 < 140;
        };
        const gap = Math.max(2, Math.round(0.001 * ph));
        const out: NumMark[] = [];
        let cur: { y0: number; y1: number; l: number; r: number } | null = null;
        const flush = () => {
          if (!cur) return;
          const hFr = (cur.y1 - cur.y0 + 1) / ph;
          // the last box's right edge: the right-most line that runs (nearly) the label's full height, i.e. a box border
          // (never the text after it, which on some papers starts right next to the boxes)
          const fullRun = (x: number) => {
            let best = 0;
            for (let y = cur!.y0, run = 0; y <= cur!.y1; y++) {
              run = dark(x, y) ? run + 1 : 0;
              best = Math.max(best, run);
            }
            return best >= 0.8 * (cur!.y1 - cur!.y0 + 1);
          };
          let r = cur.r;
          for (let x = cur.l; x < W; x++) if (fullRun(x)) r = x;
          const left = b.x0 + (xa + cur.l) / pw;
          const right = b.x0 + (xa + r + 1) / pw;
          // a box: its left border is dark (nearly) all the way down; a graph or table reaching into the column is not
          let border = 0;
          for (let x = cur.l; x <= cur.l + Math.max(3, Math.round(0.003 * pw)) && x < W; x++) {
            let run = 0;
            for (let y = cur.y0; y <= cur.y1; y++) {
              run = dark(x, y) ? run + 1 : 0;
              border = Math.max(border, run);
            }
          }
          const boxed = border >= 0.8 * (cur.y1 - cur.y0 + 1);
          // a tiny speck is no number; something taller than a box is not a label (a figure reaching into the column)
          // a label is at least two boxes ("0 3"): a single square is a graph key's swatch, not a number (9610_s23_1 Q3)
          const wide = (right - left) * PAGE_MM >= 1.6 * hFr * PAGE_H_MM;
          if (hFr >= 0.013 && hFr <= 0.03 && boxed && wide) out.push({ top: b.y0 + cur.y0 / ph, h: hFr, left, right, kind: right - left > 0.075 ? "part" : "stem" });
          else if (hFr >= 0.004 && hFr < 0.013) out.push({ top: b.y0 + cur.y0 / ph, h: hFr, left, right: b.x0 + (xa + cur.r + 1) / pw, kind: "plain" });
          cur = null;
        };
        for (let y = 0; y < H; y++) {
          let l = -1;
          let r = -1;
          for (let x = 0; x < xb - xa; x++)
            if (dark(x, y)) {
              if (l < 0) l = x;
              r = x;
            }
          if (l < 0) {
            if (cur && y - cur.y1 > gap) flush();
            continue;
          }
          if (cur && y - cur.y1 <= gap) cur = { y0: cur.y0, y1: y, l: Math.min(cur.l, l), r: Math.max(cur.r, r) };
          else {
            flush();
            cur = { y0: y, y1: y, l, r };
          }
        }
        flush();
        resolve(out);
      } catch {
        resolve(null); // the picture could not be read (no permission): keep the paper's numbers
      }
    };
    img.src = fileUrl(key);
  });
  scans.set(key, job);
  pendingScans.add(job);
  void job.finally(() => pendingScans.delete(job!));
  return job;
}

// ---------------------------------------------------------------- answer space ("Original (no answer space)")

/**
 * Empty answer space in a question picture: blank rows and the ruled / dotted writing lines. Every run of such rows taller
 * than SPACE_MIN_MM is cut out, leaving SPACE_KEEP_MM, so the questions sit close together. A run with only ONE line in it
 * keeps that line (it may be a diagram's ground line or a table edge, not writing lines). Tables, grids, graphs and
 * diagrams always have ink in their rows (their vertical lines), so they are never cut. Values: fractions of the picture.
 */
interface SpaceCut {
  from: number;
  to: number;
}
const SPACE_MIN_MM = 8;
const SPACE_KEEP_MM = 3;
const spaceScans = new Map<string, Promise<SpaceCut[] | null>>();

function scanSpace(c: Crop): Promise<SpaceCut[] | null> {
  const key = c.path!;
  let job = spaceScans.get(key);
  if (job) return job;
  job = new Promise<SpaceCut[] | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onerror = () => resolve(null);
    img.onload = () => {
      try {
        const b = c.box;
        const W = img.naturalWidth;
        const H = img.naturalHeight;
        const pw = W / (b.x1 - b.x0);
        const ph = H / (b.y1 - b.y0);
        // only the writing area of the page: not the border, the side strips or the AQA box (b.edge)
        const left = Math.max(0.075, b.edge && b.edge.l <= 0.105 ? b.edge.l + 0.006 : 0);
        const right = Math.min(0.925, b.edge && b.edge.r >= 0.895 ? b.edge.r - 0.006 : 1);
        const xa = Math.max(0, Math.round((left - b.x0) * pw));
        const xb = Math.min(W, Math.round((right - b.x0) * pw));
        if (xb - xa < 20 || H < 10) return resolve([]);
        const cv = document.createElement("canvas");
        cv.width = W;
        cv.height = H;
        const ctx = cv.getContext("2d", { willReadFrequently: true })!;
        ctx.drawImage(img, 0, 0);
        const data = ctx.getImageData(0, 0, W, H).data;
        const dark = (x: number, y: number) => {
          const o = (y * W + x) * 4;
          return data[o] * 0.3 + data[o + 1] * 0.59 + data[o + 2] * 0.11 < 170;
        };
        // a vertical line down most of the picture (a border, the AQA margin line) is not content
        const colDark = new Uint32Array(xb - xa);
        for (let y = 0; y < H; y++) for (let x = xa; x < xb; x++) if (dark(x, y)) colDark[x - xa]++;
        const skip = colDark.map((n) => (n > 0.6 * H ? 1 : 0));
        const rowN = new Uint32Array(H);
        const rowL = new Int32Array(H).fill(-1);
        const rowR = new Int32Array(H).fill(-1);
        for (let y = 0; y < H; y++)
          for (let x = xa; x < xb; x++)
            if (!skip[x - xa] && dark(x, y)) {
              rowN[y]++;
              if (rowL[y] < 0) rowL[y] = x;
              rowR[y] = x;
            }
        // a crossed-out empty page ("DO NOT WRITE ON THIS PAGE" with one long diagonal line): most rows hold only a few
        // dots of that line, moving steadily across the page. Such a page is left out whole.
        const thin: [number, number][] = [];
        for (let y = 0; y < H; y++) if (rowN[y] > 0 && rowN[y] <= 10) thin.push([y, (rowL[y] + rowR[y]) / 2]);
        if (thin.length > 0.6 * H) {
          const n = thin.length;
          const my = thin.reduce((a, [y]) => a + y, 0) / n;
          const mx = thin.reduce((a, [, x]) => a + x, 0) / n;
          let sxy = 0;
          let sxx = 0;
          let syy = 0;
          for (const [y, x] of thin) {
            sxy += (y - my) * (x - mx);
            sxx += (x - mx) ** 2;
            syy += (y - my) ** 2;
          }
          const corr = Math.abs(sxy) / Math.sqrt(sxx * syy || 1);
          const span = Math.max(...thin.map(([, x]) => x)) - Math.min(...thin.map(([, x]) => x));
          if (corr > 0.97 && span > 0.5 * (xb - xa)) return resolve([{ from: 0, to: 1 }]);
        }
        // ink bands; a thin band across most of the width is a writing line
        const blank = new Uint8Array(H);
        const lines: { a: number; b: number }[] = [];
        const lineH = Math.max(2, Math.round(0.0022 * ph));
        for (let y = 0; y < H; ) {
          if (rowN[y] < 2) {
            blank[y] = 1;
            y++;
            continue;
          }
          let e = y;
          let l = rowL[y];
          let rr = rowR[y];
          while (e + 1 < H && rowN[e + 1] >= 2) {
            e++;
            l = Math.min(l, rowL[e]);
            rr = Math.max(rr, rowR[e]);
          }
          if (e - y + 1 <= lineH && rr - l >= 0.45 * (xb - xa)) {
            lines.push({ a: y, b: e });
            for (let k = y; k <= e; k++) blank[k] = 1;
          }
          y = e + 1;
        }
        // a run holding exactly one line keeps that line
        const runs = () => {
          const out: { a: number; b: number }[] = [];
          for (let y = 0; y < H; ) {
            if (!blank[y]) {
              y++;
              continue;
            }
            let e = y;
            while (e + 1 < H && blank[e + 1]) e++;
            out.push({ a: y, b: e });
            y = e + 1;
          }
          return out;
        };
        for (const run of runs()) {
          const inRun = lines.filter((ln) => ln.a >= run.a && ln.b <= run.b);
          if (inRun.length === 1) for (let k = inRun[0].a; k <= inRun[0].b; k++) blank[k] = 0;
        }
        const minPx = (SPACE_MIN_MM / 297) * ph;
        const keepPx = (SPACE_KEEP_MM / 297) * ph;
        const cuts: SpaceCut[] = [];
        for (const run of runs()) {
          const len = run.b - run.a + 1;
          if (len < minPx) continue;
          const atTop = run.a === 0;
          const atEnd = run.b === H - 1;
          // keep a little space: above and below a run in the middle, only above the run at the end
          const from = atTop ? 0 : run.a + (atEnd ? keepPx : keepPx / 2);
          const to = atEnd ? H : run.b + 1 - (atTop ? keepPx / 2 : keepPx / 2);
          if (to - from > 1) cuts.push({ from: from / H, to: to / H });
        }
        resolve(cuts);
      } catch {
        resolve(null); // the picture could not be read: it prints whole
      }
    };
    img.src = fileUrl(key);
  });
  spaceScans.set(key, job);
  pendingScans.add(job);
  void job.finally(() => pendingScans.delete(job!));
  return job;
}

/** Answer space found in each crop (key = picture path); null until scanned / when off. */
function useSpaceCuts(crops: Crop[], on: boolean): Map<string, SpaceCut[] | null> | null {
  const key = on ? crops.map((c) => c.path).join("|") : "";
  const [cuts, setCuts] = useState<Map<string, SpaceCut[] | null> | null>(null);
  useEffect(() => {
    if (!key) return;
    let live = true;
    const list = key.split("|");
    const all = Promise.all(list.map((path) => scanSpace(crops.find((c) => c.path === path)!))).then((r) => {
      if (live) setCuts(new Map(list.map((path, i) => [path, r[i]])));
    });
    pendingScans.add(all);
    void all.finally(() => pendingScans.delete(all));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return on ? cuts : null;
}

/** A point of a crop (mm from its top) after the cuts above it are taken out. */
function cutShift(cuts: SpaceCut[] | null | undefined, hMm: number): (mm: number) => number {
  if (!cuts?.length) return (mm) => mm;
  return (mm) => {
    let out = mm;
    for (const k of cuts) {
      const a = k.from * hMm;
      const b = k.to * hMm;
      if (mm >= b) out -= b - a;
      else if (mm > a) out -= mm - a;
    }
    return out;
  };
}

/** A crop printed without its answer space: the kept bands of the picture, one under another. */
function CompactCrop({ c, cuts, alt, noClip }: { c: Crop; cuts: SpaceCut[]; alt: string; noClip: boolean }) {
  const hMm = (c.box.y1 - c.box.y0) * PAGE_H_MM;
  const left = `calc(${c.box.x0} * ${PAGE_MM}mm - ${LEFT_MARGIN_MM}mm)`;
  const width = `calc(${c.box.x1 - c.box.x0} * ${PAGE_MM}mm)`;
  const bands: { a: number; b: number }[] = [];
  let at = 0;
  for (const k of cuts) {
    if (k.from > at) bands.push({ a: at, b: k.from });
    at = Math.max(at, k.to);
  }
  if (at < 1) bands.push({ a: at, b: 1 });
  return (
    <>
      {bands.map((band, i) => (
        <div key={i} className="ws-cut" style={{ height: `${((band.b - band.a) * hMm).toFixed(2)}mm`, marginLeft: left, width }}>
          <img className="ws-crop" src={fileUrl(c.path!)} alt={i === 0 ? alt : ""} style={{ width, marginTop: `${(-band.a * hMm).toFixed(2)}mm`, clipPath: noClip ? undefined : clipOf(c.box) }} />
        </div>
      ))}
    </>
  );
}

/**
 * AQA mark scheme rows: the number ("03.5") is in the table's first column, between its left border and the first column
 * line. Those two lines are found (columns dark nearly top to bottom); each block of text rows between them is one label.
 * Values are fractions of the picture (0-1).
 */
interface MsMark {
  top: number;
  h: number;
  left: number;
  right: number;
}
const msScans = new Map<string, Promise<MsMark[] | null>>();

function scanMsNumbers(c: MsCrop): Promise<MsMark[] | null> {
  const key = c.path!;
  let job = msScans.get(key);
  if (job) return job;
  job = new Promise<MsMark[] | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onerror = () => resolve(null);
    img.onload = () => {
      try {
        const W = img.naturalWidth;
        const H = img.naturalHeight;
        const cw = Math.round(W * 0.3); // the first column is well inside the left 30 %
        const cv = document.createElement("canvas");
        cv.width = cw;
        cv.height = H;
        const ctx = cv.getContext("2d", { willReadFrequently: true })!;
        ctx.drawImage(img, 0, 0, cw, H, 0, 0, cw, H);
        const data = ctx.getImageData(0, 0, cw, H).data;
        const dark = (x: number, y: number) => {
          const o = (y * cw + x) * 4;
          return data[o] * 0.3 + data[o + 1] * 0.59 + data[o + 2] * 0.11 < 140;
        };
        // vertical lines: columns dark for at least 85 % of the height
        const lines: number[] = [];
        for (let x = 0; x < cw; x++) {
          let n = 0;
          for (let y = 0; y < H; y++) if (dark(x, y)) n++;
          if (n >= 0.85 * H && (lines.length === 0 || x - lines[lines.length - 1] > 3)) lines.push(x);
        }
        if (lines.length < 2) return resolve([]);
        // the left border may be missing in a crop: then the first line found is the column line
        const [a, bLine] = lines[0] < 0.04 * W ? [lines[0], lines[1]] : [0, lines[0]];
        const xa = a + 4;
        const xb = bLine - 3;
        if (xb - xa < 8) return resolve([]);
        // page height in pixels, from the crop's place on its page
        const pagePx = H / (c.box.y1 - c.box.y0);
        const gap = Math.max(3, Math.round(0.003 * pagePx));
        const out: MsMark[] = [];
        let cur: { y0: number; y1: number; l: number; r: number } | null = null;
        const flush = () => {
          if (!cur) return;
          const hPage = (cur.y1 - cur.y0 + 1) / pagePx;
          // one line of label text (a horizontal table line is thinner, a block of text taller)
          if (hPage >= 0.005 && hPage <= 0.02) out.push({ top: cur.y0 / H, h: (cur.y1 - cur.y0 + 1) / H, left: cur.l / W, right: (cur.r + 1) / W });
          cur = null;
        };
        for (let y = 0; y < H; y++) {
          let l = -1;
          let r = -1;
          let n = 0;
          for (let x = xa; x < xb; x++)
            if (dark(x, y)) {
              n++;
              if (l < 0) l = x;
              r = x;
            }
          // a horizontal table line crosses the whole column: not text
          if (l < 0 || n > 0.8 * (xb - xa)) {
            if (cur && y - cur.y1 > gap) flush();
            continue;
          }
          if (cur && y - cur.y1 <= gap) cur = { y0: cur.y0, y1: y, l: Math.min(cur.l, l), r: Math.max(cur.r, r) };
          else {
            flush();
            cur = { y0: y, y1: y, l, r };
          }
        }
        flush();
        resolve(out);
      } catch {
        resolve(null);
      }
    };
    img.src = fileUrl(key);
  });
  msScans.set(key, job);
  pendingScans.add(job);
  void job.finally(() => pendingScans.delete(job!));
  return job;
}

type MsCrop = NonNullable<BankEntry["question"]["msCrops"]>[number];

/** Mark-scheme number labels found in each AQA mark-scheme picture without saved labels (key = picture path). */
function useMsMarks(crops: MsCrop[]): Map<string, MsMark[] | null> | null {
  const key = crops.map((c) => c.path).join("|");
  const [marks, setMarks] = useState<Map<string, MsMark[] | null> | null>(null);
  useEffect(() => {
    if (!key) return;
    let live = true;
    const list = key.split("|");
    const all = Promise.all(list.map((path) => scanMsNumbers(crops.find((c) => c.path === path)!))).then((r) => {
      if (live) setMarks(new Map(list.map((path, i) => [path, r[i]])));
    });
    pendingScans.add(all);
    void all.finally(() => pendingScans.delete(all));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return key ? marks : null;
}

/** Number boxes found in each crop of an AQA question (key = picture path); null until scanned / when not AQA. */
function useNumberMarks(crops: Crop[], on: boolean): Map<string, NumMark[] | null> | null {
  const key = on ? crops.map((c) => c.path).join("|") : "";
  const [marks, setMarks] = useState<Map<string, NumMark[] | null> | null>(null);
  useEffect(() => {
    if (!key) return;
    let live = true;
    const list = key.split("|");
    const jobs = list.map((path) => scanNumbers(crops.find((c) => c.path === path)!));
    const all = Promise.all(jobs).then((r) => {
      if (live) setMarks(new Map(list.map((path, i) => [path, r[i]])));
    });
    pendingScans.add(all);
    void all.finally(() => pendingScans.delete(all));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return on ? marks : null;
}

/** The part's place in its question: "3(c)" -> 3 (AQA prints it as "03.3"); null for a question without parts. */
function partDigit(number: string): number | null {
  const m = /\(([a-h])\)/.exec(number);
  return m ? m[1].charCodeAt(0) - 96 : null;
}

/** Our AQA-style label drawn over the paper's (white patch, then boxed digits like the paper). */
function AqaLabel({ m, c, text, shift = (mm) => mm }: { m: NumMark; c: Crop; text: string; shift?: (mm: number) => number }) {
  const hMm = m.h * PAGE_H_MM;
  const pad = 0.5;
  const style: React.CSSProperties = {
    left: `calc(${m.left} * ${PAGE_MM}mm - ${LEFT_MARGIN_MM}mm - ${pad}mm)`,
    top: `${(shift((m.top - c.box.y0) * PAGE_H_MM) - pad).toFixed(2)}mm`,
    minWidth: `${((m.right - m.left) * PAGE_MM + 2 * pad).toFixed(2)}mm`,
    height: `${(hMm + 2 * pad).toFixed(2)}mm`,
    padding: `${pad}mm`,
  };
  if (m.kind === "plain")
    return (
      <span className="ws-aqa-num ws-aqa-plain" style={{ ...style, fontSize: `${(hMm / 0.72).toFixed(2)}mm` }}>
        {text}
      </span>
    );
  // boxes: every digit (or character) in its own square, a dot between the question and the part
  const [qn, part] = text.split("|");
  const box = (ch: string, i: number) => (
    <span key={i} className="ws-aqa-box" style={{ width: `${hMm.toFixed(2)}mm`, height: `${hMm.toFixed(2)}mm`, fontSize: `${(hMm * 0.62).toFixed(2)}mm` }}>
      {ch}
    </span>
  );
  const qChars = (/^\d$/.test(qn) ? qn.padStart(2, "0") : qn).split("");
  return (
    <span className="ws-aqa-num" style={style}>
      {qChars.map((ch, i) => (ch === "." ? <span key={i} className="ws-aqa-dot">.</span> : box(ch, i)))}
      {part != null && (
        <>
          <span className="ws-aqa-dot">.</span>
          {box(part, 99)}
        </>
      )}
    </span>
  );
}

/** "Similar to Question 1 · " in front of a similar question's source line. */
function similarNote(q: WholeQuestion): string {
  return q.similarTo ? `Similar to Question ${q.similarTo} · ` : "";
}

/**
 * part: the server prints a worksheet in pieces and joins them — "cover" (the front cover alone, without the page
 * border/strip, like the real paper), "questions" (the question pages, no cover); none = everything (browser print).
 */
/**
 * The page design follows the boards of the selected questions: only AQA (and Oxford AQA) = AQA's page (square box,
 * "Do not write outside the box", no hatched strip); one other board (Edexcel, IAL …) = the design it always had (rounded
 * border + hatched side strip); a mix of boards = a plain simple border.
 */
export type PageTemplate = "default" | "aqa" | "mixed";
export function templateFor(items: BankEntry[]): PageTemplate {
  // families: AQA + Oxford AQA are one design; Edexcel + IAL (Edexcel's international papers) are one design
  const family = (e: BankEntry) => {
    const s = `${e.meta.board} ${e.meta.curriculum}`;
    return /aqa/i.test(s) ? "aqa" : /edexcel|^IAL\b/i.test(s) ? "edexcel" : e.meta.board;
  };
  const boards = new Set(items.map(family));
  if (boards.size > 1) return "mixed";
  return boards.has("aqa") ? "aqa" : "default";
}

export function Worksheet({
  items,
  title,
  answers,
  typed = false,
  part,
  labels,
  parentOf,
  other,
  notSimilar,
  compact = false,
}: {
  items: BankEntry[];
  title: string;
  answers: Mode;
  typed?: boolean;
  part?: string | null;
  /** with similar questions: printed number of each question (group key) and the question each similar one belongs to */
  labels?: Map<string, string>;
  parentOf?: Map<string, string>;
  /** picked parts that are not in the teacher's filters: printed faded, with a small "Not in your filter" tag */
  other?: Set<string>;
  /** parts of a similar question that are not similar themselves: printed faded, "Not the similar part" */
  notSimilar?: Set<string>;
  /** original pictures without the empty answer space ("Original (no answer space)") */
  compact?: boolean;
}) {
  const questions = toWholeQuestions(items);
  if (labels) {
    const byKey = new Map(questions.map((q) => [q.key, q]));
    for (const q of questions) q.label = labels.get(q.key) ?? q.label;
    for (const q of questions) {
      const parent = parentOf?.get(q.key);
      const pq = parent ? byKey.get(parent) : undefined;
      if (pq) q.similarTo = shownNumber(pq);
    }
  }
  const offTag = (id: string): string | null => (other?.has(id) ? "Not in your filter" : notSimilar?.has(id) ? "Not the similar part" : null);
  // Sections (1 Written, 2 Practical, 3 MCQ): a heading before each, when the worksheet has more than one. A similar
  // question stays in the section of the question it was added for.
  const sectionAt = new Map<string, Section>();
  let cur: Section | null = null;
  for (const q of questions) {
    if (!q.similarTo || !cur) cur = sectionOf(q.meta, q.parts.map((p) => p.question));
    sectionAt.set(q.key, cur);
  }
  const usedSections = SECTIONS.filter((x) => [...sectionAt.values()].includes(x));
  const showSections = usedSections.length > 1;
  const template = templateFor(items);
  // answer pages are always portrait like the question pages (past-paper rows are scaled to the page width)
  const msLandscape = false;
  const total = questions.reduce((s, q) => s + q.marks, 0);

  return (
    <div className={msLandscape ? "ws-doc ws-landscape" : answers === "only" || part === "cover" ? "ws-doc ws-plain" : `ws-doc ws-t-${template}`}>
      <style>{WORKSHEET_CSS}</style>
      {/* Answer pages look like the mark scheme: no page border or "do not write" strip */}
      {answers === "only" || part === "cover" ? (
        <style>{msLandscape ? LANDSCAPE_CSS : PLAIN_CSS}</style>
      ) : (
        <>
          {/* The paper's page design, repeated on every printed page: rounded border + hatched side strip */}
          <div className="ws-frame" aria-hidden />
          {template === "aqa" && <div className="ws-note" aria-hidden>Do not write outside the box</div>}
          {template === "default" && <Strip />}
        </>
      )}

      <table className="ws-pages">
        <thead><tr><td><div className="ws-gap-top" /></td></tr></thead>
        <tfoot><tr><td><div className="ws-gap-bottom" /></td></tr></tfoot>
        <tbody><tr><td>
      {answers === "only" ? (
        <>
          {/* no heading: the answer pages start straight with the mark scheme, like the real one */}
          {typed ? <MarkScheme questions={questions} /> : <MarkSchemeCrops questions={questions} landscape={false} />}
        </>
      ) : (
        <>
          {part !== "questions" && <Cover title={title} questions={questions} total={total} />}
          {part !== "cover" && (
          <>
          {questions.map((q, qi) => (
            <div key={q.key}>
              {showSections && (qi === 0 || sectionAt.get(questions[qi - 1].key) !== sectionAt.get(q.key)) && (
                <h2 className="ws-section">
                  Section {usedSections.indexOf(sectionAt.get(q.key)!) + 1}: {SECTION_LABEL[sectionAt.get(q.key)!]} questions
                </h2>
              )}
              <QuestionBlock q={q} n={q.label} typed={typed} offTag={offTag} compact={compact} />
              {/* answers after each question: that question's mark scheme straight under it */}
              {answers === "inline" && (
                <div className="ws-inline-ans">
                  {/* the same number as the answer rows under it (typed: our numbers; original crops: AQA keeps the paper's) */}
                  <p className="ws-inline-head">Answer: Question {typed ? q.label : shownNumber(q)}</p>
                  {typed ? <MarkScheme questions={[q]} /> : <MarkSchemeCrops questions={[q]} landscape={false} />}
                </div>
              )}
            </div>
          ))}
          <p className="ws-end">TOTAL FOR WORKSHEET = {total} MARKS</p>
          </>
          )}
          {answers === "end" && (
            <section className="ws-answers">
              {typed ? <MarkScheme questions={questions} /> : <MarkSchemeCrops questions={questions} landscape={false} />}
            </section>
          )}
        </>
      )}
        </td></tr></tbody>
      </table>
    </div>
  );
}

/**
 * The hatched "DO NOT WRITE IN THIS AREA" strip, as an SVG image: Chrome drops SVG transforms inside
 * repeated (position: fixed) print elements, but keeps them inside an image. Units are mm; 276 = printable height.
 */
const STRIP_SVG = (() => {
  const label = (y: number) =>
    `<g transform="translate(3.25 ${y}) rotate(90)"><rect x="-24" y="-2.2" width="48" height="4.4" fill="#fff"/>` +
    `<text x="0" y="1.05" text-anchor="middle" font-family="Arial, sans-serif" font-weight="700" font-size="2.9" letter-spacing="0.1" fill="#9a9a9a">DO NOT WRITE IN THIS AREA</text></g>`;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="6.5mm" height="271mm" viewBox="0 0 6.5 271">` +
    `<defs><pattern id="h" width="1" height="1" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="1" stroke="#c8c8c8" stroke-width="0.3"/></pattern></defs>` +
    `<rect width="6.5" height="271" fill="url(#h)"/>${[45, 135.5, 226].map(label).join("")}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
})();

function Strip() {
  return <img className="ws-strip" src={STRIP_SVG} alt="" aria-hidden />;
}

/**
 * Cover page laid out like the paper's front cover: a grey rounded box with the student's details, the board and
 * level, the title bar, the subject code tag, the subject box and "You must have / Total Marks", then Instructions,
 * Information and Advice. (No board logo or barcode.)
 */
function Cover({ title, questions, total }: { title: string; questions: WholeQuestion[]; total: number }) {
  const metas = questions.map((q) => q.meta);
  const first = metas[0];
  const uniq = <T,>(xs: T[]) => [...new Set(xs)];
  // "Edexcel A Level" -> "A Level"; IAL / Oxford AQA ("Edexcel International A Level") -> "A Level"
  const level = (m: PaperMeta) => m.curriculum.split(/\s+/).filter((w) => !m.board.split(/\s+/).includes(w) && !["Edexcel", "AQA", "International"].includes(w)).join(" ");
  const boards = uniq(metas.map((m) => `${m.board} ${level(m)}`.trim()));
  const subjectNames = uniq(metas.map((m) => m.subjectName));
  const codes = uniq(metas.map((m) => m.subjectCode).filter(Boolean));
  const sources = uniq(questions.map((q) => sourceLine(q.meta)));
  const papers = sources.length;
  return (
    <section className="ws-cover">
      <div className="cv-box">
        <p className="cv-cap">Please fill in your details below before starting this worksheet</p>
        <div className="cv-details">
          <div className="cv-field cv-wide">Name</div>
          <div className="cv-field">Class</div>
        </div>
        <div className="cv-date">
          <span>Date</span>
          <div className="cv-datebox" />
        </div>
        <p className="cv-board">{boards.join(" / ")}</p>
        {/* the teacher's title if they typed one; otherwise just "Practice worksheet" */}
        <div className="cv-titlebar">{title || "Practice worksheet"}</div>
        <div className="cv-refrow">
          <span>
            {questions.length} question{questions.length === 1 ? "" : "s"} · {total} mark{total === 1 ? "" : "s"}
          </span>
          {codes.length > 0 && (
            <span className="cv-ref">
              <span className="cv-ref-label">
                Paper
                <br />
                reference
              </span>
              <span className="cv-ref-code">{codes.join(" / ")}</span>
            </span>
          )}
        </div>
        <div className="cv-subject">
          <p className="cv-subject-name">{subjectNames.join(" / ")}</p>
          <p className="cv-subject-level">{first ? level(first) : ""}</p>
          <p className="cv-subject-paper">
            Questions from {papers} past paper{papers === 1 ? "" : "s"}
          </p>
        </div>
        <div className="cv-musthave">
          <div className="cv-must">
            <b>You must have:</b>
            <br />
            Scientific calculator and ruler
          </div>
          <div className="cv-total">Total Marks</div>
        </div>
      </div>

      <h3>Instructions</h3>
      <ul>
        <li>
          Use <b>black</b> ink or ball-point pen.
        </li>
        <li>If pencil is used for diagrams/sketches/graphs it must be dark (HB or B).</li>
        <li>
          <b>Fill in the boxes</b> at the top of this page with your name, class and date.
        </li>
        <li>
          Answer <b>all</b> questions.
        </li>
        <li>
          Answer the questions in the spaces provided
          <br />
          <i>– there may be more space than you need.</i>
        </li>
      </ul>
      <h3>Information</h3>
      <ul>
        <li>
          The total mark for this worksheet is {total}.
        </li>
        <li>
          The marks for <b>each</b> question are shown in brackets
          <br />
          <i>– use this as a guide as to how much time to spend on each question.</i>
        </li>
      </ul>
      <h3>Advice</h3>
      <ul>
        <li>Read each question carefully before you start to answer it.</li>
        <li>Try to answer every question.</li>
        <li>Check your answers if you have time at the end.</li>
        <li>You are advised to show your working in calculations including units where appropriate.</li>
      </ul>
    </section>
  );
}

/** The small tag over a faded part: "(a) · Not in your filter" or, in a similar question, "(a) · Not the similar part". */
function OtherTag({ p, base, text }: { p: BankEntry; base: string; text: string }) {
  const lab = partLabel(p.question.number, base);
  return <p className="ws-other-tag">{lab ? `${lab} · ` : ""}{text}</p>;
}

type OffTag = (id: string) => string | null;

function QuestionBlock({ q, n, typed, offTag, compact = false }: { q: WholeQuestion; n: string; typed: boolean; offTag?: OffTag; compact?: boolean }) {
  const cropped = !typed && q.parts.every((p) => (p.question.crops ?? []).some((c) => c.path));
  // KS3 pages are laid out wider than the A-level ones (content reaches past the usual border): no edge trim there
  const noClip = /^KS3$/i.test(q.meta.board);
  // AQA and Oxford AQA: the paper's number boxes ("0 7 . 1") are found in each picture and redrawn with OUR number
  // ("0 1 . 1"); the mark scheme's "07.1" becomes "01.1" too. If a picture can't be read, its own number stays (the
  // number in the margin still says which question it is).
  const paperNo = isPaperNumbered(q);
  const label = n;
  const tail = (
    <>
      <p className="ws-total">
        (Total for Question {label} = {q.marks} mark{q.marks === 1 ? "" : "s"})
      </p>
      <p className="ws-source">
        {similarNote(q)}Source: {sourceLine(q.meta, q.base)}
      </p>
    </>
  );
  // parts printed as one block on the paper ("(a) Find (i) … (ii) … (iii) …") can share one identical crop: print it once
  const seenCrop = new Set<string>();
  const crops = q.parts.flatMap((p) =>
    (p.question.crops ?? [])
      .filter((c) => {
        if (!c.path) return false;
        const key = `${c.page}:${c.box.x0},${c.box.y0},${c.box.x1},${c.box.y1}`;
        if (seenCrop.has(key)) return false;
        seenCrop.add(key);
        return true;
      })
      .map((c, k) => ({ p, c, k })),
  );
  // The writing space is kept as printed. If the question is only a few lines too tall for one worksheet page, whole
  // ruled lines are taken off the very end so it stays on one page like the paper (no nearly empty page after it).
  // If it is taller than that (a question that fills several pages of the paper), the ruled lines carry on at the top
  // of the next page instead, so no space is lost and no page is left blank above.
  const lastCrop = crops[crops.length - 1]?.c;
  const lastMm = lastCrop ? (lastCrop.box.y1 - lastCrop.box.y0) * PAGE_H_MM : 0;
  const totalMm = crops.reduce((sum, { c }) => sum + (c.box.y1 - c.box.y0) * PAGE_H_MM, 0) + TAIL_MM;
  const onePaperPage = crops.length > 0 && crops.every(({ c }) => c.page === crops[0].c.page);
  // one page of the paper: the whole question has to fit one worksheet page; several pages: each earlier page is a page of its own, so only the last one (with the Total lines) is checked
  const overflowMm = onePaperPage ? totalMm - FIT_MM : lastMm + TAIL_MM - FIT_MM;
  const pitchMm = lastCrop?.box.rules ? lastCrop.box.rules.pitch * lastMm : 0;
  // (without the answer space nothing is trimmed or split: the writing lines are taken out anyway)
  const trimMm = !compact && pitchMm > 0 && overflowMm > 0 && overflowMm <= TRIM_OK_MM ? Math.ceil(overflowMm / pitchMm) * pitchMm : 0;
  const splitLast = !compact && !!lastCrop?.box.rules && trimMm === 0 && overflowMm > 0;
  const marks = useNumberMarks(
    crops.map(({ c }) => c),
    cropped && paperNo,
  );
  // which label each found box gets: the question's number, or number + the part's place ("0 1 . 3")
  const aqaText = new Map<string, string[]>();
  if (marks) {
    for (const { p, c } of crops) {
      const found = marks.get(c.path!);
      if (!found) continue;
      const keep = found.filter((m) => m.kind !== "plain" || (c === p.question.crops?.find((x) => x.path) && m.top - c.box.y0 < 0.03 && m.left < 0.1));
      // only boxes kept are redrawn (the list is replaced in place)
      found.splice(0, found.length, ...keep);
      let d = partDigit(p.question.number);
      let usedPart = false;
      aqaText.set(
        c.path!,
        found.map((m) => {
          if (m.kind !== "part" || d == null) return n;
          const t = `${n}|${usedPart ? ++d : d}`;
          usedPart = true;
          return t;
        }),
      );
    }
  }
  // "Original (no answer space)": the empty answer space found in each picture is left out
  const spaceCuts = useSpaceCuts(
    crops.map(({ c }) => c),
    cropped && compact,
  );
  // the paper's boxes were found and redrawn: our old single number (and the paper's written-back digit) are not needed
  const redrawn = (path: string) => !!marks?.get(path);
  return (
    <section className="ws-q">
      {cropped ? (
        // A question may run over pages between its crops (no half-empty pages); the number rides on the first
        // crop and the Total line on the last one, so neither is ever left alone on a page.
        crops.map(({ p, c, k }, i) => {
          const tag = offTag?.(p.question.id) ?? null;
          const off = !!tag;
          const hMm = (c.box.y1 - c.box.y0) * PAGE_H_MM;
          const cuts = spaceCuts?.get(c.path!) ?? null;
          const shift = cutShift(cuts, hMm);
          // still taller than a page without its answer space: it may continue on the next page between its bands
          const tall = !!cuts?.length && shift(hMm) > FIT_MM;
          return (
          <Fragment key={`${p.question.id}-${k}`}>
          {/* a part not in the filters: a small tag above it, and its picture printed lighter */}
          {off && k === 0 && <OtherTag p={p} base={q.base} text={tag!} />}
          <div
            className={cn(i === 0 ? "ws-first" : "ws-keep", off && "ws-other")}
            style={{ position: "relative", ...((i === crops.length - 1 && splitLast) || tall ? { breakInside: "auto" as const } : {}) }}
          >
            {c.box.qmark &&
              // the "Q6" box is at the foot of the page: not shown when that part of the picture is cut off (trimmed) or runs over onto the next page
              !(i === crops.length - 1 && (splitLast || (trimMm > 0 && (c.box.qmark.base - c.box.y0) * PAGE_H_MM > lastMm - trimMm - 1))) && (
              <span
                className="ws-cont"
                style={{
                  left: `calc(${c.box.qmark.x} * ${PAGE_MM}mm - ${LEFT_MARGIN_MM}mm)`,
                  top: `${(shift((c.box.qmark.base - c.box.y0) * PAGE_H_MM) - 0.84 * c.box.qmark.em * PAGE_H_MM).toFixed(2)}mm`,
                  fontSize: `${(c.box.qmark.em * PAGE_H_MM).toFixed(2)}mm`,
                }}
              >
                Q{label}
              </span>
            )}
            {/* the paper's own "Question 6 continued" was cleared from the picture: ours, with our number (not without
                the answer space: the question no longer starts a new page there) */}
            {c.box.cont && (!cuts || c.box.cont.cover) && (
              <span
                className="ws-cont"
                style={{
                  left: `calc(${c.box.cont.x} * ${PAGE_MM}mm - ${LEFT_MARGIN_MM}mm)`,
                  top: `${(shift((c.box.cont.base - c.box.y0) * PAGE_H_MM) - 0.84 * c.box.cont.em * PAGE_H_MM).toFixed(2)}mm`,
                  fontSize: `${(c.box.cont.em * PAGE_H_MM).toFixed(2)}mm`,
                  // scanned / unreadable papers: the paper's own heading is still in the picture, so ours covers it
                  ...(c.box.cont.cover && c.box.cont.w
                    ? { background: "#fff", minWidth: `${(c.box.cont.w * PAGE_MM).toFixed(2)}mm`, paddingTop: "0.6mm", paddingBottom: "0.8mm" }
                    : {}),
                }}
              >
                Question {label} continued
              </span>
            )}
            {/* KS3 pictures keep the paper's own printed number (it is not whited out): don't print a second one on top */}
            {/* our number in the margin, outside the page border: always there, whatever the picture shows */}
            {i === 0 && <span className="ws-margin-num">Q{n}</span>}
            {i === 0 && !/^KS3$/i.test(q.meta.board) && !(paperNo && (!c.box.num || redrawn(c.path!))) && (
              <span className={!paperNo && n.includes(".") ? "ws-num ws-num-sim" : "ws-num"} style={numberStyle(q, shift)}>
                {paperNo ? aqaRelabel(c.box.num?.t ?? q.base, n) : n}
              </span>
            )}
            {/* a later part whose own number was whited out too (AQA "0 1 . 2"): our number goes back there, no blank digit */}
            {i > 0 && k === 0 && c.box.num && !redrawn(c.path!) && (
              <span className={!paperNo && n.includes(".") ? "ws-num ws-num-sim" : "ws-num"} style={numberStyleOf(c.box, shift)}>
                {paperNo ? aqaRelabel(c.box.num.t ?? q.base, n) : n}
              </span>
            )}
            {marks?.get(c.path!)?.map((m, mi) => <AqaLabel key={`aqa${mi}`} m={m} c={c} text={aqaText.get(c.path!)?.[mi] ?? n} shift={shift} />)}
            {cuts?.length ? (
              <CompactCrop c={c} cuts={cuts} alt={`Question ${n}, part ${p.question.number}`} noClip={noClip} />
            ) : i === crops.length - 1 && splitLast ? (
              <SplitCrop c={c} alt={`Question ${n}, part ${p.question.number}`} noClip={noClip} />
            ) : i === crops.length - 1 && trimMm > 0 ? (
              <div style={{ height: `${(lastMm - trimMm).toFixed(2)}mm`, overflow: "hidden" }}>
                <img
                  className="ws-crop"
                  src={fileUrl(c.path!)}
                  alt={`Question ${n}, part ${p.question.number}`}
                  style={{ marginLeft: `calc(${c.box.x0} * ${PAGE_MM}mm - ${LEFT_MARGIN_MM}mm)`, width: `calc(${c.box.x1 - c.box.x0} * ${PAGE_MM}mm)`, clipPath: noClip ? undefined : clipOf(c.box) }}
                />
              </div>
            ) : (
              <img
                className="ws-crop"
                src={fileUrl(c.path!)}
                alt={`Question ${n}, part ${p.question.number}`}
                style={{ marginLeft: `calc(${c.box.x0} * ${PAGE_MM}mm - ${LEFT_MARGIN_MM}mm)`, width: `calc(${c.box.x1 - c.box.x0} * ${PAGE_MM}mm)`, clipPath: noClip ? undefined : clipOf(c.box) }}
              />
            )}
            {i === crops.length - 1 && tail}
          </div>
          </Fragment>
          );
        })
      ) : (
        // Normal format (or no crop yet): our text in the paper's layout
        <TypedQuestion q={q} n={n} tail={tail} offTag={offTag} />
      )}
    </section>
  );
}

/**
 * A crop cut into slices between two writing lines (about 4 lines each), so the page can end after any slice and the
 * rest continues on the next page. The slices touch each other, so on one page it looks like the single picture.
 */
function SplitCrop({ c, alt, noClip = false }: { c: NonNullable<BankEntry["question"]["crops"]>[number]; alt: string; noClip?: boolean }) {
  const rules = c.box.rules!;
  const hMm = (c.box.y1 - c.box.y0) * PAGE_H_MM;
  const pitch = rules.pitch * hMm;
  const per = Math.max(1, Math.round(SLICE_MM / pitch)) * pitch;
  // the first slice holds the text and the first line (cut half a line below it); the others are whole lines
  const cuts = [0, (rules.from + rules.pitch / 2) * hMm];
  while (cuts[cuts.length - 1] + per < hMm - pitch) cuts.push(cuts[cuts.length - 1] + per);
  cuts.push(hMm);
  const left = `calc(${c.box.x0} * ${PAGE_MM}mm - ${LEFT_MARGIN_MM}mm)`;
  const width = `calc(${c.box.x1 - c.box.x0} * ${PAGE_MM}mm)`;
  return (
    <>
      {cuts.slice(0, -1).map((start, i) => (
        <div key={i} style={{ height: `${(cuts[i + 1] - start).toFixed(2)}mm`, overflow: "hidden", breakInside: "avoid", marginLeft: left, width }}>
          <img className="ws-crop" src={fileUrl(c.path!)} alt={i === 0 ? alt : ""} style={{ width, marginTop: `${(-start).toFixed(2)}mm`, clipPath: noClip ? undefined : clipOf(c.box) }} />
        </div>
      ))}
    </>
  );
}

/** "(a)", "(ii)", "(a)(i)" at the start of a paragraph. */
const LABEL_RE = /^((?:\((?:[a-h]|i{1,3}|iv|vi{0,3}|ix|x)\)\s*){1,2})/;

/** The part's label from its number ("15(a)(i)" in question 15 -> "(a) (i)"), empty for a one-part question. */
function partLabel(number: string, base: string): string {
  return number.replace(/\s+/g, "").slice(base.length).replace(/\)\(/g, ") (");
}

interface Segment {
  label: string | null;
  text: string;
  /** belongs to a lettered part (indented under its label) rather than the question's opening stem */
  inPart: boolean;
}

/** Split a part's text into paragraphs; labelled paragraphs get a hanging label like the paper. */
function segmentsOf(text: string, label: string, isFirst: boolean): Segment[] {
  const paras = (text ?? "").split(/\n{2,}/).map((t) => t.trim()).filter(Boolean);
  const segs = paras.map((t) => {
    const m = LABEL_RE.exec(t);
    return m ? { label: m[1].trim().replace(/\)\s*\(/g, ") ("), text: t.slice(m[0].length) } : { label: null as string | null, text: t };
  });
  // The text doesn't carry its label: a later part starts with it; the first part's stem comes first, so it goes on the last paragraph.
  if (label && segs.length && !segs.some((x) => x.label)) {
    const at = isFirst && segs.length > 1 ? segs.length - 1 : 0;
    segs[at] = { ...segs[at], label };
  }
  let inPart = false;
  return segs.map((x) => {
    if (x.label) inPart = true;
    return { ...x, inPart };
  });
}

/** Dotted answer lines like the paper: about two per mark (none for multiple choice). */
function answerLines(marks: number | null, isMcq: boolean): number {
  if (isMcq || !marks) return 0;
  return Math.min(14, Math.max(2, marks * 2));
}

/** Normal format: one question in the paper's layout, from our own text. */
function TypedQuestion({ q, n, tail, offTag }: { q: WholeQuestion; n: string; tail: React.ReactNode; offTag?: OffTag }) {
  // a figure used by several parts is stored on each of them: the whole question prints it once (at its first part)
  const shownFig = new Set<string>();
  const firstShow = (img: { page: number; box: { x0: number; y0: number; x1: number; y1: number } }) => {
    const key = `${img.page}:${img.box.x0.toFixed(3)},${img.box.y0.toFixed(3)},${img.box.x1.toFixed(3)},${img.box.y1.toFixed(3)}`;
    if (shownFig.has(key)) return false;
    shownFig.add(key);
    return true;
  };
  return (
    <>
      {q.parts.map((p, pi) => {
        const isMcq = p.question.options.length > 0;
        const label = partLabel(p.question.number, q.base);
        const segs = segmentsOf(p.question.text, label, pi === 0);
        const lines = answerLines(p.question.marks, isMcq);
        // measured from the original paper's crop of this part (box.space); without it, about two lines per mark
        const measured = isMcq ? [] : (p.question.crops ?? []).map((c) => c.box.space).filter((sp): sp is NonNullable<typeof sp> => !!sp && (!!sp.lines || !!sp.blank));
        const last = pi === q.parts.length - 1;
        const tag = offTag?.(p.question.id) ?? null;
        return (
          <div key={p.question.id} className={cn(pi === 0 ? "ws-first ws-t-part" : "ws-t-part", tag && "ws-other")}>
            {pi === 0 && <span className="ws-num ws-num-typed">{n}</span>}
            {tag && <OtherTag p={p} base={q.base} text={tag} />}
            {segs.map((x, k) =>
              x.label ? (
                // "(a) (i)" or a lone "(ii)" sits one step further in, like the paper
                <div key={k} className={x.label.includes(") (") || /^\((?:i|ii|iii|iv|v|vi)\)$/.test(x.label) ? "ws-t-lab ws-t-lab2" : "ws-t-lab"}>
                  <span className="ws-t-label">{x.label}</span>
                  <MathText>{x.text}</MathText>
                </div>
              ) : (
                <div key={k} className={x.inPart ? "ws-t-body" : "ws-t-stem"}>
                  <MathText>{x.text}</MathText>
                </div>
              ),
            )}
            {p.question.images.map((img, k) =>
              img.path && firstShow(img) ? (
                <img
                  key={k}
                  src={fileUrl(img.path)}
                  alt=""
                  className="ws-t-img"
                  // the figure at its size on the paper
                  style={{ width: `min(165mm, calc(${Math.max(0.15, img.box.x1 - img.box.x0)} * ${PAGE_MM}mm))` }}
                />
              ) : null,
            )}
            {isMcq && (
              <ul className="ws-t-options">
                {p.question.options.map((o) => (
                  <li key={o.label}>
                    <span className="ws-t-box" />
                    <b>{o.label}</b>
                    <MathText inline>{o.text}</MathText>
                  </li>
                ))}
              </ul>
            )}
            {p.question.marks != null && <p className="ws-t-marks">({p.question.marks})</p>}
            {/* the answer space the real paper gives this part: its lines (same number and spacing) or its empty working area */}
            {measured.length
              ? measured.map((sp, k) =>
                  sp.lines ? (
                    Array.from({ length: sp.lines }, (_, j) => (
                      <div key={`${k}-${j}`} className="ws-t-line" style={{ height: `${Math.min(14, Math.max(6, (sp.pitch ?? 0.03) * PAGE_H_MM)).toFixed(1)}mm` }} />
                    ))
                  ) : (
                    <div key={k} className="ws-t-blank" style={{ height: `${Math.min(160, (sp.blank ?? 0) * PAGE_H_MM).toFixed(1)}mm` }} />
                  ),
                )
              : Array.from({ length: lines }, (_, k) => <div key={k} className="ws-t-line" />)}
            {last && tail}
          </div>
        );
      })}
    </>
  );
}

/**
 * Answers as a mark-scheme table, like the paper's mark scheme: one table per question with the grey
 * "Question Number | Answer | Mark" header, a row per part, then "(Total for Question n = X marks)".
 */
function MarkScheme({ questions }: { questions: WholeQuestion[] }) {
  return (
    <div className="ws-ms">
      {questions.map((q) => (
        <section key={q.key} className="ws-ms-q">
          <table>
            <thead>
              <tr>
                <th className="ws-ms-num">
                  Question
                  <br />
                  Number
                </th>
                <th>Answer</th>
                <th className="ws-ms-mark">Mark</th>
              </tr>
            </thead>
            <tbody>
              {q.parts.map((p) => {
                const a = p.question.answer;
                return (
                  <tr key={p.question.id}>
                    <td className="ws-ms-num">
                      {q.label}
                      {partLabel(p.question.number, q.base).replace(/\s+/g, "")}
                    </td>
                    <td className="ws-ms-ans">
                      {!a ? (
                        <p className="ws-muted">No answer available.</p>
                      ) : a.correctOption ? (
                        <p>
                          <b>{a.correctOption.toUpperCase()}</b>
                        </p>
                      ) : (
                        <MathText>{a.text}</MathText>
                      )}
                    </td>
                    <td className="ws-ms-mark">{p.question.marks ?? ""}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="ws-ms-total">
            (Total for Question {q.label} = {q.marks} mark{q.marks === 1 ? "" : "s"})
          </p>
          <p className="ws-source">
            {similarNote(q)}Source: {sourceLine(q.meta, q.base)}
          </p>
        </section>
      ))}
    </div>
  );
}

/** Size of the question / part labels written over the mark scheme (fraction of the page height): one size for every paper. */
const LABEL_EM = 0.0145;

/** Widest a mark-scheme crop may be on a portrait worksheet page (the answers then shrink to fit). */
const PORTRAIT_MS_MM = 180;

/**
 * Past-paper style answers: each question's rows cut from the real mark scheme, under its grey header row, with
 * our numbering written where the mark scheme's own number was. landscape = the separate answer sheet, printed on
 * landscape pages like the real mark scheme, at its real size. A question missing a crop falls back to the table.
 */
function MarkSchemeCrops({ questions, landscape }: { questions: WholeQuestion[]; landscape: boolean }) {
  // AQA: mark-scheme pictures without saved number positions: find the "03.5" labels, to write ours over them
  const aqaMs = questions.filter(isPaperNumbered).flatMap((q) => q.parts.flatMap((p) => (p.question.msCrops ?? []).filter((c) => c.path && !c.box.labels && !c.box.num)));
  const msMarks = useMsMarks(aqaMs);
  return (
    <div className="ws-ms">
      {questions.map((q) => {
        const n = q.label;
        const cropped = q.parts.every((p) => (p.question.msCrops ?? []).some((c) => c.path));
        if (!cropped) return <MarkScheme key={q.key} questions={[q]} />;
        const first = q.parts[0].question.msCrops![0].box;
        const pw = first.pw ?? 297;
        const ph = first.ph ?? 210;
        const scale = landscape ? 1 : Math.min(1, PORTRAIT_MS_MM / ((first.x1 - first.x0) * pw));
        const mm = (v: number) => `${v.toFixed(2)}mm`;
        const left = landscape ? `calc(${first.x0} * ${pw}mm - 10mm)` : "3mm"; // portrait: just inside the page border
        const width = (b: { x0: number; x1: number }) => mm((b.x1 - b.x0) * pw * scale);
        // parts the mark scheme marks together ((b)(i) and (b)(ii) under one "(b)") share one crop: print it once
        const shown = new Set<string>();
        const visible = q.parts.map((p) =>
          (p.question.msCrops ?? []).filter((c) => {
            if (!c.path) return false;
            const key = `${c.page}:${c.box.x0},${c.box.y0},${c.box.x1},${c.box.y1}`;
            if (shown.has(key)) return false;
            shown.add(key);
            return true;
          }),
        );
        const lastPi = visible.map((v) => v.length > 0).lastIndexOf(true);
        return (
          <section key={q.key} className="ws-msq">
            {q.parts.flatMap((p, pi) =>
              visible[pi]
                .map((c, k) => {
                  const b = c.box;
                  const num = b.labels ? undefined : b.num; // older crops: one measured number; newer ones carry every cleared label
                  // the paper printed just "3" above a separate "(a)" row: our number replaces only that, or "(a)" would show twice
                  const digitsOnly = num?.t != null && /^\*?\d{1,2}\.?$/.test(num.t.trim());
                  // AQA / Oxford AQA: the label goes back exactly as printed ("07.1"), so it matches the question's own numbers
                  const label = isPaperNumbered(q) && num?.t ? aqaRelabel(num.t, n) : digitsOnly ? `${n}${num!.t!.trim().endsWith(".") ? "." : ""}` : `${n}${partLabel(p.question.number, q.base).replace(/\s+/g, "")}`;
                  // a label with brackets measures bracket-top to bracket-bottom (~0.92 of the font size); digits ~0.66
                  const paren = label.includes("(");
                  // the measured ink can include a bit of the table rule next to the number: no taller than a real digit / bracket
                  const inkH = num ? Math.min(num.h, paren ? 0.0125 : 0.011) : 0; // fits the table row, like the paper's own 11pt bold
                  const size = num ? (inkH * ph * scale) / (paren ? 0.92 : DIGIT_H) : 0;
                  const lastRow = pi === lastPi && k === visible[pi].length - 1;
                  return (
                    <div key={`${p.question.id}-${k}`} className="ws-msq-row" style={{ marginLeft: left }}>
                      {/* (a crop that is already almost a full page: the header and it cannot share a page, so the header would
                          print alone on the page before it: leave it out) */}
                      {pi === 0 && k === 0 && b.head && b.y1 - b.y0 <= 0.8 && <img className="ws-crop" src={fileUrl(b.head)} alt="" style={{ width: width(b) }} />}
                      <div className="ws-msq-cell">
                        <img className="ws-crop" src={fileUrl(c.path!)} alt={`Mark scheme for question ${n} ${p.question.number}`} style={{ width: width(b) }} />
                        {/* AQA: the mark scheme's own "03.5" covered, ours ("01.5") written there */}
                        {(() => {
                          const found = isPaperNumbered(q) ? msMarks?.get(c.path!) : null;
                          if (!found?.length) return null;
                          let d = partDigit(p.question.number);
                          const qn = /^\d$/.test(n) ? n.padStart(2, "0") : n;
                          const cw = (b.x1 - b.x0) * pw * scale;
                          const chh = (b.y1 - b.y0) * ph * scale;
                          const fontH = Math.min(...found.map((m) => m.h)) * chh;
                          return found.map((m, mi) => {
                            const text = d == null ? qn : `${qn}.${mi === 0 ? d : ++d}`;
                            const hMm = m.h * chh;
                            return (
                              <span
                                key={`a${mi}`}
                                className="ws-msq-num ws-aqa-ms"
                                style={{
                                  left: mm(m.left * cw - 0.6),
                                  top: mm(m.top * chh - 0.6),
                                  minWidth: mm((m.right - m.left) * cw + 1.2),
                                  height: mm(hMm + 1.2),
                                  fontSize: mm(fontH / 0.72),
                                }}
                              >
                                {text}
                              </span>
                            );
                          });
                        })()}
                        {b.labels?.map((l, li) => (
                          <span
                            key={`l${li}`}
                            className="ws-msq-num"
                            style={{
                              left: mm((l.x - b.x0) * pw * scale),
                              top: mm((l.base - b.y0) * ph * scale - 0.84 * LABEL_EM * ph * scale),
                              fontSize: mm(LABEL_EM * ph * scale),
                            }}
                          >
                            {!l.q ? l.t : isPaperNumbered(q) ? aqaRelabel(l.t, n) : `${n}${l.t.replace(/^\*?\d{1,2}\.?/, (d) => (d.endsWith(".") ? "." : ""))}`}
                          </span>
                        ))}
                        {num &&
                          (num.more ?? []).map((m, mi) => (
                            <span
                              key={`m${mi}`}
                              className="ws-msq-num"
                              style={{
                                left: mm((m.x - b.x0) * pw * scale),
                                top: mm(Math.max(0.3, (m.y + m.h - inkH - b.y0) * ph * scale - (paren ? 0.08 : DIGIT_TOP) * size)),
                                fontSize: mm(size),
                              }}
                            >
                              {isPaperNumbered(q) ? aqaRelabel(m.t, n) : `${n}${m.t.trim().replace(/^\*?\d{1,2}\.?/, (d) => (d.endsWith(".") ? "." : ""))}`}
                            </span>
                          ))}
                        {num && (
                          <span
                            className="ws-msq-num"
                            style={{
                              left: mm((num.x - b.x0) * pw * scale),
                              // anchored on the ink's bottom edge (a rule above it can inflate the box); never above the crop
                              top: mm(Math.max(0.3, (num.y + num.h - inkH - b.y0) * ph * scale - (paren ? 0.08 : DIGIT_TOP) * size)),
                              fontSize: mm(size),
                            }}
                          >
                            {label}
                          </span>
                        )}
                      </div>
                      {/* the Total line stays with the question's last row */}
                      {lastRow && (
                        <>
                          <p className="ws-ms-total" style={{ width: width(first) }}>
                            (Total for Question {n} = {q.marks} mark{q.marks === 1 ? "" : "s"})
                          </p>
                          <p className="ws-source" style={{ width: width(first) }}>
                            {similarNote(q)}Source: {sourceLine(q.meta, q.base)}
                          </p>
                        </>
                      )}
                    </div>
                  );
                }),
            )}
          </section>
        );
      })}
    </div>
  );
}


/** Answer pages in the Normal format: plain portrait pages (no border or strip; see pdf.service margins). */
const PLAIN_CSS = `
@page { size: A4; margin: 12mm 10mm 16mm 10mm; }
@media print {
  .ws-plain.ws-doc { width: 190mm; padding-left: 0; }
  .ws-plain .ws-pages { width: 190mm; }
  .ws-plain .ws-answers-head { margin: 0; }
  /* the cover printed on its own: no page break after it (that left a blank page) */
  .ws-plain .ws-cover { break-after: auto; }
  .ws-plain .ws-ms-q { margin-left: 0; margin-right: 0; }
}
`;

/** Separate answer sheet in the past-paper style: landscape A4 like the real mark scheme (see pdf.service). */
const LANDSCAPE_CSS = `
@page { size: A4 landscape; margin: 10mm; }
@media print {
  .ws-landscape.ws-doc { width: 277mm; padding-left: 0; }
  .ws-landscape .ws-pages { width: 277mm; }
  .ws-landscape .ws-answers-head { margin: 0; }
}
`;

const WORKSHEET_CSS = `
@page { size: A4; margin: 7mm 2mm 14mm 3mm; }
.ws-frame, .ws-strip, .ws-note { display: none; }
.ws-pages { border-collapse: collapse; width: 100%; }
.ws-pages td { padding: 0; }
.ws-doc { width: 190mm; margin: 0 auto; background: #fff; color: #000; font-family: "Times New Roman", Times, serif; font-size: 11pt; line-height: 1.35; }
/* Cover: the paper's front-cover layout — clean sans-serif, grey rounded boxes */
.ws-cover { break-after: page; padding: 2mm 22mm 0 12mm; font-family: "Segoe UI", "Open Sans", Frutiger, Arial, sans-serif; color: #1a1a1a; font-size: 10.5pt; line-height: 1.35; }
.cv-box { border: 0.6mm solid #6f6f6f; border-radius: 3.5mm; padding: 2.5mm 4mm 4mm; }
.cv-cap { text-align: center; font-weight: 600; font-size: 8.5pt; margin: 0 0 1.5mm; }
.cv-details { display: flex; border: 0.5mm solid #6f6f6f; border-radius: 2.5mm; height: 11mm; }
.cv-field { flex: 1; padding: 0.8mm 2mm; font-size: 8.5pt; }
.cv-field + .cv-field { border-left: 0.4mm solid #6f6f6f; }
.cv-wide { flex: 2.2; }
.cv-date { display: flex; align-items: center; gap: 3mm; margin: 2mm 0 0; font-size: 9pt; }
.cv-datebox { width: 45mm; height: 7mm; border: 0.5mm solid #6f6f6f; border-radius: 1.5mm; }
.cv-board { font-size: 16pt; font-weight: 700; margin: 4mm 0 1.5mm; }
.cv-titlebar { border: 0.5mm solid #6f6f6f; border-radius: 2.5mm; padding: 1mm 2.5mm; font-size: 17pt; font-weight: 700; }
.cv-refrow { display: flex; align-items: flex-end; justify-content: space-between; margin: 2.5mm 0 0; font-size: 10pt; }
.cv-ref { display: flex; align-items: stretch; }
.cv-ref-label { border: 0.4mm solid #6f6f6f; border-right: none; padding: 0.5mm 2mm; font-size: 9pt; font-weight: 700; line-height: 1.15; }
.cv-ref-code { background: #555; color: #fff; padding: 1mm 4mm; font-size: 17pt; font-weight: 700; display: flex; align-items: center; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.cv-subject { border: 0.5mm solid #6f6f6f; border-radius: 2.5mm; padding: 2mm 3mm 4mm; min-height: 24mm; }
.cv-subject-name { font-size: 18pt; font-weight: 700; margin: 0; line-height: 1.2; }
.cv-subject-level, .cv-subject-paper { font-size: 12pt; font-weight: 700; margin: 0.5mm 0 0; }
.cv-musthave { display: flex; gap: 2mm; margin: 3mm 0 0; }
.cv-must { flex: 1; border: 0.5mm solid #6f6f6f; border-radius: 2.5mm; padding: 1.5mm 2.5mm; font-size: 10pt; }
.cv-total { width: 18mm; border: 0.5mm solid #6f6f6f; border-radius: 2.5mm; padding: 1mm 1.5mm; font-size: 8pt; text-align: center; }
.ws-cover h3 { font-size: 12.5pt; font-weight: 600; margin: 5mm 0 1mm; }
.ws-cover ul { list-style: none; margin: 0; padding: 0; }
.ws-cover li { position: relative; padding-left: 5mm; margin: 0.4mm 0; }
.ws-cover li::before { content: ""; position: absolute; left: 0.5mm; top: 1.6mm; width: 2.4mm; height: 2.4mm; border-radius: 50%; background: #1a1a1a; }
.ws-cover i { font-style: italic; }
.ws-q { margin-right: 5mm; margin-bottom: 4mm; }
.ws-cont { position: absolute; z-index: 1; font-family: "Times New Roman", Times, serif; font-weight: 700; line-height: 1; white-space: nowrap; }
.ws-first { position: relative; break-inside: avoid; }
.ws-keep { break-inside: avoid; }
.ws-section { break-after: avoid; margin: 1mm 14mm 4mm 0; padding: 1.2mm 2.5mm; background: #ececec; border: 0.3mm solid #999; font: 700 11pt Arial, sans-serif; color: #000; }
.ws-cut { overflow: hidden; break-inside: avoid; }
/* the rule under each question starts at the number column, inside the page border (like the paper) */
.ws-q::after { content: ""; display: block; margin: 2mm 0 0 3mm; border-bottom: 1px solid #000; }
.ws-num { position: absolute; top: 0.2mm; font: 700 12pt "Times New Roman", Times, serif; line-height: 1; }
/* a similar question's "1.1" is wider than the paper's own number: a bit smaller and further left, clear of the text */
/* a part not in the teacher's filters: lighter, with a small tag above it (the number and Total line stay dark) */
/* our number in the left margin, outside the page border (safety: always the right number) */
.ws-margin-num { position: absolute; left: -6.5mm; top: 0.3mm; font: 700 8.5pt Arial, sans-serif; color: #000; white-space: nowrap; z-index: 3; }
/* AQA: the paper's number boxes covered and redrawn with our number */
.ws-aqa-num { position: absolute; z-index: 3; display: inline-flex; align-items: center; gap: 0.9mm; background: #fff; box-sizing: border-box; }
.ws-aqa-box { display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box; border: 0.45mm solid #000; font-family: Arial, sans-serif; font-weight: 700; line-height: 1; }
.ws-aqa-dot { font: 700 11pt Arial, sans-serif; line-height: 1; align-self: flex-end; margin: 0 -0.3mm; }
.ws-aqa-plain { font-family: Arial, sans-serif; font-weight: 700; line-height: 1; align-items: flex-start; }
.ws-msq-num.ws-aqa-ms { background: #fff; padding: 0.6mm; box-sizing: border-box; font-family: Arial, sans-serif; font-weight: 700; line-height: 1; white-space: nowrap; }
.ws-other-tag { break-after: avoid; margin: 1mm 0 0.6mm 3mm; font: italic 8.5pt Arial, sans-serif; color: #777; }
.ws-other img.ws-crop { opacity: 0.45; }
.ws-t-part > .ws-other-tag { margin-left: 12mm; } /* typed: clear of the question number */
.ws-t-part.ws-other > :not(.ws-num):not(.ws-other-tag):not(.ws-total):not(.ws-source) { opacity: 0.45; }
.ws-num.ws-num-sim { transform: translateX(-3mm) scale(0.85); transform-origin: left top; }
.ws-crop { display: block; height: auto; break-inside: avoid; }
.ws-total { break-before: avoid; text-align: right; font-weight: 700; margin: 1mm 0 0; font-size: 11pt; }
.ws-source { text-align: right; font: 8.5pt "Times New Roman", Times, serif; color: #666; margin: 0.5mm 0 0; }
.ws-end { padding-right: 5mm; text-align: right; font: 700 11pt "Times New Roman", Times, serif; margin: 6mm 0 0; }
/* Normal format, laid out like the paper (page x: number 15 mm, stem 21 mm, (a) text 26 mm, (i) text 31.5 mm) */
.ws-t-part { position: relative; break-inside: avoid; font-size: 11pt; line-height: 1.3; margin-bottom: 3mm; }
.ws-t-part p { margin: 0; }
.ws-t-part .math-text { line-height: 1.22; }
.ws-t-part .math-text p + p { margin-top: 2mm; }
.ws-num-typed { left: 5mm; top: 0; font: 700 11pt "Times New Roman", Times, serif; line-height: 1.3; }
.ws-t-stem { margin: 0 10mm 2.5mm 11mm; }
.ws-t-body { margin: 0 10mm 2.5mm 17mm; }
.ws-t-lab { position: relative; margin: 0 10mm 2.5mm 17mm; }
.ws-t-label { position: absolute; left: -6mm; line-height: 1.22; }
.ws-t-lab2 { margin-left: 23mm; }
.ws-t-lab2 .ws-t-label { left: -12mm; }
.ws-t-img { display: block; margin: 2mm auto 3mm; max-width: 165mm; height: auto; }
.ws-t-options { list-style: none; padding: 0; margin: 1mm 0 2mm 11mm; }
.ws-t-options li { display: flex; align-items: baseline; gap: 3mm; margin: 0 0 2.6mm; }
.ws-t-options b { min-width: 3mm; }
.ws-t-box { display: inline-block; width: 3mm; height: 3mm; border: 0.25mm solid #444; flex: none; transform: translateY(0.4mm); }
.ws-t-marks { text-align: right; color: #666; margin: 0 10mm 1mm 0 !important; }
.ws-t-line { height: 8.5mm; margin-left: 5mm; border-bottom: 0.3mm dotted #555; }
/* answers: the mark scheme's table */
.ws-ms-q { break-inside: avoid; margin: 0 5mm 5mm 3mm; }
.ws-ms table { width: 100%; border-collapse: collapse; font-size: 10.5pt; line-height: 1.3; }
.ws-ms th { background: #d9d9d9; font-weight: 700; font-size: 10pt; border: 0.3mm solid #000; padding: 1mm 2mm; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.ws-ms td { border: 0.3mm solid #000; padding: 1.5mm 2mm; vertical-align: top; }
.ws-ms-num { width: 17mm; text-align: center; font-weight: 700; }
.ws-ms-mark { width: 13mm; text-align: center; }
.ws-ms-ans .math-text p { margin: 0 0 1.2mm; }
.ws-ms-total { text-align: right; font-weight: 700; margin: 1mm 0 0; }
.ws-msq { margin: 0 0 5mm; }
.ws-msq-row { break-inside: avoid; }
.ws-msq-cell { position: relative; }
.ws-msq-num { position: absolute; font-family: "Times New Roman", Times, serif; font-weight: 700; line-height: 1; white-space: nowrap; }
.ws-answers { break-before: page; }
.ws-inline-ans { margin: 3mm 0 6mm; }
.ws-inline-head { break-after: avoid; font: 700 10.5pt "Times New Roman", Times, serif; margin: 0 5mm 1.5mm 3mm; padding-top: 1.5mm; border-top: 0.3mm dashed #888; }
.ws-answers h2, .ws-answers-head h1 { font: 700 16pt "Times New Roman", Times, serif; border-bottom: 2px solid #000; padding-bottom: 2mm; margin: 0 0 4mm; }
.ws-answers-head p { font: 11pt "Times New Roman", Times, serif; color: #444; margin: -2mm 0 5mm; }
.ws-muted { color: #777; }
.ws-doc .math-text table { margin: 1.5mm auto; }
/* print layout last, so it wins over the base rules above */
@media print {
  /* the app reserves a scrollbar gutter and clips sideways overflow: neither applies on paper */
  html { scrollbar-gutter: auto !important; }
  body { overflow: visible !important; }
  /* printable area: page x 3–208mm, y 7–283mm (see pdf.service margins); the content starts 7 mm in (page x 10mm) so
     our question number fits in the margin left of the page border */
  .ws-doc { margin: 0; width: 205mm; padding-left: 7mm; box-sizing: border-box; }
  .ws-pages { width: 190mm; }
  .ws-gap-top { height: 5mm; }
  .ws-gap-bottom { height: 8mm; }
  .ws-frame { display: block; position: fixed; top: 0; bottom: 5mm; left: 8.5mm; width: 186mm; box-sizing: border-box; border: 0.35mm solid #9a9a9a; border-radius: 3.5mm; pointer-events: none; }
  /* answer pages: keep the text inside the page border */
  .ws-answers > h2, .ws-answers-head { margin-left: 4mm; margin-right: 5mm; }
  .ws-strip { display: block; position: fixed; top: 0; left: 196.5mm; width: 6.5mm; height: 271mm; pointer-events: none; }
  /* AQA pages: a square box and "Do not write outside the box" at the top right, no hatched strip */
  .ws-t-aqa .ws-frame { border-radius: 0; border-color: #4a4a4a; border-width: 0.3mm; }
  .ws-t-aqa .ws-note { display: block; position: fixed; top: 0.8mm; left: 8.5mm; width: 186mm; box-sizing: border-box; padding-right: 3mm; text-align: right; font: italic 5.5pt Arial, Helvetica, sans-serif; color: #444; pointer-events: none; }
  /* the clipped pictures are painted as their own layer: keep our numbers / "continued" labels above them */
  .ws-doc .ws-num, .ws-doc .ws-cont { z-index: 3; }
  /* mixed boards: a plain simple border (no strip, no board-specific marks) */
  .ws-t-mixed .ws-frame { border-radius: 0; border-color: #777; border-width: 0.3mm; }
}
`;
