import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GameRuleError,
  analyzeHand,
  applyAction,
  createDeck,
  isMeld,
  scoreKnock,
  startMatch,
} from '../src/gin.js';

const deck = createDeck();
const byId = new Map(deck.map((card) => [card.id, card]));
const cards = (...ids) => ids.map((id) => {
  assert.ok(byId.has(id), `Unknown test card ${id}`);
  return byId.get(id);
});

test('the deck contains 52 unique cards with standard deadwood values', () => {
  assert.equal(deck.length, 52);
  assert.equal(new Set(deck.map((card) => card.id)).size, 52);
  assert.equal(byId.get('A-spades').points, 1);
  assert.equal(byId.get('10-hearts').points, 10);
  assert.equal(byId.get('K-clubs').points, 10);
});

test('melds are same-rank sets or same-suit consecutive runs with ace low', () => {
  assert.equal(isMeld(cards('7-clubs', '7-diamonds', '7-spades')), true);
  assert.equal(isMeld(cards('3-hearts', '4-hearts', '5-hearts', '6-hearts')), true);
  assert.equal(isMeld(cards('J-hearts', 'Q-hearts', 'K-hearts')), true);
  assert.equal(isMeld(cards('Q-hearts', 'K-hearts', 'A-hearts')), false);
  assert.equal(isMeld(cards('3-hearts', '4-spades', '5-hearts')), false);
});

test('hand analysis finds disjoint melds and minimizes deadwood', () => {
  const hand = cards(
    'A-spades', '2-spades', '3-spades', '4-spades',
    '7-clubs', '7-diamonds', '7-hearts',
    '9-hearts', '10-hearts', 'J-hearts',
  );
  const result = analyzeHand(hand);
  assert.equal(result.deadwoodPoints, 0);
  assert.equal(result.deadwood.length, 0);
  assert.equal(result.melds.flat().length, 10);
});

test('gin scores the defender deadwood plus the 25-point bonus', () => {
  const knocker = cards(
    'A-clubs', '2-clubs', '3-clubs', '4-clubs',
    '7-diamonds', '7-hearts', '7-spades',
    '9-hearts', '10-hearts', 'J-hearts',
  );
  const defender = cards(
    'A-hearts', '2-diamonds', '3-spades', '4-hearts', '5-diamonds',
    '6-spades', '8-clubs', 'Q-diamonds', 'K-spades', 'J-clubs',
  );
  const result = scoreKnock(knocker, defender);
  assert.equal(result.kind, 'gin');
  assert.equal(result.winner, 'knocker');
  assert.equal(result.opponent.points, 59);
  assert.equal(result.points, 84);
  assert.deepEqual(result.opponent.laidOff, []);
});

test('a defender who ties or beats the knocker deadwood receives an undercut bonus', () => {
  const knocker = cards(
    '7-clubs', '7-diamonds', '7-hearts',
    '3-spades', '4-spades', '5-spades',
    '9-hearts', '10-hearts', 'J-hearts',
    '10-clubs',
  );
  const defender = cards(
    'A-clubs', '2-clubs', '3-clubs',
    '4-diamonds', '4-hearts', '4-spades',
    '8-spades', '9-spades', '10-spades',
    '5-hearts',
  );
  const result = scoreKnock(knocker, defender);
  assert.equal(result.kind, 'undercut');
  assert.equal(result.winner, 'opponent');
  assert.equal(result.knocker.deadwoodPoints, 10);
  assert.equal(result.opponent.points, 5);
  assert.equal(result.points, 30);
});

test('layoffs can extend a run more than once and reduce the scoring deadwood', () => {
  const knocker = cards(
    '5-hearts', '6-hearts', '7-hearts',
    '9-clubs', '9-diamonds', '9-spades',
    'J-clubs', 'Q-clubs', 'K-clubs',
    'A-diamonds',
  );
  const defender = cards(
    '3-hearts', '4-hearts',
    '2-clubs', '3-clubs', '4-clubs',
    '6-diamonds', '6-clubs', '6-spades',
    'Q-diamonds', 'K-spades',
  );
  const result = scoreKnock(knocker, defender);
  assert.deepEqual(result.opponent.laidOff.map((card) => card.id).sort(), ['3-hearts', '4-hearts']);
  assert.equal(result.opponent.points, 20);
  assert.equal(result.kind, 'knock');
  assert.equal(result.points, 19);
});

test('the opening choice starts with the non-dealer and passes to the dealer', () => {
  let state = startMatch([11, 22], () => 0);
  assert.equal(state.dealer, 11);
  assert.equal(state.turn, 22);
  assert.equal(state.phase, 'opening');
  assert.equal(state.hands[11].length, 10);
  assert.equal(state.hands[22].length, 10);
  assert.equal(state.stock.length, 31);

  state = applyAction(state, 22, { type: 'pass' });
  assert.equal(state.turn, 11);
  assert.equal(state.phase, 'opening');
  state = applyAction(state, 11, { type: 'pass' });
  assert.equal(state.turn, 22);
  assert.equal(state.phase, 'draw');

  assert.throws(
    () => applyAction(state, 11, { type: 'draw', source: 'stock' }),
    (error) => error instanceof GameRuleError && /not your turn/i.test(error.message),
  );
});

test('a face-up pickup cannot be immediately returned', () => {
  let state = startMatch([1, 2], () => 0);
  const playerId = state.turn;
  const upcardId = state.discard.at(-1).id;
  state = applyAction(state, playerId, { type: 'draw', source: 'discard' });
  assert.equal(state.hands[playerId].length, 11);
  assert.throws(
    () => applyAction(state, playerId, { type: 'discard', cardId: upcardId }),
    /cannot immediately return/i,
  );
});

test('an invalid knock leaves the original state untouched', () => {
  let state = startMatch([1, 2], () => 0.2345);
  const playerId = state.turn;
  state = applyAction(state, playerId, { type: 'draw', source: 'discard' });
  const before = structuredClone(state);
  const legalDiscard = state.hands[playerId].find((card) => card.id !== state.drawn.cardId);
  if (analyzeHand(state.hands[playerId].filter((card) => card.id !== legalDiscard.id)).deadwoodPoints > 10) {
    assert.throws(() => applyAction(state, playerId, { type: 'knock', cardId: legalDiscard.id }), /more than 10 deadwood/i);
    assert.deepEqual(state, before);
  }
});

test('a valid knock updates the score, reveals both hands, and can finish the match', () => {
  const ginHand = cards(
    'A-clubs', '2-clubs', '3-clubs', '4-clubs',
    '7-diamonds', '7-hearts', '7-spades',
    '9-hearts', '10-hearts', 'J-hearts',
  );
  const defender = cards(
    'A-hearts', '2-diamonds', '3-spades', '4-hearts', '5-diamonds',
    '6-spades', '8-clubs', 'Q-diamonds', 'K-spades', 'J-clubs',
  );
  const state = {
    version: 1,
    players: [1, 2],
    scores: { 1: 80, 2: 0 },
    roundNumber: 3,
    dealer: 2,
    targetScore: 100,
    history: [],
    status: 'playing',
    phase: 'discard',
    turn: 1,
    hands: { 1: [...ginHand, byId.get('K-diamonds')], 2: defender },
    stock: cards('A-diamonds', '2-hearts', '3-diamonds'),
    discard: [],
    openingPasses: [],
    drawn: { playerId: 1, cardId: 'K-diamonds', source: 'stock' },
    roundResult: null,
  };

  const finished = applyAction(state, 1, { type: 'knock', cardId: 'K-diamonds' });
  assert.equal(finished.status, 'match_over');
  assert.equal(finished.phase, 'match_over');
  assert.equal(finished.turn, null);
  assert.equal(finished.scores[1], 164);
  assert.equal(finished.roundResult.kind, 'gin');
  assert.equal(finished.roundResult.winnerId, 1);
  assert.equal(finished.roundResult.hands[1].cards.length, 10);
  assert.equal(finished.roundResult.hands[2].cards.length, 10);
});

test('stock exhaustion ends the round without points and the next deal alternates the dealer', () => {
  let state = startMatch([1, 2], () => 0);
  state.phase = 'draw';
  state.turn = 2;
  state.stock = state.stock.slice(0, 2);
  const scoresBefore = structuredClone(state.scores);
  state = applyAction(state, 2, { type: 'draw', source: 'stock' });
  assert.equal(state.status, 'round_over');
  assert.equal(state.roundResult.kind, 'draw');
  assert.deepEqual(state.scores, scoresBefore);

  const previousDealer = state.dealer;
  const next = applyAction(state, 1, { type: 'next_round' }, () => 0.5);
  assert.notEqual(next.dealer, previousDealer);
  assert.equal(next.roundNumber, 2);
  assert.equal(next.status, 'playing');
  assert.equal(next.hands[1].length, 10);
  assert.equal(next.hands[2].length, 10);
});
