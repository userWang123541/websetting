export function renderAdminPage(nonce) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>轻阅 · 兑换码管理</title>
  <style nonce="${nonce}">
    :root { font-family: -apple-system, BlinkMacSystemFont, "Microsoft YaHei", sans-serif; color: #18362c; background: #f5f7f4; }
    * { box-sizing: border-box; }
    body { margin: 0; min-width: 320px; }
    main { max-width: 960px; margin: 0 auto; padding: 36px 20px 64px; }
    h1 { margin: 0 0 8px; font-size: 26px; }
    h2 { margin: 0 0 12px; font-size: 18px; }
    p { line-height: 1.6; }
    .muted { color: #687b70; font-size: 13px; }
    .card { margin-top: 20px; padding: 22px; border: 1px solid #dbe5dc; border-radius: 15px; background: #fff; box-shadow: 0 8px 25px #18362c0b; }
    .login-card { max-width: 480px; }
    .row { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }
    label { display: block; margin-bottom: 8px; font-size: 13px; font-weight: 600; }
    input { width: 100%; padding: 12px; border: 1px solid #bed0c1; border-radius: 8px; font: inherit; }
    input:focus { outline: 2px solid #7db99a; outline-offset: 1px; }
    button { min-height: 38px; padding: 8px 14px; border: 1px solid #bcd0bf; border-radius: 8px; background: #fff; color: #276343; font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; }
    button:hover { background: #edf6ef; }
    button:disabled { opacity: .5; cursor: default; }
    button.primary { border-color: #347b53; background: #347b53; color: #fff; }
    button.primary:hover { background: #276343; }
    button.danger { color: #a83c3c; border-color: #e1bbbb; }
    form button { margin-top: 14px; }
    #code-name { width: min(100%, 320px); text-transform: uppercase; }
    #message { min-height: 21px; margin: 14px 0 0; color: #a83c3c; font-size: 13px; }
    #message.ok { color: #276343; }
    #last-code { background: #edf7ef; }
    .code-value { display: block; margin: 12px 0; padding: 12px; border: 1px dashed #8fb79a; border-radius: 8px; background: #fff; color: #173329; font: 600 17px/1.5 Consolas, monospace; word-break: break-all; user-select: all; }
    .code-row { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 10px; padding: 16px 0; border-top: 1px solid #e8eee8; }
    .code-row:first-child { border-top: 0; padding-top: 0; }
    .code-meta { min-width: 0; flex: 1; }
    .code-meta strong { display: block; font-size: 14px; }
    .code-meta small { display: block; margin-top: 4px; color: #687b70; line-height: 1.5; }
    .device { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
    .device code { font-size: 11px; word-break: break-all; }
    .device button { min-height: 28px; padding: 3px 9px; }
    [hidden] { display: none !important; }
    @media (max-width: 600px) { main { padding: 24px 14px 48px; } .card { padding: 16px; } .code-row { display: block; } .code-row > button { margin-top: 10px; } }
  </style>
</head>
<body>
  <main>
    <h1>轻阅兑换码管理</h1>
    <p class="muted">创建兑换码后发给买家；每枚码最多激活两台电脑。</p>
    <section id="login" class="card login-card">
      <h2>输入管理口令</h2>
      <form id="login-form">
        <label for="admin-token">管理口令</label>
        <input id="admin-token" type="password" autocomplete="off" spellcheck="false" required />
        <button class="primary" type="submit">进入管理后台</button>
      </form>
      <p class="muted">口令仅用于当前页面，不会保存到浏览器。</p>
    </section>
    <section id="dashboard" hidden>
      <div class="card">
        <label for="code-name">兑换码名称（唯一 ID）</label>
        <div class="row">
          <input id="code-name" type="text" maxlength="32" autocomplete="off" spellcheck="false" placeholder="例如 BOOK_001" />
          <button id="create" class="primary" type="button">创建兑换码</button>
          <button id="refresh" type="button">刷新列表</button>
          <button id="logout" type="button">退出管理</button>
        </div>
        <p class="muted">3–32 位，以字母开头，可用字母、数字和下划线；不区分大小写。</p>
      </div>
      <section id="last-code" class="card" hidden>
        <h2>最近创建的兑换码</h2>
        <p id="last-state" class="muted"></p>
        <code id="last-value" class="code-value"></code>
        <p id="last-id" class="muted"></p>
        <div class="row">
          <button id="copy" type="button">复制兑换码</button>
          <button id="retry" type="button" hidden>重试创建</button>
          <button id="clear" type="button">清除本机记录</button>
        </div>
        <p class="muted">明文兑换码只保存在这个浏览器中。请复制后自行备份；清除浏览器数据后无法找回。</p>
      </section>
      <section class="card">
        <h2>已创建的兑换码</h2>
        <div id="codes"></div>
      </section>
    </section>
    <p id="message" role="status" aria-live="polite"></p>
  </main>
  <script nonce="${nonce}">
    const $ = (id) => document.getElementById(id);
    const localKey = 'qingyue-admin-last-code-v1';
    let adminToken = '';
    let busy = false;

    function message(text, ok = false) {
      $('message').textContent = text;
      $('message').classList.toggle('ok', ok);
    }

    function lastCode() {
      try {
        const entry = JSON.parse(localStorage.getItem(localKey) || 'null');
        return entry && typeof entry.id === 'string' && typeof entry.code === 'string' ? entry : null;
      } catch { return null; }
    }

    function saveLast(entry) {
      if (entry) localStorage.setItem(localKey, JSON.stringify(entry));
      else localStorage.removeItem(localKey);
      showLast();
    }

    function showLast() {
      const entry = lastCode();
      $('last-code').hidden = !entry;
      if (!entry) return;
      $('last-value').textContent = entry.code;
      $('last-id').textContent = '名称 / ID：' + entry.id;
      $('last-state').textContent = entry.pending ? '创建结果尚未确认；请重试同一枚码。' : '已创建。只把兑换码发给买家。';
      $('retry').hidden = !entry.pending;
    }

    async function api(path, options = {}) {
      const response = await fetch(path, {
        ...options,
        cache: 'no-store',
        credentials: 'omit',
        signal: AbortSignal.timeout(20000),
        headers: { 'Authorization': 'Bearer ' + adminToken, 'Content-Type': 'application/json' }
      });
      const result = await response.json();
      if (!response.ok || result.error) {
        const error = new Error(result.error || '请求失败');
        error.status = response.status;
        throw error;
      }
      return result;
    }

    function makeButton(text, className, action) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = text;
      if (className) button.className = className;
      button.addEventListener('click', action);
      return button;
    }

    function renderCodes(rows) {
      const container = $('codes');
      container.replaceChildren();
      if (!rows.length) {
        const empty = document.createElement('p');
        empty.className = 'muted';
        empty.textContent = '还没有兑换码。';
        container.append(empty);
        return;
      }
      for (const row of rows) {
        const item = document.createElement('div');
        item.className = 'code-row';
        const meta = document.createElement('div');
        meta.className = 'code-meta';
        const name = document.createElement('strong');
        name.textContent = row.id;
        const detail = document.createElement('small');
        const devices = row.device_ids ? row.device_ids.split(',') : [];
        detail.textContent = (row.revoked_at ? '已停用' : '可使用') + ' · 已激活 ' + devices.length + '/2 台 · 创建于 ' + new Date(row.created_at).toLocaleString('zh-CN');
        meta.append(name, detail);
        for (const deviceId of devices) {
          const device = document.createElement('div');
          device.className = 'device';
          const label = document.createElement('code');
          label.textContent = deviceId;
          device.append(label, makeButton('解绑', '', async () => {
            if (!confirm('确定解绑这台电脑？')) return;
            try {
              await api('/admin/unbind', { method: 'POST', body: JSON.stringify({ id: row.id, deviceId }) });
              await refresh();
              message('设备已解绑。', true);
            } catch (error) { message(error.message); }
          }));
          meta.append(device);
        }
        item.append(meta);
        if (!row.revoked_at) item.append(makeButton('停用', 'danger', async () => {
          if (!confirm('确定停用这枚兑换码？已激活的设备将在下次续期时失效。')) return;
          try {
            await api('/admin/revoke', { method: 'POST', body: JSON.stringify({ id: row.id }) });
            await refresh();
            message('兑换码已停用。', true);
          } catch (error) { message(error.message); }
        }));
        container.append(item);
      }
    }

    async function refresh() {
      const result = await api('/admin/codes');
      renderCodes(result.codes || []);
    }

    async function sendLast() {
      const entry = lastCode();
      if (!entry || busy) return;
      busy = true;
      $('create').disabled = true;
      $('retry').disabled = true;
      message('正在创建…');
      try {
        const result = await api('/admin/codes', { method: 'POST', body: JSON.stringify({ id: entry.id, code: entry.code }) });
        if (result.id !== entry.id) throw new Error('服务端返回的编号不匹配');
        saveLast({ ...entry, pending: false });
        $('code-name').value = '';
        message('兑换码已创建，请复制后发给买家。', true);
        try { await refresh(); }
        catch { message('兑换码已创建，列表暂时刷新失败；请复制后发给买家。', true); }
      } catch (error) {
        if (error.status === 409) {
          saveLast(null);
          message(error.message);
          return;
        }
        message('创建结果未确认：' + error.message + '。请点击“重试创建”，不要生成新码。');
      } finally {
        busy = false;
        $('create').disabled = false;
        $('retry').disabled = false;
      }
    }

    $('login-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      adminToken = $('admin-token').value.trim();
      if (!adminToken) return;
      try {
        await refresh();
        $('admin-token').value = '';
        $('login').hidden = true;
        $('dashboard').hidden = false;
        showLast();
        message('已进入管理后台。', true);
      } catch (error) {
        adminToken = '';
        message('管理口令无效或网络不可用：' + error.message);
      }
    });

    $('create').addEventListener('click', () => {
      if (busy) return;
      const id = $('code-name').value.trim().toUpperCase();
      if (!/^[A-Z][A-Z0-9_]{2,31}$/.test(id)) {
        message('请输入 3–32 位名称：字母开头，只能包含字母、数字和下划线。');
        $('code-name').focus();
        return;
      }
      if (lastCode()?.pending) {
        message('请先重试上次未确认的创建请求。');
        return;
      }
      if (lastCode() && !confirm('上一枚兑换码还保存在本机，确定已备份并创建新码？')) return;
      const code = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
      saveLast({ id, code, pending: true });
      void sendLast();
    });
    $('retry').addEventListener('click', () => void sendLast());
    $('refresh').addEventListener('click', async () => {
      try { await refresh(); message('列表已更新。', true); }
      catch (error) { message(error.message); }
    });
    $('copy').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(lastCode()?.code || ''); message('兑换码已复制。', true); }
      catch { message('复制失败，请手动选中兑换码复制。'); }
    });
    $('clear').addEventListener('click', () => {
      if (lastCode()?.pending) {
        message('上次创建结果尚未确认，请先重试创建。');
        return;
      }
      if (!confirm('清除后无法从云端找回这枚明文兑换码，确定已备份？')) return;
      saveLast(null);
      message('本机记录已清除。', true);
    });
    $('logout').addEventListener('click', () => {
      adminToken = '';
      $('dashboard').hidden = true;
      $('login').hidden = false;
      $('admin-token').focus();
      message('已退出管理。', true);
    });
  </script>
</body>
</html>`
}
