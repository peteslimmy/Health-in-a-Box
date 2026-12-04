import type { CommissionMode } from '../lib/types';

const OPTIONS: Array<{ value: CommissionMode; label: string; hint: string }> = [
  { value: 'UNIFORM', label: 'Same percentage across the hospital', hint: 'One agreed rate for every department.' },
  {
    value: 'PER_DEPARTMENT',
    label: 'Different percentage per department',
    hint: 'Each department gets its own rate. The general rate still applies to scheme (HMO & NHIS) bills.',
  },
];

/** The question asked when a hospital is created, and again if the agreement changes. */
export function CommissionModeChoice({ value, onChange }: { value: CommissionMode; onChange: (value: CommissionMode) => void }) {
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 text-sm font-medium text-slate-700">How is the commission percentage set?</legend>
      {OPTIONS.map((option) => (
        <label key={option.value} className="flex items-start gap-2 text-sm text-slate-800">
          <input type="radio" name="commission-mode" className="mt-1" checked={value === option.value} onChange={() => onChange(option.value)} />
          <span>
            {option.label}
            <span className="block text-xs text-slate-500">{option.hint}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}
