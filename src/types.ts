export type AppModule = 'compradores' | 'comercios' | 'admin';

export type DocType = 'RIF' | 'CEDULA';
export type StoredMerchantDocType = DocType | 'UNKNOWN';
export type UserRole = 'comprador' | 'vendedor' | 'admin' | 'super_admin';

export type BuyerKycStatus = 'unverified' | 'pending_review' | 'approved' | 'rejected';
export type AccountApprovalStatus = 'pending_review' | 'approved' | 'rejected';
export type MerchantVerificationStatus = 'unverified' | 'pending_review' | 'approved' | 'rejected';

export interface StoreLocation {
  lat: number;
  lng: number;
  country: 'VE';
  source: 'gps' | 'map_click';
}

export interface ExchangeRateInfo {
  rate: number;
  source: string;
  updatedAt: string;
  mode?: 'alcambio_api' | 'bcv_auto' | 'manual_admin';
  note?: string;
}

export interface PagoMovilInfo {
  bankCode?: string;
  bankName: string;
  phone: string;
  documentId: string;
  holderName: string;
}

export interface DeliveryZoneTariff {
  id: string;
  name: string;
  cityOrState: string;
  priceUsd: number;
  maxDistanceKm?: number;
  notes?: string;
}

export type DeliveryMode = 'disabled' | 'free' | 'flat' | 'zones';

export interface DeliveryConfig {
  mode: DeliveryMode;
  flatFeeUsd: number;
  freeOverUsd?: number;
  zones: DeliveryZoneTariff[];
  conditions?: string;
}

export interface StoreScheduleDay {
  day: 'Lun' | 'Mar' | 'Mie' | 'Jue' | 'Vie' | 'Sab' | 'Dom';
  open: boolean;
  from: string;
  to: string;
}

export interface DeviceRecord {
  id: string;
  name: string;
  userAgent: string;
  lastAccess: string;
  createdAt: string;
}

export type NotificationEventKey =
  | 'registro_aprobado_rechazado'
  | 'verificacion_identidad'
  | 'pago_recibido'
  | 'pago_verificado_rechazado'
  | 'pedido_confirmado'
  | 'pedido_preparando'
  | 'pedido_en_camino'
  | 'pedido_entregado'
  | 'pedido_cancelado'
  | 'reembolso_procesado'
  | 'transferencia_comercio'
  | 'soporte_tickets'
  | 'alerta_stock'
  | 'alerta_antifraude';

export type NotificationPreferences = Record<NotificationEventKey, boolean>;

export interface BuyerFamilyRecipient {
  id: string;
  name: string;
  relationship: string;
  phone: string;
  active: boolean;
  authorizationStatus: 'declared_unverified' | 'revoked';
}

export interface BuyerAccount {
  id: string;
  role: 'comprador';
  cedula: string;
  fullName: string;
  birthDate: string; // YYYY-MM-DD (18+ verified)
  phone: string;
  address: string;
  location: StoreLocation;
  refundPagoMovil: PagoMovilInfo;
  email: string;
  kycStatus: BuyerKycStatus;
  kycProvider?: string;
  kycSummary?: string;
  kycRejectionReason?: string;
  kycAttempts: number;
  kycUpdatedAt?: string;
  familyRecipients?: BuyerFamilyRecipient[];
  biometricConsentAccepted: boolean;
  biometricConsentAt?: string;
  biometricRetentionUntil?: string;
  suspended: boolean;
  suspensionReason?: string;
  accountApprovalStatus?: AccountApprovalStatus;
  accountRejectionReason?: string;
  notificationPrefs: NotificationPreferences;
  lastIp?: string;
  createdAt: string;
  updatedAt: string;
}

export interface BuyerKycSession {
  id: string;
  buyerUid: string;
  buyerName: string;
  cedula: string;
  status: BuyerKycStatus;
  provider: string;
  externalSessionId?: string;
  cedulaImageUrl: string;
  faceFrames: string[];
  instructions: string[];
  aiPrecheckSummary: string;
  aiPrecheckChecklist: {
    cedulaLegible: boolean;
    faceDetected: boolean;
    livenessConsistent: boolean;
    faceMatchesDocument: boolean;
  };
  biometricConsentAt: string;
  deleteAfter: string;
  reviewedByUid?: string;
  reviewedByName?: string;
  reviewNote?: string;
  createdAt: string;
  updatedAt: string;
}

export interface MerchantAccount {
  id: string;
  sellerName: string;
  storeName: string;
  slug: string;
  docType: StoredMerchantDocType;
  docNumber: string;
  seniatStatus:
    | 'verified_seniat'
    | 'verified_web_records'
    | 'valid_format_seniat_unreachable'
    | 'invalid_format'
    | 'invalid_digit'
    | 'pending'
    | 'verified'
    | 'rejected'
    | 'correction_required'
    | 'manual_review'
    | 'unavailable';
  seniatTaxpayerName?: string | null;
  representativeCedula?: string | null;
  fiscalStatus?: 'pending' | 'verified' | 'rejected' | 'correction_required' | 'manual_review' | 'unavailable';
  fiscalTaxpayerType?: 'ordinario' | 'especial' | 'formal' | 'persona_natural' | 'sin_definir';
  fiscalTradeName?: string | null;
  fiscalAddress?: string | null;
  fiscalEmail?: string | null;
  fiscalSource?: string | null;
  fiscalReference?: string | null;
  fiscalMessage?: string | null;
  fiscalCheckedAt?: string | null;
  phone: string;
  payoutBank: string;
  payoutPhone: string;
  payoutDocument: string;
  payoutHolderName?: string;
  email: string;
  description: string;
  website: string;
  address: string;
  location: StoreLocation | null;
  deliveryEnabled: boolean;
  deliveryConfig: DeliveryConfig;
  scheduleSummary: string;
  schedule: StoreScheduleDay[];
  logoUrl: string;
  verified: boolean;
  verifiedAt?: string;
  verificationStatus?: MerchantVerificationStatus;
  verificationSummary?: string;
  verificationRejectionReason?: string;
  suspended: boolean;
  suspensionReason?: string;
  suspendedUntil?: string;
  strikes: number;
  strikeReason?: string;
  strikeHistory?: MerchantStrikeEntry[];
  accountStatus: 'activa' | 'suspendida' | 'eliminacion_solicitada';
  accountApprovalStatus?: AccountApprovalStatus;
  accountRejectionReason?: string;
  isAdmin: boolean;
  adminRole?: 'admin' | 'super_admin';
  deletionRequested: boolean;
  storeUrl: string;
  ratingAverage: number;
  ratingCount: number;
  devices: DeviceRecord[];
  lastIp?: string;
  createdAt: string;
  updatedAt: string;
}

export interface MerchantStrikeEntry {
  strikeNumber: number;
  reason: string;
  adminUid: string;
  adminName: string;
  createdAt: string;
  expiresAt?: string;
  expired?: boolean;
  clearedByName?: string;
  clearedAt?: string;
}

export interface AccountCreationRequest {
  id: string;
  uid: string;
  accountType: 'comprador' | 'comercio';
  fullName: string;
  storeName?: string;
  email: string;
  phone: string;
  docType: DocType;
  docNumber: string;
  seniatStatus?: string;
  seniatTaxpayerName?: string;
  address?: string;
  status: AccountApprovalStatus;
  reviewedByUid?: string;
  reviewedByName?: string;
  rejectionReason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface MerchantVerificationRequest {
  id: string;
  merchantUid: string;
  sellerName: string;
  storeName: string;
  slug: string;
  requestType: 'verificacion_rif_identidad' | 'verificacion_identidad' | 'actualizacion_a_rif';
  docType: StoredMerchantDocType;
  docNumber: string;
  seniatStatus: string;
  seniatTaxpayerName?: string;
  status: 'pending_review' | 'approved' | 'rejected';
  provider: string;
  aiPrecheckApproved: boolean;
  aiPrecheckSummary: string;
  checklist?: {
    cedulaOk: boolean;
    rifOk: boolean;
    faceVideoOk: boolean;
    instructionsFollowed: boolean;
    faceMatchesDocument?: boolean;
  };
  cedulaImageUrl?: string;
  rifImageUrl?: string;
  faceFrames: string[];
  instructions: string[];
  reviewedByUid?: string;
  reviewedByName?: string;
  rejectionReason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AdminAuthorizedDeviceEntry {
  id: string;
  name: string;
  userAgent: string;
  ip: string;
  boundAt: string;
  lastAccessIp: string;
  lastPingAt: string;
  status?: 'activo' | 'obsoleto';
}

export interface AdminRevokedDeviceEntry {
  id: string;
  name: string;
  revokedAt: string;
  revokedByUid: string;
  revokedByEmail: string;
  reason: string;
}

export interface AdminUserRecord {
  uid: string;
  email: string;
  name: string;
  role: 'admin' | 'super_admin';
  active: boolean;
  lastOnlineAt: string;
  authorizedDevices?: AdminAuthorizedDeviceEntry[];
  revokedDevices?: AdminRevokedDeviceEntry[];
  authorizedDeviceId?: string;
  authorizedDeviceName?: string;
  authorizedIp?: string;
  deviceBoundAt?: string;
  lastAccessIp?: string;
  createdAt: string;
}

export interface AdminDeviceLockStatus {
  allowed: boolean;
  firstBinding: boolean;
  persistedInFirestore: boolean;
  collectionName?: string;
  maxDevices?: number;
  usedDevices?: number;
  devices?: AdminAuthorizedDeviceEntry[];
  revokedDevices?: AdminRevokedDeviceEntry[];
  canRecover?: boolean;
  isSuperAdmin?: boolean;
  boundAdminEmail?: string;
  boundDeviceId: string;
  boundDeviceName: string;
  boundIp: string;
  currentIp: string;
  boundAt: string;
  reason?: string;
  code?: string;
}

export interface PrimaryAdminDeviceRecord {
  id: string;
  adminUid: string;
  adminEmail: string;
  adminName: string;
  maxDevices: number;
  devices: AdminAuthorizedDeviceEntry[];
  revokedDevices?: AdminRevokedDeviceEntry[];
  authorizedDeviceId: string;
  authorizedDeviceName: string;
  authorizedDeviceUa: string;
  authorizedIp: string;
  deviceBoundAt: string;
  lastAccessIp: string;
  lastPingAt: string;
  createdAt: string;
  updatedAt: string;
}

export type ProductApprovalStatus = 'pending_review' | 'approved' | 'rejected';

export interface Product {
  id: string;
  merchantId: string;
  storeName: string;
  storeSlug?: string;
  name: string;
  description: string;
  barcode?: string;
  category: string;
  subcategory: string;
  price: number;
  currency: 'USD' | 'VES';
  priceUsd: number | null;
  priceVes: number | null;
  packageCostUsd?: number | null;
  packageUnits?: number | null;
  unitCostUsd?: number | null;
  profitMarginPercent?: number | null;
  storeCommissionPercent?: number | null;
  offerPriceUsd?: number | null;
  isOffer: boolean;
  available: boolean;
  exchangeRate: number | null;
  stock: number;
  minStockAlert?: number;
  comboSummary?: string;
  bulkDiscountMinQty?: number | null;
  bulkDiscountPercent?: number | null;
  salesCount?: number;
  ratingAverage?: number;
  ratingCount?: number;
  imageUrl: string;
  imageSource: 'upload' | 'google_preset';
  googleSourceUrl?: string;
  moderatedBlocked?: boolean;
  moderatedByAi?: 'gemini' | 'local_engine' | 'human_admin' | 'admin_fallback';
  moderationSummary?: string;
  moderationModel?: string;
  moderationFallbackUsed?: boolean;
  moderationConfidence?: number;
  approvalStatus?: ProductApprovalStatus;
  adminApproved?: boolean;
  reviewedByUid?: string;
  reviewedByName?: string;
  rejectionReason?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface CategoryRecord {
  id: string;
  name: string;
  subcategories: string[];
  active: boolean;
  order: number;
  createdAt?: string;
}

export interface PublicStorePreview {
  merchantId: string;
  storeName: string;
  slug: string;
  docType: StoredMerchantDocType;
  seniatStatus: MerchantAccount['seniatStatus'];
  description: string;
  website: string;
  address: string;
  location: StoreLocation | null;
  deliveryEnabled: boolean;
  deliveryConfig: DeliveryConfig;
  scheduleSummary: string;
  schedule: StoreScheduleDay[];
  logoUrl: string;
  whatsappPublic: string;
  verified: boolean;
  suspended: boolean;
  strikes: number;
  suspensionReason?: string;
  suspendedUntil?: string;
  ratingAverage: number;
  ratingCount: number;
  products: Product[];
}

export interface PublicStoreDirectoryItem {
  merchantId: string;
  slug: string;
  storeName: string;
  docType: StoredMerchantDocType;
  description: string;
  address: string;
  location: StoreLocation | null;
  deliveryEnabled: boolean;
  deliveryConfig: DeliveryConfig;
  scheduleSummary: string;
  schedule?: StoreScheduleDay[];
  logoUrl: string;
  whatsappPublic: string;
  verified: boolean;
  strikes: number;
  website: string;
  ratingAverage: number;
  ratingCount: number;
}

export interface CartItem {
  productId: string;
  merchantId: string;
  storeSlug: string;
  storeName: string;
  productName: string;
  imageUrl: string;
  unitPriceUsd: number;
  quantity: number;
  maxStock: number;
  comboSummary?: string;
  bulkDiscountMinQty?: number | null;
  bulkDiscountPercent?: number | null;
}

export type SubOrderStatus =
  | 'Pago pendiente'
  | 'Comprobante enviado'
  | 'Pago en verificación'
  | 'Pago aprobado'
  | 'Pedido recibido por la tienda'
  | 'Preparando pedido'
  | 'En camino'
  | 'Entregado'
  | 'Recepción confirmada'
  | 'Cancelado'
  | 'Rechazado por tienda';

export type PaymentVerificationStatus =
  | 'pending_proof'
  | 'submitted'
  | 'approved'
  | 'rejected';

export type StorePayoutStatus =
  | 'Pendiente de entrega'
  | 'Pendiente de confirmación del comprador'
  | 'Disponible para transferencia'
  | 'Transferencia en proceso'
  | 'Pagado'
  | 'Cancelado';

export interface SubOrderItem {
  productId: string;
  name: string;
  quantity: number;
  unitPriceUsd: number;
  subtotalUsd: number;
  imageUrl?: string;
}

export interface MasterPurchase {
  id: string;
  buyerUid: string;
  buyerName: string;
  buyerPhone: string;
  deliveryAddress: string;
  deliveryLocation: StoreLocation | null;
  paymentMethod: 'pago_movil' | 'transferencia';
  paymentBankOrigin: string;
  paymentReference: string;
  paymentDateTime: string;
  paymentProofUrl: string;
  paymentStatus: PaymentVerificationStatus;
  paymentAiStatus?: 'clear' | 'pending_human_review' | 'inconclusive';
  paymentAiConfidence?: number;
  paymentAiFlags?: string[];
  paymentAiSummary?: string;
  paymentAiDetails?: string[];
  paymentAiExtractedReference?: string;
  paymentAiExtractedBank?: string;
  paymentAiExtractedAmount?: number;
  paymentAiReferenceMatches?: boolean | null;
  paymentAiBankMatches?: boolean | null;
  paymentAiAmountMatches?: boolean | null;
  paymentAiMetadataPresent?: boolean;
  paymentAiMetadataSoftware?: string[];
  paymentRejectionReason?: string;
  productsSubtotalUsd: number;
  deliveryTotalUsd: number;
  grandTotalUsd: number;
  grandTotalVes: number;
  exchangeRate: number;
  rateSource: string;
  subOrderIds: string[];
  verifiedByAdminUid?: string;
  verifiedByAdminName?: string;
  verifiedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SubOrder {
  id: string;
  masterPurchaseId: string;
  buyerUid: string;
  buyerName: string;
  buyerPhone: string;
  merchantId: string;
  storeSlug: string;
  storeName: string;
  deliveryAddress: string;
  deliveryLocation: StoreLocation | null;
  deliveryZoneLabel: string;
  items: SubOrderItem[];
  productsSubtotalUsd: number;
  deliveryCostUsd: number; // Excluded from 20% commission
  alExpressCommissionUsd: number; // Strictly 20% of productsSubtotalUsd
  storeNetProductsUsd: number; // Strictly 80% of productsSubtotalUsd
  totalChargeUsd: number; // productsSubtotalUsd + deliveryCostUsd
  exchangeRate: number;
  rateSource: string;
  paymentStatus: PaymentVerificationStatus;
  status: SubOrderStatus;
  payoutStatus: StorePayoutStatus;
  payoutId?: string;
  rejectionReason?: string;
  cancellationRequested?: boolean;
  cancellationReason?: string;
  cancellationStatus?: 'none' | 'requested' | 'approved' | 'rejected';
  buyerConfirmedAt?: string;
  deliveryProofUrl?: string;
  deliveryProofType?: DeliveryProofMediaType;
  deliveryProofAt?: string;
  deliveryProofNotes?: string;
  archived: boolean;
  reviewed: boolean;
  createdAt: string;
  updatedAt: string;
}

export type DeliveryProofMediaType = 'image' | 'video';

export type DeliveryProofSourceType = 'subpedido' | 'fiado_despensa';

export interface DeliveryProofAiPrecheck {
  status: 'clear' | 'pending_human_review' | 'inconclusive';
  confidence: number;
  flags: string[];
  summary: string;
  details: string[];
  evidenceHash: string;
  evidenceType: 'image' | 'video_frame';
}

export interface DeliveryProofPayload {
  url: string;
  mediaType: DeliveryProofMediaType;
  notes?: string;
  recipientName?: string;
  recipientRelationship?: string;
  recipientAuthorizationVerified?: boolean;
  aiPrecheck?: DeliveryProofAiPrecheck;
}

export interface DeliveryProofRecord {
  id: string;
  sourceType: DeliveryProofSourceType;
  referenceId: string;
  masterPurchaseId?: string;
  merchantId: string;
  storeName: string;
  storeSlug?: string;
  buyerUid?: string;
  buyerName: string;
  buyerPhone?: string;
  deliveryAddress: string;
  mediaUrl: string;
  mediaType: DeliveryProofMediaType;
  notes?: string;
  recipientName?: string;
  recipientRelationship?: string;
  aiPrecheckStatus?: 'clear' | 'pending_human_review' | 'inconclusive';
  aiPrecheckConfidence?: number;
  aiPrecheckFlags?: string[];
  aiReviewSummary?: string;
  aiPrecheckDetails?: string[];
  aiEvidenceType?: 'image' | 'video_frame';
  aiRequiresHumanReview?: boolean;
  totalUsd?: number;
  adminReviewed: boolean;
  reviewedByUid?: string;
  reviewedByName?: string;
  reviewedAt?: string;
  deliveredAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface StorePayoutRecord {
  id: string;
  merchantId: string;
  storeName: string;
  subOrderIds: string[];
  productsGrossUsd: number;
  commissionUsd: number;
  netProductsUsd: number;
  deliveryAmountUsd: number;
  totalTransferUsd: number;
  paidCurrency: 'USD' | 'VES';
  paidAmount: number;
  exchangeRate: number;
  status: 'Transferencia en proceso' | 'Pagado';
  bankDestination: string;
  pagoMovilPhone: string;
  pagoMovilDoc: string;
  referenceNumber: string;
  transferDate: string;
  receiptUrl: string;
  adminUid: string;
  adminName: string;
  createdAt: string;
  updatedAt: string;
}

export interface RefundRecord {
  id: string;
  masterPurchaseId: string;
  subOrderId: string;
  buyerUid: string;
  buyerName: string;
  merchantId: string;
  storeName: string;
  amountUsd: number;
  currency: 'USD' | 'VES';
  amountPaid: number;
  exchangeRate: number;
  reason: string;
  buyerRefundPagoMovil: PagoMovilInfo;
  status: 'Pendiente' | 'En proceso' | 'Reembolsado';
  referenceNumber?: string;
  receiptUrl?: string;
  refundDate?: string;
  adminUid?: string;
  adminName?: string;
  createdAt: string;
  updatedAt: string;
}

export interface VerifiedReview {
  id: string;
  subOrderId: string;
  buyerUid: string;
  buyerAlias: string;
  merchantId: string;
  storeSlug: string;
  productId?: string;
  rating: number; // 1..5
  comment: string;
  imageUrls: string[];
  createdAt: string;
}

export interface LegalAccountingRecord {
  id: string;
  subOrderId: string;
  masterPurchaseId: string;
  buyerUid: string;
  merchantId: string;
  storeName: string;
  productsSubtotalUsd: number;
  deliveryCostUsd: number;
  alExpressCommissionUsd: number;
  storeNetProductsUsd: number;
  exchangeRate: number;
  paymentReference: string;
  confirmedAt: string;
  retainedUntil: string;
}

export interface NotificationItem {
  id: string;
  targetUid: string;
  targetRole: 'comprador' | 'vendedor' | 'admin';
  eventKey: NotificationEventKey;
  title: string;
  body: string;
  linkModule?: AppModule;
  referenceId?: string;
  read: boolean;
  createdAt: string;
}

export interface AuditLogEntry {
  id: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole | 'system';
  action: string;
  targetType: string;
  targetId: string;
  details: string;
  createdAt: string;
}

export interface SeniatVerificationResult {
  valid: boolean;
  normalized: string;
  derivedRif?: string;
  docType: DocType;
  status:
    | 'verified_seniat'
    | 'verified_web_records'
    | 'valid_format_seniat_unreachable'
    | 'invalid_format'
    | 'invalid_digit'
    | 'pending'
    | 'verified'
    | 'rejected'
    | 'correction_required'
    | 'manual_review'
    | 'unavailable';
  fiscalStatus?: 'pending' | 'verified' | 'rejected' | 'correction_required' | 'manual_review' | 'unavailable';
  officialVerificationAvailable?: boolean;
  checkedAt?: string;
  portalUrl?: string;
  taxpayerName: string | null;
  ivaAgent: string | null;
  ivaContributor: string | null;
  source: 'seniat_xml' | 'google_records' | 'math_check' | 'format_check';
  message: string;
}

export interface GeoAddressAnalysis {
  streetAddress: string;
  streetType: string;
  streetName: string;
  sector: string;
  city: string;
  state: string;
  source:
    | 'ia_local_osm'
    | 'groq_osm'
    | 'gemini_osm'
    | 'openrouter_osm'
    | 'mistral_osm'
    | 'cerebras_osm'
    | 'google_geocode_v4'
    | 'osm_fallback'
    | 've_coords_fallback';
}

export interface GeoSearchResult {
  id: string;
  label: string;
  streetAddress: string;
  sector: string;
  city: string;
  state: string;
  lat: number;
  lng: number;
  source: string;
}

export interface GoogleImageOption {
  id: string;
  title: string;
  subtitle: string;
  imageUrl: string;
  originalImageUrl: string;
  sourceUrl: string;
  sourceHost: string;
  hasRealPhoto: boolean;
}

export interface AiMediaAttachment {
  kind: 'image' | 'video' | 'audio' | 'document';
  name: string;
  mimeType: string;
  dataUrl?: string;
  previewUrl?: string;
  fallbackFrames?: string[];
  textContent?: string;
}

export interface HelpChatMessage {
  role: 'user' | 'model';
  text: string;
  imagePreview?: string;
  mediaKind?: 'image' | 'video' | 'audio' | 'document';
  mediaName?: string;
  createdAt: string;
}

export interface HelpAssistantResponse {
  reply: string;
  mode: 'text' | 'vision' | 'admin';
  isAdminMode?: boolean;
  dbGrounded?: {
    connected: boolean;
    databaseId: string;
    storesCount: number;
    productsCount: number;
    categoriesCount: number;
    exchangeRateUsd: number | null;
    userOrdersCount: number;
    despensaCount: number;
    ticketsCount: number;
    adminQueueCount?: number;
  };
}

export interface ProductModerationResult {
  approved: boolean;
  decision?: 'approved' | 'rejected' | 'pending_review';
  requiresHumanReview?: boolean;
  provider?: 'gemini' | 'local_engine' | 'human_admin' | 'admin_fallback';
  model?: string;
  fallbackUsed?: boolean;
  confidence?: number;
  flags?: string[];
  circuitState?: 'closed' | 'open' | 'half_open';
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
  requiresHumanReview?: boolean;
  provider?: string;
  externalSessionId?: string;
  aiUnavailable?: boolean;
  aiEvaluated?: boolean;
  aiStatus?: 'clear' | 'pending_human_review' | 'inconclusive';
  aiConfidence?: number;
  aiFlags?: string[];
  aiReviewSummary?: string;
  cedulaOk: boolean;
  rifOk: boolean;
  faceVideoOk: boolean;
  instructionsFollowed: boolean;
  faceMatchesDocument?: boolean;
  summary: string;
  reason: string;
  checklist?: {
    cedulaMatch: boolean;
    rifMatch: boolean;
    livenessMatch: boolean;
    faceMatch?: boolean;
  };
}

export type SupportChatStatus = 'waiting_admin' | 'admin_connected' | 'closed';

export interface SupportChatSession {
  id: string;
  userUid: string;
  userRole: 'comprador' | 'vendedor';
  displayName: string;
  storeSlug?: string;
  email: string;
  docType?: DocType;
  docNumber: string;
  verified: boolean;
  suspended: boolean;
  contextSummary?: string;
  estimatedWaitMinutes: number;
  onlineAdminsCount: number;
  status: SupportChatStatus;
  aiDisconnected: boolean;
  assignedAdminUid?: string;
  assignedAdminName?: string;
  lastMessagePreview: string;
  closedBy?: 'user' | 'admin';
  closedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SupportChatMessage {
  id: string;
  chatId: string;
  ownerUid: string;
  senderUid: string;
  senderRole: 'comprador' | 'merchant' | 'admin' | 'system';
  senderName: string;
  text: string;
  imageUrl?: string;
  attachmentName?: string;
  createdAt: string;
}

export type TicketStatus = 'abierto' | 'en_proceso' | 'esperando_usuario' | 'cerrado';
export type TicketPriority = 'baja' | 'media' | 'alta';

export interface SupportTicket {
  id: string;
  ownerUid: string;
  ownerRole: 'comprador' | 'vendedor';
  ownerName: string;
  ownerEmail: string;
  subject: string;
  category: 'pagos' | 'pedidos' | 'verificacion' | 'reembolso' | 'soporte_tecnico' | 'otro';
  relatedSubOrderId?: string;
  priority: TicketPriority;
  status: TicketStatus;
  assignedAdminUid?: string;
  assignedAdminName?: string;
  estimatedWaitMinutes: number;
  lastReplyPreview: string;
  createdAt: string;
  updatedAt: string;
}

export interface SupportTicketMessage {
  id: string;
  ticketId: string;
  ownerUid: string;
  senderUid: string;
  senderRole: 'comprador' | 'vendedor' | 'admin' | 'system';
  senderName: string;
  text: string;
  attachmentUrl?: string;
  attachmentName?: string;
  createdAt: string;
}

export interface AiQuestionLog {
  id: string;
  userUid: string;
  userRole: 'comprador' | 'vendedor';
  displayName: string;
  docNumber: string;
  question: string;
  aiReply: string;
  contextSnapshot?: string;
  imageUrl?: string;
  hasCanvasDraw: boolean;
  adminReply?: string;
  adminName?: string;
  adminRepliedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentSettings {
  pagoMovilEnabled: boolean;
  pagoMovilBank: string;
  pagoMovilPhone: string;
  pagoMovilDocument: string;
  transferenciaEnabled: boolean;
  transferenciaBank: string;
  transferenciaAccount: string;
  transferenciaHolder: string;
  transferenciaDocument: string;
  updatedAt?: string;
  updatedBy?: string;
}

export type DespensaPaymentType = 'pago_tienda' | 'fiado';
export type DespensaSaleStatus =
  | 'pagado_verificado'
  | 'pendiente_verificacion'
  | 'fiado_pendiente'
  | 'pendiente_confirmacion_comprador';
export type DespensaOrigin = 'tienda_pos' | 'comprador_online';
export type DespensaDeliveryStatus = 'pendiente_despacho' | 'en_camino' | 'entregado';

export interface DespensaSaleItem {
  productId: string;
  name: string;
  category: string;
  quantity: number;
  unitPriceUsd: number;
  unitPriceVes: number;
  subtotalUsd: number;
  subtotalVes: number;
  imageUrl?: string;
}

export interface DespensaSaleRecord {
  id: string;
  merchantId: string;
  storeName: string;
  origin: DespensaOrigin;
  buyerUid?: string;
  customerName: string;
  customerPhone: string;
  customerCedula?: string;
  customerEmail?: string;
  requiresDelivery: boolean;
  deliveryAddress?: string;
  deliveryLocation?: StoreLocation | null;
  deliveryZoneLabel?: string;
  deliveryStatus?: DespensaDeliveryStatus;
  productsSubtotalUsd?: number;
  deliveryCostUsd?: number;
  paymentType: DespensaPaymentType;
  paymentMethodNote?: string;
  paymentVerified: boolean;
  paymentVerificationOrigin?: 'declaracion_vendedor_pos' | 'pendiente';
  bankVerified?: boolean;
  adminVerified?: boolean;
  stockDeducted: boolean;
  buyerConfirmed?: boolean;
  buyerConfirmedAt?: string;
  sellerConfirmed?: boolean;
  sellerConfirmedAt?: string;
  status: DespensaSaleStatus;
  items: DespensaSaleItem[];
  totalItemsCount: number;
  totalUsd: number;
  totalVes: number;
  exchangeRate: number;
  notes?: string;
  deliveryProofUrl?: string;
  deliveryProofType?: DeliveryProofMediaType;
  deliveryProofAt?: string;
  deliveryProofNotes?: string;
  verifiedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export type ExternalAiProviderId =
  | 'groq'
  | 'gemini'
  | 'openrouter'
  | 'mistral'
  | 'cerebras';

export type AiProviderId = 'ia_local' | ExternalAiProviderId;

export type PlatformApiKeyId = 'database' | 'google_maps' | AiProviderId;

export interface AiProviderRuntimeSummary {
  id: AiProviderId;
  label: string;
  configured: boolean;
  keyCount: number;
  healthyCount: number;
  statusCounts?: Record<string, number>;
  errorMessage?: string;
}

export interface LocalAiStateSummary {
  enabled: boolean;
  testedOk: boolean;
  activePrimary: boolean;
  mode: 'local_sin_api';
  lastTestedAt?: string;
  lastSummary?: string;
}

export interface LocalAiTestResult {
  ok: boolean;
  dbConnected: boolean;
  databaseId: string;
  storesCount: number;
  productsCount: number;
  categoriesCount: number;
  exchangeRateUsd: number | null;
  latencyMs: number;
  testedAt: string;
  summary: string;
  sampleQuery: string;
  sampleReply: string;
  errorMessage?: string;
}

export interface LocalAiChatResponse {
  ok: boolean;
  reply: string;
  provider: AiProviderId;
  usedFallback: boolean;
  dbConnected: boolean;
  databaseId: string;
  storesCount: number;
  productsCount: number;
  categoriesCount: number;
  exchangeRateUsd: number | null;
  latencyMs: number;
  errorMessage?: string;
}

export interface PlatformApiKeyRecord {
  id: PlatformApiKeyId;
  provider: PlatformApiKeyId;
  label: string;
  apiKey: string;
  apiKeys?: string;
  databaseId?: string;
  projectId?: string;
  authDomain?: string;
  appId?: string;
  storageBucket?: string;
  modo?: string;
  habilitadaPrincipal?: boolean;
  probadaOk?: boolean;
  ultimoTestResumen?: string;
  ultimoTestAt?: string;
  active: boolean;
  origin: 'firebase_config' | 'admin_panel' | 'server_env';
  existsInFirestore: boolean;
  updatedAt?: string;
  updatedBy?: string;
}

export interface PlatformApiKeysRuntimeStatus {
  localAi?: LocalAiStateSummary;
  groqKeyCount: number;
  groqHealthyCount: number;
  groqStatusCounts?: Record<string, number>;
  groqErrorMessage?: string;
  geminiKeyCount: number;
  geminiHealthyCount: number;
  geminiStatusCounts?: Record<string, number>;
  geminiErrorMessage?: string;
  aiProviders?: Record<AiProviderId, AiProviderRuntimeSummary>;
  totalHealthyAiProviders?: number;
  googleMapsConfigured: boolean;
  databaseConnected: boolean;
  databaseId: string;
}

export interface PlatformApiKeysBundle {
  database: PlatformApiKeyRecord;
  ia_local: PlatformApiKeyRecord;
  groq: PlatformApiKeyRecord;
  gemini: PlatformApiKeyRecord;
  openrouter: PlatformApiKeyRecord;
  mistral: PlatformApiKeyRecord;
  cerebras: PlatformApiKeyRecord;
  google_maps: PlatformApiKeyRecord;
  runtime?: PlatformApiKeysRuntimeStatus;
}

export interface StoreChatThread {
  id: string;
  buyerUid: string;
  buyerName: string;
  merchantId: string;
  storeSlug: string;
  storeName: string;
  storeLogoUrl?: string;
  lastMessage: string;
  lastSenderUid: string;
  lastSenderRole: 'comprador' | 'vendedor' | 'system';
  unreadMerchant: number;
  unreadBuyer: number;
  underInvestigation?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface StoreChatMessage {
  id: string;
  chatId: string;
  buyerUid: string;
  merchantId: string;
  senderUid: string;
  senderRole: 'comprador' | 'vendedor' | 'system';
  senderName: string;
  text: string;
  createdAt: string;
}

export interface SendModeratedChatResponse {
  ok: boolean;
  replayed?: boolean;
  chatId: string;
  status: 'approved' | 'rejected' | 'pending_review' | 'sanctioned';
  messageId?: string;
  heldMessageId?: string;
  infractionId?: string;
  infractionRecorded: boolean;
  infractionCount: number;
  infractionThreshold: number;
  sanctionApplied: boolean;
  sanctionActive: boolean;
  sanctionUntil?: string | null;
  provider?: string;
  fallbackUsed?: boolean;
  reason: string;
}

export interface HeldChatMessageRecord {
  id: string;
  chatId: string;
  buyerUid: string;
  buyerName: string;
  merchantUid: string;
  storeName: string;
  senderUid: string;
  senderRole: 'comprador' | 'vendedor';
  senderName: string;
  text: string;
  status: 'pending_review' | 'approved' | 'rejected' | string;
  provider: string;
  fallbackUsed: boolean;
  reason: string;
  flags: string[];
  reviewReason: string;
  reviewedBy: string;
  createdAt: string;
}

export interface ChatInfractionRecord {
  id: string;
  chatId: string;
  userUid: string;
  userRole: 'comprador' | 'vendedor';
  userName: string;
  storeName: string;
  excerpt: string;
  reason: string;
  provider: string;
  fallbackUsed: boolean;
  chatInfractionNumber: number;
  createdAt: string;
}

export interface MessagingSanctionRecord {
  userUid: string;
  userRole: 'comprador' | 'vendedor';
  userName: string;
  active: boolean;
  storedActiveFlag: boolean;
  sourceChatId: string;
  totalInfractions: number;
  reason: string;
  startDate: string;
  endDate: string;
  liftedBy: string;
  liftReason: string;
}

export interface ModerationAppealRecord {
  id: string;
  userUid: string;
  userEmail: string;
  type: string;
  referenceId: string;
  message: string;
  status: 'pending_review' | 'approved' | 'rejected' | string;
  adminResponse: string;
  reviewedBy: string;
  createdAt: string;
}

export interface ChatReportRecord {
  id: string;
  chatId: string;
  messageId: string;
  reporterUid: string;
  reporterRole: 'comprador' | 'vendedor';
  reporterName: string;
  reportedUid: string;
  reportedName: string;
  storeName: string;
  reasonCategory: 'scam' | 'harassment' | 'threats' | 'spam' | 'off_platform' | 'inappropriate' | 'other';
  description: string;
  status: 'pending_review' | 'resolved' | 'dismissed' | 'escalated' | string;
  adminResponse: string;
  resolvedBy: string;
  createdAt: string;
  resolvedAt: string;
}

export interface RestrictionHistoryEntry {
  id: string;
  targetUid: string;
  action: 'applied' | 'lifted' | string;
  durationDays: number;
  permanent: boolean;
  reason: string;
  actorUid: string;
  actorRole: string;
  actorName: string;
  createdAt: string;
}

export interface AdminChatSummary {
  id: string;
  buyerUid: string;
  buyerName: string;
  merchantUid: string;
  storeSlug: string;
  storeName: string;
  lastSenderRole: string;
  unreadBuyer: number;
  unreadMerchant: number;
  underInvestigation: boolean;
  updatedAt: string;
  createdAt: string;
}

export interface AdminChatInspectionResult {
  chat: AdminChatSummary;
  messages: StoreChatMessage[];
  auditReasonCategory: 'moderation' | 'support' | 'report_investigation';
  auditReason: string;
}

export interface ModerationOverviewPayload {
  circuit: {
    state: 'closed' | 'open' | 'half_open';
    consecutiveFailures: number;
    openedAt: number | null;
    nextProbeAt: number | null;
    lastFailureReason: string | null;
    lastSuccessAt: number | null;
    lastProviderUsed: string | null;
  };
  heldMessages: HeldChatMessageRecord[];
  infractions: ChatInfractionRecord[];
  sanctions: MessagingSanctionRecord[];
  appeals: ModerationAppealRecord[];
  reports?: ChatReportRecord[];
  restrictionHistory?: RestrictionHistoryEntry[];
}

export type PinRecoveryStatus =
  | 'abierto'
  | 'en_chat'
  | 'codigos_enviados'
  | 'verificado_cerrado'
  | 'cerrado_admin';

export interface PinRecoveryRequest {
  id: string;
  ownerUid: string;
  ownerName: string;
  ownerEmail: string;
  ownerPhone: string;
  ownerRole: string;
  status: PinRecoveryStatus;
  codesConfigured: boolean;
  codeSalt?: string;
  numeroHash?: string;
  correoHash?: string;
  configuredByUid?: string;
  configuredByName?: string;
  configuredAt?: string;
  verifiedAt?: string;
  closedAt?: string;
  lastMessage?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PinRecoveryMessage {
  id: string;
  requestId: string;
  ownerUid: string;
  senderUid: string;
  senderRole: 'usuario' | 'admin' | 'system';
  senderName: string;
  text: string;
  createdAt: string;
}

export type OfflineMouthStyle = 'sad' | 'neutral' | 'none';

export interface OfflineScreenConfig {
  enabled: boolean;
  delaySeconds: number;
  backgroundColor: string;
  textColor: string;
  title: string;
  subtitle: string;
  buttonText: string;
  showSadMouth: boolean;
  mouthStyle: OfflineMouthStyle;
  showInternetXIcon: boolean;
  showRetryButton: boolean;
  updatedByUid?: string;
  updatedByName?: string;
  updatedAt?: string;
}

export interface GlobalBannerConfig {
  active: boolean;
  title: string;
  message: string;
  level: 'info' | 'warning' | 'urgent';
  updatedByUid?: string;
  updatedByName?: string;
  updatedAt?: string;
}

export interface FavoriteItemRecord {
  id: string;
  buyerUid: string;
  kind: 'producto' | 'tienda';
  targetId: string;
  merchantId: string;
  targetName: string;
  targetSlug?: string;
  imageUrl?: string;
  createdAt: string;
}

export interface IpBlockRecord {
  id: string;
  ipKey: string;
  ipMask: string;
  active: boolean;
  reason: string;
  targetUid?: string;
  targetEmail?: string;
  targetName?: string;
  blockedByUid?: string;
  blockedByName?: string;
  unblockedByName?: string;
  unblockedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AntifraudAlertRecord {
  id: string;
  type: 'pin_fallido' | 'comprobante_rechazado' | 'acceso_sospechoso';
  userUid: string;
  userEmail: string;
  userName: string;
  userRole: string;
  ipKey: string;
  ipMask: string;
  attempts: number;
  details: string;
  resolved: boolean;
  resolvedByName?: string;
  createdAt: string;
}
