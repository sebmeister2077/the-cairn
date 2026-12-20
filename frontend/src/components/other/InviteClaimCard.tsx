import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";

export type InviteClaim = {
  token: string;
  status: "pending" | "error";
  error?: string | undefined;
};
type Props = {
  inviteClaim: InviteClaim;
  setInviteClaim: (inviteClaim: InviteClaim | null) => void;
};

export function InviteClaimCard({ inviteClaim, setInviteClaim }: Props) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>{inviteClaim.status === "error" ? "Setup failed" : "Setting up…"}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {inviteClaim.status === "pending" && (
            <p className="text-sm text-muted-foreground text-center py-2">
              One moment while we get you ready…
            </p>
          )}
          {inviteClaim.status === "error" && (
            <>
              <p className="text-sm text-destructive">{inviteClaim.error}</p>
              <p className="text-xs text-muted-foreground">
                Please try refreshing the page, or contact an administrator if the problem persists.
              </p>
              <Button variant="outline" onClick={() => setInviteClaim(null)} className="w-full">
                Close
              </Button>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
