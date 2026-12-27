import { describe, it, expect } from 'vitest';
import {
  UndoStack,
  extractEditableSnapshot,
  applyEditableSnapshot
} from '../utils/undoHistory';
import { createDefaultState } from '../utils/defaults';

describe('UndoStack & EditableAudioSnapshot', () => {
  it('supports push, undo, redo, branching clear, and deep-clone isolation', () => {
    const stack = new UndoStack<{ value: number; nested: { arr: number[] } }>(3);
    expect(stack.canUndo()).toBe(false);
    expect(stack.canRedo()).toBe(false);

    const s0 = { value: 0, nested: { arr: [1] } };
    const s1 = { value: 1, nested: { arr: [2] } };
    const s2 = { value: 2, nested: { arr: [3] } };

    stack.push(s0);
    // Mutating original object after push must not corrupt history
    s0.nested.arr.push(999);
    expect(stack.canUndo()).toBe(true);

    stack.push(s1);
    const back1 = stack.undo(s2);
    expect(back1).toEqual({ value: 1, nested: { arr: [2] } });
    expect(stack.canRedo()).toBe(true);

    const back0 = stack.undo(back1!);
    expect(back0).toEqual({ value: 0, nested: { arr: [1] } });

    const fwd1 = stack.redo(back0!);
    expect(fwd1).toEqual({ value: 1, nested: { arr: [2] } });

    // Branching push clears redo stack
    stack.push({ value: 10, nested: { arr: [10] } });
    expect(stack.canRedo()).toBe(false);
  });

  it('enforces max capacity cap', () => {
    const stack = new UndoStack<number>(3);
    stack.push(1);
    stack.push(2);
    stack.push(3);
    stack.push(4);
    expect(stack.getPastCount()).toBe(3);
    expect(stack.undo(5)).toBe(4);
    expect(stack.undo(4)).toBe(3);
    expect(stack.undo(3)).toBe(2);
    expect(stack.undo(2)).toBeNull();
  });

  it('round-trips Calibration EQ and HRTF state via EditableAudioSnapshot without clobbering room state', () => {
    const base = createDefaultState();
    base.room.environmentId = 'venue-club-pa';
    const beforeSnap = extractEditableSnapshot(base);

    const modified = {
      ...base,
      targetCurve: 'studio-flat' as const,
      unitTrim: { ...base.unitTrim, balanceDb: 1.5 },
      hrtf: { ...base.hrtf, headWidthCm: 17.2 }
    };

    const restored = applyEditableSnapshot(modified, beforeSnap);
    expect(restored.targetCurve).toBe('harman-2018');
    expect(restored.unitTrim.balanceDb).toBe(0);
    expect(restored.hrtf.headWidthCm).toBe(base.hrtf.headWidthCm);
    expect(restored.room.environmentId).toBe('venue-club-pa');
  });
});
