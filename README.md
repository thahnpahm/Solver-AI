<p align="left">
  <img src="./public/logo-wordmark.svg" alt="SolverAI Logo" height="56" />
</p>

# SolverAI

**Zero-Token Local LP / MILP Optimization Workbench & Excel Solver Assistant**

Live Demo (GitHub Pages): **https://thahnpahm.github.io/Solver-AI/**

---

## Key Features

- **Neuro-Symbolic AI LLM (BYOK — Solve Any Problem Outside the Database):**
  - Supports **Google Gemini** (including direct Vision image reading), **Groq**, **OpenRouter**, **OpenAI**, and **Ollama** (100% local), configured safely in browser `localStorage` via the **AI LLM** modal.
  - The LLM formulates arbitrary word problems, Excel/CSV tables, or pasted screenshots into strict LP/MILP JSON, and the local `solveMILP()` engine computes the exact proven mathematical optimum with zero arithmetic hallucination.
- **100% Client-Side Optimization (`0` API Token Cost for Known Models):** Pure TypeScript **Two-Phase Simplex LP + Branch-and-Bound MILP** engine (`src/engine/milpSolver.ts`) running directly in the browser in milliseconds.
- **Multimodal Quick Solve (Text · Voice · File · Image OCR):**
  - Natural language Vietnamese/English problem parser (`src/engine/agentNlp.ts`) for workforce scheduling, loans, coin change, knapsack/project selection, and textbook lookups.
  - Web Speech API voice dictation, `.xlsx` / `.xls` / `.csv` / `.txt` table ingestion, and client-side Tesseract.js OCR for pasted problem screenshots (`Ctrl+V`).
  - Manual interactive LP/MILP table builder.
- **39/39 Verified Textbook Models (Winston 7e, Chapters 68–71):**
  - **Chapter 68:** Workforce Scheduling (7 models)
  - **Chapter 69:** Transportation & Distribution (8 models)
  - **Chapter 70:** Capital Budgeting & Binary/Integer Programming (13 models)
  - **Chapter 71:** Financial Planning — Loans, Mortgages, Retirement, Cash-Flow Matching (11 models)
  - All 39 models independently verified against Python `scipy.optimize.milp` (`scripts/verify_ch68_69.py`, `scripts/verify_ch70_71.py`).
- **Clean Excel Workflows:**
  - **Practice Template (`.xlsx`):** Pre-populated input data & RHS limits with blank Objective/LHS formula cells for practicing Excel Solver manually.
  - **Full Solution (`.xlsx`), CSV, and Clipboard Table Copy:** Clean 2-sheet workbooks (`Model` + `Solver_Guide`) with live `SUM` / `COUNTIF` / `Slack` formulas. Ready-made workbooks are included in [`excel_solutions/`](./excel_solutions/).

## Local Development

```bash
npm install
npm run dev
npm run build
```

## Verification Scripts

```bash
python scripts/verify_ch68_69.py
python scripts/verify_ch70_71.py
```
