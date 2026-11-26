import { getSongLibrary, getChart, setTokenGetter, registerMember, getLeaderboard, getOverallLeaderboard, submitScore, recordPlay, sendVerification } from './data.js';
import { track } from './analytics.js';
import { sfx, unlock as unlockSfx } from './sfx.js';
import { onUser, getIdToken, signInWithGoogle, signOutUser, signInWithEmail, registerWithEmail, currentUser as getCurrentUser } from './auth.js';

// VAWE TAP • responsive canvas with a constant logical 390px width.
// Gameplay height and hit-line positions follow the available screen height.
// Menus follow the viewport height; very short screens may scroll vertically.
// Song data and synced note charts are external files, not hard-coded in this file.
const W=390, MENU_H=844, LANES=4, FIELD_X=24, FIELD_W=342, LANE_W=FIELD_W/4;
// VERSION 0.4: adaptive viewport menus, no overlapping blocks or forced aspect ratio.
let H=844, FIELD_TOP=176, FIELD_BOTTOM=728, HIT_Y=653, PAD_Y=690, FOOTER_Y=748;
// Fall speed is a fixed px/sec (tuned on the 844-tall layout) so note spacing looks identical on every screen;
// a shorter/taller field just changes how long a note takes to travel.
const NOTE_SPEED=(653-176+31)/1.78;
let TRAVEL_SECONDS=1.78;
let uiScale=1, uiOffsetX=0, uiOffsetY=0;
const NOTE_W=74, NOTE_H=51, JUDGE_WINDOWS={perfect:.065, great:.115, good:.185};
const C={ink:'#080911',panel:'#171b27',frame:'#323747',white:'#f4f4e9',muted:'#9fa9b5',lime:'#a5ff48',orange:'#ffb147',pink:'#ff6eb6',blue:'#61e4fb',red:'#ff596d',darkLime:'#456721'};
const LANE_COLORS=[C.blue,C.lime,C.orange,C.pink];
const canvas=document.querySelector('#game');
const ctx=canvas.getContext('2d',{alpha:false});
ctx.imageSmoothingEnabled=false;
function setAppViewportHeight(){
 const v=window.visualViewport;
 const height=Math.round(v?.height||window.innerHeight);
 document.documentElement.style.setProperty('--app-height',height+'px');
}
function resizeCanvas(){
 setAppViewportHeight();
 const bounds=canvas.getBoundingClientRect();
 if(bounds.width<1 || bounds.height<1)return;
 // No non-uniform CSS stretching: 390 logical px always equals the entire canvas width.
 const nextH=Math.max(1,Math.round(W*bounds.height/bounds.width));
 if(canvas.width!==W || canvas.height!==nextH){canvas.width=W;canvas.height=nextH;}
 H=nextH;
 FIELD_TOP=Math.max(129,Math.min(176,H*.26));
 FIELD_BOTTOM=H-116;
 HIT_Y=H-191;
 PAD_Y=H-154;
 FOOTER_Y=H-96;
 TRAVEL_SECONDS=(HIT_Y-FIELD_TOP+31)/NOTE_SPEED;
 ctx.imageSmoothingEnabled=false;
}
const resizeObserver=new ResizeObserver(resizeCanvas);
resizeObserver.observe(canvas);
window.addEventListener('resize',resizeCanvas);
window.visualViewport?.addEventListener('resize',resizeCanvas);
window.visualViewport?.addEventListener('scroll',resizeCanvas);
resizeCanvas();
const audio=document.querySelector('#track');
// Song source is the <audio> element; `media` keeps the call sites short.
const media={
 time:()=>audio.currentTime,
 duration:()=>audio.duration,
 ended:()=>audio.ended,
 pause(){audio.pause();},
 stopAll(){audio.pause();},
 seek0(){audio.currentTime=0;},
 mute(m){audio.muted=m;},
 volume(v){audio.volume=v;},
 play(){return audio.play();},
};
// Brush fonts for the countdown (Google Fonts, loaded in index.html)
try{document.fonts.load('120px "Permanent Marker"','321GO!');document.fonts.load('40px Sriracha','พร้อมนะ');}catch{}
const errorEl=document.querySelector('#error');
const S={scene:'loading',songs:[],song:null,cover:null,originalCover:null,mode:'normal',chart:null,notes:[],score:0,combo:0,maxCombo:0,perfect:0,great:0,good:0,miss:0,life:100,pressed:new Set(),pointerLanes:new Map(),startTime:0,lastHit:null,particles:[],shake:0,loadedDifficulty:{},result:null,offsetMs:0,volume:.85,loadingMessage:'LOADING ASSETS',pauseFrom:'game',chartsByDiff:{},preparing:false,libraryToken:0};
try { S.offsetMs=Number(localStorage.getItem('vawe.audioOffsetMs')||0)||0; } catch {}
try { S.volume=Math.max(.2,Math.min(1,Number(localStorage.getItem('vawe.volume')||.85))); } catch {}
let clickZones=[];
// ── Player account (Google) + leaderboard ──
S.user=null;S.authReady=false;S.afterLogin='songs';S.loginBusy=false;S.loginError='';
S.board={status:'idle',data:null,newBest:false,error:''};
setTokenGetter(getIdToken);
// Called once a Firebase user is ready: registers the wiiwave.com member (listener) and moves on.
async function afterSignIn(user){
 // Fresh verification status (they may have verified on wiiwave.com since last time).
 try{await user.reload();}catch{}
 // Members can play right away without verifying. Verified → show their name; not verified → show their email.
 const verified=user.emailVerified===true;
 const label=verified?(user.displayName||user.email):(user.email||user.displayName);
 S.user={uid:user.uid,name:label||'Player',verified,photo:verified?(user.photoURL||null):null};
 try{await registerMember();}catch(e){
  if(e.status===403){setLoginMsg(e.message);signOutUser();S.user=null;return;}
 }
 track('login',{method:user.providerData?.[0]?.providerId||'password'});
 if(S.scene==='login')go(S.afterLogin||'songs');
}
onUser(async user=>{
 S.authReady=true;
 if(!user){S.user=null;return;}
 if(S.registering)return; // register flow sets the display name first, then calls afterSignIn itself
 await afterSignIn(user);
});
// ── Login panel (HTML overlay: real inputs so phone keyboards work) ──
const lp={panel:document.querySelector('#loginPanel'),msg:document.querySelector('#loginMsg'),form:document.querySelector('#emailForm'),
 name:document.querySelector('#afName'),email:document.querySelector('#afEmail'),pass:document.querySelector('#afPass'),pass2:document.querySelector('#afPass2'),
 submit:document.querySelector('#afSubmit'),forgot:document.querySelector('#forgotLink'),google:document.querySelector('#googleBtn'),back:document.querySelector('#loginBack'),tabs:[...document.querySelectorAll('.lp-tab')]};
let loginMode='login';
function setLoginMsg(text){lp.msg.textContent=text||'';}
function setLoginMode(mode){
 loginMode=mode;
 lp.tabs.forEach(b=>b.classList.toggle('on',b.dataset.mode===mode));
 const reg=mode==='register';
 lp.name.hidden=!reg;lp.pass2.hidden=!reg;lp.forgot.hidden=reg;
 lp.pass.autocomplete=reg?'new-password':'current-password';
 lp.submit.textContent=reg?'CREATE ACCOUNT':'LOGIN';
 setLoginMsg('');
}
function setLoginBusy(busy){S.loginBusy=busy;[lp.submit,lp.google,...lp.tabs].forEach(b=>b.disabled=busy);}
function authErrorText(e){
 switch(e?.code){
  case 'auth/email-already-in-use':return 'อีเมลนี้ถูกใช้งานแล้ว — ลองกด LOGIN แทน';
  case 'auth/invalid-email':return 'รูปแบบอีเมลไม่ถูกต้อง';
  case 'auth/weak-password':return 'รหัสผ่านต้องมีอย่างน้อย 6 ตัวอักษร';
  case 'auth/invalid-credential':case 'auth/wrong-password':case 'auth/user-not-found':return 'อีเมลหรือรหัสผ่านไม่ถูกต้อง';
  case 'auth/too-many-requests':return 'ลองหลายครั้งเกินไป กรุณารอสักครู่แล้วลองใหม่';
  case 'auth/network-request-failed':return 'เครือข่ายมีปัญหา ลองใหม่อีกครั้ง';
  case 'auth/operation-not-allowed':return 'ระบบยังไม่เปิดให้สมัครด้วยอีเมล';
  default:return 'ไม่สำเร็จ ลองใหม่อีกครั้ง';
 }
}
lp.tabs.forEach(b=>b.addEventListener('click',()=>setLoginMode(b.dataset.mode)));
lp.back.addEventListener('click',()=>go('home'));
// Password reset lives on wiiwave.com: send them there with their email pre-filled.
lp.forgot.addEventListener('click',()=>{const e=lp.email.value.trim();lp.forgot.href='https://wiiwave.com/forgot-password'+(e?'?email='+encodeURIComponent(e):'');});
lp.google.addEventListener('click',()=>doSignIn());
lp.form.addEventListener('submit',async ev=>{
 ev.preventDefault();
 if(S.loginBusy)return;
 const email=lp.email.value.trim(),password=lp.pass.value,name=lp.name.value.trim();
 if(!email||!password){setLoginMsg('กรอกอีเมลและรหัสผ่านก่อน');return;}
 setLoginMsg('');
 if(loginMode==='register'){
  if(!name){setLoginMsg('กรอกชื่อที่จะแสดงบนอันดับ');return;}
  if(password.length<6){setLoginMsg('รหัสผ่านต้องมีอย่างน้อย 6 ตัวอักษร');return;}
  if(password!==lp.pass2.value){setLoginMsg('รหัสผ่านไม่ตรงกัน');return;}
  setLoginBusy(true);S.registering=true;
  try{
   const user=await registerWithEmail(name,email,password);S.registering=false;
   // Prove the address is real: send the verification email now. Playing does not wait for it.
   sendVerification().then(()=>showNotice('ส่งอีเมลยืนยันไปที่ '+email+' แล้ว — เล่นได้เลย ยืนยันทีหลังได้'),()=>{});
   await afterSignIn(user);
  }
  catch(e){S.registering=false;setLoginMsg(authErrorText(e));}
  finally{S.registering=false;setLoginBusy(false);}
 }else{
  setLoginBusy(true);
  try{await signInWithEmail(email,password);}catch(e){setLoginMsg(authErrorText(e));}
  finally{setLoginBusy(false);}
 }
});
async function doSignIn(){
 if(S.loginBusy)return;
 setLoginBusy(true);setLoginMsg('');
 try{await signInWithGoogle();}catch(e){
  const code=e?.code||'';
  if(code==='auth/popup-closed-by-user'||code==='auth/cancelled-popup-request'){/* user changed their mind */}
  else if(code==='auth/unauthorized-domain')setLoginMsg('โดเมนนี้ยังไม่ได้รับอนุญาตใน Firebase Auth (เพิ่ม game.wiiwave.com)');
  else if(code==='auth/popup-blocked')setLoginMsg('เบราว์เซอร์บล็อกหน้าต่างล็อกอิน กรุณาอนุญาต pop-up แล้วลองใหม่');
  else setLoginMsg('เข้าสู่ระบบไม่สำเร็จ ลองใหม่อีกครั้ง');
 }finally{setLoginBusy(false);}
}
// Tapped "VERIFY EMAIL" on the home screen: resend the message (the gateway rate-limits repeats).
async function resendVerification(){
 try{
  const r=await sendVerification();
  showNotice(r?.alreadyVerified?'อีเมลนี้ยืนยันแล้ว':'ส่งอีเมลยืนยันแล้ว ตรวจกล่องจดหมาย (และโฟลเดอร์สแปม)');
  if(r?.alreadyVerified)refreshVerification();
 }catch(e){showNotice(e.status===429?'ส่งบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่':'ส่งอีเมลไม่สำเร็จ ลองใหม่อีกครั้ง');}
}
// Coming back from the verification link in another tab: re-read the status so the name replaces the email.
async function refreshVerification(){
 if(!S.user||S.user.verified)return;
 const u=getCurrentUser();
 if(!u)return;
 try{await u.reload();}catch{return;}
 if(u.emailVerified){S.user.verified=true;S.user.name=u.displayName||u.email;S.user.photo=u.photoURL||null;showNotice('ยืนยันอีเมลเรียบร้อยแล้ว ✓');}
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshVerification();});
window.addEventListener('focus',()=>refreshVerification());
function signOutAndHome(){signOutUser();S.user=null;go('home');}

let lastFrame=performance.now();

function px(x,y,w,h,color){ctx.fillStyle=color;ctx.fillRect(Math.round(x),Math.round(y),Math.round(w),Math.round(h));}
function t(text,x,y,size=16,color=C.white,align='left',shadow=false,bold=true){
 text=String(text);
 const family=/[ก-๙]/.test(text)?'Tahoma, Thonburi, Sarabun, sans-serif':'monospace';
 const font=px=>`${bold?'900':'600'} ${px}px ${family}`;
 ctx.font=font(size);ctx.textBaseline='top';
 // Measure and align by hand (iOS Safari mis-aligned centred Thai text) and shrink anything wider than the screen.
 let w=ctx.measureText(text).width;
 const maxW=W-24;
 if(w>maxW){size=Math.max(8,Math.floor(size*maxW/w));ctx.font=font(size);w=ctx.measureText(text).width;}
 let left=align==='center'?x-w/2:align==='right'?x-w:x;
 left=Math.max(4,Math.min(left,W-4-w));
 ctx.textAlign='left';
 if(shadow){ctx.fillStyle='#06060c';ctx.fillText(text,left+2,y+3);}
 ctx.fillStyle=color;ctx.fillText(text,left,y);
}
function line(x,y,w,h,color){px(x,y,w,h,color);}
function panel(x,y,w,h,fill=C.panel,border=C.frame,shadow=true){
 if(shadow)px(x+5,y+6,w,h,'#05060b');
 px(x-2,y+5,w+4,h-10,border);px(x+5,y-2,w-10,h+4,border);px(x+1,y+1,w-2,h-2,fill);
 px(x+5,y+5,w-10,2,'#ffffff19');
}
function button(text,x,y,w,h,action,accent=C.lime,opts={}){
 const active=opts.active!==false;
 px(x+3,y+5,w,h,'#030408');
 px(x,y,w,h,active?accent:'#484c55');
 px(x+6,y+5,w-12,h-11,opts.dark?C.panel:'#10131b');
 px(x+7,y+6,w-14,3,accent);
 if(opts.square)px(x+12,y+h/2-5,10,10,accent);
 t(text,x+w/2,y+(h-(opts.size||17))/2-1,opts.size||17,active?C.white:'#989898','center',true);
 if(active)zone(x,y,w,h,action);
}
function zone(x,y,w,h,fn){
 // Menu click targets use the same transform as the visual elements.
 clickZones.push({x:uiOffsetX+x*uiScale,y:uiOffsetY+y*uiScale,w:w*uiScale,h:h*uiScale,fn});
}
function fmtTime(n){n=Number(n)||0;return `${Math.floor(n/60)}:${String(Math.floor(n%60)).padStart(2,'0')}`;}
function alphaColor(color,alpha){ctx.globalAlpha=alpha;}
function drawCover(x,y,w,h,pixel=true){
 const image=pixel?S.cover:S.originalCover;
 if(!image || (image instanceof HTMLImageElement && (!image.complete || !image.naturalWidth))){px(x,y,w,h,'#263028');t('♫',x+w/2,y+h/2-30,64,C.lime,'center');return;}
 ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high'; // covers are shown as normal artwork (no pixel effect)
 ctx.drawImage(image,Math.floor(x),Math.floor(y),Math.ceil(w),Math.ceil(h));
 ctx.imageSmoothingEnabled=false;
}
function loadImage(url){if(!url)return Promise.resolve(null);return new Promise(resolve=>{const image=new Image();image.onload=()=>resolve(image);image.onerror=()=>resolve(null);image.src=url;});}
function bg(variant='home',now=0){
 px(0,0,W,H,'#0a0d12');
 // Tiny hard-edged city lights and console scanlines.
 for(let i=0;i<45;i++){
  const x=(i*113+29)%W,y=(i*67+13)%H;
  px(x,y,((i%3)+1)*2,2,i%3===0?'#35442a':'#252a31');
 }
 for(let y=0;y<H;y+=7){px(0,y,W,1,'#10171b');}
 alphaColor('#fff',.24);
 for(let i=0;i<11;i++){
  const x=(i*48+8)%W,top=530+(i*37)%125,ww=25+(i*9)%34;
  px(x,top,ww,H-top,'#233126');
  for(let k=top+20;k<H-8;k+=19){for(let j=x+5;j<x+ww-5;j+=11){if((j+k+i)%4!==0)px(j,k,4,6,'#414e28');}}
 }
 ctx.globalAlpha=1;
 const neon=variant==='game'?C.blue:C.lime;
 px(0,0,6,H,neon+'22');px(W-6,0,6,H,C.orange+'22');
 px(0,H-10,W,10,'#111912');
}
function cornerTag(text,x,y,color=C.lime){px(x,y,7,7,color);t(text,x+13,y-3,11,C.muted);}
function topBar(title,left='◀',right=''){t(left,28,29,22,C.lime);t(title,W/2,30,18,C.white,'center',true);if(right)t(right,360,31,11,C.muted,'right');zone(16,18,55,48,()=>go('home'));px(22,66,346,2,'#424848');}
function chips(x,y,items){let xx=x;for(const [label,color] of items){const width=label.length*8+26;px(xx,y,width,24,'#171c22');px(xx,y,3,24,color);t(label,xx+11,y+5,11,C.white);xx+=width+8;}}
function sceneHome(now){
 bg('home',now);
 px(24,26,6,26,C.orange);t('VAWE',39,24,36,C.lime,'left',true);t('TAP',282,26,35,C.white,'left',true);
 t('P I X E L    R H Y T H M    A R C A D E',W/2,83,11,C.muted,'center');
 px(28,111,334,3,C.lime);
 panel(45,146,300,335,'#1a1d21','#484f52');
 drawCover(59,158,272,272,true);
 px(59,158,92,25,C.lime);t('DEMO #001',69,164,11,C.ink);
 px(59,398,272,32,'#0a0b11da');
 t('รับครับพี่',W/2,401,18,C.white,'center',true);
 t('WACHII  /  130 BPM  /  '+fmtTime(S.song?.duration),W/2,447,12,C.muted,'center');
 t('NEW TRACK LOADED',W/2,499,15,C.orange,'center',true);
 t('HIT THE BEAT. KEEP THE COMBO.',W/2,530,11,C.muted,'center');
 button('▶  START GAME',35,568,320,70,()=>go('songs'),C.lime,{size:24});
 button('⚙  TIMING / SETTINGS',64,657,262,49,()=>go('settings'),C.blue,{size:14});
 t('4 LANES  •  BIG PIXEL NOTES',W/2,742,12,C.white,'center');
 for(let i=0;i<4;i++){px(58+i*73,770,56,36,LANE_COLORS[i]);px(62+i*73,774,48,28,'#131821');t('DFJK'[i],86+i*73,780,16,LANE_COLORS[i],'center');}
 t('v0.1   /   NO LOGIN REQUIRED',W/2,825,10,C.muted,'center');
}
function sceneSongs(now){
 bg('home',now);topBar('SONG SELECT','◀',String(S.songs.indexOf(S.song)+1).padStart(2,'0')+' / '+String(S.songs.length).padStart(2,'0'));
 t('PICK YOUR NEXT TRACK',W/2,96,15,C.lime,'center');
 panel(31,136,328,505,'#191c25','#475042');
 drawCover(49,154,292,292,true);
 px(49,154,100,27,C.orange);t('FEATURED',58,160,11,C.ink);
 t(S.song?.title||'รับครับพี่',W/2,471,28,C.white,'center',true);
 t('by '+(S.song?.artist||'wachii'),W/2,513,15,C.muted,'center');
 px(57,556,276,2,'#43474d');
 t('♫  '+(S.song?.bpm||130)+' BPM',58,572,15,C.lime);
 t('◷  '+fmtTime(S.song?.duration),333,572,15,C.orange,'right');
 if(S.songs.length>1){
  px(42,596,150,48,'#232a33');px(198,596,150,48,'#232a33');
  t('◀  PREV',117,610,16,C.lime,'center');t('NEXT  ▶',273,610,16,C.lime,'center');
  zone(36,590,160,60,()=>changeSong(-1));zone(194,590,160,60,()=>changeSong(1));
 }
 button(S.preparing?'LOADING...':'▶  SELECT TRACK',44,665,302,72,()=>{if(!S.preparing)go('preplay');},C.lime,{size:21,active:!S.preparing});
 t('SWIPE OR ← → TO CHANGE TRACK',W/2,780,11,C.muted,'center');
}
function modeInfo(mode){return {easy:{label:'EASY',desc:'RELAXED • 1-BEAT',color:C.blue},normal:{label:'NORMAL',desc:'GROOVE • HALF-BEAT',color:C.lime},hard:{label:'HARD',desc:'ARCADE • RAPID NOTES',color:C.pink}}[mode];}
function scenePreplay(now){
 bg('home',now);topBar('READY TO PLAY','◀','');
 panel(24,93,342,151,'#161b21','#485443');
 drawCover(39,108,119,119,true);
 t(S.song?.title||'รับครับพี่',177,125,22,C.white,'left',true);
 t(S.song?.artist||'wachii',177,163,14,C.muted);
 t('♫ '+(S.song?.bpm||130)+' BPM',177,191,13,C.lime);
 t('CHOOSE DIFFICULTY',W/2,277,18,C.white,'center',true);
 const all=['easy','normal','hard'];
 all.forEach((mode,i)=>{
  const {label,desc,color}=modeInfo(mode),y=318+i*88,chosen=S.mode===mode;
  panel(32,y,326,72,chosen?'#253027':'#181c24',chosen?color:'#353d47');
  px(43,y+13,12,47,color);
  t(label,73,y+11,21,chosen?color:C.white,'left',true);
  t(desc,73,y+41,11,C.muted);
  t(chosen?'✓':'○',325,y+23,25,color,'center');
  zone(34,y,322,72,()=>{S.mode=mode;S.chart=S.chartsByDiff[mode]||null;});
 });
 t('Large notes  •  D F J K  •  Touch',W/2,617,12,C.muted,'center');
 button('▶  PLAY SONG',36,672,318,68,()=>startGame(),C.lime,{size:22});
 button('⚙ SYNC '+(S.offsetMs>=0?'+':'')+S.offsetMs+'ms',98,762,194,42,()=>go('settings'),C.blue,{size:14});
}
function sceneSettings(now){
 bg('home',now);topBar('TIMING SETTINGS');
 panel(24,118,342,521,'#171b24','#4b525e');
 t('AUDIO OFFSET',W/2,157,21,C.white,'center');
 t('Adjust if notes feel early / late',W/2,197,13,C.muted,'center',false,false);
 panel(80,256,230,88,'#11151d','#50585d');
 t((S.offsetMs>=0?'+':'')+S.offsetMs+' ms',W/2,280,31,C.lime,'center',true);
 button('− 25',46,384,138,67,()=>changeOffset(-25),C.blue,{size:20});
 button('+ 25',205,384,138,67,()=>changeOffset(25),C.orange,{size:20});
 t('NEGATIVE  ◀          ▶  POSITIVE',W/2,475,11,C.muted,'center');
 button('RESET',103,528,184,48,()=>{S.offsetMs=0;saveSettings();},C.pink,{size:17});
 t('Use audio time as source of truth.',W/2,605,11,C.muted,'center');
 button('✓  DONE',51,687,288,68,()=>go('preplay'),C.lime,{size:22});
}
function changeOffset(by){S.offsetMs=Math.min(250,Math.max(-250,S.offsetMs+by));saveSettings();}
function saveSettings(){try{localStorage.setItem('vawe.audioOffsetMs',S.offsetMs.toString());localStorage.setItem('vawe.volume',S.volume.toString());}catch{}}
function drawTinyHeart(x,y,color){px(x+4,y,8,4,color);px(x+15,y,8,4,color);px(x,y+4,27,9,color);px(x+4,y+13,19,4,color);px(x+8,y+17,11,4,color);px(x+12,y+21,3,4,color);}
function gameBackground(now){
  px(0,0,W,H,'#080b10');
 // Dark pixel stage with pixel shimmer and pulsing equalizer lights.
 for(let i=0;i<12;i++){
  const x=20+i*32,pulse=7+(Math.sin(now*0.004+i*0.9)+1)*7;
  px(x,130,8,pulse,i%2?C.darkLime:'#344a54');
 }
 // HUD
 px(0,0,W,120,'#11141e');px(0,118,W,4,C.lime);
 if(S.cover){drawCover(14,16,58,58,true);px(12,14,62,3,C.lime);}
 t('NOW PLAYING',85,15,11,C.lime);t(S.song?.title||'รับครับพี่',85,33,18,C.white);t(S.mode.toUpperCase()+' • '+(S.song?.bpm||130)+' BPM',85,63,11,C.muted);
 t('SCORE',376,15,11,C.muted,'right');t(S.score.toLocaleString('en-US').padStart(7,'0'),376,33,22,C.white,'right',true);
 const curT=S.scene==='countdown'?0:media.time(),totalT=media.duration()||S.song?.duration||0;
 const progress=totalT?curT/totalT:0;
 px(15,96,360,8,'#303641');px(15,96,Math.round(Math.max(0,Math.min(1,progress))*360),8,C.lime);
 t(fmtTime(curT),15,108,9,C.muted);t(fmtTime(totalT),375,108,9,C.muted,'right');
 // Playfield lane walls
 px(FIELD_X-6,FIELD_TOP-5,FIELD_W+12,FIELD_BOTTOM-FIELD_TOP+8,'#050608');
 for(let i=0;i<LANES;i++){
  const lx=FIELD_X+i*LANE_W;
  px(lx,FIELD_TOP,LANE_W,FIELD_BOTTOM-FIELD_TOP,i%2?'#171a24':'#111621');
  px(lx,FIELD_TOP,2,FIELD_BOTTOM-FIELD_TOP,LANE_COLORS[i]+'4d');
  px(lx+4,FIELD_TOP+15,LANE_W-8,3,LANE_COLORS[i]+'30');
  // Each lane is a full-width tappable region, not just a tiny note target.
  if(S.pressed.has(i)){
   px(lx+3,FIELD_TOP+4,LANE_W-6,FIELD_BOTTOM-FIELD_TOP-8,LANE_COLORS[i]+'22');
   px(lx+3,HIT_Y-24,LANE_W-6,51,LANE_COLORS[i]+'70');
  }
 }
 px(FIELD_X+FIELD_W-2,FIELD_TOP,2,FIELD_BOTTOM-FIELD_TOP,C.pink+'55');
 // Sparse industrial dashed grid line, moving with the soundtrack.
 const currT=effectiveTime();
 const phase=((currT*255)%62+62)%62;
 for(let y=FIELD_TOP-phase;y<HIT_Y;y+=62)if(y>=FIELD_TOP)px(FIELD_X+2,y,FIELD_W-4,1,'#8ca9be12');
 // Judgement line and pixelated light rods.
 px(FIELD_X-8,HIT_Y-7,FIELD_W+16,21,'#7bca5f20');
 px(FIELD_X-8,HIT_Y-4,FIELD_W+16,8,'#e4ff9c');
 px(FIELD_X-8,HIT_Y-2,FIELD_W+16,4,C.lime);
 px(FIELD_X-13,HIT_Y-14,6,29,C.orange);px(FIELD_X+FIELD_W+7,HIT_Y-14,6,29,C.orange);
 // Lane pads
 for(let i=0;i<LANES;i++){
  const x=FIELD_X+i*LANE_W;
  px(x+3,PAD_Y,LANE_W-6,51,'#050609');
  px(x+6,PAD_Y+3,LANE_W-12,45,S.pressed.has(i)?LANE_COLORS[i]:'#262b36');
  px(x+10,PAD_Y+7,LANE_W-20,37,'#10151e');
  t('DFJK'[i],x+LANE_W/2,PAD_Y+12,23,LANE_COLORS[i],'center',true);
 }
 px(0,FOOTER_Y,W,96,'#0f141c');
 for(let i=0;i<4;i++){
  const col=LANE_COLORS[i];px(27+i*87,FOOTER_Y+2,77,3,col);
 }
 t('✦',20,FOOTER_Y+13,20,C.lime);t('ACCURACY',46,FOOTER_Y+15,10,C.muted);
 const total=S.perfect+S.great+S.good+S.miss;
 const accuracy=total?Math.round(100*(S.perfect+S.great*.82+S.good*.55)/total):100;
 t(accuracy+'%',46,FOOTER_Y+33,22,C.white);
 t('LIFE',230,FOOTER_Y+15,10,C.muted);
 const liveColor=S.life<30?C.red:S.life<60?C.orange:C.lime;
 px(231,FOOTER_Y+40,128,15,'#323640');px(234,FOOTER_Y+43,Math.max(0,Math.round((S.life/100)*122)),9,liveColor);
 // Pause zone top left of playback progress track
 px(344,69,31,23,'#343b3b');t('Ⅱ',359,72,16,C.lime,'center');zone(338,60,46,42,()=>pauseGame());
}
const ARROW_UP=['...X...','..XXX..','.XXXXX.','...X...','...X...','...X...','...X...'];
function arrowCell(dir,r,c){
 const [rr,cc]={up:[r,c],left:[c,6-r],down:[6-r,6-c],right:[6-c,r]}[dir];
 return ARROW_UP[rr][cc]==='X';
}
function drawArrow(cx,cy,dir){
 const u=5,x0=Math.round(cx-3.5*u),y0=Math.round(cy-3.5*u);
 for(const [color,o] of [['#ffffff',1],['#0b1322',0]]){
  for(let r=0;r<7;r++)for(let c=0;c<7;c++){
   if(arrowCell(dir,r,c))px(x0+c*u+(o?-1:0),y0+r*u+(o?-1:0),u+(o?2:0),u+(o?2:0),color);
  }
 }
}
function drawNote(x,centerY,lane,type='tap',duration=0,dir=null){
 const y=Math.round(centerY-NOTE_H/2),color=LANE_COLORS[lane],x0=Math.round(x);
 // Large chunky 8-bit note, 86% of lane width. Sharp stepped corners, zero gradients.
 if(type==='hold' && duration>0){
  const len=Math.round(duration*NOTE_SPEED);
  const top=Math.max(FIELD_TOP,centerY-len);
  px(x0+24,top,NOTE_W-48,centerY-top,color+'9c');
  px(x0+29,top,NOTE_W-58,centerY-top,'#101721');
 }
 px(x0+5,y+10,NOTE_W-10,NOTE_H-2,'#03040a');
 px(x0+6,y-3,NOTE_W-12,NOTE_H+6,'#040609');
 px(x0,y+5,NOTE_W,NOTE_H-10,'#05060a');
 px(x0+5,y,NOTE_W-10,NOTE_H,color);
 px(x0,y+5,NOTE_W,NOTE_H-10,color);
 px(x0+4,y+7,NOTE_W-8,12,'#e9faff85');
 px(x0+5,y+25,NOTE_W-10,NOTE_H-31,'#10152150');
 px(x0+11,y+13,12,9,'#ffffffbb');
 px(x0+26,y+13,8,9,'#ffffff66');
 px(x0+NOTE_W-15,y+13,5,9,'#06070955');
 // Two black pixels in the right corner act as an arcade icon.
 px(x0+NOTE_W-21,y+31,6,7,'#0b1322');
 px(x0+NOTE_W-14,y+31,6,7,'#0b1322');
 px(x0+8,y+NOTE_H-7,NOTE_W-16,5,'#00000066');
 if(type==='swipe'&&dir)drawArrow(x0+NOTE_W/2,y+NOTE_H/2,dir);
}
function drawNotes(){
 if(!S.notes.length)return;
 const ct=effectiveTime();
 for(const n of S.notes){
  if(n.status!=='pending'&&n.status!=='holding')continue;
  const delta=n.time-ct;
  if(delta>TRAVEL_SECONDS+.14)continue;
  if(delta<-.3 && n.status!=='holding')continue;
  const x=FIELD_X+n.lane*LANE_W+(LANE_W-NOTE_W)/2;
  if(n.status==='holding'){
   // Held: the head stays on the hit line and the tail drains until the hold ends.
   const left=n.time+n.duration-ct;
   if(left>0)drawNote(x,HIT_Y,n.lane,n.type,left,n.dir);
   continue;
  }
  const mid=HIT_Y-delta*NOTE_SPEED;
  if(mid>FIELD_BOTTOM+50 || mid<FIELD_TOP-75)continue;
  drawNote(x,mid,n.lane,n.type,n.duration,n.dir);
 }
}
function drawFeedback(now){
 if(S.combo>=2){
  t('COMBO',W/2,139,13,C.white,'center',true);
  t(String(S.combo),W/2,157,35,C.lime,'center',true);
 }
 if(S.lastHit && now-S.lastHit.when<750){
  const k=(now-S.lastHit.when)/750;
  const label=S.lastHit.label;
  const color=label==='PERFECT'?C.lime:label==='GREAT'?C.blue:label==='GOOD'?C.orange:C.red;
  ctx.globalAlpha=1-k*.8;
  t(label,W/2,260-k*28,29,color,'center',true);
  ctx.globalAlpha=1;
 }
 for(const p of S.particles){
  const elapsed=(now-p.born)/p.life;
  if(elapsed>=1)continue;
  ctx.globalAlpha=Math.max(0,1-elapsed);
  px(p.x+p.vx*elapsed,p.y+p.vy*elapsed+30*elapsed*elapsed,p.size,p.size,p.color);
 }
 ctx.globalAlpha=1;
}
function sceneGame(now){
 gameBackground(now);
 ctx.save();if(S.shake>0)ctx.translate(Math.round((Math.random()-.5)*S.shake),Math.round((Math.random()-.5)*S.shake));
 drawNotes();ctx.restore();drawFeedback(now);
 if(S.scene==='game'&&S.goAt&&now-S.goAt<750)brushText('GO!',W/2,H*.42,110,C.lime,now-S.goAt,750);
}
// ── Countdown 3-2-1 (brush font like the cover art: white strokes + neon-green splatter) ──
const CD_SECONDS=3;
const BRUSH='"Permanent Marker","Sriracha",cursive';
function brushText(text,x,y,size,color,elapsed,total){
 const k=Math.min(1,elapsed/total);
 const pop=Math.min(1,elapsed/140);
 const scale=1+.7*(1-pop)*(1-pop);
 ctx.save();
 ctx.globalAlpha=k>.78?Math.max(0,1-(k-.78)/.22):1;
 ctx.translate(x,y);ctx.rotate(-.07);ctx.scale(scale,scale);
 ctx.font=size+'px '+BRUSH;ctx.textAlign='center';ctx.textBaseline='middle';
 ctx.lineJoin='round';
 ctx.lineWidth=Math.round(size*.12);ctx.strokeStyle='#05070c';ctx.strokeText(text,4,6);
 ctx.fillStyle=C.lime;ctx.fillText(text,6,8); // green offset "brush shadow"
 ctx.fillStyle=color===C.lime?'#e8ffc9':'#ffffff';ctx.fillText(text,0,0);
 // splatter dots, deterministic per text so they do not flicker
 let seed=[...text].reduce((a,c)=>a+c.charCodeAt(0),7);
 const rnd=()=>{seed=(seed*9301+49297)%233280;return seed/233280;};
 for(let i=0;i<14;i++){const a=rnd()*Math.PI*2,r=size*(.55+rnd()*.5),d=3+rnd()*7;ctx.fillStyle=i%3?C.lime:'#ffffff';ctx.beginPath();ctx.arc(Math.cos(a)*r*1.1,Math.sin(a)*r*.8,d,0,7);ctx.fill();}
 ctx.restore();
}
function sceneCountdown(now){
 gameBackground(now);
 px(0,0,W,H,'#03050a66');
 const el=(now-S.cd.start)/1000,n=Math.max(1,CD_SECONDS-Math.floor(el));
 ctx.save();ctx.font='34px Sriracha, Tahoma, sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle='#fff';ctx.fillText('พร้อมนะ!',W/2,H*.27);ctx.restore();
 brushText(String(n),W/2,H*.45,190,'#fff',(el%1)*1000,1000);
 t(S.song?.title||'',W/2,H*.64,16,C.white,'center',true);
 t(S.mode.toUpperCase(),W/2,H*.64+28,11,C.muted,'center');
}
function updateCountdown(now){
 const el=(now-S.cd.start)/1000;
 const n=CD_SECONDS-Math.floor(el);
 if(n!==S.cd.last&&n>=1){S.cd.last=n;sfx.tick(n);}
 if(el>=CD_SECONDS)beginPlayback(now);
}
function beginPlayback(now){
 // Playback has been running muted since the button press (so iOS/Safari allowed it); restart from 0 with sound.
 media.seek0();media.mute(false);media.volume(S.volume);
 S.goAt=now;sfx.go();S.scene='game';
}
function cancelCountdown(){
 if(S.scene!=='countdown')return;
 media.stopAll();media.mute(false);S.scene='preplay';
}
function scenePause(now){
 sceneGame(now);px(0,0,W,H,'#06080bdd');
 withMenuLayout(()=>{
 panel(37,246,316,348,'#171d23',C.lime);
 t('Ⅱ',W/2,270,39,C.orange,'center');
 t('PAUSED',W/2,327,28,C.white,'center',true);
 t('STAY IN THE GROOVE',W/2,367,12,C.muted,'center');
 button('▶  RESUME',63,414,264,58,()=>resumeGame(),C.lime,{size:20});
 button('↻  RESTART',63,485,264,47,()=>startGame(),C.blue,{size:18});
 button('⌂  EXIT',63,545,264,47,()=>exitGame(),C.orange,{size:18});
 });
}
function grade(){
 const n=S.perfect+S.great+S.good+S.miss;
 const accuracy=n?(S.perfect+S.great*.82+S.good*.55)/n*100:0;
 return {accuracy,letter:accuracy>=97?'S':accuracy>=89?'A':accuracy>=78?'B':accuracy>=65?'C':'D'};
}
function sceneResults(now){
 bg('home',now);
 t('TRACK COMPLETE',W/2,45,19,C.lime,'center',true);
 panel(31,111,328,522,'#1a1d27','#49554c');
 const {letter,accuracy}=grade();
 t('RANK',W/2,138,15,C.muted,'center');
 t(letter,W/2,170,122,letter==='S'?C.lime:letter==='A'?C.blue:C.orange,'center',true);
 t('FINAL SCORE',W/2,327,15,C.muted,'center');
 t(S.score.toLocaleString('en-US'),W/2,351,35,C.white,'center',true);
 px(56,421,278,2,'#3f4850');
 const data=[['ACCURACY',accuracy.toFixed(1)+'%'],['MAX COMBO',String(S.maxCombo)],['PERFECT',String(S.perfect)],['GREAT / GOOD',S.great+' / '+S.good],['MISS',String(S.miss)]];
 data.forEach(([label,val],i)=>{t(label,57,439+i*36,13,C.muted);t(val,328,439+i*36,14,i===4?C.red:C.white,'right');});
 button('↻  PLAY AGAIN',43,662,304,61,()=>startGame(),C.lime,{size:20});
 button('⌂  SONG SELECT',60,743,270,48,()=>go('songs'),C.blue,{size:16});
}
function sceneLoading(){bg();t('VAWE TAP',W/2,286,41,C.lime,'center',true);t(S.loadingMessage,W/2,361,14,C.white,'center');t('■■■■■■■□□□□□',W/2,405,21,C.lime,'center');t('INITIALIZING PIXEL ARCADE',W/2,448,12,C.muted,'center');}
// The original art board is 390×844, but iPhone browser chrome leaves far less
// vertical space. Draw compact layouts at 390 logical units across FULL width;
// NEVER scale the entire art board down and center it with horizontal gutters.
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
// v0.4: Each menu scene uses the ACTUAL logical viewport height (H).
// Components flow from the top and from the bottom, with measured non-overlapping blocks.
// Short mobile viewports can vertically scroll as a last resort; no page-wide scaling.
const SMALL_LABEL='P I X E L  R H Y T H M  A R C A D E';
function compactHeader(title,right=''){
 t('◀',22,18,23,C.lime);
 t(title,W/2,21,18,C.white,'center',true);
 if(right)t(right,370,27,10,C.muted,'right');
 px(19,62,W-38,2,'#42494b');zone(9,7,52,52,()=>go('home'));
}
// ── Home cover slideshow: covers slide and loop forever; START GAME plays the visible song ──
const SLIDE_MS=3200, SLIDE_ANIM=450;
const slide={idx:0,from:0,dir:1,t0:0};
const arts={}; // songId -> pixelated cover
function slideTo(i,dir,now=performance.now()){
 const n=S.songs.length;if(n<1)return;
 slide.from=slide.idx;slide.idx=(i+n)%n;slide.dir=dir;slide.t0=now;
}
function syncSlideToSong(){const i=S.songs.indexOf(S.song);if(i>=0){slide.idx=slide.from=i;slide.t0=performance.now();}}
function drawArt(img,x,y,w,h){
 if(!img){px(x,y,w,h,'#263028');t('♫',x+w/2,y+h/2-30,64,C.lime,'center');return;}
 ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';ctx.drawImage(img,Math.round(x),Math.round(y),Math.ceil(w),Math.ceil(h));ctx.imageSmoothingEnabled=false;
}
function artOf(song){return arts[song.id]||(song===S.song?S.cover:null);}
function drawSlideshow(x,y,w,now){
 const n=S.songs.length;if(!n)return null;
 if(n>1&&now-slide.t0>SLIDE_MS)slideTo(slide.idx+1,1,now);
 const p=Math.min(1,(now-slide.t0)/SLIDE_ANIM),e=p*p*(3-2*p);
 ctx.save();ctx.beginPath();ctx.rect(x,y,w,w);ctx.clip();
 if(p<1&&slide.from!==slide.idx){
  drawArt(artOf(S.songs[slide.from]),x-slide.dir*e*w,y,w,w);
  drawArt(artOf(S.songs[slide.idx]),x+slide.dir*(1-e)*w,y,w,w);
 }else drawArt(artOf(S.songs[slide.idx]),x,y,w,w);
 ctx.restore();
 // page dots
 if(n>1){const gap=14,x0=x+w/2-((n-1)*gap)/2;for(let i=0;i<n;i++){px(x0+i*gap-4,y+w-16,8,8,i===slide.idx?C.lime:'#ffffff55');}}
 return S.songs[p>=.5?slide.idx:slide.from];
}
function startFromHome(){
 const song=S.songs[slide.idx];
 if(song&&song!==S.song)prepareSong(song);
 go('songs');
}
function compactHome(now){
 bg('home',now);
 t('VAWE',24,14,36,C.lime,'left',true);
 t('TAP',W-24,15,34,C.white,'right',true);
 t(SMALL_LABEL,W/2,64,10,C.muted,'center');
 px(24,90,342,3,C.lime);
 const settingsY=H-57, startY=settingsY-72, taglineY=startY-30;
 const upper=105,bottom=taglineY-20,available=bottom-upper;
 const cover=Math.min(315,Math.max(165,available-72));
 const cardH=cover+68;
 const cardY=upper+Math.max(0,(available-cardH)/2);
 const coverY=cardY+10,coverX=(W-cover)/2;
 panel(27,cardY,336,cardH,'#191d22','#464e4e');
 const shown=drawSlideshow(coverX,coverY,cover,now)||S.song;
 px(coverX,coverY,118,23,C.lime);t('TRACK '+String(slide.idx+1).padStart(2,'0')+'/'+String(S.songs.length).padStart(2,'0'),coverX+9,coverY+5,10,C.ink);
 const titleY=coverY+cover+11;
 t(shown?.title||'',W/2,titleY,21,C.white,'center',true);
 t((shown?.artist||'').toUpperCase()+'  •  '+(shown?.bpm||0)+' BPM  •  '+fmtTime(shown?.duration),W/2,titleY+30,11,C.muted,'center');
 t(S.user?('♪ '+clip(S.user.name,13)):'HIT THE BEAT. KEEP THE COMBO.',S.user?24:W/2,taglineY,12,S.user?C.lime:C.orange,S.user?'left':'center');
 if(S.user){t('SIGN OUT',W-24,taglineY,12,C.muted,'right');zone(W-110,taglineY-8,100,28,signOutAndHome);}
 if(S.user&&!S.user.verified){t('✉ VERIFY EMAIL',W/2+18,taglineY,12,C.orange,'center');zone(W/2-62,taglineY-8,160,28,resendVerification);}
 button('▶  START GAME',25,startY,340,56,startFromHome,C.lime,{size:21});
 // bottom row: settings · overall ranking · wiiwave.com
 button('⚙ SETTINGS',25,settingsY,108,43,()=>go('settings'),C.blue,{size:11});
 button('🏆 RANKING',141,settingsY,108,43,()=>go('ranking'),C.orange,{size:11});
 button('WIIWAVE.COM',257,settingsY,108,43,openWiiwave,C.pink,{size:11});
}
function openWiiwave(){try{window.open('https://wiiwave.com','_blank','noopener');}catch{}}
// ── Song select: flat list (thumbnail · title · BPM · plays) with category tabs ──
const LIST_ROW=70, TAB_Y=72, TAB_H=30;
S.list={tab:'ALL',scroll:0,tabScroll:0,drag:null,reveal:true,top:0,bottom:0};
const songGenre=s=>(s.genre||'OTHER').toUpperCase();
function songTabs(){
 const counts=new Map();
 for(const s of S.songs){const g=songGenre(s);counts.set(g,(counts.get(g)||0)+1);}
 const genres=[...counts.keys()].sort((a,b)=>counts.get(b)-counts.get(a)||a.localeCompare(b));
 return ['ALL','POPULAR',...genres];
}
function songsInTab(tab=S.list.tab){
 if(tab==='ALL')return S.songs;
 if(tab==='POPULAR')return [...S.songs].sort((a,b)=>b.plays-a.plays).slice(0,10);
 return S.songs.filter(s=>songGenre(s)===tab);
}
function fmtCount(n){n=Number(n)||0;if(n<1000)return String(n);if(n<1e6)return (n/1000).toFixed(n<1e4?1:0).replace(/\.0$/,'')+'K';return (n/1e6).toFixed(1).replace(/\.0$/,'')+'M';}
// Unclamped text (t() pulls text back inside the screen, which breaks anything clipped or scrolled).
function tRaw(text,x,y,size,color,align='left'){
 text=String(text);
 ctx.font=`900 ${size}px ${/[ก-๙]/.test(text)?'Tahoma, Thonburi, Sarabun, sans-serif':'monospace'}`;
 ctx.textBaseline='top';ctx.textAlign=align;ctx.fillStyle=color;ctx.fillText(text,Math.round(x),Math.round(y));
}
function zoneIn(x,y,w,h,fn,minY=-1e9,maxY=1e9){ // click zone cut to the visible part
 const x0=Math.max(0,x),x1=Math.min(W,x+w),y0=Math.max(y,minY),y1=Math.min(y+h,maxY);
 if(x1>x0&&y1>y0)zone(x0,y0,x1-x0,y1-y0,fn);
}
async function selectSong(song){if(!song||song===S.song||S.preparing)return;playPreview(song);await prepareSong(song);}
function setTab(tab){S.list.tab=tab;S.list.scroll=0;S.list.reveal=true;}
function moveSelection(d){
 const items=songsInTab(),L=S.list,i=items.indexOf(S.song);
 const next=items[i<0?0:Math.max(0,Math.min(items.length-1,i+d))];
 if(!next)return;
 const ni=items.indexOf(next),y=ni*LIST_ROW,viewH=L.bottom-L.top;
 if(y<L.scroll)L.scroll=y;else if(y+LIST_ROW>L.scroll+viewH)L.scroll=y+LIST_ROW-viewH;
 selectSong(next);
}
function switchTab(d){const tabs=songTabs();setTab(tabs[(tabs.indexOf(S.list.tab)+d+tabs.length)%tabs.length]);}
function compactSongs(now){
 bg('home',now);
 const L=S.list,tabs=songTabs(),items=songsInTab();
 compactHeader('SONG SELECT',items.length+(items.length===1?' SONG':' SONGS'));
 // category tabs (drag sideways when they do not all fit)
 const widths=tabs.map(l=>l.length*8+26),contentW=widths.reduce((a,b)=>a+b,0)+6*(tabs.length-1)+36;
 L.tabScroll=Math.max(0,Math.min(Math.max(0,contentW-W),L.tabScroll));
 ctx.save();ctx.beginPath();ctx.rect(0,TAB_Y-2,W,TAB_H+6);ctx.clip();
 let x=18-L.tabScroll;
 tabs.forEach((label,i)=>{
  const on=label===L.tab;
  px(x,TAB_Y,widths[i],TAB_H,on?C.lime:'#232a33');
  if(!on)px(x,TAB_Y+TAB_H-3,widths[i],3,'#323a45');
  tRaw(label==='POPULAR'?'★ POPULAR':label,x+widths[i]/2,TAB_Y+9,12,on?C.ink:C.white,'center');
  zoneIn(x,TAB_Y,widths[i],TAB_H,()=>setTab(label));
  x+=widths[i]+6;
 });
 ctx.restore();
 // list
 const btnY=H-72,top=TAB_Y+TAB_H+12,bottom=btnY-12,viewH=bottom-top;
 L.top=top;L.bottom=bottom;
 const contentH=items.length*LIST_ROW,maxScroll=Math.max(0,contentH-viewH);
 if(L.reveal){const i=items.indexOf(S.song);if(i>=0)L.scroll=i*LIST_ROW-(viewH-LIST_ROW)/2;L.reveal=false;}
 L.scroll=Math.max(0,Math.min(maxScroll,L.scroll));
 ctx.save();ctx.beginPath();ctx.rect(0,top,W,viewH);ctx.clip();
 if(!items.length)tRaw('NO SONGS IN THIS TAB',W/2,top+40,13,C.muted,'center');
 items.forEach((s,i)=>{
  const y=top+i*LIST_ROW-L.scroll;
  if(y+LIST_ROW<top||y>bottom)return;
  const sel=s===S.song;
  px(20,y+2,350,64,sel?C.lime:'#2f3640');px(22,y+4,346,60,sel?'#202b19':'#191d25');
  px(28,y+8,52,52,'#0a0d12');
  const img=artOf(s);
  if(img)drawArt(img,29,y+9,50,50);else{px(29,y+9,50,50,'#263028');tRaw('♫',54,y+22,24,C.lime,'center');}
  tRaw(clip(s.title,22),92,y+10,15,sel?C.lime:C.white);
  tRaw(clip(s.artist||'—',28),92,y+30,11,C.muted);
  tRaw('♫ '+(s.bpm?Math.round(s.bpm):'—')+' BPM',92,y+47,11,C.blue);
  tRaw('▶ '+fmtCount(s.plays),178,y+47,11,C.orange);
  tRaw(fmtTime(s.duration),358,y+47,11,C.muted,'right');
  if(sel)tRaw('NOW',358,y+10,11,C.lime,'right');
  zoneIn(20,y,350,LIST_ROW-4,()=>selectSong(s),top,bottom);
 });
 ctx.restore();
 if(maxScroll>0){
  const th=Math.max(24,viewH*viewH/contentH);
  px(W-8,top,3,viewH,'#232a33');px(W-8,top+(viewH-th)*(L.scroll/maxScroll),3,th,C.lime);
 }
 button(S.preparing?'LOADING...':'▶  SELECT TRACK',25,btnY,340,56,()=>{if(!S.preparing)go('preplay')},C.lime,{size:19,active:!S.preparing});
}
function compactPreplay(now){
 bg('home',now);compactHeader('READY TO PLAY');
 const top=81,boxH=105,cover=86;
 panel(20,top,350,boxH,'#171c23','#495349');
 drawCover(31,top+9,cover,cover,true);
 t(S.song?.title||'รับครับพี่',131,top+14,21,C.white,'left',true);
 t(S.song?.artist||'wachii',131,top+48,13,C.muted);
 t('♫ '+(S.song?.bpm||130)+' BPM',131,top+75,12,C.lime);
 t('CHOOSE DIFFICULTY',W/2,205,17,C.white,'center',true);
 const baseStart=242,gap=10,playY=H-67,syncY=playY-43;
 const cardH=Math.min(76,Math.max(45,Math.floor((syncY-14-baseStart-2*gap)/3)));
 const groupH=3*cardH+2*gap;
 const cardStart=baseStart+Math.max(0,(syncY-14-baseStart-groupH)/2);
 ['easy','normal','hard'].forEach((mode,i)=>{
   const info=modeInfo(mode),y=cardStart+i*(cardH+gap),active=S.mode===mode;
   panel(27,y,336,cardH,active?'#243026':'#191e27',active?info.color:'#38434a',false);
   px(36,y+8,9,cardH-16,info.color);
   t(info.label,60,y+6,Math.min(20,Math.max(17,cardH*.33)),active?info.color:C.white,'left',true);
   t(info.desc,60,y+cardH-19,10,C.muted);
   t(active?'✓':'○',337,y+cardH/2-12,23,info.color,'center');
   zone(28,y,335,cardH,()=>{S.mode=mode;S.chart=S.chartsByDiff[mode]||null});
 });
 button('⚙ SYNC '+(S.offsetMs>=0?'+':'')+S.offsetMs+'ms',96,syncY,198,34,()=>go('settings'),C.blue,{size:12});
 button('▶  PLAY SONG',25,playY,340,56,()=>startGame(),C.lime,{size:21});
}
function compactSettings(now){
 bg('home',now);compactHeader('TIMING SETTINGS');
 const btnY=H-69;
 panel(23,82,344,btnY-95,'#171c24','#465054');
 t('AUDIO OFFSET',W/2,102,20,C.white,'center',true);
 t('ADJUST NOTE / AUDIO TIMING',W/2,144,12,C.muted,'center');
 panel(79,191,232,70,'#0e131b','#4c575c');
 t((S.offsetMs>=0?'+':'')+S.offsetMs+' ms',W/2,210,28,C.lime,'center',true);
 button('− 25',30,283,158,51,()=>changeOffset(-25),C.blue,{size:20});
 button('+ 25',202,283,158,51,()=>changeOffset(25),C.orange,{size:20});
 t('NEGATIVE ◀  ▶ POSITIVE',W/2,349,12,C.muted,'center');
 button('RESET',93,383,204,44,()=>{S.offsetMs=0;saveSettings()},C.pink,{size:17});
 t('Song audio is the source of truth.',W/2,Math.max(450,btnY-31),11,C.muted,'center');
 button('✓  DONE',32,btnY,326,58,()=>go('preplay'),C.lime,{size:21});
}
function compactLogin(now){
 bg('home',now);
 t('VAWE',24,14,36,C.lime,'left',true);t('TAP',W-24,15,34,C.white,'right',true);
 px(24,66,342,3,C.lime);
 if(!S.authReady)t('CHECKING SESSION...',W/2,Math.round(H*.4),14,C.orange,'center');
}
function wrapText(text,max){const out=[];let line='';for(const ch of String(text)){line+=ch;if(line.length>=max){out.push(line);line='';}}if(line)out.push(line);return out.slice(0,3);}
const MEDALS={1:['#ffd34d','#a8771d'],2:['#e3e9ee','#7c8791'],3:['#e8a068','#8a5326']};
// Pixel medal: ranks 1-3 get gold / silver / bronze with ribbon, others a plain grey disc.
function drawMedal(x,y,rank){
 const m=MEDALS[rank];
 if(m){
  px(x+5,y-3,5,6,'#ff596d');px(x+12,y-3,5,6,'#61e4fb');
  px(x+5,y+1,12,2,m[1]);
  px(x+6,y+2,10,2,m[1]);px(x+2,y+5,18,14,m[1]);px(x+4,y+3,14,18,m[1]);
  px(x+3,y+6,16,12,m[0]);px(x+5,y+4,12,16,m[0]);
  px(x+6,y+6,4,3,'#ffffffb0');
  t(String(rank),x+11,y+7,12,'#2a1c04','center');
 }else{
  px(x+3,y+4,16,14,'#3a414a');px(x+5,y+2,12,18,'#3a414a');
  t('#'+rank,x+11,y+7,10,C.muted,'center');
 }
}
function clip(str,n){str=String(str);return str.length>n?str.slice(0,n-1)+'…':str;}
function drawLeaderboard(x,y,w){
 const b=S.board;
 t('LEADERBOARD · '+String(S.mode).toUpperCase(),x,y,12,C.muted);
 if(b.status==='ready'&&b.data)t(b.data.total_players+(b.data.total_players===1?' PLAYER':' PLAYERS'),x+w,y,12,C.lime,'right');
 let yy=y+22;
 if(b.status==='loading'||b.status==='idle'){t('LOADING...',x+w/2,yy+30,13,C.orange,'center');return;}
 if(b.status==='error'){t('LEADERBOARD UNAVAILABLE',x+w/2,yy+30,12,C.red,'center');t(clip(b.error||'',32),x+w/2,yy+52,10,C.muted,'center');return;}
 const d=b.data;
 if(!d.top.length){t('NO SCORES YET — BE THE FIRST!',x+w/2,yy+14,12,C.muted,'center');yy+=44;}
 d.top.forEach(r=>{
  if(r.is_me)px(x-6,yy-4,w+12,32,'#2a3a1c');
  drawMedal(x,yy+1,r.rank);
  t(clip(r.name,16),x+34,yy+4,14,r.is_me?C.lime:C.white);
  t(r.score.toLocaleString('en-US'),x+w,yy+4,14,r.is_me?C.lime:C.orange,'right');
  yy+=34;
 });
 yy+=6;px(x,yy,w,2,'#42494c');yy+=10;
 if(d.me){
  px(x-6,yy-4,w+12,32,'#1d2b33');
  drawMedal(x,yy+1,d.me.rank);
  t('YOU  '+clip(S.user?.name||'',12),x+34,yy+4,14,C.blue);
  t('#'+d.me.rank+' / '+d.total_players,x+w,yy+4,14,C.blue,'right');
 }else{
  t(S.result?.failed?'FINISH THE SONG TO GET RANKED':'NOT RANKED YET',x+w/2,yy+6,12,C.muted,'center');
 }
}
function compactResults(now){
 bg('home',now);
 const failed=S.scene==='gameover';
 t(failed?'GAME OVER':'TRACK COMPLETE',W/2,20,20,failed?C.red:C.lime,'center',true);
 const btnY=H-118,cardY=52,cardBottom=btnY-10;
 panel(22,cardY,346,cardBottom-cardY,'#191d25',failed?C.red:'#475148');
 const {letter,accuracy}=grade();
 const color=failed?C.red:letter==='S'?C.lime:letter==='A'?C.blue:C.orange;
 t(failed?'F':letter,60,cardY+8,56,color,'center',true);
 t('FINAL SCORE',130,cardY+12,11,C.muted);
 t(S.score.toLocaleString('en-US'),130,cardY+30,28,C.white,'left',true);
 if(S.board.newBest)t('NEW BEST!',346,cardY+14,12,C.lime,'right');
 else if(failed)t('LIFE DEPLETED',346,cardY+14,11,C.red,'right');
 px(43,cardY+76,304,2,'#42494c');
 const cells=[['ACC',accuracy.toFixed(1)+'%'],['COMBO',String(S.maxCombo)],['P/GR/GD',S.perfect+'/'+S.great+'/'+S.good],['MISS',String(S.miss)]];
 cells.forEach(([label,v],i)=>{const cx=43+i*76+38;t(label,cx,cardY+86,10,C.muted,'center');t(v,cx,cardY+101,13,i===3?C.red:C.white,'center');});
 px(43,cardY+124,304,2,'#42494c');
 drawLeaderboard(43,cardY+134,304);
 button('↻  PLAY AGAIN',27,btnY,336,54,()=>startGame(),C.lime,{size:20});
 button('⌂  SONG SELECT',57,H-54,276,41,()=>go('songs'),C.blue,{size:16});
}
// ── Overall ranking: every song, summed per player, one tab per difficulty ──
S.rank={diff:'normal',status:'idle',data:null,error:'',token:0};
async function loadRanking(){
 const diff=S.rank.diff,token=++S.rank.token;
 S.rank.status='loading';S.rank.data=null;
 try{const data=await getOverallLeaderboard(diff,50);if(token===S.rank.token)S.rank={...S.rank,status:'ready',data,error:''};}
 catch(e){if(token===S.rank.token)S.rank={...S.rank,status:'error',data:null,error:e.message||''};}
}
function compactRanking(now){
 bg('home',now);compactHeader('OVERALL RANKING');
 t('ALL SONGS · BEST SCORES ADDED UP',W/2,76,11,C.muted,'center');
 // difficulty tabs
 ['easy','normal','hard'].forEach((mode,i)=>{
  const info=modeInfo(mode),x=25+i*115,on=S.rank.diff===mode;
  px(x,100,110,34,on?info.color:'#232a33');
  t(info.label,x+55,109,13,on?C.ink:C.white,'center');
  zone(x,100,110,34,()=>{if(S.rank.diff!==mode){S.rank.diff=mode;loadRanking();}});
 });
 const r=S.rank,btnY=H-62,top=148;
 panel(22,top,346,btnY-top-12,'#191d25','#475148');
 const x=40,w=310;let y=top+14;
 if(r.status==='loading'||r.status==='idle'){t('LOADING...',W/2,y+60,13,C.orange,'center');}
 else if(r.status==='error'){t('RANKING UNAVAILABLE',W/2,y+50,12,C.red,'center');t(clip(r.error,32),W/2,y+72,10,C.muted,'center');}
 else{
  const d=r.data;
  t(d.total_players+(d.total_players===1?' PLAYER':' PLAYERS')+' · '+d.total_songs+' SONGS',x,y,11,C.lime);
  t('TOTAL',x+w,y,11,C.muted,'right');
  y+=22;
  const meH=d.me&&!d.top.some(e=>e.is_me)?40:(d.me?0:32);
  const rows=Math.max(1,Math.floor((top+(btnY-top-12)-y-meH-8)/34));
  if(!d.top.length)t('NO SCORES YET — BE THE FIRST!',W/2,y+30,12,C.muted,'center');
  d.top.slice(0,rows).forEach(e=>{
   if(e.is_me)px(x-6,y-4,w+12,32,'#2a3a1c');
   drawMedal(x,y+1,e.rank);
   t(clip(e.name,14),x+34,y+1,13,e.is_me?C.lime:C.white);
   t(e.songs+(e.songs===1?' song':' songs'),x+34,y+17,9,C.muted);
   t(e.total.toLocaleString('en-US'),x+w,y+4,14,e.is_me?C.lime:C.orange,'right');
   y+=34;
  });
  const by=top+(btnY-top-12)-meH-4;
  if(d.me&&!d.top.slice(0,rows).some(e=>e.is_me)){
   px(x,by,w,2,'#42494c');
   px(x-6,by+6,w+12,30,'#1d2b33');
   t('YOU  #'+d.me.rank+' / '+d.total_players,x,by+14,13,C.blue);
   t(d.me.total.toLocaleString('en-US'),x+w,by+14,14,C.blue,'right');
  }else if(!d.me){
   px(x,by,w,2,'#42494c');
   t(S.user?'PLAY SONGS TO GET RANKED':'SIGN IN & PLAY TO GET RANKED',W/2,by+12,11,C.muted,'center');
  }
 }
 button('⌂  HOME',57,btnY,276,48,()=>go('home'),C.lime,{size:17});
}
function compactPause(now){
 sceneGame(now);px(0,0,W,H,'#06080bdd');
 const dialogH=360,dy=Math.round((H-dialogH)/2);
 panel(31,dy,328,dialogH,'#171d23',C.lime);
 t('Ⅱ',W/2,dy+18,37,C.orange,'center');
 t('PAUSED',W/2,dy+68,27,C.white,'center',true);
 t('STAY IN THE GROOVE',W/2,dy+106,12,C.muted,'center');
 button('▶  RESUME',52,dy+150,286,57,()=>resumeGame(),C.lime,{size:21});
 button('↻  RESTART',52,dy+218,286,47,()=>startGame(),C.blue,{size:18});
 button('⌂  EXIT',52,dy+277,286,47,()=>exitGame(),C.orange,{size:18});
}
function compactLoading(){bg();t('VAWE TAP',W/2,H*.32,38,C.lime,'center',true);t(S.loadingMessage,W/2,H*.44,13,C.white,'center');}
// Legacy artboard layout for unusually tall displays; short screens use compact scenes.

function withMenuLayout(callback){
 const realH=H;
 const scale=Math.min(1,(realH-12)/MENU_H);
 uiScale=scale;
 uiOffsetX=(W-W*scale)/2;
 uiOffsetY=(realH-MENU_H*scale)/2;
 ctx.save();
 ctx.translate(uiOffsetX,uiOffsetY);ctx.scale(scale,scale);
 H=MENU_H;
 try{callback();}
 finally{
  H=realH;ctx.restore();uiScale=1;uiOffsetX=0;uiOffsetY=0;
 }
}
function draw(now){
 clickZones=[];
 px(0,0,W,H,'#0a0d12');
 uiScale=1;uiOffsetX=0;uiOffsetY=0;
 const playing=S.scene==='game'||S.scene==='pause'||S.scene==='countdown';
 document.body.classList.toggle('is-playing',playing);
 document.body.classList.toggle('is-songs',S.scene==='songs');
 const showLogin=S.scene==='login'&&S.authReady;
 if(lp.panel.hidden===showLogin)lp.panel.hidden=!showLogin;
 if(S.scene==='game')sceneGame(now);
 else if(S.scene==='countdown')sceneCountdown(now);
 else if(S.scene==='pause')compactPause(now);
 else if(S.scene==='loading')compactLoading();
 else if(S.scene==='home')compactHome(now);
 else if(S.scene==='login')compactLogin(now);
 else if(S.scene==='songs')compactSongs(now);
 else if(S.scene==='preplay')compactPreplay(now);
 else if(S.scene==='settings')compactSettings(now);
 else if(S.scene==='ranking')compactRanking(now);
 else if(S.scene==='results'||S.scene==='gameover')compactResults(now);
}
function tick(now){
 const dt=Math.min(100,now-lastFrame);lastFrame=now;
 if(S.scene==='game')updateGame(now);
 else if(S.scene==='countdown')updateCountdown(now);
 if(S.scene!=='songs'&&!previewAudio.paused)stopPreview();
 S.shake=Math.max(0,S.shake-dt*.18);
 S.particles=S.particles.filter(p=>now-p.born<p.life);
 draw(now);requestAnimationFrame(tick);
}
// ── 15s song preview on the song-select screen ──
const previewAudio=new Audio();previewAudio.loop=true;previewAudio.preload='auto';
let previewSongId=null;
function playPreview(song){
 if(!song||S.scene!=='songs')return;
 if(previewSongId===song.id&&!previewAudio.paused)return;
 previewSongId=song.id;
 // Older songs have no cut preview yet: fall back to the start of the full track.
 const src=song.previewUrl||song.audioUrl;
 if(previewAudio.src!==src)previewAudio.src=src;
 previewAudio.currentTime=0;previewAudio.volume=Math.min(1,S.volume*.9);
 const started=previewAudio.play();
 if(started&&started.catch)started.catch(()=>{previewSongId=null;}); // blocked until a user gesture: retried on next interaction
}
function stopPreview(){if(!previewAudio.paused)previewAudio.pause();previewSongId=null;}
function go(scene){const prev=S.scene;if((scene==='songs'||scene==='preplay')&&!S.user){S.afterLogin=scene;scene='login';}
 if(scene==='songs'){S.list.reveal=true;setTimeout(()=>playPreview(S.song),0);}else stopPreview();if(scene==='home')syncSlideToSong();if(S.scene==='game'&&scene!=='pause')media.pause();if(scene!==prev)sfx.whoosh();S.scene=scene;if(scene==='ranking'){S.rank.diff=S.mode;loadRanking();}}
function effectiveTime(){return media.time()+S.offsetMs/1000;}
function resetRun(){
 S.notes=S.chart.notes.map(n=>({...n,status:'pending',hitGrade:null}));
 S.board={status:'idle',data:null,newBest:false,error:''};
 S.score=0;S.combo=0;S.maxCombo=0;S.perfect=0;S.great=0;S.good=0;S.miss=0;S.life=100;S.result=null;S.lastHit=null;S.particles=[];S.shake=0;S.pressed.clear();S.pointerLanes.clear();
}
function startGame(){
 if(S.user&&S.song){recordPlay(S.song,S.mode).catch(()=>{});}
 track('tap_game_start',{song_id:S.song?.id,difficulty:S.mode});
 // Chart is preloaded before a screen is shown. audio.play() is called directly
 // from the button event, preserving iOS/Safari's required user gesture.
 S.chart=S.chartsByDiff[S.mode]||null;
 if(!S.song||!S.chart){showError(new Error('ยังโหลดเพลงหรือ Beat Chart ไม่เสร็จ'));return;}
 resetRun();media.stopAll();
 // Start the source MUTED right now, inside the tap/click (browsers only allow playback from a gesture);
 // the 3-2-1 countdown plays over it and beginPlayback() rewinds + unmutes at GO.
 media.mute(true);media.seek0();
 S.cd={start:performance.now(),last:4};S.goAt=0;
 sfx.whoosh();
 S.scene='countdown';
 media.play().catch(()=>{S.scene='preplay';media.mute(false);showError(new Error('เปิดเสียงไม่ได้ กรุณากด PLAY อีกครั้ง หรือเปิดผ่าน localhost / HTTPS'));});
}

function pauseGame(){if(S.scene==='countdown'){cancelCountdown();return;}if(S.scene!=='game')return;media.pause();S.scene='pause';S.pressed.clear();}
async function resumeGame(){S.scene='game';try{await media.play();}catch(error){showError(error);}}
function exitGame(){media.stopAll();audio.currentTime=0;S.pressed.clear();go('songs');}
// A finished song is saved to the leaderboard; a failed run only shows the board (it is never ranked).
async function saveResult(failed){
 const song=S.song,mode=S.mode;
 track(failed?'tap_game_over':'tap_game_complete',{song_id:song?.id,difficulty:mode,score:S.score,max_combo:S.maxCombo});
 S.board={status:'loading',data:null,newBest:false,error:''};
 try{
  if(failed){S.board={status:'ready',data:await getLeaderboard(song,mode),newBest:false,error:''};}
  else{
   const r=await submitScore(song,mode,{score:S.score,maxCombo:S.maxCombo,perfect:S.perfect,great:S.great,good:S.good,miss:S.miss});
   S.board={status:'ready',data:r,newBest:!!r.new_best,error:''};
  }
 }catch(e){console.error(e);S.board={status:'error',data:null,newBest:false,error:e.message};}
}
function finishGame(){
 if(S.scene!=='game')return;
 if(S.life<=0){failGame();return;}
 media.pause();S.pressed.clear();S.pointerLanes.clear();
 // Count any missed notes after song ends, including all notes not reached by player.
 for(const n of S.notes){
  if(n.status==='pending'){n.status='miss';S.miss++;}
  else if(n.status==='holding'){holdPay(n,0,true);n.status='hit';} // song ended while held: full tail
 }
 S.maxCombo=Math.min(S.maxCombo,S.perfect+S.great+S.good);
 S.result={score:S.score,combo:S.maxCombo,grade:grade(),failed:false};S.scene='results';sfx.win();
 saveResult(false);
}
function failGame(){
 // One-way transition: stop the soundtrack, all note updates and input on this frame.
 if(S.scene!=='game'||S.life>0)return;
 S.life=0;
 media.pause();
 S.pressed.clear();S.pointerLanes.clear();
 S.result={score:S.score,combo:S.maxCombo,grade:grade(),failed:true};
 S.scene='gameover';sfx.lose();
 saveResult(true);
}
const noticeEl=document.querySelector('#notice');
let noticeTimer=0;
function showNotice(text,ms=7000){noticeEl.hidden=false;noticeEl.textContent=text;clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>{noticeEl.hidden=true;},ms);}
function showError(error){console.error(error);errorEl.hidden=false;errorEl.textContent=error.message||String(error);setTimeout(()=>{errorEl.hidden=true;},6500);}
function emitParticles(lane,grade){
 const now=performance.now(),center=FIELD_X+(lane+.5)*LANE_W;
 for(let i=0;i<17;i++){
  S.particles.push({x:center,y:HIT_Y,vx:(Math.random()-.5)*160,vy:-20-Math.random()*130,size:3+Math.round(Math.random()*7),life:350+Math.random()*300,born:now,color:grade==='miss'?C.red:LANE_COLORS[lane]});
 }
}
function reward(n,label,lane){
 n.hitGrade=label;
 if(label==='PERFECT'){S.perfect++;S.score+=300;S.life=Math.min(100,S.life+1.5);}
 if(label==='GREAT'){S.great++;S.score+=190;S.life=Math.min(100,S.life+.8);}
 if(label==='GOOD'){S.good++;S.score+=95;}
 S.combo++;S.maxCombo=Math.max(S.combo,S.maxCombo);
 S.score+=Math.min(180,Math.floor(S.combo/10)*8);
 S.shake=label==='PERFECT'?5:2;
 S.lastHit={label,when:performance.now()};
 emitParticles(lane,label);
 if(n.type==='hold'&&n.duration>0){n.status='holding';n.paid=0;} else {n.status='hit';}
 if(navigator.vibrate)try{navigator.vibrate(12);}catch{}
}
// Hold notes: the tail pays HOLD_PTS_PER_SEC for every second actually held (counted from the note's start).
const HOLD_PTS_PER_SEC=100;
function holdPay(n,tnow,full=false){
 const held=full?n.duration:Math.max(0,Math.min(n.duration,tnow-n.time));
 const target=Math.floor(HOLD_PTS_PER_SEC*held);
 if(target>n.paid){S.score+=target-n.paid;n.paid=target;}
}
function miss(n){
 if(S.scene!=='game'||n.status!=='pending')return;
 n.status='miss';S.miss++;S.life=Math.max(0,S.life-3.5);S.combo=0;
 S.lastHit={label:'MISS',when:performance.now()};
 if(S.life<=0)failGame();
}
function updateGame(now){
 if(S.scene!=='game')return;
 if(S.life<=0){failGame();return;}
 const tnow=effectiveTime();
 for(const n of S.notes){
  if(n.status==='pending' && n.time<tnow-JUDGE_WINDOWS.good)miss(n);
  // A miss may end the run. Don't process further notes after that transition.
  if(S.scene!=='game')return;
  if(n.status==='holding'){
   holdPay(n,tnow);
   if(tnow>=n.time+n.duration-.06){holdPay(n,tnow,true);n.status='hit';emitParticles(n.lane,'PERFECT');}
  }
 }
 const dur=media.duration();
 if(media.ended() || (dur && media.time()>=dur-.035))finishGame();
}
function hitLane(lane){
 if(S.scene!=='game')return;
 S.pressed.add(lane);
 const when=effectiveTime();
 let nearest=null,closest=Infinity;
 for(const n of S.notes){
  if(n.lane!==lane || n.status!=='pending' || n.type==='swipe')continue;
  const d=Math.abs(when-n.time);
  if(d<closest){closest=d;nearest=n;}
 }
 if(nearest && closest<=JUDGE_WINDOWS.good){
  const label=closest<=JUDGE_WINDOWS.perfect?'PERFECT':closest<=JUDGE_WINDOWS.great?'GREAT':'GOOD';
  reward(nearest,label,lane);
 }else{S.shake=1.5;}
}
// Swipe notes: judged when a gesture (or arrow key) in the note's direction lands near its time.
const SWIPE_MIN_PX=26;
function hitSwipe(dir,lanes){
 if(S.scene!=='game')return false;
 const when=effectiveTime();
 let nearest=null,closest=Infinity;
 for(const n of S.notes){
  if(n.type!=='swipe'||n.status!=='pending'||n.dir!==dir)continue;
  if(lanes&&!lanes.includes(n.lane))continue;
  const d=Math.abs(when-n.time);
  if(d<closest){closest=d;nearest=n;}
 }
 if(nearest&&closest<=JUDGE_WINDOWS.good+.06){
  const label=closest<=JUDGE_WINDOWS.great?'PERFECT':closest<=JUDGE_WINDOWS.good?'GREAT':'GOOD';
  reward(nearest,label,nearest.lane);
  return true;
 }
 S.shake=1.5;return false;
}
function laneAt(x){return Math.min(3,Math.max(0,Math.floor((x-FIELD_X)/LANE_W)));}
function releaseLane(lane){
 S.pressed.delete(lane);
 if(S.scene!=='game')return;
 const now=effectiveTime();
 for(const n of S.notes){
  if(n.lane===lane && n.status==='holding' && now<n.time+n.duration-.15){
    // Let go early: keep the points for the part that was held, and count the note as a MISS for the rest.
    // (The head was already counted as PERFECT/GREAT/GOOD; move it to MISS so one note is never judged twice.)
    holdPay(n,now);
    if(n.hitGrade==='PERFECT')S.perfect--;else if(n.hitGrade==='GREAT')S.great--;else if(n.hitGrade==='GOOD')S.good--;
    S.miss++;n.status='miss';S.combo=0;S.life=Math.max(0,S.life-3);
    S.lastHit={label:'MISS',when:performance.now()};
    if(S.life<=0){failGame();return;}
  }
 }
}
function coords(ev){const r=canvas.getBoundingClientRect();return{x:(ev.clientX-r.left)*W/r.width,y:(ev.clientY-r.top)*H/r.height};}
function inField(x,y){return x>=FIELD_X-6 && x<FIELD_X+FIELD_W+6 && y>=FIELD_TOP && y<FOOTER_Y;}
const pendingMenuTaps=new Map();
const swipeStarts=new Map();
canvas.addEventListener('pointermove',ev=>{
 const dr=S.list.drag;
 if(dr&&dr.id===ev.pointerId&&S.scene==='songs'){
  const {x,y}=coords(ev);
  if(dr.region==='list')S.list.scroll=dr.start-(y-dr.y);else if(dr.region==='tabs')S.list.tabScroll=dr.start-(x-dr.x);
  return;
 }
 const st=swipeStarts.get(ev.pointerId);
 if(!st||st.done||S.scene!=='game')return;
 const {x,y}=coords(ev);
 const dx=x-st.x,dy=y-st.y;
 if(Math.hypot(dx,dy)<SWIPE_MIN_PX)return;
 st.done=true;
 const dir=Math.abs(dx)>Math.abs(dy)?(dx>0?'right':'left'):(dy>0?'down':'up');
 hitSwipe(dir,[...new Set([st.lane,laneAt(x)])]);
});
canvas.addEventListener('pointerdown',ev=>{
 unlockSfx();
 const {x,y}=coords(ev);
 if(S.scene==='game' && inField(x,y)){
  ev.preventDefault();
  const lane=Math.min(3,Math.max(0,Math.floor((x-FIELD_X)/LANE_W)));
  S.pointerLanes.set(ev.pointerId,lane);swipeStarts.set(ev.pointerId,{x,y,lane,done:false});hitLane(lane);
  try{canvas.setPointerCapture(ev.pointerId);}catch{}
  return;
 }
 if(S.scene==='game'||S.scene==='pause')ev.preventDefault();
 if(S.scene==='songs'){
  const L=S.list,region=y>=L.top&&y<=L.bottom?'list':(y>=TAB_Y-4&&y<=TAB_Y+TAB_H+8?'tabs':null);
  L.drag=region?{id:ev.pointerId,x,y,region,start:region==='list'?L.scroll:L.tabScroll}:null;
 }
 pendingMenuTaps.set(ev.pointerId,{x,y});
});
function pointerRelease(ev){
 swipeStarts.delete(ev.pointerId);
 if(S.list.drag?.id===ev.pointerId)S.list.drag=null;
 const lane=S.pointerLanes.get(ev.pointerId);
 if(lane!==undefined){S.pointerLanes.delete(ev.pointerId);releaseLane(lane);return;}
 const initial=pendingMenuTaps.get(ev.pointerId);
 pendingMenuTaps.delete(ev.pointerId);
 if(!initial)return;
 const {x,y}=coords(ev);
 const mdx=x-initial.x,mdy=y-initial.y;
 if(S.scene==='home'&&Math.abs(mdx)>40&&Math.abs(mdx)>Math.abs(mdy)*1.5){slideTo(slide.idx+(mdx<0?1:-1),mdx<0?1:-1);return;}
 if(Math.hypot(mdx,mdy)>13)return;
 for(let i=clickZones.length-1;i>=0;i--){
  const z=clickZones[i];
  if(x>=z.x && x<=z.x+z.w && y>=z.y && y<=z.y+z.h){sfx.click();z.fn();break;}
 }
}
canvas.addEventListener('pointerup',pointerRelease);
canvas.addEventListener('wheel',ev=>{if(S.scene!=='songs')return;ev.preventDefault();S.list.scroll+=ev.deltaY;},{passive:false});
canvas.addEventListener('pointercancel',ev=>{
 swipeStarts.delete(ev.pointerId);
 if(S.list.drag?.id===ev.pointerId)S.list.drag=null;
 const lane=S.pointerLanes.get(ev.pointerId);
 if(lane!==undefined){S.pointerLanes.delete(ev.pointerId);releaseLane(lane);}
 pendingMenuTaps.delete(ev.pointerId);
});
const keys=['KeyD','KeyF','KeyJ','KeyK'];
const arrowKeys={ArrowUp:'up',ArrowDown:'down',ArrowLeft:'left',ArrowRight:'right'};
window.addEventListener('keydown',e=>{
 unlockSfx();
 if(e.target instanceof HTMLInputElement)return; // typing in the login form: don't treat D F J K / arrows as game keys
 if(S.scene==='home'&&(e.code==='ArrowLeft'||e.code==='ArrowRight')){e.preventDefault();const d=e.code==='ArrowRight'?1:-1;slideTo(slide.idx+d,d);return;}
 if(S.scene==='songs'&&(e.code==='ArrowLeft'||e.code==='ArrowRight')){e.preventDefault();switchTab(e.code==='ArrowRight'?1:-1);return;}
 if(S.scene==='songs'&&(e.code==='ArrowUp'||e.code==='ArrowDown')){e.preventDefault();moveSelection(e.code==='ArrowDown'?1:-1);return;}
 if(arrowKeys[e.code]&&S.scene==='game'){e.preventDefault();if(!e.repeat)hitSwipe(arrowKeys[e.code]);return;}
 if(keys.includes(e.code)){
  e.preventDefault();if(!e.repeat)hitLane(keys.indexOf(e.code));return;
 }
 if(e.code==='Escape'||e.code==='Space'){
  if(['game','pause','countdown'].includes(S.scene)){e.preventDefault();S.scene==='pause'?resumeGame():pauseGame();}
 }
 if(e.code==='Enter' && !e.repeat){if(S.scene==='login')return;else if(S.scene==='home')startFromHome();else if(S.scene==='songs')go('preplay');else if(S.scene==='preplay')startGame();else if(S.scene==='results'||S.scene==='gameover')startGame();}
});
window.addEventListener('keyup',e=>{if(e.target instanceof HTMLInputElement)return;if(keys.includes(e.code))releaseLane(keys.indexOf(e.code));});
window.addEventListener('blur',()=>{if(S.scene==='game'||S.scene==='countdown')pauseGame();stopPreview();});
document.addEventListener('visibilitychange',()=>{if(document.hidden&&(S.scene==='game'||S.scene==='countdown'))pauseGame();});
audio.addEventListener('ended',()=>finishGame());
audio.addEventListener('error',()=>{if(S.scene==='game')showError(new Error('ไม่สามารถโหลดไฟล์เสียงได้ เพลงอาจถูกถอดออกหรือเครือข่ายมีปัญหา'));});
// Cover art comes from the CDN at full size: downsample it so it keeps the pixel-art look.
// Centre-crops the cover to a square at full quality (no pixelation).
function pixelate(image,size=512){
 if(!image)return null;
 try{const c=document.createElement('canvas');c.width=c.height=size;const g=c.getContext('2d');g.imageSmoothingEnabled=true;const iw=image.naturalWidth||image.width,ih=image.naturalHeight||image.height,sq=Math.min(iw,ih)||size;g.drawImage(image,(iw-sq)/2,(ih-sq)/2,sq,sq,0,0,size,size);return c;}catch{return image;}
}
async function prepareSong(song){
 const token=++S.libraryToken;
 S.song=song;S.preparing=true;S.chart=null;S.chartsByDiff={};
 try {
  const [pixelCover,originalCover,charts]=await Promise.all([
   loadImage(song.pixelCoverUrl).then(pixelate),loadImage(song.coverUrl),
   Promise.all(['easy','normal','hard'].map(d=>getChart(song,d)))
  ]);
  if(token!==S.libraryToken){S.preparing=false;return;}
  S.cover=pixelCover;S.originalCover=originalCover;
  S.chartsByDiff={easy:charts[0],normal:charts[1],hard:charts[2]};
  S.chart=S.chartsByDiff[S.mode];
  media.stopAll();
  audio.src=song.audioUrl;audio.load();audio.volume=S.volume;
  S.preparing=false;
 } catch(error) {
  S.preparing=false;showError(error);
 }
}
async function changeSong(delta){
 if(S.preparing||S.songs.length<2)return;
 const index=S.songs.indexOf(S.song);
 const next=S.songs[(index+delta+S.songs.length)%S.songs.length];
 playPreview(next);
 await prepareSong(next);
}
async function boot(){
 try {
  S.songs=await getSongLibrary();
  await prepareSong(S.songs[0]);
  if(!S.chart)throw new Error('ไม่พบ Beat Chart ของเพลงแรก');
  S.songs.forEach(sg=>loadImage(sg.coverUrl).then(img=>{if(img)arts[sg.id]=pixelate(img);}));
  syncSlideToSong();
  S.scene='home';
 }catch(error){showError(new Error('เริ่มเกมไม่สำเร็จ: '+error.message+''));S.loadingMessage='CANNOT LOAD SONG';}
}

requestAnimationFrame(tick);
boot();
