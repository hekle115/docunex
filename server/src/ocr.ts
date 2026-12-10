import { createRequire } from 'node:module';
import path from 'node:path';
import type { Worker } from 'tesseract.js';

/** Reconocimiento de texto (OCR) en español, sin conexión: el modelo va dentro del programa. */
export interface OcrEngine {
  /** Texto de una imagen (PNG o JPEG). */
  image(data: Uint8Array): Promise<string>;
  close(): Promise<void>;
}

const require = createRequire(import.meta.url);

export function langDir(): string {
  return path.join(path.dirname(require.resolve('@tesseract.js-data/spa/package.json')), '4.0.0_best_int');
}

export function createTesseract(dir = langDir()): OcrEngine {
  let worker: Promise<Worker> | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  const get = () => {
    worker ??= import('tesseract.js').then(t => t.createWorker('spa', 1, { langPath: dir, cacheMethod: 'none', gzip: true }));
    return worker;
  };
  return {
    image(data) {
      // Un reconocimiento cada vez: el OCR usa mucha CPU.
      const job = queue.then(async () => (await (await get()).recognize(Buffer.from(data))).data.text);
      queue = job.catch(() => undefined);
      return job;
    },
    async close() {
      if (worker) await (await worker).terminate();
      worker = null;
    },
  };
}
