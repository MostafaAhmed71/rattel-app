/* ===== رُتِّل: الربط الحقيقي بـSupabase (fetch فقط) ===== */
(function(){
"use strict";
var CFG = window.RATTEL_CONFIG || {};
var SB_URL = (CFG.supabaseUrl || "").replace(/\/$/, "");
var SB_KEY = CFG.supabaseAnonKey || "";
var SESSION_KEY = "rattel_session_v1";
var session = null, profile = null, realMode = false;
var cache = { plans:[], wards:[], students:[], notifications:[], adhkar:null, profiles:[], errors:[], rewards:[], liveSessions:[] };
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
var APP_VERSION_CODE = 17;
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


/* ===== auth UI ===== */
window.showAuth=function(tab){
  ["login","signup","claim"].forEach(function(t){
    var el=document.getElementById("auth-"+t); if(el) el.style.display=(t===tab)?"flex":"none";
    var b=document.getElementById("authtab-"+t); if(b) b.classList.toggle("on",t===tab);
  });
  authMsg("");
};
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
window.doLogout=async function(){
  if(liveCall)endLiveCall(true);
  cleanupSelfReview();
  loading(true);
  try{ await sbFetch("/auth/v1/logout",{method:"POST",body:{}}); }catch(e){}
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
    try{ if(window.Android&&Android.requestNotificationPermission)Android.requestNotificationPermission(); }catch(e){}
    renderReal(profile.role==="student"?"home":"dash");
    consumeAndroidNotificationDestination();
    checkForUpdate();
  }catch(e){
    authMsg(netErr(e));
  }
  loading(false);
};
async function loadRealData(){
  /* بناء نسخة جديدة ثم استبدالها دفعة واحدة حتى لا تفرغ الشاشة إن فشل جلب أثناء التحديث الحي */
  var next={plans:[],wards:[],students:[],notifications:[],adhkar:null,profiles:[],errors:[],rewards:[],liveSessions:[]};
  next.notifications=await select("notifications","select=*&user_id=eq."+profile.id+"&order=created_at.desc&limit=30")||[];
  try{next.errors=await select("errors","select=*&order=created_at.desc&limit=300")||[];}catch(e){next.errors=cache.errors||[];}
  try{next.rewards=await select("rewards","select=*&order=week_start.desc&limit=100")||[];}catch(e){next.rewards=cache.rewards||[];}
  try{next.liveSessions=await select("live_sessions","select=*&status=in.(waiting,active)&order=created_at.desc&limit=20")||[];}catch(e){next.liveSessions=cache.liveSessions||[];}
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
    next.wards=await select("wards","select=*&order=requested_at.asc.nullslast,due_on.asc&limit=300")||[];
    next.plans=await select("plans","select=*&status=eq.active&order=created_at&limit=300")||[];
  }
  cache=next;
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
    m(cache.plans,["id","status","page_from","page_to","surah_from","surah_to","amount","direction","start_on","days","student_id"]),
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
    if(page==="student"&&typeof studentDetail!=="undefined"&&studentDetail.id){
      var id=studentDetail.id;
      var r=await Promise.all([
        select("profiles","select=*&id=eq."+id),
        select("plans","select=*&student_id=eq."+id+"&order=created_at").catch(function(){return [];}),
        select("wards","select=*&student_id=eq."+id+"&order=due_on.desc,seq.desc&limit=500").catch(function(){return [];}),
        select("errors","select=*&student_id=eq."+id+"&order=created_at.desc&limit=300").catch(function(){return [];}),
        select("rewards","select=*&student_id=eq."+id+"&order=week_start.desc&limit=100").catch(function(){return [];})
      ]);
      if(studentDetail.id===id&&window.__rattelPage==="student")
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
document.addEventListener("visibilitychange",function(){
  if(document.visibilityState==="visible")liveRefresh(8000);
});
window.addEventListener("focus",function(){ consumeAndroidNotificationDestination(); liveRefresh(8000); });
document.addEventListener("input",function(e){
  var rp=document.getElementById("realPage");
  if(rp&&e.target&&rp.contains(e.target)&&/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName))
    liveFormDirty=true;
},true);

/* ===== rendering helpers ===== */
function planOf(ward){ return cache.plans.filter(function(p){return p.id===ward.plan_id;})[0]||{}; }
function studentName(id){
  if(profile&&id===profile.id) return profile.name||"أنا";
  var s=cache.students.filter(function(x){return x.id===id;})[0];
  return s?(s.name||"طالب"):"طالب";
}
function planProgress(plan){
  var ws=cache.wards.filter(function(w){return w.plan_id===plan.id;});
  var done=ws.filter(function(w){return w.status==="approved";}).length;
  return {total:ws.length,done:done,pct:ws.length?Math.round(done*100/ws.length):0,
    current:ws.filter(function(w){return w.status!=="approved";})[0]||null};
}
var CARD_ICONS={
 basic_review:'<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V4H6.5A2.5 2.5 0 0 0 4 6.5z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/>',
 new_memorization:'<path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 13l9 5 9-5"/>',
 far_review:'<path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 3v6h-6"/>',
 check:'<path d="M20 6L9 17l-5-5"/>',
 clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
 users:'<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.5 3.4-5 6.5-5s5.7 1.5 6.5 5M16 5a3.5 3.5 0 0 1 0 6.6M18.5 15.3c1.6.7 2.6 2.2 3 4.7"/>',
 alert:'<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18.5v.5"/>',
 target:'<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.2"/>',
 mic:'<rect x="9" y="2.5" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3.5M8.5 21.5h7"/>',
 book:'<path d="M12 6c-2-1.5-5-2-8-2v14c3 0 6 .5 8 2 2-1.5 5-2 8-2V4c-3 0-6 .5-8 2zm0 0v14"/>'};
function cardIcon(kind,cls){
  return '<span class="cardic '+(cls||"")+'"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'+(CARD_ICONS[kind]||CARD_ICONS.book)+'</svg></span>';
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
    cardIcon(plan.type,plan.type==="basic_review"?"":"gold")+
    '<span class="pinfo"><b>'+esc(PLAN_NAMES[plan.type]||plan.type)+'</b><small>'+sub+'</small>'+
    '<span class="bar"><i style="width:'+pr.pct+'%"></i></span>'+
    '<span class="planfoot">'+(pr.current?pillFor(pr.current.status):'<span class="pill ok">مكتملة</span>')+
    '<span class="planpct">'+ar(pr.pct)+'٪ منجز</span></span></span>'+
    '<span class="ringwrap">'+ring(pr.pct,plan.type==="basic_review"?"#0b4a4e":"#e0a11c")+'</span></button>';
}
function header(title,sub){
  var initial=(profile.name||"ر").trim().charAt(0)||"ر";
  var unread=cache.notifications.filter(function(n){return !n.read_at;}).length;
  return '<div class="top"><div><div class="hi">'+esc(title)+'</div><div class="date">'+esc(sub||"")+'</div></div>'+
    '<div style="display:flex;gap:9px;align-items:center">'+
    '<button class="iconbtn" onclick="realGo(\'notifications\')" aria-label="الإشعارات">'+
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M18 16v-5a6 6 0 1 0-12 0v5l-2 3h16l-2-3zm-4 3a2 2 0 0 1-4 0"/></svg>'+
    (unread?'<span class="badge">'+ar(unread)+'</span>':"")+'</button>'+
    '<button class="iconbtn" onclick="realGo(\'settings\')" aria-label="الإعدادات">'+
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-2-1.2L14 3h-4l-.5 2.6a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 2 1.2L10 21h4l.5-2.6a7 7 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z"/></svg></button>'+
    '<div class="avatar">'+esc(initial)+'</div></div></div>';
}
function emptyBox(text,action){
  return '<div class="card emptybox">'+cardIcon("book","big")+
    '<p>'+esc(text)+'</p>'+(action||"")+'</div>';
}
function notifList(){
  if(!cache.notifications.length) return emptyBox("لا إشعارات بعد.");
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
function studentHome(){
  var w=dueWard(), hero;
  if(!cache.plans.length){
    hero='<div class="hero"><div class="lab">أهلًا بك في رُتِّل</div><div class="t">لا خطة بعد</div>'+
      '<div class="s">معلمك لم ينشئ خطتك بعد. متى أنشأها سيظهر وردك هنا.</div></div>';
  }else if(!w){
    hero='<div class="hero"><div class="lab">أحسنت</div><div class="t">لا ورد مستحق الآن</div>'+
      '<div class="s">كل أورادك المفتوحة معتمدة، والورد التالي يفتحه معلمك.</div></div>';
  }else{
    var p=planOf(w), canRequest=(w.status==="ready"||w.status==="needs_repeat");
    hero='<div class="hero"><div class="lab">وردك المستحق الآن</div><div class="t">'+esc(PLAN_NAMES[p.type]||"الورد")+'</div>'+
      '<div class="s">ورد '+ar(w.seq)+' · الصفحات '+ar(w.page_from)+' – '+ar(w.page_to)+
      '<br>الاستحقاق: '+esc(w.due_on)+' · '+esc(STATUS_NAMES[w.status])+'</div>'+
      '<button class="btn" '+(canRequest?'onclick="realRequestWard(\''+w.id+'\')"':"disabled")+'>'+
      (w.status==="requested"?"تم إرسال الطلب للمعلم":"طلب التسميع")+'</button>'+
      '<button class="btn petrol" onclick="startLiveSession(\''+w.id+'\')">'+
      (liveSessionForWard(w.id)?"العودة للجلسة المباشرة":"ابدأ جلسة تسميع مباشرة")+'</button>'+
      '<div class="s" style="margin-top:8px">في الجلسة المباشرة تسمّع بصوتك ومعلمك يسمعك لحظيًا وتسمعه.</div>'+
      '<button class="btn ghost" onclick="openSelfReview(\''+w.id+'\')">مراجعة ذاتية</button>'+
      '<div class="s" style="margin-top:8px">راجع وحدك بعيدًا عن المعلم: مصحف فارغ ومايك، وتظهر الآية بعد ما تخلّصها.</div>'+
      '</div>';
  }
  var unread=cache.notifications.filter(function(n){return !n.read_at;}).length;
  return header("أهلًا، "+(profile.name||"طالب"),"وردك وخططك الحقيقية من حسابك")+hero+(w?recitationCard(w):"")+
    '<div class="sec"><h2>خططي</h2><span onclick="realGo(\'plans\')" style="cursor:pointer">عرض الكل</span></div>'+
    (cache.plans.length?'<div style="display:flex;flex-direction:column;gap:11px">'+cache.plans.map(planRowReal).join("")+'</div>'
                       :emptyBox("لا خطط نشطة بعد."))+
    (function(){var ap=cache.wards.filter(function(x){return x.status==="approved";}).slice(-1)[0];
      return ap?'<button class="btn petrol" onclick="shareCard(\''+ap.id+'\')">بطاقة مشاركة آخر ورد معتمد</button><div id="shareOut"></div>':"";})()+
    '<div class="sec"><h2>الإشعارات'+(unread?' ('+ar(unread)+' جديد)':"")+'</h2>'+
    (unread?'<span onclick="realMarkRead()" style="cursor:pointer">تعليم الكل كمقروء</span>':"")+'</div>'+
    '<div style="display:flex;flex-direction:column;gap:9px">'+notifList()+'</div>';
}
window.realRequestWard=async function(id){
  loading(true);
  try{ await rpc("request_ward",{p_ward_id:id}); toast("وصل طلبك للمعلم"); await loadRealData(); renderReal("home"); }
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
      : "لا خطة من هذا النوع بعد، ينشئها معلمك.");
  }else{
    var pr=planProgress(plan);
    var days=(plan.days||[]).map(function(d){return DAY_NAMES[d];}).join("، ");
    body='<div class="hero"><div class="lab">'+esc(PLAN_NAMES[plan.type])+' · الصفحات '+ar(plan.page_from)+'–'+ar(plan.page_to)+'</div>'+
      '<div class="t">'+ar(pr.done)+' من '+ar(pr.total)+' وردًا</div>'+
      '<div class="s">'+esc(AMOUNT_NAMES[plan.amount]||"")+(days?" · "+esc(days):"")+
      (plan.ends_on?"<br>الانتهاء المتوقع "+esc(plan.ends_on):"")+'</div>'+
      '<button class="btn" onclick="openPlan(\''+plan.id+'\',\'plans\')">عرض الخطة كاملة</button></div>'+
      '<div style="display:flex;flex-direction:column;gap:9px">'+
      cache.wards.filter(function(w){return w.plan_id===plan.id;}).map(function(w){
        var can=(w.status==="ready"||w.status==="needs_repeat");
        return '<div class="student"><span class="avatar">'+ar(w.seq)+'</span>'+
          '<span class="pinfo"><b>الصفحات '+ar(w.page_from)+' – '+ar(w.page_to)+'</b>'+
          '<small>الاستحقاق '+esc(w.due_on)+'</small></span>'+pillFor(w.status)+
          (can?'<button class="pill due" onclick="realRequestWard(\''+w.id+'\')">طلب تسميع</button>':"")+'</div>';
      }).join("")+'</div>';
  }
  return header("خططي","ثلاث خطط مستقلة · بيانات حسابك")+
    '<div class="tabs">'+tabs+'</div>'+body;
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
  return header("تقاريري","ملخص تقدمك من بياناتك الحقيقية")+
    '<div class="card" style="display:flex;align-items:center;gap:18px">'+
    '<div class="ringwrap" style="width:104px;height:104px">'+ring(pct,"#0b4a4e",104)+'</div>'+
    '<div class="pinfo"><b style="font-size:19px">تقدمك الكلي</b><small>'+
    ar(done)+" وردًا معتمدًا من "+ar(total)+"</small></div></div>"+
    '<div class="stats">'+statCard(done,"ورد معتمد",false,"check")+
    statCard(cache.wards.filter(function(w){return w.status==="requested";}).length,"بانتظار المعلم",true,"clock")+
    statCard(cache.plans.length,"خطة نشطة",false,"target")+'</div>'+
    (cache.plans.length?'<div style="display:flex;flex-direction:column;gap:11px">'+cache.plans.map(planRowReal).join("")+'</div>'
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
  return '<div class="card" id="printReport"><h3 style="color:var(--petrol)">تقرير الطالب</h3>'+
    '<p style="line-height:2;margin:8px 0">الاسم: '+esc(profile.name||"")+'<br>'+
    'الأوراد المعتمدة: '+ar(cache.wards.filter(function(w){return w.status==="approved";}).length)+
    ' · المتبقية: '+ar(cache.wards.filter(function(w){return w.status!=="approved";}).length)+'<br>'+
    'الأخطاء: مفتوحة '+ar(open)+' · مصححة بانتظار المعلم '+ar(corrected)+' · معتمدة '+ar(approvedE)+'<br>'+
    'المراجعة البعيدة: '+farTxt+'</p>'+cats+'</div>'+
    '<button class="btn petrol" onclick="window.print()">طباعة / حفظ PDF</button>'+
    (lastAp?'<button class="btn" onclick="shareCard(\''+lastAp.id+'\')">بطاقة مشاركة آخر ورد معتمد</button><div id="shareOut"></div>':"")+
    '<button class="btn ghost" onclick="realGo(\'mutashabihat\')">المتشابهات</button>'+
    '<button class="btn ghost" onclick="realGo(\'rewards\')">مكافآتي</button>';
}

/* ===== teacher / admin pages ===== */
function requestedWards(){
  return cache.wards.filter(function(w){return w.status==="requested";});
}
function teacherDash(){
  var req=requestedWards();
  var late=cache.wards.filter(function(w){
    return ["ready","needs_repeat"].indexOf(w.status)>=0 && w.due_on<todayRiyadh();
  });
  var list=req.length?req.map(function(w){
    var p=planOf(w);
    return '<div class="student"><span class="avatar">'+esc((studentName(w.student_id)||"ط").charAt(0))+'</span>'+
      '<span class="pinfo"><b>'+esc(studentName(w.student_id))+'</b><small>'+
      esc(PLAN_NAMES[p.type]||"ورد")+' · ورد '+ar(w.seq)+' · الصفحات '+ar(w.page_from)+'–'+ar(w.page_to)+
      (w.request_note?'<br>'+esc(w.request_note):"")+
      (w.audio_path?'<br><b style="color:#137333">وصل تسميع صوتي · '+esc(fmtDateTime(audioSentAt(w)))+'</b>':"")+'</small></span>'+
      '<span style="display:flex;flex-direction:column;gap:6px">'+
      (liveSessionForWard(w.id)&&liveSessionForWard(w.id).status==="waiting"
        ?'<button class="pill ok" onclick="joinLiveSession(\''+w.id+'\')">انضم للجلسة المباشرة</button>':"")+
      '<button class="pill due" onclick="openSession(\''+w.id+'\')">جلسة التسميع</button>'+
      '<button class="pill ok" onclick="realDecide(\''+w.id+'\',true)">اعتماد الإتقان</button>'+
      '<button class="pill due" onclick="realDecide(\''+w.id+'\',false)">طلب إعادة</button></span></div>';
  }).join(""):emptyBox("لا طلبات تسميع منتظرة الآن.");
  return header("أهلًا، "+(profile.name||"أستاذ"),
      (profile.role==="admin"?"لوحة المدير":"لوحة المعلم")+" · بيانات حقيقية")+
    '<div class="stats">'+statCard(req.length,"بانتظار التسميع",true,"clock")+
    statCard(cache.students.filter(function(s){return s.role==="student";}).length,"طالب",false,"users")+
    statCard(late.length,"ورد متأخر",true,"alert")+'</div>'+
    liveSessionsSection()+
    '<div class="sec"><h2>طلبات التسميع</h2><span onclick="realReload(\'dash\')" style="cursor:pointer">تحديث</span></div>'+
    '<div style="display:flex;flex-direction:column;gap:11px">'+list+'</div>'+
    audioInboxSection()+
    '<div class="sec"><h2>الإشعارات</h2></div>'+
    '<div style="display:flex;flex-direction:column;gap:9px">'+notifList()+'</div>';
}
window.realDecide=async function(id,approve){
  loading(true);
  try{
    await rpc(approve?"approve_ward":"repeat_ward",{p_ward_id:id});
    toast(approve?"اعتُمد الإتقان وفُتح الورد التالي":"طُلبت إعادة الورد");
    await loadRealData(); renderReal("dash");
  }catch(e){ toast(netErr(e)); }
  loading(false);
};
window.realReload=function(page){ reload(page); };
function teacherStudents(){
  var students=cache.students.filter(function(s){return s.role==="student";});
  var teachers=cache.students.filter(function(s){return s.role==="teacher";});
  function row(s){
    var ws=cache.wards.filter(function(w){return w.student_id===s.id;});
    var done=ws.filter(function(w){return w.status==="approved";}).length;
    var req=ws.filter(function(w){return w.status==="requested";}).length;
    return '<div class="student" style="cursor:pointer" onclick="openStudent(\''+s.id+'\')"><span class="avatar">'+esc((s.name||"ط").charAt(0))+'</span>'+
      '<span class="pinfo"><b>'+esc(s.name||"بدون اسم")+'</b><small>'+
      (s.role==="teacher"?"معلم":(ar(done)+" وردًا معتمدًا من "+ar(ws.length)+(req?" · "+ar(req)+" بانتظارك":"")+
        '<br>المعلم: '+esc(teacherName(s.teacher_id))))+
      '</small></span>'+(req?'<span class="pill due">تسميع</span>':"")+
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
    if(out) out.innerHTML='<div class="card" style="text-align:center"><b style="color:var(--petrol)">رمز الدعوة — صالح ٧ أيام ويُستخدم مرة واحدة</b>'+
      '<div dir="ltr" style="font-size:20px;font-weight:800;letter-spacing:1px;margin:12px 0;word-break:break-all">'+esc(token)+'</div>'+
      '<button class="btn" onclick="realCopyInvite(\''+esc(token)+'\')">نسخ الرمز</button></div>';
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
  var wards=Math.floor((r.pages-1)/step)+1;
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
  var students=cache.students.filter(function(s){return s.role==="student";});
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
  var opts=students.map(function(s){return '<option value="'+s.id+'">'+esc(s.name||"طالب")+'</option>';}).join("");
  var days=DAY_NAMES.map(function(d,i){
    return '<label class="daychip"><input type="checkbox" class="planDay" value="'+i+'" checked onchange="updatePlanPreview()"> '+d+'</label>';
  }).join("");
  var defFrom=67,defTo=surahList.length;
  return header("إنشاء خطة","اختر من سورة إلى سورة وتُولَّد الأوراد تلقائيًا")+
    '<div class="card form plan-form">'+
    '<label>الطالب<select id="planStudent">'+opts+'</select></label>'+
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
  if(typeof renderReal==="function"&&window.__rattelPage==="mushaf"&&!mushafState.surah)renderReal("mushaf");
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
function renderMushafData(data,opts){
  opts=opts||{};
  var errors=opts.errors||[],sel=opts.sel||null,fs=opts.fontSize||readerState.fontSize;
  var revealed=revealedAyahSet(opts.revealedAyahs);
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
        var endCls="mend"+(opts.onAyahEnd?" mend-btn":"")+(isRevealed?" mrevealed-end":"");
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
      var cls="mword"+(err?" "+errStatusClass(err.status):"")+(selected?" msel":"")+
        (opts.markRevealed&&isRevealedWord?" mrevealed":"")+(fresh?" mfresh":"")+
        (hardSelf?" mhard":"");
      var tap=opts.onWord?(' onclick="'+opts.onWord+'(this)"'):"";
      var wordHtml='<span class="'+cls+'" data-page="'+data.page+'" data-vk="'+esc(w.verse_key||"")+
        '" data-pos="'+w.position+'" data-err="'+(err?err.id:"")+'"'+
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
  return '<div class="mpage'+(opts.blank?" mpage-blank":"")+(fs>26?" mzoom":"")+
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
  sessionState={wardId:wardId,pages:[],cat:sessionState.cat||"forgetting",audioUrl:"",audioError:"",loading:true,error:"",failedPages:[],token:sessionState.token+1,sel:null,note:""};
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
  var selBox='<p class="reader-note">اضغط الكلمة الخطأ نفسها في الصفحة، ثم اختر نوع الخطأ من الشريط أسفل الشاشة فيُحفظ فورًا دون تمرير. اضغط كلمة أخرى من نفس الآية لتوسيع التحديد.</p>';
  var errList=errs.length?errs.map(function(e){
    var st=e.status==="open"?"مفتوح":e.status==="corrected"?"صُحّح وبانتظار اعتمادك":"اعتُمد تصحيحه";
    return '<div class="student"><span class="pinfo"><b>'+esc(e.word_text||"كلمة")+' · '+esc(ERR_CATS[e.category]||e.category)+'</b>'+
      '<small>'+esc(surahNameOf(e.surah||0))+' · آية '+ar(e.ayah||0)+' · صفحة '+ar(e.page)+' · '+st+(e.note?" · "+esc(e.note):"")+'</small></span>'+
      (e.status==="corrected"?'<button class="pill ok" onclick="approveCorrection(\''+e.id+'\')">اعتماد التصحيح</button>':"")+'</div>';
  }).join(""):emptyBox("لا أخطاء مسجلة في هذا الورد بعد. اضغط الكلمة الخطأ لتسجيلها.");
  return header("جلسة التسميع",studentName(w.student_id)+" · "+(PLAN_NAMES[p.type]||"ورد")+" "+ar(w.seq)+" · الصفحات "+ar(w.page_from)+"–"+ar(w.page_to))+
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
    '<div class="reader-bar"><button class="pill" onclick="readerFont(2)">تكبير الخط +</button>'+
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
window.sessionWordTap=function(el){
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
  var items=(cache.wards||[]).filter(function(w){return !!w.audio_path;}).slice();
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
  var back='<button class="btn ghost" style="margin-top:0" onclick="renderReal(\'plan\')">رجوع إلى عرض الخطة</button>';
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
  return src.filter(function(u){return u.role==="teacher";});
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
      return '<option value="'+t.id+'"'+(s.teacher_id===t.id?" selected":"")+'>'+esc(t.name||"معلم")+'</option>';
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
window.openStudent=async function(id){
  buzz(12);
  studentDetail={id:id,data:null};
  renderReal("student");
  loading(true);
  try{
    var results=await Promise.all([
      select("profiles","select=*&id=eq."+id),
      select("plans","select=*&student_id=eq."+id+"&order=created_at").catch(function(){return [];}),
      select("wards","select=*&student_id=eq."+id+"&order=due_on.desc,seq.desc&limit=500").catch(function(){return [];}),
      select("errors","select=*&student_id=eq."+id+"&order=created_at.desc&limit=300").catch(function(){return [];}),
      select("rewards","select=*&student_id=eq."+id+"&order=week_start.desc&limit=100").catch(function(){return [];})
    ]);
    if(studentDetail.id!==id){loading(false);return;}
    studentDetail.data={profile:(results[0]&&results[0][0])||null,
      plans:results[1]||[],wards:results[2]||[],errors:results[3]||[],rewards:results[4]||[]};
  }catch(e){
    toast(netErr(e));
    studentDetail.data={profile:null,plans:[],wards:[],errors:[],rewards:[]};
  }
  loading(false);
  if(window.__rattelPage==="student")renderReal("student");
};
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
  var planRows=["basic_review","new_memorization","far_review"].map(function(t){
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
      (cur?pillFor(cur.status):'<span class="pill ok">مكتملة</span>')+'<span class="pill ok">عرض</span></div>';
  }).join("");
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

/* ===== لوحة المدير ===== */
function adminPage(){
  var users=cache.profiles&&cache.profiles.length?cache.profiles:cache.students;
  var roleNames={admin:"مدير المنصة",teacher:"معلم",student:"طالب"};
  var teacherOpts='<option value="">بدون معلم</option>'+allTeachers().map(function(t){
    return '<option value="'+t.id+'">'+esc(t.name||"معلم")+'</option>';}).join("");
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
    '<button class="btn petrol" onclick="realCreateInvite(\'teacher\')">إنشاء رمز دعوة معلم</button>'+
    '<div class="card form"><label>معلم الطالب المدعو (اختياري)<select id="inviteTeacher">'+teacherOpts+'</select></label>'+
    '<button class="btn ghost" style="margin-top:0" onclick="realCreateInvite(\'student\',document.getElementById(\'inviteTeacher\').value)">إنشاء رمز دعوة طالب</button></div>'+
    '<div id="inviteOut"></div>';
}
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
function settingsPage(){
  var dark=localStorage.getItem("rattel_dark")==="1";
  var scale=+(localStorage.getItem("rattel_font")||100);
  return header("الإعدادات",esc(profile.name||"")+" · "+(profile.role==="student"?"طالب":profile.role==="teacher"?"معلم":"مدير المنصة"))+
    '<div class="card form">'+
    '<label>الوضع الليلي<select onchange="setDark(this.value)"><option value="0"'+(!dark?" selected":"")+'>فاتح عاجي</option>'+
    '<option value="1"'+(dark?" selected":"")+'>ليلي</option></select></label>'+
    '<label>حجم الخط: <span id="fontVal">'+ar(scale)+'٪</span>'+
    '<input type="range" min="100" max="200" step="10" value="'+scale+'" oninput="setFont(this.value)" style="width:100%"></label>'+
    '</div>'+
    '<div class="card" style="margin-top:0"><b>المزامنة الحية</b><p id="syncStatus" style="line-height:1.9;margin:6px 0 0;color:var(--muted)">'+esc(syncStatusText())+'</p>'+
    '<button class="btn ghost" onclick="syncNow()">مزامنة الآن</button></div>'+
    '<button class="btn ghost" style="margin-top:0" onclick="checkUpdateNow()">التحقق من وجود تحديث</button>'+
    '<button class="btn ghost" style="margin-top:0" onclick="realGo(\'about\')">عن التطبيق وسياسة الخصوصية</button>'+
    '<button class="btn petrol" onclick="doLogout()">تسجيل الخروج</button>';
}
window.setDark=function(v){try{localStorage.setItem("rattel_dark",v);}catch(e){}applySettings();renderReal("settings");};
window.setFont=function(v){try{localStorage.setItem("rattel_font",v);}catch(e){}applySettings();
  var el=document.getElementById("fontVal");if(el)el.textContent=ar(v)+"٪";};

/* ===== التراخيص (نصوص كاملة كما في licenses/) ===== */
var LICENSE_KFGQPC="KFGQPC HAFS Uthmanic Script — Version 2.2\nKing Fahd Glorious Quran Printing Complex (KFGQPC), AlMadinah AlMunawarrah, Kingdom of Saudi Arabia\nOfficial source: https://qurancomplex.gov.sa/files/fonts/hafs-2.2.zip\n\nThe digitally signed machine readable Typeface(Font) licensed to you is copyrighted, (2010), King Fahd Glorious Quran Printing Complex.\nISBN: 978-603-8010-15-0, Accession No. 1430/7278\nAll rights reserved. This Font is the property of King Fahd Glorious Quran Printing Complex, and may not be reproduced, modified without the express written approval of King Fahd Glorious Quran Printing Complex.\n-----\n\nELECTRONIC END-USER LICENSE AGREEMENT\n\nBy installing this Font You accept all the terms and conditions of this Agreement.\n\nCopyright (c) 2010 by King Fahd Glorious Quran Printing Complex (KFGQPC), AlMadinah AlMunawarrah, Kingdom of Saudi Arabia. All Rights Reserved. KFGQPC retains full title and ownership of this Typeface both as artwork and font software. This Agreement does not grant you any intellectual property rights in the Font.\n\nPermission is hereby granted, Free of Cost, to any person obtaining a copy of this Font accompanying this license, the rights to Use, Copy, Distribute, subject to the following conditions:\n\n1.    The Font Software cannot be Sold, Modified, Altered, Translated, Reverse Engineered, Decompiled, Disassembled, Reproduced or Attempted to discover the Source Code of this Font in no means.\n\n2.    The Font Software is provided \"AS IS\", and KFGQPC makes no warranties as to its use or performance, fitness for a particular purpose. KFGQPC does not and cannot warrant the performance or results you may obtain by using the Font. In no event shall KFGQPC be liable for any Claims, Damages or other Liability, including any Damages, arising from, out of the use or inability to use the Font or from other dealings in the Font.\n";
var LICENSE_QCF4_DATA="quran-qcf4 page JSON data (page/line/word layout: text, verse_key, position)\nSource: https://github.com/MohamadHajjRabee/quran-qcf4 (pages/)\n\nMIT License\n\nCopyright (c) 2026 Mohamad Hajj Rabee\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this software and associated documentation files (the \"Software\"), to deal\nin the Software without restriction, including without limitation the rights\nto use, copy, modify, merge, publish, distribute, sublicense, and/or sell\ncopies of the Software, and to permit persons to whom the Software is\nfurnished to do so, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in all\ncopies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED \"AS IS\", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\nIMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,\nFITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE\nAUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER\nLIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,\nOUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE\nSOFTWARE.\n\nNote: this MIT license covers the JSON data only. The QCF4 font files of that\nrepository are NOT used in this app in any form (code/char/font fields are\nstripped by tool/fetch_qcf4); the mushaf is rendered with the KFGQPC HAFS\nUthmanic Script font under its own EULA (see KFGQPC-HAFS-EULA.txt).\n";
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
  '<p>أيقونات الواجهة من مشروع Lucide مفتوح المصدر (رخصة ISC).</p>'+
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


var NAV_ICONS={
 home:'<path d="M3 11l9-8 9 8v10a1 1 0 0 1-1 1h-5v-7h-6v7H4a1 1 0 0 1-1-1z"/>',
 plans:'<path d="M12 3l9 5-9 5-9-5 9-5zm-9 9l9 5 9-5M3 16l9 5 9-5"/>',
 mushaf:'<path d="M12 6c-2-1.5-5-2-8-2v14c3 0 6 .5 8 2 2-1.5 5-2 8-2V4c-3 0-6 .5-8 2zm0 0v14"/>',
 adhkar:'<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.5"/><path d="M12 3.5v3M12 17.5v3M3.5 12h3M17.5 12h3"/>',
 report:'<path d="M4 20V10M10 20V4M16 20v-8M22 20H2"/>',
 settings:'<circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-2-1.2L14 3h-4l-.5 2.6a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 2 1.2L10 21h4l.5-2.6a7 7 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z"/>',
 dash:'<rect x="3" y="3" width="8" height="8" rx="2.5"/><rect x="13" y="3" width="8" height="8" rx="2.5"/><rect x="3" y="13" width="8" height="8" rx="2.5"/><rect x="13" y="13" width="8" height="8" rx="2.5"/>',
 students:'<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.5 3.4-5 6.5-5s5.7 1.5 6.5 5M16 5a3.5 3.5 0 0 1 0 6.6M18.5 15.3c1.6.7 2.6 2.2 3 4.7"/>',
 newplan:'<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4M12 13v5M9.5 15.5h5"/>',
 rewards:'<circle cx="12" cy="9" r="6"/><path d="M8.5 14L7 21l5-2.6L17 21l-1.5-7M12 6.5l.9 1.8 2 .3-1.45 1.4.35 2-1.8-.95-1.8.95.35-2L9.1 8.6l2-.3z"/>'
};
function navIcon(k){return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">'+(NAV_ICONS[k]||NAV_ICONS.home)+'</svg>';}
function buzz(ms){try{if(navigator.vibrate)navigator.vibrate(ms||12);}catch(e){}}
function animateFx(){
  document.querySelectorAll(".ringprog").forEach(function(c){
    requestAnimationFrame(function(){requestAnimationFrame(function(){
      c.style.strokeDashoffset=c.getAttribute("data-off");});});
  });
  document.querySelectorAll(".stat b,.grade").forEach(function(el){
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
 x:'<path d="M18 6 6 18"/><path d="m6 6 12 12"/>'
};
function lucide(name){return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+(LUCIDE[name]||"")+'</svg>';}
var LICENSE_LUCIDE="Lucide Icons — https://lucide.dev\nIcons used: trophy, circle-check, rotate-ccw, book-open, sparkles, target, arrow-left, mic, x\n\nISC License\n\nCopyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022.\n\nPermission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.\n\nTHE SOFTWARE IS PROVIDED \"AS IS\" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.\n";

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
    '<circle cx="'+size/2+'" cy="'+size/2+'" r="'+r+'" fill="none" stroke="rgba(255,255,255,.22)" stroke-width="13"/>'+
    '<circle class="ringprog" cx="'+size/2+'" cy="'+size/2+'" r="'+r+'" fill="none" stroke="#f5c86b" stroke-width="13" stroke-linecap="round" stroke-dasharray="'+c+'" stroke-dashoffset="'+c+'" data-off="'+off+'"/></svg>'+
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
  var catBars=cats.length?'<div class="card"><h3 style="color:var(--petrol);margin-bottom:12px">الأخطاء بأنواعها</h3><div class="cat-bars">'+
    cats.map(function(c){return '<div class="cb"><span class="lab">'+ERR_CATS[c]+'</span>'+
      '<span class="track"><span class="fill" style="width:'+Math.round(g.byCat[c]/maxCat*100)+'%"></span></span>'+
      '<b>'+ar(g.byCat[c])+'</b></div>';}).join("")+'</div></div>'
    :'<div class="card" style="text-align:center;font-weight:900;color:var(--petrol)">'+lucide("sparkles")+' دون أي خطأ، ما شاء الله</div>';
  var errItems=(res.errors||[]).map(function(e){
    return '<div class="student"><span class="pinfo"><b>'+esc(e.word_text||"كلمة")+' · '+esc(ERR_CATS[e.category]||e.category)+'</b>'+
      '<small>'+esc(surahNameOf(e.surah||0))+' · آية '+ar(e.ayah||0)+' · صفحة '+ar(e.page)+
      (e.note?' · '+esc(e.note):'')+'</small></span></div>';
  }).join("");
  var next=res.nextWard;
  var nextHtml=res.approve?(next?
    '<div class="card" style="border:1.5px solid #117076"><h3 style="color:var(--petrol)">'+lucide("bookOpen")+' الورد التالي فُتح لك</h3>'+
    '<p style="line-height:1.9;margin:8px 0">'+esc(liveWardLabel(next))+'</p>'+
    (forTeacher?'':'<button class="btn petrol" onclick="realGo(\'home\')">انتقل لوردك التالي '+lucide("arrowLeft")+'</button>')+'</div>'
    :'<div class="card" style="text-align:center;line-height:1.9"><b>أتممت آخر ورد في هذه الخطة</b><br>بارك الله فيك، راجع خططك من الرئيسية.</div>')
    :'<div class="card" style="border:1.5px solid #e0a11c"><h3 style="color:#8a5a12">'+lucide("rotateCcw")+' راجع هذه الأخطاء ثم سمّع من جديد</h3>'+
      (errItems?'<div style="display:flex;flex-direction:column;gap:9px;margin-top:11px">'+errItems+'</div>':'')+
      (forTeacher?'':'<button class="btn" onclick="openSelfReview(\''+res.wardId+'\')">راجع ذاتيًا بالمصحف الفارغ</button>')+'</div>';
  return '<div class="result-hero'+(res.approve?"":" repeat")+'">'+(res.approve?confettiHtml():"")+
    '<div class="ricon">'+lucide(res.approve?"trophy":"rotateCcw")+'</div>'+
    '<h2>'+(res.approve?"أتقنت وردك، أحسنت":"يحتاج الورد إعادة")+'</h2>'+
    '<p>'+(res.approve?"اعتمد معلمك إتقانك وفُتح لك الورد التالي.":"طلب معلمك إعادة هذا الورد بعد مراجعة الأخطاء أسفل.")+'</p>'+
    gradeRingHtml(g)+
    '<p style="font-size:13px">الدرجة = الكلمات الصحيحة من كلمات الورد'+(g.words?' ('+ar(g.words-g.errorWords)+' من '+ar(g.words)+')':'')+'</p></div>'+
    '<div class="result-stats">'+
    '<div class="stat">'+lucide("bookOpen")+'<b>'+ar(g.ayahs)+'</b><span>آية</span></div>'+
    '<div class="stat">'+lucide("target")+'<b>'+ar(g.words)+'</b><span>كلمة</span></div>'+
    '<div class="stat">'+lucide("x")+'<b>'+ar(g.errors)+'</b><span>خطأ</span></div></div>'+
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
      '<div class="dock-hint">اضغط كلمة أخرى من نفس الآية لتوسيع التحديد · <button style="background:none;color:#b3261e;font-weight:900;font-family:inherit" onclick="clearSessionSel()">إلغاء التحديد</button></div>';
  }else if(sessionState.noteFor){
    el.innerHTML='<div class="dock-title">'+lucide("checkCircle")+' سُجّل الخطأ ووصل الطالب — ملاحظة اختيارية؟</div>'+
      '<div class="dock-row"><input id="dockNoteInput" class="dock-note" placeholder="ملاحظة للطالب (اختيارية)">'+
      '<button class="btn petrol dock-side" onclick="addErrorNote()">إرسال</button>'+
      '<button class="btn ghost dock-side" onclick="dismissErrorNote()">تخطي</button></div>';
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
      '<span class="dock-hint" style="flex:1;padding:8px 0">'+ar(revealed.length)+' من '+ar(order.length)+' آية ظاهرة</span></div>';
  }else if(sessionState.result&&sessionState.result.wardId===w.id){
    el.innerHTML='<div class="dock-row"><button class="btn petrol dock-next" onclick="realGo(\'dash\')">'+lucide("checkCircle")+' عودة للوحة</button></div>';
  }else{
    el.innerHTML='<div class="dock-hint">اضغط أي كلمة خطأ في الصفحة، ثم نوع الخطأ هنا — بضغطتين ودون تمرير.</div>'+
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
    el.classList.toggle("mrevealed",revealed.indexOf(el.getAttribute("data-vk"))>=0);
  });
  document.querySelectorAll("#realPage .mend[data-vk]").forEach(function(el){
    el.classList.toggle("mrevealed-end",revealed.indexOf(el.getAttribute("data-vk"))>=0);
  });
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
  var newly=revealed.filter(function(vk){return before.indexOf(vk)<0;})[0];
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
  var revealed=setLiveRevealed(list);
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
  return '<div class="card" id="liveRevealControls" style="border:1.5px solid #117076;padding:14px 17px">'+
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
    '<div style="height:64px"></div>'+
    '<div class="card"><h3 style="color:var(--petrol)">سمّع وردك الآن</h3>'+
    '<p style="line-height:1.9;margin:8px 0">معلمك يسمعك مباشرة وأنت تسمعه. المصحف أمامك فارغ، '+
    'وكل آية تخلّصها تظهر لك على طول، وأي خطأ يعلّم عليه معلمك يظهر أمامك فورًا بنوعه. '+
    'أُظهرت '+ar(revealed.length)+' من '+ar(order.length)+' آية.</p></div>'+
    (livePagesState.loading?emptyBox("جارٍ فتح صفحات الورد من داخل التطبيق…")
      :livePagesState.error?emptyBox(livePagesState.error):pages);
}
/* قسم الجلسات المباشرة المنتظرة في لوحة المعلم */
function liveSessionsSection(){
  if(!profile||profile.role==="student")return "";
  var waiting=(cache.liveSessions||[]).filter(function(s){return s.status==="waiting";});
  if(!waiting.length)return "";
  var body=waiting.map(function(s){
    var w=wardById(s.ward_id);
    var label=w?liveWardLabel(w):"ورد";
    return '<div class="card" style="border:1.5px solid #e0a11c"><div class="audio-item-head">'+
      '<span class="avatar">'+esc((studentName(s.student_id)||"ط").charAt(0))+'</span>'+
      '<span class="pinfo"><b>'+esc(studentName(s.student_id))+' يسمّع مباشرة الآن</b><small>'+
      esc(label)+' · بدأ '+esc(fmtDateTime(s.created_at))+'</small></span>'+
      '<span class="pill due">مباشر</span></div>'+
      '<button class="btn" onclick="joinLiveSession(\''+s.ward_id+'\')">انضم للجلسة المباشرة</button></div>';
  }).join("");
  return '<div class="sec"><h2>جلسات مباشرة منتظرة</h2><span>'+ar(waiting.length)+'</span></div>'+
    '<div style="display:flex;flex-direction:column;gap:11px">'+body+'</div>';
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
      loading:false,error:"",failedPages:[],token:1,sel:null,note:"",result:null};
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
  decide:function(data){showStudentResult(data);},
  dock:function(){renderTeacherDock();return !!document.getElementById("teacherDock");},
  syncCheck:function(){syncLiveSharedFromCache();},
  setWardStatus:function(id,status){var w=wardById(id); if(w)w.status=status;},
  state:function(){return {page:window.__rattelPage,
    revealed:liveCall?normalizeRevealedAyahs(liveCall.revealedAyahs):null,
    sel:sessionState.sel,result:resultState||sessionState.result||null,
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
  buzz(12); selfState.revealed=selfOrder(); renderSelf();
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
    renderSelf(); scrollToSelfVerse(vk);
  }
};
window.selfWordTap=function(el){
  if(!selfState)return;
  var vk=el.getAttribute("data-vk"),pos=+el.getAttribute("data-pos"),
      page=+el.getAttribute("data-page");
  if(!vk||!pos||!page)return;
  if(selfState.revealed.indexOf(vk)<0)return; /* التعليم على المُظهَرة فقط */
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
  return '<div class="card rec-card"><div class="rec-head">'+cardIcon("mic","gold")+
    '<span class="pinfo"><h3>مايك المراجعة</h3><p>تسجيلك محلي في هذه الجلسة فقط: '+
    'لا يُرفع ولا يصل إلى المعلم.</p></span></div>'+body+'</div>';
}
window.finishSelfReview=async function(){
  if(!selfState)return;
  if(["recording","paused"].indexOf(selfState.rec.phase)>=0)
    await stopSelfRec(false);
  if(!selfState)return;
  selfState.elapsed=selfElapsed(); selfState.finished=true;
  buzz([30,40,30]); renderSelf();
  window.scrollTo({top:0,behavior:"smooth"});
};
window.restartSelfReview=function(){
  if(!selfState)return;
  selfState.revealed=[]; selfState.finished=false;
  selfState.startedAt=Date.now(); selfState.elapsed=0;
  buzz(12); renderSelf(); window.scrollTo({top:0,behavior:"smooth"});
};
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
}
function selfReviewPage(){
  var w=selfState?wardById(selfState.wardId):null;
  if(!w)return header("مراجعة ذاتية","")+emptyBox("اختر وردًا جاهزًا من الرئيسية لبدء مراجعتك الذاتية.",
    '<button class="btn" onclick="realGo(\'home\')">عودة للرئيسية</button>');
  var order=selfOrder(),revealed=selfState.revealed;
  var next=order.filter(function(vk){return revealed.indexOf(vk)<0;})[0];
  var pct=order.length?Math.round(revealed.length*100/order.length):0;
  var pages=(selfState.pages||[]).map(function(pg){
    return renderMushafData(pg,{errors:[],blank:true,selfReview:true,
      revealedAyahs:revealed,selfMarks:selfMarksSet(),
      onWord:"selfWordTap",onAyahEnd:"selfAyahEndTap"});
  }).join("");
  var summary=selfState.finished
    ?'<div class="card" style="border:1.5px solid #117076">'+
      '<h3 style="color:var(--petrol)">ملخص مراجعتك</h3>'+
      '<p style="line-height:2;margin:8px 0">أظهرت '+ar(revealed.length)+
      ' من '+ar(order.length)+' آية · الوقت '+fmtDuration(selfState.elapsed)+
      ' · كلمات صعبة معلّمة: '+ar(selfState.hard.length)+'</p>'+
      '<button class="btn" onclick="restartSelfReview()">إعادة المراجعة من الأول</button>'+
      '<button class="btn ghost" onclick="realGo(\'home\')">عودة للرئيسية</button></div>'
    :"";
  return header("مراجعة ذاتية",liveWardLabel(w))+
    '<button class="btn ghost" style="margin-top:0" onclick="realGo(\'home\')">رجوع</button>'+
    summary+
    '<div class="card"><h3 style="color:var(--petrol)">سمّع لنفسك بعيدًا عن المعلم</h3>'+
    '<p style="line-height:1.9;margin:8px 0">المصحف أمامك فارغ. سمّع من حفظك، '+
    'وكل آية تخلّصها اضغط الزر الكبير أو علامة نهايتها فتظهر لك. '+
    'بعد ظهور الآية اضغط أي كلمة صعبت عليك لتعليمها «صعبة عليّ».</p>'+
    '<p style="line-height:1.9;margin:8px 0">أظهرت <b>'+ar(revealed.length)+
    ' من '+ar(order.length)+' آية</b>'+
    (next?' · التالية: '+esc(ayahLabel(next)):' · كل الآيات ظاهرة')+
    ' · الوقت <b id="selfElapsed">'+fmtDuration(selfElapsed())+'</b></p>'+
    '<span class="bar" style="display:block"><i style="width:'+pct+'%"></i></span></div>'+
    selfRecCardHtml()+
    '<div class="self-reveal"><button class="btn self-reveal-btn" '+
    'onclick="selfRevealNext()"'+(next?"":" disabled")+'>خلّصت الآية — أظهرها</button></div>'+
    '<div class="reader-bar" style="margin:10px 0">'+
    '<button class="pill" onclick="selfHideLast()"'+(revealed.length?"":" disabled")+'>إخفاء الأخيرة</button>'+
    '<button class="pill" onclick="selfRevealAll()"'+(next?"":" disabled")+'>إظهار الكل</button>'+
    '<button class="pill" onclick="selfHideAll()"'+(revealed.length?"":" disabled")+'>إخفاء الكل</button>'+
    '<button class="pill" onclick="readerFont(2)">تكبير الخط +</button>'+
    '<button class="pill" onclick="readerFont(-2)">تصغير الخط −</button></div>'+
    (selfState.loading?emptyBox("جارٍ فتح صفحات الورد من داخل التطبيق…")
      :selfState.error?emptyBox(selfState.error):pages)+
    selfHardListHtml()+
    (selfState.finished?""
      :'<button class="btn petrol" onclick="finishSelfReview()">إنهاء المراجعة وعرض الملخص</button>');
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
  else if(page==="admin")html=adminPage();
  else if(page==="student")html=studentDetailPage();
  else if(page==="plan")html=planDetailPage();
  else if(page==="planedit")html=planEditPage();
  else if(isStudent){
    html=page==="plans"?studentPlans():page==="adhkar"?studentAdhkar():
         page==="report"?studentReport():studentHome();
  }else{
    html=page==="students"?(profile.role==="admin"?adminPage():teacherStudents()):
         page==="newplan"?teacherPlanForm():teacherDash();
  }
  document.getElementById("realPage").innerHTML='<div class="wrap'+(animate?"":" no-anim")+'">'+html+'</div>'+
    '<div class="foot">صدقة جارية عن نفسي ووالديّ وزوجتي وأولادي وأخي وأخواتي</div>';
  var navEl=document.getElementById("realNav");
  var navKey=isStudent?"student":"teacher";
  if(navEl.dataset.built!==navKey){
  navEl.dataset.built=navKey;
  navEl.innerHTML='<span class="nav-ind"></span>'+nav.map(function(n){
    var navOn=page===n[0]||(page==="selfreview"&&n[0]==="home")||(page==="student"&&n[0]==="students")||
      ((page==="plan"||page==="planedit")&&(n[0]==="plans"||(n[0]==="students"&&planDetail.back==="student")));
    return '<button data-nav="'+n[0]+'" class="'+(navOn?"on":"")+'" onclick="realGo(\''+n[0]+'\')">'+navIcon(n[0])+'<span>'+n[1]+'</span></button>';
  }).join("");
  }else{
    navEl.querySelectorAll("button[data-nav]").forEach(function(b){
      var n0=b.getAttribute("data-nav");
      var navOn=page===n0||(page==="selfreview"&&n0==="home")||(page==="result"&&n0==="home")||(page==="student"&&n0==="students")||
        ((page==="plan"||page==="planedit")&&(n0==="plans"||(n0==="students"&&planDetail.back==="student")));
      b.classList.toggle("on",!!navOn);
    });
  }
  requestAnimationFrame(function(){
    var ind=navEl.querySelector(".nav-ind");
    var activeIdx=0; nav.forEach(function(n,i){ if(n[0]===page||(page==="selfreview"&&n[0]==="home")||(page==="student"&&n[0]==="students")||((page==="plan"||page==="planedit")&&(n[0]==="plans"||(n[0]==="students"&&planDetail.back==="student")))) activeIdx=i; });
    if(ind){ind.style.width="calc((100% - 14px - "+((nav.length-1)*2)+"px) / "+nav.length+")";
      ind.style.transform="translateX(calc("+((nav.length-1-activeIdx))+" * (100% + 2px)))";}
  });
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
  checkForUpdate();
  if(SB_URL && SB_KEY && await ensureSession()){
    enterReal();
  }
});
})();
