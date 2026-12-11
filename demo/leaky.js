// leaks ~1.5 MB a second; pm2 restarts it at 250 MB (max_memory_restart), so history shows a saw-tooth
const keep = [];
setInterval(() => {
  keep.push(require("crypto").randomBytes(1.5 * 1024 * 1024)); // random bytes: macOS cannot compress them away
  if (keep.length % 10 === 0) console.log(`cache size: ${keep.length} entries`);
}, 1000);
