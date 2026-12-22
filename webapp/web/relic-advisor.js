// Relic Draft advisor. Ranks offered relics by what they would add to the
// current board and to the best next play, using the planner's own model.
const relicSummaries={
  AURAL:'Aura strength ×1.5',
  TOUGH:'Towers ×1.5 HP',
  FARSIGHTED:'+5 range for every building',
  ARMORED:'Towers +10 armor',
  CALLOUSED:'+1 armor per 35 HP',
  POETIC:'Semantic bonuses ×4',
  HARVESTING:'Harvesters work 1.65× faster',
  SKEWERING:'Towers with chain and pierce score extra',
  PRIMARY:'First tower each turn gets ×1.35 base stats',
  CLASSIST:'Class thresholds ×⅔',
  EXE:'Bonus squares ×4 instead of ×2',
  FANCY:'Speed +15% per letter worth 3 or more points',
  VULGAR:'Towers +15% damage per cursed building',
  OBSCENE:'Curse effect doubled',
  SAVED:'Permanent HP from healing',
  EXPERIENCED:'Permanent damage from kills',
  ESCALATING:'Damage grows with each attack this wave',
  RESOURCEFUL:'7% resource chance per hit, capped at 1,000 per wave',
  NOMADIC:'Move harvesters between resource nodes',
  EXCITED:'Harvesters +25% per resource node in reach',
};
const relicAdvice=(()=>{
  const KNOWN=Object.keys(relicSummaries);
  const now=()=>typeof performance!=='undefined'?performance.now():Date.now();
  const round=n=>Math.round(n*100)/100;
  const show=n=>(n>0?'+':'')+round(n);
  function context(env,rules){
    const model=strategyModel(env.dict,{board:env.board,rules,mods:env.equipped,bonuses:env.bonuses,strategy:env.strategy||{}});
    return boardPlans(env.board,env.dict,rules,env.equipped||{},false,model,env.bonuses);
  }
  // Each building's own value, the aura shift between buildings, the tactical
  // position and the next-turn forecast. None of these terms overlap.
  function boardValue(ctx){
    const state=ctx.state;
    if(!state)return 0;
    let total=state.position+(state.shift?.value||0)+(state.future?.points||0);
    state.units.forEach(u=>{if(u)total+=u.stats.value});
    return total;
  }
  // The value a single play adds to the team: a new building's own value plus
  // its change on existing buildings, or a modifier's estimated gain.
  function playValue(ctx,candidates){
    let value=0,word='';
    for(const row of candidates.places)for(const r of Object.values(ratePlacement(row,ctx))){
      const v=r.s.value+(r.p?.delta.value||0);
      if(v>value+1e-9){value=v;word=row[0]}
    }
    for(const row of candidates.mods){
      const fit=rateModifier(row,ctx);
      if(fit&&fit.gain>value+1e-9){value=fit.gain;word=row[0]}
    }
    return {value,word};
  }
  // Rank buildings cheaply in isolation under each rule set, then rate only the
  // leaders in place. A relic that favors a different word still gets it rated.
  function rackRows(env,all){
    const rows=[];
    if(all)for(const item of all){const row=env.dict.get(item.word);if(row)rows.push(row)}
    else if(env.rack)for(const {row} of matchingRows(env.rows||env.dict,env.rack))rows.push(row);
    return rows;
  }
  // CLASSIST mostly widens which rack buildings can reach a class on their own,
  // which the best single play can miss. Thresholds apply even when class
  // effects are left out of the point estimates.
  function classReach(rows,rules,rules2){
    const classes=(row,r)=>{
      const s=buildStats(row,[],r,[],playProperties(r,undefined,row[0],row[1],!r.primarySpent));
      return activeClasses(s,s.power,r);
    };
    let count=0,example='';
    for(const row of rows){
      if(row[1]!=='T'&&row[1]!=='H')continue;
      const before=classes(row,rules),fresh=classes(row,rules2).filter(c=>!before.includes(c));
      if(fresh.length&&!count++)example=row[0]+' → '+fresh[0];
    }
    return {count,example};
  }
  function shortlist(env,variants,rows){
    const towers=rows.filter(r=>r[1]==='T'||r[1]==='H'),picked=new Set();
    for(const rules of variants){
      const score=r=>buildStats(r,[],rules,[],playProperties(rules,undefined,r[0],r[1],!rules.primarySpent)).value;
      towers.map(r=>[score(r),r]).sort((a,b)=>b[0]-a[0]||(a[1][0]<b[1][0]?-1:1)).slice(0,6).forEach(([,r])=>picked.add(r));
    }
    const mods=rows.filter(r=>r[1]==='A'||r[1]==='Q').sort((a,b)=>b[2]-a[2]||(a[0]<b[0]?-1:1)).slice(0,4);
    return {places:[...picked],mods};
  }
  function classChanges(before,after,env){
    const gained=[],lost=[],width=env.board[0].length;
    (after.state?.units||[]).forEach((u,id)=>{
      if(!u)return;
      const old=before.state.units[id]?.stats.classes||[],loc=square(id%width,Math.floor(id/width)),word=env.board[Math.floor(id/width)][id%width];
      for(const cls of u.stats.classes)if(!old.includes(cls))gained.push({loc,word,cls});
      for(const cls of old)if(!u.stats.classes.includes(cls))lost.push({loc,word,cls});
    });
    return {gained,lost};
  }
  // Situations where a relic's modeled effect cannot show up yet.
  function caveats(relic,env,ctx){
    const rules=env.rules,units=(ctx.state?.units||[]).filter(Boolean).map(u=>u.stats);
    const cells=Object.values(rules.cells||{}),markers=Object.values(env.strategy?.markers||{});
    const towers=units.filter(s=>s.kind==='T').length,harvesters=units.length-towers;
    const notes=[];
    if(relic==='CLASSIST'&&!rules.advanced)return {modeled:false,notes:['Class modeling is off in Run settings.']};
    if(relic==='POETIC'&&!Object.keys(rules.semantic||{}).length)notes.push('Pays off only with semantic pairs. Your journal is empty.');
    if(relic==='EXE'&&!cells.some(c=>c.bonus))notes.push('No bonus squares are marked.');
    if(relic==='PRIMARY'&&rules.primarySpent)notes.push('PRIMARY is already spent this turn, so it helps from the next turn.');
    if((relic==='VULGAR'||relic==='OBSCENE')&&!cells.some(c=>c.curse))notes.push('No cursed buildings are marked.');
    if(relic==='OBSCENE'&&!markers.includes('enemy'))notes.push('Curses only count against marked enemy approaches.');
    if(relic==='EXCITED'&&!markers.some(k=>k==='wood'||k==='ore'||k==='crystal'))notes.push('No resource nodes are marked.');
    if(relic==='AURAL'&&!units.some(s=>s.auras.length))notes.push('No aura buildings on the board yet.');
    if((relic==='TOUGH'||relic==='ARMORED'||relic==='VULGAR')&&!towers)notes.push('Affects towers only. None are on the board.');
    if((relic==='HARVESTING'||relic==='EXCITED')&&!harvesters)notes.push('Affects harvesters only. None are on the board.');
    if(relic==='SKEWERING'&&!units.some(s=>s.power.chain&&s.power.pierce>0))notes.push('Needs a tower with both chain and pierce.');
    return {modeled:true,notes};
  }
  function explain(entry,changed){
    if(!entry.modeled)return 'No modeled effect: '+entry.notes[0];
    const gained=entry.classes.gained[0];
    const unlock=gained?(entry.classes.gained.length>1?'unlocks '+entry.classes.gained.length+' classes':'unlocks '+gained.cls+' on '+gained.word+' '+gained.loc):'';
    if(Math.abs(entry.score)<.005)return unlock?'Unlocks '+unlock.slice(8)+' with no modeled point gain':'No modeled gain yet'+(entry.notes[0]?': '+entry.notes[0]:' on this board or rack');
    const main=Math.abs(entry.board)>=Math.abs(entry.play)?
      (entry.board>0?'boosts ':'weakens ')+changed+(changed===1?' existing building':' existing buildings'):
      (entry.play>0?'improves':'weakens')+' your best next play'+(entry.word?', '+entry.word:'');
    return show(entry.score)+' pts: '+main+(unlock?' and '+unlock:'');
  }
  return function relicAdvice(offered,env,options={}){
    const start=now(),budget=options.budgetMs??120;
    // A rule set without slots would skip the strategy state the scores need.
    const rules={...env.rules,slots:env.rules?.slots??2},owned=rules.relics||[];
    const names=[...new Set((offered||[]).map(r=>String(r||'').trim().toUpperCase()))].filter(r=>KNOWN.includes(r)).slice(0,3);
    const fresh=names.filter(r=>!owned.includes(r));
    const variants=fresh.map(r=>({...rules,relics:[...owned,r]}));
    const base=context(env,rules);
    const baseline={board:boardValue(base),play:0};
    const rows=env.rack||options.all?rackRows(env,options.all):[];
    const candidates=rows.length?shortlist(env,[rules,...variants],rows):{places:[],mods:[]};
    let partial=false,basePlay={value:0,word:''};
    const canPlay=candidates.places.length+candidates.mods.length>0;
    if(canPlay&&now()-start<=budget){basePlay=playValue(base,candidates);baseline.play=basePlay.value}
    else if(canPlay)partial=true;
    let waveBase;
    function waves(rules,ctx){
      const field=ctx.strategy.field(ctx.state.units,true);
      return waveForecast({rules,board:env.board,strategy:env.strategy},field,field.effective).score;
    }
    const ranked=names.map(relic=>{
      if(owned.includes(relic))return {relic,score:0,board:0,play:0,classes:{gained:[],lost:[]},why:'Already owned',notes:['Already owned'],modeled:true,owned:true};
      const rules2=variants[fresh.indexOf(relic)],ctx=context(env,rules2);
      const {modeled,notes}=caveats(relic,env,base);
      let board=boardValue(ctx)-baseline.board;
      if(['SAVED','EXPERIENCED','ESCALATING','RESOURCEFUL'].includes(relic)){
        waveBase??=waves(rules,base);
        board+=waves(rules2,ctx)-waveBase;
        notes.push('Two-wave estimate for existing towers.');
      }
      if(relic==='NOMADIC'){
        for(const o of base.strategy.field(base.state.units,true).orders){
          const u=base.state.units[o.id];
          if(o.target==='Idle'&&u.kinds&&base.strategy.sites.some(id=>u.kinds.some(k=>base.strategy.accessible(id,k,u.stats.reach)))){
            board+=u.stats.harvest;notes.push('Can put the idle harvester at '+o.loc+' back to work.');
          }
        }
      }
      let play=0,word='';
      if(canPlay&&!partial&&now()-start<=budget){
        const next=playValue(ctx,candidates);
        play=next.value-basePlay.value;word=next.word;
      }else if(canPlay){
        partial=true;
        notes.push('Next-play effect not estimated (time budget).');
      }
      if(!canPlay)notes.push(env.rack?'No playable words from this rack.':'Add your rack to include the next play.');
      const changed=(ctx.state?.units||[]).filter((u,id)=>u&&Math.abs(u.stats.value-base.state.units[id].stats.value)>1e-6).length;
      const entry={relic,score:round(board+play),board:round(board),play:round(play),classes:classChanges(base,ctx,env),notes,modeled,owned:false,word};
      entry.why=explain(entry,changed);
      if(board&&['SAVED','EXPERIENCED','ESCALATING','RESOURCEFUL','NOMADIC'].includes(relic))
        entry.why=show(entry.score)+' pts · '+notes[0];
      if(relic==='CLASSIST'&&rows.length&&now()-start<=budget){
        const {count,example}=classReach(rows,rules,rules2);
        if(count){
          const reach=count+(count===1?' rack building reaches':' rack buildings reach')+' a class only with CLASSIST, such as '+example+'.';
          notes.unshift(reach);
          if(Math.abs(entry.score)<.005&&!entry.classes.gained.length)entry.why='No point gain on this play, but '+reach[0].toLowerCase()+reach.slice(1);
        }
      }
      delete entry.word;
      return entry;
    });
    ranked.sort((a,b)=>a.owned-b.owned||b.score-a.score||KNOWN.indexOf(a.relic)-KNOWN.indexOf(b.relic));
    return {ranked,baseline:{board:round(baseline.board),play:round(baseline.play)},partial};
  };
})();
