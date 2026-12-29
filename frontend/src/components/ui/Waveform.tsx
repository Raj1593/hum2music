"use client";

import { useEffect, useRef } from "react";

type Props = {
  peaks: number[];
  color?: string;
  label: string;
};

export function Waveform({ peaks, color = "#f59e0b", label }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    const { width, height } = canvas;
    context.clearRect(0, 0, width, height);
    context.fillStyle = "#09090b";
    context.fillRect(0, 0, width, height);
    if (peaks.length === 0) return;
    const mid = height / 2;
    const barWidth = width / peaks.length;
    context.fillStyle = color;
    peaks.forEach((peak, index) => {
      const amp = Math.max(1, peak * (height * 0.9));
      context.fillRect(index * barWidth, mid - amp / 2, Math.max(1, barWidth - 0.5), amp);
    });
  }, [peaks, color]);

  return (
    <canvas
      ref={canvasRef}
      width={960}
      height={120}
      role="img"
      aria-label={label}
      className="h-28 w-full rounded-lg border border-zinc-800 bg-zinc-950"
    />
  );
}
