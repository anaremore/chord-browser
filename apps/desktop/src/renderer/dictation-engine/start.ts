/**
 * The engine page's only script (S21, main/dictation/page.ts): starts the worker and passes main's port on. Everything else is
 * in the worker, since it has no document: a document can ask for a name to be looked up, whatever the page's walls say.
 */
const worker = new Worker('/engine.js', { type: 'module', name: 'engine' });

/** Main's port, here until the worker says it's up: one sent to a worker whose script is broken would never close. */
const port = new Promise<MessagePort>((resolve) => window.addEventListener('message', (event) => resolve(event.ports[0]!), { once: true }));

worker.addEventListener('message', () => void port.then((main) => worker.postMessage('port', [main])), { once: true });
// It couldn't be read, or something in it wasn't caught. A closed port is a crash to main, so nobody waits for nothing.
worker.addEventListener('error', () => {
  worker.terminate();
  void port.then((main) => main.close());
});
