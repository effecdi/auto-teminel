// test/fallback/usage-meter-ui.test.js
// renderUsageMeter 를 renderer-fixed.js 원본에서 그대로 떼어내 가짜 DOM 으로 돌린다.
// Electron 없이 돌리기 위한 방식이고, 사본을 두지 않으므로 원본이 바뀌면 같이 바뀐다.
//
// 핵심 검증: 측정 실패가 절대 숫자로 표시되지 않는다는 것. 게이트는 측정 실패를
// "CLI 계속 써라"로 해석하므로 UI 가 다르게 보여주면 안 된다.
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '../../renderer-fixed.js'), 'utf8');

function extract(name) {
    const start = src.indexOf('function ' + name + '(');
    if (start < 0) throw new Error('not found: ' + name);
    let i = src.indexOf('{', start), d = 0;
    for (let j = i; j < src.length; j++) {
        if (src[j] === '{') d++;
        else if (src[j] === '}') { d--; if (d === 0) return src.slice(start, j + 1); }
    }
    throw new Error('unbalanced');
}

const els = {};
const mk = () => ({ textContent: '', innerHTML: '', style: {} });
for (const id of ['usageMeterText', 'usageMeterBar', 'usageMeterSub']) els[id] = mk();
global.document = { getElementById: (id) => els[id] || null };

eval(extract('escapeHtmlSafe'));
eval(extract('renderUsageMeter'));

let fail = 0;
const show = (label) => {
    console.log(`\n[${label}]`);
    console.log('  text :', els.usageMeterText.innerHTML || els.usageMeterText.textContent);
    console.log('  bar  :', els.usageMeterBar.style.width, els.usageMeterBar.style.background || '');
    console.log('  sub  :', els.usageMeterSub.textContent);
};
const t = (label, st, assert) => {
    for (const id in els) { els[id].textContent = ''; els[id].innerHTML = ''; els[id].style = {}; }
    try { renderUsageMeter(st); } catch (e) { fail++; console.log('THROW', label, e.message); return; }
    show(label);
    if (assert) { const r = assert(); if (!r) { fail++; console.log('  >>> ASSERT FAIL'); } else console.log('  >>> ok'); }
};

const reading = (p, extra = {}) => ({
    usageThreshold: 95,
    usage: { ok: true, subscription: true, percent: p, label: 'Current week (all models)',
             resetsRaw: 'Dec 3 at 3pm', windows: [{ kind: 'model', label: 'Current week (Fable)', percent: 3 }],
             checkedAt: Date.now(), ...extra },
    preempt: { preempt: p >= 95, percent: p, threshold: 95, why: p >= 95 ? 'at-threshold' : 'under-threshold' },
});

t('43% 정상', reading(43), () => els.usageMeterBar.style.width === '43%' && els.usageMeterBar.style.background === '#4caf50');
t('85% 경고색', reading(85), () => els.usageMeterBar.style.background === '#fb8c00');
t('97% 선점', reading(97), () => els.usageMeterBar.style.background === '#e53935' && /임계값 95% 도달/.test(els.usageMeterSub.textContent));
t('측정 실패', { usageThreshold: 95, usage: { ok: false, reason: 'no-windows', percent: null }, preempt: { preempt: false, why: 'unreadable' } },
  () => els.usageMeterBar.style.width === '0%' && !/\d+% 사용/.test(els.usageMeterText.innerHTML));
t('측정값 없음', { usageThreshold: 95, usage: null, preempt: { preempt: false, why: 'no-reading' } },
  () => els.usageMeterBar.style.width === '0%');
t('IPC 에러', { error: '핸들러 없음' }, () => /확인 실패/.test(els.usageMeterText.textContent));
t('st 자체가 null', null, () => /확인 실패/.test(els.usageMeterText.textContent));
t('키 미저장', { usageThreshold: 95, usage: reading(99).usage, preempt: { preempt: false, why: 'fallback-disabled' } },
  () => /자동 전환 비활성/.test(els.usageMeterSub.textContent));
t('XSS 시도 label', { usageThreshold: 95,
   usage: { ok: true, percent: 50, label: '<img src=x onerror=alert(1)>', resetsRaw: '', windows: [], checkedAt: Date.now() },
   preempt: { preempt: false, why: 'under-threshold' } },
  () => !els.usageMeterText.innerHTML.includes('<img') && els.usageMeterText.innerHTML.includes('&lt;img'));

console.log(`\n=== ${fail === 0 ? '전부 통과' : fail + '건 실패'} ===`);
process.exit(fail ? 1 : 0);
