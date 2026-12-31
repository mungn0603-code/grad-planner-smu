/** 임시 DB 평가용: PostgREST 앞에서 Supabase 주소(/rest/v1)를 맞추고 인증 머리글을 뺀다. 임시 DB에서만 쓴다. */
import http from 'node:http';
http.createServer((q, s) => {
  const { authorization: _a, apikey: _k, ...headers } = q.headers;
  const r = http.request({ port: 3001, method: q.method, path: q.url.replace('/rest/v1', ''), headers }, x => { s.writeHead(x.statusCode, x.headers); x.pipe(s); });
  r.on('error', () => { s.writeHead(502); s.end(); });
  q.pipe(r);
}).listen(3000);
