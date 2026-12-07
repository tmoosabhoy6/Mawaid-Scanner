import test from 'node:test';
import assert from 'node:assert/strict';
import { plansFromFeed, planCheck, planChanges, mealSlot, validFeedUrl, readFeed, planPax, mealPlanStays, storedPaxChanges, planPaxNote, planDates, planDatesNote, planDatesMoved, storedDateChanges } from '../src/meal-plan.js';
import { isGroupOffice } from '../src/rules.js';
import { fixture, tour, issue, scan } from './helpers.js';

// The feed's shape as published (format mawaid-meal-plan/1), with synthetic tours.
const feed = (tours, extra = {}) => ({ site: 'karbala', generated_at: '2026-11-29T12:55:18+03:00', from: '2026-11-27', to: '2026-12-29', format: 'mawaid-meal-plan/1',
  meals: { B: 'Breakfast', L: 'Lunch', D: 'Dinner' }, timezone: 'Asia/Baghdad', meal_times: { '2026-11-27': { B: ['07:00', '09:00'] } }, tours, ...extra });
const point = (date, meal) => ({ date, meal });
const tourOf = (tour_id, periods) => ({ tour_id, nkerp: 'NKERP/TOUR/2026/1', office: 'Test office', pax: periods[0][2], here_before: false,
  first_meal: periods[0][0], last_meal: periods.at(-1)[1], periods: periods.map(([from, to, pax]) => ({ from, to, pax })) });

test('meal plan: the feed becomes one compact plan per tour ID, in meal order', () => {
  const read = plansFromFeed(feed([
    // Periods out of order, a Najaf gap on 2 December, and PAX dropping when part of the group leaves early.
    tourOf('26/3298', [[point('2026-12-03', 'B'), point('2026-12-05', 'L'), 30], [point('2026-11-30', 'D'), point('2026-12-01', 'D'), 34]]),
    tourOf('26/2213', [[point('2026-11-27', 'B'), point('2026-11-28', 'D'), 49]]),
    // Unreadable entries are left out and named; the rest is used.
    tourOf('26/7777', [[point('2026-12-02', 'X'), point('2026-12-03', 'D'), 5]]),
    tourOf('Office name', [[point('2026-12-02', 'B'), point('2026-12-03', 'D'), 5]]),
    tourOf('26/8888', [[point('2026-12-04', 'B'), point('2026-12-03', 'D'), 5]]),
    tourOf('26/9999', [[point('2026-12-02', 'B'), point('2026-12-03', 'D'), 0]]),
  ]));
  assert.deepEqual([read.from, read.to, read.tours, read.generatedAt, read.skipped], ['2026-11-27', '2026-12-29', 2, '2026-11-29T12:55:18+03:00', ['26/7777', 'Office name', '26/8888', '26/9999']]);
  assert.deepEqual(JSON.parse(read.plans.get('26/3298')), { f: '2026-11-27', t: '2026-12-29', a: '2026-11-303', z: '2026-12-052',
    p: [['2026-11-303', '2026-12-013', 34], ['2026-12-031', '2026-12-052', 30]] });
  const plan = JSON.parse(read.plans.get('26/3298'));
  const check = (date, meal) => planCheck(plan, date, meal);
  assert.deepEqual([check('2026-11-30', 'lunch'), check('2026-11-30', 'dinner'), check('2026-12-01', 'breakfast'), check('2026-12-02', 'lunch'),
    check('2026-12-03', 'breakfast'), check('2026-12-05', 'lunch'), check('2026-12-05', 'dinner')],
  [{ reason: 'before_first_meal' }, { pax: 34 }, { pax: 34 }, { reason: 'away_for_meal' }, { pax: 30 }, { pax: 30 }, { reason: 'after_last_meal' }]);
  // Outside the feed's window, or with no meal, the plan does not apply and the stay dates decide.
  assert.deepEqual([check('2026-12-30', 'lunch'), check('2026-11-26', 'lunch'), check('2026-12-03', null), planCheck(null, '2026-12-03', 'lunch')], [null, null, null, null]);
  assert.deepEqual([mealSlot('2026-12-03', 'breakfast'), mealSlot('2026-12-03', 'lunch'), mealSlot('2026-12-03', 'dinner')], ['2026-12-031', '2026-12-032', '2026-12-033']);
});

// Live, 4 December 2026: the Sheet had 59 PAX for 26/2696 (FH Mumbai) while NKERP and the thaal count had 41.
test('meal plan: a Sheet stay takes its PAX from the thaal count, the largest on its days; other stays keep the Sheet', () => {
  const { plans } = plansFromFeed(feed([
    tourOf('26/2696', [[point('2026-12-05', 'L'), point('2026-12-10', 'B'), 41]]),
    tourOf('26/7001', [[point('2026-12-01', 'L'), point('2026-12-02', 'D'), 12], [point('2026-12-04', 'B'), point('2026-12-05', 'L'), 9]]),
    tourOf('26/7002', [[point('2026-12-20', 'B'), point('2026-12-22', 'D'), 3]]),
    tourOf('26/7003', [[point('2026-12-05', 'L'), point('2026-12-08', 'D'), 6]]),
  ]));
  const plan = id => JSON.parse(plans.get(id));
  assert.equal(planPax(plan('26/2696'), '2026-12-05', '2026-12-10'), 41);
  // A Najaf trip between two periods: the larger PAX, so every guest of the stay has a card.
  assert.equal(planPax(plan('26/7001'), '2026-12-01', '2026-12-05'), 12);
  assert.equal(planPax(plan('26/7001'), '2026-12-04', '2026-12-05'), 9);
  // A plan for another visit of the same tour ID gives no PAX.
  assert.equal(planPax(plan('26/7002'), '2026-12-01', '2026-12-05'), null);
  assert.equal(planPax(null, '2026-12-01', '2026-12-05'), null);
  const sheet = [
    { tour_id: '26/2696', office: 'FH Mumbai', arrival: '2026-12-05', departure: '2026-12-10', pax: 59 },
    { tour_id: '26/7002', office: 'Other visit', arrival: '2026-12-01', departure: '2026-12-05', pax: 5 },
    { tour_id: '26/8000', office: 'Not in feed', arrival: '2026-12-05', departure: '2026-12-10', pax: 7 },
    // The plan can raise the PAX too, and an ID written without its year finds its plan.
    { tour_id: '7003', office: 'No year', arrival: '2026-12-05', departure: '2026-12-08', pax: 4 },
  ];
  const out = mealPlanStays(sheet, plans);
  assert.deepEqual(out.map(t => [t.pax, t.sheet_pax, t.departure]), [[41, 59, '2026-12-10'], [5, undefined, '2026-12-05'], [7, undefined, '2026-12-10'], [6, 4, '2026-12-08']]);
  assert.equal(out[1], sheet[1]);
  assert.equal(planPaxNote(out[0]), '26/2696 FH Mumbai (2026-12-05): 41 PAX from the thaal count; the Sheet has 59');
  // Stored stays change at once after a read, never below the people printed.
  assert.deepEqual(storedPaxChanges([
    { id: 'a', tour_id: '26/2696', arrival: '2026-12-05', departure: '2026-12-10', pax: 59, issued: 0 },
    { id: 'b', tour_id: '26/7001', arrival: '2026-12-04', departure: '2026-12-05', pax: 15, issued: 15 },
    { id: 'c', tour_id: '26/7001', arrival: '2026-12-04', departure: '2026-12-05', pax: 15, issued: 11 },
    { id: 'd', tour_id: '26/8000', arrival: '2026-12-05', departure: '2026-12-10', pax: 7, issued: 0 },
    { id: 'e', tour_id: '26/2696', arrival: '2026-12-05', departure: '2026-12-10', pax: 41, issued: 0 },
  ], plans), [{ id: 'a', tour_id: '26/2696', from: 59, to: 41 }, { id: 'c', tour_id: '26/7001', from: 15, to: 11 }]);
});

// Live, 7 December 2026: the Sheet ended 26/3824 (Al Anwar) on 8 December; the thaal count had its last meal at lunch
// on 9 December. 60 other stays ran a day past the plan's last meal.
test('meal plan: a Sheet stay runs from the plan\'s first to its last meal day, inside the feed\'s window', () => {
  const { plans } = plansFromFeed(feed([
    tourOf('26/3824', [[point('2026-12-05', 'B'), point('2026-12-09', 'L'), 2]]),
    tourOf('26/7004', [[point('2026-12-06', 'L'), point('2026-12-10', 'D'), 4]]),
    tourOf('26/7005', [[point('2026-12-27', 'B'), point('2026-12-29', 'D'), 4]]),
    // Two visits with a Najaf gap.
    tourOf('26/7001', [[point('2026-12-11', 'L'), point('2026-12-13', 'D'), 12], [point('2026-12-18', 'B'), point('2026-12-20', 'L'), 9]]),
    // One period over two Sheet stays of the same tour.
    tourOf('26/7006', [[point('2026-12-11', 'L'), point('2026-12-16', 'D'), 3]]),
  ], { from: '2026-12-05' }));
  const plan = id => JSON.parse(plans.get(id));
  // Arrived before the feed's window: the Sheet's arrival stands; the plan gives the departure, later than the Sheet's.
  assert.deepEqual(planDates(plan('26/3824'), '2026-12-02', '2026-12-08'), { arrival: '2026-12-02', departure: '2026-12-09' });
  // Both dates from the plan, earlier departure and later arrival included.
  assert.deepEqual(planDates(plan('26/7004'), '2026-12-05', '2026-12-11'), { arrival: '2026-12-06', departure: '2026-12-10' });
  // Still here at the window's end: the Sheet's later departure stands.
  assert.deepEqual(planDates(plan('26/7005'), '2026-12-27', '2026-12-31'), { arrival: '2026-12-27', departure: '2026-12-31' });
  // Only the periods on the stay's days count; a plan for another visit leaves the stay as it is.
  assert.deepEqual(planDates(plan('26/7001'), '2026-12-11', '2026-12-14'), { arrival: '2026-12-11', departure: '2026-12-13' });
  assert.equal(planDates(plan('26/7001'), '2026-12-01', '2026-12-05'), null);
  assert.equal(planDates(null, '2026-12-02', '2026-12-08'), null);
  const sheet = [
    { tour_id: '26/3824', office: 'Al Anwar', arrival: '2026-12-02', departure: '2026-12-08', pax: 2 },
    { tour_id: '26/7004', office: 'Day out', arrival: '2026-12-05', departure: '2026-12-11', pax: 4 },
    { tour_id: '26/7001', office: 'Two visits', arrival: '2026-12-11', departure: '2026-12-14', pax: 12 },
    { tour_id: '26/7001', office: 'Two visits', arrival: '2026-12-18', departure: '2026-12-21', pax: 9 },
    // Neither stay of 26/7006 runs into the other.
    { tour_id: '26/7006', office: 'Split', arrival: '2026-12-11', departure: '2026-12-13', pax: 3 },
    { tour_id: '26/7006', office: 'Split', arrival: '2026-12-14', departure: '2026-12-17', pax: 3 },
    { tour_id: '26/8000', office: 'Not in feed', arrival: '2026-12-05', departure: '2026-12-10', pax: 7 },
  ];
  const out = mealPlanStays(sheet, plans);
  assert.deepEqual(out.map(t => `${t.arrival} ${t.departure}`), ['2026-12-02 2026-12-09', '2026-12-06 2026-12-10', '2026-12-11 2026-12-13', '2026-12-18 2026-12-20',
    '2026-12-11 2026-12-13', '2026-12-14 2026-12-16', '2026-12-05 2026-12-10']);
  assert.deepEqual(out.map(planDatesMoved), [true, true, true, true, false, true, false]);
  // A moved arrival keeps the Sheet's arrival for the stay's source key.
  assert.deepEqual([out[0].sheet_arrival, out[1].sheet_arrival], [undefined, '2026-12-05']);
  assert.equal(planDatesNote(out[1]), '26/7004 Day out: 2026-12-06 to 2026-12-10 by the thaal count; the Sheet has 2026-12-05 to 2026-12-11');
  assert.deepEqual(storedDateChanges(sheet.slice(0, 2).map((t, i) => ({ id: String(i), ...t })), plans),
    [{ id: '0', tour_id: '26/3824', from: ['2026-12-02', '2026-12-08'], to: ['2026-12-02', '2026-12-09'] }, { id: '1', tour_id: '26/7004', from: ['2026-12-05', '2026-12-11'], to: ['2026-12-06', '2026-12-10'] }]);
});

test('meal plan: a feed that is not a meal plan is refused, so the last good plan stays', () => {
  for (const [bad, message] of [[{}, /not a mawaid-meal-plan\/1/], [feed([], { site: 'najaf' }), /for najaf/], [feed([], { from: '2026-13-01' }), /from and to/],
    [feed([]), /lists no tours/], [feed([tourOf('26/1', [[point('2026-12-01', 'Z'), point('2026-12-01', 'D'), 1]])]), /No tour/]]) assert.throws(() => plansFromFeed(bad), message);
});

test('meal plan: only changed plans are written, and tours that left the feed are removed', () => {
  const plans = new Map([['26/1', 'a'], ['26/2', 'b2'], ['26/4', 'd']]);
  assert.deepEqual(planChanges([{ tour_id: '26/1', plan: 'a' }, { tour_id: '26/2', plan: 'b' }, { tour_id: '26/3', plan: 'c' }], plans),
    { upserts: [{ id: '26/2', plan: 'b2' }, { id: '26/4', plan: 'd' }], removed: ['26/3'] });
  assert.equal(validFeedUrl('https://script.google.com/macros/s/x/exec?feed=a&site=karbala'), true);
  assert.deepEqual(['http://example.com/feed', 'https://user:pw@example.com/', 'not a link', 42].map(validFeedUrl), [false, false, false, false]);
});

test('meal plan: the feed is read with redirects followed, and a failure says why', async () => {
  let asked;
  assert.deepEqual(await readFeed('https://feed.example/exec', async (url, options) => { asked = [url, options.redirect]; return Response.json({ ok: 1 }); }), { ok: 1 });
  assert.deepEqual(asked, ['https://feed.example/exec', 'follow']);
  await assert.rejects(readFeed('https://feed.example/exec', async () => new Response('no', { status: 500 })), /HTTP 500/);
  await assert.rejects(readFeed('https://feed.example/exec', async () => new Response('<html>')), /did not answer with JSON/);
});

test('group cards: KUN HR offices only, whatever the spacing or case', () => {
  assert.deepEqual(['KUN HR', 'kun  hr', 'KUN HR Najaf', 'Amatullah Aai', 'Amatullah Aai Saheba Trust', 'HR', 'FH Mumbai', null].map(isGroupOffice), [true, true, true, false, false, false, false, false]);
});

test('group cards on the Node server: one card for the tour, and one scan counts every guest', async () => {
  const f = await fixture(); try {
    const t = await tour(f, 4, { tour_id: '26/4100', office: 'KUN HR' }), { batch, cards } = await issue(f, t.id);
    assert.deepEqual([batch.count, batch.remaining, cards.length, cards[0].party, cards[0].person_no], [1, 0, 1, 1, 1]);
    const listed = (await f.admin.get('/api/tours').expect(200)).body.find(r => r.id === t.id);
    assert.deepEqual([listed.group_card, listed.issued, listed.pax], [1, 4, 4]);
    await f.admin.post('/api/labels').send({ tourIds: [t.id], requestKey: 'k'.repeat(20) }).expect(400);
    f.setTime('2026-10-21T10:00:00Z');
    const first = (await scan(f, cards[0].token)).body;
    assert.deepEqual([first.reason, first.status, first.guests, first.message], ['admitted', 'green', 4, 'Welcome — group card: 4 meals counted for the tour']);
    assert.equal((await scan(f, cards[0].token)).body.reason, 'already_scanned');
    assert.equal((await f.admin.get('/api/summary?date=2026-10-21').expect(200)).body.lunch, 4);
    assert.equal((await f.admin.get('/api/summary/tours?date=2026-10-21').expect(200)).body.find(r => r.id === t.id).lunch, 4);
    // Breakfast stays open to all for a tour with no meal plan, and a group card counts the tour there too.
    f.setTime('2026-10-22T04:00:00Z');assert.deepEqual([(await scan(f, cards[0].token)).body.guests], [4]);
    assert.equal((await f.admin.get('/api/summary?date=2026-10-22').expect(200)).body.breakfast, 4);
  } finally { f.close(); }
});

test('meal plan: dates from the plan replace a printed stay\'s dates, unless they would overlap another stored stay', async () => {
  const { planSync } = await import('../src/sync-plan.js');
  // Printed stays: the plan's dates are taken as they are, not only widened.
  const printed = [{ id: 's', tour_id: '26/7004', arrival: '2026-12-05', departure: '2026-12-11', office: 'Day out', pax: 4, source: 'sheets', source_key: 'k|t|26/7004|2026-12-05', active: 1, issued: 4 }];
  const moved = { id: 'n', tour_id: '26/7004', office: 'Day out', arrival: '2026-12-06', departure: '2026-12-10', sheet_dates: ['2026-12-05', '2026-12-11'], sheet_arrival: '2026-12-05', pax: 4, source_key: 'k|t|26/7004|2026-12-05' };
  const shrink = planSync(printed, [moved], '2026-12-05');
  assert.deepEqual([shrink.steps[0].update, shrink.steps[0].tour.arrival, shrink.steps[0].tour.departure, shrink.notes], ['s', '2026-12-06', '2026-12-10', []]);
  // A stay of the same tour ID added by hand from 9 December; the thaal count runs the Sheet stay to 9 December.
  const stored = [{ id: 'hand', tour_id: '26/3824', arrival: '2026-12-09', departure: '2026-12-10', office: 'Al Anwar', pax: 2, source: 'manual', source_key: null, active: 1, issued: 2 }];
  const tour = { id: 'new', tour_id: '26/3824', office: 'Al Anwar', arrival: '2026-12-02', departure: '2026-12-09', sheet_dates: ['2026-12-02', '2026-12-08'], pax: 2, source_key: 'k|t|26/3824|2026-12-02' };
  const plan = planSync(stored, [tour], '2026-12-07');
  assert.deepEqual(plan.skipped, []);
  assert.equal(plan.steps[0].insert.departure, '2026-12-08');
  assert.ok(plan.sheetDates.has(tour.source_key));
});
