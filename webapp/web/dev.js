// Dev session recorder for collecting real test data. It does nothing unless
// the server runs with --dev (including the ?dev URL). Data goes only to the
// local server, which writes devlogs/<session>/. It wraps app functions after
// load and never changes their results.
(()=>{
  // Active with ?dev, or whenever the server answers the dev status probe.
  // Events wait in a queue until the probe settles.
  let enabled=null,seq=0,count=0,badge=null,lastRead=null,typedTimer=0,lastRules='',lastFrame=null,lastFrameAt=-1e9;
  let lastInputKey='',inputId=0,lastGrid=null,lastMods=null,lastOffered=null,lastReview=null,lastWave=null;
  const queue=[];
  fetch('/__dev/status',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(r=>r.ok).catch(()=>false).then(ok=>{
    enabled=ok;
    if(!enabled){queue.length=0;badge?.remove();badge=null;return}
    if(document.body&&!badge)addBadge();
    for(const send of queue.splice(0))send();
    show();
  });
  const started=performance.now();
  const round=n=>Math.round(n*1000)/1000;
  const clip=(s,n=800)=>String(s).slice(0,n);
  function post(path,body,type){
    if(enabled===null)return new Promise(resolve=>queue.push(()=>post(path,body,type).then(resolve)));
    if(!enabled)return Promise.resolve(null);
    return fetch(path,{method:'POST',headers:{'Content-Type':type},body}).then(r=>{
      if(r.status===404||r.status===501){enabled=false;show('Dev logging is off. Start the server with --dev.');return null}
      return r.ok?r.json():null;
    }).catch(()=>null);
  }
  function log(type,data={}){
    count++;show();
    return post('/__dev/event',JSON.stringify({type,seq:++seq,ms:Math.round(performance.now()-started),...data}),'application/json');
  }
  // Frames are throttled except when forced (photos, flags and corrections).
  async function saveFrame(reason,force=false){
    // The photo canvas exists from the start, so require a loaded shot.
    const canvas=typeof live!=='undefined'&&live?(live.frames?live.canvas:null):
      typeof rawImage!=='undefined'&&typeof shot!=='undefined'&&shot>0&&rawImage.width>1?rawImage:null;
    if(!canvas||canvas.privateCapture)return null;
    const now=performance.now();
    if(!force&&now-lastFrameAt<15000)return lastFrame;
    lastFrameAt=now;
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    const reply=blob&&await post('/__dev/frame',blob,'image/png');
    if(reply?.name){
      lastFrame=reply.name;
      log('frame',{name:reply.name,reason,width:canvas.width,height:canvas.height,source:canvas===rawImage?'photo':'live'});
    }
    return lastFrame;
  }
  // Compares what the player built with the plans on screen. A play is
  // "followed" when every new piece is in one plan, "partial" when some are,
  // and "override" when none are. The solver's first plan is kept in full.
  function compare(played){
    const key=step=>step.replace(/~.*$/,'');
    const out={played,verdict:'unplanned'};
    if(!lastOffered)return out;
    const offered=lastOffered.offered,top=offered[0];
    const scored=offered.map((p,i)=>{
      const keys=new Set(p.steps.map(key));
      return {i,profile:p.profile,matched:played.filter(k=>keys.has(k)).length};
    }).sort((a,b)=>b.matched-a.matched||a.i-b.i);
    const best=scored[0],inAny=new Set(offered.flatMap(p=>p.steps.map(key)));
    out.verdict=!best.matched?'override':best.matched===played.length?'followed':'partial';
    out.closest={plan:best.i,profile:best.profile,matched:best.matched,score:offered[best.i].score,combat:offered[best.i].combat};
    out.unplanned=played.filter(k=>!inAny.has(k));
    out.skipped=top.steps.filter(s=>!played.includes(key(s)));
    out.wanted={profile:top.profile,score:top.score,steps:top.steps,combat:top.combat,terms:top.terms,fallback:top.fallback};
    out.planInput=lastOffered.input;
    return out;
  }
  const grid=()=>typeof board!=='undefined'?board.map(r=>r.map(c=>c.length>1?c+' ':c).join('')):[];
  const reads=(flags=[],candidates=[])=>flags.map(i=>({i,top:(candidates[i]||[]).map(c=>c.letter+':'+round(c.p))}));
  const squareReads=obj=>Object.fromEntries(Object.entries(obj||{}).map(([k,v])=>[k,(v||[]).map(c=>c.letter+':'+round(c.p))]));

  addEventListener('error',e=>log('error',{message:e.target&&e.target!==window?'resource failed: '+(e.target.src||e.target.href):clip(e.message),
    where:e.filename?e.filename.split('/').pop()+':'+e.lineno:''}),true);
  addEventListener('unhandledrejection',e=>log('error',{message:'rejection: '+clip(e.reason?.stack||e.reason)}));
  const consoleError=console.error;
  console.error=(...args)=>{log('error',{message:'console: '+clip(args.map(a=>a?.stack||a).join(' '))});consoleError.apply(console,args)};

  // Planner latency and results, measured at the worker boundary.
  const NativeWorker=window.Worker;
  window.Worker=function(url,options){
    const worker=new NativeWorker(url,options),name=String(url).split('/').pop(),sent=new Map();
    worker.addEventListener('error',e=>log('error',{message:'worker '+name+': '+clip(e.message)}));
    if(name==='planner-worker.js'){
      const send=worker.postMessage.bind(worker);
      worker.postMessage=(message,...rest)=>{
        if(message?.input){
          // The full input, once per distinct position, so a turn can be
          // replayed offline (tools/teaming.cjs) against what was played.
          let key='';
          try{key=JSON.stringify({...message.input,deep:undefined})}catch(e){}
          if(key&&key!==lastInputKey){lastInputKey=key;inputId++;log('plan-input',{id:inputId,data:JSON.parse(key)})}
          sent.set(message.request,{at:performance.now(),deep:!!message.input.deep,input:inputId});
        }
        return send(message,...rest);
      };
      worker.addEventListener('message',({data})=>{
        const ask=data&&sent.get(data.request);
        if(!ask||!data.result&&!data.error)return;
        sent.delete(data.request);
        if(data.error){log('error',{message:'planner: '+clip(data.error)});return}
        const top=data.result.plans?.[0];
        const terms=t=>t&&Object.fromEntries(Object.entries(t).map(([k,v])=>[k,round(v)]));
        const offered=(data.result.plans||[]).map(p=>({profile:p.profile||'',score:round(p.score),fallback:!!p.fallback,
            steps:p.steps.map(s=>s.word+'@'+s.loc+(s.host?'~'+s.host:'')),purchase:p.purchase?.kind||null,prep:p.prep?{from:p.prep.from,to:p.prep.to||null}:null,
            terms:terms(p.field?.terms),equity:round(p.equity||0),
            combat:p.combat&&{kills:p.combat.first.kills,count:p.combat.first.count,lost:p.combat.first.lost,clear:p.combat.first.clear,survival:round(p.combat.survival)}}));
        // The latest complete answer is what the player saw when they built.
        if(offered.length)lastOffered={input:ask.input,deep:ask.deep,offered};
        log('plan',{ms:Math.round(performance.now()-ask.at),deep:ask.deep,evaluated:data.result.evaluated,plans:data.result.plans?.length||0,
          input:ask.input,top:top&&{score:round(top.score),steps:top.steps.map(s=>s.word+'@'+s.loc+(s.host?'~'+s.host:''))},offered});
      });
    }
    return worker;
  };
  window.Worker.prototype=NativeWorker.prototype;

  function wrap(name,after,before){
    const original=window[name];
    if(typeof original!=='function')return;
    window[name]=function(...args){
      let pre;
      try{pre=before?.(...args)}catch(e){}
      const out=original.apply(this,args);
      try{after?.(args,pre,out)}catch(e){consoleError('dev hook '+name,e)}
      return out;
    };
  }
  function hook(){
    wrap('setRack',([value,label,flags=[],candidates=[]],prev)=>{
      if(label==='Photo'||label==='Live'){
        lastRead={rack:value,label};
        log('rack-read',{label,rack:value,uncertain:reads(flags,candidates)});
        saveFrame('rack '+label,label==='Photo');
      }else if(label==='Corrected'){
        const i=[...value].findIndex((c,k)=>c!==prev.rack[k]);
        log('rack-choice',{tile:i,from:prev.rack[i],to:value[i],read:lastRead?.rack,frame:lastFrame});
      }else if(label==='Manual'){
        clearTimeout(typedTimer);
        typedTimer=setTimeout(()=>log('rack-typed',{read:lastRead?.rack??null,typed:value,frame:lastFrame}),1500);
      }
    },()=>({rack:typeof rack!=='undefined'?rack:''}));
    wrap('readLayout',()=>{
      log('board-read',{source:'photo',grid:grid(),uncertain:squareReads(typeof scene!=='undefined'&&scene?.candidates),boardSource});
    });
    wrap('fillEconomy',([hud],pre,changed)=>{
      // Each new wave closes the last one: what the solver predicted for the
      // turn the player made, next to what the game then showed.
      if(hud?.wave&&lastWave&&hud.wave>lastWave)
        log('wave-result',{wave:lastWave,next:hud.wave,hud,verdict:lastReview?.verdict||null,played:lastReview?.played||[],
          predicted:(lastReview?.closest?.matched?lastReview.closest.combat:lastReview?.wanted?.combat)||null,closest:lastReview?.closest||null,grid:grid()});
      if(hud?.wave)lastWave=hud.wave;
      if(!changed)return;
      log('economy-read',{hud});
      if(hud.letterOffers)saveFrame('letter draft',true);
    });
    wrap('commitLive',()=>{
      log('live-commit',{rack,grid:grid(),uncertain:squareReads(scene?.candidates),boardSource});
      // What the player actually built, modded or lost since the last read.
      const cells=board.map(r=>r.slice()),mods=JSON.parse(JSON.stringify(typeof equipped!=='undefined'?equipped:{}));
      if(lastGrid&&lastGrid.length===cells.length&&lastGrid[0].length===cells[0].length){
        const added=[],removed=[],changed=[],modded=[];
        cells.forEach((row,y)=>row.forEach((v,x)=>{
          const was=lastGrid[y][x],at=square(x,y);
          if(v===was)return;
          if(isPiece(v)&&!isPiece(was))added.push(v+'@'+at);
          else if(!isPiece(v)&&isPiece(was))removed.push(was+'@'+at);
          else if(isPiece(v)&&isPiece(was))changed.push(was+'>'+v+'@'+at);
        }));
        for(const at of new Set([...Object.keys(mods),...Object.keys(lastMods||{})])){
          const now=mods[at]||[],then=lastMods?.[at]||[];
          for(const m of now.slice(then.length))modded.push(m+'~'+at);
        }
        if(added.length||removed.length||changed.length||modded.length){
          const review=compare([...added,...changed.map(c=>c.split('>')[1]),...modded.map(m=>m.replace('~','@'))]);
          lastReview=review;
          log('board-change',{wave:typeof $==='function'?$('wave')?.value:null,rack,added,removed,changed,modded,plan:inputId,...review});
        }
      }
      lastGrid=cells;lastMods=mods;
    });
    wrap('confirmInitial',([x,y,letter],pre)=>log('board-choice',{square:square(x,y),from:pre.from,to:letter,candidates:pre.candidates,frame:lastFrame}),
      (x,y)=>({from:board[y][x],candidates:squareReads({k:scene?.candidates?.[square(x,y)]}).k}));
    wrap('storeCell',(args,pre)=>{
      if(!pre)return;
      const [x,y]=pre.at,after=board[y][x];
      if(after!==pre.from||pre.pin)log('board-edit',{square:square(x,y),from:pre.from,to:after,marker:pre.pin||null,wasUncertain:pre.uncertain,frame:lastFrame});
    },(t,pin)=>selectedCell&&{at:selectedCell.slice(),from:board[selectedCell[1]][selectedCell[0]],pin,
      uncertain:!!scene?.uncertain?.[square(selectedCell[0],selectedCell[1])]});
    wrap('applyTurn',([n],pre)=>log('apply-turn',pre),n=>{
      const plan=turnPlans[turnIndex];
      return {steps:n,plan:turnIndex,of:turnPlans.length,score:round(plan?.score??0),rack,
        words:plan?.steps.slice(0,n).map(s=>s.word+'@'+s.loc+(s.host?'~'+s.host:''))};
    });
    wrap('spendWord',([item])=>log('use-word',{word:item.word,role:item.role,square:item.plan?.label||null,rack}));
    wrap('render',(args,start)=>{
      const ms=Math.round(performance.now()-start);
      if(ms>150)log('slow-render',{ms,rack,cells:board.flat().length});
      const rules=JSON.stringify(typeof getRules==='function'?{...getRules(),cells:undefined}:{});
      if(rules!==lastRules){lastRules=rules;log('rules',JSON.parse(rules))}
    },()=>performance.now());
    wrap('stopLive',()=>log('live-stop'));
    // A heartbeat from the live loop: whether it runs, and what it waits on.
    let beat=0;
    wrap('sampleLive',([session])=>{
      if(!session||performance.now()-beat<5000)return;
      beat=performance.now();
      const v=session.video,track=session.stream?.getVideoTracks?.()[0],settings=track?.getSettings?.()||{};
      log('live-loop',{track:track&&{state:track.readyState,muted:track.muted,enabled:track.enabled,
        surface:settings.displaySurface,size:settings.width+'x'+settings.height,fps:settings.frameRate},hidden:!!document.hidden,ready:v?.readyState,size:v?.videoWidth+'x'+v?.videoHeight,
        playing:!!v&&!v.paused,frames:session.frames,source:session.frameSource,retried:session.retried,
        processor:!!session.input?.reader,grabbing:!!session.input?.grabbing,processorError:session.processorError,
        grabError:session.grabError,playError:session.playError,drawError:session.drawError,constraintError:session.constraintError,
        inflight:!!session.inflight,reader:!!session.reader,lock:!!session.lock,ticker:session.timer<0});
    });
    // Record each change of the status line. When live reading stalls, keep
    // a throttled frame so the failure can be replayed with tools/scan.py.
    const status=document.getElementById('message');
    let lastStatus='';
    if(status)new MutationObserver(()=>{
      const text=status.textContent.trim();
      if(!text||text===lastStatus)return;
      lastStatus=text;
      const stalled=/Rack hidden|readable game window/.test(text);
      if(/^(Watching the game window\. No change|Checking changed tiles)/.test(text))return;
      log('status',{text:clip(text,200),hidden:!!document.hidden});
      if(stalled)saveFrame('live stalled: '+clip(text,80));
    }).observe(status,{childList:true,characterData:true,subtree:true});
    document.addEventListener('click',e=>{
      const id=e.target.closest?.('button')?.id;
      if(['undo','capture','retryLive','take','uploadBtn','pauseLive','deeper','resetPrimary','blank','demo'].includes(id))log('click',{id});
    },true);
    document.addEventListener('change',e=>{
      if(!/^relicOffer\d$/.test(e.target.id))return;
      setTimeout(()=>log('relic-draft',{offers:[1,2,3].map(i=>document.getElementById('relicOffer'+i)?.value||''),
        ranking:clip(document.getElementById('relicBody')?.innerText||'',1500)}),1200);
    },true);
  }

  // A small badge shows logging is active and lets the player flag a moment.
  function show(text){
    if(!badge)return;
    badge.querySelector('span').textContent=text||(enabled?'Dev log · '+count+' events':'Dev log off');
  }
  function addBadge(){
    badge=document.createElement('div');
    badge.setAttribute('role','status');
    badge.className='dev-log';
    badge.innerHTML='<span></span><button type="button">Flag</button>';
    badge.querySelector('button').onclick=async()=>{
      const note=prompt('What looks wrong or surprising? It goes in the dev log with this screen.');
      if(note===null)return;
      const frame=await saveFrame('flag',true);
      const top=typeof turnPlans!=='undefined'&&turnPlans[turnIndex];
      log('flag',{note:clip(note,2000),frame,rack,grid:grid(),uncertain:squareReads(scene?.candidates),
        plan:top&&{score:round(top.score),steps:top.steps.map(s=>s.word+'@'+s.loc)},
        classes:clip(document.getElementById('classBody')?.innerText||'',1200),turn:clip(document.getElementById('turnBody')?.innerText||'',1200)});
    };
    document.body.append(badge);
    show();
  }
  document.addEventListener('DOMContentLoaded',()=>{
    hook();if(enabled&&!badge)addBadge();
    log('session',{ua:navigator.userAgent,viewport:innerWidth+'x'+innerHeight,dpr:devicePixelRatio});
  });
})();
