// Keep the overlays in grid coordinates. The turn canvas includes a header,
// while the editable board uses its first row and column for the labels.
function overlayScene(context,dict,item,turn){
  const {state,strategy,rules,width}=context;
  const cells=state.cells.slice();
  let field,ideas,added=[],removed=[];
  if(turn){
    ({field,ideas,added,removed}=turn);
    if(turn.prep){
      const index=key=>{const [x,y]=cell(key);return y*width+x};
      cells[index(turn.prep.from)]=turn.prep.other||'.';
      if(turn.prep.to)cells[index(turn.prep.to)]=turn.prep.word;
    }
    for(const step of turn.steps)if(!step.host)cells[step.id]=step.word;
  }else{
    let units=state.units;
    ideas=state.future.ideas;
    if(item?.plan){
      // Project the preview just once, including effects that other buildings
      // gain or lose from the new crossing. Never change the live position.
      const p=item.plan,row=dict.get(item.word),id=p.y*width+p.x;
      cells[id]=item.word;
      added=p.lines;removed=p.removed;
      units=units.slice();
      for(const [index,unit] of p.changes)units[index]=unit;
      units[id]={stats:buildStats(row,p.lines,rules,[],p.properties),kinds:row[1]==='H'?row[5]:null};
      ideas=strategy.start(cells,units).future.ideas;
    }
    field=strategy.field(units,true);
  }
  const lines=[];
  function span(line,kind){
    const label=line.label||line.word+' '+line.dir;
    lines.push({ids:line.ids,kind,label,confidence:line.confidence});
  }
  for(const line of added)span(line,'formed');
  for(const line of removed)span(line,'lost');
  for(const idea of ideas)if(idea.ids){
    lines.push({ids:idea.ids,kind:'setup',hole:idea.id,label:idea.letter+' at '+idea.loc+' → '+idea.word});
  }
  for(const line of context.active){
    if(!removed.some(l=>l.ids[0]===line.ids[0]&&l.ids.at(-1)===line.ids.at(-1)))span(line,'active');
  }
  const orders=field.orders.map(order=>({...order,name:cells[order.id],
    harvest:dict.get(cells[order.id])?.[1]==='H',auras:rules.advanced?order.auras:[]}));
  return {width,height:cells.length/width,gridStep:rules.gridStep||1,lines,orders,paths:field.paths,links:field.links};
}

// Same contact point and dwell weights as strategyModel(). Every approach
// stops one building width short of its target, including diagonal routes.
function overlayDwell(width,path,stride=1){
  const samples=path.samples||laneSamples(width,path,stride);
  return samples.map(({x,y},j)=>({x:x+.5,y:y+.5,weight:j===8?.8:.2/8}));
}

const boardOverlays=(()=>{
  const palette={
    attack:['Attack','#3654bf'],harvest:['Harvest','#96601b'],
    heal_aura:['Heal','#028462'],armor_buff_aura:['Armor','#6344b2'],
    dmg_buff_aura:['Damage','#ac287c'],firerate_buff_aura:['Fire rate','#b56b04'],
    burn_aura:['Burn','#cd4120'],slow_aura:['Slow','#087b99'],harvest_aura:['Harvest aura','#677819']
  };
  const labels={formed:'New',lost:'Lost',setup:'Next',active:'Active'};
  const preferences=()=>({range:false,auras:true,routes:true,words:true,hiddenAuras:new Set()});
  const settings={map:preferences(),turn:preferences()};
  const make=(tag,cls,text)=>{
    const element=document.createElement(tag);element.className=cls;
    if(text)element.textContent=text;
    return element;
  };
  function mount(view,data,host){
    const {width:w,height:h,orders,paths,lines,links}=data;
    const on=settings[view],turn=view==='turn';
    const x=id=>id%w+.5,y=id=>Math.floor(id/w)+.5;
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    const inset=turn?50/88:0;
    svg.id=view+'Layers';
    svg.setAttribute('class','board-layers');
    svg.setAttribute('aria-hidden','true');
    svg.setAttribute('viewBox',[-inset,-inset,w+inset,h+inset].join(' '));
    if(turn)svg.style.clipPath='inset('+100*inset/(h+inset)+'% 0 0 '+100*inset/(w+inset)+'%)';
    else svg.style.gridArea='2 / 2 / '+(h+2)+' / '+(w+2);
    host.append(svg);
    const panel=make('div','layer-panel'),bar=make('div','layer-switches');
    panel.id=view+'LayerPanel';
    panel.setAttribute('role','group');
    panel.setAttribute('aria-label',(turn?'Plan':'Board')+' overlays');
    const select=make('select','layer-source');
    select.setAttribute('aria-label','Inspect a building on the '+(turn?'proposed':'editable')+' board');
    select.add(new Option('All buildings',''));
    for(const o of orders)select.add(new Option(o.loc+' · '+o.name+(o.classes.length?' · '+o.classes.join(', '):''),o.id));
    const legend=make('div','layer-key'),words=make('div','layer-words'),note=make('div','layer-info hint');
    note.setAttribute('role','status');
    panel.append(bar,select,legend,words,note);
    if(turn)host.after(panel);
    else $('prediction').after(panel);
    if(!orders.length){panel.hidden=true;return}
    let hover=null,focus=null,preview=null,pinned=null;
    const shade=view+'Dwell';
    let routes='';
    if(paths.length){
      routes='<defs><radialGradient id="'+shade+'"><stop stop-color="#f83e08"/><stop offset="1" stop-color="#ff8c26" stop-opacity="0"/></radialGradient></defs>';
      for(const path of paths){
        const samples=overlayDwell(w,path,data.gridStep),end=samples[8];
        for(const p of samples){
          routes+='<circle cx="'+p.x+'" cy="'+p.y+'" r="'+(.4+p.weight/2)+'" fill="url(#'+shade+')" opacity="'+Math.sqrt(p.weight)*.7+'"/>';
        }
        const line=(path.via||[path.from,path.to]).map(id=>x(id)+' '+y(id)).join(' L');
        routes+='<path class="layer-route" d="M'+line+'"/>';
        routes+='<circle cx="'+end.x+'" cy="'+end.y+'" r=".13" class="layer-contact"/>';
      }
    }
    const strokes=lines.map(({ids,kind,hole})=>{
      const a=ids[0],b=ids.at(-1),d=kind==='lost'?.31:kind==='setup'?.44:.392;
      let s='<rect x="'+(x(a)-d)+'" y="'+(y(a)-d)+'" width="'+(x(b)-x(a)+2*d)+'" height="'+(y(b)-y(a)+2*d)+'" rx=".15"/>';
      if(kind==='lost')s+='<path d="M'+x(a)+' '+y(a)+' L'+x(b)+' '+y(b)+'"/>';
      if(kind==='setup')s+='<circle cx="'+x(hole)+'" cy="'+y(hole)+'" r=".11"/>';
      return '<g class="layer-'+kind+'">'+s+'</g>';
    });
    function draw(keepKey=false){
      const id=hover??focus??(select.value===''?null:+select.value);
      const source=orders.find(o=>o.id===id);
      const which=preview??pinned;
      const visible=source?[source]:orders;
      let art=on.routes?routes:'';
      const key=new Map();
      function ring(id,kind,r){
        if(!(r>0))return;
        const [name,color]=palette[kind]||[statName(kind),'#467462'];
        key.set(kind,[name+(source?' '+fmt(r):''),color]);
        if(on.hiddenAuras.has(kind))return;
        const range=kind==='attack'||kind==='harvest';
        art+='<circle cx="'+x(id)+'" cy="'+y(id)+'" r="'+r*data.gridStep+'" stroke="'+color+'" fill="'+color+'" fill-opacity="'+(source?.07:0)+'" class="'+(range?'layer-range':'layer-aura')+'"/>';
      }
      for(const o of visible){
        if(turn&&on.routes&&o.front)art+='<text x="'+(x(o.id)+.2)+'" y="'+(y(o.id)-.2)+'" font-size=".5">'+(o.exposed?'⚠':'🛡')+'</text>';
        if(on.range&&o.target!=='Support')ring(o.id,o.harvest?'harvest':'attack',o.reach);
        if(on.auras)for(const aura of o.auras)ring(o.id,aura.key,aura.radius);
      }
      const allies=new Set();
      if(source){
        art+='<rect x="'+(x(id)-.47)+'" y="'+(y(id)-.47)+'" width=".94" height=".94" rx=".15" class="layer-source-cell"/>';
        if(on.auras)for(const a of links)if(a.id===id&&!on.hiddenAuras.has(a.key))allies.add(a.target);
        for(const target of allies){
          art+='<circle cx="'+(x(target)+.28)+'" cy="'+(y(target)-.28)+'" r=".09" class="layer-ally"/>';
        }
      }
      words.hidden=!on.words;
      if(on.words)lines.forEach(({ids},i)=>{
        if(which!==null?i===which:id===null||ids.includes(id))art+=strokes[i];
      });
      svg.innerHTML=art;
      if(!keepKey)legend.replaceChildren();
      if(on.routes&&paths.length)key.set('routes',['80% at contact','#ce3d1c']);
      if(!keepKey)for(const [kind,[name,color]] of key){
        const aura=kind.endsWith('_aura');
        const entry=make(aura?'button':'span','',name);
        if(aura){
          entry.type='button';
          entry.title='Toggle '+name+' aura';
          entry.setAttribute('aria-pressed',String(!on.hiddenAuras.has(kind)));
          entry.onclick=()=>{
            if(on.hiddenAuras.has(kind))on.hiddenAuras.delete(kind);else on.hiddenAuras.add(kind);
            entry.setAttribute('aria-pressed',String(!on.hiddenAuras.has(kind)));
            draw(true);
          };
        }
        entry.style.setProperty('--swatch',color);legend.append(entry);
      }
      const parts=[];
      if(source){
        parts.push(source.loc+' '+source.name,...source.classes,source.target);
        if(allies.size)parts.push('Buffs '+[...allies].map(i=>square(i%w,Math.floor(i/w))).join(', '));
      }
      if(on.words&&which!==null){
        const {ids,label,kind,confidence}=lines[which];
        const loc=i=>square(i%w,Math.floor(i/w));
        parts.push(labels[kind]+' · '+label+' · '+loc(ids[0])+'–'+loc(ids.at(-1)));
        if(confidence!==undefined)parts.push(Math.round(confidence*100)+'% scan confidence');
      }
      note.textContent=parts.join(' · ')||'Hover or select a building to isolate its range and auras.';
    }
    const toggle=(key,name,enabled)=>{
      const button=make('button','',name);
      button.type='button';button.disabled=!enabled;
      button.setAttribute('aria-controls',svg.id);
      button.setAttribute('aria-pressed',String(enabled&&on[key]));
      button.onclick=()=>{
        on[key]=!on[key];button.setAttribute('aria-pressed',String(on[key]));draw();
      };
      bar.append(button);
    };
    toggle('range','Range',orders.some(o=>o.target!=='Support'));
    toggle('auras','Auras',orders.some(o=>o.auras.length));
    toggle('routes','Routes',!!paths.length);
    toggle('words','Words',!!lines.length);
    lines.forEach(({label,kind},i)=>{
      const button=make('button','layer-'+kind,labels[kind]+' · '+label);
      button.type='button';button.setAttribute('aria-pressed','false');
      button.onmouseenter=button.onfocus=()=>{preview=i;draw()};
      button.onmouseleave=button.onblur=()=>{preview=null;draw()};
      button.onclick=()=>{
        if(pinned!==null)words.children[pinned].setAttribute('aria-pressed','false');
        pinned=pinned===i?null:i;preview=null;
        button.setAttribute('aria-pressed',String(pinned===i));draw();
      };
      words.append(button);
    });
    select.onchange=()=>draw();
    const point=id=>{if(hover!==id){hover=id;draw()}};
    function inspect(node,id){
      node.onmouseenter=()=>point(id);node.onmouseleave=()=>point(null);
      node.onfocus=()=>{focus=id;draw()};node.onblur=()=>{focus=null;draw()};
    }
    if(turn){
      const canvas=$('turnMap');
      function at(e){
        const box=canvas.getBoundingClientRect();
        const a=Math.floor((e.clientX-box.left)/box.width*(w+inset)-inset);
        const b=Math.floor((e.clientY-box.top)/box.height*(h+inset)-inset);
        return a<0||b<0||a>=w||b>=h?null:b*w+a;
      }
      canvas.onmousemove=e=>point(at(e));
      canvas.onmouseleave=()=>point(null);
      canvas.onclick=e=>{
        const id=at(e);hover=null;select.value=id===null||select.value===String(id)?'':String(id);draw();
      };
      $('turnBody').querySelectorAll('.turnlayout ol li').forEach((li,i)=>{
        if(data.steps[i]){li.tabIndex=0;inspect(li,data.steps[i].id)}
      });
    }else{
      host.querySelectorAll('button').forEach(button=>inspect(button,+button.dataset.y*w + +button.dataset.x));
    }
    draw();
  }
  function map(item){
    const panel=$('mapPanel');
    // A Single plays suggestion can appear automatically. Let players compare
    // its projected coverage with the unmodified board without spending tiles.
    if(item?.plan){
      const swap=make('button','layer-compare','Show current board');
      swap.type='button';
      swap.onclick=()=>{
        drawBoard();
        swap.textContent='Preview '+item.word+' at '+square(item.plan.x,item.plan.y);
        swap.onclick=()=>{
          drawBoard(item);
          $('prediction').querySelector('.layer-compare').focus();
        };
        $('prediction').append(swap);swap.focus();
      };
      $('prediction').append(swap);
    }
    const show=()=>{
      if(!panel.open||!boardContext?.state)return;
      $('mapLayerPanel')?.remove();$('mapLayers')?.remove();
      mount('map',overlayScene(boardContext,dictionary,item),$('map'));
    };
    panel.ontoggle=show;
    if(panel.open)show();
  }
  function turn(plan){
    if(!boardContext?.state)return;
    const canvas=$('turnMap'),frame=make('div','layer-frame');
    frame.style.setProperty('--ratio',canvas.width/canvas.height);
    frame.style.setProperty('--full',canvas.width+'px');
    canvas.before(frame);frame.append(canvas);
    mount('turn',{...overlayScene(boardContext,dictionary,null,plan),steps:plan.steps},frame);
  }
  return {map,turn};
})();
