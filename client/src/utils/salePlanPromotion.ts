import {hasSaleAnimalLink,sameSaleAnimalLink} from '../services/saleAnimalLink';
import { recordToInput, type SaleInput, type SaleRecord } from '../services/salesApi';
import { isSameSaleAnimal } from './saleDuplicateGuard';

/** Read-only selection. Ambiguous matches must never cause an automatic update. */
export function findMatchingPlannedSales(rows: SaleRecord[], input: SaleInput): SaleRecord[] {
  if (input.targetType !== '子牛' || input.status !== '販売済み') return [];
  return rows.filter(row => {
    if (row.status !== '出荷予定' || !isSameSaleAnimal(row, input)) return false;
    // An automatic mutation requires an unambiguous, strong identity.
    if(hasSaleAnimalLink(row)||hasSaleAnimalLink(input))return hasSaleAnimalLink(row)&&hasSaleAnimalLink(input)&&sameSaleAnimalLink(row,input);
    return Boolean(row.targetNumber.trim() && input.targetNumber.trim() &&
      row.targetNumber.trim() === input.targetNumber.trim() &&
      row.birthday && input.birthday &&
      row.birthday.slice(0, 10) === input.birthday.slice(0, 10));
  });
}

/** Preserve known planning details unless the confirmed sale provides a new value. */
export function promotePlannedSaleInput(planned: SaleRecord, confirmed: SaleInput): SaleInput {
  const previous = recordToInput(planned);
  return {
    ...previous,
    ...confirmed,
    expectedSaleRevision:previous.expectedSaleRevision,expectedSaleUpdatedAt:previous.expectedSaleUpdatedAt,
    targetNumber: hasSaleAnimalLink(planned)?previous.targetNumber:confirmed.targetNumber || previous.targetNumber,
    targetName: hasSaleAnimalLink(planned)?previous.targetName:confirmed.targetName || previous.targetName,
    sex: confirmed.sex || previous.sex,
    birthday: hasSaleAnimalLink(planned)?previous.birthday:confirmed.birthday || previous.birthday,
    motherName: confirmed.motherName || previous.motherName,
    calfId: confirmed.calfId || previous.calfId,
    cattleId: confirmed.cattleId || previous.cattleId,
    calvingId: hasSaleAnimalLink(planned)?previous.calvingId:confirmed.calvingId || previous.calvingId,
    motherCowId: confirmed.motherCowId || previous.motherCowId,
    shippingPlanDate: confirmed.shippingPlanDate || previous.shippingPlanDate,
    shippingDate: confirmed.shippingDate || previous.shippingDate,
    buyer: confirmed.buyer || previous.buyer,
    marketName: confirmed.marketName || previous.marketName,
    memo: confirmed.memo || previous.memo,
    // A confirmation from the user supplies the sale values; retain the planning ID.
    status: '販売済み',
  };
}
