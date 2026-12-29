"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { StudioWorkspace } from "@/components/studio/StudioWorkspace";

function StudioPageInner() {
  const params = useSearchParams();
  const projectId = params.get("project") ?? undefined;
  return <StudioWorkspace projectId={projectId} />;
}

export default function StudioPage() {
  return (
    <Suspense fallback={<p className="text-sm text-zinc-400">Loading studio…</p>}>
      <StudioPageInner />
    </Suspense>
  );
}
