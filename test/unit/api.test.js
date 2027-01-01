'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const axios = require('axios');
const { updatePeriods } = require('../../lib/api');

const PERIODS = [{ name: 'Sommer', starts_on: '2027-07-19', ends_on: '2027-08-31', is_school_vacation: true }];
// shortened admin/locations.json
const LOCATIONS = [
    { name: 'Deutschland', id: 1, parent_location_id: null },
    { name: 'Nordrhein-Westfalen', id: 11, parent_location_id: 1 },
    { name: 'Viersen', id: 7961, parent_location_id: 11 },
    { name: 'Viersen', id: 7973, parent_location_id: 7961 },
    { name: 'Städtische Gemeinschaftsgrundschule Rahser', id: 41243, parent_location_id: 7973 },
];

describe('updatePeriods', () => {
    let server;
    let dir;
    let answers;
    let requests;
    let received;
    let waits;
    let log;

    beforeEach(async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'schoolfree-'));
        answers = {
            '/federal-states/nordrhein-westfalen/periods': PERIODS,
            '/schools': [{ id: 1, slug: 'other' }, { id: 41243, slug: '41748-rahser' }],
            '/schools/41748-rahser/periods': PERIODS,
        };
        requests = [];
        received = [];
        waits = [];
        log = { info: [], warn: [] };
        server = http.createServer((req, res) => {
            const url = req.url.split('?')[0];
            requests.push(req.url);
            // a number is a HTTP status, a list of answers is used up one by one
            let answer = answers[url] ?? 404;
            if (answer.queue) {
                answer = answer.queue.length > 1 ? answer.queue.shift() : answer.queue[0];
            }
            if (answer === 'hang') {
                return;
            }
            if (answer === 'disconnect') {
                req.socket.destroy();
                return;
            }
            if (answer === 'disconnect during the answer') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.write('{"data":[', () => req.socket.destroy());
                return;
            }
            res.writeHead(typeof answer === 'number' ? answer : 200, { 'Content-Type': 'application/json' });
            res.end(typeof answer === 'number' ? '' : JSON.stringify({ data: answer }));
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    });

    afterEach(() => {
        server.closeAllConnections();
        server.close();
        fs.rmSync(dir, { recursive: true });
    });

    const update = (locationId, startDate = '2026-12-24') =>
        updatePeriods({
            locationId,
            locations: LOCATIONS,
            startDate,
            cacheFile: path.join(dir, 'schoolfree.0', 'periods.json'),
            onPeriods: periods => {
                received.push(periods);
                return periods.length > 0;
            },
            delay: async ms => {
                waits.push(ms / 60000);
            },
            log: { info: text => log.info.push(text), warn: text => log.warn.push(text) },
            apiUrl: `http://127.0.0.1:${server.address().port}`,
        });

    it('requests a federal state directly', async () => {
        await update(11);
        assert.deepStrictEqual(requests, ['/federal-states/nordrhein-westfalen/periods?start_date=2026-12-24']);
        assert.deepStrictEqual(received, [PERIODS]);
        assert.deepStrictEqual(log.warn, []);
    });

    it('searches a school only once and only in the list of schools', async () => {
        await update(41243);
        await update(41243, '2026-12-25');
        assert.deepStrictEqual(requests, [
            '/schools',
            '/schools/41748-rahser/periods?start_date=2026-12-24',
            '/schools/41748-rahser/periods?start_date=2026-12-25',
        ]);
    });

    for (const failure of [500, 429, 'disconnect', 'disconnect during the answer']) {
        it(`repeats the request after ${failure}`, async () => {
            answers['/federal-states/nordrhein-westfalen/periods'] = { queue: [failure, failure, PERIODS] };
            await update(11);
            assert.strictEqual(requests.length, 3);
            assert.deepStrictEqual(received, [PERIODS]);
            assert.deepStrictEqual(log.warn, []);
        });
    }

    it('repeats the request if there is no answer', async () => {
        answers['/federal-states/nordrhein-westfalen/periods'] = { queue: ['hang', PERIODS] };
        // a minute lasts 60 ms, without a timeout the test would never end
        const interceptor = axios.interceptors.request.use(config => ({ ...config, timeout: config.timeout / 1000 }));
        await update(11).finally(() => axios.interceptors.request.eject(interceptor));
        assert.deepStrictEqual(received, [PERIODS]);
        assert.match(log.info[0], /timeout/);
    });

    it('gives up after three further attempts at random times', async () => {
        answers['/federal-states/nordrhein-westfalen/periods'] = 500;
        await update(11);
        assert.strictEqual(requests.length, 4);
        assert.strictEqual(waits.length, 3);
        [1, 5, 15].forEach((minutes, i) => {
            assert.ok(waits[i] >= minutes * 0.5 && waits[i] <= minutes * 1.5, `waited ${waits[i]} minutes`);
        });
        assert.deepStrictEqual(received, []);
        assert.strictEqual(log.warn.length, 1);
    });

    it('does not repeat a rejected request', async () => {
        answers['/federal-states/nordrhein-westfalen/periods'] = 403;
        await update(11);
        assert.strictEqual(requests.length, 1);
        assert.strictEqual(log.warn.length, 1);
    });

    // the last data is evaluated again after each attempt, because the day can change while waiting
    it('uses the last data after each failed attempt until the API is reachable again', async () => {
        await update(41243);
        const newPeriods = [...PERIODS, { ...PERIODS[0], name: 'Herbst' }];
        answers['/schools/41748-rahser/periods'] = { queue: [500, 500, newPeriods] };
        received = [];
        await update(41243, '2026-12-25');
        assert.deepStrictEqual(received, [PERIODS, PERIODS, newPeriods]);
    });

    it('names the date of the data if the API stays unreachable', async () => {
        await update(11);
        answers['/federal-states/nordrhein-westfalen/periods'] = 500;
        received = [];
        await update(11, '2026-12-25');
        assert.deepStrictEqual(received, [PERIODS, PERIODS, PERIODS, PERIODS]);
        assert.match(log.warn[0], /500.*2026-12-24/);
    });

    it('does not use the data of another location', async () => {
        await update(11);
        answers['/schools'] = 500;
        received = [];
        await update(41243);
        assert.deepStrictEqual(received, []);
    });

    it('searches the location again if its name in the URL has changed', async () => {
        await update(41243);
        answers['/schools'] = [{ id: 41243, slug: 'rahser-neu' }];
        answers['/schools/rahser-neu/periods'] = PERIODS;
        delete answers['/schools/41748-rahser/periods'];
        requests = [];
        await update(41243);
        await update(41243);
        assert.deepStrictEqual(
            requests.map(url => url.split('?')[0]),
            ['/schools/41748-rahser/periods', '/schools', '/schools/rahser-neu/periods', '/schools/rahser-neu/periods'],
        );
    });

    it('does not repeat the request for an unknown location', async () => {
        answers['/schools'] = [];
        await update(41243);
        assert.deepStrictEqual(requests, ['/schools']);
        assert.match(log.warn[0], /41243/);
    });

    it('keeps the last data if the API returns an empty list', async () => {
        await update(11);
        answers['/federal-states/nordrhein-westfalen/periods'] = [];
        await update(11, '2026-12-25');
        answers['/federal-states/nordrhein-westfalen/periods'] = 500;
        received = [];
        await update(11, '2026-12-26');
        assert.deepStrictEqual(received[0], PERIODS);
    });

    it('ignores a damaged file', async () => {
        await update(11);
        fs.writeFileSync(path.join(dir, 'schoolfree.0', 'periods.json'), '{"locationId":11,');
        await update(11);
        assert.strictEqual(requests.length, 2);
        assert.deepStrictEqual(log.warn, []);
    });
});
