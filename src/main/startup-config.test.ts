import { describe, expect, it } from 'vitest';
import { getGpuDiagnostics, resolveStoragePaths } from './startup-config';

describe('startup configuration', () => {
  it('reports GPU state using the Electron 33 feature-status API', () => {
    const diagnostics = getGpuDiagnostics({
      getGPUFeatureStatus: () => ({
        gpu_compositing: 'enabled',
        webgl: 'enabled',
        webgl2: 'enabled',
      }),
    });

    expect(diagnostics).toEqual({
      gpuCompositing: 'enabled',
      webgl: 'enabled',
      webgl2: 'enabled',
    });
  });

  it('keeps Chromium session data in a dedicated directory', () => {
    const paths = resolveStoragePaths(
      'C:\\Users\\tester\\AppData\\Roaming',
      'C:\\Temp',
      () => true,
    );

    expect(paths).toEqual({
      userData: 'C:\\Users\\tester\\AppData\\Roaming\\mekan-terminal',
      sessionData: 'C:\\Users\\tester\\AppData\\Roaming\\mekan-terminal\\Session Data',
    });
  });

  it('keeps user and session data together when falling back to temp storage', () => {
    const paths = resolveStoragePaths(
      'C:\\Users\\tester\\AppData\\Roaming',
      'C:\\Temp',
      (directory) => directory.startsWith('C:\\Temp'),
    );

    expect(paths).toEqual({
      userData: 'C:\\Temp\\mekan-terminal',
      sessionData: 'C:\\Temp\\mekan-terminal\\Session Data',
    });
  });
});
