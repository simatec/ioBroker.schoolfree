'use strict';

// the CI runs in UTC, but the change of the clocks has to be tested
process.env.TZ = 'Europe/Berlin';

const assert = require('node:assert');
const { calculateStates, toIsoDay } = require('../../lib/holidays');
// answers of https://www.mehr-schulferien.de/api/v2.1/federal-states/<state>/periods, shortened to a few months
const periods = require('../fixtures/periods.json');

/**
 * @param {string} state slug of the federal state
 * @param {string} day YYYY-MM-DD, the adapter runs at 00:01
 * @param {boolean} ignorePublicHoliday setting of the instance
 */
const calculate = (state, day, ignorePublicHoliday) =>
    calculateStates(periods[state], new Date(`${day}T00:01:00`), ignorePublicHoliday);

describe('calculateStates', () => {
    it('detects a one-day school vacation when public holidays are ignored', () => {
        // Tuesday after Whit Monday in Lower Saxony
        const states = calculate('niedersachsen', '2027-05-18', true);
        assert.strictEqual(states['info.today'], true);
        assert.strictEqual(states['info.tomorrow'], false);
        assert.strictEqual(states['info.current.name'], 'Pfingsten');
        assert.strictEqual(states['info.current.start'], '18.05.2027');
        assert.strictEqual(states['info.current.end'], '18.05.2027');
        assert.strictEqual(states['info.next.name'], 'Sommer');
    });

    it('announces a one-day school vacation on the day before', () => {
        assert.strictEqual(calculate('niedersachsen', '2027-05-17', true)['info.tomorrow'], true);
    });

    it('still ignores public holidays if configured', () => {
        // Whit Monday
        assert.strictEqual(calculate('niedersachsen', '2027-05-17', true)['info.today'], false);
        assert.strictEqual(calculate('niedersachsen', '2027-05-17', false)['info.today'], true);
    });

    it('recognizes tomorrow on the day with 25 hours', () => {
        // the autumn vacation in Baden-Württemberg starts on Monday after the clocks were changed
        const states = calculate('baden-wuerttemberg', '2026-10-25', true);
        assert.strictEqual(states['info.today'], false);
        assert.strictEqual(states['info.tomorrow'], true);
    });

    it('prefers the longer period if a public holiday and a vacation start on the same day', () => {
        // Good Friday in Saxony, the order of the API answer must not matter
        for (const data of [periods.sachsen, [...periods.sachsen].reverse()]) {
            const states = calculateStates(data, new Date('2027-03-26T00:01:00'), false);
            assert.strictEqual(states['info.today'], true);
            assert.strictEqual(states['info.tomorrow'], true);
            assert.strictEqual(states['info.current.name'], 'Ostern');
            assert.strictEqual(states['info.current.end'], '02.04.2027');
        }
    });

    it('does not show a holiday that starts today as next holiday', () => {
        // Christmas Day is within the vacation
        const states = calculate('baden-wuerttemberg', '2026-12-25', false);
        assert.strictEqual(states['info.next.start'], '26.12.2026');
    });

    it('shows the coming vacation as current one day before it starts', () => {
        assert.strictEqual(calculate('baden-wuerttemberg', '2026-12-21', true)['info.current.name'], 'none');
        assert.strictEqual(calculate('baden-wuerttemberg', '2026-12-22', true)['info.current.name'], 'Weihnachten');
    });

    it('reports missing data', () => {
        assert.strictEqual(calculateStates([], new Date(), true), null);
        const last = calculate('sachsen', '2027-05-18', true);
        assert.strictEqual(last['info.today'], true);
        assert.strictEqual(last['info.next.start'], 'No data available');
    });
});

describe('toIsoDay', () => {
    it('counts calendar days across months and years', () => {
        assert.strictEqual(toIsoDay(new Date(2026, 11, 31, 23, 59)), '2026-12-31');
        assert.strictEqual(toIsoDay(new Date(2026, 11, 31, 23, 59), 1), '2027-01-01');
        assert.strictEqual(toIsoDay(new Date(2028, 1, 28), 1), '2028-02-29');
    });
});
