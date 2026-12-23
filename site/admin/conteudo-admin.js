// Carrega e salva os textos do index a partir de /admin/conteudo.json.
(() => {
  const form = document.getElementById('admin-form');
  if (!form) return;

  const URL = '/api/conteudo';
  const fields = [...form.querySelectorAll('[data-conteudo]')];
  const loadMsg = document.getElementById('conteudo-load-msg');
  let loaded = false;

  function getPath(obj, path) {
    return path.split('.').reduce((value, key) => (value == null ? undefined : value[key]), obj);
  }

  function setPath(obj, path, value) {
    const keys = path.split('.');
    // Guarda contra __proto__, constructor e prototype pollution
    if (keys.some(key => key === '__proto__' || key === 'constructor' || key === 'prototype')) return;

    function assign(node, index) {
      const key = keys[index];
      if (index === keys.length - 1) {
        node[key] = value;
        return;
      }
      const nextIsIndex = /^\d+$/.test(keys[index + 1]);
      let current = Object.prototype.hasOwnProperty.call(node, key) ? node[key] : undefined;
      if (!current || typeof current !== 'object' || Array.isArray(current) !== nextIsIndex) {
        current = nextIsIndex ? [] : {};
        node[key] = current;
      }
      assign(current, index + 1);
    }

    assign(obj, 0);
  }

  function collect() {
    const data = {};
    fields.forEach(field => setPath(data, field.dataset.conteudo, field.value.trim()));
    return data;
  }

  async function load() {
    try {
      const res = await fetch(URL, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Formato inválido');
      fields.forEach(field => {
        const value = getPath(data, field.dataset.conteudo);
        if (value !== undefined && value !== null) field.value = String(value);
      });
      loaded = true;
      if (loadMsg) loadMsg.className = 'msg';
    } catch {
      loaded = false;
      if (loadMsg) {
        loadMsg.textContent = 'Não foi possível carregar o conteúdo salvo. Recarregue a página antes de salvar.';
        loadMsg.className = 'msg error';
      }
    }
  }

  const ready = load();

  async function save() {
    await ready;
    if (!loaded) throw new Error('Conteúdo do site não carregado. Recarregue a página antes de salvar.');
    const res = await fetch('/api/conteudo', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(collect())
    });
    if (res.status === 401) {
      window.location.href = '/jk/login';
      throw new Error('Sessão expirada. Faça login novamente.');
    }
    const body = await res.json().catch(() => null);
    if (!res.ok || !body || body.ok !== true) {
      throw new Error((body && body.error) || 'Não foi possível salvar o conteúdo do site.');
    }
  }

  window.ConteudoAdmin = { save };
})();
