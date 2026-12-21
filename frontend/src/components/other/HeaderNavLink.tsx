import { Menu } from "lucide-react";
import type { ReactNode } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Button, buttonVariants } from "@/components/ui/button";

/**
 * A NavLink styled as a ghost button. The link itself is the single focus
 * stop (no nested <button>) and keeps link semantics; `title` shows a tooltip.
 */
export function HeaderNavLink({
  to,
  title,
  className,
  children,
}: {
  to: string;
  title?: string;
  className?: string;
  children: ReactNode;
}) {
  const link = (
    <NavLink to={to} className={buttonVariants({ variant: "ghost", size: "sm", className })}>
      {children}
    </NavLink>
  );
  if (!title) return link;
  return (
    <Tooltip>
      <TooltipTrigger render={link} />
      <TooltipContent>
        <p>{title}</p>
      </TooltipContent>
    </Tooltip>
  );
}
