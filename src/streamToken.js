// Signed, expiring playback tokens (HMAC-SHA256).
// A token is bound to one lesson + one student and expires after
// TOKEN_TTL_SECONDS. The stream endpoint verifies it — no session cookie
// or Bearer token is needed there, because the <video> element fetches
// the URL directly. This is signed-link protection against casual
// sharing, NOT DRM: anyone holding a live token can watch until it
// expires, and the URL itself is never shown in the frontend or API.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const TOKEN_TTL_SECONDS = 600; // 10 minutes

// The secret persists in data/stream-secret.txt so tokens survive a
// restart; it is never committed (data/ is gitignored). An env var
// overrides it for tests.
function loadSecret() {
  if (process.env.ELEARNING_STREAM_SECRET) return process.env.ELEARNING_STREAM_SECRET;
  const dir = path.join(__dirname, '..', 'data');
  const file = path.join(dir, 'stream-secret.txt');
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  fs.mkdirSync(dir, { recursive: true });
  const secret = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(file, secret, 'utf8');
  return secret;
}

const SECRET = loadSecret();

function b64url(buf) {
  return Buffer.from(buf).toString('base64url');
}

// token = base64url("lessonId.studentId.exp.hmacHex")
function signToken(lessonId, studentId, expOverride) {
  const exp = expOverride || Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS;
  const payload = `${lessonId}:${studentId}:${exp}`;
  const hmac = crypto.createHmac('sha256', SECRET).update(payload).digest('hex');
  return b64url(`${lessonId}.${studentId}.${exp}.${hmac}`);
}

// Returns { lessonId, studentId } or null when invalid/expired/forged.
function verifyToken(token) {
  try {
    const decoded = Buffer.from(String(token), 'base64url').toString('utf8');
    const [lessonId, studentId, exp, hmac] = decoded.split('.');
    if (!lessonId || !studentId || !exp || !hmac) return null;
    if (Math.floor(Date.now() / 1000) > Number(exp)) return null;
    const expected = crypto.createHmac('sha256', SECRET)
      .update(`${lessonId}:${studentId}:${exp}`).digest('hex');
    if (!crypto.timingSafeEqual(Buffer.from(hmac), Buffer.from(expected))) return null;
    return { lessonId: Number(lessonId), studentId: Number(studentId) };
  } catch {
    return null;
  }
}

module.exports = { signToken, verifyToken, TOKEN_TTL_SECONDS };
