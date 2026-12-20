// A fixed, non-sensitive destination only. Never accept a URL from a query.
const KEY='farmpro.qr.contractReturn';
const TTL=15*60*1000;
export const QR_CONTRACT_PATH='/qr-contract';
export function qrCheckoutReturnPath(search:string){
  const p=new URLSearchParams(search);
  if([...p.keys()].length!==1)return null;
  if(p.get('portal')==='returned')return QR_CONTRACT_PATH+'?portal=returned';
  const v=p.get('qrCardTest')||p.get('checkout');
  return v==='returned'||v==='cancelled'?QR_CONTRACT_PATH+'?checkout='+v:null;
}
export function rememberQrContractReturn(storage:Storage,search:string,now=Date.now()){
  const destination=qrCheckoutReturnPath(search)||QR_CONTRACT_PATH;
  try{storage.setItem(KEY,JSON.stringify({destination,expires:now+TTL}));}catch{/* Login still works. */}
}
export function consumeQrContractReturn(storage:Storage,now=Date.now()):string|null{
  try{
    const raw=storage.getItem(KEY);storage.removeItem(KEY);
    if(!raw)return null;
    const item=JSON.parse(raw);
    if(!Number.isSafeInteger(item.expires)||item.expires<now||item.expires>now+TTL)return null;
    return [QR_CONTRACT_PATH,QR_CONTRACT_PATH+'?checkout=returned',QR_CONTRACT_PATH+'?checkout=cancelled',QR_CONTRACT_PATH+'?portal=returned'].includes(item.destination)?item.destination:null;
  }catch{return null;}
}
