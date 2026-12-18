/* ===== رُتِّل: الربط الحقيقي بـSupabase (fetch فقط) ===== */
(function(){
"use strict";
var CFG = window.RATTEL_CONFIG || {};
var SB_URL = (CFG.supabaseUrl || "").replace(/\/$/, "");
var SB_KEY = CFG.supabaseAnonKey || "";
var SESSION_KEY = "rattel_session_v1";
var session = null, profile = null, realMode = false;
var cache = { plans:[], wards:[], students:[], notifications:[], adhkar:null, profiles:[] };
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
  try{
    res=await fetch(SB_URL+path,{ method:opts.method||"GET", headers:headers,
      body:opts.body!==undefined?JSON.stringify(opts.body):undefined });
  }catch(e){ throw new Error("Failed to fetch"); }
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
  loading(true);
  try{ await sbFetch("/auth/v1/logout",{method:"POST",body:{}}); }catch(e){}
  session=null; profile=null; realMode=false;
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
    document.getElementById("studentUI").style.display="none";
    document.getElementById("teacherUI").style.display="none";
    document.getElementById("realUI").style.display="flex";
    await loadRealData();
    renderReal(profile.role==="student"?"home":"dash");
  }catch(e){
    authMsg(netErr(e));
  }
  loading(false);
};
async function loadRealData(){
  cache={plans:[],wards:[],students:[],notifications:[],adhkar:null,profiles:[]};
  cache.notifications=await select("notifications","select=*&user_id=eq."+profile.id+"&order=created_at.desc&limit=30")||[];
  if(profile.role==="student"){
    cache.plans=await select("plans","select=*&student_id=eq."+profile.id+"&status=eq.active&order=created_at")||[];
    cache.wards=await select("wards","select=*&student_id=eq."+profile.id+"&order=due_on.asc,seq.asc")||[];
    var period=(new Date().getHours()<15)?"morning":"evening";
    var rows=await select("adhkar_progress","select=*&student_id=eq."+profile.id+"&day=eq."+todayRiyadh()+"&period=eq."+period)||[];
    cache.adhkar=rows[0]||{student_id:profile.id,day:todayRiyadh(),period:period,counts:{}};
  }else{
    var q=profile.role==="admin" ? "select=*&order=created_at"
      : "select=*&teacher_id=eq."+profile.id+"&role=eq.student&order=name";
    cache.students=await select("profiles",q)||[];
    if(profile.role==="admin") cache.profiles=cache.students;
    cache.wards=await select("wards","select=*&order=requested_at.asc.nullslast,due_on.asc&limit=300")||[];
    cache.plans=await select("plans","select=*&status=eq.active&order=created_at&limit=300")||[];
  }
}
async function reload(page){
  loading(true);
  try{ await loadRealData(); renderReal(page); }
  catch(e){ toast(netErr(e)); }
  loading(false);
}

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
function pillFor(status){
  var cls=status==="approved"?"ok":(status==="locked"?"lock":"due");
  return '<span class="pill '+cls+'">'+esc(STATUS_NAMES[status]||status)+'</span>';
}
function planRowReal(plan){
  var pr=planProgress(plan);
  var sub=pr.total?("أنجزت "+ar(pr.done)+" من "+ar(pr.total)+" وردًا · الصفحات "+ar(plan.page_from)+"–"+ar(plan.page_to))
                 :("الصفحات "+ar(plan.page_from)+"–"+ar(plan.page_to));
  return '<button class="plan" onclick="realGo(\'plans\');realPlanTab(\''+plan.type+'\')">'+
    '<span class="ringwrap">'+ring(pr.pct,plan.type==="basic_review"?"#0b4a4e":"#e0a11c")+'</span>'+
    '<span class="pinfo"><b>'+esc(PLAN_NAMES[plan.type]||plan.type)+'</b><small>'+sub+'</small>'+
    '<span class="bar"><i style="width:'+pr.pct+'%"></i></span></span>'+
    (pr.current?pillFor(pr.current.status):'<span class="pill ok">مكتملة</span>')+'</button>';
}
function header(title,sub){
  var initial=(profile.name||"ر").trim().charAt(0)||"ر";
  return '<div class="top"><div><div class="hi">'+esc(title)+'</div><div class="date">'+esc(sub||"")+'</div></div>'+
    '<div style="display:flex;gap:9px;align-items:center"><button class="exitbtn" onclick="doLogout()">خروج</button>'+
    '<div class="avatar">'+esc(initial)+'</div></div></div>';
}
function emptyBox(text){ return '<div class="card" style="text-align:center;color:var(--muted);line-height:1.9">'+esc(text)+'</div>'; }
function notifList(){
  if(!cache.notifications.length) return emptyBox("لا إشعارات بعد.");
  return cache.notifications.map(function(n){
    return '<div class="note" style="'+(n.read_at?"opacity:.65":"")+'"><b>'+esc(n.title)+'</b>'+
      (n.body?'<small>'+esc(n.body)+'</small>':"")+
      '<small>'+esc(String(n.created_at||"").slice(0,10))+'</small></div>';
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
      (w.status==="requested"?"تم إرسال الطلب للمعلم":"طلب التسميع")+'</button></div>';
  }
  var unread=cache.notifications.filter(function(n){return !n.read_at;}).length;
  return header("أهلًا، "+(profile.name||"طالب"),"وردك وخططك الحقيقية من حسابك")+hero+
    '<div class="sec"><h2>خططي</h2><span onclick="realGo(\'plans\')" style="cursor:pointer">عرض الكل</span></div>'+
    (cache.plans.length?'<div style="display:flex;flex-direction:column;gap:11px">'+cache.plans.map(planRowReal).join("")+'</div>'
                       :emptyBox("لا خطط نشطة بعد."))+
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
    await loadRealData(); renderReal("home");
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
      (plan.ends_on?"<br>الانتهاء المتوقع "+esc(plan.ends_on):"")+'</div></div>'+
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
    '<div class="stats"><div class="stat"><b>'+ar(done)+'</b><small>ورد معتمد</small></div>'+
    '<div class="stat hot"><b>'+ar(cache.wards.filter(function(w){return w.status==="requested";}).length)+'</b><small>بانتظار المعلم</small></div>'+
    '<div class="stat"><b>'+ar(cache.plans.length)+'</b><small>خطة نشطة</small></div></div>'+
    (cache.plans.length?'<div style="display:flex;flex-direction:column;gap:11px">'+cache.plans.map(planRowReal).join("")+'</div>'
                       :emptyBox("لا خطط بعد، فلا تقرير بعد."));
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
      (w.request_note?'<br>'+esc(w.request_note):"")+'</small></span>'+
      '<span style="display:flex;flex-direction:column;gap:6px">'+
      '<button class="pill ok" onclick="realDecide(\''+w.id+'\',true)">اعتماد الإتقان</button>'+
      '<button class="pill due" onclick="realDecide(\''+w.id+'\',false)">طلب إعادة</button></span></div>';
  }).join(""):emptyBox("لا طلبات تسميع منتظرة الآن.");
  return header("أهلًا، "+(profile.name||"أستاذ"),
      (profile.role==="admin"?"لوحة المدير":"لوحة المعلم")+" · بيانات حقيقية")+
    '<div class="stats"><div class="stat hot"><b>'+ar(req.length)+'</b><small>بانتظار التسميع</small></div>'+
    '<div class="stat"><b>'+ar(cache.students.filter(function(s){return s.role==="student";}).length)+'</b><small>طالب</small></div>'+
    '<div class="stat hot"><b>'+ar(late.length)+'</b><small>ورد متأخر</small></div></div>'+
    '<div class="sec"><h2>طلبات التسميع</h2><span onclick="realReload(\'dash\')" style="cursor:pointer">تحديث</span></div>'+
    '<div style="display:flex;flex-direction:column;gap:11px">'+list+'</div>'+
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
    return '<div class="student"><span class="avatar">'+esc((s.name||"ط").charAt(0))+'</span>'+
      '<span class="pinfo"><b>'+esc(s.name||"بدون اسم")+'</b><small>'+
      (s.role==="teacher"?"معلم":(ar(done)+" وردًا معتمدًا من "+ar(ws.length)+(req?" · "+ar(req)+" بانتظارك":"")))+
      '</small></span>'+(req?'<span class="pill due">تسميع</span>':"")+'</div>';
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
window.realCreateInvite=async function(role){
  loading(true);
  try{
    var token=await rpc("create_invite",{p_role:role});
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
function teacherPlanForm(){
  var students=cache.students.filter(function(s){return s.role==="student";});
  if(!students.length)
    return header("إنشاء خطة","")+
      emptyBox("لا طلاب بعد. أنشئ رمز دعوة من صفحة الطلاب، وبعد انضمام الطالب أنشئ خطته هنا.");
  var opts=students.map(function(s){return '<option value="'+s.id+'">'+esc(s.name||"طالب")+'</option>';}).join("");
  var days=DAY_NAMES.map(function(d,i){
    return '<label class="daychip"><input type="checkbox" class="planDay" value="'+i+'" checked> '+d+'</label>';
  }).join("");
  return header("إنشاء خطة","تُولَّد الأوراد تلقائيًا وأولها جاهز والباقي مقفول")+
    '<div class="card form">'+
    '<label>الطالب<select id="planStudent">'+opts+'</select></label>'+
    '<label>نوع الخطة<select id="planType">'+
      '<option value="basic_review">مراجعة أساسية</option>'+
      '<option value="new_memorization">حفظ جديد</option>'+
      '<option value="far_review">مراجعة بعيدة</option></select></label>'+
    '<div class="row2"><label>من صفحة<input id="planFrom" type="number" min="1" max="604" value="562"></label>'+
    '<label>إلى صفحة<input id="planTo" type="number" min="1" max="604" value="604"></label></div>'+
    '<label>المقدار في الورد<select id="planAmount">'+
      '<option value="half_page">نصف وجه</option><option value="full_page" selected>وجه كامل</option>'+
      '<option value="two_pages">وجهان</option><option value="quarter_juz">ربع جزء</option></select></label>'+
    '<label>الاتجاه<select id="planDir"><option value="ascending">تصاعدي</option>'+
      '<option value="descending">تنازلي</option></select></label>'+
    '<label>تاريخ البداية<input id="planStart" type="date" value="'+todayRiyadh()+'"></label>'+
    '<div><b style="font-size:14px">أيام التنفيذ</b><div class="daychips">'+days+'</div></div>'+
    '<button class="btn" onclick="realCreatePlan()">إنشاء الخطة وتوليد الأوراد</button></div>';
}
window.realCreatePlan=async function(){
  var days=Array.prototype.slice.call(document.querySelectorAll(".planDay:checked"))
    .map(function(c){return +c.value;});
  if(!days.length){ toast("اختر يوم تنفيذ واحدًا على الأقل"); return; }
  var from=+document.getElementById("planFrom").value,
      to=+document.getElementById("planTo").value;
  if(!(from>=1&&from<=604&&to>=1&&to<=604)){ toast("الصفحات بين ١ و٦٠٤"); return; }
  loading(true);
  try{
    await rpc("create_plan_with_wards",{
      p_student_id:document.getElementById("planStudent").value,
      p_type:document.getElementById("planType").value,
      p_page_from:from,p_page_to:to,
      p_amount:document.getElementById("planAmount").value,
      p_days:days,
      p_direction:document.getElementById("planDir").value,
      p_starts_on:document.getElementById("planStart").value||todayRiyadh()
    });
    toast("أُنشئت الخطة ووُلّدت أورادها");
    await loadRealData(); renderReal("students");
  }catch(e){ toast(netErr(e)); }
  loading(false);
};

/* ===== real shell ===== */
var NAV_STUDENT=[["home","الرئيسية"],["plans","خططي"],["adhkar","الأذكار"],["report","تقاريري"]];
var NAV_TEACHER=[["dash","اللوحة"],["students","الطلاب"],["newplan","خطة جديدة"]];
function renderReal(page){
  var isStudent=profile.role==="student";
  var nav=isStudent?NAV_STUDENT:NAV_TEACHER;
  var html;
  if(isStudent){
    html=page==="plans"?studentPlans():page==="adhkar"?studentAdhkar():
         page==="report"?studentReport():studentHome();
  }else{
    html=page==="students"?teacherStudents():page==="newplan"?teacherPlanForm():teacherDash();
  }
  document.getElementById("realPage").innerHTML='<div class="wrap">'+html+'</div>'+
    '<div class="foot">صدقة جارية عن نفسي ووالديّ وزوجتي وأولادي وأخي وأخواتي</div>';
  document.getElementById("realNav").innerHTML=nav.map(function(n){
    return '<button class="'+(page===n[0]?"on":"")+'" onclick="realGo(\''+n[0]+'\')">'+n[1]+'</button>';
  }).join("");
  window.scrollTo(0,0);
}
window.realGo=function(page){ if(realMode) renderReal(page); };

/* ===== boot ===== */
document.addEventListener("DOMContentLoaded",async function(){
  showAuth("login");
  if(SB_URL && SB_KEY && await ensureSession()){
    enterReal();
  }
});
})();
