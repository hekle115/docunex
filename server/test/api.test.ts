import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SECTOR_IDS } from '../src/sectors.js';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import { Client, FakeAi, setup, signup } from './helpers.js';
import { refreshFields } from '../src/refresh.js';

const FACTURA = 'FACTURA Nº A-77\nFecha: 05/11/2026\nProveedor: Suministros Norte SL, CIF B11111111\nBase imponible 100,00 €\nIVA 21%\nTotal a pagar: 121,00 €';
const DUDOSO = 'Le remitimos el documento solicitado sobre el inmueble de la calle Mayor para su revisión. Quedamos a su disposición para cualquier aclaración adicional.';

let app: FastifyInstance, db: Db, ai: FakeAi, admin: Client;

beforeAll(async () => {
  ({ app, db, ai } = await setup());
  admin = await signup(app, 'empresa', 'admin@empresa.test');
});
afterAll(async () => { await app.close(); await db.end(); });

async function cabinetId(c: Client, slug: string): Promise<string> {
  const r = await c.req('GET', '/api/cabinets');
  return r.body.cabinets.find((x: { slug: string }) => x.slug === slug).id;
}

describe('sesión y seguridad', () => {
  it('exige sesión', async () => {
    expect((await new Client(app).req('GET', '/api/documents')).status).toBe(401);
  });
  it('rechaza peticiones sin la cabecera anti-CSRF', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/login', payload: { email: 'a@b.c', password: 'x' } });
    expect(res.statusCode).toBe(403);
  });
  it('inicia sesión y devuelve el usuario', async () => {
    const c = new Client(app);
    expect((await c.req('POST', '/api/login', { email: 'ADMIN@empresa.test', password: 'contraseña-segura' })).status).toBe(200);
    const me = await c.req('GET', '/api/me');
    expect(me.body.user).toMatchObject({ email: 'admin@empresa.test', role: 'admin' });
    expect(me.body.org.sector).toBe('empresa');
  });
  it('bloquea tras varios intentos fallidos', async () => {
    const c = new Client(app);
    for (let i = 0; i < 5; i++) await c.req('POST', '/api/login', { email: 'admin@empresa.test', password: 'mal' });
    expect((await c.req('POST', '/api/login', { email: 'admin@empresa.test', password: 'contraseña-segura' })).status).toBe(429);
  });
});

describe('entrada y clasificación', () => {
  it('archiva una factura por reglas, extrae campos y cifra el archivo', async () => {
    const up = await admin.upload('/api/documents', [{ name: 'factura_a77.txt', content: FACTURA }]);
    expect(up.status).toBe(201);
    const res = up.body.results[0];
    expect(res).toMatchObject({ status: 'created', classifiedBy: 'rules' });
    expect(res.cabinetId).toBe(await cabinetId(admin, 'facturas'));

    const d = await admin.req('GET', `/api/documents/${res.id}`);
    expect(d.body.document.fields).toMatchObject({ fecha: '2026-11-05', importe: 121, base: 100, iva: 21, nif: ['B11111111'] });
    expect(d.body.document.retain_until).toContain('2032-11-0'); // 6 años

    const file = await admin.req('GET', `/api/documents/${res.id}/file`);
    expect(file.raw.body).toBe(FACTURA);
    const v = await db.query('SELECT storage_key FROM document_versions WHERE document_id = $1', [res.id]);
    expect(v.rows[0].storage_key).toMatch(/\//);
    expect(ai.calls).toHaveLength(0); // modo solo reglas
  });

  it('detecta duplicados', async () => {
    const up = await admin.upload('/api/documents', [{ name: 'otra-copia.txt', content: FACTURA }]);
    expect(up.body.results[0].status).toBe('duplicate');
  });

  it('lo dudoso va a «Por confirmar»', async () => {
    const up = await admin.upload('/api/documents', [{ name: 'escrito.txt', content: DUDOSO }]);
    expect(up.body.results[0].cabinetId).toBeNull();
    const inbox = await admin.req('GET', '/api/documents?cabinet=inbox');
    expect(inbox.body.documents.map((d: { title: string }) => d.title)).toContain('escrito');
  });

  it('en modo mixto envía a la IA solo texto enmascarado y lo registra', async () => {
    expect((await admin.req('PATCH', '/api/org', { ai_mode: 'mixed' })).status).toBe(200);
    ai.answer = { cabinet: 'correspondencia', confidence: 0.9, title: 'Remisión de documento del inmueble', fecha: '', importe: 0, reason: 'Es una carta' };
    const text = DUDOSO + ' Firmado: D. Juan Martínez, DNI 12345678Z, juan@correo.es';
    const up = await admin.upload('/api/documents', [{ name: 'carta.txt', content: text }]);
    const res = up.body.results[0];
    expect(res).toMatchObject({ classifiedBy: 'ai', cabinetId: await cabinetId(admin, 'correspondencia') });
    const sent = ai.calls.at(-1)!;
    expect(sent).not.toMatch(/Juan|12345678Z|juan@/);
    expect(sent).toContain('[DNI]');
    const log = await admin.req('GET', '/api/audit?action=ia.envio');
    expect(log.body.entries[0].detail).toMatchObject({ modelo: 'modelo-de-prueba', ocultados: { DNI: 1, EMAIL: 1, NOMBRE: 1 } });
    const d = await admin.req('GET', `/api/documents/${res.id}`);
    expect(d.body.document.title).toBe('Remisión de documento del inmueble');
  });

  it('no envía a la IA lo que parece de un archivador excluido (RRHH)', async () => {
    const before = ai.calls.length;
    await admin.upload('/api/documents', [{ name: 'doc.txt', content: 'Documento interno sobre vacaciones del trabajador, para revisar con calma en la reunión.' }]);
    expect(ai.calls.length).toBe(before);
  });

  it('aprende de una corrección por el NIF del emisor', async () => {
    const t1 = 'Presupuesto de reforma. Emisor Obras Sur SL CIF B22222222. Importe estimado 5.000 €. Plazo de ejecución dos meses, materiales incluidos.';
    const up = await admin.upload('/api/documents', [{ name: 'presupuesto1.txt', content: t1 }]);
    const id = up.body.results[0].id;
    const contratos = await cabinetId(admin, 'contratos');
    await admin.req('PATCH', '/api/org', { ai_mode: 'rules' });
    expect((await admin.req('PATCH', `/api/documents/${id}`, { cabinetId: contratos })).status).toBe(200);
    const up2 = await admin.upload('/api/documents', [{ name: 'presupuesto2.txt', content: t1.replace('dos', 'tres') }]);
    expect(up2.body.results[0]).toMatchObject({ cabinetId: contratos, confidence: 0.95 });
  });
});

describe('búsqueda y flujo de aprobación', () => {
  it('busca en el texto completo, con fragmento', async () => {
    const r = await admin.req('GET', `/api/documents?q=${encodeURIComponent('suministros norte')}`);
    expect(r.body.total).toBe(1);
    expect(r.body.documents[0].snippet).toContain('«');
  });

  it('sigue el flujo borrador → revisión → aprobado y lo registra', async () => {
    const list = await admin.req('GET', `/api/documents?cabinet=${await cabinetId(admin, 'facturas')}`);
    const id = list.body.documents[0].id;
    expect((await admin.req('POST', `/api/documents/${id}/status`, { status: 'aprobado' })).status).toBe(409);
    expect((await admin.req('POST', `/api/documents/${id}/status`, { status: 'revision' })).status).toBe(200);
    expect((await admin.req('POST', `/api/documents/${id}/status`, { status: 'rechazado' })).status).toBe(400);
    expect((await admin.req('POST', `/api/documents/${id}/status`, { status: 'aprobado', comment: 'OK' })).status).toBe(200);
    const d = await admin.req('GET', `/api/documents/${id}`);
    expect(d.body.events[0]).toMatchObject({ kind: 'estado', detail: { de: 'revision', a: 'aprobado' } });
  });

  it('una nueva versión de un aprobado vuelve a revisión', async () => {
    const list = await admin.req('GET', '/api/documents?status=aprobado');
    const id = list.body.documents[0].id;
    const up = await admin.upload(`/api/documents/${id}/versions`, [{ name: 'factura_a77_v2.txt', content: FACTURA + '\nCorregida' }]);
    expect(up.body.version).toBe(2);
    const d = await admin.req('GET', `/api/documents/${id}`);
    expect(d.body.document.status).toBe('revision');
    expect(d.body.versions).toHaveLength(2);
    expect((await admin.req('GET', `/api/documents/${id}/file?version=1`)).raw.body).toBe(FACTURA);
  });

  it('impide borrar antes del plazo de conservación sin confirmar', async () => {
    const list = await admin.req('GET', '/api/documents?status=revision');
    const id = list.body.documents[0].id;
    expect((await admin.req('DELETE', `/api/documents/${id}`, { reason: 'prueba' })).status).toBe(409);
    expect((await admin.req('DELETE', `/api/documents/${id}`, { reason: 'prueba', force: true })).status).toBe(200);
    expect((await admin.req('GET', `/api/documents/${id}`)).status).toBe(404);
  });
});

describe('permisos y aislamiento', () => {
  it('otra organización no ve nada de esta', async () => {
    const other = await signup(app, 'despacho', 'otro@despacho.test');
    const mine = await admin.req('GET', '/api/documents');
    const id = mine.body.documents[0].id;
    expect((await other.req('GET', '/api/documents')).body.total).toBe(0);
    expect((await other.req('GET', `/api/documents/${id}`)).status).toBe(404);
    expect((await other.req('GET', `/api/documents/${id}/file`)).status).toBe(404);
    expect((await other.req('PATCH', `/api/documents/${id}`, { title: 'x' })).status).toBe(404);
    const cabs = await other.req('GET', '/api/cabinets');
    expect(cabs.body.cabinets.map((c: { slug: string }) => c.slug)).toContain('notificaciones');
  });

  it('un lector no puede subir ni cambiar', async () => {
    await admin.req('POST', '/api/users', { email: 'lector@empresa.test', name: 'Lector', role: 'lector', password: 'otra-contraseña' });
    const lector = new Client(app);
    await lector.req('POST', '/api/login', { email: 'lector@empresa.test', password: 'otra-contraseña' });
    expect((await lector.upload('/api/documents', [{ name: 'x.txt', content: 'hola' }])).status).toBe(403);
    expect((await lector.req('GET', '/api/documents')).status).toBe(200);
    expect((await lector.req('GET', '/api/audit')).status).toBe(403);
  });

  it('un asunto restringido solo lo ven sus miembros', async () => {
    const m = await admin.req('POST', '/api/matters', { reference: 'EXP-2026-09', title: 'Reclamación', client_name: 'Talleres Ruiz', restricted: true });
    expect(m.status).toBe(201);
    await admin.req('POST', '/api/users', { email: 'editor@empresa.test', name: 'Editor', role: 'editor', password: 'otra-contraseña' });
    const editor = new Client(app);
    await editor.req('POST', '/api/login', { email: 'editor@empresa.test', password: 'otra-contraseña' });
    const up = await admin.upload('/api/documents', [{ name: 'exp.txt', content: 'Escrito del expediente EXP-2026-09 de Talleres Ruiz sobre la reclamación de cantidad.' }]);
    const id = up.body.results[0].id;
    expect((await admin.req('GET', `/api/documents/${id}`)).body.document.matter_id).toBe(m.body.id);
    expect((await editor.req('GET', `/api/documents/${id}`)).status).toBe(404);
    expect((await editor.req('GET', '/api/matters')).body.matters).toHaveLength(0);
    const users = (await admin.req('GET', '/api/users')).body.users;
    await admin.req('PUT', `/api/matters/${m.body.id}/members`, { userIds: [users.find((u: { email: string }) => u.email === 'editor@empresa.test').id] });
    expect((await editor.req('GET', `/api/documents/${id}`)).status).toBe(200);
  });

  it('no deja sin administradores', async () => {
    const me = (await admin.req('GET', '/api/me')).body.user;
    expect((await admin.req('PATCH', `/api/users/${me.id}`, { role: 'editor' })).status).toBe(409);
  });
});

describe('carpetas y tipos de organización', () => {
  it('cada tipo de organización tiene sus carpetas y nombres', async () => {
    const sectors = (await new Client(app).req('GET', '/api/sectors')).body.sectors;
    expect(sectors.map((s: { id: string }) => s.id)).toEqual([...SECTOR_IDS]);
    const obra = await signup(app, 'construccion', 'jefe@obras.test');
    const me = (await obra.req('GET', '/api/me')).body;
    expect(me.org.labels).toMatchObject({ matter: 'Obra', matters: 'Obras', client: 'Promotor' });
    const slugs = (await obra.req('GET', '/api/cabinets')).body.cabinets.map((c: { slug: string }) => c.slug);
    expect(slugs).toContain('certificaciones');
    expect(slugs).not.toContain('notificaciones');
    // Los nombres se pueden personalizar.
    expect((await obra.req('PATCH', '/api/org', { labels: { matter: 'Reforma', matters: 'Reformas' } })).status).toBe(200);
    expect((await obra.req('GET', '/api/me')).body.org.labels).toMatchObject({ matter: 'Reforma', matters: 'Reformas', client: 'Promotor' });
  });

  it('subcarpetas: el padre muestra también lo de sus hijas y no se permiten ciclos', async () => {
    const c = await signup(app, 'empresa', 'sub@empresa.test');
    const padre = (await c.req('POST', '/api/cabinets', { name: 'Clientes', retention_years: 6, ai_excluded: false, keywords: [] })).body.id;
    const hija = (await c.req('POST', '/api/cabinets', { name: 'Clientes 2026', retention_years: 6, ai_excluded: false, keywords: [], parent_id: padre })).body.id;
    const nieta = (await c.req('POST', '/api/cabinets', { name: 'Enero', retention_years: 6, ai_excluded: false, keywords: [], parent_id: hija })).body.id;
    expect((await c.req('PATCH', `/api/cabinets/${padre}`, { name: 'Clientes', retention_years: 6, ai_excluded: false, keywords: [], parent_id: nieta })).status).toBe(400);
    const up = await c.upload('/api/documents', [{ name: 'a.txt', content: 'Documento cualquiera de prueba para la carpeta' }]);
    await c.req('PATCH', `/api/documents/${up.body.results[0].id}`, { cabinetId: nieta });
    expect((await c.req('GET', `/api/documents?cabinet=${padre}`)).body.total).toBe(1);
    expect((await c.req('GET', `/api/documents?cabinet=${hija}`)).body.total).toBe(1);
    const cabs = (await c.req('GET', '/api/cabinets')).body.cabinets;
    expect(cabs.find((x: { id: string }) => x.id === nieta).parent_id).toBe(hija);
  });

  it('«Volver a clasificar» archiva lo que espera con las palabras clave nuevas', async () => {
    const c = await signup(app, 'empresa', 'reclas@empresa.test');
    const up = await c.upload('/api/documents', [{ name: 'r.txt', content: 'Recibo de la cuota mensual. Titular: Juan Pérez, DNI 12.345.678-Z. Importe 30,00 €' },
      { name: 's.txt', content: 'Nota suelta sin nada que la identifique, para guardar.' }]);
    const [a, b] = up.body.results.map((x: { id: string }) => x.id);
    const juan = (await c.req('POST', '/api/cabinets', { name: 'Juan Pérez', retention_years: 6, ai_excluded: false, keywords: ['12345678Z'] })).body.id;
    const rec = (await c.req('POST', '/api/cabinets', { name: 'Recibos', retention_years: 6, ai_excluded: false, keywords: ['recibo'], parent_id: juan })).body.id;
    expect((await c.req('GET', `/api/documents/${a}`)).body.document.cabinet_id).toBeNull();
    const r = await c.req('POST', '/api/documents/reclassify', {});
    expect(r.body).toMatchObject({ checked: 2, filed: 1 });
    expect((await c.req('GET', `/api/documents/${a}`)).body.document.cabinet_id).toBe(rec);
    expect((await c.req('GET', `/api/documents/${b}`)).body.document.cabinet_id).toBeNull();
  });

  it('borrar una carpeta con documentos los mueve y sube sus subcarpetas', async () => {
    const c = await signup(app, 'empresa', 'borrar@empresa.test');
    const vieja = (await c.req('POST', '/api/cabinets', { name: 'Vieja', retention_years: 6, ai_excluded: false, keywords: [] })).body.id;
    const sub = (await c.req('POST', '/api/cabinets', { name: 'Sub', retention_years: 6, ai_excluded: false, keywords: [], parent_id: vieja })).body.id;
    const otros = await cabinetId(c, 'otros');
    const up = await c.upload('/api/documents', [{ name: 'b.txt', content: 'Documento que estaba en la carpeta vieja' }]);
    const doc = up.body.results[0].id;
    await c.req('PATCH', `/api/documents/${doc}`, { cabinetId: vieja });
    expect((await c.req('DELETE', `/api/cabinets/${vieja}`)).status).toBe(409);
    expect((await c.req('DELETE', `/api/cabinets/${vieja}?moveTo=${otros}`)).body).toMatchObject({ ok: true, moved: 1 });
    const d = (await c.req('GET', `/api/documents/${doc}`)).body;
    expect(d.document.cabinet_id).toBe(otros);
    const cabs = (await c.req('GET', '/api/cabinets')).body.cabinets;
    expect(cabs.find((x: { id: string }) => x.id === sub).parent_id).toBeNull();
    // A «Por confirmar».
    await c.req('PATCH', `/api/documents/${doc}`, { cabinetId: sub });
    expect((await c.req('DELETE', `/api/cabinets/${sub}?moveTo=inbox`)).status).toBe(200);
    expect((await c.req('GET', `/api/documents/${doc}`)).body.document.cabinet_id).toBeNull();
  });

  it('solo se borran asuntos sin documentos', async () => {
    const c = await signup(app, 'despacho', 'asuntos@despacho.test');
    const vacio = (await c.req('POST', '/api/matters', { reference: 'V-1', title: 'Vacío' })).body.id;
    const lleno = (await c.req('POST', '/api/matters', { reference: 'L-1', title: 'Con documentos' })).body.id;
    const up = await c.upload('/api/documents', [{ name: 'c.txt', content: 'Escrito del asunto con su referencia' }]);
    await c.req('PATCH', `/api/documents/${up.body.results[0].id}`, { matterId: lleno });
    expect((await c.req('DELETE', `/api/matters/${lleno}`)).status).toBe(409);
    expect((await c.req('DELETE', `/api/matters/${vacio}`)).status).toBe(200);
    const ids = (await c.req('GET', '/api/matters')).body.matters.map((m: { id: string }) => m.id);
    expect(ids).toEqual([lleno]);
  });
});

describe('nuevos sectores', () => {
  it('un colegio empieza con sus archivadores, sus subcarpetas y «Alumnos»', async () => {
    const c = await signup(app, 'colegio', 'secretaria@colegio.test');
    const me = (await c.req('GET', '/api/me')).body;
    expect(me.org.labels.matters).toBe('Alumnos');
    const cabs = (await c.req('GET', '/api/cabinets')).body.cabinets;
    const exp = cabs.find((x: { slug: string }) => x.slug === 'expedientes');
    expect(exp.retention_years).toBeNull();
    expect(cabs.find((x: { slug: string }) => x.slug === 'actas').parent_id).toBe(exp.id);
    const sectors = (await c.req('GET', '/api/sectors')).body.sectors.map((s: { id: string }) => s.id);
    expect(sectors).toEqual(expect.arrayContaining(['colegio', 'fincas', 'taller', 'asociacion']));
  });
});

describe('filtros de búsqueda', () => {
  it('filtra por fecha, importe y emisor (nombre o NIF)', async () => {
    const c = await signup(app, 'asesoria', 'filtros@asesoria.test');
    const fra = (n: string, fecha: string, quien: string, nif: string, total: string) =>
      `FACTURA Nº ${n}\nFecha: ${fecha}\n${quien} - CIF ${nif}\nBase imponible\nTotal a pagar: ${total} €`;
    await c.upload('/api/documents', [
      { name: 'a.txt', content: fra('A-1', '10/01/2026', 'Papelería Central SL', 'B12345678', '121,00') },
      { name: 'b.txt', content: fra('B-1', '15/06/2026', 'Talleres Ruiz SL', 'B44444444', '1.250,50') },
      { name: 'c.txt', content: fra('A-2', '20/11/2026', 'Papelería Central SL', 'B12345678', '60,00') },
    ]);
    const n = async (qs: string) => (await c.req('GET', `/api/documents?${qs}`)).body.total;
    expect(await n('')).toBe(3);
    expect(await n('from=2026-06-01')).toBe(2);
    expect(await n('from=2026-06-01&to=2026-06-30')).toBe(1);
    expect(await n('min=100')).toBe(2);
    expect(await n('min=100&max=500')).toBe(1);
    expect(await n('issuer=papeleria')).toBe(2);          // sin tilde
    expect(await n('issuer=B-12.345.678')).toBe(2);       // NIF escrito de cualquier forma
    expect(await n('issuer=talleres&min=1000')).toBe(1);
    expect(await n('issuer=nadie')).toBe(0);
    expect(await n('issuer=%25')).toBe(0);                // «%» no es un comodín
    const doc = (await c.req('GET', '/api/documents?issuer=talleres')).body.documents[0];
    expect(doc.fields.emisor).toBe('Talleres Ruiz SL');
    expect((await c.req('GET', '/api/documents?min=abc')).status).toBe(400);
  });
});

describe('plazo de conservación', () => {
  it('«Indefinido» se aplica también a los documentos que ya están en el archivador', async () => {
    const c = await signup(app, 'empresa', 'siempre@empresa.test');
    const arch = (await c.req('POST', '/api/cabinets', { name: 'Escrituras', retention_years: 2, ai_excluded: false, keywords: [] })).body.id;
    const up = await c.upload(`/api/documents?cabinet=${arch}`, [{ name: 'e.txt', content: 'Escritura de compraventa otorgada el 15/03/2019 ante notario.' }]);
    const id = up.body.results[0].id;
    expect((await c.req('GET', '/api/documents?expired=1')).body.total).toBe(1);
    const patch = { name: 'Escrituras', ai_excluded: false, keywords: [], parent_id: null };
    expect((await c.req('PATCH', `/api/cabinets/${arch}`, { ...patch, retention_years: null })).status).toBe(200);
    const cab = (await c.req('GET', '/api/cabinets')).body.cabinets.find((x: { id: string }) => x.id === arch);
    expect(cab.retention_years).toBeNull();
    expect((await c.req('GET', `/api/documents/${id}`)).body.document.retain_until).toBeNull();
    expect((await c.req('GET', '/api/documents?expired=1')).body.total).toBe(0);
    // Con plazo, vuelve a calcularse; y lo nuevo que entre tampoco caduca si es indefinido.
    await c.req('PATCH', `/api/cabinets/${arch}`, { ...patch, retention_years: 30 });
    expect((await c.req('GET', `/api/documents/${id}`)).body.document.retain_until).toMatch(/^2049-03-15/);
    await c.req('PATCH', `/api/cabinets/${arch}`, { ...patch, retention_years: null });
    const otro = await c.upload(`/api/documents?cabinet=${arch}`, [{ name: 'f.txt', content: 'Otra escritura del 01/02/2018.' }]);
    expect((await c.req('GET', `/api/documents/${otro.body.results[0].id}`)).body.document.retain_until).toBeNull();
    // Se puede borrar sin aviso de plazo.
    expect((await c.req('DELETE', `/api/documents/${id}`, { reason: 'prueba' })).status).toBe(200);
  });
});

describe('meter documentos en una carpeta', () => {
  it('se sube directamente dentro de una carpeta, sin clasificar', async () => {
    const c = await signup(app, 'empresa', 'subir@empresa.test');
    const contratos = await cabinetId(c, 'contratos');
    const up = await c.upload(`/api/documents?cabinet=${contratos}`, [{ name: 'f.txt', content: FACTURA }]);
    expect(up.body.results[0]).toMatchObject({ status: 'created', cabinetId: contratos, classifiedBy: 'manual' });
    // Y aprende el emisor: la siguiente factura de ese NIF va sola a Contratos.
    const next = await c.upload('/api/documents', [{ name: 'g.txt', content: FACTURA.replace('A-77', 'A-78') }]);
    expect(next.body.results[0].cabinetId).toBe(contratos);
  });

  it('mueve varios documentos a la vez y propone palabras clave', async () => {
    const c = await signup(app, 'empresa', 'mover@empresa.test');
    const nueva = (await c.req('POST', '/api/cabinets', { name: 'Comunidad', retention_years: 5, ai_excluded: false, keywords: [] })).body.id;
    const textos = [
      'Recibo de la cuota de la comunidad de propietarios Edificio Sol. Derrama del ascensor.',
      'Comunidad de propietarios Edificio Luna: recibo de la cuota trimestral. Derrama por la fachada.',
      'Recibo de cuota ordinaria. Comunidad de propietarios Las Palmeras. Derrama aprobada en junta.',
    ];
    const up = await c.upload('/api/documents', textos.map((t, i) => ({ name: `r${i}.txt`, content: t })));
    const ids = up.body.results.map((r: { id: string }) => r.id);
    const r = await c.req('POST', '/api/documents/move', { ids, cabinetId: nueva });
    expect(r.body.moved).toBe(3);
    expect((await c.req('GET', `/api/documents?cabinet=${nueva}`)).body.total).toBe(3);
    const s = await c.req('GET', `/api/cabinets/${nueva}/suggest`);
    expect(s.body.documents).toBe(3);
    const kws = s.body.suggestions.map((x: { keyword: string }) => x.keyword);
    expect(kws).toContain('comunidad de propietarios');
    expect(kws).toContain('derrama');
    // Otra organización no puede mover documentos ajenos.
    const other = await signup(app, 'empresa', 'ajeno@empresa.test');
    expect((await other.req('POST', '/api/documents/move', { ids, cabinetId: null })).body.moved).toBe(0);
  });
});

describe('documentos leídos con una versión anterior', () => {
  it('relee base, IVA y total sin pisar lo corregido a mano', async () => {
    const up = await admin.upload('/api/documents', [
      { name: 'antigua-1.txt', content: 'FACTURA 9\nSubtotal 80,00\nIVA 10% 8,00\nTOTAL 88,00 €' },
      { name: 'antigua-2.txt', content: 'Talleres Sur SL\nCIF: B55555555\nNº factura: T-10\nBase imponible 200,00\nIVA 21% 42,00\nTOTAL 242,00 €' },
    ]);
    const [a, b] = up.body.results.map((r: { id: string }) => r.id);
    // Como quedaron con la versión 1: solo el total, y en la segunda el usuario lo corrigió.
    await db.query(`UPDATE documents SET fields = '{"importe": 88}', fields_version = 1 WHERE id = $1`, [a]);
    await db.query(`UPDATE documents SET fields = '{"importe": 250, "numero": "factura"}', fields_version = 1 WHERE id = $1`, [b]);
    expect(await refreshFields(db)).toBeGreaterThanOrEqual(2);
    expect((await admin.req('GET', `/api/documents/${a}`)).body.document.fields).toMatchObject({ base: 80, iva: 8, importe: 88 });
    expect((await admin.req('GET', `/api/documents/${b}`)).body.document.fields).toMatchObject({ base: 200, iva: 42, importe: 250, numero: 'T-10', emisor: 'Talleres Sur SL' });
    expect(await refreshFields(db)).toBe(0);
  });
});
