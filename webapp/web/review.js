// remaining() spends earlier duplicates first. Match the surviving rack
// backwards so the flags stay on the right physical tiles, including blanks.
function unspentReads(rack,left,flags,reads){
  const pending=[],kept=[];
  for(let i=rack.length-1,j=left.length-1;i>=0&&j>=0;i--){
    if(rack[i]!==left[j])continue;
    if(flags.includes(i)){pending.unshift(j);kept[j]=reads[i]}
    j--;
  }
  return {pending,reads:kept};
}
function fitInitials(data){
  const {d,cluster}=data.color;
  const xs=cluster.map(p=>p.i),ys=cluster.map(p=>p.j);
  const x0=Math.min(...xs)-1,y0=Math.min(...ys)-1;
  const grid=Array.from({length:Math.max(...ys)-y0+2},()=>Array(Math.max(...xs)-x0+2).fill('.'));
  const pos=cluster[0],pose={u:d,v:0,ox:pos.x-(pos.i-x0)*d,oy:pos.y-(pos.j-y0)*d};
  const uncertain={},candidates={};
  for(const p of cluster){
    const x=p.i-x0,y=p.j-y0;
    grid[y][x]=p.c;
    const key=square(x,y);
    uncertain[key]=p.alternatives||[];
    if(p.candidates?.length)candidates[key]=p.candidates;
  }
  const seen=credibleNames(data.labels||[],dictionary);
  for(const p of locateLabels(pose,seen)){
    const x=Math.round(p.x),y=Math.round(p.y);
    if(grid[y]?.[x]&&Math.hypot(p.x-x,p.y-y)<.18){
      grid[y][x]=p.c.word;delete uncertain[square(x,y)];delete candidates[square(x,y)];
    }
  }
  return {grid,pose,seen,uncertain,candidates};
}
function scanConfidence(){
  if(!scene?.candidates)return;
  const result={};
  for(const [key,read] of Object.entries(scene.candidates)){
    if(!scene.uncertain?.[key])continue;
    const [x,y]=cell(key),v=board[y]?.[x];
    const p=read?.find(c=>c.letter===v)?.p;
    if(p>=0&&p<1)result[key]=p;
  }
  return Object.keys(result).length?result:undefined;
}
function choiceButtons(root,read,choose){
  for(const {letter,p} of read.slice(0,3)){
    const btn=document.createElement('button');
    btn.type='button';btn.textContent=letter+' · '+Math.round(p*100)+'%';
    btn.onclick=()=>choose(letter);
    root.append(btn);
  }
}
function confirmInitial(x,y,letter){
  pauseLive();remember();
  const key=square(x,y);
  if(board[y][x]!==letter){
    delete equipped[key];
    const site=keepProperties(cellProperties[key],false,true);
    if(site)cellProperties[key]=site;else delete cellProperties[key];
  }
  board[y][x]=letter;
  clearGuess(key);boardSource='Manual';render();
}
function clearGuess(key){
  if(!scene?.uncertain?.[key])return;
  scene={...scene,uncertain:{...scene.uncertain},candidates:{...scene.candidates}};
  delete scene.uncertain[key];delete scene.candidates[key];
}
function reviewRows(){
  $('jumpTurn').hidden=rack.length<3&&!currentInventory().length;
  const review=$('review');review.replaceChildren();
  const uncertain=scene.uncertain||{};
  board.forEach((r,y)=>{
    for(let x=0;x<r.length;){
      if(!uncertain[square(x,y)]){x++;continue}
      const start=x;
      while(x<r.length&&uncertain[square(x,y)])x++;
      const size=x-start,range=square(start,y)+(size>1?'–'+square(x-1,y):'');
      const row=document.createElement('div'),pic=document.createElement('canvas');
      pic.width=size*60;pic.height=72;
      const g=pic.getContext('2d'),{u,v,ox,oy}=scene.pose,z=60/(u*u+v*v);
      g.translate(30-start*60,40-y*60);g.transform(u*z,-v*z,v*z,u*z,0,0);g.translate(-ox,-oy);g.drawImage(original,0,0);
      const field=document.createElement('input');field.setAttribute('aria-label','Initials '+range);
      field.value=r.slice(start,x).map(w=>w[0]).join('');field.autocomplete='off';field.spellcheck=false;field.maxLength=size;
      const label=document.createElement('label');label.textContent=range;
      const save=document.createElement('button');save.textContent='Confirm';
      field.onfocus=()=>field.select();
      field.oninput=()=>{field.value=field.value.toUpperCase().replace(/[^A-Z.#]/g,'');save.disabled=field.value.length!==size};
      field.onkeydown=e=>{if(e.key==='Enter')save.click()};
      save.onclick=()=>{
        if(field.value.length!==size)return;
        pauseLive();remember();
        for(let n=0;n<size;n++){
          const key=square(start+n,y);
          if(r[start+n]!==field.value[n]){
            delete equipped[key];delete markers[key];
            const site=keepProperties(cellProperties[key],false,field.value[n]!=='#');
            if(site)cellProperties[key]=site;else delete cellProperties[key];
          }
          r[start+n]=field.value[n];clearGuess(key);
        }
        boardSource='Manual';render();
      };
      label.append(field);row.append(pic,label,save);review.append(row);
    }
  });
  $('reviewBox').hidden=!review.childElementCount;
}
