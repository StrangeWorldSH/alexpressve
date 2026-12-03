import React, { useEffect, useRef } from 'react';
import L from 'leaflet';
import { VENEZUELA_BOUNDS, VENEZUELA_MAP_CENTER } from '../lib/venezuela';
import type { StoreLocation } from '../types';

interface VenezuelaFallbackMinimapProps {
  value: StoreLocation | null;
  cameraTarget: { lat: number; lng: number; zoom: number } | null;
  onSelectPoint: (lat: number, lng: number) => void;
}

const PIN_ICON = L.divIcon({
  className: 'aev-minimap-pin',
  html: `<div style="width:28px;height:36px;display:flex;align-items:center;justify-content:center;filter:drop-shadow(0 3px 5px rgba(15,23,42,0.45));cursor:grab;">
    <svg xmlns="http://www.w3.org/2000/svg" width="28" height="36" viewBox="0 0 28 36" fill="none">
      <path d="M14 1C6.82 1 1 6.82 1 14C1 23.75 14 35 14 35C14 35 27 23.75 27 14C27 6.82 21.18 1 14 1Z" fill="#E11D48" stroke="#9F1239" stroke-width="2"/>
      <circle cx="14" cy="14" r="5" fill="#FFFFFF"/>
    </svg>
  </div>`,
  iconSize: [28, 36],
  iconAnchor: [14, 35],
});

export const VenezuelaFallbackMinimap: React.FC<VenezuelaFallbackMinimapProps> = ({
  value,
  cameraTarget,
  onSelectPoint,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const onSelectRef = useRef(onSelectPoint);

  useEffect(() => {
    onSelectRef.current = onSelectPoint;
  }, [onSelectPoint]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    const veBounds = L.latLngBounds(
      [VENEZUELA_BOUNDS.south, VENEZUELA_BOUNDS.west],
      [VENEZUELA_BOUNDS.north, VENEZUELA_BOUNDS.east]
    );

    const initialCenter: [number, number] = value
      ? [value.lat, value.lng]
      : [VENEZUELA_MAP_CENTER.lat, VENEZUELA_MAP_CENTER.lng];

    const map = L.map(el, {
      center: initialCenter,
      zoom: value ? 15 : 6,
      minZoom: 5,
      maxZoom: 18,
      maxBounds: veBounds.pad(0.15),
      zoomControl: true,
      attributionControl: true,
    });

    const primaryTiles = L.tileLayer(
      'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
      {
        subdomains: 'abcd',
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap &copy; CARTO',
      }
    );

    let switchedToOsm = false;
    primaryTiles.on('tileerror', () => {
      if (switchedToOsm) return;
      switchedToOsm = true;
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap',
      }).addTo(map);
    });
    primaryTiles.addTo(map);

    map.on('click', (ev: L.LeafletMouseEvent) => {
      onSelectRef.current(ev.latlng.lat, ev.latlng.lng);
    });

    mapRef.current = map;

    // Ensure proper tile sizing inside dynamically opened panels/modals
    const timer = window.setTimeout(() => {
      map.invalidateSize();
    }, 120);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        map.invalidateSize();
      });
      resizeObserver.observe(el);
    }

    return () => {
      window.clearTimeout(timer);
      resizeObserver?.disconnect();
      markerRef.current = null;
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (!value) {
      if (markerRef.current) {
        markerRef.current.remove();
        markerRef.current = null;
      }
      return;
    }

    if (!markerRef.current) {
      const marker = L.marker([value.lat, value.lng], {
        icon: PIN_ICON,
        draggable: true,
        title: 'Ubicación en Venezuela',
      }).addTo(map);

      marker.on('dragend', () => {
        const pos = marker.getLatLng();
        onSelectRef.current(pos.lat, pos.lng);
      });

      markerRef.current = marker;
    } else {
      markerRef.current.setLatLng([value.lat, value.lng]);
    }
  }, [value]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !cameraTarget) return;
    map.setView([cameraTarget.lat, cameraTarget.lng], cameraTarget.zoom, { animate: true });
  }, [cameraTarget]);

  return (
    <div className="relative h-72 sm:h-80 w-full rounded-xl overflow-hidden border border-slate-300 bg-sky-50">
      <div ref={containerRef} className="w-full h-full z-0" aria-label="Minimapa interactivo de Venezuela para fijar PIN" />
    </div>
  );
};
