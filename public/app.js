'use strict';
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const escapeHtml = v => String(v ?? '').replace(/[&<>"']/g, x => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[x]));
const e = escapeHtml;
let role, currentView = '', camera = null, service = null, scannerTimer = null, scannerVisibility = null, scannerBusy = false, printSettings = null;
const TIME_ZONE = 'Asia/Baghdad';
const dates = v => v ? new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:TIME_ZONE}).format(new Date(v)) : '—';
const today = () => new Intl.DateTimeFormat('en-CA',{timeZone:TIME_ZONE}).format(new Date());
const longToday = () => new Intl.DateTimeFormat('en-GB',{weekday:'long',day:'numeric',month:'long',year:'numeric',timeZone:TIME_ZONE}).format(new Date());
const number = n => new Intl.NumberFormat('en-GB').format(Number(n) || 0);
async function api(path, body) {
  const response = await fetch(`/api${path}`, { method: body === undefined ? 'GET' : 'POST', headers: body === undefined ? {} : { 'Content-Type':'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok) { if (response.status === 401 && path !== '/login' && location.pathname !== '/scanner') login(); throw Object.assign(new Error(result.error || 'Request failed.'), { status: response.status }); }
  return result;
}
// tone 'error' shows the notice in red and keeps it up longer; tap a notice to close it.
function notify(message, tone = '') { const box=$('#notice'); box.textContent = message; box.className = `visible ${tone}`; box.onclick = () => box.classList.remove('visible'); clearTimeout(notify.timer); notify.timer = setTimeout(()=>box.classList.remove('visible'), tone === 'error' ? 12000 : 7000); }
async function guard(fn) { try { await fn(); } catch (err) { notify(err.message, 'error'); } }
// One drawn icon family (24px grid, 1.75 stroke), so no Unicode glyph stands in for an icon.
const ICONS={
  tours:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M9 9v11"/>',
  generate:'<path d="M12 5v14M5 12h14"/>',
  prints:'<path d="M7 9V4h10v5"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M7 14h10v6H7z"/>',
  logs:'<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16M4 12h16"/>',
  summary:'<path d="M4 20h16M7 16v-5M12 16V7M17 16v-8"/>',
  stickers:'<rect x="3" y="6" width="14" height="10" rx="2"/><path d="M7 19h12a2 2 0 0 0 2-2V10M7 11h6"/>',
  settings:'<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
  qr:'<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><path d="M14 14h2v2M20 14v6h-6M17 17v3"/>',
  camera:'<path d="M3 8.5A2.5 2.5 0 0 1 5.5 6h1.8l1.7-2h6l1.7 2h1.8A2.5 2.5 0 0 1 21 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z"/><circle cx="12" cy="12.5" r="3.5"/>',
  prev:'<path d="m15 18-6-6 6-6"/>',next:'<path d="m9 18 6-6-6-6"/>',
  check:'<path d="m5 12.5 4.5 4.5L19 7"/>',
  alert:'<path d="M10.3 4.2 2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0z"/><path d="M12 9.5v4M12 17h.01"/>',
  out:'<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 8l-4 4 4 4M6 12h10"/>',
  print:'<path d="M7 9V4h10v5M7 17H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2"/><path d="M7 14h10v6H7z"/>',
};
const icon=name=>`<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
// Calendar days as YYYY-MM-DD, worked out at noon UTC so no time zone can move them.
const addDays=(iso,n)=>{const d=new Date(`${iso}T12:00:00Z`);d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);};
const dayFormat=(iso,options)=>new Intl.DateTimeFormat('en-GB',{...options,timeZone:'UTC'}).format(new Date(`${iso}T12:00:00Z`));
// 28 Nov, with the year only when it is not this year.
const shortDate=iso=>/^\d{4}-\d{2}-\d{2}$/.test(iso||'')?dayFormat(iso,{day:'numeric',month:'short',...(iso.slice(0,4)!==today().slice(0,4)?{year:'numeric'}:{})}):'—';
const dayName=iso=>iso===today()?'Today':iso===addDays(today(),-1)?'Yesterday':iso===addDays(today(),1)?'Tomorrow':dayFormat(iso,{weekday:'short',day:'numeric',month:'short'});
// Previous day / Today / next day buttons for a filter's date field. They sit outside the filter form and change its date
// as if it had been picked, so the list reloads straight away.
const dayStepper=()=>`<div class="day-step" role="group" aria-label="Change day"><button type="button" class="step" data-step="-1" aria-label="Previous day">${icon('prev')}</button><button type="button" class="step today-step" data-step="0"></button><button type="button" class="step" data-step="1" aria-label="Next day">${icon('next')}</button></div>`;
function wireStepper(input){
  const group=$('.day-step'),label=$('.today-step',group);
  const show=()=>{label.textContent=input.value?dayName(input.value):'All dates';label.disabled=input.value===today();};
  for(const b of $$('.step',group))b.onclick=()=>{const step=Number(b.dataset.step);input.value=step===0?today():addDays(input.value||today(),step);if(input.max&&input.value>input.max)input.value=input.max;input.dispatchEvent(new Event('change',{bubbles:true}));show();};
  input.addEventListener('change',show);input.addEventListener('input',show);input.form?.addEventListener('reset',()=>setTimeout(show,0));show();
  return show;
}
// A timer that belongs to the page on screen (such as the Daily summary's minute refresh); leaving the page stops it.
let viewTimer=null;
async function busy(button, fn) { if (button.disabled) return; button.disabled = true; try { await fn(); } finally { button.disabled = false; } }
// Filters apply as they change, with no Apply button: dates and choices at once, typed text after a short pause.
function liveFilters(form, load) {
  let timer; const run = () => { clearTimeout(timer); guard(load); };
  form.onsubmit = ev => { ev.preventDefault(); run(); };
  form.onchange = ev => { if (ev.target.matches('select, input[type=date]')) run(); };
  form.oninput = ev => { if (ev.target.matches('input:not([type=date])')) { clearTimeout(timer); timer = setTimeout(run, 300); } };
  form.onreset = () => setTimeout(run, 0);
}
const LOGO = '/brand/faiz-e-husaini-logo-white.webp';
const brand = `<div class="brand"><img src="${LOGO}" alt="Faiz-e-Husaini Society (Iraq)" width="132" height="141"><strong>Mawaid</strong><span>Faiz-e-Husaini · Karbala</span></div>`;
const ornament = `<svg class="ornament" viewBox="0 0 200 18" aria-hidden="true"><path d="M0 9h82M118 9h82" stroke="currentColor" stroke-width="1" opacity=".55"/><g fill="none" stroke="currentColor" stroke-width="1.3"><rect x="94" y="3" width="12" height="12"/><rect x="94" y="3" width="12" height="12" transform="rotate(45 100 9)"/></g></svg>`;
async function stopScanner() { clearInterval(scannerTimer); scannerTimer = null; clearTimeout(retryTimer); if(scannerVisibility){document.removeEventListener('visibilitychange',scannerVisibility);window.removeEventListener('online',scannerVisibility);}scannerVisibility=null; if (camera) { try { await camera.stop(); } catch {} camera = null; } keepAwake(false); }
function login() {
  // Only the administrator signs in; the scanner at /scanner opens without a password.
  stopScanner(); role = null;
  $('#app').innerHTML = `<div class="login">${brand}<section class="panel"><h1>Mawaid printing system</h1><p>Sign in as Administrator to manage tours and print meal cards.</p><form id="loginForm"><label>Administrator password<input name="password" type="password" autocomplete="current-password" required autofocus></label><div class="error" id="loginError" role="alert"></div><button class="primary">Sign in</button></form><small>Cards are checked against each stay’s dates, in Karbala time.</small></section></div>`;
  $('#loginForm').onsubmit = async event => { event.preventDefault(); const f = new FormData(event.target); await busy($('button',event.target),async()=>{try { const data = await api('/login',Object.fromEntries(f)); role=data.role; await route(); } catch(err) { $('#loginError').textContent=err.message; } }); };
}
const navs = [['tours','Tours'],['generate','Add tour'],['stickers','400 stickers'],['prints','Print log'],['logs','Scan log'],['summary','Daily summary'],['settings','Settings']];
async function shell(view) {
  await stopScanner(); currentView=view; clearInterval(viewTimer); viewTimer=null;
  if($('#peopleDialog').open)$('#peopleDialog').close();
  $('#app').innerHTML=`<div class="shell"><aside class="sidebar">${brand}${ornament}<nav class="nav" aria-label="Main">${navs.map(([key,label])=>`<a href="#${key}" class="${key===view?'active':''}" ${key===view?'aria-current="page"':''}><span class="icon">${icon(key)}</span>${label}</a>`).join('')}</nav><div class="foot"><a class="scanner-link" href="/scanner" target="_blank" rel="noopener">${icon('qr')}Open meal scanner</a><small>Three meals. One card.</small></div></aside><div><header class="topbar"><span class="title">Mawaid printing system</span><span class="when"><span class="meal-now" id="mealNow" hidden></span><span><b>${e(longToday())}</b> · Karbala</span><button id="topLogout">${icon('out')}Sign out</button></span></header><main id="main"></main></div></div>`;
  $('#topLogout').onclick=logout;
  // The meal being served now, so the office can see at a glance what the gates are scanning.
  api('/service').then(s=>{const m=(s.meals||[]).find(x=>x.id===s.meal),box=$('#mealNow');if(!m||!box)return;box.innerHTML=`<i aria-hidden="true"></i>${e(m.label)} now <small>${e(m.hours)}</small>`;box.hidden=false;}).catch(()=>{});
}
async function logout(){ await guard(async()=>{await api('/logout',{});login();}); }
const heading=(title,desc,action='')=>`<div class="heading"><div><h1>${title}</h1><p>${desc}</p></div>${action}</div>`;
async function route(){
  if(location.pathname==='/scanner')return scannerView();
  if(!role)return;
  const view=location.hash.slice(1)||'tours'; await shell(view);
  await guard(async()=>{await ({tours:toursView,generate:generateView,stickers:stickersView,prints:printsView,logs:logsView,summary:summaryView,settings:settingsView}[view]||toursView)();});
}
window.addEventListener('hashchange',route);
// The saved PDF of a tour's or Safari card's last print job, or where to finish it.
function printLogCell(t){
  if(!t.batch_id)return '';
  if(t.batch_status==='pdf_cleared')return '<span class="muted">PDF cleared</span>';
  if(t.batch_status==='awaiting_pdf')return '<a href="#prints">Finish in Print log</a>';
  return `<a href="/api/batches/${e(t.batch_id)}/pdf" target="_blank" rel="noopener">View PDF</a>`;
}
// After Add tour, the Tours page opens on the new tour's arrival day so it is on screen ready to print.
let nextToursArrival=null;
async function toursView(){
  $('#main').innerHTML=heading('Tours','Find an arrival date, select your tours, and print their meal cards.',`<div class="heading-actions">${dayStepper()}<button class="primary" id="newTour">${icon('generate')}Add tour</button></div>`)+`<section class="panel"><form class="filters" id="tourFilters"><label class="narrow">Arrival date<input type="date" name="arrival" value="${today()}"></label><label class="wide">Tour ID, ITS or office<input name="q" type="search" placeholder="Search every date…"></label><label class="narrow">Show<select name="status"><option value="">All tours</option><option value="unprinted">Not printed</option><option value="printed">Printed</option></select></label><label class="narrow">Sort by<select name="sort"><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="tour">Tour ID</option></select></label><button type="reset">Reset</button></form></section><section class="panel"><div class="tablebar"><div><span id="tourCount" class="count">Loading…</span><span id="tourNeed" class="need"></span></div><div class="heading-actions"><button id="printSlips" disabled>${icon('print')}<span>Print arrival slips</span></button><button class="primary" id="printSelected" disabled>${icon('print')}<span>Print selected</span></button></div></div><div class="tablewrap" id="tourTable"></div></section>`;
  $('#newTour').onclick=()=>location.hash='generate';
  const arrivalInput=$('#tourFilters [name=arrival]');
  if(nextToursArrival){arrivalInput.value=nextToursArrival;nextToursArrival=null;}
  const showDay=wireStepper(arrivalInput);
  // Only the latest load draws the list, so a slow earlier response cannot replace a newer filter's rows.
  let safaris=[],tours=[],loads=0;
  const stay=r=>`<td class="stay" title="${e(r.arrival||'')} to ${e(r.departure||'')}">${r.arrival||r.departure?`${e(shortDate(r.arrival))}<span aria-hidden="true"> → </span><span class="sr"> to </span>${e(shortDate(r.departure))}`:'—'}</td>`;
  // Rows already printed are tinted light red: a tour once every person has a card, a Safari card once a sticker job holds it.
  // A group stay (KUN HR) prints one card for the whole tour; scanning it counts every guest's meal.
  const cardsLeft=t=>t.issued>=t.pax?0:t.group_card?1:t.pax-t.issued;
  const cardsCell=t=>t.group_card?(t.issued>=t.pax?`<span class="chip printed-chip">${icon('check')}Group card printed</span>`:'<span class="chip">Group card · not printed</span>'):t.issued>=t.pax?`<span class="chip printed-chip">${icon('check')}Printed</span>`:t.issued>0?`<span class="chip part-chip">${number(t.issued)} of ${number(t.pax)} printed</span>`:'<span class="chip">Not printed</span>';
  const tourRow=t=>{const done=t.issued>=t.pax,left=cardsLeft(t);return `<tr class="${done?'printed-row':''}"><td><input class="tour-check" type="checkbox" value="${e(t.id)}" data-left="${left}" aria-label="Select tour ${e(t.tour_id||t.office)}" ${done?'disabled':''}></td><td><strong>${e(t.tour_id||'—')}</strong></td><td>${e(t.its||'—')}</td><td class="office">${e(t.office)}</td>${stay(t)}<td class="num">${number(t.pax)}</td><td>${cardsCell(t)}</td><td class="row-actions">${printLogCell(t)}${done?'':`<button class="small print-tour" data-tour="${e(t.id)}">${t.group_card?'Print group card':`Print ${number(left)} card${left===1?'':'s'}`}</button>`}</td></tr>`;};
  // A Safari card always prints as its QR-free sticker and can be printed again at any time.
  const safariRow=s=>`<tr class="${s.batch_id?'printed-row':''}"><td><input class="safari-check" type="checkbox" value="${e(s.id)}" aria-label="Select Safari ${e(s.office||s.tour_id||'card')}"></td><td>${s.tour_id?`<strong>${e(s.tour_id)}</strong> `:''}<span class="chip safari-chip">Safari</span></td><td>${e(s.its||'—')}</td><td class="office">${e(s.office||'—')}</td>${stay(s)}<td class="num">${s.pax==null?'—':number(s.pax)}</td><td>${s.batch_id?`<span class="chip printed-chip">${icon('check')}Printed</span>`:'<span class="chip">Not printed</span>'}</td><td class="row-actions">${printLogCell(s)}<button class="small print-safari" data-safari="${e(s.id)}">Print sticker</button></td></tr>`;
  const load=async()=>{const params=new URLSearchParams(new FormData($('#tourFilters'))),n=++loads;
    // A search looks across every arrival date: a tour can arrive a day earlier or later than listed.
    const searching=!!params.get('q').trim();if(searching)params.delete('arrival');arrivalInput.closest('label').classList.toggle('ignored',searching);$('.day-step').classList.toggle('ignored',searching);showDay();const [listed,found]=await Promise.all([api(`/tours?${params}`),api(`/safaris?${params}`)]);if(n!==loads)return;safaris=found;tours=listed;
    // Stable sort in the chosen order: Safari cards follow the tours that tie with them; undated or unnumbered cards come last.
    const sort=params.get('sort'),key=sort==='tour'?'tour_id':'arrival',flip=sort==='oldest'||sort==='tour'?1:-1;
    const rows=[...tours,...safaris.map(s=>({...s,safari:true}))].sort((a,b)=>!a[key]-!b[key]||flip*String(a[key]||'').localeCompare(String(b[key]||''),'en',{numeric:true}));
    $('#tourCount').textContent=`${number(tours.length)} tour${tours.length===1?'':'s'}${safaris.length?` · ${number(safaris.length)} Safari`:''}${searching?' · all dates':''}`;
    // How much printing is left in this list, so the office can see when a day is done.
    const waiting=tours.filter(t=>t.issued<t.pax),left=waiting.reduce((s,t)=>s+cardsLeft(t),0);
    $('#tourNeed').textContent=tours.length?waiting.length?`${number(waiting.length)} still need${waiting.length===1?'s':''} ${number(left)} card${left===1?'':'s'}`:'Every card printed':'';
    $('#tourNeed').classList.toggle('done',!!tours.length&&!waiting.length);
    // One slip for every tour listed, printed cards or not: a day's arrivals, or the tours a search finds.
    const slips=$('#printSlips');slips.disabled=!tours.length||!(params.get('arrival')||searching);
    $('span',slips).textContent=slips.disabled?'Print arrival slips':`Print ${number(tours.length)} arrival slip${tours.length===1?'':'s'}`;
    slips.onclick=()=>guard(()=>busy(slips,()=>printSlips(params)));
    $('#tourTable').innerHTML=rows.length?`<table class="tours"><thead><tr><th><input type="checkbox" id="allTours" aria-label="Select all unprinted tours" title="Select every tour that still needs cards"></th><th>Tour ID</th><th>ITS</th><th>Office</th><th>Stay</th><th class="num">PAX</th><th>Cards</th><th><span class="sr">Actions</span></th></tr></thead><tbody>${rows.map(r=>r.safari?safariRow(r):tourRow(r)).join('')}</tbody></table>`:params.get('arrival')||params.get('q')||params.get('status')?`<div class="empty"><h2>No tours match</h2><p>${params.get('arrival')&&!searching?`No tours arrive on ${e(dayFormat(params.get('arrival'),{weekday:'long',day:'numeric',month:'long'}))}. Try the next day, or clear the arrival date to see every tour.`:'Change the filters, or clear the arrival date to see every tour.'}</p></div>`:`<div class="empty"><h2>No tours to show</h2><p>Add a tour, or connect your Google Sheet in Settings.</p></div>`;
    // The print button says how many tours and cards the selection holds.
    const update=()=>{const picked=$$('.tour-check:checked'),stickers=$$('.safari-check:checked').length,cards=picked.reduce((s,c)=>s+Number(c.dataset.left||0),0),parts=[picked.length?`${number(cards)} card${cards===1?'':'s'}`:'',stickers?`${number(stickers)} sticker${stickers===1?'':'s'}`:''].filter(Boolean);
      $('#printSelected').disabled=!parts.length;$('#printSelected span').textContent=parts.length?`Print ${parts.join(' + ')}`:'Print selected';
      for(const c of $$('.tour-check, .safari-check'))c.closest('tr').classList.toggle('picked',c.checked);
      const all=$('#allTours'),open=$$('.tour-check:not(:disabled)');if(all){all.checked=!!open.length&&open.every(c=>c.checked);all.indeterminate=!all.checked&&open.some(c=>c.checked);}};
    if($('#allTours'))$('#allTours').onchange=event=>{$$('.tour-check:not(:disabled)').forEach(c=>c.checked=event.target.checked);update();};
    $$('.tour-check, .safari-check').forEach(c=>c.onchange=update);
    // A click anywhere on a row (not on its links or buttons) selects it.
    const body=$('#tourTable tbody');if(body)body.onclick=ev=>{if(ev.target.closest('input,button,a'))return;const box=ev.target.closest('tr')?.querySelector('.tour-check, .safari-check');if(box&&!box.disabled){box.checked=!box.checked;update();}};
    $$('.print-safari').forEach(b=>b.onclick=()=>guard(()=>busy(b,()=>printSafaris(safaris.filter(s=>s.id===b.dataset.safari)))));
    // One tour's cards in one click, without selecting it first.
    $$('.print-tour').forEach(b=>b.onclick=()=>guard(async()=>{await busy(b,()=>createLabels({tourIds:[b.dataset.tour]}));await load();}));
    update();
  };
  liveFilters($('#tourFilters'),load);
  $('#printSelected').onclick=()=>guard(async()=>{await busy($('#printSelected'),async()=>{
    const tourIds=$$('.tour-check:checked').map(c=>c.value),picked=$$('.safari-check:checked').map(c=>c.value);
    if(picked.length)await printSafaris(safaris.filter(s=>picked.includes(s.id)));
    if(tourIds.length)await createLabels({tourIds});
  });await load();});
  await load();
}
async function generateView(){
  $('#main').innerHTML=heading('Add tour','Create meal cards for people who are not in the Google Sheet.')+`<section class="panel"><form class="form" id="addTour"><div class="grid"><label>Tour ID<input name="tour_id" maxlength="12" required pattern="\\s*\\d{2}\\s*/\\s*\\d{1,6}\\s*" title="The full tour ID with its year, such as 26/5253" placeholder="e.g. 26/5253" autocomplete="off"></label><label><span>ITS <small>(optional)</small></span><input name="its" maxlength="40" inputmode="numeric" placeholder="ITS number"></label><label>Office name<input name="office" maxlength="160" required placeholder="Tour office"></label><label>Number of people (PAX)<input name="pax" type="number" min="1" max="10000" step="1" required></label><label>Arrival date<input name="arrival" type="date" required></label><label>Departure date<input name="departure" type="date" required></label></div><p class="existing-tour" id="existingTour" role="status" hidden></p><div class="helper">Each person gets one QR card for breakfast, lunch and dinner throughout their stay. Enter the full tour ID with its year, such as 26/5253. Every tour added here gets its own new cards. If the tour ID is already in the app, just enter the PAX and dates: the new cards print under the same tour ID. Extra cards never add meals: each meal stops at the tour’s official PAX.</div><div class="actions"><button type="submit" name="action" value="save">Submit</button><button type="submit" class="primary" name="action" value="print">Submit &amp; print</button></div></form></section><section class="panel"><h2>Safari</h2><p>Takeaway lunch and dinner. One sticker covers the whole stay and has no QR code. Every field is optional; a blank date or PAX prints as a line to write on.</p><form class="form" id="addSafari"><div class="grid"><label>Office or tour name<input name="office" maxlength="160" placeholder="Tour office"></label><label>Packs (PAX)<input name="pax" type="number" min="1" max="10000" step="1"></label><label>Arrival date<input name="arrival" type="date"></label><label>Departure date<input name="departure" type="date"></label><label>Tour ID<input name="tour_id" maxlength="80"></label><label>ITS<input name="its" maxlength="40" inputmode="numeric"></label></div><div class="helper">Safari cards always print as the Lunch/Dinner sticker without a QR code, here and from the Tours page. Each sticker is headed Izan Card. The office name, tour ID and ITS help you find the card later; they are not printed.</div><div class="actions"><button type="submit" name="action" value="save">Submit</button><button type="submit" class="primary" name="action" value="print">Submit &amp; print</button></div></form></section>`;
  // A departure can never be before the arrival: the date picker starts from the arrival day.
  for(const f of $$('#addTour, #addSafari')){const a=$('[name=arrival]',f),d=$('[name=departure]',f);a.addEventListener('change',()=>{d.min=a.value;if(d.value&&a.value&&d.value<a.value)d.value='';});}
  $('#addSafari').onsubmit=ev=>{ev.preventDefault();const action=ev.submitter.value;const button=ev.submitter;guard(()=>busy(button,async()=>{const safari=await api('/safaris',Object.fromEntries(new FormData(ev.target)));notify('Safari card added.');if(action==='print')await printSafaris([safari]);nextToursArrival=safari.arrival||null;location.hash='tours';}));};
  // Every tour added here is a new tour with its own new cards. A tour ID already in the app needs only PAX and dates:
  // its office is filled in, and the new cards print under the same tour ID.
  const form=$('#addTour'),idInput=$('[name=tour_id]',form),office=$('[name=office]',form);let lookups=0,filled='';
  const findTour=async()=>{
    const id=idInput.value.replace(/\s+/g,''),n=++lookups,match=/^\d{2}\/\d{1,6}$/.test(id)?(await api(`/tours?${new URLSearchParams({q:id})}`).catch(()=>[])).find(t=>t.tour_id===id):null;
    // The page may have changed while the lookup ran (Submit pressed straight after typing the ID).
    if(n!==lookups||!form.isConnected)return;
    // An office filled in for an earlier match is cleared when the ID changes; one typed by hand is kept.
    if(office.value===filled){office.value=match?.office||'';filled=office.value;}
    office.required=!match;$('#existingTour').hidden=!match;
    $('#existingTour').textContent=match?`Tour ${id} is already in the app (${match.office}, ${match.arrival} to ${match.departure}). Enter the PAX and dates of the guests who need cards; they print under tour ${id}.`:'';
  };
  let timer;idInput.oninput=()=>{clearTimeout(timer);timer=setTimeout(()=>guard(findTour),250);};
  form.onsubmit=ev=>{ev.preventDefault();const action=ev.submitter.value;const button=ev.submitter;guard(()=>busy(button,async()=>{const result=await api('/tours',Object.fromEntries(new FormData(ev.target)));notify(result.shared?`Cards added under tour ${result.tour_id}.`:'Tour added.');if(action==='print')await createLabels({tourIds:[result.id]});nextToursArrival=result.arrival||new FormData(ev.target).get('arrival')||null;location.hash='tours';}));};
}
let pendingLabelJob=null;
async function createLabels(selection){
  const fingerprint=JSON.stringify(selection);
  if(!pendingLabelJob||pendingLabelJob.fingerprint!==fingerprint)pendingLabelJob={fingerprint,key:crypto.randomUUID()};
  notify('Preparing unique QR labels…');
  const batch=await api('/labels',{...selection,requestKey:pendingLabelJob.key});
  if(batch.requiresPdfUpload)await finishPdf(batch);
  pendingLabelJob=null;
  notify('PDF saved in the print log. Sending to the printer…');
  const sent = await printBatch(batch.id);
  // The rest of a large job: slips lists the tours whose arrival slip has not come out yet.
  if(batch.remaining && sent)await createLabels({...selection,slips:batch.slips});
  else if(batch.remaining)notify(`PDF saved. ${batch.remaining} more people still need labels. Retry this job from Print log, then select the tour again.`);
}
const scriptPromises={};
function loadScript(src,error){
  if(!scriptPromises[src])scriptPromises[src]=new Promise((resolve,reject)=>{const script=document.createElement('script');script.src=src;script.onload=resolve;script.onerror=()=>{delete scriptPromises[src];script.remove();reject(new Error(error));};document.head.appendChild(script);});
  return scriptPromises[src];
}
const loadPdfLibrary=()=>loadScript('/vendor/pdf.js','The PDF library could not load. Please try again.');
const loadZebra=()=>loadScript('/vendor/zebra.js','The Zebra printing library could not load. Reload the page.');
async function finishPdf(batch){
  if(!batch.requiresPdfUpload)return;
  if(!batch.cards)batch=await api(`/batches/${batch.id}/manifest`);
  await loadPdfLibrary();
  notify('Generating labels on this computer…');
  const pdf=await window.generateMawaidPdf(batch.cards,batch.printer);
  const response=await fetch(`/api/batches/${batch.id}/pdf`,{method:'POST',headers:{'Content-Type':'application/pdf'},body:pdf});
  if(!response.ok){const result=await response.json();throw new Error(result.error||'The PDF could not be saved. Use Finish PDF in Print log.');}
}
// The browser reaches the USB printer through the QZ Tray app on this computer; its errors are explained in plain words.
const VIEW_PDF_TIP='You can also open View PDF in Print log and print it from the browser at 100% scale (Actual size).';
// Direct (ZPL) sends each sticker as one Zebra label with gap-label settings; Driver hands the PDF to the computer's printer driver.
// The choice belongs to the printing computer, so it is kept in this browser.
const PRINT_METHOD_KEY='mawaidPrintMethod';
function printMethod(){try{return localStorage.getItem(PRINT_METHOD_KEY)==='driver'?'driver':'zpl';}catch{return 'zpl';}}
// Darkness for direct printing, 1 (lighter) to 5 (darker); 3 is the middle.
const PRINT_TONE_KEY='mawaidPrintTone';
function printTone(){try{const t=Number(localStorage.getItem(PRINT_TONE_KEY));return t>=1&&t<=5?t:3;}catch{return 3;}}
async function connectPrinter(settings){
  if(!window.qz)throw new Error(`The printer library did not load. Reload the page. ${VIEW_PDF_TIP}`);
  if(!qz.websocket.isActive()){try{await qz.websocket.connect();}catch{throw new Error(`QZ Tray is not running on this computer, so the printer can’t be reached. Open the QZ Tray app (install it from qz.io if it is missing), then use Print PDF in Print log. ${VIEW_PDF_TIP}`);}}
  try{return await qz.printers.find(settings.name);}catch{throw new Error(`QZ Tray can’t find a printer named “${settings.name}”. Check the printer name in Settings. ${VIEW_PDF_TIP}`);}
}
async function sendZpl(printerName,zpl,jobName){
  try{await qz.print(qz.configs.create(printerName,{jobName}),[{type:'raw',format:'command',flavor:'plain',data:zpl}]);}catch(err){throw new Error(`The printer reported a problem (${err?.message||err}). Check that it is on, has labels and is connected, then use Print PDF in Print log.`);}
}
async function sendToPrinter(bytes,settings,jobName){
  const printerName=await connectPrinter(settings);
  if(printMethod()==='zpl'){
    await loadZebra();
    return sendZpl(printerName,await window.mawaidZebra.pdfToZpl(bytes,{...settings,tone:printTone()}),jobName);
  }
  let binary='';for(const byte of bytes)binary+=String.fromCharCode(byte);
  const config=qz.configs.create(printerName,{size:{width:settings.widthMm,height:settings.heightMm},units:'mm',colorType:'blackwhite',scaleContent:false,margins:0,jobName});
  try{await qz.print(config,[{type:'pixel',format:'pdf',flavor:'base64',data:btoa(binary)}]);}catch(err){throw new Error(`The printer reported a problem (${err?.message||err}). Check that it is on, has labels and is connected, then use Print PDF in Print log.`);}
}
// Printer tools in Settings: a test sticker, label calibration and stopping a run of stickers.
async function printerTool(tool){
  const settings=(await api('/settings')).printer,printerName=await connectPrinter(settings);await loadZebra();const z=window.mawaidZebra;
  if(tool==='test'){await sendZpl(printerName,z.testZpl({...settings,tone:printTone()}),'Mawaid test sticker');return 'Test sticker sent. One sticker should come out with a frame just inside its edges.';}
  if(tool==='calibrate'){await sendZpl(printerName,z.saveMediaZpl({...settings,tone:printTone()}),'Mawaid label settings');await new Promise(r=>setTimeout(r,1500));await sendZpl(printerName,z.CALIBRATE_ZPL,'Mawaid calibrate');return 'Calibrating: the printer feeds a few blank labels, then stops with a solid green light. Then print a test sticker.';}
  await sendZpl(printerName,z.CANCEL_ZPL,'Mawaid stop');return 'Stop sent: the printer drops every label still in its memory.';
}
async function printBatch(id,jobName='Mawaid meal cards'){
  try {
    printSettings=(await api('/settings')).printer;
    const response=await fetch(`/api/batches/${id}/pdf`);if(!response.ok)throw new Error('Could not fetch the saved label PDF.');
    await sendToPrinter(new Uint8Array(await response.arrayBuffer()),printSettings,jobName);
    await api(`/batches/${id}/status`,{status:'sent_to_printer'});notify('Job sent to the Zebra printer. Check the physical labels.');return true;
  } catch(err) {
    await api(`/batches/${id}/status`,{status:'printer_error'}).catch(()=>{});
    notify(`PDF saved in Print log. ${err.message}`,'error');return false;
  }
}
// Safari stickers have no QR code: this computer draws them, saves the PDF in Print log, then prints it like any label job.
let pendingSafariJob=null;
async function printSafaris(safaris){
  if(!safaris.length)return;
  if(safaris.length>100)throw new Error('Print up to 100 Safari stickers at a time.');
  const ids=safaris.map(s=>s.id).join(',');
  // A retry after a failed save reuses the request key, so it never saves the same job twice.
  if(!pendingSafariJob||pendingSafariJob.ids!==ids)pendingSafariJob={ids,key:crypto.randomUUID()};
  notify('Preparing Safari stickers…');
  await loadPdfLibrary();
  const settings=(await api('/settings')).printer,pdf=await window.generateSafariPdf(safaris,settings);
  const response=await fetch(`/api/safaris/print?${new URLSearchParams({requestKey:pendingSafariJob.key,ids})}`,{method:'POST',headers:{'Content-Type':'application/pdf'},body:pdf});
  const result=await response.json();if(!response.ok)throw new Error(result.error||'The Safari PDF could not be saved. Please try again.');
  pendingSafariJob=null;
  notify('PDF saved in Print log. Sending to the printer…');
  await printBatch(result.id,'Mawaid Safari stickers');
}
// Arrival slips: one label per tour for the front of its bundle of cards, with its route, arrival date, tour ID, operator
// and PAX. A Sheet tour's slip already prints with its cards (markSlips in src/nkerp.js); these are for printing slips on
// their own. They are drawn from the current list, so nothing is saved in Print log; print the day again at any time.
async function printSlips(params){
  notify('Preparing arrival slips…');
  const [tours,{printer}]=await Promise.all([api(`/tours?${params}&routes=1`),api('/settings')]);
  await loadPdfLibrary();
  const pdf=await window.generateArrivalSlipPdf(tours,printer);
  try{await sendToPrinter(new Uint8Array(await pdf.arrayBuffer()),printer,'Mawaid arrival slips');}catch(err){throw new Error(withoutPrintLog(err.message,'Then print the arrival slips again.'));}
  const blank=tours.filter(t=>!t.route).map(t=>t.tour_id||t.office);
  notify(`${number(tours.length)} arrival slip${tours.length===1?'':'s'} sent to the Zebra printer.${blank.length?` NKERP has no route for ${blank.join(', ')}: write it on the line.`:''}`);
}
// The printer messages point to Print log, which holds nothing for slips and numbered stickers.
const withoutPrintLog=(message,tip)=>message.replace(/, then use Print PDF in Print log\./,'.').replace(VIEW_PDF_TIP,tip);
// Numbered stickers for the Breakfast/Lunch count: the Karbala calligraphy, the words and a serial number, with no QR
// code. They are not meal cards, so nothing is saved in Print log. Every sticker is its own label, drawn on this
// computer and sent to the printer a group at a time.
const STICKER_TEXT='Breakfast/Lunch',STICKER_GROUP=50;
async function stickerPdf(numbers,settings){await loadPdfLibrary();return window.generateMealStickerPdf(STICKER_TEXT,numbers,settings);}
async function stickersView(){
  const settings=(await api('/settings')).printer;
  $('#main').innerHTML=heading('400 stickers','“Breakfast/Lunch” stickers with the Karbala Mualla calligraphy, numbered 1 to 400. No QR code.')+`<section class="panel"><div class="sticker-preview" id="stickerPreview" role="img" aria-label="Sticker: Karbala Mualla calligraphy above the words ${STICKER_TEXT} and its number"><div><img src="/brand/karbala-mualla.svg" alt=""><strong>${STICKER_TEXT}</strong><b id="stickerNumber">1</b></div></div><form class="form" id="stickerForm"><div class="sticker-range"><label>From number<input name="from" type="number" min="1" max="9999" step="1" value="1" required></label><label>To number<input name="to" type="number" min="1" max="9999" step="1" value="400" required></label></div><div class="actions"><button class="primary">${icon('print')}<span>Print stickers</span></button><button type="button" id="stickerPdf">Download PDF</button><button type="button" id="stickerStop">Stop printing</button></div><div class="helper">Press Print once: the ${e(settings.name)} prints one sticker for every number, in order, on the ${e(settings.widthMm)} × ${e(settings.heightMm)} mm labels. Load enough labels first and keep this page open until it says every sticker was sent. If the roll runs out or a sticker is spoiled, enter the numbers still missing and print again. These stickers are not meal cards: they cannot be scanned and are not listed in Print log.</div></form></section>`;
  $('#stickerPreview').style.aspectRatio=`${settings.widthMm} / ${settings.heightMm}`;
  const form=$('#stickerForm'),field=name=>Number(new FormData(form).get(name));
  // The numbers to print, in order: at most 1,000 stickers in one run.
  const range=()=>{const from=field('from'),to=field('to');if(![from,to].every(n=>Number.isInteger(n)&&n>=1&&n<=9999)||to<from)throw new Error('Enter the first and last sticker number, such as 1 and 400.');if(to-from>=1000)throw new Error('Print up to 1,000 stickers at a time.');return Array.from({length:to-from+1},(_,i)=>from+i);};
  form.oninput=()=>{$('#stickerNumber').textContent=field('from')||1;};
  let stopped=false;
  form.onsubmit=ev=>{ev.preventDefault();guard(()=>busy($('button.primary',form),async()=>{
    const numbers=range();stopped=false;let sent=0;
    try{
      for(let i=0;i<numbers.length&&!stopped;i+=STICKER_GROUP){
        const group=numbers.slice(i,i+STICKER_GROUP);
        notify(`Preparing stickers ${group[0]} to ${group.at(-1)}…`);
        await sendToPrinter(new Uint8Array(await (await stickerPdf(group,settings)).arrayBuffer()),settings,`Mawaid stickers ${group[0]}-${group.at(-1)}`);
        sent+=group.length;
      }
    }catch(err){
      const message=withoutPrintLog(err.message,'You can also use Download PDF and print it from the computer at 100% scale (Actual size).');
      throw new Error(sent?`Stickers ${numbers[0]} to ${numbers[sent-1]} were sent, then: ${message} Print again from number ${numbers[sent]}.`:message);
    }
    if(stopped)return notify(sent<numbers.length?`Stopped. Stickers ${numbers[0]} to ${numbers[sent-1]} had been sent; the next number is ${numbers[sent]}.`:'Stop sent: the printer drops every label still in its memory.');
    notify(`Stickers ${numbers[0]} to ${numbers.at(-1)} sent to the Zebra printer (${number(sent)}). Check the physical stickers.`);
  }));};
  $('#stickerPdf').onclick=()=>guard(()=>busy($('#stickerPdf'),async()=>{const numbers=range();notify('Preparing the PDF…');const url=URL.createObjectURL(await stickerPdf(numbers,settings)),link=document.createElement('a');link.href=url;link.download=`breakfast-lunch-stickers-${numbers[0]}-${numbers.at(-1)}.pdf`;link.click();setTimeout(()=>URL.revokeObjectURL(url),60000);}));
  // Stop ends the run on this page first, then drops what the printer still holds.
  $('#stickerStop').onclick=()=>{stopped=true;guard(()=>busy($('#stickerStop'),async()=>notify(await printerTool('stop'))));};
}
const printKind = kind => ({ replacement:'Replacement', safari:'Safari stickers' }[kind]||'New cards');
const printStatus = { generated:'PDF saved', awaiting_pdf:'Waiting for PDF', sent_to_printer:'Sent to printer', printer_error:'Printer error', pdf_cleared:'PDF cleared' };
async function printsView(){
  const batches=await api('/batches');
  $('#main').innerHTML=heading('Print log','Every label PDF is saved here, including Safari stickers. Printing a PDF again uses the same QR codes.')+`<section class="panel tablewrap">${batches.length?`<table><thead><tr><th>Created · Karbala</th><th>Type</th><th>Labels</th><th>Status</th><th>Saved PDF</th><th>Action</th></tr></thead><tbody>${batches.map(b=>{const cleared=b.printer_status==='pdf_cleared',pending=b.pdf_ready===0&&!cleared;return `<tr><td>${e(dates(b.created_at))}</td><td>${printKind(b.kind)}</td><td>${e(b.count)} <small>· ${e(b.active_count)} active</small></td><td><span class="chip ${b.printer_status==='printer_error'?'red-chip':b.printer_status==='sent_to_printer'?'green-chip':''}">${e(printStatus[b.printer_status]||b.printer_status.replaceAll('_',' '))}</span></td><td>${cleared?'<span class="muted">Cleared after the stay</span>':pending?'<span class="chip">PDF pending</span>':`<a href="/api/batches/${e(b.id)}/pdf" target="_blank" rel="noopener">View PDF</a>`}</td><td><button class="retry-print" data-pending="${pending}" data-id="${e(b.id)}" ${!b.active_count||cleared?'disabled':''}>${pending?'Finish PDF':'Print PDF'}</button></td></tr>`;}).join('')}</tbody></table>`:'<div class="empty"><h2>No label PDFs yet</h2><p>Select tours on the Tours page and choose Print selected.</p></div>'}</section><p>Older PDFs can include replaced QR codes; printing them again does not reactivate those codes. “Sent to printer” means QZ Tray accepted the job; check that the labels came out.</p>`;
  $$('.retry-print').forEach(b=>b.onclick=()=>guard(()=>busy(b,async()=>{if(b.dataset.pending==='true'){await finishPdf(await api(`/batches/${b.dataset.id}/manifest`));await printsView();}else await printBatch(b.dataset.id);})));
}
async function logsView(){
  $('#main').innerHTML=heading('Scan log','Every admission and declined scan, from every scanner.',dayStepper())+`<section class="panel"><form class="filters" id="logFilters"><label class="narrow">Date<input type="date" name="date" value="${today()}"></label><label>Tour ID<input name="tour" type="search" placeholder="Every date"></label><label>Office<input name="office" type="search"></label><label class="narrow">Result<select name="status"><option value="">All</option><option value="green">Green · admitted</option><option value="red">Red · declined</option></select></label><label class="narrow">Scanner<select name="gate"><option value="">Both</option><option value="men">Men’s</option><option value="women">Women’s</option></select></label><button type="reset">Reset</button></form></section><section class="gate-counts" id="gateCounts" aria-live="polite"></section><section class="panel tablewrap" id="logTable"></section>`;
  // Only the latest load draws the log; a tour ID search looks across every date.
  let loads=0;const showDay=wireStepper($('#logFilters [name=date]'));
  const load=async()=>{const params=new URLSearchParams(new FormData($('#logFilters'))),n=++loads,searching=!!params.get('tour').trim();if(searching)params.delete('date');$('#logFilters [name=date]').closest('label').classList.toggle('ignored',searching);$('.day-step').classList.toggle('ignored',searching);showDay();
    // One day on screen: the time alone says enough. Across dates, the date is shown too.
    const oneDay=!!params.get('date'),when=v=>oneDay?new Intl.DateTimeFormat('en-GB',{hour:'numeric',minute:'2-digit',second:'2-digit',hour12:true,timeZone:TIME_ZONE}).format(new Date(v)):dates(v);
    const reasonText=r=>{const t=r.replaceAll('_',' ');return t[0].toUpperCase()+t.slice(1);};
    // Men's and women's totals are for the chosen date, so they are left out while a tour ID search spans every date.
    const counts=new URLSearchParams({date:params.get('date')||'',tour:params.get('tour')||'',office:params.get('office')||''});
    const [rows,gates]=await Promise.all([api(`/logs?${params}`),searching||!params.get('date')?null:api(`/logs/gates?${counts}`)]);if(n!==loads)return;
    $('#gateCounts').innerHTML=gateCountsHtml(gates);
    $('#logTable').innerHTML=rows.length?`<div class="tablebar"><span class="count">${number(rows.length)} scan${rows.length===1?'':'s'}${oneDay?` on ${e(dayFormat(params.get('date'),{weekday:'long',day:'numeric',month:'long'}))}`:' · all dates'}</span></div><table class="log"><thead><tr><th>Time · Karbala</th><th>Scanner</th><th>Tour ID</th><th>Office</th><th class="num">Person</th><th>Meal</th><th>Result</th><th>Reason</th></tr></thead><tbody>${rows.map(r=>`<tr class="${GREEN_REASONS.includes(r.reason)?'':'declined'}"><td class="time">${e(when(r.scanned_at))}</td><td>${r.gate?`<span class="chip gate-chip ${e(r.gate)}">${e(GATE_LABELS[r.gate]||r.gate)}</span>`:'—'}</td><td><strong>${e(r.display_tour||'—')}</strong></td><td class="office">${e(r.office||'—')}</td><td class="num">${e(r.person_no||'—')}</td><td>${e(mealName(r.meal)||'—')}</td><td><span class="chip ${GREEN_REASONS.includes(r.reason)?'green-chip':'red-chip'}">${GREEN_REASONS.includes(r.reason)?'Green':'Red'}</span>${r.guests?` <span class="chip" title="Group card: one scan counted the meal for the whole tour">Group · ${e(number(r.guests))} meals</span>`:''}${r.offline?' <span class="chip" title="Checked on a phone without a connection, sent later">Offline</span>':''}${r.typed_code?r.by_tour?` <span class="chip" title="Tour number typed for a card with no number; one guest of the tour was counted">Tour no. ${e(r.typed_code)}</span>`:` <span class="chip" title="Card number typed at the gate instead of scanning the QR">Typed ${e(r.typed_code)}</span>`:''}</td><td class="reason">${e(reasonText(r.reason))}</td></tr>`).join('')}</tbody></table>${rows.length>=1000?`<p class="status-note">Showing the latest ${number(1000)} matching scans. Narrow the filters to see older ones.</p>`:''}`:'<div class="empty"><h2>No scans match</h2><p>Try another date or clear the filters.</p></div>';};
  liveFilters($('#logFilters'),load);await load();
}
const GATE_LABELS={men:'Men’s',women:'Women’s'};
// One card per scanner: meals admitted (once per person per meal, like Daily summary), split by meal, and declined scans.
function gateCountsHtml(c){
  if(!c)return '<p class="status-note">Choose a date to see how many scans came from the men’s and women’s scanners.</p>';
  const card=(key,label)=>{const g=c[key];return `<div class="metric gate-metric ${key}"><span>${label} scanner</span><strong data-gate-count="${key}">${number(g.admitted)}</strong><small>admitted · ${number(g.declined)} declined</small><ul class="gate-meals"><li>Breakfast <b>${number(g.breakfast)}</b></li><li>Lunch <b>${number(g.lunch)}</b></li><li>Dinner <b>${number(g.dinner)}</b></li></ul></div>`;};
  const older=c.none.scans?`<p class="status-note">${number(c.none.scans)} scan${c.none.scans===1?'':'s'} on this date ${c.none.scans===1?'was':'were'} made before the scanner was split, so ${c.none.scans===1?'it has':'they have'} no scanner (${number(c.none.admitted)} admitted).</p>`:'';
  return `<div class="metric-row">${card('men','Men’s')}${card('women','Women’s')}</div><p class="status-note">Admitted counts each person once per meal; a card scanned again for breakfast is not counted twice. Breakfast also counts codes not on the card list, which are let in.</p>${older}`;
}
// Daily summary has three views of the same screen: everyone, the men's scanner and the women's scanner.
// This computer remembers the last view chosen.
const SUMMARY_VIEW_KEY='mawaidSummaryView',SUMMARY_VIEWS=[['all','All'],['men','Men’s'],['women','Women’s']];
async function summaryView(){
  $('#main').innerHTML=heading('Daily scan summary','Successful meal admissions for the selected Karbala date. Duplicate and declined scans are excluded.',dayStepper())+`<div class="summary-bar"><nav class="summary-tabs" role="tablist" aria-label="Summary view">${SUMMARY_VIEWS.map(([key,label])=>`<button type="button" role="tab" class="summary-tab ${key}" data-view="${key}">${label}</button>`).join('')}</nav><form class="filters summary-date" id="summaryFilters"><label>Date<input type="date" name="date" value="${today()}"></label></form><p class="status-note live-note" id="summaryLive" aria-live="off"></p></div><div id="summaryContent"></div><section class="panel" id="tourReport"></section>`;
  const meals=[['breakfast','Breakfast','Until 12:15 pm'],['lunch','Lunch','12:15 pm–6:30 pm'],['dinner','Dinner','From 6:30 pm']];
  const dateInput=$('#summaryFilters [name=date]');wireStepper(dateInput);
  const saved=readStored(SUMMARY_VIEW_KEY,'all');let view=SUMMARY_VIEWS.some(([key])=>key===saved)?saved:'all';
  const showView=()=>{for(const tab of $$('.summary-tab')){const on=tab.dataset.view===view;tab.classList.toggle('active',on);tab.setAttribute('aria-selected',String(on));}$('#summaryContent').dataset.view=view;};
  $$('.summary-tab').forEach(tab=>tab.onclick=()=>{if(tab.dataset.view===view)return;view=tab.dataset.view;store(SUMMARY_VIEW_KEY,view);showView();guard(load);});
  showView();
  // Only the latest load draws the summary, so a slow earlier date or view cannot replace a newer one.
  let loads=0;
  async function load(){
    const query=new URLSearchParams(new FormData($('#summaryFilters'))),shown=view,tours=new URLSearchParams(query);if(shown!=='all')tours.set('gate',shown);
    const n=++loads,[summary,report,currentService]=await Promise.all([api(`/summary?${query}`),api(`/summary/tours?${tours}`),api('/service')]);if(n!==loads)return;
    const gates=summary.gates||{men:{},women:{},none:{}},counts=shown==='all'?summary:gates[shown],scanner=shown==='all'?'':`${GATE_LABELS[shown]} scanner`;
    const compareText=(a,b)=>String(a||'').trim().localeCompare(String(b||'').trim(),'en',{sensitivity:'base',numeric:true});
    report.sort((a,b)=>compareText(a.office,b.office)||(Number(b[currentService.meal])||0)-(Number(a[currentService.meal])||0)||compareText(a.tour_id,b.tour_id)||compareText(a.id,b.id));
    // In All, each card shows its men's / women's split; scans made before the scanner was split have no scanner.
    const split=key=>shown!=='all'?'':`<ul class="gate-meals summary-split"><li class="men">Men’s <b data-split="men-${key}">${number(gates.men[key])}</b></li><li class="women">Women’s <b data-split="women-${key}">${number(gates.women[key])}</b></li>${gates.none[key]?`<li>No scanner <b data-split="none-${key}">${number(gates.none[key])}</b></li>`:''}</ul>`;
    const older=gates.none.scans&&shown!=='all'?`<p class="status-note">${number(gates.none.scans)} meal${gates.none.scans===1?' was':'s were'} scanned on this date before the scanner was split, so ${gates.none.scans===1?'it is':'they are'} counted only under All.</p>`:'';
    // The meal being served now is marked, but only on today's summary.
    const live=query.get('date')===currentService.date,now=live?currentService.meal:null;
    $('#summaryContent').innerHTML=`${scanner?`<h2 class="summary-view-title ${shown}">${scanner}</h2>`:''}<div class="metric-row">${[...meals,['scans','Daily scans','Successful admissions']].map(([key,label,hours])=>`<div class="metric ${shown==='all'?'':`gate-metric ${shown}`} ${key===now?'now':''} ${key==='scans'?'total':''}"><span>${label}${key===now?' <em class="now-tag">Now</em>':''}</span><strong data-count="${key}">${number(counts[key])}</strong><small>${hours}</small>${split(key)}</div>`).join('')}</div>${counts.other?`<p class="status-note">${number(counts.other)} historical scans have no meal assigned and are included in the daily total.</p>`:''}${older}`;
    // Tour-wise: meals served against PAX for every tour staying or served on this date.
    const cell=(t,key)=>{const share=t.pax?Math.min(100,Number(t[key])/t.pax*100):0;return `<td class="meal ${t[key]>=t.pax?'full':''} ${key===now?'now':''}"><b>${number(t[key])}</b> <small>of ${number(t.pax)} scanned</small><span class="bar" aria-hidden="true"><i style="width:${share.toFixed(1)}%"></i></span></td>`;};
    const total=key=>report.reduce((n,t)=>n+(Number(t[key])||0),0);
    $('#tourReport').innerHTML=`<h2>By tour${scanner?` · ${scanner}`:''}</h2><p>Meals scanned${scanner?` on the ${e(scanner.toLowerCase())}`:''} for each tour against its PAX, for tours staying or served on this date. Sorted by office, then most ${e(currentService.mealLabel.toLowerCase())} scans first.</p>${report.length?`<div class="tablewrap"><table class="report"><thead><tr><th>Tour ID</th><th>Office</th><th class="num">PAX</th>${meals.map(([key,label])=>`<th class="${key===now?'now':''}">${label}</th>`).join('')}</tr></thead><tbody>${report.map(t=>`<tr><td><strong>${e(t.tour_id||'—')}</strong></td><td class="office">${e(t.office)}</td><td class="num">${e(t.pax)}</td>${meals.map(([key])=>cell(t,key)).join('')}</tr>`).join('')}</tbody><tfoot><tr><td colspan="2">${number(report.length)} tour${report.length===1?'':'s'}</td><td class="num">${number(total('pax'))}</td>${meals.map(([key])=>`<td>${number(total(key))}</td>`).join('')}</tr></tfoot></table></div>`:'<div class="empty"><p>No tours were staying on this date.</p></div>'}`;
    $('#summaryLive').textContent=live?`Updated ${clock12(currentService.serverTime||new Date())} · refreshes every minute`:'';
  }
  liveFilters($('#summaryFilters'),load);
  // Today's summary keeps itself current during service: once a minute while the page is on screen.
  viewTimer=setInterval(()=>{if(!document.hidden&&currentView==='summary'&&dateInput.value===today())guard(load);},60000);
  await load();
}

const megabytes = bytes => `${(bytes/1e6).toFixed(1)} MB`;
// NKERP arrival check (Cloudflare only): when it last read NKERP, a failed read, and the stays it started earlier.
function nkerpNote(settings){
 const n=settings.nkerp,fixed=settings.sync?.corrected||[];if(!n)return '';
 if(!n.configured)return `<p class="status-note">NKERP arrival check is off: add the NKERP_LOGIN_ID and NKERP_PASSWORD secrets to the Worker.</p>`;
 return `<p class="status-note">${n.checkedAt?`NKERP arrivals last read: ${e(dates(n.checkedAt))} · ${e(n.visits)} Karbala visits`:'NKERP arrivals have not been read yet; they are read every 10 minutes.'}</p>${settings.nkerpError?`<p class="warning-note">The last NKERP read failed at ${e(dates(settings.nkerpError.at))}: ${e(settings.nkerpError.message)} The arrivals from the last good read are still used.</p>`:''}${fixed.length?`<details class="status-note"><summary>${e(fixed.length)} stays start on their NKERP arrival day, before their Pehli Ziyarat</summary><ul>${fixed.map(f=>`<li>${e(f)}</li>`).join('')}</ul></details>`:''}${settings.nkerpMoved?.stays?.length?`<details class="status-note"><summary>The NKERP check moved ${e(settings.nkerpMoved.stays.length)} stays to their arrival day on ${e(dates(settings.nkerpMoved.at))}</summary><ul>${settings.nkerpMoved.stays.map(f=>`<li>${e(f)}</li>`).join('')}</ul></details>`:''}`;
}
// Meal plan from the thaal count (Cloudflare only): the feed link, when it was last read, and a failed read.
function mealPlanPanel(settings){
 const m=settings.mealPlan;if(!m)return '';const r=m.read;
 return `<section class="panel"><h2>Meal plan (thaal count)</h2><p>The thaal count publishes which meals each tour is counted for, from NKERP flight and transfer times. With its feed link here, the app reads it every 10 minutes. The thaal count decides for every tour in its feed. Such a tour is green at breakfast, lunch and dinner only inside its periods (a Najaf trip is a gap), and only until that period’s PAX have eaten, whatever its sticker’s dates. Outside them the gate shows red: <i>Before first meal</i>, <i>After last meal</i> or <i>away from Karbala</i>. Tours not in the feed keep their stay dates, and each meal stops at their official PAX. <b>A tour in the feed takes its PAX from the thaal count</b> (which has it from NKERP), not from the Sheet, so its cards print for that number; PAX never drops below the cards already printed. <b>Its stay also runs from its first to its last meal day in the thaal count</b>, not the Sheet’s dates.</p><form class="form" id="mealPlanSettings"><label>Meal plan feed link<input name="url" type="url" value="${e(m.source?.url||'')}" placeholder="https://script.google.com/macros/s/…/exec?feed=…&amp;site=karbala"></label><div class="actions"><button>Save feed link</button><button type="button" id="readMealPlan" ${m.source?.url?'':'disabled'}>Read now</button></div></form><p class="status-note">${!m.source?.url?'Off: no feed link saved, so every tour keeps its stay dates.':r?`Last read: ${e(dates(r.checkedAt))} · ${e(r.tours)} tours · feed made ${e(r.generatedAt?dates(r.generatedAt):'—')} · covers ${e(r.from)} to ${e(r.to)}`:'Not read yet; it is read every 10 minutes, or use Read now.'}</p>${m.error?`<p class="warning-note">The last read failed at ${e(dates(m.error.at))}: ${e(m.error.message)} The plans from the last good read are still used.</p>`:''}${(settings.sync?.paxFromPlan||[]).length?`<details class="status-note"><summary>${e(settings.sync.paxFromPlan.length)} stays take their PAX from the thaal count, not the Sheet</summary><ul>${settings.sync.paxFromPlan.map(f=>`<li>${e(f)}</li>`).join('')}</ul></details>`:''}${(settings.sync?.datesFromPlan||[]).length?`<details class="status-note"><summary>${e(settings.sync.datesFromPlan.length)} stays take their dates from the thaal count, not the Sheet</summary><ul>${settings.sync.datesFromPlan.map(f=>`<li>${e(f)}</li>`).join('')}</ul></details>`:''}${r?.skipped?.length?`<p class="warning-note">Left out of the feed (unreadable periods), so they keep their stay dates: ${e(r.skipped.join(', '))}</p>`:''}</section>`;
}
// The Sheet sends a sync at least every 10 minutes when no daily times are set. A longer silence means the Apps Script
// is failing before it reaches the app (its error is only in Apps Script → Executions), so new tours are not arriving.
function staleSync(settings){
 const last=settings.sync?.lastSuccess;if(!last||(settings.source?.dailyTimes||[]).length)return '';
 const minutes=(Date.now()-new Date(last).getTime())/60000;if(minutes<30)return '';
 return `<p class="warning-note">The Google Sheet has not synced since ${e(dates(last))}. New tours and changes in the Sheet are not reaching the app. Open the Sheet’s Extensions → Apps Script → Executions to see the error (often a tour row with no office or PAX), fix that row, and the next sync runs within a minute.</p>`;
}
async function settingsView(){
  const settings=await api('/settings'),p=settings.printer,s=settings.source;
  const free=settings.hosting==='cloudflare-free',limit=settings.databaseLimitBytes||500e6,used=settings.databaseBytes||0,share=Math.min(100,used/limit*100);
  $('#main').innerHTML=heading('Settings','Storage, your Google Sheet and the Zebra ZD220D printer.')+`<section class="panel" id="storagePanel"><h2>${free?'Free hosting storage':'Database storage'}</h2>${free?`<div class="storage-figures"><span><b>${megabytes(used)}</b> used</span><span>${megabytes(limit)} limit</span></div><div class="meter ${share>=90?'full':share>=70?'high':''}" role="meter" aria-label="Database storage used" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${share.toFixed(0)}"><i style="width:${share.toFixed(1)}%"></i></div>`:`<div class="storage-figures"><span><b>${megabytes(used)}</b> used</span></div>`}<p>Scan history and saved label PDFs use this space. Archive older records to this computer, then clear them here. Nothing is ever deleted automatically.</p><form class="clear-form" id="clearForm"><label>Clear records from before<input type="date" name="before" value="${today()}" max="${today()}" required></label><ul class="ready-list" id="readyList" aria-live="polite"><li>Counting records…</li></ul><p class="status-note">Today’s meals and anyone still staying are never affected. Each archive is a folder of spreadsheets (CSV): scans, meals served, a daily meal summary, tours, cards and print jobs. Label PDFs are not included.</p><div class="actions"><button type="submit" class="primary" id="archiveClear">Archive &amp; clear</button><button type="button" class="danger" id="deleteRecords" disabled>Delete without archiving</button></div><div class="folder-line" id="folderLine"></div><p class="archive-progress" id="archiveProgress" role="status"></p><p class="status-note" id="allowanceNote"></p></form></section><section class="panel"><h2>Google Sheet</h2><p>Pehli Ziyarat is the arrival date, unless NKERP shows the tour reached Karbala a day or two earlier (an afternoon or night arrival is placed on the next day’s Pehli): then the stay starts on the NKERP arrival day, so guests can eat dinner the evening they arrive. Departure is the day after Wada Ziyarat. The separate ToursSync Apps Script sends updates to this app; the existing flatten function and trigger stay in place.</p><form class="form" id="sourceSettings"><label>Google Sheet URL<input name="url" value="https://docs.google.com/spreadsheets/d/${e(s.spreadsheetId)}/edit" required></label><div class="grid"><label>Source tab<input name="tab" list="sourceTabs" value="${e(s.tab)}" required><datalist id="sourceTabs">${(settings.sync?.tabs||[]).map(t=>`<option value="${e(t)}">`).join('')}</datalist></label><div><small>Tab names appear after the first successful sync.</small></div></div><label>Daily sync times in Karbala (optional)<input name="dailyTimes" value="${e((s.dailyTimes||[]).join(', '))}" placeholder="Leave blank for every minute, or 06:00, 12:00, 18:00"></label><div class="actions"><button>Save sheet connection</button><button type="button" id="requestSync">Request sync</button></div></form><p class="status-note">${settings.sync?`Last successful sync: ${e(dates(settings.sync.lastSuccess))} · ${e(settings.sync.imported)} stays`:'No sync received yet. Install apps-script/ToursSync.js and run its setup function.'}</p>${staleSync(settings)}${settings.syncError?`<p class="warning-note">The last sync was refused at ${e(dates(settings.syncError.at))}: ${e(settings.syncError.message)} New tours from the Sheet are not arriving until this is fixed.</p>`:''}${(settings.sync?.warnings||[]).map(w=>`<p class="warning-note">${e(w)}</p>`).join('')}${nkerpNote(settings)}</section>${mealPlanPanel(settings)}<section class="panel"><h2>Zebra ZD220D</h2><p>Install QZ Tray and the Zebra driver on the USB-connected printing computer, and open this app on that computer. Your stickers are 3 inches wide × 2 inches high (76.2 × 50.8 mm).</p><form class="form" id="printerSettings"><label>Printer name (as shown by the computer)<input name="name" value="${e(p.name)}" required></label><div class="grid"><label>Label width (mm)<input type="number" name="widthMm" min="40" max="104" step="0.1" value="${e(p.widthMm)}" required></label><label>Label height (mm)<input type="number" name="heightMm" min="50.8" max="200" step="0.1" value="${e(p.heightMm)}" required></label></div><small>${p.confirmed?'Label size confirmed.':'Save the printer settings to confirm this label size.'} Labels below 80 mm high need a width of at least 70 mm.</small><div class="actions"><button>Confirm &amp; save printer settings</button></div></form><h3 class="print-method-title">Printing on this computer</h3><div class="print-method" role="radiogroup" aria-label="Printing method"><label><input type="radio" name="printMethod" value="zpl" ${printMethod()==='zpl'?'checked':''}><span><b>Direct to Zebra</b> (recommended): one sticker per label, set by the app</span></label><label><input type="radio" name="printMethod" value="driver" ${printMethod()==='driver'?'checked':''}><span><b>Through the printer driver</b>: uses the driver’s paper settings</span></label></div><label class="tone-field">Print darkness (direct to Zebra)<select id="printTone">${[[1,'1 · Lightest'],[2,'2 · Lighter'],[3,'3 · Middle (recommended)'],[4,'4 · Darker'],[5,'5 · Darkest']].map(([v,t])=>`<option value="${v}" ${printTone()===v?'selected':''}>${t}</option>`).join('')}</select></label><div class="actions"><button type="button" class="printer-tool" data-tool="test">Print test sticker</button><button type="button" class="printer-tool" data-tool="calibrate">Calibrate labels</button><button type="button" class="printer-tool danger" data-tool="stop">Stop printing</button></div><p class="status-note">Text too bold or smudged: choose a lighter darkness; too faint: a darker one. If stickers come out blank or keep feeding: press <b>Stop printing</b>, then <b>Calibrate labels</b>, then <b>Print test sticker</b>. Calibrate feeds a few blank labels; that is normal.</p><p class="status-note">The ZD220D prints in black only, so meal cards use solid black throughout. QZ Tray may ask you to approve this site; fully silent printing needs a trusted QZ certificate.</p></section><section class="panel"><h2>Meal scanner</h2><p>One admission per person per meal, using Karbala time: <b>breakfast</b> until 12:15 pm, <b>lunch</b> from 12:15 pm until 6:30 pm, <b>dinner</b> from 6:30 pm. A scan at any time counts for that meal. <b>Green</b>: a current card within its stay dates, not already used for that meal. <b>Red</b>: a duplicate admission, unknown or replaced card, a date outside the stay, a tour no longer in the Google Sheet, or a person above the tour’s PAX. Safari stickers have no QR code and are not scanned.</p><p>If the Wi-Fi drops, the scanner keeps checking cards against the list held on the phone, shows <b>Offline</b>, and sends those scans when the connection returns. Two offline phones cannot see each other’s scans.</p><a href="/scanner" target="_blank" rel="noopener">Open the meal scanner</a></section>`;
  $('#sourceSettings').onsubmit=ev=>{ev.preventDefault();guard(async()=>{const f=new FormData(ev.target),id=String(f.get('url')).match(/\/spreadsheets\/d\/([\w-]+)/)?.[1];if(!id)throw new Error('Enter a Google Sheets URL.');await api('/settings',{source:{spreadsheetId:id,tab:f.get('tab'),dailyTimes:String(f.get('dailyTimes')||'').split(',').map(t=>t.trim()).filter(Boolean)}});notify('Sheet connection saved. Use the same tab in the separate Apps Script.');});};
  if($('#mealPlanSettings')){
    $('#mealPlanSettings').onsubmit=ev=>{ev.preventDefault();guard(async()=>{const url=String(new FormData(ev.target).get('url')||'').trim();await api('/settings',{mealPlan:{url}});notify(url?'Feed link saved. Reading the meal plan now…':'Meal plan turned off. Every tour keeps its stay dates.');if(url){try{const r=await api('/meal-plan/refresh',{});notify(`Meal plan read: ${r.tours} tours.`);}catch(err){notify(err.message);}}settingsView();});};
    $('#readMealPlan').onclick=()=>guard(()=>busy($('#readMealPlan'),async()=>{const r=await api('/meal-plan/refresh',{});notify(`Meal plan read: ${r.tours} tours, ${r.changed} changed.`);settingsView();}));
  }
  $('#requestSync').onclick=()=>guard(async()=>{await api('/sync/request',{});notify('Sync requested. The Apps Script sends it on its next run, within a minute.');});
  $$('input[name=printMethod]').forEach(r=>r.onchange=()=>{try{localStorage.setItem(PRINT_METHOD_KEY,r.value);}catch{}notify(r.value==='zpl'?'This computer now prints directly to the Zebra.':'This computer now prints through the printer driver.');});
  $('#printTone').onchange=ev=>{try{localStorage.setItem(PRINT_TONE_KEY,ev.target.value);}catch{}notify('Darkness saved on this computer. Print a test sticker to check it.');};
  $$('.printer-tool').forEach(b=>b.onclick=()=>guard(()=>busy(b,async()=>notify(await printerTool(b.dataset.tool)))));
  $('#printerSettings').onsubmit=ev=>{ev.preventDefault();guard(async()=>{const f=new FormData(ev.target);await api('/settings',{printer:{name:f.get('name'),widthMm:Number(f.get('widthMm')),heightMm:Number(f.get('heightMm'))}});notify('Printer settings confirmed.');});};
  storageControls();
}
/* Archive & clear: records are copied to this computer first, then removed in small server-side chunks. */
const ARCHIVE_ROOT = 'Mawaid Archive';
function storageControls(){
  const form=$('#clearForm'),input=$('[name=before]',form);let counts=null;
  const refresh=async()=>{
    $('#readyList').innerHTML='<li>Counting records…</li>';
    const status=await api(`/archive?before=${encodeURIComponent(input.value)}`);counts=status.counts;
    $('#readyList').innerHTML=`<li><b>${number(counts.scans)}</b>scan records</li><li><b>${number(counts.meals)}</b>meals served</li><li><b>${number(counts.pdfs)}</b>label PDFs from finished stays</li>`;
    $('#deleteRecords').disabled=!(counts.scans||counts.meals||counts.pdfs);
    const c=status.cleanup;
    $('#allowanceNote').textContent=c?`Clearing uses part of the free plan’s daily allowance (${number(Math.max(0,c.limit-c.used))} of ${number(c.limit)} left today). A very large clean-up pauses and continues after 3:00 am Karbala time.`:'';
  };
  const showFolder=async()=>{
    if(!window.showDirectoryPicker){$('#folderLine').innerHTML='<span>This browser downloads each archive as a .zip file. Use Chrome or Edge to save archives straight into a folder.</span>';return;}
    const saved=await savedFolder();
    $('#folderLine').innerHTML=saved?`<span>Archives are saved to <b>${e(saved.parent?`${saved.parent} › `:'')}${ARCHIVE_ROOT}</b></span><button type="button" class="link-button" id="changeFolder">Change folder</button>`:`<span>The first archive asks where to create the <b>${ARCHIVE_ROOT}</b> folder.</span>`;
    if($('#changeFolder'))$('#changeFolder').onclick=()=>guard(async()=>{try{await archiveFolder(true);}catch(err){if(err.name!=='AbortError')throw err;}await showFolder();});
  };
  input.onchange=()=>guard(refresh);
  form.onsubmit=ev=>{ev.preventDefault();guard(()=>busy($('#archiveClear'),async()=>{$('#deleteRecords').disabled=true;try{await archiveAndClear(input.value);}finally{await showFolder();await refresh();}}));};
  $('#deleteRecords').onclick=()=>guard(async()=>{if(!counts)return;const before=input.value;
    $('#peopleContent').innerHTML=`<h2>Delete records permanently?</h2><p>This removes ${number(counts.scans)} scan records, ${number(counts.meals)} meals served and ${number(counts.pdfs)} label PDFs from before ${e(before)}. Nothing is saved to this computer, and this can’t be undone.</p><div class="dialog-actions"><button type="button" id="cancelDelete">Keep records</button><button type="button" class="danger solid" id="confirmDelete">Delete records</button></div>`;
    $('#peopleDialog').showModal();$('#cancelDelete').onclick=()=>$('#peopleDialog').close();
    $('#confirmDelete').onclick=()=>guard(async()=>{$('#peopleDialog').close();$('#deleteRecords').disabled=true;try{await clearRecords(before,'Deleted');}finally{await refresh();}});
  });
  return guard(async()=>{await showFolder();await refresh();});
}
function progress(text){const line=$('#archiveProgress');if(line)line.textContent=text;}
async function archiveAndClear(before){
  let target;
  // Ask for folder access first, while the click still counts as a user action.
  try{target=await archiveFolder(false);}catch(err){if(err.name==='AbortError'){progress('Archive cancelled. Nothing was cleared.');return;}throw err;}
  const data={};
  for(const [key,label] of [['scans','scan records'],['meals','meals served'],['tours','tours'],['cards','cards'],['prints','print jobs']]){
    data[key]=[];let after=0;
    for(;;){const page=await api(`/archive/${key}?before=${encodeURIComponent(before)}&after=${after}`);data[key].push(...page.rows);progress(`Collecting ${label}… ${number(data[key].length)}`);if(page.next==null)break;after=page.next;}
  }
  const name=archiveName(),files=archiveFiles(data,before,name);
  progress('Saving archive files…');
  if(target){const dir=await uniqueFolder(target.handle,name);for(const [file,text] of files)await writeFile(dir,file,text);progress(`Archive saved to ${ARCHIVE_ROOT} › ${dir.name}.`);}
  else{downloadZip(`${ARCHIVE_ROOT} - ${name}.zip`,files.map(([file,text])=>[`${ARCHIVE_ROOT}/${name}/${file}`,text]));progress('Archive downloaded as a .zip file.');}
  await clearRecords(before,'Archived and cleared');
}
async function clearRecords(before,verb){
  const total={scans:0,meals:0,pdfs:0};
  const summary=()=>`${number(total.scans)} scan records, ${number(total.meals)} meals served and ${number(total.pdfs)} label PDFs`;
  for(;;){
    let result;
    try{result=await api('/archive/clear',{before});}
    catch(err){if(err.status===429){progress(`${verb} ${summary()} so far. ${err.message}`);return;}throw err;}
    for(const k in total)total[k]+=result.deleted[k];
    progress(`Clearing… ${summary()}`);
    if(result.done)break;
  }
  progress(`${verb} ${summary()}.`);notify(`${verb} ${summary()}.`);
}
function archiveName(){
  const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:TIME_ZONE,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date()).map(x=>[x.type,x.value]));
  return `Archive ${p.year}-${p.month}-${p.day} ${p.hour}.${p.minute}`;
}
const karbalaTime = v => v ? new Intl.DateTimeFormat('en-CA',{timeZone:TIME_ZONE,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(new Date(v)).replace(', ',' ') : '';
const mealName = m => m ? m[0].toUpperCase()+m.slice(1) : '';
// Spreadsheet-safe CSV: text that starts like a formula is kept as plain text.
const csvCell = v => { let s=String(v??''); if(/^[=+\-@\t\r]/.test(s))s=`'${s}`; return /[",\r\n]/.test(s)?`"${s.replaceAll('"','""')}"`:s; };
const csv = (head,rows) => `﻿${[head,...rows].map(r=>r.map(csvCell).join(',')).join('\r\n')}\r\n`;
function archiveFiles(d,before,name){
  const pax=new Map(d.tours.map(t=>[t.tour_key,t.pax])),daily=new Map();
  for(const m of d.meals){const key=`${m.date}|${m.tour_key}`;const row=daily.get(key)||{date:m.date,tour_id:m.tour_id,office:m.office,pax:pax.get(m.tour_key)??'',breakfast:0,lunch:0,dinner:0};row[m.meal]+=Number(m.guests)||1;daily.set(key,row);}
  const summary=[...daily.values()].sort((a,b)=>a.date.localeCompare(b.date)||String(a.tour_id).localeCompare(String(b.tour_id)));
  return [
    ['scan-log.csv',csv(['Time (Karbala)','Service date','Meal','Scanner','Tour ID','Office','Person','Result','Reason','Checked offline','Card number typed','Tour number typed','Meals counted'],d.scans.map(r=>[karbalaTime(r.scanned_at),r.date,mealName(r.meal),GATE_LABELS[r.gate]||'',r.tour_id,r.office,r.person_no,GREEN_REASONS.includes(r.reason)?'Admitted':'Declined',r.reason.replaceAll('_',' '),r.offline?'Yes':'',r.by_tour?'':r.typed_code||'',r.by_tour?r.typed_code:'',r.reason==='admitted'?r.guests||1:'']))],
    ['meals-served.csv',csv(['Service date','Meal','Tour ID','Office','Person','Scanned (Karbala)','Meals counted'],d.meals.map(r=>[r.date,mealName(r.meal),r.tour_id,r.office,r.person_no,karbalaTime(r.scanned_at),r.guests||1]))],
    ['daily-meal-summary.csv',csv(['Service date','Tour ID','Office','PAX','Breakfast','Lunch','Dinner'],summary.map(r=>[r.date,r.tour_id,r.office,r.pax,r.breakfast,r.lunch,r.dinner]))],
    ['tours.csv',csv(['Tour ID','ITS','Office','Arrival','Departure','PAX','Cards issued','Source','Active','Added (Karbala)'],d.tours.map(t=>[t.tour_id,t.its,t.office,t.arrival,t.departure,t.pax,t.issued,t.source==='sheets'?'Google Sheet':'Added manually',t.active?'Yes':'No',karbalaTime(t.created_at)]))],
    ['cards.csv',csv(['Tour ID','Office','Arrival','Person','Card printed (Karbala)','Replaced (Karbala)','Print job'],d.cards.map(c=>[c.tour_id,c.office,c.arrival,c.person_no,karbalaTime(c.created_at),karbalaTime(c.revoked_at),c.batch_id]))],
    ['print-log.csv',csv(['Created (Karbala)','Type','Labels','Status','PDF','Print job'],d.prints.map(b=>[karbalaTime(b.created_at),printKind(b.kind),b.labels,printStatus[b.printer_status]||b.printer_status,b.printer_status==='pdf_cleared'?'Cleared':b.pdf_saved?'Saved in app':'Pending',b.batch_id]))],
    ['read-me.txt',`Mawaid archive · Faiz-e-Husaini Karbala\r\n${name} (Karbala time)\r\n\r\nScan records and meals served are from before ${before}. Tours, cards and print jobs are a full copy of what the app held at this time.\r\nLabel PDFs are not included. Times are Karbala time (Asia/Baghdad).\r\n\r\nscan-log.csv            ${d.scans.length} scans, admitted and declined\r\nmeals-served.csv        ${d.meals.length} meals served\r\ndaily-meal-summary.csv  meals served per tour per day\r\ntours.csv               ${d.tours.length} tours\r\ncards.csv               ${d.cards.length} cards, including replaced cards\r\nprint-log.csv           ${d.prints.length} print jobs\r\n`],
  ];
}
// The chosen folder is remembered in this browser so later archives go to the same place.
function folderStore(mode,fn){return new Promise((resolve,reject)=>{if(!window.indexedDB)return reject(new Error('No browser storage.'));const open=indexedDB.open('mawaid',1);open.onupgradeneeded=()=>open.result.createObjectStore('handles');open.onerror=()=>reject(open.error);open.onsuccess=()=>{const tx=open.result.transaction('handles',mode),req=fn(tx.objectStore('handles'));tx.oncomplete=()=>{open.result.close();resolve(req.result);};tx.onerror=()=>{open.result.close();reject(tx.error);};};});}
const savedFolder=()=>folderStore('readonly',s=>s.get('archiveFolder')).catch(()=>null);
async function archiveFolder(choose){
  if(!window.showDirectoryPicker)return null;
  const saved=!choose&&await savedFolder();
  if(saved){const mode={mode:'readwrite'};if(await saved.handle.queryPermission(mode)==='granted'||await saved.handle.requestPermission(mode)==='granted')return saved;}
  const picked=await window.showDirectoryPicker({id:'mawaid-archive',mode:'readwrite',startIn:'documents'});
  const inside=picked.name===ARCHIVE_ROOT,folder={handle:inside?picked:await picked.getDirectoryHandle(ARCHIVE_ROOT,{create:true}),parent:inside?'':picked.name};
  await folderStore('readwrite',s=>s.put(folder,'archiveFolder')).catch(()=>{});
  return folder;
}
async function uniqueFolder(root,name){
  for(let n=1;;n++){const candidate=n===1?name:`${name} (${n})`;try{await root.getDirectoryHandle(candidate);}catch(err){if(err.name==='NotFoundError')return root.getDirectoryHandle(candidate,{create:true});throw err;}}
}
async function writeFile(dir,name,text){const file=await dir.getFileHandle(name,{create:true}),stream=await file.createWritable();await stream.write(text);await stream.close();}
// Minimal stored (uncompressed) ZIP for browsers without folder access.
const crcTable=Array.from({length:256},(_,n)=>{for(let k=0;k<8;k++)n=n&1?0xEDB88320^(n>>>1):n>>>1;return n>>>0;});
const crc32=bytes=>{let c=0xFFFFFFFF;for(const b of bytes)c=crcTable[(c^b)&255]^(c>>>8);return(c^0xFFFFFFFF)>>>0;};
function zipBlob(entries){
  const encoder=new TextEncoder(),now=new Date(),time=(now.getHours()<<11)|(now.getMinutes()<<5)|(now.getSeconds()>>1),day=((now.getFullYear()-1980)<<9)|((now.getMonth()+1)<<5)|now.getDate();
  const put=(view,fields)=>fields.forEach(([at,value,size])=>size===4?view.setUint32(at,value,true):view.setUint16(at,value,true));
  const parts=[],central=[];let offset=0;
  for(const [path,text] of entries){
    const name=encoder.encode(path),data=encoder.encode(text),crc=crc32(data),local=new DataView(new ArrayBuffer(30)),dir=new DataView(new ArrayBuffer(46));
    put(local,[[0,0x04034b50,4],[4,20,2],[6,0x0800,2],[8,0,2],[10,time,2],[12,day,2],[14,crc,4],[18,data.length,4],[22,data.length,4],[26,name.length,2],[28,0,2]]);
    put(dir,[[0,0x02014b50,4],[4,20,2],[6,20,2],[8,0x0800,2],[10,0,2],[12,time,2],[14,day,2],[16,crc,4],[20,data.length,4],[24,data.length,4],[28,name.length,2],[30,0,2],[32,0,2],[34,0,2],[36,0,2],[38,0,4],[42,offset,4]]);
    parts.push(local,name,data);central.push(dir,name);offset+=30+name.length+data.length;
  }
  const size=central.reduce((n,p)=>n+p.byteLength,0),end=new DataView(new ArrayBuffer(22));
  put(end,[[0,0x06054b50,4],[8,entries.length,2],[10,entries.length,2],[12,size,4],[16,offset,4]]);
  return new Blob([...parts,...central,end],{type:'application/zip'});
}
function downloadZip(filename,entries){const url=URL.createObjectURL(zipBlob(entries)),a=document.createElement('a');a.href=url;a.download=filename;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);}
/* Gate phones check cards online first. When the Wi-Fi drops they keep checking against a copy of the current
   cards held on the phone, and send those scans to the server once the connection returns. */
// The scanner's code version (ETag of app.js) when the page opened, and how long the gate must be quiet before the
// phone reloads itself for a new version (see updateApp in scannerView).
let scannerVersion=null;const RELOAD_IDLE_MS=45000,RESUME_CAMERA_KEY='mawaidResumeCamera';
const OFFLINE_DATA_KEY='mawaidScannerData',OFFLINE_QUEUE_KEY='mawaidScanQueue',GATE_KEY='mawaidScannerGate',ONLINE_TIMEOUT=3000;
// A card check waits 3 s for the server. The background list download is larger, so a slow connection gets longer
// before the phone treats itself as offline.
const LIST_TIMEOUT=20000;
// A printed card's QR: MW1: then 43 random characters. Only the server can tell which card it is.
const CARD_CODE=/^MW1:[A-Za-z0-9_-]{43}$/;
// The phone's card list format. A list saved by an older version has no card numbers, so it is downloaded again in full.
// 3: stays carry their tour's meal plan, cards say whether they are group cards, meals carry their guests.
const OFFLINE_VERSION=3;
// The scanner has a Men's and a Women's tab. The phone remembers its tab, and every scan records it.
let gate='men';
let offlineData=null,scanQueue=[],connected=true,retryTimer=null;
// Green results; only 'admitted' records a meal. Breakfast lets every card in (see SCAN_SQL).
// offline_unlisted: a printed card that is newer than the phone's list. The phone cannot check it, so the guest is let in
// and the server checks the card when the scan is sent; the scan log then shows the real result.
const GREEN_REASONS=['admitted','breakfast_repeat','breakfast_unlisted','offline_unlisted'];
const OFFLINE_REASONS={admitted:'Welcome — meal allowed',breakfast_repeat:'Welcome — already counted for breakfast',breakfast_unlisted:'Welcome — breakfast is open to all. Card not on this phone’s list',before_first_meal:'Before first meal — this tour’s meals have not started',after_last_meal:'After last meal — this tour’s meals have ended',away_for_meal:'Not counted for this meal — the tour is away from Karbala',meal_pax_full:'Every guest counted for this meal has already eaten',unknown_card:'Not a meal card',offline_unlisted:'Welcome — a new card this phone cannot check yet. It is checked when the connection returns',unknown_number:'No card or tour on this phone’s list has this number. Check the number, or scan the QR code',tour_full:'Every guest of this tour has already had this meal',ambiguous_number:'This number matches more than one guest. Scan the QR code',inactive_tour:'Tour is no longer active',replaced_card:'This card was replaced',before_arrival:'Arrival date has not started',after_departure:'Stay has ended',over_capacity:'Person exceeds the current tour PAX',outside_meal_time:'Meal service is closed',already_scanned:'Already admitted for this meal today'};
function readStored(key,fallback){try{return JSON.parse(localStorage.getItem(key))??fallback;}catch{return fallback;}}
function store(key,value){try{localStorage.setItem(key,JSON.stringify(value));}catch{}}
const clock12=v=>new Intl.DateTimeFormat('en-GB',{hour:'numeric',minute:'2-digit',hour12:true,timeZone:TIME_ZONE}).format(new Date(v));
// When the phone's card list was last updated: the time today, or the date and time for an older list.
const listTime=v=>{if(!v)return 'never';const day=x=>new Intl.DateTimeFormat('en-CA',{timeZone:TIME_ZONE}).format(new Date(x));
  return day(v)===day(new Date())?clock12(v):`${new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',timeZone:TIME_ZONE}).format(new Date(v))}, ${clock12(v)}`;};
function karbalaService(now,meals){
  const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:TIME_ZONE,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now).map(x=>[x.type,x.value]));
  const minutes=+p.hour*60+ +p.minute,meal=(meals||[]).find(m=>minutes>=m.start&&minutes<m.end);
  return {date:`${p.year}-${p.month}-${p.day}`,meal:meal?.id||null,mealLabel:meal?.label||null};
}
// Merge one download into the phone's copy. A person's newer card replaces their older ones.
function applyOfflineData(data){
  if(!Array.isArray(data.cards))return;
  const d=data.full||!offlineData||offlineData.hash!==data.hash||offlineData.v!==OFFLINE_VERSION?{v:OFFLINE_VERSION,hash:data.hash,cards:{},tours:{},served:{},tourServed:{},guests:{},servedDate:data.date}:offlineData;
  if(data.full)d.cards={};
  // here: the date ranges in which the stay's tour is in Karbala by another of its stays (src/offline.js).
  // plan: the tour's meal plan from the thaal count, or null; group: a number shared by the stays of its tour ID;
  // quota: the tour ID's official PAX, which caps each meal when there is no plan.
  if(data.tours){d.tours={};for(const [id,arrival,departure,pax,active,here,plan,group,quota] of data.tours)d.tours[id]=[arrival,departure,pax,active,Array.isArray(here)?here:[],plan||null,group??null,quota];}
  // Each card: person, stay, person number, replaced, the card number printed under its QR (sticker number, tour number),
  // and whether it is a group card.
  for(const [hash,person,tour,no,revoked,stickerNo,stickerTour,party] of data.cards){
    if(!data.full)for(const old of Object.values(d.cards))if(old[0]===person)old[3]=1;
    d.cards[hash]=[person,tour,no,revoked,stickerNo??null,stickerTour??null,party?1:0];
  }
  if(d.servedDate!==data.date){d.served={};d.tourServed={};d.guests={};d.servedDate=data.date;}
  d.guests??={};
  // A meal counted by a group card carries its number of guests.
  for(const [person,meal,guests] of data.admissions||[]){const key=`${person}|${meal}`;d.served[key]??=1;if(guests)d.guests[key]=guests;}
  // Meals counted by tour number can move between guests, so each download replaces them (see src/offline.js).
  if(Array.isArray(data.tourAdmissions)){d.tourServed={};for(const [person,meal,guests] of data.tourAdmissions){const key=`${person}|${meal}`;d.tourServed[key]=1;if(guests)d.guests[key]=guests;}}
  Object.assign(d,{cardCursor:data.cardCursor,admissionCursor:data.admissionCursor,meals:data.meals,updatedAt:+new Date()});
  offlineData=d;store(OFFLINE_DATA_KEY,d);
}
async function timedFetch(path,options={},timeout=ONLINE_TIMEOUT){
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeout);
  try{const response=await fetch(path,{...options,signal:controller.signal});if(response.status>=500)throw new Error('Server unavailable');return response;}
  finally{clearTimeout(timer);}
}
async function pollOfflineData(){
  const d=offlineData,params=new URLSearchParams();
  if(d?.cardCursor&&d.hash&&d.v===OFFLINE_VERSION){params.set('cards',d.cardCursor);params.set('admissions',d.admissionCursor||0);params.set('date',d.servedDate||'');}
  // Tour dates, PAX and removals come with every request, so a Sheet change reaches the phones within a minute.
  params.set('tours','1');
  const response=await timedFetch(`/api/scanner/data?${params}`,{},LIST_TIMEOUT),data=await response.json();
  if(!response.ok)throw new Error(data.error||'Request failed.');
  applyOfflineData(data);return data;
}
async function sha256(text,format){
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)));
  return format==='hex'?[...digest].map(b=>b.toString(16).padStart(2,'0')).join(''):btoa(String.fromCharCode(...digest));
}
/* A card number typed at the gate: the guest's sticker number (two digits, more only past 99) then the tour number,
   as printed under the QR, such as 375253. Mirrors src/sticker.js on the server. */
const typedDigits=value=>String(value??'').replace(/[\s-]/g,'');
function typedCandidates(value){
  const digits=typedDigits(value),out=[];if(!/^\d{3,12}$/.test(digits))return out;
  for(let width=2;width<=4&&width<digits.length;width++){const no=Number(digits.slice(0,width));if(no>=1&&(width===2||no>=10**(width-1)))out.push({no,tour:digits.slice(width)});}
  return out;
}
// The card a typed number means on a date, from the phone's copy: the one stay holding the number that covers the date,
// else the nearest; two covering the date cannot be told apart. Returns { card } or { reason }.
function typedOffline(d,typed,date){
  const keys=typedCandidates(typed),people=new Map();
  for(const card of Object.values(d.cards)){
    if(!keys.some(k=>card[4]===k.no&&card[5]===k.tour)||!d.tours[card[1]])continue;
    const kept=people.get(card[0]);if(!kept||(kept[3]&&!card[3]))people.set(card[0],card);
  }
  const rows=[...people.values()].map(card=>({card,arrival:d.tours[card[1]][0],departure:d.tours[card[1]][1]}));
  if(!rows.length)return {reason:'unknown_number'};
  const current=rows.filter(r=>r.arrival<=date&&date<=r.departure);
  if(current.length>1)return {reason:'ambiguous_number'};if(current.length)return {card:current[0].card};
  const days=r=>Math.abs(Date.parse(date<r.arrival?r.arrival:r.departure)-Date.parse(date));rows.sort((a,b)=>days(a)-days(b));
  return rows.length>1&&days(rows[0])===days(rows[1])?{reason:'ambiguous_number'}:{card:rows[0].card};
}
// Mistyped numbers tried when the number as typed is no card's: the leading zero left off (83210 for 083210) or doubled
// (0193045 for 193045). Mirrors looseTyped and currentTyped in src/sticker.js: only one guest staying today counts.
const looseTyped=value=>{const digits=typedDigits(value);return /^\d{5,12}$/.test(digits)?[digits.startsWith('0')?digits.slice(1):`0${digits}`]:[];};
function looseOffline(d,typed,date){
  for(const alt of looseTyped(typed)){
    const keys=typedCandidates(alt),current=Object.values(d.cards).filter(c=>!c[3]&&keys.some(k=>c[4]===k.no&&c[5]===k.tour)&&d.tours[c[1]]&&d.tours[c[1]][0]<=date&&date<=d.tours[c[1]][1]);
    if(new Set(current.map(c=>c[0])).size===1)return {card:current[0]};
  }
  return null;
}
// A card with no number under its QR: only its tour number is typed, such as 3382 or 26/3382 (src/sticker.js typedTour).
const typedTour=value=>/^(?:\d{2}\/)?(\d{1,6})$/.exec(typedDigits(value))?.[1]??null;
// Has this guest had this meal, on the phone's copy? 'tour' when the meal was counted by tour number.
const servedAs=(d,person,meal)=>{const key=`${person}|${meal}`;return d.served[key]?'card':d.tourServed?.[key]?'tour':null;};
// The guest of a tour number to count for a meal when it is typed for a card with no number: staying, within PAX, holding
// a current card and not yet served; the highest card number first. Mirrors freeGuestSql in src/scan-query.js.
function freeGuest(d,tour,date,meal,except=null){
  let best=null;
  for(const card of Object.values(d.cards)){
    const [person,stay,no,revoked,stickerNo,stickerTour]=card,t=d.tours[stay];
    if(stickerTour!==tour||revoked||!t||!t[3]||date<t[0]||date>t[1]||no>t[2]||person===except||servedAs(d,person,meal))continue;
    if(!best||stickerNo>best[4])best=card;
  }
  return best;
}
// The meal plan from the thaal count (mirrors planCheck in src/meal-plan.js): null when it does not apply, { pax } inside
// a period, or { reason } outside every period.
const MEAL_DIGIT={breakfast:'1',lunch:'2',dinner:'3'};
function planCheck(plan,date,meal){
  const slot=MEAL_DIGIT[meal]?date+MEAL_DIGIT[meal]:null;if(!plan||!slot||date<plan.f||date>plan.t)return null;
  const period=plan.p.find(([a,z])=>a<=slot&&slot<=z);if(period)return {pax:period[2]};
  return {reason:slot<plan.a?'before_first_meal':slot>plan.z?'after_last_meal':'away_for_meal'};
}
// Meals this phone knows were counted for a meal under the stays of one tour ID (group), a group card counting its guests.
function countedFor(d,group,meal){
  const seen=new Set();let n=0;
  for(const [person,stay] of Object.values(d.cards)){
    if(seen.has(person)||d.tours[stay]?.[6]!==group)continue;seen.add(person);
    const key=`${person}|${meal}`;if(d.served[key]||d.tourServed?.[key])n+=d.guests?.[key]||1;
  }
  return n;
}
// The same rules as the server, in the same order, against the phone's copy. entry: { code } or { number }.
async function checkOffline(entry,now){
  const d=offlineData,service=karbalaService(now,d?.meals),result={date:service.date,meal:service.meal,offline:true};
  const reason=await(async()=>{
    const breakfast=service.meal==='breakfast',number=entry.number;
    let byNumber=number&&typedCandidates(number).length?typedOffline(d,number,service.date):number?{reason:'unknown_number'}:null;
    if(byNumber?.reason==='unknown_number')byNumber=looseOffline(d,number,service.date)||byNumber;
    // A number that is no card's is tried as a tour number: a guest of that tour who has not had this meal is counted.
    const tourNo=number&&byNumber.reason==='unknown_number'?typedTour(number):null;
    const found=tourNo?{card:freeGuest(d,tourNo,service.date,service.meal),reason:'unknown_number'}:byNumber||{card:entry.code.startsWith('MW1:')&&d.cards[await sha256(entry.code.slice(4),d.hash)]};
    // As on the server, a tour number counts as one only when a stay of that tour number is staying today.
    if(tourNo&&(found.card||Object.values(d.cards).some(c=>c[5]===tourNo&&d.tours[c[1]]?.[3]&&d.tours[c[1]][0]<=service.date&&service.date<=d.tours[c[1]][1])))result.by_tour=1;
    const card=found.card,tour=card&&d.tours[card[1]];
    if(!card||!tour){
      if(result.by_tour)return 'tour_full';
      if(breakfast)return 'breakfast_unlisted';
      // A real card missing from the list was printed after the phone's last update: never turn that guest away.
      if(!card&&!entry.number&&CARD_CODE.test(entry.code))return 'offline_unlisted';
      // A known card whose stay is not on this phone's list cannot be checked here either: let the guest in, and the
      // server checks the card when the scan is sent.
      return card?'offline_unlisted':found.reason||'unknown_card';
    }
    const [person,,no,revoked,,,party]=card,[arrival,departure,pax,active,here=[],plan,group,quota=pax]=tour,today=d.servedDate===service.date,key=`${person}|${service.meal}`;
    // A meal counted for this guest by tour number moves to another guest of the tour who has not eaten (as on the server).
    const as=today?servedAs(d,person,service.meal):null,moveTo=as==='tour'?freeGuest(d,card[5],service.date,service.meal,person):null,served=as&&!moveTo;
    Object.assign(result,{person_id:person,person_no:no});if(moveTo)result.moveTo=moveTo[0];
    const first=d.served[key]||d.tourServed?.[key];if(served&&typeof first==='string')result.firstScannedAt=first;
    // As on the server (tourHereSql), a stay whose dates are wrong does not turn the guest away while the tour is in Karbala.
    const date=service.date,inKarbala=here.some(([from,to])=>from<=date&&date<=to);
    // A meal plan (SCAN_SQL) decides for every card of its tour on the feed's dates: green only inside one of its
    // periods. Every card of a tour ID is red once its quota is counted for the meal: the period's PAX, or the official
    // PAX without a plan. A group card counts the rest of the quota.
    const planned=planCheck(plan,date,service.meal),counted=today&&group!=null?countedFor(d,group,service.meal):0,limit=planned?planned.pax:quota,full=counted>=limit;
    if(party)result.guests=limit-counted;
    if(breakfast){
      if(planned?.reason)return planned.reason;
      if(served)return full?'already_scanned':'breakfast_repeat';
      return full?'meal_pax_full':'admitted';
    }
    if(planned){
      if(planned.reason)return planned.reason;
      if(revoked)return 'replaced_card';
      if(served)return 'already_scanned';
      return full?'meal_pax_full':'admitted';
    }
    if((!active||date<arrival||date>departure)&&!inKarbala)return !active?'inactive_tour':date<arrival?'before_arrival':'after_departure';
    if(revoked)return 'replaced_card';
    if(no>pax)return 'over_capacity';if(!service.meal)return 'outside_meal_time';
    if(served)return 'already_scanned';
    return full?'meal_pax_full':'admitted';
  })();
  if(reason!=='admitted')delete result.guests;
  return {...result,reason,status:GREEN_REASONS.includes(reason)?'green':'red',message:reason==='admitted'&&result.guests?`Welcome — group card: ${result.guests} meal${result.guests===1?'':'s'} counted for the tour`:OFFLINE_REASONS[reason]};
}
function recordServed(result,at){
  const d=offlineData;if(!d||result.status!=='green'||result.reason!=='admitted'||!result.person_id||!result.meal)return;
  if(d.servedDate!==result.date){d.served={};d.tourServed={};d.guests={};d.servedDate=result.date;}
  d.tourServed??={};const key=`${result.person_id}|${result.meal}`;
  // A meal counted by tour number is kept apart, so it can move to another guest of the tour when this guest's card is checked.
  if(result.moveTo){d.tourServed[`${result.moveTo}|${result.meal}`]=d.tourServed[key]||at;delete d.tourServed[key];}
  if(result.by_tour)d.tourServed[key]=at;else d.served[key]=at;
  if(result.guests){d.guests??={};d.guests[key]=result.guests;}
  store(OFFLINE_DATA_KEY,d);
}
// Offline scans are sent in order; one that the server refuses outright is dropped so it cannot block the rest.
// Only one sender runs at a time, so a long backlog is never sent twice.
let sendingQueue=null;
function sendQueue(){return sendingQueue??=sendQueued().finally(()=>{sendingQueue=null;});}
async function sendQueued(){
  while(scanQueue.length){
    const item=scanQueue[0],response=await timedFetch('/api/scan',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...(item.number?{number:item.number}:{code:item.code}),requestKey:item.requestKey,offlineAt:item.at,offlineStatus:item.status,gate:item.gate})});
    if(!response.ok&&response.status!==400)throw new Error('Not sent');
    scanQueue.shift();store(OFFLINE_QUEUE_KEY,scanQueue);
  }
}
async function scannerView(){
  await stopScanner();currentView='scanner';
  offlineData=readStored(OFFLINE_DATA_KEY,null);scanQueue=readStored(OFFLINE_QUEUE_KEY,[]);connected=true;const savedGate=readStored(GATE_KEY,'men');gate=GATE_LABELS[savedGate]?savedGate:'men';
  navigator.serviceWorker?.register('/sw.js',{scope:'/scanner'}).catch(()=>{});
  $('#app').innerHTML=`<div class="scanner-shell"><nav class="gate-tabs" role="tablist" aria-label="Scanner">${Object.entries(GATE_LABELS).map(([key,label])=>`<button type="button" role="tab" class="gate-tab ${key}" data-gate="${key}">${label}</button>`).join('')}</nav><header class="scanner-head"><h1><img src="${LOGO}" alt="" width="44" height="47"><span><span id="scannerTitle">Mawaid scanner</span><small>Faiz-e-Husaini · Karbala time</small></span></h1><span class="link-chip" id="linkChip"></span></header><div class="scan-result" id="scanResult" role="status" aria-live="assertive"><strong>Connecting…</strong></div><p class="phone-tally" id="phoneTally" aria-live="off"></p><div class="camera-wrap" id="cameraWrap"><button class="primary camera-start" id="startCamera">${icon('camera')}<span>Start camera</span></button><div class="camera-box" id="reader"></div><form class="number-scan" id="numberScan" autocomplete="off"><label for="cardNumber"><span>QR won’t scan? Type the number under it.</span> <small>No number on the card? Type its tour number</small></label><div><input id="cardNumber" inputmode="numeric" enterkeyhint="go" maxlength="16" placeholder="015253 or 5253" autocomplete="off" required><button class="primary" id="numberSubmit">Check</button></div></form></div><p class="scan-tip" id="scanTip">Hold one QR inside the frame. Green screen and a high beep: admit. Red screen and a buzzer: do not admit.</p><details class="manual"><summary>Use a USB scanner or enter a QR value</summary><form id="manualScan"><input id="manualCode" aria-label="QR code value" placeholder="MW1:…" autocomplete="off" required><button id="manualSubmit">Scan</button></form></details><p class="status-note" id="scannerStatus"></p>${role==='admin'?'<a href="/">Back to printing system</a>':''}</div><div class="flash" id="flash" hidden><strong></strong><span></span></div>`;
  $('#app').addEventListener('pointerdown',unlockAudio);$('#app').addEventListener('keydown',unlockAudio);
  $('#flash').onclick=()=>{$('#flash').hidden=true;};
  // Switching tab changes the scanner for the next scan; the camera keeps running.
  const showGate=()=>{
    for(const tab of $$('.gate-tab')){const on=tab.dataset.gate===gate;tab.classList.toggle('active',on);tab.setAttribute('aria-selected',String(on));}
    $('.scanner-shell').dataset.gate=gate;$('#scannerTitle').textContent=`${GATE_LABELS[gate]} scanner`;
  };
  $$('.gate-tab').forEach(tab=>tab.onclick=()=>{gate=tab.dataset.gate;store(GATE_KEY,gate);showGate();ready(true);});
  showGate();
  // The camera reads a card many times a second while it is held up. A card is checked once; after that it is ignored
  // while it stays in view and until it has been out of view for SAME_CARD_MS, so a card held up a little too long
  // never turns an admitted guest's screen red with ALREADY SCANNED. Every other card is checked straight away.
  let lastCode='',lastAt=0,readyTimer=null;const seenCards=new Map();
  const ready=(now=false)=>{if(!scannerBusy&&(now||Date.now()-lastAt>=5000)){if(service?.meal)showResult('','Ready to scan',`${GATE_LABELS[gate]} scanner · ${service.mealLabel} · ${dayName(service.date)}${connected?'':' · Offline'}`);}showTally();};
  // What this phone has done for the meal now being served on this tab, so gate staff can tell the kitchen at a glance.
  const showTally=()=>{const box=$('#phoneTally');if(!box)return;const t=readStored(TALLY_KEY,null),key=service?.meal?`${service.date}|${service.meal}|${gate}`:'';
    box.textContent=t&&t.key===key&&(t.green||t.red)?`This phone, ${service.mealLabel.toLowerCase()}: ${number(t.green)} allowed · ${number(t.red)} turned away`:'';};
  const countTally=(result,at)=>{const s=karbalaService(at,offlineData?.meals||service?.meals),meal=result.meal||s.meal;if(!meal)return;const key=`${result.date||s.date}|${meal}|${gate}`;let t=readStored(TALLY_KEY,null);if(!t||t.key!==key)t={key,green:0,red:0};if(result.status==='green')t.green+=result.guests||1;else t.red++;store(TALLY_KEY,t);showTally();};
  const readyLater=()=>{clearTimeout(readyTimer);readyTimer=setTimeout(ready,5000);};
  // True when the camera is still showing a card it has just checked; each sighting restarts the wait.
  const stillInView=code=>{
    const now=Date.now();for(const [c,at] of seenCards)if(now-at>=SAME_CARD_MS)seenCards.delete(c);
    if(!seenCards.has(code))return false;
    seenCards.set(code,now);if(code===lastCode){lastAt=now;readyLater();}return true;
  };
  const showLink=()=>{
    const cards=offlineData?Object.keys(offlineData.cards).length:0,list=offlineData?.updatedAt?` · ${number(cards)} cards on this phone, updated ${listTime(offlineData.updatedAt)}`:'',waiting=scanQueue.length?` · ${number(scanQueue.length)} offline scan${scanQueue.length===1?'':'s'} waiting to send`:'';
    $('#linkChip').textContent=connected?'Online':'Offline';$('#linkChip').className=`link-chip ${connected?'online':'offline'}`;
    $('#scannerStatus').textContent=`${service?.date||today()} · Karbala · ${connected?'Device connected':'No connection: cards are checked on this phone'}${list}${waiting}`;
  };
  const goOffline=()=>{
    connected=false;if(currentView!=='scanner')return;
    if(offlineData?.cardCursor)service={...service,...karbalaService(new Date(),offlineData.meals)};
    showLink();
    if(!offlineData?.cardCursor&&!scannerBusy)showResult('red','Connection unavailable','This phone has no card list yet. Admission is blocked until the server is reachable.');else ready();
    clearTimeout(retryTimer);retryTimer=setTimeout(()=>void update(),15000);
  };
  // One request a minute keeps the phone current: new and replaced cards, today's admissions and every current tour.
  // The list is brought up to date first, then any scans made offline are sent, so a long backlog never leaves
  // the phone checking cards against an old list.
  const update=async()=>{
    if(document.hidden||currentView!=='scanner')return;
    try{
      const next=await pollOfflineData();if(currentView!=='scanner')return;connected=true;clearTimeout(retryTimer);service=next;showLink();ready();
      if(scanQueue.length){await sendQueue();if(currentView==='scanner')showLink();}
      await updateApp();
    }catch{if(currentView==='scanner')goOffline();}
  };
  // A gate phone keeps the scanner open for days, so a fix deployed to the server never reached it: it kept checking
  // cards with the code it opened with. Each minute's poll also asks whether the scanner's code has changed (its ETag),
  // and once it has, the phone reloads itself at the first quiet moment — no card on screen, nothing waiting to send and
  // no scan for RELOAD_IDLE_MS — reopening on the same tab and turning the camera back on if it was on.
  const updateApp=async()=>{
    let version=null;try{const r=await fetch('/app.js',{method:'HEAD',cache:'no-store'});version=r.ok?r.headers.get('ETag')||r.headers.get('Last-Modified'):null;}catch{}
    if(!version)return;
    scannerVersion??=version;
    if(version===scannerVersion||scannerBusy||scanQueue.length||Date.now()-lastAt<RELOAD_IDLE_MS||currentView!=='scanner')return;
    try{sessionStorage.setItem(RESUME_CAMERA_KEY,camera?'1':'0');}catch{}
    location.reload();
  };
  // Off, the button fills the camera preview; on, it becomes a plain Stop camera button under it.
  const cameraButton=()=>{$('#startCamera').innerHTML=`${camera?'':icon('camera')}<span>${camera?'Stop camera':'Start camera'}</span>`;$('#startCamera').classList.toggle('primary',!camera);$('#cameraWrap').classList.toggle('live',!!camera);};
  async function stopScannerCamera(){if(camera){const running=camera;camera=null;try{await running.stop();}catch{}try{running.clear();}catch{}}cameraButton();keepAwake(false);}
  // entry: { code } for a QR read by the camera or a USB scanner, or { number } for a card number typed at the gate.
  async function checkCard(entry,requestKey,at,gate){
    if(connected){
      try{
        const response=await timedFetch('/api/scan',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...entry,requestKey,gate})});
        const result=await response.json();if(!response.ok)return {status:'red',message:result.error||'Card could not be checked.'};
        return result;
      }catch{goOffline();}
    }
    if(!offlineData?.cardCursor||!window.crypto?.subtle)return {status:'red',message:'No connection and no card list on this phone. Admission is blocked.'};
    // The same request key is reused, so a scan that did reach the server before the connection dropped is not counted twice.
    const result=await checkOffline(entry,at);
    scanQueue.push({...entry,requestKey,at:at.toISOString(),status:result.status,gate});store(OFFLINE_QUEUE_KEY,scanQueue);showLink();
    return result;
  }
  // fromCamera: a camera read. Codes sent by a USB scanner are only held back for 3 s after the same code.
  // A typed number is checked like its card's QR, by the server or, offline, against the phone's copy. It is never held
  // back: the same tour number is typed once for each guest of that tour whose card has no number.
  async function submit(code,fromCamera=false,typed=false){
    if(fromCamera&&stillInView(code))return;
    if(scannerBusy)return; if(!fromCamera&&!typed&&code===lastCode&&Date.now()-lastAt<3000)return;
    scannerBusy=true;lastCode=code;lastAt=Date.now();if(fromCamera)seenCards.set(code,lastAt);
    showResult('','Checking card…','Please wait for the result.');
    const at=new Date();
    let result;try{result=await checkCard(typed?{number:code}:{code},crypto.randomUUID(),at,gate);}catch{result={status:'red',message:'No confirmed admission. Check the scan log before retrying.'};}
    recordServed(result,at.toISOString());
    // The wait for the same card starts again once its result is on screen, however long the check took.
    lastAt=Date.now();if(fromCamera&&lastCode===code)seenCards.set(code,lastAt);
    const duplicate=result.reason==='already_scanned',title=result.status==='green'?'ALLOW':duplicate||result.reason==='tour_full'?'ALREADY SCANNED':'DO NOT ADMIT';
    // A card number belongs to one guest. Typing 01 and the tour number for a card that has no number checks guest 01.
    const byTour=typed&&result.by_tour;
    const hint=typed&&duplicate&&!result.by_tour&&typedTour(code.slice(2))?`No. ${code} is guest ${code.slice(0,2)}’s card. If this card has no number, type only its tour number`:'';
    const detail=[result.message+((duplicate||result.reason==='breakfast_repeat')&&result.firstScannedAt?`, at ${clock12(result.firstScannedAt)}${sinceText(result.firstScannedAt,result.serverTime)}`:''),hint||(byTour?`Tour no. ${typedTour(code)}`:typed?`No. ${code}`:result.guests?'Group card':result.person_no?`Person ${result.person_no}`:''),result.offline?`Checked offline · card list from ${listTime(offlineData?.updatedAt)}`:''].filter(Boolean).join(' · ');
    showResult(result.status==='green'?'green':'red',title,detail);flash(result.status==='green',title,detail,typed);countTally(result,at);
    beep(result.status==='green',duplicate);
    // After green the next card can be scanned as soon as the flash clears; the same card stays ignored while in view.
    setTimeout(()=>{scannerBusy=false;},result.status==='green'?(typed?TYPED_FLASH_MS:GREEN_FLASH_MS):1300);
    readyLater();
  }
  const openCamera=async()=>{
    if(!window.isSecureContext)throw new Error('Camera access requires HTTPS.');if(!window.MawaidCamera)throw new Error('Camera library did not load. Reload the page.');
    const starting=new window.MawaidCamera('reader');
    try{await starting.start({facingMode:'environment'},{fps:20,qrbox:{width:220,height:220}},decoded=>submit(decoded,true),()=>{});}
    catch(err){try{starting.clear();}catch{}throw new Error(/NotAllowed|Permission/i.test(String(err?.name||err))?'Camera access was blocked. Allow the camera for this site in your browser settings, then try again.':'The camera could not start. Close other apps using the camera, or use a USB scanner.');}
    camera=starting;cameraButton();keepAwake(true);
  };
  $('#startCamera').onclick=()=>guard(()=>busy($('#startCamera'),async()=>{
    unlockAudio();
    if(camera)return stopScannerCamera();
    await openCamera();
  }));
  $('#manualScan').onsubmit=ev=>{ev.preventDefault();const input=$('#manualCode');submit(input.value.trim());input.value='';input.focus();};
  // The number box under the camera. A USB scanner that types a QR value into it is checked as that QR.
  // A number that cannot be a card number is turned away on the phone, without waiting for the server.
  $('#numberScan').onsubmit=ev=>{
    ev.preventDefault();unlockAudio();const input=$('#cardNumber'),value=input.value.trim();
    // While the last result is still showing, the number stays in the box so Check can be pressed again.
    if(scannerBusy)return;
    input.value='';
    // The keyboard closes, so the full-screen result is not hidden behind it.
    input.blur();
    if(value.startsWith('MW1:'))return submit(value);
    if(!typedCandidates(value).length&&!typedTour(value)&&!looseTyped(value).some(v=>typedCandidates(v).length)){const detail=`“${value}” is not a card number. Type the digits under the QR, such as 015253, or the tour number if the card has none.`;showResult('red','DO NOT ADMIT',detail);flash(false,'CHECK THE NUMBER',detail);beep(false);readyLater();return;}
    submit(typedDigits(value),false,true);
  };
  // After reloading for a new version, the camera comes back on by itself if it was on; if the phone asks for camera
  // permission again, Start camera works as usual.
  let resume=null;try{resume=sessionStorage.getItem(RESUME_CAMERA_KEY);sessionStorage.removeItem(RESUME_CAMERA_KEY);}catch{}
  if(resume==='1')openCamera().catch(()=>{});
  await update();
  // Hidden phones make no periodic requests. A phone whose connection returns updates straight away.
  // The screen lock is dropped by the phone whenever the page is hidden, so it is taken again on return.
  scannerVisibility=()=>{if(!document.hidden){void update();if(camera)keepAwake(true);}};
  document.addEventListener('visibilitychange',scannerVisibility);window.addEventListener('online',scannerVisibility);
  scannerTimer=setInterval(update,60000);
}
// While the camera runs, the gate phone's screen stays on: a phone that dims and locks mid-service stops its camera.
let wakeLock=null;
async function keepAwake(on){
  try{
    if(on&&!wakeLock&&!document.hidden&&navigator.wakeLock){wakeLock=await navigator.wakeLock.request('screen');wakeLock.addEventListener('release',()=>{wakeLock=null;});}
    else if(!on&&wakeLock){const held=wakeLock;wakeLock=null;await held.release();}
  }catch{wakeLock=null;}
}
// This phone's allowed / turned-away count for the current meal on its tab.
const TALLY_KEY='mawaidPhoneTally';
function showResult(color,title,detail){const box=$('#scanResult');if(!box)return;box.className=`scan-result ${color}`;box.innerHTML=`<strong>${e(title)}</strong><small>${e(detail)}</small>`;}
// A full-screen colour flash, so gate staff can see the result while watching the queue. Tap to dismiss.
// Green clears quickly so the queue keeps moving; red stays up long enough to stop the guest.
// SAME_CARD_MS: how long a card the camera has just checked must be out of view before it is checked again.
const GREEN_FLASH_MS=450,TYPED_FLASH_MS=1800,RED_FLASH_MS=2500,SAME_CARD_MS=8000;
// "(2 min ago)" after a duplicate's first time, so gate staff can tell a guest back for seconds from a card read twice.
function sinceText(first,now){
  const seconds=Math.round(((now?new Date(now):new Date())-new Date(first))/1000);
  if(!(seconds>=0)||seconds>=3600)return '';
  return seconds<60?` (${seconds} s ago)`:` (${Math.floor(seconds/60)} min ago)`;
}
// typed: the result of a number typed in the box. Its green screen stays longer, because it appears while the phone's
// keyboard is closing; a camera scan keeps the short flash so the queue keeps moving.
function flash(green,title,detail,typed=false){
  const box=$('#flash');if(!box)return;
  box.className=`flash ${green?'green':'red'}`;$('strong',box).textContent=title;$('span',box).textContent=detail;box.hidden=false;
  clearTimeout(flash.timer);flash.timer=setTimeout(()=>{box.hidden=true;},green?(typed?TYPED_FLASH_MS:GREEN_FLASH_MS):RED_FLASH_MS);
}
// One audio context, unlocked by the first tap: phones block sound until the page has been touched.
let audio=null;
function unlockAudio(){try{audio??=new(window.AudioContext||window.webkitAudioContext)();if(audio.state==='suspended')audio.resume();}catch{}}
function tone(frequency,start,length,type,volume){const osc=audio.createOscillator(),gain=audio.createGain();osc.type=type;osc.frequency.value=frequency;gain.gain.setValueAtTime(volume,start);gain.gain.setValueAtTime(volume,start+length*.8);gain.gain.linearRampToValueAtTime(0,start+length);osc.connect(gain);gain.connect(audio.destination);osc.start(start);osc.stop(start+length);}
// Green: two short high beeps. Red: a long low buzzer; a duplicate scan buzzes twice.
function beep(green,duplicate=false){
  try{
    unlockAudio();if(!audio)return;const t=audio.currentTime+.02;
    if(green){tone(1800,t,.09,'sine',.6);tone(2400,t+.12,.12,'sine',.6);}
    else for(const at of duplicate?[0,.4]:[0]){const length=duplicate?.3:.7;tone(150,t+at,length,'sawtooth',.5);tone(155,t+at,length,'square',.35);}
  }catch{}
  if(!green)try{navigator.vibrate?.(duplicate?[150,100,150]:[400]);}catch{}
}
(async()=>{try{role=(await api('/session')).role;}catch{if(location.pathname!=='/scanner')return login();}await route();})();
