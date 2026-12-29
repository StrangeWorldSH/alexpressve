import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  BadgeCheck,
  Ban,
  BarChart3,
  Bell,
  Bot,
  Camera,
  CheckCircle2,
  ClipboardList,
  Cpu,
  CreditCard,
  ExternalLink,
  Eye,
  EyeOff,
  FileArchive,
  FileText,
  FolderTree,
  Globe,
  Headset,
  IdCard,
  KeyRound,
  Landmark,
  LayoutDashboard,
  Loader2,
  Lock,
  LockOpen,
  LogOut,
  Megaphone,
  MoreVertical,
  Package,
  Paperclip,
  Phone,
  PhoneOff,
  Plus,
  RefreshCw,
  RotateCcw,
  ScanBarcode,
  Search,
  Send,
  Settings,
  ShieldAlert,
  ShieldCheck,
  ShoppingBag,
  Store,
  Ticket,
  Trash2,
  Upload,
  UserCheck,
  Users,
  Video,
  X,
  XCircle,
} from 'lucide-react';
import {
  DEFAULT_CATEGORIES,
  addTicketReply,
  adminAddMerchantStrike,
  adminBlockIp,
  adminCleanupExpiredMerchantStrikes,
  adminConfirmStorePayout,
  adminDeleteCategory,
  adminGrantVerification,
  adminMarkDeliveryProofReviewed,
  adminProcessRefund,
  adminRemoveAdminRole,
  adminResetMerchantStrikes,
  adminResolveAntifraudAlert,
  adminResolveCancellationRequest,
  adminReviewAccountRequest,
  adminReviewBuyerKyc,
  adminReviewMerchantVerification,
  adminReviewProduct,
  adminRevokeVerification,
  adminSaveAdminRole,
  adminSaveExchangeRateConfig,
  adminSaveGlobalBanner,
  adminSeedDefaultCategories,
  adminSetProductBlocked,
  adminStartStorePayout,
  adminClosePinRecoveryRequest,
  adminSetPinRecoveryCodes,
  adminSuspendBuyer,
  adminSuspendMerchant,
  adminUnblockIp,
  adminUnsuspendBuyer,
  adminUnsuspendMerchant,
  adminUpdateTicketStatus,
  adminUpsertCategory,
  adminVerifyMasterPayment,
  claimSupportChatAsAdmin,
  closeSupportChat,
  getLocalDeviceId,
  loadExchangeRateConfig,
  pingAdminOnline,
  replyToAiQuestionAsAdmin,
  revokeAdminAuthorizedDevice,
  sendNotification,
  sendPinRecoveryMessage,
  sendSupportMessage,
  slugify,
  subscribeAccountRequestsForAdmin,
  subscribeAccountingRecords,
  subscribeAdminsForAdmin,
  subscribeAiQuestionsForAdmin,
  subscribeAllAdminDeviceRecords,
  subscribeAllBlockedIpsForAdmin,
  subscribeAllBuyersForAdmin,
  subscribeAllKycSessionsForAdmin,
  subscribeAllMasterPurchasesForAdmin,
  subscribeAllMerchantsForAdmin,
  subscribeAllPayoutsForAdmin,
  subscribeAllProductsForAdmin,
  subscribeAllRefundsForAdmin,
  subscribeAllSubOrdersForAdmin,
  subscribeAllSupportChatsForAdmin,
  subscribeAllTicketsForAdmin,
  subscribeAntifraudAlertsForAdmin,
  subscribeAuditLogs,
  subscribeCategories,
  subscribeDeliveryProofsForAdmin,
  subscribeGlobalBanner,
  subscribeMerchantVerificationsForAdmin,
  subscribePinRecoveryMessages,
  subscribePinRecoveryRequestsForAdmin,
  subscribePrimaryAdminDeviceLock,
  subscribeSupportMessages,
  subscribeTicketReplies,
  toIpDocKey,
} from '../lib/api';
import { countActiveMerchantStrikes, isStrikeEntryActive, round2 } from '../lib/commission';
import { detectDeviceContext } from '../lib/device';
import { AlExpressLogoMark } from './AlExpressLogoMark';
import type {
  AccountCreationRequest,
  AdminDeviceLockStatus,
  AdminUserRecord,
  AiQuestionLog,
  AntifraudAlertRecord,
  AppModule,
  AuditLogEntry,
  BuyerAccount,
  BuyerKycSession,
  CategoryRecord,
  DeliveryProofRecord,
  ExchangeRateInfo,
  GlobalBannerConfig,
  IpBlockRecord,
  LegalAccountingRecord,
  MasterPurchase,
  MerchantAccount,
  MerchantVerificationRequest,
  NotificationEventKey,
  PinRecoveryMessage,
  PinRecoveryRequest,
  PrimaryAdminDeviceRecord,
  Product,
  RefundRecord,
  StorePayoutRecord,
  SubOrder,
  SupportChatMessage,
  SupportChatSession,
  SupportTicket,
  SupportTicketMessage,
  TicketStatus,
} from '../types';
import { ApiKeysSettingsPanel } from './ApiKeysSettingsPanel';
import { AdminModerationPanel, type ModerationSubTab } from './AdminModerationPanel';
import { AdminAdaptiveAiPanel } from './AdminAdaptiveAiPanel';
import { AdminFiscalPanel } from './FiscalPanels';
import { AdminAutoCleanupPanel } from './AdminAutoCleanupPanel';
import { AdminPlatformRifPanel } from './AdminPlatformRifPanel';
import { LocalAiConsolePanel } from './LocalAiConsolePanel';
import { AdminTrailerGeneratorPanel } from './AdminTrailerGeneratorPanel';
import { PaymentSettingsPanel } from './PaymentSettingsPanel';
import { VerificationBadge } from './VerificationBadge';

interface AdminConsoleProps {
  adminUid: string;
  adminEmail: string;
  adminName: string;
  adminRole: 'admin' | 'super_admin';
  deviceLockInfo?: AdminDeviceLockStatus | null;
  exchangeRate: ExchangeRateInfo | null;
  onRefreshRate: () => Promise<void>;
  onLogout: () => void;
  onSwitchModule?: (mod: AppModule) => void;
  unreadNotifications?: number;
  onOpenNotifications?: () => void;
}

type AdminSection =
  | 'dashboard'
  | 'compradores'
  | 'comercios'
  | 'verificaciones'
  | 'productos'
  | 'categorias'
  | 'pedidos'
  | 'evidencias'
  | 'pagos'
  | 'transferencias'
  | 'reembolsos'
  | 'cancelaciones'
  | 'soporte'
  | 'antifraude'
  | 'ia_logs'
  | 'ia_local'
  | 'trailer'
  | 'notificaciones'
  | 'pin'
  | 'fiscal'
  | 'rif_plataforma'
  | 'limpieza_auto'
  | 'configuracion';

export const AdminConsole: React.FC<AdminConsoleProps> = ({
  adminUid,
  adminEmail,
  adminName,
  adminRole,
  deviceLockInfo,
  exchangeRate,
  onRefreshRate,
  onLogout,
  onSwitchModule,
  unreadNotifications = 0,
  onOpenNotifications,
}) => {
  const device = detectDeviceContext();
  const [section, setSection] = useState<AdminSection>('dashboard');
  const [menuOpen, setMenuOpen] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [subError, setSubError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [previewMedia, setPreviewMedia] = useState<{ url: string; title: string; mediaType?: 'image' | 'video' } | null>(null);

  // Live Firestore subscriptions
  const [buyers, setBuyers] = useState<BuyerAccount[]>([]);
  const [merchants, setMerchants] = useState<MerchantAccount[]>([]);
  const [accountRequests, setAccountRequests] = useState<AccountCreationRequest[]>([]);
  const [merchantVerifications, setMerchantVerifications] = useState<MerchantVerificationRequest[]>([]);
  const [kycSessions, setKycSessions] = useState<BuyerKycSession[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<CategoryRecord[]>(DEFAULT_CATEGORIES);
  const [masterPurchases, setMasterPurchases] = useState<MasterPurchase[]>([]);
  const [subOrders, setSubOrders] = useState<SubOrder[]>([]);
  const [deliveryProofs, setDeliveryProofs] = useState<DeliveryProofRecord[]>([]);
  const [proofFilter, setProofFilter] = useState<'pending' | 'all'>('pending');
  const [payouts, setPayouts] = useState<StorePayoutRecord[]>([]);
  const [refunds, setRefunds] = useState<RefundRecord[]>([]);
  const [supportChats, setSupportChats] = useState<SupportChatSession[]>([]);
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [aiQuestions, setAiQuestions] = useState<AiQuestionLog[]>([]);
  const [adminsList, setAdminsList] = useState<AdminUserRecord[]>([]);
  const [primaryDeviceLock, setPrimaryDeviceLock] = useState<PrimaryAdminDeviceRecord | null>(null);
  const [allAdminDeviceRecords, setAllAdminDeviceRecords] = useState<PrimaryAdminDeviceRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [accountingRecords, setAccountingRecords] = useState<LegalAccountingRecord[]>([]);
  const currentDeviceId = useMemo(() => getLocalDeviceId(), []);

  // Section filters & forms
  const [searchTerm, setSearchTerm] = useState('');
  const [verifFilter, setVerifFilter] = useState<'all' | 'cuentas' | 'rif' | 'kyc'>('all');
  const [productFilter, setProductFilter] = useState<'all' | 'pending' | 'approved' | 'rejected'>('all');
  const [moderationSubView, setModerationSubView] = useState<
    'catalog' | ModerationSubTab | 'adaptive_ai' | 'help_ai_reviews' | 'chat_cleanup'
  >('catalog');
  const [moderationCounts, setModerationCounts] = useState({
    pendingHeld: 0,
    activeSanctions: 0,
    pendingAppeals: 0,
  });
  const [accountRejectNotes, setAccountRejectNotes] = useState<Record<string, string>>({});
  const [rifRejectNotes, setRifRejectNotes] = useState<Record<string, string>>({});
  const [kycRejectNotes, setKycRejectNotes] = useState<Record<string, string>>({});
  const [productRejectNotes, setProductRejectNotes] = useState<Record<string, string>>({});
  const [paymentRejectNotes, setPaymentRejectNotes] = useState<Record<string, string>>({});
  const [paymentBankConfirmed, setPaymentBankConfirmed] = useState<Record<string, boolean>>({});
  const [cancelNotes, setCancelNotes] = useState<Record<string, string>>({});

  // Merchant suspension & strike modals
  const [banTarget, setBanTarget] = useState<MerchantAccount | null>(null);
  const [banHours, setBanHours] = useState(24);
  const [banReason, setBanReason] = useState('');
  const [strikeTarget, setStrikeTarget] = useState<MerchantAccount | null>(null);
  const [strikeReason, setStrikeReason] = useState('');
  const [strikeExpireDays, setStrikeExpireDays] = useState<number>(60);

  // Antifraud, IP Block & Global Banner states
  const [antifraudAlerts, setAntifraudAlerts] = useState<AntifraudAlertRecord[]>([]);
  const [blockedIps, setBlockedIps] = useState<IpBlockRecord[]>([]);
  const [ipBlockModal, setIpBlockModal] = useState<{
    ipOrKey: string;
    reason: string;
    targetUid?: string;
    targetEmail?: string;
    targetName?: string;
  } | null>(null);
  const [manualBlockIp, setManualBlockIp] = useState('');
  const [manualBlockReason, setManualBlockReason] = useState('');

  const [globalBannerActive, setGlobalBannerActive] = useState(false);
  const [globalBannerLevel, setGlobalBannerLevel] = useState<'info' | 'warning' | 'urgent'>('info');
  const [globalBannerTitle, setGlobalBannerTitle] = useState('');
  const [globalBannerMsg, setGlobalBannerMsg] = useState('');

  // Buyer suspension modal
  const [buyerBanTarget, setBuyerBanTarget] = useState<BuyerAccount | null>(null);
  const [buyerBanReason, setBuyerBanReason] = useState('');

  // Category editor
  const [catName, setCatName] = useState('');
  const [catSubcats, setCatSubcats] = useState('');
  const [catOrder] = useState(10);

  // Payout confirmation modal
  const [payoutModal, setPayoutModal] = useState<StorePayoutRecord | null>(null);
  const [payCurrency, setPayCurrency] = useState<'USD' | 'VES'>('VES');
  const [payAmount, setPayAmount] = useState('');
  const [payRate, setPayRate] = useState('');
  const [payRef, setPayRef] = useState('');
  const [payDate, setPayDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [payFile, setPayFile] = useState<File | null>(null);

  // Refund confirmation modal
  const [refundModal, setRefundModal] = useState<RefundRecord | null>(null);
  const [refCurrency, setRefCurrency] = useState<'USD' | 'VES'>('VES');
  const [refAmount, setRefAmount] = useState('');
  const [refRate, setRefRate] = useState('');
  const [refCode, setRefCode] = useState('');
  const [refDate, setRefDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [refFile, setRefFile] = useState<File | null>(null);

  // Support & Tickets
  const [supportSubTab, setSupportSubTab] = useState<'live' | 'tickets'>('live');
  const [selectedChatId, setSelectedChatId] = useState('');
  const [chatMessages, setChatMessages] = useState<SupportChatMessage[]>([]);
  const [chatReply, setChatReply] = useState('');
  const [chatAttachFile, setChatAttachFile] = useState<File | null>(null);
  const [selectedTicketId, setSelectedTicketId] = useState('');
  const [ticketReplies, setTicketReplies] = useState<SupportTicketMessage[]>([]);
  const [ticketReplyText, setTicketReplyText] = useState('');
  const [ticketReplyFile, setTicketReplyFile] = useState<File | null>(null);

  // Help Assistant Questions replies
  const [aiQuestionReplies, setAiQuestionReplies] = useState<Record<string, string>>({});

  // Notifications sender
  const [notifAudience, setNotifAudience] = useState<'uid' | 'all_buyers' | 'all_merchants'>('all_buyers');
  const [notifTargetUid, setNotifTargetUid] = useState('');
  const [notifTitle, setNotifTitle] = useState('');
  const [notifBody, setNotifBody] = useState('');

  // Exchange Rate & Admin Role Management
  const [rateMode, setRateMode] = useState<'bcv_auto' | 'manual_admin'>('bcv_auto');
  const [manualRateInput, setManualRateInput] = useState('');
  const [rateSourceLabel, setRateSourceLabel] = useState('Ajuste Manual AlExpressVE');

  const [newAdminUid, setNewAdminUid] = useState('');
  const [newAdminEmail, setNewAdminEmail] = useState('');
  const [newAdminName, setNewAdminName] = useState('');

  // PIN Recovery section state
  const [pinRecoveries, setPinRecoveries] = useState<PinRecoveryRequest[]>([]);
  const [selectedPinReqId, setSelectedPinReqId] = useState('');
  const [pinMessages, setPinMessages] = useState<PinRecoveryMessage[]>([]);
  const [pinAdminReply, setPinAdminReply] = useState('');
  const [pinNumeroCode, setPinNumeroCode] = useState('');
  const [pinCorreoCode, setPinCorreoCode] = useState('');
  const [showHiddenPinCodes, setShowHiddenPinCodes] = useState(false);

  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const pinChatScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    void pingAdminOnline(adminUid, adminEmail, adminName);
    const id = window.setInterval(() => {
      void pingAdminOnline(adminUid, adminEmail, adminName);
    }, 60000);
    return () => window.clearInterval(id);
  }, [adminUid, adminEmail, adminName]);

  useEffect(() => {
    void loadExchangeRateConfig()
      .then((cfg) => {
        setRateMode(cfg.mode);
        if (cfg.manualRate > 0) setManualRateInput(String(cfg.manualRate));
        if (cfg.sourceLabel) setRateSourceLabel(cfg.sourceLabel);
      })
      .catch(() => undefined);

    const onSubError = (err: unknown) => {
      const msg = err instanceof Error ? err.message : 'Error sincronizando datos administrativos.';
      setSubError(msg);
    };

    const unsubs = [
      subscribeAllBuyersForAdmin(setBuyers, onSubError),
      subscribeAllMerchantsForAdmin(setMerchants, onSubError),
      subscribeAccountRequestsForAdmin(setAccountRequests, onSubError),
      subscribeMerchantVerificationsForAdmin(setMerchantVerifications, onSubError),
      subscribeAllKycSessionsForAdmin(setKycSessions, onSubError),
      subscribeAllProductsForAdmin(setProducts, onSubError),
      subscribeCategories((items) => {
        if (items.length > 0) setCategories(items);
      }, true),
      subscribeAllMasterPurchasesForAdmin(setMasterPurchases, onSubError),
      subscribeAllSubOrdersForAdmin(setSubOrders, onSubError),
      subscribeDeliveryProofsForAdmin(setDeliveryProofs, onSubError),
      subscribeAllPayoutsForAdmin(setPayouts, onSubError),
      subscribeAllRefundsForAdmin(setRefunds, onSubError),
      subscribeAllSupportChatsForAdmin(setSupportChats, onSubError),
      subscribeAllTicketsForAdmin(setTickets, onSubError),
      subscribeAiQuestionsForAdmin(setAiQuestions, onSubError),
      subscribeAdminsForAdmin(setAdminsList, onSubError),
      subscribePrimaryAdminDeviceLock(adminUid, setPrimaryDeviceLock, onSubError),
      subscribeAllAdminDeviceRecords(setAllAdminDeviceRecords, onSubError),
      subscribePinRecoveryRequestsForAdmin(setPinRecoveries, onSubError),
      subscribeAntifraudAlertsForAdmin(setAntifraudAlerts, onSubError),
      subscribeAllBlockedIpsForAdmin(setBlockedIps, onSubError),
      subscribeGlobalBanner((banner: GlobalBannerConfig | null) => {
        if (banner) {
          setGlobalBannerActive(banner.active);
          setGlobalBannerLevel(banner.level);
          setGlobalBannerTitle(banner.title);
          setGlobalBannerMsg(banner.message);
        }
      }),
      subscribeAuditLogs(setAuditLogs, onSubError),
      subscribeAccountingRecords(setAccountingRecords, onSubError),
    ];
    return () => unsubs.forEach((u) => u());
  }, [adminUid]);

  useEffect(() => {
    if (!selectedPinReqId) {
      setPinMessages([]);
      return;
    }
    return subscribePinRecoveryMessages(selectedPinReqId, setPinMessages, (err) =>
      setSubError(err instanceof Error ? err.message : 'Error cargando chat de recuperación PIN.')
    );
  }, [selectedPinReqId]);

  useEffect(() => {
    if (pinChatScrollRef.current) {
      pinChatScrollRef.current.scrollTop = pinChatScrollRef.current.scrollHeight;
    }
  }, [pinMessages]);

  useEffect(() => {
    if (!selectedChatId) {
      setChatMessages([]);
      return;
    }
    return subscribeSupportMessages(selectedChatId, setChatMessages, (err) =>
      setSubError(err instanceof Error ? err.message : 'Error cargando mensajes de soporte.')
    );
  }, [selectedChatId]);

  useEffect(() => {
    if (!selectedTicketId) {
      setTicketReplies([]);
      return;
    }
    return subscribeTicketReplies(selectedTicketId, setTicketReplies, (err) =>
      setSubError(err instanceof Error ? err.message : 'Error cargando respuestas del ticket.')
    );
  }, [selectedTicketId]);

  useEffect(() => {
    if (chatScrollRef.current) chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
  }, [chatMessages]);

  // Derived KPI counts
  const pendingAccountRequestsCount = useMemo(
    () => accountRequests.filter((r) => r.status === 'pending_review').length,
    [accountRequests]
  );
  const pendingMerchantVerificationsCount = useMemo(
    () => merchantVerifications.filter((r) => r.status === 'pending_review').length,
    [merchantVerifications]
  );
  const pendingKycCount = useMemo(
    () => kycSessions.filter((s) => s.status === 'pending_review').length,
    [kycSessions]
  );
  const pendingVerificationsTotal =
    pendingAccountRequestsCount + pendingMerchantVerificationsCount + pendingKycCount;
  const pendingProductsCount = useMemo(
    () =>
      products.filter(
        (p) => (p.approvalStatus === 'pending_review' || p.adminApproved === false) && !p.moderatedBlocked && p.approvalStatus !== 'rejected'
      ).length,
    [products]
  );
  const pendingPaymentsCount = useMemo(
    () => masterPurchases.filter((p) => p.paymentStatus === 'submitted').length,
    [masterPurchases]
  );
  const availablePayoutGroups = useMemo(() => {
    const map = new Map<string, { merchant: MerchantAccount | null; storeName: string; subOrders: SubOrder[]; totalUsd: number }>();
    for (const so of subOrders) {
      if (so.payoutStatus !== 'Disponible para transferencia') continue;
      let g = map.get(so.merchantId);
      if (!g) {
        g = {
          merchant: merchants.find((m) => m.id === so.merchantId) || null,
          storeName: so.storeName,
          subOrders: [],
          totalUsd: 0,
        };
        map.set(so.merchantId, g);
      }
      g.subOrders.push(so);
      g.totalUsd = round2(g.totalUsd + so.storeNetProductsUsd + so.deliveryCostUsd);
    }
    return Array.from(map.entries()).map(([merchantId, val]) => ({ merchantId, ...val }));
  }, [subOrders, merchants]);

  const pendingRefundsCount = useMemo(
    () => refunds.filter((r) => r.status !== 'Reembolsado').length,
    [refunds]
  );
  const pendingDeliveryProofsCount = useMemo(
    () => deliveryProofs.filter((d) => !d.adminReviewed).length,
    [deliveryProofs]
  );
  const cancelRequests = useMemo(
    () => subOrders.filter((s) => s.cancellationStatus === 'requested'),
    [subOrders]
  );
  const waitingChatsCount = useMemo(
    () => supportChats.filter((c) => c.status === 'waiting_admin').length,
    [supportChats]
  );
  const openTicketsCount = useMemo(
    () => tickets.filter((t) => t.status !== 'cerrado').length,
    [tickets]
  );
  const pendingPinRecoveriesCount = useMemo(
    () =>
      pinRecoveries.filter(
        (r) => r.status !== 'verificado_cerrado' && r.status !== 'cerrado_admin'
      ).length,
    [pinRecoveries]
  );
  const unresolvedAlertsCount = useMemo(
    () => antifraudAlerts.filter((a) => !a.resolved).length,
    [antifraudAlerts]
  );
  const activeBlockedIpsCount = useMemo(
    () => blockedIps.filter((b) => b.active).length,
    [blockedIps]
  );
  const onlineAdminsCount = useMemo(() => {
    const threshold = Date.now() - 3 * 60 * 1000;
    return adminsList.filter((a) => a.active && a.lastOnlineAt && new Date(a.lastOnlineAt).getTime() >= threshold).length;
  }, [adminsList]);

  const adminActor = useMemo(() => ({ uid: adminUid, name: adminName }), [adminUid, adminName]);
  const selectedChat = useMemo(() => supportChats.find((c) => c.id === selectedChatId) || null, [supportChats, selectedChatId]);
  const selectedTicket = useMemo(() => tickets.find((t) => t.id === selectedTicketId) || null, [tickets, selectedTicketId]);
  const selectedPinReq = useMemo(
    () => pinRecoveries.find((r) => r.id === selectedPinReqId) || null,
    [pinRecoveries, selectedPinReqId]
  );

  const showToast = (type: 'success' | 'error', text: string) => {
    setFeedback({ type, text });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Actions
  const handleVerifyPayment = async (p: MasterPurchase, approve: boolean) => {
    const linked = subOrders.filter((s) => s.masterPurchaseId === p.id);
    const reason = (paymentRejectNotes[p.id] || '').trim();
    const bankConfirmed = Boolean(paymentBankConfirmed[p.id]);
    if (approve && !bankConfirmed) {
      showToast(
        'error',
        'Confirma primero la casilla de verificación bancaria manual. Subir comprobante no verifica fondos automáticamente.'
      );
      return;
    }
    if (!approve && reason.length < 4) {
      showToast('error', 'Indica el motivo del rechazo antes de rechazar el comprobante.');
      return;
    }
    setBusyId(p.id);
    try {
      await adminVerifyMasterPayment(p, linked, approve, reason, adminActor, bankConfirmed);
      showToast(
        'success',
        approve
          ? `Pago #${p.id.slice(0, 6)} aprobado manualmente por Administración.`
          : `Pago #${p.id.slice(0, 6)} rechazado.`
      );
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Error verificando pago.');
    } finally {
      setBusyId(null);
    }
  };

  const handleStartPayout = async (group: (typeof availablePayoutGroups)[number]) => {
    const targetMerchant = group.merchant;
    if (!targetMerchant) {
      showToast('error', 'No se encontró el documento del comercio.');
      return;
    }
    setBusyId(group.merchantId);
    try {
      await adminStartStorePayout(targetMerchant, group.subOrders, adminActor, exchangeRate?.rate || 0);
      showToast('success', `Transferencia en proceso creada para ${group.storeName}. Sube el comprobante en cuanto transfieras.`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Error iniciando transferencia.');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmPayout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payoutModal || !payFile) {
      showToast('error', 'Adjunta la imagen del comprobante bancario.');
      return;
    }
    setBusyId(payoutModal.id);
    try {
      await adminConfirmStorePayout(
        payoutModal,
        {
          currency: payCurrency,
          paidAmount: Number(payAmount),
          exchangeRate: Number(payRate),
          referenceNumber: payRef,
          transferDate: payDate,
          receiptFile: payFile,
        },
        adminActor
      );
      setPayoutModal(null);
      setPayFile(null);
      setPayRef('');
      showToast('success', 'Liquidación marcada como Pagado con comprobante archivado.');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Error confirmando liquidación.');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!refundModal || !refFile) {
      showToast('error', 'Adjunta el comprobante del reembolso.');
      return;
    }
    setBusyId(refundModal.id);
    try {
      await adminProcessRefund(
        refundModal,
        {
          currency: refCurrency,
          amountPaid: Number(refAmount),
          exchangeRate: Number(refRate),
          referenceNumber: refCode,
          refundDate: refDate,
          receiptFile: refFile,
        },
        adminActor
      );
      setRefundModal(null);
      setRefFile(null);
      setRefCode('');
      showToast('success', 'Reembolso marcado como Reembolsado.');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Error procesando reembolso.');
    } finally {
      setBusyId(null);
    }
  };

  const handleSendBroadcast = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!notifTitle.trim() || !notifBody.trim()) return;
    setBusyId('notif');
    try {
      if (notifAudience === 'uid') {
        await sendNotification({
          targetUid: notifTargetUid.trim(),
          targetRole: 'comprador',
          eventKey: 'soporte_tickets' as NotificationEventKey,
          title: notifTitle.trim(),
          body: notifBody.trim(),
        });
      } else if (notifAudience === 'all_buyers') {
        await Promise.all(
          buyers.map((b) =>
            sendNotification({
              targetUid: b.id,
              targetRole: 'comprador',
              eventKey: 'soporte_tickets',
              title: notifTitle.trim(),
              body: notifBody.trim(),
              linkModule: 'compradores',
            })
          )
        );
      } else {
        await Promise.all(
          merchants.map((m) =>
            sendNotification({
              targetUid: m.id,
              targetRole: 'vendedor',
              eventKey: 'soporte_tickets',
              title: notifTitle.trim(),
              body: notifBody.trim(),
              linkModule: 'comercios',
            })
          )
        );
      }
      setNotifTitle('');
      setNotifBody('');
      setNotifTargetUid('');
      showToast('success', 'Notificación enviada.');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Error enviando notificación.');
    } finally {
      setBusyId(null);
    }
  };

  const navItems: { id: AdminSection; label: string; icon: React.ReactNode; badge?: number }[] = [
    { id: 'dashboard', label: '1. Dashboard', icon: <LayoutDashboard className="w-4 h-4 shrink-0" /> },
    { id: 'compradores', label: '2. Compradores', icon: <Users className="w-4 h-4 shrink-0" />, badge: buyers.length },
    { id: 'comercios', label: '3. Comercios', icon: <Store className="w-4 h-4 shrink-0" />, badge: merchants.length },
    { id: 'verificaciones', label: '4. Verificaciones', icon: <IdCard className="w-4 h-4 shrink-0" />, badge: pendingVerificationsTotal },
    { id: 'productos', label: '5. Productos y Moderación', icon: <ShoppingBag className="w-4 h-4 shrink-0" />, badge: pendingProductsCount + moderationCounts.pendingHeld + moderationCounts.pendingAppeals },
    { id: 'categorias', label: '6. Categorías', icon: <FolderTree className="w-4 h-4 shrink-0" /> },
    { id: 'pedidos', label: '7. Pedidos', icon: <Package className="w-4 h-4 shrink-0" /> },
    { id: 'evidencias', label: '7b. Evidencias Entrega', icon: <Camera className="w-4 h-4 shrink-0" />, badge: pendingDeliveryProofsCount },
    { id: 'pagos', label: '8. Pagos', icon: <CreditCard className="w-4 h-4 shrink-0" />, badge: pendingPaymentsCount },
    { id: 'transferencias', label: '9. Transferencias', icon: <Landmark className="w-4 h-4 shrink-0" />, badge: availablePayoutGroups.length },
    { id: 'reembolsos', label: '10. Reembolsos', icon: <RotateCcw className="w-4 h-4 shrink-0" />, badge: pendingRefundsCount },
    { id: 'cancelaciones', label: '11. Cancelaciones', icon: <XCircle className="w-4 h-4 shrink-0" />, badge: cancelRequests.length },
    { id: 'soporte', label: '12. Soporte y Tickets', icon: <Headset className="w-4 h-4 shrink-0" />, badge: waitingChatsCount + openTicketsCount },
    { id: 'antifraude', label: '12b. Antifraude e IPs', icon: <ShieldAlert className="w-4 h-4 shrink-0" />, badge: unresolvedAlertsCount + activeBlockedIpsCount },
    { id: 'ia_logs', label: '13. Consultas Ayuda IA', icon: <Bot className="w-4 h-4 shrink-0" /> },
    { id: 'ia_local', label: '14. IA Local', icon: <Cpu className="w-4 h-4 shrink-0" /> },
    { id: 'trailer', label: 'Generar tráiler', icon: <Video className="w-4 h-4 shrink-0" /> },
    { id: 'notificaciones', label: '15. Notificaciones', icon: <Bell className="w-4 h-4 shrink-0" /> },
    { id: 'pin', label: '16. PIN', icon: <KeyRound className="w-4 h-4 shrink-0" />, badge: pendingPinRecoveriesCount },
    { id: 'fiscal', label: '16b. Gestión fiscal', icon: <FileText className="w-4 h-4 shrink-0" /> },
    { id: 'rif_plataforma', label: '16c. RIF de plataforma', icon: <FileText className="w-4 h-4 shrink-0" /> },
    { id: 'limpieza_auto', label: '16d. Limpieza automática', icon: <Trash2 className="w-4 h-4 shrink-0" /> },
    { id: 'configuracion', label: '17. Config y Auditoría', icon: <Settings className="w-4 h-4 shrink-0" /> },
  ];

  const q = searchTerm.trim().toLowerCase();

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-clip bg-slate-50 flex flex-col lg:flex-row">
      {/* Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-slate-950 text-slate-200 border-r border-slate-800">
        <div className="px-4 py-4 border-b border-slate-800 flex items-center gap-3">
          <img
            src="./assets/aistudio/favicon_36039323.jpeg"
            alt="AlExpressVE"
            className="w-10 h-10 rounded-xl object-cover border border-amber-400/50 shrink-0"
          />
          <div className="min-w-0">
            <p className="font-display text-base font-extrabold text-white truncate">
              AlExpress<span className="text-amber-400">VE</span>
            </p>
            <p className="text-[11px] font-bold text-amber-300 truncate">
              {adminRole === 'super_admin' ? 'Super Admin' : 'Administrador'}
            </p>
          </div>
        </div>

        <nav className="flex-1 px-2.5 py-3 space-y-0.5 overflow-y-auto">
          {navItems.map((item) => {
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setSection(item.id);
                  setSearchTerm('');
                }}
                className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
                  active
                    ? 'bg-amber-400 text-slate-950'
                    : 'text-slate-300 hover:bg-slate-900 hover:text-white'
                }`}
              >
                <span className="flex items-center gap-2 truncate">
                  {item.icon}
                  <span className="truncate">{item.label}</span>
                </span>
                {item.badge && item.badge > 0 ? (
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold tabular-nums ${
                      active ? 'bg-slate-950 text-amber-300' : 'bg-slate-800 text-amber-300'
                    }`}
                  >
                    {item.badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-slate-800 space-y-1.5 text-xs">
          <p className="text-[11px] text-slate-400 truncate px-1">{adminEmail}</p>
          {onSwitchModule && (
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => onSwitchModule('compradores')}
                className="px-2 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-[11px] font-bold text-amber-300 cursor-pointer"
              >
                Compradores
              </button>
              <button
                type="button"
                onClick={() => onSwitchModule('comercios')}
                className="px-2 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-[11px] font-bold text-white cursor-pointer"
              >
                Comercios
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={onLogout}
            className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-red-950/60 hover:bg-red-900/60 text-xs font-bold text-red-200 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" /> Cerrar sesión
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        <header className="safe-top bg-amber-400 text-slate-950 border-b border-amber-500/40 px-4 sm:px-6 py-3 sticky top-0 z-20">
          <div className="max-w-7xl mx-auto flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <img
                src="./assets/aistudio/favicon_36039323.jpeg"
                alt="AlExpressVE"
                className="lg:hidden w-8 h-8 rounded-lg object-cover border border-slate-950/15 shrink-0"
              />
              <div className="min-w-0">
                <p className="font-display text-sm sm:text-base font-extrabold text-slate-950 truncate">
                  AlExpressVE Administración · {navItems.find((i) => i.id === section)?.label}
                </p>
                <p className="text-[11px] font-mono font-bold text-slate-900 tabular-nums truncate">
                  BCV: {exchangeRate ? `Bs. ${exchangeRate.rate.toFixed(2)}` : '—'} · Admins en línea: {onlineAdminsCount || 1}
                  {` · Dispositivos: ${primaryDeviceLock?.devices.length || deviceLockInfo?.usedDevices || 1}/${primaryDeviceLock?.maxDevices || deviceLockInfo?.maxDevices || 7}`}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {onOpenNotifications && (
                <button
                  type="button"
                  onClick={onOpenNotifications}
                  aria-label="Notificaciones"
                  className="relative p-1.5 rounded-xl bg-white/85 hover:bg-white text-slate-950 border border-slate-950/15 cursor-pointer"
                >
                  <AlExpressLogoMark className="w-5 h-5 rounded-md" />
                  {unreadNotifications > 0 && (
                    <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-slate-950 text-amber-300 text-[10px] font-extrabold flex items-center justify-center tabular-nums">
                      {unreadNotifications}
                    </span>
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={() => void onRefreshRate()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/85 hover:bg-white text-xs font-bold text-slate-950 border border-slate-950/15 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" /> Tasa BCV
              </button>
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setMenuOpen((v) => !v)}
                  aria-label="Menú rápido"
                  className="p-2 rounded-xl bg-white/85 hover:bg-white text-slate-950 border border-slate-950/15 cursor-pointer"
                >
                  <MoreVertical className="w-4 h-4" />
                </button>
                {menuOpen && (
                  <div className="absolute right-0 mt-2 w-56 rounded-2xl bg-white border border-slate-200 shadow-xl py-1.5 z-40 text-xs">
                    {onSwitchModule && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setMenuOpen(false);
                            onSwitchModule('compradores');
                          }}
                          className="w-full px-3.5 py-2 text-left font-bold text-slate-800 hover:bg-amber-50 cursor-pointer"
                        >
                          Ir a Compradores
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setMenuOpen(false);
                            onSwitchModule('comercios');
                          }}
                          className="w-full px-3.5 py-2 text-left font-bold text-slate-800 hover:bg-amber-50 cursor-pointer"
                        >
                          Ir a Comercios
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        onLogout();
                      }}
                      className="w-full px-3.5 py-2 text-left font-bold text-red-700 hover:bg-red-50 border-t border-slate-100 mt-1 cursor-pointer"
                    >
                      Cerrar sesión
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Mobile horizontal section selector */}
          <div className="lg:hidden mt-2.5 flex gap-1.5 overflow-x-auto pb-1">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className={`px-3 py-1.5 rounded-xl text-[11px] font-bold whitespace-nowrap cursor-pointer ${
                  section === item.id ? 'bg-slate-950 text-amber-300' : 'bg-white/80 text-slate-900'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </header>

        <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 space-y-6">
          {subError && (
            <div className="p-3.5 rounded-2xl border bg-amber-50 border-amber-300 text-amber-950 text-xs flex items-center justify-between gap-3">
              <span className="font-semibold flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 text-amber-700" />
                {subError}
              </span>
              <button type="button" onClick={() => setSubError(null)} className="cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
          )}
          {feedback && (
            <div
              className={`p-3.5 rounded-2xl border text-xs flex items-center justify-between gap-3 ${
                feedback.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                  : 'bg-red-50 border-red-200 text-red-950'
              }`}
            >
              <span className="font-semibold">{feedback.text}</span>
              <button type="button" onClick={() => setFeedback(null)} className="cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* 1. DASHBOARD */}
          {section === 'dashboard' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 tabular-nums">
                <button
                  type="button"
                  onClick={() => {
                    setVerifFilter('all');
                    setSection('verificaciones');
                  }}
                  className="aev-card p-5 text-left hover:border-amber-400 transition-colors cursor-pointer"
                >
                  <p className="text-xs font-bold text-slate-500">Cuentas / RIF / KYC pendientes</p>
                  <p className="text-3xl font-extrabold text-amber-700 mt-1">{pendingVerificationsTotal}</p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {pendingAccountRequestsCount} cuentas · {pendingMerchantVerificationsCount} RIF · {pendingKycCount} KYC
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setSection('pagos')}
                  className="aev-card p-5 text-left hover:border-amber-400 transition-colors cursor-pointer"
                >
                  <p className="text-xs font-bold text-slate-500">Pagos por verificar</p>
                  <p className="text-3xl font-extrabold text-slate-950 mt-1">{pendingPaymentsCount}</p>
                </button>
                <button
                  type="button"
                  onClick={() => setSection('transferencias')}
                  className="aev-card p-5 text-left hover:border-amber-400 transition-colors cursor-pointer"
                >
                  <p className="text-xs font-bold text-slate-500">Tiendas listas para transferir</p>
                  <p className="text-3xl font-extrabold text-emerald-700 mt-1">{availablePayoutGroups.length}</p>
                </button>
                <button
                  type="button"
                  onClick={() => setSection('reembolsos')}
                  className="aev-card p-5 text-left hover:border-amber-400 transition-colors cursor-pointer"
                >
                  <p className="text-xs font-bold text-slate-500">Reembolsos / Cancelaciones</p>
                  <p className="text-3xl font-extrabold text-red-700 mt-1">
                    {pendingRefundsCount + cancelRequests.length}
                  </p>
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 tabular-nums">
                <div className="aev-card p-5">
                  <p className="text-xs font-bold text-slate-500">Compradores registrados (+18)</p>
                  <p className="text-2xl font-extrabold text-slate-950 mt-1">{buyers.length}</p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {buyers.filter((b) => b.kycStatus === 'approved').length} aprobados
                  </p>
                </div>
                <div className="aev-card p-5">
                  <p className="text-xs font-bold text-slate-500">Comercios activos</p>
                  <p className="text-2xl font-extrabold text-slate-950 mt-1">{merchants.length}</p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {merchants.filter((m) => m.verified).length} verificados
                  </p>
                </div>
                <div className="aev-card p-5">
                  <p className="text-xs font-bold text-slate-500">Soporte & Tickets abiertos</p>
                  <p className="text-2xl font-extrabold text-slate-950 mt-1">
                    {waitingChatsCount + openTicketsCount}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {waitingChatsCount} chats en vivo · {openTicketsCount} tickets
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* 2. COMPRADORES */}
          {section === 'compradores' && (
            <section className="aev-card p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-lg font-extrabold text-slate-950">Compradores registrados</h2>
                  <p className="text-xs text-slate-500">
                    Incluye datos privados de identidad y Pago Móvil de reembolso para uso administrativo.
                  </p>
                </div>
                <input
                  type="search"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Buscar por nombre, cédula o correo..."
                  className="w-full sm:w-72 px-3 py-2 text-xs border border-slate-300 rounded-xl"
                />
              </div>

              <div className="space-y-3">
                {buyers
                  .filter(
                    (b) =>
                      !q ||
                      b.fullName.toLowerCase().includes(q) ||
                      b.cedula.toLowerCase().includes(q) ||
                      b.email.toLowerCase().includes(q)
                  )
                  .map((b) => (
                    <div
                      key={b.id}
                      className="p-4 rounded-2xl border border-slate-200 bg-slate-50 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs"
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-extrabold text-sm text-slate-950">{b.fullName}</span>
                          <span className="font-mono text-slate-600">{b.cedula}</span>
                          <span
                            className={`px-2 py-0.5 rounded-lg font-bold ${
                              b.kycStatus === 'approved'
                                ? 'bg-emerald-100 text-emerald-900'
                                : b.kycStatus === 'pending_review'
                                  ? 'bg-amber-100 text-amber-950'
                                  : 'bg-red-100 text-red-900'
                            }`}
                          >
                            KYC: {b.kycStatus}
                          </span>
                          {b.suspended && <span className="font-bold text-red-700">· SUSPENDIDO</span>}
                        </div>
                        <p className="text-slate-600">
                          {b.email} · {b.phone} · Nac: {b.birthDate} · Dir: {b.address}
                        </p>
                        <p className="text-slate-700 font-medium">
                          Pago Móvil Reembolso (privado): {b.refundPagoMovil.bankName} · {b.refundPagoMovil.phone} ·{' '}
                          {b.refundPagoMovil.documentId} ({b.refundPagoMovil.holderName})
                        </p>
                        {b.lastIp && (
                          <p className="font-mono text-[11px] text-slate-500">
                            Última IP: {b.lastIp}
                          </p>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-2 shrink-0">
                        {(() => {
                          const buyerIpKey = b.lastIp ? toIpDocKey(b.lastIp) : '';
                          const activeIpBlock = blockedIps.find(
                            (rec) => rec.active && ((buyerIpKey && rec.ipKey === buyerIpKey) || rec.targetUid === b.id)
                          );
                          return activeIpBlock ? (
                            <button
                              type="button"
                              disabled={busyId === `unblock_${activeIpBlock.ipKey}`}
                              onClick={async () => {
                                setBusyId(`unblock_${activeIpBlock.ipKey}`);
                                try {
                                  await adminUnblockIp(activeIpBlock.ipKey, adminActor);
                                  showToast('success', `IP ${activeIpBlock.ipMask} desbloqueada.`);
                                } catch (err) {
                                  showToast('error', err instanceof Error ? err.message : 'No se pudo desbloquear la IP.');
                                } finally {
                                  setBusyId(null);
                                }
                              }}
                              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-emerald-100 hover:bg-emerald-200 text-emerald-900 font-bold cursor-pointer"
                            >
                              <LockOpen className="w-3.5 h-3.5" /> Desbloquear IP
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                setIpBlockModal({
                                  ipOrKey: b.lastIp || '',
                                  reason: '',
                                  targetUid: b.id,
                                  targetEmail: b.email,
                                  targetName: b.fullName,
                                })
                              }
                              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-amber-300 font-bold cursor-pointer"
                            >
                              <Ban className="w-3.5 h-3.5" /> Bloquear IP
                            </button>
                          );
                        })()}
                        {!b.suspended ? (
                          <button
                            type="button"
                            onClick={() => {
                              setBuyerBanTarget(b);
                              setBuyerBanReason('');
                            }}
                            className="px-3 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold cursor-pointer"
                          >
                            Suspender comprador
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={busyId === b.id}
                            onClick={async () => {
                              setBusyId(b.id);
                              try {
                                await adminUnsuspendBuyer(b.id, adminName);
                                showToast('success', `${b.fullName} reactivado.`);
                              } catch (err) {
                                showToast('error', err instanceof Error ? err.message : 'No se pudo reactivar al comprador.');
                              } finally {
                                setBusyId(null);
                              }
                            }}
                            className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer"
                          >
                            Reactivar
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
              </div>
            </section>
          )}

          {/* 3. COMERCIOS */}
          {section === 'comercios' && (
            <section className="aev-card p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-lg font-extrabold text-slate-950">Comercios registrados</h2>
                  <p className="text-xs text-slate-500">
                    Datos privados del propietario y cuenta receptora visibles solo aquí en Administración.
                  </p>
                </div>
                <input
                  type="search"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Buscar tienda, RIF, propietario..."
                  className="w-full sm:w-72 px-3 py-2 text-xs border border-slate-300 rounded-xl"
                />
              </div>

              <div className="space-y-3">
                {merchants
                  .filter(
                    (m) =>
                      !q ||
                      m.storeName.toLowerCase().includes(q) ||
                      m.sellerName.toLowerCase().includes(q) ||
                      m.docNumber.toLowerCase().includes(q) ||
                      m.email.toLowerCase().includes(q)
                  )
                  .map((m) => {
                    const activeStrikesCount = countActiveMerchantStrikes(m.strikeHistory, m.strikes ?? 0);
                    const hasExpiredPendingCleanup =
                      Array.isArray(m.strikeHistory) &&
                      m.strikeHistory.some((st) => !st.expired && !isStrikeEntryActive(st));
                    const merchantIpKey = m.lastIp ? toIpDocKey(m.lastIp) : '';
                    const activeMerchantIpBlock = blockedIps.find(
                      (rec) => rec.active && ((merchantIpKey && rec.ipKey === merchantIpKey) || rec.targetUid === m.id)
                    );
                    return (
                    <div
                      key={m.id}
                      className="p-4 rounded-2xl border border-slate-200 bg-slate-50 flex flex-col lg:flex-row lg:items-center justify-between gap-4 text-xs"
                    >
                      <div className="space-y-1 flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-extrabold text-sm text-slate-950">{m.storeName}</h3>
                          <VerificationBadge verified={m.verified} size="sm" />
                          <span
                            className={`px-2 py-0.5 rounded-md font-extrabold tabular-nums ${
                              activeStrikesCount >= 3
                                ? 'bg-red-100 text-red-800 border border-red-300'
                                : activeStrikesCount > 0
                                  ? 'bg-amber-100 text-amber-900 border border-amber-300'
                                  : 'bg-slate-200 text-slate-700'
                            }`}
                          >
                            Strikes: {activeStrikesCount}/3
                          </span>
                          <span className="font-mono text-slate-600">
                            {m.docType}: {m.docNumber}
                          </span>
                          {m.suspended && <span className="font-bold text-red-700">· SUSPENDIDA</span>}
                        </div>
                        <p className="text-slate-700">
                          Propietario (privado): <strong>{m.sellerName}</strong> · {m.email} · {m.phone}
                        </p>
                        <p className="text-slate-700">
                          Liquidación (privado): {m.payoutBank} · {m.payoutPhone} · {m.payoutDocument}
                        </p>
                        {m.lastIp && (
                          <p className="font-mono text-[11px] text-slate-500">
                            Última IP: {m.lastIp}
                          </p>
                        )}
                        {m.strikeReason && (
                          <p className="text-red-700 font-semibold">
                            Último strike: {m.strikeReason}
                          </p>
                        )}
                        {Array.isArray(m.strikeHistory) && m.strikeHistory.length > 0 && (
                          <div className="mt-2 p-2.5 rounded-xl bg-white border border-slate-200 space-y-1">
                            <p className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
                              Historial de strikes ({m.strikeHistory.length})
                            </p>
                            {m.strikeHistory.map((st, idx) => {
                              const isActive = isStrikeEntryActive(st);
                              return (
                                <div key={`${m.id}_st_${idx}`} className="flex flex-wrap items-center justify-between gap-2 text-[11px] border-t border-slate-100 pt-1 first:border-t-0 first:pt-0">
                                  <span className={isActive ? 'text-slate-800 font-semibold' : 'text-slate-400 line-through'}>
                                    #{st.strikeNumber} · {st.reason} ({new Date(st.createdAt).toLocaleDateString('es-VE')})
                                  </span>
                                  <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${isActive ? 'bg-amber-100 text-amber-900' : 'bg-slate-100 text-slate-500'}`}>
                                    {!isActive
                                      ? st.clearedByName
                                        ? `Limpiado por ${st.clearedByName}`
                                        : 'Vencido'
                                      : st.expiresAt
                                        ? `Vence ${new Date(st.expiresAt).toLocaleDateString('es-VE')}`
                                        : 'Permanente'}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap gap-2 shrink-0">
                        {!m.verified ? (
                          <button
                            type="button"
                            disabled={busyId === m.id}
                            onClick={async () => {
                              setBusyId(m.id);
                              try {
                                await adminGrantVerification(m, adminName);
                                showToast('success', `${m.storeName} marcada como verificada.`);
                              } catch (err) {
                                showToast('error', err instanceof Error ? err.message : 'No se pudo verificar la tienda.');
                              } finally {
                                setBusyId(null);
                              }
                            }}
                            className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer"
                          >
                            Verificar tienda
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={busyId === m.id}
                            onClick={async () => {
                              setBusyId(m.id);
                              try {
                                await adminRevokeVerification(m, adminName);
                                showToast('success', `Verificación retirada a ${m.storeName}.`);
                              } catch (err) {
                                showToast('error', err instanceof Error ? err.message : 'No se pudo retirar la verificación.');
                              } finally {
                                setBusyId(null);
                              }
                            }}
                            className="px-3 py-2 rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-950 font-bold cursor-pointer"
                          >
                            Quitar verificación
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setStrikeTarget(m);
                            setStrikeReason('');
                            setStrikeExpireDays(60);
                          }}
                          className="px-3 py-2 rounded-xl bg-orange-600 hover:bg-orange-700 text-white font-bold cursor-pointer"
                        >
                          +1 Strike
                        </button>
                        {(hasExpiredPendingCleanup || (m.strikeHistory && m.strikeHistory.some((st) => isStrikeEntryActive(st) && st.expiresAt))) && (
                          <button
                            type="button"
                            disabled={busyId === `clean_${m.id}`}
                            onClick={async () => {
                              setBusyId(`clean_${m.id}`);
                              try {
                                const res = await adminCleanupExpiredMerchantStrikes(m, adminName);
                                showToast(
                                  'success',
                                  res.unsuspended
                                    ? `Strikes vencidos limpiados y ${m.storeName} reactivada (${res.activeStrikes}/3).`
                                    : `Strikes vencidos revisados para ${m.storeName}. Activos: ${res.activeStrikes}/3.`
                                );
                              } catch (err) {
                                showToast('error', err instanceof Error ? err.message : 'No se pudieron limpiar los strikes vencidos.');
                              } finally {
                                setBusyId(null);
                              }
                            }}
                            className="px-3 py-2 rounded-xl bg-emerald-100 hover:bg-emerald-200 text-emerald-900 font-bold cursor-pointer"
                          >
                            Limpiar vencidos
                          </button>
                        )}
                        {activeStrikesCount > 0 && (
                          <button
                            type="button"
                            disabled={busyId === m.id}
                            onClick={async () => {
                              setBusyId(m.id);
                              try {
                                await adminResetMerchantStrikes(m, adminName);
                                showToast('success', `Strikes reiniciados a 0/3 para ${m.storeName}.`);
                              } catch (err) {
                                showToast('error', err instanceof Error ? err.message : 'No se pudieron reiniciar los strikes.');
                              } finally {
                                setBusyId(null);
                              }
                            }}
                            className="px-3 py-2 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-900 font-bold cursor-pointer"
                          >
                            Reiniciar strikes
                          </button>
                        )}
                        {activeMerchantIpBlock ? (
                          <button
                            type="button"
                            disabled={busyId === `unblock_${activeMerchantIpBlock.ipKey}`}
                            onClick={async () => {
                              setBusyId(`unblock_${activeMerchantIpBlock.ipKey}`);
                              try {
                                await adminUnblockIp(activeMerchantIpBlock.ipKey, adminActor);
                                showToast('success', `IP ${activeMerchantIpBlock.ipMask} desbloqueada.`);
                              } catch (err) {
                                showToast('error', err instanceof Error ? err.message : 'No se pudo desbloquear la IP.');
                              } finally {
                                setBusyId(null);
                              }
                            }}
                            className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-emerald-100 hover:bg-emerald-200 text-emerald-900 font-bold cursor-pointer"
                          >
                            <LockOpen className="w-3.5 h-3.5" /> Desbloquear IP
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              setIpBlockModal({
                                ipOrKey: m.lastIp || '',
                                reason: '',
                                targetUid: m.id,
                                targetEmail: m.email,
                                targetName: m.storeName,
                              })
                            }
                            className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-amber-300 font-bold cursor-pointer"
                          >
                            <Ban className="w-3.5 h-3.5" /> Bloquear IP
                          </button>
                        )}
                        {!m.suspended ? (
                          <button
                            type="button"
                            onClick={() => {
                              setBanTarget(m);
                              setBanHours(24);
                              setBanReason('');
                            }}
                            className="px-3 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold cursor-pointer"
                          >
                            Suspender
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={busyId === m.id}
                            onClick={async () => {
                              setBusyId(m.id);
                              try {
                                await adminUnsuspendMerchant(m, adminName);
                                showToast('success', `${m.storeName} reactivada.`);
                              } catch (err) {
                                showToast('error', err instanceof Error ? err.message : 'No se pudo reactivar la tienda.');
                              } finally {
                                setBusyId(null);
                              }
                            }}
                            className="px-3 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-bold cursor-pointer"
                          >
                            Reactivar
                          </button>
                        )}
                      </div>
                    </div>
                  );
                  })}
              </div>
            </section>
          )}

          {/* 4. VERIFICACIONES (CUENTAS NUEVAS + RIF COMERCIOS + KYC COMPRADORES) */}
          {section === 'verificaciones' && (
            <section className="space-y-5">
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    { id: 'all', label: `Todo (${pendingVerificationsTotal} pendientes)` },
                    { id: 'cuentas', label: `Creación de cuentas (${pendingAccountRequestsCount})` },
                    { id: 'rif', label: `Verificaciones por RIF (${pendingMerchantVerificationsCount})` },
                    { id: 'kyc', label: `KYC Compradores (${pendingKycCount})` },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setVerifFilter(t.id)}
                    className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                      verifFilter === t.id
                        ? 'bg-slate-950 text-amber-300 border-slate-950'
                        : 'bg-white text-slate-700 border-slate-200 hover:border-amber-400'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {/* 4A. SOLICITUDES DE CREACIÓN DE CUENTAS (COMERCIOS Y COMPRADORES) */}
              {(verifFilter === 'all' || verifFilter === 'cuentas') && (
                <div className="aev-card p-6 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="font-display text-lg font-extrabold text-slate-950">
                        Solicitudes de creación de cuentas ({accountRequests.length})
                      </h2>
                      <p className="text-xs text-slate-500">
                        Cada registro de comprador o comercio llega automáticamente aquí para aprobación o rechazo administrativo.
                      </p>
                    </div>
                    <span className="px-2.5 py-1 rounded-lg bg-amber-100 text-amber-950 text-xs font-extrabold tabular-nums">
                      {pendingAccountRequestsCount} pendientes
                    </span>
                  </div>

                  {accountRequests.length === 0 ? (
                    <p className="text-xs text-slate-500 py-6 text-center">
                      No hay solicitudes de creación de cuentas registradas aún.
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {accountRequests.map((req) => (
                        <div
                          key={req.id}
                          className="p-4 rounded-2xl border border-slate-200 bg-slate-50 space-y-2.5 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`px-2 py-0.5 rounded-lg font-extrabold uppercase ${
                                  req.accountType === 'comercio'
                                    ? 'bg-amber-200 text-amber-950'
                                    : 'bg-sky-100 text-sky-900'
                                }`}
                              >
                                {req.accountType === 'comercio' ? 'Comercio' : 'Comprador'}
                              </span>
                              <span className="font-extrabold text-sm text-slate-950">
                                {req.storeName ? `${req.storeName} (${req.fullName})` : req.fullName}
                              </span>
                              <span className="font-mono text-slate-700">
                                {req.docType}: {req.docNumber}
                              </span>
                              <span
                                className={`px-2 py-0.5 rounded-lg font-bold ${
                                  req.status === 'approved'
                                    ? 'bg-emerald-100 text-emerald-900'
                                    : req.status === 'rejected'
                                      ? 'bg-red-100 text-red-900'
                                      : 'bg-amber-100 text-amber-950'
                                }`}
                              >
                                {req.status}
                              </span>
                            </div>
                            <span className="font-mono text-[11px] text-slate-500">
                              {new Date(req.createdAt).toLocaleString('es-VE')}
                            </span>
                          </div>

                          <p className="text-slate-700">
                            {req.email} · {req.phone || 'Sin teléfono'}
                            {req.address ? ` · Dir: ${req.address}` : ''}
                          </p>
                          {(req.seniatStatus || req.seniatTaxpayerName) && (
                            <p className="text-slate-600 font-mono text-[11px]">
                              SENIAT: {req.seniatStatus || 'N/A'}
                              {req.seniatTaxpayerName ? ` · Razón Social: ${req.seniatTaxpayerName}` : ''}
                            </p>
                          )}
                          {req.rejectionReason && (
                            <p className="text-red-700 font-semibold">Motivo rechazo: {req.rejectionReason}</p>
                          )}

                          {req.status === 'pending_review' && (
                            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200">
                              <input
                                type="text"
                                value={accountRejectNotes[req.id] || ''}
                                onChange={(e) =>
                                  setAccountRejectNotes((p) => ({ ...p, [req.id]: e.target.value }))
                                }
                                placeholder="Motivo de rechazo (obligatorio si rechazas)"
                                className="flex-1 min-w-[200px] px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl"
                              />
                              <button
                                type="button"
                                disabled={busyId === req.id}
                                onClick={async () => {
                                  setBusyId(req.id);
                                  try {
                                    await adminReviewAccountRequest(req, 'approved', '', adminActor);
                                    showToast('success', `Cuenta aprobada para ${req.storeName || req.fullName}.`);
                                  } catch (err) {
                                    showToast(
                                      'error',
                                      err instanceof Error ? err.message : 'No se pudo aprobar la cuenta.'
                                    );
                                  } finally {
                                    setBusyId(null);
                                  }
                                }}
                                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer disabled:opacity-50"
                              >
                                Aprobar cuenta
                              </button>
                              <button
                                type="button"
                                disabled={busyId === req.id}
                                onClick={async () => {
                                  const note = (accountRejectNotes[req.id] || '').trim();
                                  if (note.length < 4) {
                                    showToast('error', 'Indica el motivo del rechazo antes de rechazar la cuenta.');
                                    return;
                                  }
                                  setBusyId(req.id);
                                  try {
                                    await adminReviewAccountRequest(req, 'rejected', note, adminActor);
                                    showToast('success', `Cuenta rechazada para ${req.storeName || req.fullName}.`);
                                  } catch (err) {
                                    showToast(
                                      'error',
                                      err instanceof Error ? err.message : 'No se pudo rechazar la cuenta.'
                                    );
                                  } finally {
                                    setBusyId(null);
                                  }
                                }}
                                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold cursor-pointer disabled:opacity-50"
                              >
                                Rechazar
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* 4B. VERIFICACIONES POR RIF Y DE COMERCIOS */}
              {(verifFilter === 'all' || verifFilter === 'rif') && (
                <div className="aev-card p-6 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="font-display text-lg font-extrabold text-slate-950">
                        Verificaciones por RIF y de comercios ({merchantVerifications.length})
                      </h2>
                      <p className="text-xs text-slate-500">
                        Expedientes de RIF, Cédula, actualización a RIF desde Ajustes y capturas faciales de tiendas.
                      </p>
                    </div>
                    <span className="px-2.5 py-1 rounded-lg bg-amber-100 text-amber-950 text-xs font-extrabold tabular-nums">
                      {pendingMerchantVerificationsCount} pendientes
                    </span>
                  </div>

                  {merchantVerifications.length === 0 ? (
                    <p className="text-xs text-slate-500 py-6 text-center">
                      No hay verificaciones de RIF o comercios enviadas aún.
                    </p>
                  ) : (
                    <div className="space-y-4">
                      {merchantVerifications.map((ver) => (
                        <div
                          key={ver.id}
                          className="p-4 rounded-2xl border border-slate-200 bg-slate-50 space-y-3 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="space-y-0.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-extrabold text-sm text-slate-950">{ver.storeName}</span>
                                <span className="font-mono font-bold px-2 py-0.5 rounded-lg bg-slate-200 text-slate-900">
                                  {ver.docType}: {ver.docNumber}
                                </span>
                                <span className="px-2 py-0.5 rounded-lg bg-sky-100 text-sky-900 font-bold">
                                  {ver.requestType === 'actualizacion_a_rif'
                                    ? 'Actualización a RIF'
                                    : ver.requestType === 'verificacion_rif_identidad'
                                      ? 'Verificación RIF + Identidad'
                                      : 'Verificación Cédula + Identidad'}
                                </span>
                                <span
                                  className={`px-2 py-0.5 rounded-lg font-bold ${
                                    ver.status === 'approved'
                                      ? 'bg-emerald-100 text-emerald-900'
                                      : ver.status === 'rejected'
                                        ? 'bg-red-100 text-red-900'
                                        : 'bg-amber-100 text-amber-950'
                                  }`}
                                >
                                  {ver.status}
                                </span>
                              </div>
                              <p className="text-slate-600">
                                Propietario: <strong>{ver.sellerName}</strong> · SENIAT: {ver.seniatStatus}
                                {ver.seniatTaxpayerName ? ` (${ver.seniatTaxpayerName})` : ''}
                              </p>
                            </div>
                            <span className="font-mono text-[11px] text-slate-500">
                              {new Date(ver.createdAt).toLocaleString('es-VE')}
                            </span>
                          </div>

                          <p className="text-slate-700 bg-white p-2.5 rounded-xl border border-slate-200">
                            {ver.aiPrecheckSummary}
                          </p>
                          {ver.rejectionReason && (
                            <p className="text-red-700 font-semibold">Motivo rechazo: {ver.rejectionReason}</p>
                          )}

                          {(ver.rifImageUrl || ver.cedulaImageUrl || ver.faceFrames.length > 0) && (
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                              {ver.rifImageUrl && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPreviewMedia({
                                      url: ver.rifImageUrl!,
                                      title: `Comprobante RIF · ${ver.storeName} (${ver.docNumber})`,
                                    })
                                  }
                                  className="block text-left cursor-pointer group"
                                >
                                  <img
                                    src={ver.rifImageUrl}
                                    alt="Comprobante RIF"
                                    className="w-full h-28 object-cover rounded-xl border border-amber-300 bg-white group-hover:border-amber-500"
                                  />
                                  <span className="text-[11px] font-bold text-amber-800 group-hover:underline">
                                    Ver RIF ampliado
                                  </span>
                                </button>
                              )}
                              {ver.cedulaImageUrl && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPreviewMedia({
                                      url: ver.cedulaImageUrl!,
                                      title: `Cédula propietario · ${ver.sellerName}`,
                                    })
                                  }
                                  className="block text-left cursor-pointer group"
                                >
                                  <img
                                    src={ver.cedulaImageUrl}
                                    alt="Cédula comercio"
                                    className="w-full h-28 object-cover rounded-xl border border-slate-300 bg-white group-hover:border-amber-500"
                                  />
                                  <span className="text-[11px] font-bold text-slate-700 group-hover:underline">
                                    Ver cédula ampliada
                                  </span>
                                </button>
                              )}
                              {ver.faceFrames.map((url, idx) => (
                                <button
                                  key={idx}
                                  type="button"
                                  onClick={() =>
                                    setPreviewMedia({
                                      url,
                                      title: `Captura facial #${idx + 1} · ${ver.storeName}`,
                                    })
                                  }
                                  className="block text-left cursor-pointer group"
                                >
                                  <img
                                    src={url}
                                    alt={`Rostro ${idx + 1}`}
                                    className="w-full h-28 object-cover rounded-xl border border-slate-300 bg-white group-hover:border-amber-500"
                                  />
                                  <span className="text-[11px] text-slate-600 group-hover:underline">
                                    Captura rostro #{idx + 1}
                                  </span>
                                </button>
                              ))}
                            </div>
                          )}

                          {ver.status === 'pending_review' && (
                            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200">
                              <input
                                type="text"
                                value={rifRejectNotes[ver.id] || ''}
                                onChange={(e) =>
                                  setRifRejectNotes((p) => ({ ...p, [ver.id]: e.target.value }))
                                }
                                placeholder="Motivo de rechazo (si rechazas RIF / identidad)"
                                className="flex-1 min-w-[200px] px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl"
                              />
                              <button
                                type="button"
                                disabled={busyId === ver.id}
                                onClick={async () => {
                                  setBusyId(ver.id);
                                  try {
                                    await adminReviewMerchantVerification(ver, 'approved', '', adminActor);
                                    showToast(
                                      'success',
                                      `RIF / verificación aprobada para ${ver.storeName}.`
                                    );
                                  } catch (err) {
                                    showToast(
                                      'error',
                                      err instanceof Error ? err.message : 'No se pudo aprobar la verificación.'
                                    );
                                  } finally {
                                    setBusyId(null);
                                  }
                                }}
                                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer disabled:opacity-50"
                              >
                                Aprobar RIF y Verificar
                              </button>
                              <button
                                type="button"
                                disabled={busyId === ver.id}
                                onClick={async () => {
                                  const note = (rifRejectNotes[ver.id] || '').trim();
                                  if (note.length < 4) {
                                    showToast('error', 'Indica el motivo del rechazo para el comercio.');
                                    return;
                                  }
                                  setBusyId(ver.id);
                                  try {
                                    await adminReviewMerchantVerification(ver, 'rejected', note, adminActor);
                                    showToast(
                                      'success',
                                      `Verificación rechazada para ${ver.storeName}.`
                                    );
                                  } catch (err) {
                                    showToast(
                                      'error',
                                      err instanceof Error ? err.message : 'No se pudo rechazar la verificación.'
                                    );
                                  } finally {
                                    setBusyId(null);
                                  }
                                }}
                                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold cursor-pointer disabled:opacity-50"
                              >
                                Rechazar
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {(verifFilter === 'all' || verifFilter === 'kyc') && (
                <div className="aev-card p-6 space-y-4">
                  <div>
                    <h2 className="font-display text-lg font-extrabold text-slate-950">
                      Revisión biométrica y documental de compradores (KYC)
                    </h2>
                    <p className="text-xs text-slate-500">
                      Inspecciona la fotografía de cédula y la captura facial en vivo antes de aprobar el acceso al marketplace.
                    </p>
                  </div>

                  {kycSessions.length === 0 ? (
                    <p className="text-xs text-slate-500 py-8 text-center">No hay sesiones KYC enviadas aún.</p>
                  ) : (
                  <div className="space-y-4">
                    {kycSessions.map((ses) => (
                      <div key={ses.id} className="p-4 rounded-2xl border border-slate-200 bg-slate-50 space-y-3 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <p className="font-extrabold text-sm text-slate-950">
                              {ses.buyerName} · {ses.cedula}
                            </p>
                            <p className="text-slate-600">
                              Proveedor: <strong>{ses.provider}</strong> · Estado:{' '}
                              <span
                                className={`font-bold ${
                                  ses.status === 'approved'
                                    ? 'text-emerald-700'
                                    : ses.status === 'rejected'
                                      ? 'text-red-700'
                                      : 'text-amber-700'
                                }`}
                              >
                                {ses.status}
                              </span>
                            </p>
                          </div>
                          <span className="font-mono text-[11px] text-slate-500">
                            {new Date(ses.createdAt).toLocaleString('es-VE')}
                          </span>
                        </div>

                        <p className="text-slate-700 bg-white p-2.5 rounded-xl border border-slate-200">
                          {ses.aiPrecheckSummary}
                        </p>

                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                          {ses.cedulaImageUrl && (
                            <button
                              type="button"
                              onClick={() =>
                                setPreviewMedia({
                                  url: ses.cedulaImageUrl,
                                  title: `Cédula · ${ses.buyerName} (${ses.cedula})`,
                                })
                              }
                              className="block text-left cursor-pointer group"
                            >
                              <img
                                src={ses.cedulaImageUrl}
                                alt="Cédula"
                                className="w-full h-28 object-cover rounded-xl border border-slate-300 bg-white group-hover:border-amber-500"
                              />
                              <span className="text-[11px] font-bold text-amber-800 group-hover:underline">
                                Ver cédula ampliada
                              </span>
                            </button>
                          )}
                          {ses.faceFrames.map((url, idx) => (
                            <button
                              key={idx}
                              type="button"
                              onClick={() =>
                                setPreviewMedia({
                                  url,
                                  title: `Captura facial #${idx + 1} · ${ses.buyerName}`,
                                })
                              }
                              className="block text-left cursor-pointer group"
                            >
                              <img
                                src={url}
                                alt={`Rostro ${idx + 1}`}
                                className="w-full h-28 object-cover rounded-xl border border-slate-300 bg-white group-hover:border-amber-500"
                              />
                              <span className="text-[11px] text-slate-600 group-hover:underline">
                                Captura rostro #{idx + 1}
                              </span>
                            </button>
                          ))}
                        </div>

                        {ses.status === 'pending_review' && (
                          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200">
                            <input
                              type="text"
                              value={kycRejectNotes[ses.id] || ''}
                              onChange={(e) => setKycRejectNotes((p) => ({ ...p, [ses.id]: e.target.value }))}
                              placeholder="Nota o motivo de rechazo (si rechazas)"
                              className="flex-1 min-w-[200px] px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl"
                            />
                            <button
                              type="button"
                              disabled={busyId === ses.id}
                              onClick={async () => {
                                setBusyId(ses.id);
                                try {
                                  await adminReviewBuyerKyc(ses, 'approved', 'Aprobado en revisión humana', adminActor);
                                  showToast('success', `KYC aprobado para ${ses.buyerName}.`);
                                } catch (err) {
                                  showToast('error', err instanceof Error ? err.message : 'No se pudo aprobar el KYC.');
                                } finally {
                                  setBusyId(null);
                                }
                              }}
                              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer disabled:opacity-50"
                            >
                              Aprobar identidad
                            </button>
                            <button
                              type="button"
                              disabled={busyId === ses.id}
                              onClick={async () => {
                                const note = (kycRejectNotes[ses.id] || '').trim();
                                if (note.length < 4) {
                                  showToast('error', 'Escribe el motivo del rechazo para el comprador.');
                                  return;
                                }
                                setBusyId(ses.id);
                                try {
                                  await adminReviewBuyerKyc(ses, 'rejected', note, adminActor);
                                  showToast('success', `KYC rechazado para ${ses.buyerName}.`);
                                } catch (err) {
                                  showToast('error', err instanceof Error ? err.message : 'No se pudo rechazar el KYC.');
                                } finally {
                                  setBusyId(null);
                                }
                              }}
                              className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold cursor-pointer disabled:opacity-50"
                            >
                              Rechazar
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
              )}
            </section>
          )}

          {/* 5. PRODUCTOS Y MODERACIÓN */}
          {section === 'productos' && (
            <section className="aev-card p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-lg font-extrabold text-slate-950">
                    Moderación inteligente y catálogo global ({products.length})
                  </h2>
                  <p className="text-xs text-slate-500">
                    Supervisa productos (Gemini → motor local → revisión humana), mensajes retenidos, infracciones, sanciones de 30 días y apelaciones.
                  </p>
                </div>
                {moderationSubView === 'catalog' && (
                  <input
                    type="search"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder="Filtrar producto, tienda o código de barras..."
                    className="w-full sm:w-80 px-3 py-2 text-xs border border-slate-300 rounded-xl"
                  />
                )}
              </div>

              <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
                {(
                  [
                    { id: 'catalog', label: `Productos (${pendingProductsCount} pend.)` },
                    { id: 'held', label: `Mensajes retenidos (${moderationCounts.pendingHeld})` },
                    { id: 'infractions', label: `Infracciones y sanciones (${moderationCounts.activeSanctions} act.)` },
                    { id: 'appeals', label: `Apelaciones (${moderationCounts.pendingAppeals})` },
                    { id: 'adaptive_ai', label: 'IA Adaptativa' },
                    { id: 'help_ai_reviews', label: 'IA de Ayuda' },
                    { id: 'chat_cleanup', label: 'Limpieza 7 días' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setModerationSubView(tab.id)}
                    className={`px-3.5 py-2 rounded-xl text-xs font-extrabold cursor-pointer transition-colors ${
                      moderationSubView === tab.id
                        ? 'bg-amber-400 text-slate-950'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {moderationSubView === 'adaptive_ai' ||
              moderationSubView === 'help_ai_reviews' ||
              moderationSubView === 'chat_cleanup' ? (
                <AdminAdaptiveAiPanel
                  initialTab={
                    moderationSubView === 'help_ai_reviews'
                      ? 'help'
                      : moderationSubView === 'chat_cleanup'
                        ? 'cleanup'
                        : 'rules'
                  }
                />
              ) : moderationSubView !== 'catalog' ? (
                <AdminModerationPanel
                  activeTab={moderationSubView}
                  showToast={showToast}
                  onCountsChange={(c) =>
                    setModerationCounts({
                      pendingHeld: c.pendingHeld,
                      activeSanctions: c.activeSanctions,
                      pendingAppeals: c.pendingAppeals,
                    })
                  }
                />
              ) : (
              <>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { id: 'all', label: `Todos (${products.length})` },
                    { id: 'pending', label: `Pendientes por aprobar (${pendingProductsCount})` },
                    {
                      id: 'approved',
                      label: `Aprobados (${
                        products.filter(
                          (p) =>
                            !p.moderatedBlocked &&
                            p.approvalStatus !== 'rejected' &&
                            p.approvalStatus !== 'pending_review' &&
                            p.adminApproved !== false
                        ).length
                      })`,
                    },
                    {
                      id: 'rejected',
                      label: `Rechazados / Bloqueados (${
                        products.filter((p) => p.moderatedBlocked || p.approvalStatus === 'rejected').length
                      })`,
                    },
                  ] as const
                ).map((tabItem) => (
                  <button
                    key={tabItem.id}
                    type="button"
                    onClick={() => setProductFilter(tabItem.id)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer transition-colors ${
                      productFilter === tabItem.id
                        ? 'bg-slate-950 text-amber-300'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {tabItem.label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {products
                  .filter((p) => {
                    const isRejectedOrBlocked = Boolean(p.moderatedBlocked || p.approvalStatus === 'rejected');
                    const isPending =
                      !isRejectedOrBlocked &&
                      (p.approvalStatus === 'pending_review' || p.adminApproved === false);
                    const isApproved = !isRejectedOrBlocked && !isPending;
                    if (productFilter === 'pending' && !isPending) return false;
                    if (productFilter === 'approved' && !isApproved) return false;
                    if (productFilter === 'rejected' && !isRejectedOrBlocked) return false;
                    if (!q) return true;
                    return (
                      p.name.toLowerCase().includes(q) ||
                      p.storeName.toLowerCase().includes(q) ||
                      p.category.toLowerCase().includes(q) ||
                      (p.barcode || '').toLowerCase().includes(q)
                    );
                  })
                  .map((p) => {
                    const isBlocked = Boolean(p.moderatedBlocked);
                    const isRejected = p.approvalStatus === 'rejected';
                    const isPending = !isBlocked && !isRejected && (p.approvalStatus === 'pending_review' || p.adminApproved === false);
                    return (
                      <div key={p.id} className="p-3.5 rounded-2xl border border-slate-200 bg-slate-50 flex flex-col justify-between gap-3 text-xs">
                        <div className="space-y-2">
                          <div className="flex gap-3">
                            <button
                              type="button"
                              onClick={() => setPreviewMedia({ url: p.imageUrl, title: `${p.name} · ${p.storeName}` })}
                              className="w-16 h-16 rounded-xl bg-white border border-slate-200 shrink-0 overflow-hidden cursor-pointer hover:border-amber-500"
                              title="Ampliar imagen"
                            >
                              <img
                                src={p.imageUrl}
                                alt={p.name}
                                className="w-full h-full object-contain"
                              />
                            </button>
                            <div className="min-w-0 flex-1">
                              <p className="font-bold text-slate-950 truncate">{p.name}</p>
                              <p className="text-slate-500 truncate">{p.storeName} · {p.category}</p>
                              <p className="font-mono text-[11px] text-slate-700 inline-flex items-center gap-1 mt-0.5">
                                <ScanBarcode className="w-3 h-3 text-slate-400 shrink-0" />
                                <span className="truncate">{p.barcode || 'Sin código de barras'}</span>
                              </p>
                              <p className="font-mono font-bold text-emerald-700 mt-0.5 tabular-nums">
                                ${(p.priceUsd ?? p.price).toFixed(2)} · Stock: {p.stock}
                              </p>
                            </div>
                          </div>

                          {p.description && (
                            <p className="text-[11px] text-slate-600 line-clamp-2 bg-white px-2.5 py-1.5 rounded-lg border border-slate-200">
                              {p.description}
                            </p>
                          )}

                          {(p.moderatedByAi || p.moderationSummary) && (
                            <p className="text-[11px] text-slate-700 bg-white px-2.5 py-1.5 rounded-lg border border-slate-200">
                              <strong className="text-slate-900">
                                {p.moderatedByAi === 'gemini'
                                  ? 'Gemini'
                                  : p.moderatedByAi === 'local_engine'
                                    ? 'Motor local'
                                    : p.moderatedByAi === 'admin_fallback'
                                      ? 'Respaldo admin'
                                      : 'Revisión humana'}
                                :
                              </strong>{' '}
                              {p.moderationSummary || 'Sin observación registrada.'}
                            </p>
                          )}

                          {isRejected && p.rejectionReason && (
                            <p className="text-[11px] font-semibold text-red-700 bg-red-50 border border-red-200 px-2.5 py-1.5 rounded-lg">
                              Motivo rechazo: {p.rejectionReason}
                            </p>
                          )}
                        </div>

                        <div className="space-y-2 pt-2 border-t border-slate-200">
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`px-2 py-0.5 rounded-md font-bold text-[11px] ${
                                isBlocked
                                  ? 'bg-red-100 text-red-800'
                                  : isRejected
                                    ? 'bg-red-100 text-red-800'
                                    : isPending
                                      ? 'bg-amber-100 text-amber-950'
                                      : 'bg-emerald-100 text-emerald-800'
                              }`}
                            >
                              {isBlocked
                                ? 'Bloqueado por admin'
                                : isRejected
                                  ? 'Rechazado por admin'
                                  : isPending
                                    ? 'Pendiente revisión admin'
                                    : 'Aprobado y visible'}
                            </span>

                            <button
                              type="button"
                              disabled={busyId === p.id}
                              onClick={async () => {
                                setBusyId(p.id);
                                try {
                                  await adminSetProductBlocked(p.id, !p.moderatedBlocked);
                                  showToast(
                                    'success',
                                    p.moderatedBlocked
                                      ? `Producto "${p.name}" desbloqueado.`
                                      : `Producto "${p.name}" bloqueado.`
                                  );
                                } catch (err) {
                                  showToast(
                                    'error',
                                    err instanceof Error ? err.message : 'No se pudo actualizar la visibilidad del producto.'
                                  );
                                } finally {
                                  setBusyId(null);
                                }
                              }}
                              className={`px-2.5 py-1 rounded-lg font-bold cursor-pointer disabled:opacity-50 ${
                                p.moderatedBlocked
                                  ? 'bg-slate-800 text-white'
                                  : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100'
                              }`}
                            >
                              {p.moderatedBlocked ? 'Desbloquear' : 'Bloquear'}
                            </button>
                          </div>

                          <div className="space-y-1.5">
                            <input
                              type="text"
                              value={productRejectNotes[p.id] || ''}
                              onChange={(e) =>
                                setProductRejectNotes((prev) => ({ ...prev, [p.id]: e.target.value }))
                              }
                              placeholder="Motivo si rechazas (mín. 4 caracteres)"
                              className="w-full px-2.5 py-1.5 text-[11px] bg-white border border-slate-300 rounded-lg"
                            />
                            <div className="grid grid-cols-2 gap-1.5">
                              <button
                                type="button"
                                disabled={busyId === p.id}
                                onClick={async () => {
                                  setBusyId(p.id);
                                  try {
                                    await adminReviewProduct(p, 'approved', '', adminActor);
                                    showToast('success', `Producto "${p.name}" aprobado por Administración.`);
                                  } catch (err) {
                                    showToast(
                                      'error',
                                      err instanceof Error ? err.message : 'No se pudo aprobar el producto.'
                                    );
                                  } finally {
                                    setBusyId(null);
                                  }
                                }}
                                className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer disabled:opacity-50"
                              >
                                Aprobar producto
                              </button>
                              <button
                                type="button"
                                disabled={busyId === p.id}
                                onClick={async () => {
                                  const note = (productRejectNotes[p.id] || '').trim();
                                  if (note.length < 4) {
                                    showToast('error', 'Indica el motivo de rechazo (mínimo 4 caracteres).');
                                    return;
                                  }
                                  setBusyId(p.id);
                                  try {
                                    await adminReviewProduct(p, 'rejected', note, adminActor);
                                    showToast('success', `Producto "${p.name}" rechazado.`);
                                  } catch (err) {
                                    showToast(
                                      'error',
                                      err instanceof Error ? err.message : 'No se pudo rechazar el producto.'
                                    );
                                  } finally {
                                    setBusyId(null);
                                  }
                                }}
                                className="px-3 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold cursor-pointer disabled:opacity-50"
                              >
                                Rechazar
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
              </div>
              </>
              )}
            </section>
          )}

          {/* 6. CATEGORIAS */}
          {section === 'categorias' && (
            <section className="aev-card p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-lg font-extrabold text-slate-950">Categorías del marketplace</h2>
                  <p className="text-xs text-slate-500">Se sincronizan en Compradores y en el alta de productos de Comercios.</p>
                </div>
                <button
                  type="button"
                  disabled={busyId === 'cat'}
                  onClick={async () => {
                    setBusyId('cat');
                    try {
                      await adminSeedDefaultCategories();
                      showToast('success', 'Categorías base sincronizadas.');
                    } catch (err) {
                      showToast('error', err instanceof Error ? err.message : 'No se pudieron sincronizar las categorías.');
                    } finally {
                      setBusyId(null);
                    }
                  }}
                  className="px-3.5 py-2 rounded-xl bg-slate-950 text-amber-300 text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  Sembrar categorías predeterminadas
                </button>
              </div>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const cleanName = catName.trim();
                  if (!cleanName) return;
                  const slug = slugify(cleanName);
                  if (!slug) {
                    showToast('error', 'El nombre de la categoría debe incluir letras o números.');
                    return;
                  }
                  const subcategories = catSubcats
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean);
                  setBusyId('cat');
                  try {
                    await adminUpsertCategory({
                      id: slug,
                      name: cleanName,
                      subcategories,
                      order: catOrder,
                      active: true,
                    });
                    setCatName('');
                    setCatSubcats('');
                    showToast('success', 'Categoría guardada.');
                  } catch (err) {
                    showToast('error', err instanceof Error ? err.message : 'No se pudo guardar la categoría.');
                  } finally {
                    setBusyId(null);
                  }
                }}
                className="grid grid-cols-1 sm:grid-cols-4 gap-3 p-4 rounded-2xl bg-slate-50 border border-slate-200 items-end text-xs"
              >
                <div className="sm:col-span-2">
                  <label className="block font-bold text-slate-800">Nombre de categoría</label>
                  <input
                    type="text"
                    required
                    value={catName}
                    onChange={(e) => setCatName(e.target.value)}
                    placeholder="Ej. Ferretería"
                    className="mt-1 w-full px-3 py-2 bg-white border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-800">Subcategorías (coma)</label>
                  <input
                    type="text"
                    value={catSubcats}
                    onChange={(e) => setCatSubcats(e.target.value)}
                    placeholder="Herramientas, Pinturas"
                    className="mt-1 w-full px-3 py-2 bg-white border border-slate-300 rounded-xl"
                  />
                </div>
                <button type="submit" disabled={busyId === 'cat'} className="px-4 py-2 aev-btn-primary">
                  Agregar categoría
                </button>
              </form>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                {categories.map((c) => (
                  <div key={c.id} className="p-3.5 rounded-2xl border border-slate-200 bg-white flex items-center justify-between gap-2">
                    <div>
                      <span className="font-bold text-slate-900">{c.name}</span>
                      {c.subcategories.length > 0 && (
                        <p className="text-[11px] text-slate-500 mt-0.5">{c.subcategories.join(', ')}</p>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={busyId === c.id}
                      onClick={async () => {
                        setBusyId(c.id);
                        try {
                          await adminDeleteCategory(c.id);
                          showToast('success', `Categoría "${c.name}" eliminada.`);
                        } catch (err) {
                          showToast('error', err instanceof Error ? err.message : 'No se pudo eliminar la categoría.');
                        } finally {
                          setBusyId(null);
                        }
                      }}
                      className="p-1.5 text-red-600 hover:bg-red-50 rounded-lg cursor-pointer disabled:opacity-50"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 7. PEDIDOS (COMPRA GENERAL Y SUBPEDIDOS) */}
          {section === 'pedidos' && (
            <section className="aev-card p-6 space-y-4">
              <h2 className="font-display text-lg font-extrabold text-slate-950">
                Todos los subpedidos por tienda ({subOrders.length})
              </h2>
              <div className="space-y-3">
                {subOrders.map((so) => (
                  <div key={so.id} className="p-4 rounded-2xl border border-slate-200 bg-slate-50 text-xs space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-extrabold text-sm text-slate-950">
                        {so.storeName} · Comprador: {so.buyerName}
                      </span>
                      <span className="font-mono text-slate-500">#{so.id.slice(0, 8)}</span>
                    </div>
                    <p>
                      Estado: <strong>{so.status}</strong> · Pago: <strong>{so.paymentStatus}</strong> · Liquidación:{' '}
                      <strong>{so.payoutStatus}</strong>
                    </p>
                    <p className="font-mono tabular-nums text-slate-700">
                      Productos: ${so.productsSubtotalUsd.toFixed(2)} | Com. 20%: ${so.alExpressCommissionUsd.toFixed(2)} |
                      Neto tienda 80%: ${so.storeNetProductsUsd.toFixed(2)} | Delivery (0% com.): ${so.deliveryCostUsd.toFixed(2)}
                    </p>
                    {so.deliveryProofUrl && (
                      <div className="pt-1 flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-900 font-bold">
                          {so.deliveryProofType === 'video' ? (
                            <Video className="w-3 h-3" />
                          ) : (
                            <Camera className="w-3 h-3" />
                          )}
                          Evidencia de entrega adjunta
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setPreviewMedia({
                              url: so.deliveryProofUrl || '',
                              title: `Evidencia de entrega · ${so.storeName} (#${so.id.slice(0, 8)})`,
                              mediaType: so.deliveryProofType,
                            })
                          }
                          className="inline-flex items-center gap-1 font-bold text-amber-800 underline cursor-pointer"
                        >
                          Ver evidencia <ExternalLink className="w-3 h-3" />
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 7b. EVIDENCIAS DE ENTREGA (FOTOS / VIDEOS DE DELIVERY PARA ADMIN) */}
          {section === 'evidencias' && (() => {
            const visibleProofs = deliveryProofs.filter((d) => {
              if (proofFilter === 'pending' && d.adminReviewed) return false;
              if (!q) return true;
              return (
                d.storeName.toLowerCase().includes(q) ||
                d.buyerName.toLowerCase().includes(q) ||
                d.referenceId.toLowerCase().includes(q) ||
                (d.deliveryAddress || '').toLowerCase().includes(q)
              );
            });
            return (
              <section className="aev-card p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display text-lg font-extrabold text-slate-950">
                      Evidencias fotográficas y videos de entrega ({deliveryProofs.length})
                    </h2>
                    <p className="text-xs text-slate-500">
                      Respaldo obligatorio enviado por los vendedores en el paso final de confirmación de delivery (Subpedidos y Fiados a domicilio).
                    </p>
                  </div>
                  <div className="flex items-center gap-2 text-xs">
                    <button
                      type="button"
                      onClick={() => setProofFilter('pending')}
                      className={`px-3 py-1.5 rounded-xl font-bold cursor-pointer ${
                        proofFilter === 'pending'
                          ? 'bg-slate-950 text-amber-300'
                          : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      Pendientes ({pendingDeliveryProofsCount})
                    </button>
                    <button
                      type="button"
                      onClick={() => setProofFilter('all')}
                      className={`px-3 py-1.5 rounded-xl font-bold cursor-pointer ${
                        proofFilter === 'all'
                          ? 'bg-slate-950 text-amber-300'
                          : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      Todas ({deliveryProofs.length})
                    </button>
                  </div>
                </div>

                {visibleProofs.length === 0 ? (
                  <p className="text-xs text-slate-500 py-8 text-center">
                    {proofFilter === 'pending'
                      ? 'No hay evidencias de entrega pendientes de revisión.'
                      : 'Aún no se han recibido evidencias de entrega.'}
                  </p>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {visibleProofs.map((proof) => (
                      <article
                        key={proof.id}
                        className="p-4 rounded-2xl border border-slate-200 bg-slate-50 space-y-3 text-xs"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-extrabold text-sm text-slate-950">{proof.storeName}</span>
                              <span className="px-2 py-0.5 rounded-md bg-slate-950 text-amber-300 font-bold text-[10px]">
                                {proof.sourceType === 'fiado_despensa' ? 'Fiado a domicilio' : 'Subpedido'}
                              </span>
                              <span
                                className={`px-2 py-0.5 rounded-md font-bold text-[10px] ${
                                  proof.adminReviewed
                                    ? 'bg-emerald-100 text-emerald-900'
                                    : 'bg-amber-100 text-amber-950'
                                }`}
                              >
                                {proof.adminReviewed ? 'Revisada' : 'Pendiente de revisar'}
                              </span>
                            </div>
                            <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                              #{proof.referenceId.slice(0, 8)} · {new Date(proof.createdAt).toLocaleString('es-VE')}
                            </p>
                          </div>
                          {proof.totalUsd !== undefined && (
                            <span className="font-mono text-sm font-extrabold text-slate-950 tabular-nums">
                              ${proof.totalUsd.toFixed(2)}
                            </span>
                          )}
                        </div>

                        <div className="rounded-xl overflow-hidden border border-slate-200 bg-black/5">
                          {proof.mediaType === 'video' ? (
                            <video
                              src={proof.mediaUrl}
                              controls
                              playsInline
                              className="w-full max-h-56 bg-black object-contain"
                            />
                          ) : (
                            <img
                              src={proof.mediaUrl}
                              alt={`Evidencia de entrega ${proof.storeName}`}
                              className="w-full max-h-56 object-contain bg-white"
                            />
                          )}
                        </div>

                        <div className="space-y-1 text-slate-700">
                          <p>
                            <strong>Comprador:</strong> {proof.buyerName}
                            {proof.buyerPhone ? ` (${proof.buyerPhone})` : ''}
                          </p>
                          <p>
                            <strong>Dirección:</strong> {proof.deliveryAddress || 'Coordinada'}
                          </p>
                          {proof.notes && (
                            <p className="p-2 rounded-lg bg-white border border-slate-200 text-slate-800">
                              <strong>Nota del vendedor:</strong> {proof.notes}
                            </p>
                          )}
                          {proof.recipientName && (
                            <p><strong>Receptor declarado:</strong> {proof.recipientName}{proof.recipientRelationship ? ` · ${proof.recipientRelationship}` : ''}</p>
                          )}
                          {proof.sourceType === 'subpedido' && (
                            <div className="p-3 rounded-xl border border-violet-200 bg-violet-50 space-y-1.5 text-violet-950">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <strong>Preanálisis de evidencia con IA</strong>
                                <span className="rounded-md bg-white px-2 py-0.5 font-bold text-[10px]">
                                  {proof.aiPrecheckStatus === 'clear' ? 'Sin anomalías técnicas claras' : proof.aiPrecheckStatus === 'pending_human_review' ? 'Revisión humana requerida' : proof.aiPrecheckStatus === 'inconclusive' ? 'Inconcluso' : 'Sin resultado registrado'}
                                </span>
                              </div>
                              {proof.aiPrecheckConfidence !== undefined && <p className="text-[11px]">Confianza estimada: {Math.round(proof.aiPrecheckConfidence * 100)}% · Muestra analizada: {proof.aiEvidenceType === 'video_frame' ? 'fotograma del video' : 'fotografía'}</p>}
                              <p>{proof.aiReviewSummary || 'No se registró un resumen de IA; revisa manualmente la evidencia completa.'}</p>
                              {proof.aiPrecheckFlags && proof.aiPrecheckFlags.length > 0 && <p className="text-[11px]"><strong>Señales:</strong> {proof.aiPrecheckFlags.join(', ')}</p>}
                              {proof.aiPrecheckDetails && proof.aiPrecheckDetails.length > 0 && (
                                <ul className="list-disc pl-4 text-[11px] space-y-0.5">
                                  {proof.aiPrecheckDetails.map((detail, index) => <li key={index}>{detail}</li>)}
                                </ul>
                              )}
                              <p className="font-extrabold text-[11px]">La IA no confirma la entrega ni autoriza pagos. Revisa la evidencia completa antes de decidir.</p>
                            </div>
                          )}
                          {proof.adminReviewed && proof.reviewedByName && (
                            <p className="text-[11px] text-emerald-800 font-semibold">
                              Revisada por {proof.reviewedByName}
                              {proof.reviewedAt ? ` · ${new Date(proof.reviewedAt).toLocaleString('es-VE')}` : ''}
                            </p>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() =>
                              setPreviewMedia({
                                url: proof.mediaUrl,
                                title: `Evidencia de entrega · ${proof.storeName} (#${proof.referenceId.slice(0, 8)})`,
                                mediaType: proof.mediaType,
                              })
                            }
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-white border border-slate-300 font-bold text-slate-800 hover:bg-slate-100 cursor-pointer"
                          >
                            Ampliar evidencia <ExternalLink className="w-3.5 h-3.5" />
                          </button>
                          {!proof.adminReviewed && (
                            <button
                              type="button"
                              disabled={busyId === proof.id}
                              onClick={async () => {
                                setBusyId(proof.id);
                                try {
                                  await adminMarkDeliveryProofReviewed(proof, adminActor);
                                  showToast(
                                    'success',
                                    proof.sourceType === 'subpedido'
                                      ? `Evidencia #${proof.referenceId.slice(0, 6)} aprobada. Saldo liberado como Disponible para transferencia.`
                                      : `Evidencia #${proof.referenceId.slice(0, 6)} marcada como revisada.`
                                  );
                                } catch (err) {
                                  showToast('error', err instanceof Error ? err.message : 'Error marcando evidencia.');
                                } finally {
                                  setBusyId(null);
                                }
                              }}
                              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer disabled:opacity-50"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" /> Marcar revisada
                            </button>
                          )}
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </section>
            );
          })()}

          {/* 8. PAGOS (VERIFICACIÓN MANUAL DE COMPROBANTES) */}
          {section === 'pagos' && (
            <section className="aev-card p-6 space-y-4">
              <div>
                <h2 className="font-display text-lg font-extrabold text-slate-950">
                  Verificación de pagos de compradores
                </h2>
                <p className="text-xs text-slate-500">
                  Revisa la referencia bancaria, banco emisor, monto exacto y comprobante antes de autorizar el despacho a las tiendas.
                </p>
              </div>
              {masterPurchases.length === 0 ? (
                <p className="text-xs text-slate-500 py-8 text-center">No hay compras registradas todavía.</p>
              ) : (
                <div className="space-y-4">
                  {masterPurchases.map((mp) => (
                    <div key={mp.id} className="p-4 rounded-2xl border border-slate-200 bg-slate-50 space-y-3 text-xs">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-extrabold text-sm text-slate-950">{mp.buyerName}</span>
                            <span
                              className={`px-2 py-0.5 rounded-lg font-bold ${
                                mp.paymentStatus === 'approved'
                                  ? 'bg-emerald-100 text-emerald-900'
                                  : mp.paymentStatus === 'rejected'
                                    ? 'bg-red-100 text-red-900'
                                    : 'bg-amber-100 text-amber-950'
                              }`}
                            >
                              {mp.paymentStatus}
                            </span>
                          </div>
                          <p className="text-slate-600 mt-0.5">
                            Método: <strong>{mp.paymentMethod}</strong> · Banco origen: {mp.paymentBankOrigin} · Ref:{' '}
                            <strong className="font-mono">{mp.paymentReference}</strong> · Fecha pago: {mp.paymentDateTime}
                          </p>
                          <p className="text-slate-700 font-bold mt-1 tabular-nums">
                            Total: ${mp.grandTotalUsd.toFixed(2)} USD (Bs. {mp.grandTotalVes.toLocaleString('es-VE')}) · Tasa: {mp.exchangeRate}
                          </p>
                          <div className="mt-2 rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 space-y-1.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <strong className="text-indigo-950">Preanálisis IA (orientativo)</strong>
                              <span className="rounded-md bg-white px-2 py-0.5 font-bold text-indigo-800">
                                {mp.paymentAiStatus || 'inconclusive'}
                              </span>
                              {typeof mp.paymentAiConfidence === 'number' && (
                                <span className="text-indigo-800">Confianza: {Math.round(mp.paymentAiConfidence * 100)}%</span>
                              )}
                            </div>
                            <p className="text-slate-700">{mp.paymentAiSummary || 'No hay análisis disponible. Revisión manual obligatoria.'}</p>
                            {mp.paymentAiFlags && mp.paymentAiFlags.length > 0 && (
                              <p className="text-amber-900">Indicadores: {mp.paymentAiFlags.join(' · ')}</p>
                            )}
                            {mp.paymentAiMetadataPresent && (
                              <p className="text-slate-700">
                                Metadatos disponibles: {mp.paymentAiMetadataSoftware && mp.paymentAiMetadataSoftware.length > 0
                                  ? mp.paymentAiMetadataSoftware.join(', ')
                                  : 'se detectaron etiquetas técnicas, sin identificar software concreto'}.
                                Esto no demuestra edición fraudulenta ni generación por IA.
                              </p>
                            )}
                            {(mp.paymentAiExtractedReference || mp.paymentAiExtractedBank || typeof mp.paymentAiExtractedAmount === 'number') && (
                              <p className="text-slate-700">
                                Extraído: {mp.paymentAiExtractedBank || 'Banco no legible'} · Ref. {mp.paymentAiExtractedReference || 'no legible'}
                                {typeof mp.paymentAiExtractedAmount === 'number' ? ` · Importe ${mp.paymentAiExtractedAmount}` : ''}
                              </p>
                            )}
                            <p className="text-[10px] font-semibold text-indigo-900">
                              La IA no confirma el abono, no aprueba pagos y no autoriza liberación de fondos. Verifica el movimiento directamente en el banco.
                            </p>
                          </div>
                        </div>
                        {mp.paymentProofUrl && (
                          <button
                            type="button"
                            onClick={() =>
                              setPreviewMedia({
                                url: mp.paymentProofUrl,
                                title: `Comprobante · ${mp.buyerName} (Ref. ${mp.paymentReference})`,
                              })
                            }
                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white border border-slate-300 font-bold text-amber-800 hover:bg-amber-50 cursor-pointer"
                          >
                            Ver comprobante <ExternalLink className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>

                      {mp.paymentStatus === 'submitted' && (
                        <div className="space-y-2.5 pt-2 border-t border-slate-200">
                          <label className="flex items-start gap-2 text-[11px] font-semibold text-slate-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={Boolean(paymentBankConfirmed[mp.id])}
                              onChange={(e) =>
                                setPaymentBankConfirmed((prev) => ({
                                  ...prev,
                                  [mp.id]: e.target.checked,
                                }))
                              }
                              className="mt-0.5 accent-emerald-600"
                            />
                            <span>
                              Confirmo manualmente que verifiqué el abono real en la cuenta bancaria (no existe integración bancaria automática en AlExpressVE).
                            </span>
                          </label>
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              value={paymentRejectNotes[mp.id] || ''}
                              onChange={(e) => setPaymentRejectNotes((p) => ({ ...p, [mp.id]: e.target.value }))}
                              placeholder="Nota de conciliación o motivo (obligatorio si rechazas)"
                              className="flex-1 min-w-[200px] px-3 py-2 bg-white border border-slate-300 rounded-xl"
                            />
                            <button
                              type="button"
                              disabled={busyId === mp.id || !paymentBankConfirmed[mp.id]}
                              onClick={() => void handleVerifyPayment(mp, true)}
                              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold disabled:opacity-45 cursor-pointer"
                            >
                              Aprobar pago
                            </button>
                            <button
                              type="button"
                              disabled={busyId === mp.id}
                              onClick={() => void handleVerifyPayment(mp, false)}
                              className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold cursor-pointer"
                            >
                              Rechazar pago
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* 9. TRANSFERENCIAS A COMERCIOS */}
          {section === 'transferencias' && (
            <section className="space-y-6">
              <div className="aev-card p-6 space-y-4">
                <div>
                  <h2 className="font-display text-lg font-extrabold text-slate-950">
                    Saldos disponibles para transferir (80% productos + 100% delivery)
                  </h2>
                  <p className="text-xs text-slate-500">
                    Incluye automáticamente los subpedidos marcados como entregados por cada tienda.
                  </p>
                </div>

                {availablePayoutGroups.length === 0 ? (
                  <p className="text-xs text-slate-500 py-6 text-center">No hay tiendas con saldo disponible por transferir.</p>
                ) : (
                  <div className="space-y-3">
                    {availablePayoutGroups.map((g) => {
                      const hasPayoutData = Boolean(
                        g.merchant?.payoutBank && g.merchant?.payoutPhone && g.merchant?.payoutDocument
                      );
                      const withProofCount = g.subOrders.filter((s) => Boolean(s.deliveryProofUrl)).length;
                      return (
                        <div
                          key={g.merchantId}
                          className="p-4 rounded-2xl border border-amber-300 bg-amber-50/70 flex flex-wrap items-center justify-between gap-3 text-xs"
                        >
                          <div>
                            <p className="font-extrabold text-sm text-slate-950">{g.storeName}</p>
                            <p className="text-slate-700">
                              {g.subOrders.length} subpedido(s) entregados ({withProofCount} con foto/video) · Banco:{' '}
                              {g.merchant?.payoutBank || '—'} · Pago Móvil: {g.merchant?.payoutPhone || '—'} (
                              {g.merchant?.payoutDocument || '—'})
                            </p>
                            {withProofCount > 0 && (
                              <button
                                type="button"
                                onClick={() => setSection('evidencias')}
                                className="text-[11px] font-bold text-emerald-800 underline mt-0.5 cursor-pointer"
                              >
                                Revisar evidencias de entrega antes de transferir
                              </button>
                            )}
                            {!hasPayoutData && (
                              <p className="text-[11px] font-bold text-red-700 mt-0.5">
                                La tienda aún no tiene datos completos de banco/Pago Móvil para recibir transferencia.
                              </p>
                            )}
                          </div>
                          <div className="flex items-center gap-3">
                            <span className="text-lg font-extrabold text-emerald-800 tabular-nums">
                              ${g.totalUsd.toFixed(2)} USD
                            </span>
                            <button
                              type="button"
                              disabled={busyId === g.merchantId || !hasPayoutData}
                              onClick={() => void handleStartPayout(g)}
                              className="px-4 py-2 aev-btn-dark"
                            >
                              Iniciar transferencia
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="aev-card p-6 space-y-4">
                <h3 className="font-display text-lg font-extrabold text-slate-950">
                  Historial y confirmación manual de transferencias ({payouts.length})
                </h3>
                <div className="space-y-3">
                  {payouts.map((pay) => (
                    <div
                      key={pay.id}
                      className="p-4 rounded-2xl border border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3 text-xs"
                    >
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="font-extrabold text-sm text-slate-950">{pay.storeName}</span>
                          <span
                            className={`px-2 py-0.5 rounded-lg font-bold ${
                              pay.status === 'Pagado'
                                ? 'bg-emerald-100 text-emerald-900'
                                : 'bg-amber-100 text-amber-950'
                            }`}
                          >
                            {pay.status}
                          </span>
                        </div>
                        <p className="text-slate-600">
                          Destino: {pay.bankDestination} · {pay.pagoMovilPhone} · {pay.pagoMovilDoc}
                        </p>
                        <p className="font-mono text-slate-700 tabular-nums">
                          Neto 80%: ${pay.netProductsUsd.toFixed(2)} + Delivery: ${pay.deliveryAmountUsd.toFixed(2)} ={' '}
                          <strong>${pay.totalTransferUsd.toFixed(2)} USD</strong>
                        </p>
                        {pay.referenceNumber && (
                          <p className="text-emerald-800 font-semibold">
                            Ref. {pay.referenceNumber} · {pay.paidCurrency} {pay.paidAmount.toFixed(2)} · {pay.transferDate}
                          </p>
                        )}
                      </div>
                      <div>
                        {pay.status === 'Transferencia en proceso' ? (
                          <button
                            type="button"
                            onClick={() => {
                              setPayoutModal(pay);
                              setPayCurrency('VES');
                              setPayAmount(String(round2(pay.totalTransferUsd * (exchangeRate?.rate || pay.exchangeRate || 1))));
                              setPayRate(String(exchangeRate?.rate || pay.exchangeRate || 0));
                              setPayRef('');
                              setPayFile(null);
                            }}
                            className="px-4 py-2 aev-btn-primary"
                          >
                            Subir comprobante y marcar Pagado
                          </button>
                        ) : (
                          pay.receiptUrl && (
                            <button
                              type="button"
                              onClick={() =>
                                setPreviewMedia({
                                  url: pay.receiptUrl,
                                  title: `Liquidación Pagada · ${pay.storeName} (Ref. ${pay.referenceNumber || 'N/A'})`,
                                })
                              }
                              className="inline-flex items-center gap-1 text-amber-800 font-bold hover:underline cursor-pointer"
                            >
                              Ver comprobante <ExternalLink className="w-3.5 h-3.5" />
                            </button>
                          )
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          )}

          {/* 10. REEMBOLSOS A COMPRADORES */}
          {section === 'reembolsos' && (
            <section className="aev-card p-6 space-y-4">
              <div>
                <h2 className="font-display text-lg font-extrabold text-slate-950">Reembolsos a compradores</h2>
                <p className="text-xs text-slate-500">
                  Muestra el Pago Móvil privado del comprador para ejecutar la devolución y adjuntar comprobante.
                </p>
              </div>
              {refunds.length === 0 ? (
                <p className="text-xs text-slate-500 py-8 text-center">No hay reembolsos registrados.</p>
              ) : (
                <div className="space-y-3">
                  {refunds.map((ref) => {
                    const fallbackPm = buyers.find((b) => b.id === ref.buyerUid)?.refundPagoMovil;
                    const pmBank = ref.buyerRefundPagoMovil.bankName || fallbackPm?.bankName || 'Sin banco registrado';
                    const pmPhone = ref.buyerRefundPagoMovil.phone || fallbackPm?.phone || 'Sin teléfono';
                    const pmDoc = ref.buyerRefundPagoMovil.documentId || fallbackPm?.documentId || 'Sin cédula';
                    const pmHolder = ref.buyerRefundPagoMovil.holderName || fallbackPm?.holderName || ref.buyerName;

                    return (
                      <div
                        key={ref.id}
                        className="p-4 rounded-2xl border border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3 text-xs"
                      >
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <span className="font-extrabold text-sm text-slate-950">
                              {ref.buyerName} · ${ref.amountUsd.toFixed(2)} USD
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-lg font-bold ${
                                ref.status === 'Reembolsado'
                                  ? 'bg-emerald-100 text-emerald-900'
                                  : 'bg-amber-100 text-amber-950'
                              }`}
                            >
                              {ref.status}
                            </span>
                          </div>
                          <p className="text-slate-600">
                            Tienda: {ref.storeName} · Motivo: {ref.reason}
                          </p>
                          <p className="font-semibold text-slate-800">
                            Pago Móvil comprador: {pmBank} · {pmPhone} · {pmDoc} ({pmHolder})
                          </p>
                        </div>
                        <div>
                          {ref.status !== 'Reembolsado' ? (
                            <button
                              type="button"
                              onClick={() => {
                                setRefundModal(ref);
                                setRefCurrency('VES');
                                setRefAmount(String(round2(ref.amountUsd * (exchangeRate?.rate || ref.exchangeRate || 1))));
                                setRefRate(String(exchangeRate?.rate || ref.exchangeRate || 0));
                                setRefCode('');
                                setRefFile(null);
                              }}
                              className="px-4 py-2 aev-btn-primary"
                            >
                              Registrar reembolso
                            </button>
                          ) : (
                            ref.receiptUrl && (
                              <button
                                type="button"
                                onClick={() =>
                                  setPreviewMedia({
                                    url: ref.receiptUrl || '',
                                    title: `Comprobante reembolso · ${ref.buyerName} (Ref. ${ref.referenceNumber || 'N/A'})`,
                                  })
                                }
                                className="inline-flex items-center gap-1 font-bold text-amber-800 hover:underline cursor-pointer"
                              >
                                Comprobante Ref. {ref.referenceNumber} <ExternalLink className="w-3.5 h-3.5" />
                              </button>
                            )
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* 11. CANCELACIONES Y DISPUTAS */}
          {section === 'cancelaciones' && (
            <section className="aev-card p-6 space-y-4">
              <h2 className="font-display text-lg font-extrabold text-slate-950">
                Solicitudes de cancelación posteriores a preparación ({cancelRequests.length})
              </h2>
              {cancelRequests.length === 0 ? (
                <p className="text-xs text-slate-500 py-8 text-center">No hay solicitudes pendientes de revisión.</p>
              ) : (
                <div className="space-y-3">
                  {cancelRequests.map((so) => (
                    <div key={so.id} className="p-4 rounded-2xl border border-slate-200 bg-slate-50 space-y-2.5 text-xs">
                      <p className="font-extrabold text-sm text-slate-950">
                        {so.buyerName} → {so.storeName} (${so.totalChargeUsd.toFixed(2)} USD)
                      </p>
                      <p className="text-slate-700">
                        Estado actual: <strong>{so.status}</strong> · Motivo comprador: {so.cancellationReason}
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <input
                          type="text"
                          value={cancelNotes[so.id] || ''}
                          onChange={(e) => setCancelNotes((p) => ({ ...p, [so.id]: e.target.value }))}
                          placeholder="Resolución administrativa..."
                          className="flex-1 min-w-[200px] px-3 py-2 bg-white border border-slate-300 rounded-xl"
                        />
                        <button
                          type="button"
                          disabled={busyId === so.id}
                          onClick={async () => {
                            setBusyId(so.id);
                            try {
                              await adminResolveCancellationRequest(so, true, cancelNotes[so.id] || 'Aprobado', adminActor);
                              showToast('success', 'Cancelación aprobada y reembolso creado.');
                            } catch (err) {
                              showToast('error', err instanceof Error ? err.message : 'No se pudo aprobar la cancelación.');
                            } finally {
                              setBusyId(null);
                            }
                          }}
                          className="px-4 py-2 rounded-xl bg-emerald-600 text-white font-bold cursor-pointer"
                        >
                          Aprobar y reembolsar
                        </button>
                        <button
                          type="button"
                          disabled={busyId === so.id}
                          onClick={async () => {
                            setBusyId(so.id);
                            try {
                              await adminResolveCancellationRequest(so, false, cancelNotes[so.id] || 'No procede', adminActor);
                              showToast('success', 'Solicitud de cancelación rechazada.');
                            } catch (err) {
                              showToast('error', err instanceof Error ? err.message : 'No se pudo rechazar la cancelación.');
                            } finally {
                              setBusyId(null);
                            }
                          }}
                          className="px-4 py-2 rounded-xl bg-red-600 text-white font-bold cursor-pointer"
                        >
                          Rechazar solicitud
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* 12. SOPORTE EN VIVO Y TICKETS */}
          {section === 'soporte' && (
            <section className="space-y-4">
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setSupportSubTab('live')}
                  className={`px-4 py-2 rounded-xl text-xs font-bold cursor-pointer ${
                    supportSubTab === 'live' ? 'bg-slate-950 text-amber-300' : 'bg-white border border-slate-200 text-slate-700'
                  }`}
                >
                  Chats en vivo ({supportChats.length})
                </button>
                <button
                  type="button"
                  onClick={() => setSupportSubTab('tickets')}
                  className={`px-4 py-2 rounded-xl text-xs font-bold cursor-pointer ${
                    supportSubTab === 'tickets' ? 'bg-slate-950 text-amber-300' : 'bg-white border border-slate-200 text-slate-700'
                  }`}
                >
                  Tickets estructurados ({tickets.length})
                </button>
              </div>

              {supportSubTab === 'live' ? (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                  <div className="lg:col-span-4 aev-card overflow-hidden">
                    <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 font-bold text-xs text-slate-900">
                      Chats humanos ({supportChats.length})
                    </div>
                    <div className="divide-y divide-slate-100 max-h-[480px] overflow-y-auto">
                      {supportChats.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => setSelectedChatId(c.id)}
                          className={`w-full text-left p-3.5 text-xs cursor-pointer ${
                            c.id === selectedChatId ? 'bg-amber-50' : 'hover:bg-slate-50'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-slate-950 truncate">{c.displayName}</span>
                            <span className="font-bold text-amber-800">{c.status}</span>
                          </div>
                          <p className="text-[11px] text-slate-500 mt-0.5 truncate">{c.lastMessagePreview}</p>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="lg:col-span-8 aev-card overflow-hidden flex flex-col">
                    {!selectedChat ? (
                      <p className="p-10 text-center text-xs text-slate-500">Selecciona un chat de la lista.</p>
                    ) : (
                      <>
                        <div className="p-4 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div>
                            <p className="font-extrabold text-sm text-slate-950">
                              {selectedChat.displayName} ({selectedChat.userRole})
                            </p>
                            <p className="text-slate-500">{selectedChat.email} · {selectedChat.docNumber}</p>
                          </div>
                          <div className="flex gap-2">
                            {selectedChat.status === 'waiting_admin' && (
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await claimSupportChatAsAdmin(selectedChat.id, selectedChat.userUid, adminActor);
                                    showToast('success', 'Chat atendido. IA desconectada para este usuario.');
                                  } catch (err) {
                                    showToast('error', err instanceof Error ? err.message : 'No se pudo reclamar el chat.');
                                  }
                                }}
                                className="px-3 py-1.5 rounded-xl bg-emerald-600 text-white font-bold cursor-pointer"
                              >
                                Atender (desconectar IA)
                              </button>
                            )}
                            {selectedChat.status !== 'closed' && (
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await closeSupportChat({
                                      chatId: selectedChat.id,
                                      ownerUid: selectedChat.userUid,
                                      closedBy: 'admin',
                                      actorName: adminName,
                                    });
                                    showToast('success', 'Chat cerrado.');
                                  } catch (err) {
                                    showToast('error', err instanceof Error ? err.message : 'No se pudo cerrar el chat.');
                                  }
                                }}
                                className="px-3 py-1.5 rounded-xl bg-slate-950 text-white font-bold cursor-pointer"
                              >
                                Cerrar chat
                              </button>
                            )}
                          </div>
                        </div>

                        <div ref={chatScrollRef} className="p-4 h-72 overflow-y-auto space-y-2.5 bg-slate-50 text-xs">
                          {chatMessages.map((m) => (
                            <div key={m.id} className={`flex ${m.senderRole === 'admin' ? 'justify-end' : 'justify-start'}`}>
                              <div
                                className={`max-w-[80%] px-3.5 py-2 rounded-2xl ${
                                  m.senderRole === 'admin'
                                    ? 'bg-slate-950 text-white'
                                    : m.senderRole === 'system'
                                      ? 'bg-amber-100 text-amber-950'
                                      : 'bg-white border border-slate-200 text-slate-900'
                                }`}
                              >
                                <p className="text-[10px] font-bold opacity-75">{m.senderName}</p>
                                {m.imageUrl && (
                                  <img src={m.imageUrl} alt="Adjunto" className="my-1.5 max-h-40 rounded-lg" />
                                )}
                                <p>{m.text}</p>
                              </div>
                            </div>
                          ))}
                        </div>

                        {selectedChat.status !== 'closed' && (
                          <form
                            onSubmit={async (e) => {
                              e.preventDefault();
                              if (!chatReply.trim() && !chatAttachFile) return;
                              try {
                                if (selectedChat.status === 'waiting_admin') {
                                  await claimSupportChatAsAdmin(selectedChat.id, selectedChat.userUid, adminActor);
                                }
                                await sendSupportMessage({
                                  chatId: selectedChat.id,
                                  ownerUid: selectedChat.userUid,
                                  senderRole: 'admin',
                                  senderName: `${adminName} (Soporte)`,
                                  text: chatReply,
                                  attachmentFile: chatAttachFile,
                                });
                                setChatReply('');
                                setChatAttachFile(null);
                              } catch (err) {
                                showToast('error', err instanceof Error ? err.message : 'No se pudo enviar el mensaje.');
                              }
                            }}
                            className="p-3 bg-white border-t border-slate-200 flex items-center gap-2"
                          >
                            <label className="p-2 rounded-xl border border-slate-300 cursor-pointer">
                              <Paperclip className="w-4 h-4 text-slate-600" />
                              <input
                                type="file"
                                accept="image/*,.pdf"
                                onChange={(e) => setChatAttachFile(e.target.files?.[0] || null)}
                                className="sr-only"
                              />
                            </label>
                            <input
                              type="text"
                              value={chatReply}
                              onChange={(e) => setChatReply(e.target.value)}
                              placeholder="Responder al usuario..."
                              className="flex-1 px-3 py-2 text-xs border border-slate-300 rounded-xl"
                            />
                            <button type="submit" className="px-4 py-2 aev-btn-primary text-xs">
                              Enviar
                            </button>
                          </form>
                        )}
                      </>
                    )}
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                  <div className="lg:col-span-4 aev-card overflow-hidden">
                    <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 font-bold text-xs">
                      Tickets ({tickets.length})
                    </div>
                    <div className="divide-y divide-slate-100 max-h-[480px] overflow-y-auto">
                      {tickets.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => setSelectedTicketId(t.id)}
                          className={`w-full text-left p-3.5 text-xs cursor-pointer ${
                            t.id === selectedTicketId ? 'bg-amber-50' : 'hover:bg-slate-50'
                          }`}
                        >
                          <p className="font-bold text-slate-950 truncate">{t.subject}</p>
                          <p className="text-[11px] text-slate-500">
                            {t.ownerName} ({t.ownerRole}) · {t.status} · {t.priority}
                          </p>
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="lg:col-span-8 aev-card p-5 space-y-4">
                    {!selectedTicket ? (
                      <p className="text-xs text-slate-500 text-center py-8">Selecciona un ticket.</p>
                    ) : (
                      <>
                        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100 text-xs">
                          <div>
                            <h3 className="font-extrabold text-sm text-slate-950">{selectedTicket.subject}</h3>
                            <p className="text-slate-500">
                              {selectedTicket.ownerName} ({selectedTicket.ownerEmail}) · Cat: {selectedTicket.category}
                            </p>
                          </div>
                          <select
                            value={selectedTicket.status}
                            onChange={async (e) => {
                              try {
                                await adminUpdateTicketStatus(selectedTicket, e.target.value as TicketStatus, adminActor);
                                showToast('success', 'Estado del ticket actualizado.');
                              } catch (err) {
                                showToast('error', err instanceof Error ? err.message : 'No se pudo actualizar el ticket.');
                              }
                            }}
                            className="px-3 py-1.5 border border-slate-300 rounded-xl font-bold"
                          >
                            <option value="abierto">Abierto</option>
                            <option value="en_proceso">En proceso</option>
                            <option value="esperando_usuario">Esperando usuario</option>
                            <option value="cerrado">Cerrado</option>
                          </select>
                        </div>

                        {(() => {
                          const combinedText = `${selectedTicket.subject} ${ticketReplies.map((r) => r.text).join(' ')}`;
                          const ipMatch = /\[IP:\s*(ip_[a-zA-Z0-9_-]+)\]/i.exec(combinedText);
                          const matchedBlock = blockedIps.find(
                            (b) =>
                              b.active &&
                              ((ipMatch && b.ipKey === ipMatch[1]) ||
                                (selectedTicket.ownerUid && b.targetUid === selectedTicket.ownerUid) ||
                                (selectedTicket.ownerEmail && b.targetEmail === selectedTicket.ownerEmail))
                          );
                          if (!matchedBlock) return null;
                          return (
                            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                              <div>
                                <p className="font-extrabold text-rose-950">
                                  Este ticket corresponde a una IP bloqueada: <span className="font-mono">{matchedBlock.ipMask}</span>
                                </p>
                                <p className="text-[11px] text-rose-800">
                                  Motivo del bloqueo: {matchedBlock.reason}
                                </p>
                              </div>
                              <button
                                type="button"
                                disabled={busyId === `ticket_unblock_${matchedBlock.ipKey}`}
                                onClick={async () => {
                                  setBusyId(`ticket_unblock_${matchedBlock.ipKey}`);
                                  try {
                                    await adminUnblockIp(matchedBlock.ipKey, adminActor);
                                    await addTicketReply({
                                      ticket: selectedTicket,
                                      senderRole: 'admin',
                                      senderName: adminName,
                                      text: `Tu IP (${matchedBlock.ipMask}) fue desbloqueada tras revisar tu ticket de asistencia.`,
                                    });
                                    showToast('success', `IP ${matchedBlock.ipMask} desbloqueada correctamente.`);
                                  } catch (err) {
                                    showToast('error', err instanceof Error ? err.message : 'No se pudo desbloquear la IP.');
                                  } finally {
                                    setBusyId(null);
                                  }
                                }}
                                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer disabled:opacity-50"
                              >
                                <LockOpen className="w-3.5 h-3.5" /> Desbloquear IP ahora
                              </button>
                            </div>
                          );
                        })()}

                        <div className="space-y-2 max-h-72 overflow-y-auto text-xs">
                          {ticketReplies.map((r) => (
                            <div
                              key={r.id}
                              className={`p-3 rounded-xl ${
                                r.senderRole === 'admin' ? 'bg-slate-950 text-white' : 'bg-slate-100 text-slate-900'
                              }`}
                            >
                              <p className="text-[10px] font-bold opacity-75">{r.senderName}</p>
                              <p className="mt-0.5">{r.text}</p>
                              {r.attachmentUrl && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPreviewMedia({
                                      url: r.attachmentUrl || '',
                                      title: r.attachmentName || 'Adjunto de ticket',
                                    })
                                  }
                                  className="underline text-amber-400 text-[11px] cursor-pointer"
                                >
                                  Ver adjunto
                                </button>
                              )}
                            </div>
                          ))}
                        </div>

                        <form
                          onSubmit={async (e) => {
                            e.preventDefault();
                            if (!ticketReplyText.trim() && !ticketReplyFile) return;
                            try {
                              await addTicketReply({
                                ticket: selectedTicket,
                                senderRole: 'admin',
                                senderName: adminName,
                                text: ticketReplyText,
                                attachmentFile: ticketReplyFile,
                              });
                              setTicketReplyText('');
                              setTicketReplyFile(null);
                            } catch (err) {
                              showToast('error', err instanceof Error ? err.message : 'No se pudo responder el ticket.');
                            }
                          }}
                          className="flex items-center gap-2 pt-2 border-t border-slate-100"
                        >
                          <input
                            type="file"
                            onChange={(e) => setTicketReplyFile(e.target.files?.[0] || null)}
                            className="text-[11px] max-w-[160px]"
                          />
                          <input
                            type="text"
                            value={ticketReplyText}
                            onChange={(e) => setTicketReplyText(e.target.value)}
                            placeholder="Responder ticket..."
                            className="flex-1 px-3 py-2 text-xs border border-slate-300 rounded-xl"
                          />
                          <button type="submit" className="px-4 py-2 aev-btn-primary text-xs">
                            Responder
                          </button>
                        </form>
                      </>
                    )}
                  </div>
                </div>
              )}
            </section>
          )}

          {/* 12b. ANTIFRAUDE E IPS BLOQUEADAS */}
          {section === 'antifraude' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 tabular-nums">
                <div className="aev-card p-5">
                  <p className="text-xs font-bold text-slate-500">Alertas antifraude pendientes</p>
                  <p className="text-3xl font-extrabold text-rose-700 mt-1">{unresolvedAlertsCount}</p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    PIN fallido (3+ intentos) o comprobantes rechazados repetidos
                  </p>
                </div>
                <div className="aev-card p-5">
                  <p className="text-xs font-bold text-slate-500">IPs bloqueadas activas</p>
                  <p className="text-3xl font-extrabold text-slate-950 mt-1">{activeBlockedIpsCount}</p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Los usuarios bloqueados solo ven el formulario de ticket para apelar si fue un error.
                  </p>
                </div>
              </div>

              {/* Bloqueo manual por IP */}
              <section className="aev-card p-6 space-y-4">
                <div className="flex items-center gap-2">
                  <Globe className="w-4 h-4 text-rose-700" />
                  <h2 className="font-display text-base font-extrabold text-slate-950">
                    Bloquear IP manualmente
                  </h2>
                </div>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setBusyId('manual_ip_block');
                    try {
                      await adminBlockIp({
                        ipOrKey: manualBlockIp,
                        reason: manualBlockReason,
                        admin: adminActor,
                      });
                      setManualBlockIp('');
                      setManualBlockReason('');
                      showToast('success', 'Dirección IP bloqueada correctamente.');
                    } catch (err) {
                      showToast('error', err instanceof Error ? err.message : 'No se pudo bloquear la IP.');
                    } finally {
                      setBusyId(null);
                    }
                  }}
                  className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end text-xs"
                >
                  <div>
                    <label className="block font-bold text-slate-800">IP o clave IP</label>
                    <input
                      type="text"
                      required
                      value={manualBlockIp}
                      onChange={(e) => setManualBlockIp(e.target.value)}
                      placeholder="Ej. 190.201.44.12 o ip_..."
                      className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-xl font-mono"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block font-bold text-slate-800">Motivo del bloqueo</label>
                    <input
                      type="text"
                      required
                      value={manualBlockReason}
                      onChange={(e) => setManualBlockReason(e.target.value)}
                      placeholder="Ej. Comprobantes falsos o intentos sospechosos"
                      className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-xl"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={busyId === 'manual_ip_block'}
                    className="px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Ban className="w-3.5 h-3.5" /> Bloquear IP
                  </button>
                </form>
              </section>

              {/* Alertas antifraude */}
              <section className="aev-card p-6 space-y-4">
                <h2 className="font-display text-lg font-extrabold text-slate-950">
                  Alertas antifraude ({antifraudAlerts.length})
                </h2>
                {antifraudAlerts.length === 0 ? (
                  <p className="text-xs text-slate-500 py-6 text-center">No hay alertas antifraude registradas.</p>
                ) : (
                  <div className="space-y-3">
                    {antifraudAlerts.map((al) => {
                      const alreadyBlocked = blockedIps.some((b) => b.active && b.ipKey === al.ipKey);
                      return (
                        <div
                          key={al.id}
                          className={`p-4 rounded-2xl border text-xs flex flex-col lg:flex-row lg:items-center justify-between gap-3 ${
                            al.resolved ? 'bg-slate-50 border-slate-200 opacity-80' : 'bg-rose-50/60 border-rose-200'
                          }`}
                        >
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="px-2 py-0.5 rounded-md bg-rose-600 text-white font-extrabold uppercase text-[10px]">
                                {al.type.replace(/_/g, ' ')}
                              </span>
                              <span className="font-extrabold text-sm text-slate-950">
                                {al.userName} ({al.userRole})
                              </span>
                              <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                                IP: {al.ipMask || al.ipKey || 'N/D'}
                              </span>
                              <span className="text-[11px] font-bold text-rose-800">
                                Intentos: {al.attempts}
                              </span>
                              {al.resolved && (
                                <span className="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-900 font-bold text-[10px]">
                                  Resuelta {al.resolvedByName ? `por ${al.resolvedByName}` : ''}
                                </span>
                              )}
                            </div>
                            <p className="text-slate-700">{al.details}</p>
                            <p className="text-[11px] text-slate-500">
                              {al.userEmail} · {al.createdAt ? new Date(al.createdAt).toLocaleString('es-VE') : ''}
                            </p>
                          </div>
                          <div className="flex flex-wrap gap-2 shrink-0">
                            {al.ipKey && al.ipKey !== 'unknown' && !alreadyBlocked && (
                              <button
                                type="button"
                                onClick={() =>
                                  setIpBlockModal({
                                    ipOrKey: al.ipKey,
                                    reason: al.details,
                                    targetUid: al.userUid,
                                    targetEmail: al.userEmail,
                                    targetName: al.userName,
                                  })
                                }
                                className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 text-amber-300 font-bold cursor-pointer"
                              >
                                <Ban className="w-3.5 h-3.5" /> Bloquear IP
                              </button>
                            )}
                            {alreadyBlocked && (
                              <span className="px-2.5 py-1.5 rounded-xl bg-rose-100 text-rose-900 font-bold">
                                IP ya bloqueada
                              </span>
                            )}
                            {!al.resolved && (
                              <button
                                type="button"
                                disabled={busyId === `res_alert_${al.id}`}
                                onClick={async () => {
                                  setBusyId(`res_alert_${al.id}`);
                                  try {
                                    await adminResolveAntifraudAlert(al.id, adminName);
                                    showToast('success', 'Alerta antifraude marcada como resuelta.');
                                  } catch (err) {
                                    showToast('error', err instanceof Error ? err.message : 'No se pudo marcar como resuelta.');
                                  } finally {
                                    setBusyId(null);
                                  }
                                }}
                                className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer"
                              >
                                Marcar resuelta
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* IPs bloqueadas */}
              <section className="aev-card p-6 space-y-4">
                <h2 className="font-display text-lg font-extrabold text-slate-950">
                  Historial y desbloqueo de IPs ({blockedIps.length})
                </h2>
                {blockedIps.length === 0 ? (
                  <p className="text-xs text-slate-500 py-6 text-center">No hay direcciones IP bloqueadas.</p>
                ) : (
                  <div className="space-y-3">
                    {blockedIps.map((bIp) => (
                      <div
                        key={bIp.id}
                        className="p-4 rounded-2xl border border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                      >
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-extrabold text-sm text-slate-950">{bIp.ipMask}</span>
                            <span className="font-mono text-[10px] text-slate-500">({bIp.ipKey})</span>
                            <span
                              className={`px-2 py-0.5 rounded-md font-bold text-[10px] ${
                                bIp.active ? 'bg-rose-100 text-rose-900' : 'bg-emerald-100 text-emerald-900'
                              }`}
                            >
                              {bIp.active ? 'Bloqueada' : 'Desbloqueada'}
                            </span>
                          </div>
                          {(bIp.targetName || bIp.targetEmail) && (
                            <p className="text-slate-700 font-semibold">
                              Usuario asociado: {bIp.targetName || 'N/D'} {bIp.targetEmail ? `(${bIp.targetEmail})` : ''}
                            </p>
                          )}
                          <p className="text-slate-700">Motivo: {bIp.reason}</p>
                          <p className="text-[11px] text-slate-500">
                            Bloqueado por {bIp.blockedByName || 'Admin'}
                            {!bIp.active && bIp.unblockedByName
                              ? ` · Desbloqueado por ${bIp.unblockedByName}`
                              : ''}
                          </p>
                        </div>
                        <div className="shrink-0">
                          {bIp.active ? (
                            <button
                              type="button"
                              disabled={busyId === `unblock_${bIp.ipKey}`}
                              onClick={async () => {
                                setBusyId(`unblock_${bIp.ipKey}`);
                                try {
                                  await adminUnblockIp(bIp.ipKey, adminActor);
                                  showToast('success', `IP ${bIp.ipMask} desbloqueada.`);
                                } catch (err) {
                                  showToast('error', err instanceof Error ? err.message : 'No se pudo desbloquear la IP.');
                                } finally {
                                  setBusyId(null);
                                }
                              }}
                              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer disabled:opacity-50"
                            >
                              <LockOpen className="w-3.5 h-3.5" /> Desbloquear IP
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                setIpBlockModal({
                                  ipOrKey: bIp.ipKey,
                                  reason: bIp.reason,
                                  targetUid: bIp.targetUid,
                                  targetEmail: bIp.targetEmail,
                                  targetName: bIp.targetName,
                                })
                              }
                              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-amber-300 font-bold cursor-pointer"
                            >
                              <Lock className="w-3.5 h-3.5" /> Volver a bloquear
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* 13. CONSULTAS DE "¿NECESITAS AYUDA?" */}
          {section === 'ia_logs' && (
            <div className="space-y-4">
              <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-950 flex items-start gap-2.5">
                <ShieldCheck className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">Alcance limitado de la IA</p>
                  <p className="mt-0.5">
                    El asistente IA solo ayuda a responder dudas en el widget &laquo;¿Necesitas ayuda?&raquo;. No verifica identidades, cédulas, RIF ni recaudos; toda validación sensible la realizan exclusivamente los administradores humanos en la sección Verificaciones.
                  </p>
                </div>
              </div>

              <section className="aev-card p-5 space-y-4">
                <h2 className="font-display text-base font-extrabold text-slate-950">
                  Consultas hechas en ¿Necesitas ayuda? ({aiQuestions.length})
                </h2>
                <div className="space-y-3 max-h-[600px] overflow-y-auto text-xs">
                  {aiQuestions.map((qItem) => (
                    <div key={qItem.id} className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
                      <div className="flex justify-between">
                        <span className="font-bold text-slate-950">
                          {qItem.displayName} ({qItem.userRole})
                        </span>
                        <span className="text-[10px] text-slate-500">
                          {new Date(qItem.createdAt).toLocaleString('es-VE')}
                        </span>
                      </div>
                      <p className="font-semibold text-slate-800">Pregunta: {qItem.question}</p>
                      <p className="text-slate-600 bg-white p-2 rounded-xl border border-slate-200">
                        IA: {qItem.aiReply}
                      </p>
                      {qItem.adminReply ? (
                        <p className="text-emerald-800 font-semibold">
                          Admin ({qItem.adminName}): {qItem.adminReply}
                        </p>
                      ) : (
                        <div className="flex gap-2">
                          <input
                            type="text"
                            value={aiQuestionReplies[qItem.id] || ''}
                            onChange={(e) => setAiQuestionReplies((p) => ({ ...p, [qItem.id]: e.target.value }))}
                            placeholder="Intervenir como admin..."
                            className="flex-1 px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg"
                          />
                          <button
                            type="button"
                            disabled={busyId === qItem.id}
                            onClick={async () => {
                              const txt = (aiQuestionReplies[qItem.id] || '').trim();
                              if (!txt) return;
                              setBusyId(qItem.id);
                              try {
                                await replyToAiQuestionAsAdmin(qItem.id, adminName, txt);
                                setAiQuestionReplies((p) => ({ ...p, [qItem.id]: '' }));
                                showToast('success', 'Respuesta administrativa guardada.');
                              } catch (err) {
                                showToast('error', err instanceof Error ? err.message : 'No se pudo enviar la respuesta.');
                              } finally {
                                setBusyId(null);
                              }
                            }}
                            className="px-3 py-1.5 aev-btn-dark"
                          >
                            Enviar
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            </div>
          )}

          {/* 14. IA LOCAL (CONSOLA DIRECTA CON CAMPO DE TEXTO) */}
          {section === 'ia_local' && <LocalAiConsolePanel onNotify={showToast} />}

          {/* 15. GENERADOR VISUAL DE TRÁILER */}
          {section === 'trailer' && <AdminTrailerGeneratorPanel products={products.filter((product) => product.available && product.adminApproved === true && !product.moderatedBlocked).slice(0, 24)} categories={categories.filter((category) => category.active).slice(0, 12)} stores={merchants.filter((merchant) => merchant.verified && !merchant.suspended).slice(0, 8).map((merchant) => ({ id: merchant.id, storeName: merchant.storeName, logoUrl: merchant.logoUrl, description: merchant.description }))} />}

          {/* 16. NOTIFICACIONES Y BANNER GLOBAL */}
          {section === 'notificaciones' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
              <section className="aev-card p-6 space-y-4">
                <h2 className="font-display text-lg font-extrabold text-slate-950">Enviar notificaciones</h2>
                <form onSubmit={handleSendBroadcast} className="space-y-3 text-xs">
                  <div>
                    <label className="block font-bold text-slate-800">Destinatario</label>
                    <select
                      value={notifAudience}
                      onChange={(e) => setNotifAudience(e.target.value as typeof notifAudience)}
                      className="mt-1 w-full px-3 py-2.5 bg-white border border-slate-300 rounded-xl"
                    >
                      <option value="all_buyers">Todos los compradores ({buyers.length})</option>
                      <option value="all_merchants">Todos los comercios ({merchants.length})</option>
                      <option value="uid">Usuario específico (UID)</option>
                    </select>
                  </div>
                  {notifAudience === 'uid' && (
                    <input
                      type="text"
                      required
                      value={notifTargetUid}
                      onChange={(e) => setNotifTargetUid(e.target.value)}
                      placeholder="UID de Firebase Auth del destinatario"
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono"
                    />
                  )}
                  <input
                    type="text"
                    required
                    value={notifTitle}
                    onChange={(e) => setNotifTitle(e.target.value)}
                    placeholder="Título del aviso"
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                  />
                  <textarea
                    rows={3}
                    required
                    value={notifBody}
                    onChange={(e) => setNotifBody(e.target.value)}
                    placeholder="Mensaje..."
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                  />
                  <button type="submit" disabled={busyId === 'notif'} className="px-5 py-2.5 aev-btn-primary">
                    Enviar notificación ahora
                  </button>
                </form>
              </section>

              <section className="aev-card p-6 space-y-4">
                <div className="flex items-center gap-2">
                  <Megaphone className="w-5 h-5 text-amber-600" />
                  <div>
                    <h2 className="font-display text-lg font-extrabold text-slate-950">
                      Banner de aviso global (en tiempo real)
                    </h2>
                    <p className="text-xs text-slate-500">
                      Se muestra automáticamente en la parte superior a todos los usuarios conectados.
                    </p>
                  </div>
                </div>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setBusyId('global_banner');
                    try {
                      await adminSaveGlobalBanner(
                        {
                          active: globalBannerActive,
                          level: globalBannerLevel,
                          title: globalBannerTitle,
                          message: globalBannerMsg,
                        },
                        adminActor
                      );
                      showToast(
                        'success',
                        globalBannerActive ? 'Banner global activado y publicado.' : 'Banner global desactivado.'
                      );
                    } catch (err) {
                      showToast('error', err instanceof Error ? err.message : 'No se pudo guardar el banner global.');
                    } finally {
                      setBusyId(null);
                    }
                  }}
                  className="space-y-3 text-xs"
                >
                  <label className="flex items-center gap-2.5 p-3 rounded-xl bg-slate-50 border border-slate-200 font-bold text-slate-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={globalBannerActive}
                      onChange={(e) => setGlobalBannerActive(e.target.checked)}
                      className="w-4 h-4 accent-amber-500"
                    />
                    Mostrar banner global activo en toda la app
                  </label>
                  <div>
                    <label className="block font-bold text-slate-800">Nivel de prioridad</label>
                    <select
                      value={globalBannerLevel}
                      onChange={(e) => setGlobalBannerLevel(e.target.value as 'info' | 'warning' | 'urgent')}
                      className="mt-1 w-full px-3 py-2.5 bg-white border border-slate-300 rounded-xl"
                    >
                      <option value="info">Informativo (azul · descartable)</option>
                      <option value="warning">Preventivo (ámbar · fijo)</option>
                      <option value="urgent">Urgente (rojo · fijo)</option>
                    </select>
                  </div>
                  <input
                    type="text"
                    required={globalBannerActive}
                    value={globalBannerTitle}
                    onChange={(e) => setGlobalBannerTitle(e.target.value)}
                    placeholder="Título corto (Ej. Mantenimiento bancario o Promo nacional)"
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                  />
                  <textarea
                    rows={3}
                    required={globalBannerActive}
                    value={globalBannerMsg}
                    onChange={(e) => setGlobalBannerMsg(e.target.value)}
                    placeholder="Mensaje completo para compradores y vendedores..."
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                  />
                  <button type="submit" disabled={busyId === 'global_banner'} className="px-5 py-2.5 aev-btn-dark">
                    {busyId === 'global_banner' ? 'Guardando...' : 'Guardar banner global'}
                  </button>
                </form>
              </section>
            </div>
          )}

          {/* 16. PIN (RECUPERACIÓN DE PIN Y CÓDIGOS OCULTOS DE 4 DÍGITOS) */}
          {section === 'pin' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              {/* Lista de solicitudes de recuperación PIN */}
              <section className="aev-card p-5 lg:col-span-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="font-display text-base font-extrabold text-slate-950">
                      PIN · Solicitudes de recuperación ({pinRecoveries.length})
                    </h2>
                    <p className="text-[11px] text-slate-500">
                      Chatea con el usuario y asigna dos códigos ocultos de 4 dígitos para Numero (WhatsApp) y Correo.
                    </p>
                  </div>
                </div>

                {pinRecoveries.length === 0 ? (
                  <div className="p-6 rounded-2xl bg-slate-50 border border-slate-200 text-center text-xs text-slate-500">
                    No hay solicitudes de recuperación de PIN por el momento.
                  </div>
                ) : (
                  <div className="space-y-2 max-h-[600px] overflow-y-auto pr-1">
                    {pinRecoveries.map((reqItem) => {
                      const active = reqItem.id === selectedPinReqId;
                      const closed =
                        reqItem.status === 'verificado_cerrado' ||
                        reqItem.status === 'cerrado_admin';
                      return (
                        <button
                          key={reqItem.id}
                          type="button"
                          onClick={() => {
                            setSelectedPinReqId(reqItem.id);
                            setPinNumeroCode('');
                            setPinCorreoCode('');
                          }}
                          className={`w-full text-left p-3.5 rounded-2xl border transition-colors cursor-pointer space-y-1.5 ${
                            active
                              ? 'bg-slate-950 border-slate-950 text-white'
                              : 'bg-slate-50 hover:bg-amber-50/70 border-slate-200 text-slate-900'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-xs truncate">
                              {reqItem.ownerName} ({reqItem.ownerRole})
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold shrink-0 ${
                                reqItem.status === 'verificado_cerrado'
                                  ? 'bg-emerald-500/20 text-emerald-700'
                                  : reqItem.status === 'codigos_enviados'
                                    ? 'bg-amber-400 text-slate-950'
                                    : closed
                                      ? 'bg-slate-300 text-slate-800'
                                      : 'bg-rose-500 text-white'
                              }`}
                            >
                              {reqItem.status === 'verificado_cerrado'
                                ? 'Verificado · Cerrado'
                                : reqItem.status === 'codigos_enviados'
                                  ? 'Códigos enviados'
                                  : reqItem.status === 'cerrado_admin'
                                    ? 'Cerrado'
                                    : reqItem.status === 'en_chat'
                                      ? 'En chat'
                                      : 'Pendiente'}
                            </span>
                          </div>
                          <p
                            className={`text-[11px] truncate ${
                              active ? 'text-amber-300' : 'text-slate-600'
                            }`}
                          >
                            Correo: {reqItem.ownerEmail}
                          </p>
                          <p
                            className={`text-[11px] truncate ${
                              active ? 'text-slate-300' : 'text-slate-600'
                            }`}
                          >
                            WhatsApp: {reqItem.ownerPhone || 'Sin teléfono registrado'}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Detalle, chat en vivo y campos ocultos Numero / Correo */}
              <section className="aev-card p-5 lg:col-span-7 space-y-4">
                {!selectedPinReq ? (
                  <div className="py-16 text-center text-xs text-slate-500 space-y-2">
                    <KeyRound className="w-8 h-8 text-amber-500 mx-auto" />
                    <p className="font-bold text-slate-700">
                      Selecciona una solicitud de recuperación PIN a la izquierda
                    </p>
                    <p>
                      Podrás conversar en tiempo real con el usuario e introducir los códigos ocultos de 4 dígitos.
                    </p>
                  </div>
                ) : (
                  <>
                    <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1 text-xs">
                        <h3 className="font-display text-sm font-extrabold text-slate-950">
                          {selectedPinReq.ownerName} · {selectedPinReq.ownerRole}
                        </h3>
                        <p className="text-slate-700">
                          <span className="font-bold">Correo electrónico:</span>{' '}
                          <span className="font-mono">{selectedPinReq.ownerEmail}</span>
                        </p>
                        <p className="text-slate-700 inline-flex items-center gap-1.5">
                          <Phone className="w-3.5 h-3.5 text-emerald-600" />
                          <span className="font-bold">Número WhatsApp:</span>{' '}
                          <span className="font-mono">
                            {selectedPinReq.ownerPhone || 'No disponible (pídelo por chat)'}
                          </span>
                        </p>
                      </div>
                      {selectedPinReq.status !== 'verificado_cerrado' &&
                        selectedPinReq.status !== 'cerrado_admin' && (
                          <button
                            type="button"
                            disabled={busyId === `close_${selectedPinReq.id}`}
                            onClick={async () => {
                              setBusyId(`close_${selectedPinReq.id}`);
                              try {
                                await adminClosePinRecoveryRequest(
                                  selectedPinReq.id,
                                  selectedPinReq.ownerUid,
                                  adminName
                                );
                                showToast('success', 'Solicitud PIN cerrada.');
                              } catch (err) {
                                showToast(
                                  'error',
                                  err instanceof Error ? err.message : 'No se pudo cerrar la solicitud.'
                                );
                              } finally {
                                setBusyId(null);
                              }
                            }}
                            className="px-3 py-1.5 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-800 text-xs font-bold cursor-pointer"
                          >
                            Cerrar chat
                          </button>
                        )}
                    </div>

                    {/* Chat en vivo Admin <-> Usuario */}
                    <div className="border border-slate-200 rounded-2xl overflow-hidden bg-slate-50">
                      <div
                        ref={pinChatScrollRef}
                        className="h-56 overflow-y-auto p-3.5 space-y-2.5 text-xs"
                      >
                        {pinMessages.length === 0 ? (
                          <p className="text-center text-slate-400 py-8">Sin mensajes aún.</p>
                        ) : (
                          pinMessages.map((msg) => (
                            <div
                              key={msg.id}
                              className={`p-2.5 rounded-xl max-w-[88%] ${
                                msg.senderRole === 'system'
                                  ? 'bg-amber-50 border border-amber-200 text-slate-800 mx-auto max-w-full text-center'
                                  : msg.senderRole === 'admin'
                                    ? 'bg-slate-950 text-white ml-auto'
                                    : 'bg-white border border-slate-200 text-slate-900 mr-auto'
                              }`}
                            >
                              <p className="text-[10px] font-bold opacity-75">{msg.senderName}</p>
                              <p className="mt-0.5 whitespace-pre-wrap">{msg.text}</p>
                            </div>
                          ))
                        )}
                      </div>

                      {selectedPinReq.status !== 'verificado_cerrado' &&
                        selectedPinReq.status !== 'cerrado_admin' && (
                          <form
                            onSubmit={async (e) => {
                              e.preventDefault();
                              if (!pinAdminReply.trim()) return;
                              setBusyId(`msg_${selectedPinReq.id}`);
                              try {
                                await sendPinRecoveryMessage({
                                  requestId: selectedPinReq.id,
                                  ownerUid: selectedPinReq.ownerUid,
                                  senderRole: 'admin',
                                  senderName: adminName,
                                  text: pinAdminReply,
                                  currentStatus: selectedPinReq.status,
                                });
                                setPinAdminReply('');
                              } catch (err) {
                                showToast(
                                  'error',
                                  err instanceof Error ? err.message : 'No se pudo enviar el mensaje.'
                                );
                              } finally {
                                setBusyId(null);
                              }
                            }}
                            className="p-2.5 bg-white border-t border-slate-200 flex gap-2"
                          >
                            <input
                              type="text"
                              value={pinAdminReply}
                              onChange={(e) => setPinAdminReply(e.target.value)}
                              placeholder="Escribir al usuario en el chat de recuperación PIN..."
                              className="flex-1 px-3 py-2 text-xs border border-slate-300 rounded-xl"
                            />
                            <button
                              type="submit"
                              disabled={busyId === `msg_${selectedPinReq.id}` || !pinAdminReply.trim()}
                              className="px-3.5 py-2 aev-btn-dark text-xs inline-flex items-center gap-1.5 disabled:opacity-50"
                            >
                              <Send className="w-3.5 h-3.5" />
                              Enviar
                            </button>
                          </form>
                        )}
                    </div>

                    {/* Campos ocultos de 4 dígitos para Numero y Correo */}
                    {selectedPinReq.status === 'verificado_cerrado' ? (
                      <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-900 flex items-center gap-2">
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                        <span>
                          El usuario validó ambos códigos de 4 dígitos (Número y Correo); el chat se cerró automáticamente y ya puede establecer su nuevo PIN.
                        </span>
                      </div>
                    ) : selectedPinReq.status === 'cerrado_admin' ? (
                      <div className="p-4 rounded-2xl bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-700">
                        Solicitud cerrada manualmente por Administración.
                      </div>
                    ) : (
                      <form
                        onSubmit={async (e) => {
                          e.preventDefault();
                          setBusyId(`codes_${selectedPinReq.id}`);
                          try {
                            await adminSetPinRecoveryCodes({
                              requestId: selectedPinReq.id,
                              ownerUid: selectedPinReq.ownerUid,
                              adminName,
                              numeroCode: pinNumeroCode,
                              correoCode: pinCorreoCode,
                            });
                            setPinNumeroCode('');
                            setPinCorreoCode('');
                            showToast(
                              'success',
                              'Códigos de 4 dígitos guardados (ocultos) y enviados al usuario.'
                            );
                          } catch (err) {
                            showToast(
                              'error',
                              err instanceof Error
                                ? err.message
                                : 'No se pudieron guardar los códigos de recuperación.'
                            );
                          } finally {
                            setBusyId(null);
                          }
                        }}
                        className="p-4 rounded-2xl bg-amber-50/70 border border-amber-200 space-y-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <h4 className="font-display text-xs font-extrabold text-slate-950 uppercase tracking-wider">
                              Códigos ocultos de verificación (4 números aleatorios)
                            </h4>
                            <p className="text-[11px] text-slate-600 mt-0.5">
                              Ingresa 4 números en cada campo oculto. Envía esos mismos códigos al usuario por WhatsApp y Correo electrónico.
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setShowHiddenPinCodes((v) => !v)}
                            className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-700 hover:text-slate-950 cursor-pointer shrink-0"
                          >
                            {showHiddenPinCodes ? (
                              <>
                                <EyeOff className="w-3.5 h-3.5" />
                                Ocultar
                              </>
                            ) : (
                              <>
                                <Eye className="w-3.5 h-3.5" />
                                Ver
                              </>
                            )}
                          </button>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label
                              htmlFor="admin-pin-numero"
                              className="block text-xs font-extrabold text-slate-800"
                            >
                              Numero (campo oculto · 4 dígitos)
                            </label>
                            <input
                              id="admin-pin-numero"
                              type={showHiddenPinCodes ? 'text' : 'password'}
                              inputMode="numeric"
                              maxLength={4}
                              required
                              autoComplete="off"
                              value={pinNumeroCode}
                              onChange={(e) =>
                                setPinNumeroCode(e.target.value.replace(/\D/g, '').slice(0, 4))
                              }
                              placeholder="••••"
                              className="mt-1 w-full px-3.5 py-2.5 text-center font-mono text-lg font-extrabold tracking-[0.4em] bg-white border border-slate-300 rounded-xl"
                            />
                          </div>
                          <div>
                            <label
                              htmlFor="admin-pin-correo"
                              className="block text-xs font-extrabold text-slate-800"
                            >
                              Correo (campo oculto · 4 dígitos)
                            </label>
                            <input
                              id="admin-pin-correo"
                              type={showHiddenPinCodes ? 'text' : 'password'}
                              inputMode="numeric"
                              maxLength={4}
                              required
                              autoComplete="off"
                              value={pinCorreoCode}
                              onChange={(e) =>
                                setPinCorreoCode(e.target.value.replace(/\D/g, '').slice(0, 4))
                              }
                              placeholder="••••"
                              className="mt-1 w-full px-3.5 py-2.5 text-center font-mono text-lg font-extrabold tracking-[0.4em] bg-white border border-slate-300 rounded-xl"
                            />
                          </div>
                        </div>

                        <button
                          type="submit"
                          disabled={
                            busyId === `codes_${selectedPinReq.id}` ||
                            pinNumeroCode.length !== 4 ||
                            pinCorreoCode.length !== 4
                          }
                          className="w-full py-2.5 rounded-xl aev-btn-dark text-xs font-extrabold inline-flex items-center justify-center gap-2 disabled:opacity-50"
                        >
                          {busyId === `codes_${selectedPinReq.id}` && (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          )}
                          {selectedPinReq.codesConfigured
                            ? 'Actualizar códigos ocultos Numero y Correo'
                            : 'Guardar códigos ocultos (Numero y Correo)'}
                        </button>
                      </form>
                    )}
                  </>
                )}
              </section>
            </div>
          )}

          {/* 16b. GESTIÓN FISCAL Y SENIAT */}
          {section === 'fiscal' && (
            <AdminFiscalPanel
              merchants={merchants}
              apiBaseUrl={
                typeof window !== 'undefined' &&
                window.location.hostname.endsWith('github.io')
                  ? 'https://alexpressve-backend.onrender.com'
                  : ''
              }
            />
          )}

          {/* 16c. RIF DE PLATAFORMA Y VERSIONADO LEGAL */}
          {section === 'rif_plataforma' && (
            <AdminPlatformRifPanel adminRole={adminRole} onNotify={showToast} />
          )}

          {/* 16d. LIMPIEZA AUTOMÁTICA CONFIGURABLE */}
          {section === 'limpieza_auto' && (
            <AdminAutoCleanupPanel adminRole={adminRole} onNotify={showToast} />
          )}

          {/* 17. CONFIGURACIÓN, TASA BCV, ROLES ADMIN, AUDITORÍA Y ARCHIVO LEGAL */}
          {section === 'configuracion' && (
            <div className="space-y-6">
              <ApiKeysSettingsPanel onNotify={showToast} />
              <PaymentSettingsPanel />

              {/* Tasa de cambio manual o automática */}
              <section className="aev-card p-6 space-y-4">
                <h3 className="font-display text-lg font-extrabold text-slate-950">
                  Configuración de tasa USD / VES
                </h3>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    try {
                      await adminSaveExchangeRateConfig({
                        mode: rateMode,
                        manualRate: Number(manualRateInput),
                        sourceLabel: rateSourceLabel,
                      });
                      await onRefreshRate();
                      showToast('success', 'Configuración de tasa guardada.');
                    } catch (err) {
                      showToast('error', err instanceof Error ? err.message : 'No se pudo guardar la tasa.');
                    }
                  }}
                  className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end text-xs"
                >
                  <div>
                    <label className="block font-bold text-slate-800">Modo</label>
                    <select
                      value={rateMode}
                      onChange={(e) => setRateMode(e.target.value as 'bcv_auto' | 'manual_admin')}
                      className="mt-1 w-full px-3 py-2 bg-white border border-slate-300 rounded-xl"
                    >
                      <option value="bcv_auto">BCV Automático</option>
                      <option value="manual_admin">Tasa Manual Admin</option>
                    </select>
                  </div>
                  <div>
                    <label className="block font-bold text-slate-800">Tasa manual (VES/USD)</label>
                    <input
                      type="number"
                      step="0.01"
                      value={manualRateInput}
                      onChange={(e) => setManualRateInput(e.target.value)}
                      placeholder={String(exchangeRate?.rate || '')}
                      className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-xl tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-800">Etiqueta fuente</label>
                    <input
                      type="text"
                      value={rateSourceLabel}
                      onChange={(e) => setRateSourceLabel(e.target.value)}
                      className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-xl"
                    />
                  </div>
                  <button type="submit" className="px-4 py-2 aev-btn-primary">
                    Guardar tasa
                  </button>
                </form>
              </section>

              {/* Gestión de Roles Admin */}
              <section className="aev-card p-6 space-y-4">
                <h3 className="font-display text-lg font-extrabold text-slate-950">
                  Administradores y Super Administradores
                </h3>
                {(() => {
                  const myDevices =
                    primaryDeviceLock?.devices && primaryDeviceLock.devices.length > 0
                      ? primaryDeviceLock.devices
                      : deviceLockInfo?.devices || [];
                  const myRevoked =
                    primaryDeviceLock?.revokedDevices && primaryDeviceLock.revokedDevices.length > 0
                      ? primaryDeviceLock.revokedDevices
                      : deviceLockInfo?.revokedDevices || [];
                  const maxDev = primaryDeviceLock?.maxDevices || deviceLockInfo?.maxDevices || 7;
                  return (
                    <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="font-bold text-emerald-950">
                          Tus dispositivos autorizados para la consola ({myDevices.length}/{maxDev}) · colección{' '}
                          <span className="font-mono">administradores</span>
                        </p>
                        <span className="font-mono text-[11px] font-bold text-emerald-800">
                          Máx. {maxDev} por administrador
                        </span>
                      </div>
                      {myDevices.length === 0 ? (
                        <p className="text-[11px] text-emerald-900">
                          Este dispositivo quedará registrado automáticamente al iniciar sesión.
                        </p>
                      ) : (
                        <div className="space-y-1.5">
                          {myDevices.map((dev, idx) => {
                            const isCurrent = dev.id === currentDeviceId;
                            return (
                              <div
                                key={dev.id}
                                className="flex flex-wrap items-center justify-between gap-2 p-2 rounded-xl bg-white border border-emerald-200/80"
                              >
                                <div className="min-w-0">
                                  <p className="font-bold text-slate-900 flex flex-wrap items-center gap-1.5">
                                    <span>
                                      #{idx + 1} · {dev.name}
                                    </span>
                                    {isCurrent && (
                                      <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-900 text-[10px] font-bold">
                                        Equipo actual
                                      </span>
                                    )}
                                    {dev.status && (
                                      <span
                                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                          dev.status === 'activo'
                                            ? 'bg-sky-50 text-sky-800 border border-sky-200'
                                            : 'bg-amber-50 text-amber-800 border border-amber-200'
                                        }`}
                                      >
                                        {dev.status}
                                      </span>
                                    )}
                                  </p>
                                  <p className="font-mono text-[11px] text-slate-600">
                                    IP: {dev.lastAccessIp || dev.ip} · Vinculado:{' '}
                                    {dev.boundAt ? new Date(dev.boundAt).toLocaleString('es-VE') : '—'}
                                    {dev.lastPingAt
                                      ? ` · Últ. actividad: ${new Date(dev.lastPingAt).toLocaleDateString('es-VE')}`
                                      : ''}
                                  </p>
                                </div>
                                {!isCurrent && myDevices.length > 1 && (
                                  <button
                                    type="button"
                                    disabled={busyId === `dev-${dev.id}`}
                                    onClick={async () => {
                                      setBusyId(`dev-${dev.id}`);
                                      try {
                                        await revokeAdminAuthorizedDevice({
                                          targetAdminUid: adminUid,
                                          targetDeviceId: dev.id,
                                        });
                                        showToast('success', `Dispositivo ${dev.name} desvinculado.`);
                                      } catch (err) {
                                        showToast(
                                          'error',
                                          err instanceof Error ? err.message : 'No se pudo desvincular el dispositivo.'
                                        );
                                      } finally {
                                        setBusyId(null);
                                      }
                                    }}
                                    className="px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 font-bold text-[11px] cursor-pointer disabled:opacity-50"
                                  >
                                    Desvincular
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                      {myRevoked.length > 0 && (
                        <div className="pt-2 border-t border-emerald-200/80 space-y-1">
                          <p className="font-bold text-[11px] text-slate-800">
                            Dispositivos revocados recientes ({myRevoked.length})
                          </p>
                          <div className="space-y-1">
                            {myRevoked.slice(0, 5).map((rev) => (
                              <p
                                key={rev.id}
                                className="font-mono text-[10px] text-slate-600 bg-white/80 px-2 py-1 rounded-lg border border-slate-200"
                              >
                                {rev.name} · Revocado{' '}
                                {rev.revokedAt
                                  ? new Date(rev.revokedAt).toLocaleString('es-VE')
                                  : '—'}{' '}
                                {rev.revokedByEmail ? `por ${rev.revokedByEmail}` : ''}
                              </p>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}
                {adminRole === 'super_admin' && (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      try {
                        await adminSaveAdminRole({
                          uid: newAdminUid,
                          email: newAdminEmail,
                          name: newAdminName,
                          role: 'admin',
                          active: true,
                        });
                        setNewAdminEmail('');
                        setNewAdminName('');
                        showToast('success', 'Rol de administrador asignado.');
                      } catch (err) {
                        showToast('error', err instanceof Error ? err.message : 'No se pudo asignar el rol.');
                      }
                    }}
                    className="grid grid-cols-1 sm:grid-cols-5 gap-2.5 items-end text-xs p-3 rounded-xl bg-slate-50 border border-slate-200"
                  >
                    <input
                      type="text"
                      required
                      value={newAdminUid}
                      onChange={(e) => setNewAdminUid(e.target.value)}
                      placeholder="UID Firebase"
                      className="px-2.5 py-2 bg-white border border-slate-300 rounded-lg font-mono"
                    />
                    <input
                      type="email"
                      required
                      value={newAdminEmail}
                      onChange={(e) => setNewAdminEmail(e.target.value)}
                      placeholder="Correo"
                      className="px-2.5 py-2 bg-white border border-slate-300 rounded-lg"
                    />
                    <input
                      type="text"
                      required
                      value={newAdminName}
                      onChange={(e) => setNewAdminName(e.target.value)}
                      placeholder="Nombre"
                      className="px-2.5 py-2 bg-white border border-slate-300 rounded-lg"
                    />
                    <div className="px-2.5 py-2 bg-slate-100 border border-slate-200 rounded-lg text-slate-600">
                      Rol asignado: admin
                    </div>
                    <button type="submit" className="px-3 py-2 aev-btn-dark">
                      Guardar rol
                    </button>
                  </form>
                )}

                <div className="space-y-2 text-xs">
                  {adminsList.map((a) => {
                    const deviceRec = allAdminDeviceRecords.find((r) => r.adminUid === a.uid || r.id === a.uid);
                    const devices =
                      deviceRec?.devices && deviceRec.devices.length > 0
                        ? deviceRec.devices
                        : a.authorizedDevices || [];
                    const maxDev = deviceRec?.maxDevices || deviceLockInfo?.maxDevices || 7;
                    return (
                      <div key={a.email} className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <p className="font-bold text-slate-950">
                              {a.name} · <span className="font-mono">{a.role}</span>
                            </p>
                            <p className="text-slate-500">{a.email} · UID: {a.uid || '—'}</p>
                            {devices.length > 0 ? (
                              <p className="text-[11px] font-mono text-emerald-800 mt-0.5">
                                Dispositivos autorizados: {devices.length}/{maxDev}
                              </p>
                            ) : (
                              <p className="text-[11px] text-amber-700 mt-0.5">
                                Pendiente de vincular dispositivos al entrar a la consola (máx. {maxDev}).
                              </p>
                            )}
                          </div>
                          {adminRole === 'super_admin' && a.email !== adminEmail.trim().toLowerCase() && (
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await adminRemoveAdminRole(a.email);
                                  showToast('success', `Rol revocado para ${a.name}.`);
                                } catch (err) {
                                  showToast('error', err instanceof Error ? err.message : 'No se pudo revocar el rol.');
                                }
                              }}
                              className="text-red-600 font-bold hover:underline cursor-pointer"
                            >
                              Revocar
                            </button>
                          )}
                        </div>
                        {devices.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {devices.map((d) => (
                              <span
                                key={d.id}
                                className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-white border border-slate-200 font-mono text-[10px] text-slate-700"
                              >
                                <span>
                                  {d.name} ({d.lastAccessIp || d.ip})
                                  {d.status ? ` · ${d.status}` : ''}
                                </span>
                                {adminRole === 'super_admin' && devices.length > 1 && !(a.uid === adminUid && d.id === currentDeviceId) && (
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      try {
                                        await revokeAdminAuthorizedDevice({
                                          targetAdminUid: a.uid,
                                          targetDeviceId: d.id,
                                        });
                                        showToast('success', `Dispositivo ${d.name} desvinculado de ${a.name}.`);
                                      } catch (err) {
                                        showToast(
                                          'error',
                                          err instanceof Error ? err.message : 'No se pudo desvincular.'
                                        );
                                      }
                                    }}
                                    className="text-rose-600 font-bold hover:underline cursor-pointer"
                                  >
                                    ×
                                  </button>
                                )}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* Archivo Contable Inmutable (5+ años) y Auditoría */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <section className="aev-card p-5 space-y-3">
                  <div className="flex items-center gap-2">
                    <FileArchive className="w-4 h-4 text-amber-700" />
                    <h3 className="font-display text-base font-extrabold text-slate-950">
                      Archivo contable inmutable ({accountingRecords.length})
                    </h3>
                  </div>
                  <div className="space-y-2 max-h-64 overflow-y-auto text-xs">
                    {accountingRecords.map((r) => (
                      <div key={r.id} className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                        <p className="font-bold text-slate-950">{r.storeName} · Subpedido #{r.subOrderId.slice(0, 8)}</p>
                        <p className="font-mono text-slate-700 tabular-nums">
                          Prod: ${r.productsSubtotalUsd.toFixed(2)} | Com 20%: ${r.alExpressCommissionUsd.toFixed(2)} | Neto: ${r.storeNetProductsUsd.toFixed(2)}
                        </p>
                        <p className="text-[10px] text-slate-500">Retención legal hasta: {r.retainedUntil.slice(0, 10)}</p>
                      </div>
                    ))}
                  </div>
                </section>

                <section className="aev-card p-5 space-y-3">
                  <div className="flex items-center gap-2">
                    <ClipboardList className="w-4 h-4 text-slate-700" />
                    <h3 className="font-display text-base font-extrabold text-slate-950">
                      Registro de auditoría ({auditLogs.length})
                    </h3>
                  </div>
                  <div className="space-y-2 max-h-64 overflow-y-auto text-xs">
                    {auditLogs.slice(0, 50).map((log) => (
                      <div key={log.id} className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                        <p className="font-bold text-slate-950">
                          {log.action} · {log.actorName}
                        </p>
                        <p className="text-slate-600">{log.details}</p>
                        <p className="text-[10px] text-slate-400">{new Date(log.createdAt).toLocaleString('es-VE')}</p>
                      </div>
                    ))}
                  </div>
                </section>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Modal Suspender Comercio */}
      {banTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await adminSuspendMerchant(banTarget, banReason, banHours, adminName);
                showToast('success', `${banTarget.storeName} suspendida.`);
                setBanTarget(null);
              } catch (err) {
                showToast('error', err instanceof Error ? err.message : 'No se pudo suspender el comercio.');
              }
            }}
            className="w-full max-w-md aev-card p-6 space-y-3 text-xs"
          >
            <h3 className="font-display text-base font-extrabold text-slate-950">
              Suspender {banTarget.storeName}
            </h3>
            <select
              value={banHours}
              onChange={(e) => setBanHours(Number(e.target.value))}
              className="w-full px-3 py-2 border border-slate-300 rounded-xl"
            >
              <option value={24}>24 horas</option>
              <option value={72}>3 días</option>
              <option value={168}>7 días</option>
              <option value={720}>30 días</option>
            </select>
            <textarea
              required
              rows={2}
              value={banReason}
              onChange={(e) => setBanReason(e.target.value)}
              placeholder="Motivo de suspensión..."
              className="w-full px-3 py-2 border border-slate-300 rounded-xl"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setBanTarget(null)} className="px-3 py-2 rounded-xl bg-slate-100 font-bold cursor-pointer">
                Cancelar
              </button>
              <button type="submit" className="px-4 py-2 rounded-xl bg-red-600 text-white font-bold cursor-pointer">
                Suspender
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Aplicar Strike a Comercio */}
      {strikeTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                const res = await adminAddMerchantStrike(
                  strikeTarget,
                  strikeReason,
                  {
                    uid: adminUid,
                    name: adminName,
                  },
                  strikeExpireDays
                );
                showToast(
                  'success',
                  res.autoSuspended
                    ? `${strikeTarget.storeName} alcanzó 3/3 strikes y quedó suspendida.`
                    : `Strike aplicado a ${strikeTarget.storeName} (${res.nextStrikes}/3).`
                );
                setStrikeTarget(null);
                setStrikeReason('');
              } catch (err) {
                showToast('error', err instanceof Error ? err.message : 'No se pudo aplicar el strike.');
              }
            }}
            className="w-full max-w-md aev-card p-6 space-y-3 text-xs"
          >
            <h3 className="font-display text-base font-extrabold text-slate-950">
              Aplicar strike a {strikeTarget.storeName}
            </h3>
            <p className="text-slate-600">
              Strikes activos: <strong>{countActiveMerchantStrikes(strikeTarget.strikeHistory, strikeTarget.strikes ?? 0)}/3</strong>. Al llegar a 3 strikes activos, la cuenta se suspende automáticamente y deberá comunicarse por ticket con soporte humano.
            </p>
            <div>
              <label className="block font-bold text-slate-800 mb-1">Vigencia / vencimiento del strike</label>
              <select
                value={strikeExpireDays}
                onChange={(e) => setStrikeExpireDays(Number(e.target.value))}
                className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl"
              >
                <option value={30}>Expira en 30 días</option>
                <option value={60}>Expira en 60 días</option>
                <option value={90}>Expira en 90 días</option>
                <option value={0}>Permanente (sin vencimiento)</option>
              </select>
            </div>
            <textarea
              required
              rows={3}
              value={strikeReason}
              onChange={(e) => setStrikeReason(e.target.value)}
              placeholder="Motivo del strike visible para el comercio y soporte..."
              className="w-full px-3 py-2 border border-slate-300 rounded-xl"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setStrikeTarget(null)}
                className="px-3 py-2 rounded-xl bg-slate-100 font-bold cursor-pointer"
              >
                Cancelar
              </button>
              <button type="submit" className="px-4 py-2 rounded-xl bg-orange-600 text-white font-bold cursor-pointer">
                Aplicar strike ({Math.min(3, countActiveMerchantStrikes(strikeTarget.strikeHistory, strikeTarget.strikes ?? 0) + 1)}/3)
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Bloquear IP */}
      {ipBlockModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setBusyId('modal_ip_block');
              try {
                await adminBlockIp({
                  ipOrKey: ipBlockModal.ipOrKey,
                  reason: ipBlockModal.reason,
                  targetUid: ipBlockModal.targetUid,
                  targetEmail: ipBlockModal.targetEmail,
                  targetName: ipBlockModal.targetName,
                  admin: adminActor,
                });
                showToast('success', `IP bloqueada correctamente.`);
                setIpBlockModal(null);
              } catch (err) {
                showToast('error', err instanceof Error ? err.message : 'No se pudo bloquear la IP.');
              } finally {
                setBusyId(null);
              }
            }}
            className="w-full max-w-md aev-card p-6 space-y-3 text-xs"
          >
            <h3 className="font-display text-base font-extrabold text-slate-950">
              Bloquear IP {ipBlockModal.targetName ? `· ${ipBlockModal.targetName}` : ''}
            </h3>
            <p className="text-slate-600">
              Al bloquear esta IP, los usuarios desde esa conexión solo verán la pantalla de bloqueo con acceso a ticket de asistencia para solicitar desbloqueo.
            </p>
            <div>
              <label className="block font-bold text-slate-800 mb-1">Dirección IP o clave IP *</label>
              <input
                type="text"
                required
                value={ipBlockModal.ipOrKey}
                onChange={(e) => setIpBlockModal((prev) => (prev ? { ...prev, ipOrKey: e.target.value } : null))}
                placeholder="Ej. 190.201.44.12 o ip_190_201_44_12"
                className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-800 mb-1">Motivo del bloqueo *</label>
              <textarea
                required
                rows={3}
                value={ipBlockModal.reason}
                onChange={(e) => setIpBlockModal((prev) => (prev ? { ...prev, reason: e.target.value } : null))}
                placeholder="Describe el motivo del bloqueo IP..."
                className="w-full px-3 py-2 border border-slate-300 rounded-xl"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setIpBlockModal(null)}
                className="px-3 py-2 rounded-xl bg-slate-100 font-bold cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={busyId === 'modal_ip_block'}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold cursor-pointer disabled:opacity-50"
              >
                Confirmar bloqueo IP
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Suspender Comprador */}
      {buyerBanTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await adminSuspendBuyer(buyerBanTarget.id, buyerBanReason, adminName);
                showToast('success', `${buyerBanTarget.fullName} suspendido.`);
                setBuyerBanTarget(null);
              } catch (err) {
                showToast('error', err instanceof Error ? err.message : 'No se pudo suspender al comprador.');
              }
            }}
            className="w-full max-w-md aev-card p-6 space-y-3 text-xs"
          >
            <h3 className="font-display text-base font-extrabold text-slate-950">
              Suspender a {buyerBanTarget.fullName}
            </h3>
            <textarea
              required
              rows={2}
              value={buyerBanReason}
              onChange={(e) => setBuyerBanReason(e.target.value)}
              placeholder="Motivo de suspensión..."
              className="w-full px-3 py-2 border border-slate-300 rounded-xl"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setBuyerBanTarget(null)} className="px-3 py-2 rounded-xl bg-slate-100 font-bold cursor-pointer">
                Cancelar
              </button>
              <button type="submit" className="px-4 py-2 rounded-xl bg-red-600 text-white font-bold cursor-pointer">
                Confirmar
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Confirmar Liquidación Pagada */}
      {payoutModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form onSubmit={handleConfirmPayout} className="w-full max-w-md aev-card p-6 space-y-3 text-xs">
            <h3 className="font-display text-base font-extrabold text-slate-950">
              Confirmar transferencia a {payoutModal.storeName}
            </h3>
            <div className="grid grid-cols-2 gap-2">
              <select
                value={payCurrency}
                onChange={(e) => setPayCurrency(e.target.value as 'USD' | 'VES')}
                className="px-3 py-2 border border-slate-300 rounded-xl"
              >
                <option value="VES">VES</option>
                <option value="USD">USD</option>
              </select>
              <input
                type="number"
                step="0.01"
                required
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                placeholder="Monto pagado"
                className="px-3 py-2 border border-slate-300 rounded-xl tabular-nums"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="number"
                step="0.01"
                required
                value={payRate}
                onChange={(e) => setPayRate(e.target.value)}
                placeholder="Tasa BCV"
                className="px-3 py-2 border border-slate-300 rounded-xl tabular-nums"
              />
              <input
                type="date"
                required
                value={payDate}
                onChange={(e) => setPayDate(e.target.value)}
                className="px-3 py-2 border border-slate-300 rounded-xl"
              />
            </div>
            <input
              type="text"
              required
              value={payRef}
              onChange={(e) => setPayRef(e.target.value)}
              placeholder="Referencia bancaria"
              className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono"
            />
            <div>
              <label className="block font-bold text-slate-800 mb-1">Comprobante de transferencia *</label>
              <input
                type="file"
                accept="image/*,.pdf"
                required
                onChange={(e) => setPayFile(e.target.files?.[0] || null)}
                className="w-full"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setPayoutModal(null)} className="px-3 py-2 rounded-xl bg-slate-100 font-bold cursor-pointer">
                Cancelar
              </button>
              <button type="submit" disabled={busyId === payoutModal.id} className="px-4 py-2 aev-btn-primary">
                Confirmar Pagado
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Confirmar Reembolso */}
      {refundModal && (() => {
        const fallbackPm = buyers.find((b) => b.id === refundModal.buyerUid)?.refundPagoMovil;
        const pmBank = refundModal.buyerRefundPagoMovil.bankName || fallbackPm?.bankName || 'Sin banco registrado';
        const pmPhone = refundModal.buyerRefundPagoMovil.phone || fallbackPm?.phone || 'Sin teléfono';
        const pmDoc = refundModal.buyerRefundPagoMovil.documentId || fallbackPm?.documentId || 'Sin cédula';
        return (
          <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
            <form onSubmit={handleConfirmRefund} className="w-full max-w-md aev-card p-6 space-y-3 text-xs">
              <h3 className="font-display text-base font-extrabold text-slate-950">
                Confirmar reembolso a {refundModal.buyerName}
              </h3>
              <p className="text-slate-600">
                Pago Móvil: {pmBank} · {pmPhone} · {pmDoc}
              </p>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={refCurrency}
                  onChange={(e) => setRefCurrency(e.target.value as 'USD' | 'VES')}
                  className="px-3 py-2 border border-slate-300 rounded-xl"
                >
                  <option value="VES">VES</option>
                  <option value="USD">USD</option>
                </select>
                <input
                  type="number"
                  step="0.01"
                  required
                  value={refAmount}
                  onChange={(e) => setRefAmount(e.target.value)}
                  placeholder="Monto reembolsado"
                  className="px-3 py-2 border border-slate-300 rounded-xl tabular-nums"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="number"
                  step="0.01"
                  required
                  value={refRate}
                  onChange={(e) => setRefRate(e.target.value)}
                  placeholder="Tasa BCV"
                  className="px-3 py-2 border border-slate-300 rounded-xl tabular-nums"
                />
                <input
                  type="date"
                  required
                  value={refDate}
                  onChange={(e) => setRefDate(e.target.value)}
                  className="px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>
              <input
                type="text"
                required
                value={refCode}
                onChange={(e) => setRefCode(e.target.value)}
                placeholder="Referencia del reembolso"
                className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono"
              />
              <div>
                <label className="block font-bold text-slate-800 mb-1">Comprobante de reembolso *</label>
                <input
                  type="file"
                  accept="image/*,.pdf"
                  required
                  onChange={(e) => setRefFile(e.target.files?.[0] || null)}
                  className="w-full"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setRefundModal(null)} className="px-3 py-2 rounded-xl bg-slate-100 font-bold cursor-pointer">
                  Cancelar
                </button>
                <button type="submit" disabled={busyId === refundModal.id} className="px-4 py-2 aev-btn-primary">
                  Confirmar Reembolso
                </button>
              </div>
            </form>
          </div>
        );
      })()}

      {/* Visor integrado de comprobantes e imágenes (compatible con Android WebView y URLs data:) */}
      {previewMedia && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="w-full max-w-2xl bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
            <header className="px-4 py-3 bg-slate-950 text-white flex items-center justify-between gap-3">
              <p className="text-xs font-bold truncate">{previewMedia.title}</p>
              <button
                type="button"
                onClick={() => setPreviewMedia(null)}
                aria-label="Cerrar vista previa"
                className="p-1.5 rounded-lg hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </header>
            <div className="p-4 bg-slate-100 overflow-auto flex-1 flex flex-col items-center justify-center gap-3">
              {previewMedia.url.startsWith('data:application/pdf') ? (
                <iframe
                  src={previewMedia.url}
                  title={previewMedia.title}
                  className="w-full h-[65vh] rounded-xl border border-slate-300 bg-white"
                />
              ) : previewMedia.mediaType === 'video' ||
                previewMedia.url.startsWith('data:video/') ||
                previewMedia.url.includes('/video/upload/') ||
                /\.(mp4|webm|mov|m4v)(\?|$)/i.test(previewMedia.url) ? (
                <video
                  src={previewMedia.url}
                  controls
                  playsInline
                  className="max-h-[70vh] w-full rounded-xl border border-slate-300 bg-black"
                />
              ) : (
                <img
                  src={previewMedia.url}
                  alt={previewMedia.title}
                  className="max-h-[70vh] w-auto object-contain rounded-xl border border-slate-300 bg-white"
                />
              )}
              <a
                href={previewMedia.url}
                download="comprobante-alexpressve"
                className="text-xs font-bold text-amber-800 underline"
              >
                Descargar archivo
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
