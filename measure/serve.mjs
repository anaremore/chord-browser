import { createReadStream, statSync } from 'node:fs'; import { createServer } from 'node:http'; import { join } from 'node:path';
const [dir, rate] = [process.argv[2], Number(process.argv[3])];
createServer(async (q, r) => { const p = join(dir, q.url.slice(1)); r.writeHead(200, { 'content-length': statSync(p).size }); const t = Date.now(); let n = 0;
  for await (const b of createReadStream(p, { highWaterMark: 1 << 18 })) { if (!r.write(b)) await new Promise((d) => r.once('drain', d)); n += b.length; if (rate) await new Promise((d) => setTimeout(d, Math.max(0, n / rate / 1000 - (Date.now() - t)))); } r.end(); }).listen(0, '127.0.0.1', function () { console.log(this.address().port); });
