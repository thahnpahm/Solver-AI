import type { ProblemSpec, SolutionResult } from '../types';
import {
  solveMILP,
  buildConstraintChecks,
  type MILPConstraint,
  type MILPVariable,
} from '../engine/milpSolver';

const DAYS_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAYS_VI = [
  'Thứ 2 (Mon)',
  'Thứ 3 (Tue)',
  'Thứ 4 (Wed)',
  'Thứ 5 (Thu)',
  'Thứ 6 (Fri)',
  'Thứ 7 (Sat)',
  'CN (Sun)',
];

const DEFAULT_BANK24_REQ = [17, 13, 15, 17, 9, 9, 12];

function getRowValues(
  tables: Record<string, number[][]>,
  key: string,
  fallback: number[]
): number[] {
  const mat = tables[key];
  if (!mat || mat.length === 0) return [...fallback];
  if (mat.length === 1 && mat[0].length >= fallback.length) {
    return fallback.map((defVal, idx) => {
      const v = Number(mat[0][idx]);
      return Number.isFinite(v) ? v : defVal;
    });
  }
  if (mat.length >= fallback.length && mat[0].length >= 1) {
    return fallback.map((defVal, idx) => {
      const v = Number(mat[idx]?.[0]);
      return Number.isFinite(v) ? v : defVal;
    });
  }
  return fallback.map((defVal, idx) => {
    const v = Number(mat[0]?.[idx]);
    return Number.isFinite(v) ? v : defVal;
  });
}

function formatUsd(val: number, decimals = 0): string {
  return (
    '$' +
    val.toLocaleString('en-US', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    })
  );
}

function buildConsecutiveShiftMatrix(consecDays: number): number[][] {
  // rows = shift start day s (0..6), cols = active day d (0..6)
  const mat: number[][] = Array.from({ length: 7 }, () => Array(7).fill(0));
  for (let s = 0; s < 7; s++) {
    for (let k = 0; k < consecDays; k++) {
      mat[s][(s + k) % 7] = 1;
    }
  }
  return mat;
}

export const CHAPTER_68_PROBLEMS: ProblemSpec[] = [
  // =========================================================================
  // 1. Ex 68.1: Bank 24 Workforce Scheduling (Bank24.xlsx)
  // =========================================================================
  {
    id: 'ch68-ex1',
    chapter: 68,
    code: 'Ex 68.1',
    titleVi: 'Lập lịch nhân sự Ngân hàng Bank 24 (Bank24.xlsx)',
    titleEn: 'Bank 24 Workforce Scheduling (Bank24.xlsx)',
    category: 'workforce',
    summaryVi:
      'Ngân hàng Bank 24 xử lý séc 7 ngày/tuần. Mỗi nhân viên làm việc 5 ngày liên tiếp và nghỉ 2 ngày liên tiếp (ví dụ: bắt đầu Thứ 2 sẽ làm Thứ 2–Thứ 6, nghỉ Thứ 7–CN). Hãy xác định số nhân viên bắt đầu ca vào mỗi ngày trong tuần để tối thiểu hóa tổng số nhân viên cần thuê mà vẫn đáp ứng đủ nhu cầu nhân sự mỗi ngày.',
    summaryEn:
      'Bank 24 processes checks 7 days a week. Each employee works 5 consecutive days and receives 2 consecutive days off. Determine how many employees should start their 5-day shift on each day (Mon–Sun) to minimize total workforce size while meeting daily staffing requirements.',
    dataNoteVi:
      'Dữ liệu gốc từ file Bank24.xlsx của Wayne Winston (7th Edition): Nhu cầu Thứ 2 → CN lần lượt là [17, 13, 15, 17, 9, 9, 12]. Cận dưới lý thuyết là 92/5 = 18.4 người; với ràng buộc nguyên (Integer), Bank 24 cần tối thiểu đúng 20 nhân viên. Bài toán có nhiều phương án tối ưu cùng 20 người (ví dụ sách: [1, 3, 0, 4, 1, 2, 9]).',
    tables: [
      {
        key: 'dailyReq',
        label: 'Nhu cầu nhân sự tối thiểu mỗi ngày (Bank24.xlsx)',
        rowLabels: ['Nhân viên cần có'],
        colLabels: DAYS_VI,
        values: [[...DEFAULT_BANK24_REQ]],
        editable: true,
      },
    ],
    scalars: [
      {
        key: 'integerMode',
        label: 'Ràng buộc số nguyên (1 = Nguyên MILP, 0 = LP liên tục)',
        value: 1,
        step: 1,
      },
    ],
    excelGuide: {
      targetCell: 'B3 (Tổng số nhân viên)',
      objective: 'Min',
      changingCells: 'A5:A11 (Số nhân viên bắt đầu ca từ Thứ 2 đến CN)',
      constraints: [
        'C13:I13 >= C15:I15 (Số người đi làm mỗi ngày >= Nhu cầu tối thiểu)',
        'A5:A11 = integer (Số nhân viên bắt đầu mỗi ca là số nguyên)',
        'A5:A11 >= 0 (Make Unconstrained Variables Non-Negative)',
      ],
      keyFormulas: [
        'B3 = SUM(A5:A11)',
        'C13 = SUMPRODUCT($A$5:$A$11, C5:C11) (kéo sang phải tới I13 cho Thứ 2 → CN)',
      ],
      solverMethod: 'Simplex LP',
    },
    solve: (tables, scalars): SolutionResult => {
      const req = getRowValues(tables, 'dailyReq', DEFAULT_BANK24_REQ);
      const isInt = Math.round(scalars.integerMode ?? 1) !== 0;
      const shiftMat = buildConsecutiveShiftMatrix(5); // [s][d]

      const variables: MILPVariable[] = DAYS_SHORT.map((d) => ({
        name: `x_${d}`,
        coef: 1,
        lb: 0,
        type: isInt ? 'integer' : 'continuous',
      }));

      const constraints: MILPConstraint[] = DAYS_SHORT.map((dayCode, d) => {
        const coefs: Record<string, number> = {};
        for (let s = 0; s < 7; s++) {
          if (shiftMat[s][d] === 1) {
            coefs[`x_${DAYS_SHORT[s]}`] = 1;
          }
        }
        return {
          name: `Đáp ứng ${DAYS_VI[d]} (>= ${req[d]})`,
          coefs,
          sense: '>=',
          rhs: req[d],
        };
      });

      const sol = solveMILP({ sense: 'min', variables, constraints });
      if (sol.status !== 'optimal') {
        return {
          status: 'infeasible',
          objectiveValue: null,
          objectiveLabel: 'Tổng số nhân viên tối thiểu',
          formattedObjective: 'Vô nghiệm',
          variables: [],
          constraintChecks: [],
          explanationVi: ['Bài toán không có phương án khả thi với bộ tham số hiện tại.'],
          explanationEn: ['No feasible schedule exists for the current parameters.'],
        };
      }

      const checks = buildConstraintChecks(constraints, sol.values);
      const varResults = DAYS_SHORT.map((d, s) => {
        const v = sol.values[`x_${d}`] ?? 0;
        return {
          name: `Ca bắt đầu ${DAYS_VI[s]}`,
          value: v,
          formatted: isInt ? `${Math.round(v)} người` : `${v.toFixed(2)} người`,
          group: 'Số nhân viên theo ca',
        };
      });

      const activeMatrix = shiftMat.map((row, s) => {
        const count = sol.values[`x_${DAYS_SHORT[s]}`] ?? 0;
        return row.map((flag) => Number((flag * count).toFixed(2)));
      });

      const scheduleRows = DAYS_VI.map((dayLabel, d) => {
        let working = 0;
        for (let s = 0; s < 7; s++) {
          working += (sol.values[`x_${DAYS_SHORT[s]}`] ?? 0) * shiftMat[s][d];
        }
        const surplus = working - req[d];
        return [
          dayLabel,
          req[d],
          isInt ? Math.round(working) : Number(working.toFixed(2)),
          isInt ? Math.round(surplus) : Number(surplus.toFixed(2)),
        ];
      });

      return {
        status: 'optimal',
        objectiveValue: sol.objective,
        objectiveLabel: 'Tổng số nhân viên tối thiểu',
        formattedObjective: isInt
          ? `${Math.round(sol.objective)} nhân viên`
          : `${sol.objective.toFixed(2)} nhân viên`,
        variables: varResults,
        matrixResult: {
          title: 'Ma trận phân bổ nhân sự đi làm theo ngày (Ca × Ngày)',
          rowLabels: DAYS_VI.map((d) => `Ca ${d}`),
          colLabels: DAYS_VI,
          values: activeMatrix,
        },
        scheduleTable: {
          title: 'Bảng cân đối nhân sự từng ngày trong tuần',
          headers: ['Ngày trong tuần', 'Nhu cầu tối thiểu', 'Nhân sự đi làm', 'Dư thừa (Slack)'],
          rows: scheduleRows,
        },
        constraintChecks: checks,
        explanationVi: [
          `Mô hình gồm 7 biến quyết định x_Mon .. x_Sun biểu thị số nhân viên bắt đầu chuỗi 5 ngày làm việc liên tiếp vào mỗi thứ trong tuần.`,
          `Mỗi ngày d có đúng 5 nhóm ca đang làm việc (trừ 2 nhóm ca đang nghỉ 2 ngày cuối chu kỳ). Tổng nhu cầu 7 ngày là ${req.reduce((a, b) => a + b, 0)} ngày công, nên cận dưới lý thuyết là ${req.reduce((a, b) => a + b, 0)} / 5 = ${(req.reduce((a, b) => a + b, 0) / 5).toFixed(2)} người.`,
          isInt
            ? `Với ràng buộc nguyên (MILP), tổng nhân sự tối ưu là ${Math.round(sol.objective)} nhân viên (lưu ý bài toán có nhiều phương án tối ưu thay thế cùng đạt 20 nhân viên, ví dụ phương án trong sách [1, 3, 0, 4, 1, 2, 9] hoặc phương án trên đều thỏa mãn mọi ngày và tổng đúng bằng 20).`
            : `Ở chế độ nới lỏng tuyến tính (LP không nguyên), hàm mục tiêu đạt ${sol.objective.toFixed(2)} nhân viên — minh họa lý do Winston nhấn mạnh phải thêm ràng buộc int cho bài toán nhân sự.`,
        ],
        explanationEn: [
          `Uses 7 decision variables x_Mon..x_Sun for employees starting 5-consecutive-day shifts on each day.`,
          `Optimal workforce size is ${isInt ? Math.round(sol.objective) : sol.objective.toFixed(2)} employees while meeting all daily staffing requirements.`,
        ],
      };
    },
  },

  // =========================================================================
  // 2. Prob 68.1: Bank 24 Maximize Weekend Days Off (22 Employees)
  // =========================================================================
  {
    id: 'ch68-p1',
    chapter: 68,
    code: 'Prob 68.1',
    titleVi: 'Bank 24 — Tối đa hóa ngày nghỉ cuối tuần với 22 nhân viên',
    titleEn: 'Bank 24 — Maximize Weekend Days Off (22 Employees)',
    category: 'workforce',
    summaryVi:
      'Giả sử Ngân hàng Bank 24 hiện có sẵn 22 nhân viên làm việc theo ca 5 ngày liên tiếp, nghỉ 2 ngày liên tiếp. Hãy lập lịch phân ca sao cho đáp ứng đủ nhu cầu xử lý séc hàng ngày và tối đa hóa tổng số ngày nghỉ cuối tuần (Thứ 7 và Chủ nhật) của toàn bộ nhân viên.',
    summaryEn:
      'Suppose Bank 24 has 22 employees working 5 consecutive days with 2 consecutive days off. Schedule the 22 employees to meet all daily requirements while maximizing total weekend days off (Saturday and Sunday).',
    dataNoteVi:
      'Số ngày nghỉ cuối tuần của từng ca: Ca Thứ 2 (nghỉ T7, CN) = 2 ngày; Ca Thứ 3 (nghỉ CN, T2) = 1 ngày; Ca Thứ 4 → Thứ 7 = 0 ngày; Ca Chủ nhật (nghỉ T6, T7) = 1 ngày. Hệ số hàm mục tiêu: [2, 1, 0, 0, 0, 0, 1].',
    tables: [
      {
        key: 'dailyReq',
        label: 'Nhu cầu nhân sự tối thiểu mỗi ngày',
        rowLabels: ['Nhân viên cần có'],
        colLabels: DAYS_VI,
        values: [[...DEFAULT_BANK24_REQ]],
        editable: true,
      },
    ],
    scalars: [
      {
        key: 'totalEmployees',
        label: 'Tổng số nhân viên hiện có của Bank 24',
        value: 22,
        unit: 'người',
        step: 1,
      },
    ],
    excelGuide: {
      targetCell: 'B18 (Tổng số ngày nghỉ cuối tuần)',
      objective: 'Max',
      changingCells: 'A5:A11 (Số nhân viên bắt đầu mỗi ca Thứ 2 → CN)',
      constraints: [
        'B3 = 22 (Tổng số nhân viên phân ca bằng đúng 22)',
        'C13:I13 >= C15:I15 (Đảm bảo đủ nhân sự làm việc mỗi ngày)',
        'A5:A11 = integer',
      ],
      keyFormulas: [
        'B3 = SUM(A5:A11)',
        'B18 = 2*A5 + 1*A6 + 1*A11 (hoặc SUMPRODUCT(A5:A11, J5:J11) với cột hệ số nghỉ cuối tuần {2;1;0;0;0;0;1})',
      ],
      solverMethod: 'Simplex LP',
    },
    solve: (tables, scalars): SolutionResult => {
      const req = getRowValues(tables, 'dailyReq', DEFAULT_BANK24_REQ);
      const totalEmp = Math.max(0, Math.round(scalars.totalEmployees ?? 22));
      const weekendOffCoefs = [2, 1, 0, 0, 0, 0, 1];
      const shiftMat = buildConsecutiveShiftMatrix(5);

      const variables: MILPVariable[] = DAYS_SHORT.map((d, s) => ({
        name: `x_${d}`,
        coef: weekendOffCoefs[s],
        lb: 0,
        type: 'integer',
      }));

      const constraints: MILPConstraint[] = DAYS_SHORT.map((_, d) => {
        const coefs: Record<string, number> = {};
        for (let s = 0; s < 7; s++) {
          if (shiftMat[s][d] === 1) coefs[`x_${DAYS_SHORT[s]}`] = 1;
        }
        return {
          name: `Đáp ứng ${DAYS_VI[d]} (>= ${req[d]})`,
          coefs,
          sense: '>=',
          rhs: req[d],
        };
      });

      const sumCoefs: Record<string, number> = {};
      for (const d of DAYS_SHORT) sumCoefs[`x_${d}`] = 1;
      constraints.push({
        name: `Tổng nhân sự hiện có (= ${totalEmp})`,
        coefs: sumCoefs,
        sense: '=',
        rhs: totalEmp,
      });

      const sol = solveMILP({ sense: 'max', variables, constraints });
      if (sol.status !== 'optimal') {
        return {
          status: 'infeasible',
          objectiveValue: null,
          objectiveLabel: 'Tổng ngày nghỉ cuối tuần tối đa',
          formattedObjective: 'Vô nghiệm (Không đủ nhân sự)',
          variables: [],
          constraintChecks: [],
          explanationVi: [
            `Với ${totalEmp} nhân viên, không thể đáp ứng đủ nhu cầu tối thiểu hàng ngày (cần ít nhất 20 nhân viên cho bộ dữ liệu chuẩn).`,
          ],
          explanationEn: [
            `Infeasible with ${totalEmp} employees (at least 20 are required for the baseline demand).`,
          ],
        };
      }

      const checks = buildConstraintChecks(constraints, sol.values);
      const offLabels = [
        'T7 & CN (2 ngày)',
        'CN & T2 (1 ngày)',
        'T2 & T3 (0 ngày)',
        'T3 & T4 (0 ngày)',
        'T4 & T5 (0 ngày)',
        'T5 & T6 (0 ngày)',
        'T6 & T7 (1 ngày)',
      ];

      const varResults = DAYS_SHORT.map((d, s) => {
        const v = Math.round(sol.values[`x_${d}`] ?? 0);
        return {
          name: `Ca ${DAYS_VI[s]} — nghỉ ${offLabels[s]}`,
          value: v,
          formatted: `${v} người (${v * weekendOffCoefs[s]} ngày nghỉ CT)`,
          group: 'Phân bổ 22 nhân viên',
        };
      });

      const scheduleRows = DAYS_VI.map((dayLabel, d) => {
        let working = 0;
        for (let s = 0; s < 7; s++) {
          working += Math.round(sol.values[`x_${DAYS_SHORT[s]}`] ?? 0) * shiftMat[s][d];
        }
        return [dayLabel, req[d], working, totalEmp - working, working - req[d]];
      });

      return {
        status: 'optimal',
        objectiveValue: sol.objective,
        objectiveLabel: 'Tổng số ngày nghỉ cuối tuần tối đa',
        formattedObjective: `${Math.round(sol.objective)} ngày nghỉ cuối tuần`,
        variables: varResults,
        scheduleTable: {
          title: 'Lịch trực & số người được nghỉ theo từng ngày',
          headers: ['Ngày', 'Nhu cầu', 'Đang đi làm', 'Đang nghỉ', 'Dư nhân sự'],
          rows: scheduleRows,
        },
        constraintChecks: checks,
        explanationVi: [
          `Mỗi tuần có ${totalEmp} nhân viên: Thứ 7 cần ít nhất ${req[5]} người trực (tối đa ${totalEmp - req[5]} người nghỉ Thứ 7) và Chủ nhật cần ít nhất ${req[6]} người trực (tối đa ${totalEmp - req[6]} người nghỉ CN).`,
          `Cận trên lý thuyết của tổng ngày nghỉ cuối tuần là (${totalEmp} - ${req[5]}) + (${totalEmp} - ${req[6]}) = ${2 * totalEmp - req[5] - req[6]} ngày.`,
          `Kết quả tối ưu từ MILP đạt tối đa ${Math.round(sol.objective)} ngày nghỉ cuối tuần — đạt sát ngưỡng giới hạn dung lượng trực cuối tuần đồng thời đáp ứng đủ các ngày cao điểm Thứ 2 (17) và Thứ 5 (17).`,
        ],
        explanationEn: [
          `Schedules ${totalEmp} employees to maximize 2*x_Mon + x_Tue + x_Sun, achieving ${Math.round(sol.objective)} total weekend days off.`,
        ],
      };
    },
  },

  // =========================================================================
  // 3. Prob 68.2: Bank 24 Scheduling with Overtime
  // =========================================================================
  {
    id: 'ch68-p2',
    chapter: 68,
    code: 'Prob 68.2',
    titleVi: 'Bank 24 — Lập lịch kết hợp Tăng ca (Overtime)',
    titleEn: 'Bank 24 — Workforce Scheduling with Overtime',
    category: 'workforce',
    summaryVi:
      'Nhân viên Bank 24 được trả $150/ngày cho 5 ngày làm việc tiêu chuẩn ($750/tuần). Ngoài ra, nhân viên có thể làm thêm ngày thứ 6 liên tiếp (tăng ca 1 ngày/tuần) với mức thù lao tăng ca $350/ngày (tổng $1,100/tuần cho ca 6 ngày). Hãy tìm phương án kết hợp ca chuẩn 5 ngày và ca tăng ca 6 ngày để tối thiểu hóa tổng chi phí lương hàng tuần.',
    summaryEn:
      'Bank 24 pays $150/day for a regular 5-day shift ($750/week). Employees can also work a 6-day consecutive shift (including 1 overtime day at $350, costing $1,100/week). Determine how many employees work regular 5-day shifts and 6-day overtime shifts to minimize weekly payroll cost.',
    dataNoteVi:
      'Nếu không dùng tăng ca, cần 20 nhân viên × $750 = $15,000/tuần. Khi cho phép ca 6 ngày ($1,100/tuần), Solver chỉ cần 18 nhân viên ca 5 ngày + 1 nhân viên ca 6 ngày (tổng 19 người) với chi phí tối ưu $14,600/tuần (tiết kiệm $400/tuần)!',
    tables: [
      {
        key: 'dailyReq',
        label: 'Nhu cầu nhân sự tối thiểu mỗi ngày',
        rowLabels: ['Nhân viên cần có'],
        colLabels: DAYS_VI,
        values: [[...DEFAULT_BANK24_REQ]],
        editable: true,
      },
    ],
    scalars: [
      {
        key: 'regularDailyPay',
        label: 'Lương ngày tiêu chuẩn (5 ngày/tuần)',
        value: 150,
        unit: '$/ngày',
        step: 10,
      },
      {
        key: 'overtimeDayPay',
        label: 'Thù lao ngày làm thêm thứ 6 (Overtime)',
        value: 350,
        unit: '$/ngày',
        step: 10,
      },
    ],
    excelGuide: {
      targetCell: 'B20 (Tổng quỹ lương tuần)',
      objective: 'Min',
      changingCells: 'A5:A11, B5:B11 (7 ô ca chuẩn 5 ngày và 7 ô ca tăng ca 6 ngày)',
      constraints: [
        'C15:I15 >= C17:I17 (Tổng nhân sự ca chuẩn + ca OT mỗi ngày >= Nhu cầu)',
        'A5:B11 = integer, >= 0',
      ],
      keyFormulas: [
        'B20 = 750*SUM(A5:A11) + 1100*SUM(B5:B11)',
        'C15 = SUMPRODUCT($A$5:$A$11, C5:C11) + SUMPRODUCT($B$5:$B$11, J5:J11)',
      ],
      solverMethod: 'Simplex LP',
    },
    solve: (tables, scalars): SolutionResult => {
      const req = getRowValues(tables, 'dailyReq', DEFAULT_BANK24_REQ);
      const regDay = scalars.regularDailyPay ?? 150;
      const otDay = scalars.overtimeDayPay ?? 350;
      const regWeekCost = 5 * regDay;
      const otWeekCost = 5 * regDay + otDay;

      const mat5 = buildConsecutiveShiftMatrix(5);
      const mat6 = buildConsecutiveShiftMatrix(6);

      const variables: MILPVariable[] = [
        ...DAYS_SHORT.map((d) => ({
          name: `reg_${d}`,
          coef: regWeekCost,
          lb: 0,
          type: 'integer' as const,
        })),
        ...DAYS_SHORT.map((d) => ({
          name: `ot_${d}`,
          coef: otWeekCost,
          lb: 0,
          type: 'integer' as const,
        })),
      ];

      const constraints: MILPConstraint[] = DAYS_SHORT.map((_, d) => {
        const coefs: Record<string, number> = {};
        for (let s = 0; s < 7; s++) {
          if (mat5[s][d] === 1) coefs[`reg_${DAYS_SHORT[s]}`] = 1;
          if (mat6[s][d] === 1) coefs[`ot_${DAYS_SHORT[s]}`] = 1;
        }
        return {
          name: `Đáp ứng ${DAYS_VI[d]} (>= ${req[d]})`,
          coefs,
          sense: '>=',
          rhs: req[d],
        };
      });

      const sol = solveMILP({ sense: 'min', variables, constraints });
      if (sol.status !== 'optimal') {
        return {
          status: 'infeasible',
          objectiveValue: null,
          objectiveLabel: 'Tổng chi phí lương hàng tuần',
          formattedObjective: 'Vô nghiệm',
          variables: [],
          constraintChecks: [],
          explanationVi: ['Không tìm thấy phương án khả thi.'],
          explanationEn: ['No feasible schedule found.'],
        };
      }

      const checks = buildConstraintChecks(constraints, sol.values);
      let totalReg = 0;
      let totalOt = 0;
      const varResults = [
        ...DAYS_SHORT.map((d, s) => {
          const v = Math.round(sol.values[`reg_${d}`] ?? 0);
          totalReg += v;
          return {
            name: `Ca chuẩn 5 ngày — bắt đầu ${DAYS_VI[s]}`,
            value: v,
            formatted: `${v} người (${formatUsd(v * regWeekCost)})`,
            group: `Ca chuẩn (${formatUsd(regWeekCost)}/tuần)`,
          };
        }),
        ...DAYS_SHORT.map((d, s) => {
          const v = Math.round(sol.values[`ot_${d}`] ?? 0);
          totalOt += v;
          return {
            name: `Ca tăng ca 6 ngày — bắt đầu ${DAYS_VI[s]}`,
            value: v,
            formatted: `${v} người (${formatUsd(v * otWeekCost)})`,
            group: `Ca tăng ca 6 ngày (${formatUsd(otWeekCost)}/tuần)`,
          };
        }),
      ];

      const matrixValues = [
        DAYS_SHORT.map((d) => Math.round(sol.values[`reg_${d}`] ?? 0)),
        DAYS_SHORT.map((d) => Math.round(sol.values[`ot_${d}`] ?? 0)),
      ];

      const scheduleRows = DAYS_VI.map((dayLabel, d) => {
        let regWork = 0;
        let otWork = 0;
        for (let s = 0; s < 7; s++) {
          regWork += Math.round(sol.values[`reg_${DAYS_SHORT[s]}`] ?? 0) * mat5[s][d];
          otWork += Math.round(sol.values[`ot_${DAYS_SHORT[s]}`] ?? 0) * mat6[s][d];
        }
        return [dayLabel, req[d], regWork, otWork, regWork + otWork, regWork + otWork - req[d]];
      });

      const noOtCost = 20 * regWeekCost;
      return {
        status: 'optimal',
        objectiveValue: sol.objective,
        objectiveLabel: 'Tổng chi phí lương tuần tối thiểu',
        formattedObjective: formatUsd(sol.objective, 0),
        variables: varResults,
        matrixResult: {
          title: 'Số lượng nhân viên đăng ký theo loại ca & ngày bắt đầu',
          rowLabels: [
            `Ca chuẩn 5 ngày (${formatUsd(regWeekCost)}/tuần)`,
            `Ca tăng ca 6 ngày (${formatUsd(otWeekCost)}/tuần)`,
          ],
          colLabels: DAYS_VI,
          values: matrixValues,
        },
        scheduleTable: {
          title: 'Chi tiết quân số đi làm từng ngày (Chuẩn vs Tăng ca)',
          headers: ['Ngày', 'Nhu cầu', 'Từ ca 5 ngày', 'Từ ca 6 ngày', 'Tổng đi làm', 'Dư thừa'],
          rows: scheduleRows,
        },
        constraintChecks: checks,
        explanationVi: [
          `Mô hình gồm 14 biến nguyên: 7 biến ca chuẩn 5 ngày (${formatUsd(regWeekCost)}/tuần) và 7 biến ca 6 ngày có 1 ngày tăng ca (${formatUsd(otWeekCost)}/tuần).`,
          `Phương án tối ưu sử dụng ${totalReg} nhân viên ca chuẩn và ${totalOt} nhân viên tăng ca 6 ngày (tổng ${totalReg + totalOt} nhân sự), đạt tổng quỹ lương ${formatUsd(sol.objective)}.`,
          `So với phương án không tăng ca (20 nhân viên × ${formatUsd(regWeekCost)} = ${formatUsd(noOtCost)}), việc trả $350 cho 1 ngày tăng ca giúp tránh phải thuê trọn gói người thứ 20 ($750), tiết kiệm ròng ${formatUsd(noOtCost - sol.objective)}/tuần!`,
        ],
        explanationEn: [
          `Uses ${totalReg} regular 5-day workers and ${totalOt} 6-day overtime workers for a minimum weekly payroll of ${formatUsd(sol.objective)}.`,
        ],
      };
    },
  },

  // =========================================================================
  // 4. Prob 68.3: Airline Reservation Operators (6-hr Shifts vs 4-hr Blocks)
  // =========================================================================
  {
    id: 'ch68-p3',
    chapter: 68,
    code: 'Prob 68.3',
    titleVi: 'Tổng đài Đặt vé Hàng không (Ca 6 giờ vs Khung cầu 4 giờ)',
    titleEn: 'Airline Reservation Operators (6-Hour Shifts vs 4-Hour Demand)',
    category: 'workforce',
    summaryVi:
      'Một hãng hàng không cần bố trí tổng đài viên trực điện thoại 24/24. Nhu cầu tối thiểu theo 6 khung 4 giờ: 00–04h (12), 04–08h (16), 08–12h (22), 12–16h (30), 16–20h (68), 20–24h (22). Nhân viên làm các ca 6 giờ bắt đầu lúc 00:00, 06:00, 12:00 và 18:00. Tìm số nhân viên mỗi ca để tối thiểu hóa tổng quân số.',
    summaryEn:
      'An airline needs reservation operators across six 4-hour blocks: 00–04 (12), 04–08 (16), 08–12 (22), 12–16 (30), 16–20 (68), 20–24 (22). Operators work 6-hour shifts: Midnight–6am, 6am–Noon, Noon–6pm, and 6pm–Midnight. Minimize total operators needed.',
    dataNoteVi:
      'Điểm tinh tế toán học rất quan trọng: Bốn ca 6 giờ [00–06, 06–12, 12–18, 18–24] KHÔNG trùng giờ nhau! Khung 04–08h gồm 04–06h (chỉ S1 trực) và 06–08h (chỉ S2 trực); khung 16–20h gồm 16–18h (chỉ S3 trực) và 18–20h (chỉ S4 trực). Ở chế độ nghiêm ngặt từng giờ (strictSubInterval = 1), cần S1>=16, S2>=22, S3>=68, S4>=68 → Tổng = 174 người. Nếu lập bảng giao ca cộng gộp S1+S2>=16 và S3+S4>=68 (strictSubInterval = 0), tổng = 102 người.',
    tables: [
      {
        key: 'blockDemand',
        label: 'Nhu cầu tổng đài viên theo 6 khung 4 giờ',
        rowLabels: ['Số tổng đài viên cần'],
        colLabels: [
          '00:00–04:00',
          '04:00–08:00',
          '08:00–12:00',
          '12:00–16:00',
          '16:00–20:00',
          '20:00–24:00',
        ],
        values: [[12, 16, 22, 30, 68, 22]],
        editable: true,
      },
    ],
    scalars: [
      {
        key: 'strictSubInterval',
        label: 'Chế độ phủ liên tục mọi giờ (1 = Đủ mọi thời điểm [174], 0 = Cộng gộp S1+S2 [102])',
        value: 1,
        step: 1,
      },
    ],
    excelGuide: {
      targetCell: 'B10 (Tổng số tổng đài viên)',
      objective: 'Min',
      changingCells: 'B5:B8 (4 ca: S1 00–06h, S2 06–12h, S3 12–18h, S4 18–24h)',
      constraints: [
        'Chế độ phủ liên tục mọi thời điểm: S1 >= MAX(D_00_04, D_04_08), S2 >= MAX(D_04_08, D_08_12), S3 >= MAX(D_12_16, D_16_20), S4 >= MAX(D_16_20, D_20_24)',
        'Chế độ bảng cộng gộp giao ca: S1>=12, S1+S2>=16, S2>=22, S3>=30, S3+S4>=68, S4>=22',
        'B5:B8 = integer, >= 0',
      ],
      keyFormulas: [
        'B10 = SUM(B5:B8)',
        'C12:H12 = SUMPRODUCT($B$5:$B$8, C5:C8) (với ma trận phủ ca)',
      ],
      solverMethod: 'Simplex LP',
    },
    solve: (tables, scalars): SolutionResult => {
      const req = getRowValues(tables, 'blockDemand', [12, 16, 22, 30, 68, 22]);
      const strict = Math.round(scalars.strictSubInterval ?? 1) !== 0;

      const shiftLabels = [
        'Ca 1 (00:00 – 06:00)',
        'Ca 2 (06:00 – 12:00)',
        'Ca 3 (12:00 – 18:00)',
        'Ca 4 (18:00 – 24:00)',
      ];
      const shiftKeys = ['S1', 'S2', 'S3', 'S4'];

      const variables: MILPVariable[] = shiftKeys.map((k) => ({
        name: k,
        coef: 1,
        lb: 0,
        type: 'integer',
      }));

      const constraints: MILPConstraint[] = strict
        ? [
            { name: `00:00–04:00 (Ca 1 >= ${req[0]})`, coefs: { S1: 1 }, sense: '>=', rhs: req[0] },
            { name: `04:00–06:00 thuộc khung 04–08h (Ca 1 >= ${req[1]})`, coefs: { S1: 1 }, sense: '>=', rhs: req[1] },
            { name: `06:00–08:00 thuộc khung 04–08h (Ca 2 >= ${req[1]})`, coefs: { S2: 1 }, sense: '>=', rhs: req[1] },
            { name: `08:00–12:00 (Ca 2 >= ${req[2]})`, coefs: { S2: 1 }, sense: '>=', rhs: req[2] },
            { name: `12:00–16:00 (Ca 3 >= ${req[3]})`, coefs: { S3: 1 }, sense: '>=', rhs: req[3] },
            { name: `16:00–18:00 thuộc khung 16–20h (Ca 3 >= ${req[4]})`, coefs: { S3: 1 }, sense: '>=', rhs: req[4] },
            { name: `18:00–20:00 thuộc khung 16–20h (Ca 4 >= ${req[4]})`, coefs: { S4: 1 }, sense: '>=', rhs: req[4] },
            { name: `20:00–24:00 (Ca 4 >= ${req[5]})`, coefs: { S4: 1 }, sense: '>=', rhs: req[5] },
          ]
        : [
            { name: `00:00–04:00 (S1 >= ${req[0]})`, coefs: { S1: 1 }, sense: '>=', rhs: req[0] },
            { name: `04:00–08:00 gộp giao ca (S1 + S2 >= ${req[1]})`, coefs: { S1: 1, S2: 1 }, sense: '>=', rhs: req[1] },
            { name: `08:00–12:00 (S2 >= ${req[2]})`, coefs: { S2: 1 }, sense: '>=', rhs: req[2] },
            { name: `12:00–16:00 (S3 >= ${req[3]})`, coefs: { S3: 1 }, sense: '>=', rhs: req[3] },
            { name: `16:00–20:00 gộp giao ca (S3 + S4 >= ${req[4]})`, coefs: { S3: 1, S4: 1 }, sense: '>=', rhs: req[4] },
            { name: `20:00–24:00 (S4 >= ${req[5]})`, coefs: { S4: 1 }, sense: '>=', rhs: req[5] },
          ];

      const sol = solveMILP({ sense: 'min', variables, constraints });
      // Also solve alternate mode for side-by-side explanation
      const altConstraints: MILPConstraint[] = !strict
        ? [
            { name: 'c1', coefs: { S1: 1 }, sense: '>=', rhs: Math.max(req[0], req[1]) },
            { name: 'c2', coefs: { S2: 1 }, sense: '>=', rhs: Math.max(req[1], req[2]) },
            { name: 'c3', coefs: { S3: 1 }, sense: '>=', rhs: Math.max(req[3], req[4]) },
            { name: 'c4', coefs: { S4: 1 }, sense: '>=', rhs: Math.max(req[4], req[5]) },
          ]
        : [
            { name: 'c1', coefs: { S1: 1 }, sense: '>=', rhs: req[0] },
            { name: 'c2', coefs: { S1: 1, S2: 1 }, sense: '>=', rhs: req[1] },
            { name: 'c3', coefs: { S2: 1 }, sense: '>=', rhs: req[2] },
            { name: 'c4', coefs: { S3: 1 }, sense: '>=', rhs: req[3] },
            { name: 'c5', coefs: { S3: 1, S4: 1 }, sense: '>=', rhs: req[4] },
            { name: 'c6', coefs: { S4: 1 }, sense: '>=', rhs: req[5] },
          ];
      const altSol = solveMILP({ sense: 'min', variables, constraints: altConstraints });

      const checks = buildConstraintChecks(constraints, sol.values);
      const sVals = shiftKeys.map((k) => Math.round(sol.values[k] ?? 0));

      const subBlocks = [
        ['00:00–04:00', 'Ca 1', req[0], sVals[0]],
        ['04:00–06:00 (nửa đầu 04–08h)', 'Ca 1', req[1], sVals[0]],
        ['06:00–08:00 (nửa sau 04–08h)', 'Ca 2', req[1], sVals[1]],
        ['08:00–12:00', 'Ca 2', req[2], sVals[1]],
        ['12:00–16:00', 'Ca 3', req[3], sVals[2]],
        ['16:00–18:00 (nửa đầu 16–20h)', 'Ca 3', req[4], sVals[2]],
        ['18:00–20:00 (nửa sau 16–20h)', 'Ca 4', req[4], sVals[3]],
        ['20:00–24:00', 'Ca 4', req[5], sVals[3]],
      ];

      return {
        status: 'optimal',
        objectiveValue: sol.objective,
        objectiveLabel: strict
          ? 'Tổng số tổng đài viên (Phủ liên tục mọi giờ)'
          : 'Tổng số tổng đài viên (Chế độ cộng gộp S1+S2)',
        formattedObjective: `${Math.round(sol.objective)} tổng đài viên`,
        variables: shiftLabels.map((lbl, idx) => ({
          name: lbl,
          value: sVals[idx],
          formatted: `${sVals[idx]} người`,
          group: 'Phân bổ 4 ca 6 giờ',
        })),
        scheduleTable: {
          title: 'Kiểm tra quân số thực tế theo từng phân đoạn thời gian trong ngày',
          headers: ['Phân đoạn giờ', 'Ca đang trực', 'Yêu cầu khung', 'Thực tế đang trực'],
          rows: subBlocks,
        },
        constraintChecks: checks,
        explanationVi: [
          `Bốn ca 6 giờ chia ngày 24h thành 4 đoạn rời nhau: [00–06], [06–12], [12–18], [18–24]. Do đó tại một thời điểm bất kỳ chỉ có ĐÚNG 1 ca đang trực.`,
          strict
            ? `Đang bật chế độ phủ liên tục mọi giờ (strictSubInterval = 1): Để suốt khung 04:00–08:00 luôn có >= ${req[1]} người, cả nửa 04–06h (Ca 1) lẫn nửa 06–08h (Ca 2) đều phải >= ${req[1]}. Tương tự khung 16:00–20:00 đòi hỏi Ca 3 >= ${req[4]} và Ca 4 >= ${req[4]}. Kết quả tối ưu: [${sVals.join(', ')}] → Tổng = ${Math.round(sol.objective)} người.`
            : `Đang bật chế độ cộng gộp giao ca (strictSubInterval = 0): Đặt ràng buộc S1 + S2 >= ${req[1]} cho khung 04–08h và S3 + S4 >= ${req[4]} cho khung 16–20h. Kết quả tối ưu: [${sVals.join(', ')}] → Tổng = ${Math.round(sol.objective)} người (lưu ý lúc 16:00–18:00 thực tế chỉ có ${sVals[2]} người trực).`,
          `Đối chiếu hai cách hiểu đề bài: Chế độ nghiêm ngặt mọi giờ cần ${strict ? Math.round(sol.objective) : Math.round(altSol.objective)} người; chế độ cộng gộp bảng giao ca cần ${strict ? Math.round(altSol.objective) : Math.round(sol.objective)} người. Bạn có thể đổi tham số strictSubInterval (1 hoặc 0) ngay trên giao diện để xem cả hai mô hình!`,
        ],
        explanationEn: [
          `6-hour shifts partition the 24-hour day without overlap. Strict hourly coverage requires ${strict ? Math.round(sol.objective) : Math.round(altSol.objective)} operators; pooled block overlap requires ${strict ? Math.round(altSol.objective) : Math.round(sol.objective)} operators.`,
        ],
      };
    },
  },

  // =========================================================================
  // 5. Prob 68.4: TV Show Ad Media Selection (Figure 68-4)
  // =========================================================================
  {
    id: 'ch68-p4',
    chapter: 68,
    code: 'Prob 68.4',
    titleVi: 'Lựa chọn Quảng cáo Truyền hình Đa Nhân khẩu học (Figure 68-4)',
    titleEn: 'TV Show Ad Media Selection (Figure 68-4)',
    category: 'workforce',
    summaryVi:
      'Một công ty cần mua các suất quảng cáo truyền hình 30 giây trên các chương trình TV (như Modern Family giá $160,000/quảng cáo đạt 6M Nam 18–35, 3M Nam 36–55, 1M Nam 55+, 9M Nữ 18–35, 4M Nữ 36–55, 2M Nữ 55+...) để đạt chỉ tiêu lượt xem tối thiểu cho cả 6 nhóm nhân khẩu học với tổng chi phí quảng cáo thấp nhất.',
    summaryEn:
      'Determine how many 30-second TV ads to purchase across major TV programs (including Modern Family at $160k/spot) to meet minimum viewer exposure targets (in millions) across 6 gender/age demographic groups at minimum total cost.',
    dataNoteVi:
      'Cả ma trận chương trình TV (chi phí & lượng khán giả từng nhóm) lẫn hàng chỉ tiêu lượt xem tối thiểu (60, 60, 28, 60, 60, 28 triệu lượt) đều cho phép chỉnh sửa trực tiếp hoặc nhập từ file Excel! Với ràng buộc nguyên (mua số nguyên quảng cáo), chi phí tối thiểu là $1,880,000 ($1,880k); nếu nới lỏng LP liên tục là $1,870,000.',
    tables: [
      {
        key: 'showMatrix',
        label: 'Dữ liệu Chương trình TV: Chi phí ($1,000) & Lượt xem mỗi quảng cáo (Triệu người)',
        rowLabels: [
          'Modern Family',
          'Sunday Night Football',
          'The Simpsons',
          'SportsCenter',
          'Homeland',
          'Rachael Ray',
          'CNN',
          'Law & Order',
        ],
        colLabels: [
          'Chi phí ($k)',
          'Nam 18–35',
          'Nam 36–55',
          'Nam 55+',
          'Nữ 18–35',
          'Nữ 36–55',
          'Nữ 55+',
        ],
        values: [
          [160, 6.0, 3.0, 1.0, 9.0, 4.0, 2.0],
          [100, 6.0, 5.0, 3.0, 1.0, 1.0, 1.0],
          [80, 5.0, 2.0, 0.0, 4.0, 2.0, 0.0],
          [9, 0.5, 0.5, 0.3, 0.1, 0.1, 0.0],
          [13, 0.7, 0.2, 0.0, 0.9, 0.1, 0.0],
          [15, 0.1, 0.1, 0.0, 0.6, 1.3, 0.4],
          [8, 0.1, 0.2, 0.3, 0.1, 0.2, 0.3],
          [140, 3.0, 5.0, 4.0, 3.0, 5.0, 4.0],
        ],
        editable: true,
      },
      {
        key: 'demoGoals',
        label: 'Chỉ tiêu lượt xem tối thiểu cần đạt (Triệu người)',
        rowLabels: ['Mục tiêu tối thiểu (Triệu)'],
        colLabels: ['Nam 18–35', 'Nam 36–55', 'Nam 55+', 'Nữ 18–35', 'Nữ 36–55', 'Nữ 55+'],
        values: [[60, 60, 28, 60, 60, 28]],
        editable: true,
      },
    ],
    scalars: [
      {
        key: 'integerAds',
        label: 'Mua số nguyên suất quảng cáo (1 = Số nguyên, 0 = LP liên tục)',
        value: 1,
        step: 1,
      },
    ],
    excelGuide: {
      targetCell: 'B16 (Tổng chi phí quảng cáo, đơn vị $1,000)',
      objective: 'Min',
      changingCells: 'B14:I14 (Số lượng quảng cáo 30 giây đặt trên từng chương trình TV)',
      constraints: [
        'J6:J11 >= L6:L11 (Lượt tiếp cận đạt được của 6 nhóm tuổi/giới tính >= Mục tiêu tối thiểu)',
        'B14:I14 = integer (nếu yêu cầu số nguyên suất quảng cáo), >= 0',
      ],
      keyFormulas: [
        'B16 = SUMPRODUCT(B4:I4, B14:I14)',
        'J6 = SUMPRODUCT(B6:I6, $B$14:$I$14) (kéo xuống J11 cho 6 nhóm nhân khẩu học)',
      ],
      solverMethod: 'Simplex LP',
    },
    solve: (tables, scalars): SolutionResult => {
      const showNames = [
        'Modern Family',
        'Sunday Night Football',
        'The Simpsons',
        'SportsCenter',
        'Homeland',
        'Rachael Ray',
        'CNN',
        'Law & Order',
      ];
      const demoNames = ['Nam 18–35', 'Nam 36–55', 'Nam 55+', 'Nữ 18–35', 'Nữ 36–55', 'Nữ 55+'];
      const defaultMatrix = [
        [160, 6.0, 3.0, 1.0, 9.0, 4.0, 2.0],
        [100, 6.0, 5.0, 3.0, 1.0, 1.0, 1.0],
        [80, 5.0, 2.0, 0.0, 4.0, 2.0, 0.0],
        [9, 0.5, 0.5, 0.3, 0.1, 0.1, 0.0],
        [13, 0.7, 0.2, 0.0, 0.9, 0.1, 0.0],
        [15, 0.1, 0.1, 0.0, 0.6, 1.3, 0.4],
        [8, 0.1, 0.2, 0.3, 0.1, 0.2, 0.3],
        [140, 3.0, 5.0, 4.0, 3.0, 5.0, 4.0],
      ];

      const rawMat = tables.showMatrix && tables.showMatrix.length > 0 ? tables.showMatrix : defaultMatrix;
      const numShows = rawMat.length;
      const goals = getRowValues(tables, 'demoGoals', [60, 60, 28, 60, 60, 28]);
      const isInt = Math.round(scalars.integerAds ?? 1) !== 0;

      // Objective in actual dollars ($): cost_k * 1000
      const variables: MILPVariable[] = Array.from({ length: numShows }, (_, i) => ({
        name: `ad_${i}`,
        coef: (Number(rawMat[i]?.[0]) || 0) * 1000,
        lb: 0,
        type: isInt ? 'integer' : 'continuous',
      }));

      const constraints: MILPConstraint[] = demoNames.map((dLabel, g) => {
        const coefs: Record<string, number> = {};
        for (let i = 0; i < numShows; i++) {
          const reach = Number(rawMat[i]?.[g + 1]) || 0;
          if (reach !== 0) coefs[`ad_${i}`] = reach;
        }
        return {
          name: `Lượt xem ${dLabel} (>= ${goals[g]}M)`,
          coefs,
          sense: '>=',
          rhs: goals[g],
        };
      });

      const sol = solveMILP({ sense: 'min', variables, constraints });
      if (sol.status !== 'optimal') {
        return {
          status: 'infeasible',
          objectiveValue: null,
          objectiveLabel: 'Tổng chi phí quảng cáo tối thiểu',
          formattedObjective: 'Vô nghiệm',
          variables: [],
          constraintChecks: [],
          explanationVi: ['Không thể đạt đủ mục tiêu lượt xem với dữ liệu hiện tại.'],
          explanationEn: ['Infeasible media selection targets.'],
        };
      }

      const checks = buildConstraintChecks(constraints, sol.values);
      const varResults = Array.from({ length: numShows }, (_, i) => {
        const v = sol.values[`ad_${i}`] ?? 0;
        const label = showNames[i] ?? `Show ${i + 1}`;
        const costEach = (Number(rawMat[i]?.[0]) || 0) * 1000;
        return {
          name: `${label} (${formatUsd(costEach)}/suất)`,
          value: v,
          formatted: isInt ? `${Math.round(v)} suất` : `${v.toFixed(2)} suất`,
          group: 'Số quảng cáo 30s đặt mua',
        };
      });

      const reachRows = demoNames.map((dLabel, g) => {
        let achieved = 0;
        for (let i = 0; i < numShows; i++) {
          achieved += (sol.values[`ad_${i}`] ?? 0) * (Number(rawMat[i]?.[g + 1]) || 0);
        }
        return [
          dLabel,
          `${goals[g].toFixed(1)}M`,
          `${achieved.toFixed(2)}M`,
          `+${Math.max(0, achieved - goals[g]).toFixed(2)}M`,
        ];
      });

      const chosenSummary = varResults
        .filter((vr) => vr.value > 1e-6)
        .map((vr) => `${vr.name.split(' (')[0]}: ${vr.formatted}`)
        .join(', ');

      return {
        status: 'optimal',
        objectiveValue: sol.objective,
        objectiveLabel: 'Tổng chi phí quảng cáo tối thiểu',
        formattedObjective: `${formatUsd(sol.objective, 0)} (${(sol.objective / 1000).toLocaleString('en-US', { maximumFractionDigits: 2 })} nghìn USD)`,
        variables: varResults,
        scheduleTable: {
          title: 'Độ phủ khán giả đạt được theo 6 nhóm Nhân khẩu học',
          headers: ['Nhóm khán giả', 'Chỉ tiêu tối thiểu', 'Lượt xem đạt được', 'Vượt chỉ tiêu'],
          rows: reachRows,
        },
        constraintChecks: checks,
        explanationVi: [
          `Bài toán mở rộng kỹ thuật phủ nhu cầu (Set Covering / Workforce Coverage) của Chương 68 sang bài toán lập kế hoạch truyền thông (Media Selection).`,
          `Danh mục mua quảng cáo tối ưu: ${chosenSummary}.`,
          `Mặc dù Modern Family có lượng khán giả Nữ 18–35 rất cao (9M/quảng cáo), mức giá $160k/suất kém hiệu quả chi phí trên mỗi triệu lượt xem hơn sự kết hợp giữa The Simpsons, SportsCenter, Homeland, Rachael Ray và Law & Order. Tổng chi phí tối ưu đạt ${formatUsd(sol.objective, 0)}.`,
        ],
        explanationEn: [
          `Optimal ad mix (${chosenSummary}) meets all 6 demographic exposure goals at a minimum total cost of ${formatUsd(sol.objective, 0)}.`,
        ],
      };
    },
  },

  // =========================================================================
  // 6. Prob 68.5: Pine Valley Credit Union Tellers (8am–6pm)
  // =========================================================================
  {
    id: 'ch68-p5',
    chapter: 68,
    code: 'Prob 68.5',
    titleVi: 'Giao dịch viên Quỹ tín dụng Pine Valley (8h00 – 18h00)',
    titleEn: 'Pine Valley Credit Union Tellers (8am–6pm)',
    category: 'workforce',
    summaryVi:
      'Quỹ tín dụng Pine Valley mở cửa từ 8h sáng đến 6h chiều (10 khung giờ). Giao dịch viên toàn thời gian (FT) lương $300/ngày có 2 ca: FT1 làm 8h–17h (nghỉ ăn trưa 12h–13h) và FT2 làm 9h–18h (nghỉ ăn trưa 13h–14h). Giao dịch viên bán thời gian (PT) làm liên tục 10h–14h với lương $60/ngày, tối đa chỉ được thuê 4 người PT. Tối thiểu hóa chi phí nhân sự trong ngày.',
    summaryEn:
      'Pine Valley Credit Union operates 8am–6pm with hourly requirements [4, 8, 6, 4, 9, 8, 5, 4, 4, 5]. Full-time tellers cost $300/day: FT1 works 8am–5pm (lunch 12–1pm off) and FT2 works 9am–6pm (lunch 1–2pm off). Part-time tellers work 10am–2pm for $60/day (at most 4 PT tellers). Minimize daily teller cost.',
    dataNoteVi:
      'Nghiệm nguyên tối ưu: FT1 (8h–17h) = 4 người, FT2 (9h–18h) = 5 người, PT (10h–14h) = 4 người → Tổng chi phí tối thiểu = $2,940/ngày.',
    tables: [
      {
        key: 'hourlyDemand',
        label: 'Nhu cầu giao dịch viên theo từng khung giờ (8h00 – 18h00)',
        rowLabels: ['Số giao dịch viên cần'],
        colLabels: [
          '8–9h',
          '9–10h',
          '10–11h',
          '11–12h',
          '12–13h',
          '13–14h',
          '14–15h',
          '15–16h',
          '16–17h',
          '17–18h',
        ],
        values: [[4, 8, 6, 4, 9, 8, 5, 4, 4, 5]],
        editable: true,
      },
      {
        key: 'shiftCoverage',
        label: 'Ma trận ca làm việc (1 = Đang trực quầy, 0 = Nghỉ / Chưa vào ca)',
        rowLabels: [
          'FT1: 8h–17h (nghỉ trưa 12–13h)',
          'FT2: 9h–18h (nghỉ trưa 13–14h)',
          'PT: 10h–14h (bán thời gian)',
        ],
        colLabels: [
          '8–9h',
          '9–10h',
          '10–11h',
          '11–12h',
          '12–13h',
          '13–14h',
          '14–15h',
          '15–16h',
          '16–17h',
          '17–18h',
        ],
        values: [
          [1, 1, 1, 1, 0, 1, 1, 1, 1, 0],
          [0, 1, 1, 1, 1, 0, 1, 1, 1, 1],
          [0, 0, 1, 1, 1, 1, 0, 0, 0, 0],
        ],
        editable: true,
      },
    ],
    scalars: [
      { key: 'ftCost', label: 'Lương giao dịch viên Full-time', value: 300, unit: '$/ngày', step: 10 },
      { key: 'ptCost', label: 'Lương giao dịch viên Part-time', value: 60, unit: '$/ngày', step: 5 },
      { key: 'maxPt', label: 'Giới hạn tối đa nhân viên Part-time', value: 4, unit: 'người', step: 1 },
    ],
    excelGuide: {
      targetCell: 'B10 (Tổng chi phí lương ngày)',
      objective: 'Min',
      changingCells: 'B5:B7 (Số nhân viên FT1, FT2, PT)',
      constraints: [
        'C12:L12 >= C14:L14 (Số giao dịch viên trực tại mỗi giờ >= Nhu cầu)',
        'B7 <= 4 (Số nhân viên Part-time tối đa là 4)',
        'B5:B7 = integer, >= 0',
      ],
      keyFormulas: [
        'B10 = 300*B5 + 300*B6 + 60*B7',
        'C12 = SUMPRODUCT($B$5:$B$7, C5:C7) (kéo sang L12 cho 10 khung giờ)',
      ],
      solverMethod: 'Simplex LP',
    },
    solve: (tables, scalars): SolutionResult => {
      const hourLabels = [
        '8–9h',
        '9–10h',
        '10–11h',
        '11–12h',
        '12–13h',
        '13–14h',
        '14–15h',
        '15–16h',
        '16–17h',
        '17–18h',
      ];
      const req = getRowValues(tables, 'hourlyDemand', [4, 8, 6, 4, 9, 8, 5, 4, 4, 5]);
      const defaultCov = [
        [1, 1, 1, 1, 0, 1, 1, 1, 1, 0],
        [0, 1, 1, 1, 1, 0, 1, 1, 1, 1],
        [0, 0, 1, 1, 1, 1, 0, 0, 0, 0],
      ];
      const cov = tables.shiftCoverage && tables.shiftCoverage.length === 3 ? tables.shiftCoverage : defaultCov;

      const ftCost = scalars.ftCost ?? 300;
      const ptCost = scalars.ptCost ?? 60;
      const maxPt = Math.max(0, Math.round(scalars.maxPt ?? 4));

      const variables: MILPVariable[] = [
        { name: 'FT1', coef: ftCost, lb: 0, type: 'integer' },
        { name: 'FT2', coef: ftCost, lb: 0, type: 'integer' },
        { name: 'PT', coef: ptCost, lb: 0, ub: maxPt, type: 'integer' },
      ];

      const constraints: MILPConstraint[] = hourLabels.map((hLbl, h) => ({
        name: `Khung ${hLbl} (>= ${req[h]})`,
        coefs: {
          FT1: Number(cov[0]?.[h]) || 0,
          FT2: Number(cov[1]?.[h]) || 0,
          PT: Number(cov[2]?.[h]) || 0,
        },
        sense: '>=',
        rhs: req[h],
      }));
      constraints.push({
        name: `Giới hạn Part-time (PT <= ${maxPt})`,
        coefs: { PT: 1 },
        sense: '<=',
        rhs: maxPt,
      });

      const sol = solveMILP({ sense: 'min', variables, constraints });
      if (sol.status !== 'optimal') {
        return {
          status: 'infeasible',
          objectiveValue: null,
          objectiveLabel: 'Chi phí nhân sự ngày tối thiểu',
          formattedObjective: 'Vô nghiệm',
          variables: [],
          constraintChecks: [],
          explanationVi: ['Không có phương án khả thi với cấu hình ca hiện tại.'],
          explanationEn: ['Infeasible teller schedule.'],
        };
      }

      const checks = buildConstraintChecks(constraints, sol.values);
      const ft1 = Math.round(sol.values.FT1 ?? 0);
      const ft2 = Math.round(sol.values.FT2 ?? 0);
      const pt = Math.round(sol.values.PT ?? 0);

      const scheduleRows = hourLabels.map((hLbl, h) => {
        const c1 = ft1 * (Number(cov[0]?.[h]) || 0);
        const c2 = ft2 * (Number(cov[1]?.[h]) || 0);
        const c3 = pt * (Number(cov[2]?.[h]) || 0);
        const tot = c1 + c2 + c3;
        return [hLbl, req[h], c1, c2, c3, tot, tot - req[h]];
      });

      return {
        status: 'optimal',
        objectiveValue: sol.objective,
        objectiveLabel: 'Tổng chi phí giao dịch viên mỗi ngày',
        formattedObjective: formatUsd(sol.objective, 0),
        variables: [
          {
            name: 'FT1 (8h–17h, nghỉ trưa 12–13h)',
            value: ft1,
            formatted: `${ft1} người (${formatUsd(ft1 * ftCost)})`,
            group: 'Giao dịch viên Full-time',
          },
          {
            name: 'FT2 (9h–18h, nghỉ trưa 13–14h)',
            value: ft2,
            formatted: `${ft2} người (${formatUsd(ft2 * ftCost)})`,
            group: 'Giao dịch viên Full-time',
          },
          {
            name: `PT (10h–14h, tối đa ${maxPt} người)`,
            value: pt,
            formatted: `${pt} người (${formatUsd(pt * ptCost)})`,
            group: 'Giao dịch viên Part-time',
          },
        ],
        scheduleTable: {
          title: 'Bảng trực quầy chi tiết từng giờ (8h00 – 18h00)',
          headers: ['Khung giờ', 'Nhu cầu', 'FT1 trực', 'FT2 trực', 'PT trực', 'Tổng trực', 'Dư thừa'],
          rows: scheduleRows,
        },
        constraintChecks: checks,
        explanationVi: [
          `Vì PT chỉ tốn ${formatUsd(ptCost)} cho 4 giờ cao điểm trưa (10h–14h, tức $15/giờ rẻ hơn nhiều so với $37.50/giờ của FT), Solver tận dụng tối đa hạn mức PT = ${pt} người.`,
          `Khung 12h–13h cần 9 người khi FT1 nghỉ ăn trưa → FT2 + PT >= 9 ⇒ FT2 >= ${9 - pt}. Khung 17h–18h cũng cần 5 người (chỉ FT2 trực) ⇒ FT2 = ${ft2}.`,
          `Khung 13h–14h cần 8 người khi FT2 nghỉ ăn trưa → FT1 + PT >= 8, kết hợp khung 8h–9h cần 4 người ⇒ FT1 = ${ft1}. Tổng chi phí tối ưu: ${ft1}×$${ftCost} + ${ft2}×$${ftCost} + ${pt}×$${ptCost} = ${formatUsd(sol.objective)}.`,
        ],
        explanationEn: [
          `Optimal staffing uses FT1=${ft1}, FT2=${ft2}, and PT=${pt} (hitting the PT cap of ${maxPt}) for a minimum daily cost of ${formatUsd(sol.objective)}.`,
        ],
      };
    },
  },

  // =========================================================================
  // 7. Prob 68.6: Houston Credit Union Tellers (9am–5pm, Figure 68-5)
  // =========================================================================
  {
    id: 'ch68-p6',
    chapter: 68,
    code: 'Prob 68.6',
    titleVi: 'Giao dịch viên Quỹ tín dụng Houston (9h00 – 17h00, Figure 68-5)',
    titleEn: 'Houston Credit Union Tellers (9am–5pm, Figure 68-5)',
    category: 'workforce',
    summaryVi:
      'Quỹ tín dụng Houston mở cửa các ngày trong tuần từ 9h sáng đến 5h chiều (8 khung giờ). Giao dịch viên toàn thời gian (FT) làm xuyên suốt cả ngày (không nghỉ trưa) được trả $200/ngày. Giao dịch viên bán thời gian (PT) làm khung cao điểm trưa 11h–13h được trả $80/ngày. Xác định số lượng FT và PT (hoặc thêm ca PT tùy chỉnh trong ma trận) để tối thiểu hóa chi phí nhân công hàng ngày.',
    summaryEn:
      'Houston Credit Union is open 9am–5pm with hourly demands [12, 7, 13, 15, 11, 10, 6, 7] (Figure 68-5). Full-time tellers work 9am–5pm (no lunch) for $200/day; part-time tellers work 11am–1pm for $80/day. Minimize daily labor cost.',
    dataNoteVi:
      'Dữ liệu chuẩn từ Figure 68-5 của Winston: Nhu cầu 9h → 17h là [12, 7, 13, 15, 11, 10, 6, 7]. Vì khung 9–10h cần 12 người mà chỉ có FT trực, cần ít nhất FT = 12; vào khung cao điểm 12–13h cần 15 người nên thuê thêm PT = 3 → Tổng chi phí tối ưu = $2,640/ngày.',
    tables: [
      {
        key: 'hourlyDemand',
        label: 'Nhu cầu giao dịch viên mỗi giờ từ 9h00 đến 17h00 (Figure 68-5)',
        rowLabels: ['Số giao dịch viên cần'],
        colLabels: ['9–10h', '10–11h', '11–12h', '12–13h', '13–14h', '14–15h', '15–16h', '16–17h'],
        values: [[12, 7, 13, 15, 11, 10, 6, 7]],
        editable: true,
      },
      {
        key: 'shiftMatrix',
        label: 'Chi phí & Ma trận phủ giờ của từng loại ca (1 = Làm việc, 0 = Nghỉ)',
        rowLabels: ['Full-time (9h–17h, không nghỉ trưa)', 'Part-time (11h–13h cao điểm trưa)'],
        colLabels: [
          'Lương ($/ngày)',
          '9–10h',
          '10–11h',
          '11–12h',
          '12–13h',
          '13–14h',
          '14–15h',
          '15–16h',
          '16–17h',
        ],
        values: [
          [200, 1, 1, 1, 1, 1, 1, 1, 1],
          [80, 0, 0, 1, 1, 0, 0, 0, 0],
        ],
        editable: true,
      },
    ],
    scalars: [],
    excelGuide: {
      targetCell: 'B9 (Tổng chi phí lương ngày)',
      objective: 'Min',
      changingCells: 'B5:B6 (Số nhân viên Full-time và Part-time)',
      constraints: [
        'D11:K11 >= D13:K13 (Số giao dịch viên làm việc mỗi giờ >= Nhu cầu Figure 68-5)',
        'B5:B6 = integer, >= 0',
      ],
      keyFormulas: [
        'B9 = SUMPRODUCT(B5:B6, C5:C6)',
        'D11 = SUMPRODUCT($B$5:$B$6, D5:D6) (kéo sang K11 cho 8 khung giờ)',
      ],
      solverMethod: 'Simplex LP',
    },
    solve: (tables): SolutionResult => {
      const hourLabels = ['9–10h', '10–11h', '11–12h', '12–13h', '13–14h', '14–15h', '15–16h', '16–17h'];
      const req = getRowValues(tables, 'hourlyDemand', [12, 7, 13, 15, 11, 10, 6, 7]);
      const defaultShifts = [
        [200, 1, 1, 1, 1, 1, 1, 1, 1],
        [80, 0, 0, 1, 1, 0, 0, 0, 0],
      ];
      const shiftMat =
        tables.shiftMatrix && tables.shiftMatrix.length > 0 ? tables.shiftMatrix : defaultShifts;
      const shiftNames = ['Full-time (9h–17h)', 'Part-time (11h–13h)'];

      const variables: MILPVariable[] = shiftMat.map((row, s) => ({
        name: `S_${s}`,
        coef: Number(row[0]) || 0,
        lb: 0,
        type: 'integer',
      }));

      const constraints: MILPConstraint[] = hourLabels.map((hLbl, h) => {
        const coefs: Record<string, number> = {};
        for (let s = 0; s < shiftMat.length; s++) {
          const flag = Number(shiftMat[s]?.[h + 1]) || 0;
          if (flag !== 0) coefs[`S_${s}`] = flag;
        }
        return {
          name: `Khung ${hLbl} (>= ${req[h]})`,
          coefs,
          sense: '>=',
          rhs: req[h],
        };
      });

      const sol = solveMILP({ sense: 'min', variables, constraints });
      if (sol.status !== 'optimal') {
        return {
          status: 'infeasible',
          objectiveValue: null,
          objectiveLabel: 'Chi phí nhân công ngày tối thiểu',
          formattedObjective: 'Vô nghiệm',
          variables: [],
          constraintChecks: [],
          explanationVi: ['Không thể đáp ứng đủ tất cả các khung giờ với ma trận ca hiện tại.'],
          explanationEn: ['Infeasible shift coverage.'],
        };
      }

      const checks = buildConstraintChecks(constraints, sol.values);
      const varResults = shiftMat.map((row, s) => {
        const count = Math.round(sol.values[`S_${s}`] ?? 0);
        const wage = Number(row[0]) || 0;
        const label = shiftNames[s] ?? `Ca ${s + 1}`;
        return {
          name: `${label} (${formatUsd(wage)}/ngày)`,
          value: count,
          formatted: `${count} người (${formatUsd(count * wage)})`,
          group: 'Biên chế giao dịch viên',
        };
      });

      const scheduleRows = hourLabels.map((hLbl, h) => {
        const counts = shiftMat.map(
          (row, s) => Math.round(sol.values[`S_${s}`] ?? 0) * (Number(row[h + 1]) || 0)
        );
        const total = counts.reduce((a, b) => a + b, 0);
        return [hLbl, req[h], counts[0] ?? 0, counts[1] ?? 0, total, total - req[h]];
      });

      return {
        status: 'optimal',
        objectiveValue: sol.objective,
        objectiveLabel: 'Tổng chi phí giao dịch viên tối thiểu',
        formattedObjective: formatUsd(sol.objective, 0),
        variables: varResults,
        scheduleTable: {
          title: 'Quân số giao dịch viên trực mỗi giờ tại Houston Credit Union',
          headers: ['Khung giờ', 'Nhu cầu', 'Full-time', 'Part-time', 'Tổng trực', 'Dư thừa'],
          rows: scheduleRows,
        },
        constraintChecks: checks,
        explanationVi: [
          `Ngoài khung cao điểm trưa 11h–13h, mức nhu cầu lớn nhất rơi vào khung 9h–10h (${req[0]} người) và 13h–14h (${req[4]} người), do đó bắt buộc phải thuê tối thiểu FT = ${Math.round(sol.values.S_0 ?? 0)} nhân viên toàn thời gian.`,
          `Tại đỉnh cao điểm 12h–13h (cần ${req[3]} người), thuê bổ sung ${Math.round(sol.values.S_1 ?? 0)} nhân viên Part-time ($80/người) rẻ hơn nhiều so với thuê thêm Full-time ($200/người).`,
          `Tổng chi phí nhân sự tối ưu trong ngày đạt ${formatUsd(sol.objective, 0)}.`,
        ],
        explanationEn: [
          `Hires ${Math.round(sol.values.S_0 ?? 0)} full-time tellers and ${Math.round(sol.values.S_1 ?? 0)} part-time tellers (11am–1pm) for an optimal daily cost of ${formatUsd(sol.objective, 0)}.`,
        ],
      };
    },
  },
];
