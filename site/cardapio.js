// Renderiza o cardápio público a partir de /api/cardapio (Firestore) com fallback para /admin/cardapio/cardapio.json (local)
// Cache localStorage: {versao, dados} -> paint imediato + revalidação background
(() => {
  const content = document.getElementById('menu-content');
  const nav = document.getElementById('category-nav');
  const searchInput = document.getElementById('menu-search');
  const searchStatus = document.getElementById('menu-search-status');
  if (!content || !nav) return;

  const API_URL = '/api/cardapio';
  const LOCAL_URL = '/admin/cardapio/cardapio.json';
  const CACHE_KEY = 'bistro-cardapio-cache';
  const priceFormatter = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

  let menuData = null;
  let currentQuery = '';

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function readCache() {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch { return null; }
  }

  function writeCache(data, version) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ versao: version, dados: data, ts: Date.now() }));
    } catch { /* ignore quota */ }
  }

  async function fetchWithEtag(url, cache) {
    const headers = {};
    if (cache?.versao) headers['If-None-Match'] = `"${cache.versao}"`;
    const res = await fetch(url, { headers, cache: 'no-store' });
    if (res.status === 304) return { data: null, version: cache.versao, fromCache: true };
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const etag = res.headers.get('ETag');
    const version = etag ? etag.replace(/^"|"$/g, '') : (data.versao || Date.now());
    return { data, version, fromCache: false };
  }

  function normalize(text) {
    return String(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  }

  function formatPrice(value) {
    const number = Number(value);
    return priceFormatter.format(Number.isFinite(number) ? number : 0);
  }

  function hideNav() {
    nav.replaceChildren();
    nav.hidden = true;
  }

  function clearSearch() {
    if (searchInput) searchInput.value = '';
    currentQuery = '';
    if (searchStatus) searchStatus.textContent = '';
    if (menuData) renderMenu(menuData, '');
    if (searchInput) searchInput.focus();
  }

  function showState(message, withRetry = false) {
    content.replaceChildren();
    const box = el('div', 'menu-state');
    box.setAttribute('role', 'status');
    box.appendChild(el('p', '', message));
    if (withRetry) {
      const retry = el('button', 'button', 'Tentar novamente');
      retry.type = 'button';
      retry.addEventListener('click', loadMenu);
      box.appendChild(retry);
    }
    content.appendChild(box);
    hideNav();
    if (searchStatus) searchStatus.textContent = '';
  }

  function showNoResults(query) {
    content.replaceChildren();
    const box = el('div', 'menu-state');
    box.setAttribute('role', 'status');
    box.appendChild(el('p', '', `Nenhum prato encontrado para “${query}”.`));
    const clear = el('button', 'button', 'Limpar busca');
    clear.type = 'button';
    clear.addEventListener('click', clearSearch);
    box.appendChild(clear);
    content.appendChild(box);
    hideNav();
    if (searchStatus) searchStatus.textContent = '0 resultados';
  }

  function buildCard(nome, item) {
    const card = el('article', 'menu-card');
    const media = el('div', 'menu-card-media');
    if (item && item.imagem) {
      const img = document.createElement('img');
      img.src = item.imagem;
      img.alt = nome;
      img.loading = 'lazy';
      img.addEventListener('error', () => {
        media.replaceChildren();
        media.classList.add('placeholder');
        media.textContent = 'Sem foto';
      });
      media.appendChild(img);
    } else {
      media.classList.add('placeholder');
      media.textContent = 'Sem foto';
    }
    card.appendChild(media);

    const info = el('div', 'menu-card-info');
    const top = el('div', 'menu-card-top');
    top.appendChild(el('h3', '', nome));
    top.appendChild(el('span', 'menu-price', formatPrice(item && item.valor)));
    info.appendChild(top);
    if (item && item.descricao) info.appendChild(el('p', 'menu-description', item.descricao));
    card.appendChild(info);
    return card;
  }

  function renderMenu(data, query) {
    const normalizedQuery = normalize((query || '').trim());
    const categories = [];

    Object.entries(data && typeof data === 'object' && !Array.isArray(data) ? data : {}).forEach(([categoria, itens]) => {
      const entries = Object.entries(itens && typeof itens === 'object' && !Array.isArray(itens) ? itens : {});
      const list = normalizedQuery
        ? entries.filter(([nome]) => normalize(nome).includes(normalizedQuery))
        : entries;
      if (normalizedQuery && !list.length) return;
      categories.push([categoria, list]);
    });

    if (!categories.length) {
      if (normalizedQuery) showNoResults(query.trim());
      else showState('Cardápio em breve.');
      return;
    }

    content.replaceChildren();
    nav.replaceChildren();
    let total = 0;

    categories.forEach(([categoria, list], index) => {
      total += list.length;
      const sectionId = `categoria-${index + 1}`;
      const section = el('section', 'menu-category');
      section.id = sectionId;
      section.setAttribute('aria-labelledby', `${sectionId}-titulo`);

      const heading = el('div', 'menu-category-heading');
      const title = el('h2', '', categoria);
      title.id = `${sectionId}-titulo`;
      heading.appendChild(title);
      heading.appendChild(el('span', 'menu-category-count', `${list.length} ${list.length === 1 ? 'item' : 'itens'}`));
      section.appendChild(heading);

      const grid = el('div', 'items-grid');
      list.forEach(([nome, item]) => grid.appendChild(buildCard(nome, item)));
      if (!list.length) grid.appendChild(el('p', 'menu-state', 'Nenhum item nesta categoria por enquanto.'));
      section.appendChild(grid);
      content.appendChild(section);

      const link = el('a', '', categoria);
      link.href = `#${sectionId}`;
      nav.appendChild(link);
    });
    nav.hidden = categories.length < 2;
    if (searchStatus) {
      searchStatus.textContent = normalizedQuery
        ? `${total} ${total === 1 ? 'resultado' : 'resultados'}`
        : '';
    }
  }

  async function loadMenu() {
    // 1. Paint imediato do cache localStorage (se houver)
    const cache = readCache();
    if (cache?.dados) {
      menuData = cache.dados;
      renderMenu(menuData, currentQuery);
    } else {
      showState('Carregando cardápio…');
    }

    // 2. Revalidação background
    try {
      const { data, version, fromCache } = await fetchWithEtag(API_URL, cache);
      if (!fromCache && data) {
        menuData = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
        renderMenu(menuData, currentQuery);
        writeCache(menuData, version);
      } else if (fromCache && cache?.dados) {
        // 304 - cache ainda válido, já aplicado
      }
      return;
    } catch (e) {
      console.warn('API falhou, tentando fallback local:', e.message);
    }

    // Fallback local
    try {
      const res = await fetch(LOCAL_URL, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      menuData = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
      renderMenu(menuData, currentQuery);
      writeCache(menuData, data.versao || Date.now());
    } catch {
      if (!menuData) {
        menuData = null;
        showState('Não foi possível carregar o cardápio agora.', true);
      }
    }
  }

  // Mantém WhatsApp e endereço iguais aos do index (fonte: /api/conteudo com fallback local)
  async function loadContato() {
    const API_CONTEUDO = '/api/conteudo';
    const LOCAL_CONTEUDO = '/admin/conteudo.json';
    try {
      let res = await fetch(API_CONTEUDO, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const r = data && data.restaurante;
      if (r) applyContato(r);
      return;
    } catch {
      console.warn('API conteudo falhou, tentando fallback local');
    }
    try {
      const res = await fetch(LOCAL_CONTEUDO, { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      const r = data && data.restaurante;
      if (r) applyContato(r);
    } catch { /* mantém os valores padrão do HTML */ }
  }

  function applyContato(r) {
    let digits = String(r.telefone || '').replace(/\D/g, '');
    if (digits.length === 10 || digits.length === 11) digits = '55' + digits;
    if (digits.length >= 10) {
      const msg = String(r.mensagemWhatsapp || '').trim();
      const href = 'https://wa.me/' + digits + (msg ? '?text=' + encodeURIComponent(msg) : '');
      document.querySelectorAll('.js-whatsapp').forEach(link => { link.href = href; });
    }
    const endereco = document.getElementById('menu-topline-address');
    if (endereco && String(r.endereco || '').trim()) endereco.textContent = r.endereco.trim();
  }

  if (searchInput) {
    searchInput.addEventListener('input', () => {
      currentQuery = searchInput.value;
      if (menuData) renderMenu(menuData, currentQuery);
    });
  }

  loadContato();
  loadMenu();
})();