import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const isWin = process.platform === 'win32';
const tsxBin = path.resolve(
  'node_modules',
  '.bin',
  isWin ? 'tsx.cmd' : 'tsx'
);
const tsxCli = path.resolve('node_modules', 'tsx', 'dist', 'cli.mjs');

const env = {
  ...process.env,
  NODE_ENV: process.env.NODE_ENV || 'production',
};

let child;
if (fs.existsSync(tsxCli)) {
  child = spawn(process.execPath, [tsxCli, 'server.ts'], {
    stdio: 'inherit',
    env,
  });
} else if (fs.existsSync(tsxBin)) {
  child = spawn(tsxBin, ['server.ts'], {
    stdio: 'inherit',
    shell: isWin,
    env,
  });
} else {
  console.error(
    '[run-prod] No se encontró tsx en node_modules. Ejecuta "bun install --frozen-lockfile" antes de iniciar el servidor.'
  );
  process.exit(1);
}

child.on('error', (err) => {
  console.error('[run-prod] No se pudo iniciar el servidor backend con tsx:', err.message);
  process.exit(1);
});

child.on('exit', (code) => {
  process.exit(code ?? 0);
});
