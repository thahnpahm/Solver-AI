import * as XLSX from 'xlsx';
import type { ProblemSpec, SolutionResult } from '../types.ts';

const xlsxLib: typeof XLSX =
  (XLSX as unknown as { default?: typeof XLSX }).default ?? XLSX;

function colLetter(colIdx0: number): string {
  let n = colIdx0 + 1;
  let str = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    str = String.fromCharCode(65 + rem) + str;
    n = Math.floor((n - 1) / 26);
  }
  return str;
}

function sanitizeSheetCell(val: unknown): string | number | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : null;
  }
  if (typeof val === 'boolean') {
    return val ? 1 : 0;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed === '') return null;
    const cleanedCurrency = trimmed.replace(/^\$/, '').replace(/,/g, '');
    if (/^-?\d+(\.\d+)?$/.test(cleanedCurrency) && !/^0\d+$/.test(cleanedCurrency)) {
      const parsed = Number(cleanedCurrency);
      if (Number.isFinite(parsed)) return parsed;
    }
    return trimmed;
  }
  return String(val);
}

/**
 * Builds a clean, Winston-style 2-sheet Excel workbook (`Model` + `Solver_Guide`)
 * with live Excel formulas (`SUM`, `COUNTIF`, row/column `SUM`, and `Slack`)
 * and zero cluttered banners so users can directly inspect or run Solver.
 */
export function buildProblemWorkbook(
  problem: ProblemSpec,
  tables: Record<string, number[][]>,
  scalars: Record<string, number>,
  solution: SolutionResult
): XLSX.WorkBook {
  const wb = xlsxLib.utils.book_new();
  const rows: Array<Array<string | number | null>> = [];
  const formulaCells: Array<{ r: number; c: number; f: string; v: number }> = [];
  const merges: XLSX.Range[] = [];

  // 1. Clean Winston-style Header (Rows 1-3)
  rows.push([`${problem.code} – ${problem.titleVi}`]);
  rows.push([problem.summaryVi]);
  merges.push({ s: { r: 1, c: 0 }, e: { r: 1, c: 6 } });
  rows.push(['Changing cells (Solver)', 'Formula / SUMPRODUCT', 'Objective', 'Reference']);
  rows.push([]);

  // 2. Objective Summary Row
  const g = problem.excelGuide;
  rows.push([
    solution.objectiveLabel || 'Objective',
    solution.objectiveValue !== null ? solution.objectiveValue : solution.formattedObjective,
    solution.formattedObjective,
    g.objective === 'ValueOf'
      ? `Value Of ${g.targetValue ?? ''}`
      : `${g.objective} (${g.solverMethod})`,
  ]);
  rows.push([]);

  // 3. Changing Cells / Decision Variables
  if (solution.variables.length > 0) {
    if (solution.variables.length <= 12) {
      // Compact horizontal Winston layout
      rows.push(['Variable', ...solution.variables.map((v) => v.name), 'Total']);
      const valRowIdx0 = rows.length;
      const valRow1 = valRowIdx0 + 1;
      const varSum = solution.variables.reduce((acc, v) => acc + v.value, 0);
      rows.push(['Changing cells', ...solution.variables.map((v) => v.value), varSum]);
      const lastVarCol = colLetter(solution.variables.length);
      formulaCells.push({
        r: valRowIdx0,
        c: solution.variables.length + 1,
        f: `SUM(B${valRow1}:${lastVarCol}${valRow1})`,
        v: varSum,
      });
    } else {
      // Clean vertical table for 20-36+ variable models
      rows.push(['Changing cells (Variable)', 'Optimal Value', 'Display', 'Group']);
      const varStartRow1 = rows.length + 1;
      let varSum = 0;
      let nonZeroCount = 0;
      for (const v of solution.variables) {
        rows.push([v.name, v.value, v.formatted, v.group ?? '']);
        varSum += v.value;
        if (Math.abs(v.value) > 1e-6) nonZeroCount++;
      }
      const varEndRow1 = rows.length;
      const sumRowIdx0 = rows.length;
      rows.push(['Total (SUM)', varSum, null, null]);
      formulaCells.push({
        r: sumRowIdx0,
        c: 1,
        f: `SUM(B${varStartRow1}:B${varEndRow1})`,
        v: varSum,
      });
      const cntRowIdx0 = rows.length;
      rows.push(['Selected > 0 (COUNTIF)', nonZeroCount, null, null]);
      formulaCells.push({
        r: cntRowIdx0,
        c: 1,
        f: `COUNTIF(B${varStartRow1}:B${varEndRow1},">0.0001")`,
        v: nonZeroCount,
      });
    }
    rows.push([]);
  }

  // 4. Matrix Result (with AutoSum Row & Column SUM formulas)
  if (solution.matrixResult && solution.matrixResult.values.length > 0) {
    const mr = solution.matrixResult;
    const nR = mr.values.length;
    const nC = mr.values[0]?.length ?? 0;

    rows.push([mr.title, ...mr.colLabels, 'Total']);
    const matFirstRow1 = rows.length + 1;
    const firstColLet = colLetter(1);
    const lastColLet = colLetter(Math.max(1, nC));

    for (let i = 0; i < nR; i++) {
      const rIdx0 = rows.length;
      const excelRow1 = rIdx0 + 1;
      const rowVals = mr.values[i] ?? [];
      const rSum = rowVals.reduce((acc, x) => acc + (Number.isFinite(x) ? x : 0), 0);
      rows.push([mr.rowLabels[i] ?? `R${i + 1}`, ...rowVals, rSum]);
      if (nC > 0) {
        formulaCells.push({
          r: rIdx0,
          c: nC + 1,
          f: `SUM(${firstColLet}${excelRow1}:${lastColLet}${excelRow1})`,
          v: rSum,
        });
      }
    }

    const matLastRow1 = rows.length;
    if (nC > 0) {
      const colSumRowIdx0 = rows.length;
      const colTotals: number[] = [];
      let grandTotal = 0;
      for (let j = 0; j < nC; j++) {
        let cSum = 0;
        for (let i = 0; i < nR; i++) {
          cSum += mr.values[i]?.[j] ?? 0;
        }
        colTotals.push(cSum);
        grandTotal += cSum;
      }
      rows.push(['Total', ...colTotals, grandTotal]);

      for (let j = 0; j < nC; j++) {
        const cLet = colLetter(j + 1);
        formulaCells.push({
          r: colSumRowIdx0,
          c: j + 1,
          f: `SUM(${cLet}${matFirstRow1}:${cLet}${matLastRow1})`,
          v: colTotals[j],
        });
      }
      const totalColLet = colLetter(nC + 1);
      formulaCells.push({
        r: colSumRowIdx0,
        c: nC + 1,
        f: `SUM(${totalColLet}${matFirstRow1}:${totalColLet}${matLastRow1})`,
        v: grandTotal,
      });
    }
    rows.push([]);
  }

  // 5. Constraints (Used/LHS | Sense | Limit/RHS | Slack Formula)
  if (solution.constraintChecks.length > 0) {
    rows.push(['Constraint', 'Used / LHS', 'Sense', 'Available / RHS', 'Slack', 'Status']);
    for (const chk of solution.constraintChecks) {
      const rIdx0 = rows.length;
      const excelRow1 = rIdx0 + 1;
      rows.push([
        chk.name,
        chk.lhs,
        chk.sense,
        chk.rhs,
        chk.slack,
        chk.satisfied ? 'OK' : 'Violated',
      ]);
      const slackFormula =
        chk.sense === '<='
          ? `D${excelRow1}-B${excelRow1}`
          : chk.sense === '>='
            ? `B${excelRow1}-D${excelRow1}`
            : `ABS(D${excelRow1}-B${excelRow1})`;
      formulaCells.push({
        r: rIdx0,
        c: 4,
        f: slackFormula,
        v: chk.slack,
      });
    }
    rows.push([]);
  }

  // 6. Input Parameters (Scalars & Data Tables)
  if (problem.scalars.length > 0) {
    rows.push(['Parameter', 'Value', 'Unit']);
    for (const s of problem.scalars) {
      const val = scalars[s.key] !== undefined ? scalars[s.key] : s.value;
      rows.push([s.label, val, s.unit ?? '']);
    }
    rows.push([]);
  }

  for (const tbl of problem.tables) {
    const mat = tables[tbl.key] ?? tbl.values;
    rows.push([tbl.label, ...tbl.colLabels]);
    for (let i = 0; i < mat.length; i++) {
      rows.push([tbl.rowLabels[i] ?? `Row ${i + 1}`, ...(mat[i] ?? [])]);
    }
    rows.push([]);
  }

  // 7. Period Schedule (when present)
  if (solution.scheduleTable && solution.scheduleTable.rows.length > 0) {
    const st = solution.scheduleTable;
    rows.push([st.title]);
    rows.push([...st.headers]);
    for (const sRow of st.rows) {
      rows.push([...sRow]);
    }
  }

  const wsMain = xlsxLib.utils.aoa_to_sheet(rows);
  for (const fc of formulaCells) {
    const addr = xlsxLib.utils.encode_cell({ r: fc.r, c: fc.c });
    wsMain[addr] = { t: 'n', f: fc.f, v: fc.v };
  }
  wsMain['!merges'] = merges;
  wsMain['!cols'] = [
    { wch: 30 },
    { wch: 16 },
    { wch: 16 },
    { wch: 18 },
    { wch: 16 },
    { wch: 16 },
    { wch: 16 },
    { wch: 16 },
  ];
  xlsxLib.utils.book_append_sheet(wb, wsMain, 'Model');

  // ==================== SHEET 2: Solver_Guide ====================
  const guideRows: Array<Array<string | number | null>> = [
    [`Solver Setup – ${problem.code}: ${problem.titleVi}`],
    [],
    ['Solver Field', 'Exact Setting / Formula'],
    ['Set Objective', g.targetCell],
    [
      'To',
      g.objective === 'ValueOf'
        ? `Value Of: ${g.targetValue ?? 0}`
        : g.objective,
    ],
    ['By Changing Variable Cells', g.changingCells],
    ['Solving Method', g.solverMethod],
    [],
    ['Constraints (Add in Solver)', ''],
    ...g.constraints.map((cStr, idx) => [`#${idx + 1}`, cStr]),
    [],
    ['Excel Formulas (Copy to Sheet)', ''],
    ...g.keyFormulas.map((fStr, idx) => [`fx #${idx + 1}`, fStr]),
  ];

  const wsGuide = xlsxLib.utils.aoa_to_sheet(guideRows);
  wsGuide['!cols'] = [{ wch: 28 }, { wch: 72 }];
  xlsxLib.utils.book_append_sheet(wb, wsGuide, 'Solver_Guide');

  return wb;
}

/**
 * Builds a clean blank Practice Template workbook (`Practice_Model` + `Solver_Guide`)
 * with input tables & RHS limits pre-filled, Changing Cells set to 0, and Objective / LHS
 * formula cells left blank so students can write their own Excel formulas and run Solver.
 */
export function buildPracticeTemplateWorkbook(
  problem: ProblemSpec,
  tables: Record<string, number[][]>,
  scalars: Record<string, number>,
  solution: SolutionResult
): XLSX.WorkBook {
  const wb = xlsxLib.utils.book_new();
  const rows: Array<Array<string | number | null>> = [];
  const merges: XLSX.Range[] = [];
  const g = problem.excelGuide;

  rows.push([`${problem.code} – ${problem.titleVi} (Practice Template)`]);
  rows.push([problem.summaryVi]);
  merges.push({ s: { r: 1, c: 0 }, e: { r: 1, c: 6 } });
  rows.push(['Changing cells (init 0)', 'Write SUM / SUMPRODUCT', 'Objective cell', 'Solver Ready']);
  rows.push([]);

  // Blank Objective cell for user to write formula
  rows.push([
    solution.objectiveLabel || 'Objective',
    null,
    '<- Write Objective formula here',
    g.objective === 'ValueOf' ? `Value Of ${g.targetValue ?? ''}` : `${g.objective} (${g.solverMethod})`,
  ]);
  rows.push([]);

  // Changing cells initialized to 0 (no solution values leaked)
  if (solution.variables.length > 0) {
    if (solution.variables.length <= 12) {
      rows.push(['Variable', ...solution.variables.map((v) => v.name), 'Total']);
      rows.push(['Changing cells', ...solution.variables.map(() => 0), null]);
    } else {
      rows.push(['Changing cells (Variable)', 'Decision Value (0/1 or Int)', 'Group']);
      for (const v of solution.variables) {
        rows.push([v.name, 0, v.group ?? '']);
      }
      rows.push(['Total', null, '<- Write =SUM(...)']);
    }
    rows.push([]);
  }

  // Blank Matrix grid (when problem uses a matrix)
  if (solution.matrixResult && solution.matrixResult.values.length > 0) {
    const mr = solution.matrixResult;
    const nC = mr.values[0]?.length ?? 0;
    rows.push([`${mr.title} (Changing Cells)`, ...mr.colLabels, 'Row Total (Write SUM)']);
    for (let i = 0; i < mr.values.length; i++) {
      rows.push([mr.rowLabels[i] ?? `R${i + 1}`, ...Array(nC).fill(0), null]);
    }
    rows.push(['Col Total (Write SUM)', ...Array(nC).fill(null), null]);
    rows.push([]);
  }

  // Input Scalars & Data Tables (pre-populated)
  if (problem.scalars.length > 0) {
    rows.push(['Parameter', 'Value', 'Unit']);
    for (const s of problem.scalars) {
      const val = scalars[s.key] !== undefined ? scalars[s.key] : s.value;
      rows.push([s.label, val, s.unit ?? '']);
    }
    rows.push([]);
  }

  for (const tbl of problem.tables) {
    const mat = tables[tbl.key] ?? tbl.values;
    rows.push([tbl.label, ...tbl.colLabels]);
    for (let i = 0; i < mat.length; i++) {
      rows.push([tbl.rowLabels[i] ?? `Row ${i + 1}`, ...(mat[i] ?? [])]);
    }
    rows.push([]);
  }

  // Constraints skeleton: LHS left blank for user's SUM / SUMPRODUCT formula
  if (solution.constraintChecks.length > 0) {
    rows.push(['Constraint', 'Used / LHS (Write formula)', 'Sense', 'Available / RHS']);
    for (const chk of solution.constraintChecks) {
      rows.push([chk.name, null, chk.sense, chk.rhs]);
    }
  }

  const wsModel = xlsxLib.utils.aoa_to_sheet(rows);
  wsModel['!merges'] = merges;
  wsModel['!cols'] = [
    { wch: 30 },
    { wch: 24 },
    { wch: 26 },
    { wch: 18 },
    { wch: 16 },
    { wch: 16 },
    { wch: 16 },
  ];
  xlsxLib.utils.book_append_sheet(wb, wsModel, 'Practice_Model');

  // Sheet 2: Solver Guide
  const guideRows: Array<Array<string | number | null>> = [
    [`Solver Setup – ${problem.code}: ${problem.titleVi}`],
    [],
    ['Solver Field', 'Exact Setting / Formula'],
    ['Set Objective', g.targetCell],
    ['To', g.objective === 'ValueOf' ? `Value Of: ${g.targetValue ?? 0}` : g.objective],
    ['By Changing Variable Cells', g.changingCells],
    ['Solving Method', g.solverMethod],
    [],
    ['Constraints (Add in Solver)', ''],
    ...g.constraints.map((cStr, idx) => [`#${idx + 1}`, cStr]),
    [],
    ['Excel Formulas (Write on Practice_Model)', ''],
    ...g.keyFormulas.map((fStr, idx) => [`fx #${idx + 1}`, fStr]),
  ];
  const wsGuide = xlsxLib.utils.aoa_to_sheet(guideRows);
  wsGuide['!cols'] = [{ wch: 28 }, { wch: 72 }];
  xlsxLib.utils.book_append_sheet(wb, wsGuide, 'Solver_Guide');

  return wb;
}

export interface BatchExportItem {
  problem: ProblemSpec;
  tables: Record<string, number[][]>;
  scalars: Record<string, number>;
  solution: SolutionResult;
}

function makeUniqueSheetName(raw: string, used: Set<string>): string {
  const cleaned = raw
    .replace(/[:\\/?*[\]]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
  const base = cleaned || 'Sheet';
  let candidate = base.slice(0, 31);
  if (!used.has(candidate)) {
    used.add(candidate);
    return candidate;
  }
  let suffixNum = 2;
  while (true) {
    const suffix = `_${suffixNum}`;
    const trimmed = base.slice(0, 31 - suffix.length) + suffix;
    if (!used.has(trimmed)) {
      used.add(trimmed);
      return trimmed;
    }
    suffixNum++;
  }
}

function triggerWorkbookDownload(wb: XLSX.WorkBook, fileName: string): void {
  if (typeof document !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
    const wbArray = xlsxLib.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
    const blob = new Blob([wbArray], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    return;
  }

  xlsxLib.writeFile(wb, fileName);
}

export function buildBatchWorkbook(
  title: string,
  items: BatchExportItem[],
  mode: 'solution' | 'template' = 'solution'
): XLSX.WorkBook {
  const wb = xlsxLib.utils.book_new();
  const usedSheetNames = new Set<string>(['Summary']);

  const optimalCount = items.filter((it) => it.solution.status === 'optimal').length;
  const allOkCount = items.filter(
    (it) =>
      it.solution.constraintChecks.length === 0 ||
      it.solution.constraintChecks.every((c) => c.satisfied)
  ).length;

  const sheetPlans = items.map((it) => {
    const rawName = `${it.problem.code}_${it.problem.id}`;
    const sheetName = makeUniqueSheetName(rawName, usedSheetNames);
    return { item: it, sheetName };
  });

  const summaryRows: Array<Array<string | number | null>> = [
    [title],
    [
      mode === 'template'
        ? 'Blank Practice Workbook (Changing cells = 0, write Excel Solver formulas)'
        : 'Combined Optimal Solutions Workbook (Verified Local MILP Engine)',
    ],
    ['Total Models', items.length, 'Optimal', optimalCount, 'All Constraints OK', allOkCount],
    [],
    [
      'Code',
      'Chapter',
      'Problem',
      'Sheet',
      'Status',
      'Objective',
      mode === 'template' ? 'Optimal Value (Fill via Solver)' : 'Optimal Value',
      'Constraints',
      'Target Cell',
      'Changing Cells',
      'Method',
    ],
  ];

  for (const { item, sheetName } of sheetPlans) {
    const { problem, solution } = item;
    const okCons = solution.constraintChecks.filter((c) => c.satisfied).length;
    const totalCons = solution.constraintChecks.length;
    const g = problem.excelGuide;

    summaryRows.push([
      problem.code,
      problem.chapter,
      problem.titleVi,
      sheetName,
      solution.status.toUpperCase(),
      solution.objectiveLabel || 'Objective',
      mode === 'template' ? null : solution.formattedObjective,
      totalCons > 0 ? `${okCons}/${totalCons} OK` : 'OK',
      g.targetCell,
      g.changingCells,
      g.solverMethod,
    ]);
  }

  const wsSummary = xlsxLib.utils.aoa_to_sheet(summaryRows);
  wsSummary['!cols'] = [
    { wch: 12 },
    { wch: 9 },
    { wch: 36 },
    { wch: 20 },
    { wch: 10 },
    { wch: 28 },
    { wch: 22 },
    { wch: 14 },
    { wch: 14 },
    { wch: 18 },
    { wch: 14 },
  ];
  xlsxLib.utils.book_append_sheet(wb, wsSummary, 'Summary');

  for (const { item, sheetName } of sheetPlans) {
    const singleWb =
      mode === 'template'
        ? buildPracticeTemplateWorkbook(item.problem, item.tables, item.scalars, item.solution)
        : buildProblemWorkbook(item.problem, item.tables, item.scalars, item.solution);
    const firstSheetKey = mode === 'template' ? 'Practice_Model' : 'Model';
    const ws = singleWb.Sheets[firstSheetKey] ?? singleWb.Sheets[singleWb.SheetNames[0]];
    if (ws) {
      xlsxLib.utils.book_append_sheet(wb, ws, sheetName);
    }
  }

  return wb;
}

export function exportBatchWorkbookToExcel(
  fileName: string,
  title: string,
  items: BatchExportItem[],
  mode: 'solution' | 'template' = 'solution'
): void {
  const wb = buildBatchWorkbook(title, items, mode);
  triggerWorkbookDownload(wb, fileName);
}

export function exportPracticeTemplateToExcel(
  problem: ProblemSpec,
  tables: Record<string, number[][]>,
  scalars: Record<string, number>,
  solution: SolutionResult
): void {
  const wb = buildPracticeTemplateWorkbook(problem, tables, scalars, solution);
  triggerWorkbookDownload(wb, `${problem.id}_template.xlsx`);
}

/**
 * Exports the solved problem into a clean 2-sheet `.xlsx` file (`<problem.id>_solution.xlsx`)
 * and triggers an automatic browser download (or writes to disk if called in Node).
 */
export function exportProblemToExcel(
  problem: ProblemSpec,
  tables: Record<string, number[][]>,
  scalars: Record<string, number>,
  solution: SolutionResult
): void {
  const wb = buildProblemWorkbook(problem, tables, scalars, solution);
  triggerWorkbookDownload(wb, `${problem.id}_solution.xlsx`);
}

/**
 * Parses any uploaded `.xlsx` / `.xls` companion workbook into clean 2D arrays per sheet.
 */
export function parseExcelWorkbook(buffer: ArrayBuffer): {
  sheetNames: string[];
  sheets: Record<string, Array<Array<string | number | null>>>;
} {
  const bytes = new Uint8Array(buffer);
  const wb = xlsxLib.read(bytes, { type: 'array', cellDates: false });
  const sheetNames = [...wb.SheetNames];
  const sheets: Record<string, Array<Array<string | number | null>>> = {};

  for (const name of sheetNames) {
    const ws = wb.Sheets[name];
    if (!ws) {
      sheets[name] = [];
      continue;
    }
    const rawRows = xlsxLib.utils.sheet_to_json<unknown[]>(ws, {
      header: 1,
      defval: null,
      raw: true,
    });

    const cleanedRows: Array<Array<string | number | null>> = rawRows.map((row) =>
      Array.isArray(row) ? row.map((cell) => sanitizeSheetCell(cell)) : []
    );

    while (
      cleanedRows.length > 0 &&
      cleanedRows[cleanedRows.length - 1].every((cell) => cell === null)
    ) {
      cleanedRows.pop();
    }

    sheets[name] = cleanedRows;
  }

  return { sheetNames, sheets };
}
