import { randomInt } from 'node:crypto';

export const TARGET_SCORE = 100;
export const GIN_BONUS = 25;
export const UNDERCUT_BONUS = 25;

export const SUITS = ['clubs', 'diamonds', 'hearts', 'spades'];
export const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

const SUIT_SYMBOLS = {
  clubs: '♣',
  diamonds: '♦',
  hearts: '♥',
  spades: '♠',
};

function secureRandom() {
  return randomInt(0x1_0000_0000) / 0x1_0000_0000;
}

export function createDeck() {
  return SUITS.flatMap((suit) => RANKS.map((rank, rankIndex) => ({
    id: `${rank}-${suit}`,
    rank,
    suit,
    rankValue: rankIndex + 1,
    points: Math.min(rankIndex + 1, 10),
  })));
}

export function publicCard(card) {
  if (!card) return null;
  return {
    id: card.id,
    rank: card.rank,
    suit: card.suit,
    symbol: SUIT_SYMBOLS[card.suit],
    color: card.suit === 'diamonds' || card.suit === 'hearts' ? 'red' : 'black',
    points: card.points,
  };
}

export function shuffle(cards, random = secureRandom) {
  const result = [...cards];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(random() * (index + 1));
    [result[index], result[swapIndex]] = [result[swapIndex], result[index]];
  }
  return result;
}

function isSet(cards) {
  return cards.length >= 3 && cards.length <= 4 && cards.every((card) => card.rank === cards[0].rank);
}

function isRun(cards) {
  if (cards.length < 3 || !cards.every((card) => card.suit === cards[0].suit)) return false;
  const values = cards.map((card) => card.rankValue).sort((a, b) => a - b);
  return values.every((value, index) => index === 0 || value === values[index - 1] + 1);
}

export function isMeld(cards) {
  return isSet(cards) || isRun(cards);
}

function allMeldMasks(cards) {
  const melds = [];
  const limit = 1 << cards.length;
  for (let mask = 1; mask < limit; mask += 1) {
    let count = 0;
    const subset = [];
    for (let index = 0; index < cards.length; index += 1) {
      if (mask & (1 << index)) {
        count += 1;
        subset.push(cards[index]);
      }
    }
    if (count >= 3 && isMeld(subset)) melds.push({ mask, cards: subset });
  }
  return melds;
}

export function enumerateLayouts(cards) {
  const meldOptions = allMeldMasks(cards);
  const layouts = [];

  function visit(startIndex, usedMask, melds) {
    const deadwood = cards.filter((_, index) => !(usedMask & (1 << index)));
    layouts.push({
      melds: melds.map((meld) => [...meld]),
      deadwood,
      deadwoodPoints: deadwood.reduce((sum, card) => sum + card.points, 0),
    });

    for (let index = startIndex; index < meldOptions.length; index += 1) {
      const option = meldOptions[index];
      if ((option.mask & usedMask) === 0) {
        visit(index + 1, usedMask | option.mask, [...melds, option.cards]);
      }
    }
  }

  visit(0, 0, []);

  // Collapse equivalent outcomes caused by choosing nested run variants.
  const unique = new Map();
  for (const layout of layouts) {
    const meldKey = layout.melds
      .map((meld) => meld.map((card) => card.id).sort().join(','))
      .sort()
      .join('|');
    const key = `${meldKey}::${layout.deadwood.map((card) => card.id).sort().join(',')}`;
    if (!unique.has(key)) unique.set(key, layout);
  }
  return [...unique.values()];
}

export function analyzeHand(cards) {
  const layouts = enumerateLayouts(cards);
  layouts.sort((left, right) => (
    left.deadwoodPoints - right.deadwoodPoints
    || right.melds.reduce((sum, meld) => sum + meld.length, 0) - left.melds.reduce((sum, meld) => sum + meld.length, 0)
    || left.deadwood.length - right.deadwood.length
  ));
  return layouts[0];
}

function canLayCardOnMeld(card, meld) {
  if (isSet(meld)) {
    return meld.length === 3 && card.rank === meld[0].rank;
  }
  const sorted = [...meld].sort((left, right) => left.rankValue - right.rankValue);
  return card.suit === sorted[0].suit
    && (card.rankValue === sorted[0].rankValue - 1 || card.rankValue === sorted.at(-1).rankValue + 1);
}

function bestLayoff(deadwood, knockerMelds) {
  let best = {
    remaining: [...deadwood],
    laidOff: [],
    points: deadwood.reduce((sum, card) => sum + card.points, 0),
  };

  function visit(remaining, melds, laidOff) {
    const points = remaining.reduce((sum, card) => sum + card.points, 0);
    if (points < best.points || (points === best.points && laidOff.length > best.laidOff.length)) {
      best = { remaining: [...remaining], laidOff: [...laidOff], points };
    }

    for (let cardIndex = 0; cardIndex < remaining.length; cardIndex += 1) {
      for (let meldIndex = 0; meldIndex < melds.length; meldIndex += 1) {
        const card = remaining[cardIndex];
        if (!canLayCardOnMeld(card, melds[meldIndex])) continue;
        const nextRemaining = remaining.filter((_, index) => index !== cardIndex);
        const nextMelds = melds.map((meld, index) => index === meldIndex ? [...meld, card] : [...meld]);
        visit(nextRemaining, nextMelds, [...laidOff, card]);
      }
    }
  }

  visit([...deadwood], knockerMelds.map((meld) => [...meld]), []);
  return best;
}

export function scoreKnock(knockerHand, opponentHand) {
  const knockerLayout = analyzeHand(knockerHand);
  if (knockerLayout.deadwoodPoints > 10) {
    throw new GameRuleError('Your deadwood must total 10 points or fewer to knock.');
  }

  let opponentBest;
  if (knockerLayout.deadwoodPoints === 0) {
    const opponentLayout = analyzeHand(opponentHand);
    opponentBest = {
      layout: opponentLayout,
      remaining: opponentLayout.deadwood,
      laidOff: [],
      points: opponentLayout.deadwoodPoints,
    };
  } else {
    opponentBest = enumerateLayouts(opponentHand)
      .map((layout) => ({ layout, ...bestLayoff(layout.deadwood, knockerLayout.melds) }))
      .sort((left, right) => left.points - right.points || right.laidOff.length - left.laidOff.length)[0];
  }

  if (knockerLayout.deadwoodPoints === 0) {
    return {
      kind: 'gin',
      winner: 'knocker',
      points: GIN_BONUS + opponentBest.points,
      knocker: knockerLayout,
      opponent: opponentBest,
    };
  }

  if (opponentBest.points <= knockerLayout.deadwoodPoints) {
    return {
      kind: 'undercut',
      winner: 'opponent',
      points: UNDERCUT_BONUS + knockerLayout.deadwoodPoints - opponentBest.points,
      knocker: knockerLayout,
      opponent: opponentBest,
    };
  }

  return {
    kind: 'knock',
    winner: 'knocker',
    points: opponentBest.points - knockerLayout.deadwoodPoints,
    knocker: knockerLayout,
    opponent: opponentBest,
  };
}

export class GameRuleError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'GameRuleError';
    this.status = status;
  }
}

function otherPlayer(state, playerId) {
  return state.players.find((id) => id !== playerId);
}

function assertPlayerTurn(state, playerId) {
  if (state.status !== 'playing') throw new GameRuleError('This round is not accepting moves.');
  if (state.turn !== playerId) throw new GameRuleError('It is not your turn.', 409);
}

function addHistory(state, type, actor, message, card = null) {
  state.history.push({ type, actor, message, card: card ? publicCard(card) : null, at: Date.now() });
  if (state.history.length > 40) state.history = state.history.slice(-40);
}

export function startMatch(players, random = secureRandom) {
  if (!Array.isArray(players) || players.length !== 2 || players[0] === players[1]) {
    throw new GameRuleError('A match requires two different players.');
  }
  const dealer = players[Math.floor(random() * 2)];
  return dealRound({
    version: 1,
    players: [...players],
    scores: Object.fromEntries(players.map((id) => [id, 0])),
    roundNumber: 0,
    dealer,
    targetScore: TARGET_SCORE,
    history: [],
  }, random);
}

export function dealRound(previousState, random = secureRandom) {
  const state = structuredClone(previousState);
  state.roundNumber += 1;
  state.status = 'playing';
  state.phase = 'opening';
  state.roundResult = null;
  state.drawn = null;
  state.history = [];

  const deck = shuffle(createDeck(), random);
  state.hands = Object.fromEntries(state.players.map((id) => [id, []]));
  for (let count = 0; count < 10; count += 1) {
    for (const playerId of state.players) state.hands[playerId].push(deck.pop());
  }
  state.discard = [deck.pop()];
  state.stock = deck;
  state.openingPasses = [];
  const nonDealer = otherPlayer(state, state.dealer);
  state.turn = nonDealer;
  addHistory(state, 'round', null, `Round ${state.roundNumber} began. The non-dealer chooses first.`);
  return state;
}

function endExhaustedRound(state) {
  state.status = 'round_over';
  state.phase = 'round_over';
  state.turn = null;
  state.drawn = null;
  state.roundResult = {
    kind: 'draw',
    title: 'Stalemate',
    message: 'Only two cards remained in the stock. No points were scored.',
    points: 0,
    winnerId: null,
    hands: Object.fromEntries(state.players.map((id) => [id, summarizeHand(state.hands[id])])),
  };
  addHistory(state, 'round-over', null, 'The stock reached two cards. The round ended without a score.');
}

function summarizeHand(
  hand,
  layout = analyzeHand(hand),
  laidOff = [],
  scoringDeadwood = layout.deadwood,
  scoringPoints = layout.deadwoodPoints,
) {
  return {
    cards: hand.map(publicCard),
    melds: layout.melds.map((meld) => meld.map(publicCard)),
    deadwood: scoringDeadwood.map(publicCard),
    deadwoodPoints: scoringPoints,
    laidOff: laidOff.map(publicCard),
  };
}

function drawCard(state, playerId, source) {
  assertPlayerTurn(state, playerId);
  if (state.phase !== 'draw' && state.phase !== 'opening') {
    throw new GameRuleError('You have already drawn. Choose a card to discard.');
  }
  if (source !== 'stock' && source !== 'discard') throw new GameRuleError('Choose the stock or the discard pile.');

  if (state.phase === 'opening' && source === 'stock') {
    throw new GameRuleError('During the opening choice, take the face-up card or pass.');
  }
  if (source === 'stock' && state.stock.length <= 2) {
    endExhaustedRound(state);
    return;
  }

  const card = source === 'stock' ? state.stock.pop() : state.discard.pop();
  state.hands[playerId].push(card);
  state.drawn = { playerId, cardId: card.id, source };
  state.phase = 'discard';
  if (source === 'stock') addHistory(state, 'draw', playerId, 'drew from the stock.');
  else addHistory(state, 'draw', playerId, 'picked up the face-up card.', card);
}

function passOpening(state, playerId) {
  assertPlayerTurn(state, playerId);
  if (state.phase !== 'opening') throw new GameRuleError('Passing is only available during the opening choice.');
  if (state.openingPasses.includes(playerId)) throw new GameRuleError('You have already passed.');

  state.openingPasses.push(playerId);
  addHistory(state, 'pass', playerId, 'passed on the opening card.');
  if (state.openingPasses.length === 1) {
    state.turn = otherPlayer(state, playerId);
  } else {
    state.phase = 'draw';
    state.turn = otherPlayer(state, state.dealer);
    addHistory(state, 'opening', null, 'Both players passed. The non-dealer must draw from the stock.');
  }
}

function removeDiscardedCard(state, playerId, cardId) {
  const hand = state.hands[playerId];
  const cardIndex = hand.findIndex((card) => card.id === cardId);
  if (cardIndex < 0) throw new GameRuleError('That card is not in your hand.');
  if (state.drawn?.source === 'discard' && state.drawn.cardId === cardId) {
    throw new GameRuleError('You cannot immediately return the card you picked up.');
  }
  const [card] = hand.splice(cardIndex, 1);
  state.discard.push(card);
  return card;
}

function discardCard(state, playerId, cardId, knock) {
  assertPlayerTurn(state, playerId);
  if (state.phase !== 'discard' || state.drawn?.playerId !== playerId) {
    throw new GameRuleError('Draw a card before discarding.');
  }

  // Validate a knock before mutating the hand so an invalid knock can be retried.
  if (knock) {
    const remaining = state.hands[playerId].filter((card) => card.id !== cardId);
    if (remaining.length !== 10) throw new GameRuleError('Choose a card in your hand to discard.');
    if (analyzeHand(remaining).deadwoodPoints > 10) {
      throw new GameRuleError('That discard leaves more than 10 deadwood points. Choose another card or discard normally.');
    }
  }

  const card = removeDiscardedCard(state, playerId, cardId);
  state.drawn = null;
  addHistory(state, knock ? 'knock' : 'discard', playerId, knock ? 'discarded and knocked.' : 'discarded.', card);

  if (knock) {
    finishKnock(state, playerId);
    return;
  }

  if (state.stock.length <= 2) {
    endExhaustedRound(state);
    return;
  }
  state.phase = 'draw';
  state.turn = otherPlayer(state, playerId);
}

function finishKnock(state, knockerId) {
  const opponentId = otherPlayer(state, knockerId);
  const result = scoreKnock(state.hands[knockerId], state.hands[opponentId]);
  const winnerId = result.winner === 'knocker' ? knockerId : opponentId;
  state.scores[winnerId] += result.points;
  state.status = state.scores[winnerId] >= state.targetScore ? 'match_over' : 'round_over';
  state.phase = state.status;
  state.turn = null;
  const labels = {
    gin: 'Gin!',
    undercut: 'Undercut!',
    knock: 'Knock scored',
  };
  state.roundResult = {
    kind: result.kind,
    title: labels[result.kind],
    message: result.kind === 'gin'
      ? `Gin bonus plus ${result.opponent.points} opponent deadwood.`
      : result.kind === 'undercut'
        ? `The defender tied or beat the knock and earned the ${UNDERCUT_BONUS}-point undercut bonus.`
        : `${result.opponent.points} deadwood minus ${result.knocker.deadwoodPoints} deadwood.`,
    points: result.points,
    winnerId,
    knockerId,
    hands: {
      [knockerId]: summarizeHand(state.hands[knockerId], result.knocker),
      [opponentId]: summarizeHand(
        state.hands[opponentId],
        result.opponent.layout,
        result.opponent.laidOff,
        result.opponent.remaining,
        result.opponent.points,
      ),
    },
  };
  addHistory(state, 'round-over', winnerId, `${labels[result.kind]} ${result.points} points awarded.`);
}

export function applyAction(originalState, playerId, action, random = secureRandom) {
  const state = structuredClone(originalState);
  if (!state.players.includes(playerId)) throw new GameRuleError('You are not a player in this game.', 403);
  if (!action || typeof action.type !== 'string') throw new GameRuleError('A game action is required.');

  switch (action.type) {
    case 'pass':
      passOpening(state, playerId);
      break;
    case 'draw':
      drawCard(state, playerId, action.source);
      break;
    case 'discard':
      discardCard(state, playerId, action.cardId, false);
      break;
    case 'knock':
      discardCard(state, playerId, action.cardId, true);
      break;
    case 'next_round':
      if (state.status !== 'round_over') throw new GameRuleError('The current round is not over.');
      state.dealer = otherPlayer(state, state.dealer);
      return dealRound(state, random);
    default:
      throw new GameRuleError('Unknown game action.');
  }
  return state;
}

export function randomCode(length = 6) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let index = 0; index < length; index += 1) code += alphabet[randomInt(alphabet.length)];
  return code;
}

export function sortCards(cards) {
  return [...cards].sort((left, right) => (
    SUITS.indexOf(left.suit) - SUITS.indexOf(right.suit) || left.rankValue - right.rankValue
  ));
}
