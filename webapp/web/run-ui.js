// Run settings panel. wireRun() builds it once and runRules() returns a plain
// snapshot for the planner. Rank talents, mastery and the semantic journal persist.
const runUI=(()=>{
  const RELICS=['AURAL','TOUGH','FARSIGHTED','ARMORED','CALLOUSED','POETIC','HARVESTING','SKEWERING',
    'PRIMARY','CLASSIST','EXE','VULGAR','OBSCENE','FANCY','EXCITED','SAVED','EXPERIENCED','ESCALATING','NOMADIC','RESOURCEFUL'];
  const TALENTS=['ANGRY','GREEDY','SWIFT','VICIOUS','FURIOUS','GLUTTONOUS','INFLUENTIAL','CHARISMATIC','MERCILESS','VISIONARY'];
  const STATS=['damage','armor','toughness','attack_speed','range','crit','multishot','pierce','splash','chain','stun',
    'poison','slow','knockback','armor_shred','heal_aura','armor_buff_aura','dmg_buff_aura','firerate_buff_aura',
    'burn_aura','slow_aura','harvest_aura','harvest_speed','harvest_amount','harvest_range','multi_harvest'];
  // Harvester stats only come from Gold upgrades.
  const HARVEST=['harvest_speed','harvest_amount','harvest_range','multi_harvest'];
  const TIERS=['silver','gold','diamond'];
  const KEY='babbleScout.run',WORD=/^[A-Z]{3,15}$/;
  const state={relics:[],talents:[],mastered:[],upgrades:{},semantic:{},buildingLimit:0,advanced:true};
  const cap=s=>s[0].toUpperCase()+s.slice(1);
  const label=k=>typeof statName==='function'?statName(k):cap(k.replaceAll('_',' '));
  const pairKey=(a,b)=>a<b?a+' '+b:b+' '+a;
  const byKey=(a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0;
  const store=()=>{try{return localStorage}catch(e){return null}};

  // Each mutator returns an error message, or '' once state has changed.
  function toggle(kind,name,on){
    const known=kind==='relics'?RELICS:kind==='talents'?TALENTS:[];
    if(!known.includes(name))return 'Unknown '+kind.slice(0,-1)+' '+name+'.';
    state[kind]=state[kind].filter(n=>n!==name);
    if(on)state[kind].push(name);
    return '';
  }
  function setMastered(text){
    const words=[...new Set(String(text).toUpperCase().split(/[^A-Z]+/).filter(Boolean))];
    const bad=words.find(w=>!WORD.test(w));
    if(bad)return bad+' is not a word of 3 to 15 letters.';
    state.mastered=words;
    return '';
  }
  function semanticPair(a,b,value){
    a=String(a).trim().toUpperCase();b=String(b).trim().toUpperCase();
    if(!WORD.test(a)||!WORD.test(b))return {error:'Enter two words of 3 to 15 letters.'};
    const m=Number(value);
    if(!(m>=1&&m<=1.5))return {error:'Use a multiplier from 1 to 1.5.'};
    return {key:pairKey(a,b),value:Math.round(m*100)/100};
  }
  function addSemantic(a,b,value){
    const pair=semanticPair(a,b,value);
    if(pair.error)return pair.error;
    state.semantic[pair.key]=pair.value;
    return '';
  }
  // One pair per line, such as "FORT QUICK 1.25" or "FIRE + HOT ×1.25".
  // A batch is all or nothing so a typo never half-imports.
  function importSemantic(text){
    const lines=String(text).split(/\r?\n/),pairs=[],errors=[];
    if(lines.length>500)return {error:'Paste at most 500 lines at a time.',count:0};
    lines.forEach((line,i)=>{
      if(!line.trim())return;
      const m=line.match(/^\s*([A-Za-z]+)[\s,;+]+([A-Za-z]+)[\s,;:=+]+[×xX*]?\s*(\d*\.?\d+)\s*$/);
      const pair=m?semanticPair(m[1],m[2],m[3]):{error:'Use two words and a multiplier.'};
      if(pair.error)errors.push('Line '+(i+1)+': '+pair.error);else pairs.push(pair);
    });
    if(errors.length)return {error:errors.slice(0,3).join(' ')+(errors.length>3?' ('+errors.length+' lines need fixes.)':''),count:0};
    if(!pairs.length)return {error:'Paste at least one pair.',count:0};
    for(const {key,value} of pairs)state.semantic[key]=value;
    return {error:'',count:pairs.length};
  }
  function addUpgrade(letter,tier,stat,value){
    letter=String(letter).toUpperCase();
    if(!/^[A-Z]$/.test(letter))return 'Choose a letter.';
    if(!STATS.includes(stat))return 'Choose a stat.';
    if(HARVEST.includes(stat))tier='gold';
    if(!TIERS.includes(tier))return 'Choose a tier.';
    const v=Number(value);
    if(!(v>0&&v<=1e4))return 'Enter the positive amount shown in the game.';
    state.upgrades[letter]={tier,stat,value:v};
    return '';
  }
  function setLimit(value){
    const n=Number(value);
    if(!Number.isInteger(n)||n<0||n>999)return 'Use a whole number for the building limit. 0 means unlimited.';
    state.buildingLimit=n;
    return '';
  }
  function rules(){
    return {
      relics:RELICS.filter(n=>state.relics.includes(n)),
      talents:TALENTS.filter(n=>state.talents.includes(n)),
      mastered:[...state.mastered],
      upgrades:Object.fromEntries(Object.entries(state.upgrades).sort(byKey).map(([k,u])=>[k,{...u}])),
      buildingLimit:state.buildingLimit,
      semantic:{...state.semantic},
      advanced:state.advanced,
    };
  }
  function load(storage){
    try{
      const saved=JSON.parse(storage?.getItem(KEY)||'null');
      if(Array.isArray(saved?.talents))state.talents=TALENTS.filter(name=>saved.talents.includes(name));
      if(Array.isArray(saved?.mastered))state.mastered=[...new Set(saved.mastered.filter(w=>WORD.test(w)))];
      if(saved?.semantic&&typeof saved.semantic==='object')for(const [k,v] of Object.entries(saved.semantic)){
        const [a,b,...rest]=k.split(' ');
        if(!rest.length&&WORD.test(a)&&WORD.test(b||'')&&k===pairKey(a,b)&&v>=1&&v<=1.5)state.semantic[k]=v;
      }
    }catch(e){}
  }
  function save(storage){
    try{storage?.setItem(KEY,JSON.stringify({talents:state.talents,mastered:state.mastered,semantic:state.semantic}))}catch(e){}
  }

  const byId=id=>document.getElementById(id);
  let wired=false;
  function summary(){
    const n={relic:state.relics.length,talent:state.talents.length,upgrade:Object.keys(state.upgrades).length,pair:Object.keys(state.semantic).length};
    const parts=Object.entries(n).filter(([,c])=>c).map(([w,c])=>c+' '+w+(c>1?'s':''));
    if(state.mastered.length)parts.push(state.mastered.length+' mastered');
    byId('runLabel').textContent=parts.slice(0,3).join(' · ')+(parts.length>3?' …':'')||'Defaults';
  }
  function list(root,items,refocus){
    root.replaceChildren(...items.map(([text,name,remove])=>{
      const li=document.createElement('li'),button=document.createElement('button');
      button.type='button';button.textContent='×';button.title=name;button.setAttribute('aria-label',name);
      button.onclick=()=>{remove();changed();byId(refocus).focus()};
      li.append(text,button);
      return li;
    }));
  }
  function drawLists(){
    list(byId('runUpList'),Object.entries(state.upgrades).sort(byKey).map(([k,u])=>
      [k+' · '+cap(u.tier)+' · '+label(u.stat)+' +'+u.value,'Remove the '+k+' upgrade',()=>delete state.upgrades[k]]),'runUpAdd');
    list(byId('runSemList'),Object.entries(state.semantic).sort(byKey).map(([k,m])=>
      [k.replace(' ',' + ')+' ×'+m,'Remove '+k.replace(' ',' + '),()=>delete state.semantic[k]]),'runSemAdd');
  }
  function changed(){
    byId('runError').textContent='';
    drawLists();summary();save(store());
    if(typeof render==='function')render();
  }
  // Show the error and keep the previous valid state, or apply the change.
  function report(error,field,clear=[]){
    if(error){byId('runError').textContent=error;if(field)byId(field).focus();return}
    for(const id of clear)byId(id).value='';
    changed();
  }
  function wire(){
    if(wired)return;
    wired=true;
    load(store());
    for(const [kind,names] of [['relics',RELICS],['talents',TALENTS]]){
      byId(kind==='relics'?'runRelics':'runTalents').replaceChildren(...names.map(name=>{
        const box=document.createElement('label'),input=document.createElement('input');
        input.type='checkbox';input.value=name;input.checked=state[kind].includes(name);
        input.onchange=()=>report(toggle(kind,name,input.checked));
        box.append(input,name);
        return box;
      }));
    }
    const letter=byId('runUpLetter'),tier=byId('runUpTier'),stat=byId('runUpStat');
    for(const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ')letter.add(new Option(c,c));
    for(const k of STATS)stat.add(new Option(label(k)+(HARVEST.includes(k)?' (Gold)':''),k));
    stat.onchange=()=>{
      const harvest=HARVEST.includes(stat.value);
      if(harvest)tier.value='gold';
      tier.disabled=harvest;
    };
    const addUp=()=>report(addUpgrade(letter.value,tier.value,stat.value,byId('runUpValue').value),'runUpValue',['runUpValue']);
    const addSem=()=>report(addSemantic(byId('runSemA').value,byId('runSemB').value,byId('runSemMult').value),'runSemA',['runSemA','runSemB','runSemMult']);
    byId('runUpAdd').onclick=addUp;
    byId('runSemAdd').onclick=addSem;
    for(const [ids,add] of [[['runUpValue'],addUp],[['runSemA','runSemB','runSemMult'],addSem]])
      for(const id of ids)byId(id).onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();add()}};
    byId('runSemImport').onclick=()=>{
      const paste=byId('runSemPaste'),{error,count}=importSemantic(paste.value);
      byId('runSemStatus').textContent='';
      report(error,'runSemPaste',['runSemPaste']);
      if(!error)byId('runSemStatus').textContent='Imported '+count+(count===1?' pair.':' pairs.');
    };
    const mastered=byId('runMastered');
    mastered.value=state.mastered.join(', ');
    mastered.onchange=()=>{
      const error=setMastered(mastered.value);
      if(!error)mastered.value=state.mastered.join(', ');
      report(error,'runMastered');
    };
    const limit=byId('runLimit');
    limit.value=state.buildingLimit;
    limit.onchange=()=>report(setLimit(limit.value),'runLimit');
    const advanced=byId('runAdvanced');
    advanced.checked=state.advanced;
    advanced.onchange=()=>{state.advanced=advanced.checked;changed()};
    drawLists();summary();
  }
  function recordUpgrade(card){
    const error=addUpgrade(card.letter,card.tier,card.stat,card.value);
    if(!error)changed();
    return error;
  }
  function setUpgrades(upgrades){
    state.upgrades={...upgrades};
    if(wired){drawLists();summary()}
  }
  return {wire,rules,setUpgrades,recordUpgrade,toggle,setMastered,addSemantic,importSemantic,addUpgrade,setLimit,load,save,RELICS,TALENTS,STATS,HARVEST};
})();
function wireRun(){runUI.wire()}
function runRules(){return runUI.rules()}
