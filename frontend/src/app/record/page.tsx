"use client";

import { useEffect, useState } from "react";
import { RecordDeck, type CapturedTake } from "@/components/studio/RecordDeck";
import {
  attachTakeToSession,
  loadActiveSession,
  saveSession,
  type StudioSession,
} from "@/lib/session-store";

export default function RecordPage() {
  const [session, setSession] = useState<StudioSession | null>(null);

  useEffect(() => {
    const stored = loadActiveSession();
    saveSession(stored);
    setSession(stored);
  }, []);

  async function handleTake(captured: CapturedTake) {
    const current = loadActiveSession();
    const next = await attachTakeToSession(current, captured, 0);
    saveSession(next);
    setSession(next);
  }

  return <RecordDeck takes={session?.takes} onTake={(take) => void handleTake(take)} />;
}
