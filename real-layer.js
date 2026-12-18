/* ===== رُتِّل: الربط الحقيقي بـSupabase (fetch فقط) ===== */
(function(){
"use strict";
var CFG = window.RATTEL_CONFIG || {};
var SB_URL = (CFG.supabaseUrl || "").replace(/\/$/, "");
var SB_KEY = CFG.supabaseAnonKey || "";
var SESSION_KEY = "rattel_session_v1";
var session = null, profile = null, realMode = false;
var cache = { plans:[], wards:[], students:[], notifications:[], adhkar:null, profiles:[], errors:[], rewards:[], liveSessions:[], linkRequests:[] };
var planTab = "basic_review";
var ADHKAR_REAL = [
  { key:"subhanallah", text:"سبحان الله وبحمده", target:100 },
  { key:"astaghfirullah", text:"أستغفر الله", target:100 },
  { key:"tahlil", text:"لا إله إلا الله وحده لا شريك له، له الملك وله الحمد وهو على كل شيء قدير", target:10 }
];
var PLAN_NAMES = { basic_review:"المراجعة الأساسية", new_memorization:"الحفظ الجديد", far_review:"المراجعة البعيدة" };
var STATUS_NAMES = { locked:"مقفول", ready:"جاهز للتسميع", requested:"بانتظار قرار المعلم", approved:"معتمد", needs_repeat:"يحتاج إعادة" };
var AMOUNT_NAMES = { half_page:"نصف وجه", full_page:"وجه كامل", two_pages:"وجهان", quarter_juz:"ربع جزء" };
var DAY_NAMES = ["الأحد","الاثنين","الثلاثاء","الأربعاء","الخميس","الجمعة","السبت"];

function esc(s){ return String(s==null?"":s).replace(/[&<>"']/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];}); }
/* أسماء السور من API مشكّلة بعلامات قرآنية (مثل U+06E1) لا يدعمها خط
   الواجهة فتختفي حروف من الاسم؛ نعرض الاسم دون تشكيل وبخط الواجهة،
   ويبقى خط المصحف لنص الآيات فقط. */
function cleanSurahName(name){
  return String(name==null?"":name)
    .replace(/[\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g,"")
    .replace(/\s+/g," ").trim();
}
function normalizeArabicSearch(q){
  return cleanSurahName(q)
    .replace(/[أإآٱ]/g,"ا").replace(/ة/g,"ه").replace(/ى/g,"ي")
    .replace(/ؤ/g,"و").replace(/ئ/g,"ي")
    .replace(/[٠-٩]/g,function(d){return "٠١٢٣٤٥٦٧٨٩".indexOf(d);});
}
function todayRiyadh(){ return new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Riyadh",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date()); }
function loading(on){ var el=document.getElementById("realLoader"); if(el) el.style.display = on ? "grid" : "none"; }
function authMsg(text, ok){
  var el=document.getElementById("authMsg"); if(!el) return;
  el.textContent=text||""; el.className="msg"+(text?(" show "+(ok?"good":"warn")):"");
}
function netErr(e){
  if(e && e.message==="Failed to fetch") return "لا يوجد اتصال بالإنترنت. تحقق من الشبكة وحاول مرة أخرى.";
  return (e && e.message) || "حدث خطأ غير متوقع، حاول مرة أخرى.";
}
function mapAuthError(m){
  m=String(m||"");
  if(/Invalid login credentials/i.test(m)) return "البريد أو كلمة السر غير صحيحة.";
  if(/already registered|already exists/i.test(m)) return "هذا البريد مسجل بالفعل، سجّل الدخول بدل إنشاء حساب.";
  if(/Password should be/i.test(m)) return "كلمة السر قصيرة، اجعلها ٦ أحرف على الأقل.";
  if(/valid email/i.test(m)) return "اكتب بريدًا إلكترونيًا صحيحًا.";
  if(/Email not confirmed/i.test(m)) return "حسابك يحتاج تأكيد البريد أولًا، افتح رسالة التأكيد ثم سجّل الدخول.";
  if(/rate limit|too many/i.test(m)) return "محاولات كثيرة، انتظر قليلًا ثم حاول مرة أخرى.";
  return m;
}
async function sbFetch(path, opts){
  opts=opts||{};
  var headers={ "apikey":SB_KEY, "Content-Type":"application/json" };
  headers["Authorization"]="Bearer "+((session&&session.access_token)||SB_KEY);
  if(opts.prefer) headers["Prefer"]=opts.prefer;
  var res;
  var ctl=(typeof AbortController!=="undefined")?new AbortController():null;
  var timer=ctl?setTimeout(function(){ctl.abort();},15000):null;
  try{
    res=await fetch(SB_URL+path,{ method:opts.method||"GET", headers:headers,
      signal:ctl?ctl.signal:undefined,
      body:opts.body!==undefined?JSON.stringify(opts.body):undefined });
  }catch(e){ throw new Error("Failed to fetch"); }
  finally{ if(timer)clearTimeout(timer); }
  var text=await res.text(), data=null;
  try{ data=text?JSON.parse(text):null; }catch(e){ data=text; }
  if(!res.ok){
    var msg=(data&&(data.message||data.msg||data.error_description||data.error))||("خطأ "+res.status);
    if(res.status===401 && session && !opts.noRetry){
      var ok=await refreshSession();
      if(ok) return sbFetch(path,Object.assign({},opts,{noRetry:true}));
    }
    throw new Error(mapAuthError(msg));
  }
  return data;
}
function saveSession(data){
  if(!data||!data.access_token) return;
  session={ access_token:data.access_token, refresh_token:data.refresh_token,
    expires_at:Math.floor(Date.now()/1000)+(data.expires_in||3600), user:data.user||null };
  try{ localStorage.setItem(SESSION_KEY,JSON.stringify(session)); }catch(e){}
}
function loadSession(){
  try{ session=JSON.parse(localStorage.getItem(SESSION_KEY)||"null"); }catch(e){ session=null; }
  return session;
}
async function refreshSession(){
  if(!session||!session.refresh_token) return false;
  try{
    var data=await sbFetch("/auth/v1/token?grant_type=refresh_token",
      {method:"POST",body:{refresh_token:session.refresh_token},noRetry:true});
    saveSession(data); return true;
  }catch(e){ return false; }
}
async function ensureSession(){
  loadSession();
  if(!session) return false;
  if(session.expires_at && session.expires_at < Math.floor(Date.now()/1000)+60){
    if(!(await refreshSession())){ session=null; try{localStorage.removeItem(SESSION_KEY);}catch(e){} return false; }
  }
  return true;
}
function rpc(name,args){ return sbFetch("/rest/v1/rpc/"+name,{method:"POST",body:args||{}}); }
function select(table,query){ return sbFetch("/rest/v1/"+table+"?"+query); }

/* ===== تحديث التطبيق ===== */
var APP_VERSION_CODE = 21;
var pendingUpdate = null;
function currentVersionCode(){
  try{ if(window.Android && Android.getVersionCode) return Android.getVersionCode(); }catch(e){}
  return APP_VERSION_CODE;
}
window.dismissUpdate=function(){
  var el=document.getElementById("updateBanner"); if(el) el.remove();
  try{ sessionStorage.setItem("rattel_update_dismissed", String(pendingUpdate?pendingUpdate.version_code:"")); }catch(e){}
};
window.startUpdate=function(){
  if(!pendingUpdate||!pendingUpdate.apk_url) return;
  if(window.Android && Android.updateApp){ Android.updateApp(pendingUpdate.apk_url); }
  else{ window.open(pendingUpdate.apk_url,"_blank"); }
  toast("جارٍ تنزيل التحديث… سيفتح التثبيت عند اكتماله");
};
function showUpdateBanner(rel){
  if(document.getElementById("updateBanner")) return;
  var el=document.createElement("div");
  el.id="updateBanner";
  el.setAttribute("style","position:fixed;right:14px;left:14px;bottom:104px;z-index:60;background:#0b4a4e;color:#fff;border-radius:20px;padding:16px;box-shadow:0 16px 34px rgba(8,63,67,.35);font-family:inherit");
  el.innerHTML='<div style="font-weight:800;font-size:17px;margin-bottom:4px">يوجد تحديث جديد ('+esc(rel.version_name||rel.version_code)+')</div>'+
    (rel.notes?'<div style="font-size:14px;line-height:1.8;color:#d7e8e6">'+esc(rel.notes)+'</div>':'')+
    '<div style="display:flex;gap:10px;margin-top:12px">'+
    '<button onclick="startUpdate()" style="flex:1;background:#e0a11c;color:#fff;border:0;border-radius:13px;padding:13px;font-weight:800;font-size:16px;font-family:inherit">حدّث الآن</button>'+
    '<button onclick="dismissUpdate()" style="flex:1;background:transparent;color:#fff;border:1.5px solid rgba(255,255,255,.55);border-radius:13px;padding:13px;font-weight:800;font-size:16px;font-family:inherit">لاحقًا</button></div>';
  document.body.appendChild(el);
}
var updateCheckBusy=false,lastUpdateCheck=0;
async function checkForUpdate(manual){
  if(!SB_URL||!SB_KEY){ if(manual)toast("تعذر فحص التحديث الآن"); return; }
  if(updateCheckBusy) return;
  updateCheckBusy=true; lastUpdateCheck=Date.now();
  try{
    var rows=await select("app_releases","select=*&order=version_code.desc&limit=1");
    var rel=rows&&rows[0];
    if(!rel||!(rel.version_code>currentVersionCode())){
      pendingUpdate=null;
      if(manual)toast("أنت على أحدث نسخة");
      return;
    }
    pendingUpdate=rel;
    var dismissed=""; try{ dismissed=sessionStorage.getItem("rattel_update_dismissed")||""; }catch(e){}
    if(manual){
      /* الفحص اليدوي طلب صريح: أعد إظهار الشريط حتى لو أُخفي في الجلسة */
      try{ sessionStorage.removeItem("rattel_update_dismissed"); }catch(e){}
      showUpdateBanner(rel);
      toast("يوجد تحديث جديد ("+(rel.version_name||rel.version_code)+")");
    }else if(dismissed!==String(rel.version_code)){
      showUpdateBanner(rel); /* لا تكرار إن كان الشريط ظاهرًا أصلًا */
    }
  }catch(e){
    if(manual)toast("تعذر فحص التحديث، تحقق من الاتصال وحاول مرة أخرى");
    /* الفحص التلقائي صامت عند غياب الشبكة أو الجدول */
  }finally{ updateCheckBusy=false; }
}
window.checkUpdateNow=function(){ checkForUpdate(true); };
function autoCheckUpdate(){
  if(document.visibilityState&&document.visibilityState!=="visible")return;
  if(Date.now()-lastUpdateCheck<60000)return; /* لا إزعاج عند تتابع focus/visibility */
  checkForUpdate(false);
}
setInterval(autoCheckUpdate,5*60*1000); /* فحص دوري كل ٥ دقائق والتطبيق مفتوح */
document.addEventListener("visibilitychange",function(){
  if(document.visibilityState==="visible")autoCheckUpdate();
});
window.addEventListener("focus",autoCheckUpdate);


/* ===== وضع «رفيقي»: طالب يحفظ بنفسه دون معلم ===== */
function isSelfMode(){ return !!(profile&&profile.role==="student"&&profile.self_mode===true); }
function selfSchemaMissing(e){
  return /register_self_student|create_self_plan|record_self_error|link_teacher_invite|self_mode|schema cache|Could not find the function/i.test((e&&e.message)||"");
}
var SELF_SCHEMA_MSG="وضع «رفيقي» غير مفعّل على قاعدة البيانات بعد: يلزم تنفيذ قسم «رفيقي» في نهاية backend/supabase/schema.sql على Supabase. حسابك محفوظ، ويمكنك إعادة المحاولة بعد التفعيل أو الانضمام بدعوة معلم.";


/* ===== دعوة برابط عميق + مسح QR =====
   QR الدعوة يشفر rattel://invite?code=XXXX فيفتح التطبيق ويملأ الرمز.
   فك QR داخل التطبيق: BarcodeDetector إن توفر، وإلا jsQR (Apache-2.0)
   مضمّنة محليًا أدناه — رخصتها الكاملة في licenses/jsQR-Apache-2.0.txt
   وفي «عن التطبيق ← التراخيص». */
function inviteDeepLink(token){ return "rattel://invite?code="+encodeURIComponent(String(token||"")); }
function extractInviteCode(text){
  text=String(text||"").trim(); if(!text)return "";
  var m=text.match(/[?&]code=([^&\s]+)/i);
  if(m){ try{return decodeURIComponent(m[1]).trim();}catch(e){return m[1].trim();} }
  m=text.match(/rattel:\/\/invite\/?([A-Za-z0-9\-_]+)/i);
  if(m)return m[1].trim();
  if(/^[A-Za-z0-9\-_]{4,}$/.test(text))return text;
  return "";
}
window.__rattelExtractInviteCode=extractInviteCode;
function applyInviteCode(code){
  code=extractInviteCode(code)||String(code||"").trim(); if(!code)return false;
  ["signupCode","claimCode"].forEach(function(id){
    var el=document.getElementById(id); if(el)el.value=code;
  });
  if(profile&&realMode){
    toast("وصلتك دعوة برمز: "+code+" — أنت مسجل دخولك بالفعل، فلم نغيّر جلستك");
    return true;
  }
  obHide(true);
  var splash=document.getElementById("splash");
  if(splash){ splash.style.display=""; splash.classList.add("active"); }
  var ui=document.getElementById("realUI"); if(ui)ui.style.display="none";
  showAuth(session?"claim":"signup");
  authMsg("مُلئ رمز الدعوة تلقائيًا، أكمل بياناتك للانضمام.",true);
  return true;
}
window.__rattelInviteCode=function(code){ return applyInviteCode(code); };
function consumeAndroidInviteCode(){
  try{
    if(window.Android&&Android.consumeInviteCode){
      var code=Android.consumeInviteCode();
      if(code)applyInviteCode(code);
    }
  }catch(e){}
  try{
    var q=new URLSearchParams(location.search||"");
    var c=q.get("code")||extractInviteCode(location.hash||"");
    if(c)applyInviteCode(c);
  }catch(e){}
}
var qrScanStream=null, qrScanTimer=null;
function stopQrScan(){
  if(qrScanTimer){clearInterval(qrScanTimer);qrScanTimer=null;}
  if(qrScanStream){qrScanStream.getTracks().forEach(function(t){t.stop();});qrScanStream=null;}
  var ov=document.getElementById("qrScanOverlay"); if(ov)ov.remove();
}
window.stopQrScan=stopQrScan;
window.scanInviteQr=async function(){
  stopQrScan();
  var ov=document.createElement("div"); ov.id="qrScanOverlay";
  ov.style.cssText="position:fixed;inset:0;z-index:9999;background:rgba(6,32,34,.96);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:20px;color:#fff;text-align:center";
  ov.innerHTML='<div style="font-size:24px;font-weight:800">مسح رمز QR للدعوة</div>'+
    '<video id="qrScanVideo" playsinline muted style="width:min(88vw,420px);aspect-ratio:1;object-fit:cover;border-radius:20px;border:4px solid #e0a11c;background:#000"></video>'+
    '<div id="qrScanStatus" style="line-height:1.9">وجّه الكاميرا إلى رمز QR…</div>'+
    '<button class="btn ghost" onclick="stopQrScan()">إلغاء والإدخال اليدوي</button>';
  document.body.appendChild(ov);
  var status=function(t){var e=document.getElementById("qrScanStatus");if(e)e.textContent=t;};
  var stream;
  try{
    stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:"environment"}},audio:false});
  }catch(e){
    status("لم نتمكن من فتح الكاميرا. اسمح بإذن الكاميرا للتطبيق من إعدادات الهاتف، أو أغلق هذه الشاشة وأدخل رمز الدعوة يدويًا.");
    return;
  }
  qrScanStream=stream;
  var video=document.getElementById("qrScanVideo");
  video.srcObject=stream;
  try{await video.play();}catch(e){}
  var detector=null;
  try{ if("BarcodeDetector" in window)detector=new BarcodeDetector({formats:["qr_code"]}); }catch(e){detector=null;}
  var canvas=document.createElement("canvas");
  qrScanTimer=setInterval(async function(){
    if(!video.videoWidth)return;
    var text="";
    try{
      if(detector){
        var codes=await detector.detect(video);
        if(codes&&codes.length)text=codes[0].rawValue||"";
      }else if(window.jsQR){
        var w=Math.min(640,video.videoWidth), h=Math.round(video.videoHeight*w/video.videoWidth);
        canvas.width=w; canvas.height=h;
        var ctx=canvas.getContext("2d",{willReadFrequently:true});
        ctx.drawImage(video,0,0,w,h);
        var img=ctx.getImageData(0,0,w,h);
        var found=window.jsQR(img.data,w,h,{inversionAttempts:"attemptBoth"});
        if(found)text=found.data||"";
      }
    }catch(e){}
    if(text){
      var code=extractInviteCode(text);
      if(code){ stopQrScan(); applyInviteCode(code); toast("تم مسح الدعوة وملء الرمز"); }
      else status("هذا الرمز ليس دعوة رُتِّل، جرّب رمز الدعوة الصحيح أو أدخله يدويًا.");
    }
  },350);
};

/* ===== auth UI ===== */
window.showAuth=function(tab){
  ["login","signup","self","claim"].forEach(function(t){
    var el=document.getElementById("auth-"+t); if(el) el.style.display=(t===tab)?"flex":"none";
    var b=document.getElementById("authtab-"+t); if(b) b.classList.toggle("on",t===tab);
  });
  /* رأس الشاشة يتبع النموذج المعروض */
  var head=document.querySelector("#splash .au-head");
  if(head)head.style.display=(tab==="login")?"":"none";
  var sp=document.getElementById("splash"); if(sp)sp.scrollTop=0;
  authMsg("");
};
/* إظهار/إخفاء كلمة السر */
window.togglePw=function(id,btn){
  var el=document.getElementById(id); if(!el)return;
  var show=el.type==="password"; el.type=show?"text":"password";
  if(btn){ btn.textContent=show?"إخفاء":"إظهار"; btn.setAttribute("aria-label",show?"إخفاء كلمة السر":"إظهار كلمة السر"); }
};
/* ===== سبلاش الإطلاق + الترحيب أول تشغيل ===== */
var ONBOARD_KEY="rattel_onboarded_v1";
function hideLaunch(){
  var l=document.getElementById("launch"); if(!l||l.classList.contains("gone"))return;
  l.classList.add("gone"); setTimeout(function(){ if(l.parentNode)l.parentNode.removeChild(l); },600);
}
function obSeen(){ try{ return localStorage.getItem(ONBOARD_KEY)==="1"; }catch(e){ return true; } }
function obShow(){
  var ob=document.getElementById("onboard"), sp=document.getElementById("splash");
  if(!ob)return;
  if(sp){ sp.classList.remove("active"); }
  ob.classList.add("active");
  var tr=document.getElementById("obTrack");
  if(tr&&!tr.dataset.bound){
    tr.dataset.bound="1";
    tr.addEventListener("scroll",function(){ obSync(); },{passive:true});
  }
  obSync();
}
function obHide(markSeen){
  var ob=document.getElementById("onboard"); if(!ob||!ob.classList.contains("active"))return;
  if(markSeen){ try{ localStorage.setItem(ONBOARD_KEY,"1"); }catch(e){} }
  ob.classList.remove("active");
  var sp=document.getElementById("splash"); if(sp){ sp.style.display=""; sp.classList.add("active"); }
}
function obIndex(){
  var tr=document.getElementById("obTrack"); if(!tr)return 0;
  var w=tr.clientWidth||1;
  return Math.round(Math.abs(tr.scrollLeft)/w);
}
function obSync(){
  var i=obIndex(), n=document.querySelectorAll("#obTrack .ob-slide").length;
  document.querySelectorAll("#obDots i").forEach(function(d,k){ d.classList.toggle("on",k===i); });
  var b=document.getElementById("obNext"); if(b)b.textContent=(i>=n-1)?"ابدأ الآن":"التالي";
}
window.obNext=function(){
  var tr=document.getElementById("obTrack"); if(!tr)return;
  var i=obIndex(), n=tr.querySelectorAll(".ob-slide").length;
  if(i>=n-1){ obFinish(); return; }
  var slide=tr.querySelectorAll(".ob-slide")[i+1];
  if(slide)slide.scrollIntoView({behavior:"smooth",block:"nearest",inline:"start"});
  setTimeout(obSync,420);
};
window.obFinish=function(){ obHide(true); showAuth("login"); };
function val(id){ var el=document.getElementById(id); return el?el.value.trim():""; }
window.doLogin=async function(){
  var email=val("loginEmail"), pass=document.getElementById("loginPass").value;
  if(!email||!pass){ authMsg("اكتب البريد وكلمة السر."); return; }
  loading(true);
  try{
    var data=await sbFetch("/auth/v1/token?grant_type=password",{method:"POST",body:{email:email,password:pass}});
    saveSession(data);
    await enterReal();
  }catch(e){ authMsg(netErr(e)); }
  loading(false);
};
window.doSignup=async function(){
  var name=val("signupName"), email=val("signupEmail"),
      pass=document.getElementById("signupPass").value, code=val("signupCode");
  if(!name||!email||!pass||!code){ authMsg("املأ الاسم والبريد وكلمة السر ورمز الدعوة."); return; }
  if(pass.length<6){ authMsg("كلمة السر قصيرة، اجعلها ٦ أحرف على الأقل."); return; }
  loading(true);
  try{
    var data=await sbFetch("/auth/v1/signup",{method:"POST",body:{email:email,password:pass,data:{name:name}}});
    if(data && data.access_token){
      saveSession(data);
      await rpc("claim_invite",{p_token:code,p_name:name});
      await enterReal();
    }else{
      authMsg("أُنشئ الحساب. أكّد بريدك من الرسالة المرسلة، ثم سجّل الدخول وأدخل رمز الدعوة.",true);
      showAuth("login");
    }
  }catch(e){ authMsg(netErr(e)); }
  loading(false);
};
window.doClaim=async function(){
  var name=val("claimName"), code=val("claimCode");
  if(!code){ authMsg("أدخل رمز الدعوة الذي وصلك من معلمك أو المدير."); return; }
  loading(true);
  try{
    await rpc("claim_invite",{p_token:code,p_name:name});
    await enterReal();
  }catch(e){ authMsg(netErr(e)); }
  loading(false);
};
window.doSelfSignup=async function(){
  var name=val("selfName"), email=val("selfEmail"),
      pass=document.getElementById("selfPass").value;
  if(!name||!email||!pass){ authMsg("املأ الاسم والبريد وكلمة السر."); return; }
  if(pass.length<6){ authMsg("كلمة السر قصيرة، اجعلها ٦ أحرف على الأقل."); return; }
  loading(true);
  try{
    var data=await sbFetch("/auth/v1/signup",{method:"POST",body:{email:email,password:pass,data:{name:name}}});
    if(data && data.access_token){
      saveSession(data);
      try{ await rpc("register_self_student",{p_name:name}); }
      catch(e){ authMsg(selfSchemaMissing(e)?SELF_SCHEMA_MSG:netErr(e)); loading(false); return; }
      await enterReal();
    }else{
      authMsg("أُنشئ الحساب. أكّد بريدك من الرسالة المرسلة، ثم سجّل الدخول واختر «أحفظ بنفسي — رفيقي».",true);
      showAuth("login");
    }
  }catch(e){ authMsg(netErr(e)); }
  loading(false);
};
window.doSelfClaim=async function(){
  var name=val("claimName");
  loading(true);
  try{
    await rpc("register_self_student",{p_name:name});
    await enterReal();
  }catch(e){ authMsg(selfSchemaMissing(e)?SELF_SCHEMA_MSG:netErr(e)); }
  loading(false);
};
window.doLogout=async function(){
  if(liveCall)endLiveCall(true);
  cleanupSelfReview();
  loading(true);
  try{ await sbFetch("/auth/v1/logout",{method:"POST",body:{}}); }catch(e){}
  try{ rtStop(); }catch(e){}
  session=null; profile=null; realMode=false; knownNotifIds=null; liveNotifQueue=[];
  var ln=document.getElementById("liveNotif"); if(ln)ln.remove();
  try{ localStorage.removeItem(SESSION_KEY); }catch(e){}
  document.getElementById("realUI").style.display="none";
  document.getElementById("splash").style.display="";
  document.getElementById("splash").classList.add("active");
  showAuth("login"); loading(false);
  toast("سجّلت الخروج");
};

/* ===== enter real mode ===== */
async function fetchProfile(){
  var rows=await select("profiles","select=*&id=eq."+session.user.id);
  profile=(rows&&rows[0])||null;
  return profile;
}
window.enterReal=async function(){
  if(!(await ensureSession())){ showAuth("login"); return; }
  loading(true);
  try{
    if(!session.user){
      var u=await sbFetch("/auth/v1/user"); session.user=u;
      try{ localStorage.setItem(SESSION_KEY,JSON.stringify(session)); }catch(e){}
    }
    await fetchProfile();
    if(!profile){
      document.getElementById("realUI").style.display="none";
      document.getElementById("splash").style.display="";
      document.getElementById("splash").classList.add("active");
      showAuth("claim");
      authMsg("حسابك جاهز، بقي ربطه برمز الدعوة.",true);
      loading(false); return;
    }
    realMode=true;
    document.getElementById("splash").classList.remove("active");
    document.getElementById("splash").style.display="none";
    document.getElementById("realUI").style.display="flex";
    await loadRealData();
    lastSyncAt=Date.now(); lastSyncError="";
    seedLiveNotifications();
    rtEnsure();
    try{ if(window.Android&&Android.requestNotificationPermission)Android.requestNotificationPermission(); }catch(e){}
    renderReal(profile.role==="student"?"home":"dash");
    consumeAndroidNotificationDestination();
    consumeAndroidInviteCode();
    checkForUpdate();
  }catch(e){
    authMsg(netErr(e));
  }
  loading(false);
};
async function loadRealData(){
  /* بناء نسخة جديدة ثم استبدالها دفعة واحدة حتى لا تفرغ الشاشة إن فشل جلب أثناء التحديث الحي */
  var next={plans:[],wards:[],students:[],notifications:[],adhkar:null,profiles:[],errors:[],rewards:[],liveSessions:[],linkRequests:[],wardCounts:null};
  var goHomeAfterLoad=false;
  /* تحديث الملف الشخصي نفسه: الربط بمعلم/تغيير المعلم/وضع رفيقي يظهر دون إعادة فتح التطبيق */
  try{
    var me=await select("profiles","select=*&id=eq."+profile.id);
    if(me&&me[0]){
      var wasSelf=isSelfMode(), oldTeacher=profile.teacher_id||null;
      Object.assign(profile,me[0]);
      /* رفيقي ارتبط بمعلم: يصبح طالبًا عاديًا في كل الشاشات من هذه اللحظة */
      if(wasSelf&&!isSelfMode()){
        try{ if(typeof cleanupSelfReview==="function"&&window.__rattelPage==="selfreview")cleanupSelfReview(); }catch(e){}
        if(window.__rattelPage==="selfreview"||window.__rattelPage==="newplan")goHomeAfterLoad=true;
        toast("ارتبطت بمعلمك: التسميع والاعتماد من الآن معه");
      }else if(oldTeacher&&profile.teacher_id&&oldTeacher!==profile.teacher_id){
        toast("تغيّر معلمك");
      }
    }
  }catch(e){}
  next.notifications=await select("notifications","select=*&user_id=eq."+profile.id+"&order=created_at.desc&limit=30")||[];
  try{
    /* الأخطاء المفتوحة/المصحَّحة كاملة دائمًا (تحجب الاعتماد)، ثم أحدث ٣٠٠ للسجل */
    var errParts=await Promise.all([
      select("errors","select=*&status=in.(open,corrected)&order=created_at.desc&limit=1000"),
      select("errors","select=*&order=created_at.desc&limit=300")
    ]);
    next.errors=mergeById(errParts[0],errParts[1]);
  }catch(e){next.errors=cache.errors||[];}
  try{next.rewards=await select("rewards","select=*&order=week_start.desc&limit=100")||[];}catch(e){next.rewards=cache.rewards||[];}
  /* إغلاق الجلسات المباشرة المعلقة في الخادم قبل قراءتها (صامت قبل تنفيذ قسمها) */
  try{ await rpc("expire_live_sessions",{}); }catch(e){}
  try{next.liveSessions=freshLiveSessions(await select("live_sessions","select=*&status=in.(waiting,active)&order=created_at.desc&limit=20")||[]);}catch(e){next.liveSessions=freshLiveSessions(cache.liveSessions||[]);}
  try{next.linkRequests=await select("rafiqi_link_requests","select=*&order=created_at.desc&limit=50")||[];}catch(e){next.linkRequests=cache.linkRequests||[];}
  if(profile.role==="student"){
    next.plans=await select("plans","select=*&student_id=eq."+profile.id+"&status=eq.active&order=created_at")||[];
    next.wards=await select("wards","select=*&student_id=eq."+profile.id+"&order=due_on.asc,seq.asc")||[];
    var period=(new Date().getHours()<15)?"morning":"evening";
    var rows=await select("adhkar_progress","select=*&student_id=eq."+profile.id+"&day=eq."+todayRiyadh()+"&period=eq."+period)||[];
    next.adhkar=rows[0]||{student_id:profile.id,day:todayRiyadh(),period:period,counts:{}};
  }else{
    var q=profile.role==="admin" ? "select=*&order=created_at"
      : "select=*&teacher_id=eq."+profile.id+"&role=eq.student&order=name";
    next.students=await select("profiles",q)||[];
    if(profile.role==="admin") next.profiles=next.students;
    /* الأوراد المفتوحة كاملة دائمًا حتى لا يختفي طلب جديد خلف سجل المعتمد،
       ثم أحدث المعتمد (للدرجات) وأحدث التسجيلات الصوتية */
    var wardParts=await Promise.all([
      select("wards","select=*&status=in.(ready,requested,needs_repeat)&order=requested_at.asc.nullslast,due_on.asc&limit=1000"),
      select("wards","select=*&status=eq.approved&order=decided_at.desc.nullslast&limit=300").catch(function(){return [];}),
      select("wards","select=*&audio_path=not.is.null&order=audio_sent_at.desc.nullslast&limit=100").catch(function(){return [];})
    ]);
    next.wards=mergeById(wardParts[0],wardParts[1],wardParts[2]).sort(function(a,b){
      return String(a.plan_id).localeCompare(String(b.plan_id))||(a.seq-b.seq);
    });
    next.plans=await select("plans","select=*&status=eq.active&order=created_at&limit=1000")||[];
    try{
      var counts=await rpc("rattel_ward_counts",{});
      if(Array.isArray(counts)){
        next.wardCounts={byPlan:{},byStudent:{}};
        counts.forEach(function(c){
          next.wardCounts.byPlan[c.plan_id]=c;
          var s=next.wardCounts.byStudent[c.student_id]||(next.wardCounts.byStudent[c.student_id]={total:0,done:0,requested:0});
          s.total+=c.total||0; s.done+=c.done||0; s.requested+=c.requested||0;
        });
      }
    }catch(e){ /* قبل تنفيذ قسمها: العدّ من الأوراد المحمّلة */ }
  }
  cache=next;
  scheduleWardReminder();
  if(goHomeAfterLoad&&realMode){ renderReal("home",false,true); }
}
async function reload(page){
  loading(true);
  try{ await loadRealData(); renderReal(page); }
  catch(e){ toast(netErr(e)); }
  loading(false);
}

/* ===== وجهات الإشعارات: الضغط يفتح المكان المقصود لا قائمة الإشعارات فقط ===== */
var pendingNotifDest=null;
function fmtDateTime(v){
  if(!v)return "";
  var d=new Date(v); if(isNaN(d.getTime()))return String(v).slice(0,16).replace("T"," ");
  try{
    return new Intl.DateTimeFormat("ar-EG",{timeZone:"Asia/Riyadh",day:"numeric",month:"long",
      hour:"numeric",minute:"2-digit"}).format(d);
  }catch(e){ return d.toLocaleString("ar-EG"); }
}
function fmtDuration(sec){
  sec=Math.max(0,Math.round(sec||0));
  var m=Math.floor(sec/60),r=sec%60;
  return ar(String(m).padStart(2,"0"))+":"+ar(String(r).padStart(2,"0"));
}
function notificationDestination(n){
  n=n||{};
  var type=String(n.type||""), title=String(n.title||"");
  var ward=n.ward_id?wardById(n.ward_id):null;
  var planId=n.plan_id||(ward&&ward.plan_id)||null;
  if(type==="link_approved"||type==="link_rejected")
    return {kind:profile&&profile.role==="student"?"home":"dash",label:"فتح الرئيسية",planId:null};
  if(type==="reward_earned"||/مكافأة|مكافآت/.test(title))
    return {kind:"rewards",label:"فتح المكافآت",planId:planId};
  if(type==="plan_updated"||/عدّل معلمك خطتك|تعديل الخطة/.test(title))
    return {kind:"plan",label:"فتح الخطة",planId:planId};
  if(type==="live_session"||/جلسة تسميع مباشرة|يسمّع مباشرة/.test(title)){
    if(profile&&profile.role!=="student")
      return {kind:"session",label:"الانضمام للجلسة المباشرة",planId:planId};
    return {kind:"home",label:"فتح وردي",planId:planId};
  }
  if(type==="ward_requested"||type==="audio_recitation"||type==="error_corrected"||
     /يطلب التسميع|تسميعًا صوتيًا|تسميع صوتي|متشابهات/.test(title)){
    if(profile&&profile.role!=="student")
      return {kind:"session",label:"فتح جلسة التسميع",planId:planId};
    return {kind:"home",label:"فتح وردي",planId:planId};
  }
  if(type==="audio_deleted"||/حُذف تسجيلك/.test(title))
    return {kind:profile&&profile.role==="student"?"home":"dash",
      label:profile&&profile.role==="student"?"تسجيل تسميع جديد":"فتح لوحة الطلبات",planId:planId};
  if(type==="ward_approved"||type==="ward_needs_repeat"||type==="far_review_due"||
     /اعتمد معلمك|إعادة الورد|المراجعة البعيدة/.test(title))
    return {kind:profile&&profile.role==="student"?"home":"dash",
      label:profile&&profile.role==="student"?"فتح وردي":"فتح لوحة الطلبات",planId:planId};
  if(n.ward_id&&profile&&profile.role!=="student")
    return {kind:"session",label:"فتح جلسة التسميع",planId:planId};
  if(planId)return {kind:"plan",label:"فتح الخطة",planId:planId};
  return {kind:"notifications",label:"عرض الإشعارات",planId:null};
}
async function markNotificationRead(n){
  if(!n||!n.id||n.read_at)return;
  n.read_at=new Date().toISOString();
  var cached=(cache.notifications||[]).filter(function(x){return x.id===n.id;})[0];
  if(cached)cached.read_at=n.read_at;
  updateBellBadge();
  try{
    await sbFetch("/rest/v1/notifications?id=eq."+encodeURIComponent(n.id),
      {method:"PATCH",body:{read_at:n.read_at},prefer:"return=minimal"});
  }catch(e){ /* التنقل لا يتعطل إن فشل التعليم كمقروء */ }
}
async function ensureWardInCache(wardId){
  if(!wardId)return null;
  var w=wardById(wardId); if(w)return w;
  try{
    var rows=await select("wards","select=*&id=eq."+encodeURIComponent(wardId));
    w=rows&&rows[0];
    if(w){
      cache.wards=(cache.wards||[]).filter(function(x){return x.id!==w.id;});
      cache.wards.push(w);
      if(w.plan_id&&!cache.plans.some(function(x){return x.id===w.plan_id;})){
        var plans=await select("plans","select=*&id=eq."+encodeURIComponent(w.plan_id)).catch(function(){return [];});
        if(plans&&plans[0])cache.plans.push(plans[0]);
      }
    }
    return w||null;
  }catch(e){ return null; }
}
async function navigateNotification(n){
  if(!realMode||!profile){ pendingNotifDest=n; return; }
  var dest=notificationDestination(n);
  await markNotificationRead(n);
  if(dest.kind==="session"){
    var w=await ensureWardInCache(n.ward_id);
    if(w&&window.openSession){ await window.openSession(w.id); return; }
    renderReal("dash"); toast("فتحت لوحة طلبات التسميع"); return;
  }
  if(dest.kind==="plan"){
    var planId=dest.planId;
    if(!planId&&n.ward_id){
      var ww=await ensureWardInCache(n.ward_id);
      planId=ww&&ww.plan_id;
    }
    if(planId&&window.openPlan){
      await window.openPlan(planId,profile.role==="student"?"plans":"students"); return;
    }
    renderReal(profile.role==="student"?"plans":"dash"); return;
  }
  if(dest.kind==="rewards"){ renderReal("rewards"); return; }
  if(dest.kind==="home"){ renderReal("home"); return; }
  if(dest.kind==="dash"){ renderReal("dash"); return; }
  renderReal("notifications");
}
window.openNotification=function(id){
  var n=(cache.notifications||[]).filter(function(x){return x.id===id;})[0]||{id:id};
  buzz(12); navigateNotification(n);
};
window.__rattelNotificationDestination=function(payload){
  var n=payload;
  try{ if(typeof payload==="string")n=JSON.parse(payload); }catch(e){ n=null; }
  if(!n||typeof n!=="object")return;
  if(!realMode||!profile){ pendingNotifDest=n; return; }
  navigateNotification(n);
};
function consumeAndroidNotificationDestination(){
  try{
    if(window.Android&&Android.consumeNotificationDestination){
      var raw=Android.consumeNotificationDestination();
      if(raw)window.__rattelNotificationDestination(raw);
    }
  }catch(e){}
  if(pendingNotifDest&&realMode&&profile){
    var n=pendingNotifDest; pendingNotifDest=null; navigateNotification(n);
  }
}

/* ===== التحديث الحي: طلبات التسميع والتغييرات تظهر دون تحديث يدوي ===== */
var knownNotifIds=null, liveBusy=false, liveBusySince=0, lastLiveCheck=0, liveFormDirty=false, liveNotifQueue=[], liveNotifShowing=false;
var lastSyncAt=0, lastSyncError="";
function syncStatusText(){
  if(lastSyncAt){
    var t=new Date(lastSyncAt);
    var hh=String(t.getHours()).padStart(2,"0"),mm=String(t.getMinutes()).padStart(2,"0"),ss=String(t.getSeconds()).padStart(2,"0");
    return "آخر مزامنة ناجحة: "+ar(hh+":"+mm+":"+ss)+(lastSyncError?" · آخر محاولة فشلت: "+lastSyncError:"");
  }
  return lastSyncError?("لم تنجح مزامنة بعد · "+lastSyncError):"لم تتم مزامنة بعد في هذه الجلسة";
}
function updateSyncIndicator(){
  var el=document.getElementById("syncStatus");
  if(el)el.textContent=syncStatusText();
}
window.syncNow=function(){ lastLiveCheck=0; liveRefresh(0); toast("جارٍ المزامنة…"); };
function seedLiveNotifications(){
  knownNotifIds={};
  (cache.notifications||[]).forEach(function(n){ knownNotifIds[n.id]=1; });
}
function liveSignature(){
  function m(list,fields){ return (list||[]).map(function(x){
    return fields.map(function(f){ return x[f]==null?"":String(x[f]); }).join("|");
  }).join(";"); }
  return [
    m(cache.notifications,["id","read_at","title","body","type","ward_id","plan_id","created_at"]),
    m(cache.wards,["id","status","audio_path","audio_sent_at","requested_at","due_on","page_from","page_to","request_note","student_id","plan_id"]),
    m(cache.plans,["id","status","page_from","page_to","surah_from","surah_to","amount","direction","starts_on","days","student_id"]),
    m([profile||{}],["id","role","teacher_id","self_mode","is_active","name"]),
    m(cache.wardCounts?Object.keys(cache.wardCounts.byPlan).map(function(k){return cache.wardCounts.byPlan[k];}):[],["plan_id","total","done","requested"]),
    m(cache.students,["id","name","role","teacher_id","is_active"]),
    m(cache.errors,["id","status","category","note","word_text","verse_key","word_position_from","word_position_to"]),
    m(cache.rewards,["id","status","title","student_id","week_start"]),
    m(cache.liveSessions,["id","ward_id","status","created_at","revealed_ayahs","revealed_updated_at"])
  ].join("#");
}
function updateBellBadge(){
  var unread=(cache.notifications||[]).filter(function(n){return !n.read_at;}).length;
  document.querySelectorAll('#realPage .iconbtn[aria-label="الإشعارات"]').forEach(function(btn){
    var badge=btn.querySelector(".badge");
    if(unread){
      if(!badge){ badge=document.createElement("span"); badge.className="badge"; btn.appendChild(badge); }
      badge.textContent=(typeof ar==="function"?ar(unread):unread);
    }else if(badge) badge.remove();
  });
}
var currentLiveNotif=null;
window.openLiveNotif=function(){
  var el=document.getElementById("liveNotif"); if(el)el.remove();
  liveNotifShowing=false;
  var n=currentLiveNotif; currentLiveNotif=null;
  if(n)navigateNotification(n);
  else if(realMode)renderReal("notifications");
  showNextLiveNotif();
};
window.closeLiveNotif=function(ev){
  if(ev)ev.stopPropagation();
  var el=document.getElementById("liveNotif"); if(el)el.remove();
  liveNotifShowing=false; currentLiveNotif=null; showNextLiveNotif();
};
function showNextLiveNotif(){
  if(liveNotifShowing||!liveNotifQueue.length)return;
  var n=liveNotifQueue.shift();
  currentLiveNotif=n;
  liveNotifShowing=true;
  var el=document.createElement("div");
  el.id="liveNotif";
  el.setAttribute("style","position:fixed;right:14px;left:14px;top:calc(14px + env(safe-area-inset-top));z-index:80;"+
    "background:linear-gradient(145deg,#117076,#07363a);color:#fff;border-radius:20px;padding:15px 17px;"+
    "box-shadow:0 20px 44px rgba(8,63,67,.45);font-family:inherit;cursor:pointer;animation:bannerIn .5s both");
  el.onclick=function(){ openLiveNotif(); };
  el.innerHTML='<div style="display:flex;gap:10px;align-items:flex-start">'+
    '<div style="flex:1"><div style="font-weight:900;font-size:16.5px">'+esc(n.title||"إشعار جديد")+'</div>'+
    (n.body?'<div style="font-size:14px;line-height:1.75;color:#d7e8e6;margin-top:2px">'+esc(n.body)+'</div>':"")+
    '<div style="font-size:12.5px;color:#f3c96b;font-weight:800;margin-top:5px">اضغط: '+esc(notificationDestination(n).label)+'</div></div>'+
    '<button aria-label="إغلاق" onclick="closeLiveNotif(event)" style="background:rgba(255,255,255,.16);color:#fff;border:0;'+
    'border-radius:11px;width:34px;height:34px;font-size:17px;font-family:inherit;cursor:pointer">×</button></div>';
  document.body.appendChild(el);
  setTimeout(function(){
    if(document.getElementById("liveNotif")===el){ el.remove(); liveNotifShowing=false; currentLiveNotif=null; showNextLiveNotif(); }
  },6500);
}
function announceNewNotifications(list){
  if(!list.length)return;
  try{ if(navigator.vibrate)navigator.vibrate([90,50,90]); }catch(e){}
  list.slice(0,5).forEach(function(n){
    try{
      if(window.Android&&Android.showNotificationDest)
        Android.showNotificationDest(n.title||"رُتِّل",n.body||"لديك إشعار جديد",
          n.type||"",n.ward_id||"",n.plan_id||"",n.reward_id||"",n.id||"");
      else if(window.Android&&Android.showNotification)
        Android.showNotification(n.title||"رُتِّل",n.body||"لديك إشعار جديد");
    }catch(e){}
  });
  /* الأحدث أولًا في القائمة؛ اعرض الأقدم أولًا حتى يقرأ بالترتيب */
  list.slice().reverse().forEach(function(n){ liveNotifQueue.push(n); });
  showNextLiveNotif();
}
function livePageBusy(){
  var page=window.__rattelPage||"";
  /* لا إعادة رسم أثناء نموذج أو جلسة تسميع أو مصحف يقرأ/يستمع أو أذكار أو إعدادات */
  if(["newplan","planedit","session","mushaf","adhkar","livecall","selfreview"].indexOf(page)>=0)return true;
  if(page==="rewards"&&profile&&profile.role!=="student")return true; /* نموذج إنشاء مكافأة */
  try{ if(typeof recorder!=="undefined"&&recorder&&
        (recorder.state==="recording"||recorder.state==="paused"))return true; }catch(e){}
  try{ if(typeof recState!=="undefined"&&recState&&
        ["starting","recording","paused","preview","uploading"].indexOf(recState.phase)>=0)return true; }catch(e){}
  try{
    var playing=document.querySelectorAll("#realPage audio");
    for(var i=0;i<playing.length;i++)if(!playing[i].paused&&!playing[i].ended)return true;
  }catch(e){}
  if(liveFormDirty)return true;
  var ae=document.activeElement;
  if(ae&&/^(INPUT|SELECT|TEXTAREA)$/.test(ae.tagName)&&document.getElementById("realPage")&&
     document.getElementById("realPage").contains(ae))return true;
  return false;
}
async function refreshDetailSilently(page){
  try{
    if((page==="student"||page==="studentreport")&&typeof studentDetail!=="undefined"&&studentDetail.id){
      var id=studentDetail.id;
      var r=await Promise.all([
        select("profiles","select=*&id=eq."+id),
        select("plans","select=*&student_id=eq."+id+"&order=created_at").catch(function(){return [];}),
        select("wards","select=*&student_id=eq."+id+"&order=due_on.desc,seq.desc&limit=500").catch(function(){return [];}),
        select("errors","select=*&student_id=eq."+id+"&order=created_at.desc&limit=300").catch(function(){return [];}),
        select("rewards","select=*&student_id=eq."+id+"&order=week_start.desc&limit=100").catch(function(){return [];})
      ]);
      if(studentDetail.id===id&&(window.__rattelPage==="student"||window.__rattelPage==="studentreport"))
        studentDetail.data={profile:(r[0]&&r[0][0])||null,plans:r[1]||[],wards:r[2]||[],errors:r[3]||[],rewards:r[4]||[]};
    }else if(page==="plan"&&typeof planDetail!=="undefined"&&planDetail.id){
      var pid=planDetail.id;
      var plans=await select("plans","select=*&id=eq."+pid);
      var plan=plans&&plans[0]; if(!plan)return;
      var r2=await Promise.all([
        select("wards","select=*&plan_id=eq."+pid+"&order=seq.asc").catch(function(){return [];}),
        select("errors","select=*&student_id=eq."+plan.student_id+"&order=created_at.desc&limit=500").catch(function(){return [];}),
        select("profiles","select=*&id=eq."+plan.student_id).catch(function(){return [];})
      ]);
      if(planDetail.id!==pid||window.__rattelPage!=="plan")return;
      var wards=r2[0]||[],ids={}; wards.forEach(function(w){ids[w.id]=1;});
      planDetail.data={plan:plan,wards:wards,
        errors:(r2[1]||[]).filter(function(e){return ids[e.ward_id];}),
        student:(r2[2]&&r2[2][0])||null};
    }
  }catch(e){ /* صامت: البيانات الأساسية حدّثت على أي حال */ }
}

/* ===== حماية من الجلسات اليتيمة: إن حُذفت البيانات/الحسابات أثناء جلسة
   مباشرة، تنتهي المكالمة محليًا فورًا عند أول مزامنة حية ===== */
var deletedAccountHandling=false;
async function forceDeletedAccountLogout(){
  if(deletedAccountHandling)return;
  deletedAccountHandling=true;
  try{ if(typeof cleanupLiveCall==="function")cleanupLiveCall(); }catch(e){}
  try{ cleanupSelfReview(); }catch(e){}
  try{ rtStop(); }catch(e){}
  session=null; profile=null; realMode=false; knownNotifIds=null; liveNotifQueue=[];
  var ln=document.getElementById("liveNotif"); if(ln)ln.remove();
  try{ localStorage.removeItem(SESSION_KEY); }catch(e){}
  var ui=document.getElementById("realUI"); if(ui)ui.style.display="none";
  var sp=document.getElementById("splash");
  if(sp){ sp.style.display=""; sp.classList.add("active"); }
  showAuth("login");
  authMsg("انتهت الجلسة: لم يعد حسابك موجودًا، سجّل الدخول بحساب صحيح.",true);
  toast("انتهت الجلسة");
  deletedAccountHandling=false;
}
function terminateVanishedLiveSession(){
  if(!liveCall)return;
  cleanupLiveCall();
  renderLiveCallBar();
  toast("انتهت الجلسة");
  if(window.__rattelPage==="livecall"||window.__rattelPage==="session")
    renderReal("home");
  else if(realMode)renderReal(window.__rattelPage||"home",true);
}
async function verifyLiveExistence(){
  if(!realMode||!profile||!session)return true;
  /* ١) ملفي نفسه ما زال موجودًا؟ */
  var mine=await select("profiles","select=id,is_active&id=eq."+profile.id);
  if(!mine||!mine.length||mine[0].is_active===false){
    await forceDeletedAccountLogout();
    return false;
  }
  /* ٢) صف الجلسة المباشرة ما زال موجودًا ومفتوحًا؟ وحساب الطرف الآخر؟ */
  if(liveCall&&liveCall.sessionId){
    var rows=await select("live_sessions","select=*&id=eq."+liveCall.sessionId);
    var row=rows&&rows[0];
    if(!row||row.status==="ended"){
      terminateVanishedLiveSession();
      return true;
    }
    var peerId=liveCall.role==="student"?row.teacher_id:row.student_id;
    if(peerId){
      if(liveCall.peerId&&liveCall.peerId!==peerId){
        terminateVanishedLiveSession(); return true;
      }
      liveCall.peerId=peerId;
      /* المعلم/المدير يستطيع رؤية ملف الطالب؛ الطالب لا يرى ملف معلمه بـRLS
         فيُعتمد عنده على teacher_id في صف الجلسة (يُصفَّر عند حذف المعلم) */
      if(liveCall.role!=="student"){
        var peer=await select("profiles","select=id&id=eq."+peerId);
        if(!peer||!peer.length){ terminateVanishedLiveSession(); return true; }
      }
    }else if(liveCall.peerId){
      /* كان للجلسة طرف آخر ثم اختفى (حُذف حسابه فصُفِّر teacher_id) */
      terminateVanishedLiveSession();
      return true;
    }
  }
  return true;
}

async function liveRefresh(minGap){
  if(!realMode||!profile||!session)return;
  if(liveBusy&&Date.now()-liveBusySince>25000)liveBusy=false; /* فك تجمّد طلب عالق */
  if(liveBusy)return;
  if(Date.now()-lastLiveCheck<(minGap==null?8000:minGap))return;
  liveBusy=true; liveBusySince=Date.now(); lastLiveCheck=Date.now();
  var pageAtStart=window.__rattelPage||"";
  try{
    var before=liveSignature();
    await loadRealData();
    lastSyncAt=Date.now(); lastSyncError=""; updateSyncIndicator();
    if(!realMode||!profile)return;
    if(!(await verifyLiveExistence()))return; /* حساب/جلسة محذوفة: إنهاء فوري */
    if(knownNotifIds===null)seedLiveNotifications();
    var fresh=(cache.notifications||[]).filter(function(n){ return !knownNotifIds[n.id]&&!n.read_at; });
    seedLiveNotifications();
    var changed=liveSignature()!==before;
    syncLiveSharedFromCache(); /* احتياط: إظهار الآيات/الأخطاء لو فات البث */
    if(fresh.length)announceNewNotifications(fresh);
    updateBellBadge();
    if(changed&&window.__rattelPage===pageAtStart&&!livePageBusy()){
      await refreshDetailSilently(pageAtStart);
      if(realMode&&window.__rattelPage===pageAtStart&&!livePageBusy())
        renderReal(pageAtStart,true); /* مع الحفاظ على موضع التمرير */
    }
    /* إن كانت الشاشة مشغولة: البيانات والعدّادات حدّثت، وإعادة الرسم عند التنقل */
  }catch(e){ lastSyncError=netErr(e); updateSyncIndicator(); /* صامت للمستخدم؛ المحاولة التالية بعد ١٥ ثانية */ }
  finally{ liveBusy=false; }
}
setInterval(function(){ liveRefresh(0); },15000); /* فحص حي كل ١٥ ثانية والتطبيق مفتوح ومسجل */

/* ===== الوصول الفوري: اشتراك Supabase Realtime في إشعاراتي =====
   كل حدث بين الطالب والمعلم (طلب تسميع/جلسة مباشرة/اعتماد/إعادة/تصحيح)
   يُدرج إشعارًا للطرف الآخر؛ فبمجرد إدراجه يصل هنا عبر WebSocket
   ونُحدّث فورًا بدل انتظار الفحص الدوري (الذي يبقى احتياطًا). */
var rt={ws:null,uid:null,token:null,ref:1,hb:null,retry:0,timer:null,joined:false};
function rtSend(msg){ try{ if(rt.ws&&rt.ws.readyState===1)rt.ws.send(JSON.stringify(msg)); }catch(e){} }
function rtTopic(){ return "realtime:rattel-notif-"+rt.uid; }
function rtKick(){
  /* تحديث فوري؛ إن كان تحديث جارٍ أعد المحاولة بعده مباشرة */
  if(liveBusy){ setTimeout(rtKick,700); return; }
  lastLiveCheck=0; liveRefresh(0);
}
function rtStop(){
  if(rt.timer){clearTimeout(rt.timer);rt.timer=null;}
  if(rt.hb){clearInterval(rt.hb);rt.hb=null;}
  var ws=rt.ws; rt.ws=null; rt.joined=false;
  if(ws){ try{ ws.onclose=null; ws.close(); }catch(e){} }
}
function rtSchedule(){
  if(rt.timer)return;
  var wait=Math.min(30000,1000*Math.pow(2,rt.retry++));
  rt.timer=setTimeout(function(){ rt.timer=null; rtEnsure(); },wait);
}
function rtEnsure(){
  if(!realMode||!profile||!session||!session.access_token||!SB_URL||typeof WebSocket==="undefined"){ rtStop(); return; }
  if(rt.ws&&rt.uid===profile.id&&(rt.ws.readyState===0||rt.ws.readyState===1)){
    /* تجديد رمز الدخول على نفس الاتصال */
    if(rt.joined&&rt.token!==session.access_token){
      rt.token=session.access_token;
      rtSend({topic:rtTopic(),event:"access_token",payload:{access_token:rt.token},ref:String(++rt.ref)});
    }
    return;
  }
  rtStop();
  rt.uid=profile.id; rt.token=session.access_token; rt.ref=1;
  var ws;
  try{ ws=new WebSocket(liveSignalUrl()); }catch(e){ rtSchedule(); return; }
  rt.ws=ws;
  ws.onopen=function(){
    rtSend({topic:rtTopic(),event:"phx_join",ref:"1",join_ref:"1",payload:{
      config:{broadcast:{self:false},presence:{key:""},private:false,
        postgres_changes:[{event:"INSERT",schema:"public",table:"notifications",filter:"user_id=eq."+rt.uid}]},
      access_token:rt.token}});
    rt.hb=setInterval(function(){
      rtSend({topic:"phoenix",event:"heartbeat",payload:{},ref:String(++rt.ref)});
    },25000);
  };
  ws.onmessage=function(ev){
    if(rt.ws!==ws)return;
    var msg; try{ msg=JSON.parse(ev.data); }catch(e){ return; }
    if(msg.event==="phx_reply"&&msg.ref==="1"){
      if(msg.payload&&msg.payload.status==="ok"){ rt.joined=true; rt.retry=0; rtKick(); }
      else rtStop(), rtSchedule();
      return;
    }
    if(msg.event==="postgres_changes"){ rtKick(); return; }
    if(msg.event==="system"&&msg.payload&&msg.payload.status==="error"){
      /* مثلًا انتهاء الرمز: جدّد الجلسة وأعد الاتصال */
      rtStop(); refreshSession().finally(rtSchedule); return;
    }
    if(msg.event==="phx_error"||msg.event==="phx_close"){ rtStop(); rtSchedule(); }
  };
  ws.onclose=function(){ if(rt.ws===ws){ rtStop(); rtSchedule(); } };
  ws.onerror=function(){};
}
setInterval(rtEnsure,20000);
document.addEventListener("visibilitychange",function(){ if(document.visibilityState==="visible")rtEnsure(); });
document.addEventListener("visibilitychange",function(){
  if(document.visibilityState==="visible")liveRefresh(8000);
});
window.addEventListener("focus",function(){ consumeAndroidNotificationDestination(); consumeAndroidInviteCode(); liveRefresh(8000); });
document.addEventListener("input",function(e){
  var rp=document.getElementById("realPage");
  if(rp&&e.target&&rp.contains(e.target)&&/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName))
    liveFormDirty=true;
},true);

/* ===== rendering helpers ===== */
/* دمج قوائم صفوف بلا تكرار (الأولى أولًا) */
function mergeById(){
  var seen={},out=[];
  for(var i=0;i<arguments.length;i++)(arguments[i]||[]).forEach(function(x){
    if(x&&x.id&&!seen[x.id]){seen[x.id]=1;out.push(x);}
  });
  return out;
}
/* الجلسات المباشرة الصالحة فقط: نفس مهلة الخادم (انتظار ١٥ دقيقة، مكالمة ٣ ساعات)
   حتى لا تظهر جلسة معلقة لم يُغلقها الخادم بعد */
function freshLiveSessions(list){
  var now=Date.now();
  return (list||[]).filter(function(s){
    if(!s||["waiting","active"].indexOf(s.status)<0)return false;
    var t=new Date(s.created_at).getTime();
    if(isNaN(t))return true;
    return now-t<(s.status==="waiting"?15*60000:3*3600000);
  });
}
/* طالب بلا معلم وليس في رفيقي (حُذف معلمه مثلًا): طلباته تصل للمدير */
function isOrphanStudent(id){
  var s=(cache.students||[]).filter(function(u){return u.id===id;})[0];
  return !!(s&&s.role==="student"&&!s.teacher_id&&!s.self_mode);
}
/* ما يعرضه المدير في لوحة القرار: طلابه + الطلاب بلا معلم */
function adminHandles(id){ return isMyStudent(id)||isOrphanStudent(id); }
/* عدّادات الأوراد من الخادم للمعلم/المدير (الأوراد المقفولة لا تُحمَّل كلها) */
function serverPlanCounts(planId){
  return (profile&&profile.role!=="student"&&cache.wardCounts&&cache.wardCounts.byPlan[planId])||null;
}
function studentWardCounts(id){
  var c=cache.wardCounts&&cache.wardCounts.byStudent[id];
  if(c)return c;
  var ws=cache.wards.filter(function(w){return w.student_id===id;});
  return {total:ws.length,done:ws.filter(function(w){return w.status==="approved";}).length,
    requested:ws.filter(function(w){return w.status==="requested";}).length};
}
function planOf(ward){ return cache.plans.filter(function(p){return p.id===ward.plan_id;})[0]||{}; }
function studentName(id){
  if(profile&&id===profile.id) return profile.name||"أنا";
  var s=cache.students.filter(function(x){return x.id===id;})[0];
  return s?(s.name||"طالب"):"طالب";
}
function planProgress(plan){
  var ws=cache.wards.filter(function(w){return w.plan_id===plan.id;});
  var done=ws.filter(function(w){return w.status==="approved";}).length;
  var total=ws.length, sc=serverPlanCounts(plan.id);
  if(sc){ total=sc.total||0; done=sc.done||0; }
  return {total:total,done:done,pct:total?Math.round(done*100/total):0,
    current:ws.filter(function(w){return w.status!=="approved";})[0]||null};
}
/* أيقونات Lucide (ISC) موحدة: شبكة ٢٤ وخط ٢ — المسارات من lucide.dev */
var CARD_ICONS={
 basic_review:'<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"/>',
 new_memorization:'<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
 far_review:'<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
 check:'<path d="M20 6 9 17l-5-5"/>',
 clock:'<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
 users:'<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
 alert:'<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
 target:'<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
 mic:'<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/>',
 bell:'<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
 book:'<path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/>'};
function cardIcon(kind,cls){
  return '<span class="cardic '+(cls||"")+'"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+(CARD_ICONS[kind]||CARD_ICONS.book)+'</svg></span>';
}
function statCard(value,label,hot,icon){
  return '<div class="stat'+(hot?" hot":"")+'">'+cardIcon(icon,hot?"gold":"")+'<b>'+ar(value)+'</b><small>'+esc(label)+'</small></div>';
}
function pillFor(status){
  var cls=status==="approved"?"ok":(status==="locked"?"lock":"due");
  return '<span class="pill '+cls+'">'+esc(STATUS_NAMES[status]||status)+'</span>';
}

function planRowReal(plan){
  var pr=planProgress(plan);
  var sub=pr.total?("أنجزت "+ar(pr.done)+" من "+ar(pr.total)+" وردًا · الصفحات "+ar(plan.page_from)+"–"+ar(plan.page_to))
                 :("الصفحات "+ar(plan.page_from)+"–"+ar(plan.page_to));
  return '<button class="plan plan-'+plan.type+'" onclick="openPlan(\''+plan.id+'\',window.__rattelPage||\'plans\')">'+
    '<span class="pinfo"><b>'+esc(PLAN_NAMES[plan.type]||plan.type)+'</b><small>'+sub+'</small>'+
    '<span class="bar"><i style="width:'+pr.pct+'%"></i></span>'+
    '<span class="planfoot">'+(pr.current?pillFor(pr.current.status):'<span class="pill ok">مكتملة</span>')+
    '</span></span>'+
    '<span class="plan-pct">'+ar(pr.pct)+'٪</span></button>';
}

function header(title,sub){
  var initial=(profile.name||"ر").trim().charAt(0)||"ر";
  var unread=cache.notifications.filter(function(n){return !n.read_at;}).length;
  return '<div class="top"><div class="avatar">'+esc(initial)+'</div>'+
    '<div class="top-txt"><div class="hi">'+esc(title)+'</div><div class="date">'+esc(sub||"")+'</div></div>'+
    '<div class="top-actions">'+
    '<button class="iconbtn" onclick="realGo(\'notifications\')" aria-label="الإشعارات">'+
    lucide("bell")+
    (unread?'<span class="badge">'+ar(unread)+'</span>':"")+'</button>'+
    '<button class="iconbtn" onclick="realGo(\'settings\')" aria-label="الإعدادات">'+
    lucide("settings")+'</button></div></div>';
}

function emptyBox(text,action,icon){
  return '<div class="emptybox">'+cardIcon(icon||"book","big")+
    '<p>'+esc(text)+'</p>'+(action||"")+'</div>';
}
function notifList(){
  if(!cache.notifications.length) return emptyBox("لا إشعارات بعد. متى وصلك جديد من معلمك أو وردك سيظهر هنا.","","bell");
  return cache.notifications.map(function(n){
    var dest=notificationDestination(n);
    return '<button class="note note-link" style="'+(n.read_at?"opacity:.68":"")+
      '" onclick="openNotification(\''+n.id+'\')"><b>'+esc(n.title)+'</b>'+
      (n.body?'<small>'+esc(n.body)+'</small>':"")+
      '<small>'+esc(fmtDateTime(n.created_at))+(n.read_at?"":" · جديد")+'</small>'+
      '<span class="note-go"><span>'+esc(dest.label)+'</span><span aria-hidden="true">‹</span></span></button>';
  }).join("");
}

/* ===== student pages ===== */
function dueWard(){
  var open=cache.wards.filter(function(w){return ["ready","requested","needs_repeat"].indexOf(w.status)>=0;});
  open.sort(function(a,b){
    var fa=planOf(a).type==="far_review"?0:1, fb=planOf(b).type==="far_review"?0:1;
    if(fa!==fb) return fa-fb;
    return String(a.due_on).localeCompare(String(b.due_on))||a.seq-b.seq;
  });
  return open[0]||null;
}
/* ===== حزمة الطالب: نشاط وسلسلة أيام وتذكير الورد ===== */
var ACTIVITY_KEY="rattel_activity_v1", REMINDER_KEY="rattel_reminder_v1", DRILL_DONE_KEY="rattel_drill_done_v1";
function localJson(key,fallback){
  try{ var v=JSON.parse(localStorage.getItem(key)||"null"); return v==null?fallback:v; }
  catch(e){ return fallback; }
}
function saveLocalJson(key,v){ try{ localStorage.setItem(key,JSON.stringify(v)); }catch(e){} }
function logActivity(kind){
  var log=localJson(ACTIVITY_KEY,{}), day=todayRiyadh();
  log[day]=log[day]||{}; log[day][kind]=1;
  var keys=Object.keys(log).sort();
  while(keys.length>120){ delete log[keys.shift()]; }
  saveLocalJson(ACTIVITY_KEY,log);
}
function riyadhDayOf(ts){
  if(!ts) return "";
  var d=new Date(ts); if(isNaN(d.getTime())) return String(ts).slice(0,10);
  return new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Riyadh",year:"numeric",month:"2-digit",day:"2-digit"}).format(d);
}
function shiftDay(day,delta){
  var p=String(day).split("-"), d=new Date(Date.UTC(+p[0],+p[1]-1,+p[2]+delta));
  return d.toISOString().slice(0,10);
}
function activityDays(){
  var days={};
  var log=localJson(ACTIVITY_KEY,{});
  Object.keys(log).forEach(function(day){ if(log[day]&&(log[day].self||log[day].request)) days[day]=1; });
  (cache.wards||[]).forEach(function(w){
    if(w.status==="approved"){ var d=riyadhDayOf(w.approved_at||w.updated_at)||w.due_on; if(d)days[d]=1; }
    if(w.requested_at) days[riyadhDayOf(w.requested_at)]=1;
  });
  return days;
}
function streakInfo(){
  var days=activityDays(), today=todayRiyadh(), count=0, cursor=today;
  if(!days[cursor]) cursor=shiftDay(cursor,-1); /* السلسلة لا تنكسر قبل نهاية اليوم */
  while(days[cursor]){ count++; cursor=shiftDay(cursor,-1); }
  var week=[];
  for(var i=6;i>=0;i--) week.push(!!days[shiftDay(today,-i)]);
  return {count:count,week:week,todayDone:!!days[today]};
}

function streakHtml(){
  var s=streakInfo();
  var label=s.count>0?(ar(s.count)+(s.count===1?" يوم":s.count===2?" يومان":" أيام")):"ابدأ اليوم";
  return '<span class="streak-pill" title="'+(s.todayDone?"نشاطك اليوم مسجّل":"اعتماد أو مراجعة أو طلب تسميع يسجّل يومك")+'">'+
    lucide("flame")+' '+esc(label)+'</span>';
}
function reminderSettings(){
  var r=localJson(REMINDER_KEY,{on:false,time:"17:00"});
  if(!/^\d{2}:\d{2}$/.test(r.time||"")) r.time="17:00";
  return r;
}
function reminderTarget(){
  /* أقرب ورد مفتوح؛ إن مرّ وقت التذكير في يوم الاستحقاق يُرحَّل لغدًا بنفس الوقت */
  var r=reminderSettings(); if(!r.on) return null;
  var w=dueWard();
  if(!w){
    var next=(cache.wards||[]).filter(function(x){return x.status==="locked"&&x.due_on;})
      .sort(function(a,b){return String(a.due_on).localeCompare(String(b.due_on))||a.seq-b.seq;})[0];
    if(!next) return null;
    w=next;
  }
  var p=r.time.split(":"), base=String(w.due_on||todayRiyadh()).split("-");
  var at=new Date(+base[0],+base[1]-1,+base[2],+p[0],+p[1],0,0);
  if(at.getTime()<=Date.now()){
    var t=new Date(); at=new Date(t.getFullYear(),t.getMonth(),t.getDate()+1,+p[0],+p[1],0,0);
  }
  return {ward:w,at:at};
}
var lastReminderSig="";
function scheduleWardReminder(){
  if(!profile||profile.role!=="student") return;
  var r=reminderSettings(), target=reminderTarget();
  var sig=r.on&&target?(target.ward.id+"|"+target.at.getTime()+"|"+r.time):"off";
  if(sig===lastReminderSig) return;
  lastReminderSig=sig;
  try{
    if(window.Android&&Android.scheduleWardReminder){
      if(sig==="off"){ if(Android.cancelWardReminder)Android.cancelWardReminder(); }
      else{
        var p=planOf(target.ward);
        Android.scheduleWardReminder(target.at.getTime(),"تذكير بوردك في رُتِّل",
          (PLAN_NAMES[p.type]||"وردك")+" · الصفحات "+target.ward.page_from+" – "+target.ward.page_to+
          " · راجع وردك واطلب التسميع من معلمك");
      }
    }
  }catch(e){}
}
function reminderBannerHtml(w){
  var r=reminderSettings(); if(!r.on||!w) return "";
  var p=r.time.split(":"), now=new Date();
  var at=new Date(now.getFullYear(),now.getMonth(),now.getDate(),+p[0],+p[1],0,0);
  if(now<at) return "";
  return '<div class="remind-banner">'+lucide("bell")+'<span><b>تذكير ورد اليوم</b>'+
    '<small>حان وقت مراجعة وردك ('+ar(r.time)+'). ابدأ من بطاقة ورد اليوم بالأعلى.</small></span></div>';
}

/* ===== خريطة رحلة الخطة ===== */
var journeyState={planId:null,selectedId:null,expanded:false};
function journeyPlan(){
  var plans=cache.plans||[]; if(!plans.length) return null;
  var picked=plans.filter(function(p){return p.id===journeyState.planId;})[0];
  if(picked) return picked;
  var w=dueWard();
  if(w){ var wp=planOf(w); if(wp&&wp.id) return wp; }
  return plans.filter(function(p){return planProgress(p).current;})[0]||plans[0];
}
window.journeyPlanPick=function(id){
  journeyState.planId=id; journeyState.selectedId=null; journeyState.expanded=false;
  buzz(10); renderReal(window.__rattelPage||"home",true);
};
window.journeyStation=function(id){
  journeyState.selectedId=id; buzz(10);
  renderReal(window.__rattelPage||"home",true);
};
window.journeyExpand=function(){
  journeyState.expanded=true; buzz(10);
  renderReal(window.__rattelPage||"home",true);
};

function journeyHtml(){
  var plan=journeyPlan(); if(!plan) return "";
  var wards=(cache.wards||[]).filter(function(w){return w.plan_id===plan.id;})
    .sort(function(a,b){return a.seq-b.seq;});
  if(!wards.length) return "";
  var pr=planProgress(plan), current=pr.current;
  var currentIdx=current?wards.indexOf(current):wards.length-1;
  var selected=wards.filter(function(w){return w.id===journeyState.selectedId;})[0]||current||wards[wards.length-1];
  var from=0,to=wards.length,windowed=false;
  if(wards.length>14&&!journeyState.expanded){
    from=Math.max(0,currentIdx-3); to=Math.min(wards.length,currentIdx+9); windowed=true;
  }
  var dots=wards.slice(from,to).map(function(w){
    var cls=w.status==="approved"?"done":(current&&w.id===current.id?"now":
      (["ready","requested","needs_repeat"].indexOf(w.status)>=0?"open":"locked"));
    var inner=cls==="done"?lucide("check"):cls==="locked"?lucide("lock"):ar(w.seq);
    return '<button class="jdot-btn '+cls+(selected&&w.id===selected.id?" sel":"")+
      '" onclick="journeyStation(\''+w.id+'\')" aria-label="ورد '+ar(w.seq)+' · '+
      esc(STATUS_NAMES[w.status]||"")+'"><span class="jdot">'+inner+'</span>'+
      '<small>'+(cls==="now"?"الآن":ar(w.seq))+'</small></button>';
  }).join("");
  var tabs=(cache.plans||[]).length>1?'<div class="jplan-tabs">'+cache.plans.map(function(p){
    return '<button class="'+(p.id===plan.id?"on":"")+'" onclick="journeyPlanPick(\''+p.id+'\')">'+
      esc(PLAN_NAMES[p.type]||p.type)+'</button>';
  }).join("")+'</div>':"";
  var detail="";
  if(selected){
    var errs=wardErrors(selected.id).filter(function(e){return e.status==="open";}).length;
    detail='<div class="jdetail"><b>ورد '+ar(selected.seq)+' · الصفحات '+ar(selected.page_from)+
      ' – '+ar(selected.page_to)+'</b><small>'+esc(STATUS_NAMES[selected.status]||selected.status)+
      (selected.due_on?" · الاستحقاق "+esc(selected.due_on):"")+
      (errs?" · أخطاء مفتوحة: "+ar(errs):"")+'</small>'+
      (["ready","needs_repeat"].indexOf(selected.status)>=0
        ?'<button class="text-link" onclick="openSelfReview(\''+selected.id+'\')">راجع هذا الورد ذاتيًا ‹</button>':"")+
      '</div>';
  }
  return '<section class="journey"><div class="journey-head"><h2>رحلتك</h2>'+
    '<small>'+esc(PLAN_NAMES[plan.type]||"الخطة")+' · '+ar(pr.done)+' من '+ar(pr.total)+'</small></div>'+tabs+
    '<div class="jstrip">'+dots+'</div>'+
    (windowed?'<button class="jmore" onclick="journeyExpand()">عرض كل المحطات ('+ar(wards.length)+')</button>':"")+
    detail+'</section>';
}
/* ===== مراجعة أخطائي والتدريب القصير ===== */
function myErrors(){
  return (cache.errors||[]).filter(function(e){
    return !e.student_id||!profile||e.student_id===profile.id;
  });
}
function errWordKey(e){
  return String(e.word_text||"").replace(/[\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g,"").trim();
}
function errRepeatCount(e,all){
  var k=errWordKey(e); if(!k) return 1;
  return all.filter(function(x){return errWordKey(x)===k;}).length;
}
function errLocation(e){
  var vk=e.verse_key||((e.surah||0)+":"+(e.ayah||0));
  return ayahLabel(vk)+(e.page?" · صفحة "+ar(e.page):"");
}
function errorsEntryHtml(){
  var errs=myErrors(), open=errs.filter(function(e){return e.status==="open";}).length;
  return '<button class="err-entry" onclick="realGo(\'errors\')"><span class="eic">'+lucide("target")+'</span>'+
    '<span class="pinfo"><b>مراجعة أخطائي</b><small>'+
    (errs.length?(open?("عندك "+ar(open)+" خطأ مفتوحًا — تدريب قصير قبل التسميع يثبّتها")
                       :"لا أخطاء مفتوحة، أحسنت. راجع المصحَّحة متى شئت")
                :"لا أخطاء مسجلة بعد — ستظهر هنا أخطاء جلساتك مع معلمك")+
    '</small></span><span aria-hidden="true">‹</span></button>';
}
var drillState=null;
function drillQueue(){
  var all=myErrors();
  return all.filter(function(e){return e.status==="open";})
    .sort(function(a,b){return errRepeatCount(b,all)-errRepeatCount(a,all)||
      String(b.created_at||"").localeCompare(String(a.created_at||""));});
}
window.startDrill=function(){
  var q=drillQueue();
  if(!q.length){ toast("لا أخطاء مفتوحة للتدريب"); return; }
  drillState={queue:q.map(function(e){return e.id;}),idx:0,revealed:false,done:0,words:null,loading:false,error:""};
  buzz(12); renderReal("errors",false,true); loadDrillContext();
};
window.drillReveal=function(){
  if(!drillState)return; drillState.revealed=true; buzz(10); renderReal("errors",true);
};
window.drillSkip=function(){
  if(!drillState)return;
  drillState.idx++; drillState.revealed=false; drillState.words=null;
  renderReal("errors",true); loadDrillContext();
};
window.drillDone=async function(id){
  if(!drillState)return;
  var doneMap=localJson(DRILL_DONE_KEY,{}); doneMap[id]=todayRiyadh();
  saveLocalJson(DRILL_DONE_KEY,doneMap);
  var err=myErrors().filter(function(e){return e.id===id;})[0];
  if(err&&err.status==="open"){
    try{
      await rpc("correct_error",{p_error_id:id});
      err.status=isSelfMode()?"approved":"corrected";
      toast("أُبلغ معلمك أنك راجعتها");
    }catch(e){ toast("حُفظت مراجعتك محليًا، وتعذر إبلاغ المعلم الآن"); }
  }
  drillState.done++; drillState.idx++; drillState.revealed=false; drillState.words=null;
  renderReal("errors",true); loadDrillContext();
};
window.drillExit=function(){ drillState=null; renderReal("errors",false,true); };
async function loadDrillContext(){
  if(!drillState||drillState.idx>=drillState.queue.length)return;
  var id=drillState.queue[drillState.idx];
  var err=myErrors().filter(function(e){return e.id===id;})[0];
  if(!err||!err.page){ drillState.words=[]; return; }
  drillState.loading=true;
  try{
    var data=await loadPageData(err.page);
    if(!drillState||drillState.queue[drillState.idx]!==id)return;
    var vk=err.verse_key||((err.surah||0)+":"+(err.ayah||0));
    var words=[];
    (data.lines||[]).forEach(function(line){
      (line.words||[]).forEach(function(w){
        if(w.verse_key===vk&&w.type==="word"&&!isDefectWord(w))words.push(w);
      });
    });
    drillState.words=words; drillState.error=words.length?"":"لم نجد سياق الآية في بيانات الصفحة";
  }catch(e){
    if(drillState&&drillState.queue[drillState.idx]===id){
      drillState.words=[]; drillState.error="تعذر فتح بيانات الصفحة من داخل التطبيق";
    }
  }
  drillState.loading=false;
  if(window.__rattelPage==="errors")renderReal("errors",true);
}
function drillHtml(){
  var total=drillState.queue.length;
  if(drillState.idx>=total){
    return header("تدريب الأخطاء","انتهى التدريب القصير")+
      '<div class="card" style="text-align:center"><span class="cardic gold big">'+lucide("checkCircle")+'</span>'+
      '<h3 style="color:var(--petrol);margin-top:10px">أتممت التدريب</h3>'+
      '<p style="line-height:1.95;color:var(--muted)">راجعت '+ar(drillState.done)+' من '+ar(total)+
      ' كلمة. سمّع الآن وانتبه لمواضعها.</p>'+
      '<button class="btn" onclick="drillExit()">عودة لأخطائي</button>'+
      '<button class="btn ghost" onclick="realGo(\'home\')">عودة للرئيسية</button></div>';
  }
  var id=drillState.queue[drillState.idx];
  var err=myErrors().filter(function(e){return e.id===id;})[0];
  if(!err){ drillState.idx++; return drillHtml(); }
  var all=myErrors(), rep=errRepeatCount(err,all), range=errorWordRange(err);
  var pct=Math.round(drillState.idx*100/total);
  var context;
  if(drillState.loading||drillState.words===null){
    context='<div class="drill-ayah" style="font-family:inherit;font-size:16px;color:var(--muted)">جارٍ فتح سياق الآية…</div>';
  }else if(drillState.words.length&&range){
    context='<div class="drill-ayah">'+drillState.words.map(function(w){
      var inRange=w.position>=range.from&&w.position<=range.to;
      if(inRange&&!drillState.revealed)return '<span class="drill-blank" aria-label="كلمة مخفية">ــــ</span>';
      if(inRange)return '<span class="drill-word">'+esc(w.text)+'</span>';
      return esc(w.text);
    }).join(" ")+'</div>';
  }else{
    context='<div class="drill-ayah">'+(drillState.revealed
      ?'<span class="drill-word">'+esc(err.word_text||"الكلمة")+'</span>'
      :'<span class="drill-blank" aria-label="كلمة مخفية">ــــ</span>')+'</div>'+
      (drillState.error?'<p style="color:var(--muted);font-size:13px">'+esc(drillState.error)+'</p>':"");
  }
  return header("تدريب الأخطاء","كلمة "+ar(drillState.idx+1)+" من "+ar(total))+
    '<span class="bar" style="display:block"><i style="width:'+pct+'%"></i></span>'+
    '<div class="drill-card"><div class="drill-loc">'+esc(errLocation(err))+' · '+
    esc(ERR_CATS[err.category]||err.category||"خطأ")+(rep>1?" · تكررت "+ar(rep)+" مرات":"")+'</div>'+
    '<p style="color:var(--muted);line-height:1.9;margin:0 0 14px">سمّع الآية من حفظك وانتبه للكلمة المخفية، ثم أظهرها لتتحقق.</p>'+
    context+
    (err.note&&drillState.revealed?'<p style="color:var(--muted);font-size:13.5px;line-height:1.9">ملاحظة المعلم: '+esc(err.note)+'</p>':"")+
    '</div>'+
    (drillState.revealed
      ?'<button class="btn" onclick="drillDone(\''+err.id+'\')">'+lucide("check")+' راجعتها</button>'
      :'<button class="btn" onclick="drillReveal()">'+lucide("eye")+' إظهار الكلمة</button>')+
    '<div class="row2"><button class="btn ghost" style="margin-top:0" onclick="drillSkip()">تخطي</button>'+
    '<button class="btn ghost" style="margin-top:0" onclick="drillExit()">إنهاء التدريب</button></div>';
}
function errorsPage(){
  if(!surahList&&!surahListLoading&&!surahListError)loadSurahs();
  if(drillState)return drillHtml();
  var all=myErrors();
  var groups=[["open","أخطاء مفتوحة — راجعها قبل التسميع"],
              ["corrected","راجعتَها وبانتظار اعتماد المعلم"],
              ["approved","اعتُمد تصحيحها"]];
  var body=groups.map(function(g){
    var list=all.filter(function(e){return e.status===g[0];});
    if(!list.length)return "";
    return '<div class="sec"><h2>'+g[1]+'</h2><span>'+ar(list.length)+'</span></div>'+
      '<div class="sheet-list">'+list.map(function(e){
        var rep=errRepeatCount(e,all);
        return '<div class="err-row"><span class="pinfo"><span class="eword">'+esc(e.word_text||"موضع خطأ")+'</span>'+
          '<small>'+esc(ERR_CATS[e.category]||e.category||"خطأ")+' · '+esc(errLocation(e))+
          (e.note?"<br>ملاحظة المعلم: "+esc(e.note):"")+'</small></span>'+
          (rep>1?'<span class="rep">تكررت '+ar(rep)+'</span>':"")+
          '<span class="pill '+(e.status==="open"?"due":e.status==="corrected"?"lock":"ok")+'">'+
          (e.status==="open"?"مفتوح":e.status==="corrected"?"راجعتَه":"معتمد")+'</span>'+'</div>';
      }).join("")+'</div>';
  }).join("");
  var open=all.filter(function(e){return e.status==="open";}).length;
  return header("مراجعة أخطائي","أخطاؤك بأنواعها ومواضعها")+'<h1 class="page-title">أخطائي <span>'+ar(open)+' مفتوح</span></h1>'+
    '<button class="btn ghost" style="margin-top:0" onclick="realGo(\'home\')">رجوع للرئيسية</button>'+
    (open?'<button class="btn" style="margin-top:0" onclick="startDrill()">'+lucide("target")+
      ' ابدأ تدريبًا قصيرًا ('+ar(open)+' كلمة)</button>':"")+
    (all.length?body:emptyBox("لا أخطاء مسجلة بعد. متى سجّل معلمك خطأ في جلسة سيظهر هنا للمراجعة والتدريب."));
}


/* ===== لغة «المصحف هو البطل»: صفحة حقيقية من بيانات التطبيق ===== */
function greetingWord(){
  var h=+new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Riyadh",hour:"2-digit",hour12:false}).format(new Date());
  return h<12?"صباح الخير":"مساء الخير";
}
function heroMushafHtml(page){
  page=Math.max(1,Math.min(604,parseInt(page,10)||1));
  return '<div class="hero-mushaf" data-hero-page="'+page+'" aria-hidden="true">'+
    '<div class="hero-mushaf-skel"></div></div>';
}
function fillHeroMushaf(){
  document.querySelectorAll("[data-hero-page]").forEach(function(el){
    if(el.dataset.filled)return; el.dataset.filled="1";
    var page=+el.getAttribute("data-hero-page");
    loadPageData(page).then(function(data){
      if(!document.contains(el))return;
      var preview={page:data.page,surahs:data.surahs,lines:(data.lines||[]).slice(0,9)};
      el.innerHTML=renderMushafData(preview,{fontSize:21});
      var surah=(data.surahs||[])[0];
      if(surah&&surah.name_arabic){
        document.querySelectorAll("[data-hero-surah]").forEach(function(t){
          t.textContent="سورة "+cleanSurahName(surah.name_arabic);
        });
      }
    }).catch(function(){ el.classList.add("hero-mushaf-empty"); });
  });
}


function studentHome(){
  var w=dueWard(), hero;
  var top='<div class="ward-top"><div><div class="ward-kicker">'+greetingWord()+'</div>'+
    '<div class="ward-name">'+esc(profile.name||"طالب")+'</div></div>'+streakHtml()+'</div>';
  if(!cache.plans.length){
    hero=top+'<h1 class="ward-title">ورد اليوم</h1><h2 class="ward-surah">بدايتك من هنا</h2>'+
      heroMushafHtml(562)+
      '<div class="petrol-bar"><div class="pb-row"><b>لا خطة بعد</b></div>'+
      '<p class="pb-sub">'+(isSelfMode()
        ?'أنت في وضع «رفيقي»: أنشئ خطتك الأولى بنفسك وسيظهر وردك هنا.'
        :'معلمك لم ينشئ خطتك بعد. متى أنشأها سيظهر وردك هنا.')+'</p>'+
      (isSelfMode()?'<button class="btn hero-main" onclick="realGo(\'newplan\')">'+lucide("bookOpen")+' أنشئ خطتي بنفسي</button>':"")+
      '</div>';
  }else if(!w){
    var lastAp=cache.wards.filter(function(x){return x.status==="approved";}).slice(-1)[0];
    hero=top+'<h1 class="ward-title">ورد اليوم</h1><h2 class="ward-surah" data-hero-surah>أتممت أورادك</h2>'+
      heroMushafHtml(lastAp?lastAp.page_to:cache.plans[0].page_from)+
      '<div class="petrol-bar"><div class="pb-row"><b>لا ورد مستحق الآن</b></div>'+
      '<p class="pb-sub">كل أورادك المفتوحة معتمدة، والورد التالي '+(isSelfMode()?"يُفتح باعتمادك":"يفتحه معلمك")+'.</p></div>';
  }else{
    var p=planOf(w), live=liveSessionForWard(w.id);
    var dueNow=String(w.due_on||"")<=todayRiyadh()||w.status==="needs_repeat";
    var pulse=dueNow?" due-pulse":"";
    var primary, alt=[];
    if(isSelfMode()){
      primary='<button class="btn hero-main'+pulse+'" onclick="openSelfReview(\''+w.id+'\')">'+lucide("mic")+' سمّع وردك بنفسك</button>';
      alt.push('<button onclick="realGo(\'errors\')">'+lucide("target")+' مراجعة أخطائي</button>');
      if(cache.plans.length<3)alt.push('<button onclick="realGo(\'newplan\')">'+lucide("bookOpen")+' خطة جديدة</button>');
    }else if(live){
      primary='<button class="btn hero-main due-pulse" onclick="startLiveSession(\''+w.id+'\')">'+lucide("mic")+' العودة للجلسة المباشرة</button>';
    }else{
      /* طلب التسميع = جلسة تسميع مباشرة مع المعلم؛ لا خيار ثانٍ */
      primary='<button class="btn hero-main'+pulse+'" onclick="startLiveSession(\''+w.id+'\')">'+lucide("mic")+
        (w.status==="needs_repeat"?' أعد التسميع مع معلمك':' اطلب تسميع')+'</button>';
      alt.push('<button onclick="openSelfReview(\''+w.id+'\')">'+lucide("bookOpen")+' راجع ذاتيًا قبل التسميع</button>');
    }
    var pr=planProgress(p);
    hero=top+'<h1 class="ward-title">ورد اليوم</h1>'+
      '<h2 class="ward-surah" data-hero-surah>'+esc(PLAN_NAMES[p.type]||"الورد")+'</h2>'+
      heroMushafHtml(w.page_from)+
      '<div class="petrol-bar"><div class="pb-row"><b>'+esc(PLAN_NAMES[p.type]||"الورد")+'</b>'+
      (pr.total?'<span class="pb-pct">'+ar(pr.pct)+'٪</span>':"")+'</div>'+
      '<p class="pb-sub">ورد '+ar(w.seq)+' · الصفحات '+ar(w.page_from)+' – '+ar(w.page_to)+
      ' · '+esc(STATUS_NAMES[w.status]||w.status)+
      (w.due_on?' · الاستحقاق '+esc(w.due_on):"")+'</p>'+
      (pr.total?'<span class="bar pb-bar"><i style="width:'+pr.pct+'%"></i></span>':"")+
      primary+
      (alt.length?'<div class="hero-alt">'+alt.join("")+'</div>':"")+
      '</div>';
  }
  var unread=cache.notifications.filter(function(n){return !n.read_at;}).length;
  return hero+
    reminderBannerHtml(w)+
    journeyHtml()+errorsEntryHtml()+
    '<div class="sec"><h2>خططي</h2><span onclick="realGo(\'plans\')" style="cursor:pointer">عرض الكل</span></div>'+
    (cache.plans.length?'<div class="sheet-list">'+cache.plans.map(planRowReal).join("")+'</div>'
                       :emptyBox("لا خطط نشطة بعد.",
                          isSelfMode()?'<button class="btn" onclick="realGo(\'newplan\')">'+lucide("bookOpen")+' أنشئ خطتي الأولى</button>':""))+
    (function(){var ap=cache.wards.filter(function(x){return x.status==="approved";}).slice(-1)[0];
      return ap?'<button class="btn petrol" onclick="shareCard(\''+ap.id+'\')">بطاقة مشاركة آخر ورد معتمد</button><div id="shareOut"></div>':"";})()+
    '<div class="sec"><h2>الإشعارات'+(unread?' ('+ar(unread)+' جديد)':"")+'</h2>'+
    (unread?'<span onclick="realMarkRead()" style="cursor:pointer">تعليم الكل كمقروء</span>':"")+'</div>'+
    '<div class="sheet-list">'+notifList()+'</div>';
}
window.realRequestWard=async function(id){
  /* طلب التسميع للطالب المرتبط بمعلم = جلسة مباشرة فورًا */
  if(!isSelfMode()&&window.startLiveSession){ logActivity("request"); return window.startLiveSession(id); }
  loading(true);
  try{ await rpc("request_ward",{p_ward_id:id}); logActivity("request"); toast("وصل طلبك للمعلم"); await loadRealData(); renderReal("home"); }
  catch(e){ toast(netErr(e)); }
  loading(false);
};
window.realMarkRead=async function(){
  loading(true);
  try{
    await sbFetch("/rest/v1/notifications?user_id=eq."+profile.id+"&read_at=is.null",
      {method:"PATCH",body:{read_at:new Date().toISOString()},prefer:"return=minimal"});
    await loadRealData(); renderReal(window.__rattelPage||"home");
  }catch(e){ toast(netErr(e)); }
  loading(false);
};
window.realPlanTab=function(t){ planTab=t; renderReal("plans"); };
function studentPlans(){
  var tabs=["basic_review","new_memorization","far_review"].map(function(t){
    return '<button class="'+(planTab===t?"on":"")+'" onclick="realPlanTab(\''+t+'\')">'+
      esc(PLAN_NAMES[t].replace("المراجعة ","").replace("الحفظ ","حفظ "))+'</button>';
  }).join("");
  var plan=cache.plans.filter(function(p){return p.type===planTab;})[0];
  var body;
  if(!plan){
    body=emptyBox(planTab==="far_review"
      ? "المراجعة البعيدة لم تُفعَّل بعد، وتُنشأ تلقائيًا بعد إتقان ٣ أجزاء في المراجعة الأساسية."
      : isSelfMode()?"لا خطة من هذا النوع بعد، أنشئها بنفسك من الزر أسفل."
      : "لا خطة من هذا النوع بعد، ينشئها معلمك.");
  }else{
    var pr=planProgress(plan);
    var days=(plan.days||[]).map(function(d){return DAY_NAMES[d];}).join("، ");
    body=heroMushafHtml(plan.page_from)+
      '<div class="petrol-bar"><div class="pb-row"><b>'+esc(PLAN_NAMES[plan.type])+'</b>'+
      '<span class="pb-pct">'+ar(pr.pct)+'٪</span></div>'+
      '<p class="pb-sub">'+ar(pr.done)+' من '+ar(pr.total)+' وردًا · الصفحات '+ar(plan.page_from)+'–'+ar(plan.page_to)+
      (AMOUNT_NAMES[plan.amount]?' · '+esc(AMOUNT_NAMES[plan.amount]):"")+(days?" · "+esc(days):"")+
      (plan.ends_on?'<br>الانتهاء المتوقع '+esc(plan.ends_on):"")+'</p>'+
      '<span class="bar pb-bar"><i style="width:'+pr.pct+'%"></i></span>'+
      '<button class="btn hero-main" onclick="openPlan(\''+plan.id+'\',\'plans\')">عرض الخطة كاملة</button></div>'+
      '<div class="sheet-list">'+
      cache.wards.filter(function(w){return w.plan_id===plan.id;}).map(function(w){
        var can=(w.status==="ready"||w.status==="needs_repeat");
        return '<div class="student"><span class="avatar">'+ar(w.seq)+'</span>'+
          '<span class="pinfo"><b>الصفحات '+ar(w.page_from)+' – '+ar(w.page_to)+'</b>'+
          '<small>الاستحقاق '+esc(w.due_on)+'</small></span>'+pillFor(w.status)+
          (can?'<button class="pill due" onclick="realRequestWard(\''+w.id+'\')">طلب تسميع</button>':"")+'</div>';
      }).join("")+'</div>';
  }
  return header("خططي","ثلاث خطط مستقلة")+'<h1 class="page-title">خططي <span>الثلاث</span></h1>'+
    '<div class="tabs">'+tabs+'</div>'+body+
    (isSelfMode()?'<button class="btn petrol" onclick="realGo(\'newplan\')">إنشاء خطة جديدة بنفسي</button>':"");
}
function studentAdhkar(){
  var a=cache.adhkar||{counts:{},period:"morning"};
  var counts=a.counts||{};
  var done=ADHKAR_REAL.filter(function(d){return (counts[d.key]||0)>=d.target;}).length;
  var list=ADHKAR_REAL.map(function(d,i){
    var c=Math.min(counts[d.key]||0,d.target), left=d.target-c, fin=left===0;
    return '<button class="dhikr'+(fin?" finished":"")+'" onclick="realTapDhikr('+i+')">'+
      '<span class="txt"><b>'+esc(d.text)+'</b><small>'+
      (fin?"أتممت هذا الذكر، تقبل الله":"الهدف "+ar(d.target)+" مرة · بقي "+ar(left))+
      '</small></span><span class="count">'+(fin?"تم":ar(left))+'</span></button>';
  }).join("");
  return header(a.period==="morning"?"أذكار الصباح":"أذكار المساء",
      "تُحفظ في حسابك · أتممت "+ar(done)+" من ٣")+
    '<div style="display:flex;flex-direction:column;gap:12px">'+list+'</div>'+
    '<button class="btn ghost" onclick="realResetAdhkar()">إعادة عدّادات اليوم</button>';
}
var adhkarTimer=null;
function saveAdhkar(){
  clearTimeout(adhkarTimer);
  adhkarTimer=setTimeout(async function(){
    try{
      var a=cache.adhkar;
      var all=ADHKAR_REAL.every(function(d){return (a.counts[d.key]||0)>=d.target;});
      var rows=await sbFetch("/rest/v1/adhkar_progress?on_conflict=student_id,day,period",
        {method:"POST",prefer:"resolution=merge-duplicates,return=representation",
         body:{student_id:profile.id,day:a.day,period:a.period,counts:a.counts,
               completed_at:all?new Date().toISOString():null}});
      if(rows&&rows[0]) cache.adhkar=rows[0];
    }catch(e){ toast("تعذر حفظ الأذكار: "+netErr(e)); }
  },600);
}
window.realTapDhikr=function(i){
  var d=ADHKAR_REAL[i], a=cache.adhkar;
  a.counts=a.counts||{};
  if((a.counts[d.key]||0)>=d.target){ toast("هذا الذكر مكتمل اليوم"); return; }
  a.counts[d.key]=(a.counts[d.key]||0)+1;
  if(a.counts[d.key]>=d.target) toast("أتممت: "+d.text);
  renderReal("adhkar"); saveAdhkar();
};
window.realResetAdhkar=function(){
  cache.adhkar.counts={}; cache.adhkar.completed_at=null;
  renderReal("adhkar"); saveAdhkar(); toast("أُعيدت العدّادات");
};

function studentReport(){
  var total=cache.wards.length,
      done=cache.wards.filter(function(w){return w.status==="approved";}).length,
      pct=total?Math.round(done*100/total):0;
  return header("تقاريري","ملخص تقدمك")+
    '<h1 class="page-title">تقدمك <span>'+ar(pct)+'٪</span></h1>'+
    '<p class="page-sub">'+ar(done)+' وردًا معتمدًا من '+ar(total)+'</p>'+
    '<div class="big-stats">'+
    '<div><b>'+ar(done)+'</b><small>ورد معتمد</small></div>'+
    '<div><b>'+ar(cache.wards.filter(function(w){return w.status==="requested";}).length)+'</b><small>بانتظار المعلم</small></div>'+
    '<div><b>'+ar(cache.plans.length)+'</b><small>خطة نشطة</small></div></div>'+
    (cache.plans.length?'<div class="sheet-list">'+cache.plans.map(planRowReal).join("")+'</div>'
                       :emptyBox("لا خطط بعد، فلا تقرير بعد."))+
    reportExtra();
}
function reportExtra(){
  var errs=cache.errors||[];
  var open=errs.filter(function(e){return e.status==="open";}).length;
  var corrected=errs.filter(function(e){return e.status==="corrected";}).length;
  var approvedE=errs.filter(function(e){return e.status==="approved";}).length;
  var far=cache.plans.filter(function(p){return p.type==="far_review";})[0];
  var farTxt=far?("مفعّلة · "+ar(cache.wards.filter(function(w){return w.plan_id===far.id&&w.status==="approved";}).length)+" ربعًا معتمدًا"):"غير مفعّلة بعد";
  var cats=Object.keys(ERR_CATS).map(function(c){
    var n=errs.filter(function(e){return e.category===c;}).length;
    var pct=errs.length?Math.round(n*100/errs.length):0;
    return '<div class="errbar"><span class="lbl">'+ERR_CATS[c]+'</span><span class="bar"><i style="width:'+pct+'%"></i></span><span class="val">'+ar(n)+'</span></div>';
  }).join("");
  var lastAp=cache.wards.filter(function(w){return w.status==="approved";}).slice(-1)[0];
  return '<div class="sheet" id="printReport"><h3 class="sheet-h">تقرير الطالب</h3>'+
    '<p style="line-height:2;margin:8px 0">الاسم: '+esc(profile.name||"")+'<br>'+
    'الأوراد المعتمدة: '+ar(cache.wards.filter(function(w){return w.status==="approved";}).length)+
    ' · المتبقية: '+ar(cache.wards.filter(function(w){return w.status!=="approved";}).length)+'<br>'+
    'الأخطاء: مفتوحة '+ar(open)+' · مصححة بانتظار المعلم '+ar(corrected)+' · معتمدة '+ar(approvedE)+'<br>'+
    'المراجعة البعيدة: '+farTxt+'</p>'+cats+'</div>'+
    '<button class="btn petrol" onclick="window.print()">طباعة / حفظ PDF</button>'+
    (lastAp?'<button class="btn" onclick="shareCard(\''+lastAp.id+'\')">بطاقة مشاركة آخر ورد معتمد</button><div id="shareOut"></div>':"")+
    '<button class="btn ghost" onclick="realGo(\'errors\')">مراجعة أخطائي والتدريب القصير</button>'+
    '<button class="btn ghost" onclick="realGo(\'mutashabihat\')">المتشابهات</button>'+
    '<button class="btn ghost" onclick="realGo(\'rewards\')">مكافآتي</button>';
}

/* ===== teacher / admin pages ===== */
function requestedWards(){
  return cache.wards.filter(function(w){return w.status==="requested";});
}
/* مدة الانتظار بصيغة عربية مختصرة */
function waitText(iso){
  var t=iso?new Date(iso).getTime():NaN;
  if(isNaN(t))return "";
  var mins=Math.max(0,Math.floor((Date.now()-t)/60000));
  if(mins<1)return "منذ أقل من دقيقة";
  if(mins<60)return "منذ "+(mins===1?"دقيقة":mins===2?"دقيقتين":
    mins<=10?ar(mins)+" دقائق":ar(mins)+" دقيقة");
  var hrs=Math.floor(mins/60);
  if(hrs<24)return "منذ "+(hrs===1?"ساعة":hrs===2?"ساعتين":
    hrs<=10?ar(hrs)+" ساعات":ar(hrs)+" ساعة");
  var days=Math.floor(hrs/24);
  return "منذ "+(days===1?"يوم":days===2?"يومين":
    days<=10?ar(days)+" أيام":ar(days)+" يومًا");
}
/* قائمة «يحتاجون قرارك»: طلبات التسميع والجلسات المباشرة المنتظرة في
   قائمة واحدة مرتبة بالأقدمية؛ طلب وجلسة لنفس الورد يُدمجان في بطاقة
   واحدة بوقت الأقدم منهما حتى لا يتكرر الطالب. */
function decisionQueue(){
  var byWard={},items=[];
  requestedWards().forEach(function(w){
    var it={ward:w,studentId:w.student_id,live:null,requested:true,
      at:w.requested_at||audioSentAt(w)||w.created_at||""};
    byWard[w.id]=it; items.push(it);
  });
  (cache.liveSessions||[]).filter(function(s){return s.status==="waiting";})
    .forEach(function(s){
      var it=byWard[s.ward_id];
      if(it){
        it.live=s;
        if(s.created_at&&(!it.at||String(s.created_at)<String(it.at)))it.at=s.created_at;
      }else{
        var w=wardById(s.ward_id);
        items.push({ward:w||null,studentId:s.student_id||(w&&w.student_id),
          live:s,requested:false,at:s.created_at||""});
      }
    });
  items.sort(function(a,b){
    var c=String(a.at||"9999").localeCompare(String(b.at||"9999"));
    return c||String(studentName(a.studentId)).localeCompare(String(studentName(b.studentId)));
  });
  return items;
}
/* شارة آخر درجة واتجاهها من آخر وردين معتمدين */
function gradeTrendHtml(studentId,wards,errors){
  var t=studentGradeTrend(studentId,wards,errors);
  if(!t.approved)return '<span class="grade-chip muted">لا ورد معتمد بعد</span>';
  if(!t.last)return '<span class="grade-chip muted">آخر درجة: جارٍ حسابها…</span>';
  var html='<span class="grade-chip">'+lucide("target")+' آخر درجة <b>'+ar(t.last.score)+'٪</b>';
  if(t.diff==null)html+='<span class="trend flat">أول ورد معتمد</span>';
  else if(t.diff>0)html+='<span class="trend up">'+lucide("trendingUp")+' +'+ar(t.diff)+'٪</span>';
  else if(t.diff<0)html+='<span class="trend down">'+lucide("trendingDown")+' −'+ar(-t.diff)+'٪</span>';
  else html+='<span class="trend flat">'+lucide("minus")+' ثابتة</span>';
  return html+'</span>';
}


/* المدير معلم أيضًا: طلابه هو من teacher_id=حسابه، بكل أدوات المعلم،
   دون فقدان صلاحيات المدير على بقية المنصة. */
function myStudents(){
  return (cache.students||[]).filter(function(u){
    return u.role==="student"&&profile&&u.teacher_id===profile.id;});
}
function isMyStudent(id){
  return myStudents().some(function(u){return u.id===id;});
}
function myStudentsHtml(){
  if(!profile||profile.role!=="admin")return "";
  var mine=myStudents();
  var rows=mine.map(function(st){
    var cnt=studentWardCounts(st.id);
    var done=cnt.done;
    var req=cnt.requested;
    return '<div class="student" style="cursor:pointer" onclick="openStudent(\''+st.id+'\')">'+
      '<span class="avatar">'+esc((st.name||"ط").charAt(0))+'</span>'+
      '<span class="pinfo"><b>'+esc(st.name||"بدون اسم")+'</b><small>'+
      ar(done)+' وردًا معتمدًا من '+ar(cnt.total)+(req?' · '+ar(req)+' بانتظارك':'')+
      '</small><span class="queue-links">'+
      '<button onclick="event.stopPropagation();openStudent(\''+st.id+'\')">خططه وأوراده</button>'+
      '<button onclick="event.stopPropagation();openStudentReport(\''+st.id+'\')">التقرير</button>'+
      '<button onclick="event.stopPropagation();realGo(\'newplan\')">خطة جديدة</button>'+
      '</span></span>'+(req?'<span class="pill due">تسميع</span>':'')+'</div>';
  }).join("");
  return '<div class="sec"><h2>طلابي ('+ar(mine.length)+')</h2></div>'+
    (mine.length?'<div style="display:flex;flex-direction:column;gap:11px">'+rows+'</div>'
      :emptyBox("لا طلاب مرتبطين بك بعد. أنشئ دعوة طالب واختر نفسك معلمًا له، أو اربط طالب رفيقي بنفسك من طلبات الارتباط.",
        '<button class="btn petrol" onclick="realGo(\'students\')">إنشاء دعوة طالب لي</button>',"users"));
}
function teacherDash(){
  var queue=decisionQueue();
  if(profile.role==="admin")queue=queue.filter(function(it){return adminHandles(it.studentId);});
  var late=cache.wards.filter(function(w){
    return ["ready","needs_repeat"].indexOf(w.status)>=0 && w.due_on<todayRiyadh()
      && (profile.role!=="admin"||adminHandles(w.student_id));
  });
  var studentsCount=profile.role==="admin"?myStudents().length
    :cache.students.filter(function(s){return s.role==="student";}).length;
  var titleWord=queue.length===0?"لا أحد":queue.length===1?"طالب واحد":
    queue.length===2?"طالبان":ar(queue.length)+" طلاب";
  var verb=queue.length===1?"ينتظر قرارك":queue.length===2?"ينتظران قرارك":"ينتظرون قرارك";
  var head='<div class="ward-top"><div><div class="ward-kicker">'+greetingWord()+
    (profile.role==="admin"?" · لوحة المدير":" يا أستاذ")+'</div>'+
    '<div class="ward-name">'+esc(profile.name||"أستاذ")+'</div></div>'+
    '<span class="streak-pill">'+lucide("users")+' '+ar(studentsCount)+' طالب</span></div>'+
    '<h1 class="dash-title"><span class="dash-num">'+esc(titleWord)+'</span><br>'+verb+'</h1>'+
    (late.length?'<p class="dash-sub">'+ar(late.length)+' ورد متأخر عن استحقاقه</p>':"");
  var list=queue.length?'<div class="sheet-list queue-sheet">'+queue.map(function(it){
    var w=it.ward,p=w?planOf(w):{};
    var name=studentName(it.studentId);
    var primary=it.live&&w
      ?'<button class="queue-start" onclick="joinLiveSession(\''+w.id+'\')">انضم</button>'
      :w?'<button class="queue-start" onclick="openSession(\''+w.id+'\')">ابدأ</button>':"";
    var secondary=[];
    if(it.live&&w)secondary.push('<button onclick="openSession(\''+w.id+'\')">جلسة التسميع</button>');
    if(it.requested&&w){
      secondary.push('<button onclick="realDecide(\''+w.id+'\',true)">اعتماد الإتقان</button>');
      secondary.push('<button onclick="realDecide(\''+w.id+'\',false)">طلب إعادة</button>');
    }
    if(it.studentId)secondary.push('<button onclick="openStudentReport(\''+it.studentId+'\')">التقرير</button>');
    return '<div class="queue-row'+(it.live?" live":"")+'">'+
      '<span class="avatar">'+esc((name||"ط").charAt(0))+'</span>'+
      '<span class="pinfo"><b>'+esc(name)+'</b>'+
      (it.live?'<span class="live-tag">جلسة مباشرة منتظرة</span>':"")+
      '<small>'+(w?esc(PLAN_NAMES[p.type]||"ورد")+' · ورد '+ar(w.seq)+' · الصفحات '+ar(w.page_from)+'–'+ar(w.page_to)
        :"جلسة مباشرة على ورد غير محمّل بعد")+
      '<br>ينتظر '+esc(waitText(it.at))+(it.at?' · '+esc(fmtDateTime(it.at)):"")+
      (w&&w.request_note?'<br>'+esc(w.request_note):"")+
      (w&&w.audio_path?'<br><b class="audio-arrived">وصل تسميع صوتي · '+esc(fmtDateTime(audioSentAt(w)))+'</b>':"")+
      '</small><span class="queue-grade">'+gradeTrendHtml(it.studentId,cache.wards,cache.errors)+'</span>'+
      (secondary.length?'<span class="queue-links">'+secondary.join("")+'</span>':"")+
      '</span>'+primary+'</div>';
  }).join("")+'</div>'
    :emptyBox("لا أحد ينتظر قرارك الآن. طلبات التسميع والجلسات المباشرة المنتظرة ستظهر هنا مرتبة بالأقدمية.",
      '<button class="btn petrol" onclick="realReload(\'dash\')">'+lucide("rotateCcw")+' تحديث اللوحة</button>',"clock");
  var first=queue[0], firstWard=first&&first.ward;
  var bottomBar=firstWard
    ?'<button class="petrol-bar dash-bar" onclick="'+(first.live?"joinLiveSession":"openSession")+
      '(\''+firstWard.id+'\')"><span><b>أقدم طلب أولًا</b>'+
      '<small>'+esc(studentName(first.studentId))+' · '+esc(waitText(first.at))+'</small></span>'+
      '<span class="dash-bar-arrow">‹</span></button>'
    :"";
  return head+list+bottomBar+
    myStudentsHtml()+
    audioInboxSection()+
    '<div class="sec"><h2>الإشعارات</h2></div>'+
    '<div class="sheet-list">'+notifList()+'</div>';
}
window.realDecide=async function(id,approve){
  var w0=wardById(id),errs0=wardErrors(id).slice();
  loading(true);
  try{
    await rpc(approve?"approve_ward":"repeat_ward",{p_ward_id:id});
    toast(approve?"اعتُمد الإتقان وفُتح الورد التالي":"طُلبت إعادة الورد");
    /* حفظ الدرجة تاريخيًا إن فُعّل قسمها في قاعدة البيانات؛ قبل تفعيله
       تُحسب الدرجة في الواجهة من الأخطاء وصفحات الورد كما هي. */
    if(w0)recordWardGradeFromPages(w0,errs0);
    await loadRealData(); renderReal("dash");
  }catch(e){ toast(netErr(e)); }
  loading(false);
};
window.realReload=function(page){ reload(page); };
function teacherStudents(){
  var students=cache.students.filter(function(s){return s.role==="student";});
  var teachers=cache.students.filter(function(s){return s.role==="teacher";});
  function row(s){
    var cnt=studentWardCounts(s.id), ws={length:cnt.total};
    var done=cnt.done;
    var req=cnt.requested;
    return '<div class="student" style="cursor:pointer" onclick="openStudent(\''+s.id+'\')"><span class="avatar">'+esc((s.name||"ط").charAt(0))+'</span>'+
      '<span class="pinfo"><b>'+esc(s.name||"بدون اسم")+'</b><small>'+
      (s.role==="teacher"?"معلم":(ar(done)+" وردًا معتمدًا من "+ar(ws.length)+(req?" · "+ar(req)+" بانتظارك":"")+
        '<br>المعلم: '+esc(teacherName(s.teacher_id))))+
      '</small></span>'+(req?'<span class="pill due">تسميع</span>':"")+
      (s.role==="student"
        ?'<button class="pill" onclick="event.stopPropagation();openStudentReport(\''+s.id+'\')">تقرير</button>':"")+
      '<span class="pill ok">عرض</span></div>';
  }
  var inviteRole=profile.role==="admin"?"teacher":"student";
  return header(profile.role==="admin"?"المستخدمون":"طلابي",
      ar(students.length)+" طالبًا"+(profile.role==="admin"?" · "+ar(teachers.length)+" معلمًا":""))+
    (cache.students.length
      ? '<div style="display:flex;flex-direction:column;gap:11px">'+cache.students.map(row).join("")+'</div>'
      : emptyBox("لا طلاب بعد. أنشئ رمز دعوة وشاركه مع طالبك."))+
    '<button class="btn petrol" onclick="realCreateInvite(\''+inviteRole+'\')">إنشاء رمز دعوة '+
      (inviteRole==="teacher"?"معلم":"طالب")+'</button>'+
    (profile.role==="admin"
      ? '<button class="btn ghost" onclick="realCreateInvite(\'student\')">إنشاء رمز دعوة طالب</button>' : "")+
    '<div id="inviteOut"></div>';
}

/* ===== رمز QR للدعوة: مولّد محلي مفتوح المصدر (MIT — Kazuhiko Arase)،
   النص داخل QR رابط عميق rattel://invite?code=… يفتح التطبيق ويملأ الرمز، دون أي شبكة ===== */
//---------------------------------------------------------------------
//
// QR Code Generator for JavaScript
//
// Copyright (c) 2009 Kazuhiko Arase
//
// URL: http://www.d-project.com/
//
// Licensed under the MIT license:
//  http://www.opensource.org/licenses/mit-license.php
//
// The word 'QR Code' is registered trademark of
// DENSO WAVE INCORPORATED
//  http://www.denso-wave.com/qrcode/faqpatent-e.html
//
//---------------------------------------------------------------------

var qrcode = function() {

  //---------------------------------------------------------------------
  // qrcode
  //---------------------------------------------------------------------

  /**
   * qrcode
   * @param typeNumber 1 to 40
   * @param errorCorrectionLevel 'L','M','Q','H'
   */
  var qrcode = function(typeNumber, errorCorrectionLevel) {

    var PAD0 = 0xEC;
    var PAD1 = 0x11;

    var _typeNumber = typeNumber;
    var _errorCorrectionLevel = QRErrorCorrectionLevel[errorCorrectionLevel];
    var _modules = null;
    var _moduleCount = 0;
    var _dataCache = null;
    var _dataList = [];

    var _this = {};

    var makeImpl = function(test, maskPattern) {

      _moduleCount = _typeNumber * 4 + 17;
      _modules = function(moduleCount) {
        var modules = new Array(moduleCount);
        for (var row = 0; row < moduleCount; row += 1) {
          modules[row] = new Array(moduleCount);
          for (var col = 0; col < moduleCount; col += 1) {
            modules[row][col] = null;
          }
        }
        return modules;
      }(_moduleCount);

      setupPositionProbePattern(0, 0);
      setupPositionProbePattern(_moduleCount - 7, 0);
      setupPositionProbePattern(0, _moduleCount - 7);
      setupPositionAdjustPattern();
      setupTimingPattern();
      setupTypeInfo(test, maskPattern);

      if (_typeNumber >= 7) {
        setupTypeNumber(test);
      }

      if (_dataCache == null) {
        _dataCache = createData(_typeNumber, _errorCorrectionLevel, _dataList);
      }

      mapData(_dataCache, maskPattern);
    };

    var setupPositionProbePattern = function(row, col) {

      for (var r = -1; r <= 7; r += 1) {

        if (row + r <= -1 || _moduleCount <= row + r) continue;

        for (var c = -1; c <= 7; c += 1) {

          if (col + c <= -1 || _moduleCount <= col + c) continue;

          if ( (0 <= r && r <= 6 && (c == 0 || c == 6) )
              || (0 <= c && c <= 6 && (r == 0 || r == 6) )
              || (2 <= r && r <= 4 && 2 <= c && c <= 4) ) {
            _modules[row + r][col + c] = true;
          } else {
            _modules[row + r][col + c] = false;
          }
        }
      }
    };

    var getBestMaskPattern = function() {

      var minLostPoint = 0;
      var pattern = 0;

      for (var i = 0; i < 8; i += 1) {

        makeImpl(true, i);

        var lostPoint = QRUtil.getLostPoint(_this);

        if (i == 0 || minLostPoint > lostPoint) {
          minLostPoint = lostPoint;
          pattern = i;
        }
      }

      return pattern;
    };

    var setupTimingPattern = function() {

      for (var r = 8; r < _moduleCount - 8; r += 1) {
        if (_modules[r][6] != null) {
          continue;
        }
        _modules[r][6] = (r % 2 == 0);
      }

      for (var c = 8; c < _moduleCount - 8; c += 1) {
        if (_modules[6][c] != null) {
          continue;
        }
        _modules[6][c] = (c % 2 == 0);
      }
    };

    var setupPositionAdjustPattern = function() {

      var pos = QRUtil.getPatternPosition(_typeNumber);

      for (var i = 0; i < pos.length; i += 1) {

        for (var j = 0; j < pos.length; j += 1) {

          var row = pos[i];
          var col = pos[j];

          if (_modules[row][col] != null) {
            continue;
          }

          for (var r = -2; r <= 2; r += 1) {

            for (var c = -2; c <= 2; c += 1) {

              if (r == -2 || r == 2 || c == -2 || c == 2
                  || (r == 0 && c == 0) ) {
                _modules[row + r][col + c] = true;
              } else {
                _modules[row + r][col + c] = false;
              }
            }
          }
        }
      }
    };

    var setupTypeNumber = function(test) {

      var bits = QRUtil.getBCHTypeNumber(_typeNumber);

      for (var i = 0; i < 18; i += 1) {
        var mod = (!test && ( (bits >> i) & 1) == 1);
        _modules[Math.floor(i / 3)][i % 3 + _moduleCount - 8 - 3] = mod;
      }

      for (var i = 0; i < 18; i += 1) {
        var mod = (!test && ( (bits >> i) & 1) == 1);
        _modules[i % 3 + _moduleCount - 8 - 3][Math.floor(i / 3)] = mod;
      }
    };

    var setupTypeInfo = function(test, maskPattern) {

      var data = (_errorCorrectionLevel << 3) | maskPattern;
      var bits = QRUtil.getBCHTypeInfo(data);

      // vertical
      for (var i = 0; i < 15; i += 1) {

        var mod = (!test && ( (bits >> i) & 1) == 1);

        if (i < 6) {
          _modules[i][8] = mod;
        } else if (i < 8) {
          _modules[i + 1][8] = mod;
        } else {
          _modules[_moduleCount - 15 + i][8] = mod;
        }
      }

      // horizontal
      for (var i = 0; i < 15; i += 1) {

        var mod = (!test && ( (bits >> i) & 1) == 1);

        if (i < 8) {
          _modules[8][_moduleCount - i - 1] = mod;
        } else if (i < 9) {
          _modules[8][15 - i - 1 + 1] = mod;
        } else {
          _modules[8][15 - i - 1] = mod;
        }
      }

      // fixed module
      _modules[_moduleCount - 8][8] = (!test);
    };

    var mapData = function(data, maskPattern) {

      var inc = -1;
      var row = _moduleCount - 1;
      var bitIndex = 7;
      var byteIndex = 0;
      var maskFunc = QRUtil.getMaskFunction(maskPattern);

      for (var col = _moduleCount - 1; col > 0; col -= 2) {

        if (col == 6) col -= 1;

        while (true) {

          for (var c = 0; c < 2; c += 1) {

            if (_modules[row][col - c] == null) {

              var dark = false;

              if (byteIndex < data.length) {
                dark = ( ( (data[byteIndex] >>> bitIndex) & 1) == 1);
              }

              var mask = maskFunc(row, col - c);

              if (mask) {
                dark = !dark;
              }

              _modules[row][col - c] = dark;
              bitIndex -= 1;

              if (bitIndex == -1) {
                byteIndex += 1;
                bitIndex = 7;
              }
            }
          }

          row += inc;

          if (row < 0 || _moduleCount <= row) {
            row -= inc;
            inc = -inc;
            break;
          }
        }
      }
    };

    var createBytes = function(buffer, rsBlocks) {

      var offset = 0;

      var maxDcCount = 0;
      var maxEcCount = 0;

      var dcdata = new Array(rsBlocks.length);
      var ecdata = new Array(rsBlocks.length);

      for (var r = 0; r < rsBlocks.length; r += 1) {

        var dcCount = rsBlocks[r].dataCount;
        var ecCount = rsBlocks[r].totalCount - dcCount;

        maxDcCount = Math.max(maxDcCount, dcCount);
        maxEcCount = Math.max(maxEcCount, ecCount);

        dcdata[r] = new Array(dcCount);

        for (var i = 0; i < dcdata[r].length; i += 1) {
          dcdata[r][i] = 0xff & buffer.getBuffer()[i + offset];
        }
        offset += dcCount;

        var rsPoly = QRUtil.getErrorCorrectPolynomial(ecCount);
        var rawPoly = qrPolynomial(dcdata[r], rsPoly.getLength() - 1);

        var modPoly = rawPoly.mod(rsPoly);
        ecdata[r] = new Array(rsPoly.getLength() - 1);
        for (var i = 0; i < ecdata[r].length; i += 1) {
          var modIndex = i + modPoly.getLength() - ecdata[r].length;
          ecdata[r][i] = (modIndex >= 0)? modPoly.getAt(modIndex) : 0;
        }
      }

      var totalCodeCount = 0;
      for (var i = 0; i < rsBlocks.length; i += 1) {
        totalCodeCount += rsBlocks[i].totalCount;
      }

      var data = new Array(totalCodeCount);
      var index = 0;

      for (var i = 0; i < maxDcCount; i += 1) {
        for (var r = 0; r < rsBlocks.length; r += 1) {
          if (i < dcdata[r].length) {
            data[index] = dcdata[r][i];
            index += 1;
          }
        }
      }

      for (var i = 0; i < maxEcCount; i += 1) {
        for (var r = 0; r < rsBlocks.length; r += 1) {
          if (i < ecdata[r].length) {
            data[index] = ecdata[r][i];
            index += 1;
          }
        }
      }

      return data;
    };

    var createData = function(typeNumber, errorCorrectionLevel, dataList) {

      var rsBlocks = QRRSBlock.getRSBlocks(typeNumber, errorCorrectionLevel);

      var buffer = qrBitBuffer();

      for (var i = 0; i < dataList.length; i += 1) {
        var data = dataList[i];
        buffer.put(data.getMode(), 4);
        buffer.put(data.getLength(), QRUtil.getLengthInBits(data.getMode(), typeNumber) );
        data.write(buffer);
      }

      // calc num max data.
      var totalDataCount = 0;
      for (var i = 0; i < rsBlocks.length; i += 1) {
        totalDataCount += rsBlocks[i].dataCount;
      }

      if (buffer.getLengthInBits() > totalDataCount * 8) {
        throw 'code length overflow. ('
          + buffer.getLengthInBits()
          + '>'
          + totalDataCount * 8
          + ')';
      }

      // end code
      if (buffer.getLengthInBits() + 4 <= totalDataCount * 8) {
        buffer.put(0, 4);
      }

      // padding
      while (buffer.getLengthInBits() % 8 != 0) {
        buffer.putBit(false);
      }

      // padding
      while (true) {

        if (buffer.getLengthInBits() >= totalDataCount * 8) {
          break;
        }
        buffer.put(PAD0, 8);

        if (buffer.getLengthInBits() >= totalDataCount * 8) {
          break;
        }
        buffer.put(PAD1, 8);
      }

      return createBytes(buffer, rsBlocks);
    };

    _this.addData = function(data, mode) {

      mode = mode || 'Byte';

      var newData = null;

      switch(mode) {
      case 'Numeric' :
        newData = qrNumber(data);
        break;
      case 'Alphanumeric' :
        newData = qrAlphaNum(data);
        break;
      case 'Byte' :
        newData = qr8BitByte(data);
        break;
      case 'Kanji' :
        newData = qrKanji(data);
        break;
      default :
        throw 'mode:' + mode;
      }

      _dataList.push(newData);
      _dataCache = null;
    };

    _this.isDark = function(row, col) {
      if (row < 0 || _moduleCount <= row || col < 0 || _moduleCount <= col) {
        throw row + ',' + col;
      }
      return _modules[row][col];
    };

    _this.getModuleCount = function() {
      return _moduleCount;
    };

    _this.make = function() {
      if (_typeNumber < 1) {
        var typeNumber = 1;

        for (; typeNumber < 40; typeNumber++) {
          var rsBlocks = QRRSBlock.getRSBlocks(typeNumber, _errorCorrectionLevel);
          var buffer = qrBitBuffer();

          for (var i = 0; i < _dataList.length; i++) {
            var data = _dataList[i];
            buffer.put(data.getMode(), 4);
            buffer.put(data.getLength(), QRUtil.getLengthInBits(data.getMode(), typeNumber) );
            data.write(buffer);
          }

          var totalDataCount = 0;
          for (var i = 0; i < rsBlocks.length; i++) {
            totalDataCount += rsBlocks[i].dataCount;
          }

          if (buffer.getLengthInBits() <= totalDataCount * 8) {
            break;
          }
        }

        _typeNumber = typeNumber;
      }

      makeImpl(false, getBestMaskPattern() );
    };

    _this.createTableTag = function(cellSize, margin) {

      cellSize = cellSize || 2;
      margin = (typeof margin == 'undefined')? cellSize * 4 : margin;

      var qrHtml = '';

      qrHtml += '<table style="';
      qrHtml += ' border-width: 0px; border-style: none;';
      qrHtml += ' border-collapse: collapse;';
      qrHtml += ' padding: 0px; margin: ' + margin + 'px;';
      qrHtml += '">';
      qrHtml += '<tbody>';

      for (var r = 0; r < _this.getModuleCount(); r += 1) {

        qrHtml += '<tr>';

        for (var c = 0; c < _this.getModuleCount(); c += 1) {
          qrHtml += '<td style="';
          qrHtml += ' border-width: 0px; border-style: none;';
          qrHtml += ' border-collapse: collapse;';
          qrHtml += ' padding: 0px; margin: 0px;';
          qrHtml += ' width: ' + cellSize + 'px;';
          qrHtml += ' height: ' + cellSize + 'px;';
          qrHtml += ' background-color: ';
          qrHtml += _this.isDark(r, c)? '#000000' : '#ffffff';
          qrHtml += ';';
          qrHtml += '"/>';
        }

        qrHtml += '</tr>';
      }

      qrHtml += '</tbody>';
      qrHtml += '</table>';

      return qrHtml;
    };

    _this.createSvgTag = function(cellSize, margin, alt, title) {

      var opts = {};
      if (typeof arguments[0] == 'object') {
        // Called by options.
        opts = arguments[0];
        // overwrite cellSize and margin.
        cellSize = opts.cellSize;
        margin = opts.margin;
        alt = opts.alt;
        title = opts.title;
      }

      cellSize = cellSize || 2;
      margin = (typeof margin == 'undefined')? cellSize * 4 : margin;

      // Compose alt property surrogate
      alt = (typeof alt === 'string') ? {text: alt} : alt || {};
      alt.text = alt.text || null;
      alt.id = (alt.text) ? alt.id || 'qrcode-description' : null;

      // Compose title property surrogate
      title = (typeof title === 'string') ? {text: title} : title || {};
      title.text = title.text || null;
      title.id = (title.text) ? title.id || 'qrcode-title' : null;

      var size = _this.getModuleCount() * cellSize + margin * 2;
      var c, mc, r, mr, qrSvg='', rect;

      rect = 'l' + cellSize + ',0 0,' + cellSize +
        ' -' + cellSize + ',0 0,-' + cellSize + 'z ';

      qrSvg += '<svg version="1.1" xmlns="http://www.w3.org/2000/svg"';
      qrSvg += !opts.scalable ? ' width="' + size + 'px" height="' + size + 'px"' : '';
      qrSvg += ' viewBox="0 0 ' + size + ' ' + size + '" ';
      qrSvg += ' preserveAspectRatio="xMinYMin meet"';
      qrSvg += (title.text || alt.text) ? ' role="img" aria-labelledby="' +
          escapeXml([title.id, alt.id].join(' ').trim() ) + '"' : '';
      qrSvg += '>';
      qrSvg += (title.text) ? '<title id="' + escapeXml(title.id) + '">' +
          escapeXml(title.text) + '</title>' : '';
      qrSvg += (alt.text) ? '<description id="' + escapeXml(alt.id) + '">' +
          escapeXml(alt.text) + '</description>' : '';
      qrSvg += '<rect width="100%" height="100%" fill="white" cx="0" cy="0"/>';
      qrSvg += '<path d="';

      for (r = 0; r < _this.getModuleCount(); r += 1) {
        mr = r * cellSize + margin;
        for (c = 0; c < _this.getModuleCount(); c += 1) {
          if (_this.isDark(r, c) ) {
            mc = c*cellSize+margin;
            qrSvg += 'M' + mc + ',' + mr + rect;
          }
        }
      }

      qrSvg += '" stroke="transparent" fill="black"/>';
      qrSvg += '</svg>';

      return qrSvg;
    };

    _this.createDataURL = function(cellSize, margin) {

      cellSize = cellSize || 2;
      margin = (typeof margin == 'undefined')? cellSize * 4 : margin;

      var size = _this.getModuleCount() * cellSize + margin * 2;
      var min = margin;
      var max = size - margin;

      return createDataURL(size, size, function(x, y) {
        if (min <= x && x < max && min <= y && y < max) {
          var c = Math.floor( (x - min) / cellSize);
          var r = Math.floor( (y - min) / cellSize);
          return _this.isDark(r, c)? 0 : 1;
        } else {
          return 1;
        }
      } );
    };

    _this.createImgTag = function(cellSize, margin, alt) {

      cellSize = cellSize || 2;
      margin = (typeof margin == 'undefined')? cellSize * 4 : margin;

      var size = _this.getModuleCount() * cellSize + margin * 2;

      var img = '';
      img += '<img';
      img += '\u0020src="';
      img += _this.createDataURL(cellSize, margin);
      img += '"';
      img += '\u0020width="';
      img += size;
      img += '"';
      img += '\u0020height="';
      img += size;
      img += '"';
      if (alt) {
        img += '\u0020alt="';
        img += escapeXml(alt);
        img += '"';
      }
      img += '/>';

      return img;
    };

    var escapeXml = function(s) {
      var escaped = '';
      for (var i = 0; i < s.length; i += 1) {
        var c = s.charAt(i);
        switch(c) {
        case '<': escaped += '&lt;'; break;
        case '>': escaped += '&gt;'; break;
        case '&': escaped += '&amp;'; break;
        case '"': escaped += '&quot;'; break;
        default : escaped += c; break;
        }
      }
      return escaped;
    };

    var _createHalfASCII = function(margin) {
      var cellSize = 1;
      margin = (typeof margin == 'undefined')? cellSize * 2 : margin;

      var size = _this.getModuleCount() * cellSize + margin * 2;
      var min = margin;
      var max = size - margin;

      var y, x, r1, r2, p;

      var blocks = {
        '██': '█',
        '█ ': '▀',
        ' █': '▄',
        '  ': ' '
      };

      var blocksLastLineNoMargin = {
        '██': '▀',
        '█ ': '▀',
        ' █': ' ',
        '  ': ' '
      };

      var ascii = '';
      for (y = 0; y < size; y += 2) {
        r1 = Math.floor((y - min) / cellSize);
        r2 = Math.floor((y + 1 - min) / cellSize);
        for (x = 0; x < size; x += 1) {
          p = '█';

          if (min <= x && x < max && min <= y && y < max && _this.isDark(r1, Math.floor((x - min) / cellSize))) {
            p = ' ';
          }

          if (min <= x && x < max && min <= y+1 && y+1 < max && _this.isDark(r2, Math.floor((x - min) / cellSize))) {
            p += ' ';
          }
          else {
            p += '█';
          }

          // Output 2 characters per pixel, to create full square. 1 character per pixels gives only half width of square.
          ascii += (margin < 1 && y+1 >= max) ? blocksLastLineNoMargin[p] : blocks[p];
        }

        ascii += '\n';
      }

      if (size % 2 && margin > 0) {
        return ascii.substring(0, ascii.length - size - 1) + Array(size+1).join('▀');
      }

      return ascii.substring(0, ascii.length-1);
    };

    _this.createASCII = function(cellSize, margin) {
      cellSize = cellSize || 1;

      if (cellSize < 2) {
        return _createHalfASCII(margin);
      }

      cellSize -= 1;
      margin = (typeof margin == 'undefined')? cellSize * 2 : margin;

      var size = _this.getModuleCount() * cellSize + margin * 2;
      var min = margin;
      var max = size - margin;

      var y, x, r, p;

      var white = Array(cellSize+1).join('██');
      var black = Array(cellSize+1).join('  ');

      var ascii = '';
      var line = '';
      for (y = 0; y < size; y += 1) {
        r = Math.floor( (y - min) / cellSize);
        line = '';
        for (x = 0; x < size; x += 1) {
          p = 1;

          if (min <= x && x < max && min <= y && y < max && _this.isDark(r, Math.floor((x - min) / cellSize))) {
            p = 0;
          }

          // Output 2 characters per pixel, to create full square. 1 character per pixels gives only half width of square.
          line += p ? white : black;
        }

        for (r = 0; r < cellSize; r += 1) {
          ascii += line + '\n';
        }
      }

      return ascii.substring(0, ascii.length-1);
    };

    _this.renderTo2dContext = function(context, cellSize) {
      cellSize = cellSize || 2;
      var length = _this.getModuleCount();
      for (var row = 0; row < length; row++) {
        for (var col = 0; col < length; col++) {
          context.fillStyle = _this.isDark(row, col) ? 'black' : 'white';
          context.fillRect(row * cellSize, col * cellSize, cellSize, cellSize);
        }
      }
    }

    return _this;
  };

  //---------------------------------------------------------------------
  // qrcode.stringToBytes
  //---------------------------------------------------------------------

  qrcode.stringToBytesFuncs = {
    'default' : function(s) {
      var bytes = [];
      for (var i = 0; i < s.length; i += 1) {
        var c = s.charCodeAt(i);
        bytes.push(c & 0xff);
      }
      return bytes;
    }
  };

  qrcode.stringToBytes = qrcode.stringToBytesFuncs['default'];

  //---------------------------------------------------------------------
  // qrcode.createStringToBytes
  //---------------------------------------------------------------------

  /**
   * @param unicodeData base64 string of byte array.
   * [16bit Unicode],[16bit Bytes], ...
   * @param numChars
   */
  qrcode.createStringToBytes = function(unicodeData, numChars) {

    // create conversion map.

    var unicodeMap = function() {

      var bin = base64DecodeInputStream(unicodeData);
      var read = function() {
        var b = bin.read();
        if (b == -1) throw 'eof';
        return b;
      };

      var count = 0;
      var unicodeMap = {};
      while (true) {
        var b0 = bin.read();
        if (b0 == -1) break;
        var b1 = read();
        var b2 = read();
        var b3 = read();
        var k = String.fromCharCode( (b0 << 8) | b1);
        var v = (b2 << 8) | b3;
        unicodeMap[k] = v;
        count += 1;
      }
      if (count != numChars) {
        throw count + ' != ' + numChars;
      }

      return unicodeMap;
    }();

    var unknownChar = '?'.charCodeAt(0);

    return function(s) {
      var bytes = [];
      for (var i = 0; i < s.length; i += 1) {
        var c = s.charCodeAt(i);
        if (c < 128) {
          bytes.push(c);
        } else {
          var b = unicodeMap[s.charAt(i)];
          if (typeof b == 'number') {
            if ( (b & 0xff) == b) {
              // 1byte
              bytes.push(b);
            } else {
              // 2bytes
              bytes.push(b >>> 8);
              bytes.push(b & 0xff);
            }
          } else {
            bytes.push(unknownChar);
          }
        }
      }
      return bytes;
    };
  };

  //---------------------------------------------------------------------
  // QRMode
  //---------------------------------------------------------------------

  var QRMode = {
    MODE_NUMBER :    1 << 0,
    MODE_ALPHA_NUM : 1 << 1,
    MODE_8BIT_BYTE : 1 << 2,
    MODE_KANJI :     1 << 3
  };

  //---------------------------------------------------------------------
  // QRErrorCorrectionLevel
  //---------------------------------------------------------------------

  var QRErrorCorrectionLevel = {
    L : 1,
    M : 0,
    Q : 3,
    H : 2
  };

  //---------------------------------------------------------------------
  // QRMaskPattern
  //---------------------------------------------------------------------

  var QRMaskPattern = {
    PATTERN000 : 0,
    PATTERN001 : 1,
    PATTERN010 : 2,
    PATTERN011 : 3,
    PATTERN100 : 4,
    PATTERN101 : 5,
    PATTERN110 : 6,
    PATTERN111 : 7
  };

  //---------------------------------------------------------------------
  // QRUtil
  //---------------------------------------------------------------------

  var QRUtil = function() {

    var PATTERN_POSITION_TABLE = [
      [],
      [6, 18],
      [6, 22],
      [6, 26],
      [6, 30],
      [6, 34],
      [6, 22, 38],
      [6, 24, 42],
      [6, 26, 46],
      [6, 28, 50],
      [6, 30, 54],
      [6, 32, 58],
      [6, 34, 62],
      [6, 26, 46, 66],
      [6, 26, 48, 70],
      [6, 26, 50, 74],
      [6, 30, 54, 78],
      [6, 30, 56, 82],
      [6, 30, 58, 86],
      [6, 34, 62, 90],
      [6, 28, 50, 72, 94],
      [6, 26, 50, 74, 98],
      [6, 30, 54, 78, 102],
      [6, 28, 54, 80, 106],
      [6, 32, 58, 84, 110],
      [6, 30, 58, 86, 114],
      [6, 34, 62, 90, 118],
      [6, 26, 50, 74, 98, 122],
      [6, 30, 54, 78, 102, 126],
      [6, 26, 52, 78, 104, 130],
      [6, 30, 56, 82, 108, 134],
      [6, 34, 60, 86, 112, 138],
      [6, 30, 58, 86, 114, 142],
      [6, 34, 62, 90, 118, 146],
      [6, 30, 54, 78, 102, 126, 150],
      [6, 24, 50, 76, 102, 128, 154],
      [6, 28, 54, 80, 106, 132, 158],
      [6, 32, 58, 84, 110, 136, 162],
      [6, 26, 54, 82, 110, 138, 166],
      [6, 30, 58, 86, 114, 142, 170]
    ];
    var G15 = (1 << 10) | (1 << 8) | (1 << 5) | (1 << 4) | (1 << 2) | (1 << 1) | (1 << 0);
    var G18 = (1 << 12) | (1 << 11) | (1 << 10) | (1 << 9) | (1 << 8) | (1 << 5) | (1 << 2) | (1 << 0);
    var G15_MASK = (1 << 14) | (1 << 12) | (1 << 10) | (1 << 4) | (1 << 1);

    var _this = {};

    var getBCHDigit = function(data) {
      var digit = 0;
      while (data != 0) {
        digit += 1;
        data >>>= 1;
      }
      return digit;
    };

    _this.getBCHTypeInfo = function(data) {
      var d = data << 10;
      while (getBCHDigit(d) - getBCHDigit(G15) >= 0) {
        d ^= (G15 << (getBCHDigit(d) - getBCHDigit(G15) ) );
      }
      return ( (data << 10) | d) ^ G15_MASK;
    };

    _this.getBCHTypeNumber = function(data) {
      var d = data << 12;
      while (getBCHDigit(d) - getBCHDigit(G18) >= 0) {
        d ^= (G18 << (getBCHDigit(d) - getBCHDigit(G18) ) );
      }
      return (data << 12) | d;
    };

    _this.getPatternPosition = function(typeNumber) {
      return PATTERN_POSITION_TABLE[typeNumber - 1];
    };

    _this.getMaskFunction = function(maskPattern) {

      switch (maskPattern) {

      case QRMaskPattern.PATTERN000 :
        return function(i, j) { return (i + j) % 2 == 0; };
      case QRMaskPattern.PATTERN001 :
        return function(i, j) { return i % 2 == 0; };
      case QRMaskPattern.PATTERN010 :
        return function(i, j) { return j % 3 == 0; };
      case QRMaskPattern.PATTERN011 :
        return function(i, j) { return (i + j) % 3 == 0; };
      case QRMaskPattern.PATTERN100 :
        return function(i, j) { return (Math.floor(i / 2) + Math.floor(j / 3) ) % 2 == 0; };
      case QRMaskPattern.PATTERN101 :
        return function(i, j) { return (i * j) % 2 + (i * j) % 3 == 0; };
      case QRMaskPattern.PATTERN110 :
        return function(i, j) { return ( (i * j) % 2 + (i * j) % 3) % 2 == 0; };
      case QRMaskPattern.PATTERN111 :
        return function(i, j) { return ( (i * j) % 3 + (i + j) % 2) % 2 == 0; };

      default :
        throw 'bad maskPattern:' + maskPattern;
      }
    };

    _this.getErrorCorrectPolynomial = function(errorCorrectLength) {
      var a = qrPolynomial([1], 0);
      for (var i = 0; i < errorCorrectLength; i += 1) {
        a = a.multiply(qrPolynomial([1, QRMath.gexp(i)], 0) );
      }
      return a;
    };

    _this.getLengthInBits = function(mode, type) {

      if (1 <= type && type < 10) {

        // 1 - 9

        switch(mode) {
        case QRMode.MODE_NUMBER    : return 10;
        case QRMode.MODE_ALPHA_NUM : return 9;
        case QRMode.MODE_8BIT_BYTE : return 8;
        case QRMode.MODE_KANJI     : return 8;
        default :
          throw 'mode:' + mode;
        }

      } else if (type < 27) {

        // 10 - 26

        switch(mode) {
        case QRMode.MODE_NUMBER    : return 12;
        case QRMode.MODE_ALPHA_NUM : return 11;
        case QRMode.MODE_8BIT_BYTE : return 16;
        case QRMode.MODE_KANJI     : return 10;
        default :
          throw 'mode:' + mode;
        }

      } else if (type < 41) {

        // 27 - 40

        switch(mode) {
        case QRMode.MODE_NUMBER    : return 14;
        case QRMode.MODE_ALPHA_NUM : return 13;
        case QRMode.MODE_8BIT_BYTE : return 16;
        case QRMode.MODE_KANJI     : return 12;
        default :
          throw 'mode:' + mode;
        }

      } else {
        throw 'type:' + type;
      }
    };

    _this.getLostPoint = function(qrcode) {

      var moduleCount = qrcode.getModuleCount();

      var lostPoint = 0;

      // LEVEL1

      for (var row = 0; row < moduleCount; row += 1) {
        for (var col = 0; col < moduleCount; col += 1) {

          var sameCount = 0;
          var dark = qrcode.isDark(row, col);

          for (var r = -1; r <= 1; r += 1) {

            if (row + r < 0 || moduleCount <= row + r) {
              continue;
            }

            for (var c = -1; c <= 1; c += 1) {

              if (col + c < 0 || moduleCount <= col + c) {
                continue;
              }

              if (r == 0 && c == 0) {
                continue;
              }

              if (dark == qrcode.isDark(row + r, col + c) ) {
                sameCount += 1;
              }
            }
          }

          if (sameCount > 5) {
            lostPoint += (3 + sameCount - 5);
          }
        }
      };

      // LEVEL2

      for (var row = 0; row < moduleCount - 1; row += 1) {
        for (var col = 0; col < moduleCount - 1; col += 1) {
          var count = 0;
          if (qrcode.isDark(row, col) ) count += 1;
          if (qrcode.isDark(row + 1, col) ) count += 1;
          if (qrcode.isDark(row, col + 1) ) count += 1;
          if (qrcode.isDark(row + 1, col + 1) ) count += 1;
          if (count == 0 || count == 4) {
            lostPoint += 3;
          }
        }
      }

      // LEVEL3

      for (var row = 0; row < moduleCount; row += 1) {
        for (var col = 0; col < moduleCount - 6; col += 1) {
          if (qrcode.isDark(row, col)
              && !qrcode.isDark(row, col + 1)
              &&  qrcode.isDark(row, col + 2)
              &&  qrcode.isDark(row, col + 3)
              &&  qrcode.isDark(row, col + 4)
              && !qrcode.isDark(row, col + 5)
              &&  qrcode.isDark(row, col + 6) ) {
            lostPoint += 40;
          }
        }
      }

      for (var col = 0; col < moduleCount; col += 1) {
        for (var row = 0; row < moduleCount - 6; row += 1) {
          if (qrcode.isDark(row, col)
              && !qrcode.isDark(row + 1, col)
              &&  qrcode.isDark(row + 2, col)
              &&  qrcode.isDark(row + 3, col)
              &&  qrcode.isDark(row + 4, col)
              && !qrcode.isDark(row + 5, col)
              &&  qrcode.isDark(row + 6, col) ) {
            lostPoint += 40;
          }
        }
      }

      // LEVEL4

      var darkCount = 0;

      for (var col = 0; col < moduleCount; col += 1) {
        for (var row = 0; row < moduleCount; row += 1) {
          if (qrcode.isDark(row, col) ) {
            darkCount += 1;
          }
        }
      }

      var ratio = Math.abs(100 * darkCount / moduleCount / moduleCount - 50) / 5;
      lostPoint += ratio * 10;

      return lostPoint;
    };

    return _this;
  }();

  //---------------------------------------------------------------------
  // QRMath
  //---------------------------------------------------------------------

  var QRMath = function() {

    var EXP_TABLE = new Array(256);
    var LOG_TABLE = new Array(256);

    // initialize tables
    for (var i = 0; i < 8; i += 1) {
      EXP_TABLE[i] = 1 << i;
    }
    for (var i = 8; i < 256; i += 1) {
      EXP_TABLE[i] = EXP_TABLE[i - 4]
        ^ EXP_TABLE[i - 5]
        ^ EXP_TABLE[i - 6]
        ^ EXP_TABLE[i - 8];
    }
    for (var i = 0; i < 255; i += 1) {
      LOG_TABLE[EXP_TABLE[i] ] = i;
    }

    var _this = {};

    _this.glog = function(n) {

      if (n < 1) {
        throw 'glog(' + n + ')';
      }

      return LOG_TABLE[n];
    };

    _this.gexp = function(n) {

      while (n < 0) {
        n += 255;
      }

      while (n >= 256) {
        n -= 255;
      }

      return EXP_TABLE[n];
    };

    return _this;
  }();

  //---------------------------------------------------------------------
  // qrPolynomial
  //---------------------------------------------------------------------

  function qrPolynomial(num, shift) {

    if (typeof num.length == 'undefined') {
      throw num.length + '/' + shift;
    }

    var _num = function() {
      var offset = 0;
      while (offset < num.length && num[offset] == 0) {
        offset += 1;
      }
      var _num = new Array(num.length - offset + shift);
      for (var i = 0; i < num.length - offset; i += 1) {
        _num[i] = num[i + offset];
      }
      return _num;
    }();

    var _this = {};

    _this.getAt = function(index) {
      return _num[index];
    };

    _this.getLength = function() {
      return _num.length;
    };

    _this.multiply = function(e) {

      var num = new Array(_this.getLength() + e.getLength() - 1);

      for (var i = 0; i < _this.getLength(); i += 1) {
        for (var j = 0; j < e.getLength(); j += 1) {
          num[i + j] ^= QRMath.gexp(QRMath.glog(_this.getAt(i) ) + QRMath.glog(e.getAt(j) ) );
        }
      }

      return qrPolynomial(num, 0);
    };

    _this.mod = function(e) {

      if (_this.getLength() - e.getLength() < 0) {
        return _this;
      }

      var ratio = QRMath.glog(_this.getAt(0) ) - QRMath.glog(e.getAt(0) );

      var num = new Array(_this.getLength() );
      for (var i = 0; i < _this.getLength(); i += 1) {
        num[i] = _this.getAt(i);
      }

      for (var i = 0; i < e.getLength(); i += 1) {
        num[i] ^= QRMath.gexp(QRMath.glog(e.getAt(i) ) + ratio);
      }

      // recursive call
      return qrPolynomial(num, 0).mod(e);
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // QRRSBlock
  //---------------------------------------------------------------------

  var QRRSBlock = function() {

    var RS_BLOCK_TABLE = [

      // L
      // M
      // Q
      // H

      // 1
      [1, 26, 19],
      [1, 26, 16],
      [1, 26, 13],
      [1, 26, 9],

      // 2
      [1, 44, 34],
      [1, 44, 28],
      [1, 44, 22],
      [1, 44, 16],

      // 3
      [1, 70, 55],
      [1, 70, 44],
      [2, 35, 17],
      [2, 35, 13],

      // 4
      [1, 100, 80],
      [2, 50, 32],
      [2, 50, 24],
      [4, 25, 9],

      // 5
      [1, 134, 108],
      [2, 67, 43],
      [2, 33, 15, 2, 34, 16],
      [2, 33, 11, 2, 34, 12],

      // 6
      [2, 86, 68],
      [4, 43, 27],
      [4, 43, 19],
      [4, 43, 15],

      // 7
      [2, 98, 78],
      [4, 49, 31],
      [2, 32, 14, 4, 33, 15],
      [4, 39, 13, 1, 40, 14],

      // 8
      [2, 121, 97],
      [2, 60, 38, 2, 61, 39],
      [4, 40, 18, 2, 41, 19],
      [4, 40, 14, 2, 41, 15],

      // 9
      [2, 146, 116],
      [3, 58, 36, 2, 59, 37],
      [4, 36, 16, 4, 37, 17],
      [4, 36, 12, 4, 37, 13],

      // 10
      [2, 86, 68, 2, 87, 69],
      [4, 69, 43, 1, 70, 44],
      [6, 43, 19, 2, 44, 20],
      [6, 43, 15, 2, 44, 16],

      // 11
      [4, 101, 81],
      [1, 80, 50, 4, 81, 51],
      [4, 50, 22, 4, 51, 23],
      [3, 36, 12, 8, 37, 13],

      // 12
      [2, 116, 92, 2, 117, 93],
      [6, 58, 36, 2, 59, 37],
      [4, 46, 20, 6, 47, 21],
      [7, 42, 14, 4, 43, 15],

      // 13
      [4, 133, 107],
      [8, 59, 37, 1, 60, 38],
      [8, 44, 20, 4, 45, 21],
      [12, 33, 11, 4, 34, 12],

      // 14
      [3, 145, 115, 1, 146, 116],
      [4, 64, 40, 5, 65, 41],
      [11, 36, 16, 5, 37, 17],
      [11, 36, 12, 5, 37, 13],

      // 15
      [5, 109, 87, 1, 110, 88],
      [5, 65, 41, 5, 66, 42],
      [5, 54, 24, 7, 55, 25],
      [11, 36, 12, 7, 37, 13],

      // 16
      [5, 122, 98, 1, 123, 99],
      [7, 73, 45, 3, 74, 46],
      [15, 43, 19, 2, 44, 20],
      [3, 45, 15, 13, 46, 16],

      // 17
      [1, 135, 107, 5, 136, 108],
      [10, 74, 46, 1, 75, 47],
      [1, 50, 22, 15, 51, 23],
      [2, 42, 14, 17, 43, 15],

      // 18
      [5, 150, 120, 1, 151, 121],
      [9, 69, 43, 4, 70, 44],
      [17, 50, 22, 1, 51, 23],
      [2, 42, 14, 19, 43, 15],

      // 19
      [3, 141, 113, 4, 142, 114],
      [3, 70, 44, 11, 71, 45],
      [17, 47, 21, 4, 48, 22],
      [9, 39, 13, 16, 40, 14],

      // 20
      [3, 135, 107, 5, 136, 108],
      [3, 67, 41, 13, 68, 42],
      [15, 54, 24, 5, 55, 25],
      [15, 43, 15, 10, 44, 16],

      // 21
      [4, 144, 116, 4, 145, 117],
      [17, 68, 42],
      [17, 50, 22, 6, 51, 23],
      [19, 46, 16, 6, 47, 17],

      // 22
      [2, 139, 111, 7, 140, 112],
      [17, 74, 46],
      [7, 54, 24, 16, 55, 25],
      [34, 37, 13],

      // 23
      [4, 151, 121, 5, 152, 122],
      [4, 75, 47, 14, 76, 48],
      [11, 54, 24, 14, 55, 25],
      [16, 45, 15, 14, 46, 16],

      // 24
      [6, 147, 117, 4, 148, 118],
      [6, 73, 45, 14, 74, 46],
      [11, 54, 24, 16, 55, 25],
      [30, 46, 16, 2, 47, 17],

      // 25
      [8, 132, 106, 4, 133, 107],
      [8, 75, 47, 13, 76, 48],
      [7, 54, 24, 22, 55, 25],
      [22, 45, 15, 13, 46, 16],

      // 26
      [10, 142, 114, 2, 143, 115],
      [19, 74, 46, 4, 75, 47],
      [28, 50, 22, 6, 51, 23],
      [33, 46, 16, 4, 47, 17],

      // 27
      [8, 152, 122, 4, 153, 123],
      [22, 73, 45, 3, 74, 46],
      [8, 53, 23, 26, 54, 24],
      [12, 45, 15, 28, 46, 16],

      // 28
      [3, 147, 117, 10, 148, 118],
      [3, 73, 45, 23, 74, 46],
      [4, 54, 24, 31, 55, 25],
      [11, 45, 15, 31, 46, 16],

      // 29
      [7, 146, 116, 7, 147, 117],
      [21, 73, 45, 7, 74, 46],
      [1, 53, 23, 37, 54, 24],
      [19, 45, 15, 26, 46, 16],

      // 30
      [5, 145, 115, 10, 146, 116],
      [19, 75, 47, 10, 76, 48],
      [15, 54, 24, 25, 55, 25],
      [23, 45, 15, 25, 46, 16],

      // 31
      [13, 145, 115, 3, 146, 116],
      [2, 74, 46, 29, 75, 47],
      [42, 54, 24, 1, 55, 25],
      [23, 45, 15, 28, 46, 16],

      // 32
      [17, 145, 115],
      [10, 74, 46, 23, 75, 47],
      [10, 54, 24, 35, 55, 25],
      [19, 45, 15, 35, 46, 16],

      // 33
      [17, 145, 115, 1, 146, 116],
      [14, 74, 46, 21, 75, 47],
      [29, 54, 24, 19, 55, 25],
      [11, 45, 15, 46, 46, 16],

      // 34
      [13, 145, 115, 6, 146, 116],
      [14, 74, 46, 23, 75, 47],
      [44, 54, 24, 7, 55, 25],
      [59, 46, 16, 1, 47, 17],

      // 35
      [12, 151, 121, 7, 152, 122],
      [12, 75, 47, 26, 76, 48],
      [39, 54, 24, 14, 55, 25],
      [22, 45, 15, 41, 46, 16],

      // 36
      [6, 151, 121, 14, 152, 122],
      [6, 75, 47, 34, 76, 48],
      [46, 54, 24, 10, 55, 25],
      [2, 45, 15, 64, 46, 16],

      // 37
      [17, 152, 122, 4, 153, 123],
      [29, 74, 46, 14, 75, 47],
      [49, 54, 24, 10, 55, 25],
      [24, 45, 15, 46, 46, 16],

      // 38
      [4, 152, 122, 18, 153, 123],
      [13, 74, 46, 32, 75, 47],
      [48, 54, 24, 14, 55, 25],
      [42, 45, 15, 32, 46, 16],

      // 39
      [20, 147, 117, 4, 148, 118],
      [40, 75, 47, 7, 76, 48],
      [43, 54, 24, 22, 55, 25],
      [10, 45, 15, 67, 46, 16],

      // 40
      [19, 148, 118, 6, 149, 119],
      [18, 75, 47, 31, 76, 48],
      [34, 54, 24, 34, 55, 25],
      [20, 45, 15, 61, 46, 16]
    ];

    var qrRSBlock = function(totalCount, dataCount) {
      var _this = {};
      _this.totalCount = totalCount;
      _this.dataCount = dataCount;
      return _this;
    };

    var _this = {};

    var getRsBlockTable = function(typeNumber, errorCorrectionLevel) {

      switch(errorCorrectionLevel) {
      case QRErrorCorrectionLevel.L :
        return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 0];
      case QRErrorCorrectionLevel.M :
        return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 1];
      case QRErrorCorrectionLevel.Q :
        return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 2];
      case QRErrorCorrectionLevel.H :
        return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 3];
      default :
        return undefined;
      }
    };

    _this.getRSBlocks = function(typeNumber, errorCorrectionLevel) {

      var rsBlock = getRsBlockTable(typeNumber, errorCorrectionLevel);

      if (typeof rsBlock == 'undefined') {
        throw 'bad rs block @ typeNumber:' + typeNumber +
            '/errorCorrectionLevel:' + errorCorrectionLevel;
      }

      var length = rsBlock.length / 3;

      var list = [];

      for (var i = 0; i < length; i += 1) {

        var count = rsBlock[i * 3 + 0];
        var totalCount = rsBlock[i * 3 + 1];
        var dataCount = rsBlock[i * 3 + 2];

        for (var j = 0; j < count; j += 1) {
          list.push(qrRSBlock(totalCount, dataCount) );
        }
      }

      return list;
    };

    return _this;
  }();

  //---------------------------------------------------------------------
  // qrBitBuffer
  //---------------------------------------------------------------------

  var qrBitBuffer = function() {

    var _buffer = [];
    var _length = 0;

    var _this = {};

    _this.getBuffer = function() {
      return _buffer;
    };

    _this.getAt = function(index) {
      var bufIndex = Math.floor(index / 8);
      return ( (_buffer[bufIndex] >>> (7 - index % 8) ) & 1) == 1;
    };

    _this.put = function(num, length) {
      for (var i = 0; i < length; i += 1) {
        _this.putBit( ( (num >>> (length - i - 1) ) & 1) == 1);
      }
    };

    _this.getLengthInBits = function() {
      return _length;
    };

    _this.putBit = function(bit) {

      var bufIndex = Math.floor(_length / 8);
      if (_buffer.length <= bufIndex) {
        _buffer.push(0);
      }

      if (bit) {
        _buffer[bufIndex] |= (0x80 >>> (_length % 8) );
      }

      _length += 1;
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // qrNumber
  //---------------------------------------------------------------------

  var qrNumber = function(data) {

    var _mode = QRMode.MODE_NUMBER;
    var _data = data;

    var _this = {};

    _this.getMode = function() {
      return _mode;
    };

    _this.getLength = function(buffer) {
      return _data.length;
    };

    _this.write = function(buffer) {

      var data = _data;

      var i = 0;

      while (i + 2 < data.length) {
        buffer.put(strToNum(data.substring(i, i + 3) ), 10);
        i += 3;
      }

      if (i < data.length) {
        if (data.length - i == 1) {
          buffer.put(strToNum(data.substring(i, i + 1) ), 4);
        } else if (data.length - i == 2) {
          buffer.put(strToNum(data.substring(i, i + 2) ), 7);
        }
      }
    };

    var strToNum = function(s) {
      var num = 0;
      for (var i = 0; i < s.length; i += 1) {
        num = num * 10 + chatToNum(s.charAt(i) );
      }
      return num;
    };

    var chatToNum = function(c) {
      if ('0' <= c && c <= '9') {
        return c.charCodeAt(0) - '0'.charCodeAt(0);
      }
      throw 'illegal char :' + c;
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // qrAlphaNum
  //---------------------------------------------------------------------

  var qrAlphaNum = function(data) {

    var _mode = QRMode.MODE_ALPHA_NUM;
    var _data = data;

    var _this = {};

    _this.getMode = function() {
      return _mode;
    };

    _this.getLength = function(buffer) {
      return _data.length;
    };

    _this.write = function(buffer) {

      var s = _data;

      var i = 0;

      while (i + 1 < s.length) {
        buffer.put(
          getCode(s.charAt(i) ) * 45 +
          getCode(s.charAt(i + 1) ), 11);
        i += 2;
      }

      if (i < s.length) {
        buffer.put(getCode(s.charAt(i) ), 6);
      }
    };

    var getCode = function(c) {

      if ('0' <= c && c <= '9') {
        return c.charCodeAt(0) - '0'.charCodeAt(0);
      } else if ('A' <= c && c <= 'Z') {
        return c.charCodeAt(0) - 'A'.charCodeAt(0) + 10;
      } else {
        switch (c) {
        case ' ' : return 36;
        case '$' : return 37;
        case '%' : return 38;
        case '*' : return 39;
        case '+' : return 40;
        case '-' : return 41;
        case '.' : return 42;
        case '/' : return 43;
        case ':' : return 44;
        default :
          throw 'illegal char :' + c;
        }
      }
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // qr8BitByte
  //---------------------------------------------------------------------

  var qr8BitByte = function(data) {

    var _mode = QRMode.MODE_8BIT_BYTE;
    var _data = data;
    var _bytes = qrcode.stringToBytes(data);

    var _this = {};

    _this.getMode = function() {
      return _mode;
    };

    _this.getLength = function(buffer) {
      return _bytes.length;
    };

    _this.write = function(buffer) {
      for (var i = 0; i < _bytes.length; i += 1) {
        buffer.put(_bytes[i], 8);
      }
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // qrKanji
  //---------------------------------------------------------------------

  var qrKanji = function(data) {

    var _mode = QRMode.MODE_KANJI;
    var _data = data;

    var stringToBytes = qrcode.stringToBytesFuncs['SJIS'];
    if (!stringToBytes) {
      throw 'sjis not supported.';
    }
    !function(c, code) {
      // self test for sjis support.
      var test = stringToBytes(c);
      if (test.length != 2 || ( (test[0] << 8) | test[1]) != code) {
        throw 'sjis not supported.';
      }
    }('\u53cb', 0x9746);

    var _bytes = stringToBytes(data);

    var _this = {};

    _this.getMode = function() {
      return _mode;
    };

    _this.getLength = function(buffer) {
      return ~~(_bytes.length / 2);
    };

    _this.write = function(buffer) {

      var data = _bytes;

      var i = 0;

      while (i + 1 < data.length) {

        var c = ( (0xff & data[i]) << 8) | (0xff & data[i + 1]);

        if (0x8140 <= c && c <= 0x9FFC) {
          c -= 0x8140;
        } else if (0xE040 <= c && c <= 0xEBBF) {
          c -= 0xC140;
        } else {
          throw 'illegal char at ' + (i + 1) + '/' + c;
        }

        c = ( (c >>> 8) & 0xff) * 0xC0 + (c & 0xff);

        buffer.put(c, 13);

        i += 2;
      }

      if (i < data.length) {
        throw 'illegal char at ' + (i + 1);
      }
    };

    return _this;
  };

  //=====================================================================
  // GIF Support etc.
  //

  //---------------------------------------------------------------------
  // byteArrayOutputStream
  //---------------------------------------------------------------------

  var byteArrayOutputStream = function() {

    var _bytes = [];

    var _this = {};

    _this.writeByte = function(b) {
      _bytes.push(b & 0xff);
    };

    _this.writeShort = function(i) {
      _this.writeByte(i);
      _this.writeByte(i >>> 8);
    };

    _this.writeBytes = function(b, off, len) {
      off = off || 0;
      len = len || b.length;
      for (var i = 0; i < len; i += 1) {
        _this.writeByte(b[i + off]);
      }
    };

    _this.writeString = function(s) {
      for (var i = 0; i < s.length; i += 1) {
        _this.writeByte(s.charCodeAt(i) );
      }
    };

    _this.toByteArray = function() {
      return _bytes;
    };

    _this.toString = function() {
      var s = '';
      s += '[';
      for (var i = 0; i < _bytes.length; i += 1) {
        if (i > 0) {
          s += ',';
        }
        s += _bytes[i];
      }
      s += ']';
      return s;
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // base64EncodeOutputStream
  //---------------------------------------------------------------------

  var base64EncodeOutputStream = function() {

    var _buffer = 0;
    var _buflen = 0;
    var _length = 0;
    var _base64 = '';

    var _this = {};

    var writeEncoded = function(b) {
      _base64 += String.fromCharCode(encode(b & 0x3f) );
    };

    var encode = function(n) {
      if (n < 0) {
        // error.
      } else if (n < 26) {
        return 0x41 + n;
      } else if (n < 52) {
        return 0x61 + (n - 26);
      } else if (n < 62) {
        return 0x30 + (n - 52);
      } else if (n == 62) {
        return 0x2b;
      } else if (n == 63) {
        return 0x2f;
      }
      throw 'n:' + n;
    };

    _this.writeByte = function(n) {

      _buffer = (_buffer << 8) | (n & 0xff);
      _buflen += 8;
      _length += 1;

      while (_buflen >= 6) {
        writeEncoded(_buffer >>> (_buflen - 6) );
        _buflen -= 6;
      }
    };

    _this.flush = function() {

      if (_buflen > 0) {
        writeEncoded(_buffer << (6 - _buflen) );
        _buffer = 0;
        _buflen = 0;
      }

      if (_length % 3 != 0) {
        // padding
        var padlen = 3 - _length % 3;
        for (var i = 0; i < padlen; i += 1) {
          _base64 += '=';
        }
      }
    };

    _this.toString = function() {
      return _base64;
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // base64DecodeInputStream
  //---------------------------------------------------------------------

  var base64DecodeInputStream = function(str) {

    var _str = str;
    var _pos = 0;
    var _buffer = 0;
    var _buflen = 0;

    var _this = {};

    _this.read = function() {

      while (_buflen < 8) {

        if (_pos >= _str.length) {
          if (_buflen == 0) {
            return -1;
          }
          throw 'unexpected end of file./' + _buflen;
        }

        var c = _str.charAt(_pos);
        _pos += 1;

        if (c == '=') {
          _buflen = 0;
          return -1;
        } else if (c.match(/^\s$/) ) {
          // ignore if whitespace.
          continue;
        }

        _buffer = (_buffer << 6) | decode(c.charCodeAt(0) );
        _buflen += 6;
      }

      var n = (_buffer >>> (_buflen - 8) ) & 0xff;
      _buflen -= 8;
      return n;
    };

    var decode = function(c) {
      if (0x41 <= c && c <= 0x5a) {
        return c - 0x41;
      } else if (0x61 <= c && c <= 0x7a) {
        return c - 0x61 + 26;
      } else if (0x30 <= c && c <= 0x39) {
        return c - 0x30 + 52;
      } else if (c == 0x2b) {
        return 62;
      } else if (c == 0x2f) {
        return 63;
      } else {
        throw 'c:' + c;
      }
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // gifImage (B/W)
  //---------------------------------------------------------------------

  var gifImage = function(width, height) {

    var _width = width;
    var _height = height;
    var _data = new Array(width * height);

    var _this = {};

    _this.setPixel = function(x, y, pixel) {
      _data[y * _width + x] = pixel;
    };

    _this.write = function(out) {

      //---------------------------------
      // GIF Signature

      out.writeString('GIF87a');

      //---------------------------------
      // Screen Descriptor

      out.writeShort(_width);
      out.writeShort(_height);

      out.writeByte(0x80); // 2bit
      out.writeByte(0);
      out.writeByte(0);

      //---------------------------------
      // Global Color Map

      // black
      out.writeByte(0x00);
      out.writeByte(0x00);
      out.writeByte(0x00);

      // white
      out.writeByte(0xff);
      out.writeByte(0xff);
      out.writeByte(0xff);

      //---------------------------------
      // Image Descriptor

      out.writeString(',');
      out.writeShort(0);
      out.writeShort(0);
      out.writeShort(_width);
      out.writeShort(_height);
      out.writeByte(0);

      //---------------------------------
      // Local Color Map

      //---------------------------------
      // Raster Data

      var lzwMinCodeSize = 2;
      var raster = getLZWRaster(lzwMinCodeSize);

      out.writeByte(lzwMinCodeSize);

      var offset = 0;

      while (raster.length - offset > 255) {
        out.writeByte(255);
        out.writeBytes(raster, offset, 255);
        offset += 255;
      }

      out.writeByte(raster.length - offset);
      out.writeBytes(raster, offset, raster.length - offset);
      out.writeByte(0x00);

      //---------------------------------
      // GIF Terminator
      out.writeString(';');
    };

    var bitOutputStream = function(out) {

      var _out = out;
      var _bitLength = 0;
      var _bitBuffer = 0;

      var _this = {};

      _this.write = function(data, length) {

        if ( (data >>> length) != 0) {
          throw 'length over';
        }

        while (_bitLength + length >= 8) {
          _out.writeByte(0xff & ( (data << _bitLength) | _bitBuffer) );
          length -= (8 - _bitLength);
          data >>>= (8 - _bitLength);
          _bitBuffer = 0;
          _bitLength = 0;
        }

        _bitBuffer = (data << _bitLength) | _bitBuffer;
        _bitLength = _bitLength + length;
      };

      _this.flush = function() {
        if (_bitLength > 0) {
          _out.writeByte(_bitBuffer);
        }
      };

      return _this;
    };

    var getLZWRaster = function(lzwMinCodeSize) {

      var clearCode = 1 << lzwMinCodeSize;
      var endCode = (1 << lzwMinCodeSize) + 1;
      var bitLength = lzwMinCodeSize + 1;

      // Setup LZWTable
      var table = lzwTable();

      for (var i = 0; i < clearCode; i += 1) {
        table.add(String.fromCharCode(i) );
      }
      table.add(String.fromCharCode(clearCode) );
      table.add(String.fromCharCode(endCode) );

      var byteOut = byteArrayOutputStream();
      var bitOut = bitOutputStream(byteOut);

      // clear code
      bitOut.write(clearCode, bitLength);

      var dataIndex = 0;

      var s = String.fromCharCode(_data[dataIndex]);
      dataIndex += 1;

      while (dataIndex < _data.length) {

        var c = String.fromCharCode(_data[dataIndex]);
        dataIndex += 1;

        if (table.contains(s + c) ) {

          s = s + c;

        } else {

          bitOut.write(table.indexOf(s), bitLength);

          if (table.size() < 0xfff) {

            if (table.size() == (1 << bitLength) ) {
              bitLength += 1;
            }

            table.add(s + c);
          }

          s = c;
        }
      }

      bitOut.write(table.indexOf(s), bitLength);

      // end code
      bitOut.write(endCode, bitLength);

      bitOut.flush();

      return byteOut.toByteArray();
    };

    var lzwTable = function() {

      var _map = {};
      var _size = 0;

      var _this = {};

      _this.add = function(key) {
        if (_this.contains(key) ) {
          throw 'dup key:' + key;
        }
        _map[key] = _size;
        _size += 1;
      };

      _this.size = function() {
        return _size;
      };

      _this.indexOf = function(key) {
        return _map[key];
      };

      _this.contains = function(key) {
        return typeof _map[key] != 'undefined';
      };

      return _this;
    };

    return _this;
  };

  var createDataURL = function(width, height, getPixel) {
    var gif = gifImage(width, height);
    for (var y = 0; y < height; y += 1) {
      for (var x = 0; x < width; x += 1) {
        gif.setPixel(x, y, getPixel(x, y) );
      }
    }

    var b = byteArrayOutputStream();
    gif.write(b);

    var base64 = base64EncodeOutputStream();
    var bytes = b.toByteArray();
    for (var i = 0; i < bytes.length; i += 1) {
      base64.writeByte(bytes[i]);
    }
    base64.flush();

    return 'data:image/gif;base64,' + base64;
  };

  //---------------------------------------------------------------------
  // returns qrcode function.

  return qrcode;
}();

// multibyte support
!function() {

  qrcode.stringToBytesFuncs['UTF-8'] = function(s) {
    // http://stackoverflow.com/questions/18729405/how-to-convert-utf8-string-to-byte-array
    function toUTF8Array(str) {
      var utf8 = [];
      for (var i=0; i < str.length; i++) {
        var charcode = str.charCodeAt(i);
        if (charcode < 0x80) utf8.push(charcode);
        else if (charcode < 0x800) {
          utf8.push(0xc0 | (charcode >> 6),
              0x80 | (charcode & 0x3f));
        }
        else if (charcode < 0xd800 || charcode >= 0xe000) {
          utf8.push(0xe0 | (charcode >> 12),
              0x80 | ((charcode>>6) & 0x3f),
              0x80 | (charcode & 0x3f));
        }
        // surrogate pair
        else {
          i++;
          // UTF-16 encodes 0x10000-0x10FFFF by
          // subtracting 0x10000 and splitting the
          // 20 bits of 0x0-0xFFFFF into two halves
          charcode = 0x10000 + (((charcode & 0x3ff)<<10)
            | (str.charCodeAt(i) & 0x3ff));
          utf8.push(0xf0 | (charcode >>18),
              0x80 | ((charcode>>12) & 0x3f),
              0x80 | ((charcode>>6) & 0x3f),
              0x80 | (charcode & 0x3f));
        }
      }
      return utf8;
    }
    return toUTF8Array(s);
  };

}();

(function (factory) {
  if (typeof define === 'function' && define.amd) {
      define([], factory);
  } else if (typeof exports === 'object') {
      module.exports = factory();
  }
}(function () {
    return qrcode;
}));

/* jsQR 1.4.0 — Apache License 2.0 — https://github.com/cozmo/jsQR */
/**
 * Minified by jsDelivr using Terser v5.39.0.
 * Original file: /npm/jsqr@1.4.0/dist/jsQR.js
 *
 * Do NOT use SRI with dynamically generated files! More information: https://www.jsdelivr.com/using-sri-with-dynamic-files
 */
!function(o,e){"object"==typeof exports&&"object"==typeof module?module.exports=e():"function"==typeof define&&define.amd?define([],e):"object"==typeof exports?exports.jsQR=e():o.jsQR=e()}("undefined"!=typeof self?self:this,(function(){return function(o){var e={};function r(t){if(e[t])return e[t].exports;var c=e[t]={i:t,l:!1,exports:{}};return o[t].call(c.exports,c,c.exports,r),c.l=!0,c.exports}return r.m=o,r.c=e,r.d=function(o,e,t){r.o(o,e)||Object.defineProperty(o,e,{configurable:!1,enumerable:!0,get:t})},r.n=function(o){var e=o&&o.__esModule?function(){return o.default}:function(){return o};return r.d(e,"a",e),e},r.o=function(o,e){return Object.prototype.hasOwnProperty.call(o,e)},r.p="",r(r.s=3)}([function(o,e,r){"use strict";Object.defineProperty(e,"__esModule",{value:!0});var t=function(){function o(o,e){this.width=e,this.height=o.length/e,this.data=o}return o.createEmpty=function(e,r){return new o(new Uint8ClampedArray(e*r),e)},o.prototype.get=function(o,e){return!(o<0||o>=this.width||e<0||e>=this.height)&&!!this.data[e*this.width+o]},o.prototype.set=function(o,e,r){this.data[e*this.width+o]=r?1:0},o.prototype.setRegion=function(o,e,r,t,c){for(var s=e;s<e+t;s++)for(var a=o;a<o+r;a++)this.set(a,s,!!c)},o}();e.BitMatrix=t},function(o,e,r){"use strict";Object.defineProperty(e,"__esModule",{value:!0});var t=r(2);e.addOrSubtractGF=function(o,e){return o^e};var c=function(){function o(o,e,r){this.primitive=o,this.size=e,this.generatorBase=r,this.expTable=new Array(this.size),this.logTable=new Array(this.size);for(var c=1,s=0;s<this.size;s++)this.expTable[s]=c,(c*=2)>=this.size&&(c=(c^this.primitive)&this.size-1);for(s=0;s<this.size-1;s++)this.logTable[this.expTable[s]]=s;this.zero=new t.default(this,Uint8ClampedArray.from([0])),this.one=new t.default(this,Uint8ClampedArray.from([1]))}return o.prototype.multiply=function(o,e){return 0===o||0===e?0:this.expTable[(this.logTable[o]+this.logTable[e])%(this.size-1)]},o.prototype.inverse=function(o){if(0===o)throw new Error("Can't invert 0");return this.expTable[this.size-this.logTable[o]-1]},o.prototype.buildMonomial=function(o,e){if(o<0)throw new Error("Invalid monomial degree less than 0");if(0===e)return this.zero;var r=new Uint8ClampedArray(o+1);return r[0]=e,new t.default(this,r)},o.prototype.log=function(o){if(0===o)throw new Error("Can't take log(0)");return this.logTable[o]},o.prototype.exp=function(o){return this.expTable[o]},o}();e.default=c},function(o,e,r){"use strict";Object.defineProperty(e,"__esModule",{value:!0});var t=r(1),c=function(){function o(o,e){if(0===e.length)throw new Error("No coefficients.");this.field=o;var r=e.length;if(r>1&&0===e[0]){for(var t=1;t<r&&0===e[t];)t++;if(t===r)this.coefficients=o.zero.coefficients;else{this.coefficients=new Uint8ClampedArray(r-t);for(var c=0;c<this.coefficients.length;c++)this.coefficients[c]=e[t+c]}}else this.coefficients=e}return o.prototype.degree=function(){return this.coefficients.length-1},o.prototype.isZero=function(){return 0===this.coefficients[0]},o.prototype.getCoefficient=function(o){return this.coefficients[this.coefficients.length-1-o]},o.prototype.addOrSubtract=function(e){var r;if(this.isZero())return e;if(e.isZero())return this;var c=this.coefficients,s=e.coefficients;c.length>s.length&&(c=(r=[s,c])[0],s=r[1]);for(var a=new Uint8ClampedArray(s.length),n=s.length-c.length,d=0;d<n;d++)a[d]=s[d];for(d=n;d<s.length;d++)a[d]=t.addOrSubtractGF(c[d-n],s[d]);return new o(this.field,a)},o.prototype.multiply=function(e){if(0===e)return this.field.zero;if(1===e)return this;for(var r=this.coefficients.length,t=new Uint8ClampedArray(r),c=0;c<r;c++)t[c]=this.field.multiply(this.coefficients[c],e);return new o(this.field,t)},o.prototype.multiplyPoly=function(e){if(this.isZero()||e.isZero())return this.field.zero;for(var r=this.coefficients,c=r.length,s=e.coefficients,a=s.length,n=new Uint8ClampedArray(c+a-1),d=0;d<c;d++)for(var l=r[d],i=0;i<a;i++)n[d+i]=t.addOrSubtractGF(n[d+i],this.field.multiply(l,s[i]));return new o(this.field,n)},o.prototype.multiplyByMonomial=function(e,r){if(e<0)throw new Error("Invalid degree less than 0");if(0===r)return this.field.zero;for(var t=this.coefficients.length,c=new Uint8ClampedArray(t+e),s=0;s<t;s++)c[s]=this.field.multiply(this.coefficients[s],r);return new o(this.field,c)},o.prototype.evaluateAt=function(o){var e=0;if(0===o)return this.getCoefficient(0);var r=this.coefficients.length;if(1===o)return this.coefficients.forEach((function(o){e=t.addOrSubtractGF(e,o)})),e;e=this.coefficients[0];for(var c=1;c<r;c++)e=t.addOrSubtractGF(this.field.multiply(o,e),this.coefficients[c]);return e},o}();e.default=c},function(o,e,r){"use strict";Object.defineProperty(e,"__esModule",{value:!0});var t=r(4),c=r(5),s=r(11),a=r(12);function n(o){var e=a.locate(o);if(!e)return null;for(var r=0,t=e;r<t.length;r++){var n=t[r],d=s.extract(o,n),l=c.decode(d.matrix);if(l)return{binaryData:l.bytes,data:l.text,chunks:l.chunks,version:l.version,location:{topRightCorner:d.mappingFunction(n.dimension,0),topLeftCorner:d.mappingFunction(0,0),bottomRightCorner:d.mappingFunction(n.dimension,n.dimension),bottomLeftCorner:d.mappingFunction(0,n.dimension),topRightFinderPattern:n.topRight,topLeftFinderPattern:n.topLeft,bottomLeftFinderPattern:n.bottomLeft,bottomRightAlignmentPattern:n.alignmentPattern}}}return null}var d={inversionAttempts:"attemptBoth"};function l(o,e,r,c){void 0===c&&(c={});var s=d;Object.keys(s||{}).forEach((function(o){s[o]=c[o]||s[o]}));var a="attemptBoth"===s.inversionAttempts||"invertFirst"===s.inversionAttempts,l="onlyInvert"===s.inversionAttempts||"invertFirst"===s.inversionAttempts,i=t.binarize(o,e,r,a),B=i.binarized,k=i.inverted,u=n(l?k:B);return u||"attemptBoth"!==s.inversionAttempts&&"invertFirst"!==s.inversionAttempts||(u=n(l?B:k)),u}l.default=l,e.default=l},function(o,e,r){"use strict";Object.defineProperty(e,"__esModule",{value:!0});var t=r(0);function c(o,e,r){return o<e?e:o>r?r:o}var s=function(){function o(o,e){this.width=o,this.data=new Uint8ClampedArray(o*e)}return o.prototype.get=function(o,e){return this.data[e*this.width+o]},o.prototype.set=function(o,e,r){this.data[e*this.width+o]=r},o}();e.binarize=function(o,e,r,a){if(o.length!==e*r*4)throw new Error("Malformed data passed to binarizer.");for(var n=new s(e,r),d=0;d<e;d++)for(var l=0;l<r;l++){var i=o[4*(l*e+d)+0],B=o[4*(l*e+d)+1],k=o[4*(l*e+d)+2];n.set(d,l,.2126*i+.7152*B+.0722*k)}for(var u=Math.ceil(e/8),C=Math.ceil(r/8),m=new s(u,C),f=0;f<C;f++)for(var w=0;w<u;w++){var P=0,v=1/0,h=0;for(l=0;l<8;l++)for(d=0;d<8;d++){var y=n.get(8*w+d,8*f+l);P+=y,v=Math.min(v,y),h=Math.max(h,y)}var p=P/Math.pow(8,2);if(h-v<=24&&(p=v/2,f>0&&w>0)){var b=(m.get(w,f-1)+2*m.get(w-1,f)+m.get(w-1,f-1))/4;v<b&&(p=b)}m.set(w,f,p)}var g=t.BitMatrix.createEmpty(e,r),x=null;for(a&&(x=t.BitMatrix.createEmpty(e,r)),f=0;f<C;f++)for(w=0;w<u;w++){for(var M=c(w,2,u-3),L=c(f,2,C-3),N=(P=0,-2);N<=2;N++)for(var I=-2;I<=2;I++)P+=m.get(M+N,L+I);var O=P/25;for(N=0;N<8;N++)for(I=0;I<8;I++){d=8*w+N,l=8*f+I;var z=n.get(d,l);g.set(d,l,z<=O),a&&x.set(d,l,!(z<=O))}}return a?{binarized:g,inverted:x}:{binarized:g}}},function(o,e,r){"use strict";Object.defineProperty(e,"__esModule",{value:!0});var t=r(0),c=r(6),s=r(9),a=r(10);function n(o,e){for(var r=o^e,t=0;r;)t++,r&=r-1;return t}function d(o,e){return e<<1|o}var l=[{bits:21522,formatInfo:{errorCorrectionLevel:1,dataMask:0}},{bits:20773,formatInfo:{errorCorrectionLevel:1,dataMask:1}},{bits:24188,formatInfo:{errorCorrectionLevel:1,dataMask:2}},{bits:23371,formatInfo:{errorCorrectionLevel:1,dataMask:3}},{bits:17913,formatInfo:{errorCorrectionLevel:1,dataMask:4}},{bits:16590,formatInfo:{errorCorrectionLevel:1,dataMask:5}},{bits:20375,formatInfo:{errorCorrectionLevel:1,dataMask:6}},{bits:19104,formatInfo:{errorCorrectionLevel:1,dataMask:7}},{bits:30660,formatInfo:{errorCorrectionLevel:0,dataMask:0}},{bits:29427,formatInfo:{errorCorrectionLevel:0,dataMask:1}},{bits:32170,formatInfo:{errorCorrectionLevel:0,dataMask:2}},{bits:30877,formatInfo:{errorCorrectionLevel:0,dataMask:3}},{bits:26159,formatInfo:{errorCorrectionLevel:0,dataMask:4}},{bits:25368,formatInfo:{errorCorrectionLevel:0,dataMask:5}},{bits:27713,formatInfo:{errorCorrectionLevel:0,dataMask:6}},{bits:26998,formatInfo:{errorCorrectionLevel:0,dataMask:7}},{bits:5769,formatInfo:{errorCorrectionLevel:3,dataMask:0}},{bits:5054,formatInfo:{errorCorrectionLevel:3,dataMask:1}},{bits:7399,formatInfo:{errorCorrectionLevel:3,dataMask:2}},{bits:6608,formatInfo:{errorCorrectionLevel:3,dataMask:3}},{bits:1890,formatInfo:{errorCorrectionLevel:3,dataMask:4}},{bits:597,formatInfo:{errorCorrectionLevel:3,dataMask:5}},{bits:3340,formatInfo:{errorCorrectionLevel:3,dataMask:6}},{bits:2107,formatInfo:{errorCorrectionLevel:3,dataMask:7}},{bits:13663,formatInfo:{errorCorrectionLevel:2,dataMask:0}},{bits:12392,formatInfo:{errorCorrectionLevel:2,dataMask:1}},{bits:16177,formatInfo:{errorCorrectionLevel:2,dataMask:2}},{bits:14854,formatInfo:{errorCorrectionLevel:2,dataMask:3}},{bits:9396,formatInfo:{errorCorrectionLevel:2,dataMask:4}},{bits:8579,formatInfo:{errorCorrectionLevel:2,dataMask:5}},{bits:11994,formatInfo:{errorCorrectionLevel:2,dataMask:6}},{bits:11245,formatInfo:{errorCorrectionLevel:2,dataMask:7}}],i=[function(o){return(o.y+o.x)%2==0},function(o){return o.y%2==0},function(o){return o.x%3==0},function(o){return(o.y+o.x)%3==0},function(o){return(Math.floor(o.y/2)+Math.floor(o.x/3))%2==0},function(o){return o.x*o.y%2+o.x*o.y%3==0},function(o){return(o.y*o.x%2+o.y*o.x%3)%2==0},function(o){return((o.y+o.x)%2+o.y*o.x%3)%2==0}];function B(o,e,r){for(var c=i[r.dataMask],s=o.height,a=function(o){var e=17+4*o.versionNumber,r=t.BitMatrix.createEmpty(e,e);r.setRegion(0,0,9,9,!0),r.setRegion(e-8,0,8,9,!0),r.setRegion(0,e-8,9,8,!0);for(var c=0,s=o.alignmentPatternCenters;c<s.length;c++)for(var a=s[c],n=0,d=o.alignmentPatternCenters;n<d.length;n++){var l=d[n];6===a&&6===l||6===a&&l===e-7||a===e-7&&6===l||r.setRegion(a-2,l-2,5,5,!0)}return r.setRegion(6,9,1,e-17,!0),r.setRegion(9,6,e-17,1,!0),o.versionNumber>6&&(r.setRegion(e-11,0,3,6,!0),r.setRegion(0,e-11,6,3,!0)),r}(e),n=[],l=0,B=0,k=!0,u=s-1;u>0;u-=2){6===u&&u--;for(var C=0;C<s;C++)for(var m=k?s-1-C:C,f=0;f<2;f++){var w=u-f;if(!a.get(w,m)){B++;var P=o.get(w,m);c({y:m,x:w})&&(P=!P),l=d(P,l),8===B&&(n.push(l),B=0,l=0)}}k=!k}return n}function k(o){var e=function(o){var e=o.height,r=Math.floor((e-17)/4);if(r<=6)return a.VERSIONS[r-1];for(var t=0,c=5;c>=0;c--)for(var s=e-9;s>=e-11;s--)t=d(o.get(s,c),t);var l=0;for(s=5;s>=0;s--)for(c=e-9;c>=e-11;c--)l=d(o.get(s,c),l);for(var i,B=1/0,k=0,u=a.VERSIONS;k<u.length;k++){var C=u[k];if(C.infoBits===t||C.infoBits===l)return C;var m=n(t,C.infoBits);m<B&&(i=C,B=m),(m=n(l,C.infoBits))<B&&(i=C,B=m)}return B<=3?i:void 0}(o);if(!e)return null;var r=function(o){for(var e=0,r=0;r<=8;r++)6!==r&&(e=d(o.get(r,8),e));for(var t=7;t>=0;t--)6!==t&&(e=d(o.get(8,t),e));var c=o.height,s=0;for(t=c-1;t>=c-7;t--)s=d(o.get(8,t),s);for(r=c-8;r<c;r++)s=d(o.get(r,8),s);for(var a=1/0,i=null,B=0,k=l;B<k.length;B++){var u=k[B],C=u.bits,m=u.formatInfo;if(C===e||C===s)return m;var f=n(e,C);f<a&&(i=m,a=f),e!==s&&(f=n(s,C))<a&&(i=m,a=f)}return a<=3?i:null}(o);if(!r)return null;var t=function(o,e,r){var t=e.errorCorrectionLevels[r],c=[],s=0;if(t.ecBlocks.forEach((function(o){for(var e=0;e<o.numBlocks;e++)c.push({numDataCodewords:o.dataCodewordsPerBlock,codewords:[]}),s+=o.dataCodewordsPerBlock+t.ecCodewordsPerBlock})),o.length<s)return null;o=o.slice(0,s);for(var a=t.ecBlocks[0].dataCodewordsPerBlock,n=0;n<a;n++)for(var d=0,l=c;d<l.length;d++)l[d].codewords.push(o.shift());if(t.ecBlocks.length>1){var i=t.ecBlocks[0].numBlocks,B=t.ecBlocks[1].numBlocks;for(n=0;n<B;n++)c[i+n].codewords.push(o.shift())}for(;o.length>0;)for(var k=0,u=c;k<u.length;k++)u[k].codewords.push(o.shift());return c}(B(o,e,r),e,r.errorCorrectionLevel);if(!t)return null;for(var i=t.reduce((function(o,e){return o+e.numDataCodewords}),0),k=new Uint8ClampedArray(i),u=0,C=0,m=t;C<m.length;C++){var f=m[C],w=s.decode(f.codewords,f.codewords.length-f.numDataCodewords);if(!w)return null;for(var P=0;P<f.numDataCodewords;P++)k[u++]=w[P]}try{return c.decode(k,e.versionNumber)}catch(o){return null}}e.decode=function(o){if(null==o)return null;var e=k(o);if(e)return e;for(var r=0;r<o.width;r++)for(var t=r+1;t<o.height;t++)o.get(r,t)!==o.get(t,r)&&(o.set(r,t,!o.get(r,t)),o.set(t,r,!o.get(t,r)));return k(o)}},function(o,e,r){"use strict";Object.defineProperty(e,"__esModule",{value:!0});var t,c,s=r(7),a=r(8);function n(o,e){for(var r=[],t="",c=[10,12,14][e],s=o.readBits(c);s>=3;){if((l=o.readBits(10))>=1e3)throw new Error("Invalid numeric value above 999");var a=Math.floor(l/100),n=Math.floor(l/10)%10,d=l%10;r.push(48+a,48+n,48+d),t+=a.toString()+n.toString()+d.toString(),s-=3}if(2===s){if((l=o.readBits(7))>=100)throw new Error("Invalid numeric value above 99");a=Math.floor(l/10),n=l%10;r.push(48+a,48+n),t+=a.toString()+n.toString()}else if(1===s){var l;if((l=o.readBits(4))>=10)throw new Error("Invalid numeric value above 9");r.push(48+l),t+=l.toString()}return{bytes:r,text:t}}!function(o){o.Numeric="numeric",o.Alphanumeric="alphanumeric",o.Byte="byte",o.Kanji="kanji",o.ECI="eci"}(t=e.Mode||(e.Mode={})),function(o){o[o.Terminator=0]="Terminator",o[o.Numeric=1]="Numeric",o[o.Alphanumeric=2]="Alphanumeric",o[o.Byte=4]="Byte",o[o.Kanji=8]="Kanji",o[o.ECI=7]="ECI"}(c||(c={}));var d=["0","1","2","3","4","5","6","7","8","9","A","B","C","D","E","F","G","H","I","J","K","L","M","N","O","P","Q","R","S","T","U","V","W","X","Y","Z"," ","$","%","*","+","-",".","/",":"];function l(o,e){for(var r=[],t="",c=[9,11,13][e],s=o.readBits(c);s>=2;){var a=o.readBits(11),n=Math.floor(a/45),l=a%45;r.push(d[n].charCodeAt(0),d[l].charCodeAt(0)),t+=d[n]+d[l],s-=2}if(1===s){n=o.readBits(6);r.push(d[n].charCodeAt(0)),t+=d[n]}return{bytes:r,text:t}}function i(o,e){for(var r=[],t="",c=[8,16,16][e],s=o.readBits(c),a=0;a<s;a++){var n=o.readBits(8);r.push(n)}try{t+=decodeURIComponent(r.map((function(o){return"%"+("0"+o.toString(16)).substr(-2)})).join(""))}catch(o){}return{bytes:r,text:t}}function B(o,e){for(var r=[],t="",c=[8,10,12][e],s=o.readBits(c),n=0;n<s;n++){var d=o.readBits(13),l=Math.floor(d/192)<<8|d%192;l+=l<7936?33088:49472,r.push(l>>8,255&l),t+=String.fromCharCode(a.shiftJISTable[l])}return{bytes:r,text:t}}e.decode=function(o,e){for(var r,a,d,k,u=new s.BitStream(o),C=e<=9?0:e<=26?1:2,m={text:"",bytes:[],chunks:[],version:e};u.available()>=4;){var f=u.readBits(4);if(f===c.Terminator)return m;if(f===c.ECI)0===u.readBits(1)?m.chunks.push({type:t.ECI,assignmentNumber:u.readBits(7)}):0===u.readBits(1)?m.chunks.push({type:t.ECI,assignmentNumber:u.readBits(14)}):0===u.readBits(1)?m.chunks.push({type:t.ECI,assignmentNumber:u.readBits(21)}):m.chunks.push({type:t.ECI,assignmentNumber:-1});else if(f===c.Numeric){var w=n(u,C);m.text+=w.text,(r=m.bytes).push.apply(r,w.bytes),m.chunks.push({type:t.Numeric,text:w.text})}else if(f===c.Alphanumeric){var P=l(u,C);m.text+=P.text,(a=m.bytes).push.apply(a,P.bytes),m.chunks.push({type:t.Alphanumeric,text:P.text})}else if(f===c.Byte){var v=i(u,C);m.text+=v.text,(d=m.bytes).push.apply(d,v.bytes),m.chunks.push({type:t.Byte,bytes:v.bytes,text:v.text})}else if(f===c.Kanji){var h=B(u,C);m.text+=h.text,(k=m.bytes).push.apply(k,h.bytes),m.chunks.push({type:t.Kanji,bytes:h.bytes,text:h.text})}}if(0===u.available()||0===u.readBits(u.available()))return m}},function(o,e,r){"use strict";Object.defineProperty(e,"__esModule",{value:!0});var t=function(){function o(o){this.byteOffset=0,this.bitOffset=0,this.bytes=o}return o.prototype.readBits=function(o){if(o<1||o>32||o>this.available())throw new Error("Cannot read "+o.toString()+" bits");var e=0;if(this.bitOffset>0){var r=8-this.bitOffset,t=o<r?o:r,c=255>>8-t<<(s=r-t);e=(this.bytes[this.byteOffset]&c)>>s,o-=t,this.bitOffset+=t,8===this.bitOffset&&(this.bitOffset=0,this.byteOffset++)}if(o>0){for(;o>=8;)e=e<<8|255&this.bytes[this.byteOffset],this.byteOffset++,o-=8;if(o>0){var s;c=255>>(s=8-o)<<s;e=e<<o|(this.bytes[this.byteOffset]&c)>>s,this.bitOffset+=o}}return e},o.prototype.available=function(){return 8*(this.bytes.length-this.byteOffset)-this.bitOffset},o}();e.BitStream=t},function(o,e,r){"use strict";Object.defineProperty(e,"__esModule",{value:!0}),e.shiftJISTable={32:32,33:33,34:34,35:35,36:36,37:37,38:38,39:39,40:40,41:41,42:42,43:43,44:44,45:45,46:46,47:47,48:48,49:49,50:50,51:51,52:52,53:53,54:54,55:55,56:56,57:57,58:58,59:59,60:60,61:61,62:62,63:63,64:64,65:65,66:66,67:67,68:68,69:69,70:70,71:71,72:72,73:73,74:74,75:75,76:76,77:77,78:78,79:79,80:80,81:81,82:82,83:83,84:84,85:85,86:86,87:87,88:88,89:89,90:90,91:91,92:165,93:93,94:94,95:95,96:96,97:97,98:98,99:99,100:100,101:101,102:102,103:103,104:104,105:105,106:106,107:107,108:108,109:109,110:110,111:111,112:112,113:113,114:114,115:115,116:116,117:117,118:118,119:119,120:120,121:121,122:122,123:123,124:124,125:125,126:8254,33088:12288,33089:12289,33090:12290,33091:65292,33092:65294,33093:12539,33094:65306,33095:65307,33096:65311,33097:65281,33098:12443,33099:12444,33100:180,33101:65344,33102:168,33103:65342,33104:65507,33105:65343,33106:12541,33107:12542,33108:12445,33109:12446,33110:12291,33111:20189,33112:12293,33113:12294,33114:12295,33115:12540,33116:8213,33117:8208,33118:65295,33119:92,33120:12316,33121:8214,33122:65372,33123:8230,33124:8229,33125:8216,33126:8217,33127:8220,33128:8221,33129:65288,33130:65289,33131:12308,33132:12309,33133:65339,33134:65341,33135:65371,33136:65373,33137:12296,33138:12297,33139:12298,33140:12299,33141:12300,33142:12301,33143:12302,33144:12303,33145:12304,33146:12305,33147:65291,33148:8722,33149:177,33150:215,33152:247,33153:65309,33154:8800,33155:65308,33156:65310,33157:8806,33158:8807,33159:8734,33160:8756,33161:9794,33162:9792,33163:176,33164:8242,33165:8243,33166:8451,33167:65509,33168:65284,33169:162,33170:163,33171:65285,33172:65283,33173:65286,33174:65290,33175:65312,33176:167,33177:9734,33178:9733,33179:9675,33180:9679,33181:9678,33182:9671,33183:9670,33184:9633,33185:9632,33186:9651,33187:9650,33188:9661,33189:9660,33190:8251,33191:12306,33192:8594,33193:8592,33194:8593,33195:8595,33196:12307,33208:8712,33209:8715,33210:8838,33211:8839,33212:8834,33213:8835,33214:8746,33215:8745,33224:8743,33225:8744,33226:172,33227:8658,33228:8660,33229:8704,33230:8707,33242:8736,33243:8869,33244:8978,33245:8706,33246:8711,33247:8801,33248:8786,33249:8810,33250:8811,33251:8730,33252:8765,33253:8733,33254:8757,33255:8747,33256:8748,33264:8491,33265:8240,33266:9839,33267:9837,33268:9834,33269:8224,33270:8225,33271:182,33276:9711,33359:65296,33360:65297,33361:65298,33362:65299,33363:65300,33364:65301,33365:65302,33366:65303,33367:65304,33368:65305,33376:65313,33377:65314,33378:65315,33379:65316,33380:65317,33381:65318,33382:65319,33383:65320,33384:65321,33385:65322,33386:65323,33387:65324,33388:65325,33389:65326,33390:65327,33391:65328,33392:65329,33393:65330,33394:65331,33395:65332,33396:65333,33397:65334,33398:65335,33399:65336,33400:65337,33401:65338,33409:65345,33410:65346,33411:65347,33412:65348,33413:65349,33414:65350,33415:65351,33416:65352,33417:65353,33418:65354,33419:65355,33420:65356,33421:65357,33422:65358,33423:65359,33424:65360,33425:65361,33426:65362,33427:65363,33428:65364,33429:65365,33430:65366,33431:65367,33432:65368,33433:65369,33434:65370,33439:12353,33440:12354,33441:12355,33442:12356,33443:12357,33444:12358,33445:12359,33446:12360,33447:12361,33448:12362,33449:12363,33450:12364,33451:12365,33452:12366,33453:12367,33454:12368,33455:12369,33456:12370,33457:12371,33458:12372,33459:12373,33460:12374,33461:12375,33462:12376,33463:12377,33464:12378,33465:12379,33466:12380,33467:12381,33468:12382,33469:12383,33470:12384,33471:12385,33472:12386,33473:12387,33474:12388,33475:12389,33476:12390,33477:12391,33478:12392,33479:12393,33480:12394,33481:12395,33482:12396,33483:12397,33484:12398,33485:12399,33486:12400,33487:12401,33488:12402,33489:12403,33490:12404,33491:12405,33492:12406,33493:12407,33494:12408,33495:12409,33496:12410,33497:12411,33498:12412,33499:12413,33500:12414,33501:12415,33502:12416,33503:12417,33504:12418,33505:12419,33506:12420,33507:12421,33508:12422,33509:12423,33510:12424,33511:12425,33512:12426,33513:12427,33514:12428,33515:12429,33516:12430,33517:12431,33518:12432,33519:12433,33520:12434,33521:12435,33600:12449,33601:12450,33602:12451,33603:12452,33604:12453,33605:12454,33606:12455,33607:12456,33608:12457,33609:12458,33610:12459,33611:12460,33612:12461,33613:12462,33614:12463,33615:12464,33616:12465,33617:12466,33618:12467,33619:12468,33620:12469,33621:12470,33622:12471,33623:12472,33624:12473,33625:12474,33626:12475,33627:12476,33628:12477,33629:12478,33630:12479,33631:12480,33632:12481,33633:12482,33634:12483,33635:12484,33636:12485,33637:12486,33638:12487,33639:12488,33640:12489,33641:12490,33642:12491,33643:12492,33644:12493,33645:12494,33646:12495,33647:12496,33648:12497,33649:12498,33650:12499,33651:12500,33652:12501,33653:12502,33654:12503,33655:12504,33656:12505,33657:12506,33658:12507,33659:12508,33660:12509,33661:12510,33662:12511,33664:12512,33665:12513,33666:12514,33667:12515,33668:12516,33669:12517,33670:12518,33671:12519,33672:12520,33673:12521,33674:12522,33675:12523,33676:12524,33677:12525,33678:12526,33679:12527,33680:12528,33681:12529,33682:12530,33683:12531,33684:12532,33685:12533,33686:12534,33695:913,33696:914,33697:915,33698:916,33699:917,33700:918,33701:919,33702:920,33703:921,33704:922,33705:923,33706:924,33707:925,33708:926,33709:927,33710:928,33711:929,33712:931,33713:932,33714:933,33715:934,33716:935,33717:936,33718:937,33727:945,33728:946,33729:947,33730:948,33731:949,33732:950,33733:951,33734:952,33735:953,33736:954,33737:955,33738:956,33739:957,33740:958,33741:959,33742:960,33743:961,33744:963,33745:964,33746:965,33747:966,33748:967,33749:968,33750:969,33856:1040,33857:1041,33858:1042,33859:1043,33860:1044,33861:1045,33862:1025,33863:1046,33864:1047,33865:1048,33866:1049,33867:1050,33868:1051,33869:1052,33870:1053,33871:1054,33872:1055,33873:1056,33874:1057,33875:1058,33876:1059,33877:1060,33878:1061,33879:1062,33880:1063,33881:1064,33882:1065,33883:1066,33884:1067,33885:1068,33886:1069,33887:1070,33888:1071,33904:1072,33905:1073,33906:1074,33907:1075,33908:1076,33909:1077,33910:1105,33911:1078,33912:1079,33913:1080,33914:1081,33915:1082,33916:1083,33917:1084,33918:1085,33920:1086,33921:1087,33922:1088,33923:1089,33924:1090,33925:1091,33926:1092,33927:1093,33928:1094,33929:1095,33930:1096,33931:1097,33932:1098,33933:1099,33934:1100,33935:1101,33936:1102,33937:1103,33951:9472,33952:9474,33953:9484,33954:9488,33955:9496,33956:9492,33957:9500,33958:9516,33959:9508,33960:9524,33961:9532,33962:9473,33963:9475,33964:9487,33965:9491,33966:9499,33967:9495,33968:9507,33969:9523,33970:9515,33971:9531,33972:9547,33973:9504,33974:9519,33975:9512,33976:9527,33977:9535,33978:9501,33979:9520,33980:9509,33981:9528,33982:9538,34975:20124,34976:21782,34977:23043,34978:38463,34979:21696,34980:24859,34981:25384,34982:23030,34983:36898,34984:33909,34985:33564,34986:31312,34987:24746,34988:25569,34989:28197,34990:26093,34991:33894,34992:33446,34993:39925,34994:26771,34995:22311,34996:26017,34997:25201,34998:23451,34999:22992,35e3:34427,35001:39156,35002:32098,35003:32190,35004:39822,35005:25110,35006:31903,35007:34999,35008:23433,35009:24245,35010:25353,35011:26263,35012:26696,35013:38343,35014:38797,35015:26447,35016:20197,35017:20234,35018:20301,35019:20381,35020:20553,35021:22258,35022:22839,35023:22996,35024:23041,35025:23561,35026:24799,35027:24847,35028:24944,35029:26131,35030:26885,35031:28858,35032:30031,35033:30064,35034:31227,35035:32173,35036:32239,35037:32963,35038:33806,35039:34915,35040:35586,35041:36949,35042:36986,35043:21307,35044:20117,35045:20133,35046:22495,35047:32946,35048:37057,35049:30959,35050:19968,35051:22769,35052:28322,35053:36920,35054:31282,35055:33576,35056:33419,35057:39983,35058:20801,35059:21360,35060:21693,35061:21729,35062:22240,35063:23035,35064:24341,35065:39154,35066:28139,35067:32996,35068:34093,35136:38498,35137:38512,35138:38560,35139:38907,35140:21515,35141:21491,35142:23431,35143:28879,35144:32701,35145:36802,35146:38632,35147:21359,35148:40284,35149:31418,35150:19985,35151:30867,35152:33276,35153:28198,35154:22040,35155:21764,35156:27421,35157:34074,35158:39995,35159:23013,35160:21417,35161:28006,35162:29916,35163:38287,35164:22082,35165:20113,35166:36939,35167:38642,35168:33615,35169:39180,35170:21473,35171:21942,35172:23344,35173:24433,35174:26144,35175:26355,35176:26628,35177:27704,35178:27891,35179:27945,35180:29787,35181:30408,35182:31310,35183:38964,35184:33521,35185:34907,35186:35424,35187:37613,35188:28082,35189:30123,35190:30410,35191:39365,35192:24742,35193:35585,35194:36234,35195:38322,35196:27022,35197:21421,35198:20870,35200:22290,35201:22576,35202:22852,35203:23476,35204:24310,35205:24616,35206:25513,35207:25588,35208:27839,35209:28436,35210:28814,35211:28948,35212:29017,35213:29141,35214:29503,35215:32257,35216:33398,35217:33489,35218:34199,35219:36960,35220:37467,35221:40219,35222:22633,35223:26044,35224:27738,35225:29989,35226:20985,35227:22830,35228:22885,35229:24448,35230:24540,35231:25276,35232:26106,35233:27178,35234:27431,35235:27572,35236:29579,35237:32705,35238:35158,35239:40236,35240:40206,35241:40644,35242:23713,35243:27798,35244:33659,35245:20740,35246:23627,35247:25014,35248:33222,35249:26742,35250:29281,35251:20057,35252:20474,35253:21368,35254:24681,35255:28201,35256:31311,35257:38899,35258:19979,35259:21270,35260:20206,35261:20309,35262:20285,35263:20385,35264:20339,35265:21152,35266:21487,35267:22025,35268:22799,35269:23233,35270:23478,35271:23521,35272:31185,35273:26247,35274:26524,35275:26550,35276:27468,35277:27827,35278:28779,35279:29634,35280:31117,35281:31166,35282:31292,35283:31623,35284:33457,35285:33499,35286:33540,35287:33655,35288:33775,35289:33747,35290:34662,35291:35506,35292:22057,35293:36008,35294:36838,35295:36942,35296:38686,35297:34442,35298:20420,35299:23784,35300:25105,35301:29273,35302:30011,35303:33253,35304:33469,35305:34558,35306:36032,35307:38597,35308:39187,35309:39381,35310:20171,35311:20250,35312:35299,35313:22238,35314:22602,35315:22730,35316:24315,35317:24555,35318:24618,35319:24724,35320:24674,35321:25040,35322:25106,35323:25296,35324:25913,35392:39745,35393:26214,35394:26800,35395:28023,35396:28784,35397:30028,35398:30342,35399:32117,35400:33445,35401:34809,35402:38283,35403:38542,35404:35997,35405:20977,35406:21182,35407:22806,35408:21683,35409:23475,35410:23830,35411:24936,35412:27010,35413:28079,35414:30861,35415:33995,35416:34903,35417:35442,35418:37799,35419:39608,35420:28012,35421:39336,35422:34521,35423:22435,35424:26623,35425:34510,35426:37390,35427:21123,35428:22151,35429:21508,35430:24275,35431:25313,35432:25785,35433:26684,35434:26680,35435:27579,35436:29554,35437:30906,35438:31339,35439:35226,35440:35282,35441:36203,35442:36611,35443:37101,35444:38307,35445:38548,35446:38761,35447:23398,35448:23731,35449:27005,35450:38989,35451:38990,35452:25499,35453:31520,35454:27179,35456:27263,35457:26806,35458:39949,35459:28511,35460:21106,35461:21917,35462:24688,35463:25324,35464:27963,35465:28167,35466:28369,35467:33883,35468:35088,35469:36676,35470:19988,35471:39993,35472:21494,35473:26907,35474:27194,35475:38788,35476:26666,35477:20828,35478:31427,35479:33970,35480:37340,35481:37772,35482:22107,35483:40232,35484:26658,35485:33541,35486:33841,35487:31909,35488:21e3,35489:33477,35490:29926,35491:20094,35492:20355,35493:20896,35494:23506,35495:21002,35496:21208,35497:21223,35498:24059,35499:21914,35500:22570,35501:23014,35502:23436,35503:23448,35504:23515,35505:24178,35506:24185,35507:24739,35508:24863,35509:24931,35510:25022,35511:25563,35512:25954,35513:26577,35514:26707,35515:26874,35516:27454,35517:27475,35518:27735,35519:28450,35520:28567,35521:28485,35522:29872,35523:29976,35524:30435,35525:30475,35526:31487,35527:31649,35528:31777,35529:32233,35530:32566,35531:32752,35532:32925,35533:33382,35534:33694,35535:35251,35536:35532,35537:36011,35538:36996,35539:37969,35540:38291,35541:38289,35542:38306,35543:38501,35544:38867,35545:39208,35546:33304,35547:20024,35548:21547,35549:23736,35550:24012,35551:29609,35552:30284,35553:30524,35554:23721,35555:32747,35556:36107,35557:38593,35558:38929,35559:38996,35560:39e3,35561:20225,35562:20238,35563:21361,35564:21916,35565:22120,35566:22522,35567:22855,35568:23305,35569:23492,35570:23696,35571:24076,35572:24190,35573:24524,35574:25582,35575:26426,35576:26071,35577:26082,35578:26399,35579:26827,35580:26820,35648:27231,35649:24112,35650:27589,35651:27671,35652:27773,35653:30079,35654:31048,35655:23395,35656:31232,35657:32e3,35658:24509,35659:35215,35660:35352,35661:36020,35662:36215,35663:36556,35664:36637,35665:39138,35666:39438,35667:39740,35668:20096,35669:20605,35670:20736,35671:22931,35672:23452,35673:25135,35674:25216,35675:25836,35676:27450,35677:29344,35678:30097,35679:31047,35680:32681,35681:34811,35682:35516,35683:35696,35684:25516,35685:33738,35686:38816,35687:21513,35688:21507,35689:21931,35690:26708,35691:27224,35692:35440,35693:30759,35694:26485,35695:40653,35696:21364,35697:23458,35698:33050,35699:34384,35700:36870,35701:19992,35702:20037,35703:20167,35704:20241,35705:21450,35706:21560,35707:23470,35708:24339,35709:24613,35710:25937,35712:26429,35713:27714,35714:27762,35715:27875,35716:28792,35717:29699,35718:31350,35719:31406,35720:31496,35721:32026,35722:31998,35723:32102,35724:26087,35725:29275,35726:21435,35727:23621,35728:24040,35729:25298,35730:25312,35731:25369,35732:28192,35733:34394,35734:35377,35735:36317,35736:37624,35737:28417,35738:31142,35739:39770,35740:20136,35741:20139,35742:20140,35743:20379,35744:20384,35745:20689,35746:20807,35747:31478,35748:20849,35749:20982,35750:21332,35751:21281,35752:21375,35753:21483,35754:21932,35755:22659,35756:23777,35757:24375,35758:24394,35759:24623,35760:24656,35761:24685,35762:25375,35763:25945,35764:27211,35765:27841,35766:29378,35767:29421,35768:30703,35769:33016,35770:33029,35771:33288,35772:34126,35773:37111,35774:37857,35775:38911,35776:39255,35777:39514,35778:20208,35779:20957,35780:23597,35781:26241,35782:26989,35783:23616,35784:26354,35785:26997,35786:29577,35787:26704,35788:31873,35789:20677,35790:21220,35791:22343,35792:24062,35793:37670,35794:26020,35795:27427,35796:27453,35797:29748,35798:31105,35799:31165,35800:31563,35801:32202,35802:33465,35803:33740,35804:34943,35805:35167,35806:35641,35807:36817,35808:37329,35809:21535,35810:37504,35811:20061,35812:20534,35813:21477,35814:21306,35815:29399,35816:29590,35817:30697,35818:33510,35819:36527,35820:39366,35821:39368,35822:39378,35823:20855,35824:24858,35825:34398,35826:21936,35827:31354,35828:20598,35829:23507,35830:36935,35831:38533,35832:20018,35833:27355,35834:37351,35835:23633,35836:23624,35904:25496,35905:31391,35906:27795,35907:38772,35908:36705,35909:31402,35910:29066,35911:38536,35912:31874,35913:26647,35914:32368,35915:26705,35916:37740,35917:21234,35918:21531,35919:34219,35920:35347,35921:32676,35922:36557,35923:37089,35924:21350,35925:34952,35926:31041,35927:20418,35928:20670,35929:21009,35930:20804,35931:21843,35932:22317,35933:29674,35934:22411,35935:22865,35936:24418,35937:24452,35938:24693,35939:24950,35940:24935,35941:25001,35942:25522,35943:25658,35944:25964,35945:26223,35946:26690,35947:28179,35948:30054,35949:31293,35950:31995,35951:32076,35952:32153,35953:32331,35954:32619,35955:33550,35956:33610,35957:34509,35958:35336,35959:35427,35960:35686,35961:36605,35962:38938,35963:40335,35964:33464,35965:36814,35966:39912,35968:21127,35969:25119,35970:25731,35971:28608,35972:38553,35973:26689,35974:20625,35975:27424,35976:27770,35977:28500,35978:31348,35979:32080,35980:34880,35981:35363,35982:26376,35983:20214,35984:20537,35985:20518,35986:20581,35987:20860,35988:21048,35989:21091,35990:21927,35991:22287,35992:22533,35993:23244,35994:24314,35995:25010,35996:25080,35997:25331,35998:25458,35999:26908,36e3:27177,36001:29309,36002:29356,36003:29486,36004:30740,36005:30831,36006:32121,36007:30476,36008:32937,36009:35211,36010:35609,36011:36066,36012:36562,36013:36963,36014:37749,36015:38522,36016:38997,36017:39443,36018:40568,36019:20803,36020:21407,36021:21427,36022:24187,36023:24358,36024:28187,36025:28304,36026:29572,36027:29694,36028:32067,36029:33335,36030:35328,36031:35578,36032:38480,36033:20046,36034:20491,36035:21476,36036:21628,36037:22266,36038:22993,36039:23396,36040:24049,36041:24235,36042:24359,36043:25144,36044:25925,36045:26543,36046:28246,36047:29392,36048:31946,36049:34996,36050:32929,36051:32993,36052:33776,36053:34382,36054:35463,36055:36328,36056:37431,36057:38599,36058:39015,36059:40723,36060:20116,36061:20114,36062:20237,36063:21320,36064:21577,36065:21566,36066:23087,36067:24460,36068:24481,36069:24735,36070:26791,36071:27278,36072:29786,36073:30849,36074:35486,36075:35492,36076:35703,36077:37264,36078:20062,36079:39881,36080:20132,36081:20348,36082:20399,36083:20505,36084:20502,36085:20809,36086:20844,36087:21151,36088:21177,36089:21246,36090:21402,36091:21475,36092:21521,36160:21518,36161:21897,36162:22353,36163:22434,36164:22909,36165:23380,36166:23389,36167:23439,36168:24037,36169:24039,36170:24055,36171:24184,36172:24195,36173:24218,36174:24247,36175:24344,36176:24658,36177:24908,36178:25239,36179:25304,36180:25511,36181:25915,36182:26114,36183:26179,36184:26356,36185:26477,36186:26657,36187:26775,36188:27083,36189:27743,36190:27946,36191:28009,36192:28207,36193:28317,36194:30002,36195:30343,36196:30828,36197:31295,36198:31968,36199:32005,36200:32024,36201:32094,36202:32177,36203:32789,36204:32771,36205:32943,36206:32945,36207:33108,36208:33167,36209:33322,36210:33618,36211:34892,36212:34913,36213:35611,36214:36002,36215:36092,36216:37066,36217:37237,36218:37489,36219:30783,36220:37628,36221:38308,36222:38477,36224:38917,36225:39321,36226:39640,36227:40251,36228:21083,36229:21163,36230:21495,36231:21512,36232:22741,36233:25335,36234:28640,36235:35946,36236:36703,36237:40633,36238:20811,36239:21051,36240:21578,36241:22269,36242:31296,36243:37239,36244:40288,36245:40658,36246:29508,36247:28425,36248:33136,36249:29969,36250:24573,36251:24794,36252:39592,36253:29403,36254:36796,36255:27492,36256:38915,36257:20170,36258:22256,36259:22372,36260:22718,36261:23130,36262:24680,36263:25031,36264:26127,36265:26118,36266:26681,36267:26801,36268:28151,36269:30165,36270:32058,36271:33390,36272:39746,36273:20123,36274:20304,36275:21449,36276:21766,36277:23919,36278:24038,36279:24046,36280:26619,36281:27801,36282:29811,36283:30722,36284:35408,36285:37782,36286:35039,36287:22352,36288:24231,36289:25387,36290:20661,36291:20652,36292:20877,36293:26368,36294:21705,36295:22622,36296:22971,36297:23472,36298:24425,36299:25165,36300:25505,36301:26685,36302:27507,36303:28168,36304:28797,36305:37319,36306:29312,36307:30741,36308:30758,36309:31085,36310:25998,36311:32048,36312:33756,36313:35009,36314:36617,36315:38555,36316:21092,36317:22312,36318:26448,36319:32618,36320:36001,36321:20916,36322:22338,36323:38442,36324:22586,36325:27018,36326:32948,36327:21682,36328:23822,36329:22524,36330:30869,36331:40442,36332:20316,36333:21066,36334:21643,36335:25662,36336:26152,36337:26388,36338:26613,36339:31364,36340:31574,36341:32034,36342:37679,36343:26716,36344:39853,36345:31545,36346:21273,36347:20874,36348:21047,36416:23519,36417:25334,36418:25774,36419:25830,36420:26413,36421:27578,36422:34217,36423:38609,36424:30352,36425:39894,36426:25420,36427:37638,36428:39851,36429:30399,36430:26194,36431:19977,36432:20632,36433:21442,36434:23665,36435:24808,36436:25746,36437:25955,36438:26719,36439:29158,36440:29642,36441:29987,36442:31639,36443:32386,36444:34453,36445:35715,36446:36059,36447:37240,36448:39184,36449:26028,36450:26283,36451:27531,36452:20181,36453:20180,36454:20282,36455:20351,36456:21050,36457:21496,36458:21490,36459:21987,36460:22235,36461:22763,36462:22987,36463:22985,36464:23039,36465:23376,36466:23629,36467:24066,36468:24107,36469:24535,36470:24605,36471:25351,36472:25903,36473:23388,36474:26031,36475:26045,36476:26088,36477:26525,36478:27490,36480:27515,36481:27663,36482:29509,36483:31049,36484:31169,36485:31992,36486:32025,36487:32043,36488:32930,36489:33026,36490:33267,36491:35222,36492:35422,36493:35433,36494:35430,36495:35468,36496:35566,36497:36039,36498:36060,36499:38604,36500:39164,36501:27503,36502:20107,36503:20284,36504:20365,36505:20816,36506:23383,36507:23546,36508:24904,36509:25345,36510:26178,36511:27425,36512:28363,36513:27835,36514:29246,36515:29885,36516:30164,36517:30913,36518:31034,36519:32780,36520:32819,36521:33258,36522:33940,36523:36766,36524:27728,36525:40575,36526:24335,36527:35672,36528:40235,36529:31482,36530:36600,36531:23437,36532:38635,36533:19971,36534:21489,36535:22519,36536:22833,36537:23241,36538:23460,36539:24713,36540:28287,36541:28422,36542:30142,36543:36074,36544:23455,36545:34048,36546:31712,36547:20594,36548:26612,36549:33437,36550:23649,36551:34122,36552:32286,36553:33294,36554:20889,36555:23556,36556:25448,36557:36198,36558:26012,36559:29038,36560:31038,36561:32023,36562:32773,36563:35613,36564:36554,36565:36974,36566:34503,36567:37034,36568:20511,36569:21242,36570:23610,36571:26451,36572:28796,36573:29237,36574:37196,36575:37320,36576:37675,36577:33509,36578:23490,36579:24369,36580:24825,36581:20027,36582:21462,36583:23432,36584:25163,36585:26417,36586:27530,36587:29417,36588:29664,36589:31278,36590:33131,36591:36259,36592:37202,36593:39318,36594:20754,36595:21463,36596:21610,36597:23551,36598:25480,36599:27193,36600:32172,36601:38656,36602:22234,36603:21454,36604:21608,36672:23447,36673:23601,36674:24030,36675:20462,36676:24833,36677:25342,36678:27954,36679:31168,36680:31179,36681:32066,36682:32333,36683:32722,36684:33261,36685:33311,36686:33936,36687:34886,36688:35186,36689:35728,36690:36468,36691:36655,36692:36913,36693:37195,36694:37228,36695:38598,36696:37276,36697:20160,36698:20303,36699:20805,36700:21313,36701:24467,36702:25102,36703:26580,36704:27713,36705:28171,36706:29539,36707:32294,36708:37325,36709:37507,36710:21460,36711:22809,36712:23487,36713:28113,36714:31069,36715:32302,36716:31899,36717:22654,36718:29087,36719:20986,36720:34899,36721:36848,36722:20426,36723:23803,36724:26149,36725:30636,36726:31459,36727:33308,36728:39423,36729:20934,36730:24490,36731:26092,36732:26991,36733:27529,36734:28147,36736:28310,36737:28516,36738:30462,36739:32020,36740:24033,36741:36981,36742:37255,36743:38918,36744:20966,36745:21021,36746:25152,36747:26257,36748:26329,36749:28186,36750:24246,36751:32210,36752:32626,36753:26360,36754:34223,36755:34295,36756:35576,36757:21161,36758:21465,36759:22899,36760:24207,36761:24464,36762:24661,36763:37604,36764:38500,36765:20663,36766:20767,36767:21213,36768:21280,36769:21319,36770:21484,36771:21736,36772:21830,36773:21809,36774:22039,36775:22888,36776:22974,36777:23100,36778:23477,36779:23558,36780:23567,36781:23569,36782:23578,36783:24196,36784:24202,36785:24288,36786:24432,36787:25215,36788:25220,36789:25307,36790:25484,36791:25463,36792:26119,36793:26124,36794:26157,36795:26230,36796:26494,36797:26786,36798:27167,36799:27189,36800:27836,36801:28040,36802:28169,36803:28248,36804:28988,36805:28966,36806:29031,36807:30151,36808:30465,36809:30813,36810:30977,36811:31077,36812:31216,36813:31456,36814:31505,36815:31911,36816:32057,36817:32918,36818:33750,36819:33931,36820:34121,36821:34909,36822:35059,36823:35359,36824:35388,36825:35412,36826:35443,36827:35937,36828:36062,36829:37284,36830:37478,36831:37758,36832:37912,36833:38556,36834:38808,36835:19978,36836:19976,36837:19998,36838:20055,36839:20887,36840:21104,36841:22478,36842:22580,36843:22732,36844:23330,36845:24120,36846:24773,36847:25854,36848:26465,36849:26454,36850:27972,36851:29366,36852:30067,36853:31331,36854:33976,36855:35698,36856:37304,36857:37664,36858:22065,36859:22516,36860:39166,36928:25325,36929:26893,36930:27542,36931:29165,36932:32340,36933:32887,36934:33394,36935:35302,36936:39135,36937:34645,36938:36785,36939:23611,36940:20280,36941:20449,36942:20405,36943:21767,36944:23072,36945:23517,36946:23529,36947:24515,36948:24910,36949:25391,36950:26032,36951:26187,36952:26862,36953:27035,36954:28024,36955:28145,36956:30003,36957:30137,36958:30495,36959:31070,36960:31206,36961:32051,36962:33251,36963:33455,36964:34218,36965:35242,36966:35386,36967:36523,36968:36763,36969:36914,36970:37341,36971:38663,36972:20154,36973:20161,36974:20995,36975:22645,36976:22764,36977:23563,36978:29978,36979:23613,36980:33102,36981:35338,36982:36805,36983:38499,36984:38765,36985:31525,36986:35535,36987:38920,36988:37218,36989:22259,36990:21416,36992:36887,36993:21561,36994:22402,36995:24101,36996:25512,36997:27700,36998:28810,36999:30561,37e3:31883,37001:32736,37002:34928,37003:36930,37004:37204,37005:37648,37006:37656,37007:38543,37008:29790,37009:39620,37010:23815,37011:23913,37012:25968,37013:26530,37014:36264,37015:38619,37016:25454,37017:26441,37018:26905,37019:33733,37020:38935,37021:38592,37022:35070,37023:28548,37024:25722,37025:23544,37026:19990,37027:28716,37028:30045,37029:26159,37030:20932,37031:21046,37032:21218,37033:22995,37034:24449,37035:24615,37036:25104,37037:25919,37038:25972,37039:26143,37040:26228,37041:26866,37042:26646,37043:27491,37044:28165,37045:29298,37046:29983,37047:30427,37048:31934,37049:32854,37050:22768,37051:35069,37052:35199,37053:35488,37054:35475,37055:35531,37056:36893,37057:37266,37058:38738,37059:38745,37060:25993,37061:31246,37062:33030,37063:38587,37064:24109,37065:24796,37066:25114,37067:26021,37068:26132,37069:26512,37070:30707,37071:31309,37072:31821,37073:32318,37074:33034,37075:36012,37076:36196,37077:36321,37078:36447,37079:30889,37080:20999,37081:25305,37082:25509,37083:25666,37084:25240,37085:35373,37086:31363,37087:31680,37088:35500,37089:38634,37090:32118,37091:33292,37092:34633,37093:20185,37094:20808,37095:21315,37096:21344,37097:23459,37098:23554,37099:23574,37100:24029,37101:25126,37102:25159,37103:25776,37104:26643,37105:26676,37106:27849,37107:27973,37108:27927,37109:26579,37110:28508,37111:29006,37112:29053,37113:26059,37114:31359,37115:31661,37116:32218,37184:32330,37185:32680,37186:33146,37187:33307,37188:33337,37189:34214,37190:35438,37191:36046,37192:36341,37193:36984,37194:36983,37195:37549,37196:37521,37197:38275,37198:39854,37199:21069,37200:21892,37201:28472,37202:28982,37203:20840,37204:31109,37205:32341,37206:33203,37207:31950,37208:22092,37209:22609,37210:23720,37211:25514,37212:26366,37213:26365,37214:26970,37215:29401,37216:30095,37217:30094,37218:30990,37219:31062,37220:31199,37221:31895,37222:32032,37223:32068,37224:34311,37225:35380,37226:38459,37227:36961,37228:40736,37229:20711,37230:21109,37231:21452,37232:21474,37233:20489,37234:21930,37235:22766,37236:22863,37237:29245,37238:23435,37239:23652,37240:21277,37241:24803,37242:24819,37243:25436,37244:25475,37245:25407,37246:25531,37248:25805,37249:26089,37250:26361,37251:24035,37252:27085,37253:27133,37254:28437,37255:29157,37256:20105,37257:30185,37258:30456,37259:31379,37260:31967,37261:32207,37262:32156,37263:32865,37264:33609,37265:33624,37266:33900,37267:33980,37268:34299,37269:35013,37270:36208,37271:36865,37272:36973,37273:37783,37274:38684,37275:39442,37276:20687,37277:22679,37278:24974,37279:33235,37280:34101,37281:36104,37282:36896,37283:20419,37284:20596,37285:21063,37286:21363,37287:24687,37288:25417,37289:26463,37290:28204,37291:36275,37292:36895,37293:20439,37294:23646,37295:36042,37296:26063,37297:32154,37298:21330,37299:34966,37300:20854,37301:25539,37302:23384,37303:23403,37304:23562,37305:25613,37306:26449,37307:36956,37308:20182,37309:22810,37310:22826,37311:27760,37312:35409,37313:21822,37314:22549,37315:22949,37316:24816,37317:25171,37318:26561,37319:33333,37320:26965,37321:38464,37322:39364,37323:39464,37324:20307,37325:22534,37326:23550,37327:32784,37328:23729,37329:24111,37330:24453,37331:24608,37332:24907,37333:25140,37334:26367,37335:27888,37336:28382,37337:32974,37338:33151,37339:33492,37340:34955,37341:36024,37342:36864,37343:36910,37344:38538,37345:40667,37346:39899,37347:20195,37348:21488,37349:22823,37350:31532,37351:37261,37352:38988,37353:40441,37354:28381,37355:28711,37356:21331,37357:21828,37358:23429,37359:25176,37360:25246,37361:25299,37362:27810,37363:28655,37364:29730,37365:35351,37366:37944,37367:28609,37368:35582,37369:33592,37370:20967,37371:34552,37372:21482,37440:21481,37441:20294,37442:36948,37443:36784,37444:22890,37445:33073,37446:24061,37447:31466,37448:36799,37449:26842,37450:35895,37451:29432,37452:40008,37453:27197,37454:35504,37455:20025,37456:21336,37457:22022,37458:22374,37459:25285,37460:25506,37461:26086,37462:27470,37463:28129,37464:28251,37465:28845,37466:30701,37467:31471,37468:31658,37469:32187,37470:32829,37471:32966,37472:34507,37473:35477,37474:37723,37475:22243,37476:22727,37477:24382,37478:26029,37479:26262,37480:27264,37481:27573,37482:30007,37483:35527,37484:20516,37485:30693,37486:22320,37487:24347,37488:24677,37489:26234,37490:27744,37491:30196,37492:31258,37493:32622,37494:33268,37495:34584,37496:36933,37497:39347,37498:31689,37499:30044,37500:31481,37501:31569,37502:33988,37504:36880,37505:31209,37506:31378,37507:33590,37508:23265,37509:30528,37510:20013,37511:20210,37512:23449,37513:24544,37514:25277,37515:26172,37516:26609,37517:27880,37518:34411,37519:34935,37520:35387,37521:37198,37522:37619,37523:39376,37524:27159,37525:28710,37526:29482,37527:33511,37528:33879,37529:36015,37530:19969,37531:20806,37532:20939,37533:21899,37534:23541,37535:24086,37536:24115,37537:24193,37538:24340,37539:24373,37540:24427,37541:24500,37542:25074,37543:25361,37544:26274,37545:26397,37546:28526,37547:29266,37548:30010,37549:30522,37550:32884,37551:33081,37552:33144,37553:34678,37554:35519,37555:35548,37556:36229,37557:36339,37558:37530,37559:38263,37560:38914,37561:40165,37562:21189,37563:25431,37564:30452,37565:26389,37566:27784,37567:29645,37568:36035,37569:37806,37570:38515,37571:27941,37572:22684,37573:26894,37574:27084,37575:36861,37576:37786,37577:30171,37578:36890,37579:22618,37580:26626,37581:25524,37582:27131,37583:20291,37584:28460,37585:26584,37586:36795,37587:34086,37588:32180,37589:37716,37590:26943,37591:28528,37592:22378,37593:22775,37594:23340,37595:32044,37596:29226,37597:21514,37598:37347,37599:40372,37600:20141,37601:20302,37602:20572,37603:20597,37604:21059,37605:35998,37606:21576,37607:22564,37608:23450,37609:24093,37610:24213,37611:24237,37612:24311,37613:24351,37614:24716,37615:25269,37616:25402,37617:25552,37618:26799,37619:27712,37620:30855,37621:31118,37622:31243,37623:32224,37624:33351,37625:35330,37626:35558,37627:36420,37628:36883,37696:37048,37697:37165,37698:37336,37699:40718,37700:27877,37701:25688,37702:25826,37703:25973,37704:28404,37705:30340,37706:31515,37707:36969,37708:37841,37709:28346,37710:21746,37711:24505,37712:25764,37713:36685,37714:36845,37715:37444,37716:20856,37717:22635,37718:22825,37719:23637,37720:24215,37721:28155,37722:32399,37723:29980,37724:36028,37725:36578,37726:39003,37727:28857,37728:20253,37729:27583,37730:28593,37731:3e4,37732:38651,37733:20814,37734:21520,37735:22581,37736:22615,37737:22956,37738:23648,37739:24466,37740:26007,37741:26460,37742:28193,37743:30331,37744:33759,37745:36077,37746:36884,37747:37117,37748:37709,37749:30757,37750:30778,37751:21162,37752:24230,37753:22303,37754:22900,37755:24594,37756:20498,37757:20826,37758:20908,37760:20941,37761:20992,37762:21776,37763:22612,37764:22616,37765:22871,37766:23445,37767:23798,37768:23947,37769:24764,37770:25237,37771:25645,37772:26481,37773:26691,37774:26812,37775:26847,37776:30423,37777:28120,37778:28271,37779:28059,37780:28783,37781:29128,37782:24403,37783:30168,37784:31095,37785:31561,37786:31572,37787:31570,37788:31958,37789:32113,37790:21040,37791:33891,37792:34153,37793:34276,37794:35342,37795:35588,37796:35910,37797:36367,37798:36867,37799:36879,37800:37913,37801:38518,37802:38957,37803:39472,37804:38360,37805:20685,37806:21205,37807:21516,37808:22530,37809:23566,37810:24999,37811:25758,37812:27934,37813:30643,37814:31461,37815:33012,37816:33796,37817:36947,37818:37509,37819:23776,37820:40199,37821:21311,37822:24471,37823:24499,37824:28060,37825:29305,37826:30563,37827:31167,37828:31716,37829:27602,37830:29420,37831:35501,37832:26627,37833:27233,37834:20984,37835:31361,37836:26932,37837:23626,37838:40182,37839:33515,37840:23493,37841:37193,37842:28702,37843:22136,37844:23663,37845:24775,37846:25958,37847:27788,37848:35930,37849:36929,37850:38931,37851:21585,37852:26311,37853:37389,37854:22856,37855:37027,37856:20869,37857:20045,37858:20970,37859:34201,37860:35598,37861:28760,37862:25466,37863:37707,37864:26978,37865:39348,37866:32260,37867:30071,37868:21335,37869:26976,37870:36575,37871:38627,37872:27741,37873:20108,37874:23612,37875:24336,37876:36841,37877:21250,37878:36049,37879:32905,37880:34425,37881:24319,37882:26085,37883:20083,37884:20837,37952:22914,37953:23615,37954:38894,37955:20219,37956:22922,37957:24525,37958:35469,37959:28641,37960:31152,37961:31074,37962:23527,37963:33905,37964:29483,37965:29105,37966:24180,37967:24565,37968:25467,37969:25754,37970:29123,37971:31896,37972:20035,37973:24316,37974:20043,37975:22492,37976:22178,37977:24745,37978:28611,37979:32013,37980:33021,37981:33075,37982:33215,37983:36786,37984:35223,37985:34468,37986:24052,37987:25226,37988:25773,37989:35207,37990:26487,37991:27874,37992:27966,37993:29750,37994:30772,37995:23110,37996:32629,37997:33453,37998:39340,37999:20467,38e3:24259,38001:25309,38002:25490,38003:25943,38004:26479,38005:30403,38006:29260,38007:32972,38008:32954,38009:36649,38010:37197,38011:20493,38012:22521,38013:23186,38014:26757,38016:26995,38017:29028,38018:29437,38019:36023,38020:22770,38021:36064,38022:38506,38023:36889,38024:34687,38025:31204,38026:30695,38027:33833,38028:20271,38029:21093,38030:21338,38031:25293,38032:26575,38033:27850,38034:30333,38035:31636,38036:31893,38037:33334,38038:34180,38039:36843,38040:26333,38041:28448,38042:29190,38043:32283,38044:33707,38045:39361,38046:40614,38047:20989,38048:31665,38049:30834,38050:31672,38051:32903,38052:31560,38053:27368,38054:24161,38055:32908,38056:30033,38057:30048,38058:20843,38059:37474,38060:28300,38061:30330,38062:37271,38063:39658,38064:20240,38065:32624,38066:25244,38067:31567,38068:38309,38069:40169,38070:22138,38071:22617,38072:34532,38073:38588,38074:20276,38075:21028,38076:21322,38077:21453,38078:21467,38079:24070,38080:25644,38081:26001,38082:26495,38083:27710,38084:27726,38085:29256,38086:29359,38087:29677,38088:30036,38089:32321,38090:33324,38091:34281,38092:36009,38093:31684,38094:37318,38095:29033,38096:38930,38097:39151,38098:25405,38099:26217,38100:30058,38101:30436,38102:30928,38103:34115,38104:34542,38105:21290,38106:21329,38107:21542,38108:22915,38109:24199,38110:24444,38111:24754,38112:25161,38113:25209,38114:25259,38115:26e3,38116:27604,38117:27852,38118:30130,38119:30382,38120:30865,38121:31192,38122:32203,38123:32631,38124:32933,38125:34987,38126:35513,38127:36027,38128:36991,38129:38750,38130:39131,38131:27147,38132:31800,38133:20633,38134:23614,38135:24494,38136:26503,38137:27608,38138:29749,38139:30473,38140:32654,38208:40763,38209:26570,38210:31255,38211:21305,38212:30091,38213:39661,38214:24422,38215:33181,38216:33777,38217:32920,38218:24380,38219:24517,38220:30050,38221:31558,38222:36924,38223:26727,38224:23019,38225:23195,38226:32016,38227:30334,38228:35628,38229:20469,38230:24426,38231:27161,38232:27703,38233:28418,38234:29922,38235:31080,38236:34920,38237:35413,38238:35961,38239:24287,38240:25551,38241:30149,38242:31186,38243:33495,38244:37672,38245:37618,38246:33948,38247:34541,38248:39981,38249:21697,38250:24428,38251:25996,38252:27996,38253:28693,38254:36007,38255:36051,38256:38971,38257:25935,38258:29942,38259:19981,38260:20184,38261:22496,38262:22827,38263:23142,38264:23500,38265:20904,38266:24067,38267:24220,38268:24598,38269:25206,38270:25975,38272:26023,38273:26222,38274:28014,38275:29238,38276:31526,38277:33104,38278:33178,38279:33433,38280:35676,38281:36e3,38282:36070,38283:36212,38284:38428,38285:38468,38286:20398,38287:25771,38288:27494,38289:33310,38290:33889,38291:34154,38292:37096,38293:23553,38294:26963,38295:39080,38296:33914,38297:34135,38298:20239,38299:21103,38300:24489,38301:24133,38302:26381,38303:31119,38304:33145,38305:35079,38306:35206,38307:28149,38308:24343,38309:25173,38310:27832,38311:20175,38312:29289,38313:39826,38314:20998,38315:21563,38316:22132,38317:22707,38318:24996,38319:25198,38320:28954,38321:22894,38322:31881,38323:31966,38324:32027,38325:38640,38326:25991,38327:32862,38328:19993,38329:20341,38330:20853,38331:22592,38332:24163,38333:24179,38334:24330,38335:26564,38336:20006,38337:34109,38338:38281,38339:38491,38340:31859,38341:38913,38342:20731,38343:22721,38344:30294,38345:30887,38346:21029,38347:30629,38348:34065,38349:31622,38350:20559,38351:22793,38352:29255,38353:31687,38354:32232,38355:36794,38356:36820,38357:36941,38358:20415,38359:21193,38360:23081,38361:24321,38362:38829,38363:20445,38364:33303,38365:37610,38366:22275,38367:25429,38368:27497,38369:29995,38370:35036,38371:36628,38372:31298,38373:21215,38374:22675,38375:24917,38376:25098,38377:26286,38378:27597,38379:31807,38380:33769,38381:20515,38382:20472,38383:21253,38384:21574,38385:22577,38386:22857,38387:23453,38388:23792,38389:23791,38390:23849,38391:24214,38392:25265,38393:25447,38394:25918,38395:26041,38396:26379,38464:27861,38465:27873,38466:28921,38467:30770,38468:32299,38469:32990,38470:33459,38471:33804,38472:34028,38473:34562,38474:35090,38475:35370,38476:35914,38477:37030,38478:37586,38479:39165,38480:40179,38481:40300,38482:20047,38483:20129,38484:20621,38485:21078,38486:22346,38487:22952,38488:24125,38489:24536,38490:24537,38491:25151,38492:26292,38493:26395,38494:26576,38495:26834,38496:20882,38497:32033,38498:32938,38499:33192,38500:35584,38501:35980,38502:36031,38503:37502,38504:38450,38505:21536,38506:38956,38507:21271,38508:20693,38509:21340,38510:22696,38511:25778,38512:26420,38513:29287,38514:30566,38515:31302,38516:37350,38517:21187,38518:27809,38519:27526,38520:22528,38521:24140,38522:22868,38523:26412,38524:32763,38525:20961,38526:30406,38528:25705,38529:30952,38530:39764,38531:40635,38532:22475,38533:22969,38534:26151,38535:26522,38536:27598,38537:21737,38538:27097,38539:24149,38540:33180,38541:26517,38542:39850,38543:26622,38544:40018,38545:26717,38546:20134,38547:20451,38548:21448,38549:25273,38550:26411,38551:27819,38552:36804,38553:20397,38554:32365,38555:40639,38556:19975,38557:24930,38558:28288,38559:28459,38560:34067,38561:21619,38562:26410,38563:39749,38564:24051,38565:31637,38566:23724,38567:23494,38568:34588,38569:28234,38570:34001,38571:31252,38572:33032,38573:22937,38574:31885,38575:27665,38576:30496,38577:21209,38578:22818,38579:28961,38580:29279,38581:30683,38582:38695,38583:40289,38584:26891,38585:23167,38586:23064,38587:20901,38588:21517,38589:21629,38590:26126,38591:30431,38592:36855,38593:37528,38594:40180,38595:23018,38596:29277,38597:28357,38598:20813,38599:26825,38600:32191,38601:32236,38602:38754,38603:40634,38604:25720,38605:27169,38606:33538,38607:22916,38608:23391,38609:27611,38610:29467,38611:30450,38612:32178,38613:32791,38614:33945,38615:20786,38616:26408,38617:40665,38618:30446,38619:26466,38620:21247,38621:39173,38622:23588,38623:25147,38624:31870,38625:36016,38626:21839,38627:24758,38628:32011,38629:38272,38630:21249,38631:20063,38632:20918,38633:22812,38634:29242,38635:32822,38636:37326,38637:24357,38638:30690,38639:21380,38640:24441,38641:32004,38642:34220,38643:35379,38644:36493,38645:38742,38646:26611,38647:34222,38648:37971,38649:24841,38650:24840,38651:27833,38652:30290,38720:35565,38721:36664,38722:21807,38723:20305,38724:20778,38725:21191,38726:21451,38727:23461,38728:24189,38729:24736,38730:24962,38731:25558,38732:26377,38733:26586,38734:28263,38735:28044,38736:29494,38737:29495,38738:30001,38739:31056,38740:35029,38741:35480,38742:36938,38743:37009,38744:37109,38745:38596,38746:34701,38747:22805,38748:20104,38749:20313,38750:19982,38751:35465,38752:36671,38753:38928,38754:20653,38755:24188,38756:22934,38757:23481,38758:24248,38759:25562,38760:25594,38761:25793,38762:26332,38763:26954,38764:27096,38765:27915,38766:28342,38767:29076,38768:29992,38769:31407,38770:32650,38771:32768,38772:33865,38773:33993,38774:35201,38775:35617,38776:36362,38777:36965,38778:38525,38779:39178,38780:24958,38781:25233,38782:27442,38784:27779,38785:28020,38786:32716,38787:32764,38788:28096,38789:32645,38790:34746,38791:35064,38792:26469,38793:33713,38794:38972,38795:38647,38796:27931,38797:32097,38798:33853,38799:37226,38800:20081,38801:21365,38802:23888,38803:27396,38804:28651,38805:34253,38806:34349,38807:35239,38808:21033,38809:21519,38810:23653,38811:26446,38812:26792,38813:29702,38814:29827,38815:30178,38816:35023,38817:35041,38818:37324,38819:38626,38820:38520,38821:24459,38822:29575,38823:31435,38824:33870,38825:25504,38826:30053,38827:21129,38828:27969,38829:28316,38830:29705,38831:30041,38832:30827,38833:31890,38834:38534,38835:31452,38836:40845,38837:20406,38838:24942,38839:26053,38840:34396,38841:20102,38842:20142,38843:20698,38844:20001,38845:20940,38846:23534,38847:26009,38848:26753,38849:28092,38850:29471,38851:30274,38852:30637,38853:31260,38854:31975,38855:33391,38856:35538,38857:36988,38858:37327,38859:38517,38860:38936,38861:21147,38862:32209,38863:20523,38864:21400,38865:26519,38866:28107,38867:29136,38868:29747,38869:33256,38870:36650,38871:38563,38872:40023,38873:40607,38874:29792,38875:22593,38876:28057,38877:32047,38878:39006,38879:20196,38880:20278,38881:20363,38882:20919,38883:21169,38884:23994,38885:24604,38886:29618,38887:31036,38888:33491,38889:37428,38890:38583,38891:38646,38892:38666,38893:40599,38894:40802,38895:26278,38896:27508,38897:21015,38898:21155,38899:28872,38900:35010,38901:24265,38902:24651,38903:24976,38904:28451,38905:29001,38906:31806,38907:32244,38908:32879,38976:34030,38977:36899,38978:37676,38979:21570,38980:39791,38981:27347,38982:28809,38983:36034,38984:36335,38985:38706,38986:21172,38987:23105,38988:24266,38989:24324,38990:26391,38991:27004,38992:27028,38993:28010,38994:28431,38995:29282,38996:29436,38997:31725,38998:32769,38999:32894,39e3:34635,39001:37070,39002:20845,39003:40595,39004:31108,39005:32907,39006:37682,39007:35542,39008:20525,39009:21644,39010:35441,39011:27498,39012:36036,39013:33031,39014:24785,39015:26528,39016:40434,39017:20121,39018:20120,39019:39952,39020:35435,39021:34241,39022:34152,39023:26880,39024:28286,39025:30871,39026:33109,39071:24332,39072:19984,39073:19989,39074:20010,39075:20017,39076:20022,39077:20028,39078:20031,39079:20034,39080:20054,39081:20056,39082:20098,39083:20101,39084:35947,39085:20106,39086:33298,39087:24333,39088:20110,39089:20126,39090:20127,39091:20128,39092:20130,39093:20144,39094:20147,39095:20150,39096:20174,39097:20173,39098:20164,39099:20166,39100:20162,39101:20183,39102:20190,39103:20205,39104:20191,39105:20215,39106:20233,39107:20314,39108:20272,39109:20315,39110:20317,39111:20311,39112:20295,39113:20342,39114:20360,39115:20367,39116:20376,39117:20347,39118:20329,39119:20336,39120:20369,39121:20335,39122:20358,39123:20374,39124:20760,39125:20436,39126:20447,39127:20430,39128:20440,39129:20443,39130:20433,39131:20442,39132:20432,39133:20452,39134:20453,39135:20506,39136:20520,39137:20500,39138:20522,39139:20517,39140:20485,39141:20252,39142:20470,39143:20513,39144:20521,39145:20524,39146:20478,39147:20463,39148:20497,39149:20486,39150:20547,39151:20551,39152:26371,39153:20565,39154:20560,39155:20552,39156:20570,39157:20566,39158:20588,39159:20600,39160:20608,39161:20634,39162:20613,39163:20660,39164:20658,39232:20681,39233:20682,39234:20659,39235:20674,39236:20694,39237:20702,39238:20709,39239:20717,39240:20707,39241:20718,39242:20729,39243:20725,39244:20745,39245:20737,39246:20738,39247:20758,39248:20757,39249:20756,39250:20762,39251:20769,39252:20794,39253:20791,39254:20796,39255:20795,39256:20799,39257:20800,39258:20818,39259:20812,39260:20820,39261:20834,39262:31480,39263:20841,39264:20842,39265:20846,39266:20864,39267:20866,39268:22232,39269:20876,39270:20873,39271:20879,39272:20881,39273:20883,39274:20885,39275:20886,39276:20900,39277:20902,39278:20898,39279:20905,39280:20906,39281:20907,39282:20915,39283:20913,39284:20914,39285:20912,39286:20917,39287:20925,39288:20933,39289:20937,39290:20955,39291:20960,39292:34389,39293:20969,39294:20973,39296:20976,39297:20981,39298:20990,39299:20996,39300:21003,39301:21012,39302:21006,39303:21031,39304:21034,39305:21038,39306:21043,39307:21049,39308:21071,39309:21060,39310:21067,39311:21068,39312:21086,39313:21076,39314:21098,39315:21108,39316:21097,39317:21107,39318:21119,39319:21117,39320:21133,39321:21140,39322:21138,39323:21105,39324:21128,39325:21137,39326:36776,39327:36775,39328:21164,39329:21165,39330:21180,39331:21173,39332:21185,39333:21197,39334:21207,39335:21214,39336:21219,39337:21222,39338:39149,39339:21216,39340:21235,39341:21237,39342:21240,39343:21241,39344:21254,39345:21256,39346:30008,39347:21261,39348:21264,39349:21263,39350:21269,39351:21274,39352:21283,39353:21295,39354:21297,39355:21299,39356:21304,39357:21312,39358:21318,39359:21317,39360:19991,39361:21321,39362:21325,39363:20950,39364:21342,39365:21353,39366:21358,39367:22808,39368:21371,39369:21367,39370:21378,39371:21398,39372:21408,39373:21414,39374:21413,39375:21422,39376:21424,39377:21430,39378:21443,39379:31762,39380:38617,39381:21471,39382:26364,39383:29166,39384:21486,39385:21480,39386:21485,39387:21498,39388:21505,39389:21565,39390:21568,39391:21548,39392:21549,39393:21564,39394:21550,39395:21558,39396:21545,39397:21533,39398:21582,39399:21647,39400:21621,39401:21646,39402:21599,39403:21617,39404:21623,39405:21616,39406:21650,39407:21627,39408:21632,39409:21622,39410:21636,39411:21648,39412:21638,39413:21703,39414:21666,39415:21688,39416:21669,39417:21676,39418:21700,39419:21704,39420:21672,39488:21675,39489:21698,39490:21668,39491:21694,39492:21692,39493:21720,39494:21733,39495:21734,39496:21775,39497:21780,39498:21757,39499:21742,39500:21741,39501:21754,39502:21730,39503:21817,39504:21824,39505:21859,39506:21836,39507:21806,39508:21852,39509:21829,39510:21846,39511:21847,39512:21816,39513:21811,39514:21853,39515:21913,39516:21888,39517:21679,39518:21898,39519:21919,39520:21883,39521:21886,39522:21912,39523:21918,39524:21934,39525:21884,39526:21891,39527:21929,39528:21895,39529:21928,39530:21978,39531:21957,39532:21983,39533:21956,39534:21980,39535:21988,39536:21972,39537:22036,39538:22007,39539:22038,39540:22014,39541:22013,39542:22043,39543:22009,39544:22094,39545:22096,39546:29151,39547:22068,39548:22070,39549:22066,39550:22072,39552:22123,39553:22116,39554:22063,39555:22124,39556:22122,39557:22150,39558:22144,39559:22154,39560:22176,39561:22164,39562:22159,39563:22181,39564:22190,39565:22198,39566:22196,39567:22210,39568:22204,39569:22209,39570:22211,39571:22208,39572:22216,39573:22222,39574:22225,39575:22227,39576:22231,39577:22254,39578:22265,39579:22272,39580:22271,39581:22276,39582:22281,39583:22280,39584:22283,39585:22285,39586:22291,39587:22296,39588:22294,39589:21959,39590:22300,39591:22310,39592:22327,39593:22328,39594:22350,39595:22331,39596:22336,39597:22351,39598:22377,39599:22464,39600:22408,39601:22369,39602:22399,39603:22409,39604:22419,39605:22432,39606:22451,39607:22436,39608:22442,39609:22448,39610:22467,39611:22470,39612:22484,39613:22482,39614:22483,39615:22538,39616:22486,39617:22499,39618:22539,39619:22553,39620:22557,39621:22642,39622:22561,39623:22626,39624:22603,39625:22640,39626:27584,39627:22610,39628:22589,39629:22649,39630:22661,39631:22713,39632:22687,39633:22699,39634:22714,39635:22750,39636:22715,39637:22712,39638:22702,39639:22725,39640:22739,39641:22737,39642:22743,39643:22745,39644:22744,39645:22757,39646:22748,39647:22756,39648:22751,39649:22767,39650:22778,39651:22777,39652:22779,39653:22780,39654:22781,39655:22786,39656:22794,39657:22800,39658:22811,39659:26790,39660:22821,39661:22828,39662:22829,39663:22834,39664:22840,39665:22846,39666:31442,39667:22869,39668:22864,39669:22862,39670:22874,39671:22872,39672:22882,39673:22880,39674:22887,39675:22892,39676:22889,39744:22904,39745:22913,39746:22941,39747:20318,39748:20395,39749:22947,39750:22962,39751:22982,39752:23016,39753:23004,39754:22925,39755:23001,39756:23002,39757:23077,39758:23071,39759:23057,39760:23068,39761:23049,39762:23066,39763:23104,39764:23148,39765:23113,39766:23093,39767:23094,39768:23138,39769:23146,39770:23194,39771:23228,39772:23230,39773:23243,39774:23234,39775:23229,39776:23267,39777:23255,39778:23270,39779:23273,39780:23254,39781:23290,39782:23291,39783:23308,39784:23307,39785:23318,39786:23346,39787:23248,39788:23338,39789:23350,39790:23358,39791:23363,39792:23365,39793:23360,39794:23377,39795:23381,39796:23386,39797:23387,39798:23397,39799:23401,39800:23408,39801:23411,39802:23413,39803:23416,39804:25992,39805:23418,39806:23424,39808:23427,39809:23462,39810:23480,39811:23491,39812:23495,39813:23497,39814:23508,39815:23504,39816:23524,39817:23526,39818:23522,39819:23518,39820:23525,39821:23531,39822:23536,39823:23542,39824:23539,39825:23557,39826:23559,39827:23560,39828:23565,39829:23571,39830:23584,39831:23586,39832:23592,39833:23608,39834:23609,39835:23617,39836:23622,39837:23630,39838:23635,39839:23632,39840:23631,39841:23409,39842:23660,39843:23662,39844:20066,39845:23670,39846:23673,39847:23692,39848:23697,39849:23700,39850:22939,39851:23723,39852:23739,39853:23734,39854:23740,39855:23735,39856:23749,39857:23742,39858:23751,39859:23769,39860:23785,39861:23805,39862:23802,39863:23789,39864:23948,39865:23786,39866:23819,39867:23829,39868:23831,39869:23900,39870:23839,39871:23835,39872:23825,39873:23828,39874:23842,39875:23834,39876:23833,39877:23832,39878:23884,39879:23890,39880:23886,39881:23883,39882:23916,39883:23923,39884:23926,39885:23943,39886:23940,39887:23938,39888:23970,39889:23965,39890:23980,39891:23982,39892:23997,39893:23952,39894:23991,39895:23996,39896:24009,39897:24013,39898:24019,39899:24018,39900:24022,39901:24027,39902:24043,39903:24050,39904:24053,39905:24075,39906:24090,39907:24089,39908:24081,39909:24091,39910:24118,39911:24119,39912:24132,39913:24131,39914:24128,39915:24142,39916:24151,39917:24148,39918:24159,39919:24162,39920:24164,39921:24135,39922:24181,39923:24182,39924:24186,39925:40636,39926:24191,39927:24224,39928:24257,39929:24258,39930:24264,39931:24272,39932:24271,4e4:24278,40001:24291,40002:24285,40003:24282,40004:24283,40005:24290,40006:24289,40007:24296,40008:24297,40009:24300,40010:24305,40011:24307,40012:24304,40013:24308,40014:24312,40015:24318,40016:24323,40017:24329,40018:24413,40019:24412,40020:24331,40021:24337,40022:24342,40023:24361,40024:24365,40025:24376,40026:24385,40027:24392,40028:24396,40029:24398,40030:24367,40031:24401,40032:24406,40033:24407,40034:24409,40035:24417,40036:24429,40037:24435,40038:24439,40039:24451,40040:24450,40041:24447,40042:24458,40043:24456,40044:24465,40045:24455,40046:24478,40047:24473,40048:24472,40049:24480,40050:24488,40051:24493,40052:24508,40053:24534,40054:24571,40055:24548,40056:24568,40057:24561,40058:24541,40059:24755,40060:24575,40061:24609,40062:24672,40064:24601,40065:24592,40066:24617,40067:24590,40068:24625,40069:24603,40070:24597,40071:24619,40072:24614,40073:24591,40074:24634,40075:24666,40076:24641,40077:24682,40078:24695,40079:24671,40080:24650,40081:24646,40082:24653,40083:24675,40084:24643,40085:24676,40086:24642,40087:24684,40088:24683,40089:24665,40090:24705,40091:24717,40092:24807,40093:24707,40094:24730,40095:24708,40096:24731,40097:24726,40098:24727,40099:24722,40100:24743,40101:24715,40102:24801,40103:24760,40104:24800,40105:24787,40106:24756,40107:24560,40108:24765,40109:24774,40110:24757,40111:24792,40112:24909,40113:24853,40114:24838,40115:24822,40116:24823,40117:24832,40118:24820,40119:24826,40120:24835,40121:24865,40122:24827,40123:24817,40124:24845,40125:24846,40126:24903,40127:24894,40128:24872,40129:24871,40130:24906,40131:24895,40132:24892,40133:24876,40134:24884,40135:24893,40136:24898,40137:24900,40138:24947,40139:24951,40140:24920,40141:24921,40142:24922,40143:24939,40144:24948,40145:24943,40146:24933,40147:24945,40148:24927,40149:24925,40150:24915,40151:24949,40152:24985,40153:24982,40154:24967,40155:25004,40156:24980,40157:24986,40158:24970,40159:24977,40160:25003,40161:25006,40162:25036,40163:25034,40164:25033,40165:25079,40166:25032,40167:25027,40168:25030,40169:25018,40170:25035,40171:32633,40172:25037,40173:25062,40174:25059,40175:25078,40176:25082,40177:25076,40178:25087,40179:25085,40180:25084,40181:25086,40182:25088,40183:25096,40184:25097,40185:25101,40186:25100,40187:25108,40188:25115,40256:25118,40257:25121,40258:25130,40259:25134,40260:25136,40261:25138,40262:25139,40263:25153,40264:25166,40265:25182,40266:25187,40267:25179,40268:25184,40269:25192,40270:25212,40271:25218,40272:25225,40273:25214,40274:25234,40275:25235,40276:25238,40277:25300,40278:25219,40279:25236,40280:25303,40281:25297,40282:25275,40283:25295,40284:25343,40285:25286,40286:25812,40287:25288,40288:25308,40289:25292,40290:25290,40291:25282,40292:25287,40293:25243,40294:25289,40295:25356,40296:25326,40297:25329,40298:25383,40299:25346,40300:25352,40301:25327,40302:25333,40303:25424,40304:25406,40305:25421,40306:25628,40307:25423,40308:25494,40309:25486,40310:25472,40311:25515,40312:25462,40313:25507,40314:25487,40315:25481,40316:25503,40317:25525,40318:25451,40320:25449,40321:25534,40322:25577,40323:25536,40324:25542,40325:25571,40326:25545,40327:25554,40328:25590,40329:25540,40330:25622,40331:25652,40332:25606,40333:25619,40334:25638,40335:25654,40336:25885,40337:25623,40338:25640,40339:25615,40340:25703,40341:25711,40342:25718,40343:25678,40344:25898,40345:25749,40346:25747,40347:25765,40348:25769,40349:25736,40350:25788,40351:25818,40352:25810,40353:25797,40354:25799,40355:25787,40356:25816,40357:25794,40358:25841,40359:25831,40360:33289,40361:25824,40362:25825,40363:25260,40364:25827,40365:25839,40366:25900,40367:25846,40368:25844,40369:25842,40370:25850,40371:25856,40372:25853,40373:25880,40374:25884,40375:25861,40376:25892,40377:25891,40378:25899,40379:25908,40380:25909,40381:25911,40382:25910,40383:25912,40384:30027,40385:25928,40386:25942,40387:25941,40388:25933,40389:25944,40390:25950,40391:25949,40392:25970,40393:25976,40394:25986,40395:25987,40396:35722,40397:26011,40398:26015,40399:26027,40400:26039,40401:26051,40402:26054,40403:26049,40404:26052,40405:26060,40406:26066,40407:26075,40408:26073,40409:26080,40410:26081,40411:26097,40412:26482,40413:26122,40414:26115,40415:26107,40416:26483,40417:26165,40418:26166,40419:26164,40420:26140,40421:26191,40422:26180,40423:26185,40424:26177,40425:26206,40426:26205,40427:26212,40428:26215,40429:26216,40430:26207,40431:26210,40432:26224,40433:26243,40434:26248,40435:26254,40436:26249,40437:26244,40438:26264,40439:26269,40440:26305,40441:26297,40442:26313,40443:26302,40444:26300,40512:26308,40513:26296,40514:26326,40515:26330,40516:26336,40517:26175,40518:26342,40519:26345,40520:26352,40521:26357,40522:26359,40523:26383,40524:26390,40525:26398,40526:26406,40527:26407,40528:38712,40529:26414,40530:26431,40531:26422,40532:26433,40533:26424,40534:26423,40535:26438,40536:26462,40537:26464,40538:26457,40539:26467,40540:26468,40541:26505,40542:26480,40543:26537,40544:26492,40545:26474,40546:26508,40547:26507,40548:26534,40549:26529,40550:26501,40551:26551,40552:26607,40553:26548,40554:26604,40555:26547,40556:26601,40557:26552,40558:26596,40559:26590,40560:26589,40561:26594,40562:26606,40563:26553,40564:26574,40565:26566,40566:26599,40567:27292,40568:26654,40569:26694,40570:26665,40571:26688,40572:26701,40573:26674,40574:26702,40576:26803,40577:26667,40578:26713,40579:26723,40580:26743,40581:26751,40582:26783,40583:26767,40584:26797,40585:26772,40586:26781,40587:26779,40588:26755,40589:27310,40590:26809,40591:26740,40592:26805,40593:26784,40594:26810,40595:26895,40596:26765,40597:26750,40598:26881,40599:26826,40600:26888,40601:26840,40602:26914,40603:26918,40604:26849,40605:26892,40606:26829,40607:26836,40608:26855,40609:26837,40610:26934,40611:26898,40612:26884,40613:26839,40614:26851,40615:26917,40616:26873,40617:26848,40618:26863,40619:26920,40620:26922,40621:26906,40622:26915,40623:26913,40624:26822,40625:27001,40626:26999,40627:26972,40628:27e3,40629:26987,40630:26964,40631:27006,40632:26990,40633:26937,40634:26996,40635:26941,40636:26969,40637:26928,40638:26977,40639:26974,40640:26973,40641:27009,40642:26986,40643:27058,40644:27054,40645:27088,40646:27071,40647:27073,40648:27091,40649:27070,40650:27086,40651:23528,40652:27082,40653:27101,40654:27067,40655:27075,40656:27047,40657:27182,40658:27025,40659:27040,40660:27036,40661:27029,40662:27060,40663:27102,40664:27112,40665:27138,40666:27163,40667:27135,40668:27402,40669:27129,40670:27122,40671:27111,40672:27141,40673:27057,40674:27166,40675:27117,40676:27156,40677:27115,40678:27146,40679:27154,40680:27329,40681:27171,40682:27155,40683:27204,40684:27148,40685:27250,40686:27190,40687:27256,40688:27207,40689:27234,40690:27225,40691:27238,40692:27208,40693:27192,40694:27170,40695:27280,40696:27277,40697:27296,40698:27268,40699:27298,40700:27299,40768:27287,40769:34327,40770:27323,40771:27331,40772:27330,40773:27320,40774:27315,40775:27308,40776:27358,40777:27345,40778:27359,40779:27306,40780:27354,40781:27370,40782:27387,40783:27397,40784:34326,40785:27386,40786:27410,40787:27414,40788:39729,40789:27423,40790:27448,40791:27447,40792:30428,40793:27449,40794:39150,40795:27463,40796:27459,40797:27465,40798:27472,40799:27481,40800:27476,40801:27483,40802:27487,40803:27489,40804:27512,40805:27513,40806:27519,40807:27520,40808:27524,40809:27523,40810:27533,40811:27544,40812:27541,40813:27550,40814:27556,40815:27562,40816:27563,40817:27567,40818:27570,40819:27569,40820:27571,40821:27575,40822:27580,40823:27590,40824:27595,40825:27603,40826:27615,40827:27628,40828:27627,40829:27635,40830:27631,40832:40638,40833:27656,40834:27667,40835:27668,40836:27675,40837:27684,40838:27683,40839:27742,40840:27733,40841:27746,40842:27754,40843:27778,40844:27789,40845:27802,40846:27777,40847:27803,40848:27774,40849:27752,40850:27763,40851:27794,40852:27792,40853:27844,40854:27889,40855:27859,40856:27837,40857:27863,40858:27845,40859:27869,40860:27822,40861:27825,40862:27838,40863:27834,40864:27867,40865:27887,40866:27865,40867:27882,40868:27935,40869:34893,40870:27958,40871:27947,40872:27965,40873:27960,40874:27929,40875:27957,40876:27955,40877:27922,40878:27916,40879:28003,40880:28051,40881:28004,40882:27994,40883:28025,40884:27993,40885:28046,40886:28053,40887:28644,40888:28037,40889:28153,40890:28181,40891:28170,40892:28085,40893:28103,40894:28134,40895:28088,40896:28102,40897:28140,40898:28126,40899:28108,40900:28136,40901:28114,40902:28101,40903:28154,40904:28121,40905:28132,40906:28117,40907:28138,40908:28142,40909:28205,40910:28270,40911:28206,40912:28185,40913:28274,40914:28255,40915:28222,40916:28195,40917:28267,40918:28203,40919:28278,40920:28237,40921:28191,40922:28227,40923:28218,40924:28238,40925:28196,40926:28415,40927:28189,40928:28216,40929:28290,40930:28330,40931:28312,40932:28361,40933:28343,40934:28371,40935:28349,40936:28335,40937:28356,40938:28338,40939:28372,40940:28373,40941:28303,40942:28325,40943:28354,40944:28319,40945:28481,40946:28433,40947:28748,40948:28396,40949:28408,40950:28414,40951:28479,40952:28402,40953:28465,40954:28399,40955:28466,40956:28364,161:65377,162:65378,163:65379,164:65380,165:65381,166:65382,167:65383,168:65384,169:65385,170:65386,171:65387,172:65388,173:65389,174:65390,175:65391,176:65392,177:65393,178:65394,179:65395,180:65396,181:65397,182:65398,183:65399,184:65400,185:65401,186:65402,187:65403,188:65404,189:65405,190:65406,191:65407,192:65408,193:65409,194:65410,195:65411,196:65412,197:65413,198:65414,199:65415,200:65416,201:65417,202:65418,203:65419,204:65420,205:65421,206:65422,207:65423,208:65424,209:65425,210:65426,211:65427,212:65428,213:65429,214:65430,215:65431,216:65432,217:65433,218:65434,219:65435,220:65436,221:65437,222:65438,223:65439,57408:28478,57409:28435,57410:28407,57411:28550,57412:28538,57413:28536,57414:28545,57415:28544,57416:28527,57417:28507,57418:28659,57419:28525,57420:28546,57421:28540,57422:28504,57423:28558,57424:28561,57425:28610,57426:28518,57427:28595,57428:28579,57429:28577,57430:28580,57431:28601,57432:28614,57433:28586,57434:28639,57435:28629,57436:28652,57437:28628,57438:28632,57439:28657,57440:28654,57441:28635,57442:28681,57443:28683,57444:28666,57445:28689,57446:28673,57447:28687,57448:28670,57449:28699,57450:28698,57451:28532,57452:28701,57453:28696,57454:28703,57455:28720,57456:28734,57457:28722,57458:28753,57459:28771,57460:28825,57461:28818,57462:28847,57463:28913,57464:28844,57465:28856,57466:28851,57467:28846,57468:28895,57469:28875,57470:28893,57472:28889,57473:28937,57474:28925,57475:28956,57476:28953,57477:29029,57478:29013,57479:29064,57480:29030,57481:29026,57482:29004,57483:29014,57484:29036,57485:29071,57486:29179,57487:29060,57488:29077,57489:29096,57490:29100,57491:29143,57492:29113,57493:29118,57494:29138,57495:29129,57496:29140,57497:29134,57498:29152,57499:29164,57500:29159,57501:29173,57502:29180,57503:29177,57504:29183,57505:29197,57506:29200,57507:29211,57508:29224,57509:29229,57510:29228,57511:29232,57512:29234,57513:29243,57514:29244,57515:29247,57516:29248,57517:29254,57518:29259,57519:29272,57520:29300,57521:29310,57522:29314,57523:29313,57524:29319,57525:29330,57526:29334,57527:29346,57528:29351,57529:29369,57530:29362,57531:29379,57532:29382,57533:29380,57534:29390,57535:29394,57536:29410,57537:29408,57538:29409,57539:29433,57540:29431,57541:20495,57542:29463,57543:29450,57544:29468,57545:29462,57546:29469,57547:29492,57548:29487,57549:29481,57550:29477,57551:29502,57552:29518,57553:29519,57554:40664,57555:29527,57556:29546,57557:29544,57558:29552,57559:29560,57560:29557,57561:29563,57562:29562,57563:29640,57564:29619,57565:29646,57566:29627,57567:29632,57568:29669,57569:29678,57570:29662,57571:29858,57572:29701,57573:29807,57574:29733,57575:29688,57576:29746,57577:29754,57578:29781,57579:29759,57580:29791,57581:29785,57582:29761,57583:29788,57584:29801,57585:29808,57586:29795,57587:29802,57588:29814,57589:29822,57590:29835,57591:29854,57592:29863,57593:29898,57594:29903,57595:29908,57596:29681,57664:29920,57665:29923,57666:29927,57667:29929,57668:29934,57669:29938,57670:29936,57671:29937,57672:29944,57673:29943,57674:29956,57675:29955,57676:29957,57677:29964,57678:29966,57679:29965,57680:29973,57681:29971,57682:29982,57683:29990,57684:29996,57685:30012,57686:30020,57687:30029,57688:30026,57689:30025,57690:30043,57691:30022,57692:30042,57693:30057,57694:30052,57695:30055,57696:30059,57697:30061,57698:30072,57699:30070,57700:30086,57701:30087,57702:30068,57703:30090,57704:30089,57705:30082,57706:30100,57707:30106,57708:30109,57709:30117,57710:30115,57711:30146,57712:30131,57713:30147,57714:30133,57715:30141,57716:30136,57717:30140,57718:30129,57719:30157,57720:30154,57721:30162,57722:30169,57723:30179,57724:30174,57725:30206,57726:30207,57728:30204,57729:30209,57730:30192,57731:30202,57732:30194,57733:30195,57734:30219,57735:30221,57736:30217,57737:30239,57738:30247,57739:30240,57740:30241,57741:30242,57742:30244,57743:30260,57744:30256,57745:30267,57746:30279,57747:30280,57748:30278,57749:30300,57750:30296,57751:30305,57752:30306,57753:30312,57754:30313,57755:30314,57756:30311,57757:30316,57758:30320,57759:30322,57760:30326,57761:30328,57762:30332,57763:30336,57764:30339,57765:30344,57766:30347,57767:30350,57768:30358,57769:30355,57770:30361,57771:30362,57772:30384,57773:30388,57774:30392,57775:30393,57776:30394,57777:30402,57778:30413,57779:30422,57780:30418,57781:30430,57782:30433,57783:30437,57784:30439,57785:30442,57786:34351,57787:30459,57788:30472,57789:30471,57790:30468,57791:30505,57792:30500,57793:30494,57794:30501,57795:30502,57796:30491,57797:30519,57798:30520,57799:30535,57800:30554,57801:30568,57802:30571,57803:30555,57804:30565,57805:30591,57806:30590,57807:30585,57808:30606,57809:30603,57810:30609,57811:30624,57812:30622,57813:30640,57814:30646,57815:30649,57816:30655,57817:30652,57818:30653,57819:30651,57820:30663,57821:30669,57822:30679,57823:30682,57824:30684,57825:30691,57826:30702,57827:30716,57828:30732,57829:30738,57830:31014,57831:30752,57832:31018,57833:30789,57834:30862,57835:30836,57836:30854,57837:30844,57838:30874,57839:30860,57840:30883,57841:30901,57842:30890,57843:30895,57844:30929,57845:30918,57846:30923,57847:30932,57848:30910,57849:30908,57850:30917,57851:30922,57852:30956,57920:30951,57921:30938,57922:30973,57923:30964,57924:30983,57925:30994,57926:30993,57927:31001,57928:31020,57929:31019,57930:31040,57931:31072,57932:31063,57933:31071,57934:31066,57935:31061,57936:31059,57937:31098,57938:31103,57939:31114,57940:31133,57941:31143,57942:40779,57943:31146,57944:31150,57945:31155,57946:31161,57947:31162,57948:31177,57949:31189,57950:31207,57951:31212,57952:31201,57953:31203,57954:31240,57955:31245,57956:31256,57957:31257,57958:31264,57959:31263,57960:31104,57961:31281,57962:31291,57963:31294,57964:31287,57965:31299,57966:31319,57967:31305,57968:31329,57969:31330,57970:31337,57971:40861,57972:31344,57973:31353,57974:31357,57975:31368,57976:31383,57977:31381,57978:31384,57979:31382,57980:31401,57981:31432,57982:31408,57984:31414,57985:31429,57986:31428,57987:31423,57988:36995,57989:31431,57990:31434,57991:31437,57992:31439,57993:31445,57994:31443,57995:31449,57996:31450,57997:31453,57998:31457,57999:31458,58e3:31462,58001:31469,58002:31472,58003:31490,58004:31503,58005:31498,58006:31494,58007:31539,58008:31512,58009:31513,58010:31518,58011:31541,58012:31528,58013:31542,58014:31568,58015:31610,58016:31492,58017:31565,58018:31499,58019:31564,58020:31557,58021:31605,58022:31589,58023:31604,58024:31591,58025:31600,58026:31601,58027:31596,58028:31598,58029:31645,58030:31640,58031:31647,58032:31629,58033:31644,58034:31642,58035:31627,58036:31634,58037:31631,58038:31581,58039:31641,58040:31691,58041:31681,58042:31692,58043:31695,58044:31668,58045:31686,58046:31709,58047:31721,58048:31761,58049:31764,58050:31718,58051:31717,58052:31840,58053:31744,58054:31751,58055:31763,58056:31731,58057:31735,58058:31767,58059:31757,58060:31734,58061:31779,58062:31783,58063:31786,58064:31775,58065:31799,58066:31787,58067:31805,58068:31820,58069:31811,58070:31828,58071:31823,58072:31808,58073:31824,58074:31832,58075:31839,58076:31844,58077:31830,58078:31845,58079:31852,58080:31861,58081:31875,58082:31888,58083:31908,58084:31917,58085:31906,58086:31915,58087:31905,58088:31912,58089:31923,58090:31922,58091:31921,58092:31918,58093:31929,58094:31933,58095:31936,58096:31941,58097:31938,58098:31960,58099:31954,58100:31964,58101:31970,58102:39739,58103:31983,58104:31986,58105:31988,58106:31990,58107:31994,58108:32006,58176:32002,58177:32028,58178:32021,58179:32010,58180:32069,58181:32075,58182:32046,58183:32050,58184:32063,58185:32053,58186:32070,58187:32115,58188:32086,58189:32078,58190:32114,58191:32104,58192:32110,58193:32079,58194:32099,58195:32147,58196:32137,58197:32091,58198:32143,58199:32125,58200:32155,58201:32186,58202:32174,58203:32163,58204:32181,58205:32199,58206:32189,58207:32171,58208:32317,58209:32162,58210:32175,58211:32220,58212:32184,58213:32159,58214:32176,58215:32216,58216:32221,58217:32228,58218:32222,58219:32251,58220:32242,58221:32225,58222:32261,58223:32266,58224:32291,58225:32289,58226:32274,58227:32305,58228:32287,58229:32265,58230:32267,58231:32290,58232:32326,58233:32358,58234:32315,58235:32309,58236:32313,58237:32323,58238:32311,58240:32306,58241:32314,58242:32359,58243:32349,58244:32342,58245:32350,58246:32345,58247:32346,58248:32377,58249:32362,58250:32361,58251:32380,58252:32379,58253:32387,58254:32213,58255:32381,58256:36782,58257:32383,58258:32392,58259:32393,58260:32396,58261:32402,58262:32400,58263:32403,58264:32404,58265:32406,58266:32398,58267:32411,58268:32412,58269:32568,58270:32570,58271:32581,58272:32588,58273:32589,58274:32590,58275:32592,58276:32593,58277:32597,58278:32596,58279:32600,58280:32607,58281:32608,58282:32616,58283:32617,58284:32615,58285:32632,58286:32642,58287:32646,58288:32643,58289:32648,58290:32647,58291:32652,58292:32660,58293:32670,58294:32669,58295:32666,58296:32675,58297:32687,58298:32690,58299:32697,58300:32686,58301:32694,58302:32696,58303:35697,58304:32709,58305:32710,58306:32714,58307:32725,58308:32724,58309:32737,58310:32742,58311:32745,58312:32755,58313:32761,58314:39132,58315:32774,58316:32772,58317:32779,58318:32786,58319:32792,58320:32793,58321:32796,58322:32801,58323:32808,58324:32831,58325:32827,58326:32842,58327:32838,58328:32850,58329:32856,58330:32858,58331:32863,58332:32866,58333:32872,58334:32883,58335:32882,58336:32880,58337:32886,58338:32889,58339:32893,58340:32895,58341:32900,58342:32902,58343:32901,58344:32923,58345:32915,58346:32922,58347:32941,58348:20880,58349:32940,58350:32987,58351:32997,58352:32985,58353:32989,58354:32964,58355:32986,58356:32982,58357:33033,58358:33007,58359:33009,58360:33051,58361:33065,58362:33059,58363:33071,58364:33099,58432:38539,58433:33094,58434:33086,58435:33107,58436:33105,58437:33020,58438:33137,58439:33134,58440:33125,58441:33126,58442:33140,58443:33155,58444:33160,58445:33162,58446:33152,58447:33154,58448:33184,58449:33173,58450:33188,58451:33187,58452:33119,58453:33171,58454:33193,58455:33200,58456:33205,58457:33214,58458:33208,58459:33213,58460:33216,58461:33218,58462:33210,58463:33225,58464:33229,58465:33233,58466:33241,58467:33240,58468:33224,58469:33242,58470:33247,58471:33248,58472:33255,58473:33274,58474:33275,58475:33278,58476:33281,58477:33282,58478:33285,58479:33287,58480:33290,58481:33293,58482:33296,58483:33302,58484:33321,58485:33323,58486:33336,58487:33331,58488:33344,58489:33369,58490:33368,58491:33373,58492:33370,58493:33375,58494:33380,58496:33378,58497:33384,58498:33386,58499:33387,58500:33326,58501:33393,58502:33399,58503:33400,58504:33406,58505:33421,58506:33426,58507:33451,58508:33439,58509:33467,58510:33452,58511:33505,58512:33507,58513:33503,58514:33490,58515:33524,58516:33523,58517:33530,58518:33683,58519:33539,58520:33531,58521:33529,58522:33502,58523:33542,58524:33500,58525:33545,58526:33497,58527:33589,58528:33588,58529:33558,58530:33586,58531:33585,58532:33600,58533:33593,58534:33616,58535:33605,58536:33583,58537:33579,58538:33559,58539:33560,58540:33669,58541:33690,58542:33706,58543:33695,58544:33698,58545:33686,58546:33571,58547:33678,58548:33671,58549:33674,58550:33660,58551:33717,58552:33651,58553:33653,58554:33696,58555:33673,58556:33704,58557:33780,58558:33811,58559:33771,58560:33742,58561:33789,58562:33795,58563:33752,58564:33803,58565:33729,58566:33783,58567:33799,58568:33760,58569:33778,58570:33805,58571:33826,58572:33824,58573:33725,58574:33848,58575:34054,58576:33787,58577:33901,58578:33834,58579:33852,58580:34138,58581:33924,58582:33911,58583:33899,58584:33965,58585:33902,58586:33922,58587:33897,58588:33862,58589:33836,58590:33903,58591:33913,58592:33845,58593:33994,58594:33890,58595:33977,58596:33983,58597:33951,58598:34009,58599:33997,58600:33979,58601:34010,58602:34e3,58603:33985,58604:33990,58605:34006,58606:33953,58607:34081,58608:34047,58609:34036,58610:34071,58611:34072,58612:34092,58613:34079,58614:34069,58615:34068,58616:34044,58617:34112,58618:34147,58619:34136,58620:34120,58688:34113,58689:34306,58690:34123,58691:34133,58692:34176,58693:34212,58694:34184,58695:34193,58696:34186,58697:34216,58698:34157,58699:34196,58700:34203,58701:34282,58702:34183,58703:34204,58704:34167,58705:34174,58706:34192,58707:34249,58708:34234,58709:34255,58710:34233,58711:34256,58712:34261,58713:34269,58714:34277,58715:34268,58716:34297,58717:34314,58718:34323,58719:34315,58720:34302,58721:34298,58722:34310,58723:34338,58724:34330,58725:34352,58726:34367,58727:34381,58728:20053,58729:34388,58730:34399,58731:34407,58732:34417,58733:34451,58734:34467,58735:34473,58736:34474,58737:34443,58738:34444,58739:34486,58740:34479,58741:34500,58742:34502,58743:34480,58744:34505,58745:34851,58746:34475,58747:34516,58748:34526,58749:34537,58750:34540,58752:34527,58753:34523,58754:34543,58755:34578,58756:34566,58757:34568,58758:34560,58759:34563,58760:34555,58761:34577,58762:34569,58763:34573,58764:34553,58765:34570,58766:34612,58767:34623,58768:34615,58769:34619,58770:34597,58771:34601,58772:34586,58773:34656,58774:34655,58775:34680,58776:34636,58777:34638,58778:34676,58779:34647,58780:34664,58781:34670,58782:34649,58783:34643,58784:34659,58785:34666,58786:34821,58787:34722,58788:34719,58789:34690,58790:34735,58791:34763,58792:34749,58793:34752,58794:34768,58795:38614,58796:34731,58797:34756,58798:34739,58799:34759,58800:34758,58801:34747,58802:34799,58803:34802,58804:34784,58805:34831,58806:34829,58807:34814,58808:34806,58809:34807,58810:34830,58811:34770,58812:34833,58813:34838,58814:34837,58815:34850,58816:34849,58817:34865,58818:34870,58819:34873,58820:34855,58821:34875,58822:34884,58823:34882,58824:34898,58825:34905,58826:34910,58827:34914,58828:34923,58829:34945,58830:34942,58831:34974,58832:34933,58833:34941,58834:34997,58835:34930,58836:34946,58837:34967,58838:34962,58839:34990,58840:34969,58841:34978,58842:34957,58843:34980,58844:34992,58845:35007,58846:34993,58847:35011,58848:35012,58849:35028,58850:35032,58851:35033,58852:35037,58853:35065,58854:35074,58855:35068,58856:35060,58857:35048,58858:35058,58859:35076,58860:35084,58861:35082,58862:35091,58863:35139,58864:35102,58865:35109,58866:35114,58867:35115,58868:35137,58869:35140,58870:35131,58871:35126,58872:35128,58873:35148,58874:35101,58875:35168,58876:35166,58944:35174,58945:35172,58946:35181,58947:35178,58948:35183,58949:35188,58950:35191,58951:35198,58952:35203,58953:35208,58954:35210,58955:35219,58956:35224,58957:35233,58958:35241,58959:35238,58960:35244,58961:35247,58962:35250,58963:35258,58964:35261,58965:35263,58966:35264,58967:35290,58968:35292,58969:35293,58970:35303,58971:35316,58972:35320,58973:35331,58974:35350,58975:35344,58976:35340,58977:35355,58978:35357,58979:35365,58980:35382,58981:35393,58982:35419,58983:35410,58984:35398,58985:35400,58986:35452,58987:35437,58988:35436,58989:35426,58990:35461,58991:35458,58992:35460,58993:35496,58994:35489,58995:35473,58996:35493,58997:35494,58998:35482,58999:35491,59e3:35524,59001:35533,59002:35522,59003:35546,59004:35563,59005:35571,59006:35559,59008:35556,59009:35569,59010:35604,59011:35552,59012:35554,59013:35575,59014:35550,59015:35547,59016:35596,59017:35591,59018:35610,59019:35553,59020:35606,59021:35600,59022:35607,59023:35616,59024:35635,59025:38827,59026:35622,59027:35627,59028:35646,59029:35624,59030:35649,59031:35660,59032:35663,59033:35662,59034:35657,59035:35670,59036:35675,59037:35674,59038:35691,59039:35679,59040:35692,59041:35695,59042:35700,59043:35709,59044:35712,59045:35724,59046:35726,59047:35730,59048:35731,59049:35734,59050:35737,59051:35738,59052:35898,59053:35905,59054:35903,59055:35912,59056:35916,59057:35918,59058:35920,59059:35925,59060:35938,59061:35948,59062:35960,59063:35962,59064:35970,59065:35977,59066:35973,59067:35978,59068:35981,59069:35982,59070:35988,59071:35964,59072:35992,59073:25117,59074:36013,59075:36010,59076:36029,59077:36018,59078:36019,59079:36014,59080:36022,59081:36040,59082:36033,59083:36068,59084:36067,59085:36058,59086:36093,59087:36090,59088:36091,59089:36100,59090:36101,59091:36106,59092:36103,59093:36111,59094:36109,59095:36112,59096:40782,59097:36115,59098:36045,59099:36116,59100:36118,59101:36199,59102:36205,59103:36209,59104:36211,59105:36225,59106:36249,59107:36290,59108:36286,59109:36282,59110:36303,59111:36314,59112:36310,59113:36300,59114:36315,59115:36299,59116:36330,59117:36331,59118:36319,59119:36323,59120:36348,59121:36360,59122:36361,59123:36351,59124:36381,59125:36382,59126:36368,59127:36383,59128:36418,59129:36405,59130:36400,59131:36404,59132:36426,59200:36423,59201:36425,59202:36428,59203:36432,59204:36424,59205:36441,59206:36452,59207:36448,59208:36394,59209:36451,59210:36437,59211:36470,59212:36466,59213:36476,59214:36481,59215:36487,59216:36485,59217:36484,59218:36491,59219:36490,59220:36499,59221:36497,59222:36500,59223:36505,59224:36522,59225:36513,59226:36524,59227:36528,59228:36550,59229:36529,59230:36542,59231:36549,59232:36552,59233:36555,59234:36571,59235:36579,59236:36604,59237:36603,59238:36587,59239:36606,59240:36618,59241:36613,59242:36629,59243:36626,59244:36633,59245:36627,59246:36636,59247:36639,59248:36635,59249:36620,59250:36646,59251:36659,59252:36667,59253:36665,59254:36677,59255:36674,59256:36670,59257:36684,59258:36681,59259:36678,59260:36686,59261:36695,59262:36700,59264:36706,59265:36707,59266:36708,59267:36764,59268:36767,59269:36771,59270:36781,59271:36783,59272:36791,59273:36826,59274:36837,59275:36834,59276:36842,59277:36847,59278:36999,59279:36852,59280:36869,59281:36857,59282:36858,59283:36881,59284:36885,59285:36897,59286:36877,59287:36894,59288:36886,59289:36875,59290:36903,59291:36918,59292:36917,59293:36921,59294:36856,59295:36943,59296:36944,59297:36945,59298:36946,59299:36878,59300:36937,59301:36926,59302:36950,59303:36952,59304:36958,59305:36968,59306:36975,59307:36982,59308:38568,59309:36978,59310:36994,59311:36989,59312:36993,59313:36992,59314:37002,59315:37001,59316:37007,59317:37032,59318:37039,59319:37041,59320:37045,59321:37090,59322:37092,59323:25160,59324:37083,59325:37122,59326:37138,59327:37145,59328:37170,59329:37168,59330:37194,59331:37206,59332:37208,59333:37219,59334:37221,59335:37225,59336:37235,59337:37234,59338:37259,59339:37257,59340:37250,59341:37282,59342:37291,59343:37295,59344:37290,59345:37301,59346:37300,59347:37306,59348:37312,59349:37313,59350:37321,59351:37323,59352:37328,59353:37334,59354:37343,59355:37345,59356:37339,59357:37372,59358:37365,59359:37366,59360:37406,59361:37375,59362:37396,59363:37420,59364:37397,59365:37393,59366:37470,59367:37463,59368:37445,59369:37449,59370:37476,59371:37448,59372:37525,59373:37439,59374:37451,59375:37456,59376:37532,59377:37526,59378:37523,59379:37531,59380:37466,59381:37583,59382:37561,59383:37559,59384:37609,59385:37647,59386:37626,59387:37700,59388:37678,59456:37657,59457:37666,59458:37658,59459:37667,59460:37690,59461:37685,59462:37691,59463:37724,59464:37728,59465:37756,59466:37742,59467:37718,59468:37808,59469:37804,59470:37805,59471:37780,59472:37817,59473:37846,59474:37847,59475:37864,59476:37861,59477:37848,59478:37827,59479:37853,59480:37840,59481:37832,59482:37860,59483:37914,59484:37908,59485:37907,59486:37891,59487:37895,59488:37904,59489:37942,59490:37931,59491:37941,59492:37921,59493:37946,59494:37953,59495:37970,59496:37956,59497:37979,59498:37984,59499:37986,59500:37982,59501:37994,59502:37417,59503:38e3,59504:38005,59505:38007,59506:38013,59507:37978,59508:38012,59509:38014,59510:38017,59511:38015,59512:38274,59513:38279,59514:38282,59515:38292,59516:38294,59517:38296,59518:38297,59520:38304,59521:38312,59522:38311,59523:38317,59524:38332,59525:38331,59526:38329,59527:38334,59528:38346,59529:28662,59530:38339,59531:38349,59532:38348,59533:38357,59534:38356,59535:38358,59536:38364,59537:38369,59538:38373,59539:38370,59540:38433,59541:38440,59542:38446,59543:38447,59544:38466,59545:38476,59546:38479,59547:38475,59548:38519,59549:38492,59550:38494,59551:38493,59552:38495,59553:38502,59554:38514,59555:38508,59556:38541,59557:38552,59558:38549,59559:38551,59560:38570,59561:38567,59562:38577,59563:38578,59564:38576,59565:38580,59566:38582,59567:38584,59568:38585,59569:38606,59570:38603,59571:38601,59572:38605,59573:35149,59574:38620,59575:38669,59576:38613,59577:38649,59578:38660,59579:38662,59580:38664,59581:38675,59582:38670,59583:38673,59584:38671,59585:38678,59586:38681,59587:38692,59588:38698,59589:38704,59590:38713,59591:38717,59592:38718,59593:38724,59594:38726,59595:38728,59596:38722,59597:38729,59598:38748,59599:38752,59600:38756,59601:38758,59602:38760,59603:21202,59604:38763,59605:38769,59606:38777,59607:38789,59608:38780,59609:38785,59610:38778,59611:38790,59612:38795,59613:38799,59614:38800,59615:38812,59616:38824,59617:38822,59618:38819,59619:38835,59620:38836,59621:38851,59622:38854,59623:38856,59624:38859,59625:38876,59626:38893,59627:40783,59628:38898,59629:31455,59630:38902,59631:38901,59632:38927,59633:38924,59634:38968,59635:38948,59636:38945,59637:38967,59638:38973,59639:38982,59640:38991,59641:38987,59642:39019,59643:39023,59644:39024,59712:39025,59713:39028,59714:39027,59715:39082,59716:39087,59717:39089,59718:39094,59719:39108,59720:39107,59721:39110,59722:39145,59723:39147,59724:39171,59725:39177,59726:39186,59727:39188,59728:39192,59729:39201,59730:39197,59731:39198,59732:39204,59733:39200,59734:39212,59735:39214,59736:39229,59737:39230,59738:39234,59739:39241,59740:39237,59741:39248,59742:39243,59743:39249,59744:39250,59745:39244,59746:39253,59747:39319,59748:39320,59749:39333,59750:39341,59751:39342,59752:39356,59753:39391,59754:39387,59755:39389,59756:39384,59757:39377,59758:39405,59759:39406,59760:39409,59761:39410,59762:39419,59763:39416,59764:39425,59765:39439,59766:39429,59767:39394,59768:39449,59769:39467,59770:39479,59771:39493,59772:39490,59773:39488,59774:39491,59776:39486,59777:39509,59778:39501,59779:39515,59780:39511,59781:39519,59782:39522,59783:39525,59784:39524,59785:39529,59786:39531,59787:39530,59788:39597,59789:39600,59790:39612,59791:39616,59792:39631,59793:39633,59794:39635,59795:39636,59796:39646,59797:39647,59798:39650,59799:39651,59800:39654,59801:39663,59802:39659,59803:39662,59804:39668,59805:39665,59806:39671,59807:39675,59808:39686,59809:39704,59810:39706,59811:39711,59812:39714,59813:39715,59814:39717,59815:39719,59816:39720,59817:39721,59818:39722,59819:39726,59820:39727,59821:39730,59822:39748,59823:39747,59824:39759,59825:39757,59826:39758,59827:39761,59828:39768,59829:39796,59830:39827,59831:39811,59832:39825,59833:39830,59834:39831,59835:39839,59836:39840,59837:39848,59838:39860,59839:39872,59840:39882,59841:39865,59842:39878,59843:39887,59844:39889,59845:39890,59846:39907,59847:39906,59848:39908,59849:39892,59850:39905,59851:39994,59852:39922,59853:39921,59854:39920,59855:39957,59856:39956,59857:39945,59858:39955,59859:39948,59860:39942,59861:39944,59862:39954,59863:39946,59864:39940,59865:39982,59866:39963,59867:39973,59868:39972,59869:39969,59870:39984,59871:40007,59872:39986,59873:40006,59874:39998,59875:40026,59876:40032,59877:40039,59878:40054,59879:40056,59880:40167,59881:40172,59882:40176,59883:40201,59884:40200,59885:40171,59886:40195,59887:40198,59888:40234,59889:40230,59890:40367,59891:40227,59892:40223,59893:40260,59894:40213,59895:40210,59896:40257,59897:40255,59898:40254,59899:40262,59900:40264,59968:40285,59969:40286,59970:40292,59971:40273,59972:40272,59973:40281,59974:40306,59975:40329,59976:40327,59977:40363,59978:40303,59979:40314,59980:40346,59981:40356,59982:40361,59983:40370,59984:40388,59985:40385,59986:40379,59987:40376,59988:40378,59989:40390,59990:40399,59991:40386,59992:40409,59993:40403,59994:40440,59995:40422,59996:40429,59997:40431,59998:40445,59999:40474,6e4:40475,60001:40478,60002:40565,60003:40569,60004:40573,60005:40577,60006:40584,60007:40587,60008:40588,60009:40594,60010:40597,60011:40593,60012:40605,60013:40613,60014:40617,60015:40632,60016:40618,60017:40621,60018:38753,60019:40652,60020:40654,60021:40655,60022:40656,60023:40660,60024:40668,60025:40670,60026:40669,60027:40672,60028:40677,60029:40680,60030:40687,60032:40692,60033:40694,60034:40695,60035:40697,60036:40699,60037:40700,60038:40701,60039:40711,60040:40712,60041:30391,60042:40725,60043:40737,60044:40748,60045:40766,60046:40778,60047:40786,60048:40788,60049:40803,60050:40799,60051:40800,60052:40801,60053:40806,60054:40807,60055:40812,60056:40810,60057:40823,60058:40818,60059:40822,60060:40853,60061:40860,60062:40864,60063:22575,60064:27079,60065:36953,60066:29796,60067:20956,60068:29081}},function(o,e,r){"use strict";Object.defineProperty(e,"__esModule",{value:!0});var t=r(1),c=r(2);e.decode=function(o,e){var r=new Uint8ClampedArray(o.length);r.set(o);for(var s=new t.default(285,256,0),a=new c.default(s,r),n=new Uint8ClampedArray(e),d=!1,l=0;l<e;l++){var i=a.evaluateAt(s.exp(l+s.generatorBase));n[n.length-1-l]=i,0!==i&&(d=!0)}if(!d)return r;var B=new c.default(s,n),k=function(o,e,r,t){var c;e.degree()<r.degree()&&(e=(c=[r,e])[0],r=c[1]);for(var s=e,a=r,n=o.zero,d=o.one;a.degree()>=t/2;){var l=s,i=n;if(n=d,(s=a).isZero())return null;a=l;for(var B=o.zero,k=s.getCoefficient(s.degree()),u=o.inverse(k);a.degree()>=s.degree()&&!a.isZero();){var C=a.degree()-s.degree(),m=o.multiply(a.getCoefficient(a.degree()),u);B=B.addOrSubtract(o.buildMonomial(C,m)),a=a.addOrSubtract(s.multiplyByMonomial(C,m))}if(d=B.multiplyPoly(n).addOrSubtract(i),a.degree()>=s.degree())return null}var f=d.getCoefficient(0);if(0===f)return null;var w=o.inverse(f);return[d.multiply(w),a.multiply(w)]}(s,s.buildMonomial(e,1),B,e);if(null===k)return null;var u=function(o,e){var r=e.degree();if(1===r)return[e.getCoefficient(1)];for(var t=new Array(r),c=0,s=1;s<o.size&&c<r;s++)0===e.evaluateAt(s)&&(t[c]=o.inverse(s),c++);return c!==r?null:t}(s,k[0]);if(null==u)return null;for(var C=function(o,e,r){for(var c=r.length,s=new Array(c),a=0;a<c;a++){for(var n=o.inverse(r[a]),d=1,l=0;l<c;l++)a!==l&&(d=o.multiply(d,t.addOrSubtractGF(1,o.multiply(r[l],n))));s[a]=o.multiply(e.evaluateAt(n),o.inverse(d)),0!==o.generatorBase&&(s[a]=o.multiply(s[a],n))}return s}(s,k[1],u),m=0;m<u.length;m++){var f=r.length-1-s.log(u[m]);if(f<0)return null;r[f]=t.addOrSubtractGF(r[f],C[m])}return r}},function(o,e,r){"use strict";Object.defineProperty(e,"__esModule",{value:!0}),e.VERSIONS=[{infoBits:null,versionNumber:1,alignmentPatternCenters:[],errorCorrectionLevels:[{ecCodewordsPerBlock:7,ecBlocks:[{numBlocks:1,dataCodewordsPerBlock:19}]},{ecCodewordsPerBlock:10,ecBlocks:[{numBlocks:1,dataCodewordsPerBlock:16}]},{ecCodewordsPerBlock:13,ecBlocks:[{numBlocks:1,dataCodewordsPerBlock:13}]},{ecCodewordsPerBlock:17,ecBlocks:[{numBlocks:1,dataCodewordsPerBlock:9}]}]},{infoBits:null,versionNumber:2,alignmentPatternCenters:[6,18],errorCorrectionLevels:[{ecCodewordsPerBlock:10,ecBlocks:[{numBlocks:1,dataCodewordsPerBlock:34}]},{ecCodewordsPerBlock:16,ecBlocks:[{numBlocks:1,dataCodewordsPerBlock:28}]},{ecCodewordsPerBlock:22,ecBlocks:[{numBlocks:1,dataCodewordsPerBlock:22}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:1,dataCodewordsPerBlock:16}]}]},{infoBits:null,versionNumber:3,alignmentPatternCenters:[6,22],errorCorrectionLevels:[{ecCodewordsPerBlock:15,ecBlocks:[{numBlocks:1,dataCodewordsPerBlock:55}]},{ecCodewordsPerBlock:26,ecBlocks:[{numBlocks:1,dataCodewordsPerBlock:44}]},{ecCodewordsPerBlock:18,ecBlocks:[{numBlocks:2,dataCodewordsPerBlock:17}]},{ecCodewordsPerBlock:22,ecBlocks:[{numBlocks:2,dataCodewordsPerBlock:13}]}]},{infoBits:null,versionNumber:4,alignmentPatternCenters:[6,26],errorCorrectionLevels:[{ecCodewordsPerBlock:20,ecBlocks:[{numBlocks:1,dataCodewordsPerBlock:80}]},{ecCodewordsPerBlock:18,ecBlocks:[{numBlocks:2,dataCodewordsPerBlock:32}]},{ecCodewordsPerBlock:26,ecBlocks:[{numBlocks:2,dataCodewordsPerBlock:24}]},{ecCodewordsPerBlock:16,ecBlocks:[{numBlocks:4,dataCodewordsPerBlock:9}]}]},{infoBits:null,versionNumber:5,alignmentPatternCenters:[6,30],errorCorrectionLevels:[{ecCodewordsPerBlock:26,ecBlocks:[{numBlocks:1,dataCodewordsPerBlock:108}]},{ecCodewordsPerBlock:24,ecBlocks:[{numBlocks:2,dataCodewordsPerBlock:43}]},{ecCodewordsPerBlock:18,ecBlocks:[{numBlocks:2,dataCodewordsPerBlock:15},{numBlocks:2,dataCodewordsPerBlock:16}]},{ecCodewordsPerBlock:22,ecBlocks:[{numBlocks:2,dataCodewordsPerBlock:11},{numBlocks:2,dataCodewordsPerBlock:12}]}]},{infoBits:null,versionNumber:6,alignmentPatternCenters:[6,34],errorCorrectionLevels:[{ecCodewordsPerBlock:18,ecBlocks:[{numBlocks:2,dataCodewordsPerBlock:68}]},{ecCodewordsPerBlock:16,ecBlocks:[{numBlocks:4,dataCodewordsPerBlock:27}]},{ecCodewordsPerBlock:24,ecBlocks:[{numBlocks:4,dataCodewordsPerBlock:19}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:4,dataCodewordsPerBlock:15}]}]},{infoBits:31892,versionNumber:7,alignmentPatternCenters:[6,22,38],errorCorrectionLevels:[{ecCodewordsPerBlock:20,ecBlocks:[{numBlocks:2,dataCodewordsPerBlock:78}]},{ecCodewordsPerBlock:18,ecBlocks:[{numBlocks:4,dataCodewordsPerBlock:31}]},{ecCodewordsPerBlock:18,ecBlocks:[{numBlocks:2,dataCodewordsPerBlock:14},{numBlocks:4,dataCodewordsPerBlock:15}]},{ecCodewordsPerBlock:26,ecBlocks:[{numBlocks:4,dataCodewordsPerBlock:13},{numBlocks:1,dataCodewordsPerBlock:14}]}]},{infoBits:34236,versionNumber:8,alignmentPatternCenters:[6,24,42],errorCorrectionLevels:[{ecCodewordsPerBlock:24,ecBlocks:[{numBlocks:2,dataCodewordsPerBlock:97}]},{ecCodewordsPerBlock:22,ecBlocks:[{numBlocks:2,dataCodewordsPerBlock:38},{numBlocks:2,dataCodewordsPerBlock:39}]},{ecCodewordsPerBlock:22,ecBlocks:[{numBlocks:4,dataCodewordsPerBlock:18},{numBlocks:2,dataCodewordsPerBlock:19}]},{ecCodewordsPerBlock:26,ecBlocks:[{numBlocks:4,dataCodewordsPerBlock:14},{numBlocks:2,dataCodewordsPerBlock:15}]}]},{infoBits:39577,versionNumber:9,alignmentPatternCenters:[6,26,46],errorCorrectionLevels:[{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:2,dataCodewordsPerBlock:116}]},{ecCodewordsPerBlock:22,ecBlocks:[{numBlocks:3,dataCodewordsPerBlock:36},{numBlocks:2,dataCodewordsPerBlock:37}]},{ecCodewordsPerBlock:20,ecBlocks:[{numBlocks:4,dataCodewordsPerBlock:16},{numBlocks:4,dataCodewordsPerBlock:17}]},{ecCodewordsPerBlock:24,ecBlocks:[{numBlocks:4,dataCodewordsPerBlock:12},{numBlocks:4,dataCodewordsPerBlock:13}]}]},{infoBits:42195,versionNumber:10,alignmentPatternCenters:[6,28,50],errorCorrectionLevels:[{ecCodewordsPerBlock:18,ecBlocks:[{numBlocks:2,dataCodewordsPerBlock:68},{numBlocks:2,dataCodewordsPerBlock:69}]},{ecCodewordsPerBlock:26,ecBlocks:[{numBlocks:4,dataCodewordsPerBlock:43},{numBlocks:1,dataCodewordsPerBlock:44}]},{ecCodewordsPerBlock:24,ecBlocks:[{numBlocks:6,dataCodewordsPerBlock:19},{numBlocks:2,dataCodewordsPerBlock:20}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:6,dataCodewordsPerBlock:15},{numBlocks:2,dataCodewordsPerBlock:16}]}]},{infoBits:48118,versionNumber:11,alignmentPatternCenters:[6,30,54],errorCorrectionLevels:[{ecCodewordsPerBlock:20,ecBlocks:[{numBlocks:4,dataCodewordsPerBlock:81}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:1,dataCodewordsPerBlock:50},{numBlocks:4,dataCodewordsPerBlock:51}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:4,dataCodewordsPerBlock:22},{numBlocks:4,dataCodewordsPerBlock:23}]},{ecCodewordsPerBlock:24,ecBlocks:[{numBlocks:3,dataCodewordsPerBlock:12},{numBlocks:8,dataCodewordsPerBlock:13}]}]},{infoBits:51042,versionNumber:12,alignmentPatternCenters:[6,32,58],errorCorrectionLevels:[{ecCodewordsPerBlock:24,ecBlocks:[{numBlocks:2,dataCodewordsPerBlock:92},{numBlocks:2,dataCodewordsPerBlock:93}]},{ecCodewordsPerBlock:22,ecBlocks:[{numBlocks:6,dataCodewordsPerBlock:36},{numBlocks:2,dataCodewordsPerBlock:37}]},{ecCodewordsPerBlock:26,ecBlocks:[{numBlocks:4,dataCodewordsPerBlock:20},{numBlocks:6,dataCodewordsPerBlock:21}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:7,dataCodewordsPerBlock:14},{numBlocks:4,dataCodewordsPerBlock:15}]}]},{infoBits:55367,versionNumber:13,alignmentPatternCenters:[6,34,62],errorCorrectionLevels:[{ecCodewordsPerBlock:26,ecBlocks:[{numBlocks:4,dataCodewordsPerBlock:107}]},{ecCodewordsPerBlock:22,ecBlocks:[{numBlocks:8,dataCodewordsPerBlock:37},{numBlocks:1,dataCodewordsPerBlock:38}]},{ecCodewordsPerBlock:24,ecBlocks:[{numBlocks:8,dataCodewordsPerBlock:20},{numBlocks:4,dataCodewordsPerBlock:21}]},{ecCodewordsPerBlock:22,ecBlocks:[{numBlocks:12,dataCodewordsPerBlock:11},{numBlocks:4,dataCodewordsPerBlock:12}]}]},{infoBits:58893,versionNumber:14,alignmentPatternCenters:[6,26,46,66],errorCorrectionLevels:[{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:3,dataCodewordsPerBlock:115},{numBlocks:1,dataCodewordsPerBlock:116}]},{ecCodewordsPerBlock:24,ecBlocks:[{numBlocks:4,dataCodewordsPerBlock:40},{numBlocks:5,dataCodewordsPerBlock:41}]},{ecCodewordsPerBlock:20,ecBlocks:[{numBlocks:11,dataCodewordsPerBlock:16},{numBlocks:5,dataCodewordsPerBlock:17}]},{ecCodewordsPerBlock:24,ecBlocks:[{numBlocks:11,dataCodewordsPerBlock:12},{numBlocks:5,dataCodewordsPerBlock:13}]}]},{infoBits:63784,versionNumber:15,alignmentPatternCenters:[6,26,48,70],errorCorrectionLevels:[{ecCodewordsPerBlock:22,ecBlocks:[{numBlocks:5,dataCodewordsPerBlock:87},{numBlocks:1,dataCodewordsPerBlock:88}]},{ecCodewordsPerBlock:24,ecBlocks:[{numBlocks:5,dataCodewordsPerBlock:41},{numBlocks:5,dataCodewordsPerBlock:42}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:5,dataCodewordsPerBlock:24},{numBlocks:7,dataCodewordsPerBlock:25}]},{ecCodewordsPerBlock:24,ecBlocks:[{numBlocks:11,dataCodewordsPerBlock:12},{numBlocks:7,dataCodewordsPerBlock:13}]}]},{infoBits:68472,versionNumber:16,alignmentPatternCenters:[6,26,50,74],errorCorrectionLevels:[{ecCodewordsPerBlock:24,ecBlocks:[{numBlocks:5,dataCodewordsPerBlock:98},{numBlocks:1,dataCodewordsPerBlock:99}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:7,dataCodewordsPerBlock:45},{numBlocks:3,dataCodewordsPerBlock:46}]},{ecCodewordsPerBlock:24,ecBlocks:[{numBlocks:15,dataCodewordsPerBlock:19},{numBlocks:2,dataCodewordsPerBlock:20}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:3,dataCodewordsPerBlock:15},{numBlocks:13,dataCodewordsPerBlock:16}]}]},{infoBits:70749,versionNumber:17,alignmentPatternCenters:[6,30,54,78],errorCorrectionLevels:[{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:1,dataCodewordsPerBlock:107},{numBlocks:5,dataCodewordsPerBlock:108}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:10,dataCodewordsPerBlock:46},{numBlocks:1,dataCodewordsPerBlock:47}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:1,dataCodewordsPerBlock:22},{numBlocks:15,dataCodewordsPerBlock:23}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:2,dataCodewordsPerBlock:14},{numBlocks:17,dataCodewordsPerBlock:15}]}]},{infoBits:76311,versionNumber:18,alignmentPatternCenters:[6,30,56,82],errorCorrectionLevels:[{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:5,dataCodewordsPerBlock:120},{numBlocks:1,dataCodewordsPerBlock:121}]},{ecCodewordsPerBlock:26,ecBlocks:[{numBlocks:9,dataCodewordsPerBlock:43},{numBlocks:4,dataCodewordsPerBlock:44}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:17,dataCodewordsPerBlock:22},{numBlocks:1,dataCodewordsPerBlock:23}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:2,dataCodewordsPerBlock:14},{numBlocks:19,dataCodewordsPerBlock:15}]}]},{infoBits:79154,versionNumber:19,alignmentPatternCenters:[6,30,58,86],errorCorrectionLevels:[{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:3,dataCodewordsPerBlock:113},{numBlocks:4,dataCodewordsPerBlock:114}]},{ecCodewordsPerBlock:26,ecBlocks:[{numBlocks:3,dataCodewordsPerBlock:44},{numBlocks:11,dataCodewordsPerBlock:45}]},{ecCodewordsPerBlock:26,ecBlocks:[{numBlocks:17,dataCodewordsPerBlock:21},{numBlocks:4,dataCodewordsPerBlock:22}]},{ecCodewordsPerBlock:26,ecBlocks:[{numBlocks:9,dataCodewordsPerBlock:13},{numBlocks:16,dataCodewordsPerBlock:14}]}]},{infoBits:84390,versionNumber:20,alignmentPatternCenters:[6,34,62,90],errorCorrectionLevels:[{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:3,dataCodewordsPerBlock:107},{numBlocks:5,dataCodewordsPerBlock:108}]},{ecCodewordsPerBlock:26,ecBlocks:[{numBlocks:3,dataCodewordsPerBlock:41},{numBlocks:13,dataCodewordsPerBlock:42}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:15,dataCodewordsPerBlock:24},{numBlocks:5,dataCodewordsPerBlock:25}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:15,dataCodewordsPerBlock:15},{numBlocks:10,dataCodewordsPerBlock:16}]}]},{infoBits:87683,versionNumber:21,alignmentPatternCenters:[6,28,50,72,94],errorCorrectionLevels:[{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:4,dataCodewordsPerBlock:116},{numBlocks:4,dataCodewordsPerBlock:117}]},{ecCodewordsPerBlock:26,ecBlocks:[{numBlocks:17,dataCodewordsPerBlock:42}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:17,dataCodewordsPerBlock:22},{numBlocks:6,dataCodewordsPerBlock:23}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:19,dataCodewordsPerBlock:16},{numBlocks:6,dataCodewordsPerBlock:17}]}]},{infoBits:92361,versionNumber:22,alignmentPatternCenters:[6,26,50,74,98],errorCorrectionLevels:[{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:2,dataCodewordsPerBlock:111},{numBlocks:7,dataCodewordsPerBlock:112}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:17,dataCodewordsPerBlock:46}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:7,dataCodewordsPerBlock:24},{numBlocks:16,dataCodewordsPerBlock:25}]},{ecCodewordsPerBlock:24,ecBlocks:[{numBlocks:34,dataCodewordsPerBlock:13}]}]},{infoBits:96236,versionNumber:23,alignmentPatternCenters:[6,30,54,74,102],errorCorrectionLevels:[{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:4,dataCodewordsPerBlock:121},{numBlocks:5,dataCodewordsPerBlock:122}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:4,dataCodewordsPerBlock:47},{numBlocks:14,dataCodewordsPerBlock:48}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:11,dataCodewordsPerBlock:24},{numBlocks:14,dataCodewordsPerBlock:25}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:16,dataCodewordsPerBlock:15},{numBlocks:14,dataCodewordsPerBlock:16}]}]},{infoBits:102084,versionNumber:24,alignmentPatternCenters:[6,28,54,80,106],errorCorrectionLevels:[{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:6,dataCodewordsPerBlock:117},{numBlocks:4,dataCodewordsPerBlock:118}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:6,dataCodewordsPerBlock:45},{numBlocks:14,dataCodewordsPerBlock:46}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:11,dataCodewordsPerBlock:24},{numBlocks:16,dataCodewordsPerBlock:25}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:30,dataCodewordsPerBlock:16},{numBlocks:2,dataCodewordsPerBlock:17}]}]},{infoBits:102881,versionNumber:25,alignmentPatternCenters:[6,32,58,84,110],errorCorrectionLevels:[{ecCodewordsPerBlock:26,ecBlocks:[{numBlocks:8,dataCodewordsPerBlock:106},{numBlocks:4,dataCodewordsPerBlock:107}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:8,dataCodewordsPerBlock:47},{numBlocks:13,dataCodewordsPerBlock:48}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:7,dataCodewordsPerBlock:24},{numBlocks:22,dataCodewordsPerBlock:25}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:22,dataCodewordsPerBlock:15},{numBlocks:13,dataCodewordsPerBlock:16}]}]},{infoBits:110507,versionNumber:26,alignmentPatternCenters:[6,30,58,86,114],errorCorrectionLevels:[{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:10,dataCodewordsPerBlock:114},{numBlocks:2,dataCodewordsPerBlock:115}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:19,dataCodewordsPerBlock:46},{numBlocks:4,dataCodewordsPerBlock:47}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:28,dataCodewordsPerBlock:22},{numBlocks:6,dataCodewordsPerBlock:23}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:33,dataCodewordsPerBlock:16},{numBlocks:4,dataCodewordsPerBlock:17}]}]},{infoBits:110734,versionNumber:27,alignmentPatternCenters:[6,34,62,90,118],errorCorrectionLevels:[{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:8,dataCodewordsPerBlock:122},{numBlocks:4,dataCodewordsPerBlock:123}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:22,dataCodewordsPerBlock:45},{numBlocks:3,dataCodewordsPerBlock:46}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:8,dataCodewordsPerBlock:23},{numBlocks:26,dataCodewordsPerBlock:24}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:12,dataCodewordsPerBlock:15},{numBlocks:28,dataCodewordsPerBlock:16}]}]},{infoBits:117786,versionNumber:28,alignmentPatternCenters:[6,26,50,74,98,122],errorCorrectionLevels:[{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:3,dataCodewordsPerBlock:117},{numBlocks:10,dataCodewordsPerBlock:118}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:3,dataCodewordsPerBlock:45},{numBlocks:23,dataCodewordsPerBlock:46}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:4,dataCodewordsPerBlock:24},{numBlocks:31,dataCodewordsPerBlock:25}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:11,dataCodewordsPerBlock:15},{numBlocks:31,dataCodewordsPerBlock:16}]}]},{infoBits:119615,versionNumber:29,alignmentPatternCenters:[6,30,54,78,102,126],errorCorrectionLevels:[{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:7,dataCodewordsPerBlock:116},{numBlocks:7,dataCodewordsPerBlock:117}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:21,dataCodewordsPerBlock:45},{numBlocks:7,dataCodewordsPerBlock:46}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:1,dataCodewordsPerBlock:23},{numBlocks:37,dataCodewordsPerBlock:24}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:19,dataCodewordsPerBlock:15},{numBlocks:26,dataCodewordsPerBlock:16}]}]},{infoBits:126325,versionNumber:30,alignmentPatternCenters:[6,26,52,78,104,130],errorCorrectionLevels:[{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:5,dataCodewordsPerBlock:115},{numBlocks:10,dataCodewordsPerBlock:116}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:19,dataCodewordsPerBlock:47},{numBlocks:10,dataCodewordsPerBlock:48}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:15,dataCodewordsPerBlock:24},{numBlocks:25,dataCodewordsPerBlock:25}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:23,dataCodewordsPerBlock:15},{numBlocks:25,dataCodewordsPerBlock:16}]}]},{infoBits:127568,versionNumber:31,alignmentPatternCenters:[6,30,56,82,108,134],errorCorrectionLevels:[{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:13,dataCodewordsPerBlock:115},{numBlocks:3,dataCodewordsPerBlock:116}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:2,dataCodewordsPerBlock:46},{numBlocks:29,dataCodewordsPerBlock:47}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:42,dataCodewordsPerBlock:24},{numBlocks:1,dataCodewordsPerBlock:25}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:23,dataCodewordsPerBlock:15},{numBlocks:28,dataCodewordsPerBlock:16}]}]},{infoBits:133589,versionNumber:32,alignmentPatternCenters:[6,34,60,86,112,138],errorCorrectionLevels:[{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:17,dataCodewordsPerBlock:115}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:10,dataCodewordsPerBlock:46},{numBlocks:23,dataCodewordsPerBlock:47}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:10,dataCodewordsPerBlock:24},{numBlocks:35,dataCodewordsPerBlock:25}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:19,dataCodewordsPerBlock:15},{numBlocks:35,dataCodewordsPerBlock:16}]}]},{infoBits:136944,versionNumber:33,alignmentPatternCenters:[6,30,58,86,114,142],errorCorrectionLevels:[{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:17,dataCodewordsPerBlock:115},{numBlocks:1,dataCodewordsPerBlock:116}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:14,dataCodewordsPerBlock:46},{numBlocks:21,dataCodewordsPerBlock:47}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:29,dataCodewordsPerBlock:24},{numBlocks:19,dataCodewordsPerBlock:25}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:11,dataCodewordsPerBlock:15},{numBlocks:46,dataCodewordsPerBlock:16}]}]},{infoBits:141498,versionNumber:34,alignmentPatternCenters:[6,34,62,90,118,146],errorCorrectionLevels:[{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:13,dataCodewordsPerBlock:115},{numBlocks:6,dataCodewordsPerBlock:116}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:14,dataCodewordsPerBlock:46},{numBlocks:23,dataCodewordsPerBlock:47}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:44,dataCodewordsPerBlock:24},{numBlocks:7,dataCodewordsPerBlock:25}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:59,dataCodewordsPerBlock:16},{numBlocks:1,dataCodewordsPerBlock:17}]}]},{infoBits:145311,versionNumber:35,alignmentPatternCenters:[6,30,54,78,102,126,150],errorCorrectionLevels:[{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:12,dataCodewordsPerBlock:121},{numBlocks:7,dataCodewordsPerBlock:122}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:12,dataCodewordsPerBlock:47},{numBlocks:26,dataCodewordsPerBlock:48}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:39,dataCodewordsPerBlock:24},{numBlocks:14,dataCodewordsPerBlock:25}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:22,dataCodewordsPerBlock:15},{numBlocks:41,dataCodewordsPerBlock:16}]}]},{infoBits:150283,versionNumber:36,alignmentPatternCenters:[6,24,50,76,102,128,154],errorCorrectionLevels:[{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:6,dataCodewordsPerBlock:121},{numBlocks:14,dataCodewordsPerBlock:122}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:6,dataCodewordsPerBlock:47},{numBlocks:34,dataCodewordsPerBlock:48}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:46,dataCodewordsPerBlock:24},{numBlocks:10,dataCodewordsPerBlock:25}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:2,dataCodewordsPerBlock:15},{numBlocks:64,dataCodewordsPerBlock:16}]}]},{infoBits:152622,versionNumber:37,alignmentPatternCenters:[6,28,54,80,106,132,158],errorCorrectionLevels:[{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:17,dataCodewordsPerBlock:122},{numBlocks:4,dataCodewordsPerBlock:123}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:29,dataCodewordsPerBlock:46},{numBlocks:14,dataCodewordsPerBlock:47}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:49,dataCodewordsPerBlock:24},{numBlocks:10,dataCodewordsPerBlock:25}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:24,dataCodewordsPerBlock:15},{numBlocks:46,dataCodewordsPerBlock:16}]}]},{infoBits:158308,versionNumber:38,alignmentPatternCenters:[6,32,58,84,110,136,162],errorCorrectionLevels:[{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:4,dataCodewordsPerBlock:122},{numBlocks:18,dataCodewordsPerBlock:123}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:13,dataCodewordsPerBlock:46},{numBlocks:32,dataCodewordsPerBlock:47}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:48,dataCodewordsPerBlock:24},{numBlocks:14,dataCodewordsPerBlock:25}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:42,dataCodewordsPerBlock:15},{numBlocks:32,dataCodewordsPerBlock:16}]}]},{infoBits:161089,versionNumber:39,alignmentPatternCenters:[6,26,54,82,110,138,166],errorCorrectionLevels:[{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:20,dataCodewordsPerBlock:117},{numBlocks:4,dataCodewordsPerBlock:118}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:40,dataCodewordsPerBlock:47},{numBlocks:7,dataCodewordsPerBlock:48}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:43,dataCodewordsPerBlock:24},{numBlocks:22,dataCodewordsPerBlock:25}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:10,dataCodewordsPerBlock:15},{numBlocks:67,dataCodewordsPerBlock:16}]}]},{infoBits:167017,versionNumber:40,alignmentPatternCenters:[6,30,58,86,114,142,170],errorCorrectionLevels:[{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:19,dataCodewordsPerBlock:118},{numBlocks:6,dataCodewordsPerBlock:119}]},{ecCodewordsPerBlock:28,ecBlocks:[{numBlocks:18,dataCodewordsPerBlock:47},{numBlocks:31,dataCodewordsPerBlock:48}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:34,dataCodewordsPerBlock:24},{numBlocks:34,dataCodewordsPerBlock:25}]},{ecCodewordsPerBlock:30,ecBlocks:[{numBlocks:20,dataCodewordsPerBlock:15},{numBlocks:61,dataCodewordsPerBlock:16}]}]}]},function(o,e,r){"use strict";Object.defineProperty(e,"__esModule",{value:!0});var t=r(0);function c(o,e,r,t){var c=o.x-e.x+r.x-t.x,s=o.y-e.y+r.y-t.y;if(0===c&&0===s)return{a11:e.x-o.x,a12:e.y-o.y,a13:0,a21:r.x-e.x,a22:r.y-e.y,a23:0,a31:o.x,a32:o.y,a33:1};var a=e.x-r.x,n=t.x-r.x,d=e.y-r.y,l=t.y-r.y,i=a*l-n*d,B=(c*l-n*s)/i,k=(a*s-c*d)/i;return{a11:e.x-o.x+B*e.x,a12:e.y-o.y+B*e.y,a13:B,a21:t.x-o.x+k*t.x,a22:t.y-o.y+k*t.y,a23:k,a31:o.x,a32:o.y,a33:1}}e.extract=function(o,e){for(var r,s,a=function(o,e,r,t){var s=c(o,e,r,t);return{a11:s.a22*s.a33-s.a23*s.a32,a12:s.a13*s.a32-s.a12*s.a33,a13:s.a12*s.a23-s.a13*s.a22,a21:s.a23*s.a31-s.a21*s.a33,a22:s.a11*s.a33-s.a13*s.a31,a23:s.a13*s.a21-s.a11*s.a23,a31:s.a21*s.a32-s.a22*s.a31,a32:s.a12*s.a31-s.a11*s.a32,a33:s.a11*s.a22-s.a12*s.a21}}({x:3.5,y:3.5},{x:e.dimension-3.5,y:3.5},{x:e.dimension-6.5,y:e.dimension-6.5},{x:3.5,y:e.dimension-3.5}),n=c(e.topLeft,e.topRight,e.alignmentPattern,e.bottomLeft),d=(s=a,{a11:(r=n).a11*s.a11+r.a21*s.a12+r.a31*s.a13,a12:r.a12*s.a11+r.a22*s.a12+r.a32*s.a13,a13:r.a13*s.a11+r.a23*s.a12+r.a33*s.a13,a21:r.a11*s.a21+r.a21*s.a22+r.a31*s.a23,a22:r.a12*s.a21+r.a22*s.a22+r.a32*s.a23,a23:r.a13*s.a21+r.a23*s.a22+r.a33*s.a23,a31:r.a11*s.a31+r.a21*s.a32+r.a31*s.a33,a32:r.a12*s.a31+r.a22*s.a32+r.a32*s.a33,a33:r.a13*s.a31+r.a23*s.a32+r.a33*s.a33}),l=t.BitMatrix.createEmpty(e.dimension,e.dimension),i=function(o,e){var r=d.a13*o+d.a23*e+d.a33;return{x:(d.a11*o+d.a21*e+d.a31)/r,y:(d.a12*o+d.a22*e+d.a32)/r}},B=0;B<e.dimension;B++)for(var k=0;k<e.dimension;k++){var u=i(k+.5,B+.5);l.set(k,B,o.get(Math.floor(u.x),Math.floor(u.y)))}return{matrix:l,mappingFunction:i}}},function(o,e,r){"use strict";Object.defineProperty(e,"__esModule",{value:!0});var t=function(o,e){return Math.sqrt(Math.pow(e.x-o.x,2)+Math.pow(e.y-o.y,2))};function c(o){return o.reduce((function(o,e){return o+e}))}function s(o,e,r,c){var s,a,n,d,l=[{x:Math.floor(o.x),y:Math.floor(o.y)}],i=Math.abs(e.y-o.y)>Math.abs(e.x-o.x);i?(s=Math.floor(o.y),a=Math.floor(o.x),n=Math.floor(e.y),d=Math.floor(e.x)):(s=Math.floor(o.x),a=Math.floor(o.y),n=Math.floor(e.x),d=Math.floor(e.y));for(var B=Math.abs(n-s),k=Math.abs(d-a),u=Math.floor(-B/2),C=s<n?1:-1,m=a<d?1:-1,f=!0,w=s,P=a;w!==n+C;w+=C){var v=i?P:w,h=i?w:P;if(r.get(v,h)!==f&&(f=!f,l.push({x:v,y:h}),l.length===c+1))break;if((u+=k)>0){if(P===d)break;P+=m,u-=B}}for(var y=[],p=0;p<c;p++)l[p]&&l[p+1]?y.push(t(l[p],l[p+1])):y.push(0);return y}function a(o,e,r,t){var c,a=e.y-o.y,n=e.x-o.x,d=s(o,e,r,Math.ceil(t/2)),l=s(o,{x:o.x-n,y:o.y-a},r,Math.ceil(t/2)),i=d.shift()+l.shift()-1;return(c=l.concat(i)).concat.apply(c,d)}function n(o,e){var r=c(o)/c(e),t=0;return e.forEach((function(e,c){t+=Math.pow(o[c]-e*r,2)})),{averageSize:r,error:t}}function d(o,e,r){try{var t=a(o,{x:-1,y:o.y},r,e.length),c=a(o,{x:o.x,y:-1},r,e.length),s=a(o,{x:Math.max(0,o.x-o.y)-1,y:Math.max(0,o.y-o.x)-1},r,e.length),d=a(o,{x:Math.min(r.width,o.x+o.y)+1,y:Math.min(r.height,o.y+o.x)+1},r,e.length),l=n(t,e),i=n(c,e),B=n(s,e),k=n(d,e),u=Math.sqrt(l.error*l.error+i.error*i.error+B.error*B.error+k.error*k.error),C=(l.averageSize+i.averageSize+B.averageSize+k.averageSize)/4;return u+(Math.pow(l.averageSize-C,2)+Math.pow(i.averageSize-C,2)+Math.pow(B.averageSize-C,2)+Math.pow(k.averageSize-C,2))/C}catch(o){return 1/0}}function l(o,e){for(var r=Math.round(e.x);o.get(r,Math.round(e.y));)r--;for(var t=Math.round(e.x);o.get(t,Math.round(e.y));)t++;for(var c=(r+t)/2,s=Math.round(e.y);o.get(Math.round(c),s);)s--;for(var a=Math.round(e.y);o.get(Math.round(c),a);)a++;return{x:c,y:(s+a)/2}}function i(o,e,r,s,n){var l,i,B;try{l=function(o,e,r,s){var n=(c(a(o,r,s,5))/7+c(a(o,e,s,5))/7+c(a(r,o,s,5))/7+c(a(e,o,s,5))/7)/4;if(n<1)throw new Error("Invalid module size");var d=Math.round(t(o,e)/n),l=Math.round(t(o,r)/n),i=Math.floor((d+l)/2)+7;switch(i%4){case 0:i++;break;case 2:i--}return{dimension:i,moduleSize:n}}(s,r,n,o),i=l.dimension,B=l.moduleSize}catch(o){return null}var k=r.x-s.x+n.x,u=r.y-s.y+n.y,C=(t(s,n)+t(s,r))/2/B,m=1-3/C,f={x:s.x+m*(k-s.x),y:s.y+m*(u-s.y)},w=e.map((function(e){var r=(e.top.startX+e.top.endX+e.bottom.startX+e.bottom.endX)/4,s=(e.top.y+e.bottom.y+1)/2;if(o.get(Math.floor(r),Math.floor(s))){var a=[e.top.endX-e.top.startX,e.bottom.endX-e.bottom.startX,e.bottom.y-e.top.y+1];c(a);return{x:r,y:s,score:d({x:Math.floor(r),y:Math.floor(s)},[1,1,1],o)+t({x:r,y:s},f)}}})).filter((function(o){return!!o})).sort((function(o,e){return o.score-e.score}));return{alignmentPattern:C>=15&&w.length?w[0]:f,dimension:i}}e.locate=function(o){for(var e=[],r=[],s=[],a=[],n=function(t){for(var n=0,d=!1,l=[0,0,0,0,0],i=function(e){var s=o.get(e,t);if(s===d)n++;else{l=[l[1],l[2],l[3],l[4],n],n=1,d=s;var i=c(l)/7,B=Math.abs(l[0]-i)<i&&Math.abs(l[1]-i)<i&&Math.abs(l[2]-3*i)<3*i&&Math.abs(l[3]-i)<i&&Math.abs(l[4]-i)<i&&!s,k=c(l.slice(-3))/3,u=Math.abs(l[2]-k)<k&&Math.abs(l[3]-k)<k&&Math.abs(l[4]-k)<k&&s;if(B){var C=e-l[3]-l[4],m=C-l[2],f={startX:m,endX:C,y:t};(w=r.filter((function(o){return m>=o.bottom.startX&&m<=o.bottom.endX||C>=o.bottom.startX&&m<=o.bottom.endX||m<=o.bottom.startX&&C>=o.bottom.endX&&l[2]/(o.bottom.endX-o.bottom.startX)<1.5&&l[2]/(o.bottom.endX-o.bottom.startX)>.5}))).length>0?w[0].bottom=f:r.push({top:f,bottom:f})}if(u){var w,P=e-l[4],v=P-l[3];f={startX:v,y:t,endX:P};(w=a.filter((function(o){return v>=o.bottom.startX&&v<=o.bottom.endX||P>=o.bottom.startX&&v<=o.bottom.endX||v<=o.bottom.startX&&P>=o.bottom.endX&&l[2]/(o.bottom.endX-o.bottom.startX)<1.5&&l[2]/(o.bottom.endX-o.bottom.startX)>.5}))).length>0?w[0].bottom=f:a.push({top:f,bottom:f})}}},B=-1;B<=o.width;B++)i(B);e.push.apply(e,r.filter((function(o){return o.bottom.y!==t&&o.bottom.y-o.top.y>=2}))),r=r.filter((function(o){return o.bottom.y===t})),s.push.apply(s,a.filter((function(o){return o.bottom.y!==t}))),a=a.filter((function(o){return o.bottom.y===t}))},B=0;B<=o.height;B++)n(B);e.push.apply(e,r.filter((function(o){return o.bottom.y-o.top.y>=2}))),s.push.apply(s,a);var k=e.filter((function(o){return o.bottom.y-o.top.y>=2})).map((function(e){var r=(e.top.startX+e.top.endX+e.bottom.startX+e.bottom.endX)/4,t=(e.top.y+e.bottom.y+1)/2;if(o.get(Math.round(r),Math.round(t))){var s=[e.top.endX-e.top.startX,e.bottom.endX-e.bottom.startX,e.bottom.y-e.top.y+1],a=c(s)/s.length;return{score:d({x:Math.round(r),y:Math.round(t)},[1,1,3,1,1],o),x:r,y:t,size:a}}})).filter((function(o){return!!o})).sort((function(o,e){return o.score-e.score})).map((function(o,e,r){if(e>4)return null;var t=r.filter((function(o,r){return e!==r})).map((function(e){return{x:e.x,y:e.y,score:e.score+Math.pow(e.size-o.size,2)/o.size,size:e.size}})).sort((function(o,e){return o.score-e.score}));if(t.length<2)return null;var c=o.score+t[0].score+t[1].score;return{points:[o].concat(t.slice(0,2)),score:c}})).filter((function(o){return!!o})).sort((function(o,e){return o.score-e.score}));if(0===k.length)return null;var u=function(o,e,r){var c,s,a,n,d,l,i,B=t(o,e),k=t(e,r),u=t(o,r);return k>=B&&k>=u?(d=(c=[e,o,r])[0],l=c[1],i=c[2]):u>=k&&u>=B?(d=(s=[o,e,r])[0],l=s[1],i=s[2]):(d=(a=[o,r,e])[0],l=a[1],i=a[2]),(i.x-l.x)*(d.y-l.y)-(i.y-l.y)*(d.x-l.x)<0&&(d=(n=[i,d])[0],i=n[1]),{bottomLeft:d,topLeft:l,topRight:i}}(k[0].points[0],k[0].points[1],k[0].points[2]),C=u.topRight,m=u.topLeft,f=u.bottomLeft,w=i(o,s,C,m,f),P=[];w&&P.push({alignmentPattern:{x:w.alignmentPattern.x,y:w.alignmentPattern.y},bottomLeft:{x:f.x,y:f.y},dimension:w.dimension,topLeft:{x:m.x,y:m.y},topRight:{x:C.x,y:C.y}});var v=l(o,C),h=l(o,m),y=l(o,f),p=i(o,s,v,h,y);return p&&P.push({alignmentPattern:{x:p.alignmentPattern.x,y:p.alignmentPattern.y},bottomLeft:{x:y.x,y:y.y},topLeft:{x:h.x,y:h.y},topRight:{x:v.x,y:v.y},dimension:p.dimension}),0===P.length?null:P}}]).default}));
//# sourceMappingURL=/sm/261261d91f249d4079ae119cfa50f739467d90fc365078a671172e0f499e862a.map
var rattelQrCode=qrcode;
function inviteQrSvg(token){
  try{
    var qr=rattelQrCode(0,"M"); qr.addData(inviteDeepLink(token)); qr.make();
    var n=qr.getModuleCount(), cell=8, quiet=4, size=(n+quiet*2)*cell, rects="";
    for(var r=0;r<n;r++)for(var c=0;c<n;c++)
      if(qr.isDark(r,c))rects+='<rect x="'+((c+quiet)*cell)+'" y="'+((r+quiet)*cell)+'" width="'+cell+'" height="'+cell+'"/>';
    return '<svg viewBox="0 0 '+size+' '+size+'" width="232" height="232" role="img" aria-label="رمز QR للدعوة" '+
      'style="background:#fff;border-radius:16px;width:232px;height:232px;max-width:80vw;max-height:80vw"><g fill="#0b2e30">'+rects+'</g></svg>';
  }catch(e){ return ""; }
}
window.realShareInvite=async function(token,role){
  var text="دعوة للانضمام إلى تطبيق رُتِّل"+(role==="teacher"?" كمعلم":" كطالب")+
    ". افتح الرابط لينفتح التطبيق ويُملى رمز الدعوة تلقائيًا: "+inviteDeepLink(token)+
    "\nرمز الدعوة: "+token+" (صالح ٧ أيام ويُستخدم مرة واحدة)";
  try{
    if(window.Android&&Android.shareText){ Android.shareText("دعوة رُتِّل",text); return; }
  }catch(e){}
  if(navigator.share){
    try{ await navigator.share({title:"دعوة رُتِّل",text:text}); return; }
    catch(e){ if(e&&e.name==="AbortError")return; }
  }
  if(navigator.clipboard&&navigator.clipboard.writeText){
    try{ await navigator.clipboard.writeText(text); toast("نُسخت الدعوة، الصقها أين تشاء"); return; }catch(e){}
  }
  toast(token);
};

window.realCreateInvite=async function(role,teacherId){
  loading(true);
  try{
    var args={p_role:role};
    if(role==="student"&&teacherId)args.p_teacher_id=teacherId;
    var token;
    try{ token=await rpc("create_invite",args); }
    catch(e1){
      if(!args.p_teacher_id)throw e1;
      /* قاعدة البيانات لم تُحدَّث بعد بدالة المعلم الاختياري: أنشئ الدعوة بدونه ونبّه */
      token=await rpc("create_invite",{p_role:role});
      toast("أُنشئت الدعوة، لكن تعيين المعلم يحتاج تحديث قاعدة البيانات أولًا");
    }
    var out=document.getElementById("inviteOut");
    if(out) out.innerHTML='<div class="card" style="text-align:center"><b style="color:var(--petrol)">رمز دعوة '+(role==="teacher"?"معلم":"طالب")+' — صالح ٧ أيام ويُستخدم مرة واحدة</b>'+
      '<div style="margin:16px auto 4px">'+inviteQrSvg(token)+'</div>'+
      '<small style="color:var(--muted)">امسح الرمز بالكاميرا أو انسخه</small>'+
      '<div dir="ltr" style="font-size:22px;font-weight:800;letter-spacing:1px;margin:12px 0;word-break:break-all;user-select:all">'+esc(token)+'</div>'+
      '<button class="btn" onclick="realShareInvite(\''+esc(token)+'\',\''+role+'\')">مشاركة الدعوة</button>'+
      '<button class="btn ghost" onclick="realCopyInvite(\''+esc(token)+'\')">نسخ الرمز</button></div>';
    if(out&&out.scrollIntoView)out.scrollIntoView({behavior:"smooth",block:"center"});
    toast("أُنشئ رمز الدعوة");
  }catch(e){ toast(netErr(e)); }
  loading(false);
};
window.realCopyInvite=function(token){
  if(navigator.clipboard&&navigator.clipboard.writeText){
    navigator.clipboard.writeText(token).then(function(){toast("نُسخ الرمز");},function(){toast(token);});
  }else toast(token);
};
/* ===== اختيار السور للخطة: الصفحات تُحسب من بيانات API المصحف =====
   /v1/surah يعطي السور وعدد آياتها، و/v1/meta يعطي مرجع بداية كل صفحة
   (سورة/آية)، فصفحة أي آية هي آخر صفحة يبدأ مرجعها عندها أو قبلها. */
var pageRefs=null,planDataLoading=false,planDataError="";
var PLAN_STEP={half_page:0.5,full_page:1,two_pages:2,quarter_juz:5};
async function loadPlanSurahData(){
  if((surahList&&pageRefs)||planDataLoading)return;
  planDataLoading=true;planDataError="";
  try{
    await loadSurahs();
    if(!surahList)throw new Error(surahListError||"تعذر جلب قائمة السور");
    var m=await quranFetch("https://api.alquran.cloud/v1/meta","rattel_meta");
    var refs=m&&m.data&&m.data.pages&&m.data.pages.references;
    if(!Array.isArray(refs)||!refs.length)throw new Error("بيانات صفحات المصحف غير صالحة");
    pageRefs=refs;
  }catch(e){planDataError="تعذر جلب بيانات السور والصفحات من مصدر المصحف. تحقق من الاتصال ثم أعد المحاولة.";}
  planDataLoading=false;
  if(["newplan","plan","planedit"].indexOf(window.__rattelPage)>=0)renderReal(window.__rattelPage);
}
window.retryPlanSurahs=function(){planDataError="";loadPlanSurahData();renderReal(window.__rattelPage||"newplan");};
function pageOfAyah(surah,ayah){
  if(!pageRefs)return null;
  var lo=0,hi=pageRefs.length-1,ans=0;
  while(lo<=hi){
    var mid=(lo+hi)>>1,r=pageRefs[mid];
    if(r.surah<surah||(r.surah===surah&&r.ayah<=ayah)){ans=mid;lo=mid+1;}
    else hi=mid-1;
  }
  return ans+1;
}
function surahPageRange(n){
  var s=(surahList||[]).filter(function(x){return x.number===n;})[0];
  if(!s||!pageRefs)return null;
  return {from:pageOfAyah(n,1),to:pageOfAyah(n,s.numberOfAyahs)};
}
function planRange(fromSurah,toSurah){
  var a=surahPageRange(fromSurah),b=surahPageRange(toSurah);
  if(!a||!b)return null;
  return {pageFrom:a.from,pageTo:b.to,pages:b.to-a.from+1};
}
function planPreviewHtml(fromSurah,toSurah,amount,days,startDate,direction,swapped){
  var r=planRange(fromSurah,toSurah);
  if(!r)return '<div class="plan-preview">اختر السورتين لعرض المعاينة.</div>';
  var step=PLAN_STEP[amount]||1;
  var wards=Math.ceil(r.pages/step);
  var endTxt="—";
  if(days&&days.length&&startDate){
    var d=new Date(startDate+"T12:00:00"),left=wards,guard=0;
    while(left>0&&guard++<4000){
      if(days.indexOf(d.getDay())>=0){left--;if(!left)break;}
      d.setDate(d.getDate()+1);
    }
    endTxt=d.toISOString().slice(0,10);
  }
  var fromName=surahNameOf(fromSurah),toName=surahNameOf(toSurah);
  var startName=direction==="descending"?toName:fromName;
  return '<div class="plan-preview">'+
    (swapped?'<div class="preview-warn">بدّلنا الترتيب تلقائيًا لأن سورة النهاية كانت قبل سورة البداية.</div>':"")+
    '<div class="preview-range">'+esc(fromName)+' ← '+esc(toName)+'</div>'+
    '<div class="preview-grid">'+
    '<div><b>'+ar(r.pageFrom)+' – '+ar(r.pageTo)+'</b><small>صفحات المصحف</small></div>'+
    '<div><b>'+ar(r.pages)+'</b><small>صفحة</small></div>'+
    '<div><b>'+ar(wards)+'</b><small>وردًا متوقعًا</small></div>'+
    '<div><b>'+esc(endTxt)+'</b><small>الانتهاء التقريبي</small></div></div>'+
    '<div class="preview-note">يبدأ التنفيذ من '+esc(startName)+' ('+(direction==="descending"?"تنازلي":"تصاعدي")+') بمقدار '+
    esc(AMOUNT_NAMES[amount]||"")+' في الورد.</div></div>';
}
function surahOptions(selected,query){
  var q=normalizeArabicSearch(query);
  return (surahList||[]).filter(function(s){
    return !q||normalizeArabicSearch(s.name).indexOf(q)>=0||String(s.number)===q;
  }).map(function(s){
    var r=surahPageRange(s.number);
    return '<option value="'+s.number+'"'+(s.number===selected?" selected":"")+'>'+
      ar(s.number)+' · '+esc(cleanSurahName(s.name))+(r?' · ص '+ar(r.from)+'–'+ar(r.to):"")+'</option>';
  }).join("");
}
window.filterPlanSurahs=function(which,q){
  var sel=document.getElementById(which==="from"?"planSurahFrom":"planSurahTo");
  if(!sel)return;
  var cur=+sel.value;
  sel.innerHTML=surahOptions(cur,q);
  if(!sel.options.length)sel.innerHTML='<option value="'+cur+'">لا سورة بهذا الاسم</option>';
  else if(!Array.prototype.some.call(sel.options,function(o){return +o.value===cur;}))sel.selectedIndex=0;
  updatePlanPreview();
};
window.updatePlanPreview=function(){
  var fromEl=document.getElementById("planSurahFrom"),toEl=document.getElementById("planSurahTo");
  var box=document.getElementById("planPreview");
  if(!fromEl||!toEl||!box)return;
  var from=+fromEl.value,to=+toEl.value,swapped=false;
  if(from>to){
    var t=from;from=to;to=t;swapped=true;
    fromEl.innerHTML=surahOptions(from);fromEl.value=from;
    toEl.innerHTML=surahOptions(to);toEl.value=to;
    var sf=document.getElementById("planSurahFromSearch"),st=document.getElementById("planSurahToSearch");
    if(sf)sf.value="";if(st)st.value="";
  }
  var days=Array.prototype.slice.call(document.querySelectorAll(".planDay:checked"))
    .map(function(c){return +c.value;});
  box.innerHTML=planPreviewHtml(from,to,
    document.getElementById("planAmount").value,days,
    document.getElementById("planStart").value,
    document.getElementById("planDir").value,swapped);
};
function teacherPlanForm(){
  var self=isSelfMode();
  var students=self?[profile]:cache.students.filter(function(s){return s.role==="student";});
  if(!students.length)
    return header("إنشاء خطة","")+
      emptyBox("لا طلاب بعد. أنشئ رمز دعوة من صفحة الطلاب، وبعد انضمام الطالب أنشئ خطته هنا.",
        '<button class="btn petrol" onclick="realGo(\'students\')">الذهاب إلى الطلاب والدعوات</button>');
  if(!surahList||!pageRefs){
    if(!planDataLoading&&!planDataError)loadPlanSurahData();
    return header("إنشاء خطة","اختيار النطاق بالسور من بيانات المصحف")+
      (planDataError
        ? emptyBox(planDataError,'<button class="btn" onclick="retryPlanSurahs()">إعادة المحاولة</button>')
        : emptyBox("جارٍ جلب قائمة السور وصفحاتها من مصدر المصحف…"));
  }
  students=students.slice().sort(function(a,b){var sa=isMyStudent(a.id)?0:1,sb=isMyStudent(b.id)?0:1;return sa-sb;});
  var opts=students.map(function(s){return '<option value="'+s.id+'">'+esc(s.name||"طالب")+(profile.role==="admin"&&isMyStudent(s.id)?" (طالبي)":"")+'</option>';}).join("");
  var days=DAY_NAMES.map(function(d,i){
    return '<label class="daychip"><input type="checkbox" class="planDay" value="'+i+'" checked onchange="updatePlanPreview()"> '+d+'</label>';
  }).join("");
  var defFrom=67,defTo=surahList.length;
  return header(self?"إنشاء خطتي":"إنشاء خطة",self?"رفيقي: اختر من سورة إلى سورة وتُولَّد أورادك تلقائيًا":"اختر من سورة إلى سورة وتُولَّد الأوراد تلقائيًا")+
    '<div class="card form plan-form">'+
    (self?'<input type="hidden" id="planStudent" value="'+profile.id+'">'
         :'<label>الطالب<select id="planStudent">'+opts+'</select></label>')+
    '<label>نوع الخطة<select id="planType">'+
      '<option value="basic_review">مراجعة أساسية</option>'+
      '<option value="new_memorization">حفظ جديد</option>'+
      '<option value="far_review">مراجعة بعيدة</option></select></label>'+
    '<div class="surah-pick"><div class="surah-pick-title">'+cardIcon("book")+'<span>نطاق الخطة بالسور</span></div>'+
    '<div class="row2">'+
    '<label>من سورة<input id="planSurahFromSearch" class="surah-search" type="search" placeholder="ابحث باسم السورة" oninput="filterPlanSurahs(\'from\',this.value)">'+
    '<select id="planSurahFrom" onchange="updatePlanPreview()">'+surahOptions(defFrom)+'</select></label>'+
    '<label>إلى سورة<input id="planSurahToSearch" class="surah-search" type="search" placeholder="ابحث باسم السورة" oninput="filterPlanSurahs(\'to\',this.value)">'+
    '<select id="planSurahTo" onchange="updatePlanPreview()">'+surahOptions(defTo)+'</select></label></div>'+
    '<div id="planPreview">'+planPreviewHtml(defFrom,defTo,"full_page",[0,1,2,3,4,5,6],todayRiyadh(),"ascending",false)+'</div></div>'+
    '<label>المقدار في الورد<select id="planAmount" onchange="updatePlanPreview()">'+
      '<option value="half_page">نصف وجه</option><option value="full_page" selected>وجه كامل</option>'+
      '<option value="two_pages">وجهان</option><option value="quarter_juz">ربع جزء</option></select></label>'+
    '<label>الاتجاه<select id="planDir" onchange="updatePlanPreview()"><option value="ascending">تصاعدي — من أول النطاق</option>'+
      '<option value="descending">تنازلي — من آخر النطاق</option></select></label>'+
    '<label>تاريخ البداية<input id="planStart" type="date" value="'+todayRiyadh()+'" onchange="updatePlanPreview()"></label>'+
    '<div><b style="font-size:14px">أيام التنفيذ</b><div class="daychips">'+days+'</div></div>'+
    '<button class="btn" onclick="realCreatePlan()">إنشاء الخطة وتوليد الأوراد</button></div>';
}
window.realCreatePlan=async function(){
  var days=Array.prototype.slice.call(document.querySelectorAll(".planDay:checked"))
    .map(function(c){return +c.value;});
  if(!days.length){ toast("اختر يوم تنفيذ واحدًا على الأقل"); return; }
  var fromSurah=+document.getElementById("planSurahFrom").value,
      toSurah=+document.getElementById("planSurahTo").value;
  if(fromSurah>toSurah){ var t=fromSurah;fromSurah=toSurah;toSurah=t; }
  var r=planRange(fromSurah,toSurah);
  if(!r){ toast("تعذر حساب صفحات السور المختارة، أعد المحاولة"); return; }
  var args={
    p_student_id:document.getElementById("planStudent").value,
    p_type:document.getElementById("planType").value,
    p_page_from:r.pageFrom,p_page_to:r.pageTo,
    p_amount:document.getElementById("planAmount").value,
    p_days:days,
    p_direction:document.getElementById("planDir").value,
    p_starts_on:document.getElementById("planStart").value||todayRiyadh(),
    p_surah_from:fromSurah,p_surah_to:toSurah
  };
  loading(true);
  try{
    if(isSelfMode()){
      var selfArgs=Object.assign({},args); delete selfArgs.p_student_id;
      try{ await rpc("create_rafiqi_plan",selfArgs); }
      catch(e){
        if(selfSchemaMissing(e))throw new Error(SELF_SCHEMA_MSG);
        if(!/p_surah|function|schema cache/i.test(e.message||""))throw e;
        delete selfArgs.p_surah_from;delete selfArgs.p_surah_to;
        await rpc("create_rafiqi_plan",selfArgs);
      }
      toast("أُنشئت خطتك ووُلّدت أورادها");
      await loadRealData(); renderReal("home");
      loading(false); return;
    }
    try{ await rpc("create_plan_with_wards",args); }
    catch(e1){
      /* قاعدة بيانات أقدم لا تعرف معلمتي السور: أعد المحاولة بالصفحات فقط */
      if(!/p_surah|function|schema cache/i.test(e1.message||""))throw e1;
      var plain=Object.assign({},args);delete plain.p_surah_from;delete plain.p_surah_to;
      await rpc("create_plan_with_wards",plain);
    }
    toast("أُنشئت الخطة ووُلّدت أورادها");
    await loadRealData(); renderReal("students");
  }catch(e){ toast(netErr(e)); }
  loading(false);
};

/* قائمة السور تُجلب من API المصحف فقط — لا بيانات مصحف مكتوبة يدويًا */
var surahList=null,surahListLoading=false,surahListError="";
async function loadSurahs(){
  if(surahList||surahListLoading)return;
  surahListLoading=true;surahListError="";
  try{
    var d=await quranFetch("https://api.alquran.cloud/v1/surah","rattel_surah_list");
    if(!d||!Array.isArray(d.data)||!d.data.length)throw new Error("بيانات قائمة السور غير صالحة");
    surahList=d.data;
  }catch(e){surahListError="تعذر جلب قائمة السور من مصدر المصحف. تحقق من الاتصال ثم أعد المحاولة.";}
  surahListLoading=false;
  if(typeof renderReal==="function"&&((window.__rattelPage==="mushaf"&&!mushafState.surah)||["errors","home","report"].indexOf(window.__rattelPage)>=0))renderReal(window.__rattelPage,true);
}
window.retrySurahs=function(){surahListError="";loadSurahs();renderReal("mushaf");};
function surahNameOf(n){
  var s=(surahList||[]).filter(function(x){return x.number===n;})[0];
  return s?cleanSurahName(s.name):("السورة "+ar(n));
}

/* ===== نسخة النشر: مصحف/جلسة/صوتي/مكافآت/تقارير/إدارة/إعدادات ===== */
var ERR_CATS={forgetting:"نسيان",hesitation:"تردد",substitution:"استبدال",mutashabihat:"متشابهات",tajweed:"تجويد",other:"أخرى"};
var RECITERS=[
 {id:"Husary_128kbps",name:"محمود خليل الحصري"},
 {id:"Minshawy_Murattal_128kbps",name:"محمد صديق المنشاوي"},
 {id:"Abdul_Basit_Murattal_192kbps",name:"عبد الباسط عبد الصمد"},
 {id:"Abdurrahmaan_As-Sudais_192kbps",name:"عبد الرحمن السديس"},
 {id:"MaherAlMuaiqly128kbps",name:"ماهر المعيقلي"},
 {id:"Alafasy_128kbps",name:"مشاري راشد العفاسي"}];
var mushafState={view:"list",surah:null,data:null,hidden:0,reciter:localStorage.getItem("rattel_reciter")||RECITERS[0].id,repeat:+(localStorage.getItem("rattel_repeat")||1),tafsir:""};
var sessionState={wardId:null,pages:[],cat:"forgetting",audioUrl:"",loading:false,error:"",failedPages:[],token:0};
var audioEl=null,audioQueue=[],audioLeft=1;
function pad3(n){return ("00"+n).slice(-3);}
function ayahAudioUrl(s,a){return "https://everyayah.com/data/"+mushafState.reciter+"/"+pad3(s)+pad3(a)+".mp3";}
function playQueue(urls,repeat){
  audioQueue=urls.slice();audioLeft=repeat||1;
  if(!audioEl){audioEl=new Audio();audioEl.addEventListener("ended",function(){
    if(audioLeft>1){audioLeft--;audioEl.currentTime=0;audioEl.play().catch(function(){});return;}
    audioQueue.shift();
    if(audioQueue.length){audioLeft=mushafState.repeat;audioEl.src=audioQueue[0];audioEl.play().catch(function(e){toast("تعذر التشغيل: "+netErr(e));});}
  });}
  if(!audioQueue.length)return;
  audioEl.src=audioQueue[0];audioEl.play().catch(function(e){toast("تعذر التشغيل، تحقق من الاتصال");});
}
window.stopAudio=function(){if(audioEl){audioEl.pause();audioQueue=[];}toast("أُوقف الاستماع");};
async function quranFetch(url,cacheKey){
  try{var c=localStorage.getItem(cacheKey);if(c)return JSON.parse(c);}catch(e){}
  var res=await fetch(url);if(!res.ok)throw new Error("تعذر جلب النص ("+res.status+")");
  var data=await res.json();
  try{localStorage.setItem(cacheKey,JSON.stringify(data));}catch(e){}
  return data;
}
/* ===== قارئ المصحف بالصفحات: بيانات assets + خط حفص العثماني =====
   النص كله من ملفات mushaf/pages/*.json داخل التطبيق (بيانات quran-qcf4
   المرخصة MIT، حقل text فقط) ويُرسم بخط KFGQPC HAFS Uthmanic Script.
   لا نص قرآني مكتوب في الكود إطلاقًا. */
var pageDataCache={};
var readerState={page:+(localStorage.getItem("rattel_mushaf_page")||1),
  fontSize:+(localStorage.getItem("rattel_mushaf_fs")||24),data:null,loading:false,error:"",errDetail:null};
function parsePageData(raw,n){
  var d=(typeof raw==="string")?JSON.parse(raw):raw;
  if(!d||!Array.isArray(d.lines)||!d.lines.length)throw new Error("bad");
  return d;
}
function loadPageData(n){
  n=Math.max(1,Math.min(604,parseInt(n,10)||1));
  if(pageDataCache[n])return Promise.resolve(pageDataCache[n]);
  /* الجسر أولًا: WebView على بعض الأجهزة يمنع XHR من file:///android_asset
     رغم setAllowFileAccessFromFileURLs، فيعلق الجلب للأبد. */
  try{
    if(window.Android&&Android.readMushafPage){
      var raw=Android.readMushafPage(n);
      if(raw){ var d=parsePageData(raw,n); pageDataCache[n]=d; return Promise.resolve(d); }
    }
  }catch(e){ /* اسقط لـXHR أدناه */ }
  return new Promise(function(resolve,reject){
    var done=false;
    function fail(msg){ if(!done){done=true;reject(new Error(msg));} }
    var xhr=new XMLHttpRequest();
    xhr.open("GET","mushaf/pages/"+pad3(n)+".json",true);
    xhr.timeout=8000;
    xhr.onreadystatechange=function(){
      if(xhr.readyState!==4||done)return;
      try{
        var d=parsePageData(xhr.responseText,n);
        pageDataCache[n]=d;done=true;resolve(d);
      }catch(e){fail("تعذر قراءة بيانات صفحة "+n+" من داخل التطبيق");}
    };
    xhr.ontimeout=function(){fail("انتهت مهلة فتح صفحة "+n+" من داخل التطبيق");};
    xhr.onerror=function(){fail("تعذر قراءة بيانات صفحة "+n+" من داخل التطبيق");};
    try{xhr.send();}catch(e){fail("تعذر قراءة بيانات صفحة "+n+" من داخل التطبيق");}
  });
}
/* خط حفص عبر الجسر كـdata URI: @font-face بمسار file:// نسبي قد يُمنع
   بنفس سبب XHR على بعض الأجهزة، فلا نعتمد عليه وحده. */
var mushafFontInjected=false;
function ensureMushafFont(){
  if(mushafFontInjected)return; mushafFontInjected=true;
  try{
    if(window.Android&&Android.readFontBase64){
      var b64=Android.readFontBase64();
      if(b64){
        var st=document.createElement("style");
        st.textContent='@font-face{font-family:"KFGQPC HAFS Uthmanic Script";src:url(data:font/ttf;base64,'+b64+') format("truetype");font-display:swap}';
        document.head.appendChild(st);
      }
    }
  }catch(e){ /* يبقى @font-face النسبي في CSS احتياطًا */ }
}
function errStatusClass(st){return st==="open"?"err-open":st==="corrected"?"err-reviewed":"err-fixed";}
function errorForWord(errors,vk,pos){
  var parts=String(vk||"").split(":"),surah=+parts[0],ayah=+parts[1];
  var hit=null;
  (errors||[]).forEach(function(e){
    if(e.verse_key){
      var from=e.word_position_from!=null?e.word_position_from:e.word_position_to;
      var to=e.word_position_to!=null?e.word_position_to:e.word_position_from;
      if(e.verse_key===vk&&from!=null&&pos>=Math.min(from,to)&&pos<=Math.max(from,to))hit=e;
    }else if(e.surah===surah&&e.ayah===ayah&&e.word_index!=null&&pos===e.word_index+1){
      hit=e; /* أخطاء قديمة قبل أعمدة verse_key */
    }
  });
  return hit;
}
function isDefectWord(w){return w.type==="word"&&/^#\d+$/.test(String(w.text||""));}
function revealedAyahSet(list){
  var set={};
  (list||[]).forEach(function(vk){ if(typeof vk==="string")set[vk]=1; });
  return set;
}
function errorWordRange(e){
  if(!e)return null;
  if(e.verse_key){
    var from=e.word_position_from!=null?e.word_position_from:e.word_position_to;
    var to=e.word_position_to!=null?e.word_position_to:e.word_position_from;
    if(from==null)return null;
    return {from:Math.min(from,to),to:Math.max(from,to)};
  }
  if(e.word_index!=null)return {from:e.word_index+1,to:e.word_index+1};
  return null;
}
function blankWordHtml(w,err){
  /* موضع الكلمة محفوظ بخط خفيف دون أي حرف من النص في DOM الطالب */
  var letters=String(w.text||"").replace(/[\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g,"").length;
  var width=Math.max(.55,Math.min(3.4,.34*letters+.28)).toFixed(2);
  return '<span class="mword mblank" style="--bw:'+width+'em" aria-hidden="true" '+
    'data-page="" data-vk="'+esc(w.verse_key||"")+'" data-pos="'+w.position+
    '" data-err="'+(err?err.id:"")+'">&nbsp;</span>';
}
/* آيات أُظهرت للتو: حركتها وحدها (تلاشي/انزلاق خفيف) دون حركة الشاشة */
var justRevealedAyahs=[];
function markJustRevealed(list){ justRevealedAyahs=(list||[]).slice(); }
function renderMushafData(data,opts){
  opts=opts||{};
  var errors=opts.errors||[],sel=opts.sel||null,fs=opts.fontSize||readerState.fontSize;
  var revealed=revealedAyahSet(opts.revealedAyahs);
  var just={}; (opts.justRevealed||justRevealedAyahs||[]).forEach(function(vk){just[vk]=1;});
  var surahName={};
  (data.surahs||[]).forEach(function(s){surahName[s.id]=s.name_arabic||"";});
  var lines=data.lines.map(function(line){
    var words=line.words.map(function(w){
      if(w.type==="surah_header"){
        return '<span class="mheader">'+esc("سورة "+(surahName[w.sura]||""))+'</span>';
      }
      if(w.type==="bismillah"){
        return opts.blank
          ? '<span class="mbismillah mblank-line" aria-hidden="true">&nbsp;</span>'
          : '<span class="mbismillah">'+esc(w.text)+'</span>';
      }
      if(w.type==="end"){
        var ayah=String(w.verse_key||"").split(":")[1]||"";
        var isRevealed=!!revealed[w.verse_key];
        if(opts.blank&&!isRevealed){
          if(opts.onAyahEnd)
            return '<span class="mend mblank-end mend-btn" data-vk="'+esc(w.verse_key||"")+
              '" title="خلّصت الآية؟ اضغط لإظهارها" role="button" aria-label="إظهار هذه الآية"'+
              ' onclick="'+opts.onAyahEnd+'(this)">&nbsp;</span>';
          return '<span class="mend mblank-end" aria-hidden="true" data-vk="'+
            esc(w.verse_key||"")+'">&nbsp;</span>';
        }
        var endCls="mend"+(opts.onAyahEnd?" mend-btn":"")+(isRevealed?" mrevealed-end":"")+
          (isRevealed&&just[w.verse_key]?" mjust":"");
        var endTitle=opts.onAyahEnd
          ? (opts.selfReview
              ? (isRevealed?"ظهرت — اضغط لإخفائها":"اضغط لإظهار هذه الآية")
              : (isRevealed?"أُظهرت للطالب — اضغط لإخفائها":"اضغط لإظهار هذه الآية للطالب")) : "";
        var endTap=opts.onAyahEnd?(' onclick="'+opts.onAyahEnd+'(this)"'):"";
        return '<span class="'+endCls+'" data-vk="'+esc(w.verse_key||"")+'"'+
          (endTitle?' title="'+esc(endTitle)+'" role="button" aria-label="'+esc(endTitle)+'"':"")+
          endTap+'>﴿'+ar(ayah)+'﴾</span>';
      }
      if(w.type==="quarter")
        return opts.blank
          ? '<span class="mquarter mblank-end" aria-hidden="true">&nbsp;</span>'
          : '<span class="mquarter" aria-hidden="true">۞</span>';
      if(w.type!=="word")return "";
      var err=errorForWord(errors,w.verse_key,w.position);
      var isRevealedWord=!!revealed[w.verse_key];
      if(opts.blank&&!isRevealedWord&&!err)return blankWordHtml(w,null);
      if(isDefectWord(w)){
        /* عيب بيانات معروف في المصدر (علامة سجدة بصيغة #1969): يُعرض كما هو
           دون معالجة يدوية، وغير قابل للتحديد كخطأ. */
        return '<span class="mword mdefect" title="علامة في بيانات المصدر">'+esc(w.text)+'</span>';
      }
      var selected=sel&&sel.verse_key===w.verse_key&&sel.page===data.page&&
        w.position>=Math.min(sel.from,sel.to)&&w.position<=Math.max(sel.from,sel.to);
      var fresh=!!(err&&opts.freshErrorIds&&opts.freshErrorIds[err.id]);
      var hardSelf=!!(opts.selfMarks&&opts.selfMarks[data.page+"|"+w.verse_key+"|"+w.position]);
      var isJust=isRevealedWord&&!!just[w.verse_key];
      var cls="mword"+(err?" "+errStatusClass(err.status):"")+(selected?" msel":"")+
        (opts.markRevealed&&isRevealedWord?" mrevealed":"")+(fresh?" mfresh":"")+
        (hardSelf?" mhard":"")+(isJust?" mjust":"");
      var tap=opts.onWord?(' onclick="'+opts.onWord+'(this)"'):"";
      var wordHtml='<span class="'+cls+'" data-page="'+data.page+'" data-vk="'+esc(w.verse_key||"")+
        '" data-pos="'+w.position+'" data-err="'+(err?err.id:"")+'"'+
        (isJust?' style="animation-delay:'+(Math.min(20,(w.position||1)%21)*18)+'ms"':"")+
        (opts.selfReview?' title="'+(hardSelf?"صعبة عليّ — اضغط لإلغاء التعليم":"اضغط لتعليمها: صعبة عليّ")+'"':"")+
        tap+'>'+esc(w.text)+'</span>';
      if(opts.errorBadges&&err){
        var range=errorWordRange(err);
        if(range&&w.position===range.from){
          var badge='<span class="merr-badge"><b>'+esc(ERR_CATS[err.category]||err.category||"خطأ")+'</b>'+
            (err.note?'<small>'+esc(err.note)+'</small>':"")+'</span>';
          return '<span class="merr-wrap'+(fresh?" mfresh-wrap":"")+'"'+
            (fresh?' data-fresh-error="'+esc(err.id)+'"':"")+'>'+wordHtml+badge+'</span>';
        }
      }
      return wordHtml;
    }).join("");
    var onlyHeader=line.words.length===1&&line.words[0].type==="surah_header";
    var onlyBismillah=line.words.length===1&&line.words[0].type==="bismillah";
    var cls="mline"+(onlyHeader?" mline-header":onlyBismillah?" mline-bismillah":
      line.words.length<=2?" mline-center":"");
    return '<div class="'+cls+'">'+words+'</div>';
  }).join("");
  return '<div class="mpage focus-keep'+(opts.blank?" mpage-blank":"")+(fs>26?" mzoom":"")+
    '" style="--mfs:'+fs+'px" dir="rtl">'+lines+
    '<div class="mpage-num">'+ar(data.page)+'</div></div>';
}
function readerControls(page){
  return '<div class="reader-bar">'+
    '<button class="pill" onclick="readerGo('+(page+1)+')" '+(page>=604?"disabled":"")+'>الصفحة التالية ›</button>'+
    '<span class="reader-pageno">صفحة '+ar(page)+' من '+ar(604)+'</span>'+
    '<button class="pill" onclick="readerGo('+(page-1)+')" '+(page<=1?"disabled":"")+'>‹ السابقة</button></div>'+
    '<div class="reader-bar">'+
    '<button class="pill" onclick="readerFont(2)">تكبير الخط +</button>'+
    '<button class="pill" onclick="readerFont(-2)">تصغير الخط −</button>'+
    '<label class="reader-jump">اذهب لصفحة <input id="readerJump" type="number" min="1" max="604" value="'+page+'"></label>'+
    '<button class="pill ok" onclick="readerJumpGo()">فتح</button></div>';
}
async function openReader(page){
  readerState.page=Math.max(1,Math.min(604,parseInt(page,10)||1));
  try{localStorage.setItem("rattel_mushaf_page",readerState.page);}catch(e){}
  readerState.loading=true;readerState.error="";readerState.errDetail=null;
  mushafState.view="page";
  renderReal("mushaf");
  try{readerState.data=await loadPageData(readerState.page);}
  catch(e){readerState.error=netErr(e);readerState.data=null;}
  readerState.loading=false;
  if(window.__rattelPage==="mushaf")renderReal("mushaf",true);
}
window.openReaderPage=function(page){buzz(12);openReader(page||readerState.page);};
window.readerGo=function(page){if(page>=1&&page<=604)openReader(page);};
window.readerJumpGo=function(){
  var el=document.getElementById("readerJump");
  if(el)openReader(el.value);
};
window.readerFont=function(d){
  readerState.fontSize=Math.max(18,Math.min(44,readerState.fontSize+d));
  try{localStorage.setItem("rattel_mushaf_fs",readerState.fontSize);}catch(e){}
  renderReal(window.__rattelPage||"mushaf",true);
};
window.closeReader=function(){mushafState.view="list";renderReal("mushaf");};
window.readerWordTap=function(el){
  var errId=el.getAttribute("data-err");
  if(!errId){readerState.errDetail=null;renderReal("mushaf",true);return;}
  var err=(cache.errors||[]).filter(function(e){return e.id===errId;})[0];
  readerState.errDetail=err||null;
  renderReal("mushaf",true);
};
window.reviewErrorWord=async function(id){
  loading(true);
  try{
    try{await rpc("mark_mutashabihat_reviewed",{p_error_id:id});}
    catch(e){await rpc("correct_error",{p_error_id:id});}
    toast("أُبلغ معلمك أنك راجعتها");
    readerState.errDetail=null;
    await loadRealData();
  }catch(e){toast(netErr(e));}
  loading(false);renderReal("mushaf",true);
};
function readerErrDetailHtml(){
  var e=readerState.errDetail;if(!e)return "";
  var st=e.status==="open"?"مفتوح — يحتاج مراجعة":e.status==="corrected"?"راجعتَه وبانتظار اعتماد المعلم":"اعتُمد تصحيحه";
  return '<div class="card err-detail"><b>'+esc(e.word_text||"موضع خطأ")+' · '+
    esc(ERR_CATS[e.category]||e.category)+'</b>'+
    '<small>'+esc(surahNameOf(e.surah||0))+' · آية '+ar(e.ayah||0)+' · صفحة '+ar(e.page)+' · '+st+
    (e.note?"<br>ملاحظة المعلم: "+esc(e.note):"")+'</small>'+
    (profile.role==="student"&&e.status==="open"
      ?'<button class="btn" onclick="reviewErrorWord(\''+e.id+'\')">راجعتها</button>':"")+'</div>';
}
function readerPageHtml(){
  var head=header("المصحف","قارئ الصفحات · يعمل دون إنترنت");
  var back='<button class="btn ghost" style="margin-top:0" onclick="closeReader()">كل السور</button>';
  if(readerState.loading&&!readerState.data)
    return head+back+emptyBox("جارٍ فتح الصفحة من داخل التطبيق…");
  if(readerState.error)
    return head+back+'<div class="card"><b>تعذر فتح الصفحة</b><p style="line-height:1.9">'+
      esc(readerState.error)+'</p><button class="btn" onclick="openReaderPage('+readerState.page+')">إعادة المحاولة</button></div>';
  if(!readerState.data)return head+back+emptyBox("جارٍ فتح الصفحة…");
  var legend='<div class="legend"><span><i style="background:#f6c9c4"></i>خطأ مفتوح</span>'+
    '<span><i style="background:#f7ddae"></i>راجعتَه</span>'+
    '<span><i style="background:#cfe6d8"></i>اعتُمد تصحيحه</span></div>';
  return head+back+readerControls(readerState.page)+
    renderMushafData(readerState.data,{errors:cache.errors||[],onWord:"readerWordTap"})+
    readerErrDetailHtml()+legend+
    '<p class="reader-note">اضغط كلمة ملوّنة لعرض نوع الخطأ وملاحظة المعلم.</p>';
}
function mushafPage(){
  if(mushafState.view==="page")return readerPageHtml();
  if(!mushafState.surah){
    if(!surahList&&!surahListLoading&&!surahListError)loadSurahs();
    if(!surahList){
      return header("المصحف","النص العثماني · تفسير السعدي")+
        (surahListError?emptyBox(surahListError)+'<button class="btn" onclick="retrySurahs()">إعادة المحاولة</button>'
                       :emptyBox("جارٍ جلب قائمة السور من مصدر المصحف…"));
    }
    var list=surahList.map(function(s){
      return '<button class="student" onclick="openSurah('+s.number+')"><span class="avatar">'+ar(s.number)+'</span>'+
      '<span class="pinfo"><b>'+esc(cleanSurahName(s.name))+'</b><small>'+ar(s.numberOfAyahs)+' آية</small></span></button>';
    }).join("");
    return header("المصحف",ar(surahList.length)+" سورة · النص العثماني · تفسير السعدي")+
      '<button class="btn petrol" style="margin-top:0" onclick="openReaderPage()">قارئ صفحات المصحف (دون إنترنت)</button>'+
      '<div class="search"><input id="surahSearch" placeholder="ابحث باسم السورة أو رقمها" oninput="filterSurahs(this.value)"></div>'+
      '<div id="surahList" style="display:flex;flex-direction:column;gap:9px">'+list+'</div>';
  }
  var d=mushafState.data,sName=cleanSurahName((d&&d.name)||"")||surahNameOf(mushafState.surah);
  if(!d)return header(sName,"جارٍ جلب النص…")+emptyBox("جارٍ التحميل من مصدر النص العثماني…");
  var total=d.ayahs.length,shown=total-mushafState.hidden;
  var ayahs=d.ayahs.map(function(a,i){
    var hid=i>=shown;
    return '<span class="ayah'+(hid?" hidden":"")+'" onclick="ayahTap('+a.numberInSurah+')" title="اضغط للتفسير والاستماع">'+esc(a.text)+
      ' <span style="color:var(--gold);font-size:20px">﴿'+ar(a.numberInSurah)+'﴾</span></span> ';
  }).join("");
  var recOpts=RECITERS.map(function(r){return '<option value="'+r.id+'"'+(r.id===mushafState.reciter?" selected":"")+'>'+r.name+'</option>';}).join("");
  var repOpts=[1,3,5,10].map(function(n){return '<option value="'+n+'"'+(n===mushafState.repeat?" selected":"")+'>تكرار '+ar(n)+'</option>';}).join("");
  return header(sName,ar(total)+" آية · الظاهرة "+ar(shown)+" من "+ar(total))+
    '<button class="btn ghost" style="margin-top:0" onclick="closeSurah()">كل السور</button>'+
    '<div class="chips"><button onclick="setHidden('+total+')">إخفاء الكل</button>'+
    '<button onclick="revealAyah()">إظهار آية</button><button onclick="setHidden(0)">إظهار الكل</button></div>'+
    '<div class="card form"><label>القارئ<select onchange="setReciter(this.value)">'+recOpts+'</select></label>'+
    '<label>التكرار<select onchange="setRepeat(this.value)">'+repOpts+'</select></label>'+
    '<div class="row2"><button class="btn petrol" style="margin-top:0" onclick="playSurah()">استماع السورة</button>'+
    '<button class="btn ghost" style="margin-top:0" onclick="stopAudio()">إيقاف</button></div></div>'+
    '<div class="mushaf-page"><div class="surah-name">'+esc(sName)+'</div>'+
    '<div class="quran">'+ayahs+'</div>'+
    '<div class="page-num">اضغط أي آية لتفسير السعدي واستماعها</div></div>'+
    (mushafState.tafsir?'<div class="card"><b style="color:var(--petrol)">تفسير السعدي</b><p style="line-height:2;margin:10px 0 0">'+esc(mushafState.tafsir)+'</p></div>':"");
}
window.filterSurahs=function(q){
  q=normalizeArabicSearch(q);
  var el=document.getElementById("surahList");if(!el)return;
  el.innerHTML=(surahList||[]).filter(function(s){return !q||normalizeArabicSearch(s.name).indexOf(q)>=0||String(s.number)===q;}).map(function(s){
    return '<button class="student" onclick="openSurah('+s.number+')"><span class="avatar">'+ar(s.number)+'</span>'+
    '<span class="pinfo"><b>'+esc(cleanSurahName(s.name))+'</b><small>'+ar(s.numberOfAyahs)+' آية</small></span></button>';
  }).join("")||emptyBox("لا سورة بهذا الاسم.");
};
window.openSurah=async function(n){
  mushafState.surah=n;mushafState.data=null;mushafState.hidden=0;mushafState.tafsir="";
  renderReal("mushaf");loading(true);
  try{
    var d=await quranFetch("https://api.alquran.cloud/v1/surah/"+n+"/quran-uthmani","rattel_surah_"+n);
    mushafState.data=d.data;
  }catch(e){toast(netErr(e));mushafState.surah=null;}
  loading(false);renderReal("mushaf");
};
window.closeSurah=function(){mushafState.surah=null;mushafState.data=null;renderReal("mushaf");};
window.setHidden=function(n){if(mushafState.data)mushafState.hidden=Math.max(0,Math.min(mushafState.data.ayahs.length,n));renderReal("mushaf");};
window.revealAyah=function(){setHidden(mushafState.hidden-1);};
window.setReciter=function(v){mushafState.reciter=v;try{localStorage.setItem("rattel_reciter",v);}catch(e){}};
window.setRepeat=function(v){mushafState.repeat=+v;try{localStorage.setItem("rattel_repeat",v);}catch(e){}};
window.playSurah=function(){
  if(!mushafState.data)return;
  playQueue(mushafState.data.ayahs.map(function(a){return ayahAudioUrl(mushafState.surah,a.numberInSurah);}),mushafState.repeat);
};
window.ayahTap=async function(a){
  playQueue([ayahAudioUrl(mushafState.surah,a)],mushafState.repeat);
  mushafState.tafsir="جارٍ جلب تفسير السعدي…";renderReal("mushaf");
  try{
    var d=await quranFetch("https://quranenc.com/api/v1/translation/aya/arabic_saadi/"+mushafState.surah+"/"+a,
      "rattel_saadi_"+mushafState.surah+"_"+a);
    var r=(d&&d.result)||{};
    mushafState.tafsir=r.translation||"لا تفسير متاح لهذه الآية في المصدر.";
  }catch(e){
    mushafState.tafsir="تعذر جلب تفسير السعدي من QuranEnc حاليًا. افتحه من: quranenc.com/en/browse/arabic_saadi/"+mushafState.surah;
  }
  renderReal("mushaf");
};

/* ===== جلسة تسميع المعلم ===== */
function wardById(id){return cache.wards.filter(function(w){return w.id===id;})[0];}
function wardErrors(id){return (cache.errors||[]).filter(function(e){return e.ward_id===id;});}
function wardPageRange(w){
  var from=parseInt(w&&w.page_from,10),to=parseInt(w&&w.page_to,10);
  if(!from||!to)return null;
  if(from>to){var t=from;from=to;to=t;}
  from=Math.max(1,Math.min(604,from));to=Math.max(1,Math.min(604,to));
  return {from:from,to:to};
}
async function loadSessionPages(onlyPages){
  var w=wardById(sessionState.wardId);if(!w)return;
  var range=wardPageRange(w),token=sessionState.token;
  sessionState.loading=true;sessionState.error="";renderReal("session");
  if(!range){
    sessionState.loading=false;
    sessionState.error="نطاق صفحات هذا الورد غير صالح ("+(w.page_from==null?"؟":w.page_from)+"–"+(w.page_to==null?"؟":w.page_to)+")، عدّل الخطة أو راجع بيانات الورد.";
    renderReal("session");return;
  }
  var wanted=onlyPages&&onlyPages.length?onlyPages.slice():[];
  if(!wanted.length)for(var p=range.from;p<=range.to;p++)wanted.push(p);
  /* صفحات الورد من assets داخل التطبيق: تعمل دون إنترنت */
  var results=await Promise.all(wanted.map(async function(pg){
    try{return {page:pg,data:await loadPageData(pg)};}
    catch(e){return {page:pg,error:(e&&e.message)||"خطأ غير معروف"};}
  }));
  if(token!==sessionState.token||sessionState.wardId!==w.id)return;
  var byPage={};
  (sessionState.pages||[]).forEach(function(pg){if(pg&&pg.page)byPage[pg.page]=pg;});
  var failed=[];
  results.forEach(function(r){
    if(r.data)byPage[r.page]=r.data;
    else failed.push(r);
  });
  sessionState.pages=Object.keys(byPage).map(function(k){return byPage[k];})
    .filter(function(pg){return pg.page>=range.from&&pg.page<=range.to;})
    .sort(function(a,b){return a.page-b.page;});
  sessionState.failedPages=failed.map(function(r){return r.page;});
  sessionState.error=failed.length?("تعذر فتح "+failed.length+" من صفحات الورد: "+
    failed.map(function(r){return "صفحة "+r.page+" ("+r.error+")";}).join("، ")+"."):"";
  sessionState.loading=false;
  renderReal("session");
}
window.retrySessionPages=function(){
  var pages=sessionState.failedPages&&sessionState.failedPages.length?sessionState.failedPages:null;
  if(!pages)sessionState.pages=[];
  loadSessionPages(pages);
};
window.openSession=async function(wardId){
  var w=wardById(wardId);if(!w)return;
  sessionState={wardId:wardId,pages:[],cat:sessionState.cat||"forgetting",audioUrl:"",audioError:"",loading:true,error:"",failedPages:[],token:sessionState.token+1,sel:null,note:"",myErrorIds:[],undoArm:0,undoing:false};
  renderReal("session");
  var audioPromise=(async function(){
    if(!w.audio_path)return;
    try{
      var url=await signedAudioUrl(w.audio_path);
      if(url&&sessionState.wardId===wardId){sessionState.audioUrl=url;renderReal("session",true);}
    }catch(e){
      if(sessionState.wardId===wardId){sessionState.audioError=netErr(e);renderReal("session",true);}
    }
  })();
  await loadSessionPages(null);
  await audioPromise;
};
function sessionPage(){
  var w=wardById(sessionState.wardId);
  if(!w)return header("جلسة التسميع","")+emptyBox("اختر وردًا مطلوبًا من اللوحة لبدء الجلسة.");
  var p=planOf(w),errs=wardErrors(w.id);
  var validPages=(sessionState.pages||[]).filter(function(pg){return pg&&Array.isArray(pg.lines)&&pg.lines.length;});
  var liveHere=!!(liveCall&&liveCall.wardId===w.id&&liveCall.role!=="student");
  var pages=validPages.map(function(pg){
    return renderMushafData(pg,{errors:errs,sel:sessionState.sel,onWord:"sessionWordTap",
      revealedAyahs:currentLiveRevealed(w.id),markRevealed:liveHere,
      onAyahEnd:liveHere?"liveAyahEndTap":null});
  }).join("");
  var sessionStatus=sessionState.loading&&!validPages.length?emptyBox("جارٍ فتح صفحات الورد من داخل التطبيق…")
    :(sessionState.error?'<div class="card" style="border:1.5px solid #d97706"><b style="color:#b45309">تعذر فتح نص الورد كاملًا</b><p style="line-height:1.9;margin:8px 0">'+esc(sessionState.error)+'</p><button class="btn" onclick="retrySessionPages()">إعادة فتح نص الورد</button></div>'
    :(!validPages.length?'<div class="card"><b>لم تُفتح صفحات الورد بعد</b><p style="line-height:1.9;margin:8px 0">اضغط الزر لإعادة فتحها من داخل التطبيق.</p><button class="btn" onclick="retrySessionPages()">إعادة فتح نص الورد</button></div>':""));
  var selBox='<p class="reader-note">اضغط الكلمة الخطأ نفسها في الصفحة، ثم اختر نوع الخطأ من الشريط أسفل الشاشة فيُحفظ فورًا دون تمرير. أو اضغط مطوّلًا على الكلمة فتظهر أنواع الخطأ مباشرة. اضغط كلمة أخرى من نفس الآية لتوسيع التحديد، وزر «تراجع عن آخر خطأ» في الشريط يحذف آخر خطأ سجلته في هذه الجلسة.</p>';
  var errList=errs.length?errs.map(function(e){
    var st=e.status==="open"?"مفتوح":e.status==="corrected"?"صُحّح وبانتظار اعتمادك":"اعتُمد تصحيحه";
    return '<div class="student" data-err-id="'+esc(e.id||"")+'"><span class="pinfo"><b>'+esc(e.word_text||"كلمة")+' · '+esc(ERR_CATS[e.category]||e.category)+'</b>'+
      '<small>'+esc(surahNameOf(e.surah||0))+' · آية '+ar(e.ayah||0)+' · صفحة '+ar(e.page)+' · '+st+(e.note?" · "+esc(e.note):"")+'</small></span>'+
      (e.status==="corrected"?'<button class="pill ok" onclick="approveCorrection(\''+e.id+'\')">اعتماد التصحيح</button>':"")+'</div>';
  }).join(""):emptyBox("لا أخطاء مسجلة في هذا الورد بعد. اضغط الكلمة الخطأ لتسجيلها.");
  return header("جلسة التسميع",studentName(w.student_id)+" · "+(PLAN_NAMES[p.type]||"ورد")+" "+ar(w.seq)+" · الصفحات "+ar(w.page_from)+"–"+ar(w.page_to))+
    focusToggleHtml()+
    (sessionState.result&&sessionState.result.wardId===w.id?resultCardHtml(sessionState.result,true):"")+
    sessionLiveHtml(w)+liveRevealControlsHtml(w)+
    (w.request_note?'<div class="note"><b>ملاحظة الطالب</b><small>'+esc(w.request_note)+'</small></div>':"")+
    (w.audio_path?'<div class="card session-audio"><h3>تسميع الطالب الصوتي</h3><p>أرسله '+esc(studentName(w.student_id))+
      ' · '+esc(fmtDateTime(audioSentAt(w)))+' · استمع إليه هنا قبل اعتماد الإتقان أو طلب الإعادة.</p>'+
      (sessionState.audioUrl?'<audio controls preload="metadata" src="'+esc(sessionState.audioUrl)+'"></audio>'
        :sessionState.audioError?'<div class="rec-error">'+esc(sessionState.audioError)+'</div><button class="btn" onclick="retrySessionAudio()">إعادة فتح التسجيل</button>'
        :'<div class="audio-loading">جارٍ تجهيز مشغّل التسجيل…</div>')+
      '<button class="btn ghost" style="color:#b3261e;border-color:rgba(179,38,30,.4)" onclick="deleteWardAudio(\''+w.id+'\',\'session\')">حذف التسجيل</button></div>'
      :'<div class="card session-audio"><h3>تسميع الطالب الصوتي</h3><p>لم يرسل الطالب تسجيلًا صوتيًا لهذا الورد بعد.</p></div>')+
    '<div class="reader-bar focus-keep"><button class="pill" onclick="readerFont(2)">تكبير الخط +</button>'+
    '<button class="pill" onclick="readerFont(-2)">تصغير الخط −</button></div>'+
    sessionStatus+pages+selBox+
    '<div class="sec"><h2>أخطاء الورد (<span id="sessionErrCount">'+ar(errs.length)+'</span>)</h2></div>'+
    '<div id="sessionErrList" style="display:flex;flex-direction:column;gap:9px">'+errList+'</div>'+
    '<button class="btn" onclick="sessionDecide(true)">اعتماد الإتقان وفتح التالي</button>'+
    '<button class="btn ghost" onclick="sessionDecide(false)">طلب إعادة</button>'+
    '<button class="btn ghost" onclick="realGo(\'dash\')">عودة للوحة</button>'+
    '<div style="height:190px"></div>'; /* مساحة حتى لا يحجب شريط التحكم الثابت آخر الصفحة */
}
window.setSessionCat=function(c){sessionState.cat=c;renderReal("session",true);};
var suppressSessionClickUntil=0;
window.sessionWordTap=function(el){
  /* نقرة ما بعد الضغطة الطويلة لا تلغي التحديد الذي فتحته الضغطة */
  if(Date.now()<suppressSessionClickUntil)return;
  var vk=el.getAttribute("data-vk"),pos=+el.getAttribute("data-pos"),page=+el.getAttribute("data-page");
  if(!vk||!pos)return;
  buzz(10);
  var sel=sessionState.sel;
  if(sel&&sel.verse_key===vk&&sel.page===page&&sel.from===pos&&sel.to===pos){
    sessionState.sel=null;
  }else if(!sel||sel.verse_key!==vk||sel.page!==page){
    sessionState.sel={verse_key:vk,page:page,from:pos,to:pos,texts:[el.textContent]};
  }else{
    sel.from=Math.min(sel.from,pos);sel.to=Math.max(sel.to,pos);
    var data=pageDataCache[page],texts=[];
    if(data)data.lines.forEach(function(line){line.words.forEach(function(w){
      if(w.type==="word"&&w.verse_key===vk&&w.position>=sel.from&&w.position<=sel.to)texts.push(w.text);
    });});
    sel.texts=texts.length?texts:[el.textContent];
  }
  sessionState.noteFor=null;
  refreshSelMarks(); renderTeacherDock(); /* تحديث جزئي: الكلمة والشريط فقط */
};
function refreshSelMarks(){
  var sel=sessionState.sel;
  document.querySelectorAll("#realPage .mword").forEach(function(el){
    var on=!!(sel&&el.getAttribute("data-vk")===sel.verse_key&&
      +el.getAttribute("data-page")===sel.page&&
      +el.getAttribute("data-pos")>=sel.from&&+el.getAttribute("data-pos")<=sel.to);
    el.classList.toggle("msel",on);
  });
}
/* ضغطة طويلة على الكلمة في جلسة المعلم: تحديدها وحدها وفتح أنواع الخطأ
   مباشرة في الشريط الثابت، دون أن تلغيها نقرة رفع الإصبع التالية. */
window.sessionWordLongPress=function(el){
  if(window.__rattelPage!=="session"||!profile||profile.role==="student")return false;
  var vk=el.getAttribute("data-vk"),pos=+el.getAttribute("data-pos"),page=+el.getAttribute("data-page");
  if(!vk||!pos||!page)return false;
  sessionState.sel={verse_key:vk,page:page,from:pos,to:pos,texts:[el.textContent]};
  sessionState.noteFor=null;
  suppressSessionClickUntil=Date.now()+700;
  buzz(28);
  refreshSelMarks(); renderTeacherDock();
  return true;
};
var longPressTimer=0,longPressStart=null;
function cancelLongPress(){ if(longPressTimer)clearTimeout(longPressTimer); longPressTimer=0; longPressStart=null; }
document.addEventListener("pointerdown",function(e){
  if(window.__rattelPage!=="session"||!profile||profile.role==="student")return;
  var el=e.target&&e.target.closest?e.target.closest("#realPage .mword[data-vk]"):null;
  if(!el||el.classList.contains("mblank")||el.classList.contains("mdefect"))return;
  cancelLongPress();
  longPressStart={x:e.clientX,y:e.clientY};
  longPressTimer=setTimeout(function(){
    longPressTimer=0;
    if(el.isConnected)window.sessionWordLongPress(el);
  },450);
},true);
document.addEventListener("pointermove",function(e){
  if(longPressStart&&(Math.abs(e.clientX-longPressStart.x)>12||
     Math.abs(e.clientY-longPressStart.y)>12))cancelLongPress();
},true);
["pointerup","pointercancel","pointerleave"].forEach(function(ev){
  document.addEventListener(ev,cancelLongPress,true);
});
document.addEventListener("contextmenu",function(e){
  if(window.__rattelPage==="session"&&e.target&&e.target.closest&&
     e.target.closest("#realPage .mword"))e.preventDefault();
},true);
window.setErrNote=function(v){sessionState.note=v;};
window.clearSessionSel=function(){sessionState.sel=null;sessionState.note="";refreshSelMarks();renderTeacherDock();};
window.saveSessionError=async function(cat){
  var w=wardById(sessionState.wardId),sel=sessionState.sel;
  if(!w||!sel||sessionState.savingError)return;
  if(cat&&ERR_CATS[cat])sessionState.cat=cat;
  var parts=sel.verse_key.split(":");
  var body={ward_id:w.id,student_id:w.student_id,page:sel.page,
    surah:+parts[0],ayah:+parts[1],word_index:sel.from-1,
    word_text:sel.texts.join(" "),category:sessionState.cat,
    note:null,created_by:profile.id,
    verse_key:sel.verse_key,word_position_from:sel.from,word_position_to:sel.to};
  sessionState.savingError=true; renderTeacherDock();
  try{
    var rows;
    try{
      rows=await sbFetch("/rest/v1/errors",{method:"POST",prefer:"return=representation",body:body});
    }catch(e){
      if(!/verse_key|word_position/.test(e.message||""))throw e;
      var legacy=Object.assign({},body);
      delete legacy.verse_key;delete legacy.word_position_from;delete legacy.word_position_to;
      rows=await sbFetch("/rest/v1/errors",{method:"POST",prefer:"return=representation",body:legacy});
      toast("سُجّل الخطأ، لكن قاعدة البيانات تحتاج تنفيذ قسم أعمدة verse_key في المخطط");
    }
    var saved=(rows&&rows[0])||body;
    if(rows&&rows[0])cache.errors.push(rows[0]);
    /* مكدس أخطاء هذه الجلسة لزر «تراجع عن آخر خطأ» */
    if(saved.id){
      sessionState.myErrorIds=sessionState.myErrorIds||[];
      sessionState.myErrorIds.push(saved.id);
      sessionState.undoArm=0;
    }
    broadcastLiveError(saved);
    /* تحديث جزئي: تلوين الكلمة وإضافتها لقائمة الأخطاء دون إعادة رسم الشاشة */
    document.querySelectorAll("#realPage .mword").forEach(function(el){
      if(el.getAttribute("data-vk")===sel.verse_key&&+el.getAttribute("data-page")===sel.page&&
         +el.getAttribute("data-pos")>=sel.from&&+el.getAttribute("data-pos")<=sel.to){
        el.classList.remove("msel"); el.classList.add("err-open","mfresh");
      }
    });
    var list=document.getElementById("sessionErrList");
    if(list){
      if(list.querySelector(".empty"))list.innerHTML="";
      var div=document.createElement("div"); div.className="student";
      div.setAttribute("data-err-id",saved.id||"");
      div.innerHTML='<span class="pinfo"><b>'+esc(saved.word_text||"كلمة")+' · '+esc(ERR_CATS[saved.category]||saved.category)+'</b>'+
        '<small>'+esc(surahNameOf(saved.surah||0))+' · آية '+ar(saved.ayah||0)+' · صفحة '+ar(saved.page)+' · مفتوح</small></span>';
      list.insertBefore(div,list.firstChild);
      var cnt=document.getElementById("sessionErrCount");
      if(cnt)cnt.textContent=ar(wardErrors(w.id).length);
    }
    sessionState.sel=null;
    sessionState.noteFor=saved.id?saved:null; /* ملاحظة اختيارية بعد الحفظ دون تعطيل */
    buzz(18);
    toast("سُجّل خطأ "+ERR_CATS[sessionState.cat]+" ووصل الطالب فورًا");
  }catch(e){toast(netErr(e));}
  sessionState.savingError=false; renderTeacherDock();
};
window.addErrorNote=async function(){
  var err=sessionState.noteFor; if(!err)return;
  var input=document.getElementById("dockNoteInput");
  var note=input?input.value.trim():"";
  sessionState.noteFor=null; renderTeacherDock();
  if(!note)return;
  try{
    var rows=await sbFetch("/rest/v1/errors?id=eq."+err.id,
      {method:"PATCH",prefer:"return=representation",body:{note:note}});
    var saved=(rows&&rows[0])||Object.assign({},err,{note:note});
    cache.errors=(cache.errors||[]).map(function(e){return e.id===err.id?saved:e;});
    broadcastLiveError(saved);
    toast("أُضيفت الملاحظة ووصلت الطالب");
  }catch(e){toast(netErr(e));}
};
window.dismissErrorNote=function(){sessionState.noteFor=null;renderTeacherDock();};
/* تراجع عن آخر خطأ سجّله المعلم في هذه الجلسة: تأكيد خفيف بضغطتين على
   نفس الزر، حذف من قاعدة البيانات عبر RPC آمنة، وبث الحذف للطالب فيختفي
   الخطأ من شاشته فورًا. يتكرر التراجع ما بقي في مكدس الجلسة أخطاء. */
function undoErrorButtonHtml(){
  var n=(sessionState.myErrorIds||[]).length;
  var armed=sessionState.undoArm&&Date.now()-sessionState.undoArm<4000;
  return '<button class="btn ghost dock-undo'+(armed?" armed":"")+'" onclick="undoLastSessionError()"'+
    ((!n||sessionState.undoing)?" disabled":"")+'>'+lucide("rotateCcw")+' '+
    (sessionState.undoing?"جارٍ حذف آخر خطأ…":
     armed?"تأكيد حذف آخر خطأ؟ اضغط مرة أخرى":
     "تراجع عن آخر خطأ"+(n?" ("+ar(n)+" في هذه الجلسة)":""))+'</button>';
}
window.undoLastSessionError=async function(){
  var stack=sessionState.myErrorIds||[];
  if(!stack.length||sessionState.undoing)return;
  if(!sessionState.undoArm||Date.now()-sessionState.undoArm>=4000){
    sessionState.undoArm=Date.now(); buzz(12); renderTeacherDock();
    setTimeout(function(){
      if(sessionState.undoArm&&Date.now()-sessionState.undoArm>=4000){
        sessionState.undoArm=0; renderTeacherDock();
      }
    },4100);
    return;
  }
  sessionState.undoArm=0;
  var errId=stack[stack.length-1];
  var err=(cache.errors||[]).filter(function(e){return e.id===errId;})[0];
  sessionState.undoing=true; renderTeacherDock();
  try{
    try{
      await rpc("delete_session_error",{p_error_id:errId});
    }catch(e1){
      if(!/delete_session_error|schema cache|Could not find/i.test(e1.message||""))throw e1;
      /* قسم الحذف غير منفذ بعد: محاولة حذف مباشر (تنجح فقط إن وُجدت
         سياسة حذف)، وإلا رسالة صريحة ولا يُحذف شيء من الشاشة وحدها. */
      try{
        var del=await sbFetch("/rest/v1/errors?id=eq."+encodeURIComponent(errId),
          {method:"DELETE",prefer:"return=representation"});
        if(!Array.isArray(del)||!del.length)throw new Error("لم يُحذف الخطأ");
      }catch(e2){
        throw new Error("التراجع عن الخطأ يحتاج تنفيذ قسم delete_session_error في نهاية backend/supabase/schema.sql على Supabase أولًا");
      }
    }
    sessionState.myErrorIds=stack.filter(function(id){return id!==errId;});
    cache.errors=(cache.errors||[]).filter(function(e){return e.id!==errId;});
    if(sessionState.noteFor&&sessionState.noteFor.id===errId)sessionState.noteFor=null;
    broadcastLiveErrorDeleted(errId,sessionState.wardId);
    /* تحديث جزئي: فك تلوين الكلمة (مع بقاء أي خطأ آخر عليها) وحذف سطرها */
    var remaining=wardErrors(sessionState.wardId);
    document.querySelectorAll("#realPage .mword").forEach(function(el){
      var hit=errorForWord(remaining,el.getAttribute("data-vk"),+el.getAttribute("data-pos"));
      el.classList.remove("err-open","err-reviewed","err-fixed","mfresh");
      if(hit)el.classList.add(errStatusClass(hit.status));
    });
    var row=document.querySelector('#sessionErrList [data-err-id="'+errId+'"]');
    if(row)row.remove();
    var list=document.getElementById("sessionErrList");
    if(list&&!list.children.length)
      list.innerHTML=emptyBox("لا أخطاء مسجلة في هذا الورد بعد. اضغط الكلمة الخطأ لتسجيلها.");
    var cnt=document.getElementById("sessionErrCount");
    if(cnt)cnt.textContent=ar(remaining.length);
    buzz(18);
    toast("حُذف آخر خطأ"+(err&&err.word_text?" «"+err.word_text+"»":"")+" واختفى من شاشة الطالب");
  }catch(e){ toast(netErr(e)); }
  sessionState.undoing=false; renderTeacherDock();
};
window.approveCorrection=async function(id){
  loading(true);
  try{await rpc("approve_error_correction",{p_error_id:id});toast("اعتُمد التصحيح");await loadRealData();}
  catch(e){toast(netErr(e));}
  loading(false);renderReal("session");
};
window.sessionDecide=async function(approve){
  var id=sessionState.wardId; if(!id||sessionState.deciding)return;
  sessionState.deciding=true; loading(true);
  try{
    await rpc(approve?"approve_ward":"repeat_ward",{p_ward_id:id});
    var grade=computeWardGrade(id,sessionState.pages,wardErrors(id));
    recordWardGrade(id,grade); /* حفظ تاريخي إن فُعّل قسمه؛ صامت قبل ذلك */
    var payload={kind:"decision",from:liveCall?liveCall.role:"teacher",wardId:id,
      approve:!!approve,grade:grade,
      errors:wardErrors(id).map(function(e){return {id:e.id,word_text:e.word_text,
        category:e.category,note:e.note||null,verse_key:e.verse_key||null,
        surah:e.surah,ayah:e.ayah,page:e.page,status:e.status,
        word_position_from:e.word_position_from,word_position_to:e.word_position_to};})};
    /* النتيجة تصل الطالب فورًا عبر قناة الجلسة، لا بانتظار المزامنة الدورية */
    if(liveCall&&liveCall.wardId===id)liveSendSignal(payload);
    sessionState.result={wardId:id,approve:!!approve,grade:grade,errors:payload.errors};
    toast(approve?"اعتُمد الإتقان وفُتح الورد التالي":"طُلبت إعادة الورد");
    await loadRealData();
    var w=wardById(id);
    if(w)sessionState.result.nextWard=nextReadyWard(w);
    renderReal("session",true);
  }catch(e){toast(netErr(e));}
  sessionState.deciding=false; loading(false);
};

/* ===== التسميع الصوتي: بطاقة تسجيل حية + مشغلات المعلم ===== */
var audioUrlCache={};
function audioSentAt(w){
  if(!w)return "";
  if(w.audio_sent_at)return w.audio_sent_at;
  var m=String(w.audio_path||"").match(/-(\d{12,})\.[a-z0-9]+$/i);
  if(m){ var d=new Date(parseInt(m[1],10)); if(!isNaN(d.getTime()))return d.toISOString(); }
  return w.updated_at||w.requested_at||"";
}
async function signedAudioUrl(path){
  if(!path)return "";
  var hit=audioUrlCache[path];
  if(hit&&hit.url&&hit.expires>Date.now()+60000)return hit.url;
  if(hit&&hit.promise)return hit.promise;
  var promise=(async function(){
    var s=await sbFetch("/storage/v1/object/sign/recitations/"+path,
      {method:"POST",body:{expiresIn:3600}});
    if(!s||!s.signedURL)throw new Error("تعذر تجهيز رابط التسجيل الصوتي");
    var url=SB_URL+"/storage/v1"+s.signedURL;
    audioUrlCache[path]={url:url,expires:Date.now()+55*60*1000};
    return url;
  })();
  audioUrlCache[path]={promise:promise};
  try{ return await promise; }
  catch(e){ delete audioUrlCache[path]; throw e; }
}
function ensureWardAudio(w,page){
  if(!w||!w.audio_path)return;
  var hit=audioUrlCache[w.audio_path];
  if(hit&&(hit.url||hit.promise||hit.error))return;
  audioUrlCache[w.audio_path]={loading:true};
  signedAudioUrl(w.audio_path).then(function(){
    if(window.__rattelPage===page&&!livePageBusy())renderReal(page,true);
  }).catch(function(e){
    audioUrlCache[w.audio_path]={error:netErr(e)};
    if(window.__rattelPage===page&&!livePageBusy())renderReal(page,true);
  });
}
function wardAudioPlayer(w,page){
  if(!w||!w.audio_path)return "";
  ensureWardAudio(w,page);
  var hit=audioUrlCache[w.audio_path]||{};
  if(hit.url)return '<audio controls preload="metadata" src="'+esc(hit.url)+'"></audio>';
  if(hit.error)return '<div class="rec-error">'+esc(hit.error)+'</div>'+
    '<button class="btn ghost" onclick="retryWardAudio(\''+w.id+'\',\''+page+'\')">إعادة فتح التسجيل</button>';
  return '<div class="audio-loading">جارٍ تجهيز مشغّل التسجيل…</div>';
}
window.retryWardAudio=function(wardId,page){
  var w=wardById(wardId); if(!w||!w.audio_path)return;
  delete audioUrlCache[w.audio_path];
  ensureWardAudio(w,page||window.__rattelPage||"dash");
  renderReal(page||window.__rattelPage||"dash",true);
};
window.retrySessionAudio=function(){
  var w=wardById(sessionState.wardId); if(!w)return;
  if(w.audio_path)delete audioUrlCache[w.audio_path];
  sessionState.audioUrl=""; sessionState.audioError="";
  renderReal("session",true);
  signedAudioUrl(w.audio_path).then(function(url){
    sessionState.audioUrl=url; renderReal("session",true);
  }).catch(function(e){ sessionState.audioError=netErr(e); renderReal("session",true); });
};
window.deleteWardAudio=async function(wardId,page){
  var w=wardById(wardId); if(!w||!w.audio_path)return;
  if(!window.confirm("حذف تسجيل "+studentName(w.student_id)+" لهذا الورد نهائيًا؟\nسيُحذف الملف الصوتي ويصل الطالب إشعار، ويمكنه إرسال تسجيل جديد."))
    return;
  loading(true);
  try{
    var oldPath=await rpc("delete_ward_audio",{p_ward_id:wardId});
    oldPath=(typeof oldPath==="string"&&oldPath)||w.audio_path;
    var storageOk=true;
    try{
      await sbFetch("/storage/v1/object/recitations/"+oldPath,{method:"DELETE"});
    }catch(e){ storageOk=false; }
    delete audioUrlCache[oldPath];
    w.audio_path=null; w.audio_sent_at=null;
    if(sessionState.wardId===wardId){sessionState.audioUrl="";sessionState.audioError="";}
    toast(storageOk?"حُذف التسجيل وأُشعر الطالب، ويمكنه إرسال تسجيل جديد"
      :"حُذف ربط التسجيل وأُشعر الطالب، لكن تعذر حذف الملف من التخزين");
    renderReal(page||window.__rattelPage||"dash",true);
  }catch(e){
    var m=netErr(e);
    toast(/delete_ward_audio|function|schema cache/i.test(m)
      ?"حذف التسجيل يحتاج تنفيذ قسم قاعدة البيانات الأخير أولًا":m);
  }
  loading(false);
};
function audioInboxSection(){
  var items=(cache.wards||[]).filter(function(w){return !!w.audio_path&&(profile.role!=="admin"||adminHandles(w.student_id));}).slice();
  items.sort(function(a,b){
    return String(audioSentAt(b)).localeCompare(String(audioSentAt(a)));
  });
  items=items.slice(0,20);
  var body=items.length?items.map(function(w){
    var p=planOf(w);
    return '<div class="card audio-item"><div class="audio-item-head">'+
      '<span class="avatar">'+esc((studentName(w.student_id)||"ط").charAt(0))+'</span>'+
      '<span class="pinfo"><b>'+esc(studentName(w.student_id))+'</b><small>'+
      esc(PLAN_NAMES[p.type]||"ورد")+' · ورد '+ar(w.seq)+' · الصفحات '+ar(w.page_from)+'–'+ar(w.page_to)+
      '<br>أُرسل: '+esc(fmtDateTime(audioSentAt(w)))+'</small></span>'+pillFor(w.status)+'</div>'+
      wardAudioPlayer(w,"dash")+
      '<div class="audio-item-actions"><button class="btn" onclick="openSession(\''+w.id+'\')">فتح جلسة التسميع</button>'+
      '<button class="btn ghost" style="color:#b3261e;border-color:rgba(179,38,30,.4)" onclick="deleteWardAudio(\''+w.id+'\',\'dash\')">حذف التسجيل</button></div></div>';
  }).join(""):emptyBox("لا تسميعات صوتية واصلة بعد. عندما يرسل طالب تسجيله سيظهر هنا فورًا مع مشغّل مباشر.");
  return '<div class="sec"><h2>التسميعات الصوتية الواصلة</h2><span>'+ar(items.length)+'</span></div>'+
    '<div class="audio-inbox">'+body+'</div>';
}

var recorder=null,recChunks=[],recWardId=null;
var recState={wardId:null,phase:"idle",blob:null,url:"",duration:0,elapsed:0,
  startedAt:0,stream:null,audioCtx:null,analyser:null,raf:0,timer:0,
  uploadPct:0,sentAt:"",error:"",finishing:false,cancelling:false};
function micErrorMessage(e){
  var n=(e&&e.name)||"";
  if(n==="NotAllowedError"||n==="SecurityError")
    return "إذن الميكروفون مرفوض، اسمح لرُتِّل بالميكروفون من إعدادات أندرويد ثم حاول مرة أخرى";
  if(n==="NotReadableError"||n==="AbortError")
    return "الميكروفون مشغول أو تعذر تشغيله، أغلق أي تطبيق يستخدمه وحاول مرة أخرى";
  if(n==="NotFoundError"||n==="OverconstrainedError")
    return "لا يوجد ميكروفون متاح على هذا الجهاز";
  return "تعذر فتح الميكروفون"+(n?" ("+n+")":"")+"، حاول مرة أخرى";
}
async function ensureMicPermission(){
  try{
    if(!window.Android||!Android.hasMicPermission)return true;
    if(Android.hasMicPermission())return true;
    if(Android.requestMicPermission)Android.requestMicPermission();
    for(var i=0;i<50;i++){
      await new Promise(function(r){setTimeout(r,300);});
      if(Android.hasMicPermission())return true;
    }
    return false;
  }catch(e){ return true; }
}
function recElapsedNow(){
  var base=recState.elapsed||0;
  if(recState.phase==="recording"&&recState.startedAt)
    base+=(Date.now()-recState.startedAt)/1000;
  return base;
}
function recWaveBars(){
  var out="";
  for(var i=0;i<28;i++)out+='<i style="height:'+(10+((i*7)%18))+'px"></i>';
  return out;
}
function recitationCard(w){
  if(recState.wardId!==w.id&&["idle","sent","error"].indexOf(recState.phase)>=0){
    recState={wardId:w.id,phase:"idle",blob:null,url:"",duration:0,elapsed:0,startedAt:0,
      stream:null,audioCtx:null,analyser:null,raf:0,timer:0,uploadPct:0,sentAt:"",error:"",
      finishing:false,cancelling:false};
  }
  var phase=recState.wardId===w.id?recState.phase:"idle";
  var stateLabel=phase==="recording"?"جارٍ التسجيل":phase==="paused"?"متوقف مؤقتًا":
    phase==="starting"?"فتح الميكروفون":phase==="preview"?"معاينة قبل الإرسال":
    phase==="uploading"?"جارٍ الإرسال":phase==="sent"?"تم الإرسال":
    w.audio_path?"يوجد تسجيل مرسَل":"جاهز للتسجيل";
  var stateCls=(phase==="recording"||phase==="paused"||phase==="starting")?" live":
    (phase==="sent"||w.audio_path)?" sent":"";
  var body="";
  if(phase==="starting"){
    body='<div class="rec-main"><button class="mic-btn starting" disabled aria-label="جارٍ فتح الميكروفون">'+micIcon()+'</button>'+
      '<p class="rec-hint"><b>جارٍ فتح الميكروفون…</b><br>اسمح بالإذن إن ظهر لك، ثم ابدأ التسميع فور ظهور المؤقّت والموجة.</p></div>';
  }else if(phase==="recording"||phase==="paused"){
    body='<div class="rec-live'+(phase==="paused"?" paused":"")+'"><div class="rec-live-top">'+
      '<div class="rec-live-label"><span class="rec-dot"></span>'+(phase==="paused"?"التسجيل متوقف مؤقتًا":"جارٍ التسجيل الآن")+'</div>'+
      '<div class="rec-timer" id="recTimer">'+fmtDuration(recElapsedNow())+'</div></div>'+
      '<div class="rec-wave" id="recWave" aria-hidden="true">'+recWaveBars()+'</div>'+
      '<p style="margin:4px 0 0;color:#d7e8e6;line-height:1.8;position:relative;z-index:1">'+
      (phase==="paused"?"اضغط «استئناف» للمتابعة من نفس المكان، أو «إنهاء» لسماع التسجيل قبل إرساله.":
        "سمّع وردك الآن؛ الموجة تتحرك مع صوتك حتى تطمئن أن الميكروفون يعمل.")+'</p>'+
      '<div class="rec-actions">'+
      (phase==="paused"
        ?'<button class="btn ghost" onclick="resumeRecitation()">استئناف التسجيل</button>'
        :'<button class="btn ghost" onclick="pauseRecitation()">إيقاف مؤقت</button>')+
      '<button class="btn" onclick="finishRecitation()">إنهاء ومعاينة</button></div>'+
      '<button class="rec-cancel" onclick="cancelRecitation()">إلغاء هذا التسجيل</button></div>';
  }else if(phase==="preview"&&recState.url){
    body='<div class="rec-preview"><b>استمع إلى تسميعك قبل الإرسال</b>'+
      '<small>المدة '+fmtDuration(recState.duration)+' · لن يصل إلى المعلم إلا بعد ضغط «إرسال التسميع للمعلم».</small>'+
      '<audio controls preload="metadata" src="'+esc(recState.url)+'"></audio>'+
      (recState.error?'<div class="rec-error">'+esc(recState.error)+' يمكنك المحاولة مرة أخرى دون إعادة التسجيل.</div>':"")+
      '<div class="rec-send-actions"><button class="btn" onclick="sendRecitation()">إرسال التسميع للمعلم</button>'+
      '<button class="btn ghost" onclick="rerecordRecitation()">إعادة التسجيل</button></div></div>';
  }else if(phase==="uploading"){
    body='<div class="rec-upload"><div class="rec-upload-row"><span>جارٍ رفع التسميع إلى المعلم…</span>'+
      '<span id="recUploadPct">'+ar(Math.round(recState.uploadPct))+'٪</span></div>'+
      '<div class="rec-upload-track"><i id="recUploadBar" style="width:'+Math.max(2,Math.min(100,recState.uploadPct))+'%"></i></div>'+
      '<p class="rec-hint" style="text-align:start;margin-inline:0">ابقَ في هذه الشاشة لحظات حتى تظهر رسالة «تم الإرسال».</p></div>';
  }else if(phase==="sent"){
    body='<div class="rec-sentbox"><b>تم إرسال تسميعك إلى المعلم بنجاح</b>'+
      '<small>وقت الإرسال: '+esc(fmtDateTime(recState.sentAt||audioSentAt(w)))+
      ' · سيجده المعلم في «التسميعات الصوتية الواصلة» وفي جلسة التسميع.</small>'+
      (recState.url?'<audio controls preload="metadata" src="'+esc(recState.url)+'"></audio>':wardAudioPlayer(w,"home"))+
      '</div><div class="rec-main"><button class="mic-btn" onclick="startRecitation(\''+w.id+'\')" aria-label="تسجيل بديل">'+micIcon()+'</button>'+
      '<p class="rec-hint">تريد تغييره؟ اضغط الميكروفون لتسجيل بديل، ولن يُستبدل الحالي إلا بعد إرسال الجديد.</p></div>';
  }else{
    var existing=w.audio_path?'<div class="rec-existing"><b>تسجيلك المرسَل لهذا الورد</b>'+
      '<small>أُرسل: '+esc(fmtDateTime(audioSentAt(w)))+' · يمكنك الاستماع إليه أو استبداله بتسجيل جديد.</small>'+
      wardAudioPlayer(w,"home")+'</div>':"";
    body=(recState.error?'<div class="rec-error">'+esc(recState.error)+'</div>':"")+existing+
      '<div class="rec-main"><button class="mic-btn" onclick="startRecitation(\''+w.id+'\')" aria-label="بدء تسجيل التسميع">'+micIcon()+'</button>'+
      '<p class="rec-hint"><b>'+(w.audio_path?"اضغط الميكروفون لاستبدال التسجيل":"اضغط الميكروفون وابدأ التسميع")+'</b><br>'+
      'سيظهر مؤقّت وموجة صوت حية، وبعد الإنهاء تسمع التسجيل أولًا ثم ترسله للمعلم.</p></div>';
  }
  return '<div class="card rec-card"><div class="rec-head">'+cardIcon("mic","gold")+
    '<span class="pinfo"><h3>التسميع الصوتي</h3><p>'+esc(PLAN_NAMES[planOf(w).type]||"الورد")+
    ' · ورد '+ar(w.seq)+' · الصفحات '+ar(w.page_from)+'–'+ar(w.page_to)+'</p></span>'+
    '<span class="rec-state'+stateCls+'">'+esc(stateLabel)+'</span></div>'+body+'</div>';
}
function micIcon(){
  return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2.5" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3.5M8.5 21.5h7"/></svg>';
}
function stopRecVisuals(){
  if(recState.raf)cancelAnimationFrame(recState.raf);
  if(recState.timer)clearInterval(recState.timer);
  recState.raf=0; recState.timer=0;
}
function cleanupRecStream(){
  stopRecVisuals();
  if(recState.stream)recState.stream.getTracks().forEach(function(t){t.stop();});
  recState.stream=null; recState.analyser=null;
  if(recState.audioCtx){ try{recState.audioCtx.close();}catch(e){} recState.audioCtx=null; }
}
function drawRecWave(){
  var wave=document.getElementById("recWave");
  if(!wave||recState.phase!=="recording")return;
  var bars=wave.children, levels=[];
  if(recState.analyser){
    var data=new Uint8Array(recState.analyser.frequencyBinCount);
    recState.analyser.getByteFrequencyData(data);
    for(var i=0;i<bars.length;i++){
      var idx=Math.floor(Math.pow(i/bars.length,1.35)*data.length*.72)+2;
      levels.push(data[Math.min(data.length-1,idx)]/255);
    }
  }else{
    var t=Date.now()/180;
    for(var j=0;j<bars.length;j++)levels.push(.25+.55*Math.abs(Math.sin(t+j*.55)));
  }
  for(var k=0;k<bars.length;k++){
    var h=8+Math.pow(levels[k]||0,1.25)*66;
    bars[k].style.height=h.toFixed(1)+"px";
  }
  recState.raf=requestAnimationFrame(drawRecWave);
}
function startRecVisuals(){
  stopRecVisuals();
  recState.timer=setInterval(function(){
    var el=document.getElementById("recTimer");
    if(el)el.textContent=fmtDuration(recElapsedNow());
  },250);
  drawRecWave();
}
window.startRecitation=async function(wardId){
  if(["starting","recording","paused","uploading"].indexOf(recState.phase)>=0)return;
  if(!navigator.mediaDevices||!window.MediaRecorder){
    recState.wardId=wardId; recState.phase="error";
    recState.error="التسجيل الصوتي غير مدعوم على هذا الجهاز أو المتصفح.";
    renderReal("home",true); return;
  }
  if(recState.url&&recState.phase!=="sent"){ try{URL.revokeObjectURL(recState.url);}catch(e){} }
  recState={wardId:wardId,phase:"starting",blob:null,url:"",duration:0,elapsed:0,startedAt:0,
    stream:null,audioCtx:null,analyser:null,raf:0,timer:0,uploadPct:0,sentAt:"",error:"",
    finishing:false,cancelling:false};
  recWardId=wardId; recChunks=[];
  renderReal("home",true);
  if(!(await ensureMicPermission())){
    recState.phase="error";
    recState.error="إذن الميكروفون مرفوض. اسمح لرُتِّل بالميكروفون من إعدادات أندرويد، ثم اضغط الميكروفون مرة أخرى.";
    renderReal("home",true); return;
  }
  try{
    var stream=await navigator.mediaDevices.getUserMedia({audio:true});
    recState.stream=stream;
    try{
      var AC=window.AudioContext||window.webkitAudioContext;
      if(AC){
        recState.audioCtx=new AC();
        var source=recState.audioCtx.createMediaStreamSource(stream);
        recState.analyser=recState.audioCtx.createAnalyser();
        recState.analyser.fftSize=256;
        recState.analyser.smoothingTimeConstant=.72;
        source.connect(recState.analyser);
        if(recState.audioCtx.state==="suspended")recState.audioCtx.resume();
      }
    }catch(e){ recState.analyser=null; }
    recorder=new MediaRecorder(stream);
    recorder.ondataavailable=function(e){if(e.data&&e.data.size)recChunks.push(e.data);};
    recorder.onerror=function(){
      cleanupRecStream();
      recState.phase="error"; recState.error="حدث خطأ أثناء التسجيل، حاول مرة أخرى.";
      renderReal("home",true);
    };
    recorder.onstop=function(){
      var wasCancel=recState.cancelling;
      var blob=new Blob(recChunks,{type:(recorder&&recorder.mimeType)||"audio/webm"});
      cleanupRecStream();
      if(wasCancel){
        recState.phase="idle"; recState.blob=null; recState.url=""; recState.elapsed=0;
        renderReal("home",true); toast("أُلغي التسجيل ولم يُرسل شيء"); return;
      }
      recState.blob=blob;
      recState.duration=recState.elapsed;
      recState.url=URL.createObjectURL(blob);
      recState.phase="preview";
      buzz(35); renderReal("home",true);
    };
    recorder.start(250);
    recState.phase="recording"; recState.startedAt=Date.now(); recState.elapsed=0;
    buzz(25); renderReal("home",true); startRecVisuals();
  }catch(e){
    cleanupRecStream();
    recState.phase="error"; recState.error=micErrorMessage(e);
    renderReal("home",true);
  }
};
window.pauseRecitation=function(){
  if(!recorder||recState.phase!=="recording")return;
  if(!recorder.pause){ toast("الإيقاف المؤقت غير مدعوم على هذا الجهاز؛ أنهِ التسجيل أو ألغِه"); return; }
  recState.elapsed=recElapsedNow(); recState.startedAt=0;
  recorder.pause(); recState.phase="paused";
  stopRecVisuals(); buzz(15); renderReal("home",true);
};
window.resumeRecitation=function(){
  if(!recorder||recState.phase!=="paused")return;
  recorder.resume(); recState.phase="recording"; recState.startedAt=Date.now();
  buzz(15); renderReal("home",true); startRecVisuals();
};
window.finishRecitation=function(){
  if(!recorder||["recording","paused"].indexOf(recState.phase)<0)return;
  recState.elapsed=recElapsedNow(); recState.startedAt=0;
  recState.finishing=true; stopRecVisuals();
  try{ recorder.stop(); }catch(e){
    cleanupRecStream(); recState.phase="error";
    recState.error="تعذر إنهاء التسجيل، حاول مرة أخرى."; renderReal("home",true);
  }
};
window.cancelRecitation=function(){
  if(!recorder||["recording","paused"].indexOf(recState.phase)<0)return;
  recState.cancelling=true; stopRecVisuals();
  try{ recorder.stop(); }catch(e){ cleanupRecStream(); recState.phase="idle"; renderReal("home",true); }
};
window.rerecordRecitation=function(){
  var wardId=recState.wardId;
  if(recState.url){ try{URL.revokeObjectURL(recState.url);}catch(e){} }
  recState.phase="idle"; recState.blob=null; recState.url="";
  window.startRecitation(wardId);
};
window.toggleRecord=function(wardId){
  if(recState.phase==="recording"||recState.phase==="paused")window.finishRecitation();
  else window.startRecitation(wardId);
};
function uploadBlobWithProgress(path,blob,onProgress){
  return new Promise(function(resolve,reject){
    var xhr=new XMLHttpRequest();
    xhr.open("POST",SB_URL+"/storage/v1/object/recitations/"+path,true);
    xhr.setRequestHeader("apikey",SB_KEY);
    xhr.setRequestHeader("Authorization","Bearer "+session.access_token);
    xhr.setRequestHeader("Content-Type",blob.type||"audio/webm");
    xhr.setRequestHeader("x-upsert","true");
    xhr.upload.onprogress=function(e){
      if(e.lengthComputable)onProgress(Math.round(e.loaded*100/e.total));
      else onProgress(Math.min(90,(recState.uploadPct||0)+8));
    };
    xhr.onload=function(){
      if(xhr.status>=200&&xhr.status<300){ onProgress(100); resolve(); }
      else reject(new Error("تعذر رفع التسجيل ("+xhr.status+") — تأكد من تشغيل قسم التخزين في قاعدة البيانات"));
    };
    xhr.onerror=function(){ reject(new Error("Failed to fetch")); };
    xhr.send(blob);
  });
}
window.sendRecitation=async function(){
  var wardId=recState.wardId, blob=recState.blob;
  if(!wardId||!blob||recState.phase!=="preview")return;
  recState.phase="uploading"; recState.uploadPct=0; recState.error="";
  renderReal("home",true);
  try{
    var ext=(blob.type.indexOf("mp4")>=0||blob.type.indexOf("aac")>=0)?"m4a":"webm";
    var path=profile.id+"/"+wardId+"-"+Date.now()+"."+ext;
    await uploadBlobWithProgress(path,blob,function(pct){
      recState.uploadPct=pct;
      var bar=document.getElementById("recUploadBar"),label=document.getElementById("recUploadPct");
      if(bar)bar.style.width=Math.max(2,Math.min(100,pct))+"%";
      if(label)label.textContent=ar(Math.round(pct))+"٪";
    });
    var rows=await rpc("set_ward_audio",{p_ward_id:wardId,p_path:path});
    var saved=Array.isArray(rows)?rows[0]:rows;
    recState.sentAt=(saved&&saved.audio_sent_at)||new Date().toISOString();
    recState.phase="sent"; recState.uploadPct=100;
    var w=wardById(wardId);
    if(w){ w.audio_path=path; w.audio_sent_at=recState.sentAt; }
    delete audioUrlCache[path];
    buzz([35,40,35]);
    try{ await loadRealData(); }catch(e){}
    var fresh=wardById(wardId);
    if(fresh&&!fresh.audio_sent_at)fresh.audio_sent_at=recState.sentAt;
    renderReal("home",true);
    toast("تم إرسال تسميعك الصوتي للمعلم");
  }catch(e){
    recState.phase="preview";
    recState.error=netErr(e);
    renderReal("home",true);
    toast(netErr(e));
  }
};

/* ===== المكافآت ===== */
function rewardsPage(){
  var list=(cache.rewards||[]);
  if(profile.role==="student"){
    return header("مكافآتي","مكافآت أسبوعية من معلمك")+
      (list.length?list.map(function(r){
        return '<div class="student"><span class="pinfo"><b>'+esc(r.title)+'</b><small>'+
          esc(r.description||"")+' · أسبوع '+esc(r.week_start)+'</small></span>'+
          '<span class="pill '+(r.status==="given"?"ok":"due")+'">'+
          (r.status==="given"?"مُنحت":r.status==="earned"?"استحققْتَها":"قيد التحقيق")+'</span></div>';
      }).join(""):emptyBox("لا مكافآت بعد. أكمل وردك هذا الأسبوع."));
  }
  var students=cache.students.filter(function(s){return s.role==="student";});
  var opts=students.map(function(s){return '<option value="'+s.id+'">'+esc(s.name||"طالب")+'</option>';}).join("");
  return header("المكافآت الأسبوعية","تحفيز هادئ بلا منافسة")+
    (students.length?'<div class="card form"><label>الطالب<select id="rewardStudent">'+opts+'</select></label>'+
      '<label>عنوان المكافأة<input class="field" id="rewardTitle" placeholder="مثال: إتمام ورد الأسبوع"></label>'+
      '<label>وصف<input class="field" id="rewardDesc" placeholder="اختياري"></label>'+
      '<button class="btn" onclick="createReward()">إنشاء مكافأة هذا الأسبوع</button></div>'
      :emptyBox("لا طلاب بعد."))+
    '<div style="display:flex;flex-direction:column;gap:9px">'+
    (list.length?list.map(function(r){
      return '<div class="student"><span class="pinfo"><b>'+esc(r.title)+'</b><small>'+
        esc(studentName(r.student_id))+' · أسبوع '+esc(r.week_start)+' · '+
        (r.status==="given"?"مُنحت":r.status==="earned"?"مستحقة":"قيد التحقيق")+'</small></span>'+
        (r.status!=="given"?'<button class="pill ok" onclick="markReward(\''+r.id+'\',\''+(r.status==="pending"?"earned":"given")+'\')">'+
          (r.status==="pending"?"استحقها":"تعليمها مُنحت")+'</button>':"")+'</div>';
    }).join(""):emptyBox("لا مكافآت منشأة بعد."))+'</div>';
}
window.createReward=async function(){
  var title=val("rewardTitle");if(!title){toast("اكتب عنوان المكافأة");return;}
  var d=new Date();d.setDate(d.getDate()-d.getDay());
  var week=d.toISOString().slice(0,10);
  loading(true);
  try{
    await sbFetch("/rest/v1/rewards",{method:"POST",prefer:"return=minimal",body:{
      student_id:document.getElementById("rewardStudent").value,teacher_id:profile.id,
      title:title,description:val("rewardDesc")||null,week_start:week}});
    toast("أُنشئت المكافأة");await loadRealData();renderReal("rewards");
  }catch(e){toast(netErr(e));}
  loading(false);
};
window.markReward=async function(id,status){
  loading(true);
  try{
    var body={status:status};
    if(status==="earned")body.earned_at=new Date().toISOString();
    if(status==="given")body.given_at=new Date().toISOString();
    await sbFetch("/rest/v1/rewards?id=eq."+id,{method:"PATCH",prefer:"return=minimal",body:body});
    toast(status==="given"?"عُلّمت المكافأة مُنحت":"استحق الطالب المكافأة");
    await loadRealData();renderReal("rewards");
  }catch(e){toast(netErr(e));}
  loading(false);
};

/* ===== المتشابهات ===== */
function mutashabihatPage(){
  var list=(cache.errors||[]).filter(function(e){return e.category==="mutashabihat";});
  return header("المتشابهات","مواضع أخطائك في الآيات المتشابهة")+
    (list.length?list.map(function(e){
      return '<div class="student"><span class="pinfo"><b>'+esc(e.word_text||"موضع متشابه")+'</b><small>'+
        esc(surahNameOf(e.surah||0))+' · آية '+ar(e.ayah||0)+' · صفحة '+ar(e.page)+' · '+
        (e.status==="open"?"يحتاج مراجعة":e.status==="corrected"?"راجعتَه وبانتظار المعلم":"اعتُمد")+'</small></span>'+
        (e.status==="open"?'<button class="pill due" onclick="reviewMutashabihat(\''+e.id+'\')">راجعتها</button>':"")+
        '<button class="pill ok" onclick="openSurah('+(e.surah||1)+');realGo(\'mushaf\')">افتح السورة</button></div>';
    }).join(""):emptyBox("لا أخطاء متشابهات مسجلة عليك. أحسنت."));
}
window.reviewMutashabihat=async function(id){
  loading(true);
  try{
    try{await rpc("mark_mutashabihat_reviewed",{p_error_id:id});}
    catch(e){await rpc("correct_error",{p_error_id:id});}
    toast("أُبلغ معلمك أنك راجعتها");await loadRealData();renderReal("mutashabihat");
  }catch(e){toast(netErr(e));}
  loading(false);
};

/* ===== الإشعارات ===== */
function notificationsPage(){
  var unread=cache.notifications.filter(function(n){return !n.read_at;}).length;
  return header("الإشعارات",unread?ar(unread)+" غير مقروء":"كلها مقروءة")+
    (unread?'<button class="btn ghost" style="margin-top:0" onclick="realMarkRead()">تعليم الكل كمقروء</button>':"")+
    '<div style="display:flex;flex-direction:column;gap:9px">'+notifList()+'</div>';
}


/* ===== عرض الخطة وتعديلها ===== */
var planDetail={id:null,back:"plans",data:null};
window.openPlan=async function(id,back){
  buzz(12);
  planDetail={id:id,back:back||window.__rattelPage||"plans",data:null};
  renderReal("plan");
  loading(true);
  try{
    var plans=await select("plans","select=*&id=eq."+id);
    var plan=plans&&plans[0];
    if(!plan)throw new Error("الخطة غير موجودة أو لا صلاحية لعرضها");
    var results=await Promise.all([
      select("wards","select=*&plan_id=eq."+id+"&order=seq.asc").catch(function(){return [];}),
      select("errors","select=*&student_id=eq."+plan.student_id+"&order=created_at.desc&limit=500").catch(function(){return [];}),
      select("profiles","select=*&id=eq."+plan.student_id).catch(function(){return [];})
    ]);
    if(planDetail.id!==id){loading(false);return;}
    var wards=results[0]||[],wardIds={};
    wards.forEach(function(w){wardIds[w.id]=1;});
    planDetail.data={plan:plan,wards:wards,
      errors:(results[1]||[]).filter(function(e){return wardIds[e.ward_id];}),
      student:(results[2]&&results[2][0])||null};
    if(!surahList)loadPlanSurahData();
  }catch(e){
    toast(netErr(e));
    planDetail.data={plan:null,wards:[],errors:[],student:null};
  }
  loading(false);
  if(window.__rattelPage==="plan")renderReal("plan");
};
function planBackBtn(){
  var b=planDetail.back;
  var label=b==="student"?"رجوع إلى شاشة الطالب":b==="home"?"رجوع إلى الرئيسية":
    b==="report"?"رجوع إلى تقاريري":"رجوع إلى خططي";
  return '<button class="btn ghost" style="margin-top:0" onclick="realGo(\''+b+'\')">'+label+'</button>';
}
function planDetailPage(){
  var d=planDetail.data;
  if(!d)return header("عرض الخطة","جارٍ جلب بيانات الخطة…")+planBackBtn()+emptyBox("جارٍ التحميل…");
  var plan=d.plan;
  if(!plan)return header("عرض الخطة","")+planBackBtn()+emptyBox("تعذر جلب هذه الخطة، أو لا صلاحية لعرضها.");
  var wards=d.wards,errs=d.errors;
  var done=wards.filter(function(w){return w.status==="approved";}).length;
  var remaining=wards.length-done;
  var pct=wards.length?Math.round(done*100/wards.length):0;
  var days=(plan.days||[]).map(function(x){return DAY_NAMES[x];}).join("، ");
  var surahTxt=(plan.surah_from&&plan.surah_to)
    ? esc(surahNameOf(plan.surah_from))+" ← "+esc(surahNameOf(plan.surah_to)) : "غير مسجل";
  var canEdit=profile.role==="admin"||profile.role==="teacher";
  var wardRows=wards.length?wards.map(function(w){
    var we=errs.filter(function(e){return e.ward_id===w.id;}).length;
    return '<div class="student"><span class="avatar">'+ar(w.seq)+'</span>'+
      '<span class="pinfo"><b>الصفحات '+ar(w.page_from)+' – '+ar(w.page_to)+'</b>'+
      '<small>الاستحقاق '+esc(w.due_on)+(we?' · '+ar(we)+' خطأ مسجل':"")+
      (w.request_note?'<br>ملاحظة الطلب: '+esc(w.request_note):"")+'</small></span>'+
      pillFor(w.status)+
      (profile.role==="student"&&["ready","requested","needs_repeat"].indexOf(w.status)>=0
        ?'<button class="pill ok" onclick="openSelfReview(\''+w.id+'\')">مراجعة ذاتية</button>':"")+
      '</div>';
  }).join(""):emptyBox("لا أوراد في هذه الخطة بعد.");
  var errRows=errs.length?errs.map(function(e){
    var st=e.status==="open"?"مفتوح":e.status==="corrected"?"مصحح بانتظار المعلم":"اعتُمد تصحيحه";
    var w=wards.filter(function(x){return x.id===e.ward_id;})[0];
    return '<div class="student"><span class="pinfo"><b>'+esc(e.word_text||"كلمة")+' · '+
      esc(ERR_CATS[e.category]||e.category)+'</b><small>'+
      esc(surahNameOf(e.surah||0))+' · آية '+ar(e.ayah||0)+' · صفحة '+ar(e.page)+
      (w?' · ورد '+ar(w.seq):"")+' · '+st+'</small></span>'+
      '<span class="pill '+(e.status==="approved"?"ok":"due")+'">'+st+'</span></div>';
  }).join(""):emptyBox("لا أخطاء مرتبطة بهذه الخطة.");
  return header(PLAN_NAMES[plan.type]||"الخطة",
      "عرض الخطة · "+esc(d.student?(d.student.name||"طالب"):studentName(plan.student_id)))+
    planBackBtn()+
    '<div class="hero"><div class="lab">'+esc(PLAN_NAMES[plan.type]||"")+' · '+surahTxt+'</div>'+
    '<div class="t">'+ar(done)+' من '+ar(wards.length)+' وردًا معتمدًا</div>'+
    '<div class="s">المتبقي '+ar(remaining)+' وردًا · '+ar(pct)+'٪ منجز</div>'+
    '<span class="bar" style="display:block;margin-top:12px"><i style="width:'+pct+'%"></i></span></div>'+
    (canEdit?'<button class="btn" onclick="openPlanEdit()">تعديل الخطة</button>':"")+
    '<div class="card"><b style="color:var(--petrol)">تفاصيل الخطة</b>'+
    '<p style="line-height:2.1;margin:8px 0 0">'+
    'الطالب: '+esc(d.student?(d.student.name||"طالب"):studentName(plan.student_id))+'<br>'+
    'نطاق السور: '+surahTxt+'<br>'+
    'صفحات المصحف: '+ar(plan.page_from)+' – '+ar(plan.page_to)+'<br>'+
    'المقدار في الورد: '+esc(AMOUNT_NAMES[plan.amount]||"—")+'<br>'+
    'أيام التنفيذ: '+esc(days||"كل الأيام")+'<br>'+
    'الاتجاه: '+(plan.direction==="descending"?"تنازلي — من آخر النطاق":"تصاعدي — من أول النطاق")+'<br>'+
    'تاريخ البداية: '+esc(plan.starts_on||"—")+
    (plan.ends_on?'<br>الانتهاء المتوقع: '+esc(plan.ends_on):"")+'</p></div>'+
    '<div class="sec"><h2>كل الأوراد</h2><span>'+ar(wards.length)+' وردًا</span></div>'+
    '<div style="display:flex;flex-direction:column;gap:9px">'+wardRows+'</div>'+
    '<div class="sec"><h2>الأخطاء المرتبطة</h2><span>'+ar(errs.length)+' خطأ</span></div>'+
    '<div style="display:flex;flex-direction:column;gap:9px">'+errRows+'</div>';
}
function surahOfPage(page){
  if(!surahList||!pageRefs)return null;
  var found=1;
  surahList.forEach(function(s){
    var r=surahPageRange(s.number);
    if(r&&page>=r.from)found=s.number;
  });
  return found;
}
window.openPlanEdit=function(){
  if(!planDetail.data||!planDetail.data.plan)return;
  buzz(12);
  if(!surahList||!pageRefs)loadPlanSurahData();
  renderReal("planedit");
};
function planEditPage(){
  var back='<button class="btn ghost" style="margin-top:0" onclick="realGo(\'plan\')">رجوع إلى عرض الخطة</button>';
  var d=planDetail.data,plan=d&&d.plan;
  if(!plan)return header("تعديل الخطة","")+back+emptyBox("افتح الخطة أولًا ثم عدّلها.");
  if(!surahList||!pageRefs){
    if(!planDataLoading&&!planDataError)loadPlanSurahData();
    return header("تعديل الخطة","اختيار النطاق بالسور من بيانات المصحف")+back+
      (planDataError
        ? emptyBox(planDataError,'<button class="btn" onclick="retryPlanSurahs()">إعادة المحاولة</button>')
        : emptyBox("جارٍ جلب قائمة السور وصفحاتها من مصدر المصحف…"));
  }
  var fromSurah=plan.surah_from||surahOfPage(plan.page_from)||67;
  var toSurah=plan.surah_to||surahOfPage(plan.page_to)||surahList.length;
  var planDays=(plan.days&&plan.days.length)?plan.days:[0,1,2,3,4,5,6];
  var days=DAY_NAMES.map(function(day,i){
    return '<label class="daychip"><input type="checkbox" class="planDay" value="'+i+'"'+
      (planDays.indexOf(i)>=0?" checked":"")+' onchange="updatePlanPreview()"> '+day+'</label>';
  }).join("");
  function amountOpt(v){
    return '<option value="'+v+'"'+(plan.amount===v?" selected":"")+'>'+AMOUNT_NAMES[v]+'</option>';
  }
  var preserved=d.wards.filter(function(w){return w.status==="approved"||w.status==="requested"||w.status==="needs_repeat";}).length;
  return header("تعديل الخطة",esc(PLAN_NAMES[plan.type]||"")+" · "+
      esc(d.student?(d.student.name||"طالب"):studentName(plan.student_id)))+back+
    '<div class="card form plan-form">'+
    '<div class="surah-pick"><div class="surah-pick-title">'+cardIcon("book")+'<span>نطاق الخطة بالسور</span></div>'+
    '<div class="row2">'+
    '<label>من سورة<input id="planSurahFromSearch" class="surah-search" type="search" placeholder="ابحث باسم السورة" oninput="filterPlanSurahs(\'from\',this.value)">'+
    '<select id="planSurahFrom" onchange="updatePlanPreview()">'+surahOptions(fromSurah)+'</select></label>'+
    '<label>إلى سورة<input id="planSurahToSearch" class="surah-search" type="search" placeholder="ابحث باسم السورة" oninput="filterPlanSurahs(\'to\',this.value)">'+
    '<select id="planSurahTo" onchange="updatePlanPreview()">'+surahOptions(toSurah)+'</select></label></div>'+
    '<div id="planPreview">'+planPreviewHtml(fromSurah,toSurah,plan.amount||"full_page",planDays,
      plan.starts_on||todayRiyadh(),plan.direction||"ascending",false)+'</div></div>'+
    '<label>المقدار في الورد<select id="planAmount" onchange="updatePlanPreview()">'+
      amountOpt("half_page")+amountOpt("full_page")+amountOpt("two_pages")+amountOpt("quarter_juz")+'</select></label>'+
    '<label>الاتجاه<select id="planDir" onchange="updatePlanPreview()">'+
      '<option value="ascending"'+(plan.direction!=="descending"?" selected":"")+'>تصاعدي — من أول النطاق</option>'+
      '<option value="descending"'+(plan.direction==="descending"?" selected":"")+'>تنازلي — من آخر النطاق</option></select></label>'+
    '<label>تاريخ بداية الجزء المتبقي<input id="planStart" type="date" value="'+esc(plan.starts_on||todayRiyadh())+'" onchange="updatePlanPreview()"></label>'+
    '<div><b style="font-size:14px">أيام التنفيذ</b><div class="daychips">'+days+'</div></div>'+
    '<div class="note" style="line-height:1.9">الحفظ لا يمس الأوراد المعتمدة ولا طلبات التسميع القائمة ولا الأخطاء ولا المكافآت'+
      (preserved?' ('+ar(preserved)+' وردًا محفوظًا كما هو)':"")+
      '، ويُعاد حساب الأوراد المتبقية فقط بالإعدادات الجديدة، وتبدأ تواريخها من التاريخ المختار أو بعد الورد الحالي أيهما أبعد.</div>'+
    '<button class="btn" onclick="realUpdatePlan()">حفظ تعديل الخطة</button></div>';
}
window.realUpdatePlan=async function(){
  var plan=planDetail.data&&planDetail.data.plan;
  if(!plan)return;
  var days=Array.prototype.slice.call(document.querySelectorAll(".planDay:checked"))
    .map(function(c){return +c.value;});
  if(!days.length){toast("اختر يوم تنفيذ واحدًا على الأقل");return;}
  var fromSurah=+document.getElementById("planSurahFrom").value,
      toSurah=+document.getElementById("planSurahTo").value;
  if(fromSurah>toSurah){var t=fromSurah;fromSurah=toSurah;toSurah=t;}
  var r=planRange(fromSurah,toSurah);
  if(!r){toast("تعذر حساب صفحات السور المختارة، أعد المحاولة");return;}
  loading(true);
  try{
    await rpc("update_plan_with_wards",{
      p_plan_id:plan.id,p_page_from:r.pageFrom,p_page_to:r.pageTo,
      p_amount:document.getElementById("planAmount").value,p_days:days,
      p_direction:document.getElementById("planDir").value,
      p_starts_on:document.getElementById("planStart").value||todayRiyadh(),
      p_surah_from:fromSurah,p_surah_to:toSurah});
    toast("حُفظ تعديل الخطة وأُعيد حساب المتبقي فقط");
    await loadRealData();
    await openPlan(plan.id,planDetail.back);
  }catch(e){
    if(/update_plan_with_wards|schema cache|function/i.test(e.message||""))
      toast("تعديل الخطة يحتاج تنفيذ تحديث قاعدة البيانات أولًا");
    else toast(netErr(e));
  }
  loading(false);
};

/* ===== تعيين المعلم وشاشة الطالب ===== */
function allTeachers(){
  var src=(cache.profiles&&cache.profiles.length)?cache.profiles:cache.students;
  var list=src.filter(function(u){return u.role==="teacher"||u.role==="admin";});
  list.sort(function(a,b){
    var sa=profile&&a.id===profile.id?0:1, sb=profile&&b.id===profile.id?0:1;
    return sa-sb||String(a.name||"").localeCompare(String(b.name||""));
  });
  return list;
}
function teacherOptionLabel(t){
  var name=t.name||"معلم";
  if(profile&&t.id===profile.id)return "أنا — "+name+" (مدير ومعلم)";
  return name+(t.role==="admin"?" (مدير ومعلم)":"");
}
function teacherName(id){
  if(!id)return "بدون معلم";
  if(profile&&id===profile.id)return profile.name||"أنا";
  var src=(cache.profiles||[]).concat(cache.students||[]);
  var t=src.filter(function(u){return u.id===id;})[0];
  return t?(t.name||"معلم"):"معلم";
}
var SELECT_STYLE="width:100%;margin-top:6px;padding:12px;border-radius:14px;border:2px solid var(--line);"+
  "background:var(--card);color:var(--ink);font-family:inherit;font-weight:700;font-size:15px";
function assignTeacherSelect(s){
  if(!profile||profile.role!=="admin"||s.role!=="student")return "";
  var opts='<option value=""'+(!s.teacher_id?" selected":"")+'>بدون معلم</option>'+
    allTeachers().map(function(t){
      return '<option value="'+t.id+'"'+(s.teacher_id===t.id?" selected":"")+'>'+esc(teacherOptionLabel(t))+'</option>';
    }).join("");
  return '<label style="display:block;margin-top:10px;font-size:13.5px;font-weight:800;color:var(--petrol)" '+
    'onclick="event.stopPropagation()">تعيين معلم'+
    '<select style="'+SELECT_STYLE+'" onclick="event.stopPropagation()" '+
    'onchange="assignTeacher(\''+s.id+'\',this.value)">'+opts+'</select></label>';
}
window.assignTeacher=async function(studentId,teacherId){
  loading(true);
  try{
    await sbFetch("/rest/v1/profiles?id=eq."+studentId,
      {method:"PATCH",prefer:"return=minimal",body:{teacher_id:teacherId||null}});
    [cache.students,cache.profiles].forEach(function(list){
      (list||[]).forEach(function(u){if(u.id===studentId)u.teacher_id=teacherId||null;});
    });
    if(studentDetail.data&&studentDetail.data.profile&&studentDetail.data.profile.id===studentId)
      studentDetail.data.profile.teacher_id=teacherId||null;
    toast(teacherId?("عُيّن الطالب لمعلمه: "+teacherName(teacherId)):"أُلغي تعيين معلم الطالب");
    renderReal(window.__rattelPage||"students");
  }catch(e){ toast(netErr(e)); renderReal(window.__rattelPage||"students"); }
  loading(false);
};
var studentDetail={id:null,data:null};
async function fetchStudentDetail(id){
  var results=await Promise.all([
    select("profiles","select=*&id=eq."+id),
    select("plans","select=*&student_id=eq."+id+"&order=created_at").catch(function(){return [];}),
    select("wards","select=*&student_id=eq."+id+"&order=due_on.desc,seq.desc&limit=500").catch(function(){return [];}),
    select("errors","select=*&student_id=eq."+id+"&order=created_at.desc&limit=300").catch(function(){return [];}),
    select("rewards","select=*&student_id=eq."+id+"&order=week_start.desc&limit=100").catch(function(){return [];})
  ]);
  return {profile:(results[0]&&results[0][0])||null,
    plans:results[1]||[],wards:results[2]||[],errors:results[3]||[],rewards:results[4]||[]};
}
window.openStudent=async function(id){
  buzz(12);
  studentDetail={id:id,data:null};
  renderReal("student");
  loading(true);
  try{
    var data=await fetchStudentDetail(id);
    if(studentDetail.id!==id){loading(false);return;}
    studentDetail.data=data;
  }catch(e){
    toast(netErr(e));
    studentDetail.data={profile:null,plans:[],wards:[],errors:[],rewards:[]};
  }
  loading(false);
  if(window.__rattelPage==="student")renderReal("student");
};
/* تقرير الطالب البصري للمعلم: من بطاقة الطالب أو لوحته أو شاشته */
window.openStudentReport=async function(id){
  buzz(12);
  if(studentDetail.id===id&&studentDetail.data){
    renderReal("studentreport",false,true); return;
  }
  studentDetail={id:id,data:null};
  renderReal("studentreport",false,true);
  loading(true);
  try{
    var data=await fetchStudentDetail(id);
    if(studentDetail.id!==id){loading(false);return;}
    studentDetail.data=data;
  }catch(e){
    toast(netErr(e));
    studentDetail.data={profile:null,plans:[],wards:[],errors:[],rewards:[]};
  }
  loading(false);
  if(window.__rattelPage==="studentreport")renderReal("studentreport");
};
/* ملخص الخطط الثلاث وتقدمها: مشترك بين شاشة الطالب وتقريره البصري */
function studentPlanRows(d){
  var wards=d.wards;
  return ["basic_review","new_memorization","far_review"].map(function(t){
    var plan=d.plans.filter(function(p){return p.type===t&&p.status==="active";})[0]||
             d.plans.filter(function(p){return p.type===t;})[0];
    if(!plan)return '<div class="student"><span class="pinfo"><b>'+esc(PLAN_NAMES[t])+'</b><small>'+
      (t==="far_review"?"لم تُفعَّل بعد":"لا خطة بعد")+'</small></span><span class="pill lock">لا خطة</span></div>';
    var ws=wards.filter(function(w){return w.plan_id===plan.id;});
    var pd=ws.filter(function(w){return w.status==="approved";}).length;
    var pct=ws.length?Math.round(pd*100/ws.length):0;
    var cur=ws.filter(function(w){return w.status!=="approved";})
      .sort(function(a,b){return a.seq-b.seq;})[0];
    return '<div class="student" style="cursor:pointer" onclick="openPlan(\''+plan.id+'\',\'student\')"><span class="ringwrap">'+ring(pct,t==="basic_review"?"#0b4a4e":"#e0a11c")+'</span>'+
      '<span class="pinfo"><b>'+esc(PLAN_NAMES[t])+'</b><small>الصفحات '+ar(plan.page_from)+'–'+ar(plan.page_to)+
      ' · أنجز '+ar(pd)+' من '+ar(ws.length)+' وردًا'+
      (plan.status!=="active"?' · '+esc(plan.status):"")+'</small>'+
      '<span class="bar"><i style="width:'+pct+'%"></i></span></span>'+
      (cur?pillFor(cur.status):'<span class="pill ok">مكتملة</span>')+'</div>';
  }).join("");
}
function studentDetailPage(){
  var back='<button class="btn ghost" style="margin-top:0" onclick="realGo(\'students\')">رجوع إلى الطلاب</button>';
  var d=studentDetail.data;
  if(!d)return header("شاشة الطالب","جارٍ جلب بيانات الطالب…")+back+emptyBox("جارٍ التحميل…");
  var s=d.profile;
  if(!s)return header("شاشة الطالب","")+back+emptyBox("تعذر جلب بيانات هذا الطالب، أو لا صلاحية لعرضه.");
  var wards=d.wards,errs=d.errors;
  var done=wards.filter(function(w){return w.status==="approved";}).length;
  var remaining=wards.length-done;
  var openErr=errs.filter(function(e){return e.status==="open";}).length;
  var correctedErr=errs.filter(function(e){return e.status==="corrected";}).length;
  var approvedErr=errs.filter(function(e){return e.status==="approved";}).length;
  var planRows=studentPlanRows(d);
  var wardRows=wards.length?wards.slice(0,8).map(function(w){
    var plan=d.plans.filter(function(p){return p.id===w.plan_id;})[0];
    return '<div class="student"><span class="avatar">'+ar(w.seq)+'</span>'+
      '<span class="pinfo"><b>'+esc(plan?PLAN_NAMES[plan.type]:"ورد")+' · الصفحات '+ar(w.page_from)+'–'+ar(w.page_to)+'</b>'+
      '<small>الاستحقاق '+esc(w.due_on)+'</small></span>'+pillFor(w.status)+'</div>';
  }).join(""):emptyBox("لا أوراد بعد.");
  var errRows=errs.length?errs.slice(0,8).map(function(e){
    var st=e.status==="open"?"مفتوح":e.status==="corrected"?"مصحح بانتظار المعلم":"اعتُمد تصحيحه";
    return '<div class="student"><span class="pinfo"><b>'+esc(e.word_text||"كلمة")+' · '+esc(ERR_CATS[e.category]||e.category)+'</b>'+
      '<small>'+esc(surahNameOf(e.surah||0))+' · آية '+ar(e.ayah||0)+' · صفحة '+ar(e.page)+' · '+st+'</small></span>'+
      '<span class="pill '+(e.status==="approved"?"ok":"due")+'">'+st+'</span></div>';
  }).join(""):emptyBox("لا أخطاء مسجلة.");
  var rewardRows=d.rewards.length?d.rewards.map(function(r){
    return '<div class="student"><span class="pinfo"><b>'+esc(r.title)+'</b><small>'+
      esc(r.description||"")+' · أسبوع '+esc(r.week_start)+'</small></span>'+
      '<span class="pill '+(r.status==="given"?"ok":"due")+'">'+
      (r.status==="given"?"مُنحت":r.status==="earned"?"مستحقة":"قيد التحقيق")+'</span></div>';
  }).join(""):emptyBox("لا مكافآت بعد.");
  return header(s.name||"طالب","شاشة الطالب")+back+
    '<div class="card"><div style="display:flex;align-items:center;gap:13px">'+
    '<span class="avatar">'+esc((s.name||"ط").charAt(0))+'</span>'+
    '<span class="pinfo"><b style="font-size:19px">'+esc(s.name||"بدون اسم")+'</b><small>المعلم: '+
    esc(teacherName(s.teacher_id))+' · '+(s.is_active===false?"الحساب موقوف":"الحساب مفعّل")+'</small></span></div>'+
    '<button class="btn petrol" onclick="openStudentReport(\''+s.id+'\')">'+lucide("trendingUp")+' تقرير الطالب البصري</button>'+
    assignTeacherSelect(s)+'</div>'+
    '<div class="stats">'+statCard(done,"ورد معتمد",false,"check")+
    statCard(remaining,"ورد متبقٍ",true,"clock")+
    statCard(openErr,"خطأ مفتوح",true,"alert")+'</div>'+
    '<div class="sec"><h2>الخطط الثلاث</h2></div>'+
    '<div style="display:flex;flex-direction:column;gap:11px">'+planRows+'</div>'+
    '<div class="sec"><h2>آخر الأوراد</h2></div>'+
    '<div style="display:flex;flex-direction:column;gap:9px">'+wardRows+'</div>'+
    '<div class="sec"><h2>الأخطاء</h2><span>مفتوحة '+ar(openErr)+' · مصححة '+ar(correctedErr)+' · معتمدة '+ar(approvedErr)+'</span></div>'+
    '<div style="display:flex;flex-direction:column;gap:9px">'+errRows+'</div>'+
    '<div class="sec"><h2>المكافآت</h2></div>'+
    '<div style="display:flex;flex-direction:column;gap:9px">'+rewardRows+'</div>'+
    '<div class="card"><b style="color:var(--petrol)">ملخص التقرير</b>'+
    '<p style="line-height:2;margin:8px 0 0">معتمد '+ar(done)+' وردًا · متبقٍ '+ar(remaining)+
    ' · أخطاء مفتوحة '+ar(openErr)+' ومصححة '+ar(correctedErr)+' ومعتمدة '+ar(approvedErr)+'</p></div>';
}

/* ===== تقرير الطالب البصري للمعلم =====
   يعمل ببيانات الطالب الحالية (studentDetail) ولا يمس تقرير الطالب
   نفسه (studentReport). الدرجات بنفس معادلة شاشة النتيجة. */
function curveDateLabel(w){
  var d=new Date(w.decided_at||w.updated_at||w.due_on||"");
  if(isNaN(d.getTime()))return "ورد "+ar(w.seq);
  return ar(d.getDate())+"/"+ar(d.getMonth()+1);
}
function gradeCurveSvg(points){
  /* points: [{ward,grade}] بالأقدم أولًا؛ الرسم من اليمين (الأقدم) لليسار */
  var W=340,H=170,padR=34,padL=16,padT=22,padB=30;
  var iw=W-padR-padL,ih=H-padT-padB;
  /* محور مقرب حول الدرجات الفعلية حتى يُقرأ المنحنى، وحدوده مكتوبة عليه */
  var scores=points.map(function(p){return p.grade.score;});
  var lo=Math.max(0,Math.floor((Math.min.apply(null,scores)-8)/10)*10);
  if(lo>90)lo=90;
  function X(i){ return points.length<2?padR+iw/2:padR+iw-(iw*i/(points.length-1)); }
  function Y(score){ return padT+ih*(1-(Math.max(lo,Math.min(100,score))-lo)/(100-lo)); }
  var grid=[lo,Math.round((lo+100)/2),100].map(function(v){
    return '<line x1="'+padR+'" x2="'+(W-padL)+'" y1="'+Y(v)+'" y2="'+Y(v)+
      '" stroke="#eee3cb" stroke-width="1"/>'+
      '<text x="'+(padR-6)+'" y="'+(Y(v)+4)+'" font-size="11" font-weight="800" fill="#77858a" text-anchor="end">'+ar(v)+'</text>';
  }).join("");
  var line=points.map(function(p,i){return X(i).toFixed(1)+","+Y(p.grade.score).toFixed(1);}).join(" ");
  var area=points.length>1
    ?'<polygon points="'+X(0).toFixed(1)+","+(padT+ih)+" "+line+" "+
      X(points.length-1).toFixed(1)+","+(padT+ih)+'" fill="rgba(224,161,28,.16)"/>':"";
  var dots=points.map(function(p,i){
    return '<circle cx="'+X(i).toFixed(1)+'" cy="'+Y(p.grade.score).toFixed(1)+
      '" r="5" fill="#e0a11c" stroke="#fff" stroke-width="2"/>'+
      '<text x="'+X(i).toFixed(1)+'" y="'+(Y(p.grade.score)-11)+
      '" font-size="12" font-weight="900" fill="#0b4a4e" text-anchor="middle">'+ar(p.grade.score)+'٪</text>'+
      '<text x="'+X(i).toFixed(1)+'" y="'+(H-8)+
      '" font-size="11" font-weight="700" fill="#77858a" text-anchor="middle">'+
      esc(curveDateLabel(p.ward))+'</text>';
  }).join("");
  return '<svg class="grade-curve" viewBox="0 0 '+W+' '+H+'" role="img" '+
    'aria-label="منحنى درجات الأوراد المعتمدة">'+grid+area+
    (points.length>1?'<polyline points="'+line+'" fill="none" stroke="#0b4a4e" '+
      'stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>':"")+
    dots+'</svg>';
}
function repeatedErrorWords(errors){
  var groups={},order=[];
  (errors||[]).forEach(function(e){
    var key=errWordKey(e); if(!key)return;
    if(!groups[key]){ groups[key]={key:key,text:e.word_text||key,items:[],cats:{}}; order.push(key); }
    var g=groups[key]; g.items.push(e);
    g.cats[e.category]=(g.cats[e.category]||0)+1;
  });
  var list=order.map(function(k){return groups[k];});
  list.sort(function(a,b){
    return b.items.length-a.items.length||
      String(b.items[0].created_at||"").localeCompare(String(a.items[0].created_at||""));
  });
  var repeated=list.filter(function(g){return g.items.length>=2;});
  var mutash=list.filter(function(g){
    return g.items.length<2&&g.cats.mutashabihat; });
  return repeated.concat(mutash).slice(0,8);
}
function teacherStudentReport(){
  var back='<button class="btn ghost" style="margin-top:0" onclick="openStudent(\''+
    (studentDetail.id||"")+'\')">رجوع إلى شاشة الطالب</button>';
  var d=studentDetail.data;
  if(!d)return header("تقرير الطالب","جارٍ جلب بيانات الطالب…")+back+emptyBox("جارٍ التحميل…");
  var s=d.profile;
  if(!s)return header("تقرير الطالب","")+back+emptyBox("تعذر جلب بيانات هذا الطالب، أو لا صلاحية لعرضه.");
  var wards=d.wards,errs=d.errors;
  var done=wards.filter(function(w){return w.status==="approved";}).length;
  var openErr=errs.filter(function(e){return e.status==="open";}).length;
  /* منحنى آخر ١٢ وردًا معتمدًا */
  var approved=approvedWardsOf(s.id,wards).slice(-12);
  var points=[],loadingGrades=0;
  approved.forEach(function(w){
    var g=cachedWardGrade(w,errs.filter(function(e){return e.ward_id===w.id;}));
    if(g)points.push({ward:w,grade:g}); else loadingGrades++;
  });
  var curve=approved.length
    ?'<div class="sheet"><h3 class="report-h">'+lucide("trendingUp")+' منحنى درجات الأوراد المعتمدة</h3>'+
      gradeCurveSvg(points)+
      '<p class="report-note">الأقدم يمينًا والأحدث يسارًا · آخر '+ar(approved.length)+
      ' وردًا معتمدًا'+(loadingGrades?' · جارٍ حساب '+ar(loadingGrades)+' درجة…':"")+
      '<br>الدرجة = الكلمات الصحيحة من كلمات الورد، بنفس معادلة شاشة النتيجة.</p></div>'
    :'<div class="sheet"><h3 class="report-h">'+lucide("trendingUp")+' منحنى درجات الأوراد المعتمدة</h3>'+
      emptyBox("لا أوراد معتمدة بعد، فلا منحنى درجات بعد.")+'</div>';
  /* أكثر أنواع الأخطاء */
  var catCounts=Object.keys(ERR_CATS).map(function(c){
    return {cat:c,n:errs.filter(function(e){return e.category===c;}).length};
  }).filter(function(x){return x.n>0;}).sort(function(a,b){return b.n-a.n;});
  var maxCat=catCounts.reduce(function(m,x){return Math.max(m,x.n);},1);
  var catsHtml='<div class="sheet"><h3 class="report-h">'+lucide("target")+' أكثر أنواع الأخطاء</h3>'+
    (catCounts.length?'<div class="cat-bars">'+catCounts.map(function(x){
      var pct=errs.length?Math.round(x.n*100/errs.length):0;
      return '<div class="cb"><span class="lab">'+ERR_CATS[x.cat]+'</span>'+
        '<span class="track"><span class="fill" style="width:'+Math.round(x.n/maxCat*100)+'%"></span></span>'+
        '<b>'+ar(x.n)+'</b><span class="cb-pct">'+ar(pct)+'٪</span></div>';
    }).join("")+'</div>'
    :emptyBox("لا أخطاء مسجلة على هذا الطالب بعد."))+'</div>';
  /* الكلمات والمتشابهات المتكررة */
  var repeated=repeatedErrorWords(errs);
  var repHtml='<div class="sheet"><h3 class="report-h">'+lucide("bookOpen")+' كلمات ومتشابهات تتكرر في الخطأ</h3>'+
    (repeated.length?'<div style="display:flex;flex-direction:column;gap:9px">'+repeated.map(function(g){
      var locs=g.items.slice(0,3).map(function(e){return errLocation(e);}).join(" · ");
      var catTxt=Object.keys(g.cats).map(function(c){
        return (ERR_CATS[c]||c)+(g.cats[c]>1?" ×"+ar(g.cats[c]):""); }).join("، ");
      return '<div class="student rep-row"><span class="pinfo"><b>'+esc(g.text)+'</b>'+
        (g.cats.mutashabihat?'<span class="pill due" style="margin-inline-start:7px">متشابهات</span>':"")+
        '<small>'+esc(catTxt)+'<br>'+esc(locs)+
        (g.items.length>3?' · و'+ar(g.items.length-3)+' مواضع أخرى':"")+'</small></span>'+
        '<span class="rep-count">'+ar(g.items.length)+'×</span></div>';
    }).join("")+'</div>'
    :emptyBox("لا كلمات متكررة الخطأ ولا مواضع متشابهات مسجلة بعد."))+'</div>';
  return header("تقرير الطالب","المعلم: "+teacherName(s.teacher_id))+back+
    '<h1 class="page-title">'+esc(s.name||"بدون اسم")+'</h1>'+
    '<div class="queue-grade">'+gradeTrendHtml(s.id,wards,errs)+'</div>'+
    '<div class="big-stats">'+
    '<div><b>'+ar(done)+'</b><small>ورد معتمد</small></div>'+
    '<div><b>'+ar(wards.length-done)+'</b><small>ورد متبقٍ</small></div>'+
    '<div><b>'+ar(openErr)+'</b><small>خطأ مفتوح</small></div></div>'+
    curve+catsHtml+repHtml+
    '<div class="sec"><h2>ملخص الخطط والتقدم</h2></div>'+
    '<div class="sheet-list">'+studentPlanRows(d)+'</div>'+
    '<button class="btn ghost" onclick="realGo(\'students\')">رجوع إلى الطلاب</button>';
}

/* ===== لوحة المدير ===== */
function adminPage(){
  var users=cache.profiles&&cache.profiles.length?cache.profiles:cache.students;
  var roleNames={admin:"مدير المنصة",teacher:"معلم",student:"طالب"};
  var teacherOpts='<option value="">بدون معلم</option>'+allTeachers().map(function(t){
    return '<option value="'+t.id+'">'+esc(teacherOptionLabel(t))+'</option>';}).join("");
  return header("إدارة المنصة",ar(users.length)+" مستخدمًا")+
    '<div style="display:flex;flex-direction:column;gap:11px">'+
    users.map(function(u){
      var isStudent=u.role==="student";
      return '<div class="student"'+(isStudent?' style="cursor:pointer" onclick="openStudent(\''+u.id+'\')"':"")+'>'+
      '<span class="avatar">'+esc((u.name||"؟").charAt(0))+'</span>'+
      '<span class="pinfo"><b>'+esc(u.name||"بدون اسم")+'</b><small>'+esc(roleNames[u.role]||u.role)+
      (u.is_active===false?" · موقوف":" · مفعّل")+
      (isStudent?'<br>المعلم: '+esc(teacherName(u.teacher_id)):"")+'</small>'+
      assignTeacherSelect(u)+'</span>'+
      (isStudent?'<span class="pill ok">عرض</span>':"")+
      (u.id!==profile.id?'<button class="pill '+(u.is_active===false?"ok":"due")+'" onclick="event.stopPropagation();toggleUser(\''+u.id+'\','+(u.is_active===false?"true":"false")+')">'+
        (u.is_active===false?"تفعيل":"إيقاف")+'</button>':"")+'</div>';
    }).join("")+'</div>'+
    linkRequestsAdminHtml()+
    '<button class="btn petrol" onclick="realCreateInvite(\'teacher\')">إنشاء رمز دعوة معلم</button>'+
    '<div class="card form"><label>معلم الطالب المدعو (اختياري)<select id="inviteTeacher">'+teacherOpts+'</select></label>'+
    '<button class="btn ghost" style="margin-top:0" onclick="realCreateInvite(\'student\',document.getElementById(\'inviteTeacher\').value)">إنشاء رمز دعوة طالب</button></div>'+
    '<div id="inviteOut"></div>';
}

/* ===== طلبات ربط «رفيقي» بمعلم: المدير يربط بأي معلم أو يرفض ===== */
function linkRequestsAdminHtml(){
  var pending=(cache.linkRequests||[]).filter(function(r){return r.status==="pending";});
  var teachers=allTeachers();
  var rows=pending.map(function(r){
    var opts=teachers.map(function(t){
      return '<option value="'+t.id+'">'+esc(teacherOptionLabel(t))+'</option>';}).join("");
    return '<div class="student" style="align-items:flex-start"><span class="avatar">'+esc((r.student_name||"ط").charAt(0))+'</span>'+
      '<span class="pinfo"><b>'+esc(r.student_name||"طالب رفيقي")+'</b>'+
      '<small>طلب الارتباط بمعلم'+(r.created_at?" · "+esc(fmtDateTime(r.created_at)):"")+
      (r.note?'<br>«'+esc(r.note)+'»':"")+'</small>'+
      (teachers.length
        ? '<select id="linkTeacher-'+r.id+'" style="'+SELECT_STYLE+'">'+opts+'</select>'
        : '<small>اختر معلمًا أو اربطه بنفسك</small>')+
      '<span style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">'+
      (teachers.length?'<button class="pill ok" onclick="approveLinkRequest(\''+r.id+'\')">ربط بالمعلم المختار</button>':"")+
      '<button class="pill due" onclick="rejectLinkRequest(\''+r.id+'\')">رفض الطلب</button></span>'+
      '</span></div>';
  }).join("");
  return '<div class="sec"><h2>طلبات الارتباط بمعلم'+(pending.length?" ("+ar(pending.length)+")":"")+'</h2></div>'+
    (pending.length?'<div style="display:flex;flex-direction:column;gap:11px">'+rows+'</div>'
      :emptyBox("لا طلبات ارتباط معلقة من طلاب رفيقي."));
}
window.approveLinkRequest=async function(id){
  var sel=document.getElementById("linkTeacher-"+id);
  if(!sel||!sel.value){ toast("اختر معلمًا أولًا"); return; }
  loading(true);
  try{
    await rpc("rattel_admin_approve_link_request",{p_request_id:id,p_teacher_id:sel.value});
    toast("رُبط الطالب بمعلمه"); await loadRealData(); renderReal("admin");
  }catch(e){ toast(netErr(e)); }
  loading(false);
};
window.rejectLinkRequest=async function(id){
  loading(true);
  try{
    await rpc("rattel_admin_reject_link_request",{p_request_id:id});
    toast("رُفض طلب الارتباط"); await loadRealData(); renderReal("admin");
  }catch(e){ toast(netErr(e)); }
  loading(false);
};

window.toggleUser=async function(id,activate){
  loading(true);
  try{
    await sbFetch("/rest/v1/profiles?id=eq."+id,{method:"PATCH",prefer:"return=minimal",body:{is_active:activate}});
    toast(activate?"فُعّل الحساب":"أُوقف الحساب");await loadRealData();renderReal("admin");
  }catch(e){toast(netErr(e));}
  loading(false);
};

/* ===== الإعدادات والخصوصية ===== */
function applySettings(){
  var dark=localStorage.getItem("rattel_dark")==="1";
  var scale=+(localStorage.getItem("rattel_font")||100);
  document.body.classList.toggle("dark",dark);
  document.documentElement.style.fontSize=scale+"%";
}
function reminderSettingsHtml(){
  if(!profile||profile.role!=="student")return "";
  var r=reminderSettings(), target=reminderTarget();
  var bridge=!!(window.Android&&Android.scheduleWardReminder);
  var exact=false;
  try{ exact=bridge&&Android.canScheduleExactAlarms&&Android.canScheduleExactAlarms(); }catch(e){}
  var note=!bridge?"التذكير المجدول يعمل داخل تطبيق أندرويد؛ هنا يظهر تذكير داخل التطبيق عند فتحه بعد الوقت المختار."
    :exact?"سيصلك إشعار في الوقت المختار حتى والتطبيق مغلق."
    :"سيصلك إشعار حول الوقت المختار حتى والتطبيق مغلق، وقد يتأخر دقائق لأن أندرويد لم يمنح التطبيق إذن التنبيه الدقيق.";
  return '<div class="card" style="margin-top:0"><div class="switch-row">'+
    '<span class="pinfo"><b>تذكير ورد اليوم</b><small>'+esc(note)+'</small></span>'+
    '<button class="switch'+(r.on?" on":"")+'" onclick="toggleReminder()" aria-label="تشغيل أو إيقاف تذكير الورد"><i></i></button></div>'+
    (r.on?'<label style="display:block;margin-top:14px;font-weight:800">وقت التذكير'+
      '<input type="time" value="'+esc(r.time)+'" onchange="setReminderTime(this.value)" '+
      'style="width:100%;margin-top:8px;padding:13px;border-radius:14px;border:2px solid var(--line);font-family:inherit;font-size:17px;background:var(--card);color:var(--ink)"></label>'+
      (target?'<p style="color:var(--muted);line-height:1.9;margin:10px 0 0">التذكير القادم: '+
        esc(fmtDateTime(target.at.toISOString()))+' · ورد '+ar(target.ward.seq)+
        ' (الصفحات '+ar(target.ward.page_from)+' – '+ar(target.ward.page_to)+')</p>':"")+
      (bridge&&!exact?'<button class="btn ghost" onclick="openExactAlarmSettings()">السماح بالتنبيه الدقيق من إعدادات أندرويد</button>':"")
      :"")+'</div>';
}
window.toggleReminder=function(){
  var r=reminderSettings(); r.on=!r.on; saveLocalJson(REMINDER_KEY,r);
  lastReminderSig=""; scheduleWardReminder();
  try{ if(r.on&&window.Android&&Android.requestNotificationPermission)Android.requestNotificationPermission(); }catch(e){}
  buzz(12); renderReal("settings",true);
  toast(r.on?"فُعّل تذكير ورد اليوم":"أُوقف تذكير ورد اليوم");
};
window.setReminderTime=function(v){
  if(!/^\d{2}:\d{2}$/.test(v||""))return;
  var r=reminderSettings(); r.time=v; saveLocalJson(REMINDER_KEY,r);
  lastReminderSig=""; scheduleWardReminder(); renderReal("settings",true);
  toast("سيصلك التذكير الساعة "+ar(v));
};
window.openExactAlarmSettings=function(){
  try{ if(window.Android&&Android.openExactAlarmSettings)Android.openExactAlarmSettings(); }catch(e){}
};
function linkTeacherHtml(){
  if(!isSelfMode())return "";
  var mine=(cache.linkRequests||[]).filter(function(r){return r.student_id===profile.id;});
  var latest=mine[0]||null;
  var statusHtml="";
  if(latest&&latest.status==="pending")
    statusHtml='<p style="line-height:1.95;margin:8px 0;color:var(--petrol);font-weight:800">طلبك وصل لمدير النظام وهو قيد المراجعة. سيصلك إشعار عند ربطك بمعلم.</p>';
  else if(latest&&latest.status==="rejected")
    statusHtml='<p style="line-height:1.95;margin:8px 0;color:var(--muted)">طلبك السابق لم يُقبل. يمكنك إرسال طلب جديد.</p>';
  var canRequest=!latest||latest.status!=="pending";
  return '<div class="card" style="margin-top:0"><b>الارتباط بمعلم</b>'+
    '<p style="line-height:1.95;margin:8px 0;color:var(--muted)">أنت الآن في وضع «رفيقي» تحفظ بنفسك. اطلب الارتباط بمعلم وسيصل طلبك لمدير النظام ليربطك بمعلم، أو أدخل رمز دعوة أعطاك إياه معلم. في الحالتين لا تفقد خططك وأورادك وأخطائك وتقدمك، ويصبح قرار الاعتماد للمعلم من بعدها.</p>'+
    statusHtml+
    (canRequest
      ? '<input class="field" id="linkRequestNote" type="text" placeholder="ملاحظة للمدير (اختياري)">'+
        '<button class="btn" onclick="requestTeacherLink()">طلب الارتباط بمعلم</button>'
      : "")+
    '<input class="field" id="linkTeacherCode" type="text" dir="ltr" placeholder="رمز دعوة المعلم" style="margin-top:12px">'+
    '<button class="btn petrol" onclick="linkTeacherInvite()">ربط حسابي برمز الدعوة</button></div>';
}
window.requestTeacherLink=async function(){
  var note=val("linkRequestNote");
  loading(true);
  try{
    await rpc("rattel_request_teacher_link",{p_note:note||null});
    toast("وصل طلبك لمدير النظام");
    await loadRealData(); renderReal("settings",true);
  }catch(e){
    toast(/rattel_request_teacher_link|rafiqi_link_requests|schema cache|Could not find/i.test(e.message||"")
      ?"طلب الارتباط يحتاج تنفيذ تحديث قاعدة البيانات أولًا":netErr(e));
  }
  loading(false);
};
window.linkTeacherInvite=async function(){
  var code=val("linkTeacherCode");
  if(!code){ toast("أدخل رمز دعوة المعلم"); return; }
  loading(true);
  try{
    await rpc("link_teacher_invite",{p_token:code});
    await fetchProfile(); await loadRealData();
    toast("ارتبطت بمعلمك، وتقدمك كما هو");
    renderReal("home",false,true);
  }catch(e){ toast(selfSchemaMissing(e)?SELF_SCHEMA_MSG:netErr(e)); }
  loading(false);
};

function settingsPage(){
  var dark=localStorage.getItem("rattel_dark")==="1";
  var scale=+(localStorage.getItem("rattel_font")||100);
  return header("الإعدادات",esc(profile.name||"")+" · "+(isSelfMode()?"طالب رفيقي — يحفظ بنفسه":profile.role==="student"?"طالب":profile.role==="teacher"?"معلم":"مدير المنصة"))+
    '<h1 class="page-title">إعداداتي</h1>'+
    '<div class="sheet-list settings-list">'+
    '<label class="set-row"><span><b>الوضع الليلي</b><small>فاتح عاجي أو ليلي</small></span>'+
    '<select onchange="setDark(this.value)"><option value="0"'+(!dark?" selected":"")+'>فاتح عاجي</option>'+
    '<option value="1"'+(dark?" selected":"")+'>ليلي</option></select></label>'+
    '<label class="set-row set-col"><span><b>حجم الخط</b><small><span id="fontVal">'+ar(scale)+'٪</span></small></span>'+
    '<input type="range" min="100" max="200" step="10" value="'+scale+'" oninput="setFont(this.value)"></label>'+
    '<div class="set-row set-col"><span><b>المزامنة الحية</b>'+
    '<small id="syncStatus">'+esc(syncStatusText())+'</small></span>'+
    '<button class="text-link" onclick="syncNow()">مزامنة الآن ‹</button></div>'+
    '</div>'+
    reminderSettingsHtml()+linkTeacherHtml()+
    '<div class="sheet-list settings-list">'+
    '<button class="set-row" onclick="checkUpdateNow()"><span><b>التحقق من وجود تحديث</b></span><span class="set-arrow">‹</span></button>'+
    '<button class="set-row" onclick="realGo(\'about\')"><span><b>عن التطبيق وسياسة الخصوصية</b></span><span class="set-arrow">‹</span></button>'+
    '</div>'+
    '<div class="petrol-bar"><button class="btn hero-main" onclick="doLogout()">تسجيل الخروج</button></div>';
}
window.setDark=function(v){try{localStorage.setItem("rattel_dark",v);}catch(e){}applySettings();renderReal("settings");};
window.setFont=function(v){try{localStorage.setItem("rattel_font",v);}catch(e){}applySettings();
  var el=document.getElementById("fontVal");if(el)el.textContent=ar(v)+"٪";};

/* ===== التراخيص (نصوص كاملة كما في licenses/) ===== */
var LICENSE_KFGQPC="KFGQPC HAFS Uthmanic Script — Version 2.2\nKing Fahd Glorious Quran Printing Complex (KFGQPC), AlMadinah AlMunawarrah, Kingdom of Saudi Arabia\nOfficial source: https://qurancomplex.gov.sa/files/fonts/hafs-2.2.zip\n\nThe digitally signed machine readable Typeface(Font) licensed to you is copyrighted, (2010), King Fahd Glorious Quran Printing Complex.\nISBN: 978-603-8010-15-0, Accession No. 1430/7278\nAll rights reserved. This Font is the property of King Fahd Glorious Quran Printing Complex, and may not be reproduced, modified without the express written approval of King Fahd Glorious Quran Printing Complex.\n-----\n\nELECTRONIC END-USER LICENSE AGREEMENT\n\nBy installing this Font You accept all the terms and conditions of this Agreement.\n\nCopyright (c) 2010 by King Fahd Glorious Quran Printing Complex (KFGQPC), AlMadinah AlMunawarrah, Kingdom of Saudi Arabia. All Rights Reserved. KFGQPC retains full title and ownership of this Typeface both as artwork and font software. This Agreement does not grant you any intellectual property rights in the Font.\n\nPermission is hereby granted, Free of Cost, to any person obtaining a copy of this Font accompanying this license, the rights to Use, Copy, Distribute, subject to the following conditions:\n\n1.    The Font Software cannot be Sold, Modified, Altered, Translated, Reverse Engineered, Decompiled, Disassembled, Reproduced or Attempted to discover the Source Code of this Font in no means.\n\n2.    The Font Software is provided \"AS IS\", and KFGQPC makes no warranties as to its use or performance, fitness for a particular purpose. KFGQPC does not and cannot warrant the performance or results you may obtain by using the Font. In no event shall KFGQPC be liable for any Claims, Damages or other Liability, including any Damages, arising from, out of the use or inability to use the Font or from other dealings in the Font.\n";
var LICENSE_QCF4_DATA="quran-qcf4 page JSON data (page/line/word layout: text, verse_key, position)\nSource: https://github.com/MohamadHajjRabee/quran-qcf4 (pages/)\n\nMIT License\n\nCopyright (c) 2026 Mohamad Hajj Rabee\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this software and associated documentation files (the \"Software\"), to deal\nin the Software without restriction, including without limitation the rights\nto use, copy, modify, merge, publish, distribute, sublicense, and/or sell\ncopies of the Software, and to permit persons to whom the Software is\nfurnished to do so, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in all\ncopies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED \"AS IS\", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\nIMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,\nFITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE\nAUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER\nLIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,\nOUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE\nSOFTWARE.\n\nNote: this MIT license covers the JSON data only. The QCF4 font files of that\nrepository are NOT used in this app in any form (code/char/font fields are\nstripped by tool/fetch_qcf4); the mushaf is rendered with the KFGQPC HAFS\nUthmanic Script font under its own EULA (see KFGQPC-HAFS-EULA.txt).\n";
var LICENSE_QRCODE="QR Code Generator for JavaScript (qrcode-generator 1.4.4)\nCopyright (c) 2009 Kazuhiko Arase\nURL: http://www.d-project.com/\nSource: https://www.npmjs.com/package/qrcode-generator\n\nMIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this software and associated documentation files (the \"Software\"), to deal\nin the Software without restriction, including without limitation the rights\nto use, copy, modify, merge, publish, distribute, sublicense, and/or sell\ncopies of the Software, and to permit persons to whom the Software is\nfurnished to do so, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in all\ncopies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED \"AS IS\", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\nIMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,\nFITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE\nAUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER\nLIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,\nOUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE\nSOFTWARE.\n\nThe word 'QR Code' is registered trademark of DENSO WAVE INCORPORATED.\n";
function aboutPage(){
  return header("عن رُتِّل","مراجعة القرآن بطريقة ممتعة")+
  '<div class="card" style="line-height:2">'+
  '<p>رُتِّل منصة تحفيظ ومراجعة قرآن بإشراف المعلم: ثلاث خطط مستقلة (مراجعة أساسية، حفظ جديد، مراجعة بعيدة)، والورد مقفول لا يفتحه إلا المعلم بعد اعتماد الإتقان.</p>'+
  '<h3 style="color:var(--petrol)">سياسة الخصوصية</h3>'+
  '<p>نجمع بيانات الحساب (الاسم والبريد والدور) وبيانات التعلم (الخطط والأوراد والأخطاء والمكافآت وتقدم الأذكار) والتسجيلات الصوتية التي يرسلها الطالب لمعلمه. تُستخدم فقط لتشغيل المنصة، ولا تُباع ولا تُستخدم للإعلانات.</p>'+
  '<p>لا يرى بيانات الطالب إلا هو ومعلمه ومدير المنصة. لا تظهر صورة الطالب أو بريده في بطاقات المشاركة أو التقارير. كلمات السر لا تُحفظ بصورتها الأصلية، والتسجيلات في تخزين خاص.</p>'+
  '<p>لطلب حذف الحساب وكل بياناته تواصل مع إدارة المنصة عبر البريد المسجل في صفحة التطبيق على المتجر.</p>'+
  '<p>نص القرآن العثماني من AlQuran Cloud، والتفسير للسعدي فقط عبر QuranEnc، والصوتيات من EveryAyah.</p>'+
  '<h3 style="color:var(--petrol)">التراخيص</h3>'+
  '<p>أيقونات الواجهة من مشروع Lucide مفتوح المصدر (رخصة ISC)، ورمز QR للدعوة يولَّد محليًا بمكتبة qrcode-generator مفتوحة المصدر (رخصة MIT)، ومسح QR داخل التطبيق بمكتبة jsQR مفتوحة المصدر (رخصة Apache-2.0) عند غياب BarcodeDetector.</p>'+
  '<details class="license-box"><summary>ترخيص مولّد QR (MIT) — النص الكامل</summary><pre dir="ltr">'+esc(LICENSE_QRCODE)+'</pre></details>'+
  '<details class="license-box"><summary>ترخيص أيقونات Lucide (ISC) — النص الكامل</summary><pre dir="ltr">'+esc(LICENSE_LUCIDE)+'</pre></details>'+
  '<p>قارئ صفحات المصحف: خط KFGQPC HAFS Uthmanic Script الإصدار 2.2 من مجمع الملك فهد لطباعة المصحف الشريف، وبيانات تقسيم الصفحات والسطور ومواقع الكلمات من مشروع quran-qcf4.</p>'+
  '<details class="license-box"><summary>ترخيص خط حفص العثماني (KFGQPC EULA) — النص الكامل</summary><pre dir="ltr">'+esc(LICENSE_KFGQPC)+'</pre></details>'+
  '<details class="license-box"><summary>ترخيص بيانات الصفحات (MIT) — النص الكامل</summary><pre dir="ltr">'+esc(LICENSE_QCF4_DATA)+'</pre></details>'+
  '<p class="foot">صدقة جارية عن نفسي ووالديّ وزوجتي وأولادي وأخي وأخواتي، اجعلها اللهم خالصة لوجهك الكريم</p></div>';
}

/* ===== بطاقة المشاركة ===== */
window.shareCard=function(wardId){
  var w=wardById(wardId);if(!w||w.status!=="approved"){toast("البطاقة بعد اعتماد الورد فقط");return;}
  var p=planOf(w);
  var c=document.createElement("canvas");c.width=1080;c.height=1350;
  var x=c.getContext("2d");
  x.fillStyle="#f7f1e3";x.fillRect(0,0,1080,1350);
  x.fillStyle="#0b4a4e";x.beginPath();x.roundRect(70,70,940,1210,48);x.fill();
  x.textAlign="center";x.fillStyle="#e0a11c";
  x.font="800 64px 'Noto Kufi Arabic',sans-serif";x.fillText("رُتِّل",540,240);
  x.fillStyle="#ffffff";x.font="800 92px 'Noto Kufi Arabic',sans-serif";
  x.fillText("أتقنتُ وردي",540,430);
  x.font="700 54px 'Noto Sans Arabic',sans-serif";x.fillStyle="#d7e8e6";
  x.fillText(PLAN_NAMES[p.type]||"ورد الحفظ",540,560);
  x.fillText("الصفحات "+w.page_from+" – "+w.page_to,540,660);
  if(profile&&profile.name){x.fillStyle="#ffffff";x.font="800 60px 'Noto Sans Arabic',sans-serif";x.fillText(profile.name,540,800);}
  x.fillStyle="#e0a11c";x.font="700 44px 'Noto Sans Arabic',sans-serif";
  x.fillText("مراجعة القرآن بطريقة ممتعة",540,1080);
  x.fillStyle="#d7e8e6";x.font="400 34px 'Noto Sans Arabic',sans-serif";
  x.fillText("صدقة جارية عن نفسي ووالديّ وزوجتي وأولادي وأخي وأخواتي",540,1180);
  var url=c.toDataURL("image/png");
  var out=document.getElementById("shareOut");
  if(out)out.innerHTML='<div class="card" style="text-align:center"><img src="'+url+'" style="width:100%;border-radius:18px">'+
    '<a class="btn" style="text-decoration:none" href="'+url+'" download="rattel-ward.png">تنزيل البطاقة</a></div>';
  toast("بطاقتك جاهزة للمشاركة");
};


/* أيقونات التنقل: Lucide (ISC) بنفس الشبكة والخط */
var NAV_ICONS={
 home:'<path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/>',
 plans:'<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
 mushaf:'<path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/>',
 adhkar:'<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="1"/>',
 report:'<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
 settings:'<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
 dash:'<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
 students:'<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
 newplan:'<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/><path d="M12 14v4"/><path d="M10 16h4"/>',
 rewards:'<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/>'
};
function navIcon(k){return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'+(NAV_ICONS[k]||NAV_ICONS.home)+'</svg>';}
function buzz(ms){try{if(navigator.vibrate)navigator.vibrate(ms||12);}catch(e){}}
function animateFx(){
  document.querySelectorAll(".ringprog").forEach(function(c){
    requestAnimationFrame(function(){requestAnimationFrame(function(){
      c.style.strokeDashoffset=c.getAttribute("data-off");});});
  });
  document.querySelectorAll(".stat b,.grade,.hero-num").forEach(function(el){
    var raw=el.textContent.trim(),m=raw.match(/^[٠-٩0-9]+/);if(!m)return;
    var target=parseInt(m[0].replace(/[٠-٩]/g,function(d){return "٠١٢٣٤٥٦٧٨٩".indexOf(d);}),10);
    if(!target||target>10000)return;
    var suffix=raw.slice(m[0].length),t0=null;
    function step(t){if(!t0)t0=t;var p=Math.min(1,(t-t0)/750);
      var v=Math.round(target*(1-Math.pow(1-p,3)));
      el.textContent=(typeof ar==="function"?ar(v):v)+suffix;
      if(p<1)requestAnimationFrame(step);}
    requestAnimationFrame(step);
  });
}
document.addEventListener("pointerdown",function(e){
  var b=e.target.closest("button,.daychip");if(!b||b.disabled)return;
  var r=b.getBoundingClientRect(),d=Math.max(r.width,r.height)*2.1;
  var s=document.createElement("span");s.className="ripple";
  s.style.width=s.style.height=d+"px";
  s.style.left=(e.clientX-r.left)+"px";s.style.top=(e.clientY-r.top)+"px";
  b.appendChild(s);setTimeout(function(){s.remove();},600);
},true);



/* ===== أيقونات Lucide مفتوحة المصدر (ISC) — المسارات من lucide.dev ===== */
var LUCIDE={
 trophy:'<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/>',
 checkCircle:'<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
 rotateCcw:'<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
 bookOpen:'<path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/>',
 sparkles:'<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/><path d="M20 3v4"/><path d="M22 5h-4"/><path d="M4 17v2"/><path d="M5 18H3"/>',
 target:'<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
 arrowLeft:'<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
 mic:'<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/>',
 x:'<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
 lock:'<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
 check:'<path d="M20 6 9 17l-5-5"/>',
 flame:'<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
 bell:'<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
 eye:'<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>',
 trendingUp:'<polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/>',
 trendingDown:'<polyline points="22 17 13.5 8.5 8.5 13.5 2 7"/><polyline points="16 17 22 17 22 11"/>',
 minus:'<path d="M5 12h14"/>',
 clock:'<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
 settings:'<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
 users:'<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
 alert:'<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
 maximize:'<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>',
 minimize:'<path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/>'
};
function lucide(name){return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+(LUCIDE[name]||"")+'</svg>';}
var LICENSE_LUCIDE="Lucide Icons — https://lucide.dev\nIcons used: trophy, circle-check, rotate-ccw, book-open, sparkles, target, arrow-left, mic, x, lock, check, flame, bell, eye, trending-up, trending-down, minus, clock, settings, users, triangle-alert, maximize, minimize, house, layers, circle-dot, chart-column, layout-grid, calendar-plus, book\n\nISC License\n\nCopyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022.\n\nPermission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.\n\nTHE SOFTWARE IS PROVIDED \"AS IS\" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.\n";

/* ===== الدرجة من الأخطاء ===== */
function computeWardGrade(wardId,pages,errors){
  var words=0,ayahs={},errWords=0,byCat={};
  (pages||[]).forEach(function(pg){(pg&&pg.lines||[]).forEach(function(line){
    (line.words||[]).forEach(function(w){
      if(w.type==="word"){words++; if(w.verse_key)ayahs[w.verse_key]=1;}
    });});});
  (errors||[]).forEach(function(e){
    byCat[e.category]=(byCat[e.category]||0)+1;
    var from=e.word_position_from,to=e.word_position_to;
    errWords+=(from!=null&&to!=null&&to>=from)?(to-from+1):1;
  });
  var total=(errors||[]).length;
  var score=words>0?Math.max(0,Math.min(100,Math.round((words-errWords)/words*100)))
    :Math.max(0,100-total*5);
  var label=score>=95?"ممتاز":score>=90?"جيد جدًا":score>=80?"جيد":score>=70?"مقبول":"يحتاج مراجعة";
  return {score:score,label:label,words:words,ayahs:Object.keys(ayahs).length,
    errors:total,errorWords:errWords,byCat:byCat};
}
/* ===== درجة ورد معتمد تاريخيًا =====
   إن حُفظت الدرجة في قاعدة البيانات (قسم grade_score في المخطط) تُقرأ
   كما هي؛ وقبل تنفيذ ذلك القسم تُحسب هنا بنفس معادلة شاشة النتيجة من
   كلمات صفحات الورد (بيانات assets المحلية) وأخطائه المسجلة، وتُخزّن
   مؤقتًا في الذاكرة حتى لا تُعاد قراءة الصفحات مع كل رسم. */
function gradeLabel(score){
  return score>=95?"ممتاز":score>=90?"جيد جدًا":score>=80?"جيد":
    score>=70?"مقبول":"يحتاج مراجعة";
}
var wardGradeCache={},gradeRerenderTimer=0;
function scheduleGradeRerender(){
  if(gradeRerenderTimer)return;
  gradeRerenderTimer=setTimeout(function(){
    gradeRerenderTimer=0;
    var page=window.__rattelPage;
    if(["dash","student","studentreport","students"].indexOf(page)<0)return;
    if(livePageBusy()){ scheduleGradeRerender(); return; }
    renderReal(page,true);
  },250);
}
function cachedWardGrade(w,errors){
  if(!w)return null;
  if(w.grade_score!=null&&isFinite(+w.grade_score)){
    var sc=Math.max(0,Math.min(100,Math.round(+w.grade_score)));
    return {score:sc,label:gradeLabel(sc),words:+w.grade_words||0,
      errorWords:+w.grade_error_words||0,errors:(errors||[]).length,stored:true};
  }
  var sig=[w.page_from,w.page_to].join("-")+"|"+(errors||[]).map(function(e){
    return [e.id,e.status,e.category,e.word_position_from,e.word_position_to].join(":");
  }).join(";");
  var hit=wardGradeCache[w.id];
  if(hit&&hit.sig===sig)return hit.grade; /* قد يكون null إن تعذر الحساب */
  if(hit&&hit.sig===sig&&hit.loading)return null;
  wardGradeCache[w.id]={sig:sig,grade:null,loading:true};
  var range=wardPageRange(w);
  if(!range){ wardGradeCache[w.id]={sig:sig,grade:null,loading:false}; return null; }
  var wanted=[]; for(var p=range.from;p<=range.to;p++)wanted.push(p);
  Promise.all(wanted.map(function(pg){
    return loadPageData(pg).catch(function(){return null;});
  })).then(function(pages){
    var valid=pages.filter(Boolean);
    var grade=valid.length===wanted.length
      ?computeWardGrade(w.id,valid,errors||[]):null;
    if(wardGradeCache[w.id]&&wardGradeCache[w.id].sig===sig){
      wardGradeCache[w.id]={sig:sig,grade:grade,loading:false};
      scheduleGradeRerender();
    }
  }).catch(function(){
    if(wardGradeCache[w.id]&&wardGradeCache[w.id].sig===sig)
      wardGradeCache[w.id]={sig:sig,grade:null,loading:false};
  });
  return null;
}
function approvedWardsOf(studentId,wards){
  return (wards||[]).filter(function(w){
    return w.student_id===studentId&&w.status==="approved";
  }).sort(function(a,b){
    var ka=String(a.decided_at||a.updated_at||a.due_on||""),
        kb=String(b.decided_at||b.updated_at||b.due_on||"");
    return ka.localeCompare(kb)||(a.seq-b.seq);
  });
}
/* آخر درجة وفرقها عن الورد المعتمد قبلها (نقاط مئوية) إن توفرت */
function studentGradeTrend(studentId,wards,errors){
  var approved=approvedWardsOf(studentId,wards);
  if(!approved.length)return {approved:0,last:null,prev:null,diff:null};
  function gradeOf(w){
    return cachedWardGrade(w,(errors||[]).filter(function(e){return e.ward_id===w.id;}));
  }
  var last=gradeOf(approved[approved.length-1]);
  var prev=approved.length>1?gradeOf(approved[approved.length-2]):null;
  return {approved:approved.length,last:last,prev:prev,
    diff:(last&&prev)?last.score-prev.score:null};
}
/* حفظ الدرجة في قاعدة البيانات عند القرار؛ صامت تمامًا قبل تنفيذ قسمها */
function recordWardGrade(wardId,grade){
  if(!wardId||!grade)return;
  rpc("record_ward_grade",{p_ward_id:wardId,p_score:grade.score,
    p_words:grade.words||0,p_error_words:grade.errorWords||0})
    .catch(function(){});
}
function recordWardGradeFromPages(w,errors){
  var range=wardPageRange(w); if(!range)return;
  var wanted=[]; for(var p=range.from;p<=range.to;p++)wanted.push(p);
  Promise.all(wanted.map(function(pg){
    return loadPageData(pg).catch(function(){return null;});
  })).then(function(pages){
    var valid=pages.filter(Boolean);
    if(valid.length===wanted.length)
      recordWardGrade(w.id,computeWardGrade(w.id,valid,errors||[]));
  }).catch(function(){});
}
function nextReadyWard(w){
  if(!w)return null;
  var list=(cache.wards||[]).filter(function(x){
    return x.plan_id===w.plan_id&&x.id!==w.id&&x.seq>w.seq&&
      ["ready","requested","needs_repeat"].indexOf(x.status)>=0;
  }).sort(function(a,b){return a.seq-b.seq;});
  return list[0]||null;
}
function gradeRingHtml(grade,size){
  size=size||168;
  var r=(size/2)-9,c=2*Math.PI*r,off=c*(1-grade.score/100);
  return '<div class="grade-ring" style="width:'+size+'px;height:'+size+'px">'+
    '<svg width="'+size+'" height="'+size+'" viewBox="0 0 '+size+' '+size+'">'+
    '<circle cx="'+size/2+'" cy="'+size/2+'" r="'+r+'" fill="none" stroke="#e7dcc2" stroke-width="13"/>'+
    '<circle class="ringprog" cx="'+size/2+'" cy="'+size/2+'" r="'+r+'" fill="none" stroke="#C98B0B" stroke-width="13" stroke-linecap="round" stroke-dasharray="'+c+'" stroke-dashoffset="'+c+'" data-off="'+off+'"/></svg>'+
    '<div class="gnum"><b>'+ar(grade.score)+'٪</b><span>'+esc(grade.label)+'</span></div></div>';
}
function confettiHtml(){
  var colors=["#f5c86b","#e0a11c","#37d67a","#ffffff","#7fd1c8"],out='<div class="confetti" aria-hidden="true">';
  for(var i=0;i<42;i++){
    var left=(i*37)%100,delay=((i*13)%18)/10,dur=2.2+((i*7)%10)/8;
    out+='<i style="left:'+left+'%;background:'+colors[i%colors.length]+
      ';animation-delay:'+delay+'s;animation-duration:'+dur+'s"></i>';
  }
  return out+'</div>';
}

function resultCardHtml(res,forTeacher){
  var g=res.grade||{score:0,label:"",words:0,ayahs:0,errors:0,byCat:{}};
  var cats=Object.keys(ERR_CATS).filter(function(c){return g.byCat&&g.byCat[c];});
  var maxCat=cats.reduce(function(m,c){return Math.max(m,g.byCat[c]);},1);
  var catBars=cats.length?'<div class="sheet"><h3 class="sheet-h">الأخطاء بأنواعها</h3><div class="cat-bars">'+
    cats.map(function(c){return '<div class="cb"><span class="lab">'+ERR_CATS[c]+'</span>'+
      '<span class="track"><span class="fill" style="width:'+Math.round(g.byCat[c]/maxCat*100)+'%"></span></span>'+
      '<b>'+ar(g.byCat[c])+'</b></div>';}).join("")+'</div></div>'
    :'<div class="sheet sheet-center">'+lucide("sparkles")+' دون أي خطأ، ما شاء الله</div>';
  var errItems=(res.errors||[]).map(function(e){
    return '<div class="queue-row"><span class="pinfo"><b>'+esc(e.word_text||"كلمة")+' · '+esc(ERR_CATS[e.category]||e.category)+'</b>'+
      '<small>'+esc(surahNameOf(e.surah||0))+' · آية '+ar(e.ayah||0)+' · صفحة '+ar(e.page)+
      (e.note?' · '+esc(e.note):'')+'</small></span></div>';
  }).join("");
  var next=res.nextWard;
  var nextHtml=res.approve?(next?
    '<div class="petrol-bar"><div class="pb-row"><b>'+lucide("bookOpen")+' الورد التالي فُتح لك</b></div>'+
    '<p class="pb-sub">'+esc(liveWardLabel(next))+'</p>'+
    (forTeacher?'':'<button class="btn hero-main" onclick="realGo(\'home\')">انتقل لوردك التالي '+lucide("arrowLeft")+'</button>')+'</div>'
    :'<div class="petrol-bar"><div class="pb-row"><b>أتممت آخر ورد في هذه الخطة</b></div>'+
      '<p class="pb-sub">بارك الله فيك، راجع خططك من الرئيسية.</p></div>')
    :'<div class="sheet"><h3 class="sheet-h">'+lucide("rotateCcw")+' راجع هذه الأخطاء ثم سمّع من جديد</h3>'+
      (errItems?'<div class="sheet-list sheet-inset">'+errItems+'</div>':'')+
      (forTeacher?'':'<button class="btn hero-main" onclick="openSelfReview(\''+res.wardId+'\')">راجع ذاتيًا بالمصحف الفارغ</button>')+'</div>';
  return '<div class="result-top'+(res.approve?"":" repeat")+'">'+(res.approve?confettiHtml():"")+
    '<div class="result-kicker">'+lucide(res.approve?"trophy":"rotateCcw")+
    (res.approve?" نتيجة التسميع":" نتيجة التسميع")+'</div>'+
    '<h1 class="result-title">'+(res.approve?"أتقنت <span>وردك</span>":"يحتاج الورد <span>إعادة</span>")+'</h1>'+
    '<p class="page-sub">'+(res.selfMode
      ?(res.approve?"اعتمدتَ إتقانك بنفسك وفُتح لك الورد التالي.":"قررتَ إعادة هذا الورد بعد مراجعة الأخطاء أسفل.")
      :(res.approve?"اعتمد معلمك إتقانك وفُتح لك الورد التالي.":"طلب معلمك إعادة هذا الورد بعد مراجعة الأخطاء أسفل."))+'</p>'+
    gradeRingHtml(g)+
    '<p class="grade-note">الدرجة = الكلمات الصحيحة من كلمات الورد'+(g.words?' ('+ar(g.words-g.errorWords)+' من '+ar(g.words)+')':'')+'</p></div>'+
    '<div class="big-stats">'+
    '<div><b>'+ar(g.ayahs)+'</b><small>آية</small></div>'+
    '<div><b>'+ar(g.words)+'</b><small>كلمة</small></div>'+
    '<div><b>'+ar(g.errors)+'</b><small>خطأ</small></div></div>'+
    catBars+nextHtml;
}
var resultState=null;
function resultPage(){
  if(!resultState)return header("النتيجة","")+emptyBox("لا نتيجة حديثة بعد.",
    '<button class="btn" onclick="realGo(\'home\')">عودة للرئيسية</button>');
  return header("نتيجة التسميع",liveWardLabel(wardById(resultState.wardId)||{plan_id:"",seq:"",page_from:"",page_to:""}))+
    resultCardHtml(resultState,false)+
    '<button class="btn ghost" onclick="realGo(\'home\')">عودة للرئيسية</button>';
}
/* وصول قرار المعلم للطالب: انتقال فوري لشاشة النتيجة دون إغلاق وفتح */
function showStudentResult(data){
  if(!data||!data.wardId)return;
  resultState={wardId:data.wardId,approve:!!data.approve,grade:data.grade,
    decisionStatus:data.approve?"approved":"needs_repeat",
    errors:data.errors||wardErrors(data.wardId),nextWard:null};
  if(liveCall&&liveCall.wardId===data.wardId){cleanupLiveCall();renderLiveCallBar();}
  buzz(data.approve?[60,60,120]:[90,50,90]);
  renderReal("result",false,true);
  loadRealData().then(function(){
    var w=wardById(data.wardId);
    if(w&&resultState&&resultState.wardId===data.wardId){
      resultState.nextWard=nextReadyWard(w);
      if(window.__rattelPage==="result")renderReal("result",true);
    }
  }).catch(function(){});
}

/* ===== شريط تحكم المعلم الثابت: آية تالية + حفظ خطأ بضغطتين ===== */
function autoRevealOn(){
  try{return localStorage.getItem("rattel_auto_reveal")==="1";}catch(e){return false;}
}
function renderTeacherDock(){
  var old=document.getElementById("teacherDock");
  if(window.__rattelPage==="selfreview"&&isSelfMode()&&selfState){
    var el2=old||document.createElement("div"); el2.id="teacherDock";
    var sel2=selfState.errSel;
    if(selfState.savingError){
      el2.innerHTML='<div class="dock-title">'+lucide("mic")+' جارٍ حفظ الخطأ…</div>';
    }else if(sel2){
      el2.innerHTML='<div class="dock-title">'+lucide("target")+' «'+esc(sel2.texts.join(" "))+'» — اختر نوع خطئك فيُحفظ فورًا</div>'+
        '<div class="dock-cats">'+Object.keys(ERR_CATS).map(function(c){
          return '<button onclick="saveSelfError(\''+c+'\')">'+ERR_CATS[c]+'</button>';
        }).join("")+'</div>'+
        '<div class="dock-hint">اضغط كلمة أخرى من نفس الآية لتوسيع التحديد · <button style="background:none;color:#b3261e;font-weight:900;font-family:inherit" onclick="clearSelfErrSel()">إلغاء التحديد</button></div>';
    }else{
      el2.innerHTML='<div class="dock-hint">سمّع من حفظك، وبعد ظهور الآية اضغط الكلمة الخطأ ثم نوعها هنا — بضغطتين.</div>'+
        '<div class="dock-row"><button class="btn petrol dock-next" onclick="selfDecide(true)">'+lucide("checkCircle")+' اعتماد الورد</button>'+
        '<button class="btn ghost dock-side" onclick="selfDecide(false)">أحتاج إعادة</button></div>';
    }
    if(!old)document.body.appendChild(el2);
    return;
  }
  var show=window.__rattelPage==="session"&&profile&&profile.role!=="student"&&sessionState.wardId;
  if(!show){if(old)old.remove();return;}
  var w=wardById(sessionState.wardId); if(!w){if(old)old.remove();return;}
  var el=old||document.createElement("div"); el.id="teacherDock";
  var sel=sessionState.sel;
  if(sessionState.savingError){
    el.innerHTML='<div class="dock-title">'+lucide("mic")+' جارٍ حفظ الخطأ…</div>';
  }else if(sel){
    el.innerHTML='<div class="dock-title">'+lucide("target")+' «'+esc(sel.texts.join(" "))+'» — اختر نوع الخطأ فيُحفظ فورًا</div>'+
      '<div class="dock-cats">'+Object.keys(ERR_CATS).map(function(c){
        return '<button onclick="saveSessionError(\''+c+'\')">'+ERR_CATS[c]+'</button>';
      }).join("")+'</div>'+
      '<div class="dock-hint">اضغط كلمة أخرى من نفس الآية لتوسيع التحديد · <button style="background:none;color:#b3261e;font-weight:900;font-family:inherit" onclick="clearSessionSel()">إلغاء التحديد</button></div>'+
      undoErrorButtonHtml();
  }else if(sessionState.noteFor){
    el.innerHTML='<div class="dock-title">'+lucide("checkCircle")+' سُجّل الخطأ ووصل الطالب — ملاحظة اختيارية؟</div>'+
      '<div class="dock-row"><input id="dockNoteInput" class="dock-note" placeholder="ملاحظة للطالب (اختيارية)">'+
      '<button class="btn petrol dock-side" onclick="addErrorNote()">إرسال</button>'+
      '<button class="btn ghost dock-side" onclick="dismissErrorNote()">تخطي</button></div>'+
      undoErrorButtonHtml();
  }else if(liveCall&&liveCall.wardId===w.id&&liveCall.role!=="student"){
    var order=wardAyahOrder(teacherWardPages(w));
    var revealed=normalizeRevealedAyahs(liveCall.revealedAyahs);
    var next=order.filter(function(vk){return revealed.indexOf(vk)<0;})[0];
    el.innerHTML='<div class="dock-row">'+
      '<button class="btn petrol dock-next" onclick="revealNextLiveAyah()"'+(next?"":" disabled")+'>'+
      lucide("bookOpen")+' الآية التالية'+(next?' · '+esc(ayahLabel(next)):'')+'</button>'+
      '<button class="btn ghost dock-side" onclick="hideLastLiveAyah()"'+(revealed.length?"":" disabled")+'>إخفاء الأخيرة</button></div>'+
      '<div class="dock-row" style="margin-top:8px"><button class="dock-switch'+(autoRevealOn()?" on":"")+
      '" style="flex:1" onclick="toggleAutoReveal()"><span class="sw"></span>إظهار تلقائي عند توقف الطالب</button>'+
      '<span class="dock-hint" style="flex:1;padding:8px 0">'+ar(revealed.length)+' من '+ar(order.length)+' آية ظاهرة</span></div>'+
      undoErrorButtonHtml();
  }else if(sessionState.result&&sessionState.result.wardId===w.id){
    el.innerHTML='<div class="dock-row"><button class="btn petrol dock-next" onclick="realGo(\'dash\')">'+lucide("checkCircle")+' عودة للوحة</button></div>';
  }else{
    el.innerHTML='<div class="dock-hint">اضغط أي كلمة خطأ في الصفحة ثم نوع الخطأ هنا — بضغطتين، أو اضغط مطوّلًا على الكلمة فتظهر الأنواع مباشرة.</div>'+
      undoErrorButtonHtml()+
      '<div class="dock-row"><button class="btn petrol dock-next" onclick="sessionDecide(true)">'+lucide("checkCircle")+' اعتماد الإتقان</button>'+
      '<button class="btn ghost dock-side" onclick="sessionDecide(false)">طلب إعادة</button></div>';
  }
  if(!old)document.body.appendChild(el);
}
/* إظهار تلقائي: تحليل مستوى صوت الطالب الواصل، كلام ثم صمت نحو ثانية */
window.toggleAutoReveal=function(){
  var on=!autoRevealOn();
  try{localStorage.setItem("rattel_auto_reveal",on?"1":"0");}catch(e){}
  buzz(12); renderTeacherDock();
  if(on){startAutoAnalyser();toast("الإظهار التلقائي يعمل: الآية تظهر بعد توقف الطالب عن الكلام");}
  else{stopAutoAnalyser();toast("أُوقف الإظهار التلقائي، الزر اليدوي يعمل دائمًا");}
};
function autoRevealTick(level,now){
  if(!liveCall||liveCall.role==="student")return false;
  var st=liveCall.autoState||(liveCall.autoState={speechStart:0,lastLoud:0,cooldownUntil:0});
  if(level>0.025){
    if(!st.speechStart)st.speechStart=now;
    st.lastLoud=now; return false;
  }
  if(st.speechStart&&st.lastLoud-st.speechStart>=500&&now-st.lastLoud>=900&&now>=st.cooldownUntil){
    st.speechStart=0; st.lastLoud=0; st.cooldownUntil=now+3000;
    window.revealNextLiveAyah();
    return true;
  }
  if(st.speechStart&&now-st.lastLoud>=900){st.speechStart=0;st.lastLoud=0;}
  return false;
}
function startAutoAnalyser(){
  if(!liveCall||liveCall.role==="student"||!autoRevealOn())return;
  if(liveCall.autoTimer)return;
  if(!liveCall.remoteStream)return; /* يُبدأ عند وصول المسار في ontrack */
  try{
    var AC=window.AudioContext||window.webkitAudioContext; if(!AC)return;
    liveCall.autoCtx=liveCall.autoCtx||new AC();
    if(liveCall.autoCtx.state==="suspended")liveCall.autoCtx.resume();
    var src=liveCall.autoCtx.createMediaStreamSource(liveCall.remoteStream);
    var an=liveCall.autoCtx.createAnalyser(); an.fftSize=512;
    src.connect(an); liveCall.autoAnalyser=an; liveCall.autoSource=src;
    var buf=new Uint8Array(an.fftSize);
    liveCall.autoTimer=setInterval(function(){
      if(!liveCall||!autoRevealOn()){stopAutoAnalyser();return;}
      an.getByteTimeDomainData(buf);
      var sum=0; for(var i=0;i<buf.length;i++){var v=(buf[i]-128)/128;sum+=v*v;}
      autoRevealTick(Math.sqrt(sum/buf.length),Date.now());
    },100);
  }catch(e){ /* تعذّر التحليل: الزر اليدوي يبقى */ }
}
function stopAutoAnalyser(){
  if(!liveCall)return;
  clearInterval(liveCall.autoTimer); liveCall.autoTimer=0;
  try{if(liveCall.autoSource)liveCall.autoSource.disconnect();}catch(e){}
  liveCall.autoSource=null; liveCall.autoAnalyser=null;
  if(liveCall.autoState)liveCall.autoState={speechStart:0,lastLoud:0,cooldownUntil:0};
}
function refreshRevealMarks(){
  if(!liveCall)return;
  var revealed=normalizeRevealedAyahs(liveCall.revealedAyahs);
  document.querySelectorAll("#realPage .mword[data-vk]").forEach(function(el){
    var on=revealed.indexOf(el.getAttribute("data-vk"))>=0;
    if(on&&!el.classList.contains("mrevealed")&&justRevealedAyahs.indexOf(el.getAttribute("data-vk"))>=0){
      el.classList.add("mjust");
      setTimeout(function(){el.classList.remove("mjust");},900);
    }
    el.classList.toggle("mrevealed",on);
  });
  document.querySelectorAll("#realPage .mend[data-vk]").forEach(function(el){
    el.classList.toggle("mrevealed-end",revealed.indexOf(el.getAttribute("data-vk"))>=0);
  });
  justRevealedAyahs=[];
  var st=document.querySelector("[data-reveal-status]");
  if(st){
    var w=wardById(liveCall.wardId);
    var order=w?wardAyahOrder(teacherWardPages(w)):[];
    var next=order.filter(function(vk){return revealed.indexOf(vk)<0;})[0];
    st.textContent="الطالب يرى المصحف فارغًا. أُظهرت "+ar(revealed.length)+" من "+ar(order.length)+
      " آية"+(next?" · التالية: "+ayahLabel(next):" · كل الآيات ظاهرة")+
      ". زر «الآية التالية» ثابت أسفل الشاشة، أو اضغط علامة نهاية الآية.";
  }
  renderTeacherDock();
}

/* ===== جلسة التسميع المباشرة: مكالمة صوتية حية (WebRTC) =====
   الطالب يسمّع مباشرة والمعلم يسمعه لحظيًا، وكلاهما يسمع الآخر.
   الإشارة (signaling) عبر Supabase Realtime Broadcast بقناة خاصة لكل جلسة
   (ward id + رمز عشوائي من قاعدة البيانات) بـWebSocket مباشرة على بروتوكول
   Phoenix channels، دون أي مكتبة خارجية. الصوت نفسه ينتقل بين الجهازين
   مباشرة (DTLS-SRTP مشفر) ولا يمر بقاعدة البيانات.
   STUN عام من Google؛ لا TURN مضمّنًا: لا يوجد TURN مجاني موثوق ببيانات
   اعتماد عامة موثقة رسميًا، وبيانات الاعتماد المشتركة المنشورة في المنتديات
   قد تُلغى أو تُساء. إن أضاف المالك TURN خاصًا به يوضع في
   RATTEL_CONFIG.turnServers (مصفوفة iceServers) فيُستخدم فورًا.
   على الشبكات الصارمة جدًا (NAT متماثل/جدار ناري يمنع UDP) قد لا يتصل
   الصوت بـSTUN وحده؛ عندها يظهر تنبيه واضح ويبقى التسجيل المرسَل بديلًا. */
var liveCall=null; /* حالة المكالمة الحالية أو null */
var livePagesState={wardId:null,pages:[],loading:false,error:"",revealedAyahs:[],freshErrorIds:{}};
function liveIceServers(){
  var servers=[{urls:["stun:stun.l.google.com:19302","stun:stun1.l.google.com:19302"]}];
  try{
    var extra=(window.RATTEL_CONFIG||{}).turnServers;
    if(Array.isArray(extra))extra.forEach(function(s){ if(s&&s.urls)servers.push(s); });
  }catch(e){}
  return servers;
}
function liveSessionForWard(wardId){
  return (cache.liveSessions||[]).filter(function(s){
    return s.ward_id===wardId&&["waiting","active"].indexOf(s.status)>=0;
  })[0]||null;
}
/* ===== مصحف الطالب الفارغ: إظهار آية آية + الخطأ فورًا =====
   الطالب يرى بنية الصفحة دون نص؛ المعلم يُظهر الآية بعد إتمامها، وأي خطأ
   يحفظه يظهر عند الطالب مباشرة في موضعه مع نوعه. الحالة تُبث عبر قناة
   الجلسة نفسها وتُحفظ في live_sessions.revealed_ayahs. */
var lastLiveErrorSnapshot="";
function normalizeRevealedAyahs(list){
  var out=[],seen={};
  (Array.isArray(list)?list:[]).forEach(function(vk){
    if(typeof vk==="string"&&/^\d{1,3}:\d{1,3}$/.test(vk)&&!seen[vk]){seen[vk]=1;out.push(vk);}
  });
  return out;
}
function currentLiveRevealed(wardId){
  if(liveCall&&liveCall.wardId===wardId)return normalizeRevealedAyahs(liveCall.revealedAyahs);
  var row=liveSessionForWard(wardId);
  if(row&&Array.isArray(row.revealed_ayahs))return normalizeRevealedAyahs(row.revealed_ayahs);
  if(livePagesState.wardId===wardId)return normalizeRevealedAyahs(livePagesState.revealedAyahs);
  return [];
}
function wardAyahOrder(pages){
  var out=[],seen={};
  (pages||[]).forEach(function(pg){
    (pg&&pg.lines||[]).forEach(function(line){
      (line.words||[]).forEach(function(w){
        if(w.verse_key&&(w.type==="word"||w.type==="end")&&!seen[w.verse_key]){
          seen[w.verse_key]=1;out.push(w.verse_key);
        }
      });
    });
  });
  return out;
}
function teacherWardPages(w){
  if(sessionState.wardId===w.id&&sessionState.pages&&sessionState.pages.length)
    return sessionState.pages;
  var range=wardPageRange(w),pages=[];
  if(range)for(var pg=range.from;pg<=range.to;pg++)
    if(pageDataCache[pg])pages.push(pageDataCache[pg]);
  return pages;
}
function ayahLabel(vk){
  var parts=String(vk||"").split(":");
  return surahNameOf(+parts[0])+" · آية "+ar(parts[1]||"");
}
function setLiveRevealed(list){
  var revealed=normalizeRevealedAyahs(list);
  if(liveCall)liveCall.revealedAyahs=revealed;
  livePagesState.revealedAyahs=revealed;
  if(liveCall){
    var row=liveSessionForWard(liveCall.wardId);
    if(row)row.revealed_ayahs=revealed;
  }
  return revealed;
}
function scrollToLiveVerse(vk){
  if(!vk)return;
  requestAnimationFrame(function(){
    var el=document.querySelector('#realPage .mword[data-vk="'+vk+'"]');
    if(el&&el.scrollIntoView)el.scrollIntoView({behavior:"smooth",block:"center"});
  });
}
function applyLiveReveal(list){
  var before=liveCall?normalizeRevealedAyahs(liveCall.revealedAyahs):[];
  var revealed=setLiveRevealed(list);
  var newlyList=revealed.filter(function(vk){return before.indexOf(vk)<0;});
  var newly=newlyList[0];
  markJustRevealed(newlyList);
  if(liveCall&&liveCall.role==="student"&&window.__rattelPage==="livecall"){
    renderReal("livecall",true); scrollToLiveVerse(newly);
  }else if(liveCall&&liveCall.role!=="student"&&window.__rattelPage==="session"){
    renderReal("session",true);
  }
  return revealed;
}
/* المعلم يُظهر/يخفي: بث فوري للطالب ثم حفظ في قاعدة البيانات (متسلسل) */
function publishLiveReveal(list){
  if(!liveCall||liveCall.role==="student")return Promise.resolve();
  var beforePub=normalizeRevealedAyahs(liveCall.revealedAyahs);
  var revealed=setLiveRevealed(list);
  markJustRevealed(revealed.filter(function(vk){return beforePub.indexOf(vk)<0;}));
  liveSendSignal({kind:"reveal",from:liveCall.role,revealed:revealed,
    dbAt:liveCall.revealedDbAt||null});
  if(window.__rattelPage==="session")refreshRevealMarks();
  var call=liveCall;
  call.revealPersistChain=(call.revealPersistChain||Promise.resolve()).then(async function(){
    try{
      var res=await rpc("set_live_revealed_ayahs",
        {p_session_id:call.sessionId,p_revealed_ayahs:revealed});
      var row=Array.isArray(res)?res[0]:res;
      if(row&&row.revealed_updated_at){
        call.revealedDbAt=row.revealed_updated_at;
        var cached=liveSessionForWard(call.wardId);
        if(cached){cached.revealed_ayahs=revealed;
          cached.revealed_updated_at=row.revealed_updated_at;}
      }
    }catch(e){
      if(!call.revealPersistWarned){
        call.revealPersistWarned=true;
        toast("ظهرت الآية للطالب، لكن حفظ حالة الإظهار يحتاج تنفيذ قسم revealed_ayahs في مخطط قاعدة البيانات");
      }
    }
  });
  return call.revealPersistChain;
}
window.revealNextLiveAyah=function(){
  if(!liveCall)return;
  var w=wardById(liveCall.wardId); if(!w)return;
  var revealed=normalizeRevealedAyahs(liveCall.revealedAyahs);
  var next=wardAyahOrder(teacherWardPages(w)).filter(function(vk){
    return revealed.indexOf(vk)<0;})[0];
  if(next){buzz(12);publishLiveReveal(revealed.concat([next]));}
};
window.hideLastLiveAyah=function(){
  if(!liveCall)return;
  var w=wardById(liveCall.wardId); if(!w)return;
  var revealed=normalizeRevealedAyahs(liveCall.revealedAyahs);
  var order=wardAyahOrder(teacherWardPages(w));
  var last=null;
  order.forEach(function(vk){if(revealed.indexOf(vk)>=0)last=vk;});
  if(last){buzz(10);publishLiveReveal(revealed.filter(function(vk){return vk!==last;}));}
};
window.revealAllLiveAyahs=function(){
  if(!liveCall)return;
  var w=wardById(liveCall.wardId); if(!w)return;
  buzz(12);publishLiveReveal(wardAyahOrder(teacherWardPages(w)));
};
window.hideAllLiveAyahs=function(){
  if(!liveCall)return;
  buzz(10);publishLiveReveal([]);
};
window.liveAyahEndTap=function(el){
  if(!liveCall||liveCall.role==="student")return;
  var vk=el.getAttribute("data-vk"); if(!vk)return;
  var revealed=normalizeRevealedAyahs(liveCall.revealedAyahs);
  buzz(12);
  publishLiveReveal(revealed.indexOf(vk)>=0
    ? revealed.filter(function(x){return x!==vk;})
    : revealed.concat([vk]));
};
/* أزرار ومؤشر الإظهار في جلسة المعلم */
function liveRevealControlsHtml(w){
  if(!liveCall||liveCall.wardId!==w.id||liveCall.role==="student")return "";
  var order=wardAyahOrder(teacherWardPages(w));
  var revealed=normalizeRevealedAyahs(liveCall.revealedAyahs);
  var next=order.filter(function(vk){return revealed.indexOf(vk)<0;})[0];
  return '<div class="card focus-keep" id="liveRevealControls">'+
    '<p data-reveal-status style="line-height:1.9;margin:0">الطالب يرى المصحف فارغًا. '+
    'أُظهرت '+ar(revealed.length)+' من '+ar(order.length)+' آية'+
    (next?' · التالية: '+esc(ayahLabel(next)):' · كل الآيات ظاهرة')+
    '. زر «الآية التالية» ثابت أسفل الشاشة، أو اضغط علامة نهاية الآية، أو فعّل الإظهار التلقائي من الشريط.</p>'+
    '<div class="row2" style="margin-top:9px"><button class="btn ghost" style="margin-top:0" '+
    'onclick="revealAllLiveAyahs()">إظهار الكل</button>'+
    '<button class="btn ghost" style="margin-top:0" onclick="hideAllLiveAyahs()">إخفاء الكل</button></div></div>';
}
/* الخطأ المحفوظ أثناء الجلسة يصل الطالب فورًا عبر القناة نفسها */
function liveErrorSnapshot(wardId){
  return wardErrors(wardId).map(function(e){
    return [e.id,e.status,e.category,e.note||"",e.verse_key||"",
      e.word_position_from,e.word_position_to].join("|");
  }).join(";");
}
function broadcastLiveError(err){
  if(!liveCall||liveCall.role==="student"||!err||err.ward_id!==liveCall.wardId)return false;
  lastLiveErrorSnapshot=liveErrorSnapshot(liveCall.wardId);
  return liveSendSignal({kind:"live-error",from:liveCall.role,error:err});
}
/* حذف الخطأ بالتراجع يصل الطالب فورًا عبر القناة نفسها */
function broadcastLiveErrorDeleted(errorId,wardId){
  if(liveCall&&liveCall.role!=="student"&&liveCall.wardId===wardId){
    lastLiveErrorSnapshot=liveErrorSnapshot(wardId);
    return liveSendSignal({kind:"live-error-deleted",from:liveCall.role,
      errorId:errorId,wardId:wardId});
  }
  return false;
}
function applyLiveErrorDeleted(data){
  if(!data||!liveCall||data.wardId!==liveCall.wardId||!data.errorId)return;
  cache.errors=(cache.errors||[]).filter(function(e){return e.id!==data.errorId;});
  if(livePagesState.freshErrorIds)delete livePagesState.freshErrorIds[data.errorId];
  lastLiveErrorSnapshot=liveErrorSnapshot(liveCall.wardId);
  if(liveCall.role==="student"&&window.__rattelPage==="livecall"){
    renderReal("livecall",true);
    toast("حذف معلمك آخر خطأ سجّله");
  }
}
function applyLiveError(err){
  if(!err||!liveCall||err.ward_id!==liveCall.wardId)return;
  var idx=-1;
  (cache.errors||[]).forEach(function(e,i){if(e.id&&e.id===err.id)idx=i;});
  if(idx>=0)cache.errors[idx]=Object.assign({},cache.errors[idx],err);
  else cache.errors.push(err);
  lastLiveErrorSnapshot=liveErrorSnapshot(liveCall.wardId);
  if(err.id){
    livePagesState.freshErrorIds=livePagesState.freshErrorIds||{};
    livePagesState.freshErrorIds[err.id]=1;
    setTimeout(function(){
      if(livePagesState.freshErrorIds)delete livePagesState.freshErrorIds[err.id];
      document.querySelectorAll('[data-fresh-error="'+err.id+'"]').forEach(function(el){
        el.classList.remove("mfresh-wrap");el.removeAttribute("data-fresh-error");
        var word=el.querySelector(".mword"); if(word)word.classList.remove("mfresh");
      });
    },5000);
  }
  if(liveCall.role==="student"&&window.__rattelPage==="livecall"){
    renderReal("livecall",true);
    requestAnimationFrame(function(){
      var el=err.id&&document.querySelector('[data-fresh-error="'+err.id+'"]');
      if(el&&el.scrollIntoView)el.scrollIntoView({behavior:"smooth",block:"center"});
    });
  }
}
/* مزامنة احتياطية من قاعدة البيانات إن فات حدث بث (فحص كل ١٥ ثانية) */
function syncLiveSharedFromCache(){
  /* احتياط القرار: لو فات بث «decision» وغيّرت المزامنة حالة الورد،
     ينتقل الطالب لشاشة النتيجة فورًا بدل بقائه في جلسة منتهية.
     سبب المشكلة الأصلي: livePageBusy يستثني livecall/session من إعادة
     الرسم، ولم يكن هناك بث قرار أصلًا، فلا يرى الطالب الاعتماد. */
  if(profile&&profile.role==="student"&&
     ((liveCall&&liveCall.role==="student")||window.__rattelPage==="livecall")){
    var dw=wardById(liveCall?liveCall.wardId:livePagesState.wardId);
    if(dw&&(dw.status==="approved"||dw.status==="needs_repeat")&&
       (!resultState||resultState.wardId!==dw.id||resultState.decisionStatus!==dw.status)){
      var pages=livePagesState.pages||[];
      showStudentResult({wardId:dw.id,approve:dw.status==="approved",
        grade:computeWardGrade(dw.id,pages,wardErrors(dw.id)),
        errors:wardErrors(dw.id)});
      return;
    }
  }
  if(!liveCall)return;
  var row=liveSessionForWard(liveCall.wardId);
  var dbAt=row&&row.revealed_updated_at;
  if(row&&Array.isArray(row.revealed_ayahs)&&dbAt&&
     (!liveCall.revealedDbAt||String(dbAt)>String(liveCall.revealedDbAt))){
    liveCall.revealedDbAt=dbAt;
    if(JSON.stringify(normalizeRevealedAyahs(row.revealed_ayahs))!==
       JSON.stringify(normalizeRevealedAyahs(liveCall.revealedAyahs)))
      applyLiveReveal(row.revealed_ayahs);
    else setLiveRevealed(row.revealed_ayahs);
  }
  var snap=liveErrorSnapshot(liveCall.wardId);
  if(snap!==lastLiveErrorSnapshot){
    var first=lastLiveErrorSnapshot==="";
    lastLiveErrorSnapshot=snap;
    if(!first&&liveCall.role==="student"&&window.__rattelPage==="livecall")
      renderReal("livecall",true);
    else if(!first&&liveCall.role!=="student"&&window.__rattelPage==="session"&&
            !sessionState.sel)
      renderReal("session",true);
  }
}
function liveCallStatusText(){
  if(!liveCall)return "";
  switch(liveCall.phase){
    case "mic": return "جارٍ فتح الميكروفون…";
    case "joining": return "جارٍ الاتصال بقناة الجلسة…";
    case "waiting": return liveCall.role==="student"
      ? "بانتظار انضمام المعلم… أبقِ التطبيق مفتوحًا"
      : "بانتظار الطالب…";
    case "connecting": return "جارٍ توصيل الصوت…";
    case "connected": return "متصل — الصوت مباشر الآن";
    case "reconnecting": return "انقطع الصوت مؤقتًا، جارٍ إعادة التوصيل…";
    case "ended": return liveCall.endReason||"انتهت الجلسة";
    default: return "";
  }
}
function liveCallElapsed(){
  if(!liveCall||!liveCall.connectedAt)return 0;
  return Math.floor((Date.now()-liveCall.connectedAt)/1000);
}
/* شريط مكالمة ثابت أعلى الشاشة: لا يغلق جلسة المعلم ولا صفحات الطالب */
function renderLiveCallBar(){
  var old=document.getElementById("liveCallBar");
  document.body.classList.toggle("has-callbar",!!liveCall);
  if(!liveCall){ if(old)old.remove(); return; }
  var el=old||document.createElement("div");
  el.id="liveCallBar";
  el.setAttribute("style","position:fixed;right:12px;left:12px;top:calc(10px + env(safe-area-inset-top));z-index:90;"+
    "background:linear-gradient(145deg,#117076,#07363a);color:#fff;border-radius:20px;padding:13px 15px;"+
    "box-shadow:0 20px 44px rgba(8,63,67,.5);font-family:inherit");
  var connected=liveCall.phase==="connected";
  var dot=connected?"#37d67a":(liveCall.phase==="ended"?"#e05a4e":"#f3c96b");
  el.innerHTML=
    '<div style="display:flex;gap:10px;align-items:center">'+
    '<span style="width:11px;height:11px;border-radius:50%;background:'+dot+';flex:none;'+
      (connected?"":"animation:bannerIn .8s infinite alternate")+'"></span>'+
    '<div style="flex:1;min-width:0"><div style="font-weight:900;font-size:15.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">'+
      "جلسة مباشرة مع "+esc(liveCall.peerName||"الطرف الآخر")+
      (liveCall.wardLabel?' <span style="color:#f3c96b;font-size:13px">'+esc(liveCall.wardLabel)+"</span>":"")+"</div>"+
    '<div id="liveCallStatus" style="font-size:13px;color:#d7e8e6;line-height:1.6">'+esc(liveCallStatusText())+
      (connected?' · <span id="liveCallTimer">'+fmtDuration(liveCallElapsed())+"</span>":"")+"</div></div>"+
    (liveCall.phase!=="ended"
      ? '<button onclick="toggleLiveMute()" style="background:'+(liveCall.muted?"#e0a11c":"rgba(255,255,255,.16)")+
        ';color:#fff;border:0;border-radius:13px;padding:10px 13px;font-weight:800;font-size:13.5px;font-family:inherit;flex:none">'+
        (liveCall.muted?"إلغاء الكتم":"كتم")+"</button>"+
        '<button onclick="endLiveCall(true)" style="background:#c0392b;color:#fff;border:0;border-radius:13px;'+
        'padding:10px 13px;font-weight:800;font-size:13.5px;font-family:inherit;flex:none">إنهاء</button>'
      : '<button onclick="dismissLiveCall()" style="background:rgba(255,255,255,.16);color:#fff;border:0;'+
        'border-radius:13px;padding:10px 13px;font-weight:800;font-size:13.5px;font-family:inherit;flex:none">إغلاق</button>')+
    "</div>"+
    (liveCall.waitTimedOut&&liveCall.phase==="waiting"
      ? '<div style="margin-top:10px;font-size:13.5px;line-height:1.8;color:#ffe9b8">'+
        "المعلم لم ينضم بعد. يمكنك الاستمرار في الانتظار، أو إنهاء الجلسة وإرسال تسجيل صوتي بدلًا منها."+
        '<div style="display:flex;gap:8px;margin-top:8px">'+
        '<button onclick="extendLiveWait()" style="flex:1;background:#e0a11c;color:#fff;border:0;border-radius:12px;padding:10px;font-weight:800;font-family:inherit">الاستمرار في الانتظار</button>'+
        '<button onclick="endLiveCall(true);realGo(\'home\')" style="flex:1;background:rgba(255,255,255,.16);color:#fff;border:0;border-radius:12px;padding:10px;font-weight:800;font-family:inherit">تسجيل صوتي بدلًا منها</button>'+
        "</div></div>"
      : "");
  if(!old)document.body.appendChild(el);
}
function updateLiveCallBar(){ renderLiveCallBar(); }
window.toggleLiveMute=function(){
  if(!liveCall||!liveCall.localStream)return;
  liveCall.muted=!liveCall.muted;
  liveCall.localStream.getAudioTracks().forEach(function(t){ t.enabled=!liveCall.muted; });
  buzz(10); renderLiveCallBar();
};
window.extendLiveWait=function(){
  if(!liveCall)return;
  liveCall.waitTimedOut=false; armLiveWaitTimeout(); renderLiveCallBar();
};
window.dismissLiveCall=function(){
  cleanupLiveCall(); renderLiveCallBar();
  if(window.__rattelPage==="livecall")renderReal("home");
};
/* ===== إشارة Phoenix channels فوق WebSocket ===== */
function liveSignalUrl(){
  var base=SB_URL.replace(/^http/,"ws");
  return base+"/realtime/v1/websocket?apikey="+encodeURIComponent(SB_KEY)+"&vsn=1.0.0";
}
function liveSendSignal(data){
  if(!liveCall||!liveCall.ws||liveCall.ws.readyState!==1)return false;
  liveCall.refSeq=(liveCall.refSeq||0)+1;
  try{
    liveCall.ws.send(JSON.stringify({
      topic:liveCall.topic, event:"broadcast",
      payload:{event:"signal", type:"broadcast", payload:data},
      ref:String(liveCall.refSeq), join_ref:liveCall.joinRef
    }));
    return true;
  }catch(e){ return false; }
}
function connectLiveSignal(){
  return new Promise(function(resolve,reject){
    var ws;
    try{ ws=new WebSocket(liveSignalUrl()); }
    catch(e){ reject(new Error("تعذر فتح قناة الجلسة المباشرة")); return; }
    liveCall.ws=ws;
    var settled=false;
    var joinTimer=setTimeout(function(){
      if(!settled){ settled=true; reject(new Error("انتهت مهلة الاتصال بقناة الجلسة، تحقق من الإنترنت وحاول مرة أخرى")); }
    },15000);
    ws.onopen=function(){
      liveCall.joinRef="1"; liveCall.refSeq=1;
      ws.send(JSON.stringify({
        topic:liveCall.topic, event:"phx_join",
        payload:{
          config:{broadcast:{self:false,ack:false},presence:{key:""},private:false},
          access_token:(session&&session.access_token)||SB_KEY
        },
        ref:"1", join_ref:"1"
      }));
      liveCall.heartbeat=setInterval(function(){
        if(ws.readyState===1){
          liveCall.refSeq=(liveCall.refSeq||0)+1;
          try{ ws.send(JSON.stringify({topic:"phoenix",event:"heartbeat",payload:{},
            ref:String(liveCall.refSeq)})); }catch(e){}
        }
      },25000);
    };
    ws.onmessage=function(ev){
      var msg; try{ msg=JSON.parse(ev.data); }catch(e){ return; }
      if(!liveCall||liveCall.ws!==ws)return;
      if(msg.event==="phx_reply"&&msg.ref==="1"){
        var status=msg.payload&&msg.payload.status;
        if(!settled){
          settled=true; clearTimeout(joinTimer);
          if(status==="ok")resolve();
          else reject(new Error("رفض الخادم الانضمام لقناة الجلسة"));
        }
        return;
      }
      if(msg.event==="broadcast"&&msg.payload&&msg.payload.event==="signal"){
        handleLiveSignal(msg.payload.payload||{});
      }
    };
    ws.onerror=function(){
      if(!settled){ settled=true; clearTimeout(joinTimer);
        reject(new Error("تعذر الاتصال بقناة الجلسة المباشرة، تحقق من الإنترنت")); }
    };
    ws.onclose=function(){
      if(liveCall&&liveCall.ws===ws&&liveCall.phase!=="ended"){
        /* انقطاع قناة الإشارة لا يقطع صوتًا متصلًا أصلًا، لكنه يمنع إعادة التفاوض */
        if(liveCall.phase!=="connected")
          failLiveCall("انقطع الاتصال بقناة الجلسة. تحقق من الإنترنت ثم ابدأ الجلسة من جديد.");
      }
    };
  });
}
/* ===== WebRTC: الطالب صاحب العرض (offer) دائمًا تجنبًا لتصادم العروض ===== */
function createLivePeer(){
  var pc=new RTCPeerConnection({iceServers:liveIceServers()});
  liveCall.pc=pc; liveCall.pendingIce=[];
  if(liveCall.localStream)
    liveCall.localStream.getTracks().forEach(function(t){ pc.addTrack(t,liveCall.localStream); });
  pc.ontrack=function(ev){
    var audio=document.getElementById("liveRemoteAudio");
    if(!audio){
      audio=document.createElement("audio");
      audio.id="liveRemoteAudio"; audio.autoplay=true; audio.setAttribute("playsinline","");
      audio.style.display="none"; document.body.appendChild(audio);
    }
    if(ev.streams&&ev.streams[0]){audio.srcObject=ev.streams[0];
      liveCall.remoteStream=ev.streams[0]; startAutoAnalyser();}
    var p=audio.play(); if(p&&p.catch)p.catch(function(){});
  };
  pc.onicecandidate=function(ev){
    if(ev.candidate)liveSendSignal({kind:"ice",from:liveCall.role,candidate:ev.candidate.toJSON()});
  };
  pc.onconnectionstatechange=function(){
    if(!liveCall||liveCall.pc!==pc)return;
    var st=pc.connectionState;
    if(st==="connected"){
      if(!liveCall.connectedAt)liveCall.connectedAt=Date.now();
      liveCall.phase="connected"; liveCall.waitTimedOut=false;
      clearTimeout(liveCall.waitTimer);
      buzz(20); renderLiveCallBar();
    }else if(st==="disconnected"){
      if(liveCall.phase==="connected"){ liveCall.phase="reconnecting"; renderLiveCallBar(); }
      clearTimeout(liveCall.disconnectTimer);
      liveCall.disconnectTimer=setTimeout(function(){
        if(liveCall&&liveCall.pc===pc&&pc.connectionState!=="connected")requestLiveIceRestart();
      },6000);
    }else if(st==="failed"){
      requestLiveIceRestart();
    }
  };
  return pc;
}
async function makeLiveOffer(iceRestart){
  if(!liveCall||!liveCall.pc)return;
  try{
    var offer=await liveCall.pc.createOffer(iceRestart?{iceRestart:true}:undefined);
    await liveCall.pc.setLocalDescription(offer);
    liveSendSignal({kind:"offer",from:liveCall.role,sdp:liveCall.pc.localDescription});
  }catch(e){ /* إعادة المحاولة عند وصول hello جديد أو طلب إعادة */ }
}
function requestLiveIceRestart(){
  if(!liveCall||liveCall.phase==="ended")return;
  liveCall.restartTries=(liveCall.restartTries||0)+1;
  if(liveCall.restartTries>3){
    failLiveCall("تعذر توصيل الصوت بين الجهازين، غالبًا بسبب شبكة صارمة. جرّب شبكة أخرى، أو أرسل تسجيلًا صوتيًا بدلًا من الجلسة المباشرة.");
    return;
  }
  liveCall.phase="reconnecting"; renderLiveCallBar();
  if(liveCall.role==="student")makeLiveOffer(true);
  else liveSendSignal({kind:"restart-request",from:liveCall.role});
}
async function flushLiveIce(){
  if(!liveCall||!liveCall.pc||!liveCall.pc.remoteDescription)return;
  var queued=liveCall.pendingIce||[]; liveCall.pendingIce=[];
  for(var i=0;i<queued.length;i++){
    try{ await liveCall.pc.addIceCandidate(queued[i]); }catch(e){}
  }
}
async function handleLiveSignal(data){
  if(!liveCall||!data||data.from===liveCall.role)return;
  try{
    if(data.kind==="hello"){
      liveCall.peerPresent=true;
      if(liveCall.role!=="student")
        liveSendSignal({kind:"reveal",from:liveCall.role,
          revealed:normalizeRevealedAyahs(liveCall.revealedAyahs),
          dbAt:liveCall.revealedDbAt||null});
      if(liveCall.phase==="waiting"){ liveCall.phase="connecting"; renderLiveCallBar(); }
      if(liveCall.role==="student"&&liveCall.pc&&
         (!liveCall.pc.remoteDescription||liveCall.pc.connectionState==="failed"))
        makeLiveOffer(liveCall.pc.connectionState==="failed");
    }else if(data.kind==="offer"&&liveCall.role!=="student"){
      if(!liveCall.pc)createLivePeer();
      await liveCall.pc.setRemoteDescription(data.sdp);
      await flushLiveIce();
      var answer=await liveCall.pc.createAnswer();
      await liveCall.pc.setLocalDescription(answer);
      liveSendSignal({kind:"answer",from:liveCall.role,sdp:liveCall.pc.localDescription});
      if(liveCall.phase==="waiting"){ liveCall.phase="connecting"; renderLiveCallBar(); }
    }else if(data.kind==="answer"&&liveCall.role==="student"){
      if(liveCall.pc&&!liveCall.pc.currentRemoteDescription){
        await liveCall.pc.setRemoteDescription(data.sdp);
        await flushLiveIce();
      }
    }else if(data.kind==="ice"&&data.candidate){
      if(liveCall.pc&&liveCall.pc.remoteDescription){
        try{ await liveCall.pc.addIceCandidate(data.candidate); }catch(e){}
      }else if(liveCall.pc){
        liveCall.pendingIce.push(data.candidate);
      }
    }else if(data.kind==="reveal"&&liveCall.role==="student"){
      if(data.dbAt)liveCall.revealedDbAt=data.dbAt;
      applyLiveReveal(data.revealed||[]);
    }else if(data.kind==="live-error"&&liveCall.role==="student"){
      applyLiveError(data.error);
    }else if(data.kind==="live-error-deleted"&&liveCall.role==="student"){
      applyLiveErrorDeleted(data);
    }else if(data.kind==="decision"&&liveCall.role==="student"){
      showStudentResult(data);
    }else if(data.kind==="restart-request"&&liveCall.role==="student"){
      makeLiveOffer(true);
    }else if(data.kind==="bye"){
      var wasConnected=!!liveCall.connectedAt;
      endLiveCall(false);
      toast(wasConnected?"أنهى الطرف الآخر الجلسة المباشرة":"غادر الطرف الآخر الجلسة قبل اكتمال الاتصال");
    }
  }catch(e){ /* إشارة تالفة لا تُسقط الجلسة */ }
}
function armLiveWaitTimeout(){
  clearTimeout(liveCall.waitTimer);
  liveCall.waitTimer=setTimeout(function(){
    if(liveCall&&liveCall.phase==="waiting"&&liveCall.role==="student"){
      liveCall.waitTimedOut=true; renderLiveCallBar();
      try{ if(navigator.vibrate)navigator.vibrate([90,50,90]); }catch(e){}
    }
  },120000);
}
function cleanupLiveCall(){
  if(!liveCall)return;
  var c=liveCall; liveCall=null;
  clearInterval(c.heartbeat); clearInterval(c.helloTimer); clearInterval(c.clockTimer);
  clearInterval(c.autoTimer);
  try{if(c.autoSource)c.autoSource.disconnect();}catch(e){}
  try{if(c.autoCtx)c.autoCtx.close();}catch(e){}
  clearTimeout(c.waitTimer); clearTimeout(c.disconnectTimer);
  try{ if(c.ws){ c.ws.onclose=null; c.ws.close(); } }catch(e){}
  try{ if(c.pc)c.pc.close(); }catch(e){}
  if(c.localStream)c.localStream.getTracks().forEach(function(t){ t.stop(); });
  var audio=document.getElementById("liveRemoteAudio");
  if(audio){ try{ audio.pause(); audio.srcObject=null; }catch(e){} }
}
function failLiveCall(message){
  if(!liveCall)return;
  var sessionId=liveCall.sessionId;
  cleanupLiveCall();
  if(sessionId)rpc("end_live_session",{p_session_id:sessionId}).catch(function(){});
  toast(message);
  renderLiveCallBar();
  if(window.__rattelPage==="livecall")renderReal("home");
  liveRefresh(0);
}
window.endLiveCall=function(notifyPeer){
  if(!liveCall)return;
  var sessionId=liveCall.sessionId;
  if(notifyPeer)liveSendSignal({kind:"bye",from:liveCall.role});
  cleanupLiveCall();
  renderLiveCallBar();
  if(sessionId)rpc("end_live_session",{p_session_id:sessionId})
    .then(function(){ liveRefresh(0); }).catch(function(){});
  toast("انتهت الجلسة المباشرة");
  if(window.__rattelPage==="livecall")renderReal("home");
};
/* بدء محرك المكالمة بعد الحصول على جلسة من قاعدة البيانات (رمز القناة) */
async function startLiveEngine(opts){
  if(liveCall)throw new Error("توجد جلسة مباشرة جارية أصلًا، أنهِها أولًا");
  if(!window.RTCPeerConnection||!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia)
    throw new Error("المكالمات الصوتية غير مدعومة على هذا الجهاز أو المتصفح");
  liveCall={
    sessionId:opts.sessionId||null, wardId:opts.wardId, role:opts.role,
    peerName:opts.peerName||"", wardLabel:opts.wardLabel||"",
    topic:"realtime:rattel-live-"+opts.wardId+"-"+opts.roomToken,
    phase:"mic", muted:false, connectedAt:0, peerPresent:false,
    ws:null, pc:null, localStream:null, pendingIce:[], refSeq:0, joinRef:"1",
    heartbeat:0, helloTimer:0, clockTimer:0, waitTimer:0, disconnectTimer:0,
    waitTimedOut:false, restartTries:0, endReason:"",
    revealedAyahs:normalizeRevealedAyahs(opts.revealedAyahs),
    revealedDbAt:opts.revealedDbAt||null, revealPersistChain:null,
    revealPersistWarned:false
  };
  livePagesState.revealedAyahs=liveCall.revealedAyahs;
  lastLiveErrorSnapshot=liveErrorSnapshot(opts.wardId);
  renderLiveCallBar();
  try{
    if(!(await ensureMicPermission()))
      throw new Error("إذن الميكروفون مرفوض. اسمح لرُتِّل بالميكروفون من إعدادات أندرويد ثم حاول مرة أخرى");
    liveCall.localStream=await navigator.mediaDevices.getUserMedia({
      audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:false});
  }catch(e){
    var msg=(e&&e.name)?micErrorMessage(e):netErr(e);
    cleanupLiveCall(); renderLiveCallBar();
    throw new Error(msg);
  }
  if(!liveCall)return; /* أُنهيت أثناء فتح الميكروفون */
  liveCall.phase="joining"; renderLiveCallBar();
  try{
    createLivePeer();
    await connectLiveSignal();
  }catch(e){
    cleanupLiveCall(); renderLiveCallBar();
    throw e;
  }
  if(!liveCall)return;
  liveCall.phase="waiting"; renderLiveCallBar();
  /* hello متكرر حتى يتصل الصوت: يلتقط الطرف الذي ينضم لاحقًا دون حضور/presence */
  var sayHello=function(){
    if(liveCall&&liveCall.phase!=="connected"&&liveCall.phase!=="ended")
      liveSendSignal({kind:"hello",from:liveCall.role});
  };
  sayHello();
  liveCall.helloTimer=setInterval(sayHello,3000);
  liveCall.clockTimer=setInterval(function(){
    var el=document.getElementById("liveCallTimer");
    if(el)el.textContent=fmtDuration(liveCallElapsed());
  },1000);
  if(liveCall.role==="student")armLiveWaitTimeout();
}
function liveWardLabel(w){
  var p=planOf(w);
  return (PLAN_NAMES[p.type]||"ورد")+" "+ar(w.seq)+" · الصفحات "+ar(w.page_from)+"–"+ar(w.page_to);
}
function liveSchemaHint(e){
  var m=(e&&e.message)||"";
  if(/start_live_session|join_live_session|live_sessions|schema cache|Could not find/i.test(m))
    return "الجلسة المباشرة تحتاج تنفيذ قسم live_sessions في مخطط قاعدة البيانات أولًا";
  return netErr(e);
}
/* الطالب يبدأ: إنشاء جلسة + إشعار المعلم + فتح شاشة التسميع المباشر */
window.startLiveSession=async function(wardId){
  if(liveCall&&liveCall.wardId===wardId){ renderReal("livecall"); return; }
  if(liveCall){ toast("توجد جلسة مباشرة جارية أصلًا، أنهِها أولًا"); return; }
  var w=wardById(wardId); if(!w)return;
  var row=liveSessionForWard(wardId); /* عودة لجلسة مفتوحة: تُستعاد الآيات المُظهَرة */
  var returning=!!(row&&row.room_token);
  if(!returning){
    loading(true);
    try{
      var rows=await rpc("start_live_session",{p_ward_id:wardId});
      row=Array.isArray(rows)?rows[0]:rows;
      if(!row||!row.room_token)throw new Error("تعذر إنشاء الجلسة المباشرة");
    }catch(e){ loading(false); toast(liveSchemaHint(e)); return; }
    loading(false);
  }
  cache.liveSessions=(cache.liveSessions||[]).filter(function(s){return s.id!==row.id;});
  cache.liveSessions.push(row);
  livePagesState={wardId:wardId,pages:[],loading:true,error:"",
    revealedAyahs:normalizeRevealedAyahs(row.revealed_ayahs),freshErrorIds:{}};
  renderReal("livecall");
  loadLivePages(wardId);
  try{
    await startLiveEngine({sessionId:row.id,wardId:wardId,role:"student",
      roomToken:row.room_token,peerName:row.teacher_name||"المعلم",wardLabel:liveWardLabel(w),
      revealedAyahs:row.revealed_ayahs,revealedDbAt:row.revealed_updated_at});
    toast(returning?"عدت إلى الجلسة المباشرة":"بدأت الجلسة المباشرة، وصل إشعار إلى معلمك");
  }catch(e){
    toast(netErr(e));
    if(!returning)rpc("end_live_session",{p_session_id:row.id}).catch(function(){});
    renderReal("home");
  }
};
/* المعلم/المدير ينضم: يبقى في جلسة التسميع ويضغط الكلمات أثناء المكالمة */
window.joinLiveSession=async function(wardId){
  if(liveCall){
    if(liveCall.wardId===wardId){ openSession(wardId); return; }
    toast("توجد جلسة مباشرة جارية أصلًا، أنهِها أولًا"); return;
  }
  var w=wardById(wardId); if(!w)return;
  loading(true);
  var row;
  try{
    var rows=await rpc("join_live_session",{p_ward_id:wardId});
    row=Array.isArray(rows)?rows[0]:rows;
    if(!row||!row.room_token)throw new Error("لا توجد جلسة مباشرة منتظرة لهذا الورد");
  }catch(e){ loading(false); toast(liveSchemaHint(e)); return; }
  loading(false);
  cache.liveSessions=(cache.liveSessions||[]).filter(function(s){return s.id!==row.id;});
  cache.liveSessions.push(row);
  await openSession(wardId);
  try{
    await startLiveEngine({sessionId:row.id,wardId:wardId,role:"teacher",
      roomToken:row.room_token,peerName:row.student_name||studentName(w.student_id),
      wardLabel:liveWardLabel(w),
      revealedAyahs:row.revealed_ayahs,revealedDbAt:row.revealed_updated_at});
    if(window.__rattelPage==="session")renderReal("session",true);
    toast("انضممت إلى الجلسة المباشرة، سمّع الطالب واستمع إليه");
  }catch(e){
    toast(netErr(e));
  }
};
async function loadLivePages(wardId){
  var w=wardById(wardId); if(!w)return;
  var range=wardPageRange(w);
  if(!range){ livePagesState={wardId:wardId,pages:[],loading:false,
    error:"نطاق صفحات هذا الورد غير صالح",
    revealedAyahs:livePagesState.revealedAyahs||[],freshErrorIds:{}};
    if(window.__rattelPage==="livecall")renderReal("livecall",true); return; }
  var wanted=[]; for(var p=range.from;p<=range.to;p++)wanted.push(p);
  var results=await Promise.all(wanted.map(async function(pg){
    try{ return await loadPageData(pg); }catch(e){ return null; }
  }));
  if(livePagesState.wardId!==wardId)return;
  livePagesState.pages=results.filter(Boolean);
  livePagesState.loading=false;
  livePagesState.error=livePagesState.pages.length?"":"تعذر فتح صفحات الورد من داخل التطبيق";
  if(window.__rattelPage==="livecall")renderReal("livecall",true);
}
/* شاشة الطالب أثناء التسميع المباشر: صفحات ورده أمامه والمكالمة أعلى الشاشة */
function liveCallPage(){
  var w=liveCall?wardById(liveCall.wardId):wardById(livePagesState.wardId);
  if(!w)return header("جلسة مباشرة","")+emptyBox("لا جلسة مباشرة جارية الآن.",
    '<button class="btn" onclick="realGo(\'home\')">عودة للرئيسية</button>');
  var revealed=currentLiveRevealed(w.id);
  var order=wardAyahOrder(livePagesState.pages||[]);
  var pages=(livePagesState.pages||[]).map(function(pg){
    return renderMushafData(pg,{errors:wardErrors(w.id),blank:true,
      revealedAyahs:revealed,errorBadges:true,
      freshErrorIds:livePagesState.freshErrorIds||{}});
  }).join("");
  return header("جلسة تسميع مباشرة",liveWardLabel(w))+
    focusToggleHtml()+
    '<div style="height:64px"></div>'+
    '<div class="card"><h3 style="color:var(--petrol)">سمّع وردك الآن</h3>'+
    '<p style="line-height:1.9;margin:8px 0">معلمك يسمعك مباشرة وأنت تسمعه. المصحف أمامك فارغ، '+
    'وكل آية تخلّصها تظهر لك على طول، وأي خطأ يعلّم عليه معلمك يظهر أمامك فورًا بنوعه. '+
    'أُظهرت '+ar(revealed.length)+' من '+ar(order.length)+' آية.</p></div>'+
    (livePagesState.loading?emptyBox("جارٍ فتح صفحات الورد من داخل التطبيق…")
      :livePagesState.error?emptyBox(livePagesState.error):pages);
}
/* زر انضمام/حالة داخل جلسة تسميع المعلم */
function sessionLiveHtml(w){
  if(liveCall&&liveCall.wardId===w.id)
    return '<div style="height:64px"></div>';
  var s=liveSessionForWard(w.id);
  if(s&&s.status==="waiting"&&profile&&profile.role!=="student")
    return '<div class="card" style="border:1.5px solid #e0a11c"><h3 style="color:var(--petrol)">الطالب في جلسة مباشرة الآن</h3>'+
      '<p style="line-height:1.9;margin:8px 0">ينتظرك لتسمع تسميعه لحظيًا، وستبقى صفحات الورد أمامك لتضغط الكلمات الخطأ أثناء المكالمة.</p>'+
      '<button class="btn" onclick="joinLiveSession(\''+w.id+'\')">انضم للجلسة المباشرة</button></div>';
  return "";
}
/* إنهاء عند إغلاق التطبيق/الصفحة حتى لا تبقى جلسة معلقة */
window.addEventListener("pagehide",function(){
  if(liveCall)liveSendSignal({kind:"bye",from:liveCall.role});
});
/* خطاف تشخيص/اختبار: تشغيل المحرك مباشرة دون قاعدة البيانات */
window.__rattelLiveTest={start:startLiveEngine,end:function(){endLiveCall(true);},
  reveal:function(list){return publishLiveReveal(list);},
  applyReveal:function(list){return applyLiveReveal(list);},
  revealNext:function(){window.revealNextLiveAyah();},
  autoFeed:function(level,now){return autoRevealTick(level,now);},
  grade:function(wardId,pages,errors){return computeWardGrade(wardId,pages,errors);},
  showResult:function(data){showStudentResult(data);},
  dock:function(){renderTeacherDock();return !!document.getElementById("teacherDock");},
  sendError:function(err){return broadcastLiveError(err);},
  renderBlank:function(data,revealed,errors,fresh){
    return renderMushafData(data,{blank:true,revealedAyahs:revealed||[],
      errors:errors||[],errorBadges:true,freshErrorIds:fresh||{}});},
  setWardPages:function(wardId,pages,errors){
    cache.wards=[{id:wardId,student_id:"student-test",plan_id:"plan-test",seq:1,
      page_from:pages[0].page,page_to:pages[pages.length-1].page,status:"requested"}];
    cache.plans=[{id:"plan-test",type:"new_memorization"}];
    cache.errors=errors||[]; sessionState.wardId=wardId; sessionState.pages=pages;
    livePagesState={wardId:wardId,pages:pages,loading:false,error:"",
      revealedAyahs:currentLiveRevealed(wardId),freshErrorIds:{}};
  },
  state:function(){return liveCall?{phase:liveCall.phase,role:liveCall.role,
    connected:!!liveCall.connectedAt,
    revealedAyahs:normalizeRevealedAyahs(liveCall.revealedAyahs),
    errors:(cache.errors||[]).slice(),
    freshErrorIds:Object.assign({},livePagesState.freshErrorIds||{}),
    ice:liveCall.pc?liveCall.pc.iceConnectionState:null,
    conn:liveCall.pc?liveCall.pc.connectionState:null,
    localCands:liveCall.pc&&liveCall.pc.localDescription?
      (liveCall.pc.localDescription.sdp.match(/a=candidate:[^\r\n]+/g)||[]):[],
    remoteCands:liveCall.pc&&liveCall.pc.remoteDescription?
      (liveCall.pc.remoteDescription.sdp.match(/a=candidate:[^\r\n]+/g)||[]):[]}:null;}};



/* خطاف تشخيص/اختبار UX دون قاعدة بيانات */
window.__rattelUxTest={
  teacher:function(wardId,pages){
    profile={id:"teacher-test",name:"معلم",role:"teacher"}; realMode=true;
    cache.wards=[{id:wardId,student_id:"student-test",plan_id:"plan-test",seq:1,
      page_from:pages[0].page,page_to:pages[pages.length-1].page,status:"requested"}];
    cache.plans=[{id:"plan-test",type:"new_memorization"}];
    cache.errors=[]; cache.liveSessions=[]; cache.students=[{id:"student-test",name:"طالب"}];
    sessionState={wardId:wardId,pages:pages,cat:"forgetting",audioUrl:"",audioError:"",
      loading:false,error:"",failedPages:[],token:1,sel:null,note:"",result:null,myErrorIds:[],undoArm:0,undoing:false};
    liveCall={wardId:wardId,role:"teacher",revealedAyahs:[],phase:"connected",
      peerName:"طالب",wardLabel:"الحفظ الجديد ١",muted:false,connectedAt:Date.now(),
      ws:null,pc:null,localStream:null};
    document.getElementById("splash").style.display="none";
    document.getElementById("realUI").style.display="flex";
    renderReal("session",false,true); renderLiveCallBar();
  },
  student:function(wardId,pages){
    profile={id:"student-test",name:"طالب",role:"student"}; realMode=true;
    cache.wards=[{id:wardId,student_id:"student-test",plan_id:"plan-test",seq:1,
      page_from:pages[0].page,page_to:pages[pages.length-1].page,status:"requested"},
      {id:wardId+"-next",student_id:"student-test",plan_id:"plan-test",seq:2,
      page_from:pages[pages.length-1].page,page_to:pages[pages.length-1].page,status:"ready"}];
    cache.plans=[{id:"plan-test",type:"new_memorization"}];
    cache.errors=[]; cache.liveSessions=[];
    livePagesState={wardId:wardId,pages:pages,loading:false,error:"",revealedAyahs:[],freshErrorIds:{}};
    liveCall={wardId:wardId,role:"student",revealedAyahs:[],phase:"connected",
      peerName:"معلم",wardLabel:"الحفظ الجديد ١",muted:false,connectedAt:Date.now(),
      ws:null,pc:null,localStream:null};
    document.getElementById("splash").style.display="none";
    document.getElementById("realUI").style.display="flex";
    renderReal("livecall",false,true); renderLiveCallBar();
  },
  studentHome:function(data){
    profile={id:data.profileId||"student-test",name:data.name||"طالب",role:"student",
      self_mode:!!data.selfMode}; realMode=true;
    cache={plans:data.plans||[],wards:data.wards||[],students:data.students||[],
      notifications:data.notifications||[],adhkar:null,profiles:[],
      errors:data.errors||[],rewards:[],liveSessions:data.liveSessions||[]};
    liveCall=null;
    document.getElementById("splash").style.display="none";
    document.getElementById("realUI").style.display="flex";
    renderReal("home",false,true);
  },
  teacherDash:function(data){
    profile={id:"teacher-test",name:"معلم",role:"teacher"}; realMode=true;
    cache={plans:data.plans||[],wards:data.wards||[],students:data.students||[],
      notifications:[],adhkar:null,profiles:[],errors:data.errors||[],
      rewards:[],liveSessions:data.liveSessions||[]};
    liveCall=null;
    document.getElementById("splash").style.display="none";
    document.getElementById("realUI").style.display="flex";
    renderReal("dash",false,true);
  },
  studentReport:function(data){
    profile={id:"teacher-test",name:"معلم",role:"teacher"}; realMode=true;
    cache.students=[data.profile]; cache.plans=data.plans||[];
    cache.wards=data.wards||[]; cache.errors=data.errors||[];
    cache.notifications=cache.notifications||[]; cache.liveSessions=[];
    studentDetail={id:data.profile.id,data:data};
    liveCall=null;
    document.getElementById("splash").style.display="none";
    document.getElementById("realUI").style.display="flex";
    renderReal("studentreport",false,true);
  },
  captureSignals:function(){
    if(liveCall)liveCall.ws={readyState:1,sent:[],
      send:function(m){this.sent.push(JSON.parse(m));}};
  },
  signals:function(){
    return (liveCall&&liveCall.ws&&liveCall.ws.sent||[]).map(function(m){
      return m.payload&&m.payload.payload;});
  },
  applyDeleted:function(data){applyLiveErrorDeleted(data);},
  applyError:function(err){applyLiveError(err);},
  queue:function(){return decisionQueue().map(function(it){
    return {studentId:it.studentId,at:it.at,live:!!it.live,requested:it.requested};});},
  decide:function(data){showStudentResult(data);},
  dock:function(){renderTeacherDock();return !!document.getElementById("teacherDock");},
  syncCheck:function(){syncLiveSharedFromCache();},
  setWardStatus:function(id,status){var w=wardById(id); if(w)w.status=status;},
  state:function(){return {page:window.__rattelPage,
    revealed:liveCall?normalizeRevealedAyahs(liveCall.revealedAyahs):null,
    sel:sessionState.sel,myErrorIds:(sessionState.myErrorIds||[]).slice(),
    result:resultState||sessionState.result||null,
    errors:(cache.errors||[]).slice()}; }
};

/* ===== مراجعة ذاتية: الطالب يسمّع لنفسه بعيدًا عن المعلم =====
   نفس نظام الجلسة المباشرة: مصحف فارغ، والآية تظهر بعد ما يخلّصها،
   ومايك يسجّل صوته محليًا في الجلسة فقط (لا يُرفع ولا يصل المعلم)،
   وتعليم ذاتي للكلمات الصعبة يُحفظ على جهازه لكل ورد فقط. */
var selfState=null,selfRecorder=null,selfChunks=[];
function selfHardKey(wardId){
  return "rattel_self_hard_"+((profile&&profile.id)||"me")+"_"+wardId;
}
function loadSelfHard(wardId){
  try{
    var list=JSON.parse(localStorage.getItem(selfHardKey(wardId))||"[]");
    return Array.isArray(list)?list.filter(function(h){
      return h&&h.verse_key&&h.position&&h.page; }):[];
  }catch(e){ return []; }
}
function saveSelfHard(){
  if(!selfState)return;
  try{ localStorage.setItem(selfHardKey(selfState.wardId),
    JSON.stringify(selfState.hard)); }catch(e){}
}
function selfMarksSet(){
  var set={};
  (selfState?selfState.hard:[]).forEach(function(h){
    set[h.page+"|"+h.verse_key+"|"+h.position]=1; });
  return set;
}
function selfElapsed(){
  if(!selfState)return 0;
  if(selfState.finished)return selfState.elapsed||0;
  return selfState.startedAt?(Date.now()-selfState.startedAt)/1000:0;
}
function renderSelf(){
  var audio=document.getElementById("selfAudio");
  var at=audio?audio.currentTime:0, wasPlaying=audio&&!audio.paused&&!audio.ended;
  renderReal("selfreview",true);
  var fresh=document.getElementById("selfAudio");
  if(fresh&&at>0){ try{ fresh.currentTime=at; }catch(e){}
    if(wasPlaying)fresh.play().catch(function(){}); }
  if(selfState&&selfState.rec.phase==="recording")startSelfRecVisuals();
}
window.openSelfReview=function(wardId){
  var w=wardById(wardId); if(!w)return;
  if(liveCall){ toast("أنهِ الجلسة المباشرة أولًا ثم ابدأ مراجعتك الذاتية"); return; }
  if(["starting","recording","paused","uploading"].indexOf(recState.phase)>=0){
    toast("أنهِ تسجيل التسميع الحالي أولًا"); return; }
  cleanupSelfReview();
  selfState={wardId:wardId,pages:[],loading:true,error:"",revealed:[],
    hard:loadSelfHard(wardId),startedAt:Date.now(),finished:false,elapsed:0,
    rec:{phase:"idle",blob:null,url:"",duration:0,elapsed:0,startedAt:0,
      stream:null,audioCtx:null,analyser:null,raf:0,timer:0,error:"",
      cancelling:false,stopResolve:null}};
  buzz(12);
  renderReal("selfreview");
  loadSelfPages(wardId);
};
async function loadSelfPages(wardId){
  var w=wardById(wardId); if(!w)return;
  var range=wardPageRange(w);
  if(!range){
    if(selfState&&selfState.wardId===wardId){
      selfState.loading=false;
      selfState.error="نطاق صفحات هذا الورد غير صالح، راجع معلمك.";
      if(window.__rattelPage==="selfreview")renderSelf();
    }
    return;
  }
  var wanted=[]; for(var p=range.from;p<=range.to;p++)wanted.push(p);
  var results=await Promise.all(wanted.map(async function(pg){
    try{ return await loadPageData(pg); }catch(e){ return null; }
  }));
  if(!selfState||selfState.wardId!==wardId)return;
  selfState.pages=results.filter(Boolean);
  selfState.loading=false;
  selfState.error=selfState.pages.length?"":"تعذر فتح صفحات الورد من داخل التطبيق";
  if(window.__rattelPage==="selfreview")renderSelf();
}
function selfOrder(){ return wardAyahOrder(selfState?selfState.pages:[]); }
function scrollToSelfVerse(vk){
  if(!vk)return;
  requestAnimationFrame(function(){
    var el=document.querySelector('#realPage .mword[data-vk="'+vk+'"]');
    if(el&&el.scrollIntoView)el.scrollIntoView({behavior:"smooth",block:"center"});
  });
}
window.selfRevealNext=function(){
  if(!selfState)return;
  var next=selfOrder().filter(function(vk){
    return selfState.revealed.indexOf(vk)<0; })[0];
  if(!next){ toast("كل آيات الورد ظاهرة الآن"); return; }
  buzz(12); selfState.revealed=selfState.revealed.concat([next]);
  markJustRevealed([next]);
  renderSelf(); scrollToSelfVerse(next);
};
window.selfHideLast=function(){
  if(!selfState||!selfState.revealed.length)return;
  var order=selfOrder(),last=null;
  order.forEach(function(vk){
    if(selfState.revealed.indexOf(vk)>=0)last=vk; });
  if(last){ buzz(10);
    selfState.revealed=selfState.revealed.filter(function(vk){return vk!==last;});
    renderSelf(); }
};
window.selfRevealAll=function(){
  if(!selfState)return;
  buzz(12); markJustRevealed(selfOrder().filter(function(vk){
    return selfState.revealed.indexOf(vk)<0; }));
  selfState.revealed=selfOrder(); renderSelf();
};
window.selfHideAll=function(){
  if(!selfState)return;
  buzz(10); selfState.revealed=[]; renderSelf();
};
window.selfAyahEndTap=function(el){
  if(!selfState)return;
  var vk=el.getAttribute("data-vk"); if(!vk)return;
  buzz(12);
  if(selfState.revealed.indexOf(vk)>=0){
    selfState.revealed=selfState.revealed.filter(function(x){return x!==vk;});
    renderSelf();
  }else{
    selfState.revealed=selfState.revealed.concat([vk]);
    markJustRevealed([vk]);
    renderSelf(); scrollToSelfVerse(vk);
  }
};
window.selfWordTap=function(el){
  if(!selfState)return;
  var vk=el.getAttribute("data-vk"),pos=+el.getAttribute("data-pos"),
      page=+el.getAttribute("data-page");
  if(!vk||!pos||!page)return;
  if(selfState.revealed.indexOf(vk)<0)return; /* التعليم على المُظهَرة فقط */
  if(isSelfMode()){
    var sel=selfState.errSel;
    if(sel&&sel.verse_key===vk&&sel.page===page&&sel.from===pos&&sel.to===pos){
      selfState.errSel=null;
    }else if(!sel||sel.verse_key!==vk||sel.page!==page){
      selfState.errSel={verse_key:vk,page:page,from:pos,to:pos,texts:[el.textContent]};
    }else{
      sel.from=Math.min(sel.from,pos);sel.to=Math.max(sel.to,pos);
      var texts=[];
      (selfState.pages||[]).forEach(function(pg){(pg.lines||[]).forEach(function(line){
        (line.words||[]).forEach(function(wd){
          if(wd.type==="word"&&wd.verse_key===vk&&wd.position>=sel.from&&wd.position<=sel.to)texts.push(wd.text);
        });});});
      sel.texts=texts.length?texts:[el.textContent];
    }
    buzz(10); refreshSelfSelMarks(); renderTeacherDock();
    return;
  }
  var idx=-1;
  selfState.hard.forEach(function(h,i){
    if(h.page===page&&h.verse_key===vk&&h.position===pos)idx=i; });
  buzz(10);
  if(idx>=0){ selfState.hard.splice(idx,1); toast("أُلغي تعليم الكلمة"); }
  else{
    selfState.hard.push({page:page,verse_key:vk,position:pos,
      text:el.textContent||""});
    toast("عُلّمت: صعبة عليّ");
  }
  saveSelfHard(); renderSelf();
};
window.selfRemoveHard=function(page,vk,pos){
  if(!selfState)return;
  selfState.hard=selfState.hard.filter(function(h){
    return !(h.page===page&&h.verse_key===vk&&h.position===pos); });
  saveSelfHard(); renderSelf();
};
function selfHardListHtml(){
  var hard=(selfState.hard||[]).slice();
  var order=selfOrder();
  hard.sort(function(a,b){
    return a.page-b.page||order.indexOf(a.verse_key)-order.indexOf(b.verse_key)||
      a.position-b.position; });
  var body=hard.length?hard.map(function(h){
    return '<div class="student"><span class="pinfo"><b>'+esc(h.text||"كلمة")+
      '</b><small>'+esc(ayahLabel(h.verse_key))+' · صفحة '+ar(h.page)+
      '</small></span><button class="pill" onclick="selfRemoveHard('+h.page+
      ',\''+h.verse_key+'\','+h.position+')">إلغاء التعليم</button></div>';
  }).join(""):emptyBox("لا كلمات صعبة معلّمة بعد. بعد إظهار آية، اضغط أي كلمة صعبت عليك لتعليمها.");
  return '<div class="sec"><h2>كلماتي الصعبة</h2><span>'+ar(hard.length)+'</span></div>'+
    '<p class="reader-note">تعليمك الذاتي محفوظ على جهازك لهذا الورد فقط، '+
    'ولا يصل إلى المعلم ولا يؤثر في أخطائه أو اعتماد الإتقان.</p>'+
    '<div style="display:flex;flex-direction:column;gap:9px;margin-top:9px">'+body+'</div>';
}
/* --- مايك المراجعة الذاتية: محلي في الجلسة فقط --- */
function selfRecElapsedNow(){
  var r=selfState.rec,base=r.elapsed||0;
  if(r.phase==="recording"&&r.startedAt)
    base+=(Date.now()-r.startedAt)/1000;
  return base;
}
function stopSelfRecVisuals(){
  if(!selfState)return;
  var r=selfState.rec;
  if(r.raf)cancelAnimationFrame(r.raf);
  if(r.timer)clearInterval(r.timer);
  r.raf=0; r.timer=0;
}
function cleanupSelfRecStream(){
  if(!selfState)return;
  stopSelfRecVisuals();
  var r=selfState.rec;
  if(r.stream)r.stream.getTracks().forEach(function(t){t.stop();});
  r.stream=null; r.analyser=null;
  if(r.audioCtx){ try{r.audioCtx.close();}catch(e){} r.audioCtx=null; }
}
function drawSelfWave(){
  if(!selfState||selfState.rec.phase!=="recording")return;
  var wave=document.getElementById("selfRecWave");
  if(wave){
    var bars=wave.children,levels=[],analyser=selfState.rec.analyser;
    if(analyser){
      var data=new Uint8Array(analyser.frequencyBinCount);
      analyser.getByteFrequencyData(data);
      for(var i=0;i<bars.length;i++){
        var idx=Math.floor(Math.pow(i/bars.length,1.35)*data.length*.72)+2;
        levels.push(data[Math.min(data.length-1,idx)]/255);
      }
    }else{
      var t=Date.now()/180;
      for(var j=0;j<bars.length;j++)levels.push(.25+.55*Math.abs(Math.sin(t+j*.55)));
    }
    for(var k=0;k<bars.length;k++)
      bars[k].style.height=(8+Math.pow(levels[k]||0,1.25)*66).toFixed(1)+"px";
  }
  selfState.rec.raf=requestAnimationFrame(drawSelfWave);
}
function startSelfRecVisuals(){
  if(!selfState)return;
  stopSelfRecVisuals();
  selfState.rec.timer=setInterval(function(){
    var el=document.getElementById("selfRecTimer");
    if(el)el.textContent=fmtDuration(selfRecElapsedNow());
    var clock=document.getElementById("selfElapsed");
    if(clock)clock.textContent=fmtDuration(selfElapsed());
  },250);
  drawSelfWave();
}
window.startSelfRec=async function(){
  if(!selfState)return;
  var r=selfState.rec;
  if(["starting","recording","paused"].indexOf(r.phase)>=0)return;
  if(!navigator.mediaDevices||!window.MediaRecorder){
    r.phase="error";
    r.error="التسجيل الصوتي غير مدعوم على هذا الجهاز، ويمكنك إكمال المراجعة دون مايك.";
    renderSelf(); return;
  }
  if(r.url){ try{URL.revokeObjectURL(r.url);}catch(e){} }
  selfState.rec={phase:"starting",blob:null,url:"",duration:0,elapsed:0,
    startedAt:0,stream:null,audioCtx:null,analyser:null,raf:0,timer:0,
    error:"",cancelling:false,stopResolve:null};
  r=selfState.rec; selfChunks=[];
  renderSelf();
  if(!(await ensureMicPermission())){
    if(!selfState)return;
    r.phase="error";
    r.error="إذن الميكروفون مرفوض. اسمح لرُتِّل بالميكروفون من إعدادات أندرويد ثم حاول مرة أخرى، أو أكمل المراجعة دون مايك.";
    renderSelf(); return;
  }
  try{
    var stream=await navigator.mediaDevices.getUserMedia({audio:true});
    if(!selfState){ stream.getTracks().forEach(function(t){t.stop();}); return; }
    r.stream=stream;
    try{
      var AC=window.AudioContext||window.webkitAudioContext;
      if(AC){
        r.audioCtx=new AC();
        var source=r.audioCtx.createMediaStreamSource(stream);
        r.analyser=r.audioCtx.createAnalyser();
        r.analyser.fftSize=256; r.analyser.smoothingTimeConstant=.72;
        source.connect(r.analyser);
        if(r.audioCtx.state==="suspended")r.audioCtx.resume();
      }
    }catch(e){ r.analyser=null; }
    selfRecorder=new MediaRecorder(stream);
    selfRecorder.ondataavailable=function(e){
      if(e.data&&e.data.size)selfChunks.push(e.data); };
    selfRecorder.onerror=function(){
      cleanupSelfRecStream();
      if(selfState){ r.phase="error";
        r.error="حدث خطأ أثناء التسجيل، ويمكنك إكمال المراجعة دون مايك.";
        if(window.__rattelPage==="selfreview")renderSelf(); }
    };
    selfRecorder.onstop=function(){
      var wasCancel=r.cancelling;
      var blob=new Blob(selfChunks,
        {type:(selfRecorder&&selfRecorder.mimeType)||"audio/webm"});
      cleanupSelfRecStream();
      var resolve=r.stopResolve; r.stopResolve=null;
      if(!selfState){ if(resolve)resolve(); return; }
      if(wasCancel){
        r.phase="idle"; r.blob=null; r.url=""; r.elapsed=0;
      }else{
        r.blob=blob; r.duration=r.elapsed; r.url=URL.createObjectURL(blob);
        r.phase="preview";
      }
      if(window.__rattelPage==="selfreview")renderSelf();
      if(resolve)resolve();
    };
    selfRecorder.start(250);
    r.phase="recording"; r.startedAt=Date.now(); r.elapsed=0;
    buzz(25); renderSelf(); startSelfRecVisuals();
  }catch(e){
    cleanupSelfRecStream();
    if(selfState){ r.phase="error";
      r.error=micErrorMessage(e)+" ويمكنك إكمال المراجعة دون مايك.";
      renderSelf(); }
  }
};
window.pauseSelfRec=function(){
  if(!selfState||!selfRecorder||selfState.rec.phase!=="recording")return;
  if(!selfRecorder.pause){
    toast("الإيقاف المؤقت غير مدعوم على هذا الجهاز؛ أنهِ التسجيل أو احذفه");
    return; }
  var r=selfState.rec;
  r.elapsed=selfRecElapsedNow(); r.startedAt=0;
  selfRecorder.pause(); r.phase="paused";
  stopSelfRecVisuals(); buzz(15); renderSelf();
};
window.resumeSelfRec=function(){
  if(!selfState||!selfRecorder||selfState.rec.phase!=="paused")return;
  selfRecorder.resume();
  selfState.rec.phase="recording"; selfState.rec.startedAt=Date.now();
  buzz(15); renderSelf(); startSelfRecVisuals();
};
function stopSelfRec(cancel){
  return new Promise(function(resolve){
    if(!selfState||!selfRecorder||
       ["recording","paused"].indexOf(selfState.rec.phase)<0){
      resolve(); return; }
    var r=selfState.rec;
    r.elapsed=selfRecElapsedNow(); r.startedAt=0; r.cancelling=!!cancel;
    r.stopResolve=resolve; stopSelfRecVisuals();
    try{ selfRecorder.stop(); }
    catch(e){ cleanupSelfRecStream(); r.phase="idle"; r.stopResolve=null;
      resolve(); }
  });
}
window.finishSelfRec=function(){ buzz(20); stopSelfRec(false); };
window.deleteSelfRec=async function(){
  if(!selfState)return;
  await stopSelfRec(true);
  if(!selfState)return;
  var r=selfState.rec;
  if(r.url){ try{URL.revokeObjectURL(r.url);}catch(e){} }
  r.phase="idle"; r.blob=null; r.url=""; r.duration=0; r.elapsed=0; r.error="";
  toast("حُذف تسجيل المراجعة من جهازك");
  renderSelf();
};
window.rerecordSelfRec=async function(){
  await window.deleteSelfRec();
  if(selfState)window.startSelfRec();
};
function selfRecCardHtml(){
  var r=selfState.rec,body="";
  if(r.phase==="starting"){
    body='<div class="rec-main"><button class="mic-btn starting" disabled '+
      'aria-label="جارٍ فتح الميكروفون">'+micIcon()+'</button>'+
      '<p class="rec-hint"><b>جارٍ فتح الميكروفون…</b><br>اسمح بالإذن إن ظهر لك.</p></div>';
  }else if(r.phase==="recording"||r.phase==="paused"){
    body='<div class="rec-live'+(r.phase==="paused"?" paused":"")+'">'+
      '<div class="rec-live-top"><div class="rec-live-label"><span class="rec-dot"></span>'+
      (r.phase==="paused"?"التسجيل متوقف مؤقتًا":"جارٍ التسجيل الآن")+'</div>'+
      '<div class="rec-timer" id="selfRecTimer">'+fmtDuration(selfRecElapsedNow())+'</div></div>'+
      '<div class="rec-wave" id="selfRecWave" aria-hidden="true">'+recWaveBars()+'</div>'+
      '<p style="margin:4px 0 0;color:#d7e8e6;line-height:1.8;position:relative;z-index:1">'+
      "سمّع لنفسك الآن، وكل آية تخلّصها اضغط «خلّصت الآية — أظهرها».</p>"+
      '<div class="rec-actions">'+
      (r.phase==="paused"
        ?'<button class="btn ghost" onclick="resumeSelfRec()">استئناف التسجيل</button>'
        :'<button class="btn ghost" onclick="pauseSelfRec()">إيقاف مؤقت</button>')+
      '<button class="btn" onclick="finishSelfRec()">إنهاء وسماع نفسي</button></div>'+
      '<button class="rec-cancel" onclick="deleteSelfRec()">حذف هذا التسجيل</button></div>';
  }else if(r.phase==="preview"&&r.url){
    body='<div class="rec-preview"><b>اسمع نفسك</b>'+
      '<small>المدة '+fmtDuration(r.duration)+
      ' · هذا التسجيل على جهازك في هذه الجلسة فقط.</small>'+
      '<audio id="selfAudio" controls preload="metadata" src="'+esc(r.url)+'"></audio>'+
      '<div class="rec-send-actions">'+
      '<button class="btn ghost" onclick="rerecordSelfRec()">إعادة التسجيل</button>'+
      '<button class="btn ghost" style="color:#b3261e;border-color:rgba(179,38,30,.4)" '+
      'onclick="deleteSelfRec()">حذف التسجيل</button></div></div>';
  }else{
    body=(r.error?'<div class="rec-error">'+esc(r.error)+'</div>':"")+
      '<div class="rec-main"><button class="mic-btn" onclick="startSelfRec()" '+
      'aria-label="بدء تسجيل المراجعة الذاتية">'+micIcon()+'</button>'+
      '<p class="rec-hint"><b>اضغط الميكروفون وسمّع لنفسك</b><br>'+
      'سيظهر مؤقّت وموجة صوت حية، وبعد الإنهاء تسمع نفسك.</p></div>';
  }
  return '<div class="card rec-card'+(["starting","recording","paused"].indexOf(r.phase)>=0?" focus-keep":"")+
    '"><div class="rec-head">'+cardIcon("mic","gold")+
    '<span class="pinfo"><h3>مايك المراجعة</h3><p>تسجيلك محلي في هذه الجلسة فقط: '+
    'لا يُرفع ولا يصل إلى المعلم.</p></span></div>'+body+'</div>';
}
window.finishSelfReview=async function(){
  if(!selfState)return;
  if(["recording","paused"].indexOf(selfState.rec.phase)>=0)
    await stopSelfRec(false);
  if(!selfState)return;
  selfState.elapsed=selfElapsed(); selfState.finished=true; logActivity("self");
  buzz([30,40,30]); renderSelf();
  window.scrollTo({top:0,behavior:"smooth"});
};
window.restartSelfReview=function(){
  if(!selfState)return;
  selfState.revealed=[]; selfState.finished=false;
  selfState.startedAt=Date.now(); selfState.elapsed=0;
  buzz(12); renderSelf(); window.scrollTo({top:0,behavior:"smooth"});
};
function refreshSelfSelMarks(){
  var sel=selfState?selfState.errSel:null;
  document.querySelectorAll("#realPage .mword").forEach(function(el){
    var on=!!(sel&&el.getAttribute("data-vk")===sel.verse_key&&
      +el.getAttribute("data-page")===sel.page&&
      +el.getAttribute("data-pos")>=sel.from&&+el.getAttribute("data-pos")<=sel.to);
    el.classList.toggle("msel",on);
  });
}
window.clearSelfErrSel=function(){
  if(selfState)selfState.errSel=null;
  refreshSelfSelMarks(); renderTeacherDock();
};
window.saveSelfError=async function(cat){
  var w=selfState?wardById(selfState.wardId):null, sel=selfState?selfState.errSel:null;
  if(!w||!sel||selfState.savingError)return;
  var parts=sel.verse_key.split(":");
  selfState.savingError=true; renderTeacherDock();
  try{
    var saved=await rpc("record_rafiqi_error",{p_ward_id:w.id,p_page:sel.page,
      p_surah:+parts[0],p_ayah:+parts[1],p_word_text:sel.texts.join(" "),
      p_category:cat,p_verse_key:sel.verse_key,
      p_word_position_from:sel.from,p_word_position_to:sel.to});
    if(saved&&saved.id)cache.errors.push(saved);
    selfState.errSel=null;
    buzz(18);
    toast("سُجّل خطأ "+ERR_CATS[cat]+" في وردك");
    renderSelf();
  }catch(e){
    toast(selfSchemaMissing(e)?SELF_SCHEMA_MSG:netErr(e));
  }
  selfState.savingError=false; renderTeacherDock();
};
window.selfDecide=async function(approve){
  var w=selfState?wardById(selfState.wardId):null;
  if(!w||selfState.deciding)return;
  var open=wardErrors(w.id).filter(function(e){return e.status==="open"||e.status==="corrected";});
  if(approve&&open.length){
    toast("عندك "+ar(open.length)+" خطأ مفتوحًا يحجب الاعتماد: راجعها من «مراجعة أخطائي» ثم اعتمد، أو اطلب إعادة لنفسك");
    return;
  }
  selfState.deciding=true; loading(true);
  try{
    if(w.status==="ready"||w.status==="needs_repeat")
      await rpc("request_ward",{p_ward_id:w.id});
    await rpc(approve?"approve_ward":"repeat_ward",{p_ward_id:w.id});
    logActivity("request");
    var grade=computeWardGrade(w.id,selfState.pages,wardErrors(w.id));
    resultState={wardId:w.id,approve:!!approve,grade:grade,selfMode:true,
      errors:wardErrors(w.id),nextWard:null};
    buzz(approve?[60,60,120]:[90,50,90]);
    cleanupSelfReview();
    await loadRealData();
    var fresh=wardById(w.id);
    if(fresh)resultState.nextWard=nextReadyWard(fresh);
    renderReal("result",false,true);
  }catch(e){
    toast(selfSchemaMissing(e)||/الاعتماد من معلم|قرار الإعادة من معلم/.test(e.message||"")
      ?SELF_SCHEMA_MSG:netErr(e));
  }
  if(selfState)selfState.deciding=false;
  loading(false);
};
function selfDecisionHtml(w){
  if(!isSelfMode())return "";
  var errs=wardErrors(w.id);
  var open=errs.filter(function(e){return e.status==="open";}).length;
  var list=errs.length?'<div style="display:flex;flex-direction:column;gap:9px;margin-top:11px">'+
    errs.map(function(e){
      return '<div class="student"><span class="pinfo"><b>'+esc(e.word_text||"كلمة")+' · '+
        esc(ERR_CATS[e.category]||e.category)+'</b><small>'+esc(errLocation(e))+' · '+
        (e.status==="open"?"مفتوح":e.status==="corrected"?"راجعتَه":"اعتُمد تصحيحه")+'</small></span></div>';
    }).join("")+'</div>':"";
  return '<div class="card" style="border:1.5px solid #117076"><h3 style="color:var(--petrol)">قرارك في وضع رفيقي</h3>'+
    '<p style="line-height:1.95;margin:8px 0">بعد ظهور الآية اضغط الكلمة التي أخطأت فيها ثم نوع الخطأ من الشريط أسفل الشاشة فيُحفظ خطأً حقيقيًا في وردك. '+
    (open?"عندك "+ar(open)+" خطأ مفتوحًا: راجعها من «مراجعة أخطائي» قبل الاعتماد."
         :"لا أخطاء مفتوحة في هذا الورد.")+'</p>'+list+
    '<button class="btn" onclick="selfDecide(true)">'+lucide("checkCircle")+' اعتماد الورد وفتح التالي</button>'+
    '<button class="btn ghost" onclick="selfDecide(false)">أحتاج إعادة هذا الورد</button></div>'+
    '<div style="height:150px"></div>';
}
function cleanupSelfReview(){
  if(!selfState)return;
  var r=selfState.rec;
  if(selfRecorder&&["recording","paused"].indexOf(r.phase)>=0){
    r.cancelling=true;
    try{ selfRecorder.stop(); }catch(e){}
  }
  cleanupSelfRecStream();
  if(r.url){ try{URL.revokeObjectURL(r.url);}catch(e){} }
  selfRecorder=null; selfChunks=[]; selfState=null;
  var dock=document.getElementById("teacherDock"); if(dock)dock.remove();
}
function selfReviewPage(){
  var w=selfState?wardById(selfState.wardId):null;
  if(!w)return header("مراجعة ذاتية","")+emptyBox("اختر وردًا جاهزًا من الرئيسية لبدء مراجعتك الذاتية.",
    '<button class="btn" onclick="realGo(\'home\')">عودة للرئيسية</button>');
  var order=selfOrder(),revealed=selfState.revealed;
  var next=order.filter(function(vk){return revealed.indexOf(vk)<0;})[0];
  var pct=order.length?Math.round(revealed.length*100/order.length):0;
  var pages=(selfState.pages||[]).map(function(pg){
    return renderMushafData(pg,{errors:isSelfMode()?wardErrors(w.id):[],blank:true,selfReview:true,
      revealedAyahs:revealed,selfMarks:selfMarksSet(),
      onWord:"selfWordTap",onAyahEnd:"selfAyahEndTap"});
  }).join("");
  var summary=selfState.finished
    ?'<div class="petrol-bar"><div class="pb-row"><b>ملخص مراجعتك</b>'+
      '<span class="pb-pct">'+ar(pct)+'٪</span></div>'+
      '<p class="pb-sub">أظهرت '+ar(revealed.length)+
      ' من '+ar(order.length)+' آية · الوقت '+fmtDuration(selfState.elapsed)+
      ' · كلمات صعبة معلّمة: '+ar(selfState.hard.length)+'</p>'+
      '<button class="btn hero-main" onclick="restartSelfReview()">إعادة المراجعة من الأول</button>'+
      '<div class="hero-alt"><button onclick="realGo(\'home\')">عودة للرئيسية</button></div></div>'
    :"";
  return header(isSelfMode()?"تسميعي بنفسي — رفيقي":"مراجعة ذاتية",liveWardLabel(w))+
    focusToggleHtml()+
    '<button class="btn ghost" style="margin-top:0" onclick="realGo(\'home\')">رجوع</button>'+
    summary+
    '<h1 class="page-title">سمّع <span>لنفسك</span></h1>'+
    '<p class="page-sub">المصحف أمامك فارغ. سمّع من حفظك، وكل آية تخلّصها اضغط الزر الكبير أو علامة نهايتها فتظهر لك. '+
    (isSelfMode()
      ?'بعد ظهور الآية اضغط الكلمة التي أخطأت فيها ثم نوع الخطأ من الشريط أسفل الشاشة.'
      :'بعد ظهور الآية اضغط أي كلمة صعبت عليك لتعليمها «صعبة عليّ».')+'</p>'+
    '<div class="self-progress"><b>'+ar(revealed.length)+' من '+ar(order.length)+' آية</b>'+
    '<span>'+(next?'التالية: '+esc(ayahLabel(next)):'كل الآيات ظاهرة')+
    ' · <span id="selfElapsed">'+fmtDuration(selfElapsed())+'</span></span></div>'+
    '<span class="bar self-bar"><i style="width:'+pct+'%"></i></span>'+
    selfRecCardHtml()+
    '<div class="self-reveal focus-keep"><button class="btn self-reveal-btn" '+
    'onclick="selfRevealNext()"'+(next?"":" disabled")+'>خلّصت الآية — أظهرها</button></div>'+
    '<div class="reader-bar focus-keep" style="margin:10px 0">'+
    '<button class="pill" onclick="selfHideLast()"'+(revealed.length?"":" disabled")+'>إخفاء الأخيرة</button>'+
    '<button class="pill" onclick="selfRevealAll()"'+(next?"":" disabled")+'>إظهار الكل</button>'+
    '<button class="pill" onclick="selfHideAll()"'+(revealed.length?"":" disabled")+'>إخفاء الكل</button>'+
    '<button class="pill" onclick="readerFont(2)">تكبير الخط +</button>'+
    '<button class="pill" onclick="readerFont(-2)">تصغير الخط −</button></div>'+
    (selfState.loading?emptyBox("جارٍ فتح صفحات الورد من داخل التطبيق…")
      :selfState.error?emptyBox(selfState.error):pages)+
    (isSelfMode()?"":selfHardListHtml())+
    (selfState.finished?""
      :'<button class="btn petrol" onclick="finishSelfReview()">إنهاء المراجعة وعرض الملخص</button>')+
    selfDecisionHtml(w);
}
/* خطاف تشخيص/اختبار للمراجعة الذاتية دون قاعدة بيانات */
window.__rattelSelfTest={
  setWardPages:function(wardId,pages){
    cache.wards=[{id:wardId,student_id:"student-test",plan_id:"plan-test",seq:1,
      page_from:pages[0].page,page_to:pages[pages.length-1].page,status:"ready"}];
    cache.plans=[{id:"plan-test",type:"new_memorization"}];
    profile=profile||{id:"student-test",name:"طالب",role:"student"};
    window.openSelfReview(wardId);
    selfState.pages=pages; selfState.loading=false; renderSelf();
  },
  state:function(){return selfState?{revealed:selfState.revealed.slice(),
    hard:selfState.hard.slice(),finished:selfState.finished,
    recPhase:selfState.rec.phase,recError:selfState.rec.error,
    order:selfOrder()}:null;}
};

/* ===== وضع التركيز: الصفحة وشريط التحكم وشريط المكالمة فقط =====
   تفضيله محفوظ محليًا ويُطبَّق تلقائيًا في جلسة المعلم والطالب المباشرة
   والمراجعة الذاتية، ويُرفع عن بقية الشاشات دون نسيان التفضيل. */
var FOCUS_KEY="rattel_focus_mode";
function focusPref(){ try{return localStorage.getItem(FOCUS_KEY)==="1";}catch(e){return false;} }
function focusPage(page){ return ["session","livecall","selfreview"].indexOf(page)>=0; }
function applyFocusMode(){
  var on=focusPref()&&focusPage(window.__rattelPage||"");
  document.body.classList.toggle("focus-mode",on);
  var old=document.getElementById("focusExit");
  if(on&&!old){
    var b=document.createElement("button");
    b.id="focusExit"; b.type="button";
    b.innerHTML=lucide("minimize")+"<span>خروج من التركيز</span>";
    b.setAttribute("aria-label","خروج من وضع التركيز");
    b.onclick=function(){ window.toggleFocusMode(); };
    document.body.appendChild(b);
  }else if(!on&&old){ old.remove(); }
}
window.toggleFocusMode=function(){
  var next=!focusPref();
  try{ localStorage.setItem(FOCUS_KEY,next?"1":"0"); }catch(e){}
  buzz(10); applyFocusMode();
  toast(next?"وضع التركيز يعمل: الصفحة وأدوات التحكم فقط":"خرجت من وضع التركيز");
};
function focusToggleHtml(){
  return '<div class="focus-row"><button class="focus-toggle" onclick="toggleFocusMode()">'+
    lucide("maximize")+' وضع التركيز</button>'+
    '<span>يخفي كل شيء إلا الصفحة وأدوات التحكم</span></div>';
}

/* ===== real shell ===== */
var NAV_STUDENT=[["home","الرئيسية"],["plans","خططي"],["mushaf","المصحف"],["adhkar","الأذكار"],["report","تقاريري"],["settings","الإعدادات"]];
var NAV_TEACHER=[["dash","اللوحة"],["students","الطلاب"],["newplan","خطة جديدة"],["mushaf","المصحف"],["rewards","المكافآت"],["settings","الإعدادات"]];
function renderReal(page,keepScroll,forceAnim){
  /* تحديث داخل نفس الشاشة (ضغطة زر/تبويب/تعليم كلمة) لا يعيد مؤثر دخول
     الصفحة ولا يحرّك الشاشة كلها ولا يفقد موضع التمرير؛ مؤثر الدخول عند
     التنقل بين الأقسام فقط (realGo يمرر forceAnim). */
  var samePage=window.__rattelPage===page&&!!document.getElementById("realPage").innerHTML;
  var animate=!!forceAnim||!samePage;
  var savedScroll=(keepScroll||samePage&&!forceAnim)?(window.scrollY||window.pageYOffset||0):0;
  liveFormDirty=false;
  window.__rattelPage=page;
  var isStudent=profile.role==="student";
  var nav=isStudent?NAV_STUDENT:NAV_TEACHER;
  var html;
  if(page==="mushaf")html=mushafPage();
  else if(page==="notifications")html=notificationsPage();
  else if(page==="settings")html=settingsPage();
  else if(page==="about")html=aboutPage();
  else if(page==="rewards")html=rewardsPage();
  else if(page==="session")html=sessionPage();
  else if(page==="result")html=resultPage();
  else if(page==="livecall")html=liveCallPage();
  else if(page==="selfreview")html=selfReviewPage();
  else if(page==="mutashabihat")html=mutashabihatPage();
  else if(page==="errors")html=errorsPage();
  else if(page==="admin")html=adminPage();
  else if(page==="student")html=studentDetailPage();
  else if(page==="studentreport")html=teacherStudentReport();
  else if(page==="plan")html=planDetailPage();
  else if(page==="planedit")html=planEditPage();
  else if(isStudent){
    html=page==="plans"?studentPlans():page==="adhkar"?studentAdhkar():
         page==="report"?studentReport():
         (page==="newplan"&&isSelfMode())?teacherPlanForm():studentHome();
  }else{
    html=page==="students"?(profile.role==="admin"?adminPage():teacherStudents()):
         page==="newplan"?teacherPlanForm():teacherDash();
  }
  document.getElementById("realPage").innerHTML='<div class="wrap'+(animate?"":" no-anim")+'">'+html+'</div>'+
    '<div class="foot">صدقة جارية عن نفسي ووالديّ وزوجتي وأولادي وأخي وأخواتي</div>';
  fillHeroMushaf();
  var navEl=document.getElementById("realNav");
  var navKey=isStudent?"student":"teacher";
  if(navEl.dataset.built!==navKey){
  navEl.dataset.built=navKey;
  navEl.innerHTML='<span class="nav-ind"></span>'+nav.map(function(n){
    var navOn=page===n[0]||((page==="selfreview"||page==="errors")&&n[0]==="home")||((page==="student"||page==="studentreport")&&n[0]==="students")||
      ((page==="plan"||page==="planedit")&&(n[0]==="plans"||(n[0]==="students"&&planDetail.back==="student")));
    return '<button data-nav="'+n[0]+'" class="'+(navOn?"on":"")+'" onclick="realGo(\''+n[0]+'\')">'+navIcon(n[0])+'<span>'+n[1]+'</span></button>';
  }).join("");
  }else{
    navEl.querySelectorAll("button[data-nav]").forEach(function(b){
      var n0=b.getAttribute("data-nav");
      var navOn=page===n0||((page==="selfreview"||page==="errors")&&n0==="home")||(page==="result"&&n0==="home")||((page==="student"||page==="studentreport")&&n0==="students")||
        ((page==="plan"||page==="planedit")&&(n0==="plans"||(n0==="students"&&planDetail.back==="student")));
      b.classList.toggle("on",!!navOn);
    });
  }
  requestAnimationFrame(function(){
    var ind=navEl.querySelector(".nav-ind");
    var activeIdx=0; nav.forEach(function(n,i){ if(n[0]===page||((page==="selfreview"||page==="errors")&&n[0]==="home")||((page==="student"||page==="studentreport")&&n[0]==="students")||((page==="plan"||page==="planedit")&&(n[0]==="plans"||(n[0]==="students"&&planDetail.back==="student")))) activeIdx=i; });
    if(ind){ind.style.width="calc((100% - 12px - "+((nav.length-1)*2)+"px) / "+nav.length+")";
      ind.style.transform="translateX(calc("+((nav.length-1-activeIdx))+" * (100% + 2px)))";}
  });
  justRevealedAyahs=[]; /* حركة الآية مرة واحدة عند إظهارها فقط */
  applyFocusMode();
  if(animate)animateFx(); /* عدّادات/حلقات لا تُعاد مع كل ضغطة داخل الشاشة */
  else document.querySelectorAll(".ringprog").forEach(function(c){c.style.strokeDashoffset=c.getAttribute("data-off");});
  window.scrollTo(0,savedScroll);
  renderTeacherDock();
}
window.realGo=function(page){ if(realMode){ buzz(12); if(window.__rattelPage==="selfreview"&&page!=="selfreview")cleanupSelfReview(); renderReal(page,false,true); liveRefresh(3000); } };

/* ===== boot ===== */
document.addEventListener("DOMContentLoaded",async function(){
  applySettings();
  ensureMushafFont();
  showAuth("login");
  fillHeroMushaf();
  checkForUpdate();
  var bootAt=Date.now();
  function launchDone(){ setTimeout(hideLaunch,Math.max(0,1300-(Date.now()-bootAt))); }
  setTimeout(hideLaunch,7000); /* حدّ أقصى حتى لا يعلق السبلاش */
  if(SB_URL && SB_KEY && await ensureSession()){
    try{ await enterReal(); }catch(e){}
    launchDone();
  }else{
    if(!obSeen())obShow();
    consumeAndroidInviteCode();
    launchDone();
  }
});
})();
