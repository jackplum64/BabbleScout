// Game link: reads the exact game state from the BabbleRack game mod instead of
// the screen. mapState() turns the mod's JSON (mod/PROTOCOL.md) into the board,
// rack, economy and run settings this page already understands. The rest long-
// polls the mod, applies each new state like a scan commit, and carries advice
// and panel commands. Only loopback addresses are used, so nothing leaves this Mac.
const gameLink=(()=>{
  const FALLBACK='http://127.0.0.1:8766/',LIMIT=128,MARGIN=12;
  // The game's BuffKey names equal the page's stat keys except these two.
  const ALIAS={hp:'toughness',harvest_reduce:'harvest_speed'};
  const FALLBACK_COSTS={rack:[50,100,200,400,540,729],harvest:[50,150,300,600,1200,2400],letters:[8,16,32,64,86,117],reroll:[0,1,2,4,8,16]};
  const TIERS=['silver','gold','diamond'],NODES=['wood','ore','crystal'];
  const statKey=k=>ALIAS[k]||String(k||'');
  const upper=s=>String(s??'').toUpperCase().replace(/[^A-Z]/g,'');
  const whole=(v,low,high)=>{const n=Math.floor(+v);return Number.isFinite(n)?Math.max(low,Math.min(high,n)):low};
  const point=a=>Array.isArray(a)?[Math.floor(+a[0]),Math.floor(+a[1])]:a&&typeof a==='object'?[Math.floor(+a.x),Math.floor(+a.y)]:[NaN,NaN];
  // Letter buffs add up per stat. Round away float noise from the game's sums.
  function totals(letters){
    const out={};
    for(const e of Array.isArray(letters)?letters:[]){
      const key=statKey(e?.stat),value=+e?.value;
      if(key&&Number.isFinite(value))out[key]=Math.round(((out[key]||0)+value)*1e4)/1e4;
    }
    return out;
  }
  // Pick the dots to keep when the game map is larger than the page allows.
  function crop(values,size){
    let low=values.length?Math.max(0,Math.min(...values)-MARGIN):0,high=values.length?Math.min(size-1,Math.max(...values)+MARGIN):size-1;
    if(high-low+1>LIMIT){
      const mid=values.length?(low+high)>>1:(size-1)>>1;
      low=Math.max(0,Math.min(size-LIMIT,mid-LIMIT/2));high=Math.min(size-1,low+LIMIT-1);
    }
    return [low,high];
  }
  // Anchor (game, y up) to a square (page, y down) and back, for one mapping.
  function toSquare(anchor,map){
    const [ax,ay]=point(anchor),x=ax-map.x0,y=map.yTop-ay;
    return Number.isFinite(x)&&Number.isFinite(y)&&x>=0&&y>=0?square(x,y):null;
  }
  function toAnchor(key,map){
    const [x,y]=cell(key);
    return Number.isFinite(x)&&Number.isFinite(y)&&y>=0?{x:map.x0+x,y:map.yTop-y}:null;
  }
  const levelKey=state=>[state.seed??'',state.seedNumber??'',Math.floor(+state.grid.cols)+'x'+Math.floor(+state.grid.rows)].join('|');
  // Keep one unoccupied half-tile map. A new snapshot has new arrays even
  // when the rows match. Compare the strings, including changed node cells.
  let ground=null;
  function terrainFor(terrain,rows,{key,x0,yTop},width,height){
    if(ground&&ground.key===key&&ground.x0===x0&&ground.yTop===yTop&&ground.width===width&&ground.height===height&&
      ground.terrain.length===terrain.length&&terrain.every((line,i)=>line===ground.terrain[i]))return ground;
    const tile=(cx,cy)=>terrain[rows-1-cy]?.[cx]||'.';
    const reasons={};
    const grid=Array.from({length:height},(_,y)=>Array.from({length:width},(_,x)=>{
      const ax=x0+x,ay=yTop-y;
      const seen=tile(ax,ay)+tile(ax+1,ay)+tile(ax,ay+1)+tile(ax+1,ay+1);
      const why=seen.includes('n')?'Resource':seen.includes('~')?'Water':seen.includes('^')?'Mountain':seen.includes('x')?'Unbuildable':seen.includes('w')?'Shallow water':'';
      if(!why)return '.';
      reasons[square(x,y)]=why;return '#';
    }));
    return ground={key,x0,yTop,width,height,terrain:terrain.slice(),grid,reasons};
  }
  function mapState(state,opt={}){
    if(!state||!state.inLevel||!state.grid)return null;
    const cols=Math.floor(+state.grid.cols),rows=Math.floor(+state.grid.rows);
    if(!(cols>=2&&rows>=2))return null;
    const known=typeof runUI!=='undefined'?runUI:{};
    const relicList=opt.relics||known.RELICS,talentList=opt.talents||known.TALENTS,statList=opt.stats||known.STATS;
    const harvestStats=opt.harvest||known.HARVEST||['harvest_speed','harvest_amount','harvest_range','multi_harvest'];
    const costs=opt.costs||(typeof economyCosts!=='undefined'?economyCosts:FALLBACK_COSTS);
    const list=a=>Array.isArray(a)?a:[];
    const terrain=list(state.terrain);
    const nodes=list(state.nodes),buildings=list(state.buildings),pads=list(state.pads),spawns=list(state.spawns);
    const spawnDot=s=>{const [cx,cy]=point(s?.cell);return [Math.max(0,Math.min(cols-2,cx)),Math.max(0,Math.min(rows-2,cy))]};
    let width=cols-1,height=rows-1,x0=0,yTop=rows-2;
    if(width>LIMIT||height>LIMIT){
      const seen=[...nodes,...buildings,...pads].map(o=>point(o?.anchor)).concat(spawns.map(spawnDot)).filter(p=>p.every(Number.isFinite));
      const [left,right]=crop(seen.map(p=>p[0]),width),[bottom,top]=crop(seen.map(p=>p[1]),height);
      x0=left;width=right-left+1;yTop=top;height=top-bottom+1;
    }
    const map={key:levelKey(state),x0,yTop};
    const base=terrainFor(terrain,rows,map,width,height);
    // The editor and undo history own these copies. Neither can change ground.
    const grid=base.grid.map(row=>row.slice()),reasons={...base.reasons};
    const markers={},properties={},equipped={};
    const dot=anchor=>{
      const [ax,ay]=point(anchor),x=ax-x0,y=yTop-ay;
      return x>=0&&y>=0&&x<width&&y<height?{x,y,key:square(x,y)}:null;
    };
    const wave=Math.max(1,Math.floor(+state.wave)||1);
    for(const n of nodes){
      const d=dot(n?.anchor);
      if(!d)continue;
      grid[d.y][d.x]='#';reasons[d.key]='Resource';
      if(NODES.includes(n.type)&&!n.mined){
        markers[d.key]=n.type;
        const amount=+n.amount;
        if(Number.isFinite(amount)&&amount>=0)properties[d.key]={nodeRemaining:amount};
      }
    }
    let count=0;
    const padded=new Set();
    for(const p of pads){
      const d=dot(p?.anchor);
      if(d)padded.add(d.key);
    }
    for(const b of buildings){
      const d=dot(b?.anchor),word=upper(b?.word);
      if(!d||!word)continue;
      const civilian=!!b.civilian,site={};
      grid[d.y][d.x]=civilian?word[0]:word;
      delete reasons[d.key];delete markers[d.key];
      count++;
      const mods=list(b.mods).map(upper).filter(Boolean);
      if(!civilian&&mods.length)equipped[d.key]=mods;
      if(civilian)site.civilian=true;
      if(b.primary)site.primary=true;
      const maxHp=+b.maxHp,hp=+b.hp;
      if(!civilian&&maxHp>0&&hp<maxHp)site.hpPercent=Math.max(0,Math.min(99,Math.round(hp/maxHp*100)));
      if(b.movable&&!b.locked)site.placedWave=wave;
      if(!civilian){
        const buffs=totals(b.letters);
        if(Object.keys(buffs).length)site.buffs=buffs;
        const modBuffs=list(b.modLetters).map(m=>({word:upper(m?.word),stats:totals(m?.letters)})).filter(m=>m.word&&Object.keys(m.stats).length);
        if(modBuffs.length)site.modBuffs=modBuffs;
      }
      if(b.pad&&!padded.has(d.key)){site.bonus=true;site.padStat=statKey(b.pad)}
      if(Object.keys(site).length)properties[d.key]=site;
    }
    for(const s of spawns){
      const [ax,ay]=spawnDot(s),x=ax-x0,y=yTop-ay;
      if(!(x>=0&&y>=0&&x<width&&y<height))continue;
      const key=square(x,y);
      if(isPiece(grid[y][x])||markers[key])continue;
      grid[y][x]='#';markers[key]='enemy';
    }
    for(const p of pads){
      const d=dot(p?.anchor);
      if(d)properties[d.key]={...properties[d.key],bonus:true,...(p.stat?{padStat:statKey(p.stat)}:{})};
    }
    const rack=['tiles','staged'].map(k=>String(state.rack?.[k]??'').toUpperCase().replace(/[^A-Z]/g,'?')).join('');
    const shop=state.shop||{},stock=state.stock||{};
    const level=(prices,price,fallback)=>{const i=list(prices).indexOf(+price);return whole(i>=0?i:fallback,0,6)};
    const draft=state.letterDraft?.open?list(state.letterDraft.cards):[];
    const cards=draft.map(c=>{
      const stat=statKey(c?.stat),letter=upper(c?.letter).slice(0,1),value=+c?.value;
      if(!letter||!stat||!(value>0)||statList&&!statList.includes(stat))return null;
      const tier=harvestStats.includes(stat)?'gold':TIERS.includes(String(c.tier).toLowerCase())?String(c.tier).toLowerCase():'silver';
      return {letter,tier,stat,value};
    }).filter(Boolean).slice(0,3);
    const economy={
      wave,
      ...(+state.waveTotal>0?{waveTotal:Math.floor(+state.waveTotal)}:{}),
      stockwood:Math.max(0,Math.round(+stock.wood)||0),stockore:Math.max(0,Math.round(+stock.ore)||0),stockcrystal:Math.max(0,Math.round(+stock.crystal)||0),
      rackLevel:level(costs.rack,shop.nextWood,shop.rackUpgrades),
      harvestLevel:whole(shop.harvestUpgrades,0,6),
      letterLevel:level(costs.letters,shop.nextCrystal,shop.crystalDrafts),
      rerollLevel:Math.max(0,list(costs.reroll).indexOf(+state.rack?.rerollCost)),
      letterOffers:cards.map(c=>c.letter).join(''),
      letterCards:cards.length?JSON.stringify(cards):''
    };
    const known1=(names,allowed)=>[...new Set(list(names).map(upper).filter(n=>n&&(!allowed||allowed.includes(n))))];
    const upgrades={};
    for(const [letter,u] of Object.entries(state.letterUpgrades||{})){
      const key=upper(letter),stat=statKey(u?.stat),value=+u?.value;
      if(key.length!==1||!(value>0&&value<=1e4)||statList&&!statList.includes(stat))continue;
      upgrades[key]={tier:harvestStats.includes(stat)?'gold':TIERS.includes(String(u.tier).toLowerCase())?String(u.tier).toLowerCase():'silver',stat,value};
    }
    return {
      grid,width,height,map,markers,properties,equipped,reasons,rack,economy,buildings:count,
      rules:{relics:known1(state.relics,relicList),talents:known1(state.talents,talentList),buildingLimit:whole(state.buildLimit,0,999),upgrades},
      inventory:list(state.inventory).map(upper).filter(Boolean),
      faction:state.faction==='math'?'math':state.faction==='chess'?'chess':'standard',
      relicOffer:known1(state.relicOffer,relicList).slice(0,3),
      primarySpent:!!state.primaryUsed
    };
  }

  // Transport and page wiring. Nothing below runs without a browser.
  const doc=typeof document!=='undefined'?document:null;
  const byId=id=>doc?.getElementById(id);
  const explicit=(()=>{
    try{const v=new URLSearchParams(location.search).get('gameLink');return v?v.endsWith('/')?v:v+'/':''}catch{return ''}
  })();
  let base='',relayMissing=false,mode='idle',paused=false,pausedAt=0,version=null,last=null,mapped=null,applied='',errors=0;
  let run=0,controller=null,probeTimer=0,linking=null,offered=false,commandsAt=0,notice='',title0='',text0='';
  const sleep=ms=>new Promise(done=>setTimeout(done,ms));
  const say=text=>{const m=byId('message');if(m)m.textContent=text};

  function describe(){
    if(mode!=='linked')return '';
    const state=last?.state,status=last?.status||{};
    const head=paused?'Paused':'Linked';
    if(errors>1)return head+' · waiting for the game…';
    if(!state)return notice||'Linking…';
    if(!state.inLevel)return head+' · In the menu';
    const wave=status.wave||state.wave,parts=[head];
    if(wave)parts.push('wave '+wave);
    if(status.phase)parts.push(status.phase);
    const n=state.buildings?.length||0;
    parts.push(n+(n===1?' building':' buildings'));
    if(state.won)parts.push('won');else if(state.gameOver)parts.push('game over');
    return parts.join(' · ');
  }
  function paint(){
    if(!doc)return;
    const on=mode==='linked',hero=doc.querySelector('.hero');
    byId('gameBar').hidden=!on;byId('gameBar').classList.toggle('paused',paused);
    byId('gameState').textContent=describe();
    const pause=byId('pauseGame');
    pause.textContent=paused?'Resume':'Pause';
    pause.setAttribute('aria-label',paused?'Resume reading the game':'Pause reading the game');
    hero?.classList.toggle('linked',on);
    const heading=byId('heroTitle'),text=byId('heroText');
    if(heading){
      title0=title0||heading.textContent;text0=text0||text.textContent;
      heading.textContent=on?'Reading the game':title0;
      text.textContent=on?'The mod reads your board, rack and resources directly. Keep this tab open for in-game plans.':text0;
    }
    for(const id of ['capture','take','uploadBtn']){
      const b=byId(id);
      if(!b)continue;
      b.classList.toggle('alt',on);
    }
  }
  async function probe(){
    for(const candidate of explicit?[explicit]:relayMissing?[FALLBACK]:['__game/',FALLBACK]){
      try{
        const reply=await fetch(candidate+'health',{cache:'no-store'});
        if(reply.ok){
          const info=await reply.json();
          if(info?.ok){base=candidate;return true}
        }
        if(candidate==='__game/'){
          // The relay answers 404 on an older server. Any other answer means it exists.
          if(reply.status===404){relayMissing=true;continue}
          if(reply.status!==200)return false;
        }
      }catch{if(candidate==='__game/')continue}
      return false;
    }
    return false;
  }
  function schedule(){
    clearTimeout(probeTimer);
    if(mode==='probing')probeTimer=setTimeout(()=>link(false),5000);
  }
  function link(manual=true){
    if(mode==='linked')return Promise.resolve(true);
    if(linking)return linking;
    clearTimeout(probeTimer);
    mode='probing';
    return linking=(async()=>{
      const ok=await probe();
      linking=null;
      if(mode!=='probing')return false;
      if(!ok){
        if(manual)say('No game found. Start Towers of Babble with the BabbleRack mod, or run the installer in the project folder.');
        schedule();return false;
      }
      // Only one source owns the board, even when the game starts after a scan.
      if(typeof stopLive==='function')stopLive();
      if(typeof stopScan==='function')stopScan();
      if(typeof pendingBoard!=='undefined')pendingBoard=null;
      mode='linked';paused=false;errors=0;version=null;last=null;clearPosition();notice='Linking…';
      say('Linked to the game. The board and rack now come from Towers of Babble.');
      paint();poll(++run);return true;
    })();
  }
  async function poll(id){
    while(mode==='linked'&&id===run){
      const started=Date.now();
      try{
        controller=new AbortController();
        const reply=await fetch(base+'state'+(version===null?'':'?after='+version),{cache:'no-store',signal:controller.signal});
        if(!reply.ok)throw new Error('status '+reply.status);
        const message=await reply.json();
        if(mode!=='linked'||id!==run)return;
        errors=0;receive(message);
      }catch{
        if(mode!=='linked'||id!==run)return;
        errors++;paint();
        await sleep(Math.min(10000,300*2**Math.min(errors,6)));
        continue;
      }
      // A server that answers at once would otherwise spin this loop.
      if(Date.now()-started<150)await sleep(150);
    }
  }
  function receive(message){
    if(!message||typeof message!=='object')return;
    const next=Number(message.version),changed=Number.isFinite(next)&&next!==version;
    last=message;
    if(Number.isFinite(next))version=next;
    if(paused){
      // The game moved on since the user edited: show it again.
      if(changed&&next>pausedAt)resume();else paint();
      return;
    }
    // Long-poll timeouts can refresh status without changing the plan.
    if(!changed&&Number.isFinite(next)){paint();return}
    ingest(message);
  }
  // When the board moves on, the page replans. To keep the plan steady it
  // holds these changes instead of replanning at once:
  //  - combat or an unfinished placement (a word may be off both rack and board);
  //  - a building or mod the shown plan asked for: that step is ticked off
  //    and the rest of the plan stays, until every step is done;
  //  - a change still in motion: a new board waits until it has stood still
  //    for one more prep read. Older mods don't flag unfinished placements.
  // Letters typed into the word builder, node stock and wave timers never
  // replan.
  const SETTLE=300,LEGACY_SETTLE=900;
  let settleTimer=0,settling=null,committed=null,held=null;
  const later=(fn,ms)=>(typeof liveTimeout==='function'?liveTimeout:setTimeout)(fn,ms);
  const stopLater=id=>{if(!id)return;(typeof clearLiveTimeout==='function'?clearLiveTimeout:clearTimeout)(id);clearTimeout(id)};
  function cancelSettle(){
    stopLater(settleTimer);settleTimer=0;settling=null;
  }
  function clearPosition(){
    cancelSettle();
    mapped=null;applied='';committed=null;held=null;ground=null;
  }
  // An inventory or rack shuffle and changes to game object enumeration
  // order leave the same plays available. Keep multiplicity for both bags.
  const ordered=obj=>Object.keys(obj).sort().map(key=>[key,obj[key]]);
  // What the planner sees. Rack letter order and node amounts are left out.
  function planKey(next){
    const properties={};
    for(const [k,v] of Object.entries(next.properties)){
      const {nodeRemaining,...rest}=v;
      if(Object.keys(rest).length)properties[k]=rest;
    }
    return JSON.stringify([next.grid,ordered(next.markers),ordered(properties),ordered(next.equipped),next.reasons,[...next.rack].sort().join(''),next.economy,next.rules,
      next.primarySpent,next.faction,next.inventory.slice().sort(),next.relicOffer,next.map]);
  }
  // Everything but the board, rack and stock: these must hold still for a
  // change to count as plan progress.
  function contextKey(next){
    const {stockwood,stockore,stockcrystal,...economy}=next.economy;
    return JSON.stringify([economy,next.rules,next.faction,next.relicOffer,next.map.key]);
  }
  const placed=state=>new Map((Array.isArray(state?.buildings)?state.buildings:[]).filter(b=>b?.word&&Array.isArray(b.anchor))
    .map(b=>[upper(b.word)+'@'+b.anchor.join(','),b]));
  // The shown plan's step indices that explain every building and mod added
  // since the last committed board, or null if anything else changed.
  function progress(next,state){
    if(!committed||typeof turnPlans==='undefined')return null;
    const plan=turnPlans[typeof turnIndex==='number'?turnIndex:0];
    if(!plan?.steps?.length||contextKey(next)!==committed.context)return null;
    const before=placed(committed.state),after=placed(state),done=new Set();
    const claim=(word,loc,host)=>{
      const i=plan.steps.findIndex((s,n)=>!done.has(n)&&s.word===word&&s.loc===loc&&!!s.host===host);
      if(i<0)return false;
      done.add(i);return true;
    };
    for(const key of before.keys())if(!after.has(key))return null;
    let added=0;
    for(const [key,b] of after){
      const word=upper(b.word),loc=toSquare(b.anchor,committed.map);
      const old=before.get(key);
      if(!old){
        added++;
        if(!loc||!claim(word,loc,false))return null;
      }
      const had=(old?.mods||[]).map(upper);
      for(const mod of (b.mods||[]).map(upper)){
        const i=had.indexOf(mod);
        if(i>=0){had.splice(i,1);continue}
        added++;
        if(!loc||!claim(mod,loc,true))return null;
      }
      if(had.length)return null;
    }
    return added?{plan,done}:null;
  }
  function tick(plan,done){
    if(typeof turnChecks==='undefined')return;
    const checked=turnChecks.get(plan)||new Set();
    turnChecks.set(plan,checked);
    let fresh=false;
    for(const i of done)if(!checked.has(i)){checked.add(i);fresh=true}
    if(fresh&&typeof showTurn==='function'&&turnPlans[turnIndex]===plan){try{showTurn(false)}catch{}}
  }
  function apply(next,state,signature){
    cancelSettle();held=null;
    mapped=next;applied=signature;
    committed={state,map:next.map,context:contextKey(next)};
    commit(next);
    paint();
  }
  // Show one state on the page. force re-applies an unchanged state.
  function ingest(message,force=false){
    if(!message)return false;
    last=message;
    const state=message.state;
    if(!state?.inLevel||!state.grid){clearPosition();paint();return false}
    if(mapped&&mapped.map.key!==levelKey(state))clearPosition();
    if(state.placing||(state.phase??message.status?.phase)==='combat'){
      // Resume must replace manual edits even if the move is later canceled.
      if(force)clearPosition();else cancelSettle();
      paint();return false;
    }
    const next=mapState(state);
    if(!next){clearPosition();paint();return false}
    const signature=planKey(next);
    if(!mapped||force){apply(next,state,signature);return true}
    paint();
    if(signature===applied||signature===held?.signature){
      cancelSettle();
      if(signature===applied)held=null;
      return false;
    }
    // Fresh stats, node amounts or staged letters can keep arriving while
    // a real change settles. Keep the deadline and commit the latest values.
    if(signature===settling?.signature){settling={next,state,signature};return false}
    cancelSettle();
    const step=progress(next,state);
    if(step){
      tick(step.plan,step.done);
      // A later reroll with the same completed steps is a new position.
      if(step.done.size<step.plan.steps.length&&(!held||held.plan!==step.plan||step.done.size>held.count)){
        held={signature,plan:step.plan,count:step.done.size};return false;
      }
    }
    settling={next,state,signature};
    settleTimer=later(()=>{
      if(mode!=='linked'||paused||settling?.signature!==signature)return;
      apply(settling.next,settling.state,signature);
    },state.placing===false?SETTLE:LEGACY_SETTLE);
    return false;
  }
  function syncRun(m){
    if(typeof runUI==='undefined')return;
    const now=runUI.rules();
    for(const [kind,names,box] of [['relics',runUI.RELICS,'runRelics'],['talents',runUI.TALENTS,'runTalents']])
      for(const name of names){
        const want=m.rules[kind].includes(name);
        if(now[kind].includes(name)===want)continue;
        runUI.toggle(kind,name,want);
        const input=[...byId(box)?.querySelectorAll('input')||[]].find(i=>i.value===name);
        if(input)input.checked=want;
      }
    if(now.buildingLimit!==m.rules.buildingLimit){
      runUI.setLimit(m.rules.buildingLimit);
      const field=byId('runLimit');
      if(field)field.value=m.rules.buildingLimit;
    }
  }
  function relicOffers(m){
    const names=m.relicOffer;
    if(!names.length&&!offered)return;
    for(let i=1;i<=3;i++){
      const select=byId('relicOffer'+i),want=names[i-1]||'';
      if(!select||select.value===want)continue;
      select.value=want;
      if(select.value!==want)select.value='';
      select.dispatchEvent(new Event('change'));
    }
    offered=names.length>0;
  }
  function commit(m){
    syncRun(m);
    const previous=+$('wave').value;
    if(previous>0&&m.economy.wave>previous&&typeof observeWave==='function')
      observeWave(m.economy.wave,m.grid,{wood:m.economy.stockwood,ore:m.economy.stockore,crystal:m.economy.stockcrystal});
    remember();finish();shot++;
    restoreBoard([m.grid,'Game',$('bonuses').checked,{shot,game:true,blocked:m.reasons,uncertain:{},candidates:{}},m.equipped,m.markers,m.properties,m.primarySpent,2,m.economy,m.rules.upgrades]);
    // The exact board has no photo behind it.
    $('frame').hidden=true;$('sight').hidden=true;
    relicOffers(m);
    setRack(m.rack,'Game');
  }
  // The app calls this whenever the user edits, applies a plan or undoes.
  function pause(){
    if(mode!=='linked'||paused)return;
    cancelSettle();paused=true;pausedAt=version??0;paint();
  }
  function resume(){
    if(mode!=='linked'||!paused)return;
    paused=false;
    if(last)ingest(last,true);else paint();
  }
  function unlink(){
    const was=mode==='linked';
    mode='off';run++;paused=false;last=null;version=null;errors=0;clearPosition();
    clearTimeout(probeTimer);controller?.abort();controller=null;linking=null;
    paint();
    if(was){
      if(typeof boardSource!=='undefined'&&boardSource==='Game'){boardSource='Manual';if(typeof render==='function')render()}
      say('Unlinked from the game. Your last board and rack are still here. Choose Link game to read the game again.');
    }
  }
  async function post(path,init){
    const reply=await fetch(base+path,{cache:'no-store',...init});
    if(!reply.ok)throw new Error('status '+reply.status);
    return reply;
  }
  function wire(){
    if(!doc||!byId('linkGame'))return;
    byId('linkGame').onclick=()=>link(true);
    byId('pauseGame').onclick=()=>paused?resume():pause();
    byId('unlinkGame').onclick=unlink;
    // Choosing the screen reader means the user wants vision, not the game.
    byId('capture')?.addEventListener('click',unlink);
    link(false);
  }
  const api={
    mapState,toSquare,toAnchor,link,unlink,pause,resume,receive,ingest,
    get linked(){return mode==='linked'},get paused(){return paused},get pending(){return !!linking},
    // The mapping the page used, sent back with advice so the mod can place ghosts.
    mapInfo:()=>mode==='linked'&&mapped?{key:mapped.map.key,x0:mapped.map.x0,yTop:mapped.map.yTop}:null,
    faction:()=>mode==='linked'&&mapped?mapped.faction:null,
    inventory:()=>mode==='linked'?mapped?.inventory||[]:null,
    status:describe,
    async advice(body){
      if(mode!=='linked')return false;
      try{await post('advice',{method:'POST',headers:{'Content-Type':'application/json'},body});return true}catch{return false}
    },
    async commands(){
      if(mode!=='linked'||Date.now()-commandsAt<500)return [];
      commandsAt=Date.now();
      try{const list=(await (await post('commands')).json()).commands;return Array.isArray(list)?list:[]}catch{return []}
    }
  };
  if(typeof window!=='undefined'&&typeof location!=='undefined'&&location.protocol.startsWith('http'))wire();
  return api;
})();
