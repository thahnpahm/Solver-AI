import type { ProblemSpec, SolutionResult, ExcelGuide, TableInput, ScalarInput } from '../types';
import {
  solveMILP,
  buildConstraintChecks,
  type MILPConstraint,
  type MILPVariable,
} from '../engine/milpSolver';

const fmtNum = (v: number, d = 0) =>
  v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const fmtUsd = (v: number, d = 0) => '$' + fmtNum(v, d);

function row(tables: Record<string, number[][]>, key: string, fallback: number[]): number[] {
  const m = tables[key];
  if (!m || m.length === 0) return [...fallback];
  const flat = m.length === 1 ? m[0] : m.map((r) => r[0]);
  return fallback.map((d, i) => (Number.isFinite(Number(flat[i])) ? Number(flat[i]) : d));
}

function mat(tables: Record<string, number[][]>, key: string, fallback: number[][]): number[][] {
  const m = tables[key];
  return fallback.map((r, i) =>
    r.map((d, j) => (Number.isFinite(Number(m?.[i]?.[j])) ? Number(m[i][j]) : d))
  );
}

function infeasible(label: string, msgVi: string, msgEn: string): SolutionResult {
  return {
    status: 'infeasible',
    objectiveValue: null,
    objectiveLabel: label,
    formattedObjective: 'Vô nghiệm',
    variables: [],
    constraintChecks: [],
    explanationVi: [msgVi],
    explanationEn: [msgEn],
  };
}

interface TransportOpts {
  objectiveLabel: string;
  supplyNames: string[];
  demandNames: string[];
  cost: number[][];
  supply: number[];
  demand: number[];
  unit: string; // e.g. 'đơn vị'
  currencyDecimals?: number;
  shortageCost?: number[]; // if present, shortage variables allowed
  targetCost?: number; // if present: value-of mode
  extraVi?: string[];
}

function solveTransport(o: TransportOpts): SolutionResult {
  const m = o.supplyNames.length;
  const n = o.demandNames.length;
  const dec = o.currencyDecimals ?? 0;
  const vn = (i: number, j: number) => `x_${i}_${j}`;
  const variables: MILPVariable[] = [];
  const isValueOf = o.targetCost !== undefined;
  for (let i = 0; i < m; i++)
    for (let j = 0; j < n; j++)
      variables.push({ name: vn(i, j), coef: isValueOf ? 0 : o.cost[i][j], lb: 0, type: 'continuous' });
  if (o.shortageCost)
    for (let j = 0; j < n; j++)
      variables.push({ name: `short_${j}`, coef: o.shortageCost[j], lb: 0, type: 'continuous' });

  const constraints: MILPConstraint[] = [];
  for (let i = 0; i < m; i++) {
    const coefs: Record<string, number> = {};
    for (let j = 0; j < n; j++) coefs[vn(i, j)] = 1;
    constraints.push({
      name: `Cung ${o.supplyNames[i]} (<= ${fmtNum(o.supply[i])})`,
      coefs,
      sense: '<=',
      rhs: o.supply[i],
    });
  }
  for (let j = 0; j < n; j++) {
    const coefs: Record<string, number> = {};
    for (let i = 0; i < m; i++) coefs[vn(i, j)] = 1;
    if (o.shortageCost) coefs[`short_${j}`] = 1;
    constraints.push({
      name: `Cầu ${o.demandNames[j]} (>= ${fmtNum(o.demand[j])})`,
      coefs,
      sense: '>=',
      rhs: o.demand[j],
    });
  }
  if (isValueOf) {
    const coefs: Record<string, number> = {};
    for (let i = 0; i < m; i++) for (let j = 0; j < n; j++) coefs[vn(i, j)] = o.cost[i][j];
    constraints.push({
      name: `Tổng chi phí = ${fmtUsd(o.targetCost!)}`,
      coefs,
      sense: '=',
      rhs: o.targetCost!,
    });
  }

  const sol = solveMILP({ sense: 'min', variables, constraints });
  if (sol.status !== 'optimal')
    return infeasible(
      o.objectiveLabel,
      'Không có phương án khả thi (tổng cung không đủ đáp ứng cầu hoặc chi phí mục tiêu không đạt được).',
      'No feasible shipping plan exists (supply insufficient or target cost unreachable).'
    );

  const ship: number[][] = Array.from({ length: m }, (_, i) =>
    Array.from({ length: n }, (_, j) => sol.values[vn(i, j)] ?? 0)
  );
  let totalCost = 0;
  for (let i = 0; i < m; i++) for (let j = 0; j < n; j++) totalCost += ship[i][j] * o.cost[i][j];
  const shortages = o.shortageCost ? o.demandNames.map((_, j) => sol.values[`short_${j}`] ?? 0) : [];
  const shortageTotal = o.shortageCost
    ? shortages.reduce((a, s, j) => a + s * o.shortageCost![j], 0)
    : 0;
  const objective = isValueOf ? totalCost : sol.objective;

  const checks = buildConstraintChecks(constraints, sol.values);
  const varResults = [];
  for (let i = 0; i < m; i++)
    for (let j = 0; j < n; j++)
      if (ship[i][j] > 1e-9)
        varResults.push({
          name: `${o.supplyNames[i]} → ${o.demandNames[j]}`,
          value: ship[i][j],
          formatted: `${fmtNum(ship[i][j], 2)} ${o.unit}`,
          group: 'Lượng vận chuyển',
        });
  shortages.forEach((s, j) => {
    if (s > 1e-9)
      varResults.push({
        name: `Thiếu hụt ${o.demandNames[j]}`,
        value: s,
        formatted: `${fmtNum(s, 2)} ${o.unit}`,
        group: 'Thiếu hụt',
      });
  });

  const rowsSched = o.supplyNames.map((s, i) => {
    const sent = ship[i].reduce((a, b) => a + b, 0);
    return [s, fmtNum(sent, 2), fmtNum(o.supply[i]), fmtNum(o.supply[i] - sent, 2)];
  });

  return {
    status: 'optimal',
    objectiveValue: objective,
    objectiveLabel: o.objectiveLabel,
    formattedObjective: fmtUsd(objective, dec),
    variables: varResults,
    matrixResult: {
      title: `Ma trận vận chuyển tối ưu (${o.unit})`,
      rowLabels: o.supplyNames,
      colLabels: o.demandNames,
      values: ship.map((r) => r.map((v) => Math.round(v * 1e4) / 1e4)),
    },
    scheduleTable: {
      title: 'Sử dụng năng lực cung',
      headers: ['Nguồn cung', 'Đã gửi', 'Công suất', 'Còn dư'],
      rows: rowsSched,
    },
    constraintChecks: checks,
    explanationVi: [
      isValueOf
        ? `Chế độ "Value Of": Solver tìm một phương án khả thi có tổng chi phí đúng bằng ${fmtUsd(o.targetCost!)} (hàm mục tiêu = 0, ràng buộc tổng chi phí = mục tiêu). Chi phí thực tế: ${fmtUsd(totalCost, dec)}.`
        : `Mô hình vận tải: biến x_ij = lượng chuyển từ nguồn i đến điểm cầu j; tối thiểu hóa SUMPRODUCT(chi phí, lượng chuyển) với tổng gửi đi ≤ cung và tổng nhận ≥ cầu.`,
      `Tổng chi phí: ${fmtUsd(objective, dec)}.` +
        (o.shortageCost ? ` Trong đó chi phí thiếu hụt: ${fmtUsd(shortageTotal, dec)}.` : ''),
      ...(o.extraVi ?? []),
    ],
    explanationEn: [
      `Transportation LP: minimize total cost subject to supply and demand constraints. Optimal objective: ${fmtUsd(objective, dec)}.`,
    ],
  };
}

// ---------------------------------------------------------------------------
// Shared data
// ---------------------------------------------------------------------------
const DRUG_PLANTS = ['Los Angeles', 'Atlanta', 'New York'];
const DRUG_REGIONS = ['East', 'Midwest', 'South', 'West'];
const DRUG_COST = [
  [5.0, 3.5, 4.2, 2.2],
  [3.2, 2.6, 1.8, 4.8],
  [2.5, 3.1, 3.3, 5.4],
];
const DRUG_SUPPLY = [10000, 12000, 14000];
const DRUG_DEMAND = [9000, 6000, 6000, 13000];

function drugTables(westDemand: number): TableInput[] {
  return [
    {
      key: 'cost',
      label: 'Chi phí sản xuất + vận chuyển mỗi đơn vị ($)',
      rowLabels: DRUG_PLANTS,
      colLabels: DRUG_REGIONS,
      values: DRUG_COST.map((r) => [...r]),
      editable: true,
    },
    {
      key: 'supply',
      label: 'Công suất các nhà máy',
      rowLabels: ['Công suất'],
      colLabels: DRUG_PLANTS,
      values: [[...DRUG_SUPPLY]],
      editable: true,
    },
    {
      key: 'demand',
      label: 'Nhu cầu các khu vực',
      rowLabels: ['Nhu cầu'],
      colLabels: DRUG_REGIONS,
      values: [[9000, 6000, 6000, westDemand]],
      editable: true,
    },
  ];
}

const DRUG_GUIDE: ExcelGuide = {
  targetCell: 'B12 (Tổng chi phí)',
  objective: 'Min',
  changingCells: 'B5:E7 (Lượng thuốc chuyển từ mỗi nhà máy đến mỗi khu vực)',
  constraints: [
    'F5:F7 <= H5:H7 (Tổng gửi đi <= công suất nhà máy)',
    'B8:E8 >= B10:E10 (Tổng nhận >= nhu cầu khu vực)',
    'B5:E7 >= 0 (Make Unconstrained Variables Non-Negative)',
  ],
  keyFormulas: [
    'B12 = SUMPRODUCT(B5:E7, B15:E17)',
    'F5 = SUM(B5:E5) ; B8 = SUM(B5:B7)  (có thể dùng AutoSum Alt + =)',
  ],
  solverMethod: 'Simplex LP',
};

function solveDrug(
  tables: Record<string, number[][]>,
  extra: Partial<TransportOpts> = {}
): SolutionResult {
  return solveTransport({
    objectiveLabel: 'Tổng chi phí sản xuất & phân phối tối thiểu',
    supplyNames: DRUG_PLANTS,
    demandNames: DRUG_REGIONS,
    cost: mat(tables, 'cost', DRUG_COST),
    supply: row(tables, 'supply', DRUG_SUPPLY),
    demand: row(tables, 'demand', DRUG_DEMAND),
    unit: 'đơn vị thuốc',
    currencyDecimals: 0,
    ...extra,
  });
}

// ---------------------------------------------------------------------------
// Problems
// ---------------------------------------------------------------------------
const PROB_P1_NAMES = ['Boston', 'Chicago', 'Dallas', 'Los Angeles', 'Miami'];
const P1_DIST = [
  [983, 0, 1205, 2112, 1390],
  [1815, 1205, 0, 801, 1332],
  [1539, 1390, 1369, 2757, 0],
];

const P3_PRICE = [45, 40, 38, 36, 39, 34];
const P3_TAX = [0.31, 0.4, 0.2, 0.4, 0.35, 0.18];
const P3_PROD = [8, 7, 6, 9, 7, 7];
const P3_DEMAND = [1, 2, 3, 4, 5, 6];
const P3_SHIP = [
  [3, 4, 5, 6, 7, 8],
  [5, 2, 6, 9, 10, 11],
  [4, 3, 1, 6, 8, 6],
  [5, 5, 7, 2, 5, 5],
  [6, 9, 6, 5, 3, 7],
  [7, 7, 8, 9, 10, 4],
];
const P6 = ['1', '2', '3', '4', '5', '6'];

const P4_SHIP = [
  [5000, 7000, 10000],
  [7000, 5000, 6000],
  [10000, 6000, 5000],
];
const P4_NAMES = ['Northern', 'Central', 'Southern'];

const P5_COST = [
  [1, 7, 5, 6],
  [7, 1.5, 10, 9],
  [8, 10, 2, 4],
];

export const CHAPTER_69_PROBLEMS: ProblemSpec[] = [
  {
    id: 'ch69-ex1',
    chapter: 69,
    code: 'Ex 69.1',
    titleVi: 'Sản xuất & phân phối thuốc (Transport.xlsx)',
    titleEn: 'Drug Company Production & Distribution (Transport.xlsx)',
    category: 'transportation',
    summaryVi:
      'Một công ty dược có 3 nhà máy (Los Angeles 10,000; Atlanta 12,000; New York 14,000) cung ứng cho 4 khu vực (East 9,000; Midwest 6,000; South 6,000; West 13,000). Cho chi phí sản xuất + vận chuyển mỗi đơn vị, tìm kế hoạch sản xuất/vận chuyển với tổng chi phí nhỏ nhất.',
    summaryEn:
      'A drug company has 3 plants (LA 10,000; Atlanta 12,000; NYC 14,000) serving 4 regions (East 9,000; Midwest 6,000; South 6,000; West 13,000). Find the minimum-cost production and shipping plan.',
    dataNoteVi: 'Kết quả theo sách: tổng chi phí tối thiểu $86,800. Có thể sửa chi phí, công suất, nhu cầu.',
    tables: drugTables(13000),
    scalars: [],
    excelGuide: DRUG_GUIDE,
    solve: (tables) =>
      solveDrug(tables, {
        extraVi: ['Phương án: LA→West 10,000; Atlanta→Midwest 3,000, South 6,000, West 3,000; NYC→East 9,000, Midwest 3,000 (tối ưu $86,800).'],
      }),
  },
  {
    id: 'ch69-p1',
    chapter: 69,
    code: 'Prob 69.1',
    titleVi: 'Truyền tải điện (Chicago, Dallas, Miami → 5 thành phố)',
    titleEn: 'Power Grid Transmission (Chicago, Dallas, Miami → 5 cities)',
    category: 'transportation',
    summaryVi:
      'Chicago, Dallas, Miami mỗi nơi phát tối đa 70,000 kWh; Boston, Chicago, Dallas, LA, Miami mỗi nơi cần 40,000 kWh. Chi phí truyền tải $4 cho mỗi 1,000 kWh trên 100 dặm. Tối thiểu hóa chi phí truyền tải.',
    summaryEn:
      'Chicago, Dallas and Miami can each generate 70,000 kWh; five cities each need 40,000 kWh. Shipping costs $4 per 1,000 kWh per 100 miles. Minimize transmission cost.',
    dataNoteVi: 'Chi phí/kWh = khoảng cách × rate / 100 / 1000 (rate = $4). Có thể sửa khoảng cách, cung, cầu và rate.',
    tables: [
      {
        key: 'dist',
        label: 'Khoảng cách (dặm)',
        rowLabels: ['Chicago', 'Dallas', 'Miami'],
        colLabels: PROB_P1_NAMES,
        values: P1_DIST.map((r) => [...r]),
        editable: true,
      },
      {
        key: 'supply',
        label: 'Công suất phát (kWh)',
        rowLabels: ['Công suất'],
        colLabels: ['Chicago', 'Dallas', 'Miami'],
        values: [[70000, 70000, 70000]],
        editable: true,
      },
      {
        key: 'demand',
        label: 'Nhu cầu (kWh)',
        rowLabels: ['Nhu cầu'],
        colLabels: PROB_P1_NAMES,
        values: [[40000, 40000, 40000, 40000, 40000]],
        editable: true,
      },
    ],
    scalars: [
      { key: 'rate', label: 'Chi phí cho 1,000 kWh trên 100 dặm', value: 4, unit: '$', step: 0.5 },
    ],
    excelGuide: {
      targetCell: 'Tổng chi phí truyền tải',
      objective: 'Min',
      changingCells: 'Ma trận kWh gửi từ 3 nhà máy tới 5 thành phố',
      constraints: ['Tổng gửi đi <= 70,000 mỗi nguồn', 'Tổng nhận >= 40,000 mỗi thành phố', 'Biến >= 0'],
      keyFormulas: ['Chi phí đơn vị = Khoảng cách*4/100/1000', 'Tổng chi phí = SUMPRODUCT(Lượng gửi, Khoảng cách)*4/100/1000'],
      solverMethod: 'Simplex LP',
    },
    solve: (tables, scalars) => {
      const rate = scalars.rate ?? 4;
      const dist = mat(tables, 'dist', P1_DIST);
      const cost = dist.map((r) => r.map((d) => (d * rate) / 100 / 1000));
      return solveTransport({
        objectiveLabel: 'Tổng chi phí truyền tải tối thiểu',
        supplyNames: ['Chicago', 'Dallas', 'Miami'],
        demandNames: PROB_P1_NAMES,
        cost,
        supply: row(tables, 'supply', [70000, 70000, 70000]),
        demand: row(tables, 'demand', [40000, 40000, 40000, 40000, 40000]),
        unit: 'kWh',
        currencyDecimals: 2,
      });
    },
  },
  {
    id: 'ch69-p2',
    chapter: 69,
    code: 'Prob 69.2',
    titleVi: 'Phân phối thuốc — nhạy cảm khi nhu cầu West tăng',
    titleEn: 'Drug Distribution Sensitivity (West demand change)',
    category: 'transportation',
    summaryVi:
      'Giải lại ví dụ Transport.xlsx khi nhu cầu khu vực West thay đổi. Mặc định đặt West = 15,000 (tăng 2,000 so với 13,000; tổng cầu 36,000 = tổng cung 36,000). Có thể nhập bất kỳ giá trị nào.',
    summaryEn:
      'Re-solve the Transport.xlsx example when West demand changes. Default West = 15,000 (+2,000; total demand 36,000 equals total supply).',
    dataNoteVi: 'West = 13,000 → $86,800; West = 15,000 → $97,400; West = 11,000 → $76,200. Nếu tổng cầu > 36,000 mô hình vô nghiệm.',
    tables: drugTables(15000),
    scalars: [],
    excelGuide: DRUG_GUIDE,
    solve: (tables) => solveDrug(tables),
  },
  {
    id: 'ch69-p3',
    chapter: 69,
    code: 'Prob 69.3',
    titleVi: 'Tối đa hóa lợi nhuận sau thuế toàn cầu (6 nhà máy × 6 thị trường)',
    titleEn: 'After-Tax Global Drug Profit Maximization (6 plants × 6 markets)',
    category: 'transportation',
    summaryVi:
      'Công ty dược có 6 nhà máy (công suất 6 triệu đơn vị mỗi nơi) bán cho 6 thị trường. Lợi nhuận sau thuế mỗi đơn vị từ nhà máy i đến thị trường j = (Giá bán_j − Chi phí SX_i − Vận chuyển_ij) × (1 − Thuế_i). Tối đa hóa tổng lợi nhuận sau thuế.',
    summaryEn:
      'Six plants (6M capacity each) serve six markets. After-tax unit profit = (Price_j − ProdCost_i − Ship_ij) × (1 − Tax_i). Maximize total after-tax profit.',
    dataNoteVi: 'Đơn vị: triệu đơn vị, lợi nhuận triệu USD. Bán tại thị trường j ≤ Nhu cầu_j. Tối ưu $420.55 triệu.',
    tables: [
      { key: 'price', label: 'Giá bán theo thị trường ($)', rowLabels: ['Giá bán'], colLabels: P6.map((x) => `Thị trường ${x}`), values: [[...P3_PRICE]], editable: true },
      { key: 'demand', label: 'Nhu cầu (triệu đơn vị)', rowLabels: ['Nhu cầu'], colLabels: P6.map((x) => `Thị trường ${x}`), values: [[...P3_DEMAND]], editable: true },
      { key: 'tax', label: 'Thuế suất theo nhà máy', rowLabels: ['Thuế suất'], colLabels: P6.map((x) => `Nhà máy ${x}`), values: [[...P3_TAX]], editable: true },
      { key: 'prod', label: 'Chi phí sản xuất ($/đơn vị)', rowLabels: ['Chi phí SX'], colLabels: P6.map((x) => `Nhà máy ${x}`), values: [[...P3_PROD]], editable: true },
      { key: 'ship', label: 'Chi phí vận chuyển ($/đơn vị)', rowLabels: P6.map((x) => `Nhà máy ${x}`), colLabels: P6.map((x) => `Thị trường ${x}`), values: P3_SHIP.map((r) => [...r]), editable: true },
    ],
    scalars: [{ key: 'capacity', label: 'Công suất mỗi nhà máy', value: 6, unit: 'triệu đơn vị', step: 1 }],
    excelGuide: {
      targetCell: 'Tổng lợi nhuận sau thuế',
      objective: 'Max',
      changingCells: 'Ma trận 6x6 số đơn vị chuyển từ nhà máy đến thị trường',
      constraints: ['Tổng sản xuất mỗi nhà máy <= 6', 'Tổng bán mỗi thị trường <= Nhu cầu', 'Biến >= 0'],
      keyFormulas: ['LN đơn vị = (Giá - ChiPhíSX - VậnChuyển)*(1-Thuế)', 'Tổng = SUMPRODUCT(LượngChuyển, LợiNhuậnĐơnVị)'],
      solverMethod: 'Simplex LP',
    },
    solve: (tables, scalars): SolutionResult => {
      const price = row(tables, 'price', P3_PRICE);
      const demand = row(tables, 'demand', P3_DEMAND);
      const tax = row(tables, 'tax', P3_TAX);
      const prod = row(tables, 'prod', P3_PROD);
      const ship = mat(tables, 'ship', P3_SHIP);
      const cap = scalars.capacity ?? 6;
      const vn = (i: number, j: number) => `x_${i}_${j}`;
      const unitProfit = ship.map((r, i) => r.map((s, j) => (price[j] - prod[i] - s) * (1 - tax[i])));
      const variables: MILPVariable[] = [];
      for (let i = 0; i < 6; i++)
        for (let j = 0; j < 6; j++)
          variables.push({ name: vn(i, j), coef: unitProfit[i][j], lb: 0, type: 'continuous' });
      const constraints: MILPConstraint[] = [];
      for (let i = 0; i < 6; i++) {
        const coefs: Record<string, number> = {};
        for (let j = 0; j < 6; j++) coefs[vn(i, j)] = 1;
        constraints.push({ name: `Công suất nhà máy ${i + 1} (<= ${cap})`, coefs, sense: '<=', rhs: cap });
      }
      for (let j = 0; j < 6; j++) {
        const coefs: Record<string, number> = {};
        for (let i = 0; i < 6; i++) coefs[vn(i, j)] = 1;
        constraints.push({ name: `Nhu cầu thị trường ${j + 1} (<= ${demand[j]})`, coefs, sense: '<=', rhs: demand[j] });
      }
      const sol = solveMILP({ sense: 'max', variables, constraints });
      if (sol.status !== 'optimal') return infeasible('Lợi nhuận sau thuế tối đa', 'Vô nghiệm.', 'Infeasible.');
      const x = Array.from({ length: 6 }, (_, i) => Array.from({ length: 6 }, (_, j) => sol.values[vn(i, j)] ?? 0));
      const vars = [];
      for (let i = 0; i < 6; i++)
        for (let j = 0; j < 6; j++)
          if (x[i][j] > 1e-9)
            vars.push({
              name: `Nhà máy ${i + 1} → Thị trường ${j + 1}`,
              value: x[i][j],
              formatted: `${fmtNum(x[i][j], 3)} triệu đơn vị`,
              group: 'Lượng vận chuyển',
            });
      return {
        status: 'optimal',
        objectiveValue: sol.objective,
        objectiveLabel: 'Lợi nhuận sau thuế tối đa (triệu USD)',
        formattedObjective: `$${fmtNum(sol.objective, 2)} triệu`,
        variables: vars,
        matrixResult: {
          title: 'Ma trận vận chuyển tối ưu (triệu đơn vị)',
          rowLabels: P6.map((v) => `Nhà máy ${v}`),
          colLabels: P6.map((v) => `Thị trường ${v}`),
          values: x.map((r) => r.map((v) => Math.round(v * 1e4) / 1e4)),
        },
        constraintChecks: buildConstraintChecks(constraints, sol.values),
        explanationVi: [
          'Lợi nhuận đơn vị sau thuế = (Giá − Chi phí SX − Vận chuyển) × (1 − Thuế). Mọi lợi nhuận đơn vị đều dương nên tổng cầu 21 triệu được đáp ứng tối đa trong giới hạn công suất.',
          `Tổng lợi nhuận sau thuế tối ưu: $${fmtNum(sol.objective, 4)} triệu.`,
        ],
        explanationEn: [`Maximum after-tax profit: $${fmtNum(sol.objective, 4)} million.`],
      };
    },
  },
  {
    id: 'ch69-p4',
    chapter: 69,
    code: 'Prob 69.4',
    titleVi: 'Phân phối nước California & chi phí thiếu hụt',
    titleEn: 'California Water Distribution & Shortage Cost',
    category: 'transportation',
    summaryVi:
      'Bắc, Trung, Nam California cần mỗi nơi 100 tỷ gallon/ngày; cung: 120, 120, 40. Cho chi phí vận chuyển mỗi tỷ gallon và chi phí thiếu hụt (6,000; 5,500; 9,000). Tối thiểu hóa tổng chi phí vận chuyển + thiếu hụt.',
    summaryEn:
      'Northern, Central, Southern California each need 100 B gal; supplies 120, 120, 40. Minimize shipping + shortage cost.',
    dataNoteVi: 'Sách ghi "$10,0000" là lỗi đánh máy, đúng là $10,000. Tối ưu $1,580,000 (Central thiếu 40).',
    tables: [
      { key: 'ship', label: 'Chi phí vận chuyển ($/tỷ gallon)', rowLabels: P4_NAMES, colLabels: P4_NAMES, values: P4_SHIP.map((r) => [...r]), editable: true },
      { key: 'supply', label: 'Cung (tỷ gallon)', rowLabels: ['Cung'], colLabels: P4_NAMES, values: [[120, 120, 40]], editable: true },
      { key: 'demand', label: 'Cầu (tỷ gallon)', rowLabels: ['Cầu'], colLabels: P4_NAMES, values: [[100, 100, 100]], editable: true },
      { key: 'shortage', label: 'Chi phí thiếu hụt ($/tỷ gallon)', rowLabels: ['Thiếu hụt'], colLabels: P4_NAMES, values: [[6000, 5500, 9000]], editable: true },
    ],
    scalars: [],
    excelGuide: {
      targetCell: 'Tổng chi phí vận chuyển + thiếu hụt',
      objective: 'Min',
      changingCells: 'Ma trận 3x3 lượng nước chuyển + 3 ô thiếu hụt',
      constraints: ['Tổng gửi đi <= cung', 'Nước nhận + thiếu hụt >= 100', 'Biến >= 0'],
      keyFormulas: ['Tổng = SUMPRODUCT(Ship,Cost) + SUMPRODUCT(Shortage,ShortageCost)'],
      solverMethod: 'Simplex LP',
    },
    solve: (tables) =>
      solveTransport({
        objectiveLabel: 'Tổng chi phí vận chuyển + thiếu hụt tối thiểu',
        supplyNames: P4_NAMES,
        demandNames: P4_NAMES,
        cost: mat(tables, 'ship', P4_SHIP),
        supply: row(tables, 'supply', [120, 120, 40]),
        demand: row(tables, 'demand', [100, 100, 100]),
        shortageCost: row(tables, 'shortage', [6000, 5500, 9000]),
        unit: 'tỷ gallon',
        currencyDecimals: 0,
      }),
  },
  {
    id: 'ch69-p5',
    chapter: 69,
    code: 'Prob 69.5',
    titleVi: 'Cửa hàng phần cứng — máy cắt cỏ (Figure 69-3)',
    titleEn: 'Hardware Store Riding Mowers (Figure 69-3)',
    category: 'transportation',
    summaryVi:
      'Cửa hàng có 50 máy cắt cỏ ở mỗi kho Houston, Dallas, San Antonio và cần bán 35 máy tại mỗi thành phố Houston, Dallas, San Antonio, Austin. Tối thiểu hóa chi phí vận chuyển.',
    summaryEn: '50 mowers at each of 3 warehouses; 35 sold in each of 4 cities. Minimize shipping cost.',
    dataNoteVi: 'Ma trận chi phí theo dữ liệu tham khảo của Figure 69-3 — hãy đối chiếu với sách và sửa nếu khác. Tối ưu $352.50.',
    tables: [
      { key: 'cost', label: 'Chi phí vận chuyển mỗi máy ($)', rowLabels: ['Houston', 'Dallas', 'San Antonio'], colLabels: ['Houston', 'Dallas', 'San Antonio', 'Austin'], values: P5_COST.map((r) => [...r]), editable: true },
      { key: 'supply', label: 'Tồn kho', rowLabels: ['Tồn kho'], colLabels: ['Houston', 'Dallas', 'San Antonio'], values: [[50, 50, 50]], editable: true },
      { key: 'demand', label: 'Nhu cầu', rowLabels: ['Nhu cầu'], colLabels: ['Houston', 'Dallas', 'San Antonio', 'Austin'], values: [[35, 35, 35, 35]], editable: true },
    ],
    scalars: [],
    excelGuide: {
      targetCell: 'Tổng chi phí vận chuyển',
      objective: 'Min',
      changingCells: 'Ma trận 3x4 số máy chuyển',
      constraints: ['Tổng gửi <= 50 mỗi kho', 'Tổng nhận >= 35 mỗi thành phố', 'Biến >= 0'],
      keyFormulas: ['Tổng = SUMPRODUCT(Ship, Cost)'],
      solverMethod: 'Simplex LP',
    },
    solve: (tables) =>
      solveTransport({
        objectiveLabel: 'Tổng chi phí vận chuyển tối thiểu',
        supplyNames: ['Houston', 'Dallas', 'San Antonio'],
        demandNames: ['Houston', 'Dallas', 'San Antonio', 'Austin'],
        cost: mat(tables, 'cost', P5_COST),
        supply: row(tables, 'supply', [50, 50, 50]),
        demand: row(tables, 'demand', [35, 35, 35, 35]),
        unit: 'máy',
        currencyDecimals: 2,
      }),
  },
  {
    id: 'ch69-p6',
    chapter: 69,
    code: 'Prob 69.6',
    titleVi: 'Dùng AutoSum (Alt + =) trong mô hình vận tải',
    titleEn: 'Using AutoSum (Alt + =) in Transportation Models',
    category: 'transportation',
    summaryVi:
      'Hướng dẫn dùng AutoSum để tạo nhanh các công thức SUM của Supply Sent và Demand Received: chọn vùng gồm ma trận thay đổi cộng thêm hàng và cột tổng để trống, nhấn Alt + = một lần. Bên dưới là mô hình Transport.xlsx được giải trực tiếp.',
    summaryEn:
      'Use AutoSum (Alt + =) to create all row/column SUM formulas of the transportation grid at once. The Transport.xlsx model is solved live below.',
    dataNoteVi: 'Mẹo: chọn vùng B5:F8 (gồm ma trận B5:E7, cột tổng F5:F7 trống và hàng tổng B8:E8 trống) rồi nhấn Alt + = → Excel điền toàn bộ SUM cùng lúc.',
    tables: drugTables(13000),
    scalars: [],
    excelGuide: {
      ...DRUG_GUIDE,
      keyFormulas: [
        'Chọn B5:F8 → Alt + = (AutoSum) tạo F5:F7 = SUM(B5:E5) và B8:E8 = SUM(B5:B7)',
        'B12 = SUMPRODUCT(B5:E7, B15:E17)',
      ],
    },
    solve: (tables) =>
      solveDrug(tables, {
        extraVi: [
          'Mẹo AutoSum: chọn B5:F8 (có sẵn ô trống cột tổng F và hàng tổng 8) rồi nhấn Alt + = một lần để tạo tất cả công thức Supply Sent (F5:F7) và Demand Received (B8:E8).',
        ],
      }),
  },
  {
    id: 'ch69-p7',
    chapter: 69,
    code: 'Prob 69.7',
    titleVi: 'Solver "Value Of" — chi phí mục tiêu $90,000',
    titleEn: 'Solver "Value Of" — target cost $90,000',
    category: 'transportation',
    summaryVi:
      'Dùng mô hình phân phối thuốc, tìm một kế hoạch vận chuyển khả thi có tổng chi phí đúng bằng $90,000 (Set Objective → Value Of 90000).',
    summaryEn: 'Find a feasible shipping plan for the drug model whose total cost equals exactly $90,000 (Solver Value Of).',
    dataNoteVi: 'Tối ưu là $86,800 nên $90,000 là khả thi; có nhiều phương án thỏa mãn, Solver trả về một trong số đó.',
    tables: drugTables(13000),
    scalars: [{ key: 'targetCost', label: 'Chi phí mục tiêu (Value Of)', value: 90000, unit: '$', step: 1000 }],
    excelGuide: {
      ...DRUG_GUIDE,
      objective: 'ValueOf',
      targetValue: 90000,
      constraints: [...DRUG_GUIDE.constraints],
    },
    solve: (tables, scalars) => solveDrug(tables, { targetCost: scalars.targetCost ?? 90000 }),
  },
];

export type { TableInput, ScalarInput };
