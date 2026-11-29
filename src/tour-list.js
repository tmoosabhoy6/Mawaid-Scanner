// Tours page "Show" and "Sort by" choices, shared by the Node server and the Worker. They run in SQL before the
// 1,000-row cap, so the rows kept are the ones the page asked for. Finished stays are always listed.
// p is the table prefix ('t.' for tours, 's.' for Safari cards); undated Safari cards always come last.
// id is the tour ID expression, when it is not simply the tour_id column (see tourIdSql in rules.js).
export function listOrder(sort, p, id = `${p}tour_id`) {
  const arrival = sort === 'oldest' ? `${p}arrival` : `${p}arrival DESC`;
  return sort === 'tour' ? `${id} IS NULL,${id},${p}arrival IS NULL,${p}arrival` : `${p}arrival IS NULL,${arrival},${id}`;
}
// The people of tour t who hold a card in use. A guest whose cards were all voided (revoked by hand in the database,
// so their QR codes are refused at the gate) no longer counts, so the tour needs printing again. A stay holding a group
// card in use (cards.party, one card for the whole tour) counts as fully printed, whatever its PAX becomes.
export const ISSUED_SQL = '(SELECT CASE WHEN MAX(c.party)=1 THEN t.pax ELSE COUNT(DISTINCT p.id) END FROM people p CROSS JOIN cards c ON c.person_id=p.id AND c.revoked_at IS NULL WHERE p.tour_id=t.id)';
// 1 when stay t has ever held a group card: it is printed as one card, never person by person.
export const PARTY_SQL = '(SELECT MAX(c.party) FROM people p CROSS JOIN cards c ON c.person_id=p.id WHERE p.tour_id=t.id)';
// People of the given stays (param: JSON array of tour ids) whose cards were all voided, within the stay's current PAX.
// Printing gives each a new card under the same person and card number, so meals already counted stay counted and the
// gate phones mark the old QR codes as replaced when the new card reaches them.
// A voided group card is printed again as a group card.
export const VOIDED_SQL = `SELECT p.id AS person_id,p.tour_id AS tour_key,p.person_no,p.sticker_no,p.sticker_tour,(SELECT MAX(c.party) FROM cards c WHERE c.person_id=p.id) AS party FROM people p JOIN tours t ON t.id=p.tour_id
  WHERE p.tour_id IN (SELECT value FROM json_each(?1)) AND p.person_no<=t.pax
  AND NOT EXISTS(SELECT 1 FROM cards c WHERE c.person_id=p.id AND c.revoked_at IS NULL) ORDER BY p.person_no`;
// A tour is printed once every person has a card; a part-printed tour still needs cards, so it shows as not printed.
export const tourStatus = status => ({ printed: `${ISSUED_SQL}>=t.pax`, unprinted: `${ISSUED_SQL}<t.pax` })[status] || '1=1';
// A Safari card is printed once any sticker job holds it.
const safariPrinted = 'EXISTS(SELECT 1 FROM safari_prints sp JOIN batches b ON b.id=sp.batch_id WHERE sp.safari_id=s.id)';
export const safariStatus = status => ({ printed: safariPrinted, unprinted: `NOT ${safariPrinted}` })[status] || '1=1';
