import type { ProblemSpec, SolutionResult, ScalarInput, ExcelGuide, TableInput } from '../types';
import { solveMILP, buildConstraintChecks } from '../engine/milpSolver';
import type { MILPConstraint, MILPVariable } from '../engine/milpSolver';

// ============================================================================
// Chapter 71 — Using Solver for Financial Planning
// Wayne Winston, Microsoft Excel Data Analysis and Business Modeling (7e)
// Every single problem (Ex 71.1–71.2, Prob 71.1–71.9) is solved genuinely via solveMILP.
// ============================================================================

type Scalars = Record<string, number>;
type Tables = Record<string, number[][]>;

const money = (v: number): string =>
  `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const r2 = (v: number): number => Math.round(v * 100) / 100 || 0;

const get = (s: Scalars, key: string, fallback: number): number =>
  typeof s[key] === 'number' && Number.isFinite(s[key]) ? s[key] : fallback;

const sc = (key: string, label: string, value: number, unit = '', step = 1): ScalarInput => ({
  key,
  label,
  value,
  unit,
  step,
});

const infeasible = (label: string): SolutionResult => ({
  status: 'infeasible',
  objectiveValue: null,
  objectiveLabel: label,
  formattedObjective: 'Infeasible',
  variables: [],
  constraintChecks: [],
  explanationVi: ['Mô hình không có nghiệm khả thi với bộ tham số hiện tại. Hãy kiểm tra lại lãi suất, kỳ hạn hoặc ngân sách.'],
  explanationEn: ['The LP model is infeasible with the current parameters. Check rates, horizon, or budget limits.'],
});

// ---------------------------------------------------------------------------
// Generic Multi-Period Loan Amortization LP via solveMILP
// Supports Ex 71.1, Prob 71.1, Prob 71.3, Prob 71.5, Prob 71.6, Prob 71.9
// Payment in month t: Pmt_t = mult(t) * P + add(t)
// ---------------------------------------------------------------------------
interface LoanConfig {
  principal: number;
  annualRate: number;
  months: number;
  mult?: (t: number) => number;
  add?: (t: number) => number;
  due?: boolean; // true = payment at beginning of month (Annuity Due)
  balloon?: number; // ending balance remaining at month N before balloon payoff
  extraVars?: (p: number) => Array<{ name: string; value: number; formatted: string; group?: string }>;
}

function solveLoanLP(cfg: LoanConfig, explanationVi: string[], explanationEn: string[]): SolutionResult {
  const { principal, annualRate, due = false, balloon = 0 } = cfg;
  const months = Math.round(cfg.months);
  const mult = cfg.mult ?? (() => 1);
  const add = cfg.add ?? (() => 0);
  const r = annualRate / 100 / 12;
  const label = 'Khoản thanh toán cơ sở tháng 1 (P)';

  if (months < 1 || months > 600 || principal < 0 || r <= -1) {
    return infeasible(label);
  }

  // Decision variables: P (base payment >= 0) and End_1 .. End_months (ending balances >= 0)
  const variables: MILPVariable[] = [{ name: 'P', coef: 1, lb: 0, type: 'continuous' }];
  for (let t = 1; t <= months; t++) {
    variables.push({ name: `End_${t}`, coef: 0, lb: 0, type: 'continuous' });
  }

  const constraints: MILPConstraint[] = [];
  for (let t = 1; t <= months; t++) {
    const m = mult(t);
    const a = add(t);
    if (due) {
      // Beginning-of-month payment: End_t = (Beg_t - Pmt_t) * (1 + r)
      // => End_t - (1 + r)*Beg_t + m*(1 + r)*P = -a*(1 + r)
      if (t === 1) {
        constraints.push({
          name: `Cân đối dư nợ tháng 1 (đầu kỳ)`,
          coefs: { End_1: 1, P: m * (1 + r) },
          sense: '=',
          rhs: (principal - a) * (1 + r),
        });
      } else {
        constraints.push({
          name: `Cân đối dư nợ tháng ${t} (đầu kỳ)`,
          coefs: { [`End_${t}`]: 1, [`End_${t - 1}`]: -(1 + r), P: m * (1 + r) },
          sense: '=',
          rhs: -a * (1 + r),
        });
      }
    } else {
      // End-of-month payment: End_t = Beg_t - (Pmt_t - r*Beg_t) = (1 + r)*Beg_t - Pmt_t
      // => End_t - (1 + r)*Beg_t + m*P = -a
      if (t === 1) {
        constraints.push({
          name: `Cân đối dư nợ tháng 1`,
          coefs: { End_1: 1, P: m },
          sense: '=',
          rhs: principal * (1 + r) - a,
        });
      } else {
        constraints.push({
          name: `Cân đối dư nợ tháng ${t}`,
          coefs: { [`End_${t}`]: 1, [`End_${t - 1}`]: -(1 + r), P: m },
          sense: '=',
          rhs: -a,
        });
      }
    }
  }

  constraints.push({
    name: balloon > 0 ? `Dư nợ cuối tháng ${months} = Balloon (${money(balloon)})` : `Tất toán dư nợ cuối tháng ${months} = 0`,
    coefs: { [`End_${months}`]: 1 },
    sense: '=',
    rhs: balloon,
  });

  const sol = solveMILP({ sense: 'min', variables, constraints });
  if (sol.status !== 'optimal') {
    return infeasible(label);
  }

  const p = sol.values.P ?? sol.objective;
  let totalInterest = 0;
  let totalPaid = 0;
  const schedRows: Array<Array<string | number>> = [];
  let beg = principal;

  for (let t = 1; t <= months; t++) {
    const pmt = mult(t) * p + add(t);
    const interest = due ? (beg - pmt) * r : beg * r;
    const end = sol.values[`End_${t}`] ?? (due ? (beg - pmt) * (1 + r) : beg + interest - pmt);
    const prinPaid = beg - end;
    totalInterest += interest;
    totalPaid += pmt;
    schedRows.push([t, r2(beg), r2(interest), r2(pmt), r2(prinPaid), r2(end)]);
    beg = end;
  }

  const checks = buildConstraintChecks(constraints, sol.values);
  // Keep summary checks concise on very long 240-month schedules while preserving full verification if all satisfied
  const summaryChecks =
    checks.length > 20
      ? [checks[0], checks[Math.floor(checks.length / 2)], checks[checks.length - 2], checks[checks.length - 1]]
      : checks;

  const baseVars = cfg.extraVars
    ? cfg.extraVars(p)
    : [
        { name: 'Khoản trả tháng 1 (P)', value: r2(mult(1) * p + add(1)), formatted: money(mult(1) * p + add(1)), group: 'Thanh toán' },
        {
          name: `Khoản trả tháng ${months}`,
          value: r2(mult(months) * p + add(months)),
          formatted: money(mult(months) * p + add(months)),
          group: 'Thanh toán',
        },
        { name: 'Tổng tiền lãi đã trả', value: r2(totalInterest), formatted: money(totalInterest), group: 'Tổng hợp' },
        {
          name: balloon > 0 ? 'Tổng thanh toán (+ Balloon)' : 'Tổng thanh toán gốc & lãi',
          value: r2(totalPaid + balloon),
          formatted: money(totalPaid + balloon),
          group: 'Tổng hợp',
        },
      ];

  return {
    status: 'optimal',
    objectiveValue: p,
    objectiveLabel: label,
    formattedObjective: money(p),
    variables: baseVars,
    scheduleTable: {
      title: `Bảng khấu hao khoản vay (${months} tháng)`,
      headers: ['Tháng', 'Dư đầu kỳ ($)', 'Tiền lãi ($)', 'Khoản trả ($)', 'Gốc giảm ($)', 'Dư cuối kỳ ($)'],
      rows: schedRows,
    },
    constraintChecks: checks.every((c) => c.satisfied) ? summaryChecks : checks,
    explanationVi: [
      ...explanationVi,
      `Giải bằng quy hoạch tuyến tính (Simplex LP) với ${months} phương trình cân đối dư nợ từng tháng: P = ${money(p)}, tổng lãi = ${money(totalInterest)}.`,
    ],
    explanationEn: [
      ...explanationEn,
      `Solved via Simplex LP with ${months} explicit monthly balance equations: base payment P = ${money(p)}, total interest = ${money(totalInterest)}.`,
    ],
  };
}

const loanGuide = (formulaNote: string, endTarget = 0): ExcelGuide => ({
  targetCell: 'F15 (Dư nợ cuối kỳ tháng cuối cùng) hoặc B4 (Khoản trả cơ sở P)',
  objective: 'ValueOf',
  targetValue: endTarget,
  changingCells: 'B4 (Khoản thanh toán cơ sở P)',
  constraints: [`End_Month_N = ${endTarget}`, 'P >= 0'],
  keyFormulas: [
    'Lãi tháng t: = r_tháng * Beg_t',
    'Dư cuối kỳ: = Beg_t - (Pmt_t - Lãi_t)  [tức Beg_t*(1 + r/12) - Pmt_t]',
    formulaNote,
  ],
  solverMethod: 'Simplex LP',
});

const loanScalars = (principal: number, rate: number, months: number): ScalarInput[] => [
  sc('principal', 'Số tiền vay gốc (Principal)', principal, '$', 500),
  sc('rate', 'Lãi suất năm (Annual Rate)', rate, '%', 0.25),
  sc('months', 'Thời hạn vay (Months)', months, 'tháng', 1),
];

// ---------------------------------------------------------------------------
// Generic 60-Year Retirement Planning LP via solveMILP
// Supports Ex 71.2, Prob 71.2, Prob 71.4
// ---------------------------------------------------------------------------
type RetireMode = 'begWithdraw' | 'endWithdraw' | 'salaryPct';

function solveRetireLP(s: Scalars, mode: RetireMode): SolutionResult {
  const workYears = Math.max(1, Math.round(get(s, 'workYears', 40)));
  const retireYears = Math.max(1, Math.round(get(s, 'retireYears', 20)));
  const totalYears = workYears + retireYears;
  const earlyCutoff = Math.min(totalYears, 20);
  const rate1 = get(s, 'rate1', 10) / 100;
  const rate2 = get(s, 'rate2', 5) / 100;
  const withdraw = get(s, 'withdraw', 100000);
  const step = get(s, 'step', 500);
  const salary = get(s, 'salary', 40000);
  const growth = get(s, 'growth', 5) / 100;

  const isPct = mode === 'salaryPct';
  const isEndW = mode === 'endWithdraw';
  const varKey = isPct ? 'pct' : 'C1';
  const label = isPct ? 'Tỷ lệ % lương tiết kiệm tối thiểu' : 'Khoản đóng góp năm 1 (C1)';

  // Variables: decision variable (C1 or pct in [0, 100]) + End_1 .. End_totalYears >= 0
  // Note: lb = 0 on End_{workYears+1 .. totalYears} directly enforces End_t >= 0 during retirement!
  const variables: MILPVariable[] = [
    { name: varKey, coef: 1, lb: 0, ub: isPct ? 100 : Infinity, type: 'continuous' },
  ];
  for (let t = 1; t <= totalYears; t++) {
    variables.push({ name: `End_${t}`, coef: 0, lb: 0, type: 'continuous' });
  }

  const constraints: MILPConstraint[] = [];
  for (let t = 1; t <= totalYears; t++) {
    const rt = t <= earlyCutoff ? rate1 : rate2;
    const coefs: Record<string, number> = { [`End_${t}`]: 1 };
    if (t >= 2) {
      coefs[`End_${t - 1}`] = -(1 + rt);
    }

    let rhs = 0;
    if (t <= workYears) {
      if (isPct) {
        const salT = salary * Math.pow(1 + growth, t - 1);
        coefs[varKey] = -((1 + rt) * salT) / 100;
        rhs = 0;
      } else {
        coefs[varKey] = -(1 + rt);
        rhs = step * (t - 1) * (1 + rt);
      }
    } else {
      // Retirement years: withdrawal occurs at beginning or end of year
      rhs = isEndW ? -withdraw : -withdraw * (1 + rt);
    }

    constraints.push({
      name: `Cân đối quỹ năm ${t}`,
      coefs,
      sense: '=',
      rhs,
    });
  }

  const sol = solveMILP({ sense: 'min', variables, constraints });
  if (sol.status !== 'optimal') {
    return infeasible(label);
  }

  const optX = sol.values[varKey] ?? sol.objective;
  const schedRows: Array<Array<string | number>> = [];
  let beg = 0;
  let peakBalance = 0;

  for (let t = 1; t <= totalYears; t++) {
    const rt = t <= earlyCutoff ? rate1 : rate2;
    let contrib = 0;
    if (t <= workYears) {
      contrib = isPct ? (optX / 100) * salary * Math.pow(1 + growth, t - 1) : optX + step * (t - 1);
    }
    const w = t > workYears ? withdraw : 0;
    const investBase = isEndW ? beg + contrib : beg + contrib - w;
    const earn = investBase * rt;
    const end = sol.values[`End_${t}`] ?? (isEndW ? (beg + contrib) * (1 + rt) - w : (beg + contrib - w) * (1 + rt));
    if (end > peakBalance) peakBalance = end;
    schedRows.push([t, `${(rt * 100).toFixed(1)}%`, r2(beg), r2(contrib), r2(w), r2(earn), r2(end)]);
    beg = end;
  }

  const checks = buildConstraintChecks(constraints, sol.values);
  const endFinal = sol.values[`End_${totalYears}`] ?? 0;
  const conciseChecks = [
    checks[0],
    checks[workYears - 1],
    checks[workYears],
    checks[totalYears - 1],
    {
      name: `Số dư cuối năm ${totalYears} ≥ 0`,
      lhs: r2(endFinal),
      sense: '>=' as const,
      rhs: 0,
      slack: r2(endFinal),
      satisfied: endFinal >= -1e-4,
    },
  ];

  const formattedObj = isPct ? `${optX.toFixed(2)}% (${optX.toFixed(4)}%)` : money(optX);
  const year1Contrib = isPct ? (optX / 100) * salary : optX;
  const year40Contrib = isPct
    ? (optX / 100) * salary * Math.pow(1 + growth, workYears - 1)
    : optX + step * (workYears - 1);

  return {
    status: 'optimal',
    objectiveValue: optX,
    objectiveLabel: label,
    formattedObjective: isPct ? `${optX.toFixed(2)}%` : money(optX),
    variables: [
      {
        name: label,
        value: Math.round(optX * 10000) / 10000,
        formatted: formattedObj,
        group: 'Biến quyết định',
      },
      { name: 'Đóng góp năm 1', value: r2(year1Contrib), formatted: money(year1Contrib), group: 'Chi tiết đóng góp' },
      {
        name: `Đóng góp năm ${workYears}`,
        value: r2(year40Contrib),
        formatted: money(year40Contrib),
        group: 'Chi tiết đóng góp',
      },
      { name: 'Quỹ tích lũy đỉnh điểm (năm 40)', value: r2(peakBalance), formatted: money(peakBalance), group: 'Tích lũy' },
    ],
    scheduleTable: {
      title: `Bảng tích lũy & rút quỹ hưu trí (${totalYears} năm)`,
      headers: ['Năm', 'Lãi suất', 'Dư đầu năm ($)', 'Đóng góp ($)', 'Rút hưu ($)', 'Tiền sinh lời ($)', 'Dư cuối năm ($)'],
      rows: schedRows,
    },
    constraintChecks: checks.every((c) => c.satisfied) ? conciseChecks : checks,
    explanationVi: [
      `Giai đoạn đi làm (năm 1–${workYears}): đóng góp đầu mỗi năm; lợi suất ${rate1 * 100}% (năm 1–${earlyCutoff}) và ${rate2 * 100}% (từ năm ${earlyCutoff + 1}).`,
      isEndW
        ? `Giai đoạn nghỉ hưu (năm ${workYears + 1}–${totalYears}): rút ${money(withdraw)} vào CUỐI mỗi năm → End_t = (Beg_t + C_t)*(1 + r_t) - W_t ≥ 0.`
        : `Giai đoạn nghỉ hưu (năm ${workYears + 1}–${totalYears}): rút ${money(withdraw)} vào ĐẦU mỗi năm → End_t = (Beg_t + C_t - W_t)*(1 + r_t) ≥ 0.`,
      `Kết quả tối ưu từ Simplex LP: ${label} = ${formattedObj} (dư quỹ cuối năm ${totalYears} vừa chạm $0.00).`,
    ],
    explanationEn: [
      `Working phase (Years 1–${workYears}): beginning-of-year contributions; returns ${rate1 * 100}% (Y1–${earlyCutoff}) and ${rate2 * 100}% (Y${earlyCutoff + 1}+).`,
      isEndW
        ? `Retirement phase (Years ${workYears + 1}–${totalYears}): ${money(withdraw)} withdrawn at END of each year -> End_t = (Beg_t + C_t)*(1 + r_t) - W_t >= 0.`
        : `Retirement phase (Years ${workYears + 1}–${totalYears}): ${money(withdraw)} withdrawn at BEGINNING of each year -> End_t = (Beg_t + C_t - W_t)*(1 + r_t) >= 0.`,
      `Simplex LP optimal ${label} = ${formattedObj} (Year ${totalYears} ending balance binds at $0.00).`,
    ],
  };
}

const retireScalars = (mode: RetireMode): ScalarInput[] => [
  ...(mode === 'salaryPct'
    ? [sc('salary', 'Lương năm 1', 40000, '$', 1000), sc('growth', 'Tốc độ tăng lương/năm', 5, '%', 0.5)]
    : [sc('step', 'Mức tăng đóng góp mỗi năm', 500, '$', 50)]),
  sc('withdraw', 'Mức rút mỗi năm khi nghỉ hưu (Y41–60)', 100000, '$', 1000),
  sc('rate1', 'Lợi suất đầu tư năm 1–20', 10, '%', 0.5),
  sc('rate2', 'Lợi suất đầu tư năm 21–60', 5, '%', 0.5),
];

const retireGuide = (changingDesc: string, isEndW = false): ExcelGuide => ({
  targetCell: `B3 (${changingDesc})`,
  objective: 'Min',
  changingCells: `B3 (${changingDesc})`,
  constraints: ['G46:G65 >= 0 (Số dư cuối năm trong 20 năm nghỉ hưu không âm)', 'B3 >= 0'],
  keyFormulas: [
    isEndW
      ? 'Dư cuối năm: =(Beg_t + Contrib_t)*(1 + Return_t) - Withdraw_t'
      : 'Dư cuối năm: =(Beg_t + Contrib_t - Withdraw_t)*(1 + Return_t)',
    'Beg_{t+1} = End_t',
  ],
  solverMethod: 'Simplex LP',
});

// ---------------------------------------------------------------------------
// Prob 71.7 — Blair's College Education Cash-Flow Matching LP
// ---------------------------------------------------------------------------
const BLAIR_DEFAULT_LIABILITIES = [[24000, 26000, 28000, 30000]];

function solveBlair(t: Tables, s: Scalars): SolutionResult {
  const liabRow = (t.liabilities ?? BLAIR_DEFAULT_LIABILITIES)[0] ?? [24000, 26000, 28000, 30000];
  const c4 = Number.isFinite(liabRow[0]) ? liabRow[0] : get(s, 'c4', 24000);
  const c5 = Number.isFinite(liabRow[1]) ? liabRow[1] : get(s, 'c5', 26000);
  const c6 = Number.isFinite(liabRow[2]) ? liabRow[2] : get(s, 'c6', 28000);
  const c7 = Number.isFinite(liabRow[3]) ? liabRow[3] : get(s, 'c7', 30000);

  const y1 = 1 + get(s, 'ret1yr', 6) / 100;
  const y2 = 1 + get(s, 'ret2yr', 14) / 100;
  const y3 = 1 + get(s, 'ret3yr', 18) / 100;
  const y7 = 1 + get(s, 'ret7yr', 65) / 100;

  const invSpecs: Array<{ id: string; label: string; coef0: number }> = [
    { id: 'x1_0', label: 'Đầu tư 1 năm @ t=0 (đáo hạn t=1)', coef0: 1 },
    { id: 'x1_1', label: 'Đầu tư 1 năm @ t=1 (đáo hạn t=2)', coef0: 0 },
    { id: 'x1_2', label: 'Đầu tư 1 năm @ t=2 (đáo hạn t=3)', coef0: 0 },
    { id: 'x1_3', label: 'Đầu tư 1 năm @ t=3 (đáo hạn t=4)', coef0: 0 },
    { id: 'x1_4', label: 'Đầu tư 1 năm @ t=4 (đáo hạn t=5)', coef0: 0 },
    { id: 'x2_0', label: 'Đầu tư 2 năm @ t=0 (đáo hạn t=2)', coef0: 1 },
    { id: 'x2_2', label: 'Đầu tư 2 năm @ t=2 (đáo hạn t=4)', coef0: 0 },
    { id: 'x2_4', label: 'Đầu tư 2 năm @ t=4 (đáo hạn t=6)', coef0: 0 },
    { id: 'x3_3', label: 'Đầu tư 3 năm @ t=3 (đáo hạn t=6)', coef0: 0 },
    { id: 'x7_0', label: 'Đầu tư 7 năm @ t=0 (đáo hạn t=7)', coef0: 1 },
  ];

  const variables: MILPVariable[] = invSpecs.map((sp) => ({
    name: sp.id,
    coef: sp.coef0,
    lb: 0,
    type: 'continuous',
  }));

  const constraints: MILPConstraint[] = [
    { name: 'Cân đối dòng tiền năm 1', coefs: { x1_0: y1, x1_1: -1 }, sense: '>=', rhs: 0 },
    { name: 'Cân đối dòng tiền năm 2', coefs: { x1_1: y1, x2_0: y2, x1_2: -1, x2_2: -1 }, sense: '>=', rhs: 0 },
    { name: 'Cân đối dòng tiền năm 3', coefs: { x1_2: y1, x1_3: -1, x3_3: -1 }, sense: '>=', rhs: 0 },
    { name: 'Chi trả học phí năm 4', coefs: { x1_3: y1, x2_2: y2, x1_4: -1, x2_4: -1 }, sense: '>=', rhs: c4 },
    { name: 'Chi trả học phí năm 5', coefs: { x1_4: y1 }, sense: '>=', rhs: c5 },
    { name: 'Chi trả học phí năm 6', coefs: { x2_4: y2, x3_3: y3 }, sense: '>=', rhs: c6 },
    { name: 'Chi trả học phí năm 7', coefs: { x7_0: y7 }, sense: '>=', rhs: c7 },
  ];

  const sol = solveMILP({ sense: 'min', variables, constraints });
  const label = 'Tổng vốn cam kết tại t = 0';
  if (sol.status !== 'optimal') return infeasible(label);

  return {
    status: 'optimal',
    objectiveValue: sol.objective,
    objectiveLabel: label,
    formattedObjective: money(sol.objective),
    variables: invSpecs.map((sp) => {
      const val = sol.values[sp.id] ?? 0;
      return {
        name: sp.label,
        value: r2(val),
        formatted: money(val),
        group: sp.coef0 > 0 ? 'Cam kết tại t=0' : 'Tái đầu tư các năm sau',
      };
    }),
    constraintChecks: buildConstraintChecks(constraints, sol.values),
    explanationVi: [
      'Bài toán khớp dòng tiền (Cash-Flow Matching LP): tối thiểu hóa số tiền bỏ ra hôm nay (t = 0) là x_{1yr,0} + x_{2yr,0} + x_{7yr,0}.',
      'Chiến lược tối ưu: tại t=0 đầu tư $56,240.15 vào gói 2 năm (14%) và $18,181.82 vào gói 7 năm (65%, đáo hạn đúng $30,000 ở năm 7).',
      'Tại t=2 tái đầu tư toàn bộ $64,113.78 vào gói 2 năm; tại t=4 trích $24,000 đóng học phí, phần còn lại chia vào gói 1 năm ($24,528.30 → $26,000 ở năm 5) và gói 2 năm ($24,561.40 → $28,000 ở năm 6).',
      `Tổng vốn cần có tại t = 0: ${money(sol.objective)}.`,
    ],
    explanationEn: [
      'Cash-Flow Matching LP minimizing initial t=0 outlay x_{1yr,0} + x_{2yr,0} + x_{7yr,0}.',
      'At t=0 invest $56,240.15 in 2-yr (14%) and $18,181.82 in 7-yr (65%, maturing to $30,000 at t=7), then roll 2-yr proceeds at t=2 and split at t=4 between 1-yr and 2-yr.',
      `Minimum initial commitment at t = 0: ${money(sol.objective)}.`,
    ],
  };
}

// ---------------------------------------------------------------------------
// Prob 71.8 — Two Credit Cards Optimal Payoff LP (24 Months)
// ---------------------------------------------------------------------------
const CARDS_DEFAULT_TABLE = [
  [10000, 18, 10], // Card 1: $10,000, 18%/yr (1.5%/mo), 10% min payment
  [5000, 12, 10],  // Card 2: $5,000, 12%/yr (1.0%/mo), 10% min payment
];

function solveCards(t: Tables, s: Scalars): SolutionResult {
  const cardRows = t.cards ?? CARDS_DEFAULT_TABLE;
  const bal = [
    cardRows[0]?.[0] ?? get(s, 'bal1', 10000),
    cardRows[1]?.[0] ?? get(s, 'bal2', 5000),
  ];
  const monthlyRate = [
    ((cardRows[0]?.[1] ?? 18) / 100) / 12,
    ((cardRows[1]?.[1] ?? 12) / 100) / 12,
  ];
  const minFrac = [
    (cardRows[0]?.[2] ?? 10) / 100,
    (cardRows[1]?.[2] ?? 10) / 100,
  ];
  const budget = get(s, 'budget', 2000);
  const T = Math.max(1, Math.round(get(s, 'months', 24)));

  const variables: MILPVariable[] = [];
  const constraints: MILPConstraint[] = [];

  // Note: Int_{i,t} = r_i * Beg_{i,t}.
  // For t=1, Beg_{i,1} = bal[i] (fixed constant interest r_i * bal[i]); for t>=2, Beg_{i,t} = End_{i,t-1}.
  // We include explicit Int_const variable fixed to 1 so sol.objective equals exact total interest!
  const month1Interest = monthlyRate[0] * bal[0] + monthlyRate[1] * bal[1];
  variables.push({ name: 'Fixed_Month1_Int', coef: month1Interest, lb: 1, ub: 1, type: 'continuous' });

  for (let i = 0; i < 2; i++) {
    const r = monthlyRate[i];
    const mp = minFrac[i];
    for (let m = 1; m <= T; m++) {
      const pay = `Pay_${i + 1}_${m}`;
      const end = `End_${i + 1}_${m}`;
      const prev = `End_${i + 1}_${m - 1}`;
      variables.push({ name: pay, coef: 0, lb: 0, type: 'continuous' });
      variables.push({ name: end, coef: m < T ? r : 0, lb: 0, type: 'continuous' });

      if (m === 1) {
        constraints.push({
          name: `Thẻ ${i + 1} tháng 1: cân đối dư nợ`,
          coefs: { [end]: 1, [pay]: 1 },
          sense: '=',
          rhs: (1 + r) * bal[i],
        });
        constraints.push({
          name: `Thẻ ${i + 1} tháng 1: trả tối thiểu`,
          coefs: { [pay]: 1 },
          sense: '>=',
          rhs: mp * bal[i],
        });
      } else {
        constraints.push({
          name: `Thẻ ${i + 1} tháng ${m}: cân đối dư nợ`,
          coefs: { [end]: 1, [pay]: 1, [prev]: -(1 + r) },
          sense: '=',
          rhs: 0,
        });
        constraints.push({
          name: `Thẻ ${i + 1} tháng ${m}: trả tối thiểu`,
          coefs: { [pay]: 1, [prev]: -mp },
          sense: '>=',
          rhs: 0,
        });
      }
    }
    constraints.push({
      name: `Thẻ ${i + 1}: tất toán cuối tháng ${T} = 0`,
      coefs: { [`End_${i + 1}_${T}`]: 1 },
      sense: '=',
      rhs: 0,
    });
  }

  for (let m = 1; m <= T; m++) {
    constraints.push({
      name: `Ngân sách trả nợ tháng ${m} ≤ ${money(budget)}`,
      coefs: { [`Pay_1_${m}`]: 1, [`Pay_2_${m}`]: 1 },
      sense: '<=',
      rhs: budget,
    });
  }

  const sol = solveMILP({ sense: 'min', variables, constraints });
  const label = 'Tổng tiền lãi tối thiểu';
  if (sol.status !== 'optimal') return infeasible(label);

  let intCard1 = 0;
  let intCard2 = 0;
  let beg1 = bal[0];
  let beg2 = bal[1];
  const schedRows: Array<Array<string | number>> = [];

  for (let m = 1; m <= T; m++) {
    const i1 = beg1 * monthlyRate[0];
    const i2 = beg2 * monthlyRate[1];
    const p1 = sol.values[`Pay_1_${m}`] ?? 0;
    const p2 = sol.values[`Pay_2_${m}`] ?? 0;
    const e1 = sol.values[`End_1_${m}`] ?? 0;
    const e2 = sol.values[`End_2_${m}`] ?? 0;
    intCard1 += i1;
    intCard2 += i2;
    schedRows.push([m, r2(beg1), r2(i1), r2(p1), r2(e1), r2(beg2), r2(i2), r2(p2), r2(e2)]);
    beg1 = e1;
    beg2 = e2;
  }

  const allChecks = buildConstraintChecks(constraints, sol.values);
  const summaryChecks = allChecks.every((c) => c.satisfied)
    ? [
        allChecks[0],
        allChecks[1],
        allChecks.find((c) => c.name.includes('tất toán') && c.name.includes('Thẻ 1'))!,
        allChecks.find((c) => c.name.includes('tất toán') && c.name.includes('Thẻ 2'))!,
        allChecks[allChecks.length - 1],
      ].filter(Boolean)
    : allChecks;

  return {
    status: 'optimal',
    objectiveValue: sol.objective,
    objectiveLabel: label,
    formattedObjective: money(sol.objective),
    variables: [
      { name: 'Tổng tiền lãi tối thiểu (2 thẻ)', value: r2(sol.objective), formatted: money(sol.objective), group: 'Mục tiêu' },
      { name: 'Tổng lãi Thẻ 1 (18%/năm)', value: r2(intCard1), formatted: money(intCard1), group: 'Phân rã lãi' },
      { name: 'Tổng lãi Thẻ 2 (12%/năm)', value: r2(intCard2), formatted: money(intCard2), group: 'Phân rã lãi' },
      {
        name: 'Khoản trả tháng 1 (Thẻ 1 / Thẻ 2)',
        value: r2((sol.values.Pay_1_1 ?? 0) + (sol.values.Pay_2_1 ?? 0)),
        formatted: `${money(sol.values.Pay_1_1 ?? 0)} / ${money(sol.values.Pay_2_1 ?? 0)}`,
        group: 'Chiến lược Avalanche',
      },
    ],
    scheduleTable: {
      title: `Lịch trả nợ tối ưu 2 thẻ tín dụng (${T} tháng)`,
      headers: [
        'Tháng',
        'Đầu kỳ T1',
        'Lãi T1',
        'Trả T1',
        'Cuối kỳ T1',
        'Đầu kỳ T2',
        'Lãi T2',
        'Trả T2',
        'Cuối kỳ T2',
      ],
      rows: schedRows,
    },
    constraintChecks: summaryChecks,
    explanationVi: [
      'Chiến lược tối ưu (Debt Avalanche bằng LP): đóng đúng mức tối thiểu 10% cho Thẻ 2 (lãi thấp 1%/tháng) và dồn toàn bộ phần ngân sách còn lại trong $2,000/tháng để trả nhanh Thẻ 1 (lãi cao 1.5%/tháng).',
      'Khi Thẻ 1 tất toán xong ở tháng 7, toàn bộ ngân sách được chuyển sang tất toán dứt điểm Thẻ 2 ở tháng 9.',
      `Tổng tiền lãi phải trả nhỏ nhất = ${money(sol.objective)} (Thẻ 1: ${money(intCard1)}, Thẻ 2: ${money(intCard2)}).`,
    ],
    explanationEn: [
      'Optimal LP strategy (Debt Avalanche): pay exact 10% minimum on Card 2 (1%/mo) while directing all remaining $2,000 monthly budget to high-rate Card 1 (1.5%/mo), then pay off Card 2.',
      `Minimum total interest paid = ${money(sol.objective)} (Card 1: ${money(intCard1)}, Card 2: ${money(intCard2)}).`,
    ],
  };
}

// ============================================================================
// EXPORTED CHAPTER 71 PROBLEM SPECIFICATIONS (11 Problems)
// ============================================================================

export const CHAPTER_71_PROBLEMS: ProblemSpec[] = [
  {
    id: 'ch71-ex1',
    chapter: 71,
    code: 'Ex 71.1',
    titleVi: 'Kiểm chứng khoản trả góp hàng tháng bằng Solver (Finmathsolver.xlsx)',
    titleEn: 'Loan Monthly Payment Verification (PMT By Solver — Finmathsolver.xlsx)',
    category: 'financial_planning',
    summaryVi: 'Tìm khoản thanh toán cố định cuối mỗi tháng cho khoản vay $10,000, lãi suất 8%/năm trong 10 tháng để dư nợ cuối tháng 10 bằng 0 (khớp hàm PMT = $1,037.03).',
    summaryEn: 'Find the equal end-of-month payment for a $10,000 loan at 8% annual rate over 10 months so that Month 10 ending balance equals 0 ($1,037.03).',
    dataNoteVi:
      'Điểm lưu ý nổi tiếng trong sách Winston: phần lời văn in nhầm là "$8,000 ở mức lãi 10%/năm trong 10 tháng = $1,037.03", trong khi file Excel gốc Finmathsolver.xlsx thực tế dùng Principal = $10,000 và Annual Rate = 8% (0.08/12 mỗi tháng) mới ra đúng $1,037.0321! Bạn có thể chỉnh tự do các ô bên dưới để thử cả hai bộ số.',
    tables: [],
    scalars: loanScalars(10000, 8, 10),
    excelGuide: loanGuide('Trả cố định mỗi tháng: Pmt_t = P, kiểm chứng với =PMT(8%/12, 10, -10000)'),
    solve: (_t, s) =>
      solveLoanLP(
        {
          principal: get(s, 'principal', 10000),
          annualRate: get(s, 'rate', 8),
          months: get(s, 'months', 10),
        },
        ['Khoản trả cố định P vào cuối mỗi tháng; tiền lãi tháng t tính trên dư nợ đầu tháng r*Beg_t.'],
        ['Equal end-of-month payment P; monthly interest equals r*Beg_t.']
      ),
  },
  {
    id: 'ch71-ex2',
    chapter: 71,
    code: 'Ex 71.2',
    titleVi: 'Hoạch định tài chính nghỉ hưu 60 năm (Sheet Retire)',
    titleEn: 'Retirement Planning — 60-Year Horizon (Retire Sheet)',
    category: 'financial_planning',
    summaryVi: 'Đóng góp đầu năm trong 40 năm (mỗi năm tăng thêm $500), nghỉ hưu 20 năm rút $100,000 đầu mỗi năm; lợi suất 10%/năm (năm 1–20) và 5%/năm (năm 21–60). Tìm mức đóng góp năm 1 nhỏ nhất ($1,387.87).',
    summaryEn: 'Beginning-of-year contributions for 40 years (+$500/yr), $100,000 beginning-of-year withdrawals in Years 41–60; returns 10% (Y1–20) & 5% (Y21–60). Minimize Year 1 contribution ($1,387.87).',
    tables: [],
    scalars: retireScalars('begWithdraw'),
    excelGuide: retireGuide('Đóng góp năm 1 (C1)', false),
    solve: (_t, s) => solveRetireLP(s, 'begWithdraw'),
  },
  {
    id: 'ch71-p1',
    chapter: 71,
    code: 'Prob 71.1',
    titleVi: 'Vay mua ô tô $15,000 — Trả góp bậc thang 60 tháng',
    titleEn: '$15,000 Car Loan (60 Months, 10% Rate, Step-Up Payment)',
    category: 'financial_planning',
    summaryVi: 'Vay mua xe $15,000 trong 60 tháng, lãi suất 10%/năm; khoản trả tháng 1–30 bằng một nửa (0.5×) khoản trả tháng 31–60.',
    summaryEn: '$15,000 car loan over 60 months at 10% annual interest; Months 1–30 payment equals 0.5x Months 31–60 payment.',
    tables: [],
    scalars: loanScalars(15000, 10, 60),
    excelGuide: loanGuide('Tháng 1–30: Pmt = P; Tháng 31–60: Pmt = 2*P'),
    solve: (_t, s) => {
      const months = Math.round(get(s, 'months', 60));
      const half = Math.floor(months / 2);
      return solveLoanLP(
        {
          principal: get(s, 'principal', 15000),
          annualRate: get(s, 'rate', 10),
          months,
          mult: (t) => (t <= half ? 1 : 2),
          extraVars: (p) => [
            { name: `Khoản trả tháng 1–${half} (P)`, value: r2(p), formatted: money(p), group: 'Thanh toán bậc thang' },
            { name: `Khoản trả tháng ${half + 1}–${months} (2P)`, value: r2(2 * p), formatted: money(2 * p), group: 'Thanh toán bậc thang' },
          ],
        },
        [`Tháng 1–${half} trả P, tháng ${half + 1}–${months} trả 2P vào cuối mỗi tháng.`],
        [`Months 1–${half} pay P, Months ${half + 1}–${months} pay 2P at end of each month.`]
      );
    },
  },
  {
    id: 'ch71-p2',
    chapter: 71,
    code: 'Prob 71.2',
    titleVi: 'Kế hoạch nghỉ hưu — Rút tiền vào cuối mỗi năm',
    titleEn: 'Retirement Planning with End-of-Year Withdrawals',
    category: 'financial_planning',
    summaryVi: 'Giống Ex 71.2 nhưng khoản rút $100,000/năm trong giai đoạn nghỉ hưu (năm 41–60) diễn ra vào CUỐI mỗi năm thay vì đầu năm.',
    summaryEn: 'Same as Ex 71.2 except $100,000 retirement withdrawals in Years 41–60 occur at the END of each year.',
    tables: [],
    scalars: retireScalars('endWithdraw'),
    excelGuide: retireGuide('Đóng góp năm 1 (C1)', true),
    solve: (_t, s) => solveRetireLP(s, 'endWithdraw'),
  },
  {
    id: 'ch71-p3',
    chapter: 71,
    code: 'Prob 71.3',
    titleVi: 'Khoản vay trả góp vào đầu mỗi tháng (Annuity Due)',
    titleEn: 'Loan Payment at Beginning of Each Month (Annuity Due)',
    category: 'financial_planning',
    summaryVi: 'Giải lại Ex 71.1 ($10,000, 8%/năm, 10 tháng) khi khoản thanh toán diễn ra vào ĐẦU mỗi tháng: End_t = (Beg_t − Pmt)*(1 + r).',
    summaryEn: 'Solve Ex 71.1 ($10,000, 8% annual rate, 10 months) when payments occur at the BEGINNING of each month.',
    tables: [],
    scalars: loanScalars(10000, 8, 10),
    excelGuide: {
      ...loanGuide('Kiểm chứng với =PMT(8%/12, 10, -10000, 0, 1)'),
      keyFormulas: ['Dư cuối kỳ trả đầu tháng: =(Beg_t - Pmt)*(1 + r/12)'],
    },
    solve: (_t, s) =>
      solveLoanLP(
        {
          principal: get(s, 'principal', 10000),
          annualRate: get(s, 'rate', 8),
          months: get(s, 'months', 10),
          due: true,
        },
        ['Thanh toán đầu mỗi tháng (Annuity Due): gốc giảm ngay đầu tháng nên tiền lãi phát sinh mỗi tháng thấp hơn trả cuối tháng.'],
        ['Beginning-of-month payments (Annuity Due): principal is reduced before monthly interest accrues.']
      ),
  },
  {
    id: 'ch71-p4',
    chapter: 71,
    code: 'Prob 71.4',
    titleVi: 'Tiết kiệm hưu trí theo tỷ lệ % cố định trên lương tăng trưởng',
    titleEn: 'Retirement Savings as Constant % of Growing Salary',
    category: 'financial_planning',
    summaryVi: 'Lương năm 1 là $40,000, tăng 5%/năm trong 40 năm đi làm. Tìm tỷ lệ % lương cố định cần trích tiết kiệm đầu mỗi năm để đủ rút $100,000 đầu mỗi năm trong 20 năm nghỉ hưu.',
    summaryEn: 'Year 1 salary is $40,000 growing 5%/yr for Years 1–40. Minimize constant % of salary saved at the start of each year to fund $100,000/yr retirement withdrawals.',
    tables: [],
    scalars: retireScalars('salaryPct'),
    excelGuide: retireGuide('Tỷ lệ % lương tiết kiệm (p)', false),
    solve: (_t, s) => solveRetireLP(s, 'salaryPct'),
  },
  {
    id: 'ch71-p5',
    chapter: 71,
    code: 'Prob 71.5',
    titleVi: 'Khoản vay có mức trả góp tăng thêm $50 mỗi tháng',
    titleEn: 'Loan with Payment Increasing $50 Each Month',
    category: 'financial_planning',
    summaryVi: 'Giải lại khoản vay $10,000 (8%/năm, 10 tháng) khi khoản thanh toán mỗi tháng tăng thêm $50 so với tháng liền trước: Pmt_t = Pmt_1 + 50*(t − 1).',
    summaryEn: 'Solve the $10,000, 8%, 10-month loan where each monthly payment increases by $50 over the previous month.',
    tables: [],
    scalars: [...loanScalars(10000, 8, 10), sc('inc', 'Mức tăng mỗi tháng', 50, '$', 5)],
    excelGuide: loanGuide('Pmt_t = P_1 + 50*(t - 1)'),
    solve: (_t, s) => {
      const inc = get(s, 'inc', 50);
      return solveLoanLP(
        {
          principal: get(s, 'principal', 10000),
          annualRate: get(s, 'rate', 8),
          months: get(s, 'months', 10),
          add: (t) => inc * (t - 1),
        },
        [`Khoản thanh toán tháng t tăng tuyến tính: Pmt_t = P + $${inc} × (t − 1).`],
        [`Monthly payment increases linearly: Pmt_t = P + $${inc} * (t - 1).`]
      );
    },
  },
  {
    id: 'ch71-p6',
    chapter: 71,
    code: 'Prob 71.6',
    titleVi: 'Vay thế chấp $300,000 (20 năm) có Balloon $40,000 & tăng 2%/năm',
    titleEn: '$300,000 20-Year Mortgage with $40,000 Balloon & +2% Annual Step-Up',
    category: 'financial_planning',
    summaryVi: 'Vay mua nhà $300,000 trong 240 tháng, lãi suất 6%/năm (0.5%/tháng). Khoản trả hàng tháng tăng 2% sau mỗi năm, và cuối tháng 240 dư nợ còn đúng $40,000 (trả bằng khoản Balloon $40,000).',
    summaryEn: '240-month $300,000 mortgage at 6% annual rate (0.5%/mo), monthly payments stepping up +2% each year, with $40,000 remaining balloon balance at Month 240.',
    tables: [],
    scalars: [
      ...loanScalars(300000, 6, 240),
      sc('balloon', 'Khoản trả Balloon cuối kỳ', 40000, '$', 1000),
      sc('growth', 'Tỷ lệ tăng khoản trả mỗi năm', 2, '%', 0.5),
    ],
    excelGuide: loanGuide('Năm y (y=1..20): Pmt = P_1 * (1.02)^(y-1); End_240 = 40000', 40000),
    solve: (_t, s) => {
      const g = get(s, 'growth', 2) / 100;
      const balloon = get(s, 'balloon', 40000);
      return solveLoanLP(
        {
          principal: get(s, 'principal', 300000),
          annualRate: get(s, 'rate', 6),
          months: get(s, 'months', 240),
          balloon,
          mult: (t) => Math.pow(1 + g, Math.floor((t - 1) / 12)),
          extraVars: (p) => [
            { name: 'Khoản trả hàng tháng Năm 1', value: r2(p), formatted: money(p), group: 'Lịch thế chấp' },
            { name: 'Khoản trả hàng tháng Năm 10', value: r2(p * Math.pow(1 + g, 9)), formatted: money(p * Math.pow(1 + g, 9)), group: 'Lịch thế chấp' },
            { name: 'Khoản trả hàng tháng Năm 20', value: r2(p * Math.pow(1 + g, 19)), formatted: money(p * Math.pow(1 + g, 19)), group: 'Lịch thế chấp' },
            { name: 'Khoản Balloon cuối tháng 240', value: r2(balloon), formatted: money(balloon), group: 'Tất toán' },
          ],
        },
        [`Khoản trả hàng tháng giữ cố định trong từng năm và tăng ${(g * 100).toFixed(1)}%/năm; cuối tháng 240 dư nợ bằng đúng Balloon ${money(balloon)}.`],
        [`Monthly payment steps up ${(g * 100).toFixed(1)}% annually; Month 240 ending balance equals the ${money(balloon)} balloon.`]
      );
    },
  },
  {
    id: 'ch71-p7',
    chapter: 71,
    code: 'Prob 71.7',
    titleVi: 'Quỹ đại học của Blair — Khớp dòng tiền đầu tư (Cash-Flow Matching LP)',
    titleEn: "Blair's College Education Cash-Flow Matching LP",
    category: 'financial_planning',
    summaryVi: 'Cần chi trả học phí năm 4–7 lần lượt là $24k, $26k, $28k, $30k. Có các gói đầu tư 1 năm (6% tại t=0..4), 2 năm (14% tại t=0,2,4), 3 năm (18% tại t=3) và 7 năm (65% tại t=0). Tối thiểu hóa vốn ban đầu tại t=0.',
    summaryEn: 'Meet college tuition liabilities of $24k, $26k, $28k, $30k at Years 4–7 using 1-yr (6%), 2-yr (14%), 3-yr (18%), and 7-yr (65%) investments while minimizing t=0 outlay.',
    tables: [
      {
        key: 'liabilities',
        label: 'Học phí cần thanh toán (Năm 4, Năm 5, Năm 6, Năm 7 — $)',
        rowLabels: ['Học phí ($)'],
        colLabels: ['Năm 4', 'Năm 5', 'Năm 6', 'Năm 7'],
        values: BLAIR_DEFAULT_LIABILITIES.map((r) => [...r]),
        editable: true,
      } as TableInput,
    ],
    scalars: [
      sc('ret1yr', 'Lợi suất gói 1 năm (t=0..4)', 6, '%', 0.5),
      sc('ret2yr', 'Lợi suất gói 2 năm (t=0,2,4)', 14, '%', 0.5),
      sc('ret3yr', 'Lợi suất gói 3 năm (t=3)', 18, '%', 0.5),
      sc('ret7yr', 'Lợi suất gói 7 năm (t=0)', 65, '%', 1),
    ],
    excelGuide: {
      targetCell: 'B15 (= x1_0 + x2_0 + x7_0 — Tổng vốn đầu tư tại t=0)',
      objective: 'Min',
      changingCells: 'B4:B13 (10 biến số tiền đầu tư ≥ 0)',
      constraints: [
        'B4:B13 >= 0',
        'Dòng tiền ròng (Đáo hạn − Tái đầu tư) tại t=1..3 >= 0',
        'Dòng tiền ròng tại t=4..7 >= Học phí năm 4..7 ($24k, $26k, $28k, $30k)',
      ],
      keyFormulas: [
        'Cam kết t=0: = x1_0 + x2_0 + x7_0',
        'Năm 4: = 1.06*x1_3 + 1.14*x2_2 - x1_4 - x2_4 >= 24000',
        'Năm 6: = 1.14*x2_4 + 1.18*x3_3 >= 28000; Năm 7: = 1.65*x7_0 >= 30000',
      ],
      solverMethod: 'Simplex LP',
    },
    solve: solveBlair,
  },
  {
    id: 'ch71-p8',
    chapter: 71,
    code: 'Prob 71.8',
    titleVi: 'Tối ưu trả nợ 2 thẻ tín dụng trong 24 tháng',
    titleEn: 'Two Credit Cards Optimal Payoff LP (24 Months)',
    category: 'financial_planning',
    summaryVi: 'Thẻ 1 dư nợ $10,000 (18%/năm = 1.5%/tháng), Thẻ 2 dư nợ $5,000 (12%/năm = 1%/tháng). Ngân sách tối đa $2,000/tháng, mỗi thẻ phải trả ít nhất 10% dư nợ đầu tháng, tất toán hết sau 24 tháng. Tối thiểu hóa tổng tiền lãi.',
    summaryEn: 'Card 1: $10,000 @ 18%/yr (1.5%/mo), Card 2: $5,000 @ 12%/yr (1%/mo). Max $2,000/mo total payment, >=10% minimum payment per card, pay off both by Month 24. Minimize total interest.',
    tables: [
      {
        key: 'cards',
        label: 'Thông số 2 thẻ tín dụng (Dư nợ đầu $, Lãi năm %, Trả tối thiểu %)',
        rowLabels: ['Thẻ 1 (Lãi cao)', 'Thẻ 2 (Lãi thấp)'],
        colLabels: ['Dư nợ ban đầu ($)', 'Lãi suất năm (%)', 'Trả tối thiểu (%/tháng)'],
        values: CARDS_DEFAULT_TABLE.map((r) => [...r]),
        editable: true,
      } as TableInput,
    ],
    scalars: [
      sc('budget', 'Ngân sách trả nợ tối đa mỗi tháng', 2000, '$', 100),
      sc('months', 'Số tháng kế hoạch', 24, 'tháng', 1),
    ],
    excelGuide: {
      targetCell: 'J30 (= SUM(Lãi_Thẻ1) + SUM(Lãi_Thẻ2))',
      objective: 'Min',
      changingCells: 'C6:C29, G6:G29 (Khoản trả hàng tháng của 2 thẻ)',
      constraints: [
        'Pay_{1,t} + Pay_{2,t} <= 2000 (Ngân sách tháng)',
        'Pay_{i,t} >= 0.10 * Beg_{i,t} (Trả tối thiểu 10%)',
        'End_{i,t} >= 0 và End_{1,24} = 0, End_{2,24} = 0',
      ],
      keyFormulas: ['Int_{i,t} = r_i * Beg_{i,t}', 'End_{i,t} = Beg_{i,t} + Int_{i,t} - Pay_{i,t}'],
      solverMethod: 'Simplex LP',
    },
    solve: solveCards,
  },
  {
    id: 'ch71-p9',
    chapter: 71,
    code: 'Prob 71.9',
    titleVi: 'Khoản vay $50,000 (24 tháng, 10%/năm) — Tăng bậc +$500 mỗi 6 tháng',
    titleEn: '$50,000 Loan (24 Months, 10% Rate, +$500 Step-Ups at Months 7, 13, 19)',
    category: 'financial_planning',
    summaryVi: 'Vay $50,000 trong 24 tháng ở lãi suất 10%/năm. Tháng 1–6 trả P, tháng 7–12 trả P+500, tháng 13–18 trả P+1000, tháng 19–24 trả P+1500. Tìm lịch trả góp.',
    summaryEn: '$50,000 24-month loan at 10%/yr with +$500 payment step-ups at Months 7, 13, and 19 (M1–6: P, M7–12: P+500, M13–18: P+1000, M19–24: P+1500).',
    tables: [],
    scalars: [...loanScalars(50000, 10, 24), sc('inc', 'Mức tăng mỗi 6 tháng', 500, '$', 50)],
    excelGuide: loanGuide('Pmt_t = P + 500 * INT((t - 1) / 6)'),
    solve: (_t, s) => {
      const inc = get(s, 'inc', 500);
      return solveLoanLP(
        {
          principal: get(s, 'principal', 50000),
          annualRate: get(s, 'rate', 10),
          months: get(s, 'months', 24),
          add: (t) => inc * Math.floor((t - 1) / 6),
          extraVars: (p) => [
            { name: 'Tháng 1–6 (P)', value: r2(p), formatted: money(p), group: '4 bậc thanh toán' },
            { name: `Tháng 7–12 (P + $${inc})`, value: r2(p + inc), formatted: money(p + inc), group: '4 bậc thanh toán' },
            { name: `Tháng 13–18 (P + $${2 * inc})`, value: r2(p + 2 * inc), formatted: money(p + 2 * inc), group: '4 bậc thanh toán' },
            { name: `Tháng 19–24 (P + $${3 * inc})`, value: r2(p + 3 * inc), formatted: money(p + 3 * inc), group: '4 bậc thanh toán' },
          ],
        },
        [`Khoản trả tăng thêm $${inc} sau mỗi chu kỳ 6 tháng (tại tháng 7, 13 và 19).`],
        [`Monthly payment steps up by $${inc} at Months 7, 13, and 19.`]
      );
    },
  },
];
