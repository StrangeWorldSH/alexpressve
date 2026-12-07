import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  APIProvider,
  AdvancedMarker,
  Map as GoogleMap,
  Pin,
  useApiIsLoaded,
  useApiLoadingStatus,
  useMap,
} from '@vis.gl/react-google-maps';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  LocateFixed,
  MapPin,
  MapPinOff,
  Map as MapIcon,
  Search,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import {
  analyzeLocationAddress,
  getMapsConfig,
  searchVenezuelaLocation,
} from '../lib/api';
import {
  getNativeLocationIfAvailable,
  isCapacitorNativeApp,
  openAppPermissionsPrompt,
  openAppSettingsForPermissions,
  requestNativeLocationPermissionIfAvailable,
  subscribeCapacitorAppResume,
} from '../lib/device';
import {
  VENEZUELA_BOUNDS,
  VENEZUELA_MAP_CENTER,
  formatCoords,
  isInsideVenezuela,
} from '../lib/venezuela';
import { VenezuelaFallbackMinimap } from './VenezuelaFallbackMinimap';
import type { GeoAddressAnalysis, GeoSearchResult, StoreLocation } from '../types';

interface VenezuelaMapPickerProps {
  value: StoreLocation | null;
  onChange: (loc: StoreLocation | null) => void;
  onAddressAnalyzed?: (analysis: GeoAddressAnalysis) => void;
  title?: string;
}

const MapViewportController: React.FC<{
  target: { lat: number; lng: number; zoom: number } | null;
}> = ({ target }) => {
  const map = useMap();

  useEffect(() => {
    if (map && target) {
      map.panTo({ lat: target.lat, lng: target.lng });
      map.setZoom(target.zoom);
    }
  }, [map, target]);

  return null;
};

const VE_CITY_PRESETS = [
  { name: 'Caracas', lat: 10.4806, lng: -66.9036 },
  { name: 'Valencia', lat: 10.162, lng: -68.0077 },
  { name: 'Maracaibo', lat: 10.6427, lng: -71.6125 },
  { name: 'Barquisimeto', lat: 10.0678, lng: -69.3474 },
  { name: 'Maracay', lat: 10.2469, lng: -67.5958 },
  { name: 'Puerto La Cruz', lat: 10.2138, lng: -64.6328 },
  { name: 'Mérida', lat: 8.5897, lng: -71.1561 },
  { name: 'San Cristóbal', lat: 7.7669, lng: -72.225 },
  { name: 'Puerto Ordaz', lat: 8.2972, lng: -62.7417 },
];

const MapStatusObserver: React.FC<{
  canUseUbicarme: boolean;
  onMapFailed: () => void;
}> = ({ canUseUbicarme, onMapFailed }) => {
  const status = useApiLoadingStatus();
  const isLoaded = useApiIsLoaded();

  useEffect(() => {
    const s = String(status);
    if (s === 'AUTH_FAILURE' || s === 'FAILED') {
      onMapFailed();
    }
  }, [status, onMapFailed]);

  useEffect(() => {
    if (isLoaded) return;
    const timer = window.setTimeout(() => {
      onMapFailed();
    }, 4500);
    return () => window.clearTimeout(timer);
  }, [isLoaded, onMapFailed]);

  if (String(status) === 'AUTH_FAILURE' || String(status) === 'FAILED') {
    return (
      <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-start gap-2">
        <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
        <span>
          {canUseUbicarme
            ? 'Google Maps no pudo cargar en este dispositivo. Usa el minimapa, "Ubicarme" o selecciona tu ciudad abajo para fijar tu pin en Venezuela.'
            : 'Usa el minimapa interactivo o selecciona tu ciudad en Venezuela abajo para fijar tu PIN.'}
        </span>
      </div>
    );
  }

  if (!isLoaded) {
    return (
      <div className="flex items-center gap-2 text-xs text-slate-500">
        <Loader2 className="w-3.5 h-3.5 animate-spin text-rose-600" />
        <span>Cargando mapa interactivo de Venezuela...</span>
      </div>
    );
  }

  return null;
};

export const VenezuelaMapPicker: React.FC<VenezuelaMapPickerProps> = ({
  value,
  onChange,
  onAddressAnalyzed,
  title = 'Ubicación en Venezuela',
}) => {
  const [apiKey, setApiKey] = useState<string>(() => {
    const rawKey = ((import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined) || '')
      .trim()
      .replace(/^["']+|["']+$/g, '');
    if (
      !rawKey ||
      rawKey === 'MY_GOOGLE_MAPS_API_KEY' ||
      rawKey === 'GOOGLE_MAPS_API_KEY' ||
      rawKey.includes('aqui_tu_clave') ||
      rawKey.includes('tu_clave')
    ) {
      return '';
    }
    return rawKey;
  });
  const [mapFailed, setMapFailed] = useState(false);
  const [mapMode, setMapMode] = useState<'minimap' | 'google'>('minimap');
  const userChoseMinimapRef = useRef(false);
  const [locating, setLocating] = useState(false);
  const [analyzingStreet, setAnalyzingStreet] = useState(false);
  const [detectedStreet, setDetectedStreet] = useState<GeoAddressAnalysis | null>(null);
  const [permState, setPermState] = useState<'granted' | 'prompt' | 'denied' | 'unknown'>('unknown');
  const [locationAvailability, setLocationAvailability] = useState<'checking' | 'available' | 'off'>('checking');
  const [showActivateLocationModal, setShowActivateLocationModal] = useState(false);
  const [activatingLocation, setActivatingLocation] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [modalInIframeHint, setModalInIframeHint] = useState(false);
  const modalDismissedRef = useRef(false);
  const [showOpenNewTabHint, setShowOpenNewTabHint] = useState(false);
  const [geoMessage, setGeoMessage] = useState<{
    type: 'info' | 'success' | 'error';
    text: string;
  } | null>(null);
  const [cameraTarget, setCameraTarget] = useState<{
    lat: number;
    lng: number;
    zoom: number;
  } | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchingPlaces, setSearchingPlaces] = useState(false);
  const [searchResults, setSearchResults] = useState<GeoSearchResult[]>([]);
  const [searchFeedback, setSearchFeedback] = useState<string | null>(null);

  const canUseUbicarme = locationAvailability === 'available';

  useEffect(() => {
    const onQuotaExceeded = () => {
      setMapFailed(true);
      setMapMode('minimap');
    };
    window.addEventListener('gmp-quota-exceeded', onQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuotaExceeded);
  }, []);

  useEffect(() => {
    if (apiKey) {
      return;
    }
    let mounted = true;
    getMapsConfig()
      .then((res) => {
        if (mounted && res.apiKey) {
          setApiKey(res.apiKey);
        }
      })
      .catch(() => undefined);
    return () => {
      mounted = false;
    };
  }, [apiKey]);

  useEffect(() => {
    if (apiKey && !mapFailed && !userChoseMinimapRef.current) {
      setMapMode('google');
    }
  }, [apiKey, mapFailed]);

  // Detect live geolocation permission + device availability.
  // "Ubicarme" is ONLY exposed when permission is granted AND the device actually provides location.
  useEffect(() => {
    let active = true;
    let statusObj: PermissionStatus | null = null;

    const markLocationOff = (nextPerm: 'granted' | 'prompt' | 'denied' | 'unknown') => {
      if (!active) return;
      setPermState(nextPerm);
      setLocationAvailability('off');
      if (!modalDismissedRef.current) {
        setShowActivateLocationModal(true);
      }
    };

    const probeGrantedAvailability = () => {
      if (!active || !('geolocation' in navigator)) {
        markLocationOff('denied');
        return;
      }
      navigator.geolocation.getCurrentPosition(
        () => {
          if (!active) return;
          setPermState('granted');
          setLocationAvailability('available');
          setShowActivateLocationModal(false);
          setModalError(null);
          setModalInIframeHint(false);
        },
        () => {
          // Hardware GPS off, system location disabled, or permission blocked in container
          markLocationOff('granted');
        },
        {
          enableHighAccuracy: false,
          timeout: 4500,
          maximumAge: 60000,
        }
      );
    };

    if (!('geolocation' in navigator)) {
      markLocationOff('denied');
      return () => {
        active = false;
      };
    }

    if ('permissions' in navigator && navigator.permissions?.query) {
      navigator.permissions
        .query({ name: 'geolocation' as PermissionName })
        .then((perm) => {
          if (!active) return;
          statusObj = perm;
          setPermState(perm.state);
          if (perm.state === 'granted') {
            probeGrantedAvailability();
          } else {
            markLocationOff(perm.state);
          }

          perm.onchange = () => {
            if (!active) return;
            setPermState(perm.state);
            if (perm.state === 'granted') {
              probeGrantedAvailability();
            } else {
              modalDismissedRef.current = false;
              markLocationOff(perm.state);
            }
          };
        })
        .catch(() => {
          markLocationOff('unknown');
        });
    } else {
      // WebView/browser without Permissions API: keep Ubicarme hidden until verified
      markLocationOff('unknown');
    }

    const unsubResume = subscribeCapacitorAppResume(() => {
      if (!active) return;
      if ('permissions' in navigator && navigator.permissions?.query) {
        navigator.permissions
          .query({ name: 'geolocation' as PermissionName })
          .then((perm) => {
            if (!active) return;
            setPermState(perm.state);
            if (perm.state === 'granted') {
              probeGrantedAvailability();
            }
          })
          .catch(() => undefined);
      }
    });

    return () => {
      active = false;
      unsubResume();
      if (statusObj) {
        statusObj.onchange = null;
      }
    };
  }, []);

  const runStreetAnalysis = useCallback(
    async (lat: number, lng: number) => {
      setAnalyzingStreet(true);
      try {
        const analysis = await analyzeLocationAddress(lat, lng);
        setDetectedStreet(analysis);
        onAddressAnalyzed?.(analysis);
      } catch {
        // Ignore transient geocode failures
      } finally {
        setAnalyzingStreet(false);
      }
    },
    [onAddressAnalyzed]
  );

  const applySelectedPoint = useCallback(
    (lat: number, lng: number, source: 'gps' | 'map_click') => {
      if (!isInsideVenezuela(lat, lng)) {
        setGeoMessage({
          type: 'error',
          text: 'El punto marcado está fuera de Venezuela. AlExpressVE opera únicamente dentro de territorio venezolano.',
        });
        return;
      }
      const next: StoreLocation = {
        lat: Number(lat.toFixed(6)),
        lng: Number(lng.toFixed(6)),
        country: 'VE',
        source,
      };
      onChange(next);
      setShowOpenNewTabHint(false);
      setGeoMessage({
        type: 'success',
        text:
          source === 'gps'
            ? 'Ubicación detectada con permiso del navegador. Analizando calle/carrera/avenida...'
            : 'PIN marcado en Venezuela. Analizando calle/carrera/avenida...',
      });
      void runStreetAnalysis(next.lat, next.lng);
    },
    [onChange, runStreetAnalysis]
  );

  const handleDismissActivateModal = () => {
    modalDismissedRef.current = true;
    setShowActivateLocationModal(false);
    setModalError(null);
  };

  const applyDetectedCoordinates = (latitude: number, longitude: number) => {
    setPermState('granted');
    setLocationAvailability('available');
    modalDismissedRef.current = true;
    setShowActivateLocationModal(false);
    if (!isInsideVenezuela(latitude, longitude)) {
      setGeoMessage({
        type: 'error',
        text: `Tu ubicación detectada (${formatCoords(latitude, longitude)}) está fuera de Venezuela. Coloca tu PIN manualmente en el minimapa de Venezuela.`,
      });
      return;
    }
    setCameraTarget({ lat: latitude, lng: longitude, zoom: 16 });
    applySelectedPoint(latitude, longitude, 'gps');
  };

  const handleRequestLocationFromModal = async () => {
    setActivatingLocation(true);
    setModalError(null);
    setModalInIframeHint(false);

    // 1. If running in Capacitor APK, trigger Android runtime location permission first
    const nativeGranted = await requestNativeLocationPermissionIfAvailable();
    if (nativeGranted) {
      const nativePos = await getNativeLocationIfAvailable();
      if (nativePos) {
        setActivatingLocation(false);
        applyDetectedCoordinates(nativePos.latitude, nativePos.longitude);
        return;
      }
    }

    if (!('geolocation' in navigator)) {
      setActivatingLocation(false);
      setLocationAvailability('off');
      setModalError('Tu dispositivo o navegador no soporta geolocalización. Pulsa "Habilitar" para abrir Ajustes o coloca tu PIN en el minimapa.');
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setActivatingLocation(false);
        applyDetectedCoordinates(pos.coords.latitude, pos.coords.longitude);
      },
      async (err) => {
        setActivatingLocation(false);
        setLocationAvailability('off');
        const inIframe = window.self !== window.top;
        if (err.code === err.PERMISSION_DENIED) {
          setPermState('denied');
          setModalInIframeHint(inIframe);
          setModalError(
            inIframe
              ? 'El permiso de ubicación está bloqueado en esta vista. Pulsa "Habilitar" o coloca tu PIN directamente en el minimapa.'
              : 'Permiso de ubicación denegado. Pulsa "Habilitar" para abrir Ajustes → AlExpressVE y activar los permisos.'
          );
          if (isCapacitorNativeApp()) {
            await openAppSettingsForPermissions(true, 'location');
            setShowActivateLocationModal(false);
            openAppPermissionsPrompt({
              focusPermission: 'location',
              title: 'Habilitar Ubicación en AlExpressVE',
              autoJumpToActivationList: true,
            });
          }
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          setModalError(
            isCapacitorNativeApp()
              ? 'La ubicación (GPS) del dispositivo está apagada o sin señal. Pulsa "Habilitar" para revisar Ajustes → AlExpressVE o coloca tu PIN manualmente en el minimapa.'
              : 'La ubicación del dispositivo está apagada o sin señal. Activa la ubicación o coloca tu PIN manualmente en el minimapa.'
          );
        } else {
          setModalError(
            'No se pudo obtener tu ubicación en este momento. Verifica el GPS o coloca tu PIN directamente en el minimapa.'
          );
        }
      },
      {
        enableHighAccuracy: true,
        timeout: 10000,
        maximumAge: 0,
      }
    );
  };

  const handleOpenSettingsEnablePermissions = async () => {
    setActivatingLocation(true);
    try {
      if (isCapacitorNativeApp()) {
        await openAppSettingsForPermissions(true, 'location');
        setShowActivateLocationModal(false);
        openAppPermissionsPrompt({
          focusPermission: 'location',
          title: 'Permisos a activar en AlExpressVE',
          autoJumpToActivationList: true,
        });
      } else {
        setShowActivateLocationModal(false);
        openAppPermissionsPrompt({
          focusPermission: 'location',
          title: 'Habilitar Ubicación en AlExpressVE',
        });
      }
    } finally {
      setActivatingLocation(false);
    }
  };

  const handleLocateMe = async () => {
    setLocating(true);
    setShowOpenNewTabHint(false);
    setGeoMessage({
      type: 'info',
      text: 'Obteniendo tu ubicación actual en Venezuela...',
    });

    const nativeGranted = await requestNativeLocationPermissionIfAvailable();
    if (nativeGranted) {
      const nativePos = await getNativeLocationIfAvailable();
      if (nativePos) {
        setLocating(false);
        applyDetectedCoordinates(nativePos.latitude, nativePos.longitude);
        return;
      }
    }

    if (!('geolocation' in navigator)) {
      setLocating(false);
      setLocationAvailability('off');
      modalDismissedRef.current = false;
      setShowActivateLocationModal(true);
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        applyDetectedCoordinates(pos.coords.latitude, pos.coords.longitude);
      },
      (err) => {
        setLocating(false);
        const inIframe = window.self !== window.top;
        if (err.code === err.PERMISSION_DENIED) {
          setPermState('denied');
          setLocationAvailability('off');
          modalDismissedRef.current = false;
          setShowActivateLocationModal(true);
          setShowOpenNewTabHint(inIframe);
          setGeoMessage({
            type: 'error',
            text: 'La ubicación está apagada o sin permisos. Coloca tu PIN manualmente haciendo clic en el minimapa de Venezuela.',
          });
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          setLocationAvailability('off');
          modalDismissedRef.current = false;
          setShowActivateLocationModal(true);
          setGeoMessage({
            type: 'error',
            text: 'La ubicación de tu dispositivo se apagó o no tiene señal GPS. Actívala o coloca tu PIN en el minimapa de Venezuela.',
          });
        } else {
          setGeoMessage({
            type: 'error',
            text: 'Tu dispositivo tardó en responder. Verifica la ubicación o coloca tu PIN directamente en el minimapa.',
          });
        }
      },
      {
        enableHighAccuracy: true,
        timeout: 12000,
        maximumAge: 0,
      }
    );
  };

  const handleSearchPlaces = async () => {
    const clean = searchQuery.trim();
    if (clean.length < 2) {
      setSearchFeedback('Escribe al menos 2 caracteres (ej. Av. Bolivar Valencia o Chacao Caracas).');
      return;
    }
    setSearchingPlaces(true);
    setSearchFeedback(null);
    try {
      const results = await searchVenezuelaLocation(clean, value);
      setSearchResults(results);
      if (results.length === 0) {
        setSearchFeedback('No se hallaron coincidencias exactas en Venezuela. Prueba con ciudad + urbanización o marca tu PIN en el minimapa.');
      }
    } catch {
      setSearchFeedback('No se pudo consultar el buscador geográfico en este instante.');
    } finally {
      setSearchingPlaces(false);
    }
  };

  const handleSelectSearchResult = (item: GeoSearchResult) => {
    setCameraTarget({ lat: item.lat, lng: item.lng, zoom: 16 });
    setSearchResults([]);
    setSearchFeedback(null);
    setSearchQuery(item.label);
    applySelectedPoint(item.lat, item.lng, 'map_click');
  };

  const showGoogleMap = mapMode === 'google' && Boolean(apiKey) && !mapFailed;

  return (
    <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div>
          <h4 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <MapPin className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{title}</span>
          </h4>
          <p className="text-xs text-slate-600 mt-0.5">
            {canUseUbicarme
              ? 'Ubicación disponible con permiso: presiona "Ubicarme" o toca el minimapa para fijar o mover el PIN.'
              : 'Minimapa siempre disponible: toca cualquier punto en Venezuela, elige tu ciudad o presiona "Activar Ubicación".'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {apiKey && !mapFailed && (
            <button
              type="button"
              onClick={() =>
                setMapMode((prev) => {
                  const next = prev === 'minimap' ? 'google' : 'minimap';
                  userChoseMinimapRef.current = next === 'minimap';
                  return next;
                })
              }
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs font-bold transition-colors whitespace-nowrap cursor-pointer"
            >
              <MapIcon className="w-3.5 h-3.5 text-amber-600" />
              {showGoogleMap ? 'Usar Minimapa' : 'Ver Google Maps'}
            </button>
          )}

          {canUseUbicarme && (
            <button
              type="button"
              onClick={() => void handleLocateMe()}
              disabled={locating}
              className="inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg bg-slate-950 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {locating ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <LocateFixed className="w-3.5 h-3.5 text-rose-400" />
              )}
              {locating ? 'Solicitando ubicación...' : 'Ubicarme'}
            </button>
          )}

          {!canUseUbicarme && (
            <button
              type="button"
              onClick={() => {
                modalDismissedRef.current = false;
                setShowActivateLocationModal(true);
              }}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-extrabold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LocateFixed className="w-3.5 h-3.5" />
              Activar Ubicación
            </button>
          )}
        </div>
      </div>

      {/* Buscador geográfico de direcciones y sectores en Venezuela */}
      <div className="relative space-y-1.5">
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                if (!e.target.value.trim()) {
                  setSearchResults([]);
                  setSearchFeedback(null);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleSearchPlaces();
                }
              }}
              placeholder="Buscar calle, avenida, urbanización o ciudad en Venezuela..."
              className="w-full pl-8 pr-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-400"
            />
          </div>
          <button
            type="button"
            disabled={searchingPlaces}
            onClick={() => void handleSearchPlaces()}
            className="px-3 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-bold inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
          >
            {searchingPlaces ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
            Buscar
          </button>
        </div>
        {searchFeedback && (
          <p className="text-[11px] font-medium text-amber-800">{searchFeedback}</p>
        )}
        {searchResults.length > 0 && (
          <div className="rounded-xl border border-slate-200 bg-white shadow-lg divide-y divide-slate-100 max-h-48 overflow-y-auto">
            {searchResults.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelectSearchResult(item)}
                className="w-full text-left px-3 py-2 hover:bg-amber-50 transition-colors flex items-start gap-2 cursor-pointer"
              >
                <MapPin className="w-3.5 h-3.5 text-rose-600 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-900 truncate">{item.label}</p>
                  <p className="text-[10px] text-slate-500">
                    {[item.city, item.state].filter(Boolean).join(' · ')}
                  </p>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {!showGoogleMap ? (
        <div className="space-y-2.5">
          <VenezuelaFallbackMinimap
            value={value}
            cameraTarget={cameraTarget}
            onSelectPoint={(lat, lng) => applySelectedPoint(lat, lng, 'map_click')}
          />
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="font-bold text-slate-600 mr-1">Acceso rápido por ciudad:</span>
            {VE_CITY_PRESETS.map((city) => (
              <button
                key={city.name}
                type="button"
                onClick={() => {
                  setCameraTarget({ lat: city.lat, lng: city.lng, zoom: 13 });
                  applySelectedPoint(city.lat, city.lng, 'map_click');
                }}
                className="px-2 py-1 rounded-lg bg-white border border-slate-300 hover:border-amber-500 font-semibold text-slate-700 cursor-pointer"
              >
                {city.name}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="space-y-2.5">
          <APIProvider apiKey={apiKey} language="es" region="VE">
            <MapStatusObserver
              canUseUbicarme={canUseUbicarme}
              onMapFailed={() => {
                setMapFailed(true);
                setMapMode('minimap');
              }}
            />
            <div className="relative h-72 sm:h-80 w-full rounded-xl overflow-hidden border border-slate-300 bg-slate-200">
              <GoogleMap
                mapId="DEMO_MAP_ID"
                defaultCenter={value ? { lat: value.lat, lng: value.lng } : VENEZUELA_MAP_CENTER}
                defaultZoom={value ? 15 : 6}
                minZoom={5}
                maxZoom={19}
                gestureHandling="greedy"
                streetViewControl={false}
                mapTypeControl={false}
                fullscreenControl={true}
                restriction={{
                  latLngBounds: VENEZUELA_BOUNDS,
                  strictBounds: false,
                }}
                internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
                onClick={(ev) => {
                  const ll = ev.detail.latLng;
                  if (ll) {
                    applySelectedPoint(ll.lat, ll.lng, 'map_click');
                  }
                }}
                className="w-full h-full"
              >
                <MapViewportController target={cameraTarget} />
                {value && (
                  <AdvancedMarker
                    position={{ lat: value.lat, lng: value.lng }}
                    draggable={true}
                    title="Ubicación en Venezuela"
                    onDragEnd={(ev) => {
                      const lat = ev.latLng?.lat();
                      const lng = ev.latLng?.lng();
                      if (typeof lat === 'number' && typeof lng === 'number') {
                        applySelectedPoint(lat, lng, 'map_click');
                      }
                    }}
                  >
                    <Pin background="#E11D48" borderColor="#9F1239" glyphColor="#FFFFFF" />
                  </AdvancedMarker>
                )}
              </GoogleMap>
            </div>
          </APIProvider>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="font-bold text-slate-600 mr-1">Acceso rápido por ciudad:</span>
            {VE_CITY_PRESETS.map((city) => (
              <button
                key={city.name}
                type="button"
                onClick={() => {
                  setCameraTarget({ lat: city.lat, lng: city.lng, zoom: 13 });
                  applySelectedPoint(city.lat, city.lng, 'map_click');
                }}
                className="px-2 py-1 rounded-lg bg-white border border-slate-300 hover:border-amber-500 font-semibold text-slate-700 cursor-pointer"
              >
                {city.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {geoMessage && (
        <div
          role="status"
          className={`p-3 rounded-lg border text-xs space-y-2 ${
            geoMessage.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : geoMessage.type === 'error'
                ? 'bg-red-50 border-red-200 text-red-900'
                : 'bg-sky-50 border-sky-200 text-sky-900'
          }`}
        >
          <div className="flex items-start gap-2">
            {geoMessage.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle
                className={`w-4 h-4 shrink-0 mt-0.5 ${
                  geoMessage.type === 'error' ? 'text-red-600' : 'text-sky-600'
                }`}
              />
            )}
            <span>{geoMessage.text}</span>
          </div>
          {showOpenNewTabHint && (
            <div className="pl-6">
              <a
                href={window.location.href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 font-bold underline text-red-950 hover:text-red-700"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Abrir web en pestaña nueva para permitir GPS
              </a>
            </div>
          )}
        </div>
      )}

      {(analyzingStreet || detectedStreet) && (
        <div className="p-3 rounded-lg border border-slate-200 bg-white text-xs space-y-1">
          <div className="flex items-center gap-2 font-bold text-slate-900">
            {analyzingStreet ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-rose-600 shrink-0" />
            ) : (
              <Sparkles className="w-3.5 h-3.5 text-rose-600 shrink-0" />
            )}
            <span>
              {analyzingStreet
                ? 'Analizando ubicación para identificar calle / carrera / avenida...'
                : `Dirección detectada (${detectedStreet?.streetType || 'Vía'})`}
            </span>
          </div>
          {!analyzingStreet && detectedStreet && (
            <p className="text-slate-700 font-medium pl-5">{detectedStreet.streetAddress}</p>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 pt-0.5">
        <span className="font-medium">
          {value
            ? 'PIN fijado en Venezuela (se guardan las coordenadas y se muestra la calle al cliente)'
            : canUseUbicarme
              ? 'Toca el minimapa para poner un PIN o presiona "Ubicarme"'
              : 'Toca el minimapa de Venezuela para fijar tu PIN manualmente'}
        </span>
        {value && (
          <span className="font-mono font-semibold text-slate-800 tabular-nums">
            {formatCoords(value.lat, value.lng)} · VE
          </span>
        )}
      </div>

      {showActivateLocationModal && (
        <div
          role="dialog"
          aria-modal="false"
          aria-labelledby="activate-location-modal-title"
          className="fixed top-20 right-4 left-4 sm:left-auto sm:w-96 z-40"
        >
          <div className="w-full bg-white border border-slate-300 rounded-2xl shadow-2xl overflow-hidden">
            <header className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-3 bg-slate-950 text-white">
              <div className="flex items-center gap-2.5">
                <span className="w-8 h-8 rounded-xl bg-amber-400 text-slate-950 flex items-center justify-center shrink-0">
                  <MapPinOff className="w-4 h-4" />
                </span>
                <div>
                  <h3 id="activate-location-modal-title" className="font-display text-sm font-extrabold">
                    Activar Ubicación
                  </h3>
                  <p className="text-[11px] text-slate-300">
                    Ubicación apagada o sin permiso en la app
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleDismissActivateModal}
                aria-label="Cerrar ventana de activar ubicación"
                className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </header>

            <div className="p-4 space-y-2.5 text-xs text-slate-700 leading-relaxed">
              <p>
                {permState === 'denied'
                  ? 'Tu ubicación está apagada o sin permiso. Pulsa "Activar Ubicación" para conceder el permiso o coloca directamente tu PIN en el minimapa de Venezuela.'
                  : 'Pulsa "Activar Ubicación" para solicitar el permiso y ubicarte automáticamente, o cierra esta ventana y coloca tu PIN directo en el minimapa.'}
              </p>

              {modalError && (
                <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-900 space-y-1.5">
                  <p className="font-medium">{modalError}</p>
                  {modalInIframeHint && (
                    <a
                      href={window.location.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 font-bold underline text-red-950 hover:text-red-700"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Abrir web en pestaña nueva
                    </a>
                  )}
                </div>
              )}
            </div>

            <footer className="px-4 py-3 border-t border-slate-200 bg-slate-50 flex flex-wrap gap-2 justify-end">
              <button
                type="button"
                onClick={handleDismissActivateModal}
                className="px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs font-bold transition-colors cursor-pointer"
              >
                PIN en minimapa
              </button>
              <button
                type="button"
                onClick={() => void handleRequestLocationFromModal()}
                disabled={activatingLocation}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-slate-900 bg-slate-950 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-bold transition-colors cursor-pointer"
              >
                <LocateFixed className="w-3.5 h-3.5 text-amber-400" />
                Activar Ubicación
              </button>
              <button
                type="button"
                onClick={() => void handleOpenSettingsEnablePermissions()}
                disabled={activatingLocation}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 disabled:opacity-60 text-slate-950 text-xs font-extrabold transition-colors cursor-pointer"
              >
                {activatingLocation ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ExternalLink className="w-3.5 h-3.5" />
                )}
                Habilitar
              </button>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
};


