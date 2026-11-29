-- Meal plan from the thaal count (src/meal-plan.js): for each tour ID, the stretches of meals it is counted for in the
-- Faiz, with the PAX of each stretch. The Worker reads the feed every 10 minutes and keeps one row per tour ID here.
-- A card of a tour listed here is green for breakfast, lunch and dinner only inside one of those stretches, and the
-- stretch's PAX caps the meals counted for the tour. Tours not listed keep the stay-date rules.
CREATE TABLE meal_plans(tour_id TEXT PRIMARY KEY,plan TEXT NOT NULL);
-- The PAX cap counts the meals of every stay under the tour ID, including stays added under it by hand.
CREATE INDEX tours_shared_id ON tours(shared_tour_id) WHERE shared_tour_id IS NOT NULL;
-- Group cards: KUN HR and Amatullah Aai tours get one sticker for the whole tour (see GROUP_OFFICES in src/rules.js).
-- The card belongs to the stay's person 1; party=1 marks it. Scanning it counts the meal for every guest of the tour.
ALTER TABLE cards ADD COLUMN party INTEGER;
-- How many meals a scan, and the meal it recorded, counted: a group card counts the tour's PAX. NULL means one.
ALTER TABLE scan_logs ADD COLUMN guests INTEGER;
ALTER TABLE admissions ADD COLUMN guests INTEGER;
-- The admission and the daily counters carry the number of meals counted. Otherwise as in migration 0009 and 0004.
DROP TRIGGER IF EXISTS admit_logged_scan;
CREATE TRIGGER admit_logged_scan AFTER INSERT ON scan_logs WHEN NEW.reason='admitted' AND NEW.meal IS NOT NULL BEGIN
 UPDATE admissions SET (person_id,card_id)=(SELECT p2.id,c2.id FROM people p2 CROSS JOIN tours t2 ON t2.id=p2.tour_id
   CROSS JOIN cards c2 ON c2.person_id=p2.id AND c2.revoked_at IS NULL
   WHERE p2.sticker_tour=(SELECT sticker_tour FROM people WHERE id=NEW.person_id) AND t2.active=1 AND t2.arrival<=NEW.date AND t2.departure>=NEW.date
    AND p2.person_no<=t2.pax AND NOT EXISTS(SELECT 1 FROM admissions a2 WHERE a2.person_id=p2.id AND a2.date=NEW.date AND a2.meal=NEW.meal)
   ORDER BY p2.sticker_no DESC LIMIT 1)
  WHERE person_id=NEW.person_id AND date=NEW.date AND meal=NEW.meal AND by_tour=1;
 INSERT INTO admissions(person_id,date,meal,card_id,scanned_at,by_tour,guests) VALUES(NEW.person_id,NEW.date,NEW.meal,NEW.card_id,NEW.scanned_at,COALESCE(NEW.by_tour,0),NEW.guests);
END;
DROP TRIGGER IF EXISTS count_admitted_scan;
CREATE TRIGGER count_admitted_scan AFTER INSERT ON scan_logs WHEN NEW.reason='admitted' BEGIN
 INSERT INTO daily_scan_counts(date,breakfast,lunch,dinner,other)
 VALUES(NEW.date,COALESCE(NEW.meal='breakfast',0)*COALESCE(NEW.guests,1),COALESCE(NEW.meal='lunch',0)*COALESCE(NEW.guests,1),COALESCE(NEW.meal='dinner',0)*COALESCE(NEW.guests,1),(NEW.meal IS NULL OR NEW.meal NOT IN ('breakfast','lunch','dinner'))*COALESCE(NEW.guests,1))
 ON CONFLICT(date) DO UPDATE SET breakfast=breakfast+excluded.breakfast,lunch=lunch+excluded.lunch,dinner=dinner+excluded.dinner,other=other+excluded.other;
END;
DROP TRIGGER IF EXISTS uncount_admitted_scan;
CREATE TRIGGER uncount_admitted_scan AFTER DELETE ON scan_logs WHEN OLD.reason='admitted' BEGIN
 UPDATE daily_scan_counts SET breakfast=breakfast-COALESCE(OLD.meal='breakfast',0)*COALESCE(OLD.guests,1),lunch=lunch-COALESCE(OLD.meal='lunch',0)*COALESCE(OLD.guests,1),dinner=dinner-COALESCE(OLD.meal='dinner',0)*COALESCE(OLD.guests,1),other=other-(OLD.meal IS NULL OR OLD.meal NOT IN ('breakfast','lunch','dinner'))*COALESCE(OLD.guests,1) WHERE date=OLD.date;
END;
