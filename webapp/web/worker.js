importScripts('glyphs.js','scan.js','board-scan.js','initials.js','camera.js','mapread.js','hud.js','opencv.js');
function scanFrame(cv,frame,full){
  const {width,height,data}=frame;
  const pickerTiles=[];
  const matches=readRack(cv,data,width,height,false,full?pickerTiles:undefined);
  let labels=[],color=null;
  if(full){
    try{labels=boardLabels(cv,data,width,height,matches)}catch{}
    try{color=colorGrid(cv,frame,matches)}catch{}
  }
  const draft={},offers=full?readLetterOffers(cv,frame,pickerTiles,labels,draft):'';
  return {matches,labels,color,offers,cards:draft.cards};
}
function processShot(cv,raw,full,correct){
  let frame=raw;
  if(full&&correct)try{frame=photoRegion(cv,raw)}catch{}
  let result=scanFrame(cv,frame,full);
  if(full&&correct){
    let aligned=frame;
    try{aligned=straighten(cv,frame)}catch{}
    if(aligned!==frame){
      const other=scanFrame(cv,aligned,true);
      const quality=v=>v.matches.length*4+Math.min(10,new Set(v.labels.filter(l=>l.err<.115).map(l=>l.word)).size)+(v.color?1:0)-v.matches.filter(m=>m.uncertain).length;
      if(quality(other)>=quality(result)&&other.matches.length>=result.matches.length){
        result=other;frame=aligned;
      }
    }
  }
  if(full){
    try{result.map=readMap(frame)}catch{}
    result.hud=readHud(frame);
    if(result.offers)result.hud.letterOffers=result.offers;
    if(result.cards)result.hud.letterCards=JSON.stringify(result.cards);
  }
  if(frame!==raw)result.frame=frame;
  return result;
}
// Live jobs contain only a changed rack strip and/or changed board cells.
// Convert local OCR coordinates to full-frame pixels before returning them.
function scanChanges(cv,{rack,cells,width}){
  const matches=rack&&readRack(cv,rack.data,rack.width,rack.height,true)
    .map(m=>({...m,x:m.x+rack.left,y:m.y+rack.top}));
  const updates=cells.map(({i,j,x,y,d,left,top,crop})=>{
    const {data,width:w,height:h}=crop;
    const labels=boardLabels(cv,data,w,h,[],width,true)
      .map(l=>({...l,x:l.x+left,right:l.right+left,y:l.y+top}));
    const cell=colorSample(data,w,x-left,y-top,d);
    const initial=cell&&readInitial(data,w,x-left,y-top,d,true);
    return {i,j,labels,initial};
  });
  return {updates,matches};
}
onmessage=({data:{raw,full,correct,changes,hudFrame}})=>cv.then(mod=>{
  try{
    const result=hudFrame?{hudOnly:true,hud:readHud(hudFrame)}:changes?scanChanges(mod,changes):processShot(mod,raw,full,correct);
    postMessage(result,result.frame?[result.frame.data.buffer]:[]);
  }catch(e){postMessage({error:String(e)})}
});
