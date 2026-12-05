/**
 * A speech model's request, in a session of its own (S21 slice 4; threat-checklist.md, D3 and D4): nothing kept, no cookie sent or taken, no
 * referrer, and its redirects not followed, which fetch-file.ts does. Chord's proxy has it as it has every session (proxy.ts).
 */
import { Readable } from 'node:stream';
import { net, type Session } from 'electron';
import type { Answer, Ask } from './fetch-file';

export const askIn =
  (ses: Session): Ask =>
  (url, from, signal) =>
    new Promise<Answer>((resolve, reject) => {
      const request = net.request({ url, session: ses, redirect: 'manual', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
      const drop = () => request.abort();
      // For as long as it goes on: before it's answered, too. (`close` is no end of it: Electron says that as the request has been sent.)
      const stop = () => {
        drop();
        reject(new Error('stopped'));
      };
      if (signal.aborted) return stop();
      signal.addEventListener('abort', stop, { once: true });
      // The file's own bytes: its size and place in it are counted.
      request.setHeader('Accept-Encoding', 'identity');
      if (from > 0) request.setHeader('Range', `bytes=${from}-`);
      request.on('redirect', (status, _method, location) => resolve({ status, header: (name) => (name === 'location' ? location : null), body: Readable.from([]), drop }));
      request.on('response', (response) => {
        const header = (name: string) => {
          const value = response.headers[name];
          return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
        };
        resolve({ status: response.statusCode, header, body: response as unknown as AsyncIterable<Uint8Array>, drop });
      });
      request.on('error', reject);
      request.end();
    });
