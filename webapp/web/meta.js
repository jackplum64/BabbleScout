// A board cell stores a building word, an initial, a blocked square or a vacancy.
const isPiece=s=>{
  if(typeof s!=='string'||!s)return false;
  const c=s.charCodeAt(0);
  return c>=65&&c<=90;
};
// Columns run A to Z, then AA to AN, so full game maps fit. cell() parses a key.
const column=x=>x<26?String.fromCharCode(65+x):String.fromCharCode(64+Math.floor(x/26))+String.fromCharCode(65+x%26);
const square=(x,y)=>column(x)+(y+1);
function cell(key){
  const [,letters,row]=/^([A-Z]+)(\d+)$/.exec(key)||[];
  if(!letters)return [NaN,NaN];
  const x=letters.length===1?letters.charCodeAt(0)-65:(letters.charCodeAt(0)-64)*26+letters.charCodeAt(1)-65;
  return [x,+row-1];
}
// Only unconfirmed scan initials contribute uncertainty. Scale both gained
// and lost lines, leaving a building's own stats and dictionary row intact.
function footprintFree(cells,width,id,step){
  if(step!==2)return true;
  const x=id%width;
  for(let dx=-1;dx<=1;dx++){
    if(x+dx<0||x+dx>=width)continue;
    for(let dy=-1;dy<=1;dy++){
      if((dx||dy)&&isPiece(cells[id+dx+dy*width]))return false;
    }
  }
  return true;
}
function boardAxes(width,height,step){
  const axes=[];
  for(let y=0;y<height;y++)for(let phase=0;phase<step;phase++){
    const ids=[];
    for(let x=phase;x<width;x+=step)ids.push(y*width+x);
    axes.push(ids);
  }
  for(let x=0;x<width;x++)for(let phase=0;phase<step;phase++){
    const ids=[];
    for(let y=phase;y<height;y+=step)ids.push(y*width+x);
    axes.push(ids);
  }
  return axes;
}
function lineConfidence(ids,rules,width){
  if(!rules.confidence)return 1;
  let p=1;
  for(const id of ids)p*=rules.confidence[square(id%width,Math.floor(id/width))]??1;
  return p;
}
function withLineConfidence(line,rules,width){
  const p=lineConfidence(line.ids,rules,width);
  return p===1?line:{...line,confidence:p,effects:line.effects.map(([k,op,n])=>[k,op,n*p])};
}
const medianSpecial={...auraScale,crit:254.67,splash:5.6,pierce:6.05,slow:178.5,knockback:22.4,multishot:4.85,slow_aura:14.7,stun:140,armor_shred:37.8,burn_aura:13.87,poison:63.97,chain:12.14,harvest_aura:7.8,multi_harvest:1.38};
function metaEffects(row,scale){
  const effects=[];
  const push=(k,v,op='add')=>{
    const delta=op==='mult'?v-1:v;
    if(delta>0)effects.push([k,op,delta*scale]);
  };
  if(row[1]==='A'||row[1]==='Q'){
    for(const [k,op,v] of row[3])push(k,v,op);
  }else{
    if(row[1]==='T'){
      push('damage',row[2]-5);push('attack_speed',1/row[3]-1);
      push('range',row[4]-4);push('toughness',row[5]-100);push('armor',row[6]-1);
    }else{
      push('harvest_amount',row[2]-2);push('harvest_speed',3.2/row[3]-1);
      push('harvest_range',(row[4]-3)*1.4);push('toughness',row[6]-120);
    }
    for(const [k,v] of row[7])push(k,v,'grant');
  }
  return effects;
}
function describeEffects(effects){
  return effects.map(([k,op,v])=>statName(k)+(op==='mult'?' ×'+fmt(1+v):' +'+fmt(v))).join(', ')||'No positive bonus modeled';
}
// Build 246 thresholds. T and H restrict the base kind. Both kinds may
// qualify for the shared classes, and a building can have several at once.
const classRules=[
  ['Shady Doctor','T',{poison:30,heal_aura:3}],
  ['Purgatory','TH',{burn_aura:3,heal_aura:3}],
  ['Thorns','TH',{armor:10,hp:500}],
  ['Artillery','T',{reach:14,splash:5}],
  ['Chain Lightning','T',{crit:175,chain:3}],
  ['Shatter','T',{stun:25,knockback:5}],
  ['Dizzy','T',{multishot:4,slow:125}],
  ['Aurabot','TH',{dmg_buff_aura:4,firerate_buff_aura:4}],
  ['Sniper','T',{armor_shred:10,pierce:4}],
  ['Specialist','T',{chain:2,multishot:2,splash:2}],
  ['Immortal','TH',{heal_aura:3,armor:8,hp:300}],
  ['Clapback','T',{knockback:5,hp:400}],
  ['Ramping Toxicity','T',{speed:4,poison:30}],
  ['Freezerburn','T',{burn_aura:3,slow_aura:3}],
  ['Main Tank','TH',{burn_aura:3,hp:450}],
  ['Shredder','T',{armor_shred:25}],
  ['Support','TH',{heal_aura:5,armor_buff_aura:5}],
  ['Heavy Armor','TH',{armor:10,armor_buff_aura:5}],
  ['Speculator','H',{crit:135,amount:7}],
  ['Weightlifter','H',{armor:10,interval:1}]
].map(([name,kinds,requirements])=>({name,kinds,requirements:Object.entries(requirements)}));
function activeClasses(s,power,rules){
  const scale=rules.relics?.includes('CLASSIST')?2/3:1;
  const names=[];
  for(const c of classRules){
    if(!c.kinds.includes(s.kind))continue;
    let pass=true;
    for(const [key,limit] of c.requirements){
      const n=s[key]??power[key]??0;
      if(key==='interval'?n>limit/scale+1e-9:n+1e-9<limit*scale){pass=false;break}
    }
    if(pass)names.push(c.name);
  }
  return names;
}
// One quantified community report. Journal entries take precedence.
const reportedPairs={'CONSERVATORIES OPAQUE':1.47};
function semanticFactor(host,mods,lines,rules){
  const pair=(a,b)=>{
    const key=a<b?a+' '+b:b+' '+a;
    const multiplier=rules.semantic?.[key]??(rules.advanced?reportedPairs[key]:1)??1;
    return Math.min(.5,Math.max(0,multiplier-1));
  };
  // Each modifier contributes at most once. A modifier-to-modifier
  // discovery may benefit either end, but the same pair cannot pay twice.
  const words=mods.map(m=>m[0]).sort();
  const terms=words.map(word=>{
    let best=pair(host,word);
    for(const line of lines)best=Math.max(best,pair(line.word,word)*(line.confidence??1));
    return best;
  });
  const pairs=[];
  for(let i=0;i<words.length;i++)for(let j=0;j<i;j++){
    const value=pair(words[i],words[j]);
    if(value>Math.min(terms[i],terms[j]))pairs.push({i,j,value});
  }
  // At most three slots, so all assignments fit in eight combinations.
  let bonus=0;
  for(let mask=0;mask<1<<pairs.length;mask++){
    const values=pairs.length?terms.slice():terms;
    for(let k=0;k<pairs.length;k++){
      const {i,j,value}=pairs[k],slot=mask&(1<<k)?i:j;
      values[slot]=Math.max(values[slot],value);
    }
    bonus=Math.max(bonus,values.reduce((a,b)=>a+b,0));
  }
  return 1+bonus*(rules.relics?.includes('POETIC')?4:1);
}
// Bonus squares survive a change of occupant. Other effects belong to a word.
function keepProperties(site,same,open){
  if(same)return site;
  return open&&site?.bonus?{bonus:true}:undefined;
}
// Snapshot upgrades when a word is played. Later purchases cannot change
// buildings already on the board. The slot's bonus stays with the square.
function playProperties(rules,site,word,type,primaryAvailable,inventory=false){
  const primary=type==='T'&&primaryAvailable&&rules.relics?.includes('PRIMARY');
  // A starting building is placed without spelling a word with upgraded tiles.
  const upgraded=!inventory&&rules.upgrades&&Object.keys(rules.upgrades).length;
  if(!primary&&!upgraded)return site;
  const result={...site};
  if(primary)result.primary=true;
  if(upgraded){
    const stats={};
    for(const letter of word){
      const upgrade=rules.upgrades[letter];
      if(upgrade)stats[upgrade.stat]=(stats[upgrade.stat]||0)+upgrade.value;
    }
    if(!Object.keys(stats).length)return primary?result:site;
    if(type==='A'||type==='Q')result.modBuffs=[...(site?.modBuffs||[]),{word,stats}];
    else result.buffs=stats;
  }
  return result;
}
const shotsPerSecond=speed=>Math.min(10,(Math.max(0,speed)/2)**.78);
function unitPoints(s,kinds,goal){
  const primary=goal==='damage'?s.effectiveDps/30:goal==='defense'?s.hp/250+s.armor/8:goal==='support'?s.support:
    goal==='economy'||kinds?.includes(goal)?s.harvest:0;
  return goal==='balanced'?s.value:.18*s.value+2*primary;
}
function buildStats(row,lines,rules={},mods=[],site={}){
  const add={},mult={};
  const factor=rules.crucible&&lines.length>=2?3:1;
  // A tentative second line should not automatically triple a certain one.
  // The line deltas already include their individual confidence.
  const crossing=factor===3&&rules.confidence,solo=crossing?{}:null;
  for(const line of lines){
    let alone=0;
    if(crossing)alone=lines.reduce((p,l)=>l===line?p:p*(1-(l.confidence??1)),1);
    for(const [k,op,v] of line.effects){
      if(op==='mult'){
        mult[k]=(mult[k]||1)*(1+v);
        if(alone)solo[k]=(solo[k]||0)+v*alone;
      }else add[k]=(add[k]||0)+v*(factor-2*alone);
    }
  }
  for(const k in mult)mult[k]=1+(mult[k]-1)*factor-2*(solo?.[k]||0);
  const harv=row[1]==='H';
  for(const mod of mods)for(const [k,op,v] of mod[3]){
    const name=k==='range'&&harv?'harvest_range':k;
    if(op==='mult')mult[name]=(mult[name]||1)*v;
    else add[name]=(add[name]||0)+v;
  }
  function applyBuffs(stats){
    for(const key in stats){
      const stat=key==='hp'?'toughness':key;
      add[stat]=(add[stat]||0)+stats[key];
    }
  }
  applyBuffs(site.buffs);
  for(const m of site.modBuffs||[])applyBuffs(m.stats);
  const relic=k=>rules.relics?.includes(k),talent=k=>rules.talents?.includes(k);
  const mastery=rules.mastered?.includes(row[0])?1.4:1;
  const pad=site.bonus?(relic('EXE')?4:2):1;
  // A pad read from the game doubles one stat. 'hp' is toughness, and a
  // harvester's range is its harvest range. Without padStat every base stat gains.
  let only=site.bonus&&site.padStat?(site.padStat==='hp'?'toughness':site.padStat==='harvest_reduce'?'harvest_speed':site.padStat):null;
  if(harv&&only==='range')only='harvest_range';
  const squareBoost=only?1:pad;
  const base=mastery*squareBoost*(site.primary&&!harv?1.35:1);
  const lift=name=>name===only?pad:1;
  const stat=(name,v)=>(v*base*lift(name)+(add[name]||0))*(mult[name]||1);
  const semantic=mods.length?semanticFactor(row[0],mods,lines,rules):1;
  const fancy=relic('FANCY')?1+.15*[...row[0]].filter(ch=>pts(ch)>2).length:1;
  const haste=(talent('SWIFT')?1.25:1)*fancy;
  const hp=stat('toughness',harv?row[6]:row[5])*(!harv&&relic('TOUGH')?1.5:1);
  const armor=stat('armor',harv?0:row[6])+(!harv&&relic('ARMORED')?10:0)+(relic('CALLOUSED')?hp/35:0);
  const rawRange=(harv?stat('harvest_range',3+Math.max(0,row[4]-3)*1.4):stat('range',row[4]+1.32))+
    (relic('FARSIGHTED')?5:0)+(talent('VISIONARY')?2.5:0);
  const reach=harv?rawRange:Math.max(0,(rawRange<=5.32?rawRange:5.32*(rawRange/5.32)**.49)-(rules.rangePenalty||0));
  const power=Object.fromEntries(row[7]);
  for(const k in power)power[k]*=mastery*squareBoost*lift(k);
  for(const k in add)if(medianSpecial[k]&&(!harv||k.includes('harvest')||k.includes('aura')||k==='crit')&&(harv||k!=='multi_harvest')){
    power[k]=(power[k]||0)+add[k];
  }
  const damage=harv?0:stat('damage',row[2]+10+(talent('VICIOUS')?10:0))*semantic*
    (talent('ANGRY')?1.1:1)*(talent('FURIOUS')?1.2:1)*(talent('MERCILESS')?1.25:1);
  const speed=harv?0:stat('attack_speed',1+1/Math.max(.01,row[3]))*haste;
  const amount=harv?(stat('harvest_amount',row[2])+((rules.harvestLevel||0)+(talent('GREEDY')?1:0))*(mult.harvest_amount||1))*semantic:0;
  const interval=harv?row[3]/(base*lift('harvest_speed')+1.2*(add.harvest_speed||0))/(mult.harvest_speed||1)/
    haste/(talent('GLUTTONOUS')?2:1)/(relic('HARVESTING')?1.65:1):1;
  const s={kind:row[1],hp,armor,reach,damage,speed,amount,interval,semantic,power,
    curse:site.curse||0,primary:!!site.primary,bonus:pad};
  // Carry flat relic gains recorded after previous simulated waves.
  if(site.experience)s.damage+=site.experience;
  if(site.savedHp)s.savedHp=site.savedHp;
  return finishStats(s,rules);
}
// Incoming buffs are combined once, against the unbuffed source stats.
// In particular, Heavy Armor must never compound on a second field pass.
function finishStats(s,rules,incoming){
  const p=s.power;
  if(incoming){
    s={...s,hp:s.baseHp,armor:s.armor+incoming.armor,damage:s.damage*(1+incoming.damage),
      speed:s.speed*(1+incoming.speed),interval:s.interval/(1+incoming.harvest)};
  }
  s.baseHp=s.hp;
  s.classes=rules.advanced?activeClasses(s,p,rules):[];
  if(s.classes.includes('Heavy Armor')){
    s.hp*=1+1.5*Math.min(1,s.armor/50);
    s.classes=activeClasses(s,p,rules);
  }
  if(s.savedHp)s.hp+=s.savedHp;
  const supportOnly=s.classes.includes('Support');
  s.shots=supportOnly?0:shotsPerSecond(s.speed);
  s.dps=s.damage*s.shots;
  // Expected critical damage combines the game's proc chance and hit multiplier.
  s.effectiveDps=s.dps*(p.crit>0?1.1+.007*p.crit:1)*(1+.65*(p.multishot||0))*
    (1+.14*(p.splash||0)+.16*(p.pierce||0)+.18*(p.chain||0));
  s.harvest=supportOnly?0:s.amount/s.interval;
  s.support=0;
  let other=0;
  s.specials=Object.entries(p);
  s.auras=[];
  const effect=(rules.relics?.includes('AURAL')?1.5:1)*(rules.talents?.includes('CHARISMATIC')?1.25:1);
  const range=(s.classes.includes('Aurabot')?1.66:1)*(rules.talents?.includes('INFLUENTIAL')?1.4:1);
  for(const [k,v] of s.specials){
    if(k.endsWith('_aura')){
      const amp=supportOnly&&(k==='heal_aura'||k==='armor_buff_aura')?1+1.5*Math.min(1,s.damage/100+s.amount/10):1;
      const strength=v*effect*amp;
      s.auras.push({key:k,strength,radius:.35*v*range});
      if(auraScale[k]||k==='harvest_aura'&&rules.advanced){s.support+=strength/medianSpecial[k];continue}
    }
    if(k==='multi_harvest'||s.shots&&['crit','multishot','splash','pierce','chain'].includes(k))continue;
    other+=v/(medianSpecial[k]||Infinity);
  }
  // Conditional class effects are a planning preference, not guaranteed DPS.
  const conditional=s.classes.filter(c=>!['Support','Heavy Armor','Aurabot','Main Tank'].includes(c));
  const skewer=rules.relics?.includes('SKEWERING')&&p.chain&&p.pierce>0?
    .25*Math.min(p.chain,p.pierce)/medianSpecial.pierce:0;
  const classValue=conditional.reduce((sum,name)=>sum+(['Chain Lightning','Shatter','Freezerburn','Artillery',
    'Sniper','Immortal','Shady Doctor','Purgatory'].includes(name)?1.1+.5*Math.min(1,s.dps/90+s.hp/750):.35),0);
  s.value=s.effectiveDps/30+s.harvest+s.hp/250+s.armor/8+s.support+other*.65+s.reach/12+classValue+skewer-.35;
  return s;
}
function boardPlans(board,dict,rules={},mods={},linesOnly=false,strategy=null,bonuses=true){
  const grid=board.map(r=>r.slice()),width=grid[0].length;
  const step=rules.gridStep||1,flat=grid.flat();
  const read=(x,y)=>grid[y]?.[x];
  const key=(x,y)=>y*width+x;
  const members=new Map(),active=[],plans=new Map(),anchors=new Set(),baseRows=new Map();
  const scale=rules.eloquent ? .625 : .5;
  function linesAt(x,y,original){
    const lines=[];
    for(const [dx,dy,dir] of [[step,0,'across'],[0,step,'down']]){
      let a=x,b=y;
      if(original&&isPiece(read(a-dx,b-dy)))continue;
      while(isPiece(read(a-dx,b-dy))){a-=dx;b-=dy}
      let word='';const ids=[];
      while(isPiece(read(a,b))){word+=read(a,b)[0];ids.push(key(a,b));a+=dx;b+=dy}
      if(ids.length<3||ids.length>15)continue;
      for(const reverse of (rules.mirrored?[false,true]:[false])){
        const w=reverse?[...word].reverse().join(''):word;
        const row=dict.get(w);
        if(row)lines.push(withLineConfidence({word:w,ids,dir:reverse?(dx?'left':'up'):dir,axis:dx,effects:metaEffects(row,scale)},rules,width));
      }
    }
    return lines;
  }
  grid.forEach((r,y)=>r.forEach((cell,x)=>{
    if(!isPiece(cell))return;
    const idx=key(x,y);
    if(!rules.cells?.[square(x,y)]?.civilian)baseRows.set(idx,dict.get(cell)||[cell,'T',5,1,4,100,1,[]]);
    if(bonuses)for(const line of linesAt(x,y,true)){
      active.push(line);
      for(const id of line.ids){
        if(!members.has(id))members.set(id,[]);
        members.get(id).push(line);
      }
    }
    for(const [a,b] of [[x-step,y],[x+step,y],[x,y-step],[x,y+step]])if(read(a,b)==='.')anchors.add(key(a,b));
  }));
  if(linesOnly)return active;
  const properties=id=>rules.cells?.[square(id%width,Math.floor(id/width))];
  const attached=id=>(mods[square(id%width,Math.floor(id/width))]||[]).map(w=>dict.get(w));
  const baseline=new Map();
  for(const [idx,row] of baseRows)baseline.set(idx,buildStats(row,members.get(idx)||[],rules,attached(idx),properties(idx)));
  const units=[];
  for(const [id,stats] of baseline){
    const row=baseRows.get(id);
    units[id]={stats,kinds:row[1]==='H'?row[5]:null};
  }
  const state=strategy&&(strategy.active||rules.slots!==undefined)?strategy.start(board.flat(),units):null;
  const full=rules.buildingLimit>0&&baseRows.size>=rules.buildingLimit;
  const hosts=[];
  if(state&&rules.slots!==undefined)for(const [id,row] of baseRows){
    const site=properties(id),gear=attached(id);
    if(gear.length>=Math.min(rules.slots,site?.curse?1:3))continue;
    hosts.push({id,row,site,gear,lines:members.get(id)||[],loc:square(id%width,Math.floor(id/width))});
  }
  for(const idx of full?[]:state?strategy.candidateSites(strategy.sites,state.unitIds):anchors){
    const x=idx%width,y=Math.floor(idx/width);
    if(!footprintFree(flat,width,idx,step))continue;
    const removed=active.filter(l=>l.axis?(x>=step&&l.ids.includes(idx-step)||x+step<width&&l.ids.includes(idx+step)):l.ids.includes(idx-width*step)||l.ids.includes(idx+width*step));
    const ordinary={x,y,label:square(x,y),lines:[],removed:[],delta:{value:0},notes:[],changes:[]};
    for(const letter of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'){
      grid[y][x]=letter;
      const lines=bonuses?linesAt(x,y,false):[];
      grid[y][x]='.';
      if(!lines.length&&(!state||!removed.length)){
        if(state){
          if(!plans.has(letter))plans.set(letter,[]);
          plans.get(letter).push(ordinary);
        }
        continue;
      }
      const changes=[];
      const changed=new Set([...removed,...lines].flatMap(l=>l.ids));
      changed.delete(idx);
      const delta={value:0,dps:0,support:0,hp:0,wood:0,ore:0,crystal:0};
      for(const id of changed){
        if(!baseRows.has(id))continue;
        const keep=(members.get(id)||[]).filter(l=>!removed.includes(l));
        const after=keep.concat(lines.filter(l=>l.ids.includes(id)));
        const row=baseRows.get(id),prev=baseline.get(id),next=buildStats(row,after,rules,attached(id),properties(id));
        changes.push([id,{stats:next,kinds:row[1]==='H'?row[5]:null}]);
        for(const k of ['value','dps','support','hp'])delta[k]+=next[k]-prev[k];
        if(row[1]==='H')for(const resource of row[5])delta[resource]+=next.harvest-prev.harvest;
      }
      const label=square(x,y)+(lines.length?' · ':'')+lines.map(l=>l.word+' '+l.dir).join(' + ');
      const notes=lines.map(l=>l.word+(l.confidence!==undefined?' · '+Math.round(l.confidence*100)+'% scan confidence':'')+' · '+describeEffects(l.effects)+' per eligible building');
      if(removed.length)notes.push('Replaces '+removed.map(l=>l.word+' ('+describeEffects(l.effects)+')').join(', '));
      if(rules.crucible&&lines.length>1)notes.push('Triple bonus at the crossing');
      if(!plans.has(letter))plans.set(letter,[]);
      plans.get(letter).push({x,y,label,notes,delta,lines,removed,changes});
    }
  }
  return {active,plans,rules,state,strategy,width,hosts,full};
}
// Spending the last slot removes a future choice. Keep the cost outside
// raw stats so applying a modifier never changes its reported DPS or HP.
function slotCost(stats,word,used,slots,rules){
  if(stats.kind!=='T'||used+1!==slots||slots<2)return 0;
  const ceiling=stats.effectiveDps/30+stats.hp/500+stats.support;
  if(ceiling<3&&!stats.primary&&stats.bonus===1&&!rules.mastered?.includes(word))return 0;
  return Math.min(2.5,.13*ceiling)*(1+(rules.relics?.includes('POETIC')?.6:0)+
    Math.min(.5,Object.keys(rules.upgrades||{}).length*.1));
}
function rateModifier(mod,context){
  if(!context?.hosts?.length)return null;
  const {state,strategy,rules}=context;
  let best;
  for(const host of context.hosts){
    const {id,row,site,lines,gear,loc}=host;
    const properties=playProperties(rules,site,mod[0],mod[1],false);
    const stats=buildStats(row,lines,rules,[...gear,mod],properties);
    const was=state.units[id];
    const outlook=strategy.evaluate(state,id,mod[0],[[id,{stats,kinds:was.kinds}]],true);
    const gain=stats.value-was.stats.value-slotCost(was.stats,row[0],gear.length,rules.slots,rules)+outlook.bonus+(outlook.shift?.value||0)-(state.shift?.value||0);
    if(!best||gain>best.gain)best={loc,gain,properties,host:row[0],semantic:stats.semantic};
  }
  return best;
}
// Armor turns damage d into d*6.67/(armor+6.67), so this is the raw damage a
// building soaks before it falls.
const effectiveHp=s=>s.hp*(1+s.armor/6.67);
// The two sides of the Support filter: the four auras that make up s.support.
const auraSides={offense:['dmg_buff_aura','firerate_buff_aura'],defense:['heal_aura','armor_buff_aura']};
const sideStrength=(s,side)=>s.auras.reduce((sum,a)=>sum+(auraSides[side].includes(a.key)?a.strength/medianSpecial[a.key]:0),0);
function ratePlacement(row,context,inventory=false,side=''){
  const rules=context?.rules||{};
  if(context?.full)return {};
  const fresh=playProperties(rules,undefined,row[0],row[1],!rules.primarySpent,inventory);
  const base=buildStats(row,[],rules,[],fresh),best={};
  const unit={attack:30,support:1,tank:250,wood:1,ore:1,crystal:1};
  function consider(p){
    const site=p&&rules.cells?.[square(p.x,p.y)];
    const properties=site?playProperties(rules,site,row[0],row[1],!rules.primarySpent,inventory):fresh;
    const plain=site?buildStats(row,[],rules,[],properties):base;
    const raw=p?.lines.length?buildStats(row,p.lines,rules,[],properties):plain;
    const gain=p?raw.value-plain.value+p.delta.value:0;
    let s=raw;
    let adjustment=0,fieldGain=0;
    if(context?.state){
      const id=p.y*context.width+p.x,kinds=row[1]==='H'?row[5]:null;
      const outlook=context.strategy.evaluate(context.state,id,row[0],[[id,{stats:s,kinds}],...p.changes]);
      adjustment=outlook.bonus;
      s=outlook.placed||raw;
      if(outlook.shift){
        fieldGain=outlook.shift.value-context.state.shift.value;
        const delta={...p.delta};
        for(const k of ['dps','hp','support']){
          delta[k]=(delta[k]||0)+outlook.shift[k]-context.state.shift[k]-(s[k]-raw[k]);
        }
        if(kinds)for(const k of kinds){
          delta[k]=(delta[k]||0)+outlook.shift[k]-context.state.shift[k]-(s.harvest-raw.harvest);
        }
        p={...p,delta};
      }
      const idea=outlook.future.ideas[0];
      const notes=[...p.notes];
      if(s.bonus>1)notes.push('×'+s.bonus+' square');
      if(s.primary)notes.push('PRIMARY');
      if(idea)notes.push('Next · '+idea.letter+' at '+idea.loc+' for '+idea.word);
      if(Math.abs(adjustment)>.005)notes.push('Strategy '+fmt(adjustment)+' pts');
      p={...p,notes};
    }
    if(p)p={...p,properties};
    // The field shift already includes the benefit received by the new unit.
    const net=plain.value+gain+fieldGain+adjustment;
    const offer=(role,own,allies,weight=unit[role])=>{
      const original=role==='attack'?base.dps:role==='tank'?base.hp:role==='support'?base.support:base.harvest;
      const secondary=gain+fieldGain+plain.value-base.value-(own+allies-original)/weight;
      // Defense is toughness alone: offense and team value never raise it.
      // They only choose between equally tough placements of one word.
      // A Support filter likewise counts only the chosen side's auras.
      const tank=role==='tank',sided=role==='support'&&!!side,pure=tank||sided;
      const score=tank?effectiveHp(s):sided?sideStrength(s,side):own+allies+(secondary*.2+adjustment)*weight;
      const held=best[role];
      if(!held||held.score<score||pure&&held.score===score&&held.net<net)best[role]={s,p,score,gain,allies:sided?0:allies,net};
    };
    if(row[1]==='T'){
      offer('attack',s.dps,p?.delta.dps||0);
      offer('tank',s.hp,p?.delta.hp||0);
    }else if(!s.classes.includes('Support'))for(const res of row[5]){
      if(context?.state&&!context.strategy.accessible(p.y*context.width+p.x,res,s.reach))continue;
      offer(res,s.harvest,p?.delta[res]||0);
    }
    if(side?sideStrength(s,side)>0:s.support>0||s.classes.includes('Support'))offer('support',s.support,p?.delta.support||0);
    if(p&&gain>0&&(!best.combo||gain>best.combo.score))best.combo={s,p,score:gain,gain,allies:0,net};
  }
  if(!context?.state)consider(null);
  for(const p of context?.plans.get(row[0][0])||[])consider(p);
  return best;
}

// Project legible labels onto a common lattice. Offset groups are independent.
function credibleNames(labels,dict){
  const valid=w=>['T','H'].includes(dict.get(w)?.[1]);
  const candidates=[];
  for(const a of labels){
    if(a.err>.135)continue;
    if(valid(a.word))candidates.push(a);
    else if(a.err<.117&&a.word.indexOf('D')>0){
      const word=a.word.replace('D','O');
      if(valid(word))candidates.push({...a,word,err:a.err+.021});
    }
  }
  const seen=[];
  for(const a of candidates.sort((a,b)=>a.err-b.err)){
    if(!['T','H'].includes(dict.get(a.word)?.[1])||a.err>.135)continue;
    if(labels.some(b=>b.x<a.x-.6*a.h&&b.right>a.x+1.5*a.h&&b.word.length>a.word.length&&Math.abs(b.y-a.y)<.25*a.h&&b.err<.122))continue;
    if(!seen.some(b=>Math.hypot(a.x-b.x,a.y-b.y)<a.h*1.3))seen.push(a);
  }
  return seen;
}
function detectGroup(labels,rack,dict){
  const seen=credibleNames(labels,dict);
  if(seen.length<2||seen.length>70)return null;
  const tilt=rack.length<2?0:Math.atan2(rack.at(-1).y-rack[0].y,rack.at(-1).x-rack[0].x);
  const angle=Math.abs(tilt)<.24?tilt:0;
  let best=null;
  for(const a of seen)for(const b of seen){
    if(a===b)continue;
    const project=c=>[(c.x-a.x)*Math.cos(angle)+(c.y-a.y)*Math.sin(angle),(c.y-a.y)*Math.cos(angle)-(c.x-a.x)*Math.sin(angle)];
    const [dx,dy]=project(b),dist=Math.max(Math.abs(dx),Math.abs(dy));
    const step=2*dist/Math.max(1,Math.round(dist/(2.225*Math.max(a.h,b.h))));
    if(step<3.9*Math.max(a.h,b.h)||step>5.05*Math.max(a.h,b.h))continue;
    const found=[];
    for(const c of seen){
      const [xx,yy]=project(c),x=Math.round(2*xx/step)/2,y=Math.round(2*yy/step)/2;
      if(Math.max(Math.abs(x),Math.abs(y))>7||Math.hypot(xx/step-x,yy/step-y)>.175||c.h*3.99>step||c.h*(c.word.length>=6?9.2:5.7)<step)continue;
      if(!found.some(t=>Math.abs(t.x-x)<1&&Math.abs(t.y-y)<1))found.push({x,y,c});
    }
    const aligned=found.filter(p=>found.some(q=>p!==q&&Math.abs(p.x-q.x)+Math.abs(p.y-q.y)<=2&&(p.x===q.x||p.y===q.y)));
    if(found.length<2)continue;
    const inconsistentScale=found.some(p=>found.some(q=>q!==p&&p.c.word.length<=5&&q.c.word.length<=5&&p.c.h>q.c.h*1.25));
    if(inconsistentScale)continue;
    const score=aligned.length*2+found.length-found.reduce((t,p)=>t+p.c.err,0);
    if(!best||score>best.score)best={score,found,step};
  }
  if(!best)return null;
  const first=best.found[0];
  const gridStep=best.found.some(p=>!Number.isInteger(p.x-first.x)||!Number.isInteger(p.y-first.y))?2:1;
  for(const p of best.found){p.x*=gridStep;p.y*=gridStep}
  const xs=best.found.map(p=>p.x),ys=best.found.map(p=>p.y);
  const x0=Math.min(...xs)-1,y0=Math.min(...ys)-1;
  const grid=Array.from({length:Math.max(...ys)-y0+2},()=>Array(Math.max(...xs)-x0+2).fill('.'));
  for(const p of best.found)grid[p.y-y0][p.x-x0]=p.c.word;
  const marks=best.found.map(p=>({...p,x:p.x-x0,y:p.y-y0}));
  const avg=f=>marks.reduce((s,p)=>s+f(p),0)/marks.length;
  const mx=avg(p=>p.x),my=avg(p=>p.y);
  const norm=avg(p=>(p.x-mx)**2+(p.y-my)**2);
  const u=avg(p=>(p.x-mx)*p.c.x+(p.y-my)*p.c.y)/norm;
  const v=avg(p=>(p.x-mx)*p.c.y-(p.y-my)*p.c.x)/norm;
  const ox=avg(p=>p.c.x)-u*(mx-.42*gridStep)+v*(my+.25*gridStep);
  const oy=avg(p=>p.c.y)-v*(mx-.42*gridStep)-u*(my+.25*gridStep);
  return {grid,found:marks,step:Math.hypot(u,v)*gridStep,pose:{ox,oy,u,v,gridStep},seen};
}

// Apply one preparation action to copies. Gear and permanent effects follow
// the occupant, bonus squares stay put. The same transition runs in Apply.
function prepareBoard(input,action){
  if(!action)return input;
  const board=input.board.map(row=>row.slice()),mods={...input.mods},cells={...input.rules?.cells};
  const {from,to,word,other}=action,[x,y]=cell(from);
  if(board[y]?.[x]!==word||cells[from]?.civilian)return null;
  const move=(src,dest)=>{
    const site={...input.rules?.cells?.[src]};
    delete site.bonus;
    if(input.rules?.cells?.[dest]?.bonus)site.bonus=true;
    if(Object.keys(site).length)cells[dest]=site;else delete cells[dest];
    if(input.mods?.[src])mods[dest]=input.mods[src];else delete mods[dest];
  };
  board[y][x]=other||'.';
  if(other)move(to,from);
  else{
    if(cells[from]?.bonus)cells[from]={bonus:true};else delete cells[from];
    delete mods[from];
  }
  if(to){
    const [i,j]=cell(to);
    if(board[j]?.[i]!== (other||'.')||cells[to]?.civilian)return null;
    board[j][i]=word;
    if(!footprintFree(board.flat(),board[0].length,j*board[0].length+i,input.rules?.gridStep))return null;
    move(from,to);
  }
  return {...input,board,mods,rules:{...input.rules,cells}};
}
