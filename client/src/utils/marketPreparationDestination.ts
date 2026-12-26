import type { projectMarketPreparation } from '../../../server/src/shared/alertRules';

export function marketPreparationDestination(preparation: NonNullable<ReturnType<typeof projectMarketPreparation>>) {
  const { target, title } = preparation;
  if (['削蹄確認','蹄の経過確認','蹄の状態確認'].includes(title) && target && target.animal.id != null && String(target.animal.id).trim()) {
    return `/${target.kind === 'calf' ? 'calves' : 'cattle'}/${encodeURIComponent(String(target.animal.id))}`;
  }
  return '/market-shipping-plan';
}
