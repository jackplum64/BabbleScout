// The compact black name at the foot of a building is more reliable than its
// large colored initial when several buildings overlap.
function boardLabels(cv,data,width,height,rack,frameWidth=width,tracked=false){
  if(height<width*.27)return [];
  if(rack.length<2)rack=[{x:0,y:height,h:0},{x:width,y:height,h:0}];
  const top=rack.reduce((a,b)=>a.x<b.x?a:b),end=rack.reduce((a,b)=>a.x>b.x?a:b);
  const slope=(end.y-top.y)/Math.max(1,end.x-top.x);
  const mats=[];
  function keep(m){mats.push(m);return m}
  try{
    const src=keep(cv.matFromArray(height,width,cv.CV_8UC4,data));
    const gray=keep(new cv.Mat()),bw=keep(new cv.Mat()),tmp=keep(new cv.Mat());
    const contours=keep(new cv.MatVector()),hier=keep(new cv.Mat());
    cv.cvtColor(src,gray,cv.COLOR_RGBA2GRAY);
    const output=[];
    for(const cutoff of tracked?[68,106,140]:[54,86,116,146,40,68,96,126,155]){
      if(cutoff===40) {const p=gray.data;for(let k=0;k<p.length;k++)p[k]=Math.max(data[k*4],data[k*4+1],data[k*4+2])}
      cv.threshold(gray,bw,cutoff,255,cv.THRESH_BINARY_INV);
      cv.findContours(bw,contours,hier,cv.RETR_LIST,cv.CHAIN_APPROX_SIMPLE);
      const parts=[];
      for(let i=0;i<contours.size();i++){
        const c=contours.get(i),r=cv.boundingRect(c);c.delete();
        const {x,y,width:w,height:h}=r;
        if(h<Math.max(7,frameWidth/305)||h>frameWidth/33||w<1||w>1.56*h||y<height*.06||y>top.y+(x-top.x)*slope-top.h*3.9)continue;
        parts.push({x,y,w,h,r});
      }
      if(parts.length>1300)continue;
      parts.sort((a,b)=>a.x-b.x);
      function recognize(a){
        if(a.match)return a.match;
        const crop=gray.roi(a.r);cv.resize(crop,tmp,new cv.Size(16,20),0,0,cv.INTER_AREA);crop.delete();
        const p=tmp.data, light=Math.max(...p),dark=Math.min(...p),pixels=Float32Array.from(p,v=>(light-v)/Math.max(40,light-dark));
        const {letter,error,candidates}=glyphMatch(pixels,a.w/a.h);
        if(a.w/a.h<.32)return a.match={ch:'I',err:.07,candidates};
        return a.match={ch:error<.3?letter:'',err:error,candidates};
      }
      const used=new Set();
      for(let i=0;i<parts.length;i++){
        const a=parts[i];if(used.has(a))continue;
        let group=[a],right=a.x+a.w;
        for(let j=i+1;j<parts.length&&parts[j].x<=right+.45*a.h;j++){
          const b=parts[j];
          if(used.has(b)||b.x<right-1||Math.abs(b.h-a.h)>.28*a.h||Math.abs(b.y+b.h/2-a.y-a.h/2-slope*(b.x-a.x))>.24*a.h)continue;
          right=b.x+b.w;group.push(b);used.add(b);
        }
        if(group.length>=4&&recognize(a).err>.18){
          const next=group[1];
          if(a.y+a.h/2>next.y+next.h/2+.12*next.h)group=group.slice(1);
        }
        if(group.length<3||group.length>15)continue;
        const matches=group.map(recognize);
        const word=matches.map(m=>m.ch).join('');
        const mean=matches.reduce((s,m)=>s+m.err,0)/matches.length;
        const err=group[0]===a?mean:.75*mean+.25*Math.max(...matches.map(m=>m.err));
        if(err>.155||word.length!==group.length||matches[0].err>.18)continue;
        const h=group.reduce((s,m)=>s+m.h,0)/group.length;
        const first=group[0],x=first.x,y=first.y+first.h/2;
        output.push({x,y,h,word,err,right,candidates:matches[0].candidates});
      }
    }
    return output;
  }finally{for(const m of mats)m.delete()}
}
