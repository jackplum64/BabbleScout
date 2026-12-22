// Each branch is one purchase or one board edit before the rack search.
// All branch totals are relative to the untouched board and stock.
function purchases(input,dict){
  const {strategy:c={},rules={}}=input,offers=[];
  if(c.shop===false)return offers;
  function add(kind,levelKey,resource,card){
    if(!card&&!c.shop&&c[levelKey]===undefined)return;
    const level=c[levelKey]||0,cost=economyCosts[kind][level];
    if(!(cost<=c.stock?.[resource]))return;
    const stock={...c.stock,[resource]:c.stock[resource]-cost};
    const next={...rules};
    if(card)next.upgrades={...rules.upgrades,[card.letter]:{tier:card.tier,stat:card.stat,value:card.value}};
    if(kind==='harvest')next.harvestLevel=level+1;
    const purchase={kind,resource,cost,levelKey,level,card};
    offers.push({purchase,input:{...input,rules:next,strategy:{...c,stock,[levelKey]:level+1}}});
  }
  const cards=c.letterCards||[];
  for(const card of cards.slice(0,3)){
    const {letter,tier,value,stat}=card;
    if(!/^[A-Z]$/.test(letter)||!['gold','silver','diamond'].includes(tier)||!stat||!(value>0&&value<=1e4))continue;
    if(c.letterOffers!==undefined&&!c.letterOffers.includes(letter))continue;
    const current=rules.upgrades?.[letter];
    if(current?.tier==='diamond'||current?.stat===stat&&current.value>=value)continue;
    add('letters','letterLevel','crystal',card);
  }
  if(dict&&offers.length&&tacticalWeights(input.weights,c.wave).letterGrade){
    const grades=letterGrades(dict,input,offers.map(o=>o.purchase.card));
    offers.forEach((o,i)=>o.purchase.grade=grades[i]);
  }
  add('harvest','harvestLevel','wood');
  add('rack','rackLevel','wood');
  return offers;
}
function preparations(input,base,field){
  const {rules={},strategy:c={},board}=input;
  if(!c.reposition)return [];
  const limit=rules.buildingLimit,near=limit>0&&base.origin.buildings>=limit-1;
  const width=board[0].length,step=rules.gridStep||1;
  const loc=id=>square(id%width,Math.floor(id/width));
  const options=[],moveable=[],deletions=[];
  const nomad=rules.relics?.includes('NOMADIC');
  for(const o of field.orders){
    const word=base.origin.cells[o.id],site=rules.cells?.[o.loc],u=base.origin.units[o.id];
    if(word.length<3||rules.confidence?.[o.loc])continue;
    const idle=u.kinds&&o.target==='Idle';
    const movable=site?.placedWave===(c.wave||1)||nomad&&u.kinds;
    if(movable)moveable.push({...o,word,u,idle});
    if((near||idle)&&!site?.primary&&!base.origin.gear[o.id].length){
      deletions.push({word,from:o.loc,priority:(idle?10:0)+(site?.bonus?3:0)-u.value});
    }
  }
  if(deletions.length)options.push(...deletions.sort((a,b)=>b.priority-a.priority).slice(0,2));
  const destinations=base.strategy.sites;
  for(const a of moveable){
    const {stats:s,kinds}=a.u;
    const choices=[];
    // Vacating the source also releases its immediate half-tile neighbors.
    let open=destinations;
    if(step===2){
      const cells=base.origin.cells.slice();cells[a.id]='.';
      open=destinations.slice();
      const x=a.id%width,y=Math.floor(a.id/width);
      for(let i=Math.max(0,x-1);i<=Math.min(width-1,x+1);i++)for(let j=Math.max(0,y-1);j<=Math.min(board.length-1,y+1);j++){
        const id=j*width+i;
        if(id!==a.id&&cells[id]==='.'&&footprintFree(cells,width,id,step)&&!Object.keys(c.markers||{}).some(key=>{
          const [mx,my]=cell(key);return Math.abs(mx-i)<2&&Math.abs(my-j)<2;
        }))open.push(id);
      }
    }
    for(const id of open){
      if(kinds&&!kinds.some(k=>base.strategy.accessible(id,k,s.reach)))continue;
      const to=loc(id),x=id%width,y=Math.floor(id/width);
      const distance=other=>Math.hypot(x-other%width,y-Math.floor(other/width))/step;
      let priority=(a.idle?20:0)+(rules.cells?.[to]?.bonus?6:0);
      for(const b of field.orders)if(b!==a){
        const d=distance(b.id);
        if(d===1)priority+=.35;
        for(const aura of b.auras)if(d<=aura.radius)priority+=.35;
      }
      for(const path of field.paths){
        const d=distance(path.from);
        priority+=s.hp>=350?3/(1+d):kinds?Math.min(1,d/8):distance(path.to)<s.reach?.45:0;
      }
      choices.push({from:a.loc,word:a.word,to,priority});
    }
    options.push(...choices.sort((a,b)=>b.priority-a.priority).slice(0,2));
    for(const b of moveable)if(b.id>a.id)options.push({word:a.word,from:a.loc,to:b.loc,other:b.word,
      priority:rules.cells?.[b.loc]?.bonus||rules.cells?.[a.loc]?.bonus?5:1});
  }
  return options.sort((a,b)=>b.priority-a.priority).slice(0,input.deep?6:3)
    .map(prep=>({prep,input:prepareBoard(input,prep)})).filter(b=>b.input);
}
// Cap a collector's output at its simulated lifetime. Preserve any stronger
// reduction already made for lane pressure or depletion. Do this per plan,
// since identical combat boards can be drawing from different nodes.
function capCollections(field,combat,seconds=30,income){
  if(combat.assumed||!combat.first.lost||seconds<=0)return 0;
  let adjustment=0;
  for(const [i,unit] of combat.first.units.entries()){
    const order=field.orders[i];
    if(!order.collections||unit.fell===undefined)continue;
    order.exposed=true;
    order.fell=unit.fell;
    let total=0;
    for(const c of order.collections){
      const active=Math.min(1,unit.fell/seconds/c.uptime);
      const rate=Math.min(c.rate,c.potential*active);
      const lost=c.rate-rate,b=field.balance.find(b=>b.kind===c.kind);
      const before=b.rate;
      b.rate=Math.max(0,b.rate-lost);
      if(income&&lost)adjustment+=income(b.kind,b.rate)-income(b.kind,before);
      b.projected=Math.max(0,b.projected-lost*seconds);
      b.short=Math.max(0,b.target-b.projected);
      const node=field.nodeBalances?.find(n=>n.loc===c.node);
      if(node)node.remaining+=lost*seconds;
      field.harvestGain-=c.gain*(1-active);
      total+=rate;
    }
    order.reason=fmt(total)+'/s average · projected loss at '+fmt(unit.fell)+'s';
  }
  field.points+=adjustment;
  return adjustment;
}
function planProfile(p){
  const {delta:d,field,combat}=p;
  const income=field.balance.reduce((sum,b)=>sum+b.rate*(b.kind==='crystal'?1.5:1),0);
  const carry=field.orders.reduce((max,o)=>Math.max(max,field.effective[o.id].stats.effectiveDps),0);
  p.growth=.55*p.score+2*income+2*p.spine+carry/75+(combat?.first.resources||0)/6+
    (p.purchase?.kind==='rack'?1:0);
  p.defense=.36*p.score+(combat?.survival||0)+d.hp/350+d.dps/50+d.support*.6-d.harvest*.4+.5*(field.terms?.killbox||0);
}
// Plans with the same contact squares and the same 3-tile block for the
// centroid of their new buildings are one formation for the simulator.
function spatialKey(p,width,step){
  const contacts=[...new Set(p.field.paths.map(q=>q.to))].sort((a,b)=>a-b).join(',');
  const placed=p.steps.filter(s=>!s.host);
  if(!placed.length)return contacts+'|';
  let x=0,y=0;
  for(const s of placed){x+=s.id%width;y+=Math.floor(s.id/width)}
  const block=3*step;
  return contacts+'|'+Math.floor(x/placed.length/block)+','+Math.floor(y/placed.length/block);
}
function diversePlans(pool,goal){
  const result=[],seen=new Set(),words=p=>p.steps.map(a=>a.word).sort().join();
  // Prefer a different build over a different purchase for the same build.
  const unused=p=>!result.some(prev=>words(prev)===words(p));
  for(const [key,profile] of [['score',goal&&goal!=='balanced'?statName(goal):'Balanced'],['growth','Economy & carry'],['defense','Survival']]){
    let best,value=-Infinity;
    const newBuild=pool.some(p=>!seen.has(p)&&unused(p));
    for(const p of pool){
      if(seen.has(p)||newBuild&&!unused(p))continue;
      let similarity=0;
      for(const prev of result){
        const overlap=p.steps.filter(a=>prev.steps.some(b=>a.word===b.word)).length;
        similarity=Math.max(similarity,overlap/Math.max(1,p.steps.length,prev.steps.length));
        if(p.spatial!==undefined&&p.spatial===prev.spatial)similarity=Math.max(similarity,.5);
      }
      const v=p[key]-(key==='score'?0:similarity*(1+.24*Math.abs(p[key])));
      if(v>value){value=v;best=p}
    }
    if(!best)break;
    result.push({...best,profile:best.fallback?'Least bad':profile});
    for(const p of pool)if(words(p)===words(best)&&
      p.prep?.from===best.prep?.from&&p.prep?.to===best.prep?.to&&p.purchase===best.purchase)seen.add(p);
  }
  return result;
}
function* planDecisions(dict,input,progress,interim){
  const director=gameDirector(dict,input);
  if(director)input={...input,weights:input.weights??input.strategy.policyWeights,strategy:{...input.strategy,director}};
  const {strategy:c={},rack}=input;
  // A visible old value on a draft card describes the current upgrade.
  // Never let a scan replace an explicit player setting.
  const inferred={};
  for(const card of c.letterCards||[]){
    const {letter,stat,previous}=card;
    if(c.letterOffers?.includes(letter)&&stat&&previous>0&&!input.rules?.upgrades?.[letter])
      inferred[letter]={stat,tier:'previous',value:previous};
  }
  if(Object.keys(inferred).length)input={...input,rules:{...input.rules,upgrades:{...inferred,...input.rules?.upgrades}}};
  const rules=input.rules||{};
  const offers=purchases(input,dict);
  const matches=[];
  for(const match of matchingRows(dict,rack,rack.length,true)){
    if(match)matches.push(match);else yield;
  }
  const layout={};
  const base=yield* searchRack(dict,input,progress,interim,{matches,layout});
  const {origin,strategy,small}=base;
  let sampled=base.sampled;
  let evaluated=base.evaluated;
  const baseField=strategy.field(origin.units,true);
  const edits=preparations(input,base,baseField);
  const pool=[],branches=[];
  // The best play that loses ground, kept in case every play does.
  let dropped;
  const wave=c.wave||1,remainingWaves=director&&(c.endless||c.overtime)?4:Math.max(0,(c.waveTotal||8)-wave);
  const W=tacticalWeights(input.weights,wave),width=input.board[0].length,step=rules.gridStep||1;
  const waveRelic=rules.relics?.some(r=>['SAVED','EXPERIENCED','ESCALATING','RESOURCEFUL'].includes(r));
  const combat=c.quest==='protect'||c.destroyTop||(c.combat??waveRelic);
  const original=combat?yield* waveTrials(input,baseField,baseField.effective,strategy.navigate):null;
  const originalIncome=original&&W.thresholds?capCollections(baseField,original,c.seconds,strategy.income):0;
  for(const branch of [{input},...offers,...edits]){
    yield;
    const {purchase,prep}=branch;
    const search=purchase||prep?yield* searchRack(dict,branch.input,()=>{},false,
      {baseline:origin,baseField,light:!input.deep,matches,prep,purchase,layout:purchase?layout:undefined}):base;
    if(search!==base)evaluated+=search.evaluated;
    sampled||=search.sampled;
    const list=[];
    for(const p of search.plans){
      p.purchase=purchase;p.prep=prep;
      // Two unknown future tiles are valued at discounted average marginal
      // value. Never append invented tiles to the playable rack.
      const cost=purchase?Math.sqrt(purchase.cost)*.065:0;
      // This rack already uses the upgraded stats. Only credit the remaining
      // waves here, with a bounded estimate for letters in future draws.
      const setup=purchase?.kind==='rack'?.42*Math.min(4,remainingWaves):
        purchase?.grade?W.letterGrade*.24*Math.min(4,remainingWaves)*Math.tanh(purchase.grade):0;
      p.investment=setup*(director?.growth??1)-cost;
      p.questPoints=(c.quest==='line'&&p.added.some(l=>l.ids.length>=5)||c.quest==='class'&&p.unlocked.length)?3:0;
      p.score+=p.investment+p.questPoints;
      p.delta.points=p.score;
      if(p.score<=0&&!p.fallback){if(!dropped||p.score>dropped.p.score)dropped={p,input:branch.input,income:search.strategy.income};continue}
      planProfile(p);
      if(W.spatialFinalists)p.spatial=spatialKey(p,width,step);
      list.push({p,input:branch.input,income:search.strategy.income});
    }
    list.sort((a,b)=>b.p.score-a.p.score);
    if(list.length){branches.push(list[0]);pool.push(...list)}
  }
  // Preserve at least one contender per branch, then reserve finalists for
  // both alternative objectives. Simulate only the joint shortlist.
  // At most two finalists share a formation while others remain, so the
  // simulator compares genuinely different layouts.
  if(!pool.length&&dropped&&strategy.contested){dropped.p.fallback=true;pool.push(dropped);branches.push(dropped)}
  // Optional local experiments can compare the same eligible plans before
  // the joint cut. No callback travels through the browser worker.
  input.inspectSearch?.eligible?.(pool);
  // Fill a shortlist: every branch leader, then the best by score, growth
  // and defense, with at most two per formation while others remain.
  // `value` reads the metrics the cut ranks by, so a coarse screen can
  // re-rank the same entries without touching the plans themselves.
  function shortlist(entries,leaders,caps,value){
    const chosen=new Set(leaders),formations=new Map();
    const count=entry=>formations.set(entry.p.spatial,(formations.get(entry.p.spatial)||0)+1);
    if(W.spatialFinalists)for(const entry of chosen)count(entry);
    for(const [key,n] of caps){
      entries.sort((a,b)=>value(b)[key]-value(a)[key]);
      if(W.spatialFinalists)for(const entry of entries){
        if(chosen.size>=n)break;
        if(chosen.has(entry)||(formations.get(entry.p.spatial)||0)>=2)continue;
        chosen.add(entry);count(entry);
      }
      for(const entry of entries){
        if(chosen.size>=n)break;
        chosen.add(entry);
      }
    }
    return chosen;
  }
  const caps=[['score',9],['growth',12],['defense',15]];
  let finalists;
  // Experimental coarse screen, off unless strategy.coarseScreen is set (true
  // screens 45 plans, a number screens that many). Cheap one-wave replays in
  // coarse steps re-rank the heuristic's wider shortlist, and only the best
  // 15 get the full two-wave forecast with targeting trials.
  const funnel=combat?+(c.coarseScreen===true?45:c.coarseScreen)||0:0;
  if(funnel>15){
    const wide=shortlist(pool,new Set(branches),caps.map(([key,n])=>[key,Math.round(n*funnel/15)]),entry=>entry.p);
    const coarse={dt:c.coarseStep||4,waves:c.coarseWaves||1};
    const screened=new Map(),sims=new Map();
    // The baseline board gets the same coarse replay to form a difference.
    const reference=waveForecast(input,baseField,baseField.effective,strategy.navigate,coarse);
    for(const entry of wide){
      yield;
      const {p,input:variant}=entry,field=p.field;
      const key=JSON.stringify(field.orders.map(o=>{
        const s=field.effective[o.id].stats;
        return [o.id,o.target,o.guard,s.kind,s.hp,s.armor,s.damage,s.shots,s.reach,s.curse,s.classes,s.specials,s.auras,
          variant.rules?.cells?.[o.loc]?.hpPercent];
      }));
      let forecast=sims.get(key);
      if(!forecast){forecast=waveForecast(variant,field,field.effective,strategy.navigate,coarse);sims.set(key,forecast)}
      const weight=input.goal==='defense'?.95:!input.goal||input.goal==='balanced'?.6*(director?.defense??1):.28;
      const guess={...p,combat:forecast,score:p.score+weight*(forecast.score-reference.score)};
      planProfile(guess);
      screened.set(entry,guess);
    }
    finalists=shortlist([...wide],new Set(branches),caps,entry=>screened.get(entry));
  }else finalists=shortlist(pool,new Set(branches),caps,entry=>entry.p);
  input.inspectSearch?.shortlist(finalists);
  const candidates=[],simulations=new Map();
  for(const {p,input:variant,income} of finalists){
    yield;
    const field=p.field;
    if(combat){
      // Shop branches often yield the identical combat board. Reuse its
      // orders and outcomes without retaining entire game states.
      const key=JSON.stringify(field.orders.map(o=>{
        const s=field.effective[o.id].stats;
        return [o.id,o.target,o.guard,s.kind,s.hp,s.armor,s.damage,s.shots,s.reach,s.curse,s.classes,s.specials,s.auras,
          variant.rules?.cells?.[o.loc]?.hpPercent];
      }));
      let cached=simulations.get(key);
      if(!cached){
        const forecast=yield* waveTrials(variant,field,field.effective,strategy.navigate);
        cached={forecast,orders:field.orders};
        simulations.set(key,cached);
      }else field.orders.forEach((o,i)=>{
        if(field.effective[o.id].stats.shots){
          o.target=cached.orders[i].target;o.reason=cached.orders[i].reason;
        }
      });
      p.combat=cached.forecast;
      const lostIncome=capCollections(field,p.combat,c.seconds,W.thresholds?income:null);
      const weight=input.goal==='defense'?.95:!input.goal||input.goal==='balanced'?.6*(director?.defense??1):.28;
      p.wavePoints=weight*(p.combat.score-original.score)+lostIncome-originalIncome;
      if(c.quest==='protect'&&p.combat.first.clear&&!p.combat.first.lost){p.questPoints=3;p.score+=3}
      p.score+=p.wavePoints;p.delta.points=p.score;
      planProfile(p);
    }
    delete field.effective;
    if(p.score>0||p.fallback)candidates.push(p);
    else if(strategy.contested&&(!dropped||dropped.p!==p&&p.score>dropped.p.score))dropped={p};
  }
  // Against an unholdable wave, show the least bad play, marked as such,
  // rather than no plan at all.
  if(!candidates.length&&dropped?.p.field&&strategy.contested){dropped.p.fallback=true;candidates.push(dropped.p)}
  const plans=diversePlans(candidates,input.goal);
  const comparisons=branches.map(({p:leader})=>{
    const p=candidates.filter(p=>p.purchase===leader.purchase&&p.prep===leader.prep)
      .reduce((a,b)=>a.score>=b.score?a:b,leader);
    return {purchase:p.purchase,prep:p.prep,score:p.score,words:p.steps.map(s=>s.word)};
  });
  const result={plans,evaluated,...(director?{director}:{}),small:small&&!edits.length&&!offers.length,sampled,comparisons};
  // A strong starting inventory can hide a weak rack. Only the plays
  // spending letters should suppress the reroll comparison in that case.
  const rackScore=plans[0]?.steps.some(s=>s.inventory)?
    plans[0].steps.reduce((sum,s)=>sum+(s.inventory?0:s.delta.points),0):plans[0]?.score||0;
  if(c.freeReroll&&rack.length>=3&&rackScore/rack.length<.7+.035*Math.min(wave,14)){
    result.reroll=yield* rerollEstimate(dict,input,plans[0],origin);
  }
  return result;
}

// Compare common random draws across keep sets. Unknown draws are advisory
// only. No guessed word or replacement tile can be applied to the live board.
function* rerollEstimate(dict,input,best,origin){
  const {rack,strategy:c={}}=input;
  const samples=input.deep?72:40;
  const bag='AAAAAAAAABBCCDDDDEEEEEEEEEEEEFFGGGHHIIIIIIIIIJKLLLLMMNNNNNNOOOOOOOOPPQRRRRRRSSSSTTTTTTUUUUVVWWXYYZ';
  let seed=0x9e3779b9^(c.wave||1);
  for(const ch of rack)seed=Math.imul(seed^ch.charCodeAt(0),16777619);
  const draws=Array.from({length:samples},()=>{
    let s='';
    for(let j=0;j<rack.length;j++){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      s+=bag[Math.floor(seed/4294967296*bag.length)];
    }
    return s;
  });
  // For a fair comparison use the same purchase and prep on both sides,
  // and the same pre-simulation points for a known or sampled sequence.
  const purchased=best?.purchase&&purchases(input).find(b=>b.purchase.kind===best.purchase.kind&&
    b.purchase.card?.letter===best.purchase.card?.letter);
  const start=prepareBoard(purchased?.input||input,best?.prep);
  const steps=best?.steps||[],prefixes=[[]];
  const partial=[];
  for(const s of steps){
    if(s.rest.length<3)break;
    partial.push(s);
  }
  if(partial.length)prefixes.push(partial);
  const results=[],banned=new Set(input.exclude);
  const cache=new Map(),holes=new Set(origin.future.ideas.map(a=>a.letter));
  for(const prefix of prefixes){
    const left=prefix.at(-1)?.rest||rack;
    const board=start.board.map(r=>r.slice()),mods={...start.mods},cells={...start.rules?.cells};
    const next={...start.rules,cells};
    let fixed=0;
    for(const step of prefix){
      const [x,y]=cell(step.loc);
      if(step.host)mods[step.loc]=[...mods[step.loc]||[],step.word];
      else board[y][x]=step.word;
      if(step.properties)cells[step.loc]=step.properties;
      if(step.properties?.primary)next.primarySpent=true;
      fixed+=step.delta.points;
    }
    const locked=[...left].filter(ch=>ch==='?'||next.upgrades?.[ch]||holes.has(ch)).slice(0,4).join('');
    const keeps=new Set(['',locked]);
    const wild=left.replace(/[^?]/g,'');
    if(wild)keeps.add(wild);
    for(const pair of ['ER','RE','IN','ST','TH','AR','ON','AN']){
      if(left.includes(pair[0])&&left.includes(pair[1])){keeps.add(pair);break}
    }
    if(keeps.size===1)keeps.add([...left].sort((a,b)=>pts(b)-pts(a))[0]);
    const exclude=[...banned,...(input.repeat===false?prefix.map(s=>s.word):[])];
    const skip=new Set(exclude);
    const inventory=unusedInventory(start.inventory,prefix.filter(s=>s.inventory).map(s=>s.word));
    const rollout={...start,inventory,board,mods,rules:next,exclude,deep:false,strategy:{...start.strategy,combat:false}};
    const shared={},built=new Set(prefix.filter(s=>!s.host).map(s=>s.id));
    for(const keep of keeps){
      if(keep.length>=left.length)continue;
      let sum=0,squares=0;
      for(const draw of draws){
        yield;
        rollout.rack=keep+draw.slice(0,left.length-keep.length);
        // Cheap per-word screen before a greedy, legal placement rollout.
        // Keep words with relevant initials even on a large draw.
        const pool=[];
        for(const m of matchingRows(dict,rollout.rack,9,true)){
          if(!m){yield;continue}
          const [word,type]=m.row;
          if(skip.has(word)||type==='H'&&input.harvesters===false)continue;
          let rank=cache.get(word);
          if(rank===undefined){
            if(type==='T'||type==='H'){
              const s=buildStats(m.row,[],next,[],playProperties(next,undefined,word,type,false));
              rank=unitPoints(s,type==='H'?m.row[5]:null,input.goal||'balanced')+(holes.has(word[0])?1:0);
            }else rank=m.row[2]/58;
            rank/=Math.sqrt(word.length);
            cache.set(word,rank);
          }
          pool.push({m,rank});
        }
        pool.sort((a,b)=>b.rank-a.rank);
        const matches=pool.slice(0,12).map(a=>a.m).sort((a,b)=>a.row[0].length-b.row[0].length);
        const result=yield* searchRack(dict,rollout,()=>{},false,{matches,rollout:true,shared,built});
        const value=fixed+(result.score||0);
        sum+=value;squares+=value*value;
      }
      const mean=sum/samples;
      results.push({keep,left,plays:prefix.map(s=>({word:s.word,loc:s.loc,host:s.host,inventory:s.inventory})),mean,
        error:Math.sqrt(Math.max(0,squares/samples-mean*mean)/(samples-1))});
    }
  }
  const now=steps.reduce((sum,s)=>sum+s.delta.points,0);
  results.sort((a,b)=>b.mean-a.mean);
  const winner=results[0];
  return {...winner,samples,now,sets:results.length,recommend:winner.mean-winner.error>now};
}
