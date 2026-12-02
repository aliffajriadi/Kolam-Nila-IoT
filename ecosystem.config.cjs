// pm2 start ecosystem.config.cjs
module.exports = {
  apps: [
    {
      name: 'kolam-server',
      cwd: './apps/server',
      script: 'src/index.ts',
      interpreter: 'node',
      interpreter_args: '--import tsx',
      env: { NODE_ENV: 'production' },
      max_memory_restart: '300M',
      kill_timeout: 5000, // beri waktu flush buffer ke DB saat stop/restart
      time: true,
    },
  ],
};
