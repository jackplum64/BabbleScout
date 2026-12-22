// One cell spans a full building footprint. Half-step offsets still obstruct it.
function position({ox,oy,u,v},x,y){
  return [ox+x*u-y*v,oy+x*v+y*u];
}
function coordinates({ox,oy,u,v},x,y){
  const d=u*u+v*v;
  return [((x-ox)*u+(y-oy)*v)/d,((y-oy)*u-(x-ox)*v)/d];
}
function locateLabels(pose,seen){
  const stride=pose.gridStep||1,d=Math.hypot(pose.u,pose.v)*stride;
  return seen.filter(c=>d>c.h*3.65&&d<c.h*(c.word.length>=6?9.3:5.75)).map(c=>{
    const [x,y]=coordinates(pose,c.x,c.y);
    return {x:x+.42*stride,y:y-.25*stride,c};
  });
}
function classifyMap(frame,grid,pose,seen,rack,debug=false){
  const {data,width,height}=frame;
  const stride=pose.gridStep||1,step=Math.hypot(pose.u,pose.v)*stride;
  const pieces=locateLabels(pose,seen);
  const edge=rack.length>=2?Math.min(...rack.map(a=>a.y-a.h*3.35)):height;
  const index=(x,y)=>4*(Math.round(y)*width+Math.round(x));
  const colors=new Map();
  const add=(x,y)=>{
    if(x<1||y<1||x>=width-1||y>=edge)return;
    const i=index(x,y),r=data[i],g=data[i+1],b=data[i+2];
    if(Math.min(r,g,b)<65||Math.max(r,g,b)-Math.min(r,g,b)>102||Math.min(r,g,b)>238||b-r>55)return;
    const key=(r>>4)*256+(g>>4)*16+(b>>4);
    if(!colors.has(key))colors.set(key,[0,0,0,0]);
    const c=colors.get(key);c[0]+=r;c[1]+=g;c[2]+=b;c[3]++;
  };
  for(let j=-8;j<=3+grid.length*6;j++)for(let i=-8;i<=3+grid[0].length*6;i++)add(...position(pose,i/6,j/6));
  const top=[...colors.values()].sort((a,b)=>b[3]-a[3])[0];
  const rgb=top?.slice(0,3).map(n=>n/top[3]);
  if(debug)console.log('ground',rgb?.map(Math.round));
  const obstacles={};
  function check(x,y){
    const [cx,cy]=position(pose,x,y),margin=step*.46;
    if(cx<margin||cy<margin||cx>=width-margin||cy>=edge-margin)return 'Outside the visible board';
    if(pieces.some(p=>Math.abs(x-p.x)<.81*stride&&Math.abs(y-p.y)<.81*stride))return 'Overlapping building';
    if(!rgb)return 'Unknown ground';
    let land=0,foreign=0,deposit=0,ink=0;
    for(let j=-7;j<=7;j++)for(let i=-7;i<=7;i++){
      const k=index(...position(pose,x+i*.053*stride,y+(j*.053-.055)*stride));
      const r=data[k],g=data[k+1],b=data[k+2];
      const dr=r-rgb[0],dg=g-rgb[1],db=b-rgb[2];
      if(dr*dr+dg*dg+db*db<1320)land++;
      if(Math.max(dr,dg,db)-Math.min(dr,dg,db)>51||Math.max(dr,dg,db)>60||Math.max(dr,dg,db)<-92)foreign++;
      if((b-r>68&&b>160)||(g-r>44&&g-b>28))deposit++;
      if(Math.max(r,g,b)<72)ink++;
    }
    if(debug)console.log(square(x,y),land,foreign,deposit,ink);
    if(deposit>14)return 'Possible resource or water';
    if(ink>6||foreign>70||land<100)return 'Obstruction or uncertain ground';
    // The building labels only estimate the lattice. Require visible grid
    // dots here too, even if the whole-map fit failed or the user added a border.
    if(!placementGrid(frame,cx,cy,pose.u*stride/2,pose.v*stride/2,Math.ceil(step*.1)))return 'No placement grid';
    return '';
  }
  grid.forEach((row,y)=>row.forEach((v,x)=>{
    if(v!=='.')return;
    const reason=check(x,y);
    if(reason){row[x]='#';obstacles[square(x,y)]=reason}
  }));
  return obstacles;
}
function visibleBuilding({width,height,data},p){
  const s=p.c.h;
  let vivid=0,contrast=0;
  for(let i=-3;i<=3;i++)for(let j=1;j<=6;j++){
    const x=Math.round(p.c.x+(1.8+i*.45)*s),y=Math.round(p.c.y-(.6+j*.5)*s);
    if(x<0||x>=width||y<0||y>=height)continue;
    const k=(y*width+x)*4,r=data[k],g=data[k+1],b=data[k+2];
    if(Math.max(r,g,b)-Math.min(r,g,b)>90)vivid++;
    if(Math.min(r,g,b)<169)contrast++;
  }
  return vivid>=5||contrast>=16;
}
