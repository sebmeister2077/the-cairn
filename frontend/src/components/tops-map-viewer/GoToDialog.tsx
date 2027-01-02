import { useRef, useState } from "react";

import { useTranslation } from "@/lib/i18n";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { addRecentGoTo, type GoToPoint } from "@/store/slices/mapView";
import { parseCoordsInput } from "../tops-map/EndpointPicker";
import { Button } from "../ui/button";
import {
  DialogContent,
  DialogHeader,
  DialogFooter,
  Dialog,
  DialogTitle,
  DialogDescription,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

interface GoToDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Current map center, used to prefill the fields. */
  getCenter: () => GoToPoint;
  onGoTo: (point: GoToPoint) => void;
}

/** Blank is invalid: `Number("")` is 0, which would silently jump to the axis. */
function parseAxis(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

export function GoToDialog({ open, onOpenChange, getCenter, onGoTo }: GoToDialogProps) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" showCloseButton>
        <DialogHeader>
          <DialogTitle>{t("topsMap.goToCoordinate")}</DialogTitle>
          <DialogDescription>{t("topsMap.goToCoordinateDescription")}</DialogDescription>
        </DialogHeader>
        {/* Unmounts with the dialog, so every open starts from the current center. */}
        <GoToForm onClose={() => onOpenChange(false)} getCenter={getCenter} onGoTo={onGoTo} />
      </DialogContent>
    </Dialog>
  );
}

function GoToForm({
  onClose,
  getCenter,
  onGoTo,
}: Pick<GoToDialogProps, "getCenter" | "onGoTo"> & { onClose: () => void }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const recent = useAppSelector((s) => s.mapView.recentGoTo);
  const xRef = useRef<HTMLInputElement>(null);
  const zRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(() => toDraft(getCenter()));
  const [showErrors, setShowErrors] = useState(false);

  const x = parseAxis(draft.x);
  const z = parseAxis(draft.z);
  const invalid = { x: showErrors && x === null, z: showErrors && z === null };

  const fill = (point: GoToPoint) => {
    setDraft(toDraft(point));
    setShowErrors(false);
  };

  const goTo = (point: GoToPoint) => {
    dispatch(addRecentGoTo(point));
    onGoTo(point);
    onClose();
  };

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (x === null || z === null) {
      setShowErrors(true);
      (x === null ? xRef : zRef).current?.focus();
      return;
    }
    goTo({ x, z });
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    const point = parseCoordsInput(e.clipboardData.getData("text"));
    // Anything that isn't a full pair (e.g. a single number) pastes normally.
    if (!point) return;
    e.preventDefault();
    fill(point);
  };

  const axisInputProps = (axis: "x" | "z") => ({
    id: `goto-${axis}`,
    // No numeric inputMode: the iOS decimal keypad has no minus key.
    autoComplete: "off",
    spellCheck: false,
    className: "font-mono",
    value: draft[axis],
    "aria-invalid": invalid[axis],
    "aria-describedby": invalid[axis] ? "goto-error" : undefined,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      const value = e.target.value;
      setDraft((d) => ({ ...d, [axis]: value }));
    },
    onPaste: handlePaste,
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      e.preventDefault();
      const value = draft[axis].trim() ? parseAxis(draft[axis]) : 0;
      if (value === null) return;
      const step = (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 10 : 1);
      setDraft((d) => ({ ...d, [axis]: String(value + step) }));
    },
  });

  return (
    <form className="grid gap-3" onSubmit={handleSubmit}>
      <div className="grid grid-cols-2 gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="goto-x">X</Label>
          <Input
            {...axisInputProps("x")}
            ref={xRef}
            placeholder={t("topsMap.examplePositiveCoordinate")}
            onFocus={(e) => e.currentTarget.select()}
            autoFocus
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="goto-z">Z</Label>
          <Input
            {...axisInputProps("z")}
            ref={zRef}
            placeholder={t("topsMap.exampleNegativeCoordinate")}
          />
        </div>
      </div>
      {(invalid.x || invalid.z) && (
        <p id="goto-error" role="alert" className="text-sm text-destructive">
          {t("topsMap.enterValidNumericCoordinates")}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <span>{t("topsMap.goToPasteHint")}</span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 px-2"
          onClick={() => fill(getCenter())}
        >
          {t("topsMap.useCurrentCenter")}
        </Button>
      </div>
      {recent.length > 0 && (
        <div className="grid gap-1.5" role="group" aria-labelledby="goto-recent">
          <span id="goto-recent" className="text-xs text-muted-foreground">
            {t("topsMap.goToRecent")}
          </span>
          <div className="flex flex-wrap gap-1.5">
            {recent.map((point) => (
              <Button
                key={`${point.x},${point.z}`}
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2 font-mono text-xs"
                onClick={() => goTo(point)}
              >
                {point.x}, {point.z}
              </Button>
            ))}
          </div>
        </div>
      )}
      <DialogFooter className="mx-0 mb-0 border-0 bg-transparent p-0 pt-1">
        <Button type="button" variant="outline" onClick={onClose}>
          {t("topsMap.cancel")}
        </Button>
        <Button type="submit">{t("topsMap.goToCoordinate")}</Button>
      </DialogFooter>
    </form>
  );
}

function toDraft({ x, z }: GoToPoint) {
  return { x: String(x), z: String(z) };
}
