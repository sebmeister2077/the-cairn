import { Loader2 } from "lucide-react";


export function LoadingRow({ text = "Loading…" }: { text?: string }) {
  return (
    <div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
      <Loader2 className="size-4 animate-spin" /> {text}
    </div>
  );
}