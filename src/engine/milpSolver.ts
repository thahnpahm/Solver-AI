import type { ConstraintCheck } from '../types';

export type VarType = 'continuous' | 'integer' | 'binary';

export interface MILPVariable {
  name: string;
  coef: number;
  lb?: number;
  ub?: number;
  type?: VarType;
}

export interface MILPConstraint {
  name: string;
  coefs: Record<string, number>;
  sense: '<=' | '>=' | '=';
  rhs: number;
}

export interface MILPModel {
  sense: 'min' | 'max';
  variables: MILPVariable[];
  constraints: MILPConstraint[];
}

export interface MILPSolution {
  status: 'optimal' | 'infeasible' | 'unbounded';
  objective: number;
  values: Record<string, number>;
}

interface InternalConstraint {
  indices: Int32Array;
  coefs: Float64Array;
  sense: 0 | 1 | 2; // 0: <=, 1: >=, 2: =
  rhs: number;
}

interface LPResult {
  status: 'optimal' | 'infeasible' | 'unbounded';
  objective: number;
  values: Float64Array;
}

const EPS_PIVOT = 1e-10;
const EPS_RC = 1e-9;
const EPS_FEAS = 1e-7;
const EPS_INT = 1e-6;
const MAX_SIMPLEX_ITERS = 25000;
const MAX_BB_NODES = 150000;

function pow2Scale(val: number): number {
  if (!(val > 0) || !Number.isFinite(val)) return 1;
  const exp = Math.max(-30, Math.min(30, Math.round(Math.log2(val))));
  return Math.pow(2, exp);
}

/**
 * Tightens variable bounds on a single <= constraint: sum_k a_k * x_k <= rhs.
 * Returns false if provably infeasible, otherwise mutates lb/ub and sets changed flag.
 */
function propagateLeq(
  indices: Int32Array,
  coefs: Float64Array,
  sign: 1 | -1,
  rhsVal: number,
  lb: Float64Array,
  ub: Float64Array,
  isInt: Uint8Array
): { feasible: boolean; changed: boolean } {
  const len = indices.length;
  let finiteMinSum = 0;
  let negInfCount = 0;
  let negInfPos = -1;

  for (let p = 0; p < len; p++) {
    const j = indices[p];
    const a = sign * coefs[p];
    if (a === 0) continue;
    const minTerm = a > 0 ? a * lb[j] : a * ub[j];
    if (minTerm === -Infinity) {
      negInfCount++;
      negInfPos = p;
      if (negInfCount > 1) {
        return { feasible: true, changed: false };
      }
    } else {
      finiteMinSum += minTerm;
    }
  }

  let changed = false;

  if (negInfCount === 1) {
    const p = negInfPos;
    const j = indices[p];
    const a = sign * coefs[p];
    const maxAllowedTerm = rhsVal - finiteMinSum;
    if (a > 0) {
      let newUb = maxAllowedTerm / a;
      if (isInt[j]) newUb = Math.floor(newUb + 1e-8);
      if (newUb < ub[j] - 1e-11) {
        ub[j] = newUb;
        changed = true;
        if (lb[j] > ub[j] + 1e-8) return { feasible: false, changed: true };
      }
    } else {
      let newLb = maxAllowedTerm / a;
      if (isInt[j]) newLb = Math.ceil(newLb - 1e-8);
      if (newLb > lb[j] + 1e-11) {
        lb[j] = newLb;
        changed = true;
        if (lb[j] > ub[j] + 1e-8) return { feasible: false, changed: true };
      }
    }
    return { feasible: true, changed };
  }

  // All minimum contributions are finite
  const scaleTol = EPS_FEAS * Math.max(1, Math.abs(rhsVal), Math.abs(finiteMinSum));
  if (finiteMinSum > rhsVal + scaleTol) {
    return { feasible: false, changed: false };
  }

  const slack = Math.max(0, rhsVal - finiteMinSum);
  for (let p = 0; p < len; p++) {
    const j = indices[p];
    const a = sign * coefs[p];
    if (a === 0 || ub[j] - lb[j] <= 1e-12) continue;

    if (a > 0) {
      let newUb = lb[j] + slack / a;
      if (isInt[j]) newUb = Math.floor(newUb + 1e-8);
      if (newUb < ub[j] - 1e-11) {
        if (newUb < lb[j] - 1e-8) return { feasible: false, changed: true };
        ub[j] = Math.max(lb[j], newUb);
        changed = true;
      }
    } else {
      let newLb = ub[j] + slack / a; // a < 0 => ub[j] - slack / |a|
      if (isInt[j]) newLb = Math.ceil(newLb - 1e-8);
      if (newLb > lb[j] + 1e-11) {
        if (newLb > ub[j] + 1e-8) return { feasible: false, changed: true };
        lb[j] = Math.min(ub[j], newLb);
        changed = true;
      }
    }
  }

  return { feasible: true, changed };
}

/**
 * Feasibility-Based Bound Tightening (FBBT) loop.
 * Exact MIP domain propagation for <=, >=, and = constraints.
 */
function tightenBoundsFBBT(
  constraints: InternalConstraint[],
  lb: Float64Array,
  ub: Float64Array,
  isInt: Uint8Array,
  maxPasses: number
): boolean {
  const m = constraints.length;
  for (let pass = 0; pass < maxPasses; pass++) {
    let anyChanged = false;
    for (let i = 0; i < m; i++) {
      const c = constraints[i];
      if (c.sense === 0 || c.sense === 2) {
        const res = propagateLeq(c.indices, c.coefs, 1, c.rhs, lb, ub, isInt);
        if (!res.feasible) return false;
        if (res.changed) anyChanged = true;
      }
      if (c.sense === 1 || c.sense === 2) {
        const res = propagateLeq(c.indices, c.coefs, -1, -c.rhs, lb, ub, isInt);
        if (!res.feasible) return false;
        if (res.changed) anyChanged = true;
      }
    }
    if (!anyChanged) break;
  }
  return true;
}

/**
 * Core Two-Phase Simplex LP relaxation solver with power-of-2 row/column equilibration
 * and sparse-aware pivot elimination. Minimizes sum_j minCoef[j] * x_j over lb <= x <= ub.
 */
function solveLPRelaxation(
  nOrig: number,
  minCoef: Float64Array,
  constraints: InternalConstraint[],
  lb: Float64Array,
  ub: Float64Array
): LPResult {
  const xOut = new Float64Array(nOrig);
  for (let j = 0; j < nOrig; j++) {
    if (lb[j] > ub[j] + 1e-8) {
      return { status: 'infeasible', objective: NaN, values: xOut };
    }
  }

  // Map active (non-fixed) variables to structural LP columns >= 0
  // Free variables (lb = -Infinity) are split into y+ - y-
  const origToPosCol = new Int32Array(nOrig).fill(-1);
  const origToNegCol = new Int32Array(nOrig).fill(-1);
  const structUb: number[] = [];
  const structObj: number[] = [];
  let fixedObjSum = 0;

  for (let j = 0; j < nOrig; j++) {
    if (Number.isFinite(lb[j]) && Number.isFinite(ub[j]) && ub[j] - lb[j] <= 1e-12) {
      const fixedVal = 0.5 * (lb[j] + ub[j]);
      xOut[j] = fixedVal;
      fixedObjSum += minCoef[j] * fixedVal;
    } else if (Number.isFinite(lb[j])) {
      const col = structObj.length;
      origToPosCol[j] = col;
      structObj.push(minCoef[j]);
      structUb.push(Number.isFinite(ub[j]) ? ub[j] - lb[j] : Infinity);
      fixedObjSum += minCoef[j] * lb[j];
    } else if (Number.isFinite(ub[j])) {
      // -Infinity < x_j <= ub_j: substitute x_j = ub_j - y_j, y_j >= 0
      const col = structObj.length;
      origToNegCol[j] = col;
      structObj.push(-minCoef[j]);
      structUb.push(Infinity);
      fixedObjSum += minCoef[j] * ub[j];
    } else {
      // Free variable: x_j = y+ - y-
      const colPos = structObj.length;
      origToPosCol[j] = colPos;
      structObj.push(minCoef[j]);
      structUb.push(Infinity);

      const colNeg = structObj.length;
      origToNegCol[j] = colNeg;
      structObj.push(-minCoef[j]);
      structUb.push(Infinity);
    }
  }

  const nStruct = structObj.length;

  // If all variables are fixed, simply verify constraint satisfaction
  if (nStruct === 0) {
    for (let i = 0; i < constraints.length; i++) {
      const c = constraints[i];
      let lhs = 0;
      for (let p = 0; p < c.indices.length; p++) {
        lhs += c.coefs[p] * xOut[c.indices[p]];
      }
      const tol = EPS_FEAS * Math.max(1, Math.abs(c.rhs), Math.abs(lhs));
      if (c.sense === 0 && lhs > c.rhs + tol) {
        return { status: 'infeasible', objective: NaN, values: xOut };
      }
      if (c.sense === 1 && lhs < c.rhs - tol) {
        return { status: 'infeasible', objective: NaN, values: xOut };
      }
      if (c.sense === 2 && Math.abs(lhs - c.rhs) > tol) {
        return { status: 'infeasible', objective: NaN, values: xOut };
      }
    }
    return { status: 'optimal', objective: fixedObjSum, values: xOut };
  }

  // Build shifted active constraints
  const rowIndicesList: number[][] = [];
  const rowCoefsList: number[][] = [];
  const rowSenses: Array<0 | 1 | 2> = [];
  const rowRhs: number[] = [];

  const colMaxAbs = new Float64Array(nStruct);

  for (let i = 0; i < constraints.length; i++) {
    const c = constraints[i];
    let rhs = c.rhs;
    const rIdx: number[] = [];
    const rVal: number[] = [];

    for (let p = 0; p < c.indices.length; p++) {
      const j = c.indices[p];
      const a = c.coefs[p];
      if (a === 0) continue;

      const posCol = origToPosCol[j];
      const negCol = origToNegCol[j];

      if (posCol === -1 && negCol === -1) {
        // Fixed variable
        rhs -= a * xOut[j];
      } else if (posCol !== -1 && negCol === -1) {
        // Shifted x_j = lb_j + y
        rhs -= a * lb[j];
        rIdx.push(posCol);
        rVal.push(a);
        const absA = Math.abs(a);
        if (absA > colMaxAbs[posCol]) colMaxAbs[posCol] = absA;
      } else if (posCol === -1 && negCol !== -1) {
        // Shifted x_j = ub_j - y
        rhs -= a * ub[j];
        rIdx.push(negCol);
        rVal.push(-a);
        const absA = Math.abs(a);
        if (absA > colMaxAbs[negCol]) colMaxAbs[negCol] = absA;
      } else {
        // Free split x_j = y+ - y-
        rIdx.push(posCol);
        rVal.push(a);
        rIdx.push(negCol);
        rVal.push(-a);
        const absA = Math.abs(a);
        if (absA > colMaxAbs[posCol]) colMaxAbs[posCol] = absA;
        if (absA > colMaxAbs[negCol]) colMaxAbs[negCol] = absA;
      }
    }

    if (rIdx.length === 0) {
      const tol = EPS_FEAS * Math.max(1, Math.abs(c.rhs));
      if (c.sense === 0 && rhs < -tol) return { status: 'infeasible', objective: NaN, values: xOut };
      if (c.sense === 1 && rhs > tol) return { status: 'infeasible', objective: NaN, values: xOut };
      if (c.sense === 2 && Math.abs(rhs) > tol) return { status: 'infeasible', objective: NaN, values: xOut };
      continue;
    }

    rowIndicesList.push(rIdx);
    rowCoefsList.push(rVal);
    rowSenses.push(c.sense);
    rowRhs.push(rhs);
  }

  // Power-of-2 column scaling: y_col = colScale[col] * yScaled_col
  const colScale = new Float64Array(nStruct);
  for (let col = 0; col < nStruct; col++) {
    colScale[col] = colMaxAbs[col] > 0 ? 1.0 / pow2Scale(colMaxAbs[col]) : 1.0;
  }

  // Add finite upper-bound constraints: yScaled_col <= structUb[col] / colScale[col]
  for (let col = 0; col < nStruct; col++) {
    if (Number.isFinite(structUb[col])) {
      const scaledU = structUb[col] / colScale[col];
      if (scaledU < -1e-9) {
        return { status: 'infeasible', objective: NaN, values: xOut };
      }
      rowIndicesList.push([col]);
      rowCoefsList.push([1.0]); // Already scaled since (1/colScale) * colScale = 1
      rowSenses.push(0);
      rowRhs.push(Math.max(0, scaledU));
    }
  }

  const mBase = rowIndicesList.length;
  const numBaseConstraints = constraints.length; // Wait: track which rows were original vs upper-bound!
  // Wait: some original constraints with rIdx.length === 0 were skipped, so count how many non-UB rows exist:
  let numUbRows = 0;
  for (let col = 0; col < nStruct; col++) {
    if (Number.isFinite(structUb[col])) numUbRows++;
  }
  const firstUbRow = mBase - numUbRows;

  if (mBase === 0) {
    // Unconstrained on remaining y >= 0
    for (let col = 0; col < nStruct; col++) {
      if (structObj[col] * colScale[col] < -EPS_RC) {
        return { status: 'unbounded', objective: -Infinity, values: xOut };
      }
    }
    for (let j = 0; j < nOrig; j++) {
      if (origToPosCol[j] !== -1 && origToNegCol[j] === -1) xOut[j] = lb[j];
      else if (origToPosCol[j] === -1 && origToNegCol[j] !== -1) xOut[j] = ub[j];
      else if (origToPosCol[j] !== -1 && origToNegCol[j] !== -1) xOut[j] = 0;
    }
    return { status: 'optimal', objective: fixedObjSum, values: xOut };
  }

  // Apply column scaling to non-UB rows, then power-of-2 row scaling, and normalize RHS >= 0
  let numSlackSurplus = 0;
  let numArtificial = 0;

  for (let r = 0; r < mBase; r++) {
    const rIdx = rowIndicesList[r];
    const rVal = rowCoefsList[r];
    if (r < firstUbRow) {
      let maxRowAbs = 0;
      for (let p = 0; p < rIdx.length; p++) {
        const v = rVal[p] * colScale[rIdx[p]];
        rVal[p] = v;
        const av = Math.abs(v);
        if (av > maxRowAbs) maxRowAbs = av;
      }
      if (maxRowAbs > 0) {
        const invRowScale = 1.0 / pow2Scale(maxRowAbs);
        for (let p = 0; p < rVal.length; p++) rVal[p] *= invRowScale;
        rowRhs[r] *= invRowScale;
      }
    }

    if (rowRhs[r] < 0 && rowRhs[r] > -1e-12) {
      rowRhs[r] = 0;
    }

    if (rowRhs[r] < 0) {
      rowRhs[r] = -rowRhs[r];
      for (let p = 0; p < rVal.length; p++) rVal[p] = -rVal[p];
      if (rowSenses[r] === 0) rowSenses[r] = 1;
      else if (rowSenses[r] === 1) rowSenses[r] = 0;
    }

    if (rowSenses[r] === 0) {
      numSlackSurplus++;
    } else if (rowSenses[r] === 1) {
      numSlackSurplus++;
      numArtificial++;
    } else {
      numArtificial++;
    }
  }

  const slackStart = nStruct;
  const artStart = nStruct + numSlackSurplus;
  const totalVars = artStart + numArtificial;
  const rhsCol = totalVars;
  const rowWidth = totalVars + 1;

  // Allocate dense Float64Array rows for cache-friendly & sparse-aware elimination
  const T: Float64Array[] = new Array(mBase + 1);
  for (let r = 0; r <= mBase; r++) {
    T[r] = new Float64Array(rowWidth);
  }

  const basis = new Int32Array(mBase);
  let nextSlack = slackStart;
  let nextArt = artStart;

  for (let r = 0; r < mBase; r++) {
    const row = T[r];
    const rIdx = rowIndicesList[r];
    const rVal = rowCoefsList[r];
    for (let p = 0; p < rIdx.length; p++) {
      row[rIdx[p]] += rVal[p]; // += handles duplicate indices cleanly if any
    }
    row[rhsCol] = rowRhs[r];

    const s = rowSenses[r];
    if (s === 0) {
      const sCol = nextSlack++;
      row[sCol] = 1.0;
      basis[r] = sCol;
    } else if (s === 1) {
      const eCol = nextSlack++;
      const aCol = nextArt++;
      row[eCol] = -1.0;
      row[aCol] = 1.0;
      basis[r] = aCol;
    } else {
      const aCol = nextArt++;
      row[aCol] = 1.0;
      basis[r] = aCol;
    }
  }

  const nzColsBuf = new Int32Array(rowWidth);

  function pivot(pRow: number, pCol: number): void {
    const pivRow = T[pRow];
    const pivVal = pivRow[pCol];
    const invPiv = 1.0 / pivVal;

    let nzLen = 0;
    for (let c = 0; c < rowWidth; c++) {
      if (c === pCol) {
        pivRow[c] = 1.0;
        continue;
      }
      const v = pivRow[c] * invPiv;
      if (Math.abs(v) < 1e-15 && c !== rhsCol) {
        pivRow[c] = 0.0;
      } else {
        pivRow[c] = v;
        nzColsBuf[nzLen++] = c;
      }
    }
    if (pivRow[rhsCol] < 0 && pivRow[rhsCol] > -1e-12) {
      pivRow[rhsCol] = 0.0;
    }

    for (let r = 0; r <= mBase; r++) {
      if (r === pRow) continue;
      const row = T[r];
      const factor = row[pCol];
      if (factor === 0.0) continue;
      for (let idx = 0; idx < nzLen; idx++) {
        const c = nzColsBuf[idx];
        row[c] -= factor * pivRow[c];
      }
      row[pCol] = 0.0;
      if (r < mBase && row[rhsCol] < 0 && row[rhsCol] > -1e-12) {
        row[rhsCol] = 0.0;
      }
    }

    basis[pRow] = pCol;
  }

  function runSimplexPhase(colLimit: number): 'optimal' | 'unbounded' | 'iter_limit' {
    const rcRow = T[mBase];
    let degenStreak = 0;

    for (let iter = 0; iter < MAX_SIMPLEX_ITERS; iter++) {
      const useBland = degenStreak >= 30;
      let enterCol = -1;

      if (useBland) {
        for (let c = 0; c < colLimit; c++) {
          if (rcRow[c] < -EPS_RC) {
            enterCol = c;
            break;
          }
        }
      } else {
        let minRc = -EPS_RC;
        for (let c = 0; c < colLimit; c++) {
          if (rcRow[c] < minRc) {
            minRc = rcRow[c];
            enterCol = c;
          }
        }
      }

      if (enterCol === -1) {
        return 'optimal';
      }

      // Ratio test
      let leaveRow = -1;
      let minRatio = Infinity;
      let bestPiv = 0;

      if (useBland) {
        for (let r = 0; r < mBase; r++) {
          const a = T[r][enterCol];
          if (a > EPS_PIVOT) {
            const rhs = Math.max(0, T[r][rhsCol]);
            const ratio = rhs / a;
            if (ratio < minRatio - 1e-12) {
              minRatio = ratio;
              leaveRow = r;
            } else if (Math.abs(ratio - minRatio) <= 1e-12) {
              if (leaveRow === -1 || basis[r] < basis[leaveRow]) {
                leaveRow = r;
              }
            }
          }
        }
      } else {
        // Two-pass Harris-style ratio test for numerical stability
        let harrisMaxRatio = Infinity;
        for (let r = 0; r < mBase; r++) {
          const a = T[r][enterCol];
          if (a > EPS_PIVOT) {
            const rhs = Math.max(0, T[r][rhsCol]);
            const ratio = (rhs + 1e-11) / a;
            if (ratio < harrisMaxRatio) {
              harrisMaxRatio = ratio;
            }
          }
        }

        if (harrisMaxRatio === Infinity) {
          return 'unbounded';
        }

        for (let r = 0; r < mBase; r++) {
          const a = T[r][enterCol];
          if (a > EPS_PIVOT) {
            const rhs = Math.max(0, T[r][rhsCol]);
            const exactRatio = rhs / a;
            if (exactRatio <= harrisMaxRatio + 1e-14) {
              if (a > bestPiv) {
                bestPiv = a;
                minRatio = exactRatio;
                leaveRow = r;
              }
            }
          }
        }
      }

      if (leaveRow === -1) {
        return 'unbounded';
      }

      if (minRatio <= 1e-12) {
        degenStreak++;
      } else {
        degenStreak = 0;
      }

      pivot(leaveRow, enterCol);
    }

    return 'iter_limit';
  }

  // ==================== PHASE I ====================
  if (numArtificial > 0) {
    const rcRow = T[mBase];
    rcRow.fill(0);
    for (let c = artStart; c < totalVars; c++) {
      rcRow[c] = 1.0;
    }
    for (let r = 0; r < mBase; r++) {
      if (basis[r] >= artStart) {
        const row = T[r];
        for (let c = 0; c < rowWidth; c++) {
          rcRow[c] -= row[c];
        }
      }
    }

    runSimplexPhase(artStart);

    // Check exact sum of artificial variables
    let artSum = 0;
    for (let r = 0; r < mBase; r++) {
      if (basis[r] >= artStart) {
        artSum += Math.max(0, T[r][rhsCol]);
      }
    }
    if (artSum > EPS_FEAS) {
      return { status: 'infeasible', objective: NaN, values: xOut };
    }

    // Drive any zero-valued artificial variables out of the basis where possible
    for (let r = 0; r < mBase; r++) {
      if (basis[r] >= artStart) {
        const row = T[r];
        let bestCol = -1;
        let maxAbs = 1e-8;
        for (let c = 0; c < artStart; c++) {
          const av = Math.abs(row[c]);
          if (av > maxAbs) {
            maxAbs = av;
            bestCol = c;
          }
        }
        if (bestCol !== -1) {
          row[rhsCol] = 0.0;
          pivot(r, bestCol);
        }
      }
    }
  }

  // ==================== PHASE II ====================
  const scaledObj = new Float64Array(artStart);
  let maxAbsObj = 0;
  for (let c = 0; c < nStruct; c++) {
    const v = structObj[c] * colScale[c];
    scaledObj[c] = v;
    const av = Math.abs(v);
    if (av > maxAbsObj) maxAbsObj = av;
  }
  const objInvScale = maxAbsObj > 0 ? 1.0 / pow2Scale(maxAbsObj) : 1.0;
  for (let c = 0; c < nStruct; c++) {
    scaledObj[c] *= objInvScale;
  }

  const rcRow = T[mBase];
  rcRow.fill(0);
  for (let c = 0; c < artStart; c++) {
    rcRow[c] = scaledObj[c];
  }
  for (let r = 0; r < mBase; r++) {
    const bCol = basis[r];
    if (bCol < artStart) {
      const cb = scaledObj[bCol];
      if (cb !== 0) {
        const row = T[r];
        for (let c = 0; c < artStart; c++) {
          rcRow[c] -= cb * row[c];
        }
        rcRow[rhsCol] -= cb * row[rhsCol];
      }
    }
  }
  for (let r = 0; r < mBase; r++) {
    const bCol = basis[r];
    if (bCol < artStart) {
      rcRow[bCol] = 0.0;
    }
  }

  if (maxAbsObj > 0) {
    const p2Status = runSimplexPhase(artStart);
    if (p2Status === 'unbounded') {
      return { status: 'unbounded', objective: -Infinity, values: xOut };
    }
  }

  // Reconstruct unscaled structural variables
  const yStruct = new Float64Array(nStruct);
  for (let r = 0; r < mBase; r++) {
    const bCol = basis[r];
    if (bCol < nStruct) {
      yStruct[bCol] = Math.max(0, T[r][rhsCol]) * colScale[bCol];
    }
  }

  let totalObj = 0;
  for (let j = 0; j < nOrig; j++) {
    const posCol = origToPosCol[j];
    const negCol = origToNegCol[j];
    let val: number;
    if (posCol === -1 && negCol === -1) {
      val = xOut[j];
    } else if (posCol !== -1 && negCol === -1) {
      val = lb[j] + yStruct[posCol];
      if (Number.isFinite(ub[j]) && val > ub[j]) val = ub[j];
    } else if (posCol === -1 && negCol !== -1) {
      val = ub[j] - yStruct[negCol];
    } else {
      val = yStruct[posCol] - yStruct[negCol];
    }
    if (Math.abs(val) < 1e-13) val = 0;
    xOut[j] = val;
    totalObj += minCoef[j] * val;
  }

  return { status: 'optimal', objective: totalObj, values: xOut };
}

interface BBNode {
  lb: Float64Array;
  ub: Float64Array;
  bound: number;
  depth: number;
  priority: number;
}

class NodeMinHeap {
  private data: BBNode[] = [];

  get size(): number {
    return this.data.length;
  }

  push(node: BBNode): void {
    const arr = this.data;
    arr.push(node);
    let idx = arr.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (arr[parent].priority <= arr[idx].priority) break;
      const tmp = arr[parent];
      arr[parent] = arr[idx];
      arr[idx] = tmp;
      idx = parent;
    }
  }

  pop(): BBNode | undefined {
    const arr = this.data;
    if (arr.length === 0) return undefined;
    const top = arr[0];
    const last = arr.pop()!;
    if (arr.length > 0) {
      arr[0] = last;
      let idx = 0;
      const len = arr.length;
      while (true) {
        const left = (idx << 1) + 1;
        const right = left + 1;
        let smallest = idx;
        if (left < len && arr[left].priority < arr[smallest].priority) smallest = left;
        if (right < len && arr[right].priority < arr[smallest].priority) smallest = right;
        if (smallest === idx) break;
        const tmp = arr[idx];
        arr[idx] = arr[smallest];
        arr[smallest] = tmp;
        idx = smallest;
      }
    }
    return top;
  }

  rekeyToBestBound(): void {
    const arr = this.data;
    for (let i = 0; i < arr.length; i++) {
      arr[i].priority = arr[i].bound;
    }
    for (let i = (arr.length >> 1) - 1; i >= 0; i--) {
      let idx = i;
      const len = arr.length;
      while (true) {
        const left = (idx << 1) + 1;
        const right = left + 1;
        let smallest = idx;
        if (left < len && arr[left].priority < arr[smallest].priority) smallest = left;
        if (right < len && arr[right].priority < arr[smallest].priority) smallest = right;
        if (smallest === idx) break;
        const tmp = arr[idx];
        arr[idx] = arr[smallest];
        arr[smallest] = tmp;
        idx = smallest;
      }
    }
  }
}

function checkConstraintsSatisfied(constraints: InternalConstraint[], x: Float64Array): boolean {
  for (let i = 0; i < constraints.length; i++) {
    const c = constraints[i];
    let lhs = 0;
    for (let p = 0; p < c.indices.length; p++) {
      lhs += c.coefs[p] * x[c.indices[p]];
    }
    const tol = EPS_FEAS * Math.max(1, Math.abs(c.rhs), Math.abs(lhs));
    if (c.sense === 0 && lhs > c.rhs + tol) return false;
    if (c.sense === 1 && lhs < c.rhs - tol) return false;
    if (c.sense === 2 && Math.abs(lhs - c.rhs) > tol) return false;
  }
  return true;
}

/**
 * Fast primal heuristic for pure integer / binary models (rounding + greedy binary repair).
 */
function runPrimalHeuristic(
  lpValues: Float64Array,
  minCoef: Float64Array,
  constraints: InternalConstraint[],
  lb: Float64Array,
  ub: Float64Array,
  allVariablesInteger: boolean,
  allVariablesBinary: boolean
): { obj: number; values: Float64Array } | null {
  if (!allVariablesInteger) return null;
  const n = lpValues.length;

  // 1. Direct rounding of LP solution
  const rounded = new Float64Array(n);
  for (let j = 0; j < n; j++) {
    let r = Math.round(lpValues[j]);
    if (r < lb[j]) r = lb[j];
    if (r > ub[j]) r = ub[j];
    rounded[j] = r;
  }
  if (checkConstraintsSatisfied(constraints, rounded)) {
    let obj = 0;
    for (let j = 0; j < n; j++) obj += minCoef[j] * rounded[j];
    return { obj, values: rounded };
  }

  // 2. Greedy binary construction sorted by LP value & objective contribution
  if (allVariablesBinary) {
    const cand = new Float64Array(n);
    for (let j = 0; j < n; j++) {
      cand[j] = lb[j] >= 1 ? 1 : 0;
    }

    // Order free binary variables by LP relaxation value + attractive minCoef
    const freeIdx: number[] = [];
    let maxObj = 1;
    for (let j = 0; j < n; j++) {
      const av = Math.abs(minCoef[j]);
      if (av > maxObj) maxObj = av;
    }
    for (let j = 0; j < n; j++) {
      if (lb[j] < 0.5 && ub[j] > 0.5) {
        freeIdx.push(j);
      }
    }
    freeIdx.sort((a, b) => {
      const scoreA = lpValues[a] - 0.35 * (minCoef[a] / maxObj);
      const scoreB = lpValues[b] - 0.35 * (minCoef[b] / maxObj);
      return scoreB - scoreA;
    });

    // Greedily turn on variables that don't violate <= constraints
    for (let k = 0; k < freeIdx.length; k++) {
      const j = freeIdx[k];
      if (minCoef[j] > 0 && lpValues[j] < 0.25) continue;
      cand[j] = 1;
      let violatesLeq = false;
      for (let i = 0; i < constraints.length; i++) {
        const c = constraints[i];
        if (c.sense === 1) continue; // >= checked at the end
        let lhs = 0;
        for (let p = 0; p < c.indices.length; p++) {
          lhs += c.coefs[p] * cand[c.indices[p]];
        }
        const tol = EPS_FEAS * Math.max(1, Math.abs(c.rhs));
        if (lhs > c.rhs + tol) {
          violatesLeq = true;
          break;
        }
      }
      if (violatesLeq) {
        cand[j] = 0;
      }
    }

    if (checkConstraintsSatisfied(constraints, cand)) {
      let obj = 0;
      for (let j = 0; j < n; j++) obj += minCoef[j] * cand[j];
      return { obj, values: cand };
    }
  }

  return null;
}

export function solveMILP(model: MILPModel): MILPSolution {
  const n = model.variables.length;
  const isMax = model.sense === 'max';

  if (n === 0) {
    for (const c of model.constraints) {
      const tol = EPS_FEAS * Math.max(1, Math.abs(c.rhs));
      if (c.sense === '<=' && 0 > c.rhs + tol) return { status: 'infeasible', objective: NaN, values: {} };
      if (c.sense === '>=' && 0 < c.rhs - tol) return { status: 'infeasible', objective: NaN, values: {} };
      if (c.sense === '=' && Math.abs(c.rhs) > tol) return { status: 'infeasible', objective: NaN, values: {} };
    }
    return { status: 'optimal', objective: 0, values: {} };
  }

  const nameToIndex = new Map<string, number>();
  const minCoef = new Float64Array(n);
  const rootLb = new Float64Array(n);
  const rootUb = new Float64Array(n);
  const isInt = new Uint8Array(n);
  const intIndices: number[] = [];
  let allVariablesBinary = true;

  for (let j = 0; j < n; j++) {
    const v = model.variables[j];
    nameToIndex.set(v.name, j);
    minCoef[j] = isMax ? -v.coef : v.coef;

    const vType: VarType = v.type ?? 'continuous';
    let lb = v.lb ?? 0;
    let ub = v.ub ?? (vType === 'binary' ? 1 : Infinity);

    if (vType === 'binary') {
      lb = Math.max(0, Math.ceil(lb - 1e-9));
      ub = Math.min(1, Math.floor(ub + 1e-9));
      isInt[j] = 1;
      intIndices.push(j);
    } else if (vType === 'integer') {
      if (Number.isFinite(lb)) lb = Math.ceil(lb - 1e-9);
      if (Number.isFinite(ub)) ub = Math.floor(ub + 1e-9);
      isInt[j] = 1;
      intIndices.push(j);
      allVariablesBinary = false;
    } else {
      allVariablesBinary = false;
    }

    if (lb > ub + 1e-9) {
      return { status: 'infeasible', objective: NaN, values: {} };
    }

    rootLb[j] = lb;
    rootUb[j] = ub;
  }

  // Compile constraints into compact typed arrays & compute variable constraint impact
  const internalConstraints: InternalConstraint[] = [];
  const varConstraintWeight = new Float64Array(n);

  for (let i = 0; i < model.constraints.length; i++) {
    const c = model.constraints[i];
    const idxMap = new Map<number, number>();
    for (const [varName, coef] of Object.entries(c.coefs)) {
      if (coef === 0) continue;
      const idx = nameToIndex.get(varName);
      if (idx === undefined) continue;
      idxMap.set(idx, (idxMap.get(idx) ?? 0) + coef);
    }

    const entries = Array.from(idxMap.entries()).filter(([, val]) => val !== 0);
    const indices = new Int32Array(entries.length);
    const coefs = new Float64Array(entries.length);
    let maxRowC = 0;
    for (let p = 0; p < entries.length; p++) {
      indices[p] = entries[p][0];
      coefs[p] = entries[p][1];
      const av = Math.abs(entries[p][1]);
      if (av > maxRowC) maxRowC = av;
    }

    const senseCode: 0 | 1 | 2 = c.sense === '<=' ? 0 : c.sense === '>=' ? 1 : 2;
    const eqBoost = senseCode === 2 ? 2.5 : 1.0;
    if (maxRowC > 0) {
      for (let p = 0; p < entries.length; p++) {
        varConstraintWeight[indices[p]] += eqBoost * (0.2 + Math.abs(coefs[p]) / maxRowC);
      }
    }

    internalConstraints.push({
      indices,
      coefs,
      sense: senseCode,
      rhs: c.rhs,
    });
  }

  // Pure continuous LP path
  if (intIndices.length === 0) {
    const lp = solveLPRelaxation(n, minCoef, internalConstraints, rootLb, rootUb);
    if (lp.status !== 'optimal') {
      const outObj = lp.status === 'unbounded' ? (isMax ? Infinity : -Infinity) : NaN;
      return { status: lp.status, objective: outObj, values: {} };
    }
    const values: Record<string, number> = {};
    for (let j = 0; j < n; j++) {
      values[model.variables[j].name] = lp.values[j];
    }
    let finalObj = isMax ? -lp.objective : lp.objective;
    if (Math.abs(finalObj) < 1e-12) finalObj = 0;
    return { status: 'optimal', objective: finalObj, values };
  }

  // ==================== MILP BRANCH-AND-BOUND ====================
  const allVariablesInteger = intIndices.length === n;
  let isIntegerObjective = true;
  let maxAbsObj = 0;
  for (let j = 0; j < n; j++) {
    const c = minCoef[j];
    const ac = Math.abs(c);
    if (ac > maxAbsObj) maxAbsObj = ac;
    if (c !== 0) {
      if (!isInt[j] || Math.abs(c - Math.round(c)) > 1e-8) {
        isIntegerObjective = false;
      }
    }
  }

  // Root FBBT presolve
  if (!tightenBoundsFBBT(internalConstraints, rootLb, rootUb, isInt, 12)) {
    return { status: 'infeasible', objective: NaN, values: {} };
  }

  const rootLp = solveLPRelaxation(n, minCoef, internalConstraints, rootLb, rootUb);
  if (rootLp.status === 'infeasible') {
    return { status: 'infeasible', objective: NaN, values: {} };
  }
  if (rootLp.status === 'unbounded') {
    return { status: 'unbounded', objective: isMax ? Infinity : -Infinity, values: {} };
  }

  let bestObj = Infinity;
  let bestValues: Float64Array | null = null;

  function canPruneByBound(lpObj: number): boolean {
    if (bestValues === null) return false;
    if (isIntegerObjective) {
      return Math.ceil(lpObj - 1e-6) >= Math.round(bestObj);
    }
    const tol = 1e-7 * Math.max(1, Math.abs(bestObj));
    return lpObj >= bestObj - tol;
  }

  function findBranchVariable(lpVals: Float64Array, pseudoDown: Float64Array, pseudoUp: Float64Array): number {
    let bestVar = -1;
    let bestScore = -1;

    for (let idx = 0; idx < intIndices.length; idx++) {
      const j = intIndices[idx];
      const v = lpVals[j];
      const r = Math.round(v);
      const fracDist = Math.abs(v - r);
      if (fracDist > EPS_INT) {
        // Fractionality in (0, 0.5]
        const fDown = v - Math.floor(v);
        const fUp = Math.ceil(v) - v;
        const mostFrac = Math.min(fDown, fUp); // max at 0.5
        const objWeight = maxAbsObj > 0 ? Math.abs(minCoef[j]) / maxAbsObj : 0;
        const pseudoScore = Math.sqrt(Math.max(1e-4, fDown * pseudoDown[j]) * Math.max(1e-4, fUp * pseudoUp[j]));
        const score =
          mostFrac * (1.0 + 1.5 * objWeight + 0.35 * varConstraintWeight[j]) + 0.25 * pseudoScore;
        if (score > bestScore) {
          bestScore = score;
          bestVar = j;
        }
      }
    }
    return bestVar;
  }

  const pseudoDown = new Float64Array(n).fill(1.0);
  const pseudoUp = new Float64Array(n).fill(1.0);

  // Check if root LP is already integer-feasible
  const rootBranchVar = findBranchVariable(rootLp.values, pseudoDown, pseudoUp);
  if (rootBranchVar === -1) {
    const values: Record<string, number> = {};
    for (let j = 0; j < n; j++) {
      const v = isInt[j] ? Math.round(rootLp.values[j]) : rootLp.values[j];
      values[model.variables[j].name] = Math.abs(v) < 1e-12 ? 0 : v;
    }
    let finalObj = 0;
    for (let j = 0; j < n; j++) finalObj += model.variables[j].coef * values[model.variables[j].name];
    if (Math.abs(finalObj) < 1e-12) finalObj = 0;
    return { status: 'optimal', objective: finalObj, values };
  }

  // Root primal heuristic
  const rootHeur = runPrimalHeuristic(
    rootLp.values,
    minCoef,
    internalConstraints,
    rootLb,
    rootUb,
    allVariablesInteger,
    allVariablesBinary
  );
  if (rootHeur !== null) {
    bestObj = isIntegerObjective ? Math.round(rootHeur.obj) : rootHeur.obj;
    bestValues = rootHeur.values;
    if (canPruneByBound(rootLp.objective)) {
      const values: Record<string, number> = {};
      for (let j = 0; j < n; j++) {
        values[model.variables[j].name] = bestValues[j];
      }
      let finalObj = 0;
      for (let j = 0; j < n; j++) finalObj += model.variables[j].coef * values[model.variables[j].name];
      if (Math.abs(finalObj) < 1e-12) finalObj = 0;
      return { status: 'optimal', objective: finalObj, values };
    }
  }

  const heap = new NodeMinHeap();

  function enqueueChild(
    parentLb: Float64Array,
    parentUb: Float64Array,
    branchVar: number,
    isDown: boolean,
    branchVal: number,
    parentLpObj: number,
    depth: number
  ): void {
    const childLb = new Float64Array(parentLb);
    const childUb = new Float64Array(parentUb);
    if (isDown) {
      childUb[branchVar] = Math.min(childUb[branchVar], Math.floor(branchVal));
    } else {
      childLb[branchVar] = Math.max(childLb[branchVar], Math.ceil(branchVal));
    }
    if (childLb[branchVar] > childUb[branchVar] + 1e-9) return;

    // Before finding an incumbent, plunge depth-first (priority biased by -depth) to quickly find a feasible solution;
    // once an incumbent exists, use pure Best-Bound priority!
    const priority =
      bestValues === null ? parentLpObj - 1e-2 * depth - (isDown ? 0 : 1e-4) : parentLpObj;
    heap.push({
      lb: childLb,
      ub: childUb,
      bound: parentLpObj,
      depth,
      priority,
    });
  }

  const rootV = rootLp.values[rootBranchVar];
  enqueueChild(rootLb, rootUb, rootBranchVar, true, rootV, rootLp.objective, 1);
  enqueueChild(rootLb, rootUb, rootBranchVar, false, rootV, rootLp.objective, 1);

  let nodesExplored = 0;
  while (heap.size > 0 && nodesExplored < MAX_BB_NODES) {
    const node = heap.pop()!;
    if (canPruneByBound(node.bound)) {
      continue;
    }

    nodesExplored++;

    // Node bound propagation (FBBT)
    if (!tightenBoundsFBBT(internalConstraints, node.lb, node.ub, isInt, 6)) {
      continue;
    }

    const lp = solveLPRelaxation(n, minCoef, internalConstraints, node.lb, node.ub);
    if (lp.status !== 'optimal') {
      continue;
    }

    if (canPruneByBound(lp.objective)) {
      continue;
    }

    const bVar = findBranchVariable(lp.values, pseudoDown, pseudoUp);
    if (bVar === -1) {
      // Integer-feasible LP solution!
      const cand = new Float64Array(n);
      let candObj = 0;
      for (let j = 0; j < n; j++) {
        const v = isInt[j] ? Math.round(lp.values[j]) : lp.values[j];
        cand[j] = Math.abs(v) < 1e-12 ? 0 : v;
        candObj += minCoef[j] * cand[j];
      }
      if (isIntegerObjective) candObj = Math.round(candObj);

      if (candObj < bestObj - 1e-9 || bestValues === null) {
        const hadIncumbent = bestValues !== null;
        bestObj = candObj;
        bestValues = cand;
        if (!hadIncumbent) {
          heap.rekeyToBestBound();
        }
      }
      continue;
    }

    // Occasional lightweight primal heuristic near top of tree
    if (node.depth <= 8 && nodesExplored % 4 === 0) {
      const heur = runPrimalHeuristic(
        lp.values,
        minCoef,
        internalConstraints,
        node.lb,
        node.ub,
        allVariablesInteger,
        allVariablesBinary
      );
      if (heur !== null) {
        const hObj = isIntegerObjective ? Math.round(heur.obj) : heur.obj;
        if (hObj < bestObj - 1e-9 || bestValues === null) {
          const hadIncumbent = bestValues !== null;
          bestObj = hObj;
          bestValues = heur.values;
          if (!hadIncumbent) {
            heap.rekeyToBestBound();
          }
          if (canPruneByBound(lp.objective)) {
            continue;
          }
        }
      }
    }

    // Update simple pseudocost estimate from LP bound improvement
    const gain = Math.max(0, lp.objective - node.bound);
    pseudoDown[bVar] = 0.85 * pseudoDown[bVar] + 0.15 * (1.0 + gain / Math.max(1, maxAbsObj));
    pseudoUp[bVar] = 0.85 * pseudoUp[bVar] + 0.15 * (1.0 + gain / Math.max(1, maxAbsObj));

    const bv = lp.values[bVar];
    enqueueChild(node.lb, node.ub, bVar, true, bv, lp.objective, node.depth + 1);
    enqueueChild(node.lb, node.ub, bVar, false, bv, lp.objective, node.depth + 1);
  }

  if (bestValues === null) {
    return { status: 'infeasible', objective: NaN, values: {} };
  }

  const values: Record<string, number> = {};
  let finalObj = 0;
  for (let j = 0; j < n; j++) {
    const v = isInt[j] ? Math.round(bestValues[j]) : bestValues[j];
    const cleanV = Math.abs(v) < 1e-12 ? 0 : v;
    values[model.variables[j].name] = cleanV;
    finalObj += model.variables[j].coef * cleanV;
  }
  if (Math.abs(finalObj) < 1e-12) finalObj = 0;

  return {
    status: 'optimal',
    objective: finalObj,
    values,
  };
}

export function buildConstraintChecks(
  constraints: MILPConstraint[],
  values: Record<string, number>
): ConstraintCheck[] {
  return constraints.map((c) => {
    let lhs = 0;
    for (const [varName, coef] of Object.entries(c.coefs)) {
      lhs += coef * (values[varName] ?? 0);
    }
    if (Math.abs(lhs) < 1e-12) lhs = 0;

    const tol = 1e-5 * Math.max(1, Math.abs(c.rhs), Math.abs(lhs));
    let slack: number;
    let satisfied: boolean;

    if (c.sense === '<=') {
      slack = c.rhs - lhs;
      satisfied = lhs <= c.rhs + tol;
    } else if (c.sense === '>=') {
      slack = lhs - c.rhs;
      satisfied = lhs >= c.rhs - tol;
    } else {
      slack = Math.abs(c.rhs - lhs);
      satisfied = slack <= tol;
    }

    if (Math.abs(slack) < 1e-9) slack = 0;

    return {
      name: c.name,
      lhs,
      sense: c.sense,
      rhs: c.rhs,
      slack,
      satisfied,
    };
  });
}
