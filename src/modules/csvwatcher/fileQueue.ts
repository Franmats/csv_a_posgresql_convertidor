import fs from 'fs';
import path from 'path';
import { Tienda } from '../../types/tienda';
import { processFile } from './fileProcessor';

interface Job {
  id: string;
  tienda: Tienda;
  tempFilePath: string;
  originalFileName: string;
}

let queue: Job[] = [];
let isProcessing = false;

export function enqueueFile(filePath: string, tienda: Tienda): void {
  if (!fs.existsSync(filePath)) return;

  const dir = path.dirname(filePath);
  const originalName = path.basename(filePath);

  // Renombrado instantáneo a staging: libera articulos.csv de inmediato para el ERP
  const uniqueName = `staging_${Date.now()}_t${tienda.id}_${originalName}`;
  const stagingPath = path.join(dir, uniqueName);

  try {
    fs.renameSync(filePath, stagingPath);
  } catch (err) {
    console.error(`[Queue][${tienda.nombre}] Error al mover a staging:`, err);
    return;
  }

  queue.push({
    id: `${tienda.id}-${Date.now()}`,
    tienda,
    tempFilePath: stagingPath,
    originalFileName: originalName,
  });

  console.log(`[Queue] Archivo de [${tienda.nombre}] encolado. Pendientes en cola: ${queue.length}`);
  dispatch();
}

async function dispatch(): Promise<void> {
  if (isProcessing) return;
  if (queue.length === 0) return;

  isProcessing = true;
  const job = queue.shift()!;

  try {
    console.log(`[Queue] Procesando: [${job.tienda.nombre}] ${job.originalFileName}`);
    await processFile(job.tempFilePath, job.tienda);
    console.log(`[Queue] Completado: [${job.tienda.nombre}] ${job.originalFileName}`);
  } catch (err) {
    console.error(`[Queue] Error procesando [${job.tienda.nombre}]:`, err);
  } finally {
    if (fs.existsSync(job.tempFilePath)) {
      try { fs.unlinkSync(job.tempFilePath); } catch { }
    }
    isProcessing = false;
    dispatch(); // Procesa el siguiente archivo en cola
  }
}