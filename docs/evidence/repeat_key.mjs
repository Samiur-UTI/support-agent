// Does the provider pay once when the same key comes twice? Used in docs/postmortem.md.
// Start a separate local copy first, never the live one: PORT=9778 python mock_payments.py   Then: node repeat_key.mjs
const u='http://127.0.0.1:9778', nap=ms=>new Promise(r=>setTimeout(r,ms));
// A refused connection never reached the provider, so it is tried again. Only a timeout counts as "answer lost".
const http=async(p,o)=>{for(;;){try{return await fetch(u+p,o?.())}catch(e){if(e.name==='TimeoutError')throw e;await nap(100)}}};
const ask=async(key,amt,order,ms=20000)=>{for(;;){try{const r=await http('/refund',()=>({method:'POST',headers:key?{'idempotency-key':key}:{},body:JSON.stringify({tenant:'t',order_id:order,amount_bdt:amt}),signal:AbortSignal.timeout(ms)}));if([429,500].includes(r.status))continue;return{s:r.status,id:(await r.json()).refund_id}}catch(e){if(e.name!=='TimeoutError')throw e;return{s:'lost'}}}};
const paid=async o=>(await(await http('/refunds?tenant=t&order_id='+o)).json()).refunds;
const pool=async(n,k,f)=>{const out=[];let i=0;await Promise.all([...Array(k)].map(async()=>{while(i<n){const j=i++;out.push(await f(j))}}));return out};
const run=(pre,keyed)=>pool(40,5,async i=>{const o=pre+i,k=keyed?'refund:t:'+o:null;
  const first=await Promise.all([ask(k,820,o,5000),ask(k,820,o,5000)]); const again=keyed?await ask(k,820,o):null; const p=await paid(o);
  return{lost:first.some(a=>a.s==='lost'),n:p.length,same:!keyed||(again.s===200&&again.id===p[0].refund_id)}});
const [a,b]=await Promise.all([run('A',true),run('B',false)]);
console.log(`same key, two workers at once, then a retry: ${a.length} orders, ${a.filter(x=>x.lost).length} lost an answer, ${a.filter(x=>x.n!==1).length} paid twice, retry returned the first refund: ${a.filter(x=>x.same).length}`);
console.log(`no key, two workers at once: ${b.length} orders, ${b.filter(x=>x.n>1).length} paid twice`);
await ask('k9',100,'C');console.log('same key, other amount:',(await ask('k9',200,'C')).s);
