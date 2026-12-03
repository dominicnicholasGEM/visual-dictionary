# Notes for Claude

## Start here
Read `docs/project-context.md` first. It explains the larger project this repo belongs to, the decisions made so far, the open questions and the next steps.

## Change log
After every change you make to this repo, add an entry at the top of CHANGELOG.md with:
- Date and branch
- What changed and why (1–3 lines, plain language)
- Files affected
Include the CHANGELOG.md update in the same commit as the change.

## Project basics
- This repo is a fork of `amaliallgem/visual-dictionary` (git remote `upstream`), pushed to `dominicnicholasGEM/visual-dictionary` (git remote `origin`, live at https://dominicnicholasgem.github.io/visual-dictionary/), extended with component types (`parent_type` in taxonomy.csv) and extra example fields. Keep changes easy to offer back upstream.
- Static site in `site/` (no build step). Data lives in the CSVs in `data/`; run `python3 scripts/build.py` after editing them to validate and regenerate `site/data/catalog.json`.
- Preview locally: `python3 -m http.server 8765 --directory site`.
- Approved example submissions are committed to `main` by GitHub Actions, so `git pull` before making changes.
