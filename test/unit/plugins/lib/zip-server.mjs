// Lane DELTA: a server for the partial downloads (plugins 2.14.1, Rig itself 2.14.2), well-behaved or not.
import http from 'node:http';

/** An HTTP server for one zip at /p.zip; `mode` says how it behaves, `sent` how many bytes of the zip went out. */
export async function zipServer(zip) {
  const s = { mode: 'range', etag: '"one"', sent: 0, asks: [], n: 0 };
  const server = http.createServer((req, res) => {
    if (req.url === '/away.zip') {
      res.writeHead(302, { location: '/p.zip?signed' });
      return res.end();
    }
    s.n += 1;
    const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');
    s.asks.push(`${req.url} ${req.headers.range || 'whole'}`);
    const send = (status, headers, body) => {
      s.sent += body.length;
      res.writeHead(status, { 'content-length': body.length, ...headers });
      res.end(body);
    };
    if (s.mode === 'expires' && req.url === '/p.zip?signed' && s.n === 3) return send(403, {}, Buffer.alloc(0));
    if (s.mode === 'busy' && s.n === 2) return send(503, {}, Buffer.alloc(0));
    if (s.mode === 'gone') return send(404, {}, Buffer.alloc(0));
    if (!m || s.mode === 'whole') return send(200, { etag: s.etag }, zip);
    const [a, b] = [Number(m[1]), Number(m[2])];
    let body = zip.subarray(a, b + 1);
    if (s.mode === 'changes' && s.n > 1) s.etag = '"two"';
    if (req.headers['if-range'] && req.headers['if-range'] !== s.etag && s.mode !== 'mixes') return send(200, { etag: s.etag }, zip);
    if (s.mode === 'lies' && s.n > 1) body = Buffer.from(body.map((x) => x ^ 1)); // the right part by its headers, not by its bytes
    const range = s.mode === 'shifts' && s.n > 1 ? `bytes ${a + 1}-${b + 1}/${zip.length}` : `bytes ${a}-${b}/${zip.length}`;
    const headers = { 'content-range': range, ...(s.mode === 'bare' ? {} : { etag: s.mode === 'mixes' && s.n > 1 ? '"two"' : s.etag }) };
    if ((s.mode === 'drops' && s.n === 2) || (s.mode === 'dead' && s.n > 1)) {
      const half = body.subarray(0, body.length >> 1);
      s.sent += half.length;
      res.writeHead(206, { 'content-length': body.length, ...headers });
      res.write(half, () => setTimeout(() => res.destroy(), 20));
      return undefined;
    }
    if (s.mode === 'slow' && s.n > 1) { // for Cancel
      res.writeHead(206, { 'content-length': body.length, ...headers });
      let at = 0;
      const t = setInterval(() => {
        if (at >= body.length || res.destroyed) { clearInterval(t); return res.end(); }
        s.sent += 16384;
        return res.write(body.subarray(at, at += 16384));
      }, 10);
      return undefined;
    }
    return send(206, headers, body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  s.base = `http://127.0.0.1:${server.address().port}`;
  s.close = () => server.close();
  return s;
}
