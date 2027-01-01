'use strict';

const utils = require('@iobroker/adapter-core');
const axios = require('axios');
const fs = require('node:fs');
const tools = require('./lib/tools');
const { API_URL, updatePeriods } = require('./lib/api');
const { calculateStates, toIsoDay } = require('./lib/holidays');

let timerRequest;

/**
 * The adapter instance
 *
 */
let adapter;
const adapterName = require('./package.json').name.split('.').pop();

/**
 * Starts the adapter instance
 *
 * @param [options]
 */
function startAdapter(options) {

    options = options || {};
    Object.assign(options, { name: adapterName });

    adapter = new utils.Adapter(options);

    adapter.on('ready', main); // Main method defined below for readability

    // is called when adapter shuts down - callback has to be called under any circumstances!
    adapter.on('unload', (callback) => {
        try {
            adapter.log.debug('cleaned everything up...');
            clearTimeout(timerRequest);
            callback();
        } catch (e) {
            callback();
        }
    });

    // the controller does not end a running instance with a schedule if its settings are changed or it is
    // stopped, so end it here to not use the old settings any longer
    adapter.on('objectChange', (id) => {
        if (id === `system.adapter.${adapter.namespace}`) {
            adapter.stop();
        }
    });

    // is called if a subscribed state changes
    adapter.on('stateChange', (id, state) => {
        if (state) {
            // The state was changed
            adapter.log.debug(`state ${id} changed: ${state.val} (ack = ${state.ack})`);
        } else {
            // The state was deleted
            adapter.log.debug(`state ${id} deleted`);
        }
    });
}

function stopSchoolfree() {
    timerRequest = setTimeout(function () {
        adapter.log.debug('schoolfree stopped ...')
        adapter.stop();
    }, 30000);
}

async function locationsUpdate() {
    try {
        const locationTypes = [
            { path: 'federal-states', parentId: 1 },
            { path: 'counties', parentId: null },
            { path: 'cities', parentId: null },
            { path: 'schools', parentId: null },
        ];

        let allLocations = [];

        allLocations.push({ name: 'Deutschland', id: 1, parent_location_id: null });

        for (const locType of locationTypes) {
            try {
                const response = await axios({
                    method: 'get',
                    url: `${API_URL}/${locType.path}`,
                    responseType: 'json',
                });

                adapter.log.debug(`schoolfree request ${locType.path} done`);

                if (response && response.data && response.data.data) {
                    const mapped = Object.values(response.data.data).map(
                        ({ name, id, parent_location_id }) => ({ name, id, parent_location_id })
                    );
                    allLocations = allLocations.concat(mapped);
                } else {
                    adapter.log.warn(`schoolfree request ${locType.path} error... API not reachable!!`);
                }
            } catch (e) {
                adapter.log.warn(`schoolfree request ${locType.path} error: ${e}`);
            }
        }

        adapter.log.debug(`schoolfree locationsUpdate: ${allLocations.length} locations collected`);

        if (fs.existsSync(`${__dirname}/admin/locations.json`)) {
            fs.unlinkSync(`${__dirname}/admin/locations.json`);
        }
        fs.writeFileSync(`${__dirname}/admin/locations.json`, JSON.stringify(allLocations));

    } catch (e) {
        adapter.log.warn(`schoolfree locationsUpdate error: ${e}`);
        stopSchoolfree();
    }
}

async function checkState() {

    let federalStateId = adapter.config.federalState;
    let effectiveLocationId = federalStateId;
    let locations = [];

    try {
        locations = require('./admin/locations.json');

        if (adapter.config.schools && adapter.config.schools !== 'allschools' && adapter.config.schools !== '') {
            const found = locations.filter(d => d.id == adapter.config.schools);
            if (found.length > 0) {
                effectiveLocationId = adapter.config.schools;
            }
        } else if (adapter.config.places && adapter.config.places !== 'allPlaces' && adapter.config.places !== '') {
            const found = locations.filter(d => d.id == adapter.config.places);
            if (found.length > 0) {
                effectiveLocationId = adapter.config.places;
            }
        } else if (adapter.config.counties && adapter.config.counties !== 'allCounties' && adapter.config.counties !== '') {
            const found = locations.filter(d => d.id == adapter.config.counties);
            if (found.length > 0) {
                effectiveLocationId = adapter.config.counties;
            }
        }
    } catch (e) {
        adapter.log.debug(`schoolfree: locations.json not readable, using federalState only: ${e}`);
    }

    await updatePeriods({
        locationId: Number(effectiveLocationId),
        locations,
        startDate: toIsoDay(new Date()),
        cacheFile: `${utils.getAbsoluteInstanceDataDir(adapter)}/periods.json`,
        onPeriods: setHolidayStates,
        delay: ms => adapter.delay(ms),
        log: adapter.log,
    });
    stopSchoolfree();
}

/**
 * Calculates and sets the info states
 *
 * @param {object[]} periods periods of the API
 * @returns {boolean} false if there is no upcoming holiday in the periods
 */
function setHolidayStates(periods) {
    const states = calculateStates(periods, new Date(), adapter.config.ignorePublicHoliday);
    if (!states) {
        adapter.log.warn('schoolfree: no upcoming holiday data found');
        return false;
    }

    for (const [id, val] of Object.entries(states)) {
        adapter.setState(id, { val, ack: true });
    }
    adapter.log.debug(`states: ${JSON.stringify(states)}`);
    return true;
}

function fillLocation() {
    try {
        const locations = require('./admin/locations.json');

        if (adapter.config.counties !== 'allCounties' || adapter.config.counties !== '') {
            const arrCounties = locations.filter(d => d.id == adapter.config.counties);
            adapter.log.debug(`counties number: ${adapter.config.counties}`);
            adapter.setState('location.countieName', { val: arrCounties[0].name ? arrCounties[0].name : 'no selection', ack: true });
        } else {
            adapter.setState('location.countieName', { val: 'no selection', ack: true });
        }

        if (adapter.config.places !== 'allPlaces' || adapter.config.places !== '') {
            const arrPlaces = locations.filter(d => d.id == adapter.config.places);
            adapter.log.debug(`places number: ${adapter.config.places}`);
            adapter.setState('location.placeName', { val: arrPlaces[0].name ? arrPlaces[0].name : 'no selection', ack: true });
        } else {
            adapter.setState('location.placeName', { val: 'no selection', ack: true });
        }

        if (adapter.config.schools !== 'allschools' || adapter.config.schools !== '') {
            const arrSchools = locations.filter(d => d.id == adapter.config.schools);
            adapter.log.debug(`schools number: ${adapter.config.schools}`);
            adapter.setState('location.schoolName', { val: arrSchools[0].name ? arrSchools[0].name : 'no selection', ack: true });
        } else {
            adapter.setState('location.schoolName', { val: 'no selection', ack: true });
        }
    } catch (e) {
        adapter.log.warn(`schoolfree set state error: ${e}`);
    }
}

function delOldObjects() {
    adapter.getState('data.locations', (err, state) => {
        if (state) {
            adapter.delObject('data.locations');
            adapter.delObject('data');
        }
    });
}

function main() {
    //locationsUpdate(); // only for update locations.json
    adapter.subscribeForeignObjects(`system.adapter.${adapter.namespace}`);
    delOldObjects();
    if (adapter.config.federalState !== 'none') {
        fillLocation();
        checkState();
    } else {
        stopSchoolfree();
    }
}
// If started as allInOne/compact mode => return function to create instance
if (module && module.parent) {
    module.exports = startAdapter;
} else {
    // or start the instance directly
    startAdapter();
}