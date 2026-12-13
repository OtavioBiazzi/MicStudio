// "Olha aqui" na tela de verdade de quem transmite: uma camada transparente, por cima de tudo, que nao pega clique
// nem foco. Mostra a marquinha por ~2,5 s e some. Vale para tela inteira (a camada cobre o monitor) e para janela
// (a camada cobre so a janela: o backend diz onde ela esta). show() devolve { ok, reason } para avisar quem apontou.

const OVERLAY_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;font-family:"Segoe UI",sans-serif}
.p{position:absolute;width:0;height:0}
.p i{position:absolute;left:-30px;top:-30px;width:60px;height:60px;border-radius:50%;border:4px solid var(--c);box-shadow:0 0 18px var(--c);animation:r 1.1s ease-out 2 both}
.p i+i{animation-delay:.25s}
.p:after{content:"";position:absolute;left:-7px;top:-7px;width:14px;height:14px;border-radius:50%;background:var(--c);box-shadow:0 0 0 3px #fff,0 0 14px var(--c);animation:f 2.6s ease forwards}
.p em{position:absolute;left:16px;top:14px;padding:4px 10px;border-radius:8px;background:var(--c);color:#fff;font:800 14px "Segoe UI",sans-serif;font-style:normal;white-space:nowrap;box-shadow:0 4px 14px rgba(0,0,0,.5);animation:f 2.6s ease forwards}
.a{position:absolute;box-sizing:border-box;border:4px solid var(--c);border-radius:8px;background:color-mix(in srgb,var(--c) 14%,transparent);box-shadow:0 0 22px var(--c),inset 0 0 12px var(--c);animation:a 4.5s ease forwards}
.a em{position:absolute;left:-4px;top:-32px;padding:4px 10px;border-radius:8px;background:var(--c);color:#fff;font:800 14px "Segoe UI",sans-serif;font-style:normal;white-space:nowrap;box-shadow:0 4px 14px rgba(0,0,0,.5)}
@keyframes a{0%{opacity:0;transform:scale(1.05)}8%,85%{opacity:1;transform:none}100%{opacity:0}}
svg{position:absolute;left:0;top:0;width:100%;height:100%;overflow:visible}
polyline{fill:none;stroke-width:5px;stroke-linecap:round;stroke-linejoin:round;vector-effect:non-scaling-stroke;filter:drop-shadow(0 0 2px rgba(0,0,0,.8))}
.t{position:absolute;transform:translate(-50%,-50%);padding:4px 10px;border-radius:8px;background:rgba(10,10,16,.72);border:2px solid var(--c);color:#fff;font:800 2.2vh "Segoe UI",sans-serif;white-space:pre-wrap;max-width:40%;text-align:center;box-shadow:0 4px 14px rgba(0,0,0,.5)}
.im{position:absolute;transform:translate(-50%,-50%);object-fit:fill;border-radius:6px;box-shadow:0 0 0 3px var(--c),0 6px 20px rgba(0,0,0,.6)}
.fade{transition:opacity .6s;opacity:0}
.st{position:absolute;transform:translate(-50%,-50%);font-size:6vh;line-height:1;filter:drop-shadow(0 4px 10px rgba(0,0,0,.6));animation:pop .25s ease-out}
.lz{position:absolute;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;background:#ff2d2d;box-shadow:0 0 0 3px rgba(255,255,255,.85),0 0 18px 6px #ff2d2d;transition:left .05s linear,top .05s linear}
.ah{position:absolute;width:0;height:0;border-left:22px solid var(--c);border-top:13px solid transparent;border-bottom:13px solid transparent;margin:-13px 0 0 -18px;transform-origin:18px 13px;filter:drop-shadow(0 0 2px rgba(0,0,0,.8))}
.fxw{position:absolute;inset:0;overflow:hidden;pointer-events:none;--c:#7c5cff}
.fxw img{position:absolute;width:var(--w);height:var(--h);object-fit:fill;border-radius:6px}
.fxw.fade{transition:opacity .6s;opacity:0}
.fx-cover img{inset:0;width:100%;height:100%;object-fit:fill;border-radius:0;animation:fxin .35s ease-out}
.fx-spin img,.fx-shake img,.fx-pulse img{left:calc(var(--x) - var(--w) / 2);top:calc(var(--y) - var(--h) / 2)}
.fx-spin img{animation:fxspin 1.2s linear infinite}
.fx-shake img{animation:fxshake .14s linear infinite}
.fx-pulse img{animation:fxpulse .55s ease-in-out infinite alternate}
.fx-bounce img{animation:fxbx 3.1s linear infinite alternate,fxby 2.3s linear infinite alternate,fxhue 4.6s steps(4) infinite}
.fx-blink img{animation:fxblink 2.4s step-end infinite}
.fx-tile{display:grid;grid-template-columns:repeat(4,1fr);grid-template-rows:repeat(4,1fr)}
.fx-tile img{position:static;width:100%;height:100%;object-fit:cover;border-radius:0;animation:fxin .3s ease-out backwards;animation-delay:calc(var(--i) * 70ms)}
.fx-split>div{position:absolute;inset:0;display:grid;opacity:0;animation:fxstage 4s step-end infinite}
.fx-split>div img{position:static;width:100%;height:100%;object-fit:cover;border-radius:0}
.fx-split>div:nth-child(2){animation-delay:1s}.fx-split>div:nth-child(3){animation-delay:2s}.fx-split>div:nth-child(4){animation-delay:3s}
.fx-rain img{top:-30%;left:var(--l);width:calc(var(--w) / 2);height:calc(var(--h) / 2);animation:fxfall var(--s) linear infinite;animation-delay:var(--d)}
@keyframes fxin{from{transform:scale(.2);opacity:0}to{transform:none;opacity:1}}
@keyframes fxspin{to{transform:rotate(360deg)}}
@keyframes fxshake{0%{transform:translate(0,0) rotate(0)}25%{transform:translate(-6px,4px) rotate(-3deg)}50%{transform:translate(5px,-5px) rotate(2deg)}75%{transform:translate(-4px,-3px) rotate(3deg)}}
@keyframes fxpulse{from{transform:scale(.75)}to{transform:scale(1.25)}}
@keyframes fxbx{from{left:0}to{left:calc(100% - var(--w))}}
@keyframes fxby{from{top:0}to{top:calc(100% - var(--h))}}
@keyframes fxhue{to{filter:hue-rotate(360deg)}}
@keyframes fxblink{0%{left:4%;top:6%;opacity:1}12%{left:4%;top:6%;opacity:0}25%{left:calc(96% - var(--w));top:55%;opacity:1}37%{left:calc(96% - var(--w));top:55%;opacity:0}50%{left:38%;top:calc(94% - var(--h));opacity:1}62%{left:38%;top:calc(94% - var(--h));opacity:0}75%{left:66%;top:4%;opacity:1}87%{left:66%;top:4%;opacity:0}}
@keyframes fxstage{0%{opacity:1}25%{opacity:0}}
@keyframes fxfall{from{top:-30%;transform:rotate(0)}to{top:110%;transform:rotate(540deg)}}
.tr{position:absolute;inset:0;overflow:hidden;pointer-events:none}
.tr.fade,.tr-snd.fade{transition:opacity .6s;opacity:0}
.tr-disco{position:absolute;inset:-60%;background:conic-gradient(from 0deg,rgba(255,0,128,.16),rgba(0,200,255,.16),rgba(255,230,0,.16),rgba(120,0,255,.16),rgba(255,0,128,.16));animation:trspin 3.5s linear infinite}
.tr-ball{position:absolute;left:50%;top:-1vh;font-size:11vh;transform-origin:50% -10vh;animation:trswing 1.2s ease-in-out infinite alternate;filter:drop-shadow(0 0 20px #fff)}
.tr-dancer{position:absolute;bottom:3vh;left:var(--l);font-size:13vh;line-height:1;animation:trbop .48s ease-in-out infinite alternate;animation-delay:var(--d);filter:drop-shadow(0 6px 12px rgba(0,0,0,.6))}
.tr-conf{position:absolute;top:-4%;left:var(--l);width:1vh;height:1.7vh;background:var(--c);animation:trfall var(--s) linear infinite;animation-delay:var(--d)}
.tr-walker{position:absolute;left:-15%;top:var(--t);font-size:var(--z);line-height:1;animation:trwalk var(--s) linear infinite,trhop .3s ease-in-out infinite alternate;animation-delay:var(--d),0s}
.tr-flash{position:absolute;inset:0;background:#fff;animation:trflash .45s ease-out forwards}
.tr-crack{position:absolute;inset:0;width:100%;height:100%;overflow:visible;animation:trin .12s ease-out}
.tr-crack polyline,.tr-crack ellipse{fill:none;stroke:rgba(255,255,255,.92);stroke-width:2px;vector-effect:non-scaling-stroke;filter:drop-shadow(0 0 1.5px rgba(0,0,0,.9))}
.tr-spider{position:absolute;top:0;left:var(--l);transform-origin:top center;animation:trswing 1.6s ease-in-out infinite alternate}
.tr-spider i{display:block;position:relative;width:2px;background:rgba(240,240,240,.85);height:0;animation:trthread 2.4s ease-out forwards}
.tr-spider b{position:absolute;bottom:-5vh;left:-4vh;font-size:9vh;line-height:1;animation:trwiggle .25s linear infinite}
.tr-fly{position:absolute;font-size:5vh;transition:left .65s cubic-bezier(.3,1.6,.6,1),top .65s cubic-bezier(.3,1.6,.6,1),transform .3s;filter:drop-shadow(0 2px 3px rgba(0,0,0,.6))}
.tr-drop{position:absolute;top:-10%;left:var(--l);font-size:var(--z);animation:trfall var(--s) linear infinite;animation-delay:var(--d)}
.tr-dark{position:absolute;inset:0;background:radial-gradient(circle,rgba(0,0,0,.2),rgba(0,0,0,.85));animation:trin .2s ease-out}
.tr-boo{position:absolute;left:50%;top:50%;font-size:40vh;line-height:1;transform:translate(-50%,-50%);animation:trboo .35s cubic-bezier(.2,1.8,.5,1) both,trwiggle .12s linear .35s infinite}
.tr-bomb,.tr-count{position:absolute;left:var(--x);top:var(--y);transform:translate(-50%,-50%);line-height:1}
.tr-bomb{font-size:14vh;animation:trwiggle .2s linear infinite}
.tr-bomb.boom{font-size:45vh;animation:trboo .3s ease-out both}
.tr-count{margin-top:-14vh;font:900 9vh "Segoe UI",sans-serif;color:#fff;text-shadow:0 0 18px #f00,0 4px 0 #900;animation:trpulse .5s ease-in-out infinite alternate}
.tr-marquee{position:absolute;left:0;right:0;top:var(--y);transform:translateY(-50%);overflow:hidden;white-space:nowrap;background:linear-gradient(90deg,rgba(255,0,128,.85),rgba(124,92,255,.85),rgba(0,200,255,.85));padding:1.2vh 0;box-shadow:0 0 30px rgba(255,0,128,.6)}
.tr-marquee span{display:inline-block;padding-left:100%;font:900 7vh "Segoe UI",sans-serif;color:#fff;text-shadow:0 4px 0 rgba(0,0,0,.4);animation:trmarq 7s linear infinite}
.tr-err{position:absolute;left:var(--x);top:var(--y);width:34vh;background:#f0f0f0;color:#111;border:1px solid #777;box-shadow:0 10px 30px rgba(0,0,0,.5);font:13px "Segoe UI",sans-serif;animation:trin .15s ease-out}
.tr-err b{display:block;padding:6px 10px;background:linear-gradient(90deg,#1f5fbf,#3a8ee6);color:#fff;font-weight:700}
.tr-err p{margin:14px 14px 10px}
.tr-err u{display:block;width:70px;margin:0 14px 12px auto;padding:3px 0;text-align:center;text-decoration:none;border:1px solid #888;background:#e1e1e1}
.tr-matrix{position:absolute;inset:0;background:rgba(0,10,0,.55)}
.tr-matrix span{position:absolute;top:-100%;left:var(--l);white-space:pre;font:700 2.2vh/1.05 Consolas,monospace;color:#3dff6e;text-shadow:0 0 8px #0f0;animation:trmat var(--s) linear infinite;animation-delay:var(--d)}
.tr-term{position:absolute;left:6%;top:12%;width:52%;padding:2vh 2.4vh;background:rgba(0,0,0,.82);border:1px solid #2bff5e;box-shadow:0 0 30px rgba(0,255,80,.35);font:700 2.1vh/1.6 Consolas,monospace;color:#3dff6e;text-shadow:0 0 6px #0f0}
.tr-hacked{position:absolute;left:50%;top:62%;transform:translate(-50%,-50%);font:900 9vh "Segoe UI",sans-serif;color:#ff2d2d;text-shadow:0 0 24px #f00;animation:trslow 1s ease-in-out infinite alternate}
.tr-skull{position:absolute;left:var(--x);top:var(--y);font-size:8vh;animation:trskull 1.6s ease-in-out forwards}
@keyframes trmat{to{top:100%}}
@keyframes trslow{from{opacity:.55}to{opacity:1}}
@keyframes trskull{0%{opacity:0;transform:scale(.5)}25%,70%{opacity:1;transform:scale(1)}100%{opacity:0}}
.tr-snd{position:absolute;right:2vh;bottom:2vh;padding:6px 12px;border-radius:999px;background:rgba(10,10,16,.8);color:#fff;font:800 14px "Segoe UI",sans-serif;box-shadow:0 0 0 2px var(--c,#7c5cff)}
.fx-dance img{left:calc(var(--x) - var(--w) / 2);top:calc(var(--y) - var(--h) / 2);animation:fxdance .42s ease-in-out infinite alternate;transform-origin:50% 100%}
@keyframes fxdance{0%{transform:translateY(0) rotate(-12deg) scale(1,1)}50%{transform:translateY(-12%) rotate(0) scale(.95,1.08)}100%{transform:translateY(0) rotate(12deg) scale(1.05,.95)}}
@keyframes trspin{to{transform:rotate(360deg)}}
@keyframes trswing{from{transform:rotate(-12deg)}to{transform:rotate(12deg)}}
@keyframes trbop{from{transform:translateY(0) rotate(-14deg)}to{transform:translateY(-5vh) rotate(14deg)}}
@keyframes trfall{from{top:-10%;transform:rotate(0)}to{top:110%;transform:rotate(720deg)}}
@keyframes trwalk{to{left:112%}}
@keyframes trhop{from{transform:scaleX(-1) translateY(0)}to{transform:scaleX(-1) translateY(-1.6vh) rotate(-8deg)}}
@keyframes trflash{from{opacity:.85}to{opacity:0}}
@keyframes trin{from{opacity:0;transform:scale(1.04)}}
@keyframes trthread{to{height:42vh}}
@keyframes trwiggle{0%,100%{rotate:-6deg}50%{rotate:6deg}}
@keyframes trboo{from{transform:translate(-50%,-50%) scale(.1)}to{transform:translate(-50%,-50%) scale(1)}}
@keyframes trpulse{to{transform:translate(-50%,-50%) scale(1.25)}}
@keyframes trmarq{to{transform:translateX(-100%)}}
@keyframes pop{from{transform:translate(-50%,-50%) scale(.3)}to{transform:translate(-50%,-50%) scale(1)}}
@keyframes r{from{transform:scale(.3);opacity:1}to{transform:scale(1.7);opacity:0}}
@keyframes f{0%,80%{opacity:1}100%{opacity:0}}
</style></head><body><script>
window.showArea=function(x,y,w,h,name,color){var d=document.createElement("div");d.className="a";d.style.left=((x-w/2)*100)+"%";d.style.top=((y-h/2)*100)+"%";d.style.width=(w*100)+"%";d.style.height=(h*100)+"%";d.style.setProperty("--c",color||"#7c5cff");d.innerHTML="<em></em>";d.querySelector("em").textContent=name||"";if(y-h/2<0.04)d.querySelector("em").style.top="4px";document.body.appendChild(d);setTimeout(function(){d.remove()},4700)};
var items={},svg=null,DRAW_MS=5000,IMAGE_MS=5000,LASER_MS=1200;
function layer(){if(!svg){svg=document.createElementNS("http://www.w3.org/2000/svg","svg");svg.setAttribute("viewBox","0 0 1 1");svg.setAttribute("preserveAspectRatio","none");document.body.appendChild(svg)}return svg}
function drop(k){var it=items[k];if(!it)return;clearTimeout(it.t);if(it.stop)try{it.stop()}catch(e){}it.el.remove();if(it.head)it.head.remove();delete items[k]}
function fxGrid(src,n,cls){var d=document.createElement("div");if(cls)d.className=cls;d.style.gridTemplateColumns="repeat("+n+",1fr)";d.style.gridTemplateRows="repeat("+n+",1fr)";for(var i=0;i<n*n;i++){var im=document.createElement("img");im.src=src;im.style.setProperty("--i",i);d.appendChild(im)}return d}
function fxBuild(op,color){var w=document.createElement("div");w.className="fxw fx-"+op.fx;w.style.setProperty("--c",color);
if(op.fx==="tile"){var g=fxGrid(op.src,4);while(g.firstChild)w.appendChild(g.firstChild)}
else if(op.fx==="split"){[1,2,4,8].forEach(function(n){w.appendChild(fxGrid(op.src,n))})}
else if(op.fx==="rain"){for(var i=0;i<14;i++){var r=document.createElement("img");r.src=op.src;r.style.setProperty("--l",((i*37)%92)+"%");r.style.setProperty("--d",(-(i*0.43)%3).toFixed(2)+"s");r.style.setProperty("--s",(2.2+(i%5)*0.35).toFixed(2)+"s");w.appendChild(r)}}
else{var one=document.createElement("img");one.src=op.src;w.appendChild(one)}
fxPlace(w,op);return w}
function fxPlace(w,op){w.style.setProperty("--x",(op.x*100)+"%");w.style.setProperty("--y",(op.y*100)+"%");if(op.w){w.style.setProperty("--w",(op.w*100)+"%");w.style.setProperty("--h",(op.h*100)+"%")}}
function touch(k){var it=items[k];if(!it)return;clearTimeout(it.t);if(it.ttl===0)return;it.t=setTimeout(function(){it.el.classList.add("fade");if(it.head)it.head.classList.add("fade");setTimeout(function(){if(items[k]===it)drop(k)},700)},it.ttl>0?it.ttl:it.kind==="image"?IMAGE_MS:it.kind==="laser"?LASER_MS:it.kind==="troll"?8000:it.kind==="sound"?60000:DRAW_MS)}
function place(el,x,y,w,h){el.style.left=(x*100)+"%";el.style.top=(y*100)+"%";if(w){el.style.width=(w*100)+"%";el.style.height=(h*100)+"%"}}
var AC=null;function ac(){if(!AC){try{AC=new (window.AudioContext||window.webkitAudioContext)()}catch(e){return null}}if(AC.state==="suspended")AC.resume();return AC}
function noiseBuf(c){var b=c.createBuffer(1,c.sampleRate*0.5,c.sampleRate),d=b.getChannelData(0);for(var i=0;i<d.length;i++)d[i]=Math.random()*2-1;return b}
function tone(c,out,t,f,dur,type,vol,f2){var o=c.createOscillator(),g=c.createGain();o.type=type||"square";o.frequency.setValueAtTime(f,t);if(f2)o.frequency.exponentialRampToValueAtTime(f2,t+dur);g.gain.setValueAtTime(vol,t);g.gain.exponentialRampToValueAtTime(0.0001,t+dur);o.connect(g);g.connect(out);o.start(t);o.stop(t+dur+0.02)}
function hit(c,out,t,dur,vol,hp){var s=c.createBufferSource(),f=c.createBiquadFilter(),g=c.createGain();s.buffer=noiseBuf(c);f.type="highpass";f.frequency.value=hp||6000;g.gain.setValueAtTime(vol,t);g.gain.exponentialRampToValueAtTime(0.0001,t+dur);s.connect(f);f.connect(g);g.connect(out);s.start(t);s.stop(t+dur+0.02)}
var SONGS={party:{bpm:124,bass:[45,45,57,45,48,48,60,48,43,43,55,43,50,50,62,52],lead:[69,0,72,0,76,74,72,0,67,0,71,0,74,72,71,0]},invasion:{bpm:150,bass:[48,0,55,0,48,0,55,0,46,0,53,0,46,0,53,0],lead:[72,71,72,74,76,0,76,0,74,72,74,76,72,0,0,0]}};
function hz(n){return 440*Math.pow(2,(n-69)/12)}
function music(name){var c=ac();if(!c)return function(){};var song=SONGS[name]||SONGS.party,out=c.createGain();out.gain.value=0.22;out.connect(c.destination);var step=0,next=c.currentTime+0.05,len=60/song.bpm/4,alive=true;
var timer=setInterval(function(){if(!alive)return;while(next<c.currentTime+0.2){var s=step%16;if(s%4===0)tone(c,out,next,150,0.25,"sine",0.9,40);if(s%4===2)hit(c,out,next,0.05,0.25);if(s%8===4)hit(c,out,next,0.14,0.35,1500);var b=song.bass[s];if(b)tone(c,out,next,hz(b),len*1.6,"square",0.18);var l=song.lead[s];if(l&&step>=32)tone(c,out,next,hz(l+12*(Math.floor(step/64)%2)),len*0.9,"triangle",0.22);step++;next+=len}},50);
return function(){alive=false;clearInterval(timer);try{out.gain.setTargetAtTime(0,c.currentTime,0.05);setTimeout(function(){out.disconnect()},400)}catch(e){}}}
function sfx(name){var c=ac();if(!c)return function(){};var out=c.createGain(),t=c.currentTime;out.gain.value=0.35;out.connect(c.destination);
if(name==="crack"){hit(c,out,t,0.6,0.9,2500);hit(c,out,t+0.05,0.3,0.6,5000);tone(c,out,t,1800,0.3,"square",0.15,300)}
else if(name==="boo"){var o=c.createOscillator(),g=c.createGain(),lfo=c.createOscillator(),lg=c.createGain();o.type="sawtooth";o.frequency.setValueAtTime(420,t);o.frequency.exponentialRampToValueAtTime(90,t+1);lfo.frequency.value=9;lg.gain.value=25;lfo.connect(lg);lg.connect(o.frequency);g.gain.setValueAtTime(0.5,t);g.gain.exponentialRampToValueAtTime(0.001,t+1.1);o.connect(g);g.connect(out);o.start(t);lfo.start(t);o.stop(t+1.2);lfo.stop(t+1.2);hit(c,out,t,0.25,0.5,800)}
else if(name==="fly"){var f=c.createOscillator(),fg=c.createGain(),m=c.createOscillator(),mg=c.createGain();f.type="sawtooth";f.frequency.value=210;m.frequency.value=31;mg.gain.value=0.05;m.connect(mg);mg.connect(fg.gain);fg.gain.value=0.06;f.connect(fg);fg.connect(out);f.start();m.start();var wob=setInterval(function(){f.frequency.setTargetAtTime(170+Math.random()*90,c.currentTime,0.08)},250);return function(){clearInterval(wob);try{f.stop();m.stop();out.disconnect()}catch(e){}}}
else if(name==="laughrain"){for(var i=0;i<6;i++)tone(c,out,t+i*0.16,[523,494,523,494,523,440][i],0.14,"square",0.15,[600,560,600,560,600,500][i])}
return function(){setTimeout(function(){try{out.disconnect()}catch(e){}},1500)}}
function rnd(a,b){return a+Math.random()*(b-a)}
var ANIMALS=["🐸","🦆","🐱","🐶","🦖","🐧","🐒","🦍","🐔","🐷","🦀","🐊"];
function trollBuild(op){var w=document.createElement("div");w.className="tr trk-"+op.troll;var add=function(cls,html,style){var e=document.createElement("div");e.className=cls;if(html)e.textContent=html;if(style)for(var k in style)e.style.setProperty(k,style[k]);w.appendChild(e);return e};var stop=null;
if(op.troll==="party"){add("tr-disco");add("tr-ball","🪩");for(var i=0;i<7;i++)add("tr-dancer",ANIMALS[(i*5)%ANIMALS.length],{"--l":(4+i*13.5)+"%","--d":(-(i*0.13)).toFixed(2)+"s"});var cols=["#ff2d75","#2de2ff","#ffe12d","#8a5cff","#3dff7a"];for(var j=0;j<40;j++)add("tr-conf","",{"--l":rnd(0,100)+"%","--c":cols[j%5],"--s":rnd(2.2,4.5).toFixed(2)+"s","--d":(-rnd(0,4)).toFixed(2)+"s"});if(op.music)stop=music("party")}
else if(op.troll==="invasion"){for(var a=0;a<14;a++)add("tr-walker",ANIMALS[a%ANIMALS.length],{"--t":rnd(5,85)+"%","--z":rnd(5,12).toFixed(1)+"vh","--s":rnd(3,7).toFixed(2)+"s","--d":(-rnd(0,6)).toFixed(2)+"s"});if(op.music)stop=music("invasion")}
else if(op.troll==="crack"){add("tr-flash");var ns="http://www.w3.org/2000/svg",sv=document.createElementNS(ns,"svg");sv.setAttribute("class","tr-crack");sv.setAttribute("viewBox","0 0 100 100");sv.setAttribute("preserveAspectRatio","none");var cx=op.x*100,cy=op.y*100;for(var r=0;r<16;r++){var ang=r/16*Math.PI*2+rnd(-0.15,0.15),pts=[cx+","+cy],px=cx,py=cy,len=rnd(25,80);for(var s2=1;s2<=6;s2++){px=cx+Math.cos(ang+rnd(-0.25,0.25))*len*s2/6;py=cy+Math.sin(ang+rnd(-0.25,0.25))*len*s2/6*1.7;pts.push(px.toFixed(1)+","+py.toFixed(1))}var pl=document.createElementNS(ns,"polyline");pl.setAttribute("points",pts.join(" "));sv.appendChild(pl)}for(var ring=1;ring<=3;ring++){var c2=document.createElementNS(ns,"ellipse");c2.setAttribute("cx",cx);c2.setAttribute("cy",cy);c2.setAttribute("rx",ring*4);c2.setAttribute("ry",ring*7);sv.appendChild(c2)}w.appendChild(sv);if(op.music)stop=sfx("crack")}
else if(op.troll==="spider"){var sp=add("tr-spider","",{"--l":(op.x*100)+"%"});var th=document.createElement("i");sp.appendChild(th);var bug=document.createElement("b");bug.textContent="🕷️";th.appendChild(bug)}
else if(op.troll==="fly"){var fl=add("tr-fly","🪰");var hop=function(){fl.style.left=rnd(5,92)+"%";fl.style.top=rnd(5,88)+"%";fl.style.transform="rotate("+rnd(-180,180)+"deg)"};hop();var ft=setInterval(hop,700);var fs=op.music?sfx("fly"):null;stop=function(){clearInterval(ft);if(fs)fs()}}
else if(op.troll==="laughrain"){var em=["😂","🤣","💀","😹","🤡"];for(var q=0;q<36;q++)add("tr-drop",em[q%em.length],{"--l":rnd(0,96)+"%","--z":rnd(3,8).toFixed(1)+"vh","--s":rnd(1.8,3.6).toFixed(2)+"s","--d":(-rnd(0,3.6)).toFixed(2)+"s"});if(op.music)stop=sfx("laughrain")}
else if(op.troll==="boo"){add("tr-dark");add("tr-boo","👻");if(op.music)stop=sfx("boo")}
else if(op.troll==="bomb"){var bo=add("tr-bomb","💣",{"--x":(op.x*100)+"%","--y":(op.y*100)+"%"});var cnt=add("tr-count","3",{"--x":(op.x*100)+"%","--y":(op.y*100)+"%"});var n=3,beeps=op.music?ac():null;var tick=function(){if(beeps){var bo2=beeps.createGain();bo2.gain.value=0.3;bo2.connect(beeps.destination);tone(beeps,bo2,beeps.currentTime,n>0?880:120,n>0?0.12:0.8,n>0?"square":"sawtooth",0.4,n>0?0:40)}};tick();var bt=setInterval(function(){n--;if(n>0){cnt.textContent=String(n);tick();return}clearInterval(bt);cnt.remove();bo.textContent="💥";bo.classList.add("boom");add("tr-flash");if(beeps){hit(beeps,beeps.destination,beeps.currentTime,0.9,0.6,200)}},1000);stop=function(){clearInterval(bt)}}
else if(op.troll==="hacked"){var mx=add("tr-matrix");var chars="01アイウエオカキクケコ#$%&@";for(var col=0;col<28;col++){var cs=document.createElement("span");cs.style.setProperty("--l",(col*3.6)+"%");cs.style.setProperty("--s",rnd(3,6).toFixed(2)+"s");cs.style.setProperty("--d",(-rnd(0,5)).toFixed(2)+"s");var txt="";for(var ch=0;ch<26;ch++)txt+=chars[Math.floor(Math.random()*chars.length)]+String.fromCharCode(10);cs.textContent=txt;mx.appendChild(cs)}var term=add("tr-term");var lines=["> conectando em "+(Math.floor(rnd(10,250)))+"."+(Math.floor(rnd(0,255)))+".0.1 ...","> burlando firewall .......... OK","> acessando pasta Memes/ ...... OK","> copiando vergonhas.zip [##########] 100%","> instalando skin de noob ...... OK",op.text?"> "+op.text:"> SEU PC FOI HACKEADO 💀 (zoeira)"];var li=0,lt=setInterval(function(){if(li>=lines.length){clearInterval(lt);var big=add("tr-hacked","💀 HACKEADO 💀");return}var d3=document.createElement("div");d3.textContent=lines[li++];term.appendChild(d3);if(op.music&&ac()){var hg=AC.createGain();hg.gain.value=0.15;hg.connect(AC.destination);for(var z=0;z<4;z++)tone(AC,hg,AC.currentTime+z*0.05,rnd(900,1600),0.04,"square",0.4)}},700);var skt=setInterval(function(){var sk=add("tr-skull","💀",{"--x":rnd(5,90)+"%","--y":rnd(5,85)+"%"});setTimeout(function(){sk.remove()},1600)},700);stop=function(){clearInterval(lt);clearInterval(skt)}}
else if(op.troll==="marquee"){var mq=add("tr-marquee","",{"--y":(op.y*100)+"%"});var sp2=document.createElement("span");sp2.textContent=(op.text||"TROLLADO 😂")+"   ·   "+(op.text||"TROLLADO 😂");mq.appendChild(sp2)}
else if(op.troll==="fakeerror"){var msgs=[op.text||"Você foi trollado.exe parou de funcionar","Erro 404: habilidade não encontrada","Windows detectou que você é ruim nesse jogo","Seu mouse pediu demissão","Atualização obrigatória: aprender a jogar (0%)"];var k2=0;var pop=function(){if(k2>=8)return;var d=add("tr-err","",{"--x":rnd(8,62)+"%","--y":rnd(8,62)+"%"});d.innerHTML="<b>⚠️ VozLab</b><p></p><u>OK</u>";d.querySelector("p").textContent=msgs[k2%msgs.length];k2++;if(op.music&&ac()){var e2=AC.createGain();e2.gain.value=0.25;e2.connect(AC.destination);tone(AC,e2,AC.currentTime,660,0.15,"triangle",0.5);tone(AC,e2,AC.currentTime+0.12,440,0.2,"triangle",0.5)}};pop();var et=setInterval(pop,650);stop=function(){clearInterval(et)}}
return {el:w,stop:stop}}

function soundBuild(op){var w=document.createElement("div");w.className="tr-snd";w.textContent="🔊 "+(op.name||"");var a=new Audio(op.src);a.volume=Math.min(1,Math.max(0.05,op.vol||0.8));a.play().catch(function(){});return {el:w,audio:a,stop:function(){try{a.pause();a.src=""}catch(e){}}}}
window.hideAll=function(){Object.keys(items).forEach(drop);document.querySelectorAll(".p,.a").forEach(function(e){e.remove()})};
window.drawOp=function(from,color,op){var k=from+":"+(op.id||"");color=color||"#7c5cff";
if(op.op==="clear"){Object.keys(items).forEach(function(key){if(from==="*"||key.indexOf(from+":")===0)drop(key)});return}
if(op.op==="remove"){drop(k);return}
var it=items[k];
if(op.op==="move"){if(it&&it.fx){fxPlace(it.el,op);touch(k)}else if(it&&/^(text|image|sticker)$/.test(it.kind)){place(it.el,op.x,op.y,it.kind==="image"?op.w||0:0,op.h||0);touch(k)}return}
if(it&&(it.kind!==op.op||(it.fx||"")!==(op.fx||"")))drop(k),it=null;
if(op.op==="image"&&op.fx){if(!it){it=items[k]={el:fxBuild(op,color),kind:"image",fx:op.fx};document.body.appendChild(it.el)}else fxPlace(it.el,op);it.ttl=op.ttl;it.el.classList.remove("fade");touch(k);return}
if(op.op==="stroke"){if(!it){var pl=document.createElementNS("http://www.w3.org/2000/svg","polyline");pl.setAttribute("stroke",color);layer().appendChild(pl);it=items[k]={el:pl,kind:"stroke"}}it.el.setAttribute("points",op.pts.join(" "))}
else if(op.op==="arrow"){if(!it){var ln=document.createElementNS("http://www.w3.org/2000/svg","polyline");ln.setAttribute("stroke",color);layer().appendChild(ln);var hd=document.createElement("div");hd.className="ah";hd.style.setProperty("--c",color);document.body.appendChild(hd);it=items[k]={el:ln,head:hd,kind:"arrow"}}var p=op.pts;it.el.setAttribute("points",p.join(" "));place(it.head,p[2],p[3]);it.head.style.transform="rotate("+Math.atan2((p[3]-p[1])*innerHeight,(p[2]-p[0])*innerWidth)+"rad)";it.head.classList.remove("fade")}
else if(op.op==="troll"){if(!it){var tb=trollBuild(op);it=items[k]={el:tb.el,stop:tb.stop,kind:"troll"};document.body.appendChild(it.el)}}
else if(op.op==="sound"){if(!it){var sb=soundBuild(op);sb.el.style.setProperty("--c",color);it=items[k]={el:sb.el,stop:sb.stop,kind:"sound"};document.body.appendChild(it.el);sb.audio.onended=function(){if(items[k]===it)drop(k)}}}
else if(op.op==="laser"){if(!it){var lz=document.createElement("div");lz.className="lz";document.body.appendChild(lz);it=items[k]={el:lz,kind:"laser"}}place(it.el,op.x,op.y)}
else if(op.op==="sticker"){if(!it){var st=document.createElement("div");st.className="st";document.body.appendChild(st);it=items[k]={el:st,kind:"sticker"}}it.el.textContent=op.emoji;place(it.el,op.x,op.y)}
else if(op.op==="text"){if(!it){var d=document.createElement("div");d.className="t";d.style.setProperty("--c",color);document.body.appendChild(d);it=items[k]={el:d,kind:"text"}}it.el.textContent=op.text;place(it.el,op.x,op.y)}
else if(op.op==="image"){if(!it){var im=document.createElement("img");im.className="im";im.style.setProperty("--c",color);document.body.appendChild(im);it=items[k]={el:im,kind:"image"}}if(it.el.getAttribute("src")!==op.src)it.el.setAttribute("src",op.src);place(it.el,op.x,op.y,op.w,op.h)}
else return;
it.ttl=op.ttl;it.el.classList.remove("fade");touch(k)};
window.showPing=function(x,y,name,color){var d=document.createElement("div");d.className="p";d.style.left=(x*100)+"%";d.style.top=(y*100)+"%";d.style.setProperty("--c",color||"#7c5cff");d.innerHTML="<i></i><i></i><em></em>";d.querySelector("em").textContent=name||"";document.body.appendChild(d);setTimeout(function(){d.remove()},2700)};
</script></body></html>`;

const DRAW_HIDE_MS = 6000; // um pouco mais que os 5 s que cada desenho fica

function sameBounds(a, b) {
  return Boolean(a && b) && Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1 && Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1;
}

function clamp01(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(1, Math.max(0, number)) : null;
}

function excludeFromCapture(platform = process.platform, release = require("os").release()) {
  if (platform !== "win32") return false;
  const build = Number(String(release).split(".")[2]);
  return Number.isFinite(build) && build >= 19041;
}

// "window:132456:0" -> 132456 (no Windows o numero do meio e o HWND da janela).
function hwndFromSourceId(sourceId) {
  const match = /^window:(\d+):/.exec(String(sourceId || ""));
  return match ? Number(match[1]) : null;
}

// fullscreenState(): pergunta ao Windows se um jogo esta em tela cheia exclusiva ({ ok, exclusive }). Nesse modo nada
// aparece por cima do jogo (nem a camada), entao a marca "deu certo" mas ninguem ve: avisa quem marcou.
function createPingOverlay({ BrowserWindow, screen, desktopCapturer, windowRect = null, fullscreenState = null }) {
  let win = null;
  let hideTimer = null;
  let hideAt = 0;
  let wanted = null;
  // Itens com tempo proprio (modo administrador): chave "from:id" -> ttl em ms (0 = para sempre).
  const lasting = new Map();
  const lastingUntil = new Map();

  // Esconde a camada so quando a ultima coisa acabou; com algo "para sempre" na tela, nao esconde.
  function scheduleHide(until) {
    clearTimeout(hideTimer);
    hideAt = Math.max(hideAt, until);
    const now = Date.now();
    for (const [key, end] of lastingUntil) {
      if (end !== Infinity && end < now) { lastingUntil.delete(key); lasting.delete(key); }
    }
    for (const end of lastingUntil.values()) hideAt = Math.max(hideAt, end);
    if (hideAt === Infinity) return;
    hideTimer = setTimeout(() => {
      if ([...lastingUntil.values()].some((end) => end > Date.now())) { hideAt = 0; scheduleHide(Date.now() + 1000); return; }
      hideAt = 0;
      if (win && !win.isDestroyed()) win.hide();
    }, Math.max(0, hideAt - now));
  }

  function trackLasting(from, op) {
    const prefix = `${String(from || "").slice(0, 64)}:`;
    if (op.op === "clear") {
      for (const key of [...lasting.keys()]) if (from === "*" || key.startsWith(prefix)) { lasting.delete(key); lastingUntil.delete(key); }
      return;
    }
    const key = prefix + String(op.id || "");
    if (op.op === "remove") { lasting.delete(key); lastingUntil.delete(key); return; }
    if (op.op === "move") {
      if (lasting.has(key)) { const ttl = lasting.get(key); lastingUntil.set(key, ttl === 0 ? Infinity : Date.now() + ttl + 1000); }
      return;
    }
    // Trollagem e som duram mais que um desenho mesmo sem tempo pedido.
    const wanted = op.ttl ?? (op.op === "troll" ? 8000 : op.op === "sound" ? 60000 : undefined);
    const ttl = Number(wanted);
    if (wanted === undefined || wanted === null || !Number.isFinite(ttl) || ttl < 0) { lasting.delete(key); lastingUntil.delete(key); return; }
    lasting.set(key, ttl);
    lastingUntil.set(key, ttl === 0 ? Infinity : Date.now() + ttl + 1000);
  }
  let lastBounds = null;
  let lastBoundsAt = 0;

  async function displayForSource(sourceId) {
    const displays = screen.getAllDisplays();
    if (displays.length === 1) return displays[0];
    let sources = [];
    try {
      sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } });
    } catch {}
    const index = sources.findIndex((item) => item.id === sourceId);
    const source = sources[index];
    const byId = source?.display_id && displays.find((display) => String(display.id) === String(source.display_id));
    if (byId) return byId;
    // Plano B (o Windows as vezes nao manda display_id com varios monitores): "screen:N:0" segue a ordem dos monitores.
    const n = Number(/^screen:(\d+):/.exec(String(sourceId))?.[1]);
    if (Number.isInteger(n) && displays[n]) return displays[n];
    if (index >= 0 && displays[index]) return displays[index];
    return screen.getPrimaryDisplay?.() || displays[0] || null;
  }

  // Onde a camada vai: o monitor inteiro, ou so a janela transmitida.
  async function boundsForSource(sourceId) {
    const id = String(sourceId || "");
    if (/^screen:/.test(id)) {
      const display = await displayForSource(id);
      return display ? { bounds: display.bounds } : { reason: "no-display" };
    }
    const hwnd = hwndFromSourceId(id);
    if (!hwnd || typeof windowRect !== "function") return { reason: "unknown-source" };
    let rect = null;
    try { rect = await windowRect(hwnd); } catch {}
    if (!rect?.ok) return { reason: rect?.reason === "window-gone" ? "window-gone" : "window-unknown" };
    if (rect.minimized) return { reason: "window-minimized" };
    const physical = { x: rect.left, y: rect.top, width: rect.right - rect.left, height: rect.bottom - rect.top };
    if (physical.width < 20 || physical.height < 20) return { reason: "window-minimized" };
    // O backend fala em pixels reais; o Electron posiciona janelas em pixels "logicos" (escala do Windows).
    let bounds = physical;
    try { if (typeof screen.screenToDipRect === "function") bounds = screen.screenToDipRect(null, physical); } catch {}
    return { bounds: { x: Math.round(bounds.x), y: Math.round(bounds.y), width: Math.round(bounds.width), height: Math.round(bounds.height) } };
  }

  // Pergunta no maximo a cada 2 s (desenhar manda varias operacoes por segundo).
  let exclusiveAt = 0;
  let exclusiveNow = false;
  async function exclusiveFullscreen() {
    if (typeof fullscreenState !== "function") return false;
    if (Date.now() - exclusiveAt < 2000) return exclusiveNow;
    exclusiveAt = Date.now();
    try { const state = await fullscreenState(); exclusiveNow = Boolean(state?.ok && state.exclusive); } catch { exclusiveNow = false; }
    return exclusiveNow;
  }
  // A camada aparece do mesmo jeito (se o jogo sair da tela cheia ela ja esta la); so a resposta muda.
  async function result() {
    return (await exclusiveFullscreen()) ? { ok: false, reason: "exclusive-fullscreen" } : { ok: true };
  }

  // Jogo mudou a resolucao do monitor (comum em tela cheia): esquece onde a camada estava e mede de novo.
  try { screen.on?.("display-metrics-changed", () => { lastBounds = null; }); } catch {}

  function ensureWindow(bounds) {
    if (!win || win.isDestroyed()) {
      win = new BrowserWindow({
        ...bounds,
        transparent: true,
        frame: false,
        resizable: false,
        movable: false,
        focusable: false,
        skipTaskbar: true,
        hasShadow: false,
        show: false,
        backgroundColor: "#00000000",
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, autoplayPolicy: "no-user-gesture-required" }
      });
      win.setIgnoreMouseEvents(true);
      // Fora da captura: quem assiste ja ve a marquinha no app; sem isso ela iria junto no video (duplicada e atrasada).
      // So no Windows 10 2004+ (WDA_EXCLUDEFROMCAPTURE); antes disso a janela sairia preta na transmissao.
      if (excludeFromCapture()) { try { win.setContentProtection(true); } catch {} }
      win.setAlwaysOnTop(true, "screen-saver");
      win.setVisibleOnAllWorkspaces(true);
      win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(OVERLAY_HTML)}`);
      // Dois monitores com escalas diferentes (ex.: 100% e 125%): ao aparecer no outro monitor o Windows manda
      // WM_DPICHANGED e reescala a janela, e a camada ficava maior/menor que a tela (imagem fora de proporcao).
      // Sempre que o tamanho mudar sem a gente pedir, volta para o tamanho certo.
      const enforce = () => { if (wanted && win && !win.isDestroyed() && !sameBounds(win.getBounds(), wanted)) win.setBounds(wanted); };
      win.on("resize", enforce);
      win.on("move", enforce);
      win.on("show", enforce);
    }
    wanted = bounds;
    win.setBounds(bounds);
    return win;
  }

  // Depois de aparecer: confere de novo (a mudanca de escala chega depois do show).
  function settle() {
    if (!win || win.isDestroyed() || !wanted) return;
    if (!sameBounds(win.getBounds(), wanted)) win.setBounds(wanted);
    setTimeout(() => { if (win && !win.isDestroyed() && wanted && !sameBounds(win.getBounds(), wanted)) win.setBounds(wanted); }, 120);
  }

  async function show({ sourceId, x, y, w, h, name, color }) {
    const px = clamp01(x);
    const py = clamp01(y);
    const pw = clamp01(w);
    const ph = clamp01(h);
    const area = pw && ph;
    if (px == null || py == null) return { ok: false, reason: "bad-point" };
    const target = await boundsForSource(sourceId);
    if (!target.bounds) return { ok: false, reason: target.reason };
    const overlay = ensureWindow(target.bounds);
    const label = JSON.stringify(String(name || "").slice(0, 40));
    const tint = JSON.stringify(/^#[0-9a-f]{3,8}$/i.test(color || "") ? color : "#7c5cff");
    const call = area ? `showArea(${px}, ${py}, ${pw}, ${ph}, ${label}, ${tint})` : `showPing(${px}, ${py}, ${label}, ${tint})`;
    const run = () => overlay.webContents.executeJavaScript(call).catch(() => {});
    if (overlay.webContents.isLoading()) overlay.webContents.once("did-finish-load", run);
    else run();
    overlay.showInactive();
    settle();
    // Esconde so quando a ultima marca acabou (uma area depois de um ping nao pode sumir antes da hora).
    scheduleHide(Date.now() + (area ? 5000 : 3000));
    return result();
  }

  // Desenho/texto/imagem de alguem na tela. op ja vem limpo do app (cleanDrawOp); aqui so confere o basico de novo.
  async function draw({ sourceId, from, color, op, hide } = {}) {
    if (hide) {
      if (win && !win.isDestroyed()) { win.webContents.executeJavaScript("hideAll()").catch(() => {}); win.hide(); }
      clearTimeout(hideTimer);
      hideAt = 0;
      lasting.clear();
      lastingUntil.clear();
      return { ok: true };
    }
    if (!op || typeof op !== "object" || !/^(stroke|arrow|laser|sticker|text|image|move|remove|clear|troll|sound)$/.test(String(op.op))) return { ok: false, reason: "bad-op" };
    if (op.op === "image" && !/^data:image\/(png|jpeg|webp|gif);base64,/.test(String(op.src || ""))) return { ok: false, reason: "bad-op" };
    if (op.op === "sound" && !/^data:audio\/[a-z0-9.+-]+;base64,/.test(String(op.src || ""))) return { ok: false, reason: "bad-op" };
    // Mover acontece varias vezes por segundo: reaproveita onde a camada esta (1 s) em vez de perguntar de novo.
    let bounds = lastBounds;
    if (!bounds || !win || win.isDestroyed() || Date.now() - lastBoundsAt > 1000 || !/^(move|stroke|arrow|laser)$/.test(op.op)) {
      const target = await boundsForSource(sourceId);
      if (!target.bounds) return { ok: false, reason: target.reason };
      bounds = target.bounds;
      lastBounds = bounds;
      lastBoundsAt = Date.now();
    }
    const overlay = ensureWindow(bounds);
    const tint = /^#[0-9a-f]{3,8}$/i.test(color || "") ? color : "#7c5cff";
    const call = `drawOp(${JSON.stringify(String(from || "").slice(0, 64))}, ${JSON.stringify(tint)}, ${JSON.stringify(op)})`;
    const run = () => overlay.webContents.executeJavaScript(call).catch(() => {});
    if (overlay.webContents.isLoading()) overlay.webContents.once("did-finish-load", run);
    else run();
    overlay.showInactive();
    settle();
    trackLasting(from, op);
    if (op.op === "clear" || op.op === "remove") hideAt = 0; // o que era "para sempre" pode ter saido
    scheduleHide(Date.now() + DRAW_HIDE_MS);
    return result();
  }

  function destroy() {
    clearTimeout(hideTimer);
    if (win && !win.isDestroyed()) win.destroy();
    win = null;
  }

  return { show, draw, destroy };
}

module.exports = { createPingOverlay, excludeFromCapture, hwndFromSourceId, OVERLAY_HTML };
