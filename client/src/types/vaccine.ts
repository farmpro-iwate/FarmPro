export type VaccinePaymentMethod = '精算書払い' | '請求書払い' | '現金払い';

export type Vaccine = {
  id: number;
  targetType: string;
  targetNumber: string;
  targetName: string;
  vaccineName: string;
  vaccinationDate: string;
  nextDueDate: string;
  status: string;
  note: string;
  /** Optional for backwards compatibility with existing records. */
  cost?: string;
  paymentMethod?: VaccinePaymentMethod | '';
  createdAt?: string;
  updatedAt?: string;
};

export type VaccineInput = Omit<Vaccine, 'id' | 'createdAt' | 'updatedAt'>;
