'use strict';

const state = {
  user: null,
  csrfToken: '',
  page: 1,
  query: '',
  view: 'products',
  profileUsername: '',
  toastTimer: null,
  eventSource: null,
  reconnectTimer: null,
  realtimeTimer: null,
  pendingRealtime: { catalog: false, account: false },
  productRequestId: 0,
  productsLoaded: false,
  leaderboardRequestId: 0,
  leaderboardLoaded: false,
  profileLoaded: false,
  dashboardLoaded: false,
  profileRequestId: 0,
  dashboardRequestId: 0,
};

const byId = (id) => document.getElementById(id);

function node(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value != null) element.textContent = String(value);
  return element;
}

function setMessage(id, message, isError = false) {
  const element = byId(id);
  if (!element) return;
  element.textContent = message || '';
  element.classList.toggle('is-error', !!isError);
}

function showToast(message, isError = false) {
  const toast = byId('toast');
  toast.textContent = message;
  toast.classList.toggle('is-error', !!isError);
  toast.hidden = false;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => { toast.hidden = true; }, 3200);
}

function setRealtimeStatus(status) {
  const element = byId('realtime-status');
  if (!element) return;
  const labels = {
    connecting: 'Connecting',
    live: 'Live',
    reconnecting: 'Reconnecting',
    offline: 'Offline',
  };
  const label = labels[status] || labels.offline;
  element.className = 'realtime-status is-' + status;
  element.setAttribute('aria-label', label + ' to live product and stats updates');
  element.title = label + ' to live product and stats updates';
  const text = element.querySelector('.realtime-label');
  if (text) text.textContent = label;
}

function queueRealtimeRefresh(changes = {}) {
  state.pendingRealtime.catalog = state.pendingRealtime.catalog || !!changes.catalog;
  state.pendingRealtime.account = state.pendingRealtime.account || !!changes.account;
  if (state.realtimeTimer) return;
  state.realtimeTimer = setTimeout(async () => {
    state.realtimeTimer = null;
    const pending = state.pendingRealtime;
    state.pendingRealtime = { catalog: false, account: false };
    const tasks = [];
    if (pending.catalog) {
      if (state.view === 'products') tasks.push(loadProducts({ silent: true, animateNew: true }));
      if (state.view === 'leaderboard') tasks.push(loadLeaderboard({ silent: true }));
      if (state.view === 'profile' && state.profileUsername) {
        tasks.push(loadPublicProfile(state.profileUsername, { silent: true, animateNew: true }));
      }
    }
    if (pending.account && state.user && state.view === 'account') {
      tasks.push(loadDashboard({ silent: true, animateNew: true }));
    }
    await Promise.allSettled(tasks);
  }, 140);
}

function connectRealtime() {
  if (typeof EventSource === 'undefined') {
    setRealtimeStatus('offline');
    return;
  }
  if (state.reconnectTimer) {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
  }
  setRealtimeStatus('connecting');
  const source = new EventSource('/api/events', { withCredentials: true });
  state.eventSource = source;
  source.onopen = () => {
    if (state.eventSource === source) setRealtimeStatus('live');
  };
  source.addEventListener('ready', () => {
    if (state.eventSource === source) setRealtimeStatus('live');
  });
  source.addEventListener('resync', () => {
    if (state.eventSource === source) queueRealtimeRefresh({ catalog: true, account: true });
  });
  source.addEventListener('catalog-change', () => {
    if (state.eventSource === source) queueRealtimeRefresh({ catalog: true });
  });
  source.addEventListener('account-change', () => {
    if (state.eventSource === source) queueRealtimeRefresh({ account: true });
  });
  source.addEventListener('session-expired', () => {
    if (state.eventSource !== source) return;
    state.user = null;
    state.csrfToken = '';
    updateHeader();
    restartRealtime();
    showToast('Your sign-in session expired. Sign in again to manage products.', true);
  });
  source.onerror = () => {
    if (state.eventSource !== source) return;
    if (source.readyState === EventSource.CLOSED) {
      setRealtimeStatus('offline');
      state.reconnectTimer = setTimeout(() => {
        if (state.eventSource === source) connectRealtime();
      }, 5000);
    } else {
      setRealtimeStatus('reconnecting');
    }
  };
}

function restartRealtime() {
  if (state.reconnectTimer) {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
  }
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
  connectRealtime();
}

async function api(path, options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  const headers = { Accept: 'application/json' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (state.csrfToken && !['GET', 'HEAD'].includes(method)) headers['X-CSRF-Token'] = state.csrfToken;
  const response = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const result = await response.json().catch(() => ({ ok: false, error: 'The server returned an unreadable response.' }));
  if (!response.ok || result.ok === false) {
    const error = new Error(result.error || 'Request failed.');
    error.status = response.status;
    error.code = result.code || '';
    throw error;
  }
  return result;
}

function safeHttpsUrl(value) {
  try {
    const parsed = new URL(String(value || ''));
    return parsed.protocol === 'https:' ? parsed.href : '';
  } catch (_) {
    return '';
  }
}

function relativeTime(value) {
  const timestamp = Number(value) || Date.parse(value || '');
  if (!timestamp) return 'time unavailable';
  const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (seconds < 45) return 'just now';
  if (seconds < 3600) return Math.floor(seconds / 60) + ' min ago';
  if (seconds < 86400) return Math.floor(seconds / 3600) + ' hr ago';
  if (seconds < 30 * 86400) return Math.floor(seconds / 86400) + ' days ago';
  return new Date(timestamp).toLocaleDateString();
}

function absoluteTime(value) {
  const timestamp = Number(value) || Date.parse(value || '');
  return timestamp ? new Date(timestamp).toLocaleString() : '';
}

function money(product) {
  if (!product.price) return 'Price not listed';
  return product.price + (product.currency ? ' ' + product.currency : '');
}

function setView(name) {
  state.view = name;
  document.querySelectorAll('.view').forEach((section) => {
    const active = section.id === name + '-view';
    section.hidden = !active;
    section.classList.toggle('is-visible', active);
  });
  document.querySelectorAll('[data-view]').forEach((button) => {
    if (button.classList.contains('nav-link')) button.classList.toggle('is-active', button.dataset.view === name);
  });
  if (name === 'products') loadProducts();
  if (name === 'leaderboard') loadLeaderboard();
  if (name === 'account') {
    if (state.user) loadDashboard();
  }
}

function updateHeader() {
  const label = byId('signed-in-label');
  const button = byId('header-account-button');
  label.textContent = state.user ? 'Signed in as ' + state.user.username : 'Browsing publicly';
  button.textContent = state.user ? 'My account' : 'Sign in';
  button.classList.toggle('is-signed-in', !!state.user);
  byId('auth-panel').hidden = !!state.user;
  byId('account-dashboard').hidden = !state.user;
  byId('logout-button').hidden = !state.user;
}

function setAuthMode(mode) {
  const registering = mode === 'register';
  byId('login-form').hidden = registering;
  byId('register-form').hidden = !registering;
  document.querySelectorAll('[data-auth-mode]').forEach((tab) => {
    const active = tab.dataset.authMode === mode;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
  });
  setMessage('login-message', '');
  setMessage('register-message', '');
}

async function restoreSession() {
  try {
    const result = await api('/api/auth/me');
    state.user = result.user || null;
    state.csrfToken = result.csrfToken || '';
  } catch (_) {
    state.user = null;
    state.csrfToken = '';
  }
  updateHeader();
  if (state.user) await loadDashboard();
}

async function loadProducts(options = {}) {
  const requestId = ++state.productRequestId;
  const grid = byId('product-grid');
  if (!options.silent && !state.productsLoaded) {
    grid.replaceChildren(node('div', 'loading-card', 'Loading shared products…'));
    byId('product-empty').hidden = true;
  }
  const params = new URLSearchParams({ page: String(state.page), limit: '24' });
  if (state.query) params.set('q', state.query);
  try {
    const result = await api('/api/products?' + params.toString());
    if (requestId !== state.productRequestId) return;
    reconcileProductGrid(grid, result.items || [], options);
    state.productsLoaded = true;
    byId('public-product-count').textContent = Number(result.total || 0).toLocaleString();
    byId('product-results-label').textContent = state.query ? 'Results for “' + state.query + '”' : 'Latest updates';
    byId('product-empty').hidden = (result.items || []).length > 0;
    byId('page-label').textContent = 'Page ' + result.page + ' of ' + Math.max(1, result.pages);
    byId('previous-page').disabled = result.page <= 1;
    byId('next-page').disabled = result.page >= result.pages;
  } catch (error) {
    if (requestId !== state.productRequestId || (options.silent && state.productsLoaded)) return;
    grid.replaceChildren(node('div', 'error-card', error.message));
  }
}

function productSignature(product) {
  return JSON.stringify([
    product.title, product.price, product.currency, product.url, product.imageUrl,
    product.marketplace, product.keywords, product.username, product.updatedAt,
  ]);
}

function updateProductCheckedTime(card, product) {
  const checkedAt = product.checkedAt || product.updatedAt;
  const checkedTimestamp = Number(checkedAt) || Date.parse(checkedAt || '');
  const updated = card.querySelector('.update-time');
  if (!updated) return;
  updated.textContent = 'Checked ' + relativeTime(checkedAt);
  if (Number.isFinite(checkedTimestamp) && checkedTimestamp > 0) {
    updated.dateTime = new Date(checkedTimestamp).toISOString();
    updated.title = absoluteTime(checkedAt);
  } else {
    updated.removeAttribute('datetime');
    updated.removeAttribute('title');
  }
}

function reconcileProductGrid(grid, products, options = {}) {
  const existing = new Map(Array.from(grid.querySelectorAll('.product-card[data-product-id]'))
    .map((card) => [card.dataset.productId, card]));
  const next = products.map((product) => {
    const id = String(product.id || '');
    const previous = existing.get(id);
    const signature = productSignature(product);
    let card;
    if (previous && previous.dataset.contentSignature === signature) {
      card = previous;
      updateProductCheckedTime(card, product);
    } else {
      card = renderProductCard(product);
      card.dataset.productId = id;
      card.dataset.contentSignature = signature;
      if (options.animateNew) {
        card.classList.add(previous ? 'product-card-updated' : 'product-card-enter');
        const animationClass = previous ? 'product-card-updated' : 'product-card-enter';
        setTimeout(() => card.classList.remove(animationClass), 700);
      }
    }
    existing.delete(id);
    return card;
  });
  grid.replaceChildren(...next);
}

function renderProductCard(product) {
  const card = node('article', 'product-card');
  card.dataset.productId = String(product.id || '');
  card.dataset.contentSignature = productSignature(product);
  const imageUrl = safeHttpsUrl(product.imageUrl);
  if (imageUrl) {
    const image = document.createElement('img');
    image.className = 'product-image';
    image.src = imageUrl;
    image.alt = product.title;
    image.loading = 'lazy';
    image.referrerPolicy = 'no-referrer';
    image.addEventListener('error', () => image.remove(), { once: true });
    card.append(image);
  } else {
    card.append(node('div', 'product-image product-image-empty', 'W'));
  }

  const body = node('div', 'product-card-body');
  const store = node('span', 'marketplace-pill', 'Walmart');
  body.append(store);
  const titleLink = document.createElement('a');
  titleLink.className = 'product-title';
  titleLink.textContent = product.title;
  titleLink.href = safeHttpsUrl(product.url) || '#';
  titleLink.target = '_blank';
  titleLink.rel = 'noopener noreferrer nofollow';
  if (titleLink.getAttribute('href') === '#') titleLink.removeAttribute('target');
  body.append(titleLink, node('strong', 'product-price', money(product)));
  if (Array.isArray(product.keywords) && product.keywords.length) {
    const keywords = node('div', 'keyword-list');
    product.keywords.slice(0, 5).forEach((word) => keywords.append(node('span', 'keyword', word)));
    body.append(keywords);
  }
  const meta = node('div', 'product-meta');
  const contributor = document.createElement('a');
  contributor.className = 'contributor-name';
  contributor.textContent = product.username || 'Community member';
  if (product.username) contributor.href = '/u/' + encodeURIComponent(product.username);
  const updated = node('time', 'update-time', '');
  meta.append(contributor, updated);
  body.append(meta);
  card.append(body);
  updateProductCheckedTime(card, product);
  return card;
}

async function loadLeaderboard(options = {}) {
  const requestId = ++state.leaderboardRequestId;
  const list = byId('leaderboard-list');
  if (!options.silent && !state.leaderboardLoaded) {
    list.replaceChildren(node('div', 'loading-card', 'Loading contributors…'));
    byId('leaderboard-empty').hidden = true;
  }
  try {
    const result = await api('/api/leaderboard?limit=10');
    if (requestId !== state.leaderboardRequestId) return;
    list.replaceChildren();
    state.leaderboardLoaded = true;
    result.users.forEach((user) => {
      const row = node('article', 'leader-row rank-' + user.rank);
      const rank = node('span', 'rank-number', String(user.rank).padStart(2, '0'));
      const avatar = node('span', 'leader-avatar', String(user.username || '?').slice(0, 1).toUpperCase());
      const identity = node('div', 'leader-identity');
      const profileLink = document.createElement('a');
      profileLink.className = 'leader-username';
      profileLink.href = '/u/' + encodeURIComponent(user.username);
      profileLink.textContent = user.username;
      identity.append(profileLink);
      identity.append(node('span', 'leader-subtitle', 'Last checked ' + relativeTime(user.lastActivity)));
      const score = node('div', 'leader-score');
      score.append(node('strong', null, Number(user.activeProducts || 0).toLocaleString()));
      score.append(node('span', null, 'active products'));
      const extra = node('span', 'leader-updates', Number(user.updates || 0) + ' updates');
      row.append(rank, avatar, identity, extra, score);
      list.append(row);
    });
    byId('leaderboard-empty').hidden = result.users.length > 0;
  } catch (error) {
    if (requestId !== state.leaderboardRequestId || (options.silent && state.leaderboardLoaded)) return;
    list.replaceChildren(node('div', 'error-card', error.message));
  }
}

async function loadPublicProfile(username, options = {}) {
  const requestId = ++state.profileRequestId;
  const normalizedUsername = String(username || '');
  state.profileUsername = normalizedUsername;
  if (!options.silent) setView('profile');
  const productsGrid = byId('profile-product-grid');
  if (!options.silent && !state.profileLoaded) {
    productsGrid.replaceChildren(node('div', 'loading-card', 'Loading public profile…'));
    byId('profile-empty').hidden = true;
  }
  try {
    const result = await api('/api/users/' + encodeURIComponent(normalizedUsername));
    if (requestId !== state.profileRequestId || state.profileUsername !== normalizedUsername) return;
    const profile = result.profile;
    byId('profile-title').textContent = profile.username;
    const joined = new Date(Number(profile.joinedAt) || Date.parse(profile.joinedAt));
    byId('profile-subtitle').textContent = 'Public contribution stats · member since ' + joined.toLocaleDateString();
    updateStatCards('profile-stats', [
      [profile.stats.activeProducts, 'active public products', 'stat-blue'],
      [profile.stats.newProducts, 'new public products', 'stat-green'],
      [profile.stats.updates, 'public product updates', 'stat-violet'],
    ]);
    reconcileProductGrid(productsGrid, profile.products || [], options);
    state.profileLoaded = true;
    byId('profile-empty').hidden = (profile.products || []).length > 0;
  } catch (error) {
    if (requestId !== state.profileRequestId || (options.silent && state.profileLoaded)) return;
    byId('profile-title').textContent = 'Profile unavailable';
    byId('profile-subtitle').textContent = error.message;
    byId('profile-stats').replaceChildren();
    productsGrid.replaceChildren();
    byId('profile-empty').hidden = true;
  }
}

function statCard(value, label, tone) {
  const card = node('article', 'stat-card ' + tone);
  card.append(node('strong', 'stat-value', Number(value || 0).toLocaleString()));
  card.append(node('span', 'stat-label', label));
  return card;
}

function updateStatCards(containerId, entries) {
  const container = typeof containerId === 'string' ? byId(containerId) : containerId;
  const cards = Array.from(container.children);
  if (cards.length !== entries.length || cards.some((card) => !card.querySelector('.stat-value'))) {
    container.replaceChildren(...entries.map(([value, label, tone]) => statCard(value, label, tone)));
    return;
  }
  entries.forEach(([value, label, tone], index) => {
    const card = cards[index];
    const valueNode = card.querySelector('.stat-value');
    const labelNode = card.querySelector('.stat-label');
    const nextValue = Number(value || 0).toLocaleString();
    const changed = valueNode.textContent !== nextValue;
    card.className = 'stat-card ' + tone;
    valueNode.textContent = nextValue;
    labelNode.textContent = label;
    if (changed) {
      card.classList.add('stat-changed');
      setTimeout(() => card.classList.remove('stat-changed'), 550);
    }
  });
}

async function loadDashboard(options = {}) {
  if (!state.user) return;
  const requestId = ++state.dashboardRequestId;
  const userId = state.user.id;
  try {
    const [statsResult, productsResult] = await Promise.all([
      api('/api/me/stats'),
      api('/api/me/products'),
    ]);
    if (requestId !== state.dashboardRequestId || !state.user || state.user.id !== userId) return;
    const stats = statsResult.stats;
    updateStatCards('account-stats', [
      [stats.activeProducts, 'public products', 'stat-blue'],
      [stats.newProducts, 'new products', 'stat-green'],
      [stats.updates, 'product updates', 'stat-violet'],
      [stats.removed, 'removed products', 'stat-amber'],
    ]);
    renderOwnedProducts(productsResult.products || [], options);
    state.dashboardLoaded = true;
  } catch (error) {
    if (requestId !== state.dashboardRequestId || (options.silent && state.dashboardLoaded)) return;
    showToast(error.message, true);
  }
}

function ownedProductSignature(product) {
  return JSON.stringify([
    product.title, product.price, product.currency, product.url, product.imageUrl,
    product.keywords, product.isPublic, product.isSuppressed, product.updatedAt,
  ]);
}

function renderOwnedProductRow(product) {
  const row = node('article', 'owned-product');
  row.dataset.productId = String(product.id || '');
  row.dataset.contentSignature = ownedProductSignature(product);
  const info = node('div', 'owned-product-info');
  info.append(node('strong', 'owned-title', product.title));
  info.append(node('span', 'owned-price', money(product)));
  info.append(node('span', product.isPublic ? 'listing-state is-public' : 'listing-state', product.isPublic ? 'Public · updated ' + relativeTime(product.updatedAt) : 'Private'));
  const actions = node('div', 'owned-actions');
  const edit = node('button', 'button button-outline button-small', 'Edit');
  edit.type = 'button';
  edit.addEventListener('click', () => startEdit(product));
  const visibility = node('button', 'button button-outline button-small', product.isPublic ? 'Unshare' : 'Publish');
  visibility.type = 'button';
  visibility.addEventListener('click', () => toggleProductVisibility(product));
  const remove = node('button', 'button button-danger button-small', 'Delete');
  remove.type = 'button';
  remove.addEventListener('click', () => removeProduct(product));
  actions.append(edit, visibility, remove);
  row.append(info, actions);
  return row;
}

function renderOwnedProducts(products, options = {}) {
  const list = byId('owned-products');
  const existing = new Map(Array.from(list.querySelectorAll('.owned-product[data-product-id]'))
    .map((row) => [row.dataset.productId, row]));
  const rows = products.map((product) => {
    const id = String(product.id || '');
    const previous = existing.get(id);
    const signature = ownedProductSignature(product);
    let row;
    if (previous && previous.dataset.contentSignature === signature) {
      row = previous;
    } else {
      row = renderOwnedProductRow(product);
      if (options.animateNew) {
        row.classList.add(previous ? 'owned-product-updated' : 'owned-product-enter');
        const animationClass = previous ? 'owned-product-updated' : 'owned-product-enter';
        setTimeout(() => row.classList.remove(animationClass), 700);
      }
    }
    existing.delete(id);
    return row;
  });
  list.replaceChildren(...rows);
  byId('owned-count').textContent = String(products.length);
  byId('owned-empty').hidden = products.length > 0;
}

function startEdit(product) {
  const form = byId('product-form');
  form.elements.productId.value = product.id;
  form.elements.title.value = product.title;
  form.elements.price.value = product.price;
  form.elements.currency.value = product.currency || 'USD';
  form.elements.url.value = product.url;
  form.elements.imageUrl.value = product.imageUrl || '';
  form.elements.keywords.value = (product.keywords || []).join(', ');
  form.elements.isPublic.checked = !!product.isPublic;
  byId('product-form-title').textContent = 'Edit your Walmart product';
  byId('save-product-button').textContent = 'Save changes';
  byId('cancel-edit-button').hidden = false;
  form.scrollIntoView({ behavior: 'smooth', block: 'start' });
  form.elements.title.focus();
}

function clearProductForm() {
  const form = byId('product-form');
  form.reset();
  form.elements.productId.value = '';
  form.elements.currency.value = 'USD';
  byId('product-form-title').textContent = 'Add a Walmart product';
  byId('save-product-button').textContent = 'Save product';
  byId('cancel-edit-button').hidden = true;
  setMessage('product-message', '');
}

async function toggleProductVisibility(product) {
  try {
    await api('/api/products/' + encodeURIComponent(product.id), {
      method: 'PATCH',
      body: { isPublic: !product.isPublic },
    });
    await Promise.all([
      loadDashboard({ silent: true, animateNew: true }),
      loadProducts({ silent: true, animateNew: true }),
      loadLeaderboard({ silent: true }),
    ]);
    showToast(product.isPublic ? 'Product is now private.' : 'Product shared with the community.');
  } catch (error) {
    showToast(error.message, true);
  }
}

async function removeProduct(product) {
  if (!window.confirm('Delete “' + product.title + '” from your account and the public share page?')) return;
  try {
    await api('/api/products/' + encodeURIComponent(product.id), { method: 'DELETE' });
    if (byId('product-form').elements.productId.value === product.id) clearProductForm();
    await Promise.all([
      loadDashboard({ silent: true, animateNew: true }),
      loadProducts({ silent: true, animateNew: true }),
      loadLeaderboard({ silent: true }),
    ]);
    showToast('Product removed.');
  } catch (error) {
    showToast(error.message, true);
  }
}

async function submitLogin(event) {
  event.preventDefault();
  setMessage('login-message', 'Signing in…');
  const form = event.currentTarget;
  const body = {
    identifier: form.elements.identifier.value.trim(),
    password: form.elements.password.value,
    rememberMe: form.elements.rememberMe.checked,
  };
  try {
    await api('/api/auth/login', { method: 'POST', body });
    form.reset();
    await restoreSession();
    updateHeader();
    restartRealtime();
    showToast('Welcome back, ' + state.user.username + '.');
  } catch (error) {
    setMessage('login-message', error.message, true);
  }
}

async function submitRegistration(event) {
  event.preventDefault();
  setMessage('register-message', 'Creating your account…');
  const form = event.currentTarget;
  const body = {
    username: form.elements.username.value.trim(),
    email: form.elements.email.value.trim(),
    password: form.elements.password.value,
    rememberMe: form.elements.rememberMe.checked,
  };
  try {
    await api('/api/auth/register', { method: 'POST', body });
    form.reset();
    await restoreSession();
    updateHeader();
    restartRealtime();
    showToast('Account created. Welcome to the community.');
  } catch (error) {
    setMessage('register-message', error.message, true);
  }
}

async function submitProduct(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const productId = form.elements.productId.value;
  const body = {
    title: form.elements.title.value.trim(),
    price: form.elements.price.value.trim(),
    currency: form.elements.currency.value.trim() || 'USD',
    url: form.elements.url.value.trim(),
    imageUrl: form.elements.imageUrl.value.trim(),
    keywords: form.elements.keywords.value.trim(),
    marketplace: 'walmart',
    isPublic: form.elements.isPublic.checked,
  };
  setMessage('product-message', 'Saving…');
  try {
    await api(productId ? '/api/products/' + encodeURIComponent(productId) : '/api/products', {
      method: productId ? 'PATCH' : 'POST',
      body,
    });
    clearProductForm();
    await Promise.all([
      loadDashboard({ silent: true, animateNew: true }),
      loadProducts({ silent: true, animateNew: true }),
      loadLeaderboard({ silent: true }),
    ]);
    showToast(body.isPublic ? 'Product saved and shared.' : 'Product saved privately.');
  } catch (error) {
    setMessage('product-message', error.message, true);
  }
}

async function logout() {
  try {
    await api('/api/auth/logout', { method: 'POST', body: {} });
  } catch (error) {
    showToast(error.message, true);
    return;
  }
  state.user = null;
  state.csrfToken = '';
  clearProductForm();
  updateHeader();
  restartRealtime();
  setView('products');
  showToast('You are signed out.');
}

function bindEvents() {
  document.querySelectorAll('[data-view]').forEach((button) => {
    button.addEventListener('click', () => setView(button.dataset.view));
  });
  document.querySelectorAll('[data-auth-mode]').forEach((button) => {
    button.addEventListener('click', () => setAuthMode(button.dataset.authMode));
  });
  byId('login-form').addEventListener('submit', submitLogin);
  byId('register-form').addEventListener('submit', submitRegistration);
  byId('product-form').addEventListener('submit', submitProduct);
  byId('logout-button').addEventListener('click', logout);
  byId('cancel-edit-button').addEventListener('click', clearProductForm);

  let searchTimer = null;
  byId('product-search').addEventListener('input', (event) => {
    clearTimeout(searchTimer);
    state.query = event.target.value.trim();
    state.page = 1;
    searchTimer = setTimeout(loadProducts, 220);
  });
  byId('previous-page').addEventListener('click', () => {
    if (state.page > 1) {
      state.page--;
      loadProducts();
    }
  });
  byId('next-page').addEventListener('click', () => {
    state.page++;
    loadProducts();
  });
}

async function start() {
  bindEvents();
  await restoreSession();
  connectRealtime();
  const profileRoute = /^\/u\/([A-Za-z0-9_-]{3,24})\/?$/.exec(window.location.pathname);
  if (profileRoute) {
    await loadPublicProfile(decodeURIComponent(profileRoute[1]));
    return;
  }
  await Promise.all([loadProducts(), loadLeaderboard()]);
}

start().catch((error) => {
  console.error('Community page initialization failed:', error);
  showToast('The community page could not load. Refresh to try again.', true);
});
