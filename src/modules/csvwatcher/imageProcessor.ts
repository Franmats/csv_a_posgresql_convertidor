import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { pool } from '../../config/db';
import { Tienda } from '../../types/tienda';
import { uploadProductImage } from '../woocommerce/services/woocommerce.service';

/*
  Migración necesaria (una sola vez):
  ALTER TABLE productos ADD COLUMN IF NOT EXISTS imagen_hash TEXT;
*/

const SUPPORTED_FORMATS = ['.jpg', '.jpeg', '.png', '.webp', '.gif'];
const DB_MISSING_GRACE_MS = 2 * 60 * 60 * 1000; // 2 h de espera si el producto aún no llegó a la DB
const MIN_FILE_AGE_MS = 2_000;                   // evita subir archivos que todavía se están copiando (coherente con awaitWriteFinish)
const KEEP_PROCESSED_FILES = false;              // true = mover a _procesadas en vez de borrar

const processingImages = new Set<string>();

// Evita llenar el log: el mismo aviso por producto se imprime como máximo cada 30 min
const WARN_EVERY_MS = 30 * 60 * 1000;
const lastWarnAt = new Map<string, number>();
function warnThrottled(key: string, message: string): void {
  const now = Date.now();
  if (now - (lastWarnAt.get(key) ?? 0) < WARN_EVERY_MS) return;
  lastWarnAt.set(key, now);
  console.warn(message);
}

function safeUnlink(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch (err: any) {
    if (err?.code !== 'ENOENT') throw err;
  }
}

/** Mueve el archivo a una subcarpeta (_rechazadas, _duplicadas, _procesadas) en vez de borrarlo. */
function archiveFile(filePath: string, subdir: string): void {
  try {
    if (!fs.existsSync(filePath)) return;

    // Defensa: si ya está en una carpeta de archivo, no mover de nuevo (evita anidar carpetas)
    if (path.basename(path.dirname(filePath)).startsWith('_')) return;

    const dir = path.join(path.dirname(filePath), subdir);
    fs.mkdirSync(dir, { recursive: true });

    const parsed = path.parse(filePath);
    const dest = path.join(dir, `${parsed.name}__${Date.now()}${parsed.ext}`);

    try {
      fs.renameSync(filePath, dest);
    } catch (err: any) {
      // Fallback si la carpeta está en otro volumen (EXDEV)
      if (err?.code === 'EXDEV') {
        fs.copyFileSync(filePath, dest);
        fs.unlinkSync(filePath);
      } else if (err?.code !== 'ENOENT') {
        throw err;
      }
    }
  } catch (err) {
    console.warn(`[ImageWatcher] No se pudo archivar ${filePath} en ${subdir}:`, err);
  }
}

function getMimeType(ext: string): string {
  switch (ext) {
    case '.jpg':
    case '.jpeg': return 'image/jpeg';
    case '.png': return 'image/png';
    case '.webp': return 'image/webp';
    case '.gif': return 'image/gif';
    default: return 'image/jpeg';
  }
}

/**
 * Devuelve true solo si se subió una imagen nueva a WooCommerce
 * (la cola usa ese valor para aplicar el cooldown).
 */
export async function processImage(filePath: string, tienda: Tienda): Promise<boolean> {
  // Nunca procesar archivos que ya están en carpetas de archivo (_rechazadas, _duplicadas, _procesadas)
  if (path.basename(path.dirname(filePath)).startsWith('_')) return false;

  let stats: fs.Stats;
  try {
    stats = fs.statSync(filePath);
    if (!stats.isFile() || stats.size === 0) return false;
  } catch {
    return false;
  }

  const fileName = path.basename(filePath);
  const parsed = path.parse(fileName);
  const ext = parsed.ext.toLowerCase();
  const codigoUpper = parsed.name.trim().toUpperCase();
  const tag = `[ImageWatcher][${tienda.nombre}]`;

  if (!SUPPORTED_FORMATS.includes(ext)) {
    console.warn(`${tag} Formato no soportado: ${fileName}`);
    return false;
  }
  if (!codigoUpper) return false;

  // Momento en que el archivo llegó a la carpeta. mtime no sirve solo: al copiar o mover un archivo
  // (Windows/ERP) se conserva la fecha de modificación original, aunque llegue recién.
  const arrivedAtMs = Math.max(stats.birthtimeMs || 0, stats.ctimeMs || 0, stats.mtimeMs || 0);

  // Archivo muy reciente: puede estar copiándose todavía, se reintenta luego
  if (Date.now() - arrivedAtMs < MIN_FILE_AGE_MS) return false;

  const lockKey = `${tienda.id}:${codigoUpper}`;
  if (processingImages.has(lockKey)) return false;
  processingImages.add(lockKey);

  try {
    // 1. El producto debe existir en la DB
    const { rows: productos } = await pool.query(
      'SELECT id, imagen_hash FROM productos WHERE tienda_id = $1 AND codigo = $2',
      [tienda.id, codigoUpper]
    );

    if (productos.length === 0) {
      const fileAgeMs = Date.now() - arrivedAtMs;
      if (fileAgeMs < DB_MISSING_GRACE_MS) {
        warnThrottled(`db:${lockKey}`, `${tag} Producto ${codigoUpper} no encontrado en DB aún, reintentando luego.`);
        return false;
      }
      console.warn(`${tag} Producto ${codigoUpper} no encontrado en DB tras espera. Moviendo a _rechazadas.`);
      archiveFile(filePath, '_rechazadas');
      return false;
    }

    // 2. El producto debe estar sincronizado en WooCommerce
    const { rows: wcProduct } = await pool.query(
      'SELECT woocommerce_id FROM woocommerce_products WHERE tienda_id = $1 AND producto_codigo = $2',
      [tienda.id, codigoUpper]
    );

    if (wcProduct.length === 0 || !wcProduct[0]?.woocommerce_id) {
      warnThrottled(`wc:${lockKey}`, `${tag} Producto ${codigoUpper} no sincronizado en WC aún, reintentando luego.`);
      return false;
    }

    // 3. Leer el archivo una sola vez y calcular su hash
    let imageBuffer: Buffer;
    try {
      imageBuffer = fs.readFileSync(filePath);
    } catch (err: any) {
      if (err?.code === 'ENOENT') return false;
      throw err;
    }
    if (imageBuffer.length === 0) return false;

    const hash = crypto.createHash('sha256').update(imageBuffer).digest('hex');

    // 4. Misma imagen que la ya subida: no tocar WordPress
    if (productos[0].imagen_hash === hash) {
      console.log(`${tag} ${fileName} es idéntica a la imagen actual de ${codigoUpper}. Moviendo a _duplicadas.`);
      archiveFile(filePath, '_duplicadas');
      return false;
    }

    // 5. Subir la nueva, asignarla como única imagen y recién después borrar las viejas
    await uploadProductImage(
      tienda,
      wcProduct[0].woocommerce_id,
      imageBuffer,
      getMimeType(ext),
      fileName
    );

    // 6. Registrar en DB (si esto falla, el reintento reusa la media por slug y no duplica)
    await pool.query(
      `UPDATE productos SET tiene_imagen = TRUE, imagen_hash = $3
       WHERE tienda_id = $1 AND codigo = $2`,
      [tienda.id, codigoUpper, hash]
    );

    // 7. Limpiar la carpeta vigilada
    if (KEEP_PROCESSED_FILES) archiveFile(filePath, '_procesadas');
    else safeUnlink(filePath);

    console.log(`${tag} Imagen ${fileName} subida a WC (reemplazó la anterior).`);
    return true;

  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);

    // El producto ya no existe en WC: borrar el mapeo para que el sync lo busque por SKU o lo recree.
    // La imagen queda en la carpeta y se sube cuando el producto vuelva a existir.
    if (/products\/\d+\S*\s->\s404/.test(msg)) {
      try {
        await pool.query(
          'DELETE FROM woocommerce_products WHERE tienda_id = $1 AND producto_codigo = $2',
          [tienda.id, codigoUpper]
        );
        console.warn(`${tag} Producto ${codigoUpper} no existe en WC (404). Mapeo eliminado; el sync lo resolverá. Imagen pendiente.`);
      } catch (dbErr) {
        console.error(`${tag} No se pudo limpiar el mapeo de ${codigoUpper}:`, dbErr);
      }
      return false;
    }

    console.error(`${tag} Error procesando imagen ${fileName}:`, err);
    return false; // el archivo queda en la carpeta para reintentar
  } finally {
    processingImages.delete(lockKey);
  }
}