import { ArrowLeft, ArrowRight, Check, Eye, FileJson, Globe, Layers, Plus } from "lucide-react";
import type { LucideIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useTranslation } from "@/lib/i18n";
import {
  TL_GROUPINGS_GUIDE_STEPS,
  type TLGroupingsGuideStepKey,
} from "@/lib/routing/tl-groupings-guide";

const STEP_ICONS: Record<TLGroupingsGuideStepKey, LucideIcon> = {
  intro: Layers,
  create: Plus,
  show: Eye,
  library: Globe,
  files: FileJson,
};

interface TLGroupingsGuideProps {
  step: number;
  onStepChange: (step: number) => void;
  /** Called when the guide is skipped or finished. */
  onClose: (reason: "skipped" | "completed") => void;
}

/**
 * Short, skippable step-by-step intro to TL groupings, rendered inline at the
 * top of the groupings drawer so the controls it describes stay visible.
 */
export function TLGroupingsGuide({ step, onStepChange, onClose }: TLGroupingsGuideProps) {
  const { t } = useTranslation();
  const total = TL_GROUPINGS_GUIDE_STEPS.length;
  const current = TL_GROUPINGS_GUIDE_STEPS[step] ?? TL_GROUPINGS_GUIDE_STEPS[0];
  const Icon = STEP_ICONS[current.key];
  const isLast = step >= total - 1;

  return (
    <section
      aria-labelledby="tl-groupings-guide-title"
      aria-live="polite"
      className="flex shrink-0 flex-col gap-2 rounded-md border border-amber-400/60 bg-amber-400/5 p-3"
    >
      <div className="flex items-center gap-2">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-amber-400/15 text-amber-600 dark:text-amber-400">
          <Icon className="size-4" aria-hidden />
        </span>
        <h3 id="tl-groupings-guide-title" className="flex-1 text-sm font-medium">
          {t(`topsMap.groupingsDrawer.guide.steps.${current.key}.title`)}
        </h3>
        <span className="text-xs text-muted-foreground tabular-nums">
          {t("topsMap.groupingsDrawer.guide.progress", { current: step + 1, total })}
        </span>
      </div>
      <p className="text-xs text-muted-foreground">
        {t(`topsMap.groupingsDrawer.guide.steps.${current.key}.body`)}
      </p>
      <div className="flex items-center gap-1.5">
        <Button type="button" size="xs" variant="ghost" onClick={() => onClose("skipped")}>
          {t("topsMap.groupingsDrawer.guide.skip")}
        </Button>
        <div className="ml-auto flex items-center gap-1.5">
          {step > 0 && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => onStepChange(step - 1)}
            >
              <ArrowLeft aria-hidden />
              {t("topsMap.groupingsDrawer.guide.back")}
            </Button>
          )}
          <Button
            type="button"
            size="xs"
            onClick={() => (isLast ? onClose("completed") : onStepChange(step + 1))}
          >
            {isLast ? (
              <>
                <Check aria-hidden />
                {t("topsMap.groupingsDrawer.guide.done")}
              </>
            ) : (
              <>
                {t("topsMap.groupingsDrawer.guide.next")}
                <ArrowRight aria-hidden />
              </>
            )}
          </Button>
        </div>
      </div>
    </section>
  );
}
