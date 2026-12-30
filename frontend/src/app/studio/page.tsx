"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { StudioWorkspace } from "@/components/studio/StudioWorkspace";
import { readActiveProjectId, writeActiveProjectId } from "@/lib/session-store";

function StudioPageInner() {
  const params = useSearchParams();
  const router = useRouter();
  const queryId = params.get("project") ?? undefined;
  const [projectId, setProjectId] = useState<string | undefined>(queryId);
  const [ready, setReady] = useState(Boolean(queryId));

  useEffect(() => {
    if (queryId) {
      writeActiveProjectId(queryId);
      setProjectId(queryId);
      setReady(true);
      return;
    }
    const active = readActiveProjectId();
    if (active) {
      router.replace(`/studio?project=${active}`);
      setProjectId(active);
      setReady(true);
      return;
    }
    setProjectId(undefined);
    setReady(true);
  }, [queryId, router]);

  if (!ready) {
    return <p className="text-sm text-zinc-400">Loading studio…</p>;
  }

  return <StudioWorkspace projectId={projectId} />;
}

export default function StudioPage() {
  return (
    <Suspense fallback={<p className="text-sm text-zinc-400">Loading studio…</p>}>
      <StudioPageInner />
    </Suspense>
  );
}
