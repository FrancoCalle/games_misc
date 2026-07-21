const $ = (selector) => document.querySelector(selector);

const elements = {
  authView: $('#auth-view'),
  lobbyView: $('#lobby-view'),
  gameView: $('#game-view'),
  signedInLabel: $('#signed-in-label'),
  logoutButton: $('#logout-button'),
  authForm: $('#auth-form'),
  authSubmit: $('#auth-submit'),
  authTitle: $('#auth-title'),
  authEyebrow: $('#auth-eyebrow'),
  authNote: $('#auth-note'),
  guestForm: $('#guest-form'),
  guestNickname: $('#guest-nickname'),
  guestGameCode: $('#guest-game-code'),
  guestSubmit: $('#guest-submit'),
  username: $('#username'),
  password: $('#password'),
  loginTab: $('#login-tab'),
  registerTab: $('#register-tab'),
  waitingList: $('#waiting-list'),
  myGamesList: $('#my-games-list'),
  joinForm: $('#join-form'),
  gameCodeInput: $('#game-code'),
  waitingRoom: $('#waiting-room'),
  gameTableWrap: $('#game-table-wrap'),
  gameCodeLabel: $('#game-code-label'),
  waitingCode: $('#waiting-code'),
  roundLabel: $('#round-label'),
  opponentName: $('#opponent-name'),
  opponentAvatar: $('#opponent-avatar'),
  opponentRole: $('#opponent-role'),
  opponentScore: $('#opponent-score'),
  yourName: $('#your-name'),
  yourAvatar: $('#your-avatar'),
  yourRole: $('#your-role'),
  yourScore: $('#your-score'),
  targetScore: $('#target-score'),
  opponentHand: $('#opponent-hand'),
  opponentCardCount: $('#opponent-card-count'),
  turnBanner: $('#turn-banner'),
  turnTitle: $('#turn-title'),
  turnInstruction: $('#turn-instruction'),
  stockPile: $('#stock-pile'),
  stockCount: $('#stock-count'),
  discardPile: $('#discard-pile'),
  discardCard: $('#discard-card'),
  yourHand: $('#your-hand'),
  deadwoodPoints: $('#deadwood-points'),
  handTip: $('#hand-tip'),
  passButton: $('#pass-button'),
  discardButton: $('#discard-button'),
  knockButton: $('#knock-button'),
  historyPopover: $('#history-popover'),
  rulesModal: $('#rules-modal'),
  resultModal: $('#result-modal'),
  resultEyebrow: $('#result-eyebrow'),
  resultTitle: $('#result-title'),
  resultMessage: $('#result-message'),
  pointsAward: $('#points-award'),
  revealHands: $('#reveal-hands'),
  nextRoundButton: $('#next-round-button'),
  finishMatchButton: $('#finish-match-button'),
  toast: $('#toast'),
};

const state = {
  user: null,
  authMode: 'login',
  game: null,
  selectedCardId: null,
  eventSource: null,
  busy: false,
  toastTimer: null,
  presentedResult: null,
};

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>'"]/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;',
  })[character]);
}

async function api(path, options = {}) {
  const requestOptions = { ...options, headers: { ...(options.headers ?? {}) } };
  if (options.body && typeof options.body !== 'string') {
    requestOptions.body = JSON.stringify(options.body);
    requestOptions.headers['Content-Type'] = 'application/json';
  }
  const response = await fetch(path, requestOptions);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && !['/api/login', '/api/register', '/api/guest'].includes(path)) showAuth();
    throw new Error(body.error || `Request failed (${response.status}).`);
  }
  return body;
}

function showToast(message, type = 'info') {
  clearTimeout(state.toastTimer);
  elements.toast.textContent = message;
  elements.toast.classList.toggle('error', type === 'error');
  elements.toast.classList.add('show');
  state.toastTimer = setTimeout(() => elements.toast.classList.remove('show'), 3200);
}

function showOnly(element) {
  for (const view of [elements.authView, elements.lobbyView, elements.gameView]) view.classList.toggle('hidden', view !== element);
  requestAnimationFrame(() => $('#app').focus({ preventScroll: true }));
}

function setHeader() {
  elements.signedInLabel.classList.toggle('hidden', !state.user);
  elements.logoutButton.classList.toggle('hidden', !state.user);
  elements.signedInLabel.textContent = state.user
    ? `Playing as ${state.user.username}${state.user.guest ? ' · Guest' : ''}`
    : '';
}

function closeEvents() {
  state.eventSource?.close();
  state.eventSource = null;
}

function showAuth() {
  closeEvents();
  state.user = null;
  state.game = null;
  setAuthMode('login');
  setHeader();
  showOnly(elements.authView);
  const invite = location.pathname.match(/^\/game\/([A-Z0-9]{6})$/);
  if (invite) {
    elements.guestGameCode.value = invite[1];
    elements.guestSubmit.textContent = 'Join table as guest';
  }
}

function setAuthMode(mode) {
  state.authMode = mode;
  const registering = mode === 'register';
  elements.loginTab.classList.toggle('active', !registering);
  elements.registerTab.classList.toggle('active', registering);
  elements.loginTab.setAttribute('aria-selected', String(!registering));
  elements.registerTab.setAttribute('aria-selected', String(registering));
  elements.authEyebrow.textContent = registering ? 'First time here?' : 'Welcome back';
  elements.authTitle.textContent = registering ? 'Reserve a chair' : 'Take your seat';
  elements.authSubmit.textContent = registering ? 'Create account' : 'Sign in';
  elements.authNote.textContent = registering
    ? 'Use 3–20 letters, numbers, underscores, or hyphens for your name.'
    : 'Your table stays private to the two players in it.';
  elements.password.autocomplete = registering ? 'new-password' : 'current-password';
}

function formatAge(timestamp) {
  const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(timestamp);
}

function gameListItem(game, mine = false) {
  const item = document.createElement('div');
  item.className = 'game-list-item';
  const copy = document.createElement('div');
  if (mine) {
    const status = game.status === 'waiting' ? 'Invitation open' : game.status === 'finished' ? 'Match finished' : `vs. ${game.opponent}`;
    copy.innerHTML = `<strong>${escapeHtml(status)}</strong><small><span class="game-code-small">${game.id}</span> · ${formatAge(game.updatedAt)}</small>`;
  } else {
    copy.innerHTML = `<strong>${escapeHtml(game.host)}</strong><small>opened ${formatAge(game.createdAt)} · <span class="game-code-small">${game.id}</span></small>`;
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'list-button';
  button.textContent = mine ? (game.status === 'waiting' ? 'Open' : game.status === 'finished' ? 'Review' : 'Continue') : 'Join';
  button.addEventListener('click', () => mine ? openGame(game.id) : joinGame(game.id));
  item.append(copy, button);
  if (mine && game.status === 'finished') {
    const pill = document.createElement('span');
    pill.className = 'status-pill finished';
    pill.textContent = 'Complete';
    copy.append(pill);
  }
  return item;
}

function emptyState(message) {
  const element = document.createElement('div');
  element.className = 'empty-state';
  element.textContent = message;
  return element;
}

async function showLobby(push = true) {
  if (!state.user) return showAuth();
  closeEvents();
  state.game = null;
  state.selectedCardId = null;
  if (elements.resultModal.open) elements.resultModal.close();
  showOnly(elements.lobbyView);
  if (push) history.pushState({}, '', '/');
  try {
    const games = await api('/api/games');
    elements.waitingList.replaceChildren(...(games.waiting.length
      ? games.waiting.map((game) => gameListItem(game))
      : [emptyState('No public tables are waiting. Share a private code or open one yourself.')]
    ));
    elements.myGamesList.replaceChildren(...(games.mine.length
      ? games.mine.map((game) => gameListItem(game, true))
      : [emptyState('Your games will appear here.')]
    ));
  } catch (error) {
    showToast(error.message, 'error');
  }
}

function initials(name) {
  return (name || '?').slice(0, 1).toUpperCase();
}

function cardHtml(card, className = '') {
  if (!card) return '<div class="empty-discard">∅</div>';
  return `<div class="playing-card ${card.color === 'red' ? 'red' : ''} ${className}">
    <span class="corner"><span>${escapeHtml(card.rank)}</span><span>${card.symbol}</span></span>
    <span class="suit-center">${card.symbol}</span>
    <span class="corner bottom"><span>${escapeHtml(card.rank)}</span><span>${card.symbol}</span></span>
  </div>`;
}

function setTurnMessage(game) {
  const yours = game.turnPlayerId === game.you.id;
  elements.turnBanner.classList.toggle('waiting', !yours);
  if (game.status === 'match_over') {
    elements.turnTitle.textContent = game.matchWinnerId === game.you.id ? 'You won the match' : `${game.opponent.username} won the match`;
    elements.turnInstruction.textContent = `Final score: ${game.scores[game.you.id]}–${game.scores[game.opponent.id]}`;
    return;
  }
  if (game.status === 'round_over') {
    elements.turnTitle.textContent = 'Round complete';
    elements.turnInstruction.textContent = 'Review the score before the next deal';
    return;
  }
  if (!yours) {
    elements.turnTitle.textContent = `${game.opponent.username} is thinking`;
    elements.turnInstruction.textContent = game.phase === 'discard' ? 'They are choosing a discard' : 'Waiting for their draw';
    return;
  }
  elements.turnTitle.textContent = 'Your turn';
  if (game.phase === 'opening') elements.turnInstruction.textContent = 'Take the face-up card or pass';
  else if (game.phase === 'draw') elements.turnInstruction.textContent = 'Choose the stock or face-up discard';
  else if (game.phase === 'discard') elements.turnInstruction.textContent = 'Choose one card to discard—or knock';
}

function renderOpponentHand(count) {
  const cards = Array.from({ length: count }, () => {
    const card = document.createElement('span');
    card.className = 'mini-card-back';
    return card;
  });
  elements.opponentHand.replaceChildren(...cards);
  elements.opponentCardCount.textContent = `${count} card${count === 1 ? '' : 's'}`;
}

function renderHand(game) {
  if (!game.hand.some((card) => card.id === state.selectedCardId)) state.selectedCardId = null;
  const meldIds = new Set(game.handAnalysis.meldCardIds);
  const buttons = game.hand.map((card) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'hand-card-button';
    button.dataset.cardId = card.id;
    button.setAttribute('aria-label', `${card.rank} of ${card.suit}${state.selectedCardId === card.id ? ', selected' : ''}`);
    button.innerHTML = cardHtml(card);
    button.classList.toggle('selected', state.selectedCardId === card.id);
    button.classList.toggle('meld', meldIds.has(card.id));
    const forbidden = game.drawn?.source === 'discard' && game.drawn.cardId === card.id;
    button.classList.toggle('forbidden', forbidden);
    button.disabled = !game.actions.discard || forbidden || state.busy;
    button.addEventListener('click', () => {
      state.selectedCardId = state.selectedCardId === card.id ? null : card.id;
      renderHand(state.game);
      renderActionButtons(state.game);
    });
    return button;
  });
  elements.yourHand.replaceChildren(...buttons);
  elements.deadwoodPoints.textContent = game.handAnalysis.deadwoodPoints;
}

function renderActionButtons(game) {
  const selected = state.selectedCardId;
  elements.passButton.classList.toggle('hidden', !game.actions.pass);
  elements.passButton.disabled = state.busy || !game.actions.pass;
  elements.discardButton.disabled = state.busy || !game.actions.discard || !selected;
  elements.knockButton.disabled = state.busy || !selected || !game.actions.knockCards.includes(selected);
  elements.discardButton.classList.toggle('hidden', !game.actions.discard);
  elements.knockButton.classList.toggle('hidden', !game.actions.discard);
}

function renderHistory(game) {
  const entries = [...game.history].reverse().map((event) => {
    const entry = document.createElement('div');
    entry.className = 'history-entry';
    const actor = event.actor ? `<strong>${escapeHtml(event.actor.username)}</strong> ` : '';
    const card = event.card ? ` <b>${escapeHtml(event.card.rank)}${event.card.symbol}</b>` : '';
    entry.innerHTML = `${actor}${escapeHtml(event.message)}${card}`;
    return entry;
  });
  elements.historyPopover.replaceChildren(...(entries.length ? entries : [emptyState('No moves yet.') ]));
}

function revealCardHtml(card) {
  return `<span class="reveal-card ${card.color === 'red' ? 'red' : ''}"><span>${escapeHtml(card.rank)}</span><span>${card.symbol}</span></span>`;
}

function presentRoundResult(game) {
  if (!game.roundResult) return;
  const resultKey = `${game.id}-${game.roundNumber}-${game.roundResult.kind}`;
  if (state.presentedResult === resultKey && elements.resultModal.open) return;
  state.presentedResult = resultKey;
  const result = game.roundResult;
  const won = result.winnerId === game.you.id;
  const matchOver = game.status === 'match_over';
  elements.resultEyebrow.textContent = matchOver ? 'Match complete' : won ? 'Round won' : result.kind === 'draw' ? 'Round complete' : 'Round lost';
  elements.resultTitle.textContent = matchOver
    ? (game.matchWinnerId === game.you.id ? 'Match won.' : `${game.opponent.username} wins.`)
    : result.title;
  elements.resultMessage.textContent = result.message;
  elements.pointsAward.classList.toggle('hidden', result.points === 0);
  elements.pointsAward.innerHTML = `<strong>${result.points}</strong><span>point${result.points === 1 ? '' : 's'} to ${won ? 'you' : escapeHtml(game.opponent.username)}</span>`;

  const handEntries = result.hands ? Object.entries(result.hands) : [];
  elements.revealHands.replaceChildren(...handEntries.map(([playerId, hand]) => {
    const panel = document.createElement('section');
    panel.className = 'reveal-player';
    const name = Number(playerId) === game.you.id ? `${game.you.username} (you)` : game.opponent.username;
    panel.innerHTML = `<h3>${escapeHtml(name)}<span>${hand.deadwoodPoints} deadwood${hand.laidOff?.length ? ` · ${hand.laidOff.length} laid off` : ''}</span></h3><div class="reveal-cards">${hand.cards.map(revealCardHtml).join('')}</div>`;
    return panel;
  }));
  elements.nextRoundButton.classList.toggle('hidden', matchOver);
  elements.finishMatchButton.classList.toggle('hidden', !matchOver);
  if (!elements.resultModal.open) elements.resultModal.showModal();
}

function renderGame(game) {
  state.game = game;
  showOnly(elements.gameView);
  elements.gameCodeLabel.textContent = game.id;
  elements.roundLabel.textContent = game.status === 'waiting' ? 'Invitation open' : `Round ${game.roundNumber}`;
  elements.waitingRoom.classList.toggle('hidden', game.status !== 'waiting');
  elements.gameTableWrap.classList.toggle('hidden', game.status === 'waiting');

  if (game.status === 'waiting') {
    elements.waitingCode.textContent = game.id;
    return;
  }

  elements.opponentName.textContent = game.opponent.username;
  elements.opponentAvatar.textContent = initials(game.opponent.username);
  elements.yourName.textContent = game.you.username;
  elements.yourAvatar.textContent = initials(game.you.username);
  elements.opponentRole.textContent = game.dealerId === game.opponent.id ? 'Opponent · dealer' : 'Opponent';
  elements.yourRole.textContent = game.dealerId === game.you.id ? 'You · dealer' : 'You';
  elements.opponentScore.textContent = game.scores[game.opponent.id];
  elements.yourScore.textContent = game.scores[game.you.id];
  elements.targetScore.textContent = game.targetScore;
  renderOpponentHand(game.opponent.cardCount);
  setTurnMessage(game);
  elements.stockCount.textContent = game.stockCount;
  elements.stockPile.disabled = state.busy || !game.actions.drawStock;
  elements.discardPile.disabled = state.busy || !game.actions.drawDiscard;
  elements.discardCard.innerHTML = cardHtml(game.discardTop);
  renderHand(game);
  renderActionButtons(game);
  renderHistory(game);
  elements.handTip.textContent = game.actions.discard
    ? 'Select the card you want to return. Knock is available only when that discard leaves 10 or fewer deadwood points.'
    : 'Cards in your best meld arrangement are softly highlighted.';

  if (game.roundResult) presentRoundResult(game);
  else if (elements.resultModal.open) elements.resultModal.close();
}

function connectEvents(gameId) {
  closeEvents();
  const source = new EventSource(`/api/games/${gameId}/events`);
  state.eventSource = source;
  source.addEventListener('update', async () => {
    try {
      const body = await api(`/api/games/${gameId}`);
      state.selectedCardId = null;
      renderGame(body.game);
    } catch (error) {
      if (state.game?.status === 'waiting') {
        showToast(error.message, 'error');
        showLobby();
      }
    }
  });
}

async function openGame(gameId, push = true) {
  try {
    const body = await api(`/api/games/${gameId}`);
    state.selectedCardId = null;
    state.presentedResult = null;
    renderGame(body.game);
    connectEvents(gameId);
    if (push) history.pushState({ gameId }, '', `/game/${gameId}`);
  } catch (error) {
    showToast(error.message, 'error');
    await showLobby();
  }
}

async function joinGame(code) {
  const gameId = String(code ?? '').trim().toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(gameId)) return showToast('Enter a six-character game code.', 'error');
  try {
    const body = await api(`/api/games/${gameId}/join`, { method: 'POST', body: {} });
    state.selectedCardId = null;
    state.presentedResult = null;
    renderGame(body.game);
    connectEvents(gameId);
    history.pushState({ gameId }, '', `/game/${gameId}`);
  } catch (error) {
    showToast(error.message, 'error');
  }
}

async function gameAction(action) {
  if (!state.game || state.busy) return;
  state.busy = true;
  renderGame(state.game);
  try {
    const body = await api(`/api/games/${state.game.id}/action`, { method: 'POST', body: action });
    state.selectedCardId = null;
    renderGame(body.game);
  } catch (error) {
    showToast(error.message, 'error');
    try {
      const body = await api(`/api/games/${state.game.id}`);
      renderGame(body.game);
    } catch { /* A later navigation handles this. */ }
  } finally {
    state.busy = false;
    if (state.game) renderGame(state.game);
  }
}

async function copyCode() {
  const code = state.game?.id;
  if (!code) return;
  try {
    await navigator.clipboard.writeText(code);
    showToast(`Copied ${code}`);
  } catch {
    showToast(`Game code: ${code}`);
  }
}

elements.loginTab.addEventListener('click', () => setAuthMode('login'));
elements.registerTab.addEventListener('click', () => setAuthMode('register'));
elements.guestGameCode.addEventListener('input', () => {
  elements.guestGameCode.value = elements.guestGameCode.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
  elements.guestSubmit.textContent = elements.guestGameCode.value ? 'Join table as guest' : 'Play as guest';
});
elements.guestForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (state.busy) return;
  state.busy = true;
  elements.guestSubmit.disabled = true;
  const code = elements.guestGameCode.value.trim().toUpperCase();
  try {
    const body = await api('/api/guest', {
      method: 'POST',
      body: { nickname: elements.guestNickname.value },
    });
    state.user = body.user;
    setHeader();
    await showLobby(false);
    if (code) await joinGame(code);
    else history.replaceState({}, '', '/');
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    state.busy = false;
    elements.guestSubmit.disabled = false;
    if (state.game) renderGame(state.game);
  }
});
elements.authForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (state.busy) return;
  state.busy = true;
  elements.authSubmit.disabled = true;
  try {
    const body = await api(state.authMode === 'register' ? '/api/register' : '/api/login', {
      method: 'POST',
      body: { username: elements.username.value, password: elements.password.value },
    });
    state.user = body.user;
    elements.authForm.reset();
    setHeader();
    const match = location.pathname.match(/^\/game\/([A-Z0-9]{6})$/);
    if (match) await openGame(match[1], false);
    else await showLobby(false);
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    state.busy = false;
    elements.authSubmit.disabled = false;
  }
});

elements.logoutButton.addEventListener('click', async () => {
  try { await api('/api/logout', { method: 'POST', body: {} }); } catch { /* Clear local state either way. */ }
  history.pushState({}, '', '/');
  showAuth();
});

$('#create-game-button').addEventListener('click', async () => {
  try {
    const body = await api('/api/games', { method: 'POST', body: {} });
    renderGame(body.game);
    connectEvents(body.game.id);
    history.pushState({ gameId: body.game.id }, '', `/game/${body.game.id}`);
  } catch (error) { showToast(error.message, 'error'); }
});

elements.joinForm.addEventListener('submit', (event) => {
  event.preventDefault();
  joinGame(elements.gameCodeInput.value);
});
elements.gameCodeInput.addEventListener('input', () => {
  elements.gameCodeInput.value = elements.gameCodeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
});

$('#refresh-lobby-button').addEventListener('click', () => showLobby(false));
$('#back-to-lobby').addEventListener('click', () => showLobby());
$('#brand-button').addEventListener('click', () => state.user ? showLobby() : showAuth());
$('#copy-code-button').addEventListener('click', copyCode);
$('#waiting-code-button').addEventListener('click', copyCode);
$('#cancel-game-button').addEventListener('click', async () => {
  if (!state.game) return;
  try {
    await api(`/api/games/${state.game.id}`, { method: 'DELETE' });
    showToast('Invitation cancelled.');
    await showLobby();
  } catch (error) { showToast(error.message, 'error'); }
});

elements.stockPile.addEventListener('click', () => gameAction({ type: 'draw', source: 'stock' }));
elements.discardPile.addEventListener('click', () => gameAction({ type: 'draw', source: 'discard' }));
elements.passButton.addEventListener('click', () => gameAction({ type: 'pass' }));
elements.discardButton.addEventListener('click', () => gameAction({ type: 'discard', cardId: state.selectedCardId }));
elements.knockButton.addEventListener('click', () => gameAction({ type: 'knock', cardId: state.selectedCardId }));
elements.nextRoundButton.addEventListener('click', () => gameAction({ type: 'next_round' }));
elements.finishMatchButton.addEventListener('click', () => showLobby());

$('#log-toggle').addEventListener('click', () => elements.historyPopover.classList.toggle('hidden'));
$('#rules-button').addEventListener('click', () => elements.rulesModal.showModal());
document.querySelectorAll('[data-close-modal]').forEach((button) => {
  button.addEventListener('click', () => $(`#${button.dataset.closeModal}`).close());
});
elements.rulesModal.addEventListener('click', (event) => {
  if (event.target === elements.rulesModal) elements.rulesModal.close();
});

window.addEventListener('popstate', () => {
  const match = location.pathname.match(/^\/game\/([A-Z0-9]{6})$/);
  if (!state.user) showAuth();
  else if (match) openGame(match[1], false);
  else showLobby(false);
});

async function bootstrap() {
  setAuthMode('login');
  try {
    const body = await api('/api/me');
    if (!body.user) return showAuth();
    state.user = body.user;
    setHeader();
    const match = location.pathname.match(/^\/game\/([A-Z0-9]{6})$/);
    if (match) await openGame(match[1], false);
    else await showLobby(false);
  } catch {
    showAuth();
  }
}

bootstrap();
