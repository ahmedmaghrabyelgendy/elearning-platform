// Teacher / admin dashboard: KPIs, my courses, course/lesson/quiz builder.
const $ = (s) => document.querySelector(s);
let token = localStorage.getItem('elearn_token') || null;
let me = null;

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(opts.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || ('HTTP ' + res.status)), { status: res.status });
  return data;
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function refreshMe() {
  try {
    const d = await api('/api/auth/me');
    me = d.user;
    $('#userLabel').textContent = `${me.name} (${me.role === 'teacher' ? 'معلم' : 'مدير'})`;
    $('#logoutBtn').classList.remove('hidden');
    $('#loginSection').classList.add('hidden');
    $('#app').classList.remove('hidden');
    if (me.role === 'student') {
      $('#notAllowed').classList.remove('hidden');
      return;
    }
    $('#builderSection').classList.remove('hidden');
    if (me.role === 'admin') { $('#adminSection').classList.remove('hidden'); loadAdmin(); }
    if (me.role === 'teacher') { $('#teacherSection').classList.remove('hidden'); loadTeacher(); }
    loadCourseOptions();
  } catch {
    token = null;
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
    refreshMe();
  } catch {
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

async function loadAdmin() {
  const d = await api('/api/admin/dashboard');
  $('#adminKpis').innerHTML = `
    <div class="kpi"><div class="n">${d.students}</div><div class="l">طالب</div></div>
    <div class="kpi"><div class="n">${d.teachers}</div><div class="l">معلم</div></div>
    <div class="kpi"><div class="n">${d.courses}</div><div class="l">دورة</div></div>
    <div class="kpi"><div class="n">${d.enrollments}</div><div class="l">تسجيل</div></div>
    <div class="kpi"><div class="n">${esc(d.revenue_display)}</div><div class="l">إيرادات</div></div>
    <div class="kpi"><div class="n">${d.pending_payments}</div><div class="l">مدفوعات معلقة</div></div>
    <div class="kpi"><div class="n">${d.certificates}</div><div class="l">شهادة صادرة</div></div>`;
}

async function loadTeacher() {
  const { courses } = await api('/api/teacher/dashboard');
  $('#teacherCourses').innerHTML = courses.length ? `
    <table><thead><tr><th>الدورة</th><th>الحالة</th><th>طلاب</th><th>مكملون</th><th>إيرادات</th><th></th></tr></thead>
    <tbody>${courses.map((c) => `<tr>
      <td>${esc(c.title)}</td>
      <td>${c.status === 'published' ? 'منشورة' : 'مسودة'}</td>
      <td>${c.students_count}</td>
      <td>${c.completions}</td>
      <td>${(c.revenue_cents / 100).toLocaleString('en-US')} ج.م</td>
      <td>${c.status === 'draft' ? `<button class="btn teal small" onclick="publishCourse(${c.id})">نشر</button>` : ''}</td>
    </tr>`).join('')}</tbody></table>` : '<p class="muted">لا توجد دورات بعد — أنشئ أول دورة من النموذج أدناه.</p>';
}

window.publishCourse = async function (id) {
  await api(`/api/courses/${id}/publish`, { method: 'POST' });
  loadTeacher(); loadCourseOptions();
};

async function loadCourseOptions() {
  const { courses } = await api('/api/courses');
  const mine = me.role === 'admin' ? courses : courses.filter((c) => c.teacher_name === me.name);
  const opts = mine.map((c) => `<option value="${c.id}">${esc(c.title)} (${c.status === 'published' ? 'منشورة' : 'مسودة'})</option>`).join('');
  $('#lessonCourse').innerHTML = opts;
  $('#quizCourse').innerHTML = opts;
}

$('#courseForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const msg = $('#builderMsg');
  try {
    const d = await api('/api/courses', {
      method: 'POST',
      body: JSON.stringify({
        title: fd.get('title'), description: fd.get('description'),
        category: fd.get('category'), level: fd.get('level'),
        price_cents: Math.round(Number(fd.get('price_egp') || 0) * 100),
        cover_color: fd.get('cover_color'),
      }),
    });
    msg.innerHTML = `<div class="alert ok">تم إنشاء الدورة «${esc(d.course.title)}» كمسودة (رقم ${d.course.id}). أضف دروساً ثم انشرها.</div>`;
    e.target.reset();
    loadTeacher(); loadCourseOptions();
  } catch (err) {
    msg.innerHTML = `<div class="alert err">${esc(err.message)}</div>`;
  }
});

$('#lessonForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const msg = $('#lessonMsg');
  try {
    const d = await api(`/api/courses/${$('#lessonCourse').value}/lessons`, {
      method: 'POST',
      body: JSON.stringify({
        title: fd.get('title'), description: fd.get('description'),
        video_url: fd.get('video_url'),
        duration_seconds: Number(fd.get('duration_seconds') || 0),
      }),
    });
    msg.innerHTML = `<div class="alert ok">تمت إضافة الدرس «${esc(d.lesson.title)}».</div>`;
    e.target.reset();
  } catch (err) {
    msg.innerHTML = `<div class="alert err">${esc(err.message)}</div>`;
  }
});

$('#quizForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const msg = $('#quizMsg');
  try {
    const lines = String(fd.get('questions') || '').split('\n').map((l) => l.trim()).filter(Boolean);
    const questions = lines.map((line) => {
      const parts = line.split('|').map((p) => p.trim());
      if (parts.length !== 6) throw new Error('كل سؤال يحتاج 6 أجزاء مفصولة بـ |');
      return {
        question_text: parts[0],
        options: parts.slice(1, 5),
        correct_index: Number(parts[5]) - 1,
      };
    });
    if (!questions.length) throw new Error('أضف سؤالاً واحداً على الأقل');
    await api(`/api/courses/${$('#quizCourse').value}/quiz`, {
      method: 'POST',
      body: JSON.stringify({ title: fd.get('title'), questions }),
    });
    msg.innerHTML = '<div class="alert ok">تم حفظ الاختبار.</div>';
  } catch (err) {
    msg.innerHTML = `<div class="alert err">${esc(err.message)}</div>`;
  }
});

refreshMe();
