import { useSyncExternalStore } from "react";

/**
 * Questions the student picked for a PDF (question ids, in the order picked).
 * Kept in localStorage so the pick survives a reload; later this becomes "My Book" on the server.
 */
const KEY = "pa.selection";
/** Parts that came along with their question but did NOT match the filters it was picked under (the PDF can fade or skip them). */
const OTHER_KEY = "pa.selectionOther";
const listeners = new Set<() => void>();
let ids: string[] = read(KEY);
let other: Set<string> = new Set(read(OTHER_KEY));

function read(key: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function write(next: string[], nextOther: Set<string> = other) {
  ids = next;
  const keep = new Set(next);
  other = new Set([...nextOther].filter((id) => keep.has(id)));
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
    localStorage.setItem(OTHER_KEY, JSON.stringify([...other]));
  } catch {
    // private mode: the selection just won't survive a reload
  }
  for (const l of listeners) l();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export const selection = {
  toggle(id: string) {
    write(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
  },
  /** notInFilter: the parts of these questions that don't match the current filters (they come along with their question) */
  addMany(more: string[], notInFilter: string[] = []) {
    const have = new Set(ids);
    const off = new Set(notInFilter);
    const next = new Set(other);
    // a part picked again under a filter it matches is no longer "not in filter"
    for (const id of more) if (off.has(id)) { if (!have.has(id)) next.add(id); } else next.delete(id);
    write([...ids, ...more.filter((id) => !have.has(id))], next);
  },
  removeMany(less: string[]) {
    const drop = new Set(less);
    write(ids.filter((id) => !drop.has(id)));
  },
  clear() {
    write([], new Set());
  },
};

/** Selected parts that are not in the filters their question was picked under. */
export function useSelectionOther(): Set<string> {
  return useSyncExternalStore(subscribe, () => other);
}

/** All selected ids (re-renders when the selection changes). */
export function useSelection(): string[] {
  return useSyncExternalStore(subscribe, () => ids);
}

/** Only re-renders when THIS question's selected state flips (cheap for long lists). */
export function useIsSelected(id: string): boolean {
  return useSyncExternalStore(subscribe, () => ids.includes(id));
}

/** True when every one of these ids is selected (a whole question = all its parts). */
export function useAllSelected(list: string[]): boolean {
  const key = list.join(",");
  return useSyncExternalStore(subscribe, () => list.length > 0 && key.split(",").every((id) => ids.includes(id)));
}
