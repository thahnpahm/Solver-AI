import React, { useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { ArrowRight, Download, Play } from 'lucide-react';
import { ChapterNumber, ProblemSpec, SolutionResult } from '../types';
import { buildProblemWorkbook, exportProblemToExcel } from '../engine/excelExport';

const xlsxLib: typeof XLSX =
  (XLSX as unknown as { default?: typeof XLSX }).default ?? XLSX;

interface TestSuiteViewProps {
  problems: ProblemSpec[];
  onJumpToProblem: (id: string) => void;
  lang: 'vi' | 'en';
}

interface TestRecord {
  problem: ProblemSpec;
  solution: SolutionResult;
  tables: Record<string, number[][]>;
  scalars: Record<string, number>;
  elapsedMs: number;
  passed: boolean;
  satisfiedCount: number;
  totalConstraints: number;
}

export const TestSuiteView: React.FC<TestSuiteViewProps> = ({
  problems,
  onJumpToProblem,
  lang,
}) => {
  const [runCounter, setRunCounter] = useState(0);
  const [chapterFilter, setChapterFilter] = useState<'all' | ChapterNumber>('all');

  const { records, totalMs } = useMemo(() => {
    void runCounter;
    let sumMs = 0;
    const list: TestRecord[] = problems.map((prob) => {
      const tMap: Record<string, number[][]> = {};
      for (const t of prob.tables) {
        tMap[t.key] = t.values.map((r) => [...r]);
      }
      const sMap: Record<string, number> = {};
      for (const s of prob.scalars) {
        sMap[s.key] = s.value;
      }

      const t0 = performance.now();
      const sol = prob.solve(tMap, sMap);
      const t1 = performance.now();
      const dt = Math.max(0.02, t1 - t0);
      sumMs += dt;

      const satisfiedCount = sol.constraintChecks.filter((c) => c.satisfied).length;
      const totalConstraints = sol.constraintChecks.length;
      const allConstraintsOk = satisfiedCount === totalConstraints;
      const statusOk =
        sol.status === 'optimal' || sol.status === 'feasible' || sol.status === 'info';

      return {
        problem: prob,
        solution: sol,
        tables: tMap,
        scalars: sMap,
        elapsedMs: dt,
        passed: statusOk && allConstraintsOk,
        satisfiedCount,
        totalConstraints,
      };
    });

    return { records: list, totalMs: sumMs };
  }, [problems, runCounter]);

  const passedCount = records.filter((r) => r.passed).length;
  const visibleRecords =
    chapterFilter === 'all'
      ? records
      : records.filter((r) => r.problem.chapter === chapterFilter);

  const handleDownloadMasterWorkbook = () => {
    const wb = xlsxLib.utils.book_new();

    const summaryRows: Array<Array<string | number>> = [
      ['BẢNG TỔNG HỢP LỜI GIẢI TỐI ƯU CHƯƠNG 68, 69, 70, 71 (WINSTON 7E)'],
      ['Engine: 100% Local Two-Phase Simplex + Branch-and-Bound MILP'],
      [],
      [
        'Mã bài',
        'Chương',
        'Tên bài toán',
        'Trạng thái',
        'Mục tiêu',
        'Giá trị Tối ưu',
        'Ràng buộc Đạt',
        'Target Cell',
        'Changing Cells',
        'Phương pháp Excel Solver',
      ],
    ];

    for (const rec of records) {
      summaryRows.push([
        rec.problem.code,
        `Ch.${rec.problem.chapter}`,
        rec.problem.titleVi,
        rec.solution.status.toUpperCase(),
        rec.solution.objectiveLabel,
        rec.solution.formattedObjective,
        `${rec.satisfiedCount}/${rec.totalConstraints}`,
        rec.problem.excelGuide.targetCell,
        rec.problem.excelGuide.changingCells,
        rec.problem.excelGuide.solverMethod,
      ]);
    }

    const summarySheet = xlsxLib.utils.aoa_to_sheet(summaryRows);
    summarySheet['!cols'] = [
      { wch: 12 },
      { wch: 9 },
      { wch: 44 },
      { wch: 12 },
      { wch: 28 },
      { wch: 20 },
      { wch: 15 },
      { wch: 14 },
      { wch: 18 },
      { wch: 18 },
    ];
    xlsxLib.utils.book_append_sheet(wb, summarySheet, 'Tong_Hop_Ch68_71');

    const usedNames = new Set<string>(['Tong_Hop_Ch68_71']);
    for (const rec of records) {
      let sheetName = rec.problem.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 31);
      if (usedNames.has(sheetName)) {
        sheetName = `${sheetName.slice(0, 28)}_${usedNames.size}`;
      }
      usedNames.add(sheetName);

      const singleWb = buildProblemWorkbook(
        rec.problem,
        rec.tables,
        rec.scalars,
        rec.solution
      );
      const modelSheet = singleWb.Sheets[singleWb.SheetNames[0]];
      if (modelSheet) {
        xlsxLib.utils.book_append_sheet(wb, modelSheet, sheetName);
      }
    }

    xlsxLib.writeFile(wb, 'Winston_Ch68_71_All_Solutions.xlsx');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      {/* Clean 4-Cell Metric Strip */}
      <div className="metric-strip cols-4">
        <div className="metric-cell">
          <span className="metric-label">
            {lang === 'vi' ? 'Bài toán đạt chuẩn' : 'Verified Models'}
          </span>
          <span className="metric-value mono">
            {passedCount} / {records.length}
          </span>
        </div>

        <div className="metric-cell">
          <span className="metric-label">
            {lang === 'vi' ? 'Tỷ lệ ràng buộc' : 'Constraint Rate'}
          </span>
          <span className="metric-value mono accent-text">
            {records.length > 0 ? ((passedCount / records.length) * 100).toFixed(1) : '0.0'}%
          </span>
        </div>

        <div className="metric-cell">
          <span className="metric-label">
            {lang === 'vi' ? 'Tổng thời gian giải' : 'Total Solve Time'}
          </span>
          <span className="metric-value mono">{totalMs.toFixed(1)} ms</span>
        </div>

        <div className="metric-cell">
          <span className="metric-label">
            {lang === 'vi' ? 'Bộ giải' : 'Engine'}
          </span>
          <span className="metric-value mono" style={{ fontSize: '1.05rem', marginTop: 4 }}>
            Local MILP
          </span>
        </div>
      </div>

      {/* Main Test Table Panel */}
      <section className="panel">
        <div className="panel-header">
          <div className="segmented-control">
            {(['all', 68, 69, 70, 71] as Array<'all' | ChapterNumber>).map((ch) => (
              <button
                key={String(ch)}
                type="button"
                className={`seg-btn ${chapterFilter === ch ? 'active' : ''}`}
                onClick={() => setChapterFilter(ch)}
              >
                {ch === 'all'
                  ? lang === 'vi'
                    ? `Tất cả (${records.length})`
                    : `All (${records.length})`
                  : `Ch.${ch} (${records.filter((r) => r.problem.chapter === ch).length})`}
              </button>
            ))}
          </div>

          <div className="btn-row">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setRunCounter((c) => c + 1)}
            >
              <Play size={13} />
              {lang === 'vi' ? 'Chạy lại' : 'Re-run'}
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={handleDownloadMasterWorkbook}
            >
              <Download size={13} />
              {lang === 'vi' ? 'Tải trọn bộ (.xlsx)' : 'Export All (.xlsx)'}
            </button>
          </div>
        </div>

        <div className="sheet-wrapper" style={{ maxHeight: 660 }}>
          <table className="sheet-table">
            <thead>
              <tr>
                <th>{lang === 'vi' ? 'Mã' : 'Code'}</th>
                <th style={{ textAlign: 'left' }}>{lang === 'vi' ? 'Tên bài toán' : 'Problem'}</th>
                <th style={{ textAlign: 'left' }}>{lang === 'vi' ? 'Mục tiêu' : 'Objective'}</th>
                <th>{lang === 'vi' ? 'Nghiệm tối ưu' : 'Optimal'}</th>
                <th style={{ textAlign: 'center' }}>{lang === 'vi' ? 'Ràng buộc' : 'Constraints'}</th>
                <th>{lang === 'vi' ? 'Thời gian' : 'Time'}</th>
                <th style={{ textAlign: 'center' }}>{lang === 'vi' ? 'Trạng thái' : 'Status'}</th>
                <th style={{ textAlign: 'center' }}>{lang === 'vi' ? 'Thao tác' : 'Actions'}</th>
              </tr>
            </thead>
            <tbody>
              {visibleRecords.map((rec) => (
                <tr key={rec.problem.id}>
                  <td className="row-header mono">{rec.problem.code}</td>
                  <td style={{ textAlign: 'left', fontFamily: 'inherit', fontWeight: 500 }}>
                    {lang === 'vi' ? rec.problem.titleVi : rec.problem.titleEn}
                  </td>
                  <td style={{ textAlign: 'left', fontFamily: 'inherit', color: 'var(--text-secondary)' }}>
                    {rec.solution.objectiveLabel}
                  </td>
                  <td className="accent-text">{rec.solution.formattedObjective}</td>
                  <td style={{ textAlign: 'center' }}>
                    {rec.satisfiedCount}/{rec.totalConstraints}
                  </td>
                  <td>{rec.elapsedMs.toFixed(2)} ms</td>
                  <td style={{ textAlign: 'center' }}>
                    <span className="status-dot-pill">
                      <span className={`dot ${rec.passed ? 'dot-ok' : 'dot-fail'}`} />
                      {rec.passed ? 'PASS' : 'FAIL'}
                    </span>
                  </td>
                  <td style={{ textAlign: 'center' }}>
                    <div style={{ display: 'inline-flex', gap: '0.35rem', justifyContent: 'center' }}>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => onJumpToProblem(rec.problem.id)}
                      >
                        {lang === 'vi' ? 'Mở' : 'Open'} <ArrowRight size={12} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        title={lang === 'vi' ? 'Xuất Excel bài này' : 'Export .xlsx'}
                        onClick={() =>
                          exportProblemToExcel(
                            rec.problem,
                            rec.tables,
                            rec.scalars,
                            rec.solution
                          )
                        }
                      >
                        .xlsx
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
