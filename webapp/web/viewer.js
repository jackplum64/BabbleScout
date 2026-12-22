// Full-screen view for the planner's images. A corner button switches the
// container itself to a fixed overlay, so clicks, hover and overlay toggles
// keep working. A re-rendered container with the same name reopens.
const viewer=(()=>{
  const icon=d=>'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+d+'"/></svg>';
  const EXPAND=icon('M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5'),CLOSE=icon('M6 6l12 12M18 6 6 18');
  let open=null,openName='';
  const buttonOf=box=>box?.querySelector(':scope>.expand');
  function label(button,expanded){
    const text=expanded?'Close full screen':button.dataset.label;
    button.innerHTML=expanded?CLOSE:EXPAND;
    button.title=text;button.setAttribute('aria-label',text);button.setAttribute('aria-expanded',String(expanded));
  }
  function close(refocus=true){
    if(!open)return;
    const box=open,button=buttonOf(box);
    box.classList.remove('fullview');document.body.classList.remove('viewing');
    open=null;openName='';
    if(button){label(button,false);if(refocus)button.focus({preventScroll:true})}
  }
  function show(box,name){
    close(false);
    open=box;openName=name;
    box.classList.add('fullview');document.body.classList.add('viewing');
    const button=buttonOf(box);label(button,true);button.focus({preventScroll:true});
  }
  function attach(box,name){
    if(!box)return;
    // A container replaced while open (for example a new plan) reopens.
    const reopen=open&&!open.isConnected&&openName===name;
    if(open&&!open.isConnected){document.body.classList.remove('viewing');open=null}
    if(!buttonOf(box)){
      box.classList.add('expandable');
      const button=document.createElement('button');
      button.type='button';button.className='expand';button.dataset.label='Show '+name+' full screen';
      label(button,false);
      button.onclick=e=>{e.stopPropagation();open===box?close():show(box,name)};
      box.append(button);
    }
    if(reopen)show(box,name);
  }
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&open&&!document.querySelector('dialog[open]')){e.preventDefault();close()}
  });
  return {attach,close,get open(){return open}};
})();
