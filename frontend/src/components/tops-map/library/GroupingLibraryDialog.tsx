import { useState } from "react";
import { BellRing } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { countPendingUpdates, useGroupingSubscriptions } from "@/hooks/useGroupingLibrary";
import { useTranslation } from "@/lib/i18n";
import type { UseTLGroupingsResult } from "@/lib/routing/tl-groupings";

import { BrowseLibraryTab } from "./tabs/BrowseLibraryTab";
import { GroupingReportsAdminTab } from "./tabs/GroupingReportsAdminTab";
import { MyPublishedGroupingsTab } from "./tabs/MyPublishedGroupingsTab";
import { SubscribedGroupingsTab } from "./tabs/SubscribedGroupingsTab";

export type GroupingLibraryTab = "browse" | "mine" | "subscriptions" | "reports";

interface GroupingLibraryDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  store: UseTLGroupingsResult;
  isAdmin: boolean;
  /** Tab selected each time the dialog opens. Defaults to "browse". */
  initialTab?: GroupingLibraryTab;
  /** Only query subscriptions (for the update banner) when signed in. */
  signedIn: boolean;
}

export function GroupingLibraryDialog({
  open,
  onOpenChange,
  store,
  isAdmin,
  initialTab = "browse",
  signedIn,
}: GroupingLibraryDialogProps) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<GroupingLibraryTab>(initialTab);
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) setTab(initialTab);
  }

  const subscriptions = useGroupingSubscriptions(signedIn && open);
  const updateCount = countPendingUpdates(subscriptions.data);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-2xl" showCloseButton>
        <DialogHeader>
          <DialogTitle>{t("topsMap.groupingsDrawer.library.browseTitle")}</DialogTitle>
          <DialogDescription>
            {t("topsMap.groupingsDrawer.library.browseDescription")}
          </DialogDescription>
        </DialogHeader>

        {updateCount > 0 && tab !== "subscriptions" && (
          <div
            role="status"
            className="flex items-center gap-2 rounded-md border border-amber-400/60 bg-amber-400/10 px-3 py-2 text-sm"
          >
            <BellRing className="size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
            <span className="flex-1">
              {t("topsMap.groupingsDrawer.library.updatesBanner", { count: updateCount })}
            </span>
            <Button type="button" size="sm" onClick={() => setTab("subscriptions")}>
              {t("topsMap.groupingsDrawer.library.openSubscriptions")}
            </Button>
          </div>
        )}

        <Tabs
          value={tab}
          onValueChange={(v) => setTab(v as GroupingLibraryTab)}
          className="flex min-h-0 flex-1 flex-col"
        >
          <TabsList className="flex w-full flex-wrap">
            <TabsTrigger value="browse">
              {t("topsMap.groupingsDrawer.library.tabs.browse")}
            </TabsTrigger>
            <TabsTrigger value="mine">{t("topsMap.groupingsDrawer.library.tabs.mine")}</TabsTrigger>
            <TabsTrigger value="subscriptions">
              {t("topsMap.groupingsDrawer.library.tabs.subscriptions")}
              {updateCount > 0 && (
                <span
                  className="ml-1.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[10px] font-semibold text-white"
                  aria-label={t("topsMap.groupingsDrawer.library.updatesCount", {
                    count: updateCount,
                  })}
                >
                  {updateCount}
                </span>
              )}
            </TabsTrigger>
            {isAdmin && (
              <TabsTrigger value="reports">
                {t("topsMap.groupingsDrawer.library.tabs.reports")}
              </TabsTrigger>
            )}
          </TabsList>

          <TabsContent value="browse" className="flex min-h-0 flex-1 flex-col gap-3">
            <BrowseLibraryTab store={store} isAdmin={isAdmin} active={open && tab === "browse"} />
          </TabsContent>

          <TabsContent value="mine" className="min-h-0 flex-1 overflow-y-auto">
            <MyPublishedGroupingsTab store={store} active={open && tab === "mine"} />
          </TabsContent>

          <TabsContent value="subscriptions" className="min-h-0 flex-1 overflow-y-auto">
            <SubscribedGroupingsTab
              store={store}
              active={open && (tab === "subscriptions" || tab === "browse")}
            />
          </TabsContent>

          {isAdmin && (
            <TabsContent value="reports" className="min-h-0 flex-1 overflow-y-auto">
              <GroupingReportsAdminTab />
            </TabsContent>
          )}
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
