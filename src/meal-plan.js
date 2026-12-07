// Meal plan from the thaal count.
// The thaal count works out from NKERP flight and transfer times exactly which meals each tour is counted for, and
// publishes it as a read-only JSON feed (format mawaid-meal-plan/1), refreshed after every NKERP sync. For each tour
// it gives periods: every stretch the tour is in the Faiz, from a date and meal (B, L or D) to a date and meal, with the
// PAX of that stretch (a Najaf trip shows as a gap; PAX drops if part of the group leaves early).
//
// The Worker reads the feed every ten minutes and keeps one compact plan per tour ID in the meal_plans table. A card
// whose tour ID has a plan is checked against it at breakfast, lunch and dinner (SCAN_SQL in scan-query.js and
// checkOffline on the gate phones): green only when the date and meal fall inside one of the periods, and only while
// the meals counted for the tour stay within that period's PAX. Outside them the card is red: before the first meal,
// after the last meal, or away (a gap). Tours the feed does not list, and dates outside the feed's from–to window,
// keep the stay-date rules. The feed is only read; nothing is sent to it.
import { validDate, bareTourId } from './rules.js';

export const FEED_FORMAT = 'mawaid-meal-plan/1', FEED_SITE = 'karbala';
// A meal's place in the day. A slot is the date followed by this digit ("2026-11-27" + "2" is lunch on 27 November),
// so slots compare as text in date and meal order. The feed writes meals as B, L and D.
export const MEAL_DIGIT = { breakfast: '1', lunch: '2', dinner: '3' };
const FEED_DIGIT = { B: '1', L: '2', D: '3' };
export const mealSlot = (date, meal) => MEAL_DIGIT[meal] ? `${date}${MEAL_DIGIT[meal]}` : null;
const MAX_TOURS = 5000, MAX_PERIODS = 50, TOUR_ID = /^\d{2}\/\d{1,6}$/;
const feedSlot = point => validDate(point?.date) && FEED_DIGIT[point?.meal] ? `${point.date}${FEED_DIGIT[point.meal]}` : null;

// The feed's plan for each tour, as stored: { f, t, a, z, p } where f and t are the feed's from and to dates (outside
// them the plan does not apply), a and z the first and last meal slots, and p the periods as [from slot, to slot, PAX],
// in order. Returns { plans: Map(tour ID → plan JSON text), from, to, generatedAt, tours, skipped }. Throws when the feed
// itself is not a meal plan, so the last good plan stays in use. A tour with an unreadable period is left out and named
// in skipped; its cards keep the stay-date rules.
export function plansFromFeed(feed) {
  if (!feed || typeof feed !== 'object' || feed.format !== FEED_FORMAT) throw new Error(`The feed is not a ${FEED_FORMAT} meal plan.`);
  if (feed.site !== FEED_SITE) throw new Error(`The feed is for ${String(feed.site).slice(0, 40)}, not Karbala.`);
  if (!validDate(feed.from) || !validDate(feed.to) || feed.from > feed.to) throw new Error('The feed has no valid from and to dates.');
  if (!Array.isArray(feed.tours) || !feed.tours.length || feed.tours.length > MAX_TOURS) throw new Error('The feed lists no tours.');
  const periods = new Map(), skipped = [];
  for (const tour of feed.tours) {
    const id = String(tour?.tour_id ?? '').trim();
    const read = Array.isArray(tour?.periods) && tour.periods.length <= MAX_PERIODS ? tour.periods.map(p => [feedSlot(p?.from), feedSlot(p?.to), p?.pax]) : null;
    if (!TOUR_ID.test(id) || !read?.length || read.some(([a, z, pax]) => !a || !z || a > z || !Number.isInteger(pax) || pax < 1 || pax > 10000)) { skipped.push(id || '(no tour ID)'); continue; }
    // A tour listed twice keeps every period of both entries.
    periods.set(id, [...(periods.get(id) || []), ...read]);
  }
  if (!periods.size) throw new Error('No tour in the feed has a readable period.');
  const plans = new Map();
  for (const [id, list] of periods) {
    list.sort((x, y) => x[0].localeCompare(y[0]) || x[1].localeCompare(y[1]));
    plans.set(id, JSON.stringify({ f: feed.from, t: feed.to, a: list[0][0], z: list.reduce((m, p) => p[1] > m ? p[1] : m, list[0][1]), p: list }));
  }
  return { plans, from: feed.from, to: feed.to, generatedAt: typeof feed.generated_at === 'string' ? feed.generated_at.slice(0, 40) : null, tours: plans.size, skipped };
}

// The stored plans to write and remove so that meal_plans matches the feed. stored: rows { tour_id, plan }.
export function planChanges(stored, plans) {
  const now = new Map(stored.map(r => [r.tour_id, r.plan]));
  return { upserts: [...plans].filter(([id, plan]) => now.get(id) !== plan).map(([id, plan]) => ({ id, plan })),
    removed: [...now.keys()].filter(id => !plans.has(id)) };
}
export const UPSERT_PLANS_SQL = "INSERT INTO meal_plans(tour_id,plan) SELECT json_extract(value,'$.id'),json_extract(value,'$.plan') FROM json_each(?1) WHERE true ON CONFLICT(tour_id) DO UPDATE SET plan=excluded.plan";
export const REMOVE_PLANS_SQL = 'DELETE FROM meal_plans WHERE tour_id IN (SELECT value FROM json_each(?1))';

// What a plan says about a date and meal: null when the plan does not apply (no plan, no meal, or a date outside the
// feed's window), { pax } inside a period, or { reason } outside every period. Mirrors SCAN_SQL; the gate phones carry
// the same function (public/app.js).
export function planCheck(plan, date, meal) {
  const slot = mealSlot(date, meal);
  if (!plan || !slot || date < plan.f || date > plan.t) return null;
  const period = plan.p.find(([a, z]) => a <= slot && slot <= z);
  if (period) return { pax: period[2] };
  return { reason: slot < plan.a ? 'before_first_meal' : slot > plan.z ? 'after_last_meal' : 'away_for_meal' };
}

// SQL pieces for SCAN_SQL. m is the meal plan row joined for the card's tour ID; ?2 is the date and ?5 the meal.
const SLOT = `(?2||CASE ?5 WHEN 'breakfast' THEN '1' WHEN 'lunch' THEN '2' WHEN 'dinner' THEN '3' END)`;
export const PLAN_SQL = {
  // The plan applies to this scan.
  on: `(m.plan IS NOT NULL AND ?5 IS NOT NULL AND ?2>=json_extract(m.plan,'$.f') AND ?2<=json_extract(m.plan,'$.t'))`,
  // The PAX of the period holding this meal, or NULL outside every period.
  pax: `(SELECT json_extract(j.value,'$[2]') FROM json_each(m.plan,'$.p') j WHERE ${SLOT}>=json_extract(j.value,'$[0]') AND ${SLOT}<=json_extract(j.value,'$[1]') LIMIT 1)`,
  outside: `CASE WHEN ${SLOT}<json_extract(m.plan,'$.a') THEN 'before_first_meal' WHEN ${SLOT}>json_extract(m.plan,'$.z') THEN 'after_last_meal' ELSE 'away_for_meal' END`,
  // Meals already counted for this meal under the tour ID (a group card counts several). Every stay under the ID counts,
  // including stays added by hand under it, through the indexes on tour_id, shared_tour_id, people and admissions.
  counted: tid => `(SELECT COALESCE(SUM(COALESCE(a5.guests,1)),0) FROM tours t5 CROSS JOIN people p5 ON p5.tour_id=t5.id
    CROSS JOIN admissions a5 ON a5.person_id=p5.id AND a5.date=?2 AND a5.meal=?5
    WHERE t5.id IN (SELECT id FROM tours WHERE tour_id=${tid} UNION ALL SELECT id FROM tours WHERE shared_tour_id=${tid}))`,
};

// PAX from the thaal count. The Karbala Ziyarat Sheet's PAX can be out of date (live, 4 December 2026: the Sheet had
// 59 for 26/2696 while NKERP and the thaal count had 41, so 59 cards would have printed). The thaal count takes its PAX
// from NKERP, so a Sheet stay whose tour ID has a plan takes the plan's PAX: the largest PAX of the plan's periods that
// fall on the stay's days (a period's PAX drops when part of the group leaves early, and every guest needs a card).
// A stay none of whose days is in the plan keeps the Sheet's PAX. Printed cards are never taken away: the sync and
// storedPaxChanges keep the PAX at or above the people already printed.
// plans: Map(tour ID → stored plan JSON text or object). A Sheet ID written without its year (2696) finds 26/2696.
export function planLookup(plans) {
  const byId = new Map();
  for (const [id, raw] of plans) {
    let plan = raw; if (typeof raw === 'string') { try { plan = JSON.parse(raw); } catch { continue; } }
    if (!Array.isArray(plan?.p)) continue;
    byId.set(id, plan); const bare = bareTourId(id); if (!byId.has(bare)) byId.set(bare, plan);
  }
  return id => byId.get(id) || (String(id).includes('/') ? null : byId.get(bareTourId(id))) || null;
}
export function planPax(plan, arrival, departure) {
  if (!plan || !validDate(arrival) || !validDate(departure)) return null;
  const a = `${arrival}1`, z = `${departure}3`, paxes = plan.p.filter(([from, to]) => from <= z && to >= a).map(p => p[2]);
  return paxes.length ? Math.max(...paxes) : null;
}
// Dates from the thaal count. For a tour in the feed the thaal count is the one source: the Sheet's dates can be a day
// out either way (live, 7 December 2026: the Sheet ended 26/3824 Al Anwar on 8 December while the thaal count, from
// NKERP, had its last meal at lunch on 9 December; 60 other stays ran a day past the plan's last meal). So a Sheet stay
// whose tour ID has a plan arrives on the day of the first meal and departs on the day of the last meal of the plan's
// periods that fall on its days. At the edges of the feed's window the plan cannot know when the tour came or goes, so
// there the Sheet's date stands if it is further out. A plan none of whose periods fall on the stay's days (another
// visit of the tour) leaves the stay as it is. Returns { arrival, departure } or null.
export function planDates(plan, arrival, departure) {
  if (!plan || !validDate(arrival) || !validDate(departure)) return null;
  const periods = plan.p.filter(([from, to]) => from <= `${departure}3` && to >= `${arrival}1`);
  if (!periods.length) return null;
  const first = periods[0][0], last = periods.reduce((m, p) => p[1] > m ? p[1] : m, periods[0][1]);
  return { arrival: first <= `${plan.f}1` ? (arrival < plan.f ? arrival : plan.f) : first.slice(0, 10),
    departure: last >= `${plan.t}3` ? (departure > plan.t ? departure : plan.t) : last.slice(0, 10) };
}
// The plan's dates for one of several stays, never running into another stay of the same tour ID (a second visit
// after Najaf): at the latest the day before the next stay arrives, at the earliest the day after the last one leaves.
const shiftDay = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
function stayDates(plan, stay, stays) {
  const dates = planDates(plan, stay.arrival, stay.departure);
  if (!dates) return null;
  for (const o of stays) {
    if (o === stay || o.tour_id !== stay.tour_id) continue;
    if (o.arrival > stay.arrival && dates.departure >= o.arrival) dates.departure = shiftDay(o.arrival, -1);
    if (o.arrival < stay.arrival && dates.arrival <= o.departure) dates.arrival = shiftDay(o.departure, 1);
  }
  return dates.arrival <= dates.departure ? dates : null;
}
// The Sheet's stays with the thaal count's PAX and dates. A changed stay keeps the Sheet's own PAX in sheet_pax. A stay
// whose dates come from the plan carries the Sheet's own dates in sheet_dates (the sync then takes the plan's dates
// even for printed stays, instead of only widening them), and the Sheet's arrival in sheet_arrival, which keeps the
// stay's source key.
export function mealPlanStays(tours, plans) {
  const find = planLookup(plans);
  return tours.map(tour => {
    const plan = find(tour.tour_id), pax = planPax(plan, tour.arrival, tour.departure), dates = stayDates(plan, tour, tours);
    let out = tour;
    if (pax && pax !== tour.pax) out = { ...out, pax, sheet_pax: tour.pax };
    if (dates) out = { ...out, ...dates, sheet_dates: [tour.arrival, tour.departure], ...(dates.arrival !== tour.arrival ? { sheet_arrival: tour.sheet_arrival || tour.arrival } : {}) };
    return out;
  });
}
// The line Settings shows for a stay whose PAX comes from the thaal count.
export const planPaxNote = t => `${t.tour_id} ${t.office} (${t.arrival}): ${t.pax} PAX from the thaal count; the Sheet has ${t.sheet_pax}`;
// Whether, and the line Settings shows when, a stay's dates differ from the Sheet's.
export const planDatesMoved = t => !!t.sheet_dates && (t.sheet_dates[0] !== t.arrival || t.sheet_dates[1] !== t.departure);
export const planDatesNote = t => `${t.tour_id} ${t.office}: ${t.arrival} to ${t.departure} by the thaal count; the Sheet has ${t.sheet_dates[0]} to ${t.sheet_dates[1]}`;
// Stored Sheet stays whose dates should change now, after a meal plan read, without waiting for the Sheet's next sync.
// rows: id, tour_id, arrival, departure. The update in the Worker also checks every other stay of the tour ID, as the
// overlap trigger does.
export function storedDateChanges(rows, plans) {
  const find = planLookup(plans);
  return rows.map(r => {
    const dates = stayDates(find(r.tour_id), r, rows);
    return dates && (dates.arrival !== r.arrival || dates.departure !== r.departure) ? { id: r.id, tour_id: r.tour_id, from: [r.arrival, r.departure], to: [dates.arrival, dates.departure] } : null;
  }).filter(Boolean);
}
// Stored Sheet stays whose PAX should change now, after a meal plan read, without waiting for the Sheet's next sync.
// rows: id, tour_id, arrival, departure, pax, issued (people printed). Never below the people printed.
export function storedPaxChanges(rows, plans) {
  const find = planLookup(plans);
  return rows.map(r => {
    const pax = planPax(find(r.tour_id), r.arrival, r.departure);
    return pax ? { id: r.id, tour_id: r.tour_id, from: r.pax, to: Math.max(pax, r.issued || 0) } : null;
  }).filter(c => c && c.to !== c.from);
}

// Reads the feed. A Google Apps Script web app answers with a redirect to the JSON, which fetch follows.
export async function readFeed(url, fetcher = fetch, timeoutMs = 25000) {
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetcher(url, { headers: { Accept: 'application/json' }, redirect: 'follow', signal: controller.signal });
    if (!response.ok) throw new Error(`The meal plan feed answered HTTP ${response.status}.`);
    try { return await response.json(); } catch { throw new Error('The meal plan feed did not answer with JSON.'); }
  } catch (error) {
    throw error.name === 'AbortError' ? new Error('The meal plan feed did not answer in time.') : error;
  } finally { clearTimeout(timer); }
}
// The feed link is kept in Settings. Only an https link is accepted.
export function validFeedUrl(value) {
  if (typeof value !== 'string' || value.length > 600) return false;
  try { const url = new URL(value.trim()); return url.protocol === 'https:' && !url.username && !url.password; } catch { return false; }
}
