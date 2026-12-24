import { groupKeyOf, type BankEntry } from "@/lib/question-bank";

/** At most this many similar questions are added after each picked question ("With similar" in the PDF dialog). */
export const SIMILAR_PER_QUESTION = 5;

/** Every similar part id of the picked parts that is not picked itself (the entries the plan needs to look at). */
export function similarCandidateIds(picked: BankEntry[]): string[] {
  const pickedIds = new Set(picked.map((e) => e.question.id));
  const out = new Set<string>();
  for (const e of picked) for (const id of e.question.similarIds ?? []) if (!pickedIds.has(id)) out.add(id);
  return [...out];
}

export interface SimilarPlan {
  /** The PDF's parts in order: each picked question's parts, then the parts of its similar questions. */
  items: BankEntry[];
  /** Printed number of each whole question (group key): picked 1, 2, 3 …; similar ones 1.1, 1.2 … under their question. */
  labels: Map<string, string>;
  /** Similar question (group key) -> the picked question (group key) it was added for. */
  parentOf: Map<string, string>;
  /** Per picked question (group key): how many similar questions were added. */
  added: Map<string, number>;
  /** Total similar questions added. */
  totalAdded: number;
  /** Parts of a similar question that are not similar themselves (printed lighter, "Not the similar part"). */
  notSimilar: Set<string>;
}

/**
 * Picked parts -> the PDF with similar questions. A picked whole question keeps all its picked parts; after it come up to
 * `perQuestion` similar whole questions, taken best first from its parts' similar lists (round robin over the parts).
 * Nothing is printed twice: a question already picked, or already added after an earlier question, is skipped and the
 * next one is used. Two similar parts of the same paper question are printed together as one similar question.
 * A similar question is printed WHOLE (all the parts in `byId`: ask the entries with `whole`), because a part often
 * needs the data of the parts before it; the parts that are not similar are listed in `notSimilar`.
 */
export function planWithSimilar(picked: BankEntry[], byId: Map<string, BankEntry>, perQuestion = SIMILAR_PER_QUESTION): SimilarPlan {
  // picked parts -> whole questions, in the order they were first picked
  const groups = new Map<string, BankEntry[]>();
  for (const e of picked) {
    const k = groupKeyOf(e);
    const g = groups.get(k);
    if (g) g.push(e);
    else groups.set(k, [e]);
  }
  const used = new Set(picked.map((e) => e.question.id));
  // every part we have of each question (the similar ones come whole)
  const partsOf = new Map<string, BankEntry[]>();
  for (const e of byId.values()) {
    const gk = groupKeyOf(e);
    const list = partsOf.get(gk);
    if (list) list.push(e);
    else partsOf.set(gk, [e]);
  }
  const notSimilar = new Set<string>();
  const owner = new Map<string, string>(); // similar group key -> picked group key
  const simParts = new Map<string, BankEntry[]>(); // similar group key -> its parts
  const items: BankEntry[] = [];
  const labels = new Map<string, string>();
  const parentOf = new Map<string, string>();
  const added = new Map<string, number>();
  let n = 0;
  let totalAdded = 0;
  for (const [key, parts] of groups) {
    n += 1;
    labels.set(key, String(n));
    const ordered = [...parts].sort((a, b) => a.order - b.order);
    items.push(...ordered);
    // best first: rank 0 of every part, then rank 1 …
    const lists = ordered.map((p) => p.question.similarIds ?? []);
    const longest = Math.max(0, ...lists.map((l) => l.length));
    const mine: string[] = [];
    for (let r = 0; r < longest; r++)
      for (const l of lists) {
        const id = l[r];
        if (!id || used.has(id)) continue;
        const e = byId.get(id);
        if (!e) continue;
        const gk = groupKeyOf(e);
        if (groups.has(gk)) continue; // that question is picked already
        const by = owner.get(gk);
        if (by && by !== key) continue; // already added after an earlier question
        if (!by) {
          if (mine.length >= perQuestion) continue;
          owner.set(gk, key);
          mine.push(gk);
          simParts.set(gk, []);
        }
        used.add(id);
        simParts.get(gk)!.push(e);
      }
    mine.forEach((gk, j) => {
      const similar = new Set(simParts.get(gk)!.map((e) => e.question.id));
      const whole = [...(partsOf.get(gk) ?? simParts.get(gk)!)].sort((a, b) => a.order - b.order);
      for (const e of whole) {
        used.add(e.question.id);
        if (!similar.has(e.question.id)) notSimilar.add(e.question.id);
      }
      items.push(...whole);
      labels.set(gk, `${n}.${j + 1}`);
      parentOf.set(gk, key);
    });
    added.set(key, mine.length);
    totalAdded += mine.length;
  }
  return { items, labels, parentOf, added, totalAdded, notSimilar };
}
