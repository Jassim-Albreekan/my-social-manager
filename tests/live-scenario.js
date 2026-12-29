// Runs inside SMM on tests/qa-server.ts: post through the browser inside SMM, using an approved video.
return await (async () => {
  const wait = async (what, ready) => {
    for (const end = Date.now() + 9000; Date.now() < end; await new Promise(r => setTimeout(r, 50))) {
      const value = ready();
      if (value) return value;
    }
    throw new Error(`Timed out: ${what}`);
  };
  const $ = selector => document.querySelector(selector);
  const headers = { 'Content-Type': 'application/json', 'X-SMM': '1' };
  const send = async (path, body, type) => {
    const response = await fetch(path, { method: 'POST', headers: type ? { ...headers, 'Content-Type': type } : headers, body: type ? body : JSON.stringify(body) });
    const answer = await response.json();
    if (!response.ok) throw new Error(answer.error);
    return answer.result;
  };
  const mutate = (action, payload) => send('/api/mutate', { action, payload });
  const { id: workspaceId } = await mutate('workspace.save', { name: 'Browser fixture' });
  const account = await mutate('account.save', { workspaceId, platform: 'TikTok', identity: 'live_post' });
  await mutate('account.profile', { accountId: account.id, country: 'Saudi Arabia', language: 'Arabic' });
  const media = await send(`/api/media?workspace=${workspaceId}&filename=mango.mp4`, new Uint8Array([1, 2, 3]), 'video/mp4');
  const template = await mutate('template.save', { workspaceId, mediaId: media.id, title: 'Mango', ready: true, aiContent: 'No', promotion: 'No', destinations: [{ accountId: account.id, mode: 'now' }] });
  const [job] = await mutate('review.approve', { workspaceId, templates: [{ id: template.id, revision: template.revision }] });

  const switcher = $('#workspaceSwitch');
  await wait('the new workspace', () => { if (![...switcher.options].some(option => option.value === workspaceId)) switcher.add(new Option('Browser fixture', workspaceId)); return true; });
  switcher.value = workspaceId;
  switcher.dispatchEvent(new Event('change', { bubbles: true }));
  await wait('the workspace', () => document.title.includes('Browser fixture'));
  $('a.nav-item[title="Workspaces"]').click();
  (await wait('Open sign-in', () => $('[data-action="open-sign-in"]'))).click();
  await wait('the browser', () => $('#live[data-ready]'));
  $('#live button[value="done"]').click();
  await wait('signed in', () => [...document.querySelectorAll('.account-panel .pill')].some(pill => pill.textContent === 'Signed in'));

  $('a.nav-item[title="Planner"]').click();
  (await wait('the delivery', () => $(`[data-action="delivery-details"][value="${job.id}"]`))).click();
  (await wait('Prepare', () => $('#dialog [data-action="prepare-delivery"]'))).click();
  (await wait('Show Studio', () => $('#dialog [data-action="show-browser"]'))).click();
  await wait('Studio', () => $('#live[data-ready]') && !$('#dialog').open);
  await new Promise(r => setTimeout(r, 500));

  const stage = $('.live-stage');
  const picture = $('[data-live-picture]');
  const click = (x, y) => {
    const box = picture.getBoundingClientRect();
    const at = { bubbles: true, clientX: box.left + x * box.width / picture.naturalWidth, clientY: box.top + y * box.height / picture.naturalHeight, button: 0, detail: 1 };
    stage.dispatchEvent(new MouseEvent('mousedown', { ...at, buttons: 1 }));
    dispatchEvent(new MouseEvent('mouseup', at));
  };
  const type = text => {
    const keys = $('[data-live-keys]');
    keys.value = text;
    keys.dispatchEvent(new InputEvent('input', { bubbles: true }));
  };
  click(300, 70);
  type('عصير المانجو');
  click(100, 270);
  (await wait('the approved video', () => $(`.live-ask button[value="file:${job.id}:video"]`))).click();
  await new Promise(r => setTimeout(r, 300));
  click(300, 170);
  (await wait('the question', () => $('.live-ask button[value="yes"]'))).click();
  await new Promise(r => setTimeout(r, 500));
  $('#live button[value="done"]').click();
  await wait('the end', () => $('#live').hidden);

  const check = (label, ok) => { if (!ok) throw new Error(`Failed: ${label}`); };
  const box = selector => $(selector).getBoundingClientRect();
  const tab = identity => [...document.querySelectorAll('.live-tab')].find(item => item.textContent.includes(identity));
  const top = () => $('.topbar [data-action="browser"]');
  await mutate('account.save', { workspaceId, platform: 'YouTube', identity: 'live_second' });
  await mutate('account.save', { workspaceId, platform: 'X', identity: 'live_x' });
  $('a.nav-item[title="Workspaces"]').click();
  await wait('three accounts', () => document.querySelectorAll('.account-panel .account-line').length === 3);
  top().click();
  await wait('the last account', () => $('#live[data-ready]') && tab('@live_post').getAttribute('aria-pressed') === 'true');
  check('the button shows the browser is on', top().getAttribute('aria-pressed') === 'true');
  check('the browser fills the area next to the menu', Math.abs(box('#live').left - box('.sidebar').right) < 2 && Math.abs(box('#live').top - box('.topbar').bottom) < 2 && Math.abs(box('#live').right - document.documentElement.clientWidth) < 2);
  tab('@live_second').click();
  await wait('the second account', () => $('#live[data-ready]') && tab('@live_second').getAttribute('aria-pressed') === 'true' && document.querySelectorAll('.live-dot').length === 2);
  tab('@live_x').click();
  await wait('the X note', () => $('.live-wait').textContent.includes('separate window only'));
  tab('@live_post').click();
  await wait('the first account again', () => $('#live[data-ready]'));
  $('a.nav-item[title="Media library"]').click();
  await wait('the page', () => $('#live').hidden && getComputedStyle($('#main')).visibility === 'visible');
  top().click();
  await wait('the browser again', () => $('#live[data-ready]'));

  $('#live button[value="split"]').click();
  check('the app and the browser share the area', getComputedStyle($('#main')).visibility === 'visible' && Math.abs(box('#main').right - box('#live').left) < 2 && box('#main').width > 200);
  const before = box('#live').width;
  $('.live-divider').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  check('the divider changes the sizes', box('#live').width < before - 20);
  $('a.nav-item[title="Templates"]').click();
  await wait('Templates', () => new URLSearchParams(location.search).get('view') === 'templates');
  check('the browser stays beside another page', !$('#live').hidden && $('#live').hasAttribute('data-ready'));
  check('nothing is wider than its side', document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  $('#live button[value="done"]').click();
  await wait('the result beside the page', () => $('.live-wait').textContent.includes('@live_post is signed in'));
  history.pushState(null, '', `?${new URLSearchParams({ workspace: workspaceId, view: 'templates', template: template.id })}`);
  dispatchEvent(new PopStateEvent('popstate'));
  const title = await wait('the template', () => $('#templateForm [name="title"]'));
  title.value = 'Not saved yet';
  title.dispatchEvent(new InputEvent('input', { bubbles: true }));
  tab('@live_post').click();
  await wait('the browser beside the template', () => $('#live[data-ready]'));
  check('unsaved text stays when a browser opens', $('#templateForm [name="title"]').value === 'Not saved yet');
  $('#live button[value="full"]').click();
  $('#live button[value="done"]').click();
  await wait('the end', () => $('#live').hidden);
  return ['PASS a prepared post can be filled in the browser inside SMM', 'PASS the top button opens account tabs over the page or beside it'].join('\n');
})();
