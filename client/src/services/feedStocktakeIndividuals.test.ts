import { expect,it } from 'vitest';
import { selectStocktakeIndividuals } from './feedStocktakeIndividuals';
const options=[{key:'calf:1',groupLabel:'子牛',animalType:'calf' as const,animalId:'1',earTag:'0000000001',animalName:'架空A',weight:1},{key:'cattle:1',groupLabel:'繁殖牛',animalType:'cattle' as const,animalId:'1',earTag:'0000000002',animalName:'架空B',weight:1}];
it('selects different animal types even if the local ID is identical',()=>expect(selectStocktakeIndividuals(options,{'calf:1':'2.5','cattle:1':'3.5'}).map(a=>a.quantity)).toEqual([2.5,3.5]));
it('rejects missing or ambiguous targets and invalid quantities',()=>{
  for(const value of ['', '0','-1','NaN','0.0001'])expect(()=>selectStocktakeIndividuals(options,{'calf:1':value})).toThrow();
  expect(()=>selectStocktakeIndividuals(options,{'calf:2':'1'})).toThrow();
  expect(()=>selectStocktakeIndividuals([options[0],{...options[1],earTag:'1'}],{'calf:1':'1','cattle:1':'1'})).toThrow();
});
