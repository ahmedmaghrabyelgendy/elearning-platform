// Mini e-learning platform API.
// Roles: student / teacher / admin. Auth: Bearer session token.
// Video: lessons play through a signed, expiring playback URL — the
// direct sample-video URL is NEVER exposed in any API response.
// Payments: a ledger with a provider stub (Paymob/Fawry are the
// production path — see README). Money in integer cents (EGP).
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const { db, transactionImmediate, nowStr } = require('./db');
const auth = require('./auth');
const { seed } = require('./seed');
const { signToken, verifyToken, TOKEN_TTL_SECONDS } = require('./streamToken');
const { buildCertificatePdf } = require('./certificatePdf');

const app = express();
app.use(express.json());
// Serve the frontend (styles.css, app.js, manage.js). Without this the
// pages load unstyled and login does nothing — the school-portal project
// shipped without it once and its CSS/JS 404'd. Never again.
app.use(express.static(path.join(__dirname, '..', 'public')));

const PORT = process.env.PORT || 3000;

// ---------- helpers ----------
function fmtEGP(cents) {
  return `${(cents / 100).toLocaleString('en-US')} ج.م`;
}

function intVal(v, name, { min = null, required = true } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required) throw Object.assign(new Error(`${name} is required`), { statusCode: 400 });
    return null;
  }
  const n = Number(v);
  if (!Number.isInteger(n)) throw Object.assign(new Error(`${name} must be an integer`), { statusCode: 400 });
  if (min !== null && n < min) throw Object.assign(new Error(`${name} must be >= ${min}`), { statusCode: 400 });
  return n;
}

// Progress for one enrollment: { completed, total, percent }.
function progressFor(enrollmentId) {
  const enr = db.prepare('SELECT course_id FROM enrollments WHERE id = ?').get(enrollmentId);
  if (!enr) return { completed: 0, total: 0, percent: 0 };
  const total = db.prepare('SELECT COUNT(*) AS n FROM lessons WHERE course_id = ?').get(enr.course_id).n;
  const completed = db.prepare(
    `SELECT COUNT(*) AS n FROM lesson_progress lp
     JOIN lessons l ON l.id = lp.lesson_id
     WHERE lp.enrollment_id = ? AND lp.status = 'completed' AND l.course_id = ?`
  ).get(enrollmentId, enr.course_id).n;
  return { completed, total, percent: total ? Math.round((completed / total) * 100) : 0 };
}

// If every lesson is done, the enrollment becomes completed.
function maybeCompleteEnrollment(enrollmentId) {
  const p = progressFor(enrollmentId);
  if (p.total > 0 && p.completed === p.total) {
    db.prepare("UPDATE enrollments SET status = 'completed' WHERE id = ? AND status = 'active'")
      .run(enrollmentId);
    return true;
  }
  return false;
}

// Active (usable) enrollment of a student in a course, or null.
function activeEnrollment(studentId, courseId) {
  return db.prepare(
    `SELECT * FROM enrollments WHERE student_id = ? AND course_id = ?
     AND status IN ('active', 'completed')`
  ).get(studentId, courseId);
}

function publicCourse(c, reqUser) {
  const teacher = db.prepare('SELECT name FROM users WHERE id = ?').get(c.teacher_id);
  const lessons = db.prepare('SELECT COUNT(*) AS n FROM lessons WHERE course_id = ?').get(c.id).n;
  const students = db.prepare(
    `SELECT COUNT(*) AS n FROM enrollments WHERE course_id = ? AND status IN ('active', 'completed')`
  ).get(c.id).n;
  const out = {
    ...c, teacher_name: teacher ? teacher.name : '',
    lessons_count: lessons, students_count: students,
    price_display: c.price_cents === 0 ? 'مجاني' : fmtEGP(c.price_cents),
  };
  delete out.video_url; // courses carry no video URL anyway; belt and braces
  if (reqUser && reqUser.role === 'student') {
    const enr = db.prepare(
      'SELECT * FROM enrollments WHERE student_id = ? AND course_id = ?').get(reqUser.id, c.id);
    if (enr) {
      out.enrollment = { id: enr.id, status: enr.status, ...progressFor(enr.id) };
      const pay = db.prepare('SELECT * FROM payments WHERE enrollment_id = ?').get(enr.id);
      if (pay) out.enrollment.payment = { id: pay.id, status: pay.status, method: pay.method, amount_cents: pay.amount_cents };
    }
  }
  return out;
}

// Course visibility: students see published only; a teacher sees their
// own courses (any status) + others' published; admin sees everything.
function canSeeCourse(course, user) {
  if (!course) return false;
  if (course.status === 'published') return true;
  if (user.role === 'admin') return true;
  if (user.role === 'teacher' && course.teacher_id === user.id) return true;
  return false;
}

// ---------- health ----------
app.get('/api/health', (req, res) => res.json({ ok: true }));

// ---------- auth ----------
app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: 'username and password required' });
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!user || !auth.verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ error: 'invalid credentials' });
  }
  const token = auth.createSession(user.id);
  res.json({
    token,
    user: { id: user.id, name: user.name, username: user.username, role: user.role },
  });
});

app.post('/api/auth/logout', auth.authMiddleware, (req, res) => {
  const token = (req.headers.authorization || '').slice(7);
  auth.deleteSession(token);
  res.json({ ok: true });
});

app.get('/api/auth/me', auth.authMiddleware, (req, res) => {
  res.json({ user: req.user });
});

// ---------- courses ----------
app.get('/api/courses', auth.authMiddleware, (req, res) => {
  const { category, level, q } = req.query;
  let courses = db.prepare('SELECT * FROM courses ORDER BY created_at DESC, id DESC').all();
  courses = courses.filter((c) => canSeeCourse(c, req.user));
  if (category) courses = courses.filter((c) => c.category === category);
  if (level) courses = courses.filter((c) => c.level === level);
  if (q) {
    const needle = String(q).trim();
    courses = courses.filter((c) => c.title.includes(needle) || c.description.includes(needle));
  }
  res.json({ courses: courses.map((c) => publicCourse(c, req.user)) });
});

app.get('/api/courses/:id', auth.authMiddleware, (req, res) => {
  const course = db.prepare('SELECT * FROM courses WHERE id = ?').get(req.params.id);
  if (!course || !canSeeCourse(course, req.user)) {
    // Students (and other teachers) get a 404 for drafts they may not
    // see — the draft's existence is not leaked.
    return res.status(404).json({ error: 'course not found' });
  }
  const out = publicCourse(course, req.user);
  // Lesson list: video URLs NEVER included — only a has_video flag.
  const lessons = db.prepare(
    'SELECT id, course_id, title, description, order_index, duration_seconds, is_free_preview FROM lessons WHERE course_id = ? ORDER BY order_index'
  ).all(course.id).map((l) => ({ ...l, has_video: true }));
  const enr = req.user.role === 'student'
    ? db.prepare('SELECT * FROM enrollments WHERE student_id = ? AND course_id = ?').get(req.user.id, course.id)
    : null;
  if (enr) {
    const prog = db.prepare('SELECT * FROM lesson_progress WHERE enrollment_id = ?').all(enr.id);
    const byLesson = Object.fromEntries(prog.map((p) => [p.lesson_id, p]));
    for (const l of lessons) {
      l.progress = byLesson[l.id] || null;
      // A lesson is playable when enrolled (active/completed) or it is
      // a free preview; pending-payment enrollments cannot play.
      l.playable = enr.status !== 'pending_payment' || l.is_free_preview === 1;
    }
  } else {
    for (const l of lessons) l.playable = l.is_free_preview === 1;
  }
  out.lessons = lessons;
  const quiz = db.prepare('SELECT id, course_id, title, pass_mark_percent FROM quizzes WHERE course_id = ?').get(course.id);
  out.quiz = quiz || null;
  if (enr) {
    const cert = db.prepare('SELECT * FROM certificates WHERE enrollment_id = ?').get(enr.id);
    out.certificate = cert || null;
  }
  res.json({ course: out });
});

app.post('/api/courses', auth.authMiddleware, auth.requireRole('teacher', 'admin'), (req, res) => {
  const b = req.body || {};
  const title = String(b.title || '').trim();
  if (!title) return res.status(400).json({ error: 'title is required' });
  const teacherId = req.user.role === 'admin' && b.teacher_id
    ? intVal(b.teacher_id, 'teacher_id') : req.user.id;
  const teacher = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'teacher'").get(teacherId);
  if (!teacher) return res.status(400).json({ error: 'teacher not found' });
  const row = db.prepare(
    `INSERT INTO courses (teacher_id, title, description, category, level, price_cents,
      status, cover_color) VALUES (?, ?, ?, ?, ?, ?, 'draft', ?)`
  ).run(
    teacherId, title, String(b.description || ''),
    String(b.category || ''), ['beginner', 'intermediate', 'advanced'].includes(b.level) ? b.level : 'beginner',
    intVal(b.price_cents, 'price_cents', { min: 0, required: false }) ?? 0,
    String(b.cover_color || '#4338CA'),
  );
  res.status(201).json({ course: publicCourse(db.prepare('SELECT * FROM courses WHERE id = ?').get(row.lastInsertRowid), req.user) });
});

app.put('/api/courses/:id', auth.authMiddleware, auth.requireRole('teacher', 'admin'), (req, res) => {
  const course = db.prepare('SELECT * FROM courses WHERE id = ?').get(req.params.id);
  if (!course) return res.status(404).json({ error: 'course not found' });
  if (req.user.role === 'teacher' && course.teacher_id !== req.user.id) {
    return res.status(403).json({ error: 'not your course' });
  }
  const b = req.body || {};
  const fields = {};
  if (b.title !== undefined) fields.title = String(b.title).trim();
  if (b.description !== undefined) fields.description = String(b.description);
  if (b.category !== undefined) fields.category = String(b.category);
  if (b.level !== undefined && ['beginner', 'intermediate', 'advanced'].includes(b.level)) fields.level = b.level;
  if (b.price_cents !== undefined) fields.price_cents = intVal(b.price_cents, 'price_cents', { min: 0 });
  if (b.cover_color !== undefined) fields.cover_color = String(b.cover_color);
  const keys = Object.keys(fields);
  if (!keys.length) return res.status(400).json({ error: 'nothing to update' });
  db.prepare(`UPDATE courses SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`)
    .run(...keys.map((k) => fields[k]), course.id);
  res.json({ course: publicCourse(db.prepare('SELECT * FROM courses WHERE id = ?').get(course.id), req.user) });
});

app.post('/api/courses/:id/publish', auth.authMiddleware, auth.requireRole('teacher', 'admin'), (req, res) => {
  const course = db.prepare('SELECT * FROM courses WHERE id = ?').get(req.params.id);
  if (!course) return res.status(404).json({ error: 'course not found' });
  if (req.user.role === 'teacher' && course.teacher_id !== req.user.id) {
    return res.status(403).json({ error: 'not your course' });
  }
  const lessons = db.prepare('SELECT COUNT(*) AS n FROM lessons WHERE course_id = ?').get(course.id).n;
  if (lessons === 0) return res.status(400).json({ error: 'add at least one lesson before publishing' });
  db.prepare("UPDATE courses SET status = 'published' WHERE id = ?").run(course.id);
  res.json({ course: publicCourse(db.prepare('SELECT * FROM courses WHERE id = ?').get(course.id), req.user) });
});

// Add a lesson (owner teacher or admin). The first lesson of a course
// is automatically the free preview unless is_free_preview is given.
app.post('/api/courses/:id/lessons', auth.authMiddleware, auth.requireRole('teacher', 'admin'), (req, res) => {
  const course = db.prepare('SELECT * FROM courses WHERE id = ?').get(req.params.id);
  if (!course) return res.status(404).json({ error: 'course not found' });
  if (req.user.role === 'teacher' && course.teacher_id !== req.user.id) {
    return res.status(403).json({ error: 'not your course' });
  }
  const b = req.body || {};
  const title = String(b.title || '').trim();
  const videoUrl = String(b.video_url || '').trim();
  if (!title || !videoUrl) return res.status(400).json({ error: 'title and video_url are required' });
  if (!/^https?:\/\//.test(videoUrl)) return res.status(400).json({ error: 'video_url must be a public http(s) URL' });
  const existing = db.prepare('SELECT COUNT(*) AS n FROM lessons WHERE course_id = ?').get(course.id).n;
  const row = db.prepare(
    `INSERT INTO lessons (course_id, title, description, order_index, duration_seconds,
      video_url, is_free_preview) VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    course.id, title, String(b.description || ''), existing,
    intVal(b.duration_seconds, 'duration_seconds', { min: 0, required: false }) ?? 0,
    videoUrl, b.is_free_preview !== undefined ? (b.is_free_preview ? 1 : 0) : (existing === 0 ? 1 : 0),
  );
  const lesson = db.prepare('SELECT id, course_id, title, description, order_index, duration_seconds, is_free_preview FROM lessons WHERE id = ?').get(row.lastInsertRowid);
  res.status(201).json({ lesson: { ...lesson, has_video: true } });
});

// Create or replace the course quiz (owner teacher or admin).
app.post('/api/courses/:id/quiz', auth.authMiddleware, auth.requireRole('teacher', 'admin'), (req, res) => {
  const course = db.prepare('SELECT * FROM courses WHERE id = ?').get(req.params.id);
  if (!course) return res.status(404).json({ error: 'course not found' });
  if (req.user.role === 'teacher' && course.teacher_id !== req.user.id) {
    return res.status(403).json({ error: 'not your course' });
  }
  const b = req.body || {};
  const questions = b.questions;
  if (!Array.isArray(questions) || !questions.length) {
    return res.status(400).json({ error: 'questions[] required' });
  }
  for (const [i, q] of questions.entries()) {
    if (!q.question_text || !Array.isArray(q.options) || q.options.length !== 4
        || !Number.isInteger(q.correct_index) || q.correct_index < 0 || q.correct_index > 3) {
      throw Object.assign(new Error(`question ${i + 1}: needs question_text, 4 options and correct_index 0-3`), { statusCode: 400 });
    }
  }
  const quiz = transactionImmediate(() => {
    const existing = db.prepare('SELECT * FROM quizzes WHERE course_id = ?').get(course.id);
    if (existing) {
      db.prepare('DELETE FROM quiz_questions WHERE quiz_id = ?').run(existing.id);
      db.prepare('DELETE FROM quizzes WHERE id = ?').run(existing.id);
    }
    const row = db.prepare('INSERT INTO quizzes (course_id, title, pass_mark_percent) VALUES (?, ?, ?)')
      .run(course.id, String(b.title || `اختبار ${course.title}`),
        intVal(b.pass_mark_percent, 'pass_mark_percent', { min: 0, required: false }) ?? 70);
    const ins = db.prepare('INSERT INTO quiz_questions (quiz_id, question_text, options_json, correct_index) VALUES (?, ?, ?, ?)');
    for (const q of questions) {
      ins.run(row.lastInsertRowid, String(q.question_text), JSON.stringify(q.options), q.correct_index);
    }
    return db.prepare('SELECT id, course_id, title, pass_mark_percent FROM quizzes WHERE id = ?').get(row.lastInsertRowid);
  });
  res.status(201).json({ quiz });
});

// ---------- enrollment + payments ----------
app.post('/api/courses/:id/enroll', auth.authMiddleware, auth.requireRole('student'), (req, res) => {
  const course = db.prepare('SELECT * FROM courses WHERE id = ?').get(req.params.id);
  if (!course || course.status !== 'published') {
    return res.status(404).json({ error: 'course not found' });
  }
  const b = req.body || {};
  const key = b.idempotency_key ? String(b.idempotency_key) : `enr-${req.user.id}-${course.id}`;
  const method = b.method === 'fawry_stub' ? 'fawry_stub' : 'paymob_stub';

  const result = transactionImmediate(() => {
    // Idempotency first: a retry with the same key returns the original
    // enrollment + payment, never a duplicate.
    if (b.idempotency_key) {
      const priorPay = db.prepare('SELECT * FROM payments WHERE idempotency_key = ?').get(key);
      if (priorPay) {
        const enr = db.prepare('SELECT * FROM enrollments WHERE id = ?').get(priorPay.enrollment_id);
        return { enrollment: enr, payment: priorPay, deduped: true };
      }
    }
    const existing = db.prepare(
      'SELECT * FROM enrollments WHERE student_id = ? AND course_id = ?').get(req.user.id, course.id);
    if (existing) {
      const pay = db.prepare('SELECT * FROM payments WHERE enrollment_id = ?').get(existing.id);
      return { enrollment: existing, payment: pay, deduped: true };
    }
    const isFree = course.price_cents === 0;
    const enrId = db.prepare(
      "INSERT INTO enrollments (student_id, course_id, status) VALUES (?, ?, ?)"
    ).run(req.user.id, course.id, isFree ? 'active' : 'pending_payment').lastInsertRowid;
    const payId = db.prepare(
      `INSERT INTO payments (enrollment_id, amount_cents, method, status, provider_ref,
        idempotency_key) VALUES (?, ?, ?, ?, ?, ?)`
    ).run(enrId, course.price_cents, isFree ? 'free' : method,
      isFree ? 'paid' : 'pending', isFree ? 'free' : null, key).lastInsertRowid;
    return {
      enrollment: db.prepare('SELECT * FROM enrollments WHERE id = ?').get(enrId),
      payment: db.prepare('SELECT * FROM payments WHERE id = ?').get(payId),
      deduped: false,
    };
  });
  res.status(201).json({ ...result, enrollment: { ...result.enrollment, ...progressFor(result.enrollment.id) } });
});

app.get('/api/enrollments', auth.authMiddleware, auth.requireRole('student'), (req, res) => {
  const rows = db.prepare(
    `SELECT e.*, c.title AS course_title, c.category, c.cover_color, c.price_cents
     FROM enrollments e JOIN courses c ON c.id = e.course_id
     WHERE e.student_id = ? ORDER BY e.enrolled_at DESC, e.id DESC`
  ).all(req.user.id);
  res.json({
    enrollments: rows.map((e) => {
      const p = progressFor(e.id);
      const pay = db.prepare('SELECT * FROM payments WHERE enrollment_id = ?').get(e.id);
      const cert = db.prepare('SELECT * FROM certificates WHERE enrollment_id = ?').get(e.id);
      return { ...e, ...p, payment: pay || null, certificate: cert || null };
    }),
  });
});

app.get('/api/enrollments/:id', auth.authMiddleware, (req, res) => {
  const enr = db.prepare(
    `SELECT e.*, c.title AS course_title, c.category, c.cover_color
     FROM enrollments e JOIN courses c ON c.id = e.course_id WHERE e.id = ?`
  ).get(req.params.id);
  if (!enr) return res.status(404).json({ error: 'enrollment not found' });
  if (req.user.role === 'student' && enr.student_id !== req.user.id) {
    return res.status(403).json({ error: 'not your enrollment' });
  }
  if (req.user.role === 'teacher') {
    const course = db.prepare('SELECT teacher_id FROM courses WHERE id = ?').get(enr.course_id);
    if (!course || course.teacher_id !== req.user.id) {
      return res.status(403).json({ error: 'not your course' });
    }
  }
  const pay = db.prepare('SELECT * FROM payments WHERE enrollment_id = ?').get(enr.id);
  const cert = db.prepare('SELECT * FROM certificates WHERE enrollment_id = ?').get(enr.id);
  res.json({ enrollment: { ...enr, ...progressFor(enr.id), payment: pay || null, certificate: cert || null } });
});

// Provider stub: stands in for the real Paymob/Fawry webhook. Marks the
// payment paid and activates the enrollment. Idempotent — calling it
// twice returns the same paid state.
app.post('/api/payments/:paymentId/simulate-callback', auth.authMiddleware, (req, res) => {
  const pay = db.prepare('SELECT * FROM payments WHERE id = ?').get(req.params.paymentId);
  if (!pay) return res.status(404).json({ error: 'payment not found' });
  const enr = db.prepare('SELECT * FROM enrollments WHERE id = ?').get(pay.enrollment_id);
  if (req.user.role === 'student' && enr.student_id !== req.user.id) {
    return res.status(403).json({ error: 'not your payment' });
  }
  if (pay.status === 'paid') {
    return res.json({ payment: pay, enrollment: enr, deduped: true });
  }
  if (pay.status !== 'pending') return res.status(400).json({ error: `payment is ${pay.status}` });
  transactionImmediate(() => {
    db.prepare("UPDATE payments SET status = 'paid', provider_ref = ? WHERE id = ?")
      .run(`stub_${pay.method}_${Date.now()}`, pay.id);
    db.prepare("UPDATE enrollments SET status = 'active' WHERE id = ? AND status = 'pending_payment'")
      .run(enr.id);
  });
  res.json({
    payment: db.prepare('SELECT * FROM payments WHERE id = ?').get(pay.id),
    enrollment: db.prepare('SELECT * FROM enrollments WHERE id = ?').get(enr.id),
  });
});

// ---------- video: signed playback + Range streaming ----------
// The direct sample-video URL is never in any response; the frontend
// only ever sees /api/stream/:lessonId?token=...
app.get('/api/lessons/:id/playback-token', auth.authMiddleware, (req, res) => {
  const lesson = db.prepare('SELECT * FROM lessons WHERE id = ?').get(req.params.id);
  if (!lesson) return res.status(404).json({ error: 'lesson not found' });
  const course = db.prepare('SELECT * FROM courses WHERE id = ?').get(lesson.course_id);
  if (!course || !canSeeCourse(course, req.user)) {
    return res.status(404).json({ error: 'lesson not found' });
  }
  // Free previews play for anyone who can see the course. Other lessons
  // need an active/completed enrollment (students); teachers of the
  // course and admins may preview any lesson.
  let allowed = lesson.is_free_preview === 1;
  if (req.user.role === 'admin') allowed = true;
  if (req.user.role === 'teacher' && course.teacher_id === req.user.id) allowed = true;
  if (req.user.role === 'student') {
    if (activeEnrollment(req.user.id, course.id)) allowed = true;
  }
  if (!allowed) return res.status(403).json({ error: 'not enrolled in this course' });
  const token = signToken(lesson.id, req.user.id);
  res.json({
    stream_url: `/api/stream/${lesson.id}?token=${token}`,
    expires_in_seconds: TOKEN_TTL_SECONDS,
  });
});

app.get('/api/stream/:lessonId', async (req, res) => {
  const parsed = verifyToken(req.query.token);
  if (!parsed) return res.status(401).json({ error: 'invalid or expired playback token' });
  const lessonId = Number(req.params.lessonId);
  if (parsed.lessonId !== lessonId) return res.status(401).json({ error: 'token does not match this lesson' });
  const lesson = db.prepare('SELECT * FROM lessons WHERE id = ?').get(lessonId);
  if (!lesson) return res.status(404).json({ error: 'lesson not found' });
  // Re-check access at stream time: the token alone is not enough —
  // enrollment must still be active (or the lesson a free preview).
  let allowed = lesson.is_free_preview === 1;
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(parsed.studentId);
  if (!user) return res.status(401).json({ error: 'unknown student' });
  if (user.role === 'admin') allowed = true;
  const course = db.prepare('SELECT * FROM courses WHERE id = ?').get(lesson.course_id);
  if (user.role === 'teacher' && course && course.teacher_id === user.id) allowed = true;
  if (user.role === 'student' && activeEnrollment(user.id, lesson.course_id)) allowed = true;
  if (!allowed) return res.status(403).json({ error: 'not enrolled in this course' });

  // Proxy the upstream sample video with Range passthrough, so the
  // browser can seek. No video bytes leave without a valid token.
  try {
    const headers = {};
    if (req.headers.range) headers.Range = req.headers.range;
    const upstream = await fetch(lesson.video_url, { headers });
    if (!upstream.ok && upstream.status !== 206) {
      return res.status(502).json({ error: `upstream video unavailable (${upstream.status})` });
    }
    res.status(upstream.status);
    const ct = upstream.headers.get('content-type');
    if (ct) res.set('Content-Type', ct);
    const cl = upstream.headers.get('content-length');
    if (cl) res.set('Content-Length', cl);
    const cr = upstream.headers.get('content-range');
    if (cr) res.set('Content-Range', cr);
    res.set('Accept-Ranges', 'bytes');
    res.set('Cache-Control', 'no-store');
    Readable.fromWeb(upstream.body).pipe(res);
  } catch (e) {
    res.status(502).json({ error: 'upstream video unavailable' });
  }
});

// ---------- progress ----------
function enrollmentForStudent(enrollmentId, studentId) {
  const enr = db.prepare('SELECT * FROM enrollments WHERE id = ?').get(enrollmentId);
  if (!enr) return null;
  if (enr.student_id !== studentId) return null;
  return enr;
}

app.post('/api/progress/heartbeat', auth.authMiddleware, auth.requireRole('student'), (req, res) => {
  const b = req.body || {};
  const enrollmentId = intVal(b.enrollment_id, 'enrollment_id');
  const lessonId = intVal(b.lesson_id, 'lesson_id');
  const position = intVal(b.position_seconds, 'position_seconds', { min: 0 });
  const enr = enrollmentForStudent(enrollmentId, req.user.id);
  if (!enr) return res.status(404).json({ error: 'enrollment not found' });
  if (enr.status === 'pending_payment') {
    return res.status(403).json({ error: 'enrollment not active — payment pending' });
  }
  const lesson = db.prepare('SELECT * FROM lessons WHERE id = ? AND course_id = ?')
    .get(lessonId, enr.course_id);
  if (!lesson) return res.status(400).json({ error: 'lesson does not belong to this enrollment' });
  const completed = lesson.duration_seconds > 0 && position >= Math.ceil(lesson.duration_seconds * 0.9);
  transactionImmediate(() => {
    const existing = db.prepare(
      'SELECT * FROM lesson_progress WHERE enrollment_id = ? AND lesson_id = ?').get(enrollmentId, lessonId);
    if (existing) {
      if (existing.status !== 'completed') {
        db.prepare(
          `UPDATE lesson_progress SET status = ?, last_position_seconds = ?,
           completed_at = ?, updated_at = ? WHERE id = ?`
        ).run(completed ? 'completed' : 'started', position,
          completed ? nowStr() : null, nowStr(), existing.id);
      } else {
        db.prepare('UPDATE lesson_progress SET last_position_seconds = ?, updated_at = ? WHERE id = ?')
          .run(position, nowStr(), existing.id);
      }
    } else {
      db.prepare(
        `INSERT INTO lesson_progress (enrollment_id, lesson_id, status, last_position_seconds,
          completed_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(enrollmentId, lessonId, completed ? 'completed' : 'started', position,
        completed ? nowStr() : null, nowStr());
    }
    maybeCompleteEnrollment(enrollmentId);
  });
  const p = progressFor(enrollmentId);
  const enrNow = db.prepare('SELECT status FROM enrollments WHERE id = ?').get(enrollmentId);
  res.json({ progress_percent: p.percent, completed_lessons: p.completed, total_lessons: p.total, lesson_completed: completed, enrollment_status: enrNow.status });
});

app.post('/api/progress/complete', auth.authMiddleware, auth.requireRole('student'), (req, res) => {
  const b = req.body || {};
  const enrollmentId = intVal(b.enrollment_id, 'enrollment_id');
  const lessonId = intVal(b.lesson_id, 'lesson_id');
  const enr = enrollmentForStudent(enrollmentId, req.user.id);
  if (!enr) return res.status(404).json({ error: 'enrollment not found' });
  if (enr.status === 'pending_payment') {
    return res.status(403).json({ error: 'enrollment not active — payment pending' });
  }
  const lesson = db.prepare('SELECT * FROM lessons WHERE id = ? AND course_id = ?')
    .get(lessonId, enr.course_id);
  if (!lesson) return res.status(400).json({ error: 'lesson does not belong to this enrollment' });
  transactionImmediate(() => {
    db.prepare(
      `INSERT INTO lesson_progress (enrollment_id, lesson_id, status, last_position_seconds,
        completed_at, updated_at) VALUES (?, ?, 'completed', ?, ?, ?)
       ON CONFLICT(enrollment_id, lesson_id) DO UPDATE SET status = 'completed',
        last_position_seconds = excluded.last_position_seconds,
        completed_at = excluded.completed_at, updated_at = excluded.updated_at`
    ).run(enrollmentId, lessonId, lesson.duration_seconds, nowStr(), nowStr());
    maybeCompleteEnrollment(enrollmentId);
  });
  const p = progressFor(enrollmentId);
  const enrNow = db.prepare('SELECT status FROM enrollments WHERE id = ?').get(enrollmentId);
  res.json({ progress_percent: p.percent, completed_lessons: p.completed, total_lessons: p.total, enrollment_status: enrNow.status });
});

// ---------- quizzes ----------
app.get('/api/quizzes/:courseId', auth.authMiddleware, (req, res) => {
  const course = db.prepare('SELECT * FROM courses WHERE id = ?').get(req.params.courseId);
  if (!course || !canSeeCourse(course, req.user)) {
    return res.status(404).json({ error: 'course not found' });
  }
  const quiz = db.prepare('SELECT id, course_id, title, pass_mark_percent FROM quizzes WHERE course_id = ?')
    .get(course.id);
  if (!quiz) return res.status(404).json({ error: 'no quiz for this course' });
  // Students must be enrolled to take the quiz; teachers/admins may view it.
  if (req.user.role === 'student' && !activeEnrollment(req.user.id, course.id)) {
    return res.status(403).json({ error: 'not enrolled in this course' });
  }
  const questions = db.prepare(
    'SELECT id, question_text, options_json FROM quiz_questions WHERE quiz_id = ? ORDER BY id'
  ).all(quiz.id).map((q) => ({ id: q.id, question_text: q.question_text, options: JSON.parse(q.options_json) }));
  res.json({ quiz: { ...quiz, questions } });
});

app.post('/api/quizzes/:courseId/submit', auth.authMiddleware, auth.requireRole('student'), (req, res) => {
  const course = db.prepare('SELECT * FROM courses WHERE id = ?').get(req.params.courseId);
  if (!course || course.status !== 'published') {
    return res.status(404).json({ error: 'course not found' });
  }
  const enr = activeEnrollment(req.user.id, course.id);
  if (!enr) return res.status(403).json({ error: 'not enrolled in this course' });
  const quiz = db.prepare('SELECT * FROM quizzes WHERE course_id = ?').get(course.id);
  if (!quiz) return res.status(404).json({ error: 'no quiz for this course' });
  const answers = (req.body || {}).answers;
  const questions = db.prepare('SELECT * FROM quiz_questions WHERE quiz_id = ? ORDER BY id').all(quiz.id);
  if (!Array.isArray(answers) || answers.length !== questions.length) {
    return res.status(400).json({ error: `answers[] must have ${questions.length} entries` });
  }
  let correct = 0;
  questions.forEach((q, i) => { if (Number(answers[i]) === q.correct_index) correct++; });
  const score = Math.round((correct / questions.length) * 100);
  const passed = score >= quiz.pass_mark_percent ? 1 : 0;
  const row = db.prepare(
    `INSERT INTO quiz_attempts (enrollment_id, quiz_id, score_percent, passed, answers_json)
     VALUES (?, ?, ?, ?, ?)`
  ).run(enr.id, quiz.id, score, passed, JSON.stringify(answers));
  res.json({
    attempt_id: row.lastInsertRowid, score_percent: score,
    correct_count: correct, total_questions: questions.length,
    passed: Boolean(passed), pass_mark_percent: quiz.pass_mark_percent,
  });
});

app.get('/api/quizzes/:courseId/attempts', auth.authMiddleware, (req, res) => {
  const course = db.prepare('SELECT * FROM courses WHERE id = ?').get(req.params.courseId);
  if (!course || !canSeeCourse(course, req.user)) {
    return res.status(404).json({ error: 'course not found' });
  }
  const quiz = db.prepare('SELECT * FROM quizzes WHERE course_id = ?').get(course.id);
  if (!quiz) return res.status(404).json({ error: 'no quiz for this course' });
  let attempts;
  if (req.user.role === 'student') {
    const enr = db.prepare('SELECT * FROM enrollments WHERE student_id = ? AND course_id = ?')
      .get(req.user.id, course.id);
    attempts = enr ? db.prepare(
      'SELECT * FROM quiz_attempts WHERE enrollment_id = ? ORDER BY submitted_at DESC, id DESC').all(enr.id) : [];
  } else if (req.user.role === 'teacher') {
    if (course.teacher_id !== req.user.id) return res.status(403).json({ error: 'not your course' });
    attempts = db.prepare(
      `SELECT a.*, u.name AS student_name FROM quiz_attempts a
       JOIN enrollments e ON e.id = a.enrollment_id JOIN users u ON u.id = e.student_id
       WHERE a.quiz_id = ? ORDER BY a.submitted_at DESC, a.id DESC`).all(quiz.id);
  } else {
    attempts = db.prepare(
      `SELECT a.*, u.name AS student_name FROM quiz_attempts a
       JOIN enrollments e ON e.id = a.enrollment_id JOIN users u ON u.id = e.student_id
       WHERE a.quiz_id = ? ORDER BY a.submitted_at DESC, a.id DESC`).all(quiz.id);
  }
  res.json({ attempts });
});

// ---------- certificates ----------
function makeVerificationCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do {
    code = 'LEARN-2026-' + Array.from({ length: 4 }, () => chars[crypto.randomInt(chars.length)]).join('');
  } while (db.prepare('SELECT 1 FROM certificates WHERE verification_code = ?').get(code));
  return code;
}

app.post('/api/certificates/:enrollmentId/issue', auth.authMiddleware, auth.requireRole('student'), (req, res) => {
  const enr = enrollmentForStudent(req.params.enrollmentId, req.user.id);
  if (!enr) return res.status(404).json({ error: 'enrollment not found' });
  const existing = db.prepare('SELECT * FROM certificates WHERE enrollment_id = ?').get(enr.id);
  if (existing) return res.json({ certificate: existing, deduped: true });
  if (enr.status !== 'completed') {
    return res.status(400).json({ error: 'course not completed yet — finish all lessons first' });
  }
  const quiz = db.prepare('SELECT * FROM quizzes WHERE course_id = ?').get(enr.course_id);
  const passed = quiz ? db.prepare(
    'SELECT * FROM quiz_attempts WHERE enrollment_id = ? AND quiz_id = ? AND passed = 1 ORDER BY submitted_at DESC LIMIT 1'
  ).get(enr.id, quiz.id) : null;
  if (!passed) {
    return res.status(400).json({ error: 'quiz not passed yet — pass the quiz (70%+) first' });
  }
  const cert = transactionImmediate(() => {
    const row = db.prepare('INSERT INTO certificates (enrollment_id, verification_code) VALUES (?, ?)')
      .run(enr.id, makeVerificationCode());
    return db.prepare('SELECT * FROM certificates WHERE id = ?').get(row.lastInsertRowid);
  });
  res.status(201).json({ certificate: cert });
});

app.get('/api/certificates/:id', auth.authMiddleware, async (req, res) => {
  const cert = db.prepare(
    `SELECT cert.*, e.student_id, e.course_id FROM certificates cert
     JOIN enrollments e ON e.id = cert.enrollment_id WHERE cert.id = ?`
  ).get(req.params.id);
  if (!cert) return res.status(404).json({ error: 'certificate not found' });
  const course = db.prepare('SELECT * FROM courses WHERE id = ?').get(cert.course_id);
  const allowed = req.user.role === 'admin'
    || (req.user.role === 'student' && cert.student_id === req.user.id)
    || (req.user.role === 'teacher' && course && course.teacher_id === req.user.id);
  if (!allowed) return res.status(403).json({ error: 'not your certificate' });
  const student = db.prepare('SELECT name FROM users WHERE id = ?').get(cert.student_id);
  const pdf = await buildCertificatePdf({
    studentName: student.name, courseTitle: course.title,
    code: cert.verification_code, issuedAt: cert.issued_at,
  });
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `attachment; filename="certificate-${cert.verification_code}.pdf"`);
  res.send(pdf);
});

// Public verification — no login needed.
app.get('/api/certificates/verify/:code', (req, res) => {
  const cert = db.prepare(
    `SELECT cert.*, e.student_id, e.course_id, u.name AS student_name,
            c.title AS course_title
     FROM certificates cert
     JOIN enrollments e ON e.id = cert.enrollment_id
     JOIN users u ON u.id = e.student_id
     JOIN courses c ON c.id = e.course_id
     WHERE cert.verification_code = ?`
  ).get(req.params.code);
  if (!cert) return res.status(404).json({ error: 'certificate not found' });
  res.json({
    certificate: {
      verification_code: cert.verification_code,
      student_name: cert.student_name, course_title: cert.course_title,
      issued_at: cert.issued_at,
    },
  });
});

// ---------- forum ----------
function forumAccess(courseId, user) {
  const course = db.prepare('SELECT * FROM courses WHERE id = ?').get(courseId);
  if (!course) return { error: 404 };
  if (user.role === 'admin') return { course };
  if (user.role === 'teacher' && course.teacher_id === user.id) return { course };
  if (user.role === 'student' && activeEnrollment(user.id, courseId)) return { course };
  return { error: 403 };
}

app.get('/api/courses/:id/forum', auth.authMiddleware, (req, res) => {
  const { course, error } = forumAccess(req.params.id, req.user);
  if (error) return res.status(error).json({ error: error === 403 ? 'not enrolled in this course' : 'course not found' });
  const threads = db.prepare(
    `SELECT t.*, u.name AS author_name,
            (SELECT COUNT(*) FROM forum_posts p WHERE p.thread_id = t.id) AS posts_count,
            (SELECT COUNT(*) FROM forum_posts p WHERE p.thread_id = t.id AND p.is_accepted_answer = 1) AS has_accepted_answer
     FROM forum_threads t JOIN users u ON u.id = t.author_id
     WHERE t.course_id = ? ORDER BY t.created_at DESC, t.id DESC`
  ).all(course.id);
  res.json({ threads });
});

app.post('/api/courses/:id/forum', auth.authMiddleware, (req, res) => {
  const { course, error } = forumAccess(req.params.id, req.user);
  if (error) return res.status(error).json({ error: error === 403 ? 'not enrolled in this course' : 'course not found' });
  const b = req.body || {};
  const title = String(b.title || '').trim();
  const body = String(b.body || '').trim();
  if (!title || !body) return res.status(400).json({ error: 'title and body are required' });
  const row = db.prepare('INSERT INTO forum_threads (course_id, author_id, title) VALUES (?, ?, ?)')
    .run(course.id, req.user.id, title);
  db.prepare('INSERT INTO forum_posts (thread_id, author_id, body) VALUES (?, ?, ?)')
    .run(row.lastInsertRowid, req.user.id, body);
  res.status(201).json({ thread: db.prepare('SELECT * FROM forum_threads WHERE id = ?').get(row.lastInsertRowid) });
});

app.get('/api/forum/:threadId', auth.authMiddleware, (req, res) => {
  const thread = db.prepare('SELECT * FROM forum_threads WHERE id = ?').get(req.params.threadId);
  if (!thread) return res.status(404).json({ error: 'thread not found' });
  const { error } = forumAccess(thread.course_id, req.user);
  if (error) return res.status(error).json({ error: error === 403 ? 'not enrolled in this course' : 'course not found' });
  const posts = db.prepare(
    `SELECT p.*, u.name AS author_name, u.role AS author_role FROM forum_posts p
     JOIN users u ON u.id = p.author_id WHERE p.thread_id = ? ORDER BY p.created_at, p.id`
  ).all(thread.id);
  res.json({ thread, posts });
});

app.post('/api/forum/:threadId/posts', auth.authMiddleware, (req, res) => {
  const thread = db.prepare('SELECT * FROM forum_threads WHERE id = ?').get(req.params.threadId);
  if (!thread) return res.status(404).json({ error: 'thread not found' });
  const { error } = forumAccess(thread.course_id, req.user);
  if (error) return res.status(error).json({ error: error === 403 ? 'not enrolled in this course' : 'course not found' });
  const body = String((req.body || {}).body || '').trim();
  if (!body) return res.status(400).json({ error: 'body is required' });
  const row = db.prepare('INSERT INTO forum_posts (thread_id, author_id, body) VALUES (?, ?, ?)')
    .run(thread.id, req.user.id, body);
  res.status(201).json({ post: db.prepare('SELECT * FROM forum_posts WHERE id = ?').get(row.lastInsertRowid) });
});

app.post('/api/forum/posts/:postId/accept', auth.authMiddleware, auth.requireRole('teacher', 'admin'), (req, res) => {
  const post = db.prepare('SELECT * FROM forum_posts WHERE id = ?').get(req.params.postId);
  if (!post) return res.status(404).json({ error: 'post not found' });
  const thread = db.prepare('SELECT * FROM forum_threads WHERE id = ?').get(post.thread_id);
  const course = db.prepare('SELECT * FROM courses WHERE id = ?').get(thread.course_id);
  if (req.user.role === 'teacher' && course.teacher_id !== req.user.id) {
    return res.status(403).json({ error: 'only the course teacher can accept an answer' });
  }
  transactionImmediate(() => {
    db.prepare('UPDATE forum_posts SET is_accepted_answer = 0 WHERE thread_id = ?').run(thread.id);
    db.prepare('UPDATE forum_posts SET is_accepted_answer = 1 WHERE id = ?').run(post.id);
  });
  res.json({ post: db.prepare('SELECT * FROM forum_posts WHERE id = ?').get(post.id) });
});

// ---------- dashboards ----------
app.get('/api/admin/dashboard', auth.authMiddleware, auth.requireRole('admin'), (req, res) => {
  const students = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'student'").get().n;
  const teachers = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'teacher'").get().n;
  const courses = db.prepare('SELECT COUNT(*) AS n FROM courses').get().n;
  const enrollments = db.prepare('SELECT COUNT(*) AS n FROM enrollments').get().n;
  const revenueCents = db.prepare("SELECT COALESCE(SUM(amount_cents), 0) AS t FROM payments WHERE status = 'paid'").get().t;
  const pendingPayments = db.prepare("SELECT COUNT(*) AS n FROM payments WHERE status = 'pending'").get().n;
  const certificates = db.prepare('SELECT COUNT(*) AS n FROM certificates').get().n;
  res.json({ students, teachers, courses, enrollments, revenue_cents: revenueCents, revenue_display: fmtEGP(revenueCents), pending_payments: pendingPayments, certificates });
});

app.get('/api/teacher/dashboard', auth.authMiddleware, auth.requireRole('teacher'), (req, res) => {
  const courses = db.prepare('SELECT * FROM courses WHERE teacher_id = ? ORDER BY created_at DESC, id DESC').all(req.user.id);
  const out = courses.map((c) => {
    const students = db.prepare(
      "SELECT COUNT(*) AS n FROM enrollments WHERE course_id = ? AND status IN ('active', 'completed')"
    ).get(c.id).n;
    const completions = db.prepare(
      "SELECT COUNT(*) AS n FROM enrollments WHERE course_id = ? AND status = 'completed'"
    ).get(c.id).n;
    const revenue = db.prepare(
      `SELECT COALESCE(SUM(p.amount_cents), 0) AS t FROM payments p
       JOIN enrollments e ON e.id = p.enrollment_id
       WHERE e.course_id = ? AND p.status = 'paid'`
    ).get(c.id).t;
    return { ...publicCourse(c, req.user), students_count: students, completions, revenue_cents: revenue };
  });
  res.json({ courses: out });
});

// ---------- static pages ----------
app.get('/', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));
app.get('/manage', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'manage.html')));

// ---------- errors ----------
app.use((err, req, res, next) => {
  console.error(err);
  res.status(err.statusCode || 500).json({ error: err.message || 'internal error' });
});

// ---------- start ----------
const summary = seed();
if (require.main === module) {
  app.listen(PORT, () => {
    if (summary) {
      console.log(`Seeded ${summary.users} users, ${summary.courses} courses, ${summary.lessons} lessons, ${summary.quizzes} quizzes, ${summary.enrollments} enrollments, ${summary.payments} payments, ${summary.threads} forum threads.`);
    }
    console.log(`E-learning platform running on http://localhost:${PORT} — manage: /manage`);
  });
}

module.exports = { app };
