// Step 1: does the key work at all, and does claude-opus-5-5 exist as an API model?
// models.list() is a cheap metadata call — no tokens generated.
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '../../..');
const cfg = JSON.parse(fs.readFileSync(process.env.HOME + '/Library/Application Support/claude-cli-terminal/config.json', 'utf8'));
const key = String(cfg.anthropicApiKey || '').trim();
if (!key) { console.log('저장된 키 없음'); process.exit(1); }

const Anthropic = require(path.join(ROOT, 'node_modules/@anthropic-ai/sdk'));
const client = new (Anthropic.default || Anthropic)({ apiKey: key });

(async () => {
    try {
        const res = await client.models.list({ limit: 50 });
        const ids = (res.data || []).map(m => m.id);
        console.log('키 인증: OK');
        console.log('사용 가능 모델 수:', ids.length);
        console.log('');
        for (const id of ids) console.log('  ' + id);
        console.log('');
        const want = ['claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-6'];
        for (const w of want) console.log(`${ids.includes(w) ? '✅' : '❌'}  ${w}`);
    } catch (e) {
        console.log('실패:', e.status || '', e.message);
        if (e.error) console.log(JSON.stringify(e.error));
    }
})();
