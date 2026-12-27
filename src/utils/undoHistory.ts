import type { DSPState, EQBand, HRTFConfig, TargetCurveId, UnitVarianceTrim } from '../types/audio';

export interface EditableAudioSnapshot {
  activeBands: EQBand[];
  correctionDepth: number;
  detailDepth: number;
  targetCurve: TargetCurveId;
  unitTrim: UnitVarianceTrim;
  hrtf: HRTFConfig;
}

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function extractEditableSnapshot(state: DSPState): EditableAudioSnapshot {
  return deepClone({
    activeBands: state.activeBands,
    correctionDepth: state.correctionDepth,
    detailDepth: state.detailDepth,
    targetCurve: state.targetCurve,
    unitTrim: state.unitTrim,
    hrtf: state.hrtf
  });
}

export function applyEditableSnapshot(
  state: DSPState,
  snapshot: EditableAudioSnapshot
): DSPState {
  const cloned = deepClone(snapshot);
  return {
    ...state,
    activeBands: cloned.activeBands,
    correctionDepth: cloned.correctionDepth,
    detailDepth: cloned.detailDepth,
    targetCurve: cloned.targetCurve,
    unitTrim: { ...state.unitTrim, ...cloned.unitTrim },
    hrtf: { ...state.hrtf, ...cloned.hrtf }
  };
}

export class UndoStack<T> {
  private past: T[] = [];
  private future: T[] = [];
  private readonly maxDepth: number;

  constructor(maxDepth = 50) {
    this.maxDepth = Math.max(1, maxDepth);
  }

  push(prevState: T): void {
    this.past.push(deepClone(prevState));
    if (this.past.length > this.maxDepth) {
      this.past.shift();
    }
    this.future = [];
  }

  undo(currentState: T): T | null {
    if (this.past.length === 0) return null;
    const prev = this.past.pop()!;
    this.future.push(deepClone(currentState));
    if (this.future.length > this.maxDepth) {
      this.future.shift();
    }
    return deepClone(prev);
  }

  redo(currentState: T): T | null {
    if (this.future.length === 0) return null;
    const next = this.future.pop()!;
    this.past.push(deepClone(currentState));
    if (this.past.length > this.maxDepth) {
      this.past.shift();
    }
    return deepClone(next);
  }

  canUndo(): boolean {
    return this.past.length > 0;
  }

  canRedo(): boolean {
    return this.future.length > 0;
  }

  clear(): void {
    this.past = [];
    this.future = [];
  }

  getPastCount(): number {
    return this.past.length;
  }

  getFutureCount(): number {
    return this.future.length;
  }
}
