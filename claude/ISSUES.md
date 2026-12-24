# Problems we already hit: do not repeat them

Every item below really happened on this project. Problems that show in the **PDF output** (missing question,
double numbers, cut text, ...) are in [QA.txt](QA.txt). This file covers everything else.
Add a line here whenever you find a new one.

## 1. Machine and tools
- **Drive C: full.** Chrome downloads failed and builds broke. Keep all work, temp files, logs and builds on D:.
- **8 GB memory.** Running too many Claude helpers or gates made Claude Code stop background jobs.
  Run at most 6 helpers at once, and keep 1.2 GB free (the gates wait for it).
  After a "low memory" stop, check whether the child processes still run, then finish the remaining items.
  Never skip them.
- **`nest build` ran out of memory.** Build with `npx tsc -p tsconfig.build.json` instead.
- **Global npm 10.2.x is broken** (`reading 'edgesOut'`). Use the npm bundled with Node (see HANDOVER §3).
- **`onnxruntime-node` crashed** (it needs the VC++ runtime). The similar-questions model uses `onnxruntime-web`.
  Do not switch back.
- **Extra build folders** (`api/dist-test`, `api/dist-aqa`) were left in the repo and showed in git. Delete them
  right after use.
- **Plain `npm start` API hangs on bulk publish** (it rebuilds similar questions after every paper). Start it with
  `SKIP_SIMILAR_ON_PUBLISH=1`, then run `refresh-subjects.mjs` once per subject.
- **Dev DB network drops** (many times on 2026-11-21). Gates and imports retry up to 5 times. Never treat
  "imported" as done without checking the DB.
- `python3` is not available on the old laptop. Python 3.12 (`AppData/Local/Programs/Python/Python312`) has pymupdf,
  and Python 3.14 has openpyxl. MS Excel is not installed, so formulas in Excel files are not recalculated.

- **Chrome PDF printing fails when C: is full** ("Printing failed", 2026-12-24). Start the dev API with
  `TEMP` and `TMP` set to `D:\paper-analyzer-work\tmp` so Chrome's temporary profile goes to D:.

## 2. Money, safety and production
- **The question-crops CLI quietly used the paid AI key** when the text method failed, and spent all the API credit
  (2026-10-13). Always run app tools with `PAPER_ANALYZER_OFFLINE=1`, and ask before anything that may call an AI
  provider. Paper reading is done by Claude Code helpers (subscription).
- **Production was changed after an unclear "do that"** (board merge, 2026-10-30). Production DB writes need the
  owner's clear yes for **that** change, a fresh backup, and a dry run first.
- **`.env` was edited without asking** (2026-10-07). Explain the plan and wait for a yes before changing files,
  `.env`, the DB or servers.
- **A test import overwrote live crops** (8MA0_s22_21, 9MA0_s23_31). Their pictures then had to be uploaded again.
  Never test-import into a slug that is already published; use a copy.
- **Old offline-mode code can delete a paper** before the AI fails (not fixed yet, see SESSION_NOTES).
- WinSCP upload: **"Delete files" must be unticked**, or the server loses pictures that are not on the laptop.

## 3. Source files (check before reading or importing)
- A mark scheme that is really another paper's: Jan 2022 IAL FP1 (was the FP3 MS), Jan 2026 IAL M2A
  (an Oct 2025 MS), YBI11_w25_U4 (the June 2025 MS). Check unit, series and version on both covers.
- A mark scheme that is a copy of the question paper (same MD5), for example 9620_s19_5.
- A 0-byte question paper (9610_j19_1).
- "Pre-Standardisation" draft mark schemes (Oxford Maths June 2025). The owner said keep them for now.
- **Pearson returns HTTP 200 for files that do not exist.** Check that the file starts with `%PDF`.
- Pearson Oct/Nov 2020 papers have May/June 2020 on the cover; that is how Pearson labels them. Newer IAL Maths
  covers have no exam date. Take the session from the file list, not from the cover.
- Pearson `/secure/` links and Oxford AQA past papers ("Locked resource") need a teacher or school login.
- The coverage file uses some **old IAL unit names** (for example "Physics at Work"). Use the current
  specification names.
- Scanned or font-garbled papers have no usable text: they need hand boxes and `cover-num.py`
  (listed in `unreadable.txt`).
- Never invent answers. If a mark scheme is missing or wrong, skip the paper, put it on the open list, and ask
  the owner for the right file.

## 4. Topics (the index)
- **Our index was wrong for several subjects** (client feedback, December 2026). The Physics topic lists were taken
  from textbook chapters (25-27 topics) instead of the official 13 sections, and Edexcel Chemistry missed topics
  and used other names. Details: HANDOVER §5.
  **Rule:** build every topic list from the official syllabus PDF (`D:/Board syllabus PDFs`), use the syllabus
  numbers and words, and keep AS topics separate from A Level topics.
- **Check the syllabus version.** The first Oxford AQA Biology PDF found was v4.2 (2019); the current one is
  v5.1 (2025). Use the board's own site, not a copy on another site.
- **Subtopic names were cut off** during setup. `rename-subtopics.py` fixes the file, the DB and the JSONs together.
- The topic tree and the questions' topics must change together. Changing the tree alone leaves questions
  without topics.

## 5. Checking and reporting
- **Counts said from memory were wrong** ("339 Biology papers"; the real number was 320). Always count from the
  DB or the files before telling the owner.
- "GATE OK" is not enough: always look at real PDFs (QA.txt part B).
- Production deploy: check that the live site loads the new `index-*.js` file name. Otherwise the old build
  is still running.
- Every new PDF problem type goes into QA.txt part A, with a check and a fix.
