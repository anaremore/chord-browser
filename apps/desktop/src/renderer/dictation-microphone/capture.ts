/**
 * The microphone's view (S21, main/dictation/microphone.ts): it asks for the microphone once main's port comes, and sends what it
 * hears there: 16 kHz, one channel, 16 bits, a tenth of a second at a time. It's closed when the dictation ends, whatever it's doing.
 *
 * It says six things besides samples: how the microphone is `named`, that it's `open`, that was `finished` all, or why there's none: `refused`, `missing`, `gone`.
 */
const RATE = 16_000;

/** How long it may deliver nothing, and at first: a Bluetooth headset takes a while to switch to calls. As long as main waits (session.ts): a busy computer can be late with it. */
const STALL_MS = 5000;
const FIRST_MS = 5000;

/**
 * A microphone that has stopped without a word. Its worklet goes on all the same, and is given zeros in its place, so only what the
 * track says it has delivered tells. Never by zeros: a quiet room can be that.
 */
function watch(track: MediaStreamTrack & { stats?: { deliveredFrames: number } }, stopped: () => void): void {
  let frames = -1;
  let until = performance.now() + FIRST_MS;
  const timer = setInterval(() => {
    const now = track.stats?.deliveredFrames;
    if (now === undefined) return clearInterval(timer);
    if (now > Math.max(0, frames)) until = performance.now() + STALL_MS;
    frames = now;
    if (performance.now() < until) return;
    clearInterval(timer);
    stopped();
  }, 250);
}

async function listen(port: MessagePort): Promise<void> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, noiseSuppression: true, autoGainControl: true, echoCancellation: false } });
  // Unplugged, taken away by the system, or muted there: it would go on as silence.
  const track = stream.getAudioTracks()[0]!;
  track.onended = track.onmute = () => port.postMessage('gone');
  // No speakers: the worklet runs only while the context's output does, and one that's slow to open, or gone, would be heard as silence.
  const context = new AudioContext({ sampleRate: RATE, sinkId: { type: 'none' } } as AudioContextOptions);
  await context.audioWorklet.addModule('/worklet.js');
  const samples = new AudioWorkletNode(context, 'samples', { numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' });
  // Copied, never transferred: main's end of a port gets nothing of a buffer that's handed over.
  samples.port.onmessage = ({ data }: MessageEvent<Int16Array | 'finished'>) => port.postMessage(data);
  port.onmessage = () => samples.port.postMessage('finish');
  context.createMediaStreamSource(stream).connect(samples);
  port.postMessage({ named: track.label });
  port.postMessage('open');
  // Muted or unplugged before it started: no event says so.
  if (track.muted || track.readyState === 'ended') return port.postMessage('gone');
  watch(track, () => port.postMessage('gone'));
}

window.addEventListener(
  'message',
  ({ ports }) => {
    const port = ports[0]!;
    listen(port).catch((error: unknown) => port.postMessage(error instanceof DOMException && error.name === 'NotAllowedError' ? 'refused' : 'missing'));
  },
  { once: true },
);
