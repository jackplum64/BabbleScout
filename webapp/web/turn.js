// Raw stats come from completed buildings and active lines. Score also includes
// changes in the field and next-turn forecasts. Rack estimates only guide pruning.
function planTurn(dict,input,progress){
  const search=searchTurn(dict,input,progress);
  let step;
  do{step=search.next()}while(!step.done);
  return step.value;
}

// Each distinct remaining rack is a mixed-radix number. For example, with
// two As and one B, A costs 1 and B costs 3. Subtraction gives the next key.
// Use one estimator throughout a solve, independent of beam traversal order.
function* rackForecast(tiles,bags,deep,quick=false){
  const counts=tiles.counts,letters=[],prices=new Float64Array(27);
  for(let i=0;i<27;i++)if(counts[i])letters.push({i,words:[]});
  let scanned=0;
  for(const b of bags.values()){
    if(++scanned%1024===0)yield;
    for(const {i,words} of letters)if(i===26||b.mask&(1<<i)){
      words.push(b);
      prices[i]=Math.max(prices[i],b.base/b.word.length);
    }
  }
  // Put common letters in the low digits to minimize the number of tries.
  letters.sort((a,b)=>b.words.length-a.words.length);
  let size=1,work=0;
  const strides=new Float64Array(27);
  for(const {i,words} of letters){
    strides[i]=size;
    work+=size*counts[i]*words.length;
    size*=counts[i]+1;
  }
  if(quick||size>65536||work>(deep?8000000:3000000)){
    // Additive bound on standalone word budgets, discounted for unusable tiles.
    return {prices,estimate:value=>Math.max(0,value)*.83};
  }
  // Without blanks, each bag costs the same on every subrack. Assign a
  // bit to each physical tile so one subset test checks repeats too.
  let bits=0;
  for(const entry of letters){entry.offset=bits;bits+=counts[entry.i]}
  const fixed=!counts[26]&&bits<=31;
  if(fixed){
    const costs=new Map(),need=new Uint8Array(26);
    for(const entry of letters){
      const indexed=[];
      for(const b of entry.words){
        let item=costs.get(b);
        if(!item){
          need.fill(0);
          for(let j=0;j<b.word.length;j++)need[b.word.charCodeAt(j)-65]++;
          let mask=0,cost=0,used=0;
          for(const {i,offset} of letters){
            if(need[i]>counts[i])break;
            mask|=((1<<need[i])-1)<<offset;
            cost+=strides[i]*need[i];used+=need[i];
          }
          item={mask,cost,base:b.base,length:b.word.length,valid:used===b.word.length};
          costs.set(b,item);
        }
        if(item.valid)indexed.push(item);
      }
      entry.words=indexed;
    }
  }
  const best=new Float64Array(size),subset={counts:new Int8Array(27),mask:0};
  let tries=0;
  for(let key=1;key<size;key++){
    if(key%1024===0)yield;
    let length=0,pivot;
    subset.mask=0;
    for(const entry of letters){
      const i=entry.i,n=Math.floor(key/strides[i])%(counts[i]+1);
      subset.counts[i]=n;
      if(n){
        length+=n;
        pivot=entry;
        if(fixed)subset.mask|=((1<<n)-1)<<entry.offset;
        else if(i<26)subset.mask|=1<<i;
      }
    }
    if(length<3)continue;
    // Either leave one pivot tile unused or play a word containing it.
    let value=best[key-strides[pivot.i]];
    if(fixed)for(const b of pivot.words){
      if(++tries%8192===0)yield;
      if(b.length>length)break;
      if(!(b.mask&~subset.mask))value=Math.max(value,b.base+best[key-b.cost]);
    }
    else for(const b of pivot.words){
      if(++tries%8192===0)yield;
      if(b.word.length>length)break;
      const cost=tileCost(subset,b.word,b.mask,strides);
      if(cost>=0)value=Math.max(value,b.base+best[key-cost]);
    }
    best[key]=value;
  }
  return {prices:strides,estimate:key=>best[key],exact:true};
}

// Synchronous callers drain this iterator. The worker yields to incoming
// requests between batches without throwing away the loaded dictionary.
// A caller that listens for progress also gets one interim plan from a slow
// search, so the player sees a playable turn while the search continues.
function* searchTurn(dict,input,listener){
  const progress=listener||(()=>{});
  const result=yield* planDecisions(dict,input,progress,!!listener);
  // Report the ordinary plan immediately. A correction requires confirmation
  // and is never merged into the plans that can be applied to the current rack.
  if(!input.rackCandidates?.length)return result;
  const choices=[];
  input.rackCandidates.forEach((read,index)=>{
    const from=input.rack[index];
    if(!from||!read)return;
    for(const {letter,p} of read){
      if(letter!==from&&/^[A-Z]$/.test(letter)&&p>0&&p<=1)choices.push({index,from,letter,p});
    }
  });
  if(!choices.length)return result;
  progress({preview:result});
  const alternatives=[];let totalEvaluated=result.evaluated;
  for(const guess of choices.sort((a,b)=>b.p-a.p).slice(0,2)){
    yield;
    const {index,letter}=guess;
    const rack=input.rack.slice(0,index)+letter+input.rack.slice(index+1);
    const other=yield* planDecisions(dict,{...input,rack,deep:false,strategy:{...input.strategy,freeReroll:false}},()=>{});
    totalEvaluated+=other.evaluated;
    const plan=other.plans[0];
    alternatives.push({...guess,purchase:plan?.purchase,prep:plan?.prep,score:plan?.score??0,steps:plan?.steps.map(({word,loc,inventory})=>({word,loc,inventory}))||[]});
  }
  return {...result,totalEvaluated,alternatives};
}
function* searchRack(dict,input,progress,interim=false,branch={}){
  const started=performance.now();
  let previewed=false;
  const {rack,board,mods={},rules={},bonuses=true,goal='balanced',slots=2,existing=true,
    deep=false,repeat=true,exclude=[],harvesters=true}=input;
  const w=board[0].length,h=board.length;
  // Monte Carlo draws after the same prefix share the immutable starting
  // board, field geometry and stat caches. Only rack-dependent tables reset.
  const shared=branch.shared||{};
  const flat=shared.flat??=board.flat();
  const strategy=shared.strategy??=strategyModel(dict,input,branch.layout);
  const loc=i=>square(i%w,Math.floor(i/w));
  const dist=i=>Math.abs(i%w-(w-1)/2)+Math.abs(Math.floor(i/w)-(h-1)/2);
  const places=shared.places??=strategy.sites.slice().sort((a,b)=>dist(a)-dist(b));
  const zero=()=>({points:0,dps:0,hp:0,harvest:0,support:0,value:0});
  // Only accumulate the six fields in zero(), even for full unit records.
  function add(a,b,f=1){
    a.points+=f*b.points;a.dps+=f*b.dps;a.hp+=f*b.hp;
    a.harvest+=f*b.harvest;a.support+=f*b.support;a.value+=f*b.value;
    return a;
  }
  const cache=shared.cache??=twoGenerationCache(25000),banned=new Set(exclude);
  const lineKey=lines=>lines.map(l=>l.confidence===undefined?l.word:l.word+'@'+l.confidence).join(',');
  // Callers that reuse one line list may pass its key, built once.
  function unit(name,lines=[],gear=[],site,linesKey=lineKey(lines),matched){
    const key=name+'|'+linesKey+'|'+gear.join(',')+'|'+(site?JSON.stringify(site):'');
    const cached=cache.get(key);
    if(cached)return cached;
    const row=matched||dict.get(name)||[name,'T',5,1,4,100,1,[]];
    const s=buildStats(row,lines,rules,gear.map(g=>dict.get(g)),site);
    const kinds=row[1]==='H'?row[5]:null;
    const u={...zero(),points:unitPoints(s,kinds,goal)};
    for(const k in u)if(k!=='points')u[k]=s[k];
    u.stats=s;u.kinds=kinds;u.site=site;
    cache.set(key,u);return u;
  }
  const active=shared.active??=bonuses?boardPlans(board,dict,rules,mods,true):[];
  const origin=shared.origin?{...shared.origin,rack}:{cells:flat,lines:active,gear:flat.map((v,i)=>mods[loc(i)]||[]),units:[],steps:[],rack,total:zero()};
  origin.buildings??=flat.filter(isPiece).length-strategy.civilians.size;
  origin.firstTower=null;
  const primary=rules.relics?.includes('PRIMARY')&&!rules.primarySpent;
  const limited=state=>rules.buildingLimit>0&&state.buildings>=rules.buildingLimit;
  const knownPairs=Object.keys(rules.semantic||{});
  if(rules.advanced)knownPairs.push(...Object.keys(reportedPairs));
  const related=new Set(knownPairs.flatMap(pair=>pair.split(' ')));
  if(!shared.origin){
    flat.forEach((v,i)=>{
      if(!isPiece(v)||strategy.civilians.has(i))return;
      origin.units[i]=unit(v,active.filter(l=>l.ids.includes(i)),origin.gear[i],rules.cells?.[loc(i)]);
      add(origin.total,origin.units[i]);
    });
    Object.assign(origin,strategy.start(flat,origin.units));
    if(origin.shift)add(origin.total,origin.shift);
    shared.origin=origin;
  }
  const baseline=branch.baseline||origin;
  const words=[],bags=new Map(),tiles=rackTiles(rack),plain=new Map(),firstBuild=new Map();
  // Inventory copies are independent of the letter bag. In particular they
  // must never enter the rack forecast as words with zero tile cost.
  const inventory=[];
  if((input.strategy?.wave||1)===1&&!limited(origin)){
    for(const word of input.inventory||[]){
      const type=dict.get(word)?.[1];
      if(banned.has(word)||!(type==='T'||type==='H'&&harvesters))continue;
      inventory.push({word,type,c:word[0],inventory:true});
    }
  }
  origin.inventory=inventory;
  let evaluated=0;
  for(const match of branch.matches||matchingRows(dict,rack,rack.length,true)){
    if(!match){yield;continue}
    if(words.length&&words.length%256===0)yield;
    const {row,mask}=match,word=row[0];
    if(banned.has(word)||(!harvesters&&row[1]==='H'))continue;
    const mod=row[1]==='A'||row[1]==='Q';
    if(mod?!slots:limited(origin))continue;
    let base=row[2]/58;
    if(!mod){
      const u=unit(word,[],[],playProperties(rules,undefined,word,row[1],false),'',row);
      if(plain.size<4096)plain.set(word,u);
      base=u.points;
    }
    const item={word,mask,type:row[1],mod,c:word[0],base};
    words.push(item);
    const signature=match.bag??[...word].sort().join('');
    if(!bags.has(signature)||bags.get(signature).base<item.base)bags.set(signature,item);
  }
  if(!words.length&&!inventory.length&&!branch.prep)return {plans:[],evaluated:0,origin,strategy};
  const maxPlays=Math.floor(rack.length/3)+inventory.length;
  const {prices,estimate:future,exact}=yield* rackForecast(tiles,bags,deep,branch.rollout);
  const canDiscardEmpty=exact&&words.every(b=>b.base>0);
  // Tiles only run out, so a word playable from a rack was playable from the
  // rack it came from. Scan the parent's playable words when they are cached.
  const playable=twoGenerationCache(96);
  const sorted=left=>[...left].sort().join('');
  function* choices(left,from){
    const k=sorted(left);
    const cached=playable.get(k);
    if(cached)return cached;
    const source=from===undefined?words:playable.get(sorted(from))?.list||words;
    const groups=new Map(),available=rackTiles(left),list=[];
    let value=0,scanned=0,size=0;
    for(const ch of k)value+=prices[tileIndex(ch)];
    for(const b of source){
      if(b.word.length>left.length)break;
      if(++scanned%2048===0)yield;
      const cost=tileCost(available,b.word,b.mask,prices);
      if(cost<0)continue;
      list.push(b);
      const tail=left.length-b.word.length<3?0:future(value-cost);
      const initial=b.mod?'':b.c;
      if(!groups.has(initial))groups.set(initial,[]);
      groups.get(initial).push({...b,tail,priority:b.base+tail});
      size++;
    }
    for(const group of groups.values()){
      if(group.length>1024)yield;
      group.sort((a,b)=>b.priority-a.priority||b.base-a.base);
    }
    // Wildcard-heavy racks can have tens of thousands of choices each.
    const result={groups,list,rackValue:future(value)};
    if(size<=4096)playable.set(k,result);
    return result;
  }
  const crowded=!deep&&!!input.strategy?.combat&&(places.length>65||origin.buildings>=10);
  const quick=crowded||branch.light;
  let focused=false;
  let small=!branch.rollout&&rack.length<=8,estimate=0;
  const hostCount=existing?origin.buildings:0;
  // The exhaustive path estimates at most two plays. Even an empty rack
  // can have many placement permutations when it comes with buildings.
  if(inventory.length){
    const moves=(words.length+inventory.length)*Math.max(places.length,hostCount+1);
    small=!branch.rollout&&maxPlays<=2&&moves**maxPlays<=(quick?3000:deep?350000:60000);
  }else if(small)for(const a of words){
    const rest=remaining(rack,a.word),cost=a.mod?hostCount:places.length;
    estimate+=cost;
    if(cost&&rest.length>=3){
      const available=rackTiles(rest);
      for(const b of words){
        if(b.word.length>rest.length)break;
        if(tileCost(available,b.word,b.mask)>=0)estimate+=cost*(b.mod?hostCount+1:places.length);
      }
    }
    if(estimate>(quick?3000:deep?350000:60000)){small=false;break}
  }
  const stride=rules.gridStep||1,axes=shared.axes??=boardAxes(w,h,stride),effects=shared.effects??=new Map();
  const noLines=[];
  const blank=id=>({id,plus:noLines,minus:noLines,hint:0});
  function completions(pattern,letters){
    if(dict.matchingPattern)return dict.matchingPattern(pattern);
    const found=[];
    for(const a of letters){
      const word=pattern.replace('.',a);
      if(word.includes('.')){
        for(const b of letters){
          const second=word.replace('.',b);
          if(dict.has(second))found.push(second);
        }
      }else if(dict.has(word))found.push(word);
    }
    return found;
  }
  function* geometry(state,letters){
    if(!letters.length)return new Map();
    const available=state===origin||!state.steps.length?places:places.filter(i=>state.cells[i]==='.'&&footprintFree(state.cells,w,i,stride));
    let open=strategy.candidateSites(available,state.unitIds);
    if(branch.rollout&&open.length>8){
      const sample=new Set(open.slice(0,4));
      for(const id of open)if(cellRules.get(id)?.bonus)sample.add(id);
      for(const idea of origin.future.ideas)if(available.includes(idea.id))sample.add(idea.id);
      for(const id of state.unitIds)for(const d of [-stride,stride,-stride*w,stride*w]){
        if(sample.size<9&&available.includes(id+d))sample.add(id+d);
      }
      open=[...sample];
    }
    const focus=quick&&!small&&open.length>24?strategy.focusSites(open,state,branch.light?8:15):null;
    if(focus)focused=true;
    const spots=new Map(letters.map(c=>[c,[]]));
    if(!open.length)return spots;
    if(!bonuses){
      const sample=focus?open.filter(id=>focus.has(id)||cellRules.get(id)?.bonus):open;
      for(const c of letters)spots.set(c,strategy.tactical||stride===2?sample.map(blank):[blank(open[0])]);
      return spots;
    }
    const changes=new Map(),losses=new Map(),hint=new Map();
    for(const line of state.lines){
      const step=stride*(line.axis?1:w);
      for(const id of [line.ids[0]-step,line.ids.at(-1)+step]){
        if(state.cells[id]!=='.'||line.axis&&Math.floor(id/w)!==Math.floor(line.ids[0]/w))continue;
        if(!losses.has(id))losses.set(id,[]);
        losses.get(id).push(line);
      }
    }
    // Complete runs with one hole, and keep setups for runs with two holes.
    const filled=i=>isPiece(state.cells[i]);
    for(const [n,axis] of axes.entries()){
      if(!axis.some(filled))continue;
      yield;
      const horizontal=n<h*stride;
      for(let i=0;i<axis.length;i++){
        if(filled(axis[i-1]))continue;
        const holes=[];let pattern='';
        for(let j=i;j<axis.length&&j<i+15;j++){
          const id=axis[j],v=state.cells[id];
          if(v==='#'||v==='.'&&!footprintFree(state.cells,w,id,stride))break;
          if(v==='.')holes.push(id);
          if(holes.length>2)break;
          pattern+=v[0];
          if(pattern.length<3||filled(axis[j+1])||!holes.length)continue;
          if(holes.length===2&&(small||Math.floor(state.rack.length/3)+state.inventory.length<2))continue;
          const ids=holes.length===1?axis.slice(i,j+1):null;
          for(const rev of rules.mirrored?[false,true]:[false]){
            const query=rev?[...pattern].reverse().join(''):pattern;
            const a=rev?query.lastIndexOf('.'):query.indexOf('.');
            const b=rev?query.indexOf('.'):query.lastIndexOf('.');
            for(const word of completions(query,letters)){
              if(!spots.has(word[a])||!spots.has(word[b]))continue;
              const k=holes[0]+word[a];
              if(!ids){
                const other=holes[1]+word[b],value=.27+.055*word.length;
                hint.set(k,Math.max(hint.get(k)||0,value));
                hint.set(other,Math.max(hint.get(other)||0,value));
                continue;
              }
              if(!effects.has(word))effects.set(word,metaEffects(dict.get(word),rules.eloquent?.625:.5));
              if(!changes.has(k))changes.set(k,[]);
              changes.get(k).push(withLineConfidence({word,ids,axis:horizontal?1:0,dir:rev?(horizontal?'left':'up'):(horizontal?'across':'down'),effects:effects.get(word)},rules,w));
            }
          }
        }
      }
    }
    for(const c of letters){
      const moves=spots.get(c),preps=[];
      let safe;
      for(const id of open){
        const k=id+c,site={id,plus:changes.get(k)||noLines,minus:losses.get(id)||noLines,hint:hint.get(k)||0};
        if(focus&&!focus.has(id)&&!site.plus.length&&!cellRules.get(id)?.bonus){
          if(site.hint)preps.push(site);
          continue;
        }
        if(strategy.active||small||open.length<=8||site.plus.length)moves.push(site);
        else if(site.hint)preps.push(site);
        else if(!site.minus.length&&!safe)safe=site;
      }
      preps.sort((a,b)=>b.hint-a.hint||a.minus.length-b.minus.length);
      moves.push(...preps.slice(0,quick?2:deep?12:5));
      if(safe)moves.push(safe);
      if(!moves.length)for(const id of open)moves.push({...blank(id),minus:losses.get(id)||noLines});
    }
    return spots;
  }
  // A plain square has the same unbuffed stats everywhere. Position and
  // neighboring auras still go through the field model for each placement.
  // Squares with their own rules, by index, so scoring never formats a name.
  const cellRules=new Map();
  for(const key of Object.keys(rules.cells||{})){
    const [x,y]=cell(key);
    if(x>=0&&x<w&&y>=0&&y<h&&square(x,y)===key)cellRules.set(y*w+x,rules.cells[key]);
  }
  // Every word tried at a square in one state shares the line changes and the
  // neighbors they rebuild. Only the placed or modified building differs.
  const neighbors=new WeakMap();
  function siteChanges(state,site,mod){
    let shared=neighbors.get(site);
    if(shared)return shared;
    const {id,plus,minus}=site;
    const lines=mod?state.lines:state.lines.filter(l=>!minus.includes(l)).concat(plus);
    const affected=new Set([id]),others=[];
    for(const line of [...plus,...minus])for(const k of line.ids)affected.add(k);
    for(const k of affected){
      if(k!==id&&state.units[k])others.push([k,unit(state.cells[k],lines.filter(l=>l.ids.includes(k)),state.gear[k],state.units[k]?.site),state.units[k]]);
    }
    const own=lines.filter(l=>l.ids.includes(id));
    shared={lines,own,ownKey:lineKey(own),others};
    neighbors.set(site,shared);
    return shared;
  }
  function statChange(state,item,site){
    const {id,plus,minus}=site;
    if(!item.mod&&!plus.length&&!minus.length&&!cellRules.get(id)){
      const first=primary&&state.firstTower===null&&item.type==='T';
      const units=first?firstBuild:plain;
      const key=item.inventory?'@'+item.word:item.word;
      let u=units.get(key);
      if(!u){
        u=unit(item.word,[],[],playProperties(rules,undefined,item.word,item.type,first,item.inventory));
        units.set(key,u);
      }
      return {delta:add(zero(),u),lines:state.lines,changes:[[id,u]]};
    }
    const {lines,own,ownKey,others}=siteChanges(state,site,item.mod);
    // Keep the original summation order: the square first, then neighbors.
    const name=item.mod?state.cells[id]:item.word;
    const gear=item.mod?[...state.gear[id],item.word]:state.gear[id];
    const properties=playProperties(rules,state.units[id]?.site||cellRules.get(id),item.word,item.type,primary&&state.firstTower===null,item.inventory);
    const u=unit(name,own,gear,properties,ownKey),delta=add(zero(),u),changes=[[id,u]];
    if(state.units[id])add(delta,state.units[id],-1);
    for(const [k,next,old] of others){
      add(delta,next);
      if(old)add(delta,old,-1);
      changes.push([k,next]);
    }
    return {delta,lines,changes};
  }
  const rootMoves=branch.rollout?(shared.rootMoves??=twoGenerationCache(2048)):null;
  function evaluate(state,item,site){
    // Reroll draws repeatedly try the same word on the same starting
    // square. Only rack tails and two-hole hints depend on the draw.
    const key=rootMoves&&state===origin?(item.inventory?'@':'')+item.word+site.id:null;
    const known=key&&rootMoves.get(key);
    const more=item.tail||state.inventory.length>(item.inventory?1:0);
    if(known)return {state,item,site,...known,rank:known.score+item.tail+(more?site.hint:0)};
    const {delta,lines,changes}=statChange(state,item,site);
    evaluated++;
    const outlook=strategy.evaluate(state,site.id,item.word,changes,item.mod);
    if(outlook.shift&&outlook.shift!==state.shift){
      add(delta,outlook.shift);
      add(delta,state.shift,-1);
    }
    delta.points+=outlook.bonus;
    if(item.mod){
      delta.points-=slotCost(state.units[site.id].stats,state.cells[site.id],state.gear[site.id].length,slots,rules);
      if(delta.points<1e-9)return null;
    }
    const score=state.total.points+delta.points-origin.total.points;
    if(key)rootMoves.set(key,{lines,changes,delta,outlook,score});
    return {state,item,site,lines,changes,delta,outlook,score,rank:score+item.tail+(more?site.hint:0)};
  }
  function* shortlist(state,hosts){
    const {groups:available,rackValue}=yield* choices(state.rack,state.parentRack);
    const groups=new Map();
    const free=new Map();
    if(!limited(state))for(const item of state.inventory){
      if(repeat||!state.steps.some(s=>s.word===item.word))free.set(item.word,{...item,tail:rackValue});
    }
    for(const [c,list] of available){
      if(c?limited(state):!hosts.length)continue;
      const eligible=repeat&&!free.size?list:list.filter(a=>
        (!free.has(a.word)||rules.upgrades&&[...a.word].some(ch=>rules.upgrades[ch]))&&
        (repeat||!state.steps.some(s=>s.word===a.word)));
      if(eligible.length)groups.set(c,eligible);
    }
    // Keep every available building even when its initial has many stronger
    // rack matches. Geometry and the actual placement score are shared.
    const kept=[...free.values()];
    const letters=new Set([...groups.keys()].filter(Boolean));
    for(const item of kept)letters.add(item.c);
    const spots=yield* geometry(state,[...letters]);
    if(small)return {kept:kept.concat(...groups.values()),spots};
    const limit=branch.light?14:crowded?27:deep?140:56,perInitial=quick?1:deep?5:2;
    const modifiers=groups.get('')||[];
    kept.push(...modifiers.slice(0,limit));
    // A known affinity can make even a low-budget modifier decisive.
    if(related.size)for(let i=limit;i<modifiers.length;i++){
      if(related.has(modifiers[i].word))kept.push(modifiers[i]);
    }
    const ranked=[],reserved=new Set();
    for(const [c,group] of groups){
      if(!c||!spots.get(c).length)continue;
      // Estimate net line gain on the strongest standalone building. Include
      // lost lines and crossing effects, without changing cached rack scores.
      const completions=spots.get(c).filter(site=>site.plus.length);
      let bonus=0;
      if(completions.length){
        const strongest=group.reduce((a,b)=>a.base>=b.base?a:b);
        for(const site of completions){
          bonus=Math.max(bonus,statChange(state,strongest,site).delta.points-strongest.base);
        }
        // The same board bonus cannot reorder two words with the same initial.
        // Protect cheap finishers and words that leave a strong second play.
        reserved.add(strongest);
        reserved.add(group.reduce((a,b)=>a.word.length<=b.word.length?a:b));
        reserved.add(group.reduce((a,b)=>a.tail>=b.tail?a:b));
      }
      for(let i=0;i<Math.min(group.length,limit);i++){
        if(i<perInitial)reserved.add(group[i]);
        ranked.push({item:group[i],priority:group[i].priority+bonus});
      }
    }
    ranked.sort((a,b)=>b.priority-a.priority||b.item.base-a.item.base);
    for(const {item} of ranked.slice(0,limit))reserved.add(item);
    kept.push(...reserved);
    return {kept,spots};
  }
  const label=l=>l.word+' '+l.dir;
  function advance(p){
    const {state,item,site,lines,changes,delta}=p;
    const cells=state.cells.slice(),gear=state.gear.slice(),units=state.units.slice();
    const id=site.id,host=item.mod?cells[id]:'',rest=item.inventory?state.rack:remaining(state.rack,item.word);
    let inventory=state.inventory;
    if(item.inventory){
      inventory=inventory.slice();
      inventory.splice(inventory.findIndex(b=>b.word===item.word),1);
    }
    if(host)gear[id]=gear[id].concat(item.word);else cells[id]=item.word;
    for(const [k,u] of changes)units[k]=u;
    const firstTower=state.firstTower??(primary&&item.type==='T'?id:null);
    const step={id,loc:loc(id),host,properties:units[id].site,word:item.word,type:item.type,rest,delta,added:site.plus.map(label),lost:site.minus.map(label)};
    if(item.inventory)step.inventory=true;
    const unitIds=host?state.unitIds:[...state.unitIds,id].sort((a,b)=>a-b);
    return {parentRack:state.rack,inventory,buildings:state.buildings+Number(!host),firstTower,shift:p.outlook.shift,position:p.outlook.position,future:p.outlook.future,previews:new Map(),placements:new Map(),cells,gear,units,unitIds,rack:rest,steps:state.steps.concat(step),lines,total:add({...state.total},delta)};
  }
  const signature=steps=>steps.map(s=>s.word).sort().join(',');
  const wins=new Map(),beam=branch.rollout?1:branch.light?4:crowded?12:deep?72:24;
  function finalists(limit){
    const pool=[...wins.values()],chosen=new Set();
    for(const [key,n] of [['score',Math.ceil(limit*.6)],['growth',Math.ceil(limit*.2)],['defense',limit]]){
      pool.sort((a,b)=>b[key]-a[key]);
      let remaining=n;
      for(const entry of pool)if(!chosen.has(entry)){
        chosen.add(entry);
        if(chosen.size===limit||!--remaining)break;
      }
      if(chosen.size===limit)break;
    }
    return [...chosen];
  }
  // Against an unholdable wave every play can lose ground. The least bad
  // complete play is kept so the player still sees how to limit the damage.
  let leastBad;
  function record(p,alternative=false){
    if(p.score<=0){
      if(strategy.contested&&!alternative&&(!leastBad||p.score>leastBad.score))leastBad=p;
      return;
    }
    const key=[...p.state.steps.map(s=>s.word),p.item.word].sort().join(',')+(alternative?'@alt':'');
    if(p.score<=(wins.get(key)?.score||0)+1e-9)return;
    // Most winners are displaced before the final cut. Rank from the
    // delta and copy the board only for finalists or the next layer.
    const s=add({...p.state.total},p.delta);
    wins.set(key,{key,score:p.score,move:p,growth:p.score+2.4*s.harvest+2*p.outlook.future.points,
      defense:p.score+s.hp/230+s.dps/38+s.support-s.harvest});
    if(wins.size>100){
      const top=finalists(30);
      wins.clear();for(const v of top)wins.set(v.key,v);
    }
  }
  const tag=l=>l.ids.join(',')+label(l);
  const changed=(a,b)=>a.filter(l=>!b.some(t=>tag(l)===tag(t))).map(l=>({label:label(l),ids:l.ids,confidence:l.confidence,effects:describeEffects(l.effects)}));
  const classes=field=>field.orders.flatMap(o=>o.classes.map(c=>o.loc+' · '+c));
  let initial;
  function summary(preview=false){
    if(branch.rollout){
      let score=0;
      for(const p of wins.values())score=Math.max(score,p.score);
      return {score,evaluated};
    }
    if(!wins.size&&leastBad&&!preview){
      const state=advance(leastBad),s=state.total;
      wins.set('',{key:'',score:leastBad.score,state,fallback:true,growth:leastBad.score,defense:leastBad.score+s.hp/230+s.dps/38});
    }
    initial??=rules.advanced?classes(branch.baseField||strategy.field(origin.units,true)):[];
    const previous=baseline.lines;
    const finalistsHere=preview?[...wins.values()].sort((a,b)=>b.score-a.score).slice(0,3):finalists(15);
    if(!preview&&branch.prep?.to)finalistsHere.push({state:origin,score:0});
    function describe({move,state=advance(move),score,fallback}){
      const field=strategy.field(state.units,true),final=classes(field);
      const delta=add({...state.total},baseline.total,-1);
      const setupPoints=state.future.points-baseline.future.points,fieldPoints=state.position-baseline.position;
      const before=origin.total.points-baseline.total.points+origin.position-baseline.position+origin.future.points-baseline.future.points;
      delta.points=score+before;
      if(preview)delete field.effective;
      return {
        field,ideas:state.future.ideas,extension:state.future.extension,spine:state.future.spine||0,
        equity:state.future.equity?.points||0,
        unlocked:final.filter(c=>!initial.includes(c)),lostClasses:initial.filter(c=>!final.includes(c)),
        setupPoints,fieldPoints,before,score:delta.points,delta,steps:state.steps,rest:state.rack,...(fallback?{fallback}:{}),
        added:changed(state.lines,previous),removed:changed(previous,state.lines)
      };
    }
    const plans=finalistsHere.map(describe);
    // An offline observer can inspect survivors of the beam before the
    // branch cut. Never materialize rejected boards in the live worker.
    if(input.inspectSearch&&!preview){
      const kept=new Set(finalistsHere);
      input.inspectSearch.branch(input,plans,[...wins.values()].filter(v=>!kept.has(v)).map(describe),
        {purchase:branch.purchase,prep:branch.prep,navigate:strategy.navigate});
    }
    return {plans,evaluated,small:small&&!strategy.sampled,sampled:strategy.sampled||focused,...(preview?{}:{origin,strategy})};
  }
  let layer=[origin];
  const compare=(a,b)=>b.rank-a.rank||b.score-a.score;
  for(let depth=0;layer.length&&depth<maxPlays;depth++){
    const frontier=[],forecasts=new Map();
    // Only retain previews until the last sibling with the same initials.
    // Most layer states are unique, especially on the larger boards.
    if(depth&&input.strategy?.lookahead)for(const state of layer){
      const key=state.steps.filter(s=>!s.host).map(s=>s.id+s.word[0]).join('');
      const sibling=forecasts.get(key);
      if(sibling)state.previews=sibling;
      else forecasts.set(key,state.previews);
    }
    forecasts.clear();
    for(const state of layer){
      yield;
      const hosts=[];
      if(slots)for(const i of state.unitIds){
        if((existing||flat[i]==='.'||branch.built?.has(i))&&state.gear[i].length<(state.units[i].stats.curse?Math.min(slots,1):slots))hosts.push(blank(i));
      }
      const {kept,spots}=yield* shortlist(state,hosts),local=[];
      for(const a of kept){
        const moves=[],moreBuildings=state.inventory.length>(a.inventory?1:0);
        const tilesLeft=state.rack.length-(a.inventory?0:a.word.length);
        const extend=moreBuildings||tilesLeft>=3&&(!canDiscardEmpty||a.tail);
        const cap=deep?6:3;
        let best,alt;
        for(const site of a.mod?hosts:spots.get(a.c)){
          const p=evaluate(state,a,site);
          if(evaluated%128===0)yield;
          if(!p)continue;
          if(!best||p.score>best.score){alt=best;best=p}
          else if(!alt||p.score>alt.score)alt=p;
          if(!extend)continue;
          if(small){local.push(p);continue}
          // Stable top-k by rank (including hints), independently of the
          // two highest actual scores retained for the simulator.
          let j=moves.length;
          if(j===cap&&compare(p,moves[j-1])>=0)continue;
          if(j===cap)j--;
          while(j&&compare(p,moves[j-1])<0){moves[j]=moves[j-1];j--}
          moves[j]=p;
        }
        if(!best)continue;
        record(best);
        if(input.strategy?.combat&&alt)record(alt,true);
        if(moves.length)local.push(...moves);
      }
      // A retained winning move only needs the parent board and totals.
      // The root can still be reused by later rollout searches.
      if(depth){state.previews=null;state.placements=null}
      if(small)frontier.push(...local);
      else frontier.push(...local.sort(compare).slice(0,beam*2));
    }
    const seen=new Set(),diversity=new Map(),next=[],reserve=[];
    let advanced=0;
    for(const p of frontier.sort(compare)){
      if(++advanced%128===0)yield;
      const state=advance(p);
      const key=state.steps.map(s=>s.id+(s.inventory?'@':'=')+s.word).sort().join('|')+(primary?'@'+state.firstTower:'');
      if(seen.has(key))continue;
      seen.add(key);
      const sig=signature(state.steps),n=diversity.get(sig)||0;
      if(!small&&n>=(deep?5:3))reserve.push(state);
      else{next.push(state);diversity.set(sig,n+1)}
      if(!small&&next.length>=beam)break;
    }
    layer=next.concat(reserve.slice(0,Math.max(0,beam-next.length)));
    // Every recorded plan is complete and legal. Show the best so far once
    // when the search is slow and another depth is still to come.
    if(interim&&!previewed&&wins.size&&layer.length&&depth+1<maxPlays&&performance.now()-started>=400){
      previewed=true;
      progress({depth:depth+1,evaluated,preview:{...summary(true),partial:true}});
    }else progress({depth:depth+1,evaluated});
  }
  return summary();
}
