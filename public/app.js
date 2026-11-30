// Student-facing frontend: catalog, enrollment + payment stub, signed
// video player with progress heartbeat, quizzes, certificates, forum.
const $ = (s) => document.querySelector(s);
let token = localStorage.getItem('elearn_token') || null;
let me = null;
let currentCourse = null;
let currentEnrollment = null;
let heartbeatTimer = null;
let lastSentPos = -1;

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(opts.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || ('HTTP ' + res.status)), { status: res.status, data });
  return data;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function levelAr(l) {
  return { beginner: 'مبتدئ', intermediate: 'متوسط', advanced: 'متقدم' }[l] || l;
}

// ---------- auth ----------
async function refreshMe() {
  try {
    const d = await api('/api/auth/me');
    me = d.user;
    $('#userLabel').textContent = `${me.name} (${me.role === 'student' ? 'طالب' : me.role === 'teacher' ? 'معلم' : 'مدير'})`;
    $('#logoutBtn').classList.remove('hidden');
    $('#loginSection').classList.add('hidden');
    $('#app').classList.remove('hidden');
    loadCatalog();
    loadMyLearning();
  } catch {
    token = null; me = null;
    localStorage.removeItem('elearn_token');
    $('#loginSection').classList.remove('hidden');
    $('#app').classList.add('hidden');
  }
}

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  try {
    const d = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: fd.get('username'), password: fd.get('password') }),
    });
    token = d.token;
    localStorage.setItem('elearn_token', token);
    $('#loginErr').classList.add('hidden');
    refreshMe();
  } catch (err) {
    const el = $('#loginErr');
    el.textContent = 'بيانات الدخول غير صحيحة';
    el.classList.remove('hidden');
  }
});

$('#logoutBtn').addEventListener('click', async () => {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
  token = null; localStorage.removeItem('elearn_token');
  location.reload();
});

// ---------- catalog ----------
async function loadCatalog() {
  const q = $('#filterQ').value.trim();
  const cat = $('#filterCat').value;
  const level = $('#filterLevel').value;
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (cat) params.set('category', cat);
  if (level) params.set('level', level);
  const { courses } = await api('/api/courses?' + params.toString());
  const cats = [...new Set(courses.map((c) => c.category).filter(Boolean))];
  const sel = $('#filterCat');
  const cur = sel.value;
  sel.innerHTML = '<option value="">كل التصنيفات</option>' + cats.map((c) => `<option>${esc(c)}</option>`).join('');
  sel.value = cur;
  $('#catalog').innerHTML = courses.length ? courses.map((c) => `
    <article class="card course-card" onclick="openCourse(${c.id})">
      <div class="cover" style="background:${esc(c.cover_color)}">${esc(c.category || 'دورة')}</div>
      <div class="body">
        <h3>${esc(c.title)}</h3>
        <p>${esc(c.description)}</p>
        <div>
          <span class="chip">${esc(c.category)}</span>
          <span class="chip teal">${levelAr(c.level)}</span>
          <span class="chip gray">المعلم: ${esc(c.teacher_name)}</span>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center">
          <span class="price ${c.price_cents === 0 ? 'free' : ''}">${esc(c.price_display)}</span>
          <span class="muted">${c.lessons_count} دروس • ${c.students_count} طالب</span>
        </div>
        ${c.enrollment ? `
          <div class="progress"><div style="width:${c.enrollment.percent}%"></div></div>
          <div class="muted">تقدمك: ${c.enrollment.percent}% — ${c.enrollment.status === 'pending_payment' ? 'بانتظار الدفع' : c.enrollment.status === 'completed' ? 'مكتملة' : 'نشطة'}</div>
        ` : ''}
      </div>
    </article>`).join('') : '<p class="muted">لا توجد دورات مطابقة.</p>';
}

$('#filterBtn').addEventListener('click', loadCatalog);
$('#filterQ').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadCatalog(); });

async function loadMyLearning() {
  if (!me || me.role !== 'student') { $('#myLearning').innerHTML = '<p class="muted">دوراتي متاحة لحسابات الطلاب.</p>'; return; }
  const { enrollments } = await api('/api/enrollments');
  $('#myLearning').innerHTML = enrollments.length ? enrollments.map((e) => `
    <div class="card" style="margin-bottom:10px;display:flex;gap:14px;align-items:center;flex-wrap:wrap">
      <div style="flex:1;min-width:200px">
        <b>${esc(e.course_title)}</b>
        <div class="progress" style="margin:6px 0"><div style="width:${e.percent}%"></div></div>
        <span class="muted">${e.completed}/${e.total} دروس • ${e.percent}% — ${e.status === 'pending_payment' ? 'بانتظار الدفع' : e.status === 'completed' ? 'مكتملة' : 'نشطة'}</span>
      </div>
      ${e.status === 'pending_payment' && e.payment ? `<button class="btn amber small" onclick="payNow(${e.payment.id})">تأكيد الدفع (تجريبي)</button>` : ''}
      ${e.certificate ? `<button class="btn teal small" onclick="downloadCert(${e.certificate.id})">📜 شهادتي</button>` : ''}
      <button class="btn small" onclick="openCourse(${e.course_id})">فتح الدورة</button>
    </div>`).join('') : '<p class="muted">لم تسجل في أي دورة بعد — اختر دورة من الكتالوج أعلاه.</p>';
}

window.payNow = async function (paymentId) {
  await api(`/api/payments/${paymentId}/simulate-callback`, { method: 'POST' });
  alert('تم تأكيد الدفع — الدورة أصبحت نشطة.');
  loadCatalog(); loadMyLearning();
  if (currentCourse) openCourse(currentCourse.id);
};

window.downloadCert = function (certId) {
  window.open(`/api/certificates/${certId}`, '_blank');
};

// ---------- course detail ----------
window.openCourse = async function (id) {
  const { course } = await api('/api/courses/' + id);
  currentCourse = course;
  currentEnrollment = course.enrollment || null;
  $('#courseDetail').classList.remove('hidden');
  $('#courseDetail').scrollIntoView({ behavior: 'smooth' });
  renderDetail();
};

$('#backBtn').addEventListener('click', () => {
  stopPlayer();
  $('#courseDetail').classList.add('hidden');
  currentCourse = null;
});

function renderDetail() {
  const c = currentCourse;
  const enr = currentEnrollment;
  const body = $('#detailBody');
  body.innerHTML = `
    <div class="two-col" style="margin-top:16px">
      <div>
        <div class="card">
          <div class="cover" style="background:${esc(c.cover_color)};color:#fff;border-radius:10px;padding:12px 16px;font-weight:800">${esc(c.category)}</div>
          <h2 style="margin:12px 0 4px">${esc(c.title)}</h2>
          <p>${esc(c.description)}</p>
          <p class="muted">المعلم: ${esc(c.teacher_name)} • ${levelAr(c.level)} • ${c.lessons.length} دروس • ${c.students_count} طالب</p>
          <p><span class="price ${c.price_cents === 0 ? 'free' : ''}">${esc(c.price_display)}</span></p>
          <div id="enrollBox"></div>
        </div>
        <div id="playerBox" style="margin-top:16px"></div>
        <div id="quizBox" style="margin-top:16px"></div>
        <div id="certBox" style="margin-top:16px"></div>
        <div id="forumBox" style="margin-top:16px"></div>
      </div>
      <div>
        <h3>دروس الدورة</h3>
        <div id="lessonList"></div>
      </div>
    </div>`;

  // Enroll box
  const eb = $('#enrollBox');
  if (me.role !== 'student') {
    eb.innerHTML = '<p class="muted">التسجيل متاح لحسابات الطلاب.</p>';
  } else if (!enr) {
    eb.innerHTML = `<button class="btn" id="enrollBtn">${c.price_cents === 0 ? 'سجّل مجاناً' : 'سجّل في الدورة — ' + esc(c.price_display)}</button><div id="enrollMsg" style="margin-top:8px"></div>`;
    $('#enrollBtn').onclick = async () => {
      try {
        const d = await api(`/api/courses/${c.id}/enroll`, {
          method: 'POST',
          body: JSON.stringify({ idempotency_key: `web-${me.id}-${c.id}-${Date.now()}` }),
        });
        if (d.payment && d.payment.status === 'pending') {
          $('#enrollMsg').innerHTML = `<div class="alert info">تم إنشاء طلب الدفع (${esc(fmtPay(d.payment))}). أكّد الدفع التجريبي لتفعيل الدورة.</div>
            <button class="btn amber" onclick="payNow(${d.payment.id})">تأكيد الدفع (تجريبي)</button>`;
        } else {
          $('#enrollMsg').innerHTML = '<div class="alert ok">تم تسجيلك بنجاح!</div>';
        }
        const fresh = await api('/api/courses/' + c.id);
        currentCourse = fresh.course;
        currentEnrollment = fresh.course.enrollment || null;
        renderDetail(); loadCatalog(); loadMyLearning();
      } catch (err) {
        $('#enrollMsg').innerHTML = `<div class="alert err">${esc(err.message)}</div>`;
      }
    };
  } else if (enr.status === 'pending_payment') {
    eb.innerHTML = `<div class="alert info">تسجيلك بانتظار الدفع.</div>
      ${enr.payment ? `<button class="btn amber" onclick="payNow(${enr.payment.id})">تأكيد الدفع (تجريبي)</button>` : ''}`;
  } else {
    eb.innerHTML = `<div class="alert ok">أنت مسجل في هذه الدورة — تقدمك ${enr.percent}% (${enr.status === 'completed' ? 'مكتملة' : 'نشطة'})</div>`;
  }

  // Lesson list
  $('#lessonList').innerHTML = c.lessons.map((l, i) => {
    const done = l.progress && l.progress.status === 'completed';
    const locked = !l.playable;
    return `<div class="lesson ${done ? 'done' : ''} ${locked ? 'locked' : ''}">
      <span class="num">${done ? '✓' : i + 1}</span>
      <span class="title">${esc(l.title)}</span>
      <span class="muted">${l.duration_seconds} ث</span>
      ${l.is_free_preview ? '<span class="chip teal">معاينة مجانية</span>' : ''}
      ${done ? '<span class="badge-done">مكتمل</span>' : locked ? '<span class="badge-lock">🔒 مقفل</span>' : `<button class="btn small" onclick="playLesson(${l.id})">تشغيل</button>`}
    </div>`;
  }).join('');

  renderQuizBox();
  renderCertBox();
  renderForumBox();
}

function fmtPay(p) {
  return (p.amount_cents / 100).toLocaleString('en-US') + ' ج.م';
}

// ---------- player ----------
function stopPlayer() {
  if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
  const v = $('#lessonVideo');
  if (v) { v.pause(); v.removeAttribute('src'); v.load(); }
}

window.playLesson = async function (lessonId) {
  const lesson = currentCourse.lessons.find((l) => l.id === lessonId);
  stopPlayer();
  const box = $('#playerBox');
  box.innerHTML = `<div class="card"><h3 style="margin-top:0">${esc(lesson.title)}</h3>
    <video id="lessonVideo" controls controlsList="nodownload" playsinline></video>
    <p class="muted" style="margin:8px 0 0">الفيديو يُبث عبر رابط موقّع قصير العمر — لا يمكن مشاركته بعد انتهائه.</p>
    <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">
      <button class="btn teal small" id="completeBtn">✓ أكملت الدرس</button>
      <span class="muted" id="posLabel"></span>
    </div></div>`;
  try {
    const { stream_url } = await api(`/api/lessons/${lessonId}/playback-token`);
    const v = $('#lessonVideo');
    v.src = stream_url;
    v.play().catch(() => {});
    // Heartbeat: every 10s while playing + on pause/ended.
    const send = async () => {
      if (!currentEnrollment || !v || v.currentTime === undefined) return;
      const pos = Math.floor(v.currentTime);
      if (pos === lastSentPos) return;
      lastSentPos = pos;
      $('#posLabel').textContent = `موضعك: ${pos} ث`;
      try {
        const d = await api('/api/progress/heartbeat', {
          method: 'POST',
          body: JSON.stringify({ enrollment_id: currentEnrollment.id, lesson_id: lessonId, position_seconds: pos }),
        });
        if (d.lesson_completed) {
          const fresh = await api('/api/courses/' + currentCourse.id);
          currentCourse = fresh.course;
          currentEnrollment = fresh.course.enrollment || null;
          renderDetail();
        }
      } catch {}
    };
    heartbeatTimer = setInterval(() => { if (v && !v.paused && !v.ended) send(); }, 10000);
    v.addEventListener('pause', send);
    v.addEventListener('ended', send);
    $('#completeBtn').onclick = async () => {
      try {
        await api('/api/progress/complete', {
          method: 'POST',
          body: JSON.stringify({ enrollment_id: currentEnrollment.id, lesson_id: lessonId }),
        });
        const fresh = await api('/api/courses/' + currentCourse.id);
        currentCourse = fresh.course;
        currentEnrollment = fresh.course.enrollment || null;
        renderDetail(); loadCatalog(); loadMyLearning();
      } catch (err) { alert(err.message); }
    };
  } catch (err) {
    box.innerHTML = `<div class="alert err">تعذر تشغيل الدرس: ${esc(err.message)}</div>`;
  }
};

// ---------- quiz ----------
async function renderQuizBox() {
  const box = $('#quizBox');
  if (!currentCourse.quiz) { box.innerHTML = ''; return; }
  if (me.role !== 'student' || !currentEnrollment || currentEnrollment.status === 'pending_payment') {
    box.innerHTML = `<div class="card"><h3 style="margin-top:0">📝 ${esc(currentCourse.quiz.title)}</h3><p class="muted">الاختبار متاح بعد التسجيل وتفعيل الدورة.</p></div>`;
    return;
  }
  try {
    const { quiz } = await api(`/api/quizzes/${currentCourse.id}`);
    const { attempts } = await api(`/api/quizzes/${currentCourse.id}/attempts`);
    const last = attempts[0];
    box.innerHTML = `<div class="card"><h3 style="margin-top:0">📝 ${esc(quiz.title)}</h3>
      <p class="muted">درجة النجاح: ${quiz.pass_mark_percent}% — ${quiz.questions.length} أسئلة</p>
      ${last ? `<div class="alert ${last.passed ? 'ok' : 'err'}">آخر محاولة: ${last.score_percent}% — ${last.passed ? 'ناجح' : 'لم تنجح، حاول مجدداً'}</div>` : ''}
      <form id="quizForm">
        ${quiz.questions.map((q, i) => `<div class="q"><p>${i + 1}. ${esc(q.question_text)}</p>
          ${q.options.map((o, j) => `<label><input type="radio" name="q${i}" value="${j}" required> ${esc(o)}</label>`).join('')}
        </div>`).join('')}
        <button class="btn" type="submit">إرسال الإجابات</button>
        <div id="quizResult" style="margin-top:10px"></div>
      </form></div>`;
    $('#quizForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const answers = quiz.questions.map((_, i) => Number(new FormData(e.target).get('q' + i)));
      const d = await api(`/api/quizzes/${currentCourse.id}/submit`, {
        method: 'POST', body: JSON.stringify({ answers }),
      });
      $('#quizResult').innerHTML = `<div class="alert ${d.passed ? 'ok' : 'err'}">نتيجتك: ${d.score_percent}% (${d.correct_count}/${d.total_questions}) — ${d.passed ? 'ناجح 🎉' : 'لم تنجح بعد'}</div>`;
      const fresh = await api('/api/courses/' + currentCourse.id);
      currentCourse = fresh.course;
      currentEnrollment = fresh.course.enrollment || null;
      renderCertBox();
    });
  } catch (err) {
    box.innerHTML = `<div class="alert err">تعذر تحميل الاختبار: ${esc(err.message)}</div>`;
  }
}

// ---------- certificate ----------
function renderCertBox() {
  const box = $('#certBox');
  if (!currentCourse || me.role !== 'student' || !currentEnrollment) { box.innerHTML = ''; return; }
  const cert = currentCourse.certificate;
  if (cert) {
    box.innerHTML = `<div class="cert-box"><h3 style="margin-top:0">📜 شهادة إتمام</h3>
      <p>مبروك! أتممت الدورة ونجحت في الاختبار.</p>
      <div class="code" dir="ltr">${esc(cert.verification_code)}</div>
      <p class="muted">صدرت في ${esc((cert.issued_at || '').slice(0, 10))}</p>
      <button class="btn amber" onclick="downloadCert(${cert.id})">تحميل الشهادة PDF</button></div>`;
    return;
  }
  if (currentEnrollment.status === 'completed') {
    box.innerHTML = `<div class="card"><h3 style="margin-top:0">📜 الشهادة</h3>
      <p>أتممت كل الدروس. بعد النجاح في الاختبار يمكنك إصدار شهادتك.</p>
      <button class="btn amber" id="issueCertBtn">إصدار الشهادة</button>
      <div id="certMsg" style="margin-top:8px"></div></div>`;
    $('#issueCertBtn').onclick = async () => {
      try {
        await api(`/api/certificates/${currentEnrollment.id}/issue`, { method: 'POST' });
        const fresh = await api('/api/courses/' + currentCourse.id);
        currentCourse = fresh.course;
        currentEnrollment = fresh.course.enrollment || null;
        renderDetail(); loadMyLearning();
      } catch (err) {
        $('#certMsg').innerHTML = `<div class="alert err">${esc(err.message)}</div>`;
      }
    };
  } else {
    box.innerHTML = '';
  }
}

// ---------- forum ----------
async function renderForumBox() {
  const box = $('#forumBox');
  if (!currentCourse) return;
  const canRead = me.role !== 'student' || (currentEnrollment && currentEnrollment.status !== 'pending_payment');
  if (!canRead) {
    box.innerHTML = `<div class="card"><h3 style="margin-top:0">💬 منتدى الدورة</h3><p class="muted">المنتدى متاح للمسجلين في الدورة.</p></div>`;
    return;
  }
  try {
    const { threads } = await api(`/api/courses/${currentCourse.id}/forum`);
    box.innerHTML = `<div class="card"><h3 style="margin-top:0">💬 منتدى الدورة</h3>
      <div id="threadList">${threads.map((t) => `
        <div class="thread" onclick="openThread(${t.id})">
          <h4>${esc(t.title)}</h4>
          <span class="muted">بواسطة ${esc(t.author_name)} • ${t.posts_count} مشاركات ${t.has_accepted_answer ? '• <span class="accepted-tag">✓ إجابة معتمدة</span>' : ''}</span>
        </div>`).join('') || '<p class="muted">لا توجد مواضيع بعد.</p>'}</div>
      <div id="threadDetail"></div>
      <h4>موضوع جديد</h4>
      <input id="newThreadTitle" placeholder="عنوان الموضوع">
      <textarea id="newThreadBody" rows="3" placeholder="اكتب سؤالك أو مشاركتك…" style="margin-top:8px"></textarea>
      <button class="btn small" style="margin-top:8px" id="newThreadBtn">نشر الموضوع</button>
    </div>`;
    $('#newThreadBtn').onclick = async () => {
      const title = $('#newThreadTitle').value.trim();
      const body = $('#newThreadBody').value.trim();
      if (!title || !body) return alert('اكتب العنوان والمحتوى');
      await api(`/api/courses/${currentCourse.id}/forum`, {
        method: 'POST', body: JSON.stringify({ title, body }),
      });
      renderForumBox();
    };
  } catch (err) {
    box.innerHTML = `<div class="alert err">تعذر تحميل المنتدى: ${esc(err.message)}</div>`;
  }
}

window.openThread = async function (threadId) {
  const { thread, posts } = await api('/api/forum/' + threadId);
  const isTeacher = me.role === 'teacher';
  $('#threadDetail').innerHTML = `
    <hr><h4>${esc(thread.title)}</h4>
    ${posts.map((p) => `<div class="post ${p.is_accepted_answer ? 'accepted' : ''}">
      <div class="meta">${esc(p.author_name)} (${p.author_role === 'teacher' ? 'معلم' : 'طالب'}) • ${esc((p.created_at || '').slice(0, 16))} ${p.is_accepted_answer ? '• <span class="accepted-tag">✓ إجابة معتمدة</span>' : ''}</div>
      <div>${esc(p.body)}</div>
      ${isTeacher && !p.is_accepted_answer ? `<button class="btn teal small" style="margin-top:8px" onclick="acceptPost(${p.id})">اعتماد كإجابة</button>` : ''}
    </div>`).join('')}
    <textarea id="replyBody" rows="2" placeholder="اكتب ردك…"></textarea>
    <button class="btn small" style="margin-top:8px" id="replyBtn">إرسال الرد</button>`;
  $('#replyBtn').onclick = async () => {
    const body = $('#replyBody').value.trim();
    if (!body) return;
    await api(`/api/forum/${threadId}/posts`, { method: 'POST', body: JSON.stringify({ body }) });
    openThread(threadId);
  };
};

window.acceptPost = async function (postId) {
  await api(`/api/forum/posts/${postId}/accept`, { method: 'POST' });
  renderForumBox();
};

// ---------- certificate verify ----------
$('#verifyBtn').addEventListener('click', async () => {
  const code = $('#verifyCode').value.trim();
  const out = $('#verifyResult');
  if (!code) return;
  try {
    const { certificate } = await api('/api/certificates/verify/' + encodeURIComponent(code));
    out.innerHTML = `<div class="alert ok">✅ شهادة صحيحة<br>الطالب: ${esc(certificate.student_name)}<br>الدورة: ${esc(certificate.course_title)}<br>تاريخ الإصدار: ${esc((certificate.issued_at || '').slice(0, 10))}</div>`;
  } catch {
    out.innerHTML = '<div class="alert err">❌ لا توجد شهادة بهذا الكود.</div>';
  }
});

refreshMe();
