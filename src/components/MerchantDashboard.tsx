import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import {
  AlertCircle,
  ArrowRight,
  BadgeCheck,
  BarChart3,
  Bell,
  CalendarClock,
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  Headset,
  Home,
  LogOut,
  MapPin,
  Package,
  Plus,
  RefreshCw,
  Settings,
  ShieldAlert,
  ShieldCheck,
  ShoppingBag,
  Store,
  TrendingUp,
  Truck,
  Users,
} from 'lucide-react';
import {
  createOrder,
  createReservation,
  getOrders,
  getProducts,
  getPublicStorePreview,
  getReservations,
  subscribeAllSupportChatsForAdmin,
  updateOrderStatus,
  updateProfile,
  updateReservationStatus,
} from '../lib/api';
import { detectDeviceContext } from '../lib/device';
import { formatCoords } from '../lib/venezuela';
import type {
  ExchangeRateInfo,
  MerchantAccount,
  Order,
  OrderStatus,
  Product,
  PublicStorePreview,
  Reservation,
  ReservationStatus,
  StoreLocation,
  SupportChatSession,
} from '../types';
import { AdminConsole } from './AdminConsole';
import { IdentityVerificationPanel } from './IdentityVerificationPanel';
import { ProductStudio } from './ProductStudio';
import { SettingsView } from './SettingsView';
import { VenezuelaMapPicker } from './VenezuelaMapPicker';

type DashboardView =
  | 'inicio'
  | 'verificacion'
  | 'productos'
  | 'pedidos'
  | 'tienda'
  | 'configuracion'
  | 'admin';

interface MerchantDashboardProps {
  merchant: MerchantAccount;
  exchangeRate: ExchangeRateInfo | null;
  onRefreshRate: () => Promise<void>;
  onMerchantUpdated: (merchant: MerchantAccount) => void;
  onOpenPublicStore: (slug: string) => void;
  onLogout: () => void;
}

const VIEW_LABELS: Record<DashboardView, string> = {
  inicio: 'Inicio',
  verificacion: 'Verificar cuenta',
  productos: 'Productos',
  pedidos: 'Pedidos y clientes',
  tienda: 'Mi tienda y delivery',
  configuracion: 'Configuración',
  admin: 'Consola Admin',
};

const ORDER_STATUSES: OrderStatus[] = ['Pendiente', 'Confirmado', 'En camino', 'Entregado'];
const RESERVATION_STATUSES: ReservationStatus[] = ['Pendiente', 'Confirmada', 'Completada', 'Cancelada'];

type PedidosSubTab = 'orders' | 'customers' | 'reservations';

export const MerchantDashboard: React.FC<MerchantDashboardProps> = ({
  merchant,
  exchangeRate,
  onRefreshRate,
  onMerchantUpdated,
  onOpenPublicStore,
  onLogout,
}) => {
  // Todos los apartados inician ocultos; al presionar uno aparece y desaparece el anterior
  const [view, setView] = useState<DashboardView | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [products, setProducts] = useState<Product[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [reservations, setReservations] = useState<Reservation[]>([]);
  const [loadingData, setLoadingData] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [address, setAddress] = useState(merchant.address || '');
  const [storeLocation, setStoreLocation] = useState<StoreLocation | null>(merchant.location);
  const [deliveryEnabled, setDeliveryEnabled] = useState(merchant.deliveryEnabled);
  const [savingStore, setSavingStore] = useState(false);
  const [storeMsg, setStoreMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [publicPreview, setPublicPreview] = useState<PublicStorePreview | null>(null);

  const [pedidosTab, setPedidosTab] = useState<PedidosSubTab>('orders');

  const [showOrderForm, setShowOrderForm] = useState(false);
  const [orderCustomer, setOrderCustomer] = useState('');
  const [orderAddress, setOrderAddress] = useState('');
  const [orderProductId, setOrderProductId] = useState('');
  const [orderQty, setOrderQty] = useState(1);
  const [creatingOrder, setCreatingOrder] = useState(false);
  const [orderMsg, setOrderMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [showReservationForm, setShowReservationForm] = useState(false);
  const [resCustomer, setResCustomer] = useState('');
  const [resPhone, setResPhone] = useState('');
  const [resProductId, setResProductId] = useState('');
  const [resQty, setResQty] = useState(1);
  const [resPickupDate, setResPickupDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return d.toISOString().slice(0, 10);
  });
  const [resNotes, setResNotes] = useState('');
  const [creatingReservation, setCreatingReservation] = useState(false);

  const [adminSupportChats, setAdminSupportChats] = useState<SupportChatSession[]>([]);
  const deviceContext = useMemo(() => detectDeviceContext(), []);

  useEffect(() => {
    setAddress(merchant.address || '');
    setStoreLocation(merchant.location);
    setDeliveryEnabled(merchant.deliveryEnabled);
  }, [merchant.id, merchant.address, merchant.location, merchant.deliveryEnabled]);

  useEffect(() => {
    if (merchant.verified && view === 'verificacion') {
      setView(null);
    }
  }, [merchant.verified, view]);

  useEffect(() => {
    if (!merchant.isAdmin) {
      setAdminSupportChats([]);
      if (view === 'admin') setView(null);
      return;
    }
    const unsub = subscribeAllSupportChatsForAdmin(setAdminSupportChats);
    return () => unsub();
  }, [merchant.isAdmin, view]);

  const waitingSupportCount = useMemo(
    () => adminSupportChats.filter((c) => c.status === 'waiting_admin').length,
    [adminSupportChats]
  );

  const toggleView = (target: DashboardView) => {
    setView((prev) => (prev === target ? null : target));
  };

  const loadAllData = useCallback(async () => {
    try {
      const [prodRes, ordRes, resRes] = await Promise.all([
        getProducts(merchant.id),
        getOrders(merchant.id),
        getReservations(merchant.id),
      ]);
      setProducts(prodRes.products);
      setOrders(ordRes.orders);
      setReservations(resRes.reservations);
      setOrderProductId((prev) => {
        if (prev && prodRes.products.some((p) => p.id === prev)) return prev;
        return prodRes.products[0]?.id || '';
      });
      setResProductId((prev) => {
        if (prev && prodRes.products.some((p) => p.id === prev)) return prev;
        return prodRes.products[0]?.id || '';
      });
    } finally {
      setLoadingData(false);
    }
  }, [merchant.id]);

  useEffect(() => {
    loadAllData();
  }, [loadAllData]);

  useEffect(() => {
    if (view === 'tienda' && !merchant.suspended) {
      getPublicStorePreview(merchant, products).then(setPublicPreview);
    }
  }, [view, merchant, products]);

  const handleRefreshAll = async () => {
    setRefreshing(true);
    await Promise.all([loadAllData(), onRefreshRate()]);
    setRefreshing(false);
  };

  const uniqueCustomersCount = useMemo(() => {
    const names = new Set<string>();
    orders.forEach((o) => names.add(o.customerName.trim().toLowerCase()));
    reservations.forEach((r) => names.add(r.customerName.trim().toLowerCase()));
    return names.size;
  }, [orders, reservations]);

  const totalSalesUsd = useMemo(() => {
    return orders.reduce((acc, o) => acc + Number(o.totalUsd || 0), 0);
  }, [orders]);

  const totalStockUnits = useMemo(() => {
    return products.reduce((acc, p) => acc + Math.max(0, Number(p.stock || 0)), 0);
  }, [products]);

  const lowStockCount = useMemo(() => {
    return products.filter((p) => p.stock <= 5).length;
  }, [products]);

  const activeReservationsCount = useMemo(() => {
    return reservations.filter((r) => r.status === 'Pendiente' || r.status === 'Confirmada').length;
  }, [reservations]);

  const sevenDayBars = useMemo(() => {
    const days: {
      label: string;
      total: number;
      ordersCount: number;
      reservationsCount: number;
    }[] = [];
    const now = new Date();
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(now.getDate() - i);
      const isoDay = d.toISOString().slice(0, 10);
      const dayLabel = d.toLocaleDateString('es-VE', { weekday: 'short' });
      const dayOrders = orders.filter((o) => o.createdAt.slice(0, 10) === isoDay);
      const dayReservations = reservations.filter((r) => r.createdAt.slice(0, 10) === isoDay);
      const sum = dayOrders.reduce((acc, o) => acc + Number(o.totalUsd || 0), 0);
      days.push({
        label: dayLabel.replace('.', ''),
        total: sum,
        ordersCount: dayOrders.length,
        reservationsCount: dayReservations.length,
      });
    }
    const maxVal = Math.max(...days.map((x) => x.total), 1);
    const maxCount = Math.max(...days.map((x) => Math.max(x.ordersCount, x.reservationsCount)), 1);
    return days.map((d) => ({
      ...d,
      pct: d.total > 0 ? Math.max(12, Math.round((d.total / maxVal) * 100)) : 6,
      ordPct: d.ordersCount > 0 ? Math.max(14, Math.round((d.ordersCount / maxCount) * 100)) : 6,
      resPct:
        d.reservationsCount > 0 ? Math.max(14, Math.round((d.reservationsCount / maxCount) * 100)) : 6,
    }));
  }, [orders, reservations]);

  const orderStatusBreakdown = useMemo(() => {
    const total = Math.max(orders.length, 1);
    return ORDER_STATUSES.map((status) => {
      const count = orders.filter((o) => o.status === status).length;
      return {
        status,
        count,
        pct: Math.round((count / total) * 100),
      };
    });
  }, [orders]);

  const reservationStatusBreakdown = useMemo(() => {
    const total = Math.max(reservations.length, 1);
    return RESERVATION_STATUSES.map((status) => {
      const count = reservations.filter((r) => r.status === status).length;
      return {
        status,
        count,
        pct: Math.round((count / total) * 100),
      };
    });
  }, [reservations]);

  const productHealthBars = useMemo(() => {
    const orderQtyByProduct = new Map<string, number>();
    for (const o of orders) {
      for (const it of o.items) {
        orderQtyByProduct.set(it.productId, (orderQtyByProduct.get(it.productId) || 0) + it.quantity);
      }
    }
    const resQtyByProduct = new Map<string, number>();
    for (const r of reservations) {
      if (r.status !== 'Cancelada') {
        resQtyByProduct.set(r.productId, (resQtyByProduct.get(r.productId) || 0) + r.quantity);
      }
    }
    const maxStock = Math.max(...products.map((p) => p.stock), 1);
    return products.slice(0, 6).map((p) => ({
      id: p.id,
      name: p.name,
      stock: p.stock,
      ordered: orderQtyByProduct.get(p.id) || 0,
      reserved: resQtyByProduct.get(p.id) || 0,
      stockPct: p.stock > 0 ? Math.max(8, Math.round((p.stock / maxStock) * 100)) : 4,
    }));
  }, [products, orders, reservations]);

  const customerSummaries = useMemo(() => {
    type CustomerAcc = {
      key: string;
      customerName: string;
      ordersCount: number;
      reservationsCount: number;
      totalSpentUsd: number;
      addresses: Set<string>;
      phones: Set<string>;
      items: Map<string, number>;
      lastActivityAt: string;
    };
    const map = new Map<string, CustomerAcc>();

    const ensure = (rawName: string, createdAt: string) => {
      const clean = rawName.trim() || 'Cliente';
      const key = clean.toLowerCase();
      let entry = map.get(key);
      if (!entry) {
        entry = {
          key,
          customerName: clean,
          ordersCount: 0,
          reservationsCount: 0,
          totalSpentUsd: 0,
          addresses: new Set<string>(),
          phones: new Set<string>(),
          items: new Map<string, number>(),
          lastActivityAt: createdAt,
        };
        map.set(key, entry);
      } else if (createdAt > entry.lastActivityAt) {
        entry.lastActivityAt = createdAt;
      }
      return entry;
    };

    for (const o of orders) {
      const entry = ensure(o.customerName, o.createdAt);
      entry.ordersCount += 1;
      entry.totalSpentUsd += Number(o.totalUsd || 0);
      if (o.deliveryAddress) entry.addresses.add(o.deliveryAddress);
      for (const it of o.items) {
        entry.items.set(it.name, (entry.items.get(it.name) || 0) + it.quantity);
      }
    }

    for (const r of reservations) {
      const entry = ensure(r.customerName, r.createdAt);
      entry.reservationsCount += 1;
      if (r.customerPhone) entry.phones.add(r.customerPhone);
      entry.items.set(
        `${r.productName} (res.)`,
        (entry.items.get(`${r.productName} (res.)`) || 0) + r.quantity
      );
    }

    return Array.from(map.values())
      .map((entry) => ({
        key: entry.key,
        customerName: entry.customerName,
        ordersCount: entry.ordersCount,
        reservationsCount: entry.reservationsCount,
        totalSpentUsd: Number(entry.totalSpentUsd.toFixed(2)),
        addresses: Array.from(entry.addresses),
        phones: Array.from(entry.phones),
        items: Array.from(entry.items.entries()),
        lastActivityAt: entry.lastActivityAt,
      }))
      .sort((a, b) => b.totalSpentUsd - a.totalSpentUsd || b.ordersCount - a.ordersCount);
  }, [orders, reservations]);

  const handleSaveStoreDelivery = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingStore(true);
    setStoreMsg(null);
    try {
      const res = await updateProfile({
        address,
        deliveryEnabled,
        location: storeLocation || undefined,
      });
      onMerchantUpdated(res.merchant);
      setStoreMsg({
        type: 'success',
        text: 'Dirección, ubicación en mapa y delivery guardados en Firestore.',
      });
    } catch (err) {
      setStoreMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo actualizar la tienda.',
      });
    } finally {
      setSavingStore(false);
    }
  };

  const handleCreateOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    const product = products.find((p) => p.id === orderProductId);
    if (!product) return;
    setCreatingOrder(true);
    setOrderMsg(null);
    try {
      await createOrder({
        merchantId: merchant.id,
        customerName: orderCustomer,
        deliveryAddress: orderAddress,
        product,
        quantity: orderQty,
      });
      setOrderCustomer('');
      setOrderAddress('');
      setOrderQty(1);
      setShowOrderForm(false);
      setOrderMsg({ type: 'success', text: 'Pedido registrado correctamente.' });
      await loadAllData();
    } catch (err) {
      setOrderMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo registrar el pedido.',
      });
    } finally {
      setCreatingOrder(false);
    }
  };

  const handleStatusChange = async (orderId: string, nextStatus: OrderStatus) => {
    setOrderMsg(null);
    try {
      await updateOrderStatus(orderId, nextStatus);
      setOrders((prev) => prev.map((o) => (o.id === orderId ? { ...o, status: nextStatus } : o)));
    } catch (err) {
      setOrderMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo actualizar el estado del pedido.',
      });
    }
  };

  const handleCreateReservation = async (e: React.FormEvent) => {
    e.preventDefault();
    const product = products.find((p) => p.id === resProductId);
    if (!product) return;
    setCreatingReservation(true);
    setOrderMsg(null);
    try {
      await createReservation({
        merchantId: merchant.id,
        storeSlug: merchant.slug,
        customerName: resCustomer,
        customerPhone: resPhone,
        notes: resNotes,
        product,
        quantity: resQty,
        pickupDate: resPickupDate,
      });
      setResCustomer('');
      setResPhone('');
      setResNotes('');
      setResQty(1);
      setShowReservationForm(false);
      setOrderMsg({ type: 'success', text: 'Reserva registrada correctamente.' });
      await loadAllData();
    } catch (err) {
      setOrderMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo registrar la reserva.',
      });
    } finally {
      setCreatingReservation(false);
    }
  };

  const handleReservationStatusChange = async (
    reservationId: string,
    nextStatus: ReservationStatus
  ) => {
    setOrderMsg(null);
    try {
      await updateReservationStatus(reservationId, nextStatus);
      setReservations((prev) =>
        prev.map((r) => (r.id === reservationId ? { ...r, status: nextStatus } : r))
      );
    } catch (err) {
      setOrderMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo actualizar el estado de la reserva.',
      });
    }
  };

  const navItems: {
    id: DashboardView;
    label: string;
    desc: string;
    stat: string;
    icon: React.ReactNode;
  }[] = [
    {
      id: 'inicio',
      label: 'Inicio',
      desc: 'Gráficas de ventas, stock y reservas',
      stat: loadingData ? '—' : `$${totalSalesUsd.toFixed(2)} USD`,
      icon: <Home className="w-4 h-4 shrink-0" />,
    },
    ...(!merchant.verified
      ? [
          {
            id: 'verificacion' as const,
            label: 'Verificar cuenta',
            desc: 'Cédula, RIF y videollamada con IA',
            stat: 'Pendiente por verificar',
            icon: <ShieldAlert className="w-4 h-4 shrink-0" />,
          },
        ]
      : []),
    {
      id: 'productos',
      label: 'Productos',
      desc: merchant.docType === 'RIF' ? 'Stock, fotos propias o Google' : 'Stock y 7 opciones de Google',
      stat: loadingData ? '—' : `${products.length} productos · ${totalStockUnits} uds.`,
      icon: <ShoppingBag className="w-4 h-4 shrink-0" />,
    },
    {
      id: 'pedidos',
      label: 'Pedidos y clientes',
      desc: 'Pedidos, resumen por cliente y reservas',
      stat: loadingData ? '—' : `${orders.length} ped. · ${reservations.length} res.`,
      icon: <Package className="w-4 h-4 shrink-0" />,
    },
    {
      id: 'tienda',
      label: 'Mi tienda y delivery',
      desc: 'Mapa en Venezuela y vista pública',
      stat: storeLocation ? 'Ubicación VE fijada' : 'Pendiente mapa',
      icon: <Store className="w-4 h-4 shrink-0" />,
    },
    {
      id: 'configuracion',
      label: 'Configuración',
      desc: 'Perfil, Secret Key QR y cuenta',
      stat: merchant.suspended ? 'Suspendida' : 'Tienda activa',
      icon: <Settings className="w-4 h-4 shrink-0" />,
    },
    ...(merchant.isAdmin
      ? [
          {
            id: 'admin' as const,
            label:
              waitingSupportCount > 0
                ? `Admin (${waitingSupportCount} esperando)`
                : 'Consola Admin',
            desc: 'Soporte humano, verificaciones, baneos e IA técnica',
            stat:
              waitingSupportCount > 0
                ? `${waitingSupportCount} chat(s) en espera`
                : 'Administrador activo',
            icon: <ShieldCheck className="w-4 h-4 shrink-0" />,
          },
        ]
      : []),
  ];

  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-screen bg-slate-50 flex flex-col lg:flex-row">
        {/* Desktop Sidebar */}
        <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-slate-950 text-slate-200 border-r border-slate-800">
          <div className="px-5 py-5 border-b border-slate-800 flex items-center gap-3">
            <img
              src="./assets/aistudio/favicon_36039323.jpeg"
              alt="Logo AlExpressVE"
              className="w-10 h-10 rounded-xl object-cover border border-slate-700 shrink-0"
            />
            <div className="min-w-0">
              <div className="font-display text-lg font-extrabold tracking-tight text-white">
                AlExpress<span className="text-rose-500">VE</span>
              </div>
              <p className="text-xs text-slate-400 truncate">
                {merchant.storeName} · {merchant.docNumber}
              </p>
            </div>
          </div>

          <nav className="flex-1 px-3 py-4 space-y-1">
            {navItems.map((item) => {
              const active = view === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => toggleView(item.id)}
                  className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    active
                      ? 'bg-rose-600 text-white shadow-sm'
                      : 'text-slate-300 hover:bg-slate-900 hover:text-white'
                  }`}
                >
                  {item.icon}
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="p-4 border-t border-slate-800 space-y-3">
            <div className="text-xs text-slate-400 space-y-1">
              <p className="font-semibold text-slate-200 truncate">{merchant.storeName}</p>
              <p className="truncate">
                {merchant.docType} · {merchant.docType === 'RIF' ? 'Foto libre' : '7 opciones Google'}
              </p>
              <p className="text-[11px] text-emerald-400 font-medium">Operación exclusiva Venezuela</p>
            </div>
            <button
              type="button"
              onClick={onLogout}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-xs font-semibold text-rose-300 transition-colors cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Cerrar sesión
            </button>
          </div>
        </aside>

        {/* Main Content Area */}
        <div className="flex-1 lg:pl-64 flex flex-col min-w-0 pb-20 lg:pb-0">
          <header className="bg-white border-b border-slate-200 px-4 sm:px-6 lg:px-8 py-3.5 sticky top-0 z-20">
            <div className="max-w-6xl mx-auto flex items-center justify-between gap-4">
              <div className="flex items-center gap-2.5 min-w-0">
                <img
                  src="./assets/aistudio/favicon_36039323.jpeg"
                  alt="AlExpressVE"
                  className="lg:hidden w-8 h-8 rounded-lg object-cover border border-slate-200 shrink-0"
                />
                <span className="lg:hidden font-display text-lg font-extrabold text-slate-950 whitespace-nowrap">
                  AlExpress<span className="text-rose-600">VE</span>
                </span>
                <span className="hidden lg:inline text-sm text-slate-500 whitespace-nowrap">
                  Panel de vendedores /{' '}
                  <strong className="text-slate-900 font-semibold">
                    {view ? VIEW_LABELS[view] : 'Centro de comandos'}
                  </strong>
                </span>
              </div>

              <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
                {view !== null && (
                  <button
                    type="button"
                    onClick={() => setView(null)}
                    className="px-3 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Ocultar apartado
                  </button>
                )}
                {exchangeRate && exchangeRate.rate > 0 && (
                  <span className="hidden sm:inline text-xs font-mono text-slate-600 tabular-nums whitespace-nowrap">
                    1 USD ≈ {exchangeRate.rate.toLocaleString('es-VE', { maximumFractionDigits: 2 })} VES ({exchangeRate.source}) ·{' '}
                    {new Date(exchangeRate.updatedAt).toLocaleTimeString('es-VE', {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    })}
                  </span>
                )}
                <button
                  type="button"
                  onClick={handleRefreshAll}
                  disabled={refreshing}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                  Actualizar
                </button>
                <button
                  type="button"
                  onClick={onLogout}
                  className="lg:hidden inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-rose-700 bg-rose-50 hover:bg-rose-100 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Salir
                </button>
              </div>
            </div>
          </header>

          <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 lg:py-8">
            {merchant.suspended && (
              <div className="mb-5 p-4 rounded-2xl bg-red-50 border border-red-200 flex flex-wrap items-center justify-between gap-3 text-xs text-red-950">
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold">
                      {merchant.suspensionReason
                        ? 'Cuenta suspendida temporalmente por moderación'
                        : 'Tu tienda se encuentra suspendida'}
                    </p>
                    <p className="mt-0.5 text-red-800">
                      {merchant.suspensionReason || 'La tienda permanece oculta para clientes.'}
                      {merchant.suspendedUntil
                        ? ` · Hasta: ${new Date(merchant.suspendedUntil).toLocaleString('es-VE')}`
                        : ''}
                    </p>
                  </div>
                </div>
              </div>
            )}

            {merchant.isAdmin && waitingSupportCount > 0 && view !== 'admin' && (
              <div className="mb-5 p-4 rounded-2xl bg-slate-950 text-white border border-rose-500/40 flex flex-wrap items-center justify-between gap-3 shadow-md">
                <div className="flex items-center gap-3">
                  <span className="w-9 h-9 rounded-xl bg-rose-600 flex items-center justify-center shrink-0">
                    <Bell className="w-4 h-4 text-white" />
                  </span>
                  <div>
                    <p className="text-sm font-bold">
                      {waitingSupportCount}{' '}
                      {waitingSupportCount === 1
                        ? 'comercio solicita ayuda humana en vivo'
                        : 'comercios solicitan ayuda humana en vivo'}
                    </p>
                    <p className="text-xs text-slate-300">
                      La IA está pausada esperando que un administrador atienda el chat.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setView('admin')}
                  className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Headset className="w-4 h-4" />
                  Atender ahora
                </button>
              </div>
            )}

            {/* Centro de Comandos cuando los apartados están ocultos */}
            {view === null && (
              <div className="space-y-6">
                <section className="rounded-3xl bg-slate-950 text-white p-6 sm:p-8 flex flex-col md:flex-row md:items-center justify-between gap-6 border border-slate-800 shadow-lg">
                  <div className="flex items-center gap-4">
                    <img
                      src="./assets/aistudio/favicon_36039323.jpeg"
                      alt={merchant.storeName}
                      className="w-16 h-16 rounded-2xl object-cover border border-slate-700 shrink-0"
                    />
                    <div>
                      <p
                        className={`text-xs font-semibold inline-flex items-center gap-1.5 ${
                          merchant.verified ? 'text-emerald-400' : 'text-amber-300'
                        }`}
                      >
                        {merchant.verified ? (
                          <>
                            <BadgeCheck className="w-4 h-4" />
                            Cuenta verificada en Venezuela · {merchant.docNumber}
                          </>
                        ) : (
                          <>
                            <ShieldAlert className="w-4 h-4" />
                            Cuenta no verificada aún · {merchant.docNumber}
                          </>
                        )}
                      </p>
                      <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-white mt-0.5">
                        {merchant.storeName}
                      </h1>
                      <p className="text-xs sm:text-sm text-slate-300 mt-1">
                        {merchant.verified
                          ? 'Apartados ocultos por defecto. Presiona cualquiera abajo para abrirlo y ocultar el anterior.'
                          : 'Completa el apartado "Verificar cuenta" para mostrar tu insignia verificada ante los clientes.'}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 shrink-0">
                    {!merchant.verified && (
                      <button
                        type="button"
                        onClick={() => setView('verificacion')}
                        className="px-4 py-2.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-extrabold cursor-pointer whitespace-nowrap"
                      >
                        Verificar cuenta ahora
                      </button>
                    )}
                    {merchant.location && (
                      <div className="p-3.5 rounded-2xl bg-slate-900 border border-slate-800 text-xs shrink-0">
                        <p className="text-slate-400 flex items-center gap-1.5">
                          <MapPin className="w-3.5 h-3.5 text-rose-400" />
                          Ubicación registrada (VE)
                        </p>
                        <p className="mt-1 font-mono font-bold text-white tabular-nums">
                          {formatCoords(merchant.location.lat, merchant.location.lng)}
                        </p>
                      </div>
                    )}
                  </div>
                </section>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {navItems.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => toggleView(item.id)}
                      className="group p-5 rounded-2xl border border-slate-200 bg-white hover:border-rose-400 hover:shadow-md text-left transition-all flex flex-col justify-between gap-4 cursor-pointer"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <span className="p-3 rounded-xl bg-rose-50 border border-rose-100 text-rose-600 group-hover:bg-rose-600 group-hover:text-white transition-colors shrink-0">
                          {item.icon}
                        </span>
                        <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-rose-600 group-hover:translate-x-0.5 transition-all" />
                      </div>
                      <div>
                        <p className="font-display font-bold text-base text-slate-950">{item.label}</p>
                        <p className="text-xs text-slate-500 mt-1">{item.desc}</p>
                      </div>
                      <p className="text-xs font-mono font-semibold text-slate-800 pt-3 border-t border-slate-100 tabular-nums">
                        {item.stat}
                      </p>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <AnimatePresence mode="wait">
              {/* APARTADO 1: INICIO */}
              {view === 'inicio' && (
                <motion.div
                  key="inicio"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.18 }}
                  className="space-y-6"
                >
                  <div className="bg-white border border-slate-200 rounded-2xl p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
                    <div>
                      <p className="text-xs font-semibold text-rose-600">
                        Tu espacio de comercio · {merchant.docType === 'RIF' ? 'Empresa con RIF' : 'Comercio con Cédula'}
                      </p>
                      <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-slate-950 mt-1">
                        Hola, {merchant.storeName}
                      </h1>
                      <p className="text-sm text-slate-600 mt-1 max-w-2xl">{merchant.description}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setView('productos')}
                      className="px-4 py-2.5 bg-rose-600 hover:bg-rose-700 text-white text-sm font-bold rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Publicar producto
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                    <article className="bg-white border border-slate-200 rounded-2xl p-5">
                      <p className="text-xs font-semibold text-slate-500">Ventas registradas</p>
                      <p className="mt-2 text-3xl font-extrabold text-emerald-700 tabular-nums">
                        {loadingData
                          ? '—'
                          : `$${totalSalesUsd.toLocaleString('es-VE', {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })}`}
                      </p>
                      <p className="mt-1 text-xs text-slate-500 tabular-nums">
                        {exchangeRate && exchangeRate.rate > 0
                          ? `1 USD ≈ ${exchangeRate.rate.toLocaleString('es-VE', { maximumFractionDigits: 2 })} VES`
                          : 'Tasa BCV pendiente'}
                      </p>
                    </article>

                    <article className="bg-white border border-slate-200 rounded-2xl p-5">
                      <p className="text-xs font-semibold text-slate-500">Pedidos y clientes</p>
                      <p className="mt-2 text-3xl font-extrabold text-slate-950 tabular-nums">
                        {loadingData ? '—' : orders.length}
                      </p>
                      <p className="mt-1 text-xs text-slate-500 tabular-nums">
                        {loadingData ? '—' : `${uniqueCustomersCount} clientes únicos`}
                      </p>
                    </article>

                    <article className="bg-white border border-slate-200 rounded-2xl p-5">
                      <p className="text-xs font-semibold text-slate-500">Reservas registradas</p>
                      <p className="mt-2 text-3xl font-extrabold text-slate-950 tabular-nums">
                        {loadingData ? '—' : reservations.length}
                      </p>
                      <p className="mt-1 text-xs text-slate-500 tabular-nums">
                        {loadingData ? '—' : `${activeReservationsCount} pendientes o confirmadas`}
                      </p>
                    </article>

                    <article className="bg-white border border-slate-200 rounded-2xl p-5">
                      <p className="text-xs font-semibold text-slate-500">Inventario disponible</p>
                      <p className="mt-2 text-3xl font-extrabold text-slate-950 tabular-nums">
                        {loadingData ? '—' : totalStockUnits}
                      </p>
                      <p className="mt-1 text-xs text-slate-500 tabular-nums">
                        {loadingData
                          ? '—'
                          : `${products.length} productos · ${lowStockCount} con stock bajo`}
                      </p>
                    </article>
                  </div>

                  {/* Gráficas principales del vendedor */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    <section className="bg-white border border-slate-200 rounded-2xl p-6">
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-slate-100">
                        <div className="flex items-center gap-2">
                          <TrendingUp className="w-4 h-4 text-rose-600 shrink-0" />
                          <div>
                            <h2 className="font-display text-lg font-bold text-slate-950">
                              Ingresos por ventas (últimos 7 días)
                            </h2>
                            <p className="text-xs text-slate-500">
                              Facturación diaria estimada en USD.
                            </p>
                          </div>
                        </div>
                        <span className="text-xs font-mono text-slate-500 tabular-nums">USD</span>
                      </div>

                      <div className="mt-6 grid grid-cols-7 gap-3 h-44 items-end pt-4">
                        {sevenDayBars.map((bar) => (
                          <div key={bar.label} className="h-full flex flex-col justify-end items-center gap-2">
                            <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                              {bar.total > 0 ? `$${bar.total.toFixed(0)}` : '0'}
                            </span>
                            <div
                              className="w-full max-w-[36px] rounded-t-lg bg-rose-600 transition-all"
                              style={{ height: `${bar.pct}%` }}
                            />
                            <span className="text-xs font-semibold text-slate-600 capitalize">
                              {bar.label}
                            </span>
                          </div>
                        ))}
                      </div>
                    </section>

                    <section className="bg-white border border-slate-200 rounded-2xl p-6">
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-slate-100">
                        <div className="flex items-center gap-2">
                          <BarChart3 className="w-4 h-4 text-emerald-600 shrink-0" />
                          <div>
                            <h2 className="font-display text-lg font-bold text-slate-950">
                              Pedidos vs. Reservas (últimos 7 días)
                            </h2>
                            <p className="text-xs text-slate-500">
                              Volumen diario de solicitudes recibidas.
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-3 text-[11px] font-semibold">
                          <span className="inline-flex items-center gap-1 text-slate-700">
                            <span className="w-2.5 h-2.5 rounded-xs bg-slate-900 inline-block" />
                            Pedidos
                          </span>
                          <span className="inline-flex items-center gap-1 text-emerald-800">
                            <span className="w-2.5 h-2.5 rounded-xs bg-emerald-600 inline-block" />
                            Reservas
                          </span>
                        </div>
                      </div>

                      <div className="mt-6 grid grid-cols-7 gap-3 h-44 items-end pt-4">
                        {sevenDayBars.map((bar) => (
                          <div key={bar.label} className="h-full flex flex-col justify-end items-center gap-2">
                            <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                              {bar.ordersCount}/{bar.reservationsCount}
                            </span>
                            <div className="w-full flex items-end justify-center gap-1 h-28">
                              <div
                                className="w-3.5 rounded-t-md bg-slate-900 transition-all"
                                style={{ height: `${bar.ordPct}%` }}
                                title={`${bar.ordersCount} pedidos`}
                              />
                              <div
                                className="w-3.5 rounded-t-md bg-emerald-600 transition-all"
                                style={{ height: `${bar.resPct}%` }}
                                title={`${bar.reservationsCount} reservas`}
                              />
                            </div>
                            <span className="text-xs font-semibold text-slate-600 capitalize">
                              {bar.label}
                            </span>
                          </div>
                        ))}
                      </div>
                    </section>
                  </div>

                  {/* Desglose por estado e inventario */}
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                    <section className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
                      <div>
                        <h2 className="font-display text-lg font-bold text-slate-950">
                          Estado de pedidos y reservas
                        </h2>
                        <p className="text-xs text-slate-500 mt-0.5">
                          Proporción actual de atención a clientes.
                        </p>
                      </div>

                      <div className="space-y-3">
                        <p className="text-xs font-bold text-slate-700">Pedidos ({orders.length})</p>
                        {orderStatusBreakdown.map((item) => (
                          <div key={item.status} className="space-y-1">
                            <div className="flex justify-between text-xs">
                              <span className="font-medium text-slate-700">{item.status}</span>
                              <span className="font-mono text-slate-600 tabular-nums">
                                {item.count} ({item.pct}%)
                              </span>
                            </div>
                            <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                              <div
                                className="h-full bg-rose-600 rounded-full"
                                style={{ width: `${item.pct}%` }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>

                      <div className="pt-4 border-t border-slate-100 space-y-3">
                        <p className="text-xs font-bold text-slate-700">
                          Reservas ({reservations.length})
                        </p>
                        {reservationStatusBreakdown.map((item) => (
                          <div key={item.status} className="space-y-1">
                            <div className="flex justify-between text-xs">
                              <span className="font-medium text-slate-700">{item.status}</span>
                              <span className="font-mono text-slate-600 tabular-nums">
                                {item.count} ({item.pct}%)
                              </span>
                            </div>
                            <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                              <div
                                className="h-full bg-emerald-600 rounded-full"
                                style={{ width: `${item.pct}%` }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    </section>

                    <section className="lg:col-span-7 bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                        <div>
                          <h2 className="font-display text-lg font-bold text-slate-950">
                            Salud de inventario por producto
                          </h2>
                          <p className="text-xs text-slate-500 mt-0.5">
                            Unidades disponibles frente a pedidos y reservas acumuladas.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setView('productos')}
                          className="text-xs font-bold text-rose-700 hover:underline cursor-pointer whitespace-nowrap"
                        >
                          Editar stock (lápiz)
                        </button>
                      </div>

                      {productHealthBars.length === 0 ? (
                        <p className="text-sm text-slate-500 py-8 text-center">
                          Publica productos para ver el análisis de stock y demanda.
                        </p>
                      ) : (
                        <div className="space-y-3.5">
                          {productHealthBars.map((item) => (
                            <div key={item.id} className="space-y-1.5">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                <span className="font-bold text-slate-900 truncate max-w-xs">
                                  {item.name}
                                </span>
                                <span className="font-mono text-slate-600 tabular-nums">
                                  {item.stock === 0 ? (
                                    <span className="text-rose-700 font-bold">Agotado (0 uds.)</span>
                                  ) : (
                                    `${item.stock} uds.`
                                  )}{' '}
                                  · {item.ordered} ped. · {item.reserved} res.
                                </span>
                              </div>
                              <div className="h-2.5 rounded-full bg-slate-100 overflow-hidden">
                                <div
                                  className={`h-full rounded-full ${
                                    item.stock === 0
                                      ? 'bg-rose-600'
                                      : item.stock <= 5
                                        ? 'bg-amber-500'
                                        : 'bg-slate-900'
                                  }`}
                                  style={{ width: `${item.stockPct}%` }}
                                />
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </section>
                  </div>
                </motion.div>
              )}

              {/* APARTADO OPCIONAL: VERIFICAR CUENTA (solo mientras no esté verificada) */}
              {view === 'verificacion' && !merchant.verified && (
                <motion.div
                  key="verificacion"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.18 }}
                >
                  <IdentityVerificationPanel
                    merchant={merchant}
                    onMerchantUpdated={onMerchantUpdated}
                  />
                </motion.div>
              )}

              {/* APARTADO 2: PRODUCTOS */}
              {view === 'productos' && (
                <motion.div
                  key="productos"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.18 }}
                >
                  <ProductStudio
                    merchant={merchant}
                    exchangeRate={exchangeRate}
                    products={products}
                    onProductsChanged={loadAllData}
                  />
                </motion.div>
              )}

              {/* APARTADO 3: PEDIDOS, POR CLIENTE Y RESERVAS */}
              {view === 'pedidos' && (
                <motion.div
                  key="pedidos"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.18 }}
                  className="space-y-6"
                >
                  <div className="bg-white border border-slate-200 rounded-2xl p-6">
                    <div className="flex flex-wrap items-center justify-between gap-4 pb-5 border-b border-slate-100">
                      <div>
                        <h2 className="font-display text-xl font-bold text-slate-950">
                          Pedidos, clientes y reservas
                        </h2>
                        <p className="text-sm text-slate-600 mt-0.5">
                          Administra entregas, revisa el historial agrupado por cliente y controla reservas de productos.
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {pedidosTab === 'orders' && products.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setShowOrderForm((s) => !s)}
                            className="inline-flex items-center gap-1.5 px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                          >
                            <Plus className="w-4 h-4" />
                            Registrar pedido
                          </button>
                        )}
                        {pedidosTab === 'reservations' && products.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setShowReservationForm((s) => !s)}
                            className="inline-flex items-center gap-1.5 px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                          >
                            <CalendarClock className="w-4 h-4" />
                            Registrar reserva
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Subpestañas */}
                    <div className="mt-4 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => setPedidosTab('orders')}
                        className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold border transition-colors whitespace-nowrap cursor-pointer ${
                          pedidosTab === 'orders'
                            ? 'bg-rose-600 text-white border-rose-600'
                            : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        <Package className="w-3.5 h-3.5" />
                        Pedidos ({orders.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setPedidosTab('customers')}
                        className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold border transition-colors whitespace-nowrap cursor-pointer ${
                          pedidosTab === 'customers'
                            ? 'bg-rose-600 text-white border-rose-600'
                            : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        <Users className="w-3.5 h-3.5" />
                        Por cliente ({customerSummaries.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setPedidosTab('reservations')}
                        className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold border transition-colors whitespace-nowrap cursor-pointer ${
                          pedidosTab === 'reservations'
                            ? 'bg-slate-900 text-white border-slate-900'
                            : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        <CalendarClock className="w-3.5 h-3.5" />
                        Reservas ({reservations.length})
                      </button>
                    </div>

                    {orderMsg && (
                      <div
                        role="status"
                        className={`mt-4 p-3 rounded-xl border text-xs font-semibold flex items-center gap-2 ${
                          orderMsg.type === 'success'
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                            : 'bg-red-50 border-red-200 text-red-900'
                        }`}
                      >
                        {orderMsg.type === 'success' ? (
                          <CheckCircle2 className="w-4 h-4 shrink-0" />
                        ) : (
                          <AlertCircle className="w-4 h-4 shrink-0" />
                        )}
                        <span>{orderMsg.text}</span>
                      </div>
                    )}

                    {/* SUBPESTAÑA 1: PEDIDOS */}
                    {pedidosTab === 'orders' && (
                      <>
                        {showOrderForm && products.length > 0 && (
                          <form
                            onSubmit={handleCreateOrder}
                            className="mt-5 p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-3"
                          >
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                              <div>
                                <label htmlFor="ord-cust" className="block text-xs font-semibold text-slate-700">
                                  Nombre del cliente
                                </label>
                                <input
                                  id="ord-cust"
                                  type="text"
                                  required
                                  value={orderCustomer}
                                  onChange={(e) => setOrderCustomer(e.target.value)}
                                  placeholder="Ej. María Gómez"
                                  className="mt-1 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                                />
                              </div>
                              <div>
                                <label htmlFor="ord-addr" className="block text-xs font-semibold text-slate-700">
                                  Dirección de entrega
                                </label>
                                <input
                                  id="ord-addr"
                                  type="text"
                                  required
                                  value={orderAddress}
                                  onChange={(e) => setOrderAddress(e.target.value)}
                                  placeholder="Ej. Urb. El Rosal, Caracas"
                                  className="mt-1 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                                />
                              </div>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                              <div className="sm:col-span-2">
                                <label htmlFor="ord-prod" className="block text-xs font-semibold text-slate-700">
                                  Producto
                                </label>
                                <select
                                  id="ord-prod"
                                  value={orderProductId}
                                  onChange={(e) => setOrderProductId(e.target.value)}
                                  className="mt-1 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                                >
                                  {products.map((p) => (
                                    <option key={p.id} value={p.id}>
                                      {p.name} (${(p.priceUsd ?? p.price).toFixed(2)} · Stock: {p.stock})
                                    </option>
                                  ))}
                                </select>
                              </div>
                              <div>
                                <label htmlFor="ord-qty" className="block text-xs font-semibold text-slate-700">
                                  Cantidad
                                </label>
                                <input
                                  id="ord-qty"
                                  type="number"
                                  min={1}
                                  max={99}
                                  value={orderQty}
                                  onChange={(e) => setOrderQty(Math.max(1, Number(e.target.value) || 1))}
                                  className="mt-1 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg tabular-nums"
                                />
                              </div>
                            </div>
                            <div className="flex justify-end gap-2 pt-1">
                              <button
                                type="button"
                                onClick={() => setShowOrderForm(false)}
                                className="px-3 py-2 text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
                              >
                                Cancelar
                              </button>
                              <button
                                type="submit"
                                disabled={creatingOrder}
                                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-lg cursor-pointer"
                              >
                                {creatingOrder ? 'Guardando...' : 'Guardar pedido'}
                              </button>
                            </div>
                          </form>
                        )}

                        <div className="mt-6 space-y-3">
                          {orders.length === 0 ? (
                            <div className="py-10 text-center text-sm text-slate-500">
                              Aún no hay pedidos registrados.{' '}
                              {products.length === 0
                                ? 'Publica primero un producto en el apartado Productos.'
                                : 'Puedes registrar un pedido recibido usando el botón superior.'}
                            </div>
                          ) : (
                            orders.map((order) => (
                              <article
                                key={order.id}
                                className="border border-slate-200 rounded-xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-4"
                              >
                                <div className="space-y-1">
                                  <div className="flex items-center gap-2 text-xs text-slate-500 font-mono">
                                    <span>Pedido #{order.id.slice(0, 8)}</span>
                                    <span aria-hidden="true">·</span>
                                    <span>{new Date(order.createdAt).toLocaleString('es-VE')}</span>
                                  </div>
                                  <p className="font-bold text-slate-900">{order.customerName}</p>
                                  <p className="text-xs text-slate-600">
                                    Entrega (privada): {order.deliveryAddress}
                                  </p>
                                  <p className="text-xs text-slate-700 pt-1">
                                    {order.items.map((it) => `${it.name} × ${it.quantity}`).join(', ')}
                                  </p>
                                </div>

                                <div className="flex items-center gap-4 shrink-0">
                                  <div className="text-right">
                                    <p className="text-lg font-extrabold text-slate-900 tabular-nums">
                                      ${order.totalUsd.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                    </p>
                                    <p className="text-[11px] text-slate-500 tabular-nums">Comisión 20%: ${(order.totalUsd * 0.2).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
                                    <p className="text-xs font-bold text-emerald-700 tabular-nums">Tu 80%: ${(order.totalUsd * 0.8).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
                                  </div>
                                  <select
                                    aria-label="Cambiar estado del pedido"
                                    value={order.status}
                                    onChange={(e) => handleStatusChange(order.id, e.target.value as OrderStatus)}
                                    className="px-3 py-1.5 text-xs font-semibold bg-white border border-slate-300 rounded-lg"
                                  >
                                    {ORDER_STATUSES.map((st) => (
                                      <option key={st} value={st}>
                                        {st}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              </article>
                            ))
                          )}
                        </div>
                      </>
                    )}

                    {/* SUBPESTAÑA 2: PEDIDOS POR CLIENTE */}
                    {pedidosTab === 'customers' && (
                      <div className="mt-6 space-y-3">
                        {customerSummaries.length === 0 ? (
                          <div className="py-10 text-center text-sm text-slate-500">
                            Aún no hay compradores registrados en pedidos o reservas.
                          </div>
                        ) : (
                          customerSummaries.map((cust) => (
                            <article
                              key={cust.key}
                              className="border border-slate-200 rounded-xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-4 bg-slate-50/40"
                            >
                              <div className="space-y-1.5">
                                <div className="flex flex-wrap items-center gap-2">
                                  <h3 className="font-bold text-base text-slate-950">{cust.customerName}</h3>
                                  <span className="text-xs font-mono text-slate-500 tabular-nums">
                                    · {cust.ordersCount} pedidos · {cust.reservationsCount} reservas
                                  </span>
                                </div>
                                {cust.addresses.length > 0 && (
                                  <p className="text-xs text-slate-600">
                                    Direcciones de despacho: {cust.addresses.join(' / ')}
                                  </p>
                                )}
                                {cust.phones.length > 0 && (
                                  <p className="text-xs font-mono text-slate-600">
                                    Teléfonos: {cust.phones.join(' · ')}
                                  </p>
                                )}
                                <p className="text-xs text-slate-700">
                                  Artículos:{' '}
                                  {cust.items.map(([name, qty]) => `${name} (${qty})`).join(', ')}
                                </p>
                              </div>

                              <div className="text-left md:text-right shrink-0 space-y-1">
                                <p className="text-xs font-semibold text-slate-500">Total comprado</p>
                                <p className="text-xl font-extrabold text-emerald-700 tabular-nums">
                                  $
                                  {cust.totalSpentUsd.toLocaleString('es-VE', {
                                    minimumFractionDigits: 2,
                                    maximumFractionDigits: 2,
                                  })}{' '}
                                  USD
                                </p>
                                <p className="text-[11px] font-mono text-slate-500 tabular-nums">
                                  Última actividad: {new Date(cust.lastActivityAt).toLocaleDateString('es-VE')}
                                </p>
                              </div>
                            </article>
                          ))
                        )}
                      </div>
                    )}

                    {/* SUBPESTAÑA 3: RESERVAS */}
                    {pedidosTab === 'reservations' && (
                      <>
                        {showReservationForm && products.length > 0 && (
                          <form
                            onSubmit={handleCreateReservation}
                            className="mt-5 p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-3"
                          >
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                              <div>
                                <label htmlFor="res-cust" className="block text-xs font-semibold text-slate-700">
                                  Nombre del cliente
                                </label>
                                <input
                                  id="res-cust"
                                  type="text"
                                  required
                                  value={resCustomer}
                                  onChange={(e) => setResCustomer(e.target.value)}
                                  placeholder="Ej. Luis Rodríguez"
                                  className="mt-1 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                                />
                              </div>
                              <div>
                                <label htmlFor="res-phone" className="block text-xs font-semibold text-slate-700">
                                  Teléfono VE (+58)
                                </label>
                                <input
                                  id="res-phone"
                                  type="tel"
                                  required
                                  value={resPhone}
                                  onChange={(e) => setResPhone(e.target.value)}
                                  placeholder="04141234567"
                                  className="mt-1 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                                />
                              </div>
                              <div>
                                <label htmlFor="res-date" className="block text-xs font-semibold text-slate-700">
                                  Fecha de retiro
                                </label>
                                <input
                                  id="res-date"
                                  type="date"
                                  required
                                  value={resPickupDate}
                                  onChange={(e) => setResPickupDate(e.target.value)}
                                  className="mt-1 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg tabular-nums"
                                />
                              </div>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                              <div className="sm:col-span-2">
                                <label htmlFor="res-prod" className="block text-xs font-semibold text-slate-700">
                                  Producto
                                </label>
                                <select
                                  id="res-prod"
                                  value={resProductId}
                                  onChange={(e) => setResProductId(e.target.value)}
                                  className="mt-1 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                                >
                                  {products.map((p) => (
                                    <option key={p.id} value={p.id}>
                                      {p.name} (${(p.priceUsd ?? p.price).toFixed(2)} · Stock: {p.stock})
                                    </option>
                                  ))}
                                </select>
                              </div>
                              <div>
                                <label htmlFor="res-qty" className="block text-xs font-semibold text-slate-700">
                                  Cantidad
                                </label>
                                <input
                                  id="res-qty"
                                  type="number"
                                  min={1}
                                  max={99}
                                  value={resQty}
                                  onChange={(e) => setResQty(Math.max(1, Number(e.target.value) || 1))}
                                  className="mt-1 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg tabular-nums"
                                />
                              </div>
                            </div>
                            <div>
                              <label htmlFor="res-notes" className="block text-xs font-semibold text-slate-700">
                                Notas (opcional)
                              </label>
                              <input
                                id="res-notes"
                                type="text"
                                value={resNotes}
                                onChange={(e) => setResNotes(e.target.value)}
                                placeholder="Ej. Retira después de las 3:00 PM"
                                className="mt-1 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                              />
                            </div>
                            <div className="flex justify-end gap-2 pt-1">
                              <button
                                type="button"
                                onClick={() => setShowReservationForm(false)}
                                className="px-3 py-2 text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
                              >
                                Cancelar
                              </button>
                              <button
                                type="submit"
                                disabled={creatingReservation}
                                className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-lg cursor-pointer"
                              >
                                {creatingReservation ? 'Guardando...' : 'Guardar reserva'}
                              </button>
                            </div>
                          </form>
                        )}

                        <div className="mt-6 space-y-3">
                          {reservations.length === 0 ? (
                            <div className="py-10 text-center text-sm text-slate-500">
                              Aún no tienes reservas registradas. Tus clientes pueden apartar productos desde tu tienda pública.
                            </div>
                          ) : (
                            reservations.map((res) => (
                              <article
                                key={res.id}
                                className="border border-slate-200 rounded-xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-4"
                              >
                                <div className="space-y-1">
                                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 font-mono">
                                    <span>Reserva #{res.id.slice(0, 8)}</span>
                                    <span aria-hidden="true">·</span>
                                    <span>Retiro: {res.pickupDate}</span>
                                    <span aria-hidden="true">·</span>
                                    <span>{res.customerPhone}</span>
                                  </div>
                                  <p className="font-bold text-slate-900">{res.customerName}</p>
                                  <p className="text-xs text-slate-700">
                                    {res.productName} × {res.quantity}
                                  </p>
                                  {res.notes && (
                                    <p className="text-xs text-slate-500">Nota: {res.notes}</p>
                                  )}
                                </div>

                                <div className="flex items-center gap-4 shrink-0">
                                  <span className="text-lg font-extrabold text-emerald-700 tabular-nums">
                                    $
                                    {res.totalUsd.toLocaleString('es-VE', {
                                      minimumFractionDigits: 2,
                                      maximumFractionDigits: 2,
                                    })}
                                  </span>
                                  <select
                                    aria-label="Cambiar estado de la reserva"
                                    value={res.status}
                                    onChange={(e) =>
                                      handleReservationStatusChange(
                                        res.id,
                                        e.target.value as ReservationStatus
                                      )
                                    }
                                    className="px-3 py-1.5 text-xs font-semibold bg-white border border-slate-300 rounded-lg"
                                  >
                                    {RESERVATION_STATUSES.map((st) => (
                                      <option key={st} value={st}>
                                        {st}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              </article>
                            ))
                          )}
                        </div>
                      </>
                    )}
                  </div>
                </motion.div>
              )}

              {/* APARTADO 4: MI TIENDA Y DELIVERY */}
              {view === 'tienda' && (
                <motion.div
                  key="tienda"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.18 }}
                  className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start"
                >
                  <section className="lg:col-span-7 bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
                    <div className="flex items-center gap-3">
                      <Truck className="w-5 h-5 text-rose-600 shrink-0" />
                      <div>
                        <h2 className="font-display text-xl font-bold text-slate-950">Mi tienda y delivery</h2>
                        <p className="text-xs text-slate-500">
                          Actualiza tu dirección, ubicación exacta en Venezuela y disponibilidad de envíos.
                        </p>
                      </div>
                    </div>

                    <form onSubmit={handleSaveStoreDelivery} className="space-y-4">
                      <div>
                        <label htmlFor="store-addr" className="block text-sm font-semibold text-slate-800">
                          Dirección en Calle / Carrera / Avenida (visible para clientes)
                        </label>
                        <input
                          id="store-addr"
                          type="text"
                          value={address}
                          onChange={(e) => setAddress(e.target.value)}
                          placeholder="Ej. Carrera 19 con Calle 25, Centro, Barquisimeto"
                          className="mt-1.5 w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl"
                        />
                        <p className="mt-1 text-[11px] text-slate-500">
                          Tus coordenadas exactas se guardan en Firestore; al cliente se le muestra esta dirección comercial en calle/carrera/avenida.
                        </p>
                      </div>

                      <VenezuelaMapPicker
                        value={storeLocation}
                        onChange={setStoreLocation}
                        onAddressAnalyzed={(analysis) => setAddress(analysis.streetAddress)}
                        title="Pin de tu tienda en Google Maps (Venezuela)"
                      />

                      <label className="flex items-center gap-3 p-3.5 rounded-xl border border-slate-200 bg-slate-50 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={deliveryEnabled}
                          onChange={(e) => setDeliveryEnabled(e.target.checked)}
                          className="h-4 w-4 rounded border-slate-300 text-rose-600"
                        />
                        <span className="text-sm font-semibold text-slate-800">
                          Habilitar delivery propio para mis clientes
                        </span>
                      </label>

                      {storeMsg && (
                        <div
                          className={`p-3 rounded-lg border text-sm flex items-center gap-2 ${
                            storeMsg.type === 'success'
                              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                              : 'bg-red-50 border-red-200 text-red-900'
                          }`}
                        >
                          {storeMsg.type === 'success' ? (
                            <CheckCircle2 className="w-4 h-4 shrink-0" />
                          ) : (
                            <AlertCircle className="w-4 h-4 shrink-0" />
                          )}
                          <span>{storeMsg.text}</span>
                        </div>
                      )}

                      <button
                        type="submit"
                        disabled={savingStore}
                        className="px-5 py-2.5 bg-rose-600 hover:bg-rose-700 text-white text-sm font-bold rounded-xl cursor-pointer"
                      >
                        {savingStore ? 'Guardando...' : 'Guardar configuración de tienda'}
                      </button>
                    </form>
                  </section>

                  <section className="lg:col-span-5 bg-slate-950 text-white rounded-2xl p-6 space-y-4">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Eye className="w-4 h-4 text-amber-300" />
                        <h3 className="font-display text-lg font-bold">Vista previa en App de Clientes</h3>
                      </div>
                      <span className="text-xs font-mono text-slate-400">/{merchant.slug}</span>
                    </div>

                    <p className="text-xs text-slate-300">
                      Así verán tu tienda los compradores. El nombre del vendedor (
                      <span className="text-amber-300 font-semibold">{merchant.sellerName}</span>) y las coordenadas brutas no se muestran como texto en el perfil público.
                    </p>

                    {merchant.suspended ? (
                      <div className="p-4 rounded-xl bg-slate-900 border border-slate-800 text-sm text-amber-300">
                        Tienda suspendida temporalmente: no visible para clientes.
                      </div>
                    ) : publicPreview ? (
                      <div className="bg-white text-slate-900 rounded-xl p-4 space-y-3">
                        <div className="flex items-center gap-3">
                          <img
                            src={publicPreview.logoUrl || './assets/aistudio/favicon_36039323.jpeg'}
                            alt={publicPreview.storeName}
                            className="h-12 w-12 rounded-xl object-cover border border-slate-200 shrink-0"
                          />
                          <div className="min-w-0">
                            <h4 className="font-bold text-slate-950 truncate">{publicPreview.storeName}</h4>
                            <p className="text-xs text-slate-500 truncate">
                              {publicPreview.deliveryEnabled ? 'Delivery disponible' : 'Retiro en tienda'} ·{' '}
                              <span
                                className={
                                  publicPreview.verified
                                    ? 'text-emerald-700 font-semibold'
                                    : 'text-amber-700 font-semibold'
                                }
                              >
                                {publicPreview.verified ? 'Cuenta verificada' : 'No verificada aún'}
                              </span>
                            </p>
                          </div>
                        </div>
                        <p className="text-xs text-slate-600">{publicPreview.description}</p>
                        <p className="text-xs text-slate-700 flex items-center gap-1.5">
                          <MapPin className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                          <span>{publicPreview.address || 'Dirección comercial en Venezuela'}</span>
                        </p>
                        {publicPreview.website && (
                          <p className="text-xs text-sky-700 truncate">{publicPreview.website}</p>
                        )}
                        <div className="pt-2 border-t border-slate-100 text-xs text-slate-500 tabular-nums">
                          {publicPreview.products.length} productos visibles · Nombre del vendedor oculto
                        </div>
                        <div className="pt-2 flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => onOpenPublicStore(merchant.slug)}
                            className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            Abrir tienda pública
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              const url =
                                merchant.storeUrl ||
                                `${window.location.origin}${window.location.pathname}?tienda=${encodeURIComponent(
                                  merchant.slug
                                )}`;
                              await navigator.clipboard.writeText(url).catch(() => undefined);
                              setCopiedUrl(true);
                              window.setTimeout(() => setCopiedUrl(false), 2500);
                            }}
                            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold cursor-pointer"
                          >
                            <Copy className="w-3.5 h-3.5" />
                            {copiedUrl ? 'Enlace copiado' : 'Copiar enlace'}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p className="text-xs text-slate-400">Cargando vista pública...</p>
                    )}
                  </section>
                </motion.div>
              )}

              {/* APARTADO 5: CONFIGURACIÓN */}
              {view === 'configuracion' && (
                <motion.div
                  key="configuracion"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.18 }}
                >
                  <SettingsView merchant={merchant} onMerchantUpdated={onMerchantUpdated} />
                </motion.div>
              )}

              {/* APARTADO 6 (SECRETO): CONSOLA DE ADMINISTRADOR */}
              {view === 'admin' && merchant.isAdmin && (
                <motion.div
                  key="admin"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.18 }}
                >
                  <AdminConsole
                    admin={merchant}
                    isAndroid={deviceContext.isAndroid}
                    supportChats={adminSupportChats}
                  />
                </motion.div>
              )}
            </AnimatePresence>
          </main>
        </div>

        {/* Mobile Bottom Navigation */}
        <nav
          aria-label="Navegación móvil"
          className="lg:hidden fixed bottom-0 inset-x-0 bg-white border-t border-slate-200 px-2 py-1.5 z-30 flex items-center gap-1 overflow-x-auto"
        >
          {navItems.map((item) => {
            const active = view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => toggleView(item.id)}
                className={`flex-1 min-w-[64px] flex flex-col items-center justify-center py-1.5 rounded-lg text-[11px] font-semibold ${
                  active ? 'text-rose-600 bg-rose-50' : 'text-slate-500'
                }`}
              >
                {item.icon}
                <span className="mt-1 truncate max-w-full px-1">{item.label.split(' ')[0]}</span>
              </button>
            );
          })}
        </nav>
      </div>
    </MotionConfig>
  );
};
