import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { IDENTITY_OPTIONS, type UsageIdentity } from "./identity";

export function IdentityToggle({
  value,
  onChange,
}: {
  value: UsageIdentity;
  onChange: (next: UsageIdentity) => void;
}) {
  return (
    <Tabs value={value} onValueChange={(v) => onChange(v as UsageIdentity)}>
      <TabsList>
        {IDENTITY_OPTIONS.map((o) => (
          <TabsTrigger key={o.value} value={o.value} title={o.hint}>
            {o.label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
