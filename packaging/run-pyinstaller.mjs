import { spawnSync } from 'node:child_process';
import path from 'node:path';

const executable = process.platform === 'win32' ? path.join('.venv', 'Scripts', 'python.exe') : path.join('.venv', 'bin', 'python');
const result = spawnSync(executable, ['-m', 'PyInstaller', '--noconfirm', '--clean', '--distpath', 'packaging/dist', '--workpath', 'packaging/work', 'packaging/dayscom-backend.spec'], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
