import type { PaperMeta } from "@/lib/api";

/**
 * Question sections, in print order: 1 Written, 2 Practical, 3 MCQ.
 * Practical = every part of a practical paper (found by the paper's name: IAL Units 3 / 6, Oxford AQA Unit 5, Edexcel
 * "General and Practical Principles", AQA Paper 3 practical …) and every part whose topic is a practical topic
 * ("Practical work in physics", "Practical skills" …) in any paper. MCQ parts stay MCQ. The API uses the same rules
 * (PRACTICAL in api/src/papers/bank-search.service.ts): change both together.
 */
export type Section = "WRITTEN" | "PRACTICAL" | "MCQ";
export const SECTIONS: Section[] = ["WRITTEN", "PRACTICAL", "MCQ"];
export const SECTION_LABEL: Record<Section, string> = { WRITTEN: "Written", PRACTICAL: "Practical", MCQ: "MCQ" };

const PRACTICAL_RE = /practical|in practice|laboratory skills|experimental physics|exploring physics|paper 3 section a/i;

export function isPracticalPaper(meta: Pick<PaperMeta, "componentName">): boolean {
  return PRACTICAL_RE.test(meta.componentName ?? "");
}

/** A practical topic: its name starts with "Practical" ("Practical work in physics", "Practical skills" …). */
export function isPracticalTopic(topic: string | null | undefined): boolean {
  return /^practical/i.test((topic ?? "").trim());
}

/** A whole question's section: any MCQ part -> MCQ; else a practical paper or a practical topic -> Practical; else Written. */
export function sectionOf(meta: Pick<PaperMeta, "componentName">, parts: { type: string; topic?: string | null }[]): Section {
  if (parts.some((p) => p.type === "MCQ")) return "MCQ";
  return isPracticalPaper(meta) || parts.some((p) => isPracticalTopic(p.topic)) ? "PRACTICAL" : "WRITTEN";
}
