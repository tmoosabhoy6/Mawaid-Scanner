import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { fixture,tour,issue,scan,config,replaceCard } from './helpers.js';
import { writeFileSync,mkdirSync,readFileSync } from 'node:fs';
import vm from 'node:vm';
import { makeSafariLabels } from '../src/labels.js';

test('50 unique cards; one admission per meal across concurrent scans',async()=>{
 const f=await fixture();try{
 const t=await tour(f,50),{batch,cards}=await issue(f,t.id);
 assert.equal(cards.length,50);assert.equal(new Set(cards.map(c=>c.token)).size,50);
 assert.ok(cards.every(c=>/^[\w-]{43}$/.test(c.token)));
 // Breakfast lets every scan in, but counts the person once.
 const results=await Promise.all(Array.from({length:30},()=>scan(f,cards[0].token)));
 assert.ok(results.every(r=>r.body.status==='green'&&r.body.meal==='breakfast'));
 assert.equal(results.filter(r=>r.body.reason==='admitted').length,1);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM scan_logs').get().n,30);assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM admissions').get().n,1);
 f.setTime('2026-10-21T09:30:00Z');const lunch=await Promise.all(Array.from({length:30},()=>scan(f,cards[0].token)));
 assert.equal(lunch.filter(r=>r.body.status==='green').length,1);assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM admissions').get().n,2);
 f.setTime('2026-10-21T16:30:00Z');assert.equal((await scan(f,cards[0].token)).body.status,'green');
 f.setTime('2026-10-22T04:00:00Z');assert.equal((await scan(f,cards[0].token)).body.status,'green');
 const pdf=await f.admin.get(`/api/batches/${batch.id}/pdf`).expect(200);
 assert.equal(pdf.headers['content-type'],'application/pdf');assert.ok(pdf.body.length>10000);
 if(process.env.LABEL_TEST_OUTPUT){mkdirSync(process.env.LABEL_TEST_OUTPUT,{recursive:true});writeFileSync(`${process.env.LABEL_TEST_OUTPUT}/50-labels.pdf`,pdf.body);writeFileSync(`${process.env.LABEL_TEST_OUTPUT}/expected.json`,JSON.stringify(cards.map(c=>`MW1:${c.token}`)));writeFileSync(`${process.env.LABEL_TEST_OUTPUT}/numbers.json`,JSON.stringify(cards.map(c=>`${String(c.sticker_no).padStart(2,'0')}${c.sticker_tour}`)));}
 }finally{f.close();}
});

test('cards are never replaced: a new tour gives guests new cards and their first cards keep working',async()=>{
 const f=await fixture();try{
 const t=await tour(f,3),{cards}=await issue(f,t.id);f.setTime('2026-10-21T09:30:00Z');
 assert.equal((await scan(f,cards[0].token)).body.status,'green');
 // The replacement request is gone: it is refused and revokes nothing.
 await f.admin.post('/api/labels').send({personIds:[cards[0].person_id],expectedCardIds:{[cards[0].person_id]:cards[0].id},requestKey:randomUUID()}).expect(400);
 await f.admin.get(`/api/tours/${t.id}/people`).expect(404);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM cards WHERE revoked_at IS NOT NULL').get().n,0);
 // Adding the guests as a new tour prints new cards; the old cards still work.
 const extra=(await f.admin.post('/api/tours').send({tour_id:'26/3205',pax:2,arrival:'2026-10-21',departure:'2026-10-23'}).expect(201)).body;assert.equal(extra.office,'FH Kuwait');
 const fresh=(await issue(f,extra.id)).cards;assert.equal(fresh.length,2);
 for(const c of fresh)assert.equal((await scan(f,c.token)).body.status,'green');
 // The tour's 3 PAX have now eaten, so a first card not used yet is red for this meal, and works at the next.
 assert.equal((await scan(f,cards[1].token)).body.reason,'meal_pax_full');
 f.setTime('2026-10-21T16:00:00Z');assert.equal((await scan(f,cards[1].token)).body.status,'green');
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM people').get().n,5);
 }finally{f.close();}
});

test('cards replaced before replacing was removed stay red; the newest card works',async()=>{
 const f=await fixture();try{
 const t=await tour(f,1),{cards}=await issue(f,t.id);let previous=cards[0];f.setTime('2026-10-21T09:30:00Z');
 for(let n=0;n<3;n++){const next=replaceCard(f,previous);assert.equal((await scan(f,previous.token)).body.reason,'replaced_card');previous=next;}
 assert.equal((await scan(f,previous.token)).body.status,'green');
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM people').get().n,1);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM cards WHERE revoked_at IS NULL').get().n,1);
 }finally{f.close();}
});

test('idempotency prevents new cards, admissions and logs on network retries',async()=>{
 const f=await fixture();try{
 const t=await tour(f,1),key=randomUUID();
 const first=await f.admin.post('/api/labels').send({tourIds:[t.id],requestKey:key}).expect(201);
 const again=await f.admin.post('/api/labels').send({tourIds:[t.id],requestKey:key}).expect(200);assert.equal(first.body.id,again.body.id);
 const card=f.rendered[0][0],scanKey=randomUUID();assert.equal((await scan(f,card.token,scanKey)).body.status,'green');
 const replay=await scan(f,card.token,scanKey);assert.equal(replay.body.status,'red');assert.equal(replay.body.replayed,true);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM scan_logs').get().n,1);
 }finally{f.close();}
});

test('two operators cannot issue overlapping cards',async()=>{
 const f=await fixture();try{
 const t=await tour(f,1);
 const results=await Promise.all(Array.from({length:2},()=>f.admin.post('/api/labels').send({tourIds:[t.id],requestKey:randomUUID()})));
 // The losing operator sees either a conflict or "already has cards", depending on interleaving.
 assert.equal(results.filter(r=>r.status===201).length,1);assert.ok(results.some(r=>r.status===409||r.status===400));
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM people').get().n,1);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM cards WHERE revoked_at IS NULL').get().n,1);
 }finally{f.close();}
});

test('before arrival, after departure and unknown QR deny access; scans at any hour count for that meal',async()=>{
 const f=await fixture();try{
 const t=await tour(f,1),{cards}=await issue(f,t.id);
 for(const [clock,reason] of [['2026-10-20T09:30:00Z','before_arrival'],['2026-10-24T09:30:00Z','after_departure']]){
 f.setTime(clock);const r=await scan(f,cards[0].token);assert.equal(r.body.status,'red');assert.equal(r.body.reason,reason);
 }
 for(const [clock,meal] of [['2026-10-21T02:00:00Z','breakfast'],['2026-10-21T12:00:00Z','lunch'],['2026-10-21T16:22:00Z','dinner'],['2026-10-23T07:59:00Z','breakfast']]){f.setTime(clock);const r=await scan(f,cards[0].token);assert.equal(r.body.status,'green');assert.equal(r.body.meal,meal);}
 // Lunch runs until dinner starts, so a late lunch is a duplicate of the earlier one.
 f.setTime('2026-10-21T15:59:59Z');assert.equal((await scan(f,cards[0].token)).body.reason,'already_scanned');
 f.setTime('2026-10-23T20:59:00Z');const service=await f.scanner.get('/api/service').expect(200);assert.equal(service.body.date,'2026-10-23');assert.equal(service.body.meal,'dinner');
 assert.equal((await scan(f,'unknown')).body.reason,'unknown_card');
 }finally{f.close();}
});

test('breakfast admits every card for reporting, counting each person once',async()=>{
 const f=await fixture();try{
 const due=await tour(f,2),early=await tour(f,3,{tour_id:'26/77',arrival:'2026-10-22',departure:'2026-10-24'}),gone=await tour(f,1,{tour_id:'26/78',arrival:'2026-10-18',departure:'2026-10-20'});
 const dueCard=(await issue(f,due.id)).cards[0],earlyCards=(await issue(f,early.id)).cards,goneCard=(await issue(f,gone.id)).cards[0];
 const newCard=replaceCard(f,dueCard);
 f.setTime('2026-10-21T04:00:00Z');// 7:00 am in Karbala.
 const reasons=[];for(const code of [dueCard.token,newCard.token,earlyCards[0].token,earlyCards[1].token,earlyCards[0].token,goneCard.token,'not-a-card']){const r=(await scan(f,code)).body;assert.equal(r.status,'green');reasons.push(r.reason);}
 // The replaced card counts the person; their new card is a repeat. Early and late stays count too.
 assert.deepEqual(reasons,['admitted','breakfast_repeat','admitted','admitted','breakfast_repeat','admitted','breakfast_unlisted']);
 assert.equal((await scan(f,'other text')).body.status,'green');
 const summary=(await f.admin.get('/api/summary?date=2026-10-21').expect(200)).body;assert.equal(summary.breakfast,4);assert.equal(summary.scans,4);
 const report=(await f.admin.get('/api/summary/tours?date=2026-10-21').expect(200)).body;
 assert.deepEqual(Object.fromEntries(report.map(t=>[t.tour_id,t.breakfast])),{'26/3205':1,'26/77':2,'26/78':1});
 assert.equal((await f.admin.get('/api/logs?date=2026-10-21&status=green').expect(200)).body.length,8);
 assert.equal((await f.admin.get('/api/logs?date=2026-10-21&status=red').expect(200)).body.length,0);
 // Lunch keeps every rule.
 f.setTime('2026-10-21T09:30:00Z');
 assert.equal((await scan(f,earlyCards[0].token)).body.reason,'before_arrival');assert.equal((await scan(f,goneCard.token)).body.reason,'after_departure');
 assert.equal((await scan(f,dueCard.token)).body.reason,'replaced_card');assert.equal((await scan(f,'not-a-card')).body.reason,'unknown_card');
 }finally{f.close();}
});

test('roles, CSRF, login, validation, duplicate stays and printing setup',async()=>{
 const f=await fixture();try{
 await request(f.app).get('/api/tours').expect(401);await f.scanner.get('/api/tours').expect(401);await f.scanner.get('/api/settings').expect(401);
 await f.admin.post('/api/tours').set('Origin','https://other.example').send({}).expect(403);
 await request(f.app).post('/api/login').send({role:'admin',password:'wrong'}).expect(401);
 await f.admin.post('/api/tours').send({tour_id:'x'}).expect(400);
 const t=await tour(f,2);const duplicate=await f.admin.post('/api/tours').send({...t,pax:5}).expect(201);assert.equal(duplicate.body.shared,true);assert.equal(duplicate.body.tour_id,'26/3205');assert.notEqual(duplicate.body.id,t.id);
 const other=await tour(f,1,{arrival:'2026-11-01',departure:'2026-11-02'});assert.notEqual(other.id,t.id);
 await f.admin.post('/api/labels').send({requestKey:randomUUID()}).expect(400);
 const defaults=await f.admin.get('/api/settings').expect(200);assert.equal(defaults.body.printer.widthMm,76.2);assert.equal(defaults.body.printer.heightMm,50.8);
 f.db.prepare("INSERT INTO settings(key,value) VALUES('printer',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify({widthMm:76.2,heightMm:50.8,name:'Test',confirmed:false}));await f.admin.post('/api/labels').send({tourIds:[t.id],requestKey:randomUUID()}).expect(400);
 const {headers}=await f.admin.get('/');assert.ok(headers['content-security-policy'].includes("script-src 'self'"));
 await f.admin.post('/api/logout').send({}).expect(200);await f.admin.get('/api/tours').expect(401);
 }finally{f.close();}
});

test('sync is authenticated, idempotent, tab-specific; printed cards outlast a lower PAX or removal, unprinted tours follow the Sheet',async()=>{
 const f=await fixture();try{
 const source={spreadsheetId:'12JRDK0EmTyO7d07FsOEtp1VHvZg2WGO2HrVLcENEWUE',tab:'Tours'};
 const t={tour_id:'26/1',office:'Source Office',arrival:'2026-10-20',departure:'2026-10-22',pax:2};
 const sync=payload=>request(f.app).post('/api/sync/tours').set('Authorization',`Bearer ${config.syncToken}`).send({...source,...payload});
 await request(f.app).post('/api/sync/tours').send({...source,tours:[t]}).expect(401);
 await sync({tab:'wrong',tours:[t]}).expect(409);await sync({tours:[t,t]}).expect(400);
 await sync({tours:[t],tabs:['KRB - 25','Tours']}).expect(200);await sync({tours:[t]}).expect(200);
 const records=await f.admin.get('/api/tours');assert.equal(records.body.length,1);const id=records.body[0].id;
 const {cards}=await issue(f,id);f.setTime('2026-10-21T09:30:00Z');
 // A lower PAX in the Sheet never turns a printed card red.
 await sync({tours:[{...t,pax:1}]}).expect(200);assert.equal((await scan(f,cards[1].token)).body.status,'green');
 assert.equal((await f.admin.get('/api/tours')).body[0].pax,2);assert.match((await f.admin.get('/api/settings')).body.sync.warnings[0],/26\/1: the Sheet has 1 PAX but 2 cards are printed/);
 // Nor does a shorter stay: the Sheet ending it a day early keeps the printed cards' last day.
 await sync({tours:[{...t,pax:1,departure:'2026-10-21'}]}).expect(200);assert.equal((await f.admin.get('/api/tours')).body[0].departure,'2026-10-22');
 f.setTime('2026-10-22T09:30:00Z');assert.equal((await scan(f,cards[0].token)).body.status,'green');f.setTime('2026-10-21T16:30:00Z');
 // Nor does the tour leaving the Sheet; a tour with no cards printed is switched off.
 const unprinted={...t,tour_id:'26/2'};await sync({tours:[{...t,pax:1},unprinted]}).expect(200);
 await sync({tours:[]}).expect(200);assert.equal((await scan(f,cards[0].token)).body.status,'green');
 assert.deepEqual((await f.admin.get('/api/tours')).body.map(x=>x.tour_id),['26/1']);assert.match((await f.admin.get('/api/settings')).body.sync.warnings.join(' '),/26\/1 \(2026-10-20\): no longer in the Sheet; its 2 printed cards still work/);
 await sync({tours:[{...t,departure:'2026-02-31'}]}).expect(400);
 }finally{f.close();}
});

test('source updates an existing manual stay without adding capacity; SQL-like strings are inert',async()=>{
 const f=await fixture();try{
 // Tour IDs added by hand are now checked; this one is stored as an older tour could have been.
 const t={id:'legacy',tour_id:"26/' OR 1=1 --",office:'<script>evil()</script>',arrival:'2026-10-21',departure:'2026-10-23',pax:1};
 f.db.prepare('INSERT INTO tours(id,tour_id,office,arrival,departure,pax,created_at) VALUES(?,?,?,?,?,?,?)').run(t.id,t.tour_id,t.office,t.arrival,t.departure,t.pax,'x');await issue(f,t.id);
 await request(f.app).post('/api/sync/tours').set('Authorization',`Bearer ${config.syncToken}`).send({spreadsheetId:'12JRDK0EmTyO7d07FsOEtp1VHvZg2WGO2HrVLcENEWUE',tab:'Tours',tours:[{...t,departure:'2026-10-24',office:'Updated source office'}]}).expect(200);
 const rows=await f.admin.get('/api/tours').query({q:"' OR 1=1"}).expect(200);assert.equal(rows.body.length,1);
 assert.equal(rows.body[0].id,t.id);assert.equal(rows.body[0].departure,'2026-10-24');assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM people').get().n,1);
 const response=await f.admin.get('/api/logs?status=red').expect(200);assert.deepEqual(response.body,[]);
 }finally{f.close();}
});

test('large tours print in bounded jobs without imposing a total PAX/card cap',async()=>{
 const f=await fixture({renderLabels:async()=>Buffer.from('%PDF-test')});try{
 const t=await tour(f,501);const first=await issue(f,t.id);assert.equal(first.cards.length,500);assert.equal(first.batch.remaining,1);
 const second=await issue(f,t.id);assert.equal(second.cards.length,1);assert.equal(second.batch.remaining,0);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM people').get().n,501);
 }finally{f.close();}
});

test('daily sync schedule, sync request and machine config enforce permissions',async()=>{
 const f=await fixture();try{
 const source={spreadsheetId:'12JRDK0EmTyO7d07FsOEtp1VHvZg2WGO2HrVLcENEWUE',tab:'Tours',dailyTimes:['06:00','12:00']};
 await f.admin.post('/api/settings').send({source}).expect(200);
 await f.admin.post('/api/settings').send({source:{...source,dailyTimes:['25:00']}}).expect(400);
 await f.scanner.post('/api/sync/request').send({}).expect(401);await f.admin.post('/api/sync/request').send({}).expect(200);
 await f.scanner.get('/api/sync/config').expect(401);
 const result=await request(f.app).get('/api/sync/config').set('Authorization',`Bearer ${config.syncToken}`).expect(200);
 assert.deepEqual(result.body.dailyTimes,['06:00','12:00']);assert.ok(result.body.requestedAt);
 }finally{f.close();}
});


test('sync moves a corrected arrival with its cards, takes over a hand-typed stay, and skips only a real overlap',async()=>{
 const f=await fixture();try{
 const source={spreadsheetId:'12JRDK0EmTyO7d07FsOEtp1VHvZg2WGO2HrVLcENEWUE',tab:'Tours'};
 const sync=(tours,tab='Tours')=>request(f.app).post('/api/sync/tours').set('Authorization',`Bearer ${config.syncToken}`).send({...source,tab,tours});
 const moved={tour_id:'26/2728',office:'FH France',arrival:'2026-10-21',departure:'2026-10-24',pax:2};
 await sync([moved]).expect(200);
 const stay=(await f.admin.get('/api/tours')).body[0],{cards}=await issue(f,stay.id);
 // Typed by hand without the 26/ prefix, before Add tour required the full tour ID.
 const manual={id:'manual'};f.db.prepare("INSERT INTO tours(id,tour_id,office,arrival,departure,pax,created_at) VALUES('manual','2846','FH Kuwait','2026-10-22','2026-10-23',1,'x')").run();await issue(f,manual.id);
 await sync([moved],'Other').expect(409);assert.match((await f.admin.get('/api/settings')).body.syncError.message,/does not match/);
 f.db.prepare("INSERT INTO tours(id,tour_id,office,arrival,departure,pax,source,source_key,created_at,active) VALUES('old','26/3400','A','2026-10-20','2026-10-23',1,'sheets','old-key','x',0),('older','26/3400','A','2026-10-24','2026-10-26',1,'sheets','older-key','x',0)").run();
 await sync([{...moved,arrival:'2026-10-22'},{tour_id:'26/2846',office:'FH Kuwait',arrival:'2026-10-22',departure:'2026-10-24',pax:1},
  {tour_id:'26/3400',office:'A',arrival:'2026-10-21',departure:'2026-10-25',pax:1},{tour_id:'26/3401',office:'B',arrival:'2026-10-28',departure:'2026-10-30',pax:2}]).expect(200);
 const tours=(await f.admin.get('/api/tours')).body;
 assert.deepEqual(tours.map(t=>[t.id===stay.id||t.id===manual.id,t.tour_id,t.arrival,t.issued]).sort(),[[false,'26/3401','2026-10-28',0],[true,'26/2728','2026-10-21',2],[true,'26/2846','2026-10-22',1]]);
 f.setTime('2026-10-22T09:30:00Z');assert.equal((await scan(f,cards[0].token)).body.status,'green');
 const settings=(await f.admin.get('/api/settings')).body;assert.equal(settings.syncError,null);assert.match(settings.sync.warnings.join(' '),/26\/3400 \(2026-10-21\): overlaps/);
 // Printed cards keep their days when the Sheet moves the arrival later.
 assert.match(settings.sync.warnings.join(' '),/26\/2728: the Sheet has 2026-10-22 to 2026-10-24; its printed cards keep working 2026-10-21 to 2026-10-24/);
 }finally{f.close();}
});

test('sync keeps a tour the Sheet still lists but leaves out, and one with printed cards that it removed',async()=>{
 const f=await fixture();try{
 const source={spreadsheetId:'12JRDK0EmTyO7d07FsOEtp1VHvZg2WGO2HrVLcENEWUE',tab:'Tours'};
 const sync=(tours,warnings=[])=>request(f.app).post('/api/sync/tours').set('Authorization',`Bearer ${config.syncToken}`).send({...source,tours,warnings});
 await sync([{tour_id:'26/2189',office:'FH Mumbai',arrival:'2026-10-21',departure:'2026-10-25',pax:2},{tour_id:'26/3025',office:'FH Mumbai',arrival:'2026-10-21',departure:'2026-10-25',pax:1}]).expect(200);
 const active=()=>Object.fromEntries(f.db.prepare('SELECT tour_id,active FROM tours').all().map(r=>[r.tour_id,r.active]));
 const card=(await issue(f,f.db.prepare("SELECT id FROM tours WHERE tour_id='26/2189'").get().id)).cards[0];
 await sync([],['26/2189: arrival and Wada PAX differ; excluded.']).expect(200);
 assert.deepEqual(active(),{'26/2189':1,'26/3025':0});f.setTime('2026-10-21T09:30:00Z');assert.equal((await scan(f,card.token)).body.status,'green');
 assert.match((await f.admin.get('/api/settings')).body.sync.warnings[0],/Kept active .*26\/2189\./);
 await sync([],['26/3025 (2026-10-24): no arrival found; excluded.']).expect(200);assert.deepEqual(active(),{'26/2189':1,'26/3025':1});
 assert.match((await f.admin.get('/api/settings')).body.sync.warnings.join(' '),/26\/2189 \(2026-10-21\): no longer in the Sheet; its 2 printed cards still work/);
 }finally{f.close();}
});

test('Pehli/Wada import grants all meals on Wada plus one day, then expires',async()=>{
 const f=await fixture();try{
 const context={};vm.createContext(context);vm.runInContext(readFileSync('apps-script/ToursSync.js','utf8'),context);
 const header=Array(20).fill('');header[1]='Pehli Ziyarat';header[16]='Wada Ziyarat';
 const arrival=Array(20).fill('');arrival[1]='26/500';arrival[2]='Test office';arrival[4]='1';
 const wada=Array(20).fill('');wada[16]='26/500';wada[17]='Test office';wada[19]='1';
 const built=context.MAWAYID_buildTours([header,['Wednesday, October 21, 2026'],arrival,['Friday, October 23, 2026'],wada],context.MAWAYID_CONFIG);
 await request(f.app).post('/api/sync/tours').set('Authorization',`Bearer ${config.syncToken}`).send({spreadsheetId:'12JRDK0EmTyO7d07FsOEtp1VHvZg2WGO2HrVLcENEWUE',tab:'Tours',tours:built.tours}).expect(200);
 const tour=(await f.admin.get('/api/tours')).body[0];assert.equal(tour.departure,'2026-10-24');
 const {cards}=await issue(f,tour.id);assert.equal(cards[0].departure,'2026-10-24');
 for(const time of ['2026-10-24T04:00:00Z','2026-10-24T09:30:00Z','2026-10-24T16:30:00Z']){
 f.setTime(time);assert.equal((await scan(f,cards[0].token)).body.status,'green');
 }
 f.setTime('2026-10-25T09:30:00Z');assert.equal((await scan(f,cards[0].token)).body.reason,'after_departure');
 }finally{f.close();}
});

test('3 by 2 inch defaults and compact label validation match supported layouts',async()=>{
 const f=await fixture();try{
 f.db.prepare("DELETE FROM settings WHERE key='printer'").run();
 const defaults=(await f.admin.get('/api/settings').expect(200)).body.printer;
 assert.equal(defaults.widthMm,76.2);assert.equal(defaults.heightMm,50.8);assert.equal(defaults.confirmed,true);
 await f.admin.post('/api/settings').send({printer:{widthMm:76.2,heightMm:50.8,name:'Zebra'}}).expect(200);
 await f.admin.post('/api/settings').send({printer:{widthMm:69,heightMm:50.8,name:'Zebra'}}).expect(400);
 await f.admin.post('/api/settings').send({printer:{widthMm:76.2,heightMm:50,name:'Zebra'}}).expect(400);
 }finally{f.close();}
});

test('archive export pages records; clearing never touches today, active stays or other roles',async()=>{
 const f=await fixture();try{
 const t=await tour(f,2),{batch,cards}=await issue(f,t.id);
 assert.equal((await scan(f,cards[0].token)).body.status,'green');assert.equal((await scan(f,cards[1].token)).body.status,'green');
 f.setTime('2026-10-22T04:00:00Z');assert.equal((await scan(f,cards[0].token)).body.status,'green');
 let status=(await f.admin.get('/api/archive?before=2026-10-22').expect(200)).body;
 assert.deepEqual(status.counts,{scans:2,meals:2,pdfs:0});assert.equal(status.today,'2026-10-22');assert.ok(status.databaseBytes>0);
 await f.admin.get('/api/archive?before=2026-10-23').expect(400);
 await f.scanner.get('/api/archive').expect(401);await f.scanner.post('/api/archive/clear').send({before:'2026-10-22'}).expect(401);
 await f.admin.post('/api/archive/clear').send({}).expect(400);await f.admin.post('/api/archive/clear').send({before:''}).expect(400);await f.admin.get('/api/archive/unknown').expect(404);
 const first=(await f.admin.get('/api/archive/scans?before=2026-10-22&limit=1').expect(200)).body;
 assert.equal(first.rows.length,1);assert.equal(first.rows[0].tour_id,'26/3205');assert.equal(first.rows[0].reason,'admitted');assert.ok(first.next);
 const rest=(await f.admin.get(`/api/archive/scans?before=2026-10-22&limit=1&after=${first.next}`).expect(200)).body;
 assert.equal(rest.rows.length,1);assert.notEqual(rest.rows[0].cursor,first.rows[0].cursor);
 const meals=(await f.admin.get('/api/archive/meals?before=2026-10-22').expect(200)).body;assert.equal(meals.rows.length,2);assert.equal(meals.next,null);assert.equal(meals.rows[0].meal,'breakfast');
 for(const name of ['tours','cards','prints'])assert.ok((await f.admin.get(`/api/archive/${name}?before=2026-10-22`).expect(200)).body.rows.length>=1);
 const cleared=(await f.admin.post('/api/archive/clear').send({before:'2026-10-22'}).expect(200)).body;
 assert.deepEqual(cleared.deleted,{scans:2,meals:2,pdfs:0});assert.equal(cleared.done,true);
 // Today's scan record survives.
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM scan_logs').get().n,1);
 await f.admin.get(`/api/batches/${batch.id}/pdf`).expect(200);
 f.setTime('2026-10-25T04:00:00Z');
 const later=(await f.admin.post('/api/archive/clear').send({before:'2026-10-25'}).expect(200)).body;assert.equal(later.deleted.pdfs,1);
 const gone=await f.admin.get(`/api/batches/${batch.id}/pdf`).expect(410);assert.match(gone.body.error,/cleared/);
 const log=(await f.admin.get('/api/batches').expect(200)).body[0];assert.equal(log.printer_status,'pdf_cleared');assert.equal(log.pdf_ready,0);
 assert.equal((await f.admin.get('/api/tours').expect(200)).body[0].batch_status,'pdf_cleared');
 await f.admin.post(`/api/batches/${batch.id}/status`).send({status:'printer_error'}).expect(200);
 assert.equal((await f.admin.get('/api/batches').expect(200)).body[0].printer_status,'pdf_cleared');
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM cards').get().n,2);
 }finally{f.close();}
});

test('add tour needs the full tour ID; an ID already in the app adds new cards under it, untouched by the Sheet',async()=>{
 const f=await fixture();try{
 const base={office:'Walk-in group',arrival:'2026-10-21',departure:'2026-10-23',pax:1};
 assert.match((await f.admin.post('/api/tours').send(base).expect(400)).body.error,/Enter the tour ID, such as 26\/5253/);
 for(const tour_id of ['3205','2026/3205','26/','26-3205','26/32a'])assert.match((await f.admin.post('/api/tours').send({...base,tour_id}).expect(400)).body.error,/full tour ID with its year/);
 // A new tour ID needs its office.
 assert.match((await f.admin.post('/api/tours').send({...base,tour_id:'26/5253',office:''}).expect(400)).body.error,/office name/);
 const named=await tour(f,3,{its:'30412345'}),first=(await issue(f,named.id)).cards;assert.equal(named.shared,false);assert.equal(named.its,'30412345');
 // The same ID again, even for overlapping dates and the same arrival: only PAX and dates are needed.
 const extra=(await f.admin.post('/api/tours').send({tour_id:' 26 / 3205 ',arrival:'2026-10-22',departure:'2026-10-25',pax:2}).expect(201)).body;
 const same=(await f.admin.post('/api/tours').send({tour_id:'26/3205',arrival:'2026-10-21',departure:'2026-10-23',pax:1,office:'Own office'}).expect(201)).body;
 assert.deepEqual([extra.tour_id,extra.office,extra.shared,same.office],['26/3205','FH Kuwait',true,'Own office']);
 assert.deepEqual({...f.db.prepare('SELECT tour_id,shared_tour_id FROM tours WHERE id=?').get(extra.id)},{tour_id:null,shared_tour_id:'26/3205'});
 const {cards}=await issue(f,extra.id);assert.deepEqual(cards.map(c=>[c.tour_id,c.person_no,c.arrival,c.departure]),[['26/3205',1,'2026-10-22','2026-10-25'],['26/3205',2,'2026-10-22','2026-10-25']]);
 assert.deepEqual((await f.admin.get('/api/tours').query({q:'26/3205'}).expect(200)).body.map(t=>t.tour_id),['26/3205','26/3205','26/3205']);
 f.setTime('2026-10-22T09:30:00Z');
 for(const c of [...cards,first[0]])assert.equal((await scan(f,c.token)).body.status,'green');
 const logs=(await f.admin.get('/api/logs').query({tour:'3205'}).expect(200)).body;assert.equal(logs.length,3);assert.ok(logs.every(l=>l.display_tour==='26/3205'));
 assert.deepEqual((await f.admin.get('/api/summary/tours?date=2026-10-22').expect(200)).body.map(t=>[t.tour_id,t.pax,t.lunch]),[['26/3205',3,1],['26/3205',2,2],['26/3205',1,0]]);
 // The Sheet sync never takes over, skips for, or changes a stay added under an ID already in the app.
 const sync=tours=>request(f.app).post('/api/sync/tours').set('Authorization',`Bearer ${config.syncToken}`).send({spreadsheetId:'12JRDK0EmTyO7d07FsOEtp1VHvZg2WGO2HrVLcENEWUE',tab:'Tours',tours});
 await sync([{tour_id:'26/3205',office:'FH Kuwait',arrival:'2026-10-21',departure:'2026-10-24',pax:3}]).expect(200);
 assert.deepEqual((await f.admin.get('/api/settings')).body.sync.warnings,[]);
 assert.deepEqual({...f.db.prepare('SELECT pax,arrival,departure,active,source FROM tours WHERE id=?').get(extra.id)},{pax:2,arrival:'2026-10-22',departure:'2026-10-25',active:1,source:'manual'});
 assert.equal((await scan(f,cards[1].token)).body.reason,'already_scanned');
 }finally{f.close();}
});

test('Safari cards: every field optional, admin only, listed by arrival and search, never QR cards',async()=>{
 const f=await fixture();try{
 const blank=await f.admin.post('/api/safaris').send({}).expect(201);assert.equal(blank.body.office,null);assert.equal(blank.body.pax,null);
 const izan=await f.admin.post('/api/safaris').send({office:'Izan Caravan',arrival:'2026-10-21',departure:'2026-10-24',pax:'12',its:'',tour_id:''}).expect(201);
 assert.equal(izan.body.pax,12);assert.equal(izan.body.its,null);
 await f.admin.post('/api/safaris').send({arrival:'2026-10-24',departure:'2026-10-21'}).expect(400);
 await f.admin.post('/api/safaris').send({pax:0}).expect(400);
 await f.scanner.get('/api/safaris').expect(401);await f.scanner.post('/api/safaris').send({}).expect(401);
 const all=(await f.admin.get('/api/safaris').expect(200)).body;assert.deepEqual(all.map(s=>s.id),[izan.body.id,blank.body.id]);
 assert.deepEqual((await f.admin.get('/api/safaris').query({arrival:'2026-10-21'}).expect(200)).body.map(s=>s.id),[izan.body.id]);
 assert.deepEqual((await f.admin.get('/api/safaris').query({q:'izan'}).expect(200)).body.map(s=>s.id),[izan.body.id]);
 assert.deepEqual((await f.admin.get('/api/tours').expect(200)).body,[]);
 await f.admin.post('/api/labels').send({tourIds:[izan.body.id],requestKey:randomUUID()}).expect(404);
 }finally{f.close();}
});

test('tours list keeps finished stays; Show and Sort by apply to tours and Safari cards',async()=>{
 const f=await fixture();try{
 const done=await tour(f,1,{tour_id:'26/9',arrival:'2026-10-21',departure:'2026-10-22'});
 await tour(f,2,{tour_id:'26/10',arrival:'2026-10-25',departure:'2026-10-27'});await tour(f,1,{tour_id:'26/100',arrival:'2026-11-02',departure:'2026-11-04'});
 await issue(f,done.id);f.setTime('2026-11-03T04:00:00Z');
 const tours=async query=>(await f.admin.get('/api/tours').query(query).expect(200)).body.map(t=>t.tour_id);
 assert.deepEqual(await tours({}),['26/100','26/10','26/9'],'newest arrival first, finished stay still listed');
 assert.deepEqual(await tours({sort:'oldest'}),['26/9','26/10','26/100']);
 assert.deepEqual(await tours({status:'printed'}),['26/9']);assert.deepEqual(await tours({status:'unprinted',sort:'oldest'}),['26/10','26/100']);
 assert.deepEqual(await tours({status:'unprinted',q:'26/10'}),['26/100','26/10']);assert.deepEqual(await tours({status:'printed',arrival:'2026-10-25'}),[]);
 assert.deepEqual(await tours({sort:"x'; DROP TABLE tours; --",status:'other'}),['26/100','26/10','26/9'],'unknown choices fall back to the defaults');
 const safari=async body=>(await f.admin.post('/api/safaris').send(body).expect(201)).body;
 const a=await safari({office:'A',arrival:'2026-10-21',departure:'2026-10-24'});await safari({office:'B',arrival:'2026-10-30',departure:'2026-11-01'});await safari({office:'C'});
 const pdf=await makeSafariLabels([a],{widthMm:76.2,heightMm:50.8});
 await f.admin.post(`/api/safaris/print?requestKey=${randomUUID()}&ids=${a.id}`).set('Content-Type','application/pdf').send(pdf).expect(201);
 const safaris=async query=>(await f.admin.get('/api/safaris').query(query).expect(200)).body.map(s=>s.office);
 assert.deepEqual(await safaris({}),['B','A','C'],'undated Safari cards come last');assert.deepEqual(await safaris({sort:'oldest'}),['A','B','C']);
 assert.deepEqual(await safaris({status:'printed'}),['A']);assert.deepEqual(await safaris({status:'unprinted'}),['B','C']);
 }finally{f.close();}
});

test('men’s and women’s scanners: each scan records its scanner and the scan log counts each',async()=>{
 const f=await fixture();try{
 const t=await tour(f,3),{cards}=await issue(f,t.id);f.setTime('2026-10-21T09:30:00Z');
 const gateScan=(card,gate)=>f.scanner.post('/api/scan').send({code:`MW1:${card}`,requestKey:randomUUID(),gate});
 assert.equal((await gateScan(cards[0].token,'men')).body.gate,'men');
 assert.equal((await gateScan(cards[1].token,'women')).body.gate,'women');
 // One admission per person per meal, whichever scanner: the same card on the other scanner is a duplicate.
 assert.equal((await gateScan(cards[0].token,'women')).body.reason,'already_scanned');
 assert.equal((await gateScan('unknown','women')).body.reason,'unknown_card');
 // A phone on the older version sends no scanner; anything else is refused and not logged.
 assert.equal((await scan(f,cards[2].token)).body.gate,null);
 await f.scanner.post('/api/scan').send({code:'MW1:x',requestKey:randomUUID(),gate:'staff'}).expect(400);
 const counts=(await f.admin.get('/api/logs/gates?date=2026-10-21').expect(200)).body;
 assert.deepEqual(counts.men,{breakfast:0,lunch:1,dinner:0,admitted:1,declined:0,scans:1});
 assert.deepEqual(counts.women,{breakfast:0,lunch:1,dinner:0,admitted:1,declined:2,scans:3});
 assert.deepEqual(counts.none,{breakfast:0,lunch:1,dinner:0,admitted:1,declined:0,scans:1});
 assert.equal((await f.admin.get('/api/logs/gates?date=2026-10-22')).body.women.scans,0);
 assert.equal((await f.admin.get('/api/logs/gates?date=2026-10-21&office=nobody')).body.men.scans,0);
 assert.deepEqual((await f.admin.get('/api/logs?date=2026-10-21&gate=women')).body.map(r=>r.gate),['women','women','women']);
 await f.scanner.get('/api/logs/gates?date=2026-10-21').expect(401);
 }finally{f.close();}
});

test('daily summary splits meals by men’s and women’s scanner; By tour can show one scanner',async()=>{
 const f=await fixture();try{
 const a=await tour(f,3,{tour_id:'26/1'}),b=await tour(f,2,{tour_id:'26/2'});
 const ca=(await issue(f,a.id)).cards,cb=(await issue(f,b.id)).cards;
 const gateScan=(card,gate)=>f.scanner.post('/api/scan').send({code:`MW1:${card}`,requestKey:randomUUID(),gate});
 f.setTime('2026-10-21T04:00:00Z');await gateScan(ca[0].token,'men');await gateScan(ca[1].token,'women');await gateScan(cb[0].token,'women');
 f.setTime('2026-10-21T10:00:00Z');await gateScan(ca[0].token,'men');await gateScan(ca[0].token,'women');await scan(f,cb[1].token);
 const s=(await f.admin.get('/api/summary?date=2026-10-21').expect(200)).body;
 assert.deepEqual([s.breakfast,s.lunch,s.scans],[3,2,5]);
 assert.deepEqual(s.gates.men,{breakfast:1,lunch:1,dinner:0,other:0,scans:2});
 assert.deepEqual(s.gates.women,{breakfast:2,lunch:0,dinner:0,other:0,scans:2},'a duplicate on the other scanner is not counted');
 assert.deepEqual(s.gates.none,{breakfast:0,lunch:1,dinner:0,other:0,scans:1});
 assert.equal((await f.admin.get('/api/summary?date=2026-10-22')).body.gates.men.scans,0);
 const report=async gate=>(await f.admin.get('/api/summary/tours').query({date:'2026-10-21',...(gate&&{gate})}).expect(200)).body.map(t=>[t.tour_id,t.breakfast,t.lunch]);
 assert.deepEqual(await report(),[['26/1',2,1],['26/2',1,1]]);
 assert.deepEqual(await report('men'),[['26/1',1,1],['26/2',0,0]],'the same tours are listed for each scanner');
 assert.deepEqual(await report('women'),[['26/1',1,0],['26/2',1,0]]);
 assert.deepEqual(await report('nobody'),await report());
 }finally{f.close();}
});

test('a Sheet tour prints its arrival slip before its first card; a tour from Add tour prints none',async()=>{
 const f=await fixture();try{
 const sheet=await tour(f,2,{tour_id:'26/1'}),added=await tour(f,2,{tour_id:'26/2'});
 f.db.prepare("UPDATE tours SET source='sheets' WHERE id=?").run(sheet.id);
 f.db.prepare("INSERT INTO settings(key,value) VALUES('nkerp',?)").run(JSON.stringify({visits:[['26/1','2026-10-21T15:05','2026-10-23','Saffan']]}));
 assert.deepEqual((await issue(f,sheet.id)).cards.map(c=>[!!c.slip,c.route]),[[true,'Saffan'],[false,undefined]]);
 assert.ok((await issue(f,added.id)).cards.every(c=>!c.slip));
 }finally{f.close();}
});
