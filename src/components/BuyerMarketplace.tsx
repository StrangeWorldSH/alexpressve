import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertCircle,
  ArrowLeft,
  Building2,
  Camera,
  CheckCircle2,
  Clock,
  Coffee,
  CreditCard,
  ExternalLink,
  Flame,
  History,
  Home,
  LayoutGrid,
  Loader2,
  LogOut,
  MapPin,
  MessageSquare,
  Minus,
  MoreVertical,
  Package,
  PackageCheck,
  Phone,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Shirt,
  ShoppingBag,
  ShoppingCart,
  Smartphone,
  Sparkles,
  Star,
  Store,
  Tag,
  Trash2,
  Truck,
  Upload,
  User,
  Utensils,
  X,
} from 'lucide-react';
import {
  cancelSubOrderDirectly,
  confirmBuyerFiadoRequest,
  listActivePublicStores,
  listAllActiveProducts,
  loadPublicStoreBySlug,
  logoutFirebase,
  mapFirebaseError,
  requestPostPrepCancellation,
  resolveProductImageSrc,
  resubmitRejectedMasterPayment,
  submitBuyerFiadoCheckout,
  submitMultiStoreCheckout,
  submitNoDeliveryStoreRating,
  submitVerifiedReview,
  subscribeBuyerDespensaFiados,
  subscribeBuyerPurchasesAndSubOrders,
  subscribeBuyerRefunds,
  subscribeBuyerStoreChats,
  subscribeCategories,
  subscribeStoreReviews,
  updateBuyerProfile,
} from '../lib/api';
import { AlExpressLogoMark } from './AlExpressLogoMark';
import {
  calculateStoreDeliveryFee,
  canBuyerCancelDirectly,
  formatLocalDateTimeInput,
  haversineDistanceKm,
  isStoreDeliveryAvailable,
  normalizeSearchText,
  round2,
  scoreProductSearchMatch,
} from '../lib/commission';
import type {
  AppModule,
  BuyerAccount,
  CartItem,
  CategoryRecord,
  DespensaSaleRecord,
  ExchangeRateInfo,
  MasterPurchase,
  Product,
  PublicStoreDirectoryItem,
  PublicStorePreview,
  RefundRecord,
  StoreChatThread,
  StoreLocation,
  SubOrder,
  SubOrderStatus,
  VerifiedReview,
} from '../types';
import { loadPublicPaymentMethods, type PaymentMethodsConfig } from './PaymentSettingsPanel';
import { StoreChatModal, type StoreChatTarget } from './StoreChatModal';
import { TermsModal } from './TermsModal';
import { VenezuelaMapPicker } from './VenezuelaMapPicker';
import { VerificationBadge } from './VerificationBadge';
import { openAppPermissionsPrompt } from '../lib/device';

interface BuyerMarketplaceProps {
  buyer: BuyerAccount;
  onBuyerUpdated: (buyer: BuyerAccount) => void;
  exchangeRate: ExchangeRateInfo | null;
  onRefreshRate: () => void;
  unreadNotifications: number;
  onOpenNotifications: () => void;
  initialStoreSlug?: string | null;
  canAccessMerchant: boolean;
  canAccessAdmin: boolean;
  onSwitchModule: (mod: AppModule) => void;
}

type BuyerTab = 'home' | 'stores' | 'cart' | 'orders' | 'profile';

const ORDER_STEPS: SubOrderStatus[] = [
  'Comprobante enviado',
  'Pago en verificación',
  'Pago aprobado',
  'Pedido recibido por la tienda',
  'Preparando pedido',
  'En camino',
  'Entregado',
];

function effectiveUnitPriceUsd(p: Product): number {
  if (p.isOffer && p.offerPriceUsd && p.offerPriceUsd > 0) return p.offerPriceUsd;
  if (p.priceUsd && p.priceUsd > 0) return p.priceUsd;
  if (p.currency === 'USD') return p.price;
  if (p.exchangeRate && p.exchangeRate > 0) return round2(p.price / p.exchangeRate);
  return 0;
}

export const BuyerMarketplace: React.FC<BuyerMarketplaceProps> = ({
  buyer,
  onBuyerUpdated,
  exchangeRate,
  onRefreshRate,
  unreadNotifications,
  onOpenNotifications,
  initialStoreSlug,
  canAccessMerchant,
  canAccessAdmin,
  onSwitchModule,
}) => {
  const [tab, setTab] = useState<BuyerTab>('home');
  const [headerKebabOpen, setHeaderKebabOpen] = useState(false);
  const headerKebabRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const lastBuyerIdRef = useRef(buyer.id);
  const [categories, setCategories] = useState<CategoryRecord[]>([]);
  const [stores, setStores] = useState<PublicStoreDirectoryItem[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [storeProductQuery, setStoreProductQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('Todas');
  const [sortBy, setSortBy] = useState<'featured' | 'price_asc' | 'price_desc' | 'popular'>('featured');

  const focusProductSearch = () => {
    setTab('home');
    setActiveStore(null);
    window.setTimeout(() => {
      searchInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      searchInputRef.current?.focus();
    }, 90);
  };

  // Selected individual store view & direct store messaging
  const [activeStore, setActiveStore] = useState<PublicStorePreview | null>(null);
  const [activeStoreReviews, setActiveStoreReviews] = useState<VerifiedReview[]>([]);
  const [loadingStore, setLoadingStore] = useState(false);
  const [storeLoadError, setStoreLoadError] = useState<string | null>(null);
  const [storeChats, setStoreChats] = useState<StoreChatThread[]>([]);
  const [chatModalOpen, setChatModalOpen] = useState(false);
  const [chatInitialTarget, setChatInitialTarget] = useState<StoreChatTarget | null>(null);

  // Unified multi-store cart persisted per buyer UID
  const cartStorageKey = `aev_cart_${buyer.id}`;
  const [cart, setCart] = useState<CartItem[]>(() => {
    try {
      const raw = localStorage.getItem(cartStorageKey);
      return raw ? (JSON.parse(raw) as CartItem[]) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(cartStorageKey, JSON.stringify(cart));
    } catch {
      // ignore storage quota
    }
  }, [cart, cartStorageKey]);

  // Orders & refunds
  const [purchases, setPurchases] = useState<MasterPurchase[]>([]);
  const [subOrders, setSubOrders] = useState<SubOrder[]>([]);
  const [fiadoOrders, setFiadoOrders] = useState<DespensaSaleRecord[]>([]);
  const [refunds, setRefunds] = useState<RefundRecord[]>([]);
  const [ordersSubTab, setOrdersSubTab] = useState<'activos' | 'historial' | 'reembolsos'>('activos');

  // Checkout state
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethodsConfig | null>(null);
  const [checkoutAddress, setCheckoutAddress] = useState(buyer.address);
  const [checkoutLoc, setCheckoutLoc] = useState<StoreLocation>(buyer.location);
  const [showCheckoutMap, setShowCheckoutMap] = useState(false);
  const [checkoutStarted, setCheckoutStarted] = useState(false);
  const [payMethod, setPayMethod] = useState<'pago_movil' | 'transferencia' | 'fiado'>('pago_movil');
  const [payBankOrigin, setPayBankOrigin] = useState('');
  const [payReference, setPayReference] = useState('');
  const [payDateTime, setPayDateTime] = useState(() => formatLocalDateTimeInput());
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [fiadoNotes, setFiadoNotes] = useState('');
  const [pendingFiadoConfirm, setPendingFiadoConfirm] = useState(false);
  const [fiadoConfirmAck, setFiadoConfirmAck] = useState(false);
  const [confirmingFiadoId, setConfirmingFiadoId] = useState<string | null>(null);
  const [submittingCheckout, setSubmittingCheckout] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [checkoutSuccess, setCheckoutSuccess] = useState<string | null>(null);

  // Order modals (review, cancel, kebab menu)
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [reviewTarget, setReviewTarget] = useState<SubOrder | null>(null);
  const [reviewRating, setReviewRating] = useState(5);
  const [reviewComment, setReviewComment] = useState('');
  const [reviewFiles, setReviewFiles] = useState<File[]>([]);
  const [obsRating, setObsRating] = useState(5);
  const [obsComment, setObsComment] = useState('');
  const [submittingObsRating, setSubmittingObsRating] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<SubOrder | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [subError, setSubError] = useState<string | null>(null);
  const [previewReceipt, setPreviewReceipt] = useState<{ url: string; title: string; mediaType?: 'image' | 'video' } | null>(null);
  const [showBuyerTermsModal, setShowBuyerTermsModal] = useState(false);
  const [resubmitTarget, setResubmitTarget] = useState<MasterPurchase | null>(null);
  const [resubMethod, setResubMethod] = useState<'pago_movil' | 'transferencia'>('pago_movil');
  const [resubBank, setResubBank] = useState('');
  const [resubRef, setResubRef] = useState('');
  const [resubDate, setResubDate] = useState(() => formatLocalDateTimeInput());
  const [resubFile, setResubFile] = useState<File | null>(null);

  // Profile editor
  const [editPhone, setEditPhone] = useState(buyer.phone);
  const [editAddress, setEditAddress] = useState(buyer.address);
  const [editLoc, setEditLoc] = useState<StoreLocation>(buyer.location);
  const [editPmBank, setEditPmBank] = useState(buyer.refundPagoMovil.bankName);
  const [editPmPhone, setEditPmPhone] = useState(buyer.refundPagoMovil.phone);
  const [editPmDoc, setEditPmDoc] = useState(buyer.refundPagoMovil.documentId);
  const [editPmHolder, setEditPmHolder] = useState(buyer.refundPagoMovil.holderName);
  const [savingProfile, setSavingProfile] = useState(false);

  useEffect(() => {
    const switchedAccount = lastBuyerIdRef.current !== buyer.id;
    lastBuyerIdRef.current = buyer.id;
    setEditPhone(buyer.phone);
    setEditAddress(buyer.address);
    setEditLoc(buyer.location);
    setEditPmBank(buyer.refundPagoMovil.bankName);
    setEditPmPhone(buyer.refundPagoMovil.phone);
    setEditPmDoc(buyer.refundPagoMovil.documentId);
    setEditPmHolder(buyer.refundPagoMovil.holderName);
    if (switchedAccount) {
      setCheckoutAddress(buyer.address);
      setCheckoutLoc(buyer.location);
      setChatModalOpen(false);
      setChatInitialTarget(null);
    } else {
      setCheckoutAddress((prev) => prev || buyer.address);
      setCheckoutLoc((prev) => prev || buyer.location);
    }
  }, [
    buyer.id,
    buyer.phone,
    buyer.address,
    buyer.location.lat,
    buyer.location.lng,
    buyer.refundPagoMovil.bankName,
    buyer.refundPagoMovil.phone,
    buyer.refundPagoMovil.documentId,
    buyer.refundPagoMovil.holderName,
  ]);

  useEffect(() => {
    if (!headerKebabOpen && !openMenuId) return;
    const onPointerDown = (e: MouseEvent) => {
      if (headerKebabOpen && headerKebabRef.current && !headerKebabRef.current.contains(e.target as Node)) {
        setHeaderKebabOpen(false);
      }
      if (openMenuId && !(e.target as HTMLElement | null)?.closest('[data-order-kebab]')) {
        setOpenMenuId(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setHeaderKebabOpen(false);
        setOpenMenuId(null);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [headerKebabOpen, openMenuId]);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 4000);
  };

  const refreshCatalog = async () => {
    setLoadingCatalog(true);
    setCatalogError(null);
    try {
      const [st, pm] = await Promise.all([
        listActivePublicStores(),
        loadPublicPaymentMethods(),
      ]);
      const pr = await listAllActiveProducts(st.map((s) => s.merchantId));
      setStores(st);
      setProducts(pr);
      setPaymentMethods(pm);
    } catch (err) {
      setCatalogError(mapFirebaseError(err));
    } finally {
      setLoadingCatalog(false);
    }
  };

  useEffect(() => {
    const onSubError = (err: unknown) => {
      setSubError(mapFirebaseError(err));
    };
    const unsubCat = subscribeCategories(setCategories);
    const unsubOrders = subscribeBuyerPurchasesAndSubOrders(
      buyer.id,
      (data) => {
        setPurchases(data.purchases);
        setSubOrders(data.subOrders);
      },
      onSubError
    );
    const unsubFiados = subscribeBuyerDespensaFiados(buyer.id, setFiadoOrders, onSubError);
    const unsubRefunds = subscribeBuyerRefunds(buyer.id, setRefunds, onSubError);
    const unsubStoreChats = subscribeBuyerStoreChats(buyer.id, setStoreChats, onSubError);

    void refreshCatalog();

    return () => {
      unsubCat();
      unsubOrders();
      unsubFiados();
      unsubRefunds();
      unsubStoreChats();
    };
  }, [buyer.id]);

  // Reconcile persisted cart against live product stock, availability & prices
  useEffect(() => {
    if (products.length === 0) return;
    const productMap = new Map(products.map((p) => [p.id, p]));
    setCart((prev) => {
      if (prev.length === 0) return prev;
      let changed = false;
      const next: CartItem[] = [];
      for (const item of prev) {
        const live = productMap.get(item.productId);
        if (!live) {
          next.push(item);
          continue;
        }
        if (!live.available || live.stock <= 0) {
          changed = true;
          continue;
        }
        const livePrice = effectiveUnitPriceUsd(live);
        const clampedQty = Math.min(item.quantity, live.stock);
        if (
          clampedQty !== item.quantity ||
          live.stock !== item.maxStock ||
          (livePrice > 0 && Math.abs(livePrice - item.unitPriceUsd) > 0.005)
        ) {
          changed = true;
          next.push({
            ...item,
            quantity: clampedQty,
            maxStock: live.stock,
            unitPriceUsd: livePrice > 0 ? livePrice : item.unitPriceUsd,
            imageUrl: live.imageUrl || item.imageUrl,
          });
        } else {
          next.push(item);
        }
      }
      return changed ? next : prev;
    });
  }, [products]);

  useEffect(() => {
    if (initialStoreSlug) {
      void openStoreDetail(initialStoreSlug);
    }
  }, [initialStoreSlug]);

  useEffect(() => {
    if (!activeStore?.merchantId) {
      setActiveStoreReviews([]);
      return;
    }
    return subscribeStoreReviews(activeStore.merchantId, setActiveStoreReviews, (err) =>
      setSubError(mapFirebaseError(err))
    );
  }, [activeStore?.merchantId]);

  const openStoreDetail = async (slug: string) => {
    const cleanSlug = (slug || '').trim().toLowerCase();
    setStoreLoadError(null);
    setActiveStore(null);
    setStoreProductQuery('');
    setTab('stores');
    if (!cleanSlug) {
      setStoreLoadError('No encontramos el enlace de esta tienda.');
      return;
    }
    setLoadingStore(true);
    try {
      const loaded = await loadPublicStoreBySlug(cleanSlug);
      if (loaded) {
        setActiveStore(loaded.preview);
      } else {
        setStoreLoadError('Esta tienda no se encuentra disponible actualmente.');
      }
    } catch (err) {
      setStoreLoadError(mapFirebaseError(err));
    } finally {
      setLoadingStore(false);
    }
  };

  const storeByMerchantMap = useMemo(() => {
    const map = new Map<string, PublicStoreDirectoryItem>();
    for (const s of stores) {
      map.set(s.merchantId, s);
    }
    return map;
  }, [stores]);

  const isMerchantDeliveryEnabled = (merchantId: string): boolean => {
    if (activeStore && activeStore.merchantId === merchantId) {
      return isStoreDeliveryAvailable(activeStore.deliveryEnabled, activeStore.deliveryConfig);
    }
    const found = storeByMerchantMap.get(merchantId);
    if (!found) return false;
    return isStoreDeliveryAvailable(found.deliveryEnabled, found.deliveryConfig);
  };

  useEffect(() => {
    if (!activeStore?.merchantId) return;
    const mine = activeStoreReviews.find((r) => r.buyerUid === buyer.id);
    if (mine) {
      setObsRating(mine.rating);
      setObsComment(mine.comment);
    } else {
      setObsRating(5);
      setObsComment('');
    }
  }, [activeStore?.merchantId, activeStoreReviews, buyer.id]);

  const addToCart = (product: Product) => {
    if (product.stock <= 0 || !product.available) {
      showToast('Este producto no tiene unidades disponibles en este momento.');
      return;
    }
    const storeMeta =
      storeByMerchantMap.get(product.merchantId) ||
      (activeStore && activeStore.merchantId === product.merchantId ? activeStore : undefined);
    if (!storeMeta || !isStoreDeliveryAvailable(storeMeta.deliveryEnabled, storeMeta.deliveryConfig)) {
      showToast('Esta tienda no tiene delivery activo. Solo puedes observar su catálogo y calificar.');
      return;
    }
    const unitPrice = effectiveUnitPriceUsd(product);
    if (unitPrice <= 0) {
      showToast('Este producto no tiene un precio USD calculable.');
      return;
    }
    setCart((prev) => {
      const existing = prev.find((it) => it.productId === product.id);
      if (existing) {
        if (existing.quantity >= product.stock) {
          showToast(`Stock máximo alcanzado (${product.stock} und).`);
          return prev;
        }
        return prev.map((it) =>
          it.productId === product.id ? { ...it, quantity: it.quantity + 1 } : it
        );
      }
      return [
        ...prev,
        {
          productId: product.id,
          merchantId: product.merchantId,
          storeSlug: product.storeSlug || storeMeta?.slug || product.merchantId,
          storeName: product.storeName || storeMeta?.storeName || 'Tienda',
          productName: product.name,
          imageUrl: product.imageUrl,
          unitPriceUsd: unitPrice,
          quantity: 1,
          maxStock: product.stock,
        },
      ];
    });
    showToast(`"${product.name}" agregado al carrito.`);
  };

  const updateCartQty = (productId: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((it) => {
          if (it.productId !== productId) return it;
          const next = Math.min(it.maxStock, it.quantity + delta);
          return next <= 0 ? null : { ...it, quantity: next };
        })
        .filter((x): x is CartItem => Boolean(x))
    );
  };

  const removeFromCart = (productId: string) => {
    setCart((prev) => prev.filter((it) => it.productId !== productId));
  };

  // Filtered products & sorted stores
  const activeStoreIds = useMemo(() => new Set(stores.map((s) => s.merchantId)), [stores]);

  const visibleProducts = useMemo(() => {
    const cleanCategory = normalizeSearchText(selectedCategory);
    const hasCategory = selectedCategory !== 'Todas' && cleanCategory.length > 0;
    const hasQuery = normalizeSearchText(searchQuery).length > 0;

    const scored = products
      .filter((p) => {
        if (activeStoreIds.size > 0 && !activeStoreIds.has(p.merchantId)) return false;
        if (hasCategory && normalizeSearchText(p.category) !== cleanCategory) return false;
        return true;
      })
      .map((p) => ({
        product: p,
        score: scoreProductSearchMatch(p, searchQuery),
      }))
      .filter((entry) => entry.score > 0);

    if (sortBy === 'price_asc') {
      return scored
        .sort((a, b) => effectiveUnitPriceUsd(a.product) - effectiveUnitPriceUsd(b.product))
        .map((e) => e.product);
    }
    if (sortBy === 'price_desc') {
      return scored
        .sort((a, b) => effectiveUnitPriceUsd(b.product) - effectiveUnitPriceUsd(a.product))
        .map((e) => e.product);
    }
    if (sortBy === 'popular') {
      return scored
        .sort((a, b) => (b.product.salesCount || 0) - (a.product.salesCount || 0))
        .map((e) => e.product);
    }
    if (hasQuery) {
      return scored
        .sort(
          (a, b) =>
            b.score - a.score || (b.product.salesCount || 0) - (a.product.salesCount || 0)
        )
        .map((e) => e.product);
    }
    return scored.map((e) => e.product);
  }, [products, activeStoreIds, selectedCategory, searchQuery, sortBy]);

  const trendingProducts = useMemo(
    () => [...visibleProducts].sort((a, b) => (b.salesCount || 0) - (a.salesCount || 0)).slice(0, 8),
    [visibleProducts]
  );

  const offerProducts = useMemo(
    () => visibleProducts.filter((p) => p.isOffer && p.offerPriceUsd && p.offerPriceUsd > 0).slice(0, 8),
    [visibleProducts]
  );

  const isFilteringCatalog = Boolean(searchQuery.trim() || selectedCategory !== 'Todas' || sortBy !== 'featured');
  const recommendedProducts = useMemo(
    () => (isFilteringCatalog ? visibleProducts : visibleProducts.slice(0, 16)),
    [visibleProducts, isFilteringCatalog]
  );

  const nearbyStores = useMemo(() => {
    const cleanQ = normalizeSearchText(searchQuery);
    const tokens = cleanQ.split(' ').filter(Boolean);
    return stores
      .filter((s) => {
        if (tokens.length === 0) return true;
        const hay = normalizeSearchText(`${s.storeName} ${s.address} ${s.description}`);
        return tokens.every((t) => hay.includes(t));
      })
      .map((s) => ({
        store: s,
        distanceKm: s.location ? haversineDistanceKm(buyer.location, s.location) : 999,
      }))
      .sort((a, b) => a.distanceKm - b.distanceKm);
  }, [stores, buyer.location, searchQuery]);

  const activeStoreFilteredProducts = useMemo(() => {
    if (!activeStore) return [];
    if (!normalizeSearchText(storeProductQuery)) return activeStore.products;
    return activeStore.products
      .map((p) => ({ p, score: scoreProductSearchMatch(p, storeProductQuery) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((x) => x.p);
  }, [activeStore, storeProductQuery]);

  // Multi-store cart grouping & delivery calculation
  const groupedCart = useMemo(() => {
    const map = new Map<string, CartItem[]>();
    for (const item of cart) {
      const list = map.get(item.merchantId) || [];
      list.push(item);
      map.set(item.merchantId, list);
    }
    return Array.from(map.entries()).map(([merchantId, items]) => {
      const store = stores.find((s) => s.merchantId === merchantId);
      const productsSubtotalUsd = round2(
        items.reduce((acc, it) => acc + it.unitPriceUsd * it.quantity, 0)
      );
      const delivery = calculateStoreDeliveryFee({
        deliveryEnabled: store ? store.deliveryEnabled : false,
        deliveryConfig: store?.deliveryConfig,
        storeLocation: store?.location,
        buyerLocation: checkoutLoc,
        buyerAddressText: checkoutAddress,
        productsSubtotalUsd,
      });
      return {
        merchantId,
        storeSlug: items[0].storeSlug,
        storeName: items[0].storeName,
        items,
        productsSubtotalUsd,
        deliveryCostUsd: delivery.feeUsd,
        deliveryZoneLabel: delivery.zoneLabel,
        deliveryAvailable: delivery.available,
        deliveryReason: delivery.reason,
      };
    });
  }, [cart, stores, checkoutLoc, checkoutAddress]);

  const hasUnavailableDeliveryGroup = groupedCart.some((g) => !g.deliveryAvailable);
  const canUseFiado =
    groupedCart.length > 0 &&
    !hasUnavailableDeliveryGroup &&
    groupedCart.every((g) => {
      const store = stores.find((s) => s.merchantId === g.merchantId);
      return isStoreDeliveryAvailable(store?.deliveryEnabled, store?.deliveryConfig);
    });
  const cartProductsTotalUsd = round2(groupedCart.reduce((a, g) => a + g.productsSubtotalUsd, 0));
  const cartDeliveryTotalUsd = round2(groupedCart.reduce((a, g) => a + g.deliveryCostUsd, 0));
  const cartGrandTotalUsd = round2(cartProductsTotalUsd + cartDeliveryTotalUsd);
  const rateNum = exchangeRate?.rate || 0;
  const cartGrandTotalVes = rateNum > 0 ? round2(cartGrandTotalUsd * rateNum) : 0;

  useEffect(() => {
    if (cart.length === 0) {
      setCheckoutStarted(false);
    }
  }, [cart.length]);

  useEffect(() => {
    if (payMethod === 'fiado' && !canUseFiado) {
      setPayMethod('pago_movil');
    }
  }, [payMethod, canUseFiado]);

  const pendingPayments = purchases.filter(
    (p) => p.paymentStatus === 'submitted' || p.paymentStatus === 'rejected'
  );
  const activeSubOrders = subOrders.filter((s) => !s.archived && s.status !== 'Cancelado' && s.status !== 'Rechazado por tienda');
  const archivedSubOrders = subOrders.filter((s) => s.archived || s.status === 'Cancelado' || s.status === 'Rechazado por tienda');
  const activeFiadoOrders = fiadoOrders.filter((f) => !f.paymentVerified);
  const verifiedFiadoOrders = fiadoOrders.filter((f) => f.paymentVerified);
  const totalActiveOrdersCount = activeSubOrders.length + activeFiadoOrders.length;
  const unreadStoreChatsCount = useMemo(
    () => storeChats.reduce((acc, t) => acc + t.unreadBuyer, 0),
    [storeChats]
  );
  const totalCartItemsCount = cart.reduce((a, b) => a + b.quantity, 0);

  const executeFiadoSubmission = async () => {
    setCheckoutError(null);
    setSubmittingCheckout(true);
    try {
      const res = await submitBuyerFiadoCheckout({
        buyer,
        deliveryAddress: checkoutAddress,
        deliveryLocation: checkoutLoc,
        notes: fiadoNotes,
        exchangeRate,
        storeGroups: groupedCart,
      });
      setCart([]);
      setFiadoNotes('');
      setPendingFiadoConfirm(false);
      setFiadoConfirmAck(false);
      setCheckoutStarted(false);
      setPayMethod('pago_movil');
      setCheckoutSuccess(
        `Solicitud de Fiado confirmada (${res.records.length} tienda${res.records.length > 1 ? 's' : ''}). El stock ya fue descontado del catálogo y tus datos están en Almacén → Fiados del vendedor para entregarte en casa.`
      );
      setTab('orders');
      void refreshCatalog();
    } catch (err) {
      setPendingFiadoConfirm(false);
      setCheckoutError(mapFirebaseError(err));
    } finally {
      setSubmittingCheckout(false);
    }
  };

  const handleConfirmExistingFiado = async (fiado: DespensaSaleRecord) => {
    setConfirmingFiadoId(fiado.id);
    try {
      await confirmBuyerFiadoRequest(fiado, buyer);
      showToast('Solicitud de Fiado confirmada. El stock se descontó de inmediato aunque el pago quede pendiente.');
      void refreshCatalog();
    } catch (err) {
      showToast(mapFirebaseError(err));
    } finally {
      setConfirmingFiadoId(null);
    }
  };

  const handleCheckoutSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCheckoutError(null);
    setCheckoutSuccess(null);

    if (buyer.suspended) {
      setCheckoutError('Tu cuenta de comprador está suspendida temporalmente. Contacta a soporte.');
      return;
    }
    if (groupedCart.length === 0) {
      setCheckoutError('Tu carrito está vacío.');
      return;
    }
    if (hasUnavailableDeliveryGroup) {
      setCheckoutError(
        'Tienes productos de una tienda sin delivery activo o fuera de cobertura. Quita esa tienda del carrito para continuar.'
      );
      return;
    }

    if (payMethod === 'fiado') {
      if (!canUseFiado) {
        setCheckoutError(
          'El botón Fiado no está disponible porque una tienda de tu carrito no tiene entrega a domicilio activa.'
        );
        return;
      }
      setFiadoConfirmAck(false);
      setPendingFiadoConfirm(true);
      return;
    }

    if (!exchangeRate || exchangeRate.rate <= 0) {
      setCheckoutError('Esperando tasa de cambio BCV. Pulsa actualizar tasa arriba.');
      return;
    }
    if (!proofFile) {
      setCheckoutError('Adjunta la captura o comprobante de tu pago.');
      return;
    }

    setSubmittingCheckout(true);
    try {
      const res = await submitMultiStoreCheckout({
        buyer,
        deliveryAddress: checkoutAddress,
        deliveryLocation: checkoutLoc,
        paymentMethod: payMethod,
        paymentBankOrigin: payBankOrigin,
        paymentReference: payReference,
        paymentDateTime: payDateTime,
        proofFile,
        exchangeRate,
        storeGroups: groupedCart,
      });
      setCart([]);
      setPayReference('');
      setProofFile(null);
      setPayDateTime(formatLocalDateTimeInput());
      setCheckoutStarted(false);
      setCheckoutSuccess(
        `Compra registrada (#${res.purchase.id.slice(0, 8)}). Se generaron ${res.subOrders.length} subpedido(s) independientes. Administración verificará tu pago pronto.`
      );
      setTab('orders');
      void refreshCatalog();
    } catch (err) {
      setCheckoutError(mapFirebaseError(err));
    } finally {
      setSubmittingCheckout(false);
    }
  };


  const handleCancelOrderSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelTarget) return;
    setActionBusy(true);
    try {
      if (canBuyerCancelDirectly(cancelTarget.status)) {
        await cancelSubOrderDirectly(cancelTarget, buyer, cancelReason);
        showToast('Subpedido cancelado. Si estaba pagado, se creó la solicitud de reembolso.');
      } else {
        await requestPostPrepCancellation(cancelTarget, cancelReason);
        showToast('Solicitud de cancelación enviada a administración.');
      }
      setCancelTarget(null);
      setCancelReason('');
    } catch (err) {
      showToast(mapFirebaseError(err));
    } finally {
      setActionBusy(false);
    }
  };

  const handleReviewSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewTarget) return;
    setActionBusy(true);
    try {
      await submitVerifiedReview({
        subOrder: reviewTarget,
        buyerName: buyer.fullName,
        rating: reviewRating,
        comment: reviewComment,
        imageFiles: reviewFiles,
      });
      setReviewTarget(null);
      setReviewComment('');
      setReviewFiles([]);
      showToast('¡Gracias! Tu reseña verificada ya está visible en la tienda.');
    } catch (err) {
      showToast(mapFirebaseError(err));
    } finally {
      setActionBusy(false);
    }
  };

  const handleNoDeliveryRatingSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeStore) return;
    setSubmittingObsRating(true);
    try {
      await submitNoDeliveryStoreRating({
        storeSlug: activeStore.slug,
        merchantId: activeStore.merchantId,
        buyerName: buyer.fullName,
        rating: obsRating,
        comment: obsComment,
      });
      const refreshed = await loadPublicStoreBySlug(activeStore.slug);
      if (refreshed) {
        setActiveStore(refreshed.preview);
      }
      showToast('¡Calificación guardada en la tienda!');
    } catch (err) {
      showToast(mapFirebaseError(err));
    } finally {
      setSubmittingObsRating(false);
    }
  };

  const handleSaveBuyerProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    try {
      const updated = await updateBuyerProfile(buyer.id, {
        phone: editPhone,
        address: editAddress,
        location: editLoc,
        refundPagoMovil: {
          bankName: editPmBank,
          phone: editPmPhone,
          documentId: editPmDoc,
          holderName: editPmHolder,
        },
      });
      onBuyerUpdated(updated);
      setCheckoutAddress(updated.address);
      setCheckoutLoc(updated.location);
      showToast('Perfil y Pago Móvil de reembolsos actualizados.');
    } catch (err) {
      showToast(mapFirebaseError(err));
    } finally {
      setSavingProfile(false);
    }
  };

  const handleResubmitPaymentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resubmitTarget) return;
    if (!resubFile) {
      showToast('Adjunta la nueva captura del comprobante de pago.');
      return;
    }
    setActionBusy(true);
    try {
      const linked = subOrders.filter((s) => s.masterPurchaseId === resubmitTarget.id);
      await resubmitRejectedMasterPayment({
        purchase: resubmitTarget,
        linkedSubOrders: linked,
        buyerName: buyer.fullName,
        paymentMethod: resubMethod,
        paymentBankOrigin: resubBank,
        paymentReference: resubRef,
        paymentDateTime: resubDate,
        proofFile: resubFile,
      });
      setResubmitTarget(null);
      setResubFile(null);
      setResubRef('');
      showToast('Comprobante reenviado correctamente. Administración lo revisará pronto.');
    } catch (err) {
      showToast(mapFirebaseError(err));
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-clip bg-slate-50 pb-24 lg:pb-12">
      {/* Top Sticky Commercial Header (Yellow + White + Kebab Menu) */}
      <header className="safe-top sticky top-0 z-30 w-full bg-amber-400 border-b border-amber-500/40 shadow-xs">
        <div className="max-w-7xl mx-auto px-3 sm:px-4 py-2.5 sm:py-3 flex items-center justify-between gap-2 sm:gap-3 min-w-0">
          <div className="flex items-center gap-2 sm:gap-2.5 min-w-0 flex-1">
            <img
              src="./assets/aistudio/favicon_36039323.jpeg"
              alt="AlExpressVE"
              className="w-8 h-8 sm:w-10 sm:h-10 rounded-xl object-cover border border-slate-950/15 bg-white shrink-0"
            />
            <div className="min-w-0">
              <span className="font-display text-[15px] sm:text-lg font-extrabold text-slate-950 leading-none block truncate">
                AlExpressVE
              </span>
              <span className="text-[10px] sm:text-[11px] font-bold text-slate-900 truncate block">
                Compradores · Venezuela
              </span>
            </div>
          </div>

          {/* Right Controls */}
          <div className="flex items-center gap-1 sm:gap-2 shrink-0">
            {exchangeRate && (
              <button
                type="button"
                onClick={onRefreshRate}
                title={`${exchangeRate.source} · Actualizar`}
                className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-white/90 hover:bg-white text-slate-950 text-xs font-bold tabular-nums cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                <span>BCV {exchangeRate.rate.toFixed(2)} Bs</span>
              </button>
            )}

            <button
              type="button"
              onClick={focusProductSearch}
              aria-label="Ir a buscar productos"
              title="Buscar productos"
              className="p-2 sm:p-2.5 rounded-xl bg-white/90 hover:bg-white text-slate-950 cursor-pointer shrink-0"
            >
              <Search className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => {
                setChatInitialTarget(null);
                setChatModalOpen(true);
              }}
              aria-label="Mensajes con tiendas"
              title="Mensajes con tiendas"
              className="relative p-2 sm:p-2.5 rounded-xl bg-white/90 hover:bg-white text-slate-950 cursor-pointer shrink-0"
            >
              <MessageSquare className="w-4 h-4" />
              {unreadStoreChatsCount > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[17px] h-[17px] px-1 rounded-full bg-slate-950 text-amber-400 text-[10px] font-extrabold flex items-center justify-center tabular-nums">
                  {unreadStoreChatsCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={onOpenNotifications}
              aria-label="Notificaciones"
              className="relative p-1.5 sm:p-2 rounded-xl bg-white/90 hover:bg-white text-slate-950 cursor-pointer shrink-0"
            >
              <AlExpressLogoMark className="w-5 h-5 rounded-md" />
              {unreadNotifications > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[17px] h-[17px] px-1 rounded-full bg-slate-950 text-amber-400 text-[10px] font-extrabold flex items-center justify-center tabular-nums">
                  {unreadNotifications}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setTab('cart')}
              className="relative inline-flex items-center gap-1 sm:gap-1.5 px-2.5 sm:px-3 py-2 rounded-xl bg-slate-950 text-amber-400 text-xs font-extrabold cursor-pointer whitespace-nowrap shrink-0"
            >
              <ShoppingCart className="w-4 h-4" />
              <span className="tabular-nums">{totalCartItemsCount}</span>
            </button>

            <button
              type="button"
              onClick={() => setTab('profile')}
              className="hidden md:inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/90 hover:bg-white text-slate-950 text-xs font-bold cursor-pointer whitespace-nowrap"
            >
              <User className="w-3.5 h-3.5" />
              <span>{buyer.fullName.split(' ')[0]}</span>
            </button>

            {/* Kebab Menu (Mobile & Desktop) */}
            <div ref={headerKebabRef} className="relative shrink-0">
              <button
                type="button"
                aria-label="Abrir menú principal"
                aria-expanded={headerKebabOpen}
                onClick={() => setHeaderKebabOpen((v) => !v)}
                className="p-2 sm:p-2.5 rounded-xl bg-white/90 hover:bg-white text-slate-950 cursor-pointer"
              >
                <MoreVertical className="w-4 h-4" />
              </button>
              {headerKebabOpen && (
                <div className="absolute right-0 mt-2 w-60 rounded-2xl bg-white border border-slate-200 shadow-xl p-1.5 z-40 space-y-1 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setHeaderKebabOpen(false);
                      setTab('home');
                      setActiveStore(null);
                    }}
                    className={`w-full text-left px-3 py-2.5 rounded-xl font-bold flex items-center gap-2 cursor-pointer ${
                      tab === 'home' ? 'bg-amber-100 text-slate-950' : 'text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <Home className="w-4 h-4 text-amber-600" />
                    Inicio
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setHeaderKebabOpen(false);
                      setTab('stores');
                    }}
                    className={`w-full text-left px-3 py-2.5 rounded-xl font-bold flex items-center gap-2 cursor-pointer ${
                      tab === 'stores' ? 'bg-amber-100 text-slate-950' : 'text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <Store className="w-4 h-4 text-amber-600" />
                    Tiendas verificadas
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setHeaderKebabOpen(false);
                      setChatInitialTarget(null);
                      setChatModalOpen(true);
                    }}
                    className="w-full text-left px-3 py-2.5 rounded-xl font-bold text-slate-700 hover:bg-slate-50 flex items-center justify-between gap-2 cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <MessageSquare className="w-4 h-4 text-amber-600" />
                      Mensajes con tiendas
                    </span>
                    {unreadStoreChatsCount > 0 && (
                      <span className="px-1.5 py-0.5 rounded-full bg-slate-950 text-amber-300 text-[10px] font-extrabold tabular-nums">
                        {unreadStoreChatsCount}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setHeaderKebabOpen(false);
                      setTab('orders');
                    }}
                    className={`w-full text-left px-3 py-2.5 rounded-xl font-bold flex items-center gap-2 cursor-pointer ${
                      tab === 'orders' ? 'bg-amber-100 text-slate-950' : 'text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <PackageCheck className="w-4 h-4 text-amber-600" />
                    Mis pedidos ({totalActiveOrdersCount})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setHeaderKebabOpen(false);
                      setTab('profile');
                    }}
                    className={`w-full text-left px-3 py-2.5 rounded-xl font-bold flex items-center gap-2 cursor-pointer ${
                      tab === 'profile' ? 'bg-amber-100 text-slate-950' : 'text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <User className="w-4 h-4 text-amber-600" />
                    Mi perfil y Pago Móvil
                  </button>
                  {canAccessMerchant && (
                    <button
                      type="button"
                      onClick={() => {
                        setHeaderKebabOpen(false);
                        onSwitchModule('comercios');
                      }}
                      className="w-full text-left px-3 py-2.5 rounded-xl font-bold text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                    >
                      <Building2 className="w-4 h-4 text-slate-600" />
                      Panel Comercios
                    </button>
                  )}
                  {canAccessAdmin && (
                    <button
                      type="button"
                      onClick={() => {
                        setHeaderKebabOpen(false);
                        onSwitchModule('admin');
                      }}
                      className="w-full text-left px-3 py-2.5 rounded-xl font-bold text-amber-800 hover:bg-amber-50 flex items-center gap-2 cursor-pointer"
                    >
                      <ShieldCheck className="w-4 h-4 text-amber-700" />
                      Consola Admin
                    </button>
                  )}
                  <div className="border-t border-slate-100 my-1" />
                  <button
                    type="button"
                    onClick={() => {
                      setHeaderKebabOpen(false);
                      void logoutFirebase();
                    }}
                    className="w-full text-left px-3 py-2.5 rounded-xl font-bold text-red-700 hover:bg-red-50 flex items-center gap-2 cursor-pointer"
                  >
                    <LogOut className="w-4 h-4" />
                    Cerrar sesión
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Desktop Sub-Nav */}
        <nav className="hidden lg:block bg-white border-t border-slate-200">
          <div className="max-w-7xl mx-auto px-4 flex items-center justify-between gap-4">
            <div className="flex items-center gap-1">
              {(
                [
                  ['home', 'Inicio', Home],
                  ['stores', 'Tiendas', Store],
                  ['cart', `Carrito (${totalCartItemsCount})`, ShoppingCart],
                  ['orders', `Mis pedidos (${totalActiveOrdersCount})`, PackageCheck],
                  ['profile', 'Mi perfil', User],
                ] as const
              ).map(([id, label, Icon]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setTab(id);
                    if (id !== 'stores') setActiveStore(null);
                  }}
                  className={`inline-flex items-center gap-2 px-4 py-2.5 text-xs font-extrabold border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
                    tab === id
                      ? 'border-amber-500 text-slate-950 bg-amber-50/50'
                      : 'border-transparent text-slate-600 hover:text-slate-950'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              {canAccessMerchant && (
                <button
                  type="button"
                  onClick={() => onSwitchModule('comercios')}
                  className="text-xs font-bold text-slate-700 hover:text-slate-950 px-2.5 py-1 rounded-lg hover:bg-slate-100 cursor-pointer"
                >
                  Panel Comercios
                </button>
              )}
              {canAccessAdmin && (
                <button
                  type="button"
                  onClick={() => onSwitchModule('admin')}
                  className="text-xs font-bold text-amber-800 bg-amber-100 hover:bg-amber-200 px-2.5 py-1 rounded-lg cursor-pointer"
                >
                  Consola Admin
                </button>
              )}
            </div>
          </div>
        </nav>
      </header>

      {toast && (
        <div className="fixed top-20 right-4 z-50 max-w-sm p-3.5 rounded-xl bg-slate-950 text-white text-xs font-bold shadow-xl border border-amber-400/50">
          {toast}
        </div>
      )}

      <main className="max-w-7xl mx-auto px-4 py-6 space-y-6">
        {buyer.suspended && (
          <div className="p-4 rounded-2xl bg-red-50 border border-red-200 text-xs text-red-900 flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-700" />
            <div>
              <p className="font-extrabold">Tu cuenta de comprador está suspendida temporalmente.</p>
              <p className="mt-0.5">
                {buyer.suspensionReason || 'No puedes realizar nuevos pedidos ni solicitudes de Fiado hasta que administración reactive tu cuenta.'}
              </p>
            </div>
          </div>
        )}
        {/* ================= HOME TAB ================= */}
        {tab === 'home' && (
          <>
            {/* 1. Reference-Inspired Welcome Shell + 4 Metric Cards + Recent Activity Card */}
            <motion.section
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.25 }}
              className="space-y-5"
            >
              {/* Welcome Hero Banner (Yellow & White) */}
              <div className="rounded-3xl bg-linear-to-r from-amber-400 via-amber-300 to-amber-400 p-6 sm:p-7 border border-amber-500/35 shadow-sm text-slate-950 flex flex-col md:flex-row md:items-center justify-between gap-5">
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-950 text-amber-300 text-[11px] font-extrabold uppercase tracking-wider">
                      <ShieldCheck className="w-3.5 h-3.5" />
                      Comprador Verificado (+18)
                    </span>
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/85 text-slate-900 text-[11px] font-bold">
                      <MapPin className="w-3 h-3 text-amber-700" />
                      <span className="truncate max-w-[220px] sm:max-w-xs">{buyer.address}</span>
                    </span>
                  </div>
                  <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-950">
                    ¡Hola, {buyer.fullName.split(' ')[0]}! Tu espacio de compras en Venezuela
                  </h1>
                  <p className="text-xs sm:text-sm font-medium text-slate-900/90 max-w-2xl">
                    Sigue tus pedidos, revisa ofertas verificadas cerca de ti y busca cualquier producto debajo.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setTab('orders')}
                    className="px-4 py-2.5 rounded-xl bg-slate-950 text-amber-300 hover:bg-slate-800 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <PackageCheck className="w-4 h-4" />
                    Mis pedidos ({totalActiveOrdersCount})
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab('cart')}
                    className="px-4 py-2.5 rounded-xl bg-white text-slate-950 hover:bg-amber-50 border border-slate-950/15 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <ShoppingCart className="w-4 h-4 text-amber-700" />
                    Carrito ({totalCartItemsCount})
                  </button>
                </div>
              </div>

              {/* 4 Rounded Overview Cards (Yellow & White Commercial Style) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                <button
                  type="button"
                  onClick={() => setTab('orders')}
                  className="text-left relative overflow-hidden aev-card p-5 hover:border-amber-400 hover:-translate-y-0.5 transition-all cursor-pointer group"
                >
                  <div className="w-20 h-20 rounded-full bg-amber-200/40 absolute -right-6 -top-6 pointer-events-none" />
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-bold text-slate-600">Pedidos en curso</p>
                    <PackageCheck className="w-4 h-4 text-amber-600 relative z-10" />
                  </div>
                  <p className="font-display text-3xl font-extrabold text-slate-950 mt-2 tabular-nums">
                    {totalActiveOrdersCount}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">
                    {archivedSubOrders.length} completados en tu historial
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setTab('orders')}
                  className="text-left relative overflow-hidden aev-card p-5 hover:border-amber-400 hover:-translate-y-0.5 transition-all cursor-pointer group"
                >
                  <div className="w-20 h-20 rounded-full bg-amber-300/35 absolute -right-6 -top-6 pointer-events-none" />
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-bold text-slate-600">Pagos y comprobantes</p>
                    <CreditCard className="w-4 h-4 text-amber-600 relative z-10" />
                  </div>
                  <p className="font-display text-3xl font-extrabold text-slate-950 mt-2 tabular-nums">
                    {pendingPayments.length > 0 ? pendingPayments.length : 'Al día'}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">
                    {pendingPayments.length > 0
                      ? `Último comprobante: $${pendingPayments[0].grandTotalUsd.toFixed(2)} USD`
                      : 'Sin pagos pendientes por revisar'}
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setTab('stores')}
                  className="text-left relative overflow-hidden aev-card p-5 hover:border-amber-400 hover:-translate-y-0.5 transition-all cursor-pointer group"
                >
                  <div className="w-20 h-20 rounded-full bg-emerald-200/40 absolute -right-6 -top-6 pointer-events-none" />
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-bold text-slate-600">Tiendas verificadas</p>
                    <Store className="w-4 h-4 text-emerald-600 relative z-10" />
                  </div>
                  <p className="font-display text-3xl font-extrabold text-slate-950 mt-2 tabular-nums">
                    {nearbyStores.length}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1 truncate">
                    {nearbyStores[0]
                      ? `Más cercana: ${nearbyStores[0].store.storeName}`
                      : 'Comercios activos en Venezuela'}
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setTab('cart')}
                  className="text-left relative overflow-hidden aev-card p-5 hover:border-amber-400 hover:-translate-y-0.5 transition-all cursor-pointer group"
                >
                  <div className="w-20 h-20 rounded-full bg-amber-200/50 absolute -right-6 -top-6 pointer-events-none" />
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-bold text-slate-600">Mi carrito multitienda</p>
                    <ShoppingCart className="w-4 h-4 text-amber-700 relative z-10" />
                  </div>
                  <p className="font-display text-3xl font-extrabold text-slate-950 mt-2 tabular-nums">
                    ${cartGrandTotalUsd.toFixed(2)}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                    {totalCartItemsCount} producto(s) ·{' '}
                    {rateNum > 0 ? `BCV Bs. ${rateNum.toFixed(2)}` : 'Cargando BCV'}
                  </p>
                </button>
              </div>

              {/* Resumen / Destacados Panel Card */}
              <div className="aev-card p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-linear-to-r from-white via-amber-50/40 to-white">
                <div className="flex items-start gap-3.5">
                  <div className="w-11 h-11 rounded-2xl bg-amber-400 text-slate-950 flex items-center justify-center shrink-0">
                    {activeSubOrders[0] ? (
                      <Truck className="w-5 h-5" />
                    ) : (
                      <Sparkles className="w-5 h-5" />
                    )}
                  </div>
                  <div>
                    <p className="text-[11px] font-extrabold uppercase tracking-wider text-amber-700">
                      {activeSubOrders[0] ? 'Seguimiento en vivo' : 'Resumen del día'}
                    </p>
                    <h2 className="font-display text-base sm:text-lg font-extrabold text-slate-950">
                      {activeSubOrders[0]
                        ? `${activeSubOrders[0].storeName} · ${activeSubOrders[0].status}`
                        : `${offerProducts.length} ofertas y ${products.length} productos listos para ti`}
                    </h2>
                    <p className="text-xs text-slate-600 mt-0.5">
                      {activeSubOrders[0]
                        ? `Subpedido #${activeSubOrders[0].id.slice(0, 8)} por $${activeSubOrders[0].totalChargeUsd.toFixed(2)} USD.`
                        : 'Desliza hacia abajo para usar la lupa y explorar por categorías.'}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {activeSubOrders[0] && (
                    <button
                      type="button"
                      onClick={() => setTab('orders')}
                      className="px-4 py-2 rounded-xl aev-btn-dark text-xs cursor-pointer"
                    >
                      Ver seguimiento →
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={focusProductSearch}
                    className="px-4 py-2 rounded-xl aev-btn-primary text-xs inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Search className="w-3.5 h-3.5" />
                    Buscar productos abajo
                  </button>
                </div>
              </div>
            </motion.section>

            {/* 2. DIRECTLY BELOW: LA LUPA PARA BUSCAR PRODUCTOS */}
            <section
              id="buyer-search-section"
              className="aev-card p-5 sm:p-6 bg-white border-amber-300/80 space-y-4 shadow-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-amber-400 text-slate-950 flex items-center justify-center shrink-0">
                    <Search className="w-4 h-4" />
                  </div>
                  <div>
                    <h2 className="font-display text-base sm:text-lg font-extrabold text-slate-950">
                      Buscar en AlExpressVE
                    </h2>
                    <p className="text-[11px] text-slate-500">
                      Encuentra productos, ofertas o tiendas en toda Venezuela
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void refreshCatalog()}
                    disabled={loadingCatalog}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-bold text-slate-700 cursor-pointer disabled:opacity-60"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingCatalog ? 'animate-spin' : ''}`} />
                    Actualizar catálogo
                  </button>
                  {(searchQuery.trim() || selectedCategory !== 'Todas' || sortBy !== 'featured') && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        setSelectedCategory('Todas');
                        setSortBy('featured');
                      }}
                      className="text-xs font-bold text-amber-800 hover:underline cursor-pointer"
                    >
                      Limpiar filtros ({visibleProducts.length} resultados)
                    </button>
                  )}
                </div>
              </div>

              <div className="flex flex-col sm:flex-row gap-2.5">
                <div className="relative flex-1">
                  <Search className="w-5 h-5 text-amber-600 absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="buyer-search-input"
                    ref={searchInputRef}
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="¿Qué estás buscando hoy? Ej. harina, teléfono, zapatos, oferta..."
                    className="w-full pl-12 pr-12 py-3.5 rounded-2xl bg-slate-50 border-2 border-slate-200 text-sm text-slate-950 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-amber-500 focus:ring-4 focus:ring-amber-400/20"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      aria-label="Borrar búsqueda"
                      onClick={() => setSearchQuery('')}
                      className="absolute right-3.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-slate-400 hover:text-slate-800 hover:bg-slate-200/70 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
                <select
                  aria-label="Ordenar productos"
                  value={sortBy}
                  onChange={(e) =>
                    setSortBy(e.target.value as 'featured' | 'price_asc' | 'price_desc' | 'popular')
                  }
                  className="px-3.5 py-3 rounded-2xl bg-slate-50 border-2 border-slate-200 text-xs font-bold text-slate-900 focus:bg-white focus:outline-none focus:border-amber-500 cursor-pointer"
                >
                  <option value="featured">Orden: Destacados</option>
                  <option value="price_asc">Precio: Menor a mayor</option>
                  <option value="price_desc">Precio: Mayor a menor</option>
                  <option value="popular">Más vendidos</option>
                </select>
              </div>
            </section>

            {/* 3. CATEGORÍAS (DIRECTLY BELOW SEARCH) */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-base sm:text-lg font-extrabold text-slate-950 flex items-center gap-2">
                  <LayoutGrid className="w-4 h-4 text-amber-600" />
                  Categorías
                </h2>
                {selectedCategory !== 'Todas' && (
                  <button
                    type="button"
                    onClick={() => setSelectedCategory('Todas')}
                    className="text-xs font-bold text-slate-600 hover:text-slate-950 underline cursor-pointer"
                  >
                    Ver todas
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2.5">
                <button
                  type="button"
                  onClick={() => setSelectedCategory('Todas')}
                  className={`p-3 rounded-2xl border text-left transition-all cursor-pointer flex flex-col justify-between gap-2 ${
                    selectedCategory === 'Todas'
                      ? 'bg-amber-400 border-amber-500 text-slate-950 shadow-xs'
                      : 'bg-white border-slate-200 text-slate-800 hover:border-amber-400'
                  }`}
                >
                  <LayoutGrid className="w-5 h-5" />
                  <div>
                    <p className="text-xs font-extrabold truncate">Todas</p>
                    <p className="text-[10px] opacity-75 tabular-nums">{products.length} prod.</p>
                  </div>
                </button>

                {categories.map((cat) => {
                  const n = cat.name.toLowerCase();
                  const CatIcon = n.includes('aliment')
                    ? Utensils
                    : n.includes('bebid')
                      ? Coffee
                      : n.includes('hogar')
                        ? Home
                        : n.includes('higien') || n.includes('salud')
                          ? Sparkles
                          : n.includes('electr') || n.includes('tecnol')
                            ? Smartphone
                            : n.includes('ropa') || n.includes('moda')
                              ? Shirt
                              : Package;
                  const count = products.filter(
                    (p) =>
                      (activeStoreIds.size === 0 || activeStoreIds.has(p.merchantId)) &&
                      p.category === cat.name
                  ).length;
                  const isActive = selectedCategory === cat.name;
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setSelectedCategory(cat.name)}
                      className={`p-3 rounded-2xl border text-left transition-all cursor-pointer flex flex-col justify-between gap-2 ${
                        isActive
                          ? 'bg-amber-400 border-amber-500 text-slate-950 shadow-xs'
                          : 'bg-white border-slate-200 text-slate-800 hover:border-amber-400'
                      }`}
                    >
                      <CatIcon className="w-5 h-5 text-slate-900" />
                      <div>
                        <p className="text-xs font-extrabold truncate" title={cat.name}>
                          {cat.name}
                        </p>
                        <p className="text-[10px] opacity-75 tabular-nums">{count} prod.</p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            {loadingCatalog ? (
              <div className="aev-card p-12 text-center">
                <Loader2 className="w-7 h-7 animate-spin text-amber-500 mx-auto mb-2" />
                <p className="text-xs font-semibold text-slate-600">Cargando catálogo de tiendas en Venezuela...</p>
              </div>
            ) : catalogError ? (
              <div className="aev-card p-8 text-center space-y-3 border-rose-200 bg-rose-50/40">
                <AlertCircle className="w-7 h-7 text-rose-600 mx-auto" />
                <p className="text-xs font-semibold text-rose-900">{catalogError}</p>
                <button
                  type="button"
                  onClick={() => void refreshCatalog()}
                  className="px-4 py-2 rounded-xl aev-btn-primary text-xs inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Reintentar carga de catálogo
                </button>
              </div>
            ) : (
              <>
                {/* When searching/filtering, show matching products immediately below search & categories */}
                {isFilteringCatalog && (
                  <section className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h2 className="font-display text-lg font-extrabold text-slate-950 flex items-center gap-2">
                        <Search className="w-4 h-4 text-amber-600" />
                        Resultados del catálogo ({recommendedProducts.length})
                      </h2>
                      <button
                        type="button"
                        onClick={() => {
                          setSearchQuery('');
                          setSelectedCategory('Todas');
                          setSortBy('featured');
                        }}
                        className="text-xs font-bold text-slate-700 hover:text-slate-950 underline cursor-pointer"
                      >
                        Limpiar filtros
                      </button>
                    </div>
                    {recommendedProducts.length === 0 ? (
                      <div className="aev-card p-8 text-center space-y-3">
                        <p className="text-xs text-slate-600">
                          No encontramos productos para {searchQuery.trim() ? `"${searchQuery.trim()}"` : 'los filtros actuales'}.
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            setSearchQuery('');
                            setSelectedCategory('Todas');
                            setSortBy('featured');
                          }}
                          className="px-4 py-2 rounded-xl aev-btn-primary text-xs cursor-pointer"
                        >
                          Restablecer búsqueda y filtros
                        </button>
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                        {recommendedProducts.map((p) => (
                          <ProductCard
                            key={p.id}
                            product={p}
                            rateNum={rateNum}
                            storeDeliveryEnabled={isMerchantDeliveryEnabled(p.merchantId)}
                            onAdd={() => addToCart(p)}
                            onOpenStore={() =>
                              void openStoreDetail(
                                p.storeSlug || storeByMerchantMap.get(p.merchantId)?.slug || ''
                              )
                            }
                          />
                        ))}
                      </div>
                    )}
                  </section>
                )}

                {/* Tiendas Cercanas / Coincidentes */}
                {nearbyStores.length > 0 && (
                  <section className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h2 className="font-display text-lg font-extrabold text-slate-950 flex items-center gap-2">
                        <MapPin className="w-4 h-4 text-amber-600" />
                        {searchQuery.trim()
                          ? `Tiendas coincidentes (${nearbyStores.length})`
                          : 'Tiendas cercanas a tu ubicación'}
                      </h2>
                      <button
                        type="button"
                        onClick={() => setTab('stores')}
                        className="text-xs font-bold text-slate-700 hover:text-slate-950 underline cursor-pointer"
                      >
                        Ver todas ({stores.length})
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                      {nearbyStores.slice(0, 4).map(({ store, distanceKm }) => (
                        <article
                          key={store.slug}
                          onClick={() => void openStoreDetail(store.slug)}
                          className="aev-card p-4 hover:border-amber-400 transition-all cursor-pointer flex flex-col justify-between gap-3"
                        >
                          <div className="flex items-start gap-3">
                            <img
                              src={store.logoUrl || './assets/aistudio/favicon_36039323.jpeg'}
                              alt={store.storeName}
                              className="w-12 h-12 rounded-xl object-cover border border-slate-200 shrink-0 bg-white"
                            />
                            <div className="min-w-0 flex-1">
                              <h3 className="font-display text-sm font-extrabold text-slate-950 truncate">
                                {store.storeName}
                              </h3>
                              <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                                <VerificationBadge verified={store.verified} size="sm" />
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-extrabold tabular-nums ${
                                    (store.strikes ?? 0) > 0
                                      ? 'bg-orange-100 text-orange-900 border border-orange-300'
                                      : 'bg-slate-100 text-slate-600'
                                  }`}
                                >
                                  Strikes: {store.strikes ?? 0}/3
                                </span>
                              </div>
                            </div>
                          </div>
                          <p className="text-xs text-slate-600 line-clamp-2">{store.description}</p>
                          <div className="flex items-center justify-between text-[11px] text-slate-500 pt-2 border-t border-slate-100">
                            <span className="font-mono font-bold tabular-nums">
                              {distanceKm < 900 ? `~${distanceKm} km` : 'Venezuela'}
                              {' · '}
                              {isStoreDeliveryAvailable(store.deliveryEnabled, store.deliveryConfig)
                                ? 'Con delivery'
                                : 'Sin delivery'}
                            </span>
                            <span className="inline-flex items-center gap-1 font-bold text-amber-700">
                              <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-500" />
                              {store.ratingAverage > 0 ? store.ratingAverage.toFixed(1) : 'Nuevo'}
                            </span>
                          </div>
                        </article>
                      ))}
                    </div>
                  </section>
                )}

                {!isFilteringCatalog && (
                  <>
                    {/* Productos en Oferta */}
                    {offerProducts.length > 0 && (
                      <section className="space-y-3">
                        <h2 className="font-display text-lg font-extrabold text-slate-950 flex items-center gap-2">
                          <Tag className="w-4 h-4 text-red-600" />
                          Productos en oferta
                        </h2>
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                          {offerProducts.map((p) => (
                            <ProductCard
                              key={p.id}
                              product={p}
                              rateNum={rateNum}
                              storeDeliveryEnabled={isMerchantDeliveryEnabled(p.merchantId)}
                              onAdd={() => addToCart(p)}
                              onOpenStore={() =>
                                void openStoreDetail(
                                  p.storeSlug || storeByMerchantMap.get(p.merchantId)?.slug || ''
                                )
                              }
                            />
                          ))}
                        </div>
                      </section>
                    )}

                    {/* Tendencias */}
                    {trendingProducts.length > 0 && (
                      <section className="space-y-3">
                        <h2 className="font-display text-lg font-extrabold text-slate-950 flex items-center gap-2">
                          <Flame className="w-4 h-4 text-amber-600" />
                          Tendencias en AlExpressVE
                        </h2>
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                          {trendingProducts.map((p) => (
                            <ProductCard
                              key={p.id}
                              product={p}
                              rateNum={rateNum}
                              storeDeliveryEnabled={isMerchantDeliveryEnabled(p.merchantId)}
                              onAdd={() => addToCart(p)}
                              onOpenStore={() =>
                                void openStoreDetail(
                                  p.storeSlug || storeByMerchantMap.get(p.merchantId)?.slug || ''
                                )
                              }
                            />
                          ))}
                        </div>
                      </section>
                    )}

                    {/* Recomendados */}
                    <section className="space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <h2 className="font-display text-lg font-extrabold text-slate-950 flex items-center gap-2">
                          <Sparkles className="w-4 h-4 text-amber-600" />
                          Productos recomendados
                        </h2>
                      </div>
                      {recommendedProducts.length === 0 ? (
                        <div className="aev-card p-8 text-center space-y-3">
                          <p className="text-xs text-slate-600">
                            Aún no hay productos activos disponibles en este momento.
                          </p>
                        </div>
                      ) : (
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                          {recommendedProducts.map((p) => (
                            <ProductCard
                              key={p.id}
                              product={p}
                              rateNum={rateNum}
                              storeDeliveryEnabled={isMerchantDeliveryEnabled(p.merchantId)}
                              onAdd={() => addToCart(p)}
                              onOpenStore={() =>
                                void openStoreDetail(
                                  p.storeSlug || storeByMerchantMap.get(p.merchantId)?.slug || ''
                                )
                              }
                            />
                          ))}
                        </div>
                      )}
                    </section>
                  </>
                )}
              </>
            )}
          </>
        )}

        {/* ================= STORES DIRECTORY & INDIVIDUAL STORE PAGE ================= */}
        {tab === 'stores' && (
          <>
            {loadingStore ? (
              <div className="aev-card p-12 text-center">
                <Loader2 className="w-7 h-7 animate-spin text-amber-500 mx-auto mb-2" />
                <p className="text-xs text-slate-600">Cargando tienda...</p>
              </div>
            ) : activeStore ? (
              <div className="space-y-6">
                <button
                  type="button"
                  onClick={() => setActiveStore(null)}
                  className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-700 hover:text-slate-950 cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                  Volver al directorio de tiendas
                </button>

                {/* Store Header Card (NO owner PII) */}
                <section className="aev-card p-6 space-y-5">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="flex items-start gap-4">
                      <img
                        src={activeStore.logoUrl || './assets/aistudio/favicon_36039323.jpeg'}
                        alt={activeStore.storeName}
                        className="w-20 h-20 rounded-2xl object-cover border border-slate-200 bg-white shrink-0"
                      />
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <h1 className="font-display text-2xl font-extrabold text-slate-950">
                            {activeStore.storeName}
                          </h1>
                          <VerificationBadge verified={activeStore.verified} size="md" />
                          <span
                            className={`px-2 py-0.5 rounded-md text-xs font-extrabold tabular-nums ${
                              (activeStore.strikes ?? 0) > 0
                                ? 'bg-orange-100 text-orange-900 border border-orange-300'
                                : 'bg-slate-100 text-slate-700 border border-slate-200'
                            }`}
                          >
                            Strikes: {activeStore.strikes ?? 0}/3
                          </span>
                        </div>
                        <p className="text-sm text-slate-700">{activeStore.description}</p>
                        <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600 pt-1">
                          <span className="inline-flex items-center gap-1">
                            <MapPin className="w-3.5 h-3.5 text-amber-600" />
                            {activeStore.address}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <Clock className="w-3.5 h-3.5 text-amber-600" />
                            {activeStore.scheduleSummary}
                          </span>
                          <span className="inline-flex items-center gap-1 font-bold text-slate-900">
                            <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-500" />
                            {activeStore.ratingAverage > 0
                              ? `${activeStore.ratingAverage.toFixed(1)} (${activeStore.ratingCount} reseñas)`
                              : 'Sin valoraciones aún'}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <a
                        href={
                          activeStore.location
                            ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
                                `${activeStore.location.lat},${activeStore.location.lng}`
                              )}`
                            : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
                                `${activeStore.storeName} ${activeStore.address || 'Venezuela'}`
                              )}`
                        }
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 text-xs font-extrabold text-slate-950"
                      >
                        <MapPin className="w-3.5 h-3.5 text-amber-700" />
                        Ver ubicación de la tienda
                        <ExternalLink className="w-3 h-3 text-amber-700" />
                      </a>
                      {activeStore.whatsappPublic && (
                        <a
                          href={`https://wa.me/${activeStore.whatsappPublic.replace(/\D/g, '')}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-900"
                        >
                          <Phone className="w-3.5 h-3.5 text-emerald-600" />
                          Contactar tienda
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setChatInitialTarget({
                            merchantId: activeStore.merchantId,
                            storeSlug: activeStore.slug,
                            storeName: activeStore.storeName,
                            storeLogoUrl: activeStore.logoUrl,
                          });
                          setChatModalOpen(true);
                        }}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 text-xs font-extrabold text-amber-300 cursor-pointer"
                      >
                        <MessageSquare className="w-3.5 h-3.5" />
                        Abrir chat con la tienda
                      </button>
                    </div>
                  </div>

                  {/* Delivery Info for Buyer's location */}
                  {(() => {
                    const delivOk = isStoreDeliveryAvailable(
                      activeStore.deliveryEnabled,
                      activeStore.deliveryConfig
                    );
                    const deliv = calculateStoreDeliveryFee({
                      deliveryEnabled: activeStore.deliveryEnabled,
                      deliveryConfig: activeStore.deliveryConfig,
                      storeLocation: activeStore.location,
                      buyerLocation: buyer.location,
                      buyerAddressText: buyer.address,
                      productsSubtotalUsd: 1,
                    });
                    return (
                      <div
                        className={`p-3.5 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2 ${
                          delivOk
                            ? 'bg-amber-50 border-amber-200'
                            : 'bg-slate-100 border-slate-300'
                        }`}
                      >
                        <span className="inline-flex items-center gap-2 font-bold text-slate-900">
                          <Truck className={`w-4 h-4 ${delivOk ? 'text-amber-700' : 'text-slate-600'}`} />
                          {deliv.zoneLabel}
                        </span>
                        <span className="font-mono font-bold text-slate-950 tabular-nums">
                          {deliv.available ? `Tarifa delivery: $${deliv.feeUsd.toFixed(2)}` : deliv.reason}
                        </span>
                      </div>
                    );
                  })()}
                </section>

                {/* Store Products */}
                <section className="space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                    <h2 className="font-display text-lg font-extrabold text-slate-950">
                      Catálogo de {activeStore.storeName} ({activeStoreFilteredProducts.length})
                    </h2>
                    <div className="relative w-full sm:w-72">
                      <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="search"
                        value={storeProductQuery}
                        onChange={(e) => setStoreProductQuery(e.target.value)}
                        placeholder="Buscar en esta tienda..."
                        className="w-full pl-9 pr-8 py-2 text-xs bg-white border border-slate-300 rounded-xl"
                      />
                    </div>
                  </div>
                  {activeStoreFilteredProducts.length === 0 ? (
                    <div className="aev-card p-6 text-center text-xs text-slate-600">
                      No encontramos productos en esta tienda con ese filtro.
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                      {activeStoreFilteredProducts.map((p) => (
                        <ProductCard
                          key={p.id}
                          product={p}
                          rateNum={rateNum}
                          storeDeliveryEnabled={isStoreDeliveryAvailable(
                            activeStore.deliveryEnabled,
                            activeStore.deliveryConfig
                          )}
                          onAdd={() => addToCart(p)}
                        />
                      ))}
                    </div>
                  )}
                </section>

                {/* Reviews & No-Delivery Store Rating Form */}
                <section className="aev-card p-6 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="font-display text-base font-extrabold text-slate-950">
                      Valoraciones de la tienda ({activeStoreReviews.length})
                    </h2>
                    {!isStoreDeliveryAvailable(activeStore.deliveryEnabled, activeStore.deliveryConfig) && (
                      <span className="px-2.5 py-1 rounded-lg bg-slate-100 border border-slate-200 text-[11px] font-bold text-slate-700">
                        Modo observación · Calificación abierta a compradores registrados
                      </span>
                    )}
                  </div>

                  {!isStoreDeliveryAvailable(activeStore.deliveryEnabled, activeStore.deliveryConfig) && (
                    <form
                      onSubmit={handleNoDeliveryRatingSubmit}
                      className="p-4 rounded-xl bg-amber-50/70 border border-amber-200 space-y-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs font-extrabold text-slate-950">
                          {activeStoreReviews.some((r) => r.buyerUid === buyer.id)
                            ? 'Actualizar tu calificación de esta tienda'
                            : 'Calificar esta tienda (sin delivery)'}
                        </p>
                        <div className="flex items-center gap-1">
                          {[1, 2, 3, 4, 5].map((n) => (
                            <button
                              key={n}
                              type="button"
                              onClick={() => setObsRating(n)}
                              aria-label={`${n} estrellas`}
                              className={`p-1 rounded cursor-pointer ${
                                obsRating >= n ? 'text-amber-500' : 'text-slate-300'
                              }`}
                            >
                              <Star
                                className={`w-4 h-4 ${obsRating >= n ? 'fill-amber-400 text-amber-500' : ''}`}
                              />
                            </button>
                          ))}
                        </div>
                      </div>
                      <textarea
                        rows={2}
                        required
                        minLength={4}
                        maxLength={600}
                        value={obsComment}
                        onChange={(e) => setObsComment(e.target.value)}
                        placeholder="Comparte tu experiencia observando el catálogo, precios o atención de esta tienda..."
                        className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl"
                      />
                      <div className="flex justify-end">
                        <button
                          type="submit"
                          disabled={submittingObsRating}
                          className="px-4 py-2 rounded-xl aev-btn-dark text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          {submittingObsRating ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Star className="w-3.5 h-3.5 text-amber-400" />
                          )}
                          {activeStoreReviews.some((r) => r.buyerUid === buyer.id)
                            ? 'Actualizar calificación'
                            : 'Publicar calificación'}
                        </button>
                      </div>
                    </form>
                  )}

                  {activeStoreReviews.length === 0 ? (
                    <p className="text-xs text-slate-500">
                      {isStoreDeliveryAvailable(activeStore.deliveryEnabled, activeStore.deliveryConfig)
                        ? 'Solo los compradores con entrega confirmada pueden dejar reseñas verificadas.'
                        : 'Aún no hay calificaciones para esta tienda. Sé el primero en calificar arriba.'}
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {activeStoreReviews.map((r) => (
                        <article key={r.id} className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-bold text-slate-900">{r.buyerAlias}</span>
                            <span className="inline-flex items-center gap-1 text-xs font-bold text-amber-600 tabular-nums">
                              {'★'.repeat(r.rating)}
                            </span>
                          </div>
                          <p className="text-xs text-slate-700">{r.comment}</p>
                          {r.imageUrls.length > 0 && (
                            <div className="flex gap-2 pt-1">
                              {r.imageUrls.map((u, i) => (
                                <img key={i} src={u} alt="Foto reseña" className="w-14 h-14 rounded-lg object-cover border" />
                              ))}
                            </div>
                          )}
                        </article>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            ) : (
              <section className="space-y-4">
                {storeLoadError && (
                  <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-300 text-xs font-semibold text-amber-950 flex items-center justify-between gap-2">
                    <span>{storeLoadError}</span>
                    <button type="button" onClick={() => setStoreLoadError(null)} className="cursor-pointer">
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                )}
                <h1 className="font-display text-xl font-extrabold text-slate-950">
                  Tiendas activas en Venezuela ({nearbyStores.length})
                </h1>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {nearbyStores.map(({ store, distanceKm }) => (
                    <article
                      key={store.slug}
                      onClick={() => void openStoreDetail(store.slug)}
                      className="aev-card p-5 hover:border-amber-400 cursor-pointer space-y-3"
                    >
                      <div className="flex items-start gap-3.5">
                        <img
                          src={store.logoUrl || './assets/aistudio/favicon_36039323.jpeg'}
                          alt={store.storeName}
                          className="w-14 h-14 rounded-xl object-cover border border-slate-200 shrink-0"
                        />
                        <div className="min-w-0 flex-1">
                          <h2 className="font-display text-base font-extrabold text-slate-950 truncate">
                            {store.storeName}
                          </h2>
                          <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                            <VerificationBadge verified={store.verified} size="sm" />
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-extrabold tabular-nums ${
                                (store.strikes ?? 0) > 0
                                  ? 'bg-orange-100 text-orange-900 border border-orange-300'
                                  : 'bg-slate-100 text-slate-600'
                              }`}
                            >
                              Strikes: {store.strikes ?? 0}/3
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-500 truncate mt-1">{store.address}</p>
                        </div>
                      </div>
                      <p className="text-xs text-slate-600 line-clamp-2">{store.description}</p>
                      <div className="flex items-center justify-between text-xs pt-2 border-t border-slate-100">
                        <span className="font-mono text-slate-600 tabular-nums">
                          {distanceKm < 900 ? `~${distanceKm} km` : 'Venezuela'}
                          {' · '}
                          {isStoreDeliveryAvailable(store.deliveryEnabled, store.deliveryConfig)
                            ? 'Con delivery'
                            : 'Solo ver y calificar'}
                        </span>
                        <span className="font-bold text-slate-950">Explorar tienda →</span>
                      </div>
                    </article>
                  ))}
                </div>
              </section>
            )}
          </>
        )}

        {/* ================= UNIFIED MULTI-STORE CART & SINGLE CHECKOUT ================= */}
        {tab === 'cart' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <section className="lg:col-span-7 space-y-4">
              <div className="flex items-center justify-between">
                <h1 className="font-display text-xl font-extrabold text-slate-950">
                  Carrito unificado multitienda ({totalCartItemsCount})
                </h1>
                {cart.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setCart([])}
                    className="text-xs font-bold text-red-600 hover:underline cursor-pointer"
                  >
                    Vaciar carrito
                  </button>
                )}
              </div>

              {groupedCart.length === 0 ? (
                <div className="aev-card p-10 text-center space-y-3">
                  <ShoppingCart className="w-10 h-10 text-slate-300 mx-auto" />
                  <p className="text-sm font-bold text-slate-800">Tu carrito está vacío</p>
                  <p className="text-xs text-slate-500">
                    Puedes agregar productos de varias tiendas a la vez y pagar todo en una sola compra.
                  </p>
                  <button
                    type="button"
                    onClick={() => setTab('home')}
                    className="px-5 py-2.5 rounded-xl aev-btn-primary text-xs cursor-pointer"
                  >
                    Explorar productos
                  </button>
                </div>
              ) : (
                groupedCart.map((group) => (
                  <div key={group.merchantId} className="aev-card overflow-hidden">
                    <div className="px-4 py-3 bg-amber-50 border-b border-amber-200 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Store className="w-4 h-4 text-amber-700" />
                        <span className="font-display text-sm font-extrabold text-slate-950">
                          {group.storeName}
                        </span>
                      </div>
                      <span className="text-xs font-mono font-bold text-slate-800 tabular-nums">
                        Subtotal: ${group.productsSubtotalUsd.toFixed(2)}
                      </span>
                    </div>
                    <div className="divide-y divide-slate-100">
                      {group.items.map((it) => (
                        <div key={it.productId} className="p-4 flex items-center gap-3">
                          <img
                            src={resolveProductImageSrc(it.imageUrl)}
                            alt={it.productName}
                            referrerPolicy="no-referrer"
                            onError={(e) => {
                              e.currentTarget.onerror = null;
                              e.currentTarget.src = './assets/aistudio/favicon_36039323.jpeg';
                            }}
                            className="w-14 h-14 rounded-xl object-cover border border-slate-200 bg-white shrink-0"
                          />
                          <div className="flex-1 min-w-0">
                            <p className="text-xs font-bold text-slate-950 truncate">{it.productName}</p>
                            <p className="text-[11px] font-mono text-slate-600 tabular-nums">
                              ${it.unitPriceUsd.toFixed(2)} c/u
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => updateCartQty(it.productId, -1)}
                              className="w-7 h-7 rounded-lg border border-slate-300 flex items-center justify-center hover:bg-slate-100 cursor-pointer"
                            >
                              <Minus className="w-3 h-3" />
                            </button>
                            <span className="w-6 text-center text-xs font-mono font-bold tabular-nums">
                              {it.quantity}
                            </span>
                            <button
                              type="button"
                              onClick={() => updateCartQty(it.productId, 1)}
                              className="w-7 h-7 rounded-lg border border-slate-300 flex items-center justify-center hover:bg-slate-100 cursor-pointer"
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                          </div>
                          <div className="text-right min-w-[70px]">
                            <p className="text-xs font-mono font-extrabold text-slate-950 tabular-nums">
                              ${(it.unitPriceUsd * it.quantity).toFixed(2)}
                            </p>
                            <button
                              type="button"
                              onClick={() => removeFromCart(it.productId)}
                              className="text-[11px] text-red-600 hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                              Quitar
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                    <div
                      className={`px-4 py-2.5 border-t flex items-center justify-between gap-2 text-xs ${
                        group.deliveryAvailable
                          ? 'bg-slate-50 border-slate-100'
                          : 'bg-red-50 border-red-200'
                      }`}
                    >
                      <span
                        className={`flex items-center gap-1.5 ${
                          group.deliveryAvailable ? 'text-slate-600' : 'text-red-800 font-bold'
                        }`}
                      >
                        <Truck
                          className={`w-3.5 h-3.5 ${group.deliveryAvailable ? 'text-amber-600' : 'text-red-600'}`}
                        />
                        {group.deliveryAvailable ? group.deliveryZoneLabel : group.deliveryReason || group.deliveryZoneLabel}
                      </span>
                      {group.deliveryAvailable ? (
                        <span className="font-mono font-bold text-slate-900 tabular-nums">
                          Delivery: ${group.deliveryCostUsd.toFixed(2)}
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            setCart((prev) => prev.filter((it) => it.merchantId !== group.merchantId))
                          }
                          className="text-[11px] font-bold text-red-700 underline whitespace-nowrap cursor-pointer"
                        >
                          Quitar tienda
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </section>

            {/* Single Payment Checkout Form */}
            {groupedCart.length > 0 && (
              <section className="lg:col-span-5 aev-card p-6 space-y-5">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-display text-lg font-extrabold text-slate-950">
                    {checkoutStarted ? 'Elige cómo realizar tu compra' : 'Resumen para realizar compra'}
                  </h2>
                  {checkoutStarted && (
                    <button
                      type="button"
                      onClick={() => {
                        setCheckoutStarted(false);
                        setCheckoutError(null);
                      }}
                      className="text-xs font-bold text-slate-600 hover:text-slate-950 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      Atrás
                    </button>
                  )}
                </div>

                <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 space-y-1.5 text-xs">
                  <div className="flex justify-between">
                    <span className="text-slate-700">Subtotal productos ({groupedCart.length} tiendas):</span>
                    <span className="font-mono font-bold tabular-nums">${cartProductsTotalUsd.toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-700">Total delivery:</span>
                    <span className="font-mono font-bold tabular-nums">${cartDeliveryTotalUsd.toFixed(2)}</span>
                  </div>
                  <div className="pt-2 border-t border-amber-200 flex justify-between text-sm font-extrabold text-slate-950">
                    <span>Total general:</span>
                    <span className="font-mono tabular-nums">${cartGrandTotalUsd.toFixed(2)} USD</span>
                  </div>
                  {cartGrandTotalVes > 0 && (
                    <div className="flex justify-between text-xs font-mono font-bold text-amber-900 tabular-nums">
                      <span>Equivalente BCV ({rateNum.toFixed(2)}):</span>
                      <span>Bs. {cartGrandTotalVes.toFixed(2)}</span>
                    </div>
                  )}
                </div>

                <form onSubmit={handleCheckoutSubmit} className="space-y-4">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <label className="block text-xs font-bold text-slate-700">Dirección exacta de entrega *</label>
                      <button
                        type="button"
                        onClick={() => setShowCheckoutMap((v) => !v)}
                        className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-800 hover:underline cursor-pointer"
                      >
                        <MapPin className="w-3.5 h-3.5" />
                        {showCheckoutMap ? 'Ocultar minimapa' : 'Elegir ubicación en minimapa'}
                      </button>
                    </div>
                    <input
                      type="text"
                      required
                      value={checkoutAddress}
                      onChange={(e) => setCheckoutAddress(e.target.value)}
                      className="mt-1 w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
                    />
                    {showCheckoutMap && (
                      <div className="mt-2">
                        <VenezuelaMapPicker
                          value={checkoutLoc}
                          onChange={(loc) => loc && setCheckoutLoc(loc)}
                          onAddressAnalyzed={(analysis) => {
                            if (analysis.streetAddress) setCheckoutAddress(analysis.streetAddress);
                          }}
                          title="Ubicación de entrega en Venezuela"
                        />
                      </div>
                    )}
                  </div>

                  {hasUnavailableDeliveryGroup && (
                    <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900 flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      Hay una tienda en tu carrito sin delivery disponible o fuera de cobertura. Quítala antes de continuar.
                    </div>
                  )}

                  {!checkoutStarted ? (
                    <div className="space-y-2.5 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setCheckoutError(null);
                          setCheckoutStarted(true);
                        }}
                        className="w-full py-3.5 rounded-xl aev-btn-primary text-sm font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer"
                      >
                        <ShoppingBag className="w-4 h-4" />
                        Realizar
                      </button>
                      <p className="text-[11px] text-center text-slate-500">
                        Al pulsar <strong>Realizar</strong> podrás elegir entre <strong>Pago Móvil</strong>, <strong>Transferencia</strong> o <strong>Fiado</strong> (si la tienda tiene entrega activa).
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-4 pt-2 border-t border-slate-200">
                      <div>
                        <p className="text-xs font-bold text-slate-800 mb-2">
                          Selecciona una modalidad para continuar:
                        </p>
                        <div className="grid grid-cols-3 gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setCheckoutError(null);
                              setPayMethod('pago_movil');
                            }}
                            className={`py-2.5 px-2 rounded-xl text-xs font-extrabold border inline-flex flex-col items-center justify-center gap-1 cursor-pointer transition-colors ${
                              payMethod === 'pago_movil'
                                ? 'bg-amber-400 border-amber-500 text-slate-950 shadow-xs'
                                : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            <CreditCard className="w-4 h-4" />
                            <span>Pago Móvil</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setCheckoutError(null);
                              setPayMethod('transferencia');
                            }}
                            className={`py-2.5 px-2 rounded-xl text-xs font-extrabold border inline-flex flex-col items-center justify-center gap-1 cursor-pointer transition-colors ${
                              payMethod === 'transferencia'
                                ? 'bg-amber-400 border-amber-500 text-slate-950 shadow-xs'
                                : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            <Building2 className="w-4 h-4" />
                            <span>Transferencia</span>
                          </button>

                          <button
                            type="button"
                            disabled={!canUseFiado}
                            onClick={() => {
                              if (!canUseFiado) return;
                              setCheckoutError(null);
                              setPayMethod('fiado');
                            }}
                            title={
                              canUseFiado
                                ? 'Solicitar Fiado y recibir en tu domicilio'
                                : 'No disponible: la tienda no cuenta con entrega a domicilio'
                            }
                            className={`py-2.5 px-2 rounded-xl text-xs font-extrabold border inline-flex flex-col items-center justify-center gap-1 transition-colors ${
                              !canUseFiado
                                ? 'bg-slate-100 border-slate-200 text-slate-400 opacity-55 cursor-not-allowed'
                                : payMethod === 'fiado'
                                  ? 'bg-slate-950 border-slate-950 text-amber-300 shadow-xs cursor-pointer'
                                  : 'bg-white border-slate-300 text-slate-800 hover:bg-amber-50 cursor-pointer'
                            }`}
                          >
                            <Clock className="w-4 h-4" />
                            <span>Fiado</span>
                          </button>
                        </div>

                        {!canUseFiado && (
                          <p className="mt-2 text-[11px] font-semibold text-red-700">
                            La opción <strong>Fiado</strong> no está disponible cuando alguna tienda en el carrito no tiene entrega a domicilio habilitada.
                          </p>
                        )}
                      </div>

                      {payMethod === 'pago_movil' && (
                        <>
                          <div className="p-4 rounded-xl bg-slate-950 text-white space-y-2 text-xs">
                            <p className="font-bold text-amber-400 flex items-center gap-1.5">
                              <CreditCard className="w-3.5 h-3.5" />
                              Datos de Pago Móvil oficial de AlExpressVE:
                            </p>
                            {paymentMethods?.mobileEnabled ? (
                              <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800 space-y-1">
                                <p className="font-bold text-white">Banco: {paymentMethods.mobileBank}</p>
                                <p className="font-mono text-amber-300">
                                  Tel: {paymentMethods.mobilePhone} · CI/RIF: {paymentMethods.mobileDocument}
                                </p>
                                <p className="text-slate-300">Titular: {paymentMethods.mobileHolder}</p>
                              </div>
                            ) : (
                              <p className="text-amber-300">
                                El administrador aún no activa Pago Móvil en Consola Admin → Configuración de cobros.
                              </p>
                            )}
                          </div>

                          <div className="grid grid-cols-2 gap-2">
                            <input
                              type="text"
                              required
                              value={payBankOrigin}
                              onChange={(e) => setPayBankOrigin(e.target.value)}
                              placeholder="Banco emisor"
                              className="px-3 py-2 text-xs border border-slate-300 rounded-xl"
                            />
                            <input
                              type="text"
                              required
                              value={payReference}
                              onChange={(e) => setPayReference(e.target.value)}
                              placeholder="N° de referencia"
                              className="px-3 py-2 text-xs border border-slate-300 rounded-xl font-mono"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-700">Fecha y hora del Pago Móvil</label>
                            <input
                              type="datetime-local"
                              required
                              value={payDateTime}
                              onChange={(e) => setPayDateTime(e.target.value)}
                              className="mt-1 w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-700 mb-1">
                              Captura del comprobante *
                            </label>
                            <label className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-dashed border-slate-400 bg-slate-50 hover:bg-amber-50 text-xs font-bold cursor-pointer">
                              <Upload className="w-4 h-4 text-amber-600" />
                              {proofFile ? proofFile.name : 'Subir captura del Pago Móvil'}
                              <input
                                type="file"
                                accept="image/*"
                                onChange={(e) => setProofFile(e.target.files?.[0] || null)}
                                className="sr-only"
                              />
                            </label>
                          </div>
                        </>
                      )}

                      {payMethod === 'transferencia' && (
                        <>
                          <div className="p-4 rounded-xl bg-slate-950 text-white space-y-2 text-xs">
                            <p className="font-bold text-amber-400 flex items-center gap-1.5">
                              <Building2 className="w-3.5 h-3.5" />
                              Datos de Transferencia bancaria oficial de AlExpressVE:
                            </p>
                            {paymentMethods?.transferEnabled ? (
                              <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800 space-y-1">
                                <p className="font-bold text-white">
                                  Banco: {paymentMethods.transferBank} ({paymentMethods.transferAccountType})
                                </p>
                                <p className="font-mono text-amber-300">Cuenta: {paymentMethods.transferAccountNumber}</p>
                                <p className="text-slate-300">
                                  Titular: {paymentMethods.transferHolder} · {paymentMethods.transferDocument}
                                </p>
                              </div>
                            ) : (
                              <p className="text-amber-300">
                                El administrador aún no activa Transferencia bancaria en Consola Admin → Configuración de cobros.
                              </p>
                            )}
                          </div>

                          <div className="grid grid-cols-2 gap-2">
                            <input
                              type="text"
                              required
                              value={payBankOrigin}
                              onChange={(e) => setPayBankOrigin(e.target.value)}
                              placeholder="Banco emisor"
                              className="px-3 py-2 text-xs border border-slate-300 rounded-xl"
                            />
                            <input
                              type="text"
                              required
                              value={payReference}
                              onChange={(e) => setPayReference(e.target.value)}
                              placeholder="N° de referencia"
                              className="px-3 py-2 text-xs border border-slate-300 rounded-xl font-mono"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-700">Fecha y hora de la transferencia</label>
                            <input
                              type="datetime-local"
                              required
                              value={payDateTime}
                              onChange={(e) => setPayDateTime(e.target.value)}
                              className="mt-1 w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-700 mb-1">
                              Captura del comprobante *
                            </label>
                            <label className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-dashed border-slate-400 bg-slate-50 hover:bg-amber-50 text-xs font-bold cursor-pointer">
                              <Upload className="w-4 h-4 text-amber-600" />
                              {proofFile ? proofFile.name : 'Subir captura de la transferencia'}
                              <input
                                type="file"
                                accept="image/*"
                                onChange={(e) => setProofFile(e.target.files?.[0] || null)}
                                className="sr-only"
                              />
                            </label>
                          </div>
                        </>
                      )}

                      {payMethod === 'fiado' && canUseFiado && (
                        <div className="space-y-3">
                          <div className="p-4 rounded-xl bg-slate-950 text-white space-y-2.5 text-xs">
                            <p className="font-bold text-amber-400 flex items-center gap-1.5">
                              <Truck className="w-4 h-4 shrink-0" />
                              Fiado directo al Almacén del vendedor (entrega en tu casa)
                            </p>
                            <p className="text-slate-300 leading-relaxed">
                              Se enviarán todos tus datos al vendedor en su sección{' '}
                              <strong className="text-white">Almacén / Despensa → Fiados</strong> para que lleve los productos hasta tu domicilio:
                            </p>
                            <div className="p-3 rounded-lg bg-slate-900 border border-slate-800 space-y-1 text-[11px]">
                              <p>
                                <span className="text-slate-400">Cliente:</span>{' '}
                                <strong className="text-white">{buyer.fullName}</strong> ({buyer.cedula})
                              </p>
                              <p className="font-mono">
                                <span className="text-slate-400 font-sans">Teléfono:</span> {buyer.phone}
                              </p>
                              <p>
                                <span className="text-slate-400">Correo:</span> {buyer.email}
                              </p>
                              <p>
                                <span className="text-slate-400">Dirección de entrega:</span>{' '}
                                <span className="text-amber-300 font-semibold">{checkoutAddress}</span>
                              </p>
                              <p className="font-mono text-slate-400">
                                Pin VE: {checkoutLoc.lat.toFixed(5)}, {checkoutLoc.lng.toFixed(5)}
                              </p>
                            </div>
                          </div>

                          <div>
                            <label className="block text-xs font-bold text-slate-700 mb-1">
                              Nota para el vendedor / fecha de pago (opcional)
                            </label>
                            <input
                              type="text"
                              maxLength={350}
                              value={fiadoNotes}
                              onChange={(e) => setFiadoNotes(e.target.value)}
                              placeholder="Ej. Pago el viernes / Casa portón azul, tocar timbre"
                              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
                            />
                          </div>
                        </div>
                      )}

                      <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-950 flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-start gap-2 leading-relaxed">
                          <Camera className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                          <span>
                            <strong>Condición de delivery:</strong> Al completar tu pedido aceptas que en cada entrega por delivery el vendedor debe tomar obligatoriamente una foto (o video) de confirmación para la Administración.
                          </span>
                        </span>
                        <button
                          type="button"
                          onClick={() => setShowBuyerTermsModal(true)}
                          className="font-bold text-amber-900 underline cursor-pointer shrink-0"
                        >
                          Ver Términos del Comprador
                        </button>
                      </div>

                      {checkoutError && (
                        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900 flex items-center gap-2">
                          <AlertCircle className="w-4 h-4 shrink-0" />
                          {checkoutError}
                        </div>
                      )}

                      <button
                        type="submit"
                        disabled={
                          submittingCheckout ||
                          buyer.suspended ||
                          hasUnavailableDeliveryGroup ||
                          (payMethod === 'fiado' && !canUseFiado)
                        }
                        className="w-full py-3 rounded-xl aev-btn-dark text-sm inline-flex items-center justify-center gap-2 disabled:opacity-45 cursor-pointer"
                      >
                        {submittingCheckout ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <CheckCircle2 className="w-4 h-4 text-amber-400" />
                        )}
                        {submittingCheckout
                          ? payMethod === 'fiado'
                            ? 'Confirmando Fiado...'
                            : 'Registrando compra...'
                          : payMethod === 'fiado'
                            ? 'Solicitar Fiado (requiere tu confirmación)'
                            : payMethod === 'transferencia'
                              ? 'Confirmar transferencia y enviar comprobante'
                              : 'Confirmar Pago Móvil y enviar comprobante'}
                      </button>
                    </div>
                  )}
                </form>
              </section>
            )}
          </div>
        )}

        {/* ================= ORDERS, TRACKING, CANCELLATIONS, REVIEWS & REFUNDS ================= */}
        {tab === 'orders' && (
          <div className="space-y-5">
            {checkoutSuccess && (
              <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-900 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                {checkoutSuccess}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <h1 className="font-display text-xl font-extrabold text-slate-950">
                Mis pedidos y reembolsos
              </h1>
              <div className="flex items-center gap-1.5 bg-white p-1 rounded-xl border border-slate-200">
                <button
                  type="button"
                  onClick={() => setOrdersSubTab('activos')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                    ordersSubTab === 'activos' ? 'bg-amber-400 text-slate-950' : 'text-slate-600'
                  }`}
                >
                  En curso ({activeSubOrders.length + activeFiadoOrders.length})
                </button>
                <button
                  type="button"
                  onClick={() => setOrdersSubTab('historial')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                    ordersSubTab === 'historial' ? 'bg-amber-400 text-slate-950' : 'text-slate-600'
                  }`}
                >
                  Historial ({archivedSubOrders.length + verifiedFiadoOrders.length})
                </button>
                <button
                  type="button"
                  onClick={() => setOrdersSubTab('reembolsos')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                    ordersSubTab === 'reembolsos' ? 'bg-amber-400 text-slate-950' : 'text-slate-600'
                  }`}
                >
                  Reembolsos ({refunds.length})
                </button>
              </div>
            </div>

            {subError && (
              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-300 text-xs font-semibold text-amber-950 flex items-center justify-between gap-2">
                <span>{subError}</span>
                <button type="button" onClick={() => setSubError(null)} className="cursor-pointer">
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {pendingPayments.length > 0 && (
              <section className="aev-card p-4 space-y-3 bg-amber-50/60 border-amber-300">
                <h2 className="font-display text-sm font-extrabold text-slate-950">
                  Pagos enviados y verificaciones ({pendingPayments.length})
                </h2>
                <div className="space-y-2.5">
                  {pendingPayments.map((mp) => (
                    <div
                      key={mp.id}
                      className="p-3.5 rounded-xl bg-white border border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs"
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-bold text-slate-950">Compra #{mp.id.slice(0, 8)}</span>
                          <span
                            className={`px-2 py-0.5 rounded-md font-bold ${
                              mp.paymentStatus === 'rejected'
                                ? 'bg-red-100 text-red-900'
                                : 'bg-amber-100 text-amber-950'
                            }`}
                          >
                            {mp.paymentStatus === 'rejected' ? 'Pago rechazado — requiere corrección' : 'En verificación'}
                          </span>
                        </div>
                        <p className="text-slate-600 font-mono">
                          Ref: {mp.paymentReference} · ${mp.grandTotalUsd.toFixed(2)} USD (Bs. {mp.grandTotalVes.toLocaleString('es-VE')})
                        </p>
                        {mp.paymentStatus === 'rejected' && mp.paymentRejectionReason && (
                          <p className="text-red-800 font-semibold">Motivo: {mp.paymentRejectionReason}</p>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        {mp.paymentProofUrl && (
                          <button
                            type="button"
                            onClick={() =>
                              setPreviewReceipt({
                                url: mp.paymentProofUrl,
                                title: `Comprobante enviado · Compra #${mp.id.slice(0, 8)}`,
                              })
                            }
                            className="px-3 py-1.5 rounded-xl border border-slate-300 font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                          >
                            Ver envío
                          </button>
                        )}
                        {mp.paymentStatus === 'rejected' && (
                          <button
                            type="button"
                            onClick={() => {
                              setResubmitTarget(mp);
                              setResubMethod(mp.paymentMethod);
                              setResubBank(mp.paymentBankOrigin);
                              setResubRef('');
                              setResubDate(formatLocalDateTimeInput());
                              setResubFile(null);
                            }}
                            className="px-3.5 py-1.5 rounded-xl aev-btn-primary cursor-pointer"
                          >
                            Corregir y reenviar
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {ordersSubTab !== 'reembolsos' &&
              (ordersSubTab === 'activos' ? activeFiadoOrders : verifiedFiadoOrders).length > 0 && (
                <section className="space-y-3">
                  <h2 className="font-display text-sm font-extrabold text-slate-950 flex items-center gap-2">
                    <Clock className="w-4 h-4 text-amber-600" />
                    Pedidos Fiados a domicilio ({(ordersSubTab === 'activos' ? activeFiadoOrders : verifiedFiadoOrders).length})
                  </h2>
                  <div className="space-y-3">
                    {(ordersSubTab === 'activos' ? activeFiadoOrders : verifiedFiadoOrders).map((fiado) => {
                      const deliveryText =
                        fiado.deliveryStatus === 'entregado'
                          ? 'Entregado en tu domicilio'
                          : fiado.deliveryStatus === 'en_camino'
                            ? 'El vendedor va en camino a tu casa'
                            : 'Pendiente de despacho en Almacén';
                      return (
                        <article key={fiado.id} className="aev-card p-5 space-y-3 border-amber-300 bg-amber-50/30">
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-display text-base font-extrabold text-slate-950">
                                  {fiado.storeName}
                                </span>
                                <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-950 text-amber-300 font-bold">
                                  Fiado a domicilio
                                </span>
                                <span
                                  className={`text-[11px] px-2 py-0.5 rounded font-bold ${
                                    fiado.deliveryStatus === 'entregado'
                                      ? 'bg-emerald-100 text-emerald-900'
                                      : fiado.deliveryStatus === 'en_camino'
                                        ? 'bg-sky-100 text-sky-900'
                                        : 'bg-amber-100 text-amber-950'
                                  }`}
                                >
                                  {deliveryText}
                                </span>
                              </div>
                              <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                                Fiado #{fiado.id.slice(0, 8)} · {new Date(fiado.createdAt).toLocaleString('es-VE')}
                              </p>
                            </div>
                            <div className="text-right">
                              <p className="font-mono text-sm font-extrabold text-slate-950 tabular-nums">
                                ${fiado.totalUsd.toFixed(2)} USD
                              </p>
                              <p className="text-[11px] font-semibold text-slate-600">
                                {fiado.paymentVerified
                                  ? 'Pago verificado por tienda'
                                  : fiado.buyerConfirmed === false && !fiado.stockDeducted
                                    ? 'Pendiente de tu confirmación'
                                    : fiado.stockDeducted
                                      ? 'Confirmado · Stock descontado · Pago pendiente'
                                      : 'Fiado pendiente de pago'}
                              </p>
                            </div>
                          </div>

                          <div className="text-xs bg-white p-3 rounded-xl border border-slate-200 space-y-1">
                            {fiado.items.map((it) => (
                              <div key={it.productId} className="flex justify-between">
                                <span className="font-semibold text-slate-800">
                                  {it.quantity}× {it.name}
                                </span>
                                <span className="font-mono font-bold tabular-nums">${it.subtotalUsd.toFixed(2)}</span>
                              </div>
                            ))}
                            {fiado.deliveryCostUsd !== undefined && (
                              <div className="flex justify-between text-slate-500 pt-1 border-t border-slate-100">
                                <span>Delivery ({fiado.deliveryZoneLabel || 'Domicilio'}):</span>
                                <span className="font-mono tabular-nums">${fiado.deliveryCostUsd.toFixed(2)}</span>
                              </div>
                            )}
                          </div>

                          {fiado.deliveryAddress && (
                            <p className="text-xs text-slate-700 flex items-center gap-1.5">
                              <MapPin className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                              <span>Entrega en: {fiado.deliveryAddress}</span>
                            </p>
                          )}

                          {fiado.deliveryProofUrl && (
                            <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs">
                              <span className="font-semibold text-emerald-900 inline-flex items-center gap-1.5">
                                <Camera className="w-3.5 h-3.5 text-emerald-700" />
                                Foto/video de entrega registrado
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  setPreviewReceipt({
                                    url: fiado.deliveryProofUrl || '',
                                    title: `Evidencia de entrega · Fiado #${fiado.id.slice(0, 8)}`,
                                    mediaType: fiado.deliveryProofType,
                                  })
                                }
                                className="font-bold text-emerald-800 underline cursor-pointer"
                              >
                                Ver evidencia de entrega
                              </button>
                            </div>
                          )}

                          {fiado.buyerConfirmed === false && !fiado.paymentVerified && (
                            <div className="p-3 rounded-xl bg-amber-100/80 border border-amber-300 flex flex-wrap items-center justify-between gap-2 text-xs">
                              <span className="font-semibold text-amber-950">
                                Confirma esta solicitud para que el vendedor reserve y descuente el stock de inmediato.
                              </span>
                              <button
                                type="button"
                                disabled={confirmingFiadoId === fiado.id}
                                onClick={() => void handleConfirmExistingFiado(fiado)}
                                className="px-3.5 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 text-amber-300 font-extrabold cursor-pointer disabled:opacity-50"
                              >
                                {confirmingFiadoId === fiado.id
                                  ? 'Confirmando...'
                                  : 'Confirmar solicitud de fiado'}
                              </button>
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>
                </section>
              )}

            {ordersSubTab !== 'reembolsos' ? (
              <div className="space-y-4">
                {(ordersSubTab === 'activos' ? activeSubOrders : archivedSubOrders).length === 0 ? (
                  (ordersSubTab === 'activos' ? activeFiadoOrders : verifiedFiadoOrders).length === 0 ? (
                    <div className="aev-card p-10 text-center text-xs text-slate-500">
                      <History className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                      No hay subpedidos en esta sección.
                    </div>
                  ) : null
                ) : (
                  (ordersSubTab === 'activos' ? activeSubOrders : archivedSubOrders).map((so) => {
                    const stepPos =
                      so.status === 'Recepción confirmada'
                        ? ORDER_STEPS.length - 1
                        : ORDER_STEPS.indexOf(so.status);
                    const directCancelAllowed = canBuyerCancelDirectly(so.status);
                    const postPrepRequestAllowed =
                      (so.status === 'Preparando pedido' || so.status === 'En camino') &&
                      so.cancellationStatus !== 'requested';

                    return (
                      <article key={so.id} className="aev-card p-5 space-y-4">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-display text-base font-extrabold text-slate-950">
                                {so.storeName}
                              </span>
                              <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-amber-100 text-slate-900 font-bold">
                                {so.status}
                              </span>
                            </div>
                            <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                              Subpedido #{so.id.slice(0, 8)} · Compra #{so.masterPurchaseId.slice(0, 8)} ·{' '}
                              {new Date(so.createdAt).toLocaleString('es-VE')}
                            </p>
                          </div>

                          <div className="flex items-center gap-3">
                            <div className="text-right">
                              <p className="font-mono text-sm font-extrabold text-slate-950 tabular-nums">
                                ${so.totalChargeUsd.toFixed(2)} USD
                              </p>
                              <p className="text-[11px] font-mono text-slate-500 tabular-nums">
                                Delivery: ${so.deliveryCostUsd.toFixed(2)}
                              </p>
                            </div>
                            {/* Kebab Menu */}
                            <div data-order-kebab className="relative">
                              <button
                                type="button"
                                onClick={() => setOpenMenuId((cur) => (cur === so.id ? null : so.id))}
                                className="p-2 rounded-lg hover:bg-slate-100 text-slate-600 cursor-pointer"
                                aria-label="Más acciones"
                                aria-expanded={openMenuId === so.id}
                              >
                                <MoreVertical className="w-4 h-4" />
                              </button>
                              {openMenuId === so.id && (
                                <div className="absolute right-0 mt-1 w-48 bg-white border border-slate-200 rounded-xl shadow-lg z-20 p-1 text-xs">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setOpenMenuId(null);
                                      void openStoreDetail(so.storeSlug);
                                    }}
                                    className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-50 font-semibold cursor-pointer"
                                  >
                                    Ver tienda
                                  </button>
                                  {(directCancelAllowed || postPrepRequestAllowed) && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setOpenMenuId(null);
                                        setCancelTarget(so);
                                      }}
                                      className="w-full text-left px-3 py-2 rounded-lg hover:bg-red-50 text-red-700 font-semibold cursor-pointer"
                                    >
                                      {directCancelAllowed ? 'Cancelar pedido' : 'Solicitar cancelación'}
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Items */}
                        <div className="space-y-1.5 text-xs bg-slate-50 p-3 rounded-xl border border-slate-100">
                          {so.items.map((it, idx) => (
                            <div key={idx} className="flex justify-between">
                              <span className="font-semibold text-slate-800">
                                {it.quantity}× {it.name}
                              </span>
                              <span className="font-mono font-bold tabular-nums">
                                ${it.subtotalUsd.toFixed(2)}
                              </span>
                            </div>
                          ))}
                        </div>

                        {/* Step Progress Bar */}
                        {stepPos >= 0 && (
                          <div className="grid grid-cols-4 sm:grid-cols-7 gap-1.5">
                            {ORDER_STEPS.map((st, idx) => (
                              <div key={st} className="space-y-1">
                                <div
                                  className={`h-1.5 rounded-full ${
                                    idx <= stepPos ? 'bg-amber-400' : 'bg-slate-200'
                                  }`}
                                />
                                <p className="text-[10px] leading-tight text-slate-600 truncate" title={st}>
                                  {st}
                                </p>
                              </div>
                            ))}
                          </div>
                        )}

                        {so.rejectionReason && (
                          <p className="text-xs text-red-800 bg-red-50 border border-red-200 p-3 rounded-xl">
                            Motivo de rechazo de la tienda: {so.rejectionReason}
                          </p>
                        )}
                        {so.cancellationStatus === 'requested' && (
                          <p className="text-xs text-amber-900 bg-amber-50 border border-amber-200 p-3 rounded-xl">
                            Solicitud de cancelación en revisión administrativa: {so.cancellationReason}
                          </p>
                        )}
                        {so.deliveryProofUrl && (
                          <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs">
                            <span className="font-semibold text-emerald-900 inline-flex items-center gap-1.5">
                              <Camera className="w-3.5 h-3.5 text-emerald-700" />
                              Foto/video de entrega registrado por la tienda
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
                              Ver evidencia de entrega
                            </button>
                          </div>
                        )}

                        <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
                          {(so.status === 'Entregado' || so.status === 'Recepción confirmada') && !so.reviewed && (
                            <button
                              type="button"
                              onClick={() => setReviewTarget(so)}
                              className="px-4 py-2 rounded-xl aev-btn-primary text-xs cursor-pointer"
                            >
                              Calificar tienda y producto ★
                            </button>
                          )}
                          {(directCancelAllowed || postPrepRequestAllowed) && (
                            <button
                              type="button"
                              onClick={() => setCancelTarget(so)}
                              className="px-3.5 py-2 rounded-xl border border-red-200 text-red-700 hover:bg-red-50 text-xs font-bold cursor-pointer"
                            >
                              {directCancelAllowed ? 'Cancelar pedido' : 'Solicitar cancelación'}
                            </button>
                          )}
                        </div>
                      </article>
                    );
                  })
                )}
              </div>
            ) : (
              <div className="space-y-3">
                {refunds.length === 0 ? (
                  <div className="aev-card p-10 text-center text-xs text-slate-500">
                    No tienes reembolsos registrados.
                  </div>
                ) : (
                  refunds.map((rf) => (
                    <article key={rf.id} className="aev-card p-4 flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <p className="text-sm font-extrabold text-slate-950">
                          {rf.storeName} · ${rf.amountUsd.toFixed(2)} USD
                        </p>
                        <p className="text-xs text-slate-600">{rf.reason}</p>
                        {rf.referenceNumber && (
                          <p className="text-xs font-mono text-emerald-700 mt-1">
                            Ref: {rf.referenceNumber} · {rf.currency} {rf.amountPaid.toFixed(2)} ({rf.refundDate})
                          </p>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="px-2.5 py-1 rounded-lg bg-amber-100 text-xs font-bold text-slate-950">
                          {rf.status}
                        </span>
                        {rf.receiptUrl && (
                          <button
                            type="button"
                            onClick={() =>
                              setPreviewReceipt({
                                url: rf.receiptUrl || '',
                                title: `Comprobante de reembolso · ${rf.storeName}`,
                              })
                            }
                            className="text-xs font-bold text-amber-700 underline cursor-pointer"
                          >
                            Ver comprobante
                          </button>
                        )}
                      </div>
                    </article>
                  ))
                )}
              </div>
            )}
          </div>
        )}

        {/* ================= BUYER PROFILE TAB ================= */}
        {tab === 'profile' && (
          <div className="max-w-3xl mx-auto space-y-5">
            <div className="aev-card p-6 flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="font-display text-xl font-extrabold text-slate-950">{buyer.fullName}</h1>
                <p className="text-xs font-mono text-slate-600">
                  Cédula {buyer.cedula} · {buyer.email} · Identidad KYC aprobada
                </p>
              </div>
              <button
                type="button"
                onClick={() => void logoutFirebase()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-900 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                Cerrar sesión
              </button>
            </div>

            <form onSubmit={handleSaveBuyerProfile} className="aev-card p-6 space-y-4">
              <h2 className="font-display text-base font-extrabold text-slate-950">
                Dirección, teléfono y Pago Móvil privado (reembolsos)
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700">Teléfono (+58)</label>
                  <input
                    type="tel"
                    value={editPhone}
                    onChange={(e) => setEditPhone(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700">Dirección de entrega</label>
                  <input
                    type="text"
                    value={editAddress}
                    onChange={(e) => setEditAddress(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
                  />
                </div>
              </div>

              <VenezuelaMapPicker value={editLoc} onChange={(l) => l && setEditLoc(l)} title="Tu ubicación GPS en Venezuela" />

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-100">
                <input
                  type="text"
                  value={editPmBank}
                  onChange={(e) => setEditPmBank(e.target.value)}
                  placeholder="Banco Pago Móvil"
                  className="px-3 py-2 text-xs border border-slate-300 rounded-xl"
                />
                <input
                  type="tel"
                  value={editPmPhone}
                  onChange={(e) => setEditPmPhone(e.target.value)}
                  placeholder="Teléfono Pago Móvil"
                  className="px-3 py-2 text-xs border border-slate-300 rounded-xl"
                />
                <input
                  type="text"
                  value={editPmDoc}
                  onChange={(e) => setEditPmDoc(e.target.value)}
                  placeholder="Cédula Pago Móvil"
                  className="px-3 py-2 text-xs border border-slate-300 rounded-xl"
                />
                <input
                  type="text"
                  value={editPmHolder}
                  onChange={(e) => setEditPmHolder(e.target.value)}
                  placeholder="Titular Pago Móvil"
                  className="px-3 py-2 text-xs border border-slate-300 rounded-xl"
                />
              </div>

              <button type="submit" disabled={savingProfile} className="px-5 py-2.5 rounded-xl aev-btn-dark text-xs cursor-pointer">
                {savingProfile ? 'Guardando...' : 'Guardar cambios'}
              </button>
            </form>

            <div className="aev-card p-6 flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="font-display text-base font-extrabold text-slate-950">
                  Permisos de la aplicación
                </h2>
                <p className="text-xs text-slate-600 mt-0.5">
                  Activa ubicación GPS, cámara, notificaciones, micrófono y archivos directamente desde tu navegador/sistema o en Ajustes → Aplicaciones → AlExpressVE (APK).
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  openAppPermissionsPrompt({
                    title: 'Habilitar permisos de AlExpressVE',
                  })
                }
                className="px-4 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-extrabold cursor-pointer shrink-0"
              >
                Habilitar permisos
              </button>
            </div>
          </div>
        )}
      </main>

      {/* Mobile Bottom Nav (<= 15% height) */}
      <nav className="safe-bottom lg:hidden fixed bottom-0 inset-x-0 w-full max-w-full z-30 bg-white border-t border-slate-200 grid grid-cols-4 min-h-16">
        {(
          [
            ['home', 'Inicio', Home],
            ['stores', 'Tiendas', Store],
            ['cart', `Carrito (${totalCartItemsCount})`, ShoppingCart],
            ['orders', 'Pedidos', ShoppingBag],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`min-w-0 px-1 flex flex-col items-center justify-center gap-0.5 text-[11px] font-bold cursor-pointer ${
              tab === id ? 'text-slate-950 bg-amber-100/70' : 'text-slate-500'
            }`}
          >
            <Icon className="w-4 h-4 shrink-0" />
            <span className="truncate max-w-full">{label}</span>
          </button>
        ))}
      </nav>

      {/* Cancel Order Modal */}
      {cancelTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form onSubmit={handleCancelOrderSubmit} className="w-full max-w-md aev-card p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-extrabold text-slate-950">
                {canBuyerCancelDirectly(cancelTarget.status)
                  ? 'Cancelar subpedido directamente'
                  : 'Solicitar cancelación a administración'}
              </h3>
              <button type="button" onClick={() => setCancelTarget(null)} className="p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600">
              {canBuyerCancelDirectly(cancelTarget.status)
                ? 'Como la tienda aún no inicia preparación, puedes cancelar al instante y solicitar reembolso.'
                : 'El pedido ya se encuentra en preparación o en camino. Tu solicitud será evaluada por un administrador.'}
            </p>
            <textarea
              rows={3}
              required
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="Indica el motivo de la cancelación..."
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setCancelTarget(null)} className="px-4 py-2 text-xs font-bold text-slate-600">
                Volver
              </button>
              <button type="submit" disabled={actionBusy} className="px-4 py-2 rounded-xl bg-red-600 text-white text-xs font-bold cursor-pointer">
                {actionBusy ? 'Procesando...' : 'Confirmar'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Verified Review Modal */}
      {reviewTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form onSubmit={handleReviewSubmit} className="w-full max-w-md aev-card p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-extrabold text-slate-950">
                Valorar compra en {reviewTarget.storeName}
              </h3>
              <button type="button" onClick={() => setReviewTarget(null)} className="p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex items-center gap-2">
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setReviewRating(n)}
                  className={`p-2 rounded-lg border cursor-pointer ${
                    reviewRating >= n ? 'bg-amber-400 border-amber-500 text-slate-950' : 'bg-white border-slate-200 text-slate-400'
                  }`}
                >
                  <Star className="w-4 h-4 fill-current" />
                </button>
              ))}
            </div>
            <textarea
              rows={3}
              required
              value={reviewComment}
              onChange={(e) => setReviewComment(e.target.value)}
              placeholder="Cuéntale a otros compradores cómo fue el producto y la entrega..."
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
            />
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Fotos opcionales (máx. 3)</label>
              <input
                type="file"
                accept="image/*"
                multiple
                onChange={(e) => setReviewFiles(Array.from(e.target.files || []).slice(0, 3))}
                className="text-xs"
              />
            </div>
            <button type="submit" disabled={actionBusy} className="w-full py-2.5 rounded-xl aev-btn-dark text-xs cursor-pointer">
              {actionBusy ? 'Publicando reseña...' : 'Publicar reseña verificada'}
            </button>
          </form>
        </div>
      )}

      {/* Resubmit Rejected Payment Modal */}
      {resubmitTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form onSubmit={handleResubmitPaymentSubmit} className="w-full max-w-md aev-card p-6 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-extrabold text-slate-950">
                Reenviar comprobante · #{resubmitTarget.id.slice(0, 8)}
              </h3>
              <button type="button" onClick={() => setResubmitTarget(null)} className="p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            {resubmitTarget.paymentRejectionReason && (
              <p className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-900 font-semibold">
                Motivo anterior: {resubmitTarget.paymentRejectionReason}
              </p>
            )}
            <div className="grid grid-cols-2 gap-2">
              <select
                value={resubMethod}
                onChange={(e) => setResubMethod(e.target.value as 'pago_movil' | 'transferencia')}
                className="px-3 py-2 border border-slate-300 rounded-xl bg-white"
              >
                <option value="pago_movil">Pago Móvil</option>
                <option value="transferencia">Transferencia</option>
              </select>
              <input
                type="text"
                required
                value={resubBank}
                onChange={(e) => setResubBank(e.target.value)}
                placeholder="Banco emisor"
                className="px-3 py-2 border border-slate-300 rounded-xl"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                required
                value={resubRef}
                onChange={(e) => setResubRef(e.target.value)}
                placeholder="Nueva referencia"
                className="px-3 py-2 border border-slate-300 rounded-xl font-mono"
              />
              <input
                type="datetime-local"
                required
                value={resubDate}
                onChange={(e) => setResubDate(e.target.value)}
                className="px-3 py-2 border border-slate-300 rounded-xl"
              />
            </div>
            <label className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-dashed border-slate-400 bg-slate-50 hover:bg-amber-50 font-bold cursor-pointer">
              <Upload className="w-4 h-4 text-amber-600" />
              {resubFile ? resubFile.name : 'Adjuntar nuevo comprobante *'}
              <input
                type="file"
                accept="image/*"
                onChange={(e) => setResubFile(e.target.files?.[0] || null)}
                className="sr-only"
              />
            </label>
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setResubmitTarget(null)} className="px-3 py-2 rounded-xl bg-slate-100 font-bold cursor-pointer">
                Cancelar
              </button>
              <button type="submit" disabled={actionBusy} className="px-4 py-2 aev-btn-primary">
                {actionBusy ? 'Enviando...' : 'Reenviar comprobante'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Buyer Fiado Confirmation Modal */}
      {pendingFiadoConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="fiado-confirm-title"
          className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="w-full max-w-lg aev-card p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 id="fiado-confirm-title" className="font-display text-lg font-extrabold text-slate-950">
                  Confirmar solicitud de fiado
                </h3>
                <p className="text-xs text-slate-600 mt-1">
                  Verifica tus datos y los productos antes de confirmar el fiado con la tienda.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPendingFiadoConfirm(false)}
                className="p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer"
                aria-label="Cerrar confirmación de fiado"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1.5">
              <p>
                <strong>Comprador:</strong> {buyer.fullName} ({buyer.cedula})
              </p>
              <p className="font-mono">
                <strong>Teléfono:</strong> {buyer.phone}
              </p>
              <p>
                <strong>Dirección de entrega:</strong> {checkoutAddress}
              </p>
              <p className="font-mono font-extrabold text-slate-950 pt-1 border-t border-slate-200">
                Total Fiado: ${cartGrandTotalUsd.toFixed(2)} USD
                {cartGrandTotalVes > 0 ? ` · Bs. ${cartGrandTotalVes.toLocaleString('es-VE')}` : ''}
              </p>
            </div>

            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950 space-y-1">
              <p className="font-bold">Compromiso y reserva inmediata de inventario:</p>
              <p>
                Al confirmar esta solicitud de fiado, se descontarán inmediatamente las unidades del stock disponible de cada tienda incluso aunque el pago quede pendiente por verificar.
              </p>
            </div>

            <label className="flex items-start gap-2.5 text-xs text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={fiadoConfirmAck}
                onChange={(e) => setFiadoConfirmAck(e.target.checked)}
                className="mt-0.5 rounded border-slate-300"
              />
              <span>
                Confirmo mi solicitud de Fiado por <strong>${cartGrandTotalUsd.toFixed(2)} USD</strong> para recibirlo en mi domicilio y autorizo el envío de mis datos al vendedor.
              </span>
            </label>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setPendingFiadoConfirm(false)}
                className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-700 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={!fiadoConfirmAck || submittingCheckout}
                onClick={() => void executeFiadoSubmission()}
                className="px-4 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 text-amber-300 text-xs font-extrabold inline-flex items-center gap-1.5 disabled:opacity-45 cursor-pointer"
              >
                {submittingCheckout && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {submittingCheckout ? 'Confirmando...' : 'Confirmar solicitud de fiado'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* In-app Receipt Lightbox Modal (safe for Android WebView and data: URLs) */}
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
                download="comprobante-alexpressve"
                className="text-xs font-bold text-amber-800 underline"
              >
                Descargar comprobante
              </a>
            </div>
          </div>
        </div>
      )}

      <TermsModal
        open={showBuyerTermsModal}
        audience="buyer"
        onClose={() => setShowBuyerTermsModal(false)}
      />

      {chatModalOpen && (
        <StoreChatModal
          buyer={buyer}
          initialTarget={chatInitialTarget}
          threads={storeChats}
          onClose={() => setChatModalOpen(false)}
          onOpenStore={(slug) => void openStoreDetail(slug)}
        />
      )}
    </div>
  );
};

const ProductCard: React.FC<{
  product: Product;
  rateNum: number;
  storeDeliveryEnabled?: boolean;
  onAdd: () => void;
  onOpenStore?: () => void;
}> = ({ product, rateNum, storeDeliveryEnabled = true, onAdd, onOpenStore }) => {
  const unitUsd = effectiveUnitPriceUsd(product);
  const regularUsd = product.priceUsd || product.price;
  const unitVes = rateNum > 0 ? round2(unitUsd * rateNum) : product.priceVes || 0;
  const [tryDirectImg, setTryDirectImg] = useState(false);
  const resolvedImg = resolveProductImageSrc(product.imageUrl);
  const imgSrc =
    tryDirectImg && /^https?:\/\//i.test(product.imageUrl) ? product.imageUrl : resolvedImg;

  return (
    <article className="aev-card overflow-hidden flex flex-col justify-between group hover:border-amber-400 transition-colors">
      <div>
        <div className="relative aspect-[4/3] bg-slate-100 overflow-hidden">
          <img
            src={imgSrc}
            alt={product.name}
            referrerPolicy="no-referrer"
            onError={(e) => {
              if (!tryDirectImg && /^https?:\/\//i.test(product.imageUrl) && resolvedImg !== product.imageUrl) {
                setTryDirectImg(true);
                return;
              }
              e.currentTarget.onerror = null;
              e.currentTarget.src = './assets/aistudio/favicon_36039323.jpeg';
            }}
            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
          />
          {product.isOffer && product.offerPriceUsd && (
            <span className="absolute top-2 left-2 px-2 py-0.5 rounded bg-red-600 text-white text-[10px] font-extrabold uppercase">
              Oferta
            </span>
          )}
          {!storeDeliveryEnabled && (
            <span className="absolute bottom-2 left-2 px-2 py-0.5 rounded bg-slate-900/85 text-amber-200 text-[10px] font-bold">
              Sin delivery · Solo ver
            </span>
          )}
          {product.stock <= 0 && (
            <span className="absolute inset-0 bg-slate-950/60 text-white text-xs font-extrabold flex items-center justify-center">
              Agotado
            </span>
          )}
        </div>
        <div className="p-3.5 space-y-1">
          {onOpenStore && product.storeName && (
            <button
              type="button"
              onClick={onOpenStore}
              className="text-[11px] font-bold text-amber-700 hover:underline truncate block cursor-pointer"
            >
              {product.storeName}
            </button>
          )}
          <h3 className="text-xs sm:text-sm font-bold text-slate-950 line-clamp-2 leading-snug">
            {product.name}
          </h3>
          <div className="pt-1 flex items-baseline gap-2">
            <span className="font-mono text-sm sm:text-base font-extrabold text-slate-950 tabular-nums">
              ${unitUsd.toFixed(2)}
            </span>
            {product.isOffer && regularUsd > unitUsd && (
              <span className="font-mono text-[11px] text-slate-400 line-through tabular-nums">
                ${regularUsd.toFixed(2)}
              </span>
            )}
          </div>
          {unitVes > 0 && (
            <p className="text-[11px] font-mono text-slate-500 tabular-nums">
              Bs. {unitVes.toFixed(2)}
            </p>
          )}
        </div>
      </div>

      <div className="px-3.5 pb-3.5">
        {storeDeliveryEnabled ? (
          <button
            type="button"
            disabled={product.stock <= 0 || !product.available}
            onClick={onAdd}
            className="w-full py-2 rounded-xl aev-btn-primary text-xs inline-flex items-center justify-center gap-1.5 disabled:opacity-40 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            Agregar al carrito
          </button>
        ) : (
          <button
            type="button"
            disabled
            className="w-full py-2 rounded-xl bg-slate-100 border border-slate-200 text-slate-500 text-xs font-bold inline-flex items-center justify-center cursor-not-allowed"
          >
            Solo ver (sin delivery)
          </button>
        )}
      </div>
    </article>
  );
};
