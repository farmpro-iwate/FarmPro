import { getCalfList } from './calfApi';
import { getCattleList } from './api';
import { buildCalfGroupTargets, buildCattleGroupTargets, normalizeFeedAnimalNumber, type FeedAllocationTargetAnimal } from './feedAllocationTargets';
import { animalLifecycleDate } from '../utils/animalLifecycle';

export type StocktakeIndividual = FeedAllocationTargetAnimal & { key: string; groupLabel: string };
export type StocktakeIndividualAmounts = Record<string, string>;

export function stocktakeAnimalKey(animal: Pick<FeedAllocationTargetAnimal, 'animalType'|'animalId'>) {
  return animal.animalType + ':' + animal.animalId;
}
export function stocktakeAnimalTag(animal: Pick<FeedAllocationTargetAnimal, 'earTag'>) {
  return normalizeFeedAnimalNumber(animal.earTag);
}

/** Do not infer historical eligibility for sold/promoted/calves or cattle
 * with missing dates. The selector is intentionally limited to identifiable,
 * currently eligible animals that existed by the selected month end. */
export async function getStocktakeIndividuals(monthEnd: string): Promise<StocktakeIndividual[]> {
  if (!animalLifecycleDate(monthEnd)) throw new Error('棚卸月を確認してください。');
  const [calves, cattle] = await Promise.all([getCalfList(), getCattleList()]);
  const eligibleDate = (animal: { birthday: string }) => !!animalLifecycleDate(animal.birthday) && animal.birthday <= monthEnd;
  const eligibleCattle = cattle.filter(animal => eligibleDate(animal) &&
    (!animal.acquisitionDate || (!!animalLifecycleDate(animal.acquisitionDate) && animal.acquisitionDate <= monthEnd)));
  const allTags = [...calves.map(a => normalizeFeedAnimalNumber(a.calfNumber || a.temporaryCalfNumber)),
    ...cattle.map(a => normalizeFeedAnimalNumber(a.earTag))].filter(Boolean);
  const withLabel = (animals: FeedAllocationTargetAnimal[], groupLabel: string) => animals.map(animal => ({
    ...animal, key: stocktakeAnimalKey(animal), groupLabel,
  }));
  const candidates = [
    ...withLabel(buildCalfGroupTargets(calves.filter(eligibleDate), monthEnd), '子牛'),
    ...withLabel(buildCattleGroupTargets(eligibleCattle, 'growingCattleGroup', monthEnd), '育成牛'),
    ...withLabel(buildCattleGroupTargets(eligibleCattle, 'breedingCattleGroup', monthEnd), '繁殖牛'),
  ];
  return candidates.filter(a => {
    const tag = stocktakeAnimalTag(a);
    return !!tag && allTags.filter(t => t === tag).length === 1 &&
      candidates.filter(b => b.key === a.key).length === 1 &&
      (!!a.animalName.trim() || /^\d{10}$/.test(a.earTag.trim()));
  });
}

export function selectStocktakeIndividuals(options: StocktakeIndividual[], amounts: StocktakeIndividualAmounts) {
  const selected: Array<StocktakeIndividual & { quantity: number }> = [];
  const tags = new Set<string>();
  for (const [key, value] of Object.entries(amounts)) {
    const quantity = Number(value);
    const animal = options.find(a => a.key === key);
    const tag = animal && stocktakeAnimalTag(animal);
    if (!animal || !tag || tags.has(tag) || !value.trim() || !Number.isFinite(quantity) ||
      quantity <= 0 || Math.abs(quantity * 1000 - Math.round(quantity * 1000)) > 0.000001)
      throw new Error('個体・使用量を確認してください。数量は正の値で小数第3位まで入力してください。');
    tags.add(tag);
    selected.push({ ...animal, quantity });
  }
  return selected;
}
