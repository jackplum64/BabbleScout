// The pages the native helper draws over the game window. ?view=board shows
// ghost buildings on their squares and ignores clicks; ?view=panel is the
// clickable advice panel. Without a view both appear, for previews and tests.
const gameOverlay=(()=>{
  const STALE=8;
  const ROUTINE=/^(Watching the game window\. No change|Checking changed tiles|Watching for a stable read)/;
  const AURAS={heal_aura:['Heal','#2fd39a'],armor_buff_aura:['Armor','#a58bff'],dmg_buff_aura:['Damage','#ff6cc4'],
    firerate_buff_aura:['Fire rate','#ffa53a'],burn_aura:['Burn','#ff6a3d'],slow_aura:['Slow','#4cc7f0'],harvest_aura:['Harvest','#c3d94e']};
  const fmt=n=>String(+(+n).toFixed(n>=100?0:1));
  const selectedPlan=state=>state?.plans?.[state.selected||0]||null;
  // Ghost buildings for the selected plan, mapped from the scanned frame onto
  // a window of this size. A word and the mods placed on it share a ghost.
  // Board square id to window pixels, or null when the picture cannot be mapped.
  function mapper(state,width,height){
    const {frame,pose,columns}=state||{};
    if(!frame?.width||!frame.height||!pose||!columns||!width||!height)return null;
    const sx=width/frame.width,sy=height/frame.height;
    // The window and the shared picture must have the same shape.
    if(Math.abs(sx/sy-1)>.04)return null;
    const at=id=>{
      if(!(id>=0))return null;
      const x=id%columns,y=Math.floor(id/columns);
      return {x:(pose.ox+pose.u*x-pose.v*y)*sx,y:(pose.oy+pose.v*x+pose.u*y)*sy};
    };
    // The affine map from board cells to window pixels, for drawing cells.
    const matrix=[pose.u*sx,pose.v*sy,-pose.v*sx,pose.u*sy,pose.ox*sx,pose.oy*sy];
    return {at,matrix,tile:Math.hypot(pose.u,pose.v)*(state.stride||1)*sx};
  }
  const LENSES=[['plan','Plan'],['auras','Auras'],['coverage','DPS'],['harvest','Harvest'],['routes','Routes']];
  // Tower DPS reaching a point given in board cells. Reach is counted in
  // building squares, which span `stride` cells.
  function dpsAt(lens,columns,stride,x,y){
    let total=0;
    for(const u of lens.units){
      if(!(u.dps>0)||u.kind!=='tower')continue;
      if(Math.hypot(u.id%columns-x,Math.floor(u.id/columns)-y)/stride<=u.reach+1e-9)total+=u.dps;
    }
    return total;
  }
  // Shapes for one lens in window pixels: cells (heat), circles, lines and
  // node markers, plus a one-line summary for the panel.
  function lensShapes(state,width,height,name){
    const lens=state?.lens,map=lens&&name&&name!=='plan'&&mapper(state,width,height);
    const out={cells:[],circles:[],lines:[],marks:[],summary:'',matrix:map?.matrix||null};
    if(!lens){if(name&&name!=='plan')out.summary='Shown once a plan is ready on a live read.';return out}
    const columns=state.columns,stride=state.stride||1;
    const center=id=>({x:id%columns,y:Math.floor(id/columns)});
    if(name==='auras'){
      const kinds=new Map();
      for(const u of lens.units)for(const a of u.auras){
        const [label,color]=AURAS[a.key]||[a.key,'#ffffff'];
        kinds.set(label,(kinds.get(label)||0)+1);
        if(map)out.circles.push({...map.at(u.id),r:a.radius*map.tile,color,fill:.13,label:label+(a.strength?' '+fmt(a.strength):'')});
      }
      out.summary=kinds.size?[...kinds].map(([k,n])=>n+' '+k).join(' · '):'No auras on the board.';
    }else if(name==='coverage'){
      let peak=0,covered=0,open=0;
      for(let i=0;i<lens.open.length;i++){
        if(lens.open[i]!=='1')continue;
        open++;
        const {x,y}=center(i),dps=dpsAt(lens,columns,stride,x,y);
        if(dps>0){covered++;out.cells.push({x,y,value:dps})}
        peak=Math.max(peak,dps);
      }
      for(const c of out.cells)c.t=peak?c.value/peak:0;
      out.peak=peak;
      out.summary=open?'Peak '+fmt(peak)+' DPS · '+Math.round(100*covered/open)+'% of open ground in range':'No open ground read.';
    }else if(name==='harvest'){
      const taken=new Set();
      for(const u of lens.units){
        if(u.kind!=='harvester')continue;
        if(map&&u.reach>0)out.circles.push({...map.at(u.id),r:u.reach*map.tile,color:'#7be3a3',fill:.1,label:u.harvest?fmt(u.harvest)+'/s':''});
        for(const n of u.nodes){taken.add(n);if(map)out.lines.push({points:[map.at(u.id),map.at(n)],color:'#7be3a3',width:2,dash:'5 4'})}
      }
      const colors={wood:'#c9925a',ore:'#b8c4d6',crystal:'#b48cff'};
      for(const n of lens.nodes)if(map)out.marks.push({...map.at(n.id),size:map.tile*.5,color:colors[n.kind]||'#fff',used:taken.has(n.id),label:n.kind});
      const idle=lens.nodes.filter(n=>!taken.has(n.id));
      out.summary=lens.nodes.length?(lens.nodes.length-idle.length)+' of '+lens.nodes.length+' nodes harvested'+
        (idle.length?' · idle: '+idle.map(n=>n.kind).join(', '):''):'No resource nodes read.';
    }else if(name==='routes'){
      const lanes=[];
      lens.routes.forEach((via,k)=>{
        // Sample every half cell and color each stretch by the DPS on it.
        let sum=0,steps=0,low=Infinity;
        for(let j=1;j<via.length;j++){
          const a=center(via[j-1]),b=center(via[j]),n=Math.max(1,Math.ceil(Math.hypot(b.x-a.x,b.y-a.y)*2));
          for(let i=0;i<n;i++){
            const p={x:a.x+(b.x-a.x)*i/n,y:a.y+(b.y-a.y)*i/n},q={x:a.x+(b.x-a.x)*(i+1)/n,y:a.y+(b.y-a.y)*(i+1)/n};
            const dps=dpsAt(lens,columns,stride,(p.x+q.x)/2,(p.y+q.y)/2);
            sum+=dps;steps++;low=Math.min(low,dps);
            if(map){
              const px=(pt)=>({x:map.matrix[0]*pt.x+map.matrix[2]*pt.y+map.matrix[4],y:map.matrix[1]*pt.x+map.matrix[3]*pt.y+map.matrix[5]});
              out.lines.push({points:[px(p),px(q)],dps,width:Math.max(3,map.tile*.14)});
            }
          }
        }
        if(map){out.marks.push({...map.at(via[0]),size:map.tile*.55,color:'#ff5a5a',label:'Entry '+(k+1),entry:true})}
        lanes.push('Route '+(k+1)+': avg '+fmt(steps?sum/steps:0)+' DPS, weakest '+fmt(low===Infinity?0:low));
      });
      const peak=Math.max(1,...out.lines.map(l=>l.dps||0));
      for(const l of out.lines)if(l.dps!==undefined)l.color=heat(l.dps/peak);
      out.summary=lanes.length?lanes.join('\n'):'No enemy routes in this plan.';
    }
    return out;
  }
  // One scale for coverage and routes: red where little damage reaches,
  // yellow in between, green where it is densest.
  function heat(t){
    t=Math.max(0,Math.min(1,t));
    const stops=[[255,72,72],[255,214,74],[64,214,120]];
    const k=t<.5?0:1,f=t<.5?t*2:(t-.5)*2,a=stops[k],b=stops[k+1];
    return 'rgb('+a.map((v,i)=>Math.round(v+(b[i]-v)*f)).join(',')+')';
  }
  // The selected plan's first move, swap or deletion of a building placed
  // this wave. The game allows these until the wave starts.
  function moves(state,width,height){
    const prep=selectedPlan(state)?.prep,map=prep&&mapper(state,width,height);
    const from=map?.at(prep.fromId);
    if(!from)return null;
    return {word:prep.word,other:prep.other||'',text:prep.text||'',tile:map.tile,from,to:map.at(prep.toId)};
  }
  function ghosts(state,width,height){
    const plan=selectedPlan(state),map=plan&&mapper(state,width,height);
    if(!map)return [];
    const {columns}=state,tile=map.tile;
    const next=plan.steps.findIndex(s=>!s.done);
    const byId=new Map();
    plan.steps.forEach((s,i)=>{
      const x=s.id%columns,y=Math.floor(s.id/columns);
      let g=byId.get(s.id);
      if(!g){
        g={id:s.id,loc:s.loc,tile,kind:s.kind||'tower',word:'',host:s.host||'',mods:[],numbers:[],steps:[],next:false,done:true,
          ...map.at(s.id)};
        byId.set(s.id,g);
      }
      if(s.host||s.kind==='mod')g.mods.push(s.word);else{g.word=s.word;g.kind=s.kind||'tower'}
      g.numbers.push(i+1);g.steps.push(i);
      // The last step on a square carries the stats after it.
      if(s.stats)g.stats=s.stats;
      g.next||=i===next;g.done&&=s.done;
    });
    for(const g of byId.values())if(!g.word)g.kind='mod';
    return [...byId.values()].filter(g=>g.x>-g.tile&&g.y>-g.tile&&g.x<width+g.tile&&g.y<height+g.tile);
  }
  // Range and aura circles for one ghost, in window pixels.
  function rings(g){
    const s=g.stats;
    if(!s)return [];
    const out=[];
    if(s.reach>0)out.push({kind:g.kind==='harvester'?'harvest':'range',r:s.reach*g.tile,color:g.kind==='harvester'?'#7be3a3':'#ffe27a'});
    for(const a of s.auras||[])if(a.radius>0)out.push({kind:a.key,r:a.radius*g.tile,color:(AURAS[a.key]||['','#ffffff'])[1]});
    return out;
  }
  // A short stat line for a step or ghost.
  function statLine(step){
    const s=step?.stats;
    if(!s)return '';
    const parts=[];
    if(s.dps)parts.push(fmt(s.dps)+' DPS');
    if(s.harvest)parts.push(fmt(s.harvest)+'/s');
    if(s.hp)parts.push(fmt(s.hp)+' HP');
    if(s.reach)parts.push('range '+fmt(s.reach));
    for(const a of s.auras||[])parts.push((AURAS[a.key]?.[0]||a.key)+' aura');
    return parts.join(' · ');
  }
  // Put a label beside each box on the first side that clears every box,
  // the labels already placed and the window edge.
  function placeLabels(list,width,height,others=[]){
    const square=m=>{const s=Math.max(14,m.size*.94)/2;return {l:m.x-s,t:m.y-s,r:m.x+s,b:m.y+s}};
    const boxes=list.map(square),blocks=boxes.concat(others.map(square));
    const hits=(a,b)=>a.l<b.r&&b.l<a.r&&a.t<b.b&&b.t<a.b;
    const placed=[];
    return list.map((m,i)=>{
      const box=boxes[i],w=7.6*(m.label||'').length+14,h=18,gap=4,cy=m.y-h/2,cx=m.x-w/2;
      const sides={right:{l:box.r+gap,t:cy},left:{l:box.l-gap-w,t:cy},below:{l:cx,t:box.b+gap},above:{l:cx,t:box.t-gap-h}};
      for(const [side,{l,t}] of Object.entries(sides)){
        const rect={l,t,r:l+w,b:t+h};
        if(rect.l<0||rect.t<0||rect.r>width||rect.b>height)continue;
        if(blocks.some(b=>hits(rect,b))||placed.some(p=>hits(rect,p)))continue;
        placed.push(rect);return side;
      }
      return 'right';
    });
  }
  // What the panel header says, from the server reply.
  function view(reply){
    const age=reply?.age,state=reply?.state;
    if(age===null||age===undefined||!state)return {chip:['Waiting for BabbleRack','off'],stale:true,state:null};
    if(age>STALE)return {chip:['BabbleRack not sending','off'],stale:true,state};
    const chip=state.live==='off'?['Not watching','off']:state.live==='paused'?['Paused','paused']:
      state.searching?['Searching','searching']:['Watching','watching'];
    return {chip,stale:state.live!=='watching',state,status:ROUTINE.test(state.status||'')?'':state.status||''};
  }
  return {ghosts,moves,rings,statLine,placeLabels,view,selectedPlan,lensShapes,dpsAt,heat,LENSES,AURAS,STALE};
})();

if(typeof document!=='undefined'){
  const $=id=>document.getElementById(id);
  const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e};
  const SVG='http://www.w3.org/2000/svg';
  const query=new URLSearchParams(location.search),mode=query.get('view')||'both';
  // ?host=app: Mac Watch pushes the advice with overlayState() and carries the
  // panel's commands to its own page. Otherwise both go through the server.
  const app=query.get('host')==='app';
  let incoming=null;
  document.body.classList.add('view-'+mode);
  const stored=(()=>{try{return JSON.parse(localStorage.getItem('gameOverlay')||'{}')}catch{return {}}})();
  // Shared between the two windows through the helper: the step under the
  // pointer and which range circles to draw.
  let ui={focus:null,ranges:stored.ranges||'next',mini:!!stored.mini,lens:stored.lens||'plan'},compact=!!stored.compact,goalsOpen=false;
  let last=null,held=null,heldAt=0,lastKey='',reported='',pending=null;
  const post=message=>{try{window.webkit?.messageHandlers?.overlay?.postMessage(message)}catch{}};
  const report=message=>{const key=JSON.stringify(message);if(key!==reported){reported=key;post(message)}};
  const save=()=>{try{localStorage.setItem('gameOverlay',JSON.stringify({ranges:ui.ranges,compact,mini:ui.mini,lens:ui.lens}))}catch{}};
  function setUi(change,share=true){
    ui={...ui,...change};save();
    if(share)post({kind:'ui',ui});
    lastKey='';draw();
  }
  window.overlayUi=change=>setUi(change,false);
  // The helper sets the panel corner and can hide the panel.
  window.overlayConfigure=({corner,panel}={})=>{
    if(corner)$('panel').dataset.corner=corner;
    if(panel!==undefined)$('panel').classList.toggle('hidden',!panel);
    lastKey='';draw();
  };
  window.overlayState=state=>{incoming={state,at:Date.now()};last={age:0,state};draw()};
  function command(body){
    pending={...body,at:Date.now(),live:last?.state?.live};
    if(app)post({kind:'command',command:body});
    else fetch('__overlay/command',{method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json'}}).catch(()=>{});
    lastKey='';draw();
  }

  function drawLens(state,show){
    const canvas=$('heat'),svg=$('lens');
    svg.replaceChildren();
    const ratio=devicePixelRatio||1;
    if(canvas.width!==Math.round(innerWidth*ratio)||canvas.height!==Math.round(innerHeight*ratio)){
      canvas.width=Math.round(innerWidth*ratio);canvas.height=Math.round(innerHeight*ratio);
    }
    const ctx=canvas.getContext('2d');
    ctx.setTransform(1,0,0,1,0,0);ctx.clearRect(0,0,canvas.width,canvas.height);
    if(!show||ui.lens==='plan')return;
    const shapes=gameOverlay.lensShapes(state,innerWidth,innerHeight,ui.lens);
    if(shapes.cells.length&&shapes.matrix){
      const [a,b,c,d,e,f]=shapes.matrix;
      ctx.setTransform(a*ratio,b*ratio,c*ratio,d*ratio,e*ratio,f*ratio);
      ctx.globalAlpha=.36;
      for(const cell of shapes.cells){ctx.fillStyle=gameOverlay.heat(cell.t);ctx.fillRect(cell.x-.5,cell.y-.5,1,1)}
      ctx.globalAlpha=1;
    }
    const add=(tag,attrs,parent=svg)=>{const n=document.createElementNS(SVG,tag);for(const k in attrs)n.setAttribute(k,attrs[k]);parent.append(n);return n};
    for(const c of shapes.circles){
      add('circle',{cx:c.x,cy:c.y,r:c.r,fill:c.color,'fill-opacity':c.fill,stroke:c.color,'stroke-width':1.5,'stroke-opacity':.8});
      if(c.label){const t=add('text',{x:c.x,y:c.y-c.r+14,class:'lens-label','text-anchor':'middle',fill:c.color});t.textContent=c.label}
    }
    for(const l of shapes.lines){
      const [p,q]=l.points;
      add('line',{x1:p.x,y1:p.y,x2:q.x,y2:q.y,stroke:l.color,'stroke-width':l.width,'stroke-linecap':'round',...(l.dash?{'stroke-dasharray':l.dash}:{})});
    }
    for(const m of shapes.marks){
      const h=m.size/2;
      add('rect',{x:m.x-h,y:m.y-h,width:m.size,height:m.size,rx:m.entry?h:3,fill:'none',stroke:m.color,'stroke-width':m.used===false?1.5:2.5,
        ...(m.used===false?{'stroke-dasharray':'3 3'}:{})});
      if(m.label){const t=add('text',{x:m.x,y:m.y-h-5,class:'lens-label','text-anchor':'middle',fill:m.color});t.textContent=m.label}
    }
  }

  function drawGhosts(state,show){
    const root=$('ghosts'),svg=$('rings');
    root.replaceChildren();svg.replaceChildren();
    if(!show)return;
    const list=gameOverlay.ghosts(state,innerWidth,innerHeight).filter(g=>!g.done);
    const focus=ui.focus;
    const tags=[];
    for(const g of list){
      const lit=g.steps.includes(focus)||focus===null&&g.next;
      const box=el('div','ghost '+g.kind+(g.next?' next':'')+(lit?' lit':''));
      const side=Math.max(16,g.tile*.92);
      box.style.cssText='left:'+(g.x-side/2)+'px;top:'+(g.y-side/2)+'px;width:'+side+'px;height:'+side+'px;--side:'+side+'px';
      if(g.word){
        const word=el('span','word',g.word);
        word.style.fontSize=Math.max(9,Math.min(side*.3,side*1.5/g.word.length))+'px';
        box.append(word);
      }
      if(g.mods.length)box.append(el('span','mods',g.mods.join(' + ')));
      box.append(el('span','n',g.numbers.join('·')));
      root.append(box);
      if(lit)tags.push({x:g.x,y:g.y,size:side,label:[g.word||g.host,gameOverlay.statLine(g)].filter(Boolean).join(' · '),ghost:g});
      const showRings=ui.ranges==='all'||ui.ranges==='next'&&lit;
      if(showRings)for(const r of gameOverlay.rings(g)){
        const c=document.createElementNS(SVG,'circle');
        c.setAttribute('cx',g.x);c.setAttribute('cy',g.y);c.setAttribute('r',r.r);
        c.setAttribute('class','ring '+r.kind);c.setAttribute('stroke',r.color);
        svg.append(c);
      }
    }
    // A move comes before every word: an arrow from the building to its new
    // square, a ghost at each end of a swap, or a cross on a deletion.
    const move=gameOverlay.moves(state,innerWidth,innerHeight);
    if(move){
      const side=Math.max(16,move.tile*.92);
      const mark=(p,cls,text)=>{
        const box=el('div','ghost '+cls);
        box.style.cssText='left:'+(p.x-side/2)+'px;top:'+(p.y-side/2)+'px;width:'+side+'px;height:'+side+'px;--side:'+side+'px';
        const word=el('span','word',text);
        word.style.fontSize=Math.max(9,Math.min(side*.3,side*1.5/text.length))+'px';
        box.append(word);root.append(box);
      };
      if(move.to){
        const line=document.createElementNS(SVG,'line');
        for(const [k,v] of [['x1',move.from.x],['y1',move.from.y],['x2',move.to.x],['y2',move.to.y]])line.setAttribute(k,v);
        line.setAttribute('class','move-line');svg.append(line);
        mark(move.to,'move',move.word);
        if(move.other)mark(move.from,'move',move.other);
      }else mark(move.from,'delete','✕');
      const p=move.to||move.from;
      tags.push({x:p.x,y:p.y,size:side,label:move.text});
    }
    const sides=gameOverlay.placeLabels(tags,innerWidth,innerHeight,list.map(g=>({x:g.x,y:g.y,size:Math.max(16,g.tile*.92)})));
    tags.forEach((t,i)=>{
      const tag=el('div','tag '+sides[i],t.label);
      const half=t.size/2+6;
      tag.style.left=(sides[i]==='left'?t.x-half:sides[i]==='right'?t.x+half:t.x)+'px';
      tag.style.top=(sides[i]==='above'?t.y-half:sides[i]==='below'?t.y+half:t.y)+'px';
      root.append(tag);
    });
  }

  function button(label,cls,onclick,pressed){
    const b=el('button',cls,label);b.type='button';
    if(pressed!==undefined)b.setAttribute('aria-pressed',String(!!pressed));
    b.onclick=onclick;
    b.onmousedown=e=>e.preventDefault();
    return b;
  }
  function drawPanel(v,state){
    $('chip').textContent=v.chip[0];$('chip').className='chip '+v.chip[1];
    $('panel').classList.toggle('stale',v.stale);
    $('panel').classList.toggle('compact',compact);
    // Minimized, the panel is a small box in the top right corner and the
    // ghosts on the board are hidden. Pause stops the watcher's scanning.
    $('panel').classList.toggle('mini',!!ui.mini);
    const controls=$('controls'),live=state?.live;
    controls.replaceChildren();
    if(live&&live!=='off'){
      const paused=pending?.type==='pause'?live!=='paused':live==='paused';
      const pause=button(paused?'▶':'❚❚','ctl',()=>command({type:'pause'}));
      pause.title=paused?'Resume watching':'Pause watching';pause.setAttribute('aria-label',pause.title);
      controls.append(pause);
    }
    const size=button(ui.mini?'▢':'–','ctl',()=>setUi({mini:!ui.mini}));
    size.title=ui.mini?'Expand overlay':'Minimize overlay';size.setAttribute('aria-label',size.title);
    controls.append(size);
    $('status').textContent=v.status||'';
    const plans=state?.plans||[],selected=state?.selected||0,plan=plans[selected];
    const goals=$('goals');goals.replaceChildren();
    const goalValue=pending?.type==='goal'?pending.value:state?.goal?.value;
    if(state?.goal&&goalsOpen&&!compact){
      for(const o of state.goal.options)
        goals.append(button(o.label,'goal',()=>{goalsOpen=false;command({type:'goal',value:o.value})},goalValue===o.value));
    }
    // Lenses: one at a time over the ghosts, chosen here and drawn by the board window.
    const lenses=$('lenses');lenses.replaceChildren();
    if(!compact)for(const [value,label] of gameOverlay.LENSES)
      lenses.append(button(label,'lens',()=>setUi({lens:value}),ui.lens===value));
    $('lensInfo').textContent=!compact&&ui.lens!=='plan'?gameOverlay.lensShapes(state,0,0,ui.lens).summary:'';
    const tabs=$('tabs');tabs.replaceChildren();
    if(plans.length>1&&!compact)plans.forEach((p,i)=>{
      const active=(pending?.type==='plan'?pending.index:selected)===i;
      tabs.append(button(p.label+' · '+p.score,'tab',()=>command({type:'plan',index:i}),active));
    });
    const root=$('plan');root.replaceChildren();
    if(!plan){root.append(el('p','none',state?.searching?'Searching for the best turn…':'No plan yet. Use Watch window in BabbleRack.'));}
    else{
      const title=el('div','title');
      title.append(el('b','',plan.label),el('span','',plan.score+' pts'));
      root.append(title);
      if(plan.gains?.length)root.append(el('div','gains',plan.gains.join(' · ')));
      if(plan.first)root.append(el('div','first'+(plan.prep?' move':''),plan.first));
      const facts=[];
      if(plan.unlocked?.length)facts.push('Unlocks '+plan.unlocked.join(', '));
      if(plan.lostClasses?.length)facts.push('Loses '+plan.lostClasses.join(', '));
      if(plan.lines?.length)facts.push('Forms '+plan.lines.join(' + '));
      if(plan.wave)facts.push(plan.wave);
      if(facts.length&&!compact)root.append(el('div','facts',facts.join(' · ')));
      const next=plan.steps.findIndex(s=>!s.done);
      const list=el('ol');
      plan.steps.forEach((s,i)=>{
        if(compact&&i!==next)return;
        const row=el('li','step'+(s.done?' done':'')+(i===next?' next':'')+(ui.focus===i?' lit':''));
        const toggle=button(s.done?'✓':String(i+1),'n',()=>command({type:'check',index:i}));
        toggle.title=s.done?'Mark not played':'Mark played';
        const body=el('div','body');
        const head=el('div','head');
        head.append(el('span','w',s.word),el('span','at',(s.host?'on '+s.host+' · ':'')+s.loc));
        body.append(head);
        const detail=[s.role,gameOverlay.statLine(s)].filter(Boolean).join(' · ');
        if(detail)body.append(el('div','detail',detail));
        if(s.notes?.length&&!compact)body.append(el('div','notes',s.notes.join(' · ')));
        row.append(toggle,body);
        row.onmouseenter=()=>setUi({focus:i});
        row.onmouseleave=()=>setUi({focus:null});
        list.append(row);
      });
      if(!plan.steps.length)root.append(el('p','none',plan.first?'No placement this turn.':'No beneficial play found.'));
      else root.append(list);
    }
    const tools=$('tools');tools.replaceChildren();
    const rangeNames={next:'Ranges: next',all:'Ranges: all',off:'Ranges: off'};
    const goalLabel=state?.goal?.options.find(o=>o.value===goalValue)?.label;
    if(goalLabel&&!compact)tools.append(button('Priority: '+goalLabel+(goalsOpen?' ▴':' ▾'),'tool',()=>{goalsOpen=!goalsOpen;lastKey='';draw()},goalsOpen));
    tools.append(
      button(rangeNames[ui.ranges]||'Ranges: next','tool',()=>setUi({ranges:{next:'all',all:'off',off:'next'}[ui.ranges]||'next'})),
      button(compact?'More':'Less','tool',()=>{compact=!compact;save();lastKey='';draw()}));
    if(state?.canDeepen&&!compact)tools.append(button(pending?.type==='deeper'?'Searching…':'Search deeper','tool',()=>command({type:'deeper'})));
    $('advice').replaceChildren(...(compact?[]:(state?.advice||[]).slice(0,2)).map(t=>el('li','',t)));
    const box=$('panel').getBoundingClientRect();
    report({kind:'size',width:Math.ceil(box.width),height:Math.ceil(box.height),mini:!!ui.mini});
  }

  function draw(){
    const v=gameOverlay.view(last);
    let state=v.state;
    // A new search clears the plans for a moment. Keep showing the last ones.
    if(state?.plans?.length){held={plans:state.plans,selected:state.selected,lens:state.lens};heldAt=Date.now()}
    else if(state?.searching&&held&&Date.now()-heldAt<15000)state={...state,...held};
    // A command shows as chosen until the tab reflects it or two seconds pass.
    if(pending&&(Date.now()-pending.at>2000||pending.type==='plan'&&state?.selected===pending.index||
      pending.type==='goal'&&state?.goal?.value===pending.value||pending.type==='pause'&&state?.live!==pending.live))pending=null;
    const key=JSON.stringify([v.chip,v.stale,v.status,state,ui,compact,goalsOpen,pending,innerWidth,innerHeight]);
    if(key===lastKey)return;
    lastKey=key;
    if(mode!=='board')drawPanel(v,state);
    const visible=!ui.mini&&!!state&&state.live!=='off'&&last.age<=gameOverlay.STALE;
    if(mode!=='panel'){drawLens(state,visible);drawGhosts(state,visible)}
  }
  async function poll(){
    if(app){
      last=incoming?{age:(Date.now()-incoming.at)/1000,state:incoming.state}:null;
      draw();setTimeout(poll,200);return;
    }
    try{
      const reply=await fetch('__overlay/state',{cache:'no-store'});
      last=reply.ok?await reply.json():null;
      report({kind:'status',connected:reply.ok,fresh:typeof last?.age==='number'&&last.age<=gameOverlay.STALE});
    }catch{
      last=null;report({kind:'status',connected:false,fresh:false});
    }
    draw();
    setTimeout(poll,200);
  }
  addEventListener('resize',()=>{lastKey='';draw()});
  poll();
}
