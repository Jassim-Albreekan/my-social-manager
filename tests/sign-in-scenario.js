// Runs inside SMM on tests/qa-server.ts: signs in to every account of a workspace with one button.
return await (async () => {
  const wait = async (what, ready) => {
    for (const end = Date.now() + 12000; Date.now() < end; await new Promise(r => setTimeout(r, 40))) {
      const value = ready();
      if (value) return value;
    }
    throw new Error(`Timed out: ${what}. Message: ${document.querySelector("#announcement").textContent} Dialog: ${document.querySelector("#dialog").open} Guide: ${document.querySelector('.live-guide')?.textContent} Panel: ${document.querySelector('.account-panel')?.innerText}`);
  };
  const $ = selector => document.querySelector(selector);
  const check = (label, ok) => { if (!ok) throw new Error(`Failed: ${label}`); };
  const pills = text => [...document.querySelectorAll('.account-panel .pill')].filter(pill => pill.textContent === text).length;
  const add = async (platform, identity, login) => {
    (await wait('Add account', () => !$('#dialog').open && $('[data-action="new-account"]'))).click();
    await new Promise(r => setTimeout(r, 20));
    const choose = (name, value) => { const field = $(`#dialog [name="${name}"]`); field.value = value; field.dispatchEvent(new Event('change', { bubbles: true })); };
    choose('platform', platform);
    if (login) choose('login', login);
    const ways = [...$('#dialog [name="login"]').options].map(option => option.textContent).join();
    $('#dialog [name="identity"]').value = identity;
    $('#dialog [type="submit"]').click();
    await wait(`${identity} in the list`, () => !$('#dialog').open && $('.account-panel').textContent.includes(identity));
    return ways;
  };
  $('a.nav-item[title="Workspaces"]').click();
  check('TikTok offers its own ways to sign in', await add('TikTok', '@first_tiktok') === 'Choose later,Google,Facebook,Apple,Its own password');
  check('YouTube offers only Google', await add('YouTube', '@channel') === 'Google');
  await add('TikTok', '@second_tiktok', 'Own password');
  const rows = $('.account-panel').textContent;
  check('rows say how each account signs in', rows.includes('with Google') && rows.includes('own password, own browser') && rows.includes('0 of 3 signed in'));

  // A page that is already open must not close without asking.
  $('[data-action="open-sign-in"]').click();
  await wait('an open page', () => $('#live[data-ready]'));
  $('#live button[value="split"]').click();
  (await wait('Sign in to all', () => $('.account-panel [data-action="sign-in-all"]'))).click();
  const select = await wait('the question about the first account', () => $('#dialog').open && $('#dialog select'));
  check('only the undecided account is asked about', document.querySelectorAll('#dialog select').length === 1);
  select.value = 'Google';
  $('#dialog [type="submit"]').click();
  await wait('the question about the open page', () => $('#dialog').open && $('#dialog').textContent.includes('Close the open pages?'));
  $('#dialog [data-dismiss]').click();
  await wait('the kept page', () => $('#live[data-ready]') && $('.live-guide').hidden);

  $('.account-panel [data-action="sign-in-all"]').click();
  await wait('the question again', () => $('#dialog').open);
  $('#dialog [type="submit"]').click();
  await wait('the Google step', () => $('.live-guide').textContent.includes('Sign in to Google in the Edge window'));
  await wait('the own password step', () => $('.live-guide').textContent.includes('Sign in to @second_tiktok on TikTok with its own password') && $('#live[data-ready]'));
  check('one Google opened both accounts', $('.live-guide').textContent.includes('2 of 3 signed in'));
  check('nothing is wider than its side', document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  await wait('the end, without pressing Done', () => $('#live').hidden && pills('All signed in') === 1);
  await wait('every account', () => pills('Signed in') === 3);
  check('the button is gone', !$('[data-action="sign-in-all"]'));
  check('the main login is remembered', $('.sign-ins').textContent.includes('Google') && !$('[data-action="main-login"]'));

  await add('Instagram', '@insta', 'Own password');
  check('the button comes back for the new account only', (await wait('the button', () => $('[data-action="sign-in-all"]'))).textContent.includes('Sign in to @insta'));
  return 'PASS one button signs in to every account and asks before it closes pages';
})();
