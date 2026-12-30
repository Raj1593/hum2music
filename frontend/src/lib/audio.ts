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

/** Mirrors the container check in backend/app/audio_validation.py. */
export function looksLikeAudio(data: ArrayBuffer): boolean {
  const bytes = new Uint8Array(data.slice(0, 12));
  const text = (start: number, end: number) => String.fromCharCode(...bytes.slice(start, end));
  const head = text(0, 4);
  if (["RIFF", "RF64", "BW64"].includes(head)) return text(8, 12) === "WAVE";
  if (head === "FORM") return ["AIFF", "AIFC"].includes(text(8, 12));
  if (["riff", "fLaC", "OggS", "caff", ".snd", "ADIF"].includes(head)) return true;
  if (text(4, 8) === "ftyp" || text(0, 3) === "ID3" || text(0, 5) === "#!AMR") return true;
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return true;
  return bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0;
}

export function pickRecorderMimeType(): string | undefined {
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
  return candidates.find((type) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(type));
}

export async function blobToArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  return blob.arrayBuffer();
}

export async function blobToWavBlob(blob: Blob): Promise<{ wav: Blob; duration: number; sampleRate: number }> {
  const context = new AudioContext();
  try {
    const buffer = await context.decodeAudioData((await blob.arrayBuffer()).slice(0));
    return {
      wav: encodeMonoWav(buffer),
      duration: buffer.duration,
      sampleRate: buffer.sampleRate,
    };
  } finally {
    await context.close();
  }
}

function encodeMonoWav(buffer: AudioBuffer): Blob {
  const length = buffer.length;
  const mixed = new Float32Array(length);
  const channels = Math.max(1, buffer.numberOfChannels);
  for (let channel = 0; channel < channels; channel += 1) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < length; i += 1) {
      mixed[i] += (data[i] ?? 0) / channels;
    }
  }

  const bytesPerSample = 2;
  const dataSize = length * bytesPerSample;
  const wav = new ArrayBuffer(44 + dataSize);
  const view = new DataView(wav);
  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * bytesPerSample, true);
  view.setUint16(32, bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < length; i += 1) {
    const sample = Math.max(-1, Math.min(1, mixed[i] ?? 0));
    view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
    offset += 2;
  }

  return new Blob([wav], { type: "audio/wav" });
}

function writeAscii(view: DataView, offset: number, text: string) {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}
