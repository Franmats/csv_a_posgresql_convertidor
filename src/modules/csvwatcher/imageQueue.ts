import fs from 'fs';
import path from 'path';
import { Tienda } from '../../types/tienda';
import { processImage } from './imageProcessor';

interface ImageJob {
  tienda: Tienda;
  filePath: string;
  lockKey: string;
}

const MAX_GLOBAL_CONCURRENT = 2; // Máximo 2 subidas simultáneas en total (ideal para 2 núcleos)
const UPLOAD_COOLDOWN_MS = 150;  // Pausa breve tras cada subida HTTP para no saturar PHP/WordPress
const SUPPORTED_FORMATS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);

const queuedOrProcessing = new Set<string>();
const storeQueues = new Map<number, ImageJob[]>();
const activeStores = new Set<number>();
const storeOrder: number[] = [];

let runningGlobal = 0;

export function enqueueImage(filePath: string, tienda: Tienda): void {
  const parsed = path.parse(filePath);
  const ext = parsed.ext.toLowerCase();

  // Nunca encolar archivos que ya están en carpetas de archivo (_rechazadas, _duplicadas, _procesadas)
  if (path.basename(parsed.dir).startsWith('_')) return;

  // Ignora archivos temporales o formatos no soportados antes de tocar la cola
  if (!SUPPORTED_FORMATS.has(ext)) return;

  const codigoUpper = parsed.name.trim().toUpperCase();
  if (!codigoUpper) return;

  // Bloquea por tienda + código de producto para evitar subidas duplicadas por distinta extensión
  const lockKey = `${tienda.id}:${codigoUpper}`;

  if (queuedOrProcessing.has(lockKey)) return;
  if (!fs.existsSync(filePath)) return;

  try {
    const stats = fs.statSync(filePath);
    if (!stats.isFile() || stats.size === 0) return;
  } catch {
    return;
  }

  queuedOrProcessing.add(lockKey);

  if (!storeQueues.has(tienda.id)) {
    storeQueues.set(tienda.id, []);
  }
  storeQueues.get(tienda.id)!.push({ tienda, filePath, lockKey });

  if (!storeOrder.includes(tienda.id)) {
    storeOrder.push(tienda.id);
  }

  dispatch();
}

function findNextReadyStore(): number | null {
  for (let i = 0; i < storeOrder.length; i++) {
    const storeId = storeOrder[i];
    const queue = storeQueues.get(storeId);
    if (!activeStores.has(storeId) && queue && queue.length > 0) {
      // Rotación round-robin para que ninguna tienda quede bloqueada detrás de otra con 2000 fotos
      storeOrder.splice(i, 1);
      storeOrder.push(storeId);
      return storeId;
    }
  }
  return null;
}

function dispatch(): void {
  while (runningGlobal < MAX_GLOBAL_CONCURRENT) {
    const storeId = findNextReadyStore();
    if (storeId === null) break;

    const queue = storeQueues.get(storeId)!;
    const job = queue.shift()!;

    activeStores.add(storeId);
    runningGlobal++;

    runJob(job);
  }
}

async function runJob(job: ImageJob): Promise<void> {
  let didUpload = false;
  try {
    didUpload = await processImage(job.filePath, job.tienda);
  } catch (err) {
    console.error(`[ImageQueue][${job.tienda.nombre}] Error inesperado:`, err);
  } finally {
    if (didUpload) {
      await new Promise((resolve) => setTimeout(resolve, UPLOAD_COOLDOWN_MS));
    }

    queuedOrProcessing.delete(job.lockKey);
    activeStores.delete(job.tienda.id);
    runningGlobal--;

    const remaining = storeQueues.get(job.tienda.id);
    if (!remaining || remaining.length === 0) {
      const idx = storeOrder.indexOf(job.tienda.id);
      if (idx !== -1) storeOrder.splice(idx, 1);
    }

    dispatch();
  }
}