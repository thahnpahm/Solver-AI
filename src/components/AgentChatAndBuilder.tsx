import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  Copy,
  Cpu,
  Download,
  FileDown,
  FileSpreadsheet,
  ImagePlus,
  Loader2,
  Mic,
  MicOff,
  Paperclip,
  Plus,
  Sliders,
  Sparkles,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import { ExcelGuide, ProblemSpec, SolutionResult } from '../types';
import {
  AgentReply,
  BatchSolvedItem,
  runLocalAgentQuery,
  solveChaptersBatch,
} from '../engine/agentNlp';
import {
  exportBatchWorkbookToExcel,
  exportPracticeTemplateToExcel,
  exportProblemToExcel,
  parseExcelWorkbook,
} from '../engine/excelExport';
import {
  formulateAndSolveWithLLM,
  getEnabledKeys,
  isLLMConfigured,
  LLM_PROVIDER_PRESETS,
  LLMConfig,
  LLMFormulatedModel,
  LLMFormulateResult,
} from '../engine/llmFormulator';
import {
  buildConstraintChecks,
  MILPConstraint,
  MILPModel,
  MILPVariable,
  solveMILP,
  VarType,
} from '../engine/milpSolver';

interface AgentChatAndBuilderProps {
  problems: ProblemSpec[];
  onJumpToProblem: (problemId: string) => void;
  lang: 'vi' | 'en';
  llmConfig: LLMConfig;
  onOpenLlmSettings: () => void;
  onUpdateLlmConfig: (next: LLMConfig) => void;
}

interface SolvedEntry {
  id: string;
  query: string;
  attachmentName?: string;
  imagePreviewUrl?: string;
  source: 'local' | 'llm';
  providerLabel?: string;
  reply?: AgentReply;
  llmResult?: LLMFormulateResult;
  uploadedSheetsSnapshot?: Record<string, Array<Array<string | number | null>>>;
  imageFileSnapshot?: File | null;
}

interface BuilderVar {
  name: string;
  coef: number;
  type: VarType;
  lb: number;
  ub: string;
}

interface BuilderConstraint {
  name: string;
  coefs: number[];
  sense: '<=' | '>=' | '=';
  rhs: number;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: {
      isFinal: boolean;
      0: { transcript: string };
    };
  };
}

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstance;

interface TesseractLoggerMsg {
  status?: string;
  progress?: number;
}

interface TesseractGlobal {
  recognize: (
    image: File | Blob | string,
    langs?: string,
    options?: { logger?: (m: TesseractLoggerMsg) => void }
  ) => Promise<{ data: { text: string } }>;
}

let tesseractPromise: Promise<TesseractGlobal> | null = null;

function loadTesseractFromCdn(): Promise<TesseractGlobal> {
  const win = window as unknown as { Tesseract?: TesseractGlobal };
  if (win.Tesseract) return Promise.resolve(win.Tesseract);
  if (tesseractPromise) return tesseractPromise;

  tesseractPromise = new Promise<TesseractGlobal>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
    script.async = true;
    script.onload = () => {
      if (win.Tesseract) {
        resolve(win.Tesseract);
      } else {
        tesseractPromise = null;
        reject(new Error('Tesseract loaded without global object'));
      }
    };
    script.onerror = () => {
      tesseractPromise = null;
      reject(new Error('Offline or CDN unreachable'));
    };
    document.head.appendChild(script);
  });

  return tesseractPromise;
}

const SAMPLE_PROMPTS_VI = [
  {
    label: 'Tất cả Chương 70 → 1 file',
    query: 'Giải và cho tôi kết quả của tất cả bài chapter 70 và kết hợp vào 1 file',
  },
  {
    label: 'Xếp ca 7 ngày',
    query: 'Xếp ca 7 ngày nhu cầu: 15, 13, 15, 17, 9, 10, 16',
  },
  {
    label: 'Vay $25k · 9%/năm · 36 tháng',
    query: 'Vay 25000 USD lãi suất 9%/năm trong 36 tháng trả mỗi tháng bao nhiêu?',
  },
  {
    label: 'Woodco: Bàn $250, Ghế $150 (Bài mới · AI LLM)',
    query:
      'Xưởng Woodco đóng bàn ($250/cái) và ghế ($150/cái). Mỗi tuần có 1,200 ft2 gỗ và 600 giờ thợ. Mỗi bàn tốn 22 ft2 gỗ và 14 giờ; mỗi ghế tốn 18 ft2 gỗ và 8 giờ. Cần đóng số lượng nguyên sao cho tổng lợi nhuận lớn nhất.',
  },
];

const SAMPLE_PROMPTS_EN = [
  {
    label: 'All Chapter 70 → 1 Excel file',
    query: 'Solve all problems in chapter 70 and combine into 1 file',
  },
  {
    label: '7-day shift schedule',
    query: 'Xếp ca 7 ngày nhu cầu: 15, 13, 15, 17, 9, 10, 16',
  },
  {
    label: '$25k loan · 9% · 36m',
    query: 'Vay 25000 USD lãi suất 9%/năm trong 36 tháng trả mỗi tháng bao nhiêu?',
  },
  {
    label: 'Woodco: Desks $250, Chairs $150 (New · AI LLM)',
    query:
      'Woodco makes desks ($250 profit) and chairs ($150 profit). Weekly limits: 1200 sq ft wood and 600 carpentry hours. Each desk uses 22 sq ft and 14 hours; each chair uses 18 sq ft and 8 hours. Make integer units to maximize weekly profit.',
  },
];

function parseTextOrCsvToSheet(rawText: string): Array<Array<string | number | null>> {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  return lines.map((line) => {
    const delimiter = line.includes('\t')
      ? '\t'
      : line.includes(';')
      ? ';'
      : line.includes(',')
      ? ','
      : /\s{2,}|\s+/;
    const parts = line.split(delimiter);
    return parts.map((cell) => {
      const trimmed = cell.trim();
      if (!trimmed) return null;
      const cleaned = trimmed.replace(/^\$/, '').replace(/,/g, '');
      if (/^-?\d+(\.\d+)?$/.test(cleaned)) {
        const n = Number(cleaned);
        if (Number.isFinite(n)) return n;
      }
      return trimmed;
    });
  });
}

function extractNumericMatrixFromRows(
  rows: Array<Array<string | number | null>>
): number[][] {
  const numRows: number[][] = [];
  for (const r of rows) {
    const nums: number[] = [];
    for (const c of r) {
      if (typeof c === 'number' && Number.isFinite(c)) {
        nums.push(c);
      } else if (typeof c === 'string') {
        const m = c.replace(/[$,]/g, '').trim();
        if (/^-?\d+(\.\d+)?$/.test(m)) {
          nums.push(Number(m));
        }
      }
    }
    if (nums.length >= 2) numRows.push(nums);
  }
  return numRows;
}

function renderSimpleMarkdown(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={i}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code key={i} className="mono">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });
}

function exportCustomSolutionAsExcel(
  title: string,
  solution: SolutionResult,
  guide?: ExcelGuide
) {
  const syntheticSpec: ProblemSpec = {
    id:
      title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '')
        .slice(0, 28) || 'custom_solver_model',
    chapter: 70,
    code: 'Custom',
    titleVi: title,
    titleEn: title,
    category: 'capital_budgeting',
    summaryVi: title,
    summaryEn: title,
    tables: [],
    scalars: [],
    excelGuide: guide ?? {
      targetCell: 'B2',
      objective: 'Min',
      changingCells: 'B5:E5',
      constraints: ['LHS <= RHS'],
      keyFormulas: ['=SUMPRODUCT(Coefficients, ChangingCells)'],
      solverMethod: 'Simplex LP',
    },
    solve: () => solution,
  };
  exportProblemToExcel(syntheticSpec, {}, {}, solution);
}

function buildSolutionFlatRows(
  title: string,
  solution: SolutionResult
): Array<Array<string | number>> {
  const rows: Array<Array<string | number>> = [
    ['Bài toán / Model', title],
    ['Trạng thái / Status', solution.status.toUpperCase()],
    [solution.objectiveLabel, solution.formattedObjective],
    [],
  ];

  if (solution.variables.length > 0) {
    rows.push(['Biến quyết định (Variable)', 'Giá trị (Value)', 'Định dạng (Formatted)']);
    for (const v of solution.variables) {
      rows.push([v.name, Number(v.value.toFixed(6)), v.formatted]);
    }
    rows.push([]);
  }

  if (solution.matrixResult) {
    rows.push([solution.matrixResult.title]);
    rows.push(['Nguồn \\ Đích', ...solution.matrixResult.colLabels]);
    solution.matrixResult.values.forEach((r, ri) => {
      rows.push([
        solution.matrixResult!.rowLabels[ri] ?? `R${ri + 1}`,
        ...r.map((val) => Number(val.toFixed(4))),
      ]);
    });
    rows.push([]);
  }

  if (solution.scheduleTable) {
    rows.push([solution.scheduleTable.title]);
    rows.push(solution.scheduleTable.headers);
    for (const r of solution.scheduleTable.rows) {
      rows.push(
        r.map((c) => (typeof c === 'number' ? Number(c.toFixed(4)) : String(c)))
      );
    }
    rows.push([]);
  }

  if (solution.constraintChecks.length > 0) {
    rows.push(['Ràng buộc (Constraint)', 'LHS', 'Dấu', 'RHS', 'Slack', 'Trạng thái']);
    for (const ck of solution.constraintChecks) {
      rows.push([
        ck.name,
        Number(ck.lhs.toFixed(4)),
        ck.sense,
        Number(ck.rhs.toFixed(4)),
        Number(ck.slack.toFixed(4)),
        ck.satisfied ? 'ĐẠT' : 'VI PHẠM',
      ]);
    }
  }

  return rows;
}

function downloadSolutionAsCsv(title: string, solution: SolutionResult) {
  const rows = buildSolutionFlatRows(title, solution);
  const csvLines = rows.map((row) =>
    row
      .map((cell) => {
        const s = String(cell ?? '');
        if (s.includes(',') || s.includes('"') || s.includes('\n')) {
          return `"${s.replace(/"/g, '""')}"`;
        }
        return s;
      })
      .join(',')
  );
  const csvContent = '\uFEFF' + csvLines.join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const safeName =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 32) || 'solver_result';
  link.href = url;
  link.download = `${safeName}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

interface SolutionTablesCardProps {
  title: string;
  solution: SolutionResult;
  lang: 'vi' | 'en';
  engineBadge?: string;
  explanationText?: string;
  onExportExcel: () => void;
  onExportTemplate?: () => void;
  onOpenFullModel?: () => void;
  onEditInBuilder?: () => void;
  onRetryWithLLM?: () => void;
  compact?: boolean;
}

const SolutionTablesCard: React.FC<SolutionTablesCardProps> = ({
  title,
  solution,
  lang,
  engineBadge,
  explanationText,
  onExportExcel,
  onExportTemplate,
  onOpenFullModel,
  onEditInBuilder,
  onRetryWithLLM,
  compact = false,
}) => {
  const [copied, setCopied] = useState(false);
  const [nonZeroOnly, setNonZeroOnly] = useState(solution.variables.length > 16);

  const handleCopyTsv = async () => {
    const rows = buildSolutionFlatRows(title, solution);
    const tsv = rows.map((r) => r.map((c) => String(c ?? '')).join('\t')).join('\n');
    const ok = await copyTextSafe(tsv);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  const shownVars = nonZeroOnly
    ? solution.variables.filter((v) => Math.abs(v.value) > 1e-7)
    : solution.variables;

  return (
    <div className="result-stage">
      <div className="result-stage-top">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <div className="result-obj-label">{solution.objectiveLabel}</div>
            {engineBadge && <span className="engine-badge">{engineBadge}</span>}
          </div>
          <div className="result-obj-val mono">{solution.formattedObjective}</div>
        </div>

        <div className="btn-row">
          {onEditInBuilder && (
            <button type="button" className="btn btn-sm" onClick={onEditInBuilder}>
              <Sliders size={13} />
              {lang === 'vi' ? 'Chỉnh sửa bảng' : 'Edit Table'}
            </button>
          )}
          {onRetryWithLLM && (
            <button type="button" className="btn btn-sm" onClick={onRetryWithLLM}>
              <Cpu size={13} />
              {lang === 'vi' ? 'Giải bằng AI LLM' : 'Solve via AI LLM'}
            </button>
          )}
          {onExportTemplate && (
            <button type="button" className="btn btn-sm" onClick={onExportTemplate}>
              <FileSpreadsheet size={13} />
              {lang === 'vi' ? 'Mẫu (.xlsx)' : 'Template (.xlsx)'}
            </button>
          )}
          <button type="button" className="btn btn-primary btn-sm" onClick={onExportExcel}>
            <Download size={13} />
            {lang === 'vi' ? 'Bài giải (.xlsx)' : 'Solution (.xlsx)'}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => downloadSolutionAsCsv(title, solution)}
          >
            <FileDown size={13} />
            CSV
          </button>
          <button type="button" className="btn btn-sm" onClick={() => void handleCopyTsv()}>
            {copied ? (
              <>
                <Check size={13} color="var(--accent-ok)" />
                {lang === 'vi' ? 'Đã copy' : 'Copied'}
              </>
            ) : (
              <>
                <Copy size={13} />
                {lang === 'vi' ? 'Copy Bảng' : 'Copy Table'}
              </>
            )}
          </button>
          {onOpenFullModel && (
            <button type="button" className="btn btn-sm" onClick={onOpenFullModel}>
              {lang === 'vi' ? 'Mở trong Thư viện' : 'Open in Library'}
              <ArrowRight size={13} />
            </button>
          )}
        </div>
      </div>

      <div className="result-stage-body">
        {explanationText && <div className="msg-markdown">{renderSimpleMarkdown(explanationText)}</div>}

        {solution.variables.length > 0 && (
          <div>
            <div className="table-section-header">
              <span className="table-label">
                {lang === 'vi'
                  ? `Biến quyết định (${solution.variables.length})`
                  : `Decision Variables (${solution.variables.length})`}
              </span>
              {solution.variables.length > 12 && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setNonZeroOnly((v) => !v)}
                >
                  {nonZeroOnly
                    ? lang === 'vi'
                      ? 'Hiện tất cả'
                      : 'Show all'
                    : lang === 'vi'
                    ? 'Chỉ biến ≠ 0'
                    : 'Non-zero only'}
                </button>
              )}
            </div>
            <div className="sheet-wrapper" style={{ maxHeight: compact ? 220 : 280 }}>
              <table className="sheet-table">
                <thead>
                  <tr>
                    <th>{lang === 'vi' ? 'Biến' : 'Variable'}</th>
                    <th>{lang === 'vi' ? 'Giá trị' : 'Value'}</th>
                    <th>{lang === 'vi' ? 'Hiển thị' : 'Formatted'}</th>
                  </tr>
                </thead>
                <tbody>
                  {shownVars.map((v, i) => (
                    <tr key={i}>
                      <td className="row-header">{v.name}</td>
                      <td className={Math.abs(v.value) > 1e-7 ? 'accent-text' : undefined}>
                        {Number.isInteger(v.value) ? v.value : Number(v.value.toFixed(4))}
                      </td>
                      <td>{v.formatted}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {solution.matrixResult && (
          <div>
            <div className="table-section-header">
              <span className="table-label">{solution.matrixResult.title}</span>
            </div>
            <div className="sheet-wrapper" style={{ maxHeight: 260 }}>
              <table className="sheet-table">
                <thead>
                  <tr>
                    <th>#</th>
                    {solution.matrixResult.colLabels.map((c, ci) => (
                      <th key={ci}>{c}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {solution.matrixResult.values.map((row, ri) => (
                    <tr key={ri}>
                      <td className="row-header">
                        {solution.matrixResult!.rowLabels[ri] ?? `R${ri + 1}`}
                      </td>
                      {row.map((val, ci) => (
                        <td
                          key={ci}
                          className={Math.abs(val) > 1e-7 ? 'accent-text' : 'heatmap-zero'}
                        >
                          {Number.isInteger(val) ? val : val.toFixed(2)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {solution.scheduleTable && (
          <div>
            <div className="table-section-header">
              <span className="table-label">{solution.scheduleTable.title}</span>
            </div>
            <div className="sheet-wrapper" style={{ maxHeight: 260 }}>
              <table className="sheet-table">
                <thead>
                  <tr>
                    {solution.scheduleTable.headers.map((h, hi) => (
                      <th key={hi}>{h}</th>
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
          </div>
        )}

        {solution.constraintChecks.length > 0 && (
          <div>
            <div className="table-section-header">
              <span className="table-label">
                {lang === 'vi' ? 'Kiểm tra ràng buộc' : 'Constraints Check'}
              </span>
              <span className="badge-ok">
                {solution.constraintChecks.filter((c) => c.satisfied).length}/
                {solution.constraintChecks.length} {lang === 'vi' ? 'Đạt' : 'OK'}
              </span>
            </div>
            <div className="sheet-wrapper" style={{ maxHeight: compact ? 200 : 250 }}>
              <table className="sheet-table">
                <thead>
                  <tr>
                    <th>{lang === 'vi' ? 'Ràng buộc' : 'Constraint'}</th>
                    <th>LHS</th>
                    <th style={{ textAlign: 'center' }}>{lang === 'vi' ? 'Dấu' : 'Sense'}</th>
                    <th>RHS</th>
                    <th>Slack</th>
                    <th style={{ textAlign: 'center' }}>{lang === 'vi' ? 'TT' : 'OK'}</th>
                  </tr>
                </thead>
                <tbody>
                  {solution.constraintChecks.map((ck, idx) => (
                    <tr key={idx}>
                      <td className="row-header">{ck.name}</td>
                      <td>{Number(ck.lhs.toFixed(3))}</td>
                      <td style={{ textAlign: 'center', fontWeight: 600 }}>{ck.sense}</td>
                      <td>{Number(ck.rhs.toFixed(3))}</td>
                      <td>{Number(ck.slack.toFixed(3))}</td>
                      <td style={{ textAlign: 'center' }}>
                        {ck.satisfied ? (
                          <span className="badge-ok">
                            <Check size={11} /> {lang === 'vi' ? 'Đạt' : 'OK'}
                          </span>
                        ) : (
                          <span className="badge-fail">
                            {lang === 'vi' ? 'Vi phạm' : 'Fail'}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

interface BatchResultsCardProps {
  title: string;
  items: BatchSolvedItem[];
  chapters: number[];
  lang: 'vi' | 'en';
  engineBadge?: string;
  onJumpToProblem: (problemId: string) => void;
}

const BatchResultsCard: React.FC<BatchResultsCardProps> = ({
  title,
  items,
  chapters,
  lang,
  engineBadge,
  onJumpToProblem,
}) => {
  const [copied, setCopied] = useState(false);

  const optimalCount = items.filter((it) => it.solution.status === 'optimal').length;
  const chSlug = chapters.length > 0 ? chapters.join('_') : 'batch';

  const buildSummaryRows = (): Array<Array<string | number>> => {
    const header =
      lang === 'vi'
        ? ['Mã bài', 'Chương', 'Tên bài toán', 'Trạng thái', 'Mục tiêu', 'Giá trị tối ưu', 'Ràng buộc']
        : ['Code', 'Chapter', 'Problem', 'Status', 'Objective', 'Optimal Value', 'Constraints'];
    const body = items.map((it) => {
      const okCons = it.solution.constraintChecks.filter((c) => c.satisfied).length;
      const totCons = it.solution.constraintChecks.length;
      return [
        it.problem.code,
        it.problem.chapter,
        lang === 'vi' ? it.problem.titleVi : it.problem.titleEn,
        it.solution.status.toUpperCase(),
        it.solution.objectiveLabel,
        it.solution.formattedObjective,
        totCons > 0 ? `${okCons}/${totCons} OK` : 'OK',
      ];
    });
    return [header, ...body];
  };

  const handleDownloadCsv = () => {
    const rows = buildSummaryRows();
    const csvLines = rows.map((row) =>
      row
        .map((cell) => {
          const s = String(cell ?? '');
          return s.includes(',') || s.includes('"') || s.includes('\n')
            ? `"${s.replace(/"/g, '""')}"`
            : s;
        })
        .join(',')
    );
    const blob = new Blob(['\uFEFF' + csvLines.join('\r\n')], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `SolverAI_Chapter_${chSlug}_Summary.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const handleCopyTsv = async () => {
    const rows = buildSummaryRows();
    const tsv = rows.map((r) => r.map((c) => String(c ?? '')).join('\t')).join('\n');
    const ok = await copyTextSafe(tsv);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div className="result-stage">
      <div className="result-stage-top">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <div className="result-obj-label">{title}</div>
            {engineBadge && <span className="engine-badge">{engineBadge}</span>}
            <span className="badge-ok">
              {optimalCount} / {items.length} OPTIMAL
            </span>
          </div>
          <div className="result-obj-val mono" style={{ fontSize: '1.05rem', marginTop: '0.2rem' }}>
            {lang === 'vi'
              ? `Tổng hợp ${items.length + 1} sheets (Summary + ${items.length} bài) trong 1 file .xlsx`
              : `Combined ${items.length + 1} sheets (Summary + ${items.length} models) in 1 .xlsx file`}
          </div>
        </div>

        <div className="btn-row">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() =>
              exportBatchWorkbookToExcel(
                `SolverAI_Chapter_${chSlug}_Solutions.xlsx`,
                title,
                items,
                'solution'
              )
            }
          >
            <Download size={13} />
            {lang === 'vi' ? 'Tải 1 File Bài Giải (.xlsx)' : 'Combined Solutions (.xlsx)'}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() =>
              exportBatchWorkbookToExcel(
                `SolverAI_Chapter_${chSlug}_Templates.xlsx`,
                `${title} (Practice Templates)`,
                items,
                'template'
              )
            }
          >
            <FileSpreadsheet size={13} />
            {lang === 'vi' ? 'Tải 1 File Mẫu (.xlsx)' : 'Combined Templates (.xlsx)'}
          </button>
          <button type="button" className="btn btn-sm" onClick={handleDownloadCsv}>
            <FileDown size={13} />
            CSV
          </button>
          <button type="button" className="btn btn-sm" onClick={() => void handleCopyTsv()}>
            {copied ? (
              <>
                <Check size={13} color="var(--accent-ok)" />
                {lang === 'vi' ? 'Đã copy' : 'Copied'}
              </>
            ) : (
              <>
                <Copy size={13} />
                {lang === 'vi' ? 'Copy Bảng' : 'Copy Table'}
              </>
            )}
          </button>
        </div>
      </div>

      <div className="result-stage-body">
        <div className="sheet-wrapper" style={{ maxHeight: 460 }}>
          <table className="sheet-table">
            <thead>
              <tr>
                <th>{lang === 'vi' ? 'Mã' : 'Code'}</th>
                <th>{lang === 'vi' ? 'Tên bài toán' : 'Problem'}</th>
                <th style={{ textAlign: 'center' }}>{lang === 'vi' ? 'Trạng thái' : 'Status'}</th>
                <th>{lang === 'vi' ? 'Giá trị tối ưu' : 'Optimal Value'}</th>
                <th style={{ textAlign: 'center' }}>{lang === 'vi' ? 'Ràng buộc' : 'Constraints'}</th>
                <th style={{ textAlign: 'right' }}>{lang === 'vi' ? 'Chi tiết' : 'Inspect'}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((it) => {
                const okCons = it.solution.constraintChecks.filter((c) => c.satisfied).length;
                const totCons = it.solution.constraintChecks.length;
                const allOk = totCons === 0 || okCons === totCons;
                return (
                  <tr key={it.problem.id}>
                    <td className="row-header">{it.problem.code}</td>
                    <td>{lang === 'vi' ? it.problem.titleVi : it.problem.titleEn}</td>
                    <td style={{ textAlign: 'center' }}>
                      <span className={it.solution.status === 'optimal' ? 'badge-ok' : 'badge-fail'}>
                        {it.solution.status.toUpperCase()}
                      </span>
                    </td>
                    <td className="accent-text">{it.solution.formattedObjective}</td>
                    <td style={{ textAlign: 'center' }}>
                      <span className={allOk ? 'badge-ok' : 'badge-fail'}>
                        {totCons > 0 ? `${okCons}/${totCons}` : 'OK'}
                      </span>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => onJumpToProblem(it.problem.id)}
                      >
                        {lang === 'vi' ? 'Mở' : 'Open'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

export const AgentChatAndBuilder: React.FC<AgentChatAndBuilderProps> = ({
  problems,
  onJumpToProblem,
  lang,
  llmConfig,
  onOpenLlmSettings,
  onUpdateLlmConfig,
}) => {
  const [mode, setMode] = useState<'quick' | 'builder'>('quick');
  const [history, setHistory] = useState<SolvedEntry[]>([]);
  const [activeEntryId, setActiveEntryId] = useState<string | null>(null);

  const [inputQuery, setInputQuery] = useState('');
  const [attachedFileName, setAttachedFileName] = useState<string | null>(null);
  const [uploadedSheets, setUploadedSheets] = useState<
    Record<string, Array<Array<string | number | null>>> | undefined
  >(undefined);
  const [pendingImagePreview, setPendingImagePreview] = useState<string | null>(null);
  const [pendingImageFile, setPendingImageFile] = useState<File | null>(null);
  const [ocrStatus, setOcrStatus] = useState<string | null>(null);
  const [llmLoading, setLlmLoading] = useState<boolean>(false);
  const [isListening, setIsListening] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const chatFileRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);

  // Custom MILP Builder State
  const [modelTitle, setModelTitle] = useState('Mô hình Tối ưu Tùy chỉnh');
  const [sense, setSense] = useState<'min' | 'max'>('max');
  const [vars, setVars] = useState<BuilderVar[]>([
    { name: 'x1', coef: 45, type: 'integer', lb: 0, ub: '' },
    { name: 'x2', coef: 60, type: 'integer', lb: 0, ub: '' },
    { name: 'x3', coef: 35, type: 'binary', lb: 0, ub: '1' },
  ]);
  const [constraints, setConstraints] = useState<BuilderConstraint[]>([
    { name: 'Ngân sách Vốn', coefs: [12, 18, 10], sense: '<=', rhs: 120 },
    { name: 'Giờ Nhân công', coefs: [4, 6, 3], sense: '<=', rhs: 42 },
  ]);

  const llmReady = isLLMConfigured(llmConfig);
  const enabledKeyCount = getEnabledKeys(llmConfig).length;
  const llmSupportsVision = llmReady && LLM_PROVIDER_PRESETS[llmConfig.provider].supportsVision;

  const loadFormulatedIntoBuilder = (formulated: LLMFormulatedModel) => {
    setModelTitle(formulated.title);
    setSense(formulated.sense);
    setVars(
      formulated.variables.map((v) => ({
        name: v.name,
        coef: v.coef,
        type: v.type,
        lb: v.lb ?? 0,
        ub: v.ub !== null && v.ub !== undefined ? String(v.ub) : '',
      }))
    );
    setConstraints(
      formulated.constraints.map((c) => ({
        name: c.name,
        coefs: formulated.variables.map((v) => c.coefs[v.name] ?? 0),
        sense: c.sense,
        rhs: c.rhs,
      }))
    );
    setMode('builder');
  };

  const applyNumericMatrixToBuilder = (numRows: number[][], sourceLabel: string) => {
    if (numRows.length < 2) return false;
    const objRow = numRows[0];
    const consRows = numRows.slice(1);
    const numVars = Math.max(
      2,
      Math.min(
        10,
        objRow.length,
        Math.max(...consRows.map((r) => Math.max(1, r.length - 1)))
      )
    );

    const nextVars: BuilderVar[] = Array.from({ length: numVars }, (_, j) => ({
      name: `x${j + 1}`,
      coef: objRow[j] ?? 1,
      type: 'continuous',
      lb: 0,
      ub: '',
    }));

    const nextCons: BuilderConstraint[] = consRows.slice(0, 12).map((r, i) => {
      const coefs = Array.from({ length: numVars }, (_, j) => r[j] ?? 0);
      const rhs = r.length > numVars ? r[r.length - 1] : r[numVars - 1] ?? 0;
      return {
        name: `RB ${i + 1}`,
        coefs,
        sense: '<=',
        rhs,
      };
    });

    if (nextCons.length === 0) return false;
    setModelTitle(sourceLabel);
    setVars(nextVars);
    setConstraints(nextCons);
    return true;
  };

  const runLLMSolve = async (
    queryText: string,
    sheets?: Record<string, Array<Array<string | number | null>>>,
    imageFile?: File | null,
    imagePreviewUrl?: string,
    attachmentName?: string
  ) => {
    setLlmLoading(true);
    setStatusNotice(null);
    try {
      const llmRes = await formulateAndSolveWithLLM({
        config: llmConfig,
        query: queryText,
        lang,
        uploadedSheets: sheets,
        imageFile,
        onConfigChange: onUpdateLlmConfig,
      });

      const keySuffix =
        enabledKeyCount > 1 && llmRes.usedKeyLabel ? ` · ${llmRes.usedKeyLabel}` : '';

      if (llmRes.rotatedFrom && llmRes.rotatedFrom.length > 0 && llmRes.usedKeyLabel) {
        setStatusNotice(
          lang === 'vi'
            ? `Đã tự động đổi key (${llmRes.rotatedFrom.join(', ')} → ${llmRes.usedKeyLabel}).`
            : `Auto-switched API key (${llmRes.rotatedFrom.join(', ')} → ${llmRes.usedKeyLabel}).`
        );
      }

      if (llmRes.kind === 'batch_chapter') {
        const batchReply = solveChaptersBatch(
          llmRes.batchChapters ?? [70],
          problems,
          Boolean(llmRes.batchPreferTemplate)
        );
        const entry: SolvedEntry = {
          id: `loc_${Date.now()}`,
          query: queryText,
          attachmentName,
          imagePreviewUrl,
          source: 'local',
          providerLabel: `${LLM_PROVIDER_PRESETS[llmConfig.provider].name}${keySuffix} → Local MILP`,
          reply: batchReply,
          uploadedSheetsSnapshot: sheets,
          imageFileSnapshot: imageFile,
        };
        setHistory((prev) => [entry, ...prev].slice(0, 12));
        setActiveEntryId(entry.id);
        setInputQuery('');
        setPendingImageFile(null);
        setPendingImagePreview(null);
        return;
      }

      const entry: SolvedEntry = {
        id: `llm_${Date.now()}`,
        query: queryText,
        attachmentName,
        imagePreviewUrl,
        source: 'llm',
        providerLabel:
          llmRes.kind === 'chat'
            ? `${LLM_PROVIDER_PRESETS[llmConfig.provider].name}${keySuffix} · Chat`
            : `${LLM_PROVIDER_PRESETS[llmConfig.provider].name}${keySuffix} · Local MILP`,
        llmResult: llmRes,
        uploadedSheetsSnapshot: sheets,
        imageFileSnapshot: imageFile,
      };

      setHistory((prev) => [entry, ...prev].slice(0, 12));
      setActiveEntryId(entry.id);
      setInputQuery('');
      setPendingImageFile(null);
      setPendingImagePreview(null);
    } catch (err) {
      setStatusNotice(
        err instanceof Error ? err.message : String(err)
      );
    } finally {
      setLlmLoading(false);
    }
  };

  const sendQuery = async (
    rawText: string,
    overrideSheets?: Record<string, Array<Array<string | number | null>>>,
    imagePreviewUrl?: string,
    overrideAttachmentName?: string,
    overrideImageFile?: File | null,
    forceLLM = false
  ) => {
    const activeSheets = overrideSheets ?? uploadedSheets;
    const activeImage = overrideImageFile !== undefined ? overrideImageFile : pendingImageFile;
    const activePreview = imagePreviewUrl ?? pendingImagePreview ?? undefined;
    const trimmed = rawText.trim();
    if (!trimmed && !activeSheets && !activeImage) return;

    setStatusNotice(null);
    const effectiveQuery =
      trimmed ||
      (activeImage
        ? lang === 'vi'
          ? 'Đọc đề bài từ ảnh đính kèm, mô hình hóa LP/MILP và giải tối ưu'
          : 'Extract the optimization problem from the attached image, formulate LP/MILP, and solve'
        : lang === 'vi'
        ? 'Giải bài toán tối ưu từ bảng dữ liệu đính kèm'
        : 'Solve optimization problem from attached table');

    // 1. Check local agent first (except when forced or Vision image is attached) so batch chapters & exact DB models run 0-token
    let localReply: AgentReply | null = null;
    if (!forceLLM && !activeImage) {
      localReply = runLocalAgentQuery(effectiveQuery, problems, activeSheets);
      if (localReply.kind === 'batch') {
        const entry: SolvedEntry = {
          id: `loc_${Date.now()}`,
          query: effectiveQuery,
          attachmentName: overrideAttachmentName ?? attachedFileName ?? undefined,
          imagePreviewUrl: activePreview,
          source: 'local',
          providerLabel: 'Local 0-Token Batch',
          reply: localReply,
          uploadedSheetsSnapshot: activeSheets,
          imageFileSnapshot: activeImage,
        };
        setHistory((prev) => [entry, ...prev].slice(0, 12));
        setActiveEntryId(entry.id);
        setInputQuery('');
        return;
      }
    }

    // 2. Direct LLM route if forced, routingMode === 'always', or Vision image attached
    if (forceLLM || (llmReady && (llmConfig.routingMode === 'always' || activeImage))) {
      await runLLMSolve(
        effectiveQuery,
        activeSheets,
        activeImage,
        activePreview,
        overrideAttachmentName ?? attachedFileName ?? undefined
      );
      return;
    }

    // 3. Evaluate local reply (computing it if we didn't above)
    const resolvedLocal = localReply ?? runLocalAgentQuery(effectiveQuery, problems, activeSheets);
    const localSolved = Boolean(
      resolvedLocal.customSolution ||
        resolvedLocal.matchedProblemId ||
        (resolvedLocal.batchItems && resolvedLocal.batchItems.length > 0)
    );

    // If local didn't solve it (either chat or out-of-DB fallback) AND LLM is configured in auto mode -> let LLM respond smartly!
    if (!localSolved && llmReady && llmConfig.routingMode === 'auto') {
      await runLLMSolve(
        effectiveQuery,
        activeSheets,
        activeImage,
        activePreview,
        overrideAttachmentName ?? attachedFileName ?? undefined
      );
      return;
    }

    const entry: SolvedEntry = {
      id: `loc_${Date.now()}`,
      query: effectiveQuery,
      attachmentName: overrideAttachmentName ?? attachedFileName ?? undefined,
      imagePreviewUrl: activePreview,
      source: 'local',
      providerLabel: resolvedLocal.kind === 'chat' ? 'SolverAI' : 'Local 0-Token',
      reply: resolvedLocal,
      uploadedSheetsSnapshot: activeSheets,
      imageFileSnapshot: activeImage,
    };

    setHistory((prev) => [entry, ...prev].slice(0, 12));
    setActiveEntryId(entry.id);
    setInputQuery('');
  };

  // Voice Input Handler (Web Speech API)
  const handleToggleVoice = () => {
    setStatusNotice(null);
    if (isListening && recognitionRef.current) {
      recognitionRef.current.stop();
      setIsListening(false);
      return;
    }

    const win = window as unknown as {
      SpeechRecognition?: SpeechRecognitionCtor;
      webkitSpeechRecognition?: SpeechRecognitionCtor;
    };
    const SpeechCtor = win.SpeechRecognition ?? win.webkitSpeechRecognition;

    if (!SpeechCtor) {
      setStatusNotice(
        lang === 'vi'
          ? 'Trình duyệt chưa hỗ trợ nhận diện giọng nói (hãy dùng Chrome hoặc Edge).'
          : 'Speech recognition is not supported in this browser (try Chrome or Edge).'
      );
      return;
    }

    try {
      const rec = new SpeechCtor();
      rec.lang = lang === 'vi' ? 'vi-VN' : 'en-US';
      rec.interimResults = true;
      rec.continuous = false;

      let latestTranscript = '';

      rec.onresult = (event: SpeechRecognitionEventLike) => {
        let combined = '';
        let hasFinal = false;
        for (let i = 0; i < event.results.length; i++) {
          combined += event.results[i][0].transcript;
          if (event.results[i].isFinal) hasFinal = true;
        }
        latestTranscript = combined.trim();
        setInputQuery(latestTranscript);
        if (hasFinal && latestTranscript) {
          rec.stop();
          setIsListening(false);
          void sendQuery(latestTranscript);
        }
      };

      rec.onerror = (ev) => {
        setIsListening(false);
        if (ev.error && ev.error !== 'no-speech' && ev.error !== 'aborted') {
          setStatusNotice(
            lang === 'vi'
              ? `Không thể thu âm (${ev.error}). Vui lòng kiểm tra quyền Micro.`
              : `Microphone error (${ev.error}). Please allow microphone access.`
          );
        }
      };

      rec.onend = () => {
        setIsListening(false);
      };

      recognitionRef.current = rec;
      setIsListening(true);
      rec.start();
    } catch {
      setIsListening(false);
      setStatusNotice(
        lang === 'vi'
          ? 'Không thể khởi động Micro trong khung nhúng hiện tại.'
          : 'Unable to start microphone in the current context.'
      );
    }
  };

  // File Input (.xlsx, .xls, .csv, .txt)
  const handleAttachDataFile = async (file: File) => {
    setStatusNotice(null);
    const lower = file.name.toLowerCase();
    if (
      lower.endsWith('.png') ||
      lower.endsWith('.jpg') ||
      lower.endsWith('.jpeg') ||
      lower.endsWith('.webp')
    ) {
      await handleImageInput(file);
      return;
    }

    try {
      if (lower.endsWith('.csv') || lower.endsWith('.txt')) {
        const text = await file.text();
        const rows = parseTextOrCsvToSheet(text);
        const sheets = { [file.name.slice(0, 24)]: rows };
        setUploadedSheets(sheets);
        const label = `${file.name} (${rows.length} dòng)`;
        setAttachedFileName(label);

        const numMat = extractNumericMatrixFromRows(rows);
        if (numMat.length >= 2) {
          applyNumericMatrixToBuilder(numMat, `Từ file ${file.name}`);
        }

        const queryFromText = inputQuery.trim() || text.slice(0, 1200);
        await sendQuery(queryFromText, sheets, undefined, label);
        return;
      }

      const buf = await file.arrayBuffer();
      const parsed = parseExcelWorkbook(buf);
      setUploadedSheets(parsed.sheets);
      const label = `${file.name} (${parsed.sheetNames.join(', ')})`;
      setAttachedFileName(label);

      const firstSheet = parsed.sheets[parsed.sheetNames[0] ?? ''] ?? [];
      const numMat = extractNumericMatrixFromRows(firstSheet);
      if (numMat.length >= 2) {
        applyNumericMatrixToBuilder(numMat, `Từ Excel ${file.name}`);
      }

      await sendQuery(
        inputQuery.trim() ||
          (lang === 'vi'
            ? `Giải bài toán tối ưu từ file Excel ${file.name}`
            : `Solve optimization problem from Excel ${file.name}`),
        parsed.sheets,
        undefined,
        label
      );
    } catch (err) {
      setStatusNotice(
        lang === 'vi'
          ? `Lỗi đọc file: ${err instanceof Error ? err.message : String(err)}`
          : `File error: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  // Image Input (Direct Vision LLM if configured, else Tesseract.js client OCR)
  const handleImageInput = async (file: File) => {
    setStatusNotice(null);
    const previewUrl = URL.createObjectURL(file);
    setPendingImagePreview(previewUrl);
    setPendingImageFile(file);

    if (llmSupportsVision) {
      await sendQuery(
        inputQuery.trim() ||
          (lang === 'vi'
            ? 'Đọc đề bài và bảng số liệu từ ảnh, lập mô hình LP/MILP và giải tối ưu.'
            : 'Read the optimization problem from this image, formulate LP/MILP, and solve.'),
        uploadedSheets,
        previewUrl,
        file.name || 'Image',
        file,
        true
      );
      return;
    }

    setOcrStatus(
      lang === 'vi'
        ? 'Đang tải bộ đọc ảnh OCR...'
        : 'Loading client-side OCR engine...'
    );

    try {
      const Tesseract = await loadTesseractFromCdn();
      const runRecognize = async (langCode: string) =>
        Tesseract.recognize(file, langCode, {
          logger: (m) => {
            if (typeof m.progress === 'number') {
              const pct = Math.round(m.progress * 100);
              setOcrStatus(
                lang === 'vi'
                  ? `Đang đọc đề bài & bảng từ ảnh... ${pct}%`
                  : `Extracting text & numbers from image... ${pct}%`
              );
            }
          },
        });

      let result;
      try {
        result = await runRecognize(lang === 'vi' ? 'vie+eng' : 'eng');
      } catch {
        result = await runRecognize('eng');
      }

      const extracted = result.data.text.trim();
      setOcrStatus(null);

      if (!extracted) {
        setStatusNotice(
          lang === 'vi'
            ? 'Không nhận diện được chữ rõ nét trong ảnh. Hãy cấu hình Gemini Vision trong mục AI LLM hoặc nhập đề bài trực tiếp.'
            : 'No readable text detected. Try configuring Gemini Vision in AI LLM or type the problem.'
        );
        return;
      }

      const rows = parseTextOrCsvToSheet(extracted);
      const numMat = extractNumericMatrixFromRows(rows);
      const ocrSheets = rows.length > 0 ? { OCR_Image: rows } : undefined;
      if (ocrSheets) {
        setUploadedSheets(ocrSheets);
      }
      if (numMat.length >= 2) {
        applyNumericMatrixToBuilder(numMat, `OCR: ${file.name || 'Ảnh dán'}`);
      }

      setInputQuery(extracted.replace(/\s+/g, ' ').slice(0, 300));
      await sendQuery(
        extracted,
        ocrSheets,
        previewUrl,
        file.name || 'Clipboard Image',
        file
      );
      setPendingImagePreview(null);
      setPendingImageFile(null);
    } catch {
      setOcrStatus(null);
      setStatusNotice(
        lang === 'vi'
          ? 'Không thể tải bộ OCR ngoại tuyến. Hãy cấu hình Gemini trong AI LLM hoặc tải file .xlsx/.csv.'
          : 'Client-side OCR CDN is offline. Configure Gemini in AI LLM or upload .xlsx/.csv.'
      );
    }
  };

  // Custom MILP Live Solve
  const customResult = useMemo((): {
    solution: SolutionResult;
    guide: ExcelGuide;
  } => {
    const milpVars: MILPVariable[] = vars.map((v, idx) => ({
      name: v.name.trim() || `x${idx + 1}`,
      coef: Number(v.coef) || 0,
      type: v.type,
      lb: Number(v.lb) || 0,
      ub:
        v.type === 'binary'
          ? 1
          : v.ub.trim() !== '' && Number.isFinite(Number(v.ub))
          ? Number(v.ub)
          : undefined,
    }));

    const milpConstraints: MILPConstraint[] = constraints.map((c, cIdx) => {
      const coefMap: Record<string, number> = {};
      milpVars.forEach((mv, vIdx) => {
        const val = Number(c.coefs[vIdx] ?? 0);
        if (val !== 0) coefMap[mv.name] = val;
      });
      return {
        name: c.name.trim() || `RB ${cIdx + 1}`,
        coefs: coefMap,
        sense: c.sense,
        rhs: Number(c.rhs) || 0,
      };
    });

    const model: MILPModel = {
      sense,
      variables: milpVars,
      constraints: milpConstraints,
    };

    const res = solveMILP(model);
    const checks =
      res.status === 'optimal'
        ? buildConstraintChecks(milpConstraints, res.values)
        : [];

    const lastColLetter = String.fromCharCode(65 + Math.min(24, milpVars.length));
    const guide: ExcelGuide = {
      targetCell: 'B2',
      objective: sense === 'max' ? 'Max' : 'Min',
      changingCells: `B5:${lastColLetter}5`,
      constraints: [
        ...milpConstraints.map(
          (c, i) => `B${8 + i} ${c.sense} D${8 + i} (${c.name})`
        ),
        ...milpVars
          .filter((v) => v.type !== 'continuous')
          .map((v) => `${v.name}: ${v.type === 'binary' ? 'bin' : 'int'}`),
      ],
      keyFormulas: [
        `B2 = SUMPRODUCT(B4:${lastColLetter}4, B5:${lastColLetter}5)`,
        `B8 = SUMPRODUCT(B8_coefs:${lastColLetter}8_coefs, $B$5:$${lastColLetter}$5)`,
      ],
      solverMethod: 'Simplex LP',
    };

    const sol: SolutionResult = {
      status: res.status === 'optimal' ? 'optimal' : 'infeasible',
      objectiveValue: res.status === 'optimal' ? res.objective : null,
      objectiveLabel:
        sense === 'max'
          ? lang === 'vi'
            ? 'Mục tiêu Cực đại (Max Z)'
            : 'Max Objective (Z*)'
          : lang === 'vi'
          ? 'Mục tiêu Cực tiểu (Min Z)'
          : 'Min Objective (Z*)',
      formattedObjective:
        res.status === 'optimal'
          ? res.objective.toLocaleString('en-US', { maximumFractionDigits: 4 })
          : res.status.toUpperCase(),
      variables: milpVars.map((mv) => {
        const val = res.values[mv.name] ?? 0;
        return {
          name: `${mv.name} (${mv.type})`,
          value: val,
          formatted: val.toLocaleString('en-US', { maximumFractionDigits: 4 }),
        };
      }),
      constraintChecks: checks,
      explanationVi: [],
      explanationEn: [],
    };

    return { solution: sol, guide };
  }, [sense, vars, constraints, lang]);

  const addVariable = () => {
    const nextIdx = vars.length + 1;
    setVars((prev) => [
      ...prev,
      { name: `x${nextIdx}`, coef: 10, type: 'continuous', lb: 0, ub: '' },
    ]);
    setConstraints((prev) =>
      prev.map((c) => ({ ...c, coefs: [...c.coefs, 1] }))
    );
  };

  const removeVariable = (idx: number) => {
    if (vars.length <= 1) return;
    setVars((prev) => prev.filter((_, i) => i !== idx));
    setConstraints((prev) =>
      prev.map((c) => ({ ...c, coefs: c.coefs.filter((_, i) => i !== idx) }))
    );
  };

  const addConstraint = () => {
    setConstraints((prev) => [
      ...prev,
      {
        name: `RB ${prev.length + 1}`,
        coefs: vars.map(() => 1),
        sense: '<=',
        rhs: 50,
      },
    ]);
  };

  const removeConstraint = (idx: number) => {
    setConstraints((prev) => prev.filter((_, i) => i !== idx));
  };

  const activeEntry = useMemo(
    () => history.find((h) => h.id === activeEntryId) ?? history[0] ?? null,
    [history, activeEntryId]
  );

  const activeMatchedProblem =
    activeEntry?.source === 'local' && activeEntry.reply?.matchedProblemId
      ? problems.find((p) => p.id === activeEntry.reply?.matchedProblemId)
      : undefined;

  const activeMatchedTablesAndScalars = useMemo(() => {
    if (!activeMatchedProblem) return null;
    const tMap: Record<string, number[][]> = {};
    activeMatchedProblem.tables.forEach((t) => {
      tMap[t.key] = t.values;
    });
    const sMap: Record<string, number> = {};
    activeMatchedProblem.scalars.forEach((s) => {
      sMap[s.key] = s.value;
    });
    return { tMap, sMap, sol: activeMatchedProblem.solve(tMap, sMap) };
  }, [activeMatchedProblem]);

  const activeBatchItems = activeEntry?.reply?.batchItems ?? null;

  const activeSolution =
    activeEntry?.llmResult?.solution ??
    activeEntry?.reply?.customSolution ??
    activeMatchedTablesAndScalars?.sol ??
    null;

  const activeExportTitle =
    activeEntry?.llmResult?.formulated?.title ??
    (activeMatchedProblem
      ? `${activeMatchedProblem.code}_${activeMatchedProblem.titleVi}`
      : activeEntry?.query.slice(0, 36) || 'Ket_Qua_Toi_Uu');

  const activeExplanationText =
    activeEntry?.llmResult?.messageVi ?? activeEntry?.reply?.messageVi ?? '';

  const showSetupLlmBanner =
    !llmReady &&
    activeEntry?.source === 'local' &&
    activeEntry?.reply?.kind === 'fallback';

  const samples = lang === 'vi' ? SAMPLE_PROMPTS_VI : SAMPLE_PROMPTS_EN;

  return (
    <div className="solve-container">
      {/* Compact Mode Switch */}
      <div className="solve-topbar">
        <div className="segmented-control">
          <button
            type="button"
            className={`seg-btn ${mode === 'quick' ? 'active' : ''}`}
            onClick={() => setMode('quick')}
          >
            <Sparkles size={14} />
            {lang === 'vi'
              ? 'Nhập nhanh (Chữ · Giọng nói · File · Ảnh)'
              : 'Quick Solve (Text · Voice · File · Image)'}
          </button>
          <button
            type="button"
            className={`seg-btn ${mode === 'builder' ? 'active' : ''}`}
            onClick={() => setMode('builder')}
          >
            <Sliders size={14} />
            {lang === 'vi' ? 'Bảng LP / MILP thủ công' : 'Manual LP / MILP Table'}
          </button>
        </div>

        <div className="btn-row">
          <button type="button" className="btn btn-sm" onClick={onOpenLlmSettings}>
            <span className={`dot ${llmReady ? 'dot-ok' : 'dot-muted'}`} />
            {llmReady
              ? `${LLM_PROVIDER_PRESETS[llmConfig.provider].name}${
                  enabledKeyCount > 1 ? ` · ${enabledKeyCount} keys` : ''
                } (${llmConfig.routingMode})`
              : lang === 'vi'
              ? 'Kết nối AI LLM cho bài ngoài DB'
              : 'Connect AI LLM for new problems'}
          </button>
          {mode === 'quick' && history.length > 0 && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setHistory([]);
                setActiveEntryId(null);
              }}
            >
              {lang === 'vi' ? 'Xóa lịch sử' : 'Clear'}
            </button>
          )}
        </div>
      </div>

      {/* MODE 1: QUICK MULTIMODAL SOLVER */}
      {mode === 'quick' && (
        <div
          className="composer-shell"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const f = e.dataTransfer.files?.[0];
            if (f) void handleAttachDataFile(f);
          }}
          onPaste={(e) => {
            const items = e.clipboardData?.items;
            if (!items) return;
            for (let i = 0; i < items.length; i++) {
              const item = items[i];
              if (item.type.startsWith('image/')) {
                const blob = item.getAsFile();
                if (blob) {
                  e.preventDefault();
                  void handleImageInput(blob);
                  return;
                }
              }
            }
          }}
        >
          <form
            className="composer-box"
            onSubmit={(e) => {
              e.preventDefault();
              void sendQuery(inputQuery);
            }}
          >
            <textarea
              className="composer-textarea"
              rows={2}
              placeholder={
                lang === 'vi'
                  ? 'Mô tả bài toán bất kỳ (trong hoặc ngoài Ch. 68–71), nói qua Mic, kéo thả Excel/CSV hoặc dán ảnh (Ctrl+V)...'
                  : 'Describe any optimization problem, dictate via Mic, drop Excel/CSV, or paste image (Ctrl+V)...'
              }
              value={inputQuery}
              onChange={(e) => setInputQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void sendQuery(inputQuery);
                }
              }}
            />

            {(pendingImagePreview || ocrStatus || llmLoading) && (
              <div className="composer-status-strip">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  {pendingImagePreview && (
                    <img
                      src={pendingImagePreview}
                      alt="OCR preview"
                      className="ocr-mini-thumb"
                    />
                  )}
                  {(ocrStatus || llmLoading) && <Loader2 size={14} className="spin-icon" />}
                  <span>
                    {llmLoading
                      ? lang === 'vi'
                        ? `Đang nhờ ${LLM_PROVIDER_PRESETS[llmConfig.provider].name} lập mô hình & giải Local MILP...`
                        : `Formulating with ${LLM_PROVIDER_PRESETS[llmConfig.provider].name} & solving MILP...`
                      : ocrStatus ?? (lang === 'vi' ? 'Ảnh đã sẵn sàng' : 'Image ready')}
                  </span>
                </div>
                <button
                  type="button"
                  className="icon-clear-btn"
                  onClick={() => {
                    setPendingImagePreview(null);
                    setPendingImageFile(null);
                    setOcrStatus(null);
                  }}
                >
                  <X size={14} />
                </button>
              </div>
            )}

            {attachedFileName && (
              <div className="composer-status-strip">
                <span>
                  <Paperclip size={13} style={{ verticalAlign: 'middle', marginRight: 5 }} />
                  {attachedFileName}
                </span>
                <button
                  type="button"
                  className="icon-clear-btn"
                  onClick={() => {
                    setAttachedFileName(null);
                    setUploadedSheets(undefined);
                  }}
                >
                  <X size={14} />
                </button>
              </div>
            )}

            {statusNotice && <div className="composer-status-strip">{statusNotice}</div>}

            <div className="composer-footer">
              <div className="composer-tools">
                <input
                  ref={chatFileRef}
                  type="file"
                  accept=".xlsx,.xls,.csv,.txt"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleAttachDataFile(f);
                    e.target.value = '';
                  }}
                />
                <input
                  ref={imageInputRef}
                  type="file"
                  accept=".png,.jpg,.jpeg,.webp,image/*"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleImageInput(f);
                    e.target.value = '';
                  }}
                />

                <button
                  type="button"
                  className={`btn btn-sm mic-btn ${isListening ? 'recording' : ''}`}
                  onClick={handleToggleVoice}
                >
                  {isListening ? <MicOff size={14} /> : <Mic size={14} />}
                  {isListening
                    ? lang === 'vi'
                      ? 'Đang nghe...'
                      : 'Listening...'
                    : lang === 'vi'
                    ? 'Nói'
                    : 'Voice'}
                </button>

                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => chatFileRef.current?.click()}
                >
                  <Paperclip size={14} />
                  File
                </button>

                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => imageInputRef.current?.click()}
                >
                  <ImagePlus size={14} />
                  {lang === 'vi' ? 'Ảnh' : 'Image'}
                </button>
              </div>

              <button type="submit" className="btn btn-primary btn-sm" disabled={llmLoading}>
                {llmLoading && <Loader2 size={13} className="spin-icon" />}
                {lang === 'vi' ? 'Giải toán' : 'Solve'}
                {!llmLoading && <ArrowRight size={14} />}
              </button>
            </div>
          </form>

          <div className="sample-row">
            {samples.map((s, idx) => (
              <button
                key={idx}
                type="button"
                className="sample-link"
                onClick={() => void sendQuery(s.query)}
              >
                {s.label}
              </button>
            ))}
          </div>

          {history.length > 1 && (
            <div className="history-strip">
              {history.map((h) => (
                <button
                  key={h.id}
                  type="button"
                  className={`history-pill ${activeEntry?.id === h.id ? 'active' : ''}`}
                  onClick={() => setActiveEntryId(h.id)}
                  title={h.query}
                >
                  {h.query}
                </button>
              ))}
            </div>
          )}

          {activeEntry ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              {(activeEntry.imagePreviewUrl || activeEntry.attachmentName) && (
                <div
                  className="info-banner"
                  style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}
                >
                  {activeEntry.imagePreviewUrl && (
                    <img
                      src={activeEntry.imagePreviewUrl}
                      alt="Problem input"
                      className="ocr-mini-thumb"
                    />
                  )}
                  <span>
                    <strong>{lang === 'vi' ? 'Đầu vào: ' : 'Input: '}</strong>
                    {activeEntry.attachmentName ?? activeEntry.query}
                  </span>
                </div>
              )}

              {activeBatchItems && activeBatchItems.length > 0 ? (
                <BatchResultsCard
                  title={
                    activeEntry?.reply?.batchTitle ??
                    (lang === 'vi'
                      ? `Tổng hợp ${activeBatchItems.length} bài tối ưu`
                      : `Combined ${activeBatchItems.length} Optimization Models`)
                  }
                  items={activeBatchItems}
                  chapters={activeEntry?.reply?.batchChapters ?? [70]}
                  lang={lang}
                  engineBadge={activeEntry?.providerLabel}
                  onJumpToProblem={onJumpToProblem}
                />
              ) : activeSolution ? (
                <SolutionTablesCard
                  title={activeExportTitle}
                  solution={activeSolution}
                  lang={lang}
                  engineBadge={activeEntry.providerLabel}
                  explanationText={activeExplanationText}
                  onOpenFullModel={
                    activeMatchedProblem
                      ? () => onJumpToProblem(activeMatchedProblem.id)
                      : undefined
                  }
                  onEditInBuilder={
                    activeEntry.llmResult?.formulated
                      ? () => loadFormulatedIntoBuilder(activeEntry.llmResult!.formulated!)
                      : undefined
                  }
                  onRetryWithLLM={
                    activeEntry.source === 'local' && llmReady
                      ? () =>
                          void runLLMSolve(
                            activeEntry.query,
                            activeEntry.uploadedSheetsSnapshot,
                            activeEntry.imageFileSnapshot,
                            activeEntry.imagePreviewUrl,
                            activeEntry.attachmentName
                          )
                      : undefined
                  }
                  onExportTemplate={
                    activeEntry.llmResult?.problemSpec && activeEntry.llmResult?.solution
                      ? () =>
                          exportPracticeTemplateToExcel(
                            activeEntry.llmResult!.problemSpec!,
                            {
                              model_coefficients:
                                activeEntry.llmResult!.problemSpec!.tables[0]?.values ?? [],
                            },
                            {},
                            activeEntry.llmResult!.solution!
                          )
                      : activeMatchedProblem &&
                        activeMatchedTablesAndScalars &&
                        !activeEntry.reply?.customSolution
                      ? () =>
                          exportPracticeTemplateToExcel(
                            activeMatchedProblem,
                            activeMatchedTablesAndScalars.tMap,
                            activeMatchedTablesAndScalars.sMap,
                            activeMatchedTablesAndScalars.sol
                          )
                      : undefined
                  }
                  onExportExcel={() => {
                    if (activeEntry.llmResult?.problemSpec && activeEntry.llmResult?.solution) {
                      exportProblemToExcel(
                        activeEntry.llmResult.problemSpec,
                        {
                          model_coefficients:
                            activeEntry.llmResult.problemSpec.tables[0]?.values ?? [],
                        },
                        {},
                        activeEntry.llmResult.solution
                      );
                    } else if (
                      activeMatchedProblem &&
                      activeMatchedTablesAndScalars &&
                      !activeEntry.reply?.customSolution
                    ) {
                      exportProblemToExcel(
                        activeMatchedProblem,
                        activeMatchedTablesAndScalars.tMap,
                        activeMatchedTablesAndScalars.sMap,
                        activeMatchedTablesAndScalars.sol
                      );
                    } else {
                      exportCustomSolutionAsExcel(
                        activeExportTitle,
                        activeSolution,
                        activeEntry.reply?.customExcelGuide
                      );
                    }
                  }}
                />
              ) : (
                <div className="panel" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                  {showSetupLlmBanner && (
                    <div
                      className="info-banner"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '0.75rem',
                        flexWrap: 'wrap',
                      }}
                    >
                      <span>
                        {lang === 'vi'
                          ? 'Bài toán này chưa có sẵn trong 39 bài mẫu. Kết nối AI LLM miễn phí (Gemini / Groq / Ollama) để AI tự lập mô hình & giải chính xác!'
                          : 'This problem is outside the 39-problem database. Connect a free AI LLM (Gemini / Groq / Ollama) to formulate and solve it automatically.'}
                      </span>
                      <div className="btn-row">
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={onOpenLlmSettings}
                        >
                          <Cpu size={13} />
                          {lang === 'vi' ? 'Cài đặt AI LLM' : 'Setup AI LLM'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => setMode('builder')}
                        >
                          <Sliders size={13} />
                          {lang === 'vi' ? 'Mở Bảng thủ công' : 'Manual Table'}
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="msg-markdown">{renderSimpleMarkdown(activeExplanationText)}</div>

                  {activeEntry.reply?.suggestedProblemIds &&
                    activeEntry.reply.suggestedProblemIds.length > 0 && (
                      <div className="sample-row">
                        {activeEntry.reply.suggestedProblemIds.map((pid) => {
                          const p = problems.find((item) => item.id === pid);
                          if (!p) return null;
                          return (
                            <button
                              key={pid}
                              type="button"
                              className="sample-link"
                              onClick={() => onJumpToProblem(pid)}
                            >
                              {p.code}: {lang === 'vi' ? p.titleVi : p.titleEn}
                            </button>
                          );
                        })}
                      </div>
                    )}
                </div>
              )}
            </div>
          ) : (
            <div className="guide-grid">
              <div className="guide-tile">
                <div className="guide-tile-title">
                  <Cpu size={14} />
                  {lang === 'vi' ? 'AI LLM + Local MILP' : 'Neuro-Symbolic AI LLM'}
                </div>
                <div className="guide-tile-desc">
                  {lang === 'vi'
                    ? 'Bài trong Ch. 68–71 giải 0-Token; bài lạ bên ngoài có thể bật Gemini/Groq/Ollama để AI tự lập mô hình.'
                    : 'Known Ch. 68–71 models run 0-token locally; brand-new word problems use your LLM + exact MILP.'}
                </div>
              </div>
              <div className="guide-tile">
                <div className="guide-tile-title">
                  <ImagePlus size={14} />
                  {lang === 'vi' ? 'Nói · File · Ảnh (Ctrl+V)' : 'Voice · File · Image'}
                </div>
                <div className="guide-tile-desc">
                  {lang === 'vi'
                    ? 'Nhận giọng nói, đọc bảng .xlsx/.csv/.txt hoặc đọc trực tiếp đề bài từ ảnh chụp màn hình.'
                    : 'Voice dictation, .xlsx/.csv/.txt ingestion, and direct Vision/OCR extraction from screenshots.'}
                </div>
              </div>
              <div className="guide-tile">
                <div className="guide-tile-title">
                  <FileSpreadsheet size={14} />
                  {lang === 'vi' ? 'Xuất bảng & Mẫu Excel' : 'Clean Tables & Excel'}
                </div>
                <div className="guide-tile-desc">
                  {lang === 'vi'
                    ? 'Xuất file .xlsx bài giải, file mẫu tự điền hàm Solver, CSV hoặc Copy Bảng trực tiếp.'
                    : 'Export solved .xlsx, blank Solver practice templates, CSV, or copy clean tables.'}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* MODE 2: MANUAL LP / MILP TABLE BUILDER */}
      {mode === 'builder' && (
        <div className="builder-split">
          <section className="panel">
            <div className="panel-header">
              <h3 className="panel-title">
                <Table2 size={16} />
                {lang === 'vi' ? 'Thiết lập bảng LP / MILP' : 'LP / MILP Model Definition'}
              </h3>
              <span className="badge-ok">
                {vars.length} × {constraints.length}
              </span>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr auto',
                gap: '0.5rem',
                marginBottom: '0.9rem',
              }}
            >
              <input
                type="text"
                className="search-input"
                style={{ paddingLeft: '0.65rem' }}
                value={modelTitle}
                onChange={(e) => setModelTitle(e.target.value)}
              />
              <div className="segmented-control">
                <button
                  type="button"
                  className={`seg-btn ${sense === 'max' ? 'active' : ''}`}
                  onClick={() => setSense('max')}
                >
                  Max
                </button>
                <button
                  type="button"
                  className={`seg-btn ${sense === 'min' ? 'active' : ''}`}
                  onClick={() => setSense('min')}
                >
                  Min
                </button>
              </div>
            </div>

            <div style={{ marginBottom: '1rem' }}>
              <div className="table-section-header">
                <span className="table-label">
                  {lang === 'vi' ? '1. Biến quyết định & Hệ số C_j' : '1. Decision Variables'}
                </span>
                <button type="button" className="btn btn-sm" onClick={addVariable}>
                  <Plus size={13} /> {lang === 'vi' ? 'Thêm biến' : 'Add Var'}
                </button>
              </div>
              <div className="sheet-wrapper">
                <table className="sheet-table">
                  <thead>
                    <tr>
                      <th>{lang === 'vi' ? 'Biến' : 'Var'}</th>
                      <th>{lang === 'vi' ? 'Hệ số' : 'Coef'}</th>
                      <th>{lang === 'vi' ? 'Loại' : 'Type'}</th>
                      <th>LB</th>
                      <th>UB</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {vars.map((v, idx) => (
                      <tr key={idx}>
                        <td className="row-header">
                          <input
                            type="text"
                            className="cell-input"
                            style={{ textAlign: 'left', fontWeight: 600 }}
                            value={v.name}
                            onChange={(e) =>
                              setVars((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, name: e.target.value } : item
                                )
                              )
                            }
                          />
                        </td>
                        <td>
                          <input
                            type="number"
                            step="any"
                            className="cell-input"
                            value={v.coef}
                            onChange={(e) =>
                              setVars((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, coef: Number(e.target.value) } : item
                                )
                              )
                            }
                          />
                        </td>
                        <td>
                          <select
                            className="themed-select"
                            value={v.type}
                            onChange={(e) => {
                              const nextType = e.target.value as VarType;
                              setVars((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? {
                                        ...item,
                                        type: nextType,
                                        ub: nextType === 'binary' ? '1' : item.ub,
                                      }
                                    : item
                                )
                              );
                            }}
                          >
                            <option value="continuous">Continuous</option>
                            <option value="integer">Integer</option>
                            <option value="binary">Binary</option>
                          </select>
                        </td>
                        <td>
                          <input
                            type="number"
                            step="any"
                            className="cell-input"
                            style={{ width: 60 }}
                            value={v.lb}
                            disabled={v.type === 'binary'}
                            onChange={(e) =>
                              setVars((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, lb: Number(e.target.value) } : item
                                )
                              )
                            }
                          />
                        </td>
                        <td>
                          <input
                            type="text"
                            placeholder="∞"
                            className="cell-input"
                            style={{ width: 60 }}
                            value={v.type === 'binary' ? '1' : v.ub}
                            disabled={v.type === 'binary'}
                            onChange={(e) =>
                              setVars((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, ub: e.target.value } : item
                                )
                              )
                            }
                          />
                        </td>
                        <td>
                          <button
                            type="button"
                            className="icon-clear-btn"
                            onClick={() => removeVariable(idx)}
                            disabled={vars.length <= 1}
                          >
                            <Trash2 size={13} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div>
              <div className="table-section-header">
                <span className="table-label">
                  {lang === 'vi' ? '2. Ràng buộc tuyến tính' : '2. Linear Constraints'}
                </span>
                <button type="button" className="btn btn-sm" onClick={addConstraint}>
                  <Plus size={13} /> {lang === 'vi' ? 'Thêm ràng buộc' : 'Add Row'}
                </button>
              </div>
              <div className="sheet-wrapper">
                <table className="sheet-table">
                  <thead>
                    <tr>
                      <th>{lang === 'vi' ? 'Tên' : 'Name'}</th>
                      {vars.map((v, i) => (
                        <th key={i}>{v.name || `x${i + 1}`}</th>
                      ))}
                      <th style={{ textAlign: 'center' }}>{lang === 'vi' ? 'Dấu' : 'Sense'}</th>
                      <th>RHS</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {constraints.map((c, cIdx) => (
                      <tr key={cIdx}>
                        <td className="row-header">
                          <input
                            type="text"
                            className="cell-input"
                            style={{ textAlign: 'left', width: 100 }}
                            value={c.name}
                            onChange={(e) =>
                              setConstraints((prev) =>
                                prev.map((item, i) =>
                                  i === cIdx ? { ...item, name: e.target.value } : item
                                )
                              )
                            }
                          />
                        </td>
                        {vars.map((_, vIdx) => (
                          <td key={vIdx}>
                            <input
                              type="number"
                              step="any"
                              className="cell-input"
                              style={{ width: 62 }}
                              value={c.coefs[vIdx] ?? 0}
                              onChange={(e) =>
                                setConstraints((prev) =>
                                  prev.map((item, i) => {
                                    if (i !== cIdx) return item;
                                    const nextCoefs = [...item.coefs];
                                    nextCoefs[vIdx] = Number(e.target.value);
                                    return { ...item, coefs: nextCoefs };
                                  })
                                )
                              }
                            />
                          </td>
                        ))}
                        <td style={{ textAlign: 'center' }}>
                          <select
                            className="themed-select"
                            value={c.sense}
                            onChange={(e) =>
                              setConstraints((prev) =>
                                prev.map((item, i) =>
                                  i === cIdx
                                    ? { ...item, sense: e.target.value as '<=' | '>=' | '=' }
                                    : item
                                )
                              )
                            }
                          >
                            <option value="<=">&lt;=</option>
                            <option value=">=">&gt;=</option>
                            <option value="=">=</option>
                          </select>
                        </td>
                        <td>
                          <input
                            type="number"
                            step="any"
                            className="cell-input"
                            style={{ width: 68 }}
                            value={c.rhs}
                            onChange={(e) =>
                              setConstraints((prev) =>
                                prev.map((item, i) =>
                                  i === cIdx ? { ...item, rhs: Number(e.target.value) } : item
                                )
                              )
                            }
                          />
                        </td>
                        <td>
                          <button
                            type="button"
                            className="icon-clear-btn"
                            onClick={() => removeConstraint(cIdx)}
                          >
                            <Trash2 size={13} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </section>

          <div className="builder-sticky">
            <SolutionTablesCard
              title={modelTitle}
              solution={customResult.solution}
              lang={lang}
              compact
              onExportExcel={() =>
                exportCustomSolutionAsExcel(
                  modelTitle,
                  customResult.solution,
                  customResult.guide
                )
              }
            />
          </div>
        </div>
      )}
    </div>
  );
};
