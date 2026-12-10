// PDF «escaneado» de prueba: una página que es solo una imagen JPEG con texto, como la de una copiadora.
import { createCanvas } from '@napi-rs/canvas';

export function makeScannedPdf(lines: string[], title = 'FACTURA Nº 2026-0457'): Buffer {
const W = 1240, H = 1754; // A4 a 150 ppp
const c = createCanvas(W, H); const g = c.getContext('2d');
g.fillStyle = '#f7f7f2'; g.fillRect(0, 0, W, H);
g.fillStyle = '#111'; g.font = 'bold 44px sans-serif'; g.fillText(title, 100, 160);
g.font = '32px sans-serif';
lines.forEach((l, i) => g.fillText(l, 100, 260 + i * 60));
const jpg = c.toBuffer('image/jpeg', 80);
const parts: Buffer[] = []; const offs: number[] = []; let len = 0;
const push = (b: Buffer | string) => { const x = typeof b === 'string' ? Buffer.from(b, 'latin1') : b; parts.push(x); len += x.length; };
push('%PDF-1.4\n');
const content = `q 595 0 0 842 0 0 cm /Im0 Do Q`;
const objs: (string | Buffer)[][] = [
  ['<< /Type /Catalog /Pages 2 0 R >>'], ['<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
  ['<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /XObject << /Im0 5 0 R >> >> >>'],
  [`<< /Length ${content.length} >>\nstream\n${content}\nendstream`],
  [`<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`, jpg, '\nendstream'],
];
objs.forEach((o, i) => { offs.push(len); push(`${i + 1} 0 obj\n`); o.forEach(push); push('\nendobj\n'); });
const x = len;
push(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join(''));
push(`trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`);
return Buffer.concat(parts);
}

export const TALLER = ['Fecha: 21/11/2026', 'Talleres Mecánicos Ruiz SL - CIF B44444444', 'Cliente: Bufete Ejemplo',
  'Reparación de la furgoneta de empresa', 'Base imponible: 350,00 €', 'IVA 21%: 73,50 €', 'Total a pagar: 423,50 €', 'Vencimiento a 30 días'];
