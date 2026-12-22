let lastTurnKey='',turnTicket=0,turnWorker,turnRunning=false,turnTimer,turnPlans=[],turnIndex=0,turnCount=0;
let lastPlacementKey='',economyRefreshQueued=false,refreshingEconomy=false;
// Live reads keep the plan steady: markers must show in two reads before the
// planner sees them and stay for three misses, a search starts once reads
// have settled for LIVE_SETTLE ms, stock-only refreshes run at most every
// ECONOMY_GAP ms, and the panel keeps the last plan on screen (dimmed) while
// a new search runs instead of clearing it.
const ECONOMY_GAP=15000,LIVE_SETTLE=2500;
let steady=null,lastEconomyAt=0,economyTimer=0,shownSignature='';
const watchingLive=()=>typeof live!=='undefined'&&!!live&&!live.paused;
function steadyStrategy(strategy){
  if(!watchingLive()){steady=null;return strategy}
  const now=strategy.markers||{},read=typeof shot==='number'?shot:0,size=board.length+'x'+(board[0]?.length||0);
  // A re-read map with another extent renames squares: start over.
  if(steady?.size!==size)steady=null;
  if(!steady)steady={shot:read,size,marks:Object.fromEntries(Object.entries(now).map(([k,v])=>[k,{v,seen:2,miss:0}]))};
  else if(read!==steady.shot){
    steady.shot=read;
    for(const [k,v] of Object.entries(now)){
      const m=steady.marks[k];
      if(m&&m.v===v){m.seen++;m.miss=0}else steady.marks[k]={v,seen:1,miss:0};
    }
    for(const [k,m] of Object.entries(steady.marks))if(now[k]!==m.v&&++m.miss>=3)delete steady.marks[k];
  }
  const markers=Object.fromEntries(Object.entries(steady.marks).filter(([,m])=>m.seen>=2).map(([k,m])=>[k,m.v]));
  let walls=strategy.walls;
  if(walls){
    const w=board[0]?.length||0,held=new Set(Object.keys(markers).map(k=>{const [x,y]=cell(k);return y*w+x}));
    walls=walls.filter(id=>!held.has(id));
  }
  return {...strategy,markers,walls};
}
// Dim the panel during a search, or clear it when nothing will replace it.
function holdTurnDisplay(on){
  for(const id of ['turnBody','decisions','rackScenarios']){const el=$(id);el.inert=on;el.classList.toggle('updating',on)}
}
function clearTurnDisplay(){
  holdTurnDisplay(false);shownSignature='';
  $('turnBody').replaceChildren();$('decisions').replaceChildren();$('rackScenarios').replaceChildren();placementGuide.clear();
}
const planSignature=()=>turnPlans.map(p=>(p.profile||'')+'|'+stepKey(p)+'|'+fmt(p.score)).join(';')+'#'+turnIndex;
const stepKey=plan=>JSON.stringify([plan.purchase,plan.prep])+plan.steps.map(s=>(s.inventory?'*':'')+s.word+'@'+s.id).join('|');
const signed=n=>(n>0?'+':'')+fmt(n);
// Conditional combat effects are shown separately from the raw stat totals.
const classEffects={
  'Shady Doctor':'Poison damage can heal nearby allies.',
  Purgatory:'Prevents enemy healing inside burn and healing auras.',
  Thorns:'Returns 10 damage per hit received.',
  Artillery:'Distance increases damage, up to double at maximum range.',
  'Chain Lightning':'Chain jumps retain full damage.',
  Shatter:'Hits slowed enemies for 3.5× damage.',
  Dizzy:'Hits briefly disrupt ordinary enemies.',
  Aurabot:'Extends aura reach by 66%.',
  Sniper:'Double damage against elites, minibosses and bosses.',
  Specialist:'Attack speed rises with the number of enemies alive.',
  Immortal:'Reduces boss and miniboss damage taken by 66%.',
  Clapback:'Knocks back nearby ordinary enemies at half HP once per wave.',
  'Ramping Toxicity':'Each attack adds 0.5 poison for the wave.',
  Freezerburn:'Burn aura deals triple damage to slowed enemies.',
  'Main Tank':'Absorbs 80% of damage to nearby allies except other Main Tanks.',
  Shredder:'Armor reduction can push enemy armor below zero.',
  Support:'Stops attacking or harvesting to amplify healing and armor auras.',
  'Heavy Armor':'Armor increases HP by up to 150%.',
  Speculator:'Harvests can critically hit for extra resources.',
  Weightlifter:'Each harvest adds 2 armor for the wave.'
};
let startingInventory=[];
function currentInventory(){
  // The game knows exactly what is left to place, at any wave.
  const owned=typeof gameLink!=='undefined'?gameLink.inventory():null;
  if(owned&&dictionary)return owned.filter(word=>['T','H'].includes(dictionary.get(word)?.[1]));
  if(!dictionary||!startingInventory.length||+$('wave').value>=2)return [];
  const buildings=startingInventory.filter(word=>['T','H'].includes(dictionary.get(word)?.[1]));
  // Board edits, live reads, partial plans and Undo all update the same grid.
  // A copy with letter buffs was explicitly built from the rack.
  const placed=[];
  board.forEach((row,y)=>row.forEach((word,x)=>{
    if(word.length>1&&!cellProperties[square(x,y)]?.buffs)placed.push(word);
  }));
  return unusedInventory(buildings,placed);
}
function wireInventory(){
  const key='babbleScout.inventory',defaults='DRAGOMEN, PET, SALTERY';
  const parse=value=>value.toUpperCase().split(/[\s,]+/).filter(Boolean);
  let saved=defaults;
  try{saved=localStorage.getItem(key)??defaults}catch{}
  startingInventory=parse(saved);
  const form=$('inventoryForm'),edit=$('editInventory'),input=$('inventory');
  const toggle=open=>{
    form.hidden=!open;edit.setAttribute('aria-expanded',String(open));
    $('inventoryError').textContent='';
    input.value=startingInventory.join(', ');
    if(open){input.focus();input.select()}else edit.focus();
  };
  edit.onclick=()=>toggle(form.hidden);
  $('cancelInventory').onclick=()=>toggle(false);
  $('defaultInventory').onclick=()=>{input.value=defaults;input.focus()};
  form.onsubmit=e=>{
    e.preventDefault();
    if(!dictionary){$('inventoryError').textContent='Wait for the dictionary to finish loading.';return}
    const words=parse(input.value);
    const bad=words.find(word=>!['T','H'].includes(dictionary.get(word)?.[1]));
    if(bad){$('inventoryError').textContent='Use a full tower or harvester name for '+bad+'.';return}
    startingInventory=words;
    try{localStorage.setItem(key,words.join(', '))}catch{}
    toggle(false);render();
  };
}
function wireTurnPortrait(){
  const button=$('turnPortrait'),portrait=button.querySelector('img');
  const original=portrait.src;
  let clicks=[];
  button.onclick=({timeStamp})=>{
    clicks=clicks.filter(previous=>timeStamp-previous<=3000);
    clicks.push(timeStamp);
    if(clicks.length<5)return;
    clicks=[];
    const reveal=portrait.src===original;
    portrait.src=reveal?portrait.dataset.alternate:original;
    button.setAttribute('aria-pressed',String(reveal));
  };
  portrait.onerror=()=>{
    if(portrait.src===original)return;
    portrait.src=original;
    button.setAttribute('aria-pressed','false');
  };
}
function wireTurn(){
  wireTurnPortrait();
  wireInventory();
  $('jumpTurn').onclick=()=>$('turn').scrollIntoView({block:'start'});
  $('settings').onclick=()=>{
    $('turnOptions').hidden=!$('turnOptions').hidden;
    $('settings').setAttribute('aria-expanded',String(!$('turnOptions').hidden));
  };
  $('exportSnapshot').onclick=()=>{
    const fixture={board,rack,inventory:currentInventory(),rules:getRules(),equipped,markers,cellProperties,strategy:{...strategyInput(),
      waveTotal:+$('waveTotal').value||8,letterOffers:$('letterOffers').value,letterCards:JSON.parse($('letterCards').value||'[]')}};
    const url=URL.createObjectURL(new Blob([JSON.stringify(fixture,null,2)],{type:'application/json'}));
    const link=document.createElement('a');link.href=url;link.download='babble-snapshot.json';link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  $('exportTelemetry').onclick=exportTelemetry;
  $('slots').onchange=render;
  $('repeat').onchange=()=>refreshTurn();
  $('goal').onchange=()=>$('adaptive').checked?render():refreshTurn();
  for(const id of ['existing','harvesters'])$(id).onchange=()=>{refreshTurn();updateAdvice()};
  $('exclude').oninput=()=>{refreshTurn();updateAdvice()};
}
function cancelTurn(){
  clearTimeout(turnTimer);
  turnTicket++;
  if(turnRunning){
    turnWorker.postMessage({request:turnTicket});
    turnRunning=false;
  }
}
function refreshTurn(deep=false){
  if(!dictionary)return;
  const inventory=currentInventory();
  const input={rack,rackCandidates,inventory,board,strategy:steadyStrategy(strategyInput()),mods:equipped,rules:getRules(),bonuses:$('bonuses').checked,goal:$('goal').value,
    slots:+$('slots').value,existing:$('existing').checked,repeat:$('repeat').checked,harvesters:$('harvesters').checked,
    exclude:$('exclude').value.toUpperCase().split(/[^A-Z]+/).filter(Boolean),deep};
  $('inventoryList').innerHTML=inventory.length?
    inventory.map(word=>'<b>'+word+'</b>').join('')+(typeof gameLink!=='undefined'&&gameLink.linked?'From the game':'Wave 1')+' · No tiles':
    !startingInventory.length?'None':input.strategy.wave>1?'Wave 1 only':'All placed';
  const key=JSON.stringify({...input,deep:false});
  if(key===lastTurnKey&&!deep)return;
  const placementKey=JSON.stringify({...input,deep:false,strategy:{...input.strategy,stock:undefined,wave:undefined}});
  const samePosition=placementKey===lastPlacementKey;
  if(!deep&&samePosition&&turnRunning){economyRefreshQueued=true;return}
  // While watching, stock ticks up every read. Refresh for it now and then.
  clearTimeout(economyTimer);
  if(!deep&&samePosition&&turnPlans.length&&watchingLive()){
    const wait=ECONOMY_GAP-(Date.now()-lastEconomyAt);
    if(wait>0){economyTimer=setTimeout(()=>refreshTurn(),wait);return}
  }
  lastEconomyAt=Date.now();
  lastTurnKey=key;lastPlacementKey=placementKey;economyRefreshQueued=false;
  refreshingEconomy=!deep&&samePosition&&!!turnPlans.length;
  // The plan on screen. A new search keeps it selected when it returns, or
  // at least the same tab.
  const previous=deep?null:turnPlans[turnIndex]||null;
  cancelTurn();
  const request=turnTicket;
  const info=$('turnInfo');
  if(refreshingEconomy){for(const id of ['applyAll','applyOne'])if($(id))$(id).disabled=true}
  if(!deep&&!refreshingEconomy){turnPlans=[];turnCount=0;if($('turnBody').childElementCount)holdTurnDisplay(true);else clearTurnDisplay()}
  if(boardSource==='Unclear'){clearTurnDisplay();info.textContent='No placement grid found. Use Align grid or enter a layout under Board & strategy.';return}
  const movable=input.strategy.reposition&&(input.rules.relics.includes('NOMADIC')||
    Object.values(input.rules.cells).some(site=>site.placedWave===input.strategy.wave));
  if(rack.length<3&&!inventory.length&&!movable){clearTurnDisplay();info.textContent='Add at least three tiles to plan a turn.';return}
  info.textContent='Comparing turns…';
  const startSearch=()=>{
    if(request!==turnTicket)return;
    const catchUp=()=>{if(economyRefreshQueued&&!turnRunning){economyRefreshQueued=false;refreshTurn()}};
    // The error stays visible and in the console, so a failure can be reported.
    const fail=(error='',stack='')=>{
      if(request!==turnTicket)return;
      turnWorker?.terminate();turnWorker=null;turnRunning=false;lastTurnKey='';clearTurnDisplay();
      info.textContent='Turn search paused. Change a setting to retry.'+(error?' · '+error:'');
      if(error)console.error('Turn search failed:',error,stack);
    };
    try{
      if(!turnWorker)turnWorker=new Worker('planner-worker.js');
      turnWorker.onerror=e=>fail(e.message||'Worker error',(e.filename||'')+':'+(e.lineno||''));
      let interim=false,interimTimer;
      turnWorker.onmessage=({data})=>{
        if(request!==turnTicket||data.request!==request)return;
        if(data.error){clearTimeout(interimTimer);fail(data.error,data.stack);return}
        if(data.progress&&!data.progress.preview){info.textContent=(interim?'Best so far · ':'')+'Comparing sequences · '+timing(data,data.progress.evaluated);return}
        // A slow search sends its best complete plan once. Show it only if the
        // search is still running a moment later, so a search that is nearly
        // done never flashes an interim plan. Keep plans already on screen
        // during a deeper search or an economy-only refresh.
        if(data.progress?.preview.partial){
          // The last plan stays on screen meanwhile, so skip interim previews.
          if(deep||refreshingEconomy||$('turnBody').inert)return;
          clearTimeout(interimTimer);
          interimTimer=setTimeout(()=>{if(request===turnTicket&&turnRunning)show(data,true)},250);
          return;
        }
        clearTimeout(interimTimer);
        show(data,false);
      };
      const timing=(data,count)=>count.toLocaleString()+' moves checked in '+((data.elapsedMs||0)/1000).toFixed(2)+' seconds';
      const show=(data,partial)=>{
        interim||=partial;
        turnRunning=!!data.progress;
        if(data.result?.alternatives){
          showRackScenarios(data.result.alternatives);
          turnCount=data.result.totalEvaluated;
          info.textContent=timing(data,turnCount)+' including alternate rack readings';
          catchUp();
          return; // Keep the active tab and overlay controls from the preview.
        }
        if(data.progress&&!partial)$('rackScenarios').textContent='Comparing alternate tile readings…';
        const {plans,evaluated,small,sampled}=data.result||data.progress.preview;
        turnCount=evaluated;
        // The worker returns one winner per objective in presentation order.
        turnPlans=plans;
        showDecisions(data.result||data.progress.preview);
        refreshingEconomy=false;
        const same=previous?turnPlans.findIndex(p=>stepKey(p)===stepKey(previous)):-1;
        turnIndex=same>=0?same:previous?Math.max(0,turnPlans.findIndex(p=>(p.profile||'')===(previous.profile||''))):0;
        if(previous&&turnPlans[turnIndex]&&stepKey(previous)===stepKey(turnPlans[turnIndex]))turnChecks.set(turnPlans[turnIndex],turnChecks.get(previous)||new Set());
        if(!turnPlans.length){clearTurnDisplay();catchUp();info.textContent='No beneficial turn found · '+timing(data,turnCount)+'. Check open squares, mod slots and excluded words.';return}
        info.textContent=(boardSource==='Example'?'Example board · ':boardSource==='Unclear'?'Relative grid · ':'')+timing(data,turnCount)+' · '+(deep?'Deeper search':sampled?'Sampled placements':'Estimated best sequence')+(Object.keys(scene?.uncertain||{}).length?' · Check scanned initials':'');
        if(turnPlans[0].fallback)info.textContent='No play holds this wave · least bad play shown · '+timing(data,turnCount);
        if(partial)info.textContent='Best so far · still searching · '+timing(data,turnCount);
        if(data.capped)info.textContent='Best found in '+Math.round((data.elapsedMs||0)/1000)+' seconds · search stopped early to spare the CPU · Search deeper looks further';
        // The same plans as on screen: keep the panel as it is, so nothing jumps.
        const signature=planSignature();
        if(!partial&&signature===shownSignature&&$('turnBody').childElementCount){
          holdTurnDisplay(false);
          if($('applyAll'))$('applyAll').disabled=false;if($('applyOne'))$('applyOne').disabled=false;
        }else showTurn(deep||small);
        shownSignature=partial?'':signature;
        catchUp();
      };
      turnRunning=true;turnWorker.postMessage({request,input});
    }catch(e){fail(String(e))}
  };
  if(boardSource==='Game'&&typeof gameLink!=='undefined'&&gameLink.linked&&!gameLink.paused)startSearch();
  else turnTimer=setTimeout(startSearch,!deep&&watchingLive()&&$('turnBody').childElementCount?LIVE_SETTLE:130);
}
function showRackScenarios(alternatives){
  const root=$('rackScenarios');
  root.replaceChildren();
  for(const {index,from,letter,p,score,steps,purchase,prep} of alternatives){
    const row=document.createElement('div'),text=document.createElement('span'),button=document.createElement('button');
    text.textContent='If tile '+(index+1)+' is '+letter+' instead of '+from+' ('+Math.round(p*100)+'%) · '+
      (steps.length||prep?[firstAction({purchase,prep}),...steps.map(s=>s.word+(s.inventory?' from inventory':'')+' at '+s.loc)].filter(Boolean).join(' → ')+' · '+fmt(score)+' pts':'No beneficial play');
    button.textContent='Confirm '+letter;
    button.onclick=()=>confirmTile(index,letter);
    row.append(text,button);root.append(row);
  }
}
function firstAction({prep,purchase}){
  if(prep){
    if(prep.other)return 'Swap '+prep.word+' at '+prep.from+' with '+prep.other+' at '+prep.to;
    return prep.to?'Move '+prep.word+' from '+prep.from+' to '+prep.to:'Delete '+prep.word+' at '+prep.from;
  }
  if(!purchase)return '';
  const {card,kind,cost,resource}=purchase;
  const name=card?statName(card.tier)+' '+card.letter+' (+'+fmt(card.value)+' '+statName(card.stat)+')':
    kind==='rack'?'Rack +2':'Harvest +1';
  return 'Buy '+name+' for '+cost+' '+statName(resource);
}
function showDecisions({reroll,comparisons=[],plans,director}){
  const root=$('decisions');
  root.replaceChildren();
  if(director){
    const row=document.createElement('div');row.className='wavebrief';
    const percent=v=>Math.round(v*100)+'%';
    row.textContent='Game Director · '+director.reason+' · Defense '+percent(director.defense)+
      ' · Attack '+percent(director.attack)+' · Future investment '+percent(director.growth);
    root.append(row);
  }
  if(reroll){
    const {plays,keep,mean,now,samples,recommend,error}=reroll;
    const row=document.createElement('div');row.className='wavebrief';
    const path=[plans[0]&&firstAction(plans[0]),...plays.map(s=>(s.inventory?'Place from inventory · ':s.host?'Attach ':'Build ')+s.word+' at '+s.loc),
      keep?'Hold '+keep+' and reroll the rest':'Reroll all remaining tiles'].filter(Boolean);
    row.textContent=(recommend?'Free reroll · ':'Keep the current plan · alternative ')+path.join(' → ')+
      ' · estimated '+fmt(mean)+' ± '+fmt(error)+' vs '+fmt(now)+' pts now.';
    const hint=document.createElement('div');hint.className='hint';
    hint.textContent=samples+' draws per hold set · approximate rack scores before combat · reroll manually and rescan.';
    row.append(hint);
    if(recommend&&plays.length){
      const use=document.createElement('button');
      use.type='button';use.textContent='Apply plays before reroll';
      use.onclick=()=>{
        if(refreshingEconomy||turnPlans[0]!==plans[0])return;
        turnIndex=0;
        applyTurn(plays.length,true);
      };
      row.append(use);
    }
    root.append(row);
  }
  if(comparisons.length>1){
    const group=document.createElement('details'),label=document.createElement('summary');
    group.className='turnbonus';label.textContent='Opening actions compared · '+comparisons.length;group.append(label);
    for(const c of comparisons.sort((a,b)=>b.score-a.score)){
      const line=document.createElement('div');line.className='hint';
      line.textContent=[firstAction(c)||'Play now',...c.words].join(' → ')+' · '+fmt(c.score)+' pts';
      group.append(line);
    }
    root.append(group);
  }
}
function applyTurn(n,beforeReroll=false){
  if(refreshingEconomy)return;
  const plan=turnPlans[turnIndex],{purchase,prep}=plan;
  const steps=plan.steps.slice(0,n);
  if(purchase&&(+$('stock'+purchase.resource).value<purchase.cost||+$(purchase.levelKey).value!==purchase.level))return;
  const prepared=prepareBoard({board,mods:equipped,rules:getRules()},prep);
  if(!prepared)return;
  let left=rack;
  const inventory=currentInventory();
  const grid=prepared.board.map(r=>r.slice()),mods={...prepared.mods};
  for(const step of steps){
    const x=step.id%grid[0].length,y=Math.floor(step.id/grid[0].length);
    if(step.inventory){
      const index=inventory.indexOf(step.word);
      if(index<0||step.host)return;
      inventory.splice(index,1);
    }else left=remaining(left,step.word);
    if(left===null||grid[y]?.[x]!== (step.host||'.'))return;
    if(!step.host&&!footprintFree(grid.flat(),grid[0].length,step.id,boardGridStep))return;
    if(step.host)mods[step.loc]=[...mods[step.loc]||[],step.word];
    else grid[y][x]=step.word;
  }
  const complete=!beforeReroll&&n>0&&n===plan.steps.length;
  // The prediction for this wave, completed when the HUD shows the next one.
  if(n>0&&!beforeReroll){
    const {wave,stock,faction,adaptive,margin,policyWeights}=strategyInput();
    predictWave(plan,{wave,index:turnIndex,full:complete,grid,stock,faction,adaptive,margin,trained:!!policyWeights,
      uncertain:!!Object.keys(scene?.uncertain||{}).length||typeof rackCandidates!=='undefined'&&!!rackCandidates?.some(Boolean),tabs:turnPlans.map(t=>t.profile||'')});
  }
  pauseLive();remember();finish();board=grid;equipped=mods;boardSource='Planned';
  cellProperties={...prepared.rules.cells};
  if(purchase){
    const {resource,cost,levelKey,level,card}=purchase;
    $('stock'+resource).value=+$('stock'+resource).value-cost;
    $(levelKey).value=level+1;
    if(card){
      const {letter,tier,stat,value}=card;
      runUI.setUpgrades({...runRules().upgrades,[letter]:{tier,stat,value}});
      $('letterOffers').value='';$('letterCards').value='';
    }
  }
  for(const step of steps)applyProperties(step.loc,step.properties,step.type);
  if(complete){
    if($('autoEconomy').checked){
      for(const balance of plan.field.balance)$('stock'+balance.kind).value=+balance.projected.toFixed(2);
      for(const node of plan.field.nodeBalances||[])cellProperties[node.loc]={...cellProperties[node.loc],nodeRemaining:node.remaining};
    }
    $('wave').value=Math.max(1,Number($('wave').value)||1)+1;
  }
  spendTiles(left,n>1?'After turn':n?'After '+steps[0].word:'After move');
  $('tiles').scrollIntoView({block:'center'});
}
const turnChecks=new WeakMap();
function showTurn(deep){
  holdTurnDisplay(false);
  const p=turnPlans[turnIndex],d=p.delta;
  const checked=turnChecks.get(p)||new Set();turnChecks.set(p,checked);
  const metrics=[signed(d.points)+' pts',signed(d.dps)+' DPS',signed(d.hp)+' HP',signed(d.harvest)+'/s capacity',signed(d.support)+' aura'].filter(t=>!t.startsWith('0 ')&&!t.startsWith('0/'));
  const tabs=turnPlans.map((t,i)=>'<button data-turn="'+i+'" aria-pressed="'+(i===turnIndex)+'">'+(t.profile||(i?'Plan '+(i+1):'Top plan'))+' · '+fmt(t.score)+'</button>').join('');
  const guide='<div id="guidePicture"></div><div class="guideTools"><div id="guideSteps" aria-label="Preview a placement"></div><label>Zoom <select id="guideZoom"><option value="7">Close</option><option value="13">Nearby</option><option value="23">Wide</option><option value="0">Whole board</option></select></label><button type="button" id="guideFloat" hidden>Float over game</button></div>';
  const free=p.steps.filter(s=>s.inventory).length;
  const usage=[p.steps.length+(p.steps.length===1?' play':' plays'),free?free+' from inventory':'',
    rack.length?(rack.length-p.rest.length)+' of '+rack.length+' tiles':'No tiles needed',
    p.rest?'Leaves '+p.rest:rack.length?'Rack cleared':''].filter(Boolean).join(' · ');
  let html='<div class="turntabs">'+tabs+'</div><div class="turnlayout"><div>'+guide+'<details id="turnOverview"><summary>Whole map &amp; overlays</summary><canvas id="turnMap" aria-label="Proposed final board with numbered moves"></canvas><div class="hint mapcaption">Gold marks new buildings. Numbers give the play order.</div></details></div><div><div class="turntotal">'+usage+'</div><div class="turnmetrics">'+metrics.join('  ·  ')+'</div>';
  if(firstAction(p))html+='<div class="preaction"><b>First · '+firstAction(p)+'</b>'+
    (p.purchase?.kind==='rack'?'<div class="hint">Future draw estimate. Rescan if new tiles appear.</div>':'')+'</div>';
  html+='<ol>';
  for(const [i,s] of p.steps.entries()){
    const row=dictionary.get(s.word);
    const desc=s.host?'Attach to '+s.host+' at '+s.loc:(s.inventory?'<small class="fromInventory">Inventory</small> ':'')+(s.type==='H'?row[5].map(statName).join('/')+' harvester':'Tower')+' at '+s.loc;
    const extras=[];
    const order=p.field.orders.find(a=>a.id===s.id);
    if(order)extras.push(order.target+' · '+fmt(order.reach)+' range');
    if(order?.fell!==undefined)extras.push('Projected loss after '+fmt(order.fell)+'s');
    else if(order?.followUp)extras.push('Unprotected if the front harvester falls');
    else if(order?.front&&s.type==='H')extras.push('Draws enemies from '+order.front+' '+(order.front===1?'entry':'entries'));
    if(!s.host&&s.properties?.primary)extras.push('PRIMARY · first tower');
    if(!s.host&&s.properties?.bonus)extras.push('Bonus square');
    if(s.host)extras.push(row[3].map(([k,op,v])=>statName(k)+(op==='mult'?' ×':' +')+fmt(v)).join(', '));
    if(s.added.length)extras.push('Forms '+s.added.join(' + '));
    if(s.lost.length)extras.push('Loses '+s.lost.join(' + '));
    const before=i?p.steps[i-1].rest:rack;
    if(before.split('?').length>s.rest.split('?').length)extras.push('Uses wildcard');
    html+='<li><button type="button" data-step="'+i+'" aria-label="Mark step '+(i+1)+' played" aria-pressed="'+checked.has(i)+'">'+(checked.has(i)?'✓':i+1)+'</button><div><b>'+s.word+'</b> '+desc+'<div class="hint">'+[...extras,s.rest?'Left '+s.rest:'No tiles left'].join(' · ')+'</div></div><strong>'+signed(s.delta.points)+'</strong></li>';
  }
  html+='</ol>'+fieldReport(p.field,p.ideas,p);
  if(p.added.length||p.removed.length){
    html+='<details class="turnbonus"><summary>Final bonuses · '+(p.added.map(l=>l.label).join(' + ')||'Losses only')+'</summary>';
    for(const [label,lines] of [['Added',p.added],['Lost',p.removed]])for(const l of lines)html+='<div class="hint">'+label+' '+l.label+(l.confidence!==undefined?' · '+Math.round(l.confidence*100)+'% scan confidence':'')+' · '+l.effects+'</div>';
    html+='</details>';
  }
  html+='<div class="turnbuttons"><button class="primary" id="applyAll">'+(p.steps.length?'Apply turn':'Apply move')+'</button>'+(p.steps.length>1?'<button id="applyOne">Use first</button>':'')+(deep?'':'<button id="deeper" class="text">Search deeper</button>')+'</div></div></div><div class="hint note">Apply updates this planner only. Undo restores the board and rack. '+(p.steps.some(s=>s.host)?'Check free mod slots. ':'')+(p.steps.some(s=>s.type==='H')?'Make sure a matching resource is in reach. ':'')+'Check the marked squares before playing.</div>';
  $('turnBody').innerHTML=html;
  for(const b of $('turnBody').querySelectorAll('[data-turn]'))b.onclick=()=>{if(!turnPlans[+b.dataset.turn])return;turnIndex=+b.dataset.turn;shownSignature='';showTurn(deep)};
  for(const button of $('turnBody').querySelectorAll('[data-step]'))button.onclick=()=>{
    const index=Number(button.dataset.step);
    if(checked.has(index))checked.delete(index);else checked.add(index);
    button.setAttribute('aria-pressed',String(checked.has(index)));
    button.textContent=checked.has(index)?'✓':String(index+1);
    const next=p.steps.findIndex((step,n)=>!checked.has(n));
    placementGuide.draw(p,next<0?index:next);
    if($('turnOverview').open)turnMap(p,false);
  };
  $('applyAll').disabled=refreshingEconomy;if($('applyOne'))$('applyOne').disabled=refreshingEconomy;
  $('applyAll').onclick=()=>applyTurn(p.steps.length);
  if($('applyOne'))$('applyOne').onclick=()=>applyTurn(1);
  if($('deeper'))$('deeper').onclick=()=>{$('deeper').disabled=true;refreshTurn(true)};
  if(p.steps.length)placementGuide.mount(p,Math.max(0,p.steps.findIndex((step,index)=>!checked.has(index))));
  else{
    $('guidePicture').hidden=true;document.querySelector('#turnBody .guideTools').hidden=true;
    $('turnOverview').open=true;
  }
  let mounted=false;
  $('turnOverview').ontoggle=()=>{
    if($('turnOverview').open){turnMap(p,!mounted);mounted=true}
  };
  viewer.attach(document.querySelector('#turnBody .turnlayout'),'turn preview');
}
function turnMap(plan,mount=true){
  const c=$('turnMap'),g=c.getContext('2d'),d=88,nx=board[0].length,ny=board.length;
  const scale=Math.min(1,3000/(Math.max(nx,ny)*d+50));
  c.width=Math.round((nx*d+50)*scale);c.height=Math.round((ny*d+50)*scale);
  g.scale(scale,scale);
  g.translate(50,50);g.textAlign='center';g.textBaseline='middle';
  if(scene?.pose){
    const {u,v,ox,oy}=scene.pose,z=d/(u*u+v*v);
    g.save();g.beginPath();g.rect(0,0,nx*d,ny*d);g.clip();
    g.translate(d/2,d/2);g.transform(z*u,-z*v,z*v,z*u,0,0);g.translate(-ox,-oy);g.drawImage(original,0,0);g.restore();
  }
  const linked=new Set(plan.added.flatMap(a=>a.ids));
  const next=plan.steps.find((step,index)=>!turnChecks.get(plan)?.has(index));
  const occupied=[];
  function drawCell(v,x,y,foreground=false){
    const id=y*nx+x,ns=[];
    plan.steps.forEach((s,i)=>{if(s.id===id)ns.push(i+1)});
    const move=plan.steps.find(s=>s.id===id&&!s.host);
    g.save();g.translate(x*d,y*d);g.fillStyle='#36554d';g.font='bold 31px system-ui';
    if(!y)g.fillText(column(x),44,-24);
    if(!x)g.fillText(y+1,-25,44);
    if(boardGridStep===2&&(isPiece(v)||move||markers[square(x,y)])){
      if(!foreground){occupied.push([v,x,y]);g.restore();return}
      g.translate(-d/2,-d/2);g.scale(2,2);
    }
    g.fillStyle=move?'#ffce65':v==='#'?'#364141aa':linked.has(id)?'#a8e1caed':isPiece(v)?'#e2efe9ed':scene?'#ffffff1f':'#eef2eb';
    g.fillRect(2,2,84,84);g.strokeStyle=ns.length?'#775218':'#36554d50';g.lineWidth=ns.length?4:1;g.strokeRect(2,2,84,84);
    g.font='bold 48px system-ui';g.fillStyle=v==='#'?'white':'#153e34';
    const pin=markers[square(x,y)];
    if(pin){
      g.fillStyle=pin==='enemy'?'#aa3421':'#176350';g.fillRect(2,2,84,84);
      g.fillStyle='white';g.font='bold 22px system-ui';g.fillText(statName(pin),44,44,80);
    }else if(v!=='.'||move)g.fillText(move?move.word[0]:v==='#'?'×':v[0],44,ns.length?54:44);
    if(ns.length){g.font='bold 23px system-ui';g.fillStyle='#143d37';g.fillRect(2,2,Math.min(84,ns.join(',').length*14+12),27);g.fillStyle='white';g.textAlign='left';g.fillText(ns.join(','),7,15,73)}
    if(next?.id===id){g.strokeStyle='#a14907';g.lineWidth=7;g.strokeRect(5,5,78,78)}
    g.restore();
  }
  const layout=prepareBoard({board,rules:getRules(),mods:equipped},plan.prep)?.board||board;
  layout.forEach((row,y)=>row.forEach((value,x)=>drawCell(value,x,y)));
  for(const [value,x,y] of occupied)drawCell(value,x,y,true);
  if(!mount)return;
  boardOverlays.turn(plan);
  if(typeof viewer==='object')viewer.attach(document.querySelector('#turnBody .turnlayout'),'turn preview');
}

function fieldReport(field,ideas=[],plan=null){
  const {paths,orders,balance}=field;
  const names=(plan?.prep?prepareBoard({board,rules:getRules(),mods:equipped},plan.prep).board:board).flat(),w=board[0].length;
  const loc=id=>square(id%w,Math.floor(id/w));
  for(const s of plan?.steps||[])if(!s.host)names[s.id]=s.word;
  const parts=[];
  if(plan?.combat){
    const {first,second,assumed}=plan.combat;
    const summary=a=>'Wave '+a.number+' · '+a.kills+'/'+a.count+' defeated · '+a.lost+' buildings lost'+
      (a.clear?' · cleared in '+fmt(a.seconds)+'s':'')+(a.doomed?' · top damage lost at '+a.doomed:'');
    parts.push('<div class="wavebrief"><b>Two-wave estimate · '+signed(plan.wavePoints)+' pts</b><br>'+
      summary(first)+'<br>'+summary(second)+(first.resources?'<br>RESOURCEFUL · ~'+fmt(first.resources)+' resources':'')+
      '<div class="hint">22s per wave · '+(assumed?'assumed left entry':'marked entries')+' · estimated enemies and hit effects</div></div>');
    const health=first.units.map((u,i)=>u.loc+' '+names[orders[i].id]+' · '+fmt(u.end)+' → '+fmt(u.next)+' → '+fmt(second.units[i].end)+' HP');
    parts.push('<details class="turnbonus"><summary>HP after wave → after prep → next finish</summary><p>'+health.join('<br>')+'</p></details>');
  }
  if(plan?.questPoints)parts.push('<p>Quest goal met · '+signed(plan.questPoints)+' pts</p>');
  if(plan?.before)parts.push('<p class="hint">Board change before rack plays · '+signed(plan.before)+' pts</p>');
  if(plan?.purchase)parts.push('<p class="hint">Shop adjustment · '+signed(plan.investment)+' pts including estimated future capacity and cost.</p>');
  const anchors=orders.filter(o=>o.anchor);
  if(anchors.length)parts.push('<p>Carry anchors · '+anchors.map(o=>o.loc+' '+names[o.id]).join(' · ')+'</p>');
  if(plan?.extension){
    const e=plan.extension;
    parts.push('<p>'+e.word+' toward '+e.loc+' · '+e.count+' one-letter extensions · '+e.second+' two-step paths</p>');
  }
  const classes=orders.filter(a=>a.classes.length);
  if(plan?.unlocked.length)parts.push('<b>Classes gained</b><p>'+plan.unlocked.join('<br>')+'</p>');
  if(plan?.lostClasses.length)parts.push('<b>Classes lost</b><p>'+plan.lostClasses.join('<br>')+'</p>');
  if(classes.length){
    const effects=classes.flatMap(a=>a.classes.map(name=>'<b>'+a.loc+' · '+name+'</b> '+classEffects[name]));
    parts.push('<details class="turnbonus"><summary>Active classes · '+effects.length+'</summary><p>'+effects.join('<br>')+'</p><p class="hint">Conditional wave effects are excluded from direct DPS and harvest totals.</p></details>');
  }
  if(field.links?.length){
    const links=field.links.map(a=>loc(a.id)+' → '+loc(a.target)+' · '+statName(a.key)+' · '+fmt(a.radius)+' range');
    parts.push('<details class="turnbonus"><summary>Aura connections · '+links.length+'</summary><p>'+links.join('<br>')+'</p></details>');
  }
  if(paths.length)parts.push('<b>'+field.formation+' · '+field.spread+'° spread</b><p>'+paths.map(p=>loc(p.from)+' → '+loc(p.to)).join(' · ')+'</p>');
  if(field.unreachable?.length&&orders.length)parts.push('<p>Check blocked terrain. No open route from '+field.unreachable.map(loc).join(', ')+'.</p>');
  if(ideas.length){
    parts.push('<b>Next turn</b><p>'+ideas.map(a=>(a.example||'Any '+a.letter+' building')+' at '+a.loc+' → '+a.word).join('<br>')+'</p>');
  }
  const config=strategyInput();
  if(balance.some(b=>b.rate||config.targets[b.kind]||config.stock[b.kind])||Object.values(markers).some(k=>resources.includes(k))){
    parts.push('<b>Estimated stock after '+config.seconds+'s</b><p>'+balance.map(b=>statName(b.kind)+' '+fmt(b.projected)+' (+'+fmt(b.rate)+'/s)'+(b.short?' · '+fmt(b.short)+' short':'')).join('<br>')+'</p>');
  }
  if(field.nodeBalances?.length)parts.push('<p>Node supply after forecast · '+field.nodeBalances.map(n=>n.loc+' '+fmt(n.remaining)).join(' · ')+'</p>');
  if(plan&&(plan.setupPoints||plan.fieldPoints))parts.push('<p class="hint">Included in score · '+signed(plan.setupPoints)+' next turn · '+signed(plan.fieldPoints)+' combat &amp; resources</p>');
  if(orders.length){
    const lines=orders.map(a=>'<div class="order"><b>'+a.loc+' '+names[a.id]+' · '+a.target+'</b><div class="hint">'+fmt(a.reach)+' range · '+a.reason+'</div></div>');
    parts.push('<details class="turnbonus"><summary>Targeting by square · '+orders.length+'</summary>'+lines.join('')+'</details>');
  }
  return parts.length?'<div class="outlook">'+parts.join('')+'</div>':'';
}
function showCurrentField(){
  const root=$('currentField'),state=boardContext?.state;
  root.replaceChildren();
  if(!dictionary)return;
  let report;
  if(state){
    const field=boardContext.strategy.field(state.units,true);
    report=fieldReport(field,state.future.ideas);
    boardContext.fronts=field.orders.filter(order=>order.front);
    showEconomy(field);
  }
  else{
    const model=strategyModel(dictionary,{board,rules:getRules(),strategy:strategyInput()});
    const units=[],rules=getRules();
    board.flat().forEach((name,i)=>{
      if(!isPiece(name)||cellProperties[square(i%board[0].length,Math.floor(i/board[0].length))]?.civilian)return;
      const row=dictionary.get(name)||[name,'T',5,1,4,100,1,[]];
      const mods=(equipped[square(i%board[0].length,Math.floor(i/board[0].length))]||[]).map(k=>dictionary.get(k));
      const lines=(boardContext?.active||[]).filter(a=>a.ids.includes(i));
      units[i]={stats:buildStats(row,lines,rules,mods,cellProperties[square(i%board[0].length,Math.floor(i/board[0].length))]),kinds:row[1]==='H'?row[5]:null};
    });
    const field=model.field(units,true);
    report=fieldReport(field);showEconomy(field);
  }
  if(report)root.innerHTML='<details class="turnbonus"><summary>Current board forecast</summary>'+report+'</details>';
}
let draftMemo;
function draftRanking(cards,rules){
  const nodeTypes=Object.values(markers).filter(k=>resources.includes(k));
  const bonuses=$('bonuses').checked;
  const director=boardContext?.strategy?.director;
  const key=JSON.stringify([rack,cards,board,rules,markers,bonuses,director]);
  if(draftMemo?.key===key&&draftMemo.dictionary===dictionary)return draftMemo.ranked;
  const grades=letterGrades(dictionary,{rack,board,rules,bonuses,strategy:{markers,director}},cards);
  const ranked=cards.map((card,i)=>({...card,gain:0,grade:director?.final?0:grades[i],example:''}));
  for(const option of ranked){
    if(!option.stat||!(option.value>0)||rules.upgrades?.[option.letter]?.tier==='diamond')continue;
    const upgrade={tier:option.tier,stat:option.stat,value:option.value};
    const previous=rules.upgrades?.[option.letter]||(option.previous?{...upgrade,value:option.previous}:null);
    option.before={...rules,upgrades:{...rules.upgrades,...(previous?{[option.letter]:previous}:{})}};
    option.after={...rules,upgrades:{...rules.upgrades,[option.letter]:upgrade}};
  }
  for(const {row} of matchingRows(dictionary,rack)){
    const [word,type]=row;
    if(type!=='T'&&type!=='H')continue;
    for(const option of ranked){
      if(!option.after||!word.includes(option.letter))continue;
      const value=settings=>{
        const stats=buildStats(row,[],settings,[],playProperties(settings,undefined,word,type,false));
        const extras=type==='H'?Math.max(0,nodeTypes.filter(k=>row[5].includes(k)).length-1):0;
        return stats.value+stats.harvest*Math.min(extras,stats.power.multi_harvest||0);
      };
      const gain=value(option.after)-value(option.before);
      if(gain>option.gain){option.gain=gain;option.example=word}
    }
  }
  for(const option of ranked)option.score=option.gain+option.grade;
  ranked.sort((a,b)=>b.score-a.score||rack.split(b.letter).length-rack.split(a.letter).length);
  draftMemo={key,ranked,dictionary};return ranked;
}
function showEconomy(field){
  const config=strategyInput(),director=boardContext?.strategy?.director;
  const remaining=director&&(config.endless||config.overtime)?5:Math.max(1,(+$('waveTotal').value||8)-config.wave+1);
  const offered=($('letterOffers').value||'').toUpperCase().replace(/[^A-Z]/g,'');
  const frequency='ETAOINSHRDLCUMWFGYPBVKJXQZ',upgrades=getRules().upgrades||{};
  const letterScore=ch=>rack.split(ch).length-1+(26-frequency.indexOf(ch))/26;
  const cards=JSON.parse($('letterCards').value||'[]');
  $('offerSummary').textContent=offered?'Offered · '+[...offered].join(' / '):'';
  const ranked=cards.length?draftRanking(cards,getRules()):[];
  const draft=$('draftAdvice');draft.replaceChildren();
  if(ranked.length){
    const header=document.createElement('b');header.textContent=offered?'Current letter draft':'Last letter draft';draft.append(header);
    for(const card of ranked){
      const line=document.createElement('div');
      line.textContent=card.letter+(card.tier?' · '+statName(card.tier):'')+(card.stat?' · '+statName(card.stat):'')+
        (card.value?' '+(card.previous?card.previous+' → ':'+')+card.value:'')+(card.example?' · '+card.example+' gains '+fmt(card.gain)+' pts':'')+
        (card.grade?' · future use '+signed(card.grade):'');
      if(card.stat&&card.tier&&card.value){
        const button=document.createElement('button');button.type='button';button.className='text';
        const saved=upgrades[card.letter];
        button.disabled=saved?.tier===card.tier&&saved.stat===card.stat&&saved.value===card.value;
        button.textContent=button.disabled?'Recorded':'Record '+card.letter;
        button.onclick=()=>runUI.recordUpgrade(card);line.append(button);
      }
      draft.append(line);
    }
  }
  const letter=(offered&&ranked.find(c=>c.score>0&&offered.includes(c.letter))?.letter)||[...new Set(offered.length===3?offered:frequency)].filter(ch=>upgrades[ch]?.tier!=='diamond')
    .sort((a,b)=>letterScore(b)-letterScore(a))[0];
  const choices=[
    ['rack','Rack +2','wood',config.rackLevel,(director?remaining-1:remaining)*2],
    ['harvest','Harvest +1 per collection','wood',config.harvestLevel,(field.harvestGain||0)*remaining*config.seconds/10],
    ['letters','Letter upgrade'+(letter?' · '+letter+(offered.length===3?' from these offers':' if offered'):''),'crystal',config.letterLevel,remaining*(config.wave>=4?1.5:.75)],
    ['reroll','Relic reroll','ore',config.rerollLevel,typeof advisorUI!=='undefined'&&advisorUI.offered.some(Boolean)?1:0]
  ];
  const offers=[];
  for(const [kind,name,resource,level,benefit] of choices){
    const cost=economyCosts[kind][level];
    if(cost===undefined||benefit<=0||director?.final&&kind==='harvest')continue;
    const balance=field.balance.find(b=>b.kind===resource),short=Math.max(0,cost-config.stock[resource]);
    const wait=short?(balance.rate?short/balance.rate:Infinity):0;
    const priority=director&&kind!=='letters'?director.income[resource]??director.growth:1;
    const score=benefit*priority/(1+Math.max(1,cost)/10+Math.min(300,wait)/10);
    offers.push({name,cost,resource,wait,score});
  }
  offers.sort((a,b)=>b.score-a.score);
  const describe=o=>o.name+' · '+o.cost+' '+o.resource+' · '+(!o.wait?'affordable':Number.isFinite(o.wait)?Math.ceil(o.wait)+'s at current rate':'needs production');
  $('nextSpend').textContent=config.shop&&offers.some(o=>!o.wait&&o.cost)?'':offered.length===3?'Letter draft · '+(letter||offered[0])+' from '+[...offered].join(' / '):offers.length?'Next spend estimate · '+describe(offers[0]):'';
  $('economyAdvice').textContent=offers.map(describe).join(' | ');
  for(const resource of resources)$('goal'+resource).disabled=config.autoEconomy;
}
