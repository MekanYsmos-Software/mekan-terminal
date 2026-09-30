import path from 'path';

interface GpuStatusProvider {
  getGPUFeatureStatus(): Record<string, string>;
}

export interface StoragePaths {
  userData: string;
  sessionData: string;
}

export function getGpuDiagnostics(provider: GpuStatusProvider) {
  const status = provider.getGPUFeatureStatus();
  return {
    gpuCompositing: status.gpu_compositing,
    webgl: status.webgl,
    webgl2: status.webgl2,
  };
}

export function resolveStoragePaths(
  appDataDir: string,
  tempDir: string,
  canWrite: (directory: string) => boolean,
): StoragePaths {
  const preferred = path.join(appDataDir, 'mekan-terminal');
  const userData = canWrite(preferred)
    ? preferred
    : path.join(tempDir, 'mekan-terminal');
  return {
    userData,
    sessionData: path.join(userData, 'Session Data'),
  };
}
