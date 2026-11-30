import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/helpers/utils";

type AnimatedHeightProps = {
  children: ReactNode;
  className?: string;
  durationMs?: number;
};

/** Smoothly animates its height whenever the content's height changes (CSS can't transition `height: auto`). */
export function AnimatedHeight({ children, className, durationMs = 300 }: AnimatedHeightProps) {
  const innerRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number>();

  useLayoutEffect(() => {
    const el = innerRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      setHeight(entry.borderBoxSize?.[0]?.blockSize ?? el.offsetHeight);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      className={cn(
        "overflow-hidden transition-[height] ease-in-out motion-reduce:transition-none",
        className,
      )}
      style={{ height, transitionDuration: `${durationMs}ms` }}
    >
      <div ref={innerRef}>{children}</div>
    </div>
  );
}
