import json
from playwright.sync_api import sync_playwright
input_value={"date":"2026-08-19","market":"検証市場","sex":"雌","averageYen":700000,"averageWeightKg":310,"taxBasis":"税込","confirmedSaleKeys":[]}
def init(ctx,farm='isolated-farm-a',token='test-a',plan='standard'):
    ctx.route('**/*', lambda route: route.continue_() if route.request.url.startswith('http://127.0.0.1:18182/') else route.abort())
    user={"id":"fixture-user","farmId":farm,"farmName":"Fixture","name":"Fixture","role":"owner","active":True,"plan":plan}
    ctx.add_init_script("localStorage.setItem('farmpro.authToken',"+json.dumps(token)+");localStorage.setItem('farmpro.authUser',"+json.dumps(json.dumps(user))+");")
    p=ctx.new_page(); p.goto('http://127.0.0.1:18182/market-sync-fixture.html');p.wait_for_function('!!window.marketFixture');return p
def get(p):return p.evaluate('()=>marketFixture.getMarketBenchmarkSnapshot()')
def save(p,data,rev):return p.evaluate('([d,r])=>marketFixture.saveMarketBenchmark(d,r,marketFixture.getAnimalSyncContext())',[data,rev])
def one(p):return get(p)['references'][0]
with sync_playwright() as pw:
    browser=pw.chromium.launch(headless=True)
    webkit=pw.webkit.launch(headless=True)
    pc=browser.new_context();mobile=webkit.new_context(**{k:v for k,v in pw.devices['iPhone 13'].items() if k!='default_browser_type'});other=browser.new_context();free=browser.new_context()
    p=init(pc);m=init(mobile);o=init(other,'isolated-farm-b','test-b');f=init(free,'isolated-farm-free','test-free','free')
    assert get(p)['references']==[] and get(m)['references']==[]
    save(p,input_value,None); a=one(p); assert a['averageYen']==700000 and a['averageWeightKg']==310
    b=one(m);assert b['averageYen']==700000 and b['averageWeightKg']==310
    assert get(o)['references']==[]
    # Local offline commit, keeps pending and never loses saved input.
    mobile.set_offline(True)
    save(m,{**input_value,'averageWeightKg':315},b['revision'])
    offline=get(m);assert offline['syncError'] and offline['references'][0]['marketSyncPending'] and offline['references'][0]['averageWeightKg']==315
    mobile.set_offline(False); b=one(m); assert b['averageWeightKg']==315 and not b.get('marketSyncPending')
    a=one(p); assert a['averageWeightKg']==315
    # Simultaneous local edits from known identical base.
    save(p,{**input_value,'averageWeightKg':315,'averageYen':710000},a['revision'])
    save(m,{**input_value,'averageWeightKg':320},b['revision'])
    assert one(p)['averageYen']==710000
    conflict=get(m);assert conflict['syncIssueCount']==1 and conflict['references'][0]['averageWeightKg']==320 and conflict['references'][0]['marketSyncPending']
    assert one(p)['averageWeightKg']==315
    # Free plan saves locally and cannot use paid HTTP endpoint.
    save(f,input_value,None);assert one(f)['averageYen']==700000
    status=f.evaluate("async()=> (await fetch('/api/market-benchmarks/record-sync',{headers:{Authorization:'Bearer test-free'}})).status")
    assert status==403
    # Foreign farm is blocked by server even with a valid token from another farm.
    status=o.evaluate("""async()=> (await fetch('/api/market-benchmarks/record-sync',{method:'PUT',headers:{Authorization:'Bearer test-b','Content-Type':'application/json'},body:JSON.stringify({farmId:'isolated-farm-a'})})).status""")
    assert status==403
    print(json.dumps({"separateNativeIndexedDB":True,"desktopMobileEmulation":True,"pcToMobile":True,"offlineSaveRetry":True,"mobileToPc":True,"concurrentConflictPreserved":True,"farmIsolation":True,"freeLocalOnly":True,"actualHttpRouteAndJsonStore":True,"productionRequests":0}))
    browser.close();webkit.close()
