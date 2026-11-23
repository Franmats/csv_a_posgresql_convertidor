import { Request, Response } from 'express';
import { pool } from '../../../config/db';

export async function getProductoByCodigo(req: Request, res: Response): Promise<void> {
  const tienda_id = (req as any).tienda_id;
  const { codigo } = req.params;

  try {
    const { rows } = await pool.query(`
      SELECT
        codigo,
        nombre,
        descripcion,
        rubro,
        tiene_imagen,
        activo,
        precio,
        precio_descuento,
        precio_mayorista,
        stock,
        codigo_barras
      FROM productos
      WHERE tienda_id = $1 AND codigo = $2
      LIMIT 1
    `, [tienda_id, codigo]);

    if (rows.length === 0) {
      res.status(404).json({ error: 'Producto no encontrado' });
      return;
    }

    res.json({ producto: rows[0] });
  } catch (err) {
    res.status(500).json({ error: 'Error interno' });
  }
}

export async function getProductoByCodigoBarras(req: Request, res: Response): Promise<void> {
  const tienda_id = (req as any).tienda_id;
  const { codigo_barras } = req.params;

  try {
    const { rows } = await pool.query(`
      SELECT
        codigo,
        nombre,
        descripcion,
        rubro,
        tiene_imagen,
        activo,
        precio,
        precio_descuento,
        precio_mayorista,
        stock,
        codigo_barras
      FROM productos
      WHERE tienda_id = $1 AND codigo_barras = $2
      LIMIT 1
    `, [tienda_id, codigo_barras]);

    if (rows.length === 0) {
      res.status(404).json({ error: 'Producto no encontrado' });
      return;
    }

    res.json({ producto: rows[0] });
  } catch (err) {
    res.status(500).json({ error: 'Error interno' });
  }
}

export async function getProductos(req: Request, res: Response): Promise<void> {
  const tienda_id = (req as any).tienda_id;
  const { page = '1', limit = '50', rubro } = req.query;

  const offset = (parseInt(page as string) - 1) * parseInt(limit as string);
  try {
    const { rows } = await pool.query(`
      SELECT
        codigo,
        nombre,
        descripcion,
        rubro,
        tiene_imagen,
        activo,
        precio,
        precio_descuento,
        precio_mayorista,
        stock,
        codigo_barras
      FROM productos
      WHERE tienda_id = $1
        AND activo = TRUE
        ${rubro ? 'AND rubro = $4' : ''}
      ORDER BY nombre ASC
      LIMIT $2 OFFSET $3
    `, rubro ? [tienda_id, limit, offset, rubro] : [tienda_id, limit, offset]);

    const { rows: total } = await pool.query(`
      SELECT COUNT(*) as total
      FROM productos
      WHERE tienda_id = $1 AND activo = TRUE
      ${rubro ? 'AND rubro = $2' : ''}
    `, rubro ? [tienda_id, rubro] : [tienda_id]);

    res.json({
      productos: rows,
      total: parseInt(total[0].total),
      page: parseInt(page as string),
      limit: parseInt(limit as string),
    });
  } catch (err) {
    res.status(500).json({ error: 'Error interno' });
  }
}