// Publish the current advice for the game overlay and carry out what its
// panel asks for. Only text and board coordinates leave this page. Inside the
// Mac Watch app they go straight to the app, which calls apply() for panel
// commands. In a browser they go to the server on this Mac for the separate
// overlay helper. Servers without the overlay routes stop the feed.
const gameOverlayFeed=(()=>{
  let sent='',sentAt=0,stopped=false,busy=false,running=false;
  const text=id=>(document.getElementById(id)?.textContent||'').replace(/\s+/g,' ').trim().slice(0,240);
  const round=(n,places=1)=>Number.isFinite(n)?+n.toFixed(places):0;
  // One plan step as the panel and the ghosts show it.
  function stepInfo(plan,s,done){
    const row=typeof dictionary!=='undefined'&&dictionary?.get?dictionary.get(s.word):null;
    // The plan's final field reports each building after every step and mod.
    const order=plan.field?.orders?.find(o=>o.id===s.id);
    const kind=s.host?'mod':s.type==='H'?'harvester':'tower';
    const role=s.host?'Mod on '+s.host:kind==='harvester'?
      ((row?.[5]||[]).map(statName).join('/')+' harvester').trim():'Tower';
    const notes=[];
    if(s.inventory)notes.push('Inventory · no tiles');
    if(!s.host&&s.properties?.primary)notes.push('PRIMARY');
    if(!s.host&&s.properties?.bonus)notes.push('Bonus square');
    if(s.host&&row?.[3]?.length)notes.push(row[3].map(([k,op,v])=>statName(k)+(op==='mult'?' ×':' +')+fmt(v)).join(', '));
    if(s.added?.length)notes.push('Forms '+s.added.join(' + '));
    if(s.lost?.length)notes.push('Loses '+s.lost.join(' + '));
    return {id:s.id,word:s.word,loc:s.loc,host:s.host||'',kind,role,done,inventory:!!s.inventory,notes,target:order?.target||'',rest:s.rest??'',
      stats:order?{dps:round(order.dps),hp:round(order.hp,0),armor:round(order.armor),reach:round(order.reach,2),
        harvest:round(order.harvest,2),classes:(order.classes||[]).slice(0,4),
        auras:(order.auras||[]).map(a=>({key:a.key,radius:round(a.radius,2)}))}:null};
  }
  // A move, swap or deletion of a building placed this wave, done first.
  function prepInfo(prep){
    if(!prep)return null;
    const width=board[0]?.length||0;
    const id=loc=>{if(!loc)return -1;const [x,y]=cell(loc);return y*width+x};
    return {word:prep.word,from:prep.from,to:prep.to||'',other:prep.other||'',fromId:id(prep.from),toId:id(prep.to),
      text:firstAction({prep})};
  }
  function planInfo(plan,index){
    const checked=turnChecks.get(plan),delta=plan.delta||{},combat=plan.combat?.first;
    return {
      label:plan.profile||(index?'Plan '+(index+1):'Top plan'),
      score:round(+plan.score||0,2),
      gains:[['pts',delta.points],['DPS',delta.dps],['HP',delta.hp],['/s capacity',delta.harvest],['aura',delta.support]]
        .filter(([,n])=>n&&Math.abs(n)>=.005).map(([unit,n])=>signed(n)+' '+unit),
      first:firstAction(plan)||'',
      prep:prepInfo(plan.prep),
      unlocked:(plan.unlocked||[]).slice(0,4),lostClasses:(plan.lostClasses||[]).slice(0,4),
      lines:(plan.added||[]).map(l=>l.label).slice(0,4),
      wave:combat?'Wave '+combat.number+' · '+combat.kills+'/'+combat.count+' defeated'+(combat.lost?' · '+combat.lost+' lost':''):'',
      steps:plan.steps.map((s,i)=>stepInfo(plan,s,!!checked?.has(i)))
    };
  }
  // What the lenses draw: every building on the board after the selected
  // plan, resource nodes, entries and the enemy routes the plan scored.
  // Square ids are row-major on the board grid.
  function lensData(plan){
    const field=plan?.field;
    if(!field?.orders)return null;
    const width=board[0]?.length||0;
    const id=loc=>{if(!loc)return -1;const [x,y]=cell(loc);return y*width+x};
    const word=i=>board[Math.floor(i/width)]?.[i%width]||'';
    const units=field.orders.map(o=>{
      const row=typeof dictionary!=='undefined'&&dictionary?.get?dictionary.get(plan.steps.find(s=>s.id===o.id&&!s.host)?.word||word(o.id)):null;
      return {id:o.id,kind:row?.[1]==='H'||o.harvest>0?'harvester':'tower',dps:round(o.dps||0),reach:round(o.reach||0,2),harvest:round(o.harvest||0,2),
        auras:(o.auras||[]).filter(a=>a.radius>0).map(a=>({key:a.key,radius:round(a.radius,2),strength:round(a.strength||0)})),
        nodes:(o.collections||[]).map(c=>id(c.node)).filter(n=>n>=0)};
    });
    const nodes=[],entries=[];
    const pins=typeof markers!=='undefined'?markers:{},kinds=typeof resources!=='undefined'?resources:['wood','ore','crystal'];
    for(const [key,kind] of Object.entries(pins)){
      const at=id(key);
      if(at<0)continue;
      if(kind==='enemy')entries.push(at);else if(kinds.includes(kind))nodes.push({id:at,kind});
    }
    const open=board.map(row=>row.map(c=>c==='.'?'1':'0').join('')).join('');
    const routes=(field.paths||[]).map(p=>p.via||[p.from,p.to]).filter(v=>v.length>1);
    return {units,nodes,entries,open,routes};
  }
  // Single plays: the top picks per role under the current Starts with filter.
  // Letters lists the starts the rack can make; a blank tile allows any.
  const PER_ROLE=5;
  // Every line of a play's hover card. A building lists its whole stat block as
  // placed; a mod has no stats of its own, so it lists what the list knows.
  function cardLines(item){
    const s=item.stats;
    if(!s)return [item.headline,item.detail,...(item.extra||[])].filter(Boolean).map(String);
    const n=(value,places=1)=>String(round(value,places)),lines=[];
    if(s.shots)lines.push('DPS '+n(s.dps)+' ('+n(s.damage)+' damage × '+n(s.shots,2)+' hits/s)');
    lines.push('HP '+n(s.hp,0)+' · Armor '+n(s.armor));
    lines.push('Range '+n(s.reach,2));
    if(s.harvest)lines.push('Harvest '+n(s.harvest,2)+'/s ('+n(s.amount,2)+' every '+n(s.interval,2)+' s)');
    for(const a of s.auras||[])lines.push(statName(a.key)+' '+n(a.strength,2)+' · radius '+n(a.radius,2));
    for(const [key,value] of s.specials||[])if(!key.endsWith('_aura'))lines.push(statName(key)+' '+n(value,2));
    if(s.classes?.length)lines.push('Classes: '+s.classes.join(', '));
    return lines.concat(item.notes||[]);
  }
  function singlesInfo(){
    if(typeof singleView==='undefined'||!singleView||typeof roles==='undefined')return null;
    const {groups,count,first,auras}=singleView;
    const tiles=String(rack||'').toUpperCase();
    const starts=new Set(tiles.replace(/[^A-Z]/g,''));
    for(const word of (typeof currentInventory==='function'?currentInventory():[])||[])if(word)starts.add(word[0]);
    const letters=tiles.includes('?')?'ABCDEFGHIJKLMNOPQRSTUVWXYZ':[...starts].sort().join('');
    const play=item=>({word:item.word,headline:String(item.team||item.headline||''),
      detail:String(item.team?item.headline+' from tower':item.detail||''),
      loc:item.plan?.label||'',inventory:!!item.inventory,missing:item.missing||'',
      leaves:item.inventory?'':typeof remaining==='function'?remaining(tiles,item.word)??'':'',
      card:cardLines(item)});
    return {first:first||'',auras:auras||'',count,letters,
      roles:Object.entries(roles).map(([key,[name]])=>({key,name,plays:(groups[key]||[]).slice(0,PER_ROLE).map(play)}))};
  }
  function snapshot(){
    const watching=!!(live?.stream||live?.mac&&live.connected);
    // Board coordinates describe the game window only for a live read.
    const mapped=watching&&!!scene?.pose&&scene.shot===liveShot&&original.width>0;
    const game=typeof gameLink!=='undefined'?gameLink.mapInfo():null;
    const pose=mapped&&scene.pose,goal=document.getElementById('goal'),deeper=document.getElementById('deeper');
    return {
      version:2,
      live:!watching?'off':live.paused?'paused':'watching',
      status:text('message'),
      rack,
      // A search waiting for live reads to settle counts as searching.
      searching:!!turnRunning||!!document.getElementById('turnBody')?.inert,
      info:text('turnInfo'),
      frame:mapped?{width:original.width,height:original.height}:null,
      pose:pose?{u:pose.u,v:pose.v,ox:pose.ox,oy:pose.oy}:null,
      columns:board[0]?.length||0,rows:board.length,stride:boardGridStep||1,
      plans:turnPlans.slice(0,4).map(planInfo),
      lens:mapped?lensData(turnPlans[Math.min(turnIndex,3)]):null,
      selected:Math.min(turnIndex,3),
      goal:goal?{value:goal.value,options:[...goal.options].map(o=>({value:o.value,label:o.textContent.trim()}))}:null,
      canDeepen:!!deeper&&!deeper.disabled,
      advice:[text('nextSpend'),text('draftAdvice'),text('economyAdvice')].filter(Boolean),
      singles:singlesInfo(),
      ...(game?{game}:{})
    };
  }
  // Panel commands reuse the page's own controls, so both stay in step.
  function apply(command){
    const click=selector=>{const b=document.querySelector(selector);if(b&&!b.disabled)b.click()};
    const n=Math.max(0,Math.floor(+command.index||0));
    if(command.type==='plan')click('#turnBody [data-turn="'+n+'"]');
    else if(command.type==='check')click('#turnBody [data-step="'+n+'"]');
    else if(command.type==='deeper')click('#deeper');
    else if(command.type==='pause')click('#pauseLive');
    else if(command.type==='initial'){
      // Starts with, from the in-game Single plays panel. Empty means any.
      const box=document.getElementById('initial'),value=String(command.value||'').toUpperCase().replace(/[^A-Z]/g,'').slice(0,4);
      if(box&&box.value!==value){box.value=value;if(typeof render==='function')render()}
    }
    else if(command.type==='auras'){
      // The Support filter from the in-game panel. Empty means all auras.
      const box=document.getElementById('auras'),value=['offense','defense'].includes(command.value)?command.value:'';
      if(box&&box.value!==value){box.value=value;if(typeof render==='function')render()}
    }
    else if(command.type==='goal'){
      const goal=document.getElementById('goal');
      if(goal&&goal.value!==command.value&&[...goal.options].some(o=>o.value===command.value)){
        goal.value=command.value;goal.onchange?.();
      }
    }
  }
  async function publish(){
    const game=typeof gameLink!=='undefined'?gameLink:null;
    // The first look for the game mod comes before any overlay request.
    if(busy||game?.pending||stopped&&!game?.linked)return;
    // A linked level can arrive before the dictionary worker is ready.
    // An idle empty snapshot here would erase the mod's last good advice.
    if(game?.linked&&(typeof dictionary==='undefined'||!dictionary))return;
    busy=true;
    try{
      let body=null;
      try{body=JSON.stringify(snapshot())}catch{}
      // Unchanged advice is resent every two seconds so the overlay can tell
      // a closed tab from a quiet one.
      if(game?.linked){
        // The game mod draws the ghosts. Its panel commands come back here.
        if(body&&game.mapInfo()&&(body!==sent||Date.now()-sentAt>=2000)&&await game.advice(body)){sent=body;sentAt=Date.now()}
        for(const command of await game.commands())apply(command);
        return;
      }
      const app=typeof window!=='undefined'?window.webkit?.messageHandlers?.babbleOverlay:null;
      if(app){
        if(body&&(body!==sent||Date.now()-sentAt>=2000)){app.postMessage(body);sent=body;sentAt=Date.now()}
        return;
      }
      if(body&&(body!==sent||Date.now()-sentAt>=2000)){
        const reply=await fetch('__overlay/state',{method:'POST',body,cache:'no-store',
          headers:{'Content-Type':'application/json'}});
        if(reply.status===404||reply.status===501){stopped=true;return}
        if(reply.ok){sent=body;sentAt=Date.now()}
      }
      const reply=await fetch('__overlay/commands',{cache:'no-store'});
      if(reply.ok)for(const command of (await reply.json()).commands||[])apply(command);
    }catch{}finally{busy=false}
  }
  // The live ticker keeps this pace while the game covers the tab.
  function loop(){
    publish();
    (typeof liveTimeout==='function'?liveTimeout:setTimeout)(loop,250);
  }
  function start(){if(!running){running=true;loop()}}
  return {start,snapshot,publish,apply};
})();
if(typeof window!=='undefined'&&typeof location!=='undefined'&&location.protocol.startsWith('http'))
  window.addEventListener('load',()=>gameOverlayFeed.start());
