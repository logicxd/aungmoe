"use strict";

/**
 * Pure helpers for Map It Notion: Notion page extraction, rating buckets,
 * merging locations into the embedded `buildings` object, and cleanup.
 * Kept free of I/O so they can be unit tested.
 */

const RATING_BUCKETS = [
    { key: "1", min: 1, max: 1, color: "#111827", label: "1 · Never again" },
    { key: "2-3", min: 2, max: 3, color: "#EA580C", label: "2–3 · Bad / don't prefer" },
    { key: "4", min: 4, max: 4, color: "#65A30D", label: "4 · Neutral" },
    { key: "5-6", min: 5, max: 6, color: "#9333EA", label: "5–6 · Good" },
    { key: "7", min: 7, max: 7, color: "#D97706", label: "7 · Happy dance" },
    { key: "unrated", min: null, max: null, color: "#9CA3AF", label: "Unrated" }
];

/**
 * Bucket a rating by truncating it to an int first (6.5 -> 6, 4.5 -> 4).
 * Returns the bucket object; unrated/invalid ratings get the gray bucket.
 */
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
    // Out of the 1-7 range: clamp to the nearest end.
    return value < 1 ? RATING_BUCKETS[0] : RATING_BUCKETS[4];
}

function truncateLabel(name, maxLength = 12) {
    if (!name) { return ""; }
    return [...String(name)].slice(0, maxLength).join("");
}

function hasCoordinates(location) {
    return location != null
        && typeof location.latitude === "number"
        && typeof location.longitude === "number";
}

function property(properties, name) {
    return properties && properties[name] ? properties[name] : null;
}

function titleText(prop) {
    const parts = (prop && (prop.title || prop.rich_text)) || [];
    return parts.map(x => x.plain_text || "").join("");
}

function multiSelectNames(prop) {
    if (!prop || !Array.isArray(prop.multi_select)) { return []; }
    return prop.multi_select.map(x => x.name).filter(Boolean);
}

function selectName(prop) {
    return prop && prop.select ? prop.select.name : null;
}

function numberValue(prop) {
    return prop && typeof prop.number === "number" ? prop.number : null;
}

function urlValue(prop) {
    return prop && prop.url ? prop.url : null;
}

function extractIcon(result) {
    const icon = result && result.icon;
    if (!icon) { return null; }
    if (icon.type === "emoji" && icon.emoji) {
        return { type: "emoji", emoji: icon.emoji };
    }
    if (icon.type === "external" && icon.external && icon.external.url) {
        return { type: "external", url: icon.external.url };
    }
    if (icon.type === "file" && icon.file && icon.file.url) {
        return { type: "file", url: icon.file.url };
    }
    if (icon.type === "custom_emoji" && icon.custom_emoji && icon.custom_emoji.url) {
        return { type: "custom_emoji", url: icon.custom_emoji.url };
    }
    return null;
}

/**
 * Convert one Notion database page into a location object.
 * Every property is optional; missing ones become null/[]/false.
 */
function extractLocation(result) {
    const properties = (result && result.properties) || {};
    const title = titleText(property(properties, "Name"));
    const tags = multiSelectNames(property(properties, "Tags"));

    const location = {
        id: result.id,
        title: title,
        // Legacy fields kept so older data/code paths keep working.
        name: title,
        info: title,
        icon: extractIcon(result),
        latitude: numberValue(property(properties, "Latitude")),
        longitude: numberValue(property(properties, "Longitude")),
        overallRating: numberValue(property(properties, "Overall Rating")),
        notes: multiSelectNames(property(properties, "Notes")),
        tags: tags,
        categories: tags,
        city: selectName(property(properties, "City")),
        price: selectName(property(properties, "Price")),
        type: selectName(property(properties, "Type")),
        wantToTry: !!(property(properties, "Want to try") || {}).checkbox,
        yelpUrl: urlValue(property(properties, "Yelp")),
        yelpId: null,
        googleMapsUrl: urlValue(property(properties, "Google Maps")),
        googleMap: null,
        notionUrl: result.url || null,
        lastEdited: result.last_edited_time || null,
        synced: !!(property(properties, "Synced") || {}).checkbox
    };

    if (location.yelpUrl) {
        try {
            const pathSplit = new URL(location.yelpUrl).pathname.split("/").filter(Boolean);
            location.yelpId = pathSplit.length > 0 ? pathSplit[pathSplit.length - 1] : null;
        } catch (error) {
            location.yelpId = null;
        }
    }
    if (location.googleMapsUrl) {
        try {
            location.googleMap = new URL(location.googleMapsUrl).pathname;
        } catch (error) {
            location.googleMap = null;
        }
    }

    return location;
}

function extractLocations(data) {
    const locations = {};
    for (const result of (data && data.results) || []) {
        if (result && result.id) {
            locations[result.id] = extractLocation(result);
        }
    }
    return locations;
}

/**
 * Incremental Refresh selection: rows edited since the last sync
 * (minute precision, matching the old moment-based behavior).
 * The Synced checkbox is deliberately NOT part of selection: it marks
 * rows already enriched (see notionWriteBackProperties), and requiring
 * it unchecked here made Refresh miss edits to already-synced rows.
 */
function selectLocationsSinceLastSynced(locations, lastSyncedDate) {
    const lastSynced = lastSyncedDate ? new Date(lastSyncedDate) : null;
    if (!lastSynced || Number.isNaN(lastSynced.getTime())) {
        return locations;
    }
    const lastSyncedMinute = Math.floor(lastSynced.getTime() / 60000);

    const selected = {};
    for (const [key, location] of Object.entries(locations)) {
        const edited = location.lastEdited ? new Date(location.lastEdited) : null;
        if (edited && !Number.isNaN(edited.getTime())
            && Math.floor(edited.getTime() / 60000) >= lastSyncedMinute) {
            selected[key] = location;
        }
    }
    return selected;
}

// Fields where a blank Notion value must not erase data MongoDB already
// has (e.g. coordinates/city/price filled in by Yelp/Google enrichment).
const PRESERVE_IF_BLANK = ["latitude", "longitude", "city", "price", "categories", "title", "name", "info"];

function isBlank(value) {
    return value == null || value === "" || (Array.isArray(value) && value.length === 0);
}

/**
 * Merge incoming locations into the embedded buildings object.
 * Additive only: entries are added/updated, never deleted here.
 */
function mergeLocations(buildings, locations) {
    const merged = { ...(buildings || {}) };
    let added = 0;
    let updated = 0;

    for (const [key, location] of Object.entries(locations || {})) {
        const existing = merged[key];
        if (!existing) {
            merged[key] = location;
            added++;
            continue;
        }
        const next = { ...existing, ...location };
        for (const field of PRESERVE_IF_BLANK) {
            if (isBlank(location[field]) && !isBlank(existing[field])) {
                next[field] = existing[field];
            }
        }
        merged[key] = next;
        updated++;
    }

    return { buildings: merged, added, updated };
}

/**
 * Remove buildings whose Notion row no longer exists.
 * Safety guard: abort if Notion returned nothing, or less than half of
 * what MongoDB has (a partial/failed fetch must not wipe the map).
 */
function cleanupBuildings(buildings, locations) {
    const existing = buildings || {};
    const existingCount = Object.keys(existing).length;
    const notionCount = Object.keys(locations || {}).length;

    if (existingCount > 0 && (notionCount === 0 || notionCount < existingCount / 2)) {
        return { buildings: existing, removed: 0, aborted: true };
    }

    const kept = {};
    let removed = 0;
    for (const [key, location] of Object.entries(existing)) {
        if (locations && locations[key] != null) {
            kept[key] = location;
        } else {
            removed++;
        }
    }
    return { buildings: kept, removed, aborted: false };
}

function syncReport(buildings, counts = {}) {
    const all = Object.values(buildings || {});
    const withCoordinates = all.filter(hasCoordinates).length;
    return {
        total: all.length,
        withCoordinates,
        skippedNoCoordinates: all.length - withCoordinates,
        added: counts.added || 0,
        updated: counts.updated || 0,
        removed: counts.removed || 0,
        enriched: counts.enriched || 0,
        aborted: !!counts.aborted
    };
}

/**
 * Whether a location should be enriched from Yelp/Google: it has a
 * source URL and either has not been enriched yet (Synced unchecked -
 * the user's rough title/fields get overwritten with the official
 * data) or is missing coordinates.
 */
function needsEnrichment(location) {
    if (!location || (!location.yelpId && !location.googleMap)) { return false; }
    return location.synced === false || !hasCoordinates(location);
}

/**
 * Notion properties to write back after enrichment, in one updatePage
 * call. Regression guard: an unchecked (not yet enriched) row gets
 * EVERYTHING overwritten from Yelp/Google - Name title, City, Price,
 * Tags, Latitude, Longitude - and is then marked Synced, so it is
 * never overwritten again. A checked row is never renamed/re-tagged;
 * only coordinates it gained are written. Returns null when there is
 * nothing to write.
 */
function notionWriteBackProperties(before, after) {
    if (!before || !after) { return null; }
    const properties = {};

    if (before.synced === false) {
        if (after.title) {
            properties.Name = { title: [{ type: "text", text: { content: after.title } }] };
        }
        if (after.city) { properties.City = { select: { name: after.city } }; }
        if (after.price) { properties.Price = { select: { name: after.price } }; }
        const tags = after.categories && after.categories.length > 0 ? after.categories : after.tags;
        if (tags && tags.length > 0) {
            // Notion multi-select option names cannot contain commas.
            properties.Tags = { multi_select: tags.map(x => ({ name: String(x).replaceAll(",", " ") })) };
        }
        if (after.latitude != null) { properties.Latitude = { number: after.latitude }; }
        if (after.longitude != null) { properties.Longitude = { number: after.longitude }; }
    } else {
        if (before.latitude == null && after.latitude != null) {
            properties.Latitude = { number: after.latitude };
        }
        if (before.longitude == null && after.longitude != null) {
            properties.Longitude = { number: after.longitude };
        }
    }

    if (Object.keys(properties).length === 0) { return null; }
    properties.Synced = { checkbox: true };
    return properties;
}

module.exports = {
    RATING_BUCKETS,
    ratingBucket,
    truncateLabel,
    hasCoordinates,
    extractLocation,
    extractLocations,
    selectLocationsSinceLastSynced,
    needsEnrichment,
    notionWriteBackProperties,
    mergeLocations,
    cleanupBuildings,
    syncReport
};
