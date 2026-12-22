// Class Builder: current classes, near misses and exact one-move unlocks.
// Every suggestion is simulated with the planner's own stat model.
const classAdvisor=(()=>{
  const labels={hp:'HP',reach:'Range',speed:'Attack speed',amount:'Harvest amount',interval:'Harvest interval'};
  const label=k=>labels[k]||(typeof statName==='function'?statName(k):k);
  // Stat keys that can move each class requirement.
  const sources={hp:['toughness'],reach:['range','harvest_range'],speed:['attack_speed'],amount:['harvest_amount'],interval:['harvest_speed']};
  const clock=()=>typeof performance!=='undefined'?performance.now():Date.now();
  const round=n=>Math.round(n*100)/100;
  // With advanced modeling off the planner skips class effects, but the
  // thresholds still say which classes the game would grant.
  const classesOf=(s,rules)=>rules.advanced?s.classes:activeClasses(s,s.power,rules);
  function progressOf(c,s,scale){
    let sum=0;const missing=[];
    for(const [key,limit] of c.requirements){
      const have=s[key]??s.power[key]??0,need=key==='interval'?limit/scale:limit*scale;
      const met=key==='interval'?have<=need+1e-9:have+1e-9>=need;
      sum+=met?1:key==='interval'?need/have:Math.max(0,have/need);
      if(!met)missing.push({key,label:label(key),have:round(have),need:round(need)});
    }
    return {progress:sum/c.requirements.length,missing};
  }
  function existing(context,env,rules){
    const units=[],w=context.width;
    const at=id=>square(id%w,Math.floor(id/w));
    if(context.state){
      context.state.units.forEach((u,id)=>{if(u)units.push({id,loc:at(id),word:context.state.cells[id],stats:u.stats})});
      return units;
    }
    if(!env.board||!env.dict)return units;
    const lines=boardPlans(env.board,env.dict,rules,env.equipped||{},true,null,env.bonuses!==false);
    env.board.flat().forEach((cell,id)=>{
      if(!isPiece(cell)||rules.cells?.[at(id)]?.civilian)return;
      const k=at(id),row=env.dict.get(cell)||[cell,'T',5,1,4,100,1,[]];
      const mods=(env.equipped?.[k]||[]).map(m=>env.dict.get(m)).filter(Boolean);
      units.push({id,loc:k,word:cell,stats:buildStats(row,lines.filter(l=>l.ids.includes(id)),rules,mods,rules.cells?.[k])});
    });
    return units;
  }
  function classAdvice(context,all,env={},options={}){
    const limit=options.limit??6,budget=options.budgetMs??30;
    const rules=context?.rules||env.rules||{};
    const result={advanced:!!rules.advanced,classist:!!rules.relics?.includes('CLASSIST'),active:[],near:[],moves:[],partial:false};
    if(!context)return result;
    const scale=result.classist?2/3:1,units=existing(context,env,rules),base=new Map();
    const near=[];
    for(const u of units){
      const have=classesOf(u.stats,rules);
      base.set(u.id,{...u,classes:have});
      if(have.length)result.active.push({loc:u.loc,word:u.word,classes:have.slice()});
      for(const c of classRules){
        if(!c.kinds.includes(u.stats.kind)||have.includes(c.name))continue;
        const {progress,missing}=progressOf(c,u.stats,scale);
        if(!missing.length||progress<.5&&missing.length===c.requirements.length)continue;
        near.push({loc:u.loc,word:u.word,cls:c.name,progress,missing});
      }
    }
    near.sort((a,b)=>b.progress-a.progress||a.loc.localeCompare(b.loc)||a.cls.localeCompare(b.cls));
    result.near=near.slice(0,limit);

    const dict=env.dict||(env.rows&&new Map(env.rows.map(r=>[r[0],r])));
    if(!dict)return result;
    const start=clock(),over=()=>clock()-start>=budget&&(result.partial=true);
    const found=new Map(),w=context.width;
    const gained=(before,after)=>after.filter(c=>!before.includes(c));
    const lineText=p=>p.lines.length?' ('+p.lines.map(l=>l.word+' '+l.dir).join(' + ')+')':'';
    // Old buildings whose lines a placement changes may lose a class.
    const losses=p=>(p?.changes||[]).flatMap(([id,{stats}])=>{
      const b=base.get(id),lost=b?b.classes.filter(c=>!classesOf(stats,rules).includes(c)):[];
      return lost.length?[{loc:b.loc,word:b.word,classes:lost}]:[];
    });
    function add(move,loses=[]){
      const suffix=loses.map(l=>' · '+l.word+' at '+l.loc+' loses '+l.classes.join(' + ')).join('');
      move={...move,cls:move.classes[0],text:move.text+suffix,value:round(move.value),loses};
      const key=(move.kind==='place'?'new':move.target.loc)+'|'+move.classes.join('+');
      const old=found.get(key);
      if(!old||rank(move,old)<0)found.set(key,move);
    }
    const d=env.strategy?.director;
    function priority(move){
      if(!d)return move.value;
      const name=move.cls;
      const factor=['Heavy Armor','Thorns','Immortal','Main Tank','Support'].includes(name)?d.defense:
        ['Artillery','Chain Lightning','Specialist','Purgatory'].includes(name)?d.crowd:
        ['Speculator','Weightlifter'].includes(name)?d.growth:d.attack;
      return move.value+(factor-1)*Math.abs(move.value);
    }
    const rank=(a,b)=>b.classes.length-a.classes.length||priority(b)-priority(a)||a.text.localeCompare(b.text);

    // Modifiers, only on hosts with a free slot. Skip words that cannot
    // move any unmet requirement of a class this host could still gain.
    const mods=(all||[]).filter(i=>i.type==='A'||i.type==='Q');
    for(const host of context.hosts||[]){
      const b=base.get(host.id);
      if(!b)continue;
      const keys=new Set();
      for(const c of classRules){
        if(!c.kinds.includes(b.stats.kind)||b.classes.includes(c.name))continue;
        for(const {key} of progressOf(c,b.stats,scale).missing){
          for(const k of sources[key]||[key])keys.add(k);
          if(key==='armor'&&rules.relics?.includes('CALLOUSED'))keys.add('toughness');
        }
      }
      if(!keys.size)continue;
      for(const item of mods){
        const row=dict.get(item.word);
        if(!row||!(row[3].some(([k])=>keys.has(k))||[...item.word].some(ch=>keys.has(rules.upgrades?.[ch]?.stat))))continue;
        if(over())break;
        const properties=playProperties(rules,host.site,row[0],row[1],false);
        const s=buildStats(host.row,host.lines,rules,[...host.gear,row],properties);
        const after=classesOf(s,rules),gain=gained(b.classes,after);
        if(!gain.length)continue;
        const lost=b.classes.filter(c=>!after.includes(c));
        add({kind:'mod',word:item.word,loc:host.loc,target:{loc:host.loc,word:b.word},classes:gain,value:s.value-b.stats.value,
          text:'Attach '+item.word+' to '+b.word+' at '+host.loc+' → '+gain.join(' + ')},lost.length?[{loc:host.loc,word:b.word,classes:lost}]:[]);
      }
      if(result.partial)break;
    }

    const buildings=(all||[]).filter(i=>(i.type==='T'||i.type==='H')&&dict.has(i.word));
    const byInitial=new Map();
    for(const i of buildings){
      if(!byInitial.has(i.word[0]))byInitial.set(i.word[0],[]);
      byInitial.get(i.word[0]).push(i.word);
    }
    const fresh=word=>{
      const row=dict.get(word);
      return [row,playProperties(rules,undefined,row[0],row[1],!rules.primarySpent)];
    };
    // A line change depends only on the initial, so name the strongest
    // standalone building with that initial.
    const picks=new Map();
    const pick=letter=>{
      if(!picks.has(letter)){
        let best,value=-Infinity;
        for(const word of byInitial.get(letter)){
          const [row,props]=fresh(word),v=buildStats(row,[],rules,[],props).value;
          if(v>value){value=v;best=word}
        }
        picks.set(letter,best);
      }
      return picks.get(letter);
    };
    const placements=!context.full&&context.plans;
    if(placements&&!result.partial)for(const [letter,positions] of context.plans){
      if(!byInitial.has(letter))continue;
      for(const p of positions){
        if(!p.changes?.length)continue;
        if(over())break;
        const word=pick(letter),loc=square(p.x,p.y),loses=losses(p);
        for(const [id,{stats}] of p.changes){
          const b=base.get(id);
          if(!b)continue;
          const gain=gained(b.classes,classesOf(stats,rules));
          if(gain.length)add({kind:'line',word,loc,target:{loc:b.loc,word:b.word},classes:gain,value:p.delta.value,
            text:'Place '+word+' at '+loc+lineText(p)+' → '+b.word+' at '+b.loc+' gains '+gain.join(' + ')},loses);
        }
      }
      if(result.partial)break;
    }

    // New buildings that hold a class themselves, either on a neutral square
    // or where lines and square properties raise their stats.
    if(placements&&!result.partial){
      // Prefer a square that breaks no line. Otherwise take the cheapest
      // break and report any class it costs.
      const plainSpot=new Map();
      for(const [letter,positions] of context.plans){
        let spot;
        for(const p of positions){
          if(p.lines.length||rules.cells?.[square(p.x,p.y)])continue;
          if(!p.removed.length){spot=p;break}
          if(!spot||p.delta.value>spot.delta.value)spot=p;
        }
        plainSpot.set(letter,spot);
      }
      for(const word of buildings.map(i=>i.word)){
        if(over())break;
        const [row,props]=fresh(word),letter=word[0];
        const plain=buildStats(row,[],rules,[],props),own=classesOf(plain,rules);
        // Without a strategy state, a separate placement is always allowed.
        const spot=context.state?plainSpot.get(letter):null;
        if(own.length&&(spot||!context.state)){
          const loc=spot?square(spot.x,spot.y):null;
          add({kind:'place',word,loc,target:{loc,word},classes:own,value:plain.value+(spot?.delta.value||0),
            text:'Place '+word+(loc?' at '+loc:' on a separate open square')+' → '+own.join(' + ')},losses(spot));
        }
        for(const p of context.plans.get(letter)||[]){
          const site=rules.cells?.[square(p.x,p.y)];
          if(!p.lines.length&&!site)continue;
          const s=buildStats(row,p.lines,rules,[],site?playProperties(rules,site,row[0],row[1],!rules.primarySpent):props);
          const classes=classesOf(s,rules);
          if(!classes.length)continue;
          const loc=square(p.x,p.y);
          add({kind:'place',word,loc,target:{loc,word},classes,value:s.value+(p.delta?.value||0),
            text:'Place '+word+' at '+loc+lineText(p)+' → '+classes.join(' + ')},losses(p));
        }
      }
    }
    result.moves=[...found.values()].sort(rank).slice(0,limit);
    return result;
  }
  return {advise:classAdvice,label};
})();
function classAdvice(context,all,env,options){return classAdvisor.advise(context,all,env,options)}
function classRequirementLabel(key){return classAdvisor.label(key)}
