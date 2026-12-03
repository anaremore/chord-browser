/**
 * A second and a half of a made-up voice, for the build's check and the tests: a buzz whose pitch falls, through the mouth's resonances for
 * four vowels, with a breath between them. Nobody's recording. The detector is 0.97 sure of it, and 0.81 with it 30 dB softer.
 */
const RATE = 16_000;
const VOWELS = [[730, 1090, 2440], [270, 2290, 3010], [570, 840, 2410], [530, 1840, 2480]] as const;
const A_SECOND = 4;

/** `softer`: by so many dB. */
export function aVoice(softer = 0): Int16Array {
  const sound = new Float64Array(1.5 * RATE);
  let phase = 0;
  let seed = 7;
  for (let i = 0; i < sound.length; i++) {
    const t = i / RATE;
    phase += (150 - 25 * t + 8 * Math.sin(30 * t)) / RATE;
    const buzz = phase >= 1 ? 1 : 0;
    phase -= buzz;
    seed = (seed * 16807) % 2147483647;
    sound[i] = (buzz + 0.02 * (seed / 2147483647 - 0.5)) * Math.max(0.02, Math.sin(Math.PI * Math.min(1, ((t * A_SECOND) % 1) / 0.8)));
  }
  for (let band = 0; band < 3; band++) {
    let last = 0;
    let before = 0;
    const narrow = Math.exp((-Math.PI * (60 + 40 * band)) / RATE);
    for (let i = 0; i < sound.length; i++) {
      const hertz = VOWELS[Math.floor((i / RATE) * A_SECOND) % VOWELS.length]![band]!;
      const value = sound[i]! + 2 * narrow * Math.cos((2 * Math.PI * hertz) / RATE) * last - narrow * narrow * before;
      before = last;
      last = value;
      sound[i] = value;
    }
  }
  const loudest = sound.reduce((most, value) => Math.max(most, Math.abs(value)), 0);
  return Int16Array.from(sound, (value) => (value / loudest) * 12_000 * 10 ** (-softer / 20));
}
