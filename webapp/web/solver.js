const roles={
  combo:['Meta-word','Largest estimated team bonus over placing the same building alone. Points compare unlike stats and exclude the building’s standalone value.'],
  attack:['Attack tower','Direct damage per second, before critical hits and special effects.'],
  support:['Support tower','Healing, armor, damage and fire-rate auras. Each aura is divided by its typical strength before adding.'],
  tank:['Defense tower','Effective hit points: HP raised by armor. Damage and other strengths do not count.'],
  wood:['Wood harvester','Base wood per second with a node in range.'],
  ore:['Ore harvester','Base ore per second with a node in range.'],
  crystal:['Crystal harvester','Base crystal per second with a node in range.'],
  quality:['Quality mod','Quality modifier ranked by estimated team gain on an available host, otherwise by stat budget.'],
  action:['Action mod','Action modifier ranked by estimated team gain on an available host, otherwise by stat budget.']
};
const pretty={dmg_buff_aura:'Damage aura',armor_buff_aura:'Armor aura',firerate_buff_aura:'Fire rate aura',toughness:'HP',crit:'Crit',multi_harvest:'Multi-harvest'};
const auraScale={heal_aura:17.82,dmg_buff_aura:14.7,armor_buff_aura:17.02,firerate_buff_aura:16.8};
const statName=k=>pretty[k]||k[0].toUpperCase()+k.slice(1).replaceAll('_',' ');
const fmt=n=>Number(n.toFixed(2)).toString();
const pts=ch=>[...'AEIOULNSTR DG BCMP FHVWY K - - JX - QZ'.split(' ')].findIndex(g=>g.includes(ch))+1;
// Keep both generations bounded. A cached null (no forecast) is a hit.
function twoGenerationCache(capacity){
  let current=new Map(),previous=new Map();
  return {
    get(key){
      const value=current.get(key);
      return value===undefined?previous.get(key):value;
    },
    set(key,value){
      if(current.size>=capacity){previous=current;current=new Map()}
      current.set(key,value);
    }
  };
}
const tileIndex=ch=>ch==='?'?26:ch.charCodeAt(0)-65;
// Count every upgraded tile (including repeats). Short, playable words
// contribute more, and each role is normalized independently of its size.
const roleTables=new WeakMap();
function roleFrequencies(dict){
  if(dict.index?.freqTower)return dict.index;
  let table=roleTables.get(dict);
  if(table)return table;
  const freqTower=new Float64Array(26),freqHarvester=new Float64Array(26),freqMod=new Float64Array(26);
  for(const [word,type] of dict.values()){
    const freq=type==='T'?freqTower:type==='H'?freqHarvester:freqMod;
    const weight=1/(word.length*word.length);
    for(let j=0;j<word.length;j++)freq[word.charCodeAt(j)-65]+=weight;
  }
  for(const freq of [freqTower,freqHarvester,freqMod]){
    const max=Math.max(...freq)||1;
    for(let i=0;i<26;i++)freq[i]/=max;
  }
  table={freqTower,freqHarvester,freqMod};
  roleTables.set(dict,table);
  return table;
}
function rackTiles(rack){
  const counts=new Int8Array(27);
  let mask=0;
  for(const ch of rack){
    const i=tileIndex(ch);
    counts[i]++;
    if(i<26)mask|=1<<i;
  }
  return {counts,mask};
}
// Rows stay in length order. Build masks lazily and reuse them across rack edits.
const wordMasks=new WeakMap();
function masksFor(source){
  if(!wordMasks.has(source))wordMasks.set(source,new Uint32Array(source.size??source.length));
  return wordMasks.get(source);
}
function letterMask(word){
  let mask=0;
  for(let i=0;i<word.length;i++)mask|=1<<(word.charCodeAt(i)-65);
  return mask;
}
// Return -1 on failure, otherwise the number of blanks spent, or the cost
// of the consumed tiles at the supplied prices. Restore the scratch counts.
function tileCost(tiles,word,mask,prices){
  const counts=tiles.counts;
  if(!counts[26]&&(mask&~tiles.mask))return -1;
  let missing=0,cost=0,i=0;
  while(i<word.length){
    const k=word.charCodeAt(i++)-65;
    if(--counts[k]<0){
      if(++missing>counts[26])break;
    }else if(prices)cost+=prices[k];
  }
  while(i)counts[word.charCodeAt(--i)-65]++;
  if(missing>counts[26])return -1;
  return prices?cost+missing*prices[26]:missing;
}
function remaining(rack,word){
  if(word.length>rack.length)return null;
  const {counts}=rackTiles(rack);
  for(const ch of word){
    const k=tileIndex(ch);
    if(counts[k])counts[k]--;
    else if(!counts[26])return null;
    else counts[26]--;
  }
  // Consume the first occurrence of each tile, preserving display order.
  const left=new Array(rack.length-word.length);
  let j=left.length;
  for(let i=rack.length-1;j&&i>=0;i--)if(counts[tileIndex(rack[i])]-- > 0)left[--j]=rack[i];
  return left.join('');
}
// Consume one copy per full name. A scanned initial alone is ambiguous.
function unusedInventory(inventory=[],placed){
  const left=inventory.slice();
  for(const word of placed){
    const i=left.indexOf(word);
    if(i>=0)left.splice(i,1);
    if(!left.length)break;
  }
  return left;
}
// Both solvers and next-rack forecasts use the same length-ordered candidates.
// Array and Map fixtures keep a plain path independent of the packed index.
function* matchingRows(source,rack,max=rack.length,batches=false){
  const tiles=rackTiles(rack);
  max=Math.min(max,rack.length);
  if(source.matchesRack){
    yield* source.matchesRack(tiles,max,batches);
    return;
  }
  const masks=masksFor(source);
  let index=0;
  for(const row of source.values()){
    const word=row[0];
    if(word.length>max)break;
    if(batches&&!(index&511))yield null;
    const mask=masks[index++]||=letterMask(word);
    const missing=tileCost(tiles,word,mask);
    if(missing>=0)yield {row,mask,missing};
  }
}
function* singleMatches(rows,rack,max,inventory){
  const free=new Set(inventory);
  for(const word of free){
    const row=rows.get?rows.get(word):rows.find(r=>r[0]===word);
    if(row?.[1]==='T'||row?.[1]==='H')yield {row,missing:0,inventory:true};
    else free.delete(word);
  }
  for(const match of matchingRows(rows,rack,max)){
    if(!free.has(match.row[0]))yield match;
  }
}
function solve(rows,rack,options={}){
  const {perTile=false,first='',effect='',max=15,support=''}=options;
  const groups=Object.fromEntries(Object.keys(roles).map(k=>[k,[]]));
  const all=[];
  for(const {row:r,missing,inventory} of singleMatches(rows,rack,max,options.inventory)){
    const [word,type]=r;
    if(first&&!word.startsWith(first))continue;
    const row={word,type,missing};
    if(inventory)row.inventory=true;
    const add=(role,score,headline,detail,extra,tie=0,plan=null,team='',stats=null,notes=[])=>{
      const item={...row,role,score:score/(perTile&&!inventory?word.length:1),headline,detail,extra,tie,plan,team,stats,notes};
      groups[role].push(item);
      if(!row.added){all.push(item);row.added=true}
    };
    if(type==='T'||type==='H'){
      const rated=ratePlacement(r,options.context,inventory,support);
      for(const [role,{s,p,score,gain,allies}] of Object.entries(rated)){
        const powers=s.specials.map(([k,v])=>statName(k)+' '+fmt(v)).join(' / ');
        const defense=fmt(s.hp)+' HP · '+fmt(s.armor)+' armor';
        const out=fmt(s.dps)+' DPS',distance=fmt(s.reach)+' range';
        const base=fmt(s.damage)+' damage × '+fmt(s.shots)+' hits/s';
        const change=allies?(allies>0?'+':'')+fmt(allies)+({attack:' DPS',tank:' HP',support:' aura score'}[role]||'/s')+' on existing buildings':'';
        let head,detail,extra,tie=s.reach;
        if(role==='combo'){
          head='+'+fmt(gain)+' team pts';detail=type==='T'?out:fmt(s.harvest)+'/s · '+r[5].map(statName).join(' · ');
          extra=[defense,distance,powers];tie=s.value;
        }else if(role==='attack'){
          head=out;detail=powers||distance;extra=[base,defense,powers?distance:''];
        }else if(role==='support'){
          head=s.auras.filter(a=>support?auraSides[support].includes(a.key):auraScale[a.key]||a.key==='harvest_aura').map(a=>statName(a.key)+' '+fmt(a.strength)).join(' / ');
          detail=defense;extra=[base,distance];tie=s.hp;
        }else if(role==='tank'){
          head=Math.round(effectiveHp(s))+' effective HP';detail=fmt(s.hp)+' HP · '+fmt(s.armor)+' armor';extra=[out,distance,powers];tie=s.hp;
        }else{
          head=fmt(s.harvest)+'/s';detail=r[5].map(statName).join(' · ');extra=[fmt(s.amount)+' every '+fmt(s.interval)+'s',distance,defense,powers];
        }
        if(s.classes.length)extra.push(s.classes.join(' + '));
        if(p)extra.push(change,...p.notes);
        const team=p&&allies&&role==='attack'?fmt(s.dps+allies)+' team DPS gain':'';
        add(role,score,head,detail,extra,tie,p,team,s,p?[change,...p.notes].filter(Boolean):[]);
      }
    }else{
      if(options.context?.rules.slots===0||options.context?.full&&!options.context.hosts.length)continue;
      if(effect&&!r[3].some(([k])=>k===effect))continue;
      const effects=r[3].map(([k,op,v])=>statName(k)+' '+(op==='mult'?'×':op==='add'?'+':'')+fmt(v));
      const fit=rateModifier(r,options.context);
      if(fit){
        row.attachment=fit;
        effects.unshift(fit.host+' '+fit.loc+' · '+fmt(fit.gain)+' pts'+(fit.semantic>1?' · semantic ×'+fmt(fit.semantic):''));
      }
      add(type==='Q'?'quality':'action',fit?fit.gain:r[2],effects[0],effects.slice(1).join(' / ')||fmt(r[2])+' budget',[effects.length>1?fmt(r[2])+' budget':'',r[3].some(d=>d[1]==='grant')?'Granted effects use raw stat values.':'']);
    }
  }
  const compare=(a,b)=>Math.round((b.score-a.score)*1e8)||b.tie-a.tie||a.word.length-b.word.length||a.word.localeCompare(b.word);
  for(const entries of Object.values(groups))entries.sort(compare);
  return {groups,all};
}
