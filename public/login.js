(() => {
  const tabs = document.querySelectorAll('.auth-tab');
  const loginForm = document.getElementById('loginForm');
  const registerForm = document.getElementById('registerForm');
  const loginError = document.getElementById('loginError');
  const registerError = document.getElementById('registerError');

  function showTab(name) {
    tabs.forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    loginForm.hidden = name !== 'login';
    registerForm.hidden = name !== 'register';
    loginError.hidden = true;
    registerError.hidden = true;
  }

  tabs.forEach((tab) => tab.addEventListener('click', () => showTab(tab.dataset.tab)));

  async function postJson(url, body) {
    const res = await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* ignore */
    }
    if (!res.ok) throw new Error((data && data.error) || `请求失败 (${res.status})`);
    return data;
  }

  function setLoading(form, loading) {
    const btn = form.querySelector('button[type="submit"]');
    if (!btn) return;
    if (loading) {
      btn.dataset.text = btn.textContent;
      btn.textContent = '请稍候…';
      btn.disabled = true;
    } else {
      btn.textContent = btn.dataset.text || btn.textContent;
      btn.disabled = false;
    }
  }

  loginForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    loginError.hidden = true;
    const username = loginForm.username.value.trim();
    const password = loginForm.password.value;
    if (!username || !password) {
      loginError.textContent = '请输入账号和密码';
      loginError.hidden = false;
      return;
    }
    setLoading(loginForm, true);
    try {
      await postJson('/api/auth/login', { username, password });
      location.href = '/console';
    } catch (err) {
      loginError.textContent = err.message;
      loginError.hidden = false;
      setLoading(loginForm, false);
    }
  });

  registerForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    registerError.hidden = true;
    const username = registerForm.username.value.trim();
    const password = registerForm.password.value;
    const confirm = registerForm.confirm.value;
    if (!username || !password) {
      registerError.textContent = '请输入账号和密码';
      registerError.hidden = false;
      return;
    }
    if (password !== confirm) {
      registerError.textContent = '两次输入的密码不一致';
      registerError.hidden = false;
      return;
    }
    setLoading(registerForm, true);
    try {
      await postJson('/api/auth/register', { username, password });
      location.href = '/console';
    } catch (err) {
      registerError.textContent = err.message;
      registerError.hidden = false;
      setLoading(registerForm, false);
    }
  });

  // 已登录则直接进入控制台
  fetch('/api/auth/me', { credentials: 'same-origin' })
    .then((res) => {
      if (res.ok) location.href = '/console';
    })
    .catch(() => {});
})();
