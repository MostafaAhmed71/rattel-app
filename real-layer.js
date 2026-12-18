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
var APP_VERSION_CODE = 19;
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

/* ===== auth UI ===== */
window.showAuth=function(tab){
  ["login","signup","self","claim"].forEach(function(t){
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
  var next={plans:[],wards:[],students:[],notifications:[],adhkar:null,profiles:[],errors:[],rewards:[],liveSessions:[],linkRequests:[]};
  next.notifications=await select("notifications","select=*&user_id=eq."+profile.id+"&order=created_at.desc&limit=30")||[];
  try{next.errors=await select("errors","select=*&order=created_at.desc&limit=300")||[];}catch(e){next.errors=cache.errors||[];}
  try{next.rewards=await select("rewards","select=*&order=week_start.desc&limit=100")||[];}catch(e){next.rewards=cache.rewards||[];}
  try{next.liveSessions=await select("live_sessions","select=*&status=in.(waiting,active)&order=created_at.desc&limit=20")||[];}catch(e){next.liveSessions=cache.liveSessions||[];}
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
    next.wards=await select("wards","select=*&order=requested_at.asc.nullslast,due_on.asc&limit=300")||[];
    next.plans=await select("plans","select=*&status=eq.active&order=created_at&limit=300")||[];
  }
  cache=next;
  scheduleWardReminder();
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
    }else if(w.status==="requested"){
      primary='<button class="btn hero-main" disabled>'+lucide("bell")+' بانتظار المعلم</button>';
      alt.push('<button onclick="startLiveSession(\''+w.id+'\')">'+lucide("mic")+' ابدأ جلسة مباشرة</button>');
      alt.push('<button onclick="openSelfReview(\''+w.id+'\')">'+lucide("bookOpen")+' راجع ذاتيًا</button>');
    }else if(w.status==="needs_repeat"){
      primary='<button class="btn hero-main due-pulse" onclick="openSelfReview(\''+w.id+'\')">'+lucide("rotateCcw")+' راجع ذاتيًا</button>';
      alt.push('<button onclick="realRequestWard(\''+w.id+'\')">اطلب تسميع</button>');
      alt.push('<button onclick="startLiveSession(\''+w.id+'\')">'+lucide("mic")+' ابدأ جلسة مباشرة</button>');
    }else if(dueNow){
      primary='<button class="btn hero-main due-pulse" onclick="startLiveSession(\''+w.id+'\')">'+lucide("mic")+' ابدأ جلسة مباشرة</button>';
      alt.push('<button onclick="openSelfReview(\''+w.id+'\')">'+lucide("bookOpen")+' راجع ذاتيًا</button>');
      alt.push('<button onclick="realRequestWard(\''+w.id+'\')">اطلب تسميع</button>');
    }else{
      primary='<button class="btn hero-main" onclick="openSelfReview(\''+w.id+'\')">'+lucide("bookOpen")+' راجع ذاتيًا</button>';
      alt.push('<button onclick="startLiveSession(\''+w.id+'\')">'+lucide("mic")+' ابدأ جلسة مباشرة</button>');
      alt.push('<button onclick="realRequestWard(\''+w.id+'\')">اطلب تسميع</button>');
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
    reminderBannerHtml(w)+(w&&!isSelfMode()?recitationCard(w):"")+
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

function teacherDash(){
  var queue=decisionQueue();
  var late=cache.wards.filter(function(w){
    return ["ready","needs_repeat"].indexOf(w.status)>=0 && w.due_on<todayRiyadh();
  });
  var studentsCount=cache.students.filter(function(s){return s.role==="student";}).length;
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
    var ws=cache.wards.filter(function(w){return w.student_id===s.id;});
    var done=ws.filter(function(w){return w.status==="approved";}).length;
    var req=ws.filter(function(w){return w.status==="requested";}).length;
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
   النص داخل QR هو رمز الدعوة نفسه حرفيًا، دون أي شبكة ===== */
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

var rattelQrCode=qrcode;
function inviteQrSvg(token){
  try{
    var qr=rattelQrCode(0,"M"); qr.addData(String(token)); qr.make();
    var n=qr.getModuleCount(), cell=8, quiet=4, size=(n+quiet*2)*cell, rects="";
    for(var r=0;r<n;r++)for(var c=0;c<n;c++)
      if(qr.isDark(r,c))rects+='<rect x="'+((c+quiet)*cell)+'" y="'+((r+quiet)*cell)+'" width="'+cell+'" height="'+cell+'"/>';
    return '<svg viewBox="0 0 '+size+' '+size+'" width="232" height="232" role="img" aria-label="رمز QR للدعوة" '+
      'style="background:#fff;border-radius:16px;width:232px;height:232px;max-width:80vw;max-height:80vw"><g fill="#0b2e30">'+rects+'</g></svg>';
  }catch(e){ return ""; }
}
window.realShareInvite=async function(token,role){
  var text="دعوة للانضمام إلى تطبيق رُتِّل"+(role==="teacher"?" كمعلم":" كطالب")+
    ". رمز الدعوة: "+token+" (صالح ٧ أيام ويُستخدم مرة واحدة)";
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
  var opts=students.map(function(s){return '<option value="'+s.id+'">'+esc(s.name||"طالب")+'</option>';}).join("");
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
      return '<option value="'+t.id+'">'+esc(t.name||"معلم")+'</option>';}).join("");
    return '<div class="student" style="align-items:flex-start"><span class="avatar">'+esc((r.student_name||"ط").charAt(0))+'</span>'+
      '<span class="pinfo"><b>'+esc(r.student_name||"طالب رفيقي")+'</b>'+
      '<small>طلب الارتباط بمعلم'+(r.created_at?" · "+esc(fmtDateTime(r.created_at)):"")+
      (r.note?'<br>«'+esc(r.note)+'»':"")+'</small>'+
      (teachers.length
        ? '<select id="linkTeacher-'+r.id+'" style="'+SELECT_STYLE+'">'+opts+'</select>'
        : '<small>لا معلمين بعد — أنشئ دعوة معلم أولًا</small>')+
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
  '<p>أيقونات الواجهة من مشروع Lucide مفتوح المصدر (رخصة ISC)، ورمز QR للدعوة يولَّد محليًا بمكتبة qrcode-generator مفتوحة المصدر (رخصة MIT).</p>'+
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
    '<circle class="ringprog" cx="'+size/2+'" cy="'+size/2+'" r="'+r+'" fill="none" stroke="#e86a17" stroke-width="13" stroke-linecap="round" stroke-dasharray="'+c+'" stroke-dashoffset="'+c+'" data-off="'+off+'"/></svg>'+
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
  if(SB_URL && SB_KEY && await ensureSession()){
    enterReal();
  }
});
})();
