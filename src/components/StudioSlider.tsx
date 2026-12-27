import React, { useEffect, useRef, useState } from 'react';

export interface StudioSliderProps {
  label?: string;
  value: number;
  min: number;
  max: number;
  step: number;
  fineStep?: number;
  defaultValue: number;
  formatValue: (v: number) => string;
  parseInput?: (raw: string) => number | null;
  disabled?: boolean;
  ariaLabel?: string;
  compact?: boolean;
  hint?: string;
  className?: string;
  valueClassName?: string;
  onChange: (v: number) => void;
}

function quantize(v: number, min: number, max: number, q: number): number {
  const clamped = Math.max(min, Math.min(max, v));
  const decimals = Math.max(0, Math.min(6, Math.ceil(-Math.log10(q || 1))));
  const snapped = Math.round(clamped / q) * q;
  return Number(Math.max(min, Math.min(max, snapped)).toFixed(decimals));
}

export const StudioSlider: React.FC<StudioSliderProps> = ({
  label,
  value,
  min,
  max,
  step,
  fineStep,
  defaultValue,
  formatValue,
  parseInput,
  disabled = false,
  ariaLabel,
  compact = false,
  hint,
  className = '',
  valueClassName = 'text-studio-100',
  onChange
}) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const shiftDragRef = useRef<{ startX: number; startVal: number; width: number } | null>(null);
  const valueRef = useRef(value);
  valueRef.current = value;

  const effFineStep = fineStep ?? Math.min(step, (max - min) / 200);
  const isPercentSlider = !parseInput && max <= 2 && formatValue(value).trim().endsWith('%');

  // Mouse-wheel adjust (Shift + scroll for fine increments)
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || disabled) return;
    const onWheel = (e: WheelEvent) => {
      if (editing) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? 1 : -1;
      const inc = e.shiftKey ? effFineStep : step;
      const next = quantize(valueRef.current + delta * inc, min, max, inc);
      if (Math.abs(next - valueRef.current) > 1e-6) {
        onChange(next);
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [disabled, editing, min, max, step, effFineStep, onChange]);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  const beginEdit = () => {
    if (disabled) return;
    setDraft(isPercentSlider ? String(Math.round(value * 100)) : String(Number(value.toFixed(2))));
    setEditing(true);
  };

  const commitEdit = () => {
    setEditing(false);
    const trimmed = draft.trim();
    if (!trimmed) return;
    let parsed: number | null = null;
    if (parseInput) {
      parsed = parseInput(trimmed);
    } else {
      const m = trimmed.replace(/,/g, '').match(/-?\d+(\.\d+)?/);
      if (m) parsed = parseFloat(m[0]);
      if (parsed !== null && isPercentSlider) {
        parsed = parsed / 100;
      }
    }
    if (parsed !== null && Number.isFinite(parsed)) {
      onChange(quantize(parsed, min, max, effFineStep));
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLInputElement>) => {
    if (disabled || !e.shiftKey) return;
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    shiftDragRef.current = {
      startX: e.clientX,
      startVal: value,
      width: Math.max(40, rect.width)
    };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLInputElement>) => {
    const drag = shiftDragRef.current;
    if (!drag || disabled) return;
    e.preventDefault();
    const ratio = (e.clientX - drag.startX) / drag.width;
    // 0.2x sensitivity when Shift-dragging for DAW-style fine precision
    const next = quantize(
      drag.startVal + ratio * (max - min) * 0.2,
      min,
      max,
      effFineStep
    );
    onChange(next);
  };

  const handlePointerUp = () => {
    shiftDragRef.current = null;
  };

  return (
    <div
      ref={wrapRef}
      className={`${compact ? 'space-y-0.5' : 'space-y-1'} ${className}`}
      title={hint || 'Double-click to reset · Shift+Drag for fine · Click value to type · Scroll to nudge'}
    >
      {(label || !compact) && (
        <div className="flex items-center justify-between gap-2 text-[11px] leading-tight">
          {label ? (
            <span className="text-studio-300 truncate">{label}</span>
          ) : (
            <span />
          )}
          {editing ? (
            <input
              ref={inputRef}
              type="text"
              value={draft}
              aria-label={`Edit ${label || ariaLabel || 'value'}`}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commitEdit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitEdit();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setEditing(false);
                }
              }}
              className="w-14 bg-studio-950 border border-cyan-500/70 rounded px-1 py-0 text-[10px] font-mono tabular-nums text-right text-cyan-200 outline-none"
            />
          ) : (
            <button
              type="button"
              disabled={disabled}
              onClick={beginEdit}
              onDoubleClick={() => !disabled && onChange(defaultValue)}
              title="Click to type exact value · Double-click to reset"
              className={`font-mono tabular-nums text-right rounded px-0.5 -mr-0.5 hover:bg-studio-800/80 transition shrink-0 disabled:hover:bg-transparent ${valueClassName}`}
            >
              {formatValue(value)}
            </button>
          )}
        </div>
      )}
      <input
        type="range"
        aria-label={ariaLabel || label}
        min={min}
        max={max}
        step={effFineStep}
        value={value}
        disabled={disabled}
        onDoubleClick={() => !disabled && onChange(defaultValue)}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onChange={(e) => {
          if (shiftDragRef.current) return;
          onChange(quantize(parseFloat(e.target.value), min, max, effFineStep));
        }}
        className="studio-slider w-full"
      />
    </div>
  );
};
