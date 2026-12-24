import { BadRequestException, Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import type { Knex } from 'knex';
import { KNEX } from '../database/database.module.js';
import { CURRICULUM_ORDER, CURRICULUM_SQL, paperFacetLabel } from './paper-label.js';
import type { PaperMeta, Question } from './paper.types.js';
import { PapersRepository } from './papers.repository.js';

/**
 * Server-side question bank for students: filtering, chained dropdown counts, sorting, search and paging all run
 * in MySQL, so the browser only ever receives one page (20 whole questions) — ready for a very large bank.
 *
 * A "whole question" is one paper question with all its parts: (paper_id, base_number), e.g. 17(a), 17(b)(i)… = 17.
 * Filters match parts; results, counts and paging are whole questions (like the paper).
 */

export interface BankFilters {
  /** Boards (curricula) by name, any of them. */
  board: string[];
  /** General levels ("AS Level", every board), any of them. */
  level: string[];
  /** Subjects by name ("Physics", every board), any of them. */
  course: string[];
  q: string;
  topic: string[];
  sub: string[];
  /** Common topics (shared by every board), by name. */
  yearFrom: number | null;
  yearTo: number | null;
  paper: string[];
  /** Printed paper codes: 7408/1, 8PH0/01, WPH11, PH01, WME01. */
  code: string[];
  season: string[];
  type: string[];
  difficulty: string[];
  marks: string[];
}
/** Group sorts, in priority order (the first one decides the groups / headings). */
export type SortGroup = 'difficulty' | 'marks' | 'type' | 'topic' | 'board';
const SORT_GROUPS: SortGroup[] = ['difficulty', 'marks', 'type', 'topic', 'board'];
/** Group sorts, then newest / oldest inside the last group. Link form: "difficulty,marks,oldest" ("newest" alone = no grouping). */
export interface BankSort {
  groups: SortGroup[];
  order: 'newest' | 'oldest';
}
const NEWEST: BankSort = { groups: [], order: 'newest' };
type Skip = 'board' | 'level' | 'course' | 'topic' | 'year' | 'paper' | 'code' | 'season' | 'type' | 'difficulty' | 'marks' | 'q';
type Entry = { meta: PaperMeta; question: Question; order: number };
export interface FacetOption {
  value: string;
  label: string;
  count: number;
  /** Subjects: the syllabus codes under this name (Physics = 8PH0, 9702 …). */
  codes?: string[];
}

const MULTI = ['paper', 'code', 'season', 'type', 'difficulty', 'marks'] as const;
const ALL_BUT_CHAIN: Skip[] = ['topic', 'year', 'paper', 'code', 'season', 'type', 'difficulty', 'marks', 'q'];
const SUB_SEP = '\u001f';
// Same values the website uses (see web lib/question-bank.ts)
// The curriculum a student picks: "Edexcel", "IAL", "AQA", "Oxford AQA", "KS3" (see paper-label.ts).
const BOARD = CURRICULUM_SQL;
// Each curriculum names its topics after its own textbook: a topic is kept apart per book ("Edexcel", "IAL",
// "AQA", "Oxford AQA"), so the same name in two books stays two choices. Value: "<book>\u001e<topic name>".
const BOOK = BOARD;
const TOPIC_SEP = "\u001e";
const TOPIC = `CONCAT(${BOOK}, CHAR(30), COALESCE(t.name, 'General'))`;
const SUBKEY = `CONCAT(${TOPIC}, CHAR(31), COALESCE(st.name, q.subtopic_label, ''))`;
// CAST(… AS CHAR) gives MySQL's default collation; pin it to the tables' one so values can be combined / compared
const CHAR = (sql: string) => `CAST(${sql} AS CHAR) COLLATE utf8mb4_unicode_ci`;
const PAPER = `COALESCE(${CHAR('co.number')}, IF(p.paper_code REGEXP '^[0-9]+', ${CHAR('CAST(p.paper_code AS UNSIGNED)')}, p.paper_code))`;
// The printed paper code (see paper-label.ts): "(WPH11)" at the end of the component name, else subject code / paper code.
const CODE = CHAR(
  "IF(RIGHT(TRIM(p.component_name), 1) = ')', TRIM(SUBSTRING_INDEX(SUBSTRING_INDEX(p.component_name, '(', -1), ')', 1)), CONCAT(s.code, '/', p.paper_code))",
);
// Practical: every part of a practical paper (IAL Units 3 / 6, Oxford AQA Unit 5, Edexcel / AQA Paper 3 practical …, found
// by the paper's name) and every part whose topic is a practical topic ("Practical work in physics", "Practical skills" …),
// whatever paper it is in. MCQs stay MCQ. Same rules as the website (web/src/lib/question-type.ts): change both together.
const PRACTICAL =
  "(LOWER(COALESCE(p.component_name, '')) REGEXP 'practical|in practice|laboratory skills|experimental physics|exploring physics|paper 3 section a' OR LOWER(COALESCE(t.name, '')) LIKE 'practical%')";
const TYPE = `CASE WHEN q.type = 'MCQ' THEN 'MCQ' WHEN ${PRACTICAL} THEN 'PRACTICAL' ELSE 'WRITTEN' END`;
/** Section order of the types: 1 Written, 2 Practical, 3 MCQ. */
const TYPE_ORDER = ['WRITTEN', 'PRACTICAL', 'MCQ'];
const MARKS = CHAR('q.marks');
// The general level of a part, the same across boards: "AS Level", "A Level" (IAL and Oxford AQA: "A Level" only).
// Cambridge keeps AS and A Level in one syllabus: papers 1–3 are AS, 4–5 A Level.
// KS3: the year a topic is taught in (Year 7 / 8 / 9, set on the subtopic or topic) comes first.
const LEVEL = CHAR(
  "COALESCE(st.year_group, t.year_group, CASE WHEN c.level = 'AS & A Level' THEN IF(COALESCE(co.number, FLOOR(CAST(p.paper_code AS UNSIGNED) / 10)) BETWEEN 1 AND 3, 'AS Level', 'A Level') WHEN c.level LIKE 'International %' THEN TRIM(SUBSTRING(c.level, 15)) ELSE c.level END, c.name)",
);
const WHOLE = 'COUNT(DISTINCT q.paper_id, q.base_number)';
const PAGE_MAX = 50;
const IDS_MAX = 5000;
// InnoDB's built-in full-text stopwords: these (and words under 3 letters) are matched with LIKE instead
const STOPWORDS = new Set(
  'a about an are as at be by com de en for from how i in is it la of on or that the this to was what when where who will with und www'.split(' '),
);

/** LaTeX / Markdown to plain words (same as the website's search): "$R_{\text{min}}$" -> "r min". */
export function plain(s: string): string {
  return s
    .replace(/\\(?:text|mathrm|mathbf|operatorname)\{([^}]*)\}/g, ' $1 ')
    .replace(/\\([a-zA-Z]+)/g, ' $1 ')
    .replace(/[{}$^_\\|*#>`~]/g, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function codeKey(code: string | null | undefined): number[] {
  return (code ?? '').split('.').map((n) => (Number.isFinite(parseFloat(n)) ? parseFloat(n) : 999));
}
function compareCodes(a: string | null | undefined, b: string | null | undefined): number {
  const x = codeKey(a);
  const y = codeKey(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? -1) - (y[i] ?? -1);
    if (d) return d;
  }
  return 0;
}

@Injectable()
export class BankSearchService implements OnModuleInit {
  private readonly logger = new Logger(BankSearchService.name);
  private cache = new Map<string, { at: number; value: Promise<unknown> }>();
  private static readonly TTL_MS = 60_000;

  constructor(
    @Inject(KNEX) private readonly db: Knex,
    private readonly repo: PapersRepository,
  ) {}

  /** Fill search_text for any question that has none yet (new install, imports). Runs in the background. */
  onModuleInit() {
    void this.refreshSearchText({ missingOnly: true }).catch((e) => this.logger.warn(`search text: ${e instanceof Error ? e.message : e}`));
  }

  /** Admin changes: forget cached answers straight away. */
  clearCache() {
    this.cache.clear();
  }

  private cached<T>(key: string, make: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < BankSearchService.TTL_MS) return hit.value as Promise<T>;
    if (this.cache.size > 500) this.cache.clear();
    const value = make();
    this.cache.set(key, { at: Date.now(), value });
    value.catch(() => this.cache.get(key)?.value === value && this.cache.delete(key));
    return value;
  }

  // ------------------------------------------------------------------ search text (kept by the API)

  /** Rebuild questions.search_text: for a paper, some questions, or every question that has none. */
  async refreshSearchText(opts: { paperId?: number; questionIds?: number[]; missingOnly?: boolean }): Promise<number> {
    let done = 0;
    for (let lastId = 0; ; ) {
      const qb = this.db('questions as q')
        .join('papers as p', 'p.id', 'q.paper_id')
        .join('seasons as se', 'se.code', 'p.season_code')
        .leftJoin('topics as t', 't.id', 'q.topic_id')
        .leftJoin('topics as st', 'st.id', 'q.subtopic_id')
        .leftJoin('answers as a', 'a.question_id', 'q.id')
        .where('q.id', '>', lastId)
        .select('q.id', 'q.number', 'q.text', 'q.options', 'q.subtopic_label', 't.name as topic', 'st.name as subtopic', 'a.text as answer', 'p.year', 'se.name as season', 'p.paper_code')
        .orderBy('q.id')
        .limit(500);
      if (opts.paperId) qb.where('q.paper_id', opts.paperId);
      if (opts.questionIds) qb.whereIn('q.id', opts.questionIds.length ? opts.questionIds : [0]);
      if (opts.missingOnly) qb.whereNull('q.search_text');
      const rows: Record<string, any>[] = await qb;
      if (!rows.length) break;
      const keywords: { question_id: number; keyword: string }[] = await this.db('question_keywords').whereIn('question_id', rows.map((r) => r.id)).select('question_id', 'keyword');
      await this.db.transaction(async (trx) => {
        for (const r of rows) {
          const options = ((typeof r.options === 'string' ? JSON.parse(r.options) : r.options) ?? []) as { text: string }[];
          const text = plain(
            [
              r.text,
              ...options.map((o) => o.text),
              r.topic ?? 'General',
              r.subtopic ?? r.subtopic_label ?? '',
              r.subtopic_label ?? '',
              ...keywords.filter((k) => k.question_id === r.id).map((k) => k.keyword),
              r.answer ?? '',
              `${r.year} ${r.season} paper ${r.paper_code} q${r.number}`,
            ].join(' \n '),
          );
          await trx('questions').where('id', r.id).update({ search_text: text });
        }
      });
      done += rows.length;
      lastId = rows[rows.length - 1].id;
    }
    if (done) this.logger.log(`Search text updated for ${done} question${done === 1 ? '' : 's'}`);
    return done;
  }

  // ------------------------------------------------------------------ filters from the URL

  parse(query: Record<string, unknown>): { f: BankFilters; sort: BankSort; offset: number; limit: number } {
    const list = (k: string) => {
      const v = query[k];
      const arr = Array.isArray(v) ? v : v == null ? [] : [v];
      return arr.map(String).map((s) => s.slice(0, 300)).filter(Boolean).slice(0, 200);
    };
    const one = (k: string) => list(k)[0] ?? null;
    const num = (k: string) => {
      const v = Number(one(k));
      return Number.isFinite(v) && one(k) !== null ? v : null;
    };
    const sort: BankSort = { groups: [], order: 'newest' };
    for (const part of (one('sort') ?? 'newest').split(',').map((x) => x.trim()).filter(Boolean)) {
      if (part === 'newest' || part === 'oldest') sort.order = part;
      else if ((SORT_GROUPS as string[]).includes(part)) {
        if (!sort.groups.includes(part as SortGroup)) sort.groups.push(part as SortGroup);
      } else throw new BadRequestException('Unknown sort');
    }
    return {
      f: {
        board: list('board'),
        level: list('level'),
        course: list('course'),
        q: (one('q') ?? '').slice(0, 200),
        topic: list('topic'),
        sub: list('sub'),
        yearFrom: num('yf'),
        yearTo: num('yt'),
        paper: list('paper'),
        code: list('code'),
        season: list('season'),
        type: list('type'),
        difficulty: list('difficulty'),
        marks: list('marks'),
      },
      sort,
      offset: Math.max(0, Math.floor(num('offset') ?? 0)),
      limit: Math.min(PAGE_MAX, Math.max(1, Math.floor(num('limit') ?? 20))),
    };
  }

  // ------------------------------------------------------------------ the filtered set (parts)

  /** Published parts matching the filters (minus the ones in `skip`). */
  private base(f: BankFilters, skip: Skip[] = []): Knex.QueryBuilder {
    const s = new Set(skip);
    const qb = this.db('questions as q')
      .join('papers as p', 'p.id', 'q.paper_id')
      .join('subjects as s', 's.id', 'p.subject_id')
      .join('curriculums as c', 'c.id', 's.curriculum_id')
      .join('boards as b', 'b.id', 'c.board_id')
      .join('seasons as se', 'se.code', 'p.season_code')
      .leftJoin('components as co', 'co.id', 'p.component_id')
      .leftJoin('topics as t', 't.id', 'q.topic_id')
      .leftJoin('topics as st', 'st.id', 'q.subtopic_id')
      .where('p.status', 'PUBLISHED')
      .where('q.status', 'PUBLISHED')
      .whereNull('q.deleted_at');
    if (!s.has('board') && f.board.length) qb.whereRaw(`${BOARD} IN (${f.board.map(() => '?').join(', ')})`, f.board);
    // level: the general level ("AS Level", every board); older links name a board's own level ("Edexcel AS Level")
    if (!s.has('level') && f.level.length) qb.where((w) => w.whereRaw(`${LEVEL} IN (${f.level.map(() => '?').join(', ')})`, f.level).orWhereIn('c.name', f.level));
    // course: a subject by name ("Physics", every board); older links / remembered choices give a code ("8PH0")
    if (!s.has('course') && f.course.length) qb.where((w) => w.whereIn('s.name', f.course).orWhereIn('s.code', f.course));
    // `expr IN (?, ?, …)` for computed values (topic name, subtopic key, paper number, type, marks)
    const inList = (expr: string, values: string[]) => [`${expr} IN (${values.map(() => '?').join(', ')})`, values] as const;
    if (!s.has('topic') && (f.topic.length || f.sub.length))
      qb.where((w) => {
        if (f.topic.length) w.orWhereRaw(...inList(TOPIC, f.topic));
        if (f.sub.length) w.orWhereRaw(...inList(SUBKEY, f.sub));
      });
    if (!s.has('year')) {
      if (f.yearFrom != null) qb.where('p.year', '>=', f.yearFrom);
      if (f.yearTo != null) qb.where('p.year', '<=', f.yearTo);
    }
    if (!s.has('paper') && f.paper.length) qb.whereRaw(...inList(PAPER, f.paper));
    if (!s.has('code') && f.code.length) qb.whereRaw(...inList(CODE, f.code));
    if (!s.has('season') && f.season.length) qb.whereIn('p.season_code', f.season);
    if (!s.has('type') && f.type.length) qb.whereRaw(...inList(TYPE, f.type));
    if (!s.has('difficulty') && f.difficulty.length) qb.whereIn('q.difficulty', f.difficulty);
    if (!s.has('marks') && f.marks.length) qb.whereRaw(...inList(MARKS, f.marks));
    if (!s.has('q')) this.search(qb, f.q);
    return qb;
  }

  /** Every word must appear: full-text (prefix) for normal words, LIKE for short / very common ones. */
  private search(qb: Knex.QueryBuilder, q: string) {
    const words = [...new Set(plain(q).split(' ').filter(Boolean))].slice(0, 12);
    const ft = words.filter((w) => /^[a-z0-9]+$/.test(w) && w.length >= 3 && !STOPWORDS.has(w));
    const like = words.filter((w) => !ft.includes(w));
    if (ft.length) qb.whereRaw('MATCH(q.search_text) AGAINST (? IN BOOLEAN MODE)', [ft.map((w) => `+${w}*`).join(' ')]);
    for (const w of like) qb.where('q.search_text', 'like', `%${w.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
  }

  // ------------------------------------------------------------------ results (whole questions)

  /** Matching whole questions (paper, number) in the order the list shows them. */
  private orderedGroups(f: BankFilters, sort: BankSort) {
    const groups = this.base(f)
        .clearSelect()
        .select('q.paper_id', 'q.base_number')
        .min({ ord: 'q.sort_order' })
        .max({ yr: 'p.year', se: 'se.sort_order', pc: 'p.paper_code', cn: 'c.name' })
        .select(this.db.raw(`MAX(${BOARD}) as bn`))
        // curriculum position: Edexcel, IAL, AQA, Oxford AQA, KS3, then others
        .select(this.db.raw(`MIN(CASE ${BOARD} ${CURRICULUM_ORDER.map((c, i) => `WHEN '${c}' THEN ${i}`).join(' ')} ELSE 99 END) as bo`))
        .select(this.db.raw('MIN(COALESCE(t.sort_order, 9999)) as ts, MIN(COALESCE(st.sort_order, 9999)) as sts'))
        // a whole question's difficulty is its hardest part (of the parts matching the filters), like the card's badge
        .select(this.db.raw("MAX(CASE q.difficulty WHEN 'EASY' THEN 1 WHEN 'MEDIUM' THEN 2 WHEN 'HARD' THEN 3 ELSE 2 END) as dr"))
        // marks: the whole question's total (of the parts matching the filters), like the card; unknown marks last
        .select(this.db.raw('COALESCE(SUM(q.marks), 9999) as mk'))
        // question type, in section order: Written, Practical, MCQ (a question with an MCQ part counts as MCQ)
        .select(this.db.raw(`MAX(CASE WHEN q.type = 'MCQ' THEN 2 WHEN ${PRACTICAL} THEN 1 ELSE 0 END) as tp`))
        .groupBy('q.paper_id', 'q.base_number');
    // Each ticked sort in turn (first = the main groups), then newest / oldest inside the last one
    const by: Record<SortGroup, { column: string; order: 'asc' | 'desc' }[]> = {
      difficulty: [{ column: 'dr', order: 'asc' }], // Easy, Medium, Hard
      marks: [{ column: 'mk', order: 'asc' }], // fewest marks first
      type: [{ column: 'tp', order: 'asc' }], // Written, Practical, MCQ
      topic: [{ column: 'ts', order: 'asc' }, { column: 'sts', order: 'asc' }], // textbook topic, then subtopic order
      board: [{ column: 'bo', order: 'asc' }, { column: 'bn', order: 'asc' }, { column: 'cn', order: 'asc' }], // curriculum (fixed order), then level
    };
    const time: { column: string; order: 'asc' | 'desc' }[] =
      sort.order === 'oldest'
        ? [{ column: 'yr', order: 'asc' }, { column: 'se', order: 'asc' }, { column: 'pc', order: 'desc' }]
        : [{ column: 'yr', order: 'desc' }, { column: 'se', order: 'desc' }, { column: 'pc', order: 'asc' }];
    groups.orderBy([...sort.groups.flatMap((g) => by[g]), ...time, { column: 'ord', order: 'asc' }]);
    return groups;
  }

  async page(f: BankFilters, sort: BankSort, offset: number, limit: number) {
    return this.cached(`page:${JSON.stringify([f, sort, offset, limit])}`, async () => {
      const groups = this.orderedGroups(f, sort);
      const [counts, pageRows, everything] = await Promise.all([
        this.db.from(this.base(f).clearSelect().select('q.paper_id').groupBy('q.paper_id', 'q.base_number').as('g')).select(this.db.raw('COUNT(*) as total, COUNT(DISTINCT g.paper_id) as papers')).first(),
        groups.clone().limit(limit).offset(offset),
        this.bankSize(),
      ]);
      const pairs: [number, string][] = pageRows.map((r: any) => [r.paper_id, r.base_number]);
      const items = await this.wholeQuestions(f, pairs);
      return { total: Number(counts?.total ?? 0), papers: Number(counts?.papers ?? 0), offset, limit, bankEmpty: everything === 0, items };
    });
  }

  /** Whole questions for (paper, number) pairs, in that order: all parts, which parts match, similar questions. */
  private async wholeQuestions(f: BankFilters, pairs: [number, string][]) {
    if (!pairs.length) return [];
    const [parts, matched] = await Promise.all([
      this.repo.publishedEntries((qb) => qb.whereIn(['q.paper_id', 'q.base_number'], pairs)),
      this.base(f).clearSelect().select('q.id').whereIn(['q.paper_id', 'q.base_number'], pairs),
    ]);
    const matchedIds = new Set(matched.map((r: { id: number }) => String(r.id)));
    const groupOf = (paperId: number, base: string) => `${paperId}|${base}`;
    const byGroup = new Map<string, (Entry & { paperId: number })[]>();
    for (const e of parts) {
      const k = groupOf(e.paperId, baseNumber(e.question.number));
      const list = byGroup.get(k);
      if (list) list.push(e);
      else byGroup.set(k, [e]);
    }

    // Similar questions: round-robin over the parts (each part's best match first), not its own parts, up to 5
    const want = new Map<string, string[]>();
    for (const [k, list] of byGroup) {
      const own = new Set(list.map((e) => e.question.id));
      const lists = list.map((e) => e.question.similarIds);
      const picked: string[] = [];
      for (let r = 0; picked.length < 8 && lists.some((l) => r < l.length); r++)
        for (const l of lists) if (l[r] && !own.has(l[r]) && !picked.includes(l[r])) picked.push(l[r]);
      want.set(k, picked);
    }
    const similarIds = [...new Set([...want.values()].flat())].map(Number);
    const similar = similarIds.length ? await this.repo.publishedEntries((qb) => qb.whereIn('q.id', similarIds)) : [];
    const similarById = new Map(similar.map((e) => [e.question.id, strip(e)]));

    return pairs.flatMap(([paperId, base]) => {
      const list = byGroup.get(groupOf(paperId, base));
      if (!list?.length) return [];
      return [
        {
          key: `${list[0].meta.id}|${base}`,
          parts: list.map(strip),
          matched: list.map((e) => e.question.id).filter((id) => matchedIds.has(id)),
          similar: (want.get(groupOf(paperId, base)) ?? []).map((id) => similarById.get(id)).filter((e): e is Entry => !!e).slice(0, 5),
        },
      ];
    });
  }

  // ------------------------------------------------------------------ dropdown counts (whole questions)

  async facets(f: BankFilters, fix: boolean) {
    return this.cached(`facets:${fix}:${JSON.stringify(f)}`, async () => {
      const fixed = fix ? await this.fixChain(f) : f;
      const g = fixed;
      const count = async (skip: Skip[], value: string, label: string, extra = '') => {
        const rows: any[] = await this.base(g, skip)
          .clearSelect()
          .select(this.db.raw(`${value} as v, MAX(${label}) as l, ${WHOLE} as n${extra ? `, ${extra}` : ''}`))
          .groupByRaw(value);
        return rows
          .filter((r) => r.v != null && r.v !== '')
          .map((r) => ({
            value: String(r.v),
            // papers: named as printed, from every paper behind the option ("subject|paper code|component name" rows)
            label: r.pinfo ? paperFacetLabel(String(r.pinfo).split('\n').map((x) => x.split('|')).map(([subjectCode, paperCode, componentName]) => ({ subjectCode, paperCode, componentName: componentName || null }))) : String(r.l),
            count: Number(r.n),
            ...(r.ord != null ? { ord: Number(r.ord) } : {}),
            ...(r.codes ? { codes: String(r.codes).split(',') } : {}),
          }));
      };
      const withSelected = (opts: FacetOption[], selected: string[], label: (v: string) => string) => {
        for (const v of selected) if (!opts.some((o) => o.value === v)) opts.push({ value: v, label: label(v), count: 0 });
        return opts;
      };
      const byCount = (a: FacetOption, b: FacetOption) => b.count - a.count || a.label.localeCompare(b.label);
      const markLabel = (v: string) => `${v} mark${v === '1' ? '' : 's'}`;

      const [boards, levels, subjects, topicRows, topicCounts, subCounts, bounds, yearCounts, papers, codes, seasons, types, difficulties, marks, total] = await Promise.all([
        // Board, Level and Subject work across each other (Physics + AS Level = every board's AS Physics):
        // each list counts with the other two applied; topics depend on all three
        count(['board', 'topic'], BOARD, BOARD),
        count(['level', 'topic'], LEVEL, LEVEL),
        count(['course', 'topic'], 's.name', 's.name', 'GROUP_CONCAT(DISTINCT s.code) as codes'),
        this.base(g, ALL_BUT_CHAIN).clearSelect().distinct(this.db.raw(`${TOPIC} as topic, t.code as code, COALESCE(st.name, q.subtopic_label, '') as sub, st.code as subCode`)),
        this.base(g, ['topic']).clearSelect().select(this.db.raw(`${TOPIC} as topic, ${WHOLE} as n`)).groupByRaw(TOPIC),
        this.base(g, ['topic']).clearSelect().select(this.db.raw(`${SUBKEY} as k, ${WHOLE} as n`)).groupByRaw(SUBKEY),
        this.base(g, ALL_BUT_CHAIN).clearSelect().select(this.db.raw('MIN(p.year) as min, MAX(p.year) as max')).first() as Promise<{ min: number | null; max: number | null } | undefined>,
        count(['year'], CHAR('p.year'), CHAR('p.year')),
        count(['paper'], PAPER, `CONCAT('Paper ', ${PAPER})`, `GROUP_CONCAT(DISTINCT CONCAT_WS('|', s.code, p.paper_code, IFNULL(p.component_name, '')) SEPARATOR '\\n') as pinfo`),
        count(['code'], CODE, CODE),
        count(['season'], 'p.season_code', 'se.name', 'MAX(se.sort_order) as ord'),
        count(['type'], TYPE, `CASE ${TYPE} WHEN 'MCQ' THEN 'MCQ' WHEN 'PRACTICAL' THEN 'Practical' ELSE 'Written' END`),
        count(['difficulty'], 'q.difficulty', 'q.difficulty'),
        count(['marks'], MARKS, `CONCAT(${MARKS}, IF(q.marks = 1, ' mark', ' marks'))`),
        this.base(g).clearSelect().select(this.db.raw(`${WHOLE} as n`)).first(),
      ]);

      // Topic tree: topics (in the chosen board / level / subject) -> textbook subtopics, with counts.
      // With several books in play each topic says which book it is from ("Projectiles · IAL").
      const inPlay = (await this.base(g, ALL_BUT_CHAIN).clearSelect().countDistinct({ n: this.db.raw(BOOK) }).first()) as { n: number } | undefined;
      const mixed = Number(inPlay?.n ?? 0) > 1;
      const tCount = new Map(topicCounts.map((r: any) => [r.topic, Number(r.n)]));
      const sCount = new Map(subCounts.map((r: any) => [r.k, Number(r.n)]));
      const nodes = new Map<string, { topic: string; code: string | null; subs: Map<string, string | null> }>();
      for (const r of topicRows as any[]) {
        let n = nodes.get(r.topic);
        if (!n) nodes.set(r.topic, (n = { topic: r.topic, code: r.code ?? null, subs: new Map() }));
        if (r.sub && !n.subs.has(r.sub)) n.subs.set(r.sub, r.subCode ?? null);
      }
      const topics = [...nodes.values()]
        .sort((a, b) => a.topic.split(TOPIC_SEP)[0].localeCompare(b.topic.split(TOPIC_SEP)[0]) || compareCodes(a.code, b.code) || a.topic.localeCompare(b.topic))
        .map((n) => {
          const [book, name] = n.topic.split(TOPIC_SEP);
          return { n, label: mixed ? `${name} · ${book}` : n.code ? `${n.code}. ${name}` : name };
        })
        .map(({ n, label }) => ({
          topic: n.topic,
          label,
          count: tCount.get(n.topic) ?? 0,
          subs: [...n.subs.entries()]
            .sort(([an, ac], [bn, bc]) => compareCodes(ac, bc) || an.localeCompare(bn))
            .map(([name]) => ({ key: `${n.topic}${SUB_SEP}${name}`, name, count: sCount.get(`${n.topic}${SUB_SEP}${name}`) ?? 0 })),
        }));

      return {
        // fixed order: Edexcel, IAL, AQA, Oxford AQA, KS3 (others after, by name)
        boards: boards.sort((a, b) => {
          const r = (v: string) => (CURRICULUM_ORDER.includes(v) ? CURRICULUM_ORDER.indexOf(v) : 99);
          return r(a.value) - r(b.value) || a.label.localeCompare(b.label);
        }),
        levels: levels.sort(byCount),
        subjects: subjects.sort(byCount),
        topics,
        yearBounds: bounds?.min != null ? { min: Number(bounds.min), max: Number(bounds.max) } : null,
        yearCounts: Object.fromEntries(yearCounts.map((o) => [o.value, o])),
        papers: withSelected(papers, g.paper, (v) => `Paper ${v}`).sort((a, b) => Number(a.value) - Number(b.value)),
        codes: withSelected(codes, g.code, (v) => v).sort((a, b) => a.value.localeCompare(b.value, undefined, { numeric: true })),
        seasons: withSelected(seasons, g.season, (v) => v).sort((a: any, b: any) => (a.ord ?? 9) - (b.ord ?? 9)),
        types: withSelected(types, g.type, (v) => v).sort((a, b) => TYPE_ORDER.indexOf(a.value) - TYPE_ORDER.indexOf(b.value)),
        difficulties: withSelected(difficulties, g.difficulty, (v) => v).sort((a, b) => ['EASY', 'MEDIUM', 'HARD'].indexOf(a.value) - ['EASY', 'MEDIUM', 'HARD'].indexOf(b.value)),
        marks: withSelected(marks, g.marks, markLabel).sort((a, b) => Number(a.value) - Number(b.value)),
        total: Number((total as any)?.n ?? 0),
        ...(fix ? { fixed } : {}),
      };
    });
  }

  /** After an earlier choice in the chain changes, drop later choices that no longer exist under it. */
  private async fixChain(f: BankFilters): Promise<BankFilters> {
    const next = { ...f };
    const chainOnly = (x: BankFilters) => this.base(x, ALL_BUT_CHAIN).clearSelect();
    // keep only the levels / subjects that still have questions under the chosen boards (and levels)
    const exists = async (x: BankFilters) => !!(await chainOnly(x).first(this.db.raw('1 as ok')));
    const keptLevels: string[] = [];
    for (const l of next.level) if (await exists({ ...next, level: [l], course: [] })) keptLevels.push(l);
    next.level = keptLevels;
    const keptCourses: string[] = [];
    for (const c of next.course) if (await exists({ ...next, course: [c] })) keptCourses.push(c);
    next.course = keptCourses;
    const rows: any[] = await chainOnly(next).distinct(this.db.raw(`${TOPIC} as topic, ${SUBKEY} as k, ${PAPER} as paper, ${CODE} as code`));
    const topics = new Set(rows.map((r) => r.topic));
    const subs = new Set(rows.map((r) => r.k));
    const papers = new Set(rows.map((r) => String(r.paper)));
    const codes = new Set(rows.map((r) => String(r.code)));
    next.topic = next.topic.filter((t) => topics.has(t));
    next.sub = next.sub.filter((k) => subs.has(k));
    next.paper = next.paper.filter((p) => papers.has(p));
    next.code = next.code.filter((c) => codes.has(c));
    return next;
  }

  // ------------------------------------------------------------------ select all, entries

  /**
   * Select all: the id of every part of every question that matches the filters (the WHOLE question, e.g. 15(a), (b) and
   * (c) even when only (b) matches), capped — in the same order as the list on screen (so the PDF follows what the
   * teacher saw).
   */
  async ids(f: BankFilters, sort: BankSort = NEWEST) {
    return this.cached(`ids:${JSON.stringify([f, sort])}`, async () => {
      const order: { paper_id: number; base_number: string }[] = await this.orderedGroups(f, sort);
      const rank = new Map(order.map((g, i) => [`${g.paper_id}|${g.base_number}`, i]));
      type Row = { id: number; paper_id: number; base_number: string; sort_order: number };
      const hit: Row[] = await this.base(f).clearSelect().distinct('q.id', 'q.paper_id', 'q.base_number', 'q.sort_order');
      // the other parts of each matching question come along (published parts of the same paper with the same question number)
      const groups = new Set(hit.map((r) => `${r.paper_id}|${r.base_number}`));
      const papers = [...new Set(hit.map((r) => r.paper_id))];
      const none: BankFilters = { board: [], level: [], course: [], q: '', topic: [], sub: [], yearFrom: null, yearTo: null, paper: [], code: [], season: [], type: [], difficulty: [], marks: [] };
      const rows: Row[] = [];
      for (let i = 0; i < papers.length; i += 400) {
        const part: Row[] = await this.base(none).clearSelect().distinct('q.id', 'q.paper_id', 'q.base_number', 'q.sort_order').whereIn('q.paper_id', papers.slice(i, i + 400));
        rows.push(...part.filter((r) => groups.has(`${r.paper_id}|${r.base_number}`)));
      }
      rows.sort((a, b) => (rank.get(`${a.paper_id}|${a.base_number}`) ?? 1e9) - (rank.get(`${b.paper_id}|${b.base_number}`) ?? 1e9) || a.sort_order - b.sort_order);
      const kept = rows.slice(0, IDS_MAX);
      // other: the parts that only came along with their question (they don't match the filters themselves)
      const matched = new Set(hit.map((r) => r.id));
      return { ids: kept.map((r) => String(r.id)), other: kept.filter((r) => !matched.has(r.id)).map((r) => String(r.id)), capped: rows.length > IDS_MAX };
    });
  }

  /**
   * Published questions by id (PDF selection, Similar page) or a whole paper (print). whole: every published part of the
   * asked parts' questions comes too (a similar question is printed with all its parts), each question's parts together.
   */
  async entries(opts: { ids?: string[]; paper?: string; whole?: boolean }) {
    if (opts.paper) {
      const slug = opts.paper;
      return (await this.repo.publishedEntries((qb) => qb.where('pp.slug', slug))).map(strip);
    }
    const ids = (opts.ids ?? []).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, IDS_MAX);
    if (!ids.length) return [];
    if (opts.whole) {
      const keys: { paper_id: number; base_number: string }[] = await this.db('questions').distinct('paper_id', 'base_number').whereIn('id', ids);
      if (!keys.length) return [];
      const list = await this.repo.publishedEntries((qb) => qb.whereIn(['q.paper_id', 'q.base_number'], keys.map((k) => [k.paper_id, k.base_number])));
      return list.map(strip);
    }
    const list = await this.repo.publishedEntries((qb) => qb.whereIn('q.id', ids));
    const byId = new Map(list.map((e) => [Number(e.question.id), strip(e)]));
    return ids.map((id) => byId.get(id)).filter((e): e is Entry => !!e); // in the order asked
  }

  /** How many published parts there are at all (an empty bank shows a different message). */
  private bankSize(): Promise<number> {
    return this.cached('size', async () => Number((await this.base({ board: [], level: [], course: [], q: '', topic: [], sub: [], yearFrom: null, yearTo: null, paper: [], code: [], season: [], type: [], difficulty: [], marks: [] }).clearSelect().count({ n: '*' }).first())?.n ?? 0));
  }
}

/** "12(a)(ii)" -> "12" (same as base_number in the database). */
export function baseNumber(n: string): string {
  const s = String(n).trim();
  const b = s.replace(/\s*\(.*$/, '').trim();
  return b || s;
}

/** What the browser gets for one question part (no database ids). */
function strip(e: Entry & { paperId?: number }): Entry {
  return { meta: e.meta, question: e.question, order: e.order };
}
