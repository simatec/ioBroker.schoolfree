'use strict';

/**
 * Returns the local calendar day as YYYY-MM-DD.
 * The offset is counted in calendar days, because a day has 23 or 25 hours when the clocks change.
 *
 * @param {Date} date point in time
 * @param {number} [offsetDays] calendar days to add
 * @returns {string} calendar day
 */
function toIsoDay(date, offsetDays = 0) {
    const day = new Date(date.getFullYear(), date.getMonth(), date.getDate() + offsetDays);
    const month = `0${day.getMonth() + 1}`.slice(-2);
    const dayOfMonth = `0${day.getDate()}`.slice(-2);
    return `${day.getFullYear()}-${month}-${dayOfMonth}`;
}

/**
 * Converts YYYY-MM-DD to DD.MM.YYYY
 *
 * @param {string} isoDay calendar day as YYYY-MM-DD
 * @returns {string} calendar day as DD.MM.YYYY
 */
function toGermanDay(isoDay) {
    return isoDay.split('-').reverse().join('.');
}

/**
 * Calculates the values of all info states
 *
 * @param {Array<{name: string, starts_on: string, ends_on: string, is_school_vacation: boolean}>} periods "periods" list of the API in any order
 * @param {Date} now current time
 * @param {boolean} [ignorePublicHoliday] true to use school vacations only
 * @returns {Record<string, string|boolean>|null} values by state id, or null if there is no current or future period
 */
function calculateStates(periods, now, ignorePublicHoliday) {
    const today = toIsoDay(now);
    const tomorrow = toIsoDay(now, 1);

    const relevant = periods
        .filter(p => p.ends_on >= today && (!ignorePublicHoliday || p.is_school_vacation))
        // if two periods start on the same day, the longer one comes first
        .sort((a, b) => a.starts_on.localeCompare(b.starts_on) || b.ends_on.localeCompare(a.ends_on));

    if (!relevant.length) {
        return null;
    }

    const isFree = day => relevant.some(p => p.starts_on <= day && p.ends_on >= day);
    // the current holiday is already shown on the day before it starts
    const current = relevant[0].starts_on <= tomorrow ? relevant[0] : undefined;
    const next = relevant.find(p => p.starts_on > today);

    return {
        'info.today': isFree(today),
        'info.tomorrow': isFree(tomorrow),
        'info.current.start': current ? toGermanDay(current.starts_on) : 'none',
        'info.current.end': current ? toGermanDay(current.ends_on) : 'none',
        'info.current.name': current ? current.name || '' : 'none',
        'info.next.start': next ? toGermanDay(next.starts_on) : 'No data available',
        'info.next.end': next ? toGermanDay(next.ends_on) : 'No data available',
        'info.next.name': next ? next.name || '' : 'No data available',
    };
}

module.exports = { calculateStates, toIsoDay };
