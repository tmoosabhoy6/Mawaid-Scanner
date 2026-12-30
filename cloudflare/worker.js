import { serviceAt, validateTour, validateSafari, EXISTING_TOUR_SQL, MISSING_OFFICE, tourIdSql, isGroupOffice, TIME_ZONE, START_DATE } from '../src/rules.js';
import { SCAN_SQL, FIRST_ADMISSION_SQL, REPEAT_REASONS, GREEN_REASONS, scanMessage, offlineTime, scanGate, scanEntry, tourParam } from '../src/scan-query.js';
import { plansFromFeed, planChanges, readFeed, validFeedUrl, UPSERT_PLANS_SQL, REMOVE_PLANS_SQL, mealPlanStays, planPaxNote, planDatesMoved, planDatesNote, storedPaxChanges, storedDateChanges, planLookup } from '../src/meal-plan.js';
import { STICKER_BASE_SQL, TYPED_SQL, assignStickers, typedCard, typedParams, stickerTour, looseTyped, currentTyped } from '../src/sticker.js';
import { SUMMARY_SQL, GATE_SUMMARY_SQL, summaryWithGates, tourReportQuery } from '../src/summary.js';
import { offlineData } from '../src/offline.js';
import { planSync, skippedWarning, heldTourIds, keptStays } from '../src/sync-plan.js';
import { nkerpArrivals, readVisits, storedMoves, withRoutes, markSlips } from '../src/nkerp.js';
import { hash, randomToken, equal, seal, unseal } from './crypto.js';
import { tourList, safariList, scanLogQuery, gateCountQuery, gateCounts, BATCH_LIST_SQL } from '../src/list-queries.js';
import { ISSUED_SQL, PARTY_SQL, VOIDED_SQL } from '../src/tour-list.js';
import { ARCHIVE_DATASETS, archiveSql, archiveCutoff, archivePage, cleanupDay, CLEAR_ROWS, CLEAR_PDFS, CLEANUP_WRITE_BUDGET, CLEANUP_CHUNK_WRITES } from '../src/archive.js';
export const MAX_LABELS = 100;
const DEFAULT_PRINTER={widthMm:76.2,heightMm:50.8,name:'ZDesigner ZD220-203dpi ZPL',confirmed:true};
const DEFAULT_SOURCE={spreadsheetId:'12JRDK0EmTyO7d07FsOEtp1VHvZg2WGO2HrVLcENEWUE',tab:'Tours',dailyTimes:[]};
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const json=(body,status=200,headers={})=>Response.json(body,{status,headers:{'Cache-Control':'no-store',...headers}});
const stmt=(db,sql,...args)=>db.prepare(sql).bind(...args);
const first=(db,sql,...args)=>stmt(db,sql,...args).first();
const all=async(db,sql,...args)=>(await stmt(db,sql,...args).all()).results;
const run=(db,sql,...args)=>stmt(db,sql,...args).run();
const keyValid=value=>typeof value==='string'&&/^[\w-]{16,100}$/.test(value);
const getSetting=async(db,key,fallback)=>{const r=await first(db,'SELECT value FROM settings WHERE key=?',key);return r?JSON.parse(r.value):fallback;};
const settingStmt=(db,key,value)=>stmt(db,'INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',key,JSON.stringify(value));
function headers(response){
 const h=new Headers(response.headers);
 h.set('X-Content-Type-Options','nosniff');h.set('Referrer-Policy','same-origin');h.set('X-Frame-Options','SAMEORIGIN');
 h.set('Permissions-Policy','camera=(self), microphone=(), geolocation=()');
 h.set('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' wss://localhost:* ws://localhost:*; media-src 'self' blob:; frame-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'self'");
 return new Response(response.body,{status:response.status,headers:h});
}
async function boundedBody(request,max=3_000_000,raw=false){
 const reader=request.body?.getReader();if(!reader)return raw?new Uint8Array():{};
 let total=0;const chunks=[];
 for(;;){const {done,value}=await reader.read();if(done)break;total+=value.length;if(total>max){await reader.cancel();throw fail('Request is too large.',413);}chunks.push(value);}
 const data=new Uint8Array(total);let offset=0;for(const chunk of chunks){data.set(chunk,offset);offset+=chunk.length;}
 if(raw)return data;
 try{const parsed=JSON.parse(new TextDecoder().decode(data));if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw Error();return parsed;}catch{throw fail('Send a JSON object.');}
}
// Only the administrator signs in. The scanner needs no session; older scanner sessions no longer count.
async function authorized(request,db){
 const cookie=(request.headers.get('Cookie')||'').split(';').map(s=>s.trim()).find(s=>s.startsWith('mawayid_session='))?.slice(16);
 if(!cookie||cookie.length>100)throw fail('Please sign in.',401);
 if(!await first(db,"SELECT 1 FROM sessions WHERE hash=? AND expires>? AND role='admin'",await hash(cookie),Date.now()))throw fail('Please sign in.',401);
}
async function requireSync(request,env){if(!await equal(request.headers.get('Authorization')||'',`Bearer ${env.SYNC_TOKEN}`,env.SYNC_TOKEN))throw fail('Invalid sync token.',401);}
export async function handleRequest(request,env,clock=()=>new Date()){
 const url=new URL(request.url),path=url.pathname,method=request.method;
 if(!path.startsWith('/api/')){
  if(!env.ASSETS)return new Response('Assets not configured',{status:503});
  const target=new URL(request.url);if(path==='/'||path==='/scanner')target.pathname='/index.html';
  return env.ASSETS.fetch(new Request(target,request));
 }
 if(!env.DB)throw fail('Database is not configured.',503);
 const db=env.DB.withSession?env.DB.withSession('first-primary'):env.DB;
 const stamp=clock().toISOString();
 if(method!=='GET'){
  if(request.headers.get('Origin')&&request.headers.get('Origin')!==url.origin)throw fail('Unexpected request origin.',403);
  if(request.headers.get('Sec-Fetch-Site')==='cross-site')throw fail('Cross-site request rejected.',403);
 }
 if(path==='/api/health'&&method==='GET'){await first(db,'SELECT 1');return json({status:'ok',hosting:'cloudflare-free'});}
 if(!env.ADMIN_PASSWORD||!env.SYNC_TOKEN||env.SYNC_TOKEN.length<32)throw fail('Configure the admin password and sync token before signing in.',503);
 if(path==='/api/service'&&method==='GET')return json({...serviceAt(clock()),serverTime:stamp,timezone:TIME_ZONE,startDate:START_DATE});
 // Gate phones keep a copy of current cards for checking while the connection is down (see src/offline.js).
 if(path==='/api/scanner/data'&&method==='GET')return json(await offlineData((sql,...args)=>all(db,sql,...args),url,{...serviceAt(clock()),serverTime:stamp},'base64'));
 if(path==='/api/scan'&&method==='POST')return scan(db,await boundedBody(request,2048),clock());
 if(path==='/api/login'&&method==='POST'){
  const body=await boundedBody(request,2048);
  const ip=request.headers.get('CF-Connecting-IP')||'local';const bucket=Math.floor(Date.now()/900000);
  const attempt=await first(db,'INSERT INTO login_attempts VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET attempts=attempts+1 RETURNING attempts',await hash(`${env.SYNC_TOKEN}:${ip}:${bucket}`),Date.now()+900000);
  if(attempt.attempts>20)throw fail('Too many sign-in attempts. Try again in 15 minutes.',429);
  if(typeof body.password!=='string'||body.password.length>256||!await equal(body.password,env.ADMIN_PASSWORD,env.SYNC_TOKEN))throw fail('Incorrect password.',401);
  const token=randomToken();await db.batch([stmt(db,'DELETE FROM sessions WHERE expires<?',Date.now()),stmt(db,'DELETE FROM login_attempts WHERE expires<?',Date.now()),stmt(db,'INSERT INTO sessions VALUES(?,?,?)',await hash(token),'admin',Date.now()+43200000)]);
  return json({role:'admin'},200,{'Set-Cookie':`mawayid_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200${url.protocol==='https:'?'; Secure':''}`});
 }
 if(path==='/api/sync/config'&&method==='GET'){await requireSync(request,env);return json({...await getSetting(db,'source',DEFAULT_SOURCE),requestedAt:await getSetting(db,'syncRequestedAt',null),lastSuccess:(await getSetting(db,'sync',null))?.lastSuccess||null});}
 // The Apps Script reports a sync it could not finish, so Settings shows why the Sheet stopped reaching the app.
 if(path==='/api/sync/error'&&method==='POST'){await requireSync(request,env);const body=await boundedBody(request,4096);await settingStmt(db,'syncError',{at:stamp,message:`Google Sheet: ${String(body?.message||'the Apps Script stopped with an error.').slice(0,500)}`}).run();return json({ok:true});}
 if(path==='/api/sync/tours'&&method==='POST'){
  await requireSync(request,env);
  // A refused sync is kept for Settings, so a Sheet that stops reaching the app does not go unnoticed.
  try{return await syncTours(db,await boundedBody(request),stamp);}
  catch(error){await settingStmt(db,'syncError',{at:stamp,message:error.status?error.message:'The app could not save the sync.'}).run().catch(()=>{});throw error;}
 }
 await authorized(request,db);
 if(path==='/api/session'&&method==='GET')return json({role:'admin'});
 if(path==='/api/logout'&&method==='POST'){
  const cookie=(request.headers.get('Cookie')||'').split(';').map(s=>s.trim()).find(s=>s.startsWith('mawayid_session='))?.slice(16);
  await run(db,'DELETE FROM sessions WHERE hash=?',await hash(cookie));return json({ok:true},200,{'Set-Cookie':'mawayid_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'});
 }
 if(path==='/api/tours'&&method==='GET'){
  const arrival=url.searchParams.get('arrival')||'',q=(url.searchParams.get('q')||'').slice(0,150).toLowerCase(),sort=url.searchParams.get('sort')||'',status=url.searchParams.get('status')||'';
  const query=tourList({arrival,q,sort,status}),rows=await all(db,query.sql,...query.params);
  // Arrival slips ask for each tour's route; the list on screen does not, so it never reads the NKERP visits.
  return json(url.searchParams.get('routes')?withRoutes(rows,(await getSetting(db,'nkerp',null))?.visits):rows);
 }
 if(path==='/api/tours'&&method==='POST'){
  let t;try{t=validateTour(await boundedBody(request,8192),{manual:true});}catch(e){throw fail(e.message);}
  // A tour added by hand is always a new tour with its own new cards. An ID already in the app is shared (see rules.js).
  const existing=await first(db,EXISTING_TOUR_SQL,t.tour_id);if(!t.office&&!existing)throw fail(MISSING_OFFICE);if(!t.office)t.office=existing.office;
  const id=crypto.randomUUID();await run(db,'INSERT INTO tours(id,tour_id,shared_tour_id,its,office,arrival,departure,pax,created_at) VALUES(?,?,?,?,?,?,?,?,?)',id,existing?null:t.tour_id,existing?t.tour_id:null,t.its,t.office,t.arrival,t.departure,t.pax,stamp);return json({id,...t,shared:!!existing},201);
 }
 // Safari cards print without a QR code, so they have no people, cards or scans.
 if(path==='/api/safaris'&&method==='GET'){
  const arrival=url.searchParams.get('arrival')||'',q=(url.searchParams.get('q')||'').slice(0,150).toLowerCase(),sort=url.searchParams.get('sort')||'',status=url.searchParams.get('status')||'';
  const query=safariList({arrival,q,sort,status});return json(await all(db,query.sql,...query.params));
 }
 if(path==='/api/safaris'&&method==='POST'){
  let s;try{s=validateSafari(await boundedBody(request,8192));}catch(e){throw fail(e.message);}
  const row={id:crypto.randomUUID(),...s,created_at:stamp};
  await run(db,'INSERT INTO safaris(id,office,tour_id,its,arrival,departure,pax,created_at) VALUES(?,?,?,?,?,?,?,?)',...Object.values(row));return json(row,201);
 }
 // The printing computer draws Safari stickers and saves the PDF here before printing, so the job appears in Print log.
 if(path==='/api/safaris/print'&&method==='POST'){
  const key=url.searchParams.get('requestKey'),ids=[...new Set((url.searchParams.get('ids')||'').split(',').filter(Boolean))];
  if(!keyValid(key))throw fail('A valid request key is required.');
  if(!ids.length||ids.length>MAX_LABELS||ids.some(id=>!/^[\w-]{1,100}$/.test(id)))throw fail(`Select up to ${MAX_LABELS} Safari cards per print job.`);
  const prior=await first(db,'SELECT id FROM batches WHERE request_key=?',key);if(prior)return json({id:prior.id,existing:true});
  const data=await boundedBody(request,1_500_000,true);
  if(new TextDecoder().decode(data.slice(0,5))!=='%PDF-'||!new TextDecoder().decode(data.slice(-100)).includes('%%EOF'))throw fail('Upload a generated PDF.');
  if((await first(db,'SELECT COUNT(*) AS n FROM safaris WHERE id IN(SELECT value FROM json_each(?))',JSON.stringify(ids))).n!==ids.length)throw fail('Safari card not found.',404);
  const id=crypto.randomUUID();
  try{await db.batch([stmt(db,"INSERT INTO batches(id,created_at,kind,request_key,pdf,printer_status) VALUES(?,?,'safari',?,?,'generated')",id,stamp,key,data.buffer),stmt(db,'INSERT INTO safari_prints(batch_id,safari_id) SELECT ?,value FROM json_each(?)',id,JSON.stringify(ids))]);}
  catch(error){const existing=await first(db,'SELECT id FROM batches WHERE request_key=?',key);if(existing)return json({id:existing.id,existing:true});throw error;}
  return json({id,count:ids.length},201);
 }
 if(path==='/api/labels'&&method==='POST')return issueLabels(db,await boundedBody(request,100000),env,stamp);
 if(path==='/api/batches'&&method==='GET')return json(await all(db,BATCH_LIST_SQL));
 const batchPath=path.match(/^\/api\/batches\/([\w-]+)\/(pdf|manifest|status)$/);
 if(batchPath){
  const [,id,action]=batchPath;
  if(action==='pdf'&&method==='GET'){
   const row=await first(db,'SELECT pdf,printer_status FROM batches WHERE id=?',id);
   if(row?.printer_status==='pdf_cleared')throw fail('This label PDF was cleared after the stay ended. Add a tour to print new cards if a guest still needs one.',410);
   if(!row?.pdf)throw fail('The label PDF still needs to be generated. Use Finish PDF in Print log.',409);
   return new Response(new Uint8Array(row.pdf),{headers:{'Content-Type':'application/pdf','Content-Disposition':`inline; filename="mawaid-${id}.pdf"`,'Cache-Control':'no-store'}});
  }
  if(action==='pdf'&&method==='POST'){
   const data=await boundedBody(request,1_500_000,true);
   if(new TextDecoder().decode(data.slice(0,5))!=='%PDF-'||!new TextDecoder().decode(data.slice(-100)).includes('%%EOF'))throw fail('Upload a generated PDF.');
   const exists=await first(db,'SELECT id FROM batches WHERE id=?',id);if(!exists)throw fail('Batch not found.',404);
   await run(db,"UPDATE batches SET pdf=?,envelope=NULL,printer_status='generated' WHERE id=? AND pdf IS NULL",data.buffer,id);return json({ok:true});
  }
  if(action==='manifest'&&method==='GET')return json(await batchManifest(db,id,env));
  if(action==='status'&&method==='POST'){
   const body=await boundedBody(request,2048);if(!['sent_to_printer','printer_error'].includes(body.status))throw fail('Invalid printer status.');
   await run(db,'UPDATE batches SET printer_status=? WHERE id=? AND pdf IS NOT NULL',body.status,id);return json({ok:true});
  }
 }
 if(path==='/api/logs'&&method==='GET'){
  const get=k=>(url.searchParams.get(k)||'').slice(0,160),date=get('date'),tour=get('tour').toLowerCase(),office=get('office').toLowerCase(),status=get('status'),gate=get('gate');
  const query=scanLogQuery({date,tour,office,status,gate});return json(await all(db,query.sql,...query.params));
 }
 // Men's and women's scanner totals for one date, shown above the scan log.
 if(path==='/api/logs/gates'&&method==='GET'){
  const get=k=>(url.searchParams.get(k)||'').slice(0,160),date=get('date')||serviceAt(clock()).date;
  const query=gateCountQuery({date,tour:get('tour').toLowerCase(),office:get('office').toLowerCase()});return json({date,...gateCounts(await all(db,query.sql,...query.params))});
 }
 // Daily totals, with the men's / women's split under gates.
 if(path==='/api/summary'&&method==='GET'){
  const date=url.searchParams.get('date')||serviceAt(clock()).date;
  const [totals,gates]=await Promise.all([first(db,SUMMARY_SQL,date),all(db,GATE_SUMMARY_SQL,date)]);
  return json(summaryWithGates(totals,gates));
 }
 // ?gate=men or women limits meals served to that scanner.
 if(path==='/api/summary/tours'&&method==='GET'){
  const query=tourReportQuery(url.searchParams.get('date')||serviceAt(clock()).date,url.searchParams.get('gate')||'');
  return json(await all(db,query.sql,...query.params));
 }
 if(path==='/api/settings'&&method==='GET'){
  const info=await stmt(db,'SELECT 1').all();return json({printer:await getSetting(db,'printer',DEFAULT_PRINTER),source:await getSetting(db,'source',DEFAULT_SOURCE),sync:await getSetting(db,'sync',null),syncError:await getSetting(db,'syncError',null),nkerp:await nkerpStatus(db,env),nkerpError:await getSetting(db,'nkerpError',null),nkerpMoved:await getSetting(db,'nkerpMoved',null),mealPlan:await mealPlanStatus(db),timeZone:TIME_ZONE,hosting:'cloudflare-free',maxLabels:MAX_LABELS,databaseBytes:info.meta?.size_after||0,databaseLimitBytes:500_000_000});
 }
 if(path==='/api/settings'&&method==='POST'){
  const body=await boundedBody(request,8192),statements=[];
  if(body.printer){const p=body.printer;if(![p.widthMm,p.heightMm].every(n=>typeof n==='number'&&Number.isFinite(n))||p.widthMm<40||p.widthMm>104||p.heightMm<50.8||p.heightMm>200||(p.heightMm<80&&p.widthMm<70)||typeof p.name!=='string'||!p.name.trim()||p.name.length>150)throw fail('Enter a supported label size and printer name.');statements.push(settingStmt(db,'printer',{widthMm:p.widthMm,heightMm:p.heightMm,name:p.name,confirmed:true}));}
  if(body.source){const s=body.source;if(!/^[\w-]{20,100}$/.test(s.spreadsheetId)||typeof s.tab!=='string'||!s.tab.trim()||s.tab.length>100)throw fail('Enter a valid spreadsheet URL and tab name.');const times=s.dailyTimes||[];if(!Array.isArray(times)||times.length>24||times.some(t=>typeof t!=='string'||!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t)))throw fail('Daily times must use HH:mm.');statements.push(settingStmt(db,'source',{spreadsheetId:s.spreadsheetId,tab:s.tab.trim(),dailyTimes:[...new Set(times)].sort()}));}
  // The thaal count's meal plan feed link (src/meal-plan.js). An empty link turns the meal plan off.
  if(body.mealPlan){const u=String(body.mealPlan.url??'').trim();if(u&&!validFeedUrl(u))throw fail('Enter the meal plan feed as an https link.');statements.push(u?settingStmt(db,'mealPlanSource',{url:u}):stmt(db,"DELETE FROM settings WHERE key='mealPlanSource'"));if(!u)statements.push(stmt(db,'DELETE FROM meal_plans'),stmt(db,"DELETE FROM settings WHERE key IN ('mealPlan','mealPlanError')"));}
  if(statements.length)await db.batch(statements);return json({ok:true});
 }
 if(path==='/api/archive'&&method==='GET'){
  const today=serviceAt(clock()).date,before=archiveCutoff(url.searchParams.get('before')||today,today);
  const counts=await first(db,archiveSql(true).counts,before),info=await stmt(db,'SELECT 1').all();
  return json({before,today,counts,databaseBytes:info.meta?.size_after||0,databaseLimitBytes:500_000_000,cleanup:await cleanupUsage(db,clock())});
 }
 const dataset=path.match(/^\/api\/archive\/(scans|meals|tours|cards|prints)$/);
 if(dataset&&method==='GET'){
  const today=serviceAt(clock()).date,before=archiveCutoff(url.searchParams.get('before')||today,today),{after,limit}=archivePage(url);
  const rows=await all(db,ARCHIVE_DATASETS[dataset[1]],before,after,limit);
  return json({rows,next:rows.length===limit?rows.at(-1).cursor:null});
 }
 if(path==='/api/archive/clear'&&method==='POST')return clearArchived(db,await boundedBody(request,1024),clock());
 // Reads the meal plan feed now, instead of waiting for the next ten-minute read.
 if(path==='/api/meal-plan/refresh'&&method==='POST'){const result=await refreshMealPlan(env,clock());if(result.error)throw fail(result.error,502);if(result.skipped)throw fail('Enter the meal plan feed link first.');return json(result);}
 if(path==='/api/sync/request'&&method==='POST'){await settingStmt(db,'syncRequestedAt',stamp).run();return json({ok:true});}
 throw fail('Not found.',404);
}
async function scan(db,body,now){
 if(!keyValid(body.requestKey))throw fail('A scan request key is required.');
 const entry=scanEntry(body),{code,typed}=entry;
 // A scan made on an offline phone is checked as at the time it was made.
 const offlineAt=offlineTime(body,now),at=offlineAt||now;
 const service=serviceAt(at),gate=scanGate(body);
 // A typed card number finds its card, which is then checked exactly like that card's QR (see src/sticker.js).
 // Card numbers are only ever added, never changed, so finding the card first cannot race the scan below.
 // A number that is no card's is tried as a tour number, for a card printed without a number (see src/scan-query.js).
 let found=entry.cardNumber?typedCard(await all(db,TYPED_SQL,...typedParams(typed)),service.date):typed?{hash:'',miss:'unknown_number'}:{hash:code.startsWith('MW1:')?await hash(code.slice(4)):'',miss:null};
 // A number that is no card's may be a card number with its leading zero left off or doubled (see looseTyped).
 if(found.miss==='unknown_number')for(const alt of looseTyped(typed)){const pick=currentTyped(await all(db,TYPED_SQL,...typedParams(alt)),service.date);if(pick){found=pick;break;}}
 // Eligibility, duplicate check, log and admission trigger run atomically on the primary.
 const row=await first(db,SCAN_SQL,body.requestKey,service.date,at.toISOString(),found.hash,service.meal,offlineAt?1:0,offlineAt&&body.offlineStatus==='red'?1:0,gate,typed,found.miss,tourParam(entry,found));
 const result=row||await first(db,'SELECT * FROM scan_logs WHERE request_key=?',body.requestKey);
 const replayed=!row,earlier=REPEAT_REASONS.includes(result.reason)?await first(db,FIRST_ADMISSION_SQL,result.person_id,result.date,result.meal):null;
 return json({...result,replayed,firstScannedAt:earlier?.scanned_at||null,status:GREEN_REASONS.includes(result.reason)&&!replayed?'green':'red',message:replayed?'Request already processed — check the scan log before admitting':scanMessage(result),serverTime:now.toISOString()});
}
async function batchManifest(db,id,env){
 const row=await first(db,'SELECT id,envelope,pdf IS NOT NULL AS pdf_ready,remaining FROM batches WHERE id=?',id);
 if(!row)throw fail('Batch not found.',404);
 return {id:row.id,remaining:row.remaining,requiresPdfUpload:!row.pdf_ready,...(row.envelope?await unseal(row.envelope,env.SYNC_TOKEN):{})};
}
// Cards are only issued for people a tour does not have yet, or whose cards were all voided (see VOIDED_SQL).
// Lost or extra cards are printed by adding a new tour.
async function issueLabels(db,body,env,stamp){
 if(!keyValid(body.requestKey))throw fail('A valid request key is required.');
 const prior=await first(db,'SELECT id FROM batches WHERE request_key=?',body.requestKey);if(prior)return json({...await batchManifest(db,prior.id,env),existing:true});
 const printer=await getSetting(db,'printer',DEFAULT_PRINTER);if(!printer.confirmed)throw fail('Confirm label dimensions in Settings.');
 const selected=body.tourIds;
 if(!Array.isArray(selected)||!selected.length||selected.length>500||selected.some(id=>typeof id!=='string'||id.length>100))throw fail('Select valid tours.');
 const ids=[...new Set(selected)];
 const rows=await all(db,`SELECT t.id AS tour_key,${tourIdSql('t.')} AS tour_id,t.office,t.arrival,t.departure,t.pax,t.active,t.source,${ISSUED_SQL} AS issued,(SELECT COUNT(*) FROM people p WHERE p.tour_id=t.id) AS people,${PARTY_SQL} AS party FROM tours t WHERE t.id IN(SELECT value FROM json_each(?)) ORDER BY t.arrival,tour_id`,JSON.stringify(ids));
 if(rows.length!==ids.length)throw fail('Tour not found.',404);
 const voided=new Map();for(const v of await all(db,VOIDED_SQL,JSON.stringify(ids)))voided.set(v.tour_key,[...(voided.get(v.tour_key)||[]),v]);
 const cards=[];let remaining=0;
 for(const r of rows){
  if(!r.active)throw fail('This source tour is no longer active.');
  // A group stay (see GROUP_OFFICES in rules.js) prints one card for the whole tour: person 1's, marked party.
  const group=r.party===1||(!r.people&&isGroupOffice(r.office)),own=voided.get(r.tour_key)||[];
  remaining+=group?(r.issued>=r.pax?0:1):Math.max(0,r.pax-r.issued);
  for(const v of own)if(cards.length<MAX_LABELS)cards.push({...r,...v,party:v.party===1?1:null,reissue:true,id:crypto.randomUUID(),token:randomToken(),printed_at:stamp});
  if(group){if(!r.people&&cards.length<MAX_LABELS)cards.push({...r,party:1,id:crypto.randomUUID(),person_id:crypto.randomUUID(),person_no:1,token:randomToken(),printed_at:stamp});continue;}
  for(let n=r.people+1;n<=r.pax&&cards.length<MAX_LABELS;n++)cards.push({...r,party:null,id:crypto.randomUUID(),person_id:crypto.randomUUID(),person_no:n,token:randomToken(),printed_at:stamp});
 }
 if(!cards.length)throw fail('All selected people already have cards. Print them again from Print log, or add a tour for new cards.');
 // Each Sheet tour's cards come out behind its arrival slip; tours from Add tour (lost or extra cards) get none.
 const slips=new Set(Array.isArray(body.slips)?body.slips:rows.filter(r=>r.source==='sheets').map(r=>r.tour_key));
 if(slips.size)markSlips(cards,slips,(await getSetting(db,'nkerp',null))?.visits);
 // Card numbers continue after the highest already printed for the tour number in overlapping stays (see src/sticker.js).
 // Trigger validate_sticker_no refuses the whole job if another computer printed the same number meanwhile.
 const stays=[...new Map(cards.filter(c=>!c.reissue).map(c=>[c.tour_key,{id:c.tour_key,tour:stickerTour(c.tour_id)}])).values()];
 if(stays.length)assignStickers(cards,new Map((await all(db,STICKER_BASE_SQL,JSON.stringify(stays))).map(r=>[r.id,r.base])));
 remaining=Math.max(0,remaining-cards.length);
 const plan=await Promise.all(cards.map(async c=>({...c,token_hash:await hash(c.token)})));
 const id=crypto.randomUUID(),payload=JSON.stringify(plan.map(({token,...c})=>c)),newPeople=JSON.stringify(plan.filter(c=>!c.reissue).map(({token,...c})=>c));
 const envelope=await seal({cards,printer,count:cards.length,slips:[...slips]},env.SYNC_TOKEN);
 const statements=[stmt(db,"INSERT INTO batches(id,created_at,kind,request_key,envelope,remaining) VALUES(?,?,'initial',?,?,?)",id,stamp,body.requestKey,envelope,remaining),
  stmt(db,`INSERT INTO people(id,tour_id,person_no,sticker_no,sticker_tour) SELECT json_extract(value,'$.person_id'),json_extract(value,'$.tour_key'),json_extract(value,'$.person_no'),json_extract(value,'$.sticker_no'),json_extract(value,'$.sticker_tour') FROM json_each(?)`,newPeople),
  stmt(db,`INSERT INTO cards(id,person_id,batch_id,token_hash,created_at,party) SELECT json_extract(value,'$.id'),json_extract(value,'$.person_id'),?,json_extract(value,'$.token_hash'),?,json_extract(value,'$.party') FROM json_each(?)`,id,stamp,payload)];
 try{await db.batch(statements);}catch(error){const existing=await first(db,'SELECT id FROM batches WHERE request_key=?',body.requestKey);if(existing)return json({...await batchManifest(db,existing.id,env),existing:true});throw error;}
 return json({id,count:cards.length,remaining,slips:[...slips],cards,printer,requiresPdfUpload:true},201);
}
async function cleanupUsage(db,now){
 const day=cleanupDay(now),saved=await getSetting(db,'cleanupUsage',null);
 return{day,limit:CLEANUP_WRITE_BUDGET,used:saved?.day===day?saved.rowsWritten:0};
}
// One bounded chunk per request keeps each invocation inside the free plan's CPU and write limits.
async function clearArchived(db,body,now){
 const today=serviceAt(now).date,before=archiveCutoff(body.before,today),usage=await cleanupUsage(db,now);
 if(usage.used+CLEANUP_CHUNK_WRITES>usage.limit)throw fail('Today’s clean-up allowance is used up, so scanning keeps its share of the free plan. Continue after 3:00 am Karbala time.',429);
 const sql=archiveSql(true);
 const results=await db.batch([stmt(db,sql.clearScans,before),stmt(db,sql.clearMeals,before),stmt(db,sql.clearPdfs,before)]);
 const deleted={scans:results[0].results.length,meals:results[1].meta?.changes||0,pdfs:results[2].meta?.changes||0};
 const written=results.reduce((sum,r)=>sum+Math.max(r.meta?.rows_written||0,r.meta?.changes||0),0);
 const used=usage.used+written+1;
 await settingStmt(db,'cleanupUsage',{day:usage.day,rowsWritten:used}).run();
 return json({deleted,done:deleted.scans<CLEAR_ROWS&&deleted.meals<CLEAR_ROWS&&deleted.pdfs<CLEAR_PDFS,cleanup:{...usage,used}});
}
async function syncTours(db,body,stamp){
 const source=await getSetting(db,'source',DEFAULT_SOURCE);
 if(body.spreadsheetId!==source.spreadsheetId||body.tab!==source.tab)throw fail('Source workbook or tab does not match Settings.',409);
 if(!Array.isArray(body.tours)||body.tours.length>10000)throw fail('Invalid tours payload.');
 let tours;try{tours=body.tours.map(t=>validateTour(t)).filter(t=>t.departure>=START_DATE);}catch(e){throw fail(e.message);}
 const keys=tours.map(t=>`${t.tour_id}|${t.arrival}`);if(new Set(keys).size!==keys.length)throw fail('Duplicate tour stays in source.');
 const warnings=Array.isArray(body.warnings)?body.warnings.map(String):[],held=heldTourIds(warnings);
 // A tour that reached Karbala in the afternoon or at night sits on the next day's Pehli in the Sheet: its stay
 // starts on the arrival day NKERP gives (src/nkerp.js). The snapshot covers those days, so a change in NKERP is applied.
 tours=nkerpArrivals(tours,(await getSetting(db,'nkerp',null))?.visits);
 const corrected=tours.filter(t=>t.sheet_arrival).map(t=>`${t.tour_id} arrived ${t.arrived.replace('T',' ')}; Sheet Pehli ${t.sheet_arrival}`);
 // The PAX comes from the thaal count's meal plan, which takes it from NKERP, when the tour has one: the Sheet's PAX
 // can be out of date (src/meal-plan.js). So can its dates: the stay runs from the plan's first meal day to its last.
 // The plans are part of the snapshot, so a changed plan is applied.
 tours=mealPlanStays(tours,new Map((await all(db,'SELECT tour_id,plan FROM meal_plans')).map(r=>[r.tour_id,r.plan])));
 const paxFromPlan=tours.filter(t=>t.sheet_pax).map(planPaxNote);
 // v5: the first sync after the dates came from the meal plan runs in full.
 const snapshot=await hash(JSON.stringify({v:5,source:[source.spreadsheetId,source.tab],tours:[...tours].sort((a,b)=>a.tour_id.localeCompare(b.tour_id)||a.arrival.localeCompare(b.arrival)),held:[...held].sort()}));
 const previous=await getSetting(db,'sync',null);
 const sync={lastSuccess:stamp,imported:tours.length,snapshot,tabs:Array.isArray(body.tabs)?body.tabs.filter(t=>typeof t==='string').slice(0,100):[],notes:[],corrected,paxFromPlan,datesFromPlan:tours.filter(planDatesMoved).map(planDatesNote)};
 const clearError=stmt(db,"DELETE FROM settings WHERE key='syncError'");
 // An unchanged snapshot does not touch any tour row, unless the last one left a stay out: that is planned again.
 if(previous?.snapshot===snapshot&&!previous.skipped){sync.notes=previous.notes||[];sync.datesFromPlan=previous.datesFromPlan||[];sync.warnings=[...sync.notes,...warnings].slice(0,50);await db.batch([settingStmt(db,'sync',sync),clearError]);return json({ok:true,count:tours.length,changedTours:0});}
 // The source key stays on the Sheet's own arrival (Pehli), so the stay keeps its identity whether or not NKERP moves it.
 const keyed=tours.map(t=>({...t,id:crypto.randomUUID(),source_key:`${source.spreadsheetId}|${source.tab}|${t.tour_id}|${t.sheet_arrival||t.arrival}`}));
 const today=serviceAt(new Date(stamp)).date,stored=await all(db,'SELECT t.id,t.tour_id,t.arrival,t.departure,t.office,t.pax,t.source,t.source_key,t.active,(SELECT COUNT(*) FROM people p WHERE p.tour_id=t.id) AS issued FROM tours t WHERE t.tour_id IS NOT NULL');
 const plan=planSync(stored,keyed,today),kept=keptStays(stored,plan,held,today);
 sync.notes=[...plan.notes,...kept.notes];sync.datesFromPlan=keyed.filter(t=>planDatesMoved(t)&&!plan.sheetDates.has(t.source_key)).map(planDatesNote);sync.warnings=[...sync.notes,...plan.skipped.map(skippedWarning),...warnings].slice(0,50);
 if(plan.skipped.length)sync.skipped=plan.skipped.length;
 // Stays with printed cards are never switched off; current ones the Sheet still lists, or with cards, come back on.
 const results=await db.batch([
 stmt(db,`UPDATE tours SET active=0 WHERE source='sheets' AND active=1 AND (source_key IS NULL OR source_key NOT IN(SELECT json_extract(value,'$.source_key') FROM json_each(?1))) AND (tour_id IS NULL OR tour_id NOT IN(SELECT value FROM json_each(?2))) AND NOT EXISTS(SELECT 1 FROM people p WHERE p.tour_id=tours.id)`,JSON.stringify(keyed.map(t=>({source_key:t.source_key}))),JSON.stringify(kept.keep)),
 stmt(db,"UPDATE tours SET active=1 WHERE source='sheets' AND active=0 AND departure>=? AND (tour_id IN(SELECT value FROM json_each(?)) OR EXISTS(SELECT 1 FROM people p WHERE p.tour_id=tours.id))",today,JSON.stringify(held)),
 ...plan.steps.map(({insert,update,tour})=>insert
  ?stmt(db,"INSERT INTO tours(id,tour_id,office,arrival,departure,pax,source,source_key,created_at,active) VALUES(?,?,?,?,?,?,'sheets',?,?,1)",insert.id,insert.tour_id,insert.office,insert.arrival,insert.departure,insert.pax,insert.source_key,stamp)
  :stmt(db,"UPDATE tours SET tour_id=?,office=?,arrival=?,departure=?,pax=?,source='sheets',source_key=?,active=1 WHERE id=?",tour.tour_id,tour.office,tour.arrival,tour.departure,tour.pax,tour.source_key,update)),
 settingStmt(db,'sync',sync),clearError]);
 return json({ok:true,count:tours.length,changedTours:results.slice(0,-2).reduce((n,r)=>n+(r.meta?.changes||0),0),skipped:plan.skipped.length});
}
export async function respond(request,env,clock){
 try{return headers(await handleRequest(request,env,clock));}
 catch(error){
  const conflict=/UNIQUE constraint|invalid_person_capacity|overlapping_tour|duplicate_sticker_no/.test(error.message);
  const status=conflict?409:(error.status||500);
  if(status>=500)console.error(JSON.stringify({message:'request_failed',path:new URL(request.url).pathname,status}));
  const message=conflict?'This record changed or overlaps another stay. Refresh before trying again.':error.status?error.message:'The request could not be completed. Admission is blocked until the server is available.';
  return headers(json({error:message},status));
 }
}
// NKERP status for Settings, without the visits themselves.
async function nkerpStatus(db,env){const n=await first(db,"SELECT json_extract(value,'$.checkedAt') AS checkedAt,json_array_length(value,'$.visits') AS visits FROM settings WHERE key='nkerp'");return{configured:!!(env.NKERP_LOGIN_ID&&env.NKERP_PASSWORD),checkedAt:n?.checkedAt||null,visits:n?.visits||0};}
// Every ten minutes: read every Karbala visit's actual arrival from NKERP (read-only) for the Sheet sync to use.
// The NKERP session is kept, sealed with SYNC_TOKEN, for the next run. When the arrivals change, the Sheet is asked to
// sync again, which it does within a minute. A failed read keeps the last good arrivals and shows in Settings.
export async function refreshNkerp(env,now=new Date(),fetcher=fetch){
 if(!env.DB||!env.NKERP_LOGIN_ID||!env.NKERP_PASSWORD||!env.SYNC_TOKEN||env.SYNC_TOKEN.length<32)return{skipped:true};
 const db=env.DB.withSession?env.DB.withSession('first-primary'):env.DB,stamp=now.toISOString();
 let session=null;const sealed=await getSetting(db,'nkerpSession',null);
 if(sealed)try{session=await unseal(sealed,env.SYNC_TOKEN);}catch{session=null;}
 try{
  const read=await readVisits({loginId:env.NKERP_LOGIN_ID,password:env.NKERP_PASSWORD,session,today:serviceAt(now).date,fetcher});
  const previous=await getSetting(db,'nkerp',null),changed=JSON.stringify(previous?.visits||[])!==JSON.stringify(read.visits);
  // Current Sheet stays move to their arrival day straight away, so a stalled Sheet sync cannot hold the fix up.
  // The guard mirrors the overlap triggers, so a stay that would overlap another of its tour ID is left as it is.
  // A tour in the thaal count's meal plan takes its arrival from the plan (refreshMealPlan and the Sheet sync), so NKERP
  // does not move it here: the two reads would otherwise move it back and forth.
  const planned=planLookup((await all(db,'SELECT tour_id,plan FROM meal_plans')).map(r=>[r.tour_id,r.plan]));
  const today=serviceAt(now).date,moves=storedMoves(await all(db,"SELECT id,tour_id,arrival,departure,source_key FROM tours WHERE source='sheets' AND active=1 AND departure>=? AND tour_id IS NOT NULL",today),read.visits).filter(m=>!planned(m.tour_id));
  const results=await db.batch([settingStmt(db,'nkerp',{checkedAt:stamp,from:read.from,to:read.to,visits:read.visits}),settingStmt(db,'nkerpSession',await seal(read.session,env.SYNC_TOKEN)),
   stmt(db,"DELETE FROM settings WHERE key='nkerpError'"),...(changed?[settingStmt(db,'syncRequestedAt',stamp)]:[]),
   ...moves.map(m=>stmt(db,'UPDATE tours SET arrival=?1 WHERE id=?2 AND arrival=?3 AND NOT EXISTS(SELECT 1 FROM tours o WHERE o.id<>tours.id AND o.tour_id=tours.tour_id AND o.arrival<>?1 AND o.arrival<=tours.departure AND o.departure>=?1)',m.to,m.id,m.from))]);
  const moved=moves.filter((m,i)=>results[results.length-moves.length+i].meta?.changes);
  if(moved.length)await settingStmt(db,'nkerpMoved',{at:stamp,stays:moved.map(m=>`${m.tour_id} arrived ${m.arrived.replace('T',' ')}; moved from ${m.from} to ${m.to}`)}).run();
  return{visits:read.visits.length,changed,moved:moved.length};
 }catch(error){
  console.error(JSON.stringify({message:'nkerp_refresh_failed',error:String(error.message).slice(0,200)}));
  await db.batch([settingStmt(db,'nkerpError',{at:stamp,message:String(error.message).slice(0,300)}),stmt(db,"DELETE FROM settings WHERE key='nkerpSession'")]).catch(()=>{});
  return{error:error.message};
 }
}
// Meal plan status for Settings: the feed link, when it was last read, and a failed read.
async function mealPlanStatus(db){return{source:await getSetting(db,'mealPlanSource',null),read:await getSetting(db,'mealPlan',null),error:await getSetting(db,'mealPlanError',null)};}
// Every ten minutes (its own cron, so it never shares an invocation's CPU with the NKERP read): read the thaal count's
// meal plan feed (read-only) and keep one plan per tour ID in meal_plans (src/meal-plan.js). Only changed plans are
// written. A failed read keeps the plans of the last good read and shows in Settings.
export async function refreshMealPlan(env,now=new Date(),fetcher=fetch){
 if(!env.DB)return{skipped:true};
 const db=env.DB.withSession?env.DB.withSession('first-primary'):env.DB,stamp=now.toISOString();
 const source=await getSetting(db,'mealPlanSource',null);if(!source?.url)return{skipped:true};
 try{
  const feed=plansFromFeed(await readFeed(source.url,fetcher)),{upserts,removed}=planChanges(await all(db,'SELECT tour_id,plan FROM meal_plans'),feed.plans);
  // Current Sheet stays take the plan's PAX (never below the people printed) and dates straight away, so a stay is not
  // printed with the Sheet's PAX, or shown with the Sheet's dates, while the Sheet's next sync is waited for. A changed
  // plan also asks the Sheet to sync again, which applies it (or gives a tour that left the feed its Sheet PAX and dates
  // back) within a minute. The dates guard mirrors the overlap triggers, so a stay that would overlap another stay of
  // its tour ID is left as it is.
  const today=serviceAt(now).date,stays=await all(db,"SELECT t.id,t.tour_id,t.arrival,t.departure,t.pax,(SELECT COUNT(*) FROM people p WHERE p.tour_id=t.id) AS issued FROM tours t WHERE t.source='sheets' AND t.active=1 AND t.departure>=? AND t.tour_id IS NOT NULL",today);
  const pax=storedPaxChanges(stays,feed.plans),later=storedDateChanges(stays,feed.plans);
  const changed=upserts.length||removed.length;
  const results=await db.batch([...(upserts.length?[stmt(db,UPSERT_PLANS_SQL,JSON.stringify(upserts))]:[]),...(removed.length?[stmt(db,REMOVE_PLANS_SQL,JSON.stringify(removed))]:[]),
   settingStmt(db,'mealPlan',{checkedAt:stamp,generatedAt:feed.generatedAt,from:feed.from,to:feed.to,tours:feed.tours,skipped:feed.skipped.slice(0,50)}),stmt(db,"DELETE FROM settings WHERE key='mealPlanError'"),
   ...(changed?[settingStmt(db,'syncRequestedAt',stamp)]:[]),
   ...pax.map(c=>stmt(db,'UPDATE tours SET pax=?1 WHERE id=?2 AND pax=?3 AND (SELECT COUNT(*) FROM people p WHERE p.tour_id=tours.id)<=?1',c.to,c.id,c.from)),
   ...later.map(c=>stmt(db,'UPDATE tours SET arrival=?1,departure=?2 WHERE id=?3 AND arrival=?4 AND departure=?5 AND NOT EXISTS(SELECT 1 FROM tours o WHERE o.id<>tours.id AND o.tour_id=tours.tour_id AND o.arrival<=?2 AND o.departure>=?1)',c.to[0],c.to[1],c.id,c.from[0],c.from[1]))]);
  const tail=results.slice(results.length-pax.length-later.length),paxChanged=tail.slice(0,pax.length).filter(r=>r.meta?.changes).length,datesChanged=tail.slice(pax.length).filter(r=>r.meta?.changes).length;
  return{tours:feed.tours,changed:upserts.length,removed:removed.length,...(paxChanged?{paxChanged}:{}),...(datesChanged?{datesChanged}:{})};
 }catch(error){
  console.error(JSON.stringify({message:'meal_plan_refresh_failed',error:String(error.message).slice(0,200)}));
  await settingStmt(db,'mealPlanError',{at:stamp,message:String(error.message).slice(0,300)}).run().catch(()=>{});
  return{error:String(error.message).slice(0,300)};
 }
}
export const MEAL_PLAN_CRON='5-59/10 * * * *';
export default {fetch(request,env){return respond(request,env);},scheduled(controller,env,ctx){const at=new Date(controller.scheduledTime);ctx.waitUntil(controller.cron===MEAL_PLAN_CRON?refreshMealPlan(env,at):refreshNkerp(env,at));}};
