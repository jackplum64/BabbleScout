// The enemy roster is a scenario, not a read of game internals.
// All timers are in tenths of a second. No random rolls in combat.
const waveTargets=['Nearest','Strongest','Weakest'];
function waveTemplate(config,number){
  const horde=['chess','math'].includes(config.faction);
  const endless=config.endless||config.overtime;
  const level=endless?Math.min(6,number):number;
  const count=Math.min(24,(horde?11:5)+Math.floor(level*1.5));
  const boss=config.tier==='boss'||config.overtime||(!config.tier||config.tier==='auto')&&number%4===0;
  const ramp=1+.16*(number-1);
  return Array.from({length:count},(_,i)=>{
    const tier=!i&&boss?3:(!i&&config.tier==='mini'||boss&&i===2)?2:i%(horde?3:5)===1?1:0;
    const hp=(35+14*number)*[1,2,4,9][tier];
    return {tier,hp,armor:Math.max(0,config.enemyArmor??Math.floor(level*.8)+tier*2),
      spawn:i*(horde?2:4),speed:tier>1?.085:.12,
      attack:(config.laneDamage||380)/38*ramp*(1+tier*.35)};
  });
}
const resourceProc=hits=>Math.min(1000,.07*hits);
// A pierce shot continues along the line from the tower through its target:
// within .45 tiles of that ray, ahead of the tower and within its reach.
function inRay(t,target,e,reach){
  const ux=target.x-t.x,uy=target.y-t.y,l=Math.hypot(ux,uy);
  if(!l)return false;
  const rx=e.x-t.x,ry=e.y-t.y,along=(rx*ux+ry*uy)/l;
  return along>0&&along<=reach&&Math.abs(rx*uy-ry*ux)/l<=.45;
}
const hitDamage=(damage,armor)=>Math.max(0,damage-armor);
const shredArmor=(armor,base,shred,shredder)=>Math.max(shredder?0-base:Math.min(0,armor),armor-shred);
const prepHealth=(hp,max,heal,seconds)=>hp>0?Math.min(max,hp+.3*max+10*seconds*heal):0;
function waveTarget(enemies,x,y,range,mode){
  let best=null,distance=Infinity;
  for(const e of enemies){
    if(e.hp<=0)continue;
    const d=(x-e.x)**2+(y-e.y)**2;
    if(d>range*range)continue;
    const better=!best?1:mode==='Strongest'?e.tier-best.tier:mode==='Weakest'?best.tier-e.tier:0;
    if(!best||better>0||!better&&d<distance){best=e;distance=d}
  }
  return best;
}
function waveForecast(input,field,units,navigate,coarse){
  const search=waveTrials(input,field,units,navigate,coarse);
  let step;
  do{step=search.next()}while(!step.done);
  return step.value;
}
// The worker can check for edits between targeting trials. Synchronous
// advisor and test calls drain the same iterator above.
// Optional coarse screen for the shortlist: {dt,waves}. It replays the same
// rules in steps of dt tenths of a second, simulates the first wave only when
// waves is 1, never tries other targeting orders, and leaves the field's
// orders untouched. Without it every line below behaves exactly as before.
function* waveTrials(input,field,units,navigate,coarse){
  const dt=coarse?Math.max(1,Math.round(coarse.dt||1)):1,coarseWaves=coarse?coarse.waves||1:2;
  const {rules={},strategy:config={},board}=input;
  const width=board[0].length,step=rules.gridStep||1,wave=config.wave||1;
  const x=id=>(id%width)/step,y=id=>Math.floor(id/width)/step;
  const entries=field.paths.map(p=>({x:x(p.from),y:y(p.from),route:p.via?p:null}));
  for(const from of field.unreachable||[])entries.push({x:x(from),y:y(from),unreachable:true});
  const assumed=!entries.length;
  if(navigate===undefined&&entries.some(e=>e.route))navigate=laneRouter(input);
  if(!entries.length)entries.push({x:-2,y:(board.length-1)/2/step});
  const relic=name=>rules.relics?.includes(name);
  const saved=relic('SAVED'),escalating=relic('ESCALATING'),experienced=relic('EXPERIENCED');
  const resourceful=relic('RESOURCEFUL'),curseScale=relic('OBSCENE')?.02:.01;
  const ray=typeof tacticalWeights==='function'?tacticalWeights(input.weights,wave).rayPierce:0;
  const roster=[waveTemplate(config,wave),...(coarseWaves>1?[waveTemplate(config,wave+1)]:[])];
  const towers=field.orders.map(o=>{
    const s=units[o.id].stats,p=s.power,has=name=>s.classes.includes(name);
    const start=(rules.cells?.[o.loc]?.hpPercent??100)/100;
    return {id:o.id,loc:o.loc,x:x(o.id),y:y(o.id),s,p,initial:s.hp*start,guard:o.guard,
      thorns:has('Thorns'),immortal:has('Immortal'),shredder:has('Shredder'),sniper:has('Sniper'),
      artillery:has('Artillery'),purgatory:has('Purgatory'),freeze:has('Freezerburn'),
      shatter:has('Shatter'),lightning:has('Chain Lightning'),front:o.front,
      heal:s.auras.find(a=>a.key==='heal_aura'),burn:s.auras.find(a=>a.key==='burn_aura'),
      chill:s.auras.find(a=>a.key==='slow_aura'),crit:p.crit?1.1+.007*p.crit:1};
  });
  const dist=(a,b)=>(a.x-b.x)**2+(a.y-b.y)**2;
  for(const t of towers){
    t.healers=towers.filter(a=>a!==t&&a.heal&&dist(t,a)<=a.heal.radius**2);
    t.protector=towers.find(a=>a.id===t.guard);
  }
  const byId=new Map(towers.map(t=>[t.id,t]));
  // Follow the same bends used in placement scoring. Once a target falls,
  // choose again from the enemy's position, not its original entry.
  function acquire(e){
    if(navigate){
      let route=e.route;
      e.route=null;
      if(!route||!byId.get(route.to)?.hp){
        const col=Math.max(0,Math.min(width-1,Math.round(e.x*step)));
        const row=Math.max(0,Math.min(board.length-1,Math.round(e.y*step)));
        route=navigate(row*width+col,towers.filter(t=>t.hp>0).map(t=>t.id));
      }
      if(!route)return null;
      e.via=route.via;e.leg=1;
      return byId.get(route.to);
    }
    let best=Infinity,target=null;
    for(const t of towers)if(t.hp>0){
      const d=dist(t,e);
      if(d<best){target=t;best=d}
    }
    return target;
  }
  function advance(e,target){
    let remaining=e.speed*dt*(e.slow?.55:1);
    while(remaining>0){
      const bend=e.via&&e.leg<e.via.length-1;
      const dx=(bend?x(e.via[e.leg]):target.x)-e.x,dy=(bend?y(e.via[e.leg]):target.y)-e.y;
      const d=Math.sqrt(dx*dx+dy*dy);
      if(bend&&d<=remaining){
        e.x+=dx;e.y+=dy;remaining-=d;e.leg++;continue;
      }
      const move=Math.min(remaining,bend?d:Math.max(0,d-1))/(d||1);
      e.x+=dx*move;e.y+=dy*move;break;
    }
  }
  const healers=towers.filter(t=>t.healers.length);
  const emitters=towers.filter(t=>t.burn||t.chill||t.purgatory);
  const modes=field.orders.map(o=>waveTargets.includes(o.target)?o.target:'Nearest');
  let differences;
  const firing=towers.map((t,i)=>i).filter(i=>towers[i].s.shots)
    .sort((i,j)=>priority(towers[j])-priority(towers[i]));
  function priority(t){return t.s.effectiveDps+(t.s.curse||t.p.armor_shred?100:0)}
  const healRate=t=>t.healers.reduce((sum,a)=>sum+(a.hp>0?a.heal.strength:0),0);
  function recover(t,amount){
    if(t.hp<=0||t.hp>=t.max)return;
    const n=Math.min(t.max-t.hp,amount);
    t.hp+=n;
    if(saved&&t.s.kind==='T'){
      t.recovered+=n;
      t.max=t.s.hp+2*Math.floor(t.recovered/10);
    }
  }
  let tick=0,frontMin=null;
  function hurt(t,n,boss){
    if(t.hp<=0)return;
    const guard=t.protector;
    if(guard?.hp>0){
      guard.hp=Math.max(0,guard.hp-n*.8*(boss&&guard.immortal?.34:1));
      if(!guard.hp)guard.fell=tick;
      n*=.2;
    }
    t.hp=Math.max(0,t.hp-n*(boss&&t.immortal?.34:1));
    if(!t.hp)t.fell=tick;
    for(const u of [t,guard])if(u?.front&&frontMin!==null)frontMin=Math.min(frontMin,u.hp/u.max);
  }
  function runWave(index){
    let hits=0,kills=0,spawn=0,total=0,bossHp=0,bossLeft=0;
    const enemies=[],template=roster[index];
    const initialCount=towers.filter(t=>t.hp>0).length;
    // Diagnostics for tuning only. None of these change the score.
    let dealtTotal=0,wasted=0,early=0,breaches=0;
    const front=towers.filter(t=>t.front&&t.hp>0);
    frontMin=front.length?Math.min(...front.map(t=>t.hp/t.max)):null;
    for(const t of towers){t.cool=0;t.damage=0;t.attacks=0;t.start=t.hp;t.fell=undefined}
    function strike(t,e,n){
      const raw=n*(1+e.curse),dealt=Math.min(e.hp,raw);
      wasted+=raw-dealt;dealtTotal+=dealt;
      if(!e.contact)early+=dealt;
      e.hp-=dealt;t.damage+=dealt;
      if(e.hp>0)return;
      kills++;
      if(experienced&&t.s.kind==='T')t.xp+=.5;
      if(config.faction==='exploding'||config.exploding){
        for(const a of towers)if(dist(a,e)<=1.15**2)hurt(a,2,false);
      }
    }
    function shoot(t,e,factor){
      const {s,p}=t;
      hits++;
      let damage=(s.damage+t.xp+(escalating?t.attacks*.75:0))*t.crit*factor;
      if(t.sniper&&e.tier)damage*=2;
      if(t.artillery)damage*=1+Math.min(1,Math.sqrt(dist(t,e))/s.reach);
      if(t.shatter&&e.slow>0)damage*=3.5;
      strike(t,e,hitDamage(damage,e.armor));
      if(p.armor_shred)e.armor=shredArmor(e.armor,e.base,p.armor_shred,t.shredder);
      if(s.curse){e.curse=Math.max(e.curse,s.curse*curseScale);e.timer=50}
      if(p.slow)e.slow=12;
      if(p.stun)e.stun=Math.max(e.stun,Math.min(12,Math.ceil(p.stun/40)));
      if(p.knockback&&e.tier<2){
        const push=Math.min(.8,p.knockback/40)/Math.max(.1,Math.sqrt(dist(t,e)));
        e.target=null;
        e.x+=(e.x-t.x)*push;e.y+=(e.y-t.y)*push;
      }
    }
    for(tick=0;tick<220&&kills<template.length;tick+=dt){
      while(spawn<template.length&&template[spawn].spawn<=tick){
        const e=template[spawn];
        const entry=entries[spawn%entries.length];
        enemies.push({tier:e.tier,hp:e.hp,max:e.hp,armor:e.armor,base:e.armor,speed:e.speed,attack:e.attack,
          x:entry.x,y:entry.y,route:entry.route,unreachable:entry.unreachable,target:null,via:null,leg:0,
          contact:false,curse:0,timer:0,slow:0,stun:0,next:0});
        total+=e.hp;
        if(e.tier>=2)bossHp+=e.hp;
        spawn++;
      }
      for(const t of healers)if(t.hp>0)recover(t,healRate(t)*.1*dt);
      for(const e of enemies){
        if(e.hp<=0)continue;
        if(e.timer){e.timer=Math.max(0,e.timer-dt);if(!e.timer)e.curse=0}
        if(e.slow)e.slow=Math.max(0,e.slow-dt);
        let blocked=false;
        for(const a of emitters){
          if(a.hp<=0)continue;
          const d=dist(a,e);
          if(a.chill&&d<=a.chill.radius**2)e.slow=2;
          if(a.purgatory&&d<=Math.max(a.burn?.radius||0,a.heal?.radius||0)**2)blocked=true;
          if(a.burn&&d<=a.burn.radius**2){
            strike(a,e,a.burn.strength*.1*dt*(a.freeze&&e.slow?3:1));
            if(e.hp<=0)break;
          }
        }
        if(e.hp<=0)continue;
        if(!blocked&&(config.healing||config.faction==='healing'))e.hp=Math.min(e.max,e.hp+.004*e.max);
        if(e.unreachable)continue;
        if(e.stun){e.stun=Math.max(0,e.stun-dt);continue}
        if(!e.target||e.target.hp<=0)e.target=acquire(e);
        const target=e.target;
        if(!target){e.unreachable=true;continue}
        if(dist(target,e)>1.00001){
          advance(e,target);
        }else if(e.next<=tick){
          if(!e.contact){e.contact=true;breaches++;e.next=tick}
          const percent=config.overtime&&e.tier===3?.12*target.max:0;
          hurt(target,hitDamage(e.attack,target.s.armor)+percent,e.tier>=2);
          if(target.thorns)strike(target,e,10);
          e.next=Math.max(e.next+10,tick+11-dt);
        }
      }
      for(const i of firing){
        const t=towers[i];
        if(t.hp<=0)continue;
        if(t.cool>0){t.cool-=dt;if(t.cool>0)continue}
        const {s,p}=t;
        // A coarse step may owe more than one shot. At dt 1 this runs once.
        for(let owed=0;owed<dt;owed++){
          const target=waveTarget(enemies,t.x,t.y,s.reach,modes[i]);
          if(!target){t.cool=0;break}
          // An alternate order can only change a deterministic replay if
          // it selects a different enemy on at least one actual shot.
          if(!coarse)for(let k=0;k<waveTargets.length;k++){
            if((differences[i]&(1<<k))||modes[i]===waveTargets[k])continue;
            if(waveTarget(enemies,t.x,t.y,s.reach,waveTargets[k])!==target)differences[i]|=1<<k;
          }
          t.cool+=10/s.shots;
          shoot(t,target,1);
          let multi=Math.round(p.multishot||0),chain=Math.round(p.chain||0),pierce=Math.round(p.pierce||0);
          if(multi||chain||pierce||p.splash)for(const other of enemies){
            if(other===target||other.hp<=0)continue;
            const d=dist(target,other);
            if(multi&&dist(t,other)<=s.reach**2){multi--;shoot(t,other,1)}
            else if(p.splash&&d<=Math.max(1,p.splash*.3)**2)shoot(t,other,.75);
            else if(chain&&d<=9){chain--;shoot(t,other,t.lightning?1:.65)}
            else if(pierce&&(ray?inRay(t,target,other,s.reach):d<=4)){pierce--;shoot(t,other,.8)}
          }
          t.attacks++;
          if(t.cool>0)break;
        }
      }
      if(!towers.some(t=>t.hp>0))break;
    }
    // Unspawned units count as untouched on a wipe.
    let left=0;
    for(const e of enemies){left+=e.hp;if(e.tier>=2)bossLeft+=e.hp}
    for(let j=spawn;j<template.length;j++){
      const e=template[j];total+=e.hp;left+=e.hp;
      if(e.tier>=2){bossHp+=e.hp;bossLeft+=e.hp}
    }
    const number=wave+index;
    let doomed;
    if(config.destroyTop&&[4,8,12].includes(number)){
      for(const t of towers)if(t.s.kind==='T'&&t.damage>(doomed?.damage||0))doomed=t;
      if(doomed)doomed.hp=0;
    }
    const remaining=towers.filter(t=>t.hp>0).length;
    const lost=initialCount-remaining;
    const units=towers.map(t=>({loc:t.loc,end:t.hp,damage:t.damage,max:t.max,xp:t.xp,
      fell:t.fell===undefined?undefined:t.fell/10}));
    const prep=towers.map(t=>prepHealth(t.hp,t.max,healRate(t),config.prepSeconds??5));
    towers.forEach((t,i)=>{
      recover(t,prep[i]-t.hp);
      units[i].start=t.start;units[i].next=t.hp;
      if(saved&&config.trackRelics){units[i].nextMax=t.max;units[i].savedGain=t.max-t.s.hp}
    });
    const resources=resourceful?resourceProc(hits):0;
    const clear=kills===template.length;
    // A dead collector costs the building and its future income. The static
    // field already discounts initial contact but cannot see a chain of losses.
    const lostIncome=field.paths.length?towers.reduce((sum,t)=>sum+(t.start>0&&!t.hp?t.s.harvest:0),0):0;
    const score=4*(1-left/total)+(bossHp?2*(1-bossLeft/bossHp):0)+(clear?2-tick/220:0)
      -(remaining?0:2)-.8*lost-2*lostIncome-(doomed?Math.min(12,doomed.s.value*.85):0)
      +towers.reduce((sum,t)=>sum+(t.front?.65:.12)*t.hp/t.max+t.xp*t.s.shots/60+(t.max-t.s.hp)/250,0);
    const telemetry={overkillRatio:dealtTotal+wasted?wasted/(dealtTotal+wasted):0,
      preContactDamageShare:dealtTotal?early/dealtTotal:0,frontlineMinHpPct:frontMin===null?null:100*frontMin,laneBreaches:breaches};
    return {number,count:template.length,kills,clear,seconds:tick/10,lost,units,hits,resources,score,doomed:doomed?.loc,telemetry};
  }
  function simulate(){
    differences=new Uint8Array(towers.length);
    for(const t of towers){t.hp=t.initial;t.max=t.s.hp;t.recovered=0;t.xp=0}
    const first=runWave(0),second=roster[1]?runWave(1):{score:0,units:[]};
    const survival=first.score+(config.director?.final||!roster[1]?0:.55*second.score);
    return {first,second,survival,score:survival+(config.director?.final?0:first.resources/12),assumed,differences};
  }
  let best=simulate();
  // Bounded coordinate descent. Try the two other orders against identical
  // spawns, keeping the winning order before testing the next tower.
  if(!coarse)for(const i of firing.filter(i=>best.first.units[i].damage||best.second.units[i].damage).slice(0,input.deep?firing.length:2)){
    const original=modes[i],alternatives=best.differences[i];
    let chosen=original;
    for(let k=0;k<waveTargets.length;k++)if(alternatives&(1<<k)){
      yield;
      const mode=waveTargets[k];
      modes[i]=mode;
      const trial=simulate();
      if(trial.score>best.score+1e-8){best=trial;chosen=mode}
    }
    modes[i]=chosen;
  }
  delete best.differences;
  if(!coarse)for(const i of firing){
    const order=field.orders[i];
    order.target=modes[i];
    order.reason=(best.first.units[i].damage?'Wave estimate · '+fmt(best.first.units[i].damage)+' damage':'No projected damage')+
      (order.front?' · front line':'')+(order.guard!==undefined?' · guarded':'');
  }
  return best;
}
