/** One activity catalogue for the global menu, the animal dialog and QR/card entry points.
 * Context-specific navigation is derived here; no menu owns its own procedure routes.
 */
export const activityRegistrationItems = [
  { key: 'heat', label: '発情', icon: '❤️', path: '/breedings/new' },
  { key: 'breeding', label: '種付', icon: '🐂', path: '/breedings/method' },
  { key: 'pregnancy', label: '妊娠鑑定', icon: '🔍', path: '/breedings' },
  { key: 'calving', label: '分娩', icon: '🍼', path: '/calvings/new' },
  { key: 'weaning', label: '離乳', icon: '🥛', path: '/calf-feeding-weaning' },
  { key: 'treatment', label: '治療', icon: '💉', path: '/treatments/new' },
  { key: 'medication', label: '投薬', icon: '💊', path: '/treatments/new?recordType=投薬' },
  { key: 'castration', label: '去勢', icon: '', path: '/treatments/new?recordType=去勢' },
  { key: 'hoof', label: '削蹄', icon: '', path: '/hoof-care/new' },
  { key: 'dehorning', label: '除角', icon: '', path: '/treatments/new?recordType=除角' },
  { key: 'vaccine', label: 'ワクチン', icon: '💉', path: '/vaccines/new' },
  { key: 'sale', label: '出荷・販売', icon: '💰', path: '/sales/new' },
  { key: 'farm', label: '農場作業', icon: '🧹', path: '/activities/new?type=farm' },
  { key: 'animal', label: '個体の記録', icon: '📝', path: '/activities/new?type=animal' },
  { key: 'lifecycle', label: '死亡・廃用', icon: '', path: '/animal-lifecycle/new' },
] as const;

type ActivityItem = typeof activityRegistrationItems[number];
export type ActivityTarget = {
  kind: 'calf' | 'cattle';
  id: string | number;
  number: string;
  name: string;
  sex?: string;
  birthday?: string;
  motherName?: string;
  isSold?: boolean;
  isDeceased?: boolean;
  breedingInactive?: boolean;
  isWeaned?: boolean;
};

const breedingKeys = new Set(['heat', 'breeding', 'pregnancy', 'calving']);
const treatmentKeys = new Set(['treatment', 'medication', 'castration', 'hoof', 'dehorning']);
const isVisible = (item: ActivityItem, target: ActivityTarget | null) => {
  if (item.key === 'farm') return true;
  if (!target) return false;
  if (target.isSold) return false;
  if (item.key === 'lifecycle') return true;
  if (target.isDeceased) return false;
  if (breedingKeys.has(item.key)) return target.kind === 'cattle' && !target.breedingInactive;
  if (item.key === 'weaning') return target.kind === 'calf';
  return true;
};

function contextualPath(item: ActivityItem, target: ActivityTarget | null) {
  if (!target || item.key === 'farm') return item.path;
  const id = String(target.id);
  const isCalf = target.kind === 'calf';
  const returnTo = `/${isCalf ? 'calves' : 'cattle'}/${encodeURIComponent(id)}`;
  if (item.key === 'weaning') return `/calf-feeding-weaning/${encodeURIComponent(id)}/edit`;
  if (item.key === 'lifecycle' || item.key === 'animal') {
    const params = new URLSearchParams({ animalKind: target.kind, animalId: id, returnTo });
    if (item.key === 'animal') params.set('type', 'animal');
    return `${item.path.split('?')[0]}?${params}`;
  }
  const [pathname, search = ''] = item.path.split('?');
  const params = new URLSearchParams(search);
  params.set('targetNumber', target.number);
  params.set('targetName', target.name);
  params.set('returnTo', returnTo);
  if (treatmentKeys.has(item.key) || item.key === 'sale') params.set(isCalf ? 'calfId' : 'cattleId', id);
  if (item.key === 'vaccine' || item.key === 'sale') params.set('targetType', isCalf ? '子牛' : '成牛');
  if (item.key === 'sale') {
    params.set('source', target.kind);
    if (isCalf) {
      if (target.number.startsWith('TEMP-')) params.set('targetNumber', '');
      params.set('sex', target.sex || '');
      params.set('birthday', target.birthday || '');
      params.set('motherName', target.motherName || '');
    }
  }
  // With a selected cow, use the already scoped pregnancy-check list.
  return `${item.key === 'pregnancy' ? '/pregnancy-checks' : pathname}?${params}`;
}

export function getAnimalActivityItems(target: ActivityTarget | null) {
  return activityRegistrationItems.filter(item => isVisible(item, target)).map(item => ({
    ...item,
    label: item.key === 'weaning' ? (target?.isWeaned ? '離乳記録を確認・修正' : '哺育・離乳を入力')
      : item.key === 'lifecycle' && target?.isDeceased ? '死亡・廃用の記録を確認' : item.label,
    path: contextualPath(item, target),
  }));
}
