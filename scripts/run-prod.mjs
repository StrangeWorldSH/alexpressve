import { spawn } from 'node:child_process';
import path from 'node:path';

const isWin = process.platform === 'win32';
const tsxBin = path.resolve(
  'node_modules',
  '.bin',
  isWin ? 'tsx.cmd' : 'tsx'
);

const child = spawn(tsxBin, ['server.ts'], {
  stdio: 'inherit',
  shell: isWin,
  env: {
    ...process.env,
    NODE_ENV: process.env.NODE_ENV || 'production',
  },
});

child.on('exit', (code) => {
  process.exit(code ?? 0);
});
