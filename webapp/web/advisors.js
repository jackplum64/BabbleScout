// Advisor panels for secret classes and relic drafts. The ranking logic lives in
// class-advisor.js and relic-advisor.js. This file handles the DOM and timing:
// work is deferred, runs only for open panels, and a newer refresh cancels it.
const advisorUI=(()=>{
  const FALLBACK=['AURAL','TOUGH','FARSIGHTED','ARMORED','CALLOUSED','POETIC','HARVESTING','SKEWERING',
    'PRIMARY','CLASSIST','EXE','VULGAR','OBSCENE','FANCY','EXCITED'];
  const relicNames=()=>typeof runUI==='object'&&runUI.RELICS||FALLBACK;
  const esc=s=>String(s).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
  const num=n=>Number.isFinite(n)?(n>0?'+':n<0?'−':'')+Math.abs(n).toFixed(Math.abs(n)>=10?1:2).replace(/\.?0+$/,''):'';
  const pct=p=>Math.round(Math.max(0,Math.min(1,p||0))*100)+'%';
  const byId=id=>document.getElementById(id);
  let latest=null,timer=0,token=0,offered=['','',''];
  const dirty={classes:true,relics:true};

  // A snapshot keeps a deferred computation consistent with the refresh that asked for it.
  // The app's globals are read with typeof guards so the panel also loads alone.
  function snapshot(context){
    let strategy={};
    try{if(typeof strategyInput==='function')strategy=strategyInput()}catch(e){}
    if(context?.strategy?.director)strategy={...strategy,director:context.strategy.director};
    return {
      dict:typeof dictionary!=='undefined'?dictionary:null,
      rows:typeof rows!=='undefined'?rows:null,
      board:(typeof board!=='undefined'&&board||[]).map(r=>r.slice()),
      equipped:{...(typeof equipped!=='undefined'&&equipped||{})},
      rack:typeof rack!=='undefined'?rack:'',
      rules:context?.rules||{},
      bonuses:!!(typeof document==='object'&&byId('bonuses')?.checked),
      strategy,
    };
  }

  function classHTML(r){
    if(!r)return '<p class="hint">Class advice is unavailable.</p>';
    let html='';
    if(!r.advanced)html+='<p class="advisornote">Classes below follow the game’s thresholds, but point estimates ignore class effects. Turn on <b>Model tower classes and spatial auras</b> in Run settings to include them.</p>';
    if(r.classist)html+='<p class="hint">CLASSIST lowers each requirement to two thirds.</p>';
    if(r.moves?.length){
      html+='<h4>One move away</h4><ol class="advisorlist">'+r.moves.map(m=>
        '<li><span>'+esc(m.text)+'</span>'+(Number.isFinite(m.value)&&Math.abs(m.value)>=.005?'<b>'+num(m.value)+' pts</b>':'')+'</li>').join('')+'</ol>';
    }
    if(r.near?.length){
      html+='<h4>Close to a class</h4><ul class="advisorlist near">'+r.near.map(n=>
        '<li><span><b>'+esc(n.cls)+'</b> · '+esc(n.word)+' at '+esc(n.loc)+
        (n.missing?.length?'<small>Needs '+n.missing.map(m=>esc(m.label)+' '+fmtNeed(m)).join(', ')+'</small>':'')+
        '</span><span class="progress" role="img" aria-label="'+pct(n.progress)+' complete"><i style="width:'+pct(n.progress)+'"></i></span><b>'+pct(n.progress)+'</b></li>').join('')+'</ul>';
    }
    if(r.active?.length){
      html+='<h4>Active now</h4><ul class="advisorchips">'+r.active.map(a=>
        '<li>'+esc(a.word)+' '+esc(a.loc)+' · '+a.classes.map(esc).join(', ')+'</li>').join('')+'</ul>';
    }
    if(!r.moves?.length&&!r.near?.length&&!r.active?.length)html+='<p class="hint">No class is within reach of this board and rack yet. Add buildings or tiles to see progress.</p>';
    if(r.partial)html+='<p class="hint">The search stopped early to keep the app responsive, so some moves may be missing.</p>';
    return html;
  }
  function fmtNeed(m){
    const f=n=>Number.isFinite(n)?String(Math.round(n*100)/100):'?';
    return f(m.have)+'/'+f(m.need);
  }
  function relicHTML(r){
    if(!r)return '<p class="hint">Relic advice is unavailable.</p>';
    if(!r.ranked?.length)return '<p class="hint">Choose the relics on offer to rank them.</p>';
    let html='<ol class="advisorlist relics">'+r.ranked.map((x,i)=>{
      const gained=(x.classes?.gained||[]).map(c=>c.word+' '+c.loc+' gains '+c.cls);
      const lost=(x.classes?.lost||[]).map(c=>c.word+' '+c.loc+' loses '+c.cls);
      // Skip notes the summary already says.
      const said=(x.why||'').toLowerCase();
      const notes=[...gained,...lost,...(x.notes||[]).filter(n=>!said.includes(n.replace(/\.$/,'').toLowerCase()))];
      const score=x.owned?'Owned':!x.modeled?'Not modeled':num(x.score)+' pts';
      return '<li'+(i===0&&!x.owned&&x.modeled&&x.score>0?' class="best"':'')+'><span><b>'+esc(x.relic)+'</b> '+esc(x.why||'')+
        (Number.isFinite(x.board)||Number.isFinite(x.play)?'<small>Board '+num(x.board||0)+' · Next play '+num(x.play||0)+'</small>':'')+
        (notes.length?'<small>'+notes.map(esc).join(' · ')+'</small>':'')+'</span><b>'+score+'</b></li>';
    }).join('')+'</ol>';
    if(r.partial)html+='<p class="hint">Some relics were estimated with a shorter search to stay responsive.</p>';
    return html;
  }

  function show(id,html){const el=byId(id);if(el)el.innerHTML=html}
  function badge(id,text){const el=byId(id);if(el)el.textContent=text}
  function runClasses(job){
    if(!latest)return;
    if(typeof classAdvice!=='function'){show('classBody',classHTML(null));badge('classBadge','');return}
    try{
      const r=classAdvice(latest.context,latest.all,latest.env);
      if(job!==token)return;
      show('classBody',classHTML(r));
      const parts=[];
      if(r.active?.length)parts.push(r.active.reduce((n,a)=>n+a.classes.length,0)+' active');
      if(r.moves?.length)parts.push(r.moves.length+' in one move');
      badge('classBadge',parts.join(' · ')||(r.near?.length?r.near.length+' close':'None yet'));
      dirty.classes=false;
    }catch(e){
      console.error('Class advisor failed',e);
      show('classBody','<p class="advisornote">Class advice failed for this board. Other results are unaffected.</p>');
    }
  }
  function runRelics(job){
    if(!latest)return;
    const picks=offered.filter(Boolean);
    badge('relicBadge',picks.length?picks.length+' offered':'Pick up to 3');
    if(!picks.length){show('relicBody',relicHTML({ranked:[]}));dirty.relics=false;return}
    if(typeof relicAdvice!=='function'){show('relicBody',relicHTML(null));return}
    try{
      const r=relicAdvice(picks,latest.env,{all:latest.all});
      if(job!==token)return;
      show('relicBody',relicHTML(r));
      const best=r.ranked?.find(x=>!x.owned&&x.modeled);
      if(best)badge('relicBadge','Best: '+best.relic);
      dirty.relics=false;
    }catch(e){
      console.error('Relic advisor failed',e);
      show('relicBody','<p class="advisornote">Relic ranking failed for this board. Other results are unaffected.</p>');
    }
  }
  // Each panel runs in its own task so typing stays responsive.
  function schedule(){
    clearTimeout(timer);
    const job=++token;
    const steps=[];
    if(byId('classAdvisor')?.open&&dirty.classes)steps.push(runClasses);
    if(byId('relicAdvisor')?.open&&dirty.relics)steps.push(runRelics);
    const next=()=>{
      if(job!==token||!steps.length)return;
      steps.shift()(job);
      if(steps.length)timer=setTimeout(next,0);
    };
    if(steps.length)timer=setTimeout(next,30);
  }
  function refresh(context,all,groups){
    latest={context:context||null,all:all||[],groups:groups||{},env:snapshot(context)};
    dirty.classes=dirty.relics=true;
    schedule();
  }
  function wire(){
    const root=byId('advisors');
    if(!root||root.dataset.wired)return;
    root.dataset.wired='1';
    const owned=()=>latest?.env.rules.relics||[];
    root.innerHTML=
      '<details id="classAdvisor" class="advisor"><summary><span class="boardicon" aria-hidden="true">◆</span><b>Secret classes</b>'+
      '<span class="badge" id="classBadge"></span><svg class="chev"><use href="#down"/></svg></summary>'+
      '<div class="advisorbody"><p class="hint">Classes unlock when a building meets every threshold. Suggestions use only words from your rack and free slots.</p>'+
      '<div id="classBody" aria-live="polite"></div></div></details>'+
      '<details id="relicAdvisor" class="advisor"><summary><span class="boardicon" aria-hidden="true">✚</span><b>Relic draft</b>'+
      '<span class="badge" id="relicBadge">Pick up to 3</span><svg class="chev"><use href="#down"/></svg></summary>'+
      '<div class="advisorbody"><p class="hint">Choose the relics you are offered. Each is scored against your current board, rack and run settings in planning points.</p>'+
      '<div class="relicpicks">'+[1,2,3].map(i=>'<label>Offer '+i+'<select id="relicOffer'+i+'"></select></label>').join('')+'</div>'+
      '<div id="relicBody" aria-live="polite"></div></div></details>';
    const fill=()=>[1,2,3].forEach(i=>{
      const select=byId('relicOffer'+i),have=owned();
      select.replaceChildren(new Option('None',''),...relicNames().map(n=>new Option(n+(have.includes(n)?' (owned)':''),n)));
      select.value=offered[i-1];
    });
    fill();
    [1,2,3].forEach(i=>byId('relicOffer'+i).onchange=e=>{offered[i-1]=e.target.value;dirty.relics=true;schedule();if(typeof showCurrentField==='function')showCurrentField()});
    for(const id of ['classAdvisor','relicAdvisor'])byId(id).addEventListener('toggle',()=>{
      if(id==='relicAdvisor'&&byId(id).open)fill();
      schedule();
    });
  }
  return {wire,refresh,classHTML,relicHTML,snapshot,get offered(){return offered.slice()},set offered(v){offered=[0,1,2].map(i=>v[i]||'')}};
})();
function wireAdvisors(){advisorUI.wire()}
function refreshAdvisors(context,all,groups){advisorUI.refresh(context,all,groups)}
