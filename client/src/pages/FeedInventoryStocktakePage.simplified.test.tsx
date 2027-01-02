import {cleanup,render,screen,waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach,expect,it,vi} from 'vitest';
import {MemoryRouter} from 'react-router-dom';
import {FeedInventoryStocktakePage} from './FeedInventoryStocktakePage';
import * as inventory from '../services/feedInventoryApi';
import * as costing from '../services/feedCostingSnapshot';

vi.mock('../services/useFeedQrAccess',()=>({useFeedQrAccess:()=>({available:false})}));
afterEach(()=>{cleanup();vi.restoreAllMocks();});
it('差を使用と明示し、単一牛群にまとめて入力できる。確認前には書き込まない',async()=>{
 const row={id:'fixture',feedName:'架空飼料',transactionType:'入庫',transactionDate:'2020-01-01',quantity:'100',unit:'kg',unitPrice:'100',totalPrice:'10000',bagWeightKg:'',totalWeightKg:'',supplier:'',memo:'',createdAt:'2020-01-01',updatedAt:'2020-01-01'};
 vi.spyOn(inventory,'getFeedInventoryList').mockResolvedValue([row]);
 const commit=vi.spyOn(inventory,'commitStocktake').mockResolvedValue(undefined);
 vi.spyOn(costing,'buildFeedCostingSnapshot').mockResolvedValue({targetType:'breedingCattleGroup',allocationMethod:'equal',costUnit:'kg',usedQuantity:20,averageUnitCost:100,usedCost:2000,allocations:[],calculatedAt:'2020-01-01'});
 const user=userEvent.setup();
 render(<MemoryRouter initialEntries={['/feed-inventory/stocktake?source=inventory-card&feedName=架空飼料&unit=kg']}><FeedInventoryStocktakePage/></MemoryRouter>);
 const actual=await screen.findByRole('spinbutton',{name:'月末実在庫（kg）'});
 await waitFor(()=>expect(actual).toBeEnabled());await user.type(actual,'80');
 const save=screen.getByRole('button',{name:'棚卸を確定'});
 expect(save).toBeDisabled();
 await user.click(screen.getByRole('button',{name:/差のすべてを使った/}));
 expect(save).toBeDisabled();
 await user.click(screen.getByRole('button',{name:'すべて繁殖牛群'}));
 expect(screen.getByRole('spinbutton',{name:'繁殖牛群（kg）'})).toHaveValue(20);
 expect(save).toBeEnabled();expect(commit).not.toHaveBeenCalled();
 await user.click(save);
 await waitFor(()=>expect(commit).toHaveBeenCalledTimes(1));
 expect(commit.mock.calls[0][0]).toMatchObject({feedName:'架空飼料',actual:80,rows:[{quantity:'20',transactionType:'出庫',costing:{targetType:'breedingCattleGroup'}}]});
});

it('確定前の帳簿競合は最新の在庫に戻し、実測値を保持して再確認できる',async()=>{
 const row={id:'fixture',feedName:'架空飼料',transactionType:'入庫',transactionDate:'2020-01-01',quantity:'25',unit:'kg',unitPrice:'100',totalPrice:'2500',bagWeightKg:'',totalWeightKg:'',supplier:'',memo:'',createdAt:'2020-01-01',updatedAt:'2020-01-01'};
 const read=vi.spyOn(inventory,'getFeedInventoryList').mockResolvedValue([row]);
 const commit=vi.spyOn(inventory,'commitStocktake').mockImplementationOnce(async()=>{
   read.mockResolvedValue([{...row,quantity:'24',updatedAt:'2020-01-02'}]);
   throw new inventory.StocktakeRecheckRequired('最新の帳簿を再確認してください。');
 }).mockResolvedValue(undefined);
 vi.spyOn(costing,'buildFeedCostingSnapshot').mockImplementation(async(input)=>({targetType:'breedingCattleGroup',allocationMethod:'equal',costUnit:'kg',usedQuantity:Number(input.quantity),averageUnitCost:100,usedCost:Number(input.quantity)*100,allocations:[],calculatedAt:'2020-01-01'}));
 const user=userEvent.setup();
 render(<MemoryRouter initialEntries={['/feed-inventory/stocktake?source=inventory-card&feedName=架空飼料&unit=kg']}><FeedInventoryStocktakePage/></MemoryRouter>);
 const actual=await screen.findByRole('spinbutton',{name:'月末実在庫（kg）'});
 await waitFor(()=>expect(actual).toBeEnabled());await user.type(actual,'15');
 await user.click(screen.getByRole('button',{name:/差のすべてを使った/}));
 await user.click(screen.getByRole('button',{name:'すべて繁殖牛群'}));
 await user.click(screen.getByRole('button',{name:'棚卸を確定'}));
 await screen.findByText('最新の帳簿を再確認してください。');
 expect(actual).toBeEnabled();expect(actual).toHaveValue(15);
 expect(screen.queryByRole('button',{name:'同じ棚卸の確定を再試行'})).toBeNull();
 expect(screen.getByRole('button',{name:'棚卸を確定'})).toBeDisabled();
 await user.click(screen.getByRole('button',{name:/差のすべてを使った/}));
 await user.click(screen.getByRole('button',{name:'すべて繁殖牛群'}));
 await user.click(screen.getByRole('button',{name:'棚卸を確定'}));
 await waitFor(()=>expect(commit).toHaveBeenCalledTimes(2));
 expect(commit.mock.calls[1][0]).toMatchObject({actual:15,rows:[{quantity:'9'}]});
 expect(commit.mock.calls[1][0].operationId).not.toBe(commit.mock.calls[0][0].operationId);
});

it('個体別2頭と牛群を同じ棚卸で一括確定し、個体指定した牛を群配賦から除外する',async()=>{
 const individualService=await import('../services/feedStocktakeIndividuals');
 const targets=await import('../services/feedAllocationTargets');
 const a={key:'calf:1',groupLabel:'子牛',animalType:'calf' as const,animalId:'1',earTag:'0000000001',animalName:'架空A',weight:1};
 const b={key:'cattle:1',groupLabel:'繁殖牛',animalType:'cattle' as const,animalId:'1',earTag:'0000000002',animalName:'架空B',weight:1};
 const c={animalType:'calf' as const,animalId:'2',earTag:'0000000003',animalName:'架空C',weight:1};
 vi.spyOn(individualService,'getStocktakeIndividuals').mockResolvedValue([a,b]);
 vi.spyOn(targets,'getFeedAllocationTargets').mockResolvedValue([a,c]);
 const row={id:'fixture',feedName:'架空飼料',transactionType:'入庫',transactionDate:'2020-01-01',quantity:'25',unit:'kg',unitPrice:'100',totalPrice:'2500',bagWeightKg:'',totalWeightKg:'',supplier:'',memo:'',createdAt:'2020-01-01',updatedAt:'2020-01-01'};
 vi.spyOn(inventory,'getFeedInventoryList').mockResolvedValue([row]);
 const commit=vi.spyOn(inventory,'commitStocktake').mockResolvedValue(undefined);
 const user=userEvent.setup();
 render(<MemoryRouter initialEntries={['/feed-inventory/stocktake?source=inventory-card&feedName=架空飼料&unit=kg']}><FeedInventoryStocktakePage/></MemoryRouter>);
 const actual=await screen.findByRole('spinbutton',{name:'月末実在庫（kg）'});
 await waitFor(()=>expect(actual).toBeEnabled());await user.type(actual,'15');
 await user.click(screen.getByRole('button',{name:/差のすべてを使った/}));
 await user.type(screen.getByRole('spinbutton',{name:'子牛群（kg）'}),'4');
 await user.click(screen.getByRole('button',{name:'個体別で使用量を記録する'}));
 const select=await screen.findByRole('combobox',{name:'使用した個体'});
 await waitFor(()=>expect(select).not.toHaveAttribute('aria-disabled','true'));
 for(const [label,quantity] of [['子牛｜0000000001 架空A','2'],['繁殖牛｜0000000002 架空B','4']]){
   await user.click(select);
   await user.click(await screen.findByRole('option',{name:label}));
   await user.click(screen.getByRole('button',{name:'選んだ個体を追加'}));
   await user.type(screen.getByRole('spinbutton',{name:label.split('｜')[1]+'（kg）'}),quantity);
 }
 const save=screen.getByRole('button',{name:'棚卸を確定'});
 expect(save).toBeEnabled();expect(commit).not.toHaveBeenCalled();
 await user.click(save);
 await waitFor(()=>expect(commit).toHaveBeenCalledTimes(1));
 expect(commit.mock.calls[0][0]).toMatchObject({actual:15,rows:[
 {quantity:'4',costing:{targetType:'calfGroup',allocations:[{animalId:'2',allocatedQuantity:4,allocatedCost:400}]}},
 {quantity:'6',costing:{targetType:'individual',allocations:[{animalType:'calf',animalId:'1',allocatedQuantity:2,allocatedCost:200},{animalType:'cattle',animalId:'1',allocatedQuantity:4,allocatedCost:400}]}}
 ]});
});
