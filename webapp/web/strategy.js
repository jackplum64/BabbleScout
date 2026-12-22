// Scores are changes from the original position. Raw building stats stay separate.
const resources=['wood','ore','crystal'];
// Per-lane caches live beside the geometry, not on it, so plans that carry
// lane geometry stay structured-cloneable for the planner worker.
const laneParts=new WeakMap();
const economyCosts={rack:[50,100,200,400,540,729],harvest:[50,150,300,600,1200,2400],
  letters:[8,16,32,64,86,117],reroll:[0,1,2,4,8,16]};
// Weights of the coupled tactical terms. A number is constant. A pair
// [first, eighth] interpolates by wave and holds after wave 8, so word equity
// tapers while lane lethality ramps up. input.weights overrides any entry;
// the optional Game Director adjusts selected terms after interpolation.
const WEIGHTS={
  killbox:[.8,1.3],   // concave credit for lane damage against the lane's wave HP
  breach:[.35,.8],    // squared shortfall of a lane that cannot kill its share
  mix:.35,            // single-target and area damage overlapping on one segment
  hordeArea:1,        // splash and burn targets per hit against a horde faction
  pierceAlign:.5,     // pierce share scaled by collinearity with the lane
  funnel:[.2,.35],    // extra lanes consolidated onto one surviving contact
  frontline:.22,      // value protected downstream of a durable frontliner
  auraOpen:[.3,.12],  // open buildable room around a support aura
  equity:[.5,0],      // cold-start word equity, until about a dozen pieces
  runway:.06,cohesion:.1,hooks:.08,
  equityPieces:6,     // buildings by which cold-start equity has faded out
  contactRadius:2.5,  // tiles: contacts this close share splash and burn
  crowdExempt:1,      // units covering a contact skip its crowding cost
  pressureScale:1,    // lane damage grows with the wave's enemy count, ramp and tiers
  seeds:1,            // terrain chokepoints, meeting points and runways as sites
  focusGrow:1,        // focus squares around the previous step of a turn
  spatialFinalists:1, // distinct contacts and centroids among the finalists
  rayPierce:1,        // combat pierce travels along the shot, not radially
  pressureAuras:1,    // useful healing and armor after Main Tank redirects
  thresholds:1,       // income that finishes a purchase
  letterGrade:1,      // future utility of a purchased upgrade
  standoff:.65,greenZone:.42, // opening contacts and protected nodes
  hordeStandoff:.18,hordeGreenZone:.2,
  density:1,gaps:.42, // sample density and diminishing area/pierce coverage
  // Retired terms, kept so an A/B run or the tuner can bring them back.
  splitFront:0,contactOverlap:0,contactHp:350,legacyFront:0
};
// The scoring before the coupled terms. tests/tactics.cjs checks that these
// weights reproduce the earlier plans.
const LEGACY_WEIGHTS={...WEIGHTS,killbox:0,breach:0,mix:0,pierceAlign:0,funnel:0,auraOpen:0,equity:0,
  pressureAuras:0,thresholds:0,letterGrade:0,standoff:0,greenZone:0,hordeStandoff:0,hordeGreenZone:0,density:0,gaps:0,
  crowdExempt:0,pressureScale:0,seeds:0,focusGrow:0,spatialFinalists:0,rayPierce:0,splitFront:.55,contactOverlap:1,legacyFront:1};
function tacticalWeights(overrides,wave=1){
  const t=Math.max(0,Math.min(1,((wave||1)-1)/7)),out={};
  for(const [k,v] of Object.entries({...WEIGHTS,...overrides}))out[k]=Array.isArray(v)?v[0]+(v[1]-v[0])*t:+v;
  return out;
}
// The trainer writes only these continuous preferences. Never tune game
// mechanics, legal moves, search limits or the combat referee.
const trainingKeys=['killbox','breach','mix','pierceAlign','funnel','frontline','auraOpen','equity',
  'runway','cohesion','hooks','hordeArea','standoff','greenZone','hordeStandoff','hordeGreenZone',
  'gaps','thresholds','letterGrade'];
const responseKeys=['defense','attack','growth','crowd','threshold'];
function readTrainingPolicy(data){
  const valid=(v,lo,hi)=>Number.isFinite(v)&&v>=lo&&v<=hi;
  const weights={},responses={};
  if(data?.version!==1||data.adaptive!==true)throw Error('Expected a Game Director policy from train.cjs.');
  for(const key of trainingKeys){
    const base=WEIGHTS[key],v=data.weights?.[key];
    const check=(n,b)=>valid(n,b*.75,b*1.3);
    const ok=Array.isArray(base)?Array.isArray(v)&&v.length===base.length&&base.every((b,i)=>check(v[i],b)):check(v,base);
    if(!ok)throw Error('Missing or out-of-range weight for '+key+'.');
    weights[key]=v;
  }
  for(const key of responseKeys){
    const v=data.responses?.[key];
    if(!valid(v,.6,1.65))throw Error('Missing or out-of-range response for '+key+'.');
    responses[key]=v;
  }
  return {version:1,adaptive:true,weights,responses};
}
// Re-evaluate the whole run once, before comparing purchases or placements.
// Use only information available before this turn. In particular a branch
// cannot increase its own score by changing the weights used to judge it.
function gameDirector(dict,{strategy:c={},board,mods={},rules={},bonuses=true,goal='balanced'}){
  if(!c.adaptive||goal!=='balanced')return null;
  const wave=c.wave||1,left=c.endless||c.overtime?Infinity:Math.max(0,(c.waveTotal||8)-wave);
  const automatic=!c.tier||c.tier==='auto';
  const boss=c.overtime||c.tier==='boss'||automatic&&wave%4===0;
  const soon=automatic&&left>0&&wave%4===3;
  const horde=['chess','math'].includes(c.faction);
  const entries=Object.values(c.markers||{}).filter(k=>k==='enemy').length;
  const lines=bonuses?boardPlans(board,dict,rules,mods,true):[];
  let dps=0,area=0,hp=0,damaged=false;
  for(let y=0;y<board.length;y++)for(let x=0;x<board[y].length;x++){
    const name=board[y][x];
    if(!isPiece(name))continue;
    const key=square(x,y),site=rules.cells?.[key],row=dict.get(name);
    if(site?.civilian||!row||row[1]!=='T')continue;
    const id=y*board[0].length+x;
    const s=buildStats(row,lines.filter(l=>l.ids.includes(id)),rules,(mods[key]||[]).map(w=>dict.get(w)),site);
    const health=(site?.hpPercent??100)/100;
    hp+=s.hp*health;
    if(health<.6)damaged=true;
    dps+=s.effectiveDps;
    if(s.power.chain||s.power.splash||s.power.burn_aura)area+=s.effectiveDps;
  }
  // A conservative screening estimate. The finalist simulations still
  // handle actual paths, attack timing, armor, auras and target choice.
  const coverage=12*dps/waveHealth(c,wave);
  const reserve=hp/(Math.max(1,entries)*(c.laneDamage||380)*wavePressure(c,wave));
  const danger=damaged||!!entries&&wave>1&&(coverage<.9||reserve<.25);
  const safe=!!entries&&!danger&&coverage>1.35&&reserve>.5;
  const final=left===0,areaGap=horde&&!boss&&(!dps||area/dps<.25);
  const risk=final||danger?1:boss?.85:soon?.5:safe?-.5:0;
  // The offline tuner can vary response strength independently of the
  // underlying scoring weights. Keep live adjustments within ±20%.
  const factor=(amount,key)=>1+Math.max(-.2,Math.min(.2,amount*(c.responses?.[key]??1)));
  const defense=factor(.2*risk,'defense'),attack=factor(boss||soon?.2:.12*risk,'attack');
  const growth=final?0:factor(-.18*risk+(safe&&left>=3?.1:0),'growth');
  const crowd=factor(areaGap?.2:boss?-.15:0,'crowd');
  const income={},near=[];
  for(const [kind,cost] of [['wood',Math.min(economyCosts.rack[c.rackLevel||0]??Infinity,
    economyCosts.harvest[c.harvestLevel||0]??Infinity)],['crystal',economyCosts.letters[c.letterLevel||0]]]){
    const short=cost-(c.stock?.[kind]||0);
    const close=short>0&&short<=(kind==='wood'?10:2);
    if(close&&c.autoEconomy&&!final)near.push(Math.ceil(short)+' '+kind+' to upgrade');
    income[kind]=close&&!final?factor(.2,'threshold'):growth;
  }
  const reasons=[final?'Final wave':boss?'Boss wave':soon?'Boss next wave':'',
    damaged?'Damaged towers':danger?'Low defense margin':safe?'Room to invest':'',
    areaGap?'Horde needs area damage':'',c.margin?'Recent losses · lane pressure +'+Math.round(100*c.margin)+'%':'',...near].filter(Boolean);
  return {final,defense,attack,growth,crowd,income,
    reason:reasons.join(' · ')||'Balanced opening and expansion'};
}
function runPriority(director,stat){
  if(!director)return 1;
  if(stat.includes('harvest'))return director.growth;
  if(['armor','toughness','hp','heal_aura','armor_buff_aura'].includes(stat))return director.defense;
  if(['splash','chain','burn_aura'].includes(stat))return director.crowd;
  return director.attack;
}
// Mirrors waveTemplate in combat.js, which may not be loaded here.
function waveHealth(config={},number=config.wave||1){
  const horde=['chess','math'].includes(config.faction),endless=config.endless||config.overtime;
  const level=endless?Math.min(6,number):number,count=Math.min(24,(horde?11:5)+Math.floor(level*1.5));
  const boss=config.tier==='boss'||config.overtime||(!config.tier||config.tier==='auto')&&number%4===0;
  let total=0;
  for(let i=0;i<count;i++){
    const tier=!i&&boss?3:(!i&&config.tier==='mini'||boss&&i===2)?2:i%(horde?3:5)===1?1:0;
    total+=(35+14*number)*[1,2,4,9][tier];
  }
  return total;
}
// Enemy attack in a wave relative to wave 1 of the standard faction, from
// the attack, ramp and tier multipliers of waveTemplate in combat.js. The
// lane damage setting describes a wave 1 lane; later waves hit harder.
function wavePressure(config={},number=config.wave||1){
  const sum=(config,number)=>{
    const horde=['chess','math'].includes(config.faction),endless=config.endless||config.overtime;
    const level=endless?Math.min(6,number):number,count=Math.min(24,(horde?11:5)+Math.floor(level*1.5));
    const boss=config.tier==='boss'||config.overtime||(!config.tier||config.tier==='auto')&&number%4===0;
    let total=0;
    for(let i=0;i<count;i++){
      const tier=!i&&boss?3:(!i&&config.tier==='mini'||boss&&i===2)?2:i%(horde?3:5)===1?1:0;
      total+=(1+.16*(number-1))*(1+tier*.35);
    }
    return total;
  };
  return sum(config,number)/sum({},1);
}
// Impassable cells: annotated walls, or unmarked blocked squares.
function solidCells(input){
  const {board,strategy={}}=input,w=board[0].length,solid=new Uint8Array(w*board.length);
  if(strategy.walls){
    for(const id of strategy.walls)solid[id]=1;
  }else board.forEach((row,y)=>row.forEach((c,x)=>{
    if(c==='#'&&!strategy.markers?.[square(x,y)])solid[y*w+x]=1;
  }));
  return solid;
}
// One shortest-path tree per entry. Trees depend on terrain alone because
// the first building reached ends an approach. Changing the set of towers
// only requires comparing their distances, even inside a deep search.
function laneRouter(input){
  const {board,rules={}}=input;
  const w=board[0].length,h=board.length,n=w*h,step=rules.gridStep||1;
  const solid=solidCells(input);
  if(!solid.includes(1))return null;
  const trees=twoGenerationCache(32);
  function tree(from){
    const cached=trees.get(from);
    if(cached)return cached;
    const cost=new Float64Array(n).fill(Infinity),prev=new Int32Array(n).fill(-1);
    const heap=[],place=new Int32Array(n).fill(-1);
    function lower(id,d,parent){
      cost[id]=d;prev[id]=parent;
      let i=place[id]<0?heap.length:place[id];
      while(i){
        const p=(i-1)>>1;
        if(cost[heap[p]]<=d)break;
        heap[i]=heap[p];place[heap[i]]=i;i=p;
      }
      heap[i]=id;place[id]=i;
    }
    lower(from,0,-1);
    while(heap.length){
      const id=heap[0],last=heap.pop();
      if(heap.length){
        let i=0;
        while(i*2+1<heap.length){
          let k=i*2+1;
          if(k+1<heap.length&&cost[heap[k+1]]<cost[heap[k]])k++;
          if(cost[last]<=cost[heap[k]])break;
          heap[i]=heap[k];place[heap[i]]=i;i=k;
        }
        heap[i]=last;place[last]=i;
      }
      const x=id%w,y=Math.floor(id/w);
      for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
        if(x+dx<0||x+dx>=w||y+dy<0||y+dy>=h)continue;
        const next=id+dy*w+dx;
        if(solid[next]||dx&&dy&&(solid[id+dx]||solid[id+dy*w]))continue;
        const d=cost[id]+(dx&&dy?Math.SQRT2:1);
        if(d<cost[next])lower(next,d,id);
      }
    }
    const result={cost,prev,paths:new Map()};
    trees.set(from,result);return result;
  }
  const route=(from,ids)=>{
    const {cost,prev,paths}=tree(from);
    let to=-1,d=Infinity;
    for(const id of ids)if(cost[id]<d){d=cost[id];to=id}
    if(to<0)return null;
    if(paths.has(to))return paths.get(to);
    // Keep bends, dropping intermediate points on each straight segment.
    const via=[to];
    let delta=0;
    for(let id=to;id!==from;id=prev[id]){
      if(delta&&delta!==id-prev[id])via.push(id);
      delta=id-prev[id];
    }
    via.push(from);via.reverse();
    const path={from,to,length:d/step,via};
    path.samples=laneSamples(w,path,step);
    paths.set(to,path);return path;
  };
  route.tree=tree;
  return route;
}
// Equal distances along the actual route. Stop one footprint before center.
function laneSamples(w,{from,to,length,via},stride){
  const route=via||[from,to],out=[];
  let i=1,walked=0;
  const end=Math.max(0,(length??Math.hypot(to%w-from%w,Math.floor(to/w)-Math.floor(from/w))/stride)*stride-stride);
  for(let j=0;j<=8;j++){
    const at=end*j/8;
    for(;;){
      const a=route[i-1],b=route[i],x=a%w,y=Math.floor(a/w);
      const dx=b%w-x,dy=Math.floor(b/w)-y,len=Math.hypot(dx,dy);
      if(walked+len<at&&i+1<route.length){walked+=len;i++;continue}
      const t=len?(at-walked)/len:0;
      out.push({x:x+t*dx,y:y+t*dy});break;
    }
  }
  return out;
}
// Static terrain fields, built once per model and never inside the search.
// Each field is a flat typed array over the board. Distances are in tiles.
// clearance: steps to the nearest impassable cell or the map edge.
// betweenness, approachX/Y: shortest routes from every entry to a grid of
// interior sites, counting traffic and the mean direction of travel.
// runwayH/V: contiguous buildable squares through a cell along each axis.
// auraOpen: open or built ground within 2.5 tiles. flank: the busiest narrow corridor
// cell beside a site. meet: closeness to the farthest entry.
// Traffic, flank, meet and auraOpen are scaled to [0,1].
function analyzeTerrain(input,sites,enemies,router,nodes){
  const {board,rules={}}=input,w=board[0].length,h=board.length,n=w*h,stride=rules.gridStep||1;
  const solid=solidCells(input),legal=new Uint8Array(n);
  for(const id of sites)legal[id]=1;
  const scale=a=>{
    let top=0;
    for(let i=0;i<n;i++)if(a[i]>top)top=a[i];
    if(top>0)for(let i=0;i<n;i++)a[i]/=top;
    return a;
  };
  const clearance=new Float32Array(n).fill(Infinity),queue=new Int32Array(n);
  let head=0,tail=0;
  for(let id=0;id<n;id++)if(solid[id]){clearance[id]=0;queue[tail++]=id}
  for(let id=0;id<n;id++){
    const x=id%w,y=(id-x)/w;
    if(!solid[id]&&(!x||!y||x===w-1||y===h-1)){clearance[id]=1;queue[tail++]=id}
  }
  while(head<tail){
    const id=queue[head++],x=id%w,d=clearance[id]+1;
    if(x>0&&d<clearance[id-1]){clearance[id-1]=d;queue[tail++]=id-1}
    if(x<w-1&&d<clearance[id+1]){clearance[id+1]=d;queue[tail++]=id+1}
    if(id>=w&&d<clearance[id-w]){clearance[id-w]=d;queue[tail++]=id-w}
    if(id+w<n&&d<clearance[id+w]){clearance[id+w]=d;queue[tail++]=id+w}
  }
  for(let id=0;id<n;id++)clearance[id]/=stride;
  const runwayH=new Float32Array(n),runwayV=new Float32Array(n);
  const buildable=id=>legal[id]||isPiece(board[(id-id%w)/w][id%w]);
  boardAxes(w,h,stride).forEach((axis,a)=>{
    const out=a<h*stride?runwayH:runwayV;
    for(let i=0;i<axis.length;){
      if(!buildable(axis[i])){i++;continue}
      let j=i;
      while(j<axis.length&&buildable(axis[j]))j++;
      for(let k=i;k<j;k++)out[axis[k]]=j-i;
      i=j;
    }
  });
  const near=(id,radius,visit)=>{
    const cx=id%w,cy=(id-cx)/w,r=Math.floor(radius);
    for(let y=Math.max(0,cy-r);y<=Math.min(h-1,cy+r);y++)for(let x=Math.max(0,cx-r);x<=Math.min(w-1,cx+r);x++){
      if((x-cx)**2+(y-cy)**2<=radius*radius)visit(y*w+x);
    }
  };
  // Ground is open or built land. Occupancy must not change auraOpen, since
  // a board rescored after a move has to agree with the search.
  const ground=new Uint8Array(n);
  board.forEach((row,y)=>row.forEach((c,x)=>{if(c==='.'||isPiece(c))ground[y*w+x]=1}));
  const auraOpen=new Float32Array(n);
  for(let id=0;id<n;id++)if(ground[id])near(id,2.5*stride,k=>{auraOpen[id]+=ground[k]});
  scale(auraOpen);
  // Routes to roughly 48 evenly spaced sites stand in for every placement.
  const spacing=Math.max(1,Math.ceil(Math.sqrt(w*h/48))),buckets=new Map();
  for(const id of sites){
    const x=id%w,y=(id-x)/w,key=Math.floor(y/spacing)*w+Math.floor(x/spacing);
    const d=(x%spacing-spacing/2)**2+(y%spacing-spacing/2)**2;
    if(!buckets.has(key)||d<buckets.get(key).d)buckets.set(key,{id,d});
  }
  const betweenness=new Float32Array(n),approachX=new Float32Array(n),approachY=new Float32Array(n);
  const visit=(id,dx,dy)=>{
    const l=Math.hypot(dx,dy)||1;
    betweenness[id]++;approachX[id]+=dx/l;approachY[id]+=dy/l;
  };
  const trees=router?enemies.map(from=>router.tree(from)):null;
  enemies.forEach((from,e)=>{
    const fx=from%w,fy=(from-fx)/w;
    for(const {id:to} of buckets.values()){
      if(trees){
        const {cost,prev}=trees[e];
        if(!Number.isFinite(cost[to]))continue;
        for(let id=to;id!==from;){
          const p=prev[id];
          if(p<0)break;
          visit(id,id%w-p%w,(id-id%w)/w-(p-p%w)/w);
          id=p;
        }
      }else{
        const tx=to%w,ty=(to-tx)/w,steps=Math.max(Math.abs(tx-fx),Math.abs(ty-fy));
        for(let s=1;s<=steps;s++)visit(Math.round(fy+(ty-fy)*s/steps)*w+Math.round(fx+(tx-fx)*s/steps),tx-fx,ty-fy);
      }
    }
  });
  for(let id=0;id<n;id++){
    const l=Math.hypot(approachX[id],approachY[id]);
    if(l){approachX[id]/=l;approachY[id]/=l}
  }
  scale(betweenness);
  const choke=new Float32Array(n);
  for(let id=0;id<n;id++)if(betweenness[id])choke[id]=betweenness[id]/(1+clearance[id]);
  scale(choke);
  const flank=new Float32Array(n),meet=new Float32Array(n);
  for(const id of sites){
    let best=0;
    near(id,1.5*stride,k=>{if(k!==id&&choke[k]>best)best=choke[k]});
    flank[id]=best;
    if(enemies.length<2)continue;
    let worst=0;
    enemies.forEach((from,e)=>{
      const d=trees?trees[e].cost[id]:Math.hypot(id%w-from%w,(id-id%w)/w-(from-from%w)/w);
      worst=Math.max(worst,d);
    });
    if(Number.isFinite(worst))meet[id]=1/(1+worst/stride);
  }
  scale(meet);
  // Include occupied ground so a fresh recount sees the same anchor map.
  // Use walking distance for "behind" and physical distance for protection.
  const standoff=new Float32Array(n),greenZoneValue=new Float32Array(n);
  let bunching=0,corridor=0,approaches=0;
  if(enemies.length){
    if(!nodes){
      nodes=[];
      for(const [key,kind] of Object.entries(input.strategy?.markers||{}))if(resources.includes(kind)){
        const [x,y]=cell(key);
        nodes.push({id:y*w+x,remaining:rules.cells?.[key]?.nodeRemaining});
      }
    }
    const direct=(a,b)=>Math.hypot(a%w-b%w,Math.floor(a/w)-Math.floor(b/w))/stride;
    const walk=(e,id)=>trees?trees[e].cost[id]/stride:direct(enemies[e],id);
    for(let id=0;id<n;id++)if(ground[id]){
      let closest=Infinity;
      for(let e=0;e<enemies.length;e++){
        const d=walk(e,id);
        if(!Number.isFinite(d))continue;
        closest=Math.min(closest,d);
        // A direct approach has a chord as long as its walk. Walls and
        // short runs reduce the fraction of a shot that can pierce a line.
        corridor+=Math.min(1,d/5)*(trees?direct(enemies[e],id)/d:1);
        bunching+=Math.max(0,1-clearance[id]/3);
        approaches++;
      }
      // Roughly 0.7–1.0 of a typical 5.32-tile range. Longer approaches
      // remain useful, but a spawn-adjacent tower gets no buffer credit.
      standoff[id]=Math.max(0,Math.min(1,(closest-1)/2.8,1-(closest-5.32)/8));
    }
    for(const node of nodes)if(node.remaining!==0){
      const distances=enemies.map((_,e)=>walk(e,node.id));
      if(!distances.every(Number.isFinite))continue;
      near(node.id,4*stride,id=>{
        if(ground[id]&&distances.every((d,e)=>d>walk(e,id)))greenZoneValue[id]++;
      });
    }
  }
  return {clearance,betweenness,approachX,approachY,runwayH,runwayV,auraOpen,choke,flank,meet,
    standoff,greenZoneValue,bunching:bunching/(approaches||1),corridor:corridor/(approaches||1)};
}
// Letter statistics of 3 to 8 letter dictionary words, once per dictionary:
// pair[a*26+b] for adjacent letters, gap[a*26+b] for one letter between,
// both log-scaled to [0,1], and util[a] for each letter's share.
const letterTables=new WeakMap();
function letterStats(dict){
  let t=letterTables.get(dict);
  if(t)return t;
  const pair=new Float64Array(676),gap=new Float64Array(676),util=new Float64Array(26);
  const count=(at,length)=>{
    for(let j=0;j<length;j++){
      const a=at(j);
      util[a]++;
      if(j+1<length)pair[a*26+at(j+1)]++;
      if(j+2<length)gap[a*26+at(j+2)]++;
    }
  };
  if(dict.index?.letters){
    const {letters,starts,ranges}=dict.index;
    for(let id=ranges[3];id<ranges[9];id++){
      const end=starts[id+1];
      for(let j=starts[id];j<end;j++){
        const a=letters[j];
        util[a]++;
        if(j+1<end)pair[a*26+letters[j+1]]++;
        if(j+2<end)gap[a*26+letters[j+2]]++;
      }
    }
  }else for(const word of dict.keys()){
    if(word.length>=3&&word.length<=8&&/^[A-Z]+$/.test(word))count(j=>word.charCodeAt(j)-65,word.length);
  }
  for(const a of [pair,gap]){
    const top=Math.log1p(Math.max(...a));
    for(let i=0;i<676;i++)a[i]=top?Math.log1p(a[i])/top:0;
  }
  const most=Math.max(...util);
  for(let i=0;i<26;i++)util[i]=most?util[i]/most:0;
  t={pair,gap,util,hookTable:new Float64Array(27**4).fill(NaN)};
  letterTables.set(dict,t);
  return t;
}
// Estimate meta-word gain on a typical member of each role. Cache the
// unmodified stats once per ruleset, including the harvester shop level.
function metaValuation(dict,rules){
  const values=new Map(),tower=['','T',5,1,4,100,1,[]],miner=['','H',2,3.2,3,[],120,[]];
  let towerBase,minerBase;
  return word=>{
    if(word.length<3||word.length>15)return 0;
    const known=values.get(word);
    if(known!==undefined)return known;
    const row=dict.get(word);
    if(!row)return 0;
    const line={effects:metaEffects(row,rules.eloquent?.625:.5)};
    towerBase??=buildStats(tower,[],rules).value;
    minerBase??=buildStats(miner,[],rules).value;
    const value=word.length*Math.max(0,buildStats(tower,[line],rules).value-towerBase,
      buildStats(miner,[line],rules).value-minerBase);
    values.set(word,value);
    return value;
  };
}
// Grade future uses separately from the exact gain on this rack. An upgrade
// replaces the previous one, so subtract its utility even on a stat change.
function letterGrades(dict,{rack='',board,rules={},strategy={},bonuses=true},cards){
  const {freqTower,freqHarvester,freqMod}=roleFrequencies(dict);
  const scale={damage:20,attack_speed:1,range:2,hp:150,toughness:150,armor:6,
    harvest_amount:2,harvest_speed:.5,harvest_range:2};
  const stems=new Float64Array(26);
  if(board&&bonuses){
    const cells=board.flat(),w=board[0].length,stride=rules.gridStep||1;
    const value=metaValuation(dict,rules),net=s=>value(s)+(rules.mirrored?value([...s].reverse().join('')):0);
    const reserved=new Set();
    if(stride===2)for(const key of Object.keys(strategy.markers||{})){
      const [x,y]=cell(key);
      for(let dx=-1;dx<=1;dx++)if(x+dx>=0&&x+dx<w)for(let dy=-1;dy<=1;dy++)reserved.add((y+dy)*w+x+dx);
    }
    for(const axis of boardAxes(w,board.length,stride))for(let i=0;i<axis.length;i++){
      const id=axis[i];
      if(cells[id]!=='.'||reserved.has(id)||!footprintFree(cells,w,id,stride))continue;
      let l=i,r=i;
      while(isPiece(cells[axis[l-1]]))l--;
      while(isPiece(cells[axis[r+1]]))r++;
      if(r-l<2||r-l>=15)continue;
      const left=axis.slice(l,i).map(k=>cells[k][0]).join(''),right=axis.slice(i+1,r+1).map(k=>cells[k][0]).join('');
      const loss=net(left)+net(right),confidence=lineConfidence(axis.slice(l,r+1),rules,w);
      for(const {letter} of cards){
        if(!/^[A-Z]$/.test(letter))continue;
        const k=tileIndex(letter);
        stems[k]=Math.max(stems[k],confidence*(net(left+letter+right)-loss));
      }
    }
  }
  return cards.map(card=>{
    const {letter,stat,value}=card;
    if(!/^[A-Z]$/.test(letter)||!stat||!(value>0))return 0;
    const i=tileIndex(letter);
    const old=rules.upgrades?.[letter]||(card.previous>0?{stat,value:card.previous}:null);
    if(old?.tier==='diamond')return 0;
    const utility=({stat,value})=>{
      const harvest=stat.includes('harvest'),defense=['hp','armor','toughness'].includes(stat);
      const frequency=harvest?.7*freqHarvester[i]+.3*freqMod[i]:
        defense?.55*freqTower[i]+.2*freqHarvester[i]+.25*freqMod[i]:.7*freqTower[i]+.3*freqMod[i];
      return runPriority(strategy.director,stat)*frequency*value/(scale[stat]||medianSpecial[stat]||1);
    };
    const gain=utility(card)-(old?utility(old):0);
    return gain*(1+(rack.includes(letter)?.25:0)+.2*Math.min(2,Math.log1p(stems[i])));
  });
}
// A purchase changes stock and stats but never the map. Layout caches are
// local to one set of shop alternatives. Moving a building gets a new set.
function strategyModel(dict,input,layout={}){
  const {board,strategy={},rules={},bonuses=true,goal='balanced'}=input;
  const {markers={},stock={},seconds=30,nextRack='',lookahead=false,autoEconomy=false,wave=1}=strategy;
  const laneDamage=Number(strategy.laneDamage)>0?Number(strategy.laneDamage):380;
  const director=strategy.director||gameDirector(dict,input);
  const W=tacticalWeights(input.weights??(director?strategy.policyWeights:undefined),wave);
  if(director){
    W.breach*=director.defense;
    W.frontline*=director.defense;
    W.killbox*=director.attack;
    W.hordeArea*=director.crowd;
    W.gaps*=director.crowd;
    W.runway*=director.growth;
    W.hooks*=director.growth;
    W.equity*=director.growth;
  }
  // Damage a contact takes while it holds, scaled to this wave.
  const contactDamage=laneDamage*(W.pressureScale?1+W.pressureScale*(wavePressure(strategy,wave)-1):1);
  const targets={...strategy.targets};
  if(autoEconomy){
    targets.wood=economyCosts.rack[strategy.rackLevel||0]??economyCosts.harvest[strategy.harvestLevel||0]??0;
    targets.crystal=economyCosts.letters[strategy.letterLevel||0]||0;
    targets.ore=economyCosts.reroll[Math.max(1,strategy.rerollLevel||0)]||0;
  }
  const w=board[0].length,h=board.length;
  const loc=i=>square(i%w,Math.floor(i/w));
  const stride=rules.gridStep||1;
  // One distance per absolute offset, shared by all placements on this map.
  const distances=layout.distances??=new Float64Array(w*h);
  function distance(a,b){
    const dx=Math.abs(a%w-b%w),dy=Math.abs(Math.floor(a/w)-Math.floor(b/w));
    const key=dy*w+dx;
    return distances[key]||(distances[key]=Math.hypot(dx,dy)/stride);
  }
  const enemies=[],nodes=[],sites=[];
  const initialCells=board.flat(),reservedCenters=new Set();
  if(stride===2)for(const key of Object.keys(markers)){
    const [cx,cy]=cell(key);
    for(let y=Math.max(0,cy-1);y<=Math.min(h-1,cy+1);y++)for(let x=Math.max(0,cx-1);x<=Math.min(w-1,cx+1);x++)reservedCenters.add(y*w+x);
  }
  initialCells.forEach((v,i)=>{
    if(v==='.'&&footprintFree(initialCells,w,i,stride)){
      if(!reservedCenters.has(i))sites.push(i);
    }
    if(v!=='#')return;
    const kind=markers[loc(i)];
    if(kind==='enemy')enemies.push(i);
    if(resources.includes(kind))nodes.push({id:i,kind,remaining:rules.cells?.[loc(i)]?.nodeRemaining});
  });
  const angles=enemies.map(id=>Math.atan2(Math.floor(id/w)-(h-1)/2,id%w-(w-1)/2));
  let spread=0;
  for(const a of angles)for(const b of angles)spread=Math.max(spread,Math.acos(Math.cos(a-b)));
  const split=spread>=Math.PI*2/3;
  const legalCenters=new Set(sites);
  const civilians=new Set(),carries=new Set();
  for(const [key,site] of Object.entries(rules.cells||{}))if(site.civilian){
    const [x,y]=cell(key);civilians.add(y*w+x);
  }
  if(enemies.length&&layout.router===undefined)layout.router=laneRouter(input);
  const navigate=layout.router||null;
  const terrain=()=>layout.fields??=analyzeTerrain(input,sites,enemies,navigate,nodes);
  // A dense opening wave needs more time under fire. Let lane damage
  // outweigh the preferred buffer and room for future resource collectors.
  const horde=['chess','math'].includes(strategy.faction);
  const bufferWeight=horde?W.hordeStandoff:W.standoff,greenWeight=horde?W.hordeGreenZone:W.greenZone;
  const opening=rules.advanced&&enemies.length&&wave<=2&&(bufferWeight||greenWeight)?(wave===1?1:.5):0;
  function anchorValue(id){
    const t=terrain();
    return opening*(bufferWeight*t.standoff[id]*(.5+.5*t.auraOpen[id])+greenWeight*Math.log1p(t.greenZoneValue[id]));
  }
  // Count physical footprints, including already occupied sites, around each landmark.
  const primeRegions=new Map();
  function neighborhood(anchor){
    const nearby=[],occupied=[],radius=4*stride,cx=anchor%w,cy=Math.floor(anchor/w);
    for(let y=Math.max(0,cy-radius);y<=Math.min(h-1,cy+radius);y++)for(let x=Math.max(0,cx-radius);x<=Math.min(w-1,cx+radius);x++){
      if((x-cx)**2+(y-cy)**2>radius*radius)continue;
      const id=y*w+x;
      if(legalCenters.has(id))nearby.push(id);else if(isPiece(initialCells[id]))occupied.push(id);
    }
    const capacity=Math.max(1,occupied.length+nearby.length/(stride*stride));
    return {nearby,occupied,capacity};
  }
  for(const anchor of [...enemies,...nodes.map(node=>node.id)]){
    const {nearby,occupied,capacity}=neighborhood(anchor);
    for(const id of [...nearby,...occupied]){
      if(!primeRegions.has(id))primeRegions.set(id,[]);
      primeRegions.get(id).push({anchor,capacity});
    }
  }
  const sampled=new Set(),large=sites.length>(input.deep?400:180)&&stride===2;
  if(large){
    const landmarks=[...enemies,...nodes.map(node=>node.id)];
    for(const target of landmarks){
      const sectors=[];
      for(const id of sites){
        const dx=id%w-target%w,dy=Math.floor(id/w)-Math.floor(target/w);
        const sector=Math.floor((Math.atan2(dy,dx)+Math.PI)/(Math.PI/2))%4,d=dx*dx+dy*dy;
        if(!sectors[sector]||d<sectors[sector].d)sectors[sector]={id,d};
      }
      for(const site of sectors)if(site)sampled.add(site.id);
    }
    // Terrain seeds take the place of part of the even grid, keeping the
    // candidate budget, and so the search time, about the same.
    const seeds=W.seeds?terrainSeeds():[];
    for(const id of seeds)sampled.add(id);
    const spacing=Math.max(2,Math.ceil(Math.sqrt(w*h/Math.max(input.deep?60:20,(input.deep?120:40)-seeds.length))));
    const buckets=new Map();
    for(const id of sites){
      const x=id%w,y=Math.floor(id/w),key=Math.floor(y/spacing)*w+Math.floor(x/spacing);
      const d=(x%spacing-spacing/2)**2+(y%spacing-spacing/2)**2;
      if(!buckets.has(key)||d<buckets.get(key).d)buckets.set(key,{d,id});
      if(rules.cells?.[loc(id)]?.bonus)sampled.add(id);
    }
    for(const {id} of buckets.values())sampled.add(id);
  }
  // Chokepoint flanks, the squares where several entries meet, and open
  // crossings of long runways. Seeds keep their distance from each other.
  function terrainSeeds(){
    const t=terrain(),seeds=[];
    const pick=(score,count,spacing)=>{
      const ranked=[];
      for(const id of sites){const v=score(id);if(v>0)ranked.push([v,id])}
      ranked.sort((a,b)=>b[0]-a[0]||a[1]-b[1]);
      let n=0;
      for(const [,id] of ranked){
        if(n>=count)break;
        if(seeds.some(other=>distance(other,id)<spacing))continue;
        seeds.push(id);n++;
      }
    };
    if(opening)pick(anchorValue,4,2);
    if(enemies.length)pick(id=>t.flank[id],opening?4:8,2);
    if(enemies.length>1)pick(id=>t.meet[id],3,1.5);
    pick(id=>t.runwayH[id]>=3&&t.runwayV[id]>=3?Math.min(t.runwayH[id],t.runwayV[id])*(t.runwayH[id]+t.runwayV[id]):0,6,3);
    return seeds;
  }
  // Tier 0 placement prior: terrain alone, before any word is scored.
  const prior=id=>{
    const t=terrain();
    return t.flank[id]+t.meet[id]+.5*Math.min(1,(t.runwayH[id]+t.runwayV[id])/12)+.3*t.auraOpen[id]+(opening?anchorValue(id):0);
  };
  function candidateSites(available,unitIds){
    if(!large)return available;
    const near=new Set(sampled);
    for(const id of [...unitIds,...civilians]){
      const x=id%w,y=Math.floor(id/w);
      for(const delta of [-2*stride,-stride,stride,2*stride]){
        if(x+delta>=0&&x+delta<w)near.add(id+delta);
        if(y+delta>=0&&y+delta<h)near.add(id+delta*w);
      }
    }
    const result=available.filter(id=>near.has(id));
    return result.length?result:available;
  }
  // Shortlist ordinary squares once per state on crowded fields. Line
  // completions and bonus squares bypass this screen in the turn search.
  function focusSites(open,state,limit){
    const kept=new Set(open.slice(0,2));
    const near=(center,goal,n)=>{
      const best=[];
      for(const id of open){
        const d=Math.abs(distance(id,center)-goal);
        if(best.length===n&&d>=best[n-1].d)continue;
        let k=0;
        while(k<best.length&&best[k].d<=d)k++;
        best.splice(k,0,{id,d});
        if(best.length>n)best.pop();
      }
      for(const b of best)kept.add(b.id);
    };
    for(const id of carries)near(id,1,2);
    for(const node of nodes)if(node.remaining!==0)near(node.id,1,2);
    for(const {from,to,samples} of routes(state.unitIds)){
      near(from,distance(from,to)-.75,2);
      const end=samples[8];
      near(Math.round(end.y)*w+Math.round(end.x),0,2);
      near(to,1.5,2);
    }
    if(W.focusGrow){
      // Grow from the previous step of this turn: its word spine and the
      // ring at its reach. Then half the remaining room goes by terrain prior.
      const last=state.steps?.at(-1);
      if(last&&!last.host){
        near(last.id,1,4);near(last.id,2,2);
        const reach=state.units[last.id]?.stats.reach;
        if(reach>=1)near(last.id,reach,2);
      }
      const room=Math.floor((limit-kept.size)/2);
      if(room>0){
        const ranked=open.filter(id=>!kept.has(id)).map(id=>[prior(id),id]).sort((a,b)=>b[0]-a[0]||a[1]-b[1]);
        for(const [,id] of ranked.slice(0,room))kept.add(id);
      }
    }
    for(let j=0;j<limit&&kept.size<limit;j++)kept.add(open[Math.floor(j*open.length/limit)]);
    return kept;
  }
  // Nested maps avoid building a string key in the innermost scoring loop.
  // Callers filter the result into a new array and never change it.
  const reachableCache=new WeakMap();
  function reachable(id,kinds,reach){
    let byCell=reachableCache.get(kinds);
    if(!byCell)reachableCache.set(kinds,byCell=new Map());
    let byReach=byCell.get(id);
    if(!byReach)byCell.set(id,byReach=new Map());
    let matches=byReach.get(reach);
    if(!matches){
      matches=nodes.length?nodes.filter(n=>kinds.includes(n.kind)&&distance(id,n.id)<=reach):kinds.map(kind=>({kind}));
      byReach.set(reach,matches);
    }
    return matches;
  }
  const need=k=>Math.max(0,(targets[k]||0)-(stock[k]||0));
  // A second purchase spends what the first one cost. If harvest is cheaper
  // than rack space, it is also an earlier alternative use of the same wood.
  const budgets=resources.map(kind=>{
    let priority=1,next=0,alternative=0;
    const target=targets[kind]||0,bank=stock[kind]||0;
    if(autoEconomy){
      if(wave<=3)priority=kind==='wood'?2.4:kind==='ore'?1.6:1;
      else if(wave<=6)priority=kind==='crystal'?2.2:1;
      else priority=.5;
      if(kind==='wood'){
        const rack=strategy.rackLevel||0,harvest=strategy.harvestLevel||0;
        if(economyCosts.rack[rack]){
          const other=economyCosts.harvest[harvest];
          if(other<target)alternative=other;
          next=Math.min(other||Infinity,economyCosts.rack[rack+1]||Infinity);
          if(!Number.isFinite(next))next=0;
        }else next=economyCosts.harvest[harvest+1]||0;
      }else next=(kind==='crystal'?economyCosts.letters[(strategy.letterLevel||0)+1]:
        economyCosts.reroll[Math.max(1,strategy.rerollLevel||0)+1])||0;
    }
    if(autoEconomy&&director)priority*=director.income[kind]??director.growth;
    const time=Math.max(1,seconds);
    return {kind,target,bank,priority,first:need(kind)/time,second:Math.max(0,target+next-bank)/time,
      alternative:alternative>bank?alternative:0,next};
  });
  const budgetFor=Object.fromEntries(budgets.map(b=>[b.kind,b]));
  const useBreakpoints=W.thresholds&&(autoEconomy||budgets.some(b=>b.target));
  function incomePoints(b,rate){
    if(!rate)return 0;
    if(autoEconomy&&director?.final)return -weight*rate;
    const {kind,bank,priority,target,first,second,alternative,next}=b;
    if(!W.thresholds||!autoEconomy&&!target)return 1.5*priority*Math.min(rate,first);
    const projected=bank+seconds*rate;
    // Differentiate a near miss from a purchase. Credit only newly crossed
    // costs, and never count the cheaper wood option twice.
    const completion=first&&projected>=target?1:alternative&&projected>=alternative?.55:0;
    const extra=next&&second&&projected>=target+next?.35:0;
    const progress=.65*Math.min(rate,first)+.18*Math.max(0,Math.min(rate,second)-first);
    // unitPoints already values each unit/s. Remove most of that linear
    // credit on surplus, while preserving explicit production objectives.
    const surplus=autoEconomy?weight*(.5*Math.max(0,rate-first)+.4*Math.max(0,rate-second)):0;
    return priority*(progress+W.thresholds*(kind==='ore'?.55:1.1)*(completion+extra))-surplus;
  }
  const economy=nodes.length||resources.some(k=>targets[k])||autoEconomy&&W.thresholds;
  const predict=bonuses&&lookahead&&!director?.final;
  const hasCurse=Object.values(rules.cells||{}).some(site=>site.curse);
  const spatial=rules.advanced||hasCurse||rules.relics?.includes('EXCITED');
  const specialSquares=Object.values(rules.cells||{}).some(site=>site.bonus);
  const limited=rules.buildingLimit>0;
  const tactical=!!(economy||enemies.length||spatial||specialSquares||limited);
  const weight=goal==='balanced'?1:.18;
  const active=tactical||predict;
  // A hypothetical rack limits the initials to actual playable buildings.
  const initials=new Map(),skip=new Set(input.exclude);
  if(predict&&nextRack){
    for(const {row:[word,type]} of matchingRows(dict,nextRack)){
      if(initials.has(word[0])||skip.has(word)||!(type==='T'||type==='H'&&input.harvesters!==false))continue;
      initials.set(word[0],word);
    }
  }else if(predict){
    for(const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ')initials.set(c,'');
  }
  // Letter purchases affect played tiles, but only harvest level changes
  // the reference buildings used to estimate future meta-words.
  const forecasts=layout.forecasts??=new Map(),level=rules.harvestLevel||0;
  if(!forecasts.has(level))forecasts.set(level,{patterns:new Map(),lineValue:metaValuation(dict,rules),axisCache:twoGenerationCache(15000)});
  const {patterns,lineValue,axisCache}=forecasts.get(level);
  function options(pattern){
    if(patterns.has(pattern))return patterns.get(pattern);
    const list=[];
    const value=s=>lineValue(s)+(rules.mirrored?lineValue([...s].reverse().join('')):0);
    const hole=pattern.indexOf('.'),left=pattern.slice(0,hole),right=pattern.slice(hole+1);
    const loss=value(left)+value(right);
    // The turn search may already have expanded this exact hole. Keep
    // alphabetical tie order even when dictionary rows are in another order.
    if(!rules.mirrored&&!nextRack&&dict.patterns?.get(pattern)){
      for(const word of dict.matchingPattern(pattern)){
        const net=lineValue(word)-loss;
        if(net>0)list.push({letter:word[hole],example:'',word,net});
      }
      list.sort((a,b)=>b.net-a.net||a.letter.charCodeAt(0)-b.letter.charCodeAt(0));
    }else{
      for(const [letter,example] of initials){
        const word=left+letter+right,net=value(word)-loss;
        if(net>0)list.push({letter,example,word:!rules.mirrored||dict.has(word)?word:[...word].reverse().join(''),net});
      }
      list.sort((a,b)=>b.net-a.net);
    }
    patterns.set(pattern,list);
    return list;
  }
  const axes=layout.axes??=boardAxes(w,h,stride);
  // Count real +1 -> +2 paths at both ends. A second space only counts
  // when the intermediate word exists and the full run ends at that space.
  const branches=layout.branches??=new Map();
  function extensions(stem,left,depth){
    const pattern=left?'.'+stem:stem+'.',key=depth+pattern;
    if(branches.has(key))return branches.get(key);
    const matches=pattern=>{
      if(dict.matchingPattern)return dict.matchingPattern(pattern);
      const words=[];
      function visit(s){
        if(!s.includes('.')){if(dict.has(s))words.push(s);return}
        for(const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ')visit(s.replace('.',ch));
      }
      visit(pattern);return words;
    };
    const first=matches(pattern).filter(s=>initials.has(left?s[0]:s.at(-1)));
    let second=0;
    if(first.length&&depth>1&&stem.length<=13){
      const valid=new Set(first);
      for(const s of matches(left?'.'+pattern:pattern+'.'))if(valid.has(left?s.slice(1):s.slice(0,-1)))second++;
    }
    const result={count:first.length,second,points:.13*Math.log1p(first.length)+.085*Math.log1p(second)};
    branches.set(key,result);
    return result;
  }
  function treeOnAxis(cells,axis){
    let points=0,best;
    const open=i=>cells[axis[i]]==='.'&&legalCenters.has(axis[i])&&footprintFree(cells,w,axis[i],stride);
    for(let i=0;i<axis.length;i++){
      if(!isPiece(cells[axis[i]]))continue;
      const start=i;
      let stem=cells[axis[i]][0];
      while(isPiece(cells[axis[i+1]]))stem+=cells[axis[++i]][0];
      if(stem.length<2||stem.length>=15)continue;
      const ids=axis.slice(start,i+1),confidence=lineConfidence(ids,rules,w);
      for(const dir of [-1,1]){
        const end=dir===1?i:start;
        if(!open(end+dir)||isPiece(cells[axis[end+2*dir]]))continue;
        const depth=open(end+2*dir)&&!isPiece(cells[axis[end+3*dir]])?2:1;
        for(const reverse of rules.mirrored?[false,true]:[false]){
          const word=reverse?[...stem].reverse().join(''):stem;
          const ext=extensions(word,(dir<0)!==reverse,depth);
          const score=ext.points*confidence*(ids.some(id=>carries.has(id))?1.4:1);
          points+=score;
          if(score>(best?.score||0))best={...ext,word,score,loc:loc(axis[end+dir])};
        }
      }
    }
    return {points,best};
  }
  function bestOnAxis(cells,n){
    const axis=axes[n];
    // A follow-up line needs at least two pieces next to the hole. Most axes
    // on a large map have fewer, so skip building their cache key.
    let pieces=0;
    for(let j=0;j<axis.length&&pieces<2;j++)if(isPiece(cells[axis[j]]))pieces++;
    if(pieces<2)return null;
    let key=n+':';
    for(const i of axis)key+=cells[i]==='.'&&!footprintFree(cells,w,i,stride)?'#':cells[i][0];
    const cached=axisCache.get(key);
    if(cached!==undefined)return cached;
    let best=null;
    for(let j=0;j<axis.length;j++){
      const id=axis[j];
      if(cells[id]!=='.'||!legalCenters.has(id)||!footprintFree(cells,w,id,stride))continue;
      let l=j,r=j;
      while(isPiece(cells[axis[l-1]]))l--;
      while(isPiece(cells[axis[r+1]]))r++;
      if(r-l<2||r-l>=15)continue;
      const ids=axis.slice(l,r+1);
      const list=options(ids.map(i=>cells[i][0]).join(''));
      if(!list.length)continue;
      const score=Math.min(1.5,Math.log1p(list[0].net)*.32)*(nextRack?1:.5+.05*Math.min(6,list.length))*lineConfidence(ids,rules,w);
      if(!best||score>best.score)best={...list[0],ids,id,loc:loc(id),score};
    }
    const result={idea:best,tree:treeOnAxis(cells,axis)};
    axisCache.set(key,result);
    return result;
  }
  // Cold-start equity for a board with few pieces, before lines exist:
  // runway room around each piece, dictionary pairs between neighbors one
  // square apart or with one gap, and open squares that could hook into both
  // a row and a column. Pieces placed this turn are tracked incrementally.
  const coldScale=predict&&W.equity?Math.max(0,1-(initialCells.filter(isPiece).length-civilians.size)/W.equityPieces):0;
  const DX=[-1,1,0,0],DY=[0,0,-1,1];
  const shifted=(at,dx,dy,s)=>{
    const x=at%w+dx*s,y=(at-at%w)/w+dy*s;
    return x>=0&&x<w&&y>=0&&y<h?y*w+x:-1;
  };
  const letterAt=(cells,k)=>k>=0&&isPiece(cells[k])?cells[k].charCodeAt(0)-65:-1;
  const legal=new Uint8Array(w*h);
  for(const id of sites)legal[id]=1;
  const vacant=(cells,k)=>legal[k]===1&&cells[k]==='.'&&(stride===1||footprintFree(cells,w,k,stride));
  let letterTable;
  // Depends on the four neighbor letters alone: one table per dictionary.
  function hookScore(cells,c,table){
    const l=letterAt(cells,shifted(c,-1,0,stride)),r=letterAt(cells,shifted(c,1,0,stride));
    const u=letterAt(cells,shifted(c,0,-1,stride)),d=letterAt(cells,shifted(c,0,1,stride));
    if(l<0&&r<0||u<0&&d<0)return 0;
    const key=(((l+1)*27+r+1)*27+u+1)*27+d+1,known=table.hookTable[key];
    if(known===known)return known;
    const pair=table.pair;
    let sum=0;
    for(let x=0;x<26;x++){
      const across=Math.max(l<0?0:pair[l*26+x],r<0?0:pair[x*26+r]);
      const down=Math.max(u<0?0:pair[u*26+x],d<0?0:pair[x*26+d]);
      sum+=Math.min(across,down);
    }
    return table.hookTable[key]=sum/26;
  }
  // Runway room for one piece, open or built squares in a straight line.
  function runway(cells,p,table){
    let across=0,down=0;
    for(let k=0;k<4;k++){
      let r=0;
      for(let s=1;s<=5;s++){
        const c=shifted(p,DX[k],DY[k],s*stride);
        if(c<0||!(isPiece(cells[c])||vacant(cells,c)))break;
        r++;
      }
      if(k<2)across+=r;else down+=r;
    }
    return table.util[cells[p].charCodeAt(0)-65]*Math.log(1+Math.min(5,across)+Math.min(5,down));
  }
  // Dictionary pairs to the right and below, adjacent or across one gap.
  function pairs(cells,p,table){
    const a=cells[p].charCodeAt(0)-65;
    let cohesion=0;
    for(let k=1;k<4;k+=2){
      const k1=shifted(p,DX[k],DY[k],stride);
      if(k1<0)continue;
      const b=letterAt(cells,k1);
      if(b>=0){cohesion+=table.pair[a*26+b];continue}
      const c=letterAt(cells,shifted(p,DX[k],DY[k],2*stride));
      if(c>=0&&cells[k1]==='.')cohesion+=table.gap[a*26+c];
    }
    return cohesion;
  }
  // A forecast records only what its placement changed, as flat lists. The
  // full maps are built once a forecast becomes the parent of another, so the
  // many discarded previews copy nothing.
  function wordEquity(cells,pieces,previous,id){
    const table=letterTable??=letterStats(dict);
    let cache;
    if(!previous){
      const terms=new Map(),hooks=new Map();
      let run=0,cohesion=0,hooked=0;
      for(const p of pieces){
        if(!isPiece(cells[p]))continue;
        const v=[runway(cells,p,table),pairs(cells,p,table)];
        terms.set(p,v);run+=v[0];cohesion+=v[1];
        for(let k=0;k<4;k++){
          const c=shifted(p,DX[k],DY[k],stride);
          if(c<0||hooks.has(c)||!vacant(cells,c))continue;
          const v=hookScore(cells,c,table);
          hooks.set(c,v);hooked+=v;
        }
      }
      cache={full:{terms,hooks},run,cohesion,hooked};
    }else{
      // A placement changes runways only in the rows and columns within one
      // cell of it. A hook depends on its four neighbors one stride away, and
      // a footprint closes squares within one cell, so only hooks within a
      // stride of the placement change.
      const base=materialize(previous),termIds=[],termValues=[],hookIds=[],hookValues=[];
      let {run,cohesion,hooked}=previous;
      const x0=id%w,y0=(id-x0)/w,reach=5*stride+1,near=stride;
      for(const [c,v] of base.hooks){
        const dx=c%w-x0,dy=(c-c%w)/w-y0;
        if(dx<=near&&dx>=-near&&dy<=near&&dy>=-near){hookIds.push(c);hookValues.push(undefined);hooked-=v}
      }
      for(const p of pieces){
        const px=p%w,dx=Math.abs(px-x0),dy=Math.abs((p-px)/w-y0);
        // Pieces count as runway, so on a whole-tile board a placement
        // changes only its own terms and the pairs of the pieces to its left
        // and above. Half-tile footprints also close squares on the
        // neighboring axes.
        if(stride===1?p===id||p<=id&&(dy===0&&dx<=2||dx===0&&dy<=2):dy<=1&&dx<=reach||dx<=1&&dy<=reach){
          const old=base.terms.get(p),own=isPiece(cells[p]);
          const v=!own?[0,0]:stride===1&&p!==id&&old?[old[0],pairs(cells,p,table)]:[runway(cells,p,table),pairs(cells,p,table)];
          termIds.push(p);termValues.push(v);
          run+=v[0]-(old?old[0]:0);cohesion+=v[1]-(old?old[1]:0);
        }
        if(dx>near+stride||dy>near+stride)continue;
        for(let k=0;k<4;k++){
          const c=shifted(p,DX[k],DY[k],stride);
          if(c<0)continue;
          const cx=c%w-x0,cy=(c-c%w)/w-y0;
          if(cx>near||cx<-near||cy>near||cy<-near)continue;
          const at=hookIds.indexOf(c);
          if(at>=0&&hookValues[at]!==undefined||!vacant(cells,c))continue;
          const v=hookScore(cells,c,table);
          if(at>=0)hookValues[at]=v;else{hookIds.push(c);hookValues.push(v)}
          hooked+=v;
        }
      }
      cache={base:previous,termIds,termValues,hookIds,hookValues,run,cohesion,hooked};
    }
    const {run,cohesion,hooked}=cache;
    return {points:W.equity*coldScale*(W.runway*run+W.cohesion*cohesion+W.hooks*hooked),run,cohesion,hooks:hooked,cache};
  }
  function materialize(cache){
    if(cache.full)return cache.full;
    const base=materialize(cache.base),terms=new Map(base.terms),hooks=new Map(base.hooks);
    for(let k=0;k<cache.termIds.length;k++)terms.set(cache.termIds[k],cache.termValues[k]);
    for(let k=0;k<cache.hookIds.length;k++){
      const c=cache.hookIds[k],v=cache.hookValues[k];
      if(v===undefined)hooks.delete(c);else hooks.set(c,v);
    }
    return cache.full={terms,hooks};
  }
  // Keeps the parent's follow-ups and updates cold-start equity alone.
  function carryForecast(cells,previous,id){
    const pieces=previous.pieces.includes(id)?previous.pieces:previous.pieces.concat(id);
    const equity=wordEquity(cells,pieces,previous.equity?.cache,id);
    return {spine:previous.spine,extension:previous.extension,ideas:previous.ideas,axes:previous.axes,
      base:previous.base,points:previous.base+equity.points,pieces,equity};
  }
  function forecast(cells,previous,id){
    if(!predict||rules.buildingLimit>0&&cells.filter(isPiece).length-civilians.size>=rules.buildingLimit)return {points:0,ideas:[]};
    // A piece four strides from every other piece can neither form a stem
    // nor block a hole or an extension, so all follow-ups stay the same.
    // Cold-start equity is the only part to update.
    if(coldScale&&previous?.axes&&previous.pieces&&isPiece(cells[id])){
      const x0=id%w,y0=(id-x0)/w,r=4*stride;
      if(!previous.pieces.some(p=>p!==id&&Math.abs(p%w-x0)<=r&&Math.abs((p-p%w)/w-y0)<=r))return carryForecast(cells,previous,id);
    }
    // A placement changes only its row and column. Reuse all other axes
    // from the parent, including the ones that had no useful follow-up.
    let best;
    if(previous?.axes){
      best=previous.axes.slice();
      const x=id%w,y=Math.floor(id/w),r=4*stride+1;
      // With the piece list at hand, rescan only an axis holding a piece
      // close enough to interact with this square.
      const close=previous.pieces?.filter(p=>p!==id&&Math.abs(p%w-x)<=r&&Math.abs(Math.floor(p/w)-y)<=r);
      for(let offset=1-stride;offset<stride;offset++)for(let phase=0;phase<stride;phase++){
        const row=y+offset,col=x+offset;
        if(row>=0&&row<h&&(!close||close.some(p=>Math.floor(p/w)===row&&p%w%stride===phase)))best[row*stride+phase]=bestOnAxis(cells,row*stride+phase);
        const axis=(h+col)*stride+phase;
        if(col>=0&&col<w&&(!close||close.some(p=>p%w===col&&Math.floor(p/w)%stride===phase)))best[axis]=bestOnAxis(cells,axis);
      }
    }else best=axes.map((_,n)=>bestOnAxis(cells,n));
    const ideas=[];
    let spine=0,extension;
    for(const entry of best){
      if(!entry)continue;
      if(entry.idea)ideas.push(entry.idea);
      spine+=entry.tree.points;
      if(entry.tree.best&&(!extension||extension.score<entry.tree.best.score))extension=entry.tree.best;
    }
    for(const center of carries)for(const d of [-stride,stride])for(const k of [center+d,center+d*w]){
      if((k===center+d&&Math.floor(k/w)!==Math.floor(center/w))||!legalCenters.has(k)||cells[k]!=='.'||!footprintFree(cells,w,k,stride))continue;
      spine+=.09;
    }
    ideas.sort((a,b)=>b.score-a.score);
    // Only one follow-up is assumed. A second distinct option adds flexibility.
    const first=ideas[0],second=ideas.find(a=>a.id!==first.id);
    const result={spine,extension,points:spine+(first?.score||0)+.25*(second?.score||0),ideas:[first,second].filter(Boolean),axes:best};
    result.base=result.points;
    if(coldScale){
      let pieces=previous?.pieces;
      if(!pieces){pieces=[];cells.forEach((v,k)=>{if(isPiece(v)&&!civilians.has(k))pieces.push(k)})}
      else if(isPiece(cells[id])&&!pieces.includes(id))pieces=pieces.concat(id);
      result.pieces=pieces;
      result.equity=wordEquity(cells,pieces,previous?.equity?.cache,id);
      result.points+=result.equity.points;
    }
    return result;
  }
  const routeCache=layout.routeCache??=twoGenerationCache(512);
  const direct=layout.direct??=new Map();
  function routes(ids){
    if(!enemies.length)return [];
    // Units are visited in board order. Gear and stats never move a target.
    const key=ids.join(','),cached=routeCache.get(key);
    if(cached)return cached;
    const result=enemies.map(from=>{
      if(navigate)return navigate(from,ids);
      let to=null,length=Infinity;
      for(const id of ids){
        const d=distance(id,from);
        if(d<length){to=id;length=d}
      }
      if(to===null)return null;
      const pair=from*w*h+to;
      if(!direct.has(pair))direct.set(pair,{from,to,length,samples:laneSamples(w,{from,to,length},stride)});
      return direct.get(pair);
    }).filter(Boolean);
    routeCache.set(key,result);
    return result;
  }
  const routeCoverage=layout.routeCoverage??=new WeakMap();
  const primeCosts=layout.primeCosts??=twoGenerationCache(2048);
  const contactCapacity=new Map(),noPrime={total:0};
  // Crowding near landmarks and contacts, per slot. Totals follow the
  // original order so LEGACY_WEIGHTS reproduce earlier plans exactly.
  function primeCost(ids,paths){
    if(!primeRegions.size&&!paths.length)return noPrime;
    const key=ids.join(','),cached=primeCosts.get(key);
    if(cached!==undefined)return cached;
    const regionUse=new Map();
    for(const id of ids){
      for(const {anchor} of primeRegions.get(id)||[])regionUse.set(anchor,(regionUse.get(anchor)||0)+1);
    }
    const contacts=new Map();
    for(const {to} of paths){
      if(contacts.has(to))continue;
      if(!contactCapacity.has(to))contactCapacity.set(to,neighborhood(to).capacity);
      const occupied=ids.filter(id=>distance(id,to)<=4);
      const cost=.2*Math.min(1,occupied.length/contactCapacity.get(to));
      contacts.set(to,{occupied,cost});
    }
    let total=0;
    const region=new Float64Array(ids.length),crowd=new Float64Array(ids.length);
    ids.forEach((id,slot)=>{
      let cost=0;
      for(const {anchor,capacity} of primeRegions.get(id)||[])cost=Math.max(cost,.2*Math.min(1,regionUse.get(anchor)/capacity));
      region[slot]=cost;
      for(const contact of contacts.values())if(contact.occupied.includes(id))crowd[slot]=Math.max(crowd[slot],contact.cost);
      cost=Math.max(cost,crowd[slot]);
      total+=cost;
    });
    const contact=new Float64Array(ids.length).fill(Infinity);
    if(W.crowdExempt)for(let k=0;k<ids.length;k++)if(crowd[k]>region[k]){
      for(const path of paths)if(distance(ids[k],path.to)<=4)
        contact[k]=Math.min(contact[k],laneGeometry(path,ids[k]).d[8]);
    }
    const result={total,region,crowd,contact};
    primeCosts.set(key,result);
    return result;
  }
  // Combat units that reach a contact are its defense, not its crowd.
  function crowding(prime,list){
    if(!W.crowdExempt||!prime.region)return prime.total;
    let total=0;
    for(let slot=0;slot<list.length;slot++){
      const region=prime.region[slot],crowd=prime.crowd[slot];
      if(crowd<=region){total+=region;continue}
      const s=list[slot].stats,d=prime.contact[slot];
      const covers=s.shots&&d<=s.reach||s.auras.length&&s.auras.some(a=>(a.key==='burn_aura'||a.key==='slow_aura')&&d<=a.radius);
      total+=covers?region:crowd;
    }
    return total;
  }
  // Geometry depends on squares alone, so every word tried at a square
  // shares it: distances from the square to each lane sample, and lazily
  // how collinear the shot is with the lane at each sample.
  // Routes are cached objects, so each keeps its own table by square. The
  // tables stay off the route objects, which plans carry across a worker
  // boundary and must remain cloneable.
  const geometryTables=layout.geometryTables??=new WeakMap();
  function laneGeometry(path,id){
    let table=geometryTables.get(path);
    if(!table)geometryTables.set(path,table=new Map());
    let g=table.get(id);
    if(!g){
      const d=new Float64Array(9),x=id%w,y=Math.floor(id/w),samples=path.samples;
      let near=Infinity;
      for(let j=0;j<9;j++){d[j]=Math.hypot(samples[j].x-x,samples[j].y-y)/stride;near=Math.min(near,d[j])}
      g={d,a:null,near};
      table.set(id,g);
    }
    return g;
  }
  const tangents=new WeakMap();
  function laneTangent(path){
    let t=tangents.get(path);
    if(t)return t;
    const {samples,from,to}=path;
    t=new Float64Array(18);
    for(let j=0;j<9;j++){
      const a=samples[Math.min(j,7)],b=samples[Math.min(j,7)+1];
      let dx=b.x-a.x,dy=b.y-a.y,l=Math.hypot(dx,dy);
      if(!l){dx=to%w-from%w;dy=Math.floor(to/w)-Math.floor(from/w);l=Math.hypot(dx,dy)}
      if(l){t[2*j]=dx/l;t[2*j+1]=dy/l}
    }
    tangents.set(path,t);
    return t;
  }
  function alignment(path,id){
    const g=laneGeometry(path,id);
    if(g.a)return g.a;
    const t=laneTangent(path),a=new Float64Array(9),x=id%w,y=Math.floor(id/w);
    for(let j=0;j<9;j++){
      const p=path.samples[j],dx=p.x-x,dy=p.y-y,l=Math.hypot(dx,dy);
      a[j]=l&&(t[2*j]||t[2*j+1])?Math.abs(dx*t[2*j]+dy*t[2*j+1])/l:.5;
    }
    return g.a=a;
  }
  // Static part of the one-dimensional density profile. The slow mask is
  // overlaid at scoring time. Straight runs end at a bend or the spawn.
  const profiles=layout.profiles??=new WeakMap();
  function laneProfile(path){
    let profile=profiles.get(path);
    if(profile)return profile;
    const density=new Float64Array(9),straight=new Float64Array(9);
    const t=laneTangent(path),clearance=terrain().clearance,spacing=Math.max(0,path.length-1)/8;
    for(let j=0;j<9;j++){
      const p=path.samples[j],room=clearance[Math.round(p.y)*w+Math.round(p.x)];
      const narrow=Math.max(0,1-room/3),pocket=Math.max(0,1-(8-j)*spacing/2);
      density[j]=1+W.density*(.35*narrow+.36*pocket-.15);
      const aligned=k=>t[j*2]*t[k*2]+t[j*2+1]*t[k*2+1]>.96;
      let l=Math.min(7,j),r=l;
      while(l>0&&aligned(l-1))l--;
      while(r<7&&aligned(r+1))r++;
      straight[j]=1-W.density*(1-Math.min(1,(r-l+1)*spacing/4));
    }
    profile={density,straight};
    profiles.set(path,profile);
    return profile;
  }
  // Damage each lane delivers between entry and contact, against its share
  // of the wave's HP. Slows lengthen the dwell at a sample. Shred and curse
  // applied upstream raise every tower downstream. Pierce counts by how well
  // the shot lines up with the lane, and single-target damage meeting area
  // damage on one segment earns a mix bonus. The contact dwell lasts as
  // long as the frontliner holds.
  const enemyArmor=strategy.enemyArmor??Math.floor((strategy.endless||strategy.overtime?Math.min(6,wave):wave)*.8);
  const curseScale=rules.relics?.includes('OBSCENE')?.02:.01;
  const laneShare=waveHealth(strategy,wave)/Math.max(1,enemies.length);
  // Horde factions spawn twice as densely, so splash meets more targets.
  const areaScale=horde?W.hordeArea:1;
  const boss=strategy.tier==='boss'||strategy.overtime||(!strategy.tier||strategy.tier==='auto')&&wave%4===0;
  const singleAt=new Float64Array(9),areaAt=new Float64Array(9),pierceAt=new Float64Array(9),curseAt=new Float64Array(9);
  const killCurve=r=>r>=1.25?1:(1-Math.exp(-2*r))/(1-Math.exp(-2.5));
  // Each sample uses one of three armor states. Store those three scalars
  // and a 9-bit reach mask instead of duplicating every DPS array per state.
  function contribution(path,id,s,g,profile){
    let cache=laneParts.get(g);
    if(!cache)laneParts.set(g,cache=new WeakMap());
    let c=cache.get(s);
    if(c)return c;
    const d=g.d,p=s.power;
    c={slow:0,shred:9,shredder:false,curse:0,curseFrom:9,shots:0,base:0,shredded:0,negative:0,
      area:0,pierce:null,artillery:0,burn:0,burning:0,freeze:false};
    if(s.shots&&g.near<=s.reach){
      let mask=0;
      for(let j=0;j<9;j++)if(d[j]<=s.reach)mask|=1<<j;
      const first=31-Math.clz32(mask&-mask);
      if(p.slow)c.slow=mask;
      if(p.armor_shred){c.shred=first;c.shredder=s.classes.includes('Shredder')}
      if(s.curse){c.curse=s.curse*curseScale;c.curseFrom=first}
      if(s.damage>0){
        c.shots=mask;
        c.area=.14*(p.splash||0)+.18*(p.chain||0);
        const pierce=.16*(p.pierce||0);
        const rate=s.effectiveDps/(1+c.area+pierce)/s.damage;
        c.base=rate*Math.max(0,s.damage-enemyArmor);
        c.shredded=rate*(s.damage-Math.min(0,enemyArmor));
        c.negative=rate*Math.max(0,s.damage+enemyArmor);
        if(s.classes.includes('Artillery')&&s.reach>0)c.artillery=1/s.reach;
        if(pierce){
          const a=alignment(path,id);
          c.pierce=new Float64Array(9);
          for(let j=0;j<9;j++)c.pierce[j]=pierce*(1+W.pierceAlign*(2*a[j]*profile.straight[j]-1));
        }
      }
    }
    for(const a of s.auras){
      if(g.near>a.radius)continue;
      if(a.key==='slow_aura'){
        for(let j=0;j<9;j++)if(d[j]<=a.radius)c.slow|=1<<j;
      }else if(a.key==='burn_aura'){
        c.burn=a.strength;c.freeze=s.classes.includes('Freezerburn');
        for(let j=0;j<9;j++)if(d[j]<=a.radius)c.burning|=1<<j;
      }
    }
    cache.set(s,c);
    return c;
  }
  const engaged=[],ranges=[];
  function lethality(paths,ids,list,hold,terms,site){
    let points=0,total=0,splash=0,piercing=0;
    const lanes=site?(site.lanes??=paths.map(path=>ids.map(id=>laneGeometry(path,id)))):null;
    for(let i=0;i<paths.length;i++){
      const path=paths[i],profile=laneProfile(path);
      singleAt.fill(0);areaAt.fill(0);pierceAt.fill(0);curseAt.fill(0);
      let shredFrom=9,shredderFrom=9,slow=0,n=0;
      for(let u=0;u<ids.length;u++){
        const s=list[u].stats,g=lanes?lanes[i][u]:laneGeometry(path,ids[u]);
        if(!s.auras.length&&(!s.shots||g.near>s.reach))continue;
        const c=contribution(path,ids[u],s,g,profile);
        if(c.shots||c.burning){engaged[n]=c;ranges[n++]=g.d}
        slow|=c.slow;
        if(c.shred<shredFrom)shredFrom=c.shred;
        if(c.shredder&&c.shred<shredderFrom)shredderFrom=c.shred;
        for(let j=c.curseFrom;j<9;j++)if(c.curse>curseAt[j])curseAt[j]=c.curse;
      }
      for(let e=0;e<n;e++){
        const c=engaged[e];
        for(let mask=c.shots;mask;mask&=mask-1){
          const j=31-Math.clz32(mask&-mask);
          let dps=j>=shredderFrom?c.negative:j>=shredFrom?c.shredded:c.base;
          if(c.artillery)dps*=1+ranges[e][j]*c.artillery;
          singleAt[j]+=dps;
          if(c.area)areaAt[j]+=dps*c.area;
          if(c.pierce)pierceAt[j]+=dps*c.pierce[j];
        }
        for(let mask=c.burning;mask;mask&=mask-1){
          const j=31-Math.clz32(mask&-mask);
          areaAt[j]+=c.burn*(c.freeze&&slow&1<<j?3:1);
        }
      }
      const walk=Math.max(0,path.length-1)/8/1.2,dwell=hold(path);
      let dealt=0,mixed=0;
      for(let j=0;j<9;j++){
        const slowed=slow&1<<j,dt=j<8?(slowed?walk/.55:walk):dwell;
        const rho=profile.density[j]+(slowed?.35*W.density:0);
        const splashDps=areaScale*areaAt[j]*rho,area=splashDps+pierceAt[j];
        const mix=Math.sqrt(singleAt[j]*area),time=dt*(1+curseAt[j]);
        dealt+=time*(singleAt[j]+area+W.mix*mix);
        total+=time*(singleAt[j]+area);splash+=time*splashDps;piercing+=time*pierceAt[j];
        mixed+=dt*mix;
      }
      const r=dealt/laneShare,kill=killCurve(r),short=Math.max(0,1-r)**2;
      points+=(W.killbox*kill-W.breach*short)/paths.length;
      terms.killbox+=kill/paths.length;terms.breach-=short/paths.length;
      terms.mix+=mixed/laneShare/paths.length;terms.lethality+=r/paths.length;
    }
    // Use the whole board's delivered damage shares, before mix credit.
    // Each role fills its own gap once. Further stacking has little value.
    if(total>0){
      terms.areaRatio=splash/total;terms.pierceRatio=piercing/total;
      const map=terrain(),strength=Math.min(1,total/(180*paths.length));
      const areaNeed=.3+.7*map.bunching+(horde?.65:0);
      terms.gaps=strength*(boss?.45:1)*(areaNeed*Math.min(1,terms.areaRatio/.32)+
        map.corridor*Math.min(1,terms.pierceRatio/.28));
      points+=W.gaps*terms.gaps;
    }
    return points;
  }
  function coverage(id,reach,paths){
    if(!paths.length)return 0;
    let cached=routeCoverage.get(paths);
    if(!cached)routeCoverage.set(paths,cached=new Map());
    let byCell=cached.get(reach);
    if(!byCell)cached.set(reach,byCell=new Map());
    const known=byCell.get(id);
    if(known!==undefined)return known;
    let hits=0;
    for(const path of paths){
      const distances=laneGeometry(path,id).d;
      // Estimate 80% of the engagement at contact and 20% walking in.
      for(let j=0;j<8;j++)if(distances[j]<=reach)hits+=.2/8;
      if(distances[8]<=reach)hits+=.8;
    }
    const fraction=Math.min(1,hits/paths.length);
    byCell.set(id,fraction);return fraction;
  }
  const hpFraction=new Map();
  if(W.pressureAuras)for(const [key,site] of Object.entries(rules.cells||{})){
    if(site.hpPercent==null)continue;
    const [x,y]=cell(key);
    hpFraction.set(y*w+x,site.hpPercent/100);
  }
  const currentHp=(id,s)=>hpFraction.size?s.hp*(hpFraction.get(id)??1):s.hp;
  // Combat deals 2 damage within 1.15 tiles on each explosion. Count a
  // passing group once per lane, even when several samples touch a tower.
  const exploding=W.pressureAuras&&(strategy.exploding||strategy.faction==='exploding');
  const blastDamage=exploding?2*Math.min(24,(horde?11:5)+
    Math.floor(1.5*(strategy.endless||strategy.overtime?Math.min(6,wave):wave)))/Math.max(1,enemies.length):0;
  function incomingPressure(ids,paths,fronts,guards){
    let pressure=fronts;
    if(blastDamage&&paths.length){
      pressure=new Map(fronts);
      for(const id of ids)for(const path of paths)if(laneGeometry(path,id).near<=1.15)
        pressure.set(id,(pressure.get(id)||0)+blastDamage/contactDamage);
    }
    if(guards)for(let k=0;k<ids.length;k++){
      if(guards[k]===undefined)continue;
      const id=ids[k],front=pressure.get(id);
      if(!front)continue;
      if(pressure===fronts)pressure=new Map(fronts);
      const guard=ids[guards[k]];
      pressure.set(id,.2*front);pressure.set(guard,(pressure.get(guard)||0)+.8*front);
    }
    return pressure;
  }
  // Reuse the last incoming combination on each immutable base. Most
  // placements leave the other recipients' stats and classes unchanged.
  const buffCache=new WeakMap(),supportCache=new WeakMap();
  function buffed(base,buff){
    const old=buffCache.get(base);
    if(old&&old.damage===buff.damage&&old.speed===buff.speed&&old.armor===buff.armor&&old.harvest===buff.harvest)return old.stats;
    const stats=finishStats(base,rules,buff);
    stats.value-=buff.armor/8;
    buffCache.set(base,{damage:buff.damage,speed:buff.speed,armor:buff.armor,harvest:buff.harvest,stats});
    return stats;
  }
  // Accumulate actual buffs first. Armor can unlock Heavy Armor and Main
  // Tank, so assignment and the value of defensive links must come later.
  function project(list,ids,detail,fronts,needGuards,paths){
    const n=ids.length,incoming=new Array(n),support=new Array(n),links=detail?[]:null;
    let guarded,defenses;
    const shift={...noShift};
    const receive=k=>incoming[k]??={damage:0,speed:0,armor:0,harvest:0,heal:0};
    let cursed=0,open=0;
    for(let a=0;a<n;a++){
      const id=ids[a],s=list[a].stats;
      if(s.curse)cursed++;
      if(!rules.advanced||!s.auras.length)continue;
      let sum=0;
      for(const {key,strength,radius} of s.auras){
        if(!auraScale[key]&&key!=='harvest_aura')continue;
        const defense=key==='heal_aura'||key==='armor_buff_aura';
        const deferred=W.pressureAuras&&defense;
        let hits=0;
        for(let b=0;b<n;b++){
          const target=ids[b];
          if(a===b||distance(id,target)>radius)continue;
          const ally=list[b].stats;
          if(key==='harvest_aura'&&!ally.harvest)continue;
          if((key==='dmg_buff_aura'||key==='firerate_buff_aura')&&!ally.shots)continue;
          const buff=receive(b);
          if(key==='dmg_buff_aura')buff.damage+=Math.min(2,strength/50);
          if(key==='firerate_buff_aura')buff.speed+=Math.min(2,strength*2/68.57);
          if(key==='armor_buff_aura')buff.armor+=strength;
          if(key==='harvest_aura')buff.harvest+=strength/100;
          if(key==='heal_aura')buff.heal+=strength;
          if(deferred){
            if(paths.length)(defenses??=[]).push({a,b,key,strength});
          }else{
            buff.useful=true;
            hits+=1+(defense?2.5*(fronts.get(target)||0):0);
          }
          if(detail)links.push({id,target,key,radius});
        }
        // Reward useful reach, with diminishing credit for large groups.
        const cap=key==='dmg_buff_aura'?100:key==='firerate_buff_aura'?68.57:Infinity;
        if(hits)sum+=Math.min(cap,strength)/medianSpecial[key]*Math.sqrt(hits);
        // Prospective reach: an early aura claims open interior room. This is
        // placement credit, never part of the support stat.
        if(W.auraOpen&&!deferred)open+=Math.min(cap,strength)/medianSpecial[key]*terrain().auraOpen[id];
      }
      support[a]=sum;
    }
    const vulgar=rules.relics?.includes('VULGAR') ? .15*cursed : 0;
    const excited=rules.relics?.includes('EXCITED');
    const effective=list.slice();
    for(let a=0;a<n;a++){
      const id=ids[a],{stats:base,kinds}=list[a];
      if(vulgar&&!kinds){
        const buff=receive(a);
        buff.damage=(1+buff.damage)*(1+vulgar)-1;
        buff.useful=true;
      }
      if(excited&&kinds){
        const count=nodes.filter(n=>distance(id,n.id)<=base.reach).length;
        if(count){const buff=receive(a);buff.harvest+=.25*count;buff.useful=true}
      }
      const buff=incoming[a];
      if(buff&&(buff.damage||buff.armor||buff.speed||buff.harvest))effective[a]={stats:buffed(base,buff),kinds};
    }
    if(needGuards)for(let a=0;a<n;a++){
      const s=effective[a].stats;
      if(!s.classes.includes('Main Tank'))continue;
      const id=ids[a],radius=s.auras.find(aura=>aura.key==='burn_aura').radius;
      for(let b=0;b<n;b++){
        if(b===a||effective[b].stats.classes.includes('Main Tank')||distance(id,ids[b])>radius)continue;
        guarded??=new Array(n);
        const old=guarded[b];
        if(old===undefined||effective[old].stats.hp<s.hp)guarded[b]=a;
      }
    }
    const pressure=incomingPressure(ids,paths,fronts,guarded);
    if(defenses){
      // Split one damage budget across all healers and armor sources.
      // Convert armor to prevented HP using the same mitigation as survival.
      // At most a small emergency margin counts on an already safe target.
      for(const {a,b,key,strength} of defenses){
        const id=ids[b],focus=pressure.get(id);
        if(!focus)continue;
        const buff=incoming[b],base=list[b].stats;
        if(buff.use===undefined){
          const damage=contactDamage*focus/(1+base.armor/6.67);
          const prevented=damage*buff.armor/(6.67+base.armor+buff.armor);
          const needed=Math.max(0,damage-currentHp(id,base))+Math.min(8,.05*damage);
          buff.use=Math.min(1,needed/(prevented+12*buff.heal));
          buff.perArmor=buff.armor?prevented/buff.armor:0;
          buff.useful||=damage>currentHp(id,base);
        }
        const saved=strength*(key==='heal_aura'?12:buff.perArmor);
        support[a]+=buff.use*saved/(12*medianSpecial.heal_aura);
      }
    }
    for(let a=0;a<n;a++){
      const {stats:base,kinds}=list[a],own=support[a];
      let s=effective[a].stats;
      if(own!==undefined&&own!==s.support){
        const cached=supportCache.get(s);
        if(cached?.support===own)s=cached;
        else{
          const updated={...s,value:s.value+own-s.support,support:own};
          supportCache.set(s,updated);s=updated;
        }
        effective[a]={stats:s,kinds};
      }
      if(s!==base){
        shift.points+=unitPoints(s,kinds,goal)-unitPoints(base,kinds,goal);
        if(W.pressureAuras&&goal==='defense')shift.points-=(s.armor-base.armor)/4;
        shift.hp+=s.hp-base.hp;shift.dps+=s.dps-base.dps;shift.harvest+=s.harvest-base.harvest;
        shift.support+=s.support-base.support;shift.value+=s.value-base.value;
        if(kinds)for(const resource of kinds)shift[resource]+=s.harvest-base.harvest;
      }
    }
    return {effective,shift,guarded,links,incoming,open,pressure};
  }
  const noShift={points:0,hp:0,dps:0,harvest:0,support:0,value:0,wood:0,ore:0,crystal:0};
  const auraOnly=!hasCurse&&!economy&&!enemies.length&&!limited;
  // Routes, contact counts and crowding depend only on which squares are
  // occupied. A search state shares them across every word tried at a square.
  function placement(state,id){
    let site=state.placements.get(id);
    if(!site){
      const ids=id<0?state.unitIds:[...state.unitIds,id].sort((a,b)=>a-b);
      site={ids,slots:new Map(ids.map((cell,slot)=>[cell,slot]))};
      state.placements.set(id,site);
    }
    return site;
  }
  function byCell(units,ids,list){
    if(ids.every((id,k)=>units[id]===list[k]))return units;
    const effective=Array.isArray(units)?units.slice():{...units};
    ids.forEach((id,k)=>{effective[id]=list[k]});
    return effective;
  }
  // Lanes whose contacts coincide or lie within contactRadius, as the
  // lowest index of each group. Routes alone decide it, so cache by list.
  const funnelCache=new WeakMap();
  function funnels(paths){
    let root=funnelCache.get(paths);
    if(root)return root;
    root=paths.map((_,i)=>i);
    const find=i=>root[i]===i?i:root[i]=find(root[i]);
    for(let i=0;i<paths.length;i++)for(let j=i+1;j<paths.length;j++){
      const a=paths[i].samples[8],b=paths[j].samples[8];
      if(paths[i].to===paths[j].to||Math.hypot(a.x-b.x,a.y-b.y)/stride<=W.contactRadius){
        const x=find(i),y=find(j);
        root[Math.max(x,y)]=Math.min(x,y);
      }
    }
    for(let i=0;i<paths.length;i++)root[i]=find(i);
    funnelCache.set(paths,root);
    return root;
  }
  // Past the contact along the direction of travel, so behind the frontliner.
  function downstream(path,ally){
    const t=laneTangent(path);
    return ((ally%w-path.to%w)*t[16]+(Math.floor(ally/w)-Math.floor(path.to/w))*t[17])/stride>.25;
  }
  // A list holds the units of ids in the same order. Score-only results
  // return the list; other results index effective units by cell as before.
  const scratchTerms={};
  const emptyFronts=new Map();
  function field(units,detail=false,scoreOnly=false,ids,site,list){
    if(!ids){ids=[];units.forEach((unit,id)=>{if(unit)ids.push(id)})}
    if(!list)list=ids.map(id=>units[id]);
    if(scoreOnly&&auraOnly&&
        (!rules.advanced||!list.some(unit=>unit.stats.support))){
      return {points:0,list,shift:spatial?noShift:undefined};
    }
    const onlyAuras=scoreOnly&&auraOnly;

    // Aura-only previews have no enemies or routes. Skip the field maps,
    // tank assignments and second aura scan for these candidates.
    const paths=onlyAuras?[]:site?site.paths??=routes(ids):routes(ids);
    let fronts=onlyAuras?emptyFronts:site?.fronts;
    if(!fronts){
      fronts=new Map();
      for(const path of paths)fronts.set(path.to,(fronts.get(path.to)||0)+1);
      if(site)site.fronts=fronts;
    }
    const needsProjection=onlyAuras||spatial&&(rules.relics?.some(name=>name==='VULGAR'||name==='EXCITED')||
      rules.advanced&&list.some(unit=>unit.stats.auras.length));
    const projection=needsProjection?project(list,ids,detail,fronts,!onlyAuras,paths):null;
    const shift=projection?.shift||(spatial?noShift:undefined);
    if(projection)list=projection.effective;
    let hub=0;
    if(predict&&projection)for(let k=0;k<ids.length;k++){
      if(carries.has(ids[k])&&projection.incoming[k]?.useful)hub+=.3;
    }
    const room=W.auraOpen*(projection?.open||0);
    if(onlyAuras)return {points:hub+room,list,shift};
    const orders=detail?[]:null,rates={wood:0,ore:0,crystal:0};
    let competition,drawn;
    const pressure=projection?.pressure||incomingPressure(ids,paths,fronts),guards=projection?.guarded;
    let points=hub+room+(limited?-.2*ids.length*(ids.length+1)/rules.buildingLimit:0),curse=0,offenseTotal=0;
    // Raw values of the weighted terms, for tuning and preference learning.
    const terms=detail?{}:scratchTerms;
    terms.killbox=terms.breach=terms.mix=terms.lethality=terms.funnel=terms.frontline=terms.crowding=0;
    terms.auraOpen=projection?.open||0;
    terms.anchor=terms.areaRatio=terms.pierceRatio=terms.gaps=0;
    const slotOf=id=>site?site.slots.get(id):ids.indexOf(id);
    const survivalOf=slot=>{
      const focus=pressure.get(ids[slot])||0;
      if(!focus)return 1;
      const s=list[slot].stats,heal=projection?.incoming[slot]?.heal;
      return Math.min(1,(currentHp(ids[slot],s)+(heal||0)*12)*(1+s.armor/6.67)/(contactDamage*focus));
    };
    // Evaluate the actual contact square for each approach. Reward a
    // durable intercept where short attacks and overlapping auras can reach.
    // With nothing built, no route exists yet every entry is undefended.
    if(rules.advanced&&!ids.length&&enemies.length&&W.breach){terms.breach=-1;points-=W.breach}
    if(rules.advanced&&paths.length){
      if(split&&W.splitFront)points+=W.splitFront*Math.min(2,fronts.size);
      if(W.killbox||W.breach||W.gaps)points+=lethality(paths,ids,list,path=>6*survivalOf(slotOf(path.to)),terms,site);
      // Lanes that meet at one contact, or close enough to share splash and
      // burn, consolidate into one funnel, worth only as much as it holds.
      if(W.funnel&&paths.length>1){
        const root=funnels(paths);
        let funnel=0;
        for(let i=0;i<paths.length;i++){
          if(root[i]!==i)continue;
          let size=0,hold=0;
          for(let j=i;j<paths.length;j++)if(root[j]===i){size++;hold=Math.max(hold,survivalOf(slotOf(paths[j].to)))}
          funnel+=(size-1)*hold;
        }
        terms.funnel=funnel/(paths.length-1);
        points+=W.funnel*terms.funnel;
      }
      if(W.contactOverlap)for(const path of paths){
        const k=slotOf(path.to),tank=list[k].stats;
        if(tank.hp<W.contactHp&&!tank.classes.includes('Main Tank')&&!tank.classes.includes('Thorns'))continue;
        const {x,y}=path.samples[8];
        let overlap=0;
        for(let j=0;j<ids.length;j++){
          const s=list[j].stats,d=Math.hypot(x-ids[j]%w,y-Math.floor(ids[j]/w))/stride;
          if(s.shots&&d<=s.reach&&s.reach<=6)overlap+=.15;
          if(s.classes.includes('Artillery')&&d<=s.reach&&d>s.reach*.8)overlap+=.28;
          for(const a of s.auras)if((a.key==='burn_aura'||a.key==='slow_aura')&&d<=a.radius)overlap+=.24;
        }
        points+=W.contactOverlap*Math.min(1.5,overlap)/paths.length;
      }
      if(projection)for(const buff of projection.incoming)if(buff?.useful)points+=split?.05:.14;
    }
    let harvestGain=0;
    terms.crowding=-crowding(site?site.prime??=primeCost(ids,paths):primeCost(ids,paths),list);
    points+=terms.crowding;
    for(let slot=0;slot<ids.length;slot++){
      const id=ids[slot],{stats:s,kinds}=list[slot];
      const front=fronts.get(id)||0,focus=pressure.get(id)||0;
      // A cluster behind an exposed harvester is a likely subsequent target.
      // Only discount unguarded collectors outside allied firing range.
      let followUp=false;
      if(kinds&&!front&&guards?.[slot]===undefined&&paths.length){
        const threatened=paths.some(path=>{
          const k=site?site.slots.get(path.to):ids.indexOf(path.to);
          return list[k].kinds&&distance(path.to,id)<=3&&guards?.[k]===undefined;
        });
        if(threatened)followUp=!list.some(({stats:a},k)=>a.shots&&distance(ids[k],id)<=a.reach);
      }
      const heal=projection?.incoming[slot]?.heal;
      const armorFactor=1+s.armor/6.67;
      const hp=currentHp(id,s);
      const recovery=heal&&W.pressureAuras?Math.min(heal*12,Math.max(0,contactDamage*focus/armorFactor-hp)):(heal||0)*12;
      const health=(hp+recovery)*armorFactor;
      const survival=focus?Math.min(1,health/(contactDamage*focus)):1;
      if(opening&&front&&!kinds){
        const anchor=anchorValue(id)*front/paths.length;
        points+=anchor;terms.anchor+=anchor;
      }
      const uptime=followUp?.6:.25+.75*survival;
      points-=1.8*focus*(1-survival);
      if(W.legacyFront?front&&health>=450:front){
        // A frontliner shields allies behind it along the approach. Without
        // the legacy cutoff, its durability counts relative to its neighbors.
        let protectedValue=0,around=0,count=0;
        const x0=id%w,y0=(id-x0)/w,r2=16*stride*stride;
        for(let k=0;k<ids.length;k++){
          const ally=ids[k];
          if(k===slot)continue;
          if(W.legacyFront){if(distance(id,ally)>4)continue}
          else if((ally%w-x0)**2+((ally-ally%w)/w-y0)**2>r2)continue;
          if(!W.legacyFront){
            const a=list[k].stats;
            around+=a.hp*(1+a.armor/6.67);count++;
          }
          if(pressure.get(ally))continue;
          if(W.legacyFront?!paths.some(path=>path.to===id&&distance(path.from,ally)>distance(path.from,id)):
            !paths.some(path=>path.to===id&&downstream(path,ally)))continue;
          const back=list[k].stats;
          protectedValue+=back.effectiveDps/30*(W.legacyFront||!carries.has(ally)?1:1.5)+back.harvest+back.support;
        }
        if(W.legacyFront)points+=W.frontline*survival*Math.min(12,protectedValue);
        else{
          const relative=!count?1:Math.max(0,Math.min(1,(health/(health+around/count)-.35)/.3));
          const shielded=survival*relative*Math.min(12,protectedValue);
          terms.frontline+=shielded;
          points+=W.frontline*shielded;
        }
      }
      let target='',reason='',collections;
      const guardSlot=guards?.[slot],guard=guardSlot===undefined?undefined:ids[guardSlot];
      if(guard!==undefined){
        // A single tank absorbs 80% of the pressure, never multiple redirects.
        const tank=list[guardSlot].stats;
        points+=.8*(front?1:.2)*Math.min(1,tank.hp/500+tank.armor/20);
      }
      if(s.classes.includes('Support')){
        target='Support';reason='Auras only';
      }else if(kinds){
        let choices=reachable(id,kinds,s.reach);
        if(choices.length>1){
          choices=choices.filter(n=>n.remaining===undefined||n.remaining>(drawn?.get(n.id)||0));
          // A flexible collector can finish a small deficit even when a
          // different resource has a larger shortfall. Respect explicit goals.
          const priority=node=>{
            const k=node.kind,rate=rates[k],goalBonus=Number(goal===k)*1e8;
            if(!useBreakpoints)return goalBonus+Math.max(0,need(k)-rate*seconds);
            const output=s.harvest*uptime/(1+.35*(competition?.get(node.id)||0));
            const available=Number.isFinite(node.remaining)&&seconds>0?(node.remaining-(drawn?.get(node.id)||0))/seconds:Infinity;
            const gain=Math.min(output,available),budget=budgetFor[k];
            return goalBonus+weight*gain+incomePoints(budget,rate+gain)-incomePoints(budget,rate);
          };
          choices.sort((a,b)=>priority(b)-priority(a)||(competition?.get(a.id)||0)-(competition?.get(b.id)||0)||distance(id,a.id)-distance(id,b.id));
        }else if(choices.length&&choices[0].remaining<=(drawn?.get(choices[0].id)||0))choices=[];
        const node=choices[0];
        if(node){
          const capacity=nodes.length?1+(s.power.multi_harvest||0):1;
          let remaining=capacity,output=0;
          for(const match of choices){
            if(remaining<1e-9)break;
            const fraction=Math.min(1,remaining);
            const competitors=competition?.get(match.id)||0;
            const cycles=uptime*fraction/(s.interval*(1+.35*competitors));
            let rate=s.amount*cycles;
            if(match===node&&s.classes.includes('Speculator')&&s.power.crit>0){
              const crit=s.power.crit,chance=.1+.4*Math.min(1,crit/1000);
              const multiplier=1+(.1+.007*crit)/chance;
              rate+=cycles*chance*Math.max(1,Math.round(s.amount*(.35*multiplier-1)));
            }
            const potential=rate;
            let gain=cycles;
            if(Number.isFinite(match.remaining)&&seconds>0){
              drawn??=new Map();
              const spent=drawn.get(match.id)||0;
              const available=(match.remaining-spent)/seconds;
              gain=Math.min(gain,Math.max(0,available-rate));rate=Math.min(rate,available);
              drawn.set(match.id,Math.min(match.remaining,spent+rate*seconds));
            }
            harvestGain+=gain;
            if(detail)(collections??=[]).push({kind:match.kind,node:match.id===undefined?null:loc(match.id),
              rate,gain,uptime,potential});
            const occupied=potential>0?fraction*rate/potential:fraction;
            rates[match.kind]+=rate;output+=rate;remaining-=occupied;
            if(match.id!==undefined)(competition??=new Map()).set(match.id,competitors+occupied);
          }
          points+=(weight+(goal==='economy'||kinds.includes(goal)?2:0))*(output-s.harvest);
          if(autoEconomy&&wave>=7&&!s.classes.some(name=>name==='Speculator'||name==='Weightlifter')&&!W.thresholds)points-=.5*weight*output;
          if(detail){
            target=statName(node.kind)+(node.id===undefined?' (assumed)':' '+loc(node.id));
            reason=fmt(output)+'/s total';
          }
        }else{
          target='Idle';reason='No matching node in range';
          points-=weight*s.value+(goal==='economy'||kinds.includes(goal)?2*s.harvest:0);
        }
        if(node&&kinds.includes(goal)&&node.kind!==goal)points-=2*s.harvest;
        if(split&&!front)points+=.24/(1+Math.hypot(id%w-(w-1)/2,Math.floor(id/w)-(h-1)/2)/stride);
        if(front){points-=guard===undefined?1.2:.24;reason+=' · exposed'}
        if(followUp){points-=.8;reason+=' · unprotected if the first harvester falls'}
      }else{
        const cover=coverage(id,s.reach,paths);
        offenseTotal+=s.dps*(paths.length?cover:1)/30;
        if(s.curse&&(!paths.length||cover))curse=Math.max(curse,s.curse);
        const has=keys=>s.specials.some(([key])=>keys.includes(key));
        if(paths.length){
          const offense=(weight+(goal==='damage'?2:0))*s.effectiveDps/30;
          points+=offense*(1.4*cover*uptime-1);
          if(s.classes.includes('Artillery')){
            // Use distance at the projected contact point, not spawn distance.
            for(const path of paths){
              const {x,y}=path.samples[8];
              const d=Math.hypot(x-id%w,y-Math.floor(id/w))/stride;
              if(s.reach>0&&d<=s.reach)points+=.8*offense*d/s.reach/paths.length;
            }
          }
          if(front)points+=(guard===undefined?1:.2)*(Math.min(1.4,s.hp/220+s.armor/7)-.85-.25*s.support);
          else if(cover)points+=.12*cover;
        }
        if(detail){
          if(has(['armor_shred','poison','stun','slow'])||s.damage>=35){
            target='Strongest';reason=s.damage>=35?'Heavy hits':'Focus on durable enemies';
          }else if(s.shots>=1.5&&!has(['splash','chain'])){
            target='Weakest';reason='Fast finishing hits';
          }else{
            target='Nearest';reason=has(['splash','chain'])?'Hit the approaching group':'Protect the front';
          }
          if(paths.length)reason+=' · '+Math.round(cover*100)+'% route coverage'+(front?' · front line':'');
          if(paths.length&&!cover){target='Out of range';reason='No predicted contact'}
        }
      }
      if(rules.advanced&&paths.length){
        for(const aura of s.auras){
          if(aura.key!=='burn_aura'&&aura.key!=='slow_aura')continue;
          const exposure=coverage(id,aura.radius,paths);
          let boost=1;
          if(aura.key==='burn_aura'&&s.classes.includes('Freezerburn')){
            const chilled=paths.filter(path=>laneGeometry(path,id).near<=aura.radius&&ids.some((ally,k)=>{
              const source=list[k].stats;
              return source.power.slow&&laneGeometry(path,ally).near<=source.reach||
                source.auras.some(a=>a.key==='slow_aura'&&laneGeometry(path,ally).near<=a.radius);
            }));
            boost+=2*chilled.length/paths.length;
          }
          const raw=s.power[aura.key];
          points+=weight*.65*(exposure*boost*aura.strength-raw)/medianSpecial[aura.key];
        }
      }
      if(detail){
        if(guard!==undefined)reason+=' · 80% redirected to '+loc(guard);
        if(s.curse)reason+=' · Curse +'+fmt(s.curse*(rules.relics?.includes('OBSCENE')?2:1))+'% for 5s';
        if(s.primary)reason+=' · PRIMARY';
        if(s.bonus>1)reason+=' · ×'+s.bonus+' square';
        if(s.semantic>1)reason+=' · semantic ×'+fmt(s.semantic);
        if(heal)reason+=' · healing aura '+fmt(heal);
        if(focus)reason+=' · '+fmt(health)+' effective HP · '+Math.round(survival*100)+'% projected survival';
        orders.push({id,collections,followUp,anchor:carries.has(id),loc:loc(id),target,reason,front,exposed:followUp||front>0&&survival<1&&guard===undefined,reach:s.reach,classes:s.classes,auras:s.auras,guard,
          // Reported to the game overlay. Not used in scoring.
          dps:s.dps,hp:s.hp,armor:s.armor,harvest:s.harvest});
      }
    }
    const balance=scoreOnly?undefined:[];
    for(const b of budgets){
      const {kind,target,bank}=b,rate=rates[kind];
      points+=incomePoints(b,rate);
      if(balance){
        const projected=bank+seconds*rate;
        balance.push({kind,rate,projected,target,short:Math.max(0,target-projected)});
      }
    }
    // Credit one five-second shared-target window, not permanent damage.
    points+=offenseTotal*curse*(rules.relics?.includes('OBSCENE') ? .02 : .01)*Math.min(1,5/seconds);
    if(scoreOnly)return {points,list,shift};
    const result={points,paths,orders:orders||[],balance,harvestGain,links:projection?.links||[],shift};
    if(detail){
      if(!W.density&&!W.gaps&&!bufferWeight&&!greenWeight){
        delete terms.areaRatio;delete terms.pierceRatio;delete terms.gaps;delete terms.anchor;
      }
      result.terms=terms;
    }
    if(detail){
      result.unreachable=enemies.filter(id=>!paths.some(p=>p.from===id));
      // The rescored board may have gained a new carry this turn.
      if(rules.advanced){
        const ranked=orders.filter(o=>list[ids.indexOf(o.id)].stats.shots).map(o=>{
          const s=list[ids.indexOf(o.id)].stats;
          const power=s.effectiveDps*s.bonus*(s.primary?1.3:1)*(carries.has(o.id)?1.15:1);
          return {o,power};
        }).sort((a,b)=>b.power-a.power);
        for(const o of orders)o.anchor=false;
        for(const a of ranked.slice(0,2))if(a.power>=ranked[0].power*.6)a.o.anchor=true;
      }
      result.formation=paths.length?(split?'Split fronts':'Single front'):'';
      result.spread=Math.round(spread*180/Math.PI);
      result.effective=byCell(units,ids,list);
    }
    if(detail)result.nodeBalances=nodes.filter(n=>Number.isFinite(n.remaining)).map(n=>({
      loc:loc(n.id),remaining:Math.max(0,n.remaining-(drawn?.get(n.id)||0))
    }));
    if(!detail)result.effective=byCell(units,ids,list);
    return result;
  }
  // Score-only calls consume this list synchronously. Nothing in a search
  // state or the returned plan retains it.
  const previewList=[];
  // Geometric changes are shared by words with the same initial at a square.
  function evaluate(state,id,name,changes,mod=false){
    let future=state.future;
    if(predict&&!mod){
      const key=id*26+name.charCodeAt(0)-65;
      const cached=state.previews.get(key);
      if(cached)future=cached;
      else{
        const cells=state.cells,x=id%w;
        const nearAt=d=>isPiece(cells[id+w*d])||x+d>=0&&x+d<w&&isPiece(cells[id+d]);
        const near=nearAt(stride)||nearAt(-stride)||nearAt(2*stride)||nearAt(-2*stride);
        if(future.points||coldScale||near){
          // Forecasts retain no reference to the temporarily placed word.
          const old=cells[id];
          cells[id]=name;
          try{future=coldScale&&!near&&future.base===0&&future.axes&&future.pieces?
            carryForecast(cells,future,id):forecast(cells,future,id)}
          finally{cells[id]=old}
        }
        state.previews.set(key,future);
      }
    }
    let position=state.position,shift,placed;
    if(tactical&&auraOnly&&(!rules.advanced||
        state.shift===noShift&&changes.every(([,u])=>!u.stats.support))){
      shift=state.shift;placed=changes[0][1].stats;
    }else if(tactical){
      const site=placement(state,mod?-1:id),ids=site.ids,list=previewList;
      list.length=ids.length;
      for(let k=0;k<ids.length;k++)list[k]=state.units[ids[k]];
      for(const [index,unit] of changes)list[site.slots.get(index)]=unit;
      const result=field(null,false,true,ids,site,list);
      position=result.points;shift=result.shift;placed=result.list[site.slots.get(id)].stats;
    }
    return {position,future,shift,placed,bonus:position-state.position+future.points-state.future.points};
  }
  function start(cells,units){
    const unitIds=[];units.forEach((unit,id)=>{if(unit)unitIds.push(id)});
    if(!carries.size&&rules.advanced){
      const ceiling=id=>{
        const s=units[id].stats;
        return s.effectiveDps*(s.primary?1.3:1)*s.bonus*(rules.mastered?.includes(cells[id])?1.3:1);
      };
      const towers=unitIds.filter(id=>units[id].stats.shots).sort((a,b)=>ceiling(b)-ceiling(a));
      for(const id of towers.slice(0,2))if(ceiling(id)>=.6*ceiling(towers[0]))carries.add(id);
    }
    const initial=tactical?field(units,false,true,unitIds):{points:0};
    return {cells,units,unitIds,position:initial.points,shift:initial.shift,future:forecast(cells),previews:new Map(),placements:new Map()};
  }
  const accessible=(id,kind,reach)=>!nodes.length||nodes.some(n=>n.kind===kind&&n.remaining!==0&&distance(id,n.id)<=reach);
  return {active,tactical,sites,civilians,carries,navigate,focusSites,sampled:large,candidateSites,start,evaluate,field,accessible,
    contested:rules.advanced&&enemies.length>0,
    terrain,director,weights:W,forecast,income:(kind,rate)=>incomePoints(budgetFor[kind],rate)+weight*rate};
}
