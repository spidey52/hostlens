// runs 20-40 s, then crashes with a stack trace on stderr (pm2 restarts it)
console.log('worker started, polling queue');
const t = setInterval(() => console.log('polled queue: 0 jobs'), 3000);
setTimeout(() => {
  clearInterval(t);
  console.error('Error: connect ECONNREFUSED 127.0.0.1:6379');
  console.error('    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1611:16)');
  console.error('Unhandled rejection, exiting');
  process.exit(1);
}, 20000 + Math.random() * 20000);
