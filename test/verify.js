// Verify: spawns the real server on a scratch DB, then runs 50+ checks
// covering health/static, seed counts, roles, enrollment + payments,
// signed streaming, progress math, quizzes, certificates, forum,
// dashboards, font regeneration, and logout.
// Run: npm run verify
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const PORT = 3101;
const BASE = `http://127.0.0.1:${PORT}`;
const DB_PATH = '/tmp/elearning-verify.db';
const STREAM_SECRET = 'verify-test-secret';

let passed = 0;
let failed = 0;
const failures = [];
function check(name, cond, extra = '') {
  if (cond) { passed++; console.log(`  PASS ${name}`); }
  else { failed++; failures.push(name); console.log(`  FAIL ${name}${extra ? ' — ' + extra : ''}`); }
}

async function main() {
  // Fresh scratch DB + delete decoded fonts (regeneration check).
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(DB_PATH + suffix); } catch {}
  }
  const fontDir = path.join(__dirname, '..', 'assets', 'fonts');
  for (const f of ['NotoNaskhArabic-Regular.ttf', 'NotoNaskhArabic-Bold.ttf']) {
    try { fs.unlinkSync(path.join(fontDir, f)); } catch {}
  }

  const server = spawn('node', [path.join(__dirname, '..', 'src', 'server.js')], {
    env: {
      ...process.env, PORT: String(PORT),
      ELEARNING_DB_PATH: DB_PATH, ELEARNING_STREAM_SECRET: STREAM_SECRET,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => process.stdout.write('[server] ' + d));
  server.stderr.on('data', (d) => process.stdout.write('[server:err] ' + d));

  // Wait for health.
  let up = false;
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(BASE + '/api/health');
      if (r.ok) { up = true; break; }
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  check('server starts and /api/health is 200', up);
  if (!up) { server.kill(); process.exit(1); }

  const api = async (token, method, p, body) => {
    const res = await fetch(BASE + p, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  };
  const login = async (u, p) => {
    const r = await api(null, 'POST', '/api/auth/login', { username: u, password: p });
    return r.status === 200 ? r.data.token : null;
  };

  try {
    // ---------- health + static ----------
    let r = await fetch(BASE + '/api/health');
    check('health returns { ok: true }', r.status === 200 && (await r.json()).ok === true);
    for (const [p, needle] of [['/styles.css', '#4338ca'], ['/app.js', 'playback-token'], ['/manage.js', 'teacher/dashboard']]) {
      r = await fetch(BASE + p);
      const text = await r.text();
      check(`static ${p} returns 200 with content`, r.status === 200 && text.includes(needle));
    }
    r = await fetch(BASE + '/');
    check('GET / serves the catalog page', r.status === 200 && (await r.text()).includes('منصة تعليم'));
    r = await fetch(BASE + '/manage');
    check('GET /manage serves the dashboard page', r.status === 200 && (await r.text()).includes('لوحة المعلم'));

    // ---------- logins + seed counts ----------
    const admin = await login('admin', '1234');
    const teacher = await login('teacher', '2222');
    const teacher2 = await login('teacher2', '2222');
    const student = await login('student', '1111');
    const student2 = await login('student2', '1111');
    const student3 = await login('student3', '1111');
    check('all six demo logins work', Boolean(admin && teacher && teacher2 && student && student2 && student3));
    check('wrong password is 401', (await login('student', 'wrong')) === null);
    check('no token is 401', (await api(null, 'GET', '/api/courses')).status === 401);

    r = await api(admin, 'GET', '/api/admin/dashboard');
    const d = r.data;
    check('admin dashboard: 3 students', d.students === 3, JSON.stringify(d));
    check('admin dashboard: 2 teachers', d.teachers === 2);
    check('admin dashboard: 4 courses', d.courses === 4);
    check('admin dashboard: 5 enrollments', d.enrollments === 5);
    check('admin dashboard: revenue 125000 cents (500 + 750 EGP paid)', d.revenue_cents === 125000, String(d.revenue_cents));
    check('admin dashboard: 1 pending payment', d.pending_payments === 1);
    check('admin dashboard: 1 certificate', d.certificates === 1);
    check('student cannot read admin dashboard (403)', (await api(student, 'GET', '/api/admin/dashboard')).status === 403);
    check('teacher cannot read admin dashboard (403)', (await api(teacher, 'GET', '/api/admin/dashboard')).status === 403);

    // ---------- seed data via API ----------
    r = await api(student, 'GET', '/api/courses');
    check('student sees 4 published seed courses', r.data.courses.length === 4, JSON.stringify(r.data.courses.map((c) => c.title)));
    check('course list filter by category works', (await api(student, 'GET', '/api/courses?category=برمجة')).data.courses.length === 1);
    check('course list search works', (await api(student, 'GET', '/api/courses?q=بايثون')).data.courses.length === 1);
    const course1 = (await api(student, 'GET', '/api/courses/1')).data.course;
    check('course detail has 5 lessons, no video_url anywhere in the response',
      course1.lessons.length === 5 && !JSON.stringify(course1).includes('media.w3.org') && !JSON.stringify(course1).includes('test-videos'));
    check('seed: student1 completed course 1 (100%, completed)',
      course1.enrollment && course1.enrollment.status === 'completed' && course1.enrollment.percent === 100);
    const course2 = (await api(student, 'GET', '/api/courses/2')).data.course;
    check('seed: student1 is 50% through free course 2 (2/4 lessons)',
      course2.enrollment && course2.enrollment.percent === 50 && course2.enrollment.completed === 2);
    check('seed certificate verify LEARN-2026-1001 returns the student + course',
      (await fetch(BASE + '/api/certificates/verify/LEARN-2026-1001')).status === 200);
    const v = await (await fetch(BASE + '/api/certificates/verify/LEARN-2026-1001')).json();
    check('seed certificate belongs to محمد إبراهيم / بايثون',
      v.certificate.student_name === 'محمد إبراهيم' && v.certificate.course_title.includes('بايثون'));

    // ---------- roles / course creation ----------
    check('student cannot create a course (403)', (await api(student, 'POST', '/api/courses', { title: 'X' })).status === 403);
    r = await api(teacher, 'POST', '/api/courses', {
      title: 'دورة اختبار التحقق', description: 'دورة للاختبار فقط', category: 'اختبار',
      level: 'beginner', price_cents: 0, cover_color: '#4338CA',
    });
    check('teacher creates a draft course (201)', r.status === 201 && r.data.course.status === 'draft');
    const testCourseId = r.data.course.id;
    check('other teacher cannot read the draft (404, not leaked)',
      (await api(teacher2, 'GET', `/api/courses/${testCourseId}`)).status === 404);
    check('student cannot read the draft (404)',
      (await api(student, 'GET', `/api/courses/${testCourseId}`)).status === 404);
    check('other teacher cannot edit the draft (403)',
      (await api(teacher2, 'PUT', `/api/courses/${testCourseId}`, { title: 'سرقة' })).status === 403);
    r = await api(teacher, 'POST', '/api/courses', { title: 'دورة بلا دروس', category: 'اختبار' });
    const emptyCourseId = r.data.course.id;
    check('publish with zero lessons is 400',
      (await api(teacher, 'POST', `/api/courses/${emptyCourseId}/publish`)).status === 400);
    r = await api(teacher, 'POST', `/api/courses/${testCourseId}/lessons`, {
      title: 'الدرس الأول', description: 'تجريبي', duration_seconds: 30,
      video_url: 'https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/720/Big_Buck_Bunny_720_10s_1MB.mp4',
    });
    check('teacher adds lesson 1 (first lesson is free preview)', r.status === 201 && r.data.lesson.is_free_preview === 1);
    const lesson1 = r.data.lesson;
    r = await api(teacher, 'POST', `/api/courses/${testCourseId}/lessons`, {
      title: 'الدرس الثاني', duration_seconds: 20,
      video_url: 'https://media.w3.org/2010/05/sintel/trailer.mp4',
    });
    check('teacher adds lesson 2 (not a preview)', r.status === 201 && r.data.lesson.is_free_preview === 0);
    const lesson2 = r.data.lesson;
    r = await api(teacher, 'POST', `/api/courses/${testCourseId}/quiz`, {
      title: 'اختبار تجريبي',
      questions: [
        { question_text: 'ما ناتج 1+1؟', options: ['2', '3', '4', '5'], correct_index: 0 },
        { question_text: 'ما عاصمة مصر؟', options: ['الإسكندرية', 'القاهرة', 'الجيزة', 'أسوان'], correct_index: 1 },
      ],
    });
    check('teacher adds a 2-question quiz', r.status === 201);
    r = await api(teacher, 'POST', `/api/courses/${testCourseId}/publish`);
    check('teacher publishes the course', r.status === 200 && r.data.course.status === 'published');

    // ---------- enrollment + payments ----------
    r = await api(student2, 'POST', `/api/courses/${testCourseId}/enroll`, { idempotency_key: 'verify-key-1' });
    check('free course enrolls immediately (active, paid 0)', r.status === 201 && r.data.enrollment.status === 'active' && r.data.payment.status === 'paid' && r.data.payment.amount_cents === 0);
    const enr2 = r.data.enrollment;
    r = await api(student2, 'POST', `/api/courses/${testCourseId}/enroll`, { idempotency_key: 'verify-key-1' });
    check('idempotent re-enroll with same key returns the original enrollment',
      r.data.deduped === true && r.data.enrollment.id === enr2.id);
    r = await api(student2, 'POST', `/api/courses/${testCourseId}/enroll`);
    check('re-enroll without a key also returns the original enrollment', r.data.enrollment.id === enr2.id);

    // Paid course: student2 enrolls in seed course 3 (750 EGP).
    r = await api(student2, 'POST', `/api/courses/3/enroll`, { idempotency_key: 'verify-key-paid' });
    check('paid course enrollment starts pending_payment with a pending payment',
      r.status === 201 && r.data.enrollment.status === 'pending_payment' && r.data.payment.status === 'pending' && r.data.payment.amount_cents === 75000);
    const paidEnr = r.data.enrollment;
    const paidPay = r.data.payment;
    const c3lessons = (await api(student2, 'GET', '/api/courses/3')).data.course.lessons;
    check('heartbeat on a pending-payment enrollment is 403',
      (await api(student2, 'POST', '/api/progress/heartbeat', { enrollment_id: paidEnr.id, lesson_id: c3lessons[0].id, position_seconds: 5 })).status === 403);
    check('playback token for a pending-payment enrollment (non-preview) is 403',
      (await api(student2, 'GET', `/api/lessons/${c3lessons[1].id}/playback-token`)).status === 403);
    r = await api(student2, 'POST', `/api/payments/${paidPay.id}/simulate-callback`);
    check('simulate-callback marks payment paid and activates the enrollment',
      r.data.payment.status === 'paid' && r.data.enrollment.status === 'active');
    r = await api(student2, 'POST', `/api/payments/${paidPay.id}/simulate-callback`);
    check('simulate-callback is idempotent (second call deduped)', r.data.deduped === true && r.data.payment.status === 'paid');

    // ---------- signed streaming ----------
    r = await api(student2, 'GET', `/api/lessons/${lesson1.id}/playback-token`);
    check('enrolled student gets a playback token', r.status === 200 && typeof r.data.stream_url === 'string');
    const streamUrl = BASE + r.data.stream_url;
    let sr = await fetch(streamUrl, { headers: { Range: 'bytes=0-999' } });
    const rangeBytes = new Uint8Array(await sr.arrayBuffer());
    check('stream with Range returns 206 + bytes + Content-Range',
      sr.status === 206 && rangeBytes.length > 0 && (sr.headers.get('content-range') || '').startsWith('bytes '),
      `status=${sr.status} bytes=${rangeBytes.length}`);
    sr = await fetch(streamUrl);
    check('stream without Range returns 200 + bytes', sr.status === 200 && (await sr.arrayBuffer()).byteLength > 0, `status=${sr.status}`);
    const tokenParam = r.data.stream_url.split('token=')[1];
    sr = await fetch(BASE + `/api/stream/${lesson1.id}?token=${tokenParam.slice(0, -2)}XX`);
    check('forged/tampered token is 401', sr.status === 401, `status=${sr.status}`);
    // Expired token, crafted with the same secret the server uses.
    process.env.ELEARNING_STREAM_SECRET = STREAM_SECRET;
    const { signToken } = require('../src/streamToken');
    const expired = signToken(lesson1.id, 999, Math.floor(Date.now() / 1000) - 60);
    sr = await fetch(BASE + `/api/stream/${lesson1.id}?token=${expired}`);
    check('expired token is 401', sr.status === 401, `status=${sr.status}`);
    const otherLessonToken = (await api(student2, 'GET', `/api/lessons/${lesson2.id}/playback-token`)).data.stream_url.split('token=')[1];
    sr = await fetch(BASE + `/api/stream/${lesson1.id}?token=${otherLessonToken}`);
    check('token for another lesson is 401 on this lesson', sr.status === 401, `status=${sr.status}`);
    check('unenrolled student cannot get a token for a non-preview lesson (403)',
      (await api(student3, 'GET', `/api/lessons/${lesson2.id}/playback-token`)).status === 403);
    const c2lessons = (await api(student3, 'GET', '/api/courses/2')).data.course.lessons;
    r = await api(student3, 'GET', `/api/lessons/${c2lessons[0].id}/playback-token`);
    check('free preview works without enrollment (token 200)', r.status === 200);
    sr = await fetch(BASE + r.data.stream_url, { headers: { Range: 'bytes=0-999' } });
    check('free preview streams 206', sr.status === 206 && (await sr.arrayBuffer()).byteLength > 0, `status=${sr.status}`);

    // ---------- progress ----------
    r = await api(student2, 'POST', '/api/progress/heartbeat', { enrollment_id: enr2.id, lesson_id: lesson1.id, position_seconds: 5 });
    check('heartbeat at 5/30s: started, 0% progress', r.status === 200 && r.data.progress_percent === 0 && r.data.lesson_completed === false, JSON.stringify(r.data));
    r = await api(student2, 'POST', '/api/progress/heartbeat', { enrollment_id: enr2.id, lesson_id: lesson1.id, position_seconds: 27 });
    check('heartbeat at 27/30s (>=90%): lesson completed, 50% course progress',
      r.data.lesson_completed === true && r.data.progress_percent === 50, JSON.stringify(r.data));
    r = await api(student2, 'POST', '/api/progress/complete', { enrollment_id: enr2.id, lesson_id: lesson2.id });
    check('complete endpoint finishes lesson 2: 100%, enrollment completed',
      r.data.progress_percent === 100 && r.data.enrollment_status === 'completed', JSON.stringify(r.data));
    check('heartbeat for a lesson of another course is 400',
      (await api(student2, 'POST', '/api/progress/heartbeat', { enrollment_id: enr2.id, lesson_id: course1.lessons[0].id, position_seconds: 5 })).status === 400);
    check('heartbeat on someone else’s enrollment is 404',
      (await api(student3, 'POST', '/api/progress/heartbeat', { enrollment_id: enr2.id, lesson_id: lesson1.id, position_seconds: 5 })).status === 404);

    // ---------- quizzes ----------
    r = await api(student2, 'GET', `/api/quizzes/${testCourseId}`);
    check('quiz view hides correct_index', r.status === 200 && !JSON.stringify(r.data).includes('correct_index'));
    r = await api(student2, 'POST', `/api/quizzes/${testCourseId}/submit`, { answers: [0, 1] });
    check('quiz submit all-correct: 100%, passed', r.status === 200 && r.data.score_percent === 100 && r.data.passed === true, JSON.stringify(r.data));
    r = await api(student2, 'POST', `/api/quizzes/${testCourseId}/submit`, { answers: [3, 3] });
    check('quiz submit all-wrong: 0%, not passed', r.data.score_percent === 0 && r.data.passed === false);
    check('quiz submit with wrong answer count is 400',
      (await api(student2, 'POST', `/api/quizzes/${testCourseId}/submit`, { answers: [0] })).status === 400);
    check('unenrolled student cannot submit a quiz (403)',
      (await api(student3, 'POST', `/api/quizzes/${testCourseId}/submit`, { answers: [0, 1] })).status === 403);

    // ---------- certificates ----------
    r = await api(student3, 'POST', `/api/courses/${testCourseId}/enroll`, { idempotency_key: 'verify-key-s3' });
    const enr3 = r.data.enrollment;
    check('certificate issue before completion is 400',
      (await api(student3, 'POST', `/api/certificates/${enr3.id}/issue`)).status === 400);
    await api(student3, 'POST', '/api/progress/complete', { enrollment_id: enr3.id, lesson_id: lesson1.id });
    await api(student3, 'POST', '/api/progress/complete', { enrollment_id: enr3.id, lesson_id: lesson2.id });
    check('certificate issue after completion but before quiz pass is 400',
      (await api(student3, 'POST', `/api/certificates/${enr3.id}/issue`)).status === 400);
    r = await api(student3, 'POST', `/api/quizzes/${testCourseId}/submit`, { answers: [3, 3] });
    check('student3 fails the quiz (0%)', r.data.passed === false);
    check('certificate issue after a failed quiz is still 400',
      (await api(student3, 'POST', `/api/certificates/${enr3.id}/issue`)).status === 400);
    await api(student3, 'POST', `/api/quizzes/${testCourseId}/submit`, { answers: [0, 1] });
    r = await api(student3, 'POST', `/api/certificates/${enr3.id}/issue`);
    check('certificate issues after completion + quiz pass (201)', r.status === 201 && /^LEARN-2026-/.test(r.data.certificate.verification_code), JSON.stringify(r.data));
    const cert3 = r.data.certificate;
    const pdfRes = await fetch(BASE + `/api/certificates/${cert3.id}`, { headers: { Authorization: 'Bearer ' + student3 } });
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    check('certificate PDF downloads (PDF, contains the verification code)',
      pdfRes.status === 200 && pdfRes.headers.get('content-type').includes('pdf')
      && pdfBuf.slice(0, 5).toString() === '%PDF-' && pdfBuf.includes(Buffer.from(cert3.verification_code)),
      `status=${pdfRes.status} bytes=${pdfBuf.length}`);
    check('another student cannot download the certificate (403)',
      (await fetch(BASE + `/api/certificates/${cert3.id}`, { headers: { Authorization: 'Bearer ' + student2 } })).status === 403);
    r = await fetch(BASE + `/api/certificates/verify/${cert3.verification_code}`);
    check('verify endpoint returns the new certificate', r.status === 200 && (await r.json()).certificate.verification_code === cert3.verification_code);
    check('verify with a bad code is 404',
      (await fetch(BASE + '/api/certificates/verify/LEARN-2026-XXXX')).status === 404);

    // ---------- forum ----------
    check('unenrolled student cannot read course 1 forum (403)',
      (await api(student3, 'GET', '/api/courses/1/forum')).status === 403);
    r = await api(student, 'GET', '/api/courses/1/forum');
    check('enrolled student reads the forum (seed threads present)', r.status === 200 && r.data.threads.length >= 1);
    r = await api(student2, 'POST', '/api/courses/2/forum', { title: 'سؤال اختبار', body: 'هل هذا يعمل؟' });
    check('enrolled student creates a thread (201)', r.status === 201);
    const threadId = r.data.thread.id;
    r = await api(student2, 'POST', `/api/forum/${threadId}/posts`, { body: 'رد تجريبي' });
    check('enrolled student posts in a thread (201)', r.status === 201);
    const postId = r.data.post.id;
    check('student cannot accept an answer (403)',
      (await api(student2, 'POST', `/api/forum/posts/${postId}/accept`)).status === 403);
    check('unenrolled student cannot post in a course forum (403)',
      (await api(student3, 'POST', `/api/forum/${threadId}/posts`, { body: 'دخيل' })).status === 403);
    // Accepted-answer rule: exactly one per thread, teacher only.
    const th1 = (await api(student, 'GET', '/api/courses/1/forum')).data.threads[0];
    const th1Posts = (await api(student, 'GET', `/api/forum/${th1.id}`)).data.posts;
    const nonAccepted = th1Posts.find((p) => !p.is_accepted_answer);
    r = await api(teacher, 'POST', `/api/forum/posts/${nonAccepted.id}/accept`);
    check('teacher marks a post as the accepted answer', r.status === 200 && r.data.post.is_accepted_answer === 1);
    const th1After = (await api(student, 'GET', `/api/forum/${th1.id}`)).data.posts;
    check('exactly one accepted answer per thread after the change',
      th1After.filter((p) => p.is_accepted_answer === 1).length === 1);
    check('other teacher cannot accept answers in a course that is not theirs (403)',
      (await api(teacher2, 'POST', `/api/forum/posts/${th1After.find((p) => !p.is_accepted_answer).id}/accept`)).status === 403);

    // ---------- dashboards + misc ----------
    r = await api(teacher, 'GET', '/api/teacher/dashboard');
    const myCourse = r.data.courses.find((c) => c.id === 1);
    check('teacher dashboard shows my courses with students + completions',
      r.status === 200 && myCourse && myCourse.students_count >= 1 && myCourse.completions >= 1, JSON.stringify(r.data.courses.map((c) => c.id)));
    r = await api(student2, 'GET', '/api/enrollments');
    check('student2 enrollments list: seed course 2 + test course + paid course 3',
      r.data.enrollments.length === 3
      && r.data.enrollments.some((e) => e.course_id === testCourseId)
      && r.data.enrollments.some((e) => e.course_id === 3),
      JSON.stringify(r.data.enrollments.map((e) => e.course_id)));
    check('student cannot read another student’s enrollment (403)',
      (await api(student2, 'GET', `/api/enrollments/${enr3.id}`)).status === 403);
    check('fonts regenerated after deletion (decoded .ttf files exist again)',
      fs.existsSync(path.join(fontDir, 'NotoNaskhArabic-Regular.ttf'))
      && fs.existsSync(path.join(fontDir, 'NotoNaskhArabic-Bold.ttf')));

    // ---------- logout ----------
    const tmp = await login('student3', '1111');
    check('logout succeeds', (await api(tmp, 'POST', '/api/auth/logout')).status === 200);
    check('token invalid after logout (401)', (await api(tmp, 'GET', '/api/auth/me')).status === 401);
  } catch (e) {
    failed++;
    failures.push('exception: ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e));
    console.log('  EXCEPTION', e);
  } finally {
    server.kill();
  }

  console.log(`\nverify: ${passed} passed, ${failed} failed`);
  if (failed) { console.log('failures:', failures); process.exit(1); }
}

main();
