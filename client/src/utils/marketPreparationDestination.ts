import type { projectMarketPreparation } from '../../../server/src/shared/alertRules';

export function marketPreparationDestination(preparation: NonNullable<ReturnType<typeof projectMarketPreparation>>) {
  const { target, title } = preparation;
  if (title === '削蹄確認' && target && target.animal.id != null && String(target.animal.id).trim()) {
    return `/${target.kind === 'calf' ? 'calves' : 'cattle'}/${encodeURIComponent(String(target.animal.id))}`;
  }
  return '/market-shipping-plan';
}
