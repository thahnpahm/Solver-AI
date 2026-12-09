import type { ExcelGuide, ProblemSpec, SolutionResult, VariableResult } from '../types.ts';
import { buildConstraintChecks, solveMILP } from './milpSolver.ts';
import type { MILPConstraint, MILPVariable } from './milpSolver.ts';

export interface BatchSolvedItem {
  problem: ProblemSpec;
  tables: Record<string, number[][]>;
  scalars: Record<string, number>;
  solution: SolutionResult;
}

export interface AgentReply {
  kind?: 'problem' | 'batch' | 'chat' | 'fallback';
  messageVi: string;
  matchedProblemId?: string;
  customSolution?: SolutionResult;
  customExcelGuide?: ExcelGuide;
  suggestedProblemIds?: string[];
  batchTitle?: string;
  batchChapters?: number[];
  batchPreferTemplate?: boolean;
  batchItems?: BatchSolvedItem[];
}

function normalizeVi(text: string): string {
  return text
    .replace(/Đ/g, 'd')
    .replace(/đ/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function fmtNum(val: number, decimals = 2): string {
  return val.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function getDefaultInputs(problem: ProblemSpec): {
  tables: Record<string, number[][]>;
  scalars: Record<string, number>;
} {
  const tables: Record<string, number[][]> = {};
  for (const t of problem.tables) {
    tables[t.key] = t.values.map((r) => [...r]);
  }
  const scalars: Record<string, number> = {};
  for (const s of problem.scalars) {
    scalars[s.key] = s.value;
  }
  return { tables, scalars };
}

function formatExcelGuideMarkdown(guide: ExcelGuide): string {
  const objText =
    guide.objective === 'ValueOf'
      ? `Value Of = \`${guide.targetValue ?? 0}\``
      : `\`${guide.objective}\``;
  const consLines = guide.constraints.map((c) => `  - \`${c}\``).join('\n');
  const formLines = guide.keyFormulas.map((f) => `  - \`${f}\``).join('\n');
  return [
    '### 📊 Hướng dẫn thiết lập Microsoft Excel Solver',
    `- **Set Objective (Ô mục tiêu):** \`${guide.targetCell}\` → Hướng: ${objText}`,
    `- **By Changing Variable Cells (Ô biến quyết định):** \`${guide.changingCells}\``,
    `- **Solving Method (Phương pháp giải):** \`${guide.solverMethod}\``,
    '- **Subject to the Constraints (Các ràng buộc):**',
    consLines || '  - *(Không có ràng buộc phụ)*',
    formLines ? `- **Công thức Excel cốt lõi:**\n${formLines}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function formatMatchedProblemReply(problem: ProblemSpec, sol: SolutionResult): string {
  const topVars = sol.variables
    .filter((v) => Math.abs(v.value) > 1e-6 || sol.variables.length <= 12)
    .slice(0, 14)
    .map((v) => `- **${v.name}**: \`${v.formatted}\``)
    .join('\n');

  const explainLines = sol.explanationVi.map((line) => `- ${line}`).join('\n');

  return [
    `## ✅ Đã nhận diện & giải tối ưu: ${problem.code} — ${problem.titleVi}`,
    `> **Đề bài tóm tắt:** ${problem.summaryVi}`,
    problem.dataNoteVi ? `> 💡 *Lưu ý dữ liệu:* ${problem.dataNoteVi}` : '',
    '',
    '### 🏆 Kết quả tối ưu (100% Local MILP Engine • 0 API Token)',
    `- **Trạng thái nghiệm:** \`${sol.status.toUpperCase()}\``,
    `- **${sol.objectiveLabel}:** **${sol.formattedObjective}**`,
    topVars ? `\n### 🔢 Biến quyết định chính\n${topVars}` : '',
    explainLines ? `\n### 🧠 Giải thích mô hình & phân tích\n${explainLines}` : '',
    '',
    formatExcelGuideMarkdown(problem.excelGuide),
  ]
    .filter(Boolean)
    .join('\n');
}

// ==================== KEYWORD ALIASES FOR ALL CH 68-71 PROBLEMS ====================
const PROBLEM_KEYWORD_MAP: Array<{ idPrefix: string; keywords: string[]; weight?: number }> = [
  // Chapter 68
  { idPrefix: 'ch68-ex1', keywords: ['bank 24', 'bank24', '20 nhan vien', '20 employees', '5 ngay lien tiep'] },
  { idPrefix: 'ch68-p1', keywords: ['nghi cuoi tuan', 'weekend', '22 nhan vien', '22 employees'] },
  { idPrefix: 'ch68-p2', keywords: ['lam them gio', 'overtime', 'tang ca', '6 ngay', '350'] },
  { idPrefix: 'ch68-p3', keywords: ['airline', 'hang khong', 'reservation', 'dat ve', 'ca 6 tieng', '6-hour'] },
  { idPrefix: 'ch68-p4', keywords: ['modern family', 'tv show', 'quang cao truyen hinh', 'addata', '68-4'] },
  { idPrefix: 'ch68-p5', keywords: ['pine valley', 'credit union', 'teller', 'giao dich vien', '8am-6pm'] },
  { idPrefix: 'ch68-p6', keywords: ['houston credit', 'houston teller', '68-5', '9am-5pm'] },

  // Chapter 69
  { idPrefix: 'ch69-ex1', keywords: ['transport.xlsx', '86,800', '86800', 'drug company', 'cong ty duoc', 'la atlanta'] },
  { idPrefix: 'ch69-p1', keywords: ['power grid', 'luoi dien', 'dien nang', 'kwh', 'chicago dallas miami'] },
  { idPrefix: 'ch69-p2', keywords: ['west demand', 'nhu cau mien tay', 'sensitivity', 'do nhay van tai'] },
  { idPrefix: 'ch69-p3', keywords: ['after-tax', 'sau thue', '6 nha may', '6 plants', 'global drug'] },
  { idPrefix: 'ch69-p4', keywords: ['van tai california', 'nuoc california', 'california water', 'california', 'shortage', 'thieu hut nuoc'] },
  { idPrefix: 'ch69-p5', keywords: ['riding mower', 'may cat co', 'hardware store', 'san antonio', 'austin', '69-3'] },
  { idPrefix: 'ch69-p6', keywords: ['autosum', 'alt + =', 'alt+='] },
  { idPrefix: 'ch69-p7', keywords: ['value of', '90,000', '90000', 'chi phi dung bang'] },

  // Chapter 70
  { idPrefix: 'ch70-ex1', keywords: ['capbudget', '20 software', '20 du an phan mem', '9,293', '9293'] },
  { idPrefix: 'ch70-ex2', keywords: ['if project 3', 'neu du an 3', 'du an 3 thi du an 4'] },
  { idPrefix: 'ch70-ex3', keywords: ['at most 4', 'toi da 4 du an', '9,014', '9014'] },
  { idPrefix: 'ch70-p1a', keywords: ['9 projects', '9 du an', 'all-or-nothing'] },
  { idPrefix: 'ch70-p1b', keywords: ['if project 4', 'neu du an 4', 'du an 4 thi du an 5'] },
  { idPrefix: 'ch70-p2', keywords: ['36 books', '36 cuon sach', 'pressdata', 'xuat ban sach', '8500 trang'] },
  { idPrefix: 'ch70-p3', keywords: ['send + more = money', 'send more money', 'send+more=money', 'cryptarithmetic', '9567', '10652'] },
  { idPrefix: 'ch70-p4', keywords: ['jill', 'classdata', 'lich hoc cua jill', 'class schedule'] },
  { idPrefix: 'ch70-p5', keywords: ['conditional formatting', '=$a6=1', 'dinh dang co dieu kien'] },
  { idPrefix: 'ch70-p6', keywords: ['92 cents', '92 xu', '92 cent'] },
  { idPrefix: 'ch70-p7', keywords: ['12 drilling', 'khoan dau', 'oil company', 'problem7data'] },
  { idPrefix: 'ch70-p8', keywords: ['hiking', 'backpack', 'ba lo leo nui', 'problem8data', 'gatorade', 'beef jerky'] },
  { idPrefix: 'ch70-p9', keywords: ['necklace', 'vong co', 'royal', 'jewel', 'da quy', 'problem9data'] },

  // Chapter 71
  { idPrefix: 'ch71-ex1', keywords: ['pmt by solver', 'finmathsolver', '1,037.03', '1037.03'] },
  { idPrefix: 'ch71-ex2', keywords: ['nghi huu', 'retirement', 'ke hoach huu tri', '60 nam', '1,387.87', '1387.87'] },
  { idPrefix: 'ch71-p1', keywords: ['car loan', 'vay mua xe', '15,000 car', 'vay 15000'] },
  { idPrefix: 'ch71-p2', keywords: ['rut tien cuoi nam', 'end-of-year withdrawal', 'nghi huu cuoi nam'] },
  { idPrefix: 'ch71-p3', keywords: ['annuity due', 'tra dau thang', 'beginning of each month'] },
  { idPrefix: 'ch71-p4', keywords: ['growing salary', 'phan tram luong', 'luong tang 5%', '% of salary', '40,000'] },
  { idPrefix: 'ch71-p5', keywords: ['tang 50', 'increasing $50', 'increasing 50'] },
  { idPrefix: 'ch71-p6', keywords: ['balloon', '300,000', 'the chap 20 nam', '20-year mortgage', '240 thang'] },
  { idPrefix: 'ch71-p7', keywords: ['blair', 'hoc phi dai hoc', 'college education', 'cash-flow matching'] },
  { idPrefix: 'ch71-p8', keywords: ['the tin dung', 'credit card', '18%', 'two credit cards', 'hai the tin dung'] },
  { idPrefix: 'ch71-p9', keywords: ['50,000 loan', '7, 13, 19', 'tang 500 moi 6 thang'] },
];

const CHAPTER_WORD_PATTERN = '(?:chuong|chapter|chapeter|chaper|chpter|ch\\.?)';

const STOPWORDS = new Set<string>([
  'toi', 'ban', 'cho', 'cua', 'mot', 'cac', 'nay', 'kia', 'lam', 'giup', 'hoi',
  'giai', 'bai', 'tap', 'chuong', 'chapter', 'chapeter', 'chaper', 'chpter',
  'file', 'ket', 'qua', 'tinh', 'the', 'nao', 'khong', 'duoc', 'voi', 'hay',
  'muon', 'biet', 'noi', 'nhan', 'thu', 'khac', 'day', 'vay', 'sao', 'qua',
  'rat', 'nhu', 'trong', 'ngoai', 'tren', 'duoi', 'den', 'vao', 'lai', 'roi',
  'chua', 'dang', 'thi', 'hoac', 'neu', 'nhung', 'chi', 'moi', 'tat', 'het',
  'toan', 'gop', 'hom', 'troi', 'dep', 'vui', 'buon', 'test', 'xem', 'xong',
  'chao', 'xin', 'cam', 'nhe', 'nha', 'minh', 'anh', 'chi', 'em', 'ong', 'ba',
  'and', 'for', 'with', 'this', 'that', 'from', 'have', 'what', 'how', 'can',
  'you', 'are', 'all', 'solve', 'problem', 'problems', 'please', 'help', 'make',
  'want', 'need', 'into', 'one', 'combine', 'combined', 'merge', 'find', 'give',
  'show', 'answer', 'answers', 'result', 'results', 'table', 'excel', 'sheet',
  'using', 'use', 'per', 'each', 'unit', 'units', 'total', 'model', 'models',
]);

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesKeywordSafely(norm: string, kw: string): boolean {
  if (/^[a-z0-9\s.-]+$/.test(kw)) {
    const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(kw)}(?:$|[^a-z0-9])`);
    return re.test(norm);
  }
  return norm.includes(kw);
}

export function solveChaptersBatch(
  chapters: number[],
  allProblems: ProblemSpec[],
  preferTemplate = false
): AgentReply {
  const uniqueChapters = Array.from(new Set(chapters))
    .filter((c) => c === 68 || c === 69 || c === 70 || c === 71)
    .sort((a, b) => a - b);

  const selectedProblems = allProblems.filter((p) => uniqueChapters.includes(p.chapter));
  const batchItems: BatchSolvedItem[] = selectedProblems.map((problem) => {
    const { tables, scalars } = getDefaultInputs(problem);
    const solution = problem.solve(tables, scalars);
    return { problem, tables, scalars, solution };
  });

  const optimalCount = batchItems.filter((it) => it.solution.status === 'optimal').length;
  const chLabel =
    uniqueChapters.length === 4
      ? 'Chương 68–71'
      : uniqueChapters.map((c) => `Chương ${c}`).join(', ');
  const batchTitle = `${chLabel} — Tất cả ${batchItems.length} bài tối ưu`;

  const lines = batchItems.map((it) => {
    const p = it.problem;
    return `- **${p.code} (${p.titleVi})**: \`${it.solution.formattedObjective}\` (${it.solution.status.toUpperCase()})`;
  });

  const messageVi = [
    `## ✅ Đã giải & tổng hợp ${batchItems.length} bài toán (${chLabel})`,
    `- **Trạng thái:** \`${optimalCount}/${batchItems.length} OPTIMAL\` • **100% Local MILP Engine (0 API Token)**`,
    `- **Xuất 1 file Excel tổng hợp:** Gồm sheet \`Summary\` và **${batchItems.length} sheet bài toán** (tổng **${batchItems.length + 1} sheets** trong cùng 1 file \`.xlsx\`).`,
    '',
    ...lines,
  ].join('\n');

  return {
    kind: 'batch',
    batchTitle,
    batchChapters: uniqueChapters,
    batchPreferTemplate: preferTemplate,
    batchItems,
    suggestedProblemIds: batchItems.slice(0, 6).map((it) => it.problem.id),
    messageVi,
  };
}

function trySolveBatchChapters(norm: string, allProblems: ProblemSpec[]): AgentReply | null {
  const allCues =
    /\b(tat ca|toan bo|toan chuong|ca chuong|het|all|gop|ket hop|1 file|mot file|tong hop|danh sach|full|nhieu bai|combine|merge|combined)\b/.test(
      norm
    );

  const specificProb =
    new RegExp(
      `(?:bai tap|bai|prob\\.?|problem|\\bp)\\s*\\d+[ab]?\\b`
    ).test(norm) ||
    /(?:vi du|vd|example|ex\.?)\s*\d+[ab]?\b/.test(norm) ||
    /\b(?:68|69|70|71)\.\d+[ab]?\b/.test(norm) ||
    /\bch(?:68|69|70|71)-(?:ex|p)\d+[ab]?\b/.test(norm);

  if (specificProb && !/\b(tat ca|toan bo|all|het|toan chuong|ca chuong)\b/.test(norm)) {
    return null;
  }

  let chapters: number[] = [];
  if (
    /\b68\s*(?:-|den|to|va)\s*71\b/.test(norm) ||
    /\b(4 chuong|bon chuong|four chapters|all chapters|tat ca cac chuong|tat ca chuong)\b/.test(
      norm
    )
  ) {
    chapters = [68, 69, 70, 71];
  } else {
    const chMatches = new Set<number>();
    const chRegex = new RegExp(`${CHAPTER_WORD_PATTERN}\\s*(68|69|70|71)\\b`, 'g');
    let m: RegExpExecArray | null;
    while ((m = chRegex.exec(norm)) !== null) {
      chMatches.add(Number(m[1]));
    }
    if (chMatches.size === 0 && allCues) {
      const bareNums = norm.match(/\b(68|69|70|71)\b/g);
      if (bareNums) {
        for (const n of bareNums) chMatches.add(Number(n));
      }
    }
    chapters = Array.from(chMatches).sort((a, b) => a - b);
  }

  if (chapters.length === 0) return null;
  if (!allCues && chapters.length < 2 && specificProb) return null;

  // Trigger when explicit batch cues exist, multiple chapters are requested, or user asks to solve/view a whole chapter
  if (!allCues && chapters.length === 1) {
    const standaloneChapter = new RegExp(
      `^(?:giai|solve|xem|lam|cho toi|ket qua|tong hop)?\\s*${CHAPTER_WORD_PATTERN}\\s*(68|69|70|71)\\s*$`
    ).test(norm);
    const solveWholeChapter =
      /\b(giai|solve|xem|lam|ket qua|tong hop|danh sach|export|excel|file)\b/.test(norm) &&
      !/(?:^|\b)(?:hom qua|hom nay|la gi|what is)\b/.test(norm);
    if (!standaloneChapter && !solveWholeChapter) return null;
  }

  const preferTemplate =
    /\b(mau|template|blank|trong|tu dien)\b/.test(norm) &&
    !/\b(ket qua|bai giai|solution|dap an)\b/.test(norm);

  return solveChaptersBatch(chapters, allProblems, preferTemplate);
}

function looksLikeOptimizationProblem(norm: string): boolean {
  const numbers = norm.match(/\d+(?:[.,]\d+)?/g) ?? [];
  const orKeywords =
    /\b(toi da|toi thieu|maximize|minimize|max|min|loi nhuan|chi phi|rang buoc|ngan sach|san xuat|van tai|xep ca|nhan vien|vay|lai suat|du an|npv|dau tu|phan bo|nguyen lieu|gio cong|may moc|cong suat|chi phi van chuyen|profit|cost|budget|supply|demand|capacity|hours|machine|produce|ship|invest|loan|constraint|linear|integer|binary|optimal)\b/.test(
      norm
    );
  const mathOps = /<=|>=|±|\$|%/.test(norm);
  if (numbers.length >= 2 && (orKeywords || mathOps)) return true;
  if (numbers.length >= 3) return true;
  return orKeywords && numbers.length >= 1;
}

function tryHandleCasualChat(norm: string, hasUploadedSheets: boolean): AgentReply | null {
  if (hasUploadedSheets) return null;
  if (!norm) return null;

  const isGreeting =
    /^(?:xin chao|chao(?: ban| ad| bot| ai| solverai)?|hello|hi|hey|alo|good morning|good afternoon|good evening)(?:[!.,?\s].*)?$/.test(
      norm
    ) && !looksLikeOptimizationProblem(norm);

  const isThanksOrAck =
    /^(?:cam on(?: ban| nhieu)?|thank(?:s| you)?|ok|oke|okay|duoc roi|tot qua|tuyet voi|hay qua|gioi qua|bye|tam biet)(?:[!.,?\s].*)?$/.test(
      norm
    );

  const isHelpOrIdentity =
    /\b(ban la ai|may la ai|ten gi|ban lam duoc gi|co the lam gi|huong dan su dung|cach dung|who are you|what can you do|how to use)\b/.test(
      norm
    ) && !looksLikeOptimizationProblem(norm);

  if (isGreeting || isThanksOrAck || isHelpOrIdentity) {
    return {
      kind: 'chat',
      messageVi: [
        '## 👋 Chào bạn! Tôi là **SolverAI**',
        isThanksOrAck
          ? 'Rất vui được hỗ trợ bạn! Khi nào cần giải bài toán tối ưu nào, cứ nhắn cho tôi nhé.'
          : 'Tôi chuyên giải các bài toán **Quy hoạch Tuyến tính / Nguyên / Nhị phân (LP/MILP)** trong Wayne Winston (Chương 68–71) và bài toán mới từ mô tả, file Excel hoặc ảnh.',
        '',
        '### 💡 Một số câu lệnh bạn có thể thử:',
        '- **Giải cả chương & gộp 1 file Excel:** `"Giải và cho tôi kết quả của tất cả bài chapter 70 và kết hợp vào 1 file"`',
        '- **Tra cứu bài cụ thể:** `"Chương 68 bài 5"`, `"SEND + MORE = MONEY"`, `"Vận tải nước California"`',
        '- **Nhập bài toán mới (số liệu tự do):** `"Vay 25000 USD lãi suất 9%/năm trong 36 tháng"` hoặc kéo thả file `.xlsx` / dán ảnh (`Ctrl+V`)',
      ].join('\n'),
    };
  }

  return null;
}

function matchExplicitChapterProblem(norm: string, allProblems: ProblemSpec[]): ProblemSpec | undefined {
  // Direct ID match e.g. "ch68-p5", "ch70-p1a", "ch71-ex2"
  for (const p of allProblems) {
    if (norm.includes(p.id.toLowerCase())) return p;
  }

  // Pattern 1: "chuong 68 bai 5", "ch 70 bai 1a", "chapter 69 problem 4", "ch71 vd 2", "chuong 71 vi du 1"
  const chFirstEx = norm.match(
    new RegExp(`${CHAPTER_WORD_PATTERN}\\s*(68|69|70|71)\\s*(?:[-:,]?\\s*)?(?:vi du|vd|example|ex\\.?)\\s*(\\d+)`)
  );
  if (chFirstEx) {
    const ch = Number(chFirstEx[1]);
    const exNum = chFirstEx[2];
    const targetId = `ch${ch}-ex${exNum}`;
    return (
      allProblems.find((p) => p.id.toLowerCase() === targetId) ??
      allProblems.find((p) => p.chapter === ch && normalizeVi(p.code).includes(`ex`) && p.code.includes(exNum))
    );
  }

  const chFirstProb = norm.match(
    new RegExp(`${CHAPTER_WORD_PATTERN}\\s*(68|69|70|71)\\s*(?:[-:,]?\\s*)?(?:bai tap|bai|prob\\.?|problem|p)\\s*(\\d+[ab]?)`)
  );
  if (chFirstProb) {
    const ch = Number(chFirstProb[1]);
    const pCode = chFirstProb[2];
    const targetId = `ch${ch}-p${pCode}`;
    return (
      allProblems.find((p) => p.id.toLowerCase() === targetId) ??
      allProblems.find((p) => p.chapter === ch && normalizeVi(p.id).endsWith(`p${pCode}`))
    );
  }

  // Pattern 2: reversed order e.g. "bai 5 chuong 68", "vi du 2 chuong 71"
  const probFirst = norm.match(
    new RegExp(`(?:bai tap|bai|prob\\.?|problem)\\s*(\\d+[ab]?)\\s*(?:cua\\s*)?${CHAPTER_WORD_PATTERN}\\s*(68|69|70|71)`)
  );
  if (probFirst) {
    const pCode = probFirst[1];
    const ch = Number(probFirst[2]);
    const targetId = `ch${ch}-p${pCode}`;
    return allProblems.find((p) => p.id.toLowerCase() === targetId);
  }

  const exFirst = norm.match(
    new RegExp(`(?:vi du|vd|example|ex\\.?)\\s*(\\d+)\\s*(?:cua\\s*)?${CHAPTER_WORD_PATTERN}\\s*(68|69|70|71)`)
  );
  if (exFirst) {
    const exNum = exFirst[1];
    const ch = Number(exFirst[2]);
    const targetId = `ch${ch}-ex${exNum}`;
    return allProblems.find((p) => p.id.toLowerCase() === targetId);
  }

  // Pattern 3: dotted code e.g. "ex 68.1", "prob 70.3", "68.5", "70.1a", "71.8"
  const dottedEx = norm.match(/(?:vi du|vd|example|ex\.?)\s*(68|69|70|71)\.(\d+)/);
  if (dottedEx) {
    const targetId = `ch${dottedEx[1]}-ex${dottedEx[2]}`;
    return allProblems.find((p) => p.id.toLowerCase() === targetId);
  }

  const dottedProb = norm.match(/(?:bai|prob\.?|problem|p)?\s*\b(68|69|70|71)\.(\d+[ab]?)\b/);
  if (dottedProb) {
    const targetId = `ch${dottedProb[1]}-p${dottedProb[2]}`;
    return allProblems.find((p) => p.id.toLowerCase() === targetId);
  }

  return undefined;
}

interface ScoredProblem {
  problem: ProblemSpec;
  score: number;
  strongHit: boolean;
  domainTokenHits: number;
}

function scoreProblemsByKeywords(
  norm: string,
  allProblems: ProblemSpec[]
): ScoredProblem[] {
  const rawTokens = norm.split(/[^a-z0-9+%]+/).filter((w) => w.length >= 3);
  const meaningfulTokens = Array.from(
    new Set(rawTokens.filter((tok) => !STOPWORDS.has(tok) && !/^(68|69|70|71)$/.test(tok)))
  );
  const scored: ScoredProblem[] = [];

  for (const p of allProblems) {
    let score = 0;
    let strongHit = false;
    let domainTokenHits = 0;
    const pIdLow = p.id.toLowerCase();

    for (const entry of PROBLEM_KEYWORD_MAP) {
      if (pIdLow === entry.idPrefix || pIdLow.startsWith(entry.idPrefix)) {
        for (const kw of entry.keywords) {
          if (matchesKeywordSafely(norm, kw)) {
            strongHit = true;
            score += 12 + kw.length * 0.5;
          }
        }
      }
    }

    const haystackNorm = normalizeVi(
      `${p.code} ${p.titleVi} ${p.titleEn} ${p.summaryVi} ${p.summaryEn}`
    );
    const haystackWords = new Set(
      haystackNorm.split(/[^a-z0-9+%]+/).filter((w) => w.length >= 2)
    );
    for (const tok of meaningfulTokens) {
      if (haystackWords.has(tok)) {
        domainTokenHits++;
        score += 2.5;
      }
    }

    // Chapter hint only acts as tie-breaker when there is already a real keyword/domain hit
    if (
      (strongHit || domainTokenHits >= 1) &&
      new RegExp(`${CHAPTER_WORD_PATTERN}\\s*${p.chapter}\\b`).test(norm)
    ) {
      score += 2.0;
    }

    if (score > 0) {
      scored.push({ problem: p, score, strongHit, domainTokenHits });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored;
}

// ==================== CUSTOM DYNAMIC SOLVER 1: 7-DAY WORKFORCE SCHEDULING ====================
function trySolveCustomWorkforce(
  rawQuery: string,
  norm: string,
  uploadedSheets?: Record<string, Array<Array<string | number | null>>>
): { solution: SolutionResult; guide: ExcelGuide; messageVi: string } | null {
  const wfKeywords = [
    'nhan vien',
    'nhan su',
    'ca truc',
    'lich truc',
    'lich lam viec',
    'workforce',
    'shift',
    'schedule',
    'scheduling',
    '5 ngay',
    '5 consecutive',
    'employees needed',
    'nhu cau 7 ngay',
  ];
  const hasWfIntent = wfKeywords.some((k) => norm.includes(k));

  let demands: number[] | null = null;

  // Check uploaded sheet for a 7-day numeric row/column if wf intent or 7-day labels exist
  if (uploadedSheets) {
    for (const rows of Object.values(uploadedSheets)) {
      for (const r of rows) {
        const nums = r.filter((c): c is number => typeof c === 'number' && Number.isFinite(c) && c >= 0);
        if (nums.length === 7 && (hasWfIntent || rows.length <= 12)) {
          demands = nums.map((x) => Math.round(x));
          break;
        }
      }
      if (demands) break;
    }
  }

  if (!demands) {
    // Extract numbers from text; ignore "5 ngày", "2 ngày", "7 ngày", "chương 68"
    const cleaned = norm
      .replace(/chuong\s*68/g, ' ')
      .replace(/5\s*ngay(\s*lien\s*tiep)?/g, ' ')
      .replace(/5\s*consecutive\s*days?/g, ' ')
      .replace(/2\s*ngay(\s*nghi)?/g, ' ')
      .replace(/2\s*days?\s*off/g, ' ')
      .replace(/7\s*ngay/g, ' ')
      .replace(/7-day|7\s*days/g, ' ')
      .replace(/\b(?:thu\s*[2-7]|t[2-7])\s*[:=]/g, ' ');

    const allNums = (cleaned.match(/\b\d+(?:\.\d+)?\b/g) ?? []).map(Number);
    if (allNums.length === 7 && (hasWfIntent || rawQuery.includes(','))) {
      demands = allNums.map((x) => Math.round(x));
    } else if (hasWfIntent && allNums.length >= 7) {
      demands = allNums.slice(0, 7).map((x) => Math.round(x));
    }
  }

  if (!demands || demands.length !== 7 || demands.every((d) => d === 0)) {
    return null;
  }

  const dayNamesVi = ['Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7', 'Chủ Nhật'];
  const dayCodes = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  const variables: MILPVariable[] = dayCodes.map((code) => ({
    name: `Shift_${code}`,
    coef: 1,
    lb: 0,
    type: 'integer',
  }));

  const constraints: MILPConstraint[] = dayCodes.map((code, dIdx) => {
    const coefs: Record<string, number> = {};
    for (let s = 0; s < 7; s++) {
      const diff = (dIdx - s + 7) % 7;
      if (diff < 5) {
        coefs[`Shift_${dayCodes[s]}`] = 1;
      }
    }
    return {
      name: `Nhu cầu ${dayNamesVi[dIdx]} (${code})`,
      coefs,
      sense: '>=',
      rhs: demands![dIdx],
    };
  });

  const milpSol = solveMILP({ sense: 'min', variables, constraints });
  const checks = buildConstraintChecks(constraints, milpSol.values);

  const varResults: VariableResult[] = dayCodes.map((code, idx) => {
    const val = milpSol.values[`Shift_${code}`] ?? 0;
    return {
      name: `Ca bắt đầu ${dayNamesVi[idx]} (${code})`,
      value: val,
      formatted: `${val} nhân viên`,
      group: 'Số nhân viên theo ca',
    };
  });

  const matrixVals: number[][] = dayCodes.map((code, sIdx) => {
    const count = milpSol.values[`Shift_${code}`] ?? 0;
    return dayCodes.map((_, dIdx) => {
      const diff = (dIdx - sIdx + 7) % 7;
      return diff < 5 ? count : 0;
    });
  });

  const solution: SolutionResult = {
    status: milpSol.status === 'optimal' ? 'optimal' : 'infeasible',
    objectiveValue: milpSol.status === 'optimal' ? milpSol.objective : null,
    objectiveLabel: 'Tổng số nhân viên tối thiểu',
    formattedObjective:
      milpSol.status === 'optimal' ? `${milpSol.objective} nhân viên` : 'Vô nghiệm',
    variables: varResults,
    matrixResult: {
      title: 'Ma trận phân bổ nhân sự đi làm các ngày trong tuần (5 ngày làm, 2 ngày nghỉ)',
      rowLabels: dayNamesVi.map((d, i) => `Ca ${d} (${dayCodes[i]})`),
      colLabels: dayNamesVi,
      values: matrixVals,
    },
    constraintChecks: checks,
    explanationVi: [
      `Mô hình Quy hoạch nguyên (ILP): Gọi x_1..x_7 ∈ Z+ là số nhân viên bắt đầu làm việc từ Thứ 2..Chủ Nhật (mỗi người làm 5 ngày liên tiếp, nghỉ 2 ngày).`,
      `Nhu cầu 7 ngày đầu vào (T2 → CN): [${demands.join(', ')}].`,
      `Tổng số nhân sự tối ưu nhỏ nhất là ${milpSol.objective} nhân viên, đảm bảo mọi ngày đều đủ hoặc dư định biên.`,
    ],
    explanationEn: [
      `Integer Linear Program (5 consecutive workdays, 2 days off) for daily demands [${demands.join(', ')}].`,
      `Minimum workforce required: ${milpSol.objective} employees.`,
    ],
  };

  const guide: ExcelGuide = {
    targetCell: '$B$12',
    objective: 'Min',
    changingCells: '$B$5:$B$11',
    constraints: ['$B$5:$B$11 = integer', '$C$13:$I$13 >= $C$15:$I$15'],
    keyFormulas: [
      'B12 = SUM(B5:B11)  (Tổng nhân viên)',
      'C13 = SUMPRODUCT($B$5:$B$11, C5:C11)  (Số người đi làm mỗi ngày)',
    ],
    solverMethod: 'Simplex LP',
  };

  const shiftBreakdown = varResults
    .filter((v) => v.value > 0)
    .map((v) => `- **${v.name}:** \`${v.formatted}\``)
    .join('\n');

  const messageVi = [
    `## ✅ Giải bài toán Lập lịch Nhân sự 7 Ngày Tùy chỉnh (Custom ILP)`,
    `- **Nhu cầu nhân sự (Thứ 2 → Chủ Nhật):** \`[${demands.join(', ')}]\``,
    `- **Quy tắc ca làm việc:** Mỗi nhân viên làm **5 ngày liên tiếp** và nghỉ **2 ngày liên tiếp**.`,
    '',
    '### 📐 Mô hình Toán học',
    '- **Biến quyết định:** $x_s \\in \\mathbb{Z}_{\\ge 0}$ ($s \\in \\{\\text{Mon}\\dots\\text{Sun}\\}$) là số nhân viên bắt đầu ca vào ngày $s$.',
    '- **Hàm mục tiêu:** $\\min Z = \\sum_{s=1}^{7} x_s$',
    '- **Ràng buộc mỗi ngày $d$:** Tổng số nhân viên thuộc 5 ca đang trực trong ngày $d$ $\\ge \\text{Demand}_d$.',
    '',
    `### 🏆 Nghiệm nguyên tối ưu: **${solution.formattedObjective}**`,
    shiftBreakdown || '- Tất cả các biến bằng 0.',
    '',
    formatExcelGuideMarkdown(guide),
  ].join('\n');

  return { solution, guide, messageVi };
}

// ==================== CUSTOM DYNAMIC SOLVER 2: COIN CHANGE MILP ====================
function trySolveCustomCoinChange(
  norm: string,
  allProblems: ProblemSpec[]
): AgentReply | null {
  const coinKeywords = ['xu', 'cents', 'cent', 'dong xu', 'coin', 'coins', 'doi tien'];
  if (!coinKeywords.some((k) => norm.includes(k))) return null;

  // Match target cents
  const amountMatch =
    norm.match(/(?:doi|change\s+for|for|cho|tong|so\s+tien)\s+(\d+)\s*(?:xu|cents?|dong)/) ??
    norm.match(/(\d+)\s*(?:xu|cents?)\b/);
  if (!amountMatch) return null;

  const targetCents = Math.round(Number(amountMatch[1]));
  if (!(targetCents > 0) || targetCents > 100000) return null;

  // If exactly 92 cents and standard problem exists without custom coins, also link matchedProblemId
  const p6 = allProblems.find((p) => p.id === 'ch70-p6');
  if (targetCents === 92 && p6 && !norm.includes('menh gia')) {
    const { tables, scalars } = getDefaultInputs(p6);
    const sol = p6.solve(tables, scalars);
    return {
      matchedProblemId: p6.id,
      customSolution: sol,
      customExcelGuide: p6.excelGuide,
      suggestedProblemIds: allProblems.filter((p) => p.chapter === 70 && p.id !== p6.id).slice(0, 3).map((p) => p.id),
      messageVi: formatMatchedProblemReply(p6, sol),
    };
  }

  const allowHalf = norm.includes('50 xu') || norm.includes('half dollar') || norm.includes('50 cent');
  const coins = [
    { name: 'Penny (1¢)', key: 'Penny_1', val: 1 },
    { name: 'Nickel (5¢)', key: 'Nickel_5', val: 5 },
    { name: 'Dime (10¢)', key: 'Dime_10', val: 10 },
    { name: 'Quarter (25¢)', key: 'Quarter_25', val: 25 },
    ...(allowHalf ? [{ name: 'Half-Dollar (50¢)', key: 'Half_50', val: 50 }] : []),
  ];

  const variables: MILPVariable[] = coins.map((c) => ({
    name: c.key,
    coef: 1,
    lb: 0,
    type: 'integer',
  }));
  const coefs: Record<string, number> = {};
  for (const c of coins) coefs[c.key] = c.val;

  const constraints: MILPConstraint[] = [
    { name: `Tổng mệnh giá đúng bằng ${targetCents} xu`, coefs, sense: '=', rhs: targetCents },
  ];

  const milpSol = solveMILP({ sense: 'min', variables, constraints });
  const checks = buildConstraintChecks(constraints, milpSol.values);

  const varResults: VariableResult[] = coins.map((c) => {
    const count = milpSol.values[c.key] ?? 0;
    return {
      name: c.name,
      value: count,
      formatted: `${count} đồng (${count * c.val}¢)`,
      group: 'Mệnh giá xu',
    };
  });

  const solution: SolutionResult = {
    status: milpSol.status === 'optimal' ? 'optimal' : 'infeasible',
    objectiveValue: milpSol.status === 'optimal' ? milpSol.objective : null,
    objectiveLabel: `Số đồng xu tối thiểu để đổi ${targetCents} xu`,
    formattedObjective: `${milpSol.objective} đồng xu`,
    variables: varResults,
    constraintChecks: checks,
    explanationVi: [
      `Mô hình Quy hoạch nguyên (ILP): Tìm số lượng đồng xu nguyên không âm x_i sao cho tổng giá trị bằng ${targetCents} xu và tổng số đồng xu là nhỏ nhất.`,
      `Phương án tối ưu cần đúng ${milpSol.objective} đồng xu: ` +
        varResults
          .filter((v) => v.value > 0)
          .map((v) => `${v.name}: ${v.value}`)
          .join(', ') +
        '.',
    ],
    explanationEn: [`Minimum US coins required to make ${targetCents} cents: ${milpSol.objective} coins.`],
  };

  const guide: ExcelGuide = {
    targetCell: '$F$5',
    objective: 'Min',
    changingCells: '$B$5:$E$5',
    constraints: ['$B$5:$E$5 = integer', `$F$6 = ${targetCents}`],
    keyFormulas: [
      'F5 = SUM(B5:E5)  (Tổng số đồng xu)',
      'F6 = SUMPRODUCT(B4:E4, B5:E5)  (Tổng giá trị xu)',
    ],
    solverMethod: 'Simplex LP',
  };

  const messageVi = [
    `## ✅ Giải bài toán Đổi ${targetCents} Xu Ít Đồng Nhất (Integer LP)`,
    `- **Mệnh giá khả dụng:** ${coins.map((c) => `${c.name}`).join(', ')}`,
    `- **Mục tiêu:** $\\min \\sum x_i$ với ràng buộc $\\sum v_i x_i = ${targetCents}$, $x_i \\in \\mathbb{Z}_{\\ge 0}$`,
    '',
    `### 🏆 Kết quả tối ưu: **${milpSol.objective} đồng xu**`,
    ...varResults.map((v) => `- **${v.name}:** \`${v.formatted}\``),
    '',
    formatExcelGuideMarkdown(guide),
  ].join('\n');

  return {
    customSolution: solution,
    customExcelGuide: guide,
    matchedProblemId: p6?.id,
    messageVi,
  };
}

// ==================== CUSTOM DYNAMIC SOLVER 3: LOAN / MORTGAGE AMORTIZATION ====================
function trySolveCustomLoan(
  rawQuery: string,
  norm: string
): {
  solution: SolutionResult;
  guide: ExcelGuide;
  messageVi: string;
  principal: number;
  annualRatePct: number;
  months: number;
  isBeginning: boolean;
} | null {
  // Do NOT intercept two-credit-cards queries or retirement queries
  if (
    norm.includes('the tin dung') ||
    norm.includes('credit card') ||
    norm.includes('nghi huu') ||
    norm.includes('retirement') ||
    norm.includes('blair')
  ) {
    return null;
  }

  const loanKeywords = [
    'vay',
    'khoan vay',
    'tra gop',
    'the chap',
    'loan',
    'mortgage',
    'amortization',
    'pmt',
    'lai suat',
  ];
  if (!loanKeywords.some((k) => norm.includes(k))) return null;

  // Extract annual interest rate (e.g. "8%", "10.5%/nam")
  const rateMatch = rawQuery.match(/(\d+(?:\.\d+)?)\s*%/);
  if (!rateMatch) return null;
  const annualRatePct = Number(rateMatch[1]);
  if (!(annualRatePct > 0 && annualRatePct < 100)) return null;

  // Extract term in months or years (strip rate% "/nam" first so "9%/nam" never collides with yearMatch)
  const normWithoutRate = norm.replace(/\d+(?:\.\d+)?\s*%\s*(?:\/\s*|mot\s+|1\s+)?(?:nam|year|yr)?/g, ' ');
  let months = 0;
  const monthMatch = normWithoutRate.match(/(\d+)\s*(?:thang|months?|mo\b|ky)/);
  const yearMatch = normWithoutRate.match(/(\d+)\s*(?:nam|years?|yrs?)/);
  if (monthMatch) {
    months = Math.round(Number(monthMatch[1]));
  } else if (yearMatch) {
    months = Math.round(Number(yearMatch[1]) * 12);
  }
  if (!(months >= 2 && months <= 360)) return null;

  // Extract principal (handle $200,000 / 500 triệu / 2 tỷ / 25k / plain large number)
  let principal = 0;
  const tyMatch = norm.match(/(\d+(?:\.\d+)?)\s*ty\b/);
  const trieuMatch = norm.match(/(\d+(?:\.\d+)?)\s*trieu\b/);
  const kMatch = norm.match(/\$?\s*(\d+(?:\.\d+)?)\s*k\b/);
  if (tyMatch) {
    principal = Number(tyMatch[1]) * 1_000_000_000;
  } else if (trieuMatch) {
    principal = Number(trieuMatch[1]) * 1_000_000;
  } else if (kMatch) {
    principal = Number(kMatch[1]) * 1_000;
  } else {
    // Strip rate% and term from rawQuery, then find largest number >= 500
    const stripped = rawQuery
      .replace(/\d+(?:\.\d+)?\s*%/g, ' ')
      .replace(new RegExp(`\\b${months}\\b`, 'g'), ' ');
    const candidates = (stripped.match(/\$?\d[\d,]*(?:\.\d+)?/g) ?? [])
      .map((s) => Number(s.replace(/[$,]/g, '')))
      .filter((n) => Number.isFinite(n) && n >= 500);
    if (candidates.length > 0) {
      principal = Math.max(...candidates);
    }
  }
  if (!(principal > 0)) return null;

  const isBeginning = norm.includes('dau thang') || norm.includes('annuity due') || norm.includes('beginning');
  const monthlyRate = annualRatePct / 100 / 12;

  // Build explicit period-by-period LP via solveMILP
  const variables: MILPVariable[] = [{ name: 'Pmt', coef: 1, lb: 0 }];
  const constraints: MILPConstraint[] = [];

  for (let t = 1; t <= months; t++) {
    variables.push({ name: `End_${t}`, coef: 0, lb: 0 });
    if (!isBeginning) {
      // End_t = Beg_t*(1 + r) - Pmt => End_t - (1+r)*End_{t-1} + Pmt = 0
      if (t === 1) {
        constraints.push({
          name: `Cân bằng dư nợ tháng 1`,
          coefs: { End_1: 1, Pmt: 1 },
          sense: '=',
          rhs: principal * (1 + monthlyRate),
        });
      } else {
        constraints.push({
          name: `Cân bằng dư nợ tháng ${t}`,
          coefs: { [`End_${t}`]: 1, [`End_${t - 1}`]: -(1 + monthlyRate), Pmt: 1 },
          sense: '=',
          rhs: 0,
        });
      }
    } else {
      // Beginning-of-month payment: End_t = (Beg_t - Pmt)*(1 + r) => End_t - (1+r)*End_{t-1} + (1+r)*Pmt = 0
      if (t === 1) {
        constraints.push({
          name: `Cân bằng dư nợ tháng 1 (Đầu kỳ)`,
          coefs: { End_1: 1, Pmt: 1 + monthlyRate },
          sense: '=',
          rhs: principal * (1 + monthlyRate),
        });
      } else {
        constraints.push({
          name: `Cân bằng dư nợ tháng ${t} (Đầu kỳ)`,
          coefs: { [`End_${t}`]: 1, [`End_${t - 1}`]: -(1 + monthlyRate), Pmt: 1 + monthlyRate },
          sense: '=',
          rhs: 0,
        });
      }
    }
  }
  constraints.push({
    name: `Tất toán dư nợ cuối tháng ${months} = 0`,
    coefs: { [`End_${months}`]: 1 },
    sense: '=',
    rhs: 0,
  });

  const milpSol = solveMILP({ sense: 'min', variables, constraints });
  const pmt = milpSol.objective;
  const totalPaid = pmt * months;
  const totalInterest = totalPaid - principal;

  // Build full amortization schedule table
  const schedRows: Array<Array<string | number>> = [];
  let beg = principal;
  for (let t = 1; t <= months; t++) {
    const interest = isBeginning ? (beg - pmt) * monthlyRate : beg * monthlyRate;
    const endBal = Math.max(0, isBeginning ? (beg - pmt) * (1 + monthlyRate) : beg + interest - pmt);
    const principalPaid = beg - endBal;
    schedRows.push([
      t,
      Number(beg.toFixed(2)),
      Number(interest.toFixed(2)),
      Number(pmt.toFixed(2)),
      Number(principalPaid.toFixed(2)),
      Number(endBal.toFixed(2)),
    ]);
    beg = endBal;
  }

  const checks = buildConstraintChecks(
    [constraints[0], constraints[constraints.length - 2], constraints[constraints.length - 1]].filter(Boolean),
    milpSol.values
  );

  const isVnd = principal >= 10_000_000 && (norm.includes('trieu') || norm.includes('ty') || norm.includes('vnd'));
  const unitSym = isVnd ? ' VNĐ' : '$';
  const fmtMoney = (v: number) => (isVnd ? `${fmtNum(v, 0)}${unitSym}` : `$${fmtNum(v, 2)}`);

  const solution: SolutionResult = {
    status: milpSol.status === 'optimal' ? 'optimal' : 'infeasible',
    objectiveValue: pmt,
    objectiveLabel: `Khoản thanh toán hàng tháng (${isBeginning ? 'Đầu tháng' : 'Cuối tháng'})`,
    formattedObjective: fmtMoney(pmt),
    variables: [
      { name: 'Khoản trả hàng tháng (Monthly Payment)', value: pmt, formatted: fmtMoney(pmt), group: 'Nghiệm chính' },
      { name: 'Tổng tiền thanh toán', value: totalPaid, formatted: fmtMoney(totalPaid), group: 'Tổng hợp' },
      { name: 'Tổng tiền lãi phải trả', value: totalInterest, formatted: fmtMoney(totalInterest), group: 'Tổng hợp' },
    ],
    scheduleTable: {
      title: `Bảng lịch trả nợ chi tiết (${months} tháng)`,
      headers: ['Tháng', 'Dư đầu kỳ', 'Tiền lãi', 'Khoản trả', 'Gốc giảm', 'Dư cuối kỳ'],
      rows: schedRows,
    },
    constraintChecks: checks,
    explanationVi: [
      `Giải bằng Quy hoạch tuyến tính (Simplex LP) với ${months} phương trình cân bằng dư nợ liên tiếp và điều kiện tất toán End_${months} = 0.`,
      `Khoản gốc vay: ${fmtMoney(principal)} | Lãi suất năm: ${annualRatePct}% (${(monthlyRate * 100).toFixed(4)}%/tháng) | Kỳ hạn: ${months} tháng.`,
      `Khoản trả đều mỗi tháng tối ưu: ${fmtMoney(pmt)} (Tổng lãi suốt kỳ: ${fmtMoney(totalInterest)}).`,
    ],
    explanationEn: [
      `Solved ${months}-month loan LP via Simplex: Principal=${fmtMoney(principal)}, Rate=${annualRatePct}%/yr -> PMT=${fmtMoney(pmt)}.`,
    ],
  };

  const endRowExcel = 9 + months;
  const guide: ExcelGuide = {
    targetCell: `$E$${endRowExcel}`,
    objective: 'ValueOf',
    targetValue: 0,
    changingCells: '$B$5',
    constraints: [`$E$${endRowExcel} = 0  (Dư nợ cuối tháng ${months} bằng 0)`],
    keyFormulas: [
      isBeginning
        ? 'E10 = (B10 - $B$5) * (1 + $B$3/12)  (Dư cuối tháng — trả đầu kỳ)'
        : 'E10 = B10 * (1 + $B$3/12) - $B$5  (Dư cuối tháng — trả cuối kỳ)',
      `=PMT(${annualRatePct}%/12, ${months}, -${principal}, 0, ${isBeginning ? 1 : 0})  (Đối chiếu hàm PMT)`,
    ],
    solverMethod: 'Simplex LP',
  };

  const messageVi = [
    `## ✅ Giải bài toán Khoản Vay / Thế Chấp Tùy Chỉnh (${months} Tháng)`,
    `- **Số tiền vay gốc (Principal):** \`${fmtMoney(principal)}\``,
    `- **Lãi suất danh nghĩa năm:** \`${annualRatePct}%/năm\` (\`${(monthlyRate * 100).toFixed(4)}%/tháng\`)`,
    `- **Kỳ hạn & Thời điểm trả:** \`${months} tháng\` (${isBeginning ? 'Đầu mỗi tháng' : 'Cuối mỗi tháng'})`,
    '',
    `### 🏆 Khoản thanh toán hàng tháng tối ưu: **${fmtMoney(pmt)}**`,
    `- **Tổng số tiền thanh toán (${months} kỳ):** \`${fmtMoney(totalPaid)}\``,
    `- **Tổng chi phí lãi vay:** \`${fmtMoney(totalInterest)}\``,
    `- **Dư nợ cuối tháng ${months}:** \`0.00\``,
    '',
    formatExcelGuideMarkdown(guide),
  ].join('\n');

  return { solution, guide, messageVi, principal, annualRatePct, months, isBeginning };
}

// ==================== CUSTOM DYNAMIC SOLVER 4: KNAPSACK / UPLOADED EXCEL PROJECTS ====================
function trySolveCustomKnapsack(
  rawQuery: string,
  norm: string,
  uploadedSheets?: Record<string, Array<Array<string | number | null>>>
): { solution: SolutionResult; guide: ExcelGuide; messageVi: string } | null {
  interface ItemRow {
    name: string;
    value: number;
    cost: number;
  }

  let items: ItemRow[] = [];
  let budget: number | null = null;

  const budgetMatch =
    norm.match(/(?:ngan sach|budget|capacity|gioi han|suc chua|max weight|von)\s*(?:la|=|:)?\s*(\d+(?:\.\d+)?)/) ??
    rawQuery.match(/(?:<=|tối đa)\s*(\d+(?:\.\d+)?)/i);
  if (budgetMatch) {
    budget = Number(budgetMatch[1]);
  }

  // 1. Check uploaded Excel sheets for [Name/ID, Value/NPV/Profit, Cost/Capital/Weight]
  if (uploadedSheets && Object.keys(uploadedSheets).length > 0) {
    for (const rows of Object.values(uploadedSheets)) {
      if (rows.length < 2) continue;

      let valueCol = 1;
      let costCol = 2;

      // Inspect header row if strings present
      const headerRow = rows.find((r) => r.filter((c) => typeof c === 'string').length >= 2);
      if (headerRow) {
        headerRow.forEach((cell, cIdx) => {
          if (typeof cell !== 'string') return;
          const h = normalizeVi(cell);
          if (h.includes('npv') || h.includes('profit') || h.includes('value') || h.includes('loi nhuan') || h.includes('benefit')) {
            valueCol = cIdx;
          } else if (
            h.includes('cost') ||
            h.includes('cap') ||
            h.includes('weight') ||
            h.includes('chi phi') ||
            h.includes('von') ||
            h.includes('pages') ||
            h.includes('year 1')
          ) {
            costCol = cIdx;
          }
        });
      }

      const parsedItems: ItemRow[] = [];
      for (const r of rows) {
        if (!r || r.length < 2) continue;
        const firstStr = typeof r[0] === 'string' ? normalizeVi(r[0]) : '';
        if (
          firstStr.includes('limit') ||
          firstStr.includes('available') ||
          firstStr.includes('budget') ||
          firstStr.includes('ngan sach') ||
          firstStr.includes('gioi han')
        ) {
          const bCand = r[costCol] ?? r.find((c): c is number => typeof c === 'number' && c > 0);
          if (typeof bCand === 'number' && budget === null) budget = bCand;
          continue;
        }

        // Support either [Name, Value, Cost] or [Value, Cost]
        if (typeof r[valueCol] === 'number' && typeof r[costCol] === 'number' && valueCol !== costCol) {
          const v = r[valueCol] as number;
          const c = r[costCol] as number;
          if (v > 0 && c >= 0) {
            const label =
              r[0] !== null && r[0] !== undefined && valueCol !== 0
                ? String(r[0])
                : `Dự án ${parsedItems.length + 1}`;
            parsedItems.push({ name: label, value: v, cost: c });
          }
        } else {
          const nums = r.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
          if (nums.length >= 2 && typeof r[0] === 'string') {
            parsedItems.push({ name: r[0], value: nums[0], cost: nums[1] });
          }
        }
      }

      if (parsedItems.length >= 2) {
        items = parsedItems;
        break;
      }
    }
  }

  // 2. Or parse inline pairs from query e.g. "(14, 12), (17, 6), (25, 20)" when knapsack/project intent exists
  if (items.length === 0) {
    const knapIntent = ['du an', 'ngan sach', 'knapsack', 'ba lo', 'chon du an', 'npv', 'budget'].some((k) =>
      norm.includes(k)
    );
    if (knapIntent) {
      const pairMatches = [...rawQuery.matchAll(/\(\s*(\d+(?:\.\d+)?)\s*[,;-]\s*(\d+(?:\.\d+)?)\s*\)/g)];
      if (pairMatches.length >= 2) {
        items = pairMatches.map((m, i) => ({
          name: `Dự án ${i + 1}`,
          value: Number(m[1]),
          cost: Number(m[2]),
        }));
      }
    }
  }

  if (items.length < 2) return null;
  if (budget === null || !(budget > 0)) {
    const totalCost = items.reduce((s, it) => s + it.cost, 0);
    budget = Math.round(totalCost * 0.5);
  }

  const variables: MILPVariable[] = items.map((_, i) => ({
    name: `x_${i + 1}`,
    coef: items[i].value,
    type: 'binary',
  }));
  const costCoefs: Record<string, number> = {};
  items.forEach((it, i) => {
    costCoefs[`x_${i + 1}`] = it.cost;
  });

  const constraints: MILPConstraint[] = [
    { name: 'Giới hạn ngân sách / nguồn lực', coefs: costCoefs, sense: '<=', rhs: budget },
  ];

  const milpSol = solveMILP({ sense: 'max', variables, constraints });
  const checks = buildConstraintChecks(constraints, milpSol.values);

  let usedCost = 0;
  const varResults: VariableResult[] = items.map((it, i) => {
    const chosen = Math.round(milpSol.values[`x_${i + 1}`] ?? 0);
    if (chosen === 1) usedCost += it.cost;
    return {
      name: it.name,
      value: chosen,
      formatted: chosen === 1 ? `Chọn (NPV=${it.value}, Vốn=${it.cost})` : `Không chọn`,
      group: chosen === 1 ? 'Được chọn' : 'Loại',
    };
  });

  const selectedNames = items
    .filter((_, i) => Math.round(milpSol.values[`x_${i + 1}`] ?? 0) === 1)
    .map((it) => it.name);

  const solution: SolutionResult = {
    status: milpSol.status === 'optimal' ? 'optimal' : 'infeasible',
    objectiveValue: milpSol.objective,
    objectiveLabel: 'Tổng giá trị / NPV tối đa',
    formattedObjective: fmtNum(milpSol.objective, 2),
    variables: varResults,
    constraintChecks: checks,
    explanationVi: [
      `Đã trích xuất ${items.length} danh mục/dự án và giải Quy hoạch nhị phân (0-1 Knapsack MILP) với ngân sách <= ${budget}.`,
      `Chọn ${selectedNames.length}/${items.length} dự án (${selectedNames.join(', ')}) đạt tổng giá trị tối đa ${fmtNum(milpSol.objective, 2)}, sử dụng ${fmtNum(usedCost, 2)}/${fmtNum(budget, 2)} ngân sách.`,
    ],
    explanationEn: [
      `Solved ${items.length}-item Binary Knapsack (Budget <= ${budget}): Optimal Value = ${fmtNum(milpSol.objective, 2)}.`,
    ],
  };

  const endRow = 5 + items.length;
  const guide: ExcelGuide = {
    targetCell: `$C$${endRow + 2}`,
    objective: 'Max',
    changingCells: `$B$6:$B$${endRow}`,
    constraints: [`$B$6:$B$${endRow} = binary`, `$D$${endRow + 2} <= ${budget}`],
    keyFormulas: [
      `C${endRow + 2} = SUMPRODUCT(B6:B${endRow}, C6:C${endRow})  (Tổng NPV / Lợi ích)`,
      `D${endRow + 2} = SUMPRODUCT(B6:B${endRow}, D6:D${endRow})  (Tổng vốn sử dụng)`,
    ],
    solverMethod: 'Simplex LP',
  };

  const messageVi = [
    `## ✅ Giải bài toán Lựa chọn Dự án / Ngân sách Vốn Nhị phân (${items.length} mục)`,
    `- **Ngân sách / Giới hạn nguồn lực:** \`<= ${fmtNum(budget, 2)}\``,
    `- **Số lượng dự án phân tích:** \`${items.length}\``,
    '',
    `### 🏆 Tổng giá trị (NPV) tối đa: **${fmtNum(milpSol.objective, 2)}**`,
    `- **Vốn sử dụng:** \`${fmtNum(usedCost, 2)} / ${fmtNum(budget, 2)}\` (Dư: \`${fmtNum(budget - usedCost, 2)}\`)`,
    `- **Danh sách được chọn (${selectedNames.length}):** ${selectedNames.length > 0 ? selectedNames.map((n) => `**${n}**`).join(', ') : '*(Không có)*'}`,
    '',
    formatExcelGuideMarkdown(guide),
  ].join('\n');

  return { solution, guide, messageVi };
}

// ==================== MAIN LOCAL AGENT ENTRYPOINT ====================
export function runLocalAgentQuery(
  query: string,
  allProblems: ProblemSpec[],
  uploadedSheets?: Record<string, Array<Array<string | number | null>>>
): AgentReply {
  const trimmed = query.trim();
  const norm = normalizeVi(trimmed);
  const hasUploadedSheets = Boolean(uploadedSheets && Object.keys(uploadedSheets).length > 0);

  // 1. If user uploaded an Excel sheet without naming a specific textbook problem ID, try solving sheet directly first
  const explicitMatch = matchExplicitChapterProblem(norm, allProblems);
  if (hasUploadedSheets && !explicitMatch) {
    const wfSheet = trySolveCustomWorkforce(trimmed, norm, uploadedSheets);
    if (wfSheet) {
      return {
        kind: 'problem',
        messageVi: wfSheet.messageVi,
        customSolution: wfSheet.solution,
        customExcelGuide: wfSheet.guide,
        suggestedProblemIds: allProblems.filter((p) => p.chapter === 68).slice(0, 3).map((p) => p.id),
      };
    }
    const knapSheet = trySolveCustomKnapsack(trimmed, norm, uploadedSheets);
    if (knapSheet) {
      return {
        kind: 'problem',
        messageVi: knapSheet.messageVi,
        customSolution: knapSheet.solution,
        customExcelGuide: knapSheet.guide,
        suggestedProblemIds: allProblems.filter((p) => p.chapter === 70).slice(0, 3).map((p) => p.id),
      };
    }
  }

  // 2. Batch chapter requests ("giai tat ca bai chapeter 70 va ket hop vao 1 file", "all chapters 68-71", etc.)
  const batchReply = trySolveBatchChapters(norm, allProblems);
  if (batchReply) {
    return batchReply;
  }

  // 3. Explicit chapter/problem reference (e.g. "chương 68 bài 5", "Ex 71.2", "ch70-p3")
  if (explicitMatch) {
    const { tables, scalars } = getDefaultInputs(explicitMatch);
    const sol = explicitMatch.solve(tables, scalars);
    const siblings = allProblems
      .filter((p) => p.chapter === explicitMatch.chapter && p.id !== explicitMatch.id)
      .slice(0, 4)
      .map((p) => p.id);
    return {
      kind: 'problem',
      matchedProblemId: explicitMatch.id,
      customSolution: sol,
      customExcelGuide: explicitMatch.excelGuide,
      suggestedProblemIds: siblings,
      messageVi: formatMatchedProblemReply(explicitMatch, sol),
    };
  }

  // 4. Casual chat / greeting / identity guard (never falsely snap to a textbook problem!)
  const casualReply = tryHandleCasualChat(norm, hasUploadedSheets);
  if (casualReply) {
    return casualReply;
  }

  // 5. Check custom Coin Change (handles both 92 cents -> ch70-p6 AND custom e.g. 87 xu!)
  const coinReply = trySolveCustomCoinChange(norm, allProblems);
  if (coinReply) {
    return { ...coinReply, kind: 'problem' };
  }

  // 6. Check Custom 7-Day Workforce Scheduling when user gives 7 daily demand numbers
  const customWf = trySolveCustomWorkforce(trimmed, norm, uploadedSheets);
  if (customWf) {
    return {
      kind: 'problem',
      messageVi: customWf.messageVi,
      customSolution: customWf.solution,
      customExcelGuide: customWf.guide,
      suggestedProblemIds: allProblems.filter((p) => p.chapter === 68).slice(0, 3).map((p) => p.id),
    };
  }

  // 7. Check Custom Knapsack with inline pairs e.g. "(14,12), (17,6)"
  const customKnap = trySolveCustomKnapsack(trimmed, norm, uploadedSheets);
  if (customKnap) {
    return {
      kind: 'problem',
      messageVi: customKnap.messageVi,
      customSolution: customKnap.solution,
      customExcelGuide: customKnap.guide,
      suggestedProblemIds: allProblems.filter((p) => p.chapter === 70).slice(0, 3).map((p) => p.id),
    };
  }

  // 8. Score textbook problems by semantic keywords with strict confidence gating
  const scored = scoreProblemsByKeywords(norm, allProblems);

  // Check Custom Loan BEFORE keyword matches, so custom loan queries like "vay 200,000 lãi suất 7.5% trong 36 tháng" solve dynamically!
  const customLoan = trySolveCustomLoan(trimmed, norm);
  const textbookLoanIds = [
    'finmathsolver',
    'pmt by solver',
    '1,037',
    '1037',
    'balloon',
    'vay mua xe',
    'car loan',
    'tang 50',
    'increasing $50',
    'increasing 50',
    'tang 500',
    'gap doi',
    'step-up',
    'step up',
    '7, 13, 19',
  ];
  const hasTextbookLoanId = textbookLoanIds.some((k) => norm.includes(k));
  const isEx71_1Exact =
    customLoan !== null &&
    customLoan.principal === 10000 &&
    customLoan.annualRatePct === 8 &&
    customLoan.months === 10;
  if (customLoan && !hasTextbookLoanId && !isEx71_1Exact) {
    return {
      kind: 'problem',
      messageVi: customLoan.messageVi,
      customSolution: customLoan.solution,
      customExcelGuide: customLoan.guide,
      suggestedProblemIds: allProblems.filter((p) => p.chapter === 71).slice(0, 3).map((p) => p.id),
    };
  }

  const topMatch = scored[0];
  const secondScore = scored[1]?.score ?? 0;
  const highConfidenceMatch =
    topMatch !== undefined &&
    (topMatch.strongHit ||
      (topMatch.domainTokenHits >= 2 &&
        topMatch.score >= 8 &&
        (scored.length === 1 || topMatch.score >= secondScore + 2 || topMatch.score >= 12)));

  if (highConfidenceMatch) {
    const best = topMatch.problem;
    const { tables, scalars } = getDefaultInputs(best);
    const sol = best.solve(tables, scalars);
    const suggestions = scored.slice(1, 5).map((s) => s.problem.id);
    return {
      kind: 'problem',
      matchedProblemId: best.id,
      customSolution: sol,
      customExcelGuide: best.excelGuide,
      suggestedProblemIds:
        suggestions.length > 0
          ? suggestions
          : allProblems.filter((p) => p.chapter === best.chapter && p.id !== best.id).slice(0, 3).map((p) => p.id),
      messageVi: formatMatchedProblemReply(best, sol),
    };
  }

  if (customLoan) {
    return {
      kind: 'problem',
      messageVi: customLoan.messageVi,
      customSolution: customLoan.solution,
      customExcelGuide: customLoan.guide,
      suggestedProblemIds: allProblems.filter((p) => p.chapter === 71).slice(0, 3).map((p) => p.id),
    };
  }

  // 9. Smart distinction between non-problem chat vs out-of-database optimization problem
  if (!hasUploadedSheets && !looksLikeOptimizationProblem(norm)) {
    return {
      kind: 'chat',
      messageVi: [
        'Tin nhắn của bạn chưa giống một đề bài toán tối ưu cụ thể (LP/MILP) nên tôi **không tự ép** sang bài mẫu nào trong sách.',
        '',
        'Nếu bạn muốn tôi giải bài, hãy thử một trong các cách sau:',
        '- **Giải cả chương vào 1 file Excel:** `"Giải tất cả bài chapter 70 và kết hợp vào 1 file"`',
        '- **Tìm bài cụ thể:** `"Chương 68 bài 5"`, `"SEND + MORE = MONEY"`, `"Pine Valley"`',
        '- **Nhập đề toán có số liệu:** Ví dụ `"Vay 250,000 lãi suất 7.2% trong 60 tháng"` hoặc đính kèm file `.xlsx` / ảnh chụp đề bài.',
      ].join('\n'),
    };
  }

  // 10. Real optimization prompt outside the 39 textbook models (triggers LLM in auto mode or prompts user to set up LLM / Manual Table)
  const defaultSuggestions = allProblems.slice(0, 6).map((p) => p.id);
  const messageVi = [
    '## 🤖 Trợ lý AI Tối ưu hóa Nội bộ (Zero-Token MILP Engine)',
    'Tôi giải trực tiếp các bài toán **Quy hoạch Tuyến tính, Nguyên & Nhị phân (Chương 68–71)** ngay trên trình duyệt mà **không tốn bất kỳ API token nào**.',
    '',
    '### 💡 Bạn có thể hỏi ngay bằng Tiếng Việt hoặc Tiếng Anh:',
    '- **Giải trọn bộ cả chương → 1 file Excel:**',
    '  - `"Giải tất cả bài chapter 70 và kết hợp vào 1 file"`',
    '- **Tra cứu & giải bài tập sách giáo khoa:**',
    '  - `"Chương 68 bài 5"`, `"Pine Valley Credit Union"`, `"Vận tải California"`, `"SEND + MORE = MONEY"`',
    '- **Tự tạo bài toán mới với số liệu bất kỳ:**',
    '  - `"Lập lịch nhân viên 7 ngày với nhu cầu: 15, 13, 15, 17, 9, 10, 16"`',
    '  - `"Vay 250,000 lãi suất 7.2% trong 60 tháng"`',
    '  - `"Đổi 87 xu ít đồng nhất"` hoặc `"Ngân sách 50, dự án: (14, 12), (17, 6), (25, 20), (30, 28)"`',
  ].join('\n');

  return {
    kind: 'fallback',
    messageVi,
    suggestedProblemIds: defaultSuggestions,
  };
}
