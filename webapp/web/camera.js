// Recover a photo framed by dark display borders inside a portrait screenshot.
function photoRegion(cv,frame){
  const {width:w,height:h,data}=frame;
  if(h<1.64*w)return frame;
  const runs=[];
  for(let y=1;y<h*.86;y++){
    let first=-1,last=-1;
    for(let x=0;x<w;x++){
      const k=(w*y+x)*4;
      if(Math.max(data[k],data[k+1],data[k+2])<78){
        if(first<0)first=x;last=x;
      }
    }
    if(last-first<w*.43||first<w*.025||last>w*.975)continue;
    let dark=0;
    for(let x=first;x<=last;x+=4)if(data[(w*y+x)*4+1]<76)dark++;
    if(4*dark<(last-first)*.88)continue;
    const prev=runs.at(-1);
    if(prev&&prev.end>=y-2&&Math.abs(prev.first-first)<w*.02)prev.end=y;
    else runs.push({first,last,start:y,end:y});
  }
  for(const a of runs)for(const b of runs){
    if(a.end-a.start<7||b.end-b.start<7||b.start-a.end<w*.44||Math.abs(a.first-b.first)+Math.abs(a.last-b.last)>w*.06)continue;
    const width=a.last-a.first+1,height=b.end-a.start+1;
    const output=new Uint8ClampedArray(4*width*height);
    for(let y=0;y<height;y++){
      const k=((y+a.start)*w+a.first)*4;
      output.set(data.subarray(k,k+4*width),y*width*4);
    }
    if(readRack(cv,output,width,height).length>=3)return {data:output,width,height,cropped:true};
  }
  return frame;
}
function straighten(cv,frame){
  const {width:w,height:h,data}=frame;
  if(h<.33*w)return frame;
  const mats=[];
  function hold(m){mats.push(m);return m}
  try{
    const src=hold(cv.matFromArray(h,w,cv.CV_8UC4,data)),gray=hold(new cv.Mat()),edges=hold(new cv.Mat()),segments=hold(new cv.Mat());
    cv.cvtColor(src,gray,cv.COLOR_RGBA2GRAY);
    cv.Canny(gray,gray,42,102);
    cv.resize(gray,edges,new cv.Size(Math.min(1024,w),Math.round(h*Math.min(1024,w)/w)),0,0,cv.INTER_AREA);
    const size=Math.min(edges.cols,edges.rows);
    cv.HoughLinesP(edges,segments,1,Math.PI/720,Math.max(17,Math.round(size*.05)),Math.round(size*.16),Math.max(5,Math.round(size*.015)));
    const horiz=[],vert=[],p=segments.data32S;
    for(let i=0;i<p.length;i+=4){
      const dx=p[i+2]-p[i],dy=p[i+3]-p[i+1];
      if(Math.abs(dy)<.29*Math.abs(dx))horiz.push({pos:(p[i+1]+p[i+3])/(2*edges.rows)-.5,m:dy/dx,len:Math.abs(dx)});
      if(Math.abs(dx)<.29*Math.abs(dy))vert.push({pos:(p[i]+p[i+2])/(2*edges.cols)-.5,m:dx/dy,len:Math.abs(dy)});
    }
    // Estimate slope variation across the display from long edge pairs.
    function fit(lines){
      lines.sort((a,b)=>b.len-a.len);lines=lines.slice(0,45);
      let best=null;
      for(const a of lines)for(const b of lines){
        if(a!==b&&Math.abs(a.pos-b.pos)<.28)continue;
        const gradient=a===b?0:(a.m-b.m)/(a.pos-b.pos);
        if(Math.abs(gradient)>.22)continue;
        const slope=a.m-gradient*a.pos;
        let score=0;
        for(const l of lines)score+=l.len*Math.max(0,1-Math.abs(l.m-slope-l.pos*gradient)/.018);
        if(!best||score>best.score)best={slope,gradient,score};
      }
      return best&&best.score>.54*size?best:null;
    }
    const a=fit(horiz),b=fit(vert);
    if(!a&&!b)return frame;
    const roll=a?.slope??-b.slope,lean=b?.slope??-roll;
    if(Math.max(Math.abs(roll),Math.abs(lean),Math.abs(a?.gradient||0),Math.abs(b?.gradient||0))<.008)return frame;
    const dest=[0,0,w,0,w,h,0,h],source=[];
    for(let i=0;i<8;i+=2){
      const x=dest[i]-w/2,y=dest[i+1]-h/2;
      source.push(dest[i]+y*(lean+(b?.gradient||0)*x/w),dest[i+1]+x*(roll+(a?.gradient||0)*y/h));
    }
    const quad=arr=>hold(cv.matFromArray(4,1,cv.CV_32FC2,arr));
    const matrix=hold(cv.getPerspectiveTransform(quad(source),quad(dest))),aligned=hold(new cv.Mat());
    cv.warpPerspective(src,aligned,matrix,new cv.Size(w,h),cv.INTER_LINEAR,cv.BORDER_CONSTANT,new cv.Scalar(25,25,25,255));
    return {...frame,data:new Uint8ClampedArray(aligned.data),straight:true};
  }finally{for(const m of mats)m.delete()}
}
function colorGrid(cv,{data,width:w,height:h},rack){
  if(rack.length<2||h<w*.34)return null;
  const rh=rack.map(a=>a.h).sort((a,b)=>a-b)[Math.floor(rack.length/2)];
  const bottom=Math.floor(Math.min(...rack.map(a=>a.y))-3.4*rh),top=Math.floor(h*.105);
  if(bottom-top<rh*4)return null;
  const mat=new cv.Mat(bottom,w,cv.CV_8UC1),contours=new cv.MatVector(),hier=new cv.Mat();
  const boxes=[];
  try{
    for(const [ch,other] of [[0,1],[2,0],[1,0],[0,2]]){
      const pixels=mat.data;
      for(let k=0;k<pixels.length;k++)pixels[k]=k>=top*w&&data[k*4+ch]-data[k*4+other]>87?255:0;
      cv.findContours(mat,contours,hier,cv.RETR_EXTERNAL,cv.CHAIN_APPROX_SIMPLE);
      for(let i=0;i<contours.size();i++){
        const c=contours.get(i),r=cv.boundingRect(c),area=cv.contourArea(c);c.delete();
        if(area<rh*rh*.7||Math.min(r.width,r.height)<rh*.84||Math.max(r.width,r.height)>rh*14||r.y<top+2||r.y+r.height>=bottom-1||area<.22*r.width*r.height)continue;
        if(!boxes.some(t=>Math.abs(t.x-r.x)+Math.abs(t.y-r.y)<.3*rh))boxes.push(r);
      }
    }
  }finally{mat.delete();contours.delete();hier.delete()}
  if(boxes.length<3||boxes.length>110)return null;
  let best=null;
  for(const a of boxes)for(let n=1;n<=6;n++){
    const d=a.width/n;
    if(d<1.28*rh||d>4.5*rh)continue;
    let quality=0,members=[];
    for(const r of boxes){
      const x=Math.round((r.x-a.x)/d),y=Math.round((r.y-a.y)/d);
      if(Math.max(Math.abs(x),Math.abs(y))>7)continue;
      const dx=Math.abs((r.x-a.x)/d-x),dy=Math.abs((r.y-a.y)/d-y);
      const nx=Math.round(r.width/d),ny=Math.round(r.height/d-.08);
      if(!nx||!ny||nx>7||ny>6||dx>.235||dy>.245||Math.abs(nx-r.width/d)>.29||Math.abs(ny+.08-r.height/d)>.32)continue;
      quality+=1.2-dx-dy-Math.abs(nx-r.width/d)*.6-Math.abs(ny+.08-r.height/d)*.55;
      members.push({x,y,r,nx,ny});
    }
    if(members.length>=3&&(!best||quality>best.quality))best={d,quality,members};
  }
  if(!best)return null;
  const {members,d}=best;
  const median=xs=>xs.sort((a,b)=>a-b)[Math.floor(xs.length/2)];
  const ox=median(members.map(m=>m.r.x-m.x*d))+.46*d;
  const oy=median(members.map(m=>m.r.y-m.y*d))+.55*d;
  const cells=[];
  for(let j=-8;j<=8;j++)for(let i=-8;i<=8;i++){
    const x=ox+i*d,y=oy+j*d;
    if(x<d*.55||x>w-d*.55||y<top+.5*d||y>bottom-d*.55)continue;
    if(!members.some(m=>i>=m.x-1&&i<=m.x+m.nx&&j>=m.y-1&&j<=m.y+m.ny))continue;
    const cell=colorSample(data,w,x,y,d);
    if(cell)cells.push({x,y,i,j,...cell});
  }
  const strong=cells.filter(p=>p.vivid>=40||p.vivid>=22&&p.drop>400||p.bright>=54);
  const group=cells.filter(p=>strong.includes(p)||strong.some(a=>a.j===p.j&&a.i===p.i-1)&&strong.some(b=>b.j===p.j&&b.i===p.i+1));
  const cluster=group.filter(p=>group.some(q=>q!==p&&Math.abs(q.i-p.i)+Math.abs(q.j-p.j)<=1));
  if(cluster.length<4||cluster.filter(p=>p.drop>350).length<2||cluster.length>60)return null;
  for(const p of cluster)Object.assign(p,readInitial(data,w,p.x,p.y,d));
  return {d,cluster};
}
function colorSample(data,width,x,y,d){
  let vivid=0,drop=0,bright=0,subtle=0;
  for(let b=0;b<10;b++)for(let u=0;u<10;u++){
    const k=4*(Math.round(y+d*(b*.08-.51))*width+Math.round(x+d*(u*.087-.395)));
    const lo=Math.min(data[k],data[k+1],data[k+2]),hi=Math.max(data[k],data[k+1],data[k+2]);
    if(hi-lo>83)vivid++;
    if(hi-lo>43)subtle++;
    if(hi>215)bright++;
    const k2=k+4*width*Math.round(d*.41);
    if(b<5)drop+=hi;else drop-=Math.max(data[k2],data[k2+1],data[k2+2]);
  }
  if(vivid>15||bright>=54&&subtle>36)return {vivid,drop,bright};
}
// A known grid pitch and origin allow a much smaller ensemble on live updates.
const trackedOffsets=[[-.05,.005,.18],[-.05,.055,.18],[-.105,.005,0],[.01,.055,.4]];
const photoOffsets=[-.105,-.05,.01].flatMap(y=>[-.04,.005,.055,.095].flatMap(x=>[0,.18,.4].map(m=>[y,x,m])));
function readInitial(data,width,x,y,d,tracked=false){
  const height=data.length/(4*width);
  const at=(u,v)=>4*(Math.max(0,Math.min(height-1,Math.round(y+v*d)))*width+
    Math.max(0,Math.min(width-1,Math.round(x+u*d))));
  const avg=[0,0,0],votes=new Float64Array(26);
  for(let j=-5;j<=2;j++)for(let i=-4;i<=4;i++){
    const k=at(i/10,j/10);
    for(let c=0;c<3;c++)avg[c]+=data[k+c]/72;
  }
  const hi=avg.indexOf(Math.max(...avg)),lo=avg.indexOf(Math.min(...avg));
  let total=0;
  const inputs=new Float64Array(144),layers=initialNet.map(([w])=>new Float64Array(w.length));
  for(const [offset,shift,mix] of tracked?trackedOffsets:photoOffsets){
    let features=inputs,mean=0,variance=0;
    for(let j=0;j<12;j++)for(let i=0;i<12;i++){
      const k=at(shift+(i-5.5)/12,offset+(j-5.5)/12);
      mean+=(features[j*12+i]=(1-mix)*data[k+hi]-mix*data[k+lo]);
    }
    mean/=144;
    for(let i=0;i<144;i++)variance+=(features[i]-mean)**2;
    const std=Math.max(8,Math.sqrt(variance/144));
    for(let i=0;i<144;i++)features[i]=(features[i]-mean)/std;
    for(let l=0;l<initialNet.length;l++){
      const [weights,bias]=initialNet[l];
      for(let i=0;i<weights.length;i++){
        const coefs=weights[i];
        let s=bias[i];
        for(let j=0;j<coefs.length;j++)s+=coefs[j]*features[j];
        layers[l][i]=l<initialNet.length-1?Math.max(s,0):s;
      }
      features=layers[l];
    }
    const m=Math.max(...features);
    const pred=features.map(a=>Math.exp((a-m)/1.6)),sum=pred.reduce((s,n)=>s+n,0);
    const strength=(mix===.18?1.6:1)*Math.min(1,std/19);
    for(let i=0;i<26;i++)votes[i]+=pred[i]*strength/sum;
    total+=strength;
  }
  const candidates=Array.from(votes,(v,i)=>({letter:String.fromCharCode(65+i),p:v/total})).sort((a,b)=>b.p-a.p).slice(0,3);
  const alternatives=candidates.map(({letter,p})=>[letter,Math.round(100*p)]);
  return {c:candidates[0].letter,score:candidates[0].p,alternatives,candidates};
}
