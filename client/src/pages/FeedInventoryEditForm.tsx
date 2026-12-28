import { FormEvent, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Alert,
  Button,
  Card,
  CardContent,
  Grid,
  MenuItem,
  Stack,
  TextField,
  Typography
} from '@mui/material';
import {
  emptyFeedInventoryInput,
  FeedInventoryInput,
  type FeedInventorySourceType,
  feedInventoryTransactionTypeOptions,
  feedInventoryUnitOptions,
  getFeedInventory,
  recordToInput,
  updateFeedInventory
} from '../services/feedInventoryApi';
import { getFarmSettings } from '../services/settingsApi';
import type { FarmTaxRate } from '../types/settings';
import { FeedSearchField } from '../components/FeedSearchField';
import { PartnerSearchField } from '../components/PartnerSearchField';

const taxRateOptions: Array<{ value: FarmTaxRate; label: string }> = [
  { value: '10', label: '10%' },
  { value: '8', label: '8%' },
  { value: '0', label: '非課税' },
];

function numberValue(valueText: string) {
  const n = Number(valueText);
  return Number.isNaN(n) ? 0 : n;
}

function quantityField(unit: string) {
  if (unit === 'kg') return '重量（kg）';
  if (unit === '袋') return '袋数';
  if (unit === 'ロール') return 'ロール数';
  if (unit === '束') return '束数';
  if (unit === '個') return '個数';
  return '数量';
}

function calculateTaxBreakdown(totalPriceText: string, taxRate?: FarmTaxRate) {
  const totalPrice = Number(totalPriceText);
  if (!totalPriceText.trim() || !Number.isFinite(totalPrice) || totalPrice < 0) {
    return { taxExcludedPrice: '', taxAmount: '' };
  }

  if (taxRate === '0') {
    const rounded = String(Math.round(totalPrice));
    return { taxExcludedPrice: rounded, taxAmount: '0' };
  }

  const rate = taxRate === '8' ? 0.08 : 0.10;
  const taxExcludedPrice = Math.round(totalPrice / (1 + rate));
  const taxAmount = Math.round(totalPrice - taxExcludedPrice);
  return {
    taxExcludedPrice: String(taxExcludedPrice),
    taxAmount: String(taxAmount),
  };
}

export function FeedInventoryEditForm() {
  const navigate = useNavigate();
  const { id } = useParams();
  const [form, setForm] = useState<FeedInventoryInput>(emptyFeedInventoryInput);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [totalPriceEdited, setTotalPriceEdited] = useState(false);
  const [showUnitPrice, setShowUnitPrice] = useState(false);
  const [originalReceipt, setOriginalReceipt] = useState<FeedInventoryInput|null>(null);

  function updateField<K extends keyof FeedInventoryInput>(key: K, value: FeedInventoryInput[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  const calculatedTotalPrice = useMemo(() => {
    const quantity = numberValue(form.quantity);
    const unitPrice = numberValue(form.unitPrice);
    if (quantity <= 0 || unitPrice <= 0) return '';
    return String(Math.round(quantity * unitPrice));
  }, [form.quantity, form.unitPrice]);

  const effectiveTotalPrice = totalPriceEdited ? form.totalPrice : calculatedTotalPrice || form.totalPrice;
  const isHomegrownInbound = form.transactionType === '入庫' && form.sourceType === 'homegrown';

  const calculatedTax = useMemo(() => {
    if (isHomegrownInbound) {
      const productionCost = Number(effectiveTotalPrice);
      return {
        taxExcludedPrice: effectiveTotalPrice.trim() && Number.isFinite(productionCost) && productionCost >= 0 ? String(Math.round(productionCost)) : '',
        taxAmount: effectiveTotalPrice.trim() && Number.isFinite(productionCost) && productionCost >= 0 ? '0' : '',
      };
    }
    if (form.transactionType !== '入庫') {
      return { taxExcludedPrice: '', taxAmount: '' };
    }
    if(originalReceipt?.transactionType==='入庫' && originalReceipt.sourceType===form.sourceType &&
      originalReceipt.totalPrice===effectiveTotalPrice && originalReceipt.taxRate===form.taxRate &&
      originalReceipt.taxExcludedPrice?.trim() && originalReceipt.taxAmount?.trim())
      return {taxExcludedPrice:originalReceipt.taxExcludedPrice,taxAmount:originalReceipt.taxAmount};
    return calculateTaxBreakdown(effectiveTotalPrice, form.taxRate || '10');
  }, [form.transactionType, form.taxRate, form.sourceType, effectiveTotalPrice, isHomegrownInbound,originalReceipt]);

  const calculatedTotalWeightKg = useMemo(() => {
    if (form.unit !== '袋') return '';
    const bags = numberValue(form.quantity);
    const weightPerBag = numberValue(form.bagWeightKg);
    if (bags <= 0 || weightPerBag <= 0) return '';
    return String(bags * weightPerBag);
  }, [form.unit, form.quantity, form.bagWeightKg]);

  useEffect(() => {
    async function load() {
      if (!id) {
        setError('飼料在庫IDがありません。');
        setLoading(false);
        return;
      }

      try {
        const [record, settings] = await Promise.all([
          getFeedInventory(id),
          getFarmSettings().catch(() => null),
        ]);
        const input = recordToInput(record);
        if (input.transactionType === '入庫' && !input.taxRate) {
          input.taxRate = settings?.defaultTaxRate || '10';
        }
        if (input.transactionType === '入庫' && (!input.taxExcludedPrice || !input.taxAmount)) {
          const breakdown = calculateTaxBreakdown(input.totalPrice, input.taxRate || '10');
          input.taxExcludedPrice = breakdown.taxExcludedPrice;
          input.taxAmount = breakdown.taxAmount;
        }
        setForm(input);
        setOriginalReceipt(input);
        // A recorded invoice total is authoritative if it differs from quantity × unit price.
        const fromUnit=Number(input.quantity)>0&&Number(input.unitPrice)>0?String(Math.round(Number(input.quantity)*Number(input.unitPrice))):'';
        setTotalPriceEdited(input.transactionType==='入庫' && input.totalPrice.trim()!=='' && input.totalPrice!==fromUnit);
        setError('');
      } catch (err) {
        setError(err instanceof Error ? err.message : '飼料在庫記録を取得できませんでした。');
      } finally {
        setLoading(false);
      }
    }

    load();
  }, [id]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');

    if (!id) {
      setError('飼料在庫IDがありません。');
      return;
    }
    if (!form.transactionDate) {
      setError('入出庫日を入力してください。');
      return;
    }
    if (!form.feedName.trim()) {
      setError('飼料名を入力してください。例：配合飼料');
      return;
    }
    if (!form.quantity.trim()) {
      setError('数量を入力してください。');
      return;
    }
    if (Number.isNaN(Number(form.quantity))) {
      setError('数量は数字で入力してください。例：500');
      return;
    }
    if (form.unit === '袋' && (!form.bagWeightKg || Number(form.bagWeightKg) <= 0)) {
      setError('1袋の重量をkgで入力してください。例：20');
      return;
    }
    if (form.unitPrice.trim() && (!Number.isFinite(Number(form.unitPrice)) || (form.transactionType==='入庫'&&Number(form.unitPrice)<0))) {
      setError('単価は数字で入力してください。例：80');
      return;
    }
    if (effectiveTotalPrice.trim() && (!Number.isFinite(Number(effectiveTotalPrice)) || (form.transactionType==='入庫'&&Number(effectiveTotalPrice)<0))) {
      setError('金額は数字で入力してください。例：40000');
      return;
    }

    const submitData: FeedInventoryInput = {
      ...form,
      sourceType: form.transactionType === '入庫' ? (form.sourceType || 'purchased') : undefined,
      supplier: isHomegrownInbound ? '' : form.supplier,
      taxRate: form.transactionType === '入庫'
        ? (isHomegrownInbound ? '0' : (form.taxRate || '10'))
        : undefined,
      taxExcludedPrice: form.transactionType === '入庫' ? calculatedTax.taxExcludedPrice : '',
      taxAmount: form.transactionType === '入庫' ? calculatedTax.taxAmount : '',
      totalWeightKg: form.unit === '袋' ? calculatedTotalWeightKg : '',
      unitPrice: form.transactionType==='入庫' && totalPriceEdited && (!effectiveTotalPrice.trim() || Number(effectiveTotalPrice)===0) && originalReceipt?.totalPrice!==effectiveTotalPrice ? '' : form.unitPrice,
      totalPrice: effectiveTotalPrice,
    };

    setSaving(true);
    try {
      await updateFeedInventory(id, submitData);
      navigate('/feed-inventory');
    } catch (err) {
      setError(err instanceof Error ? err.message : '飼料在庫記録を更新できませんでした。');
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return <Typography>読み込み中...</Typography>;
  }

  return (
    <Stack spacing={2}>
      <Typography variant="h5" fontWeight={800}>
        飼料在庫 編集
      </Typography>

      <Alert severity="info">
        登録済みの飼料在庫記録を修正できます。購入飼料と自家製飼料を分けて管理できます。
      </Alert>

      {error && <Alert severity="error">{error}</Alert>}

      <Card>
        <CardContent>
          <form onSubmit={handleSubmit}>
            <Stack spacing={2}>
              <Grid container spacing={2}>
                <Grid item xs={12} md={4}>
                  <TextField
                    label="入出庫日"
                    type="date"
                    value={form.transactionDate}
                    onChange={(e) => updateField('transactionDate', e.target.value)}
                    fullWidth
                    InputLabelProps={{ shrink: true }}
                    required
                  />
                </Grid>

                <Grid item xs={12} md={4}>
                  <TextField
                    select
                    label="区分"
                    value={form.transactionType}
                    onChange={(e) => updateField('transactionType', e.target.value)}
                    fullWidth
                  >
                    {feedInventoryTransactionTypeOptions.map((item) => (
                      <MenuItem key={item} value={item}>{item}</MenuItem>
                    ))}
                  </TextField>
                </Grid>

                <Grid item xs={12} md={4}>
                  <TextField
                    select
                    label="単位"
                    value={form.unit}
                    onChange={(e) => updateField('unit', e.target.value)}
                    fullWidth
                  >
                    {feedInventoryUnitOptions.map((item) => (
                      <MenuItem key={item} value={item}>{item}</MenuItem>
                    ))}
                  </TextField>
                </Grid>

                <Grid item xs={12} md={6}>
                  <FeedSearchField
                    value={form.feedName}
                    onChange={(name) => updateField('feedName', name)}
                    enableBarcode
                    required
                  />
                </Grid>

                {form.transactionType === '入庫' && (
                  <Grid item xs={12} md={6}>
                    <TextField
                      select
                      label="入庫元"
                      value={form.sourceType || 'purchased'}
                      onChange={(e) => updateField('sourceType', e.target.value as FeedInventorySourceType)}
                      fullWidth
                    >
                      <MenuItem value="purchased">購入</MenuItem>
                      <MenuItem value="homegrown">自家製</MenuItem>
                    </TextField>
                  </Grid>
                )}

                {(!isHomegrownInbound || form.transactionType !== '入庫') && (
                  <Grid item xs={12} md={6}>
                    <PartnerSearchField
                      label="仕入先"
                      value={form.supplier}
                      onChange={(name) => updateField('supplier', name)}
                    />
                  </Grid>
                )}

                <Grid item xs={12} md={4}>
                  <TextField
                    label={quantityField(form.unit)}
                    value={form.quantity}
                    onChange={(e) => updateField('quantity', e.target.value)}
                    fullWidth
                    required
                  />
                </Grid>

                {form.unit === '袋' && (
                  <>
                    <Grid item xs={12} md={4}>
                      <TextField
                        label="1袋の重量（kg）"
                        value={form.bagWeightKg}
                        onChange={(e) => updateField('bagWeightKg', e.target.value)}
                        fullWidth
                        required
                      />
                    </Grid>
                    <Grid item xs={12} md={4}>
                      <TextField
                        label="合計重量（kg）"
                        value={calculatedTotalWeightKg}
                        helperText="袋数 × 1袋の重量"
                        fullWidth
                        InputProps={{ readOnly: true }}
                      />
                    </Grid>
                  </>
                )}

                <Grid item xs={12} md={form.unit === '袋' ? 6 : 4}>
                  <TextField
                    label={isHomegrownInbound ? '生産費合計' : form.transactionType === '入庫' ? '金額（税込）' : '金額'}
                    value={effectiveTotalPrice}
                    onChange={(e) => {
                      setTotalPriceEdited(true);
                      updateField('totalPrice', e.target.value);
                    }}
                    fullWidth
                    helperText={form.transactionType==='入庫'?'購入した際の合計金額を確認してください。':''}
                  />
                  {form.transactionType==='入庫' && <Button type="button" size="small" aria-expanded={showUnitPrice}
                    onClick={()=>setShowUnitPrice(v=>!v)}>{showUnitPrice?'単価入力を閉じる':'単価から計算する（任意）'}</Button>}
                </Grid>
                {(showUnitPrice || form.transactionType!=='入庫') && <Grid item xs={12} md={form.unit === '袋' ? 6 : 4}>
                  <TextField
                    label={isHomegrownInbound
                      ? (form.unit === 'ロール' ? '1ロール当たりの生産費' : '1単位当たりの生産費')
                      : form.transactionType === '入庫' ? '単価（税込）' : '単価'}
                    value={form.unitPrice}
                    onChange={(e) => {
                      if(form.transactionType==='入庫'){
                        setTotalPriceEdited(false);
                        updateField('totalPrice','');
                      }
                      updateField('unitPrice', e.target.value);
                    }}
                    fullWidth
                  />
                </Grid>}

                {form.transactionType === '入庫' && !isHomegrownInbound && (
                  <>
                    <Grid item xs={12} md={4}>
                      <TextField
                        select
                        label="消費税率"
                        value={form.taxRate || '10'}
                        onChange={(e) => updateField('taxRate', e.target.value as FarmTaxRate)}
                        fullWidth
                        helperText="未設定の既存記録は農場設定の基本税率を表示します"
                      >
                        {taxRateOptions.map((item) => (
                          <MenuItem key={item.value} value={item.value}>{item.label}</MenuItem>
                        ))}
                      </TextField>
                    </Grid>
                    <Grid item xs={12} md={8}>
                      <details>
                        <summary style={{cursor:'pointer'}}>税の内訳{calculatedTax.taxExcludedPrice ? '：税抜 '+Number(calculatedTax.taxExcludedPrice).toLocaleString('ja-JP')+'円' : ''}</summary>
                        <Grid container spacing={1} sx={{mt:0.5}}>
                    <Grid item xs={12} md={6}>
                      <TextField
                        label="税抜金額"
                        value={calculatedTax.taxExcludedPrice}
                        fullWidth
                        InputProps={{ readOnly: true }}
                        
                      />
                    </Grid>
                    <Grid item xs={12} md={6}>
                      <TextField
                        label="消費税額"
                        value={calculatedTax.taxAmount}
                        fullWidth
                        InputProps={{ readOnly: true }}
                      />
                    </Grid>
                        </Grid>
                      </details>
                    </Grid>
                  </>
                )}

                {isHomegrownInbound && (
                  <Grid item xs={12}>
                    <Alert severity="info">
                      自家製飼料は消費税を計算せず、入力した生産費をそのまま在庫金額の計算に使います。
                    </Alert>
                  </Grid>
                )}

                <Grid item xs={12}>
                  <TextField
                    label="メモ"
                    value={form.memo}
                    onChange={(e) => updateField('memo', e.target.value)}
                    fullWidth
                    multiline
                    minRows={3}
                  />
                </Grid>
              </Grid>

              <Stack direction="row" spacing={1}>
                <Button type="submit" variant="contained" disabled={saving}>
                  {saving ? '更新中...' : '更新'}
                </Button>
                <Button variant="outlined" onClick={() => navigate('/feed-inventory')} disabled={saving}>
                  一覧へ戻る
                </Button>
              </Stack>
            </Stack>
          </form>
        </CardContent>
      </Card>
    </Stack>
  );
}
