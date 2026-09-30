// Compiles the native WinRT speech-to-text helper (src/native/SttHelper.cs)
// into bin/stt-helper.exe using the .NET Framework C# compiler (csc.exe), which
// ships with every Windows install. No .NET SDK required. The resulting exe is
// bundled by electron-builder via extraResources (see electron-builder.yml).
//
// WinRT types are referenced at compile time from the Windows SDK UnionMetadata
// winmd plus the .NET Framework facade assemblies; at runtime they resolve from
// the OS, so the exe runs on any Windows 10/11 machine.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';

if (process.platform !== 'win32') {
  console.log('[build-helper] Not on Windows; skipping native helper build.');
  process.exit(0);
}

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\//, ''), '..');
const srcFile = path.join(root, 'src', 'native', 'SttHelper.cs');
const outDir = path.join(root, 'bin');
const outExe = path.join(outDir, 'stt-helper.exe');

function fail(msg) {
  console.error('[build-helper] ERROR: ' + msg);
  process.exit(1);
}

const csc = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';
if (!existsSync(csc)) fail('csc.exe not found at ' + csc);
if (!existsSync(srcFile)) fail('source not found at ' + srcFile);

// Pick the highest Windows SDK UnionMetadata version that has Windows.winmd.
const unionBase = 'C:\\Program Files (x86)\\Windows Kits\\10\\UnionMetadata';
if (!existsSync(unionBase)) fail('Windows SDK UnionMetadata not found at ' + unionBase);
const winmd = readdirSync(unionBase)
  .filter((v) => /^\d+\./.test(v))
  .sort()
  .reverse()
  .map((v) => path.join(unionBase, v, 'Windows.winmd'))
  .find(existsSync);
if (!winmd) fail('Windows.winmd not found under ' + unionBase);

// Pick the highest .NET Framework version whose Facades folder exists.
const netfxBase = 'C:\\Program Files (x86)\\Reference Assemblies\\Microsoft\\Framework\\.NETFramework';
if (!existsSync(netfxBase)) fail('.NETFramework reference assemblies not found at ' + netfxBase);
const facadesDir = readdirSync(netfxBase)
  .filter((v) => /^v4\./.test(v))
  .sort()
  .reverse()
  .map((v) => path.join(netfxBase, v, 'Facades'))
  .find(existsSync);
if (!facadesDir) fail('.NETFramework Facades folder not found under ' + netfxBase);

const wrtDll = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\System.Runtime.WindowsRuntime.dll';
if (!existsSync(wrtDll)) fail('System.Runtime.WindowsRuntime.dll not found at ' + wrtDll);

const facadeDlls = readdirSync(facadesDir)
  .filter((f) => f.toLowerCase().endsWith('.dll'))
  .map((f) => path.join(facadesDir, f));

mkdirSync(outDir, { recursive: true });

const rsp = [
  '/nologo',
  '/target:exe',
  '/platform:x64',
  `/out:"${outExe}"`,
  `/reference:"${winmd}"`,
  `/reference:"${wrtDll}"`,
  ...facadeDlls.map((d) => `/reference:"${d}"`),
  `"${srcFile}"`,
].join('\r\n');

const rspPath = path.join(outDir, 'csc.rsp');
writeFileSync(rspPath, rsp, 'utf8');

console.log('[build-helper] winmd:   ' + winmd);
console.log('[build-helper] facades: ' + facadesDir);
console.log('[build-helper] compiling -> ' + outExe);

try {
  const out = execFileSync(csc, ['@' + rspPath], { encoding: 'utf8', stdio: 'pipe' });
  // csc emits a harmless CS1701 version-unification warning; surface anything else.
  const noise = out.split(/\r?\n/).filter((l) => l && !/CS1701|Location of symbol|^Microsoft \(R\)|^Copyright|^This compiler|^\s*$/.test(l));
  if (noise.length) console.log(noise.join('\n'));
} catch (err) {
  console.error(err.stdout || '');
  console.error(err.stderr || '');
  fail('csc failed');
}

if (!existsSync(outExe)) fail('compile produced no output');
console.log('[build-helper] OK');
