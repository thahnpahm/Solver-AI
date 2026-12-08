/**
 * Generates ready-to-submit Excel (.xlsx) solution workbooks for ALL problems
 * in Chapters 68, 69, 70, and 71 into `excel_solutions/`:
 *   - `excel_solutions/Winston_Ch68_71_Solutions.xlsx` (Master workbook with Summary + every problem sheet)
 *   - `excel_solutions/Chapter_68_Workforce_Solutions.xlsx`
 *   - `excel_solutions/Chapter_69_Transportation_Solutions.xlsx`
 *   - `excel_solutions/Chapter_70_Capital_Budgeting_Solutions.xlsx`
 *   - `excel_solutions/Chapter_71_Financial_Planning_Solutions.xlsx`
 *
 * Uses `xlsx` + `buildProblemWorkbook` when `node_modules/xlsx` is present, and includes
 * a built-in standards-compliant OOXML (.xlsx ZIP) writer fallback with live Excel formulas
 * (`SUM`, slack checks) so it works even in zero-dependency environments.
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT_DIR, 'excel_solutions');

// Allow extensionless TypeScript relative imports (e.g. '../types', '../engine/milpSolver') in Node v24
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      !path.extname(specifier) &&
      context.parentURL
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      for (const ext of ['.ts', '.tsx', '.js', '.mjs']) {
        const candidate = path.resolve(parentDir, specifier + ext);
        if (fs.existsSync(candidate)) {
          return nextResolve(pathToFileURL(candidate).href, context);
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

// Minimal standards-compliant OOXML .xlsx generator fallback (when node_modules/xlsx is unavailable)
function xmlEscape(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
}

function colLetter(colIdx0) {
  let n = colIdx0 + 1;
  let str = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    str = String.fromCharCode(65 + rem) + str;
    n = Math.floor((n - 1) / 26);
  }
  return str;
}

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (~c) >>> 0;
}

function createZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawBuf = Buffer.isBuffer(entry.data)
      ? entry.data
      : Buffer.from(entry.data, 'utf8');
    const compressed = zlib.deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    const localHeader = Buffer.alloc(30 + nameBuf.length);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);
    nameBuf.copy(localHeader, 30);

    const centralHeader = Buffer.alloc(46 + nameBuf.length);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    nameBuf.copy(centralHeader, 46);

    localParts.push(localHeader, compressed);
    centralParts.push(centralHeader);
    offset += localHeader.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function writeFallbackXlsx(filePath, sheetsData) {
  const entries = [];
  entries.push({
    name: '[Content_Types].xml',
    data:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
      sheetsData
        .map(
          (_, i) =>
            `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
        )
        .join('') +
      `</Types>`,
  });

  entries.push({
    name: '_rels/.rels',
    data:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
      `</Relationships>`,
  });

  entries.push({
    name: 'xl/workbook.xml',
    data:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      `<sheets>` +
      sheetsData
        .map(
          (s, i) =>
            `<sheet name="${xmlEscape(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`
        )
        .join('') +
      `</sheets></workbook>`,
  });

  entries.push({
    name: 'xl/_rels/workbook.xml.rels',
    data:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      sheetsData
        .map(
          (_, i) =>
            `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
        )
        .join('') +
      `</Relationships>`,
  });

  sheetsData.forEach((s, idx) => {
    const rowXml = s.rows
      .map((row, rIdx) => {
        if (!row || row.length === 0) return `<row r="${rIdx + 1}"/>`;
        const cellsXml = row
          .map((cell, cIdx) => {
            if (cell === null || cell === undefined || cell === '') return '';
            const ref = `${colLetter(cIdx)}${rIdx + 1}`;
            if (typeof cell === 'object' && cell !== null && 'f' in cell) {
              return `<c r="${ref}"><f>${xmlEscape(cell.f)}</f><v>${Number(cell.v) || 0}</v></c>`;
            }
            if (typeof cell === 'number' && Number.isFinite(cell)) {
              return `<c r="${ref}"><v>${cell}</v></c>`;
            }
            return `<c r="${ref}" t="inlineStr"><is><t>${xmlEscape(cell)}</t></is></c>`;
          })
          .join('');
        return `<row r="${rIdx + 1}">${cellsXml}</row>`;
      })
      .join('');

    entries.push({
      name: `xl/worksheets/sheet${idx + 1}.xml`,
      data:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
        `<sheetData>${rowXml}</sheetData></worksheet>`,
    });
  });

  fs.writeFileSync(filePath, createZipBuffer(entries));
}

function buildFallbackRows(prob, tables, scalars, sol) {
  const rows = [
    [`${prob.code} — ${prob.titleVi}`],
    [`English Title: ${prob.titleEn}`, `Chapter ${prob.chapter}`],
    ['Mô tả:', prob.summaryVi],
    [],
    ['=== KẾT QUẢ TỐI ƯU (OPTIMAL SOLUTION) ==='],
    ['Trạng thái', sol.status.toUpperCase()],
    [sol.objectiveLabel, sol.objectiveValue ?? sol.formattedObjective, sol.formattedObjective],
    [],
    ['=== HƯỚNG DẪN EXCEL SOLVER ==='],
    ['Target Cell', prob.excelGuide.targetCell],
    [
      'Objective',
      prob.excelGuide.objective === 'ValueOf'
        ? `Value Of: ${prob.excelGuide.targetValue ?? ''}`
        : prob.excelGuide.objective,
    ],
    ['Changing Cells', prob.excelGuide.changingCells],
    ['Solving Method', prob.excelGuide.solverMethod],
    ...prob.excelGuide.constraints.map((c) => ['Constraint', c]),
    ...prob.excelGuide.keyFormulas.map((f) => ['Formula', f]),
    [],
  ];

  if (prob.scalars.length > 0) {
    rows.push(['=== THAM SỐ ĐẦU VÀO ===']);
    rows.push(['Key', 'Label', 'Value', 'Unit']);
    for (const sc of prob.scalars) {
      rows.push([sc.key, sc.label, scalars[sc.key] ?? sc.value, sc.unit ?? '']);
    }
    rows.push([]);
  }

  for (const tbl of prob.tables) {
    rows.push([`Bảng: ${tbl.label}`]);
    rows.push(['Hàng \\ Cột', ...tbl.colLabels]);
    const mat = tables[tbl.key] ?? tbl.values;
    mat.forEach((r, ri) => {
      rows.push([tbl.rowLabels[ri] ?? `R${ri + 1}`, ...r]);
    });
    rows.push([]);
  }

  if (sol.variables.length > 0) {
    rows.push(['=== BIẾN QUYẾT ĐỊNH TỐI ƯU ===']);
    rows.push(['Biến', 'Giá trị tối ưu', 'Định dạng']);
    const startRow1 = rows.length + 1;
    for (const v of sol.variables) {
      rows.push([v.name, v.value, v.formatted]);
    }
    const endRow1 = rows.length;
    const sumVal = sol.variables.reduce((acc, v) => acc + v.value, 0);
    rows.push([
      'Tổng các biến (SUM Formula)',
      { f: `SUM(B${startRow1}:B${endRow1})`, v: sumVal },
    ]);
    rows.push([]);
  }

  if (sol.constraintChecks.length > 0) {
    rows.push(['=== KIỂM CHỨNG RÀNG BUỘC & SLACK ===']);
    rows.push(['Ràng buộc', 'LHS', 'Dấu', 'RHS', 'Slack (Formula)', 'Trạng thái']);
    for (const ck of sol.constraintChecks) {
      const r1 = rows.length + 1;
      const slackFormula =
        ck.sense === '<='
          ? `D${r1}-B${r1}`
          : ck.sense === '>='
          ? `B${r1}-D${r1}`
          : `ABS(B${r1}-D${r1})`;
      rows.push([
        ck.name,
        ck.lhs,
        ck.sense,
        ck.rhs,
        { f: slackFormula, v: ck.slack },
        ck.satisfied ? 'ĐẠT' : 'VI PHẠM',
      ]);
    }
  }

  return rows;
}

async function main() {
  const { CHAPTER_68_PROBLEMS } = await import('../src/chapters/chapter68.ts');
  const { CHAPTER_69_PROBLEMS } = await import('../src/chapters/chapter69.ts');
  const { CHAPTER_70_PROBLEMS } = await import('../src/chapters/chapter70.ts');
  const { CHAPTER_71_PROBLEMS } = await import('../src/chapters/chapter71.ts');

  const chapters = [
    { num: 68, file: 'Chapter_68_Workforce_Solutions.xlsx', problems: CHAPTER_68_PROBLEMS },
    { num: 69, file: 'Chapter_69_Transportation_Solutions.xlsx', problems: CHAPTER_69_PROBLEMS },
    { num: 70, file: 'Chapter_70_Capital_Budgeting_Solutions.xlsx', problems: CHAPTER_70_PROBLEMS },
    { num: 71, file: 'Chapter_71_Financial_Planning_Solutions.xlsx', problems: CHAPTER_71_PROBLEMS },
  ];

  const allProblems = chapters.flatMap((c) => c.problems);
  fs.mkdirSync(OUT_DIR, { recursive: true });

  // Solve all problems with default textbook inputs
  const solvedList = allProblems.map((prob) => {
    const tMap = {};
    for (const t of prob.tables) tMap[t.key] = t.values.map((r) => [...r]);
    const sMap = {};
    for (const s of prob.scalars) sMap[s.key] = s.value;
    const solution = prob.solve(tMap, sMap);
    return { prob, tMap, sMap, solution };
  });

  let xlsxModule = null;
  let excelHelper = null;
  try {
    const mod = await import('xlsx');
    xlsxModule = mod.default ?? mod;
    excelHelper = await import('../src/engine/excelExport.ts');
  } catch {
    xlsxModule = null;
  }

  const masterPath = path.join(OUT_DIR, 'Winston_Ch68_71_Solutions.xlsx');

  const summaryRows = [
    ['TỔNG HỢP LỜI GIẢI TỐI ƯU CHƯƠNG 68, 69, 70, 71 — WINSTON 7TH EDITION'],
    ['Engine: 100% Local MILP Solver (Two-Phase Simplex + Branch-and-Bound) • 0 API Token'],
    [],
    [
      'Mã bài',
      'Chương',
      'Tên bài toán (Tiếng Việt)',
      'Trạng thái',
      'Hàm mục tiêu',
      'Giá trị tối ưu',
      'Target Cell',
      'Changing Cells',
      'Phương pháp Excel Solver',
    ],
    ...solvedList.map(({ prob, solution }) => [
      prob.code,
      `Ch.${prob.chapter}`,
      prob.titleVi,
      solution.status.toUpperCase(),
      solution.objectiveLabel,
      solution.formattedObjective,
      prob.excelGuide.targetCell,
      prob.excelGuide.changingCells,
      prob.excelGuide.solverMethod,
    ]),
  ];

  if (xlsxModule && excelHelper) {
    const masterWb = xlsxModule.utils.book_new();
    const summaryWs = xlsxModule.utils.aoa_to_sheet(summaryRows);
    summaryWs['!cols'] = [
      { wch: 12 },
      { wch: 9 },
      { wch: 44 },
      { wch: 12 },
      { wch: 28 },
      { wch: 20 },
      { wch: 14 },
      { wch: 18 },
      { wch: 18 },
    ];
    xlsxModule.utils.book_append_sheet(masterWb, summaryWs, 'Tong_Hop_Ch68_71');

    const used = new Set(['Tong_Hop_Ch68_71']);
    for (const item of solvedList) {
      let sName = item.prob.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 31);
      if (used.has(sName)) sName = `${sName.slice(0, 28)}_${used.size}`;
      used.add(sName);
      const singleWb = excelHelper.buildProblemWorkbook(
        item.prob,
        item.tMap,
        item.sMap,
        item.solution
      );
      xlsxModule.utils.book_append_sheet(masterWb, singleWb.Sheets[singleWb.SheetNames[0]], sName);
    }
    xlsxModule.writeFile(masterWb, masterPath);

    for (const ch of chapters) {
      const chWb = xlsxModule.utils.book_new();
      const chItems = solvedList.filter((x) => x.prob.chapter === ch.num);
      for (const item of chItems) {
        const singleWb = excelHelper.buildProblemWorkbook(
          item.prob,
          item.tMap,
          item.sMap,
          item.solution
        );
        const sName = item.prob.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 31);
        xlsxModule.utils.book_append_sheet(chWb, singleWb.Sheets[singleWb.SheetNames[0]], sName);
      }
      xlsxModule.writeFile(chWb, path.join(OUT_DIR, ch.file));
    }
  } else {
    const sheets = [
      { name: 'Tong_Hop_Ch68_71', rows: summaryRows },
      ...solvedList.map((item) => ({
        name: item.prob.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 31),
        rows: buildFallbackRows(item.prob, item.tMap, item.sMap, item.solution),
      })),
    ];
    writeFallbackXlsx(masterPath, sheets);

    for (const ch of chapters) {
      const chItems = solvedList.filter((x) => x.prob.chapter === ch.num);
      writeFallbackXlsx(
        path.join(OUT_DIR, ch.file),
        chItems.map((item) => ({
          name: item.prob.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 31),
          rows: buildFallbackRows(item.prob, item.tMap, item.sMap, item.solution),
        }))
      );
    }
  }

  console.log(
    `Generated ${solvedList.length} solved models into ${masterPath} (+ 4 chapter workbooks).`
  );
}

main().catch((err) => {
  console.error('Failed to generate Excel solutions:', err);
  process.exit(1);
});
