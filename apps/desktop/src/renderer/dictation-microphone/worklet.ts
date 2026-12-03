/** The microphone's sound, a tenth of a second at a time, as the 16-bit samples the engine takes (S21, main/dictation/microphone.ts). */
declare const registerProcessor: (name: string, processor: new () => unknown) => void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

const SIZE = 1600;

class Samples extends AudioWorkletProcessor {
  private samples = new Int16Array(SIZE);
  private used = 0;

  constructor() {
    super();
    // Done: what's been heard since the last tenth, then that this was all.
    this.port.onmessage = () => {
      if (this.used > 0) this.send(this.samples.slice(0, this.used));
      this.port.postMessage('finished');
    };
  }

  private send(samples: Int16Array<ArrayBuffer>): void {
    this.port.postMessage(samples, [samples.buffer]);
    this.samples = new Int16Array(SIZE);
    this.used = 0;
  }

  process([input]: Float32Array[][]): boolean {
    for (const value of input?.[0] ?? []) {
      this.samples[this.used++] = Math.max(-1, Math.min(1, value)) * 32767;
      if (this.used === SIZE) this.send(this.samples);
    }
    return true;
  }
}

registerProcessor('samples', Samples);
