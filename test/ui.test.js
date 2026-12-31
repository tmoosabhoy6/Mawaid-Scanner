// DOM integration tests exercise the real client and API, without camera/printer hardware.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fixture,tour,issue,scan } from './helpers.js';
const html=readFileSync('public/index.html','utf8'),js=readFileSync('public/app.js','utf8');
async function waitFor(fn){for(let n=0;n<200;n++){if(fn())return;await new Promise(r=>setTimeout(r,10));}throw new Error('UI condition timed out');}
// signedIn:false sends every request without a session, as a gate phone does.
function domFor(f,path='/',{signedIn=true}={}){
 const dom=new JSDOM(html,{url:'http://localhost:3000'+path,runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window;
 w.Date=class extends Date{constructor(...args){super(...(args.length?args:[f.getTime()]));}};
 w.fetch=async(url,options={})=>{
  const path=new URL(url,w.location.href).pathname+new URL(url,w.location.href).search;
  const agent=!signedIn||path.startsWith('/api/scan')||path==='/api/service'?f.scanner:f.admin;
  let req=options.method==='POST'?agent.post(path):agent.get(path);
  if(options.headers?.['Content-Type']==='application/pdf')req=req.set('Content-Type','application/pdf').send(Buffer.from(await options.body.arrayBuffer()));
  else if(options.body)req=req.send(JSON.parse(options.body));
  const result=await req;
  return {ok:result.status>=200&&result.status<300,status:result.status,json:async()=>result.body,arrayBuffer:async()=>result.body};
 };
 w.HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','');};
 w.HTMLDialogElement.prototype.close=function(){this.removeAttribute('open');};
 w.eval(js);return dom;
}
function submit(w,form,button){form.dispatchEvent(new w.SubmitEvent('submit',{bubbles:true,cancelable:true,submitter:button}));}
const karbalaToday=()=> '2026-10-21';
// The Tours page opens on today's arrivals; once its first load has finished, clear the date to list every tour.
async function allDates(w,d){
 await waitFor(()=>d.querySelector('#tourCount')&&d.querySelector('#tourCount').textContent!=='Loading…');
 assert.equal(d.querySelector('[name=arrival]').value,karbalaToday());
 d.querySelector('[name=arrival]').value='';submit(w,d.querySelector('#tourFilters'));
}

test('tours: arrival filter, select all, print job saved despite printer unavailable; no Replace or Extend',async()=>{
 const f=await fixture();let dom;try{
 const t=await tour(f,2),future=await tour(f,1,{arrival:'2026-11-01',departure:'2026-11-02'});
 dom=domFor(f);const w=dom.window,d=w.document;
 await allDates(w,d);
 await waitFor(()=>d.querySelectorAll('.tour-check').length===2);
 d.querySelector('[name=arrival]').value='2026-10-21';submit(w,d.querySelector('#tourFilters'));
 await waitFor(()=>d.querySelectorAll('.tour-check').length===1);
 const all=d.querySelector('#allTours');all.checked=true;all.dispatchEvent(new w.Event('change'));assert.equal(d.querySelector('#printSelected').disabled,false);
 d.querySelector('#printSelected').click();
 await waitFor(()=>f.db.prepare('SELECT COUNT(*) AS n FROM batches').get().n===1);
 await waitFor(()=>d.querySelector('a[href$="/pdf"]'));
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM people').get().n,2);
 assert.match(d.querySelector('#notice').textContent,/PDF saved/);
 // Lost or extra cards are printed by adding a tour; stays are not extended.
 assert.equal(d.querySelector('.replace'),null);assert.equal(d.querySelector('.extend'),null);
 assert.doesNotMatch(d.querySelector('#tourTable').textContent,/Replace cards|Extend/);
 }finally{dom?.window.close();f.close();}
});

test('add tour submit persists to API; text from source is escaped; settings save schedule',async()=>{
 const f=await fixture();let dom;try{
 dom=domFor(f,'/#generate');const w=dom.window,d=w.document;
 await waitFor(()=>d.querySelector('#addTour'));
 const form=d.querySelector('#addTour');
 assert.equal(form.querySelector('[name=tour_id]').required,true);assert.equal(form.querySelector('[name=its]').required,false);
 for(const [key,value]of Object.entries({tour_id:'26/4100',office:'<script>globalThis.bad=true</script>',its:'30412345',arrival:'2026-10-21',departure:'2026-10-22',pax:'3'}))form.querySelector(`[name=${key}]`).value=value;
 submit(w,form,form.querySelector('[value=save]'));
 await waitFor(()=>d.querySelectorAll('.tour-check').length===1);
 assert.ok(d.querySelector('#tourTable').textContent.includes('<script>'));assert.equal(w.bad,undefined);assert.equal(d.querySelector('#tourTable script'),null);
 assert.match(d.querySelector('#tourTable tbody').textContent,/30412345/);assert.equal(f.db.prepare('SELECT tour_id FROM tours').get().tour_id,'26/4100');
 w.location.hash='settings';await waitFor(()=>d.querySelector('#sourceSettings'));
 d.querySelector('[name=dailyTimes]').value='06:00, 12:00';submit(w,d.querySelector('#sourceSettings'));
 await waitFor(()=>{const row=f.db.prepare("SELECT value FROM settings WHERE key='source'").get();return row&&JSON.parse(row.value).dailyTimes?.length===2;});
 d.querySelector('#requestSync').click();await waitFor(()=>f.db.prepare("SELECT value FROM settings WHERE key='syncRequestedAt'").get());
 await waitFor(()=>d.querySelector('#notice').textContent.includes('Sync requested'));
 }finally{dom?.window.close();f.close();}
});

test('signed out, / asks for the administrator password only',async()=>{
 const f=await fixture();let dom;try{
 dom=domFor(f,'/',{signedIn:false});const d=dom.window.document;
 await waitFor(()=>d.querySelector('#loginForm'));
 assert.equal(d.querySelector('#loginForm select'),null);assert.match(d.querySelector('#loginForm').textContent,/Administrator password/);
 }finally{dom?.window.close();f.close();}
});
test('scanner: breakfast lets every QR in; other meals green once, unknown red, no yellow state',async()=>{
 const f=await fixture();let dom;try{
 const t=await tour(f,2),{cards}=await issue(f,t.id);f.setTime('2026-10-21T04:00:00Z');// Breakfast in Karbala.
 dom=domFor(f,'/scanner',{signedIn:false});const w=dom.window,d=w.document;
 await waitFor(()=>d.querySelector('#scanResult')?.textContent.includes('Ready to scan'));
 assert.equal(d.querySelector('#loginForm'),null);assert.doesNotMatch(d.body.textContent,/Sign (in|out)|Back to printing system/);
 assert.equal(d.querySelector('#manualSubmit').disabled,false);assert.equal(d.querySelector('.meal-strip'),null);assert.match(d.querySelector('#scanResult').textContent,/Breakfast/);
 const form=d.querySelector('#manualScan'),input=d.querySelector('#manualCode');
 const result=async(code,colour,text,wait=1400)=>{await new Promise(r=>setTimeout(r,wait));d.querySelector('#scanResult').className='scan-result';input.value=code;submit(w,form);
  await waitFor(()=>d.querySelector('#scanResult').classList.contains(colour));assert.match(d.querySelector('#scanResult').textContent,text);};
 // Breakfast is only counted while the tour's PAX have not all eaten: a repeat and an unlisted code are let in too.
 await result(`MW1:${cards[0].token}`,'green',/ALLOW/,0);
 await result(`MW1:${cards[0].token}`,'green',/ALLOW.*already counted for breakfast, at 7:00 am/,3100);
 await result('MW1:unknown','green',/ALLOW.*open to all/);
 // Lunch keeps the rules: one admission per person, unknown cards turned away.
 f.setTime('2026-10-21T09:30:00Z');
 await result(`MW1:${cards[0].token}`,'green',/ALLOW/);
 await result(`MW1:${cards[0].token}`,'red',/Already admitted/,3100);
 await result('MW1:unknown','red',/not recognised/);
 assert.equal(d.querySelector('[class*=yellow]'),null);
 assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM scan_logs WHERE reason='admitted'").get().n,2);
 }finally{dom?.window.close();f.close();}
});

test('scanner camera shows dinner at 7:22 pm and toggles on and off',async()=>{
 const f=await fixture();let dom;try{
 const t=await tour(f,1),{cards}=await issue(f,t.id);f.setTime('2026-10-21T16:22:00Z');// 7:22 pm dinner in Karbala.
 dom=new JSDOM(html,{url:'https://localhost:3000/scanner',runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window,d=w.document;let decode,stopped=0;
 w.fetch=async(url,options={})=>{const path=new URL(url,w.location.href).pathname+new URL(url,w.location.href).search;let req=options.method==='POST'?f.scanner.post(path):f.scanner.get(path);if(options.body)req=req.send(JSON.parse(options.body));const r=await req;return{ok:r.status<300,status:r.status,json:async()=>r.body};};
 Object.defineProperty(w,'isSecureContext',{value:true});// jsdom does not implement secure contexts.
 w.MawaidCamera=class{async start(camera,config,onDecode){decode=onDecode;}async stop(){stopped++;}clear(){}};
 w.eval(js);
 await waitFor(()=>d.querySelector('#scanResult')?.textContent.includes('Ready to scan'));
 assert.match(d.querySelector('#scanResult').textContent,/Dinner/);
 const button=d.querySelector('#startCamera');
 button.click();await waitFor(()=>button.textContent==='Stop camera');
 decode(`MW1:${cards[0].token}`);
 await waitFor(()=>d.querySelector('#scanResult').classList.contains('green'));
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM scan_logs').get().n,1);
 button.click();await waitFor(()=>button.textContent==='Start camera');assert.equal(stopped,1);
 }finally{dom?.window.close();f.close();}
});

test('arrival slips: one press prints a slip for every tour arriving on the day, printed cards or not, and saves nothing',async()=>{
 const f=await fixture();let dom;try{
 const printed=await tour(f,2);await issue(f,printed.id);await tour(f,5,{tour_id:'26/1652',office:'FH Kuwait'});await tour(f,1,{tour_id:'26/4700',arrival:'2026-10-22'});
 f.db.prepare("INSERT INTO settings(key,value) VALUES('nkerp',?)").run(JSON.stringify({visits:[['26/1652','2026-10-21T15:05','2026-10-23','Saffan']]}));
 const batches=f.db.prepare('SELECT COUNT(*) AS n FROM batches').get().n;
 dom=domFor(f);const w=dom.window,d=w.document,drawn=[],sent=[],notice=()=>d.querySelector('#notice').textContent,button=()=>d.querySelector('#printSlips');
 w.generateArrivalSlipPdf=async(tours,settings)=>{drawn.push({tours,settings});return new w.Blob(['slips']);};
 w.mawaidZebra={pdfToZpl:async bytes=>`ZPL ${new TextDecoder().decode(bytes)}`};
 w.qz={websocket:{isActive:()=>true},printers:{find:async name=>name},configs:{create:(printer,options)=>({printer,options})},print:async(config,data)=>{sent.push({config,data});}};
 const append=d.head.appendChild.bind(d.head);
 d.head.appendChild=element=>{const result=append(element);if(/\/vendor\/(pdf|zebra)\.js$/.test(element.src||''))queueMicrotask(()=>element.onload());return result;};
 await waitFor(()=>/Print 2 arrival slips/.test(button()?.textContent||''));
 button().click();await waitFor(()=>/2 arrival slips sent/.test(notice()));
 assert.deepEqual(JSON.parse(JSON.stringify(drawn[0].tours.map(t=>[t.route,t.arrival,t.tour_id,t.office,t.pax]).sort())),[['','2026-10-21','26/3205','FH Kuwait',2],['Saffan','2026-10-21','26/1652','FH Kuwait',5]]);
 assert.match(notice(),/no route for 26\/3205: write it on the line/);assert.equal(sent.length,1);assert.equal(sent[0].data[0].data,'ZPL slips');
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM batches').get().n,batches);
 // A printer fault never points to Print log, which holds no slips.
 w.qz.print=async()=>{throw new Error('out of labels');};
 await waitFor(()=>!button().disabled);button().click();await waitFor(()=>/out of labels/.test(notice()));assert.doesNotMatch(notice(),/Print log/);
 // Slips are printed for a day or a search, never for every tour in the app.
 d.querySelector('[name=arrival]').value='';submit(w,d.querySelector('#tourFilters'));
 await waitFor(()=>d.querySelectorAll('.tour-check').length===3);assert.equal(button().disabled,true);assert.equal(button().textContent.trim(),'Print arrival slips');
 }finally{dom?.window.close();f.close();}
});

test('400 stickers: one press prints a numbered sticker for 1 to 400, in order, and nothing is saved',async()=>{
 const f=await fixture();let dom;try{
 dom=domFor(f,'/#stickers');const w=dom.window,d=w.document,drawn=[],sent=[];
 w.generateMealStickerPdf=async(text,numbers,settings)=>{drawn.push({text,numbers:[...numbers],settings});return new w.Blob([numbers.join(',')]);};
 w.mawaidZebra={pdfToZpl:async bytes=>`ZPL ${new TextDecoder().decode(bytes)}`,CANCEL_ZPL:'~JA'};
 w.qz={websocket:{isActive:()=>true},printers:{find:async name=>name},configs:{create:(printer,options)=>({printer,options})},print:async(config,data)=>{sent.push({config,data});}};
 const append=d.head.appendChild.bind(d.head);
 d.head.appendChild=element=>{const result=append(element);if(/\/vendor\/(pdf|zebra)\.js$/.test(element.src||''))queueMicrotask(()=>element.onload());return result;};
 await waitFor(()=>d.querySelector('#stickerForm'));
 assert.equal(d.querySelector('.nav a.active').textContent,'400 stickers');
 const form=d.querySelector('#stickerForm'),from=form.querySelector('[name=from]'),to=form.querySelector('[name=to]'),notice=()=>d.querySelector('#notice').textContent;
 assert.deepEqual([from.value,to.value],['1','400']);
 submit(w,form);await waitFor(()=>/Stickers 1 to 400 sent/.test(notice()));
 // Every number from 1 to 400 exactly once, in order, across the groups sent to the printer.
 assert.equal(drawn[0].text,'Breakfast/Lunch');assert.equal(drawn[0].settings.widthMm,76.2);
 assert.deepEqual(drawn.flatMap(g=>g.numbers),Array.from({length:400},(_,i)=>i+1));
 assert.equal(sent.length,drawn.length);
 assert.deepEqual(sent.map(s=>s.data[0].data).join(' ').match(/\d+/g).map(Number),Array.from({length:400},(_,i)=>i+1));
 // Missing stickers are printed again by their numbers.
 drawn.length=sent.length=0;from.value='137';to.value='140';submit(w,form);await waitFor(()=>/Stickers 137 to 140 sent/.test(notice()));
 assert.deepEqual(drawn.map(g=>g.numbers),[[137,138,139,140]]);
 // A printer fault part-way says which numbers were sent and where to start again.
 drawn.length=sent.length=0;from.value='1';to.value='120';let calls=0;const print=w.qz.print;
 w.qz.print=async(...args)=>{if(++calls===2)throw new Error('out of labels');return print(...args);};
 submit(w,form);await waitFor(()=>/Print again from number 51/.test(notice()));assert.match(notice(),/Stickers 1 to 50 were sent/);assert.equal(sent.length,1);
 w.qz.print=print;
 // Stop drops whatever the printer still holds; a range that is not numbers in order prints nothing.
 sent.length=0;d.querySelector('#stickerStop').click();await waitFor(()=>sent.length===1);assert.equal(sent[0].data[0].data,'~JA');
 from.value='9';to.value='3';submit(w,form);await waitFor(()=>/first and last sticker number/.test(notice()));assert.equal(sent.length,1);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM batches').get().n,0);
 }finally{dom?.window.close();f.close();}
});

test('Safari: added without any required field, saved in Print log and printed without a QR code',async()=>{
 const f=await fixture();let dom;try{
 dom=domFor(f,'/#generate');const w=dom.window,d=w.document,printed=[];
 w.generateSafariPdf=async(safaris,settings)=>{printed.push({safaris,settings});return new w.Blob(['%PDF-test\n%%EOF\n']);};
 const append=d.head.appendChild.bind(d.head);
 d.head.appendChild=element=>{const result=append(element);if(element.src?.endsWith('/vendor/pdf.js'))queueMicrotask(()=>element.onload());return result;};
 await waitFor(()=>d.querySelector('#addSafari'));
 const form=d.querySelector('#addSafari');
 for(const [key,value]of Object.entries({office:'Izan Caravan',arrival:'2026-10-21',departure:'2026-10-24',pax:'12'}))form.querySelector(`[name=${key}]`).value=value;
 submit(w,form,form.querySelector('[value=print]'));
 await waitFor(()=>printed.length===1);await allDates(w,d);await waitFor(()=>d.querySelector('.safari-check'));
 const [card]=printed[0].safaris;assert.deepEqual([card.office,card.arrival,card.departure,card.pax],['Izan Caravan','2026-10-21','2026-10-24',12]);
 assert.equal(printed[0].settings.widthMm,76.2);
 // No QR Tray here: the PDF is still saved in Print log, no QR cards are issued, and the notice says what to do.
 await waitFor(()=>/PDF saved in Print log\. The printer library did not load/.test(d.querySelector('#notice').textContent));
 assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM batches WHERE kind='safari' AND pdf IS NOT NULL").get().n,1);assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM cards').get().n,0);
 assert.equal(f.db.prepare("SELECT printer_status FROM batches").get().printer_status,'printer_error');
 const row=d.querySelector('.safari-check').closest('tr');assert.match(row.textContent,/Safari/);assert.match(row.textContent,/Izan Caravan/);assert.ok(row.querySelector('a[href$="/pdf"]'),'View PDF link on the Safari row');
 row.querySelector('.print-safari').click();await waitFor(()=>printed.length===2);assert.equal(printed[1].safaris[0].office,'Izan Caravan');
 await waitFor(()=>f.db.prepare('SELECT COUNT(*) AS n FROM batches').get().n===2);
 // Selecting a Safari card and a tour prints the sticker and the tour's QR cards.
 await tour(f,1);d.querySelector('#tourFilters').dispatchEvent(new w.Event('submit',{cancelable:true}));
 await waitFor(()=>d.querySelector('.tour-check'));
 const all=d.querySelector('#allTours');all.checked=true;all.dispatchEvent(new w.Event('change'));assert.equal(d.querySelector('.safari-check').checked,false);
 d.querySelector('.safari-check').checked=true;d.querySelector('.safari-check').dispatchEvent(new w.Event('change'));d.querySelector('#printSelected').click();
 await waitFor(()=>printed.length===3&&f.db.prepare('SELECT COUNT(*) AS n FROM batches').get().n===4);
 w.location.hash='prints';await waitFor(()=>/Safari stickers/.test(d.querySelector('#main table')?.textContent||''));
 assert.equal([...d.querySelectorAll('#main tbody tr')].filter(r=>/Safari stickers/.test(r.textContent)).length,3);
 // An entirely blank Safari card is allowed.
 w.location.hash='generate';await waitFor(()=>d.querySelector('#addSafari'));
 submit(w,d.querySelector('#addSafari'),d.querySelector('#addSafari [value=save]'));
 await waitFor(()=>d.querySelector('#tourFilters'));await allDates(w,d);
 await waitFor(()=>d.querySelectorAll('.safari-check').length===2);
 }finally{dom?.window.close();f.close();}
});

function fakeFolder(name){
 const dirs=new Map(),files=new Map();
 return {name,kind:'directory',dirs,files,
  async getDirectoryHandle(n,{create}={}){if(!dirs.has(n)){if(!create)throw Object.assign(new Error('Not found'),{name:'NotFoundError'});dirs.set(n,fakeFolder(n));}return dirs.get(n);},
  async getFileHandle(n){return{async createWritable(){let data='';return{async write(d){data+=d;},async close(){files.set(n,data);}};}};},
  async queryPermission(){return 'granted';},async requestPermission(){return 'granted';}};
}
async function archiveFixture(){
 const f=await fixture();const t=await tour(f,2),{cards}=await issue(f,t.id);
 await scan(f,cards[0].token);
 f.setTime('2026-10-21T09:30:00Z');await scan(f,'=HYPERLINK("bad")');f.setTime('2026-10-22T04:00:00Z');await scan(f,cards[1].token);
 return f;
}
async function startArchive(w,d){
 await waitFor(()=>d.querySelector('#readyList b'));
 const input=d.querySelector('#clearForm [name=before]');input.value='2026-10-22';input.dispatchEvent(new w.Event('change'));
 await waitFor(()=>d.querySelector('#readyList b')?.textContent==='2');
 submit(w,d.querySelector('#clearForm'),d.querySelector('#archiveClear'));
 await waitFor(()=>/Archived and cleared/.test(d.querySelector('#archiveProgress').textContent));
}

test('archive & clear saves CSV folders inside Mawaid Archive, then clears only older records',async()=>{
 const f=await archiveFixture();let dom;try{
 dom=domFor(f,'/#settings');const w=dom.window,d=w.document,documents=fakeFolder('Documents');let picks=0;
 w.showDirectoryPicker=async()=>{picks++;return documents;};
 await startArchive(w,d);
 const root=documents.dirs.get('Mawaid Archive');assert.ok(root);assert.equal(root.dirs.size,1);
 const [name,archive]=[...root.dirs][0];assert.match(name,/^Archive \d{4}-\d{2}-\d{2} \d{2}\.\d{2}$/);
 assert.deepEqual([...archive.files.keys()].sort(),['cards.csv','daily-meal-summary.csv','meals-served.csv','print-log.csv','read-me.txt','scan-log.csv','tours.csv']);
 const scans=archive.files.get('scan-log.csv');assert.match(scans,/26\/3205,FH Kuwait,1,Admitted,admitted/);assert.match(scans,/Declined,unknown card/);
 assert.match(archive.files.get('daily-meal-summary.csv'),/2026-10-21,26\/3205,FH Kuwait,2,1,0,0/);
 assert.ok(![...archive.files.keys()].some(n=>n.endsWith('.pdf')));
 assert.match(d.querySelector('#archiveProgress').textContent,/2 scan records, 1 meals served/);
 assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM scan_logs WHERE date<'2026-10-22'").get().n,0);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM admissions').get().n,1);
 // A second archive in the same minute gets its own folder.
 await waitFor(()=>!d.querySelector('#archiveClear').disabled);
 submit(w,d.querySelector('#clearForm'),d.querySelector('#archiveClear'));
 await waitFor(()=>root.dirs.size===2);assert.ok([...root.dirs.keys()].some(n=>n.endsWith('(2)')));
 }finally{dom?.window.close();f.close();}
});

test('archive downloads a zip where folders are unavailable; delete asks before removing records',async()=>{
 const f=await archiveFixture();let dom;try{
 dom=domFor(f,'/#settings');const w=dom.window,d=w.document;let blob;
 w.URL.createObjectURL=b=>{blob=b;return 'blob:test';};w.URL.revokeObjectURL=()=>{};
 await waitFor(()=>/zip/.test(d.querySelector('#folderLine')?.textContent));
 await startArchive(w,d);
 const bytes=Buffer.from(await blob.arrayBuffer()),text=bytes.toString('latin1');
 assert.equal(text.slice(0,2),'PK');assert.match(text,/Mawaid Archive\/Archive [^/]+\/scan-log\.csv/);assert.match(text,/'=HYPERLINK|unknown card/);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM scan_logs').get().n,1);
 f.setTime('2026-10-23T04:00:00Z');
 const input=d.querySelector('#clearForm [name=before]');input.value='2026-10-23';input.dispatchEvent(new w.Event('change'));
 await waitFor(()=>!d.querySelector('#deleteRecords').disabled&&d.querySelector('#readyList b')?.textContent==='1');
 d.querySelector('#deleteRecords').click();await waitFor(()=>d.querySelector('#confirmDelete'));
 d.querySelector('#cancelDelete').click();assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM scan_logs').get().n,1);
 d.querySelector('#deleteRecords').click();await waitFor(()=>d.querySelector('#confirmDelete'));d.querySelector('#confirmDelete').click();
 await waitFor(()=>/^Deleted 1 scan records/.test(d.querySelector('#archiveProgress').textContent));
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM scan_logs').get().n,0);
 }finally{dom?.window.close();f.close();}
});

test('tours: Show and Sort by dropdowns reload the list; Safari cards sort alongside tours',async()=>{
 const f=await fixture();let dom;try{
 const done=await tour(f,1,{tour_id:'26/9',arrival:'2026-10-21',departure:'2026-10-22'});
 await tour(f,2,{tour_id:'26/10',arrival:'2026-10-25',departure:'2026-10-27'});await tour(f,1,{tour_id:'26/100',arrival:'2026-11-02',departure:'2026-11-04'});
 await f.admin.post('/api/safaris').send({tour_id:'26/50',office:'Izan Caravan',arrival:'2026-10-30',departure:'2026-11-01'}).expect(201);
 await issue(f,done.id);
 dom=domFor(f);const w=dom.window,d=w.document,order=()=>[...d.querySelectorAll('#tourTable tbody tr td:nth-child(2) strong')].map(s=>s.textContent).join(' ');
 await allDates(w,d);
 await waitFor(()=>order()==='26/100 26/50 26/10 26/9');
 const pick=(name,value)=>{const s=d.querySelector(`[name=${name}]`);s.value=value;s.dispatchEvent(new w.Event('change',{bubbles:true}));};
 pick('sort','tour');await waitFor(()=>order()==='26/9 26/10 26/50 26/100');
 pick('sort','oldest');await waitFor(()=>order()==='26/9 26/10 26/50 26/100');
 pick('status','printed');await waitFor(()=>order()==='26/9');
 pick('status','unprinted');await waitFor(()=>order()==='26/10 26/50 26/100');
 d.querySelector('[name=q]').value='nothing like this';submit(w,d.querySelector('#tourFilters'));
 await waitFor(()=>/No tours match/.test(d.querySelector('#tourTable').textContent));
 // Reset returns to the defaults: today's arrivals, newest first.
 d.querySelector('#tourFilters').reset();
 assert.equal(d.querySelector('[name=arrival]').value,karbalaToday());assert.equal(d.querySelector('[name=sort]').value,'newest');
 await allDates(w,d);await waitFor(()=>order()==='26/100 26/50 26/10 26/9');
 }finally{dom?.window.close();f.close();}
});

test('filters apply as they change, and a tour ID search looks across every date',async()=>{
 const f=await fixture();let dom;try{
 const due=await tour(f,1,{tour_id:'26/9',arrival:'2026-10-21',departure:'2026-10-22'});
 const early=await tour(f,1,{tour_id:'26/3300',arrival:'2026-10-22',departure:'2026-10-24'});
 const dueCards=(await issue(f,due.id)).cards,earlyCards=(await issue(f,early.id)).cards;f.setTime('2026-10-21T09:30:00Z');
 await scan(f,dueCards[0].token).expect(200);await scan(f,earlyCards[0].token).expect(200);
 dom=domFor(f);const w=dom.window,d=w.document,order=()=>[...d.querySelectorAll('#tourTable tbody tr td:nth-child(2) strong')].map(s=>s.textContent).join(' ');
 const set=(form,name,value,type)=>{const input=d.querySelector(`#${form} [name=${name}]`);input.value=value;input.dispatchEvent(new w.Event(type,{bubbles:true}));};
 assert.equal(d.querySelector('#tourFilters button:not([type=reset])'),null,'no Apply button');
 await waitFor(()=>order()==='26/9');
 // Picking a date shows that date's arrivals straight away.
 set('tourFilters','arrival','2026-10-22','change');await waitFor(()=>order()==='26/3300');
 set('tourFilters','arrival','2026-10-21','change');await waitFor(()=>order()==='26/9');
 // Typing a tour ID finds it on any arrival date, while the date stays selected for when the search is cleared.
 set('tourFilters','q','3300','input');await waitFor(()=>order()==='26/3300');
 assert.match(d.querySelector('#tourCount').textContent,/all dates/);assert.ok(d.querySelector('#tourFilters [name=arrival]').closest('label').classList.contains('ignored'));
 assert.equal(d.querySelector('#tourFilters [name=arrival]').value,'2026-10-21');
 set('tourFilters','q','','input');await waitFor(()=>order()==='26/9');
 assert.ok(!d.querySelector('#tourFilters [name=arrival]').closest('label').classList.contains('ignored'));
 // The scan log works the same way: a tour ID finds its scans whatever date is picked.
 w.location.hash='logs';await waitFor(()=>d.querySelector('#logFilters'));
 assert.equal(d.querySelector('#logFilters button:not([type=reset])'),null,'no Apply button');
 await waitFor(()=>/26\/3300/.test(d.querySelector('#logTable').textContent));
 set('logFilters','date','2026-10-20','change');await waitFor(()=>/No scans match/.test(d.querySelector('#logTable').textContent));
 set('logFilters','tour','3300','input');await waitFor(()=>/26\/3300/.test(d.querySelector('#logTable').textContent));
 set('logFilters','tour','','input');await waitFor(()=>/No scans match/.test(d.querySelector('#logTable').textContent));
 // The daily summary follows its date without pressing Refresh.
 w.location.hash='summary';await waitFor(()=>d.querySelector('[data-count=scans]')?.textContent==='1');
 set('summaryFilters','date','2026-10-20','change');await waitFor(()=>d.querySelector('[data-count=scans]').textContent==='0');
 }finally{dom?.window.close();f.close();}
});

test('daily summary shows each meal and total; scanner status pauses in hidden tabs',async()=>{
 const f=await fixture();let dom;try{
 const t=await tour(f,1),{cards}=await issue(f,t.id);
 for(const time of ['2026-10-21T04:00:00Z','2026-10-21T10:00:00Z','2026-10-21T16:30:00Z']){f.setTime(time);await scan(f,cards[0].token);}
 dom=domFor(f,'/#summary');const w=dom.window,d=w.document;
 await waitFor(()=>d.querySelector('[data-count=dinner]'));
 for(const meal of ['breakfast','lunch','dinner'])assert.equal(d.querySelector(`[data-count=${meal}]`).textContent,'1');
 assert.equal(d.querySelector('[data-count=scans]').textContent,'3');assert.doesNotMatch(d.querySelector('#summaryContent').textContent,/people staying|tour/i);
 dom.window.close();dom=undefined;
 // Capture the timer callback instead of waiting a minute.
 dom=new JSDOM(html,{url:'http://localhost:3000/scanner',runScripts:'outside-only',pretendToBeVisual:true});
 const phone=dom.window;let tick,interval,statusRequests=0,hidden=false;
 Object.defineProperty(phone.document,'hidden',{get:()=>hidden});
 phone.setInterval=(fn,ms)=>{tick=fn;interval=ms;return 1;};phone.clearInterval=()=>{};
 phone.fetch=async(url)=>{if(url.startsWith('/api/scanner/data'))statusRequests++;return{ok:true,json:async()=>({date:'2026-10-21',meal:'dinner',mealLabel:'Dinner'})};};
 phone.eval(js);await waitFor(()=>tick);assert.equal(interval,60000);assert.equal(statusRequests,1);
 hidden=true;await tick();assert.equal(statusRequests,1);
 hidden=false;phone.document.dispatchEvent(new phone.Event('visibilitychange'));await waitFor(()=>statusRequests===2);
 }finally{dom?.window.close();f.close();}
});

test('daily summary has All, Men’s and Women’s views of the same screen, and remembers the view',async()=>{
 const f=await fixture();let dom;try{
 const t=await tour(f,3),{cards}=await issue(f,t.id);f.setTime('2026-10-21T10:00:00Z');
 const gateScan=(card,gate)=>f.scanner.post('/api/scan').send({code:`MW1:${card}`,requestKey:randomUUID(),gate});
 await gateScan(cards[0].token,'men');await gateScan(cards[1].token,'women');await gateScan(cards[2].token,'women');
 dom=domFor(f,'/#summary');const w=dom.window,d=w.document,count=key=>d.querySelector(`[data-count=${key}]`)?.textContent;
 const lunch=()=>d.querySelector('#tourReport tbody td.meal:nth-of-type(5) b')?.textContent;
 await waitFor(()=>count('lunch')==='3');
 assert.deepEqual([...d.querySelectorAll('.summary-tab')].map(b=>b.textContent),['All','Men’s','Women’s']);
 assert.equal(d.querySelector('.summary-tab.active').dataset.view,'all');
 assert.equal(d.querySelector('[data-split=men-lunch]').textContent,'1');assert.equal(d.querySelector('[data-split=women-lunch]').textContent,'2');
 assert.equal(d.querySelector('[data-split=none-lunch]'),null,'no “no scanner” line when every scan has one');
 assert.equal(lunch(),'3');
 d.querySelector('.summary-tab.men').click();
 await waitFor(()=>count('lunch')==='1'&&lunch()==='1');
 assert.equal(d.querySelector('.summary-tab.men').getAttribute('aria-selected'),'true');assert.equal(d.querySelector('[data-split=men-lunch]'),null);
 assert.match(d.querySelector('#summaryContent h2').textContent,/Men’s scanner/);assert.match(d.querySelector('#tourReport h2').textContent,/Men’s scanner/);
 d.querySelector('.summary-tab.women').click();
 await waitFor(()=>count('lunch')==='2'&&count('scans')==='2'&&lunch()==='2');
 assert.equal(JSON.parse(w.localStorage.getItem('mawaidSummaryView')),'women');
 // The view follows the date too.
 const date=d.querySelector('#summaryFilters [name=date]');date.value='2026-10-20';date.dispatchEvent(new w.Event('change',{bubbles:true}));
 await waitFor(()=>count('scans')==='0');assert.equal(d.querySelector('.summary-tab.active').dataset.view,'women');
 }finally{dom?.window.close();f.close();}
});

test('By tour groups offices, then sorts most scans first for the current Karbala meal on each refresh',async()=>{
 const f=await fixture();let dom;try{
 const clocks=['2026-10-21T04:00:00Z','2026-10-21T10:00:00Z','2026-10-21T16:22:00Z'];
 // Tour IDs deliberately conflict with meal counts, and Zulu must stay below Alpha even with more scans.
 for(const [tour_id,office,counts] of [['26/10','Alpha',[0,3,1]],['26/2','Alpha',[3,0,2]],['26/3','Alpha',[1,1,0]],['26/11','Alpha',[0,0,0]],['26/1','Zulu',[3,3,3]]]){
  const t=await tour(f,3,{tour_id,office}),{cards}=await issue(f,t.id);
  for(let meal=0;meal<clocks.length;meal++){
   f.setTime(clocks[meal]);
   for(const card of cards.slice(0,counts[meal]))assert.equal((await scan(f,card.token)).body.status,'green');
  }
 }
 f.setTime(clocks[0]);dom=domFor(f,'/#summary');const w=dom.window,d=w.document;
 const order=()=>[...d.querySelectorAll('#tourReport tbody tr')].map(row=>row.querySelector('strong').textContent);
 const expected=[['26/2','26/3','26/10','26/11','26/1'],['26/10','26/3','26/2','26/11','26/1'],['26/2','26/10','26/3','26/11','26/1']];
 for(let meal=0;meal<clocks.length;meal++){
  if(meal){f.setTime(clocks[meal]);submit(w,d.querySelector('#summaryFilters'));}
  await waitFor(()=>order().join(',')===expected[meal].join(','));
  assert.match(d.querySelector('#tourReport p').textContent,new RegExp(`most ${['breakfast','lunch','dinner'][meal]} scans first`));
 }
 assert.equal(d.querySelector('[data-count=scans]').textContent,'20');
 }finally{dom?.window.close();f.close();}
});

test('add tour needs the full tour ID; an ID already in the app asks only for PAX and dates, with no person list',async()=>{
 const f=await fixture();let dom;try{
 const listed=await tour(f,2);await issue(f,listed.id);
 dom=domFor(f,'/#generate');const w=dom.window,d=w.document;
 await waitFor(()=>d.querySelector('#addTour'));
 const form=d.querySelector('#addTour'),id=form.querySelector('[name=tour_id]'),office=form.querySelector('[name=office]');
 assert.doesNotMatch(form.textContent,/Replace cards|optional\)\s*$/);assert.equal(id.required,true);assert.match(id.placeholder,/26\/5253/);
 const fill=values=>{for(const [key,value] of Object.entries(values))form.querySelector(`[name=${key}]`).value=value;};
 // The short form is refused with a clear reason (the browser checks the pattern too).
 fill({tour_id:'3205',office:'FH Kuwait',pax:'1',arrival:'2026-10-21',departure:'2026-10-23'});
 assert.ok(new RegExp(`^(?:${id.pattern})$`,'v').test('26/3205')&&!new RegExp(`^(?:${id.pattern})$`,'v').test('3205'));
 submit(w,form,form.querySelector('[value=save]'));
 await waitFor(()=>/full tour ID with its year, such as 26\/5253/.test(d.querySelector('#notice').textContent));
 // Typing a tour ID already in the app says so and fills in its office; only PAX and dates remain.
 fill({office:''});id.value='26/3205';id.dispatchEvent(new w.Event('input',{bubbles:true}));
 await waitFor(()=>!d.querySelector('#existingTour').hidden);
 assert.match(d.querySelector('#existingTour').textContent,/Tour 26\/3205 is already in the app \(FH Kuwait, 2026-10-21 to 2026-10-23\)/);
 assert.equal(office.value,'FH Kuwait');assert.equal(office.required,false);
 fill({pax:'3',arrival:'2026-10-22',departure:'2026-10-24'});submit(w,form,form.querySelector('[value=save]'));
 await waitFor(()=>f.db.prepare('SELECT COUNT(*) AS n FROM tours').get().n===2);
 assert.deepEqual({...f.db.prepare('SELECT tour_id,shared_tour_id,office,pax,arrival,departure FROM tours WHERE shared_tour_id IS NOT NULL').get()},{tour_id:null,shared_tour_id:'26/3205',office:'FH Kuwait',pax:3,arrival:'2026-10-22',departure:'2026-10-24'});
 assert.equal(d.querySelector('#peopleDialog').hasAttribute('open'),false);
 await waitFor(()=>/Cards added under tour 26\/3205/.test(d.querySelector('#notice').textContent));
 // Back on Tours, a search for the ID lists both stays under it; the new one is ready to print.
 await waitFor(()=>d.querySelector('#tourFilters'));d.querySelector('#tourFilters [name=q]').value='26/3205';submit(w,d.querySelector('#tourFilters'));
 await waitFor(()=>d.querySelectorAll('#tourTable tbody tr').length===2);
 assert.equal(d.querySelectorAll('.tour-check:not(:disabled)').length,1);
 assert.deepEqual([...d.querySelectorAll('#tourTable tbody tr td:nth-child(2)')].map(c=>c.textContent),['26/3205','26/3205']);
 // A different ID clears the filled-in office and asks for it again.
 w.location.hash='generate';await waitFor(()=>d.querySelector('#addTour [name=tour_id]'));
 const again=d.querySelector('#addTour');again.querySelector('[name=tour_id]').value='26/3205';again.querySelector('[name=tour_id]').dispatchEvent(new w.Event('input',{bubbles:true}));
 await waitFor(()=>again.querySelector('[name=office]').value==='FH Kuwait');
 again.querySelector('[name=tour_id]').value='26/9999';again.querySelector('[name=tour_id]').dispatchEvent(new w.Event('input',{bubbles:true}));
 await waitFor(()=>d.querySelector('#existingTour').hidden&&again.querySelector('[name=office]').value==='');
 assert.equal(again.querySelector('[name=office]').required,true);
 }finally{dom?.window.close();f.close();}
});

test('scanner camera: a card held up keeps its green result and is not read again as ALREADY SCANNED',async()=>{
 const f=await fixture();let dom;try{
 const t=await tour(f,2),{cards}=await issue(f,t.id);f.setTime('2026-10-21T09:30:00Z');// Lunch in Karbala.
 dom=new JSDOM(html,{url:'https://localhost:3000/scanner',runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window,d=w.document;let decode;
 w.fetch=async(url,options={})=>{const path=new URL(url,w.location.href).pathname+new URL(url,w.location.href).search;let req=options.method==='POST'?f.scanner.post(path):f.scanner.get(path);if(options.body)req=req.send(JSON.parse(options.body));const r=await req;return{ok:r.status<300,status:r.status,json:async()=>r.body};};
 Object.defineProperty(w,'isSecureContext',{value:true});
 w.MawaidCamera=class{async start(camera,config,onDecode){decode=onDecode;}async stop(){}clear(){}};
 w.eval(js);
 await waitFor(()=>d.querySelector('#scanResult')?.textContent.includes('Ready to scan'));
 d.querySelector('#startCamera').click();await waitFor(()=>decode);
 const logs=()=>f.db.prepare('SELECT reason FROM scan_logs ORDER BY id').all().map(r=>r.reason);
 // The guest holds the card in front of the camera for 4.5 s: the camera reads it over and over.
 const held=`MW1:${cards[0].token}`;
 for(let n=0;n<45;n++){decode(held);await new Promise(r=>setTimeout(r,100));}
 assert.deepEqual(logs(),['admitted']);
 assert.equal(d.querySelector('#scanResult strong').textContent,'ALLOW');assert.ok(d.querySelector('#scanResult').classList.contains('green'));
 // The next guest's card is checked straight away, even while the first is still in view.
 decode(held);decode(`MW1:${cards[1].token}`);
 await waitFor(()=>logs().length===2);assert.deepEqual(logs(),['admitted','admitted']);
 // Out of view for longer than the wait, then shown again: a real second attempt is still caught and timed.
 await new Promise(r=>setTimeout(r,8200));decode(held);
 await waitFor(()=>d.querySelector('#scanResult strong')?.textContent==='ALREADY SCANNED');
 assert.match(d.querySelector('#scanResult').textContent,/at 12:30 pm \(0 s ago\)/);
 assert.deepEqual(logs(),['admitted','admitted','already_scanned']);
 }finally{dom?.window.close();f.close();}
});

test('an offline phone lets every breakfast QR in and the server counts each person once',async()=>{
 const f=await fixture();let dom;try{
 const t=await tour(f,2),{cards}=await issue(f,t.id);f.setTime('2026-10-21T04:00:00Z');
 dom=domFor(f,'/scanner',{signedIn:false});const w=dom.window,d=w.document,online=w.fetch;let offline=false;
 Object.defineProperty(w.crypto,'subtle',{value:globalThis.crypto.subtle});w.TextEncoder=TextEncoder;
 w.fetch=async(url,options)=>{if(offline)throw new TypeError('Failed to fetch');return online(url,options);};
 await waitFor(()=>/2 cards on this phone/.test(d.querySelector('#scannerStatus')?.textContent||''));
 const form=d.querySelector('#manualScan'),input=d.querySelector('#manualCode');
 const result=async(code,text,wait=1400)=>{await new Promise(r=>setTimeout(r,wait));d.querySelector('#scanResult').className='scan-result';input.value=code;submit(w,form);
  await waitFor(()=>d.querySelector('#scanResult').classList.contains('green'));assert.match(d.querySelector('#scanResult').textContent,text);};
 offline=true;
 await result(`MW1:${cards[0].token}`,/ALLOW.*Checked offline/,0);
 await result(`MW1:${cards[0].token}`,/already counted for breakfast, at 7:00 am/,3100);
 await result('MW1:unknown',/open to all/);
 offline=false;d.dispatchEvent(new w.Event('visibilitychange'));
 await waitFor(()=>JSON.parse(w.localStorage.getItem('mawaidScanQueue')).length===0);
 assert.deepEqual(f.db.prepare('SELECT reason FROM scan_logs ORDER BY id').all().map(r=>r.reason),['admitted','breakfast_repeat','breakfast_unlisted']);
 assert.equal((await f.admin.get('/api/summary?date=2026-10-21')).body.breakfast,1);
 }finally{dom?.window.close();f.close();}
});

test('scanner keeps checking cards offline with a full-screen result, then sends the scans when back online',async()=>{
 const f=await fixture();let dom;try{
 const t=await tour(f,2),{cards}=await issue(f,t.id);f.setTime('2026-10-21T16:22:00Z');
 dom=domFor(f,'/scanner',{signedIn:false});const w=dom.window,d=w.document,online=w.fetch;let offline=false;
 Object.defineProperty(w.crypto,'subtle',{value:globalThis.crypto.subtle});w.TextEncoder=TextEncoder;
 w.fetch=async(url,options)=>{if(offline)throw new TypeError('Failed to fetch');return online(url,options);};
 await waitFor(()=>d.querySelector('#scanResult')?.textContent.includes('Ready to scan'));
 assert.match(d.querySelector('#scannerStatus').textContent,/2 cards on this phone/);assert.equal(d.querySelector('#linkChip').textContent,'Online');
 const form=d.querySelector('#manualScan'),input=d.querySelector('#manualCode'),send=code=>{input.value=code;submit(w,form);};
 offline=true;send(`MW1:${cards[0].token}`);
 await waitFor(()=>d.querySelector('#scanResult').classList.contains('green'));
 assert.equal(d.querySelector('#flash').hidden,false);assert.equal(d.querySelector('#flash').className,'flash green');
 assert.match(d.querySelector('#scanResult').textContent,/Checked offline/);assert.equal(d.querySelector('#linkChip').textContent,'Offline');
 // The green flash clears in under a second and the next card is scanned straight away.
 const shown=Date.now();await waitFor(()=>d.querySelector('#flash').hidden);assert.ok(Date.now()-shown<1000,`green flash stayed ${Date.now()-shown} ms`);
 // The scanner takes the next card a few milliseconds after the flash clears.
 await new Promise(r=>setTimeout(r,50));
 d.querySelector('#scanResult').className='scan-result';send(`MW1:${cards[1].token}`);
 await waitFor(()=>d.querySelector('#scanResult').classList.contains('green'));assert.match(d.querySelector('#scanResult').textContent,/Person 2/);
 await new Promise(r=>setTimeout(r,3100));send(`MW1:${cards[0].token}`);
 await waitFor(()=>d.querySelector('#scanResult strong').textContent==='ALREADY SCANNED');
 assert.equal(d.querySelector('#flash').className,'flash red');assert.match(d.querySelector('#scanResult').textContent,/at 7:22 pm/);
 await new Promise(r=>setTimeout(r,1400));send('MW1:unknown');
 await waitFor(()=>/Not a meal card/.test(d.querySelector('#scanResult').textContent));assert.equal(d.querySelector('#scanResult').className,'scan-result red');
 assert.equal(JSON.parse(w.localStorage.getItem('mawaidScanQueue')).length,4);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM scan_logs').get().n,0);
 // Back online: the next status check sends the queued scans, oldest first.
 offline=false;d.dispatchEvent(new w.Event('visibilitychange'));
 await waitFor(()=>JSON.parse(w.localStorage.getItem('mawaidScanQueue')).length===0);
 assert.equal(f.db.prepare('SELECT meal FROM admissions').get().meal,'dinner');
 assert.deepEqual(f.db.prepare('SELECT reason,offline FROM scan_logs ORDER BY id').all().map(r=>[r.reason,r.offline]),[['admitted',1],['admitted',1],['already_scanned',1],['unknown_card',1]]);
 await waitFor(()=>d.querySelector('#linkChip').textContent==='Online');
 // Online again, a duplicate is still caught by the server.
 await new Promise(r=>setTimeout(r,1400));send(`MW1:${cards[0].token}`);
 await waitFor(()=>/Already admitted/.test(d.querySelector('#scanResult').textContent)&&!/offline/.test(d.querySelector('#scanResult').textContent));
 }finally{dom?.window.close();f.close();}
});

test('an offline phone lets in a card printed after its last update, and the server checks it once back online',async()=>{
 const f=await fixture();let dom;try{
 const t=await tour(f,2);await issue(f,t.id);f.setTime('2026-10-21T16:22:00Z');
 dom=domFor(f,'/scanner',{signedIn:false});const w=dom.window,d=w.document,online=w.fetch;let offline=false;
 Object.defineProperty(w.crypto,'subtle',{value:globalThis.crypto.subtle});w.TextEncoder=TextEncoder;
 w.fetch=async(url,options)=>{if(offline)throw new TypeError('Failed to fetch');return online(url,options);};
 await waitFor(()=>d.querySelector('#scanResult')?.textContent.includes('Ready to scan'));
 assert.match(d.querySelector('#scannerStatus').textContent,/2 cards on this phone, updated 7:22 pm/);
 // The phone loses its connection; meanwhile a new arrival's cards are printed.
 offline=true;
 const late=await tour(f,2,{tour_id:'26/3389',office:'FH America'}),{cards:lateCards}=await issue(f,late.id);
 const form=d.querySelector('#manualScan'),input=d.querySelector('#manualCode'),send=code=>{input.value=code;submit(w,form);};
 const shown=()=>d.querySelector('#scanResult');
 send(`MW1:${lateCards[0].token}`);
 await waitFor(()=>shown().classList.contains('green'));
 assert.match(shown().textContent,/ALLOW/);assert.match(shown().textContent,/cannot check yet/);
 assert.match(shown().textContent,/Checked offline · card list from 7:22 pm/);
 // A code that is not a printed card is still turned away.
 await new Promise(r=>setTimeout(r,1000));send('MW1:not-a-card');
 await waitFor(()=>shown().classList.contains('red'));assert.match(shown().textContent,/DO NOT ADMIT.*Not a meal card/);
 // A list from an earlier day shows its date, so staff can see it is out of date.
 f.setTime('2026-10-22T09:30:00Z');d.dispatchEvent(new w.Event('visibilitychange'));
 await new Promise(r=>setTimeout(r,1400));send(`MW1:${lateCards[1].token}`);
 await waitFor(()=>/card list from 21 Oct, 7:22 pm/.test(shown().textContent));
 // Back online: the list is brought up to date and the scans are sent and checked by the server.
 offline=false;d.dispatchEvent(new w.Event('visibilitychange'));
 await waitFor(()=>JSON.parse(w.localStorage.getItem('mawaidScanQueue')).length===0&&d.querySelector('#linkChip').textContent==='Online');
 assert.deepEqual(f.db.prepare('SELECT date,meal,reason,offline FROM scan_logs ORDER BY id').all().map(r=>[r.date,r.meal,r.reason,r.offline]),
  [['2026-10-21','dinner','admitted',1],['2026-10-21','dinner','unknown_card',1],['2026-10-22','lunch','admitted',1]]);
 assert.match(d.querySelector('#scannerStatus').textContent,/4 cards on this phone, updated 12:30 pm/);
 }finally{dom?.window.close();f.close();}
});

test('scanner tabs: Men’s and Women’s scans are recorded, kept offline, and counted in the scan log',async()=>{
 const f=await fixture();let dom,admin;try{
 const t=await tour(f,3),{cards}=await issue(f,t.id);f.setTime('2026-10-21T16:22:00Z');
 dom=domFor(f,'/scanner',{signedIn:false});const w=dom.window,d=w.document,online=w.fetch;let offline=false;
 Object.defineProperty(w.crypto,'subtle',{value:globalThis.crypto.subtle});w.TextEncoder=TextEncoder;
 w.fetch=async(url,options)=>{if(offline)throw new TypeError('Failed to fetch');return online(url,options);};
 await waitFor(()=>d.querySelector('#scanResult')?.textContent.includes('Ready to scan'));
 const tabs=[...d.querySelectorAll('.gate-tab')];
 assert.deepEqual(tabs.map(b=>b.textContent),['Men’s','Women’s']);
 // A new phone starts on Men's.
 assert.equal(d.querySelector('.gate-tab.active').dataset.gate,'men');assert.equal(d.querySelector('#scannerTitle').textContent,'Men’s scanner');
 const form=d.querySelector('#manualScan'),input=d.querySelector('#manualCode'),send=code=>{input.value=code;submit(w,form);};
 send(`MW1:${cards[0].token}`);await waitFor(()=>d.querySelector('#scanResult').classList.contains('green'));
 tabs[1].click();assert.equal(d.querySelector('.gate-tab.active').dataset.gate,'women');assert.equal(tabs[1].getAttribute('aria-selected'),'true');
 assert.equal(JSON.parse(w.localStorage.getItem('mawaidScannerGate')),'women');
 await new Promise(r=>setTimeout(r,500));send(`MW1:${cards[1].token}`);
 await waitFor(()=>/Person 2/.test(d.querySelector('#scanResult').textContent));
 // Offline scans keep the tab they were made on.
 offline=true;await new Promise(r=>setTimeout(r,500));send(`MW1:${cards[2].token}`);
 await waitFor(()=>/Checked offline/.test(d.querySelector('#scanResult').textContent));
 assert.equal(JSON.parse(w.localStorage.getItem('mawaidScanQueue'))[0].gate,'women');
 offline=false;d.dispatchEvent(new w.Event('visibilitychange'));
 await waitFor(()=>JSON.parse(w.localStorage.getItem('mawaidScanQueue')).length===0);
 assert.deepEqual(f.db.prepare('SELECT person_no,gate,offline FROM scan_logs ORDER BY id').all().map(r=>[r.person_no,r.gate,r.offline]),[[1,'men',0],[2,'women',0],[3,'women',1]]);
 // The admin scan log shows each scan's scanner and the totals for each.
 admin=domFor(f,'/#logs');const a=admin.window.document;
 await waitFor(()=>a.querySelector('[data-gate-count=women]'));
 assert.equal(a.querySelector('[data-gate-count=men]').textContent,'1');assert.equal(a.querySelector('[data-gate-count=women]').textContent,'2');
 assert.match(a.querySelector('.gate-metric.women').textContent,/Dinner 2/);
 assert.equal([...a.querySelectorAll('#logTable .gate-chip')].map(c=>c.textContent).join(),'Women’s,Women’s,Men’s');
 const gateFilter=a.querySelector('#logFilters [name=gate]');gateFilter.value='men';gateFilter.dispatchEvent(new admin.window.Event('change',{bubbles:true}));
 await waitFor(()=>a.querySelectorAll('#logTable tbody tr').length===1);
 }finally{dom?.window.close();admin?.window.close();f.close();}
});

test('scanner: a card number typed under the camera is checked online and offline, like its QR',async()=>{
 const f=await fixture();let dom;try{
 const t=await tour(f,3),{cards}=await issue(f,t.id);f.setTime('2026-10-21T10:22:00Z');
 // A phone that saved its card list before card numbers existed downloads it again in full.
 const stale={hash:'hex',cards:{old:['p','t',1,0]},tours:{},served:{},servedDate:'2026-10-21',cardCursor:99,admissionCursor:0};
 dom=new JSDOM(html,{url:'http://localhost:3000/scanner',runScripts:'outside-only',pretendToBeVisual:true});dom.window.localStorage.setItem('mawaidScannerData',JSON.stringify(stale));dom.window.close();
 dom=domFor(f,'/scanner',{signedIn:false});const w=dom.window,d=w.document,online=w.fetch;let offline=false,requests=[];
 Object.defineProperty(w.crypto,'subtle',{value:globalThis.crypto.subtle});w.TextEncoder=TextEncoder;
 w.fetch=async(url,options)=>{if(offline)throw new TypeError('Failed to fetch');requests.push(url);return online(url,options);};
 await waitFor(()=>d.querySelector('#scanResult')?.textContent.includes('Ready to scan'));
 const saved=JSON.parse(w.localStorage.getItem('mawaidScannerData'));
 assert.equal(saved.v,3);assert.equal(saved.cards.old,undefined,'the old list was replaced');
 assert.deepEqual(Object.values(saved.cards).map(c=>c.slice(4,6)).sort(),[[1,'3205'],[2,'3205'],[3,'3205']]);
 // The number box sits right under the camera preview, on the same screen, with a number keypad.
 const form=d.querySelector('#numberScan'),input=d.querySelector('#cardNumber');
 assert.equal(d.querySelector('#reader').nextElementSibling,form);assert.equal(input.getAttribute('inputmode'),'numeric');
 const send=value=>{input.value=value;submit(w,form);},result=()=>d.querySelector('#scanResult'),clear=()=>{result().className='scan-result';};
 send(' 01 3205 ');
 await waitFor(()=>result().classList.contains('green'));
 assert.equal(d.querySelector('#flash').className,'flash green');assert.match(result().textContent,/ALLOW/);assert.match(result().textContent,/No\. 013205/);
 assert.equal(input.value,'','the box is cleared for the next guest');
 assert.deepEqual({...f.db.prepare('SELECT person_id,typed_code,reason,offline FROM scan_logs').get()},{person_id:cards[0].person_id,typed_code:'013205',reason:'admitted',offline:0});
 // Not a card number: red at once, without asking the server. A typed green stays up longer than a camera one.
 await new Promise(r=>setTimeout(r,1900));clear();const before=requests.length;send('12a');
 await waitFor(()=>result().classList.contains('red'));assert.match(result().textContent,/not a card number/);assert.equal(requests.length,before);
 // A USB scanner typing a QR value into the box is checked as that QR.
 await new Promise(r=>setTimeout(r,1400));clear();send(`MW1:${cards[1].token}`);
 await waitFor(()=>result().classList.contains('green'));assert.match(result().textContent,/Person 2/);
 // Offline: the phone finds the card by its number and applies the same rules.
 offline=true;await new Promise(r=>setTimeout(r,500));clear();send('033205');
 await waitFor(()=>result().classList.contains('green'));assert.match(result().textContent,/Checked offline/);assert.match(result().textContent,/No\. 033205/);
 await new Promise(r=>setTimeout(r,1900));clear();send('033205');
 await waitFor(()=>result().querySelector('strong').textContent==='ALREADY SCANNED');
 await new Promise(r=>setTimeout(r,1400));clear();send('013205');
 await waitFor(()=>result().querySelector('strong').textContent==='ALREADY SCANNED');
 await new Promise(r=>setTimeout(r,1400));clear();send('093205');
 await waitFor(()=>/No card or tour on this phone’s list has this number/.test(result().textContent));
 assert.equal(JSON.parse(w.localStorage.getItem('mawaidScanQueue')).length,4);
 // Back online: the typed scans are sent with their numbers and recorded as offline.
 offline=false;d.dispatchEvent(new w.Event('visibilitychange'));
 await waitFor(()=>JSON.parse(w.localStorage.getItem('mawaidScanQueue')).length===0);
 assert.deepEqual(f.db.prepare('SELECT typed_code,reason,offline FROM scan_logs WHERE offline=1 ORDER BY id').all().map(r=>[r.typed_code,r.reason]),
  [['033205','admitted'],['033205','already_scanned'],['013205','already_scanned'],['093205','unknown_number']]);
 // The scan log marks typed scans.
 const admin=domFor(f,'/');try{const a=admin.window.document;admin.window.location.hash='#logs';
  await waitFor(()=>a.querySelector('#logTable table'));assert.equal([...a.querySelectorAll('#logTable .chip')].filter(c=>/^Typed \d+$/.test(c.textContent)).length,5);
 }finally{admin.window.close();}
 }finally{dom?.window.close();f.close();}
});

// Cards printed before card numbers have none under the QR. Typing 01 and the tour number checks guest 01's card, so the
// scanner says so; typing only the tour number counts a guest of the tour who has not eaten, online and offline.
test('scanner: a tour number typed for a card with no number, online and offline, and a guest’s own card later',async()=>{
 const f=await fixture();let dom;try{
 const t=await tour(f,4),{cards}=await issue(f,t.id);f.setTime('2026-10-21T10:22:00Z');
 dom=domFor(f,'/scanner',{signedIn:false});const w=dom.window,d=w.document,online=w.fetch;let offline=false,requests=[];
 Object.defineProperty(w.crypto,'subtle',{value:globalThis.crypto.subtle});w.TextEncoder=TextEncoder;
 w.fetch=async(url,options)=>{if(offline)throw new TypeError('Failed to fetch');requests.push(url);return online(url,options);};
 await waitFor(()=>d.querySelector('#scanResult')?.textContent.includes('Ready to scan'));
 const form=d.querySelector('#numberScan'),input=d.querySelector('#cardNumber');
 assert.match(d.querySelector('label[for="cardNumber"]').textContent,/No number on the card\? Type its tour number/);
 const send=value=>{input.value=value;submit(w,form);},result=()=>d.querySelector('#scanResult'),title=()=>result().querySelector('strong').textContent,clear=()=>{result().className='scan-result';};
 const wait=ms=>new Promise(r=>setTimeout(r,ms));
 send('013205');await waitFor(()=>result().classList.contains('green'));
 // Typing 01 and the tour number again is guest 01's card: the scanner says to type only the tour number.
 await wait(1900);clear();send('013205');
 await waitFor(()=>title()==='ALREADY SCANNED');assert.match(result().textContent,/No\. 013205 is guest 01’s card\. If this card has no number, type only its tour number/);
 await wait(1400);clear();send('3205');
 await waitFor(()=>result().classList.contains('green'));assert.match(result().textContent,/ALLOW/);assert.match(result().textContent,/Tour no\. 3205/);
 assert.equal(d.querySelector('#flash').className,'flash green');
 // Check pressed while the last result is still up keeps the number in the box instead of losing it.
 const before=requests.length;send('3205');await wait(100);assert.equal(input.value,'3205');assert.equal(requests.length,before);
 await wait(1900);clear();submit(w,form);
 await waitFor(()=>result().classList.contains('green'));assert.equal(input.value,'');
 const lunch=()=>f.db.prepare("SELECT p.person_no,a.by_tour FROM admissions a JOIN people p ON p.id=a.person_id WHERE a.meal='lunch' ORDER BY p.person_no").all().map(r=>[r.person_no,r.by_tour]);
 assert.deepEqual(lunch(),[[1,0],[3,1],[4,1]]);
 // Offline: guest 04's own card goes green and the tour-number meal moves to guest 02, the one guest left.
 offline=true;await wait(1900);clear();send(`MW1:${cards[3].token}`);
 await waitFor(()=>result().classList.contains('green'));assert.match(result().textContent,/Checked offline/);
 await wait(500);clear();send('3205');
 await waitFor(()=>title()==='ALREADY SCANNED');assert.match(result().textContent,/Every guest of this tour has already had this meal/);assert.match(result().textContent,/Tour no\. 3205/);
 await wait(1400);clear();send(`MW1:${cards[1].token}`);
 await waitFor(()=>title()==='ALREADY SCANNED');
 // Back online the server applies the same rule; the tour never gets more lunches than its PAX.
 offline=false;d.dispatchEvent(new w.Event('visibilitychange'));
 await waitFor(()=>JSON.parse(w.localStorage.getItem('mawaidScanQueue')).length===0);
 assert.deepEqual(f.db.prepare('SELECT person_no,reason,by_tour FROM scan_logs WHERE offline=1 ORDER BY id').all().map(r=>[r.person_no,r.reason,r.by_tour]),
  [[4,'admitted',null],[null,'tour_full',1],[2,'already_scanned',null]]);
 assert.deepEqual(lunch(),[[1,0],[2,1],[3,1],[4,0]]);
 // The phone's next download carries the moved meal.
 d.dispatchEvent(new w.Event('visibilitychange'));
 await waitFor(()=>Object.keys(JSON.parse(w.localStorage.getItem('mawaidScannerData')).tourServed).sort().join()===[cards[1].person_id,cards[2].person_id].map(id=>`${id}|lunch`).sort().join());
 // The scan log shows tour numbers apart from card numbers.
 const admin=domFor(f,'/');try{const a=admin.window.document;admin.window.location.hash='#logs';
  await waitFor(()=>a.querySelector('#logTable table'));const chips=[...a.querySelectorAll('#logTable .chip')].map(c=>c.textContent);
  assert.equal(chips.filter(c=>c==='Tour no. 3205').length,3);assert.equal(chips.filter(c=>c==='Typed 013205').length,2);
 }finally{admin.window.close();}
 }finally{dom?.window.close();f.close();}
});

// Live, 20–23 November 2026: offline phones turned away guests whose tour was in Karbala. See test/false-red.test.js.
test('an offline phone lets in a card whose stay has the wrong dates while the tour is here, and finds mistyped numbers',async()=>{
 const f=await fixture();let dom;try{
 const t=await tour(f,3);await issue(f,t.id);
 const december=randomUUID();f.db.prepare("INSERT INTO tours(id,tour_id,office,arrival,departure,pax,source,created_at) VALUES(?,'26/3205','FH Kuwait','2026-12-21','2026-12-26',2,'sheets',?)").run(december,f.getTime().toISOString());
 const {cards}=await issue(f,december);f.setTime('2026-10-21T10:00:00Z');
 dom=domFor(f,'/scanner',{signedIn:false});const w=dom.window,d=w.document,online=w.fetch;let offline=false;
 Object.defineProperty(w.crypto,'subtle',{value:globalThis.crypto.subtle});w.TextEncoder=TextEncoder;
 w.fetch=async(url,options)=>{if(offline)throw new TypeError('Failed to fetch');return online(url,options);};
 await waitFor(()=>/5 cards on this phone/.test(d.querySelector('#scannerStatus')?.textContent||''));
 const shown=()=>d.querySelector('#scanResult'),send=async(code,typed=false)=>{shown().className='scan-result';
  if(typed){d.querySelector('#cardNumber').value=code;submit(w,d.querySelector('#numberScan'));}else{d.querySelector('#manualCode').value=code;submit(w,d.querySelector('#manualScan'));}
  await waitFor(()=>/green|red/.test(shown().className));const text=shown().textContent;await new Promise(r=>setTimeout(r,1900));return text;};
 offline=true;
 // The December card, while the tour's October stay covers today.
 assert.match(await send(`MW1:${cards[0].token}`),/ALLOW.*Person 1.*Checked offline/);
 // 23205 typed for card 023205 (the leading zero left off): the October guest, the one staying today.
 assert.match(await send('23205',true),/ALLOW.*No\. 23205.*Checked offline/);
 // A card the phone has but whose stay it has not got cannot be checked offline: let in, checked by the server later.
 // (Here the stay's dates change so the next list leaves it out, while the phone keeps its cards.)
 f.db.prepare("UPDATE tours SET arrival='2026-10-19',departure='2026-10-20' WHERE id=?").run(december);
 offline=false;d.dispatchEvent(new w.Event('visibilitychange'));
 await waitFor(()=>JSON.parse(w.localStorage.getItem('mawaidScanQueue')).length===0&&!JSON.parse(w.localStorage.getItem('mawaidScannerData')).tours[december]);
 offline=true;
 assert.match(await send(`MW1:${cards[1].token}`),/ALLOW.*cannot check yet/);
 offline=false;d.dispatchEvent(new w.Event('visibilitychange'));
 await waitFor(()=>JSON.parse(w.localStorage.getItem('mawaidScanQueue')).length===0);
 assert.deepEqual(f.db.prepare('SELECT reason FROM scan_logs ORDER BY id').all().map(r=>r.reason),['admitted','admitted','admitted']);
 }finally{dom?.window.close();f.close();}
});

test('an offline phone stops a tour at its official PAX, replacement cards included',async()=>{
 const f=await fixture();let dom;try{
 const t=await tour(f,2),lost=(await f.admin.post('/api/tours').send({tour_id:'26/3205',pax:2,arrival:'2026-10-21',departure:'2026-10-23'}).expect(201)).body;
 const cards=[...(await issue(f,lost.id)).cards,...(await issue(f,t.id)).cards];f.setTime('2026-10-21T04:00:00Z');
 dom=domFor(f,'/scanner',{signedIn:false});const w=dom.window,d=w.document,online=w.fetch;let offline=false;
 Object.defineProperty(w.crypto,'subtle',{value:globalThis.crypto.subtle});w.TextEncoder=TextEncoder;
 w.fetch=async(url,options)=>{if(offline)throw new TypeError('Failed to fetch');return online(url,options);};
 await waitFor(()=>/4 cards on this phone/.test(d.querySelector('#scannerStatus')?.textContent||''));
 const shown=()=>d.querySelector('#scanResult'),send=async card=>{shown().className='scan-result';d.querySelector('#manualCode').value=`MW1:${card.token}`;submit(w,d.querySelector('#manualScan'));
  await waitFor(()=>/green|red/.test(shown().className));const text=shown().textContent;await new Promise(r=>setTimeout(r,1400));return text;};
 // One guest is let in by the server, the next by the phone alone: it counts both.
 assert.match(await send(cards[0]),/ALLOW/);offline=true;
 assert.match(await send(cards[2]),/ALLOW.*Checked offline/);
 assert.match(await send(cards[1]),/DO NOT ADMIT.*Every guest counted for this meal has already eaten.*Checked offline/);
 assert.match(await send(cards[0]),/ALREADY SCANNED/);
 // Back online, the server records the same results.
 offline=false;d.dispatchEvent(new w.Event('visibilitychange'));
 await waitFor(()=>JSON.parse(w.localStorage.getItem('mawaidScanQueue')).length===0);
 assert.deepEqual(f.db.prepare('SELECT reason FROM scan_logs ORDER BY id').all().map(r=>r.reason),['admitted','admitted','meal_pax_full','already_scanned']);
 }finally{dom?.window.close();f.close();}
});

test('a gate phone reloads itself for a new version once the gate is quiet, and not right after a scan',async()=>{
 const f=await fixture();const doms=[];try{
 const t=await tour(f,2),{cards}=await issue(f,t.id);f.setTime('2026-10-21T10:00:00Z');
 let etag='"v1"';
 const open=()=>{const dom=domFor(f,'/scanner',{signedIn:false}),w=dom.window,online=w.fetch;doms.push(dom);
  w.fetch=async(url,options={})=>options.method==='HEAD'?{ok:true,status:200,headers:{get:k=>k==='ETag'?etag:null}}:online(url,options);return w;};
 const reloading=w=>{try{return w.sessionStorage.getItem('mawaidResumeCamera');}catch{return null;}};
 // A phone that has just checked a card does not reload yet.
 const busy=open();await waitFor(()=>busy.document.querySelector('#scanResult')?.textContent.includes('Ready to scan'));
 busy.document.querySelector('#manualCode').value=`MW1:${cards[0].token}`;submit(busy,busy.document.querySelector('#manualScan'));
 await waitFor(()=>busy.document.querySelector('#scanResult').classList.contains('green'));
 // An idle phone reloads, remembering that its camera was off.
 const idle=open();await waitFor(()=>idle.document.querySelector('#scanResult')?.textContent.includes('Ready to scan'));
 etag='"v2"';
 for(const w of [busy,idle])w.document.dispatchEvent(new w.Event('visibilitychange'));
 await waitFor(()=>reloading(idle)==='0');
 assert.equal(reloading(busy),null);
 }finally{for(const dom of doms)dom.window.close();f.close();}
});
