import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
const homepage=await readFile(new URL('./index.html',import.meta.url));
const config=()=>({payment:Boolean(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_CONSULTATION_PRICE_ID),calendar:Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REFRESH_TOKEN),storage:false});
const headers={'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'self' https://sites.google.com https://*.googleusercontent.com"};
function json(res,status,data){res.writeHead(status,{...headers,'Content-Type':'application/json'}).end(JSON.stringify(data));}
async function stripe(path,params){const r=await fetch('https://api.stripe.com/v1/'+path,{method:params?'POST':'GET',headers:{Authorization:'Bearer '+process.env.STRIPE_SECRET_KEY,...(params?{'Content-Type':'application/x-www-form-urlencoded'}:{})},body:params?new URLSearchParams(params):undefined,signal:AbortSignal.timeout(10000)});if(!r.ok)throw Error('Payment provider unavailable');return r.json();}
const origin='https://pals-virtual-office.onrender.com';
createServer(async(req,res)=>{try{const url=new URL(req.url,origin);const p=url.pathname;
if(req.method==='GET'&&p==='/api/status')return json(res,200,{...config(),booking:false,mode:'manual booking until integrations verified'});
if(req.method==='GET'&&p==='/healthz')return json(res,200,{ok:true});
if(req.method==='POST'&&p==='/api/checkout'){if(req.headers.origin!==origin)return json(res,403,{error:'Invalid origin'});if(!config().payment)return json(res,503,{error:'Automated checkout not configured'});const price=await stripe('prices/'+encodeURIComponent(process.env.STRIPE_CONSULTATION_PRICE_ID));if(price.unit_amount!==2500||price.currency!=='usd'||!price.active||price.type!=='one_time')return json(res,503,{error:'Consultation price configuration invalid'});const session=await stripe('checkout/sessions',{mode:'payment','line_items[0][price]':price.id,'line_items[0][quantity]':'1',success_url:origin+'/?payment=received',cancel_url:origin+'/?payment=cancelled'});return json(res,200,{url:session.url});}
if((req.method==='GET'||req.method==='HEAD')&&p==='/'){res.writeHead(200,{...headers,'Content-Type':'text/html; charset=utf-8'}).end(req.method==='HEAD'?undefined:homepage);return;}
return json(res,404,{error:'Not found'});}catch{return json(res,502,{error:'Service temporarily unavailable'});}}).listen(Number(process.env.PORT||10000),'0.0.0.0');
