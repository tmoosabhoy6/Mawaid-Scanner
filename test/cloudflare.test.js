import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { makeLabels,makeSafariLabels } from '../src/labels.js';
import { JSDOM } from 'jsdom';
import { hash } from '../cloudflare/crypto.js';
const config={ADMIN_PASSWORD:'worker-admin-password-12345',SYNC_TOKEN:'synthetic-worker-sync-token-1234567890'};
// Split a migration into statements; trigger bodies keep their inner semicolons because their lines are indented.
const statements=file=>readFileSync(`cloudflare/migrations/${file}`,'utf8').replace(/^--.*$/gm,'').trim().split(/;\s*\n(?=(?:CREATE|PRAGMA|DROP|INSERT|ALTER|UPDATE))/).map(s=>s.trim()).filter(Boolean);
const MIGRATIONS=['0001_initial.sql','0002_optional_tour_id_its_safari.sql','0003_safari_print_log.sql','0004_query_cost_and_daily_counts.sql','0005_extensions_offline_scans.sql','0006_scanner_gates.sql','0007_shared_tour_id.sql','0008_card_numbers.sql','0009_tour_number_entry.sql','0010_meal_plan_group_cards.sql'];
const compiled=await build({stdin:{contents:`import worker,{respond} from './cloudflare/worker.js';export default {fetch(request,env){return respond(request,env,()=>new Date(request.headers.get('X-Test-Time')||'2026-10-21T04:00:00Z'));},scheduled:worker.scheduled}`,resolveDir:process.cwd()},bundle:true,write:false,format:'esm',platform:'browser'});
async function fixture(overrides={},migrations=MIGRATIONS,outboundService=undefined){
 const credentials={...config,...overrides};
 const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:compiled.outputFiles[0].text,compatibilityDate:'2026-10-20',d1Databases:['DB'],bindings:credentials,...(outboundService?{outboundService}:{})}));
 let db;try{db=await mf.getD1Database('DB');}catch(e){await mf.dispose();throw e;}
 // Like `cf d1 migrations apply`, each migration runs as one atomic batch.
 for(const file of migrations)await db.batch(statements(file).map(sql=>db.prepare(sql)));
 const cookies={};let now='2026-10-21T04:00:00Z';
 const call=async(path,body,role='admin',extra={})=>{
  const headers={'X-Test-Time':now,...extra.headers};if(cookies[role])headers.Cookie=cookies[role];
  if(body!==undefined)headers['Content-Type']='application/json';
  const res=await mf.dispatchFetch('https://mawayid.test/api'+path,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body)});
  const cookie=res.headers.get('Set-Cookie');if(cookie)cookies[role]=cookie.split(';')[0];
  const data=res.headers.get('Content-Type')?.includes('application/json')?await res.json():new Uint8Array(await res.arrayBuffer());
  return{status:res.status,data,res};
 };
 // Only the administrator signs in; calls made as 'scanner' carry no session.
 assert.equal((await call('/login',{password:credentials.ADMIN_PASSWORD})).status,200);
 const tour=async(pax=2,extra={})=>{const r=await call('/tours',{tour_id:'26/1',office:'Test office',arrival:'2026-10-21',departure:'2026-10-24',pax,...extra});assert.equal(r.status,201,JSON.stringify(r.data));return r.data;};
 const issue=async(id,key=randomUUID())=>{const r=await call('/labels',{tourIds:[id],requestKey:key});assert.equal(r.status,201,JSON.stringify(r.data));return r.data;};
 const scan=(token,key=randomUUID())=>call('/scan',{code:'MW1:'+token,requestKey:key},'scanner');
 // Replacing cards is no longer offered; this recreates a card replaced earlier, as the live database still holds them.
 const replaceCard=async card=>{
  const batch=randomUUID(),id=randomUUID(),token=randomUUID();
  await db.batch([db.prepare("INSERT INTO batches(id,created_at,kind,request_key) VALUES(?,?,'replacement',?)").bind(batch,now,batch),
   db.prepare('UPDATE cards SET revoked_at=? WHERE person_id=? AND revoked_at IS NULL').bind(now,card.person_id),
   db.prepare('INSERT INTO cards(id,person_id,batch_id,token_hash,created_at) VALUES(?,?,?,?,?)').bind(id,card.person_id,batch,await hash(token),now)]);
  return{...card,id,token};
 };
 return{mf,db,call,tour,issue,scan,replaceCard,cookies,setTime(value){now=value;},close:()=>mf.dispose()};
}

test('Cloudflare: only the administrator signs in; the scanner works without a session',async()=>{
 const f=await fixture({ADMIN_PASSWORD:'A1234',SCANNER_PASSWORD:'S1'});try{
 assert.equal((await f.call('/session')).data.role,'admin');
 assert.equal((await f.call('/session',undefined,'scanner')).status,401);
 assert.equal((await f.call('/login',{password:'S1'},'none')).status,401);
 assert.equal((await f.call('/login',{role:'scanner',password:'S1'},'none')).status,401);
 assert.equal((await f.call('/login',{password:''},'none')).status,401);
 // A session left from the old Scanner sign-in no longer opens anything that needs one.
 await f.db.prepare("INSERT INTO sessions VALUES(?,'scanner',?)").bind(await hash('old-scanner-token'),Date.now()+60000).run();
 assert.equal((await f.call('/session',undefined,'old',{headers:{Cookie:'mawayid_session=old-scanner-token'}})).status,401);
 assert.equal((await f.call('/service',undefined,'scanner')).status,200);
 assert.equal((await f.call('/scan',{code:'MW1:x',requestKey:randomUUID()},'scanner')).data.reason,'breakfast_unlisted');
 }finally{await f.close();}
});

test('Cloudflare: four phones scanning one card produce exactly one green; a replayed request stays red',async()=>{
 const f=await fixture();try{
 const t=await f.tour(4),b=await f.issue(t.id);f.setTime('2026-10-21T09:30:00Z');
 const scans=await Promise.all(Array.from({length:4},()=>f.scan(b.cards[0].token)));
 assert.equal(scans.filter(r=>r.data.status==='green').length,1);assert.ok(scans.every(r=>r.data.meal==='lunch'));
 assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM admissions').first()).n,1);
 const replayKey=randomUUID();const accepted=await f.scan(b.cards[1].token,replayKey);assert.equal(accepted.data.status,'green');
 const retry=await f.scan(b.cards[1].token,replayKey);assert.equal(retry.data.status,'red');assert.equal(retry.data.replayed,true);
 f.setTime('2026-10-21T16:30:00Z');assert.equal((await f.scan(b.cards[0].token)).data.status,'green');
 // Breakfast lets all four phones show green, and still counts the person once.
 f.setTime('2026-10-22T04:00:00Z');const breakfast=await Promise.all(Array.from({length:4},()=>f.scan(b.cards[0].token)));
 assert.ok(breakfast.every(r=>r.data.status==='green'));assert.equal(breakfast.filter(r=>r.data.reason==='admitted').length,1);
 assert.equal((await f.call('/summary?date=2026-10-22')).data.breakfast,1);
 }finally{await f.close();}
});

test('Cloudflare: retries reuse tokens; replacing is refused; cards replaced earlier stay red',async()=>{
 const f=await fixture();try{
 const t=await f.tour(2),key=randomUUID(),b=await f.issue(t.id,key);
 const retry=await f.call('/labels',{tourIds:[t.id],requestKey:key});assert.equal(retry.data.cards[0].token,b.cards[0].token);
 f.setTime('2026-10-21T09:30:00Z');await f.scan(b.cards[0].token);
 const replace=await f.call('/labels',{personIds:b.cards.map(c=>c.person_id),expectedCardIds:Object.fromEntries(b.cards.map(c=>[c.person_id,c.id])),requestKey:randomUUID()});
 assert.equal(replace.status,400);assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM cards WHERE revoked_at IS NOT NULL').first()).n,0);
 assert.equal((await f.call(`/tours/${t.id}/people`)).status,404);
 assert.match((await f.call('/labels',{tourIds:[t.id],requestKey:randomUUID()})).data.error,/add a tour for new cards/);
 const newer=await f.replaceCard(b.cards[0]);
 assert.equal((await f.scan(b.cards[0].token)).data.reason,'replaced_card');
 assert.equal((await f.scan(newer.token)).data.reason,'already_scanned');
 assert.equal((await f.scan(b.cards[1].token)).data.status,'green');
 assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM people').first()).n,2);
 }finally{await f.close();}
});

test('Cloudflare: competing print operators roll back an overlapping allocation',async()=>{
 const f=await fixture();try{
 const t=await f.tour(1);const jobs=await Promise.all([1,2].map(()=>f.call('/labels',{tourIds:[t.id],requestKey:randomUUID()})));
 assert.equal(jobs.filter(r=>r.status===201).length,1);assert.ok(jobs.some(r=>r.status===409||r.status===400));
 assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM cards').first()).n,1);
 assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM people').first()).n,1);
 }finally{await f.close();}
});

test('Cloudflare: unfinished PDFs recover after restart; immutable PDFs are saved before printing',async()=>{
 const f=await fixture();try{
 const t=await f.tour(1),b=await f.issue(t.id);
 const stored=await f.db.prepare('SELECT envelope FROM batches WHERE id=?').bind(b.id).first();assert.equal(stored.envelope.includes(b.cards[0].token),false);
 const recovered=await f.call(`/batches/${b.id}/manifest`);assert.equal(recovered.data.cards[0].token,b.cards[0].token);
 const pdf=await makeLabels(recovered.data.cards,recovered.data.printer);
 const upload=()=>f.mf.dispatchFetch(`https://mawayid.test/api/batches/${b.id}/pdf`,{method:'POST',headers:{Cookie:f.cookies.admin,'Content-Type':'application/pdf'},body:pdf});
 assert.equal((await upload()).status,200);assert.equal((await upload()).status,200);
 const saved=await f.call(`/batches/${b.id}/pdf`);assert.equal(saved.status,200);assert.deepEqual(saved.data,new Uint8Array(pdf));
 assert.equal((await f.call(`/batches/${b.id}/manifest`)).data.requiresPdfUpload,false);
 assert.equal((await f.db.prepare('SELECT envelope FROM batches WHERE id=?').bind(b.id).first()).envelope,null);
 assert.equal((await f.call(`/batches/${b.id}/pdf`,undefined,'scanner')).status,401);
 }finally{await f.close();}
});

test('Cloudflare: unchanged sync snapshots avoid tour writes; printed cards outlast a lower PAX or removal',async()=>{
 const f=await fixture();try{
 const source={spreadsheetId:'12JRDK0EmTyO7d07FsOEtp1VHvZg2WGO2HrVLcENEWUE',tab:'Tours'};
 const t={tour_id:'26/1',office:'Source',arrival:'2026-10-21',departure:'2026-10-24',pax:2};
 const sync=tours=>f.call('/sync/tours',{...source,tours},'none',{headers:{Authorization:`Bearer ${config.SYNC_TOKEN}`}});
 assert.equal((await sync([t])).data.changedTours,1);assert.equal((await sync([t])).data.changedTours,0);
 const tour=(await f.call('/tours')).data[0],b=await f.issue(tour.id);f.setTime('2026-10-21T09:30:00Z');
 assert.equal((await sync([{...t,pax:1}])).data.changedTours,0);assert.equal((await f.scan(b.cards[1].token)).data.status,'green');
 assert.equal((await sync([{...t,pax:3}])).data.changedTours,1);assert.equal((await f.call('/tours')).data[0].pax,3);
 // A tour with printed cards outlasts its removal from the Sheet; one with none is switched off.
 await sync([{...t,pax:3},{...t,tour_id:'26/2'}]);await sync([]);assert.equal((await f.scan(b.cards[0].token)).data.status,'green');
 assert.deepEqual((await f.call('/tours')).data.map(x=>x.tour_id),['26/1']);
 }finally{await f.close();}
});

test('Cloudflare: a corrected arrival date moves the stay with its cards, and one overlap never blocks the rest',async()=>{
 const f=await fixture();try{
 const source={spreadsheetId:'12JRDK0EmTyO7d07FsOEtp1VHvZg2WGO2HrVLcENEWUE',tab:'Tours'};
 const sync=(tours,tab='Tours')=>f.call('/sync/tours',{...source,tab,tours},'none',{headers:{Authorization:`Bearer ${config.SYNC_TOKEN}`}});
 const moved={tour_id:'26/2728',office:'FH France',arrival:'2026-10-21',departure:'2026-10-24',pax:2};
 assert.equal((await sync([moved])).status,200);
 const listed=async()=>(await f.call('/tours')).data;const stay=(await listed())[0],b=await f.issue(stay.id);
 // Typed by hand without the 26/ prefix before the Sheet listed it.
 // (Before Add tour required the full tour ID.)
 const manual={id:'manual'};await f.db.prepare("INSERT INTO tours(id,tour_id,office,arrival,departure,pax,created_at) VALUES('manual','2846','Test office','2026-10-22','2026-10-23',3,'x')").run();const m=await f.issue(manual.id);
 // A refused sync is shown in Settings until the next one succeeds.
 assert.equal((await sync([moved],'Other')).status,409);
 assert.match((await f.call('/settings')).data.syncError.message,/does not match/);
 f.setTime('2026-10-22T09:30:00Z');
 const result=await sync([{...moved,arrival:'2026-10-22'},{tour_id:'26/2846',office:'FH Kuwait',arrival:'2026-10-22',departure:'2026-10-24',pax:3},
  {tour_id:'26/3373',office:'Office',arrival:'2026-10-27',departure:'2026-10-29',pax:1}]);
 assert.equal(result.status,200,JSON.stringify(result.data));assert.equal(result.data.skipped,0);
 const tours=await listed();
 assert.deepEqual(tours.map(t=>[t.tour_id,t.arrival,t.departure,t.issued,t.source]).sort(),[['26/2728','2026-10-21','2026-10-24',2,'sheets'],['26/2846','2026-10-22','2026-10-24',3,'sheets'],['26/3373','2026-10-27','2026-10-29',0,'sheets']]);
 assert.equal(tours.find(t=>t.tour_id==='26/2728').id,stay.id);assert.equal(tours.find(t=>t.tour_id==='26/2846').id,manual.id);
 assert.equal((await f.scan(b.cards[0].token)).data.status,'green');assert.equal((await f.scan(m.cards[2].token)).data.status,'green');
 const settings=(await f.call('/settings')).data;assert.equal(settings.syncError,null);assert.equal(settings.sync.imported,3);
 // An inactive stay that genuinely overlaps is left out with a warning; the other new stay still arrives.
 await f.db.prepare("INSERT INTO tours(id,tour_id,office,arrival,departure,pax,source,source_key,created_at,active) VALUES('old','26/3400','A','2026-10-20','2026-10-23',1,'sheets','old-key','x',0)").run();
 await f.db.prepare("INSERT INTO tours(id,tour_id,office,arrival,departure,pax,source,source_key,created_at,active) VALUES('older','26/3400','A','2026-10-24','2026-10-26',1,'sheets','older-key','x',0)").run();
 const kept=[{...moved,arrival:'2026-10-22'},{tour_id:'26/2846',office:'FH Kuwait',arrival:'2026-10-22',departure:'2026-10-24',pax:3},{tour_id:'26/3373',office:'Office',arrival:'2026-10-27',departure:'2026-10-29',pax:1}];
 const partial=await sync([...kept,{tour_id:'26/3400',office:'A',arrival:'2026-10-21',departure:'2026-10-25',pax:1},{tour_id:'26/3401',office:'B',arrival:'2026-10-28',departure:'2026-10-30',pax:2}]);
 assert.equal(partial.status,200);assert.equal(partial.data.skipped,1);
 assert.ok((await listed()).some(t=>t.tour_id==='26/3401'));assert.match((await f.call('/settings')).data.sync.warnings.join(' '),/26\/3400 \(2026-10-21\): overlaps/);
 // The same Sheet is planned again next time, in case the stay it overlapped has been corrected.
 await f.db.prepare("DELETE FROM tours WHERE id='older'").run();
 const retried=await sync([...kept,{tour_id:'26/3400',office:'A',arrival:'2026-10-21',departure:'2026-10-25',pax:1},{tour_id:'26/3401',office:'B',arrival:'2026-10-28',departure:'2026-10-30',pax:2}]);
 assert.equal(retried.data.skipped,0);assert.deepEqual((await listed()).filter(t=>t.tour_id==='26/3400').map(t=>[t.id,t.arrival]),[['old','2026-10-21']]);
 }finally{await f.close();}
});

test('Cloudflare: a tour the Sheet still lists but leaves out keeps its printed cards working',async()=>{
 const f=await fixture();try{
 const source={spreadsheetId:'12JRDK0EmTyO7d07FsOEtp1VHvZg2WGO2HrVLcENEWUE',tab:'Tours'};
 const sync=(tours,warnings=[])=>f.call('/sync/tours',{...source,tours,warnings},'none',{headers:{Authorization:`Bearer ${config.SYNC_TOKEN}`}});
 const a={tour_id:'26/2189',office:'FH Mumbai',arrival:'2026-10-21',departure:'2026-10-25',pax:2},b={tour_id:'26/3025',office:'FH Mumbai',arrival:'2026-10-21',departure:'2026-10-25',pax:1};
 assert.equal((await sync([a,b])).status,200);
 const stays=async()=>Object.fromEntries((await f.db.prepare('SELECT tour_id,active FROM tours').all()).results.map(r=>[r.tour_id,r.active]));
 const ids=(await f.call('/tours')).data,cardA=(await f.issue(ids.find(t=>t.tour_id==='26/2189').id)).cards[0],cardB=(await f.issue(ids.find(t=>t.tour_id==='26/3025').id)).cards[0];
 f.setTime('2026-10-21T09:30:00Z');
 // The office merges 26/3025 into 26/2189 on the arrival side only: the Sheet leaves both out, with warnings.
 const half=await sync([],['26/2189: arrival and Wada PAX differ; excluded.','26/3025 (2026-10-24): no arrival found; excluded.']);
 assert.equal(half.status,200);assert.deepEqual(await stays(),{'26/2189':1,'26/3025':1});
 assert.equal((await f.scan(cardA.token)).data.status,'green');assert.equal((await f.scan(cardB.token)).data.status,'green');
 assert.match((await f.call('/settings')).data.sync.warnings[0],/Kept active .*26\/2189, 26\/3025/);
 // A tour gone from the Sheet altogether keeps its printed cards working too.
 await sync([],['26/2189: arrival and Wada PAX differ; excluded.']);assert.deepEqual(await stays(),{'26/2189':1,'26/3025':1});
 f.setTime('2026-10-21T16:30:00Z');assert.equal((await f.scan(cardB.token)).data.status,'green');
 // Switched off before this rule (as on 27 October): the next sync switches it back on.
 await f.db.prepare("UPDATE tours SET active=0 WHERE tour_id='26/3025'").run();
 await sync([{...a,pax:3}]);assert.deepEqual(await stays(),{'26/2189':1,'26/3025':1});
 // Once the Sheet is fixed, the tour syncs normally with its new details, and the note stays after an unchanged sync.
 await sync([{...a,pax:3}]);assert.match((await f.call('/settings')).data.sync.warnings.join(' '),/26\/3025 \(2026-10-21\): no longer in the Sheet; its 1 printed cards still work/);
 assert.equal((await f.call('/tours')).data.find(t=>t.tour_id==='26/2189').pax,3);
 }finally{await f.close();}
});

test('Cloudflare: stay dates, roles and CSRF block admission; every hour belongs to a meal',async()=>{
 const f=await fixture();try{
 const t=await f.tour(1),b=await f.issue(t.id);
 for(const [time,reason]of [['2026-10-20T09:30:00Z','before_arrival'],['2026-10-21T10:00:00Z','admitted'],['2026-10-21T15:00:00Z','already_scanned'],['2026-10-21T16:00:00Z','admitted'],['2026-10-24T20:59:00Z','admitted'],['2026-10-25T10:00:00Z','after_departure']]){f.setTime(time);assert.equal((await f.scan(b.cards[0].token)).data.reason,reason);}
 assert.equal((await f.call('/tours',undefined,'scanner')).status,401);
 assert.equal((await f.call('/scan',{code:'MW1:x',requestKey:randomUUID()},'scanner',{headers:{Origin:'https://other.test'}})).status,403);
 assert.equal((await f.scan('unknown')).data.reason,'unknown_card');
 }finally{await f.close();}
});

test('Cloudflare: archive pages records, clears in bounded chunks and respects the daily write allowance',async()=>{
 const f=await fixture();try{
 const t=await f.tour(2),b=await f.issue(t.id);
 const pdf=await makeLabels(b.cards,b.printer);
 assert.equal((await f.mf.dispatchFetch(`https://mawayid.test/api/batches/${b.id}/pdf`,{method:'POST',headers:{Cookie:f.cookies.admin,'Content-Type':'application/pdf'},body:pdf})).status,200);
 for(const c of b.cards)assert.equal((await f.scan(c.token)).data.status,'green');
 f.setTime('2026-10-22T04:00:00Z');assert.equal((await f.scan(b.cards[0].token)).data.status,'green');
 const status=await f.call('/archive?before=2026-10-22');assert.equal(status.status,200);
 assert.deepEqual(status.data.counts,{scans:2,meals:2,pdfs:0});assert.equal(status.data.cleanup.limit,40000);assert.equal(status.data.cleanup.used,0);
 assert.equal((await f.call('/archive?before=2026-10-23')).status,400);assert.equal((await f.call('/archive/clear',{before:''})).status,400);assert.equal((await f.call('/archive/clear',{})).status,400);assert.equal((await f.call('/archive',undefined,'scanner')).status,401);
 const page=await f.call('/archive/scans?before=2026-10-22&limit=1');assert.equal(page.data.rows.length,1);assert.ok(page.data.next);
 assert.equal((await f.call(`/archive/scans?before=2026-10-22&after=${page.data.next}`)).data.rows.length,1);
 assert.equal((await f.call('/archive/meals?before=2026-10-22')).data.rows.length,2);
 assert.equal((await f.call('/archive/prints?before=2026-10-22')).data.rows[0].labels,2);
 const cleared=await f.call('/archive/clear',{before:'2026-10-22'});assert.equal(cleared.status,200,JSON.stringify(cleared.data));
 assert.deepEqual(cleared.data.deleted,{scans:2,meals:2,pdfs:0});assert.equal(cleared.data.done,true);assert.ok(cleared.data.cleanup.used>=3);
 assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM scan_logs').first()).n,1);
 f.setTime('2026-10-25T04:00:00Z');
 assert.equal((await f.call('/archive/clear',{before:'2026-10-25'})).data.deleted.pdfs,1);
 assert.equal((await f.call(`/batches/${b.id}/pdf`)).status,410);
 assert.equal((await f.call('/batches')).data[0].printer_status,'pdf_cleared');assert.equal((await f.call('/tours')).data[0].batch_status,'pdf_cleared');
 await f.db.prepare("INSERT INTO settings VALUES('cleanupUsage',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(JSON.stringify({day:'2026-10-25',rowsWritten:35000})).run();
 const refused=await f.call('/archive/clear',{before:'2026-10-25'});assert.equal(refused.status,429);assert.match(refused.data.error,/allowance/);
 f.setTime('2026-10-26T04:00:00Z');assert.equal((await f.call('/archive/clear',{before:'2026-10-26'})).status,200);
 }finally{await f.close();}
});

test('Cloudflare capacity: 2,000 people, 6,000 green scans, four concurrent phones',async(t)=>{
 const f=await fixture();try{
 const tour=await f.tour(2000),cards=[];
 for(let n=0;n<20;n++){const batch=await f.issue(tour.id);assert.equal(batch.cards.length,100);cards.push(...batch.cards);assert.equal(batch.remaining,2000-cards.length);}
 assert.equal(new Set(cards.map(c=>c.token)).size,2000);
 const started=performance.now();
 for(const time of ['2026-10-21T04:00:00Z','2026-10-21T09:30:00Z','2026-10-21T16:30:00Z']){
 f.setTime(time);
 let next=0;await Promise.all(Array.from({length:4},async()=>{while(next<cards.length){const c=cards[next++];assert.equal((await f.scan(c.token)).data.status,'green');}}));
 }
 assert.equal((await f.db.prepare("SELECT COUNT(*) AS n FROM scan_logs WHERE reason='admitted'").first()).n,6000);
 const summary=(await f.call('/summary?date=2026-10-21')).data;assert.equal(summary.breakfast,2000);assert.equal(summary.lunch,2000);assert.equal(summary.dinner,2000);assert.equal(summary.scans,6000);
 t.diagnostic(`6,000 scans completed in ${((performance.now()-started)/1000).toFixed(1)} seconds in the local Cloudflare runtime; this excludes real network latency.`);
 }finally{await f.close();}
});

test('Cloudflare UI: failed PDF upload recovers the same cards through Print log',async()=>{
 const f=await fixture();let dom;
 const waitFor=async fn=>{for(let n=0;n<300;n++){if(await fn())return;await new Promise(r=>setTimeout(r,10));}throw Error('UI condition timed out');};
 try{
 await f.tour(1);
 dom=new JSDOM(readFileSync('public/index.html','utf8'),{url:'https://mawayid.test',runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window,d=w.document;w.Date=class extends Date{constructor(...args){super(...(args.length?args:['2026-10-21T04:00:00Z']));}};let failUpload=true;
 w.fetch=async(path,options={})=>{
  if(options.headers?.['Content-Type']==='application/pdf'&&failUpload){failUpload=false;return Response.json({error:'Test interrupted upload'},{status:503});}
  return f.mf.dispatchFetch(new URL(path,w.location.href).href,{...options,headers:{...options.headers,Cookie:f.cookies.admin,'X-Test-Time':'2026-10-21T04:00:00Z'}});
 };
 w.generateMawaidPdf=(cards,settings)=>makeLabels(cards,settings);
 const append=d.head.appendChild.bind(d.head);
 d.head.appendChild=element=>{const result=append(element);if(element.src.endsWith('/vendor/pdf.js'))queueMicrotask(()=>element.onload());return result;};
 w.eval(readFileSync('public/app.js','utf8'));
 await waitFor(()=>d.querySelector('.tour-check'));
 d.querySelector('#allTours').checked=true;d.querySelector('#allTours').dispatchEvent(new w.Event('change'));d.querySelector('#printSelected').click();
 await waitFor(()=>d.querySelector('#notice').textContent==='Test interrupted upload');
 const batch=await f.db.prepare('SELECT id FROM batches').first();
 assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM people').first()).n,1);
 w.location.hash='prints';await waitFor(()=>d.querySelector('.retry-print')?.textContent==='Finish PDF');
 d.querySelector('.retry-print').click();
 await waitFor(()=>d.querySelector('.retry-print')?.textContent==='Print PDF');
 assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM batches').first()).n,1);
 assert.equal((await f.call(`/batches/${batch.id}/pdf`)).status,200);
 }finally{dom?.window.close();await f.close();}
});

test('Cloudflare: add tour needs the full tour ID; an ID already in the app adds cards under it; Safari cards have no QR',async()=>{
 const f=await fixture();try{
 const base={office:'Walk-in',arrival:'2026-10-21',departure:'2026-10-24',pax:1};
 for(const tour_id of [undefined,' ','9','2026/9','26-9'])assert.equal((await f.call('/tours',{...base,tour_id})).status,400,String(tour_id));
 assert.match((await f.call('/tours',{...base,tour_id:'26/9',office:''})).data.error,/office name/);
 const listed=await f.call('/tours',{...base,tour_id:'26/9',its:'30412345'});assert.equal(listed.status,201);assert.equal(listed.data.shared,false);
 assert.deepEqual((await f.call('/tours?q=30412345')).data.map(t=>t.id),[listed.data.id]);
 // The same ID for overlapping dates, and for the same arrival, adds a stay under that ID; its office is filled in.
 const extra=await f.call('/tours',{tour_id:'26/9',pax:2,arrival:'2026-10-23',departure:'2026-10-26'}),same=await f.call('/tours',{...base,tour_id:' 26/9 '});
 assert.equal(extra.status,201);assert.equal(same.status,201);assert.deepEqual([extra.data.tour_id,extra.data.office,extra.data.shared],['26/9','Walk-in',true]);
 assert.deepEqual(await f.db.prepare('SELECT tour_id,shared_tour_id FROM tours WHERE id=?').bind(extra.data.id).first(),{tour_id:null,shared_tour_id:'26/9'});
 const issued=await f.issue(extra.data.id);assert.deepEqual(issued.cards.map(c=>c.tour_id),['26/9','26/9']);
 assert.deepEqual((await f.call('/tours?q=26/9')).data.map(t=>t.tour_id),['26/9','26/9','26/9']);
 f.setTime('2026-10-23T09:30:00Z');assert.equal((await f.scan(issued.cards[0].token)).data.status,'green');
 assert.deepEqual((await f.call('/logs?tour=26/9')).data.map(l=>l.display_tour),['26/9']);
 assert.deepEqual((await f.call('/summary/tours?date=2026-10-23')).data.map(t=>t.tour_id),['26/9','26/9','26/9']);
 const safari=await f.call('/safaris',{office:'Izan Caravan',arrival:'2026-10-21',departure:'2026-10-24',pax:12});assert.equal(safari.status,201);
 assert.equal((await f.call('/safaris',{})).status,201);assert.equal((await f.call('/safaris',{pax:-1})).status,400);
 assert.deepEqual((await f.call('/safaris?q=izan')).data.map(s=>s.id),[safari.data.id]);assert.equal((await f.call('/safaris')).data.length,2);
 assert.equal((await f.call('/safaris',undefined,'scanner')).status,401);
 assert.equal((await f.call('/labels',{tourIds:[safari.data.id],requestKey:randomUUID()})).status,404);
 }finally{await f.close();}
});

test('Cloudflare: migration 0002 keeps every tour, person, card and admission of a live database',async()=>{
 const f=await fixture({},MIGRATIONS.slice(0,1));try{
 await f.db.batch([`INSERT INTO tours(id,tour_id,office,arrival,departure,pax,created_at) VALUES('t1','26/1','A','2026-10-21','2026-10-24',2,'x'),('t2','26/2','B','2026-10-21','2026-10-24',1,'x')`,
  `INSERT INTO people VALUES('p1','t1',1),('p2','t1',2),('p3','t2',1)`,`INSERT INTO batches(id,created_at,kind,request_key) VALUES('b1','x','initial','k1'),('b2','y','replacement','k2')`,
  `INSERT INTO cards(id,person_id,batch_id,token_hash,created_at,revoked_at) VALUES('c1','p1','b1','h1','x','y'),('c2','p2','b1','h2','x',NULL),('c3','p3','b1','h3','x',NULL),('c4','p1','b2','h4','y',NULL)`,
  `INSERT INTO scan_logs(request_key,card_id,person_id,tour_id,person_no,date,meal,reason,scanned_at) VALUES('s1','c2','p2','t1',2,'2026-10-21','lunch','admitted','x')`].map(sql=>f.db.prepare(sql)));
 const snapshot=async()=>{const out={};for(const table of ['tours','people','cards','admissions','scan_logs'])out[table]=(await f.db.prepare(`SELECT rowid,* FROM ${table} ORDER BY rowid`).all()).results.map(({its,...row})=>row);return out;};
 const before=await snapshot();assert.equal(before.admissions.length,1);
 await f.db.batch(statements(MIGRATIONS[1]).map(sql=>f.db.prepare(sql)));
 assert.deepEqual(await snapshot(),before);assert.deepEqual((await f.db.prepare('PRAGMA foreign_key_check').all()).results,[]);
 for(const [sql,error] of [[`INSERT INTO people VALUES('p9','t1',5)`,/invalid_person_capacity/],[`INSERT INTO people VALUES('p8','missing',1)`,/invalid_person_capacity/],
  [`INSERT INTO cards(id,person_id,batch_id,token_hash,created_at) VALUES('c9','p2','b2','h9','z')`,/UNIQUE/],
  [`INSERT INTO tours(id,tour_id,office,arrival,departure,pax,created_at) VALUES('t5','26/1','A','2026-10-22','2026-10-26',1,'x')`,/overlapping_tour/]])await assert.rejects(f.db.prepare(sql).run(),error);
 await f.db.prepare(`INSERT INTO tours(id,tour_id,office,arrival,departure,pax,created_at) VALUES('t3',NULL,'C','2026-10-21','2026-10-24',1,'x'),('t4',NULL,'D','2026-10-21','2026-10-25',1,'x')`).run();
 }finally{await f.close();}
});

test('Cloudflare: cards from the original schema still scan once per meal after every migration',async()=>{
 const f=await fixture({},MIGRATIONS.slice(0,1));try{
 const token='T'.repeat(43),digest=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))).toString('base64');
 await f.db.batch([`INSERT INTO tours(id,tour_id,office,arrival,departure,pax,created_at) VALUES('t1','26/1','A','2026-10-21','2026-10-24',1,'x')`,`INSERT INTO people VALUES('p1','t1',1)`,
  `INSERT INTO batches(id,created_at,kind,request_key) VALUES('b1','x','initial','k1')`,`INSERT INTO cards(id,person_id,batch_id,token_hash,created_at) VALUES('c1','p1','b1','${digest}','x')`].map(sql=>f.db.prepare(sql)));
 for(const file of MIGRATIONS.slice(1))await f.db.batch(statements(file).map(sql=>f.db.prepare(sql)));
 f.setTime('2026-10-21T09:30:00Z');assert.equal((await f.scan(token)).data.status,'green');for(let n=0;n<2;n++)assert.equal((await f.scan(token)).data.reason,'already_scanned');
 assert.equal((await f.scan('unknown')).data.reason,'unknown_card');
 assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM scan_logs').first()).n,4);assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM admissions').first()).n,1);
 }finally{await f.close();}
});

test('Cloudflare: Safari sticker PDFs are saved in Print log and can be viewed and reprinted',async()=>{
 const f=await fixture();try{
 const a=(await f.call('/safaris',{office:'A',arrival:'2026-10-21',departure:'2026-10-24',pax:3})).data,b=(await f.call('/safaris',{})).data;
 const pdf=await makeSafariLabels([a,b],{widthMm:76.2,heightMm:50.8}),key=randomUUID();
 const save=(query,body=pdf)=>f.mf.dispatchFetch(`https://mawayid.test/api/safaris/print?${query}`,{method:'POST',headers:{Cookie:f.cookies.admin,'Content-Type':'application/pdf','X-Test-Time':'2026-10-21T04:00:00Z'},body}).then(async r=>({status:r.status,data:await r.json()}));
 const saved=await save(`requestKey=${key}&ids=${a.id},${b.id}`);assert.equal(saved.status,201,JSON.stringify(saved.data));
 assert.equal((await save(`requestKey=${key}&ids=${a.id},${b.id}`)).data.id,saved.data.id);
 assert.equal((await save(`requestKey=${randomUUID()}&ids=missing`)).status,404);assert.equal((await save(`requestKey=${randomUUID()}&ids=${a.id}`,'not a pdf')).status,400);
 const log=(await f.call('/batches')).data;assert.equal(log.length,1);assert.equal(log[0].kind,'safari');assert.equal(log[0].count,2);assert.equal(log[0].active_count,2);assert.equal(log[0].pdf_ready,1);
 const view=await f.call(`/batches/${saved.data.id}/pdf`);assert.equal(view.status,200);assert.deepEqual(view.data,new Uint8Array(pdf));
 const listed=(await f.call('/safaris')).data.find(s=>s.id===a.id);assert.equal(listed.batch_id,saved.data.id);assert.equal(listed.batch_status,'generated');
 assert.equal((await f.call(`/batches/${saved.data.id}/status`,{status:'printer_error'})).status,200);
 assert.equal((await f.call('/archive/prints?before=2026-10-21')).data.rows[0].labels,2);
 // Cleared only once every card in the job has ended: card A departs 24 October; the undated card counts from its print date.
 f.setTime('2026-10-25T04:00:00Z');assert.equal((await f.call('/archive/clear',{before:'2026-10-24'})).data.deleted.pdfs,0);
 assert.equal((await f.call('/archive/clear',{before:'2026-10-25'})).data.deleted.pdfs,1);assert.equal((await f.call(`/batches/${saved.data.id}/pdf`)).status,410);
 }finally{await f.close();}
});

test('Cloudflare: tours list keeps finished stays; Show and Sort by apply before the 1,000-row cap',async()=>{
 const f=await fixture();try{
 const done=await f.tour(1,{tour_id:'26/9',arrival:'2026-10-21',departure:'2026-10-22'});
 await f.tour(2,{tour_id:'26/10',arrival:'2026-10-25',departure:'2026-10-27'});await f.tour(1,{tour_id:'26/100',arrival:'2026-11-02',departure:'2026-11-04'});
 await f.issue(done.id);
 const tours=async query=>(await f.call(`/tours?${new URLSearchParams(query)}`)).data.map(t=>t.tour_id);
 assert.deepEqual(await tours({}),['26/100','26/10','26/9']);assert.deepEqual(await tours({sort:'oldest'}),['26/9','26/10','26/100']);
 assert.deepEqual(await tours({status:'printed'}),['26/9']);assert.deepEqual(await tours({status:'unprinted',q:'26/10'}),['26/100','26/10']);
 assert.deepEqual(await tours({sort:"x'; DROP TABLE tours; --",status:'other'}),['26/100','26/10','26/9']);
 const a=(await f.call('/safaris',{office:'A',arrival:'2026-10-21',departure:'2026-10-24'})).data;await f.call('/safaris',{office:'B',arrival:'2026-10-30',departure:'2026-11-01'});await f.call('/safaris',{office:'C'});
 const saved=await f.mf.dispatchFetch(`https://mawayid.test/api/safaris/print?requestKey=${randomUUID()}&ids=${a.id}`,{method:'POST',headers:{Cookie:f.cookies.admin,'Content-Type':'application/pdf','X-Test-Time':'2026-10-21T04:00:00Z'},body:await makeSafariLabels([a],{widthMm:76.2,heightMm:50.8})});
 assert.equal(saved.status,201);
 const safaris=async query=>(await f.call(`/safaris?${new URLSearchParams(query)}`)).data.map(s=>s.office);
 assert.deepEqual(await safaris({}),['B','A','C']);assert.deepEqual(await safaris({status:'printed'}),['A']);assert.deepEqual(await safaris({status:'unprinted',sort:'oldest'}),['B','C']);
 }finally{await f.close();}
});

test('Cloudflare: large history keeps scan and summary costs bounded; tour reads grow linearly',async(t)=>{
 const {tourList,scanLogQuery,gateCountQuery}=await import('../src/list-queries.js');
 const {SUMMARY_SQL}=await import('../src/summary.js');
 const {SCAN_SQL}=await import('../src/scan-query.js');
 const f=await fixture();try{
 const tours=Array.from({length:500},(_,i)=>({id:`large-t${i}`,tour_id:`large-${i}`}));
 await f.db.prepare(`INSERT INTO tours(id,tour_id,office,arrival,departure,pax,created_at)
 SELECT json_extract(value,'$.id'),json_extract(value,'$.tour_id'),'Load test','2026-10-21','2026-10-24',20,'x' FROM json_each(?)`).bind(JSON.stringify(tours)).run();
 await f.db.prepare("INSERT INTO batches(id,created_at,kind,request_key) VALUES('large-b','x','initial','large-b')").run();
 for(let chunk=0;chunk<20;chunk++){
  const people=Array.from({length:500},(_,n)=>{const i=chunk*500+n;return{id:`large-p${i}`,tour:`large-t${Math.floor(i/20)}`,n:i%20+1};});
  await f.db.prepare(`INSERT INTO people(id,tour_id,person_no) SELECT json_extract(value,'$.id'),json_extract(value,'$.tour'),json_extract(value,'$.n') FROM json_each(?)`).bind(JSON.stringify(people)).run();
  await f.db.prepare(`INSERT INTO cards(id,person_id,batch_id,token_hash,created_at) SELECT json_extract(value,'$.id'),json_extract(value,'$.id'),'large-b',json_extract(value,'$.id'),'x' FROM json_each(?)`).bind(JSON.stringify(people)).run();
 }
 await f.db.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<20000)
 INSERT INTO scan_logs(request_key,date,reason,scanned_at) SELECT 'history-'||i,'2026-10-20','unknown_card','x' FROM n`).run();
 const scans=[];
 for(const [key,meal] of [['load-first','breakfast'],['load-lunch','lunch'],['load-duplicate','lunch'],['load-dinner','dinner']]) {
   const r=await f.db.prepare(SCAN_SQL).bind(key,'2026-10-21','2026-10-21T04:00:00Z','large-p0',meal,0,0,'men',null,null,null).all();
   assert.equal(r.results[0].reason,key==='load-duplicate'?'already_scanned':'admitted');
   assert.ok(r.meta.rows_read<100,JSON.stringify(r.meta));assert.ok(r.meta.rows_written<=10,JSON.stringify(r.meta));scans.push(r.meta);
 }
 // A typed card number reads only the few people holding it, through people_sticker, among 10,000 cards.
 const {TYPED_SQL,typedParams}=await import('../src/sticker.js');
 await f.db.prepare("UPDATE people SET sticker_no=person_no,sticker_tour=substr(tour_id,8)").run();
 const typed=await f.db.prepare(TYPED_SQL).bind(...typedParams('07123')).all();
 assert.deepEqual(typed.results.map(r=>r.person_id),['large-p2466']);assert.ok(typed.meta.rows_read<20,JSON.stringify(typed.meta));
 const query=tourList(),list=await f.db.prepare(query.sql).all();
 assert.equal(list.results.length,500);assert.ok(list.meta.rows_read<150000,JSON.stringify(list.meta));
 const summary=await f.db.prepare(SUMMARY_SQL).bind('2026-10-21').all();
 assert.deepEqual(summary.results[0],{date:'2026-10-21',breakfast:1,lunch:1,dinner:1,other:0,scans:3});assert.ok(summary.meta.rows_read<=2);
 const logs=scanLogQuery({date:'2026-10-21'}),recent=await f.db.prepare(logs.sql).bind(...logs.params).all();assert.equal(recent.results.length,4);assert.ok(recent.meta.rows_read<40);
 // Men's and women's totals read only the chosen date, never the 20,000 older scans.
 const gates=gateCountQuery({date:'2026-10-21'}),byGate=await f.db.prepare(gates.sql).bind(...gates.params).all();
 assert.deepEqual(byGate.results.map(r=>[r.gate,r.admitted,r.declined]),[['men',3,1]]);assert.ok(byGate.meta.rows_read<40,JSON.stringify(byGate.meta));
 // A date without a counter still returns zeroes. Deleting old logs updates their stored totals.
 assert.equal((await f.call('/summary?date=2026-10-19')).data.scans,0);
 await f.db.prepare("DELETE FROM scan_logs WHERE date='2026-10-21'").run();assert.equal((await f.call('/summary?date=2026-10-21')).data.scans,0);
 // A gate phone downloads every current card once; each later poll reads only what changed since.
 const {offlineData}=await import('../src/offline.js');const reads=[];
 const q=async(sql,...args)=>{const r=await f.db.prepare(sql).bind(...args).all();reads.push(r.meta.rows_read);return r.results;};
 const full=await offlineData(q,new URL('https://x/'),{date:'2026-10-21'},'base64');
 assert.equal(full.cards.length,10000);assert.equal(full.tours.length,500);assert.equal(full.admissions.length,3);
 const fullReads=reads.splice(0).reduce((a,b)=>a+b,0);assert.ok(fullReads<60000,String(fullReads));
 const poll=await offlineData(q,new URL(`https://x/?cards=${full.cardCursor}&admissions=${full.admissionCursor}&date=2026-10-21`),{date:'2026-10-21'},'base64');
 assert.equal(poll.cards.length,0);assert.equal(poll.admissions.length,0);assert.equal(poll.tours,undefined);
 const pollReads=reads.splice(0).reduce((a,b)=>a+b,0);assert.ok(pollReads<20,String(pollReads));
 // A tour number typed for a card with no number reads only that tour's people, through people_sticker. When the guest
 // it was counted for scans their own card, the meal moves to another guest of the tour at a similar cost.
 const byTour=await f.db.prepare(SCAN_SQL).bind('load-tour','2026-10-21','2026-10-21T10:00:00Z','','lunch',0,0,'men','123','unknown_number','123').all();
 assert.deepEqual([byTour.results[0].reason,byTour.results[0].person_id,byTour.results[0].by_tour],['admitted','large-p2479',1]);
 assert.ok(byTour.meta.rows_read<200,JSON.stringify(byTour.meta));
 const own=await f.db.prepare(SCAN_SQL).bind('load-own','2026-10-21','2026-10-21T10:01:00Z','large-p2479','lunch',0,0,'men',null,null,null).all();
 assert.deepEqual([own.results[0].reason,own.results[0].by_tour],['admitted',null]);
 assert.ok(own.meta.rows_read<300&&own.meta.rows_written<=15,JSON.stringify(own.meta));
 assert.deepEqual((await f.db.prepare("SELECT person_id,by_tour FROM admissions WHERE date='2026-10-21' AND meal='lunch' AND person_id LIKE 'large-p24%' ORDER BY person_id").all()).results,
  [{person_id:'large-p2478',by_tour:1},{person_id:'large-p2479',by_tour:0}]);
 // The next poll carries the guest's own meal as new, and today's tour-number meals in full, read through their index.
 const after=await offlineData(q,new URL(`https://x/?cards=${full.cardCursor}&admissions=${full.admissionCursor}&date=2026-10-21`),{date:'2026-10-21'},'base64');
 assert.deepEqual([after.admissions,after.tourAdmissions],[[['large-p2479','lunch',null]],[['large-p2478','lunch',null]]]);
 const tourPollReads=reads.splice(0).reduce((a,b)=>a+b,0);assert.ok(tourPollReads<20,String(tourPollReads));
 // Public status checks are safe even if the database binding would throw on any I/O.
 const {respond}=await import('../cloudflare/worker.js');
 const status=await respond(new Request('https://mawayid.test/api/service'),{...config,DB:{prepare(){throw Error('Unexpected D1 read');}}},()=>new Date('2026-10-21T04:00:00Z'));
 assert.equal(status.status,200);assert.equal((await status.json()).meal,'breakfast');
 t.diagnostic(JSON.stringify({dataset:{tours:500,cards:10000,old_scans:20000},tour_rows_read:list.meta.rows_read,offline_full_rows_read:fullReads,offline_poll_rows_read:pollReads,summary_rows_read:summary.meta.rows_read,scans:scans.map(m=>({read:m.rows_read,written:m.rows_written}))}));
 }finally{await f.close();}
});

test('Cloudflare: migration backfills legacy scans without altering logs or meal history',async()=>{
 const f=await fixture({},MIGRATIONS.slice(0,3));try{
 await f.db.prepare(`INSERT INTO scan_logs(request_key,date,meal,reason,scanned_at) VALUES('legacy1','2026-10-20',NULL,'admitted','x'),('legacy2','2026-10-20',NULL,'admitted','x'),('declined','2026-10-20',NULL,'unknown_card','x')`).run();
 const before=(await f.db.prepare('SELECT * FROM scan_logs').all()).results;
 for(const file of MIGRATIONS.slice(3))await f.db.batch(statements(file).map(sql=>f.db.prepare(sql)));
 // 0005 only adds the offline flag, which is 0 for every earlier scan; 0006 adds the scanner, 0008 the typed card
 // number and 0009 the tour-number mark, all NULL for earlier scans.
 assert.deepEqual((await f.db.prepare('SELECT * FROM scan_logs').all()).results,before.map(r=>({...r,offline:0,gate:null,typed_code:null,by_tour:null,guests:null})));
 const counts=(await f.call('/summary?date=2026-10-20')).data;
 const {gates,...totals}=counts;
 assert.deepEqual(totals,{date:'2026-10-20',breakfast:0,lunch:0,dinner:0,other:2,scans:2});
 // Scans from before the scanner split have none recorded, and the split still adds up to the total.
 assert.deepEqual([gates.men.scans,gates.women.scans,gates.none.other,gates.none.scans],[0,0,2,2]);
 assert.deepEqual((await f.db.prepare('PRAGMA foreign_key_check').all()).results,[]);
 }finally{await f.close();}
});

test('Cloudflare: stays end on departure, offline scans, the phone card list and the tour report',async()=>{
 const f=await fixture();try{
 const t=await f.tour(2),b=await f.issue(t.id),[one,two]=b.cards;
 // The phone's list holds base64 card hashes and no office names.
 const full=(await f.call('/scanner/data',undefined,'scanner')).data;
 assert.equal(full.hash,'base64');assert.deepEqual(full.cards.map(c=>c[0]).sort(),[await hash(one.token),await hash(two.token)].sort());assert.ok(!JSON.stringify(full).includes('Test office'));
 assert.equal(full.extensions,undefined);
 // Extending a stay is no longer offered.
 assert.equal((await f.call(`/tours/${t.id}/extensions`,{date:'2026-10-25',meals:'lunch'})).status,404);
 f.setTime('2026-10-24T10:00:00Z');const green=await f.scan(one.token);assert.equal(green.data.status,'green');
 const dup=await f.scan(one.token);assert.equal(dup.data.reason,'already_scanned');assert.equal(dup.data.firstScannedAt,green.data.scanned_at);
 f.setTime('2026-10-25T10:00:00Z');const ended=await f.scan(one.token);assert.deepEqual([ended.data.reason,ended.data.message],['after_departure','Stay has ended']);
 // An offline phone's lunch scan from yesterday is counted for yesterday.
 const offline=await f.call('/scan',{code:'MW1:'+two.token,requestKey:randomUUID(),offlineAt:'2026-10-24T09:30:00Z',offlineStatus:'green'},'scanner');
 assert.deepEqual([offline.data.reason,offline.data.date,offline.data.meal,offline.data.offline],['admitted','2026-10-24','lunch',1]);
 const declined=await f.call('/scan',{code:'MW1:'+two.token,requestKey:randomUUID(),offlineAt:'2026-10-21T09:30:00Z',offlineStatus:'green'},'scanner');assert.equal(declined.status,400);
 const report=(await f.call('/summary/tours?date=2026-10-24')).data;
 assert.deepEqual(report.map(r=>[r.tour_id,r.breakfast,r.lunch,r.dinner]),[['26/1',0,2,0]]);
 assert.equal((await f.call('/summary?date=2026-10-24')).data.lunch,2);
 assert.equal((await f.call('/archive/extensions?before=2026-10-25')).status,404);
 }finally{await f.close();}
});

test('Cloudflare: scans record the men’s or women’s scanner and the scan log counts each',async()=>{
 const f=await fixture();try{
 const t=await f.tour(2),b=await f.issue(t.id);f.setTime('2026-10-21T09:30:00Z');
 const scan=(token,gate)=>f.call('/scan',{code:'MW1:'+token,requestKey:randomUUID(),gate},'scanner');
 assert.equal((await scan(b.cards[0].token,'men')).data.gate,'men');assert.equal((await scan(b.cards[1].token,'women')).data.gate,'women');
 assert.equal((await scan(b.cards[1].token,'men')).data.reason,'already_scanned');
 assert.equal((await scan('x','women-gate')).status,400);
 const counts=(await f.call('/logs/gates?date=2026-10-21')).data;
 assert.deepEqual([counts.men.admitted,counts.men.declined,counts.women.admitted,counts.women.lunch,counts.none.scans],[1,1,1,1,0]);
 assert.deepEqual((await f.call('/logs?date=2026-10-21&gate=men')).data.map(r=>r.reason),['already_scanned','admitted']);
 assert.equal((await f.call('/logs/gates?date=2026-10-21',undefined,'scanner')).status,401);
 const summary=(await f.call('/summary?date=2026-10-21')).data;
 assert.deepEqual([summary.lunch,summary.gates.men.lunch,summary.gates.women.lunch,summary.gates.none.scans],[2,1,1,0]);
 assert.deepEqual((await f.call('/summary/tours?date=2026-10-21&gate=women')).data.map(t=>[t.tour_id,t.lunch]),[['26/1',1]]);
 assert.deepEqual((await f.call('/summary/tours?date=2026-10-21')).data.map(t=>[t.tour_id,t.lunch]),[['26/1',2]]);
 }finally{await f.close();}
});

test('Cloudflare: cards are numbered when printed and a typed number is checked like the QR',async(ctx)=>{
 const f=await fixture();try{
 const t=await f.tour(2),b=await f.issue(t.id);
 // The sealed manifest the printing computer draws from carries each card's number.
 assert.deepEqual(b.cards.map(c=>[c.sticker_no,c.sticker_tour]),[[1,'1'],[2,'1']]);
 assert.deepEqual((await f.call(`/batches/${b.id}/manifest`)).data.cards.map(c=>c.sticker_no),[1,2]);
 // Lost cards added under the same tour ID while it is staying continue the numbers.
 const extra=await f.tour(1,{office:'',arrival:'2026-10-22'}),e=await f.issue(extra.id);
 assert.deepEqual(e.cards.map(c=>[c.person_no,c.sticker_no]),[[1,3]]);
 f.setTime('2026-10-22T10:00:00Z');
 const typed=(number,extra={})=>f.call('/scan',{number,requestKey:randomUUID(),...extra},'scanner');
 const green=await typed('031',{gate:'men'});
 assert.deepEqual([green.data.status,green.data.reason,green.data.person_id,green.data.typed_code],['green','admitted',e.cards[0].person_id,'031']);
 assert.equal((await f.scan(e.cards[0].token)).data.reason,'already_scanned');
 assert.equal((await typed('041')).data.reason,'unknown_number');assert.equal((await typed('x')).status,400);
 // Gate phones get each card's number for checking offline.
 const list=(await f.call('/scanner/data',undefined,'scanner')).data;
 assert.deepEqual(list.cards.map(c=>c.slice(5,7)).sort(),[[1,'1'],[2,'1'],[3,'1']]);
 // Two computers printing for the same tour at the same moment never print the same number: a job that would is
 // refused as a whole (409) and prints correctly when tried again.
 const stays=[];for(let n=0;n<4;n++)stays.push(await f.tour(3,{office:'',arrival:'2026-10-23'}));
 const jobs=await Promise.all(stays.map(s=>f.call('/labels',{tourIds:[s.id],requestKey:randomUUID()})));
 assert.ok(jobs.every(j=>[201,409].includes(j.status)),JSON.stringify(jobs.map(j=>j.status)));
 for(const [n,job] of jobs.entries())if(job.status===409){assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM people WHERE tour_id=?').bind(stays[n].id).first()).n,0,'nothing from a refused job is kept');await f.issue(stays[n].id);}
 const all=(await f.db.prepare("SELECT sticker_no FROM people WHERE sticker_tour='1' ORDER BY sticker_no").all()).results.map(r=>r.sticker_no);
 assert.deepEqual(all,Array.from({length:15},(_,i)=>i+1),'every overlapping card has its own number');
 // The database itself refuses a duplicate.
 const spare=await f.tour(1,{office:'',arrival:'2026-10-23'});
 await assert.rejects(f.db.prepare("INSERT INTO people(id,tour_id,person_no,sticker_no,sticker_tour) VALUES('rival',?,1,4,'1')").bind(spare.id).run(),/duplicate_sticker_no/);
 ctx.diagnostic(JSON.stringify(jobs.map(j=>j.status)));
 }finally{await f.close();}
});

test('Cloudflare: a tour whose cards were voided shows for printing again; new cards keep the numbers and meals',async()=>{
 const f=await fixture();try{
 const t=await f.tour(3),first=await f.issue(t.id);
 f.setTime('2026-10-21T10:00:00Z');
 assert.equal((await f.scan(first.cards[0].token)).data.reason,'admitted');
 const listed=async()=>(await f.call('/tours?status=unprinted')).data;
 assert.equal((await listed()).length,0);
 // Voiding is done in the database: every card of the tour is revoked.
 await f.db.prepare("UPDATE cards SET revoked_at=? WHERE revoked_at IS NULL AND person_id IN (SELECT id FROM people WHERE tour_id=?)").bind('2026-10-21T10:01:00Z',t.id).run();
 assert.equal((await f.scan(first.cards[1].token)).data.reason,'replaced_card');
 const waiting=await listed();
 assert.deepEqual(waiting.map(r=>[r.id,r.issued,r.pax]),[[t.id,0,3]]);
 const before=(await f.call('/scanner/data',undefined,'scanner')).data;
 const again=await f.issue(t.id);
 assert.deepEqual(again.cards.map(c=>[c.person_id,c.person_no,c.sticker_no,c.sticker_tour]),first.cards.map(c=>[c.person_id,c.person_no,c.sticker_no,c.sticker_tour]));
 assert.equal(again.remaining,0);
 assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM people WHERE tour_id=?').bind(t.id).first()).n,3);
 // The guest who ate lunch on the old card has had lunch; the others are let in on their new cards; old QRs stay red.
 assert.equal((await f.scan(again.cards[0].token)).data.reason,'already_scanned');
 assert.equal((await f.scan(again.cards[1].token)).data.reason,'admitted');
 assert.equal((await f.scan(first.cards[2].token)).data.reason,'replaced_card');
 assert.equal((await f.call('/scan',{number:'031',requestKey:randomUUID()},'scanner')).data.reason,'admitted');
 // A phone's next poll brings the new cards for the same people, which marks the old ones replaced on the phone.
 const poll=(await f.call(`/scanner/data?cards=${before.cardCursor}&tours=1`,undefined,'scanner')).data;
 assert.deepEqual(poll.cards.map(c=>c[1]).sort(),first.cards.map(c=>c.person_id).sort());
 assert.equal((await f.call('/labels',{tourIds:[t.id],requestKey:randomUUID()})).status,400);
 // A voided tour with room for more guests prints the voided guests' cards and then the new guests'.
 const u=await f.tour(2,{tour_id:'26/2'}),one=await f.call('/labels',{tourIds:[u.id],requestKey:randomUUID()});
 await f.db.prepare("UPDATE cards SET revoked_at='x' WHERE id IN (SELECT c.id FROM cards c JOIN people p ON p.id=c.person_id WHERE p.tour_id=? AND p.person_no=1)").bind(u.id).run();
 await f.db.prepare('UPDATE tours SET pax=3 WHERE id=?').bind(u.id).run();
 const mixed=await f.issue(u.id);
 assert.deepEqual(mixed.cards.map(c=>[c.person_no,c.sticker_no]),[[1,1],[3,3]]);
 assert.equal(mixed.cards[0].person_id,one.data.cards[0].person_id);
 }finally{await f.close();}
});
test('Cloudflare: migration 0008 numbers people printed earlier without touching their stays',async()=>{
 const f=await fixture({},MIGRATIONS.slice(0,7));try{
 await f.db.batch([`INSERT INTO tours(id,tour_id,shared_tour_id,office,arrival,departure,pax,created_at) VALUES('sheet','26/5253',NULL,'A','2026-10-21','2026-10-24',2,'x'),('shared',NULL,'26/5253','A','2026-10-21','2026-10-24',1,'x'),('legacy','2938',NULL,'A','2026-10-21','2026-10-24',1,'x'),('named','MAIMOON TOUR',NULL,'A','2026-10-21','2026-10-24',1,'x'),('short','26/5',NULL,'A','2026-10-21','2026-10-24',1,'x')`,
  `INSERT INTO people(id,tour_id,person_no) VALUES('s1','sheet',1),('s2','sheet',2),('x1','shared',1),('l1','legacy',1),('n1','named',1),('h1','short',1)`].map(sql=>f.db.prepare(sql)));
 const before=(await f.db.prepare('SELECT * FROM tours ORDER BY id').all()).results;
 await f.db.batch(statements('0008_card_numbers.sql').map(sql=>f.db.prepare(sql)));
 assert.deepEqual((await f.db.prepare('SELECT id,sticker_no,sticker_tour FROM people ORDER BY id').all()).results,
  [{id:'h1',sticker_no:1,sticker_tour:'5'},{id:'l1',sticker_no:1,sticker_tour:'2938'},{id:'n1',sticker_no:null,sticker_tour:null},{id:'s1',sticker_no:1,sticker_tour:'5253'},{id:'s2',sticker_no:2,sticker_tour:'5253'},{id:'x1',sticker_no:null,sticker_tour:null}]);
 assert.deepEqual((await f.db.prepare('SELECT * FROM tours ORDER BY id').all()).results,before);
 assert.deepEqual((await f.db.prepare('PRAGMA foreign_key_check').all()).results,[]);
 }finally{await f.close();}
});

test('Cloudflare: a tour arriving in Karbala at night, on the next day\'s Pehli, eats dinner the day it arrives (NKERP)',async()=>{
 // NKERP as it answered for 26/2291 on 20 November 2026: Karbala arrival 8:45 pm, departure 25 November.
 const visit={Id:59519000,TourId:428790700,ArrivalDate:'2026-11-20T20:45:00',DepartureDate:'2026-11-25T08:00:00',Tour:{ReferenceNo:'NKERP/TOUR/2026/2291',PaxCount:2,EntryPortName:'Saffan',TransportItinerary:[{ArrivalDateTimeZone:'2026-11-20T20:45:00'}]}};
 let nkerpUp=true;const seen=[];
 const nkerp=async request=>{
  const path=new URL(request.url).pathname;seen.push(path);
  if(!nkerpUp)return new Response('down',{status:503});
  if(path.endsWith('/api/accounts/Login'))return Response.json({ReturnStatus:true,IsAuthenicated:true,UserId:77,Role:'13'},{headers:{'Set-Cookie':'.ASPXAUTH=abc; path=/'}});
  if(!(request.headers.get('Cookie')||'').includes('.ASPXAUTH=abc'))return new Response('expired',{status:401});
  if(path.includes('GetSectionIdByGroupId'))return Response.json({});
  const rows=path.endsWith('getReleasedTours')?[visit]:[];return Response.json({lstMufiquaFinalInZSDTO:rows,TotalRows:rows.length});
 };
 const f=await fixture({NKERP_LOGIN_ID:'id',NKERP_PASSWORD:'pw'},MIGRATIONS,nkerp);try{
 const source={spreadsheetId:'12JRDK0EmTyO7d07FsOEtp1VHvZg2WGO2HrVLcENEWUE',tab:'Tours'};
 const sync=tours=>f.call('/sync/tours',{...source,tours},'none',{headers:{Authorization:`Bearer ${config.SYNC_TOKEN}`}});
 const pehli={tour_id:'26/2291',office:'FH Mumbai',arrival:'2026-11-21',departure:'2026-11-25',pax:2};
 f.setTime('2026-11-20T10:00:00Z');
 // Before NKERP has been read, the Sheet's Pehli is the arrival: the bug this fixes.
 assert.equal((await sync([pehli])).status,200);
 const stay=(await f.call('/tours?date=')).data.find(t=>t.tour_id==='26/2291');assert.equal(stay.arrival,'2026-11-21');
 const cards=(await f.issue(stay.id)).cards;
 f.setTime('2026-11-20T17:00:00Z');assert.equal((await f.scan(cards[0].token)).data.reason,'before_arrival');
 // The ten-minute job reads NKERP, moves the stay to its arrival day at once (even if the Sheet is not syncing), and asks
 // the Sheet to sync again.
 const worker=await f.mf.getWorker();
 await worker.scheduled({scheduledTime:new Date('2026-11-20T17:00:00Z'),cron:'*/10 * * * *'});
 const stored=JSON.parse((await f.db.prepare("SELECT value FROM settings WHERE key='nkerp'").first()).value);
 assert.deepEqual(stored.visits,[['26/2291','2026-11-20T20:45','2026-11-25','Saffan']]);
 // Arrival slips read each tour's route with the list; the ordinary list does not carry it.
 assert.deepEqual((await f.call('/tours?arrival=2026-11-20&routes=1')).data.map(t=>[t.tour_id,t.office,t.pax,t.route]),[['26/2291','FH Mumbai',2,'Saffan']]);
 assert.ok(!('route' in (await f.call('/tours?arrival=2026-11-20')).data[0]));
 assert.equal(JSON.parse((await f.db.prepare("SELECT value FROM settings WHERE key='syncRequestedAt'").first()).value),'2026-11-20T17:00:00.000Z');
 assert.ok(seen.some(p=>p.endsWith('/api/accounts/Login')));
 const sealed=(await f.db.prepare("SELECT value FROM settings WHERE key='nkerpSession'").first()).value;assert.equal(sealed.includes('abc'),false);
 assert.deepEqual((await f.call('/settings')).data.nkerpMoved.stays,['26/2291 arrived 2026-11-20 20:45; moved from 2026-11-21 to 2026-11-20']);
 assert.equal((await f.scan(cards[0].token)).data.status,'green');
 // The Sheet's next sync agrees: same stay, same cards, nothing to change.
 assert.equal((await sync([pehli])).data.changedTours,0);
 const moved=(await f.call('/tours?date=')).data.filter(t=>t.tour_id==='26/2291');
 assert.deepEqual(moved.map(t=>[t.id,t.arrival,t.departure,t.pax]),[[stay.id,'2026-11-20','2026-11-25',2]]);
 assert.equal((await f.scan(cards[1].token)).data.reason,'admitted');
 const settings=(await f.call('/settings')).data;
 assert.deepEqual(settings.sync.corrected,['26/2291 arrived 2026-11-20 20:45; Sheet Pehli 2026-11-21']);
 assert.equal(settings.nkerp.visits,1);assert.equal(settings.nkerp.configured,true);assert.equal(settings.nkerpError,null);
 // The next run reuses the session (no sign-in); unchanged arrivals do not ask the Sheet again.
 const logins=seen.filter(p=>p.endsWith('/api/accounts/Login')).length;
 await worker.scheduled({scheduledTime:new Date('2026-11-20T17:10:00Z'),cron:'*/10 * * * *'});
 assert.equal(seen.filter(p=>p.endsWith('/api/accounts/Login')).length,logins);
 assert.equal(JSON.parse((await f.db.prepare("SELECT value FROM settings WHERE key='syncRequestedAt'").first()).value),'2026-11-20T17:00:00.000Z');
 assert.equal((await sync([pehli])).data.changedTours,0);
 // A stay that would overlap another stay of the same tour ID is not moved by the job.
 await f.db.prepare("INSERT INTO tours(id,tour_id,office,arrival,departure,pax,source,source_key,created_at,active) VALUES('prev','26/4000','X','2026-11-15','2026-11-20',1,'sheets','k1','2026-11-01',1),('next','26/4000','X','2026-11-21','2026-11-25',1,'sheets',?,'2026-11-01',1)").bind(`${source.spreadsheetId}|Tours|26/4000|2026-11-21`).run();
 visit.Tour.ReferenceNo='NKERP/TOUR/2026/4000';
 await worker.scheduled({scheduledTime:new Date('2026-11-20T17:15:00Z'),cron:'*/10 * * * *'});
 assert.equal((await f.db.prepare("SELECT arrival FROM tours WHERE id='next'").first()).arrival,'2026-11-21');
 assert.equal((await f.db.prepare("SELECT value FROM settings WHERE key='nkerpError'").first()),null);
 // A tour with no cards printed also starts on the arrival day, under the Sheet's source key.
 visit.Tour.ReferenceNo='NKERP/TOUR/2026/3545';visit.ArrivalDate='2026-11-20T21:05:00';
 await worker.scheduled({scheduledTime:new Date('2026-11-20T17:20:00Z'),cron:'*/10 * * * *'});
 await sync([pehli,{...pehli,tour_id:'26/3545',pax:4}]);
 const fresh=(await f.db.prepare("SELECT arrival,source_key FROM tours WHERE tour_id='26/3545'").first());
 assert.deepEqual(fresh,{arrival:'2026-11-20',source_key:`${source.spreadsheetId}|Tours|26/3545|2026-11-21`});
 // 26/2291 is gone from NKERP's answer now: its printed cards keep the arrival day they were moved to.
 assert.equal((await f.db.prepare("SELECT arrival FROM tours WHERE tour_id='26/2291'").first()).arrival,'2026-11-20');
 // NKERP down: the last good arrivals stay in use and Settings shows the failure.
 nkerpUp=false;await worker.scheduled({scheduledTime:new Date('2026-11-20T17:30:00Z'),cron:'*/10 * * * *'});
 const down=(await f.call('/settings')).data;assert.match(down.nkerpError.message,/HTTP 503/);assert.equal(down.nkerp.visits,1);
 await sync([pehli,{...pehli,tour_id:'26/3545',pax:5}]);
 assert.equal((await f.db.prepare("SELECT arrival FROM tours WHERE tour_id='26/3545'").first()).arrival,'2026-11-20');
 }finally{await f.close();}
});

test('Cloudflare: without NKERP secrets the job does nothing and Sheet arrivals are used',async()=>{
 const f=await fixture();try{
 const worker=await f.mf.getWorker();await worker.scheduled({scheduledTime:new Date('2026-11-20T17:00:00Z'),cron:'*/10 * * * *'});
 assert.equal(await f.db.prepare("SELECT value FROM settings WHERE key IN ('nkerp','nkerpError')").first(),null);
 assert.equal((await f.call('/settings')).data.nkerp.configured,false);
 }finally{await f.close();}
});

// Guests turned away live (20–23 November 2026) although their tour was in Karbala; see test/false-red.test.js.
test('Cloudflare: a guest is let in while another stay of the tour puts it in Karbala; mistyped numbers are found',async()=>{
 const f=await fixture();try{
 const december=await f.tour(3,{tour_id:'26/3449',arrival:'2026-12-17',departure:'2026-12-22'});await f.issue(december.id);
 const typed=number=>f.call('/scan',{number,requestKey:randomUUID()},'scanner');
 f.setTime('2026-10-22T10:00:00Z');
 // NKERP having the tour here is not enough: it is used only to move a stay off a late Pehli.
 await f.db.prepare("INSERT INTO settings(key,value) VALUES('nkerp',?)").bind(JSON.stringify({visits:[['26/3449','2026-10-20T15:10','2026-10-24']]})).run();
 assert.equal((await typed('013449')).data.reason,'before_arrival');
 // The leading zero left off: 23500 for card 023500, of a stay covering the day.
 const current=await f.tour(2,{tour_id:'26/3500'});await f.issue(current.id);
 const r=await typed('23500');assert.deepEqual([r.data.status,r.data.reason,r.data.typed_code],['green','admitted','23500']);
 assert.equal((await typed('023500')).data.reason,'already_scanned');
 f.setTime('2026-10-25T10:00:00Z');
 // Another active stay under the same tour ID covering the day lets the December card in.
 await f.call('/tours',{tour_id:'26/3449',office:'',arrival:'2026-10-25',departure:'2026-10-27',pax:1});
 assert.deepEqual([(await typed('013449')).data.status,(await typed('023449')).data.reason],['green','admitted']);
 const stay=(await f.call('/scanner/data',undefined,'scanner')).data.tours.find(t=>t[0]===december.id);
 assert.deepEqual(stay[5],[['2026-10-25','2026-10-27'],['2026-12-17','2026-12-22']]);
 }finally{await f.close();}
});

test('Cloudflare: the Apps Script reports a sync it could not finish, and Settings shows it',async()=>{
 const f=await fixture();try{
 assert.equal((await f.call('/sync/error',{message:'x'},'none',{headers:{Authorization:'Bearer wrong'}})).status,401);
 assert.equal((await f.call('/sync/error',{message:'Source columns do not match the arrival/departure headers'},'none',{headers:{Authorization:`Bearer ${config.SYNC_TOKEN}`}})).status,200);
 assert.match((await f.call('/settings')).data.syncError.message,/^Google Sheet: Source columns do not match/);
 }finally{await f.close();}
});

// The whole path a late arrival takes, with the real scanner page (public/app.js) on a phone that is offline at the gate:
// the Sheet places the tour on the next day's Pehli, the ten-minute job reads NKERP on the server and moves the stay to
// the day it reached Karbala, the phone's minute poll brings the moved day into its own copy, and that copy lets the
// guests in at dinner with no connection. The phone never contacts NKERP.
test('Cloudflare: a late arrival moved off the next day’s Pehli eats dinner on an offline phone, from the phone’s own copy',async()=>{
 const visit={Id:1,TourId:2,ArrivalDate:'2026-11-20T20:45:00',DepartureDate:'2026-11-25T08:00:00',Tour:{ReferenceNo:'NKERP/TOUR/2026/2291',PaxCount:3}};
 const nkerpCalls=[];
 const nkerp=async request=>{
  const path=new URL(request.url).pathname;nkerpCalls.push(path);
  if(path.endsWith('/api/accounts/Login'))return Response.json({ReturnStatus:true,IsAuthenicated:true,UserId:77,Role:'13'},{headers:{'Set-Cookie':'.ASPXAUTH=abc; path=/'}});
  if(path.includes('GetSectionIdByGroupId'))return Response.json({});
  const rows=path.endsWith('getReleasedTours')?[visit]:[];return Response.json({lstMufiquaFinalInZSDTO:rows,TotalRows:rows.length});
 };
 const f=await fixture({NKERP_LOGIN_ID:'id',NKERP_PASSWORD:'pw'},MIGRATIONS,nkerp);let dom;try{
 let now='2026-11-20T10:00:00Z';const at=value=>{now=value;f.setTime(value);};at(now);
 // 1. The Sheet lists 26/2291 on 21 November's Pehli; its cards are printed.
 const source={spreadsheetId:'12JRDK0EmTyO7d07FsOEtp1VHvZg2WGO2HrVLcENEWUE',tab:'Tours'};
 assert.equal((await f.call('/sync/tours',{...source,tours:[{tour_id:'26/2291',office:'FH Mumbai',arrival:'2026-11-21',departure:'2026-11-25',pax:3}]},'none',{headers:{Authorization:`Bearer ${config.SYNC_TOKEN}`}})).status,200);
 const stay=(await f.call('/tours?date=')).data.find(t=>t.tour_id==='26/2291');const {cards}=await f.issue(stay.id);
 // 2. A gate phone opens the scanner (the real page) and keeps its own copy of the cards and stays.
 const html=readFileSync('public/index.html','utf8'),js=readFileSync('public/app.js','utf8'),phoneRequests=[];let offline=false;
 dom=new JSDOM(html,{url:'https://mawayid.test/scanner',runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window,d=w.document;
 w.Date=class extends Date{constructor(...args){super(...(args.length?args:[now]));}};
 Object.defineProperty(w.crypto,'subtle',{value:globalThis.crypto.subtle});w.TextEncoder=TextEncoder;
 w.fetch=async(url,options={})=>{
  const target=new URL(url,w.location.href);phoneRequests.push(target.href);
  if(offline)throw new TypeError('Failed to fetch');
  if(options.method==='HEAD')return{ok:false,status:404,headers:{get:()=>null}};
  const res=await f.mf.dispatchFetch(target.href,{method:options.method||'GET',headers:{...(options.headers||{}),'X-Test-Time':now},body:options.body});
  const body=await res.text();return{ok:res.ok,status:res.status,json:async()=>JSON.parse(body)};
 };
 w.HTMLDialogElement.prototype.showModal=function(){};w.eval(js);
 const waitFor=async(fn,what)=>{for(let n=0;n<300;n++){if(fn())return;await new Promise(r=>setTimeout(r,10));}throw new Error(`timed out: ${typeof what==='function'?what():what}`);};
 const copy=()=>JSON.parse(w.localStorage.getItem('mawaidScannerData')||'null');
 await waitFor(()=>copy()?.tours?.[stay.id],'first download');
 assert.deepEqual(copy().tours[stay.id].slice(0,2),['2026-11-21','2026-11-25'],'the Sheet’s Pehli, before NKERP is read');
 assert.equal(Object.keys(copy().cards).length,3);
 const shown=()=>d.querySelector('#scanResult');
 const check=async(value,typed=false)=>{
  shown().className='scan-result';
  if(typed){d.querySelector('#cardNumber').value=value;d.querySelector('#numberScan').dispatchEvent(new w.Event('submit',{cancelable:true}));}
  else{d.querySelector('#manualCode').value=value;d.querySelector('#manualScan').dispatchEvent(new w.Event('submit',{cancelable:true}));}
  await waitFor(()=>/green|red/.test(shown().className),()=>`scan result for ${value}: "${shown().className}" ${shown().textContent}`);const result=[shown().className.includes('green')?'green':'red',shown().textContent];
  await new Promise(r=>setTimeout(r,1900));return result;
 };
 // 3. Without the NKERP move this is the bug: offline at dinner on the arrival evening, the phone's copy says tomorrow.
 at('2026-11-20T16:00:00Z');offline=true;
 const before=await check(`MW1:${cards[0].token}`);
 assert.equal(before[0],'red');assert.match(before[1],/Arrival date has not started.*Checked offline/);
 // 4. The server's ten-minute job reads NKERP (8:45 pm arrival) and moves the stay to 20 November.
 offline=false;at('2026-11-20T17:00:00Z');
 await (await f.mf.getWorker()).scheduled({scheduledTime:new Date(now),cron:'*/10 * * * *'});
 assert.equal((await f.db.prepare('SELECT arrival FROM tours WHERE id=?').bind(stay.id).first()).arrival,'2026-11-20');
 // 5. The phone's next minute poll (here: the page coming back into view) brings the moved day into its copy.
 d.dispatchEvent(new w.Event('visibilitychange'));
 await waitFor(()=>copy().tours[stay.id][0]==='2026-11-20','moved arrival on the phone');
 assert.deepEqual(copy().tours[stay.id].slice(0,4),['2026-11-20','2026-11-25',3,1]);
 await waitFor(()=>JSON.parse(w.localStorage.getItem('mawaidScanQueue')).length===0,'earlier offline scan sent');
 // 6. The Wi-Fi drops again. The guests arrive at 9:00 pm Karbala time and are checked from the phone's copy alone:
 // the card that was turned away earlier, another by QR, and the third by its typed card number.
 // (A USB scanner's repeat of the same code within 3 s is ignored, so the guest turned away earlier comes back later.)
 await new Promise(r=>setTimeout(r,3100));
 at('2026-11-20T18:00:00Z');offline=true;
 const sent=phoneRequests.length;
 for(const [value,typed] of [[`MW1:${cards[0].token}`,false],[`MW1:${cards[1].token}`,false],['032291',true]]){
  const [color,text]=await check(value,typed);assert.equal(color,'green',text);assert.match(text,/ALLOW.*Checked offline/);
 }
 // A second scan of the same card at the same dinner is still caught offline.
 await new Promise(r=>setTimeout(r,3100));
 const repeat=await check(`MW1:${cards[1].token}`);assert.equal(repeat[0],'red');assert.match(repeat[1],/ALREADY SCANNED/);
 assert.equal(JSON.parse(w.localStorage.getItem('mawaidScanQueue')).length,4);
 assert.ok(phoneRequests.slice(sent).every(u=>u.startsWith('https://mawayid.test/')),'offline checks made no request anywhere else');
 // 7. Back online: the phone sends its scans and the server records the three dinners, each against the right guest.
 offline=false;d.dispatchEvent(new w.Event('visibilitychange'));
 await waitFor(()=>JSON.parse(w.localStorage.getItem('mawaidScanQueue')).length===0,'offline scans sent');
 const logs=(await f.db.prepare('SELECT person_no,date,meal,reason,offline,typed_code FROM scan_logs ORDER BY id').all()).results.map(r=>[r.person_no,r.date,r.meal,r.reason,r.offline,r.typed_code]);
 assert.deepEqual(logs,[[1,'2026-11-20','dinner','offline_declined',1,null],[1,'2026-11-20','dinner','admitted',1,null],[2,'2026-11-20','dinner','admitted',1,null],
  [3,'2026-11-20','dinner','admitted',1,'032291'],[2,'2026-11-20','dinner','already_scanned',1,null]]);
 assert.equal((await f.db.prepare("SELECT COUNT(*) AS n FROM admissions WHERE date='2026-11-20' AND meal='dinner'").first()).n,3);
 // The phone only ever talked to the app; NKERP was read by the server job alone.
 assert.ok(phoneRequests.length>0&&phoneRequests.every(u=>u.startsWith('https://mawayid.test/')),phoneRequests.find(u=>!u.startsWith('https://mawayid.test/')));
 assert.ok(!phoneRequests.some(u=>/najafkarbala|NKERP/i.test(u)));assert.ok(nkerpCalls.length>0);
 }finally{dom?.window.close();await f.close();}
});

// The thaal count's meal plan feed (src/meal-plan.js), as published for Karbala, with synthetic tours.
const mealFeed=tours=>({site:'karbala',generated_at:'2026-12-01T09:00:00+03:00',from:'2026-11-29',to:'2026-12-31',format:'mawaid-meal-plan/1',meals:{B:'Breakfast',L:'Lunch',D:'Dinner'},timezone:'Asia/Baghdad',meal_times:{},
 tours:tours.map(([tour_id,pax,periods])=>({tour_id,nkerp:`NKERP/TOUR/2026/${tour_id.slice(3)}`,office:'Feed office',pax,here_before:false,first_meal:periods[0][0],last_meal:periods.at(-1)[1],
  periods:periods.map(([from,to,p])=>({from,to,pax:p}))}))});
const at=(date,meal)=>({date,meal});
// Karbala is UTC+3: breakfast until 12:15 pm (09:15Z), lunch until 6:30 pm (15:30Z), then dinner.
const MEAL_TIME={breakfast:'06:00:00Z',lunch:'10:00:00Z',dinner:'16:00:00Z'};
test('Cloudflare: outside its stay, a card is admitted only inside its tour\'s meal plan periods, up to the period PAX',async()=>{
 // 26/5001: lunch 1 Dec to dinner 2 Dec for 3, a Najaf trip on 3 Dec, then breakfast 4 Dec to lunch 5 Dec for 2.
 // Its stay is 2 December only, so on every other day the plan decides (it never overrides a stay that covers the day).
 let feed=mealFeed([['26/5001',3,[[at('2026-12-01','L'),at('2026-12-02','D'),3],[at('2026-12-04','B'),at('2026-12-05','L'),2]]]]),requests=[];
 const outbound=async request=>{requests.push(request.url);return typeof feed==='string'?new Response(feed,{status:200}):Response.json(feed);};
 const f=await fixture({},MIGRATIONS,outbound);try{
 const when=(date,meal)=>f.setTime(`${date}T${MEAL_TIME[meal]}`);
 const planned=await f.tour(3,{tour_id:'26/5001',arrival:'2026-12-02',departure:'2026-12-02'});
 const free=await f.tour(2,{tour_id:'26/5003',arrival:'2026-12-01',departure:'2026-12-05'});
 const cards=(await f.issue(planned.id)).cards,other=(await f.issue(free.id)).cards;
 // No feed link yet: the meal plan is off and the stay dates decide, with breakfast open to all.
 when('2026-12-01','breakfast');assert.equal((await f.scan(cards[0].token)).data.reason,'admitted');
 const url='https://script.google.com/macros/s/test/exec?feed=abc&site=karbala';
 assert.equal((await f.call('/settings',{mealPlan:{url:'http://insecure.example/feed'}})).status,400);
 assert.equal((await f.call('/settings',{mealPlan:{url}})).status,200);
 const read=await f.call('/meal-plan/refresh',{});assert.equal(read.status,200,JSON.stringify(read.data));assert.deepEqual(read.data,{tours:1,changed:1,removed:0});
 assert.deepEqual(requests,[url]);
 const status=(await f.call('/settings')).data.mealPlan;
 assert.deepEqual([status.source.url,status.read.tours,status.read.from,status.read.to,status.error],[url,1,'2026-11-29','2026-12-31',null]);
 // The stored plan: the feed window, first and last meal slots, and each period as [from slot, to slot, PAX].
 assert.deepEqual(JSON.parse((await f.db.prepare("SELECT plan FROM meal_plans WHERE tour_id='26/5001'").first()).plan),
  {f:'2026-11-29',t:'2026-12-31',a:'2026-12-012',z:'2026-12-052',p:[['2026-12-012','2026-12-023',3],['2026-12-041','2026-12-052',2]]});
 // Breakfast on 1 December is before the tour's first meal (lunch), so it is red now, even at breakfast.
 when('2026-12-01','breakfast');let r=await f.scan(cards[1].token);
 assert.deepEqual([r.data.reason,r.data.status,r.data.message],['before_first_meal','red','Before first meal — this tour’s meals have not started']);
 // The tour with no plan keeps the stay dates; its breakfast is still open to all.
 assert.equal((await f.scan(other[0].token)).data.reason,'admitted');
 // The plan adds meals outside the stay: lunch on 1 December is inside its first period.
 when('2026-12-01','lunch');for(const c of cards)assert.equal((await f.scan(c.token)).data.reason,'admitted');
 assert.equal((await f.scan(cards[0].token)).data.reason,'already_scanned');
 // The Najaf trip is a gap: not counted for any meal that day.
 when('2026-12-03','lunch');r=await f.scan(cards[0].token);assert.deepEqual([r.data.reason,r.data.status],['away_for_meal','red']);
 when('2026-12-03','breakfast');assert.equal((await f.scan(cards[0].token)).data.reason,'away_for_meal');
 // From 4 December the period's PAX is 2: the third guest is turned away once two have eaten.
 when('2026-12-04','lunch');assert.equal((await f.scan(cards[2].token)).data.reason,'admitted');assert.equal((await f.scan(cards[0].token)).data.reason,'admitted');
 r=await f.scan(cards[1].token);assert.deepEqual([r.data.reason,r.data.message],['meal_pax_full','Every guest counted for this meal has already eaten']);
 // The plan decides for every card of the tour ID, a stay added by hand under it included, even where its own stay
 // covers the day: once the period's 2 have eaten, it is turned away.
 const extra=await f.tour(1,{tour_id:'26/5001',office:'',arrival:'2026-12-04',departure:'2026-12-04'});assert.equal(extra.shared,true);
 const extraCard=(await f.issue(extra.id)).cards[0];assert.equal((await f.scan(extraCard.token)).data.reason,'meal_pax_full');
 when('2026-12-04','dinner');assert.equal((await f.scan(extraCard.token)).data.reason,'admitted');
 // The last meal is lunch on 5 December: with no stay of the tour covering the day, dinner is red.
 when('2026-12-05','dinner');r=await f.scan(cards[0].token);assert.deepEqual([r.data.reason,r.data.message],['after_last_meal','After last meal — this tour’s meals have ended']);
 // The gate phones get each stay's plan and a number shared by the stays of its tour ID, never the tour ID.
 when('2026-12-02','lunch');const phone=(await f.call('/scanner/data',undefined,'scanner')).data,rows=new Map(phone.tours.map(t=>[t[0],t]));when('2026-12-05','dinner');
 assert.deepEqual(rows.get(planned.id).slice(6),[{f:'2026-11-29',t:'2026-12-31',a:'2026-12-012',z:'2026-12-052',p:[['2026-12-012','2026-12-023',3],['2026-12-041','2026-12-052',2]]},1,3]);
 // Every stay also carries its tour ID's official PAX: the added stay's is the tour's 3, not its own 1.
 assert.deepEqual(rows.get(extra.id).slice(7),[1,3]);assert.deepEqual(rows.get(free.id).slice(6),[null,2,2]);assert.ok(!JSON.stringify(phone).includes('26/5001'));
 // A failed read keeps the last good plans and shows in Settings; the cron reads the feed five minutes after NKERP.
 feed='<html>Sign in</html>';const worker=await f.mf.getWorker();
 await worker.scheduled({scheduledTime:new Date('2026-12-05T16:05:00Z'),cron:'5-59/10 * * * *'});
 assert.match((await f.call('/settings')).data.mealPlan.error.message,/did not answer with JSON/);
 assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM meal_plans').first()).n,1);
 // An NKERP tick never reads the feed.
 const before=requests.length;await worker.scheduled({scheduledTime:new Date('2026-12-05T16:10:00Z'),cron:'*/10 * * * *'});assert.equal(requests.length,before);
 // The next good read clears the error; a tour that leaves the feed returns to its stay dates.
 feed=mealFeed([['26/9999',1,[[at('2026-12-01','B'),at('2026-12-02','D'),1]]]]);
 await worker.scheduled({scheduledTime:new Date('2026-12-05T16:15:00Z'),cron:'5-59/10 * * * *'});
 assert.equal((await f.call('/settings')).data.mealPlan.error,null);
 assert.deepEqual((await f.db.prepare('SELECT tour_id FROM meal_plans').all()).results,[{tour_id:'26/9999'}]);
 assert.equal((await f.scan(cards[1].token)).data.reason,'after_departure');when('2026-12-02','dinner');assert.equal((await f.scan(cards[1].token)).data.reason,'admitted');
 // Clearing the link turns the meal plan off.
 assert.equal((await f.call('/settings',{mealPlan:{url:''}})).status,200);assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM meal_plans').first()).n,0);
 }finally{await f.close();}
});
test('Cloudflare: 7 PAX with 10 cards: any 7 cards are let in per meal, the 8th is red, also when all 10 are scanned at once',async()=>{
 const f=await fixture();try{
 const t=await f.tour(7,{tour_id:'26/4406'}),first=(await f.issue(t.id)).cards;
 const lost=await f.tour(3,{tour_id:'26/4406',office:''}),cards=[...(await f.issue(lost.id)).cards,...first];assert.equal(cards.length,10);
 const other=(await f.issue((await f.tour(1,{tour_id:'26/4407'})).id)).cards[0];
 // Breakfast: the 3 replacements and 4 originals fill the tour. An unused card and a repeat are then both red.
 for(const c of cards.slice(0,7))assert.equal((await f.scan(c.token)).data.reason,'admitted');
 const eighth=(await f.scan(cards[7].token)).data;
 assert.deepEqual([eighth.status,eighth.reason,eighth.message],['red','meal_pax_full','Every guest counted for this meal has already eaten']);
 assert.deepEqual([(await f.scan(cards[0].token)).data].map(r=>[r.status,r.reason]),[['red','already_scanned']]);
 // Lunch starts again at 0. Ten gates at once still let in exactly 7, and another tour is not affected.
 f.setTime('2026-10-21T10:00:00Z');
 const reasons=(await Promise.all(cards.map(c=>f.scan(c.token)))).map(r=>r.data.reason).sort();
 assert.deepEqual(reasons,[...Array(7).fill('admitted'),...Array(3).fill('meal_pax_full')]);
 assert.equal((await f.scan(other.token)).data.reason,'admitted');
 // Every replacement stay shares the tour's PAX, and it still caps guests whose added stay runs past the tour's own.
 const longer=await f.tour(8,{tour_id:'26/4406',office:'',departure:'2026-10-26'}),late=(await f.issue(longer.id)).cards;
 f.setTime('2026-10-26T10:00:00Z');const after=[];for(const c of late)after.push((await f.scan(c.token)).data.reason);
 assert.deepEqual(after,[...Array(7).fill('admitted'),'meal_pax_full']);
 }finally{await f.close();}
});
// From 3 to 7 December 2026 a card whose sticker covered the day kept the stay rules whatever the plan said (live, the
// feed had ended 26/4113 at breakfast on 3 December while its sticker ran to 5 December). Since 7 December the thaal
// count is the one source for tours in its feed: its plan decides even where the sticker covers the day.
test('Cloudflare: the meal plan decides for a tour in the feed even where its sticker covers the day',async()=>{
 const feed=mealFeed([['26/4113',2,[[at('2026-12-01','L'),at('2026-12-03','B'),2]]],['26/3790',5,[[at('2026-12-01','B'),at('2026-12-03','B'),5]]]]);
 const f=await fixture({},MIGRATIONS,async()=>Response.json(feed));try{
 const when=(date,meal)=>f.setTime(`${date}T${MEAL_TIME[meal]}`);when('2026-12-01','breakfast');
 const ended=await f.tour(2,{tour_id:'26/4113',office:'Hakimi',arrival:'2026-12-01',departure:'2026-12-05'});
 const fewer=await f.tour(7,{tour_id:'26/3790',office:'Hakimi',arrival:'2026-11-28',departure:'2026-12-03'});
 const endedCards=(await f.issue(ended.id)).cards,fewerCards=(await f.issue(fewer.id)).cards;
 assert.equal((await f.call('/settings',{mealPlan:{url:'https://feed.example/exec'}})).status,200);assert.equal((await f.call('/meal-plan/refresh',{})).status,200);
 // After the plan's last meal the card is red, although its sticker runs to 5 December.
 when('2026-12-03','breakfast');assert.equal((await f.scan(endedCards[0].token)).data.reason,'admitted');
 for(const [date,meal] of [['2026-12-03','lunch'],['2026-12-04','breakfast'],['2026-12-05','dinner']]){
  when(date,meal);const r=await f.scan(endedCards[1].token);assert.deepEqual([r.data.reason,r.data.status],['after_last_meal','red'],`${date} ${meal}`);
 }
 // The plan's PAX of 5 counts, although seven cards are printed.
 when('2026-12-02','dinner');for(const c of fewerCards.slice(0,5))assert.equal((await f.scan(c.token)).data.reason,'admitted');
 for(const c of fewerCards.slice(5))assert.equal((await f.scan(c.token)).data.reason,'meal_pax_full');
 assert.equal((await f.call('/summary?date=2026-12-02')).data.dinner,5);
 }finally{await f.close();}
});
// Live, 4 December 2026: the Sheet had 59 PAX for 26/2696 (FH Mumbai, arriving 5 December) while NKERP and the thaal
// count had 41, and the app showed 59 and would have printed 59 cards.
test('Cloudflare: a Sheet stay takes its PAX from the thaal count; printed cards stay printed, the gate counts the plan\'s PAX',async()=>{
 let feed=mealFeed([['26/2696',41,[[at('2026-12-05','L'),at('2026-12-10','B'),41]]],['26/3479',9,[[at('2026-12-03','L'),at('2026-12-05','L'),9]]]]);
 const f=await fixture({},MIGRATIONS,async()=>Response.json(feed));try{
 f.setTime('2026-12-04T10:00:00Z');
 const source={spreadsheetId:'12JRDK0EmTyO7d07FsOEtp1VHvZg2WGO2HrVLcENEWUE',tab:'Tours'};
 const sync=tours=>f.call('/sync/tours',{...source,tours},'none',{headers:{Authorization:`Bearer ${config.SYNC_TOKEN}`}});
 const sheet=[{tour_id:'26/2696',office:'FH Mumbai',arrival:'2026-12-05',departure:'2026-12-10',pax:59},{tour_id:'26/3479',office:'FH UAE',arrival:'2026-12-03',departure:'2026-12-05',pax:15},
  {tour_id:'26/4131',office:'FH Mumbai',arrival:'2026-12-05',departure:'2026-12-10',pax:18}];
 const pax=async()=>Object.fromEntries((await f.call('/tours')).data.map(t=>[t.tour_id,t.pax]));
 // Before the feed is read, the Sheet's PAX. 26/3479 is printed with its 15.
 assert.equal((await sync(sheet)).status,200);assert.deepEqual(await pax(),{'26/2696':59,'26/3479':15,'26/4131':18});
 const printed=(await f.call('/tours')).data.find(t=>t.tour_id==='26/3479');const cards=(await f.issue(printed.id)).cards;assert.equal(cards.length,15);
 // Reading the feed changes the stays at once, without waiting for the Sheet, and asks the Sheet to sync again.
 f.setTime('2026-12-04T10:05:00Z');assert.equal((await f.call('/settings',{mealPlan:{url:'https://feed.example/exec'}})).status,200);
 const read=await f.call('/meal-plan/refresh',{});assert.deepEqual(read.data,{tours:2,changed:2,removed:0,paxChanged:1});
 assert.deepEqual(await pax(),{'26/2696':41,'26/3479':15,'26/4131':18});
 const config_=(await f.call('/sync/config',undefined,'none',{headers:{Authorization:`Bearer ${config.SYNC_TOKEN}`}})).data;assert.ok(config_.requestedAt>config_.lastSuccess);
 // The next Sheet sync keeps the thaal count's PAX, and Settings lists the stays that take it.
 assert.equal((await sync(sheet)).status,200);assert.deepEqual(await pax(),{'26/2696':41,'26/3479':15,'26/4131':18});
 const settings=(await f.call('/settings')).data.sync;
 assert.deepEqual(settings.paxFromPlan,['26/2696 FH Mumbai (2026-12-05): 41 PAX from the thaal count; the Sheet has 59','26/3479 FH UAE (2026-12-03): 9 PAX from the thaal count; the Sheet has 15']);
 assert.ok(settings.notes.includes('26/3479: the thaal count has 9 PAX (the Sheet 15) but 15 cards are printed; every printed card still works.'));
 // 26/2696 prints 41 cards; 9 of 26/3479's 15 printed cards eat each meal, as the thaal count counts.
 const mumbai=(await f.call('/tours')).data.find(t=>t.tour_id==='26/2696');assert.equal((await f.issue(mumbai.id)).cards.length,41);
 f.setTime('2026-12-04T10:00:00Z');for(const c of cards.slice(0,9))assert.equal((await f.scan(c.token)).data.reason,'admitted');
 assert.equal((await f.scan(cards[9].token)).data.reason,'meal_pax_full');
 // A tour that leaves the feed gets the Sheet's PAX back at the next sync.
 feed=mealFeed([['26/3479',9,[[at('2026-12-03','L'),at('2026-12-05','L'),9]]]]);
 assert.equal((await f.call('/meal-plan/refresh',{})).status,200);assert.equal((await sync([...sheet.slice(1),{...sheet[0],pax:44}])).status,200);
 assert.equal((await pax())['26/2696'],44);
 }finally{await f.close();}
});

// Live, 7 December 2026: the Sheet ended 26/3824 (Al Anwar) on 8 December while the thaal count, from NKERP, had its
// last meal at lunch on 9 December, so Tours showed the 8th; 60 other stays ran a day past the plan's last meal.
test('Cloudflare: a Sheet stay takes its dates from the thaal count, printed or not',async()=>{
 const feed=mealFeed([['26/3824',2,[[at('2026-11-29','B'),at('2026-12-09','L'),2]]],['26/7001',3,[[at('2026-12-05','B'),at('2026-12-10','L'),3]]],
  ['26/7004',4,[[at('2026-12-06','L'),at('2026-12-10','D'),4]]]]);
 const f=await fixture({},MIGRATIONS,async()=>Response.json(feed));try{
 f.setTime('2026-12-07T10:00:00Z');
 const source={spreadsheetId:'12JRDK0EmTyO7d07FsOEtp1VHvZg2WGO2HrVLcENEWUE',tab:'Tours'};
 const sync=tours=>f.call('/sync/tours',{...source,tours},'none',{headers:{Authorization:`Bearer ${config.SYNC_TOKEN}`}});
 // 26/3824 arrived before the feed's window (29 November), so its Sheet arrival stands. 26/7001 comes back on
 // 9 December for a second stay, so its first stay cannot run past the 8th. 26/7004 is printed and moves both ways.
 const sheet=[{tour_id:'26/3824',office:'Al Anwar',arrival:'2026-11-27',departure:'2026-12-08',pax:2},{tour_id:'26/7001',office:'Two visits',arrival:'2026-12-05',departure:'2026-12-07',pax:3},
  {tour_id:'26/7001',office:'Two visits',arrival:'2026-12-09',departure:'2026-12-11',pax:3},{tour_id:'26/7004',office:'Day out',arrival:'2026-12-05',departure:'2026-12-11',pax:4}];
 const stays=async()=>(await f.call('/tours?q=26')).data.map(t=>`${t.tour_id} ${t.arrival} ${t.departure}`).sort();
 assert.equal((await sync(sheet)).status,200);
 const listed=(await f.call('/tours?q=26')).data,anwar=listed.find(t=>t.tour_id==='26/3824'),cards=(await f.issue(anwar.id)).cards;
 const dayOut=listed.find(t=>t.tour_id==='26/7004'),dayOutCards=(await f.issue(dayOut.id)).cards;
 // The feed read moves the dates at once.
 assert.equal((await f.call('/settings',{mealPlan:{url:'https://feed.example/exec'}})).status,200);
 assert.deepEqual((await f.call('/meal-plan/refresh',{})).data,{tours:3,changed:3,removed:0,datesChanged:3});
 const want=['26/3824 2026-11-27 2026-12-09','26/7001 2026-12-05 2026-12-08','26/7001 2026-12-09 2026-12-11','26/7004 2026-12-06 2026-12-10'];
 assert.deepEqual(await stays(),want);
 // The Sheet's next sync keeps them, and Settings lists the stays.
 assert.equal((await sync(sheet)).status,200);assert.deepEqual(await stays(),want);
 const settings=(await f.call('/settings')).data.sync;assert.equal(settings.skipped,undefined);
 assert.deepEqual(settings.datesFromPlan,['26/3824 Al Anwar: 2026-11-27 to 2026-12-09 by the thaal count; the Sheet has 2026-11-27 to 2026-12-08',
  '26/7001 Two visits: 2026-12-05 to 2026-12-08 by the thaal count; the Sheet has 2026-12-05 to 2026-12-07','26/7004 Day out: 2026-12-06 to 2026-12-10 by the thaal count; the Sheet has 2026-12-05 to 2026-12-11']);
 // Both guests of 26/3824 eat lunch on the 9th; dinner is after their last meal. 26/7004's printed cards are red on
 // 11 December.
 f.setTime(`2026-12-09T${MEAL_TIME.lunch}`);for(const c of cards)assert.equal((await f.scan(c.token)).data.reason,'admitted');
 f.setTime(`2026-12-09T${MEAL_TIME.dinner}`);assert.equal((await f.scan(cards[0].token)).data.reason,'after_last_meal');
 f.setTime(`2026-12-11T${MEAL_TIME.lunch}`);assert.equal((await f.scan(dayOutCards[0].token)).data.reason,'after_last_meal');
 }finally{await f.close();}
});

test('Cloudflare: KUN HR tours print one group card, one scan counts the whole tour, and Amatullah Aai prints a card per guest',async()=>{
 const feed=mealFeed([['26/5002',4,[[at('2026-12-01','B'),at('2026-12-03','D'),4]]]]);
 const f=await fixture({},MIGRATIONS,async()=>Response.json(feed));try{
 f.setTime('2026-12-01T05:00:00Z');
 const kun=await f.tour(5,{tour_id:'26/5002',office:'KUN HR',arrival:'2026-12-01',departure:'2026-12-03'});
 const aai=await f.tour(6,{tour_id:'26/5004',office:'Kun Hr Najaf',arrival:'2026-12-01',departure:'2026-12-03'});
 const usual=await f.tour(2,{tour_id:'26/5005',office:'Amatullah Aai',arrival:'2026-12-01',departure:'2026-12-03'});
 const listed=async()=>new Map((await f.call('/tours?arrival=2026-12-01')).data.map(t=>[t.tour_id,t]));
 let rows=await listed();assert.deepEqual(['26/5002','26/5004','26/5005'].map(id=>[rows.get(id).group_card,rows.get(id).issued]),[[1,0],[1,0],[0,0]]);
 const job=await f.issue(kun.id);
 assert.deepEqual(job.cards.map(c=>[c.person_no,c.party,c.sticker_no]),[[1,1,1]]);assert.equal(job.remaining,0);
 // Printed as one card, the stay counts as fully printed; printing again finds nothing to print.
 rows=await listed();assert.deepEqual([rows.get('26/5002').group_card,rows.get('26/5002').issued],[1,5]);
 assert.equal((await f.call('/labels',{tourIds:[kun.id],requestKey:randomUUID()})).status,400);
 const both=await f.call('/labels',{tourIds:[aai.id,usual.id],requestKey:randomUUID()});assert.equal(both.status,201);
 assert.deepEqual(both.data.cards.map(c=>[c.tour_id,c.party??null]),[['26/5004',1],['26/5005',null],['26/5005',null]]);
 const aaiCard=both.data.cards[0],usualCards=both.data.cards.slice(1);
 // With a meal plan, one scan counts the period's PAX (4); without one, the stay's PAX (6).
 assert.equal((await f.call('/settings',{mealPlan:{url:'https://feed.example/exec'}})).status,200);assert.equal((await f.call('/meal-plan/refresh',{})).status,200);
 f.setTime('2026-12-01T10:00:00Z');
 let r=await f.scan(job.cards[0].token);
 assert.deepEqual([r.data.reason,r.data.status,r.data.guests,r.data.message],['admitted','green',4,'Welcome — group card: 4 meals counted for the tour']);
 r=await f.scan(job.cards[0].token);assert.deepEqual([r.data.reason,r.data.guests],['already_scanned',null]);
 r=await f.scan(aaiCard.token);assert.deepEqual([r.data.reason,r.data.guests],['admitted',6]);
 for(const c of usualCards)assert.equal((await f.scan(c.token)).data.reason,'admitted');
 // Every count shows the whole tour: daily totals, the men's / women's split, By tour and the scan log totals.
 const summary=(await f.call('/summary?date=2026-12-01')).data;assert.deepEqual([summary.lunch,summary.scans,summary.gates.none.lunch],[12,12,12]);
 const report=new Map((await f.call('/summary/tours?date=2026-12-01')).data.map(t=>[t.tour_id,t.lunch]));
 assert.deepEqual(['26/5002','26/5004','26/5005'].map(id=>report.get(id)),[4,6,2]);
 assert.equal((await f.call('/logs/gates?date=2026-12-01')).data.none.admitted,12);
 assert.deepEqual((await f.call('/logs?date=2026-12-01')).data.filter(s=>s.reason==='admitted').map(s=>s.guests).sort(),[4,6,null,null].sort());
 // Typing the group card's number counts the tour too; at dinner the tour number alone does as well.
 f.setTime('2026-12-01T16:00:00Z');
 r=await f.call('/scan',{number:'015002',requestKey:randomUUID()},'scanner');assert.deepEqual([r.data.reason,r.data.guests],['admitted',4]);
 r=await f.call('/scan',{number:'5004',requestKey:randomUUID()},'scanner');assert.deepEqual([r.data.reason,r.data.guests,r.data.by_tour],['admitted',6,1]);
 r=await f.scan(aaiCard.token);assert.equal(r.data.reason,'already_scanned');
 assert.equal((await f.call('/summary?date=2026-12-01')).data.dinner,10);
 // The gate phones know which card is a group card, and how many meals each group meal counted.
 const phone=(await f.call('/scanner/data',undefined,'scanner')).data;
 assert.deepEqual(phone.cards.filter(c=>c[7]===1).length,2);
 assert.deepEqual(phone.admissions.filter(a=>a[2]).map(a=>[a[1],a[2]]).sort(),[['dinner',4],['lunch',4],['lunch',6]]);
 assert.deepEqual(phone.tourAdmissions.map(a=>[a[1],a[2]]),[['dinner',6]]);
 // A raised PAX needs no new card: the group card counts the stay's PAX as it is now.
 await f.db.prepare('UPDATE tours SET pax=8 WHERE id=?').bind(aai.id).run();
 rows=await listed();assert.equal(rows.get('26/5004').issued,8);
 f.setTime('2026-12-02T10:00:00Z');assert.equal((await f.scan(aaiCard.token)).data.guests,8);
 }finally{await f.close();}
});
test('Cloudflare: an offline gate phone applies the meal plan and group cards from its own copy',async()=>{
 const feed=mealFeed([['26/5001',3,[[at('2026-12-01','L'),at('2026-12-02','D'),3],[at('2026-12-04','B'),at('2026-12-05','L'),2]]],['26/5002',4,[[at('2026-12-01','B'),at('2026-12-05','D'),4]]],
  ['26/5006',2,[[at('2026-12-01','L'),at('2026-12-03','B'),2]]]]);
 const f=await fixture({},MIGRATIONS,async()=>Response.json(feed));let dom;try{
 let now='2026-12-03T10:00:00Z';const setNow=value=>{now=value;f.setTime(value);};setNow(now);
 const planned=await f.tour(3,{tour_id:'26/5001',arrival:'2026-12-01',departure:'2026-12-05'}),group=await f.tour(5,{tour_id:'26/5002',office:'KUN HR',arrival:'2026-12-01',departure:'2026-12-05'});
 // 26/5006's plan ends at breakfast on 3 December, although its stay (and sticker) runs to 5 December.
 const sticker=await f.tour(2,{tour_id:'26/5006',arrival:'2026-12-01',departure:'2026-12-05'});
 const cards=(await f.issue(planned.id)).cards,groupCard=(await f.issue(group.id)).cards[0],stickerCard=(await f.issue(sticker.id)).cards[0];
 assert.equal((await f.call('/settings',{mealPlan:{url:'https://feed.example/exec'}})).status,200);assert.equal((await f.call('/meal-plan/refresh',{})).status,200);
 const html=readFileSync('public/index.html','utf8'),js=readFileSync('public/app.js','utf8');let offline=false;
 dom=new JSDOM(html,{url:'https://mawayid.test/scanner',runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window,d=w.document;
 w.Date=class extends Date{constructor(...args){super(...(args.length?args:[now]));}};
 Object.defineProperty(w.crypto,'subtle',{value:globalThis.crypto.subtle});w.TextEncoder=TextEncoder;
 w.fetch=async(url,options={})=>{
  const target=new URL(url,w.location.href);if(offline)throw new TypeError('Failed to fetch');
  if(options.method==='HEAD')return{ok:false,status:404,headers:{get:()=>null}};
  const res=await f.mf.dispatchFetch(target.href,{method:options.method||'GET',headers:{...(options.headers||{}),'X-Test-Time':now},body:options.body});
  const body=await res.text();return{ok:res.ok,status:res.status,json:async()=>JSON.parse(body)};
 };
 w.HTMLDialogElement.prototype.showModal=function(){};w.eval(js);
 const waitFor=async(fn,what)=>{for(let n=0;n<300;n++){if(fn())return;await new Promise(r=>setTimeout(r,10));}throw new Error(`timed out: ${typeof what==='function'?what():what}`);};
 const copy=()=>JSON.parse(w.localStorage.getItem('mawaidScannerData')||'null'),shown=()=>d.querySelector('#scanResult');
 await waitFor(()=>copy()?.tours?.[planned.id],'first download');
 assert.equal(copy().v,3);assert.equal(copy().tours[planned.id][5].z,'2026-12-052');assert.equal(copy().cards[Object.keys(copy().cards).find(h=>copy().cards[h][0]===groupCard.person_id)][6],1);
 const check=async value=>{
  shown().className='scan-result';d.querySelector('#manualCode').value=value;d.querySelector('#manualScan').dispatchEvent(new w.Event('submit',{cancelable:true}));
  await waitFor(()=>/green|red/.test(shown().className),()=>`scan result for ${value}: "${shown().className}" ${shown().textContent}`);const result=[shown().className.includes('green')?'green':'red',shown().textContent];
  await new Promise(r=>setTimeout(r,1900));return result;
 };
 // 3 December is the Najaf trip: red, offline as online.
 offline=true;let [color,text]=await check(`MW1:${cards[0].token}`);
 assert.equal(color,'red');assert.match(text,/away from Karbala.*Checked offline/);
 // 4 December lunch: the period's PAX is 2, so the third guest is turned away from the phone's own count.
 // (A USB scanner's repeat of the same code within 3 s is ignored, so the same guest comes back later.)
 setNow('2026-12-04T10:00:00Z');await new Promise(r=>setTimeout(r,3100));
 for(const [card,want] of [[cards[0],'green'],[cards[1],'green'],[cards[2],'red']]){[color,text]=await check(`MW1:${card.token}`);assert.equal(color,want,text);}
 assert.match(text,/Every guest counted for this meal has already eaten/);
 // The group card counts the tour's whole PAX for the meal.
 [color,text]=await check(`MW1:${groupCard.token}`);assert.equal(color,'green');assert.match(text,/group card: 4 meals counted.*Group card/);
 // This phone's count for the meal adds the group card's meals.
 assert.deepEqual(JSON.parse(w.localStorage.getItem('mawaidPhoneTally')),{key:'2026-12-04|lunch|men',green:6,red:1});
 // Back online, the phone sends its scans (offline scans are accepted for two days).
 const flush=async()=>{offline=false;d.dispatchEvent(new w.Event('visibilitychange'));await waitFor(()=>JSON.parse(w.localStorage.getItem('mawaidScanQueue')).length===0,'offline scans sent');};
 await flush();
 // After the last meal (lunch on 5 December), dinner is red.
 setNow('2026-12-05T16:00:00Z');await new Promise(r=>setTimeout(r,3100));offline=true;
 [color,text]=await check(`MW1:${cards[0].token}`);assert.equal(color,'red');assert.match(text,/After last meal/);
 // The plan decides even where the sticker still covers the day: red after its plan's last meal.
 [color,text]=await check(`MW1:${stickerCard.token}`);assert.equal(color,'red',text);assert.match(text,/After last meal/);
 // The server records the same results; it names the reason the phone showed red.
 await flush();
 const logs=(await f.db.prepare('SELECT person_no,date,meal,reason,guests FROM scan_logs ORDER BY id').all()).results.map(r=>[r.person_no,r.date,r.meal,r.reason,r.guests]);
 assert.deepEqual(logs,[[1,'2026-12-03','lunch','away_for_meal',null],[1,'2026-12-04','lunch','admitted',null],[2,'2026-12-04','lunch','admitted',null],
  [3,'2026-12-04','lunch','meal_pax_full',null],[1,'2026-12-04','lunch','admitted',4],[1,'2026-12-05','dinner','after_last_meal',null],[1,'2026-12-05','dinner','after_last_meal',null]]);
 }finally{dom?.window.close();await f.close();}
});

test('Cloudflare UI: each Sheet tour prints its arrival slip once, just before its cards, across a split job; Add tour prints none',async()=>{
 const f=await fixture();let dom;
 const waitFor=async fn=>{for(let n=0;n<1000;n++){if(await fn())return;await new Promise(r=>setTimeout(r,10));}throw Error('UI condition timed out');};
 try{
 // Job order is by tour ID: 101 cards fill the first job of 100 and spill into the second with the other two tours.
 const big=await f.tour(101,{tour_id:'26/1',office:'FH Kuwait'}),extra=await f.tour(1,{tour_id:'26/2'}),small=await f.tour(1,{tour_id:'26/3',office:'FH Mumbai'});
 for(const t of [big,small])await f.db.prepare("UPDATE tours SET source='sheets' WHERE id=?").bind(t.id).run();
 await f.db.prepare("INSERT INTO settings(key,value) VALUES('nkerp',?)").bind(JSON.stringify({visits:[['26/1','2026-10-21T11:00','2026-10-24','Subvenue']]})).run();
 dom=new JSDOM(readFileSync('public/index.html','utf8'),{url:'https://mawayid.test',runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window,d=w.document,jobs=[],sent=[];w.Date=class extends Date{constructor(...args){super(...(args.length?args:['2026-10-21T04:00:00Z']));}};
 w.fetch=(path,options={})=>f.mf.dispatchFetch(new URL(path,w.location.href).href,{...options,headers:{...options.headers,Cookie:f.cookies.admin,'X-Test-Time':'2026-10-21T04:00:00Z'}});
 w.generateMawaidPdf=async(cards,settings)=>{const pdf=await makeLabels(cards,settings);jobs.push({cards,pages:pdf.toString('latin1').match(/\/Type \/Page\b/g).length});return pdf;};
 w.mawaidZebra={pdfToZpl:async()=>'ZPL'};
 w.qz={websocket:{isActive:()=>true},printers:{find:async name=>name},configs:{create:()=>({})},print:async()=>{sent.push(1);}};
 const append=d.head.appendChild.bind(d.head);
 d.head.appendChild=element=>{const result=append(element);if(/\/vendor\/(pdf|zebra)\.js$/.test(element.src||''))queueMicrotask(()=>element.onload());return result;};
 w.eval(readFileSync('public/app.js','utf8'));
 await waitFor(()=>d.querySelectorAll('.tour-check').length===3);
 d.querySelector('#allTours').checked=true;d.querySelector('#allTours').dispatchEvent(new w.Event('change'));d.querySelector('#printSelected').click();
 await waitFor(()=>sent.length===2);
 assert.deepEqual(jobs.map(j=>j.cards.length),[100,3]);
 assert.deepEqual(jobs.map(j=>j.cards.flatMap((c,i)=>c.slip?[[i,c.tour_id,c.office,c.arrival,c.pax,c.route]]:[])),[[[0,'26/1','FH Kuwait','2026-10-21',101,'Subvenue']],[[2,'26/3','FH Mumbai','2026-10-21',1,'']]]);
 assert.deepEqual(jobs.map(j=>j.pages),[101,4],'one extra label for each slip');
 assert.equal(jobs[1].cards[1].tour_key,extra.id);
 // More guests later: their cards come behind a slip with the new PAX.
 await f.db.prepare('UPDATE tours SET pax=3 WHERE id=?').bind(small.id).run();
 const more=await f.issue(small.id);assert.deepEqual(more.cards.map(c=>[c.person_no,!!c.slip,c.pax]),[[2,true,3],[3,false,3]]);
 // A job finished later from Print log still has its slip.
 assert.equal((await f.call(`/batches/${more.id}/manifest`)).data.cards[0].slip,true);
 }finally{dom?.window.close();await f.close();}
});
