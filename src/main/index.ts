import { app } from 'electron';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { resolveStoragePaths } from './startup-config';

function canWrite(dir: string): boolean {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, '.write-test');
    fs.writeFileSync(probe, '');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

app.setName('mekan-terminal');
const storagePaths = resolveStoragePaths(app.getPath('appData'), os.tmpdir(), canWrite);
canWrite(storagePaths.sessionData);
app.setPath('userData', storagePaths.userData);
app.setPath('sessionData', storagePaths.sessionData);

require('./app-main');
