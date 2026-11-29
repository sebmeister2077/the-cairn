import { useState } from "react";
import { Crosshair, MapPin, Plus, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/lib/i18n";
import { parseAnchorLines } from "@/lib/site-search/anchors";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import {
  addSiteAnchors,
  clearSiteAnchors,
  removeSiteAnchor,
  setSitePickAnchor,
  updateSiteAnchor,
} from "@/store/slices/siteSearch";

export function AnchorsSection() {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const anchors = useAppSelector((s) => s.siteSearch.settings.anchors);
  const picking = useAppSelector((s) => s.siteSearch.pickAnchor);
  const [text, setText] = useState("");
  const [invalid, setInvalid] = useState(0);

  const add = () => {
    const parsed = parseAnchorLines(text);
    if (parsed.anchors.length > 0) dispatch(addSiteAnchors(parsed.anchors));
    setInvalid(parsed.invalid);
    if (parsed.invalid === 0) setText("");
  };

  return (
    <section className="space-y-2">
      <div className="flex items-center gap-2">
        <MapPin className="size-4 text-muted-foreground" />
        <h3 className="flex-1 text-sm font-medium">{t("siteSearch.anchors.title")}</h3>
        {anchors.length > 0 && (
          <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => dispatch(clearSiteAnchors())}>
            {t("siteSearch.anchors.clear")}
          </Button>
        )}
      </div>
      <p className="text-[11px] text-muted-foreground">{t("siteSearch.anchors.hint")}</p>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) add();
        }}
        rows={2}
        placeholder={t("siteSearch.anchors.placeholder")}
        className="w-full resize-y rounded-md border bg-background px-2 py-1 font-mono text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" onClick={add} disabled={!text.trim()}>
          <Plus className="size-3" />
          {t("siteSearch.anchors.add")}
        </Button>
        <Button
          size="sm"
          variant={picking ? "default" : "outline"}
          className="h-7 gap-1 text-xs"
          onClick={() => dispatch(setSitePickAnchor(!picking))}
        >
          {picking ? <X className="size-3" /> : <Crosshair className="size-3" />}
          {picking ? t("siteSearch.anchors.picking") : t("siteSearch.anchors.pick")}
        </Button>
        {invalid > 0 && (
          <span className="text-[11px] text-amber-700 dark:text-amber-300">{t("siteSearch.anchors.invalid", { count: invalid })}</span>
        )}
      </div>
      {anchors.length > 0 && (
        <ul className="space-y-1">
          {anchors.map((a) => (
            <li key={a.id} className="flex items-center gap-2 rounded border px-2 py-1 text-xs">
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {a.x}, {a.z}
              </span>
              <input
                value={a.label}
                placeholder={t("siteSearch.anchors.label")}
                onChange={(e) => dispatch(updateSiteAnchor({ id: a.id, patch: { label: e.target.value.slice(0, 60) } }))}
                className="h-6 min-w-0 flex-1 rounded border-0 bg-transparent px-1 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              />
              <button
                type="button"
                onClick={() => dispatch(removeSiteAnchor(a.id))}
                className="cursor-pointer text-muted-foreground hover:text-red-600"
                aria-label={t("siteSearch.anchors.remove")}
              >
                <Trash2 className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
