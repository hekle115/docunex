// Genera el icono de DocuOrd (PNG e ICO) sin herramientas externas.
import { createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';

function draw(size) {
  const c = createCanvas(size, size), g = c.getContext('2d'), s = size / 256;
  const r = 48 * s;
  // Fondo con degradado índigo → violeta
  const bg = g.createLinearGradient(0, 0, size, size);
  bg.addColorStop(0, '#4f46e5'); bg.addColorStop(1, '#7c3aed');
  g.fillStyle = bg;
  g.beginPath(); g.roundRect(8 * s, 8 * s, 240 * s, 240 * s, r); g.fill();
  // Pestaña de carpeta translúcida y hoja blanca
  g.fillStyle = 'rgba(255,255,255,0.55)';
  g.beginPath(); g.roundRect(56 * s, 52 * s, 80 * s, 36 * s, 10 * s); g.fill();
  g.fillStyle = '#ffffff';
  g.beginPath(); g.roundRect(56 * s, 72 * s, 144 * s, 132 * s, 14 * s); g.fill();
  g.fillStyle = '#4f46e5';
  g.font = `bold ${104 * s}px sans-serif`;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('D', 128 * s, 142 * s);
  return c.toBuffer('image/png');
}

const sizes = [256, 64, 48, 32, 16];
const pngs = sizes.map(draw);
// ICO con imágenes PNG dentro (válido desde Windows Vista).
const header = Buffer.alloc(6 + 16 * sizes.length);
header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4);
let offset = header.length;
sizes.forEach((sz, i) => {
  const e = 6 + 16 * i;
  header.writeUInt8(sz >= 256 ? 0 : sz, e); header.writeUInt8(sz >= 256 ? 0 : sz, e + 1);
  header.writeUInt16LE(1, e + 4); header.writeUInt16LE(32, e + 6);
  header.writeUInt32LE(pngs[i].length, e + 8); header.writeUInt32LE(offset, e + 12);
  offset += pngs[i].length;
});
writeFileSync(new URL('../build/icon.ico', import.meta.url), Buffer.concat([header, ...pngs]));
writeFileSync(new URL('../build/icon.png', import.meta.url), draw(512));
console.log('Iconos creados en desktop/build');
