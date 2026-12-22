// Sample only the selected window or share. OCR runs in this page's worker.
let live=null,liveShot=-1;
// Chrome slows page timers to once a second while this window is hidden behind
// the game, and to once a minute after five minutes. Worker timers keep their
// pace, so a hidden page schedules its next look through a small ticker. A
// slower page timer stays armed as a fallback, so a lost tick only delays.
const liveTimers=new Map();
let liveTicker=null,liveTimerId=0;
function liveTimeout(fn,ms){
  if(!document.hidden)return setTimeout(fn,ms);
  const id=--liveTimerId;
  const run=()=>{
    const entry=liveTimers.get(id);
    if(!entry)return;
    liveTimers.delete(id);clearTimeout(entry.fallback);entry.fn();
  };
  liveTimers.set(id,{fn,fallback:setTimeout(run,ms+1000)});
  try{
    if(!liveTicker){
      const source='onmessage=({data})=>setTimeout(()=>postMessage(data[0]),data[1])';
      liveTicker=new Worker(URL.createObjectURL(new Blob([source],{type:'text/javascript'})));
      liveTicker.onmessage=({data})=>liveTimers.get(data)?.run();
      liveTicker.onerror=()=>{liveTicker=null};
    }
    liveTimers.get(id).run=run;
    liveTicker.postMessage([id,ms]);
  }catch{liveTicker=null}
  return id;
}
function clearLiveTimeout(id){
  if(id<0){clearTimeout(liveTimers.get(id)?.fallback);liveTimers.delete(id)}
  else clearTimeout(id);
}
// Coming back into view, restart a loop that is waiting on a slow timer.
function wakeLive(){
  const session=live;
  if(document.hidden||!session?.connected||session.paused||session.inflight)return;
  clearLiveTimeout(session.timer);sampleLive(session);
}
// Frame reads and OCR have different lifetimes. A pending read may finish
// after Pause, Stop, or a switch to the video element. Release late frames.
function closeFrameReader(session){
  const input=session.input;
  if(!input)return;
  session.input=null;
  input.frame?.close?.();
  input.reader?.cancel().catch(()=>{});
}
// The optional Mac launcher delivers individual window images in memory.
// Never ask for another one until the last request and decode have finished.
async function readMacFrame(session){
  const input=session.input??={};
  if(input.reading||Date.now()<input.retryAt)return;
  input.reading=true;
  try{
    const jpg=await session.mac.postMessage('frame');
    if(session.input!==input)return;
    const img=new Image();
    img.src='data:image/jpeg;base64,'+jpg;
    await img.decode();
    if(session.input!==input)return;
    input.frame=img;
    // Consume the decoded frame immediately. Keep the normal delay between
    // scans and the fallback poll while a capture is outstanding.
    if(session===live&&!session.paused&&!session.inflight){
      clearLiveTimeout(session.timer);
      sampleLive(session);
    }
  }catch{input.retryAt=Date.now()+600}
  finally{input.reading=false}
}
function readTrack(session){
  if(session.mac){readMacFrame(session);return}
  const track=session.track;
  if(!track||track.readyState!=='live')return;
  const input=session.input??={since:Date.now()};
  const accept=frame=>{
    if(session.input!==input){frame.close();return}
    input.frame?.close();input.frame=frame;
  };
  if(!input.triedProcessor&&typeof MediaStreamTrackProcessor==='function'){
    input.triedProcessor=true;
    try{
      input.reader=new MediaStreamTrackProcessor({track,maxBufferSize:1}).readable.getReader();
    }catch(e){session.processorError=e?.name||'UnknownError'}
  }
  if(input.reader&&!input.reading){
    input.reading=true;
    input.reader.read().then(({value,done})=>{
      if(done)input.reader=null;
      else {input.since=Date.now();accept(value)}
    }).catch(e=>{
      if(session.input===input)session.processorError=e?.name||'UnknownError';
      input.reader=null;
    }).finally(()=>{input.reading=false});
  }
  // A read() can stay pending indefinitely on a live, unmuted track.
  // Allow one independent grab without queuing requests behind a stuck one.
  if(input.reader&&Date.now()-input.since<800)return;
  if(!input.grabbing&&typeof ImageCapture==='function'&&Date.now()>=(input.retryAt||0)){
    input.grabbing=true;
    const failed=e=>{
      if(session.input===input)session.grabError=e?.name||'UnknownError';
      input.retryAt=Date.now()+600;input.grabbing=false;
    };
    try{
      (input.grabber??=new ImageCapture(track)).grabFrame()
        .then(frame=>{input.grabbing=false;accept(frame)},failed);
    }catch(e){failed(e)}
  }
}
function playLive(session){
  if(session.mac)return;
  const {video,stream}=session;
  video.srcObject=stream;
  const attempt=session.playAttempt=(session.playAttempt||0)+1;
  video.play().catch(e=>{
    if(session.playAttempt===attempt)session.playError=e?.name||'UnknownError';
  });
}
function connecting(session){
  session.waitingSince=Date.now();session.retried=false;session.noPicture=false;session.connecting=true;
  $('liveState').textContent='Connecting…';$('retryLive').hidden=true;
  $('pauseLive').textContent='Pause';
  message('Waiting for the first picture from the game…');
}
function waitForPicture(session){
  session.waitingSince??=Date.now();
  const elapsed=Date.now()-session.waitingSince;
  if(elapsed>1600&&!session.retried&&!session.mac){
    // Restart a stalled video sink once. Ask the same share for at most the
    // resolution and frame rate we can actually use. Never change surfaces.
    session.retried=true;
    const {video,track}=session;
    track?.applyConstraints?.({width:{max:2300},frameRate:{max:10}})
      .catch(e=>{session.constraintError=e?.name||'UnknownError'});
    video.srcObject=null;playLive(session);
  }
  if(elapsed>4000&&!session.noPicture){
    session.noPicture=true;
    $('liveState').textContent='No picture';$('retryLive').hidden=false;
    message(session.mac?'The Mac stopped sending pictures. Restore the game window and select it again.':
      'The browser has sent no picture. On Mac, check Screen & System Audio Recording in Privacy & Security, then quit and reopen the browser. Or open Start-Mac-Watch.command in the project folder to use the Mac window picker.');
  }
}
function stopLive(){
  if(!live)return;
  const session=live;live=null;
  clearLiveTimeout(session.timer);clearTimeout(session.deadline);
  session.reader?.terminate();closeFrameReader(session);
  session.mac?.postMessage('stop').catch(()=>{});
  session.stream?.getTracks().forEach(track=>track.stop());
  session.video.srcObject=null;session.video.remove?.();session.canvas.remove?.();
  $('capture').disabled=false;$('liveBar').hidden=true;
  message('Sharing stopped. Your last plan is still here.');
}
function pauseLive(){
  if(typeof gameLink!=='undefined')gameLink.pause();
  if(!live||live.paused)return;
  live.paused=true;live.hudRead=null;live.confirmedWave=0;resetTracking(live);live.confirmed=null;
  clearLiveTimeout(live.timer);clearTimeout(live.deadline);
  live.reader?.terminate();live.reader=null;live.inflight=false;
  closeFrameReader(live);
  live.video.pause?.();
  $('retryLive').hidden=true;
  $('liveState').textContent='Paused';$('pauseLive').textContent='Resume';
  message('Scanning paused. The window is still shared.');
}
function wireLive(){
  const capture=$('capture');
  const mac=window.webkit?.messageHandlers?.babbleWindow;
  if(!mac&&!navigator.mediaDevices?.getDisplayMedia)return;
  capture.hidden=false;
  $('stopLive').onclick=stopLive;
  window.addEventListener('pagehide',stopLive);
  document.addEventListener('visibilitychange',wakeLive);
  $('pauseLive').onclick=()=>{
    if(!live)return;
    if(!live.paused){pauseLive();return}
    finish();live.paused=false;
    connecting(live);playLive(live);sampleLive(live);
  };
  capture.onclick=$('retryLive').onclick=async()=>{
    if(live)stopLive();
    const video=document.createElement('video'),canvas=document.createElement('canvas');
    const session=live={video,canvas,mac,frames:0};
    capture.disabled=true;
    try{
      message('Select the Towers of Babble window to keep it in sync.');
      if(mac){
        const chosen=await mac.postMessage('choose');
        if(live!==session)return;
        if(!chosen){stopLive();return}
        canvas.privateCapture=true;
      }else{
        const stream=await navigator.mediaDevices.getDisplayMedia({
          video:{displaySurface:'window'},audio:false,selfBrowserSurface:'exclude'
        });
        if(live!==session){stream.getTracks().forEach(t=>t.stop());return}
        session.stream=stream;
        const track=session.track=stream.getVideoTracks()[0];
        canvas.privateCapture=track.getSettings?.().displaySurface!=='window';
        track.onended=()=>{if(live===session)stopLive()};
      }
      session.connected=true;
      stopScan();finish();alignMode(false);session.paused=false;
      $('liveBar').hidden=false;connecting(session);
      video.muted=true;video.autoplay=true;video.playsInline=true;
      $('livePreview').replaceChildren(video);
      playLive(session);sampleLive(session);
    }catch(e){
      if(live!==session)return;
      stopLive();
      message(e?.name==='NotAllowedError'?'Sharing cancelled or denied. Choose Watch window to try again.':
        'Window unavailable. Check screen recording permission or paste a screenshot.');
    }
  };
}
// Track one calibrated rack strip and the individual squares on the fitted
// lattice. The hash ignores low colour bits and samples the central footprint.
function liveLock({width,height},matches,layout){
  const rackTiles=matches.filter(m=>!m.builder),h=rackTiles.map(m=>m.h).sort((a,b)=>a-b)[rackTiles.length>>1];
  if(!(h>=8))return null;
  const left=Math.max(0,Math.floor(Math.min(...matches.map(m=>m.x))-4.3*h));
  const right=Math.min(width,Math.ceil(Math.max(...matches.map(m=>m.x))+4.3*h));
  // Reach above the rack for the word builder, where typed letters wait.
  const top=Math.max(0,Math.floor(Math.min(...matches.map(m=>m.y))-8*h));
  const bottom=Math.min(height,Math.ceil(Math.max(...matches.map(m=>m.y))+4.3*h));
  const rack={left,top,width:right-left,height:bottom-top};
  const cells=[];
  let board;
  if(layout){
    const stride=layout.pose.gridStep||1,d=Math.hypot(layout.pose.u,layout.pose.v)*stride;
    const r=Math.ceil(.64*d);
    layout.grid.forEach((row,j)=>row.forEach((value,i)=>{
      if(stride===2&&!isPiece(value))return;
      const [x,y]=position(layout.pose,i,j),left=Math.floor(x)-r,top=Math.floor(y)-r;
      if(left<0||top<0||left+2*r>width||top+2*r>height)return;
      cells.push({i,j,x,y,d,left,top,width:2*r,height:2*r});
    }));
    if(cells.length){
      const left=Math.min(...cells.map(c=>c.left)),top=Math.min(...cells.map(c=>c.top));
      board={left,top,width:Math.max(...cells.map(c=>c.left))-left+2*r,
        height:Math.max(...cells.map(c=>c.top))-top+2*r};
    }
  }
  // Periodically look for buildings outside the lattice, even on a static rack.
  return {width,rack,h,baselines:rackTiles.map(m=>m.y),cells,board,expires:Date.now()+(board?8000:2200)};
}
function regionHash(rgb,width,region,origin,step,inset=0){
  const left=region.left-origin.left+inset,top=region.top-origin.top+inset;
  let hash=2166136261;
  for(let y=0;y<region.height-inset*2;y+=step){
    const offset=(top+y)*width+left;
    for(let x=0;x<region.width-inset*2;x+=step)
      hash=Math.imul(hash^(rgb[offset+x]&0xf0f0f0),16777619);
  }
  return hash;
}
// Read the rack and board once each from canvas. Only transfer changed regions
// to the OCR worker. On the calibration frame, initialize hashes from pixels.
function changedRegions(lock,g,pixels){
  const image=box=>pixels||g.getImageData(box.left,box.top,box.width,box.height);
  const origin=box=>pixels?{left:0,top:0}:box;
  const changes={width:lock.width,cells:[]},rack=image(lock.rack);
  const rgb=img=>new Uint32Array(img.data.buffer,img.data.byteOffset,img.width*img.height);
  const hash=regionHash(rgb(rack),rack.width,lock.rack,origin(lock.rack),Math.max(1,Math.floor(lock.h/14)));
  if(!pixels&&lock.rack.hash!==hash)
    changes.rack={data:rack.data,width:rack.width,height:rack.height,left:lock.rack.left,top:lock.rack.top};
  lock.rack.hash=hash;
  if(!lock.board)return changes;
  const board=image(lock.board),words=rgb(board),base=origin(lock.board);
  for(const c of lock.cells){
    const hash=regionHash(words,board.width,c,base,Math.max(1,Math.floor(c.d/26)),Math.floor(.18*c.d));
    if(!pixels&&c.hash!==hash)changes.cells.push(c);
    c.hash=hash;
  }
  // Copy small crops out of the existing board readback. A large change
  // triggers a full scan, so avoid allocating crops for that case.
  if(changes.cells.length>Math.min(16,Math.max(6,lock.cells.length*.35)))return null;
  changes.cells=changes.cells.map(c=>{
    const {width,height}=c,data=new Uint8ClampedArray(width*height*4);
    let start=((c.top-base.top)*board.width+c.left-base.left)*4;
    for(let y=0;y<height;y++,start+=board.width*4)
      data.set(board.data.subarray(start,start+width*4),y*width*4);
    return {...c,crop:{width,height,data}};
  });
  return changes;
}
function copyLayout(layout){
  return {...layout,grid:layout.grid.map(row=>row.slice()),
    uncertain:{...layout.uncertain},candidates:{...layout.candidates}};
}
// Merge local reads into an immutable observation. If the old geometry no
// longer explains the labels, ask for a fresh full scan before editing the map.
function trackedRead(last,changes,lock){
  const data={...last.data},layout=last.layout&&copyLayout(last.layout);
  if(changes.matches){
    const matches=changes.matches;
    // Accept fewer tiles on the same baseline. A rack abutting the crop
    // could be clipped, so confirm it on the full screen first.
    const {left,width}=lock.rack;
    if(matches.length<2||matches.length>40||matches.some(m=>!m.builder&&(
      Math.abs(m.h-lock.h)>lock.h*.3)||!m.builder&&!lock.baselines.some(y=>Math.abs(m.y-y)<lock.h*.45)||
      left>0&&m.x-left<2*lock.h||left+width<lock.width&&left+width-m.x<2*lock.h))return null;
    data.matches=matches;
  }
  if(!layout||!changes.updates.length)return {data,layout};
  const {pose,grid}=layout;
  // An aura, a hit flash or a passing enemy can hide one label for a moment.
  // Keep that building. Several names vanishing at once means the view moved.
  const named=lock.cells.filter(c=>grid[c.j]?.[c.i]?.length>1).length;
  let hidden=0;
  for(const {i,j,labels,initial} of changes.updates){
    const old=grid[j][i],key=square(i,j);
    const name=locateLabels(pose,credibleNames(labels,dictionary))
      .find(p=>Math.hypot(p.x-i,p.y-j)<.19)?.c.word;
    if(!name&&old.length>1){
      if(++hidden>Math.max(1,named*.25))return null;
      continue;
    }
    // A cropped miss should never delete an existing building. New labels
    // on the outer border need an expanded grid from a fresh calibration.
    if(!name&&!!initial!==isPiece(old))return null;
    if(name&&!isPiece(old)&&(!i||!j||i===grid[0].length-1||j===grid.length-1))return null;
    const value=name||initial?.c||'.';
    grid[j][i]=value;
    if(!name&&initial){
      layout.uncertain[key]=initial.alternatives;
      layout.candidates[key]=initial.candidates;
    }else{
      delete layout.uncertain[key];delete layout.candidates[key];
    }
    data.labels=(data.labels||[]).filter(c=>{
      const [x,y]=coordinates(pose,c.x,c.y);
      const stride=pose.gridStep||1;
      return Math.hypot(x+.42*stride-i,y-.25*stride-j)>.3*stride;
    }).concat(labels);
  }
  layout.seen=credibleNames(data.labels,dictionary);
  return {data,layout};
}
function sameLattice(a,b){
  if(!a||!b)return a===b;
  if(a.grid.length!==b.grid.length||a.grid[0].length!==b.grid[0].length)return false;
  const p=a.pose,q=b.pose,d=Math.hypot(p.u,p.v);
  return Math.hypot(p.ox-q.ox,p.oy-q.oy)<.2*d&&Math.hypot(p.u-q.u,p.v-q.v)<.06*d;
}
// Each rack slot and square votes independently. A flickering square retains
// its confirmed value without blocking the rest of the board or the rack.
function liveMapKey(map){
  return JSON.stringify([map.bounds,map.placements?.join(''),map.objects.map(({kind,c,r})=>[kind,c,r]).sort((a,b)=>a[2]-b[2]||a[1]-b[1]||a[0].localeCompare(b[0]))]);
}
function voteRead(session,observation){
  const {data,layout}=observation,previous=session.last,old=session.confirmed;
  session.last=observation;
  session.pending=false;
  const rack=data.matches;
  const sameSize=old?.matches.length===rack.length;
  const matches=rack.map((m,i)=>{
    if(previous?.data.matches.length===rack.length&&previous.data.matches[i].letter===m.letter)return m;
    session.pending=true;
    return sameSize?old.matches[i]:null;
  });
  if(matches.includes(null))return;
  let accepted=null;
  if(layout&&sameLattice(layout,previous?.layout)){
    const copy=copyLayout(layout),same=sameLattice(layout,old?.layout);
    let complete=true;
    layout.grid.forEach((row,j)=>row.forEach((v,i)=>{
      if(previous.layout.grid[j][i]===v)return;
      session.pending=true;
      if(!same){complete=false;return}
      copy.grid[j][i]=old.layout.grid[j][i];
      const key=square(i,j);
      for(const field of ['uncertain','candidates']){
        const value=old.layout[field]?.[key];
        if(value)copy[field][key]=value;else delete copy[field][key];
      }
    }));
    if(complete)accepted=copy;
  }else if(layout)session.pending=true;
  const letters=matches.map(m=>m.letter).join('');
  const changed=accepted&&(!sameLattice(accepted,old?.layout)||
    accepted.grid.some((row,j)=>row.some((v,i)=>old.layout.grid[j][i]!==v)));
  const map=data.map;
  const mapKey=map&&(!layout||accepted)&&data.mapStable!==false?liveMapKey(map):old?.mapKey;
  if(!changed&&old?.letters===letters&&mapKey===old.mapKey)return;
  session.confirmed={matches,letters,mapKey,layout:accepted||old?.layout};
  return {data:{...data,matches},letters,layout:accepted&&copyLayout(accepted)};
}
function resetTracking(session){
  session.lock=session.last=null;session.pending=false;
}
// Return only a drawable picture. A single grabbed bitmap must never vote
// twice for a rack change while the next grab is still pending.
function drawLive(session){
  const {video,canvas}=session;
  const decoded=video.readyState>=2&&video.videoWidth&&video.videoHeight;
  const frame=session.input?.frame;
  if(frame)session.input.frame=null;
  const source=frame||video;
  if(!frame&&!decoded){readTrack(session);return}
  try{
    const w=frame?(frame.displayWidth||frame.width):video.videoWidth;
    const h=frame?(frame.displayHeight||frame.height):video.videoHeight;
    if(!w||!h)return;
    const scale=Math.min(1,2300/Math.max(w,h));
    const width=Math.round(w*scale),height=Math.round(h*scale);
    if(canvas.width!==width||canvas.height!==height){
      canvas.width=width;canvas.height=height;resetTracking(session);
    }
    const g=canvas.getContext('2d',{willReadFrequently:true});
    g.drawImage(source,0,0,width,height);
    const method=session.mac?'mac':!frame?'video':frame.displayWidth?'processor':'grab';
    if(!frame)closeFrameReader(session);
    if(session.frameSource!==method&&session.connected){
      if(frame)$('livePreview').append(canvas);
      else canvas.remove();
    }
    session.frameSource=method;
    session.frames=(session.frames||0)+1;
    session.waitingSince=null;session.retried=false;
    if(session.noPicture||session.connecting){
      session.noPicture=false;session.connecting=false;
      $('retryLive').hidden=true;$('liveState').textContent='Watching';
      message('Reading the game…');
    }
    return g;
  }catch(e){
    session.drawError=e?.name||'UnknownError';readTrack(session);
  }finally{frame?.close?.()}
}
function sampleLive(session){
  if(session!==live||session.paused)return;
  const {canvas}=session;
  const again=(ms=120)=>{clearLiveTimeout(session.timer);session.timer=liveTimeout(()=>sampleLive(session),ms)};
  const busy=()=>worker||!dictionary||start||aligning||!$('typing').hidden||document.querySelector('dialog[open]')||document.hasFocus?.()&&document.querySelector('input:not([type=checkbox]):focus, textarea:focus');
  if(busy()){again();return}
  const g=drawLive(session);
  if(!g){waitForPicture(session);again();return}
  const {width,height}=canvas;
  const retry=()=>{
    clearTimeout(session.deadline);session.inflight=false;
    session.reader?.terminate();session.reader=null;resetTracking(session);
    message('Waiting for a readable game window. Keeping the last plan.');again(500);
  };
  try{
    const pixels=()=>g.getImageData(0,0,width,height);
    const accept=(observation,frame)=>{
      const voted=voteRead(session,observation);
      if(voted)commitLive(session,voted.data,voted.letters,voted.layout,frame||pixels());
      else if(session.pending)message('Checking changed tiles and squares…');
      else message(session.notice||'Watching the game window. No change detected.');
      if(observation.layout&&session.confirmedWave&&typeof observeLiveBoard==='function'&&
        observeLiveBoard(session,observation.layout,gridOffset)&&!voted)render();
      again();
    };
    let changes,hudOnly=false;
    const lock=session.lock;
    if(lock&&Date.now()<lock.expires){
      changes=changedRegions(lock,g);
      if(changes&&!changes.rack&&!changes.cells.length){
        // A second capture with identical ROI pixels has the same OCR result.
        if(session.pending){accept(session.last);return}
        if(!$('autoEconomy').checked||!session.hudAt||Date.now()-session.hudAt<1500){again();return}
        hudOnly=true;
      }
    }
    const reader=session.reader??=new Worker('worker.js');
    reader.onerror=()=>{if(live===session&&session.reader===reader)retry()};
    reader.onmessage=({data})=>{
      if(live!==session||session.reader!==reader)return;
      session.inflight=false;
      clearTimeout(session.deadline);
      if(busy()){resetTracking(session);again();return}
      try{
        if(data.error){retry();return}
        if(data.hud){
          session.hudAt=Date.now();
          if(!data.hudOnly&&session.draftDetected&&!data.offers)data.hud.letterOffers='';
          const priorOffers=session.hudRead?.letterOffers;
          if(fillEconomy(data.hud,session))render();
          if(data.hudOnly&&priorOffers!==undefined&&session.hudRead)session.hudRead.letterOffers=priorOffers;
          if(data.offers)session.draftDetected=true;
          else if(!data.hudOnly&&session.draftDetected&&!$('letterOffers').value)session.draftDetected=false;
        }
        if(data.offers){resetTracking(session);message('Letter upgrade choices · '+[...data.offers].join(' / '));again(700);return}
        if(data.hudOnly){
          // A HUD-only crop means no tile or square has changed since the
          // last voted frame. Reuse it only after the second wave read.
          if(session.confirmedWave&&typeof observeLiveBoard==='function'&&
            observeLiveBoard(session,session.last?.layout,gridOffset))render();
          again();return;
        }
        if(data.updates){
          const observed=trackedRead(session.last,data,lock);
          // A crop that no longer explains the board needs a full scan. Keep
          // the last observation: an animated building changes its square on
          // every frame, and two full scans must still be able to agree.
          if(!observed){session.lock=null;again(20);return}
          accept(observed);return;
        }
        const key=data.map&&liveMapKey(data.map);
        data.mapStable=!!key&&session.fullMapKey===key;
        session.fullMapKey=key;
        if(!data.matches||data.matches.length<2||data.matches.length>40){
          if(data.mapStable&&key!==session.confirmed?.mapKey){
            const frame=pixels(),layout=detectLayout(data,frame);
            if((layout?.found||boardSource==='Example'||!board.flat().some(isPiece))&&gameMap(data.map,layout)){
              commitLive(session,data,rack,layout,frame,true);
              session.confirmed={...session.confirmed,matches:session.confirmed?.matches||[],letters:rack,mapKey:key,layout};
            }
          }
          resetTracking(session);
          message('Rack hidden or incomplete. Keeping the last plan.');again(500);return;
        }
        const frame=pixels(),layout=detectLayout(data,frame);
        session.lock=liveLock(frame,data.matches,layout);
        if(session.lock)changedRegions(session.lock,g,frame);
        accept({data,layout},frame);
      }catch{retry()}
    };
    session.deadline=setTimeout(retry,30000);session.inflight=true;
    if(hudOnly){
      const crop=(top,h)=>{
        const img=g.getImageData(0,top,Math.ceil(width*.27),h);
        return {data:img.data,width:img.width,height:img.height,top};
      };
      const top=Math.floor(height*.72),header=crop(0,Math.ceil(height*.18)),shop=crop(top,height-top);
      reader.postMessage({hudFrame:{width,height,header,shop}},[header.data.buffer,shop.data.buffer]);
    }else if(changes){
      const buffers=changes.rack?[changes.rack.data.buffer]:[];
      for(const c of changes.cells)buffers.push(c.crop.data.buffer);
      reader.postMessage({changes},buffers);
    }else{
      const raw=pixels();
      reader.postMessage({raw,full:true,correct:false},[raw.data.buffer]);
    }
  }catch{retry()}
}
// Match the same group even after its bounding box gains a row or column.
function gridOffset(oldGrid,newGrid){
  const votes=new Map();
  newGrid.forEach((r,y)=>r.forEach((v,x)=>{
    if(!isPiece(v))return;
    oldGrid.forEach((row,j)=>row.forEach((a,i)=>{
      if(a!==v)return;
      const dx=x-i,dy=y-j,k=dx+','+dy;
      const vote=votes.get(k)||{dx,dy,n:0};vote.n++;votes.set(k,vote);
    }));
  }));
  const [best,second]=[...votes.values()].sort((a,b)=>b.n-a.n);
  return best&&best.n!==second?.n?best:null;
}
function commitLive(session,data,letters,layout,pixels,boardOnly=false){
  remember();finish();
  const enabled=$('bonuses').checked;
  let note='Rack updated. No building group found.',mapped=null;
  let fullMap;
  if(layout?.found&&data.map){
    fullMap=gameMap(data.map,layout);
    if(fullMap)layout={...layout,...fullMap.scene,grid:fullMap.grid};
  }
  // Guessed initials are checked against the map before they reach the board.
  if(layout&&!layout.found&&data.map&&!board.flat().some(v=>v.length>1)&&boardSource!=='Planned'&&boardSource!=='Manual'&&(mapped=gameMap(data.map,layout))){
    shot++;scanInfo=data;
    restoreBoard([mapped.grid,'Scan',enabled,{...mapped.scene,shot},{},mapped.markers,mapped.properties,primarySpent]);
    note='Rack and map updated. Check highlighted guesses.';
  }else if(layout){
    const {grid,pose,seen,uncertain={},candidates={}}=layout;
    const blocked=fullMap?.scene.blocked||classifyMap(pixels,grid,pose,seen,data.matches);
    const mods={},pins={...fullMap?.markers},properties={...fullMap?.properties};
    // A building that appears on an open square while a wave is prepared can
    // move until that wave starts. Only a wave the HUD agrees on counts, so a
    // stale wave field never leaves old buildings movable.
    const hudWave=+session.hudRead?.wave||0;
    const placing=hudWave>0&&String($('wave').value)===String(hudWave)?hudWave:0;
    const appeared=[],vanished=[];
    const rawGrid=grid.map(r=>r.slice());
    const prior=scene?.rawGrid;
    const sameScale=(scene?.pose?.gridStep||1)===(pose.gridStep||1);
    const offset=sameScale&&boardSource!=='Example'&&(gridOffset(prior||board,grid)||gridOffset(board,grid));
    layout.rawGrid=rawGrid;
    if(offset){
      // Keep user-added borders, annotations and confirmed names in world coordinates.
      const left=Math.max(0,-offset.dx),top=Math.max(0,-offset.dy);
      const width=Math.max(grid[0].length+left,board[0].length+offset.dx+left);
      const height=Math.max(grid.length+top,board.length+offset.dy+top);
      const limit=64*(pose.gridStep||1);
      if(width<=limit&&height<=limit){
        const next=Array.from({length:height},()=>Array(width).fill('#'));
        const raw=next.map(r=>r.slice());
        const shift=obj=>Object.fromEntries(Object.entries(obj).map(([k,v])=>{const [x,y]=cell(k);return [square(x+left,y+top),v]}));
        grid.forEach((r,y)=>r.forEach((v,x)=>raw[y+top][x+left]=next[y+top][x+left]=v));
        for(const items of [pins,properties]){
          const shifted=shift(items);
          for(const key of Object.keys(items))delete items[key];
          Object.assign(items,shifted);
        }
        const reasons=shift(blocked);
        let border;
        board.forEach((r,y)=>r.forEach((v,x)=>{
          const i=x+offset.dx,j=y+offset.dy,a=grid[j]?.[i],key=square(x,y),dest=square(i+left,j+top);
          const previous=prior?.[y]?.[x];
          const manualPin=markers[key]&&(!fullMap||scene?.mapMarkers?.[key]!==markers[key]);
          const corrected=previous!==undefined&&a===previous&&boardSource!=='Planned'&&
            (v!==previous||uncertain[square(i,j)]&&!scene.uncertain?.[key]);
          if(a===undefined||corrected||manualPin&&!isPiece(a)||isPiece(v)&&a===v[0]){
            next[j+top][i+left]=v;
            if(corrected||v.length>1){delete uncertain[square(i,j)];delete candidates[square(i,j)]}
          }
          if(a===undefined)raw[j+top][i+left]=previous??v;
          if(a===undefined&&v==='.'){
            // Recheck old vacancies against this frame, including the HUD
            // and terrain. A full map already covers every visible grid tile.
            if(fullMap){
              next[j+top][i+left]='#';reasons[dest]='No placement grid';
            }else{
              border??=Array.from({length:height},()=>Array(width).fill('#'));
              border[j+top][i+left]='.';
            }
          }
          if((manualPin||a===undefined)&&markers[key]&&next[j+top][i+left]==='#')pins[dest]=markers[key];
          const kept=next[j+top][i+left];
          if(equipped[key]&&kept===v)mods[dest]=equipped[key];
          const site=keepProperties(cellProperties[key],kept===v,kept!=='#');
          if(site&&(site.nodeRemaining===undefined||pins[dest]===markers[key]))properties[dest]=site;
          if(placing&&v==='.'&&isPiece(kept)){
            properties[dest]={...properties[dest],placedWave:placing};
            appeared.push({dest,kept,raw:square(i,j)});
          }
          if(placing&&isPiece(v)&&v.length>1&&!isPiece(kept)&&cellProperties[key]?.placedWave===placing)vanished.push({key,word:v});
        }));
        // One of this wave's buildings moved: keep its name, mods and wave.
        for(const a of appeared){
          const same=w=>a.kept.length===1?w[0]===a.kept:w===a.kept;
          const from=vanished.filter(m=>same(m.word));
          if(from.length!==1||appeared.filter(b=>same(from[0].word)&&b.kept===a.kept).length!==1)continue;
          const {key,word}=from[0],[x,y]=cell(a.dest),site={...cellProperties[key]};
          next[y][x]=word;delete uncertain[a.raw];delete candidates[a.raw];
          delete site.bonus;
          if(properties[a.dest]?.bonus)site.bonus=true;
          properties[a.dest]=site;
          if(equipped[key])mods[a.dest]=equipped[key];
        }
        const [ox,oy]=position(pose,-left,-top);
        if(border){
          const extra=classifyMap(pixels,border,{...pose,ox,oy},seen,data.matches);
          for(const key of Object.keys(extra)){
            const [x,y]=cell(key);
            next[y][x]='#';delete properties[key];
          }
          Object.assign(reasons,extra);
        }
        layout.mapMarkers=shift(fullMap?.markers||{});
        layout.rawGrid=raw;layout.grid=next;layout.pose={...pose,ox,oy};layout.uncertain=shift(uncertain);layout.candidates=shift(candidates);layout.blocked=reasons;
      }
    }
    // The map vetoes guessed initials on lakes, mountains and nodes.
    if(data.map&&!fullMap){
      const checked=mapAnnotate(data.map,{grid:layout.grid,pose:layout.pose,uncertain:layout.uncertain||uncertain,candidates:layout.candidates||candidates});
      for(const [k,v] of Object.entries(checked.markers))pins[k]??=v;
      layout.blocked={...(layout.blocked||blocked),...checked.blocked};
    }
    shot++;
    scanInfo=data;
    restoreBoard([layout.grid,'Scan',enabled,{shot,mapMarkers:layout.mapMarkers,rawGrid:layout.rawGrid,pose:layout.pose,uncertain:layout.uncertain||uncertain,candidates:layout.candidates||candidates,blocked:layout.blocked||blocked},mods,pins,properties,primarySpent]);
    note='Rack and board updated. Check highlighted guesses.';
  }else if(data.map&&(boardSource==='Example'||!board.flat().some(isPiece))&&(mapped=gameMap(data.map,null))){
    // No buildings yet, so the map reader supplies the whole board.
    shot++;scanInfo=data;
    restoreBoard([mapped.grid,'Scan',enabled,{...mapped.scene,shot},{},mapped.markers,mapped.properties,primarySpent]);
    note='Rack and map updated. Check enemies, resources and terrain.';
  }else if(boardSource==='Example')restoreBoard([blankGrid('#'),'Unclear',enabled]);
  else note='Rack updated. Board unclear, keeping the previous layout.';
  if(layout||mapped||!scene){
    preview.width=rawImage.width=original.width=pixels.width;
    preview.height=rawImage.height=original.height=pixels.height;
    for(const c of [rawImage,original])c.getContext('2d').putImageData(pixels,0,0);
    rawImage.privateCapture=session.canvas?.privateCapture;
    marks=data.matches;$('frame').hidden=false;
  }
  if(boardOnly)render();else setRack(letters,'Live',data.matches.flatMap((a,i)=>a.uncertain?[i]:[]),data.matches.map(m=>m.candidates));
  // The game overlay draws ghosts only on a board read from this window.
  if(scene?.shot===shot)liveShot=shot;
  session.notice=note;message(note);
}
