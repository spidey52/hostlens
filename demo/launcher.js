// like "bun start": a small launcher whose child is the real server. pm2's own mem column only sees the launcher.
const { spawn } = require('child_process');
const child = spawn(process.execPath, [require('path').join(__dirname, 'worker.js')], { stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 1));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => child.kill(s));
