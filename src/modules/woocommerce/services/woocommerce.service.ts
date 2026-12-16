import crypto from 'crypto';
import path from 'path';
import { Tienda } from '../../../types/tienda';
import { WCProduct, WCVariation, WCOrder } from '../types/woocommerce';

const getBaseUrl = (tienda: Tienda) => `${tienda.wc_url}/wp-json/wc/v3`;

const getHeaders = (tienda: Tienda) => ({
  'Content-Type': 'application/json',
  'Authorization': 'Basic ' + Buffer.from(
    `${tienda.wc_consumer_key}:${tienda.wc_consumer_secret}`
  ).toString('base64'),
});

// ─── Productos simples ────────────────────────────────────────

export async function createSimpleProduct(tienda: Tienda, data: {
  codigo: string;
  nombre: string;
  descripcion: string | null;
  imagen: string | null;
  precio: number;
  precio_descuento: number | null;
  stock: number;
  sku: string | null;
  codigo_barras: string | null;
  category_id: number | null;
}): Promise<{ woocommerce_id: number }> {
  const cleanSku = (data.sku ?? data.codigo).trim();
  const res = await fetch(`${getBaseUrl(tienda)}/products`, {
    method: 'POST',
    headers: getHeaders(tienda),
    body: JSON.stringify({
      name: data.nombre.trim(),
      type: 'simple',
      status: 'publish',
      description: data.descripcion ?? '',
      sku: cleanSku,
      regular_price: data.precio.toString(),
      sale_price: data.precio_descuento?.toString() ?? '',
      manage_stock: true,
      stock_quantity: data.stock,
      ...(data.category_id ? { categories: [{ id: data.category_id }] } : {}),
      ...(data.imagen ? { images: [{ src: data.imagen }] } : {}),
    }),
  });

  if (!res.ok) {
    const errText = await res.text();

    // SKU duplicado — el producto ya existe, recuperar su ID
    if (res.status === 400) {
      try {
        const errJson = JSON.parse(errText);
        if (errJson.code === 'product_invalid_sku' && errJson.data?.resource_id) {
          console.log(`[WC] Producto ${cleanSku} ya existe en WC con ID ${errJson.data.resource_id}, recuperando mapeo...`);
          return { woocommerce_id: errJson.data.resource_id };
        }
        if (errJson.code === 'woocommerce_rest_product_not_created') {
          const existing = await getProductBySku(tienda, cleanSku);
          if (existing?.id) {
            console.log(`[WC] Producto ${cleanSku} recuperado de WC (ID ${existing.id}) tras error de tabla de búsqueda.`);
            return { woocommerce_id: existing.id };
          }
        }
      } catch { }
    }

    throw new Error(`WC createSimpleProduct error: ${res.status} - ${errText}`);
  }

  const product: WCProduct = await res.json();
  return { woocommerce_id: product.id };
}

export async function updateSimpleProduct(
  tienda: Tienda,
  woocommerce_id: number,
  data: {
    precio: number;
    precio_descuento: number | null;
    stock: number;
    category_id: number | null;
    nombre: string;
    descripcion: string | null;
  }
): Promise<void> {
  const res = await fetch(`${getBaseUrl(tienda)}/products/${woocommerce_id}`, {
    method: 'PUT',
    headers: getHeaders(tienda),
    body: JSON.stringify({
      name: data.nombre,
      description: data.descripcion ?? '',
      regular_price: data.precio.toString(),
      sale_price: data.precio_descuento?.toString() ?? '',
      stock_quantity: data.stock,
      ...(data.category_id ? { categories: [{ id: data.category_id }] } : {}),
    }),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`WC updateSimpleProduct error: ${res.status} - ${err}`);
  }
}

export async function updateOrderStatus(tienda: Tienda, order_id: number, status: string): Promise<void> {
  const res = await fetch(`${getBaseUrl(tienda)}/orders/${order_id}`, {
    method: 'PUT',
    headers: getHeaders(tienda),
    body: JSON.stringify({ status }),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`WC updateOrderStatus error: ${res.status} - ${err}`);
  }
}

// ─── Productos variables ──────────────────────────────────────

export async function createVariableProduct(tienda: Tienda, data: {
  codigo: string;
  nombre: string;
  descripcion: string | null;
  imagen: string | null;
  atributos: Record<string, string[]>;
  category_id: number | null;
}): Promise<{ woocommerce_id: number }> {
  const attributes = Object.entries(data.atributos).map(([name, options]) => ({
    name, options, variation: true, visible: true,
  }));

  const res = await fetch(`${getBaseUrl(tienda)}/products`, {
    method: 'POST',
    headers: getHeaders(tienda),
    body: JSON.stringify({
      name: data.nombre,
      type: 'variable',
      status: 'publish',
      description: data.descripcion ?? '',
      sku: data.codigo,
      attributes,
      ...(data.category_id ? { categories: [{ id: data.category_id }] } : {}),
      ...(data.imagen ? { images: [{ src: data.imagen }] } : {}),
    }),
  });

  if (!res.ok) {
    const errText = await res.text();

    // SKU duplicado — recuperar ID existente
    if (res.status === 400) {
      try {
        const errJson = JSON.parse(errText);
        if (errJson.code === 'product_invalid_sku' && errJson.data?.resource_id) {
          console.log(`[WC] Producto variable ${data.codigo} ya existe en WC con ID ${errJson.data.resource_id}, recuperando mapeo...`);
          return { woocommerce_id: errJson.data.resource_id };
        }
      } catch { }
    }

    throw new Error(`WC createVariableProduct error: ${res.status} - ${errText}`);
  }

  const product: WCProduct = await res.json();
  return { woocommerce_id: product.id };
}

export async function createVariation(tienda: Tienda,
  woocommerce_id: number,
  data: {
    sku: string | null;
    atributos: Record<string, string>;
    precio: number;
    precio_descuento: number | null;
    stock: number;
  }
): Promise<{ wc_variation_id: number }> {
  const attributes = Object.entries(data.atributos).map(([name, option]) => ({
    name,
    option,
  }));

  const res = await fetch(`${getBaseUrl(tienda)}/products/${woocommerce_id}/variations`, {
    method: 'POST',
    headers: getHeaders(tienda),
    body: JSON.stringify({
      sku: data.sku ?? '',
      regular_price: data.precio.toString(),
      sale_price: data.precio_descuento?.toString() ?? '',
      manage_stock: true,
      stock_quantity: data.stock,
      attributes,
    }),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`WC createVariation error: ${res.status} - ${err}`);
  }

  const variation: WCVariation = await res.json();
  return { wc_variation_id: variation.id };
}

export async function updateVariation(tienda: Tienda,
  woocommerce_id: number,
  wc_variation_id: number,
  data: {
    precio: number;
    precio_descuento: number | null;
    stock: number;
  }
): Promise<void> {
  const res = await fetch(
    `${getBaseUrl(tienda)}/products/${woocommerce_id}/variations/${wc_variation_id}`,
    {
      method: 'PUT',
      headers: getHeaders(tienda),
      body: JSON.stringify({
        regular_price: data.precio.toString(),
        sale_price: data.precio_descuento?.toString() ?? '',
        stock_quantity: data.stock,
      }),
    }
  );

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`WC updateVariation error: ${res.status} - ${err}`);
  }
}

export async function activateProduct(tienda: Tienda, woocommerce_id: number): Promise<void> {
  const res = await fetch(`${getBaseUrl(tienda)}/products/${woocommerce_id}`, {
    method: 'PUT',
    headers: getHeaders(tienda),
    body: JSON.stringify({ status: 'publish' }),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`WC activateProduct error: ${res.status} - ${err}`);
  }
}

export async function deactivateProduct(tienda: Tienda, woocommerce_id: number): Promise<void> {
  const res = await fetch(`${getBaseUrl(tienda)}/products/${woocommerce_id}`, {
    method: 'PUT',
    headers: getHeaders(tienda),
    body: JSON.stringify({ status: 'draft' }),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`WC deactivateProduct error: ${res.status} - ${err}`);
  }
}

export async function getOrder(tienda: Tienda, order_id: number): Promise<WCOrder> {
  const res = await fetch(`${getBaseUrl(tienda)}/orders/${order_id}`, {
    headers: getHeaders(tienda),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`WC getOrder error: ${res.status} - ${err}`);
  }

  return res.json();
}

// ─── Categorías ───────────────────────────────────────────────

export async function getCategoryByName(tienda: Tienda, nombre: string): Promise<number | null> {
  const res = await fetch(
    `${getBaseUrl(tienda)}/products/categories?search=${encodeURIComponent(nombre)}&per_page=10`,
    { headers: getHeaders(tienda) }
  );

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`WC getCategoryByName error: ${res.status} - ${err}`);
  }

  const categories = await res.json();
  const match = categories.find((c: any) => c.name.toLowerCase() === nombre.toLowerCase());
  return match ? match.id : null;
}

export async function createCategory(tienda: Tienda, nombre: string): Promise<number> {
  const res = await fetch(`${getBaseUrl(tienda)}/products/categories`, {
    method: 'POST',
    headers: getHeaders(tienda),
    body: JSON.stringify({ name: nombre }),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`WC createCategory error: ${res.status} - ${err}`);
  }

  const category = await res.json();
  return category.id;
}

// ─── Imágenes ─────────────────────────────────────────────────

const slugify = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

async function wpDeleteMedia(tienda: Tienda, id: number, headers: Record<string, string>): Promise<void> {
  let res = await fetch(`${tienda.wc_url}/wp-json/wp/v2/media/${id}?force=true`, {
    method: 'DELETE',
    headers,
    signal: AbortSignal.timeout(30_000),
  });

  // Fallback compatible con LiteSpeed/ModSecurity en Hostinger
  if (res.status === 403 || res.status === 405) {
    res = await fetch(`${tienda.wc_url}/wp-json/wp/v2/media/${id}`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json', 'X-HTTP-Method-Override': 'DELETE' },
      body: JSON.stringify({ force: true }),
      signal: AbortSignal.timeout(30_000),
    });
  }

  if (res.ok) {
    console.log(`[WC][${tienda.nombre}] Media anterior ${id} eliminada de WP.`);
  } else {
    console.warn(`[WC][${tienda.nombre}] No se pudo borrar media ${id}: ${res.status} ${await res.text()}`);
  }
}

export async function uploadProductImage(
  tienda: Tienda,
  woocommerce_id: number,
  image: Buffer,
  mimeType: string,
  fileName: string
): Promise<void> {
  if (!tienda.wp_user || !tienda.wp_app_password) {
    throw new Error('Faltan wp_user / wp_app_password para subir media a WordPress');
  }

  const wpHeaders = {
    Authorization: 'Basic ' + Buffer.from(
      `${tienda.wp_user}:${tienda.wp_app_password.replace(/\s+/g, '')}`
    ).toString('base64'),
    'User-Agent': 'SyncTiendaVirtual/1.0',
  };
  const wcHeaders = { ...getHeaders(tienda), 'User-Agent': 'SyncTiendaVirtual/1.0' };
  const wp = `${tienda.wc_url}/wp-json/wp/v2`;

  // Nombre determinístico: codigo-hash.ext  (el slug de WP queda predecible)
  const parsed = path.parse(fileName);
  const hash = crypto.createHash('sha256').update(image).digest('hex').slice(0, 10);
  const slug = `${slugify(parsed.name)}-${hash}`;
  const safeName = `${slug}${parsed.ext.toLowerCase()}`;

  // Lecturas: si fallan, abortar (no seguir a ciegas)
  const getJson = async (url: string, headers: Record<string, string>) => {
    const r = await fetch(url, {
      headers: { ...headers, 'Cache-Control': 'no-cache' },
      signal: AbortSignal.timeout(45_000),
    });
    if (!r.ok) throw new Error(`GET ${url} -> ${r.status} ${await r.text()}`);
    return r.json();
  };

  // 1. Detectar imágenes anteriores
  const product = await getJson(`${getBaseUrl(tienda)}/products/${woocommerce_id}?_=${Date.now()}`, wcHeaders);

  const oldIds = new Set<number>();
  for (const img of product.images ?? []) {
    const id = Number(img?.id);
    if (Number.isInteger(id) && id > 0) oldIds.add(id);
  }

  // En productos variables ?parent= arrastraría imágenes de variaciones: no se usa
  if (product.type !== 'variable') {
    const byParent = await getJson(
      `${wp}/media?parent=${woocommerce_id}&per_page=100&_fields=id&_=${Date.now()}`,
      wpHeaders
    );
    for (const m of byParent) {
      const id = Number(m?.id);
      if (Number.isInteger(id) && id > 0) oldIds.add(id);
    }
  }

  // 2. ¿Ya existe esta misma imagen en WP (reintento o huérfano)? Reusarla
  let newId: number | null = null;
  const existing = await getJson(`${wp}/media?slug=${encodeURIComponent(slug)}&_fields=id`, wpHeaders);
  if (Array.isArray(existing) && existing.length > 0) newId = Number(existing[0].id);

  // 3. Subir solo si no existe (con post=ID para que nunca quede sin padre)
  if (!newId) {
    const up = await fetch(`${wp}/media?post=${woocommerce_id}`, {
      method: 'POST',
      headers: {
        ...wpHeaders,
        'Content-Disposition': `attachment; filename="${safeName}"`,
        'Content-Type': mimeType,
      },
      body: new Uint8Array(image),
      signal: AbortSignal.timeout(60_000),
    });
    if (!up.ok) throw new Error(`WP uploadMedia error: ${up.status} - ${await up.text()}`);
    newId = Number((await up.json()).id);
  }

  // 4. Asignar como única imagen del producto
  const put = await fetch(`${getBaseUrl(tienda)}/products/${woocommerce_id}`, {
    method: 'PUT',
    headers: wcHeaders,
    body: JSON.stringify({ images: [{ id: newId }] }),
    signal: AbortSignal.timeout(45_000),
  });
  if (!put.ok) {
    // No se borra newId: el reintento lo encuentra por slug y lo reutiliza
    throw new Error(`WC assign image error: ${put.status} - ${await put.text()}`);
  }

  // 5. Recién ahora borrar las anteriores (excluyendo la nueva)
  oldIds.delete(newId);
  for (const id of oldIds) {
    try {
      await wpDeleteMedia(tienda, id, wpHeaders);
    } catch (err) {
      console.warn(`[WC][${tienda.nombre}] Error de red borrando media ${id}:`, err);
    }
  }
}

export async function getProductBySku(tienda: Tienda, sku: string): Promise<WCProduct | null> {
  const cleanSku = sku.trim();
  const res = await fetch(
    `${getBaseUrl(tienda)}/products?sku=${encodeURIComponent(cleanSku)}`,
    { headers: getHeaders(tienda) }
  );

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`WC getProductBySku error: ${res.status} - ${err}`);
  }

  const products: WCProduct[] = await res.json();
  if (products.length > 0) return products[0];

  // Si no está en publicados/borradores, buscar también en la papelera (trash)
  const trashRes = await fetch(
    `${getBaseUrl(tienda)}/products?sku=${encodeURIComponent(cleanSku)}&status=trash`,
    { headers: getHeaders(tienda) }
  );

  if (trashRes.ok) {
    const trashed: WCProduct[] = await trashRes.json();
    if (trashed.length > 0) return trashed[0];
  }

  return null;
}