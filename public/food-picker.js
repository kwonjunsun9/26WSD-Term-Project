import './site.js';
import { setupMeal } from './meeting-meal.js';
import { menus, variantsByMenu, allOccasions, allCuisines, filterRows } from './food-picker-menus.js';

const root = document.getElementById('food-picker');
// Set on the meal page of a meeting, which shares this picker.
const meetingPath = /^(\/teams\/\d+\/meetings\/\d+)\/meal\/?$/.exec(location.pathname)?.[1];
let meal;
const filters = { occasion: allOccasions, cuisine: allCuisines };
const maxCandidates = 12;
const capacityMessage = '최대 12개까지 담을 수 있습니다. 메뉴를 추가하고 싶으시면 하나를 삭제해주세요.';
const maxMenuNameLength = 8;
const menuLengthMessage = '최대 8글자 이하의 메뉴를 입력해주세요.';
const menuCharacters = new Intl.Segmenter('ko', { granularity: 'grapheme' });
const toastFadeDuration = 180;
const palette = ['a', 'b', 'c', 'd', 'e', 'f'];
const recentMenuLimit = 10;
const recentMenuStorageKey = `do-eat-recent-menus${meetingPath ? `:${meetingPath}` : ''}`;
const recentDateFormat = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'long', timeZone: 'Asia/Seoul' });
const catalogPanel = root.querySelector('.catalog-panel');
const catalogFold = catalogPanel.querySelector('.catalog-fold');
const candidateList = root.querySelector('.candidate-list');
const catalogCount = root.querySelector('.catalog-count');
const catalogEmpty = root.querySelector('.catalog-empty');
const pickerToast = root.querySelector('.picker-toast');
pickerToast.style.setProperty('--toast-fade-duration', `${toastFadeDuration}ms`);
const randomAdd = root.querySelector('.random-add');
const moreButton = root.querySelector('.more-button');
const menuDialog = root.querySelector('.menu-dialog');
const dialogStatus = menuDialog.querySelector('.dialog-status');
const dialogSearch = menuDialog.querySelector('.dialog-search');
const dialogEmpty = menuDialog.querySelector('.dialog-empty');
const dialogList = menuDialog.querySelector('.dialog-menu-list');
const dialogScroll = menuDialog.querySelector('.dialog-scroll');
const selectedList = root.querySelector('.selected-list');
const selectedEmpty = root.querySelector('.selected-empty');
const selectedClear = root.querySelector('.selected-clear');
const count = root.querySelector('.menu-count strong');
const disc = root.querySelector('.wheel-disc');
const wheelEmpty = root.querySelector('.wheel-empty');
const hub = root.querySelector('.wheel-hub');
const pointer = root.querySelector('.wheel-pointer');
const result = root.querySelector('.wheel-result');
const resultDialog = root.querySelector('.result-dialog');
const resultDish = resultDialog.querySelector('.result-dish');
const findRestaurants = resultDialog.querySelector('.result-find');
const recentPanel = root.querySelector('.recent-panel');
const recentList = recentPanel.querySelector('.recent-list');
const recentEmpty = recentPanel.querySelector('.recent-empty');
const recentClear = recentPanel.querySelector('.recent-clear');
const recentPopover = recentPanel.querySelector('.recent-popover');
const recentDate = recentPopover.querySelector('time');
const recentMapLink = recentPopover.querySelector('.result-find');
const recentDelete = recentPopover.querySelector('.recent-delete');
const reroll = resultDialog.querySelector('.result-reroll');
const returnFromResult = resultDialog.querySelector('.result-return');
const spin = root.querySelector('.spin-button');
const spinText = spin.querySelector('span');
const reset = root.querySelector('.reset-button');
const addDialog = root.querySelector('.add-dialog');
const customForm = root.querySelector('.custom-form');
const customInput = customForm.elements.menu;
const customAdd = root.querySelector('.custom-add');
const customMessage = root.querySelector('.custom-message');
const wheelPanel = root.querySelector('.wheel-panel');
const pickedBar = root.querySelector('.picked-bar');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let selected = [];
let dialogOptions = [];
let winner;
let rotation = 0;
let spinning = false;
let toastTimer;
let recentMenus = readRecentMenus();
let activeRecentEntry;

const filterButtons = Object.entries(filterRows).flatMap(([key, rows]) => {
  const set = root.querySelector(`[data-filter='${key}']`);
  return rows.flatMap((values) => {
    const row = document.createElement('div');
    row.className = 'filter-row';
    set.append(row);
    return values.map((value) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'filter-chip';
      if (key === 'occasion') {
        const hash = document.createElement('span');
        hash.className = 'hash';
        hash.setAttribute('aria-hidden', 'true');
        hash.textContent = '#';
        button.append(hash);
        button.setAttribute('aria-label', `#${value}`);
      }
      button.append(value);
      button.addEventListener('click', () => {
        const next = key === 'cuisine' && filters[key] === value ? allCuisines : value;
        if (filters[key] === next) return;
        filters[key] = next;
        renderCatalog();
      });
      row.append(button);
      return { key, value, button };
    });
  });
});

function createMenuOption(menu) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'menu-option';
  const text = document.createElement('span');
  text.className = 'menu-name';
  text.textContent = menu.name;
  const mark = document.createElement('span');
  mark.className = 'option-mark';
  mark.setAttribute('aria-hidden', 'true');
  button.append(text, mark);
  button.addEventListener('click', () => toggleMenu(menu));
  return { menu, button, mark };
}

const menuOptions = menus.map(createMenuOption);
candidateList.append(...menuOptions.map(({ button }) => button));

function matchingOptions() {
  return menuOptions.filter(({ menu }) => (
    (filters.occasion === allOccasions || menu.occasions.includes(filters.occasion)) &&
    (filters.cuisine === allCuisines || menu.cuisine === filters.cuisine)
  ));
}

function isPicked(menu) {
  return meal ? meal.isPicked(menu) : selected.includes(menu);
}

function remainingMatches() {
  return matchingOptions().map(({ menu }) => menu).filter((menu) => !isPicked(menu));
}

function renderCatalog() {
  const matching = matchingOptions();
  catalogCount.textContent = `메뉴 ${matching.length}개`;
  catalogEmpty.hidden = matching.length > 0;
  moreButton.disabled = matching.length === 0;
  filterButtons.forEach(({ key, value, button }) => button.setAttribute('aria-pressed', String(filters[key] === value)));
  const visible = new Set(matching);
  menuOptions.forEach((option) => { option.button.hidden = !visible.has(option); });
  candidateList.scrollTop = 0;
  updateMenuOptions();
}

function updateMenuOptions() {
  randomAdd.setAttribute('aria-disabled', String(spinning || remainingMatches().length === 0));
  customAdd.setAttribute('aria-disabled', String(spinning));
  for (const { menu, button, mark } of [...menuOptions, ...dialogOptions]) {
    const added = isPicked(menu);
    button.setAttribute('aria-pressed', String(added));
    button.setAttribute('aria-disabled', String(spinning));
    mark.textContent = added ? '✓' : '+';
  }
  if (!meal) for (const button of selectedList.children) button.setAttribute('aria-disabled', String(spinning));
}

function renderSelected() {
  if (meal) {
    meal.renderProposals();
    return;
  }
  const empty = selected.length === 0;
  selectedList.hidden = empty;
  selectedEmpty.hidden = !empty;
  selectedList.classList.toggle('has-custom-menu', selected.some((menu) => !menus.includes(menu)));
  const buttons = selected.map((menu, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'selected-chip';
    button.setAttribute('aria-label', `${menu.name} 빼기`);
    const name = document.createElement('span');
    name.className = 'menu-name';
    name.textContent = menu.name;
    const close = document.createElement('span');
    close.className = 'chip-remove';
    close.setAttribute('aria-hidden', 'true');
    close.textContent = '×';
    button.append(name, close);
    button.addEventListener('click', () => {
      if (!toggleMenu(menu)) return;
      const nextChip = selectedList.children[Math.min(index, selected.length - 1)];
      const matchingButton = menuOptions.find((option) => option.menu === menu && !option.button.hidden)?.button;
      (nextChip ?? matchingButton ?? filterButtons[0].button).focus();
    });
    return button;
  });
  selectedList.replaceChildren(...buttons);
}

function toggleMenu(menu) {
  if (meal) return meal.choose(menu);
  if (spinning) return false;
  const added = selected.includes(menu);
  if (!added && selected.length === maxCandidates) {
    showPickerToast(capacityMessage);
    return false;
  }
  setSelected(added ? selected.filter((item) => item !== menu) : [...selected, menu]);
  return true;
}

function setSelected(nextSelection) {
  selected = nextSelection;
  setCustomMessage('');
  winner = undefined;
  renderWheel();
}

function showPickerToast(message) {
  clearTimeout(toastTimer);
  pickerToast.textContent = message;
  pickerToast.classList.add('is-visible');
  toastTimer = setTimeout(() => {
    pickerToast.classList.remove('is-visible');
    toastTimer = setTimeout(() => {
      pickerToast.textContent = '';
    }, reducedMotion.matches ? 0 : toastFadeDuration);
  }, 2000);
}

function menuOverflowStart(value) {
  let length = 0;
  for (const { index } of menuCharacters.segment(value)) {
    if (length === maxMenuNameLength) return index;
    length++;
  }
  return undefined;
}

function limitCustomInput() {
  const overflow = menuOverflowStart(customInput.value);
  if (overflow === undefined) return true;
  customInput.setRangeText('', overflow, customInput.value.length, 'preserve');
  showPickerToast(menuLengthMessage);
  return false;
}

function cleanName(name) {
  return name.normalize('NFC').trim().replace(/\s+/gu, ' ');
}

function nameKey(name) {
  return name.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
}

const catalogByName = new Map(menus.map((menu) => [nameKey(menu.name), menu]));
for (const [name, variants] of Object.entries(variantsByMenu)) {
  const menu = catalogByName.get(nameKey(name));
  for (const variant of variants) catalogByName.set(nameKey(variant), menu);
}

function menuFromName(name) {
  return catalogByName.get(nameKey(name)) ?? { name };
}

function setCustomMessage(message, invalid = false) {
  customMessage.textContent = message;
  customInput.setAttribute('aria-invalid', String(invalid));
}

function angleUnderPointer(index) {
  return (360 - index * 360 / selected.length) % 360;
}

function renderWheel() {
  count.textContent = selected.length;
  wheelEmpty.hidden = selected.length > 0;
  hub.hidden = selected.length === 0;
  pointer.hidden = selected.length === 0;
  disc.replaceChildren();
  disc.style.background = '';
  if (selected.length) {
    const step = 360 / selected.length;
    const stops = selected.map((menu, index) => {
      const start = index * step;
      const slot = index % palette.length;
      const color = index > 0 && index === selected.length - 1 && slot === 0 ? palette[1] : palette[slot];
      return `var(--slot-${color}) ${start}deg ${start + step}deg`;
    });
    disc.style.background = `conic-gradient(from ${-step / 2}deg, ${stops.join(', ')})`;
    selected.forEach((menu, index) => {
      const angle = index * step - 90;
      const radians = angle * Math.PI / 180;
      const label = document.createElement('span');
      label.className = 'wheel-label';
      label.textContent = menu.name;
      label.style.setProperty('--x', `${50 + Math.cos(radians) * 31}%`);
      label.style.setProperty('--y', `${50 + Math.sin(radians) * 31}%`);
      disc.append(label);
    });
  }
  rotation = 0;
  disc.style.transform = `rotate(${rotation}deg)`;
  orientWheelLabels();
  renderSelected();
  updateMenuOptions();
  renderStatus();
}

function orientWheelLabels() {
  Array.from(disc.children).forEach((label, index) => {
    const angle = index * 360 / selected.length - 90;
    const orientation = ((angle + rotation + 90) % 360 + 360) % 360;
    label.style.setProperty('--angle', `${orientation > 180 ? angle - 180 : angle}deg`);
  });
}

// On phones the roulette is below the menus, so a bar shows the picks until it is in view.
// The wide top margin keeps it hidden below the roulette too.
new IntersectionObserver((entries) => {
  pickedBar.hidden = entries.at(-1).intersectionRatio >= 0.3;
}, { rootMargin: '9999px 0px 0px', threshold: 0.3 }).observe(root.querySelector('.wheel-stage'));
pickedBar.querySelector('button').addEventListener('click', () => {
  wheelPanel.scrollIntoView({ behavior: reducedMotion.matches ? 'auto' : 'smooth' });
});

function renderStatus() {
  pickedBar.querySelector('span').textContent = meal ? meal.pickedText() : `담은 메뉴 ${selected.length}/${maxCandidates}`;
  if (meal && !spinning) {
    meal.renderStatus();
    return;
  }
  const disabled = String(spinning || selected.length === 0);
  spin.setAttribute('aria-disabled', disabled);
  reset.setAttribute('aria-disabled', disabled);
  selectedClear.setAttribute('aria-disabled', disabled);
  spinText.textContent = spinning ? '돌리는 중…' : '룰렛 돌리기';
  if (spinning) {
    result.textContent = '메뉴를 뽑는 중입니다.';
  } else if (winner) {
    const name = document.createElement('strong');
    name.textContent = winner.name;
    result.replaceChildren('오늘의 메뉴는 ', name, ' 입니다!');
  } else {
    result.textContent = '';
  }
}

function filterDialogMenus() {
  const query = nameKey(dialogSearch.value);
  let matchCount = 0;
  for (const { menu, button } of dialogOptions) {
    const names = [menu.name, ...(variantsByMenu[menu.name] ?? [])];
    const matches = !query || names.some((name) => nameKey(name).includes(query));
    button.hidden = !matches;
    if (matches) matchCount++;
  }
  dialogStatus.textContent = query ? `검색 결과 ${matchCount}개` : `메뉴 ${matchCount}개`;
  dialogEmpty.hidden = matchCount > 0;
  dialogScroll.scrollTop = 0;
}

moreButton.addEventListener('click', () => {
  dialogOptions = matchingOptions().map(({ menu }) => createMenuOption(menu));
  dialogList.replaceChildren(...dialogOptions.map(({ button }) => button));
  dialogSearch.value = '';
  filterDialogMenus();
  updateMenuOptions();
  menuDialog.append(pickerToast);
  menuDialog.showModal();
  menuDialog.style.blockSize = `${menuDialog.offsetHeight}px`;
});

dialogSearch.addEventListener('input', filterDialogMenus);

menuDialog.addEventListener('close', () => {
  root.prepend(pickerToast);
  menuDialog.style.removeProperty('block-size');
  dialogOptions = [];
  dialogList.replaceChildren();
});

// Only narrow screens show this button, where the list stands above the roulette.
catalogFold.addEventListener('click', () => {
  const folded = catalogPanel.classList.toggle('is-folded');
  catalogFold.setAttribute('aria-expanded', String(!folded));
  catalogFold.setAttribute('aria-label', `메뉴 목록 ${folded ? '펼치기' : '접기'}`);
});

randomAdd.addEventListener('click', () => {
  if (spinning) return;
  const candidates = remainingMatches();
  if (!candidates.length) return;
  toggleMenu(candidates[Math.floor(Math.random() * candidates.length)]);
});

root.querySelector('.add-menu').addEventListener('click', () => {
  if (spinning) return;
  addDialog.append(pickerToast);
  addDialog.showModal();
});
addDialog.querySelector('.popup-close').addEventListener('click', () => addDialog.close());
addDialog.addEventListener('close', () => {
  root.prepend(pickerToast);
  customForm.reset();
  setCustomMessage('');
});

customInput.addEventListener('beforeinput', (event) => {
  if (!event.cancelable || event.isComposing || event.inputType !== 'insertText' || !event.data) return;
  const { value, selectionStart, selectionEnd } = customInput;
  const nextValue = value.slice(0, selectionStart) + event.data + value.slice(selectionEnd);
  if (menuOverflowStart(nextValue) === undefined) return;
  event.preventDefault();
  showPickerToast(menuLengthMessage);
});
customInput.addEventListener('input', (event) => {
  setCustomMessage('');
  if (!event.isComposing) limitCustomInput();
});
customInput.addEventListener('compositionend', limitCustomInput);
customForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (spinning) return;
  if (!limitCustomInput()) {
    customInput.focus();
    return;
  }
  if (!meal && selected.length >= maxCandidates) {
    showPickerToast(capacityMessage);
    return;
  }
  const name = cleanName(customInput.value);
  if (!name) {
    setCustomMessage('메뉴 이름을 입력해 주세요.', true);
    customInput.focus();
    return;
  }
  const menu = menuFromName(name);
  const key = nameKey(menu.name);
  if (!meal && selected.some((menu) => nameKey(menu.name) === key)) {
    setCustomMessage(`${menu.name} 메뉴가 이미 룰렛에 있습니다.`, true);
    customInput.focus();
    return;
  }
  if ((meal && isPicked(menu)) || toggleMenu(menu)) addDialog.close();
});

reset.addEventListener('click', () => {
  if (spinning || selected.length === 0) return;
  setSelected([]);
});

selectedClear.addEventListener('click', () => {
  if (!spinning && selected.length) setSelected([]);
});

function kakaoSearchUrl(name) {
  return `https://map.kakao.com/link/search/${encodeURIComponent(name)}`;
}

function readRecentMenus() {
  try {
    const stored = JSON.parse(localStorage.getItem(recentMenuStorageKey));
    if (!Array.isArray(stored)) return [];
    return stored
      .filter((entry) => typeof entry?.name === 'string' && entry.name.trim()
        && typeof entry.selectedAt === 'string' && Number.isFinite(Date.parse(entry.selectedAt)))
      .slice(0, recentMenuLimit);
  } catch {
    return [];
  }
}

function setRecentMenus(entries) {
  recentMenus = entries;
  try {
    localStorage.setItem(recentMenuStorageKey, JSON.stringify(entries));
  } catch {
    // Recent menus still work until the page closes if storage is unavailable.
  }
  renderRecentMenus();
}

function positionRecentPopover() {
  if (!activeRecentEntry) return;
  const panel = recentPanel.getBoundingClientRect();
  const chip = activeRecentEntry.button.getBoundingClientRect();
  const { width, height } = recentPopover.getBoundingClientRect();
  const chipCenter = chip.left - panel.left + chip.width / 2;
  const left = Math.max(0, Math.min(chipCenter - width / 2, panel.width - width));
  const arrow = Math.max(12, Math.min(chipCenter - left, width - 12));
  recentPopover.style.left = `${left}px`;
  // Below the menu when the top bar would cover it.
  const below = chip.top - height - 10 < document.querySelector('.masthead').offsetHeight;
  recentPopover.classList.toggle('is-below', below);
  recentPopover.style.top = below ? `${chip.bottom - panel.top + 10}px` : '';
  recentPopover.style.bottom = below ? '' : `${panel.bottom - chip.top + 10}px`;
  recentPopover.style.setProperty('--recent-arrow', `${arrow}px`);
}

function closeRecentPopover(restoreFocus = false) {
  if (!activeRecentEntry) return;
  const { button } = activeRecentEntry;
  activeRecentEntry = undefined;
  button.setAttribute('aria-expanded', 'false');
  recentPopover.hidden = true;
  if (restoreFocus) button.focus({ preventScroll: true });
}

function renderRecentMenus() {
  closeRecentPopover();
  const items = recentMenus.map(({ name, selectedAt }, index) => {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'recent-chip';
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-controls', recentPopover.id);
    button.setAttribute('aria-expanded', 'false');
    const label = document.createElement('span');
    label.className = 'menu-name';
    label.textContent = name;
    const chevron = document.createElement('span');
    chevron.className = 'recent-chevron';
    chevron.setAttribute('aria-hidden', 'true');
    chevron.textContent = '›';
    button.append(label, chevron);
    button.addEventListener('click', () => {
      if (activeRecentEntry?.button === button) {
        closeRecentPopover(true);
        return;
      }
      closeRecentPopover();
      activeRecentEntry = { button, index };
      button.setAttribute('aria-expanded', 'true');
      recentPopover.setAttribute('aria-label', `${name} 선정 정보`);
      recentDate.dateTime = selectedAt;
      recentDate.textContent = recentDateFormat.format(new Date(selectedAt));
      recentMapLink.href = kakaoSearchUrl(name);
      recentPopover.hidden = false;
      positionRecentPopover();
      recentMapLink.focus({ preventScroll: true });
    });
    item.append(button);
    return item;
  });
  const empty = items.length === 0;
  recentList.replaceChildren(...items);
  recentList.hidden = empty;
  recentEmpty.hidden = !empty;
  recentClear.setAttribute('aria-disabled', String(empty));
}

recentDelete.addEventListener('click', () => {
  if (!activeRecentEntry) return;
  const { index } = activeRecentEntry;
  setRecentMenus(recentMenus.toSpliced(index, 1));
  const next = recentList.children[Math.min(index, recentMenus.length - 1)]?.firstElementChild;
  (next ?? recentClear).focus({ preventScroll: true });
});

recentClear.addEventListener('click', () => {
  if (recentMenus.length) setRecentMenus([]);
});

document.addEventListener('click', (event) => {
  if (activeRecentEntry && !activeRecentEntry.button.contains(event.target) && !recentPopover.contains(event.target)) {
    closeRecentPopover();
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && activeRecentEntry) {
    event.preventDefault();
    closeRecentPopover(true);
  }
});

window.addEventListener('resize', positionRecentPopover);
window.addEventListener('storage', (event) => {
  if (event.key !== recentMenuStorageKey && event.key !== null) return;
  recentMenus = readRecentMenus();
  renderRecentMenus();
});

function fitResultDish() {
  if (!resultDialog.open) return;
  resultDish.style.removeProperty('font-size');
  const text = document.createRange();
  text.selectNodeContents(resultDish);
  const textWidth = text.getBoundingClientRect().width;
  const availableWidth = resultDish.clientWidth;
  if (textWidth <= availableWidth) return;
  const fontSize = Number.parseFloat(getComputedStyle(resultDish).fontSize);
  resultDish.style.fontSize = `${Math.floor(fontSize * availableWidth / textWidth)}px`;
}

window.addEventListener('resize', fitResultDish);

async function spinWheel(index) {
  if (spinning || selected.length === 0) return;
  const target = angleUnderPointer(index);
  const distance = (target - rotation % 360 + 360) % 360;
  const finalRotation = rotation + 4 * 360 + distance;
  spinning = true;
  updateMenuOptions();
  renderStatus();

  if (!reducedMotion.matches) {
    const animation = disc.animate(
      [{ transform: `rotate(${rotation}deg)` }, { transform: `rotate(${finalRotation}deg)` }],
      { duration: 2200, easing: 'cubic-bezier(.13, .62, .17, 1)', fill: 'forwards' }
    );
    await animation.finished;
    disc.style.transform = `rotate(${target}deg)`;
    animation.cancel();
  } else {
    disc.style.transform = `rotate(${target}deg)`;
  }

  winner = selected[index];
  rotation = target;
  orientWheelLabels();
  spinning = false;
  updateMenuOptions();
  renderStatus();
  setRecentMenus([{ name: winner.name, selectedAt: new Date().toISOString() }, ...recentMenus].slice(0, recentMenuLimit));

  if (menuDialog.open) menuDialog.close();
  resultDish.textContent = winner.name;
  findRestaurants.href = kakaoSearchUrl(winner.name);
  resultDialog.showModal();
  fitResultDish();
  document.fonts.ready.then(fitResultDish);
}

function startSpin() {
  if (meal) meal.startSpin();
  else spinWheel(Math.floor(Math.random() * selected.length));
}

spin.addEventListener('click', startSpin);

reroll.addEventListener('click', () => {
  resultDialog.close();
  startSpin();
});

returnFromResult.addEventListener('click', () => resultDialog.close());

resultDialog.addEventListener('close', () => {
  if (!spinning && !resultDialog.open) spin.focus({ preventScroll: true });
});

renderCatalog();
renderRecentMenus();
if (meetingPath) {
  root.inert = true;
  try {
    meal = await setupMeal(meetingPath, {
      root, menuFromName, setSelected, spinWheel, showToast: showPickerToast, isSpinning: () => spinning,
    });
    selected = meal.menus;
  } catch (error) {
    if (error.code === 'AUTH_REQUIRED') location.replace('/login');
    // The meeting page explains it to people outside the team.
    if (error.code === 'TEAM_FORBIDDEN') location.replace(meetingPath);
    const message = document.createElement('p');
    message.className = 'picker-error';
    message.setAttribute('role', 'alert');
    message.textContent = error.code ? error.message : '식사 메뉴를 불러오지 못했습니다. 새로고침해 주세요.';
    root.querySelector('.picker-layout').replaceChildren(message);
    recentPanel.hidden = true;
  }
  root.inert = false;
}
renderWheel();
