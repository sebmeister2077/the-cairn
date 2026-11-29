import { useState } from "react";
import { cn } from "@/lib/helpers/utils";

interface NumberFieldProps {
  label?: string;
  value: number | null;
  onChange: (value: number | null) => void;
  /** Empty input means "no bound" (null). */
  nullable?: boolean;
  min?: number;
  max?: number;
  step?: number;
  /** Display multiplier (e.g. 100 to edit a 0..1 value as percent). */
  scale?: number;
  suffix?: string;
  placeholder?: string;
  className?: string;
  inputClassName?: string;
}

function format(v: number | null, scale: number): string {
  if (v == null) return "";
  const shown = v * scale;
  return String(Math.round(shown * 100) / 100);
}

/** Compact labelled number input; commits on blur / Enter, keeps typing free-form. */
export function NumberField({
  label,
  value,
  onChange,
  nullable = false,
  min,
  max,
  step = 1,
  scale = 1,
  suffix,
  placeholder,
  className,
  inputClassName,
}: NumberFieldProps) {
  const [text, setText] = useState(() => format(value, scale));
  // Re-sync the draft text when the committed value changes from outside.
  const [synced, setSynced] = useState({ value, scale });
  if (synced.value !== value || synced.scale !== scale) {
    setSynced({ value, scale });
    setText(format(value, scale));
  }

  const commit = () => {
    const trimmed = text.trim();
    if (trimmed === "") {
      if (nullable) onChange(null);
      else setText(format(value, scale));
      return;
    }
    const n = Number(trimmed.replace(",", "."));
    if (!Number.isFinite(n)) {
      setText(format(value, scale));
      return;
    }
    let v = n / scale;
    if (min != null) v = Math.max(min, v);
    if (max != null) v = Math.min(max, v);
    onChange(v);
    setText(format(v, scale));
  };

  return (
    <label className={cn("flex min-w-0 flex-col gap-0.5", className)}>
      {label && <span className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</span>}
      <span className="flex items-center gap-1">
        <input
          type="text"
          inputMode="decimal"
          value={text}
          step={step}
          placeholder={placeholder}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
          }}
          className={cn(
            "h-7 w-20 min-w-0 rounded-md border bg-background px-2 text-xs tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            inputClassName,
          )}
        />
        {suffix && <span className="text-xs text-muted-foreground">{suffix}</span>}
      </span>
    </label>
  );
}

interface RangeFieldsProps {
  min: number | null;
  max: number | null;
  onChange: (next: { min: number | null; max: number | null }) => void;
  minLabel: string;
  maxLabel: string;
  anyLabel: string;
  suffix?: string;
  scale?: number;
  bounds?: [number, number];
}

/** Open-ended min / max pair (empty = unbounded). */
export function RangeFields({ min, max, onChange, minLabel, maxLabel, anyLabel, suffix, scale, bounds }: RangeFieldsProps) {
  return (
    <div className="flex flex-wrap items-end gap-3">
      <NumberField
        label={minLabel}
        value={min}
        nullable
        scale={scale}
        suffix={suffix}
        placeholder={anyLabel}
        min={bounds?.[0]}
        max={bounds?.[1]}
        onChange={(v) => onChange({ min: v, max })}
      />
      <NumberField
        label={maxLabel}
        value={max}
        nullable
        scale={scale}
        suffix={suffix}
        placeholder={anyLabel}
        min={bounds?.[0]}
        max={bounds?.[1]}
        onChange={(v) => onChange({ min, max: v })}
      />
    </div>
  );
}

interface ChoiceProps<T extends string> {
  value: T | null;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (value: T) => void;
}

/** Small segmented control. */
export function Choice<T extends string>({ value, options, onChange }: ChoiceProps<T>) {
  return (
    <div className="inline-flex flex-wrap rounded-md border p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => onChange(o.value)}
          aria-pressed={value === o.value}
          className={cn(
            "cursor-pointer rounded px-2 py-0.5 text-xs transition-colors",
            value === o.value ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
