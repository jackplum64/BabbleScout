// Keep one score per letter so glyphs from different fonts don't get duplicate
// votes. These are relative likelihoods, estimated from the shape errors.
function glyphMatch(ink,aspect){
  const scores=new Float64Array(26).fill(Infinity);
  for(const [letter,ratio,mask] of glyphs){
    const i=letter.charCodeAt(0)-65;
    let penalty=Math.abs(Math.log(aspect/ratio))*.115;
    if(penalty>=scores[i])continue;
    for(let k=0;k<320;k++){
      const diff=ink[k]-mask[k]/255;
      penalty+=diff*diff/320;
    }
    if(penalty<scores[i])scores[i]=penalty;
  }
  const order=Array.from(scores,(_,i)=>i).sort((a,b)=>scores[a]-scores[b]);
  const error=scores[order[0]],second=scores[order[1]];
  // Flatten noisy reads. Normalize before truncation, preserving residual mass.
  const temperature=.012+.12*error;
  let sum=0;
  for(let i=0;i<26;i++)sum+=(scores[i]=Math.exp((error-scores[i])/temperature));
  const candidates=order.slice(0,3).map(i=>({letter:String.fromCharCode(65+i),p:scores[i]/sum}));
  return {letter:candidates[0].letter,error,uncertain:error>.105||second-error<.013,candidates};
}

// Input is an upright RGBA frame. OpenCV isolates dark glyphs on light tiles.
function readRack(cv,rgba,width,height,tracked=false,pickerTiles) {
  const mats=[];
  function keep(m){mats.push(m);return m}
  try {
    const src=keep(cv.matFromArray(height,width,cv.CV_8UC4,rgba));
    const gray=keep(new cv.Mat()), binary=keep(new cv.Mat());
    const contours=keep(new cv.MatVector()), hierarchy=keep(new cv.Mat());
    cv.cvtColor(src,gray,cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray,gray,new cv.Size(3,3),0.6);
    const g=gray.data, small=keep(new cv.Mat()), size=new cv.Size(16,20);
    function pixel(x,y){return g[Math.round(y)*width+Math.round(x)]}
    const candidates=[];
    for(const cutoff of [100,65,135]){
      cv.threshold(gray,binary,cutoff,255,cv.THRESH_BINARY_INV);
      cv.findContours(binary,contours,hierarchy,cv.RETR_LIST,cv.CHAIN_APPROX_SIMPLE);
      for(let i=0;i<contours.size();i++){
        const contour=contours.get(i),rect=cv.boundingRect(contour);
        contour.delete();
        const {x,y,width:w,height:h}=rect;
        if(h<Math.max(8,width/235)||h>Math.min(width*.22,height*.68)||w/h<.095||w/h>1.55)continue;
        const cx=x+(w-1)/2,cy=y+(h-1)/2;
        if(cx<h*.79 || cx>=width-.8*h || cy<h*.78 || cy>=height-.8*h)continue;
        let sum=0,sq=0,n=0;
        for(let j=0;j<20;j++){
          const t=j*Math.PI/10;
          const v=pixel(cx+.79*h*Math.cos(t),cy+.77*h*Math.sin(t));
          sum+=v; sq+=v*v; n++;
        }
        const light=sum/n;
        if(light<Math.max(111,cutoff+15)||sq/n-light*light>1150)continue;
        if(candidates.some(a=>Math.abs(a.x-cx)<h*.3&&Math.abs(a.y-cy)<h*.3&&a.error<.10))continue;
        const crop=gray.roi(rect);
        cv.resize(crop,small,size,0,0,cv.INTER_AREA);
        crop.delete();
        const p=small.data,ink=new Float32Array(320);
        let darkest=255,total=0;
        for(let k=0;k<320;k++)darkest=Math.min(darkest,p[k]);
        if(light-darkest<65)continue;
        for(let k=0;k<320;k++){
          ink[k]=Math.max(0,Math.min(1,(light-p[k])/(light-darkest)));
          total+=ink[k];
        }
        if(total<54)continue;
        const match=glyphMatch(ink,w/h);
        if(match.error>.205)continue;
        const index=(Math.round(cy-.69*h)*width+Math.round(cx))*4;
        const warm=rgba[index]-rgba[index+2];
        let numeral=0;
        for(let j=.64;j<1.08&&cy+j*h<height-.5;j+=.065)
          for(let k=.55;k<1.04&&cx+k*h<width-.5;k+=.06)
            if(pixel(cx+k*h,cy+j*h)<light*.76)numeral++;
        candidates.push({x:cx,y:cy,h,warm,numeral,...match});
      }
    }
    const list=[];
    for(const c of candidates.sort((a,b)=>a.error-b.error)){
      if(!list.some(t=>Math.hypot(t.x-c.x,t.y-c.y)<.62*c.h))list.push(c);
    }
    if(pickerTiles)for(const tile of list){
      if(tile.y>height*.12&&tile.y<height*.73&&tile.h>=width/105&&!tile.uncertain&&tile.error<.10)
        pickerTiles.push(tile);
    }
    // Fit the rack lattice even when a slot is empty or the screen is tilted.
    let best=[],high=0,lower=[],lowerScore=0;
    if(list.length>550)list.length=550;
    for(const a of list){
      for(const b of list){
        const pitch=b.x-a.x,dy=b.y-a.y;
        if(pitch<a.h*1.95||pitch>a.h*25||Math.abs(dy)>.27*pitch||Math.abs(a.h-b.h)>.28*a.h)continue;
        const step=pitch/Math.max(1,Math.round(pitch/(1.3*(a.h+b.h))));
        if(step/a.h<1.98||step/a.h>3.4)continue;
        const matches=[];
        let score=0;
        for(const c of list){
          const u=(c.x-a.x)/step,v=(c.y-a.y-dy*(c.x-a.x)/pitch)/(.97*step);
          if(Math.abs(v)>1.31||Math.abs(v-Math.round(v))>.235||Math.abs(u)>20||Math.abs(c.h-a.h)>.32*a.h)continue;
          if(Math.abs(u-Math.round(u))>.25+Math.abs(u)*.017)continue;
          matches.push({...c,row:Math.round(v)});
          score+=1.3-4*c.error+(c.warm>19?.55:0)+(c.numeral>=2?.6:0)-Math.abs(v-Math.round(v));
        }
        if(matches.length<2)continue;
        if(matches.filter(c=>c.numeral>=2||c.warm>19).length<matches.length*.55)continue;
        if(matches.reduce((s,c)=>s+c.error,0)>matches.length*.123)continue;
        if(matches.some((c,i)=>matches.slice(i+1).some(d=>Math.hypot(c.x-d.x,c.y-d.y)<1.65*a.h)))continue;
        if(!tracked&&height>width*.40 && (a.y<.54*height || a.h<width/148))continue;
        if(matches.some(c=>c.row!==0&&c.error>.135))continue;
        score*=.65+.6*a.y/height;
        if(a.y>height*.855&&score>lowerScore){lower=matches;lowerScore=score}
        if(score>high){best=matches;high=score}
      }
    }
    if(lower.length&&best.length&&lower.every(c=>best.every(d=>c.y>d.y+2.1*d.h))&&lower[0].h>=best[0].h*.58){
      best=best.map(c=>({...c,row:c.row-4,uncertain:true})).concat(lower);
    }
    // Letters typed into the word builder leave the rack until the word is
    // submitted. They are a short row of larger rack tiles above the rack.
    // Tiles need the warm tile colour and a point value, unlike map text.
    if(best.length){
      const h0=best.reduce((s,c)=>s+c.h,0)/best.length,top=Math.min(...best.map(c=>c.y));
      const extra=list.filter(c=>c.y<top-1.4*h0&&c.h>=h0*.85&&c.h<=h0*2.2&&c.error<.13&&c.numeral>=2&&c.warm>19&&
        !best.some(d=>Math.hypot(d.x-c.x,d.y-c.y)<.6*d.h));
      let builder=[];
      for(const a of extra){
        const run=extra.filter(c=>Math.abs(c.y-a.y)<.25*a.h&&Math.abs(c.h-a.h)<.2*a.h).sort((p,q)=>p.x-q.x);
        if(run.every((c,i)=>!i||c.x-run[i-1].x>1.6*a.h&&c.x-run[i-1].x<3.2*a.h)&&run.length>builder.length)builder=run;
      }
      best=best.concat(builder.map(c=>({...c,row:1e3,builder:true})));
    }
    return best.sort((a,b)=>a.row-b.row||a.x-b.x);
  } finally {for(const m of mats)m.delete()}
}
