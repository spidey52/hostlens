// Demo services for Hostlens. Run with an isolated PM2_HOME (see the root package.json) so your own pm2 is untouched.
const app = (name, script, extra = {}) => ({ name, script, cwd: __dirname, restart_delay: 2000, ...extra });
module.exports = {
  apps: [
    app('api:3001', 'api.js'),
    app('leaky-worker', 'leaky.js', { max_memory_restart: '250M' }),
    app('crashy-jobs', 'crashy.js'),
    app('chat:6002', 'launcher.js'),
    app('report-cpu', 'cpu.js'),
  ],
};
