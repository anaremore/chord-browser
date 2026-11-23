/**
 * Full-window 1920x1080 WebM screen recorder inside the Linux Xvfb container.
 *
 * Chord composes multiple WebContentsViews (shell, web page, popover cards,
 * Peek overlay) plus separate windows (Settings). Playwright's built-in
 * `recordVideo` only captures one WebContents, so this helper captures the
 * whole Xvfb desktop via Electron's `desktopCapturer` + `MediaRecorder` inside
 * a hidden BrowserWindow (`show: false`), streaming VP8/VP9 WebM chunks to a
 * local HTTP endpoint on 127.0.0.1 and straight to disk.
 */
import { createWriteStream, mkdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname } from 'node:path';
import type { ElectronApplication } from '@playwright/test';

export interface RecordingHandle {
  stop(): Promise<void>;
}

const RECORDER_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Chord Video Recorder</title></head>
<body>
<script>
(() => {
  let recorder = null;
  let stream = null;
  let pending = Promise.resolve();
  let stopped = null;

  async function postChunk(blob) {
    const buf = await blob.arrayBuffer();
    if (!buf.byteLength) return;
    await fetch('/chunk', { method: 'POST', body: buf });
  }

  window.__startRecording = async ({ sourceId, width, height, fps, bps }) => {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        mandatory: {
          chromeMediaSource: 'desktop',
          chromeMediaSourceId: sourceId,
          minWidth: width,
          maxWidth: width,
          minHeight: height,
          maxHeight: height,
          minFrameRate: fps,
          maxFrameRate: fps,
        },
      },
    });
    const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
      ? 'video/webm;codecs=vp9'
      : MediaRecorder.isTypeSupported('video/webm;codecs=vp8')
        ? 'video/webm;codecs=vp8'
        : 'video/webm';
    recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: bps });
    stopped = new Promise((resolve, reject) => {
      recorder.onerror = (e) => reject(e.error || new Error('MediaRecorder error'));
      recorder.onstop = () => resolve();
    });
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        pending = pending.then(() => postChunk(ev.data));
      }
    };
    recorder.start(250);
    return { mimeType };
  };

  window.__stopRecording = async () => {
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop();
      await stopped;
    }
    await pending;
    if (stream) {
      for (const track of stream.getTracks()) track.stop();
      stream = null;
    }
  };
})();
</script>
</body>
</html>`;

export async function startScreenRecording(
  app: ElectronApplication,
  outputPath: string,
  { width = 1920, height = 1080, fps = 30, bps = 6_000_000 } = {},
): Promise<RecordingHandle> {
  mkdirSync(dirname(outputPath), { recursive: true });
  const fileStream = createWriteStream(outputPath);

  const server: Server = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/recorder') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(RECORDER_HTML);
      return;
    }
    if (req.method === 'POST' && req.url === '/chunk') {
      req.on('data', (chunk: Buffer) => fileStream.write(chunk));
      req.on('end', () => {
        res.writeHead(204);
        res.end();
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  const recorderUrl = `http://127.0.0.1:${port}/recorder`;

  const info = await app.evaluate(
    async ({ BrowserWindow, desktopCapturer, session }, opts) => {
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } });
      const source = sources[0];
      if (!source) throw new Error('desktopCapturer returned no screen source');

      const ses = session.fromPartition('chord-video-recorder');
      ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(true));
      ses.setPermissionCheckHandler(() => true);

      const win = new BrowserWindow({
        show: false,
        skipTaskbar: true,
        focusable: false,
        width: 320,
        height: 200,
        webPreferences: {
          session: ses,
          backgroundThrottling: false,
          contextIsolation: false,
          nodeIntegration: false,
        },
      });
      (globalThis as Record<string, unknown>).__chordVideoRecorderWin = win;

      await win.loadURL(opts.recorderUrl);
      const result = await win.webContents.executeJavaScript(
        `window.__startRecording(${JSON.stringify({ sourceId: source.id, width: opts.width, height: opts.height, fps: opts.fps, bps: opts.bps })})`,
      );
      return { sourceId: source.id, ...result };
    },
    { recorderUrl, width, height, fps, bps },
  );

  console.log(`[video] recording ${outputPath} (${info.mimeType}, ${width}x${height}@${fps}fps)`);

  let finished = false;
  return {
    async stop() {
      if (finished) return;
      finished = true;
      try {
        await app.evaluate(async () => {
          const g = globalThis as Record<string, unknown>;
          const win = g.__chordVideoRecorderWin as Electron.BrowserWindow | undefined;
          if (!win || win.isDestroyed()) return;
          try {
            await win.webContents.executeJavaScript('window.__stopRecording()');
          } finally {
            win.destroy();
            delete g.__chordVideoRecorderWin;
          }
        });
      } finally {
        await new Promise<void>((done) => fileStream.end(() => done()));
        await new Promise<void>((done) => server.close(() => done()));
      }
    },
  };
}
