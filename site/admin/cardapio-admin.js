// Visualizador/editor do cardápio no painel admin.
(() => {
  const menuSection = document.getElementById('cardapio');
  if (!menuSection) return;

  const MENU_URL = '/api/cardapio';
  const IMAGE_WIDTH = 640;
  const IMAGE_HEIGHT = 480;
  const NEW_CATEGORY = '__nova_categoria__';

  const menuList = document.getElementById('menu-list');
  const menuMsg = document.getElementById('menu-msg');
  const addCategoryBtn = document.getElementById('add-category-btn');
  const addItemBtn = document.getElementById('add-item-btn');

  const categoryDialog = document.getElementById('category-dialog');
  const categoryForm = document.getElementById('category-form');
  const categoryDialogTitle = document.getElementById('category-dialog-title');
  const categoryName = document.getElementById('category-name');
  const categoryFormMsg = document.getElementById('category-form-msg');
  const categoryCancel = document.getElementById('category-cancel');
  const categorySave = document.getElementById('category-save');

  const itemDialog = document.getElementById('item-dialog');
  const itemForm = document.getElementById('item-form');
  const itemDialogTitle = document.getElementById('item-dialog-title');
  const itemName = document.getElementById('item-name');
  const itemCategory = document.getElementById('item-category');
  const itemNewCategoryField = document.getElementById('item-new-category-field');
  const itemNewCategory = document.getElementById('item-new-category');
  const itemPrice = document.getElementById('item-price');
  const itemDescription = document.getElementById('item-description');
  const itemImage = document.getElementById('item-image');
  const itemImagePreview = document.getElementById('item-image-preview');
  const itemFormMsg = document.getElementById('item-form-msg');
  const itemCancel = document.getElementById('item-cancel');
  const itemSave = document.getElementById('item-save');

  const priceFormatter = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

  let menu = {};
  let editingCategory = null;
  let editingItem = null;
  let editingImage = '';
  let localPreviewUrl = null;
  let pendingImageBlob = null;
  let preparingImage = Promise.resolve();
  let imageError = '';
  let savingCategory = false;
  let savingItem = false;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function slug(text) {
    return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'item';
  }

  function has(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function showMenuMsg(text, isError = false) {
    menuMsg.textContent = text;
    menuMsg.className = 'msg ' + (isError ? 'error' : 'success');
  }

  function setFormMsg(node, text) {
    node.textContent = text || '';
  }

  async function saveMenu() {
    const res = await fetch('/api/cardapio', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(menu)
    });
    if (res.status === 401) {
      window.location.href = '/admin/login.html';
      throw new Error('Sessão expirada. Faça login novamente.');
    }
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Não foi possível salvar o cardápio.');
    }
  }

  function renderItem(categoria, nome, item) {
    const row = el('article', 'menu-item-row');
    if (item && item.imagem) {
      const img = document.createElement('img');
      img.className = 'menu-item-thumb';
      img.src = item.imagem;
      img.alt = '';
      img.loading = 'lazy';
      row.appendChild(img);
    } else {
      row.appendChild(el('div', 'menu-item-thumb menu-item-thumb-empty', 'Sem imagem'));
    }

    const info = el('div', 'menu-item-info');
    info.appendChild(el('h4', '', nome));
    info.appendChild(el('p', '', (item && item.descricao) || ''));
    row.appendChild(info);

    const price = Number(item && item.valor);
    row.appendChild(el('strong', 'menu-item-price', priceFormatter.format(Number.isFinite(price) ? price : 0)));

    const actions = el('div', 'menu-item-actions');
    const editBtn = el('button', 'menu-action-btn', 'Editar');
    editBtn.type = 'button';
    editBtn.addEventListener('click', () => openItemDialog({ categoria, nome }));
    const deleteBtn = el('button', 'menu-action-btn danger', 'Excluir');
    deleteBtn.type = 'button';
    deleteBtn.addEventListener('click', () => deleteItem(categoria, nome));
    actions.append(editBtn, deleteBtn);
    row.appendChild(actions);
    return row;
  }

  function renderCategory(categoria, itens) {
    const section = el('section', 'menu-category');
    const head = el('div', 'menu-category-head');

    const entries = Object.entries(itens || {});
    const title = el('h3', '', categoria);
    title.appendChild(el('span', 'menu-count', `${entries.length} ${entries.length === 1 ? 'item' : 'itens'}`));
    head.appendChild(title);

    const actions = el('div', 'menu-category-actions');
    const addBtn = el('button', 'menu-action-btn', '+ Item');
    addBtn.type = 'button';
    addBtn.addEventListener('click', () => openItemDialog({ categoria }));
    const renameBtn = el('button', 'menu-action-btn', 'Renomear');
    renameBtn.type = 'button';
    renameBtn.addEventListener('click', () => openCategoryDialog(categoria));
    const deleteBtn = el('button', 'menu-action-btn danger', 'Excluir');
    deleteBtn.type = 'button';
    deleteBtn.addEventListener('click', () => deleteCategory(categoria));
    actions.append(addBtn, renameBtn, deleteBtn);
    head.appendChild(actions);
    section.appendChild(head);

    const list = el('div', 'menu-items');
    if (!entries.length) {
      list.appendChild(el('p', 'menu-category-empty', 'Nenhum item nesta categoria ainda.'));
    } else {
      entries.forEach(([nome, item]) => list.appendChild(renderItem(categoria, nome, item)));
    }
    section.appendChild(list);
    return section;
  }

  function renderMenuList() {
    menuList.replaceChildren();
    const categories = Object.keys(menu);
    if (!categories.length) {
      menuList.appendChild(el('p', 'menu-admin-empty', 'Nenhuma categoria cadastrada. Use "Nova categoria" para começar.'));
      return;
    }
    categories.forEach(categoria => {
      menuList.appendChild(renderCategory(categoria, menu[categoria]));
    });
  }

  async function loadMenu() {
    try {
      const res = await fetch(MENU_URL, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      // Filtra apenas categorias válidas (objetos com itens), descarta 'id' e lixo
      if (data && typeof data === 'object' && !Array.isArray(data)) {
        menu = {};
        for (const [cat, itens] of Object.entries(data)) {
          if (itens && typeof itens === 'object' && !Array.isArray(itens)) {
            menu[cat] = itens;
          }
        }
      } else {
        menu = {};
      }
    } catch (err) {
      menu = {};
      showMenuMsg('Não foi possível carregar o cardápio.', true);
    }
    renderMenuList();
  }

  // Categorias
  function openCategoryDialog(originalName) {
    editingCategory = originalName || null;
    categoryDialogTitle.textContent = originalName ? 'Renomear categoria' : 'Nova categoria';
    categoryName.value = originalName || '';
    setFormMsg(categoryFormMsg, '');
    categorySave.disabled = false;
    categorySave.textContent = 'Salvar';
    categoryDialog.showModal();
    categoryName.focus();
    categoryName.select();
  }

  addCategoryBtn.addEventListener('click', () => openCategoryDialog(null));
  categoryCancel.addEventListener('click', () => categoryDialog.close());

  categoryForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (savingCategory) return;
    const nome = categoryName.value.trim();
    const original = editingCategory;
    if (!nome) {
      setFormMsg(categoryFormMsg, 'Informe o nome da categoria.');
      categoryName.focus();
      return;
    }
    if (nome === original) {
      categoryDialog.close();
      return;
    }
    if (has(menu, nome)) {
      setFormMsg(categoryFormMsg, 'Já existe uma categoria com esse nome.');
      categoryName.focus();
      return;
    }

    const previous = menu;
    const next = {};
    for (const [cat, itens] of Object.entries(menu)) {
      if (original && cat === original) next[nome] = itens;
      else next[cat] = itens;
    }
    if (!original) next[nome] = {};

    savingCategory = true;
    categorySave.disabled = true;
    categorySave.textContent = 'Salvando…';
    menu = next;
    try {
      await saveMenu();
      categoryDialog.close();
      renderMenuList();
      showMenuMsg(original ? `Categoria renomeada para "${nome}".` : `Categoria "${nome}" adicionada.`);
    } catch (err) {
      menu = previous;
      setFormMsg(categoryFormMsg, err.message || 'Não foi possível salvar a categoria.');
    } finally {
      savingCategory = false;
      if (categoryDialog.open) {
        categorySave.disabled = false;
        categorySave.textContent = 'Salvar';
      }
    }
  });

  async function deleteCategory(categoria) {
    const qtd = Object.keys(menu[categoria] || {}).length;
    const aviso = qtd
      ? `Excluir a categoria "${categoria}" e seus ${qtd} ${qtd === 1 ? 'item' : 'itens'}?`
      : `Excluir a categoria "${categoria}"?`;
    if (!window.confirm(aviso)) return;

    const previous = menu;
    const next = {};
    for (const [cat, itens] of Object.entries(menu)) {
      if (cat !== categoria) next[cat] = itens;
    }
    menu = next;
    try {
      await saveMenu();
      renderMenuList();
      showMenuMsg(`Categoria "${categoria}" excluída.`);
    } catch (err) {
      menu = previous;
      showMenuMsg(err.message || 'Não foi possível excluir a categoria.', true);
    }
  }

  // Itens
  function clearLocalPreview() {
    if (localPreviewUrl) {
      URL.revokeObjectURL(localPreviewUrl);
      localPreviewUrl = null;
    }
  }

  function setItemPreview(src) {
    itemImagePreview.replaceChildren();
    if (src) {
      const img = document.createElement('img');
      img.src = src;
      img.alt = 'Pré-visualização da imagem do item';
      itemImagePreview.appendChild(img);
    } else {
      itemImagePreview.appendChild(el('span', '', 'Sem imagem'));
    }
  }

  function originalImage() {
    if (!editingItem) return '';
    const item = menu[editingItem.categoria] && menu[editingItem.categoria][editingItem.nome];
    return (item && item.imagem) || '';
  }

  function syncItemCategoryField(focusNew = false) {
    const isNew = itemCategory.value === NEW_CATEGORY;
    itemNewCategoryField.hidden = !isNew;
    itemNewCategory.disabled = !isNew;
    if (!isNew) itemNewCategory.value = '';
    if (isNew && focusNew) itemNewCategory.focus();
  }

  function openItemDialog(target) {
    const categories = Object.keys(menu);
    const nomeOriginal = target && target.nome;
    const categoriaOriginal = target && target.categoria;
    editingItem = nomeOriginal ? { categoria: categoriaOriginal, nome: nomeOriginal } : null;
    const item = nomeOriginal && menu[categoriaOriginal] ? menu[categoriaOriginal][nomeOriginal] : {};

    clearLocalPreview();
    editingImage = (item && item.imagem) || '';
    pendingImageBlob = null;
    preparingImage = Promise.resolve();
    imageError = '';
    itemImage.value = '';
    itemDialogTitle.textContent = nomeOriginal ? 'Editar item' : 'Novo item';
    itemName.value = nomeOriginal || '';
    itemDescription.value = (item && item.descricao) || '';
    itemPrice.value = item && item.valor !== undefined ? item.valor : '';

    itemCategory.replaceChildren();
    categories.forEach(cat => {
      const option = document.createElement('option');
      option.value = cat;
      option.textContent = cat;
      itemCategory.appendChild(option);
    });
    const newOption = document.createElement('option');
    newOption.value = NEW_CATEGORY;
    newOption.textContent = '+ Nova categoria…';
    itemCategory.appendChild(newOption);
    itemCategory.value = categoriaOriginal || categories[0] || NEW_CATEGORY;
    itemNewCategory.value = '';
    syncItemCategoryField(false);

    setItemPreview(editingImage);
    setFormMsg(itemFormMsg, '');
    itemSave.disabled = false;
    itemSave.textContent = 'Salvar item';
    itemDialog.showModal();
    itemName.focus();
  }

  addItemBtn.addEventListener('click', () => openItemDialog(null));
  itemCategory.addEventListener('change', () => syncItemCategoryField(true));
  itemCancel.addEventListener('click', () => itemDialog.close());

  itemDialog.addEventListener('close', () => {
    clearLocalPreview();
    pendingImageBlob = null;
    preparingImage = Promise.resolve();
    imageError = '';
    itemImage.value = '';
  });

  itemImage.addEventListener('change', () => {
    setFormMsg(itemFormMsg, '');
    const file = itemImage.files[0];
    pendingImageBlob = null;
    imageError = '';
    preparingImage = Promise.resolve();
    if (!file) {
      clearLocalPreview();
      setItemPreview(editingImage);
      return;
    }
    preparingImage = window.prepareUploadImage(file, IMAGE_WIDTH, IMAGE_HEIGHT).then(blob => {
      if (itemImage.files[0] !== file) return;
      pendingImageBlob = blob;
      clearLocalPreview();
      localPreviewUrl = URL.createObjectURL(blob);
      setItemPreview(localPreviewUrl);
    }).catch(err => {
      if (itemImage.files[0] === file) itemImage.value = '';
      pendingImageBlob = null;
      clearLocalPreview();
      setItemPreview(editingImage);
      imageError = (err && err.message) || 'Não foi possível preparar a imagem.';
      setFormMsg(itemFormMsg, imageError);
    });
  });

  itemForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (savingItem) return;
    setFormMsg(itemFormMsg, '');

    const nome = itemName.value.trim();
    const descricao = itemDescription.value.trim();
    const valor = Number(itemPrice.value);
    let categoria = itemCategory.value;
    if (!nome) {
      setFormMsg(itemFormMsg, 'Informe o nome do item.');
      itemName.focus();
      return;
    }
    if (categoria === NEW_CATEGORY) {
      categoria = itemNewCategory.value.trim();
      if (!categoria) {
        setFormMsg(itemFormMsg, 'Informe o nome da nova categoria.');
        itemNewCategory.focus();
        return;
      }
      if (has(menu, categoria)) {
        setFormMsg(itemFormMsg, 'Já existe uma categoria com esse nome. Selecione-a na lista.');
        itemNewCategory.focus();
        return;
      }
    } else if (!categoria || !has(menu, categoria)) {
      setFormMsg(itemFormMsg, 'Escolha uma categoria válida.');
      itemCategory.focus();
      return;
    }
    if (!Number.isFinite(valor) || valor < 0) {
      setFormMsg(itemFormMsg, 'Informe um valor válido.');
      itemPrice.focus();
      return;
    }

    const original = editingItem;
    const isNewCategory = !has(menu, categoria);
    const samePlace = original && original.categoria === categoria && original.nome === nome;
    if (!samePlace && has(menu[categoria] || {}, nome)) {
      setFormMsg(itemFormMsg, `Já existe um item "${nome}" nessa categoria.`);
      itemName.focus();
      return;
    }

    savingItem = true;
    itemSave.disabled = true;
    itemSave.textContent = 'Salvando…';
    try {
      let imagem = editingImage;
      await preparingImage;
      if (imageError) throw new Error(imageError);
      const blob = pendingImageBlob;
      if (blob) {
        const filename = `${slug(categoria)}-${slug(nome)}.webp`;
        const formData = new FormData();
        formData.append('file', blob, filename);
        formData.append('filename', filename);
        const res = await fetch('/api/cardapio/upload', {
          method: 'POST',
          body: formData,
          credentials: 'include'
        });
        if (res.status === 401) {
          window.location.href = '/admin/login.html';
          throw new Error('Sessão expirada. Faça login novamente.');
        }
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Falha no upload da imagem.');
        imagem = data.path;
      }

      const newItem = {
        descricao,
        valor: Math.round(valor * 100) / 100,
        imagem
      };

      const previous = menu;
      const next = {};
      for (const [cat, itens] of Object.entries(menu)) {
        const out = {};
        for (const [itemName, itemData] of Object.entries(itens)) {
          if (original && cat === original.categoria && itemName === original.nome) {
            if (cat === categoria) out[nome] = newItem;
            continue;
          }
          out[itemName] = itemData;
        }
        if (cat === categoria && !(original && original.categoria === categoria)) {
          out[nome] = newItem;
        }
        next[cat] = out;
      }
      if (isNewCategory) next[categoria] = { [nome]: newItem };

      menu = next;
      try {
        await saveMenu();
      } catch (err) {
        menu = previous;
        throw err;
      }
      itemDialog.close();
      renderMenuList();
      showMenuMsg(isNewCategory ? `Item "${nome}" salvo em nova categoria "${categoria}".` : `Item "${nome}" salvo.`);
    } catch (err) {
      setFormMsg(itemFormMsg, err.message || 'Não foi possível salvar o item.');
    } finally {
      savingItem = false;
      if (itemDialog.open) {
        itemSave.disabled = false;
        itemSave.textContent = 'Salvar item';
      }
    }
  });

  async function deleteItem(categoria, nome) {
    if (!window.confirm(`Excluir o item "${nome}"?`)) return;
    const previous = menu;
    const next = {};
    for (const [cat, itens] of Object.entries(menu)) {
      if (cat !== categoria) {
        next[cat] = itens;
        continue;
      }
      const out = {};
      for (const [itemName, itemData] of Object.entries(itens)) {
        if (itemName !== nome) out[itemName] = itemData;
      }
      next[cat] = out;
    }
    menu = next;
    try {
      await saveMenu();
      renderMenuList();
      showMenuMsg(`Item "${nome}" excluído.`);
    } catch (err) {
      menu = previous;
      showMenuMsg(err.message || 'Não foi possível excluir o item.', true);
    }
  }

  loadMenu();
})();
