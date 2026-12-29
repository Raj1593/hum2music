export type WaveformPeaks = {
  peaks: number[];
  duration: number;
  sampleRate: number;
};

export async function decodeWaveform(data: ArrayBuffer, buckets = 240): Promise<WaveformPeaks> {
  const context = new AudioContext();
  try {
    const buffer = await context.decodeAudioData(data.slice(0));
    const channel = buffer.getChannelData(0);
    const block = Math.max(1, Math.floor(channel.length / buckets));
    const peaks: number[] = [];
    for (let i = 0; i < buckets; i += 1) {
      const start = i * block;
      let max = 0;
      for (let j = 0; j < block && start + j < channel.length; j += 1) {
        max = Math.max(max, Math.abs(channel[start + j] ?? 0));
      }
      peaks.push(max);
    }
    return { peaks, duration: buffer.duration, sampleRate: buffer.sampleRate };
  } finally {
    await context.close();
  }
}

export function pickRecorderMimeType(): string | undefined {
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
  return candidates.find((type) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(type));
}

export async function blobToArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  return blob.arrayBuffer();
}
