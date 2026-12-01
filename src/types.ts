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

export interface GeoAddressAnalysis {
  streetAddress: string;
  streetType: string;
  streetName: string;
  sector: string;
  city: string;
  state: string;
  source: 'gemini_osm' | 'osm_fallback' | 've_coords_fallback';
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
  payoutBank: string;
  payoutPhone: string;
  payoutDocument: string;
  email: string;
  description: string;
  website: string;
  address: string;
  location: StoreLocation | null;
  deliveryEnabled: boolean;
  logoUrl: string;
  verified: boolean;
  verifiedAt?: string;
  verificationSummary?: string;
  suspended: boolean;
  suspensionReason?: string;
  suspendedUntil?: string;
  accountStatus?: 'activa' | 'suspendida' | 'eliminacion_solicitada';
  isAdmin: boolean;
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
  description: string;
  category: string;
  subcategory: string;
  price: number;
  currency: 'USD' | 'VES';
  priceUsd: number | null;
  priceVes: number | null;
  exchangeRate: number | null;
  stock: number;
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

export type ReservationStatus = 'Pendiente' | 'Confirmada' | 'Completada' | 'Cancelada';

export interface Reservation {
  id: string;
  merchantId: string;
  storeSlug: string;
  customerName: string;
  customerPhone: string;
  notes: string;
  productId: string;
  productName: string;
  quantity: number;
  totalUsd: number;
  pickupDate: string;
  status: ReservationStatus;
  createdAt: string;
  updatedAt: string;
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
  verified: boolean;
  suspended: boolean;
  suspensionReason?: string;
  suspendedUntil?: string;
  products: Product[];
}

export interface PublicStoreDirectoryItem {
  slug: string;
  storeName: string;
  docType: DocType;
  description: string;
  address: string;
  deliveryEnabled: boolean;
  logoUrl: string;
  verified: boolean;
  website: string;
}

export interface ProductModerationResult {
  approved: boolean;
  titleApt: boolean;
  descriptionApt: boolean;
  imageApt: boolean;
  reason: string;
  suggestions: string[];
  evaluatedWithAi: boolean;
  skippedAi?: boolean;
}

export interface IdentityVerificationResult {
  verified: boolean;
  aiUnavailable?: boolean;
  cedulaOk: boolean;
  rifOk: boolean;
  faceVideoOk: boolean;
  instructionsFollowed: boolean;
  summary: string;
  reason: string;
  checklist: {
    cedulaMatch: boolean;
    rifMatch: boolean;
    livenessMatch: boolean;
  };
}

export interface HelpChatMessage {
  id?: string;
  role: 'user' | 'assistant' | 'admin' | 'system';
  text: string;
  imageUrl?: string;
  senderName?: string;
  createdAt?: string;
}

export interface HelpAssistantResponse {
  reply: string;
  mode?: 'text';
}

export type SupportChatStatus = 'waiting_admin' | 'admin_connected' | 'closed';

export interface SupportChatSession {
  id: string;
  merchantId: string;
  storeName: string;
  storeSlug: string;
  merchantEmail: string;
  docType: DocType;
  docNumber: string;
  verified: boolean;
  suspended: boolean;
  status: SupportChatStatus;
  aiDisconnected: boolean;
  assignedAdminUid?: string;
  assignedAdminName?: string;
  lastMessagePreview: string;
  closedBy?: 'merchant' | 'admin';
  closedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SupportChatMessage {
  id: string;
  chatId: string;
  merchantId: string;
  senderUid: string;
  senderRole: 'merchant' | 'admin' | 'system';
  senderName: string;
  text: string;
  imageUrl?: string;
  createdAt: string;
}

export interface AiQuestionLog {
  id: string;
  merchantId: string;
  storeName: string;
  docType: DocType;
  docNumber: string;
  question: string;
  aiReply: string;
  imageUrl?: string;
  hasCanvasDraw: boolean;
  adminReply?: string;
  adminName?: string;
  adminRepliedAt?: string;
  createdAt: string;
  updatedAt: string;
}
