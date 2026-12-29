import { HTMLAttributes } from "react";
import { cn } from "@/lib/cn";

export function Panel({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("rounded-xl border border-zinc-800/90 bg-studio-panel shadow-[0_0_0_1px_rgba(255,255,255,0.02)]", className)}
      {...props}
    />
  );
}
