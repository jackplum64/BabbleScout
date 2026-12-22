// Wave-boundary calibration log, kept in this browser only. Applying a turn
// stores the planner's prediction for the wave; the next wave read from the
// HUD completes it with what happened. tools/calibrate.cjs summarizes an
// exported log: forecast bias for losses and stock, and which plan tab the
// player chose when not the top one.
const telemetryKey='babbleTelemetry',telemetryLimit=1000;
let pendingPrediction=null;
function telemetryLines(){
  try{return (localStorage.getItem(telemetryKey)||'').split('\n').filter(Boolean)}catch{return []}
}
function appendTelemetry(record){
  try{
    const lines=telemetryLines();
    lines.push(JSON.stringify(record));
    localStorage.setItem(telemetryKey,lines.slice(-telemetryLimit).join('\n'));
  }catch{}
}
const buildingSquares=grid=>{
  const out=[];
  grid.forEach((row,y)=>row.forEach((v,x)=>{if(isPiece(v))out.push(square(x,y))}));
  return out;
};
// The applied board stays in memory until a stable live read. Persist only
// the prediction, results and reasons for accepting or excluding a sample.
let runLog;
function resetWaveFeedback(){
  pendingPrediction=null;
  runLog={id:Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,8),lastWave:0,errors:[]};
}
resetWaveFeedback();
function lossMargin(wave,faction){
  // Require repeated underestimates. No credit for forecasting excess
  // deaths. Only this faction and the most recent four waves count.
  const recent=runLog.errors.filter(e=>e.faction===faction&&e.wave<wave&&e.wave>=wave-4);
  const misses=recent.filter(e=>e.error>0);
  return misses.length<2?0:Math.min(.15,.05*misses.reduce((n,e)=>n+Math.min(2,e.error),0));
}
function confirmedHud(session,hud,previous){
  session.confirmedWave=hud.wave&&hud.wave===previous?.wave?+hud.wave:0;
  const wave=session.confirmedWave;
  if(!wave)return;
  if(runLog.lastWave>wave)resetWaveFeedback();
  runLog.lastWave=wave;
}
// plan: the applied plan. index: its tab. full: every step was applied.
function predictWave(plan,{wave,index=0,full=true,grid,stock={},tabs=[],faction='standard',uncertain=false,
  adaptive=false,margin=0,trained=false}){
  const first=plan.combat?.first;
  pendingPrediction={run:runLog.id,time:Date.now(),wave:+wave||1,full,chosen:index,
    faction,adaptive,margin,trained,uncertain,assumed:!!plan.combat?.assumed,purchase:plan.purchase?.kind,
    followedPlan:index===0&&full,profile:plan.profile||'',fallback:!!plan.fallback,
    tabs,score:+plan.score.toFixed(3),predictedLost:first?first.lost:null,predictedKills:first?first.kills:null,predictedCount:first?first.count:null,
    predictedStock:Object.fromEntries((plan.field?.balance||[]).map(b=>[b.kind,+(b.projected??0).toFixed(1)])),
    stockBefore:{...stock},buildings:buildingSquares(grid),grid:grid.map(row=>row.slice()),terms:plan.field?.terms||null,equity:plan.equity||0};
}
function observeWave(wave,grid,stock={},excluded=''){
  const p=pendingPrediction;
  if(!p||!(+wave>p.wave))return null;
  const standing=new Set(buildingSquares(grid));
  const {buildings,grid:before,...prediction}=p;
  const reason=!p.full?'partial':+wave!==p.wave+1?'skipped':p.uncertain?'uncertain':excluded;
  const record={...prediction,observedWave:+wave,actualDeaths:buildings.filter(s=>!standing.has(s)).length,
    actualStock:{...stock},excluded:reason||undefined};
  pendingPrediction=null;
  if(!reason&&p.confirmed&&!p.assumed&&Number.isFinite(p.predictedLost)){
    runLog.errors=runLog.errors.filter(e=>e.wave!==p.wave);
    runLog.errors.push({wave:p.wave,faction:p.faction,error:record.actualDeaths-p.predictedLost});
    runLog.errors=runLog.errors.slice(-4);
  }
  appendTelemetry(record);
  return record;
}
// Inspect a voted board, never the previous board on the first HUD tick.
// Correct for a shifted capture and require every remaining building to
// match by name. A new building could be a move or a different plan.
function observeLiveBoard(session,layout,offsetFor){
  const p=pendingPrediction,wave=session.confirmedWave;
  if(!p||!wave||wave<p.wave||!layout?.grid||session.pending)return;
  const grid=layout.grid,offset=offsetFor(p.grid,grid);
  const shifted=(x,y)=>grid[y+offset.dy]?.[x+offset.dx];
  let reason=!offset?'unaligned':Object.keys(layout.uncertain||{}).length?'uncertain':'';
  let aligned=grid;
  if(!reason){
    aligned=p.grid.map((row,y)=>row.map((name,x)=>{
      const current=shifted(x,y);
      if(isPiece(name)&&(current===undefined||current==='#'))reason='obscured';
      return current||'.';
    }));
    grid.forEach((row,y)=>row.forEach((v,x)=>{
      if(isPiece(v)&&p.grid[y-offset.dy]?.[x-offset.dx]!==v)reason='changed';
    }));
  }
  if(wave===p.wave){
    if(!reason&&buildingSquares(grid).length===p.buildings.length)p.confirmed=true;
    return;
  }
  const stock=Object.fromEntries(['wood','ore','crystal'].map(k=>[k,session.hudRead?.['stock'+k]??null]));
  return observeWave(wave,aligned,stock,reason||(!p.confirmed?'unverified':''));
}
function exportTelemetry(){
  const text=telemetryLines().join('\n')+'\n';
  const url=URL.createObjectURL(new Blob([text],{type:'application/x-ndjson'}));
  const link=document.createElement('a');link.href=url;link.download='babble-telemetry.jsonl';link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
