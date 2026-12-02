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
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import { analyzeLocationAddress, getMapsConfig } from '../lib/api';
import {
  VENEZUELA_BOUNDS,
  VENEZUELA_MAP_CENTER,
  formatCoords,
  isInsideVenezuela,
} from '../lib/venezuela';
import type { GeoAddressAnalysis, StoreLocation } from '../types';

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

  if (String(status) === 'AUTH_FAILURE' || String(status) === 'FAILED') {
    return (
      <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-start gap-2">
        <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
        <span>
          {canUseUbicarme
            ? 'Google Maps no pudo cargar en este dispositivo. Usa "Ubicarme" o selecciona tu ciudad abajo para fijar tu pin en Venezuela.'
            : 'Google Maps no pudo cargar en este dispositivo. Selecciona tu ciudad en Venezuela abajo para fijar tu ubicación.'}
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
  title = 'Ubicación de la tienda en Venezuela',
}) => {
  const [apiKey, setApiKey] = useState<string>(() => {
    const envKey = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined) || '';
    return envKey === 'MY_GOOGLE_MAPS_API_KEY' ? '' : envKey;
  });
  const [loadingKey, setLoadingKey] = useState<boolean>(!apiKey);
  const [mapFailed, setMapFailed] = useState(false);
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

  const canUseUbicarme = locationAvailability === 'available';

  useEffect(() => {
    if (apiKey) {
      setLoadingKey(false);
      return;
    }
    let mounted = true;
    getMapsConfig()
      .then((res) => {
        if (mounted && res.apiKey) {
          setApiKey(res.apiKey);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (mounted) setLoadingKey(false);
      });
    return () => {
      mounted = false;
    };
  }, [apiKey]);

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

    return () => {
      active = false;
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
            : 'Ubicación marcada en Venezuela. Analizando calle/carrera/avenida...',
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

  const handleRequestLocationFromModal = () => {
    if (!('geolocation' in navigator)) {
      setLocationAvailability('off');
      setModalError('Tu dispositivo o navegador no soporta geolocalización. Cierra esta ventana para ubicarte manualmente en el mapa de Venezuela.');
      return;
    }

    setActivatingLocation(true);
    setModalError(null);
    setModalInIframeHint(false);

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setActivatingLocation(false);
        setPermState('granted');
        setLocationAvailability('available');
        modalDismissedRef.current = true;
        setShowActivateLocationModal(false);
        const { latitude, longitude } = pos.coords;
        if (!isInsideVenezuela(latitude, longitude)) {
          setGeoMessage({
            type: 'error',
            text: `Tu ubicación detectada (${formatCoords(latitude, longitude)}) está fuera de Venezuela. Selecciona tu punto manualmente dentro del mapa de Venezuela.`,
          });
          return;
        }
        setCameraTarget({ lat: latitude, lng: longitude, zoom: 16 });
        applySelectedPoint(latitude, longitude, 'gps');
      },
      (err) => {
        setActivatingLocation(false);
        setLocationAvailability('off');
        const inIframe = window.self !== window.top;
        if (err.code === err.PERMISSION_DENIED) {
          setPermState('denied');
          setModalInIframeHint(inIframe);
          setModalError(
            inIframe
              ? 'El permiso de ubicación está bloqueado o apagado en esta vista. Puedes abrir la web en una pestaña nueva o ubicarte manualmente en el mapa de Venezuela.'
              : 'Permiso de ubicación denegado. Activa la ubicación en los ajustes de tu dispositivo/navegador o ubícate manualmente en el mapa de Venezuela.'
          );
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          setModalError(
            'La ubicación (GPS) del dispositivo está apagada o sin señal. Actívala en tu teléfono o PC, o cierra esta ventana para ubicarte por ti mismo en el mapa.'
          );
        } else {
          setModalError(
            'No se pudo obtener tu ubicación en este momento. Verifica que el GPS esté encendido o ubícate directamente en el mapa de Venezuela.'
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

  const handleLocateMe = () => {
    if (!('geolocation' in navigator)) {
      setLocationAvailability('off');
      modalDismissedRef.current = false;
      setShowActivateLocationModal(true);
      return;
    }

    setLocating(true);
    setShowOpenNewTabHint(false);
    setGeoMessage({
      type: 'info',
      text: 'Obteniendo tu ubicación actual en Venezuela...',
    });

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        setPermState('granted');
        setLocationAvailability('available');
        const { latitude, longitude } = pos.coords;
        if (!isInsideVenezuela(latitude, longitude)) {
          setGeoMessage({
            type: 'error',
            text: `Tu ubicación detectada (${formatCoords(latitude, longitude)}) está fuera de Venezuela. AlExpressVE solo funciona dentro de Venezuela; selecciona tu punto manualmente haciendo clic en el mapa.`,
          });
          return;
        }
        setCameraTarget({ lat: latitude, lng: longitude, zoom: 16 });
        applySelectedPoint(latitude, longitude, 'gps');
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
            text: 'La ubicación está apagada o sin permisos. Ubícate manualmente haciendo clic en el mapa de Venezuela.',
          });
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          setLocationAvailability('off');
          modalDismissedRef.current = false;
          setShowActivateLocationModal(true);
          setGeoMessage({
            type: 'error',
            text: 'La ubicación de tu dispositivo se apagó o no tiene señal GPS. Actívala o marca tu punto directamente en el mapa de Venezuela.',
          });
        } else {
          setGeoMessage({
            type: 'error',
            text: 'Tu dispositivo tardó en responder. Verifica que la ubicación esté activada o marca tu punto directamente en el mapa.',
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
              ? 'Ubicación disponible con permiso: presiona "Ubicarme" o haz clic en el mapa de Venezuela.'
              : 'Haz clic en el mapa de Google de Venezuela o arrastra el pin para ubicarte por ti mismo.'}
          </p>
        </div>

        {canUseUbicarme && (
          <button
            type="button"
            onClick={handleLocateMe}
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
      </div>

      {loadingKey ? (
        <div className="h-72 w-full rounded-xl border border-slate-200 bg-white flex items-center justify-center text-xs text-slate-500 gap-2">
          <Loader2 className="w-4 h-4 animate-spin text-rose-600" />
          <span>Preparando Google Maps...</span>
        </div>
      ) : !apiKey || mapFailed ? (
        <div className="p-4 rounded-xl border border-amber-200 bg-amber-50/80 text-xs text-amber-950 space-y-3">
          <div>
            <p className="font-bold">
              {mapFailed
                ? 'Mapa visual no disponible temporalmente en este dispositivo'
                : 'Mapa visual de Google Maps sin clave configurada en este entorno'}
            </p>
            <p className="text-amber-900 mt-0.5">
              {canUseUbicarme ? (
                <>
                  Puedes usar el botón <span className="font-bold">"Ubicarme"</span> (GPS) o seleccionar tu ciudad en Venezuela para fijar las coordenadas:
                </>
              ) : (
                'Selecciona tu ciudad en Venezuela abajo para fijar manualmente tus coordenadas:'
              )}
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {VE_CITY_PRESETS.map((city) => (
              <button
                key={city.name}
                type="button"
                onClick={() => applySelectedPoint(city.lat, city.lng, 'map_click')}
                className="px-2.5 py-1.5 rounded-lg bg-white border border-amber-300 hover:border-rose-500 hover:text-rose-700 font-semibold text-slate-800 transition-colors cursor-pointer"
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
              onMapFailed={() => setMapFailed(true)}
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
                ? 'Analizando ubicación con IA para identificar calle / carrera / avenida...'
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
            ? 'Pin fijado en Venezuela (se guardan las coordenadas y se muestra la calle al cliente)'
            : canUseUbicarme
              ? 'Haz clic en el mapa o presiona "Ubicarme"'
              : 'Haz clic en el mapa de Google de Venezuela para fijar tu ubicación'}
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
          aria-modal="true"
          aria-labelledby="activate-location-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs"
        >
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl shadow-2xl overflow-hidden">
            <header className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 bg-slate-950 text-white">
              <div className="flex items-center gap-2.5">
                <span className="w-9 h-9 rounded-xl bg-amber-400 text-slate-950 flex items-center justify-center shrink-0">
                  <MapPinOff className="w-4.5 h-4.5" />
                </span>
                <div>
                  <h3 id="activate-location-modal-title" className="font-display text-base font-extrabold">
                    Activar Ubicación
                  </h3>
                  <p className="text-xs text-slate-300">
                    Ubicación apagada o sin permiso en la app
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleDismissActivateModal}
                aria-label="Cerrar ventana de activar ubicación"
                className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </header>

            <div className="p-5 space-y-3 text-xs text-slate-700 leading-relaxed">
              <p>
                {permState === 'denied'
                  ? 'La ubicación está desactivada o sin permiso en tu dispositivo/navegador. Actívala en los ajustes de la app o ubica tu punto por ti mismo en el mapa de Google de Venezuela.'
                  : 'Activa la ubicación de tu dispositivo y concede permiso para detectarte automáticamente en el mapa. Si prefieres no activarla, puedes ubicarte manualmente haciendo clic en el mapa de Venezuela.'}
              </p>

              {modalError && (
                <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-900 space-y-1.5">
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

            <footer className="px-5 py-4 border-t border-slate-200 bg-slate-50 flex flex-col sm:flex-row gap-2 sm:justify-end">
              <button
                type="button"
                onClick={handleDismissActivateModal}
                className="px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs font-bold transition-colors cursor-pointer"
              >
                Ubicarse manualmente en el mapa
              </button>
              <button
                type="button"
                onClick={handleRequestLocationFromModal}
                disabled={activatingLocation}
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-amber-400 hover:bg-amber-300 disabled:opacity-60 text-slate-950 text-xs font-extrabold transition-colors cursor-pointer"
              >
                {activatingLocation ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <LocateFixed className="w-3.5 h-3.5" />
                )}
                {activatingLocation ? 'Verificando ubicación...' : 'Activar Ubicación'}
              </button>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
};

