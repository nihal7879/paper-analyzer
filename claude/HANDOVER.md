# Handover: start here

Written 2026-12-24 for the next person who works on Paper Analyzer, and for that person's Claude Code.
Read this first, then [RULES.md](RULES.md), [ISSUES.md](ISSUES.md) and [SESSION_NOTES.md](SESSION_NOTES.md).

Claude Code's own memory (in `C:\Users\<user>\.claude\...`) stays on the old laptop and does **not** move to a new
machine. Everything it learned is written in this `claude/` folder, which is in git. Keep it up to date: when you find
a new problem, add it to [ISSUES.md](ISSUES.md) (or to [QA.txt](QA.txt) if it shows in a PDF).

---

## 1. What the project is
- A past-paper question bank for a client in Dubai. Papers and mark schemes from different boards are cut into
  questions, with typed text in LaTeX, marks, topic and subtopic, answers, and pictures of the original question
  and mark scheme.
- Teachers and students filter by board, subject, paper, topic and year. They see similar questions and download
  worksheet PDFs.
- Repo: `api/` (NestJS, port 4100), `web/` (React + Vite, port 3000), `claude/` (this handbook).
- Dev DB: `paper_analyzer` on 122.170.99.55. Production: 195.250.20.169
  (https://paperanalyzer.millicenttechnologies.com/, office network only).

## 2. Drives: everything lives on D:
Drive C: on the old laptop is full (about 0.5 GB free). Programs (Node, Python, Chrome) are installed on C:,
but **all data and work go on D:**.

| Folder on D: | What is in it | In git? |
|---|---|---|
| `D:/paper analyzer` | The code (this repo) | yes |
| `D:/paper-analyzer-storage` | **Live data** used by the API (`STORAGE_ROOT`): each paper's PDFs, page images, crop pictures, the Claude reading JSONs and box files, the similar-questions model | **no** |
| `D:/paper-analyzer-work` | Work scripts, gate logs, per-board work folders (`math`, `ial-math`, `aqa-math`, `oxf-math`, `chem`, `bio`, `ks3`), releases, DB backups | no |
| `D:/paper-analyzer-upload-*` | Staging folders of pictures to upload to the server with WinSCP | no |
| `D:/Board syllabus PDFs` | Official syllabus PDFs of every board and subject in the system (see §5) | no |
| `D:/Papers not in system` | 125 papers (267 PDFs) downloaded but **not imported yet**, plus `Paper download links.xlsx` | no |

### Layout of the storage folder (create it exactly like this)
```
D:/paper-analyzer-storage/
  papers/<slug>/                 one folder per paper, e.g. papers/7402_s23_3/
    qp.pdf  ms.pdf               original question paper and mark scheme
    pages/                       page images (made by the API)
    questions/                   crop pictures: q<id>-full-p<page>-<n>-<hash>.jpg
  claude-extractions/
    <slug>.json                  what Claude read from the paper (format: EXTRACTION-FORMAT.md)
    boxes-<slug>.json            hand-drawn question-paper boxes (max 4 regions per part)
    boxes-ms-<slug>.json         hand-drawn mark-scheme boxes
  models/                        similar-questions model (downloads itself once, about 130 MB)
  versions/  local-extractions/  older data, keep
```
- **Slug** = `<paper code>_<season><yy>_<paper or unit>`, e.g. `YMA01_j22_P3`, `9MA0_s23_31`, `7402_s23_3`.
  Seasons: `j` January, `m` March, `s` May/June, `w` Oct/Nov, `x` specimen or sample.
- The API makes `papers/` by itself. Make `claude-extractions/` by hand.
- To work on the papers already in the system, copy the whole storage folder (1,352 paper folders, about
  2,700 extraction files) from the old laptop, or from the server copy `/srv/apps/paper-analyzer/storage`.
  The database rows point to the crop pictures **by file name**: never rename them.
- A new paper's source PDFs: keep them in a board/subject/session folder on D: (like `D:/Papers not in system`).
  The import copies them into `papers/<slug>/qp.pdf` and `ms.pdf`.

## 3. Set up a new machine
1. Install Node 20+ (tested on 24), Git, Python 3.12 with `pymupdf` and `openpyxl`, and Google Chrome.
2. Clone the repo to `D:/paper analyzer`, branch `dev`.
3. Make `api/.env` from `api/.env.example` and `web/.env` from `web/.env.example`. Ask the owner for the DB
   password, `ADMIN_PASSWORD` and `JWT_SECRET`. Set `STORAGE_ROOT=D:/paper-analyzer-storage`.
   Never put these in code, docs, chat or commits.
4. Create the storage folder (§2), or copy it over.
5. Install and build:
   ```
   cd api && npm install && npx tsc -p tsconfig.build.json      # not "nest build": it ran out of memory
   cd web && npm install
   ```
   If npm fails with `reading 'edgesOut'`, use `node "C:/Program Files/nodejs/node_modules/npm/bin/npm-cli.js"`.
6. Run: API `cd api && npm run start:prod` (port 4100). For bulk publishing, start it with
   `SKIP_SIMILAR_ON_PUBLISH=1`. Web: `cd web && npm run dev` (port 3000). The web app must be running for PDF
   downloads, because the API prints the web `/print` page.
7. Check: `http://localhost:4100/api/health`, then open http://localhost:3000.
8. Production access (SSH/SFTP as the deploy user, WinSCP) is given by the owner. Never use it without the owner's yes.

## 4. The flow: from a new paper to similar questions
Full details: [PIPELINE.md](PIPELINE.md). Checks: [QA.txt](QA.txt). In short:

| # | Step | Who / tool | Do not forget |
|---|---|---|---|
| 1 | Get the QP + MS PDFs, list them with a slug each | you | Open every PDF: check it is a real PDF, the right unit, year and season, and that the MS belongs to that QP ([ISSUES.md](ISSUES.md) §3) |
| 2 | Subject, papers (components) and **topic list** on dev | setup script | Topics must come from the **official syllabus** in `D:/Board syllabus PDFs`, never from a textbook ([ISSUES.md](ISSUES.md) §4) |
| 3 | Pilot: read 4 papers fully, add decisions to the brief | Claude | Briefs in `tools/briefs/` |
| 4 | Claude helpers read each paper → `claude-extractions/<slug>.json` | Claude Code (subscription) | **Never the paid API key.** At most 6 helpers on 8 GB memory |
| 5 | Gate: import, cut crops, all checks → `GATE <slug> OK` or `CHECK:` | `tools/gate/*-gate.sh` | Run with `PAPER_ANALYZER_OFFLINE=1` so nothing calls the AI |
| 6 | Hand boxes for what the cutter missed, then gate again | Claude + box brief | Box files are re-applied on every gate, so re-cuts keep them |
| 7 | Final checks (topics, year, matrices) | scripts | |
| 8 | Publish on dev | `publish-4100.mjs` | Only `GATE OK` papers |
| 9 | **Similar questions** for the subject | `refresh-subjects.mjs <subject id>` | Once, after the whole subject is published |
| 10 | Look at real PDFs (QA.txt part B) | you | One question, a topic of 30+, mixed boards, answers at end |
| 11 | Pictures → server (WinSCP: Remote, "New and updated", **Delete unticked**) | the owner | |
| 12 | Copy subjects to the production DB | `copy-subjects-to-prod.mjs` | **Only with the owner's yes.** Backup first, dry run first |
| 13 | Release zip + deploy, only when code changed and the owner asks | `make-release-zip.py`, `paper deploy` | Check the live `index-*.js` name and real PDFs |

## 5. Syllabus PDFs and the index (topics)
- The client said our index is wrong for some subjects. On 2026-12-21 the official syllabus PDFs were downloaded to
  `D:/Board syllabus PDFs`:
  - board folders (`AQA AS and A Level`, `Edexcel A Level`, ...): the **full official PDF**;
  - `Index pages only/`: short copies with only the contents, overview and topic pages.
- Comparison (by name, not question by question):
  - **Wrong:** all **Physics** subjects (AQA 7407/7408, Oxford AQA 9630, Edexcel 8PH0/9PH0, IAL Physics:
    ours are textbook chapters, the official one has 13 sections or topics), **Edexcel Chemistry** 9CH0
    (Topics 18 and 19 missing, names differ) and 8CH0 (4 of 10 names differ), and **KS3 Physics** (partly).
  - **Right** (main topics): all Biology, all Maths, AQA and Oxford AQA Chemistry, IAL Chemistry.
  - Many subtopics are in our own words instead of the syllabus words.
- Not fixed yet. Fixing means a new topic tree on dev **and** moving each existing question to the right topic.
  Ask the owner first.

## 6. Open work (2026-12-24)
- Deploy `D:/paper-analyzer-work/paper-analyzer-dist-20261208.zip`. It is ready, but the owner must deploy it.
  After that, check that the live site loads `index-Botu6d9D.js`, and look at real PDFs.
- Fix the wrong indexes (§5), then import the 125 papers in `D:/Papers not in system`. Check for duplicates first.
- 81 more papers need logins: 48 Oxford AQA (school login), 33 Edexcel International (Pearson teacher login).
  Their list is in the `Login needed` sheet of `Paper download links.xlsx`.
- More open items are in [SESSION_NOTES.md](SESSION_NOTES.md) → Open items.
- The code changes from December are **not committed**. Check `git status` before starting.
