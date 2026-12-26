import { getAllRecords } from '../storage/repository';
import { pullNewerCalvingRecordsFromCloud } from './calvingsApi';

export async function getScheduleCalvingEvidence() {
  await pullNewerCalvingRecordsFromCloud();
  return getAllRecords<Record<string, any> & { id: string | number }>('calvings');
}
