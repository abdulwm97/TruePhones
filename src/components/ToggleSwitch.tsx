import React from 'react';

interface ToggleSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  disabled?: boolean;
  size?: 'sm' | 'md';
}

export const ToggleSwitch: React.FC<ToggleSwitchProps> = ({
  checked,
  onChange,
  label,
  disabled = false,
  size = 'md'
}) => {
  const trackCls = size === 'sm' ? 'w-7 h-4' : 'w-9 h-5';
  const thumbCls = size === 'sm' ? 'w-3 h-3' : 'w-3.5 h-3.5';
  const translateCls =
    size === 'sm'
      ? checked
        ? 'translate-x-3.5'
        : 'translate-x-0.5'
      : checked
        ? 'translate-x-[18px]'
        : 'translate-x-0.5';

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => !disabled && onChange(!checked)}
      className={`relative inline-flex items-center rounded-full border transition-colors shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60 ${trackCls} ${
        checked
          ? 'bg-cyan-500/90 border-cyan-400'
          : 'bg-studio-800 border-studio-600 hover:border-studio-500'
      } ${disabled ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'}`}
    >
      <span
        className={`inline-block rounded-full bg-white shadow transition-transform ${thumbCls} ${translateCls}`}
      />
    </button>
  );
};
