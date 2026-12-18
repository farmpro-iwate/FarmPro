import type { StoredRecord } from '../storage/types';

export type AnalysisRecord = StoredRecord;
export type MaternalSnapshot = Record<'cattle' | 'calves' | 'calvings' | 'breedings' | 'sales', AnalysisRecord[]>;
export type MotherBasis = 'birth' | 'genetic';
export type AnalysisOffspring = {
  key: string; number: string; name: string; birthday: string; sex: string; sire: string;
  birthMother: string; geneticMother: string; et: boolean; sources: string[];
  shippingDate: string; shippingAge: number | null; saleDate: string;
  /** The date source for the combined shipping/sale age; shippingDate itself is never substituted. */
  shippingAgeBasis?: 'shipping' | 'sale';
  price: number | null; weight: number | null; saleConflict: boolean;
  /** Actual birth weight and completed sale attributes, never estimated from age. */
  birthWeight?: number | null; marketName?: string; saleSex?: string; saleRecordId?: string; recordedSaleMother?: string;
};
export type CalvingInterval = { date: string; previous: string; days: number | null; source: string };
export type MotherAnalysis = {
  key: string; name: string; earTag: string; identificationNumber: string;
  calvings: CalvingInterval[]; intervals: number[]; averageInterval: number | null;
  serviceCount: number; checkedCount: number; conceivedCount: number;
  offspring: AnalysisOffspring[]; priceCount: number; averagePrice: number | null;
  shippingCount: number; averageShippingAge: number | null;
};
export type AnalysisService = {
  date: string; checkDate: string; conceived: boolean | null;
  motherKey?: string; method?: 'ai' | 'et' | 'other'; heatDate?: string; cancelled?: boolean;
  outcomeState?: 'pending' | 'review';
};
export type AnalysisBirth = { date: string; days: number | null; matchedMother: boolean };
export type AnalysisHeat = { date: string; motherKey?: string };
export type MaternalAnalysis = {
  mothers: MotherAnalysis[]; issues: string[];
  candidateSources?: { cattle: readonly AnalysisRecord[]; breedings: readonly AnalysisRecord[]; sales: readonly AnalysisRecord[] };
  observations: { births: AnalysisBirth[]; services: AnalysisService[]; offspring: AnalysisOffspring[]; unclassifiedServices?: AnalysisService[]; heats?: AnalysisHeat[] };
};

const text = (v: unknown) => typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
const first = (...values: unknown[]) => values.map(text).find(Boolean) || '';
const unique = <T,>(values: T[]) => [...new Set(values)];
export function analysisDate(value: unknown): string {
  const raw = text(value).replace(/\//g, '-');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return '';
  const stamp = Date.parse(`${raw}T00:00:00Z`);
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === raw ? raw : '';
}
export function analysisDays(start: string, end: string): number | null {
  if (!analysisDate(start) || !analysisDate(end) || end < start) return null;
  return (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000;
}
function numeric(value: unknown): number | null {
  const raw = text(value).replace(/,/g, '');
  if (!/^\d+(\.\d+)?$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}
export function analysisMean(values: number[]): number | null {
  return values.length ? values.reduce((sum, n) => sum + n, 0) / values.length : null;
}
function validRows(rows: AnalysisRecord[]) { return rows.filter(r => !r.deletedAt); }

export type OffspringSexGroup = '雄' | '去勢' | '雌' | '不明';
function knownSex(value: unknown): OffspringSexGroup {
  const raw = text(value);
  if (['雄', 'オス', 'おす', '牡'].includes(raw)) return '雄';
  if (['雌', 'メス', 'めす', '牝'].includes(raw)) return '雌';
  if (raw === '去勢') return '去勢';
  return '不明';
}
/** A completed sale's sex is preferred; male -> steer is a valid change. */
export function offspringComparisonSex(child: AnalysisOffspring): OffspringSexGroup {
  const birth = knownSex(child.sex), sale = knownSex(child.saleSex);
  if (birth !== '不明' && sale !== '不明' && (birth === '雌') !== (sale === '雌')) return '不明';
  return sale !== '不明' ? sale : birth;
}
const positiveWeight = (v: unknown) => { const n = numeric(v); return n !== null && n > 0 ? n : null; };
/** Sale weight is measured at sale, so DG uses the actual sale date, not a planned date. */
export function offspringSaleDg(child: AnalysisOffspring): number | null {
  const age = analysisDays(child.birthday, child.saleDate);
  const birth = positiveWeight(child.birthWeight), weight = positiveWeight(child.weight);
  return !child.saleConflict && age !== null && age > 0 && birth !== null && weight !== null && weight >= birth
    ? (weight - birth) / age : null;
}
/** Date used to group the same age observation in farm and maternal views. */
export function offspringAgeDate(child: AnalysisOffspring): string {
  return child.shippingAge === null || child.saleConflict ? '' : child.shippingAgeBasis === 'sale' ? child.saleDate : child.shippingDate;
}
export function summarizeOffspringSales(children: readonly AnalysisOffspring[]) {
  const clear = children.filter(c => !c.saleConflict);
  const sold = clear.filter(c => Boolean(analysisDate(c.saleDate)) || c.price !== null);
  const prices = sold.flatMap(c => c.price !== null ? [c.price] : []);
  const weights = clear.flatMap(c => c.weight !== null && c.weight > 0 ? [c.weight] : []);
  const ages = clear.flatMap(c => c.shippingAge !== null ? [c.shippingAge] : []);
  const dgs = clear.flatMap(c => { const dg = offspringSaleDg(c); return dg === null ? [] : [dg]; });
  return {
    saleCount: sold.length, priceCount: prices.length,
    totalPrice: prices.length ? prices.reduce((sum, v) => sum + v, 0) : null,
    averagePrice: analysisMean(prices),
    weightCount: weights.length, averageWeight: analysisMean(weights),
    shippingCount: ages.length, averageShippingAge: analysisMean(ages),
    saleDateAgeCount: clear.filter(c => c.shippingAge !== null && c.shippingAgeBasis === 'sale').length,
    dgCount: dgs.length, averageDg: analysisMean(dgs),
    sexCounts: (['雄', '去勢', '雌', '不明'] as const).map(sex => ({ sex, count: sold.filter(c => offspringComparisonSex(c) === sex).length })),
  };
}

/** Read-only calculations. Namespace-aware references never equate local IDs with ear tags. */
export function buildMaternalAnalysis(
  input: MaternalSnapshot, options: { today: string; basis?: MotherBasis; sex?: string },
): MaternalAnalysis {
  const today = analysisDate(options.today);
  const issues = new Set<string>();
  const cows = validRows(input.cattle).filter(c => !['雄', 'オス', '去勢'].includes(text(c.sex)));
  const calves = validRows(input.calves);
  const calvings = validRows(input.calvings);
  const breedings = validRows(input.breedings);
  const sales = validRows(input.sales).filter(s => s.targetType === '子牛' && ['出荷済み', '販売済み'].includes(text(s.status)));
  const pastDate = (v: unknown) => { const d = analysisDate(v); return d && d <= today ? d : ''; };
  const byCow = new Map<string, MotherAnalysis>(cows.map(c => [text(c.id), {
    key: text(c.id), name: first(c.name, '名号未登録'), earTag: text(c.earTag), identificationNumber: text(c.identificationNumber),
    calvings: [], intervals: [], averageInterval: null, serviceCount: 0, checkedCount: 0, conceivedCount: 0,
    offspring: [], priceCount: 0, averagePrice: null, shippingCount: 0, averageShippingAge: null,
  }]));
  function resolveCow(number: unknown, name: unknown, localId?: unknown): string {
    const ref = text(number), label = text(name), id = text(localId);
    let matches: AnalysisRecord[];
    if (ref) {
      matches = cows.filter(c => [c.earTag, c.identificationNumber, c.syncId].map(text).filter(Boolean).includes(ref));
      // Legacy local reference is usable only with a corroborating name.
      if (!matches.length && label) matches = cows.filter(c => text(c.id) === ref && text(c.name) === label);
      if (label) matches = matches.filter(c => text(c.name) === label);
    } else if (id) {
      matches = label ? cows.filter(c => text(c.id) === id && text(c.name) === label) : [];
    } else matches = label ? cows.filter(c => text(c.name) === label) : [];
    return matches.length === 1 ? text(matches[0].id) : '';
  }
  const motherFromCalving = (c: AnalysisRecord) => resolveCow(c.cowId, c.cowName, c.cattleId);
  const events = new Map<string, Map<string, { source: Set<string>; importedInterval: number | null }>>();
  function event(mother: string, value: unknown, source: string, importedInterval: unknown = '', unmatchedKey = '') {
    const date = pastDate(value);
    if (!date || !mother && !unmatchedKey) return;
    const key = mother || `unmatched:${unmatchedKey}`;
    const group = events.get(key) || new Map();
    const entry = group.get(date) || { source: new Set<string>(), importedInterval: null };
    entry.source.add(source);
    const interval = numeric(importedInterval);
    if (interval !== null && interval > 0) entry.importedInterval = interval;
    group.set(date, entry); events.set(key, group);
  }
  function unlinkedBirthKey(row: AnalysisRecord, calf = false): string {
    const linked = calf && row.calvingId ? calvings.find(c => text(c.id) === text(row.calvingId)) : undefined;
    if (linked) return unlinkedBirthKey(linked);
    const ref = calf ? first(row.recipientCowId, row.breedingMethod === '受精卵移植' ? '' : row.motherCowId) : text(row.cowId);
    return ref ? `mother:${ref}` : calf && row.calvingId ? `calving:${row.calvingId}` : `${calf ? 'calf' : 'calving'}:${row.id}`;
  }
  const children: AnalysisOffspring[] = [];
  const rawCalf = new Map<string, AnalysisRecord>();
  const childByCalving = new Map<string, AnalysisOffspring[]>();
  function addChild(row: AnalysisOffspring) { children.push(row); return row; }
  const emptyChild = (key: string): AnalysisOffspring => ({
    key, number: '', name: '', birthday: '', sex: '', sire: '', birthMother: '', geneticMother: '', et: false,
    sources: [], shippingDate: '', shippingAge: null, saleDate: '', price: null, weight: null, saleConflict: false,
  });
  for (const calf of calves) {
    const et = calf.breedingMethod === '受精卵移植' || Boolean(calf.recipientCowId && calf.geneticMotherCowId && calf.recipientCowId !== calf.geneticMotherCowId);
    const genetic = resolveCow(first(calf.geneticMotherCowId, calf.motherCowId), first(calf.geneticMotherCowName, calf.motherCowName, calf.motherName));
    const birth = calf.recipientCowId || calf.recipientCowName
      ? resolveCow(calf.recipientCowId, calf.recipientCowName) : et ? '' : genetic;
    const birthday = pastDate(first(calf.birthday, calf.birthDate));
    const child = addChild({ ...emptyChild(`calf:${calf.id}`), number: first(calf.calfNumber, calf.earTag, calf.identificationNumber),
      name: text(calf.name), birthday, sex: text(calf.sex), sire: text(calf.sireName), birthMother: birth, geneticMother: genetic,
      et, sources: ['子牛台帳'], birthWeight: positiveWeight(calf.startWeight) });
    rawCalf.set(child.key, calf);
    if (calf.calvingId) childByCalving.set(text(calf.calvingId), [...(childByCalving.get(text(calf.calvingId)) || []), child]);
    if (!birth || !genetic) issues.add('母牛を一意に照合できない子牛があります。照合できた母牛の集計だけに含めています。');
    if (!birthday) issues.add('生年月日が未入力・不正・未来の子牛は、日齢と分娩間隔の計算から除外しています。');
    event(birth, birthday, '子牛台帳', '', unlinkedBirthKey(calf, true));
  }
  const birthWeightConflicts = new Set<string>();
  function mergeBirthWeight(child: AnalysisOffspring, value: unknown) {
    if (birthWeightConflicts.has(child.key)) return;
    const weight = positiveWeight(value);
    if (weight === null) return;
    if (child.birthWeight !== null && child.birthWeight !== undefined && child.birthWeight !== weight) {
      child.birthWeight = null;
      birthWeightConflicts.add(child.key);
      issues.add('出生体重の記録が一致しない産子は、販売日基準DGを集計していません。');
    } else child.birthWeight = weight;
  }
  for (const calving of calvings) {
    const mother = motherFromCalving(calving);
    const date = pastDate(first(calving.actualCalvingDate, calving.calvingDate));
    if (!date) { if (calving.actualCalvingDate) issues.add('不正・未来の実分娩日は、分娩間隔の計算から除外しています。'); continue; }
    if (!mother) issues.add('母牛を照合できない分娩記録があります。母牛別の集計から除外しています。');
    event(mother, date, '分娩記録', '', unlinkedBirthKey(calving));
    const linked = childByCalving.get(text(calving.id)) || [];
    if (linked.length) {
      linked.forEach(child => {
        if (child.birthMother && child.birthMother !== mother || child.birthday && child.birthday !== date) {
          issues.add('分娩記録と子牛台帳の母牛・生年月日に相違があります。自動で統合していません。'); return;
        }
        child.birthMother = mother; if (!child.et) child.geneticMother ||= mother;
        child.birthday ||= date; child.sources.push('分娩記録');
        // A calving weight is not assignable to an individual twin.
        if (linked.length === 1 && mother) mergeBirthWeight(child, calving.birthWeightKg);
      });
      continue;
    }
    const same = mother ? children.filter(c => c.birthMother === mother && c.birthday === date) : [];
    if (same.length === 1) { same[0].sources.push('分娩記録'); mergeBirthWeight(same[0], calving.birthWeightKg); continue; }
    if (same.length > 1) { issues.add('同一母牛・同日の産子が複数あるため、分娩記録は頭数へ重ねて加算していません。'); continue; }
    const breeding = breedings.find(b => text(b.id) === text(calving.breedingId));
    const et = breeding?.breedingMethod === '受精卵移植';
    addChild({ ...emptyChild(`calving:${calving.id}`), number: text(calving.calfName), birthday: date,
      sex: text(calving.calfSex), sire: first(et ? breeding?.embryoSireName : breeding?.bullName), birthMother: mother,
      geneticMother: et ? resolveCow(breeding?.donorCowEarTag, breeding?.donorCowName) : mother,
      et, sources: ['分娩記録'], birthWeight: positiveWeight(calving.birthWeightKg) });
  }
  for (const cow of cows) {
    const history = Array.isArray(cow.importedOffspringHistory) ? cow.importedOffspringHistory as Record<string, unknown>[] : [];
    history.forEach((h, index) => {
      if (!h || typeof h !== 'object' || Array.isArray(h)) { issues.add('形式を確認できない取込産子履歴を集計から除外しています。'); return; }
      const date = pastDate(h.birthday);
      if (!date) { issues.add('生年月日が未入力・不正・未来の取込産子履歴は集計から除外しています。'); return; }
      const mother = text(cow.id);
      const same = children.filter(c => (c.birthMother === mother || c.geneticMother === mother) && c.birthday === date);
      let child: AnalysisOffspring;
      if (same.length === 1) {
        child = same[0];
        if (child.sources.every(s => s === '取込履歴') && text(h.name) && child.name && text(h.name) !== child.name) {
          child.price = null; child.saleConflict = true;
          issues.add('同一母牛・同日の取込産子名が異なるため、該当する取込価格を平均から除外しています。'); return;
        }
        if (text(h.sex) && child.sex && text(h.sex) !== child.sex || text(h.sire) && child.sire && text(h.sire) !== child.sire) {
          issues.add('取込履歴と産子の性別・父牛が一致しない記録があります。価格を自動で統合していません。');
          if (!child.et || child.birthMother === mother) event(mother, date, '取込履歴'); return;
        }
        child.sources = unique([...child.sources, '取込履歴']);
        child.sire ||= text(h.sire); child.sex ||= text(h.sex);
      } else if (same.length > 1) {
        issues.add('同一母牛・同日の産子が複数あるため、取込履歴の販売価格を自動で割り当てていません。'); return;
      } else child = addChild({ ...emptyChild(`import:${cow.id}:${index}`), name: text(h.name), birthday: date,
        sex: text(h.sex), sire: text(h.sire), birthMother: mother, geneticMother: mother, sources: ['取込履歴'] });
      // A donor's imported offspring history is not evidence that she gave birth to an ET calf.
      if (!child.et || child.birthMother === mother) event(mother, date, '取込履歴', h.calvingIntervalDays);
      const price = numeric(h.salePrice);
      if (price !== null && child.price !== null && child.price !== price) {
        child.saleConflict = true; child.price = null; issues.add('同じ産子の取込販売価格が複数あるため、平均販売価格から除外しています。');
      } else if (!child.saleConflict) child.price = price ?? child.price;
    });
  }
  // Each calf can contribute one completed sale. Planned/cancelled/adult sales never enter these metrics.
  const salesForChild = new Map<AnalysisOffspring, AnalysisRecord[]>();
  for (const sale of sales) {
    if (!pastDate(sale.status === '販売済み' ? sale.saleDate : sale.shippingDate)) {
      issues.add('日付が未入力・不正・未来の出荷販売記録は、産子の販売成績から除外しています。'); continue;
    }
    const number = text(sale.targetNumber), birthday = pastDate(sale.birthday);
    let candidates = children.filter(child => {
      const raw = rawCalf.get(child.key);
      const numbers = unique([child.number, raw?.identificationNumber, raw?.earTag, raw?.calfNumber].map(text).filter(Boolean));
      if (birthday && child.birthday && birthday !== child.birthday) return false;
      if (number && numbers.includes(number)) return true;
      if (number && numbers.length && !numbers.includes(number)) return false;
      if (raw && sale.calfId && text(raw.id) === text(sale.calfId)) {
        if (number && numbers.length && !numbers.includes(number)) return false;
        return Boolean(birthday && child.birthday === birthday);
      }
      return Boolean(sale.calvingId && (childByCalving.get(text(sale.calvingId)) || []).includes(child));
    });
    const knownLink = Boolean(sale.calfId && calves.some(c => text(c.id) === text(sale.calfId)) ||
      sale.calvingId && (calvings.some(c => text(c.id) === text(sale.calvingId)) || childByCalving.has(text(sale.calvingId))));
    // A legacy sale may be the only retained record of a past calf.
    if (!candidates.length && !knownLink && number && birthday) {
      const mother = resolveCow(sale.motherCowId, sale.motherName);
      const same = children.filter(c => c.birthMother === mother && c.birthday === birthday);
      if (mother && same.length === 1 && same[0].sources.every(s => s === '取込履歴')) candidates = same;
      else if (mother && !same.length) {
        candidates = [addChild({ ...emptyChild(`sale:${sale.id}`), number, name: text(sale.targetName), birthday,
          sex: text(sale.sex), birthMother: mother, geneticMother: '', sources: ['出荷販売'] })];
      }
    }
    if (!candidates.length && !knownLink && number && !children.some(c => c.number === number)) {
      // A sale-only legacy record can identify its birth mother independently of the calf's birth date.
      // Never merge it into an imported calf without a matching birthday, or infer its genetic mother.
      const mother = !birthday ? resolveCow(sale.motherCowId, sale.motherName) : '';
      candidates = [addChild({ ...emptyChild(`sale:${sale.id}`), number, name: text(sale.targetName), birthday,
        sex: text(sale.sex), birthMother: mother, sources: ['出荷販売'] })];
      if (!mother) issues.add('母牛や産子台帳を照合できない子牛販売があります。農場全体には含め、母牛別には割り当てていません。');
    }
    if (candidates.length !== 1) { issues.add('産子を一意に照合できない出荷販売記録があります。販売成績へ重ねて加算していません。'); continue; }
    const child = candidates[0];
    salesForChild.set(child, [...(salesForChild.get(child) || []), sale]);
  }
  for (const [child, records] of salesForChild) {
    const completed = records.filter(s => s.status === '販売済み');
    if (completed.length > 1 || records.length > 1 && !completed.length) {
      child.saleConflict = true; child.price = null;
      issues.add('同じ産子に複数の完了済み出荷販売記録があります。重複分は価格・日齢の平均から除外しています。'); continue;
    }
    const sale = completed[0] || records[0];
    const saleDate = pastDate(sale.saleDate), shippingDate = pastDate(sale.shippingDate);
    // A uniquely matched child may have a missing birth date in its own ledger.
    // Only use the recorded sale birthday, never the sale or planned shipment date as a substitute.
    const raw = rawCalf.get(child.key);
    const saleBirthday = pastDate(sale.birthday);
    const birthday = child.birthday || (!first(raw?.birthday, raw?.birthDate) ? saleBirthday : '');
    if (saleDate && birthday && saleDate < birthday || shippingDate && birthday && shippingDate < birthday) {
      child.price = null; child.saleConflict = true;
      issues.add('生年月日より前の出荷・販売日があります。該当する販売成績を集計から除外しています。'); continue;
    }
    child.birthday ||= birthday;
    child.number ||= text(sale.targetNumber); child.sex ||= text(sale.sex);
    child.recordedSaleMother = text(sale.motherName);
    // The sale record can supply a missing birth-mother link for a uniquely matched non-ET calf.
    // Never override explicit maternal references, ambiguous names, calving links, or a possible imported twin/duplicate.
    if (raw && !child.birthMother && !child.geneticMother && !child.et &&
        !first(raw.motherCowId, raw.motherCowName, raw.motherName, raw.recipientCowId, raw.recipientCowName,
          raw.geneticMotherCowId, raw.geneticMotherCowName, raw.calvingId) && !child.sources.includes('分娩記録')) {
      const mother = resolveCow(sale.motherCowId, sale.motherName);
      if (mother && child.birthday && !children.some(other => other !== child && other.birthday === child.birthday &&
        (other.birthMother === mother || other.geneticMother === mother))) child.birthMother = mother;
    }
    child.sources = unique([...child.sources, '出荷販売']);
    child.shippingDate = shippingDate;
    child.saleDate = sale.status === '販売済み' ? saleDate : '';
    // Use actual shipment first. Only an EMPTY actual shipment date allows fallback to a completed sale.
    // A malformed/future shipment date or a planned date must never silently become an actual shipment.
    const ageDate = shippingDate || (!text(sale.shippingDate) ? child.saleDate : '');
    child.shippingAge = analysisDays(child.birthday, ageDate);
    child.shippingAgeBasis = child.shippingAge === null ? undefined : shippingDate ? 'shipping' : 'sale';
    if (text(sale.shippingDate) && !shippingDate) issues.add('不正・未来の実出荷日があるため、該当する出荷・販売日齢を集計していません。');
    child.marketName = text(sale.marketName);
    child.saleSex = sale.status === '販売済み' ? text(sale.sex) : '';
    child.saleRecordId = sale.status === '販売済み' ? text(sale.id) : '';
    if (knownSex(child.saleSex) !== '不明' && knownSex(child.sex) !== '不明' && offspringComparisonSex(child) === '不明') {
      issues.add('子牛台帳と販売記録の性別が一致しない産子は、性別別集計で不明として扱います。');
    }
    child.price = sale.status === '販売済み' ? numeric(sale.salePrice) : null;
    child.saleConflict = false;
    const weight = numeric(sale.saleWeight); child.weight = weight !== null && weight > 0 ? weight : null;
  }
  const services: AnalysisService[] = [];
  const unclassifiedServices: AnalysisService[] = [];
  const heats: AnalysisHeat[] = [];
  for (const breeding of breedings) {
    const standard = breeding.recordKind === 'standard' || breeding.recordKind === undefined && !('breedingType' in breeding) && !('serviceDate' in breeding);
    if (!standard) {
      issues.add('旧形式の繁殖記録は、授精・ET回数と妊娠鑑定の割合から除外しています。');
      unclassifiedServices.push({ date: pastDate(first(breeding.serviceDate, breeding.inseminationDate, breeding.transferDate)), checkDate: '', conceived: null,
        motherKey: resolveCow(breeding.cowEarTag, breeding.cowName), method: 'other' });
      continue;
    }
    const date = breeding.breedingMethod === '受精卵移植' ? pastDate(breeding.transferDate) : pastDate(breeding.inseminationDate);
    const mother = resolveCow(breeding.cowEarTag, breeding.cowName);
    const heatDate = pastDate(breeding.heatDate);
    // heatDate is the saved actual observation, unlike nextHeatExpectedDate.
    // An observed heat remains an observation if insemination/transfer is not
    // performed or is cancelled. Never infer it from an AI/ET execution date.
    if (heatDate && (!date || heatDate <= date)) heats.push({ date: heatDate, motherKey: mother });
    else if (heatDate && date && heatDate > date) issues.add('実際の発情日が授精・移植日より後の記録は、発情発見率の発見頭数に含めていません。');
    if (!date) continue;
    const result = text(breeding.pregnancyResult);
    const checkDate = pastDate(breeding.pregnancyCheckDate);
    const definitive = ['受胎', '妊娠', '妊娠中', '空胎', '不受胎'].includes(result) && checkDate >= date;
    const conceived = definitive ? ['受胎', '妊娠', '妊娠中'].includes(result) : null;
    services.push({ date, checkDate: definitive ? checkDate : '', conceived, motherKey: mother,
      outcomeState: definitive ? undefined : ['', '未鑑定', '再鑑定予定', '再確認', '再鑑定', '再確認予定'].includes(result) ? 'pending' : 'review',
      method: breeding.breedingMethod === '受精卵移植' ? 'et' : ['種付', '人工授精', 'AI'].includes(text(breeding.breedingMethod)) ? 'ai' : 'other',
      heatDate, cancelled: ['取消', '取消済み', '中止', '移植中止'].includes(text(breeding.breedingStatus)) });
    const row = byCow.get(mother);
    if (!row) { issues.add('母牛を照合できない繁殖記録があります。繁殖成績から除外しています。'); continue; }
    row.serviceCount++;
    if (definitive) {
      row.checkedCount++; if (['受胎', '妊娠', '妊娠中'].includes(result)) row.conceivedCount++;
    }
  }
  const births: AnalysisBirth[] = [];
  for (const [key, group] of events) {
    const entries = [...group.entries()].sort(([a], [b]) => a.localeCompare(b));
    const matchedMother = byCow.has(key);
    const history = entries.map(([date, item], index) => {
      const previous = index ? entries[index - 1][0] : '';
      const days = matchedMother ? index ? analysisDays(previous, date) : item.importedInterval : null;
      births.push({ date, days, matchedMother });
      return { date, previous, days,
        source: [...item.source].join('・') };
    });
    const row = byCow.get(key);
    if (row) row.calvings = history;
  }
  for (const row of byCow.values()) {
    row.intervals = row.calvings.flatMap(c => c.days !== null && c.days > 0 ? [c.days] : []);
    row.averageInterval = analysisMean(row.intervals);
    row.offspring = children.filter(c => c[options.basis === 'genetic' ? 'geneticMother' : 'birthMother'] === row.key &&
      (!options.sex || offspringComparisonSex(c) === options.sex)).sort((a, b) => b.birthday.localeCompare(a.birthday));
    const prices = row.offspring.flatMap(c => c.price !== null && !c.saleConflict ? [c.price] : []);
    const ages = row.offspring.flatMap(c => c.shippingAge !== null && !c.saleConflict ? [c.shippingAge] : []);
    row.priceCount = prices.length; row.averagePrice = analysisMean(prices);
    row.shippingCount = ages.length; row.averageShippingAge = analysisMean(ages);
  }
  return { mothers: [...byCow.values()], issues: [...issues], observations: { births, services, offspring: children, unclassifiedServices, heats },
    candidateSources: { cattle: cows, breedings, sales: validRows(input.sales) } };
}

/** Calendar-year sale/shipment cohorts, or the last three recorded calvings per birth mother.
 * Never infer a calving from a sale alone. Twins born on the same date count as one calving.
 * Reproduction, original sale records and market registration inputs remain unchanged.
 */
export function filterMaternalOffspringPeriod(analysis: MaternalAnalysis, period: string, basis: MotherBasis): MaternalAnalysis {
  if (period === 'all' || (period === 'recent3' && basis !== 'birth')) return analysis;
  if (period !== 'recent3' && !/^\d{4}$/.test(period)) return analysis;
  const recent = period === 'recent3';
  const eligible = recent ? new Set(analysis.mothers.flatMap(row => {
    const dates = new Set([...new Set(row.calvings.map(c => c.date))].filter(Boolean).sort().slice(-3));
    return analysis.observations.offspring.filter(c => c.birthMother === row.key &&
      dates.has(c.birthday) && c.sources.some(s => s === '子牛台帳' || s === '分娩記録' || s === '取込履歴')).map(c => c.key);
  })) : new Set(analysis.observations.offspring.filter(c =>
    (c.saleDate || c.shippingDate).startsWith(period + '-')).map(c => c.key));
  const mothers = analysis.mothers.map(row => {
    const offspring = row.offspring.filter(c => eligible.has(c.key));
    const stats = summarizeOffspringSales(offspring);
    return { ...row, offspring, priceCount: stats.priceCount, averagePrice: stats.averagePrice,
      shippingCount: stats.shippingCount, averageShippingAge: stats.averageShippingAge };
  });
  return { ...analysis, mothers, observations: { ...analysis.observations,
    offspring: analysis.observations.offspring.filter(c => eligible.has(c.key)) } };
}
