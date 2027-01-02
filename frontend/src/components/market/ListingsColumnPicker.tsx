import { Columns3 } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  OPTIONAL_LISTINGS_COLUMNS,
  hideAllListingsColumns,
  toggleListingsColumn,
  type ListingsExtraColumn,
} from "@/hooks/useListingsColumns";

export function ListingsColumnPicker({
  shown,
  hasHome,
}: {
  shown: ListingsExtraColumn[];
  hasHome: boolean;
}) {
  return (
    <Popover>
      <PopoverTrigger render={<Button variant="outline" size="sm" className="gap-1.5" />}>
        <Columns3 className="size-4" />
        Columns
        {shown.length > 0 ? (
          <span className="text-xs text-muted-foreground">+{shown.length}</span>
        ) : null}
      </PopoverTrigger>
      <PopoverContent side="bottom" align="end" className="w-60 p-1">
        {OPTIONAL_LISTINGS_COLUMNS.map((c) => (
          <label
            key={c.key}
            className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted/60"
          >
            <Checkbox
              checked={shown.includes(c.key)}
              onCheckedChange={() => toggleListingsColumn(c.key)}
            />
            {c.label}
          </label>
        ))}
        {!hasHome ? (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">
            Distance, delivery cost and travel time need a home position — set one on the Web Map.
          </p>
        ) : null}
        {shown.length > 0 ? (
          <Button
            variant="ghost"
            size="sm"
            className="mt-1 h-7 w-full text-xs text-muted-foreground"
            onClick={hideAllListingsColumns}
          >
            Hide extra columns
          </Button>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
