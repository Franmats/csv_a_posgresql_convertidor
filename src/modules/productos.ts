import fs from 'fs';
import path from 'path';
import { pool } from '../config/db';
import { from as copyFrom } from 'pg-copy-streams';
import { pipeline } from 'stream/promises';
import iconv from 'iconv-lite';
import { Tienda } from '../types/tienda';
import { updateOrderStatus } from './woocommerce/services/woocommerce.service';

// ─── BULK ARTICULOS ───────────────────────────────────────────

export async function bulkArticulos(filePath: string, tienda: Tienda): Promise<void> {
  const cols = detectColumns(filePath);

  if (cols < 7 || cols > 9) {
    throw new Error(`Formato inválido: ${cols} columnas (se esperan 7, 8 o 9).`);
  }

  let copyColumns: string;
  if (cols === 9) {
    copyColumns = 'codigo, nombre, descripcion, codigo_barras, precio, precio_descuento, stock, rubro, precio_mayorista';
  } else if (cols === 8) {
    copyColumns = tienda.tiene_precio_mayorista
      ? 'codigo, nombre, codigo_barras, precio, precio_descuento, stock, rubro, precio_mayorista'
      : 'codigo, nombre, descripcion, codigo_barras, precio, precio_descuento, stock, rubro';
  } else {
    copyColumns = 'codigo, nombre, codigo_barras, precio, precio_descuento, stock, rubro';
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    await client.query(`
      CREATE TEMP TABLE tmp_articulos (
        codigo           TEXT,
        nombre           TEXT,
        descripcion      TEXT,
        codigo_barras    TEXT,
        precio           TEXT,
        precio_descuento TEXT,
        stock            TEXT,
        rubro            TEXT,
        precio_mayorista TEXT
      ) ON COMMIT DROP
    `);

    const copyStream = client.query(
      copyFrom(`COPY tmp_articulos(${copyColumns}) FROM STDIN WITH (FORMAT csv)`)
    );

    const fileStream = fs.createReadStream(filePath);
    const convertStream = fileStream
      .pipe(iconv.decodeStream('win1252'))
      .pipe(iconv.encodeStream('utf8'));

    await pipeline(convertStream, copyStream);

    // Upsert directo en productos (Simple + Mayorista opcional)
    await client.query(`
      INSERT INTO productos (
        tienda_id, codigo, sku, nombre, descripcion, codigo_barras,
        precio, precio_descuento, precio_mayorista, stock, rubro, tipo, activo
      )
      SELECT DISTINCT ON (TRIM(codigo))
        $1,
        TRIM(codigo),
        TRIM(codigo),
        TRIM(nombre),
        NULLIF(TRIM(descripcion), ''),
        NULLIF(TRIM(codigo_barras), ''),
        COALESCE(NULLIF(TRIM(precio), '')::numeric, 0),
        CASE WHEN TRIM(precio_descuento) = TRIM(precio) THEN NULL
             ELSE NULLIF(TRIM(precio_descuento), '')::numeric
        END,
        COALESCE(NULLIF(TRIM(precio_mayorista), '')::numeric, 0),
        COALESCE(NULLIF(TRIM(stock), '')::integer, 0),
        NULLIF(TRIM(rubro), ''),
        'simple',
        TRUE
      FROM tmp_articulos
      WHERE TRIM(codigo) != ''
      ORDER BY TRIM(codigo)
      ON CONFLICT (tienda_id, codigo) DO UPDATE SET
        nombre           = EXCLUDED.nombre,
        descripcion      = EXCLUDED.descripcion,
        codigo_barras    = EXCLUDED.codigo_barras,
        precio           = EXCLUDED.precio,
        precio_descuento = EXCLUDED.precio_descuento,
        precio_mayorista = CASE 
          WHEN EXCLUDED.precio_mayorista > 0 THEN EXCLUDED.precio_mayorista 
          ELSE productos.precio_mayorista 
        END,
        stock            = EXCLUDED.stock,
        rubro            = EXCLUDED.rubro,
        activo           = TRUE,
        updated_at       = CASE
          WHEN
            productos.nombre           IS DISTINCT FROM EXCLUDED.nombre OR
            productos.descripcion      IS DISTINCT FROM EXCLUDED.descripcion OR
            productos.codigo_barras    IS DISTINCT FROM EXCLUDED.codigo_barras OR
            productos.precio           IS DISTINCT FROM EXCLUDED.precio OR
            productos.precio_descuento IS DISTINCT FROM EXCLUDED.precio_descuento OR
            (EXCLUDED.precio_mayorista > 0 AND productos.precio_mayorista IS DISTINCT FROM EXCLUDED.precio_mayorista) OR
            productos.stock            IS DISTINCT FROM EXCLUDED.stock OR
            productos.rubro            IS DISTINCT FROM EXCLUDED.rubro OR
            productos.activo           IS DISTINCT FROM TRUE
          THEN NOW()
          ELSE productos.updated_at
        END
    `, [tienda.id]);

    await client.query('COMMIT');
    console.log(`[CsvWatcher][${tienda.nombre}] Bulk artículos completado (${cols} columnas).`);

  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
function detectColumns(filePath: string): number {
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.alloc(4096);
  const bytes = fs.readSync(fd, buf, 0, 4096, 0);
  fs.closeSync(fd);

  const firstLine = iconv.decode(buf.subarray(0, bytes), 'win1252').split(/\r?\n/)[0];

  let cols = 1;
  let inQuotes = false;
  for (const ch of firstLine) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === ',' && !inQuotes) cols++;
  }
  return cols;
}

// ─── DESACTIVAR PRODUCTO ──────────────────────────────────────
export async function deleteProducto(filePath: string, tienda: Tienda): Promise<void> {
  const fileName = path.basename(filePath);
  const match = fileName.match(/delete_([^\.]+)\.csv$/);

  if (!match) throw new Error('Formato inválido de delete: se esperaba delete_[codigo].csv');

  const codigo = match[1];

  const { rowCount } = await pool.query(`
    UPDATE productos 
    SET activo = FALSE, updated_at = NOW()
    WHERE tienda_id = $1 AND codigo = $2
  `, [tienda.id, codigo]);

  if (rowCount === 0) {
    console.warn(`[CsvWatcher][${tienda.nombre}] Producto a desactivar ${codigo} no encontrado en la DB.`);
    return;
  }

  console.log(`[CsvWatcher][${tienda.nombre}] Producto ${codigo} desactivado en DB (pasará a borrador en WooCommerce).`);
}

// ─── INVOICED ─────────────────────────────────────────────────
// Si se usa
export async function markAsInvoiced(filePath: string, tienda: Tienda): Promise<void> {
  const fileName = path.basename(filePath);
  const match = fileName.match(/^invoiced_(\d+)\.txt$/);

  if (!match) throw new Error('Formato inválido');

  const woocommerce_id = parseInt(match[1]);

  const content = fs.readFileSync(filePath, 'utf8').trim().toLowerCase();
  const estadosValidos = ['completed', 'cancelled', 'refunded'];
  const nuevoEstado = estadosValidos.includes(content) ? content : 'completed';

  const { rowCount } = await pool.query(
    `UPDATE woocommerce_orders
     SET invoiced = TRUE, status = $1
     WHERE tienda_id = $2 AND woocommerce_id = $3`,
    [nuevoEstado, tienda.id, woocommerce_id]
  );

  if (rowCount === 0) {
    console.warn(`[CsvWatcher][${tienda.nombre}] Pedido ${woocommerce_id} no encontrado en la DB.`);
    return;
  }

  await updateOrderStatus(tienda, woocommerce_id, nuevoEstado);

  console.log(`[CsvWatcher][${tienda.nombre}] Pedido ${woocommerce_id} facturado → estado en WC: ${nuevoEstado}.`);
}