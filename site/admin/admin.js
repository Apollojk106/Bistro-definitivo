// Scripts do painel (compartilhado entre index.html e login.html)

const MAX_SOURCE_BYTES = 30 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;

// Recorta a imagem (cover, centro), redimensiona e converte para WebP no tamanho exato do espaço.
// Usado pelas fotos do site e pelo cardápio (800x600).
function prepareUploadImage(file, width, height) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\//.test(file.type || '')) {
      reject(new Error('Escolha um arquivo de imagem (JPG, PNG, WebP ou GIF).'));
      return;
    }
    if (file.size > MAX_SOURCE_BYTES) {
      reject(new Error('Imagem muito grande (máximo 30 MB).'));
      return;
    }
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx || !img.naturalWidth || !img.naturalHeight) {
        reject(new Error('Não foi possível ler a imagem.'));
        return;
      }
      const scale = Math.max(width / img.naturalWidth, height / img.naturalHeight);
      const sw = width / scale;
      const sh = height / scale;
      ctx.fillStyle = '#f6efe2';
      ctx.fillRect(0, 0, width, height);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, 0, 0, width, height);
      canvas.toBlob(blob => {
        if (!blob) { reject(new Error('Não foi possível processar a imagem.')); return; }
        if (blob.type !== 'image/webp') {
          reject(new Error('Seu navegador não gerou WebP. Use Chrome, Edge, Firefox ou Safari atualizado.'));
          return;
        }
        if (blob.size > MAX_UPLOAD_BYTES) {
          reject(new Error('A imagem processada ficou maior que 2 MB. Tente outra foto.'));
          return;
        }
        resolve(blob);
      }, 'image/webp', 0.82);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Não foi possível abrir a imagem.'));
    };
    img.src = objectUrl;
  });
}
window.prepareUploadImage = prepareUploadImage;

const loginForm = document.getElementById('login-form');

if (loginForm) {
  const submitBtn = loginForm.querySelector('button[type="submit"]');
  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = document.getElementById('msg');
    msg.textContent = '';
    const user = document.getElementById('user').value.trim();
    const password = document.getElementById('password').value;
    if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Entrando…'; }
    try {
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user, password })
      });
      if (res.ok) {
        window.location.href = '/admin/';
        return;
      }
      const err = await res.json().catch(() => ({}));
      msg.textContent = err.error || 'Falha no login';
    } catch {
      msg.textContent = 'Erro de conexão com o servidor';
    }
    if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Entrar no painel'; }
  });
}

if (document.getElementById('photos-grid')) {
  // Caminho base: servidor serve /images/ de site/images/
  const IMG_BASE = '/images/';

  const PHOTO_CONFIG = [
    { name: 'hero.webp', label: 'Foto de capa (Hero)', hint: 'Tela cheia da primeira seção. O recorte é feito no centro.', width: 1920, height: 1080, portrait: false },
    { name: 'prato-1.webp', label: 'Prato 1 (Destaque)', hint: 'Foto do primeiro prato em destaque. O recorte é feito no centro.', width: 800, height: 1000, portrait: true },
    { name: 'prato-2.webp', label: 'Prato 2 (Destaque)', hint: 'Foto do segundo prato em destaque. O recorte é feito no centro.', width: 800, height: 1000, portrait: true },
    { name: 'prato-3.webp', label: 'Prato 3 (Destaque)', hint: 'Foto do terceiro prato em destaque. O recorte é feito no centro.', width: 800, height: 1000, portrait: true },
    ...[1, 2, 3, 4, 5, 6].map(n => ({
      name: `galeria-${n}.webp`,
      label: `Galeria ${n}`,
      hint: `Foto ${n} da galeria. O texto sobre a foto vem do painel “Galeria”.`,
      width: 800,
      height: 1000,
      portrait: true
    }))
  ];

  const photosGrid = document.getElementById('photos-grid');
  const msgEl = document.getElementById('msg');
  const saveBtn = document.getElementById('save-btn');
  const statusEl = document.getElementById('status');
  saveBtn.disabled = true;
  saveBtn.textContent = 'Verificando acesso…';

  const pending = new Map();    // idx -> Blob processado, pronto para envio
  const jobs = new Map();       // idx -> Promise do processamento em andamento
  const previewUrls = new Map(); // idx -> objectURL do preview processado

  function setPreview(preview, cfg, src, badge) {
    preview.replaceChildren();
    if (badge) {
      const b = document.createElement('span');
      b.className = 'current-badge';
      b.textContent = badge;
      preview.appendChild(b);
    }
    const img = document.createElement('img');
    img.src = src;
    img.alt = cfg.label;
    preview.appendChild(img);
  }

  function resetPreview(idx, cfg, preview) {
    pending.delete(idx);
    if (previewUrls.has(idx)) {
      URL.revokeObjectURL(previewUrls.get(idx));
      previewUrls.delete(idx);
    }
    setPreview(preview, cfg, IMG_BASE + cfg.name + '?v=' + Date.now(), 'Atual');
  }

  function renderPhotoFields() {
    photosGrid.replaceChildren();
    previewUrls.forEach(url => URL.revokeObjectURL(url));
    previewUrls.clear();
    pending.clear();
    jobs.clear();
    PHOTO_CONFIG.forEach((cfg, idx) => {
      const field = document.createElement('div');
      field.className = 'photo-field';

      const preview = document.createElement('div');
      preview.className = 'photo-preview' + (cfg.portrait ? ' is-portrait' : '');
      preview.id = `preview-${idx}`;
      setPreview(preview, cfg, IMG_BASE + cfg.name + '?v=' + Date.now(), 'Atual');

      const label = document.createElement('label');
      label.htmlFor = `photo-${idx}`;
      label.textContent = cfg.label;

      const input = document.createElement('input');
      input.type = 'file';
      input.id = `photo-${idx}`;
      input.name = `photo-${idx}`;
      input.accept = 'image/jpeg,image/png,image/webp,image/gif';
      input.dataset.filename = cfg.name;

      const hint = document.createElement('p');
      hint.className = 'hint';
      hint.textContent = `${cfg.hint} Saída: ${cfg.width}×${cfg.height} WebP.`;

      const status = document.createElement('p');
      status.className = 'photo-status';
      status.setAttribute('role', 'status');
      status.textContent = 'Nenhuma alteração';

      field.append(preview, label, input, hint, status);
      photosGrid.appendChild(field);

      input.addEventListener('change', () => {
        const file = input.files[0];
        pending.delete(idx);
        jobs.delete(idx);
        status.className = 'photo-status';
        if (!file) {
          resetPreview(idx, cfg, preview);
          status.textContent = 'Nenhuma alteração';
          return;
        }
        status.textContent = 'Preparando imagem…';
        const job = prepareUploadImage(file, cfg.width, cfg.height).then(blob => {
          if (input.files[0] !== file) return;
          if (previewUrls.has(idx)) URL.revokeObjectURL(previewUrls.get(idx));
          const url = URL.createObjectURL(blob);
          previewUrls.set(idx, url);
          pending.set(idx, blob);
          setPreview(preview, cfg, url, 'Nova');
          status.textContent = `Pronta para salvar · ${cfg.width}×${cfg.height} · ${Math.round(blob.size / 1024)} KB`;
        }).catch(err => {
          if (input.files[0] === file) input.value = '';
          resetPreview(idx, cfg, preview);
          status.className = 'photo-status error';
          status.textContent = err.message || 'Não foi possível preparar a imagem.';
        });
        jobs.set(idx, job);
      });
    });
  }

  function showMsg(text, isError = false) {
    msgEl.textContent = text;
    msgEl.className = 'msg ' + (isError ? 'error' : 'success');
  }

  async function checkApi() {
    try {
      const res = await fetch('/api/health');
      if (res.ok) {
        statusEl.textContent = 'Conectado ao servidor';
        statusEl.style.color = '#1b6b3a';
      } else throw new Error();
    } catch {
      statusEl.textContent = 'Modo local (sem API de upload)';
      statusEl.style.color = '#b3261e';
    }
  }

  async function uploadPhoto(blob, filename) {
    const formData = new FormData();
    formData.append('file', blob, filename);
    formData.append('filename', filename);
    const res = await fetch('/api/upload', { method: 'POST', body: formData, credentials: 'include' });
    if (res.status === 401) {
      window.location.href = '/admin/login.html';
      throw new Error('Sessão expirada. Faça login novamente.');
    }
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Erro desconhecido' }));
      throw new Error(err.error || 'Falha no upload');
    }
    return res.json();
  }

  saveBtn.addEventListener('click', async () => {
    // Verifica autenticação antes de permitir upload
    const authRes = await fetch('/api/me', { credentials: 'include' });
    if (!authRes.ok) {
      showMsg('Sessão expirada. Faça login novamente.', true);
      window.location.href = '/admin/login.html';
      return;
    }

    saveBtn.disabled = true;
    saveBtn.textContent = 'Salvando…';
    const resetBtn = () => {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Salvar todas as alterações';
    };

    // Espera imagens que ainda estão sendo recortadas/convertidas
    if (jobs.size) {
      showMsg('Preparando imagens…', false);
      await Promise.all([...jobs.values()]);
      jobs.clear();
    }

    const filesToUpload = [];
    PHOTO_CONFIG.forEach((cfg, idx) => {
      const blob = pending.get(idx);
      if (blob) filesToUpload.push({ blob, filename: cfg.name, label: cfg.label });
    });

    let contentSaved = false;
    if (window.ConteudoAdmin) {
      try {
        await window.ConteudoAdmin.save();
        contentSaved = true;
      } catch (err) {
        showMsg(`Erro ao salvar textos: ${err.message}`, true);
        resetBtn();
        return;
      }
    }

    let successCount = 0;
    for (const item of filesToUpload) {
      try {
        await uploadPhoto(item.blob, item.filename);
        successCount++;
        if (successCount < filesToUpload.length) showMsg(`${successCount}/${filesToUpload.length} fotos enviadas…`, false);
      } catch (err) {
        showMsg(`${contentSaved ? 'Textos salvos, mas erro' : 'Erro'} ao enviar "${item.label}": ${err.message}`, true);
        resetBtn();
        return;
      }
    }

    const parts = [];
    if (contentSaved) parts.push('textos salvos');
    if (successCount) parts.push(`${successCount} foto(s) atualizada(s)`);
    showMsg(parts.length ? `✅ ${parts.join(' e ')}! Recarregue o site para ver as mudanças.` : 'Nenhuma alteração para salvar.', false);
    if (successCount) renderPhotoFields();
    resetBtn();
  });

  document.getElementById('btn-logout').addEventListener('click', async () => {
    await fetch('/admin/logout', { method: 'POST', credentials: 'include' });
    window.location.href = '/admin/login.html';
  });

  async function checkAuth() {
    try {
      const res = await fetch('/api/me', { credentials: 'include' });
      if (res.ok) {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Salvar todas as alterações';
      } else {
        window.location.href = '/admin/login.html';
      }
    } catch {
      window.location.href = '/admin/login.html';
    }
  }

  renderPhotoFields();
  checkApi();
  checkAuth();
}
