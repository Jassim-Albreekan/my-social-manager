// The list you can type in, used for country and language.
import { escapeHtml as e } from './ui.js';

/** Text without accents or capital letters, so "Turkiye" finds "Türkiye". */
const plain = text => text.normalize('NFD').replace(/\p{M}/gu, '').replace(/’/g, "'").trim().toLowerCase();

/** The options that match what was typed: names that start with it, then names with a later word that does. */
export function matching(options, typed) {
  const query = plain(typed);
  const rank = option => {
    const name = plain(option);
    return name.startsWith(query) ? 0 : name.split(/[\s(-]+/).some(word => word.startsWith(query)) ? 1 : 2;
  };
  return [0, 1].flatMap(wanted => options.filter(option => rank(option) === wanted));
}

/** A text box with a list. Click to see every option, or type to narrow it. A saved answer outside the list is kept as an option. */
export function picker(name, label, options, saved) {
  const all = saved && !options.includes(saved) ? [saved, ...options] : options;
  return `<div class="field picker" data-picker><label for="${name}-input">${e(label)}</label>
    <input id="${name}-input" name="${name}" value="${e(saved)}" placeholder="Choose or type" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${name}-list" autocomplete="off" spellcheck="false" dir="auto">
    <ul id="${name}-list" role="listbox" aria-label="${e(label)}" hidden>${all.map((option, index) => `<li id="${name}-${index}" role="option" aria-selected="false" data-index="${index}">${e(option)}</li>`).join('')}</ul>
  </div>`;
}

const parts = target => {
  const box = target.closest?.('[data-picker]');
  return box && { box, input: box.querySelector('input'), list: box.querySelector('ul') };
};
const optionsOf = list => [...list.children].sort((a, b) => a.dataset.index - b.dataset.index);

function highlight({ input, list }, item) {
  for (const option of list.children) option.setAttribute('aria-selected', String(option === item));
  if (item) {
    input.setAttribute('aria-activedescendant', item.id);
    item.scrollIntoView({ block: 'nearest' });
  } else input.removeAttribute('aria-activedescendant');
}

function open(field, typed) {
  const items = optionsOf(field.list);
  const found = matching(items.map(item => item.textContent), typed);
  const order = item => found.indexOf(item.textContent);
  for (const item of items) item.hidden = order(item) < 0;
  field.list.append(...items.sort((a, b) => order(a) - order(b)));
  field.list.hidden = !found.length;
  field.input.setAttribute('aria-expanded', String(found.length > 0));
  highlight(field, typed.trim() ? field.list.querySelector('li:not([hidden])') : items.find(item => item.textContent === field.input.value));
}

function close({ input, list }) {
  list.hidden = true;
  input.setAttribute('aria-expanded', 'false');
  input.removeAttribute('aria-activedescendant');
}

/** Accept only a name from the list. Returns the list's own spelling of it. */
function validate({ input, list }) {
  const typed = plain(input.value);
  const match = [...list.children].find(item => plain(item.textContent) === typed)?.textContent;
  input.setCustomValidity(typed && !match ? 'Choose a name from the list.' : '');
  return match;
}

function settle(field) {
  field.input.value = validate(field) ?? field.input.value;
}

function choose(field, item) {
  field.input.value = item.textContent;
  field.input.setCustomValidity('');
  close(field);
}

/** Make every picker inside root work, including ones added later. */
export function bindPickers(root) {
  root.addEventListener('mousedown', event => { if (event.target.closest('[data-picker] li')) event.preventDefault(); });
  root.addEventListener('click', event => {
    const field = parts(event.target);
    if (!field) return;
    const item = event.target.closest('li');
    if (item) choose(field, item);
    else if (event.target === field.input && field.list.hidden) {
      field.input.select();
      open(field, '');
    }
  });
  root.addEventListener('input', event => {
    const field = parts(event.target);
    if (!field) return;
    open(field, field.input.value);
    validate(field);
  });
  root.addEventListener('focusout', event => {
    const field = parts(event.target);
    if (!field) return;
    settle(field);
    close(field);
  });
  root.addEventListener('keydown', event => {
    const field = parts(event.target);
    if (!field || event.isComposing) return;
    const active = field.list.querySelector('[aria-selected="true"]');
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (field.list.hidden) return open(field, '');
      const shown = [...field.list.children].filter(item => !item.hidden);
      const next = shown.indexOf(active) + (event.key === 'ArrowDown' ? 1 : -1);
      highlight(field, shown[Math.max(0, Math.min(shown.length - 1, next))]);
    } else if (event.key === 'Enter') {
      if (field.list.hidden || !active) return settle(field);
      event.preventDefault();
      choose(field, active);
    } else if (event.key === 'Escape' && !field.list.hidden) {
      event.preventDefault();
      event.stopPropagation();
      close(field);
    }
  });
}
