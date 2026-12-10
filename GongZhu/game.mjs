export const SUITS = ["♠", "♥", "♦", "♣"];
export const RANKS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
export const PIG = 10, HEART = 25, SHEEP = 35, POWER = 47;
const CLUB_TWO = 39;
export const DEFAULT_LOSS_LIMIT = 500;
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

export function legal(hand, trick, shown = {}, ledSuits = []) {
  if (!trick.length) {
    const leads = hand.filter(card => !Object.hasOwn(shown, card) || ledSuits.includes(suit(card)));
    return leads.length ? leads : [...hand];
  }
  const lead = suit(trick[0][1]);
  const following = hand.filter(card => suit(card) === lead);
  if (!following.length) return [...hand];
  if (following.length === 1 || ledSuits.includes(lead)) return following;
  return following.filter(card => !Object.hasOwn(shown, card));
}

export function ledHistory(game) {
  if (game.ledSuits) return game.ledSuits;
  const seen = new Set();
  for (const pile of game.piles ?? []) {
    for (let offset = 0; offset < pile.length; offset += 4) seen.add(suit(pile[offset]));
  }
  return [...seen];
}

export function legalPlay(game, seat = game.turn) {
  return legal(game.hands[seat], game.trick, game.shown, ledHistory(game));
}

function addReveals(hands, shown, seat, cards) {
  let automatic = null;
  for (const card of cards) {
    if (Object.hasOwn(shown, card)) continue;
    shown[card] = seat;
    if (Object.keys(shown).length === 3) {
      const missing = SPECIAL.find(special => !Object.hasOwn(shown, special));
      const holder = hands.findIndex(hand => hand.includes(missing));
      if (holder >= 0) {
        shown[missing] = holder;
        automatic = missing;
      }
    }
  }
  return automatic;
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
  }
  const deck = shuffle([...DECK]);
  const hands = Array.from({length: 4}, (_, seat) => deck.slice(seat * 13, seat * 13 + 13).sort((a, b) => a - b));
  const dealer = fresh ? hands.findIndex(hand => hand.includes(CLUB_TWO)) : game.nextDealer;
  Object.assign(game, {
    phase: "deal", round: game.round + 1, opening: [...game.totals], shown: {}, autoShown: null, ledSuits: [],
    dealer, nextDealer: dealer, turn: dealer, called: null, publicTeams: false,
    hands,
    piles: [[], [], [], []], voids: [[], [], [], []], teams: [0, 1, 0, 1],
    trick: [], previousTrick: null, number: 1, revealCount: 0, result: [], losers: [],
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
  const teamScoring = game.mode !== "solo";
  const sumTeam = [0, 0];
  if (teamScoring) individual.forEach((item, seat) => sumTeam[game.teams[seat]] += item.total);
  game.result = individual.map((item, seat) => {
    const roundScore = teamScoring ? sumTeam[game.teams[seat]] : item.total;
    game.totals[seat] += roundScore;
    return {...item, roundScore};
  });
  const lowest = Math.min(...game.totals);
  const limit = game.lossLimit ?? DEFAULT_LOSS_LIMIT;
  game.losers = lowest <= -limit ? game.totals.flatMap((total, seat) => total === lowest ? [seat] : []) : [];
  if (game.mode === "open") {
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
    const automatic = addReveals(game.hands, game.shown, seat, value);
    if (automatic != null) game.autoShown = automatic;
    game.revealCount += 1;
    game.turn = nextSeat(seat);
    if (game.revealCount === 4) game.phase = "play";
  } else if (kind === "play" && game.phase === "play" && legalPlay(game).includes(value)) {
    const lead = game.trick.length ? suit(game.trick[0][1]) : suit(value);
    if (suit(value) !== lead && !game.voids[seat].includes(lead)) game.voids[seat].push(lead);
    hand.splice(hand.indexOf(value), 1);
    game.trick.push([seat, value]);
    if (value === game.called) game.publicTeams = true;
    if (game.trick.length === 4) {
      game.ledSuits = [...new Set([...ledHistory(game), lead])];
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

function side(teams, seat, other) {
  return seat === other || (teams && teams[seat] === teams[other]);
}

function trickValue(game, trick) {
  const seat = winner(trick);
  const pile = game.piles[seat];
  const cards = trick.map(([, card]) => card);
  let value = score([...pile, ...cards], game.shown).total - score(pile, game.shown).total;
  if (cards.includes(PIG)) value += points(PIG, game.shown) * 0.95;
  if (cards.includes(SHEEP)) value += points(SHEEP, game.shown) * 0.28;
  return [seat, value];
}

function simulatedHands(game, own, unseen) {
  const pinned = [[], [], [], []];
  const hidden = [];
  for (const card of unseen) {
    if (Object.hasOwn(game.shown, card)) pinned[game.shown[card]].push(card);
    else hidden.push(card);
  }
  const opponents = [1, 2, 3].map(offset => (own + offset) % 4);
  const allowedSeats = new Map(hidden.map(card =>
    [card, opponents.filter(seat => pinned[seat].length < game.hands[seat].length && !game.voids[seat].includes(suit(card)))]
  ));
  for (let attempt = 0; attempt < 9; attempt++) {
    const bySeat = pinned.map(cards => [...cards]);
    const remaining = shuffle([...hidden]).sort((a, b) => allowedSeats.get(a).length - allowedSeats.get(b).length);
    let assigned = 0;
    for (const card of remaining) {
      const seats = allowedSeats.get(card).filter(i => bySeat[i].length < game.hands[i].length);
      if (!seats.length) break;
      bySeat[seats[Math.floor(Math.random() * seats.length)]].push(card);
      assigned += 1;
    }
    if (assigned === remaining.length) return bySeat;
  }
  const bySeat = pinned.map(cards => [...cards]);
  const remaining = shuffle([...hidden]);
  for (const seat of opponents) bySeat[seat].push(...remaining.splice(0, game.hands[seat].length - bySeat[seat].length));
  return bySeat;
}

function likelyTeams(game, sample, own) {
  if (game.mode === "open" || game.publicTeams) return game.teams;
  if (game.mode !== "dark" || game.called == null) return null;
  const partner = game.hands[own].includes(game.called) ? own : sample.findIndex(hand => hand.includes(game.called));
  return partner < 0 ? null : sample.map((_, seat) => seat === game.dealer || seat === partner ? 0 : 1);
}

export function botPlay(game) {
  const own = game.turn;
  const hand = game.hands[own];
  const choices = legalPlay(game);
  const ledSuits = ledHistory(game);
  if (choices.length === 1) return choices[0];
  const known = new Set([...hand, ...game.piles.flat(), ...game.trick.map(play => play[1])]);
  const unseen = DECK.filter(card => !known.has(card));
  const samples = Array.from({length: 14}, () => {
    const cards = simulatedHands(game, own, unseen);
    return {cards, teams:likelyTeams(game, cards, own)};
  });
  let bestCard = choices[0], bestValue = -Infinity;
  for (const card of choices) {
    let utility = 0;
    for (const {cards, teams} of samples) {
      const trial = [...game.trick, [own, card]];
      for (let seat = nextSeat(own); trial.length < 4; seat = nextSeat(seat)) {
        const options = legal(cards[seat], trial, game.shown, ledSuits);
        let chosen = options[0], best = -Infinity;
        for (const candidate of options) {
          const [taker, value] = trickValue(game, [...trial, [seat, candidate]]);
          const expected = (side(teams, seat, taker) ? value : -value * 0.58) + (candidate % 13) * (taker === seat ? -0.14 : 0.17);
          if (expected > best) [chosen, best] = [candidate, expected];
        }
        trial.push([seat, chosen]);
      }
      const [taker, value] = trickValue(game, trial);
      utility += side(teams, own, taker) ? value : -value * 0.67;
    }
    utility /= samples.length;
    const pigInPlay = !known.has(PIG) && (!Object.hasOwn(game.shown, PIG) || ledSuits.includes(0));
    if (game.trick.length === 0 && suit(card) === 0 && card < PIG && pigInPlay) utility += 7;
    utility += (card % 13) * (suit(card) === 0 && card > PIG && pigInPlay ? 0.42 : -0.09);
    if (utility > bestValue) [bestCard, bestValue] = [card, utility];
  }
  return bestCard;
}

function revealEstimate(game, own, sample, shown, teams, temperament) {
  const hands = sample.map((hand, seat) => [...(seat === own ? game.hands[own] : hand)]);
  const piles = [[], [], [], []];
  const history = [];
  const pointValues = DECK.map(card => points(card, shown));
  let lead = game.dealer;
  for (let round = 0; round < 13; round++) {
    const trick = [];
    let highest = -1, taker = lead, leadSuit = -1, trickPoints = 0;
    for (let i = 0; i < 4; i++) {
      const seat = (lead + i) % 4;
      const hand = hands[seat];
      const options = legal(hand, trick, shown, history);
      const canDrivePigOut = i === 0 && !hand.includes(PIG) && (history.includes(0) || !Object.hasOwn(shown, PIG));
      let best = -Infinity, chosen = options[0];
      for (const card of options) {
        const takesLead = i === 0 || (suit(card) === leadSuit && card > highest);
        const expectedTaker = takesLead ? seat : taker;
        const strength = card % 13;
        const value = trickPoints + pointValues[card];
        const capture = side(teams, seat, expectedTaker) ? value : -value * 0.6;
        const cost = (expectedTaker === seat ? -1 : 0.5) * strength * temperament[seat];
        const drivePigOut = canDrivePigOut && suit(card) === 0 && card < PIG;
        const utility = capture * (i === 3 ? 1 : 0.47 + i * 0.13) + cost + (drivePigOut ? 5 : 0);
        if (utility > best) [best, chosen] = [utility, card];
      }
      hand.splice(hand.indexOf(chosen), 1);
      trick.push([seat, chosen]);
      if (i === 0) leadSuit = suit(chosen);
      if (suit(chosen) === leadSuit && chosen > highest) {
        highest = chosen;
        taker = seat;
      }
      trickPoints += pointValues[chosen];
    }
    lead = taker;
    piles[lead].push(...trick.map(play => play[1]));
    if (!history.includes(leadSuit)) history.push(leadSuit);
  }
  return piles.reduce((sum, pile, seat) =>
    sum + score(pile, shown).total * (side(teams, own, seat) ? 1 : teams ? -0.55 : -0.22), 0);
}

export function botReveal(game) {
  const own = game.turn;
  const choices = game.hands[own].filter(card => SPECIAL.includes(card) && !Object.hasOwn(game.shown, card));
  if (!choices.length) return [];
  const unseen = DECK.filter(card => !game.hands[own].includes(card));
  const samples = Array.from({length: choices.length > 2 ? 8 : 16}, () => {
    const hands = simulatedHands(game, own, unseen);
    const teams = likelyTeams(game, hands, own);
    const temperament = hands.map(() => 0.37 + Math.random() * 0.71);
    const baseline = revealEstimate(game, own, hands, game.shown, teams, temperament);
    return {hands, teams, temperament, baseline};
  });
  let best = 5, chosen = [];
  for (let mask = 1; mask < 2 ** choices.length; mask++) {
    const selection = choices.filter((_, index) => mask & (1 << index));
    let gain = 0, wins = 0, losses = 0;
    for (const {hands, teams, temperament, baseline} of samples) {
      const shown = {...game.shown};
      addReveals(hands.map((hand, seat) => seat === own ? game.hands[own] : hand), shown, own, selection);
      const delta = revealEstimate(game, own, hands, shown, teams, temperament) - baseline;
      gain += Math.max(-410, Math.min(410, delta));
      if (delta > 0) wins++;
      if (delta < 0) losses++;
    }
    const benefit = gain / samples.length;
    if (wins > losses && benefit > best) [best, chosen] = [benefit, selection];
  }
  return chosen;
}

export function advance(game, now, isHuman) {
  if (game.phase === "lobby" || game.phase === "result" || now < game.due) return false;
  if (game.phase === "deal") {
    game.phase = game.mode === "dark" ? "call" : "reveal";
    setTurn(game, now);
  } else if (game.phase === "trick") {
    game.previousTrick = {number:game.number, plays:game.trick, winner:game.lastWinner};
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
    if (game.phase === "reveal") return act(game, "reveal", botReveal(game), now);
    if (game.phase === "play") return act(game, "play", botPlay(game), now);
    return false;
  } else return false;
  return true;
}
