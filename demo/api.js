// steady service: a small HTTP server that logs a line every 2 s
const http = require('http');
console.log('starting api, DATABASE_URL=postgres://app:SuperSecret123@10.0.0.5:5432/mds');
http.createServer((_, res) => res.end('ok')).listen(0);
let n = 0;
setInterval(() => console.log(`GET /api/orders 200 ${(Math.random() * 40 + 5).toFixed(1)}ms  #${++n}`), 2000);
setInterval(() => console.error('warn: slow query on orders (812 ms)'), 15000);
