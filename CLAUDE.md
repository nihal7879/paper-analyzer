# Paper Analyzer: read before working

1. Read `claude/HANDOVER.md`, then `claude/RULES.md`, `claude/ISSUES.md` and `claude/SESSION_NOTES.md`.
2. Follow `claude/QA.txt` before any publish, picture upload or deploy.
3. Key rules (full list in RULES.md):
   - Explain the plan and wait for a yes before changing files, `.env`, the database or servers.
   - Never write to the production DB (195.250.20.169) without the owner's yes for that change.
   - Secrets only in `.env`; never print them. Use Claude Code helpers, not the paid AI key
     (`PAPER_ANALYZER_OFFLINE=1` for app tools).
   - All data and work on drive D: (`D:/paper-analyzer-storage`, `D:/paper-analyzer-work`). Never write to C:.
   - Topic lists come from the official syllabus (`D:/Board syllabus PDFs`).
4. When you find a new problem, add it to `claude/ISSUES.md` (or `claude/QA.txt` for PDF problems).
   When work finishes, update `claude/SESSION_NOTES.md`.
