// Seed: runs only on an empty DB (no users yet), so it is idempotent —
// re-running the server never duplicates anything.
// Demo logins (demo-only): admin/1234, teacher/2222, teacher2/2222,
// student/1111, student2/1111, student3/1111.
//
// Lesson videos are freely playable public sample MP4s (W3C + test-videos
// hosts, verified reachable). Their duration_seconds are the clips' real
// lengths — in production the teacher uploads real lesson videos with
// real durations. The direct URLs live ONLY here, never in API responses.
const { db, transactionImmediate, nowStr } = require('./db');
const { hashPassword } = require('./auth');
const crypto = require('crypto');

const V_BBB_MOVIE = 'https://media.w3.org/2010/05/bunny/movie.mp4'; // 596s
const V_SINTEL = 'https://media.w3.org/2010/05/sintel/trailer.mp4'; // 52s
const V_BBB10 = 'https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/720/Big_Buck_Bunny_720_10s_1MB.mp4'; // 10s
const V_JELLY = 'https://test-videos.co.uk/vids/jellyfish/mp4/h264/720/Jellyfish_720_10s_1MB.mp4'; // 10s
const V_SINTEL10 = 'https://test-videos.co.uk/vids/sintel/mp4/h264/720/Sintel_720_10s_1MB.mp4'; // 10s
const V_FLOWER = 'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4'; // 5s

function seed() {
  if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n > 0) return null;
  const ts = nowStr();

  return transactionImmediate(() => {
    const addUser = db.prepare(
      'INSERT INTO users (username, password_hash, name, role, created_at) VALUES (?, ?, ?, ?, ?)');
    const adminId = addUser.run('admin', hashPassword('1234'), 'مدير المنصة', 'admin', ts).lastInsertRowid;
    const t1 = addUser.run('teacher', hashPassword('2222'), 'أ. أحمد حسن', 'teacher', ts).lastInsertRowid;
    const t2 = addUser.run('teacher2', hashPassword('2222'), 'أ. سارة علي', 'teacher', ts).lastInsertRowid;
    const s1 = addUser.run('student', hashPassword('1111'), 'محمد إبراهيم', 'student', ts).lastInsertRowid;
    const s2 = addUser.run('student2', hashPassword('1111'), 'فاطمة أحمد', 'student', ts).lastInsertRowid;
    const s3 = addUser.run('student3', hashPassword('1111'), 'عمر خالد', 'student', ts).lastInsertRowid;

    const addCourse = db.prepare(
      `INSERT INTO courses (teacher_id, title, description, category, level, price_cents,
        status, cover_color, created_at) VALUES (?, ?, ?, ?, ?, ?, 'published', ?, ?)`);
    const addLesson = db.prepare(
      `INSERT INTO lessons (course_id, title, description, order_index, duration_seconds,
        video_url, is_free_preview) VALUES (?, ?, ?, ?, ?, ?, ?)`);
    const addQuiz = db.prepare(
      'INSERT INTO quizzes (course_id, title, pass_mark_percent) VALUES (?, ?, 70)');
    const addQ = db.prepare(
      'INSERT INTO quiz_questions (quiz_id, question_text, options_json, correct_index) VALUES (?, ?, ?, ?)');

    function course(teacherId, title, desc, cat, level, price, color, lessons, quizTitle, questions) {
      const id = addCourse.run(teacherId, title, desc, cat, level, price, color, ts).lastInsertRowid;
      lessons.forEach(([t, d, dur, url], i) => {
        addLesson.run(id, t, d, i, dur, url, i === 0 ? 1 : 0);
      });
      const quizId = addQuiz.run(id, quizTitle).lastInsertRowid;
      for (const [q, opts, correct] of questions) {
        addQ.run(quizId, q, JSON.stringify(opts), correct);
      }
      return id;
    }

    // Course 1 — programming, paid 500 EGP, teacher 1, 5 lessons.
    const c1 = course(t1,
      'أساسيات البرمجة بلغة بايثون',
      'ابدأ رحلتك في عالم البرمجة من الصفر: المتغيرات، الشروط، الحلقات، والدوال — بأمثلة عملية خطوة بخطوة.',
      'برمجة', 'beginner', 50000, '#4338CA',
      [
        ['مقدمة: ما هي البرمجة؟', 'لماذا بايثون؟ وكيف تفكر كمبرمج.', 596, V_BBB_MOVIE],
        ['المتغيرات وأنواع البيانات', 'الأرقام والنصوص والقوائم.', 52, V_SINTEL],
        ['الشروط واتخاذ القرار', 'if و else بأمثلة من الحياة اليومية.', 10, V_BBB10],
        ['الحلقات التكرارية', 'for و while وتكرار المهام.', 10, V_JELLY],
        ['الدوال: اكتب كوداً نظيفاً', 'تعريف الدوال وإعادة استخدامها.', 10, V_SINTEL10],
      ],
      'اختبار أساسيات بايثون',
      [
        ['ما ناتج print(2 + 3) في بايثون؟', ['5', '23', '6', 'خطأ'], 0],
        ['أي كلمة مفتاحية تُستخدم لتعريف دالة؟', ['func', 'def', 'function', 'define'], 1],
        ['أي مما يلي نوع بيانات نصي؟', ['42', '"مرحبا"', 'True', '[1, 2]'], 1],
        ['ماذا تفعل الحلقة for؟', ['توقف البرنامج', 'تكرر تنفيذ كتلة من الكود', 'تحذف المتغيرات', 'تطبع فقط'], 1],
        ['أي رمز يبدأ تعليقاً في بايثون؟', ['//', '#', '<!--', '/*'], 1],
      ]);

    // Course 2 — design, FREE, teacher 2, 4 lessons.
    const c2 = course(t2,
      'تصميم واجهات المستخدم UI/UX',
      'تعلّم مبادئ تصميم الواجهات وتجربة المستخدم: الألوان، التباعد، والتسلسل البصري.',
      'تصميم', 'beginner', 0, '#0F766E',
      [
        ['ما هو تصميم الواجهات؟', 'الفرق بين UI و UX.', 5, V_FLOWER],
        ['نظرية الألوان', 'اختيار لوحة ألوان متناسقة.', 10, V_BBB10],
        ['التباعد والمحاذاة', 'كيف تجعل التصميم مريحاً للعين.', 52, V_SINTEL],
        ['مشروع: صمم صفحة هبوط', 'تطبيق عملي لكل ما تعلمته.', 596, V_BBB_MOVIE],
      ],
      'اختبار مبادئ التصميم',
      [
        ['ما الفرق الأساسي بين UI و UX؟', ['لا فرق بينهما', 'UI الشكل و UX التجربة', 'UX الشكل و UI التجربة', 'UI للمواقع فقط'], 1],
        ['كم لوناً أساسياً يُنصح به في لوحة الألوان؟', ['لون واحد', '3 ألوان كحد أقصى تقريباً', '10 ألوان', 'كل الألوان'], 1],
        ['ما أهم قاعدة في التباعد؟', ['التباعد العشوائي', 'الاتساق في المسافات', 'لا تباعد إطلاقاً', 'تباعد كبير دائماً'], 1],
        ['ما أول خطوة قبل تصميم واجهة؟', ['اختيار الخطوط', 'فهم المستخدم واحتياجه', 'اختيار الألوان', 'كتابة الكود'], 1],
      ]);

    // Course 3 — English, paid 750 EGP, teacher 1, 5 lessons.
    const c3 = course(t1,
      'الإنجليزية للمحادثة اليومية',
      'تحدث الإنجليزية بثقة في المواقف اليومية: التعارف، التسوق، السفر، والعمل.',
      'لغات', 'intermediate', 75000, '#5B21B6',
      [
        ['التعارف والتحية', 'كيف تقدم نفسك بطلاقة.', 52, V_SINTEL],
        ['في المطعم والسوق', 'عبارات الطلب والدفع.', 596, V_BBB_MOVIE],
        ['السفر والمطار', 'الحجز والاستفسار عن الاتجاهات.', 10, V_JELLY],
        ['في العمل', 'الاجتماعات والبريد الإلكتروني.', 10, V_BBB10],
        ['المحادثة الهاتفية', 'عبارات مهذبة وواضحة.', 5, V_FLOWER],
      ],
      'اختبار المحادثة اليومية',
      [
        ['كيف ترد على "How are you?" بشكل طبيعي؟', ['I am fine, thank you', 'No', 'Goodbye', 'I don\'t know'], 0],
        ['ماذا تقول عند طلب الطعام؟', ['I would like...', 'Give me now!', 'Food!', 'I am hungry only'], 0],
        ['ما معنى "Could you help me, please?"؟', ['أمر', 'طلب مهذب للمساعدة', 'وداع', 'سؤال عن الوقت'], 1],
        ['أي عبارة مناسبة في بداية مكالمة عمل؟', ['Who are you?', 'Good morning, this is...', 'Bye', 'Hurry up'], 1],
        ['ماذا تعني "See you later"؟', ['وداعاً', 'أراك لاحقاً', 'صباح الخير', 'شكراً'], 1],
      ]);

    // Course 4 — marketing, paid 1200 EGP, teacher 2, 4 lessons.
    const c4 = course(t2,
      'التسويق الرقمي من الصفر',
      'من الفكرة إلى أول عميل: وسائل التواصل، الإعلانات المدفوعة، وقياس النتائج.',
      'تسويق', 'beginner', 120000, '#92400E',
      [
        ['ما هو التسويق الرقمي؟', 'القنوات الأساسية وأين تبدأ.', 596, V_BBB_MOVIE],
        ['اعرف جمهورك', 'تحديد العميل المثالي.', 10, V_SINTEL10],
        ['المحتوى الذي يبيع', 'كتابة منشورات تجذب الانتباه.', 10, V_JELLY],
        ['قياس النتائج', 'المؤشرات التي تهم فعلاً.', 52, V_SINTEL],
      ],
      'اختبار التسويق الرقمي',
      [
        ['ما أهم خطوة قبل إطلاق حملة إعلانية؟', ['زيادة الميزانية', 'تحديد الجمهور المستهدف', 'نشر أي محتوى', 'شراء متابعين'], 1],
        ['ما المقصود بمعدل التحويل؟', ['عدد المتابعين', 'نسبة من نفذوا الإجراء المطلوب', 'عدد الإعجابات', 'سرعة الموقع'], 1],
        ['أي قناة أنسب لمحتوى بصري قصير؟', ['البريد الإلكتروني', 'المنصات المرئية القصيرة', 'المدونات الطويلة', 'الصحف'], 1],
        ['ماذا تفعل إذا كان الإعلان مكلفاً ولا يبيع؟', ['تزيد الميزانية فقط', 'تحلل البيانات وتجرب رسالة أخرى', 'توقف التسويق نهائياً', 'تغير اسم النشاط'], 1],
      ]);

    // Enrollments + payments.
    const addEnr = db.prepare(
      'INSERT INTO enrollments (student_id, course_id, status, enrolled_at) VALUES (?, ?, ?, ?)');
    const addPay = db.prepare(
      `INSERT INTO payments (enrollment_id, amount_cents, method, status, provider_ref,
        idempotency_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
    const addProg = db.prepare(
      `INSERT INTO lesson_progress (enrollment_id, lesson_id, status, last_position_seconds,
        completed_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`);
    const lessonsOf = (courseId) => db.prepare(
      'SELECT * FROM lessons WHERE course_id = ? ORDER BY order_index').all(courseId);
    const quizOf = (courseId) => db.prepare(
      'SELECT * FROM quizzes WHERE course_id = ?').get(courseId);

    function enroll(studentId, courseId, status, method, payStatus, amount, key) {
      const enrId = addEnr.run(studentId, courseId, status, ts).lastInsertRowid;
      addPay.run(enrId, amount, method, payStatus,
        payStatus === 'paid' ? `stub_${key}` : null, key, ts);
      return enrId;
    }

    // student1: course 1 fully completed + quiz passed + certificate.
    const e1 = enroll(s1, c1, 'completed', 'paymob_stub', 'paid', 50000, 'seed-enr-s1-c1');
    for (const l of lessonsOf(c1)) {
      addProg.run(e1, l.id, 'completed', l.duration_seconds, ts, ts);
    }
    const q1 = quizOf(c1);
    db.prepare(`INSERT INTO quiz_attempts (enrollment_id, quiz_id, score_percent, passed,
      answers_json, submitted_at) VALUES (?, ?, 100, 1, ?, ?)`).run(e1, q1.id, '[0,1,1,1,1]', ts);
    db.prepare('INSERT INTO certificates (enrollment_id, verification_code, issued_at) VALUES (?, ?, ?)')
      .run(e1, 'LEARN-2026-1001', ts);

    // student1: course 2 (free) mid-progress ~50% (2 of 4 lessons).
    const e2 = enroll(s1, c2, 'active', 'free', 'paid', 0, 'seed-enr-s1-c2');
    for (const l of lessonsOf(c2).slice(0, 2)) {
      addProg.run(e2, l.id, 'completed', l.duration_seconds, ts, ts);
    }

    // student1: course 3 just enrolled, paid, no progress.
    enroll(s1, c3, 'active', 'fawry_stub', 'paid', 75000, 'seed-enr-s1-c3');

    // student1: course 4 — payment still pending, enrollment not active.
    enroll(s1, c4, 'pending_payment', 'paymob_stub', 'pending', 120000, 'seed-enr-s1-c4');

    // student2: course 2 (free), 1 lesson done.
    const e5 = enroll(s2, c2, 'active', 'free', 'paid', 0, 'seed-enr-s2-c2');
    const firstLessonC2 = lessonsOf(c2)[0];
    addProg.run(e5, firstLessonC2.id, 'completed', firstLessonC2.duration_seconds, ts, ts);

    // Forum threads.
    const addThread = db.prepare(
      'INSERT INTO forum_threads (course_id, author_id, title, created_at) VALUES (?, ?, ?, ?)');
    const addPost = db.prepare(
      'INSERT INTO forum_posts (thread_id, author_id, body, is_accepted_answer, created_at) VALUES (?, ?, ?, ?, ?)');
    const th1 = addThread.run(c1, s1, 'سؤال عن الدوال في بايثون', ts).lastInsertRowid;
    addPost.run(th1, s1, 'ما الفرق بين الدالة التي ترجع قيمة والدالة التي تطبع فقط؟', 0, ts);
    addPost.run(th1, t1, 'الدالة التي ترجع قيمة بـ return يمكن استخدام ناتجها في باقي الكود، أما print فتعرض فقط ولا تعيد شيئاً يمكن تخزينه.', 1, ts);
    addPost.run(th1, s2, 'شكراً، التوضيح ساعدني كثيراً.', 0, ts);
    const th2 = addThread.run(c2, s2, 'كيف أختار ألوان موقعي؟', ts).lastInsertRowid;
    addPost.run(th2, s2, 'هل أبدأ بلون واحد وأبني عليه أم أختار ثلاثة ألوان من البداية؟', 0, ts);
    addPost.run(th2, t2, 'ابدأ بلون أساسي واحد، ثم أضف لوناً ثانوياً للتأكيد ولوناً محايداً للخلفيات.', 1, ts);
    const th3 = addThread.run(c3, s1, 'كيف أتدرب على النطق يومياً؟', ts).lastInsertRowid;
    addPost.run(th3, s1, 'أجد صعوبة في نطق بعض الأصوات، ما أفضل طريقة للتدريب؟', 0, ts);

    return {
      users: 6, courses: 4, lessons: 18, quizzes: 4,
      enrollments: 5, payments: 5, threads: 3,
    };
  });
}

module.exports = { seed };
