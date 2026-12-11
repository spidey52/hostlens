// the real server under launcher.js: holds ~90 MB
const data = Buffer.alloc(90 * 1024 * 1024, 7);
console.log(`worker ready, holding ${data.length >> 20} MB, Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.demo.sig`);
setInterval(() => console.log('worker heartbeat'), 5000);
