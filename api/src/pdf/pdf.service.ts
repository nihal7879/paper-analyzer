import { BadRequestException, Injectable, InternalServerErrorException, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import puppeteer, { type Browser } from 'puppeteer-core';
import type { Env } from '../config/env.js';

export interface PdfQuery {
  ids?: string;
  paper?: string;
  answers?: string;
  title?: string;
  /** 'paper' = past-paper style worksheet (original crops, border, strip); 'compact' = the same without the answer space; otherwise the normal typed layout */
  style?: string;
  /** add up to this many similar questions (1-10) after each selected question; the /print page builds the list */
  similar?: string;
  /** selected parts that are NOT in the teacher's filters (comma list): printed faded with a "Not in your filter" tag */
  other?: string;
}

// no practical limit (same cap as "Select all"); big selections just take longer
const MAX_QUESTIONS = 5000;
/** A PDF job (and its id list) is forgotten 30 minutes after it was started. */
const JOB_KEEP_MS = 30 * 60_000;

interface PdfJob {
  id: string;
  q: PdfQuery;
  name: string;
  /** the selected question ids (null for a whole paper) */
  ids: string[] | null;
  /** of those, the parts not in the filters */
  other: string[];
  status: 'queued' | 'running' | 'done' | 'failed';
  percent: number;
  created: number;
  /** download token of the finished file */
  token?: string;
  error?: string;
}
const CHROME_CANDIDATES = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

/**
 * Makes PDFs by opening the web app's /print page in headless Chrome, so the PDF looks exactly like
 * the site (same KaTeX maths, same figures). One browser stays open; each PDF gets its own tab.
 */
@Injectable()
export class PdfService implements OnModuleDestroy {
  private readonly log = new Logger(PdfService.name);
  private browser: Promise<Browser> | null = null;

  constructor(private readonly config: ConfigService<Env, true>) {}

  /**
   * PDF jobs (2026-11-23): a big selection takes minutes, longer than a web proxy waits for one request. The browser
   * starts a job (answered at once), asks for its progress every few seconds and downloads the file when it is ready.
   * Only ONE PDF is made at a time (each opens Chrome on hundreds of pictures); the others wait in line.
   */
  private readonly jobs = new Map<string, PdfJob>();
  private readonly queue: string[] = [];
  private working = false;

  /** Start a PDF job: checked now (bad input fails at once), made in the background. Returns the job id. */
  start(q: PdfQuery, name: string): string {
    this.checkQuery(q);
    const now = Date.now();
    for (const [k, j] of this.jobs) if (j.created < now - JOB_KEEP_MS) this.jobs.delete(k);
    const id = randomUUID();
    const ids = q.paper ? null : (q.ids ?? '').split(',').filter(Boolean);
    const other = q.paper ? [] : (q.other ?? '').split(',').filter(Boolean);
    this.jobs.set(id, { id, q, name, ids, other, status: 'queued', percent: 0, created: now });
    this.queue.push(id);
    void this.work();
    return id;
  }

  /** A job's progress for the browser (null = unknown or expired). */
  status(id: string): { status: PdfJob['status']; percent: number; message: string; token?: string } | null {
    const j = this.jobs.get(id);
    if (!j) return null;
    const ahead = j.status === 'queued' ? this.queue.indexOf(id) + (this.working ? 1 : 0) : 0;
    const message =
      j.status === 'queued' ? (ahead > 0 ? `Waiting for ${ahead} other PDF${ahead === 1 ? '' : 's'} to finish…` : 'Starting…')
      : j.status === 'running' ? `Preparing your PDF… ${j.percent}%`
      : j.status === 'done' ? 'Ready'
      : j.error || 'Could not create the PDF';
    return { status: j.status, percent: j.percent, message, token: j.token };
  }

  /** The question ids of a job (the /print page reads them here instead of from a very long web address). */
  jobIds(id: string): { ids: string[]; other: string[] } | null {
    const j = this.jobs.get(id);
    return j?.ids ? { ids: j.ids, other: j.other } : null;
  }

  private async work(): Promise<void> {
    if (this.working) return;
    this.working = true;
    try {
      for (let id = this.queue.shift(); id; id = this.queue.shift()) {
        const j = this.jobs.get(id);
        if (!j) continue;
        j.status = 'running';
        j.percent = 2;
        try {
          const file = await this.render(j.q, { jobId: j.ids ? j.id : undefined, progress: (p) => (j.percent = p) });
          j.token = this.keep(file, j.name);
          j.percent = 100;
          j.status = 'done';
        } catch (e) {
          j.status = 'failed';
          j.error = e instanceof BadRequestException ? e.message : 'Could not create the PDF on the server';
          this.log.error(`PDF job ${id} failed: ${(e as Error).message}`);
        }
      }
    } finally {
      this.working = false;
    }
  }

  /** Finished PDFs waiting to be downloaded (token -> file), kept for a few minutes. */
  private readonly ready = new Map<string, { file: Buffer; name: string; expires: number }>();

  /**
   * Make the PDF and keep it under a one-time token; the browser then downloads it with a plain link.
   * (Reading a big PDF into the page's memory fails in Chrome when the disk is nearly full.)
   */
  async prepare(q: PdfQuery, name: string): Promise<string> {
    return this.keep(await this.render(q), name);
  }

  private keep(file: Buffer, name: string): string {
    const now = Date.now();
    for (const [k, v] of this.ready) if (v.expires < now) this.ready.delete(k);
    const token = randomUUID();
    this.ready.set(token, { file, name, expires: now + 10 * 60_000 });
    return token;
  }

  /** The checks of render(), without making anything (a job fails at once on bad input). */
  private checkQuery(q: PdfQuery): void {
    if (q.paper) {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(q.paper)) throw new BadRequestException('Invalid paper');
      return;
    }
    const ids = (q.ids ?? '').split(',').filter(Boolean);
    if (ids.length === 0) throw new BadRequestException('Choose at least one question');
    if (ids.length > MAX_QUESTIONS) throw new BadRequestException(`At most ${MAX_QUESTIONS} questions per PDF`);
    if (!ids.every((id) => /^\d{1,10}$/.test(id))) throw new BadRequestException('Invalid question ids');
    const other = (q.other ?? '').split(',').filter(Boolean);
    if (other.length > MAX_QUESTIONS || !other.every((id) => /^\d{1,10}$/.test(id))) throw new BadRequestException('Invalid question ids');
  }

  take(token: string): { file: Buffer; name: string } | null {
    const hit = this.ready.get(token);
    if (!hit || hit.expires < Date.now()) return null;
    return hit;
  }

  /**
   * o.jobId: the /print page gets ?job=<id> and reads the ids from the job (a web address with thousands of ids is
   * refused by web servers); o.progress: called with 0-100 as the parts are made.
   */
  async render(q: PdfQuery, o: { jobId?: string; progress?: (percent: number) => void } = {}): Promise<Buffer> {
    this.checkQuery(q);
    const params = new URLSearchParams();
    const answers = ['none', 'end', 'inline', 'only'].includes(q.answers ?? '') ? q.answers! : 'none';
    if (q.paper) params.set('paper', q.paper);
    else if (o.jobId) params.set('job', o.jobId);
    else {
      params.set('ids', (q.ids ?? '').split(',').filter(Boolean).join(','));
      const other = (q.other ?? '').split(',').filter(Boolean);
      if (other.length) params.set('other', other.join(','));
    }
    const progress = o.progress ?? (() => undefined);
    const paperStyle = !q.paper && (q.style === 'paper' || q.style === 'compact');
    // every selection is a worksheet in the paper's layout
    const worksheet = !q.paper;
    if (paperStyle) params.set('style', q.style === 'compact' ? 'compact' : 'paper');
    if (q.title) params.set('title', q.title.slice(0, 150));
    const similar = Math.min(10, Math.max(0, Math.floor(Number(q.similar) || 0)));
    if (worksheet && similar > 0) params.set('similar', String(similar));

    // Answers at the end of a worksheet: the answer pages are made as their own document (like the real mark
    // scheme: no page border or "do not write" strip; landscape in the past-paper style) and joined after the
    // questions. (The border and strip repeat on every page of one document, so they can't skip the answers.)
    // The front cover is its own page too, without the border/strip, like the real paper's cover.
    // Answers after each question ('inline'): printed in the question pages themselves, under each question.
    if (worksheet && answers !== 'only') {
      const withAnswers = answers === 'end';
      const pieces = [await this.print(q, params, 'none', { worksheet, paperStyle, part: 'cover' })];
      progress(10);
      pieces.push(await this.print(q, params, answers === 'inline' ? 'inline' : 'none', { worksheet, paperStyle, part: 'questions' }));
      progress(withAnswers ? 65 : 92);
      if (withAnswers) {
        pieces.push(await this.print(q, params, 'only', { worksheet, paperStyle }));
        progress(92);
      }
      const out = await PDFDocument.create();
      for (const buf of pieces) {
        const doc = await PDFDocument.load(buf);
        for (const p of await out.copyPages(doc, doc.getPageIndices())) out.addPage(p);
      }
      return Buffer.from(await out.save());
    }
    return this.print(q, params, answers, { worksheet, paperStyle });
  }

  /** One pass of Chrome over the /print page. */
  private async print(q: PdfQuery, base: URLSearchParams, answers: string, o: { worksheet: boolean; paperStyle: boolean; part?: 'cover' | 'questions' }): Promise<Buffer> {
    const params = new URLSearchParams(base);
    params.set('answers', answers);
    // answers on their own: the mark scheme's look (no border/strip); landscape in the past-paper style
    if (o.part) params.set('part', o.part);
    const answersOnly = o.worksheet && answers === 'only';
    // pages without the border/strip: the cover and the answers (plain margins)
    const plain = answersOnly || o.part === 'cover';
    // answer pages stay portrait, the same page size as the questions (mark-scheme crops are scaled to fit)
    const landscape = false;
    const browser = await this.getBrowser();
    const page = await browser.newPage();
    try {
      await page.goto(`${this.config.get('WEB_ORIGIN', { infer: true })}/print?${params}`, { waitUntil: 'networkidle0', timeout: 120_000 });
      await page.waitForFunction('window.__printReady === true', { timeout: 120_000 });
      // footer: just the page number (no title on every page), like the paper
      const footer = `<div style="width:100%;font-size:8px;color:#666;padding:0 14mm;display:flex;justify-content:flex-end;font-family:sans-serif"><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`;
      const pdf = await page.pdf({
        format: 'A4',
        landscape,
        printBackground: true,
        // question pages draw the paper's border and right-hand hatched strip inside the page, so they need the room
        margin: landscape
          ? { top: '10mm', bottom: '12mm', left: '10mm', right: '10mm' }
          : o.worksheet && !plain
            ? { top: '7mm', bottom: '14mm', left: '3mm', right: '2mm' } // 3 mm: our question number sits left of the page border
            : { top: '12mm', bottom: '16mm', left: '10mm', right: '10mm' },
        // the cover has no footer (like the paper's front page)
        displayHeaderFooter: o.part !== 'cover',
        // a big worksheet (every question) takes Chrome well over the default 30 s
        timeout: 600_000,
        headerTemplate: '<span></span>',
        footerTemplate: footer,
      });
      return Buffer.from(pdf);
    } catch (e) {
      this.log.error(`PDF failed: ${(e as Error).message}`);
      throw new InternalServerErrorException('Could not create the PDF');
    } finally {
      await page.close().catch(() => undefined);
    }
  }

  private getBrowser(): Promise<Browser> {
    if (!this.browser) {
      const executablePath = process.env.CHROME_PATH || CHROME_CANDIDATES.find((p) => existsSync(p));
      if (!executablePath) throw new InternalServerErrorException('Chrome not found on the server (set CHROME_PATH)');
      this.browser = puppeteer.launch({ executablePath, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] }).then((b) => {
        b.on('disconnected', () => (this.browser = null));
        return b;
      });
      this.browser.catch(() => (this.browser = null));
    }
    return this.browser;
  }

  async onModuleDestroy() {
    if (this.browser) await (await this.browser).close().catch(() => undefined);
  }
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
