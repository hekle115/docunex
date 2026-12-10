// Prepara DocuOrd para Windows: empaqueta el código, instala lo necesario para Windows y crea el instalador.
// Uso: node scripts/build.mjs            → desktop/release/DocuOrd-Setup-<versión>.exe
//      node scripts/build.mjs --bundle-only → solo desktop/stage (para probar en este equipo)
import { build } from 'esbuild';
import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.resolve(desktop, '..');
const stage = path.join(desktop, 'stage');
const bundleOnly = process.argv.includes('--bundle-only');
const pkg = JSON.parse(readFileSync(path.join(desktop, 'package.json'), 'utf8'));
const versionOf = name => JSON.parse(readFileSync(path.join(root, 'node_modules', name, 'package.json'), 'utf8')).version;

// Paquetes con WebAssembly, binarios o modelos: van como dependencias reales, no dentro del paquete JS.
const EXTERNAL = ['@electric-sql/pglite', 'tesseract.js', '@tesseract.js-data/spa', '@napi-rs/canvas', 'unpdf'];

if (!existsSync(path.join(root, 'web', 'dist', 'index.html'))) throw new Error('Falta web/dist: ejecuta antes «npm -w web run build»');

rmSync(stage, { recursive: true, force: true });
mkdirSync(path.join(stage, 'dist'), { recursive: true });

await build({
  entryPoints: [path.join(desktop, 'src', 'main.ts')],
  outfile: path.join(stage, 'dist', 'main.mjs'),
  bundle: true, platform: 'node', format: 'esm', target: 'node22', sourcemap: 'linked',
  external: ['electron', 'pg-native', ...EXTERNAL],
  banner: { js: "import { createRequire as __docuordRequire } from 'node:module'; globalThis.require ??= __docuordRequire(import.meta.url);" },
  logLevel: 'warning',
});
await build({
  entryPoints: [path.join(desktop, 'src', 'preload.cts')],
  outfile: path.join(stage, 'dist', 'preload.cjs'),
  bundle: true, platform: 'node', format: 'cjs', external: ['electron'], logLevel: 'warning',
});

cpSync(path.join(root, 'web', 'dist'), path.join(stage, 'web'), { recursive: true });
cpSync(path.join(root, 'server', 'migrations'), path.join(stage, 'migrations'), { recursive: true });
cpSync(path.join(desktop, 'build'), path.join(stage, 'build'), { recursive: true });

const electronVersion = versionOf('electron');
writeFileSync(path.join(stage, 'package.json'), JSON.stringify({
  name: 'docuord',
  productName: 'DocuOrd',
  version: pkg.version,
  description: 'DocuOrd Document Management Platform',
  author: 'DocuOrd',
  type: 'module',
  main: 'dist/main.mjs',
  dependencies: Object.fromEntries(EXTERNAL.map(n => [n, versionOf(n)])),
  build: {
    appId: 'es.docuord.personal',
    productName: 'DocuOrd',
    electronVersion,
    directories: { output: path.join(desktop, 'release'), buildResources: 'build' },
    files: ['dist/**', 'web/**', 'migrations/**', 'build/**', 'node_modules/**', 'package.json'],
    asar: false,
    npmRebuild: false,
    win: { target: [{ target: 'dir', arch: ['x64'] }], icon: 'build/icon.ico', signAndEditExecutable: false },
  },
}, null, 2));

const run = (cmd, cwd = stage) => { console.log(`> ${cmd}`); execSync(cmd, { cwd, stdio: 'inherit' }); };
run('npm install --omit=dev --no-audit --no-fund --no-package-lock --install-links');

if (!bundleOnly) {
  // El lienzo para dibujar las páginas escaneadas es un binario: se pone el de Windows y se quita el de este sistema.
  const canvas = versionOf('@napi-rs/canvas');
  run(`npm install --no-save --force --no-audit --no-fund --no-package-lock @napi-rs/canvas-win32-x64-msvc@${canvas}`);
  for (const other of ['canvas-linux-x64-gnu', 'canvas-linux-x64-musl', 'canvas-darwin-arm64', 'canvas-darwin-x64', 'canvas-linux-arm64-gnu', 'canvas-linux-arm64-musl']) {
    rmSync(path.join(stage, 'node_modules', '@napi-rs', other), { recursive: true, force: true });
  }
  // Solo hace falta un modelo de OCR (el preciso).
  rmSync(path.join(stage, 'node_modules', '@tesseract.js-data', 'spa', '4.0.0'), { recursive: true, force: true });
  // electron-builder solo prepara la carpeta del programa; el instalador lo hace makensis directamente,
  // que funciona en Linux sin Wine.
  run(`npx --prefix "${root}" electron-builder --win dir --x64 --projectDir "${stage}"`, root);
  const appDir = path.join(desktop, 'release', 'win-unpacked');
  await setExeResources(path.join(appDir, 'DocuOrd.exe'), path.join(desktop, 'build', 'icon.ico'), pkg.version);
  const out = path.join(desktop, 'release', `DocuOrd-Setup-${pkg.version}.exe`);
  run(`makensis -V2 -DAPP_DIR="${appDir}" -DVERSION="${pkg.version}" -DOUT_FILE="${out}" installer.nsi`, path.join(desktop, 'build'));
  console.log(`\nInstalador listo: ${out}`);
}

/** Pone el icono y los datos de versión en el .exe (sin Wine: resedit es JavaScript puro). */
async function setExeResources(exe, icoFile, version) {
  const ResEdit = await import('resedit');
  const PE = await import('pe-library');
  const data = readFileSync(exe);
  const pe = PE.NtExecutable.from(data, { ignoreCert: true });
  const res = PE.NtExecutableResource.from(pe);
  const ico = ResEdit.Data.IconFile.from(readFileSync(icoFile));
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const groupId = groups[0]?.id ?? 1;
  const lang = groups[0]?.lang ?? 1033;
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, groupId, lang, ico.icons.map(i => i.data));
  const vi = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0] ?? ResEdit.Resource.VersionInfo.createEmpty();
  const [a, b, c] = version.split('.').map(Number);
  vi.setFileVersion(a, b, c, 0, 1033);
  vi.setProductVersion(a, b, c, 0, 1033);
  vi.setStringValues({ lang: 1033, codepage: 1200 }, {
    ProductName: 'DocuOrd', FileDescription: 'DocuOrd', CompanyName: 'DocuOrd', OriginalFilename: 'DocuOrd.exe',
    InternalName: 'DocuOrd', LegalCopyright: 'DocuOrd', FileVersion: version, ProductVersion: version,
  });
  vi.outputToResourceEntries(res.entries);
  res.outputResource(pe);
  writeFileSync(exe, Buffer.from(pe.generate()));
  console.log('> icono y versión puestos en', path.basename(exe));
}
