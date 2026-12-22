import assert from 'node:assert/strict';
import test from 'node:test';
import {makeHandler} from '../api/ops-order-details.js';
const env={SUPABASE_URL:'https://unfqtgjqgsmkzmlagdxy.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'test-key',STRIPE_SECRET_KEY:'test-stripe'};
const id='11111111-2222-4333-8999-000000000000';
const invoke=(fn,action,opts={})=>{
 const headers={};return Promise.resolve(fn({method:'POST',headers:{'content-type':'application/json',authorization:'Bearer a.b.c',...opts.headers},body:action},{setHeader:(k,v)=>headers[k]=v,status:s=>({json:body=>({s,body,headers})})}));
};
test('blocks unsigned and non-member requests before accessing order or Stripe data', async()=>{
 let calls=0; const fn=makeHandler({env,client:()=>{calls++;},fetcher:async()=>new Response('',{status:403})});
 assert.equal((await invoke(fn,{action:'destinations'},{headers:{authorization:undefined}})).s,401);
 assert.equal((await invoke(fn,{action:'destinations'})).s,403);
 assert.equal(calls,0);
});
test('billing uses historical payment address and drops unrelated fields',async()=>{
 const payment={payment_intent:{latest_charge:{billing_details:{address:{line1:'123 Billing Lane',postal_code:'02108',country:'US',phone:'never'}}}},customer_details:{address:{line1:'Not billing'}}};
 const client=()=>({from:()=>({select:fields=>{assert.equal(fields,'stripe_checkout_session_id');return {eq:(field,value)=>{assert.equal(value,id);return {abortSignal:()=>({maybeSingle:async()=>({data:{stripe_checkout_session_id:'cs_test_Example'}})})}}}}})});
 const fn=makeHandler({env,client,fetcher:async()=>Response.json('Member'),StripeClient:class {checkout={sessions:{retrieve:async()=>payment}};}});
 const res=await invoke(fn,{action:'billing',id});
 assert.equal(res.s,200);assert.equal(res.body.billing.line1,'123 Billing Lane');assert.equal(res.body.billing.phone,undefined);assert.match(res.headers['Cache-Control'],/no-store/);
 payment.payment_intent.latest_charge.billing_details.address={postal_code:'02108',country:'US'};
 const partial=await invoke(fn,{action:'billing',id});
 assert.equal(partial.body.billing.line1,null);assert.equal(partial.body.billing.postal_code,'02108');
});
test('aggregates destinations and only selects coarse shipping fields',async()=>{
 const client=()=>({from:()=>({select:fields=>{assert.equal(fields,'shipping_city,shipping_state,shipping_country,shipping_postal_code,fulfillment_status');return {or:()=>({order:()=>({range:()=>({abortSignal:async()=>({data:[
 {shipping_city:'Ann Arbor',shipping_state:'MI',shipping_country:'US',shipping_line1:'never',shipping_postal_code:'48104-1234',fulfillment_status:'shipped'},
 {shipping_city:'ann arbor',shipping_state:'mi',shipping_country:'us',shipping_postal_code:'48104',fulfillment_status:'pending'},
 {shipping_city:'Toronto',shipping_state:'ON',shipping_country:'CA',shipping_postal_code:'M5V 3A8',fulfillment_status:'fulfilled'},
 {shipping_city:'Ann Arbor',shipping_state:'MI',shipping_country:null,fulfillment_status:'shipped'}
 ]})})})})}}})});
 const fn=makeHandler({env,client,fetcher:async()=>Response.json('Member')});
 const res=await invoke(fn,{action:'destinations'});
 assert.deepEqual(res.body,{destinations:[{city:'Ann Arbor',region:'MI',country:'US',postal:'48104',count:2,shippedCount:1},{city:'Toronto',region:'ON',country:'CA',count:1,shippedCount:1}],total:4,absent:1,shippedAbsent:1});
});
