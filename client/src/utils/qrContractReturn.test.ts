// @vitest-environment jsdom
import { beforeEach,describe,it,expect } from 'vitest';
import { qrCheckoutReturnPath, rememberQrContractReturn, consumeQrContractReturn } from './qrContractReturn';
describe('QR checkout return',()=>{
 beforeEach(()=>sessionStorage.clear());
 it('maps legacy and new success/cancel destinations to a fixed route',()=>{
  expect(qrCheckoutReturnPath('?portal=returned')).toBe('/qr-contract?portal=returned');
  expect(qrCheckoutReturnPath('?portal=returned&next=https://evil.example')).toBeNull();
  expect(qrCheckoutReturnPath('?qrCardTest=returned')).toBe('/qr-contract?checkout=returned');
  expect(qrCheckoutReturnPath('?checkout=cancelled')).toBe('/qr-contract?checkout=cancelled');
  expect(qrCheckoutReturnPath('?qrCardTest=returned&next=https://evil.example')).toBeNull();
  expect(qrCheckoutReturnPath('?checkout=returned&checkout=cancelled')).toBeNull();
  expect(qrCheckoutReturnPath('?checkout=https://evil.example')).toBeNull();
 });
 it('survives sign-in once, never supplies access or external redirects',()=>{
  rememberQrContractReturn(sessionStorage,'?checkout=returned',1000);
  expect(consumeQrContractReturn(sessionStorage,1001)).toBe('/qr-contract?checkout=returned');
  expect(consumeQrContractReturn(sessionStorage,1002)).toBeNull();
  rememberQrContractReturn(sessionStorage,'?portal=returned',1000);
  expect(consumeQrContractReturn(sessionStorage,1001)).toBe('/qr-contract?portal=returned');
  rememberQrContractReturn(sessionStorage,'?checkout=cancelled',1000);
  expect(consumeQrContractReturn(sessionStorage,1000+15*60*1000+1)).toBeNull();
  sessionStorage.setItem('farmpro.qr.contractReturn',JSON.stringify({destination:'https://evil.example',expires:2000}));
  expect(consumeQrContractReturn(sessionStorage,1001)).toBeNull();
 });
});
