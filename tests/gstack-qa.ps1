param(
  [Parameter(Mandatory)][string]$Browse,
  [Parameter(Mandatory)][string]$Fixtures,
  [string]$Base = 'http://127.0.0.1:43963',
  [string]$Evidence = '.smm-test'
)

$ErrorActionPreference = 'Stop'
$env:BROWSE_SESSION = 'smm-qa'

function Browser([string[]]$Command) {
  $output = & $Browse @Command
  if ($LASTEXITCODE -ne 0) { throw "$($Command -join ' '): $($output -join ' ')" }
  return $output
}

function Assert-Browser([string]$Expression, [string]$Label) {
  $result = Browser @('js', "Boolean($Expression)")
  if (!($result -match '^true$')) { throw "$Label failed: $result" }
  Write-Output "PASS $Label"
}

function Nav([string]$Label) {
  Browser @('click', "a.nav-item[title='$Label']") | Out-Null
}

function Add-Account([string]$Platform, [string]$Identity) {
  Browser @('click', '[data-action="new-account"]') | Out-Null
  Browser @('select', '#dialog select[name="platform"]', $Platform) | Out-Null
  Browser @('fill', '#dialog input[name="identity"]', $Identity) | Out-Null
  Browser @('click', '#dialog button[type="submit"]') | Out-Null
  Browser @('wait', '.workspace-card .account-line >> nth=0') | Out-Null
  Browser @('js', "new Promise(r=>{const i=setInterval(()=>{if(!document.querySelector('dialog').open){clearInterval(i);r(true)}},30);setTimeout(()=>{clearInterval(i);r(false)},2000)})") | Out-Null
}

$files = @(Get-ChildItem -LiteralPath $Fixtures -Filter 'Fixture-*.mp4' | Sort-Object Name | ForEach-Object FullName)
if ($files.Length -ne 10) { throw 'Provide ten separate local MP4 fixtures.' }
$tomorrow = [DateTime]::UtcNow.AddHours(3).Date.AddDays(1).ToString('yyyy-MM-dd')
New-Item -ItemType Directory -Path $Evidence -Force | Out-Null
$evidenceRoot = (Resolve-Path -LiteralPath $Evidence).Path

Browser @('goto', $Base) | Out-Null
$second = "$(Browser @('js', "fetch('/api/mutate',{method:'POST',headers:{'Content-Type':'application/json','X-SMM':'1'},body:JSON.stringify({action:'workspace.save',payload:{name:'Second workspace'}})}).then(r=>r.json()).then(r=>r.result.id)"))".Trim()
Browser @('reload') | Out-Null
# The test browser may still hold messages from a server that has since stopped.
Browser @('console', '--clear') | Out-Null
Browser @('console', '--clear') | Out-Null
Browser @('viewport', '1440x920') | Out-Null
Browser @('wait', 'a.nav-item >> nth=0') | Out-Null
Assert-Browser "document.querySelectorAll('a.nav-item').length===9" 'nine primary navigation views'
Nav 'Workspaces'
Add-Account 'TikTok' '@smm_qa_tiktok'
Add-Account 'YouTube' 'smm_qa_youtube'
Assert-Browser "[...document.querySelectorAll('.account-panel .account-line')].length===2" 'two accounts created through UI'
foreach ($index in 0, 1) {
  Browser @('click', "[data-action='open-sign-in'] >> nth=$index") | Out-Null
  Browser @('wait', '#live[data-ready]') | Out-Null
  Browser @('click', "#live button[value='done']") | Out-Null
  Browser @('js', "new Promise(r=>{const i=setInterval(()=>{if([...document.querySelectorAll('.account-panel .pill')].filter(p=>p.textContent==='Signed in').length===$($index + 1)){clearInterval(i);r(true)}},50);setTimeout(()=>{clearInterval(i);r(false)},8000)})") | Out-Null
}
Assert-Browser "[...document.querySelectorAll('.account-panel .pill')].filter(p=>p.textContent==='Signed in').length===2" 'finishing in the browser updates both accounts without asking'
Browser @('click', '.account-picker summary') | Out-Null
Assert-Browser "document.querySelector('.account-popover').textContent.includes('@smm_qa_youtube')" 'compact account menu shows exact account names'

Browser @('js', "(async()=>{const data=await fetch('/api/state?workspace=my-workspace').then(r=>r.json());for(const account of data.accounts){const settings=account.platform==='YouTube'?{madeForKids:'No',category:'Howto & Style'}:{};const r=await fetch('/api/mutate',{method:'POST',headers:{'Content-Type':'application/json','X-SMM':'1'},body:JSON.stringify({action:'account.profile',payload:{accountId:account.id,country:'Saudi Arabia',language:'Arabic',settings}})});if(!r.ok)throw Error('Posting profile failed '+r.status)}return true})()") | Out-Null
Browser @('reload') | Out-Null
Browser @('wait', '.account-panel .pill-good >> nth=0') | Out-Null
Assert-Browser "[...document.querySelectorAll('.account-panel .pill')].filter(pill=>pill.textContent==='Profile saved').length===2" 'saved posting profiles show on both accounts'

Nav 'Settings & backup'
Browser @('select', '#settingsForm select[name="aiContent"]', 'No') | Out-Null
Browser @('select', '#settingsForm select[name="promotion"]', 'No') | Out-Null
Browser @('fill', '#settingsForm input[name="time-TikTok"]', '19:30') | Out-Null
Browser @('fill', '#settingsForm input[name="time-YouTube"]', '18:00') | Out-Null
Browser @('click', '#settingsForm button[type="submit"]') | Out-Null
Browser @('wait', '#announcement') | Out-Null
Assert-Browser "document.querySelector('[name=time-TikTok]').value==='19:30' && document.querySelector('[name=time-YouTube]').value==='18:00'" 'separate platform time fields'
Browser @('fill', '#settingsForm input[name="time-X"]', '12:30') | Out-Null
Browser @('click', '#settingsForm button[type="submit"]') | Out-Null
Browser @('js', "new Promise(r=>setTimeout(r,250))") | Out-Null
Browser @('js', "(document.querySelector('[name=time-X]').value='', true)") | Out-Null
Browser @('click', '#settingsForm button[type="submit"]') | Out-Null
Browser @('js', "new Promise(r=>setTimeout(r,250))") | Out-Null
Assert-Browser "document.querySelector('[name=time-X]').value===''" 'a cleared platform time stays cleared after saving'

Nav 'Media library'
Browser (@('upload', '#mediaImport') + $files) | Out-Null
Browser @('wait', '.media-item >> nth=0') | Out-Null
Assert-Browser "document.querySelectorAll('.media-item').length===10" 'ten real playable videos imported'
Browser @('click', '[data-action="template-from-media"] >> nth=0') | Out-Null
Browser @('wait', '#templateVideo') | Out-Null
Browser @('fill', '#templateForm input[name="coverSeconds"] >> nth=0', '4.200') | Out-Null
Browser @('click', '[data-action="preview-frame"]') | Out-Null
Assert-Browser "Math.abs(document.querySelector('#templateVideo').currentTime-4.2)<0.01" 'preview seeks to the requested exact cover time'
Nav 'Media library'
Browser @('click', '[data-action="select-videos"]') | Out-Null
Browser @('click', '[data-action="batch-defaults"]') | Out-Null
Browser @('fill', '#dialog input[name="publishDate"]', $tomorrow) | Out-Null
Browser @('click', '#dialog input[name="accountId"] >> nth=0') | Out-Null
Browser @('click', '#dialog input[name="accountId"] >> nth=1') | Out-Null
Browser @('click', '#dialog input[name="ready"]') | Out-Null
Browser @('click', '#dialog button[type="submit"]') | Out-Null
Browser @('wait', '.review-row >> nth=0') | Out-Null
Assert-Browser "document.querySelectorAll('.review-row').length===10" 'one review row per template'
Browser @('click', '.review-row summary >> nth=0') | Out-Null
Assert-Browser "document.querySelector('.review-row details').open && document.querySelectorAll('.review-row:first-child .proof').length===2" 'template review shows its own two destination proofs'
Browser @('screenshot', (Join-Path $evidenceRoot 'smm-review.png')) | Out-Null
Browser @('click', '[data-action="select-reviews"]') | Out-Null
Browser @('click', '[data-action="approve-selected"]') | Out-Null
Browser @('click', '#dialog button[type="submit"]') | Out-Null
Browser @('js', "new Promise(r=>{const i=setInterval(()=>{if(!document.querySelector('dialog').open){clearInterval(i);r(true)}},30);setTimeout(()=>{clearInterval(i);r(false)},2000)})") | Out-Null
Nav 'Planner'
Assert-Browser "document.querySelectorAll('.planner-video').length===10 && document.querySelectorAll('.delivery-row').length===20" 'upcoming list shows ten videos and twenty independent deliveries'
Browser @('click', '[data-action="delivery-details"] >> nth=0') | Out-Null
Assert-Browser "document.querySelector('#dialog [data-action=copy-handoff]').value.startsWith('Fixture-')" 'Studio handoff offers the exact approved title to copy'
Browser @('js', "(Object.defineProperty(navigator.clipboard,'writeText',{value:async text=>{window.smmQaCopied=text}}),true)") | Out-Null
Browser @('click', '#dialog [data-action="copy-handoff"] >> nth=0') | Out-Null
Assert-Browser "window.smmQaCopied===document.querySelector('#dialog [data-action=copy-handoff]').value && document.querySelector('#announcement').textContent.includes('Copied to clipboard.')" 'approved title goes to the clipboard API'
Browser @('click', '#dialog [data-dismiss]') | Out-Null
Browser @('select', '#plannerCount', '5') | Out-Null
Assert-Browser "document.querySelectorAll('.planner-video').length===5" 'upcoming list supports next five'
Browser @('click', '[data-action="planner-view"][value="platforms"]') | Out-Null
Assert-Browser "document.querySelectorAll('.timeline-section').length===2 && [...document.querySelectorAll('.timeline-section')].every(lane=>lane.querySelectorAll('.planner-video').length===5)" 'each platform has its own next-five timeline'
Browser @('select', '#plannerCount', '10') | Out-Null
Assert-Browser "[...document.querySelectorAll('.timeline-section')].every(lane=>lane.querySelectorAll('.planner-video').length===10)" 'each platform also supports a next-ten timeline'
Browser @('select', '#plannerCount', '5') | Out-Null
Browser @('screenshot', (Join-Path $evidenceRoot 'smm-planner.png')) | Out-Null

Nav 'Calendar'
Browser @('fill', '#city-zone', 'America/New_York') | Out-Null
Browser @('click', 'form[data-insight-form="add-zone"] button[type="submit"]') | Out-Null
Browser @('wait', "[data-insight-remove-zone='America/New_York']") | Out-Null
Assert-Browser "[...document.querySelector('select[name=calendarZone]').options].some(option=>option.value==='America/New_York')" 'secondary city appears in Calendar'
Browser @('select', 'select[name="calendarZone"]', 'America/New_York') | Out-Null
Browser @('click', '[data-insight-form="calendar-filter"] button[type="submit"]') | Out-Null
Assert-Browser "new URLSearchParams(location.search).get('calendarZone')==='America/New_York'" 'calendar display timezone switches independently'
Browser @('click', '[data-insight-mode="year"]') | Out-Null
Assert-Browser "document.querySelectorAll('.calendar-year .calendar-day').length===12" 'twelve-month calendar view'

Nav 'Dashboard'
Browser @('js', "(async()=>{const data=await fetch('/api/state?workspace=my-workspace').then(r=>r.json());const send=(path,body)=>fetch(path,{method:'POST',headers:{'Content-Type':'application/json','X-SMM':'1'},body:JSON.stringify(body)}).then(r=>{if(!r.ok)throw Error('Fixture analytics failed '+r.status);return r.json()});for(const [index,account] of data.accounts.entries()){await send('/api/mutate',{action:'analytics.add',payload:{accountId:account.id,snapshots:[{videoId:'fixture-'+index,title:'Fixture performance',capturedAt:new Date().toISOString(),publishedAt:new Date(Date.now()-3600000).toISOString(),metrics:{views:100+index*50,likes:index+1}}]}})}return true})()") | Out-Null
Browser @('reload') | Out-Null
Browser @('wait', '.dashboard-analytics') | Out-Null
Assert-Browser "document.querySelector('.dashboard-analytics').textContent.includes('250') && document.querySelector('.dashboard-analytics').textContent.includes('2 of 2 signed-in accounts')" 'dashboard combines observed counts from both signed-in accounts'
Browser @('screenshot', (Join-Path $evidenceRoot 'smm-dashboard.png')) | Out-Null
Browser @('click', '.dashboard-analytics') | Out-Null
Assert-Browser "document.querySelector('select[name=window]').value==='12h' && document.querySelector('[name=signedIn]').checked" 'dashboard opens Analytics for last 12 hours and signed-in accounts'
Browser @('click', 'input[name="platform"][value="YouTube"]') | Out-Null
Browser @('click', '#main [data-insight-form="analytics-filter"] button[type="submit"]') | Out-Null
Assert-Browser "new URLSearchParams(location.search).get('platforms')==='YouTube'" 'analytics can isolate one platform'
Assert-Browser "document.querySelector('.insight-metrics').textContent.includes('150') && document.querySelector('.insight-metrics').textContent.indexOf('250')===-1" 'platform filter changes observed totals'
Browser @('click', '.insight-entry >> nth=0 >> summary') | Out-Null
Browser @('fill', '[data-insight-form="record"] input[name="videoId"]', 'recorded-snapshot') | Out-Null
Browser @('fill', '[data-insight-form="record"] input[name="title"]', 'Recorded fixture metric') | Out-Null
Browser @('fill', '[data-insight-form="record"] input[name="views"]', '42') | Out-Null
Browser @('click', '[data-insight-form="record"] button[type="submit"]') | Out-Null
Browser @('js', "new Promise(r=>setTimeout(r,250))") | Out-Null
Assert-Browser "document.querySelector('#announcement').textContent.includes('Studio snapshot saved')" 'a manually observed Studio metric can be saved without editing a file'

Nav 'Workspaces'
Browser @('click', '.workspace-card >> nth=1 >> summary') | Out-Null
Assert-Browser "[...document.querySelectorAll('.workspace-card:nth-child(2) button')].some(button=>button.textContent.includes('Use in a new window'))" 'workspace control offers current or new window'
Browser @('js', "(()=>{const realOpen=window.open;window.open=(...args)=>{window.smmQaPopup=realOpen.apply(window,args);return window.smmQaPopup};return true})()") | Out-Null
Browser @('click', "[data-action='workspace-new-window'][value='$second']") | Out-Null
Assert-Browser "new URLSearchParams(location.search).get('workspace')==='my-workspace'" 'opening a workspace leaves the original window unchanged'
Browser @('js', "new Promise(r=>{const i=setInterval(()=>{if(window.smmQaPopup?.document?.title.includes('Second workspace')){clearInterval(i);r(true)}},40);setTimeout(()=>{clearInterval(i);r(false)},3000)})") | Out-Null
Assert-Browser "window.smmQaPopup?.document.title.includes('Second workspace') && new URLSearchParams(window.smmQaPopup.location.search).get('workspace')==='$second'" 'new window opened the other workspace'
Browser @('js', "window.smmQaPopup.close()") | Out-Null
Browser @('click', '.workspace-card >> nth=1 >> summary') | Out-Null
Browser @('click', "[data-action='workspace-here'][value='$second']") | Out-Null
Browser @('wait', '.dashboard-cards') | Out-Null
Assert-Browser "document.title.includes('Second workspace')" 'current window can switch workspace'
Nav 'Workspaces'
Add-Account 'TikTok' '@smm_qa_disposable'
Browser @('click', '[data-action="delete-account"]') | Out-Null
Browser @('click', '#dialog [data-dismiss]') | Out-Null
Assert-Browser "document.querySelector('.account-panel').textContent.includes('@smm_qa_disposable')" 'closing the confirmation keeps the account'
Browser @('click', '[data-action="delete-account"]') | Out-Null
Browser @('click', '#dialog button[type="submit"]') | Out-Null
Browser @('wait', '.account-panel .empty') | Out-Null
Assert-Browser "!document.querySelector('.account-panel').textContent.includes('@smm_qa_disposable')" 'confirmed account removal clears the local account'
Nav 'Media library'
Browser @('upload', '#mediaImport', $files[0]) | Out-Null
Browser @('wait', '[data-action="delete-media"]') | Out-Null
Browser @('click', '[data-action="delete-media"]') | Out-Null
Browser @('click', '#dialog button[type="submit"]') | Out-Null
Browser @('wait', '#main .empty') | Out-Null
Assert-Browser "!document.querySelector('.media-item')" 'confirmed media removal clears the library entry'
Nav 'Workspaces'
Browser @('click', "[data-action='delete-workspace'][value='$second']") | Out-Null
Browser @('click', '#dialog button[type="submit"]') | Out-Null
Browser @('wait', '.workspace-card .account-line >> nth=0') | Out-Null
Assert-Browser "document.title.includes('My workspace') && document.querySelectorAll('.workspace-card').length===1" 'deleting the active workspace switches to the remaining workspace'
Browser @('viewport', '960x760') | Out-Null
Assert-Browser "document.documentElement.scrollWidth<=window.innerWidth" 'desktop app fits a narrower window'
Browser @('viewport', '1440x920') | Out-Null
# Every test tab shares one error log. gstack-editing.ps1 causes a conflict on purpose, so do not run both at once.
$errors = Browser @('console','--errors')
# The scripts share one browser. A page left open keeps calling its stopped server.
Browser @('goto', 'about:blank') | Out-Null
if (-not ($errors -match 'no console errors')) { throw ($errors -join "`n") }
Write-Output 'PASS no browser console errors'
Browser @('goto', 'about:blank') | Out-Null
