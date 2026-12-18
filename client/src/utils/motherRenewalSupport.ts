import { analysisDate, analysisDays, filterMaternalOffspringPeriod, summarizeOffspringSales, type AnalysisRecord, type MaternalAnalysis, type MaternalSnapshot } from './maternalAnalysis';
import { buildReproductiveEfficiency } from './reproductiveEfficiency';
import { buildMarketGroups, summarizeMarketComparison, type MarketBenchmark } from './marketComparison';
import { isAnimalBreedingInactive } from './animalLifecycle';
import { effectiveCalfStatus, matchesCompletedCalfSale, type SoldCalfViewRow, type SoldCalfViewSale } from '../services/soldCalfClassificationGuard';

const text = (v: unknown): string => typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
const female = (v: unknown) => ['雌', 'メス', '♀', '牝'].includes(text(v));
const positive = (v: unknown): number | null => {
  const n = Number(text(v));
  return text(v) && Number.isFinite(n) && n > 0 ? n : null;
};
const official = (v: unknown) => { const s = text(v); return s.startsWith('TEMP-') ? '' : s; };
const sameAnimal = (calf: AnalysisRecord, cow: AnalysisRecord) => {
  const a = official(calf.identificationNumber), b = official(cow.identificationNumber);
  const birthA = analysisDate(calf.birthday), birthB = analysisDate(cow.birthday);
  if (birthA && birthB && birthA !== birthB || a && b && a !== b) return false;
  if (a && b) return a === b;
  return Boolean(official(calf.calfNumber || calf.earTag) && official(calf.calfNumber || calf.earTag) === official(cow.earTag) &&
    birthA && birthA === birthB);
};
const calfView = (row: AnalysisRecord): SoldCalfViewRow => ({
  id: row.id, calfNumber: text(row.calfNumber || row.earTag), identificationNumber: text(row.identificationNumber),
  birthday: text(row.birthday || row.birthDate), calvingId: text(row.calvingId), managementStatus: text(row.managementStatus),
});
const saleView = (s: AnalysisRecord): SoldCalfViewSale => ({
  targetNumber: text(s.targetNumber), birthday: text(s.birthday), calvingId: text(s.calvingId),
  targetType: text(s.targetType), status: text(s.status), deletedAt: text(s.deletedAt),
});
export type RenewalMother = ReturnType<typeof buildMotherRows>[number];
function buildMotherRows(snapshot: MaternalSnapshot, analysis: MaternalAnalysis, asOf: string, references: readonly MarketBenchmark[]) {
  const recent = filterMaternalOffspringPeriod(analysis, 'recent3', 'birth');
  const efficiency = buildReproductiveEfficiency(analysis, asOf, '');
  const accepted = new Set(buildMarketGroups(analysis.observations.offspring).flatMap(g => g.sales.map(s => s.child.key)));
  const adultSold = (cow: AnalysisRecord) => snapshot.sales.some(s => {
    const tag = text(s.targetNumber);
    const birth = analysisDate(s.birthday), cowBirth = analysisDate(cow.birthday);
    return !s.deletedAt && s.targetType === '成牛' && s.status === '販売済み' && Boolean(tag) &&
      [official(cow.earTag), official(cow.identificationNumber)].includes(tag) &&
      (!birth || !cowBirth || birth === cowBirth);
  });
  const activeCows = snapshot.cattle.filter(c => !c.deletedAt && female(c.sex) && c.stage !== '育成牛' &&
    !isAnimalBreedingInactive(c, asOf) && !adultSold(c));
  return activeCows.flatMap(cow => {
    const row = analysis.mothers.find(m => m.key === text(cow.id));
    const period = recent.mothers.find(m => m.key === text(cow.id));
    if (!row || !period) return [];
    const calvings = row.calvings.map(c => c.date).sort();
    return [{ id: text(cow.id), name: row.name, earTag: row.earTag, birthday: analysisDate(cow.birthday),
      recordedParity: positive(cow.parity), calvingCount: calvings.length, latestCalving: calvings[calvings.length - 1] || '',
      intervalCount: row.intervals.length, averageInterval: row.averageInterval,
      reproduction: efficiency.mothers.find(m => m.key === row.key),
      recentCalvingCount: Math.min(3, calvings.length),
      recent: summarizeOffspringSales(period.offspring),
      market: summarizeMarketComparison(period.offspring.filter(c => accepted.has(c.key)), [...references]) }];
  });
}
export type RenewalCandidate = {
  key: string; id: string; kind: 'calf' | 'cattle'; name: string; earTag: string; birthday: string; ageDays: number | null;
  status: string; weight: number | null; sire: string; recordedDam: string; geneticDam: string; birthDam: string;
  geneticDamSales: ReturnType<typeof summarizeOffspringSales> | null; geneticDamInterval: number | null; geneticDamIntervalCount: number;
};
/** Evidence only. Neither inactive records nor missing measurements can turn into a recommendation. */
export function buildMotherRenewalSupport(snapshot: MaternalSnapshot, analysis: MaternalAnalysis, asOf: string, references: readonly MarketBenchmark[] = []) {
  const mothers = buildMotherRows(snapshot, analysis, asOf, references);
  const allCows = snapshot.cattle.filter(c => !c.deletedAt);
  const calves = snapshot.calves.filter(c => !c.deletedAt);
  const sales = snapshot.sales.map(saleView);
  const cowSold = (cow: AnalysisRecord) => snapshot.sales.some(s => !s.deletedAt && s.status === '販売済み' &&
    s.targetType === '成牛' && text(s.targetNumber) && [official(cow.earTag), official(cow.identificationNumber)].includes(text(s.targetNumber)) &&
    (!analysisDate(s.birthday) || !analysisDate(cow.birthday) || analysisDate(s.birthday) === analysisDate(cow.birthday)));
  const stats = (row: AnalysisRecord, kind: 'calf' | 'cattle', linked?: AnalysisRecord): RenewalCandidate => {
    const calf = kind === 'calf' ? row : linked;
    const child = calf ? analysis.observations.offspring.find(c => c.key === 'calf:' + text(calf.id)) : undefined;
    const genetic = child?.geneticMother ? analysis.mothers.find(m => m.key === child.geneticMother) : undefined;
    const birth = child?.birthMother ? analysis.mothers.find(m => m.key === child.birthMother) : undefined;
    const birthday = analysisDate(row.birthday || row.birthDate);
    return {
      key: kind + ':' + text(row.id), id: text(row.id), kind, name: text(row.name) || '名号未登録',
      earTag: official(kind === 'calf' ? row.calfNumber || row.earTag : row.earTag), birthday,
      ageDays: analysisDays(birthday, asOf),
      status: kind === 'calf' ? effectiveCalfStatus(calfView(row), sales).managementStatus || '育成中' : '育成牛',
      weight: kind === 'calf' ? positive(row.currentWeight) : null,
      sire: text(kind === 'calf' ? row.sireName : row.sire),
      recordedDam: text(calf ? (calf.geneticMotherCowName || (calf.breedingMethod === '受精卵移植' ? '' : calf.motherName)) : row.dam),
      geneticDam: genetic ? genetic.name + '（耳標 ' + genetic.earTag + '）' : '',
      birthDam: birth && birth.key !== genetic?.key ? birth.name + '（耳標 ' + birth.earTag + '）' : '',
      geneticDamSales: genetic ? summarizeOffspringSales(analysis.observations.offspring.filter(c => c.geneticMother === genetic.key)) : null,
      geneticDamInterval: genetic?.averageInterval ?? null, geneticDamIntervalCount: genetic?.intervals.length ?? 0,
    };
  };
  const candidates: RenewalCandidate[] = [];
  for (const calf of calves) {
    if (!female(calf.sex) || isAnimalBreedingInactive(calf, asOf) ||
        sales.some(s => matchesCompletedCalfSale(calfView(calf), s)) ||
        calf.managementStatus === '牛台帳へ移行済み' || calf.promotedCattleId ||
        allCows.some(c => sameAnimal(calf, c))) continue;
    candidates.push(stats(calf, 'calf'));
  }
  for (const cow of allCows) {
    if (cow.stage !== '育成牛' || !female(cow.sex) || isAnimalBreedingInactive(cow, asOf) || cowSold(cow)) continue;
    const matches = calves.filter(c => sameAnimal(c, cow));
    if (matches.some(c => sales.some(s => matchesCompletedCalfSale(calfView(c), s)))) continue;
    candidates.push(stats(cow, 'cattle', matches.length === 1 ? matches[0] : undefined));
  }
  const order = (a: {earTag:string;name:string}, b: {earTag:string;name:string}) =>
    a.earTag.localeCompare(b.earTag, 'ja', {numeric:true}) || a.name.localeCompare(b.name, 'ja');
  return { mothers: mothers.sort(order), candidates: candidates.sort(order) };
}
