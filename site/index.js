// Carrega /api/conteudo (Firestore) com fallback para /admin/conteudo.json (local)
// Cache localStorage: {versao, dados} -> paint imediato + revalidação background
(() => {
  const API_URL = '/api/conteudo';
  const LOCAL_URL = '/admin/conteudo.json';
  const CACHE_KEY = 'bistro-conteudo-cache';
  const DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

  const byId = id => document.getElementById(id);
  const str = value => (typeof value === 'string' ? value : '');

  function setText(id, value) {
    if (typeof value !== 'string') return;
    const el = byId(id);
    if (el) el.textContent = value;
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

  function safeHttpUrl(value) {
    const raw = str(value).trim();
    return /^https?:\/\//i.test(raw) ? raw : '';
  }

  function instagramHandle(value) {
    const raw = str(value).trim();
    if (!raw) return '';
    let handle = raw;
    if (/^https?:\/\//i.test(raw)) {
      try {
        const url = new URL(raw);
        if (!/(^|\.)instagram\.com$/i.test(url.hostname)) return '';
        handle = url.pathname.replace(/^\/+/, '').split('/')[0];
      } catch {
        return '';
      }
    }
    return handle.replace(/^@+/, '').replace(/[?#].*$/, '').trim();
  }

  function instagramUrl(value) {
    const handle = instagramHandle(value);
    return handle ? 'https://www.instagram.com/' + encodeURIComponent(handle) + '/' : 'https://www.instagram.com/';
  }

  function instagramDisplay(value) {
    const handle = instagramHandle(value);
    return handle ? '@' + handle : str(value).trim();
  }

  function whatsappUrl(phone, message) {
    let digits = str(phone).replace(/\D/g, '');
    if (digits.length < 10) return '';
    if (digits.length === 10 || digits.length === 11) digits = '55' + digits;
    const text = str(message).trim();
    return 'https://wa.me/' + digits + (text ? '?text=' + encodeURIComponent(text) : '');
  }

  function mapEmbedUrl(link, fallbackQuery) {
    let query = fallbackQuery || '';
    try {
      const url = new URL(link);
      const q = url.searchParams.get('q') || url.searchParams.get('query') || url.searchParams.get('destination');
      if (q) query = q;
    } catch { }
    return 'https://maps.google.com/maps?q=' + encodeURIComponent(query) + '&output=embed';
  }

  function parseHorario(texto) {
    const t = str(texto).trim();
    if (/^fechado$/i.test(t)) return { fechado: true };
    const m = t.match(/^(\d{1,2}):(\d{2})\s*[–—-]\s*(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    const abre = Number(m[1]) * 60 + Number(m[2]);
    const fecha = Number(m[3]) * 60 + Number(m[4]);
    return fecha > abre ? { abre, fecha } : null;
  }

  function horaLabel(minutos) {
    const h = Math.floor(minutos / 60);
    const m = minutos % 60;
    return h + 'h' + (m ? String(m).padStart(2, '0') : '');
  }

  function agoraSaoPaulo() {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Sao_Paulo', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
      }).formatToParts(new Date());
      const get = tipo => (parts.find(p => p.type === tipo) || {}).value || '';
      const mapa = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
      const dia = mapa[get('weekday')];
      const h = parseInt(get('hour'), 10) % 24;
      const m = parseInt(get('minute'), 10);
      if (dia === undefined || !Number.isFinite(h) || !Number.isFinite(m)) return null;
      return { dia, minutos: h * 60 + m };
    } catch {
      return null;
    }
  }

  function calcularStatus(agora, horarios, topo) {
    if (!agora || !Array.isArray(horarios) || horarios.length !== 7) return null;
    const semana = horarios.map(h => parseHorario(h && h.horario));
    if (semana.some(h => !h)) return null;
    const hoje = semana[agora.dia];
    if (!hoje.fechado && agora.minutos >= hoje.abre && agora.minutos < hoje.fecha) {
      return { aberto: true, texto: `${topo.statusAberto} · ${topo.statusFecha} ${horaLabel(hoje.fecha)}` };
    }
    for (let i = 0; i < 7; i++) {
      const dia = (agora.dia + i) % 7;
      const h = semana[dia];
      if (h.fechado) continue;
      if (i === 0 && agora.minutos >= h.abre) continue;
      const quando = i === 0 ? 'hoje' : (i === 1 ? 'amanhã' : DIAS[dia]);
      return { aberto: false, texto: `${topo.statusFechado} · ${topo.statusAbre} ${quando} às ${horaLabel(h.abre)}` };
    }
    return { aberto: false, texto: topo.statusFechado };
  }

  function renderHorarios(horarios, agora) {
    const list = byId('hours-list');
    if (!list || !Array.isArray(horarios)) return;
    list.replaceChildren(...horarios.slice(0, 7).map((h, index) => {
      const horario = str(h && h.horario).trim();
      const row = document.createElement('div');
      row.className = 'hours-row';
      if (agora && agora.dia === index) row.classList.add('is-today');
      if (/^fechado$/i.test(horario)) row.classList.add('is-closed');
      const dt = document.createElement('dt');
      dt.textContent = str(h && h.dia) + (agora && agora.dia === index ? ' (hoje)' : '');
      const dd = document.createElement('dd');
      dd.textContent = horario;
      row.append(dt, dd);
      return row;
    }));
  }

  function applyImages(data) {
    if (!data || !data.imagens) return;
    const imgMap = data.imagens;
    // Hero
    if (imgMap['hero.webp']) {
      const heroImg = byId('hero-img') || document.querySelector('.hero-img');
      if (heroImg) heroImg.src = imgMap['hero.webp'];
    }
    // Logo (header + footer)
    if (imgMap['logo.webp']) {
      document.querySelectorAll('img[src*="logo"]').forEach(img => {
        img.src = imgMap['logo.webp'];
      });
    }
    // Pratos (destaques)
    for (let i = 1; i <= 3; i++) {
      const key = `prato-${i}.webp`;
      if (imgMap[key]) {
        const img = byId(`dish-${i}-img`);
        if (img) img.src = imgMap[key];
      }
    }
    // Galeria
    for (let i = 1; i <= 6; i++) {
      const key = `galeria-${i}.webp`;
      if (imgMap[key]) {
        const img = byId(`gallery-${i}-img`);
        if (img) img.src = imgMap[key];
      }
    }
  }

  function apply(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    const r = data.restaurante || {};
    const topo = data.topo || {};
    const nome = str(r.nome).trim();
    const telefone = str(r.telefone).trim();
    const whats = whatsappUrl(telefone, r.mensagemWhatsapp);
    const instaUrl = instagramUrl(r.instagram);
    const instaText = instagramDisplay(r.instagram);

    // Identidade
    if (nome) {
      setText('brand-name', nome);
      setText('footer-brand-name', nome);
      document.title = nome + (str(r.subtitulo).trim() ? ' | ' + str(r.subtitulo).trim() : '');
    }
    setText('brand-subtitle', r.subtitulo);
    setText('footer-brand-subtitle', r.subtitulo);
    document.querySelectorAll('.js-instagram').forEach(link => {
      link.href = instaUrl;
      if (instaText) link.textContent = instaText;
    });

    // Barra do topo: status + endereço
    setText('topline-address', r.endereco);
    const horarios = Array.isArray(r.horarios) ? r.horarios : [];
    const agora = agoraSaoPaulo();
    const status = calcularStatus(agora, horarios, topo);
    if (status) {
      setText('status-text', status.texto);
      const topbar = byId('topbar');
      if (topbar) topbar.classList.toggle('is-closed', !status.aberto);
    }

    // WhatsApp links
    if (whats) document.querySelectorAll('.js-whatsapp').forEach(link => { link.href = whats; });
    setText('header-whatsapp', topo.botaoTopo);
    setText('visit-whatsapp', topo.botaoTopo);
    setText('hero-primary', topo.heroBotaoPrincipal);
    setText('floating-whatsapp-text', topo.botaoFlutuante);
    const floating = byId('floating-whatsapp');
    if (floating && str(topo.botaoFlutuante).trim()) floating.setAttribute('aria-label', topo.botaoFlutuante.trim());
    const footerPhone = byId('footer-phone');
    if (footerPhone && telefone) {
      footerPhone.textContent = telefone;
      footerPhone.setAttribute('aria-label', 'WhatsApp ' + telefone);
    }

    // Hero + sobre
    setText('hero-eyebrow', topo.heroSelo);
    setText('hero-title', topo.heroTitulo);
    setText('hero-text', topo.heroTexto);
    setText('hero-secondary', topo.heroBotaoSecundario);
    const sobre = data.sobre || {};
    setText('about-eyebrow', sobre.selo);
    setText('about-title', sobre.titulo);
    setText('about-link', sobre.link);
    const paragrafos = str(sobre.texto).split(/\r?\n+/).map(line => line.trim()).filter(Boolean);
    const aboutText = byId('about-text');
    if (aboutText && paragrafos.length) {
      aboutText.replaceChildren(...paragrafos.map(text => {
        const p = document.createElement('p');
        p.textContent = text;
        return p;
      }));
    }

    // Faixa de números
    const numeros = data.numeros || {};
    [['1', 'nota'], ['2', 'avaliacoes'], ['3', 'anos']].forEach(([n, chave]) => {
      setText(`stat-${n}-value`, numeros[chave + 'Valor']);
      setText(`stat-${n}-label`, numeros[chave + 'Rotulo']);
    });

    // Destaques
    const destaques = data.destaques || {};
    setText('highlights-eyebrow', destaques.selo);
    setText('highlights-title', destaques.titulo);
    setText('highlights-text', destaques.texto);
    setText('highlights-cardapio', destaques.linkCardapio);
    const botaoPrato = str(destaques.botao).trim() || 'Quero pedir pelo WhatsApp';
    const itensDestaque = Array.isArray(destaques.itens) ? destaques.itens : [];
    for (let i = 0; i < 3; i++) {
      const n = i + 1;
      const item = itensDestaque[i] || {};
      const titulo = str(item.titulo).trim();
      setText(`dish-${n}-title`, titulo);
      setText(`dish-${n}-text`, item.descricao);
      const img = byId(`dish-${n}-img`);
      if (img && titulo) img.alt = titulo;
      const link = byId(`dish-${n}-whatsapp`);
      if (link) {
        const mensagem = str(item.mensagemWhatsapp).trim() || (titulo ? `Olá! Quero pedir: ${titulo}.` : '');
        const url = whatsappUrl(telefone, mensagem);
        if (url) link.href = url;
        link.textContent = botaoPrato;
      }
    }

    // Galeria
    const galeria = data.galeria || {};
    setText('gallery-eyebrow', galeria.selo);
    setText('gallery-title', galeria.titulo);
    setText('gallery-text', galeria.texto);
    const fotos = Array.isArray(galeria.fotos) ? galeria.fotos : [];
    for (let i = 1; i <= 6; i++) {
      const legenda = str(fotos[i - 1] && fotos[i - 1].legenda).trim();
      const fig = byId(`gallery-fig-${i}`);
      if (!fig) continue;
      fig.hidden = !legenda;
      if (!legenda) continue;
      setText(`gallery-${i}-caption`, legenda);
      const img = byId(`gallery-${i}-img`);
      if (img) img.alt = legenda;
    }

    // Depoimentos
    const dep = data.depoimentos || {};
    setText('reviews-eyebrow', dep.selo);
    setText('reviews-title', dep.titulo);
    setText('reviews-text', dep.texto);
    setText('reviews-link-text', dep.linkTexto);
    const reviewsUrl = safeHttpUrl(dep.link);
    const reviewsLink = byId('reviews-link');
    if (reviewsLink) {
      if (reviewsUrl) reviewsLink.href = reviewsUrl;
      else reviewsLink.hidden = true;
    }
    const depoimentos = Array.isArray(dep.itens) ? dep.itens : [];
    let depoimentosVisiveis = 0;
    for (let i = 0; i < 3; i++) {
      const card = byId(`review-${i + 1}`);
      if (!card) continue;
      const item = depoimentos[i] || {};
      const nome = str(item.nome).trim();
      const texto = str(item.texto).trim();
      const valido = Boolean(nome && texto);
      card.hidden = !valido;
      if (!valido) continue;
      depoimentosVisiveis++;
      setText(`review-${i + 1}-name`, nome);
      setText(`review-${i + 1}-text`, texto);
      const nota = Math.min(5, Math.max(1, parseInt(item.nota, 10) || 5));
      const stars = byId(`review-${i + 1}-stars`);
      if (stars) {
        stars.textContent = '★'.repeat(nota) + '☆'.repeat(5 - nota);
        stars.setAttribute('aria-label', `Nota ${nota} de 5`);
      }
    }
    const reviewsSection = byId('avaliacoes');
    if (reviewsSection && !depoimentosVisiveis && !reviewsUrl) reviewsSection.hidden = true;

    // FAQ
    const faq = data.faq || {};
    setText('faq-eyebrow', faq.selo);
    setText('faq-title', faq.titulo);
    setText('faq-text', faq.texto);
    const perguntas = Array.isArray(faq.itens) ? faq.itens : [];
    for (let i = 0; i < 7; i++) {
      const el = byId(`faq-item-${i + 1}`);
      if (!el) continue;
      const item = perguntas[i] || {};
      const pergunta = str(item.pergunta).trim();
      const resposta = str(item.resposta).trim();
      const valido = Boolean(pergunta && resposta);
      el.hidden = !valido;
      if (!valido) continue;
      setText(`faq-${i + 1}-q`, pergunta);
      setText(`faq-${i + 1}-a`, resposta);
    }

    // Como chegar
    const loc = data.localizacao || {};
    setText('visit-eyebrow', loc.selo);
    setText('visit-title', loc.titulo);
    setText('visit-text', loc.texto);
    setText('visit-address', r.endereco);
    setText('hours-title', loc.horariosTitulo);
    setText('visit-route', loc.link);
    setText('map-title', loc.mapaTitulo);
    setText('map-text', loc.mapaTexto);
    const routeUrl = safeHttpUrl(loc.mapaLink);
    const routeLink = byId('visit-route');
    if (routeLink) {
      routeLink.hidden = !routeUrl;
      if (routeUrl) routeLink.href = routeUrl;
    }
    renderHorarios(horarios, agora);
    const mapBox = byId('map-box');
    const mapSlot = byId('map-slot');
    if (mapBox && mapSlot) {
      const embed = mapEmbedUrl(routeUrl, [nome, str(r.endereco).trim()].filter(Boolean).join(', '));
      mapBox.addEventListener('toggle', () => {
        if (!mapBox.open || mapSlot.firstChild) return;
        const iframe = document.createElement('iframe');
        iframe.src = embed;
        iframe.title = 'Mapa de ' + (nome || 'localização') + ' no Google Maps';
        iframe.loading = 'lazy';
        iframe.referrerPolicy = 'no-referrer-when-downgrade';
        iframe.allowFullscreen = true;
        mapSlot.appendChild(iframe);
      });
    }

    // Rodapé
    const rodape = data.rodape || {};
    setText('footer-text', rodape.texto);
    setText('footer-contact-title', rodape.contatoTitulo);
    setText('footer-social-title', rodape.redesTitulo);
    setText('footer-address', r.endereco);
    setText('footer-privacy', rodape.politicaTexto);
    const razao = str(rodape.razaoSocial).trim();
    const cnpj = str(rodape.cnpj).trim();
    const legal = byId('footer-legal');
    if (legal) {
      setText('footer-razao', razao);
      setText('footer-cnpj', cnpj ? 'CNPJ ' + cnpj : '');
      legal.hidden = !razao && !cnpj;
    }

    // Imagens
    applyImages(data);
  }

  async function load() {
    // 1. Paint imediato do cache localStorage (se houver)
    const cache = readCache();
    if (cache?.dados) {
      apply(cache.dados);
    }

    // 2. Revalidação background
    try {
      const { data, version, fromCache } = await fetchWithEtag(API_URL, cache);
      if (!fromCache && data) {
        apply(data);
        writeCache(data, version);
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
      apply(data);
      writeCache(data, data.versao || Date.now());
    } catch {
      /* mantém o conteúdo padrão do HTML */
    }
  }

  load();
})();