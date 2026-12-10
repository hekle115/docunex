import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { seal, unseal } from './vault.js';

/** Almacén de archivos. En producción se sustituye por uno compatible con S3 en la UE. */
export interface Storage {
  put(orgId: string, data: Buffer): Promise<string>;
  get(key: string): Promise<Buffer>;
}

/**
 * Disco local con cifrado AES-256-GCM por archivo.
 * Formato: [12 bytes IV][16 bytes etiqueta][datos cifrados].
 */
export class EncryptedDiskStorage implements Storage {
  constructor(private dir: string, private key: Buffer) {}

  async put(orgId: string, data: Buffer): Promise<string> {
    const key = `${orgId}/${randomUUID()}`;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(key));
    const enc = Buffer.concat([cipher.update(data), cipher.final()]);
    const file = this.file(key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, Buffer.concat([iv, cipher.getAuthTag(), enc]));
    return key;
  }

  async get(key: string): Promise<Buffer> {
    const raw = await readFile(this.file(key));
    const decipher = createDecipheriv('aes-256-gcm', this.key, raw.subarray(0, 12));
    decipher.setAAD(Buffer.from(key));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
  }

  private file(key: string): string {
    if (!/^[0-9a-f-]{36}\/[0-9a-f-]{36}$/.test(key)) throw new Error('Clave de almacenamiento no válida');
    return path.join(this.dir, key);
  }
}

/** Disco local sin cifrar: edición personal, donde los datos ya están en el propio equipo (mejor BitLocker). */
export class DiskStorage implements Storage {
  constructor(private dir: string) {}
  async put(orgId: string, data: Buffer): Promise<string> {
    const key = `${orgId}/${randomUUID()}`;
    const file = this.file(key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data);
    return key;
  }
  async get(key: string): Promise<Buffer> {
    return readFile(this.file(key));
  }
  private file(key: string): string {
    if (!/^[0-9a-f-]{36}\/[0-9a-f-]{36}$/.test(key)) throw new Error('Clave de almacenamiento no válida');
    return path.join(this.dir, key);
  }
}

/**
 * Edición personal con cifrado: cada archivo va cifrado con la clave del equipo (ver vault.ts).
 * Lee también los archivos de antes de activar el cifrado, que se cifran al arrancar.
 */
export class SealedDiskStorage implements Storage {
  constructor(private dir: string, private key: Buffer) {}
  async put(orgId: string, data: Buffer): Promise<string> {
    const key = `${orgId}/${randomUUID()}`;
    const file = this.file(key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, seal(this.key, data, key));
    return key;
  }
  async get(key: string): Promise<Buffer> {
    return unseal(this.key, await readFile(this.file(key)), key);
  }
  private file(key: string): string {
    if (!/^[0-9a-f-]{36}\/[0-9a-f-]{36}$/.test(key)) throw new Error('Clave de almacenamiento no válida');
    return path.join(this.dir, key);
  }
}
