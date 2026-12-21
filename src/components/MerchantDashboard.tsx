import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MotionConfig } from 'motion/react';
import {
  AlertCircle,
  AlertTriangle,
  Camera,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Eye,
  Gift,
  Home,
  ImagePlus,
  Landmark,
  Loader2,
  LogOut,
  MapPin,
  MessageSquare,
  MoreVertical,
  Package,
  RefreshCw,
  Send,
  Settings,
  ShieldAlert,
  ShieldCheck,
  ShoppingBag,
  ShoppingBasket,
  Store,
  Ticket,
  TrendingUp,
  Trophy,
  Truck,
  X,
  XCircle,
} from 'lucide-react';
import {
  addTicketReply,
  cancelMerchantRaffle,
  commitMerchantRaffleSeed,
  createMerchantRaffle,
  createSupportTicket,
  drawMerchantRaffleWinner,
  getProducts,
  getPublicStorePreview,
  mapFirebaseError,
  normalizeImageFileToDataUrl,
  resolveProductImageSrc,
  reviewRaffleEntry,
  subscribeMerchantDespensaSales,
  subscribeMerchantPayouts,
  subscribeMerchantRaffles,
  subscribeMerchantStoreChats,
  subscribeMerchantSubOrders,
  subscribeRaffleEntries,
  subscribeRafflePrivatePayments,
  subscribeTicketReplies,
  subscribeUserTickets,
  syncCurrentUserIp,
  updateProfile,
  updateSubOrderFulfillment,
} from '../lib/api';
import {
  countActiveMerchantStrikes,
  isStoreOpenNow,
  isStrikeEntryActive,
  round2,
} from '../lib/commission';
import { downloadStorePromotionalPoster } from '../lib/storePoster';
import { formatCoords } from '../lib/venezuela';
import type {
  AppModule,
  DeliveryProofPayload,
  DespensaSaleRecord,
  ExchangeRateInfo,
  MerchantAccount,
  Product,
  PublicStorePreview,
  RaffleEntryRecord,
  RaffleRecord,
  StoreChatThread,
  StoreLocation,
  StorePayoutRecord,
  SubOrder,
  SubOrderStatus,
  SupportTicket,
  SupportTicketMessage,
} from '../types';
import { AlExpressLogoMark } from './AlExpressLogoMark';
import { DeliveryProofModal } from './DeliveryProofModal';
import { DespensaPanel } from './DespensaPanel';
import { IdentityVerificationPanel } from './IdentityVerificationPanel';
import { MerchantMessagingPanel } from './MerchantMessagingPanel';
import { ProductStudio } from './ProductStudio';
import { SettingsView, type SettingsTab } from './SettingsView';
import { VenezuelaMapPicker } from './VenezuelaMapPicker';
import { VerificationBadge } from './VerificationBadge';

type DashboardView =
  | 'inicio'
  | 'verificacion'
  | 'productos'
  | 'despensa'
  | 'rifas'
  | 'pedidos'
  | 'mensajeria'
  | 'finanzas'
  | 'tienda'
  | 'configuracion';

interface MerchantDashboardProps {
  merchant: MerchantAccount;
  exchangeRate: ExchangeRateInfo | null;
  onRefreshRate: () => Promise<void>;
  onMerchantUpdated: (merchant: MerchantAccount) => void;
  onOpenPublicStore: (slug: string) => void;
  onLogout: () => void;
  unreadNotifications?: number;
  onOpenNotifications?: () => void;
  canAccessAdmin?: boolean;
  onSwitchModule?: (mod: AppModule) => void;
}

const VIEW_LABELS: Record<DashboardView, string> = {
  inicio: 'Resumen del comercio',
  verificacion: 'Verificar cuenta',
  productos: 'Catálogo de productos',
  despensa: 'Almacén / Despensa (Ventas y Fiados)',
  rifas: 'Rifas de mi tienda',
  pedidos: 'Pedidos y despacho',
  mensajeria: 'Mensajería con clientes',
  finanzas: 'Finanzas y liquidaciones (80%)',
  tienda: 'Mi tienda y mapa',
  configuracion: 'Configuración',
};

export const MerchantDashboard: React.FC<MerchantDashboardProps> = ({
  merchant,
  exchangeRate,
  onRefreshRate,
  onMerchantUpdated,
  onOpenPublicStore,
  onLogout,
  unreadNotifications = 0,
  onOpenNotifications,
  canAccessAdmin = false,
  onSwitchModule,
}) => {
  const [view, setView] = useState<DashboardView>('inicio');
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('general');
  const [menuOpen, setMenuOpen] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const [products, setProducts] = useState<Product[]>([]);
  const [despensaSales, setDespensaSales] = useState<DespensaSaleRecord[]>([]);
  const [loadingDespensa, setLoadingDespensa] = useState(true);
  const [subOrders, setSubOrders] = useState<SubOrder[]>([]);
  const [payouts, setPayouts] = useState<StorePayoutRecord[]>([]);
  const [storeChats, setStoreChats] = useState<StoreChatThread[]>([]);
  const [loadingStoreChats, setLoadingStoreChats] = useState(true);
  const [loadingData, setLoadingData] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  // Store Raffles
  const [raffles, setRaffles] = useState<RaffleRecord[]>([]);
  const [raffleTitle, setRaffleTitle] = useState('');
  const [raffleDesc, setRaffleDesc] = useState('');
  const [raffleProductsText, setRaffleProductsText] = useState('');
  const [raffleProductIds, setRaffleProductIds] = useState<string[]>([]);
  const [raffleTotalNumbers, setRaffleTotalNumbers] = useState('50');
  const [raffleTicketPrice, setRaffleTicketPrice] = useState('1.00');
  const [raffleImageUrl, setRaffleImageUrl] = useState('');
  const [raffleImageFile, setRaffleImageFile] = useState<File | null>(null);
  const [raffleBusy, setRaffleBusy] = useState(false);
  const [raffleFeedback, setRaffleFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [manageRaffleId, setManageRaffleId] = useState<string>('');
  const [manageRaffleEntries, setManageRaffleEntries] = useState<RaffleEntryRecord[]>([]);
  const [manageRafflePayRefs, setManageRafflePayRefs] = useState<
    Record<string, { reference: string; adminVerified: boolean }>
  >({});
  const [drawingWinner, setDrawingWinner] = useState(false);
  const [committingRaffle, setCommittingRaffle] = useState(false);
  const [downloadingPoster, setDownloadingPoster] = useState(false);
  const [posterFeedback, setPosterFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Order fulfillment action state
  const [orderFilter, setOrderFilter] = useState<'all' | 'actionable' | 'in_progress' | 'completed'>('all');
  const [busySubOrderId, setBusySubOrderId] = useState<string | null>(null);
  const [rejectTarget, setRejectTarget] = useState<SubOrder | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [orderFeedback, setOrderFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Store quick location editor
  const [address, setAddress] = useState(merchant.address || '');
  const [storeLocation, setStoreLocation] = useState<StoreLocation | null>(merchant.location);
  const [savingStore, setSavingStore] = useState(false);
  const [storeMsg, setStoreMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [publicPreview, setPublicPreview] = useState<PublicStorePreview | null>(null);
  const [subError, setSubError] = useState<string | null>(null);
  const [previewReceipt, setPreviewReceipt] = useState<{ url: string; title: string; mediaType?: 'image' | 'video' } | null>(null);
  const [deliveryProofTarget, setDeliveryProofTarget] = useState<SubOrder | null>(null);

  // Suspension / Strikes human support tickets
  const [merchantTickets, setMerchantTickets] = useState<SupportTicket[]>([]);
  const [selectedTicketId, setSelectedTicketId] = useState('');
  const [ticketReplies, setTicketReplies] = useState<SupportTicketMessage[]>([]);
  const [ticketSubject, setTicketSubject] = useState('Apelación de strikes / cuenta suspendida');
  const [ticketMessage, setTicketMessage] = useState('');
  const [ticketReplyText, setTicketReplyText] = useState('');
  const [ticketBusy, setTicketBusy] = useState(false);
  const [ticketFeedback, setTicketFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const activeStrikesCount = useMemo(
    () => countActiveMerchantStrikes(merchant.strikeHistory, merchant.strikes),
    [merchant.strikeHistory, merchant.strikes]
  );
  const isSuspendedOrMaxStrikes = merchant.suspended || activeStrikesCount >= 3;
  const storeScheduleStatus = useMemo(() => isStoreOpenNow(merchant.schedule), [merchant.schedule]);
  const lowStockProducts = useMemo(
    () => products.filter((p) => p.stock <= (p.minStockAlert ?? 5)),
    [products]
  );
  const manageRaffle = useMemo(
    () => raffles.find((r) => r.id === manageRaffleId) || null,
    [raffles, manageRaffleId]
  );

  useEffect(() => {
    setAddress(merchant.address || '');
    setStoreLocation(merchant.location);
  }, [merchant.id, merchant.address, merchant.location]);

  useEffect(() => {
    void syncCurrentUserIp(merchant.id, 'vendedor');
  }, [merchant.id]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (merchant.verified && view === 'verificacion') {
      setView('inicio');
    }
  }, [merchant.verified, view]);

  useEffect(() => {
    if (!isSuspendedOrMaxStrikes && (merchant.strikes ?? 0) === 0) return;
    const unsub = subscribeUserTickets(merchant.id, (rows) => {
      setMerchantTickets(rows);
      setSelectedTicketId((prev) => (prev && rows.some((t) => t.id === prev) ? prev : rows[0]?.id || ''));
    });
    return () => unsub();
  }, [merchant.id, isSuspendedOrMaxStrikes, merchant.strikes]);

  useEffect(() => {
    if (!selectedTicketId) {
      setTicketReplies([]);
      return;
    }
    return subscribeTicketReplies(selectedTicketId, setTicketReplies);
  }, [selectedTicketId]);

  const loadProducts = useCallback(async () => {
    try {
      const prodRes = await getProducts(merchant.id);
      setProducts(prodRes.products);
    } catch (err) {
      setSubError(mapFirebaseError(err));
    } finally {
      setLoadingData(false);
    }
  }, [merchant.id]);

  useEffect(() => {
    void loadProducts();
    setLoadingDespensa(true);
    setLoadingStoreChats(true);
    const onSubError = (err: unknown) => {
      setSubError(mapFirebaseError(err));
    };
    const unsubOrders = subscribeMerchantSubOrders(merchant.id, setSubOrders, onSubError);
    const unsubPayouts = subscribeMerchantPayouts(merchant.id, setPayouts, onSubError);
    const unsubRaffles = subscribeMerchantRaffles(merchant.id, setRaffles);
    const unsubDespensa = subscribeMerchantDespensaSales(
      merchant.id,
      (rows) => {
        setDespensaSales(rows);
        setLoadingDespensa(false);
      },
      (err) => {
        setLoadingDespensa(false);
        onSubError(err);
      }
    );
    const unsubChats = subscribeMerchantStoreChats(
      merchant.id,
      (rows) => {
        setStoreChats(rows);
        setLoadingStoreChats(false);
      },
      (err) => {
        setLoadingStoreChats(false);
        onSubError(err);
      }
    );
    return () => {
      unsubOrders();
      unsubPayouts();
      unsubRaffles();
      unsubDespensa();
      unsubChats();
    };
  }, [loadProducts, merchant.id]);

  useEffect(() => {
    if (!manageRaffleId) {
      setManageRaffleEntries([]);
      setManageRafflePayRefs({});
      return;
    }
    const unsubEntries = subscribeRaffleEntries(manageRaffleId, setManageRaffleEntries);
    const unsubRefs = subscribeRafflePrivatePayments(manageRaffleId, setManageRafflePayRefs);
    return () => {
      unsubEntries();
      unsubRefs();
    };
  }, [manageRaffleId]);

  useEffect(() => {
    if (view !== 'tienda' || merchant.suspended) return;
    let active = true;
    void getPublicStorePreview(merchant, products)
      .then((preview) => {
        if (active) setPublicPreview(preview);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [view, merchant, products]);

  const handleRefreshAll = async () => {
    setRefreshing(true);
    await Promise.all([loadProducts(), onRefreshRate()]);
    setRefreshing(false);
  };

  // Strict financial totals (20% ONLY on products; 0% on delivery)
  const financeMetrics = useMemo(() => {
    const valid = subOrders.filter(
      (s) =>
        s.paymentStatus === 'approved' &&
        s.status !== 'Cancelado' &&
        s.status !== 'Rechazado por tienda'
    );
    const grossProducts = round2(valid.reduce((acc, s) => acc + s.productsSubtotalUsd, 0));
    const commission = round2(valid.reduce((acc, s) => acc + s.alExpressCommissionUsd, 0));
    const netProducts = round2(valid.reduce((acc, s) => acc + s.storeNetProductsUsd, 0));
    const deliveryTotal = round2(valid.reduce((acc, s) => acc + s.deliveryCostUsd, 0));

    const pendingBuyerConfirmUsd = round2(
      valid
        .filter(
          (s) =>
            s.payoutStatus === 'Pendiente de entrega' ||
            s.payoutStatus === 'Pendiente de confirmación del comprador'
        )
        .reduce((acc, s) => acc + s.storeNetProductsUsd + s.deliveryCostUsd, 0)
    );
    const availableToPayoutUsd = round2(
      valid
        .filter((s) => s.payoutStatus === 'Disponible para transferencia')
        .reduce((acc, s) => acc + s.storeNetProductsUsd + s.deliveryCostUsd, 0)
    );
    const inProcessUsd = round2(
      valid
        .filter((s) => s.payoutStatus === 'Transferencia en proceso')
        .reduce((acc, s) => acc + s.storeNetProductsUsd + s.deliveryCostUsd, 0)
    );
    const paidTotalUsd = round2(
      valid
        .filter((s) => s.payoutStatus === 'Pagado')
        .reduce((acc, s) => acc + s.storeNetProductsUsd + s.deliveryCostUsd, 0)
    );

    return {
      grossProducts,
      commission,
      netProducts,
      deliveryTotal,
      pendingBuyerConfirmUsd,
      availableToPayoutUsd,
      inProcessUsd,
      paidTotalUsd,
      totalCount: valid.length,
    };
  }, [subOrders]);

  const pendingActionCount = useMemo(
    () =>
      subOrders.filter(
        (s) =>
          s.paymentStatus === 'approved' &&
          ['Pago aprobado', 'Pedido recibido por la tienda', 'Preparando pedido', 'En camino'].includes(s.status)
      ).length,
    [subOrders]
  );

  const pendingDespensaCount = useMemo(
    () => despensaSales.filter((s) => !s.paymentVerified).length,
    [despensaSales]
  );

  const unreadStoreChatsCount = useMemo(
    () => storeChats.reduce((acc, c) => acc + c.unreadMerchant, 0),
    [storeChats]
  );

  const filteredSubOrders = useMemo(() => {
    if (orderFilter === 'actionable') {
      return subOrders.filter((s) => s.paymentStatus === 'approved' && s.status === 'Pago aprobado');
    }
    if (orderFilter === 'in_progress') {
      return subOrders.filter((s) =>
        ['Pedido recibido por la tienda', 'Preparando pedido', 'En camino'].includes(s.status)
      );
    }
    if (orderFilter === 'completed') {
      return subOrders.filter((s) =>
        ['Entregado', 'Recepción confirmada', 'Rechazado por tienda', 'Cancelado'].includes(s.status)
      );
    }
    return subOrders;
  }, [subOrders, orderFilter]);

  const handleAdvanceStatus = async (so: SubOrder, nextStatus: SubOrderStatus) => {
    setBusySubOrderId(so.id);
    setOrderFeedback(null);
    try {
      await updateSubOrderFulfillment(so, nextStatus);
      setOrderFeedback({
        type: 'success',
        text: `Subpedido #${so.id.slice(0, 6)} actualizado a "${nextStatus}".`,
      });
    } catch (err) {
      setOrderFeedback({
        type: 'error',
        text: mapFirebaseError(err),
      });
    } finally {
      setBusySubOrderId(null);
    }
  };

  const handleConfirmReject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectTarget) return;
    setBusySubOrderId(rejectTarget.id);
    setOrderFeedback(null);
    try {
      await updateSubOrderFulfillment(rejectTarget, 'Rechazado por tienda', rejectReason);
      setRejectTarget(null);
      setRejectReason('');
      setOrderFeedback({
        type: 'success',
        text: 'Subpedido rechazado. Administración tramitará el reembolso al comprador.',
      });
    } catch (err) {
      setOrderFeedback({
        type: 'error',
        text: mapFirebaseError(err),
      });
    } finally {
      setBusySubOrderId(null);
    }
  };

  const handleSaveStoreLocation = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingStore(true);
    setStoreMsg(null);
    try {
      const res = await updateProfile({
        address,
        location: storeLocation || undefined,
      });
      onMerchantUpdated(res.merchant);
      setStoreMsg({
        type: 'success',
        text: 'Dirección y ubicación en Venezuela actualizadas.',
      });
    } catch (err) {
      setStoreMsg({
        type: 'error',
        text: mapFirebaseError(err),
      });
    } finally {
      setSavingStore(false);
    }
  };

  const navItems: {
    id: DashboardView;
    label: string;
    shortLabel: string;
    icon: React.ReactNode;
    badge?: number;
  }[] = [
    { id: 'inicio', label: 'Resumen', shortLabel: 'Inicio', icon: <Home className="w-4 h-4 shrink-0" /> },
    ...(!merchant.verified
      ? [
          {
            id: 'verificacion' as const,
            label: 'Verificar tienda',
            shortLabel: 'Verificar',
            icon: <ShieldAlert className="w-4 h-4 shrink-0" />,
          },
        ]
      : []),
    { id: 'productos', label: 'Productos', shortLabel: 'Productos', icon: <ShoppingBag className="w-4 h-4 shrink-0" /> },
    {
      id: 'despensa',
      label: 'Despensa / Almacén',
      shortLabel: 'Despensa',
      icon: <ShoppingBasket className="w-4 h-4 shrink-0" />,
      badge: pendingDespensaCount,
    },
    {
      id: 'rifas',
      label: 'Rifas de tienda',
      shortLabel: 'Rifas',
      icon: <Gift className="w-4 h-4 shrink-0" />,
      badge: raffles.filter((r) => r.status === 'activa').length,
    },
    {
      id: 'pedidos',
      label: 'Pedidos',
      shortLabel: 'Pedidos',
      icon: <Package className="w-4 h-4 shrink-0" />,
      badge: pendingActionCount,
    },
    {
      id: 'mensajeria',
      label: 'Mensajería',
      shortLabel: 'Mensajes',
      icon: <MessageSquare className="w-4 h-4 shrink-0" />,
      badge: unreadStoreChatsCount,
    },
    { id: 'finanzas', label: 'Finanzas (80%)', shortLabel: 'Finanzas', icon: <Landmark className="w-4 h-4 shrink-0" /> },
    { id: 'tienda', label: 'Mi tienda', shortLabel: 'Tienda', icon: <Store className="w-4 h-4 shrink-0" /> },
    { id: 'configuracion', label: 'Configuración', shortLabel: 'Ajustes', icon: <Settings className="w-4 h-4 shrink-0" /> },
  ];

  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-screen w-full max-w-full overflow-x-clip bg-slate-50 flex flex-col lg:flex-row">
        {/* Desktop Sidebar */}
        <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-slate-950 text-slate-200 border-r border-slate-800">
          <div className="px-5 py-5 border-b border-slate-800 flex items-center gap-3">
            <img
              src="./assets/aistudio/favicon_36039323.jpeg"
              alt="Logo AlExpressVE"
              className="w-10 h-10 rounded-xl object-cover border border-amber-400/50 shrink-0"
            />
            <div className="min-w-0">
              <div className="font-display text-lg font-extrabold tracking-tight text-white">
                AlExpress<span className="text-amber-400">VE</span>
              </div>
              <p className="text-[11px] font-bold text-amber-300 truncate">Módulo Comercios</p>
            </div>
          </div>

          <div className="px-4 py-3 border-b border-slate-800/80 space-y-1.5">
            <p className="text-xs font-extrabold text-white truncate">{merchant.storeName}</p>
            <VerificationBadge verified={merchant.verified} size="sm" />
            <p className="text-[11px] font-mono text-slate-400">{merchant.docType}: {merchant.docNumber}</p>
          </div>

          <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
            {navItems.map((item) => {
              const active = view === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setView(item.id)}
                  className={`w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl text-sm font-bold transition-colors whitespace-nowrap cursor-pointer ${
                    active
                      ? 'bg-amber-400 text-slate-950 shadow-sm'
                      : 'text-slate-300 hover:bg-slate-900 hover:text-white'
                  }`}
                >
                  <span className="flex items-center gap-2.5 truncate">
                    {item.icon}
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.badge && item.badge > 0 ? (
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold tabular-nums ${
                        active ? 'bg-slate-950 text-amber-300' : 'bg-amber-400 text-slate-950'
                      }`}
                    >
                      {item.badge}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </nav>

          <div className="p-4 border-t border-slate-800 space-y-2">
            {onSwitchModule && (
              <button
                type="button"
                onClick={() => onSwitchModule('compradores')}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-xs font-bold text-amber-300 transition-colors cursor-pointer"
              >
                <ShoppingBag className="w-3.5 h-3.5" />
                Ir a Compradores
              </button>
            )}
            {canAccessAdmin && onSwitchModule && (
              <button
                type="button"
                onClick={() => onSwitchModule('admin')}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-xs font-bold text-sky-300 transition-colors cursor-pointer"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                Consola Admin
              </button>
            )}
            <button
              type="button"
              onClick={onLogout}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl bg-red-950/60 hover:bg-red-900/60 text-xs font-bold text-red-200 transition-colors cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Cerrar sesión
            </button>
          </div>
        </aside>

        {/* Main Content */}
        <div className="flex-1 lg:pl-64 flex flex-col min-w-0 pb-20 lg:pb-6">
          <header className="safe-top bg-amber-400 text-slate-950 border-b border-amber-500/40 px-4 sm:px-6 lg:px-8 py-3 sticky top-0 z-20">
            <div className="max-w-6xl mx-auto flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <img
                  src="./assets/aistudio/favicon_36039323.jpeg"
                  alt="AlExpressVE"
                  className="lg:hidden w-8 h-8 rounded-lg object-cover border border-slate-950/15 shrink-0"
                />
                <div className="min-w-0">
                  <p className="font-display text-sm sm:text-base font-extrabold text-slate-950 truncate">
                    {VIEW_LABELS[view]}
                  </p>
                  {exchangeRate && exchangeRate.rate > 0 && (
                    <p className="text-[11px] font-mono font-bold text-slate-900 tabular-nums">
                      BCV: Bs. {exchangeRate.rate.toLocaleString('es-VE', { maximumFractionDigits: 2 })} / USD
                    </p>
                  )}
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
                  onClick={handleRefreshAll}
                  disabled={refreshing}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-slate-950 bg-white/85 hover:bg-white border border-slate-950/15 rounded-xl cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                  <span className="hidden sm:inline">Actualizar</span>
                </button>

                {/* Kebab menu */}
                <div ref={menuContainerRef} className="relative">
                  <button
                    type="button"
                    onClick={() => setMenuOpen((v) => !v)}
                    aria-label="Menú adicional"
                    aria-expanded={menuOpen}
                    className="p-2 rounded-xl bg-white/85 hover:bg-white text-slate-950 border border-slate-950/15 cursor-pointer"
                  >
                    <MoreVertical className="w-4 h-4" />
                  </button>
                  {menuOpen && (
                    <div className="absolute right-0 mt-2 w-60 rounded-2xl bg-white border border-slate-200 shadow-xl py-1.5 z-40 text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          onOpenPublicStore(merchant.slug);
                        }}
                        className="w-full px-3.5 py-2 text-left font-bold text-slate-800 hover:bg-amber-50 flex items-center gap-2 cursor-pointer"
                      >
                        <ExternalLink className="w-4 h-4 text-amber-700" />
                        Ver ficha pública de mi tienda
                      </button>
                      {onSwitchModule && (
                        <button
                          type="button"
                          onClick={() => {
                            setMenuOpen(false);
                            onSwitchModule('compradores');
                          }}
                          className="w-full px-3.5 py-2 text-left font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                        >
                          <ShoppingBag className="w-4 h-4 text-slate-500" />
                          Cambiar a Compradores
                        </button>
                      )}
                      {canAccessAdmin && onSwitchModule && (
                        <button
                          type="button"
                          onClick={() => {
                            setMenuOpen(false);
                            onSwitchModule('admin');
                          }}
                          className="w-full px-3.5 py-2 text-left font-bold text-sky-700 hover:bg-sky-50 flex items-center gap-2 cursor-pointer"
                        >
                          <ShieldCheck className="w-4 h-4" />
                          Abrir Consola Administración
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          onLogout();
                        }}
                        className="w-full px-3.5 py-2 text-left font-bold text-red-700 hover:bg-red-50 flex items-center gap-2 cursor-pointer border-t border-slate-100 mt-1"
                      >
                        <LogOut className="w-4 h-4" />
                        Cerrar sesión
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </header>

          <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
            {subError && (
              <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-300 flex items-center justify-between gap-2.5 text-xs text-amber-950">
                <span className="font-semibold">{subError}</span>
                <button type="button" onClick={() => setSubError(null)} className="cursor-pointer">
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}
            {(merchant.strikes ?? 0) > 0 && !isSuspendedOrMaxStrikes && (
              <div className="p-4 rounded-2xl bg-amber-50 border border-amber-300 flex items-start gap-2.5 text-xs text-amber-950">
                <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">
                    Advertencia de cuenta: {merchant.strikes ?? 0}/3 strikes acumulados
                  </p>
                  <p className="mt-0.5">
                    {merchant.strikeReason
                      ? `Último motivo: ${merchant.strikeReason}. `
                      : ''}
                    Al acumular 3 strikes, tu cuenta de vendedor será suspendida automáticamente.
                  </p>
                </div>
              </div>
            )}
            {isSuspendedOrMaxStrikes && (
              <div className="p-5 rounded-3xl bg-red-50 border-2 border-red-300 space-y-4 text-xs text-red-950">
                <div className="flex items-start gap-3">
                  <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="font-display text-sm font-extrabold">
                      Cuenta suspendida ({merchant.strikes ?? 0}/3 strikes)
                    </p>
                    <p>
                      {merchant.suspensionReason ||
                        merchant.strikeReason ||
                        'La tienda acumuló 3 strikes o fue suspendida y permanece bloqueada hasta revisión de soporte humano.'}
                    </p>
                    <p className="font-semibold text-red-800">
                      Comunícate mediante un ticket con soporte humano abajo para revisar tu caso.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 bg-white rounded-2xl p-4 border border-red-200 text-slate-900">
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (!ticketSubject.trim() || !ticketMessage.trim()) return;
                      setTicketBusy(true);
                      setTicketFeedback(null);
                      try {
                        const created = await createSupportTicket({
                          ownerRole: 'vendedor',
                          ownerName: merchant.storeName || merchant.sellerName,
                          ownerEmail: merchant.email,
                          subject: ticketSubject.trim(),
                          category: 'verificacion',
                          priority: 'alta',
                          message: ticketMessage.trim(),
                        });
                        setSelectedTicketId(created.id);
                        setTicketMessage('');
                        setTicketFeedback({
                          type: 'success',
                          text: 'Ticket enviado a soporte humano. Un administrador revisará tu suspensión.',
                        });
                      } catch (err) {
                        setTicketFeedback({
                          type: 'error',
                          text: mapFirebaseError(err),
                        });
                      } finally {
                        setTicketBusy(false);
                      }
                    }}
                    className="space-y-2.5"
                  >
                    <p className="font-bold text-slate-950 flex items-center gap-1.5">
                      <Ticket className="w-4 h-4 text-red-600" />
                      Abrir ticket con soporte humano
                    </p>
                    <input
                      type="text"
                      required
                      value={ticketSubject}
                      onChange={(e) => setTicketSubject(e.target.value)}
                      placeholder="Asunto del ticket"
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs"
                    />
                    <textarea
                      required
                      rows={3}
                      value={ticketMessage}
                      onChange={(e) => setTicketMessage(e.target.value)}
                      placeholder="Explica tu situación y solicita revisión humana de tus strikes/suspensión..."
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs"
                    />
                    {ticketFeedback && (
                      <p
                        className={`text-[11px] font-semibold ${
                          ticketFeedback.type === 'success' ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      >
                        {ticketFeedback.text}
                      </p>
                    )}
                    <button
                      type="submit"
                      disabled={ticketBusy}
                      className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold cursor-pointer disabled:opacity-50"
                    >
                      {ticketBusy ? 'Enviando...' : 'Enviar ticket a soporte humano'}
                    </button>
                  </form>

                  <div className="space-y-2.5 flex flex-col">
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-bold text-slate-950">Tus tickets ({merchantTickets.length})</p>
                      {merchantTickets.length > 0 && (
                        <select
                          value={selectedTicketId}
                          onChange={(e) => setSelectedTicketId(e.target.value)}
                          className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-[11px] bg-white max-w-[200px]"
                        >
                          {merchantTickets.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.subject} ({t.status})
                            </option>
                          ))}
                        </select>
                      )}
                    </div>

                    {selectedTicketId ? (
                      <>
                        <div className="flex-1 max-h-40 overflow-y-auto space-y-1.5 p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                          {ticketReplies.length === 0 ? (
                            <p className="text-[11px] text-slate-500">Esperando respuesta de soporte humano...</p>
                          ) : (
                            ticketReplies.map((r) => (
                              <div
                                key={r.id}
                                className={`p-2 rounded-lg text-[11px] ${
                                  r.senderRole === 'admin'
                                    ? 'bg-amber-100 text-slate-950'
                                    : 'bg-white border border-slate-200 text-slate-800'
                                }`}
                              >
                                <p className="font-bold">
                                  {r.senderRole === 'admin' ? 'Soporte Humano' : r.senderName}
                                </p>
                                <p className="whitespace-pre-wrap">{r.text}</p>
                              </div>
                            ))
                          )}
                        </div>
                        <form
                          onSubmit={async (e) => {
                            e.preventDefault();
                            const activeTicket = merchantTickets.find((t) => t.id === selectedTicketId);
                            if (!ticketReplyText.trim() || !activeTicket) return;
                            try {
                              await addTicketReply({
                                ticket: activeTicket,
                                senderRole: 'vendedor',
                                senderName: merchant.storeName || merchant.sellerName,
                                text: ticketReplyText.trim(),
                              });
                              setTicketReplyText('');
                            } catch (err) {
                              setTicketFeedback({ type: 'error', text: mapFirebaseError(err) });
                            }
                          }}
                          className="flex gap-2"
                        >
                          <input
                            type="text"
                            value={ticketReplyText}
                            onChange={(e) => setTicketReplyText(e.target.value)}
                            placeholder="Responder en este ticket..."
                            className="flex-1 px-3 py-1.5 rounded-xl border border-slate-300 text-xs"
                          />
                          <button
                            type="submit"
                            className="px-3 py-1.5 rounded-xl bg-slate-950 text-amber-300 font-bold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Send className="w-3.5 h-3.5" />
                          </button>
                        </form>
                      </>
                    ) : (
                      <p className="text-[11px] text-slate-500">
                        Envía tu primer ticket para iniciar atención con un administrador humano.
                      </p>
                    )}
                  </div>
                </div>
              </div>
            )}
            {merchant.accountApprovalStatus === 'pending_review' && (
              <div className="p-4 rounded-2xl bg-sky-50 border border-sky-200 flex items-start gap-2.5 text-xs text-sky-950">
                <ShieldCheck className="w-4 h-4 text-sky-700 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">Solicitud de creación de cuenta enviada a Consola de Administración</p>
                  <p className="mt-0.5">
                    Un administrador está revisando los datos de apertura de tu comercio ({merchant.docType}: {merchant.docNumber}).
                  </p>
                </div>
              </div>
            )}
            {merchant.accountApprovalStatus === 'rejected' && (
              <div className="p-4 rounded-2xl bg-red-50 border border-red-200 flex items-start gap-2.5 text-xs text-red-950">
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">Creación de cuenta rechazada por Administración</p>
                  <p className="mt-0.5">
                    {merchant.accountRejectionReason || 'Contacta a soporte en Ayuda para regularizar el registro.'}
                  </p>
                </div>
              </div>
            )}
            {!merchant.verified && merchant.verificationStatus === 'pending_review' && (
              <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex items-start gap-2.5 text-xs text-amber-950">
                <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">Verificación por RIF / identidad en revisión administrativa</p>
                  <p className="mt-0.5">
                    {merchant.verificationSummary || 'Tu verificación fue enviada a la Consola de Administración.'}
                  </p>
                </div>
              </div>
            )}

            {/* INICIO */}
            {view === 'inicio' && (
              <div className="space-y-6">
                <section className="rounded-3xl bg-white border border-slate-200 p-6 sm:p-7 flex flex-col md:flex-row md:items-center justify-between gap-6 shadow-xs">
                  <div className="flex items-center gap-4">
                    <img
                      src={merchant.logoUrl || './assets/aistudio/favicon_36039323.jpeg'}
                      alt={merchant.storeName}
                      className="w-16 h-16 rounded-2xl object-cover border border-amber-300 shrink-0"
                    />
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <VerificationBadge verified={merchant.verified} size="md" />
                        <span
                          className={`px-2 py-0.5 rounded-md text-[11px] font-extrabold inline-flex items-center gap-1 ${
                            storeScheduleStatus.isOpen
                              ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                              : 'bg-red-50 text-red-800 border border-red-200'
                          }`}
                        >
                          <Clock className="w-3 h-3" />
                          {storeScheduleStatus.label}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-md text-[11px] font-extrabold tabular-nums ${
                            activeStrikesCount >= 3
                              ? 'bg-red-100 text-red-800 border border-red-300'
                              : activeStrikesCount > 0
                                ? 'bg-amber-100 text-amber-900 border border-amber-300'
                                : 'bg-slate-100 text-slate-700 border border-slate-200'
                          }`}
                        >
                          Strikes activos: {activeStrikesCount}/3
                        </span>
                      </div>
                      <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-slate-950 mt-1">
                        {merchant.storeName}
                      </h1>
                      <p className="text-xs sm:text-sm text-slate-600 mt-0.5">{merchant.description}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2.5 shrink-0">
                    {!merchant.verified && (
                      <button
                        type="button"
                        onClick={() => setView('verificacion')}
                        className="px-4 py-2.5 aev-btn-primary text-xs"
                      >
                        Verificar cuenta ahora
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={downloadingPoster}
                      onClick={async () => {
                        setDownloadingPoster(true);
                        setPosterFeedback(null);
                        try {
                          const activeProds = products
                            .filter((p) => p.available && p.stock > 0)
                            .slice(0, 6)
                            .map((p) => ({
                              name: p.name,
                              priceUsd: p.priceUsd || p.price,
                              imageUrl: p.imageUrl,
                            }));
                          const showcaseProds =
                            activeProds.length > 0
                              ? activeProds
                              : products.slice(0, 4).map((p) => ({
                                  name: p.name,
                                  priceUsd: p.priceUsd || p.price,
                                  imageUrl: p.imageUrl,
                                }));
                          const res = await downloadStorePromotionalPoster({
                            storeName: merchant.storeName,
                            slug: merchant.slug,
                            description: merchant.description,
                            address: merchant.address,
                            scheduleSummary: storeScheduleStatus.label,
                            verified: merchant.verified,
                            logoUrl: merchant.logoUrl,
                            products: showcaseProds,
                          });
                          setPosterFeedback({
                            type: 'success',
                            text: `Póster PNG descargado (${res.filename}) con código QR de tu tienda.`,
                          });
                        } catch (err) {
                          setPosterFeedback({
                            type: 'error',
                            text:
                              err instanceof Error
                                ? err.message
                                : 'No se pudo generar el póster promocional.',
                          });
                        } finally {
                          setDownloadingPoster(false);
                        }
                      }}
                      className="px-4 py-2.5 rounded-xl bg-white hover:bg-amber-50 border border-amber-300 text-slate-950 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-55"
                    >
                      {downloadingPoster ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-600" />
                      ) : (
                        <Download className="w-3.5 h-3.5 text-amber-700" />
                      )}
                      Descargar poster promocional
                    </button>
                    <button
                      type="button"
                      onClick={() => setView('rifas')}
                      className="px-4 py-2.5 rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-950 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Gift className="w-3.5 h-3.5" />
                      Crear rifa
                    </button>
                    <button
                      type="button"
                      onClick={() => setView('productos')}
                      className="px-4 py-2.5 aev-btn-dark text-xs"
                    >
                      Publicar producto
                    </button>
                  </div>
                </section>

                {posterFeedback && (
                  <div
                    className={`px-4 py-3 rounded-2xl text-xs font-bold flex items-center justify-between gap-3 border ${
                      posterFeedback.type === 'success'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : 'bg-red-50 border-red-200 text-red-900'
                    }`}
                  >
                    <span>{posterFeedback.text}</span>
                    <button
                      type="button"
                      onClick={() => setPosterFeedback(null)}
                      className="p-1 rounded-lg hover:bg-black/5 cursor-pointer"
                      aria-label="Cerrar aviso"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                  <article className="aev-card p-5">
                    <p className="text-xs font-semibold text-slate-500">Neto tienda (80% + Delivery)</p>
                    <p className="mt-2 text-2xl font-extrabold text-emerald-700 tabular-nums">
                      ${round2(financeMetrics.netProducts + financeMetrics.deliveryTotal).toFixed(2)}
                    </p>
                    <p className="mt-1 text-[11px] text-slate-500 tabular-nums">
                      Bruto prod.: ${financeMetrics.grossProducts.toFixed(2)} · Com. 20%: ${financeMetrics.commission.toFixed(2)}
                    </p>
                  </article>

                  <article className="aev-card p-5">
                    <p className="text-xs font-semibold text-slate-500">Disponible para transferencia</p>
                    <p className="mt-2 text-2xl font-extrabold text-amber-700 tabular-nums">
                      ${financeMetrics.availableToPayoutUsd.toFixed(2)}
                    </p>
                    <p className="mt-1 text-[11px] text-slate-500 tabular-nums">
                      En tránsito / por entregar: ${financeMetrics.pendingBuyerConfirmUsd.toFixed(2)}
                    </p>
                  </article>

                  <article className="aev-card p-5">
                    <p className="text-xs font-semibold text-slate-500">Subpedidos activos</p>
                    <p className="mt-2 text-2xl font-extrabold text-slate-950 tabular-nums">{pendingActionCount}</p>
                    <p className="mt-1 text-[11px] text-slate-500 tabular-nums">
                      {subOrders.length} subpedidos totales
                    </p>
                  </article>

                  <article className="aev-card p-5">
                    <p className="text-xs font-semibold text-slate-500">Catálogo publicado</p>
                    <p className="mt-2 text-2xl font-extrabold text-slate-950 tabular-nums">
                      {loadingData ? '—' : products.length}
                    </p>
                    <p className="mt-1 text-[11px] text-slate-500 tabular-nums">
                      {lowStockProducts.length} con alerta de stock bajo
                    </p>
                  </article>
                </div>

                {lowStockProducts.length > 0 && (
                  <div className="p-4 rounded-2xl bg-amber-50 border border-amber-300 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-start gap-3">
                      <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                      <div>
                        <p className="text-sm font-extrabold text-slate-950">
                          Alerta de stock bajo en {lowStockProducts.length} producto(s)
                        </p>
                        <p className="text-xs text-slate-700 mt-0.5">
                          {lowStockProducts
                            .slice(0, 3)
                            .map((p) => `${p.name} (${p.stock} uds.)`)
                            .join(' · ')}
                          {lowStockProducts.length > 3 ? ` y ${lowStockProducts.length - 3} más` : ''}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setView('productos')}
                      className="px-4 py-2 aev-btn-primary text-xs"
                    >
                      Ajustar en Productos
                    </button>
                  </div>
                )}

                {((merchant.strikeHistory?.length || 0) > 0 || activeStrikesCount > 0) && (
                  <section className="aev-card p-5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-display text-base font-extrabold text-slate-950 flex items-center gap-2">
                        <ShieldAlert className="w-4 h-4 text-amber-700" />
                        Historial de strikes de la tienda ({activeStrikesCount}/3 activos)
                      </h3>
                    </div>
                    {merchant.strikeHistory && merchant.strikeHistory.length > 0 ? (
                      <div className="space-y-2">
                        {merchant.strikeHistory.map((st, idx) => {
                          const active = isStrikeEntryActive(st);
                          return (
                            <div
                              key={`${st.strikeNumber}-${st.createdAt}-${idx}`}
                              className={`p-3 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2 ${
                                active
                                  ? 'bg-amber-50/70 border-amber-200 text-slate-900'
                                  : 'bg-slate-50 border-slate-200 text-slate-500'
                              }`}
                            >
                              <div className="space-y-0.5">
                                <p className="font-bold">
                                  Strike #{st.strikeNumber}: {st.reason}
                                </p>
                                <p className="text-[11px]">
                                  Emitido el {new Date(st.createdAt).toLocaleDateString('es-VE')} ·{' '}
                                  {st.expiresAt
                                    ? `Vence: ${new Date(st.expiresAt).toLocaleDateString('es-VE')}`
                                    : 'Sin vencimiento'}
                                </p>
                              </div>
                              <span
                                className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold ${
                                  active
                                    ? 'bg-red-100 text-red-800'
                                    : 'bg-emerald-100 text-emerald-800'
                                }`}
                              >
                                {active ? 'Activo' : 'Vencido / Limpiado'}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="text-xs text-slate-600">
                        Motivo registrado: {merchant.strikeReason || 'Sanción administrativa'}
                      </p>
                    )}
                  </section>
                )}

                {/* Quick alerts for paid suborders waiting acceptance */}
                {subOrders.some((s) => s.paymentStatus === 'approved' && s.status === 'Pago aprobado') && (
                  <div className="p-4 rounded-2xl bg-amber-50 border border-amber-300 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <Package className="w-5 h-5 text-amber-700 shrink-0" />
                      <div>
                        <p className="text-sm font-extrabold text-slate-950">
                          Tienes subpedidos pagados y aprobados listos para preparar
                        </p>
                        <p className="text-xs text-slate-700">
                          Acéptalos en Pedidos para iniciar preparación y despacho.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setView('pedidos')}
                      className="px-4 py-2 aev-btn-primary text-xs"
                    >
                      Ir a Pedidos
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* VERIFICACION */}
            {view === 'verificacion' && !merchant.verified && (
              <IdentityVerificationPanel merchant={merchant} onMerchantUpdated={onMerchantUpdated} />
            )}

            {/* PRODUCTOS */}
            {view === 'productos' && (
              <ProductStudio
                merchant={merchant}
                exchangeRate={exchangeRate}
                products={products}
                onProductsChanged={loadProducts}
              />
            )}

            {/* DESPENSA */}
            {view === 'despensa' && (
              <DespensaPanel
                merchant={merchant}
                products={products}
                sales={despensaSales}
                subOrders={subOrders}
                exchangeRate={exchangeRate}
                loadingSales={loadingDespensa}
                onInventoryUpdated={loadProducts}
              />
            )}

            {/* RIFAS DE TIENDA */}
            {view === 'rifas' && (
              <div className="space-y-6">
                <section className="aev-card p-6 space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100">
                    <div>
                      <h2 className="font-display text-xl font-extrabold text-slate-950 flex items-center gap-2">
                        <Gift className="w-5 h-5 text-amber-600" />
                        Crear nueva rifa de productos
                      </h2>
                      <p className="text-xs text-slate-600 mt-0.5">
                        Disponible para todas las tiendas (verificadas o no verificadas). Mínimo 50 números, imagen personalizada y notificación automática a ganador y participantes.
                      </p>
                    </div>
                    <VerificationBadge verified={merchant.verified} size="sm" />
                  </div>

                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      setRaffleFeedback(null);
                      const totalNums = Math.floor(Number(raffleTotalNumbers || 0));
                      if (totalNums < 50) {
                        setRaffleFeedback({
                          type: 'error',
                          text: 'La rifa debe tener un mínimo de 50 números.',
                        });
                        return;
                      }
                      if (!raffleImageUrl && !raffleImageFile) {
                        setRaffleFeedback({
                          type: 'error',
                          text: 'Sube una imagen personalizada o pega el enlace de la imagen de la rifa.',
                        });
                        return;
                      }
                      setRaffleBusy(true);
                      try {
                        await createMerchantRaffle({
                          merchant,
                          title: raffleTitle,
                          description: raffleDesc,
                          productsText: raffleProductsText,
                          productIds: raffleProductIds,
                          imageUrl: raffleImageUrl,
                          imageFile: raffleImageFile,
                          totalNumbers: totalNums,
                          ticketPriceUsd: Number(raffleTicketPrice || 0),
                        });
                        setRaffleTitle('');
                        setRaffleDesc('');
                        setRaffleProductsText('');
                        setRaffleProductIds([]);
                        setRaffleTotalNumbers('50');
                        setRaffleTicketPrice('1.00');
                        setRaffleImageUrl('');
                        setRaffleImageFile(null);
                        setRaffleFeedback({
                          type: 'success',
                          text: '¡Rifa publicada! Los compradores ya pueden elegir sus números en la sección Rifas.',
                        });
                      } catch (err) {
                        setRaffleFeedback({
                          type: 'error',
                          text: mapFirebaseError(err),
                        });
                      } finally {
                        setRaffleBusy(false);
                      }
                    }}
                    className="space-y-4"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      <div className="sm:col-span-1">
                        <label htmlFor="raffle-title" className="block text-xs font-bold text-slate-800">
                          Título de la rifa *
                        </label>
                        <input
                          id="raffle-title"
                          type="text"
                          required
                          minLength={4}
                          maxLength={140}
                          value={raffleTitle}
                          onChange={(e) => setRaffleTitle(e.target.value)}
                          placeholder="Ej. Gran Rifa Combo Mercado Familiar"
                          className="mt-1 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
                        />
                      </div>
                      <div>
                        <label htmlFor="raffle-total" className="block text-xs font-bold text-slate-800">
                          Cantidad de números (mín. 50) *
                        </label>
                        <input
                          id="raffle-total"
                          type="number"
                          required
                          min={50}
                          max={1000}
                          step={1}
                          value={raffleTotalNumbers}
                          onChange={(e) => setRaffleTotalNumbers(e.target.value)}
                          className="mt-1 w-full px-3.5 py-2.5 text-sm tabular-nums border border-slate-300 rounded-xl"
                        />
                      </div>
                      <div>
                        <label htmlFor="raffle-price" className="block text-xs font-bold text-slate-800">
                          Valor por número (USD)
                        </label>
                        <input
                          id="raffle-price"
                          type="number"
                          min={0}
                          step="0.01"
                          value={raffleTicketPrice}
                          onChange={(e) => setRaffleTicketPrice(e.target.value)}
                          className="mt-1 w-full px-3.5 py-2.5 text-sm tabular-nums border border-slate-300 rounded-xl"
                        />
                      </div>
                    </div>

                    <div>
                      <label htmlFor="raffle-products-text" className="block text-xs font-bold text-slate-800">
                        Productos que se rifan *
                      </label>
                      <textarea
                        id="raffle-products-text"
                        rows={2}
                        required
                        minLength={3}
                        maxLength={600}
                        value={raffleProductsText}
                        onChange={(e) => setRaffleProductsText(e.target.value)}
                        placeholder="Detalla los productos o premios exactos de esta rifa..."
                        className="mt-1 w-full px-3.5 py-2 text-sm border border-slate-300 rounded-xl"
                      />
                      {products.length > 0 && (
                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] font-semibold text-slate-500">
                            Agregar de tu catálogo:
                          </span>
                          {products.slice(0, 8).map((p) => {
                            const selected = raffleProductIds.includes(p.id);
                            return (
                              <button
                                key={p.id}
                                type="button"
                                onClick={() => {
                                  if (selected) {
                                    setRaffleProductIds((prev) => prev.filter((id) => id !== p.id));
                                  } else {
                                    setRaffleProductIds((prev) => [...prev, p.id]);
                                    setRaffleProductsText((prev) =>
                                      prev.trim() ? `${prev.trim()}, ${p.name}` : p.name
                                    );
                                  }
                                }}
                                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer border ${
                                  selected
                                    ? 'bg-amber-400 text-slate-950 border-amber-500'
                                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                                }`}
                              >
                                + {p.name}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    <div>
                      <label htmlFor="raffle-desc" className="block text-xs font-bold text-slate-800">
                        Condiciones / Descripción adicional
                      </label>
                      <input
                        id="raffle-desc"
                        type="text"
                        maxLength={500}
                        value={raffleDesc}
                        onChange={(e) => setRaffleDesc(e.target.value)}
                        placeholder="Ej. Sorteo en vivo al completar los números o este domingo a las 8:00 p.m."
                        className="mt-1 w-full px-3.5 py-2 text-sm border border-slate-300 rounded-xl"
                      />
                    </div>

                    <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-slate-900">
                          Imagen personalizada de la rifa *
                        </span>
                        <ImagePlus className="w-4 h-4 text-slate-500" />
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <input
                          type="file"
                          accept="image/*"
                          onChange={async (e) => {
                            const f = e.target.files?.[0];
                            if (!f) return;
                            try {
                              const dataUrl = await normalizeImageFileToDataUrl(f, 900, 180000);
                              setRaffleImageFile(f);
                              setRaffleImageUrl(dataUrl);
                            } catch (err) {
                              setRaffleFeedback({
                                type: 'error',
                                text: mapFirebaseError(err),
                              });
                            }
                          }}
                          className="block w-full text-xs text-slate-600 file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-bold file:bg-amber-100 file:text-amber-950"
                        />
                        <input
                          type="url"
                          value={raffleImageUrl.startsWith('data:') ? '' : raffleImageUrl}
                          onChange={(e) => {
                            setRaffleImageFile(null);
                            setRaffleImageUrl(e.target.value);
                          }}
                          placeholder="O pega URL de imagen (https://...)"
                          className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl"
                        />
                      </div>
                      {raffleImageUrl && (
                        <div className="flex items-center gap-3">
                          <img
                            src={resolveProductImageSrc(raffleImageUrl)}
                            alt="Vista previa rifa"
                            className="w-20 h-20 rounded-xl object-cover border border-slate-300 bg-white"
                          />
                          <span className="text-xs font-semibold text-emerald-700">
                            Imagen personalizada lista
                          </span>
                        </div>
                      )}
                    </div>

                    {raffleFeedback && (
                      <div
                        className={`p-3 rounded-xl border text-xs flex items-center gap-2 ${
                          raffleFeedback.type === 'success'
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                            : 'bg-red-50 border-red-200 text-red-900'
                        }`}
                      >
                        {raffleFeedback.type === 'success' ? (
                          <CheckCircle2 className="w-4 h-4 shrink-0" />
                        ) : (
                          <AlertCircle className="w-4 h-4 shrink-0" />
                        )}
                        <span>{raffleFeedback.text}</span>
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={raffleBusy || isSuspendedOrMaxStrikes}
                      className="px-5 py-2.5 aev-btn-primary text-xs inline-flex items-center gap-2 disabled:opacity-50"
                    >
                      {raffleBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                      Publicar rifa ({Math.max(50, Math.floor(Number(raffleTotalNumbers || 50)))} números)
                    </button>
                  </form>
                </section>

                <section className="aev-card p-6 space-y-4">
                  <h3 className="font-display text-lg font-extrabold text-slate-950">
                    Mis rifas ({raffles.length})
                  </h3>
                  {raffles.length === 0 ? (
                    <p className="text-sm text-slate-500 text-center py-8">
                      Aún no has creado rifas. Publica la primera usando el formulario superior.
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {raffles.map((r) => (
                        <article
                          key={r.id}
                          className="rounded-2xl border border-slate-200 bg-white overflow-hidden flex flex-col justify-between"
                        >
                          <div>
                            <div className="relative aspect-[16/9] bg-slate-100 overflow-hidden">
                              <img
                                src={resolveProductImageSrc(r.imageUrl)}
                                alt={r.title}
                                className="w-full h-full object-cover"
                              />
                              <span
                                className={`absolute top-2.5 right-2.5 px-2.5 py-1 rounded-lg text-[10px] font-extrabold ${
                                  r.status === 'activa'
                                    ? 'bg-emerald-600 text-white'
                                    : r.status === 'finalizada'
                                      ? 'bg-amber-400 text-slate-950'
                                      : 'bg-slate-700 text-white'
                                }`}
                              >
                                {r.status === 'activa'
                                  ? 'ACTIVA'
                                  : r.status === 'finalizada'
                                    ? `GANADOR #${r.winnerNumber}`
                                    : 'CANCELADA'}
                              </span>
                            </div>
                            <div className="p-4 space-y-2">
                              <h4 className="font-display text-base font-extrabold text-slate-950">
                                {r.title}
                              </h4>
                              <p className="text-xs text-slate-700">
                                <strong>Premio:</strong> {r.productsText}
                              </p>
                              <div className="flex items-center justify-between text-xs text-slate-600 tabular-nums">
                                <span>
                                  {r.soldCount}/{r.totalNumbers} números tomados
                                </span>
                                <span className="font-bold text-emerald-700">
                                  ${r.ticketPriceUsd.toFixed(2)} / número
                                </span>
                              </div>
                              {r.status === 'finalizada' && r.winnerNumber && (
                                <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950 flex items-center gap-2">
                                  <Trophy className="w-4 h-4 text-amber-700 shrink-0" />
                                  <span>
                                    Número ganador: <strong>#{r.winnerNumber}</strong> ·{' '}
                                    {r.winnerBuyerName || 'Participante'}
                                  </span>
                                </div>
                              )}
                            </div>
                          </div>
                          <div className="px-4 py-3 border-t border-slate-100 flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setManageRaffleId(r.id);
                              }}
                              className="flex-1 px-3 py-2 aev-btn-primary text-xs"
                            >
                              {r.status === 'activa' ? 'Ver números / Sortear ganador' : 'Ver resultados'}
                            </button>
                            {r.status === 'activa' && (
                              <button
                                type="button"
                                onClick={() => void cancelMerchantRaffle(r)}
                                className="px-3 py-2 rounded-xl bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 text-xs font-bold cursor-pointer"
                              >
                                Cancelar
                              </button>
                            )}
                          </div>
                        </article>
                      ))}
                    </div>
                  )}
                </section>

                {/* Modal: Manage Raffle & Draw Winner */}
                {manageRaffle && (
                  <div
                    role="dialog"
                    aria-modal="true"
                    className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4"
                  >
                    <div className="w-full max-w-3xl bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
                      <header className="px-5 py-4 bg-slate-950 text-white flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="font-display text-base font-extrabold truncate">
                            {manageRaffle.title}
                          </p>
                          <p className="text-[11px] text-amber-300">
                            {manageRaffleEntries.length} de {manageRaffle.totalNumbers} números tomados
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setManageRaffleId('')}
                          className="p-1.5 rounded-lg hover:bg-slate-800 cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </header>

                      <div className="p-5 overflow-y-auto space-y-5 flex-1">
                        {manageRaffle.status === 'activa' && (
                          <div className="p-4 rounded-2xl bg-amber-50 border border-amber-300 space-y-3">
                            <p className="text-xs font-extrabold text-slate-950 flex items-center gap-1.5">
                              <Trophy className="w-4 h-4 text-amber-700" />
                              Sorteo aleatorio imparcial en servidor (solo boletos verificados)
                            </p>
                            <p className="text-[11px] text-slate-700">
                              Por transparencia e integridad, ni la tienda ni el cliente pueden elegir el número ganador. El servidor selecciona al azar (CSPRNG) únicamente entre boletos confirmados por Administración con evidencia válida en pagos privados.
                            </p>
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                disabled={committingRaffle || drawingWinner}
                                onClick={async () => {
                                  setCommittingRaffle(true);
                                  try {
                                    const res = await commitMerchantRaffleSeed(manageRaffle.id);
                                    setRaffleFeedback({
                                      type: 'success',
                                      text: res.alreadyCommitted
                                        ? `Compromiso SHA-256 ya registrado: ${res.commitHash.slice(0, 18)}…`
                                        : `Compromiso SHA-256 registrado antes del sorteo: ${res.commitHash.slice(0, 18)}…`,
                                    });
                                  } catch (err) {
                                    setRaffleFeedback({
                                      type: 'error',
                                      text: mapFirebaseError(err),
                                    });
                                  } finally {
                                    setCommittingRaffle(false);
                                  }
                                }}
                                className="px-3 py-2 rounded-xl bg-white border border-amber-300 text-xs font-bold text-slate-900 hover:bg-amber-100 cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5"
                              >
                                {committingRaffle && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                                Registrar compromiso previo (SHA-256)
                              </button>
                              <button
                                type="button"
                                disabled={
                                  drawingWinner ||
                                  manageRaffleEntries.filter((e) => e.status === 'confirmado' && e.adminVerified)
                                    .length === 0
                                }
                                onClick={async () => {
                                  setDrawingWinner(true);
                                  try {
                                    const res = await drawMerchantRaffleWinner({
                                      raffle: manageRaffle,
                                    });
                                    setRaffleFeedback({
                                      type: 'success',
                                      text: `¡Ganador #${res.winnerNumber} (${res.winnerBuyerName}) sorteado en servidor! (${res.method} · ${res.eligibleCount} elegibles · hash ${res.resultHash.slice(0, 12)}…)`,
                                    });
                                  } catch (err) {
                                    setRaffleFeedback({
                                      type: 'error',
                                      text: mapFirebaseError(err),
                                    });
                                  } finally {
                                    setDrawingWinner(false);
                                  }
                                }}
                                className="px-4 py-2 aev-btn-primary text-xs inline-flex items-center gap-1.5 disabled:opacity-50"
                              >
                                {drawingWinner && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                                Sortear ganador al azar en servidor
                              </button>
                            </div>
                          </div>
                        )}

                        <div>
                          <p className="text-xs font-bold text-slate-700 mb-2">
                            Tablero de números (solo boletos confirmados por Administración pueden ganar)
                          </p>
                          <div className="grid grid-cols-5 sm:grid-cols-10 gap-1.5">
                            {Array.from({ length: manageRaffle.totalNumbers }, (_, idx) => {
                              const num = idx + 1;
                              const entry = manageRaffleEntries.find((e) => e.number === num);
                              const isWinner = manageRaffle.winnerNumber === num;
                              const isConfirmed = entry?.status === 'confirmado' && entry.adminVerified;
                              const isPending =
                                entry?.status === 'pendiente_verificacion' ||
                                entry?.status === 'pendiente_conciliacion';
                              return (
                                <button
                                  key={num}
                                  type="button"
                                  disabled
                                  title={
                                    entry
                                      ? `#${num} · ${entry.buyerAlias} (${entry.status})`
                                      : `#${num} libre`
                                  }
                                  className={`py-2 px-1 rounded-lg text-[11px] font-extrabold tabular-nums border cursor-pointer ${
                                    isWinner
                                      ? 'bg-amber-400 text-slate-950 border-amber-600 ring-2 ring-amber-400'
                                      : isConfirmed
                                        ? 'bg-emerald-600 text-white border-emerald-700'
                                        : isPending
                                          ? 'bg-amber-100 text-amber-900 border-amber-400'
                                          : 'bg-slate-50 text-slate-500 border-slate-200 hover:bg-slate-100'
                                  }`}
                                >
                                  #{num}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {manageRaffleEntries.length > 0 && (
                          <div className="space-y-1.5">
                            <p className="text-xs font-bold text-slate-800">
                              Participantes registrados ({manageRaffleEntries.length}) · Confirmación de pago exclusiva de Administración
                            </p>
                            <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl">
                              {manageRaffleEntries.map((en) => {
                                const priv = manageRafflePayRefs[en.id];
                                const statusLabel =
                                  en.status === 'confirmado' && en.adminVerified
                                    ? 'Confirmado (Admin)'
                                    : en.status === 'pendiente_conciliacion'
                                      ? 'Pendiente de conciliación'
                                      : en.status === 'rechazado'
                                        ? 'Rechazado'
                                        : 'Pendiente de verificación';
                                const statusCls =
                                  en.status === 'confirmado' && en.adminVerified
                                    ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                                    : en.status === 'rechazado'
                                      ? 'text-red-700 bg-red-50 border-red-200'
                                      : 'text-amber-800 bg-amber-50 border-amber-200';
                                return (
                                  <div
                                    key={en.id}
                                    className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                                  >
                                    <div className="min-w-0">
                                      <strong className="font-mono text-emerald-700">#{en.number}</strong> ·{' '}
                                      {en.buyerAlias}{' '}
                                      <span className={`ml-1 px-1.5 py-0.5 rounded border text-[10px] font-bold ${statusCls}`}>
                                        {statusLabel}
                                      </span>
                                      {priv?.reference && (
                                        <span className="ml-2 text-[11px] font-mono text-slate-600">
                                          Ref: {priv.reference}
                                        </span>
                                      )}
                                    </div>
                                    {(en.status === 'pendiente_verificacion' || en.status === 'pendiente_conciliacion') && (
                                      <button
                                        type="button"
                                        onClick={async () => {
                                          try {
                                            await reviewRaffleEntry({
                                              raffleId: manageRaffle.id,
                                              entryId: en.id,
                                              decision: 'reject',
                                              reason: 'Rechazado por comercio tras revisión de referencia',
                                            });
                                            setRaffleFeedback({
                                              type: 'success',
                                              text: `Boleto #${en.number} rechazado y liberado.`,
                                            });
                                          } catch (err) {
                                            setRaffleFeedback({
                                              type: 'error',
                                              text: mapFirebaseError(err),
                                            });
                                          }
                                        }}
                                        className="px-2.5 py-1 rounded-lg bg-red-50 border border-red-200 text-red-700 font-bold text-[11px] hover:bg-red-100 cursor-pointer"
                                      >
                                        Rechazar inválido
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* PEDIDOS (SUBPEDIDOS MULTITIENDA) */}
            {view === 'pedidos' && (
              <div className="space-y-5">
                <div className="aev-card p-5 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display text-xl font-extrabold text-slate-950">
                      Subpedidos de {merchant.storeName}
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Los compradores pagan por adelantado a AlExpressVE. Solo despacha subpedidos con pago aprobado.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        { id: 'all', label: `Todos (${subOrders.length})` },
                        { id: 'actionable', label: 'Nuevos aprobados' },
                        { id: 'in_progress', label: 'En curso' },
                        { id: 'completed', label: 'Finalizados' },
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setOrderFilter(f.id)}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer ${
                          orderFilter === f.id
                            ? 'bg-slate-950 text-amber-300'
                            : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>

                {orderFeedback && (
                  <div
                    className={`p-3.5 rounded-xl border text-xs flex items-center gap-2 ${
                      orderFeedback.type === 'success'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : 'bg-red-50 border-red-200 text-red-900'
                    }`}
                  >
                    {orderFeedback.type === 'success' ? (
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                    ) : (
                      <AlertCircle className="w-4 h-4 shrink-0" />
                    )}
                    <span>{orderFeedback.text}</span>
                  </div>
                )}

                {filteredSubOrders.length === 0 ? (
                  <div className="aev-card p-12 text-center text-sm text-slate-500">
                    No hay subpedidos en esta vista todavía.
                  </div>
                ) : (
                  <div className="space-y-4">
                    {filteredSubOrders.map((so) => {
                      const paymentApproved = so.paymentStatus === 'approved';
                      const busy = busySubOrderId === so.id;
                      return (
                        <article key={so.id} className="aev-card p-5 space-y-4">
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div>
                              <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-slate-500">
                                <span>Subpedido #{so.id.slice(0, 8)}</span>
                                <span>·</span>
                                <span>{new Date(so.createdAt).toLocaleString('es-VE')}</span>
                                <span>·</span>
                                <span
                                  className={`px-2 py-0.5 rounded-md font-sans font-bold ${
                                    paymentApproved
                                      ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                      : 'bg-amber-50 text-amber-900 border border-amber-200'
                                  }`}
                                >
                                  Pago: {so.paymentStatus === 'approved' ? 'Aprobado' : so.paymentStatus}
                                </span>
                              </div>
                              <p className="font-bold text-base text-slate-950 mt-1">
                                Comprador: {so.buyerName}
                              </p>
                              <p className="text-xs font-semibold text-amber-800 mt-0.5">
                                Estado: {so.status} · Liquidación: {so.payoutStatus}
                              </p>
                            </div>

                            <div className="text-right tabular-nums text-xs space-y-0.5 bg-slate-50 border border-slate-200 rounded-xl p-3">
                              <p className="text-slate-600">
                                Productos: <strong>${so.productsSubtotalUsd.toFixed(2)}</strong>
                              </p>
                              <p className="text-slate-500">
                                Comisión AlExpress (20%): -${so.alExpressCommissionUsd.toFixed(2)}
                              </p>
                              <p className="text-emerald-700 font-bold">
                                Neto prod. (80%): ${so.storeNetProductsUsd.toFixed(2)}
                              </p>
                              <p className="text-slate-700 font-semibold">
                                Delivery (0% com.): +${so.deliveryCostUsd.toFixed(2)}
                              </p>
                              <p className="text-sm font-extrabold text-slate-950 pt-1 border-t border-slate-200">
                                A recibir: ${round2(so.storeNetProductsUsd + so.deliveryCostUsd).toFixed(2)}
                              </p>
                            </div>
                          </div>

                          <div className="space-y-1.5 border-t border-slate-100 pt-3">
                            {so.items.map((it) => (
                              <div key={it.productId} className="flex justify-between text-xs text-slate-700">
                                <span>
                                  {it.quantity}× {it.name}
                                </span>
                                <span className="font-mono tabular-nums">${it.subtotalUsd.toFixed(2)}</span>
                              </div>
                            ))}
                          </div>

                          {paymentApproved ? (
                            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700 space-y-1">
                              <p>
                                <strong>Entrega:</strong> {so.deliveryZoneLabel}
                              </p>
                              {so.deliveryAddress && (
                                <p>
                                  <strong>Dirección:</strong> {so.deliveryAddress} · Tel: {so.buyerPhone}
                                </p>
                              )}
                              {!so.deliveryAddress && (
                                <p>
                                  <strong>Teléfono de coordinación:</strong> {so.buyerPhone}
                                </p>
                              )}
                            </div>
                          ) : (
                            <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 p-2.5 rounded-xl">
                              Los datos de entrega se habilitan en cuanto Administración apruebe el pago del comprador.
                            </p>
                          )}

                          {so.cancellationStatus === 'requested' && (
                            <p className="text-xs text-red-800 bg-red-50 border border-red-200 p-2.5 rounded-xl font-semibold">
                              El comprador solicitó cancelación posterior a preparación (en revisión administrativa).
                            </p>
                          )}

                          {so.deliveryProofUrl && (
                            <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs">
                              <span className="font-bold text-emerald-900 inline-flex items-center gap-1.5">
                                <Camera className="w-3.5 h-3.5 text-emerald-700" />
                                Evidencia de entrega enviada a Administración
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  setPreviewReceipt({
                                    url: so.deliveryProofUrl || '',
                                    title: `Evidencia de entrega · Subpedido #${so.id.slice(0, 8)}`,
                                    mediaType: so.deliveryProofType,
                                  })
                                }
                                className="font-bold text-emerald-800 underline cursor-pointer"
                              >
                                Ver evidencia
                              </button>
                            </div>
                          )}

                          {paymentApproved && (
                            <div className="flex flex-wrap items-center gap-2 pt-1">
                              {so.status === 'Pago aprobado' && (
                                <>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void handleAdvanceStatus(so, 'Pedido recibido por la tienda')}
                                    className="px-4 py-2 aev-btn-primary text-xs"
                                  >
                                    Aceptar pedido
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => {
                                      setRejectTarget(so);
                                      setRejectReason('');
                                    }}
                                    className="px-3.5 py-2 rounded-xl bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <XCircle className="w-3.5 h-3.5" /> Rechazar con motivo
                                  </button>
                                </>
                              )}
                              {so.status === 'Pedido recibido por la tienda' && (
                                <>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void handleAdvanceStatus(so, 'Preparando pedido')}
                                    className="px-4 py-2 aev-btn-primary text-xs"
                                  >
                                    Marcar Preparando pedido
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => {
                                      setRejectTarget(so);
                                      setRejectReason('');
                                    }}
                                    className="px-3.5 py-2 rounded-xl bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 text-xs font-bold cursor-pointer"
                                  >
                                    Rechazar
                                  </button>
                                </>
                              )}
                              {so.status === 'Preparando pedido' && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleAdvanceStatus(so, 'En camino')}
                                  className="px-4 py-2 aev-btn-primary text-xs inline-flex items-center gap-1.5"
                                >
                                  <Truck className="w-3.5 h-3.5" /> Marcar En camino / Listo para retiro
                                </button>
                              )}
                              {so.status === 'En camino' && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => setDeliveryProofTarget(so)}
                                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                                >
                                  <Camera className="w-3.5 h-3.5" /> Confirmar entrega (Foto/Video)
                                </button>
                              )}
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>
                )}

                {/* Reject modal */}
                {rejectTarget && (
                  <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
                    <form onSubmit={handleConfirmReject} className="w-full max-w-md aev-card p-6 space-y-4">
                      <h3 className="font-display text-lg font-extrabold text-slate-950">
                        Rechazar subpedido #{rejectTarget.id.slice(0, 8)}
                      </h3>
                      <p className="text-xs text-slate-600">
                        AlExpressVE notificará al comprador y habilitará su reembolso completo. Explica el motivo brevemente.
                      </p>
                      <textarea
                        rows={3}
                        required
                        minLength={4}
                        value={rejectReason}
                        onChange={(e) => setRejectReason(e.target.value)}
                        placeholder="Ej. Producto sin existencia en inventario físico"
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-xl"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setRejectTarget(null)}
                          className="px-4 py-2 rounded-xl bg-slate-100 text-xs font-bold text-slate-700 cursor-pointer"
                        >
                          Cancelar
                        </button>
                        <button
                          type="submit"
                          disabled={busySubOrderId === rejectTarget.id}
                          className="px-4 py-2 rounded-xl bg-red-600 text-white text-xs font-bold cursor-pointer"
                        >
                          Confirmar rechazo
                        </button>
                      </div>
                    </form>
                  </div>
                )}
              </div>
            )}

            {/* MENSAJERIA */}
            {view === 'mensajeria' && (
              <MerchantMessagingPanel
                merchant={merchant}
                threads={storeChats}
                loadingThreads={loadingStoreChats}
              />
            )}

            {/* FINANZAS & LIQUIDACIONES */}
            {view === 'finanzas' && (
              <div className="space-y-6">
                <div className="aev-card p-6 space-y-4">
                  <div className="flex items-center gap-2.5">
                    <TrendingUp className="w-5 h-5 text-amber-700" />
                    <div>
                      <h2 className="font-display text-xl font-extrabold text-slate-950">
                        Resumen financiero y liquidaciones
                      </h2>
                      <p className="text-xs text-slate-500">
                        AlExpressVE cobra 20% únicamente sobre productos. Tu comercio recibe el 80% neto + 100% del delivery.
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 tabular-nums">
                    <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200">
                      <p className="text-[11px] font-bold text-slate-500">Pendiente de entrega</p>
                      <p className="text-xl font-extrabold text-slate-950 mt-1">
                        ${financeMetrics.pendingBuyerConfirmUsd.toFixed(2)}
                      </p>
                    </div>
                    <div className="p-4 rounded-2xl bg-amber-50 border border-amber-300">
                      <p className="text-[11px] font-bold text-amber-900">Disponible para transferencia</p>
                      <p className="text-xl font-extrabold text-amber-950 mt-1">
                        ${financeMetrics.availableToPayoutUsd.toFixed(2)}
                      </p>
                    </div>
                    <div className="p-4 rounded-2xl bg-sky-50 border border-sky-200">
                      <p className="text-[11px] font-bold text-sky-900">Transferencia en proceso</p>
                      <p className="text-xl font-extrabold text-sky-950 mt-1">
                        ${financeMetrics.inProcessUsd.toFixed(2)}
                      </p>
                    </div>
                    <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200">
                      <p className="text-[11px] font-bold text-emerald-900">Total pagado</p>
                      <p className="text-xl font-extrabold text-emerald-950 mt-1">
                        ${financeMetrics.paidTotalUsd.toFixed(2)}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="aev-card p-6 space-y-4">
                  <h3 className="font-display text-lg font-extrabold text-slate-950">
                    Historial de liquidaciones enviadas por Administración
                  </h3>
                  {payouts.length === 0 ? (
                    <p className="text-xs text-slate-500 py-6 text-center">
                      Aún no tienes transferencias registradas. Al marcar tus pedidos como entregados, Administración procesará tu transferencia manual.
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {payouts.map((pay) => (
                        <div
                          key={pay.id}
                          className="p-4 rounded-2xl border border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3 text-xs"
                        >
                          <div className="space-y-1">
                            <div className="flex items-center gap-2">
                              <span
                                className={`px-2 py-0.5 rounded-lg font-bold ${
                                  pay.status === 'Pagado'
                                    ? 'bg-emerald-100 text-emerald-900'
                                    : 'bg-amber-100 text-amber-950'
                                }`}
                              >
                                {pay.status}
                              </span>
                              <span className="font-mono text-slate-500">#{pay.id.slice(0, 8)}</span>
                            </div>
                            <p className="font-bold text-slate-900">
                              Destino: {pay.bankDestination} · {pay.pagoMovilPhone}
                            </p>
                            {pay.referenceNumber && (
                              <p className="font-mono text-slate-700">
                                Ref: {pay.referenceNumber} · Fecha: {pay.transferDate} · Tasa: {pay.exchangeRate}
                              </p>
                            )}
                          </div>

                          <div className="text-right tabular-nums space-y-1">
                            <p className="text-base font-extrabold text-slate-950">
                              ${pay.totalTransferUsd.toFixed(2)} USD
                            </p>
                            <p className="text-[11px] text-slate-600">
                              {pay.paidCurrency} {pay.paidAmount.toFixed(2)}
                            </p>
                            {pay.receiptUrl && (
                              <button
                                type="button"
                                onClick={() =>
                                  setPreviewReceipt({
                                    url: pay.receiptUrl,
                                    title: `Liquidación #${pay.id.slice(0, 8)} · Ref. ${pay.referenceNumber || 'N/A'}`,
                                  })
                                }
                                className="inline-flex items-center gap-1 text-amber-800 font-bold hover:underline cursor-pointer"
                              >
                                Ver comprobante <ExternalLink className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* MI TIENDA Y MAPA */}
            {view === 'tienda' && (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                <section className="lg:col-span-7 aev-card p-6 space-y-5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <MapPin className="w-5 h-5 text-amber-700 shrink-0" />
                      <div>
                        <h2 className="font-display text-xl font-extrabold text-slate-950">Ubicación de la tienda</h2>
                        <p className="text-xs text-slate-500">
                          Configura zonas y tarifas de delivery desde Configuración → Delivery y horarios.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSettingsTab('delivery_horarios');
                        setView('configuracion');
                      }}
                      className="text-xs font-bold text-amber-800 hover:underline cursor-pointer"
                    >
                      Editar delivery y horarios →
                    </button>
                  </div>

                  <form onSubmit={handleSaveStoreLocation} className="space-y-4">
                    <div>
                      <label htmlFor="store-addr" className="block text-xs font-bold text-slate-800">
                        Dirección comercial (Calle / Carrera / Avenida)
                      </label>
                      <input
                        id="store-addr"
                        type="text"
                        value={address}
                        onChange={(e) => setAddress(e.target.value)}
                        className="mt-1 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
                      />
                    </div>

                    <VenezuelaMapPicker
                      value={storeLocation}
                      onChange={setStoreLocation}
                      onAddressAnalyzed={(analysis) => setAddress(analysis.streetAddress)}
                      title="Pin de tu tienda en Google Maps (Venezuela)"
                    />

                    {storeLocation && (
                      <p className="text-[11px] font-mono text-slate-500 tabular-nums">
                        Coordenadas internas (privadas): {formatCoords(storeLocation.lat, storeLocation.lng)}
                      </p>
                    )}

                    {storeMsg && (
                      <div
                        className={`p-3 rounded-xl border text-xs ${
                          storeMsg.type === 'success'
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                            : 'bg-red-50 border-red-200 text-red-900'
                        }`}
                      >
                        {storeMsg.text}
                      </div>
                    )}

                    <button type="submit" disabled={savingStore} className="px-5 py-2.5 aev-btn-primary text-sm">
                      {savingStore ? 'Guardando...' : 'Guardar ubicación'}
                    </button>
                  </form>
                </section>

                <section className="lg:col-span-5 rounded-3xl bg-slate-950 text-white p-6 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Eye className="w-4 h-4 text-amber-300" />
                      <h3 className="font-display text-lg font-extrabold">Vista pública en Compradores</h3>
                    </div>
                    <span className="text-xs font-mono text-slate-400">/{merchant.slug}</span>
                  </div>

                  {publicPreview ? (
                    <div className="bg-white text-slate-900 rounded-2xl p-4 space-y-3">
                      <div className="flex items-center gap-3">
                        <img
                          src={publicPreview.logoUrl || './assets/aistudio/favicon_36039323.jpeg'}
                          alt={publicPreview.storeName}
                          className="h-12 w-12 rounded-xl object-cover border border-slate-200 shrink-0"
                        />
                        <div className="min-w-0">
                          <h4 className="font-bold text-slate-950 truncate">{publicPreview.storeName}</h4>
                          <VerificationBadge verified={publicPreview.verified} size="sm" />
                        </div>
                      </div>
                      <p className="text-xs text-slate-600">{publicPreview.description}</p>
                      <p className="text-xs text-slate-700 flex items-center gap-1.5">
                        <MapPin className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                        <span>{publicPreview.address || 'Dirección comercial en Venezuela'}</span>
                      </p>
                      <div className="pt-2 border-t border-slate-100 text-[11px] text-slate-500">
                        {publicPreview.products.length} productos visibles · Propietario privado oculto
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => onOpenPublicStore(merchant.slug)}
                          className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 aev-btn-primary text-xs"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          Abrir ficha pública
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const url = `${window.location.origin}${window.location.pathname}?tienda=${encodeURIComponent(
                              merchant.slug
                            )}`;
                            await navigator.clipboard.writeText(url).catch(() => undefined);
                            setCopiedUrl(true);
                            window.setTimeout(() => setCopiedUrl(false), 2500);
                          }}
                          className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold cursor-pointer"
                        >
                          <Copy className="w-3.5 h-3.5" />
                          {copiedUrl ? 'Copiado' : 'Copiar enlace'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-slate-400">Cargando vista pública...</p>
                  )}
                </section>
              </div>
            )}

            {/* CONFIGURACION */}
            {view === 'configuracion' && (
              <SettingsView
                merchant={merchant}
                initialTab={settingsTab}
                onMerchantUpdated={onMerchantUpdated}
              />
            )}
          </main>
        </div>

        {/* Mobile Bottom Navigation */}
        <nav
          aria-label="Navegación móvil comercios"
          className="safe-bottom lg:hidden fixed bottom-0 inset-x-0 bg-white border-t border-slate-200 px-1 py-1.5 z-30 flex items-center gap-1 overflow-x-auto"
        >
          {navItems.map((item) => {
            const active = view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setView(item.id)}
                className={`flex-1 min-w-[60px] flex flex-col items-center justify-center py-1 rounded-lg text-[10px] font-bold cursor-pointer ${
                  active ? 'text-slate-950 bg-amber-400' : 'text-slate-500'
                }`}
              >
                {item.icon}
                <span className="mt-0.5 truncate max-w-full px-1">{item.shortLabel}</span>
              </button>
            );
          })}
        </nav>

        {previewReceipt && (
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4"
          >
            <div className="w-full max-w-2xl bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
              <header className="px-4 py-3 bg-slate-950 text-white flex items-center justify-between gap-3">
                <p className="text-xs font-bold truncate">{previewReceipt.title}</p>
                <button
                  type="button"
                  onClick={() => setPreviewReceipt(null)}
                  aria-label="Cerrar comprobante"
                  className="p-1.5 rounded-lg hover:bg-slate-800 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </header>
              <div className="p-4 bg-slate-100 overflow-auto flex-1 flex flex-col items-center justify-center gap-3">
                {previewReceipt.url.startsWith('data:application/pdf') ? (
                  <iframe
                    src={previewReceipt.url}
                    title={previewReceipt.title}
                    className="w-full h-[65vh] rounded-xl border border-slate-300 bg-white"
                  />
                ) : previewReceipt.mediaType === 'video' ||
                  previewReceipt.url.startsWith('data:video/') ||
                  previewReceipt.url.includes('/video/upload/') ||
                  /\.(mp4|webm|mov|m4v)(\?|$)/i.test(previewReceipt.url) ? (
                  <video
                    src={previewReceipt.url}
                    controls
                    playsInline
                    className="max-h-[70vh] w-full rounded-xl border border-slate-300 bg-black"
                  />
                ) : (
                  <img
                    src={previewReceipt.url}
                    alt={previewReceipt.title}
                    className="max-h-[70vh] w-auto object-contain rounded-xl border border-slate-300 bg-white"
                  />
                )}
                <a
                  href={previewReceipt.url}
                  download="comprobante-liquidacion"
                  className="text-xs font-bold text-amber-800 underline"
                >
                  Descargar archivo
                </a>
              </div>
            </div>
          </div>
        )}

        <DeliveryProofModal
          open={Boolean(deliveryProofTarget)}
          merchantUid={merchant.id}
          orderLabel={deliveryProofTarget ? `Subpedido #${deliveryProofTarget.id.slice(0, 8)}` : ''}
          customerName={deliveryProofTarget?.buyerName || ''}
          deliveryAddress={
            deliveryProofTarget?.deliveryAddress || deliveryProofTarget?.deliveryZoneLabel || 'Entrega coordinada'
          }
          onClose={() => setDeliveryProofTarget(null)}
          onConfirm={async (proof: DeliveryProofPayload) => {
            if (!deliveryProofTarget) return;
            await updateSubOrderFulfillment(deliveryProofTarget, 'Entregado', undefined, proof);
            setOrderFeedback({
              type: 'success',
              text: `Subpedido #${deliveryProofTarget.id.slice(0, 6)} entregado y evidencia enviada a Administración.`,
            });
          }}
        />
      </div>
    </MotionConfig>
  );
};
