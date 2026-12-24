# Session notes — current state

Last updated: **2026-12-24** (handover). New person: read [HANDOVER.md](HANDOVER.md) first. Older notes: [history/](history/).

## Environments
| | Where | Notes |
|---|---|---|
| API | NestJS, `api`, port 4100, run from `dist` (`node dist/main.js`) | Build: `npx tsc -p tsconfig.build.json` (nest build ran out of memory) |
| Web | React + Vite, `web`, port 3000 | Needed for PDF downloads (the API prints the web `/print` page) |
| Dev DB | `paper_analyzer` on 122.170.99.55 | Network to it dropped many times on 2026-11-21; the IAL gate now retries |
| Production | 195.250.20.169, https://paperanalyzer.millicenttechnologies.com/ | Office network only. SFTP + `ssh nihal_shaikh@195.250.20.169 paper <status/logs/restart/deploy/...>` |
| Storage | `D:/paper-analyzer-storage` (laptop), `/srv/apps/paper-analyzer/storage` (server) | See [STRUCTURE.md](STRUCTURE.md) |
| Work scripts | `D:/paper-analyzer-work` | Copies of the key ones in [tools/](tools/) |

## Boards and subjects

### Edexcel Maths (8MA0 AS / 9MA0 A Level): 57 papers, 1,598 questions
- Done and published on **dev**.
- Production copy is **ON HOLD**: the owner said "no" on 2026-11-20. Ask again before copying.
  - Dry run of `copy-subjects-to-prod.mjs` (CODES=8MA0,9MA0, REPLACE_EMPTY=9MA0) was OK.
- **Owner must re-upload 2 picture folders** from `D:/paper-analyzer-upload3/papers`: `9MA0_s23_31` and `8MA0_s22_21`. Their crops were re-made after a test import overwrote them.

### Maths on dev, all DONE 2026-11-23 (published + similar questions; production NOT touched)
| Subject (dev id) | Papers published | Similar questions |
|---|---|---|
| IAL YMA01 (5) | 229 (21 older M1 + 208 new) | 5,527 |
| AQA AS 7356 (23) | 16 | 531 |
| AQA A-level 7357 (24) | 24 | 936 |
| Oxford AQA 9660 (25) | 59 (units P1, PSM1, P2, S2, M2) | 1,801 |
- **IAL skipped:** Jan 2022 FP1 (file is the FP3 mark scheme) and Jan 2026 M2A (file is an Oct 2025 mark scheme): need the correct files from the owner. Not in the DB.
- **Oxford June 2025:** the 5 mark schemes are "Pre-Standardisation" drafts (`oxf-math/draft-ms.txt`); published on dev like the rest.
- **Oxford June 2025 drafts:** the owner said KEEP them (2026-11-23); swap in the final mark schemes when they come.
- **Fixed 2026-11-23:** 9660_s19_3 answer pages showed "O7": the MS label white-out reached above the crop top and erased
  the header "Q" tail. The white-out now stops at the crop top; the paper was re-cut offline (no re-import).
- **Fix tools** (work folder, run on the gate's flag lines; all write the box files so re-cuts keep them):
  - `aqa-math/sliverfix.py`: removes empty MS strips at a page top (rows carried over with no text).
  - `ial-math/rulesnap.py`: MS edge that cuts a line → onto the table rule above the next part's label (or the white gap).
  - `ial-math/thinfix.py`: one-row MS parts under 0.02 tall → shared crop with touching siblings, or grown evenly.
  - `aqa-math/setbox.py`: one hand edge (`setbox.py <slug> QP|MS <part> <page> [drop] y0=.. y1=..`).
  - `math/apply-boxes-4100.mjs` / `apply-ms-4100.mjs`: short boxes now grow EVENLY to 0.0205 (not down into the next row).
  - After a re-check re-applies boxes, run `chem/tools/fix-colon-num.mjs --apply` again where a printed number was covered.
- Work folders: `D:/paper-analyzer-work/ial-math`, `aqa-math`, `oxf-math` (`gate.log`, `tally.py`, `dbg/`).
- PDF samples (2026-11-23): `ial-math/look/pdf/`.

### Biology on dev, DONE 2026-11-25 (published + similar questions; production NOT touched)
| Subject (dev id) | Papers published | Similar questions |
|---|---|---|
| Edexcel Biology A AS 8BN0 (26) | 20 | 701 |
| Edexcel Biology A A-level 9BN0 (27) | 27 | 1,065 |
| Edexcel Biology B AS 8BI0 (28) | 20 | 711 |
| Edexcel Biology B A-level 9BI0 (29) | 24 | 977 |
| IAL Biology YBI11 (30) | 120 | 3,822 |
- 9BN0_s19_03 (scanned QP) PUBLISHED 2026-11-26 with hand boxes for all 33 parts (`boxes-9BN0_s19_03.json`, MS 7*(b) in
  `boxes-ms-...`). `math/cover-num-nocont.txt` lists pages whose first line is NOT a "Question n continued" heading.
- **Skipped:** YBI11_w25_U4: the "Oct 2025 U4 MS" in the zip is the June 2025 MS. Need the right file from the owner.
- **Check by a person:** `bio/review-notes.txt` (about 90 mark-scheme doubts noted by the readers).
- Cutter changes (uncommitted, in `question-crops.service.ts`): next question only after "Total for Question N",
  letters past (h) to (n), two-digit numbers split in pieces, MS header without "Mark", MS levels grid guard.
  `paper-checks.ts`: "7(i)" after 7(h) is the letter i. Safety check on 60 published papers: unchanged.
- Work folder: `D:/paper-analyzer-work/bio` (`bio-gate.sh`, `gate.log`, `dbcheck.mjs`, `pdfcheck.mjs`, PDFs in `look/pdf/`).
- PDF check (QA B) done 2026-11-25: one question, topic set of 34 questions (120 pages), mixed boards, typed: all OK.

### AQA / Oxford AQA Biology on dev, DONE 2026-11-26 (published + similar questions; production NOT touched)
| Subject (dev id) | Papers published | Questions (all have similar lists) |
|---|---|---|
| AQA Biology AS 7401 (31) | 20 | 684 |
| AQA Biology A-level 7402 (32) | 27 | 916 |
| Oxford AQA Biology 9610 (33) | 62 | 2,046 |
- All 109 papers passed `bio/bio2-gate.sh` (log `bio/gate2.log`). Not in the list: 9610_j19_1 (QP file is 0 bytes; need the real file).
- Hand boxes (box files in claude-extractions): 7402_s23_3 MS 4(a)-7 (p11 table of numbers 4-7 fooled the cutter);
  Paper 3s: essay guidance pages dropped from the part before the essay, level grid page moved to the essay part;
  2014 specimens: Q1 stem added to 1(a), blank back page dropped; 9610_s19_1 / s23_3 landscape MS widened.
- Oxford Unit 5: QWC marks folded into 6(c). Teacher doubts: `bio/review-notes-aqa.txt`.
- Cutter (uncommitted, built into dist): MS rows past the paper's last question ignored (maxQ); essay with no letter uses the whole question.
- Bulk publish: start the API with `SKIP_SIMILAR_ON_PUBLISH=1` (a plain `npm start` API hangs rebuilding similar questions after each publish).
- PDF check (QA B) done: one question set, topic of 33 questions (150 pages), mixed boards paper + typed: OK (`bio/look/pdf/aqa-bio-*`).

### Biology release + pictures (2026-11-26 / 2026-11-30), NOT on production yet
- Release: `D:/paper-analyzer-work/paper-analyzer-dist-20261126.zip` (folder `release-20261126`). Changed vs 20261123b:
  only `api/dist/papers/paper-checks.js` and `api/dist/processing/question-crops.service.js` (web identical).
- Pictures: `D:/paper-analyzer-upload-bio/papers` = 320 Biology paper folders, 41,019 crop files (2.4 GB), only the files
  the dev DB points to (file_path + MS head pictures). Upload with WinSCP (Remote, "New and updated", Delete UNticked).
- Biology on dev is 320 papers (not 339 as said once).

### PDF download changes + release 20261130 (NOT deployed yet)
- Download PDF box: "Similar questions: Without / With similar" (up to 5 similar after each picked question, numbered 1.1-1.5,
  "Similar to Question 1" on the source line, never a question twice; `web/src/lib/similar-plan.ts`, print page `&similar=5`).
- Answers: No answers / Q & A (answer under each question, `answers=inline`) / At the end / Separate sheet.
- Separate sheet fixed: the browser blocked the 2nd automatic download; now the answer file gets a "Download answers" button.
- Release `D:/paper-analyzer-work/paper-analyzer-dist-20261130.zip` (folder `release-20261130`): Biology cutter + the above.
  It replaces 20261126 (not deployed). Pictures for Biology: `D:/paper-analyzer-upload-bio/papers`.

### Biology on PRODUCTION (2026-11-30, with the user's yes)
- Backup first: `D:/paper-analyzer-work/remote-backup-20261130` (226 MB). Copied with `chem/tools/copy-subjects-to-prod.mjs`
  CODES=8BN0,9BN0,8BI0,9BI0,YBI11,7401,7402,9610: 8 new subjects, 320 papers, 10,922 questions (all with similar lists),
  30,342 picture rows. Production now has 1,352 papers (same as dev). Pictures uploaded by the user with WinSCP.
- Still to do: deploy the release (now `paper-analyzer-dist-20261208.zip`, which includes 20261130 and 20261207), then check the live
  site with real PDFs.

### Filters, parts and AQA numbers + release 20261207 (NOT deployed yet)
- Filter panel: "Paper (Unit / Module)" first moved after "Year group / Grade" (in release 20261207), then on 2026-12-08
  after "Subject" (in release 20261208).
- Parts not in the filter: Add to PDF / Select all remember them (`pa.selectionOther`; `/bank/ids` returns `other`).
  Download box "Parts not in your filter": All parts (printed faded + "(a) · Not in your filter" tag; `&other=` / job
  `other`) or Only filtered parts (left out; a part alone loses the question's opening lines that belong to (a)).
- AQA / Oxford AQA now use OUR numbers: the print page finds the paper's number boxes in each picture (canvas scan of the
  column 0.072-0.165 of the page, box = full-height left border) and redraws "0 1 . 1" on a white patch; AQA Maths plain
  number too; mark scheme "03.5" found in the table's first column -> "01.5". Text inside pictures ("In Questions 04.2")
  can't change. `worksheetScansDone()` is awaited before `__printReady`.
- Safety number "Q1" in the left margin of every Original-paper question page: question pages' left margin 10mm -> 3mm
  (pdf.service + @page), `.ws-doc` padding-left 7mm, frame/strip/note moved +7mm (content stays where it was).
- Release `D:/paper-analyzer-work/paper-analyzer-dist-20261208.zip` (folder `release-20261208`, live site should load
  `index-Botu6d9D.js`): same as 20261207 + Paper filter after Subject; it replaces 20261207 (API identical).
- Older: `paper-analyzer-dist-20261207.zip` (folder `release-20261207`, would load
  `index-tdhyDXUO.js`): everything in 20261130 + the above. It replaces 20261130.

### Syllabus PDFs, index check and missing papers (2026-12-21, nothing in the repo or DB changed)
- `D:/Board syllabus PDFs`: 24 official syllabus PDFs (27 subjects) plus 24 short copies in `Index pages only/`.
- Index compared by name with the official syllabus: Physics (all boards), Edexcel Chemistry and KS3 Physics are
  wrong; Biology, Maths and the other Chemistry are right at main-topic level. Details: HANDOVER.md section 5.
  NOT fixed yet: wait for the owner's yes (dev DB only, move questions to the new topics too).
- Coverage file `D:/paper-analyzer-work/coverage/paper coverage excel.xlsx`, sheet "Not in system": 206 papers.
  - 125 downloaded to `D:/Papers not in system` (267 PDFs: 125 QP, 127 MS, 15 inserts); NOT imported.
    By year: 2019 26, 2020 25, 2021 9, 2022 4, 2023 1, 2024 4, 2025 56.
  - 81 need a login: 48 Oxford AQA, 33 Edexcel IAL (2026: 71, 2019: 4, 2018: 5, 2024: 1).
  - Links for all of them: `D:/Papers not in system/Paper download links.xlsx`.

### Client changes 2026-12-24 (dev only, NOT committed, NOT released)
- Download box, 3rd format **"Original (no answer space)"** (`style=compact`): the print page scans each question picture
  (`scanSpace` in worksheet.tsx) and leaves out blank rows and ruled / dotted writing lines (runs over 8 mm, 3 mm kept;
  a run with one line keeps it). Crossed-out "DO NOT WRITE ON THIS PAGE" pages are left out whole. Our "Question n
  continued" heading is hidden there. Test: 21 parts 17 pages -> 9 pages.
- **Similar questions print WHOLE**: `/bank/entries` with `whole: true` returns every part of the similar questions;
  parts that are not similar print faded with "(c) · Not the similar part" (`similar-plan.ts` notSimilar).
- **Question types Written / Practical / MCQ**: Practical = every part of a practical paper, by the paper's name, AND
  every part whose topic starts with "Practical" (e.g. AQA AS "Practical work in physics", from normal papers; added
  after the client saw those questions vanish under Practical). Counts now: Written 9,435, Practical 1,182, MCQ 6,398.
  Paper rule:
  (`PRACTICAL` in bank-search.service.ts and `web/src/lib/question-type.ts`, keep both lists the same). Filter counts on
  dev: Written 9,455, Practical 991, MCQ 6,398 questions. Sort by type: Written, Practical, MCQ. PDFs come in sections
  "Section 1: Written questions" / "2: Practical" / "3: MCQ" when the selection has more than one type.
- Fixed (also in the normal Original paper): AQA number scan took a graph key's single square for a number box and drew
  "0 3" over it (9610_s23_1 Q3). A label must now be at least 1.6 × as wide as tall.
- Test PDFs: `D:/paper-analyzer-work/pdfqa/20261224/`.
- AS / A Level split for IAL and Oxford AQA: answered only (by unit; client wants the names "AS" and "A Level"). Not built.

### Other subjects
- Earlier boards and subjects are covered in [history/](history/): Physics, KS3, Maths, the Chemistry boards, and AQA / Oxford AQA.
- Check the real counts with the status script before relying on those notes.

## Production (2026-11-23)
- Backup first: `D:/paper-analyzer-work/remote-backup-20261123`. Copied with `chem/tools/copy-subjects-to-prod.mjs`:
  8MA0, 9MA0 (old empty shell replaced), 7356, 7357, 9660 as new subjects; YMA01 REPLACED with the dev version
  (new mode `REPLACE_SUBJECT=YMA01`: old 21 M1 papers / 22 topics removed, 229 papers / 16 units / 331 topics added).
- Pictures: `D:/paper-analyzer-upload-maths/papers` (385 Maths folders); the owner uploads with WinSCP.
- Releases made: `paper-analyzer-dist-20261123.zip` (today's GitLab commit) and `paper-analyzer-dist-20261123b.zip`
  (+ background PDF jobs from `claude/change.txt`, + worksheet edge-trim fix). The **b** one is DEPLOYED (user, by 2026-11-26).

## Open items
- Owner: re-upload 2 Edexcel Maths folders; send the 2 correct IAL mark schemes.
- Code findings from an earlier review are still not fixed:
  - offline mode can delete a paper before the AI fails;
  - crop text passes should be best-effort;
  - browse page clears the selection on automatic course reset.
- The admin papers page should be grouped by Subject → Board → Level (not built).
- Uncommitted code (2026-11-23), built into `api/dist` (the dev API runs it, started with `SKIP_SIMILAR_ON_PUBLISH=1`):
  - `question-crops.service.ts`: AQA / Oxford AQA maths cutter (QP + MS); old Oxford "Q1 | Solution | Mark | Total"
    header; MS hand-box snap never snaps onto a "rule" that runs through text (yellow highlights);
  - `worksheet.tsx`: an identical question crop shared by several parts prints once (like the MS crops).
  - MS label white-out never reaches above the crop's own top (the "O7" fix).
  - `api/dist-aqa` is a leftover build of the same code. It shows in `git status` because `.gitignore` has `dist/` only.
    Never commit it; it can be deleted (aqa-gate.sh falls back to `dist` when it is gone).

## First things in a new session
1. Do not assume background jobs are running. Check for node processes and the gate lock (`ial-math/.gate-lock`).
2. Check the API at `http://localhost:4100/api/health` and that the dev DB answers.
3. Count the real state (extractions on disk, last `GATE` line per paper in `gate.log`) and tell the owner before continuing.
