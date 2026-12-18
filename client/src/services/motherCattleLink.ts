import {hasCalvingMotherLink} from './calvingAnimalLink';
import { createCattle, getCattleList } from './api';
import { updateCalving, type CalvingRecord } from './calvingsApi';

type LinkedCalvingRecord = CalvingRecord & {
  cattleId?: string;
};

export async function ensureCalvingMotherCattle(
  record: LinkedCalvingRecord,
): Promise<LinkedCalvingRecord> {
  if (!record.id || record.cattleId || hasCalvingMotherLink(record)) return record;

  const earTag = String(record.cowId || '').trim();
  const cowName = String(record.cowName || '').trim();
  if (!earTag || !cowName) return record;

  const cattle = await getCattleList();
  const matches=cattle.filter(item=>String(item.earTag||'').trim()===earTag);
  if(matches.length>1||matches.length===1&&matches[0].name!==cowName)throw new Error('母牛台帳の耳標番号と名号を確認してください。自動紐付けはしていません。');
  let mother=matches[0];

  if (!mother) {
    mother = await createCattle({
      earTag,
      identificationNumber: '',
      name: cowName,
      birthday: '',
      sex: '雌',
      sire: '',
      dam: '',
      parity: 0,
      blvStatus: '未確認',
      stage: '繁殖牛',
      note: '分娩記録から自動作成',
    });
  }

  const linkedRecord: LinkedCalvingRecord = {
    ...record,
    cattleId: String(mother.id),
  };

  return updateCalving(record.id, linkedRecord) as Promise<LinkedCalvingRecord>;
}
