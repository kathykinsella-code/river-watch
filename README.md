# River Watch

Decision support for a (fictional) flood response team serving eight Irish towns. Live page: https://kathykinsella-code.github.io/river-watch/

**AI can make mistakes; a person makes the final decision.**

## How it works
- `index.html`: the page. Every time you ask a question, it fetches the team Google Sheet (CSV), the Open-Meteo Flood API river discharge forecast (GloFAS) and the Met Éireann warnings JSON.
- `engine.js`: applies The Flood Plan (levels, warnings, rehearsal values, notes, barrier sets, crew ranking) in code.
- The AI (Anthropic Claude, using your own key pasted into Settings and stored only in your browser) receives the computed plan and explains it. For what-if questions it calls a `what_if` tool, which re-runs the code.
- `history_summary.json` / `.csv`: P95/P99 thresholds (1 Jan 2016 to 31 Dec 2025) and winter high-flow event counts (2016/17 to 2024/25), computed once by `build_history.py`.

No API key is stored in this repository.

## Data
- River flow: Open-Meteo Flood API (GloFAS v4, Copernicus EMS), CC BY 4.0
- Weather warnings: Met Éireann (met.ie), open data
