// Reads the game map from a screenshot, with no buildings needed. The game
// draws a dotted placement grid over flat ground. Water, mountains, resource
// nodes, enemy entries and terrain modifiers sit on that grid. A node or a
// building covers 2×2 grid cells centered on a grid intersection.
// readMap() runs in the scan worker. mapBoard() turns its result into the
// planner's board, with one square per building footprint.
const MAP_KINDS=['other','ground','water','rock','ore','wood','crystal','enemy','modifier','panel','aura'];
function mapPixelKind(r,g,b,ground){
  const hi=Math.max(r,g,b),lo=Math.min(r,g,b),sat=hi-lo;
  if(Math.abs(r-ground[0])<=8&&Math.abs(g-ground[1])<=8&&Math.abs(b-ground[2])<=8)return 1;
  if(r<45&&g>=180&&b>=223&&b-g<70)return 8;
  if(r>200&&g>60&&g<140&&b<90&&g-b>45)return 8;
  // Enemy entries are pink-red hatching. Orange title text has less blue.
  if(r>g+60&&r>b+40&&b>g-45)return 7;
  if(ground[1]-ground[2]>40&&r>=ground[0]-40&&r<=ground[0]+9&&g>=ground[1]-8&&
      b>ground[2]+25&&Math.abs(g-b)<30)return 1;
  if(g>r+45&&g>b+30)return 5;
  // Crystal facets are far more saturated than water, which may render
  // anywhere from (119,165,195) to (105,167,198) depending on colour management.
  if(b>r+130&&b-g>58)return 6;
  // The violet mountains have a wider colour spread than grey stone.
  // The same map's translucent cyan aura can otherwise look like a lake.
  if(ground[2]-ground[0]>15){
    if(Math.abs(r-g)<10&&b-r>=32&&b-r<60&&r<ground[0]-12&&r>94)return 3;
    if(g>200&&r>145&&b-r>=40&&g-r>=20&&b-r<100)return 10;
  }
  if(b-r>=40&&g-r>=20&&(sat<=130||b-g<58))return 2;
  if(hi<120&&sat<20)return 4;
  if(lo>=245)return 9;
  if(sat<35&&hi>=120)return 3;
  return 0;
}
// The ground is the most common light, low-saturation colour near the middle.
function groundColour(data,width,height){
  const bins=new Map();
  for(let y=Math.floor(height*.2);y<height*.8;y+=3)for(let x=Math.floor(width*.2);x<width*.8;x+=3){
    const k=(y*width+x)*4,r=data[k],g=data[k+1],b=data[k+2];
    if(Math.max(r,g,b)-Math.min(r,g,b)>80||r+g+b<450)continue;
    const key=(r>>3)<<10|(g>>3)<<5|b>>3,bin=bins.get(key)||[0,0,0,0];
    bin[0]++;bin[1]+=r;bin[2]+=g;bin[3]+=b;bins.set(key,bin);
  }
  let top=null;
  for(const bin of bins.values())if(!top||bin[0]>top[0])top=bin;
  return top&&top[0]>50?[top[1]/top[0],top[2]/top[0],top[3]/top[0]].map(Math.round):null;
}
// Grid lines are rows of small dots on the ground, so gridline columns hold
// far more dots than the gaps between them. A comb fit over the dot share
// finds the pitch and phase. Multiples of the pitch fit as well, so keep the
// smallest pitch that scores close to the best.
function gridFit(dots,base){
  const n=dots.length,prof=new Float64Array(n);
  let sum=0,m=0;
  for(let i=0;i<n;i++)if(base[i]>50){prof[i]=dots[i]/base[i];sum+=prof[i];m++}
  if(m<n*.2)return null;
  const mean=sum/m;
  for(let i=0;i<n;i++)prof[i]=base[i]>50?prof[i]-mean:0;
  // Widen each line a little so a slightly wrong trial pitch still hits it.
  // The coarse search uses a widened profile, the refinement the exact one.
  const wide=prof.slice();
  for(let i=1;i<n-1;i++)wide[i]=Math.max(prof[i-1],prof[i],prof[i+1]);
  const score=(line,P,phase)=>{let s=0,k=0;for(let x=phase;x<n;x+=P){s+=line[Math.round(x)];k++}return k>=6?s/k:-Infinity};
  const scan=(line,lo,hi,dp,dph)=>{
    const out=[];
    for(let P=lo;P<=hi;P+=dp){let best=-Infinity,ph=0;for(let p=0;p<P;p+=dph){const s=score(line,P,p);if(s>best){best=s;ph=p}}out.push([best,P,ph])}
    return out;
  };
  const coarse=scan(wide,10,Math.min(90,n/6),.1,1);
  const top=Math.max(...coarse.map(c=>c[0]));
  if(!(top>.08))return null;
  const [,P0]=coarse.find(c=>c[0]>=top*.9);
  let best=[-Infinity,P0,0];
  for(const c of scan(prof,Math.max(10,P0-.4),P0+.4,.01,.25))if(c[0]>best[0])best=c;
  return {pitch:best[1],phase:best[2],contrast:best[0]};
}
// A flat mountain top can be the same colour as the floor. A building
// straddles a grid intersection, so look for separate dark dots on all four
// arms of its cross. Compare each dot to its two local flanks to allow for
// shadows, and require breaks so a solid cliff edge cannot pass as a line.
// (u,v) is one grid interval, half the width of a building.
function placementGrid({data,width,height},cx,cy,u,v,slack=2){
  const pitch=Math.hypot(u,v);
  if(!(pitch>=8))return false;
  const flank=Math.max(2,Math.round(pitch*.12)),end=Math.floor(pitch*.92);
  const corner=4*Math.max(1,Math.round(pitch*.08)),a=corner*(width+1),b=corner*(width-1);
  const x=u/pitch,y=v/pitch;
  function half(dx,dy,offset){
    const ax=cx-dy*offset,ay=cy+dx*offset;
    const side=4*(Math.round(dx*flank)*width-Math.round(dy*flank));
    let first=0,ink=false;
    for(let t=Math.max(1,Math.round(pitch*.08));t<=end;t++){
      const i=Math.round(ax+t*dx),j=Math.round(ay+t*dy);
      if(i<flank||j<flank||i>=width-flank||j>=height-flank)return false;
      const k=4*(j*width+i);
      const dr=Math.min(data[k-side],data[k+side])-data[k];
      const dg=Math.min(data[k+1-side],data[k+1+side])-data[k+1];
      const db=Math.min(data[k+2-side],data[k+2+side])-data[k+2];
      const low=Math.min(dr,dg,db),high=Math.max(dr,dg,db);
      // Diagonal mountain hatching continues through opposite corners.
      const dot=low>=8&&high<100&&high-low<30&&
        Math.min(data[k-a],data[k+a],data[k-b],data[k+b])>=data[k]+6;
      if(dot&&!ink){
        if(!first)first=t;
        else if(t-first>=pitch*.24)return true;
      }
      ink=dot;
    }
    return false;
  }
  function axis(dx,dy){
    for(let i=0;i<=2*slack;i++){
      const offset=i%2?(i+1)/2:-i/2;
      if(half(dx,dy,offset)&&half(-dx,-dy,-offset))return true;
    }
    return false;
  }
  return axis(x,y)&&axis(-y,x);
}
function readMap(frame){
  const {data,width,height}=frame;
  const ground=groundColour(data,width,height);
  if(!ground)return null;
  const kinds=new Uint8Array(width*height);
  const colDots=new Float64Array(width),colBase=new Float64Array(width),rowDots=new Float64Array(height),rowBase=new Float64Array(height);
  const flat=k=>Math.abs(data[k]-ground[0])<=6&&Math.abs(data[k+1]-ground[1])<=6&&Math.abs(data[k+2]-ground[2])<=6;
  for(let y=0,i=0;y<height;y++)for(let x=0;x<width;x++,i++){
    const k=i*4,r=data[k],g=data[k+1],b=data[k+2],kind=mapPixelKind(r,g,b,ground);
    kinds[i]=kind;
    if(kind===1){colBase[x]++;rowBase[y]++;continue}
    // A grid dot is a darker neutral speck. Check for open ground across the
    // line it belongs to, since dots along a line can be close together.
    if(x<4||x>=width-4||y<4||y>=height-4)continue;
    const dr=ground[0]-r,dg=ground[1]-g,db=ground[2]-b;
    if(Math.min(dr,dg,db)>8&&Math.max(dr,dg,db)<95&&Math.max(dr,dg,db)-Math.min(dr,dg,db)<25){
      if(flat(k-16)&&flat(k+16)){colDots[x]++;colBase[x]++}
      if(flat(k-16*width)&&flat(k+16*width)){rowDots[y]++;rowBase[y]++}
    }
  }
  const fx=gridFit(colDots,colBase),fy=gridFit(rowDots,rowBase);
  if(!fx||!fy||Math.abs(fx.pitch-fy.pitch)>fx.pitch*.04)return null;
  const pitch=(fx.pitch+fy.pitch)/2,gx=fx.phase%pitch,gy=fy.phase%pitch;
  const cols=Math.floor((width-gx)/pitch),rows=Math.floor((height-gy)/pitch);
  if(cols<6||rows<6)return null;
  // Fraction of each pixel kind per grid cell.
  const K=MAP_KINDS.length,counts=new Float64Array(cols*rows*K),area=new Float64Array(cols*rows);
  const colCell=new Int32Array(width).fill(-1),rowCell=new Int32Array(height).fill(-1);
  for(let x=0;x<width;x++){const c=Math.floor((x-gx)/pitch);if(c>=0&&c<cols)colCell[x]=c}
  for(let y=0;y<height;y++){const c=Math.floor((y-gy)/pitch);if(c>=0&&c<rows)rowCell[y]=c}
  for(let y=0;y<height;y++){
    const j=rowCell[y];if(j<0)continue;
    for(let x=0;x<width;x++){
      const i=colCell[x];if(i<0)continue;
      const cell=j*cols+i;counts[cell*K+kinds[y*width+x]]++;area[cell]++;
    }
  }
  const frac=(i,j,kind)=>i<0||j<0||i>=cols||j>=rows?0:counts[(j*cols+i)*K+kind]/area[j*cols+i];
  // 0 ground, 1 water, 2 rock, 3 mixed or covered.
  const terrain=new Uint8Array(cols*rows);
  for(let j=0;j<rows;j++)for(let i=0;i<cols;i++){
    const g=frac(i,j,1),w=frac(i,j,2)+frac(i,j,10);
    terrain[j*cols+i]=g>.55?0:w>.5?1:g+w<.2&&frac(i,j,3)>.5?2:3;
  }
  // The map is the largest run of rows and columns that contain ground or water.
  const span=(n,m,at)=>{
    let best=[0,-1],start=-1;
    for(let a=0;a<=n;a++){
      let open=0;
      if(a<n)for(let b=0;b<m;b++){const t=at(a,b);if(t===0||t===1)open++}
      if(a<n&&open>=Math.max(2,m*.08)){if(start<0)start=a}
      else if(start>=0){if(a-start>best[1]-best[0]+1)best=[start,a-1];start=-1}
    }
    return best;
  };
  const [c0,c1]=span(cols,rows,(i,j)=>terrain[j*cols+i]);
  const [r0,r1]=span(rows,cols,(j,i)=>terrain[j*cols+i]);
  if(c1-c0<5||r1-r0<5)return null;
  // Auras count toward the visible map span, but are neither solid terrain
  // nor confirmed empty ground for placement.
  for(let j=r0;j<=r1;j++)for(let i=c0;i<=c1;i++){
    if(terrain[j*cols+i]===1&&frac(i,j,10)>.25)terrain[j*cols+i]=3;
  }
  // Objects are 2×2 cell blocks around an intersection. Score each kind at
  // every intersection, then keep local maxima at least a footprint apart.
  // Sprites are centred on their intersection, so a true centre has the
  // object along both centre lines. Neighbours such as stacked enemy entries
  // leave a gap where a window straddling two of them would be centred.
  const centre=(i,j,code)=>{
    let hit=0,all=0;
    const X=Math.round(gx+i*pitch),Y=Math.round(gy+j*pitch),R=Math.round(pitch*.9);
    for(let d=-R;d<=R;d++){
      for(const [x,y] of [[X+d,Y],[X,Y+d]]){
        if(x<0||y<0||x>=width||y>=height)continue;
        all++;if(kinds[y*width+x]===code)hit++;
      }
    }
    return all?hit/all:0;
  };
  const rules={ore:[4,1.1],wood:[5,.35],crystal:[6,.35],enemy:[7,.6],modifier:[8,1.2]};
  const objects=[];
  for(const [kind,[code,threshold]] of Object.entries(rules)){
    const found=[];
    for(let j=r0+1;j<=r1;j++)for(let i=c0+1;i<=c1;i++){
      const s=frac(i-1,j-1,code)+frac(i,j-1,code)+frac(i-1,j,code)+frac(i,j,code);
      const panel=frac(i-1,j-1,9)+frac(i,j-1,9)+frac(i-1,j,9)+frac(i,j,9);
      if(s>=threshold&&panel<.25)found.push({kind,c:i,r:j,score:s,rank:s+4*centre(i,j,code)});
    }
    found.sort((a,b)=>b.rank-a.rank);
    const kept=[];
    for(const f of found)if(!kept.some(k=>Math.abs(k.c-f.c)<2&&Math.abs(k.r-f.r)<2))kept.push(f);
    objects.push(...kept);
  }
  objects.sort((a,b)=>a.r-b.r||a.c-b.c);
  // Keep placement evidence separate from terrain. A missing grid rules
  // out construction without inventing a wall for enemy pathfinding.
  const placements=new Uint8Array(cols*rows);
  for(let j=r0+1;j<=r1;j++)for(let i=c0+1;i<=c1;i++){
    const k=j*cols+i;
    if(!terrain[k]&&!terrain[k-1]&&!terrain[k-cols]&&!terrain[k-cols-1])
      placements[k]=placementGrid(frame,gx+i*pitch,gy+j*pitch,pitch,0);
  }
  return {pitch,gx,gy,cols,rows,bounds:{c0,c1,r0,r1},terrain:Array.from(terrain),placements,objects:objects.map(({rank,...o})=>({...o,score:Math.round(o.score*100)/100})),ground};
}
// One board square per building footprint (2×2 cells). On an empty map the
// lattice phase is free, so pick the one that centres the most objects on a
// square. An object off that lattice blocks every square it overlaps.
function mapBoard(map,limit=64,fixed=null,mixed=false){
  if(!map)return null;
  const {cols,rows,terrain,objects,bounds:{c0,c1,r0,r1}}=map;
  const at=(i,j)=>i<c0||j<r0||i>c1||j>r1?3:terrain[j*cols+i];
  let phase=fixed,fit=-1;
  if(!phase)for(const px of [c0,c0+1])for(const py of [r0,r0+1]){
    const n=objects.filter(o=>(o.c-px)%2===1&&(o.r-py)%2===1).length;
    if(n>fit){fit=n;phase=[px,py]}
  }
  const fine=mixed||objects.some(o=>(o.c-phase[0]-1)%2!==0||(o.r-phase[1]-1)%2!==0);
  if(fine)phase=[c0,r0];
  const pitchCells=fine?1:2,gridStep=fine?2:1;
  const [px,py]=phase;
  const count=span=>Math.min(limit*gridStep,1+Math.floor((span-2)/pitchCells));
  const width=count(c1+1-px),height=count(r1+1-py);
  if(width<2||height<2)return null;
  const name=(x,y)=>square(x,y);
  const grid=[],blocked={},markers={},modifiers=[];
  const reasons=['','Water','Mountain or rock','Partly blocked'];
  for(let y=0;y<height;y++){
    const row=[];
    for(let x=0;x<width;x++){
      const i=px+pitchCells*x,j=py+pitchCells*y,cells=[at(i,j),at(i+1,j),at(i,j+1),at(i+1,j+1)];
      const worst=cells.includes(1)&&cells.filter(t=>t===1).length>=2?1:cells.includes(2)&&cells.filter(t=>t===2).length>=2?2:cells.some(t=>t)?3:0;
      const reason=reasons[worst]||(map.placements&&!map.placements[(j+1)*cols+i+1]?'No placement grid':'');
      row.push(reason?'#':'.');
      if(reason)blocked[name(x,y)]=reason;
    }
    grid.push(row);
  }
  for(const o of objects){
    // The object covers cells o.c-1..o.c and o.r-1..o.r.
    const cx=(o.c-1-px)/pitchCells,cy=(o.r-1-py)/pitchCells;
    const covered=(center,size)=>(fine?[center,center-1,center+1]:[center]).filter(n=>n>=0&&n<size);
    const xs=covered(cx,width),ys=covered(cy,height);
    if(!xs.length||!ys.length)continue;
    // A modifier marks a buildable square. Its sprite covers the ground.
    if(o.kind==='modifier'){
      if(xs[0]!==cx||ys[0]!==cy)continue;
      const key=name(xs[0],ys[0]);
      modifiers.push(key);grid[ys[0]][xs[0]]='.';delete blocked[key];
      continue;
    }
    xs.forEach(x=>ys.forEach(y=>{
      const key=name(x,y);
      grid[y][x]='#';
      if(x===cx&&y===cy){markers[key]=o.kind;delete blocked[key]}
      else if(!markers[key])blocked[key]='Partly covered by '+(o.kind==='enemy'?'an enemy entry':o.kind);
    }));
  }
  const step=pitchCells*map.pitch;
  const pose={ox:map.gx+(px+1)*map.pitch,oy:map.gy+(py+1)*map.pitch,u:step,v:0,gridStep};
  return {grid,blocked,markers,modifiers,pose,phase};
}
// Put scanned buildings onto the full map board by pixel position. Buildings
// sit on grid intersections like nodes. Labelled buildings must all line up,
// or the group stays on its own. Initials guessed without a label are dropped
// where the map shows water, mountains or an object, since nothing is built there.
function mapMerge(map,layout,limit=64){
  if(!map||!layout?.pose)return null;
  const {pose,grid}=layout,P=map.pitch,guessed=!layout.found,{c0,r0}=map.bounds;
  const footprint=Math.hypot(pose.u,pose.v)*(pose.gridStep||1);
  if(Math.abs(footprint/(2*P)-1)>.2)return null;
  const pieces=[];
  grid.forEach((row,y)=>row.forEach((v,x)=>{
    if(!/^[A-Z]/.test(v))return;
    const px=pose.ox+x*pose.u-y*pose.v,py=pose.oy+x*pose.v+y*pose.u;
    pieces.push({v,x,y,fx:(px-map.gx)/P,fy:(py-map.gy)/P});
  }));
  // In a guessed layout, words read from labels are still real buildings, so
  // they snap to the nearest square. Single guessed initials must line up.
  const near=p=>Math.abs(p.fx-Math.round(p.fx))<.35&&Math.abs(p.fy-Math.round(p.fy))<.35;
  const aligned=pieces.filter(p=>near(p)||guessed&&p.v.length>1);
  if(!aligned.length||!guessed&&aligned.length<pieces.length)return null;
  // A square centred on intersection c covers cells c-1 and c. Vote the parity.
  const votes=new Map();
  for(const p of aligned.some(near)?aligned.filter(near):aligned){
    const key=(((Math.round(p.fx)-1-c0)%2)+2)%2+','+(((Math.round(p.fy)-1-r0)%2)+2)%2;
    votes.set(key,(votes.get(key)||0)+1);
  }
  const [top]=[...votes.entries()].sort((a,b)=>b[1]-a[1]);
  const [ax,ay]=top[0].split(',').map(Number),phase=[c0+ax,r0+ay];
  const board=mapBoard(map,limit,phase,votes.size>1);
  if(!board)return null;
  const moved={},w=board.grid[0].length,h=board.grid.length;
  for(const p of aligned){
    // Snap a word to the nearest intersection on the chosen parity.
    const snap=(f,lo)=>{let c=Math.round(f);if((c-1-lo)%2&&!near(p))c+=f>c?1:-1;return c-1-lo};
    const fine=board.pose.gridStep===2;
    const X=fine?Math.round(p.fx)-1-board.phase[0]:snap(p.fx,phase[0])/2;
    const Y=fine?Math.round(p.fy)-1-board.phase[1]:snap(p.fy,phase[1])/2;
    const fits=Number.isInteger(X)&&Number.isInteger(Y)&&X>=0&&Y>=0&&X<w&&Y<h;
    if(!fits){if(guessed)continue;return null}
    const key=square(X,Y);
    if(guessed&&(board.markers[key]||/^(Water|Mountain|Partly covered|No placement grid)/.test(board.blocked[key])))continue;
    if(fine&&aligned.some(q=>q!==p&&moved[square(q.x,q.y)]&&Math.abs(Math.round(q.fx)-Math.round(p.fx))<2&&Math.abs(Math.round(q.fy)-Math.round(p.fy))<2)){
      if(guessed)continue;
      return null;
    }
    board.grid[Y][X]=p.v;delete board.blocked[key];delete board.markers[key];
    moved[square(p.x,p.y)]=key;
  }
  return {...board,moved};
}
// Check a building group that stays on its own lattice against the map.
// Guessed single initials on water, mountains or an object are removed, open
// squares over water or mountains are blocked, and nodes and entries become
// markers. Typed or labelled buildings are never changed. Returns the markers
// and blocked reasons, and edits grid, uncertain and candidates in place.
function mapAnnotate(map,layout){
  const out={markers:{},blocked:{}};
  if(!map||!layout?.pose)return out;
  const {pose,grid}=layout,P=map.pitch,d=pose.u*pose.u+pose.v*pose.v;
  if(!d)return out;
  const terrainAt=(px,py)=>{
    const i=Math.floor((px-map.gx)/P),j=Math.floor((py-map.gy)/P);
    return i<0||j<0||i>=map.cols||j>=map.rows?3:map.terrain[j*map.cols+i];
  };
  const objectAt={};
  for(const o of map.objects){
    if(o.kind==='modifier')continue;
    const px=map.gx+o.c*P-pose.ox,py=map.gy+o.r*P-pose.oy;
    const X=Math.round((px*pose.u+py*pose.v)/d),Y=Math.round((py*pose.u-px*pose.v)/d);
    if(grid[Y]?.[X]!==undefined)objectAt[square(X,Y)]=o.kind;
  }
  grid.forEach((row,y)=>row.forEach((v,x)=>{
    const key=square(x,y),px=pose.ox+x*pose.u-y*pose.v,py=pose.oy+x*pose.v+y*pose.u,h=Math.hypot(pose.u,pose.v)*.3;
    const samples=[[0,0],[-h,-h],[h,-h],[-h,h],[h,h]].map(([a,b])=>terrainAt(px+a,py+b));
    // A footprint that reaches onto a lake or cliff cannot hold a building.
    const water=samples.filter(t=>t===1).length,rock=samples.filter(t=>t===2).length;
    let bad=water+rock<2?null:water>=rock?'Water':'Mountain or rock';
    if(!bad&&v==='.'&&map.placements){
      const i=(px-map.gx)/P,j=(py-map.gy)/P,c=Math.round(i),r=Math.round(j);
      if(Math.hypot(i-c,j-r)>.35||c<=0||r<=0||c>=map.cols||r>=map.rows||!map.placements[r*map.cols+c])
        bad='No placement grid';
    }
    const guessed=/^[A-Z]$/.test(v)&&layout.uncertain&&key in layout.uncertain;
    if(guessed&&(bad||objectAt[key])){
      row[x]='#';delete layout.uncertain[key];if(layout.candidates)delete layout.candidates[key];
    }else if(v==='.'&&bad)row[x]='#';
    if(row[x]!=='#')return;
    if(objectAt[key])out.markers[key]=objectAt[key];
    else if(bad)out.blocked[key]=bad;
  }));
  return out;
}
