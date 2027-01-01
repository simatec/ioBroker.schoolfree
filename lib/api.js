'use strict';

const axios = require('axios');
const fs = require('node:fs');
const path = require('node:path');

const API_URL = 'https://www.mehr-schulferien.de/api/v2.1';
const REQUEST_TIMEOUT = 60000;
// average waiting time in minutes before each further attempt
const RETRY_MINUTES = [1, 5, 15];

// the location types from top to bottom of the hierarchy in admin/locations.json
const LOCATION_TYPES = ['federal-states', 'counties', 'cities', 'schools'];

const FEDERAL_STATE_SLUGS = {
    2: 'baden-wuerttemberg',
    3: 'bayern',
    4: 'berlin',
    5: 'brandenburg',
    6: 'bremen',
    7: 'hamburg',
    8: 'hessen',
    9: 'mecklenburg-vorpommern',
    10: 'niedersachsen',
    11: 'nordrhein-westfalen',
    12: 'rheinland-pfalz',
    13: 'saarland',
    14: 'sachsen',
    15: 'sachsen-anhalt',
    16: 'schleswig-holstein',
    17: 'thueringen',
};

/**
 * Requests a list from the API
 *
 * @param {string} url full URL
 * @param {object} [params] query parameters
 * @returns {Promise<object[]>} content of the "data" property
 */
async function requestList(url, params) {
    const response = await axios({
        method: 'get',
        url,
        params,
        responseType: 'json',
        timeout: REQUEST_TIMEOUT,
    });
    if (!Array.isArray(response.data?.data)) {
        throw new Error('unexpected answer');
    }
    return response.data.data;
}

/**
 * The type is the level in the hierarchy: federal state, county, city, school
 *
 * @param {number} locationId id of the location
 * @param {Array<{id: number, parent_location_id: number}>} locations content of admin/locations.json
 * @returns {string|undefined} location type as used in the URLs of the API
 */
function getLocationType(locationId, locations) {
    let level = -1;
    let location = locations.find(l => l.id === locationId);
    while (location && location.parent_location_id) {
        level++;
        const parentId = location.parent_location_id;
        location = locations.find(l => l.id === parentId);
    }
    return LOCATION_TYPES[level];
}

/**
 * Finds the part of the URL that belongs to a location. The API has no request by id, so the list has to be searched.
 *
 * @param {number} locationId id of the location
 * @param {Array<{id: number, parent_location_id: number}>} locations content of admin/locations.json
 * @param {string} apiUrl base URL of the API
 * @returns {Promise<string>} for example "federal-states/bayern"
 */
async function resolveLocationPath(locationId, locations, apiUrl) {
    if (FEDERAL_STATE_SLUGS[locationId]) {
        return `federal-states/${FEDERAL_STATE_SLUGS[locationId]}`;
    }
    const type = getLocationType(locationId, locations);
    const found = type && (await requestList(`${apiUrl}/${type}`)).find(l => l.id === locationId);
    if (!found) {
        throw new Error(`could not resolve slug for location id ${locationId}`);
    }
    return `${type}/${found.slug}`;
}

/**
 * Reads the data of the last successful request
 *
 * @param {string} file cache file
 * @param {number} locationId id of the configured location
 * @returns {{locationId: number, locationPath: string, date: string, periods: object[]}|undefined} undefined if there is no data for this location
 */
function readCache(file, locationId) {
    try {
        const cache = JSON.parse(fs.readFileSync(file, 'utf8'));
        return cache.locationId === locationId && Array.isArray(cache.periods) ? cache : undefined;
    } catch {
        // there is no file before the first successful request
        return undefined;
    }
}

/**
 * Requests the periods of a location and hands them over to onPeriods.
 * If the API is not reachable, the data of the last successful request is used at once and the request is repeated.
 *
 * @param {object} options options
 * @param {number} options.locationId id of the location
 * @param {Array<{id: number, parent_location_id: number}>} options.locations content of admin/locations.json
 * @param {string} options.startDate first day as YYYY-MM-DD
 * @param {string} options.cacheFile file for the data of the last successful request
 * @param {(periods: object[]) => boolean} options.onPeriods uses the periods, returns false if they are of no use
 * @param {(ms: number) => Promise<void>} options.delay waits before the next attempt
 * @param {{info: (text: string) => void, warn: (text: string) => void}} options.log logger of the adapter
 * @param {string} [options.apiUrl] base URL of the API
 */
async function updatePeriods({ locationId, locations, startDate, cacheFile, onPeriods, delay, log, apiUrl = API_URL }) {
    const cache = readCache(cacheFile, locationId);
    let locationPath = cache?.locationPath;

    const requestPeriods = () => requestList(`${apiUrl}/${locationPath}/periods`, { start_date: startDate });
    const load = async () => {
        if (locationPath) {
            try {
                return await requestPeriods();
            } catch (e) {
                if (e.response?.status !== 404) {
                    throw e;
                }
                // the name of the location in the URL has changed, so search it again
            }
        }
        locationPath = await resolveLocationPath(locationId, locations, apiUrl);
        return requestPeriods();
    };

    for (let attempt = 0; ; attempt++) {
        try {
            const periods = await load();
            if (onPeriods(periods)) {
                try {
                    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
                    fs.writeFileSync(cacheFile, JSON.stringify({ locationId, locationPath, date: startDate, periods }));
                } catch (e) {
                    log.warn(`schoolfree: could not save the holiday data: ${e.message}`);
                }
                log.info('schoolfree request done');
            }
            return;
        } catch (e) {
            if (cache) {
                onPeriods(cache.periods);
            }

            const status = e.response?.status;
            // if the connection is lost during the answer, the error has the status 200
            const isTemporary = axios.isAxiosError(e) && !(status >= 400 && status < 500 && status !== 429);
            if (!isTemporary || attempt >= RETRY_MINUTES.length) {
                const fallback = cache ? `, using the data of ${cache.date}` : '';
                log.warn(`schoolfree request error: ${e.message}${fallback}`);
                return;
            }

            // many installations send their request in the same minute, so spread the next attempts
            const minutes = RETRY_MINUTES[attempt] * (0.5 + Math.random());
            log.info(`schoolfree request failed (${e.message}), next attempt in ${Math.ceil(minutes)} min`);
            await delay(minutes * 60000);
        }
    }
}

module.exports = { API_URL, updatePeriods };
