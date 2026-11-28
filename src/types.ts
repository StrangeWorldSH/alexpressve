export type DocType = 'RIF' | 'CEDULA';

export type SeniatStatus =
  | 'verified_seniat'
  | 'verified_web_records'
  | 'valid_format_seniat_unreachable'
  | 'invalid_digit'
  | 'invalid_format';

export interface SeniatVerificationResult {
  valid: boolean;
  normalized: string;
  derivedRif?: string;
  docType: DocType;
  status: SeniatStatus;
  taxpayerName: string | null;
  ivaAgent: string | null;
  ivaContributor: string | null;
  source: 'seniat_xml' | 'google_records' | 'math_check' | 'format_check';
  message: string;
}

export interface StoreLocation {
  lat: number;
  lng: number;
  country: 'VE';
  source: 'gps' | 'map_click';
}

export interface GeoCheckResult {
  allowed: boolean;
  countryCode: string | null;
  inVenezuelaByCoords: boolean | null;
  message: string;
}

export interface DeviceRecord {
  id: string;
  name: string;
  userAgent: string;
  lastAccess: string;
  createdAt: string;
}

export interface MerchantAccount {
  id: string;
  sellerName: string; // Interno: no se muestra en la app pública de clientes
  storeName: string;
  slug: string;
  docType: DocType;
  docNumber: string;
  seniatStatus: SeniatStatus;
  seniatTaxpayerName: string | null;
  phone: string;
  email: string;
  description: string;
  website: string;
  address: string;
  location: StoreLocation | null;
  deliveryEnabled: boolean;
  logoUrl: string;
  suspended: boolean;
  deletionRequested: boolean;
  storeUrl?: string;
  devices: DeviceRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface GoogleImageOption {
  id: string;
  title: string;
  subtitle: string;
  imageUrl: string;
  originalImageUrl?: string;
  sourceUrl: string;
  sourceHost: string;
  hasRealPhoto: boolean;
}

export interface Product {
  id: string;
  merchantId: string;
  storeName: string;
  name: string;
  category: string;
  subcategory: string;
  price: number;
  currency: 'USD' | 'VES';
  priceUsd: number | null;
  priceVes: number | null;
  exchangeRate: number | null;
  imageUrl: string;
  imageSource: 'upload' | 'google_preset';
  googleSourceUrl?: string;
  createdAt: string;
}

export type OrderStatus = 'Pendiente' | 'Confirmado' | 'En camino' | 'Entregado';

export interface OrderItem {
  productId: string;
  name: string;
  quantity: number;
  unitPriceUsd: number;
}

export interface Order {
  id: string;
  merchantId: string;
  customerName: string;
  deliveryAddress: string;
  items: OrderItem[];
  totalUsd: number;
  status: OrderStatus;
  createdAt: string;
}

export interface ExchangeRateInfo {
  rate: number;
  source: string;
  updatedAt: string;
}

export interface PublicStorePreview {
  storeName: string;
  slug: string;
  docType: DocType;
  seniatStatus: SeniatStatus;
  description: string;
  website: string;
  address: string;
  location: StoreLocation | null;
  deliveryEnabled: boolean;
  logoUrl: string;
  suspended: boolean;
  products: Product[];
}

export interface HelpChatMessage {
  role: 'user' | 'assistant';
  text: string;
}
