/** The microphone's sound, a tenth of a second at a time, as the 16-bit samples the engine takes (S21, main/dictation/microphone.ts). */
declare const registerProcessor: (name: string, processor: new () => unknown) => void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

/** What it's given at a time. */
const BLOCK = 128;
const SIZE = 1600;
/** Once you're done it goes on for this long, 150 ms: what you've just said is still on its way here, longer from a headset. Within main's LAST_MS. */
const TAIL = 2400;

class Samples extends AudioWorkletProcessor {
  private samples = new Int16Array(SIZE);
  private used = 0;
  /** Samples still to come, once you're done. */
  private left: number | null = null;

  constructor() {
    super();
    this.port.onmessage = () => void (this.left ??= TAIL);
  }

  private send(samples: Int16Array<ArrayBuffer>): void {
    this.port.postMessage(samples, [samples.buffer]);
    this.samples = new Int16Array(SIZE);
    this.used = 0;
  }

  process([input]: Float32Array[][]): boolean {
    // That was all. It's still called while the microphone is connected.
    if (this.left !== null && this.left <= 0) return false;
    const heard = input?.[0] ?? [];
    for (const value of heard) {
      this.samples[this.used++] = Math.max(-1, Math.min(1, value)) * 32767;
      if (this.used === SIZE) this.send(this.samples);
    }
    if (this.left === null) return true;
    // With no sound coming, the time passes all the same.
    this.left -= heard.length || BLOCK;
    if (this.left > 0) return true;
    // What's been heard since the last tenth, then that this was all.
    if (this.used > 0) this.send(this.samples.slice(0, this.used));
    this.port.postMessage('finished');
    return false;
  }
}

registerProcessor('samples', Samples);
