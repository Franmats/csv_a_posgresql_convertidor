export interface Tienda {
  id: number;
  nombre: string;
  wc_url: string;
  wc_consumer_key: string;
  wc_consumer_secret: string;
  wc_webhook_secret: string;
  csv_watch_dir: string;
  pedidos_dir: string;
  images_dir: string;
  tiene_woocommerce: boolean;
  orders_last_check: Date | null;
  activo: boolean;
  tiene_precio_mayorista?: boolean;
  catalogo_api_token?: string | null;
  wp_user?: string | null;
  wp_app_password?: string | null;
}