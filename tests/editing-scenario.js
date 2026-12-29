// Runs in the SMM page on a disposable server. Two writers edit one template: the owner in the form, an agent through the API.
return await (async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (check, limit = 4000) => {
    for (let spent = 0; spent < limit; spent += 25) { if (check()) return true; await wait(25); }
    return false;
  };
  const api = window.fetch.bind(window);
  const mutate = async (action, payload) => {
    const response = await api('/api/mutate', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SMM': '1' }, body: JSON.stringify({ action, payload }) });
    const body = await response.json();
    if (!response.ok) throw Error(`${action}: ${body.error}`);
    return body.result;
  };
  const readState = async () => (await api('/api/state?workspace=my-workspace')).json();
  const saved = async id => (await readState()).templates.find(entry => entry.id === id);
  const field = name => document.querySelector(`#templateForm [name="${name}"]`);
  const type = (input, value) => { input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); };
  const results = [];
  const check = (label, passed) => results.push(`${passed ? 'PASS' : 'FAIL'} ${label}`);

  const workspaceId = 'my-workspace';
  const accounts = [];
  for (const name of ['One', 'Two']) accounts.push(await mutate('account.save', { workspaceId, platform: 'TikTok', name, identity: `@editing_${name}_${Date.now()}` }));
  const media = await (await api('/api/media?workspace=my-workspace&filename=editing.mp4', { method: 'POST', headers: { 'X-SMM': '1' }, body: new Blob(['x']) })).json();
  const create = (title, destination = {}) => mutate('template.save', { workspaceId, mediaId: media.result.id, title, visibility: 'Public', aiContent: 'No', promotion: 'No', ready: false,
    destinations: accounts.map(account => ({ accountId: account.id, mode: 'now', ...destination })) });
  const change = async (id, caption) => {
    const template = await saved(id);
    return mutate('template.save', { ...template, ready: false, destinations: template.destinations.map(entry => ({ ...entry, caption })) });
  };
  const open = async id => {
    history.pushState(null, '', `/?workspace=my-workspace&view=templates&template=${id}`);
    dispatchEvent(new PopStateEvent('popstate'));
    if (!await until(() => document.querySelector('#templateForm')?.dataset.templateId === id)) throw Error('The template did not open.');
  };
  const saveDraft = async () => {
    const note = document.querySelector('#announcement');
    note.textContent = '';
    document.querySelector('[name="saveAs"][value="draft"]').click();
    await until(() => note.textContent);
    return note.textContent;
  };

  const secret = await create('Private card', { visibility: 'Private' });
  await open(secret.id);
  type(field('location'), 'Riyadh');
  await saveDraft();
  check('a private card stays private after an unrelated edit', (await saved(secret.id)).destinations.every(entry => entry.visibility === 'Private'));

  const shared = await create('Two writers');
  await open(shared.id);
  type(field('location'), 'Riyadh');
  await change(shared.id, 'Written by the agent');
  for (const account of accounts) {
    document.querySelector(`[data-action="account-profile"][value="${account.id}"]`).click();
    const dialog = document.querySelector('#dialog');
    if (!await until(() => dialog.open && dialog.textContent.includes(account.identity))) throw Error('The posting profile did not open.');
    dialog.querySelector('[name="country"]').value = 'Saudi Arabia';
    dialog.querySelector('[name="language"]').value = 'Arabic';
    dialog.querySelector('[type="submit"]').click();
    if (!await until(() => !dialog.open)) throw Error('The posting profile did not save.');
  }
  const note = await saveDraft();
  check('saving posting profiles does not hide an agent edit', /changed in another window/.test(note)
    && (await saved(shared.id)).destinations.every(entry => entry.caption === 'Written by the agent'));

  await mutate('account.profile', { accountId: accounts[0].id, country: '', language: '' });
  await open(shared.id);
  const profileButton = () => document.querySelector(`[data-action="account-profile"][value="${accounts[0].id}"]`);
  if (!await until(profileButton)) throw Error('The card does not ask for the missing answers.');
  profileButton().click();
  const dialog = document.querySelector('#dialog');
  if (!await until(() => dialog.open && dialog.querySelector('[name="country"]'))) throw Error('The posting profile did not open.');
  const country = dialog.querySelector('[name="country"]');
  const shown = () => [...dialog.querySelectorAll('#country-list li')].filter(item => item.offsetParent).map(item => item.textContent);
  country.click();
  const all = shown().length;
  type(country, 'emir');
  const narrowed = shown();
  type(country, 'Nowhere');
  const refused = !country.checkValidity();
  type(country, 'emir');
  dialog.querySelector('#country-list li:not([hidden])').click();
  check('a country can be found by clicking or typing, and unknown text is refused',
    all === 200 && narrowed.join() === 'United Arab Emirates' && refused && country.value === 'United Arab Emirates' && country.checkValidity() && !shown().length);
  dialog.close();

  const quiet = await create('Typing during a refresh');
  await open(quiet.id);
  await change(quiet.id, 'Filled in meanwhile');
  let typed = false;
  window.fetch = async (path, options) => {
    const response = await api(path, options);
    if (!typed && String(path).startsWith('/api/state')) { typed = true; type(field('location'), 'Typed while loading'); }
    return response;
  };
  await until(() => typed, 14000);
  await wait(300);
  window.fetch = api;
  check('a refresh keeps text typed while it was loading', typed && field('location').value === 'Typed while loading');
  return results.join('\n');
})()
