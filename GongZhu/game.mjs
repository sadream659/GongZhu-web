export const SUITS = ["♠", "♥", "♦", "♣"];
export const RANKS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
export const PIG = 10, HEART = 25, SHEEP = 35, POWER = 47;
export const SPECIAL = [HEART, PIG, SHEEP, POWER];
export const DECK = Array.from({length: 52}, (_, card) => card);
const penalty = [0, 0, 0, 10, 10, 10, 10, 10, 10, 20, 30, 40, 50];
export const suit = card => Math.floor(card / 13);
export const face = card => SUITS[suit(card)] + RANKS[card % 13];

export function shuffle(cards) {
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards;
}

export function legal(hand, trick) {
  const following = trick.length ? hand.filter(card => suit(card) === suit(trick[0][1])) : [];
  return following.length ? following : [...hand];
}

export function winner(trick) {
  return trick.reduce((best, play) => suit(play[1]) === suit(best[1]) && play[1] > best[1] ? play : best)[0];
}

export function points(card, shown) {
  if (card === PIG) return shown[PIG] === undefined ? -100 : -200;
  if (card === SHEEP) return shown[SHEEP] === undefined ? 100 : 200;
  if (suit(card) === 1) return -penalty[card % 13] * (shown[HEART] === undefined ? 1 : 2);
  return 0;
}

export function score(pile, shown) {
  const heartCount = pile.filter(card => suit(card) === 1).length;
  const grand = heartCount === 13 && [PIG, SHEEP, POWER].every(card => pile.includes(card));
  let total = pile.reduce((sum, card) => {
    const reverse = (suit(card) === 1 && heartCount === 13) || (card === PIG && grand);
    return sum + points(card, shown) * (reverse ? -1 : 1);
  }, 0);
  if (pile.includes(POWER)) {
    const alone = !heartCount && !pile.includes(PIG) && !pile.includes(SHEEP);
    const multiplier = shown[POWER] === undefined ? 1 : 2;
    total = alone ? 50 * multiplier : total * 2 * multiplier;
  }
  return {total, label: grand ? "大满贯" : heartCount === 13 ? "全红" : ""};
}

export function startHand(game, now, fresh = false) {
  if (fresh) {
    game.round = 0;
    game.totals = [0, 0, 0, 0];
    game.nextDealer = Math.floor(Math.random() * 4);
  }
  const deck = shuffle([...DECK]);
  Object.assign(game, {
    phase: "deal", round: game.round + 1, opening: [...game.totals], shown: {},
    dealer: game.nextDealer, turn: game.nextDealer, called: null, publicTeams: false,
    hands: Array.from({length: 4}, (_, seat) => deck.slice(seat * 13, seat * 13 + 13).sort((a, b) => a - b)),
    piles: [[], [], [], []], voids: [[], [], [], []], teams: [0, 1, 0, 1],
    trick: [], number: 1, revealCount: 0, result: [], losers: [],
  });
  setTurn(game, now, 1000);
}

function setTurn(game, now, delay = 320) {
  game.step += 1;
  game.due = now + delay;
}

function nextSeat(seat) {
  return (seat + 1) % 4;
}

function finish(game) {
  const individual = game.piles.map(pile => score(pile, game.shown));
  const sumTeam = [0, 0];
  individual.forEach((item, seat) => sumTeam[game.teams[seat]] += item.total);
  game.result = individual.map((item, seat) => {
    const roundScore = game.mode === "solo" ? item.total : sumTeam[game.teams[seat]];
    game.totals[seat] += roundScore;
    return {...item, roundScore};
  });
  game.losers = game.totals.flatMap((total, seat) => total <= -500 ? [seat] : []);
  if (game.mode !== "solo") {
    const losingTeams = new Set(game.losers.map(seat => game.teams[seat]));
    game.losers = game.teams.flatMap((team, seat) => losingTeams.has(team) ? [seat] : []);
  }
  game.phase = "result";
}

export function act(game, kind, value, now) {
  const seat = game.turn;
  const hand = game.hands[seat];
  if (kind === "call" && game.phase === "call" && DECK.includes(value) && !hand.includes(value)) {
    game.called = value;
    game.teams = game.hands.map((cards, i) => i === seat || cards.includes(value) ? 0 : 1);
    game.phase = "reveal";
  } else if (kind === "reveal" && game.phase === "reveal" && Array.isArray(value) && value.length <= 4 &&
      value.every(card => SPECIAL.includes(card) && hand.includes(card))) {
    for (const card of value) game.shown[card] = seat;
    game.revealCount += 1;
    game.turn = nextSeat(seat);
    if (game.revealCount === 4) game.phase = "play";
  } else if (kind === "play" && game.phase === "play" && legal(hand, game.trick).includes(value)) {
    const lead = game.trick.length ? suit(game.trick[0][1]) : suit(value);
    if (suit(value) !== lead && !game.voids[seat].includes(lead)) game.voids[seat].push(lead);
    hand.splice(hand.indexOf(value), 1);
    game.trick.push([seat, value]);
    if (value === game.called) game.publicTeams = true;
    if (game.trick.length === 4) {
      game.lastWinner = winner(game.trick);
      const played = game.trick.map(([, card]) => card);
      game.piles[game.lastWinner].push(...played);
      if (played.includes(PIG)) game.nextDealer = game.lastWinner;
      game.phase = "trick";
    } else {
      game.turn = nextSeat(seat);
    }
  } else {
    return false;
  }
  setTurn(game, now, game.phase === "trick" ? 1050 : 360);
  return true;
}

function side(game, seat, other) {
  return seat === other || ((game.mode === "open" || game.publicTeams) && game.teams[seat] === game.teams[other]);
}

function trickValue(game, trick) {
  const seat = winner(trick);
  const pile = game.piles[seat];
  const cards = trick.map(([, card]) => card);
  let value = score([...pile, ...cards], game.shown).total - score(pile, game.shown).total;
  if (cards.includes(PIG)) value += points(PIG, game.shown) * 0.7;
  if (cards.includes(SHEEP)) value += points(SHEEP, game.shown) * 0.2;
  return [seat, value];
}

function simulatedHands(game, own, unseen) {
  const bySeat = [[], [], [], []];
  const opponents = [1, 2, 3].map(offset => (own + offset) % 4);
  for (let attempt = 0; attempt < 9; attempt++) {
    const remaining = shuffle([...unseen]).sort((a, b) =>
      opponents.filter(i => !game.voids[i].includes(suit(a))).length -
      opponents.filter(i => !game.voids[i].includes(suit(b))).length);
    for (const seat of opponents) bySeat[seat] = [];
    let assigned = 0;
    for (const card of remaining) {
      const seats = opponents.filter(i => bySeat[i].length < game.hands[i].length && !game.voids[i].includes(suit(card)));
      if (!seats.length) break;
      bySeat[seats[Math.floor(Math.random() * seats.length)]].push(card);
      assigned += 1;
    }
    if (assigned === remaining.length) return bySeat;
  }
  const remaining = shuffle([...unseen]);
  for (const seat of opponents) bySeat[seat] = remaining.splice(0, game.hands[seat].length);
  return bySeat;
}

export function botPlay(game) {
  const own = game.turn;
  const hand = game.hands[own];
  const choices = legal(hand, game.trick);
  if (choices.length === 1) return choices[0];
  const known = new Set([...hand, ...game.piles.flat(), ...game.trick.map(play => play[1])]);
  const unseen = DECK.filter(card => !known.has(card));
  const samples = Array.from({length: 14}, () => simulatedHands(game, own, unseen));
  let bestCard = choices[0], bestValue = -Infinity;
  for (const card of choices) {
    let utility = 0;
    for (const sample of samples) {
      const trial = [...game.trick, [own, card]];
      for (let seat = nextSeat(own); trial.length < 4; seat = nextSeat(seat)) {
        const options = legal(sample[seat], trial);
        let chosen = options[0], best = -Infinity;
        for (const candidate of options) {
          const [taker, value] = trickValue(game, [...trial, [seat, candidate]]);
          const expected = (side(game, seat, taker) ? value : -value * 0.58) + (candidate % 13) * (taker === seat ? -0.14 : 0.17);
          if (expected > best) [chosen, best] = [candidate, expected];
        }
        trial.push([seat, chosen]);
      }
      const [taker, value] = trickValue(game, trial);
      utility += side(game, own, taker) ? value : -value * 0.67;
    }
    utility /= samples.length;
    if (game.trick.length === 0 && suit(card) === 0 && card < PIG && !hand.includes(PIG) && !known.has(PIG)) utility += 7;
    utility += (card % 13) * (suit(card) === 0 && card > PIG && !known.has(PIG) ? 0.42 : -0.09);
    if (utility > bestValue) [bestCard, bestValue] = [card, utility];
  }
  return bestCard;
}

export function advance(game, now, isHuman) {
  if (game.phase === "lobby" || game.phase === "result" || now < game.due) return false;
  if (game.phase === "deal") {
    game.phase = game.mode === "dark" ? "call" : "reveal";
    setTurn(game, now);
  } else if (game.phase === "trick") {
    if (game.number === 13) finish(game);
    else {
      game.trick = [];
      game.number += 1;
      game.phase = "play";
      game.turn = game.lastWinner;
    }
    setTurn(game, now);
  } else if (!isHuman(game.turn)) {
    const hand = game.hands[game.turn];
    if (game.phase === "call") return act(game, "call", shuffle(DECK.filter(card => !hand.includes(card)))[0], now);
    if (game.phase === "reveal") return act(game, "reveal", hand.includes(SHEEP) ? [SHEEP] : [], now);
    if (game.phase === "play") return act(game, "play", botPlay(game), now);
    return false;
  } else return false;
  return true;
}
