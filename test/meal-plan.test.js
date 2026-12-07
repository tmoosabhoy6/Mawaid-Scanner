import test from 'node:test';
import assert from 'node:assert/strict';
import { plansFromFeed, planCheck, planChanges, mealSlot, validFeedUrl, readFeed, planPax, mealPlanStays, storedPaxChanges, planPaxNote, planDeparture, planDepartureNote, storedDepartureChanges } from '../src/meal-plan.js';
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
// on 9 December.
test('meal plan: a stay departs on the plan\'s last meal day when that is later, never earlier, never into the next stay', () => {
  const { plans } = plansFromFeed(feed([
    tourOf('26/3824', [[point('2026-12-05', 'B'), point('2026-12-09', 'L'), 2]]),
    tourOf('26/7001', [[point('2026-12-01', 'L'), point('2026-12-03', 'D'), 12], [point('2026-12-06', 'B'), point('2026-12-09', 'L'), 9]]),
    tourOf('26/7004', [[point('2026-12-01', 'L'), point('2026-12-04', 'B'), 4]]),
  ]));
  const plan = id => JSON.parse(plans.get(id));
  assert.equal(planDeparture(plan('26/3824'), '2026-12-02', '2026-12-08'), '2026-12-09');
  // A plan that ends earlier leaves the Sheet's departure.
  assert.equal(planDeparture(plan('26/7004'), '2026-12-01', '2026-12-06'), null);
  assert.equal(planDeparture(plan('26/3824'), '2026-12-02', '2026-12-09'), null);
  assert.equal(planDeparture(null, '2026-12-02', '2026-12-08'), null);
  // A period after a Najaf gap does not stretch the first visit's stay; only periods on the stay's days count.
  assert.equal(planDeparture(plan('26/7001'), '2026-12-01', '2026-12-02'), '2026-12-03');
  const sheet = [
    { tour_id: '26/3824', office: 'Al Anwar', arrival: '2026-12-02', departure: '2026-12-08', pax: 2 },
    // The second visit's period reaches the first visit's last day: the first stay ends the day before the second.
    { tour_id: '26/7001', office: 'Two visits', arrival: '2026-12-01', departure: '2026-12-06', pax: 12 },
    { tour_id: '26/7001', office: 'Two visits', arrival: '2026-12-08', departure: '2026-12-08', pax: 9 },
    { tour_id: '26/7004', office: 'Ends early', arrival: '2026-12-01', departure: '2026-12-06', pax: 4 },
  ];
  const out = mealPlanStays(sheet, plans);
  assert.deepEqual(out.map(t => [t.departure, t.sheet_departure]), [['2026-12-09', '2026-12-08'], ['2026-12-07', '2026-12-06'], ['2026-12-09', '2026-12-08'], ['2026-12-06', undefined]]);
  assert.equal(planDepartureNote(out[0]), '26/3824 Al Anwar (2026-12-02): departs 2026-12-09 by the thaal count; the Sheet has 2026-12-08');
  assert.deepEqual(storedDepartureChanges(sheet.map((t, i) => ({ id: String(i), ...t })), plans),
    [{ id: '0', tour_id: '26/3824', from: '2026-12-08', to: '2026-12-09' }, { id: '1', tour_id: '26/7001', from: '2026-12-06', to: '2026-12-07' }, { id: '2', tour_id: '26/7001', from: '2026-12-08', to: '2026-12-09' }]);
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

test('meal plan: a later departure that would overlap another stored stay of the tour ID keeps the Sheet\'s departure', async () => {
  const { planSync } = await import('../src/sync-plan.js');
  // A stay of the same tour ID added by hand from 9 December; the thaal count runs the Sheet stay to 9 December.
  const stored = [{ id: 'hand', tour_id: '26/3824', arrival: '2026-12-09', departure: '2026-12-10', office: 'Al Anwar', pax: 2, source: 'manual', source_key: null, active: 1, issued: 2 }];
  const tour = { id: 'new', tour_id: '26/3824', office: 'Al Anwar', arrival: '2026-12-02', departure: '2026-12-09', sheet_departure: '2026-12-08', pax: 2, source_key: 'k|t|26/3824|2026-12-02' };
  const plan = planSync(stored, [tour], '2026-12-07');
  assert.deepEqual(plan.skipped, []);
  assert.equal(plan.steps[0].insert.departure, '2026-12-08');
  assert.ok(plan.sheetDeparture.has(tour.source_key));
});
