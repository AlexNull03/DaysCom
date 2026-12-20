import { spawnSync } from 'node:child_process';
import path from 'node:path';

const executable = process.platform === 'win32'
  ? path.join('.venv', 'Scripts', 'python.exe')
  : path.join('.venv', 'bin', 'python');
const result = spawnSync(executable, ['-m', 'pytest', 'backend/tests'], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
