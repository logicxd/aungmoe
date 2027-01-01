"use strict";

/* #region  Imports */
var express = require('express')
var router = express.Router()
var path = require('path')
var utility = require('../utility')
var googleApiService = require('../../services/googleapiservice')
var notionApi = require('../../services/notionapiservice')
var mapService = require('./map-it-notion-service')
var axios = require('axios')
var { body, param, validationResult } = require('express-validator')
let yelpAPI = process.env.YELP_API

// Text parser
var UserModel = require('../../database/model/User')
var NotionMapModel = require('../../database/model/NotionMap')
var mongoose = require('mongoose');
/* #endregion */

/* #region  Set up routes */
var route = 'map-it-notion'
utility.setupRouterPaths(router, __dirname)
router.use('/js/vendor', express.static(path.join(__dirname, '../../../node_modules/@googlemaps/markerclusterer/dist')))
/* #endregion */

/* #region  GET /map-it-notion */
router.get('/', async function (req, res) {
    if (!req.isAuthenticated()) {
        return res.redirect(`/login?redirectUrl=${route}`)
    }

    let notionMaps = []
    try {
        let dbMaps = await NotionMapModel.find({ user: req.user }).sort({ modifiedDate: 'desc' }).lean()
        notionMaps = dbMaps.map(x => {
            let notionMap = {
                title: x.title,
                url: `${route}/${x._id.toString()}`
            }
            return notionMap
        })
    } catch (error) {
        console.error(error)
    }

    return res.render(path.join(__dirname, 'view/map-it-notion'), {
        title: 'Map It Notion - Aung Moe',
        description: 'Map Notion database onto Google Maps',
        css: [`${route}/css/map-it-notion.css`],
        js: [`${route}/js/map-it-notion.js`],
        notionMaps: notionMaps
    })
})
/* #endregion */

/* #region  POST /map-it-notion */
router.post('/', requiredNotionMapValidators(), async function (req, res) {
    if (!req.isAuthenticated()) {
        return res.status(403).send("You're not signed in, please sign in again.")
    }

    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        return res.status(400).json({ errors: errors.array() });
    }

    try {
        let notionMap = await NotionMapModel.create({
            user: req.user,
            title: req.body.title,
            databaseId: req.body.databaseId,
            secretKey: req.body.secretKey
        })
        return res.status(204).end()
    } catch (error) {
        console.error(error)
        return res.status(500).send('Unhandled exception')
    }
})
/* #endregion */

/* #region  GET /map-it-notion/{id} */
router.get('/:id', async function (req, res) {
    let id = req.params['id']

    let notionMap = {}
    try {
        notionMap = await NotionMapModel.findById(new mongoose.Types.ObjectId(id))

        if (!notionMap) {
            throw `Notion map not found with id ${id}`
        }

    } catch (error) {
        console.error(error)
        res.status(404)
        return res.render(path.join(__dirname, 'view/map-it-notion-unknown-page'), {
            title: 'Map It Notion - Not Found',
            description: 'Map not found!',
            css: [`/${route}/css/map-it-notion.css`],
            js: [`/${route}/js/map-it-notion.js`]
        });
    }

    return res.render(path.join(__dirname, 'view/map-it-notion-detail'), {
        title: `Map It Notion - ${notionMap.title}`,
        description: 'Map Notion database onto Google Maps',
        css: [`/${route}/css/map-it-notion.css`],
        js: [global.js.axios, `/${route}/js/vendor/index.umd.js`, `/${route}/js/map-it-notion.js`, `/${route}/js/map-it-notion-detail.js`, `/${route}/js/map-it-notion-map.js`],
        shouldLoadGoogleMapsAPI: true,
        isAuthenticated: req.isAuthenticated(),
        id: id
    })
})
/* #endregion */

/* #region  GET /map-it-notion/render/{id} */
router.get('/render/:id', async function (req, res) {
    let id = req.params['id']
    if (!mongoose.Types.ObjectId.isValid(id)) { return res.send(false) }

    let notionMap = {}
    try {
        notionMap = await NotionMapModel.findById(new mongoose.Types.ObjectId(id))
        if (!notionMap) {
            throw `Notion map not found with id ${id}`
        }
    } catch (error) {
        console.error(error)
        res.status(404)
        return res.render(path.join(__dirname, 'view/map-it-notion-unknown-page'), {
            title: 'Map It Notion - Not Found',
            description: 'Map not found!',
            css: [`/${route}/css/map-it-notion.css`],
            js: [`/${route}/js/map-it-notion.js`]
        });
    }

    return res.render(path.join(__dirname, 'view/map-it-notion-render'), {
        title: `Map It Notion - ${notionMap.title}`,
        layout: "empty-template",
        description: 'Map Notion database onto Google Maps',
        css: [`/${route}/css/map-it-notion.css`],
        js: [global.js.axios, `/${route}/js/vendor/index.umd.js`, `/${route}/js/map-it-notion.js`, `/${route}/js/map-it-notion-detail.js`, `/${route}/js/map-it-notion-map.js`],
        shouldLoadGoogleMapsAPI: true,
        id: id
    })
})
/* #endregion */

/* #region  GET /map-it-notion/map-data/{id} */
router.get('/map-data/:id', async function (req, res) {
    res.set('Cache-Control', 'no-store')
    let id = req.params['id']
    let notionMap = await findNotionMap(id)
    if (!notionMap) {
        return res.status(404).json({ error: 'Notion map not found' })
    }
    let buildings = notionMap.buildings ?? {}
    let locations = locationsForMap(buildings)
    let report = mapService.syncReport(buildings)
    return res.json({
        locations: locations,
        meta: {
            total: report.total,
            withCoordinates: report.withCoordinates,
            skippedNoCoordinates: report.skippedNoCoordinates,
            lastSyncedDate: notionMap.lastSyncedDate
        }
    })
})
/* #endregion */

/* #region  Sync: Refresh / Force backfill / Cleanup */

async function findNotionMap(id) {
    if (!mongoose.Types.ObjectId.isValid(id)) { return null }
    try {
        return await NotionMapModel.findById(new mongoose.Types.ObjectId(id))
    } catch (error) {
        console.error(error)
        return null
    }
}

async function fetchNotionLocations(notionMap) {
    const decryptedSecretKey = notionMap.getDecryptedSecretKey()
    let notionRawResponse = await notionFetchDataFromTable(decryptedSecretKey, notionMap.databaseId)
    return {
        apiKey: decryptedSecretKey,
        locations: mapService.extractLocations(notionRawResponse.data)
    }
}

async function saveBuildings(notionMap, buildings) {
    notionMap.buildings = buildings
    notionMap.markModified('buildings')
    notionMap.lastSyncedDate = new Date()
    await notionMap.save()
}

function locationsForMap(buildings) {
    return Object.values(buildings)
        .filter(location => mapService.hasCoordinates(location))
        .sort((a, b) => (a.title || '').localeCompare(b.title || ''))
}

/// Sync responses include the full locations list so the client can
/// re-render pins straight from the response. The follow-up
/// map-data fetch after sync hung in the Notion embed webview
/// (server done in ~2s, UI stuck on "running"), leaving pins stale
/// until page reload - so there is no second fetch anymore.
function syncResponse(buildings, extras) {
    return { ...mapService.syncReport(buildings, extras), locations: locationsForMap(buildings) }
}

/// Incremental sync: only rows edited since the last sync / not yet Synced.
router.put('/map-data/:id/refresh', async function (req, res) {
    const enteredAt = Date.now()
    console.log(`[sync] refresh request entered ${new Date(enteredAt).toISOString()}`)
    res.on('finish', () => console.log(`[sync] refresh response finished ${Date.now() - enteredAt}ms after entry`))
    try {
        let notionMap = await findNotionMap(req.params['id'])
        console.log(`[sync] mongo lookup done ${Date.now() - enteredAt}ms after entry`)
        if (!notionMap) {
            return res.status(404).json({ error: 'Notion map not found' })
        }

        const t0 = Date.now()
        console.log(`[sync] refresh start ${new Date(t0).toISOString()}`)
        let { apiKey, locations } = await fetchNotionLocations(notionMap)
        console.log(`[sync] refresh notion fetch done ${Date.now() - t0}ms, ${Object.keys(locations).length} locations`)
        let changed = mapService.selectLocationsSinceLastSynced(locations, notionMap.lastSyncedDate)
        console.log(`Map It Notion refresh: ${Object.keys(changed).length} changed of ${Object.keys(locations).length}`)

        let enriched = await enrichLocations(apiKey, changed)
        console.log(`[sync] refresh enrich done ${Date.now() - t0}ms, enriched=${enriched}`)
        let { buildings, added, updated } = mapService.mergeLocations(notionMap.buildings ?? {}, changed)
        await saveBuildings(notionMap, buildings)
        console.log(`[sync] refresh save done, responding ${Date.now() - t0}ms total`)
        return res.json(syncResponse(buildings, { added, updated, enriched }))
    } catch (error) {
        console.error(`Error refreshing Map It Notion: ${error.stack || error}`)
        return res.status(500).json({ error: 'Sync failed' })
    }
})

/// Force backfill: fetch every Notion row and merge all of them.
/// Additive only - never deletes, never erases MongoDB data with blanks.
router.put('/map-data/:id/backfill', async function (req, res) {
    const enteredAt = Date.now()
    console.log(`[sync] backfill request entered ${new Date(enteredAt).toISOString()}`)
    res.on('finish', () => console.log(`[sync] backfill response finished ${Date.now() - enteredAt}ms after entry`))
    try {
        let notionMap = await findNotionMap(req.params['id'])
        console.log(`[sync] mongo lookup done ${Date.now() - enteredAt}ms after entry`)
        if (!notionMap) {
            return res.status(404).json({ error: 'Notion map not found' })
        }

        const t0 = Date.now()
        console.log(`[sync] backfill start ${new Date(t0).toISOString()}`)
        let { apiKey, locations } = await fetchNotionLocations(notionMap)
        console.log(`[sync] backfill notion fetch done ${Date.now() - t0}ms`)
        console.log(`Map It Notion backfill: ${Object.keys(locations).length} locations from Notion`)

        let enriched = await enrichLocations(apiKey, locations)
        console.log(`[sync] backfill enrich done ${Date.now() - t0}ms, enriched=${enriched}`)
        let { buildings, added, updated } = mapService.mergeLocations(notionMap.buildings ?? {}, locations)
        await saveBuildings(notionMap, buildings)
        console.log(`[sync] backfill save done, responding ${Date.now() - t0}ms total`)
        return res.json(syncResponse(buildings, { added, updated, enriched }))
    } catch (error) {
        console.error(`Error backfilling Map It Notion: ${error.stack || error}`)
        return res.status(500).json({ error: 'Backfill failed' })
    }
})

/// Remove anything that was previously added but was deleted in Notion.
router.put('/map-data/:id/cleanup', async function (req, res) {
    const enteredAt = Date.now()
    console.log(`[sync] cleanup request entered ${new Date(enteredAt).toISOString()}`)
    res.on('finish', () => console.log(`[sync] cleanup response finished ${Date.now() - enteredAt}ms after entry`))
    try {
        let notionMap = await findNotionMap(req.params['id'])
        console.log(`[sync] mongo lookup done ${Date.now() - enteredAt}ms after entry`)
        if (!notionMap) {
            return res.status(404).json({ error: 'Notion map not found' })
        }

        let { locations } = await fetchNotionLocations(notionMap)
        let { buildings, removed, aborted } = mapService.cleanupBuildings(notionMap.buildings ?? {}, locations)
        if (aborted) {
            console.error('Map It Notion cleanup aborted: Notion returned too few rows')
            return res.status(409).json(mapService.syncReport(buildings, { aborted: true }))
        }

        await saveBuildings(notionMap, buildings)
        return res.json(syncResponse(buildings, { removed }))
    } catch (error) {
        console.error(`Error cleaning up Map It Notion: ${error.stack || error}`)
        return res.status(500).json({ error: 'Cleanup failed' })
    }
})

/**
 * Enrich locations from their Yelp or Google Maps URL. An unchecked
 * (Synced = false) row is a new/rough entry: everything is overwritten
 * with the official data and written back to Notion, then marked
 * Synced so it is never overwritten again. A checked row is only
 * enriched to fill missing coordinates, and only those are written
 * back. Returns how many locations were enriched.
 */
async function enrichLocations(apiKey, locations) {
    let enriched = 0
    for (let location of Object.values(locations)) {
        if (!mapService.needsEnrichment(location)) { continue }
        const before = { ...location }
        const overwrite = location.synced === false

        const enrichStart = Date.now()
        console.log(`[sync] enrich start: ${location.title} (yelp=${!!location.yelpId} google=${!!location.googleMap} synced=${location.synced})`)
        try {
            if (location.yelpId) {
                let yelpRawResponse = await yelpFetchBusinessFromId(location.yelpId)
                yelpMapYelpDataIntoLocation(yelpExtractDataForMap(yelpRawResponse.data), location, overwrite)
            } else if (location.googleMap) {
                let googleMap = await googleApiService.getPlaceDetailFor(location.googleMap)
                googleMapDataIntoLocation(googleMap, location, overwrite)
            }
        } catch (error) {
            console.log(`Failed enriching ${location.title}: ${error.message || error}`)
            continue
        }

        console.log(`[sync] enrich fetch done: ${location.title} ${Date.now() - enrichStart}ms`)
        const properties = mapService.notionWriteBackProperties(before, location)
        if (properties) {
            enriched++
            location.synced = true
            try {
                await notionUpdateWithLocation(apiKey, location, properties)
                console.log(`[sync] enrich write-back done: ${location.title} ${Date.now() - enrichStart}ms`)
            } catch (error) {
                console.log(`Failed updating Notion for ${location.title}: ${error.message || error}`)
            }
        }
    }
    return enriched
}

/* #endregion */

/* #region  PUT /map-it-notion/map-data/{id}/bounds */

/// Updates everything in the database by fetching from Notion
router.put('/map-data/:id/bounds', async function (req, res) {
    try {
        let id = req.params['id']
        let mapBounds = req.body
        if (!mapBounds || ['north', 'south', 'east', 'west'].some(k => typeof mapBounds[k] !== 'number')) {
            return res.status(400).json({ error: 'Invalid bounds' })
        }

        let notionMap = await NotionMapModel.findById(new mongoose.Types.ObjectId(id))
        if (!notionMap) {
            throw `Notion map not found with id ${id}`
        }

        notionMap.mapBounds = mapBounds
        notionMap.markModified('mapBounds')
        await notionMap.save()
        return res.send(true)
    } catch (error) {
        return res.send(false)
    }
})

/* #endregion */

/* #region  GET /map-it-notion/map-data/{id}/bounds */

/// Updates everything in the database by fetching from Notion
router.get('/map-data/:id/bounds', async function (req, res) {
    try {
        let id = req.params['id']

        let notionMap = await NotionMapModel.findById(new mongoose.Types.ObjectId(id))
        if (!notionMap) {
            throw `Notion map not found with id ${id}`
        }

        return res.send(notionMap.mapBounds ?? null)
    } catch (error) {
        return res.send(null)
    }
})

/* #endregion */

/* #region  Helper Methods */

function requiredNotionMapValidators() {
    return [
        body('title').trim().notEmpty(),
        body('secretKey').trim().notEmpty()
    ]
}

/* #endregion */

/* #region  Notion API (using shared service) */

async function notionFetchDataFromTable(apiKey, databaseId) {
    // Using legacy API version for backward compatibility
    const data = await notionApi.queryDatabase(apiKey, databaseId, {
        sorts: [
            {
                "property": "Last Edited",
                "direction": "descending"
            }
        ]
    }, notionApi.LEGACY_NOTION_VERSION)
    return { data }
}

// Write enrichment results back to Notion in one updatePage call.
// Which properties are included is decided by
// mapService.notionWriteBackProperties (overwrite everything for
// unchecked rows, coordinates only for checked rows).
async function notionUpdateWithLocation(apiKey, location, properties) {

    // Using legacy API version for backward compatibility
    const data = await notionApi.updatePage(apiKey, location.id, properties, null, notionApi.LEGACY_NOTION_VERSION)
    return { data }
}

/* #endregion */

/* #region  Yelp API */

async function yelpFetchBusinessFromId(businessId) {
    const options = {
        method: 'GET',
        url: `https://api.yelp.com/v3/businesses/${businessId}`,
        headers: {
            'Authorization': `Bearer ${yelpAPI}`,
            'Accept': 'application/json'
        }
    }

    let res = await axios(options)
    return res
}

function yelpExtractDataForMap(data) {
    let yelpObject = {
        name: data.name,
        price: data.price
    }

    if (data.location != null) {
        yelpObject.city = data.location.city
    }

    if (data.coordinates != null) {
        yelpObject.latitude = data.coordinates.latitude
        yelpObject.longitude = data.coordinates.longitude
    }

    if (data.categories != null) {
        yelpObject.categories = data.categories.map(x => x.title)
    }

    return yelpObject
}

// Overwrite everything for unchecked rows; fill only missing fields
// for checked rows (Notion data wins there).
function yelpMapYelpDataIntoLocation(yelpObject, location, overwrite = false) {
    if ((overwrite || !location.title) && yelpObject.name) {
        location.title = yelpObject.name
        location.name = yelpObject.name
        location.info = yelpObject.name
    }
    if (overwrite || location.latitude == null) { location.latitude = yelpObject.latitude ?? location.latitude }
    if (overwrite || location.longitude == null) { location.longitude = yelpObject.longitude ?? location.longitude }
    if (overwrite || !location.city) { location.city = yelpObject.city ?? location.city }
    if (overwrite || !location.price) { location.price = yelpObject.price ?? location.price }
    if (overwrite || !location.categories || location.categories.length === 0) {
        if (yelpObject.categories && yelpObject.categories.length > 0) {
            location.categories = yelpObject.categories
            location.tags = yelpObject.categories
        }
    }
}

/* #endregion */

/* #region  Google Maps API */

// Overwrite everything for unchecked rows; fill only missing fields
// for checked rows (Notion data wins there).
function googleMapDataIntoLocation(googleMap, location, overwrite = false) {
    if (googleMap == null) { return }

    if ((overwrite || !location.title) && googleMap.displayName != null) {
        location.title = googleMap.displayName.text
        location.name = googleMap.displayName.text
        location.info = googleMap.displayName.text
    }

    if (googleMap.location != null) {
        if (overwrite || location.latitude == null) { location.latitude = googleMap.location.latitude }
        if (overwrite || location.longitude == null) { location.longitude = googleMap.location.longitude }
    }

    if (overwrite || !location.price) {
        location.price = googleMapPriceLevelMap(googleMap.priceLevel) ?? location.price
    }

    if ((overwrite || !location.city) && Array.isArray(googleMap.addressComponents)) {
        const cityComponent = googleMap.addressComponents.filter(x => x.types.includes('locality'))
        if (cityComponent.length > 0) {
            location.city = cityComponent[0].longText
        }
    }
}

function googleMapPriceLevelMap(priceDescription) {
    switch (priceDescription) {
        case 'PRICE_LEVEL_INEXPENSIVE':
            return '$';
        case 'PRICE_LEVEL_MODERATE':
            return '$$';
        case 'PRICE_LEVEL_EXPENSIVE':
            return '$$$';
        case 'PRICE_LEVEL_VERY_EXPENSIVE':
            return '$$$$';
        default:
            return null;
    }
}

/* #endregion */

module.exports = router