import { randomUUID } from 'node:crypto';
import { addInventoryCount, findInventoryEntry, removeInventoryCount } from './berryInventory.js';

export const CASE_BERRY_TOKEN = 'case_wallet_berries';

function getCharacterSnapshot(account) {
  const character = account?.activeCharacter || account?.selectedCharacter || account?.character || {};
  return {
    characterId: account?.characterId || account?.activeCharacterId || character.id || null,
    characterName: account?.characterName || character.name || null,
  };
}

export function listAvailableCaseDeposits(caseRecord) {
  return (caseRecord?.deposits || []).filter(deposit =>
    Number.isSafeInteger(deposit.remainingQuantity) && deposit.remainingQuantity > 0,
  );
}

export function applyCaseDeposit(caseRecord, account, {
  depositId = randomUUID(),
  itemToken,
  amount = 1,
  userId,
  username = 'Unknown member',
  character = getCharacterSnapshot(account),
  now = new Date().toISOString(),
}) {
  if (!Number.isSafeInteger(amount) || amount < 1) throw new Error('Choose a valid deposit quantity.');
  if (caseRecord.deposits.some(entry => entry.id === depositId)) {
    return { status: 'already_recorded', deposit: caseRecord.deposits.find(entry => entry.id === depositId) };
  }

  let deposit;
  if (itemToken === CASE_BERRY_TOKEN) {
    const wallet = Number(account.wallet || 0);
    if (!Number.isSafeInteger(wallet) || wallet < amount) throw new Error('You do not have that many Berries.');
    account.wallet = wallet - amount;
    deposit = {
      id: depositId,
      caseId: caseRecord.id,
      kind: 'berry',
      itemId: CASE_BERRY_TOKEN,
      itemName: 'Berries',
      quantity: amount,
      remainingQuantity: amount,
      itemMetadata: { kind: 'berry' },
      depositorId: userId,
      depositorName: username,
      ...character,
      depositedAt: now,
      claims: [],
    };
  } else {
    const item = findInventoryEntry(account, itemToken);
    if (!item) throw new Error('That item is no longer in your inventory. Select it again.');
    if (item.metadata?.kind === 'chest' || item.metadata?.source === 'player_storage'
      || item.key.startsWith('owned_chest_')) {
      throw new Error('Storage chests cannot be put inside an item case.');
    }
    if (item.count < amount) throw new Error('You only have ' + item.count + ' × ' + item.name + '.');
    if (!removeInventoryCount(account, item.key, amount)) {
      throw new Error('That quantity is no longer available in your inventory.');
    }
    deposit = {
      id: depositId,
      caseId: caseRecord.id,
      kind: 'item',
      itemId: item.key,
      itemName: item.name,
      quantity: amount,
      remainingQuantity: amount,
      itemMetadata: structuredClone(item.metadata || {}),
      depositorId: userId,
      depositorName: username,
      ...character,
      depositedAt: now,
      claims: [],
    };
  }

  caseRecord.deposits.push(deposit);
  caseRecord.history.push({
    type: 'deposit',
    depositId,
    userId,
    username,
    itemName: deposit.itemName,
    quantity: amount,
    createdAt: now,
  });
  caseRecord.status = 'open';
  caseRecord.updatedAt = now;
  return { status: 'deposited', deposit };
}

export function applyCaseClaim(caseRecord, account, {
  depositId,
  userId,
  username = 'Unknown member',
  now = new Date().toISOString(),
}) {
  const deposit = caseRecord.deposits.find(entry => entry.id === depositId);
  if (!deposit || !Number.isSafeInteger(deposit.remainingQuantity) || deposit.remainingQuantity < 1) {
    return { status: 'unavailable' };
  }

  const amount = deposit.remainingQuantity;
  if (deposit.kind === 'berry') {
    const wallet = Number(account.wallet || 0);
    if (!Number.isSafeInteger(wallet + amount)) {
      throw new Error('Your Berry balance is too large to receive this deposit.');
    }
    account.wallet = wallet + amount;
  } else {
    if (!deposit.itemId || !deposit.itemName) throw new Error('This case item has invalid inventory data.');
    addInventoryCount(
      account,
      deposit.itemId,
      amount,
      deposit.itemName,
      structuredClone(deposit.itemMetadata || {}),
    );
  }

  deposit.remainingQuantity = 0;
  deposit.claimedBy = userId;
  deposit.claimedByName = username;
  deposit.claimedAt = now;
  deposit.claims ||= [];
  deposit.claims.push({ userId, username, quantity: amount, claimedAt: now });
  caseRecord.history.push({
    type: 'claim',
    depositId,
    userId,
    username,
    itemName: deposit.itemName,
    quantity: amount,
    createdAt: now,
  });
  caseRecord.status = listAvailableCaseDeposits(caseRecord).length ? 'open' : 'empty';
  caseRecord.updatedAt = now;
  return { status: 'claimed', deposit, quantity: amount };
}
