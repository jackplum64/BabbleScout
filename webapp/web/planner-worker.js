importScripts('solver.js','dictionary.js','meta.js','strategy.js','combat.js','decisions.js','turn.js');
const words=readDictionaryIndex();
// A fetch failure can arrive before the first request. Report it to the
// bootstrap or most recent search handler, even on a restarted worker.
words.catch(()=>{});
// A posted task lets edits through between batches, even on plain HTTP
// where shared memory is unavailable. Only one iterator stays live. A 12 ms
// slice keeps the round trips cheap and still answers an edit within a frame.
const resume=new MessageChannel();
let latest,active;
// A slow search stops once it has a complete plan and has run this long, and
// answers with that plan. A late-game board can otherwise keep a core busy for
// minutes, starving the game it is advising. Search deeper gets longer.
const LIMIT_MS=20000,DEEP_LIMIT_MS=90000;
resume.port1.onmessage=({data:request})=>{
  if(active?.request!==request)return;
  try{
    const deadline=performance.now()+12;
    do{
      const step=active.search.next();
      if(step.done){
        const elapsedMs=performance.now()-active.started;
        active=null;
        postMessage({request,result:step.value,elapsedMs});
        return;
      }
    }while(performance.now()<deadline);
    const elapsedMs=performance.now()-active.started;
    if(active.best&&elapsedMs>active.limit){
      const result={...active.best,partial:false};
      active=null;
      postMessage({request,result,elapsedMs,capped:true});
      return;
    }
    resume.port2.postMessage(request);
  }catch(e){
    active=null;
    postMessage({request,error:String(e),stack:String(e?.stack||'').split('\n').slice(0,4).join(' ← ')});
  }
};
onmessage=async({data:{request,input,bootstrap}})=>{
  if(bootstrap){
    try{postMessage({index:(await words).index})}
    catch(e){postMessage({error:String(e)})}
    return;
  }
  latest=request;
  active=null;
  if(!input)return;
  try{
    const dict=await words;
    if(request!==latest)return;
    const started=performance.now();
    const job={request,started,limit:input.deep?DEEP_LIMIT_MS:LIMIT_MS,best:null};
    job.search=searchTurn(dict,input,progress=>{
      if(progress?.preview?.plans?.length)job.best=progress.preview;
      postMessage({request,progress,elapsedMs:performance.now()-started});
    });
    active=job;
    resume.port2.postMessage(request);
  }catch(e){if(request===latest)postMessage({request,error:String(e),stack:String(e?.stack||'').split('\n').slice(0,4).join(' ← ')})}
};
