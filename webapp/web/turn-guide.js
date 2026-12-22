const placementGuide=(()=>{
  const canvas=document.createElement('canvas');
  canvas.width=840;canvas.height=550;
  const ctx=canvas.getContext('2d');
  let selected=0,columns=13,video=null,track=null;
  function clear(){
    ctx.fillStyle='#19352e';ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.fillStyle='white';ctx.font='bold 30px system-ui';
    ctx.textAlign='center';ctx.fillText('Waiting for a placement',420,274);
    track?.requestFrame?.();
  }
  function draw(plan,index){
    selected=index;
    const step=plan.steps[index],width=board[0].length,height=board.length;
    const x=step.id%width,y=Math.floor(step.id/width);
    const whole=!columns;
    const count=whole?width:Math.min(columns,width);
    const rows=whole?height:Math.min(height,Math.max(5,Math.round(columns*.58)));
    const left=Math.min(width-count,Math.max(0,x-Math.floor(count/2)));
    const top=Math.min(height-rows,Math.max(0,y-Math.floor(rows/2)));
    const unit=Math.min(784/count,436/rows),ox=48+(784-count*unit)/2,oy=94+(436-rows*unit)/2;
    const cx=i=>ox+(i-left+.5)*unit,cy=j=>oy+(j-top+.5)*unit;
    ctx.fillStyle='#19352e';ctx.fillRect(0,0,840,550);
    ctx.fillStyle='white';ctx.font='bold 32px system-ui';ctx.textAlign='left';
    const title=(index+1)+' / '+plan.steps.length+'   '+step.word+'   '+(step.host?'on '+step.host+' at ':'at ')+step.loc+(step.inventory?'   · Inventory':'');
    ctx.fillText(title,20,42,800);canvas.setAttribute('aria-label',title);
    ctx.save();ctx.beginPath();ctx.rect(ox,oy,count*unit,rows*unit);ctx.clip();
    if(scene?.pose){
      const {u,v}=scene.pose,scale=unit/(u*u+v*v);
      ctx.save();ctx.translate(cx(0),cy(0));
      ctx.transform(scale*u,-scale*v,scale*v,scale*u,0,0);
      ctx.translate(-scene.pose.ox,-scene.pose.oy);ctx.drawImage(original,0,0);ctx.restore();
    }else{
      for(let j=top;j<top+rows;j++)for(let i=left;i<left+count;i++){
        const token=board[j][i],pin=markers[square(i,j)];
        ctx.fillStyle=token==='#'?'#657076':isPiece(token)?'#62937a':'#d7e6cb';
        ctx.fillRect(cx(i)-unit/2,cy(j)-unit/2,unit,unit);
        if(pin||isPiece(token)){
          ctx.textAlign='center';ctx.fillStyle='#092921';ctx.font='bold '+Math.round(unit*.4)+'px system-ui';
          ctx.fillText(pin?markerSymbols[pin]:token[0],cx(i),cy(j)+unit*.16);
        }
      }
    }
    const stride=boardGridStep;
    plan.steps.forEach((other,n)=>{
      if(n!==index&&other.id===step.id)return;
      const tx=cx(other.id%width),ty=cy(Math.floor(other.id/width));
      const side=unit*stride*.91,active=n===index;
      if(whole&&active){ctx.beginPath();ctx.arc(tx,ty,26,0,2*Math.PI);ctx.strokeStyle='#ffdc39';ctx.lineWidth=6;ctx.stroke()}
      ctx.strokeStyle='#172721';ctx.lineWidth=active?9:5;ctx.strokeRect(tx-side/2,ty-side/2,side,side);
      ctx.strokeStyle=active?'#ffdc39':'#fff';ctx.lineWidth=active?5:2;ctx.strokeRect(tx-side/2,ty-side/2,side,side);
      ctx.beginPath();ctx.arc(tx,ty,active?16:11,0,2*Math.PI);
      ctx.fillStyle=active?'#ffdc39':'white';ctx.fill();
      ctx.fillStyle='#172721';ctx.textAlign='center';ctx.font='bold '+(active?21:15)+'px system-ui';
      ctx.fillText(n+1,tx,ty+(active?7:5));
    });
    ctx.restore();
    ctx.font='bold 20px system-ui';ctx.textAlign='center';
    for(let i=left;i<left+count;i++){
      if(whole&&i!==x&&i%Math.ceil(30/unit)!==0)continue;
      ctx.fillStyle=i===x?'#ffdc39':'#fff';ctx.fillText(column(i),cx(i),oy-8,whole?40:unit-2);
    }
    for(let j=top;j<top+rows;j++){
      if(whole&&j!==y&&j%Math.ceil(26/unit)!==0)continue;
      ctx.fillStyle=j===y?'#ffdc39':'#fff';ctx.fillText(j+1,ox-22,cy(j)+6);
    }
    for(const button of $('guideSteps').children)button.setAttribute('aria-pressed',String(+button.value===index));
    track?.requestFrame?.();
  }
  function release(){
    video?.srcObject?.getTracks().forEach(t=>t.stop());
    if(video){video.srcObject=null;video=null}
    track=null;
    if($('guideFloat'))$('guideFloat').textContent='Float over game';
  }
  async function toggleFloat(){
    const button=$('guideFloat');
    try{
      if(video&&document.pictureInPictureElement===video){await document.exitPictureInPicture();return}
      if(video)return;
      video=document.createElement('video');video.muted=true;video.playsInline=true;
      video.srcObject=canvas.captureStream(8);track=video.srcObject.getVideoTracks()[0];
      video.addEventListener('leavepictureinpicture',release,{once:true});
      ctx.drawImage(canvas,0,0);track.requestFrame?.();
      await video.play();await video.requestPictureInPicture();
      if($('guideFloat'))$('guideFloat').textContent='Close floating guide';
    }catch{
      release();button.textContent='Floating view unavailable';
    }
  }
  function mount(plan,index){
    $('guidePicture').append(canvas);
    const root=$('guideSteps');
    for(const [number,step] of plan.steps.entries()){
      const button=document.createElement('button');
      button.type='button';button.value=number;button.textContent=(number+1)+' · '+step.loc;
      button.title=step.word+' at '+step.loc+(step.inventory?' · Inventory':'');button.onclick=()=>draw(plan,number);root.append(button);
    }
    $('guideZoom').value=columns;
    $('guideZoom').onchange=e=>{columns=Number(e.target.value);draw(plan,selected)};
    const button=$('guideFloat');
    button.hidden=!(document.pictureInPictureEnabled&&canvas.captureStream);
    button.textContent=video?'Close floating guide':'Float over game';button.onclick=toggleFloat;
    draw(plan,index);
  }
  return {mount,draw,clear};
})();
