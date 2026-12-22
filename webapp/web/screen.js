let shot=0,scene=null,scanInfo,aligning=false,anchor=null,optionsAt=new Map(),selectionNow=null;
function mapPixels(){
  return original.getContext('2d').getImageData(0,0,original.width,original.height);
}
function projectBoard(grid,pose,seen,rackMarks,pixels=mapPixels(),checked={markers:{},blocked:{}}){
  const blocked={...classifyMap(pixels,grid,pose,seen,rackMarks),...checked.blocked};
  restoreBoard([grid,'Scan',true,{pose,blocked,shot},{},checked.markers]);
  $('mapPanel').open=false;
}
function detectLayout(data,pixels){
  const seen=credibleNames(data.labels||[],dictionary);
  if(data.map){
    const {gx,gy,pitch,bounds}=data.map,pieces=[];
    for(const label of seen){
      const ratio=2*pitch/label.h;
      if(ratio<3.65||ratio>(label.word.length>=6?9.3:5.75))continue;
      const col=(label.x-gx)/pitch+.84,row=(label.y-gy)/pitch-.5;
      const x=Math.round(col),y=Math.round(row);
      if(x<=bounds.c0||x>bounds.c1||y<=bounds.r0||y>bounds.r1||Math.hypot(col-x,row-y)>.4)continue;
      if(!visibleBuilding(pixels,{c:label})||pieces.some(p=>Math.abs(p.x-x)<2&&Math.abs(p.y-y)<2))continue;
      pieces.push({x,y,c:label});
    }
    if(pieces.length){
      const left=Math.min(...pieces.map(p=>p.x))-1,top=Math.min(...pieces.map(p=>p.y))-1;
      const width=Math.max(...pieces.map(p=>p.x))-left+2,height=Math.max(...pieces.map(p=>p.y))-top+2;
      const grid=Array.from({length:height},()=>Array(width).fill('.'));
      for(const p of pieces){p.x-=left;p.y-=top;grid[p.y][p.x]=p.c.word}
      return {grid,found:pieces,seen,step:2*pitch,pose:{ox:gx+left*pitch,oy:gy+top*pitch,u:pitch,v:0,gridStep:2}};
    }
  }
  const group=detectGroup(data.labels||[],data.matches,dictionary);
  if(group){

    if(group.found.some(p=>visibleBuilding(pixels,p))){
      return group;
    }
  }
  return data.color?fitInitials(data):null;
}
// Board state from the map reader: the whole visible map, with enemies,
// resource nodes and terrain. With a building group, place it on that map.
// Guessed initials (no label group) that cannot be placed fall back to the
// map alone, since the map is the more reliable read.
function gameMap(map,layout){
  const merged=layout?mapMerge(map,layout)||(layout.found?null:mapBoard(map)):mapBoard(map);
  if(!merged)return null;
  const properties={},moved=merged.moved||{};
  for(const key of merged.modifiers)properties[key]={modifier:true};
  const shift=o=>Object.fromEntries(Object.entries(o||{}).filter(([k])=>moved[k]).map(([k,v])=>[moved[k],v]));
  const uncertain=shift(layout?.uncertain),candidates=shift(layout?.candidates);
  return {grid:merged.grid,markers:merged.markers,properties,
    scene:{pose:merged.pose,mapMarkers:{...merged.markers},blocked:merged.blocked,...(Object.keys(uncertain).length?{uncertain,candidates}:{})}};
}
function readLayout(data){
  if(data.hud)fillEconomy(data.hud);
  scanInfo=data;
  const pixels=mapPixels(),layout=detectLayout(data,pixels);
  const mapped=data.map&&gameMap(data.map,layout);
  if(mapped){
    restoreBoard([mapped.grid,'Scan',true,{...mapped.scene,shot},{},mapped.markers,mapped.properties]);
    if(scene.uncertain)$('reviewBox').open=true;
    $('mapPanel').open=false;
    return;
  }
  if(layout){
    const {grid,pose,seen,uncertain}=layout;
    const checked=data.map?mapAnnotate(data.map,layout):undefined;
    projectBoard(grid,pose,seen,data.matches,pixels,checked);
    if(uncertain){scene.uncertain=uncertain;scene.candidates=layout.candidates;$('reviewBox').open=true}
    return;
  }
  restoreBoard([blankGrid('#'),'Unclear',true]);
  $('mapPanel').open=false;
}
function alignMode(on){
  aligning=on;anchor=null;
  $('align').textContent=on?'Cancel alignment':'Align grid';
  $('align').setAttribute('aria-pressed',String(on));
  $('dragHint').textContent=on?'Tap the center of a building in the image.':'Drag over the rack to rescan the letters.';
}
function alignTap(x,y){
  if(!anchor){
    anchor=[x,y];$('dragHint').textContent='Tap one building width away, along a row or column.';
    repaint();return;
  }
  let u=x-anchor[0],v=y-anchor[1];
  if(Math.abs(u)<Math.abs(v))[u,v]=[v,-u];
  if(u<0){u=-u;v=-v}
  if(u<12||Math.abs(v)>.4*u||u>original.width/3){
    $('dragHint').textContent='Choose a nearer square in the same row or column.';return;
  }
  const pose={u,v,ox:anchor[0]-3*u+3*v,oy:anchor[1]-3*v-3*u};
  const grid=Array.from({length:7},()=>Array(7).fill('.'));
  const seen=credibleNames(scanInfo?.labels||[],dictionary);
  for(const p of locateLabels(pose,seen)){
    const i=Math.round(p.x),j=Math.round(p.y);
    if(grid[j]?.[i]==='.'&&Math.hypot(p.x-i,p.y-j)<.25)grid[j][i]=p.c.word;
  }
  alignMode(false);remember();
  projectBoard(grid,pose,seen,scanInfo?.matches||[]);render();
  if(!isPiece(board[3][3]))openCell(3,3);
}
function placementChoices(context,all,perTile){
  const spots=new Map();
  if(!context)return spots;
  const available=new Map();
  for(const a of all)if(a.type==='H'||a.type==='T'){
    const c=a.word[0];
    if(!available.has(c))available.set(c,[]);
    available.get(c).push({row:dictionary.get(a.word),inventory:a.inventory});
  }
  for(const [letter,plans] of context.plans){
    for(const plan of plans){
      if(!plan.lines.length)continue;
      const key=square(plan.x,plan.y);
      if(!spots.has(key))spots.set(key,[]);
      let best=null;
      for(const {row,inventory} of available.get(letter)||[]){
        const rules=context.rules;
        const properties=playProperties(rules,rules.cells?.[key],row[0],row[1],!rules.primarySpent,inventory);
        const value=buildStats(row,plan.lines,rules,[],properties).value;
        const gain=value-buildStats(row,[],rules,[],properties).value+plan.delta.value;
        const score=gain/(perTile&&!inventory?row[0].length:1);
        if(!best||score>best.score+1e-8||(Math.abs(score-best.score)<1e-8&&value>best.value)){
          best={word:row[0],type:row[1],inventory,gain,score,value,plan:{...plan,properties}};
        }
      }
      spots.get(key).push({letter,plan,...best});
    }
  }
  const order=(a,b)=>(b.score??-Infinity)-(a.score??-Infinity)||(b.value||0)-(a.value||0)||a.letter.localeCompare(b.letter);
  for(const list of spots.values())list.sort(order);
  return new Map([...spots].sort((a,b)=>order(a[1][0],b[1][0])));
}
function paintScreen(g,scale,mini){
  const {pose}=scene,nx=board[0].length,ny=board.length;
  g.save();
  if(mini){
    const d=pose.u**2+pose.v**2;
    g.fillStyle='#273738';g.fillRect(0,0,nx*scale,ny*scale);
    g.save();
    g.translate(scale/2,scale/2);
    g.transform(scale*pose.u/d,-scale*pose.v/d,scale*pose.v/d,scale*pose.u/d,0,0);
    g.translate(-pose.ox,-pose.oy);g.drawImage(original,0,0);g.restore();
    g.translate(scale/2,scale/2);g.scale(scale,scale);
  }else{
    g.transform(pose.u,pose.v,-pose.v,pose.u,pose.ox,pose.oy);
  }
  const pick=selectionNow?.choice;
  const linked=new Set(pick?.plan?.lines.flatMap(a=>a.ids)||[]);
  g.textAlign='center';g.textBaseline='middle';g.lineJoin='round';
  board.forEach((r,y)=>r.forEach((v,x)=>{
    const key=square(x,y),selected=selectionNow?.key===key,choices=optionsAt.get(key);
    const piece=isPiece(v),blocked=v==='#';
    if(!mini&&!piece&&!selected&&!choices)return;
    const accent=selected?'#ffdb59':linked.has(y*nx+x)?'#3cfdbe':piece?'#66baff':choices?'#66ffe6':'#ffffff90';
    g.save();g.translate(x,y);
    if((piece||selected)&&pose.gridStep===2)g.scale(2,2);
    g.fillStyle=blocked?'#2e171d55':selected?'#ffc23a4a':choices?'#12494350':'#ffffff05';
    g.fillRect(-.49,-.49,.98,.98);
    g.lineWidth=selected?.09:piece||choices?.055:.017;
    if(selected||piece||choices){g.strokeStyle='#132e40';g.strokeRect(-.475,-.475,.95,.95)}
    g.strokeStyle=accent;g.strokeRect(-.445,-.445,.89,.89);
    if(blocked){
      g.beginPath();g.moveTo(-.18,-.18);g.lineTo(.18,.18);g.moveTo(.18,-.18);g.lineTo(-.18,.18);
      g.lineWidth=.09;g.strokeStyle='#662d29';g.stroke();g.lineWidth=.04;g.strokeStyle='#ffe5e0';g.stroke();
    }else if(piece&&mini){
      g.fillStyle=scene.uncertain?.[key]?'#9a430e':'#103a60';g.fillRect(-.445,-.445,.36,.34);
      g.fillStyle='white';g.font='bold .265px sans-serif';g.fillText(v[0],-.265,-.26);
    }else if(choices||selected){
      g.fillStyle=selected?'#ffdc63':'#103f39';g.fillRect(-.395,-.24,.79,.48);
      g.fillStyle=selected?'#322714':'#fff';g.font='bold .335px sans-serif';
      g.fillText(selected&&pick?pick.letter:key,0,.025,.74);
    }
    g.restore();
  }));
  g.restore();
}
function paintOverlay(){
  if(scene)paintScreen(ctx,1,false);
  if(anchor){
    ctx.strokeStyle='#fff050';ctx.lineWidth=4;ctx.beginPath();
    ctx.arc(...anchor,Math.max(6,original.width/120),0,2*Math.PI);ctx.stroke();
  }
}
function syncScreen(all,combo,perTile){
  $('sight').hidden=!scene;
  selectionNow=null;optionsAt=new Map();
  if(!scene){if(!$('frame').hidden)repaint();return}
  optionsAt=placementChoices(boardContext,all,perTile);
  const count=board.flat().filter(isPiece).length;
  $('legend').textContent=count+' buildings. '+(Object.keys(scene.uncertain||{}).length?'Check orange initials. ':'')+'Crosses mark likely obstacles. '+(optionsAt.size?optionsAt.size+' bonus '+(optionsAt.size===1?'spot.':'spots.'):'');
  reviewRows();
  $('spots').replaceChildren();
  for(const [key,list] of optionsAt){
    const b=document.createElement('button');
    b.textContent=key+' · '+(list[0].word||list.map(p=>p.letter).join(''));
    b.dataset.key=key;b.onclick=()=>selectSpot(key);
    $('spots').append(b);
  }
  if(combo)focusMove(combo);else selectSpot(optionsAt.keys().next().value);
}
function focusMove(item){
  const p=item.plan;
  if(!scene)return;
  const row=dictionary.get(item.word);
  const rules=getRules();
  const gain=buildStats(row,p.lines,rules,[],p.properties).value-buildStats(row,[],rules,[],p.properties).value+p.delta.value;
  selectSpot(square(p.x,p.y),{word:item.word,type:row[1],inventory:item.inventory,plan:p,letter:item.word[0],gain});
}
function selectSpot(key,forced){
  const list=optionsAt.get(key)||[],choice=forced||list[0];
  selectionNow={key,choice};
  const output=$('inspect');output.replaceChildren();
  const text=(value,style='')=>{
    const line=document.createElement('div');line.textContent=value;line.className=style;output.append(line);
  };
  const button=(name,fn)=>{
    const b=document.createElement('button');b.textContent=name;b.onclick=fn;output.append(b);
  };
  for(const b of $('spots').children)b.classList.toggle('selected',b.dataset.key===key);
  if(key){
    const [x,y]=cell(key),v=board[y][x];
    if(choice){
      const p=choice.plan;
      text(choice.word?'Place '+choice.word+(choice.inventory?' from inventory':'')+' at '+p.label:'Save '+choice.letter+' for '+p.label,'focusWord');
      if(list.length>1){
        const select=document.createElement('select');select.setAttribute('aria-label','Compare initials at '+key);
        list.forEach((a,i)=>select.add(new Option(a.letter+' → '+a.plan.lines.map(l=>l.word).join(' + ')+' · '+(a.letter===choice.letter&&choice.word?choice.word:a.word||'Need tiles'),i,false,choice.letter===a.letter)));
        select.onchange=()=>selectSpot(key,list[+select.value]);output.append(select);
      }
      if(choice.word){
        text((choice.gain>0?'+':'')+fmt(choice.gain)+' estimated team bonus points. '+(choice.gain<0?'Consider a separate placement.':''),'hint');
      }else text('No matching building with the current rack and filters.','hint');
      for(const note of p.notes)text(note,'hint');
      if(choice.word)button('Use '+choice.word,()=>spendWord(choice));
      highlight(choice.word||'',choice.inventory);
    }else{
      text(key+' · '+(isPiece(v)?v:v==='#'?markers[key]||scene.blocked[key]||'Blocked':'Open square'));
      if(v==='.')text('No new meta-word found at this square.','hint');
      highlight();
    }
    if(scene.uncertain?.[key]&&scene.candidates?.[key]){
      text('Confirm the initial · estimated confidence','hint');
      choiceButtons(output,scene.candidates[key],letter=>confirmInitial(x,y,letter));
    }
    button('Edit '+key,()=>openCell(x,y));
  }else text(!$('bonuses').checked?'Enable board bonuses to check placements.':'No immediate bonus found. See Best turn for plays that work together.');
  const zoom=$('zoom'),scale=Math.min(102,Math.floor(2400/Math.max(board[0].length,board.length)));
  zoom.width=board[0].length*scale;zoom.height=board.length*scale;
  paintScreen(zoom.getContext('2d'),scale,true);repaint();
  drawBoard(choice?.word?choice:null);
}
function wireScreen(){
  $('zoom').onclick=e=>{
    const rect=$('zoom').getBoundingClientRect();
    const x=Math.floor((e.clientX-rect.left)/rect.width*board[0].length),y=Math.floor((e.clientY-rect.top)/rect.height*board.length);
    if(board[y]?.[x])selectSpot(square(x,y));
  };
  $('align').onclick=()=>{if(!worker&&dictionary){pauseLive();alignMode(!aligning);repaint()}};
  wireLive();
}
