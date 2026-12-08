import fs from 'fs';
import path from 'path';
import { pool } from '../../config/db';
import { Tienda } from '../../types/tienda';
import { uploadProductImage } from '../woocommerce/services/woocommerce.service';

const SUPPORTED_FORMATS = ['.jpg', '.jpeg', '.png', '.webp', '.gif'];
const DB_MISSING_GRACE_MS = 2 * 60 * 60 * 1000; // 2 horas de espera antes de borrar si el producto aún no llegó a la DB
const processingImages = new Set<string>();

function safeUnlink(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (err: any) {
    if (err?.code !== 'ENOENT') {
      throw err;
    }
  }
}

export async function processImage(filePath: string, tienda: Tienda): Promise<boolean> {
  if (!fs.existsSync(filePath)) return false;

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

  // Verificar formato soportado
  if (!SUPPORTED_FORMATS.includes(ext)) {
    console.warn(`[ImageWatcher][${tienda.nombre}] Formato no soportado: ${fileName}`);
    return false;
  }

  if (!codigoUpper) return false;

  const lockKey = `${tienda.id}:${codigoUpper}`;
  if (processingImages.has(lockKey)) return false;

  processingImages.add(lockKey);

  try {
    // Verificar que el producto existe en la DB (aprovechando el índice directo sobre codigo)
    const { rows: productos } = await pool.query(
      'SELECT id FROM productos WHERE tienda_id = $1 AND codigo = $2',
      [tienda.id, codigoUpper]
    );

    if (productos.length === 0) {
      const fileAgeMs = Date.now() - stats.mtimeMs;
      if (fileAgeMs < DB_MISSING_GRACE_MS) {
        console.warn(`[ImageWatcher][${tienda.nombre}] Producto ${codigoUpper} no encontrado en DB aún, reintentando luego.`);
        return false;
      }

      console.warn(`[ImageWatcher][${tienda.nombre}] Producto ${codigoUpper} no encontrado en DB tras espera. Eliminando.`);
      safeUnlink(filePath);
      return false;
    }

    // Verificar que el producto existe en WooCommerce
    const { rows: wcProduct } = await pool.query(
      'SELECT woocommerce_id FROM woocommerce_products WHERE tienda_id = $1 AND producto_codigo = $2',
      [tienda.id, codigoUpper]
    );

    if (wcProduct.length === 0 || !wcProduct[0]?.woocommerce_id) {
      console.warn(`[ImageWatcher][${tienda.nombre}] Producto ${codigoUpper} no sincronizado en WC aún, reintentando luego.`);
      // No eliminamos el archivo — lo procesará en el próximo tick
      return false;
    }

    // Reconfirmar existencia antes de leer (por si fue movido/eliminado)
    if (!fs.existsSync(filePath)) return false;

    // Convertir imagen a base64
    const imageBuffer = fs.readFileSync(filePath);
    const base64 = imageBuffer.toString('base64');
    const mimeType = getMimeType(ext);

    // Subir imagen a WooCommerce reemplazando la anterior
    await uploadProductImage(tienda, wcProduct[0].woocommerce_id, base64, mimeType, fileName);

    // Actualizar tiene_imagen en la DB sin tocar updated_at para no disparar re-sync innecesario en WC
    await pool.query(
      `UPDATE productos SET tiene_imagen = TRUE
       WHERE tienda_id = $1 AND codigo = $2 AND tiene_imagen IS DISTINCT FROM TRUE`,
      [tienda.id, codigoUpper]
    );

    // Eliminar archivo procesado
    safeUnlink(filePath);

    console.log(`[ImageWatcher][${tienda.nombre}] Imagen ${fileName} subida a WC y eliminada.`);
    return true;

  } catch (err) {
    console.error(`[ImageWatcher][${tienda.nombre}] Error procesando imagen ${fileName}:`, err);
    return false;
  } finally {
    processingImages.delete(lockKey);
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