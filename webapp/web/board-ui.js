const blankGrid=(fill='.')=>Array.from({length:6},()=>Array(7).fill(fill));
const demoGrid=()=>['...F.','...I.','...R.','HOP..','.....'].map(r=>[...r]);
let equipped={},markers={},cellProperties={},primarySpent=false,boardGridStep=1;
// Edits to the board stop the game link until the game changes again.
const pauseGame=()=>{if(typeof gameLink!=='undefined')gameLink.pause()};
function applyProperties(key,site,type){
  if(type==='T'||type==='H')site={...site,placedWave:Math.max(1,Math.floor(+$('wave').value)||1)};
  if(!site)return;
  if((type==='A'||type==='Q')&&cellProperties[key]?.placedWave)site={...site,placedWave:cellProperties[key].placedWave};
  cellProperties[key]=site;
  if(type==='T'&&site.primary)primarySpent=true;
}
const markerSymbols={enemy:'!',wood:'W',ore:'O',crystal:'C'};
function economyState(){
  const fields=['waveTotal','letterCards','letterOffers','wave','rackLevel','harvestLevel','letterLevel','rerollLevel',...resources.map(k=>'stock'+k)];
  return Object.fromEntries(fields.map(id=>[id,$(id).value]));
}
function fillEconomy(hud,session){
  if(!hud||!$('autoEconomy').checked){
    if(session)session.confirmedWave=0;
    return false;
  }
  const previous=session?.hudRead;
  if(session)session.hudRead=hud;
  if(session)confirmedHud(session,hud,previous);
  const observed={...hud};
  for(const [price,level,kind] of [['rackPrice','rackLevel','rack'],['harvestPrice','harvestLevel','harvest'],['letterPrice','letterLevel','letters']]){
    const index=economyCosts[kind].indexOf(hud[price]);
    if(index>=0&&(!session||previous?.[price]===hud[price]))observed[level]=index;
  }
  let changed=false;
  for(const key of ['stockwood','stockore','stockcrystal','wave','waveTotal','rackLevel','harvestLevel','letterLevel','letterOffers','letterCards']){
    const value=observed[key];
    if(value===undefined||session&&key in hud&&previous?.[key]!==value||String($(key).value)===String(value))continue;
    $(key).value=value;changed=true;
  }
  return changed;
}
function detectedFaction(){
  const linked=typeof gameLink!=='undefined'?gameLink.faction():null;
  if(linked)return linked;
  return scene&&typeof scanInfo!=='undefined'&&scanInfo?.hud?.faction==='math'?'math':'standard';
}
let trainedPolicy;
function strategyInput(){
  const read=prefix=>Object.fromEntries(resources.map(k=>[k,Math.max(0,Math.min(1e7,Number($(prefix+k).value)||0))]));
  const level=id=>Math.max(0,Math.min(6,Math.floor(Number($(id).value)||0)));
  // Mixed pixels under labels, auras and entry footprints block placement
  // but are not evidence of a wall. Unannotated manual # cells are solid.
  const walls=[];
  if(scene?.blocked)board.forEach((row,y)=>row.forEach((v,x)=>{
    if(v!=='#')return;
    const key=square(x,y),reason=scene.blocked[key];
    if(!markers[key]&&(!reason||/^(Water|Mountain)/.test(reason)))walls.push(y*row.length+x);
  }));
  const adaptive=$('adaptive').checked&&$('goal').value==='balanced';
  const faction=$('faction').value==='auto'?detectedFaction():$('faction').value;
  const wave=Math.max(1,Math.floor(+$('wave').value)||1);
  const margin=adaptive&&$('autoEconomy').checked?lossMargin(wave,faction):0;
  return {markers,walls:scene?.blocked?walls:undefined,margin,
    laneDamage:Math.max(1,Math.min(1e7,+$('laneDamage').value||380))*(1+margin),stock:read('stock'),targets:read('goal'),seconds:+$('seconds').value,
    waveTotal:Math.max(1,Math.floor(+$('waveTotal').value)||8),
    letterOffers:$('letterOffers').value.toUpperCase().replace(/[^A-Z]/g,''),
    letterCards:JSON.parse($('letterCards').value||'[]'),
    adaptive,...(adaptive&&trainedPolicy?{policyWeights:trainedPolicy.weights,responses:trainedPolicy.responses}:{}),
    combat:$('combat').checked,shop:$('jointShop').checked,freeReroll:$('freeReroll').checked,reposition:$('reposition').checked,
    quest:$('quest').value,faction,tier:$('waveTier').value,healing:$('healing').checked,exploding:$('exploding').checked,
    endless:$('endless').checked,overtime:$('overtime').checked,destroyTop:$('destroyTop').checked,
    enemyArmor:$('enemyArmor').value===''?undefined:Math.max(0,Math.min(1e5,+$('enemyArmor').value)),
    prepSeconds:Math.max(0,Math.min(120,+$('prepSeconds').value)),
    wave,autoEconomy:$('autoEconomy').checked,
    rackLevel:level('rackLevel'),harvestLevel:level('harvestLevel'),letterLevel:level('letterLevel'),rerollLevel:level('rerollLevel'),
    lookahead:$('lookahead').checked,nextRack:$('nextRack').value.toUpperCase().replace(/[^A-Z?]/g,'')};
}
let board=demoGrid(),boardSource='Example',dictionary,selectedCell,boardContext;
function getRules(){
  return {...runRules(),rangePenalty:Math.min(50,Math.max(0,+$('rangePenalty').value||0)),harvestLevel:Math.max(0,Math.min(6,Math.floor(+$('harvestLevel').value)||0)),gridStep:boardGridStep,cells:cellProperties,primarySpent,slots:+$('slots').value,confidence:scanConfidence(),
    mirrored:$('mirrored').checked,crucible:$('crucible').checked,eloquent:$('eloquent').checked};
}
function boardState(){return [board.map(r=>r.slice()),boardSource,$('bonuses').checked,scene,{...equipped},{...markers},{...cellProperties},primarySpent,boardGridStep,economyState(),runRules().upgrades]}
function restoreBoard([grid,label,enabled,saved,mods={},pins={},properties={},spent=false,step=saved?.pose?.gridStep||1,economy,upgrades]){
  if(upgrades&&typeof runUI!=='undefined')runUI.setUpgrades(upgrades);
  for(const [id,value] of Object.entries(economy||{}))$(id).value=value;
  boardGridStep=step;
  equipped=mods;markers=pins;cellProperties=properties;primarySpent=spent;
  scene=saved?.shot===shot?saved:null;
  board=grid;boardSource=label;$('bonuses').checked=enabled;
}
function clearExample(){
  if(boardSource==='Example')restoreBoard([blankGrid(),'Manual',true]);
}
function configureBoard(){
  const auto=$('faction').options?.[0];
  if(auto)auto.textContent='Auto · '+({math:'Math horde',chess:'Chess horde'}[detectedFaction()]||'Standard');
  const count=board.flat().filter(isPiece).length;
  const bonuses=$('bonuses').checked,rules=getRules();
  const model=strategyModel(dictionary,{board,rules,mods:equipped,bonuses,strategy:strategyInput()});
  boardContext=boardPlans(board,dictionary,rules,equipped,false,model,bonuses);
  $('resetPrimary').hidden=!primarySpent||!rules.relics.includes('PRIMARY');
  showCurrentField();
  $('mapLabel').textContent=boardSource==='Example'?'Example':boardSource==='Scan'?'Check scan':boardSource==='Game'?'Read from the game':count+' placed';
  $('mapStatus').textContent=!$('bonuses').checked?'Bonuses are off.':boardSource==='Game'?'Exact board from the game. Edits pause the link until the game changes.':boardSource==='Scan'?'Check the scanned names and terrain. Tap to correct any square.':!count?'Add at least two aligned buildings to rank placements.':boardSource==='Example'?'Sample crossing. Change the board to match your game.':'Tap a square to change its building or block it.';
  $('offsetGrid').hidden=boardGridStep===2;
  if(boardGridStep===2&&boardSource!=='Game')$('mapLabel').textContent='Offset layout · half-tile grid';
  const active=boardContext?.active||[];
  $('active').textContent=active.length?'Active now · '+active.map(l=>l.word+' '+l.dir).join(', '):'';
  const names=[];
  board.forEach((row,y)=>row.forEach((cell,x)=>{const k=square(x,y);if(markers[k])names.push(k+' '+statName(markers[k]));else if(cell.length>1||equipped[k])names.push(k+' '+cell+(equipped[k]?' + '+equipped[k].join(' + '):''))}));
  for(const [key,site] of Object.entries(cellProperties)){
    if(site.civilian)names.push(key+' Civilian');
    if(site.curse)names.push(key+' Curse '+site.curse);
    if(site.primary)names.push(key+' PRIMARY');
    if(site.placedWave===Math.max(1,Math.floor(+$('wave').value)||1)&&isPiece(board[cell(key)[1]]?.[cell(key)[0]]||''))names.push(key+' movable this wave');
    if(site.modifier)names.push(key+' terrain modifier (check its effect in the game)');
  }
  if(boardContext.full)names.push('Building limit reached · free a square to build');
  $('roster').textContent=names.join(' · ');
  return boardContext;
}
function drawBoard(item){
  const root=$('map');
  root.style.setProperty('--cols',board[0].length);root.style.setProperty('--rows',board.length);
  const ids=new Set(item?.plan?.lines.flatMap(l=>l.ids)||[]);
  const fronts=new Map((boardContext?.fronts||[]).map(order=>[order.id,order]));
  const multiplier=runRules().relics.includes('EXE')?'4×':'2×';
  const wave=Math.max(1,Math.floor(+$('wave').value)||1);
  root.classList.toggle('offset',boardGridStep===2);
  let markup='<span></span>';
  for(let x=0;x<board[0].length;x++)markup+='<span>'+column(x)+'</span>';
  board.forEach((row,y)=>{
    markup+='<span>'+(y+1)+'</span>';
    row.forEach((v,x)=>{
      const ghost=item?.plan?.x===x&&item.plan.y===y;
      const pin=markers[square(x,y)],bonus=cellProperties[square(x,y)]?.bonus;
      const guess=scene?.uncertain?.[square(x,y)];
      const cl=(pin?'pin '+pin:ghost?'ghost':ids.has(y*row.length+x)?'linked':v==='#'?'blocked':isPiece(v)?'piece':'')+(guess?' guess':'');
      const front=fronts.get(y*row.length+x);
      const role=front?(front.exposed?'Exposed front line':'Holds front line'):'';
      // Placed this wave: the game still lets it move until the wave starts.
      const movable=!pin&&!ghost&&isPiece(v)&&cellProperties[square(x,y)]?.placedWave===wave;
      const name=(cellProperties[square(x,y)]?.civilian?'Civilian '+v:pin?statName(pin):ghost?'Place '+item.word:v==='.'?'Empty':v==='#'?'Blocked':v+(guess?' · check initial':''))+(role?' · '+role:'')+(movable?' · movable until the wave starts':'');
      markup+='<button class="'+cl+(bonus?' bonus':'')+(movable?' movable':'')+'" data-x="'+x+'" data-y="'+y+'" title="'+name+'" aria-label="'+square(x,y)+' '+name+(bonus?' '+multiplier+' bonus':'')+'">'+(pin?markerSymbols[pin]:ghost?item.word[0]:v==='.'?(bonus?multiplier:''):v[0])+(role?'<small class="role">'+(front.exposed?'⚠':'🛡')+'</small>':'')+'</button>';
    });
  });
  root.innerHTML=markup;
  $('prediction').textContent=item?'Place '+item.word+' at '+item.plan.label:'';
  boardOverlays.map(item);
}
function openCell(x,y){
  selectedCell=[x,y];$('cellTitle').textContent='Square '+square(x,y)+(markers[square(x,y)]?' · '+statName(markers[square(x,y)]):'');
  const site=cellProperties[square(x,y)];
  $('bonusSquare').checked=!!site?.bonus;
  $('civilian').checked=!!site?.civilian;
  $('placedNow').checked=site?.placedWave===Math.max(1,Math.floor(+$('wave').value)||1);
  $('hpPercent').value=site?.hpPercent??'';
  $('primaryTower').checked=!!site?.primary;
  $('cursePoints').value=site?.curse||0;
  $('nodeRemaining').value=site?.nodeRemaining??'';
  $('cellMods').value=(equipped[square(x,y)]||[]).join(', ');
  $('cellText').value=isPiece(board[y][x])?board[y][x]:'';
  const key=square(x,y),read=scene?.uncertain?.[key]&&scene.candidates?.[key];
  const choices=$('cellChoices');
  choices.hidden=!read?.length;
  if(read?.length){
    choices.textContent='Confirm initial';
    choiceButtons(choices,read,letter=>{$('cellDialog').close();confirmInitial(x,y,letter)});
  }
  $('cellError').textContent='';$('cellDialog').showModal();
  $('cellText').focus();$('cellText').select();
}
function validToken(t){
  return /^[A-Z.#]$/.test(t)||['T','H'].includes(dictionary?.get(t)?.[1]);
}
function storeCell(t,pin){
  if(!validToken(t)){$('cellError').textContent='Enter a building word or just its initial.';return}
  const words=isPiece(t)?$('cellMods').value.toUpperCase().split(/[^A-Z]+/).filter(Boolean):[];
  if(words.length>3||words.some(w=>!['A','Q'].includes(dictionary.get(w)?.[1]))){$('cellError').textContent='Enter up to three valid mod words.';return}
  const [x,y]=selectedCell,k=square(x,y);
  if((isPiece(t)||pin)&&!footprintFree(board.flat(),board[0].length,y*board[0].length+x,boardGridStep)){
    $('cellError').textContent='This footprint overlaps another building.';return;
  }
  if(boardGridStep===2&&(pin||isPiece(t))&&Object.keys(markers).some(key=>{
    const [mx,my]=cell(key);return key!==k&&Math.abs(mx-x)<2&&Math.abs(my-y)<2;
  })){$('cellError').textContent='This footprint overlaps a marked resource or enemy entry.';return}
  const civilian=isPiece(t)&&$('civilian').checked;
  if(civilian&&(t.length!==1||words.length||$('primaryTower').checked||+$('cursePoints').value)){
    $('cellError').textContent='A civilian takes one initial and no modifiers, PRIMARY or curse.';return;
  }
  const curse=isPiece(t)?Number($('cursePoints').value):0;
  const primary=isPiece(t)&&$('primaryTower').checked;
  if(!Number.isFinite(curse)||curse<0||curse>10000){$('cellError').textContent='Enter a valid nonnegative curse strength.';return}
  if((curse||primary)&&dictionary.get(t)?.[1]==='H'){$('cellError').textContent='Curse and PRIMARY require a tower.';return}
  if(curse&&words.length>1){$('cellError').textContent='A cursed tower has only one modifier slot.';return}
  const amount=String($('nodeRemaining').value??'').trim();
  if(resources.includes(pin)&&amount&&(!Number.isFinite(+amount)||+amount<0)){
    $('cellError').textContent='Enter the remaining resource amount or leave it blank.';return;
  }
  pauseGame();remember();
  const site=board[y][x]===t?{...cellProperties[k]}:{};
  if(site.modBuffs){
    const kept=words.slice();
    site.modBuffs=site.modBuffs.filter(m=>{
      const idx=kept.indexOf(m.word);
      if(idx<0)return false;
      kept.splice(idx,1);return true;
    });
  }
  if(civilian)site.civilian=true;else delete site.civilian;
  if(isPiece(t)&&!civilian&&$('placedNow').checked)site.placedWave=Math.max(1,Math.floor(+$('wave').value)||1);
  else delete site.placedWave;
  if(isPiece(t)&&!civilian&&$('hpPercent').value!=='')site.hpPercent=Math.max(0,Math.min(100,+$('hpPercent').value));
  else delete site.hpPercent;
  site.bonus=t!=='#'&&$('bonusSquare').checked;
  site.curse=curse;site.primary=primary;
  if(resources.includes(pin)&&amount)site.nodeRemaining=+amount;else delete site.nodeRemaining;
  if(site.nodeRemaining!==undefined||Object.values(site).some(Boolean))cellProperties[k]=site;
  else delete cellProperties[k];
  clearGuess(k);
  if(pin)markers[k]=pin;else delete markers[k];
  if(words.length)equipped[k]=words;else delete equipped[k];
  board[y][x]=t;boardSource='Manual';
  $('cellDialog').close();render();
}
function showPlan(item){
  if(scene?.pose){focusMove(item);$('sight').scrollIntoView({block:'center'});return}
  $('mapPanel').open=true;drawBoard(item);
  $('mapPanel').scrollIntoView({block:'center'});
}
function updateAfterPlay(item){
  if(item.attachment){
    const {loc,properties}=item.attachment;
    equipped[loc]=[...(equipped[loc]||[]),item.word];
    applyProperties(loc,properties,item.type);
    boardSource='Planned';
  }else if(item.plan){
    const {x,y,properties}=item.plan;
    applyProperties(square(x,y),properties,item.type);
    board[item.plan.y][item.plan.x]=item.word;
    boardSource='Planned';
  }
}
function wireBoard(){
  wireRun();
  $('loadPolicy').onclick=()=>$('policyFile').click();
  $('policyFile').onchange=async e=>{
    const file=e.target.files[0];e.target.value='';
    if(!file)return;
    try{
      if(file.size>65536)throw Error('Expected a small JSON policy.');
      trainedPolicy=readTrainingPolicy(JSON.parse(await file.text()));
    }catch(error){
      $('policyStatus').textContent='Policy unchanged. '+error.message;
      return;
    }
    $('adaptive').checked=true;
    $('clearPolicy').hidden=false;
    $('policyStatus').textContent='Loaded '+file.name+' · used with Balanced priority this session.';
    render();
  };
  $('clearPolicy').onclick=()=>{
    trainedPolicy=undefined;
    $('clearPolicy').hidden=true;
    $('policyStatus').textContent='Using the built-in policy.';
    render();
  };
  $('resetFeedback').onclick=()=>{resetWaveFeedback();render()};
  $('resetPrimary').onclick=()=>{pauseGame();remember();primarySpent=false;render()};
  for(const k of resources){
    const title=document.createElement('b');title.textContent=statName(k);$('ledger').append(title);
    for(const prefix of ['stock','goal']){
      const input=document.createElement('input');
      input.type='number';input.min=0;input.max=1e7;input.placeholder='0';input.id=prefix+k;
      input.setAttribute('aria-label',statName(k)+' '+prefix);
      input.onchange=render;$('ledger').append(input);
    }
  }
  for(const [id,title] of [['rackLevel','Rack upgrades'],['harvestLevel','Harvest upgrades'],['letterLevel','Letter upgrades'],['rerollLevel','Rerolls used']]){
    const label=document.createElement('label'),input=document.createElement('input');
    input.type='number';input.id=id;input.min=0;input.max=6;input.value=0;
    label.append(title,input);$('economyLevels').append(label);input.onchange=render;
  }
  for(const id of ['adaptive','combat','quest','faction','waveTier','enemyArmor','prepSeconds','rangePenalty','healing','exploding','endless','overtime','destroyTop','freeReroll','jointShop','reposition','laneDamage','waveTotal','letterOffers','wave','autoEconomy','seconds','lookahead','nextRack'])$(id).onchange=render;
  $('addOffer').onclick=()=>{
    const letter=$('runUpLetter').value,stat=$('runUpStat').value,value=+$('runUpValue').value;
    const tier=runUI.HARVEST.includes(stat)?'gold':$('runUpTier').value;
    const cards=strategyInput().letterCards.filter(c=>c.letter!==letter&&$('letterOffers').value.includes(c.letter));
    if(!letter||!(value>0&&value<=10000)||cards.length>=3){
      $('runError').textContent='Choose a letter and positive amount. Clear the three offers before adding a new one.';return;
    }
    cards.push({letter,tier,stat,value});
    $('runError').textContent='';
    $('letterCards').value=JSON.stringify(cards);$('letterOffers').value=cards.map(c=>c.letter).join('');
    render();
  };
  $('clearOffers').onclick=()=>{$('letterOffers').value='';$('letterCards').value='';render()};
  $('letterOffers').onchange=()=>{$('letterCards').value='';render()};
  $('markButtons').onclick=e=>{if(e.target.dataset.kind)storeCell('#',e.target.dataset.kind)};
  $('map').onclick=e=>{
    const {x,y}=e.target.dataset;if(x!==undefined)openCell(+x,+y);
  };
  $('cellSave').onclick=()=>{
    const text=$('cellText').value.trim().toUpperCase(),[x,y]=selectedCell;
    const pin=!text&&markers[square(x,y)];
    storeCell(text||(pin?'#':'.'),pin);
  };
  $('cellText').onkeydown=e=>{if(e.key==='Enter')$('cellSave').click()};
  $('cellBlock').onclick=()=>storeCell('#');
  $('cellEmpty').onclick=()=>storeCell('.');
  $('cellCancel').onclick=()=>$('cellDialog').close();
  $('editMap').onclick=()=>{
    $('mapText').value=board.map(r=>r.join(' ')).join('\n');$('mapError').textContent='';
    $('mapDialog').showModal();$('mapText').focus();$('mapText').select();
  };
  $('mapCancel').onclick=()=>$('mapDialog').close();
  $('mapSave').onclick=()=>{
    const grid=$('mapText').value.trim().toUpperCase().split(/\n/).map(s=>{
      s=s.trim();return /\s/.test(s)?s.split(/\s+/):[...s];
    });
    const size=Math.max(...grid.map(r=>r.length));
    const limit=boardGridStep===2?128:64;
    if(!size||size>limit||grid.length>limit||grid.some(r=>r.some(t=>!validToken(t)))){
      $('mapError').textContent='Use up to '+limit+' rows and columns. Separate building words with spaces.';return;
    }
    grid.forEach(r=>{while(r.length<size)r.push('.')});
    const cells=grid.flat();
    if(boardGridStep===2&&cells.some((v,id)=>isPiece(v)&&!footprintFree(cells,size,id,2))){
      $('mapError').textContent='Two buildings overlap. Leave a full footprint between centers.';return;
    }
    pauseGame();remember();
    const keep={},pins={},sites={};
    grid.forEach((r,y)=>r.forEach((v,x)=>{
      const k=square(x,y),same=v===board[y]?.[x];
      if(v==='#'&&markers[k])pins[k]=markers[k];
      if(same&&equipped[k])keep[k]=equipped[k];
      const site=keepProperties(cellProperties[k],same,v!=='#');
      if(site)sites[k]=site;
    }));
    restoreBoard([grid,'Manual',true,scene&&grid.length===board.length&&size===board[0].length?{...scene,uncertain:{},candidates:{}}:null,keep,pins,sites,primarySpent,boardGridStep]);$('mapDialog').close();render();
  };
  $('blank').onclick=()=>{pauseLive();remember();resetWaveFeedback();restoreBoard([blankGrid(),'Manual',true]);render()};
  $('demo').onclick=()=>{pauseLive();remember();resetWaveFeedback();restoreBoard([demoGrid(),'Example',true]);render()};
  $('offsetGrid').onclick=()=>{
    if(boardGridStep===2)return;
    pauseLive();remember();
    const remap=obj=>Object.fromEntries(Object.entries(obj||{}).map(([key,value])=>{
      const [x,y]=cell(key);return [square(2*x,2*y),value];
    }));
    const grid=Array.from({length:2*board.length-1},()=>Array(2*board[0].length-1).fill('.'));
    board.forEach((row,y)=>row.forEach((value,x)=>{
      if(value==='#')for(let j=Math.max(0,2*y-1);j<=Math.min(grid.length-1,2*y+1);j++)
        for(let i=Math.max(0,2*x-1);i<=Math.min(grid[j].length-1,2*x+1);i++)grid[j][i]='#';
      grid[2*y][2*x]=value;
    }));
    const pose=scene?.pose;
    if(pose){
      const finer={...pose,u:pose.u/2,v:pose.v/2,gridStep:2};
      // Only the newly interpolated centres need a scan. Preserve the
      // original squares, including confirmed corrections and modifiers.
      const extra=grid.map((row,y)=>row.map((v,x)=>x%2||y%2?v:'#'));
      const blocked=classifyMap(mapPixels(),extra,finer,credibleNames(scanInfo?.labels||[],dictionary),scanInfo?.matches||[]);
      extra.forEach((row,y)=>row.forEach((v,x)=>{if(x%2||y%2)grid[y][x]=v}));
      scene={...scene,pose:finer,rawGrid:null,blocked:{...remap(scene.blocked),...blocked},
        uncertain:remap(scene.uncertain),candidates:remap(scene.candidates)};
    }
    equipped=remap(equipped);markers=remap(markers);cellProperties=remap(cellProperties);
    boardGridStep=2;board=grid;boardSource='Manual';render();
  };
  $('expand').onclick=()=>{
    const limit=64*boardGridStep;
    if(board.length+2>limit||board[0].length+2>limit){$('mapStatus').textContent='Use Edit layout to adjust the edges of a large board.';return}
    pauseGame();remember();const shift=items=>Object.fromEntries(Object.entries(items).map(([k,v])=>{const [x,y]=cell(k);return [square(x+1,y+1),v]}));
    equipped=shift(equipped);markers=shift(markers);cellProperties=shift(cellProperties);
    board=board.map(r=>['.',...r,'.']);
    board.unshift(Array(board[0].length).fill('.'));board.push(Array(board[0].length).fill('.'));
    if(scene&&!scene.pose)scene={...scene,blocked:shift(scene.blocked||{})};
    else if(scene){
      const [ox,oy]=position(scene.pose,-1,-1);
      const pose={...scene.pose,ox,oy};
      const grid=board.map((row,y)=>row.map((v,x)=>!x||!y||y===board.length-1||x===row.length-1?v:'#'));
      const border=classifyMap(mapPixels(),grid,pose,credibleNames(scanInfo?.labels||[],dictionary),scanInfo?.matches||[]);
      const blocked={...shift(scene.blocked||{}),...border};
      grid.forEach((r,y)=>r.forEach((v,x)=>{if(!x||!y||y===grid.length-1||x===r.length-1)board[y][x]=v}));
      const uncertain=shift(scene.uncertain||{});
      const rawGrid=scene.rawGrid&&board.map((r,y)=>r.map((v,x)=>scene.rawGrid[y-1]?.[x-1]??v));
      scene={...scene,rawGrid,pose,blocked,uncertain,candidates:shift(scene.candidates||{})};
    }
    render();
  };
  for(const id of ['bonuses','mirrored','crucible','eloquent'])$(id).onchange=render;
}
