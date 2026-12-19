import { StrictMode } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QrScanPage } from './QrScanPage';
const mocks=vi.hoisted(()=>({resolve:vi.fn(),records:vi.fn(),token:vi.fn(),user:vi.fn()}));
vi.mock('../services/qrScanApi',()=>({resolveQrScan:mocks.resolve}));
vi.mock('../storage/repository',()=>({getAllRecords:mocks.records}));
vi.mock('../services/authClient',()=>({getAuthToken:mocks.token,getStoredAuthUser:mocks.user}));
vi.mock('../components/QrCameraCapture',()=>({QrCameraCapture:()=>null}));
const token='fpqr1_'+'a'.repeat(43);
beforeEach(()=>{vi.resetAllMocks();mocks.token.mockReturnValue('auth');mocks.user.mockReturnValue({id:'owner',farmId:'test-farm'});mocks.records.mockResolvedValue([]);});
afterEach(cleanup);
function open() {return render(<StrictMode><MemoryRouter initialEntries={['/qr-management/scan?token='+token]}><Routes>
  <Route path="/qr-management/scan" element={<QrScanPage/>}/>
  <Route path="/qr-management/pens/:penId" element={<div>牛房を開きました</div>}/>
  <Route path="/cattle/:id" element={<div>個体を開きました</div>}/>
</Routes></MemoryRouter></StrictMode>);}
it('opens an external QR URL once under StrictMode after mount',async()=>{
  mocks.resolve.mockResolvedValue({kind:'pen',penId:'11111111-1111-4111-8111-111111111111'});
  open();expect(await screen.findByText('牛房を開きました')).toBeInTheDocument();
  expect(mocks.resolve).toHaveBeenCalledTimes(1);
  expect(mocks.resolve.mock.calls[0][0]).toBe(token);expect(mocks.records).not.toHaveBeenCalled();
});
it('reads the existing local ledger by stable identity without sync or save',async()=>{
  const identity={name:'試験牛',earTag:'9001',birthday:'2020-01-01',sex:'雌',identificationNumber:'1234567890'};
  mocks.resolve.mockResolvedValue({kind:'cattle',animal:{...identity,id:'qra1_'+'a'.repeat(64),syncId:'ear:9001'}});
  mocks.records.mockImplementation(async (s:string)=>s==='cattle'?[{...identity,id:77,syncId:'ear:9001'}]:[]);
  open();expect(await screen.findByText('個体を開きました')).toBeInTheDocument();
  expect(mocks.records).toHaveBeenCalledWith('cattle');
  expect(mocks.records).toHaveBeenCalledWith('calves');
});
