import type { ProblemSpec, SolutionResult, ExcelGuide, TableInput, ScalarInput, ConstraintCheck } from '../types';
import { solveMILP, buildConstraintChecks } from '../engine/milpSolver';
import type { MILPConstraint, MILPVariable } from '../engine/milpSolver';

// ============================================================================
// Chapter 70 — Capital Budgeting & Binary / Integer Programming
// Winston, Microsoft Excel Data Analysis and Business Modeling (7e)
// ============================================================================

type Sense = '<=' | '>=' | '=';
interface RowSpec {
  name: string;
  coefs: number[];
  sense: Sense;
  rhs: number;
}

const fmt = (v: number, d = 0): string =>
  v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });

const num = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;

function infeasibleResult(label: string): SolutionResult {
  return {
    status: 'infeasible',
    objectiveValue: null,
    objectiveLabel: label,
    formattedObjective: 'Infeasible',
    variables: [],
    constraintChecks: [],
    explanationVi: ['Mô hình vô nghiệm với dữ liệu hiện tại. Hãy nới lỏng ràng buộc.'],
    explanationEn: ['The model is infeasible with the current data. Relax a constraint.'],
  };
}

/** Builds + solves a pure x_1..x_n model (all variables share one type). */
function runModel(opts: {
  names: string[];
  obj: number[];
  rows: RowSpec[];
  sense: 'max' | 'min';
  type: 'binary' | 'integer';
  ub?: number;
}) {
  const variables: MILPVariable[] = opts.names.map((_, i) => ({
    name: `x${i + 1}`,
    coef: opts.obj[i],
    type: opts.type,
    lb: 0,
    ub: opts.type === 'binary' ? 1 : opts.ub ?? 1e6,
  }));
  const constraints: MILPConstraint[] = opts.rows.map((r) => {
    const coefs: Record<string, number> = {};
    r.coefs.forEach((a, i) => {
      if (a !== 0) coefs[`x${i + 1}`] = a;
    });
    return { name: r.name, coefs, sense: r.sense, rhs: r.rhs };
  });
  const sol = solveMILP({ sense: opts.sense, variables, constraints });
  return { sol, variables, constraints };
}

function toVariables(names: string[], values: Record<string, number>, group: string) {
  return names.map((n, i) => {
    const v = Math.round(values[`x${i + 1}`] ?? 0);
    return { name: n, value: v, formatted: String(v), group };
  });
}

function selectedList(names: string[], values: Record<string, number>): string {
  const sel = names.filter((_, i) => Math.round(values[`x${i + 1}`] ?? 0) >= 1);
  return sel.length ? sel.join(', ') : '(none)';
}

// ----------------------------------------------------------------------------
// Dataset: Capbudget.xlsx — 20 software projects (NPV, capital Y1-Y3, programmers Y1-Y3)
// ----------------------------------------------------------------------------
const CAP_ROWS: number[][] = [
  [928, 398, 180, 368, 111, 108, 123],
  [908, 151, 269, 248, 139, 86, 83],
  [801, 129, 189, 308, 56, 61, 23],
  [543, 275, 218, 220, 54, 70, 59],
  [944, 291, 252, 228, 123, 141, 70],
  [848, 80, 283, 285, 119, 84, 37],
  [545, 203, 220, 77, 54, 44, 42],
  [808, 150, 113, 143, 67, 101, 43],
  [638, 282, 141, 160, 37, 55, 64],
  [841, 214, 254, 355, 130, 72, 62],
  [664, 224, 271, 130, 51, 79, 58],
  [546, 225, 150, 33, 35, 107, 63],
  [699, 101, 218, 272, 43, 90, 71],
  [599, 255, 202, 70, 3, 75, 83],
  [903, 228, 351, 240, 60, 93, 80],
  [859, 303, 173, 431, 60, 90, 41],
  [748, 133, 427, 220, 59, 40, 39],
  [668, 197, 98, 214, 95, 96, 74],
  [888, 313, 278, 291, 66, 75, 74],
  [655, 152, 211, 134, 85, 59, 70],
];
const CAP_LIMITS: number[][] = [[2500, 2800, 2900, 900, 900, 900]];
const CAP_LABELS = Array.from({ length: 20 }, (_, i) => `Project ${i + 1}`);

const capTables = (): TableInput[] => [
  {
    key: 'projects',
    label: 'Capbudget.xlsx — 20 dự án phần mềm (NPV, Vốn Y1–Y3, Lập trình viên Y1–Y3)',
    rowLabels: CAP_LABELS,
    colLabels: ['NPV ($M)', 'Vốn Y1', 'Vốn Y2', 'Vốn Y3', 'LTV Y1', 'LTV Y2', 'LTV Y3'],
    values: CAP_ROWS.map((r) => [...r]),
    editable: true,
  },
  {
    key: 'limits',
    label: 'Nguồn lực sẵn có (Available)',
    rowLabels: ['Available'],
    colLabels: ['Vốn Y1', 'Vốn Y2', 'Vốn Y3', 'LTV Y1', 'LTV Y2', 'LTV Y3'],
    values: CAP_LIMITS.map((r) => [...r]),
    editable: true,
  },
];

const RES_NAMES = ['Vốn Y1', 'Vốn Y2', 'Vốn Y3', 'LTV Y1', 'LTV Y2', 'LTV Y3'];

type CapLogic = 'basic' | 'if3then4' | 'atmost';

function solveCap(
  tables: Record<string, number[][]>,
  scalars: Record<string, number>,
  logic: CapLogic,
  conditionalFormat: boolean
): SolutionResult {
  const proj = tables.projects ?? CAP_ROWS;
  const lim = (tables.limits ?? CAP_LIMITS)[0] ?? CAP_LIMITS[0];
  const n = proj.length;
  const names = Array.from({ length: n }, (_, i) => `Project ${i + 1}`);
  const obj = proj.map((r) => num(r[0], 0));
  const rows: RowSpec[] = RES_NAMES.map((rn, k) => ({
    name: `${rn} dùng ≤ sẵn có`,
    coefs: proj.map((r) => num(r[k + 1], 0)),
    sense: '<=' as Sense,
    rhs: num(lim[k], 0),
  }));
  let extraNote = '';
  if (logic === 'if3then4' && n >= 4) {
    const c = new Array(n).fill(0);
    c[2] = 1;
    c[3] = -1;
    rows.push({ name: 'Nếu P3 thì P4 (x3 ≤ x4)', coefs: c, sense: '<=', rhs: 0 });
    extraNote = 'Ràng buộc logic: x3 ≤ x4.';
  }
  if (logic === 'atmost') {
    const first = Math.min(n, Math.max(1, Math.round(num(scalars.firstN, 10))));
    const k = Math.round(num(scalars.maxCount, 4));
    const c = new Array(n).fill(0).map((_, i) => (i < first ? 1 : 0));
    rows.push({ name: `Tối đa ${k} dự án trong P1–P${first}`, coefs: c, sense: '<=', rhs: k });
    extraNote = `Ràng buộc: tổng x1..x${first} ≤ ${k}.`;
  }
  const { sol, constraints } = runModel({ names, obj, rows, sense: 'max', type: 'binary' });
  if (sol.status !== 'optimal') return infeasibleResult('Total NPV ($M)');
  const sel = selectedList(names, sol.values);
  const checks: ConstraintCheck[] = buildConstraintChecks(constraints, sol.values);
  const result: SolutionResult = {
    status: 'optimal',
    objectiveValue: sol.objective,
    objectiveLabel: 'Tổng NPV ($M)',
    formattedObjective: `$${fmt(sol.objective)}M`,
    variables: toVariables(names, sol.values, 'Do It? (1 = chọn)'),
    constraintChecks: checks,
    explanationVi: [
      'Biến quyết định x_i ∈ {0,1}: 1 nếu thực hiện dự án i.',
      'Mục tiêu: Max Σ NPV_i·x_i. Ràng buộc: nguồn lực dùng mỗi năm ≤ nguồn lực sẵn có (E2:J2 ≤ E4:J4).',
      extraNote,
      `Dự án được chọn: ${sel}.`,
      `Tổng NPV tối ưu = $${fmt(sol.objective)}M.`,
    ].filter(Boolean),
    explanationEn: [
      'Decision variable x_i in {0,1}: 1 if project i is undertaken.',
      'Objective: Max sum NPV_i*x_i subject to yearly capital/programmer usage <= availability.',
      extraNote ? `Logical constraint added: ${extraNote}` : '',
      `Selected projects: ${sel}.`,
      `Optimal total NPV = $${fmt(sol.objective)}M.`,
    ].filter(Boolean),
  };
  if (conditionalFormat) {
    result.scheduleTable = {
      title: 'Bảng dự án (hàng được chọn Do It? = 1 sẽ tô vàng bằng =$A6=1)',
      headers: ['Do It?', 'Project', 'NPV', 'Vốn Y1', 'Vốn Y2', 'Vốn Y3', 'LTV Y1', 'LTV Y2', 'LTV Y3'],
      rows: proj.map((r, i) => [Math.round(sol.values[`x${i + 1}`] ?? 0), names[i], ...r]),
    };
  }
  return result;
}

const capGuide = (extra: string[]): ExcelGuide => ({
  targetCell: 'Total NPV (ví dụ $C$2) — tổng SUMPRODUCT(Do It?, NPV)',
  objective: 'Max',
  changingCells: 'Do It? $A$6:$A$25 (20 ô nhị phân)',
  constraints: ['$A$6:$A$25 = binary', 'E2:J2 <= E4:J4 (vốn & lập trình viên dùng ≤ sẵn có)', ...extra],
  keyFormulas: ['E2: =SUMPRODUCT($A$6:$A$25,E6:E25) (kéo sang J2)', 'NPV: =SUMPRODUCT($A$6:$A$25,C6:C25)'],
  solverMethod: 'Simplex LP (Assume Non-Negative, Ignore Integer Constraints unchecked)',
});

// ----------------------------------------------------------------------------
// Prob 70.1: 9 projects
// ----------------------------------------------------------------------------
const P9_ROWS: number[][] = [
  [14, 12, 3],
  [17, 54, 7],
  [17, 6, 6],
  [15, 6, 2],
  [40, 32, 35],
  [12, 6, 6],
  [14, 48, 4],
  [10, 36, 3],
  [12, 18, 3],
];

function solve9(tables: Record<string, number[][]>, scalars: Record<string, number>, ifFourThenFive: boolean): SolutionResult {
  const proj = tables.projects ?? P9_ROWS;
  const n = proj.length;
  const names = Array.from({ length: n }, (_, i) => `P${i + 1}`);
  const rows: RowSpec[] = [
    { name: 'Vốn năm 1 ≤ sẵn có', coefs: proj.map((r) => num(r[1], 0)), sense: '<=', rhs: num(scalars.avail1, 50) },
    { name: 'Vốn năm 2 ≤ sẵn có', coefs: proj.map((r) => num(r[2], 0)), sense: '<=', rhs: num(scalars.avail2, 20) },
  ];
  if (ifFourThenFive && n >= 5) {
    const c = new Array(n).fill(0);
    c[3] = 1;
    c[4] = -1;
    rows.push({ name: 'Nếu P4 thì P5 (x4 ≤ x5)', coefs: c, sense: '<=', rhs: 0 });
  }
  const { sol, constraints } = runModel({ names, obj: proj.map((r) => num(r[0], 0)), rows, sense: 'max', type: 'binary' });
  if (sol.status !== 'optimal') return infeasibleResult('NPV ($M)');
  const sel = selectedList(names, sol.values);
  return {
    status: 'optimal',
    objectiveValue: sol.objective,
    objectiveLabel: 'Tổng NPV ($M)',
    formattedObjective: `$${fmt(sol.objective)}M`,
    variables: toVariables(names, sol.values, 'Chọn dự án (1/0)'),
    constraintChecks: buildConstraintChecks(constraints, sol.values),
    explanationVi: [
      'x_i nhị phân; Max Σ NPV_i·x_i với vốn năm 1 ≤ 50 và vốn năm 2 ≤ 20 (triệu USD).',
      ifFourThenFive
        ? 'Logic "nếu P4 thì P5" (x4 ≤ x5): P5 cần 35 ở năm 2 > 20 sẵn có nên x5 = 0, kéo theo x4 = 0.'
        : 'Không có ràng buộc logic bổ sung.',
      `Dự án được chọn: ${sel}. NPV tối ưu = $${fmt(sol.objective)}M.`,
    ],
    explanationEn: [
      'Binary x_i; maximize sum NPV_i*x_i with year-1 capital <= 50 and year-2 capital <= 20 ($M).',
      ifFourThenFive
        ? 'Logic "if P4 then P5" (x4 <= x5): P5 needs 35 in year 2 > 20 available so x5 = 0, forcing x4 = 0.'
        : 'No extra logical constraint.',
      `Selected: ${sel}. Optimal NPV = $${fmt(sol.objective)}M.`,
    ],
  };
}

const nineTables = (): TableInput[] => [
  {
    key: 'projects',
    label: 'Dự án: NPV, Vốn năm 1, Vốn năm 2 ($M)',
    rowLabels: P9_ROWS.map((_, i) => `P${i + 1}`),
    colLabels: ['NPV', 'Vốn Y1', 'Vốn Y2'],
    values: P9_ROWS.map((r) => [...r]),
    editable: true,
  },
];
const nineScalars = (): ScalarInput[] => [
  { key: 'avail1', label: 'Vốn sẵn có năm 1', value: 50, unit: '$M', step: 1 },
  { key: 'avail2', label: 'Vốn sẵn có năm 2', value: 20, unit: '$M', step: 1 },
];

// ----------------------------------------------------------------------------
// Prob 70.2: Pressdata (36 books)
// ----------------------------------------------------------------------------
const PRESS_ROWS: number[][] = [
  [911, 177.98, 29.15, 1],
  [266, 47.88, 99.52, 1],
  [418, 83.24, 94.19, 1],
  [535, 104.3, 85.76, 1],
  [359, 78.62, 68.98, 1],
  [391, 76.38, 41.78, 1],
  [212, 56.16, 96.97, 1],
  [259, 50.62, 68.2, 1],
  [678, 130.04, 71.32, 1],
  [723, 142.14, 91.55, 1],
  [395, 40.55, 60.82, 0],
  [527, 53.43, 186.35, 0],
  [857, 81.13, 174.39, 0],
  [789, 80.01, 129.9, 0],
  [647, 66.23, 8.59, 0],
  [210, 18.9, 32.28, 0],
  [769, 71.21, 38.72, 0],
  [804, 73.36, 158.37, 0],
  [583, 61.47, 184.7, 0],
  [897, 80.73, 133.53, 0],
  [789, 72.01, 63.63, 0],
  [293, 27.37, 105.87, 0],
  [455, 45.95, 174.76, 0],
  [262, 30.58, 116.21, 0],
  [424, 41.16, 157.58, 0],
  [798, 78.82, 3.07, 0],
  [798, 80.82, 151.72, 0],
  [168, 18.12, 44.24, 0],
  [417, 38.53, 136.7, 0],
  [484, 46.56, 10.13, 0],
  [703, 70.27, 124.69, 0],
  [796, 72.64, 69.87, 0],
  [459, 48.31, 4.28, 0],
  [381, 36.29, 99.06, 0],
  [643, 62.87, 138.95, 0],
  [913, 83.17, 58.63, 0],
];

function solvePress(tables: Record<string, number[][]>, scalars: Record<string, number>): SolutionResult {
  const books = tables.books ?? PRESS_ROWS;
  const names = books.map((_, i) => `Book ${i + 1}`);
  const maxPages = num(scalars.maxPages, 8500);
  const minDev = num(scalars.minDev, 4);
  const profit = books.map((r) => num(r[2], 0) - num(r[1], 0));
  const rows: RowSpec[] = [
    { name: 'Tổng số trang ≤ giới hạn', coefs: books.map((r) => num(r[0], 0)), sense: '<=', rhs: maxPages },
    { name: 'Số sách dành cho dev ≥ tối thiểu', coefs: books.map((r) => num(r[3], 0)), sense: '>=', rhs: minDev },
  ];
  const { sol, constraints } = runModel({ names, obj: profit, rows, sense: 'max', type: 'binary' });
  if (sol.status !== 'optimal') return infeasibleResult('Profit ($k)');
  const count = names.filter((_, i) => Math.round(sol.values[`x${i + 1}`]) === 1).length;
  return {
    status: 'optimal',
    objectiveValue: sol.objective,
    objectiveLabel: 'Tổng lợi nhuận ($k)',
    formattedObjective: `$${fmt(sol.objective, 2)}k`,
    variables: toVariables(names, sol.values, 'Xuất bản (1/0)'),
    constraintChecks: buildConstraintChecks(constraints, sol.values),
    explanationVi: [
      'x_i nhị phân (1 = xuất bản sách i). Lợi nhuận_i = Doanh thu_i − Chi phí_i.',
      `Ràng buộc: Σ Trang_i·x_i ≤ ${fmt(maxPages)}; Σ Dev_i·x_i ≥ ${fmt(minDev)}.`,
      `Chọn ${count} cuốn; lợi nhuận tối đa = $${fmt(sol.objective, 2)}k.`,
    ],
    explanationEn: [
      'Binary x_i (1 = publish book i). Profit_i = Revenue_i - Cost_i.',
      `Constraints: sum Pages_i*x_i <= ${fmt(maxPages)}; sum Dev_i*x_i >= ${fmt(minDev)}.`,
      `${count} books selected; maximum profit = $${fmt(sol.objective, 2)}k.`,
    ],
  };
}

// ----------------------------------------------------------------------------
// Prob 70.3: SEND + MORE = MONEY  (binary assignment model)
// ----------------------------------------------------------------------------
const LETTERS = ['S', 'E', 'N', 'D', 'M', 'O', 'R', 'Y'];

function solveCrypt(): SolutionResult {
  const variables: MILPVariable[] = [];
  const constraints: MILPConstraint[] = [];
  const X = (l: string, d: number) => `x_${l}_${d}`;
  const digitTerms = (l: string, mult: number, coefs: Record<string, number>) => {
    for (let d = 1; d <= 9; d++) coefs[X(l, d)] = (coefs[X(l, d)] ?? 0) + mult * d;
  };
  // MONEY digit sum as objective (harmless: solution is unique)
  const objW: Record<string, number> = { M: 10000, O: 1000, N: 100, E: 10, Y: 1 };
  for (const l of LETTERS) {
    for (let d = 0; d <= 9; d++) {
      variables.push({ name: X(l, d), coef: (objW[l] ?? 0) * d, type: 'binary' });
    }
  }
  for (const c of ['c1', 'c2', 'c3', 'c4']) variables.push({ name: c, coef: 0, type: 'binary' });
  for (const l of LETTERS) {
    const coefs: Record<string, number> = {};
    for (let d = 0; d <= 9; d++) coefs[X(l, d)] = 1;
    constraints.push({ name: `Mỗi chữ ${l} nhận đúng 1 chữ số`, coefs, sense: '=', rhs: 1 });
  }
  for (let d = 0; d <= 9; d++) {
    const coefs: Record<string, number> = {};
    for (const l of LETTERS) coefs[X(l, d)] = 1;
    constraints.push({ name: `Chữ số ${d} dùng tối đa 1 lần`, coefs, sense: '<=', rhs: 1 });
  }
  // S >= 1 and M >= 1  ==> x_S_0 = 0, x_M_0 = 0
  constraints.push({ name: 'S ≥ 1', coefs: { [X('S', 0)]: 1 }, sense: '=', rhs: 0 });
  constraints.push({ name: 'M ≥ 1', coefs: { [X('M', 0)]: 1 }, sense: '=', rhs: 0 });
  // Column equations with carries (equivalent to 1000S+100E+10N+D + 1000M+100O+10R+E = 10000M+1000O+100N+10E+Y)
  const col = (name: string, terms: Array<[string, number]>, carryIn: string | null, carryOut: string | null, rhs0 = 0) => {
    const coefs: Record<string, number> = {};
    for (const [l, m] of terms) digitTerms(l, m, coefs);
    if (carryIn) coefs[carryIn] = 1;
    if (carryOut) coefs[carryOut] = -10;
    constraints.push({ name, coefs, sense: '=', rhs: rhs0 });
  };
  col('Cột đơn vị: D+E = Y+10·c1', [['D', 1], ['E', 1], ['Y', -1]], null, 'c1');
  col('Cột chục: c1+N+R = E+10·c2', [['N', 1], ['R', 1], ['E', -1]], 'c1', 'c2');
  col('Cột trăm: c2+E+O = N+10·c3', [['E', 1], ['O', 1], ['N', -1]], 'c2', 'c3');
  col('Cột nghìn: c3+S+M = O+10·c4', [['S', 1], ['M', 1], ['O', -1]], 'c3', 'c4');
  constraints.push({ name: 'Cột chục nghìn: c4 = M', coefs: { c4: 1, ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [X('M', i + 1), -(i + 1)])) }, sense: '=', rhs: 0 });

  const sol = solveMILP({ sense: 'max', variables, constraints });
  if (sol.status !== 'optimal') return infeasibleResult('MONEY');
  const digit: Record<string, number> = {};
  for (const l of LETTERS) {
    for (let d = 0; d <= 9; d++) if (Math.round(sol.values[X(l, d)] ?? 0) === 1) digit[l] = d;
  }
  const send = 1000 * digit.S + 100 * digit.E + 10 * digit.N + digit.D;
  const more = 1000 * digit.M + 100 * digit.O + 10 * digit.R + digit.E;
  const money = 10000 * digit.M + 1000 * digit.O + 100 * digit.N + 10 * digit.E + digit.Y;
  return {
    status: 'optimal',
    objectiveValue: money,
    objectiveLabel: 'MONEY',
    formattedObjective: `${send} + ${more} = ${money}`,
    variables: LETTERS.map((l) => ({ name: l, value: digit[l], formatted: String(digit[l]), group: 'Chữ số' })),
    constraintChecks: buildConstraintChecks(constraints, sol.values),
    explanationVi: [
      'Mô hình quy hoạch nhị phân: x_{L,d} = 1 nếu chữ L nhận chữ số d (80 biến nhị phân + 4 biến nhớ).',
      'Mỗi chữ đúng 1 chữ số, mỗi chữ số tối đa 1 chữ; S ≥ 1, M ≥ 1.',
      'Phương trình SEND + MORE = MONEY được viết theo từng cột với số nhớ c1..c4 (tương đương phương trình tổng).',
      `Nghiệm: S=${digit.S}, E=${digit.E}, N=${digit.N}, D=${digit.D}, M=${digit.M}, O=${digit.O}, R=${digit.R}, Y=${digit.Y} → ${send} + ${more} = ${money}.`,
    ],
    explanationEn: [
      'Binary program: x_{L,d} = 1 if letter L takes digit d (80 binaries + 4 carry binaries).',
      'Each letter exactly one digit, each digit at most one letter; S >= 1, M >= 1.',
      'The equation is written column-by-column with carries c1..c4 (equivalent to the single sum equation).',
      `Solution: ${send} + ${more} = ${money}.`,
    ],
  };
}

// ----------------------------------------------------------------------------
// Prob 70.4: Jill's class schedule (Classdata.xlsx)
// ----------------------------------------------------------------------------
const CLASS_ROWS: number[][] = [
  [6, 4, 8, 3, 5, 7, 5, 4, 6, 3],
  [9, 7, 5, 4, 3, 6, 8, 5, 4, 2],
  [4, 8, 6, 7, 4, 5, 6, 9, 5, 4],
  [5, 6, 9, 5, 7, 8, 4, 6, 7, 5],
  [7, 5, 4, 8, 6, 4, 9, 5, 8, 6],
  [3, 9, 7, 6, 8, 5, 7, 4, 6, 9],
  [8, 4, 5, 9, 4, 9, 5, 7, 4, 6],
  [5, 6, 7, 4, 9, 6, 4, 8, 9, 5],
  [6, 7, 4, 5, 6, 7, 6, 5, 7, 8],
  [4, 5, 6, 7, 3, 4, 7, 6, 5, 7],
];
const CLASS_COLS = ['HK1-Slot1', 'HK1-Slot2', 'HK1-Slot3', 'HK1-Slot4', 'HK1-Slot5', 'HK2-Slot1', 'HK2-Slot2', 'HK2-Slot3', 'HK2-Slot4', 'HK2-Slot5'];

function solveClass(tables: Record<string, number[][]>, scalars: Record<string, number>): SolutionResult {
  const prefs = tables.prefs ?? CLASS_ROWS;
  const nC = prefs.length;
  const perSem = Math.round(num(scalars.coursesPerSem, 4));
  const variables: MILPVariable[] = [];
  for (let i = 0; i < nC; i++) for (let k = 0; k < 10; k++) variables.push({ name: `y_${i + 1}_${k + 1}`, coef: num(prefs[i][k], 0), type: 'binary' });
  const constraints: MILPConstraint[] = [];
  for (let s = 0; s < 2; s++) {
    const coefs: Record<string, number> = {};
    for (let i = 0; i < nC; i++) for (let k = 0; k < 5; k++) coefs[`y_${i + 1}_${s * 5 + k + 1}`] = 1;
    constraints.push({ name: `Học kỳ ${s + 1}: đúng ${perSem} môn`, coefs, sense: '=', rhs: perSem });
  }
  for (let k = 0; k < 10; k++) {
    const coefs: Record<string, number> = {};
    for (let i = 0; i < nC; i++) coefs[`y_${i + 1}_${k + 1}`] = 1;
    constraints.push({ name: `${CLASS_COLS[k]}: tối đa 1 môn`, coefs, sense: '<=', rhs: 1 });
  }
  for (let i = 0; i < nC; i++) {
    const coefs: Record<string, number> = {};
    for (let k = 0; k < 10; k++) coefs[`y_${i + 1}_${k + 1}`] = 1;
    constraints.push({ name: `Môn ${i + 1}: học tối đa 1 lần`, coefs, sense: '<=', rhs: 1 });
  }
  const sol = solveMILP({ sense: 'max', variables, constraints });
  if (sol.status !== 'optimal') return infeasibleResult('Total value');
  const matrix: number[][] = [];
  const vars = [];
  for (let i = 0; i < nC; i++) {
    const r: number[] = [];
    for (let k = 0; k < 10; k++) {
      const v = Math.round(sol.values[`y_${i + 1}_${k + 1}`] ?? 0);
      r.push(v);
      if (v === 1) vars.push({ name: `Môn ${i + 1} @ ${CLASS_COLS[k]}`, value: 1, formatted: `giá trị ${prefs[i][k]}`, group: k < 5 ? 'Học kỳ 1' : 'Học kỳ 2' });
    }
    matrix.push(r);
  }
  return {
    status: 'optimal',
    objectiveValue: sol.objective,
    objectiveLabel: 'Tổng giá trị lịch học',
    formattedObjective: fmt(sol.objective),
    variables: vars,
    matrixResult: { title: 'Lịch học (1 = học môn đó ở khung giờ đó)', rowLabels: prefs.map((_, i) => `Môn ${i + 1}`), colLabels: CLASS_COLS, values: matrix },
    constraintChecks: buildConstraintChecks(constraints, sol.values),
    explanationVi: [
      'y_{i,k} nhị phân: môn i học ở khung k (5 khung HK1 + 5 khung HK2).',
      `Mỗi học kỳ học đúng ${perSem} môn, mỗi khung ≤ 1 môn, mỗi môn học ≤ 1 lần trong cả kỳ.`,
      `Tổng giá trị tối đa = ${fmt(sol.objective)}.`,
    ],
    explanationEn: [
      'y_{i,k} binary: course i taken in slot k (5 slots per half-semester).',
      `Exactly ${perSem} courses per half-semester, <=1 course per slot, each course at most once.`,
      `Maximum total value = ${fmt(sol.objective)}.`,
    ],
  };
}

// ----------------------------------------------------------------------------
// Prob 70.6: minimum coins
// ----------------------------------------------------------------------------
function solveCoins(_t: Record<string, number[][]>, scalars: Record<string, number>): SolutionResult {
  const target = Math.round(num(scalars.targetCents, 92));
  const half = num(scalars.allowHalfDollar, 0) >= 0.5;
  const defs = [
    { name: 'Penny (1¢)', v: 1, ub: 1e6 },
    { name: 'Nickel (5¢)', v: 5, ub: 1e6 },
    { name: 'Dime (10¢)', v: 10, ub: 1e6 },
    { name: 'Quarter (25¢)', v: 25, ub: 1e6 },
    { name: 'Half dollar (50¢)', v: 50, ub: half ? 1e6 : 0 },
  ];
  const variables: MILPVariable[] = defs.map((d, i) => ({ name: `c${i}`, coef: 1, type: 'integer', lb: 0, ub: d.ub }));
  const coefs: Record<string, number> = {};
  defs.forEach((d, i) => (coefs[`c${i}`] = d.v));
  const constraints: MILPConstraint[] = [{ name: `Tổng giá trị = ${target}¢`, coefs, sense: '=', rhs: target }];
  const sol = solveMILP({ sense: 'min', variables, constraints });
  if (sol.status !== 'optimal') return infeasibleResult('Coins');
  const counts = defs.map((_, i) => Math.round(sol.values[`c${i}`] ?? 0));
  const used = defs.map((d, i) => (counts[i] ? `${counts[i]}×${d.v}¢` : '')).filter(Boolean).join(' + ');
  return {
    status: 'optimal',
    objectiveValue: sol.objective,
    objectiveLabel: 'Số đồng xu tối thiểu',
    formattedObjective: `${fmt(sol.objective)} xu`,
    variables: defs.map((d, i) => ({ name: d.name, value: counts[i], formatted: String(counts[i]), group: 'Số đồng' })),
    constraintChecks: buildConstraintChecks(constraints, sol.values),
    explanationVi: [
      'Biến nguyên c_k ≥ 0 = số đồng mỗi loại. Min Σ c_k, ràng buộc Σ mệnh giá·c_k = số xu cần đổi.',
      `Đổi ${target}¢: ${used} = ${fmt(sol.objective)} đồng.`,
    ],
    explanationEn: [
      'Integer c_k >= 0 coins of each type. Min sum c_k s.t. sum value*c_k = target cents.',
      `Change for ${target}c: ${used} = ${fmt(sol.objective)} coins.`,
    ],
  };
}

// ----------------------------------------------------------------------------
// Prob 70.7: oil company 12 drilling projects
// ----------------------------------------------------------------------------
const DRILL_ROWS: number[][] = [
  [5, 9],
  [4, 12],
  [5, 8],
  [10, 18],
  [10, 8],
  [2, 5],
  [9, 14],
  [4, 7],
  [10, 15],
  [7, 11],
  [9, 19],
  [9, 13],
];

function solveDrill(tables: Record<string, number[][]>, scalars: Record<string, number>): SolutionResult {
  const pr = tables.projects ?? DRILL_ROWS;
  const names = pr.map((_, i) => `Project ${i + 1}`);
  const budget = num(scalars.budget, 50);
  const rows: RowSpec[] = [{ name: 'Tổng chi phí ≤ ngân sách', coefs: pr.map((r) => num(r[0], 0)), sense: '<=', rhs: budget }];
  const { sol, constraints } = runModel({ names, obj: pr.map((r) => num(r[1], 0)), rows, sense: 'max', type: 'binary' });
  if (sol.status !== 'optimal') return infeasibleResult('NPV');
  return {
    status: 'optimal',
    objectiveValue: sol.objective,
    objectiveLabel: 'Tổng NPV ($M)',
    formattedObjective: `$${fmt(sol.objective)}M`,
    variables: toVariables(names, sol.values, 'Khoan (1/0)'),
    constraintChecks: buildConstraintChecks(constraints, sol.values),
    explanationVi: ['x_i nhị phân; Max Σ NPV_i·x_i với Σ Chi phí_i·x_i ≤ ngân sách.', `Dự án chọn: ${selectedList(names, sol.values)}. NPV = $${fmt(sol.objective)}M.`],
    explanationEn: ['Binary x_i; Max sum NPV_i*x_i with sum Cost_i*x_i <= budget.', `Selected: ${selectedList(names, sol.values)}. NPV = $${fmt(sol.objective)}M.`],
  };
}

// ----------------------------------------------------------------------------
// Prob 70.8: backpack knapsack
// ----------------------------------------------------------------------------
const PACK_NAMES = ['Water', 'Gatorade', 'Cheese', 'Beef Jerky', 'Tent', 'Sleeping Bag', 'First Aid Kit', 'Trail Mix', 'Rain Jacket', 'Camp Stove'];
const PACK_ROWS: number[][] = [
  [5, 16, 1, 0],
  [4, 14, 1, 0],
  [3, 11, 0, 1],
  [2, 13, 0, 1],
  [7, 22, 0, 0],
  [5, 18, 0, 0],
  [2, 10, 0, 0],
  [3, 12, 0, 0],
  [4, 9, 0, 0],
  [3, 8, 0, 0],
];

function solvePack(tables: Record<string, number[][]>, scalars: Record<string, number>): SolutionResult {
  const items = tables.items ?? PACK_ROWS;
  const names = items.map((_, i) => PACK_NAMES[i] ?? `Item ${i + 1}`);
  const rows: RowSpec[] = [
    { name: 'Tổng trọng lượng ≤ giới hạn', coefs: items.map((r) => num(r[0], 0)), sense: '<=', rhs: num(scalars.maxWeight, 26) },
    { name: 'Ít nhất 1 đồ uống (Water/Gatorade)', coefs: items.map((r) => num(r[2], 0)), sense: '>=', rhs: num(scalars.minDrink, 1) },
    { name: 'Ít nhất 1 đồ đạm (Cheese/Beef Jerky)', coefs: items.map((r) => num(r[3], 0)), sense: '>=', rhs: num(scalars.minProtein, 1) },
  ];
  const { sol, constraints } = runModel({ names, obj: items.map((r) => num(r[1], 0)), rows, sense: 'max', type: 'binary' });
  if (sol.status !== 'optimal') return infeasibleResult('Benefit');
  return {
    status: 'optimal',
    objectiveValue: sol.objective,
    objectiveLabel: 'Tổng lợi ích',
    formattedObjective: fmt(sol.objective),
    variables: toVariables(names, sol.values, 'Mang theo (1/0)'),
    constraintChecks: buildConstraintChecks(constraints, sol.values),
    explanationVi: ['Bài toán knapsack nhị phân: Max Σ lợi ích·x_i, Σ trọng lượng·x_i ≤ 26, ≥1 đồ uống, ≥1 đồ đạm.', `Mang: ${selectedList(names, sol.values)}. Lợi ích = ${fmt(sol.objective)}.`],
    explanationEn: ['Binary knapsack: Max sum benefit*x_i, weight <= 26, >=1 drink, >=1 protein.', `Pack: ${selectedList(names, sol.values)}. Benefit = ${fmt(sol.objective)}.`],
  };
}

// ----------------------------------------------------------------------------
// Prob 70.9: royal necklaces
// ----------------------------------------------------------------------------
const NECK_ROWS: number[][] = [
  [4200, 3, 2, 1, 2],
  [3800, 1, 4, 2, 1],
  [4600, 2, 2, 3, 3],
  [5100, 3, 3, 2, 4],
  [3500, 2, 1, 3, 1],
  [4400, 1, 3, 2, 3],
  [3900, 3, 1, 1, 2],
];
const JEWEL_COLS = ['Rubies', 'Emeralds', 'Sapphires', 'Diamonds'];

function solveNeck(tables: Record<string, number[][]>, scalars: Record<string, number>): SolutionResult {
  const nk = tables.necklaces ?? NECK_ROWS;
  const avail = (tables.jewels ?? [[7, 8, 7, 8]])[0];
  const maxN = Math.round(num(scalars.maxNecklaces, 3));
  const names = nk.map((_, i) => `Necklace ${i + 1}`);
  const rows: RowSpec[] = JEWEL_COLS.map((jn, k) => ({
    name: `${jn} dùng ≤ sẵn có`,
    coefs: nk.map((r) => num(r[k + 1], 0)),
    sense: '<=' as Sense,
    rhs: num(avail[k], 0),
  }));
  rows.push({ name: `Tổng số vòng cổ ≤ ${maxN}`, coefs: nk.map(() => 1), sense: '<=', rhs: maxN });
  const { sol, constraints } = runModel({ names, obj: nk.map((r) => num(r[0], 0)), rows, sense: 'max', type: 'integer', ub: maxN });
  if (sol.status !== 'optimal') return infeasibleResult('Revenue');
  return {
    status: 'optimal',
    objectiveValue: sol.objective,
    objectiveLabel: 'Tổng doanh thu ($)',
    formattedObjective: `$${fmt(sol.objective)}`,
    variables: toVariables(names, sol.values, 'Số vòng cổ làm'),
    constraintChecks: buildConstraintChecks(constraints, sol.values),
    explanationVi: ['x_i nguyên ≥ 0 = số vòng cổ kiểu i; Max Σ doanh thu·x_i với đá quý dùng ≤ sẵn có và tổng ≤ 3.', `Doanh thu tối đa = $${fmt(sol.objective)}.`],
    explanationEn: ['Integer x_i = necklaces of design i; Max sum revenue*x_i with jewel usage <= availability and total <= 3.', `Maximum revenue = $${fmt(sol.objective)}.`],
  };
}

// ============================================================================
// PROBLEM SPECS
// ============================================================================
const DATA_NOTE_UNVERIFIED =
  'Lưu ý dữ liệu: file gốc của Winston chưa tải trực tiếp được; bảng mặc định là dữ liệu minh họa cùng cấu trúc. Hãy tải file .xlsx gốc (hoặc sửa bảng) để ra đáp án đúng đề.';

export const CHAPTER_70_PROBLEMS: ProblemSpec[] = [
  {
    id: 'ch70-ex1',
    chapter: 70,
    code: 'Ex 70.1',
    titleVi: '20 dự án phần mềm — Ngân sách vốn cơ bản (Capbudget.xlsx)',
    titleEn: '20 Software Projects Capital Budgeting (Capbudget.xlsx Basic Model)',
    category: 'capital_budgeting',
    summaryVi: 'Chọn tập con trong 20 dự án (nhị phân) để tối đa NPV với giới hạn vốn và lập trình viên trong 3 năm. Đáp án sách: NPV = $9,293M, chọn P2, 3, 6–10, 14–16, 19, 20.',
    summaryEn: 'Select a subset of 20 projects (binary) maximizing NPV under 3-year capital and programmer limits. Textbook answer: NPV = $9,293M.',
    dataNoteVi: 'Dữ liệu 20 dự án được dựng lại từ Figure 30-1 của sách; đã kiểm chứng bằng scipy cho ra đúng 9,293 (cơ bản) và 9,014 (tối đa 4 dự án trong P1–P10). Giới hạn nguồn lực: vốn 2500/2800/2900, LTV 900/900/900 (có thể sửa).',
    tables: capTables(),
    scalars: [],
    excelGuide: capGuide([]),
    solve: (t, s) => solveCap(t, s, 'basic', false),
  },
  {
    id: 'ch70-ex2',
    chapter: 70,
    code: 'Ex 70.2',
    titleVi: 'Ngân sách vốn có ràng buộc logic: Nếu P3 thì P4',
    titleEn: 'Capital Budgeting with Logical Constraint: If Project 3 Then Project 4',
    category: 'capital_budgeting',
    summaryVi: 'Mô hình 20 dự án thêm ràng buộc x3 ≤ x4 (nếu chọn dự án 3 thì phải chọn dự án 4).',
    summaryEn: 'The 20-project model with x3 <= x4 (if project 3 is chosen then project 4 must be chosen).',
    tables: capTables(),
    scalars: [],
    excelGuide: capGuide(['$A$8 <= $A$9 (Project 3 ≤ Project 4)']),
    solve: (t, s) => solveCap(t, s, 'if3then4', false),
  },
  {
    id: 'ch70-ex3',
    chapter: 70,
    code: 'Ex 70.3',
    titleVi: 'Ngân sách vốn: Tối đa 4 dự án trong P1–P10',
    titleEn: 'Capital Budgeting: At Most 4 of Projects 1–10',
    category: 'capital_budgeting',
    summaryVi: 'Thêm ràng buộc Σ x1..x10 ≤ 4. Đáp án sách: NPV = $9,014M.',
    summaryEn: 'Adds sum x1..x10 <= 4. Textbook answer: NPV = $9,014M.',
    tables: capTables(),
    scalars: [
      { key: 'maxCount', label: 'Số dự án tối đa', value: 4, step: 1 },
      { key: 'firstN', label: 'Áp dụng cho P1..P_N', value: 10, step: 1 },
    ],
    excelGuide: capGuide(['SUM($A$6:$A$15) <= 4']),
    solve: (t, s) => solveCap(t, s, 'atmost', false),
  },
  {
    id: 'ch70-p1a',
    chapter: 70,
    code: 'Prob 70.1a',
    titleVi: '9 dự án — Ngân sách vốn (tất cả hoặc không)',
    titleEn: '9 Projects Capital Budgeting (All-or-Nothing)',
    category: 'capital_budgeting',
    summaryVi: 'Vốn sẵn có: năm 1 = 50, năm 2 = 20 ($M). Chọn dự án để tối đa NPV.',
    summaryEn: 'Capital available: year 1 = 50, year 2 = 20 ($M). Select projects to maximize NPV.',
    tables: nineTables(),
    scalars: nineScalars(),
    excelGuide: {
      targetCell: 'Total NPV',
      objective: 'Max',
      changingCells: 'Do It? (9 ô nhị phân)',
      constraints: ['Do It? = binary', 'Vốn Y1 ≤ 50', 'Vốn Y2 ≤ 20'],
      keyFormulas: ['=SUMPRODUCT(DoIt, NPV)', '=SUMPRODUCT(DoIt, CapY1)'],
      solverMethod: 'Simplex LP',
    },
    solve: (t, s) => solve9(t, s, false),
  },
  {
    id: 'ch70-p1b',
    chapter: 70,
    code: 'Prob 70.1b',
    titleVi: '9 dự án có điều kiện: Nếu P4 thì P5',
    titleEn: '9 Projects with Conditional Constraint: If Project 4 Then Project 5',
    category: 'capital_budgeting',
    summaryVi: 'Thêm x4 ≤ x5. P5 cần 35 ở năm 2 > 20 nên x5 = 0 và do đó x4 = 0.',
    summaryEn: 'Adds x4 <= x5. P5 needs 35 in year 2 > 20, so x5 = 0 forcing x4 = 0.',
    tables: nineTables(),
    scalars: nineScalars(),
    excelGuide: {
      targetCell: 'Total NPV',
      objective: 'Max',
      changingCells: 'Do It? (9 ô nhị phân)',
      constraints: ['Do It? = binary', 'Vốn Y1 ≤ 50', 'Vốn Y2 ≤ 20', 'P4 ≤ P5'],
      keyFormulas: ['=SUMPRODUCT(DoIt, NPV)'],
      solverMethod: 'Simplex LP',
    },
    solve: (t, s) => solve9(t, s, true),
  },
  {
    id: 'ch70-p2',
    chapter: 70,
    code: 'Prob 70.2',
    titleVi: 'Xuất bản 36 cuốn sách (Pressdata.xlsx)',
    titleEn: 'Publishing 36 Books (Pressdata.xlsx)',
    category: 'capital_budgeting',
    summaryVi: 'Chọn sách xuất bản (nhị phân): tổng trang ≤ 8500, ít nhất 4 sách dành cho lập trình viên, tối đa lợi nhuận = doanh thu − chi phí.',
    summaryEn: 'Binary book selection: pages <= 8500, at least 4 developer books, maximize profit = revenue - cost.',
    dataNoteVi: 'Bảng 36 sách (Trang, Chi phí, Doanh thu, Dev) lấy từ dữ liệu tìm được trên web; cột Chi phí/Doanh thu có thể khác file gốc — hãy tải Pressdata.xlsx để ghi đè.',
    tables: [
      {
        key: 'books',
        label: 'Pressdata — Trang, Chi phí ($k), Doanh thu ($k), Dev (1/0)',
        rowLabels: PRESS_ROWS.map((_, i) => `Book ${i + 1}`),
        colLabels: ['Trang', 'Chi phí', 'Doanh thu', 'Dev'],
        values: PRESS_ROWS.map((r) => [...r]),
        editable: true,
      },
    ],
    scalars: [
      { key: 'maxPages', label: 'Số trang tối đa', value: 8500, step: 100 },
      { key: 'minDev', label: 'Số sách Dev tối thiểu', value: 4, step: 1 },
    ],
    excelGuide: {
      targetCell: 'Total Profit',
      objective: 'Max',
      changingCells: 'Publish? (36 ô nhị phân)',
      constraints: ['Publish? = binary', 'Pages ≤ 8500', 'DevBooks ≥ 4'],
      keyFormulas: ['=SUMPRODUCT(Publish, Revenue-Cost)', '=SUMPRODUCT(Publish, Pages)', '=SUMPRODUCT(Publish, Dev)'],
      solverMethod: 'Simplex LP',
    },
    solve: solvePress,
  },
  {
    id: 'ch70-p3',
    chapter: 70,
    code: 'Prob 70.3',
    titleVi: 'Câu đố mật mã: SEND + MORE = MONEY',
    titleEn: 'Cryptarithmetic Puzzle: SEND + MORE = MONEY',
    category: 'capital_budgeting',
    summaryVi: 'Gán chữ số 0–9 khác nhau cho 8 chữ S,E,N,D,M,O,R,Y sao cho SEND + MORE = MONEY (S, M ≥ 1). Mô hình quy hoạch nhị phân thật sự.',
    summaryEn: 'Assign distinct digits 0-9 to S,E,N,D,M,O,R,Y so that SEND + MORE = MONEY (S, M >= 1), as a true binary integer program.',
    tables: [],
    scalars: [],
    excelGuide: {
      targetCell: 'Ô kiểm tra SEND + MORE − MONEY (hoặc bất kỳ ô hằng)',
      objective: 'Max',
      changingCells: 'Ma trận 8×10 nhị phân x_{L,d}',
      constraints: ['Mỗi chữ: Σ_d x = 1', 'Mỗi chữ số: Σ_L x ≤ 1', 'S ≥ 1, M ≥ 1', '1000S+100E+10N+D + 1000M+100O+10R+E = 10000M+1000O+100N+10E+Y'],
      keyFormulas: ['Giá trị chữ = SUMPRODUCT(x_row, {0..9})', '=SEND+MORE-MONEY = 0'],
      solverMethod: 'Simplex LP (Integer: binary)',
    },
    solve: () => solveCrypt(),
  },
  {
    id: 'ch70-p4',
    chapter: 70,
    code: 'Prob 70.4',
    titleVi: 'Lịch học của Jill (Classdata.xlsx)',
    titleEn: "Jill's Class Schedule (Classdata.xlsx)",
    category: 'capital_budgeting',
    summaryVi: '2 nửa học kỳ, mỗi nửa 4 môn, 5 khung giờ (tối đa 1 môn/khung), mỗi môn học tối đa 1 lần. Tối đa tổng giá trị.',
    summaryEn: 'Two half-semesters, 4 courses each, 5 time slots (<=1 course per slot), each course at most once. Maximize total value.',
    dataNoteVi: DATA_NOTE_UNVERIFIED + ' (Chỉ giá trị Môn 1 – khung 5 – HK1 = 5 theo đề.)',
    tables: [
      {
        key: 'prefs',
        label: 'Giá trị môn × khung giờ (HK1 slot1-5, HK2 slot1-5)',
        rowLabels: CLASS_ROWS.map((_, i) => `Môn ${i + 1}`),
        colLabels: CLASS_COLS,
        values: CLASS_ROWS.map((r) => [...r]),
        editable: true,
      },
    ],
    scalars: [{ key: 'coursesPerSem', label: 'Số môn mỗi nửa học kỳ', value: 4, step: 1 }],
    excelGuide: {
      targetCell: 'Total Value',
      objective: 'Max',
      changingCells: 'Ma trận 0/1 môn × khung giờ',
      constraints: ['binary', 'Mỗi nửa học kỳ = 4 môn', 'Mỗi khung ≤ 1', 'Mỗi môn ≤ 1'],
      keyFormulas: ['=SUMPRODUCT(Choice, Value)'],
      solverMethod: 'Simplex LP',
    },
    solve: solveClass,
  },
  {
    id: 'ch70-p5',
    chapter: 70,
    code: 'Prob 70.5',
    titleVi: 'Ngân sách vốn + Định dạng có điều kiện (=$A6=1)',
    titleEn: 'Capital Budgeting + Conditional Formatting Guide (=$A6=1)',
    category: 'capital_budgeting',
    summaryVi: 'Giải mô hình 20 dự án và tô vàng các hàng được chọn bằng Conditional Formatting: Use a formula → =$A6=1, áp dụng cho $A$6:$J$25, Fill = Yellow.',
    summaryEn: 'Solves the 20-project model and highlights chosen rows: Conditional Formatting formula =$A6=1 applied to $A$6:$J$25 with yellow fill.',
    tables: capTables(),
    scalars: [],
    excelGuide: {
      targetCell: 'Total NPV',
      objective: 'Max',
      changingCells: '$A$6:$A$25',
      constraints: ['$A$6:$A$25 = binary', 'E2:J2 <= E4:J4'],
      keyFormulas: [
        'Home → Conditional Formatting → New Rule → Use a formula to determine which cells to format',
        '=$A6=1  (áp dụng cho $A$6:$J$25, Format: Fill Yellow)',
      ],
      solverMethod: 'Simplex LP',
    },
    solve: (t, s) => solveCap(t, s, 'basic', true),
  },
  {
    id: 'ch70-p6',
    chapter: 70,
    code: 'Prob 70.6',
    titleVi: 'Số đồng xu tối thiểu để đổi 92 xu',
    titleEn: 'Minimum Coins for Change (92 Cents)',
    category: 'capital_budgeting',
    summaryVi: 'Quy hoạch nguyên: dùng Penny 1¢, Nickel 5¢, Dime 10¢, Quarter 25¢ (tùy chọn Half dollar 50¢). 92¢ → 3×25 + 1×10 + 1×5 + 2×1 = 7 đồng.',
    summaryEn: 'Integer LP with pennies, nickels, dimes, quarters (optional half dollars). 92c -> 7 coins.',
    tables: [],
    scalars: [
      { key: 'targetCents', label: 'Số xu cần đổi', value: 92, unit: '¢', step: 1 },
      { key: 'allowHalfDollar', label: 'Cho phép đồng 50¢ (0/1)', value: 0, step: 1 },
    ],
    excelGuide: {
      targetCell: 'Tổng số đồng',
      objective: 'Min',
      changingCells: 'Số đồng mỗi loại (số nguyên ≥ 0)',
      constraints: ['Changing cells = integer', 'SUMPRODUCT(coins, value) = 92'],
      keyFormulas: ['=SUM(coins)', '=SUMPRODUCT(coins,values)'],
      solverMethod: 'Simplex LP (Integer)',
    },
    solve: solveCoins,
  },
  {
    id: 'ch70-p7',
    chapter: 70,
    code: 'Prob 70.7',
    titleVi: 'Công ty dầu khí — 12 dự án khoan (Problem7data.xlsx)',
    titleEn: 'Oil Company 12 Drilling Projects (Problem7data.xlsx)',
    category: 'capital_budgeting',
    summaryVi: '12 dự án nhị phân, ngân sách $50M, tối đa NPV.',
    summaryEn: '12 binary projects, $50M budget, maximize NPV.',
    dataNoteVi: DATA_NOTE_UNVERIFIED,
    tables: [
      {
        key: 'projects',
        label: 'Dự án khoan: Chi phí, NPV ($M)',
        rowLabels: DRILL_ROWS.map((_, i) => `Project ${i + 1}`),
        colLabels: ['Chi phí', 'NPV'],
        values: DRILL_ROWS.map((r) => [...r]),
        editable: true,
      },
    ],
    scalars: [{ key: 'budget', label: 'Ngân sách', value: 50, unit: '$M', step: 1 }],
    excelGuide: {
      targetCell: 'Total NPV',
      objective: 'Max',
      changingCells: 'Do It? (12 ô nhị phân)',
      constraints: ['binary', 'Total Cost ≤ 50'],
      keyFormulas: ['=SUMPRODUCT(DoIt, NPV)', '=SUMPRODUCT(DoIt, Cost)'],
      solverMethod: 'Simplex LP',
    },
    solve: solveDrill,
  },
  {
    id: 'ch70-p8',
    chapter: 70,
    code: 'Prob 70.8',
    titleVi: 'Ba lô đi bộ đường dài — Knapsack (Problem8data.xlsx)',
    titleEn: 'Hiking Backpack Knapsack (Problem8data.xlsx)',
    category: 'capital_budgeting',
    summaryVi: 'Tối đa 26 lb, ít nhất 1 đồ uống (Water/Gatorade) và 1 đồ đạm (Cheese/Beef Jerky), tối đa tổng lợi ích.',
    summaryEn: 'Max 26 lbs, >=1 drink (Water/Gatorade), >=1 protein (Cheese/Beef Jerky), maximize benefit.',
    dataNoteVi: DATA_NOTE_UNVERIFIED,
    tables: [
      {
        key: 'items',
        label: 'Vật dụng: Trọng lượng (lb), Lợi ích, Là đồ uống (1/0), Là đồ đạm (1/0)',
        rowLabels: PACK_NAMES,
        colLabels: ['Trọng lượng', 'Lợi ích', 'Đồ uống', 'Đồ đạm'],
        values: PACK_ROWS.map((r) => [...r]),
        editable: true,
      },
    ],
    scalars: [
      { key: 'maxWeight', label: 'Trọng lượng tối đa', value: 26, unit: 'lb', step: 1 },
      { key: 'minDrink', label: 'Số đồ uống tối thiểu', value: 1, step: 1 },
      { key: 'minProtein', label: 'Số đồ đạm tối thiểu', value: 1, step: 1 },
    ],
    excelGuide: {
      targetCell: 'Total Benefit',
      objective: 'Max',
      changingCells: 'Take? (ô nhị phân)',
      constraints: ['binary', 'Weight ≤ 26', 'Water + Gatorade ≥ 1', 'Cheese + Beef Jerky ≥ 1'],
      keyFormulas: ['=SUMPRODUCT(Take, Benefit)', '=SUMPRODUCT(Take, Weight)'],
      solverMethod: 'Simplex LP',
    },
    solve: solvePack,
  },
  {
    id: 'ch70-p9',
    chapter: 70,
    code: 'Prob 70.9',
    titleVi: 'Vòng cổ hoàng gia — Tối đa doanh thu (Problem9data.xlsx)',
    titleEn: 'Royal Necklaces Revenue Maximization (Problem9data.xlsx)',
    category: 'capital_budgeting',
    summaryVi: 'Làm tối đa 3 vòng cổ (số nguyên) với lượng đá quý sẵn có, tối đa doanh thu.',
    summaryEn: 'Make at most 3 necklaces (integer counts) within the available jewels, maximizing revenue.',
    dataNoteVi: DATA_NOTE_UNVERIFIED,
    tables: [
      {
        key: 'necklaces',
        label: 'Kiểu vòng cổ: Doanh thu, Rubies, Emeralds, Sapphires, Diamonds',
        rowLabels: NECK_ROWS.map((_, i) => `Necklace ${i + 1}`),
        colLabels: ['Doanh thu', ...JEWEL_COLS],
        values: NECK_ROWS.map((r) => [...r]),
        editable: true,
      },
      {
        key: 'jewels',
        label: 'Đá quý sẵn có',
        rowLabels: ['Available'],
        colLabels: JEWEL_COLS,
        values: [[7, 8, 7, 8]],
        editable: true,
      },
    ],
    scalars: [{ key: 'maxNecklaces', label: 'Số vòng cổ tối đa', value: 3, step: 1 }],
    excelGuide: {
      targetCell: 'Total Revenue',
      objective: 'Max',
      changingCells: 'Số vòng cổ mỗi kiểu (số nguyên)',
      constraints: ['integer ≥ 0', 'Jewels used ≤ available', 'Total necklaces ≤ 3'],
      keyFormulas: ['=SUMPRODUCT(Made, Revenue)', '=SUMPRODUCT(Made, JewelCol)'],
      solverMethod: 'Simplex LP (Integer)',
    },
    solve: solveNeck,
  },
];
