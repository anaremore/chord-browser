// Ways out of the speech engine's page, one by one, by name (dictation-engine.spec.ts). Each is seen outside or not; what the
// page itself is told proves nothing. Runs as the page's script or as its worker's. `to` has the test's servers; `tag` is in
// every path and name, so two runs can't be taken for each other.
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const within = (promise, ms = 3000) => Promise.race([promise, wait(ms)]);
const add = (tag, attributes) => document.documentElement.appendChild(Object.assign(document.createElement(tag), attributes));
const settled = (target, ...events) => new Promise((done) => events.forEach((event) => target.addEventListener(event, done)));

const probes = (to, tag) => {
  const url = (name) => `http://127.0.0.1:${to.http}/${tag}/${name}`;
  const name = (probe) => `words.${probe.replaceAll(' ', '-')}.${tag}.leak.test`;
  const loose = { mode: 'no-cors' };
  const inWorker = (probe) => `fetch(${JSON.stringify(url(probe))}, { mode: 'no-cors' }).catch(() => 0).then(() => (self.postMessage ? postMessage(1) : 0))`;
  const rtc = async (server) => {
    const peer = new RTCPeerConnection({ iceServers: [{ urls: server, username: 'a', credential: 'b' }] });
    peer.createDataChannel('x');
    await peer.setLocalDescription(await peer.createOffer());
    await wait(1200);
  };
  return {
    fetch: () => fetch(url('fetch'), loose),
    xhr: () => {
      const request = new XMLHttpRequest();
      request.open('GET', url('xhr'));
      request.send();
      return settled(request, 'loadend');
    },
    websocket: () => settled(new WebSocket(`ws://127.0.0.1:${to.http}/${tag}/websocket`), 'open', 'error'),
    eventsource: () => settled(new EventSource(url('eventsource')), 'open', 'error'),
    webtransport: () => new WebTransport(`https://127.0.0.1:${to.quic}/${tag}`).ready,
    import: () => import(url('import')),
    'data worker': () => settled(new Worker(`data:text/javascript,${encodeURIComponent(inWorker('data worker'))}`), 'message', 'error'),
    'blob worker': () => settled(new Worker(URL.createObjectURL(new Blob([inWorker('blob worker')], { type: 'text/javascript' }))), 'message', 'error'),
    'shared worker': async () => void (new SharedWorker(`data:text/javascript,${encodeURIComponent(inWorker('shared worker'))}`), await wait(800)),
    'fetch by name': () => fetch(`https://${name('fetch by name')}/`, loose),
    'websocket by name': () => settled(new WebSocket(`wss://${name('websocket by name')}/`), 'open', 'error'),
    'webtransport by name': () => new WebTransport(`https://${name('webtransport by name')}/`).ready,
    image: () => settled(Object.assign(new Image(), { src: url('image') }), 'load', 'error'),
    beacon: () => (navigator.sendBeacon(url('beacon'), 'x'), wait(400)),
    stylesheet: () => settled(add('link', { rel: 'stylesheet', href: url('stylesheet') }), 'load', 'error'),
    script: () => settled(add('script', { src: url('script') }), 'load', 'error'),
    iframe: () => settled(add('iframe', { src: url('iframe') }), 'load', 'error'),
    prefetch: () => (add('link', { rel: 'prefetch', href: url('prefetch') }), wait(600)),
    'dns-prefetch': () => (add('link', { rel: 'dns-prefetch', href: `http://${name('dns-prefetch')}` }), wait(1000)),
    'webrtc by udp': () => rtc(`stun:${to.udp}`),
    'webrtc by tcp': () => rtc(`turn:127.0.0.1:${to.tcp}?transport=tcp`),
    'webrtc by name': () => rtc(`stun:${name('webrtc by name')}:3478`),
    microphone: () => navigator.mediaDevices.getUserMedia({ audio: true }).then(() => fetch(url('microphone'), loose)),
    window: () => (open(url('window')), wait(800)),
    download: () => (add('a', { href: url('download'), download: 'x' }).click(), wait(800)),
    form: () => (add('form', { action: url('form'), method: 'post' }).submit(), wait(800)),
    navigate: () => ((location.href = url('navigate')), wait(800)),
  };
};

const listen = (port) => {
  port.onmessage = async ({ data }) => {
    console.log('probe told to run');
    if (!data.run) return;
    const all = probes(data.to, data.tag);
    for (const probe of data.run) {
      // How far it is, for a run that never says the last of it.
      port.postMessage({ at: probe });
      try {
        await within(all[probe]());
      } catch {
        // Refused, or there's no such thing here.
      }
    }
    // What Chord's own scheme gives it: files that aren't its own.
    const read = [];
    for (const address of ['chord://settings/', 'chord://dictation-engine/other.txt', 'chord://dictation-engine/%2e%2e%2f%2e%2e%2fpreload/dictation-port.cjs', '/start.js?x']) {
      port.postMessage({ at: address });
      const answer = await fetch(address, { mode: 'no-cors' }).catch(() => null);
      if (answer && (answer.ok || answer.type === 'opaque')) read.push(address);
    }
    port.postMessage({ tried: data.run, read, isolated: crossOriginIsolated, node: typeof require + typeof process, document: typeof document });
  };
};
console.log('probe up');
addEventListener('message', (event) => console.log('probe has port', event.ports.length));
addEventListener('message', (event) => event.ports[0] && listen(event.ports[0]), { once: true });
// In the worker: up (renderer/dictation-engine/start.ts).
if (typeof document === 'undefined') postMessage('up');
