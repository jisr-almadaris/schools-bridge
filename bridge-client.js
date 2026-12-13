/* Public, write-only student API. No teacher credentials or cookies. */
(() => {
  'use strict';

  const API = 'https://schools-bridge-admin.onrender.com/api/public/';
  const uid = () => globalThis.crypto?.randomUUID?.() ||
    'ev-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  const slug = value => String(value == null ? '' : value)
    .replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 60) || 'x';
  const eventScope = owner => {
    let hash = 2166136261;
    for (const char of String(owner?.visitor_id || '')) {
      hash ^= char.charCodeAt(0);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  };
  const read = (store, key, fallback) => {
    try { return JSON.parse(window[store].getItem(key)) ?? fallback; } catch { return fallback; }
  };
  const write = (store, key, value) => {
    try { window[store].setItem(key, JSON.stringify(value)); } catch { /* local-only fallback */ }
  };

  const ROSTER_KEY = 'bridge_roster';
  const TAB_KEY = 'bridge_identity';
  const QUEUE_KEY = 'bridge_queue';
  const DURABLE_PREFIX = 'bridge_pending_v1::'; // one immutable key per event; safe across tabs
  const LEGACY_KEY = 'bridge_visitor_id';
  const PATHS = ['student/identify', 'activity/opened', 'activity/result', 'assessment/result', 'learning/trace'];

  let visitor = read('localStorage', LEGACY_KEY, null);
  if (!visitor) { visitor = 'v-' + uid(); write('localStorage', LEGACY_KEY, visitor); }

  const studentKey = (name, school) => JSON.stringify([
    String(name || '').trim().replace(/\s+/g, ' ').toLowerCase(),
    String(school || '').trim().replace(/\s+/g, ' ').toLowerCase(),
  ]);
  // Match the same normalized Arabic name only when there is one unambiguous
  // saved browser entry. Do not rewrite storage keys or combine student records.
  // Conservative Arabic-name similarity. This is a duplicate hint, not proof of identity.
  function nameWords(value) {
    return String(value || '').normalize('NFKC').replace(/[\u0610-\u061A\u064B-\u065F\u0670\u0640\u200B-\u200F\uFEFF]/g, '')
      .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').toLowerCase().trim().split(/\s+/).filter(Boolean);
  }
  function oneNameEdit(a, b) {
    if (a === b || Math.min(a.length, b.length) < 3 || Math.abs(a.length-b.length)>1 || !/^[\u0621-\u064A]+$/.test(a+b)) return false;
    if (a.length === b.length) {
      const diff = Array.from(a).map((c,i)=>c===b[i]?-1:i).filter(i=>i>=0);
      return diff.length===1 || (diff.length===2 && diff[1]===diff[0]+1 && a[diff[0]]===b[diff[1]] && a[diff[1]]===b[diff[0]]);
    }
    const [short,long] = a.length<b.length?[a,b]:[b,a];
    for(let i=0;i<long.length;i++) if(long.slice(0,i)+long.slice(i+1)===short) return true;
    return false;
  }
  function nameMatch(a,b) {
    const x=nameWords(a), y=nameWords(b);
    if(x.length<3 || y.length<3) return 0;
    if(x.join(' ')===y.join(' ')) return 2;
    if(Math.abs(x.length-y.length)===1) {
      const [short,long]=x.length<y.length?[x,y]:[y,x];
      // Preserve first name, father's name and family name. Only an interior
      // additional grandfather name is permitted, never a different surname.
      for(let i=2;i<long.length-1;i++) if(long.filter((_,j)=>j!==i).join(' ')===short.join(' ')) return 1;
    }
    if(x.length===y.length) {
      const diff=x.map((w,i)=>w===y[i]?-1:i).filter(i=>i>=0);
      if(diff.length===1 && oneNameEdit(x[diff[0]],y[diff[0]])) return 1;
    }
    return 0;
  }
  const hasProof = entry => Boolean(entry?.student_id && (entry.token || entry.returnCode));
  const sameSchool = (entry, school) => studentKey('',entry.school) === studentKey('',school);
  const findEntry = (name, school) => {
    const key = studentKey(name, school);
    const exact = roster.find(entry => entry.key === key && sameSchool(entry,school) && nameMatch(entry.name,name) === 2);
    if (hasProof(exact)) {
      const newer = roster.filter(entry => sameSchool(entry,school) && nameMatch(entry.name,name) === 2 && hasProof(entry)).sort((a,b)=>String(b.lastUsed||'').localeCompare(String(a.lastUsed||'')))[0];
      return newer || exact;
    }
    const matches = roster.filter(entry => sameSchool(entry,school) && nameMatch(entry.name,name) === 2);
    const confirmed = matches.filter(hasProof);
    if (confirmed.length === 1) return confirmed[0];
    return exact || (matches.length === 1 ? matches[0] : null);
  };
  function suggestIdentity(pass) {
    if (!pass) return null;
    saveRoster();
    const matches = roster.filter(entry => sameSchool(entry,pass.school) && nameMatch(entry.name,pass.name) > 0 && hasProof(entry));
    // Never suggest a different identity if any exact account exists, or if
    // several confirmed names match. A suggestion is local to this browser.
    if (matches.length !== 1 || nameMatch(matches[0].name,pass.name) !== 1) return null;
    return { name: matches[0].name, school: matches[0].school, key: matches[0].key };
  }
  const cleanRoster = list => (Array.isArray(list) ? list : []).filter(entry =>
    entry && typeof entry.key === 'string' && typeof entry.name === 'string' &&
    typeof entry.school === 'string' && typeof entry.visitor_id === 'string'
  ).map(entry => ({
    key: entry.key, name: entry.name, school: entry.school, visitor_id: entry.visitor_id,
    student_id: entry.student_id ?? null, token: entry.token ?? null,
    returnCode: entry.returnCode ?? null, lastUsed: entry.lastUsed ?? null,
  }));

  let roster = cleanRoster(read('localStorage', ROSTER_KEY, []));
  const saveRoster = () => {
    for (const entry of cleanRoster(read('localStorage', ROSTER_KEY, []))) {
      const mine = roster.find(candidate => candidate.key === entry.key);
      if (!mine) roster.push(entry);
      else if (!mine.token && entry.token) {
        mine.token = entry.token;
        mine.student_id = entry.student_id;
      }
      if (mine && !mine.returnCode && entry.returnCode) mine.returnCode = entry.returnCode;
    }
    write('localStorage', ROSTER_KEY, roster);
  };

  let current = null;
  const tab = read('sessionStorage', TAB_KEY, null);
  if (tab && typeof tab.key === 'string') current = roster.find(entry => entry.key === tab.key) || null;

  let queue = read('sessionStorage', QUEUE_KEY, []);
  // Each pending event is separately mirrored to localStorage. Unlike a single
  // shared queue, this cannot overwrite another tab's pending pupil results.
  // Recover events when the Jisr tab was closed or refreshed before Render
  // accepted them. Network retries use the ORIGINAL event_id.
  try {
    const store = window.localStorage;
    const recovered = [];
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (!key?.startsWith(DURABLE_PREFIX)) continue;
      const item = JSON.parse(store.getItem(key));
      if (item && PATHS.includes(item.path) && item.body && item.owner &&
          typeof item.owner.name === 'string' && typeof item.owner.school === 'string') {
        item.durableKey = key;
        recovered.push(item);
      }
    }
    if (!Array.isArray(queue)) queue = [];
    const known = new Set(queue.map(item => item?.durableKey).filter(Boolean));
    for (const item of recovered) if (!known.has(item.durableKey)) {
      queue.push(item);
      known.add(item.durableKey);
    }
  } catch { /* storage blocked: continue using this tab's in-memory queue */ }
  if (!Array.isArray(queue)) queue = [];
  queue = queue.filter(item => item && PATHS.includes(item.path) && item.body && item.owner &&
    typeof item.owner.name === 'string' && typeof item.owner.school === 'string');
  for (const item of queue) {
    const key = item.owner.key || studentKey(item.owner.name, item.owner.school);
    const entry = roster.find(candidate => candidate.key === key);
    if (entry) item.owner = entry;
    else if (typeof item.owner.visitor_id !== 'string') item.owner.visitor_id = visitor;
  }

  let busy = false, timer;
  const durableSave = item => {
    if (!item.durableKey) item.durableKey = DURABLE_PREFIX + uid();
    try { window.localStorage.setItem(item.durableKey, JSON.stringify({
      path: item.path, body: item.body, owner: item.owner
    })); } catch { /* quota/private browsing: session queue still works */ }
  };
  const durableRemove = item => {
    try { if (item.durableKey) window.localStorage.removeItem(item.durableKey); } catch { /* ignore */ }
  };
  let consecutiveFailures = 0;
  const persist = () => {
    write('sessionStorage', TAB_KEY, current ? { key: current.key } : null);
    write('sessionStorage', QUEUE_KEY, queue.map(({_waiter, ...item}) => item));
  };
  const defer = milliseconds => { clearTimeout(timer); timer = setTimeout(flush, milliseconds); };
  const safeCode = value => String(value || 'network_error')
    .replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80) || 'network_error';
  const logFailure = (kind, item, error) => {
    const status = Number.isFinite(error?.status) ? error.status : null;
    const code = error?.name === 'AbortError' ? 'timeout' : safeCode(error?.code || error?.message);
    console.warn(`Bridge submission ${kind}:`, item.path, status, code);
  };
  const settle = (item, error) => {
    const waiter = item._waiter;
    if (!waiter) return;
    delete item._waiter;
    if (error) waiter.reject(error);
    else waiter.resolve({ student_id: item.owner.student_id, visitor_id: item.owner.visitor_id, returnCode: item.owner.returnCode,
      name: item.owner.name, school: item.owner.school });
  };

  async function call(path, body, token) {
    const controller = new AbortController();
    // Render cold starts can exceed 20 seconds. Avoid aborting otherwise-valid
    // student submissions while the service is waking up.
    const timeout = setTimeout(() => controller.abort(), 90000);
    try {
      const response = await fetch(API + path, {
        method: 'POST', credentials: 'omit', cache: 'no-store', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
        body: JSON.stringify(body)
      });
      let data;
      try { data = await response.json(); } catch {
        throw Object.assign(new Error('invalid_json_response'), { status: response.status });
      }
      if (!response.ok || data?.ok !== true) {
        const retry = Number(response.headers.get('Retry-After')) || Number(data?.retry_after_seconds) || 60;
        throw Object.assign(new Error(safeCode(data?.error || 'invalid_response')), {
          status: response.status, retry, code: safeCode(data?.error || 'invalid_response')
        });
      }
      return data;
    } finally { clearTimeout(timeout); }
  }

  async function identify(owner, enteredName, separateSession = false) {
    const data = await call('student/identify', {
      full_name: enteredName || owner.name,
      school: owner.school,
      visitor_id: owner.visitor_id || visitor,
      ...(separateSession ? { separate_session: true } : {}),
      // Explicit proof: the server never needs to infer a child from a name alone.
      ...(owner.token && owner.student_id ? {
        resume_token: owner.token, resume_student_id: owner.student_id,
      } : {}),
      ...(owner.returnCode ? { student_return_code: owner.returnCode } : {}),
      ...(owner.recoveryTicket ? { recovery_ticket: owner.recoveryTicket } : {}),
    });
    if (!data.student_id || !data.submission_token) {
      throw Object.assign(new Error('invalid_identity_response'), { code: 'invalid_identity_response' });
    }
    if (owner.student_id && Number(owner.student_id) !== Number(data.student_id) &&
        Number(data.merged_from_student_id) !== Number(owner.student_id)) {
      throw Object.assign(new Error('identity_changed'), { status: 400, code: 'identity_changed' });
    }
    delete owner.recoveryTicket;
    // For a fresh local slot, adopt the authenticated server spelling so the
    // gateway and future lookups use the existing account. Keep known local
    // progress keys/spelling unchanged to avoid stranding earlier achievements.
    if (!owner.student_id && typeof data.canonical_name === 'string' && nameMatch(data.canonical_name, owner.name)) owner.name = data.canonical_name;
    owner.student_id = data.student_id;
    owner.token = data.submission_token;
    if (data.student_return_code) owner.returnCode = data.student_return_code;
    const entry = roster.find(candidate => candidate.key === (owner.key || studentKey(owner.name, owner.school)));
    if (entry) {
      entry.name = owner.name;
      entry.student_id = data.student_id;
      entry.token = data.submission_token;
      entry.returnCode = owner.returnCode;
    }
    saveRoster();
  }

  // Give scored learning completions priority over cosmetic achievements and
  // "opened" records. A stuck badge/open call must not indefinitely block
  // an actual exam result. Keep pending confirmed registrations ahead of them.
  function prioritizeResults() {
    if (queue.length < 2 || queue[0].path === 'student/identify') return;
    const idx = queue.findIndex(item =>
      item.path === 'activity/result' &&
      item.body?.completion_status === 'completed' &&
      (['vocabulary', 'game', 'reading', 'assessment'].includes(item.body?.activity_type) ||
        item.body?.activity_type === 'certificate'));
    if (idx > 0) {
      const [important] = queue.splice(idx, 1);
      queue.unshift(important);
      persist();
    }
  }

  async function flush() {
    if (busy) return;
    busy = true;
    try {
      while (queue.length) {
        prioritizeResults();
        const item = queue[0], owner = item.owner;
        try {
          if (!owner.token || item.path === 'student/identify') {
            try { await identify(owner, item.path === 'student/identify' ? item.body.entered_name : undefined, item.body.separate_session === true); }
            catch (error) {
              if (item.path !== 'student/identify' || !item.body.allow_fresh_session || error.code !== 'fresh_session_required') throw error;
              // Keep old roster key and all pending learning writes intact.
              const entry = {key: studentKey(owner.name,owner.school)+':session:'+uid(), name:owner.name,school:owner.school,visitor_id:'v-'+uid(),student_id:null,token:null,returnCode:null,lastUsed:new Date().toISOString()};
              await identify(entry,item.body.entered_name,true);
              roster.push(entry); item.owner=entry; current=entry; saveRoster();
            }
          }
          if (item.path !== 'student/identify') {
            try { await call(item.path, item.body, owner.token); }
            catch (error) {
              if (![401, 403].includes(error.status)) throw error;
              await identify(owner);
              await call(item.path, item.body, owner.token);
            }
          }
          queue.shift();
          durableRemove(item);
          persist();
          settle(item);
          consecutiveFailures = 0;
        } catch (error) {
          // No learning evidence is silently discarded. A terminal validation
          // failure is held in durable storage for diagnostic repair; it cannot
          // stall graded results still in the active queue.
          const rejected = [400, 404, 405, 409, 410, 422, 501].includes(error?.status);
          logFailure(rejected ? 'needs_repair' : 'deferred', item, error);
          if (rejected) {
            if (item.path === 'student/identify') { delete owner.recoveryTicket; durableRemove(item); }
            settle(item, error);
            queue.shift();
            persist();
            continue; // keep durable copy; never invent a successful save
          }
          // Grade/certificate acknowledgements remain pending until the
          // backend confirms storage (or an idempotent duplicate response).
          if (item.path === 'student/identify') settle(item, error);
          // Keep the event for a safe idempotent retry. Respect 429 backoff.
          consecutiveFailures++;
          const backoff = Math.min(60000, 12000 * (2 ** Math.min(3, consecutiveFailures - 1)));
          defer(error?.status === 429 ? (error.retry || 60) * 1000 : backoff);
          break;
        }
      }
    } finally { busy = false; }
  }

  function enqueue(path, body, owner, waitForConfirmation = false) {
    if (!owner) return waitForConfirmation
      ? Promise.reject(Object.assign(new Error('missing_student_identity'), { code: 'missing_student_identity' }))
      : undefined;
    const item = { path, body, owner };
    let confirmation;
    if (waitForConfirmation) {
      confirmation = new Promise((resolve, reject) => {
        Object.defineProperty(item, '_waiter', { value: { resolve, reject }, configurable: true });
      });
    }
    durableSave(item);
    queue.push(item);
    persist();
    void flush();
    return confirmation;
  }

  function setIdentity(pass, options = {}) {
    if (!pass) return options.waitForConfirmation ? Promise.reject(new Error('missing_identity')) : undefined;
    const name = String(pass.name || '').trim();
    const school = String(pass.school || '').trim();
    if (name.split(/\s+/).filter(Boolean).length < 3 || !school) return options.waitForConfirmation
      ? Promise.reject(Object.assign(new Error('invalid_identity'), { code: 'invalid_identity' }))
      : undefined;

    const key = studentKey(name, school);
    saveRoster();
    let entry = findEntry(name, school);
    const suggested = !options.recoveryTicket && options.acceptSimilarKey ? suggestIdentity(pass) : null;
    if (suggested && suggested.key === options.acceptSimilarKey && !hasProof(entry)) {
      entry = roster.find(candidate => candidate.key === suggested.key);
    }
    if (!entry) {
      const usedVisitors = new Set(roster.map(candidate => candidate.visitor_id));
      entry = {
        key, name, school,
        visitor_id: usedVisitors.has(visitor) ? 'v-' + uid() : visitor,
        student_id: null, token: null, returnCode: null, lastUsed: null,
      };
      roster.push(entry);
    } else if (entry.key === key) {
      entry.name = name;
      entry.school = school;
    }
    // Preserve a confirmed entry's original spelling and local progress key.
    if (options.returnCode) entry.returnCode = String(options.returnCode).replace(/[\s-]/g, '').toUpperCase();
    // Keep the short-lived private link in memory only, not in persistent queues.
    if (options.recoveryTicket) Object.defineProperty(entry, 'recoveryTicket', {
      value:String(options.recoveryTicket), configurable:true, writable:true, enumerable:false
    });
    entry.lastUsed = new Date().toISOString();
    current = entry;
    saveRoster();
    persist();

    // Always confirm with server on explicit gateway submission. A cached
    // local token is not proof that the server still has this account.
    if (!entry.token || options.force === true || options.waitForConfirmation === true) {
      return enqueue('student/identify', { entered_name: name, allow_fresh_session: options.allowFreshSession === true }, entry, options.waitForConfirmation === true);
    }
    void flush();
    return options.waitForConfirmation
      ? Promise.resolve({ student_id: entry.student_id, visitor_id: entry.visitor_id, returnCode: entry.returnCode,
          name: entry.name, school: entry.school })
      : undefined;
  }

  function start(activity, type) {
    const attempt = { owner: current, activity, type, event_id: uid(), submitted: false };
    enqueue('activity/opened', { activity_key: activity.id }, attempt.owner);
    return attempt;
  }
  function result(attempt, score, maxScore, options = {}) {
    if (!attempt || attempt.submitted || !Number.isFinite(score) || !Number.isFinite(maxScore) || maxScore <= 0) return;
    attempt.submitted = true;
    const confirmation = enqueue('activity/result', {
      event_id: options.eventId || attempt.event_id,
      activity_key: attempt.activity.id,
      activity_title: attempt.activity.title || attempt.activity.name,
      activity_type: attempt.type,
      score,
      max_score: maxScore,
      percentage: Math.round(score / maxScore * 100),
      completion_status: 'completed',
      completed_at: new Date().toISOString(),
    }, attempt.owner, options.waitForConfirmation === true);
    const station = { 'st-checkpoint': 'verification', 'st-progress': 'progress', 'st-mastery': 'mastery' }[attempt.activity.id];
    if (attempt.type === 'assessment' && station) {
      enqueue('assessment/result', {
        event_id: uid(), station_key: station, score, max_score: maxScore,
        completed_at: new Date().toISOString(),
      }, attempt.owner);
    }
    return confirmation;
  }
  function learningTrace(attempt, chunk, items, options = {}) {
    if (!attempt?.owner || !Number.isInteger(chunk) || !Array.isArray(items) || !items.length) return;
    // Only numerical/boolean answers; never forward a name or a full question.
    const safeItems=items.slice(0,20).map(x=>({question_index:Number(x.question_index),
      ...(typeof x.question_id==='string' && /^[A-Za-z0-9._:-]{1,64}$/.test(x.question_id) ? {question_id:x.question_id} : {}),
      correct:x.correct === true, response_ms:Math.min(120000,Math.max(0,Math.round(Number(x.response_ms)))),
      hint_used:x.hint_used === true, question_type:['choice','matching','spelling','typing','true_false','ordering'].includes(x.question_type) ? x.question_type : 'choice',
      points:Number.isInteger(x.points) && x.points>=0 && x.points<=100 ? x.points : (x.correct === true ? 1 : 0)}));
    if (safeItems.some(x=>!Number.isInteger(x.question_index) || !Number.isInteger(x.response_ms))) return;
    return enqueue('learning/trace', { event_id:options.eventId || (attempt.event_id+'-trace-'+chunk),
      activity_key:attempt.activity.id,attempt_id:attempt.event_id,chunk,items:safeItems },attempt.owner,
      options.waitForConfirmation === true);
  }
  function certificate(award, ownerOverride, options = {}) {
    const owner = ownerOverride || current;
    if (!owner || !award || !Number.isFinite(award.score)) return;
    const key = slug(award.key), score = Math.round(award.score);
    return enqueue('activity/result', {
      event_id: options.eventId || `cert-${eventScope(owner)}-${key}-${score}`, 
      activity_key: key + '-cert',
      activity_title: award.title || ('Certificate · ' + key),
      activity_type: 'certificate',
      score, max_score: 100, percentage: score,
      completion_status: 'completed', completed_at: new Date().toISOString(),
    }, owner, options.waitForConfirmation === true);
  }
  function achievement(badge) {
    const owner = current;
    if (!owner || !badge || !badge.id) return;
    const key = 'badge-' + slug(badge.id);
    enqueue('activity/result', {
      event_id: `${key}-${eventScope(owner)}`,
      activity_key: key,
      activity_title: badge.name || badge.id,
      activity_type: 'achievement',
      score: 1, max_score: 1, percentage: 100,
      completion_status: 'completed', completed_at: new Date().toISOString(),
    }, owner);
  }
  // Read-only recovery, scoped to this pupil's token, never by public name.
  async function getProgress(pass) {
    const entry = pass && findEntry(pass.name, pass.school);
    if (!entry?.token || !entry?.student_id) return null;
    async function request() {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 90000);
      try {
        const response = await fetch(API + 'student/progress', {
          method: 'GET', credentials: 'omit', cache: 'no-store', signal: controller.signal,
          headers: { Authorization: 'Bearer ' + entry.token }
        });
        if (!response.ok) throw Object.assign(new Error('progress_unavailable'), { status: response.status });
        const data = await response.json();
        if (data?.ok !== true || !Array.isArray(data.activities)) throw new Error('invalid_progress_response');
        return data;
      } finally { clearTimeout(timeout); }
    }
    try { return await request(); }
    catch (error) {
      if (![401, 403].includes(error?.status)) throw error;
      await identify(entry); // Handles an old token transferred by a confirmed merge.
      return request();
    }
  }

  function listStudents() {
    return roster.map(entry => ({ name: entry.name, school: entry.school, lastUsed: entry.lastUsed }));
  }
  function getReturnCode(pass) {
    const entry = pass && findEntry(pass.name, pass.school);
    return entry?.returnCode || '';
  }
  function isIdentityConfirmed(pass) {
    if (!pass) return false;
    const entry = findEntry(pass.name, pass.school);
    return Boolean(entry?.student_id && entry?.token);
  }

  window.BridgeClient = {
    setIdentity, suggestIdentity, start, result, learningTrace, certificate, achievement, flush, listStudents, isIdentityConfirmed, getReturnCode, getProgress
  };
  window.addEventListener('online', flush);
  window.addEventListener('focus', flush);
  try { window.document?.addEventListener('visibilitychange', () => {
    if (!document.hidden) void flush();
  }); } catch { /* optional */ }
  defer(3000);
})();
