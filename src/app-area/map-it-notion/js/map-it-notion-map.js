"use strict";

/* Map It Notion map: clustered, rating-colored pins with icon + name labels. */

// Tunables (adjust after seeing it live)
const LABEL_MIN_ZOOM = 14;
const CLUSTER_MAX_ZOOM = 18;
const CLUSTER_RADIUS = 70;
const LABEL_MAX_CHARS = 12;

const RATING_BUCKETS = [
    { key: "1", min: 1, max: 1, color: "#111827", label: "1 · Never again" },
    { key: "2-3", min: 2, max: 3, color: "#EA580C", label: "2–3 · Bad / don't prefer" },
    { key: "4", min: 4, max: 4, color: "#65A30D", label: "4 · Neutral" },
    { key: "5-6", min: 5, max: 6, color: "#9333EA", label: "5–6 · Good" },
    { key: "7", min: 7, max: 7, color: "#D97706", label: "7 · Happy dance" },
    { key: "unrated", min: null, max: null, color: "#9CA3AF", label: "Unrated" }
];
const WANT_TO_TRY_COLOR = "#2563EB";

const FILTERS = [
    { key: "all", label: "All", test: () => true },
    { key: "5plus", label: "5+", test: loc => loc.overallRating != null && Math.trunc(loc.overallRating) >= 5 },
    { key: "7", label: "7", test: loc => loc.overallRating != null && Math.trunc(loc.overallRating) >= 7 },
    { key: "want", label: "Want to try", test: loc => !!loc.wantToTry }
];

let mapState = { map: null, clusterer: null, markers: [], activeFilter: "all" };

function ratingBucket(rating) {
    if (rating == null || typeof rating !== "number" || Number.isNaN(rating)) {
        return RATING_BUCKETS[RATING_BUCKETS.length - 1];
    }
    const value = Math.trunc(rating);
    for (const bucket of RATING_BUCKETS) {
        if (bucket.min != null && value >= bucket.min && value <= bucket.max) {
            return bucket;
        }
    }
    return value < 1 ? RATING_BUCKETS[0] : RATING_BUCKETS[4];
}

function truncateLabel(name) {
    if (!name) { return ""; }
    return [...String(name)].slice(0, LABEL_MAX_CHARS).join("");
}

async function renderMap() {
    await google.maps.importLibrary("maps");
    await google.maps.importLibrary("marker");

    const mapEl = $("#notion-map-google-map-render").get(0);
    const map = new google.maps.Map(mapEl, {
        mapTypeId: google.maps.MapTypeId.ROADMAP,
        mapTypeControl: false,
        streetViewControl: false,
        fullscreenControl: false,
        mapId: "map-it-notion-google-maps-id"
    });
    mapState.map = map;

    buildMapControls(mapEl);
    addPanToCurrentLocationButton(map);

    google.maps.event.addListener(map, "zoom_changed", () => {
        mapEl.classList.toggle("show-labels", map.getZoom() >= LABEL_MIN_ZOOM);
    });

    const [data, bounds] = await Promise.all([
        fetchMapData().catch(error => {
            console.error(`Error fetching map data: ${error}`);
            return { locations: [], meta: null };
        }),
        getMapBounds()
    ]);
    setLocations(data.locations);
    fitMapToData(data.locations, bounds);
    mapEl.classList.toggle("show-labels", map.getZoom() >= LABEL_MIN_ZOOM);
}

function fitMapToData(locations, bounds) {
    if (bounds != null) {
        mapState.map.fitBounds(bounds, 0);
        return;
    }
    const localBounds = new google.maps.LatLngBounds();
    for (const location of locations) {
        localBounds.extend({ lat: location.latitude, lng: location.longitude });
    }
    if (!localBounds.isEmpty()) {
        mapState.map.fitBounds(localBounds);
    }
}

function setLocations(locations) {
    mapState.markers = locations.map(location => ({
        location,
        marker: createMarker(location)
    }));
    updateFilterCounts();
    applyFilter(mapState.activeFilter);
}

function createMarker(location) {
    const bucket = ratingBucket(location.overallRating);
    const marker = new google.maps.marker.AdvancedMarkerElement({
        position: { lat: location.latitude, lng: location.longitude },
        title: location.title || "",
        content: createPinContent(location, bucket),
        collisionBehavior: google.maps.CollisionBehavior.REQUIRED,
        zIndex: pinZIndex(location)
    });
    marker.addListener("click", () => showDetail(location));
    return marker;
}

function pinZIndex(location) {
    if (location.overallRating == null) { return location.wantToTry ? 2 : 1; }
    return 10 + Math.trunc(location.overallRating);
}

function createPinContent(location, bucket) {
    const pin = document.createElement("div");
    pin.className = "notion-map-pin";
    pin.style.borderColor = bucket.color;
    if (location.wantToTry) {
        pin.classList.add("want-to-try");
    }

    const badge = document.createElement("span");
    badge.className = "notion-map-pin-badge";
    badge.style.background = bucket.key === "7"
        ? "linear-gradient(135deg, #F59E0B, #FDE68A)"
        : bucket.color;
    if (bucket.key === "7") {
        badge.style.color = "#92400E";
    }
    badge.textContent = location.overallRating == null
        ? "?"
        : String(Math.trunc(location.overallRating));
    pin.appendChild(badge);

    const icon = document.createElement("span");
    icon.className = "notion-map-pin-icon";
    appendIcon(icon, location.icon);
    pin.appendChild(icon);

    const label = document.createElement("span");
    label.className = "notion-map-pin-label";
    label.textContent = truncateLabel(location.title);
    pin.appendChild(label);

    return pin;
}

function appendIcon(container, icon) {
    if (icon && icon.type === "emoji" && icon.emoji) {
        container.textContent = icon.emoji;
    } else if (icon && icon.url) {
        const img = document.createElement("img");
        img.src = icon.url;
        img.alt = "";
        img.className = "notion-map-icon-img";
        img.onerror = () => { container.textContent = "🍽️"; };
        container.appendChild(img);
    } else {
        container.textContent = "🍽️";
    }
}

function applyFilter(filterKey) {
    mapState.activeFilter = filterKey;
    const filter = FILTERS.find(f => f.key === filterKey) || FILTERS[0];
    const visible = mapState.markers
        .filter(entry => filter.test(entry.location))
        .map(entry => entry.marker);

    if (!mapState.clusterer) {
        mapState.clusterer = new markerClusterer.MarkerClusterer({
            map: mapState.map,
            markers: visible,
            algorithm: new markerClusterer.SuperClusterAlgorithm({
                radius: CLUSTER_RADIUS,
                maxZoom: CLUSTER_MAX_ZOOM
            }),
            renderer: { render: renderCluster }
        });
    } else {
        mapState.clusterer.clearMarkers();
        mapState.clusterer.addMarkers(visible);
    }

    document.querySelectorAll(".notion-map-filter-chip[data-filter]").forEach(chip => {
        chip.classList.toggle("active", chip.dataset.filter === filterKey);
    });
    const toggle = document.getElementById("notion-map-filter-toggle");
    if (toggle) {
        toggle.textContent = filterKey === "all" ? "Filter" : `Filter: ${filter.label}`;
        toggle.classList.toggle("active", filterKey !== "all");
    }
}

function renderCluster({ count, position }) {
    const size = count < 10 ? 36 : count < 50 ? 44 : count < 200 ? 52 : 60;
    const bubble = document.createElement("div");
    bubble.className = "notion-map-cluster";
    bubble.style.width = `${size}px`;
    bubble.style.height = `${size}px`;
    bubble.textContent = String(count);
    return new google.maps.marker.AdvancedMarkerElement({
        position,
        content: bubble,
        zIndex: 1000 + count
    });
}

function buildMapControls(mapEl) {
    const wrapper = mapEl.parentElement;
    wrapper.classList.add("notion-map-wrapper");

    const filterBox = document.createElement("div");
    filterBox.className = "notion-map-filter-box";
    const filterToggle = document.createElement("button");
    filterToggle.type = "button";
    filterToggle.className = "notion-map-filter-toggle";
    filterToggle.id = "notion-map-filter-toggle";
    filterToggle.textContent = "Filter";
    filterToggle.addEventListener("click", () => filterBox.classList.toggle("open"));
    filterBox.appendChild(filterToggle);

    const filters = document.createElement("div");
    filters.className = "notion-map-filters";
    for (const filter of FILTERS) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "notion-map-filter-chip";
        chip.dataset.filter = filter.key;
        chip.textContent = filter.label;
        chip.addEventListener("click", () => {
            applyFilter(filter.key);
            filterBox.classList.remove("open");
        });
        filters.appendChild(chip);
    }

    filterBox.appendChild(filters);
    wrapper.appendChild(filterBox);

    const legend = document.createElement("div");
    legend.className = "notion-map-legend";
    const legendToggle = document.createElement("button");
    legendToggle.type = "button";
    legendToggle.className = "notion-map-legend-toggle";
    legendToggle.textContent = "Legend";
    const legendBody = document.createElement("div");
    legendBody.className = "notion-map-legend-body";
    for (const bucket of RATING_BUCKETS) {
        legendBody.appendChild(legendRow(bucket.color, bucket.label));
    }
    const wantRow = legendRow("#FFFFFF", "Want to try");
    wantRow.firstChild.style.border = `3px solid ${WANT_TO_TRY_COLOR}`;
    legendBody.appendChild(wantRow);
    legendToggle.addEventListener("click", () => legend.classList.toggle("open"));
    legend.appendChild(legendToggle);
    legend.appendChild(legendBody);
    wrapper.appendChild(legend);

    const sheet = document.createElement("div");
    sheet.id = "notion-map-detail-sheet";
    sheet.className = "notion-map-detail-sheet";
    sheet.hidden = true;
    wrapper.appendChild(sheet);
}

function legendRow(color, label) {
    const row = document.createElement("div");
    row.className = "notion-map-legend-row";
    const dot = document.createElement("span");
    dot.className = "notion-map-legend-dot";
    dot.style.background = color;
    const text = document.createElement("span");
    text.textContent = label;
    row.appendChild(dot);
    row.appendChild(text);
    return row;
}

function updateFilterCounts() {
    document.querySelectorAll(".notion-map-filter-chip[data-filter]").forEach(chip => {
        const filter = FILTERS.find(f => f.key === chip.dataset.filter);
        if (!filter) { return; }
        const count = mapState.markers.filter(entry => filter.test(entry.location)).length;
        chip.textContent = `${filter.label} (${count})`;
    });
}

function showDetail(location) {
    const sheet = document.getElementById("notion-map-detail-sheet");
    const bucket = ratingBucket(location.overallRating);
    sheet.innerHTML = "";

    const close = document.createElement("button");
    close.type = "button";
    close.className = "notion-map-detail-close";
    close.textContent = "✕";
    close.addEventListener("click", () => { sheet.hidden = true; });
    sheet.appendChild(close);

    const header = document.createElement("div");
    header.className = "notion-map-detail-header";

    const iconCircle = document.createElement("div");
    iconCircle.className = "notion-map-detail-icon";
    iconCircle.style.borderColor = bucket.color;
    iconCircle.style.background = `${bucket.color}22`;
    appendIcon(iconCircle, location.icon);
    header.appendChild(iconCircle);

    const heading = document.createElement("div");
    const title = document.createElement("div");
    title.className = "notion-map-detail-title";
    title.textContent = location.title || "Untitled";
    heading.appendChild(title);

    const meta = document.createElement("div");
    meta.className = "notion-map-detail-meta";
    if (location.overallRating != null) {
        const badge = document.createElement("span");
        badge.className = "notion-map-detail-rating";
        badge.style.background = bucket.color;
        badge.textContent = `${location.overallRating}/7`;
        meta.appendChild(badge);
    }
    const metaParts = [location.price, location.city, location.type].filter(Boolean);
    if (metaParts.length > 0) {
        const metaText = document.createElement("span");
        metaText.textContent = metaParts.join(" · ");
        meta.appendChild(metaText);
    }
    if (location.wantToTry) {
        const want = document.createElement("span");
        want.className = "notion-map-detail-want";
        want.textContent = "Want to try";
        meta.appendChild(want);
    }
    heading.appendChild(meta);
    header.appendChild(heading);
    sheet.appendChild(header);

    if (location.notes && location.notes.length > 0) {
        sheet.appendChild(chipRow(location.notes, "notion-map-note-chip"));
    }
    if (location.tags && location.tags.length > 0) {
        sheet.appendChild(chipRow(location.tags, "notion-map-tag-chip"));
    }

    const links = document.createElement("div");
    links.className = "notion-map-detail-links";
    addDetailLink(links, "Yelp", location.yelpUrl);
    addDetailLink(links, "Google Maps", location.googleMapsUrl);
    addDetailLink(links, "Notion", location.notionUrl);
    if (links.children.length > 0) {
        sheet.appendChild(links);
    }

    sheet.hidden = false;
}

function chipRow(values, className) {
    const row = document.createElement("div");
    row.className = "notion-map-chip-row";
    for (const value of values) {
        const chip = document.createElement("span");
        chip.className = className;
        chip.textContent = value;
        row.appendChild(chip);
    }
    return row;
}

function addDetailLink(container, label, url) {
    if (!url) { return; }
    const link = document.createElement("a");
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.className = "notion-map-detail-link";
    link.textContent = label;
    container.appendChild(link);
}

async function fetchMapData() {
    const mapId = $("#notion-map-id").val();
    /* Cache-bust: webviews (Notion embed) may serve a stale GET from
       cache, which made Sync look like it did not update the map
       until the page was reloaded. */
    const res = await axios({
        method: "GET",
        url: `/map-it-notion/map-data/${mapId}`,
        params: { _: Date.now() },
        headers: { "Cache-Control": "no-cache" }
    });
    if (Array.isArray(res.data)) {
        return { locations: res.data, meta: null };
    }
    return res.data;
}

function renderLocations(locations) {
    const sheet = document.getElementById("notion-map-detail-sheet");
    if (sheet) { sheet.hidden = true; }
    /* Diff against existing markers instead of recreating all of
       them: creating 600+ AdvancedMarkerElements in one go blocks
       iOS WebKit's main thread for minutes (status frozen, pins
       stale), while a sync usually changes one place. */
    const existing = new Map(mapState.markers.map(entry => [entry.location.id, entry]));
    const next = [];
    for (const location of locations) {
        const entry = existing.get(location.id);
        if (!entry) {
            next.push({ location, marker: createMarker(location) });
            continue;
        }
        existing.delete(location.id);
        if (JSON.stringify(entry.location) !== JSON.stringify(location)) {
            /* In place: the marker click listener closes over this object. */
            Object.assign(entry.location, location);
            entry.marker.position = { lat: location.latitude, lng: location.longitude };
            entry.marker.title = location.title || "";
            entry.marker.content = createPinContent(location, ratingBucket(location.overallRating));
            entry.marker.zIndex = pinZIndex(location);
        }
        next.push(entry);
    }
    for (const entry of existing.values()) {
        entry.marker.map = null;
    }
    mapState.markers = next;
    updateFilterCounts();
    applyFilter(mapState.activeFilter);
}

async function reloadMapData() {
    console.log("[sync] reloadMapData fetch start");
    const data = await fetchMapData();
    console.log(`[sync] reloadMapData fetch done, ${data.locations.length} locations`);
    renderLocations(data.locations);
    return data.locations.length;
}

function syncReportText(action, report) {
    if (!report) { return `${action} done`; }
    if (report.aborted) {
        return "Cleanup aborted: Notion returned too few rows, nothing removed.";
    }
    const parts = [
        `${report.total} total`,
        `${report.withCoordinates} pins`,
        `${report.skippedNoCoordinates} skipped (no coordinates)`
    ];
    if (report.added) { parts.push(`${report.added} added`); }
    if (report.updated) { parts.push(`${report.updated} updated`); }
    if (report.removed) { parts.push(`${report.removed} removed`); }
    if (report.enriched) { parts.push(`${report.enriched} enriched`); }
    return `${action}: ${parts.join(" · ")}`;
}

/* window.confirm() is suppressed inside cross-origin iframes (the
   Notion embed), so Full Sync / Clean use a two-tap confirm in the
   button itself, and results go to a status line in the header -
   always visible in the embed, unlike a toast. */
const CONFIRM_ARM_MS = 4000;
let armedButton = null;
let armedTimer = null;
let syncRunning = false;

function setSyncStatus(text, kind) {
    const status = document.getElementById("notion-map-sync-status");
    if (!status) { return; }
    status.textContent = text || "";
    status.className = "notion-map-sync-status" + (kind ? ` ${kind}` : "");
}

function disarmConfirm() {
    if (armedTimer) { clearTimeout(armedTimer); armedTimer = null; }
    if (armedButton) {
        armedButton.innerHTML = armedButton.dataset.originalHtml;
        armedButton.classList.remove("confirm-armed");
        armedButton = null;
    }
}

/* Returns true when the action may run: immediately for actions
   without confirmation, or on the second tap within CONFIRM_ARM_MS. */
function confirmTap(button, needsConfirm) {
    if (!needsConfirm) { disarmConfirm(); return true; }
    if (armedButton === button) { disarmConfirm(); return true; }
    disarmConfirm();
    armedButton = button;
    button.dataset.originalHtml = button.innerHTML;
    button.innerHTML = "Tap again to confirm";
    button.classList.add("confirm-armed");
    armedTimer = setTimeout(disarmConfirm, CONFIRM_ARM_MS);
    return false;
}

function setActionButtonsDisabled(disabled) {
    document.querySelectorAll(".notion-map-actions .btn").forEach(btn => {
        btn.classList.toggle("disabled", disabled);
    });
}

function runSync(button, action, endpoint, needsConfirm) {
    if (syncRunning) { return; }
    if (!confirmTap(button, needsConfirm)) { return; }
    syncRunning = true;
    const originalHtml = button.innerHTML;
    setActionButtonsDisabled(true);
    button.innerHTML = `${action} <i class="fas fa-circle-notch fa-spin"></i>`;
    const startedAt = Date.now();
    console.log(`[sync] ${action} click, sending PUT ${endpoint}`);
    setSyncStatus(`${action} running… 0s`);
    const elapsedTimer = setInterval(() => {
        setSyncStatus(`${action} running… ${Math.round((Date.now() - startedAt) / 1000)}s`);
    }, 1000);
    const mapId = $("#notion-map-id").val();
    $.ajax({
        method: "PUT",
        url: `/map-it-notion/map-data/${mapId}/${endpoint}`,
        success: async function (report) {
            console.log(`[sync] ${action} response after ${Date.now() - startedAt}ms`, report);
            /* Status first: jQuery .always() does not wait for this
               async handler, so anything awaited before setSyncStatus
               can leave the status frozen on "running". */
            setSyncStatus(syncReportText(action, report), report && report.aborted ? "error" : "success");
            try {
                if (report && Array.isArray(report.locations)) {
                    await new Promise(resolve => setTimeout(resolve, 50));
                    renderLocations(report.locations);
                    console.log(`[sync] ${action} pins rendered from response ${Date.now() - startedAt}ms`);
                } else {
                    await reloadMapData();
                    console.log(`[sync] ${action} map reload done ${Date.now() - startedAt}ms`);
                }
            } catch (error) {
                console.error(`Error reloading map data: ${error}`);
                setSyncStatus(`${action} done, but reloading the map failed: ${error && error.message ? error.message : error}`, "error");
            }
        },
        error: function (error) {
            console.log(`[sync] ${action} error after ${Date.now() - startedAt}ms`, error.status, error.statusText);
            const message = (error.responseJSON && error.responseJSON.error)
                || syncReportText(action, error.responseJSON)
                || `${action} failed`;
            setSyncStatus(message, "error");
        }
    }).always(() => {
        clearInterval(elapsedTimer);
        console.log(`[sync] ${action} request settled ${Date.now() - startedAt}ms`);
        syncRunning = false;
        setActionButtonsDisabled(false);
        button.innerHTML = originalHtml;
    });
}

$(document).on("click", "#notion-map-refresh-button", function () {
    runSync(this, "Sync", "refresh", false);
});
$(document).on("click", "#notion-map-backfill-button", function () {
    runSync(this, "Full Sync", "backfill", true);
});
$(document).on("click", "#notion-map-cleanup-button", function () {
    runSync(this, "Clean", "cleanup", true);
});
$(document).on("click", "#notion-map-save-view-button", async function () {
    if (syncRunning || !mapState.map || !mapState.map.getBounds()) { return; }
    disarmConfirm();
    const saved = await updateMapBounds(mapState.map.getBounds().toJSON());
    setSyncStatus(saved ? "Map view saved" : "Could not save map view",
        saved ? "success" : "error");
});

/* Map bounds: explicit save only, no auto-save on idle. */

async function updateMapBounds(bounds) {
    const mapId = $("#notion-map-id").val();
    try {
        const res = await axios({
            method: "PUT",
            url: `/map-it-notion/map-data/${mapId}/bounds`,
            headers: { "Accept": "application/json", "Content-Type": "application/json" },
            data: bounds
        });
        return res.status === 200;
    } catch (error) {
        console.error(`Error updating map bounds: ${error}`);
        return false;
    }
}

async function getMapBounds() {
    const mapId = $("#notion-map-id").val();
    try {
        const res = await axios({
            method: "GET",
            url: `/map-it-notion/map-data/${mapId}/bounds`,
            headers: { "Accept": "application/json", "Content-Type": "application/json" }
        });
        return res.data || null;
    } catch (error) {
        console.error(`Error fetching map bounds: ${error}`);
        return null;
    }
}

/* Pan to Current Location (modified from Google Maps geolocation example) */

function addPanToCurrentLocationButton(map) {
    const infoWindow = new google.maps.InfoWindow();
    const locationButton = document.createElement("button");
    locationButton.type = "button";
    locationButton.title = "My location";
    locationButton.setAttribute("aria-label", "My location");
    locationButton.classList.add("notion-map-location-button");
    locationButton.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="#4285F4" stroke-width="2"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.5" fill="#4285F4" stroke="none"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>';
    map.controls[google.maps.ControlPosition.RIGHT_BOTTOM].push(locationButton);

    locationButton.addEventListener("click", () => {
        if (navigator.geolocation) {
            navigator.geolocation.getCurrentPosition(
                (position) => {
                    const pos = {
                        lat: position.coords.latitude,
                        lng: position.coords.longitude
                    };
                    infoWindow.setPosition(pos);
                    infoWindow.setContent("You're here!");
                    infoWindow.open(map);
                    map.setCenter(pos);
                },
                () => handleLocationError(true, infoWindow, map.getCenter(), map)
            );
        } else {
            handleLocationError(false, infoWindow, map.getCenter(), map);
        }
    });
}

function handleLocationError(browserHasGeolocation, infoWindow, pos, map) {
    infoWindow.setPosition(pos);
    infoWindow.setContent(
        browserHasGeolocation
            ? "Error: The Geolocation service failed."
            : "Error: Your browser doesn't support geolocation."
    );
    infoWindow.open(map);
}
