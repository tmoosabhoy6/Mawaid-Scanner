import { bindings, defineConfig, triggers } from 'cf/config';
export default defineConfig({
 worker:{
  name:'mawaid-scanner',
  entrypoint:'./cloudflare/worker.js',
  compatibilityDate:'2026-10-20',
  workersDev:true,
  previewUrls:false,
  assets:{htmlHandling:'none',runWorkerFirst:['/','/api/*','/scanner']},
  env:{DB:bindings.d1({id:'0fa7988c-214c-475e-938f-2fb76e0b5c9c',name:'mawayid-karbala'}),ASSETS:bindings.assets(),ADMIN_PASSWORD:bindings.secret(),SYNC_TOKEN:bindings.secret(),NKERP_LOGIN_ID:bindings.secret(),NKERP_PASSWORD:bindings.secret()},
  // Reads the actual Karbala arrival of every visit from NKERP (src/nkerp.js).
  // Reads the thaal count's meal plan feed (src/meal-plan.js), five minutes after each NKERP read. Keep in step with
  // MEAL_PLAN_CRON in cloudflare/worker.js.
  triggers:[triggers.scheduled({schedule:'*/10 * * * *'}),triggers.scheduled({schedule:'5-59/10 * * * *'})],
  observability:{enabled:true,redactQueryString:true,logs:{enabled:true,headSamplingRate:1},traces:{enabled:true,headSamplingRate:0.01}}
 }
});
