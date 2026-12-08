export type ChapterNumber = 68 | 69 | 70 | 71;
export type ProblemCategory = 'workforce' | 'transportation' | 'capital_budgeting' | 'financial_planning';

export interface TableInput {
  key: string;
  label: string;
  rowLabels: string[];
  colLabels: string[];
  values: number[][];
  editable?: boolean;
}

export interface ScalarInput {
  key: string;
  label: string;
  value: number;
  unit?: string;
  step?: number;
}

export interface ExcelGuide {
  targetCell: string;
  objective: 'Min' | 'Max' | 'ValueOf';
  targetValue?: number;
  changingCells: string;
  constraints: string[];
  keyFormulas: string[];
  solverMethod: string;
}

export interface VariableResult {
  name: string;
  value: number;
  formatted: string;
  group?: string;
}

export interface ConstraintCheck {
  name: string;
  lhs: number;
  sense: '<=' | '>=' | '=';
  rhs: number;
  slack: number;
  satisfied: boolean;
}

export interface SolutionResult {
  status: 'optimal' | 'feasible' | 'infeasible' | 'info';
  objectiveValue: number | null;
  objectiveLabel: string;
  formattedObjective: string;
  variables: VariableResult[];
  matrixResult?: {
    title: string;
    rowLabels: string[];
    colLabels: string[];
    values: number[][];
  };
  scheduleTable?: {
    title: string;
    headers: string[];
    rows: Array<Array<string | number>>;
  };
  constraintChecks: ConstraintCheck[];
  explanationVi: string[];
  explanationEn: string[];
}

export interface ProblemSpec {
  id: string;
  chapter: ChapterNumber;
  code: string;
  titleVi: string;
  titleEn: string;
  category: ProblemCategory;
  summaryVi: string;
  summaryEn: string;
  dataNoteVi?: string;
  tables: TableInput[];
  scalars: ScalarInput[];
  excelGuide: ExcelGuide;
  solve: (tables: Record<string, number[][]>, scalars: Record<string, number>) => SolutionResult;
}
