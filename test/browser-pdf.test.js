import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync,writeFileSync,mkdirSync } from 'node:fs';
import { JSDOM,VirtualConsole } from 'jsdom';
import { createCanvas } from '@napi-rs/canvas';

test('browser PDF bundle generates the 3 by 2 inch QR label and Safari sticker without Node APIs',async()=>{
 const errors=[],console=new VirtualConsole();console.on('jsdomError',e=>errors.push(e));
 const dom=new JSDOM('<!doctype html><html><body></body></html>',{runScripts:'outside-only',url:'https://mawayid.test',virtualConsole:console});
 try{
 const original=dom.window.document.createElement.bind(dom.window.document);
 dom.window.document.createElement=name=>name==='canvas'?createCanvas(1,1):original(name);
 dom.window.Blob=Blob;
 dom.window.eval(readFileSync('public/vendor/pdf.js','utf8'));
 const sample={token:'A'.repeat(43),tour_id:'26/1234',office:'FH Kuwait',person_no:1,arrival:'2026-10-21',departure:'2026-10-24',printed_at:'2026-10-21T04:00:00Z'};
 const pdf=await dom.window.generateMawaidPdf([sample],{widthMm:76.2,heightMm:50.8});
 const buffer=Buffer.from(await pdf.arrayBuffer());assert.equal(buffer.subarray(0,5).toString(),'%PDF-');assert.ok(buffer.length>1000);assert.deepEqual(errors,[]);
 if(process.env.LABEL_TEST_OUTPUT){mkdirSync(process.env.LABEL_TEST_OUTPUT,{recursive:true});writeFileSync(process.env.LABEL_TEST_OUTPUT+'/browser-label.pdf',buffer);}
 const safari=Buffer.from(await(await dom.window.generateSafariPdf([{office:'Izan Caravan',arrival:'2026-10-21',departure:'2026-10-24',pax:12}],{widthMm:76.2,heightMm:50.8})).arrayBuffer());
 assert.equal(safari.subarray(0,5).toString(),'%PDF-');assert.deepEqual(errors,[]);
 if(process.env.LABEL_TEST_OUTPUT)writeFileSync(process.env.LABEL_TEST_OUTPUT+'/browser-safari.pdf',safari);
 const sticker=Buffer.from(await(await dom.window.generateMealStickerPdf('Breakfast/Lunch',[1,2,400],{widthMm:76.2,heightMm:50.8})).arrayBuffer());
 assert.equal(sticker.subarray(0,5).toString(),'%PDF-');assert.ok(sticker.length>1000);assert.deepEqual(errors,[]);
 const slip=Buffer.from(await(await dom.window.generateArrivalSlipPdf([{route:'Saffan',arrival:'2026-12-30',tour_id:'26/1652',office:'FH Kuwait',pax:5}],{widthMm:76.2,heightMm:50.8})).arrayBuffer());
 assert.equal(slip.subarray(0,5).toString(),'%PDF-');assert.ok(slip.length>1000);assert.deepEqual(errors,[]);
 }finally{dom.window.close();}
});
