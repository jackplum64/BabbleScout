const $=id=>document.getElementById(id);
const icons={
  combo:['#ffe9b9','#a26520','#f3be52','M7 2h6v5h5v6h-5v5H7v-5H2V7h5z','M8 3h4v5h5v4h-5v5H8v-5H3V8h5z','M8 8h4v4H8z'],
  attack:['#ffede3','#a63e33','#f38460','M3 3h3v3h2V3h3v3h2V3h3v6h-2v7h2v2H3v-2h2V9H3Z','M5 7h9v2H5zm2 3h2v2H7zm3 3h2v2h-2z','M8 18v-4h3v4z'],
  support:['#def4e6','#237652','#56bd7e','M2 5h2V3h5v2h2V3h5v2h2v6h-2v2h-2v2h-2v2H8v-2H6v-2H4v-2H2z','M4 5h4v2H6v3H4z','M9 6h2v3h3v2h-3v3H9v-3H6V9h3z'],
  tank:['#e3edff','#385585','#729bea','M2 4h4V3h3V2h2v1h3v1h4v8h-2v3h-3v2h-2v1H9v-1H7v-2H4v-3H2Z','M4 6h4V5h2v11H8v-2H6v-3H4z','M9 8h2v5H9zm-2 2h6v1H7z'],
  wood:['#f9efdb','#86502d','#c78143','M2 11h2V9h2V7h2V5h2V3h6v2h2v6h-2v2h-2v2h-2v2H4v-2H2Z','M5 10h5v2h2v4H5v-1H4v-4h1zm3-3h2V5h3v2h-2v2H8z','M6 12h3v2H6z'],
  ore:['#e9eaf2','#50516a','#9096b0','M2 12h2V8h3V5h2V3h5v2h2v5h2v6h-2v1H3v-2H2Z','M4 12h2V9h3V6h5v2h-3v4H9v2H4z','M13 12h2v3h-2z'],
  crystal:['#dff4fc','#196a9e','#48c1e2','M5 7h2V5h2V2h3v2h2v3h2v7h-2v2h-2v2H8v-2H6v-3H4V7Z','M7 7h2V5h2v9H9v2H8v-4H6V8h1z','M8 7h2v4H8z'],
  quality:['#f1e6fc','#804fa9','#ba8cde','M8 2h3v4h2v2h3v3h-3v2h-2v4H8v-4H6v-2H3V8h3V6h2zm7 0h2v3h-2zM2 15h3v3H2z','M9 6h1v2h2v2h-2v2H9v-2H7V8h2z','M9 8h2v2H9z'],
  action:['#fff2cc','#b46b20','#f9bf3b','M9 2h7l-5 6h5L6 19l2-8H3Z','M10 3h3L8 9h5l-4 4 1-4H6z','']
};
function art(role){
  const [bg,a,b,shape,lit,accent]=icons[role];
  return '<svg class="art" aria-hidden="true" style="background:'+bg+'" viewBox="0 0 20 20" shape-rendering="crispEdges"><path fill="'+a+'" d="'+shape+'"/><path fill="'+b+'" d="'+lit+'"/><path fill="#fff9cf" d="'+accent+'"/></svg>';
}
const sample='ERWYGREBGEPUOO';
let rack=sample,source='Sample',flags=[],rackCandidates=[],rows,historyStack=[],timer;
const filterIds=['initial','sort','limit','effects','auras'];
for(let i=15;i>=3;i--)$('limit').add(new Option(i===15?'Any':i,i));
function drawTiles(){
  $('tiles').innerHTML=[...rack].map((ch,i)=>'<button aria-label="Edit tile '+(i+1)+', '+ch+'" class="tile '+(flags.includes(i)?'flag':'')+'">'+ch+'<small>'+pts(ch)+'</small></button>').join('');
  [...$('tiles').children].forEach((tile,i)=>{
    if(flags.includes(i)&&rackCandidates[i]?.length){
      tile.setAttribute('aria-controls','tileChoices');
      tile.onclick=()=>showTileChoices(i,tile);
    }else tile.onclick=()=>edit(i);
  });
  $('origin').textContent=source;
  $('origin').hidden=!source;
  $('undo').hidden=!historyStack.length;
  $('tip').textContent=flags.length?'Check the orange tiles against the photo. Tap a tile to correct it.':rack.includes('?')?'A ? can stand for any letter.':source==='Photo'?'Check the letters against your photo. Tap any tile to correct it.':'';
}
function closeTileChoices(){
  const panel=$('tileChoices');
  panel.hidePopover?.();panel.hidden=true;
}
function confirmTile(i,letter){
  pauseLive();remember();finish();
  const next=rack.slice(0,i)+letter+rack.slice(i+1);
  setRack(next,'Corrected',flags.filter(n=>n!==i),rackCandidates);
  $('tiles').children[i]?.focus({preventScroll:true});
}
function showTileChoices(i,tile){
  pauseLive();closeTileChoices();
  const panel=$('tileChoices');
  panel.setAttribute('aria-label','Confirm tile '+(i+1));
  panel.textContent='Tile '+(i+1)+' · estimated confidence';
  choiceButtons(panel,rackCandidates[i],letter=>confirmTile(i,letter));
  const other=document.createElement('button');
  other.className='text';other.textContent='Type instead';
  other.onclick=()=>{closeTileChoices();edit(i)};
  panel.append(other);panel.hidden=false;
  if(panel.showPopover){
    panel.showPopover();
    const b=tile.getBoundingClientRect();
    panel.style.left=Math.max(8,Math.min(b.left,innerWidth-panel.offsetWidth-8))+'px';
    const preferred=b.bottom+8;
    panel.style.top=Math.max(8,preferred+panel.offsetHeight<innerHeight?preferred:b.top-panel.offsetHeight-8)+'px';
  }
  panel.querySelector('button').focus({preventScroll:true});
}
function setRack(value,label,uncertain=[],reads=[]){
  closeTileChoices();
  // Live capture re-commits unchanged racks. Only a real change clears the
  // plan; render() still replans if the board or rules changed.
  const same=value===rack&&String(uncertain)===String(flags);
  rack=value;source=label;flags=uncertain;
  rackCandidates=flags.length?reads.map((read,i)=>flags.includes(i)?read:null):[];
  // The game link has already waited for a stable position. Let refreshTurn
  // hold the current plan and start its replacement in the same event, so
  // the overlay feed never sees a new rack paired with an idle, empty plan.
  const fromGame=label==='Game'&&typeof gameLink!=='undefined'&&gameLink.linked&&!gameLink.paused;
  if(!same&&!fromGame){$('turnBody').replaceChildren();$('decisions').replaceChildren();$('rackScenarios').replaceChildren();lastTurnKey='';cancelTurn()}
  $('letters').value=rack;
  drawTiles();clearTimeout(timer);
  if(fromGame)render();else timer=setTimeout(render,45);
}
function remember(){historyStack.push([rack,source,flags,boardState(),rackCandidates]);if(historyStack.length>20)historyStack.shift()}
function spendTiles(left,label){
  const {pending,reads}=unspentReads(rack,left,flags,rackCandidates);
  setRack(left,label,pending,reads);
}
function edit(i){
  pauseLive();
  if(worker){stopScan();message('Scan stopped. Enter the rack below.')}
  if($('typing').hidden)remember();
  $('typing').hidden=false;$('letters').value=rack;
  $('letters').focus();
  if(i===undefined)$('letters').select();else $('letters').setSelectionRange(i,i+1);
}
function finish(){$('typing').hidden=true}
$('change').onclick=()=>edit();
$('done').onclick=finish;
$('letters').onkeydown=e=>{if(e.key==='Enter')finish()};
$('letters').oninput=e=>{
  const v=e.target.value.toUpperCase(),pos=v.slice(0,e.target.selectionStart).replace(/[^A-Z?]/g,'').length;
  clearExample();setRack(v.replace(/[^A-Z?]/g,'').slice(0,40),'Manual');
  e.target.setSelectionRange(pos,pos);
};
$('undo').onclick=()=>{pauseLive();stopScan();finish();if(historyStack.length){pendingPrediction=null;const [v,label,uncertain,saved,reads]=historyStack.pop();restoreBoard(saved);setRack(v,label,uncertain,reads)}};
$('clear').onclick=()=>{pauseLive();stopScan();finish();remember();clearExample();setRack('','');$('typing').hidden=false;$('letters').focus()};
$('adjust').onclick=()=>{$('filters').hidden=!$('filters').hidden;$('adjust').setAttribute('aria-expanded',String(!$('filters').hidden))};
$('initial').oninput=()=>{$('initial').value=$('initial').value.toUpperCase().replace(/[^A-Z]/g,'');render()};
filterIds.slice(1).forEach(k=>$(k).onchange=render);
$('resetFilters').onclick=()=>{for(const id of filterIds)$(id).value={sort:'total',limit:'15'}[id]||'';render()};
$('about').onclick=()=>$('info').showModal();
$('close').onclick=()=>$('info').close();
function highlight(word='',inventory=false){
  if(inventory)word='';
  let rem=remaining(rack,word)??rack;
  for(const tile of $('tiles').children){
    const ch=tile.firstChild.textContent;
    tile.classList.toggle('used',!rem.includes(ch));
    rem=rem.replace(ch,'');
  }
}
function spendWord(item){
  if(item.inventory&&(!item.plan||!currentInventory().includes(item.word)||board[item.plan.y]?.[item.plan.x]!=='.'))return;
  const rest=item.inventory?rack:remaining(rack,item.word);
  if(rest===null)return;
  pauseLive();remember();finish();updateAfterPlay(item);spendTiles(rest,'After '+item.word);
  $('tiles').scrollIntoView({block:'center'});
}
// The last Single plays result, for the in-game panel (game-overlay-feed.js).
let advisorWords=[],advisorGroups,singleView=null;
function updateAdvice(){
  if(!boardContext)return;
  const banned=new Set($('exclude').value.toUpperCase().split(/[^A-Z]+/));
  const harvest=$('harvesters').checked,mods=$('existing').checked;
  const legal=advisorWords.filter(({word,type})=>!banned.has(word)&&
    (type==='T'||(type==='H'?harvest:mods)));
  refreshAdvisors(boardContext,legal,advisorGroups);
}
function render(){
  if(!dictionary)return;
  highlight();
  const options={context:configureBoard(),inventory:currentInventory(),perTile:$('sort').value==='tile',first:$('initial').value,effect:$('effects').value,max:+$('limit').value,support:$('auras').value};
  refreshTurn();
  const filtering=!!(options.perTile||options.first||options.effect||options.support||options.max!==15);
  $('adjust').classList.toggle('active',filtering);
  const {groups,all}=solve(rows,rack,options);
  singleView={groups,count:all.length,first:options.first,auras:options.support};
  // Single-play filters should never hide an otherwise legal class unlock.
  advisorWords=filtering||options.inventory.length?Array.from(matchingRows(dictionary,rack),({row})=>({word:row[0],type:row[1]})):all;
  advisorGroups=groups;
  updateAdvice();
  const combo=groups.combo[0];
  $('boardHint').textContent=boardSource==='Unclear'?'Add your layout to include bonuses':!$('bonuses').checked?'Off':combo?combo.plan.label:boardContext?'No new bonus found':'Add your layout';
  if(!scene?.pose)drawBoard(combo);
  // A board read from the game has no photo, so there is no close-up to sync.
  if(!scene||scene.pose)syncScreen(all,combo,options.perTile);
  $('count').textContent=all.length.toLocaleString()+(all.length===1?' word':' words');
  const root=$('results');root.replaceChildren();
  if(!all.length){
    root.innerHTML='<div class="empty">'+(filtering?'No matches. Try resetting the filters.':options.inventory.length?'Check open squares, the building limit and resources in reach.':rack.length<3?'Add at least three tiles to see suggestions.':'No playable words found. Check the rack or add tiles.')+'</div>';
    return;
  }
  for(const [role,[name,reason]] of Object.entries(roles)){
    const entries=groups[role],top=entries[0],box=document.createElement('details');
    if(role==='combo'){
      if(!top)continue;
      box.dataset.combo='yes';
    }
    const title='<div class="role">'+art(role)+'<span>'+name+'</span></div>';
    if(!top){
      box.innerHTML='<summary>'+title+'<span class="hint">No match</span></summary><div class="hint explain">'+reason+'</div>';
      root.append(box);continue;
    }
    box.innerHTML='<summary>'+title+'<span class="word">'+top.word+(top.inventory?' <small class="fromInventory">Inventory</small>':'')+(top.plan?'<span class="placement">'+top.plan.label+'</span>':'')+'</span><span class="stats"><b>'+(top.team||top.headline)+'</b><span>'+(top.team?top.headline+' from tower':top.detail)+'</span></span><svg class="chev"><use href="#down"/></svg></summary><div class="hint explain">'+reason+(options.perTile?' Rack words ranked per tile.':'')+'</div>';
    box.ontoggle=()=>{
      if(box.open){
        for(const d of root.children)if(d!==box)d.open=false;
        highlight(top.word,top.inventory);
        if(!shown)more();
      }else if(!root.querySelector('[open]'))highlight();
    };
    let shown=0;
    function more(){
      box.querySelector('.more')?.remove();
      for(const item of entries.slice(shown,shown+6)){
        const row=document.createElement('div');row.className='choice';
        const usage=item.inventory?'Inventory · No tiles':(item.missing?'Uses '+item.missing+' ? · ':'')+'Leaves '+(remaining(rack,item.word)||'no tiles');
        row.innerHTML='<div><div class="word">'+item.word+'</div><div class="hint">'+usage+'</div></div><div class="stats"><b>'+item.headline+'</b><span>'+[item.detail,...item.extra].filter(Boolean).join(' · ')+'</span></div><button aria-label="Use '+item.word+'">Use</button>';
        if(item.plan){
          const label=document.createElement('div');label.className='placement';label.textContent=item.plan.label;
          row.firstChild.append(label);
          const move=document.createElement('div');move.className='move';
          const view=document.createElement('button');view.textContent='Map';view.className='placementBtn';
          view.onclick=()=>showPlan(item);
          move.append(row.lastChild,view);row.append(move);
        }
        row.onmouseenter=()=>highlight(item.word,item.inventory);row.onmouseleave=()=>highlight(top.word,top.inventory);
        row.querySelector('button').onclick=()=>spendWord(item);
        box.append(row);shown++;
      }
      if(shown<entries.length){
        const btn=document.createElement('button');btn.className='more';btn.textContent='Show more ('+(entries.length-shown)+')';btn.onclick=more;box.append(btn);
      }
    }
    root.append(box);
  }
}
async function init(){
  drawTiles();
  try{
    dictionary=rows=await loadDictionary();
    turnWorker=dictionary.worker;
    if(pendingBoard){readLayout(pendingBoard);repaint();pendingBoard=null}
    for(const key of [...dictionary.effects].sort())$('effects').add(new Option(statName(key),key));
    render();
  }catch(e){$('results').innerHTML='<div class="empty">Dictionary unavailable. Refresh in a recent version of Safari, Chrome or Firefox.</div>'}
}
wireBoard();wireScreen();wireTurn();wireAdvisors();
viewer.attach($('photoBox'),'photo');viewer.attach($('sight'),'close-up');viewer.attach(document.querySelector('#mapPanel .boardbody'),'board');
init();
const preview=$('preview'),ctx=preview.getContext('2d'),original=document.createElement('canvas');
const message=t=>$('message').textContent=t;
let worker,job=0,start,marks=[],pendingBoard=null;
function repaint(rect){
  ctx.drawImage(original,0,0);
  ctx.lineWidth=Math.max(2,original.width/650);
  for(const a of marks){
    ctx.strokeStyle=a.board?'#3155d2':a.uncertain?'#ee6d1e':'#099771';
    ctx.strokeRect(a.x-a.h,a.y-a.h,a.h*2,a.h*2);
  }
  paintOverlay();
  if(rect){ctx.fillStyle='#107f6530';ctx.fillRect(...rect);ctx.strokeStyle='#0aa070';ctx.strokeRect(...rect)}
}
function stopScan(){$('align').disabled=false;job++;worker?.terminate();worker=null;marks=[]}
const rawImage=document.createElement('canvas');
function scan(rect){
  pauseLive();
  stopScan();repaint();
  const id=job;
  $('align').disabled=true;message('Reading the board and rack on this device…');
  const whole=rect[2]===original.width&&rect[3]===original.height;
  const data=whole?rawImage.getContext('2d').getImageData(0,0,rawImage.width,rawImage.height):original.getContext('2d').getImageData(...rect);
  const fail=()=>{
    if(id!==job)return;
    stopScan();message('Could not scan this image. Try a closer crop or type the letters.');
    setRack('','');$('typing').hidden=false;
  };
  try{
    worker=new Worker('worker.js');
    worker.onerror=fail;
    worker.onmessage=({data})=>{
      if(id!==job)return;
      if(!data.matches){fail();return}
      const matches=data.matches;
      stopScan();
      marks=matches.map(a=>({...a,x:a.x+rect[0],y:a.y+rect[1]}));
      if(whole){
        const f=data.frame;
        preview.width=original.width=f?.width||rawImage.width;
        preview.height=original.height=f?.height||rawImage.height;
        if(f)original.getContext('2d').putImageData(new ImageData(f.data,f.width,f.height),0,0);
        else original.getContext('2d').drawImage(rawImage,0,0);
        delete data.frame;
        if(data.offers){
          fillEconomy(data.hud);render();message('Letter upgrade choices · '+[...data.offers].join(' / '));return;
        }
        if(dictionary)readLayout(data);else pendingBoard=data;}
      repaint();
      if(matches.length<2){
        setRack('','');$('typing').hidden=false;
        message('No rack found. Drag over the tiles below or type your letters.');return;
      }
      finish();
      setRack(matches.map(a=>a.letter).join(''),'Photo',matches.flatMap((a,i)=>a.uncertain?[i]:[]),matches.map(a=>a.candidates));
      message('Found '+matches.length+' letters. '+(scene?scene.uncertain?'Grid fitted. Check orange initials before playing.':'Check the highlighted squares below.':'No clear group found. Use Align grid or try a closer image.'));
    };
    worker.postMessage({raw:data,full:whole,correct:$('auto').checked},[data.data.buffer]);setTimeout(fail,30000);
  }catch(e){fail()}
}
function full(){alignMode(false);scan([0,0,original.width,original.height])}
function useImage(img,width,height){
  stopScan();pendingBoard=null;scanInfo=null;alignMode(false);
  const scale=Math.min(1,2300/Math.max(width,height));
  preview.width=original.width=Math.round(width*scale);
  preview.height=original.height=Math.round(height*scale);
  original.getContext('2d',{willReadFrequently:true}).drawImage(img,0,0,original.width,original.height);
  rawImage.width=original.width;rawImage.height=original.height;rawImage.privateCapture=false;
  rawImage.getContext('2d').drawImage(original,0,0);
  $('frame').hidden=false;finish();remember();shot++;
  restoreBoard([blankGrid('#'),'Unclear',true]);$('sight').hidden=true;setRack('','');full();
}
async function loadPhoto(file){
  if(!file)return;
  if(typeof gameLink!=='undefined')gameLink.unlink();
  stopLive();
  stopScan();pendingBoard=null;const id=job;
  const img=new Image(),url=URL.createObjectURL(file);
  try{
    img.src=url;await img.decode();if(id!==job)return;
    useImage(img,img.naturalWidth,img.naturalHeight);
  }catch(e){message('Image unavailable. Try a JPEG or PNG screenshot.')}
  finally{URL.revokeObjectURL(url)}
}
$('take').onclick=()=>$('photo').click();
$('uploadBtn').onclick=()=>$('file').click();
for(const id of ['photo','file'])$(id).onchange=e=>{loadPhoto(e.target.files[0]);e.target.value=''};
$('auto').onchange=full;
$('reset').onclick=full;
$('remove').onclick=()=>{stopLive();stopScan();shot++;scene=null;scanInfo=null;pendingBoard=null;alignMode(false);$('frame').hidden=true;$('zoom').width=1;rawImage.width=original.width=preview.width=1;lastTurnKey='';render();message('Photo removed. Your letters are still editable.')};
document.onpaste=e=>{if(e.clipboardData.files.length){e.preventDefault();loadPhoto(e.clipboardData.files[0])}};
document.ondragover=e=>{e.preventDefault();$('drop').classList.add('over')};
document.ondragleave=()=>$('drop').classList.remove('over');
document.ondrop=e=>{e.preventDefault();document.ondragleave();loadPhoto(e.dataTransfer.files[0])};
function point(e){
  const b=preview.getBoundingClientRect();
  return [Math.round(Math.min(1,Math.max(0,(e.clientX-b.left)/b.width))*preview.width),Math.round(Math.min(1,Math.max(0,(e.clientY-b.top)/b.height))*preview.height)];
}
function selection(e){
  const [x,y]=point(e);
  return [Math.min(x,start[0]),Math.min(y,start[1]),Math.abs(x-start[0]),Math.abs(y-start[1])];
}
preview.onpointerdown=e=>{preview.setPointerCapture(e.pointerId);start=point(e)};
preview.onpointermove=e=>{if(start&&!aligning)repaint(selection(e))};
preview.onpointercancel=()=>{start=null;repaint()};
preview.onpointerup=e=>{
  if(!start)return;
  const rect=selection(e);start=null;
  if(aligning){alignTap(...point(e));return}
  if(rect[2]<12&&rect[3]<12&&scene){
    const [x,y]=coordinates(scene.pose,...point(e)).map(Math.round);
    if(board[y]?.[x])selectSpot(square(x,y));
    repaint();return;
  }
  if(rect[2]>40&&rect[3]>15){remember();setRack('','');scan(rect)}else repaint();
};
