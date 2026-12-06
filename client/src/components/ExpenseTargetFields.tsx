import { useEffect, useMemo, useState } from 'react';
import { Alert, Grid, MenuItem, TextField } from '@mui/material';
import { getCattleList } from '../services/api';
import { getCalfList } from '../services/calfApi';
import type { ExpenseInput, ExpenseAnimalType } from '../services/expensesApi';

type AnimalChoice = { key: string; type: ExpenseAnimalType; id: string; earTag: string; name: string };

function isIndividual(form: ExpenseInput): boolean {
  return Boolean(form.animalType && (String(form.animalId || '').trim() || String(form.animalEarTag || '').trim()));
}

function selectedAnimalKey(form: ExpenseInput): string {
  return form.animalType && form.animalId ? `${form.animalType}:${form.animalId}` : '';
}

export function ExpenseTargetFields({ form, onChange }: {
  form: ExpenseInput;
  onChange: (next: ExpenseInput) => void;
}) {
  const linked = Boolean(form.sourceType && form.sourceType !== 'manual');
  const individual = isIndividual(form);
  const [choices, setChoices] = useState<AnimalChoice[]>([]);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    if (!individual && form.animalType !== 'cattle' && form.animalType !== 'calf') return;
    let active = true;
    Promise.all([getCattleList(), getCalfList()])
      .then(([cattle, calves]) => {
        if (!active) return;
        setChoices([
          ...cattle.map((animal) => ({
            key: `cattle:${animal.id}`, type: 'cattle' as const,
            id: String(animal.id), earTag: animal.earTag || '', name: animal.name || '',
          })),
          ...calves.map((animal) => ({
            key: `calf:${animal.id}`, type: 'calf' as const,
            id: String(animal.id), earTag: animal.calfNumber || '', name: animal.name || '',
          })),
        ]);
        setLoadError('');
      })
      .catch(() => { if (active) setLoadError('牛台帳・子牛台帳を読み込めませんでした。既存の対象は変更しません。'); });
    return () => { active = false; };
  }, [individual, form.animalType]);

  const options = useMemo(() => {
    const selected = selectedAnimalKey(form);
    if (!selected || choices.some((item) => item.key === selected)) return choices;
    return [{
      key: selected,
      type: form.animalType!,
      id: String(form.animalId),
      earTag: form.animalEarTag || '',
      name: form.animalName || '',
    }, ...choices];
  }, [choices, form.animalType, form.animalId, form.animalEarTag, form.animalName]);

  function changeScope(scope: string) {
    if (scope === '農場全体') {
      onChange({ ...form, target: '', animalType: undefined, animalId: undefined,
        animalEarTag: undefined, animalName: undefined });
    } else {
      onChange({ ...form, target: '', animalType: 'cattle', animalId: undefined,
        animalEarTag: undefined, animalName: undefined });
    }
  }

  function changeAnimal(key: string) {
    const selected = options.find((animal) => animal.key === key);
    if (!selected) return;
    onChange({ ...form, target: [selected.earTag, selected.name].filter(Boolean).join(' '),
      animalType: selected.type, animalId: selected.id,
      animalEarTag: selected.earTag, animalName: selected.name });
  }

  // Auto-generated records must retain their source-linked animal identity.
  return (
    <>
      <Grid item xs={12} md={4}>
        <TextField select label="対象区分" value={individual || form.animalType ? '個体' : '農場全体'}
          onChange={(event) => changeScope(event.target.value)}
          disabled={linked} fullWidth>
          <MenuItem value="農場全体">農場全体</MenuItem>
          <MenuItem value="個体">個体</MenuItem>
        </TextField>
      </Grid>
      {(individual || form.animalType) && <Grid item xs={12} md={8}>
        {linked
          ? <TextField label="対象牛" value={form.target || [form.animalEarTag, form.animalName].filter(Boolean).join(' ')}
              fullWidth disabled />
          : <TextField select label="対象牛" value={selectedAnimalKey(form)}
              onChange={(event) => changeAnimal(event.target.value)} required fullWidth
              helperText="牛台帳・子牛台帳の登録済み個体から選択してください">
              <MenuItem value="" disabled>対象の牛を選択</MenuItem>
              {options.map((animal) => <MenuItem key={animal.key} value={animal.key}>
                {animal.type === 'cattle' ? '牛台帳' : '子牛台帳'}：{animal.earTag || animal.id} {animal.name}
              </MenuItem>)}
            </TextField>}
      </Grid>}
      {linked && <Grid item xs={12}>
        <Alert severity="info">繁殖・治療などの記録と連動する経費は、対象牛を元の記録で管理します。</Alert>
      </Grid>}
      {loadError && <Grid item xs={12}><Alert severity="warning">{loadError}</Alert></Grid>}
    </>
  );
}
