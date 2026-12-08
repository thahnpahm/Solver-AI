import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  FileSpreadsheet,
  RotateCcw,
  Search,
  Upload,
  XCircle,
} from 'lucide-react';
import { ChapterNumber, ProblemSpec, SolutionResult } from '../types';
import {
  exportPracticeTemplateToExcel,
  exportProblemToExcel,
  parseExcelWorkbook,
} from '../engine/excelExport';
import { AnimatedNumberText } from './Motion';

interface ProblemWorkbenchProps {
  problems: ProblemSpec[];
  selectedProblemId: string;
  onSelectProblem: (id: string) => void;
  lang: 'vi' | 'en';
}

type WorkbenchSubTab = 'model' | 'analysis' | 'excel';

function cloneTables(problem: ProblemSpec): Record<string, number[][]> {
  const map: Record<string, number[][]> = {};
  for (const t of problem.tables) {
    map[t.key] = t.values.map((row) => [...row]);
  }
  return map;
}

function cloneScalars(problem: ProblemSpec): Record<string, number> {
  const map: Record<string, number> = {};
  for (const s of problem.scalars) {
    map[s.key] = s.value;
  }
  return map;
}

function extractNumericBlock(
  rawRows: Array<Array<string | number | null>>,
  expectedRows: number,
  expectedCols: number
): number[][] | null {
  const numericRows: number[][] = [];
  for (const row of rawRows) {
    if (!Array.isArray(row)) continue;
    const nums: number[] = [];
    for (const cell of row) {
      if (typeof cell === 'number' && Number.isFinite(cell)) {
        nums.push(cell);
      } else if (typeof cell === 'string' && cell.trim() !== '') {
        const cleaned = cell.replace(/[$,%\s,]/g, '');
        const parsed = Number(cleaned);
        if (!Number.isNaN(parsed) && Number.isFinite(parsed)) {
          nums.push(parsed);
        }
      }
    }
    if (nums.length >= Math.min(expectedCols, 1)) {
      numericRows.push(nums);
    }
  }
  if (numericRows.length === 0) return null;

  const matchingRows = numericRows.filter((r) => r.length >= expectedCols);
  const source = matchingRows.length >= expectedRows ? matchingRows : numericRows;

  const result: number[][] = [];
  for (let i = 0; i < expectedRows; i++) {
    const srcRow = source[i];
    if (!srcRow) break;
    const offset = srcRow.length > expectedCols ? srcRow.length - expectedCols : 0;
    const rowSlice: number[] = [];
    for (let j = 0; j < expectedCols; j++) {
      rowSlice.push(srcRow[offset + j] ?? 0);
    }
    result.push(rowSlice);
  }
  return result.length > 0 ? result : null;
}

export const ProblemWorkbench: React.FC<ProblemWorkbenchProps> = ({
  problems,
  selectedProblemId,
  onSelectProblem,
  lang,
}) => {
  const [chapterFilter, setChapterFilter] = useState<'all' | ChapterNumber>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [subTab, setSubTab] = useState<WorkbenchSubTab>('model');
  const [tablesState, setTablesState] = useState<Record<string, number[][]>>({});
  const [scalarsState, setScalarsState] = useState<Record<string, number>>({});
  const [activeTableKey, setActiveTableKey] = useState<string>('');
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const [copiedFormulaIdx, setCopiedFormulaIdx] = useState<number | null>(null);
  const [showOnlyNonZeroVars, setShowOnlyNonZeroVars] = useState<boolean>(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const selectedProblem = useMemo(
    () => problems.find((p) => p.id === selectedProblemId) ?? problems[0],
    [problems, selectedProblemId]
  );

  useEffect(() => {
    if (!selectedProblem) return;
    setTablesState(cloneTables(selectedProblem));
    setScalarsState(cloneScalars(selectedProblem));
    setActiveTableKey(selectedProblem.tables[0]?.key ?? '');
    setUploadNotice(null);
    setShowOnlyNonZeroVars(false);
  }, [selectedProblem]);

  const filteredProblems = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return problems.filter((p) => {
      if (chapterFilter !== 'all' && p.chapter !== chapterFilter) return false;
      if (!q) return true;
      return (
        p.code.toLowerCase().includes(q) ||
        p.titleVi.toLowerCase().includes(q) ||
        p.titleEn.toLowerCase().includes(q) ||
        p.summaryVi.toLowerCase().includes(q) ||
        `ch${p.chapter}`.includes(q) ||
        `chương ${p.chapter}`.includes(q)
      );
    });
  }, [problems, chapterFilter, searchTerm]);

  const solution: SolutionResult = useMemo(() => {
    if (!selectedProblem) {
      return {
        status: 'info',
        objectiveValue: null,
        objectiveLabel: 'N/A',
        formattedObjective: '-',
        variables: [],
        constraintChecks: [],
        explanationVi: [],
        explanationEn: [],
      };
    }

    const effectiveTables: Record<string, number[][]> = {};
    for (const t of selectedProblem.tables) {
      effectiveTables[t.key] = tablesState[t.key] ?? t.values;
    }
    const effectiveScalars: Record<string, number> = {};
    for (const s of selectedProblem.scalars) {
      effectiveScalars[s.key] =
        scalarsState[s.key] !== undefined ? scalarsState[s.key] : s.value;
    }

    try {
      return selectedProblem.solve(effectiveTables, effectiveScalars);
    } catch (err) {
      return {
        status: 'infeasible',
        objectiveValue: null,
        objectiveLabel: 'Lỗi giải mô hình',
        formattedObjective: 'Error',
        variables: [],
        constraintChecks: [],
        explanationVi: [
          `Không thể giải với dữ liệu hiện tại: ${err instanceof Error ? err.message : String(err)}`,
        ],
        explanationEn: [
          `Solve error: ${err instanceof Error ? err.message : String(err)}`,
        ],
      };
    }
  }, [selectedProblem, tablesState, scalarsState]);

  const handleResetDefaults = () => {
    if (!selectedProblem) return;
    setTablesState(cloneTables(selectedProblem));
    setScalarsState(cloneScalars(selectedProblem));
    setUploadNotice(
      lang === 'vi'
        ? 'Đã khôi phục dữ liệu mặc định của giáo trình.'
        : 'Restored textbook defaults.'
    );
  };

  const handleScalarChange = (key: string, raw: string) => {
    const parsed = Number(raw);
    if (Number.isNaN(parsed)) return;
    setScalarsState((prev) => ({ ...prev, [key]: parsed }));
  };

  const handleCellChange = (tableKey: string, rIdx: number, cIdx: number, raw: string) => {
    const parsed = raw === '' || raw === '-' ? 0 : Number(raw);
    if (Number.isNaN(parsed)) return;
    setTablesState((prev) => {
      const current = prev[tableKey] ?? [];
      const next = current.map((row, ri) =>
        ri === rIdx ? row.map((cell, ci) => (ci === cIdx ? parsed : cell)) : row
      );
      return { ...prev, [tableKey]: next };
    });
  };

  const handleExcelFileUpload = async (file: File) => {
    if (!selectedProblem) return;
    try {
      const buffer = await file.arrayBuffer();
      const parsed = parseExcelWorkbook(buffer);
      const firstSheetName = parsed.sheetNames[0];
      if (!firstSheetName) {
        setUploadNotice(
          lang === 'vi' ? 'File Excel không có sheet dữ liệu nào.' : 'Workbook contains no sheets.'
        );
        return;
      }

      const targetTable =
        selectedProblem.tables.find((t) => t.key === activeTableKey) ?? selectedProblem.tables[0];

      if (!targetTable) {
        setUploadNotice(
          lang === 'vi'
            ? `Đã đọc "${file.name}", nhưng bài toán này chỉ dùng tham số vô hướng.`
            : `Loaded "${file.name}", but this problem only uses scalar inputs.`
        );
        return;
      }

      const expectedRows = targetTable.values.length;
      const expectedCols = targetTable.values[0]?.length ?? 1;
      const rawSheet = parsed.sheets[firstSheetName] ?? [];
      const extracted = extractNumericBlock(rawSheet, expectedRows, expectedCols);

      if (!extracted) {
        setUploadNotice(
          lang === 'vi'
            ? `Không tìm thấy vùng số hợp lệ trong sheet "${firstSheetName}".`
            : `Could not find a valid numeric matrix in sheet "${firstSheetName}".`
        );
        return;
      }

      setTablesState((prev) => {
        const base = prev[targetTable.key] ?? targetTable.values;
        const merged = base.map((row, ri) =>
          row.map((val, ci) =>
            extracted[ri] !== undefined && extracted[ri][ci] !== undefined
              ? extracted[ri][ci]
              : val
          )
        );
        return { ...prev, [targetTable.key]: merged };
      });

      setUploadNotice(
        lang === 'vi'
          ? `Đã nạp "${file.name}" vào bảng "${targetTable.label}" và cập nhật lời giải.`
          : `Imported "${file.name}" into "${targetTable.label}".`
      );
    } catch (err) {
      setUploadNotice(
        lang === 'vi'
          ? `Lỗi đọc file Excel: ${err instanceof Error ? err.message : String(err)}`
          : `Failed to parse Excel file: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  const handleCopyFormula = async (formula: string, idx: number) => {
    try {
      await navigator.clipboard.writeText(formula);
      setCopiedFormulaIdx(idx);
      setTimeout(() => setCopiedFormulaIdx(null), 1800);
    } catch {
      setCopiedFormulaIdx(idx);
      setTimeout(() => setCopiedFormulaIdx(null), 1800);
    }
  };

  if (!selectedProblem) return null;

  const chapterTabs: Array<{ key: 'all' | ChapterNumber; label: string }> = [
    { key: 'all', label: lang === 'vi' ? 'Tất cả' : 'All' },
    { key: 68, label: '68' },
    { key: 69, label: '69' },
    { key: 70, label: '70' },
    { key: 71, label: '71' },
  ];

  const displayedVariables = showOnlyNonZeroVars
    ? solution.variables.filter((v) => Math.abs(v.value) > 1e-7)
    : solution.variables;

  const satisfiedCount = solution.constraintChecks.filter((c) => c.satisfied).length;
  const totalConstraints = solution.constraintChecks.length;

  return (
    <div className="workbench-grid">
      {/* Left Rail */}
      <aside className="sidebar-panel">
        <div className="sidebar-top">
          <div className="chapter-tabs">
            {chapterTabs.map((ct) => (
              <button
                key={String(ct.key)}
                type="button"
                className={`chapter-tab-btn ${chapterFilter === ct.key ? 'active' : ''}`}
                onClick={() => setChapterFilter(ct.key)}
              >
                {ct.label}
              </button>
            ))}
          </div>

          <div className="search-box">
            <Search size={14} />
            <input
              type="text"
              className="search-input"
              placeholder={
                lang === 'vi' ? 'Tìm mã hoặc tên bài...' : 'Search problem...'
              }
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
        </div>

        <div className="problem-list">
          {filteredProblems.map((prob) => (
            <button
              key={prob.id}
              type="button"
              data-active={prob.id === selectedProblem.id}
              className={`problem-item ${prob.id === selectedProblem.id ? 'active' : ''}`}
              onClick={() => onSelectProblem(prob.id)}
            >
              <span className="problem-code mono">{prob.code}</span>
              <span className="problem-item-title">
                {lang === 'vi' ? prob.titleVi : prob.titleEn}
              </span>
            </button>
          ))}
          {filteredProblems.length === 0 && (
            <div style={{ padding: '1rem', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
              {lang === 'vi' ? 'Không tìm thấy bài toán.' : 'No matching problems.'}
            </div>
          )}
        </div>
      </aside>

      {/* Right Main Workspace */}
      <div className="workbench-main" key={selectedProblem.id}>
        {/* Header Row */}
        <header className="wb-header">
          <div style={{ flex: 1, minWidth: 260 }}>
            <div className="wb-meta mono">
              Ch.{selectedProblem.chapter} · {selectedProblem.category.replace('_', ' ')} · {selectedProblem.code}
            </div>
            <h2 className="problem-hero-title">
              {lang === 'vi' ? selectedProblem.titleVi : selectedProblem.titleEn}
            </h2>
            <p className="problem-summary">
              {lang === 'vi' ? selectedProblem.summaryVi : selectedProblem.summaryEn}
            </p>

            {selectedProblem.dataNoteVi && (
              <div className="alert-note">
                <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
                <div>
                  <strong>{lang === 'vi' ? 'Lưu ý: ' : 'Note: '}</strong>
                  {selectedProblem.dataNoteVi}
                </div>
              </div>
            )}
          </div>

          <div className="btn-row">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() =>
                exportPracticeTemplateToExcel(selectedProblem, tablesState, scalarsState, solution)
              }
            >
              <FileSpreadsheet size={14} />
              {lang === 'vi' ? 'Tải Mẫu (.xlsx)' : 'Template (.xlsx)'}
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() =>
                exportProblemToExcel(selectedProblem, tablesState, scalarsState, solution)
              }
            >
              <Download size={14} />
              {lang === 'vi' ? 'Xuất Bài Giải (.xlsx)' : 'Export Solution (.xlsx)'}
            </button>
          </div>
        </header>

        {/* Flat 3-Cell Metric Strip */}
        <div className="metric-strip">
          <div className="metric-cell">
            <span className="metric-label">{solution.objectiveLabel}</span>
            <span className="metric-value mono">
              <AnimatedNumberText text={solution.formattedObjective} />
            </span>
          </div>
          <div className="metric-cell">
            <span className="metric-label">{lang === 'vi' ? 'Trạng thái' : 'Status'}</span>
            <span className="status-dot-pill" style={{ marginTop: 4 }}>
              <span
                className={`dot ${solution.status === 'infeasible' ? 'dot-fail' : 'dot-ok'}`}
              />
              {solution.status === 'optimal'
                ? 'Optimal'
                : solution.status === 'feasible'
                ? 'Feasible'
                : solution.status === 'infeasible'
                ? 'Infeasible'
                : 'Guide'}
            </span>
          </div>
          <div className="metric-cell">
            <span className="metric-label">{lang === 'vi' ? 'Ràng buộc' : 'Constraints'}</span>
            <span className="metric-value mono" style={{ fontSize: '1.1rem', marginTop: 2 }}>
              {satisfiedCount} / {totalConstraints} {lang === 'vi' ? 'Đạt' : 'OK'}
            </span>
          </div>
        </div>

        {/* Clean Underline Sub-Tabs */}
        <div className="subtabs-bar" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'model'}
            className={`subtab-btn ${subTab === 'model' ? 'active' : ''}`}
            onClick={() => setSubTab('model')}
          >
            {lang === 'vi' ? 'Dữ liệu & Lời giải' : 'Data & Solution'}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'analysis'}
            className={`subtab-btn ${subTab === 'analysis' ? 'active' : ''}`}
            onClick={() => setSubTab('analysis')}
          >
            {lang === 'vi'
              ? `Ràng buộc & Giải thích (${totalConstraints})`
              : `Constraints & Analysis (${totalConstraints})`}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'excel'}
            className={`subtab-btn ${subTab === 'excel' ? 'active' : ''}`}
            onClick={() => setSubTab('excel')}
          >
            {lang === 'vi' ? 'Hướng dẫn Excel Solver' : 'Excel Solver Guide'}
          </button>
        </div>

        {/* SUB-TAB 1: DATA & SOLUTION */}
        {subTab === 'model' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            {(selectedProblem.scalars.length > 0 || selectedProblem.tables.length > 0) && (
              <section className="panel">
                <div className="panel-header">
                  <h3 className="panel-title">
                    {lang === 'vi' ? 'Dữ liệu đầu vào' : 'Input Parameters'}
                  </h3>

                  <div className="btn-row">
                    {selectedProblem.tables.length > 1 && (
                      <select
                        className="themed-select"
                        value={activeTableKey}
                        onChange={(e) => setActiveTableKey(e.target.value)}
                      >
                        {selectedProblem.tables.map((t) => (
                          <option key={t.key} value={t.key}>
                            {t.label}
                          </option>
                        ))}
                      </select>
                    )}

                    {selectedProblem.tables.length > 0 && (
                      <>
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept=".xlsx,.xls,.csv"
                          style={{ display: 'none' }}
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void handleExcelFileUpload(f);
                            e.target.value = '';
                          }}
                        />
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => fileInputRef.current?.click()}
                        >
                          <Upload size={13} />
                          {lang === 'vi' ? 'Nạp .xlsx' : 'Import .xlsx'}
                        </button>
                      </>
                    )}

                    <button type="button" className="btn btn-sm" onClick={handleResetDefaults}>
                      <RotateCcw size={13} />
                      {lang === 'vi' ? 'Đặt lại' : 'Reset'}
                    </button>
                  </div>
                </div>

                {selectedProblem.scalars.length > 0 && (
                  <div className="scalars-grid">
                    {selectedProblem.scalars.map((sc) => (
                      <label key={sc.key} className="scalar-field">
                        <span className="scalar-label">
                          <span>{sc.label}</span>
                          {sc.unit && <span className="scalar-unit">({sc.unit})</span>}
                        </span>
                        <input
                          type="number"
                          className="scalar-input"
                          step={sc.step ?? 'any'}
                          value={scalarsState[sc.key] ?? sc.value}
                          onChange={(e) => handleScalarChange(sc.key, e.target.value)}
                        />
                      </label>
                    ))}
                  </div>
                )}

                {selectedProblem.tables.map((tbl) => {
                  const matrix = tablesState[tbl.key] ?? tbl.values;
                  const isEditable = tbl.editable !== false;
                  return (
                    <div key={tbl.key} style={{ marginTop: '0.65rem' }}>
                      <div className="table-section-header">
                        <span className="table-label">{tbl.label}</span>
                        <span className="mono" style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                          {matrix.length} × {matrix[0]?.length ?? 0}
                        </span>
                      </div>

                      <div className="sheet-wrapper">
                        <table className="sheet-table">
                          <thead>
                            <tr>
                              <th>#</th>
                              {tbl.colLabels.map((col, ci) => (
                                <th key={ci}>{col}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {matrix.map((row, ri) => (
                              <tr key={ri}>
                                <td className="row-header">
                                  {tbl.rowLabels[ri] ?? `Row ${ri + 1}`}
                                </td>
                                {row.map((val, ci) => (
                                  <td key={ci}>
                                    {isEditable ? (
                                      <input
                                        type="number"
                                        step="any"
                                        className="cell-input"
                                        value={val}
                                        onChange={(e) =>
                                          handleCellChange(tbl.key, ri, ci, e.target.value)
                                        }
                                      />
                                    ) : (
                                      <span>{val}</span>
                                    )}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  );
                })}

                {uploadNotice && (
                  <div className="info-banner" style={{ marginTop: '0.75rem' }}>
                    {uploadNotice}
                  </div>
                )}
              </section>
            )}

            {solution.matrixResult && (
              <section className="panel">
                <div className="panel-header">
                  <h3 className="panel-title">{solution.matrixResult.title}</h3>
                </div>
                <div className="sheet-wrapper">
                  <table className="sheet-table">
                    <thead>
                      <tr>
                        <th>{lang === 'vi' ? 'Nguồn / Đích' : 'From / To'}</th>
                        {solution.matrixResult.colLabels.map((c, idx) => (
                          <th key={idx}>{c}</th>
                        ))}
                        <th>{lang === 'vi' ? 'Tổng hàng' : 'Row Total'}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {solution.matrixResult.values.map((row, ri) => {
                        const rowSum = row.reduce((acc, v) => acc + v, 0);
                        return (
                          <tr key={ri}>
                            <td className="row-header">
                              {solution.matrixResult!.rowLabels[ri] ?? `R${ri + 1}`}
                            </td>
                            {row.map((val, ci) => (
                              <td
                                key={ci}
                                className={Math.abs(val) > 1e-7 ? 'accent-text' : 'heatmap-zero'}
                              >
                                {Number.isInteger(val)
                                  ? val.toLocaleString('en-US')
                                  : val.toLocaleString('en-US', { maximumFractionDigits: 2 })}
                              </td>
                            ))}
                            <td className="row-total-cell">
                              {Number.isInteger(rowSum)
                                ? rowSum.toLocaleString('en-US')
                                : rowSum.toLocaleString('en-US', { maximumFractionDigits: 2 })}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {solution.variables.length > 0 && (
              <section className="panel">
                <div className="panel-header">
                  <h3 className="panel-title">
                    {lang === 'vi'
                      ? `Biến quyết định tối ưu (${solution.variables.length})`
                      : `Optimal Decision Variables (${solution.variables.length})`}
                  </h3>
                  {solution.variables.length > 12 && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setShowOnlyNonZeroVars((v) => !v)}
                    >
                      {showOnlyNonZeroVars
                        ? lang === 'vi'
                          ? 'Hiện tất cả'
                          : 'Show all'
                        : lang === 'vi'
                        ? 'Chỉ biến ≠ 0'
                        : 'Non-zero only'}
                    </button>
                  )}
                </div>

                <div className="vars-grid">
                  {displayedVariables.map((v, idx) => {
                    const isNonZero = Math.abs(v.value) > 1e-7;
                    return (
                      <div key={idx} className={`var-card ${isNonZero ? 'nonzero' : ''}`}>
                        <span className="var-name">{v.name}</span>
                        <span className="var-val">{v.formatted}</span>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {solution.scheduleTable && (
              <section className="panel">
                <div className="panel-header">
                  <h3 className="panel-title">{solution.scheduleTable.title}</h3>
                  <span className="mono" style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>
                    {solution.scheduleTable.rows.length}{' '}
                    {lang === 'vi' ? 'kỳ' : 'periods'}
                  </span>
                </div>
                <div className="sheet-wrapper" style={{ maxHeight: 420 }}>
                  <table className="sheet-table">
                    <thead>
                      <tr>
                        {solution.scheduleTable.headers.map((h, i) => (
                          <th key={i}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {solution.scheduleTable.rows.map((r, ri) => (
                        <tr key={ri}>
                          {r.map((cell, ci) => (
                            <td key={ci} className={ci === 0 ? 'row-header' : undefined}>
                              {typeof cell === 'number'
                                ? cell.toLocaleString('en-US', { maximumFractionDigits: 2 })
                                : cell}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </div>
        )}

        {/* SUB-TAB 2: CONSTRAINTS & EXPLANATION */}
        {subTab === 'analysis' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            {solution.constraintChecks.length > 0 && (
              <section className="panel">
                <div className="panel-header">
                  <h3 className="panel-title">
                    {lang === 'vi'
                      ? 'Kiểm chứng Ràng buộc & Độ dư (Slack)'
                      : 'Constraint Satisfaction & Slack'}
                  </h3>
                  <span className="badge-ok">
                    <Check size={12} />
                    {satisfiedCount}/{totalConstraints} {lang === 'vi' ? 'Đạt' : 'OK'}
                  </span>
                </div>

                <div className="sheet-wrapper" style={{ maxHeight: 420 }}>
                  <table className="sheet-table">
                    <thead>
                      <tr>
                        <th>{lang === 'vi' ? 'Ràng buộc' : 'Constraint'}</th>
                        <th>LHS</th>
                        <th style={{ textAlign: 'center' }}>{lang === 'vi' ? 'Dấu' : 'Sense'}</th>
                        <th>RHS</th>
                        <th>Slack</th>
                        <th style={{ textAlign: 'center' }}>
                          {lang === 'vi' ? 'Trạng thái' : 'Status'}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {solution.constraintChecks.map((c, idx) => (
                        <tr key={idx}>
                          <td className="row-header">{c.name}</td>
                          <td>{c.lhs.toLocaleString('en-US', { maximumFractionDigits: 4 })}</td>
                          <td style={{ textAlign: 'center', fontWeight: 600 }}>{c.sense}</td>
                          <td>{c.rhs.toLocaleString('en-US', { maximumFractionDigits: 4 })}</td>
                          <td>{c.slack.toLocaleString('en-US', { maximumFractionDigits: 4 })}</td>
                          <td style={{ textAlign: 'center' }}>
                            {c.satisfied ? (
                              <span className="badge-ok">
                                <Check size={11} /> {lang === 'vi' ? 'Đạt' : 'OK'}
                              </span>
                            ) : (
                              <span className="badge-fail">
                                <XCircle size={11} /> {lang === 'vi' ? 'Vi phạm' : 'Violated'}
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            <section className="panel">
              <div className="panel-header">
                <h3 className="panel-title">
                  {lang === 'vi'
                    ? 'Phân tích mô hình & Nghiệm từng bước'
                    : 'Mathematical & Managerial Explanation'}
                </h3>
              </div>
              <ol className="steps-list">
                {(lang === 'vi' ? solution.explanationVi : solution.explanationEn).map((step, i) => (
                  <li key={i}>{step}</li>
                ))}
              </ol>
            </section>
          </div>
        )}

        {/* SUB-TAB 3: EXCEL SOLVER GUIDE */}
        {subTab === 'excel' && (
          <section className="panel">
            <div className="panel-header">
              <h3 className="panel-title">
                <FileSpreadsheet size={16} />
                {lang === 'vi'
                  ? 'Thiết lập Microsoft Excel Solver'
                  : 'Microsoft Excel Solver Setup'}
              </h3>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() =>
                  exportPracticeTemplateToExcel(
                    selectedProblem,
                    tablesState,
                    scalarsState,
                    solution
                  )
                }
              >
                <Download size={13} />
                {lang === 'vi' ? 'Tải Workbook Mẫu (.xlsx)' : 'Download Practice Template (.xlsx)'}
              </button>
            </div>

            <div className="excel-guide-grid" style={{ marginBottom: '1rem' }}>
              <div className="excel-meta-box">
                <div className="excel-meta-label">Set Objective</div>
                <div className="excel-meta-val">{selectedProblem.excelGuide.targetCell}</div>
              </div>
              <div className="excel-meta-box">
                <div className="excel-meta-label">To</div>
                <div className="excel-meta-val">
                  {selectedProblem.excelGuide.objective === 'ValueOf'
                    ? `Value Of: ${selectedProblem.excelGuide.targetValue ?? ''}`
                    : selectedProblem.excelGuide.objective}
                </div>
              </div>
              <div className="excel-meta-box">
                <div className="excel-meta-label">By Changing Variable Cells</div>
                <div className="excel-meta-val">{selectedProblem.excelGuide.changingCells}</div>
              </div>
              <div className="excel-meta-box">
                <div className="excel-meta-label">Solving Method</div>
                <div className="excel-meta-val">{selectedProblem.excelGuide.solverMethod}</div>
              </div>
            </div>

            <div style={{ marginBottom: '1rem' }}>
              <div className="table-label" style={{ marginBottom: '0.45rem' }}>
                {lang === 'vi' ? 'Subject to the Constraints:' : 'Subject to the Constraints:'}
              </div>
              <ul className="steps-list">
                {selectedProblem.excelGuide.constraints.map((c, idx) => (
                  <li key={idx} className="mono" style={{ fontSize: '0.8rem' }}>
                    {c}
                  </li>
                ))}
              </ul>
            </div>

            <div>
              <div className="table-label" style={{ marginBottom: '0.45rem' }}>
                {lang === 'vi' ? 'Công thức Excel mẫu:' : 'Key Excel Formulas:'}
              </div>
              {selectedProblem.excelGuide.keyFormulas.map((f, idx) => (
                <div key={idx} className="formula-row">
                  <code className="formula-code">{f}</code>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void handleCopyFormula(f, idx)}
                  >
                    {copiedFormulaIdx === idx ? (
                      <>
                        <Check size={12} color="var(--accent-ok)" />
                        {lang === 'vi' ? 'Đã chép' : 'Copied'}
                      </>
                    ) : (
                      <>
                        <Copy size={12} />
                        {lang === 'vi' ? 'Sao chép' : 'Copy'}
                      </>
                    )}
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
};
