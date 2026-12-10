// Cifrado de los documentos guardados en el equipo (edición personal).
//
// Una clave de datos aleatoria (AES-256) cifra cada archivo. Esa clave se guarda:
//  · protegida por Windows (DPAPI, ligada al usuario de Windows), para el día a día;
//  · envuelta con el «código de las copias» (scrypt), en cada copia de seguridad y en el equipo,
//    para poder recuperarla en otro PC o si Windows pierde su protección.
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { readdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

const MAGIC = Buffer.from('DNX1');
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export interface Vault { key: Buffer; code: string }
export interface WrappedKey { v: 1; id: string; salt: string; iv: string; tag: string; data: string }

export function newVault(code: string): Vault {
  return { key: randomBytes(32), code };
}

export function isSealed(buf: Buffer): boolean {
  return buf.length >= 32 && buf.subarray(0, 4).equals(MAGIC);
}

/** Formato: «DNX1» + IV (12) + etiqueta (16) + datos cifrados. `aad` ata el contenido a su nombre. */
export function seal(key: Buffer, data: Buffer, aad: string): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  const enc = Buffer.concat([c.update(data), c.final()]);
  return Buffer.concat([MAGIC, iv, c.getAuthTag(), enc]);
}

/** Descifra. Lo que no está cifrado (archivos de antes de activar el cifrado) se devuelve tal cual. */
export function unseal(key: Buffer, buf: Buffer, aad: string): Buffer {
  if (!isSealed(buf)) return buf;
  const d = createDecipheriv('aes-256-gcm', key, buf.subarray(4, 16));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(buf.subarray(16, 32));
  return Buffer.concat([d.update(buf.subarray(32)), d.final()]);
}

/** Huella corta de la clave, para saber si una copia usa la misma clave sin pedir el código. */
export function keyId(key: Buffer): string {
  // «docunex» es el nombre anterior del programa: no se cambia, o las copias ya hechas no se reconocerían.
  return createHash('sha256').update('docunex-key-id').update(key).digest('hex').slice(0, 16);
}

export const normalizeCode = (c: string) => c.toUpperCase().replace(/[^A-Z0-9]/g, '');

export function wrapKey(vault: Vault): WrappedKey {
  const salt = randomBytes(16);
  const kek = scryptSync(normalizeCode(vault.code), salt, 32, SCRYPT);
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', kek, iv);
  const data = Buffer.concat([c.update(vault.key), c.final()]);
  return { v: 1, id: keyId(vault.key), salt: salt.toString('base64'), iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
}

/** Recupera la clave con el código. Lanza «Código incorrecto» si no coincide. */
export function unwrapKey(w: WrappedKey, code: string): Buffer {
  const kek = scryptSync(normalizeCode(code), Buffer.from(w.salt, 'base64'), 32, SCRYPT);
  try {
    const d = createDecipheriv('aes-256-gcm', kek, Buffer.from(w.iv, 'base64'));
    d.setAuthTag(Buffer.from(w.tag, 'base64'));
    const key = Buffer.concat([d.update(Buffer.from(w.data, 'base64')), d.final()]);
    if (!timingSafeEqual(Buffer.from(keyId(key)), Buffer.from(w.id))) throw new Error();
    return key;
  } catch {
    throw new Error('Código incorrecto');
  }
}

/**
 * Cifra los archivos que aún estén sin cifrar (los de antes de activar el cifrado).
 * Escribe a un temporal y lo renombra, así un corte de luz no deja un archivo a medias.
 */
export async function sealExisting(dir: string, key: Buffer): Promise<number> {
  let n = 0;
  let orgs: string[];
  try { orgs = await readdir(dir); } catch { return 0; }
  for (const org of orgs) {
    if (!/^[0-9a-f-]{36}$/.test(org)) continue;
    for (const name of await readdir(path.join(dir, org))) {
      if (!/^[0-9a-f-]{36}$/.test(name)) continue;
      const file = path.join(dir, org, name);
      const data = await readFile(file);
      if (isSealed(data)) continue;
      await writeFile(`${file}.tmp`, seal(key, data, `${org}/${name}`));
      await rename(`${file}.tmp`, file);
      n++;
    }
  }
  return n;
}
