const { API_BASE_URL, SOCKET_URL, ROUTING_API_BASE_URL } = window.APP_CONFIG;

// This file powers two different passenger experiences:
// 1. The home page (`index.html`)
// 2. The live map page (`passenger-map.html`)
//
// The home-page logic is mostly list/search/theme UI.
// The map-page logic is responsible for loading one bus, drawing its route,
// showing the live marker, and refreshing the data on a timer.

const homeBusList = document.getElementById("homeBusList");
const homeBusSearch = document.getElementById("homeBusSearch");
const homeBusStatus = document.getElementById("homeBusStatus");
const nearbyStopsList = document.getElementById("nearbyStopsList");
const nearbyStopsStatus = document.getElementById("nearbyStopsStatus");
const favoriteBusList = document.getElementById("favoriteBusList");
const recentSearchList = document.getElementById("recentSearchList");
const homeLiveBusCount = document.getElementById("homeLiveBusCount");
const homeStopCount = document.getElementById("homeStopCount");
const homeFavoriteCount = document.getElementById("homeFavoriteCount");
const mapElement = document.getElementById("map");
const FAVORITES_KEY = "sagar_go_favorite_buses";
const RECENTS_KEY = "sagar_go_recent_buses";
const DRIVER_OFFLINE_AFTER_MS = 15000;
const THEME_KEY = "sagar_go_theme";
const FLEET_MARKER_COLORS = ["#3B82F6", "#22C55E", "#F59E0B", "#EC4899", "#A855F7"];
const themeToggleButtons = Array.from(document.querySelectorAll("#themeToggle, #homeThemeToggle"));

function applyTheme(theme) {
  document.body.classList.toggle("light-theme", theme === "light");
  document.body.classList.toggle("dark-theme", theme !== "light");
  themeToggleButtons.forEach((button) => {
    button.setAttribute("aria-pressed", theme === "light" ? "true" : "false");
    button.title = theme === "light" ? "Switch to dark mode" : "Switch to light mode";
    const label = button.querySelector(".theme-toggle-text");
    if (label) {
      label.textContent = theme === "light" ? "Dark Mode" : "Light Mode";
    }
  });
}

function getSavedTheme() {
  try {
    return window.localStorage.getItem(THEME_KEY) || "dark";
  } catch (error) {
    return "dark";
  }
}

function readStoredList(key) {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(key) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    return [];
  }
}

function writeStoredList(key, values) {
  window.localStorage.setItem(key, JSON.stringify(values));
}

function getFavorites() {
  return readStoredList(FAVORITES_KEY);
}

function getRecentSearches() {
  return readStoredList(RECENTS_KEY);
}

function saveRecentSearch(busCode) {
  const normalized = String(busCode || "").trim().toUpperCase();
  if (!normalized) return;
  const next = [normalized, ...getRecentSearches().filter((item) => item !== normalized)].slice(0, 6);
  writeStoredList(RECENTS_KEY, next);
}

function toggleFavorite(busCode) {
  const normalized = String(busCode || "").trim().toUpperCase();
  if (!normalized) return false;
  const favorites = getFavorites();
  const exists = favorites.includes(normalized);
  const next = exists ? favorites.filter((item) => item !== normalized) : [...favorites, normalized].slice(-8);
  writeStoredList(FAVORITES_KEY, next);
  return !exists;
}

function isFavorite(busCode) {
  return getFavorites().includes(String(busCode || "").trim().toUpperCase());
}

applyTheme(getSavedTheme());
themeToggleButtons.forEach((button) => {
  button.addEventListener("click", () => {
    const nextTheme = document.body.classList.contains("light-theme") ? "dark" : "light";
    applyTheme(nextTheme);
    try {
      window.localStorage.setItem(THEME_KEY, nextTheme);
    } catch (error) {
      console.warn("Could not persist theme", error);
    }
  });
});

function toNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function normalizeStop(stop) {
  const normalizedId = toNumber(stop.id);
  const normalizedOrder = toNumber(stop.stopOrder);
  return {
    ...stop,
    id: normalizedId == null ? stop.id : normalizedId,
    latitude: toNumber(stop.latitude),
    longitude: toNumber(stop.longitude),
    stopOrder: normalizedOrder == null ? 0 : normalizedOrder,
  };
}

function normalizeBus(bus) {
  const normalizedId = toNumber(bus.id);
  const normalizedSpeed = toNumber(bus.speed);
  const normalizedHeading = toNumber(bus.heading);
  return {
    ...bus,
    id: normalizedId == null ? bus.id : normalizedId,
    latitude: toNumber(bus.latitude),
    longitude: toNumber(bus.longitude),
    speed: normalizedSpeed == null ? 0 : normalizedSpeed,
    heading: normalizedHeading == null ? 0 : normalizedHeading,
    stops: Array.isArray(bus.stops) ? bus.stops.map(normalizeStop) : [],
  };
}

function getValidStops(stops) {
  return (Array.isArray(stops) ? stops : []).filter(
    (stop) => typeof stop.latitude === "number" && Number.isFinite(stop.latitude) && typeof stop.longitude === "number" && Number.isFinite(stop.longitude)
  );
}

function getQueryParam(name) {
  const query = window.location.search || "";
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = query.match(new RegExp("[?&]" + escapedName + "=([^&]+)"));
  return match ? decodeURIComponent(match[1].replace(/\+/g, " ")) : null;
}

function parseBackendDate(value) {
  if (!value) return null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value : null;

  const normalized = String(value).trim();
  if (!normalized) return null;

  const mysqlStyleMatch = normalized.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/);
  if (mysqlStyleMatch) {
    const [, year, month, day, hour, minute, second] = mysqlStyleMatch;
    return new Date(Date.UTC(
      Number(year),
      Number(month) - 1,
      Number(day),
      Number(hour),
      Number(minute),
      Number(second)
    ));
  }

  const parsed = new Date(normalized);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

function formatTime(isoDate) {
  const parsed = parseBackendDate(isoDate);
  if (!parsed) return "No update yet";
  return parsed.toLocaleString();
}

function getBusAgeMs(updatedAt) {
  const parsed = parseBackendDate(updatedAt);
  if (!parsed) return Number.POSITIVE_INFINITY;
  const ageMs = Date.now() - parsed.getTime();
  return Number.isFinite(ageMs) ? ageMs : Number.POSITIVE_INFINITY;
}

function isBusOffline(updatedAt) {
  return getBusAgeMs(updatedAt) > DRIVER_OFFLINE_AFTER_MS;
}

function getFreshnessMeta(updatedAt) {
  const ageMs = getBusAgeMs(updatedAt);
  if (!Number.isFinite(ageMs) || ageMs === Number.POSITIVE_INFINITY) {
    return { label: "Offline", className: "stale" };
  }
  if (ageMs <= DRIVER_OFFLINE_AFTER_MS) {
    return { label: "Live", className: "live" };
  }
  if (ageMs <= 60_000) {
    return { label: "Recent", className: "warm" };
  }
  return { label: "Offline", className: "stale" };
}

function getDisplayBusStatus(bus) {
  if (!bus) return "Driver Offline";

  const backendStatus = String(bus.status || "").trim().toLowerCase();
  if (backendStatus === "ready" && !bus.updatedAt) {
    return "Ready";
  }
  if (isBusOffline(bus.updatedAt)) {
    return "Driver Offline";
  }
  if (backendStatus === "ready") {
    return "Ready";
  }
  return "Live";
}

function getBusStatusClass(statusLabel) {
  if (statusLabel === "Driver Offline") {
    return "status-offline";
  }
  if (statusLabel === "Ready") {
    return "status-ready";
  }
  return "status-live";
}

async function requestJson(url) {
  const response = await fetch(url);
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.message || "Request failed");
  }
  return data;
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const toRad = (value) => (value * Math.PI) / 180;
  const earthRadiusKm = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return earthRadiusKm * c;
}

function formatEta(minutes) {
  if (!Number.isFinite(minutes)) return "--";
  if (minutes < 1) return "< 1 min";
  if (minutes < 60) return `${Math.round(minutes)} min`;
  const hours = Math.floor(minutes / 60);
  const remaining = Math.round(minutes % 60);
  return `${hours}h ${remaining}m`;
}

if (homeBusList && !mapElement) {
  let homeBuses = [];

  function renderMiniBusLinks(container, values, emptyLabel, variant) {
    if (!container) return;
    if (!values.length) {
      container.innerHTML = `<div class="mini-card-empty">${emptyLabel}</div>`;
      return;
    }

    container.innerHTML = values
      .map(
        (busCode) => `
          <a class="mini-bus-card ${variant}" href="./passenger-map.html?busId=${encodeURIComponent(busCode)}">
            <strong>${busCode}</strong>
            <span>${variant === "favorite" ? "Favorite route" : "Recent search"}</span>
          </a>
        `
      )
      .join("");
  }

  function renderSavedSections() {
    renderMiniBusLinks(favoriteBusList, getFavorites(), "No favorite buses yet.", "favorite");
    renderMiniBusLinks(recentSearchList, getRecentSearches(), "No recent searches yet.", "recent");
  }

  function renderNearbyStops(buses) {
    if (!nearbyStopsList) return;

    const stopMap = new Map();
    buses.forEach((bus) => {
      (bus.stops || []).forEach((stop) => {
        const key = `${stop.stopCode}-${stop.stopName}`;
        if (!stopMap.has(key)) {
          stopMap.set(key, {
            ...stop,
            routes: [bus.busCode],
          });
        } else {
          stopMap.get(key).routes.push(bus.busCode);
        }
      });
    });

    const nearbyStops = [...stopMap.values()].slice(0, 6);
    nearbyStopsStatus.textContent = `${nearbyStops.length} stops shown from current active routes`;

    nearbyStopsList.innerHTML = nearbyStops
      .map(
        (stop) => `
          <article class="nearby-stop-card">
            <h3>${stop.stopName}</h3>
            <p>${stop.stopCode}</p>
            <div class="nearby-stop-routes">${stop.routes.map((route) => `<span>${route}</span>`).join("")}</div>
          </article>
        `
      )
      .join("");
  }

  function renderHomeBuses(query = "") {
    const normalizedQuery = query.trim().toLowerCase();
    const filtered = homeBuses.filter((bus) => {
      if (!normalizedQuery) return true;
      return (
        String(bus.busCode || "").toLowerCase().includes(normalizedQuery) ||
        String(bus.routeName || "").toLowerCase().includes(normalizedQuery)
      );
    });

    if (!filtered.length) {
      homeBusList.innerHTML = '<div class="home-empty-state">No buses match your search yet.</div>';
      return;
    }

    homeBusList.innerHTML = filtered
      .map((bus) => {
        const freshness = getFreshnessMeta(bus.updatedAt);
        const saved = isFavorite(bus.busCode);
        const statusLabel = getDisplayBusStatus(bus);
        return `
          <article class="home-bus-card ${getBusStatusClass(statusLabel)}">
            <div class="home-bus-top">
              <div>
                <p class="home-bus-code">${bus.busCode}</p>
                <h3>${bus.routeName}</h3>
              </div>
              <span class="signal-chip ${freshness.className}">${freshness.label}</span>
            </div>
            <div class="home-bus-meta">
              <span>Status: ${statusLabel}</span>
              <span>Speed: ${Number(bus.speed || 0).toFixed(1)} km/h</span>
            </div>
            <p class="home-bus-updated">Updated: ${formatTime(bus.updatedAt)}</p>
            <div class="home-bus-actions">
              <a class="landing-link home-bus-link" href="./passenger-map.html?busId=${encodeURIComponent(bus.busCode)}">Track This Bus</a>
              <button type="button" class="favorite-chip-button ${saved ? "saved" : ""}" data-favorite-bus="${bus.busCode}">${saved ? "Saved" : "Save"}</button>
            </div>
          </article>
        `;
      })
      .join("");

    homeBusList.querySelectorAll("[data-favorite-bus]").forEach((button) => {
      button.addEventListener("click", () => {
        const busCode = button.getAttribute("data-favorite-bus");
        const saved = toggleFavorite(busCode);
        button.textContent = saved ? "Saved" : "Save";
        button.classList.toggle("saved", saved);
        renderSavedSections();
      });
    });
  }

  async function loadHomeBuses() {
    try {
      const list = await requestJson(`${API_BASE_URL}/api/public/buses`);
      const detailed = await Promise.all(
        (list.buses || []).map((bus) =>
          requestJson(`${API_BASE_URL}/api/public/buses/${encodeURIComponent(bus.busCode)}`).then((data) => normalizeBus(data.bus))
        )
      );

      homeBuses = detailed;
      homeBusStatus.textContent = `${homeBuses.length} live bus${homeBuses.length === 1 ? "" : "es"} available`;
      renderHomeBuses(homeBusSearch ? homeBusSearch.value : "");
      renderNearbyStops(homeBuses);
    } catch (error) {
      homeBusStatus.textContent = "Could not load live buses";
      homeBusList.innerHTML = '<div class="home-empty-state">Backend is not reachable right now.</div>';
      if (nearbyStopsList) {
        nearbyStopsList.innerHTML = '<div class="home-empty-state">Nearby stops are unavailable right now.</div>';
      }
    }
  }

  if (homeBusSearch) {
    homeBusSearch.addEventListener("input", (event) => {
      renderHomeBuses(event.target.value);
    });

    homeBusSearch.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      const value = event.target.value.trim();
      if (!value) return;
      saveRecentSearch(value);
      window.location.href = `./passenger-map.html?busId=${encodeURIComponent(value)}`;
    });
  }

  renderSavedSections();
  loadHomeBuses();

}
// Everything inside this block is only used by the live passenger map page.
if (mapElement) {
  const socketState = document.getElementById("socketState");
  const lastUpdated = document.getElementById("lastUpdated");
  const mapLoadingOverlay = document.getElementById("mapLoadingOverlay");
  const mapEmptyState = document.getElementById("mapEmptyState");
  const selectedBusCard = document.getElementById("selectedBusCard");
  const busSummary = document.getElementById("busSummary");
  const stopList = document.getElementById("stopList");
  const trackingTitle = document.getElementById("trackingTitle");
  const trackingSubtitle = document.getElementById("trackingSubtitle");
  const refreshButton = document.getElementById("refreshButton");
  const filterToggle = document.getElementById("filterToggle");
  const quickTrackFab = document.getElementById("quickTrackFab");
  const viewRouteButton = document.getElementById("viewRouteButton");
  const mapBackButton = document.getElementById("mapBackButton");
  const fullPageToggle = document.getElementById("fullPageToggle");
  const favoriteBusToggle = document.getElementById("favoriteBusToggle");
  const drawerToggle = document.getElementById("drawerToggle");
  const drawerToggleLabel = document.getElementById("drawerToggleLabel");
  const recentTrackStrip = document.getElementById("recentTrackStrip");
  const busSearchForm = document.getElementById("busSearchForm");
  const busSearchInput = document.getElementById("busSearchInput");
  const remainingDistance = document.getElementById("remainingDistance");
  const freshnessBadge = document.getElementById("freshnessBadge");
  const routeChipBus = document.getElementById("routeChipBus");
  const routeChipName = document.getElementById("routeChipName");
  const journeyStart = document.getElementById("journeyStart");
  const journeyEnd = document.getElementById("journeyEnd");
  const requestedBusCode = getQueryParam("busId") || "DEMO-101";
  const POLL_INTERVAL_MS = 1000;
  const FLEET_OVERVIEW_POLL_EVERY = 5;

  const map = L.map("map", { zoomControl: false }).setView([23.8388, 78.7387], 13);
  L.control.zoom({ position: "bottomright" }).addTo(map);
  const mapTileLayers = {
    dark: L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 20,
      attribution: "&copy; OpenStreetMap contributors",
    }),
    light: L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 20,
      attribution: "&copy; OpenStreetMap contributors",
    }),
  };
  let currentMapTheme = document.body.classList.contains("light-theme") ? "light" : "dark";
  mapTileLayers[currentMapTheme].addTo(map);

  const busMarkerIcon = L.divIcon({
    className: "bus-marker-icon",
    // Here we've removed the long SVG and just written 🚍!
    html: '<div class="bus-pin-shell"><div class="bus-pin-core">🚍</div><div class="bus-pin-tail"></div></div>',
    iconSize: [42, 52],
    iconAnchor: [21, 42],
  });

  const busMarkers = new Map();
  const fleetMarkers = new Map();
  const stopMarkers = [];
  let routeLine = null;
  let activeBusCode = requestedBusCode;
  let activeBus = null;
  let activeStops = [];
  let hasRenderedRoute = false;
  let pollTimer = null;
  let pollTick = 0;
  let followBus = true;
  let drawerExpanded = false;
  let userLocation = null;
  let userMarker = null;
  let userAccuracyCircle = null;

  function scheduleMapResize(delay = 120) {
    window.setTimeout(() => {
      try {
        map.invalidateSize();
      } catch (error) {
        console.error("Map resize refresh failed", error);
      }
    }, delay);
  }

  function setLoadingState(isLoading, message) {
    if (!mapLoadingOverlay) return;
    mapLoadingOverlay.classList.toggle("visible", isLoading);
    mapLoadingOverlay.classList.toggle("hidden", !isLoading);
    const label = mapLoadingOverlay.querySelector("p");
    if (label && message) {
      label.textContent = message;
    }
  }

  function setEmptyState(visible, message) {
    if (!mapEmptyState) return;
    mapEmptyState.classList.toggle("visible", visible);
    mapEmptyState.classList.toggle("hidden", !visible);
    const text = mapEmptyState.querySelector("p");
    if (text && message) {
      text.textContent = message;
    }
  }

  function updateMapTheme() {
    const nextTheme = document.body.classList.contains("light-theme") ? "light" : "dark";
    if (nextTheme === currentMapTheme) return;
    map.removeLayer(mapTileLayers[currentMapTheme]);
    currentMapTheme = nextTheme;
    mapTileLayers[currentMapTheme].addTo(map);
  }

  function createFleetMarkerIcon(color, label) {
    return L.divIcon({
      className: "fleet-bus-marker",
      html: `<div class="fleet-bus-dot" style="--fleet-color:${color}"><span>${label}</span></div>`,
      iconSize: [34, 34],
      iconAnchor: [17, 17],
    });
  }

  function syncFleetMarkers(buses) {
    const nextIds = new Set();
    buses.forEach((bus, index) => {
      if (String(bus.busCode).toUpperCase() === String(activeBusCode).toUpperCase()) {
        return;
      }
      if (typeof bus.latitude !== "number" || typeof bus.longitude !== "number") {
        return;
      }
      nextIds.add(String(bus.id));
      const color = FLEET_MARKER_COLORS[index % FLEET_MARKER_COLORS.length];
      const shortLabel = String(bus.busCode || "BUS").slice(-3);
      let marker = fleetMarkers.get(String(bus.id));
      if (!marker) {
        marker = L.marker([bus.latitude, bus.longitude], {
          icon: createFleetMarkerIcon(color, shortLabel),
          zIndexOffset: -100,
        }).addTo(map);
        fleetMarkers.set(String(bus.id), marker);
      } else {
        marker.setLatLng([bus.latitude, bus.longitude]);
      }
      marker.setPopupContent(`<strong>${bus.busCode}</strong><br>${bus.routeName}`);
    });

    Array.from(fleetMarkers.keys()).forEach((key) => {
      if (!nextIds.has(key)) {
        map.removeLayer(fleetMarkers.get(key));
        fleetMarkers.delete(key);
      }
    });
  }

  async function loadFleetOverview() {
    try {
      const list = await requestJson(`${API_BASE_URL}/api/public/buses`);
      const fleet = (list.buses || []).map(normalizeBus);
      syncFleetMarkers(fleet);
    } catch (error) {
      console.error("Failed to load fleet overview", error);
    }
  }
  function updateFavoriteButton() {
    if (!favoriteBusToggle) return;
    const saved = isFavorite(activeBusCode);
    favoriteBusToggle.textContent = saved ? "Saved Favorite" : "Save Favorite";
    favoriteBusToggle.classList.toggle("active", saved);
  }

  function renderRecentTrackStrip() {
    if (!recentTrackStrip) return;
    const values = getRecentSearches().filter((value) => value !== activeBusCode).slice(0, 4);
    if (!values.length) {
      recentTrackStrip.innerHTML = "";
      return;
    }

    recentTrackStrip.innerHTML = `
      <div class="recent-track-label">Recent buses</div>
      <div class="recent-track-links">
        ${values.map((busCode) => `<a href="./passenger-map.html?busId=${encodeURIComponent(busCode)}">${busCode}</a>`).join("")}
      </div>
    `;
  }

  function updateDrawerState(expanded) {
    drawerExpanded = expanded;
    document.body.classList.toggle("drawer-expanded", expanded);
    if (drawerToggle) {
      drawerToggle.setAttribute("aria-expanded", expanded ? "true" : "false");
    }
    scheduleMapResize(120);
  }

  function centerOnActiveBus() {
    if (!activeBus || typeof activeBus.latitude !== "number" || typeof activeBus.longitude !== "number") {
      return;
    }

    map.flyTo([activeBus.latitude, activeBus.longitude], Math.max(map.getZoom(), 13), { duration: 1.1 });
  }

  function updateFreshness(updatedAt) {
    if (!freshnessBadge) return;
    const meta = getFreshnessMeta(updatedAt);
    freshnessBadge.textContent = meta.label;
    freshnessBadge.classList.remove("live", "warm", "stale");
    freshnessBadge.classList.add(meta.className);
  }

  function setConnectionState(label, online) {
    socketState.textContent = label;
    socketState.classList.toggle("online", online);
    socketState.classList.toggle("offline", !online);
  }

  function syncRealtimeState(bus) {
    if (!bus || isBusOffline(bus.updatedAt)) {
      setConnectionState("Driver Offline", false);
      return;
    }
    setConnectionState("Live", true);
  }

  function updateJourneyEndpoints(stops) {
    const orderedStops = [...stops].sort((a, b) => a.stopOrder - b.stopOrder);
    if (journeyStart) {
      journeyStart.textContent = orderedStops[0] ? orderedStops[0].stopName : "Start point pending";
    }
    if (journeyEnd) {
      journeyEnd.textContent = orderedStops.length ? orderedStops[orderedStops.length - 1].stopName : "End point pending";
    }
  }

  function chooseNextStop(bus, stops) {
    if (!bus || !stops.length || typeof bus.latitude !== "number" || typeof bus.longitude !== "number") {
      return { nextStop: null, nextIndex: -1, distanceKm: null, etaMinutes: null };
    }

    const distances = stops.map((stop, index) => ({
      stop,
      index,
      distanceKm: haversineKm(bus.latitude, bus.longitude, stop.latitude, stop.longitude),
    }));

    const nearest = distances.reduce((best, current) => (!best || current.distanceKm < best.distanceKm ? current : best), null);
    let nextCandidate = distances.find((entry) => entry.index >= nearest.index && entry.distanceKm > 0.15);
    if (!nextCandidate) nextCandidate = nearest;

    const speedKmH = Math.max(Number(bus.speed || 0), 18);
    return {
      nextStop: nextCandidate.stop,
      nextIndex: nextCandidate.index,
      distanceKm: nextCandidate.distanceKm,
      etaMinutes: (nextCandidate.distanceKm / speedKmH) * 60,
      speedKmH,
    };
  }

  function estimateStopEtaMinutes(stops, nextIndex, baseEtaMinutes, speedKmH, index) {
    if (!Number.isFinite(baseEtaMinutes) || !Number.isFinite(speedKmH) || nextIndex < 0 || index < nextIndex) {
      return null;
    }

    if (index === nextIndex) {
      return baseEtaMinutes;
    }

    let cumulativeKm = 0;
    for (let i = nextIndex; i < index; i += 1) {
      const current = stops[i];
      const next = stops[i + 1];
      if (!current || !next) continue;
      cumulativeKm += haversineKm(current.latitude, current.longitude, next.latitude, next.longitude);
    }

    return baseEtaMinutes + (cumulativeKm / speedKmH) * 60;
  }

  // Route stops are still kept in the DOM cache even when the visible UI is
  // map-only. This makes it easier to turn route cards back on later without
  // rewriting the data flow.
  function renderStopList(stops) {
    const validStops = getValidStops(stops);
    stopList.innerHTML = validStops
      .map(
        (stop, index) => `
          <article class="stop-item ${index === 0 ? "start" : index === validStops.length - 1 ? "end" : ""}">
            <h4>${stop.stopName}</h4>
            <p>${stop.stopCode}</p>
          </article>
        `
      )
      .join("");
  }

  function updateUserDistance(bus) {
    if (!remainingDistance) return;
    if (!userLocation || !bus || typeof bus.latitude !== "number" || typeof bus.longitude !== "number") {
      remainingDistance.textContent = "Waiting for location";
      return;
    }

    const distanceKm = haversineKm(userLocation.lat, userLocation.lng, bus.latitude, bus.longitude);
    remainingDistance.textContent = distanceKm < 1 ? `${Math.round(distanceKm * 1000)} m away` : `${distanceKm.toFixed(1)} km away`;
  }

  function ensureUserMarker(lat, lng, accuracy) {
    userLocation = { lat, lng, accuracy };
    if (!userMarker) {
      userMarker = L.marker([lat, lng], {
        icon: L.divIcon({
          className: "user-location-marker",
          html: '<div class="user-location-indicator"></div>',
          iconSize: [18, 18],
          iconAnchor: [9, 9],
        }),
      }).addTo(map);
    } else {
      userMarker.setLatLng([lat, lng]);
    }

    if (!userAccuracyCircle) {
      userAccuracyCircle = L.circle([lat, lng], {
        radius: accuracy || 45,
        color: "#4db6ff",
        weight: 1,
        fillColor: "#4db6ff",
        fillOpacity: 0.12,
      }).addTo(map);
    } else {
      userAccuracyCircle.setLatLng([lat, lng]);
      userAccuracyCircle.setRadius(accuracy || 45);
    }

    updateUserDistance(activeBus);
  }

  function requestUserLocation() {
    if (!("geolocation" in navigator)) {
      if (remainingDistance) remainingDistance.textContent = "Location unavailable";
      return;
    }

    navigator.geolocation.watchPosition(
      (position) => {
        ensureUserMarker(position.coords.latitude, position.coords.longitude, position.coords.accuracy || 45);
      },
      () => {
        if (remainingDistance) remainingDistance.textContent = "Location permission denied";
      },
      {
        enableHighAccuracy: true,
        maximumAge: 15000,
        timeout: 12000,
      }
    );
  }

  function renderEta(bus, stops) {
    renderStopList(stops);
    if (!bus || !stops.length) {
      updateUserDistance(bus);
      return;
    }

    updateUserDistance(bus);
  }

  function renderBus(bus) {
    if (!bus) {
      busSummary.innerHTML = `<h3>${activeBusCode}</h3><p>No live bus matches this route right now.</p>`;
      selectedBusCard.innerHTML = `<h3>${activeBusCode}</h3><p>Waiting for live route</p>`;
      renderEta(null, activeStops);
      updateJourneyEndpoints(activeStops);
      updateFreshness(null);
      if (routeChipBus) routeChipBus.textContent = activeBusCode;
      if (routeChipName) routeChipName.textContent = "Route unavailable";
      return;
    }

    const statusLabel = getDisplayBusStatus(bus);

    if (routeChipBus) routeChipBus.textContent = bus.busCode;
    if (routeChipName) routeChipName.textContent = bus.routeName;
    if (busSearchInput) busSearchInput.value = bus.busCode;

    busSummary.innerHTML = `
      <h3>${bus.busCode} - ${bus.routeName}</h3>
      <p>${statusLabel}</p>
    `;

    const routeEndStop = activeStops.length ? activeStops[activeStops.length - 1] : null;
    selectedBusCard.classList.toggle("bus-offline-card", statusLabel === "Driver Offline");
    const routeEndName = routeEndStop ? routeEndStop.stopName : bus.routeName;
    selectedBusCard.innerHTML = `
      <div class="map-bus-badge-row">
        <strong>${bus.busCode}</strong>
        <span>${statusLabel}</span>
      </div>
      <h3>${bus.routeName}</h3>
      <p class="map-bus-route-text">Destination - ${routeEndName}</p>
    `;
    renderEta(bus, activeStops);
    updateJourneyEndpoints(activeStops);
    updateFreshness(bus.updatedAt);
  }

  function clearStopMarkers() {
    while (stopMarkers.length) {
      const marker = stopMarkers.pop();
      map.removeLayer(marker);
    }
  }

  function renderStops(stops) {
    clearStopMarkers();
    const validStops = getValidStops(stops);
    validStops.forEach((stop, index) => {
      const isStart = index === 0;
      const isEnd = index === validStops.length - 1;
      const marker = L.circleMarker([stop.latitude, stop.longitude], {
        radius: isStart || isEnd ? 7 : 5,
        color: "#111111",
        fillColor: "#ffffff",
        fillOpacity: 1,
        weight: isStart || isEnd ? 4 : 3,
      }).addTo(map);

      const pointLabel = isStart ? "Start" : isEnd ? "End" : "";
      marker.bindPopup(`<strong>${stop.stopName}</strong><br>${stop.stopCode}`);
      marker.bindTooltip(pointLabel, {
        permanent: Boolean(pointLabel),
        direction: "top",
        offset: [0, -10],
        className: isStart ? "route-point-label start" : isEnd ? "route-point-label end" : "route-point-label stop",
      });
      stopMarkers.push(marker);
    });
  }

  async function renderRouteLine(stops) {
    const validStops = getValidStops(stops);
    if (routeLine) {
      map.removeLayer(routeLine);
      routeLine = null;
    }
    if (validStops.length < 2) return;

    const fallbackPolyline = L.layerGroup([
      L.polyline(validStops.map((stop) => [stop.latitude, stop.longitude]), {
        color: "#ffffff",
        weight: 9,
        opacity: 1,
      }),
      L.polyline(validStops.map((stop) => [stop.latitude, stop.longitude]), {
        color: "#111111",
        weight: 5,
        opacity: 0.98,
      }),
    ]);

    const coords = validStops.map((stop) => `${stop.longitude},${stop.latitude}`).join(";");
    const routeUrl = `${ROUTING_API_BASE_URL}/${coords}?overview=full&geometries=geojson`;
    try {
      const response = await fetch(routeUrl);
      const data = await response.json();
      const geometry = data.routes && data.routes[0] ? data.routes[0].geometry : null;
      if (!geometry) {
        routeLine = fallbackPolyline.addTo(map);
        return;
      }
      routeLine = L.layerGroup([
        L.geoJSON(geometry, {
          style: { color: "#ffffff", weight: 9, opacity: 1 },
        }),
        L.geoJSON(geometry, {
          style: { color: "#111111", weight: 5, opacity: 0.98 },
        }),
      ]).addTo(map);
    } catch (error) {
      console.error("Failed to load free route geometry", error);
      routeLine = fallbackPolyline.addTo(map);
    }
  }

  function updateBusMarkerVisual(marker, bus) {
    const element = marker ? marker.getElement() : null;
    if (!element) return;
    const isOffline = isBusOffline(bus ? bus.updatedAt : null);
    element.classList.toggle("bus-marker-offline", isOffline);
  }

  function animateMarkerTo(marker, nextLatLng) {
    const current = marker.getLatLng();
    const startLat = current.lat;
    const startLng = current.lng;
    const endLat = nextLatLng[0];
    const endLng = nextLatLng[1];
    const startTime = performance.now();
    const duration = 900;

    function step(now) {
      const progress = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      const lat = startLat + (endLat - startLat) * eased;
      const lng = startLng + (endLng - startLng) * eased;
      marker.setLatLng([lat, lng]);
      if (progress < 1) {
        window.requestAnimationFrame(step);
      }
    }

    window.requestAnimationFrame(step);
  }

  function upsertMarker(bus, shouldFly = true) {
    if (typeof bus.latitude !== "number" || typeof bus.longitude !== "number") return;
    let marker = busMarkers.get(bus.id);
    const nextLatLng = [bus.latitude, bus.longitude];
    if (!marker) {
      marker = L.marker(nextLatLng, { icon: busMarkerIcon }).addTo(map);
      busMarkers.set(bus.id, marker);
    } else {
      animateMarkerTo(marker, nextLatLng);
    }
    updateBusMarkerVisual(marker, bus);
    const markerStatus = getDisplayBusStatus(bus);
    marker.setPopupContent(`<strong>${bus.busCode}</strong><br>${bus.routeName}<br>${markerStatus}`);
    updateUserDistance(bus);
    if (shouldFly && followBus) {
      centerOnActiveBus();
    }
  }

  // Loads one bus, updates the map marker, redraws the route, and refreshes
  // the hidden UI cache used by the map page.
  async function loadBus(busCode, options = {}) {
    const { silent = false, isRealtimeUpdate = false } = options;
    const normalizedBusCode = busCode.trim().toUpperCase();
    if (!silent) {
      setLoadingState(true, `Loading ${normalizedBusCode}...`);
      setEmptyState(false, "");
    }
    const data = await requestJson(`${API_BASE_URL}/api/public/buses/${encodeURIComponent(normalizedBusCode)}`);
    const bus = normalizeBus(data.bus);
    const fallbackStops = getValidStops(bus.stops || []);
    if ((typeof bus.latitude !== "number" || !Number.isFinite(bus.latitude) || typeof bus.longitude !== "number" || !Number.isFinite(bus.longitude)) && fallbackStops.length) {
      bus.latitude = fallbackStops[0].latitude;
      bus.longitude = fallbackStops[0].longitude;
    }
    const stopsChanged = JSON.stringify(activeStops) !== JSON.stringify(bus.stops || []);

    activeBus = bus;
    activeBusCode = bus.busCode;
    activeStops = bus.stops || [];
    saveRecentSearch(bus.busCode);

    trackingTitle.textContent = `${bus.busCode} Live Map`;
    trackingSubtitle.textContent = `Route-first live map for ${bus.routeName}.`;
    renderBus(bus);

    if (!hasRenderedRoute || stopsChanged) {
      renderStops(activeStops);
      await renderRouteLine(activeStops);
      hasRenderedRoute = true;
    }

    upsertMarker(bus, !silent || isRealtimeUpdate);
    if (!silent) {
      setLoadingState(false, "");
      setEmptyState(false, "");
      lastUpdated.textContent = `Loaded ${bus.busCode} at ${formatTime(bus.updatedAt)}`;
    }
    window.history.replaceState({}, "", `./passenger-map.html?busId=${encodeURIComponent(bus.busCode)}`);
    updateFavoriteButton();
    renderRecentTrackStrip();
    return bus;
  }

  function startPolling() {
    if (pollTimer) window.clearInterval(pollTimer);
    pollTimer = window.setInterval(async () => {
      pollTick += 1;
      try {
        const tasks = [loadBus(activeBusCode, { silent: true, isRealtimeUpdate: true })];
        if (pollTick % FLEET_OVERVIEW_POLL_EVERY === 0) {
          tasks.push(loadFleetOverview());
        }
        await Promise.all(tasks);
        syncRealtimeState(activeBus);
        lastUpdated.textContent = `Last sync: ${formatTime(activeBus ? activeBus.updatedAt : null)}`;
      } catch (error) {
        console.error("Polling failed", error);
        setConnectionState("Offline", false);
        setLoadingState(false, "");
      }
    }, POLL_INTERVAL_MS);
  }

  if (mapBackButton) {
    mapBackButton.addEventListener("click", () => {
      window.location.href = "./index.html";
    });
  }

  refreshButton.addEventListener("click", () => {
    loadBus(activeBusCode).catch((error) => {
      console.error("Failed to refresh bus", error);
      lastUpdated.textContent = "Refresh failed";
    });
  });

  if (quickTrackFab) {
    quickTrackFab.addEventListener("click", () => {
      followBus = true;
      centerOnActiveBus();
      lastUpdated.textContent = `Tracking ${(activeBus && activeBus.busCode) || activeBusCode} live`;
    });
  }

  if (filterToggle) {
    filterToggle.addEventListener("click", () => {
      lastUpdated.textContent = "Filter presets coming soon";
    });
  }

  if (viewRouteButton) {
    viewRouteButton.addEventListener("click", () => {
      updateDrawerState(true);
      if (activeStops.length > 1) {
        const bounds = L.latLngBounds(activeStops.map((stop) => [stop.latitude, stop.longitude]));
        map.fitBounds(bounds, { padding: [44, 44] });
      }
    });
  }

  if (busSearchForm) {
    busSearchForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const query = busSearchInput ? busSearchInput.value.trim() : "";
      if (!query) return;

      try {
        await loadBus(query);
        lastUpdated.textContent = `Showing live route for ${query.toUpperCase()}`;
      } catch (error) {
        console.error("Bus search failed", error);
        setLoadingState(false, "");
        setEmptyState(true, "No bus found for the search you entered.");
        lastUpdated.textContent = `Bus ${query.toUpperCase()} not found`;
      }
    });
  }

  if (favoriteBusToggle) {
    favoriteBusToggle.addEventListener("click", () => {
      const saved = toggleFavorite(activeBusCode);
      updateFavoriteButton();
      lastUpdated.textContent = saved ? `${activeBusCode} saved to favorites` : `${activeBusCode} removed from favorites`;
    });
  }

  if (drawerToggle) {
    drawerToggle.addEventListener("click", () => {
      updateDrawerState(!drawerExpanded);
    });

    let touchStartY = null;
    drawerToggle.addEventListener("touchstart", (event) => {
      touchStartY = event.touches && event.touches[0] ? event.touches[0].clientY : null;
    });
    drawerToggle.addEventListener("touchend", (event) => {
      if (touchStartY == null) return;
      const endY = event.changedTouches && event.changedTouches[0] ? event.changedTouches[0].clientY : touchStartY;
      const delta = endY - touchStartY;
      if (delta < -24) updateDrawerState(true);
      if (delta > 24) updateDrawerState(false);
      touchStartY = null;
    });
  }

  map.on("zoomstart", () => {
    if (!followBus) return;
    followBus = false;
    lastUpdated.textContent = "Follow mode turned off while exploring the map";
  });

  map.on("dragstart", () => {
    if (!followBus) return;
    followBus = false;
    lastUpdated.textContent = "Follow mode turned off while exploring the map";
  });

  themeToggleButtons.forEach((button) => {
    button.addEventListener("click", () => {
      updateMapTheme();
      scheduleMapResize(120);
    });
  });

  if (fullPageToggle) {
    fullPageToggle.addEventListener("click", () => {
      document.body.classList.toggle("map-fullscreen");
      const isFullPage = document.body.classList.contains("map-fullscreen");
      fullPageToggle.textContent = isFullPage ? "Exit Full Page" : "Full Page Map";
      scheduleMapResize(180);
    });
  }

  if (typeof window.io === "function" && SOCKET_URL) {
    const socket = io(SOCKET_URL, { transports: ["websocket", "polling"] });
    socket.on("connect", () => setConnectionState("Live", true));
    socket.on("disconnect", () => setConnectionState("Driver Offline", false));
    socket.on("bus:location", (bus) => {
      if (!activeBusCode || bus.busCode.toLowerCase() !== activeBusCode.toLowerCase()) return;
      activeBus = normalizeBus({ ...bus, stops: activeStops });
      renderBus(activeBus);
      upsertMarker(activeBus);
      syncRealtimeState(activeBus);
      lastUpdated.textContent = `Last live update: ${formatTime(bus.updatedAt)}`;
    });
  } else {
    syncRealtimeState(activeBus);
  }
  // Mobile browsers often restore Leaflet pages from cache with the wrong size.
  // These listeners force the map to recalculate layout when the page becomes
  // visible again.
  window.addEventListener("load", () => scheduleMapResize(60));
  window.addEventListener("resize", () => scheduleMapResize(80));
  window.addEventListener("pageshow", () => scheduleMapResize(80));
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      scheduleMapResize(80);
    }
  });

  scheduleMapResize(80);
  requestUserLocation();

  loadFleetOverview();
  startPolling();
  updateFavoriteButton();
  renderRecentTrackStrip();
  loadBus(activeBusCode)
    .then(() => {
      syncRealtimeState(activeBus);
    })
    .catch((error) => {
      console.error("Failed to connect to backend", error);
      setLoadingState(false, "");
      setEmptyState(true, "No bus data is available right now. Please try again in a moment.");
      lastUpdated.textContent = "Could not connect to backend";
      busSummary.innerHTML = `<h3>${activeBusCode}</h3><p>Backend or bus detail API is unavailable.</p>`;
      setConnectionState("Offline", false);
    });
}

// Home-page logic starts here. This runs on `index.html` and reads the public
// bus APIs to render search results, favorites, and nearby-stop cards.

















